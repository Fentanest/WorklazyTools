import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import JSZip from 'jszip';
import initRhwp from '@rhwp/core';
import { loadPyodide } from 'pyodide';

import { compareDocumentModels } from '../../src/features/document-compare/documentComparison.ts';
import { restoreModelTransport } from '../../src/features/word-compare/modelTransport.ts';
import type { WordCompareResult, WordDiffItem, WordTableComparison } from '../../src/features/excel-merger/types.ts';

// The 58x22 table pair the design capture produced from the reported documents,
// copied into the repo so CI does not depend on the capture directory.
const FIXTURES = new URL('../fixtures/document-compare/wide-table/', import.meta.url);
const HWP_BEFORE = new URL('hwp-wide-table-before.hwp', FIXTURES);
const HWP_AFTER = new URL('hwp-wide-table-after.hwp', FIXTURES);
const DOCX_BEFORE = new URL('docx-wide-table-before.docx', FIXTURES);
const DOCX_AFTER = new URL('docx-wide-table-after.docx', FIXTURES);

const OPTIONS = { formatting: false, tables: true, metadata: false };

// --- HWP through the real worker bundle ---
const wasm = fs.readFileSync(new URL('../../node_modules/@rhwp/core/rhwp_bg.wasm', import.meta.url));
(globalThis as unknown as { measureTextWidth: (font: string, text: string) => number }).measureTextWidth = (_font, text) => Array.from(String(text)).length * 8;
await initRhwp({ module_or_path: wasm });

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'document-compare-table-layout-'));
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

// --- legacy DOC through the real docModel bundle ---
const docModelBundle = path.join(temporary, 'doc-model.mjs');
await build({
  stdin: { contents: 'export { extractLegacyDocModel } from "./src/features/word-compare/docModel.ts";', resolveDir: process.cwd(), loader: 'ts' },
  outfile: docModelBundle,
  bundle: true,
  platform: 'node',
  format: 'esm',
  logLevel: 'silent',
});

const messages: any[] = [];
const previousSelf = (globalThis as any).self;
const worker = { postMessage: (message: any) => messages.push(message), onmessage: null as any };
(globalThis as any).self = worker;
await import(pathToFileURL(workerBundle).href);
const { extractLegacyDocModel } = await import(pathToFileURL(docModelBundle).href);

test.after(() => {
  (globalThis as any).self = previousSelf;
  fs.rmSync(temporary, { recursive: true, force: true });
});

// --- DOCX through compare.py ---
const py = await loadPyodide();
py.globals.set('WORKLAZY_FORMATTING_POLICY_JSON', fs.readFileSync('src/features/word-compare/formatting-policy.json', 'utf8'));
py.runPython(fs.readFileSync('src/features/word-compare/compare.py', 'utf8'));
const extractCompact = py.globals.get('extract_document_model_compact') as any;

function arrayBufferOf(bytes: Uint8Array) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function runHwpPair(before: Uint8Array, after: Uint8Array): Promise<WordCompareResult> {
  messages.length = 0;
  await worker.onmessage({
    data: { pairs: [{ beforeName: 'wide-before.hwp', afterName: 'wide-after.hwp', beforeBuffer: arrayBufferOf(before), afterBuffer: arrayBufferOf(after) }], options: OPTIONS, language: 'ko' },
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

function runDocxPair(before: Uint8Array, after: Uint8Array): WordCompareResult {
  return compareDocumentModels('wide-before.docx', 'wide-after.docx', docxModel(before), docxModel(after), OPTIONS, 'ko') as WordCompareResult;
}

function tableChanges(result: WordCompareResult) {
  return result.changes.filter((change) => change.section === 'table');
}

function cellChange(result: WordCompareResult, tableIndex: number, row: number, column: number): WordDiffItem {
  const change = result.changes.find((item) => item.section === 'table'
    && item.tableIndex === tableIndex
    && item.beforeRow === row
    && item.beforeCol === column);
  assert.ok(change, `no table change at table ${tableIndex} row ${row} column ${column}: ${JSON.stringify(tableChanges(result))}`);
  return change!;
}

function layoutOf(table: WordTableComparison | undefined, side: 'before' | 'after') {
  assert.ok(table, 'the compared table exists');
  const layout = table!.layout?.[side];
  assert.ok(layout, `${side} layout is present`);
  return layout!;
}

function assertMergedCell(table: WordTableComparison, row: number, column: number, rowSpan: number, colSpan: number, side: 'before' | 'after', text: string) {
  const layout = layoutOf(table, side);
  const cell = layout.cells.find((candidate) => candidate.row === row && candidate.col === column);
  assert.ok(cell, `${side} master cell ${row}:${column} exists`);
  assert.equal(cell!.rowSpan, rowSpan, `${side} ${row}:${column} rowSpan`);
  assert.equal(cell!.colSpan, colSpan, `${side} ${row}:${column} colSpan`);
  assert.equal(table[side][row]?.[column]?.text, text, `${side} ${row}:${column} text`);
}

function assertUniqueMasterCells(table: WordTableComparison, side: 'before' | 'after') {
  const layout = layoutOf(table, side);
  const keys = layout.cells.map((cell) => `${cell.row}:${cell.col}`);
  assert.equal(new Set(keys).size, keys.length, `${side} has no duplicated vMerge continuation cells`);
}

test('HWP 58x22 table layout, cell coordinates and page numbers come from the real worker', { timeout: 240_000 }, async () => {
  for (const file of [HWP_BEFORE, HWP_AFTER]) assert.ok(fs.existsSync(file), `sample exists: ${file}`);
  const result = await runHwpPair(new Uint8Array(fs.readFileSync(HWP_BEFORE)), new Uint8Array(fs.readFileSync(HWP_AFTER)));

  const small = result.tables[0];
  const smallLayout = layoutOf(small, 'after');
  assert.equal(small.before.length, 4, 'table 1 has 4 rows');
  assert.equal(small.before[0].length, 5, 'table 1 has 5 columns');
  assert.equal(smallLayout.unit, 'hwpunit', 'table 1 widths are HWPUNIT');
  assert.equal(smallLayout.colWidths.length, 5, 'table 1 has 5 column widths');

  const wide = result.tables[1];
  const layout = layoutOf(wide, 'after');
  assert.equal(wide.before.length, 58, 'table 2 has 58 rows');
  assert.equal(wide.before[0].length, 22, 'table 2 has 22 columns');
  assert.equal(layout.unit, 'hwpunit', 'table 2 widths are HWPUNIT');
  assert.equal(layout.colWidths.length, 22, 'table 2 has 22 column widths');
  assert.ok(Math.abs(layout.colWidths.reduce((sum, width) => sum + width, 0) - 74825) <= 1, `table 2 width sum ${layout.colWidths.reduce((sum, width) => sum + width, 0)}`);
  assert.equal(layout.headerRows, 2, 'table 2 repeats two header rows');
  assert.equal(layout.cells.length, 1189, 'table 2 master cell count');
  assert.ok((layout.boxes?.length ?? 0) >= 1189, `table 2 page boxes ${layout.boxes?.length}`);
  assert.ok(new Set((layout.boxes ?? []).map((box) => box.page)).size > 1, 'table 2 page boxes cover several pages');
  assert.equal(layout.rowHeightsPx?.length, 58, 'table 2 keeps one row height per row');
  assert.ok((layout.rowHeightsPx ?? []).some((height) => height > 0), 'table 2 row heights are measured in px');
  assertMergedCell(wide, 2, 0, 8, 1, 'after', '가설공사');
  assertMergedCell(wide, 9, 1, 1, 4, 'after', '소계');

  assert.equal(result.changes.length, 9, `nine changes: ${JSON.stringify(result.changes)}`);
  const tableDiff = tableChanges(result);
  assert.equal(tableDiff.length, 8, 'eight table cell changes');
  for (const change of result.changes) {
    assert.ok(Number.isInteger(change.pageNumber) && change.pageNumber! >= 1, `pageNumber is 1-based: ${JSON.stringify(change)}`);
  }

  const headerCell = cellChange(result, 1, 4, 1);
  assert.equal(headerCell.afterRow, 4, 'component change after row');
  assert.equal(headerCell.afterCol, 1, 'component change after column');
  assert.equal(headerCell.alignedRowIndex, 4, 'aligned row index');
  assert.equal(headerCell.alignedColumnIndex, 1, 'aligned column index');
  assert.equal(headerCell.columnHeader, '품명', 'component column header');

  const quarterCell = cellChange(result, 1, 51, 15);
  assert.equal(quarterCell.afterRow, 51, 'quarter change after row');
  assert.equal(quarterCell.afterCol, 15, 'quarter change after column');
  assert.equal(quarterCell.columnHeader, '분기별 집행(%) 3분기', 'quarter column header');

  cellChange(result, 1, 21, 4);
  cellChange(result, 1, 38, 20);

  const bodyChange = result.changes.find((change) => change.section === 'body');
  assert.ok(bodyChange, 'the changed body paragraph is reported');
  assert.equal(bodyChange!.pageNumber, 1, 'the changed body paragraph is on page 1');
});

test('DOCX 58x22 table layout, merged cells and cell coordinates come from compare.py', { timeout: 240_000 }, async () => {
  for (const file of [DOCX_BEFORE, DOCX_AFTER]) assert.ok(fs.existsSync(file), `sample exists: ${file}`);
  const result = runDocxPair(new Uint8Array(fs.readFileSync(DOCX_BEFORE)), new Uint8Array(fs.readFileSync(DOCX_AFTER)));

  const wide = result.tables[1];
  const layout = layoutOf(wide, 'after');
  assert.equal(layout.unit, 'twips', 'table 2 widths are twips');
  assert.equal(layout.colWidths.length, 22, 'table 2 has 22 column widths');
  assert.equal(layout.colWidths.reduce((sum, width) => sum + width, 0), 14966, 'table 2 tblGrid width sum');
  assert.equal(layout.headerRows, 2, 'table 2 marks two header rows');
  assert.equal(layout.rowHeightsPx, undefined, 'a table without trHeight omits row heights');
  const headerCells = layout.cells.filter((cell) => cell.row < 2);
  assert.ok(headerCells.length > 0, 'header cells exist');
  assert.ok(headerCells.every((cell) => cell.fill === '#E7ECF3'), 'every header cell keeps the E7ECF3 fill');
  assertMergedCell(wide, 2, 0, 8, 1, 'after', '가설공사');
  assertMergedCell(wide, 9, 1, 1, 4, 'after', '소계');
  assertUniqueMasterCells(wide, 'before');
  assertUniqueMasterCells(wide, 'after');

  assert.equal(result.changes.length, 9, `nine changes: ${JSON.stringify(result.changes)}`);
  assert.equal(tableChanges(result).length, 8, 'eight table cell changes');
  for (const change of tableChanges(result)) {
    assert.ok(Number.isInteger(change.tableIndex), `table index is recorded: ${JSON.stringify(change)}`);
    assert.ok(Number.isInteger(change.beforeRow) && Number.isInteger(change.beforeCol), `before grid coordinates: ${JSON.stringify(change)}`);
    assert.ok(Number.isInteger(change.afterRow) && Number.isInteger(change.afterCol), `after grid coordinates: ${JSON.stringify(change)}`);
    assert.ok(typeof change.columnHeader === 'string' && change.columnHeader!.length > 0, `column header is recorded: ${JSON.stringify(change)}`);
  }

  const headerCell = cellChange(result, 1, 4, 1);
  assert.equal(headerCell.afterRow, 4, 'component change after row');
  assert.equal(headerCell.afterCol, 1, 'component change after column');
  assert.equal(headerCell.columnHeader, '품명', 'component column header');

  const quarterCell = cellChange(result, 1, 51, 15);
  assert.equal(quarterCell.afterRow, 51, 'quarter change after row');
  assert.equal(quarterCell.afterCol, 15, 'quarter change after column');
  assert.equal(quarterCell.columnHeader, '분기별 집행(%) 3분기', 'quarter column header');

  cellChange(result, 1, 21, 4);
  cellChange(result, 1, 38, 20);
});

function escapeXml(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function docxPackage(table: string) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="main" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>표 문서</w:t></w:r></w:p>${table}<w:p><w:r><w:t>끝</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`);
  zip.forEach((_, entry) => { entry.date = new Date('2000-01-01T00:00:00Z'); });
  return new Uint8Array(await zip.generateAsync({ type: 'nodebuffer' }));
}

function tableCell(text: string, properties = '') {
  return `<w:tc><w:tcPr><w:tcW w:w="1200" w:type="dxa"/>${properties}</w:tcPr><w:p><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p></w:tc>`;
}

test('a DOCX row wider than its explicit tblGrid fails closed to unit none without an error', { timeout: 240_000 }, async () => {
  // Two declared columns, but the second row spans three: the extractor must not invent a
  // third grid column, and must say the widths are unknown instead of writing placeholder ones.
  const table = '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="1200"/><w:gridCol w:w="1200"/></w:tblGrid>'
    + '<w:tr>' + tableCell('A') + tableCell('B') + '</w:tr>'
    + '<w:tr>' + tableCell('넓은 칸', '<w:gridSpan w:val="3"/>') + '</w:tr>'
    + '</w:tbl>';
  const model = docxModel(await docxPackage(table));
  const block = model.blocks.find((item: any) => item.type === 'table');
  assert.ok(block, 'the table block is extracted');
  const layout = (block as any).table.layout;
  assert.equal(layout.unit, 'none', 'untrustworthy widths report unit none');
  assert.deepEqual(layout.colWidths, [1, 1], 'placeholder widths match the raw cell grid');
  assert.equal(layout.cells.length, 3, 'raw cells are kept');
  assert.ok(layout.cells.every((cell: any) => cell.rowSpan === 1 && cell.colSpan === 1), 'raw cells have no invented spans');

  const result = runDocxPair(await docxPackage(table), await docxPackage(table));
  assert.ok(result.tables[0].layout, 'the comparison carries the fail-closed layout');
  assert.equal(result.tables[0].layout!.after!.unit, 'none', 'the compared layout stays unit none');
});

test('a legacy DOC table carries a unit none layout with 1x1 cells', { timeout: 240_000 }, async () => {
  const require = createRequire(import.meta.url);
  const textToDoc = require('legacy-word-doc-reader/src/textToDoc.js') as (model: unknown[]) => Uint8Array;
  const bytes = textToDoc([
    { runs: [{ text: '표 문서' }], kind: 'p' },
    { runs: [{ text: 'A1' }], kind: 'cell' },
    { runs: [{ text: 'B1' }], kind: 'cell' },
    { runs: [], kind: 'rowEnd' },
    { runs: [{ text: 'A2' }], kind: 'cell' },
    { runs: [{ text: 'B2' }], kind: 'cell' },
    { runs: [], kind: 'rowEnd' },
  ]);
  const model = extractLegacyDocModel(new Uint8Array(bytes), OPTIONS, 'ko');
  const block = model.blocks.find((item) => item.type === 'table');
  assert.ok(block, 'the legacy DOC table is extracted');
  const layout = block!.table!.layout!;
  assert.equal(layout.unit, 'none', 'legacy DOC widths are unknown');
  assert.ok(layout.colWidths.length > 0 && layout.colWidths.every((width) => width === 1), 'legacy DOC placeholder widths are 1');
  assert.equal(layout.headerRows, 0, 'legacy DOC has no header rows');
  assert.equal(layout.cells.length, block!.table!.grid.length * block!.table!.grid[0].length, 'one layout cell per grid slot');
  assert.ok(layout.cells.every((cell) => cell.rowSpan === 1 && cell.colSpan === 1), 'legacy DOC cells are 1x1');
  for (const [rowIndex, row] of block!.table!.grid.entries()) {
    for (const [columnIndex] of row.entries()) {
      assert.ok(layout.cells.some((cell) => cell.row === rowIndex && cell.col === columnIndex), `layout cell ${rowIndex}:${columnIndex} exists`);
    }
  }
});
