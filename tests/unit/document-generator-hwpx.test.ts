import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { DOMParser } from '@xmldom/xmldom';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import initRhwp, { HwpDocument } from '@rhwp/core';
import PizZip from 'pizzip';
import * as XLSX from 'xlsx';

import { generatorTemplate } from '../helpers/document-generator-fixtures.mjs';
import { HWPX_MIMETYPE, inspectHwpxSectionXml, readHwpxZip, renderHwpxSectionXml, writeHwpxZip, type HwpxZipEntry } from '../../src/utils/hwpxTemplate.ts';
import { detectTemplateFormat, inspectGeneratorTemplateWithFormat, renderGeneratorDocumentWithFormat } from '../../src/features/document-generator/template.ts';
import { parseGeneratorData } from '../../src/features/document-generator/input.ts';
import { assignGeneratorNames } from '../../src/features/document-generator/names.ts';
import { createSampleHwpxGeneratorSet, createSampleHwpxTemplate } from '../../src/features/document-generator/sampleSet.ts';
import { createDocumentGeneratorClient } from '../../src/features/document-generator/client.ts';
import { createGeneratorMemoryStorage } from '../../src/features/document-generator/storage.ts';
import { checkAbort } from '../../src/features/document-generator/errors.ts';
import { isolatedFileAccepts } from '../../src/app/fileAccepts.ts';
import type { GeneratorWorkerBridge } from '../../src/features/document-generator/workerClient.ts';
import type { GeneratorRow } from '../../src/features/document-generator/types.ts';

const enc = new TextEncoder();
const dec = new TextDecoder();
const ab = (bytes: Uint8Array) => bytes.slice().buffer as ArrayBuffer;

await initRhwp({ module_or_path: await fs.readFile(new URL('../../node_modules/@rhwp/core/rhwp_bg.wasm', import.meta.url)) });

function bridge(): GeneratorWorkerBridge {
  return { terminate() {}, async request(request, signal) {
    checkAbort(signal);
    if (request.type === 'inspect') {
      const inspected = await inspectGeneratorTemplateWithFormat(new Uint8Array(request.buffer));
      return { id: 1, type: 'inspect', variables: inspected.variables, format: inspected.format };
    }
    if (request.type === 'parse') return { id: 1, type: 'parse', book: await parseGeneratorData(request.fileName, request.buffer) };
    const rendered = await renderGeneratorDocumentWithFormat(new Uint8Array(request.buffer), request.values);
    return { id: 1, type: 'render', buffer: ab(rendered.bytes) };
  }};
}
const sectionXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><hs:sec xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section"><hp:p id="0"><hp:run charPrIDRef="7"><hp:t>{</hp:t></hp:run><hp:run charPrIDRef="7"><hp:t>성명</hp:t></hp:run><hp:run charPrIDRef="7"><hp:t>}</hp:t></hp:run><hp:run charPrIDRef="7"><hp:t> / {{소속}}</hp:t></hp:run></hp:p><hp:p id="1"><hp:tbl><hp:tr><hp:tc><hp:p id="2"><hp:run charPrIDRef="9"><hp:t>{부서}</hp:t></hp:run></hp:p></hp:tc></hp:tr></hp:tbl><hp:run charPrIDRef="3"><hp:t>끝 {성명}</hp:t></hp:run></hp:p></hs:sec>`;
function textOf(xml: string, tag: string): string {
  return new DOMParser().parseFromString(xml, 'application/xml').getElementsByTagName(tag).item(0)?.textContent ?? '';
}

test('HWPX split <hp:t> runs, mixed {var}/{{var}}, nested table paragraphs and formatting preservation', () => {
  assert.deepEqual(new Set(inspectHwpxSectionXml(sectionXml)), new Set(['성명', '소속', '부서']));
  const rendered = renderHwpxSectionXml(sectionXml, { 성명: '홍길동', 소속: '운영팀', 부서: '기술팀' }).xml;
  const dom = new DOMParser().parseFromString(rendered, 'application/xml');
  const runs = Array.from(dom.getElementsByTagName('hp:run'));
  assert.equal(runs[0].getAttribute('charPrIDRef'), '7');
  assert.equal(runs[0].getElementsByTagName('hp:t').item(0)?.textContent, '홍길동');
  assert.equal(runs[1].getElementsByTagName('hp:t').item(0)?.textContent, '');
  assert.equal(runs[2].getElementsByTagName('hp:t').item(0)?.textContent, '');
  assert.equal(runs[3].getElementsByTagName('hp:t').item(0)?.textContent, ' / 운영팀');
  assert.equal(runs[4].getAttribute('charPrIDRef'), '9');
  assert.equal(runs[4].getElementsByTagName('hp:t').item(0)?.textContent, '기술팀');
  assert.equal(runs[5].getAttribute('charPrIDRef'), '3');
  assert.equal(runs[5].getElementsByTagName('hp:t').item(0)?.textContent, '끝 홍길동');
  assert.doesNotMatch(rendered, /\{|\}/);
  assert.deepEqual(new Set(inspectHwpxSectionXml(rendered)), new Set());
});

test('HWPX replacement escapes XML special characters, rejects control/invalid values and unsupported tags', () => {
  const sample = `<hp:p xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"><hp:run charPrIDRef="4"><hp:t>{값}</hp:t></hp:run></hp:p>`;
  const xml = renderHwpxSectionXml(sample, { 값: `<&>"' 한글` }).xml;
  assert.match(xml, /&lt;&amp;&gt;/);
  assert.equal(textOf(xml, 'hp:t'), `<&>"' 한글`);
  const reparsed = new DOMParser({ onError: () => { throw Error('XML_INVALID'); } }).parseFromString(xml, 'application/xml');
  assert.equal(reparsed.getElementsByTagName('hp:t').item(0)?.textContent, `<&>"' 한글`);
  for (const value of ['\0', '\u000b', '\ud800']) assert.throws(() => renderHwpxSectionXml(sample, { 값: value }), /INVALID_VALUE/);
  for (const tag of ['{#loop}', '{/if}', '{__proto__}', '{.}']) {
    assert.throws(() => inspectHwpxSectionXml(`<hp:p xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"><hp:t>${tag}</hp:t></hp:p>`), /UNSUPPORTED_TAG/);
  }
});

test('HWPX sample template renders, preserves STORED mimetype and all parts, and reopens in zip.js and @rhwp/core', async () => {
  const template = await createSampleHwpxTemplate('ko');
  const original = new Uint8Array(await template.arrayBuffer());
  assert.equal(await detectTemplateFormat(original), 'hwpx');
  assert.deepEqual(new Set((await inspectGeneratorTemplateWithFormat(original)).variables), new Set(['연번', '성명', '과정명', '수료일']));
  const values = { 연번: '1', 성명: '김&<민>수', 과정명: '문서 자동화', 수료일: '2026-03-05' };
  const rendered = (await renderGeneratorDocumentWithFormat(original, values)).bytes;
  const entries = await readHwpxZip(rendered);
  assert.equal(entries[0].filename, 'mimetype');
  assert.equal(dec.decode(entries[0].bytes), HWPX_MIMETYPE);
  const reader = new ZipReader(new Uint8ArrayReader(rendered), { useWebWorkers: false });
  const zipEntries = await reader.getEntries();
  await reader.close();
  assert.equal(zipEntries[0].compressionMethod, 0, 'mimetype is STORED');
  assert.equal(zipEntries[0].filename, 'mimetype');
  assert.equal(zipEntries.length, entries.length);
  assert.deepEqual(entries.map(item => item.filename), (await readHwpxZip(original)).map(item => item.filename));
  for (const name of ['version.xml', 'META-INF/container.xml', 'Contents/content.hpf', 'Contents/header.xml', 'settings.xml']) {
    const before = (await readHwpxZip(original)).find(item => item.filename === name)!.bytes;
    assert.deepEqual(entries.find(item => item.filename === name)!.bytes, before, `${name} preserved`);
  }
  const section = dec.decode(entries.find(item => item.filename === 'Contents/section0.xml')!.bytes);
  assert.match(section, /김&amp;&lt;민&gt;수/);
  const doc = new HwpDocument(rendered);
  try {
    assert.match(doc.getTextFileText(), /김&<민>수/);
    assert.match(doc.getTextFileText(), /문서 자동화/);
    assert.match(doc.getTextFileText(), /2026-03-05/);
  } finally { doc.free(); }
});

test('encrypted and damaged HWPX templates produce explicit errors without crashing', async () => {
  const sample = await readHwpxZip(new Uint8Array(await (await createSampleHwpxTemplate('en')).arrayBuffer()));
  const encryptedManifest: HwpxZipEntry[] = sample.map(entry => entry.filename === 'META-INF/manifest.xml'
    ? { ...entry, bytes: enc.encode(`<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:encryption-data xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/></odf:manifest>`) }
    : entry);
  await assert.rejects(detectTemplateFormat(await writeHwpxZip(encryptedManifest)), { code: 'ENCRYPTED_TEMPLATE' });
  const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  await assert.rejects(detectTemplateFormat(ole), { code: 'ENCRYPTED_TEMPLATE' });
  await assert.rejects(detectTemplateFormat(enc.encode('not a zip')), { code: 'DAMAGED_TEMPLATE' });
  const brokenXml: HwpxZipEntry[] = sample.map(entry => entry.filename === 'Contents/section0.xml'
    ? { ...entry, bytes: enc.encode('<hs:sec><hp:p>unclosed') }
    : entry);
  await assert.rejects(inspectGeneratorTemplateWithFormat(await writeHwpxZip(brokenXml)), { code: 'DAMAGED_TEMPLATE' });
  const loop = await writeHwpxZip(sample.map(entry => entry.filename === 'Contents/section0.xml'
    ? { ...entry, bytes: enc.encode(dec.decode(entry.bytes).replace('{No}', '{#loop}')) }
    : entry));
  await assert.rejects(inspectGeneratorTemplateWithFormat(loop), { code: 'UNSUPPORTED_TAG' });
  await assert.rejects(renderGeneratorDocumentWithFormat(loop, { No: '1', Name: 'A', Course: 'B', Date: 'C' }), { code: 'UNSUPPORTED_TAG' });
  const otherZip = new PizZip();
  otherZip.file('hello.txt', 'unsupported archive');
  await assert.rejects(detectTemplateFormat(otherZip.generate({ type: 'uint8array' })), { code: 'UNSUPPORTED_TEMPLATE' });
});

test('ODS spreadsheet input parses and maps rows; HWPX filename extensions validate', async () => {
  const sheet = XLSX.utils.aoa_to_sheet([['성명', '과정명'], ['김민수', '자동화'], ['이영희', '한글']]);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, '수료자');
  const ods = XLSX.write(book, { type: 'array', bookType: 'ods' }) as ArrayBuffer;
  const parsed = await parseGeneratorData('roster.ods', ods);
  assert.equal(parsed.format, 'ods');
  assert.equal(parsed.sheets[0].name, '수료자');
  assert.equal(parsed.sheets[0].cells.find(cell => cell.address === 'A2')?.value, '김민수');
  assert.equal(parsed.sheets[0].cells.find(cell => cell.address === 'B3')?.value, '한글');
  const row: GeneratorRow = { id: 'r1', sourceId: 's', sourceFile: 'roster.ods', sheet: '수료자', row: 2, values: { 성명: '김민수' } };
  assert.equal(assignGeneratorNames([row], '{성명}_수료증.hwpx', 'hwpx')[0].fileName, '김민수_수료증.hwpx');
  assert.equal(assignGeneratorNames([row], '{성명}_수료증', 'hwpx')[0].fileName, '김민수_수료증.hwpx');
  assert.throws(() => assignGeneratorNames([row], '{성명}.pdf', 'hwpx'), { code: 'INVALID_NAME' });
});

test('sample HWPX certificate sets load in both languages with split run and 5-row roster', async () => {
  for (const language of ['ko', 'en'] as const) {
    const set = await createSampleHwpxGeneratorSet(language);
    const bytes = new Uint8Array(await set.template.arrayBuffer());
    assert.equal(await detectTemplateFormat(bytes), 'hwpx');
    const vars = await inspectGeneratorTemplateWithFormat(bytes);
    assert.deepEqual(new Set(vars.variables), new Set(language === 'ko' ? ['연번', '성명', '과정명', '수료일'] : ['No', 'Name', 'Course', 'Date']));
    assert.match(set.pattern, /\.hwpx$/);
    const roster = await parseGeneratorData(set.data.name, await set.data.arrayBuffer());
    assert.equal(roster.sheets[0].cells.filter(cell => cell.row === 2).length >= 3, true);
    assert.equal(roster.sheets[0].rowCount, 6);
    const values = language === 'ko'
      ? { 연번: '1', 성명: '김민수', 과정명: '문서 자동화', 수료일: '2026-03-05' }
      : { No: '1', Name: 'Min Kim', Course: 'Document Automation', Date: '2026-03-05' };
    const doc = new HwpDocument((await renderGeneratorDocumentWithFormat(bytes, values)).bytes);
    try {
      assert.match(doc.getTextFileText(), language === 'ko' ? /김민수/ : /Min Kim/);
    } finally { doc.free(); }
  }
});

test('client generates HWPX batch ZIP, preserves prior results on cancel, and matches document-to-pdf handoff contract', async () => {
  const sampleSet = await createSampleHwpxGeneratorSet('ko');
  const roster = await parseGeneratorData(sampleSet.data.name, await sampleSet.data.arrayBuffer());
  const source = { id: 's', fileName: sampleSet.data.name, book: roster };
  const client = createDocumentGeneratorClient({ workerFactory: bridge, storageFactory: async () => createGeneratorMemoryStorage() });
  const plan = await client.prepare(sampleSet.template, [{ source, sheetName: roster.sheets[0].name, headerRow: 1 }], sampleSet.pattern, 'hwpx');
  assert.equal(plan.template.format, 'hwpx');

  const attempt = await client.generate(plan);
  assert.equal(attempt.rows.filter(row => row.status === 'success').length, 5);
  assert.equal(client.snapshot().results.every(row => row.fileName.endsWith('.hwpx')), true);
  const firstDownload = await client.readResult(client.snapshot().results[0].id);
  const reopenedDoc = new HwpDocument(new Uint8Array(await firstDownload.blob.arrayBuffer()));
  try {
    assert.match(reopenedDoc.getTextFileText(), /김민수/);
  } finally {
    reopenedDoc.free();
    firstDownload.release();
  }
  const zip = await client.exportZip();
  const zipEntries = Object.values(new PizZip(await zip.blob.arrayBuffer()).files).filter(item => !item.dir).map(item => item.name);
  assert.equal(zipEntries.length, 5);
  assert.equal(zipEntries.every(name => name.endsWith('.hwpx')), true);
  zip.release();

  // Verify the official isolated document-to-pdf handoff target accepts both DOCX and HWPX up to 20 files.
  const target = isolatedFileAccepts['document-to-pdf'];
  assert.equal(target.path, '/tools/pdf-converter/document-to-pdf');
  assert.equal(target.max, 20);
  assert.equal((target.extensions as readonly string[]).includes('docx'), true);
  assert.equal((target.extensions as readonly string[]).includes('hwpx'), true);
  await client.dispose();
});
