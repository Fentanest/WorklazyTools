import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import JSZip from "jszip";
import { DOMParser } from "@xmldom/xmldom";
import { createBlankOfficeDocument, type BlankOfficeFormat } from "../../src/features/office-editor/blankOfficeDocument.ts";

const EXPECTED_PARTS: Record<BlankOfficeFormat, string[]> = {
  docx: ["[Content_Types].xml", "_rels/.rels", "word/document.xml", "word/_rels/document.xml.rels"],
  xlsx: ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/worksheets/sheet1.xml"],
  pptx: ["[Content_Types].xml", "_rels/.rels", "ppt/presentation.xml", "ppt/slides/slide1.xml"],
};

for (const format of ["docx", "xlsx", "pptx"] as const) {
  test(`blank ${format} is a valid OOXML ZIP File`, async () => {
    const file = await createBlankOfficeDocument(format, "ko");
    assert.ok(file instanceof File);
    assert.match(file.name, new RegExp(`\\.${format}$`));
    const bytes = new Uint8Array(await file.arrayBuffer());
    assert.ok(bytes.byteLength > 256);
    assert.equal(bytes[0], 0x50);
    assert.equal(bytes[1], 0x4b);
    const zip = await JSZip.loadAsync(bytes);
    for (const part of EXPECTED_PARTS[format]) assert.ok(zip.file(part), `missing ${part}`);
    const contentTypes = await zip.file("[Content_Types].xml")!.async("string");
    const parsed = new DOMParser({ onError: error => { throw new Error(error); } }).parseFromString(contentTypes, "application/xml");
    assert.equal(parsed.documentElement.localName, "Types");
    const mainParts: Record<BlankOfficeFormat, { part: string; namespace: string; root: string }> = {
      docx: { part: "word/document.xml", namespace: "http://schemas.openxmlformats.org/wordprocessingml/2006/main", root: "document" },
      xlsx: { part: "xl/workbook.xml", namespace: "http://schemas.openxmlformats.org/spreadsheetml/2006/main", root: "workbook" },
      pptx: { part: "ppt/presentation.xml", namespace: "http://schemas.openxmlformats.org/presentationml/2006/main", root: "presentation" },
    };
    const expected = mainParts[format];
    const mainXml = await zip.file(expected.part)!.async("string");
    const mainRoot = new DOMParser({ onError: error => { throw new Error(error); } }).parseFromString(mainXml, "application/xml").documentElement;
    assert.equal(mainRoot.namespaceURI, expected.namespace);
    assert.equal(mainRoot.localName, expected.root);
  });
}

test("blank office document names follow the KO/EN page language", async () => {
  const expected: Record<"ko" | "en", Record<BlankOfficeFormat, string>> = {
    ko: { docx: "새 워드 문서.docx", xlsx: "새 엑셀 시트.xlsx", pptx: "새 프레젠테이션.pptx" },
    en: { docx: "New Word document.docx", xlsx: "New Excel sheet.xlsx", pptx: "New presentation.pptx" },
  };
  for (const language of ["ko", "en"] as const) {
    for (const format of ["docx", "xlsx", "pptx"] as const) {
      const file = await createBlankOfficeDocument(format, language);
      assert.equal(file.name, expected[language][format]);
      assert.ok(new Uint8Array(await file.arrayBuffer()).byteLength > 256);
    }
  }
  assert.match(readFileSync("src/features/office-editor/OfficeEditorPage.tsx", "utf8"),
    /createBlankOfficeDocument\(format, language\)/);
});

test("PDF export covers all nine supported office formats including ODF", () => {
  const runtime = readFileSync("src/features/office-editor/officeRuntime.ts", "utf8");
  const thread = readFileSync("src/features/office-editor/office_thread.js", "utf8");
  assert.match(thread, /const w = 'writer_pdf_Export', c = 'calc_pdf_Export', i = 'impress_pdf_Export'/);
  for (const [extension, alias] of [
    ["doc", "w"], ["docx", "w"], ["odt", "w"],
    ["xls", "c"], ["xlsx", "c"], ["ods", "c"],
    ["ppt", "i"], ["pptx", "i"], ["odp", "i"],
  ]) {
    assert.match(runtime, new RegExp(`"${extension}"`));
    assert.match(thread, new RegExp(`${extension}: ${alias}\\b`));
  }
});
