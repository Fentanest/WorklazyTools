import assert from "node:assert/strict";
import test from "node:test";
import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";

import { analyzeDocumentSize } from "../../src/features/document-compressor/analyze.ts";
import { decodeUtf8, readArchiveEntries, writeArchiveEntries, type ArchiveEntry } from "../../src/features/document-compressor/archive.ts";
import { compressZipDocument } from "../../src/features/document-compressor/zipCompression.ts";
import { clearPptxXlsxProperties } from "../../src/features/document-compressor/zipProperties.ts";
import { verifyCompressedZip } from "../../src/features/document-compressor/zipVerify.ts";
import { allElements, localNameOf, parseXmlStrict } from "../../src/features/document-compressor/xml.ts";
import type { RasterTranscoder } from "../../src/features/document-compressor/types.ts";

const CORE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:creator>홍길동</dc:creator><cp:lastModifiedBy>김영희</cp:lastModifiedBy><dc:title>기밀 보고서</dc:title><dc:subject>주제 비밀</dc:subject><cp:keywords>키워드값</cp:keywords><dc:description>설명값</dc:description>
</cp:coreProperties>`;

const APP_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
<Application>Office</Application><Company>비밀주식회사</Company><Manager>박과장</Manager><TotalTime>12</TotalTime><Slides>1</Slides>
</Properties>`;

function text(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

async function buildZip(entries: Array<{ filename: string; bytes: Uint8Array | string }>): Promise<Uint8Array> {
  return writeArchiveEntries(entries.map(entry => ({
    filename: entry.filename,
    bytes: typeof entry.bytes === "string" ? text(entry.bytes) : entry.bytes,
  })));
}

function ooxmlEntries(kind: "pptx" | "xlsx"): Array<{ filename: string; bytes: Uint8Array | string }> {
  return [
    { filename: "[Content_Types].xml", bytes: `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>` },
    kind === "pptx"
      ? { filename: "ppt/presentation.xml", bytes: `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>` }
      : { filename: "xl/workbook.xml", bytes: `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>` },
    { filename: "docProps/core.xml", bytes: CORE_XML },
    { filename: "docProps/app.xml", bytes: APP_XML },
    ...(kind === "pptx" ? [{ filename: "docProps/thumbnail.jpeg", bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]) }] : []),
  ];
}

function assertNoSecrets(value: unknown, secrets: readonly string[], label: string): void {
  const serialized = JSON.stringify(value);
  for (const secret of secrets) {
    assert.equal(serialized.includes(secret), false, `${label} exposes property value`);
  }
}

const SECRETS = ["홍길동", "김영희", "기밀 보고서", "주제 비밀", "키워드값", "설명값", "비밀주식회사", "박과장"];

test("PPTX, XLSX and PDF analysis report only detected property key names", async () => {
  const pptx = await analyzeDocumentSize(await buildZip(ooxmlEntries("pptx")), "sample.pptx");
  assert.deepEqual(pptx.detectedPropertyNames, [
    "creator", "lastModifiedBy", "title", "subject", "keywords", "description",
    "Company", "Manager", "TotalTime", "thumbnail",
  ]);
  assertNoSecrets(pptx, SECRETS, "pptx analysis");

  const xlsxCore = `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>홍길동</dc:creator><dc:title></dc:title></cp:coreProperties>`;
  const xlsxApp = `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Company>비밀주식회사</Company><Manager></Manager><TotalTime>0</TotalTime></Properties>`;
  const xlsx = await analyzeDocumentSize(await buildZip(
    ooxmlEntries("xlsx").map(entry => (
      entry.filename === "docProps/core.xml" ? { ...entry, bytes: xlsxCore }
        : entry.filename === "docProps/app.xml" ? { ...entry, bytes: xlsxApp }
          : entry
    )),
  ), "sample.xlsx");
  assert.deepEqual(xlsx.detectedPropertyNames, ["creator", "Company", "TotalTime"]);
  assertNoSecrets(xlsx, SECRETS, "xlsx analysis");

  const pdfDocument = await PDFDocument.create();
  pdfDocument.addPage([200, 200]);
  pdfDocument.setAuthor("홍길동");
  pdfDocument.setTitle("기밀 문서");
  pdfDocument.setSubject("주제 비밀");
  pdfDocument.setKeywords(["키워드값"]);
  pdfDocument.setCreator("내부 생성기");
  pdfDocument.setProducer("내부 생성기");
  const xmpDict = pdfDocument.context.obj({ Type: "Metadata", Subtype: "XML" });
  const xmp = PDFRawStream.of(xmpDict, text("<x:xmpmeta>기밀 보고서</x:xmpmeta>"));
  pdfDocument.catalog.set(PDFName.of("Metadata"), pdfDocument.context.register(xmp));
  const pdf = await analyzeDocumentSize(await pdfDocument.save(), "sample.pdf");
  assert.deepEqual(pdf.detectedPropertyNames, [
    "creator", "title", "subject", "keywords", "pdfCreator", "pdfProducer", "xmpMetadata",
  ]);
  assertNoSecrets(pdf, [...SECRETS, "기밀 문서", "내부 생성기"], "pdf analysis");
});

test("DOCX and HWPX have no three-format property summary", async () => {
  const docx = await analyzeDocumentSize(await buildZip([
    { filename: "[Content_Types].xml", bytes: `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>` },
    { filename: "word/document.xml", bytes: `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>` },
    { filename: "docProps/core.xml", bytes: CORE_XML },
    { filename: "docProps/app.xml", bytes: APP_XML },
  ]), "sample.docx");
  assert.deepEqual(docx.detectedPropertyNames ?? [], []);
  assertNoSecrets(docx, SECRETS, "docx analysis");

  const hwpx = await analyzeDocumentSize(await buildZip([
    { filename: "mimetype", bytes: "application/hwp+zip" },
    { filename: "Contents/content.hpf", bytes: `<opf:package xmlns:opf="http://www.idpf.org/2007/opf"/>` },
    { filename: "Contents/section0.xml", bytes: `<hp:sec xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"/>` },
  ]), "sample.hwpx");
  assert.deepEqual(hwpx.detectedPropertyNames ?? [], []);
});

function textOf(entries: readonly ArchiveEntry[], filename: string, localName: string): string {
  const entry = entries.find(candidate => candidate.filename === filename);
  assert.ok(entry, `${filename} must exist`);
  const document = parseXmlStrict(decodeUtf8(entry.bytes));
  const element = allElements(document).find(candidate => localNameOf(candidate) === localName);
  assert.ok(element, `${localName} must exist`);
  return element.textContent ?? "";
}

test("app.xml Company, Manager and TotalTime are cleared only when opted in", async () => {
  for (const format of ["pptx", "xlsx"] as const) {
    const entries = await readArchiveEntries(await buildZip(ooxmlEntries(format)));

    const preserved = clearPptxXlsxProperties(entries, format);
    assert.equal(textOf(preserved.entries, "docProps/app.xml", "Company"), "비밀주식회사");
    assert.equal(textOf(preserved.entries, "docProps/app.xml", "Manager"), "박과장");
    assert.equal(textOf(preserved.entries, "docProps/app.xml", "TotalTime"), "12");
    assert.equal(preserved.modifiedPaths.includes("docProps/app.xml"), false);

    const cleared = clearPptxXlsxProperties(entries, format, true, true);
    assert.equal(textOf(cleared.entries, "docProps/app.xml", "Company"), "");
    assert.equal(textOf(cleared.entries, "docProps/app.xml", "Manager"), "");
    assert.equal(textOf(cleared.entries, "docProps/app.xml", "TotalTime"), "");
    assert.equal(textOf(cleared.entries, "docProps/app.xml", "Application"), "Office");
    assert.equal(textOf(cleared.entries, "docProps/app.xml", "Slides"), "1");
    assert.equal(textOf(cleared.entries, "docProps/core.xml", "creator"), "");
    assert.deepEqual(cleared.modifiedPaths, ["docProps/core.xml", "docProps/app.xml"]);
    const verified = await verifyCompressedZip({ format, outputBytes: await writeArchiveEntries(cleared.entries) });
    assert.equal(verified.verified, true);
    assertNoSecrets(cleared.entries, SECRETS, `${format} cleared entries`);
  }
});

test("compressZipDocument honors clearAppProperties through the worker option path", async () => {
  const bytes = await buildZip(ooxmlEntries("pptx"));
  const transcoder: RasterTranscoder = {
    async transcode() { throw new Error("no eligible media"); },
  };
  const result = await compressZipDocument(bytes, {
    format: "pptx",
    targetBytes: 10 * 1024 * 1024,
    stripProperties: true,
    clearAuthors: true,
    clearAppProperties: true,
    transcoder,
  });
  assert.equal(result.propertyClearingApplied, true);
  assert.equal(result.modifiedPaths.includes("docProps/app.xml"), true);
  const entries = await readArchiveEntries(result.bytes);
  assert.equal(textOf(entries, "docProps/app.xml", "Company"), "");
  assert.equal(textOf(entries, "docProps/app.xml", "Application"), "Office");
});
