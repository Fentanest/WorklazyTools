import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { TextReader, TextWriter, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js";
import ExcelJS from "exceljs";
import initRhwp, { HwpDocument } from "@rhwp/core";
import docToText from "legacy-word-doc-reader";
import textToDoc from "legacy-word-doc-reader/src/textToDoc.js";

import { parseDocxTables } from "../../src/features/table-extractor/docxTableParser.ts";
import { parseDocTables } from "../../src/features/table-extractor/docTableParser.ts";
import { extractHwpTables } from "../../src/features/table-extractor/hwpTableParser.ts";
import { parseHwpxTables } from "../../src/features/table-extractor/hwpxTableParser.ts";
import { buildXlsxBuffer, sanitizeSheetName } from "../../src/features/table-extractor/tableExport.ts";
import { buildCsv, buildSelectedTsv, buildTsv, transformCellText, transformTable } from "../../src/features/table-extractor/tableTransform.ts";
import type { ExtractedTable, TableCell } from "../../src/features/table-extractor/types.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const HWPX_NS = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section"';
const WORD_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

const wasm = readFileSync(path.join(ROOT, "node_modules/@rhwp/core/rhwp_bg.wasm"));
await initRhwp({ module_or_path: wasm });

async function makeZip(files: Record<string, string>): Promise<Uint8Array> {
  const writer = new ZipWriter<Uint8Array>(new Uint8ArrayWriter(), { useWebWorkers: false });
  for (const [name, content] of Object.entries(files)) {
    await writer.add(name, new TextReader(content));
  }
  return writer.close();
}

function hwpxCell(row: number, col: number, spans: { rowSpan?: number; colSpan?: number }, content: string): string {
  return `<hp:tc><hp:subList><hp:p><hp:run charPrIDRef="0">${content}</hp:run></hp:p></hp:subList>`
    + `<hp:cellAddr colAddr="${col}" rowAddr="${row}"/>`
    + `<hp:cellSpan colSpan="${spans.colSpan ?? 1}" rowSpan="${spans.rowSpan ?? 1}"/></hp:tc>`;
}

function hwpxTable(rowCount: number, colCount: number, rows: string): string {
  return `<hp:tbl rowCnt="${rowCount}" colCnt="${colCount}">${rows}</hp:tbl>`;
}

function hwpxSection(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><hs:sec ${HWPX_NS}>${body}</hs:sec>`;
}

function hwpxParagraph(text: string): string {
  return `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>${text}</hp:t></hp:run></hp:p>`;
}

async function makeHwpx(sectionBody: string, extra: Record<string, string> = {}): Promise<Uint8Array> {
  return makeZip({
    "Contents/header.xml": `<?xml version="1.0" encoding="UTF-8"?><hh:head ${HWPX_NS}><hh:refList/></hh:head>`,
    "Contents/section0.xml": hwpxSection(sectionBody),
    ...extra,
  });
}

function wCell(text: string, opts: { gridSpan?: number; vMerge?: "restart" | "continue" } = {}): string {
  const parts: string[] = [];
  if (opts.gridSpan) parts.push(`<w:gridSpan w:val="${opts.gridSpan}"/>`);
  if (opts.vMerge) parts.push(`<w:vMerge w:val="${opts.vMerge}"/>`);
  const tcPr = parts.length ? `<w:tcPr>${parts.join("")}</w:tcPr>` : "";
  const body = text ? `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>` : `<w:p/>`;
  return `<w:tc>${tcPr}${body}</w:tc>`;
}

function wRow(cells: string): string {
  return `<w:tr>${cells}</w:tr>`;
}

async function makeDocx(documentXml: string): Promise<Uint8Array> {
  return makeZip({
    "[Content_Types].xml": '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8"?><w:document ${WORD_NS}><w:body>${documentXml}</w:body></w:document>`,
  });
}

function cellsOf(table: ExtractedTable): Map<string, TableCell> {
  return new Map(table.cells.map((cell) => [`${cell.row}:${cell.col}`, cell]));
}

test("HWPX extraction restores merged cell coordinates and preceding paragraph title", async () => {
  const rows = `<hp:tr>${hwpxCell(0, 0, { colSpan: 2 }, "<hp:t>항목</hp:t>")}${hwpxCell(0, 2, {}, "<hp:t>값</hp:t>")}</hp:tr>`
    + `<hp:tr>${hwpxCell(1, 0, { rowSpan: 2 }, "<hp:t>첫줄</hp:t><hp:lineBreak/><hp:t>둘째줄</hp:t>")}${hwpxCell(1, 1, {}, "<hp:t>가운데</hp:t>")}${hwpxCell(1, 2, {}, "<hp:t>42</hp:t>")}</hp:tr>`
    + `<hp:tr>${hwpxCell(2, 1, {}, "<hp:t>끝</hp:t>")}${hwpxCell(2, 2, {}, "<hp:t>값2</hp:t>")}</hp:tr>`;
  const bytes = await makeHwpx(hwpxParagraph("2026년 매출 요약")
    + `<hp:p><hp:run>${hwpxTable(3, 3, rows)}</hp:run></hp:p>`);
  const result = await parseHwpxTables(bytes, { nestedTables: "inline", language: "ko" });
  assert.equal(result.status, "ok");
  assert.equal(result.tables.length, 1);
  const table = result.tables[0];
  assert.equal(table.title, "2026년 매출 요약");
  assert.equal(table.rowCount, 3);
  assert.equal(table.colCount, 3);
  const cells = cellsOf(table);
  assert.deepEqual({ rowSpan: cells.get("0:0")?.colSpan, colSpan: cells.get("0:0")?.rowSpan }, { rowSpan: 2, colSpan: 1 });
  assert.equal(cells.get("0:0")?.text, "항목");
  assert.equal(cells.get("1:0")?.rowSpan, 2);
  assert.equal(cells.get("1:0")?.text, "첫줄\n둘째줄");
  assert.equal(cells.get("2:1")?.text, "끝");
});

test("HWPX nested tables flatten inline by default and split into separate tables on request", async () => {
  const inner = hwpxTable(2, 2, `<hp:tr>${hwpxCell(0, 0, {}, "<hp:t>안쪽A</hp:t>")}${hwpxCell(0, 1, {}, "<hp:t>안쪽B</hp:t>")}</hp:tr>`
    + `<hp:tr>${hwpxCell(1, 0, {}, "<hp:t>안쪽C</hp:t>")}${hwpxCell(1, 1, {}, "<hp:t>99</hp:t>")}</hp:tr>`);
  const outerCell = `<hp:tc><hp:subList>`
    + `<hp:p><hp:run><hp:t>바깥</hp:t></hp:run></hp:p>`
    + `<hp:p><hp:run>${inner}</hp:run></hp:p>`
    + `</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc>`;
  const bytes = await makeHwpx(hwpxParagraph("중첩 표 문서") + `<hp:p><hp:run>${hwpxTable(1, 1, `<hp:tr>${outerCell}</hp:tr>`)}</hp:run></hp:p>`);

  const inline = await parseHwpxTables(bytes, { nestedTables: "inline", language: "ko" });
  assert.equal(inline.status, "ok");
  assert.equal(inline.tables.length, 1);
  const inlineText = inline.tables[0].cells[0].text;
  assert.match(inlineText, /바깥/);
  assert.match(inlineText, /안쪽A \| 안쪽B/);
  assert.match(inlineText, /99/);

  const separate = await parseHwpxTables(bytes, { nestedTables: "separate", language: "ko" });
  assert.equal(separate.status, "ok");
  assert.equal(separate.tables.length, 2);
  const outer = separate.tables[0];
  assert.equal(outer.title, "중첩 표 문서");
  assert.equal(outer.cells[0].text.includes("안쪽A"), false);
  assert.equal(outer.cells[0].text, "바깥");
  const nested = separate.tables[1];
  assert.ok(nested.title.includes("중첩 표 문서"));
  assert.equal(nested.rowCount, 2);
  assert.equal(cellsOf(nested).get("0:0")?.text, "안쪽A");
  assert.equal(cellsOf(nested).get("1:1")?.text, "99");
});

test("HWPX encrypted documents fail closed and empty versus damaged files are distinguished", async () => {
  const encrypted = await makeHwpx(
    hwpxParagraph("암호"),
    {
      "META-INF/manifest.xml": `<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><odf:file-entry odf:full-path="Contents/section0.xml"><odf:encryption-data odf:checksum="abc"/></odf:file-entry></odf:manifest>`,
    },
  );
  const encryptedResult = await parseHwpxTables(encrypted, { nestedTables: "inline", language: "ko" });
  assert.equal(encryptedResult.status, "unreadable");
  assert.equal(encryptedResult.errorCode, "ENCRYPTED");
  assert.equal(encryptedResult.tables.length, 0);
  assert.ok(encryptedResult.skippedTables.some((item) => item.reason === "encrypted"));

  const empty = await makeHwpx(hwpxParagraph("표가 없는 문서"));
  const emptyResult = await parseHwpxTables(empty, { nestedTables: "inline", language: "ko" });
  assert.equal(emptyResult.status, "empty");
  assert.equal(emptyResult.tables.length, 0);

  const damaged = await parseHwpxTables(new TextEncoder().encode("not a zip"), { nestedTables: "inline", language: "ko" });
  assert.equal(damaged.status, "unreadable");
  assert.ok(damaged.errorCode === "CORRUPT" || damaged.errorCode === "PARSE_FAILED");

  const brokenXml = await makeHwpx(`<hp:p></hs:sec>`);
  const brokenResult = await parseHwpxTables(brokenXml, { nestedTables: "inline", language: "ko" });
  assert.equal(brokenResult.status, "unreadable");
});

test("HWPX and DOCX report tables they cannot import instead of dropping them silently", async () => {
  const tinyTable = hwpxTable(1, 1, `<hp:tr>${hwpxCell(0, 0, {}, "<hp:t></hp:t>")}</hp:tr>`);
  const textboxHwpx = await makeHwpx(
    `<hp:p><hp:run><hp:drawText><hp:subList><hp:p><hp:run>${tinyTable}</hp:run></hp:p></hp:subList></hp:drawText></hp:run></hp:p>`,
  );
  const textboxResult = await parseHwpxTables(textboxHwpx, { nestedTables: "inline", language: "ko" });
  assert.equal(textboxResult.status, "empty");
  assert.ok(textboxResult.skippedTables.some((item) => item.reason === "textbox-table"));

  const pictureHwpx = await makeHwpx(`<hp:p><hp:run><hp:pic/></hp:run></hp:p>`);
  const pictureResult = await parseHwpxTables(pictureHwpx, { nestedTables: "inline", language: "ko" });
  assert.equal(pictureResult.status, "empty");
  assert.ok(pictureResult.skippedTables.some((item) => item.reason === "picture-only-document"));

  const docxTextbox = await makeDocx(
    `<w:p><w:r><w:txbxContent><w:tbl><w:tr>${wCell("글상자 표")}</w:tr></w:tbl></w:txbxContent></w:r></w:p>`,
  );
  const docxResult = await parseDocxTables(docxTextbox, { nestedTables: "inline", language: "ko" });
  assert.equal(docxResult.status, "empty");
  assert.ok(docxResult.skippedTables.some((item) => item.reason === "textbox-table"));
});

test("DOCX extraction restores gridSpan and vMerge spans with the preceding paragraph title", async () => {
  const tableXml = "<w:tbl><w:tblGrid><w:gridCol w:w=\"100\"/><w:gridCol w:w=\"100\"/><w:gridCol w:w=\"100\"/></w:tblGrid>"
    + wRow(wCell("병합 헤더", { gridSpan: 2 }) + wCell("값"))
    + wRow(wCell("세로", { vMerge: "restart" }) + wCell("A") + wCell("1"))
    + wRow(wCell("", { vMerge: "continue" }) + wCell("B") + wCell("2"))
    + "</w:tbl>";
  const bytes = await makeDocx(`<w:p><w:r><w:t>표 제목 문단</w:t></w:r></w:p>${tableXml}`);
  const result = await parseDocxTables(bytes, { nestedTables: "inline", language: "ko" });
  assert.equal(result.status, "ok");
  assert.equal(result.tables.length, 1);
  const table = result.tables[0];
  assert.equal(table.title, "표 제목 문단");
  assert.equal(table.rowCount, 3);
  assert.equal(table.colCount, 3);
  const cells = cellsOf(table);
  assert.equal(cells.get("0:0")?.colSpan, 2);
  assert.equal(cells.get("0:0")?.text, "병합 헤더");
  assert.equal(cells.get("1:0")?.rowSpan, 2);
  assert.equal(cells.get("1:0")?.text, "세로");
  assert.equal(cells.has("2:0"), false);
  assert.equal(cells.get("2:1")?.text, "B");
  assert.equal(table.cells.length, 7);
});

test("DOCX encrypted Office container fails closed", async () => {
  const marker = "EncryptedPackage";
  const bytes = new Uint8Array(8 + marker.length * 2);
  bytes.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  for (let index = 0; index < marker.length; index += 1) {
    bytes[8 + index * 2] = marker.charCodeAt(index);
  }
  const result = await parseDocxTables(bytes, { nestedTables: "inline", language: "ko" });
  assert.equal(result.status, "unreadable");
  assert.equal(result.errorCode, "ENCRYPTED_OFFICE");
  assert.equal(result.tables.length, 0);
});

test("DOC extraction reads a real .doc table path and marks flattened legacy tables", async () => {
  const sampleDoc = readFileSync(path.join(ROOT, "tests/fixtures/document-converters/sample.doc"));
  const sampleResult = await parseDocTables(sampleDoc, { nestedTables: "inline", language: "ko" });
  assert.equal(sampleResult.status, "empty");

  const bytes = new Uint8Array(textToDoc([
    { kind: "p", runs: [{ text: "영수증 내역" }] },
    { kind: "cell", runs: [{ text: "항목" }] },
    { kind: "rowEnd", runs: [{ text: "금액" }] },
    { kind: "cell", runs: [{ text: "식대" }] },
    { kind: "rowEnd", runs: [{ text: "12000" }] },
  ]));
  const model = docToText.model(bytes);
  assert.ok(model?.body?.some((paragraph) => paragraph.kind === "cell" || paragraph.kind === "rowEnd"));
  const result = await parseDocTables(bytes, { nestedTables: "inline", language: "ko" });
  assert.equal(result.status, "ok");
  assert.equal(result.tables.length, 1);
  const table = result.tables[0];
  assert.equal(table.title, "영수증 내역");
  assert.equal(table.isLegacyDocFlattened, true);
  assert.equal(table.rowCount, 2);
  assert.equal(table.colCount, 2);
  const cells = cellsOf(table);
  assert.equal(cells.get("0:0")?.text, "항목");
  assert.equal(cells.get("0:1")?.text, "금액");
  assert.equal(cells.get("1:0")?.text, "식대");
  assert.equal(cells.get("1:1")?.text, "12000");
  assert.ok(table.cells.every((cell) => cell.rowSpan === 1 && cell.colSpan === 1));
});

test("HWP extraction reads real merged tables and frees the WASM document", () => {
  const fixture = readFileSync(path.join(ROOT, "tests/fixtures/document-compare/wide-table/hwp-wide-table-before.hwp"));
  const document = new HwpDocument(new Uint8Array(fixture));
  let result: ReturnType<typeof extractHwpTables>;
  try {
    result = extractHwpTables(document, { nestedTables: "inline", language: "ko" });
  } finally {
    document.free();
  }
  assert.throws(() => document.getDocumentInfo(), /null pointer/i);
  assert.equal(result.status, "ok");
  assert.equal(result.tables.length, 2);
  const first = result.tables[0];
  assert.equal(first.title, "가. 총괄표");
  assert.equal(first.rowCount, 4);
  assert.equal(first.colCount, 5);
  const second = result.tables[1];
  assert.equal(second.title, "나. 세부 내역 (분기별 집행 비율은 계약 공정표를 따른다)");
  assert.equal(second.rowCount, 58);
  assert.equal(second.colCount, 22);
  assert.equal(second.cells.length, 1189);
  const cells = cellsOf(second);
  assert.deepEqual(
    {
      rowSpan: cells.get("0:0")?.rowSpan,
      colSpan: cells.get("0:0")?.colSpan,
      text: cells.get("0:0")?.text,
    },
    { rowSpan: 2, colSpan: 1, text: "구분" },
  );
  assert.equal(cells.get("0:5")?.colSpan, 2);
  assert.equal(cells.get("0:5")?.text, "재료비");
  assert.equal(cells.get("0:13")?.colSpan, 4);
  assert.equal(cells.get("0:13")?.text, "분기별 집행(%)");
});

test("merge modes preserve spans or fill every covered grid position", () => {
  const table: ExtractedTable = {
    title: "병합",
    rowCount: 3,
    colCount: 3,
    cells: [
      { row: 0, col: 0, rowSpan: 2, colSpan: 2, text: "Merged" },
      { row: 0, col: 2, rowSpan: 1, colSpan: 1, text: "H" },
      { row: 1, col: 2, rowSpan: 1, colSpan: 1, text: "x" },
      { row: 2, col: 0, rowSpan: 1, colSpan: 1, text: "a" },
      { row: 2, col: 1, rowSpan: 1, colSpan: 1, text: "b" },
      { row: 2, col: 2, rowSpan: 1, colSpan: 1, text: "c" },
    ],
  };
  const preserved = transformTable(table, { mergeMode: "preserve", convertNumbers: false });
  const master = preserved.cells.find((cell) => cell.row === 0 && cell.col === 0);
  assert.equal(master?.rowSpan, 2);
  assert.equal(master?.colSpan, 2);
  assert.equal(master?.value, "Merged");
  const filled = transformTable(table, { mergeMode: "unmerge-fill", convertNumbers: false });
  assert.equal(filled.cells.length, 9);
  assert.ok(filled.cells.every((cell) => cell.rowSpan === 1 && cell.colSpan === 1));
  const grid = new Map(filled.cells.map((cell) => [`${cell.row}:${cell.col}`, cell.value]));
  for (const key of ["0:0", "0:1", "1:0", "1:1"]) assert.equal(grid.get(key), "Merged");
  assert.equal(grid.get("0:2"), "H");
  assert.equal(grid.get("2:2"), "c");
});

test("number conversion is off by default and keeps protected strings and formulas as text", () => {
  const off = transformCellText("42", false, true);
  assert.deepEqual({ value: off.value, isText: off.isText, numFmt: off.numFmt }, { value: "42", isText: true, numFmt: "@" });
  for (const protectedText of ["01012345678", "00123", "03141", "2026.4.7", "2026-04-07", "2026/04/07", "26.04.07", "123-45-67890", "010-1234-5678", "=SUM(A1)", "+cmd", "@A1", "-1+1", "@foo"]) {
    const converted = transformCellText(protectedText, true, true);
    assert.equal(converted.isText, true, protectedText);
    assert.equal(converted.value, protectedText, protectedText);
    assert.equal(converted.numFmt, "@", protectedText);
  }
  for (const [text, expected] of [["0", 0], ["0.5", 0.5], ["42", 42], ["1,284,500,000", 1_284_500_000], ["-1234.5", -1234.5]] as const) {
    const converted = transformCellText(text, true, true);
    assert.equal(converted.isText, false, text);
    assert.equal(converted.value, expected, text);
  }
  assert.equal(transformCellText("-00123", true, true).isText, true);
});

test("accounting and percentage cells convert only when the column majority is numeric", () => {
  assert.equal(transformCellText("(3,200)", true, false).isText, true);
  assert.equal(transformCellText("(3,200)", true, true).value, -3200);
  assert.equal(transformCellText("12.5%", true, false).isText, true);
  const percent = transformCellText("12.5%", true, true);
  assert.equal(percent.isText, false);
  assert.equal(percent.value, 0.125);
  assert.equal(percent.numFmt, "0.0%");

  const numericColumn: ExtractedTable = {
    title: "열",
    rowCount: 4,
    colCount: 2,
    cells: [
      { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: "구분" },
      { row: 0, col: 1, rowSpan: 1, colSpan: 1, text: "금액" },
      { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: "a" },
      { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "(3,200)" },
      { row: 2, col: 0, rowSpan: 1, colSpan: 1, text: "b" },
      { row: 2, col: 1, rowSpan: 1, colSpan: 1, text: "100" },
      { row: 3, col: 0, rowSpan: 1, colSpan: 1, text: "c" },
      { row: 3, col: 1, rowSpan: 1, colSpan: 1, text: "200" },
    ],
  };
  const converted = transformTable(numericColumn, { mergeMode: "preserve", convertNumbers: true });
  assert.equal(converted.cells.find((cell) => cell.row === 1 && cell.col === 1)?.value, -3200);

  const mixedColumn: ExtractedTable = {
    ...numericColumn,
    cells: numericColumn.cells.map((cell) => {
      if (cell.row === 2 && cell.col === 1) return { ...cell, text: "미정" };
      if (cell.row === 3 && cell.col === 1) return { ...cell, text: "보류" };
      return cell;
    }),
  };
  const kept = transformTable(mixedColumn, { mergeMode: "preserve", convertNumbers: true });
  const keptCell = kept.cells.find((cell) => cell.row === 1 && cell.col === 1);
  assert.equal(keptCell?.isText, true);
  assert.equal(keptCell?.value, "(3,200)");
});

test("XLSX export normalizes sheet names, keeps merges, string formats and single-sheet offsets", async () => {
  const longTitle = "아주 긴 제목 [금지]:*?/\\ 문자를 포함한 표 이름이 서른한 자를 넘습니다";
  const mergedTable: ExtractedTable = {
    title: longTitle,
    rowCount: 2,
    colCount: 2,
    cells: [
      { row: 0, col: 0, rowSpan: 1, colSpan: 2, text: "헤더\n줄" },
      { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: "=SUM(A1)" },
      { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "42" },
    ],
  };
  const duplicateA: ExtractedTable = {
    title: "요약",
    rowCount: 1,
    colCount: 1,
    cells: [{ row: 0, col: 0, rowSpan: 1, colSpan: 1, text: "A" }],
  };
  const duplicateB: ExtractedTable = { ...duplicateA, cells: [{ row: 0, col: 0, rowSpan: 1, colSpan: 1, text: "B" }] };
  const emptyTitle: ExtractedTable = { ...duplicateA, title: "" };
  const multiBuffer = await buildXlsxBuffer([mergedTable, duplicateA, duplicateB, emptyTitle], {
    layout: "multi-sheet",
    mergeMode: "preserve",
    convertNumbers: true,
  });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(multiBuffer);
  assert.equal(workbook.worksheets.length, 4);
  for (const sheet of workbook.worksheets) {
    assert.ok(Array.from(sheet.name).length <= 31);
    assert.equal(/[\[\]:*?/\\]/.test(sheet.name), false);
  }
  assert.equal(new Set(workbook.worksheets.map((sheet) => sheet.name.toLowerCase())).size, 4);
  assert.equal(workbook.worksheets[1].name, "요약");
  assert.equal(workbook.worksheets[2].name, "요약_2");
  assert.equal(workbook.worksheets[3].name, "Sheet");
  const first = workbook.worksheets[0];
  assert.ok((first.model.merges ?? []).includes("A1:B1"));
  assert.equal(first.getCell("A1").numFmt, "@");
  assert.equal(first.getCell("A1").value, "헤더\n줄");
  assert.equal(first.getCell("A1").alignment?.wrapText, true);
  assert.equal(first.getCell("A2").numFmt, "@");
  assert.equal(first.getCell("A2").value, "=SUM(A1)");
  assert.equal(first.getCell("B2").value, 42);

  const used = new Set<string>();
  const firstSheet = sanitizeSheetName("a[1]:b/c", used);
  const secondSheet = sanitizeSheetName("a[1]:b/c", used);
  assert.equal(/[\[\]:*?/\\]/.test(firstSheet), false);
  assert.equal(secondSheet.endsWith("_2"), true);
  assert.ok(Array.from(secondSheet).length <= 31);

  const singleBuffer = await buildXlsxBuffer([mergedTable, duplicateA], {
    layout: "single-sheet",
    mergeMode: "preserve",
    convertNumbers: true,
  });
  const singleWorkbook = new ExcelJS.Workbook();
  await singleWorkbook.xlsx.load(singleBuffer);
  assert.equal(singleWorkbook.worksheets.length, 1);
  const sheet = singleWorkbook.worksheets[0];
  assert.equal(sheet.getCell("A1").value, longTitle);
  assert.ok((sheet.model.merges ?? []).includes("A2:B2"));
  assert.equal(sheet.getCell("A5").value, "요약");
  assert.equal(sheet.getCell("A6").value, "A");
});

test("CSV and TSV exports include BOM, escaping and newline flattening option", () => {
  const table: ExtractedTable = {
    title: "메모",
    rowCount: 2,
    colCount: 2,
    cells: [
      { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: "이름" },
      { row: 0, col: 1, rowSpan: 1, colSpan: 1, text: "메모" },
      { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: "홍길동" },
      { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "줄1\n줄2, \"인용\"" },
    ],
  };
  const csv = buildCsv(table, { mergeMode: "preserve", convertNumbers: false, flattenNewlinesInTextExport: false });
  assert.equal(csv.startsWith("\uFEFF"), true);
  assert.ok(csv.includes('"줄1\n줄2, ""인용"""'));
  const flatCsv = buildCsv(table, { mergeMode: "preserve", convertNumbers: false, flattenNewlinesInTextExport: true });
  assert.ok(flatCsv.includes('"줄1 줄2, ""인용"""'));
  assert.equal(flatCsv.includes("\n줄2"), false);

  const tsv = buildTsv(table, { mergeMode: "preserve", convertNumbers: false, flattenNewlinesInTextExport: false });
  assert.ok(tsv.includes('"줄1\n줄2, ""인용"""'));
  const flatTsv = buildTsv(table, { mergeMode: "preserve", convertNumbers: false, flattenNewlinesInTextExport: true });
  assert.ok(flatTsv.includes('"줄1 줄2, ""인용"""'));
  const selected = buildSelectedTsv([table, { ...table, title: "둘째" }], {
    mergeMode: "preserve",
    convertNumbers: false,
    flattenNewlinesInTextExport: true,
  });
  assert.equal(selected.split("\n\n").length, 2);
});

test("primary table extraction worker and its imported modules never reference @rhwp/core", () => {
  const entry = path.join(ROOT, "src/features/table-extractor/tableExtractor.worker.ts");
  const visited = new Set<string>();
  const queue = [entry];
  while (queue.length) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);
    const source = readFileSync(current, "utf8");
    assert.equal(source.includes("@rhwp/core"), false, `${path.relative(ROOT, current)} must not reference @rhwp/core`);
    const importPattern = /from\s+["'](\.[^"']+)["']/g;
    for (const match of source.matchAll(importPattern)) {
      const specifier = match[1];
      const resolved = path.resolve(path.dirname(current), specifier);
      if (existsSync(resolved)) queue.push(resolved);
      else if (existsSync(`${resolved}.ts`)) queue.push(`${resolved}.ts`);
    }
  }
  assert.ok(visited.size >= 5, `visited ${visited.size}: ${[...visited].join(", ")}`);
  const hwpWorker = readFileSync(path.join(ROOT, "src/features/table-extractor/tableHwp.worker.ts"), "utf8");
  assert.ok(hwpWorker.includes("createRhwpInitializer"));
  assert.ok(hwpWorker.includes("document?.free()"));
});
