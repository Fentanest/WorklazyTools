import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import JSZip from "jszip";
import officeCrypto from "officecrypto-tool";
import textToDoc from "legacy-word-doc-reader/src/textToDoc.js";
import * as XLSX from "xlsx";

import { HWPX_MIMETYPE, readHwpxZip, writeHwpxZip, type HwpxZipEntry } from "../../src/utils/hwpxTemplate.ts";
import { PREFLIGHT_LIMITS, PreflightError, type PatchPlan, type PreflightDocument } from "../../src/features/pre-send-check/types.ts";
import {
  computeSha256Hex,
  sniffPreflightFormat,
  validateDocumentPairFamily,
} from "../../src/features/pre-send-check/parsers/formatSniffer.ts";
import { parseOleContainerSummary } from "../../src/features/pre-send-check/parsers/oleSummaryParser.ts";
import { parseHwpxDocument } from "../../src/features/pre-send-check/parsers/hwpxParser.ts";
import { auditDraftDebris } from "../../src/features/pre-send-check/detectors/draftDebrisAuditor.ts";
import { parseDocxDocument } from "../../src/features/pre-send-check/parsers/docxParser.ts";
import { parseDocDocument } from "../../src/features/pre-send-check/parsers/docParser.ts";
import { patchHwpxDocument } from "../../src/features/pre-send-check/patchers/hwpxPatcher.ts";
import { patchDocxDocument } from "../../src/features/pre-send-check/patchers/docxPatcher.ts";
import { verifyPatchedArchive } from "../../src/features/pre-send-check/patchers/verifyPatchedArchive.ts";
import {
  createSampleDocx,
  createSampleExifJpeg,
  createSampleHwpx,
  createSamplePredecessorHwpx,
} from "../../src/features/pre-send-check/sampleFixtures.ts";

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: false });
const TINY_PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

function u32le(value: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, true);
  return bytes;
}
function u16le(value: number): Uint8Array {
  const bytes = new Uint8Array(2);
  new DataView(bytes.buffer).setUint16(0, value, true);
  return bytes;
}
function concatParts(parts: Uint8Array[]): Uint8Array {
  const output = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}
function pad4(bytes: Uint8Array): Uint8Array {
  const remainder = (4 - (bytes.length % 4)) % 4;
  return remainder ? concatParts([bytes, new Uint8Array(remainder)]) : bytes;
}
function typedProperty(pid: number, type: number, payload: Uint8Array): { pid: number; bytes: Uint8Array } {
  return { pid, bytes: pad4(concatParts([u32le(type), payload])) };
}
function lpstr(value: Uint8Array): Uint8Array {
  return concatParts([u32le(value.length + 1), value, new Uint8Array([0])]);
}
function lpwstr(value: string): Uint8Array {
  const units: number[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    units.push(code & 0xff, code >>> 8);
  }
  units.push(0, 0);
  return concatParts([u32le(value.length + 1), Uint8Array.from(units)]);
}
function buildPropertySet(entries: Array<{ pid: number; bytes: Uint8Array }>, secondSection?: Array<{ pid: number; bytes: Uint8Array }>): Uint8Array {
  const section = (items: Array<{ pid: number; bytes: Uint8Array }>): Uint8Array => {
    const directory: Uint8Array[] = [];
    const values: Uint8Array[] = [];
    let offset = 8 + items.length * 8;
    for (const item of items) {
      directory.push(u32le(item.pid), u32le(offset));
      values.push(item.bytes);
      offset += item.bytes.length;
    }
    const size = 8 + directory.reduce((sum, item) => sum + item.length, 0) + values.reduce((sum, item) => sum + item.length, 0);
    return concatParts([u32le(size), u32le(items.length), ...directory, ...values]);
  };
  const sections = secondSection ? [section(entries), section(secondSection)] : [section(entries)];
  const summaryFmtid = Uint8Array.from([0xe0, 0x85, 0x9f, 0xf2, 0xf9, 0x4f, 0x68, 0x10, 0xab, 0x91, 0x08, 0x00, 0x2b, 0x27, 0xb3, 0xd9]);
  const userFmtid = Uint8Array.from([0x05, 0xd5, 0xcd, 0xd5, 0x9c, 0x2e, 0x1b, 0x10, 0x93, 0x97, 0x08, 0x00, 0x2b, 0x2c, 0xf9, 0xae]);
  let offset = 28 + sections.length * 20;
  const sectionHeaders: Uint8Array[] = [];
  sections.forEach((sectionBytes, index) => {
    sectionHeaders.push(index === 0 ? summaryFmtid : userFmtid, u32le(offset));
    offset += sectionBytes.length;
  });
  const header = concatParts([
    new Uint8Array([0xfe, 0xff, 0x00, 0x00]),
    u32le(0),
    new Uint8Array(16),
    u32le(sections.length),
    ...sectionHeaders,
  ]);
  return concatParts([header, ...sections]);
}

function buildCfb(entries: Array<{ path: string; bytes: Uint8Array }>): Uint8Array {
  const cfb = XLSX.CFB.utils.cfb_new();
  for (const entry of entries) XLSX.CFB.utils.cfb_add(cfb, entry.path, Buffer.from(entry.bytes));
  const output = XLSX.CFB.write(cfb, { type: "buffer" }) as Buffer;
  return new Uint8Array(output);
}

async function buildZip(entries: Array<{ name: string; bytes: Uint8Array }>): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const entry of entries) zip.file(entry.name, entry.bytes);
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

async function buildMinimalDocx(input: {
  bodyXml: string;
  customXml?: string;
  commentsXml?: string;
  extraDocumentRels?: string;
  extraEntries?: Array<{ name: string; bytes: Uint8Array }>;
}): Promise<Uint8Array> {
  const overrides = [
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>',
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>',
  ];
  const rootRels = [
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>',
  ];
  const documentRels = [
    '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
    ...(input.extraDocumentRels ? [input.extraDocumentRels] : []),
  ];
  if (input.customXml) {
    overrides.push('<Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/>');
    rootRels.push('<Relationship Id="rIdCustom" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties" Target="docProps/custom.xml"/>');
  }
  if (input.commentsXml) {
    overrides.push('<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>');
    documentRels.push('<Relationship Id="rIdComments" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>');
  }
  const documentXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
    + ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
    + ' xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"'
    + ' xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
    + ' xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
    + `<w:body>${input.bodyXml}<w:sectPr/></w:body></w:document>`;
  const entries: Array<{ name: string; bytes: Uint8Array }> = [
    {
      name: "[Content_Types].xml",
      bytes: enc.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        + '<Default Extension="xml" ContentType="application/xml"/>'
        + `${overrides.join("")}</Types>`),
    },
    {
      name: "_rels/.rels",
      bytes: enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rootRels.join("")}</Relationships>`),
    },
    { name: "word/document.xml", bytes: enc.encode(documentXml) },
    {
      name: "word/_rels/document.xml.rels",
      bytes: enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${documentRels.join("")}</Relationships>`),
    },
    {
      name: "word/styles.xml",
      bytes: enc.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>'),
    },
    ...(input.customXml ? [{ name: "docProps/custom.xml", bytes: enc.encode(input.customXml) }] : []),
    ...(input.commentsXml ? [{ name: "word/comments.xml", bytes: enc.encode(input.commentsXml) }] : []),
    ...(input.extraEntries ?? []),
  ];
  return buildZip(entries);
}

async function buildMinimalHwpx(sectionXml: string, options: { headerXml?: string; containerXml?: string; previewText?: string } = {}): Promise<Uint8Array> {
  const contentHpf = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<opf:package xmlns:opf="http://www.idpf.org/2007/opf/" xmlns:dc="http://purl.org/dc/elements/1.1/" version="" unique-identifier="" id="">'
    + '<opf:metadata><dc:title>Patch Fixture</dc:title>'
    + '<opf:meta name="creator" content="Prev Author"/>'
    + '<opf:meta name="lastModifiedBy" content="Prev Editor"/>'
    + "</opf:metadata>"
    + "<opf:manifest>"
    + '<opf:item id="header" href="Contents/header.xml" media-type="application/xml"/>'
    + '<opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/>'
    + '<opf:item id="previewText" href="Preview/PrvText.txt" media-type="text/plain"/>'
    + '<opf:item id="previewImage" href="Preview/PrvImage.png" media-type="image/png"/>'
    + '<opf:item id="image1" href="BinData/sample.jpg" media-type="image/jpeg"/>'
    + "</opf:manifest>"
    + '<opf:spine><opf:itemref idref="header" linear="yes"/><opf:itemref idref="section0" linear="yes"/></opf:spine>'
    + "</opf:package>";
  const header = options.headerXml ?? ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<hh:head xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" version="1.2" secCnt="1">'
    + '<hh:beginNum page="1" footnote="1" endnote="1" pic="1" tbl="1" equation="1"/>'
    + '<hh:refList><hh:charProperties itemCnt="2">'
    + '<hh:charPr id="0" height="1000" textColor="#000000" shadeColor="#FFFFFF" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="0"/>'
    + '<hh:charPr id="1" height="1000" textColor="#1D4ED8" shadeColor="#FFFFFF" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="0"/>'
    + "</hh:charProperties></hh:refList></hh:head>");
  const entries: HwpxZipEntry[] = [
    { filename: "mimetype", bytes: enc.encode(HWPX_MIMETYPE) },
    { filename: "META-INF/manifest.xml", bytes: enc.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>') },
    ...(options.containerXml ? [{ filename: "META-INF/container.xml", bytes: enc.encode(options.containerXml) }] : []),
    { filename: "Contents/content.hpf", bytes: enc.encode(contentHpf) },
    { filename: "Contents/header.xml", bytes: enc.encode(header) },
    { filename: "Contents/section0.xml", bytes: enc.encode(sectionXml) },
    { filename: "Preview/PrvText.txt", bytes: enc.encode(options.previewText ?? "Old preview cache") },
    { filename: "Preview/PrvImage.png", bytes: TINY_PNG },
    { filename: "BinData/sample.jpg", bytes: createSampleExifJpeg("en") },
    { filename: "BinData/keep.bin", bytes: enc.encode("KEEP-UNCHANGED") },
    { filename: "DocHistory/VersionLog0", bytes: enc.encode("version-1") },
  ];
  return writeHwpxZip(entries);
}

function findSegment(document: PreflightDocument, contains: string) {
  const segment = document.segments.find((candidate) => candidate.text.includes(contains));
  assert.ok(segment, `segment containing ${contains}`);
  return segment;
}

test("formatSniffer detects real formats, extension mismatches, corrupt containers, size limits, and pair families", async () => {
  const hwpx = await createSampleHwpx("ko");
  const hwpxSniff = await sniffPreflightFormat(hwpx, "sample.hwpx");
  assert.equal(hwpxSniff.actualFormat, "hwpx");
  assert.equal(hwpxSniff.extensionMismatch, false);
  const hwpxRenamed = await sniffPreflightFormat(hwpx, "renamed.hwp");
  assert.equal(hwpxRenamed.actualFormat, "hwpx");
  assert.equal(hwpxRenamed.extensionMismatch, true);

  const docx = await createSampleDocx("ko");
  const docxRenamed = await sniffPreflightFormat(docx, "renamed.doc");
  assert.equal(docxRenamed.actualFormat, "docx");
  assert.equal(docxRenamed.extensionMismatch, true);

  const hwpHeader = new Uint8Array(64);
  const signature = "HWP Document File";
  for (let index = 0; index < signature.length; index += 1) hwpHeader[index] = signature.charCodeAt(index);
  const oleHwp = buildCfb([{ path: "/FileHeader", bytes: hwpHeader }]);
  const hwpRenamed = await sniffPreflightFormat(oleHwp, "renamed.hwpx");
  assert.equal(hwpRenamed.actualFormat, "hwp");
  assert.equal(hwpRenamed.extensionMismatch, true);

  const encryptedHwpHeader = hwpHeader.slice();
  encryptedHwpHeader[36] = 0x02;
  const encryptedHwpSniff = await sniffPreflightFormat(buildCfb([{ path: "/FileHeader", bytes: encryptedHwpHeader }]), "encrypted.hwp");
  assert.equal(encryptedHwpSniff.format, "hwp");
  assert.equal(encryptedHwpSniff.encrypted, true);

  const distributionHeader = hwpHeader.slice();
  distributionHeader[36] = 0x04;
  await assert.rejects(sniffPreflightFormat(buildCfb([{ path: "/FileHeader", bytes: distributionHeader }]), "distribution.hwp"), (error: unknown) => error instanceof PreflightError && error.code === "DISTRIBUTION_LOCKED");
  const scriptHeader = hwpHeader.slice();
  scriptHeader[36] = 0x08;
  const scriptSniff = await sniffPreflightFormat(buildCfb([{ path: "/FileHeader", bytes: scriptHeader }]), "script.hwp");
  assert.equal(scriptSniff.format, "hwp");
  assert.equal(scriptSniff.actualFormat, "hwp");
  const drmHeader = hwpHeader.slice();
  drmHeader[36] = 0x10;
  await assert.rejects(sniffPreflightFormat(buildCfb([{ path: "/FileHeader", bytes: drmHeader }]), "drm.hwp"), (error: unknown) => error instanceof PreflightError && error.code === "DRM_PROTECTED");

  const encryptedDocStream = new Uint8Array(32);
  encryptedDocStream[0x0a] = 0x00;
  encryptedDocStream[0x0b] = 0x01;
  await assert.rejects(sniffPreflightFormat(buildCfb([{ path: "/WordDocument", bytes: encryptedDocStream }]), "encrypted.doc"), (error: unknown) => error instanceof PreflightError && error.code === "ENCRYPTED_DOCUMENT");
  const encryptedDocx = await sniffPreflightFormat(buildCfb([
    { path: "/EncryptedPackage", bytes: Uint8Array.from([1, 2, 3]) },
    { path: "/EncryptionInfo", bytes: Uint8Array.from([4, 5]) },
  ]), "encrypted.docx");
  assert.equal(encryptedDocx.actualFormat, "docx");
  assert.equal(encryptedDocx.encrypted, true);

  await assert.rejects(sniffPreflightFormat(Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5]), "broken.hwpx"), (error: unknown) => error instanceof PreflightError && error.code === "CORRUPT_CONTAINER");
  await assert.rejects(sniffPreflightFormat(Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 1, 2, 3]), "broken.hwp"), (error: unknown) => error instanceof PreflightError && error.code === "CORRUPT_CONTAINER");
  await assert.rejects(sniffPreflightFormat(new Uint8Array(PREFLIGHT_LIMITS.maxFileBytes + 1), "too-big.hwpx"), (error: unknown) => error instanceof PreflightError && error.code === "FILE_TOO_LARGE");

  assert.throws(() => validateDocumentPairFamily("docx", "hwp"), (error: unknown) => error instanceof PreflightError && error.code === "PAIR_FAMILY_MISMATCH");
  assert.doesNotThrow(() => validateDocumentPairFamily("docx", "doc"));
  assert.doesNotThrow(() => validateDocumentPairFamily("hwpx", "hwp"));

  assert.equal(await computeSha256Hex(enc.encode("abc")), createHash("sha256").update("abc").digest("hex"));
});

test("oleSummaryParser reads CP949 and UTF-16LE property sets, fails gate on broken CP949, and detects H14/H13", () => {
  const cp949Title = Uint8Array.from([0xb0, 0xa1, 0xbb, 0xf3]);
  const cp949Stream = buildPropertySet([
    typedProperty(1, 0x0002, u16le(949)),
    typedProperty(2, 0x001e, lpstr(cp949Title)),
    typedProperty(4, 0x001e, lpstr(enc.encode("Former"))),
  ]);
  const cfb = buildCfb([
    { path: "/\u0005SummaryInformation", bytes: cp949Stream },
    { path: "/DocHistory/VersionLog0", bytes: enc.encode("hist") },
    { path: "/ObjectPool/Workbook", bytes: enc.encode("book") },
  ]);
  const summary = parseOleContainerSummary(cfb);
  assert.equal(summary.metadata.status, "ok");
  assert.equal(summary.metadata.title, "가상");
  assert.equal(summary.metadata.creator, "Former");
  assert.equal(summary.documentHistory.present, true);
  assert.equal(summary.documentHistory.versionCount, 1);
  assert.ok(summary.documentHistory.entries.some((entry) => entry.includes("VersionLog0")));
  assert.ok(summary.embeddedObjects.some((item) => item.kind === "excel" && item.internalPath.includes("Workbook")));

  const utf16Stream = buildPropertySet([
    typedProperty(1, 0x0002, u16le(1200)),
    typedProperty(2, 0x001f, lpwstr("제목가상")),
    typedProperty(8, 0x001f, lpwstr("작성자예시")),
  ]);
  const utf16 = parseOleContainerSummary(buildCfb([{ path: "/\u0005HwpSummaryInformation", bytes: utf16Stream }]));
  assert.equal(utf16.metadata.status, "ok");
  assert.equal(utf16.metadata.title, "제목가상");
  assert.equal(utf16.metadata.lastModifiedBy, "작성자예시");

  const brokenStream = buildPropertySet([
    typedProperty(1, 0x0002, u16le(949)),
    typedProperty(2, 0x001e, lpstr(Uint8Array.from([0xff]))),
    typedProperty(4, 0x001e, lpstr(enc.encode("StillReadable"))),
  ]);
  const broken = parseOleContainerSummary(buildCfb([{ path: "/\u0005SummaryInformation", bytes: brokenStream }]));
  assert.equal(broken.metadata.status, "partial-corrupt");
  assert.ok(broken.metadata.corruptFields?.includes("title"));
  assert.equal(broken.metadata.title, undefined);
  assert.equal(broken.metadata.creator, "StillReadable");

  const absent = parseOleContainerSummary(buildCfb([{ path: "/WordDocument", bytes: enc.encode("doc") }]));
  assert.equal(absent.metadata.status, "absent");
});

const FIXTURE_NS = 'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section"';

function fixtureHwpxSection(): string {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + `<hs:sec ${FIXTURE_NS}>`
    + '<hp:p id="1"><hp:run charPrIDRef="0"><hp:t>Alpha </hp:t></hp:run><hp:run charPrIDRef="1"><hp:t>Beta</hp:t></hp:run><hp:run charPrIDRef="0"><hp:t> Gamma</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0"/></hp:linesegarray></hp:p>'
    + '<hp:p id="2"><hp:run charPrIDRef="0"><hp:t>Stable paragraph</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0"/></hp:linesegarray></hp:p>'
    + '<hp:p id="3"><hp:run charPrIDRef="0"><hp:fieldBegin type="DATE" name="Date" command="DATE"/><hp:t>2026-01-01</hp:t><hp:fieldEnd/></hp:run><hp:run charPrIDRef="0"><hp:fieldBegin type="CREATEDATE" name="CreatedDate" command="CREATEDATE"/><hp:t>2026-02-02</hp:t><hp:fieldEnd/></hp:run></hp:p>'
    + '<hp:p id="4"><hp:run charPrIDRef="0"><hp:t>ab</hp:t><hp:tab/><hp:t>cd</hp:t></hp:run></hp:p>'
    + '<hp:p id="5"><hp:run charPrIDRef="0"><hp:pic><hp:shapeComment>C:\\Users\\former\\sample.jpg</hp:shapeComment><hp:img binaryItemIDRef="image1"/></hp:pic></hp:run></hp:p>'
    + '<hp:memo author="Alex Sample" date="2026-03-05"><hp:p id="6"><hp:run charPrIDRef="0"><hp:t>Draft memo</hp:t></hp:run></hp:p></hp:memo>'
    + "</hs:sec>";
}

test("hwpxParser + hwpxPatcher preserve split-run styles, regenerate preview, clean FX3/FX4/FX7, and verify unchanged entries", async () => {
  const bytes = await buildMinimalHwpx(fixtureHwpxSection());
  const document = await parseHwpxDocument(bytes, "fixture.hwpx");
  const mainParagraph = findSegment(document, "Alpha Beta Gamma");
  assert.equal(mainParagraph.runs.length, 3);
  assert.equal(mainParagraph.runs[1].styleKey, "hwpx:charPr:1");
  assert.equal(document.metadata.status, "ok");
  assert.equal(document.metadata.creator, "Prev Author");
  assert.equal(document.metadata.lastModifiedBy, "Prev Editor");
  assert.equal(document.documentHistory.present, true);
  assert.equal(document.dynamicFields.some((field) => field.fieldCode.includes("CREATEDATE")), false);
  assert.ok(document.dynamicFields.some((field) => field.kind === "date"));
  const createdSegment = findSegment(document, "2026-02-02");
  assert.equal(createdSegment.runs.every((run) => run.nonPatchableKind === "field"), true);
  const media = document.media.find((item) => item.internalPath === "BinData/sample.jpg");
  assert.ok(media?.exif?.hasGps);
  assert.equal(media?.altText, "C:\\Users\\former\\sample.jpg");

  const betaStart = mainParagraph.text.indexOf("Beta");
  const plan: PatchPlan = {
    textPatches: [{
      id: "fx1-beta",
      action: "FX1",
      segmentId: mainParagraph.id,
      start: betaStart,
      end: betaStart + 4,
      originalText: "Beta",
      replacementText: "Delta",
    }],
    metadataScrub: { clearCreator: true, replaceLastModifiedBy: "New Editor" },
    removeComments: true,
    stripMediaExif: true,
    stripMediaAltTextPaths: true,
  };
  const outcome = await patchHwpxDocument(bytes, document, plan);
  assert.equal(outcome.appliedTextPatchCount, 1);
  assert.equal(outcome.skippedPatches.length, 0);
  assert.equal(outcome.verification.passed, true);
  assert.equal(outcome.verification.hwpxMimetypeFirstStore, true);
  assert.ok(outcome.verification.unchangedEntriesVerified > 0);
  assert.deepEqual(outcome.verification.mutatedUnintendedEntries, []);
  assert.ok(outcome.metadataScrubbedFields.includes("creator"));
  assert.ok(outcome.metadataScrubbedFields.includes("lastModifiedBy"));
  assert.equal(outcome.commentsRemovedCount, 1);
  assert.equal(outcome.previewTextRegenerated, true);
  assert.equal(outcome.previewImageRemoved, true);
  assert.equal(outcome.mediaExifStrippedCount, 1);
  assert.equal(outcome.mediaAltPathsCleanedCount, 1);

  const reparsed = outcome.reparsedDocument;
  const reparsedMain = findSegment(reparsed, "Alpha Delta Gamma");
  assert.equal(reparsedMain.runs[1].styleKey, "hwpx:charPr:1");
  assert.equal(reparsed.metadata.creator, undefined);
  assert.equal(reparsed.metadata.lastModifiedBy, "New Editor");
  assert.equal(reparsed.metadata.hasPreviewImage, false);
  assert.match(reparsed.metadata.previewText ?? "", /Alpha Delta Gamma/u);
  assert.equal(reparsed.segments.some((segment) => segment.zone === "comment"), false);
  const reparsedMedia = reparsed.media.find((item) => item.internalPath === "BinData/sample.jpg");
  assert.equal(reparsedMedia?.exif?.hasGps, false);
  assert.equal(reparsedMedia?.altText, "sample.jpg");

  const originalEntries = await readHwpxZip(bytes);
  const patchedEntries = await readHwpxZip(outcome.bytes);
  const keepBefore = originalEntries.find((entry) => entry.filename === "BinData/keep.bin")!;
  const keepAfter = patchedEntries.find((entry) => entry.filename === "BinData/keep.bin")!;
  assert.deepEqual(keepAfter.bytes, keepBefore.bytes);
  assert.equal(patchedEntries.some((entry) => entry.filename === "Preview/PrvImage.png"), false);
  const sectionXml = dec.decode(patchedEntries.find((entry) => entry.filename === "Contents/section0.xml")!.bytes);
  const paragraphMatches = sectionXml.match(/<hp:p id="[12]"[\s\S]*?<\/hp:p>/gu) ?? [];
  assert.equal((paragraphMatches[0].match(/<hp:linesegarray/gu) ?? []).length, 0);
  assert.equal((paragraphMatches[1].match(/<hp:linesegarray/gu) ?? []).length, 1);
  const hpfXml = dec.decode(patchedEntries.find((entry) => entry.filename === "Contents/content.hpf")!.bytes);
  assert.doesNotMatch(hpfXml, /Preview\/PrvImage\.png/u);

  const fresh = await parseHwpxDocument(bytes, "fixture.hwpx");
  const fieldSegment = findSegment(fresh, "2026-01-01");
  const fieldStart = fieldSegment.text.indexOf("2026-01-01");
  const tabSegment = findSegment(fresh, "ab\tcd");
  const boundaryOutcome = await patchHwpxDocument(bytes, fresh, {
    textPatches: [
      { id: "field", action: "FX1", segmentId: fieldSegment.id, start: fieldStart, end: fieldStart + 10, originalText: "2026-01-01", replacementText: "2027-01-01" },
      { id: "tab", action: "FX1", segmentId: tabSegment.id, start: 1, end: 5, originalText: "b\tcd", replacementText: "b-cd" },
    ],
  });
  assert.equal(boundaryOutcome.appliedTextPatchCount, 0);
  assert.deepEqual(boundaryOutcome.skippedPatches.map((item) => item.reason), ["boundary-protected", "boundary-protected"]);

  const crossSource = await parseHwpxDocument(bytes, "fixture.hwpx");
  const crossSegment = findSegment(crossSource, "Alpha Beta Gamma");
  const crossOutcome = await patchHwpxDocument(bytes, crossSource, {
    textPatches: [{ id: "cross", action: "FX1", segmentId: crossSegment.id, start: 0, end: 10, originalText: "Alpha Beta", replacementText: "New" }],
  });
  assert.equal(crossOutcome.appliedTextPatchCount, 1);
  assert.deepEqual(crossOutcome.crossStyleBoundaryPatchIds, ["cross"]);
  assert.equal(findSegment(crossOutcome.reparsedDocument, "New Gamma").text, "New Gamma");

  await assert.rejects(
    patchHwpxDocument(bytes, document, { textPatches: [{ id: "bad", action: "FX1", segmentId: mainParagraph.id, start: betaStart, end: betaStart + 4, originalText: "Beta", replacementText: "Bad\u0000Value" }] }),
    (error: unknown) => error instanceof PreflightError && error.code === "INVALID_PATCH_VALUE",
  );
});

test("docxParser + docxPatcher handle split runs, merged tables, FX3/FX4/FX5/FX7, fields, embeddings, and verification", async () => {
  const bytes = await createSampleDocx("ko");
  const document = await parseDocxDocument(bytes, "sample.docx");
  assert.ok(document.trackedChangeSummary.canAutoAcceptAll);
  assert.ok(document.dynamicFields.some((field) => field.kind === "date"));
  assert.ok(document.dynamicFields.some((field) => field.kind === "author"));
  assert.equal(document.dynamicFields.some((field) => field.fieldCode.includes("CREATEDATE")), false);
  assert.ok(document.dynamicFields.some((field) => field.kind === "content-control" && field.isUnfilledPlaceholder));
  assert.ok(document.embeddedObjects.some((item) => item.kind === "excel" && item.internalPath === "word/embeddings/sample.xlsx"));
  assert.ok(document.segments.some((segment) => segment.zone === "footnote" && segment.text.includes("가상 각주")));
  assert.ok(document.segments.some((segment) => segment.zone === "endnote" && segment.text.includes("가상 미주")));
  const approvalCells = document.segments.filter((segment) => segment.table?.tableNumber === 2);
  assert.ok(approvalCells.length >= 6);
  assert.ok(approvalCells.every((segment) => segment.table?.isApprovalBoxCandidate === true));

  const splitSegment = findSegment(document, "담당자 김가상 의견입니다");
  const nameStart = splitSegment.text.indexOf("김가상");
  const metadataOutcome = await patchDocxDocument(bytes, document, {
    textPatches: [{ id: "d1", action: "FX1", segmentId: splitSegment.id, start: nameStart, end: nameStart + 3, originalText: "김가상", replacementText: "이예시" }],
    metadataScrub: { clearCreator: true, clearCompany: true, removeCustomPropertyNames: ["FormerOwner"] },
    removeComments: true,
    acceptAllTrackedChanges: true,
    stripMediaExif: true,
    stripMediaAltTextPaths: true,
  });
  assert.equal(metadataOutcome.appliedTextPatchCount, 1);
  assert.equal(metadataOutcome.verification.passed, true);
  assert.equal(metadataOutcome.verification.docxDanglingRefsCount, 0);
  assert.equal(metadataOutcome.verification.trackedChangesRemainingCount, 0);
  assert.equal(metadataOutcome.commentsRemovedCount, 1);
  assert.equal(metadataOutcome.trackedChangesAccepted, true);
  assert.equal(metadataOutcome.mediaExifStrippedCount, 1);
  assert.equal(metadataOutcome.mediaAltPathsCleanedCount, 2);
  assert.ok(metadataOutcome.metadataScrubbedFields.includes("creator"));
  assert.ok(metadataOutcome.metadataScrubbedFields.includes("company"));
  assert.ok(metadataOutcome.metadataScrubbedFields.includes("custom:FormerOwner"));
  assert.ok(metadataOutcome.skippedPatches.length === 0);

  const reparsed = metadataOutcome.reparsedDocument;
  assert.equal(reparsed.metadata.creator, undefined);
  assert.equal(reparsed.metadata.company, undefined);
  assert.deepEqual(reparsed.metadata.customProperties, [{ name: "ReviewCycle", value: "2" }]);
  assert.equal(reparsed.trackedChangeSummary.hasTrackedChanges, false);
  assert.equal(reparsed.segments.some((segment) => segment.zone === "comment"), false);
  const reparsedBody = findSegment(reparsed, "담당자 이예시 의견입니다");
  assert.ok(reparsedBody.text.includes("이예시"));
  assert.equal(reparsed.segments.some((segment) => segment.text.includes("삭제 문구")), false);
  assert.equal(reparsed.segments.some((segment) => segment.text.includes("추가 문구")), true);
  const reparsedMedia = reparsed.media.find((item) => item.internalPath === "word/media/sample.jpg");
  assert.equal(reparsedMedia?.exif?.hasGps, false);
  assert.equal(reparsedMedia?.altText, "sample.jpg");
  const patchedZip = await JSZip.loadAsync(metadataOutcome.bytes);
  assert.equal(patchedZip.file("word/comments.xml"), null);
  const documentXml = await patchedZip.file("word/document.xml")!.async("string");
  assert.doesNotMatch(documentXml, /commentRangeStart|commentRangeEnd|commentReference/u);
  const documentRels = await patchedZip.file("word/_rels/document.xml.rels")!.async("string");
  assert.doesNotMatch(documentRels, /comments\.xml/u);
  const contentTypes = await patchedZip.file("[Content_Types].xml")!.async("string");
  assert.doesNotMatch(contentTypes, /comments\.xml/u);

  const customAllBytes = await createSampleDocx("ko");
  const customAllDoc = await parseDocxDocument(customAllBytes, "sample.docx");
  const customAllOutcome = await patchDocxDocument(customAllBytes, customAllDoc, { textPatches: [], metadataScrub: { removeAllCustomProperties: true } });
  assert.ok(customAllOutcome.metadataScrubbedFields.includes("customProperties"));
  assert.deepEqual(customAllOutcome.reparsedDocument.metadata.customProperties, []);
  assert.equal(customAllOutcome.verification.docxDanglingRefsCount, 0);
  const customAllZip = await JSZip.loadAsync(customAllOutcome.bytes);
  assert.equal(customAllZip.file("docProps/custom.xml"), null);
  assert.doesNotMatch(await customAllZip.file("[Content_Types].xml")!.async("string"), /docProps\/custom\.xml/u);
  assert.doesNotMatch(await customAllZip.file("_rels/.rels")!.async("string"), /custom-properties|docProps\/custom\.xml/u);

  const mergedDocx = await buildMinimalDocx({
    bodyXml: '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="1000"/><w:gridCol w:w="1000"/><w:gridCol w:w="1000"/></w:tblGrid>'
      + '<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr>'
      + '<w:tr><w:tc><w:p><w:r><w:t>C</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>D</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>E</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
  });
  const mergedDoc = await parseDocxDocument(mergedDocx, "merged.docx");
  const cellA = findSegment(mergedDoc, "A");
  const cellB = findSegment(mergedDoc, "B");
  const cellE = findSegment(mergedDoc, "E");
  assert.deepEqual([cellA.table?.row, cellA.table?.col, cellA.table?.colSpan], [0, 0, 2]);
  assert.deepEqual([cellB.table?.row, cellB.table?.col, cellB.table?.colSpan], [0, 2, 1]);
  assert.deepEqual([cellE.table?.row, cellE.table?.col, cellE.table?.rowCount, cellE.table?.colCount], [1, 2, 2, 3]);
  assert.equal(cellA.location.ko, "표 1 · 1행 1열");
  assert.equal(cellA.location.en, "Table 1, row 1, col 1");

  const splitDocx = await buildMinimalDocx({
    bodyXml: "<w:p><w:r><w:t>Hel</w:t></w:r><w:r><w:t>lo</w:t></w:r></w:p>",
  });
  const splitDoc = await parseDocxDocument(splitDocx, "split.docx");
  const hello = findSegment(splitDoc, "Hello");
  const splitOutcome = await patchDocxDocument(splitDocx, splitDoc, {
    textPatches: [{ id: "split", action: "FX1", segmentId: hello.id, start: 0, end: 5, originalText: "Hello", replacementText: " Hi " }],
  });
  assert.equal(findSegment(splitOutcome.reparsedDocument, " Hi ").text, " Hi ");
  const splitZip = await JSZip.loadAsync(splitOutcome.bytes);
  const splitXml = await splitZip.file("word/document.xml")!.async("string");
  assert.match(splitXml, /xml:space="preserve"/u);

  const complexDocx = await buildMinimalDocx({
    bodyXml: '<w:p><w:pPr><w:pPrChange w:id="1" w:author="Alex Sample" w:date="2026-03-05T00:00:00Z"><w:pPr/></w:pPrChange></w:pPr><w:r><w:t>Complex tracked</w:t></w:r></w:p>'
      + '<w:p><w:ins w:id="2" w:author="Alex Sample" w:date="2026-03-05T00:00:00Z"><w:r><w:t>Inserted</w:t></w:r></w:ins></w:p>',
  });
  const complexDoc = await parseDocxDocument(complexDocx, "complex.docx");
  assert.equal(complexDoc.trackedChangeSummary.canAutoAcceptAll, false);
  assert.equal(complexDoc.trackedChangeSummary.hasComplexStructureChanges, true);
  assert.ok(complexDoc.trackedChangeSummary.complexReasons.includes("w:pPrChange"));
  const complexOutcome = await patchDocxDocument(complexDocx, complexDoc, { textPatches: [], acceptAllTrackedChanges: true });
  assert.equal(complexOutcome.trackedChangesAccepted, false);
  assert.equal(complexOutcome.skippedPatches.some((item) => item.reason === "complex-tracked-changes"), true);
  assert.equal(complexOutcome.reparsedDocument.trackedChangeSummary.hasTrackedChanges, true);

  await assert.rejects(
    patchDocxDocument(bytes, document, { textPatches: [{ id: "bad", action: "FX1", segmentId: splitSegment.id, start: nameStart, end: nameStart + 3, originalText: "김가상", replacementText: "Bad\u000bValue" }] }),
    (error: unknown) => error instanceof PreflightError && error.code === "INVALID_PATCH_VALUE",
  );

  const verifyTamper = (await readHwpxZip(await createSampleHwpx("ko"))).map((entry) => ({ ...entry }));
  assert.ok(verifyTamper.length > 0);
  const originalHwpx = await createSampleHwpx("ko");
  const parsedOriginal = await parseHwpxDocument(originalHwpx, "sample.hwpx");
  const report = await verifyPatchedArchive({
    format: "hwpx",
    originalBytes: originalHwpx,
    patchedBytes: originalHwpx,
    originalDocument: parsedOriginal,
    intendedModifiedPaths: [],
  });
  assert.equal(report.report.passed, true);
});

test("sampleFixtures generate parseable Korean and English samples with zero Hangul in English fixtures", async () => {
  const hangul = /[\uAC00-\uD7A3\u3131-\u314E]/u;
  for (const language of ["ko", "en"] as const) {
    const hwpx = await createSampleHwpx(language);
    const predecessor = await createSamplePredecessorHwpx(language);
    const docx = await createSampleDocx(language);
    const hwpxDoc = await parseHwpxDocument(hwpx, `sample-${language}.hwpx`);
    const predecessorDoc = await parseHwpxDocument(predecessor, `predecessor-${language}.hwpx`);
    const docxDoc = await parseDocxDocument(docx, `sample-${language}.docx`);
    assert.ok(hwpxDoc.segments.length > 0);
    assert.ok(predecessorDoc.segments.length > 0);
    assert.ok(docxDoc.segments.length > 0);
    assert.equal(hwpxDoc.metadata.status, "ok");
    assert.equal(docxDoc.metadata.status, "ok");
    if (language === "en") {
      for (const bytes of [hwpx, predecessor, docx]) {
        const entries = await readHwpxZip(bytes);
        for (const entry of entries) {
          if (!/\.(?:xml|rels|hpf|txt)$/iu.test(entry.filename)) continue;
          assert.equal(hangul.test(dec.decode(entry.bytes)), false, `${entry.filename} must not contain Hangul`);
        }
      }
      for (const document of [hwpxDoc, predecessorDoc, docxDoc]) {
        const collectStrings = (value: unknown, key?: string): string[] => {
          if (typeof value === "string") return key === "ko" ? [] : [value];
          if (Array.isArray(value)) return value.flatMap((item) => collectStrings(item));
          if (value && typeof value === "object") {
            return Object.entries(value).flatMap(([entryKey, entryValue]) => collectStrings(entryValue, entryKey));
          }
          return [];
        };
        for (const text of collectStrings(document)) {
          assert.equal(hangul.test(text), false, `English fixture output must not contain Hangul: ${text.slice(0, 60)}`);
        }
      }
    }
  }
  const ko = await createSampleHwpx("ko");
  const en = await createSampleHwpx("en");
  assert.notEqual(Buffer.compare(Buffer.from(ko), Buffer.from(en)), 0);
});

test("preflight.worker import graph stays isolated from @rhwp/core and hwpParser", async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const start = path.join(root, "src/features/pre-send-check/workers/preflight.worker.ts");
  const visited = new Set<string>();
  const queue = [start];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (visited.has(file)) continue;
    visited.add(file);
    const source = await readFile(file, "utf8");
    assert.equal(/@rhwp\/core/u.test(source), false, `${file} must not reference @rhwp/core`);
    const specs = [...source.matchAll(/(?:from|import)\s+["']([^"']+)["']/gu)].map((match) => match[1]);
    for (const spec of specs) {
      assert.equal(spec.includes("@rhwp/core"), false, `${file} imports @rhwp/core`);
      if (!spec.startsWith(".")) continue;
      let resolved = path.resolve(path.dirname(file), spec);
      if (!resolved.endsWith(".ts")) resolved += ".ts";
      assert.notEqual(path.basename(resolved), "hwpParser.ts", `${file} must not import hwpParser`);
      queue.push(resolved);
    }
  }
  assert.ok(visited.size > 3);
});

test("regressions: 0-based table coordinates across DOC/table parsers, HWPX CREATEDATE exclusion, and encrypted DOCX patch", async () => {
  const docModel = {
    body: [
      { kind: "cell", runs: [{ text: "A1" }] },
      { kind: "rowEnd", runs: [{ text: "B1" }] },
      { kind: "cell", runs: [{ text: "A2" }] },
      { kind: "rowEnd", runs: [{ text: "B2" }] },
    ],
  };
  const docBytes = new Uint8Array(textToDoc(docModel));
  const docDocument = await parseDocDocument(docBytes, "table.docx".replace(".docx", ".doc"));
  const docA1 = findSegment(docDocument, "A1");
  const docB2 = findSegment(docDocument, "B2");
  assert.deepEqual([docA1.table?.row, docA1.table?.col], [0, 0]);
  assert.deepEqual([docB2.table?.row, docB2.table?.col], [1, 1]);
  assert.equal(docA1.location.ko, "표 1 · 1행 1열");
  assert.equal(docA1.location.en, "Table 1, row 1, col 1");
  assert.equal(docB2.location.ko, "표 1 · 2행 2열");
  assert.equal(docB2.location.en, "Table 1, row 2, col 2");

  const hwpxDoc = await parseHwpxDocument(await createSampleHwpx("ko"), "sample.hwpx");
  const hwpxApproval = hwpxDoc.segments.find((segment) => segment.table?.tableNumber === 2);
  assert.deepEqual([hwpxApproval?.table?.row, hwpxApproval?.table?.col], [0, 0]);
  assert.equal(hwpxApproval?.location.ko, "표 2 · 1행 1열");
  assert.equal(hwpxApproval?.location.en, "Table 2, row 1, col 1");
  assert.equal(hwpxDoc.dynamicFields.some((field) => field.fieldCode.includes("CREATEDATE")), false);

  const docxDoc = await parseDocxDocument(await createSampleDocx("ko"), "sample.docx");
  const docxApproval = docxDoc.segments.find((segment) => segment.table?.tableNumber === 2);
  assert.deepEqual([docxApproval?.table?.row, docxApproval?.table?.col], [0, 0]);

  const plain = await createSampleDocx("ko");
  const encrypted = new Uint8Array(officeCrypto.encrypt(Buffer.from(plain), { password: "sample-pass" }));
  await assert.rejects(parseDocxDocument(encrypted, "encrypted.docx"), (error: unknown) => error instanceof PreflightError && error.code === "ENCRYPTED_DOCUMENT");
  await assert.rejects(parseDocxDocument(encrypted, "encrypted.docx", { password: "wrong-pass" }), (error: unknown) => error instanceof PreflightError && error.code === "WRONG_PASSWORD");
  const parsedEncrypted = await parseDocxDocument(encrypted, "encrypted.docx", { password: "sample-pass" });
  const bodySegment = findSegment(parsedEncrypted, "담당자 김가상 의견입니다");
  const start = bodySegment.text.indexOf("김가상");
  const plan: PatchPlan = {
    textPatches: [{ id: "enc-patch", action: "FX1", segmentId: bodySegment.id, start, end: start + 3, originalText: "김가상", replacementText: "이예시" }],
  };
  await assert.rejects(patchDocxDocument(encrypted, parsedEncrypted, plan), (error: unknown) => error instanceof PreflightError && error.code === "ENCRYPTED_DOCUMENT");
  await assert.rejects(patchDocxDocument(encrypted, parsedEncrypted, plan, { password: "wrong-pass" }), (error: unknown) => error instanceof PreflightError && error.code === "WRONG_PASSWORD");
  const patched = await patchDocxDocument(encrypted, parsedEncrypted, plan, { password: "sample-pass" });
  assert.equal(patched.appliedTextPatchCount, 1);
  assert.equal(patched.verification.passed, true);
  assert.equal(patched.reparsedDocument.segments.some((segment) => segment.text.includes("담당자 이예시 의견입니다")), true);
});

const TRACKED_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<hh:head xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" version="1.2" secCnt="1">'
  + '<hh:refList><hh:trackChanges itemCnt="2">'
  + '<hh:trackChange type="Delete" date="2026-03-05T09:05:00Z" authorID="5" hide="1" id="11"/>'
  + '<hh:trackChange type="Insert" date="2026-03-05T09:00:00Z" authorID="5" hide="0" id="12"/>'
  + '</hh:trackChanges><hh:trackChangeAuthors itemCnt="1">'
  + '<hh:trackChangeAuthor id="5" name="작성자일" mark="1"/>'
  + "</hh:trackChangeAuthors></hh:refList></hh:head>";

function trackedInlineSection(): string {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + `<hs:sec ${FIXTURE_NS}>`
    + '<hp:p id="1"><hp:run charPrIDRef="0"><hp:t>앞<hp:insertBegin Id="1" TcId="12"/>추가<hp:insertEnd Id="1" TcId="12" paraend="0"/><hp:deleteBegin Id="2" TcId="11"/>삭제<hp:deleteEnd Id="2" TcId="11" paraend="0"/><hp:tab/>뒤<hp:lineBreak/>끝</hp:t></hp:run></hp:p>'
    + '<hp:p id="2"><hp:run charPrIDRef="0"><hp:t>둘째</hp:t></hp:run></hp:p>'
    + "</hs:sec>";
}

test("hwpxParser reads inline OWPML tracked changes, TcId author mapping, synthetic breaks, and protects revision boundaries", async () => {
  const bytes = await buildMinimalHwpx(trackedInlineSection(), { headerXml: TRACKED_HEADER });
  const document = await parseHwpxDocument(bytes, "tracked.hwpx");
  assert.equal(document.trackedChangeSummary.hasTrackedChanges, true);
  assert.equal(document.trackedChangeSummary.hasDeletions, true);
  assert.equal(document.trackedChangeSummary.hasInsertions, true);
  const deleted = findSegment(document, "삭제");
  assert.equal(deleted.zone, "tracked-delete");
  assert.equal(deleted.text, "삭제");
  assert.equal(deleted.runs[0].revision?.kind, "delete");
  assert.equal(deleted.runs[0].revision?.author, "작성자일");
  assert.equal(deleted.runs[0].revision?.date, "2026-03-05T09:05:00Z");
  assert.equal(deleted.runs[0].nonPatchableKind, "revision");
  const insertedSegment = findSegment(document, "추가");
  assert.equal(insertedSegment.zone, "body");
  const insertedRun = insertedSegment.runs.find((run) => run.revision?.kind === "insert");
  assert.ok(insertedRun);
  assert.equal(insertedRun.rawText, "추가");
  assert.equal(insertedRun.revision?.author, "작성자일");
  assert.equal(insertedRun.revision?.date, "2026-03-05T09:00:00Z");
  assert.equal(insertedRun.nonPatchableKind, "revision");
  const bodyRun = insertedSegment.runs.find((run) => run.rawText === "앞");
  assert.ok(bodyRun && !bodyRun.revision && !bodyRun.nonPatchableKind);
  const breaks = findSegment(document, "\t뒤\n끝");
  assert.ok(breaks.runs.some((run) => run.syntheticBreak === "tab"));
  assert.ok(breaks.runs.some((run) => run.syntheticBreak === "linebreak"));
  const insertStart = insertedSegment.text.indexOf("추가");

  const boundaryOutcome = await patchHwpxDocument(bytes, document, {
    textPatches: [
      { id: "del", action: "FX1", segmentId: deleted.id, start: 0, end: 2, originalText: "삭제", replacementText: "변경" },
      { id: "ins", action: "FX1", segmentId: insertedSegment.id, start: insertStart, end: insertStart + 2, originalText: "추가", replacementText: "변경" },
    ],
  });
  assert.equal(boundaryOutcome.appliedTextPatchCount, 0);
  assert.deepEqual(boundaryOutcome.skippedPatches.map((item) => item.reason), ["boundary-protected", "boundary-protected"]);
  assert.equal(boundaryOutcome.verification.passed, true);

  const forged = {
    ...document,
    segments: document.segments.map((segment) => segment.id === deleted.id
      ? { ...segment, runs: segment.runs.map((run) => ({ ...run, nonPatchableKind: undefined })) }
      : segment),
  };
  const forgedOutcome = await patchHwpxDocument(bytes, forged, {
    textPatches: [{ id: "forged", action: "FX1", segmentId: deleted.id, start: 0, end: 2, originalText: "삭제", replacementText: "변경" }],
  });
  assert.equal(forgedOutcome.appliedTextPatchCount, 0);
  assert.deepEqual(forgedOutcome.skippedPatches.map((item) => item.reason), ["boundary-protected"]);

  const body = document.segments.find((segment) => segment.text === "둘째");
  assert.ok(body && body.zone === "body");
  const normalOutcome = await patchHwpxDocument(bytes, document, {
    textPatches: [{ id: "normal", action: "FX1", segmentId: body.id, start: 0, end: 2, originalText: "둘째", replacementText: "새둘째" }],
  });
  assert.equal(normalOutcome.appliedTextPatchCount, 1);
  assert.equal(normalOutcome.verification.passed, true);
  const entries = await readHwpxZip(normalOutcome.bytes);
  const preview = dec.decode(entries.find((entry) => entry.filename === "Preview/PrvText.txt")!.bytes);
  assert.ok(preview.includes("새둘째"));
  assert.equal(preview.includes("삭제"), false);
});

test("hwpxParser reads OWPML MEMO fields, links from parameters, CLICK_HERE filled state, and PrvText excludes deleted and comment text", async () => {
  const section = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + `<hs:sec ${FIXTURE_NS}>`
    + '<hp:p id="1"><hp:run charPrIDRef="0"><hp:t>본문</hp:t></hp:run></hp:p>'
    + '<hp:p id="2"><hp:run charPrIDRef="0"><hp:ctrl><hp:fieldBegin id="memo1" type="MEMO" name=""><hp:parameters cnt="3" name=""><hp:stringParam name="Author">작성자일</hp:stringParam><hp:stringParam name="CreateDateTime">2026-03-05T09:30:00Z</hp:stringParam><hp:stringParam name="ID">memo1</hp:stringParam></hp:parameters><hp:subList id="" textDirection="HORIZONTAL"><hp:p id="3"><hp:run charPrIDRef="0"><hp:t>메모 본문</hp:t></hp:run></hp:p></hp:subList></hp:fieldBegin></hp:ctrl><hp:ctrl><hp:fieldEnd beginIDRef="memo1"/></hp:ctrl></hp:run></hp:p>'
    + '<hp:p id="4"><hp:run charPrIDRef="0"><hp:t><hp:deleteBegin Id="2" TcId="11"/>삭제 원문<hp:deleteEnd Id="2" TcId="11" paraend="0"/></hp:t></hp:run></hp:p>'
    + '<hp:hiddenComment><hp:p id="5"><hp:run charPrIDRef="0"><hp:t>숨은 문장</hp:t></hp:run></hp:p></hp:hiddenComment>'
    + "</hs:sec>";
  const bytes = await buildMinimalHwpx(section, { headerXml: TRACKED_HEADER });
  const document = await parseHwpxDocument(bytes, "memo.hwpx");
  const comment = document.segments.find((segment) => segment.zone === "comment");
  assert.equal(comment?.text, "메모 본문");
  assert.equal(comment?.author, "작성자일");
  assert.equal(comment?.createdAt, "2026-03-05T09:30:00Z");
  assert.equal(document.dynamicFields.some((field) => field.fieldCode.includes("MEMO")), false);
  assert.equal(document.segments.some((segment) => segment.zone === "tracked-delete" && segment.text === "삭제 원문"), true);
  assert.equal(document.segments.some((segment) => segment.zone === "hidden-text" && segment.text === "숨은 문장"), true);

  const body = findSegment(document, "본문");
  assert.equal(body.id, document.segments.find((segment) => segment.text === "본문")?.id);
  const originalBody = document.segments.find((segment) => segment.text === "본문")!;
  const patched = await patchHwpxDocument(bytes, document, {
    textPatches: [{ id: "body", action: "FX1", segmentId: originalBody.id, start: 0, end: 2, originalText: "본문", replacementText: "수정본" }],
  });
  assert.equal(patched.appliedTextPatchCount, 1);
  assert.equal(patched.verification.passed, true);
  const patchedEntries = await readHwpxZip(patched.bytes);
  const preview = dec.decode(patchedEntries.find((entry) => entry.filename === "Preview/PrvText.txt")!.bytes);
  assert.ok(preview.includes("수정본"));
  assert.equal(preview.includes("메모 본문"), false);
  assert.equal(preview.includes("삭제 원문"), false);
  assert.equal(preview.includes("숨은 문장"), false);

  const removed = await patchHwpxDocument(bytes, document, { textPatches: [], removeComments: true });
  assert.equal(removed.commentsRemovedCount, 1);
  assert.equal(removed.verification.passed, true);
  assert.equal(removed.reparsedDocument.segments.some((segment) => segment.zone === "comment"), false);
  const removedEntries = await readHwpxZip(removed.bytes);
  const sectionXml = dec.decode(removedEntries.find((entry) => entry.filename === "Contents/section0.xml")!.bytes);
  assert.equal(sectionXml.includes("memo1"), false);
  assert.equal(sectionXml.includes("메모 본문"), false);

  const linksAndFields = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + `<hs:sec ${FIXTURE_NS}>`
    + '<hp:p id="1"><hp:run charPrIDRef="0"><hp:ctrl><hp:fieldBegin id="link1" type="HYPERLINK" name=""><hp:parameters cnt="1" name=""><hp:stringParam name="Command">https\\://example.invalid/actual;1;0;0;</hp:stringParam></hp:parameters></hp:fieldBegin></hp:ctrl><hp:t>https://example.invalid/visible</hp:t><hp:ctrl><hp:fieldEnd beginIDRef="link1"/></hp:ctrl></hp:run></hp:p>'
    + '<hp:p id="2"><hp:run charPrIDRef="0"><hp:ctrl><hp:fieldBegin id="click1" type="CLICK_HERE" name=""><hp:parameters cnt="1" name=""><hp:stringParam name="Direction">부서명을 입력하세요</hp:stringParam></hp:parameters></hp:fieldBegin></hp:ctrl><hp:t>기획팀</hp:t><hp:ctrl><hp:fieldEnd beginIDRef="click1"/></hp:ctrl></hp:run></hp:p>'
    + '<hp:p id="3"><hp:run charPrIDRef="0"><hp:ctrl><hp:fieldBegin id="click2" type="CLICK_HERE" name=""><hp:parameters cnt="2" name=""><hp:stringParam name="Command">Clickhere:set:77:Direction:wstring:10:부서명을 입력하세요 HelpState:wstring:4:dept</hp:stringParam></hp:parameters></hp:fieldBegin></hp:ctrl><hp:t>부서명을 입력하세요</hp:t><hp:ctrl><hp:fieldEnd beginIDRef="click2"/></hp:ctrl></hp:run></hp:p>'
    + '<hp:p id="4"><hp:run charPrIDRef="0"><hp:ctrl><hp:fieldBegin id="click3" type="CLICK_HERE" name=""><hp:parameters cnt="1" name=""><hp:stringParam name="Direction">부서명을 입력하세요</hp:stringParam></hp:parameters></hp:fieldBegin></hp:ctrl><hp:ctrl><hp:fieldEnd beginIDRef="click3"/></hp:ctrl></hp:run></hp:p>'
    + "</hs:sec>";
  const fieldDoc = await parseHwpxDocument(await buildMinimalHwpx(linksAndFields), "fields.hwpx");
  assert.equal(fieldDoc.links.length, 1);
  assert.equal(fieldDoc.links[0].target, "https://example.invalid/actual");
  assert.equal(fieldDoc.links[0].visibleText, "https://example.invalid/visible");
  const clickFields = fieldDoc.dynamicFields.filter((field) => field.kind === "click-here");
  assert.equal(clickFields.length, 3);
  assert.deepEqual(clickFields.map((field) => field.isUnfilledPlaceholder), [false, true, true]);
  assert.equal(clickFields[0].guideText, "부서명을 입력하세요");
  assert.equal(clickFields[0].currentValue, "기획팀");
});

test("verifyPatchedArchive rejects tracked-change and inline marker tampering and allows DOCX internal anchors", async () => {
  const bytes = await buildMinimalHwpx(trackedInlineSection(), { headerXml: TRACKED_HEADER });
  const document = await parseHwpxDocument(bytes, "tracked.hwpx");
  const originalEntries = await readHwpxZip(bytes);
  const rewriteSection = async (transform: (xml: string) => string) => {
    const entries = originalEntries.map((entry) => ({ ...entry }));
    const section = entries.find((entry) => entry.filename === "Contents/section0.xml")!;
    section.bytes = enc.encode(transform(dec.decode(section.bytes)));
    section.uncompressedSize = section.bytes.length;
    return writeHwpxZip(entries);
  };
  const tamperedText = await rewriteSection((xml) => xml.replace("삭제", "변조"));
  await assert.rejects(
    verifyPatchedArchive({
      format: "hwpx",
      originalBytes: bytes,
      patchedBytes: tamperedText,
      originalDocument: document,
      intendedModifiedPaths: ["Contents/section0.xml"],
    }),
    (error: unknown) => error instanceof PreflightError && error.code === "PATCH_VERIFICATION_FAILED" && /tracked-change region text changed/u.test(error.detail ?? ""),
  );
  const tamperedMarker = await rewriteSection((xml) => xml.replace('<hp:deleteBegin Id="2" TcId="11"/>', ""));
  await assert.rejects(
    verifyPatchedArchive({
      format: "hwpx",
      originalBytes: bytes,
      patchedBytes: tamperedMarker,
      originalDocument: document,
      intendedModifiedPaths: ["Contents/section0.xml"],
    }),
    (error: unknown) => error instanceof PreflightError && error.code === "PATCH_VERIFICATION_FAILED" && /tracked-change marker sequence changed/u.test(error.detail ?? ""),
  );
  const tamperedInline = await rewriteSection((xml) => xml.replace("<hp:tab/>", "<hp:fwSpace/>"));
  await assert.rejects(
    verifyPatchedArchive({
      format: "hwpx",
      originalBytes: bytes,
      patchedBytes: tamperedInline,
      originalDocument: document,
      intendedModifiedPaths: ["Contents/section0.xml"],
    }),
    (error: unknown) => error instanceof PreflightError && error.code === "PATCH_VERIFICATION_FAILED" && /inline control marker sequence changed/u.test(error.detail ?? ""),
  );

  const anchorDocx = await buildMinimalDocx({
    bodyXml: "<w:p><w:r><w:t>Anchor document</w:t></w:r></w:p>",
    extraDocumentRels: '<Relationship Id="rIdAnchor" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="#section1"/>',
  });
  const anchorDoc = await parseDocxDocument(anchorDocx, "anchor.docx");
  const anchorReport = await verifyPatchedArchive({
    format: "docx",
    originalBytes: anchorDocx,
    patchedBytes: anchorDocx,
    originalDocument: anchorDoc,
    intendedModifiedPaths: [],
  });
  assert.equal(anchorReport.report.passed, true);
  assert.equal(anchorReport.report.docxDanglingRefsCount, 0);
});

test("hwpxPatcher removes PrvText references from container.xml when scrubbing preview cache", async () => {
  const section = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + `<hs:sec ${FIXTURE_NS}>`
    + '<hp:p id="1"><hp:run charPrIDRef="0"><hp:t>미리보기 정리</hp:t></hp:run></hp:p>'
    + "</hs:sec>";
  const containerXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container">'
    + '<ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/>'
    + '<ocf:rootfile full-path="Preview/PrvText.txt" media-type="text/plain"/></ocf:rootfiles></ocf:container>';
  const bytes = await buildMinimalHwpx(section, { containerXml });
  const document = await parseHwpxDocument(bytes, "preview.hwpx");
  const outcome = await patchHwpxDocument(bytes, document, { textPatches: [], scrubPreviewDefault: true });
  assert.equal(outcome.verification.passed, true);
  const entries = await readHwpxZip(outcome.bytes);
  assert.equal(entries.some((entry) => entry.filename === "Preview/PrvText.txt"), false);
  const patchedContainer = dec.decode(entries.find((entry) => entry.filename === "META-INF/container.xml")!.bytes);
  assert.equal(patchedContainer.includes("Preview/PrvText.txt"), false);
  assert.ok(patchedContainer.includes("Contents/content.hpf"));
  const patchedHpf = dec.decode(entries.find((entry) => entry.filename === "Contents/content.hpf")!.bytes);
  assert.equal(patchedHpf.includes("Preview/PrvText.txt"), false);
});

test("hwpxParser counts table, picture and text box content inside CLICK_HERE placeholders", async () => {
  const fieldOptions = { language: "ko" as const, referenceDate: "2026-12-27" };
  const wrap = (body: string) => '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + `<hs:sec ${FIXTURE_NS}>`
    + `<hp:p id="1"><hp:run charPrIDRef="0"><hp:ctrl><hp:fieldBegin id="click1" type="CLICK_HERE" name=""><hp:parameters cnt="1" name=""><hp:stringParam name="Direction">본문</hp:stringParam></hp:parameters></hp:fieldBegin></hp:ctrl>${body}<hp:ctrl><hp:fieldEnd beginIDRef="click1"/></hp:ctrl></hp:run></hp:p>`
    + "</hs:sec>";
  const filledBodies = [
    '<hp:tbl id="1" rowCnt="1" colCnt="1"><hp:tr><hp:tc name="c"><hp:subList><hp:p id="2"><hp:run charPrIDRef="0"><hp:t>표 안의 내용</hp:t></hp:run></hp:p></hp:subList></hp:tc></hp:tr></hp:tbl>',
    '<hp:pic id="1" binaryItemIDRef="image1"><hp:sz width="100" height="100"/></hp:pic>',
    '<hp:drawText><hp:subList><hp:p id="3"><hp:run charPrIDRef="0"><hp:t>글상자 내용</hp:t></hp:run></hp:p></hp:subList></hp:drawText>',
  ];
  for (const body of filledBodies) {
    const parsed = await parseHwpxDocument(await buildMinimalHwpx(wrap(body)), "filled-click.hwpx");
    const clickFields = parsed.dynamicFields.filter((field) => field.kind === "click-here");
    assert.equal(clickFields.length, 1);
    assert.equal(clickFields[0].isUnfilledPlaceholder, false);
    const findings = auditDraftDebris(parsed, fieldOptions);
    assert.equal(findings.filter((finding) => finding.ruleId === "X2").length, 0);
  }
  const emptyBodies = ["", "<hp:t>본문</hp:t>"];
  for (const body of emptyBodies) {
    const parsed = await parseHwpxDocument(await buildMinimalHwpx(wrap(body)), "empty-click.hwpx");
    const clickFields = parsed.dynamicFields.filter((field) => field.kind === "click-here");
    assert.equal(clickFields.length, 1);
    assert.equal(clickFields[0].isUnfilledPlaceholder, true);
    const findings = auditDraftDebris(parsed, fieldOptions);
    assert.equal(findings.filter((finding) => finding.ruleId === "X2").length, 1);
  }
});
