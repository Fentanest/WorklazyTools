import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { DOMParser } from '@xmldom/xmldom';
import initRhwp, { HwpDocument } from '@rhwp/core';
import * as XLSX from 'xlsx';

import {
  detectHwpxFormat,
  inspectHwpxTemplateBytes,
  readHwpxZip,
  renderHwpxSectionXml,
  renderHwpxTemplateBytes,
  writeHwpxZip,
  HP_NS,
  type HwpxZipEntry,
} from '../../src/utils/hwpxTemplate.ts';
import { detectTemplateFormat, inspectGeneratorTemplate } from '../../src/features/document-generator/template.ts';
import { parseGeneratorTsv } from '../../src/features/document-generator/input.ts';
import { mapGeneratorRows, cellDisplayValue } from '../../src/features/document-generator/mapping.ts';
import { buildLivePreview } from '../../src/features/document-generator/livePreview.ts';
import { GeneratorError } from '../../src/features/document-generator/errors.ts';
import type { SpreadsheetBookData, SpreadsheetCellData, SpreadsheetSheetData } from '../../src/features/spreadsheet-core/inputAdapter.ts';
import { createSampleHwpxTemplate } from '../../src/features/document-generator/sampleSet.ts';
import { parseHwpxDocument } from '../../src/features/pre-send-check/parsers/hwpxParser.ts';
import { runPreflightAudit } from '../../src/features/pre-send-check/detectors/runPreflightAudit.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const HP = 'http://www.hancom.co.kr/hwpml/2011/paragraph';
const TINY_PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);

await initRhwp({ module_or_path: await fs.readFile(new URL('../../node_modules/@rhwp/core/rhwp_bg.wasm', import.meta.url)) });

function parse(xml: string) {
  return new DOMParser({ onError: () => { throw Error('XML_INVALID'); } }).parseFromString(xml, 'application/xml');
}

test('masterpage0 placeholders are extracted and rendered alongside section0', async () => {
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><hs:sec xmlns:hp="${HP}" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section"><hp:p id="0"><hp:run charPrIDRef="0"><hp:t>머리글 {머리글}</hp:t></hp:run></hp:p></hs:sec>`;
  const entries: HwpxZipEntry[] = [{ filename: 'Contents/masterpage0.xml', bytes: encoder.encode(xml) }];
  assert.deepEqual(inspectHwpxTemplateBytes(entries), ['머리글']);
  const rendered = await readHwpxZip(await renderHwpxTemplateBytes(entries, { 머리글: '운영팀' }));
  const master = rendered.find(entry => entry.filename === 'Contents/masterpage0.xml');
  assert.ok(master);
  assert.match(decoder.decode(master.bytes), /머리글 운영팀/);
});

test('linesegarray is removed only from replaced paragraphs', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><hs:sec xmlns:hp="${HP}" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section"><hp:p id="0"><hp:run charPrIDRef="0"><hp:t>이름 {이름}</hp:t></hp:run><hp:linesegarray><hp:seg id="0"/></hp:linesegarray></hp:p><hp:p id="1"><hp:run charPrIDRef="0"><hp:t>그대로</hp:t></hp:run><hp:linesegarray><hp:seg id="1"/></hp:linesegarray></hp:p></hs:sec>`;
  const rendered = renderHwpxSectionXml(xml, { 이름: '홍길동' }).xml;
  const dom = parse(rendered);
  const paragraphs = Array.from(dom.getElementsByTagNameNS(HP_NS, 'p'));
  const directChildren = (paragraph: any, local: string) => Array.from(paragraph.childNodes).filter((node: any) => node.nodeType === 1 && node.localName === local);
  assert.equal(directChildren(paragraphs[0], 'linesegarray').length, 0);
  assert.equal(directChildren(paragraphs[1], 'linesegarray').length, 1);
  assert.equal(paragraphs[0].getElementsByTagNameNS(HP_NS, 't').item(0)?.textContent, '이름 홍길동');
});

test('line breaks in replacement values stay inside the hp:t element as hp:lineBreak', () => {
  const xml = `<hp:p xmlns:hp="${HP}"><hp:run charPrIDRef="3"><hp:t id="text-1">{값}</hp:t></hp:run></hp:p>`;
  for (const [value, lines] of [['줄1\n줄2', ['줄1', '줄2']], ['a\r\n\r\nb', ['a', '', 'b']]] as const) {
    const rendered = renderHwpxSectionXml(xml, { 값: value }).xml;
    assert.match(rendered, /hp:lineBreak/);
    const dom = parse(rendered);
    const runs = Array.from(dom.getElementsByTagNameNS(HP_NS, 'run'));
    assert.equal(runs.length, 1);
    const runChildren = Array.from(runs[0].childNodes).filter((node: any) => node.nodeType === 1) as any[];
    assert.equal(runChildren.length, 1);
    assert.equal(runChildren[0].localName, 't');
    assert.equal(runChildren[0].getAttribute('id'), 'text-1');
    assert.equal(runChildren[0].namespaceURI, HP_NS);
    assert.equal(runChildren[0].prefix, 'hp');
    const textChildren = Array.from(runChildren[0].childNodes) as any[];
    assert.equal(textChildren.filter((child: any) => child.nodeType === 1 && child.localName === 'lineBreak').length, lines.length - 1);
    assert.equal(textChildren.filter((child: any) => child.nodeType === 1).every((child: any) => child.namespaceURI === HP_NS && child.prefix === 'hp'), true);
    const extracted: string[] = [''];
    for (const child of textChildren) {
      if (child.nodeType === 1 && child.localName === 'lineBreak') extracted.push('');
      else if (child.nodeType === 3 || child.nodeType === 4) extracted[extracted.length - 1] += child.nodeValue ?? '';
    }
    assert.deepEqual(extracted, [...lines]);
  }
});

test('replacement line breaks survive in @rhwp/core paragraph text', async () => {
  const sample = await readHwpxZip(new Uint8Array(await (await createSampleHwpxTemplate('ko')).arrayBuffer()));
  const rendered = await renderHwpxTemplateBytes(sample, { 연번: '1', 성명: '서울시 중구\n세종대로 110', 과정명: '문서 자동화', 수료일: '2026-03-05' });
  const output = await readHwpxZip(rendered);
  const preview = output.find(entry => entry.filename === 'Preview/PrvText.txt');
  assert.ok(preview);
  assert.ok(decoder.decode(preview.bytes).includes('서울시 중구\n세종대로 110'));
  const doc = new HwpDocument(rendered);
  try {
    const text = String(JSON.parse(doc.getTextFileText()));
    assert.ok(text.includes('서울시 중구\n세종대로 110'));
    assert.equal(text.includes('서울시 중구세종대로 110'), false);
  } finally {
    doc.free();
  }
});

test('rendered HWPX refreshes preview text, removes PrvImage, and has zero H5 findings', async () => {
  const sample = await readHwpxZip(new Uint8Array(await (await createSampleHwpxTemplate('ko')).arrayBuffer()));
  const entries: HwpxZipEntry[] = sample.map(entry => {
    if (entry.filename === 'Preview/PrvText.txt') return { ...entry, bytes: encoder.encode('2024 김철수') };
    if (entry.filename === 'Contents/content.hpf') {
      const text = decoder.decode(entry.bytes).replace('</opf:manifest>', '<opf:item id="previewImage" href="Preview/PrvImage.png" media-type="image/png"/></opf:manifest>');
      return { ...entry, bytes: encoder.encode(text) };
    }
    return entry;
  });
  entries.push({ filename: 'Preview/PrvImage.png', bytes: TINY_PNG });

  const beforeBytes = await writeHwpxZip(entries);
  const before = await parseHwpxDocument(beforeBytes, 'before.hwpx');
  const beforeFindings = runPreflightAudit(before, { language: 'ko', referenceDate: '2026-12-28' }).findings.filter(finding => finding.ruleId === 'H5');
  assert.ok(beforeFindings.length >= 1);

  const values = { 연번: '1', 성명: '김민수', 과정명: '문서 자동화', 수료일: '2026-03-05' };
  const rendered = await renderHwpxTemplateBytes(entries, values);
  const output = await readHwpxZip(rendered);
  assert.equal(output.some(entry => entry.filename === 'Preview/PrvImage.png'), false);
  const hpf = output.find(entry => entry.filename === 'Contents/content.hpf');
  assert.ok(hpf);
  assert.doesNotMatch(decoder.decode(hpf.bytes), /Preview\/PrvImage\.png/);
  const preview = output.find(entry => entry.filename === 'Preview/PrvText.txt');
  assert.ok(preview);
  const previewText = decoder.decode(preview.bytes);
  assert.match(previewText, /김민수/);
  assert.doesNotMatch(previewText, /2024|김철수/);

  const after = await parseHwpxDocument(rendered, 'after.hwpx');
  const afterFindings = runPreflightAudit(after, { language: 'ko', referenceDate: '2026-12-28' }).findings.filter(finding => finding.ruleId === 'H5');
  assert.equal(afterFindings.length, 0);
});

test('legacy non-encrypted HWP is classified and rejected separately from encrypted OLE', async () => {
  const fixture = new Uint8Array(await fs.readFile(new URL('../fixtures/document-converters/sample.hwp', import.meta.url)));
  assert.equal(await detectHwpxFormat(fixture), 'legacy_hwp');
  await assert.rejects(detectTemplateFormat(fixture), (error: any) => error instanceof GeneratorError && error.code === 'LEGACY_HWP_TEMPLATE');
  assert.throws(() => inspectGeneratorTemplate(fixture), (error: any) => error instanceof GeneratorError && error.code === 'LEGACY_HWP_TEMPLATE');

  const compound = XLSX.CFB.read(fixture.slice(), { type: 'array' });
  const headerIndex = compound.FullPaths.findIndex((path: string) => path.endsWith('/FileHeader'));
  assert.ok(headerIndex >= 0);
  const header = new Uint8Array(compound.FileIndex[headerIndex].content);
  header[36] = 0x02;
  compound.FileIndex[headerIndex].content = header;
  const encryptedBytes = new Uint8Array(XLSX.CFB.write(compound, { type: 'buffer' }));
  assert.equal(await detectHwpxFormat(encryptedBytes), 'encrypted');
  await assert.rejects(detectTemplateFormat(encryptedBytes), (error: any) => error instanceof GeneratorError && error.code === 'ENCRYPTED_TEMPLATE');

  const other = XLSX.CFB.utils.cfb_new();
  XLSX.CFB.utils.cfb_add(other, '/EncryptedPackage', new Uint8Array([1, 2, 3]));
  const encryptedPackageBytes = new Uint8Array(XLSX.CFB.write(other, { type: 'buffer' }));
  assert.equal(await detectHwpxFormat(encryptedPackageBytes), 'encrypted');

  const doc = XLSX.CFB.utils.cfb_new();
  XLSX.CFB.utils.cfb_add(doc, '/WordDocument', new Uint8Array([1, 2, 3]));
  const docBytes = new Uint8Array(XLSX.CFB.write(doc, { type: 'buffer' }));
  assert.equal(await detectHwpxFormat(docBytes), 'unsupported');
  await assert.rejects(detectTemplateFormat(docBytes), (error: any) => error instanceof GeneratorError && error.code === 'UNSUPPORTED_TEMPLATE');
});

function bookFromRows(rows: SpreadsheetCellData[][], columnCount = 4): SpreadsheetBookData {
  const sheet: SpreadsheetSheetData = {
    name: 'Sheet1', rowCount: rows.length, columnCount: 0, cells: [], merges: [], tables: [],
    rowLineage: rows.map((_, index) => ({ id: `row:${index + 1}`, sourceRow: index + 1 })),
    columnLineage: Array.from({ length: columnCount }, (_, index) => ({ id: `column:${index + 1}`, sourceColumn: index + 1 })),
  };
  rows.forEach((row, rowIndex) => row.forEach((cell, columnIndex) => {
    sheet.cells.push(cell);
    sheet.columnCount = Math.max(sheet.columnCount, columnIndex + 1);
  }));
  return { format: 'csv', date1904: false, supportsStyleComparison: false, definedNames: [], sheets: [sheet] };
}

function cell(row: number, column: number, value: SpreadsheetCellData['value'], extra: Partial<SpreadsheetCellData> = {}): SpreadsheetCellData {
  return {
    row, column, address: `${String.fromCharCode(64 + column)}${row}`, type: typeof value === 'number' ? 'number' : typeof value === 'string' ? 'string' : value instanceof Date ? 'date' : 'blank',
    value, sourceRow: row, sourceColumn: column, rowLineageId: `row:${row}`, columnLineageId: `column:${column}`,
    displayValue: value instanceof Date ? value.toISOString().slice(0, 10) : value === null ? '' : String(value),
    ...extra,
  };
}

test('TSV paste parses quoted cells and formatting toggles work in mapping and live preview', () => {
  const book = parseGeneratorTsv('name\tamount\twhen\n"홍\t길동"\t1234567\t2026-03-05\n\n이영희\t2500\t45292\n');
  assert.equal(book.sheets[0].rowCount, 4);
  const source = { id: 'tsv', fileName: 'pasted-table-1.tsv', book };
  const base = { source, sheetName: 'Sheet1', headerRow: 1 };

  const skipped = mapGeneratorRows([base], ['name', 'amount', 'when'], { skipEmptyRows: true });
  assert.equal(skipped.length, 2);
  assert.equal(skipped[0].values.name, '홍\t길동');
  const kept = mapGeneratorRows([base], ['name', 'amount', 'when'], { skipEmptyRows: false });
  assert.equal(kept.length, 3);
  assert.equal(kept[1].values.name, '');

  const formatted = mapGeneratorRows([base], ['name', 'amount', 'when'], { skipEmptyRows: true, thousandsSeparator: true, excelDate: true });
  assert.equal(formatted[0].values.amount, '1,234,567');
  assert.equal(formatted[0].values.when, '2026-03-05');
  assert.equal(formatted[1].values.amount, '2,500');
  assert.equal(formatted[1].values.when, '45,292');

  const dateBook = bookFromRows([
    [cell(1, 1, 'name'), cell(1, 2, 'when'), cell(1, 3, 'amount')],
    [cell(2, 1, '홍길동'), cell(2, 2, 45292, { type: 'date', numberFormat: 'yyyy-mm-dd', displayValue: '3/5/2026' }), cell(2, 3, 1234567, { numberFormat: '0' })],
    [cell(3, 1, ''), cell(3, 2, null), cell(3, 3, null)],
  ], 3);
  const dateSource = { id: 'date', fileName: 'dates.xlsx', book: dateBook };
  const options = { skipEmptyRows: true, thousandsSeparator: true, excelDate: true };
  const mappedDate = mapGeneratorRows([{ source: dateSource, sheetName: 'Sheet1', headerRow: 1 }], ['name', 'when', 'amount'], options);
  assert.equal(mappedDate.length, 1);
  assert.equal(mappedDate[0].values.when, '2024-01-01');
  assert.equal(mappedDate[0].values.amount, '1,234,567');
  const preview = buildLivePreview(
    [{ source: dateSource, draft: { sheetName: 'Sheet1', headerRow: 1, variableColumns: { name: 1, when: 2, amount: 3 } } }],
    ['name', 'when', 'amount'], '{name}.docx', 3, 'docx', options,
  );
  assert.equal(preview.rows[0].cells.when.value, '2024-01-01');
  assert.equal(preview.rows[0].cells.amount.value, '1,234,567');
  assert.equal(cellDisplayValue(dateBook.sheets[0].cells.find(item => item.row === 2 && item.column === 2), { excelDate: true }), '2024-01-01');
});
