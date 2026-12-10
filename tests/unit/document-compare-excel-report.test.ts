import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ExcelJS from 'exceljs';
import initRhwp from '@rhwp/core';
import { loadPyodide } from 'pyodide';

import { compareDocumentModels } from '../../src/features/document-compare/documentComparison.ts';
import { restoreModelTransport } from '../../src/features/word-compare/modelTransport.ts';
import { buildWordReport } from '../../src/features/excel-merger/wordReport.ts';
import type { WordCompareResult, WordExcelReportOptions } from '../../src/features/excel-merger/types.ts';

// The 58x22 HWP/DOCX samples live in the repo so CI never reads the capture directory.
const FIXTURES = new URL('../fixtures/document-compare/wide-table/', import.meta.url);
const HWP_BEFORE = new URL('hwp-wide-table-before.hwp', FIXTURES);
const HWP_AFTER = new URL('hwp-wide-table-after.hwp', FIXTURES);
const DOCX_BEFORE = new URL('docx-wide-table-before.docx', FIXTURES);
const DOCX_AFTER = new URL('docx-wide-table-after.docx', FIXTURES);
const OPTIONS = { formatting: false, tables: true, metadata: false };

// --- HWP through the real rhwp worker bundle ---
const wasm = fs.readFileSync(new URL('../../node_modules/@rhwp/core/rhwp_bg.wasm', import.meta.url));
(globalThis as unknown as { measureTextWidth: (font: string, text: string) => number }).measureTextWidth = (_font, text) => Array.from(String(text)).length * 8;
await initRhwp({ module_or_path: wasm });

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'document-compare-excel-report-'));
const workerBundle = path.join(temporary, 'hwp-compare-worker.mjs');
const wasmPlugin = {
  name: 'rhwp-wasm-bytes',
  setup(input: any) {
    input.onResolve({ filter: /^@rhwp\/core\/rhwp_bg\.wasm\?url$/ }, () => ({ path: 'rhwp_bg.wasm', namespace: 'rhwp-wasm' }));
    input.onLoad({ filter: /.*/, namespace: 'rhwp-wasm' }, () => ({
      contents: `const b = Buffer.from(${JSON.stringify(fs.readFileSync('node_modules/@rhwp/core/rhwp_bg.wasm').toString('base64'))}, 'base64'); export default new Uint8Array(b.buffer, b.byteOffset, b.byteLength);`,
      loader: 'js',
    }));
  },
};
await build({
  stdin: { contents: 'import "./src/features/hwp-compare/hwp-compare.worker.ts";', resolveDir: process.cwd(), loader: 'ts' },
  outfile: workerBundle,
  bundle: true,
  platform: 'node',
  format: 'esm',
  logLevel: 'silent',
  plugins: [wasmPlugin],
});

const messages: any[] = [];
const previousSelf = (globalThis as any).self;
const worker = { postMessage: (message: any) => messages.push(message), onmessage: null as any };
(globalThis as any).self = worker;
await import(pathToFileURL(workerBundle).href);

// --- DOCX through the real compare.py bridge ---
const py = await loadPyodide();
py.globals.set('WORKLAZY_FORMATTING_POLICY_JSON', fs.readFileSync('src/features/word-compare/formatting-policy.json', 'utf8'));
py.runPython(fs.readFileSync('src/features/word-compare/compare.py', 'utf8'));
const extractCompact = py.globals.get('extract_document_model_compact') as any;

test.after(() => {
  (globalThis as any).self = previousSelf;
  fs.rmSync(temporary, { recursive: true, force: true });
});

function arrayBufferOf(bytes: Uint8Array) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function runHwpPair(): Promise<WordCompareResult> {
  for (const file of [HWP_BEFORE, HWP_AFTER]) assert.ok(fs.existsSync(file), `sample exists: ${file}`);
  messages.length = 0;
  await worker.onmessage({
    data: {
      pairs: [{
        beforeName: 'wide-before.hwp', afterName: 'wide-after.hwp',
        beforeBuffer: arrayBufferOf(new Uint8Array(fs.readFileSync(HWP_BEFORE))),
        afterBuffer: arrayBufferOf(new Uint8Array(fs.readFileSync(HWP_AFTER))),
      }],
      options: OPTIONS, language: 'ko',
    },
  });
  const message = messages.at(-1);
  assert.equal(message.type, 'result', JSON.stringify(message));
  return message.result[0].result;
}

function docxModel(bytes: Uint8Array) {
  const extracted = extractCompact(bytes, true, false, 'ko');
  const json = new TextDecoder().decode(extracted.toJs()).replaceAll('\u0001', '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}');
  extracted.destroy?.();
  return restoreModelTransport(JSON.parse(json));
}

function runDocxPair(): WordCompareResult {
  for (const file of [DOCX_BEFORE, DOCX_AFTER]) assert.ok(fs.existsSync(file), `sample exists: ${file}`);
  return compareDocumentModels('wide-before.docx', 'wide-after.docx',
    docxModel(new Uint8Array(fs.readFileSync(DOCX_BEFORE))),
    docxModel(new Uint8Array(fs.readFileSync(DOCX_AFTER))), OPTIONS, 'ko') as WordCompareResult;
}

function colName(column: number) {
  let value = column;
  let result = '';
  while (value > 0) {
    value -= 1;
    result = String.fromCharCode(65 + (value % 26)) + result;
    value = Math.floor(value / 26);
  }
  return result;
}

function plain(value: any) {
  return typeof value === 'string' ? value : value?.richText?.map((run: any) => run.text).join('') ?? '';
}

function fillArgb(cell: ExcelJS.Cell) {
  const fill = cell.fill as any;
  if (!fill || fill.type !== 'pattern' || fill.pattern !== 'solid') return undefined;
  return fill.fgColor?.argb;
}

function excelWidth(unit: 'hwpunit' | 'twips' | 'none', width: number) {
  if (unit === 'none') return 18;
  const pixels = width * (unit === 'hwpunit' ? 96 / 7200 : 96 / 1440);
  return Math.min(120, Math.max(2.5, Number(((pixels - 5) / 7).toFixed(2))));
}

async function openReport(result: WordCompareResult, options?: WordExcelReportOptions) {
  const buffer = await buildWordReport(result, 'ko', () => {}, options);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  return { buffer, workbook };
}

function assertChangeLinks(workbook: ExcelJS.Workbook, result: WordCompareResult, label: string) {
  const changes = workbook.getWorksheet('변경 내용')!;
  assert.ok(changes, `${label}: expected the changes sheet`);
  assert.equal(changes.getCell('J1').value, '수정 후 칸', `${label}: the tenth column is the after-cell link`);
  assert.equal(changes.autoFilter, 'A1:J1', `${label}: autofilter spans all ten columns`);

  result.changes.forEach((change, index) => {
    const row = changes.getRow(index + 2);
    assert.equal(row.getCell(4).value, change.columnHeader || (change.section === 'table' ? '' : '본문'), `${label}: column header for change ${index + 1}`);
    assert.equal(row.getCell(5).value, change.pageNumber ? `${change.pageNumber}쪽` : '', `${label}: page number for change ${index + 1}`);
    const beforeLink = row.getCell(9).value as any;
    const afterLink = row.getCell(10).value as any;
    if (change.section !== 'table') {
      assert.equal(beforeLink, '—', `${label}: non-table change has no before-cell link`);
      assert.equal(afterLink, '—', `${label}: non-table change has no after-cell link`);
      return;
    }
    const beforeSheet = workbook.getWorksheet(`표 ${change.tableIndex! + 1} (수정 전)`)!;
    const afterSheet = workbook.getWorksheet(`표 ${change.tableIndex! + 1} (수정 후)`)!;
    assert.ok(beforeSheet && afterSheet, `${label}: change ${index + 1} links to an existing table sheet`);
    const table = result.tables[change.tableIndex!];
    const beforeRef = `${colName(change.beforeCol! + 1)}${3 + change.beforeRow!}`;
    const afterRef = `${colName(change.afterCol! + 1)}${3 + change.afterRow!}`;
    assert.equal(beforeLink.hyperlink, `#'표 ${change.tableIndex! + 1} (수정 전)'!${beforeRef}`, `${label}: before-cell hyperlink for change ${index + 1}`);
    assert.equal(afterLink.hyperlink, `#'표 ${change.tableIndex! + 1} (수정 후)'!${afterRef}`, `${label}: after-cell hyperlink for change ${index + 1}`);
    assert.equal(beforeLink.text, `${beforeRef} ↗`, `${label}: before-cell link text for change ${index + 1}`);
    assert.equal(afterLink.text, `${afterRef} ↗`, `${label}: after-cell link text for change ${index + 1}`);
    assert.equal(plain(beforeSheet.getCell(beforeRef).value), table.before[change.beforeRow!][change.beforeCol!].text, `${label}: before link lands on the source cell`);
    assert.equal(plain(afterSheet.getCell(afterRef).value), table.after[change.afterRow!][change.afterCol!].text, `${label}: after link lands on the source cell`);
  });
}

test('HWP 58x22 report: cell links and source widths/merges/heights/print setup', { timeout: 240_000 }, async () => {
  const result = await runHwpPair();
  const { workbook } = await openReport(result);
  assertChangeLinks(workbook, result, 'HWP');

  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ['요약', '변경 내용', '표 1 (수정 전)', '표 1 (수정 후)', '표 2 (수정 전)', '표 2 (수정 후)']);
  const beforeSheet = workbook.getWorksheet('표 2 (수정 전)')!;
  const afterSheet = workbook.getWorksheet('표 2 (수정 후)')!;
  const layout = result.tables[1].layout!.before!;

  assert.equal(beforeSheet.getColumn(1).width, excelWidth('hwpunit', layout.colWidths[0]), 'HWP column width converts HWPUNIT to Excel character width');
  assert.ok(afterSheet.model.merges?.includes('A5:A12'), 'HWP rowSpan=8 master cell is merged');
  assert.ok(afterSheet.model.merges?.includes('B12:E12'), 'HWP colSpan=4 subtotal cell is merged');

  const firstHeight = layout.rowHeightsPx![0];
  if (firstHeight > 0) {
    assert.equal(beforeSheet.getRow(3).height, Math.max(15, Number((firstHeight * 0.75).toFixed(1))), 'HWP row height converts px to Excel points');
  }
  const headerFill = layout.cells.find((cell) => cell.row === 0 && cell.col === 0)?.fill;
  const expectedHeaderFill = /^#[0-9a-f]{6}$/i.test(headerFill ?? '') ? `FF${headerFill!.slice(1).toUpperCase()}` : 'FFF3F5F8';
  assert.equal(fillArgb(beforeSheet.getCell(3, 1)), expectedHeaderFill, 'HWP header cell keeps the source fill or the default header fill');
  assert.equal(beforeSheet.views[0].state, 'frozen', 'HWP table freezes the header rows');
  assert.equal(beforeSheet.views[0].ySplit, 4, 'HWP table freezes below two header rows');
  assert.equal(beforeSheet.pageSetup.orientation, 'landscape', 'HWP table prints landscape');
  assert.equal(beforeSheet.pageSetup.fitToWidth, 1, 'HWP table fits one page wide');
  assert.equal(beforeSheet.pageSetup.printTitlesRow, '3:4', 'HWP table repeats its header rows when printed');
});

test('DOCX 58x22 report: cell links and source widths/header fill/merges/print setup', { timeout: 240_000 }, async () => {
  const result = runDocxPair();
  const { workbook } = await openReport(result);
  assertChangeLinks(workbook, result, 'DOCX');

  const afterSheet = workbook.getWorksheet('표 2 (수정 후)')!;
  const layout = result.tables[1].layout!.after!;
  assert.equal(afterSheet.getColumn(1).width, excelWidth('twips', layout.colWidths[0]), 'DOCX column width converts twips to Excel character width');
  assert.ok(afterSheet.model.merges?.includes('A5:A12'), 'DOCX rowSpan=8 master cell is merged');
  assert.ok(afterSheet.model.merges?.includes('B12:E12'), 'DOCX colSpan=4 subtotal cell is merged');
  assert.equal(fillArgb(afterSheet.getCell(3, 1)), 'FFE7ECF3', 'DOCX header cell keeps the source #E7ECF3 fill');
  assert.equal(afterSheet.pageSetup.printTitlesRow, '3:4', 'DOCX table repeats its header rows when printed');
  assert.equal(afterSheet.pageSetup.orientation, 'landscape', 'DOCX table prints landscape');
});

test('tableSheetScope all includes unchanged tables while the default omits them', { timeout: 240_000 }, async () => {
  // Both tables in the captured pair changed, so derive a realistic pair where only
  // the 58x22 table changed: the small table becomes an unchanged table in the same document.
  const source = runDocxPair();
  const result = structuredClone(source);
  result.tables[0].kind = 'unchanged';
  result.tables[0].beforeKinds = result.tables[0].beforeKinds.map((row) => row.map(() => 'unchanged' as const));
  result.tables[0].afterKinds = result.tables[0].afterKinds.map((row) => row.map(() => 'unchanged' as const));
  result.changes = result.changes.filter((change) => change.tableIndex !== 0);

  const changedOnly = await openReport(result);
  const all = await openReport(result, { tableSheetScope: 'all' });

  assert.deepEqual(changedOnly.workbook.worksheets.map((sheet) => sheet.name), ['요약', '변경 내용', '표 2 (수정 전)', '표 2 (수정 후)']);
  assert.deepEqual(all.workbook.worksheets.map((sheet) => sheet.name), ['요약', '변경 내용', '표 1 (수정 전)', '표 1 (수정 후)', '표 2 (수정 전)', '표 2 (수정 후)']);
  assert.equal(changedOnly.workbook.getWorksheet('요약')!.getCell('B14').value, '바뀐 칸 있는 표만', 'summary states the default scope');
  assert.equal(all.workbook.getWorksheet('요약')!.getCell('B14').value, '전체 표', 'summary states the all scope');
  assert.equal(changedOnly.workbook.getWorksheet('요약')!.getCell('B16').value, '표 1', 'summary lists the omitted unchanged table');
  assert.equal(all.workbook.getWorksheet('요약')!.getCell('B16').value, '없음', 'all scope omits no table');
  assert.equal(source.tables[0].kind, 'changed', 'the source comparison result is not mutated');
});

test('58x22 HWP/DOCX reports measure generation time, size, sheets, merges and links', { timeout: 240_000 }, async (t) => {
  const pairs: Array<[string, WordCompareResult]> = [['HWP', await runHwpPair()], ['DOCX', runDocxPair()]];
  for (const [label, result] of pairs) {
    const started = performance.now();
    const buffer = await buildWordReport(result, 'ko', () => {});
    const elapsed = performance.now() - started;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    let merges = 0;
    let links = 0;
    for (const sheet of workbook.worksheets) {
      merges += sheet.model.merges?.length ?? 0;
      sheet.eachRow((row) => row.eachCell((cell) => {
        const value = cell.value as any;
        if (value && typeof value === 'object' && typeof value.hyperlink === 'string') links += 1;
      }));
    }
    t.diagnostic(`${label} 58x22: ${elapsed.toFixed(1)} ms; ${buffer.byteLength} bytes; sheets=${workbook.worksheets.map((sheet) => sheet.name).join(' | ')}; merges=${merges}; hyperlinks=${links}`);
    assert.ok(buffer.byteLength > 0, `${label}: report is written`);
    assert.ok(links >= 8, `${label}: every table change carries its two cell links`);
  }
});
