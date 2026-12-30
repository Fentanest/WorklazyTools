import assert from "node:assert/strict";
import test from "node:test";

import { Buffer } from "buffer";
import ExcelJS from "exceljs";
import JSZip from "jszip";

import {
  buildLookupExportSheets,
  buildLookupTableData,
  buildCompositeKey,
  createLookupTableFromMatrix,
  detectHeaderRow,
  normalizeLookupKey,
  normalizeLookupKeyPart,
  runLookupJoin,
} from "../../src/features/excel-lookup/lookupEngine.ts";
import { buildLookupFormulas, escapeExcelSheetName } from "../../src/features/excel-lookup/formulaBuilder.ts";
import {
  DEFAULT_LOOKUP_NORMALIZATION,
  type LookupConfig,
  type LookupNormalizationOptions,
  type LookupTableData,
} from "../../src/features/excel-lookup/types.ts";
import { scanOoxmlLoss } from "../../src/features/spreadsheet-core/ooxmlLossScanner.ts";
import { writeStyledXlsxBuffer } from "../../src/features/spreadsheet-core/xlsxExportWorkerHelper.ts";

function makeTable(
  sheetName: string,
  rows: string[][],
  options: { headerRow?: number; rawValues?: LookupTableData["rawValues"]; format?: LookupTableData["format"] } = {},
): LookupTableData {
  const headerRow = options.headerRow ?? 1;
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  const headers = Array.from({ length: width }, (_, index) => rows[headerRow - 1]?.[index] ?? "");
  return {
    sheetName,
    rows,
    rawValues: options.rawValues,
    headerRow,
    headers,
    fileName: "test.xlsx",
    format: options.format ?? "xlsx",
  };
}

function makeConfig(overrides: Partial<LookupConfig> = {}): LookupConfig {
  return {
    referenceKeyColumns: [0],
    targetKeyColumns: [0],
    returnColumns: [{ referenceColIndex: 1, outputHeader: "Value" }],
    normalization: { ...DEFAULT_LOOKUP_NORMALIZATION },
    duplicatePolicy: "warn-skip",
    writeMode: "append-columns",
    includeDuplicateCandidatesColumn: false,
    includeUnmatchedSheet: false,
    ...overrides,
  };
}

const ALL_OFF: LookupNormalizationOptions = {
  trimCollapseWhitespace: false,
  ignoreCase: false,
  equateNumericStrings: false,
  stripCorporateDesignators: false,
  ignoreLeadingZeros: false,
  ignoreHyphens: false,
};

function noteText(cell: ExcelJS.Cell): string {
  const note = cell.note as unknown;
  if (typeof note === "string") return note;
  if (note && typeof note === "object" && "texts" in note) {
    const texts = (note as { texts?: Array<{ text?: string }> }).texts;
    return (texts ?? []).map((entry) => entry.text ?? "").join("");
  }
  if (note && typeof note === "object" && "text" in note) {
    return String((note as { text?: string }).text ?? "");
  }
  return "";
}

function fillArgb(cell: ExcelJS.Cell): string | undefined {
  const fill = cell.fill as ExcelJS.Fill | undefined;
  if (!fill || fill.type !== "pattern") return undefined;
  return (fill.fgColor as { argb?: string } | undefined)?.argb;
}

test("single and composite keys join with a unit separator and never collide across part boundaries", () => {
  assert.equal(buildCompositeKey(["AB", "C"]), "AB\u001FC");
  assert.equal(buildCompositeKey(["A", "BC"]), "A\u001FBC");
  assert.notEqual(buildCompositeKey(["AB", "C"]), buildCompositeKey(["A", "BC"]));
  assert.equal(normalizeLookupKey(["  AB ", "C"], { ...DEFAULT_LOOKUP_NORMALIZATION, ignoreCase: false }), "AB\u001FC");

  const reference = makeTable("Reference", [
    ["Code", "Region", "Value"],
    ["AB", "C", "10"],
    ["A", "BC", "20"],
  ]);
  const target = makeTable("Target", [
    ["Code", "Region", "Note"],
    ["AB", "C", "first"],
    ["A", "BC", "second"],
  ]);
  const twoPartConfig = makeConfig({
    referenceKeyColumns: [0, 1],
    targetKeyColumns: [0, 1],
    returnColumns: [{ referenceColIndex: 2, outputHeader: "Value" }],
  });
  const result = runLookupJoin(reference, target, twoPartConfig);
  assert.deepEqual(result.outputRows.map((row) => row[3]), ["10", "20"]);
  assert.equal(result.matchedRows, 2);
  assert.equal(result.filledCells, 2);
  assert.equal(result.cellMetas["0:3"]?.status, "filled");
  assert.equal(result.cellMetas["1:3"]?.status, "filled");

  const threeKeyReference = makeTable("Ref3", [
    ["A", "B", "C", "Value"],
    ["x", "y", "z", "v1"],
    ["xy", "z", "w", "v2"],
    ["x", "yz", "w", "v3"],
  ]);
  const threeKeyTarget = makeTable("Target3", [
    ["A", "B", "C"],
    ["x", "y", "z"],
    ["xy", "z", "w"],
    ["x", "yz", "w"],
  ]);
  const threeKeyResult = runLookupJoin(threeKeyReference, threeKeyTarget, makeConfig({
    referenceKeyColumns: [0, 1, 2],
    targetKeyColumns: [0, 1, 2],
    returnColumns: [{ referenceColIndex: 3, outputHeader: "Value" }],
  }));
  assert.deepEqual(threeKeyResult.outputRows.map((row) => row[3]), ["v1", "v2", "v3"]);

  assert.equal(detectHeaderRow([["Quarterly report"], ["ID", "Name", "Amount"], ["1", "Alpha", "10"], ["2", "Beta", "20"]]), 2);
  assert.equal(detectHeaderRow([[], ["1", "2"], ["Header A", "Header B"]]), 3);
});

test("default normalization does not over-match and each option matches with extra match examples capped at three", () => {
  assert.deepEqual(
    { ...DEFAULT_LOOKUP_NORMALIZATION },
    {
      trimCollapseWhitespace: true,
      ignoreCase: true,
      equateNumericStrings: true,
      stripCorporateDesignators: false,
      ignoreLeadingZeros: false,
      ignoreHyphens: false,
    },
  );
  assert.equal(normalizeLookupKeyPart("  Alpha   Beta  ", DEFAULT_LOOKUP_NORMALIZATION), "alpha beta");
  assert.equal(normalizeLookupKeyPart("123.0", DEFAULT_LOOKUP_NORMALIZATION), "123");
  assert.equal(normalizeLookupKeyPart("00123", DEFAULT_LOOKUP_NORMALIZATION), "00123");
  assert.notEqual(normalizeLookupKeyPart("(주)삼성", DEFAULT_LOOKUP_NORMALIZATION), normalizeLookupKeyPart("삼성", DEFAULT_LOOKUP_NORMALIZATION));
  assert.notEqual(normalizeLookupKeyPart("00123", DEFAULT_LOOKUP_NORMALIZATION), normalizeLookupKeyPart("123", DEFAULT_LOOKUP_NORMALIZATION));
  assert.notEqual(normalizeLookupKeyPart("01012345678", DEFAULT_LOOKUP_NORMALIZATION), normalizeLookupKeyPart("1012345678", DEFAULT_LOOKUP_NORMALIZATION));
  assert.notEqual(normalizeLookupKeyPart("123-45", DEFAULT_LOOKUP_NORMALIZATION), normalizeLookupKeyPart("12345", DEFAULT_LOOKUP_NORMALIZATION));

  const defaultReference = makeTable("Reference", [
    ["Key", "Value"],
    ["삼성", "v1"],
    ["123", "v2"],
    ["12345", "v3"],
  ]);
  const defaultTarget = makeTable("Target", [
    ["Key"],
    ["(주)삼성"],
    ["00123"],
    ["123-45"],
  ]);
  const defaultResult = runLookupJoin(defaultReference, defaultTarget, makeConfig());
  assert.equal(defaultResult.matchedRows, 0);
  assert.equal(defaultResult.unmatchedRows, 3);
  assert.equal(defaultResult.normalizedExtraMatchCount, 0);
  assert.equal(defaultResult.cellMetas["0:1"]?.status, "unmatched");
  assert.equal(defaultResult.cellMetas["1:1"]?.status, "unmatched");
  assert.equal(defaultResult.cellMetas["2:1"]?.status, "unmatched");

  assert.equal(
    normalizeLookupKeyPart("Acme Inc.", { ...ALL_OFF, stripCorporateDesignators: true }),
    "Acme",
  );
  assert.equal(
    normalizeLookupKeyPart("00123", { ...ALL_OFF, ignoreLeadingZeros: true }),
    "123",
  );
  assert.equal(
    normalizeLookupKeyPart("123-45", { ...ALL_OFF, ignoreHyphens: true }),
    "12345",
  );

  const enabledReference = makeTable("Reference", [
    ["Key", "Value"],
    ["삼성", "v1"],
    ["123", "v2"],
    ["12345", "v3"],
    ["Alpha Beta", "v4"],
  ]);
  const enabledTarget = makeTable("Target", [
    ["Key"],
    ["(주)삼성"],
    ["00123"],
    ["123-45"],
    ["  alpha   beta "],
  ]);
  const enabledResult = runLookupJoin(enabledReference, enabledTarget, makeConfig({
    normalization: {
      trimCollapseWhitespace: true,
      ignoreCase: true,
      equateNumericStrings: true,
      stripCorporateDesignators: true,
      ignoreLeadingZeros: true,
      ignoreHyphens: true,
    },
  }));
  assert.equal(enabledResult.matchedRows, 4);
  assert.equal(enabledResult.filledCells, 4);
  assert.deepEqual(enabledResult.outputRows.map((row) => row[1]), ["v1", "v2", "v3", "v4"]);
  assert.equal(enabledResult.normalizedExtraMatchCount, 4);
  assert.deepEqual(enabledResult.normalizedExtraMatchExamples, [
    { targetKey: "(주)삼성", referenceKey: "삼성", targetRowNumber: 2 },
    { targetKey: "00123", referenceKey: "123", targetRowNumber: 3 },
    { targetKey: "123-45", referenceKey: "12345", targetRowNumber: 4 },
  ]);
});

test("duplicate key policies warn-skip, first, last, sum, and join produce the documented cells and counts", () => {
  const referenceRows = [
    ["Key", "Value"],
    ["DUP", "10"],
    ["DUP", "20"],
    ["DUP", "30"],
    ["DUP", "40"],
  ];
  const reference = makeTable("Reference", referenceRows);
  const target = makeTable("Target", [
    ["Key", "Note"],
    ["DUP", "keep"],
  ]);

  const warnResult = runLookupJoin(reference, target, makeConfig({
    duplicatePolicy: "warn-skip",
    includeDuplicateCandidatesColumn: true,
  }));
  assert.equal(warnResult.outputRows[0][2], "");
  assert.equal(warnResult.outputHeaders[2], "Value");
  assert.equal(warnResult.outputHeaders[3], "Duplicate candidates");
  assert.equal(warnResult.cellMetas["0:2"]?.status, "warning");
  const warnNote = warnResult.cellMetas["0:2"]?.note ?? "";
  assert.ok(warnNote.includes("Duplicate key (4)"));
  assert.ok(warnNote.includes("row 2=10"));
  assert.ok(warnNote.includes("row 3=20"));
  assert.ok(warnNote.includes("row 4=30"));
  assert.equal(warnNote.includes("row 5"), false);
  const candidateCell = warnResult.outputRows[0][3];
  assert.ok(candidateCell.includes("row 2=10"));
  assert.ok(candidateCell.includes("row 4=30"));
  assert.equal(candidateCell.includes("row 5"), false);
  assert.equal(warnResult.duplicateSkippedRows, 1);
  assert.equal(warnResult.duplicateResolvedRows, 0);
  assert.equal(warnResult.filledCells, 0);
  assert.equal(warnResult.matchedRows, 1);

  const firstResult = runLookupJoin(reference, target, makeConfig({ duplicatePolicy: "first" }));
  assert.equal(firstResult.outputRows[0][2], "10");
  assert.equal(firstResult.cellMetas["0:2"]?.status, "filled");
  assert.equal(firstResult.duplicateResolvedRows, 1);
  assert.equal(firstResult.filledCells, 1);

  const lastResult = runLookupJoin(reference, target, makeConfig({ duplicatePolicy: "last" }));
  assert.equal(lastResult.outputRows[0][2], "40");
  assert.equal(lastResult.cellMetas["0:2"]?.status, "filled");

  const sumReference = makeTable("SumReference", referenceRows, {
    rawValues: [
      ["Key", "Value"],
      ["DUP", 10],
      ["DUP", 20],
      ["DUP", 30],
      ["DUP", 40],
    ],
  });
  const sumResult = runLookupJoin(sumReference, target, makeConfig({ duplicatePolicy: "sum" }));
  assert.equal(sumResult.outputRows[0][2], "100");
  assert.equal(sumResult.cellMetas["0:2"]?.status, "filled");
  assert.equal(sumResult.duplicateResolvedRows, 1);
  assert.equal(sumResult.sumNonNumericWarnings, 0);

  const mixedReference = makeTable("MixedReference", [
    ["Key", "Value"],
    ["MIX", "10"],
    ["MIX", "n/a"],
  ]);
  const mixedTarget = makeTable("MixedTarget", [
    ["Key"],
    ["MIX"],
  ]);
  const mixedSumResult = runLookupJoin(mixedReference, mixedTarget, makeConfig({ duplicatePolicy: "sum" }));
  assert.equal(mixedSumResult.sumNonNumericWarnings, 1);
  assert.equal(mixedSumResult.cellMetas["0:1"]?.status, "warning");
  assert.ok((mixedSumResult.cellMetas["0:1"]?.note ?? "").includes("non-numeric"));
  assert.equal(mixedSumResult.outputRows[0][1], "10");

  const joinResult = runLookupJoin(reference, target, makeConfig({ duplicatePolicy: "join" }));
  assert.equal(joinResult.outputRows[0][2], "10; 20; 30; 40");
  assert.equal(joinResult.cellMetas["0:2"]?.status, "filled");
  const customJoinResult = runLookupJoin(reference, target, makeConfig({ duplicatePolicy: "join", joinSeparator: " | " }));
  assert.equal(customJoinResult.outputRows[0][2], "10 | 20 | 30 | 40");
});

test("unmatched rows are flagged with indices and can be exported to a separate unmatched sheet", () => {
  const reference = makeTable("Reference", [
    ["Key", "Value"],
    ["A", "1"],
    ["B", "2"],
  ]);
  const target = makeTable("Target", [
    ["Key", "Note"],
    ["A", "x"],
    ["C", "y"],
  ]);
  const result = runLookupJoin(reference, target, makeConfig({ includeUnmatchedSheet: true }));
  assert.equal(result.totalTargetRows, 2);
  assert.equal(result.matchedRows, 1);
  assert.equal(result.unmatchedRows, 1);
  assert.equal(result.filledCells, 1);
  assert.deepEqual(result.unmatchedRowIndices, [1]);
  assert.deepEqual(result.outputRows, [
    ["A", "x", "1"],
    ["C", "y", ""],
  ]);
  assert.equal(result.cellMetas["0:2"]?.status, "filled");
  assert.equal(result.cellMetas["1:2"]?.status, "unmatched");

  const sheets = buildLookupExportSheets(result, {
    includeUnmatchedSheet: true,
    resultSheetName: "Result",
    unmatchedSheetName: "미일치_목록",
  });
  assert.equal(sheets.length, 2);
  assert.equal(sheets[0].name, "Result");
  assert.equal(sheets[1].name, "미일치_목록");
  assert.deepEqual(sheets[1].headers, ["Row", "Key", "Note"]);
  assert.deepEqual(sheets[1].rows, [[3, "C", "y"]]);

  const withoutFlag = buildLookupExportSheets(result, { includeUnmatchedSheet: false });
  assert.equal(withoutFlag.length, 1);
  const noUnmatched = runLookupJoin(reference, makeTable("Target", [["Key"], ["A"]]), makeConfig());
  assert.equal(buildLookupExportSheets(noUnmatched, { includeUnmatchedSheet: true, unmatchedSheetName: "미일치_목록" }).length, 1);
});

test("append-columns, fill-empty-only, and overwrite-existing write into the expected cells with change metadata", () => {
  const reference = makeTable("Reference", [
    ["Key", "Value"],
    ["A", "newA"],
    ["B", "newB"],
    ["C", "newC"],
  ]);
  const target = makeTable("Target", [
    ["Key", "Existing", "Other"],
    ["A", "old", "keep"],
    ["B", "", "keep2"],
    ["C", "old3", ""],
  ]);

  const appendResult = runLookupJoin(reference, target, makeConfig({ writeMode: "append-columns" }));
  assert.deepEqual(appendResult.outputHeaders, ["Key", "Existing", "Other", "Value"]);
  assert.deepEqual(appendResult.outputRows.map((row) => row[3]), ["newA", "newB", "newC"]);
  assert.equal(appendResult.outputRows[0][1], "old");
  assert.equal(appendResult.cellMetas["0:3"]?.status, "filled");

  const fillResult = runLookupJoin(reference, target, makeConfig({
    writeMode: "fill-empty-only",
    returnColumns: [{ referenceColIndex: 1, targetColIndex: 1, outputHeader: "Value" }],
  }));
  assert.equal(fillResult.outputRows[0][1], "old");
  assert.equal(fillResult.outputRows[1][1], "newB");
  assert.equal(fillResult.outputRows[2][1], "old3");
  assert.equal(fillResult.cellMetas["0:1"]?.status, undefined);
  assert.equal(fillResult.cellMetas["1:1"]?.status, "filled");
  assert.equal(fillResult.cellMetas["2:1"]?.status, undefined);
  assert.equal(fillResult.filledCells, 1);

  const overwriteResult = runLookupJoin(reference, target, makeConfig({
    writeMode: "overwrite-existing",
    returnColumns: [{ referenceColIndex: 1, targetColIndex: 1, outputHeader: "Value" }],
  }));
  assert.equal(overwriteResult.outputRows[0][1], "newA");
  assert.equal(overwriteResult.outputRows[1][1], "newB");
  assert.equal(overwriteResult.outputRows[2][1], "newC");
  assert.equal(overwriteResult.cellMetas["0:1"]?.status, "filled");
  assert.equal(overwriteResult.cellMetas["0:1"]?.previousValue, "old");
  assert.equal(overwriteResult.cellMetas["0:1"]?.note, "old → newA");
  assert.equal(overwriteResult.cellMetas["2:1"]?.previousValue, "old3");
  assert.equal(overwriteResult.cellMetas["2:1"]?.note, "old3 → newC");
  assert.equal(overwriteResult.overwrittenCells, 3);
  assert.equal(overwriteResult.filledCells, 3);
});

test("styled XLSX export preserves leading zeros, neutralizes formula injection, colors statuses, keeps notes and unmatched sheet", async () => {
  const reference = makeTable("Reference", [
    ["Key", "Phone", "FormulaText"],
    ["A", "01012345678", "=1+1"],
    ["D", "111", "d1"],
    ["D", "222", "d2"],
  ]);
  const target = makeTable("Target", [
    ["Key"],
    ["A"],
    ["D"],
    ["Z"],
  ]);
  const result = runLookupJoin(reference, target, makeConfig({
    returnColumns: [
      { referenceColIndex: 1, outputHeader: "Phone" },
      { referenceColIndex: 2, outputHeader: "FormulaText" },
    ],
    includeDuplicateCandidatesColumn: false,
    includeUnmatchedSheet: true,
  }));
  const sheets = buildLookupExportSheets(result, {
    includeUnmatchedSheet: true,
    resultSheetName: "Result",
    unmatchedSheetName: "미일치_목록",
  });
  const buffer = await writeStyledXlsxBuffer(sheets);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(buffer));

  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ["Result", "미일치_목록"]);
  const sheet = workbook.getWorksheet("Result");
  assert.ok(sheet);
  assert.deepEqual([sheet.getCell(1, 1).value, sheet.getCell(1, 2).value, sheet.getCell(1, 3).value], ["Key", "Phone", "FormulaText"]);

  const phoneCell = sheet.getCell(2, 2);
  const formulaTextCell = sheet.getCell(2, 3);
  assert.equal(phoneCell.value, "01012345678");
  assert.equal(phoneCell.numFmt, "@");
  assert.equal(formulaTextCell.value, "=1+1");
  assert.equal(formulaTextCell.numFmt, "@");
  assert.equal(fillArgb(phoneCell), "FFDCFCE7");
  assert.equal(fillArgb(formulaTextCell), "FFDCFCE7");

  const warningCell = sheet.getCell(3, 2);
  assert.equal(fillArgb(warningCell), "FFFEF08A");
  const warningNote = noteText(warningCell);
  assert.ok(warningNote.includes("Duplicate key (2)"));
  assert.ok(warningNote.includes("row 3=111"));
  assert.ok(warningNote.includes("row 4=222"));

  const unmatchedCell = sheet.getCell(4, 2);
  assert.equal(fillArgb(unmatchedCell), "FFFFE4E6");
  assert.equal(unmatchedCell.value ?? "", "");

  const unmatchedSheet = workbook.getWorksheet("미일치_목록");
  assert.ok(unmatchedSheet);
  assert.deepEqual([unmatchedSheet.getCell(1, 1).value, unmatchedSheet.getCell(1, 2).value], ["Row", "Key"]);
  assert.deepEqual([unmatchedSheet.getCell(2, 1).value, unmatchedSheet.getCell(2, 2).value], [4, "Z"]);

  const cleanScan = await scanOoxmlLoss(new Uint8Array(buffer));
  assert.equal(cleanScan.hasPotentialLoss, false);
  const chartArchive = new JSZip();
  chartArchive.file("[Content_Types].xml", "<Types></Types>");
  chartArchive.file("xl/charts/chart1.xml", "<chartSpace/>");
  const chartBytes = await chartArchive.generateAsync({ type: "uint8array" });
  const chartScan = await scanOoxmlLoss(chartBytes);
  assert.equal(chartScan.hasPotentialLoss, true);
  assert.deepEqual(chartScan.categories, ["charts"]);
  assert.equal(chartScan.items[0]?.count, 1);
});

test("formula builder escapes sheet names, generates single and composite formulas, and reports VLOOKUP limits", () => {
  assert.equal(escapeExcelSheetName("2026's 기준 표"), "'2026''s 기준 표'");
  assert.equal(escapeExcelSheetName("Data"), "Data");
  assert.equal(escapeExcelSheetName("Sheet1"), "Sheet1");
  assert.equal(escapeExcelSheetName("A1"), "'A1'");
  assert.equal(escapeExcelSheetName("기준 표"), "'기준 표'");

  const single = buildLookupFormulas({
    referenceSheetName: "기준 표",
    referenceKeyColumns: [0],
    targetKeyColumns: [0],
    returnColumn: 2,
    referenceDataStartRow: 2,
    referenceDataEndRow: 100,
    targetDataStartRow: 2,
  });
  assert.equal(single.isCompositeKey, false);
  assert.deepEqual([...single.notices], ["normalizationNotReflected", "duplicateAlwaysFirst"]);
  assert.deepEqual(single.items.map((item) => item.kind), ["xlookup", "indexMatch", "vlookup"]);
  assert.equal(single.items[0]?.formula, "=XLOOKUP(A2,'기준 표'!$A$2:$A$100,'기준 표'!$C$2:$C$100,\"\")");
  assert.equal(single.items[1]?.formula, "=INDEX('기준 표'!$C$2:$C$100,MATCH(A2,'기준 표'!$A$2:$A$100,0))");
  assert.equal(single.items[2]?.formula, "=VLOOKUP(A2,'기준 표'!$A$2:$C$100,3,FALSE)");
  assert.equal(single.items.every((item) => item.supported), true);

  const leftOfKey = buildLookupFormulas({
    referenceSheetName: "Ref",
    referenceKeyColumns: [1],
    targetKeyColumns: [1],
    returnColumn: 0,
    referenceDataStartRow: 2,
    referenceDataEndRow: 10,
    targetDataStartRow: 2,
  });
  const leftVlookup = leftOfKey.items.find((item) => item.kind === "vlookup");
  assert.equal(leftVlookup?.supported, false);
  assert.equal(leftVlookup?.formula, null);
  assert.equal(leftVlookup?.unsupportedReason, "left-of-key");
  assert.equal(leftOfKey.items.find((item) => item.kind === "xlookup")?.formula, "=XLOOKUP(B2,Ref!$B$2:$B$10,Ref!$A$2:$A$10,\"\")");

  const composite = buildLookupFormulas({
    referenceSheetName: "기준 표",
    referenceKeyColumns: [0, 1],
    targetKeyColumns: [0, 1],
    returnColumn: 3,
    referenceDataStartRow: 2,
    referenceDataEndRow: 100,
    targetDataStartRow: 2,
  });
  assert.equal(composite.isCompositeKey, true);
  assert.equal(
    composite.items.find((item) => item.kind === "xlookup")?.formula,
    "=XLOOKUP(A2&\"|\"&B2,'기준 표'!$A$2:$A$100&\"|\"&'기준 표'!$B$2:$B$100,'기준 표'!$D$2:$D$100,\"\")",
  );
  assert.equal(composite.items.find((item) => item.kind === "xlookup")?.requiresDynamicArrayNote, true);
  assert.equal(
    composite.items.find((item) => item.kind === "indexMatch")?.formula,
    "=INDEX('기준 표'!$D$2:$D$100,MATCH(A2&\"|\"&B2,'기준 표'!$A$2:$A$100&\"|\"&'기준 표'!$B$2:$B$100,0))",
  );
  assert.equal(composite.items.find((item) => item.kind === "indexMatch")?.requiresDynamicArrayNote, true);
  const compositeVlookup = composite.items.find((item) => item.kind === "vlookup");
  assert.equal(compositeVlookup?.supported, false);
  assert.equal(compositeVlookup?.formula, null);
  assert.equal(compositeVlookup?.unsupportedReason, "composite-key");
  assert.deepEqual([...composite.notices], ["normalizationNotReflected", "duplicateAlwaysFirst"]);
});

test("empty, whitespace-only, and partially empty composite keys never match and stay unmatched", () => {
  const reference = makeTable("Reference", [
    ["Key", "Value"],
    ["", "100"],
    ["   ", "900"],
    ["A", "A1"],
  ]);
  const target = makeTable("Target", [
    ["Key", "Name"],
    ["", "blank"],
    ["   ", "spaces"],
    ["A", "matched"],
  ]);
  const result = runLookupJoin(reference, target, makeConfig({ includeUnmatchedSheet: true }));
  assert.deepEqual(result.outputRows.map((row) => row[2]), ["", "", "A1"]);
  assert.equal(result.matchedRows, 1);
  assert.equal(result.unmatchedRows, 2);
  assert.equal(result.filledCells, 1);
  assert.equal(result.duplicateSkippedRows, 0);
  assert.equal(result.duplicateResolvedRows, 0);
  assert.equal(result.normalizedExtraMatchCount, 0);
  assert.equal(result.cellMetas["0:2"]?.status, "unmatched");
  assert.equal(result.cellMetas["1:2"]?.status, "unmatched");
  assert.equal(result.cellMetas["2:2"]?.status, "filled");
  assert.deepEqual(result.unmatchedRowIndices, [0, 1]);
  assert.deepEqual(result.unmatchedSheet.rowNumbers, [2, 3]);

  const noTrimReference = makeTable("NoTrimReference", [
    ["Key", "Value"],
    ["   ", "900"],
  ]);
  const noTrimTarget = makeTable("NoTrimTarget", [
    ["Key", "Name"],
    ["   ", "spaces"],
  ]);
  const noTrimResult = runLookupJoin(noTrimReference, noTrimTarget, makeConfig({
    normalization: { ...ALL_OFF },
  }));
  assert.equal(noTrimResult.matchedRows, 0);
  assert.equal(noTrimResult.unmatchedRows, 1);
  assert.equal(noTrimResult.outputRows[0][2], "");
  assert.equal(noTrimResult.cellMetas["0:2"]?.status, "unmatched");

  const compositeReference = makeTable("CompositeReference", [
    ["Region", "Team", "Value"],
    ["영업", "", "100"],
    ["영업", "서울", "200"],
  ]);
  const compositeTarget = makeTable("CompositeTarget", [
    ["Region", "Team"],
    ["영업", ""],
    ["영업", "서울"],
  ]);
  const compositeResult = runLookupJoin(compositeReference, compositeTarget, makeConfig({
    referenceKeyColumns: [0, 1],
    targetKeyColumns: [0, 1],
    returnColumns: [{ referenceColIndex: 2, outputHeader: "Value" }],
  }));
  assert.deepEqual(compositeResult.outputRows.map((row) => row[2]), ["", "200"]);
  assert.equal(compositeResult.matchedRows, 1);
  assert.equal(compositeResult.unmatchedRows, 1);
  assert.equal(compositeResult.cellMetas["0:2"]?.status, "unmatched");
  assert.equal(compositeResult.cellMetas["1:2"]?.status, "filled");
});

test("comma-grouped numeric keys equate to plain numbers while leading-zero identifiers stay distinct", () => {
  assert.equal(
    normalizeLookupKeyPart("1,001", DEFAULT_LOOKUP_NORMALIZATION),
    normalizeLookupKeyPart("1001", DEFAULT_LOOKUP_NORMALIZATION),
  );
  assert.equal(
    normalizeLookupKeyPart("-1,234.50", DEFAULT_LOOKUP_NORMALIZATION),
    normalizeLookupKeyPart("-1234.5", DEFAULT_LOOKUP_NORMALIZATION),
  );
  assert.notEqual(
    normalizeLookupKeyPart("001,234", DEFAULT_LOOKUP_NORMALIZATION),
    normalizeLookupKeyPart("1234", DEFAULT_LOOKUP_NORMALIZATION),
  );

  const reference = makeTable("Reference", [
    ["Key", "Value"],
    ["1001", "v1"],
    ["-1234.5", "v2"],
  ]);
  const target = makeTable("Target", [
    ["Key"],
    ["1,001"],
    ["-1,234.50"],
    ["001,234"],
  ]);
  const result = runLookupJoin(reference, target, makeConfig());
  assert.deepEqual(result.outputRows.map((row) => row[1]), ["v1", "v2", ""]);
  assert.equal(result.matchedRows, 2);
  assert.equal(result.unmatchedRows, 1);
  assert.equal(result.cellMetas["2:1"]?.status, "unmatched");
});

test("Korean locale localizes duplicate notes, candidate columns, sum warnings and unmatched headers", () => {
  const reference = makeTable("Reference", [
    ["Key", "Value"],
    ["DUP", "10"],
    ["DUP", "20"],
    ["SOLO", "30"],
  ]);
  const target = makeTable("Target", [
    ["Key", "Note"],
    ["DUP", "x"],
    ["MISS", "y"],
  ]);
  const duplicateResult = runLookupJoin(reference, target, makeConfig({
    locale: "ko",
    includeDuplicateCandidatesColumn: true,
    includeUnmatchedSheet: true,
  }));
  assert.equal(duplicateResult.outputHeaders[3], "중복 후보");
  assert.equal(
    duplicateResult.outputRows[0][3],
    "중복 키 (2건): 2행=10, 3행=20",
  );
  assert.equal(
    duplicateResult.cellMetas["0:2"]?.note,
    "중복 키 (2건): 2행=10, 3행=20",
  );
  assert.deepEqual(duplicateResult.unmatchedSheet.headers, ["원본 행", "Key", "Note"]);

  const sumReference = makeTable("SumReference", [
    ["Key", "Value"],
    ["MIX", "10"],
    ["MIX", "n/a"],
  ]);
  const sumTarget = makeTable("SumTarget", [
    ["Key"],
    ["MIX"],
  ]);
  const sumResult = runLookupJoin(sumReference, sumTarget, makeConfig({
    locale: "ko",
    duplicatePolicy: "sum",
  }));
  assert.equal(sumResult.sumNonNumericWarnings, 1);
  assert.ok(
    (sumResult.cellMetas["0:1"]?.note ?? "").startsWith("합계 열에 숫자가 아닌 값이 포함되어 있습니다"),
  );
});

test("150,000-row tables build width, headers and rows without a spread-argument RangeError", () => {
  const rowCount = 150_000;
  const rows: string[][] = Array.from({ length: rowCount }, (_, index) => (
    index === 0 ? ["Key", "Value"] : [String(index), `v${index}`]
  ));
  rows[rowCount - 1] = ["last", "v-last", "extra"];
  const sheet = {
    name: "Sheet1",
    rows,
    rawValues: rows,
    rowCount,
    columnCount: 2,
  };
  const table = buildLookupTableData({
    fileName: "large.csv",
    format: "csv",
    ooxmlLoss: { hasPotentialLoss: false, isMacroEnabled: false, categories: [], items: [] },
    sheets: [sheet],
  }, "Sheet1", 1);
  assert.ok(table);
  assert.deepEqual(table.headers, ["Key", "Value", "C"]);
  assert.equal(table.headers.length, 3);
  assert.equal(table.rows.length, rowCount);
  assert.equal(table.rows[rowCount - 1][2], "extra");

  const pasted = createLookupTableFromMatrix(rows, { sheetName: "Pasted", fileName: "paste" });
  assert.deepEqual(pasted.headers, ["Key", "Value", "C"]);
  assert.equal(pasted.headers.length, 3);
  assert.equal(pasted.rows.length, rowCount);
  assert.equal(pasted.rows[rowCount - 1][2], "extra");
});
