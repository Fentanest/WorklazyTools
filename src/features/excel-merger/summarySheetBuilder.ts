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
}

const NUMERIC_TEXT_PATTERN = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?$/u;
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

function readCellScalar(cell: ExcelJS.Cell): SummaryScalar {
  return scalarFromValue(cell.value);
}

function scalarText(value: SummaryScalar): string {
  if (value === null) return "";
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function scalarKey(value: SummaryScalar): string {
  if (value === null) return "";
  if (value instanceof Date) return `date:${value.getTime()}`;
  if (typeof value === "number") return `number:${value}`;
  if (typeof value === "boolean") return `boolean:${value}`;
  return `string:${value}`;
}

function isNumericText(value: SummaryScalar): boolean {
  if (typeof value !== "string") return false;
  const text = value.trim();
  return text.length > 0 && NUMERIC_TEXT_PATTERN.test(text);
}

function isNumericValue(value: SummaryScalar): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isEmptyScalar(value: SummaryScalar): boolean {
  return value === null || (typeof value === "string" && value.trim() === "");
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
      if (!isEmptyScalar(readCellScalar(dataSheet.getCell(row, column)))) { hasValue = true; break; }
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
  const groups: GroupRecord[] = [];
  const groupLookup = new Map<string, GroupRecord>();
  for (const row of rows) {
    const keys = groupColumnNumbers.map((columnNumber) => scalarKey(row.cells[columnNumber - 1] ?? null));
    const combined = keys.join("\u001f");
    let group = groupLookup.get(combined);
    if (!group) {
      group = {
        values: groupColumnNumbers.map((columnNumber) => row.cells[columnNumber - 1] ?? null),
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
        worksheet.getCell(summaryRow, index + 1).value = value;
      });
      const criteria = groupLetters.map((letter) => `$${letter}${summaryRow}`);
      const criteriaPairs: string[] = [];
      groupRanges.forEach((range, index) => {
        criteriaPairs.push(range, criteria[index]);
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
          let result: number;
          let formula: string;
          if (metric === "sum") {
            result = numericValues.reduce((total, value) => total + value, 0);
            formula = `SUMIFS(${[valueRange, ...criteriaPairs].join(",")})`;
          } else if (metric === "average") {
            result = numericValues.length ? numericValues.reduce((total, value) => total + value, 0) / numericValues.length : 0;
            formula = `AVERAGEIFS(${[valueRange, ...criteriaPairs].join(",")})`;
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

  return {
    worksheet,
    textNumericExcludedCount,
    summaryRowCount: lastSummaryRow,
  };
}
