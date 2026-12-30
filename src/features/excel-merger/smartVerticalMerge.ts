import ExcelJS from "exceljs";

import { bakeThemeColorsInStyle, type ExcelThemePalette } from "./excelThemeColors.ts";
import {
  cloneCellValue,
  cloneData,
  columnLettersToNumber,
  columnNumberToLetters,
  getSheetBounds,
  hasCellMetadata,
  hasCellStyle,
  planKey,
  quoteSheetName,
  type SheetBounds,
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
  flattenedFormulaCount: number;
  wholeColumnFormulaCount: number;
}

interface PreparedSmartSheet {
  sheet: SmartMergeSheet;
  bounds: SheetBounds;
  headerRow: number;
  labels: string[];
  columnByKey: Map<string, number>;
  dataStart: number;
  dataRowCount: number;
  dataEnd: number;
}

interface SmartSheetContext {
  item: PreparedSmartSheet;
  plan: SheetPlan;
  columnMap: Map<number, number>;
}

interface TranslatedFormula {
  formula: string;
  flatten: boolean;
  hasWholeColumnRef: boolean;
}

const NUMERIC_TEXT_PATTERN = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?$/u;

const FORMULA_REFERENCE_PATTERN = new RegExp(
  "(?<![A-Za-z0-9_.])"
  + "(?:(?:'(?<q1Quoted>(?:[^']|'')+)'|(?<q1Plain>[A-Za-z_\\uAC00-\\uD7A3][A-Za-z0-9_.\\uAC00-\\uD7A3]*))!)?"
  + "(?:"
  + "(?<c1AbsCol>\\$?)(?<c1Col>[A-Za-z]{1,3})(?<c1AbsRow>\\$?)(?<c1Row>\\d+)"
  + "(?:\\s*:\\s*(?:(?:'(?<q2Quoted>(?:[^']|'')+)'|(?<q2Plain>[A-Za-z_\\uAC00-\\uD7A3][A-Za-z0-9_.\\uAC00-\\uD7A3]*))!)?(?<c2AbsCol>\\$?)(?<c2Col>[A-Za-z]{1,3})(?<c2AbsRow>\\$?)(?<c2Row>\\d+))?"
  + "|"
  + "(?<k1AbsCol>\\$?)(?<k1Col>[A-Za-z]{1,3})\\s*:\\s*(?:(?:'(?<q3Quoted>(?:[^']|'')+)'|(?<q3Plain>[A-Za-z_\\uAC00-\\uD7A3][A-Za-z0-9_.\\uAC00-\\uD7A3]*))!)?(?<k2AbsCol>\\$?)(?<k2Col>[A-Za-z]{1,3})"
  + ")"
  + "(?![A-Za-z0-9_(])",
  "g",
);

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

/** Pick the 1-based row within the first ten that best represents header labels. */
export function suggestHeaderRow(rows: readonly (readonly string[])[]): number {
  const limit = Math.min(10, rows.length);
  const summaries = Array.from({ length: limit }, (_, rowIndex) => {
    const cells = (rows[rowIndex] ?? [])
      .map((cell) => String(cell ?? "").trim())
      .filter((cell) => cell.length > 0);
    if (!cells.length) return undefined;
    const textCells = cells.filter((cell) => !NUMERIC_TEXT_PATTERN.test(cell));
    const textCount = textCells.length;
    const distinctTextCount = new Set(textCells.map((cell) => normalizeHeaderName(cell))).size;
    const distinctCount = new Set(cells).size;
    return {
      rowIndex,
      cells,
      textCount,
      distinctTextCount,
      distinctCount,
      ratio: textCount / cells.length,
    };
  });
  const hasMultiColumnRow = summaries.some((summary) => summary && summary.distinctCount >= 2);
  let best: NonNullable<(typeof summaries)[number]> | undefined;
  let bestTier = -1;
  let bestRatio = -1;
  let bestDistinctText = -1;
  let bestCellCount = -1;
  for (const summary of summaries) {
    if (!summary) continue;
    const tier = hasMultiColumnRow && summary.distinctTextCount >= 2 ? 1 : 0;
    const better = tier > bestTier
      || (tier === bestTier && summary.ratio > bestRatio)
      || (tier === bestTier && summary.ratio === bestRatio && summary.distinctTextCount > bestDistinctText)
      || (tier === bestTier && summary.ratio === bestRatio && summary.distinctTextCount === bestDistinctText && summary.cells.length > bestCellCount);
    if (better) {
      best = summary;
      bestTier = tier;
      bestRatio = summary.ratio;
      bestDistinctText = summary.distinctTextCount;
      bestCellCount = summary.cells.length;
    }
  }
  return best ? best.rowIndex + 1 : 1;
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
    if ("error" in record && typeof record.error === "string") return record.error;
    if ("formula" in record || "sharedFormula" in record) {
      return "result" in record ? cellValueToText(record.result as ExcelJS.CellValue) : "";
    }
    if ("result" in record) return cellValueToText(record.result as ExcelJS.CellValue);
    if ("text" in record && typeof record.text === "string") return record.text;
    if ("error" in record) return String(record.error);
  }
  return String(value);
}

function isMergeSlaveCell(cell: ExcelJS.Cell): boolean {
  return cell.type === ExcelJS.ValueType.Merge || (cell.isMerged && cell !== cell.master);
}

function readCellPreviewText(cell: ExcelJS.Cell): string {
  if (isMergeSlaveCell(cell)) return "";
  if (cell.type === ExcelJS.ValueType.Formula) {
    return cell.result === undefined ? "" : cellValueToText(cell.result as ExcelJS.CellValue);
  }
  return cellValueToText(cell.value);
}

export function extractHeaderLabels(worksheet: ExcelJS.Worksheet, headerRow: number, columnCount: number): string[] {
  const labels: string[] = [];
  for (let column = 1; column <= columnCount; column += 1) {
    const cell = worksheet.getCell(headerRow, column);
    labels.push(readCellPreviewText(cell).trim());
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
      const cell = worksheet.getCell(row, column);
      values.push(readCellPreviewText(cell).trim());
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

function parseMergeRange(range: string) {
  const match = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/i.exec(range.trim());
  if (!match) return undefined;
  return {
    s: { r: Number(match[2]), c: columnLettersToNumber(match[1].toUpperCase()) },
    e: { r: Number(match[4]), c: columnLettersToNumber(match[3].toUpperCase()) },
  };
}

function findLastDataRow(worksheet: ExcelJS.Worksheet, startRow: number, endRow: number, columnCount: number): number {
  let lastRow = startRow - 1;
  for (let row = endRow; row >= startRow; row -= 1) {
    let hasContent = false;
    for (let column = 1; column <= columnCount; column += 1) {
      const cell = worksheet.getCell(row, column);
      if (cellHasContent(cell.value) || hasCellMetadata(cell)) { hasContent = true; break; }
    }
    if (hasContent) { lastRow = row; break; }
  }
  for (const mergeRange of worksheet.model.merges || []) {
    const merge = parseMergeRange(mergeRange);
    if (!merge) continue;
    if (merge.s.r < startRow || merge.s.r > endRow) continue;
    const master = worksheet.getCell(merge.s.r, merge.s.c);
    if (cellHasContent(master.value) || hasCellMetadata(master)) {
      lastRow = Math.max(lastRow, Math.min(merge.e.r, endRow));
    }
  }
  return lastRow;
}

function findContext(lookup: Map<string, SmartSheetContext>, current: SmartSheetContext, sheetName: string): SmartSheetContext | undefined {
  const exact = lookup.get(planKey(current.plan.fileIndex, sheetName));
  if (exact) return exact;
  for (const context of lookup.values()) {
    if (context.plan.fileIndex === current.plan.fileIndex && context.item.sheet.sheetName.toLowerCase() === sheetName.toLowerCase()) return context;
  }
  return undefined;
}

function mapRow(row: number, context: SmartSheetContext): number | undefined {
  if (row === context.item.headerRow) return 1;
  if (context.item.dataRowCount > 0 && row >= context.item.dataStart && row <= context.item.dataEnd) return row + context.plan.rowOffset;
  return undefined;
}

function mapConsecutiveColumns(columnMap: Map<number, number>, c1: number, c2: number): number[] | undefined {
  const minC = Math.min(c1, c2);
  const maxC = Math.max(c1, c2);
  const mapped: number[] = [];
  for (let column = minC; column <= maxC; column += 1) {
    const target = columnMap.get(column);
    if (target === undefined) return undefined;
    mapped.push(target);
  }
  for (let index = 1; index < mapped.length; index += 1) {
    if (mapped[index] !== mapped[0] + index) return undefined;
  }
  return mapped;
}

function translateSmartFormula(
  formula: string,
  current: SmartSheetContext,
  lookup: Map<string, SmartSheetContext>,
  options: Pick<SmartMergeOptions, "warnings" | "localize">,
): TranslatedFormula {
  const parts = formula.split(/("(?:[^"]|"")*")/g);
  let flatten = false;
  let sawWholeColumnRef = false;
  const translated = parts.map((part, index) => {
    if (index % 2 === 1) return part;
    return part.replace(FORMULA_REFERENCE_PATTERN, (match, ...rest: unknown[]) => {
      const groups = rest[rest.length - 1] as Record<string, string | undefined>;
      const sheet1 = (groups.q1Quoted ?? groups.q1Plain)?.replace(/''/g, "'");
      const sheet2 = (groups.q2Quoted ?? groups.q2Plain ?? groups.q3Quoted ?? groups.q3Plain)?.replace(/''/g, "'");
      let context1 = current;
      if (sheet1) {
        const found = findContext(lookup, current, sheet1);
        if (!found) {
          options.warnings.add(options.localize(`병합에서 제외된 '${sheet1}' 시트를 참조하는 수식은 원래 참조를 유지했습니다.`, `A formula referencing excluded sheet '${sheet1}' kept its original reference.`));
          return match;
        }
        context1 = found;
      }
      let context2 = context1;
      if (sheet2) {
        const found = findContext(lookup, current, sheet2);
        if (!found) {
          options.warnings.add(options.localize(`병합에서 제외된 '${sheet2}' 시트를 참조하는 수식은 원래 참조를 유지했습니다.`, `A formula referencing excluded sheet '${sheet2}' kept its original reference.`));
          return match;
        }
        context2 = found;
      }
      const outputQualifier = (context: SmartSheetContext, explicitSheet?: string) => explicitSheet ? `${quoteSheetName(context.plan.target.name)}!` : "";
      if (groups.c1Col !== undefined) {
        if (groups.c2Col !== undefined) {
          if (context1 !== context2) { flatten = true; return match; }
          const c1 = columnLettersToNumber(groups.c1Col.toUpperCase());
          const c2 = columnLettersToNumber(groups.c2Col.toUpperCase());
          const mapped = mapConsecutiveColumns(context1.columnMap, c1, c2);
          if (!mapped) { flatten = true; return match; }
          const row1 = mapRow(Number(groups.c1Row), context1);
          const row2 = mapRow(Number(groups.c2Row), context2);
          const outC1 = context1.columnMap.get(c1);
          const outC2 = context1.columnMap.get(c2);
          if (row1 === undefined || row2 === undefined || outC1 === undefined || outC2 === undefined) { flatten = true; return match; }
          return `${outputQualifier(context1, sheet1)}${groups.c1AbsCol}${columnNumberToLetters(outC1)}${groups.c1AbsRow}${row1}:${outputQualifier(context2, sheet2)}${groups.c2AbsCol}${columnNumberToLetters(outC2)}${groups.c2AbsRow}${row2}`;
        }
        const row = mapRow(Number(groups.c1Row), context1);
        const outCol = context1.columnMap.get(columnLettersToNumber(groups.c1Col.toUpperCase()));
        if (row === undefined || outCol === undefined) { flatten = true; return match; }
        return `${outputQualifier(context1, sheet1)}${groups.c1AbsCol}${columnNumberToLetters(outCol)}${groups.c1AbsRow}${row}`;
      }
      if (groups.k1Col !== undefined && groups.k2Col !== undefined) {
        if (context1 !== context2) { flatten = true; return match; }
        const c1 = columnLettersToNumber(groups.k1Col.toUpperCase());
        const c2 = columnLettersToNumber(groups.k2Col.toUpperCase());
        const mapped = mapConsecutiveColumns(context1.columnMap, c1, c2);
        const outC1 = context1.columnMap.get(c1);
        const outC2 = context1.columnMap.get(c2);
        if (!mapped || outC1 === undefined || outC2 === undefined) { flatten = true; return match; }
        sawWholeColumnRef = true;
        return `${outputQualifier(context1, sheet1)}${groups.k1AbsCol}${columnNumberToLetters(outC1)}:${outputQualifier(context2, sheet2)}${groups.k2AbsCol}${columnNumberToLetters(outC2)}`;
      }
      flatten = true;
      return match;
    });
  }).join("");
  return { formula: translated, flatten, hasWholeColumnRef: !flatten && sawWholeColumnRef };
}

function writeSmartCell(
  source: ExcelJS.Cell,
  target: ExcelJS.Cell,
  current: SmartSheetContext,
  lookup: Map<string, SmartSheetContext>,
  warnings: Set<string>,
  localize: (ko: string, en: string) => string,
): { flattened: boolean; hasWholeColumnRef: boolean } {
  let flattened = false;
  let hasWholeColumnRef = false;
  if (!isMergeSlaveCell(source)) {
    if (source.type === ExcelJS.ValueType.Formula) {
      if (!current.plan.retention.formulas) {
        target.value = cloneCellValue(source.result ?? source.text ?? null);
        if (source.result === undefined || source.result === null) {
          warnings.add(localize("저장된 계산 결과가 없는 수식은 빈 값으로 복사될 수 있습니다.", "Formulas without a stored calculation result may be copied as blank values."));
        }
      } else {
        const translated = translateSmartFormula(source.formula, current, lookup, { warnings, localize });
        if (translated.flatten) {
          target.value = cloneCellValue(source.result ?? null);
          flattened = true;
          if (source.result === undefined || source.result === null) {
            warnings.add(localize("저장된 계산 결과가 없는 수식은 빈 값으로 복사될 수 있습니다.", "Formulas without a stored calculation result may be copied as blank values."));
          }
        } else {
          hasWholeColumnRef = translated.hasWholeColumnRef;
          target.value = {
            formula: translated.formula,
            result: cloneCellValue(source.result),
          } as ExcelJS.CellFormulaValue;
        }
      }
    } else {
      target.value = cloneCellValue(source.value);
    }
  }

  if (current.plan.retention.formatting && source.style && Object.keys(source.style).length) {
    const cached = current.plan.styleCache?.get(source.style);
    if (cached) target.style = cached;
    else {
      const style = bakeThemeColorsInStyle(cloneData(source.style), current.plan.themePalette);
      current.plan.styleCache?.set(source.style, style);
      target.style = style;
    }
  }
  if (source.dataValidation && Object.keys(source.dataValidation).length) target.dataValidation = cloneData(source.dataValidation);
  if (source.note) target.note = cloneData(source.note);
  if (source.protection) target.protection = cloneData(source.protection);
  return { flattened, hasWholeColumnRef };
}

export function mergeVerticalHeaderSheets(
  workbook: ExcelJS.Workbook,
  sheets: readonly SmartMergeSheet[],
  options: SmartMergeOptions,
): SmartMergeOutput {
  const prepared: PreparedSmartSheet[] = sheets.map((sheet) => {
    const bounds = getSheetBounds(sheet.worksheet, options.trimEmptyEdges, sheet.retention.formatting);
    const headerRow = Math.min(Math.max(1, Math.floor(sheet.headerRow || 1)), Math.max(1, bounds.rows));
    const labels = extractHeaderLabels(sheet.worksheet, headerRow, bounds.columns);
    const headerColumns = buildHeaderColumns(labels);
    const columnByKey = new Map(headerColumns.map((column) => [column.key, column.position]));
    const dataStart = headerRow + 1;
    const lastRow = bounds.columns > 0 ? findLastDataRow(sheet.worksheet, dataStart, bounds.rows, bounds.columns) : dataStart - 1;
    const dataRowCount = Math.max(0, lastRow - dataStart + 1);
    return {
      sheet,
      bounds,
      headerRow,
      labels,
      columnByKey,
      dataStart,
      dataRowCount,
      dataEnd: dataStart + dataRowCount - 1,
    };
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
  const contexts: SmartSheetContext[] = prepared.map((item) => {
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
    const columnMap = new Map<number, number>();
    selectedColumns.forEach((column, index) => {
      const sourcePosition = item.columnByKey.get(column.key);
      if (sourcePosition !== undefined) columnMap.set(sourcePosition + 1, sourceColumnCount + index + 1);
    });
    nextOutputRow += item.dataRowCount;
    return { item, plan, columnMap };
  });
  const contextLookup = new Map<string, SmartSheetContext>();
  contexts.forEach((context) => contextLookup.set(planKey(context.plan.fileIndex, context.item.sheet.sheetName), context));

  let dataRowCount = 0;
  let flattenedFormulaCount = 0;
  let wholeColumnFormulaCount = 0;
  for (const context of contexts) {
    const { item, plan, columnMap } = context;
    if (!item.dataRowCount) continue;
    for (let sourceRow = item.dataStart; sourceRow <= item.dataEnd; sourceRow += 1) {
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
        const written = writeSmartCell(sourceCell, targetCell, context, contextLookup, options.warnings, options.localize);
        if (written.flattened) flattenedFormulaCount += 1;
        if (written.hasWholeColumnRef) wholeColumnFormulaCount += 1;
      });
      dataRowCount += 1;
    }

    if (plan.retention.formatting) {
      for (const mergeRange of item.sheet.worksheet.model.merges || []) {
        const merge = parseMergeRange(mergeRange);
        if (!merge) continue;
        if (merge.s.r < item.dataStart || merge.s.r > item.dataEnd) continue;
        const targetR1 = merge.s.r + plan.rowOffset;
        const targetR2 = Math.min(merge.e.r, item.dataEnd) + plan.rowOffset;
        const mapped: number[] = [];
        let valid = true;
        for (let column = merge.s.c; column <= merge.e.c; column += 1) {
          const out = columnMap.get(column);
          if (out === undefined) { valid = false; break; }
          mapped.push(out);
        }
        if (!valid || !mapped.length) continue;
        for (let index = 1; index < mapped.length; index += 1) {
          if (mapped[index] !== mapped[0] + index) { valid = false; break; }
        }
        if (!valid) continue;
        const outC1 = mapped[0];
        const outC2 = mapped[mapped.length - 1];
        if (targetR1 < targetR2 || outC1 < outC2) worksheet.mergeCells(targetR1, outC1, targetR2, outC2);
      }
    }
  }

  if (flattenedFormulaCount > 0) {
    options.warnings.add(options.localize(
      `선택 제외·열 순서 변경으로 수식 ${flattenedFormulaCount}칸은 계산된 값으로 저장되었습니다`,
      `${flattenedFormulaCount} formula cell(s) were saved as calculated values because referenced columns were excluded or reordered.`,
    ));
  }
  if (wholeColumnFormulaCount > 0) {
    options.warnings.add(options.localize(
      `전체 열 참조(예: B:B)가 포함된 수식 ${wholeColumnFormulaCount}칸은 병합된 전체 데이터를 기준으로 재계산됩니다`,
      `${wholeColumnFormulaCount} formula cell(s) with whole-column references (e.g., B:B) will recalculate across the entire merged dataset.`,
    ));
  }

  return { worksheet, schema, headers, dataRowCount, flattenedFormulaCount, wholeColumnFormulaCount };
}

export function outputColumnLetters(headers: readonly string[]): Record<string, string> {
  const letters: Record<string, string> = {};
  headers.forEach((header, index) => {
    if (!(header in letters)) letters[header] = columnNumberToLetters(index + 1);
  });
  return letters;
}
