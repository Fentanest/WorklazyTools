import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import JSZip from "jszip";

import {
  validateCraftDocumentBytes,
  validateCraftDocumentFile,
} from "../../src/features/office-editor/craftFileValidation.ts";
import { classifyOfficeError } from "../../src/features/office-editor/officeEditorHelpers.ts";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const fixturesDir = path.join(repositoryRoot, "tests/fixtures/document-converters");
const require = createRequire(import.meta.url);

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

test("validateCraftDocumentBytes and validateCraftDocumentFile reject empty and corrupted documents across formats", async () => {
  await assert.rejects(
    () => validateCraftDocumentFile(new File([], "empty.docx")),
    /office-open-failed/,
  );
  await assert.rejects(
    () => validateCraftDocumentBytes("empty.doc", new Uint8Array(0)),
    /office-open-failed/,
  );

  // Arbitrary CSV/text disguised as .xls must be rejected instead of opening via CSV fallback.
  await assert.rejects(
    () => validateCraftDocumentBytes("bad.xls", new TextEncoder().encode("col1,col2\n1,2\n")),
    /office-open-failed/,
  );
  await assert.rejects(
    () => validateCraftDocumentBytes("bad-xml.xls", new TextEncoder().encode(`<?xml version="1.0"?><?mso-application progid="Excel.Sheet"?><Workbook><Worksheet>`)),
    /office-open-failed/,
  );

  // Truncated / non-OLE .doc and .ppt
  await assert.rejects(
    () => validateCraftDocumentBytes("bad.doc", new TextEncoder().encode("not a word document")),
    /office-open-failed/,
  );
  await assert.rejects(
    () => validateCraftDocumentBytes("truncated.ppt", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00])),
    /office-open-failed/,
  );
  const sampleXls = await fs.readFile(path.join(fixturesDir, "sample.xls"));
  await assert.rejects(
    () => validateCraftDocumentBytes("wrong-ole.doc", sampleXls),
    /office-open-failed/,
  );
  await assert.rejects(
    () => validateCraftDocumentBytes("wrong-ole.ppt", sampleXls),
    /office-open-failed/,
  );

  // Corrupted ZIP / missing required root entries / malformed XML root entries
  const zipWithoutRoot = await buildZipBuffer({ "readme.txt": "hello" });
  for (const name of ["bad.docx", "bad.xlsx", "bad.pptx", "bad.odt", "bad.ods", "bad.xlsb"]) {
    await assert.rejects(
      () => validateCraftDocumentBytes(name, zipWithoutRoot),
      /office-open-failed/,
      name,
    );
  }

  const malformedDocx = await buildZipBuffer({
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8"?><w:document><w:body>`,
  });
  await assert.rejects(
    () => validateCraftDocumentBytes("truncated.docx", malformedDocx),
    /office-open-failed/,
  );

  const malformedXlsx = await buildZipBuffer({
    "xl/workbook.xml": `<workbook><sheets></workbook>`,
  });
  await assert.rejects(
    () => validateCraftDocumentBytes("malformed.xlsx", malformedXlsx),
    /office-open-failed/,
  );

  const malformedPptx = await buildZipBuffer({
    "ppt/presentation.xml": `<p:presentation><unclosed>`,
  });
  await assert.rejects(
    () => validateCraftDocumentBytes("malformed.pptx", malformedPptx),
    /office-open-failed/,
  );

  const malformedOds = await buildZipBuffer({
    "content.xml": `<office:document-content>`,
  });
  await assert.rejects(
    () => validateCraftDocumentBytes("malformed.ods", malformedOds),
    /office-open-failed/,
  );

  // Malformed RTF
  await assert.rejects(
    () => validateCraftDocumentBytes("bad.rtf", new TextEncoder().encode("plain text without rtf header")),
    /office-open-failed/,
  );
  await assert.rejects(
    () => validateCraftDocumentBytes("unclosed.rtf", new TextEncoder().encode("{\\rtf1\\ansi no closing brace")),
    /office-open-failed/,
  );
});

test("validateCraftDocumentBytes detects password-protected OLE2 packages and maps to office-encrypted copy", async () => {
  const encryptedDocx = await fs.readFile(path.join(fixturesDir, "encrypted.docx"));
  await assert.rejects(
    () => validateCraftDocumentBytes("encrypted.docx", encryptedDocx),
    /office-encrypted/,
  );
  await assert.rejects(
    () => validateCraftDocumentBytes("encrypted.xlsx", encryptedDocx),
    /office-encrypted/,
  );
  await assert.rejects(
    () => validateCraftDocumentBytes("encrypted.doc", encryptedDocx),
    /office-encrypted/,
  );

  const { editorError } = await loadOfficeEditorCopy();
  const err = new Error("office-encrypted");
  assert.equal(classifyOfficeError(err), "office-encrypted");
  assert.match(editorError(err, "ko"), /암호가 걸린 문서/);
  assert.match(editorError(err, "en"), /Password-protected documents/);
});
