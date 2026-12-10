import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import initRhwp, { HwpDocument } from '@rhwp/core';
import { loadPyodide } from 'pyodide';

import { compareDocumentModels } from '../../src/features/document-compare/documentComparison.ts';
import { collectDocumentChangeTargets } from '../../src/features/document-compare/documentChangeTargets.ts';
import { restoreModelTransport } from '../../src/features/word-compare/modelTransport.ts';
import { buildWordReport } from '../../src/features/excel-merger/wordReport.ts';
import type { WordCompareResult } from '../../src/features/excel-merger/types.ts';

const ROWS = 6;
const COLUMNS = 4;
const OPTIONS = { formatting: false, tables: true, metadata: false };

// Real table-cell edits shared by the HWP and DOCX pairs: a replacement, a partial
// insertion, a partial deletion and a value typed into an empty cell.
const BASE = (row: number, column: number) => `R${row + 1}C${column + 1}`;
const EDITS: Array<{ row: number; column: number; before: string; after: string }> = [
  { row: 0, column: 0, before: 'R1C1 옛값', after: 'R1C1 새값' },
  { row: 2, column: 1, before: BASE(2, 1), after: `${BASE(2, 1)} 추가` },
  { row: 3, column: 2, before: `${BASE(3, 2)} 값`, after: BASE(3, 2) },
  { row: 5, column: 3, before: '', after: '새 값' },
];
function cellText(row: number, column: number, side: 'before' | 'after') {
  const edit = EDITS.find((candidate) => candidate.row === row && candidate.column === column);
  if (edit) return side === 'before' ? edit.before : edit.after;
  return BASE(row, column);
}

function tableText(side: 'before' | 'after', rows = ROWS, extraRow?: string[]) {
  return Array.from({ length: rows }, (_, row) => Array.from({ length: COLUMNS }, (_, column) => (
    row < ROWS ? cellText(row, column, side) : extraRow?.[column] ?? ''
  )));
}

function baseText(rows = ROWS) {
  return Array.from({ length: rows }, (_, row) => Array.from({ length: COLUMNS }, (_, column) => BASE(row, column)));
}

// --- HWP: a real 6x4 table document pair through the real worker bundle ---
const wasm = fs.readFileSync(new URL('../../node_modules/@rhwp/core/rhwp_bg.wasm', import.meta.url));
(globalThis as unknown as { measureTextWidth: (font: string, text: string) => number }).measureTextWidth = (_font, text) => Array.from(String(text)).length * 8;
await initRhwp({ module_or_path: wasm });

function hwpStep(value: string) {
  const parsed = JSON.parse(value);
  if (!parsed.ok) throw new Error(`rhwp rejected a step: ${value}`);
  return parsed;
}

function buildHwp(rows: string[][]) {
  const document = HwpDocument.createEmpty();
  try {
    JSON.parse(document.createBlankDocument());
    hwpStep(document.insertText(0, 0, 0, '표 문서'));
    const table = hwpStep(document.createTable(0, 0, Array.from('표 문서').length, rows.length, rows[0].length));
    rows.forEach((row, rowIndex) => row.forEach((text, columnIndex) => {
      if (!text) return;
      hwpStep(document.insertTextInCellByPath(0, table.paraIdx, JSON.stringify([{ controlIndex: table.controlIdx, cellIndex: rowIndex * rows[0].length + columnIndex, cellParaIndex: 0 }]), 0, text));
    }));
    return document.exportHwp();
  } finally {
    document.free();
  }
}

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'document-compare-table-changes-'));
const bundle = path.join(temporary, 'hwp-compare-worker.mjs');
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
  outfile: bundle,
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
await import(pathToFileURL(bundle).href);

test.after(() => {
  (globalThis as any).self = previousSelf;
  fs.rmSync(temporary, { recursive: true, force: true });
});

function arrayBufferOf(bytes: Uint8Array) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function runHwpPair(before: Uint8Array, after: Uint8Array): Promise<WordCompareResult> {
  messages.length = 0;
  await worker.onmessage({
    data: { pairs: [{ beforeName: '표-before.hwp', afterName: '표-after.hwp', beforeBuffer: arrayBufferOf(before), afterBuffer: arrayBufferOf(after) }], options: OPTIONS, language: 'ko' },
  });
  const message = messages.at(-1);
  assert.equal(message.type, 'result', JSON.stringify(message));
  return message.result[0].result;
}

// --- DOCX: a real 6x4 OOXML table pair through compare.py ---
const py = await loadPyodide();
py.globals.set('WORKLAZY_FORMATTING_POLICY_JSON', fs.readFileSync('src/features/word-compare/formatting-policy.json', 'utf8'));
py.runPython(fs.readFileSync('src/features/word-compare/compare.py', 'utf8'));
const extractCompact = py.globals.get('extract_document_model_compact') as any;

function escapeXml(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function buildDocx(rows: string[][]) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="main" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  const table = '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>'
    + rows[0].map(() => '<w:gridCol w:w="1800"/>').join('')
    + '</w:tblGrid>'
    + rows.map((row) => '<w:tr>' + row.map((text) => `<w:tc><w:tcPr><w:tcW w:w="1800" w:type="dxa"/></w:tcPr><w:p><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p></w:tc>`).join('') + '</w:tr>').join('')
    + '</w:tbl>';
  zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>표 문서</w:t></w:r></w:p>${table}<w:p><w:r><w:t>끝</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`);
  zip.forEach((_, entry) => { entry.date = new Date('2000-01-01T00:00:00Z'); });
  return zip.generateAsync({ type: 'nodebuffer' });
}

function docxModel(bytes: Uint8Array) {
  const extracted = extractCompact(bytes, true, true, 'ko');
  const json = new TextDecoder().decode(extracted.toJs()).replaceAll('\u0001', '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}');
  extracted.destroy?.();
  return restoreModelTransport(JSON.parse(json));
}

async function runDocxPair(beforeRows: string[][], afterRows: string[][]): Promise<WordCompareResult> {
  const beforeModel = docxModel(new Uint8Array(await buildDocx(beforeRows)));
  const afterModel = docxModel(new Uint8Array(await buildDocx(afterRows)));
  return compareDocumentModels('표-before.docx', '표-after.docx', beforeModel, afterModel, OPTIONS, 'ko') as WordCompareResult;
}

// --- shared assertions ---
const REPORT_LABELS = { summaryChanged: 'B6', section: 1, location: 2, before: 3, after: 4, kind: 5 };
const SOLID_CHANGED = 'FFFEF3C7';
const SOLID_ADDED = 'FFFEE2E2';
const SOLID_DELETED = 'FFDBEAFE';

function plain(value: any) {
  return typeof value === 'string' ? value : value?.richText?.map((run: any) => run.text).join('') ?? '';
}
function fillArgb(cell: ExcelJS.Cell) {
  const fill = cell.fill as any;
  if (!fill || fill.type !== 'pattern' || fill.pattern !== 'solid') return undefined;
  return fill.fgColor?.argb;
}
function runsOf(cell: ExcelJS.Cell): any[] {
  return cell.value?.richText ?? [];
}
function styledRun(cell: ExcelJS.Cell, property: 'strike' | 'bold', color: string) {
  return runsOf(cell).some((run) => run.font?.[property] === true && run.font?.color?.argb === color);
}

async function reportOf(result: WordCompareResult) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await buildWordReport(result, 'ko', () => {}));
  const summary = workbook.getWorksheet('요약');
  const changes = workbook.getWorksheet('변경 내용');
  const tableSheet = workbook.getWorksheet('표 1');
  assert.ok(summary && changes && tableSheet, 'the report keeps its summary, changes and table sheets');
  return { summary, changes, tableSheet };
}

function expectedCellPosition(row: number, column: number) {
  return { alignedRowIndex: row, alignedColumnIndex: column };
}

async function assertFourChangedCells(result: WordCompareResult, label: string) {
  assert.equal(result.summary.changed, 4, `${label}: summary.changed`);
  assert.equal(result.summary.added, 0, `${label}: summary.added`);
  assert.equal(result.summary.deleted, 0, `${label}: summary.deleted`);

  const { summary, changes, tableSheet } = await reportOf(result);
  assert.equal(summary.getCell(REPORT_LABELS.summaryChanged).value, 4, `${label}: summary sheet content changes`);
  assert.equal(changes.rowCount, 5, `${label}: one header plus four table change rows`);

  const locations: string[] = [];
  changes.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    assert.equal(row.getCell(REPORT_LABELS.section).text, '표', `${label}: row ${rowNumber} section`);
    const location = row.getCell(REPORT_LABELS.location).text;
    assert.match(location, /표/u, `${label}: row ${rowNumber} location ${location}`);
    assert.match(location, /행/u, `${label}: row ${rowNumber} location ${location}`);
    assert.match(location, /열/u, `${label}: row ${rowNumber} location ${location}`);
    assert.equal(row.getCell(REPORT_LABELS.kind).text, '내용 변경', `${label}: row ${rowNumber} kind`);
    locations.push(location);
    const beforeCell = row.getCell(REPORT_LABELS.before);
    const afterCell = row.getCell(REPORT_LABELS.after);
    for (const run of runsOf(beforeCell)) {
      if (run.font?.strike) assert.equal(run.font.color?.argb, 'FF0000FF', `${label}: deleted run color`);
      assert.notEqual(run.font?.bold, true, `${label}: the before side never carries added styling`);
    }
    for (const run of runsOf(afterCell)) {
      if (run.font?.bold) assert.equal(run.font.color?.argb, 'FFFF0000', `${label}: added run color`);
      assert.notEqual(run.font?.strike, true, `${label}: the after side never carries deleted styling`);
    }
  });
  assert.equal(new Set(locations).size, 4, `${label}: each changed cell has its own row`);

  // The cell with no before text must stay an empty cell, not an empty styled run.
  const emptyBeforeRow = [...Array(4).keys()].map((index) => changes.getRow(index + 2))
    .find((row) => row.getCell(REPORT_LABELS.before).value === '' || row.getCell(REPORT_LABELS.before).value == null);
  assert.ok(emptyBeforeRow, `${label}: the empty before cell is written as an empty value`);
  assert.equal(runsOf(emptyBeforeRow!.getCell(REPORT_LABELS.before)).length, 0, `${label}: no ghost deleted run`);

  // Every before/after copy of the four changed cells carries the changed fill, and the
  // diff itself stays blue-strike / red-bold.
  let changedFills = 0;
  let deletedRuns = 0;
  let addedRuns = 0;
  for (const edit of EDITS) {
    const beforeCell = tableSheet.getCell(3 + edit.row, 1 + edit.column);
    const afterCell = tableSheet.getCell(3 + edit.row, 6 + edit.column);
    assert.equal(fillArgb(beforeCell), SOLID_CHANGED, `${label}: before cell ${edit.row}:${edit.column} fill`);
    assert.equal(fillArgb(afterCell), SOLID_CHANGED, `${label}: after cell ${edit.row}:${edit.column} fill`);
    changedFills += 2;
    assert.equal(plain(beforeCell.value), edit.before, `${label}: before text ${edit.row}:${edit.column}`);
    assert.equal(plain(afterCell.value), edit.after, `${label}: after text ${edit.row}:${edit.column}`);
    if (edit.before === '') {
      assert.equal(runsOf(beforeCell).length, 0, `${label}: the empty table cell has no styled run`);
    }
    if (styledRun(beforeCell, 'strike', 'FF0000FF')) deletedRuns += 1;
    if (styledRun(afterCell, 'bold', 'FFFF0000')) addedRuns += 1;
  }
  assert.equal(changedFills, 8, `${label}: both sides of four changed cells are filled`);
  assert.ok(deletedRuns >= 1 && addedRuns >= 1, `${label}: deleted and inserted runs are styled (${deletedRuns}/${addedRuns})`);

  // Unchanged cells stay plain: no solid fill, no diff font.
  for (const [row, column] of [[1, 0], [4, 1], [5, 0]] as const) {
    const beforeCell = tableSheet.getCell(3 + row, 1 + column);
    const afterCell = tableSheet.getCell(3 + row, 6 + column);
    assert.equal(fillArgb(beforeCell), undefined, `${label}: unchanged before ${row}:${column} has no fill`);
    assert.equal(fillArgb(afterCell), undefined, `${label}: unchanged after ${row}:${column} has no fill`);
    assert.equal(plain(beforeCell.value), BASE(row, column), `${label}: unchanged text`);
    assert.equal(beforeCell.font?.strike, undefined, `${label}: unchanged cell keeps its font`);
  }

  const targets = collectDocumentChangeTargets(result.views.document, result.tables);
  assert.equal(targets.length, 4, `${label}: four change targets, not one whole table`);
  assert.deepEqual(
    targets.map((target) => target.kind === 'cell' ? expectedCellPosition(target.alignedRowIndex, target.alignedColumnIndex) : target.kind),
    EDITS.map((edit) => expectedCellPosition(edit.row, edit.column)),
    `${label}: targets point at the four changed cells in order`,
  );
}

test('HWP 6x4 table: four changed cells reach the Changes sheet, the 표 1 sheet and the web change targets', { timeout: 240_000 }, async () => {
  const result = await runHwpPair(buildHwp(tableText('before')), buildHwp(tableText('after')));
  await assertFourChangedCells(result, 'HWP');
});

test('DOCX 6x4 table: four changed cells reach the Changes sheet, the 표 1 sheet and the web change targets', { timeout: 240_000 }, async () => {
  const result = await runDocxPair(tableText('before'), tableText('after'));
  await assertFourChangedCells(result, 'DOCX');
});

test('an added table row is reported in the Changes sheet, styled as added and counted cell by cell', { timeout: 240_000 }, async () => {
  const before = baseText();
  const after = [...baseText(), Array.from({ length: COLUMNS }, (_, column) => `새 행 ${column + 1}열`)];
  const result = await runDocxPair(before, after);
  assert.equal(result.summary.added, 4, 'four added cells');
  assert.equal(result.summary.changed, 0, 'nothing else changed');

  const { changes, tableSheet } = await reportOf(result);
  assert.equal(changes.rowCount, 5, 'header plus four added-cell rows');
  changes.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    assert.equal(row.getCell(REPORT_LABELS.section).text, '표', 'added row section');
    assert.equal(row.getCell(REPORT_LABELS.kind).text, '추가', 'added row kind');
  });
  for (let column = 0; column < COLUMNS; column += 1) {
    const cell = tableSheet.getCell(3 + ROWS, 6 + column);
    assert.equal(fillArgb(cell), SOLID_ADDED, `added cell ${column} fill`);
    assert.equal(cell.font?.color?.argb, 'FFFF0000', `added cell ${column} font color`);
    assert.equal(cell.font?.bold, true, `added cell ${column} bold`);
  }
  const targets = collectDocumentChangeTargets(result.views.document, result.tables);
  assert.equal(targets.length, 4, 'each added cell is its own change target');
  assert.ok(targets.every((target) => target.kind === 'cell'), 'added cells are cell targets');
});

test('a deleted table row is reported in the Changes sheet, styled as deleted and counted cell by cell', { timeout: 240_000 }, async () => {
  const before = [...baseText(), Array.from({ length: COLUMNS }, (_, column) => `삭제 행 ${column + 1}열`)];
  const after = baseText();
  const result = await runDocxPair(before, after);
  assert.equal(result.summary.deleted, 4, 'four deleted cells');
  assert.equal(result.summary.changed, 0, 'nothing else changed');

  const { changes, tableSheet } = await reportOf(result);
  assert.equal(changes.rowCount, 5, 'header plus four deleted-cell rows');
  changes.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    assert.equal(row.getCell(REPORT_LABELS.section).text, '표', 'deleted row section');
    assert.equal(row.getCell(REPORT_LABELS.kind).text, '삭제', 'deleted row kind');
  });
  for (let column = 0; column < COLUMNS; column += 1) {
    const cell = tableSheet.getCell(3 + ROWS, 1 + column);
    assert.equal(fillArgb(cell), SOLID_DELETED, `deleted cell ${column} fill`);
    assert.equal(cell.font?.color?.argb, 'FF0000FF', `deleted cell ${column} font color`);
    assert.equal(cell.font?.strike, true, `deleted cell ${column} strike`);
  }
  const targets = collectDocumentChangeTargets(result.views.document, result.tables);
  assert.equal(targets.length, 4, 'each deleted cell is its own change target');
  assert.ok(targets.every((target) => target.kind === 'cell'), 'deleted cells are cell targets');
});
