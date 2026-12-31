import assert from "node:assert/strict";
import test from "node:test";

import ExcelJS from "exceljs";
import JSZip from "jszip";

import {
  buildUnionSchema,
  cellValueToText,
  extractHeaderLabels,
  mergeVerticalHeaderSheets,
  normalizeHeaderName,
  selectUnionColumns,
  sheetPreviewRows,
  suggestHeaderRow,
} from "../../src/features/excel-merger/smartVerticalMerge.ts";
import {
  buildSummaryWorksheet,
  hasValidSummarySelection,
  isIdentifierSummaryHeader,
  pickDefaultSummaryValueColumn,
} from "../../src/features/excel-merger/summarySheetBuilder.ts";
import { VBA_SNIPPET } from "../../src/features/excel-merger/vbaSnippet.ts";

function makeWorkbook(sheetName: string, rows: Array<Array<string | number>>) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(sheetName);
  rows.forEach((row) => sheet.addRow(row));
  return { workbook, sheet };
}

interface ParsedOoxmlFormulaCell {
  cellType: string | undefined;
  formulaOpenTag: string | undefined;
  formula: string | undefined;
  value: string | undefined;
}

async function readWorksheetFormulaCellsFromBuffer(
  rawBuffer: ExcelJS.Buffer,
  sheetName: string,
): Promise<Map<string, ParsedOoxmlFormulaCell>> {
  const zip = await JSZip.loadAsync(Buffer.from(rawBuffer));
  const workbookXml = await zip.file("xl/workbook.xml")!.async("string");
  const relsXml = await zip.file("xl/_rels/workbook.xml.rels")!.async("string");
  const sheetMatch = [...workbookXml.matchAll(/<sheet\s+[^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)]
    .find((match) => match[1] === sheetName);
  assert.ok(sheetMatch, `Expected worksheet ${sheetName} in workbook.xml`);
  const relMatch = [...relsXml.matchAll(/<Relationship\s+[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)]
    .find((match) => match[1] === sheetMatch[2]);
  assert.ok(relMatch, `Expected relationship ${sheetMatch[2]} in workbook.xml.rels`);
  const target = relMatch[2].replace(/^\/+/, "");
  const sheetPath = target.startsWith("xl/") ? target : `xl/${target}`;
  const sheetXml = await zip.file(sheetPath)!.async("string");
  const cells = new Map<string, ParsedOoxmlFormulaCell>();
  for (const match of sheetXml.matchAll(/<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const address = match[1];
    const cellAttrs = match[2] ?? "";
    const body = match[3] ?? "";
    const typeMatch = cellAttrs.match(/\bt="([^"]+)"/);
    const formulaMatch = body.match(/(<f(?:\s[^>]*)?>)([\s\S]*?)<\/f>/);
    const valueMatch = body.match(/<v>([\s\S]*?)<\/v>/);
    cells.set(address, {
      cellType: typeMatch?.[1],
      formulaOpenTag: formulaMatch?.[1],
      formula: formulaMatch?.[2],
      value: valueMatch?.[1],
    });
  }
  return cells;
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

function smartOptions(overrides: Partial<Parameters<typeof mergeVerticalHeaderSheets>[2]> = {}) {
  return {
    trimEmptyEdges: true,
    includeSourceFile: false,
    includeSourceSheet: false,
    selectedColumns: undefined,
    sourceFileHeader: "출처_파일명",
    sourceSheetHeader: "출처_시트명",
    dataSheetName: "병합 결과",
    warnings: new Set<string>(),
    localize: (ko: string) => ko,
    ...overrides,
  };
}

test("smart vertical merge skips merged slave values and transfers data-area merges", () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Merged");
  sheet.addRow(["품목", "금액", "메모1", "메모2"]);
  sheet.addRow(["사과", 100, "가로", null]);
  sheet.addRow(["배", null, null, null]);
  sheet.addRow(["포도", 70, null, null]);
  sheet.mergeCells("B2:B3");
  sheet.mergeCells("C2:D2");
  const warnings = new Set<string>();
  const output = mergeVerticalHeaderSheets(new ExcelJS.Workbook(), [{
    fileIndex: 0,
    fileName: "a.xlsx",
    sheetName: "Merged",
    worksheet: sheet,
    headerRow: 1,
    retention: { formulas: true, formatting: true },
  }], smartOptions({ includeSourceFile: true, warnings }));

  assert.deepEqual(output.headers, ["출처_파일명", "품목", "금액", "메모1", "메모2"]);
  assert.equal(output.worksheet.getCell(2, 3).value, 100);
  assert.equal(output.worksheet.getCell(4, 3).value, 70);
  assert.equal(output.worksheet.getCell(3, 3).type, ExcelJS.ValueType.Merge);
  const total = [2, 3, 4].reduce((sum, row) => {
    const cell = output.worksheet.getCell(row, 3);
    if (cell.type === ExcelJS.ValueType.Merge) return sum;
    return sum + (Number(cell.value) || 0);
  }, 0);
  assert.equal(total, 170);
  assert.ok(output.worksheet.model.merges.includes("C2:C3"));
  assert.ok(output.worksheet.model.merges.includes("D2:E2"));

  const plainWorkbook = new ExcelJS.Workbook();
  const plainSheet = plainWorkbook.addWorksheet("Merged");
  plainSheet.addRow(["품목", "금액"]);
  plainSheet.addRow(["사과", 100]);
  plainSheet.addRow(["배", null]);
  plainSheet.mergeCells("B2:B3");
  const plain = mergeVerticalHeaderSheets(new ExcelJS.Workbook(), [{
    fileIndex: 0,
    fileName: "b.xlsx",
    sheetName: "Merged",
    worksheet: plainSheet,
    headerRow: 1,
    retention: { formulas: true, formatting: false },
  }], smartOptions());
  assert.equal(plain.worksheet.getCell(3, 2).value, null);
  assert.equal(plain.worksheet.model.merges.length, 0);
});

test("smart vertical merge translates formulas using the source-to-output column map", () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Data");
  sheet.addRow(["품목", "단가", "수량", "금액"]);
  sheet.addRow(["사과", 100, 2, { formula: "B2*C2", result: 200 }]);
  const output = mergeVerticalHeaderSheets(new ExcelJS.Workbook(), [{
    fileIndex: 0,
    fileName: "a.xlsx",
    sheetName: "Data",
    worksheet: sheet,
    headerRow: 1,
    retention: { formulas: true, formatting: true },
  }], smartOptions({ includeSourceFile: true }));
  assert.deepEqual(output.headers, ["출처_파일명", "품목", "단가", "수량", "금액"]);
  const cell = output.worksheet.getCell(2, 5).value as ExcelJS.CellFormulaValue;
  assert.equal(cell.formula, "C2*D2");
  assert.equal(cell.result, 200);
  assert.equal(output.flattenedFormulaCount, 0);
});

test("smart vertical merge translates lowercase cell references", () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Data");
  sheet.addRow(["품목", "단가", "수량", "금액"]);
  sheet.addRow(["사과", 100, 2, { formula: "b2*c2", result: 200 }]);
  const output = mergeVerticalHeaderSheets(new ExcelJS.Workbook(), [{
    fileIndex: 0,
    fileName: "a.xlsx",
    sheetName: "Data",
    worksheet: sheet,
    headerRow: 1,
    retention: { formulas: true, formatting: true },
  }], smartOptions({ includeSourceFile: true }));
  const cell = output.worksheet.getCell(2, 5).value as ExcelJS.CellFormulaValue;
  assert.equal(cell.formula, "C2*D2");
  assert.equal(cell.result, 200);
});

test("smart vertical merge maps reordered file columns, keeps string literals, and warns for excluded sheets", () => {
  const first = makeWorkbook("First", [
    ["품목", "단가", "수량", "금액"],
    ["사과", 100, 2, { formula: 'IF(A2="B2",B2*C2,Other!B2)', result: 200 }],
  ]);
  const second = makeWorkbook("Second", [
    ["수량", "품목", "단가", "금액"],
    [2, "배", 50, { formula: 'IF(A2="B2",C2*A2,Other!B2)', result: 100 }],
  ]);
  const warnings = new Set<string>();
  const output = mergeVerticalHeaderSheets(new ExcelJS.Workbook(), [
    { fileIndex: 0, fileName: "first.xlsx", sheetName: "First", worksheet: first.sheet, headerRow: 1, retention: { formulas: true, formatting: true } },
    { fileIndex: 1, fileName: "second.xlsx", sheetName: "Second", worksheet: second.sheet, headerRow: 1, retention: { formulas: true, formatting: true } },
  ], smartOptions({ warnings }));

  const firstFormula = output.worksheet.getCell(2, 4).value as ExcelJS.CellFormulaValue;
  assert.equal(firstFormula.formula, 'IF(A2="B2",B2*C2,Other!B2)');
  const secondFormula = output.worksheet.getCell(3, 4).value as ExcelJS.CellFormulaValue;
  assert.equal(secondFormula.formula, 'IF(C3="B2",B3*C3,Other!B2)');
  assert.equal(secondFormula.result, 100);
  assert.ok(Array.from(warnings).some((warning) => warning.includes("Other")));
});

test("smart vertical merge flattens formulas when referenced columns are excluded or ranges become non-contiguous", () => {
  const excludedSheet = makeWorkbook("Data", [
    ["품목", "단가", "수량", "금액"],
    ["사과", 100, 2, { formula: "B2*C2", result: 200 }],
  ]);
  const excludedWarnings = new Set<string>();
  const excluded = mergeVerticalHeaderSheets(new ExcelJS.Workbook(), [{
    fileIndex: 0,
    fileName: "a.xlsx",
    sheetName: "Data",
    worksheet: excludedSheet.sheet,
    headerRow: 1,
    retention: { formulas: true, formatting: true },
  }], smartOptions({ selectedColumns: ["품목#1", "금액#1"], warnings: excludedWarnings }));
  assert.equal(excluded.flattenedFormulaCount, 1);
  assert.equal(excluded.worksheet.getCell(2, 2).value, 200);
  assert.notEqual(excluded.worksheet.getCell(2, 2).type, ExcelJS.ValueType.Formula);
  assert.ok(Array.from(excludedWarnings).some((warning) => warning.includes("수식 1칸")));

  const first = makeWorkbook("First", [
    ["품목", "단가", "수량", "합계"],
    ["사과", 100, 2, { formula: "SUM(B2:C2)", result: 200 }],
  ]);
  const second = makeWorkbook("Second", [
    ["품목", "수량", "단가", "합계"],
    ["배", 3, 50, { formula: "SUM(B2:C2)", result: 150 }],
  ]);
  const reorderedWarnings = new Set<string>();
  const reordered = mergeVerticalHeaderSheets(new ExcelJS.Workbook(), [
    { fileIndex: 0, fileName: "first.xlsx", sheetName: "First", worksheet: first.sheet, headerRow: 1, retention: { formulas: true, formatting: true } },
    { fileIndex: 1, fileName: "second.xlsx", sheetName: "Second", worksheet: second.sheet, headerRow: 1, retention: { formulas: true, formatting: true } },
  ], smartOptions({ warnings: reorderedWarnings }));
  const kept = reordered.worksheet.getCell(2, 4).value as ExcelJS.CellFormulaValue;
  assert.equal(kept.formula, "SUM(B2:C2)");
  assert.equal(kept.result, 200);
  assert.equal(reordered.worksheet.getCell(3, 4).value, 150);
  assert.notEqual(reordered.worksheet.getCell(3, 4).type, ExcelJS.ValueType.Formula);
  assert.equal(reordered.flattenedFormulaCount, 1);
  assert.ok(Array.from(reorderedWarnings).some((warning) => warning.includes("수식 1칸")));
});

test("summary groups merged group-column slaves as blank and reports the merged-cell notice", () => {
  const { workbook, sheet } = makeWorkbook("데이터", [
    ["구분", "금액"],
    ["영업", 100],
    [null, 50],
    [null, 30],
  ]);
  sheet.mergeCells("A2:A4");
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
  assert.equal(built.mergedGroupCellDetected, true);
  assert.equal(built.worksheet.getCell(2, 1).text, "영업");
  assert.equal(built.worksheet.getCell(3, 1).text, "(빈칸)");
  const salesSum = built.worksheet.getCell(2, 2).value as ExcelJS.CellFormulaValue;
  assert.equal(salesSum.result, 100);
  assert.match(salesSum.formula, /SUMIFS\(/);
  const blankSum = built.worksheet.getCell(3, 2).value as ExcelJS.CellFormulaValue;
  assert.equal(blankSum.result, 80);
  assert.ok(blankSum.formula.includes(',""'));
  const salesCount = built.worksheet.getCell(2, 3).value as ExcelJS.CellFormulaValue;
  assert.equal(salesCount.result, 1);
  const blankCount = built.worksheet.getCell(3, 3).value as ExcelJS.CellFormulaValue;
  assert.equal(blankCount.result, 2);
  assert.equal(built.worksheet.getCell(5, 1).text, "기준 열의 병합된 셀은 Excel SUMIFS 규칙에 따라 첫 행에만 값이 있고 아래 병합 칸은 빈칸으로 집계됩니다");
});

test("summary treats only null and empty string as blank and groups strings case-insensitively", () => {
  const { workbook, sheet } = makeWorkbook("데이터", [
    ["구분", "금액"],
    [null, 10],
    ["", 20],
    [" ", 30],
    ["Sales", 100],
    ["sales", 50],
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
  assert.equal(built.worksheet.getCell(2, 1).text, "(빈칸)");
  const blankSum = built.worksheet.getCell(2, 2).value as ExcelJS.CellFormulaValue;
  assert.equal(blankSum.result, 30);
  assert.ok(blankSum.formula.includes(',""'));
  const blankCount = built.worksheet.getCell(2, 3).value as ExcelJS.CellFormulaValue;
  assert.equal(blankCount.result, 2);
  assert.equal(built.worksheet.getCell(3, 1).text, " ");
  const spaceSum = built.worksheet.getCell(3, 2).value as ExcelJS.CellFormulaValue;
  assert.equal(spaceSum.result, 30);
  const salesRow = built.worksheet.getCell(4, 1).text === "Sales" ? 4 : 5;
  assert.equal(built.worksheet.getCell(salesRow, 1).text, "Sales");
  const salesSum = built.worksheet.getCell(salesRow, 2).value as ExcelJS.CellFormulaValue;
  assert.equal(salesSum.result, 150);
  const salesCount = built.worksheet.getCell(salesRow, 3).value as ExcelJS.CellFormulaValue;
  assert.equal(salesCount.result, 2);
  assert.equal(built.worksheet.getCell(salesRow + 1, 1).value, null);

  const englishWorkbook = new ExcelJS.Workbook();
  const englishSheet = englishWorkbook.addWorksheet("Data");
  englishSheet.addRow(["Group", "Amount"]);
  englishSheet.addRow([null, 10]);
  const english = buildSummaryWorksheet(englishWorkbook, englishSheet, {
    enabled: true,
    groupColumns: ["Group"],
    valueColumns: ["Amount"],
    metrics: { sum: true, average: false, count: false },
    useFormulas: true,
    dataSheetName: englishSheet.name,
    summarySheetName: "Summary",
    localize: (_ko: string, en: string) => en,
  });
  assert.equal(english.worksheet.getCell(2, 1).text, "(Blank)");
});

test("summary escapes wildcard and operator-prefixed criteria literals", () => {
  const { workbook, sheet } = makeWorkbook("데이터", [
    ["구분", "금액"],
    ["A*", 100],
    ["AB", 30],
    ["A?B", 11],
    ["A~B", 13],
    ["=10", 12],
    [">5", 14],
  ]);
  const built = buildSummaryWorksheet(workbook, sheet, {
    enabled: true,
    groupColumns: ["구분"],
    valueColumns: ["금액"],
    metrics: { sum: true, average: false, count: false },
    useFormulas: true,
    dataSheetName: sheet.name,
    summarySheetName: "요약",
    localize: (ko: string) => ko,
  });
  const expected: Array<[string, string | undefined, number]> = [
    ["A*", '"A~*"', 100],
    ["AB", "$A3", 30],
    ["A?B", '"A~?B"', 11],
    ["A~B", '"A~~B"', 13],
    ["=10", '"==10"', 12],
    [">5", '"=>5"', 14],
  ];
  expected.forEach(([, criteria, result], index) => {
    const cell = built.worksheet.getCell(index + 2, 2).value as ExcelJS.CellFormulaValue;
    assert.equal(cell.result, result);
    if (criteria) assert.ok(cell.formula.includes(criteria), `${cell.formula} should include ${criteria}`);
  });
});

test("summary uses SUMPRODUCT type checks for numeric-like strings and numbers", () => {
  const { workbook, sheet } = makeWorkbook("데이터", [
    ["코드", "금액"],
    ["001", 100],
    ["1", 50],
    [1, 7],
  ]);
  const built = buildSummaryWorksheet(workbook, sheet, {
    enabled: true,
    groupColumns: ["코드"],
    valueColumns: ["금액"],
    metrics: { sum: true, average: false, count: true },
    useFormulas: true,
    dataSheetName: sheet.name,
    summarySheetName: "요약",
    localize: (ko: string) => ko,
  });
  assert.equal(built.worksheet.getCell(2, 1).value, "001");
  assert.equal(built.worksheet.getCell(2, 1).numFmt, "@");
  assert.equal(built.worksheet.getCell(3, 1).numFmt, "@");
  const stringSum = built.worksheet.getCell(2, 2).value as ExcelJS.CellFormulaValue;
  assert.equal(stringSum.result, 100);
  assert.match(stringSum.formula, /^SUMPRODUCT\(/);
  assert.ok(stringSum.formula.includes("--ISTEXT("));
  const oneTextSum = built.worksheet.getCell(3, 2).value as ExcelJS.CellFormulaValue;
  assert.equal(oneTextSum.result, 50);
  assert.ok(oneTextSum.formula.includes("--ISTEXT("));
  const numberSum = built.worksheet.getCell(4, 2).value as ExcelJS.CellFormulaValue;
  assert.equal(numberSum.result, 7);
  assert.match(numberSum.formula, /^SUMPRODUCT\(/);
  assert.ok(numberSum.formula.includes("--ISNUMBER("));
  assert.ok(!numberSum.formula.includes("--ISTEXT("));
  const numberCount = built.worksheet.getCell(4, 3).value as ExcelJS.CellFormulaValue;
  assert.equal(numberCount.result, 1);
  assert.match(numberCount.formula, /^SUMPRODUCT\(/);
});

test("summary excludes comma-formatted numeric text but not hex-like strings", () => {
  const { workbook, sheet } = makeWorkbook("데이터", [
    ["구분", "금액"],
    ["A", "1,200"],
    ["A", "0x10"],
    ["A", 100],
  ]);
  const built = buildSummaryWorksheet(workbook, sheet, {
    enabled: true,
    groupColumns: ["구분"],
    valueColumns: ["금액"],
    metrics: { sum: true, average: false, count: false },
    useFormulas: true,
    dataSheetName: sheet.name,
    summarySheetName: "요약",
    localize: (ko: string) => ko,
  });
  assert.equal(built.textNumericExcludedCount, 1);
  const sumCell = built.worksheet.getCell(2, 2).value as ExcelJS.CellFormulaValue;
  assert.equal(sumCell.result, 100);
  assert.match(sumCell.formula, /^SUMIFS\(/);
});

test("summary average returns zero when a group has no numeric cells", () => {
  const { workbook, sheet } = makeWorkbook("데이터", [
    ["구분", "금액"],
    ["A", "abc"],
    ["A", "200"],
    ["B", 10],
  ]);
  const built = buildSummaryWorksheet(workbook, sheet, {
    enabled: true,
    groupColumns: ["구분"],
    valueColumns: ["금액"],
    metrics: { sum: false, average: true, count: false },
    useFormulas: true,
    dataSheetName: sheet.name,
    summarySheetName: "요약",
    localize: (ko: string) => ko,
  });
  const zeroCell = built.worksheet.getCell(2, 2);
  const zeroAverage = zeroCell.value as ExcelJS.CellFormulaValue;
  assert.equal(zeroCell.result, 0);
  assert.equal(
    zeroAverage.formula,
    "IF(COUNTIFS('데이터'!$A$2:$A$4,$A2,'데이터'!$B$2:$B$4,\">-1E308\")=0,SUMIFS('데이터'!$B$2:$B$4,'데이터'!$A$2:$A$4,$A2),AVERAGEIFS('데이터'!$B$2:$B$4,'데이터'!$A$2:$A$4,$A2))",
  );
  assert.ok(!zeroAverage.formula.includes("IFERROR"));
  const numericAverage = built.worksheet.getCell(3, 2).value as ExcelJS.CellFormulaValue;
  assert.equal(numericAverage.result, 10);
  assert.equal(built.textNumericExcludedCount, 1);
});

test("header suggestion ignores merged title rows and prefers distinct multi-column header rows", () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Sheet");
  sheet.getCell("A1").value = "2026년 매출 현황";
  sheet.mergeCells("A1:C1");
  sheet.getCell("A2").value = "품목";
  sheet.getCell("B2").value = "단가";
  sheet.getCell("C2").value = "수량";
  sheet.getCell("A3").value = "사과";
  sheet.getCell("B3").value = "100";
  sheet.getCell("C3").value = "2";
  const preview = sheetPreviewRows(sheet, 10);
  assert.deepEqual(preview[0], ["2026년 매출 현황", "", ""]);
  assert.deepEqual(preview[1], ["품목", "단가", "수량"]);
  assert.deepEqual(extractHeaderLabels(sheet, 1, 3), ["2026년 매출 현황", "", ""]);
  assert.equal(suggestHeaderRow(preview), 2);
  assert.equal(suggestHeaderRow([
    ["2026년 매출 현황", "2026년 매출 현황", "2026년 매출 현황"],
    ["품목", "단가", "수량"],
  ]), 2);
});

test("summary criteria cell references point to summary columns even when group column is shifted in data sheet", () => {
  const { workbook, sheet } = makeWorkbook("병합 결과", [
    ["출처_파일명", "구분", "금액"],
    ["a.xlsx", "영업", 100],
    ["b.xlsx", "영업", 30],
    ["a.xlsx", "001", 50],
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
  const salesSum = built.worksheet.getCell("B2").value as ExcelJS.CellFormulaValue;
  assert.equal(salesSum.formula, "SUMIFS('병합 결과'!$C$2:$C$4,'병합 결과'!$B$2:$B$4,$A2)");
  assert.equal(salesSum.result, 130);
  const codeSum = built.worksheet.getCell("B3").value as ExcelJS.CellFormulaValue;
  assert.ok(codeSum.formula.includes("=$A3"), `expected summary col $A3 in ${codeSum.formula}`);
  assert.equal(codeSum.result, 50);
});

test("summary selection guard rejects empty group, value, or metric choices", () => {
  assert.equal(hasValidSummarySelection({ groupColumns: [], valueColumns: ["금액"], metrics: { sum: true, average: false, count: false } }), false);
  assert.equal(hasValidSummarySelection({ groupColumns: ["구분"], valueColumns: [], metrics: { sum: true, average: false, count: false } }), false);
  assert.equal(hasValidSummarySelection({ groupColumns: ["구분"], valueColumns: ["금액"], metrics: { sum: false, average: false, count: false } }), false);
  assert.equal(hasValidSummarySelection({ groupColumns: ["구분"], valueColumns: ["금액"], metrics: { sum: true, average: false, count: false } }), true);
});

test("result-less formula cells resolve to empty string in preview text and group with blanks in summary", () => {
  assert.equal(cellValueToText({ formula: 'IF(1=1,"","x")' } as ExcelJS.CellValue), "");
  assert.equal(cellValueToText({ sharedFormula: "A2" } as ExcelJS.CellValue), "");

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("데이터");
  sheet.addRow(["구분", "금액"]);
  sheet.addRow([{ formula: 'IF(1=1,"","x")' } as ExcelJS.CellValue, 40]);
  sheet.addRow([null, 60]);
  sheet.addRow(["영업", 100]);
  sheet.addRow(["영업", { formula: "100-100", result: 0 } as ExcelJS.CellValue]);

  const built = buildSummaryWorksheet(workbook, sheet, {
    enabled: true,
    groupColumns: ["구분"],
    valueColumns: ["금액"],
    metrics: { sum: true, average: true, count: true },
    useFormulas: true,
    dataSheetName: sheet.name,
    summarySheetName: "요약",
    localize: (ko: string) => ko,
  });

  assert.equal(built.worksheet.getCell(2, 1).text, "(빈칸)");
  assert.equal(built.worksheet.getCell(3, 1).text, "영업");
  assert.equal(built.worksheet.getCell(4, 1).value, null);
  const blankSum = built.worksheet.getCell(2, 2).value as ExcelJS.CellFormulaValue;
  const blankAvg = built.worksheet.getCell(2, 3).value as ExcelJS.CellFormulaValue;
  const blankCount = built.worksheet.getCell(2, 4).value as ExcelJS.CellFormulaValue;
  assert.equal(blankSum.result, 100);
  assert.ok(blankSum.formula.includes(',""'));
  assert.equal(blankAvg.result, 50);
  assert.ok(blankAvg.formula.includes(',""'));
  assert.equal(blankCount.result, 2);
  assert.ok(blankCount.formula.includes(',""'));
  assert.equal(built.worksheet.getCell(3, 3).result, 50);

  const enWorkbook = new ExcelJS.Workbook();
  const enSheet = enWorkbook.addWorksheet("Data");
  enSheet.addRow(["Group", "Amount"]);
  enSheet.addRow([{ formula: 'IF(1=1,"","x")' } as ExcelJS.CellValue, 25]);
  const enBuilt = buildSummaryWorksheet(enWorkbook, enSheet, {
    enabled: true,
    groupColumns: ["Group"],
    valueColumns: ["Amount"],
    metrics: { sum: true, average: false, count: true },
    useFormulas: true,
    dataSheetName: enSheet.name,
    summarySheetName: "Summary",
    localize: (_ko: string, en: string) => en,
  });
  assert.equal(enBuilt.worksheet.getCell(2, 1).text, "(Blank)");
});

test("group-column formula errors are excluded with a bottom notice and SUMPRODUCT comparisons guard against #N/A", () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("데이터");
  sheet.addRow(["코드", "금액"]);
  sheet.addRow(["001", 100]);
  sheet.addRow(["1", 50]);
  sheet.addRow([1, 7]);
  sheet.addRow([{ formula: "NA()", result: { error: "#N/A" } } as ExcelJS.CellValue, 999]);

  const built = buildSummaryWorksheet(workbook, sheet, {
    enabled: true,
    groupColumns: ["코드"],
    valueColumns: ["금액"],
    metrics: { sum: true, average: true, count: true },
    useFormulas: true,
    dataSheetName: sheet.name,
    summarySheetName: "요약",
    localize: (ko: string) => ko,
  });

  assert.equal(built.errorGroupRowExcludedCount, 1);
  assert.equal(built.worksheet.getCell(2, 1).value, "001");
  assert.equal(built.worksheet.getCell(3, 1).value, "1");
  assert.equal(built.worksheet.getCell(4, 1).value, 1);
  assert.equal(built.worksheet.getCell(5, 1).value, null);
  assert.equal(
    built.worksheet.getCell(6, 1).text,
    "기준 열에 수식 오류(#N/A 등)가 있는 1행은 요약 집계에서 제외되었습니다",
  );

  for (const row of [2, 3, 4]) {
    const sumCell = built.worksheet.getCell(row, 2).value as ExcelJS.CellFormulaValue;
    const countCell = built.worksheet.getCell(row, 4).value as ExcelJS.CellFormulaValue;
    assert.ok(sumCell.formula.includes(`IFERROR(--('데이터'!$A$2:$A$5=$A${row}),0)`));
    assert.ok(countCell.formula.includes(`IFERROR(--('데이터'!$A$2:$A$5=$A${row}),0)`));
  }
  assert.equal((built.worksheet.getCell(2, 2).value as ExcelJS.CellFormulaValue).result, 100);
  assert.equal((built.worksheet.getCell(3, 2).value as ExcelJS.CellFormulaValue).result, 50);
  assert.equal((built.worksheet.getCell(4, 2).value as ExcelJS.CellFormulaValue).result, 7);
});

test("value-column formula errors are preserved in sum and average while text-only groups return zero without IFERROR", () => {
  const buildFixtureSheet = (workbook: ExcelJS.Workbook) => {
    const sheet = workbook.addWorksheet("데이터");
    sheet.addRow(["구분", "금액"]);
    sheet.addRow(["혼합", 100]);
    sheet.addRow(["혼합", { formula: "1/0", result: { error: "#DIV/0!" } } as ExcelJS.CellValue]);
    sheet.addRow(["단독오류", { formula: "1/0", result: { error: "#DIV/0!" } } as ExcelJS.CellValue]);
    sheet.addRow(["텍스트만", "미정"]);
    return sheet;
  };

  const formulaWorkbook = new ExcelJS.Workbook();
  const formulaBuilt = buildSummaryWorksheet(formulaWorkbook, buildFixtureSheet(formulaWorkbook), {
    enabled: true,
    groupColumns: ["구분"],
    valueColumns: ["금액"],
    metrics: { sum: true, average: true, count: true },
    useFormulas: true,
    dataSheetName: "데이터",
    summarySheetName: "요약",
    localize: (ko: string) => ko,
  });

  const mixedSum = formulaBuilt.worksheet.getCell(2, 2).value as ExcelJS.CellFormulaValue;
  const mixedAvg = formulaBuilt.worksheet.getCell(2, 3).value as ExcelJS.CellFormulaValue;
  const mixedCount = formulaBuilt.worksheet.getCell(2, 4).value as ExcelJS.CellFormulaValue;
  assert.deepEqual(mixedSum.result, { error: "#DIV/0!" });
  assert.deepEqual(mixedAvg.result, { error: "#DIV/0!" });
  assert.equal(mixedCount.result, 2);
  assert.ok(!mixedAvg.formula.includes("IFERROR"));

  const soleSum = formulaBuilt.worksheet.getCell(3, 2).value as ExcelJS.CellFormulaValue;
  const soleAvg = formulaBuilt.worksheet.getCell(3, 3).value as ExcelJS.CellFormulaValue;
  const soleCount = formulaBuilt.worksheet.getCell(3, 4).value as ExcelJS.CellFormulaValue;
  assert.deepEqual(soleSum.result, { error: "#DIV/0!" });
  assert.deepEqual(soleAvg.result, { error: "#DIV/0!" });
  assert.equal(soleCount.result, 1);

  const textSumCell = formulaBuilt.worksheet.getCell(4, 2);
  const textAvgCell = formulaBuilt.worksheet.getCell(4, 3);
  const textCountCell = formulaBuilt.worksheet.getCell(4, 4);
  assert.equal(textSumCell.result, 0);
  assert.equal(textAvgCell.result, 0);
  assert.equal(textCountCell.result, 1);
  assert.ok(!textAvgCell.formula.includes("IFERROR"));

  const plainWorkbook = new ExcelJS.Workbook();
  const plainBuilt = buildSummaryWorksheet(plainWorkbook, buildFixtureSheet(plainWorkbook), {
    enabled: true,
    groupColumns: ["구분"],
    valueColumns: ["금액"],
    metrics: { sum: true, average: true, count: true },
    useFormulas: false,
    dataSheetName: "데이터",
    summarySheetName: "요약",
    localize: (ko: string) => ko,
  });
  assert.deepEqual(plainBuilt.worksheet.getCell(2, 2).value, { error: "#DIV/0!" });
  assert.deepEqual(plainBuilt.worksheet.getCell(2, 3).value, { error: "#DIV/0!" });
  assert.equal(plainBuilt.worksheet.getCell(2, 4).value, 2);
  assert.deepEqual(plainBuilt.worksheet.getCell(3, 2).value, { error: "#DIV/0!" });
  assert.deepEqual(plainBuilt.worksheet.getCell(3, 3).value, { error: "#DIV/0!" });
  assert.equal(plainBuilt.worksheet.getCell(4, 3).value, 0);

  const exactWorkbook = new ExcelJS.Workbook();
  const exactSheet = exactWorkbook.addWorksheet("데이터");
  exactSheet.addRow(["코드", "금액"]);
  exactSheet.addRow(["001", 120]);
  exactSheet.addRow(["1", 100]);
  exactSheet.addRow(["1", { formula: "1/0", result: { error: "#DIV/0!" } } as ExcelJS.CellValue]);
  exactSheet.addRow([1, "텍스트"]);
  const exactBuilt = buildSummaryWorksheet(exactWorkbook, exactSheet, {
    enabled: true,
    groupColumns: ["코드"],
    valueColumns: ["금액"],
    metrics: { sum: true, average: true, count: true },
    useFormulas: true,
    dataSheetName: "데이터",
    summarySheetName: "요약",
    localize: (ko: string) => ko,
  });

  const cleanExactSum = exactBuilt.worksheet.getCell(2, 2).value as ExcelJS.CellFormulaValue;
  const cleanExactAvg = exactBuilt.worksheet.getCell(2, 3).value as ExcelJS.CellFormulaValue;
  assert.equal(cleanExactSum.result, 120);
  assert.equal(cleanExactAvg.result, 120);
  assert.match(cleanExactSum.formula, /^SUMPRODUCT\(IF\(/);
  assert.ok(!cleanExactAvg.formula.startsWith("IFERROR("));

  const errExactSum = exactBuilt.worksheet.getCell(3, 2).value as ExcelJS.CellFormulaValue;
  const errExactAvg = exactBuilt.worksheet.getCell(3, 3).value as ExcelJS.CellFormulaValue;
  assert.deepEqual(errExactSum.result, { error: "#DIV/0!" });
  assert.deepEqual(errExactAvg.result, { error: "#DIV/0!" });
  assert.equal((exactBuilt.worksheet.getCell(3, 4).value as ExcelJS.CellFormulaValue).result, 2);

  const textExactAvgCell = exactBuilt.worksheet.getCell(4, 3);
  assert.equal(textExactAvgCell.result, 0);
  assert.match(textExactAvgCell.formula, /^IF\(SUMPRODUCT\(/);
});

test("smart vertical merge maps whole-column references and adds a whole-column recalculation warning", () => {
  const koSheet = makeWorkbook("Data", [
    ["품목", "단가", "수량", "비중", "범위합"],
    ["사과", 100, 2, { formula: "B2/SUM(B:B)", result: 1 }, { formula: "SUM($B:$C)", result: 102 }],
  ]);
  const koWarnings = new Set<string>();
  const koOutput = mergeVerticalHeaderSheets(new ExcelJS.Workbook(), [{
    fileIndex: 0,
    fileName: "a.xlsx",
    sheetName: "Data",
    worksheet: koSheet.sheet,
    headerRow: 1,
    retention: { formulas: true, formatting: true },
  }], smartOptions({ includeSourceFile: true, warnings: koWarnings }));

  assert.equal(koOutput.wholeColumnFormulaCount, 2);
  assert.equal((koOutput.worksheet.getCell(2, 5).value as ExcelJS.CellFormulaValue).formula, "C2/SUM(C:C)");
  assert.equal((koOutput.worksheet.getCell(2, 6).value as ExcelJS.CellFormulaValue).formula, "SUM($C:$D)");
  assert.ok(koWarnings.has("전체 열 참조(예: B:B)가 포함된 수식 2칸은 병합된 전체 데이터를 기준으로 재계산됩니다"));

  const enSheet = makeWorkbook("Data", [
    ["Item", "Price", "Share"],
    ["Apple", 100, { formula: "B2/SUM($B:$B)", result: 1 }],
  ]);
  const enWarnings = new Set<string>();
  const enOutput = mergeVerticalHeaderSheets(new ExcelJS.Workbook(), [{
    fileIndex: 0,
    fileName: "a.xlsx",
    sheetName: "Data",
    worksheet: enSheet.sheet,
    headerRow: 1,
    retention: { formulas: true, formatting: true },
  }], smartOptions({ warnings: enWarnings, localize: (_ko: string, en: string) => en }));
  assert.equal(enOutput.wholeColumnFormulaCount, 1);
  assert.ok(enWarnings.has("1 formula cell(s) with whole-column references (e.g., B:B) will recalculate across the entire merged dataset."));

  const excludedWarnings = new Set<string>();
  const excludedOutput = mergeVerticalHeaderSheets(new ExcelJS.Workbook(), [{
    fileIndex: 0,
    fileName: "a.xlsx",
    sheetName: "Data",
    worksheet: enSheet.sheet,
    headerRow: 1,
    retention: { formulas: true, formatting: true },
  }], smartOptions({ selectedColumns: ["item#1", "share#1"], warnings: excludedWarnings }));
  assert.equal(excludedOutput.wholeColumnFormulaCount, 0);
  assert.equal(excludedOutput.flattenedFormulaCount, 1);
});

test("summary sheet serializes needsExactType SUMPRODUCT cells as OOXML array formulas while keeping SUMIFS cells as standard formulas", async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("데이터");
  sheet.addRow(["코드", "금액"]);
  sheet.addRow([null, 40]);
  sheet.addRow(["", 60]);
  sheet.addRow(["일반", 30]);
  sheet.addRow(["일반", 70]);
  sheet.addRow(["오류일반", { formula: "1/0", result: { error: "#DIV/0!" } } as ExcelJS.CellValue]);
  sheet.addRow(["텍스트일반", "미정"]);
  sheet.addRow(["001", 120]);
  sheet.addRow(["001", 80]);
  sheet.addRow(["1", 100]);
  sheet.addRow(["1", { formula: "1/0", result: { error: "#DIV/0!" } } as ExcelJS.CellValue]);
  sheet.addRow([1, "텍스트"]);

  buildSummaryWorksheet(workbook, sheet, {
    enabled: true,
    groupColumns: ["코드"],
    valueColumns: ["금액"],
    metrics: { sum: true, average: true, count: true },
    useFormulas: true,
    dataSheetName: sheet.name,
    summarySheetName: "요약",
    localize: (ko: string) => ko,
  });

  const buffer = await workbook.xlsx.writeBuffer();
  const cells = await readWorksheetFormulaCellsFromBuffer(buffer, "요약");

  const expectedStandard: Record<string, { value: string; cellType?: string }> = {
    B2: { value: "100" },
    C2: { value: "50" },
    D2: { value: "2" },
    B3: { value: "100" },
    C3: { value: "50" },
    D3: { value: "2" },
    B4: { value: "#DIV/0!", cellType: "e" },
    C4: { value: "#DIV/0!", cellType: "e" },
    D4: { value: "1" },
    B5: { value: "0" },
    C5: { value: "0" },
    D5: { value: "1" },
  };
  for (const [address, expected] of Object.entries(expectedStandard)) {
    const parsed = cells.get(address);
    assert.ok(parsed, `Missing cell ${address}`);
    assert.equal(parsed.formulaOpenTag, "<f>");
    assert.equal(parsed.value, expected.value);
    assert.equal(parsed.cellType, expected.cellType);
  }

  const expectedArray: Record<string, { value: string; cellType?: string }> = {
    B6: { value: "200" },
    C6: { value: "100" },
    D6: { value: "2" },
    B7: { value: "#DIV/0!", cellType: "e" },
    C7: { value: "#DIV/0!", cellType: "e" },
    D7: { value: "2" },
    B8: { value: "0" },
    C8: { value: "0" },
    D8: { value: "1" },
  };
  for (const [address, expected] of Object.entries(expectedArray)) {
    const parsed = cells.get(address);
    assert.ok(parsed, `Missing cell ${address}`);
    assert.equal(parsed.formulaOpenTag, `<f t="array" ref="${address}">`);
    assert.equal(parsed.value, expected.value);
    assert.equal(parsed.cellType, expected.cellType);
  }
});

test("default summary value column picker deprioritizes identifier headers without false positives on metric headers", () => {
  const expectedIdentifiers = [
    "사번",
    "부서코드",
    "코드",
    "번호",
    "연도",
    "우편번호",
    "직원번호",
    "Employee ID",
    "Dept Code",
    "EmpID",
    "zip_code",
    "매출번호",
    "금액코드",
    "Order Total ID",
  ];
  for (const header of expectedIdentifiers) {
    assert.equal(isIdentifierSummaryHeader(header), true, `Expected identifier header: ${header}`);
  }

  const expectedMetrics = [
    "번호판대금",
    "코드비용",
    "연도별매출",
    "사업자세액",
    "연도별 매출(원)",
    "Code Cost",
    "Year Revenue",
    "CodeCost",
    "Year Revenue (USD)",
    "Paid Amount",
    "Amount",
    "Total",
    "Price",
    "Qty",
  ];
  for (const header of expectedMetrics) {
    assert.equal(isIdentifierSummaryHeader(header), false, `Expected metric header: ${header}`);
  }

  const previewWithAmount = new Map<string, string[]>([
    ["부서", ["영업", "개발"]],
    ["사번", ["1001", "1002"]],
    ["금액", ["50000", "70000"]],
  ]);
  assert.equal(
    pickDefaultSummaryValueColumn(["부서", "사번", "금액"], [], "부서", previewWithAmount),
    "금액",
  );

  const previewPlateFee = new Map<string, string[]>([
    ["부서", ["영업", "개발"]],
    ["사번", ["1001", "1002"]],
    ["번호판대금", ["15000", "25000"]],
  ]);
  assert.equal(
    pickDefaultSummaryValueColumn(["부서", "사번", "번호판대금"], [], "부서", previewPlateFee),
    "번호판대금",
  );

  const previewYearSales = new Map<string, string[]>([
    ["부서", ["영업", "개발"]],
    ["사번", ["1001", "1002"]],
    ["연도별매출", ["120000", "180000"]],
  ]);
  assert.equal(
    pickDefaultSummaryValueColumn(["부서", "사번", "연도별매출"], [], "부서", previewYearSales),
    "연도별매출",
  );

  const previewOnlyId = new Map<string, string[]>([
    ["부서", ["영업", "개발"]],
    ["사번", ["1001", "1002"]],
  ]);
  assert.equal(
    pickDefaultSummaryValueColumn(["부서", "사번"], [], "부서", previewOnlyId),
    "사번",
  );

  const previewPaidAmount = new Map<string, string[]>([
    ["Dept", ["Sales"]],
    ["EmpID", ["101"]],
    ["Paid Amount", ["2500"]],
  ]);
  assert.equal(
    pickDefaultSummaryValueColumn(["Dept", "EmpID", "Paid Amount"], [], "Dept", previewPaidAmount),
    "Paid Amount",
  );
});
