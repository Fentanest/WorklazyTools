import assert from 'node:assert/strict';
import test from 'node:test';
import ExcelJS from 'exceljs';
import { BlobReader, BlobWriter, TextWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { detectDeepKind } from '../../src/features/folder-compare/deep.ts';
import { buildFolderManifestCsv, buildFolderManifestXlsx, deltaEntries, rowStatus } from '../../src/features/folder-compare/export.ts';
import { FolderOwner, type RowView } from '../../src/features/folder-compare/owner.ts';

const file = (name: string, contents: string) => new File([contents], name);
const rows: RowView[] = [
  { key: 'changed.txt', left: [{ id: 'l1', path: 'changed.txt', size: 120, directory: false }], right: [{ id: 'r1', path: 'changed.txt', size: 240, directory: false }], pairing: 'matched', content: 'different', integrity: 'verified' },
  { key: '=SUM(1,1).csv', left: [], right: [{ id: 'r2', path: '=SUM(1,1).csv', size: 10, directory: false }], pairing: 'right-only', content: 'pending', integrity: 'unchecked', reason: '+cmd|calc' },
  { key: 'same.txt', left: [{ id: 'l3', path: 'same.txt', size: 5, directory: false }], right: [{ id: 'r3', path: 'same.txt', size: 5, directory: false }], pairing: 'matched', content: 'equal', integrity: 'verified' },
];

test('deep comparison kind follows file extension', () => {
  for (const name of ['a.xlsx', 'a.xlsm', 'a.xls', 'a.xlsb', 'a.csv']) assert.equal(detectDeepKind(name), 'excel', name);
  for (const name of ['a.docx', 'a.doc']) assert.equal(detectDeepKind(name), 'word', name);
  for (const name of ['a.hwp', 'a.hwpx', 'a.hml']) assert.equal(detectDeepKind(name), 'hwp', name);
  assert.equal(detectDeepKind('a.PDF'), 'pdf');
  for (const name of ['a.png', 'a.jpg', 'a.jpeg', 'a.webp', 'a.gif', 'a.bmp']) assert.equal(detectDeepKind(name), 'image', name);
  assert.equal(detectDeepKind('notes.txt'), 'text');
  assert.equal(detectDeepKind('README'), 'text');
});

test('manifest CSV carries BOM, size delta, escaping and formula-injection guard', () => {
  const csv = buildFolderManifestCsv(rows, 'en');
  assert.equal(csv.startsWith('\ufeff'), true);
  assert.match(csv, /Status,Path,Original size,Revised size,Size change,Integrity,Reason/);
  assert.match(csv, /Different bytes,changed\.txt,120,240,120,Integrity verified/);
  assert.match(csv, /"'=SUM\(1,1\)\.csv"/);
  assert.match(csv, /,'\+cmd\|calc\r\n/);
  assert.deepEqual(deltaEntries(rows).map(entry => entry.path), ['changed.txt', '=SUM(1,1).csv']);
  assert.equal(rowStatus(rows[1]), 'right-only');
});

test('manifest XLSX contains summary and change sheets with guarded text cells', async () => {
  const blob = await buildFolderManifestXlsx(rows, 'ko');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(new Uint8Array(await blob.arrayBuffer()));
  assert.deepEqual(workbook.worksheets.map(sheet => sheet.name), ['요약', '변경 목록']);
  assert.deepEqual(workbook.worksheets[0].getRow(1).values?.slice(1), ['상태', '건수']);
  assert.equal(workbook.worksheets[1].getRow(3).getCell(2).value, "'=SUM(1,1).csv");
});

test('owner delta ZIP streams only changed and added revised files', async () => {
  const owner = new FolderOwner();
  try {
    await owner.compare(1,
      { kind: 'files', files: [file('same.txt', 'same'), file('changed.txt', 'old'), file('removed.txt', 'gone')] },
      { kind: 'files', files: [file('same.txt', 'same'), file('changed.txt', 'new'), file('added.txt', 'fresh')] },
      {}, () => {});
    const blob = await owner.delta(1);
    assert.equal(blob.type, 'application/zip');
    const reader = new ZipReader(new BlobReader(blob));
    const found = new Map<string, string>();
    for (const entry of await reader.getEntries()) found.set(entry.filename, await entry.getData(new TextWriter()));
    await reader.close();
    assert.deepEqual([...found.entries()].sort(), [['added.txt', 'fresh'], ['changed.txt', 'new']]);
  } finally { await owner.clear(2); }
});

test('empty delta ZIP is still a valid archive when no files changed or were added', async () => {
  const owner = new FolderOwner();
  try {
    await owner.compare(1,
      { kind: 'files', files: [file('same.txt', 'same')] },
      { kind: 'files', files: [file('same.txt', 'same')] },
      {}, () => {});
    const reader = new ZipReader(new BlobReader(await owner.delta(1)));
    assert.deepEqual(await reader.getEntries(), []);
    await reader.close();
  } finally { await owner.clear(2); }
});
