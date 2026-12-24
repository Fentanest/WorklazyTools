import assert from "node:assert/strict";
import test from "node:test";

import ExcelJS from "exceljs";

import {
  buildSheetTrimBlocks,
  cloneCellValue,
  cloneData,
  columnLettersToNumber,
  columnNumberToLetters,
  createSafeUniqueName,
  createSheetName,
  decodeCsv,
  expandSpreadsheetMlCdata,
  getExtension,
  getSheetBounds,
  hasCellMetadata,
  hasCellStyle,
  isEncryptedFile,
  isSheetTrimValueEmpty,
  normalizeSheetJsValue,
  parsedSheetOptions,
  planKey,
  quoteSheetName,
  readCsv,
  stripExtension,
  toArrayBuffer,
} from "../../src/features/excel-merger/excelWorkerHelpers.ts";

test("column letters and numbers convert across boundaries", () => {
  assert.equal(columnLettersToNumber("A"), 1);
  assert.equal(columnLettersToNumber("Z"), 26);
  assert.equal(columnLettersToNumber("AA"), 27);
  assert.equal(columnNumberToLetters(1), "A");
  assert.equal(columnNumberToLetters(26), "Z");
  assert.equal(columnNumberToLetters(27), "AA");
  assert.equal(columnNumberToLetters(702), "ZZ");
  assert.equal(columnNumberToLetters(703), "AAA");
});

test("sheet names sanitize invalid characters, reserved history, and duplicates within 31 chars", () => {
  const used = new Set<string>();
  assert.equal(createSafeUniqueName("Data", used), "Data");
  assert.equal(createSafeUniqueName("Data", used), "Data (2)");
  assert.equal(createSafeUniqueName("history", used), "History_");
  assert.equal(createSafeUniqueName("a/b:c*d?e[f]", used), "a_b_c_d_e_f_");
  const long = "x".repeat(40);
  const first = createSafeUniqueName(long, used);
  const second = createSafeUniqueName(long, used);
  assert.equal(first.length, 31);
  assert.equal(second.length, 31);
  assert.ok(second.endsWith(" (2)"));
  const sheetUsed = new Set<string>();
  assert.equal(createSheetName("book.xlsx", "Sheet1", "file-sheet", sheetUsed), "book_Sheet1");
  assert.equal(createSheetName("book.xlsx", "Sheet1", "sheet-file", sheetUsed), "Sheet1_book");
  assert.equal(createSheetName("book.xlsx", "Sheet1", "sheet", sheetUsed), "Sheet1");
  assert.equal(quoteSheetName("O'Brien"), "'O''Brien'");
});

test("file extension and plan key helpers keep case-insensitive extensions", () => {
  assert.equal(getExtension("BOOK.XLSX"), "xlsx");
  assert.equal(getExtension("no-extension"), "no-extension");
  assert.equal(stripExtension("a.b.xlsx"), "a.b");
  assert.equal(planKey(2, "Sheet1"), "2:Sheet1");
});

test("CSV decode and read preserve text values and sheet naming", async () => {
  const bytes = new TextEncoder().encode("code,value\n001,2\n");
  assert.equal(decodeCsv(bytes, "utf-8"), "code,value\n001,2\n");
  const workbook = await readCsv("report.csv", bytes, "utf-8");
  const sheet = workbook.worksheets[0];
  assert.equal(sheet.name, "report");
  assert.equal(sheet.getCell("A2").value, "001");
});

test("sheet bounds follow populated cells and retained merges", () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Data");
  sheet.getCell("B2").value = "value";
  sheet.getCell("A3").value = "";
  assert.deepEqual(getSheetBounds(sheet, true), { rows: 2, columns: 2 });
  const merged = workbook.addWorksheet("Merged");
  merged.mergeCells("C4:D5");
  assert.deepEqual(getSheetBounds(merged, true, true), { rows: 5, columns: 4 });
  assert.deepEqual(getSheetBounds(merged, false, true), { rows: 5, columns: 4 });
});

test("trim blocks group consecutive indexes meeting the threshold", () => {
  assert.deepEqual(buildSheetTrimBlocks([], 2), []);
  assert.deepEqual(buildSheetTrimBlocks([2, 3, 4, 8, 9], 2), [[2, 3], [8, 2]]);
  assert.deepEqual(buildSheetTrimBlocks([1, 3, 5], 2), []);
  assert.deepEqual(buildSheetTrimBlocks([1, 2, 3, 7], 3), [[1, 3]]);
});

test("empty-value and cell metadata checks distinguish blank strings from stored cells", () => {
  assert.equal(isSheetTrimValueEmpty(null), true);
  assert.equal(isSheetTrimValueEmpty(undefined), true);
  assert.equal(isSheetTrimValueEmpty("   "), true);
  assert.equal(isSheetTrimValueEmpty("value"), false);
  assert.equal(isSheetTrimValueEmpty(0), false);
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Data");
  const plain = sheet.getCell("A1");
  assert.equal(hasCellStyle(plain), false);
  assert.equal(hasCellMetadata(plain), false);
  plain.note = "review";
  assert.equal(hasCellMetadata(plain), true);
  plain.style = { font: { bold: true } };
  assert.equal(hasCellStyle(plain), true);
  assert.equal(hasCellStyle(sheet.getCell("B1")), false);
});

test("sheet options clone only when formatting retention is enabled", () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Data");
  sheet.properties.tabColor = { argb: "FF112233" };
  assert.equal(parsedSheetOptions(sheet, { formulas: true, formatting: false }), undefined);
  const options = parsedSheetOptions(sheet, { formulas: true, formatting: true });
  assert.deepEqual(options?.properties?.tabColor, { argb: "FF112233" });
  assert.notEqual(options?.properties, sheet.properties);
});

test("clone helpers duplicate structured cell values without retaining references", () => {
  assert.equal(cloneCellValue(undefined), null);
  assert.equal(cloneCellValue(null), null);
  const value = { richText: [{ text: "hello" }] } as never;
  const cloned = cloneCellValue(value);
  assert.deepEqual(cloned, value);
  assert.notEqual(cloned, value);
  assert.deepEqual(cloneData({ nested: [1, 2] }), { nested: [1, 2] });
});

test("encryption detection checks compound signatures and CSV is never encrypted", () => {
  assert.equal(isEncryptedFile("data.csv", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])), false);
  assert.equal(isEncryptedFile("book.xlsx", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])), true);
  assert.equal(isEncryptedFile("book.xlsx", new Uint8Array([0x50, 0x4b, 0x03, 0x04])), false);
});

test("SpreadsheetML CDATA expansion and SheetJS value normalization preserve scalar values", () => {
  assert.equal(expandSpreadsheetMlCdata("<![CDATA[a & <b>]]>"), "a &amp; &lt;b&gt;");
  assert.equal(normalizeSheetJsValue(undefined), null);
  assert.equal(normalizeSheetJsValue("text"), "text");
  assert.equal(normalizeSheetJsValue(12.5), 12.5);
  const date = new Date(2026, 0, 2);
  assert.equal(normalizeSheetJsValue(date), date);
  assert.equal(normalizeSheetJsValue({ a: 1 }), "[object Object]");
  const buffer = toArrayBuffer(new Uint8Array([1, 2, 3]));
  assert.deepEqual([...new Uint8Array(buffer)], [1, 2, 3]);
});
