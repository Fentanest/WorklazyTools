import type {
  ExportedCell,
  ExportedTable,
  ExtractedTable,
  TableMergeMode,
  TableTransformOptions,
} from "./types.ts";

const DATE_PATTERN = /^(?:\d{4}|\d{2})[./-]\d{1,2}[./-]\d{1,2}$/;
const YEAR_MONTH_PATTERN = /^(?:19|20|21)\d{2}\.(?:0[1-9]|1[0-2])$/;
const PLAIN_NUMBER_PATTERN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const COMMA_NUMBER_PATTERN = /^(?:0|[1-9]\d{0,2})(?:,\d{3})+(?:\.\d+)?$/;
const ACCOUNTING_PATTERN = /^\((\d{1,3}(?:,\d{3})*|\d+)\)$/;
const PERCENT_PATTERN = /^(\d+(?:\.\d+)?)%$/;
const HYPHEN_NUMBER_PATTERN = /^\d+(?:-\d+)+$/;
const FORMULA_START_PATTERN = /^[=+\-@]/;
const SAFE_NEGATIVE_NUMBER_PATTERN = /^-\d+(?:\.\d+)?$/;

function hasProtectedLeadingZero(text: string): boolean {
  if (text === "0" || /^0\.\d+$/.test(text)) return false;
  return /^0\d/.test(text);
}

function isNumericLike(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (DATE_PATTERN.test(trimmed)) return false;
  if (YEAR_MONTH_PATTERN.test(trimmed)) return false;
  if (hasProtectedLeadingZero(trimmed)) return false;
  if (HYPHEN_NUMBER_PATTERN.test(trimmed)) return false;
  return PLAIN_NUMBER_PATTERN.test(trimmed)
    || COMMA_NUMBER_PATTERN.test(trimmed)
    || ACCOUNTING_PATTERN.test(trimmed)
    || PERCENT_PATTERN.test(trimmed);
}

function hasSafeNumericPrecision(numericText: string, numericValue: number): boolean {
  const digitCount = numericText.replace(/[^0-9]/g, "").length;
  if (digitCount >= 16) return false;
  return numericText.includes(".") || Number.isSafeInteger(numericValue);
}

function columnMajorityNumeric(table: ExtractedTable): boolean[] {
  const totals = Array.from({ length: table.colCount }, () => 0);
  const numeric = Array.from({ length: table.colCount }, () => 0);
  for (const cell of table.cells) {
    if (cell.row <= 0 || cell.col < 0 || cell.col >= table.colCount) continue;
    const trimmed = cell.text.trim();
    if (!trimmed) continue;
    totals[cell.col] += 1;
    if (isNumericLike(trimmed)) numeric[cell.col] += 1;
  }
  return totals.map((total, col) => total > 0 && numeric[col] / total > 0.5);
}

function percentFormat(text: string): string {
  const dot = text.indexOf(".");
  const decimals = dot >= 0 ? text.length - dot - 2 : 0;
  return decimals > 0 ? `0.${"0".repeat(decimals)}%` : "0%";
}

export function transformCellText(
  text: string,
  convertNumbers: boolean,
  columnAllowsAccountingOrPercent: boolean,
): Pick<ExportedCell, "value" | "isText" | "numFmt" | "wrapText"> {
  const raw = text ?? "";
  const trimmed = raw.trim();
  const hasNewline = /[\r\n]/.test(raw);
  const asText = {
    value: raw,
    isText: true,
    numFmt: "@",
    ...(hasNewline ? { wrapText: true } : {}),
  };
  if (!trimmed) return asText;
  if (FORMULA_START_PATTERN.test(trimmed)) {
    if (convertNumbers && SAFE_NEGATIVE_NUMBER_PATTERN.test(trimmed)) {
      const digits = trimmed.slice(1);
      if (!/^0\d/.test(digits)) {
        const numericValue = Number(trimmed);
        if (Number.isFinite(numericValue) && hasSafeNumericPrecision(trimmed, numericValue)) {
          return { value: numericValue, isText: false };
        }
      }
    }
    return asText;
  }
  if (!convertNumbers) return asText;
  if (DATE_PATTERN.test(trimmed) || YEAR_MONTH_PATTERN.test(trimmed)) return asText;
  if (hasProtectedLeadingZero(trimmed)) return asText;
  if (HYPHEN_NUMBER_PATTERN.test(trimmed)) return asText;
  const accounting = ACCOUNTING_PATTERN.exec(trimmed);
  if (accounting) {
    if (!columnAllowsAccountingOrPercent) return asText;
    const numericValue = Number(accounting[1].replace(/,/g, ""));
    if (!Number.isFinite(numericValue) || !hasSafeNumericPrecision(accounting[1], numericValue)) return asText;
    return { value: -numericValue, isText: false };
  }
  const percent = PERCENT_PATTERN.exec(trimmed);
  if (percent) {
    if (!columnAllowsAccountingOrPercent) return asText;
    const numericValue = Number(percent[1]);
    if (!Number.isFinite(numericValue) || !hasSafeNumericPrecision(percent[1], numericValue)) return asText;
    return { value: numericValue / 100, isText: false, numFmt: percentFormat(trimmed) };
  }
  if (PLAIN_NUMBER_PATTERN.test(trimmed) || COMMA_NUMBER_PATTERN.test(trimmed)) {
    const numericValue = Number(trimmed.replace(/,/g, ""));
    if (Number.isFinite(numericValue) && hasSafeNumericPrecision(trimmed, numericValue)) {
      return { value: numericValue, isText: false };
    }
  }
  return asText;
}

export function transformTable(table: ExtractedTable, options: TableTransformOptions): ExportedTable {
  const columnMajority = columnMajorityNumeric(table);
  if (options.mergeMode === "preserve") {
    const cells: ExportedCell[] = table.cells
      .map((cell) => ({
        row: Math.max(0, cell.row),
        col: Math.max(0, cell.col),
        rowSpan: Math.max(1, cell.rowSpan),
        colSpan: Math.max(1, cell.colSpan),
        ...transformCellText(cell.text, options.convertNumbers, columnMajority[cell.col] ?? false),
      }))
      .sort((left, right) => left.row - right.row || left.col - right.col);
    return { title: table.title, rowCount: table.rowCount, colCount: table.colCount, cells };
  }
  const grid: Array<Array<ExportedCell | undefined>> = Array.from({ length: table.rowCount }, () =>
    Array.from({ length: table.colCount }, () => undefined),
  );
  for (const cell of table.cells) {
    const converted = transformCellText(cell.text, options.convertNumbers, columnMajority[cell.col] ?? false);
    const rowSpan = Math.max(1, cell.rowSpan);
    const colSpan = Math.max(1, cell.colSpan);
    for (let row = cell.row; row < cell.row + rowSpan; row += 1) {
      if (row < 0 || row >= table.rowCount) continue;
      for (let col = cell.col; col < cell.col + colSpan; col += 1) {
        if (col < 0 || col >= table.colCount) continue;
        grid[row][col] = { row, col, rowSpan: 1, colSpan: 1, ...converted };
      }
    }
  }
  const cells: ExportedCell[] = [];
  for (let row = 0; row < table.rowCount; row += 1) {
    for (let col = 0; col < table.colCount; col += 1) {
      cells.push(grid[row][col] ?? { row, col, rowSpan: 1, colSpan: 1, value: "", isText: true, numFmt: "@" });
    }
  }
  return { title: table.title, rowCount: table.rowCount, colCount: table.colCount, cells };
}

export function exportedTableToRows(table: ExportedTable, mergeMode: TableMergeMode): string[][] {
  const rows = Array.from({ length: Math.max(0, table.rowCount) }, () =>
    Array.from({ length: Math.max(0, table.colCount) }, () => ""),
  );
  for (const cell of table.cells) {
    if (cell.row < 0 || cell.col < 0 || cell.row >= rows.length || cell.col >= rows[cell.row].length) continue;
    if (mergeMode === "preserve" && (cell.rowSpan > 1 || cell.colSpan > 1)) {
      rows[cell.row][cell.col] = String(cell.value);
      continue;
    }
    if (mergeMode === "preserve") {
      rows[cell.row][cell.col] = String(cell.value);
      continue;
    }
    rows[cell.row][cell.col] = String(cell.value);
  }
  return rows;
}

export function flattenCellNewlines(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/\n/g, " ");
}

function escapeDelimitedField(text: string, delimiter: string): string {
  if (text.includes(delimiter) || text.includes('"') || /[\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export interface TextExportOptions extends TableTransformOptions {
  flattenNewlinesInTextExport?: boolean;
}

export function buildCsv(table: ExtractedTable, options: TextExportOptions): string {
  const transformed = transformTable(table, options);
  const rows = exportedTableToRows(transformed, options.mergeMode);
  const lines = rows.map((row) =>
    row
      .map((cell) => {
        const value = options.flattenNewlinesInTextExport ? flattenCellNewlines(cell) : cell;
        return escapeDelimitedField(value, ",");
      })
      .join(","),
  );
  return `\uFEFF${lines.join("\r\n")}${lines.length ? "\r\n" : ""}`;
}

export function buildTsv(table: ExtractedTable, options: TextExportOptions): string {
  const transformed = transformTable(table, options);
  const rows = exportedTableToRows(transformed, options.mergeMode);
  return rows
    .map((row) =>
      row
        .map((cell) => {
          const value = options.flattenNewlinesInTextExport ? flattenCellNewlines(cell) : cell;
          return escapeDelimitedField(value, "\t");
        })
        .join("\t"),
    )
    .join("\n");
}

export function buildSelectedTsv(tables: readonly ExtractedTable[], options: TextExportOptions): string {
  return tables.map((table) => buildTsv(table, options)).join("\n\n");
}
