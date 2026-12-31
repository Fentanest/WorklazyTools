import assert from "node:assert/strict";
import test from "node:test";

import ExcelJS from "exceljs";
import JSZip from "jszip";

import { scanOoxmlLoss } from "../../src/features/spreadsheet-core/ooxmlLossScanner.ts";
import { writeStyledXlsxBuffer } from "../../src/features/spreadsheet-core/xlsxExportWorkerHelper.ts";
import { appendCellNote, highlightOriginalWorkbook } from "../../src/features/excel-compare/highlightOriginalWorkbook.ts";
import {
  buildPasteCompareSheets,
  buildPasteCompareTsv,
  compareNumericText,
  comparePastedTables,
  formatChangeRate,
  parseNumericText,
  pasteTabSheetName,
} from "../../src/features/excel-compare/pasteCompareEngine.ts";
import type { ExcelCompareRecord } from "../../src/features/excel-compare/types.ts";

test("single-column paste comparison uses multiset occurrence differences", () => {
  const result = comparePastedTables(
    [["사과"], ["사과"], ["사과"], ["배"]],
    [["사과"], ["귤"]],
  );
  assert.equal(result.mode, "single-column");
  assert.equal(result.tabs.both.length, 1);
  assert.equal(result.tabs.onlyA.length, 3);
  assert.equal(result.tabs.onlyB.length, 1);
  assert.equal(result.tabs.diff.length, 0);
  assert.deepEqual(result.summary, { both: 1, onlyA: 3, onlyB: 1, diff: 0 });
  assert.deepEqual(result.tabs.both[0], {
    key: "사과",
    leftRow: 1,
    rightRow: 1,
    leftCells: ["사과"],
    rightCells: ["사과"],
    leftValue: "사과",
    rightValue: "사과",
  });
  assert.deepEqual(result.tabs.onlyA.filter((row) => row.key === "사과").map((row) => row.leftRow), [2, 3]);
  assert.equal(result.tabs.onlyA.find((row) => row.key === "배")?.leftRow, 4);
  assert.equal(result.tabs.onlyB[0].key, "귤");
  assert.equal(result.tabs.onlyB[0].rightRow, 2);
});

test("two-column paste comparison reuses key comparison and parses numeric differences", () => {
  const left = [
    ["사과", "1,200"],
    ["배", "₩3,000"],
    ["포도", "(1,200)"],
    ["감", "0"],
    ["음수", "0"],
    ["귤", "10%"],
    ["일치", "100"],
    ["A만", "5"],
  ];
  const right = [
    ["사과", "1,500"],
    ["배", "3,000원"],
    ["포도", "-1,500"],
    ["감", "100"],
    ["음수", "-50"],
    ["귤", "15%"],
    ["일치", "100"],
    ["B만", "7"],
  ];
  const result = comparePastedTables(left, right);
  assert.equal(result.mode, "key");
  assert.deepEqual(result.summary, { both: 1, onlyA: 1, onlyB: 1, diff: 6 });
  assert.equal(result.tabs.both[0].key, "일치");
  assert.equal(result.tabs.onlyA[0].key, "A만");
  assert.equal(result.tabs.onlyB[0].key, "B만");

  const diffByKey = new Map(result.tabs.diff.map((row) => [row.key, row]));
  const apple = diffByKey.get("사과")!;
  assert.ok(apple.numeric);
  assert.equal(apple.numeric.difference, 300);
  assert.equal(apple.numeric.percent, 0.25);
  assert.equal(formatChangeRate(apple.numeric, "ko"), "+25%");
  assert.equal(formatChangeRate(apple.numeric, "en"), "+25%");

  const pear = diffByKey.get("배")!;
  assert.ok(pear.numeric);
  assert.equal(pear.numeric.left, 3000);
  assert.equal(pear.numeric.right, 3000);
  assert.equal(pear.numeric.difference, 0);

  const grape = diffByKey.get("포도")!;
  assert.ok(grape.numeric);
  assert.equal(grape.numeric.left, -1200);
  assert.equal(grape.numeric.right, -1500);
  assert.equal(grape.numeric.difference, -300);
  assert.equal(formatChangeRate(grape.numeric, "ko"), "-25%");

  const persimmon = diffByKey.get("감")!;
  assert.ok(persimmon.numeric);
  assert.equal(formatChangeRate(persimmon.numeric, "ko"), "0에서 증가");
  assert.equal(formatChangeRate(persimmon.numeric, "en"), "Increased from 0");
  assert.equal(formatChangeRate(persimmon.numeric, "ko").includes("Infinity"), false);
  assert.equal(formatChangeRate(persimmon.numeric, "ko").includes("NaN"), false);

  const negative = diffByKey.get("음수")!;
  assert.ok(negative.numeric);
  assert.equal(formatChangeRate(negative.numeric, "ko"), "0에서 감소");
  assert.equal(formatChangeRate(negative.numeric, "en"), "Decreased from 0");

  const tangerine = diffByKey.get("귤")!;
  assert.ok(tangerine.numeric);
  assert.equal(tangerine.numeric.left, 10);
  assert.equal(tangerine.numeric.right, 15);
  assert.equal(tangerine.numeric.difference, 5);
  assert.equal(formatChangeRate(tangerine.numeric, "ko"), "+50%");

  assert.equal(parseNumericText("1,200"), 1200);
  assert.equal(parseNumericText("₩1,200"), 1200);
  assert.equal(parseNumericText("1,200원"), 1200);
  assert.equal(parseNumericText("(1,200)"), -1200);
  assert.equal(parseNumericText("12.5%"), 12.5);
  assert.equal(parseNumericText("not a number"), null);
  const zeroBoth = compareNumericText("0", "0");
  assert.ok(zeroBoth);
  assert.equal(formatChangeRate(zeroBoth, "ko"), "0%");

  const diffTsv = buildPasteCompareTsv(result, "diff", "ko");
  assert.ok(diffTsv.includes("차이 (B − A)"));
  assert.ok(diffTsv.includes("0에서 증가"));
  assert.equal(diffTsv.includes("Infinity"), false);
  assert.equal(diffTsv.includes("NaN"), false);
  assert.equal(pasteTabSheetName("both", "ko"), "양쪽_모두");
  assert.equal(pasteTabSheetName("diff", "en"), "Value_Diff");
});

test("highlightOriginalWorkbook preserves workbook formatting and appends notes", async () => {
  const source = new ExcelJS.Workbook();
  const sheet = source.addWorksheet("Data");
  sheet.addRows([["키", "값"], ["a", 150], ["b", 200], ["d", 300]]);
  sheet.getColumn(1).width = 28;
  sheet.getCell("B2").note = "기존 메모";
  sheet.getCell("B4").note = {
    texts: [{ text: "리치", font: { bold: true } }, { text: " 메모" }],
  } as ExcelJS.Comment;
  const rightBuffer = await workbookBuffer(source);

  const records: ExcelCompareRecord[] = [
    {
      status: "changed", leftRow: 2, rightRow: 2, leftColumn: 2, rightColumn: 2,
      key: "a", displayKey: "a", leftValue: "100", rightValue: "150", change: "VALUE", reason: "VALUE",
    },
    {
      status: "added", leftRow: null, rightRow: 4, leftColumn: null, rightColumn: 2,
      key: "d", displayKey: "d", leftValue: "", rightValue: "300", change: "CELL", reason: "ADDED",
    },
    {
      status: "removed", leftRow: 4, rightRow: null, leftColumn: 1, rightColumn: null,
      key: "c", displayKey: "c", leftValue: "c", rightValue: "", change: "CELL", reason: "REMOVED",
    },
    {
      status: "removed", leftRow: 4, rightRow: null, leftColumn: 2, rightColumn: null,
      key: "c", displayKey: "c", leftValue: "300", rightValue: "", change: "CELL", reason: "REMOVED",
    },
  ];

  const output = await highlightOriginalWorkbook({
    rightBuffer,
    rightFormat: "xlsx",
    rightSheetName: "Data",
    records,
    language: "ko",
  });
  const result = new ExcelJS.Workbook();
  await result.xlsx.load(Buffer.from(output));
  const dataSheet = result.getWorksheet("Data");
  assert.ok(dataSheet);
  assert.equal(dataSheet.getColumn(1).width, 28);
  assert.equal(dataSheet.getCell("A2").value, "a");
  assert.equal(dataSheet.getCell("B2").value, 150);
  assert.equal(dataSheet.getCell("B2").fill?.fgColor?.argb, "FFFEF08A");
  assert.equal(noteText(dataSheet.getCell("B2").note), "기존 메모\n변경 전: 100 → 변경 후: 150");
  assert.equal(dataSheet.getCell("B4").fill?.fgColor?.argb, "FFFEF08A");
  const b4Note = noteText(dataSheet.getCell("B4").note);
  assert.ok(b4Note.includes("리치 메모"));
  assert.ok(b4Note.includes("추가됨: 300"));
  assert.ok(b4Note.includes("\n추가됨: 300"));
  assert.equal(dataSheet.getCell("A4").value, "d");

  const worksheets = result.worksheets;
  assert.equal(worksheets.at(-1)?.name, "삭제된_행_목록");
  const removedSheet = worksheets.at(-1)!;
  assert.equal(removedSheet.getCell("A2").value, "4");
  assert.equal(removedSheet.getCell("B2").value, "c");
  assert.equal(removedSheet.getCell("C2").value, "300");

  assert.equal(appendCellNote("old", "new"), "old\nnew");
  const rich = appendCellNote({ texts: [{ text: "rich", font: { bold: true } }] }, "add");
  assert.equal(typeof rich, "object");
  assert.equal(noteText(rich), "rich\nadd");

  const english = await highlightOriginalWorkbook({
    rightBuffer,
    rightFormat: "xlsx",
    rightSheetName: "Data",
    records,
    language: "en",
  });
  const englishBook = new ExcelJS.Workbook();
  await englishBook.xlsx.load(Buffer.from(english));
  assert.equal(englishBook.worksheets.at(-1)?.name, "Removed_Rows");
});

test("highlightOriginalWorkbook keeps shared-style border cells uncolored", async () => {
  const source = new ExcelJS.Workbook();
  const sheet = source.addWorksheet("Data");
  const thin = { style: "thin" as const };
  for (let row = 1; row <= 4; row += 1) {
    for (let column = 1; column <= 4; column += 1) {
      const cell = sheet.getCell(row, column);
      cell.value = `${row}-${column}`;
      cell.border = { top: thin, bottom: thin, left: thin, right: thin };
    }
  }
  const rightBuffer = await workbookBuffer(source);
  const records: ExcelCompareRecord[] = [
    {
      status: "changed", leftRow: 3, rightRow: 3, leftColumn: 4, rightColumn: 4,
      key: "3-4", displayKey: "3-4", leftValue: "3-4-left", rightValue: "3-4-right", change: "VALUE", reason: "VALUE",
    },
  ];
  const output = await highlightOriginalWorkbook({
    rightBuffer,
    rightFormat: "xlsx",
    rightSheetName: "Data",
    records,
    language: "en",
  });
  const result = new ExcelJS.Workbook();
  await result.xlsx.load(Buffer.from(output));
  const dataSheet = result.getWorksheet("Data")!;
  for (let row = 1; row <= 4; row += 1) {
    for (let column = 1; column <= 4; column += 1) {
      const cell = dataSheet.getCell(row, column);
      if (row === 3 && column === 4) {
        assert.equal(cell.fill?.fgColor?.argb, "FFFEF08A");
      } else {
        assert.notEqual(cell.fill?.fgColor?.argb, "FFFEF08A", `${cell.address} must not be highlighted`);
      }
      assert.equal(cell.border?.top?.style, "thin", `${cell.address} top border`);
      assert.equal(cell.border?.bottom?.style, "thin", `${cell.address} bottom border`);
      assert.equal(cell.border?.left?.style, "thin", `${cell.address} left border`);
      assert.equal(cell.border?.right?.style, "thin", `${cell.address} right border`);
    }
  }
});

test("highlightOriginalWorkbook writes matching language notes for native and reconstructed workbooks", async () => {
  const records: ExcelCompareRecord[] = [
    {
      status: "changed", leftRow: 1, rightRow: 1, leftColumn: 2, rightColumn: 2,
      key: "a", displayKey: "a", leftValue: "100", rightValue: "150", change: "VALUE", reason: "VALUE",
    },
    {
      status: "added", leftRow: null, rightRow: 2, leftColumn: null, rightColumn: 2,
      key: "d", displayKey: "d", leftValue: "", rightValue: "300", change: "CELL", reason: "ADDED",
    },
  ];

  const source = new ExcelJS.Workbook();
  const sheet = source.addWorksheet("Data");
  sheet.addRows([["a", 150], ["d", 300]]);
  const rightBuffer = await workbookBuffer(source);
  const rightPreview = {
    name: "Data",
    rowCount: 2,
    columnCount: 2,
    cells: [
      { row: 1, column: 1, address: "A1", type: "string" as const, value: "a", displayValue: "a" },
      { row: 1, column: 2, address: "B1", type: "number" as const, value: 150, displayValue: "150" },
      { row: 2, column: 1, address: "A2", type: "string" as const, value: "d", displayValue: "d" },
      { row: 2, column: 2, address: "B2", type: "number" as const, value: 300, displayValue: "300" },
    ],
  };

  const englishNative = await highlightOriginalWorkbook({
    rightBuffer, rightFormat: "xlsx", rightSheetName: "Data", records, language: "en",
  });
  const englishNativeBook = new ExcelJS.Workbook();
  await englishNativeBook.xlsx.load(Buffer.from(englishNative));
  const englishNativeSheet = englishNativeBook.getWorksheet("Data")!;
  assert.equal(noteText(englishNativeSheet.getCell("B1").note), "Before: 100 → After: 150");
  assert.equal(noteText(englishNativeSheet.getCell("B2").note), "Added: 300");

  const koreanNative = await highlightOriginalWorkbook({
    rightBuffer, rightFormat: "xlsx", rightSheetName: "Data", records, language: "ko",
  });
  const koreanNativeBook = new ExcelJS.Workbook();
  await koreanNativeBook.xlsx.load(Buffer.from(koreanNative));
  const koreanNativeSheet = koreanNativeBook.getWorksheet("Data")!;
  assert.equal(noteText(koreanNativeSheet.getCell("B1").note), "변경 전: 100 → 변경 후: 150");
  assert.equal(noteText(koreanNativeSheet.getCell("B2").note), "추가됨: 300");

  const englishReconstructed = await highlightOriginalWorkbook({
    rightBuffer, rightFormat: "csv", rightSheetName: "Data", records, rightPreview, language: "en",
  });
  const englishReconstructedBook = new ExcelJS.Workbook();
  await englishReconstructedBook.xlsx.load(Buffer.from(englishReconstructed));
  const englishReconstructedSheet = englishReconstructedBook.getWorksheet("Data")!;
  assert.equal(noteText(englishReconstructedSheet.getCell("B1").note), "Before: 100 → After: 150");
  assert.equal(noteText(englishReconstructedSheet.getCell("B2").note), "Added: 300");

  const koreanReconstructed = await highlightOriginalWorkbook({
    rightBuffer, rightFormat: "csv", rightSheetName: "Data", records, rightPreview, language: "ko",
  });
  const koreanReconstructedBook = new ExcelJS.Workbook();
  await koreanReconstructedBook.xlsx.load(Buffer.from(koreanReconstructed));
  const koreanReconstructedSheet = koreanReconstructedBook.getWorksheet("Data")!;
  assert.equal(noteText(koreanReconstructedSheet.getCell("B1").note), "변경 전: 100 → 변경 후: 150");
  assert.equal(noteText(koreanReconstructedSheet.getCell("B2").note), "추가됨: 300");
});

test("comparePastedTables keeps original row numbers across blank rows", () => {
  const singleColumn = comparePastedTables(
    [["사과"], [""], ["배"]],
    [["사과"], ["  "], ["귤"]],
  );
  assert.equal(singleColumn.mode, "single-column");
  assert.equal(singleColumn.tabs.both[0].leftRow, 1);
  assert.equal(singleColumn.tabs.both[0].rightRow, 1);
  assert.equal(singleColumn.tabs.onlyA[0].key, "배");
  assert.equal(singleColumn.tabs.onlyA[0].leftRow, 3);
  assert.equal(singleColumn.tabs.onlyB[0].key, "귤");
  assert.equal(singleColumn.tabs.onlyB[0].rightRow, 3);

  const keyMode = comparePastedTables(
    [["K1", "100"], ["", ""], ["K2", "200"]],
    [["K1", "100"], ["", ""], ["K2", "250"], ["", ""], ["K3", "10"]],
  );
  assert.equal(keyMode.mode, "key");
  assert.equal(keyMode.tabs.both[0].key, "K1");
  assert.equal(keyMode.tabs.both[0].leftRow, 1);
  assert.equal(keyMode.tabs.both[0].rightRow, 1);
  const diffRow = keyMode.tabs.diff.find((row) => row.key === "K2")!;
  assert.equal(diffRow.leftRow, 3);
  assert.equal(diffRow.rightRow, 3);
  const addedRow = keyMode.tabs.onlyB.find((row) => row.key === "K3")!;
  assert.equal(addedRow.rightRow, 5);
});

test("ooxml loss scanner detects charts and macros in an xlsx buffer", async () => {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet("Data").addRows([["키", "값"], ["a", 1]]);
  const base = await workbookBuffer(workbook);
  const archive = await JSZip.loadAsync(base);
  archive.file("xl/charts/chart1.xml", "<c:chartSpace xmlns:c=\"http://schemas.openxmlformats.org/drawingml/2006/chart\"/>");
  archive.file("xl/vbaProject.bin", new Uint8Array([1, 2, 3, 4]));
  const contentTypes = archive.file("[Content_Types].xml");
  if (contentTypes) {
    const text = await contentTypes.async("string");
    archive.file("[Content_Types].xml", text.replace(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
      "application/vnd.ms-excel.sheet.macroEnabled.main+xml",
    ));
  }
  const bytes = await archive.generateAsync({ type: "uint8array" });
  const scan = await scanOoxmlLoss(bytes);
  assert.equal(scan.hasPotentialLoss, true);
  assert.equal(scan.isMacroEnabled, true);
  assert.ok(scan.categories.includes("charts"));
  assert.ok(scan.categories.includes("macros"));
});

test("four-sheet paste export protects leading zeros and formula-like text", async () => {
  const result = comparePastedTables(
    [["00123"], ["=SUM(A1:A2)"], ["사과"]],
    [["00123"], ["사과"]],
  );
  const sheets = buildPasteCompareSheets(result, "ko");
  assert.deepEqual(sheets.map((sheet) => sheet.name), ["양쪽_모두", "A에만_있음", "B에만_있음", "값_차이"]);
  const buffer = await writeStyledXlsxBuffer(sheets);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(buffer));
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ["양쪽_모두", "A에만_있음", "B에만_있음", "값_차이"]);
  const both = workbook.getWorksheet("양쪽_모두")!;
  assert.equal(both.getCell("A2").value, "00123");
  assert.equal(both.getCell("A2").numFmt, "@");
  const onlyA = workbook.getWorksheet("A에만_있음")!;
  const formulaLike = Array.from({ length: onlyA.rowCount }, (_, row) => onlyA.getCell(`A${row + 1}`))
    .find((cell) => cell.value === "=SUM(A1:A2)");
  assert.ok(formulaLike, "formula-like text must stay a string");
  assert.equal(formulaLike.numFmt, "@");
});

function noteText(note: unknown): string {
  if (typeof note === "string") return note;
  if (note && typeof note === "object" && "texts" in note) {
    const texts = (note as { texts?: Array<{ text?: string }> }).texts ?? [];
    return texts.map((item) => item.text ?? "").join("");
  }
  return "";
}

async function workbookBuffer(workbook: ExcelJS.Workbook): Promise<ArrayBuffer> {
  const output = await workbook.xlsx.writeBuffer() as unknown;
  if (output instanceof ArrayBuffer) return output;
  if (ArrayBuffer.isView(output)) {
    const bytes = new Uint8Array(output.buffer, output.byteOffset, output.byteLength);
    return bytes.slice().buffer;
  }
  const bytes = output as ArrayLike<number>;
  return new Uint8Array(bytes).buffer;
}
