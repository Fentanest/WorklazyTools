import assert from "node:assert/strict";
import test from "node:test";

import ExcelJS from "exceljs";

import {
  buildUnionSchema,
  mergeVerticalHeaderSheets,
  normalizeHeaderName,
  selectUnionColumns,
  suggestHeaderRow,
} from "../../src/features/excel-merger/smartVerticalMerge.ts";
import { buildSummaryWorksheet } from "../../src/features/excel-merger/summarySheetBuilder.ts";
import { VBA_SNIPPET } from "../../src/features/excel-merger/vbaSnippet.ts";

function makeWorkbook(sheetName: string, rows: Array<Array<string | number>>) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(sheetName);
  rows.forEach((row) => sheet.addRow(row));
  return { workbook, sheet };
}

test("header normalization applies NFKC, removes whitespace, lowercases Latin, and never merges synonyms", () => {
  assert.equal(normalizeHeaderName("  ＡＢＣ\n１２３ "), "abc123");
  assert.equal(normalizeHeaderName("금액\r\n 합계"), "금액합계");
  assert.notEqual(normalizeHeaderName("금액"), normalizeHeaderName("공급가액"));
  assert.notEqual(normalizeHeaderName("전화"), normalizeHeaderName("연락처"));

  const schema = buildUnionSchema([
    { fileName: "a.xlsx", sheetName: "Sheet1", headers: ["금액"] },
    { fileName: "b.xlsx", sheetName: "Sheet1", headers: ["공급가액"] },
  ]);
  assert.deepEqual(schema.columns.map((column) => column.name), ["금액", "공급가액"]);
});

test("duplicate headers are numbered, union schema keeps first-file order, reports differences, and filters columns", () => {
  const schema = buildUnionSchema([
    { fileName: "a.xlsx", sheetName: "Sheet1", headers: ["코드", "금액", "금액", "비고"] },
    { fileName: "b.xlsx", sheetName: "Sheet1", headers: ["코드", "금액", "비고", "메모"] },
  ]);
  assert.deepEqual(schema.columns.map((column) => column.name), ["코드", "금액", "금액 (2)", "비고", "메모"]);
  assert.deepEqual(schema.columns.map((column) => column.key), ["코드#1", "금액#1", "금액#2", "비고#1", "메모#1"]);
  assert.deepEqual(schema.reports[0].missing, ["메모"]);
  assert.deepEqual(schema.reports[0].extra, []);
  assert.deepEqual(schema.reports[1].missing, ["금액 (2)"]);
  assert.deepEqual(schema.reports[1].extra, ["메모"]);
  assert.equal(selectUnionColumns(schema.columns, undefined).length, 5);
  assert.deepEqual(selectUnionColumns(schema.columns, ["코드#1", "비고#1"]).map((column) => column.name), ["코드", "비고"]);
});

test("header suggestion picks the row with the highest text ratio within the first ten rows", () => {
  assert.equal(suggestHeaderRow([["2026", "100"], ["이름", "금액"], ["A", "100"]]), 2);
  assert.equal(suggestHeaderRow([]), 1);
  assert.equal(suggestHeaderRow([["이름", "금액"], ["A", "100"]]), 1);
});

test("source file and sheet columns stay off by default and record each source row when enabled", () => {
  const first = makeWorkbook("First", [["이름", "금액"], ["가", 100], ["나", 200]]);
  const second = makeWorkbook("Second", [["이름", "금액"], ["다", 300]]);
  const sheets = [
    { fileIndex: 0, fileName: "first.xlsx", sheetName: "First", worksheet: first.sheet, headerRow: 1, retention: { formulas: true, formatting: true } },
    { fileIndex: 1, fileName: "second.xlsx", sheetName: "Second", worksheet: second.sheet, headerRow: 1, retention: { formulas: true, formatting: true } },
  ];
  const baseOptions = {
    trimEmptyEdges: true,
    selectedColumns: undefined,
    sourceFileHeader: "출처_파일명",
    sourceSheetHeader: "출처_시트명",
    dataSheetName: "병합 결과",
    warnings: new Set<string>(),
    localize: (ko: string) => ko,
  };

  const offWorkbook = new ExcelJS.Workbook();
  const off = mergeVerticalHeaderSheets(offWorkbook, sheets, { ...baseOptions, includeSourceFile: false, includeSourceSheet: false });
  assert.deepEqual(off.headers, ["이름", "금액"]);
  assert.equal(off.worksheet.getCell(1, 1).text, "이름");
  assert.equal(off.dataRowCount, 3);

  const onWorkbook = new ExcelJS.Workbook();
  const on = mergeVerticalHeaderSheets(onWorkbook, sheets, { ...baseOptions, includeSourceFile: true, includeSourceSheet: true });
  assert.deepEqual(on.headers, ["출처_파일명", "출처_시트명", "이름", "금액"]);
  assert.equal(on.worksheet.getCell(2, 1).text, "first.xlsx");
  assert.equal(on.worksheet.getCell(2, 2).text, "First");
  assert.equal(on.worksheet.getCell(2, 3).text, "가");
  assert.equal(on.worksheet.getCell(4, 1).text, "second.xlsx");
  assert.equal(on.worksheet.getCell(4, 2).text, "Second");
  assert.equal(on.worksheet.getCell(4, 3).text, "다");

  const filteredWorkbook = new ExcelJS.Workbook();
  const filtered = mergeVerticalHeaderSheets(filteredWorkbook, sheets, {
    ...baseOptions,
    includeSourceFile: false,
    includeSourceSheet: false,
    selectedColumns: ["이름#1"],
  });
  assert.deepEqual(filtered.headers, ["이름"]);
});

test("summary sheet is first, writes SUMIFS formulas without a leading equals, and excludes text-stored numbers", async () => {
  const { workbook, sheet } = makeWorkbook("O'Brien 병합", [
    ["구분", "금액"],
    ["A", 100],
    ["A", "200"],
    ["B", 50],
  ]);
  const built = buildSummaryWorksheet(workbook, sheet, {
    enabled: true,
    groupColumns: ["구분"],
    valueColumns: ["금액"],
    metrics: { sum: true, average: false, count: true },
    useFormulas: true,
    dataSheetName: sheet.name,
    summarySheetName: "요약",
    localize: (ko: string) => ko,
  });

  assert.equal(built.textNumericExcludedCount, 1);
  assert.equal(workbook.worksheets[0].name, "요약");
  const orderNos = workbook.worksheets.map((sheet) => (sheet as unknown as { orderNo: number }).orderNo);
  assert.equal(orderNos[0], 0);
  assert.equal(new Set(orderNos).size, orderNos.length);
  assert.equal(built.worksheet.getCell(1, 1).text, "구분");
  assert.equal(built.worksheet.getCell(1, 2).text, "금액 합계");
  assert.equal(built.worksheet.getCell(1, 3).text, "금액 건수");
  const sumCell = built.worksheet.getCell(2, 2).value as ExcelJS.CellFormulaValue;
  assert.equal(sumCell.formula, "SUMIFS('O''Brien 병합'!$B$2:$B$4,'O''Brien 병합'!$A$2:$A$4,$A2)");
  assert.match(sumCell.formula, /^SUMIFS\(/);
  assert.ok(!sumCell.formula.startsWith("="));
  assert.match(sumCell.formula, /\$[A-Z]+\$2:\$[A-Z]+\$4/);
  assert.equal(sumCell.result, 100);
  const countCell = built.worksheet.getCell(2, 3).value as ExcelJS.CellFormulaValue;
  assert.match(countCell.formula, /^COUNTIFS\(/);
  assert.equal(countCell.result, 2);
  const notice = built.worksheet.getCell(5, 1).text;
  assert.equal(notice, "문자 형식으로 저장된 숫자 1칸은 Excel SUMIFS 규칙과 동일하게 합계에서 제외되었습니다");

  const buffer = await workbook.xlsx.writeBuffer();
  const reloaded = new ExcelJS.Workbook();
  await reloaded.xlsx.load(Buffer.from(buffer));
  assert.equal(reloaded.worksheets[0].name, "요약");
  assert.equal(reloaded.worksheets[1].name, "O'Brien 병합");
});

test("summary sheet writes plain numbers when formula mode is disabled", () => {
  const { workbook, sheet } = makeWorkbook("병합 결과", [
    ["구분", "금액"],
    ["A", 100],
    ["A", 150],
  ]);
  const built = buildSummaryWorksheet(workbook, sheet, {
    enabled: true,
    groupColumns: ["구분"],
    valueColumns: ["금액"],
    metrics: { sum: true, average: true, count: false },
    useFormulas: false,
    dataSheetName: sheet.name,
    summarySheetName: "요약",
    localize: (ko: string) => ko,
  });
  assert.equal(built.worksheet.getCell(2, 2).value, 250);
  assert.equal(built.worksheet.getCell(2, 3).value, 125);
  assert.equal(built.worksheet.getCell(2, 2).formula, undefined);
  assert.equal(built.textNumericExcludedCount, 0);
});

test("static VBA snippet exposes the editable constants for header rows and source columns", () => {
  assert.ok(VBA_SNIPPET.includes("Const HEADER_ROWS As Long = 1"));
  assert.ok(VBA_SNIPPET.includes("Const ADD_SOURCE_COLUMN As Boolean = False"));
  assert.ok(VBA_SNIPPET.includes("extraColumns = IIf(ADD_SOURCE_COLUMN, 2, 0)"));
});
