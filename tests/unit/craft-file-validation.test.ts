import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import JSZip from "jszip";

import {
  normalizeCraftTextBytesForEngine,
  validateCraftDocumentBytes,
  validateCraftDocumentFile,
  verifySavedCraftOoxmlBytes,
} from "../../src/features/office-editor/craftFileValidation.ts";
import { classifyOfficeError } from "../../src/features/office-editor/officeEditorHelpers.ts";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const fixturesDir = path.join(repositoryRoot, "tests/fixtures/document-converters");
const require = createRequire(import.meta.url);

const CP949_HANGMOK = [0xc7, 0xd7, 0xb8, 0xf1]; // "항목"
const CP949_CODE = [0xc4, 0xda, 0xb5, 0xe5]; // "코드"
const CP949_SAGWA = [0xbb, 0xe7, 0xb0, 0xfa]; // "사과"

async function loadOfficeEditorCopy() {
  const result = await build({
    entryPoints: [path.join(repositoryRoot, "src/features/office-editor/OfficeEditorCopy.tsx")],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    logLevel: "silent",
  });
  const mod = { exports: {} as Record<string, any> };
  new Function("require", "module", "exports", result.outputFiles[0].text)(require, mod, mod.exports);
  return mod.exports as typeof import("../../src/features/office-editor/OfficeEditorCopy.tsx");
}

async function buildZipBuffer(entries: Record<string, string | Uint8Array>): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(entries)) {
    zip.file(name, content);
  }
  return zip.generateAsync({ type: "uint8array" });
}

function concatByteChunks(chunks: ReadonlyArray<Uint8Array | readonly number[] | string>): Uint8Array {
  const encoder = new TextEncoder();
  const arrays = chunks.map((chunk) => {
    if (typeof chunk === "string") return encoder.encode(chunk);
    if (chunk instanceof Uint8Array) return chunk;
    return Uint8Array.from(chunk);
  });
  const total = arrays.reduce((sum, arr) => sum + arr.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const arr of arrays) {
    out.set(arr, offset);
    offset += arr.byteLength;
  }
  return out;
}

function buildEncryptedBiffXlsBuffer(): Uint8Array {
  const sectorSize = 512;
  const workbookStreamSize = 4096;
  const workbookSectorCount = workbookStreamSize / sectorSize;
  const totalBytes = sectorSize * (1 + 2 + workbookSectorCount);
  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);

  out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  view.setUint16(0x18, 0x003e, true);
  view.setUint16(0x1a, 0x0003, true);
  view.setUint16(0x1c, 0xfffe, true);
  view.setUint16(0x1e, 9, true);
  view.setUint16(0x20, 6, true);
  view.setUint32(0x2c, 1, true);
  view.setUint32(0x30, 1, true);
  view.setUint32(0x38, 4096, true);
  view.setUint32(0x3c, 0xfffffffe, true);
  view.setUint32(0x40, 0, true);
  view.setUint32(0x44, 0xfffffffe, true);
  view.setUint32(0x48, 0, true);
  view.setUint32(0x4c, 0, true);
  for (let i = 1; i < 109; i += 1) {
    view.setUint32(0x4c + i * 4, 0xffffffff, true);
  }

  const fatOffset = sectorSize;
  for (let i = 0; i < 128; i += 1) {
    view.setUint32(fatOffset + i * 4, 0xffffffff, true);
  }
  view.setUint32(fatOffset + 0 * 4, 0xfffffffd, true);
  view.setUint32(fatOffset + 1 * 4, 0xfffffffe, true);
  for (let s = 0; s < workbookSectorCount; s += 1) {
    const secId = 2 + s;
    const nextSec = s + 1 < workbookSectorCount ? secId + 1 : 0xfffffffe;
    view.setUint32(fatOffset + secId * 4, nextSec, true);
  }

  const writeDirEntry = (
    slot: number,
    name: string,
    objectType: number,
    startSecId: number,
    streamSize: number,
  ) => {
    const base = sectorSize * 2 + slot * 128;
    for (let i = 0; i < name.length; i += 1) {
      view.setUint16(base + i * 2, name.charCodeAt(i), true);
    }
    view.setUint16(base + name.length * 2, 0, true);
    view.setUint16(base + 0x40, (name.length + 1) * 2, true);
    out[base + 0x42] = objectType;
    out[base + 0x43] = 1;
    view.setUint32(base + 0x44, 0xffffffff, true);
    view.setUint32(base + 0x48, 0xffffffff, true);
    view.setUint32(base + 0x4c, slot === 0 ? 1 : 0xffffffff, true);
    view.setUint32(base + 0x74, startSecId, true);
    view.setUint32(base + 0x78, streamSize, true);
  };

  writeDirEntry(0, "Root Entry", 5, 0xfffffffe, 0);
  writeDirEntry(1, "Workbook", 2, 2, workbookStreamSize);

  const streamBase = sectorSize * 3;
  // BOF (0x0809, len 16, BIFF8 workbook globals 0x0005)
  view.setUint16(streamBase + 0, 0x0809, true);
  view.setUint16(streamBase + 2, 16, true);
  view.setUint16(streamBase + 4, 0x0600, true);
  view.setUint16(streamBase + 6, 0x0005, true);
  // FILEPASS (0x002f, len 54)
  view.setUint16(streamBase + 20, 0x002f, true);
  view.setUint16(streamBase + 22, 54, true);
  view.setUint16(streamBase + 24, 0x0001, true);
  // Encrypted BOUNDSHEET (0x0085, len 14) with scrambled sheet offset
  view.setUint16(streamBase + 78, 0x0085, true);
  view.setUint16(streamBase + 80, 14, true);
  view.setUint32(streamBase + 82, 0xdeadbeef, true);
  // EOF (0x000a, len 0)
  view.setUint16(streamBase + 96, 0x000a, true);
  view.setUint16(streamBase + 98, 0, true);

  return out;
}

test("validateCraftDocumentBytes accepts valid legacy and OOXML/ODF/RTF documents", async () => {
  for (const fixtureName of [
    "sample.doc",
    "sample.xls",
    "sample.ppt",
    "sample.docx",
    "sample.xlsx",
    "sample.pptx",
  ]) {
    const bytes = await fs.readFile(path.join(fixturesDir, fixtureName));
    await assert.doesNotReject(() => validateCraftDocumentBytes(fixtureName, bytes), fixtureName);
  }

  const odtBytes = await buildZipBuffer({
    mimetype: "application/vnd.oasis.opendocument.text",
    "content.xml": `<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"><office:body/></office:document-content>`,
  });
  await assert.doesNotReject(() => validateCraftDocumentBytes("memo.odt", odtBytes));

  const odsBytes = await buildZipBuffer({
    mimetype: "application/vnd.oasis.opendocument.spreadsheet",
    "content.xml": `<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"><office:body/></office:document-content>`,
  });
  await assert.doesNotReject(() => validateCraftDocumentBytes("sheet.ods", odsBytes));

  const xlsbBytes = await buildZipBuffer({
    "xl/workbook.bin": new Uint8Array([0x83, 0x01, 0x00, 0x00]),
  });
  await assert.doesNotReject(() => validateCraftDocumentBytes("binary.xlsb", xlsbBytes));

  const potxBytes = await buildZipBuffer({
    "ppt/presentation.xml": `<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>`,
  });
  await assert.doesNotReject(() => validateCraftDocumentBytes("template.potx", potxBytes));
  await assert.doesNotReject(() => validateCraftDocumentBytes("show.ppsx", potxBytes));

  const rtfBytes = new TextEncoder().encode("{\\rtf1\\ansi\\deff0 Hello RTF}");
  await assert.doesNotReject(() => validateCraftDocumentBytes("notes.rtf", rtfBytes));
  await assert.doesNotReject(() => validateCraftDocumentBytes("rtf-in-doc.doc", rtfBytes));

  const wordXmlBytes = new TextEncoder().encode(
    `<?xml version="1.0" encoding="UTF-8"?><w:wordDocument xmlns:w="http://schemas.microsoft.com/office/word/2003/wordml"><w:body/></w:wordDocument>`,
  );
  await assert.doesNotReject(() => validateCraftDocumentBytes("word2003.doc", wordXmlBytes));

  const spreadsheetMlBytes = new TextEncoder().encode(
    `<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet Name="S1"><Table/></Worksheet></Workbook>`,
  );
  await assert.doesNotReject(() => validateCraftDocumentBytes("export.xls", spreadsheetMlBytes));
});

test("validateCraftDocumentBytes accepts all 6 real-world content-first Office variants including dynamic _rels/.rels", async () => {
  // 1) HTML table .xls (UTF-8 and EUC-KR/CP949)
  const htmlXlsUtf8 = new TextEncoder().encode(
    `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><table><tr><th>부서</th><th>매출</th></tr><tr><td>영업팀</td><td>125000</td></tr></table></body></html>`,
  );
  await assert.doesNotReject(() => validateCraftDocumentBytes("erp-utf8.xls", htmlXlsUtf8));

  const htmlXlsCp949 = concatByteChunks([
    `<html><head><meta http-equiv="Content-Type" content="text/html; charset=euc-kr"></head><body><table><tr><th>`,
    CP949_HANGMOK,
    `</th><th>`,
    CP949_CODE,
    `</th></tr><tr><td>`,
    CP949_SAGWA,
    `</td><td>00123</td></tr></table></body></html>`,
  ]);
  assert.throws(() => new TextDecoder("utf-8", { fatal: true }).decode(htmlXlsCp949));
  await assert.doesNotReject(() => validateCraftDocumentBytes("erp-cp949.xls", htmlXlsCp949));
  const normalizedHtml = new TextDecoder("utf-8", { fatal: true }).decode(
    normalizeCraftTextBytesForEngine(
      htmlXlsCp949.buffer.slice(htmlXlsCp949.byteOffset, htmlXlsCp949.byteOffset + htmlXlsCp949.byteLength) as ArrayBuffer,
      "gridcraft",
    ),
  );
  assert.match(normalizedHtml, /charset=utf-8/i);
  assert.ok(normalizedHtml.includes("항목") && normalizedHtml.includes("사과"));

  // 2) Comma/tab-delimited Korean text .xls (UTF-8 and EUC-KR/CP949)
  const csvXlsUtf8 = new TextEncoder().encode("항목,수량\n노트북,15\n");
  const tsvXlsUtf8 = new TextEncoder().encode("항목\t수량\n노트북\t15\n");
  await assert.doesNotReject(() => validateCraftDocumentBytes("export-csv.xls", csvXlsUtf8));
  await assert.doesNotReject(() => validateCraftDocumentBytes("export-tsv.xls", tsvXlsUtf8));

  const csvXlsCp949 = concatByteChunks([CP949_HANGMOK, ",", CP949_CODE, "\n", CP949_SAGWA, ",00123\n"]);
  const tsvXlsCp949 = concatByteChunks([CP949_HANGMOK, "\t", CP949_CODE, "\n", CP949_SAGWA, "\t00123\n"]);
  await assert.doesNotReject(() => validateCraftDocumentBytes("cp949-csv.xls", csvXlsCp949));
  await assert.doesNotReject(() => validateCraftDocumentBytes("cp949-tsv.xls", tsvXlsCp949));

  // 3) XLSX ZIP container saved with .xls extension
  const sampleXlsx = await fs.readFile(path.join(fixturesDir, "sample.xlsx"));
  await assert.doesNotReject(() => validateCraftDocumentBytes("renamed-xlsx.xls", sampleXlsx));

  // 4) DOCX ZIP container saved with .doc extension, and HTML saved with .doc extension
  const sampleDocx = await fs.readFile(path.join(fixturesDir, "sample.docx"));
  await assert.doesNotReject(() => validateCraftDocumentBytes("renamed-docx.doc", sampleDocx));
  const htmlDocUtf8 = new TextEncoder().encode(
    `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><h1>업무 협조전</h1><p>본문 단락입니다.</p></body></html>`,
  );
  await assert.doesNotReject(() => validateCraftDocumentBytes("notice-html.doc", htmlDocUtf8));

  // 5) PPTX ZIP container saved with .ppt extension
  const samplePptx = await fs.readFile(path.join(fixturesDir, "sample.pptx"));
  await assert.doesNotReject(() => validateCraftDocumentBytes("renamed-pptx.ppt", samplePptx));

  // 6) DOCX whose _rels/.rels officeDocument points to word/document2.xml (Transitional and Strict URIs)
  const transitionalDoc2 = await buildZipBuffer({
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="/word/document2.xml"/></Relationships>`,
    "word/document2.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Transitional document2</w:t></w:r></w:p></w:body></w:document>`,
  });
  await assert.doesNotReject(() => validateCraftDocumentBytes("transitional-doc2.docx", transitionalDoc2));

  const strictDoc2 = await buildZipBuffer({
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument" Target="word/document2.xml"/></Relationships>`,
    "word/document2.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://purl.oclc.org/ooxml/wordprocessingml/main"><w:body><w:p><w:r><w:t>Strict document2</w:t></w:r></w:p></w:body></w:document>`,
  });
  await assert.doesNotReject(() => validateCraftDocumentBytes("strict-doc2.docx", strictDoc2));
});

test("validateCraftDocumentBytes and validateCraftDocumentFile reject empty, corrupted, binary-disguised, and cross-family documents", async () => {
  await assert.rejects(
    () => validateCraftDocumentFile(new File([], "empty.docx")),
    /office-open-failed/,
  );
  await assert.rejects(
    () => validateCraftDocumentBytes("empty.doc", new Uint8Array(0)),
    /office-open-failed/,
  );
  await assert.rejects(
    () => validateCraftDocumentBytes("whitespace.xls", new TextEncoder().encode("   \n\t  ")),
    /office-open-failed/,
  );

  // Binary garbage with NUL and control characters disguised as .xls / .doc / .ppt
  const corruptBinary = new Uint8Array([0x13, 0x00, 0x07, 0xff, 0x02, 0x1b, 0x80, 0x00, 0x41]);
  for (const name of ["corrupt.xls", "corrupt.doc", "corrupt.ppt"]) {
    await assert.rejects(
      () => validateCraftDocumentBytes(name, corruptBinary),
      /office-open-failed/,
      name,
    );
  }

  // Non-Office binary formats (%PDF-, PNG) disguised as .xls
  await assert.rejects(
    () => validateCraftDocumentBytes("fake-pdf.xls", new TextEncoder().encode("%PDF-1.7\n1,2\n%%EOF")),
    /office-open-failed/,
  );
  await assert.rejects(
    () => validateCraftDocumentBytes("fake-png.xls", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])),
    /office-open-failed/,
  );

  // HTML page without <table>/<tr> disguised as .xls (e.g. 404/login HTML page containing commas)
  await assert.rejects(
    () => validateCraftDocumentBytes("error-page.xls", new TextEncoder().encode("<!DOCTYPE html><html><body>404 Not Found, please login.</body></html>")),
    /office-open-failed/,
  );

  await assert.rejects(
    () => validateCraftDocumentBytes("bad-xml.xls", new TextEncoder().encode(`<?xml version="1.0"?><?mso-application progid="Excel.Sheet"?><Workbook><Worksheet>`)),
    /office-open-failed/,
  );

  // Plain text garbage / truncated OLE2 for .doc and .ppt
  await assert.rejects(
    () => validateCraftDocumentBytes("bad.doc", new TextEncoder().encode("not a word document")),
    /office-open-failed/,
  );
  await assert.rejects(
    () => validateCraftDocumentBytes("bad.ppt", new TextEncoder().encode("col1,col2\n1,2\n")),
    /office-open-failed/,
  );
  await assert.rejects(
    () => validateCraftDocumentBytes("truncated.ppt", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00])),
    /office-open-failed/,
  );

  // Cross-family disguised OLE2 and OOXML/ODF archives
  const [sampleXls, sampleDocx, sampleXlsx, samplePptx] = await Promise.all([
    fs.readFile(path.join(fixturesDir, "sample.xls")),
    fs.readFile(path.join(fixturesDir, "sample.docx")),
    fs.readFile(path.join(fixturesDir, "sample.xlsx")),
    fs.readFile(path.join(fixturesDir, "sample.pptx")),
  ]);
  await assert.rejects(() => validateCraftDocumentBytes("wrong-ole.doc", sampleXls), /office-open-failed/);
  await assert.rejects(() => validateCraftDocumentBytes("wrong-ole.ppt", sampleXls), /office-open-failed/);
  await assert.rejects(() => validateCraftDocumentBytes("xlsx-in-ppt.ppt", sampleXlsx), /office-open-failed/);
  await assert.rejects(() => validateCraftDocumentBytes("xlsx-in-doc.doc", sampleXlsx), /office-open-failed/);
  await assert.rejects(() => validateCraftDocumentBytes("docx-in-xls.xls", sampleDocx), /office-open-failed/);
  await assert.rejects(() => validateCraftDocumentBytes("docx-in-ppt.ppt", sampleDocx), /office-open-failed/);
  await assert.rejects(() => validateCraftDocumentBytes("pptx-in-xls.xls", samplePptx), /office-open-failed/);

  const odsBytes = await buildZipBuffer({
    mimetype: "application/vnd.oasis.opendocument.spreadsheet",
    "content.xml": `<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"><office:body><office:spreadsheet/></office:document-content>`,
  });
  await assert.rejects(() => validateCraftDocumentBytes("ods-in-doc.doc", odsBytes), /office-open-failed/);
  await assert.rejects(() => validateCraftDocumentBytes("ods-in-ppt.ppt", odsBytes), /office-open-failed/);

  // Corrupted ZIP / missing required root entries / broken _rels/.rels target / malformed XML
  const truncatedZip = sampleDocx.subarray(0, Math.floor(sampleDocx.byteLength / 2));
  await assert.rejects(() => validateCraftDocumentBytes("cut.docx", truncatedZip), /office-open-failed/);

  const zipWithoutRoot = await buildZipBuffer({ "readme.txt": "hello" });
  for (const name of ["bad.docx", "bad.xlsx", "bad.pptx", "bad.odt", "bad.ods", "bad.xlsb"]) {
    await assert.rejects(
      () => validateCraftDocumentBytes(name, zipWithoutRoot),
      /office-open-failed/,
      name,
    );
  }

  const missingRelsTargetDocx = await buildZipBuffer({
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/missing.xml"/></Relationships>`,
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>`,
  });
  await assert.rejects(() => validateCraftDocumentBytes("dangling-rels.docx", missingRelsTargetDocx), /office-open-failed/);

  const malformedDocx = await buildZipBuffer({
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8"?><w:document><w:body>`,
  });
  await assert.rejects(() => validateCraftDocumentBytes("truncated.docx", malformedDocx), /office-open-failed/);

  const malformedXlsx = await buildZipBuffer({
    "xl/workbook.xml": `<workbook><sheets></workbook>`,
  });
  await assert.rejects(() => validateCraftDocumentBytes("malformed.xlsx", malformedXlsx), /office-open-failed/);

  const malformedPptx = await buildZipBuffer({
    "ppt/presentation.xml": `<p:presentation><unclosed>`,
  });
  await assert.rejects(() => validateCraftDocumentBytes("malformed.pptx", malformedPptx), /office-open-failed/);

  const malformedOds = await buildZipBuffer({
    "content.xml": `<office:document-content>`,
  });
  await assert.rejects(() => validateCraftDocumentBytes("malformed.ods", malformedOds), /office-open-failed/);

  // Malformed RTF and RTF in non-Word family
  await assert.rejects(
    () => validateCraftDocumentBytes("bad.rtf", new TextEncoder().encode("plain text without rtf header")),
    /office-open-failed/,
  );
  await assert.rejects(
    () => validateCraftDocumentBytes("unclosed.rtf", new TextEncoder().encode("{\\rtf1\\ansi no closing brace")),
    /office-open-failed/,
  );
  await assert.rejects(
    () => validateCraftDocumentBytes("rtf-in-xls.xls", new TextEncoder().encode("{\\rtf1\\ansi a,b\n1,2}")),
    /office-open-failed/,
  );
});

test("validateCraftDocumentBytes detects password-protected OLE2 packages including BIFF FILEPASS .xls and maps to office-encrypted copy", async () => {
  const encryptedDocx = await fs.readFile(path.join(fixturesDir, "encrypted.docx"));
  await assert.rejects(() => validateCraftDocumentBytes("encrypted.docx", encryptedDocx), /office-encrypted/);
  await assert.rejects(() => validateCraftDocumentBytes("encrypted.xlsx", encryptedDocx), /office-encrypted/);
  await assert.rejects(() => validateCraftDocumentBytes("encrypted.doc", encryptedDocx), /office-encrypted/);

  const encryptedBiffXls = buildEncryptedBiffXlsBuffer();
  await assert.rejects(() => validateCraftDocumentBytes("encrypted-biff.xls", encryptedBiffXls), /office-encrypted/);

  const { editorError } = await loadOfficeEditorCopy();
  const err = new Error("office-encrypted");
  assert.equal(classifyOfficeError(err), "office-encrypted");
  assert.match(editorError(err, "ko"), /암호가 걸린 문서/);
  assert.match(editorError(err, "en"), /Password-protected documents/);
});

test("verifySavedCraftOoxmlBytes accepts valid target OOXML archives and rejects .deckcraft, ODF, RTF, corrupt ZIP, wrong extensions, and cross-family OOXML", async () => {
  const [sampleDocx, sampleXlsx, samplePptx] = await Promise.all([
    fs.readFile(path.join(fixturesDir, "sample.docx")),
    fs.readFile(path.join(fixturesDir, "sample.xlsx")),
    fs.readFile(path.join(fixturesDir, "sample.pptx")),
  ]);

  await assert.doesNotReject(() => verifySavedCraftOoxmlBytes("wordcraft", "saved.docx", sampleDocx));
  await assert.doesNotReject(() => verifySavedCraftOoxmlBytes("gridcraft", "saved.xlsx", sampleXlsx));
  await assert.doesNotReject(() => verifySavedCraftOoxmlBytes("deckcraft", "saved.pptx", samplePptx));

  const doc2Zip = await buildZipBuffer({
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document2.xml"/></Relationships>`,
    "word/document2.xml": `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>`,
  });
  await assert.doesNotReject(() => verifySavedCraftOoxmlBytes("wordcraft", "custom.docx", doc2Zip));

  const deckcraftZip = await buildZipBuffer({
    mimetype: "application/vnd.deckcraft",
    "presentation.json": JSON.stringify({ version: 1, slides: [] }),
  });
  await assert.rejects(
    () => verifySavedCraftOoxmlBytes("deckcraft", "slides.pptx", deckcraftZip),
    /office-save-verification-failed/,
  );
  await assert.rejects(
    () => verifySavedCraftOoxmlBytes("deckcraft", "slides.deckcraft", samplePptx),
    /office-save-verification-failed/,
  );

  const deckcraftJsonOnlyZip = await buildZipBuffer({
    "presentation.json": JSON.stringify({ version: 1, slides: [] }),
  });
  await assert.rejects(
    () => verifySavedCraftOoxmlBytes("deckcraft", "slides.pptx", deckcraftJsonOnlyZip),
    /office-save-verification-failed/,
  );

  const odtZip = await buildZipBuffer({
    mimetype: "application/vnd.oasis.opendocument.text",
    "content.xml": `<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"><office:body><office:text/></office:document-content>`,
  });
  await assert.rejects(
    () => verifySavedCraftOoxmlBytes("wordcraft", "memo.docx", odtZip),
    /office-save-verification-failed/,
  );
  await assert.rejects(
    () => verifySavedCraftOoxmlBytes("wordcraft", "memo.odt", sampleDocx),
    /office-save-verification-failed/,
  );

  const rtfBytes = new TextEncoder().encode("{\\rtf1\\ansi Hello}");
  await assert.rejects(
    () => verifySavedCraftOoxmlBytes("wordcraft", "notes.docx", rtfBytes),
    /office-save-verification-failed/,
  );

  const brokenZip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00, 0x12]);
  await assert.rejects(
    () => verifySavedCraftOoxmlBytes("gridcraft", "broken.xlsx", brokenZip),
    /office-save-verification-failed/,
  );

  // Cross-family OOXML must be rejected
  await assert.rejects(
    () => verifySavedCraftOoxmlBytes("deckcraft", "wrong.pptx", sampleXlsx),
    /office-save-verification-failed/,
  );
  await assert.rejects(
    () => verifySavedCraftOoxmlBytes("gridcraft", "wrong.xlsx", sampleDocx),
    /office-save-verification-failed/,
  );
  await assert.rejects(
    () => verifySavedCraftOoxmlBytes("wordcraft", "wrong.docx", samplePptx),
    /office-save-verification-failed/,
  );

  const { editorError } = await loadOfficeEditorCopy();
  const saveVerifyErr = new Error("office-save-verification-failed");
  assert.equal(classifyOfficeError(saveVerifyErr), "office-save-verification-failed");
  assert.match(editorError(saveVerifyErr, "ko"), /저장한 파일을 확인하지 못했습니다/);
  assert.match(editorError(saveVerifyErr, "en"), /saved file could not be verified/i);
});
