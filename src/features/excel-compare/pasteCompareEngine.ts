import type { SpreadsheetBookData, SpreadsheetCellData, SpreadsheetSheetData } from "../spreadsheet-core/inputAdapter.ts";
import type { XlsxExportSheet } from "../spreadsheet-core/xlsxExportWorkerHelper.ts";
import { compareSpreadsheetPair } from "./compareEngine.ts";
import { DEFAULT_EXCEL_COMPARE_OPTIONS, type ExcelComparePairOptions } from "./types.ts";

export type ExcelPasteCompareMode = "single-column" | "key";
export type ExcelPasteCompareTab = "both" | "onlyA" | "onlyB" | "diff";
export type ExcelPasteRateStatus = "percent" | "increasedFromZero" | "decreasedFromZero" | "zero";

export interface ExcelPasteNumericComparison {
  left: number;
  right: number;
  difference: number;
  percent: number | null;
  status: ExcelPasteRateStatus;
}

export interface ExcelPasteCompareRow {
  key: string;
  leftRow: number | null;
  rightRow: number | null;
  leftCells: string[];
  rightCells: string[];
  leftValue: string;
  rightValue: string;
  column?: number | null;
  numeric?: ExcelPasteNumericComparison | null;
}

export interface ExcelPasteCompareResult {
  mode: ExcelPasteCompareMode;
  tabs: Record<ExcelPasteCompareTab, ExcelPasteCompareRow[]>;
  summary: Record<ExcelPasteCompareTab, number>;
}

export const EXCEL_PASTE_TABS: readonly ExcelPasteCompareTab[] = ["both", "onlyA", "onlyB", "diff"];

const SYNTHETIC_HEADER_PREFIX = "Column";
const SHEET_NAME = "Data";

/** Parses display text such as "1,200", "₩1,200", "1,200원", "(1,200)" and "12.5%". */
export function parseNumericText(value: string): number | null {
  let text = value.trim();
  if (!text) return null;
  let parenthesized = false;
  if (text.startsWith("(") && text.endsWith(")")) {
    parenthesized = true;
    text = text.slice(1, -1).trim();
  }
  text = text.replace(/[₩$€£¥\s]/gu, "");
  if (text.endsWith("원")) text = text.slice(0, -1);
  if (text.endsWith("%")) text = text.slice(0, -1);
  text = text.replace(/,/gu, "");
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/u.test(text)) return null;
  let parsed = Number(text);
  if (!Number.isFinite(parsed)) return null;
  if (parenthesized) parsed = -parsed;
  return parsed;
}

export function compareNumericText(leftText: string, rightText: string): ExcelPasteNumericComparison | null {
  const left = parseNumericText(leftText);
  const right = parseNumericText(rightText);
  if (left === null || right === null) return null;
  const difference = right - left;
  if (left === 0) {
    if (right > 0) return { left, right, difference, percent: null, status: "increasedFromZero" };
    if (right < 0) return { left, right, difference, percent: null, status: "decreasedFromZero" };
    return { left, right, difference, percent: 0, status: "zero" };
  }
  return { left, right, difference, percent: difference / Math.abs(left), status: "percent" };
}

export function formatChangeRate(numeric: ExcelPasteNumericComparison, language: "ko" | "en"): string {
  if (numeric.status === "increasedFromZero") return language === "en" ? "Increased from 0" : "0에서 증가";
  if (numeric.status === "decreasedFromZero") return language === "en" ? "Decreased from 0" : "0에서 감소";
  if (numeric.status === "zero") return "0%";
  const percent = numeric.percent ?? 0;
  if (percent === 0) return "0%";
  const rounded = Number((percent * 100).toFixed(2));
  return `${rounded > 0 ? "+" : ""}${rounded}%`;
}

export function formatNumericDifference(value: number): string {
  if (value === 0) return "0";
  const rounded = Number(value.toFixed(6));
  return String(rounded);
}

function isEmptyRow(row: readonly string[]): boolean {
  return row.every((cell) => String(cell ?? "").trim() === "");
}

function normalizedRow(row: readonly string[], columnCount: number): string[] {
  return Array.from({ length: columnCount }, (_, index) => String(row[index] ?? ""));
}

interface PasteSourceRow {
  originalRow: number;
  cells: string[];
}

function compareSingleColumn(leftRows: PasteSourceRow[], rightRows: PasteSourceRow[]): ExcelPasteCompareResult {
  const leftValues = leftRows.map((item) => ({ value: String(item.cells[0] ?? ""), row: item.originalRow }));
  const rightValues = rightRows.map((item) => ({ value: String(item.cells[0] ?? ""), row: item.originalRow }));
  const rightByValue = new Map<string, Array<{ value: string; row: number }>>();
  rightValues.forEach((item) => {
    const list = rightByValue.get(item.value);
    if (list) list.push(item);
    else rightByValue.set(item.value, [item]);
  });
  const matchedRightRows = new Set<number>();
  const both: ExcelPasteCompareRow[] = [];
  const onlyA: ExcelPasteCompareRow[] = [];
  const onlyB: ExcelPasteCompareRow[] = [];
  leftValues.forEach((item) => {
    const matches = rightByValue.get(item.value);
    if (matches && matches.length > 0) {
      const match = matches.shift()!;
      matchedRightRows.add(match.row);
      both.push({
        key: item.value,
        leftRow: item.row,
        rightRow: match.row,
        leftCells: [item.value],
        rightCells: [match.value],
        leftValue: item.value,
        rightValue: match.value,
      });
      return;
    }
    onlyA.push({
      key: item.value,
      leftRow: item.row,
      rightRow: null,
      leftCells: [item.value],
      rightCells: [],
      leftValue: item.value,
      rightValue: "",
    });
  });
  rightValues.forEach((item) => {
    if (matchedRightRows.has(item.row)) return;
    onlyB.push({
      key: item.value,
      leftRow: null,
      rightRow: item.row,
      leftCells: [],
      rightCells: [item.value],
      leftValue: "",
      rightValue: item.value,
    });
  });
  const diff: ExcelPasteCompareRow[] = [];
  return {
    mode: "single-column",
    tabs: { both, onlyA, onlyB, diff },
    summary: { both: both.length, onlyA: onlyA.length, onlyB: onlyB.length, diff: 0 },
  };
}

function toBook(rows: string[][], columnCount: number): SpreadsheetBookData {
  const header = Array.from({ length: columnCount }, (_, index) => `${SYNTHETIC_HEADER_PREFIX} ${index + 1}`);
  const allRows = [header, ...rows.map((row) => normalizedRow(row, columnCount))];
  const cells: SpreadsheetCellData[] = [];
  allRows.forEach((row, rowIndex) => {
    row.forEach((value, columnIndex) => {
      const rowNumber = rowIndex + 1;
      const columnNumber = columnIndex + 1;
      cells.push({
        row: rowNumber,
        column: columnNumber,
        address: `${columnLetter(columnNumber)}${rowNumber}`,
        type: "string",
        value,
        sourceRow: rowNumber,
        sourceColumn: columnNumber,
        rowLineageId: `r${rowNumber}`,
        columnLineageId: `c${columnNumber}`,
      });
    });
  });
  const sheet: SpreadsheetSheetData = {
    name: SHEET_NAME,
    rowCount: allRows.length,
    columnCount,
    cells,
    merges: [],
    rowLineage: allRows.map((_, index) => ({ id: `r${index + 1}`, sourceRow: index + 1 })),
    columnLineage: Array.from({ length: columnCount }, (_, index) => ({ id: `c${index + 1}`, sourceColumn: index + 1 })),
    tables: [],
  };
  return {
    format: "csv",
    date1904: false,
    supportsStyleComparison: false,
    definedNames: [],
    sheets: [sheet],
  };
}

function keyOptions(): ExcelComparePairOptions {
  return {
    mode: "key",
    left: { sheetName: SHEET_NAME, headerRow: 1 },
    right: { sheetName: SHEET_NAME, headerRow: 1 },
    normalization: {
      ...DEFAULT_EXCEL_COMPARE_OPTIONS,
      compareFormatting: false,
      compareDisplayValues: false,
    },
    key: {
      leftColumns: [1],
      rightColumns: [1],
      secondaryLeftColumns: [],
      secondaryRightColumns: [],
      duplicatePolicy: "occurrence",
    },
  };
}

function compareKeyMode(leftRows: PasteSourceRow[], rightRows: PasteSourceRow[]): ExcelPasteCompareResult {
  const columnCount = Math.max(2, ...leftRows.map((row) => row.cells.length), ...rightRows.map((row) => row.cells.length));
  const leftBook = toBook(leftRows.map((row) => row.cells), columnCount);
  const rightBook = toBook(rightRows.map((row) => row.cells), columnCount);
  const compared = compareSpreadsheetPair(leftBook, rightBook, keyOptions());
  const leftBySourceRow = new Map<number, string[]>();
  const rightBySourceRow = new Map<number, string[]>();
  leftRows.forEach((row, index) => leftBySourceRow.set(index + 1, normalizedRow(row.cells, columnCount)));
  rightRows.forEach((row, index) => rightBySourceRow.set(index + 1, normalizedRow(row.cells, columnCount)));

  const both: ExcelPasteCompareRow[] = [];
  const onlyA: ExcelPasteCompareRow[] = [];
  const onlyB: ExcelPasteCompareRow[] = [];
  const diff: ExcelPasteCompareRow[] = [];

  const pairGroups = new Map<string, { leftRow: number; rightRow: number; displayKey: string; records: typeof compared.records }>();
  const removedGroups = new Map<number, { leftRow: number; displayKey: string }>();
  const addedGroups = new Map<number, { rightRow: number; displayKey: string }>();

  compared.records.forEach((record) => {
    if (record.status === "duplicate") return;
    if (record.status === "removed" && record.leftRow !== null) {
      if (!removedGroups.has(record.leftRow)) removedGroups.set(record.leftRow, { leftRow: record.leftRow, displayKey: record.displayKey });
      return;
    }
    if (record.status === "added" && record.rightRow !== null) {
      if (!addedGroups.has(record.rightRow)) addedGroups.set(record.rightRow, { rightRow: record.rightRow, displayKey: record.displayKey });
      return;
    }
    if ((record.status === "matched" || record.status === "changed" || record.status === "ambiguous" || record.status === "unmatched" || record.status === "error")
      && record.leftRow !== null && record.rightRow !== null) {
      const key = `${record.leftRow}:${record.rightRow}`;
      const group = pairGroups.get(key);
      if (group) group.records.push(record);
      else pairGroups.set(key, { leftRow: record.leftRow, rightRow: record.rightRow, displayKey: record.displayKey, records: [record] });
    }
  });

  pairGroups.forEach((group) => {
    const leftSourceRow = group.leftRow - 1;
    const rightSourceRow = group.rightRow - 1;
    const leftOriginalRow = leftRows[leftSourceRow - 1]?.originalRow ?? leftSourceRow;
    const rightOriginalRow = rightRows[rightSourceRow - 1]?.originalRow ?? rightSourceRow;
    const leftCells = leftBySourceRow.get(leftSourceRow) ?? [];
    const rightCells = rightBySourceRow.get(rightSourceRow) ?? [];
    const displayKey = group.displayKey || leftCells[0] || rightCells[0] || "";
    const changedRecords = group.records.filter((record) => record.status === "changed");
    if (changedRecords.length === 0) {
      both.push({
        key: displayKey,
        leftRow: leftOriginalRow,
        rightRow: rightOriginalRow,
        leftCells,
        rightCells,
        leftValue: leftCells.join(" | "),
        rightValue: rightCells.join(" | "),
      });
      return;
    }
    changedRecords.forEach((record) => {
      if (record.status !== "changed") return;
      const leftColumn = record.leftColumn ?? record.rightColumn ?? 1;
      const rightColumn = record.rightColumn ?? record.leftColumn ?? 1;
      const leftValue = leftCells[leftColumn - 1] ?? record.leftValue;
      const rightValue = rightCells[rightColumn - 1] ?? record.rightValue;
      diff.push({
        key: displayKey,
        leftRow: leftOriginalRow,
        rightRow: rightOriginalRow,
        leftCells,
        rightCells,
        leftValue,
        rightValue,
        column: leftColumn,
        numeric: compareNumericText(leftValue, rightValue),
      });
    });
  });

  removedGroups.forEach((group) => {
    const sourceRow = group.leftRow - 1;
    const originalRow = leftRows[sourceRow - 1]?.originalRow ?? sourceRow;
    const leftCells = leftBySourceRow.get(sourceRow) ?? [];
    onlyA.push({
      key: group.displayKey || leftCells[0] || "",
      leftRow: originalRow,
      rightRow: null,
      leftCells,
      rightCells: [],
      leftValue: leftCells.join(" | "),
      rightValue: "",
    });
  });

  addedGroups.forEach((group) => {
    const sourceRow = group.rightRow - 1;
    const originalRow = rightRows[sourceRow - 1]?.originalRow ?? sourceRow;
    const rightCells = rightBySourceRow.get(sourceRow) ?? [];
    onlyB.push({
      key: group.displayKey || rightCells[0] || "",
      leftRow: null,
      rightRow: originalRow,
      leftCells: [],
      rightCells,
      leftValue: "",
      rightValue: rightCells.join(" | "),
    });
  });

  return {
    mode: "key",
    tabs: { both, onlyA, onlyB, diff },
    summary: { both: both.length, onlyA: onlyA.length, onlyB: onlyB.length, diff: diff.length },
  };
}

export function comparePastedTables(left: readonly string[][], right: readonly string[][]): ExcelPasteCompareResult {
  const leftRows = left
    .map((cells, index) => ({ originalRow: index + 1, cells }))
    .filter((row) => !isEmptyRow(row.cells));
  const rightRows = right
    .map((cells, index) => ({ originalRow: index + 1, cells }))
    .filter((row) => !isEmptyRow(row.cells));
  const leftColumns = leftRows.reduce((maximum, row) => Math.max(maximum, row.cells.length), 0);
  const rightColumns = rightRows.reduce((maximum, row) => Math.max(maximum, row.cells.length), 0);
  if (leftColumns <= 1 && rightColumns <= 1) return compareSingleColumn(leftRows, rightRows);
  return compareKeyMode(leftRows, rightRows);
}

export function pasteTabSheetName(tab: ExcelPasteCompareTab, language: "ko" | "en"): string {
  if (language === "en") {
    if (tab === "both") return "Both";
    if (tab === "onlyA") return "Only_A";
    if (tab === "onlyB") return "Only_B";
    return "Value_Diff";
  }
  if (tab === "both") return "양쪽_모두";
  if (tab === "onlyA") return "A에만_있음";
  if (tab === "onlyB") return "B에만_있음";
  return "값_차이";
}

function tabHeaders(result: ExcelPasteCompareResult, tab: ExcelPasteCompareTab, language: "ko" | "en"): string[] {
  if (result.mode === "single-column") {
    return language === "en" ? ["Value", "A row", "B row"] : ["값", "A 행", "B 행"];
  }
  if (tab === "diff") {
    return language === "en"
      ? ["Key", "Column", "A value", "B value", "Difference (B - A)", "Change rate", "A row", "B row"]
      : ["키", "열", "A 값", "B 값", "차이 (B − A)", "증감률", "A 행", "B 행"];
  }
  return language === "en"
    ? ["Key", "A value", "B value", "A row", "B row"]
    : ["키", "A 값", "B 값", "A 행", "B 행"];
}

function tabRowValues(result: ExcelPasteCompareResult, tab: ExcelPasteCompareTab, row: ExcelPasteCompareRow, language: "ko" | "en"): string[] {
  if (result.mode === "single-column") {
    return [row.key, row.leftRow === null ? "" : String(row.leftRow), row.rightRow === null ? "" : String(row.rightRow)];
  }
  if (tab === "diff") {
    return [
      row.key,
      columnLetter(row.column ?? 1),
      row.leftValue,
      row.rightValue,
      row.numeric ? formatNumericDifference(row.numeric.difference) : "",
      row.numeric ? formatChangeRate(row.numeric, language) : "",
      row.leftRow === null ? "" : String(row.leftRow),
      row.rightRow === null ? "" : String(row.rightRow),
    ];
  }
  return [
    row.key,
    row.leftValue,
    row.rightValue,
    row.leftRow === null ? "" : String(row.leftRow),
    row.rightRow === null ? "" : String(row.rightRow),
  ];
}

function tsvCell(value: string): string {
  if (/[\t\r\n"]/u.test(value)) return `"${value.replace(/"/gu, "\"\"")}"`;
  return value;
}

export function buildPasteCompareTsv(result: ExcelPasteCompareResult, tab: ExcelPasteCompareTab, language: "ko" | "en"): string {
  const lines = [tabHeaders(result, tab, language).map(tsvCell).join("\t")];
  result.tabs[tab].forEach((row) => {
    lines.push(tabRowValues(result, tab, row, language).map(tsvCell).join("\t"));
  });
  return lines.join("\r\n");
}

export function buildPasteCompareSheets(result: ExcelPasteCompareResult, language: "ko" | "en"): XlsxExportSheet[] {
  return EXCEL_PASTE_TABS.map((tab) => ({
    name: pasteTabSheetName(tab, language),
    headers: tabHeaders(result, tab, language),
    rows: result.tabs[tab].map((row) => tabRowValues(result, tab, row, language)),
  }));
}

function columnLetter(column: number): string {
  let value = Math.max(1, column);
  let result = "";
  while (value > 0) {
    value -= 1;
    result = String.fromCharCode(65 + (value % 26)) + result;
    value = Math.floor(value / 26);
  }
  return result;
}
