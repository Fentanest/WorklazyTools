import ExcelJS from "exceljs";

import { columnNumberToLetters, quoteSheetName } from "./excelWorkerHelpers.ts";

export interface SummaryMetrics {
  sum: boolean;
  average: boolean;
  count: boolean;
}

export interface SummarySheetOptions {
  enabled: boolean;
  groupColumns: string[];
  valueColumns: string[];
  metrics: SummaryMetrics;
}

export interface BuildSummaryOptions extends SummarySheetOptions {
  useFormulas: boolean;
  dataSheetName: string;
  summarySheetName: string;
  localize: (ko: string, en: string) => string;
}

export type SummaryScalar = string | number | boolean | Date | null;

export interface SummaryBuildResult {
  worksheet: ExcelJS.Worksheet;
  textNumericExcludedCount: number;
  summaryRowCount: number;
  mergedGroupCellDetected: boolean;
}

type MetricKey = "sum" | "average" | "count";

interface DataRow {
  rowNumber: number;
  cells: SummaryScalar[];
}

interface GroupRecord {
  values: SummaryScalar[];
  keys: string[];
  rowIndexes: number[];
}

const NUMERIC_TEXT_PATTERN = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?$/u;
const NUMERIC_LIKE_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function scalarFromValue(value: unknown): SummaryScalar {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Date) return value;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (Array.isArray(record.richText)) {
      return (record.richText as Array<{ text?: string }>).map((part) => part.text ?? "").join("");
    }
    if ("result" in record) return scalarFromValue(record.result);
    if ("text" in record && typeof record.text === "string") return record.text;
    if ("error" in record) return null;
  }
  return String(value);
}

function isMergeSlaveCell(cell: ExcelJS.Cell): boolean {
  return cell.type === ExcelJS.ValueType.Merge || (cell.isMerged && cell !== cell.master);
}

function readCellScalar(cell: ExcelJS.Cell): SummaryScalar {
  if (isMergeSlaveCell(cell)) return null;
  return scalarFromValue(cell.value);
}

function scalarText(value: SummaryScalar): string {
  if (value === null) return "";
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function groupKeyForScalar(value: SummaryScalar): string {
  if (value === null || value === "") return "blank";
  if (value instanceof Date) return `date:${value.getTime()}`;
  if (typeof value === "number") return `number:${Object.is(value, -0) ? 0 : value}`;
  if (typeof value === "boolean") return `boolean:${value}`;
  return `string:${value.toLowerCase()}`;
}

function isNumericText(value: SummaryScalar): boolean {
  if (typeof value !== "string") return false;
  const text = value.trim();
  return text.length > 0 && NUMERIC_TEXT_PATTERN.test(text);
}

function isNumericLikeString(value: SummaryScalar): boolean {
  if (typeof value !== "string") return false;
  const text = value.trim();
  return text.length > 0 && NUMERIC_LIKE_PATTERN.test(text) && Number.isFinite(Number(text));
}

function isNumericValue(value: SummaryScalar): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isEmptyGroupScalar(value: SummaryScalar): boolean {
  return value === null || value === "";
}

function needsLiteralCriteria(value: string): boolean {
  return /[*?~]/.test(value) || /^[=<>]/.test(value);
}

function criteriaLiteral(value: string): string {
  const escaped = value.replace(/~/g, "~~").replace(/\*/g, "~*").replace(/\?/g, "~?");
  const prefixed = /^[=<>]/.test(escaped) ? `=${escaped}` : escaped;
  return `"${prefixed.replace(/"/g, '""')}"`;
}

function metricLabel(metric: MetricKey, localize: (ko: string, en: string) => string): string {
  if (metric === "sum") return localize("합계", "Sum");
  if (metric === "average") return localize("평균", "Average");
  return localize("건수", "Count");
}

function enabledMetrics(metrics: SummaryMetrics): MetricKey[] {
  const list: MetricKey[] = [];
  if (metrics.sum) list.push("sum");
  if (metrics.average) list.push("average");
  if (metrics.count) list.push("count");
  return list;
}

export function hasValidSummarySelection(options: Pick<SummarySheetOptions, "groupColumns" | "valueColumns" | "metrics">): boolean {
  return options.groupColumns.length > 0
    && options.valueColumns.length > 0
    && Object.values(options.metrics).some(Boolean);
}

export function buildSummaryWorksheet(
  workbook: ExcelJS.Workbook,
  dataSheet: ExcelJS.Worksheet,
  options: BuildSummaryOptions,
): SummaryBuildResult {
  const columnCount = dataSheet.columnCount;
  const headerColumn = new Map<string, number>();
  for (let column = 1; column <= columnCount; column += 1) {
    const name = scalarText(readCellScalar(dataSheet.getCell(1, column))).trim();
    if (name && !headerColumn.has(name)) headerColumn.set(name, column);
  }

  let lastDataRow = 1;
  const rowCount = dataSheet.rowCount;
  for (let row = rowCount; row >= 2; row -= 1) {
    let hasValue = false;
    for (let column = 1; column <= columnCount; column += 1) {
      if (!isEmptyGroupScalar(readCellScalar(dataSheet.getCell(row, column)))) { hasValue = true; break; }
    }
    if (hasValue) { lastDataRow = row; break; }
  }

  const groupColumns = options.groupColumns.filter((name, index, list) => headerColumn.has(name) && list.indexOf(name) === index).slice(0, 2);
  const valueColumns = options.valueColumns.filter((name, index, list) => headerColumn.has(name) && list.indexOf(name) === index);
  const metrics = enabledMetrics(options.metrics);

  const rows: DataRow[] = [];
  for (let row = 2; row <= lastDataRow; row += 1) {
    const cells: SummaryScalar[] = [];
    for (let column = 1; column <= columnCount; column += 1) cells.push(readCellScalar(dataSheet.getCell(row, column)));
    rows.push({ rowNumber: row, cells });
  }

  let textNumericExcludedCount = 0;
  const valueColumnNumbers = valueColumns.map((name) => headerColumn.get(name)!);
  for (const row of rows) {
    for (const columnNumber of valueColumnNumbers) {
      if (isNumericText(row.cells[columnNumber - 1] ?? null)) textNumericExcludedCount += 1;
    }
  }

  const groupColumnNumbers = groupColumns.map((name) => headerColumn.get(name)!);
  let mergedGroupCellDetected = false;
  for (const columnNumber of groupColumnNumbers) {
    for (let row = 2; row <= lastDataRow; row += 1) {
      if (isMergeSlaveCell(dataSheet.getCell(row, columnNumber))) {
        mergedGroupCellDetected = true;
        break;
      }
    }
    if (mergedGroupCellDetected) break;
  }

  const colHasNumericString = new Map<number, boolean>();
  const colHasNumber = new Map<number, boolean>();
  const colHasBoolean = new Map<number, boolean>();
  for (const columnNumber of groupColumnNumbers) {
    let hasNumericString = false;
    let hasNumber = false;
    let hasBoolean = false;
    for (const row of rows) {
      const value = row.cells[columnNumber - 1] ?? null;
      if (isNumericLikeString(value)) hasNumericString = true;
      else if (typeof value === "number" && Number.isFinite(value)) hasNumber = true;
      else if (typeof value === "boolean") hasBoolean = true;
    }
    colHasNumericString.set(columnNumber, hasNumericString);
    colHasNumber.set(columnNumber, hasNumber);
    colHasBoolean.set(columnNumber, hasBoolean);
  }

  const groups: GroupRecord[] = [];
  const groupLookup = new Map<string, GroupRecord>();
  for (const row of rows) {
    const values = groupColumnNumbers.map((columnNumber) => row.cells[columnNumber - 1] ?? null);
    const keys = values.map((value) => groupKeyForScalar(value));
    const combined = keys.join("\u001f");
    let group = groupLookup.get(combined);
    if (!group) {
      group = {
        values,
        keys,
        rowIndexes: [],
      };
      groupLookup.set(combined, group);
      groups.push(group);
    }
    group.rowIndexes.push(row.rowNumber);
  }

  workbook.worksheets.forEach((existing) => {
    const target = existing as unknown as { orderNo: number };
    target.orderNo = (target.orderNo ?? 0) + 1;
  });
  const worksheet = workbook.addWorksheet(options.summarySheetName);
  (worksheet as unknown as { orderNo: number }).orderNo = 0;

  const sheetRef = quoteSheetName(options.dataSheetName);
  const summaryHeaders: string[] = [...groupColumns];
  for (const valueColumn of valueColumns) {
    for (const metric of metrics) {
      summaryHeaders.push(`${valueColumn} ${metricLabel(metric, options.localize)}`);
    }
  }
  summaryHeaders.forEach((header, index) => {
    worksheet.getCell(1, index + 1).value = header;
  });

  const canBuildRows = groupColumns.length > 0 && valueColumns.length > 0 && metrics.length > 0 && lastDataRow >= 2;
  if (canBuildRows) {
    const rangeFor = (columnNumber: number) => `${sheetRef}!$${columnNumberToLetters(columnNumber)}$2:$${columnNumberToLetters(columnNumber)}$${lastDataRow}`;
    const groupRanges = groupColumnNumbers.map(rangeFor);
    const groupLetters = groupColumnNumbers.map(columnNumberToLetters);

    groups.forEach((group, groupIndex) => {
      const summaryRow = groupIndex + 2;
      group.values.forEach((value, index) => {
        const cell = worksheet.getCell(summaryRow, index + 1);
        if (isEmptyGroupScalar(value)) {
          cell.value = options.localize("(빈칸)", "(Blank)");
        } else {
          cell.value = value;
          if (typeof value === "string") cell.numFmt = "@";
        }
      });
      const generalCriteriaArgs = group.values.map((value, index) => {
        if (isEmptyGroupScalar(value)) return "\"=\"";
        if (typeof value === "string" && needsLiteralCriteria(value)) return criteriaLiteral(value);
        return `$${groupLetters[index]}${summaryRow}`;
      });
      const criteriaPairs = groupRanges.flatMap((range, index) => [range, generalCriteriaArgs[index]]);
      const condTerms: string[] = [];
      groupRanges.forEach((range, index) => {
        const value = group.values[index];
        const cellRef = `$${groupLetters[index]}${summaryRow}`;
        if (isEmptyGroupScalar(value)) {
          condTerms.push(`--(${range}="")`);
        } else if (typeof value === "string") {
          condTerms.push(`--(${range}=${cellRef})`, `--ISTEXT(${range})`);
        } else if (typeof value === "number") {
          condTerms.push(`--(${range}=${cellRef})`, `--ISNUMBER(${range})`);
        } else if (typeof value === "boolean") {
          condTerms.push(`--(${range}=${cellRef})`, `--ISLOGICAL(${range})`);
        } else {
          condTerms.push(`--(${range}=${cellRef})`, `--ISNUMBER(${range})`);
        }
      });
      const needsExactType = group.values.some((value, index) => {
        const columnNumber = groupColumnNumbers[index];
        if (isNumericLikeString(value)) return true;
        if (typeof value === "number") {
          return Boolean(colHasNumericString.get(columnNumber) || colHasBoolean.get(columnNumber));
        }
        if (typeof value === "boolean") {
          return Boolean(colHasNumber.get(columnNumber) || colHasNumericString.get(columnNumber));
        }
        return false;
      });

      let summaryColumn = groupColumns.length + 1;
      for (const valueColumn of valueColumns) {
        const valueColumnNumber = headerColumn.get(valueColumn)!;
        const valueRange = rangeFor(valueColumnNumber);
        for (const metric of metrics) {
          const numericValues: number[] = [];
          for (const rowNumber of group.rowIndexes) {
            const value = rows[rowNumber - 2]?.cells[valueColumnNumber - 1] ?? null;
            if (isNumericValue(value)) numericValues.push(value);
          }
          const numericSum = numericValues.reduce((total, value) => total + value, 0);
          let result: number;
          let formula: string;
          if (needsExactType) {
            if (metric === "sum") {
              result = numericSum;
              formula = `SUMPRODUCT(${[...condTerms, valueRange].join(",")})`;
            } else if (metric === "average") {
              result = numericValues.length ? numericSum / numericValues.length : 0;
              formula = `IFERROR(SUMPRODUCT(${[...condTerms, valueRange].join(",")})/SUMPRODUCT(${[...condTerms, `--ISNUMBER(${valueRange})`].join(",")}),0)`;
            } else {
              result = group.rowIndexes.length;
              formula = `SUMPRODUCT(${condTerms.join(",")})`;
            }
          } else if (metric === "sum") {
            result = numericSum;
            formula = `SUMIFS(${[valueRange, ...criteriaPairs].join(",")})`;
          } else if (metric === "average") {
            result = numericValues.length ? numericSum / numericValues.length : 0;
            formula = `IFERROR(AVERAGEIFS(${[valueRange, ...criteriaPairs].join(",")}),0)`;
          } else {
            result = group.rowIndexes.length;
            formula = `COUNTIFS(${criteriaPairs.join(",")})`;
          }
          const cell = worksheet.getCell(summaryRow, summaryColumn);
          if (options.useFormulas) cell.value = { formula, result } as ExcelJS.CellFormulaValue;
          else cell.value = result;
          summaryColumn += 1;
        }
      }
    });
  }

  let lastSummaryRow = Math.max(1, canBuildRows ? groups.length + 1 : 1);
  if (textNumericExcludedCount > 0) {
    lastSummaryRow += 2;
    worksheet.getCell(lastSummaryRow, 1).value = options.localize(
      `문자 형식으로 저장된 숫자 ${textNumericExcludedCount}칸은 Excel SUMIFS 규칙과 동일하게 합계에서 제외되었습니다`,
      `${textNumericExcludedCount} numeric cell(s) stored as text were excluded from the total, matching Excel SUMIFS rules.`,
    );
  }
  if (mergedGroupCellDetected) {
    lastSummaryRow += 2;
    worksheet.getCell(lastSummaryRow, 1).value = options.localize(
      "기준 열의 병합된 셀은 Excel SUMIFS 규칙에 따라 첫 행에만 값이 있고 아래 병합 칸은 빈칸으로 집계됩니다",
      "In merged cells of a group column, only the first row holds the value and lower merged cells are grouped as blank, matching Excel SUMIFS rules.",
    );
  }

  return {
    worksheet,
    textNumericExcludedCount,
    summaryRowCount: lastSummaryRow,
    mergedGroupCellDetected,
  };
}
