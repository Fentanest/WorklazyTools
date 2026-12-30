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

export interface SummaryErrorScalar {
  readonly error: ExcelJS.CellErrorValue["error"];
}

export type SummaryScalar = string | number | boolean | Date | SummaryErrorScalar | null;

export interface SummaryBuildResult {
  worksheet: ExcelJS.Worksheet;
  textNumericExcludedCount: number;
  errorGroupRowExcludedCount: number;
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
const TRAILING_UNIT_PAREN_PATTERN = /(?:\s*\([^()]*\))+\s*$/u;
const KOREAN_METRIC_HEADER_SUFFIX_PATTERN = /(?:금액|대금|비용|매출|수익|수량|합계|단가|잔액|총액|원가|급여|수당|세액|가액)$/u;
const ENGLISH_METRIC_SUFFIX_TOKENS = new Set([
  "amount",
  "cost",
  "price",
  "total",
  "sales",
  "revenue",
  "fee",
  "qty",
  "quantity",
  "balance",
]);
const KOREAN_IDENTIFIER_HEADER_PATTERN = /사번|번호|코드|연도|년도|우편|전화|휴대폰|연락처|학번|순번|일련|계좌|주민|사업자|품번|식별/u;
const ENGLISH_IDENTIFIER_TOKENS = new Set([
  "id",
  "ids",
  "code",
  "no",
  "num",
  "number",
  "zip",
  "zipcode",
  "postal",
  "year",
  "yr",
  "phone",
  "tel",
  "sku",
  "serial",
  "seq",
  "idx",
  "index",
  "empno",
  "empid",
]);

function isErrorScalar(value: SummaryScalar): value is SummaryErrorScalar {
  return typeof value === "object" && value !== null && !(value instanceof Date) && "error" in value;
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
    if ("error" in record && typeof record.error === "string") {
      return { error: record.error as ExcelJS.CellErrorValue["error"] };
    }
    if ("formula" in record || "sharedFormula" in record) {
      return "result" in record ? scalarFromValue(record.result) : "";
    }
    if ("result" in record) return scalarFromValue(record.result);
    if ("text" in record && typeof record.text === "string") return record.text;
  }
  return String(value);
}

function isMergeSlaveCell(cell: ExcelJS.Cell): boolean {
  return cell.type === ExcelJS.ValueType.Merge || (cell.isMerged && cell !== cell.master);
}

function readCellScalar(cell: ExcelJS.Cell): SummaryScalar {
  if (isMergeSlaveCell(cell)) return null;
  if (cell.type === ExcelJS.ValueType.Formula) {
    return cell.result === undefined ? "" : scalarFromValue(cell.result);
  }
  return scalarFromValue(cell.value);
}

function scalarText(value: SummaryScalar): string {
  if (value === null) return "";
  if (isErrorScalar(value)) return value.error;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function groupKeyForScalar(value: SummaryScalar): string {
  if (value === null || value === "") return "blank";
  if (isErrorScalar(value)) return `error:${value.error}`;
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

function splitCamelCaseWords(chunk: string): string[] {
  return chunk
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(" ");
}

export function isIdentifierSummaryHeader(name: string): boolean {
  const normalized = String(name ?? "").normalize("NFKC").trim();
  if (!normalized) return false;
  const trimmed = normalized.replace(TRAILING_UNIT_PAREN_PATTERN, "").trim();
  if (KOREAN_METRIC_HEADER_SUFFIX_PATTERN.test(trimmed)) return false;
  const trailingLatinMatch = trimmed.match(/[A-Za-z]+$/u);
  if (trailingLatinMatch) {
    const trailingWords = splitCamelCaseWords(trailingLatinMatch[0]);
    const lastWord = trailingWords[trailingWords.length - 1];
    if (lastWord && ENGLISH_METRIC_SUFFIX_TOKENS.has(lastWord)) return false;
  }
  if (KOREAN_IDENTIFIER_HEADER_PATTERN.test(normalized)) return true;
  const latinChunks = normalized.match(/[A-Za-z]+/g);
  if (!latinChunks) return false;
  for (const chunk of latinChunks) {
    const words = splitCamelCaseWords(chunk);
    if (words.some((word) => ENGLISH_IDENTIFIER_TOKENS.has(word))) return true;
  }
  return false;
}

export function pickDefaultSummaryValueColumn(
  outputColumnNames: readonly string[],
  sourceHeaders: readonly string[],
  groupName: string | undefined,
  previewValues: ReadonlyMap<string, readonly string[]>,
): string | undefined {
  const sourceSet = new Set(sourceHeaders);
  const dataColumns = outputColumnNames.filter((name) => !sourceSet.has(name));
  const numericColumns = dataColumns.filter((name) => (previewValues.get(name) ?? []).some(
    (value) => value !== "" && Number.isFinite(Number(value)),
  ));
  if (numericColumns.length > 0) {
    return numericColumns.find((name) => name !== groupName && !isIdentifierSummaryHeader(name))
      ?? numericColumns.find((name) => !isIdentifierSummaryHeader(name))
      ?? numericColumns.find((name) => name !== groupName)
      ?? numericColumns[0];
  }
  const otherColumn = dataColumns.find((name) => name !== groupName);
  return otherColumn ?? dataColumns[0] ?? outputColumnNames[0];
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
  for (const columnNumber of groupColumnNumbers) {
    let hasNumericString = false;
    for (const row of rows) {
      const value = row.cells[columnNumber - 1] ?? null;
      if (isNumericLikeString(value)) {
        hasNumericString = true;
        break;
      }
    }
    colHasNumericString.set(columnNumber, hasNumericString);
  }

  let errorGroupRowExcludedCount = 0;
  const groups: GroupRecord[] = [];
  const groupLookup = new Map<string, GroupRecord>();
  for (const row of rows) {
    const values = groupColumnNumbers.map((columnNumber) => row.cells[columnNumber - 1] ?? null);
    if (values.some(isErrorScalar)) {
      errorGroupRowExcludedCount += 1;
      continue;
    }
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
    const groupLetters = groupColumns.map((_name, index) => columnNumberToLetters(index + 1));

    groups.forEach((group, groupIndex) => {
      const summaryRow = groupIndex + 2;
      group.values.forEach((value, index) => {
        const cell = worksheet.getCell(summaryRow, index + 1);
        if (isEmptyGroupScalar(value)) {
          cell.value = options.localize("(빈칸)", "(Blank)");
        } else if (isErrorScalar(value)) {
          cell.value = { error: value.error };
        } else {
          cell.value = value;
          if (typeof value === "string") cell.numFmt = "@";
        }
      });
      const generalCriteriaArgs = group.values.map((value, index) => {
        if (isEmptyGroupScalar(value)) return "\"\"";
        if (typeof value === "string" && needsLiteralCriteria(value)) return criteriaLiteral(value);
        return `$${groupLetters[index]}${summaryRow}`;
      });
      const criteriaPairs = groupRanges.flatMap((range, index) => [range, generalCriteriaArgs[index]]);
      const condTerms: string[] = [];
      groupRanges.forEach((range, index) => {
        const value = group.values[index];
        const cellRef = `$${groupLetters[index]}${summaryRow}`;
        if (isEmptyGroupScalar(value)) {
          condTerms.push(`IFERROR(--(${range}=""),0)`);
        } else if (typeof value === "string") {
          condTerms.push(`IFERROR(--(${range}=${cellRef}),0)`, `--ISTEXT(${range})`);
        } else if (typeof value === "number") {
          condTerms.push(`IFERROR(--(${range}=${cellRef}),0)`, `--ISNUMBER(${range})`);
        } else if (typeof value === "boolean") {
          condTerms.push(`IFERROR(--(${range}=${cellRef}),0)`);
        } else {
          condTerms.push(`IFERROR(--(${range}=${cellRef}),0)`, `--ISNUMBER(${range})`);
        }
      });
      const needsExactType = group.values.some((value, index) => {
        const columnNumber = groupColumnNumbers[index];
        if (isNumericLikeString(value)) return true;
        if (typeof value === "number") {
          return Boolean(colHasNumericString.get(columnNumber));
        }
        return false;
      });

      let summaryColumn = groupColumns.length + 1;
      for (const valueColumn of valueColumns) {
        const valueColumnNumber = headerColumn.get(valueColumn)!;
        const valueRange = rangeFor(valueColumnNumber);
        const numericValues: number[] = [];
        let firstValueError: SummaryErrorScalar | undefined;
        for (const rowNumber of group.rowIndexes) {
          const value = rows[rowNumber - 2]?.cells[valueColumnNumber - 1] ?? null;
          if (!firstValueError && isErrorScalar(value)) firstValueError = value;
          else if (isNumericValue(value)) numericValues.push(value);
        }
        const numericSum = numericValues.reduce((total, value) => total + value, 0);
        const condProduct = condTerms.join("*");
        const sumExpr = `SUMPRODUCT(IF(${condProduct},${valueRange},0))`;
        const numCountExpr = `SUMPRODUCT(${[...condTerms, `--ISNUMBER(${valueRange})`].join(",")})`;

        for (const metric of metrics) {
          let result: number | ExcelJS.CellErrorValue;
          let formula: string;
          if (needsExactType) {
            if (metric === "sum") {
              result = firstValueError ? { error: firstValueError.error } : numericSum;
              formula = sumExpr;
            } else if (metric === "average") {
              result = firstValueError
                ? { error: firstValueError.error }
                : (numericValues.length ? numericSum / numericValues.length : 0);
              formula = `IF(${numCountExpr}=0,${sumExpr},${sumExpr}/${numCountExpr})`;
            } else {
              result = group.rowIndexes.length;
              formula = `SUMPRODUCT(${condTerms.join(",")})`;
            }
          } else if (metric === "sum") {
            result = firstValueError ? { error: firstValueError.error } : numericSum;
            formula = `SUMIFS(${[valueRange, ...criteriaPairs].join(",")})`;
          } else if (metric === "average") {
            result = firstValueError
              ? { error: firstValueError.error }
              : (numericValues.length ? numericSum / numericValues.length : 0);
            formula = `IF(COUNTIFS(${[...criteriaPairs, valueRange, "\">-1E308\""].join(",")})=0,SUMIFS(${[valueRange, ...criteriaPairs].join(",")}),AVERAGEIFS(${[valueRange, ...criteriaPairs].join(",")}))`;
          } else {
            result = group.rowIndexes.length;
            formula = `COUNTIFS(${criteriaPairs.join(",")})`;
          }
          const cell = worksheet.getCell(summaryRow, summaryColumn);
          if (options.useFormulas) {
            cell.value = (needsExactType
              ? { formula, result, shareType: "array", ref: cell.address }
              : { formula, result }) as unknown as ExcelJS.CellFormulaValue;
          } else {
            cell.value = result;
          }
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
  if (errorGroupRowExcludedCount > 0) {
    lastSummaryRow += 2;
    worksheet.getCell(lastSummaryRow, 1).value = options.localize(
      `기준 열에 수식 오류(#N/A 등)가 있는 ${errorGroupRowExcludedCount}행은 요약 집계에서 제외되었습니다`,
      `${errorGroupRowExcludedCount} row(s) with formula errors (such as #N/A) in a group column were excluded from the summary.`,
    );
  }

  return {
    worksheet,
    textNumericExcludedCount,
    errorGroupRowExcludedCount,
    summaryRowCount: lastSummaryRow,
    mergedGroupCellDetected,
  };
}
