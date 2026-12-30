import ExcelJS from "exceljs";

import { bakeThemeColorsInStyle, type ExcelThemePalette } from "./excelThemeColors.ts";
import { translateFormula } from "./excelSheetCopy.ts";
import {
  cloneCellValue,
  cloneData,
  columnNumberToLetters,
  getSheetBounds,
  hasCellMetadata,
  hasCellStyle,
  planKey,
  type SheetPlan,
} from "./excelWorkerHelpers.ts";
import type { ExcelRetentionOptions } from "./types.ts";

export interface HeaderColumn {
  key: string;
  name: string;
  norm: string;
  position: number;
}

export interface HeaderSheetInput {
  fileName: string;
  sheetName: string;
  headers: string[];
}

export interface UnionColumn extends HeaderColumn {
  firstFileIndex: number;
  firstSheetName: string;
}

export interface HeaderDiffReport {
  fileIndex: number;
  fileName: string;
  sheetName: string;
  missing: string[];
  extra: string[];
}

export interface UnionSchema {
  columns: UnionColumn[];
  reports: HeaderDiffReport[];
}

export interface SmartMergeSheet {
  fileIndex: number;
  fileName: string;
  sheetName: string;
  worksheet: ExcelJS.Worksheet;
  headerRow: number;
  retention: ExcelRetentionOptions;
  themePalette?: ExcelThemePalette;
  styleCache?: WeakMap<object, Partial<ExcelJS.Style>>;
}

export interface SmartMergeOptions {
  trimEmptyEdges: boolean;
  includeSourceFile: boolean;
  includeSourceSheet: boolean;
  selectedColumns?: string[];
  sourceFileHeader: string;
  sourceSheetHeader: string;
  dataSheetName: string;
  warnings: Set<string>;
  localize: (ko: string, en: string) => string;
}

export interface SmartMergeOutput {
  worksheet: ExcelJS.Worksheet;
  schema: UnionSchema;
  headers: string[];
  dataRowCount: number;
}

const NUMERIC_TEXT_PATTERN = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?$/u;

/** NFKC-normalize, remove all whitespace including line breaks, and lowercase Latin letters. */
export function normalizeHeaderName(value: string): string {
  return String(value ?? "").normalize("NFKC").replace(/\s+/gu, "").toLowerCase();
}

export function buildHeaderColumns(labels: readonly string[]): HeaderColumn[] {
  const occurrences = new Map<string, number>();
  return labels.map((rawLabel, position) => {
    const trimmed = String(rawLabel ?? "").trim();
    const norm = normalizeHeaderName(trimmed);
    if (!norm) {
      return {
        key: `blank#${position + 1}`,
        name: trimmed || `Column ${position + 1}`,
        norm: "",
        position,
      };
    }
    const occurrence = (occurrences.get(norm) ?? 0) + 1;
    occurrences.set(norm, occurrence);
    const name = occurrence === 1 ? trimmed : `${trimmed} (${occurrence})`;
    return {
      key: `${norm}#${occurrence}`,
      name,
      norm,
      position,
    };
  });
}

export function buildUnionSchema(sheets: readonly HeaderSheetInput[]): UnionSchema {
  if (!sheets.length) return { columns: [], reports: [] };
  const sheetColumns = sheets.map((sheet) => buildHeaderColumns(sheet.headers));
  const encountered = new Set<string>();
  const columns: UnionColumn[] = [];

  sheetColumns.forEach((headers, fileIndex) => {
    const sheet = sheets[fileIndex];
    headers.forEach((header) => {
      if (encountered.has(header.key)) return;
      encountered.add(header.key);
      columns.push({
        ...header,
        firstFileIndex: fileIndex,
        firstSheetName: sheet.sheetName,
      });
    });
  });

  const baselineKeys = new Set(sheetColumns[0].map((column) => column.key));
  const reports: HeaderDiffReport[] = sheets.map((sheet, fileIndex) => {
    const keys = new Set(sheetColumns[fileIndex].map((column) => column.key));
    const missing = columns.filter((column) => !keys.has(column.key)).map((column) => column.name);
    const extra = sheetColumns[fileIndex]
      .filter((column) => !baselineKeys.has(column.key))
      .map((column) => column.name);
    return {
      fileIndex,
      fileName: sheet.fileName,
      sheetName: sheet.sheetName,
      missing,
      extra,
    };
  });

  return { columns, reports };
}

export function selectUnionColumns(columns: readonly UnionColumn[], selectedKeys?: readonly string[]): UnionColumn[] {
  if (selectedKeys === undefined) return [...columns];
  const selected = new Set(selectedKeys);
  return columns.filter((column) => selected.has(column.key));
}

/** Pick the 1-based row within the first ten with the highest text ratio. */
export function suggestHeaderRow(rows: readonly (readonly string[])[]): number {
  const limit = Math.min(10, rows.length);
  let bestRow = 1;
  let bestRatio = -1;
  let bestCount = -1;
  for (let rowIndex = 0; rowIndex < limit; rowIndex += 1) {
    const cells = (rows[rowIndex] ?? [])
      .map((cell) => String(cell ?? "").trim())
      .filter((cell) => cell.length > 0);
    if (!cells.length) continue;
    const textCount = cells.filter((cell) => !NUMERIC_TEXT_PATTERN.test(cell)).length;
    const ratio = textCount / cells.length;
    if (ratio > bestRatio || (ratio === bestRatio && cells.length > bestCount)) {
      bestRow = rowIndex + 1;
      bestRatio = ratio;
      bestCount = cells.length;
    }
  }
  return bestRow;
}

export function cellValueToText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    const record = value as unknown as Record<string, unknown>;
    if (Array.isArray(record.richText)) {
      return (record.richText as Array<{ text?: string }>).map((part) => part.text ?? "").join("");
    }
    if ("result" in record) return cellValueToText(record.result as ExcelJS.CellValue);
    if ("text" in record && typeof record.text === "string") return record.text;
    if ("error" in record) return String(record.error);
  }
  return String(value);
}

export function extractHeaderLabels(worksheet: ExcelJS.Worksheet, headerRow: number, columnCount: number): string[] {
  const labels: string[] = [];
  for (let column = 1; column <= columnCount; column += 1) {
    labels.push(cellValueToText(worksheet.getCell(headerRow, column).value).trim());
  }
  return labels;
}

export function sheetPreviewRows(worksheet: ExcelJS.Worksheet, limit = 10): string[][] {
  const rowCount = Math.min(limit, Math.max(1, worksheet.rowCount));
  const columnCount = worksheet.columnCount;
  const rows: string[][] = [];
  for (let row = 1; row <= rowCount; row += 1) {
    const values: string[] = [];
    for (let column = 1; column <= columnCount; column += 1) {
      values.push(cellValueToText(worksheet.getCell(row, column).value).trim());
    }
    rows.push(values);
  }
  return rows;
}

function cellHasContent(value: ExcelJS.CellValue): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (typeof value === "object" && !(value instanceof Date)) {
    const record = value as unknown as Record<string, unknown>;
    if ("formula" in record || "sharedFormula" in record) return true;
    if ("richText" in record) return cellValueToText(value).trim().length > 0;
    if ("result" in record) return cellHasContent(record.result as ExcelJS.CellValue);
    if ("text" in record) return cellValueToText(value).trim().length > 0;
  }
  return true;
}

function findLastDataRow(worksheet: ExcelJS.Worksheet, startRow: number, endRow: number, columnCount: number): number {
  for (let row = endRow; row >= startRow; row -= 1) {
    for (let column = 1; column <= columnCount; column += 1) {
      const cell = worksheet.getCell(row, column);
      if (cellHasContent(cell.value) || hasCellMetadata(cell)) return row;
    }
  }
  return startRow - 1;
}

function writeSmartCell(
  source: ExcelJS.Cell,
  target: ExcelJS.Cell,
  plan: SheetPlan,
  planLookup: Map<string, SheetPlan>,
  warnings: Set<string>,
  localize: (ko: string, en: string) => string,
) {
  if (source.type === ExcelJS.ValueType.Formula) {
    if (!plan.retention.formulas) {
      target.value = cloneCellValue(source.result ?? source.text ?? null);
      if (source.result === undefined || source.result === null) {
        warnings.add(localize("저장된 계산 결과가 없는 수식은 빈 값으로 복사될 수 있습니다.", "Formulas without a stored calculation result may be copied as blank values."));
      }
    } else {
      target.value = {
        formula: translateFormula(source.formula, plan, planLookup, "vertical", (sheetName) => warnings.add(localize(`병합에서 제외된 '${sheetName}' 시트를 참조하는 수식은 원래 참조를 유지했습니다.`, `A formula referencing excluded sheet '${sheetName}' kept its original reference.`))),
        result: cloneCellValue(source.result),
      } as ExcelJS.CellFormulaValue;
    }
  } else {
    target.value = cloneCellValue(source.value);
  }

  if (plan.retention.formatting && source.style && Object.keys(source.style).length) {
    const cached = plan.styleCache?.get(source.style);
    if (cached) target.style = cached;
    else {
      const style = bakeThemeColorsInStyle(cloneData(source.style), plan.themePalette);
      plan.styleCache?.set(source.style, style);
      target.style = style;
    }
  }
  if (source.dataValidation && Object.keys(source.dataValidation).length) target.dataValidation = cloneData(source.dataValidation);
  if (source.note) target.note = cloneData(source.note);
  if (source.protection) target.protection = cloneData(source.protection);
}

export function mergeVerticalHeaderSheets(
  workbook: ExcelJS.Workbook,
  sheets: readonly SmartMergeSheet[],
  options: SmartMergeOptions,
): SmartMergeOutput {
  const prepared = sheets.map((sheet) => {
    const bounds = getSheetBounds(sheet.worksheet, options.trimEmptyEdges, sheet.retention.formatting);
    const headerRow = Math.min(Math.max(1, Math.floor(sheet.headerRow || 1)), Math.max(1, bounds.rows));
    const labels = extractHeaderLabels(sheet.worksheet, headerRow, bounds.columns);
    const headerColumns = buildHeaderColumns(labels);
    const columnByKey = new Map(headerColumns.map((column) => [column.key, column.position]));
    const dataStart = headerRow + 1;
    const lastRow = bounds.columns > 0 ? findLastDataRow(sheet.worksheet, dataStart, bounds.rows, bounds.columns) : dataStart - 1;
    const dataRowCount = Math.max(0, lastRow - dataStart + 1);
    return { sheet, bounds, headerRow, labels, columnByKey, dataStart, dataRowCount };
  });

  const schema = buildUnionSchema(prepared.map((item) => ({
    fileName: item.sheet.fileName,
    sheetName: item.sheet.sheetName,
    headers: item.labels,
  })));
  const selectedColumns = selectUnionColumns(schema.columns, options.selectedColumns);
  const headers: string[] = [];
  if (options.includeSourceFile) headers.push(options.sourceFileHeader);
  if (options.includeSourceSheet) headers.push(options.sourceSheetHeader);
  selectedColumns.forEach((column) => headers.push(column.name));
  const sourceColumnCount = (options.includeSourceFile ? 1 : 0) + (options.includeSourceSheet ? 1 : 0);

  const worksheet = workbook.addWorksheet(options.dataSheetName);
  headers.forEach((header, index) => {
    worksheet.getCell(1, index + 1).value = header;
  });

  let nextOutputRow = 2;
  const planLookup = new Map<string, SheetPlan>();
  const plans = prepared.map((item) => {
    const shift = nextOutputRow - item.dataStart;
    const bounds = { rows: item.dataRowCount, columns: item.bounds.columns };
    const plan: SheetPlan = {
      fileIndex: item.sheet.fileIndex,
      source: item.sheet.worksheet,
      target: worksheet,
      rowOffset: shift,
      columnOffset: 0,
      bounds,
      skipRows: 0,
      retention: item.sheet.retention,
      themePalette: item.sheet.themePalette,
      styleCache: item.sheet.styleCache ?? new WeakMap<object, Partial<ExcelJS.Style>>(),
    };
    planLookup.set(planKey(item.sheet.fileIndex, item.sheet.sheetName), plan);
    nextOutputRow += item.dataRowCount;
    return { item, plan };
  });

  let dataRowCount = 0;
  for (const { item, plan } of plans) {
    if (!item.dataRowCount) continue;
    for (let sourceRow = item.dataStart; sourceRow < item.dataStart + item.dataRowCount; sourceRow += 1) {
      const targetRow = sourceRow + plan.rowOffset;
      let targetColumn = 1;
      if (options.includeSourceFile) worksheet.getCell(targetRow, targetColumn++).value = item.sheet.fileName;
      if (options.includeSourceSheet) worksheet.getCell(targetRow, targetColumn++).value = item.sheet.sheetName;

      selectedColumns.forEach((column, index) => {
        const sourcePosition = item.columnByKey.get(column.key);
        if (sourcePosition === undefined) return;
        const sourceCell = item.sheet.worksheet.getCell(sourceRow, sourcePosition + 1);
        if (!cellHasContent(sourceCell.value) && !(plan.retention.formatting && hasCellStyle(sourceCell)) && !hasCellMetadata(sourceCell)) return;
        const targetCell = worksheet.getCell(targetRow, sourceColumnCount + index + 1);
        writeSmartCell(sourceCell, targetCell, plan, planLookup, options.warnings, options.localize);
      });
      dataRowCount += 1;
    }
  }

  return { worksheet, schema, headers, dataRowCount };
}

export function outputColumnLetters(headers: readonly string[]): Record<string, string> {
  const letters: Record<string, string> = {};
  headers.forEach((header, index) => {
    if (!(header in letters)) letters[header] = columnNumberToLetters(index + 1);
  });
  return letters;
}
