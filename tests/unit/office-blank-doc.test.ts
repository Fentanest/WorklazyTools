import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, statSync } from "node:fs";
import vm from "node:vm";
import JSZip from "jszip";
import { DOMParser } from "@xmldom/xmldom";
import { createBlankOfficeDocument, type BlankOfficeFormat } from "../../src/features/office-editor/blankOfficeDocument.ts";
import { OFFICE_CORE_ASSETS } from "../../src/features/office-editor/officeAssets.ts";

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

test("office_thread.js matches officeAssets.ts size, invalidates legacy 4397B cache, and converts ODF/OOXML formats to PDF", async () => {
  const threadPath = "src/features/office-editor/office_thread.js";
  const actualSize = statSync(threadPath).size;
  const registered = OFFICE_CORE_ASSETS.find(asset => asset.name === "office_thread.js");
  assert.ok(registered, "office_thread.js must be registered in OFFICE_CORE_ASSETS");
  assert.equal(registered.size, actualSize, "officeAssets.ts office_thread.js size must equal real file byte length");
  assert.notEqual(registered.size, 4397, "office_thread.js size must differ from legacy 4397B pin so existing browser caches re-fetch it");

  const runtime = readFileSync("src/features/office-editor/officeRuntime.ts", "utf8");
  const thread = readFileSync(threadPath, "utf8");
  const expectedFilters: Array<[string, string]> = [
    ["doc", "writer_pdf_Export"],
    ["docx", "writer_pdf_Export"],
    ["odt", "writer_pdf_Export"],
    ["xls", "calc_pdf_Export"],
    ["xlsx", "calc_pdf_Export"],
    ["ods", "calc_pdf_Export"],
    ["ppt", "impress_pdf_Export"],
    ["pptx", "impress_pdf_Export"],
    ["odp", "impress_pdf_Export"],
  ];

  const posted: Array<{ cmd: string }> = [];
  const stored: Array<{ url: string; filter: string }> = [];
  const mainPort: { onmessage?: (event: { data: Record<string, string> }) => void; postMessage: (msg: { cmd: string }) => void } = {
    postMessage(msg) { posted.push(msg); },
  };
  const loadedZetajs = {
    mainPort,
    getUnoComponentContext() { return {}; },
    uno: {
      com: {
        sun: {
          star: {
            frame: {
              Desktop: {
                create() {
                  return {
                    loadComponentFromURL() {
                      return {
                        storeToURL(url: string, props: Array<{ Name: string; Value: unknown }>) {
                          const filter = props.find(prop => prop.Name === "FilterName")?.Value;
                          stored.push({ url, filter: String(filter) });
                        },
                        dispose() {},
                      };
                    },
                  };
                },
              },
            },
            beans: {
              PropertyValue: class PropertyValue {
                Name: string;
                Value: unknown;
                constructor(init: { Name: string; Value: unknown }) {
                  this.Name = init.Name;
                  this.Value = init.Value;
                }
              },
            },
          },
        },
      },
    },
  };

  vm.runInNewContext(thread, { Module: { zetajs: Promise.resolve(loadedZetajs) } });
  await Promise.resolve();
  assert.equal(posted.shift()?.cmd, "ready");

  for (const [extension, expectedFilter] of expectedFilters) {
    assert.match(runtime, new RegExp(`"${extension}"`));
    assert.match(thread, new RegExp(`\\b${extension}:\\s*'${expectedFilter}'`));
    mainPort.onmessage?.({ data: { cmd: "convert-pdf", filename: `sample.${extension}`, output: `sample-${extension}.pdf` } });
    assert.equal(posted.pop()?.cmd, "converted", `convert-pdf must succeed for .${extension}`);
    assert.deepEqual(stored.pop(), { url: `file:///tmp/office/sample-${extension}.pdf`, filter: expectedFilter });
  }
});
