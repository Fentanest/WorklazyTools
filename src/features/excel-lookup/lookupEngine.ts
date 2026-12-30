import { columnIndexToLetter, type SheetCellMeta } from "../../components/spreadsheet/types.ts";
import type { XlsxExportCell, XlsxExportSheet } from "../spreadsheet-core/xlsxExportWorkerHelper.ts";
import {
  DEFAULT_LOOKUP_NORMALIZATION,
  type DuplicateKeyPolicy,
  type LookupConfig,
  type LookupExportOptions,
  type LookupNormalizationOptions,
  type LookupRawValue,
  type LookupParsedSheet,
  type LookupResult,
  type LookupSourceFormat,
  type LookupTableData,
  type LookupUnmatchedSheet,
} from "./types.ts";
import type { OoxmlLossScanResult } from "../spreadsheet-core/ooxmlLossScanner.ts";

const KEY_SEPARATOR = "\u001F";
const NUMERIC_STRING_PATTERN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u;
const COMMA_NUMERIC_STRING_PATTERN = /^-?[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/u;
const LEADING_ZERO_PATTERN = /^0+\d+$/u;
const DEFAULT_JOIN_SEPARATOR = "; ";

interface ReferenceMatchEntry {
  rowNumber: number;
  keyParts: string[];
  exactKey: string;
  displayValues: string[];
  rawValues: LookupRawValue[];
}

interface MappingPlacement {
  referenceColIndex: number;
  outputColIndex: number;
  appended: boolean;
}

const CORPORATE_DESIGNATORS_KO = ["(주)", "㈜", "주식회사", "(유)", "유한회사"];
const CORPORATE_DESIGNATORS_EN = ["Co., Ltd.", "Co.,Ltd.", "Inc.", "Inc", "Ltd.", "Ltd", "Corp.", "Corp", "LLC"];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

const KOREAN_DESIGNATOR_PATTERN = new RegExp(
  CORPORATE_DESIGNATORS_KO.map((token) => escapeRegExp(token)).join("|"),
  "gu",
);
const ENGLISH_DESIGNATOR_PATTERN = new RegExp(
  `(?<![A-Za-z])(?:${CORPORATE_DESIGNATORS_EN.map((token) => escapeRegExp(token)).sort((left, right) => right.length - left.length).join("|")})(?![A-Za-z])`,
  "giu",
);

/** Normalize one key part using only the enabled lookup options. */
export function normalizeLookupKeyPart(value: string, options: LookupNormalizationOptions = DEFAULT_LOOKUP_NORMALIZATION): string {
  let result = String(value ?? "");
  if (options.trimCollapseWhitespace) {
    result = result.trim().replace(/\s+/gu, " ");
  }
  if (options.ignoreCase) {
    result = result.toLowerCase();
  }
  if (options.stripCorporateDesignators) {
    result = result
      .replace(KOREAN_DESIGNATOR_PATTERN, " ")
      .replace(ENGLISH_DESIGNATOR_PATTERN, " ");
    result = result.replace(/\s+/gu, " ").trim();
  }
  if (options.ignoreHyphens) {
    result = result.replace(/[-–—]/gu, "");
  }
  if (options.ignoreLeadingZeros && LEADING_ZERO_PATTERN.test(result)) {
    result = result.replace(/^0+(?=\d)/u, "");
  }
  if (options.equateNumericStrings) {
    if (NUMERIC_STRING_PATTERN.test(result)) {
      result = canonicalNumericString(result);
    } else if (COMMA_NUMERIC_STRING_PATTERN.test(result)) {
      result = canonicalNumericString(result.replace(/,/gu, ""));
    }
  }
  return result;
}

function hasEmptyKeyPart(parts: readonly string[], options: LookupNormalizationOptions): boolean {
  return parts.some((part) => {
    const raw = String(part ?? "");
    if (raw.trim().length === 0) return true;
    return normalizeLookupKeyPart(raw, options).trim().length === 0;
  });
}

function canonicalNumericString(value: string): string {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/u.exec(value);
  if (!match) return value;
  const negative = match[1] === "-";
  const integerPart = match[2];
  const fractionPart = (match[3] ?? "").replace(/0+$/u, "");
  const unsigned = fractionPart.length > 0 ? `${integerPart}.${fractionPart}` : integerPart;
  if (unsigned === "0" || /^0(?:\.0*)?$/u.test(unsigned)) return "0";
  return `${negative ? "-" : ""}${unsigned}`;
}

/** Join up to three key parts with a unit separator so part boundaries cannot collide. */
export function buildCompositeKey(values: readonly string[]): string {
  return values.map((value) => String(value ?? "")).join(KEY_SEPARATOR);
}

/** Normalize each key part and combine them with the unit separator. */
export function normalizeLookupKey(
  values: readonly string[],
  options: LookupNormalizationOptions = DEFAULT_LOOKUP_NORMALIZATION,
): string {
  return buildCompositeKey(values.map((value) => normalizeLookupKeyPart(value, options)));
}

/** Pick the first row within the top ten with the most non-empty cells and the highest text ratio, 1-based. */
export function detectHeaderRow(rows: readonly (readonly string[])[]): number {
  const limit = Math.min(10, rows.length);
  let bestRow = 1;
  let bestCellCount = -1;
  let bestTextRatio = -1;
  for (let rowIndex = 0; rowIndex < limit; rowIndex += 1) {
    const cells = (rows[rowIndex] ?? [])
      .map((cell) => String(cell ?? "").trim())
      .filter((cell) => cell.length > 0);
    if (cells.length === 0) continue;
    const textCount = cells.filter((cell) => !NUMERIC_STRING_PATTERN.test(cell)).length;
    const textRatio = textCount / cells.length;
    if (cells.length > bestCellCount || (cells.length === bestCellCount && textRatio > bestTextRatio)) {
      bestRow = rowIndex + 1;
      bestCellCount = cells.length;
      bestTextRatio = textRatio;
    }
  }
  return bestRow;
}

function cellText(row: readonly string[] | undefined, columnIndex: number): string {
  return row?.[columnIndex] ?? "";
}

function cellRaw(row: readonly LookupRawValue[] | undefined, fallbackRow: readonly string[] | undefined, columnIndex: number): LookupRawValue {
  if (row && columnIndex < row.length) return row[columnIndex] ?? null;
  return cellText(fallbackRow, columnIndex);
}

function scalarDisplay(value: LookupRawValue): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function tableWidth(table: LookupTableData): number {
  let width = table.headers.length;
  for (const row of table.rows) width = Math.max(width, row.length);
  return width;
}

function tableHeaders(table: LookupTableData, width: number): string[] {
  return Array.from({ length: width }, (_, index) => {
    const header = table.headers[index];
    return header && header.length > 0 ? header : columnIndexToLetter(index);
  });
}

function dataStartIndex(table: LookupTableData): number {
  const headerRow = Number.isInteger(table.headerRow) && table.headerRow >= 1 ? table.headerRow : 1;
  return Math.min(headerRow, table.rows.length);
}

function keyDisplay(parts: readonly string[]): string {
  if (parts.length <= 1) return parts[0] ?? "";
  return parts.join(" | ");
}

function buildDuplicateSummary(
  entries: readonly ReferenceMatchEntry[],
  referenceColIndex: number | undefined,
  locale: "ko" | "en",
  keyFallbackParts?: readonly string[],
): string {
  const korean = locale === "ko";
  const shown = entries.slice(0, 3).map((entry) => {
    const value = referenceColIndex === undefined
      ? keyDisplay(entry.keyParts)
      : referenceColIndex < entry.displayValues.length
        ? entry.displayValues[referenceColIndex]
        : "";
    return korean ? `${entry.rowNumber}행=${value}` : `row ${entry.rowNumber}=${value}`;
  });
  const preview = shown.length > 0 ? `: ${shown.join(", ")}` : "";
  const fallback = shown.length === 0 && keyFallbackParts ? `: ${keyDisplay(keyFallbackParts)}` : "";
  return korean
    ? `중복 키 (${entries.length}건)${preview}${fallback}`
    : `Duplicate key (${entries.length})${preview}${fallback}`;
}

function parseNumericValue(entry: ReferenceMatchEntry, columnIndex: number): number | undefined {
  const raw = entry.rawValues[columnIndex];
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "boolean" || raw instanceof Date) return undefined;
  const text = String(entry.displayValues[columnIndex] ?? raw ?? "").trim().replace(/,/gu, "");
  if (text.length === 0) return undefined;
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/u.test(text)) return undefined;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function formatSum(value: number): string {
  const rounded = Math.round(value * 1e12) / 1e12;
  return String(rounded);
}

function normalizeConfig(config: LookupConfig): LookupConfig {
  return {
    ...config,
    normalization: { ...DEFAULT_LOOKUP_NORMALIZATION, ...config.normalization },
    joinSeparator: config.joinSeparator ?? DEFAULT_JOIN_SEPARATOR,
  };
}

/** Perform a left-join style hash join from the reference table into the target table. */
export function runLookupJoin(reference: LookupTableData, target: LookupTableData, configInput: LookupConfig): LookupResult {
  const config = normalizeConfig(configInput);
  const referenceWidth = tableWidth(reference);
  const targetWidth = tableWidth(target);
  const targetHeaders = tableHeaders(target, targetWidth);
  const referenceWidthForRows = Math.max(referenceWidth, reference.headers.length);

  const exactMap = new Map<string, ReferenceMatchEntry[]>();
  const normalizedMap = new Map<string, ReferenceMatchEntry[]>();
  const referenceDataStart = dataStartIndex(reference);

  for (let rowIndex = referenceDataStart; rowIndex < reference.rows.length; rowIndex += 1) {
    const row = reference.rows[rowIndex] ?? [];
    const displayValues = Array.from({ length: referenceWidthForRows }, (_, col) => cellText(row, col));
    const rawRow = reference.rawValues?.[rowIndex];
    const rawValues = Array.from({ length: referenceWidthForRows }, (_, col) => cellRaw(rawRow, row, col));
    const keyParts = config.referenceKeyColumns.map((col) => cellText(row, col));
    if (hasEmptyKeyPart(keyParts, config.normalization)) continue;
    const exactKey = buildCompositeKey(keyParts);
    const normalizedKey = normalizeLookupKey(keyParts, config.normalization);
    const entry: ReferenceMatchEntry = {
      rowNumber: rowIndex + 1,
      keyParts,
      exactKey,
      displayValues,
      rawValues,
    };
    const exactEntries = exactMap.get(exactKey);
    if (exactEntries) exactEntries.push(entry);
    else exactMap.set(exactKey, [entry]);
    const normalizedEntries = normalizedMap.get(normalizedKey);
    if (normalizedEntries) normalizedEntries.push(entry);
    else normalizedMap.set(normalizedKey, [entry]);
  }

  const mappings = config.returnColumns;
  const outputHeaders = [...targetHeaders];
  const placements: MappingPlacement[] = mappings.map((mapping) => {
    const targetCol = mapping.targetColIndex;
    const canUseExisting = config.writeMode !== "append-columns"
      && typeof targetCol === "number"
      && Number.isInteger(targetCol)
      && targetCol >= 0
      && targetCol < targetWidth;
    if (canUseExisting) {
      return { referenceColIndex: mapping.referenceColIndex, outputColIndex: targetCol, appended: false };
    }
    const outputColIndex = outputHeaders.length;
    outputHeaders.push(mapping.outputHeader || columnIndexToLetter(outputColIndex));
    return { referenceColIndex: mapping.referenceColIndex, outputColIndex, appended: true };
  });
  let duplicateCandidatesCol = -1;
  if (config.includeDuplicateCandidatesColumn) {
    duplicateCandidatesCol = outputHeaders.length;
    outputHeaders.push(config.locale === "ko" ? "중복 후보" : "Duplicate candidates");
  }

  const targetDataStart = dataStartIndex(target);
  const outputRows: string[][] = [];
  const outputRawRows: LookupRawValue[][] = [];
  const cellMetas: Record<string, SheetCellMeta> = {};
  const normalizedExtraMatchExamples: LookupResult["normalizedExtraMatchExamples"] = [];
  const unmatchedRowIndices: number[] = [];
  const unmatchedSheetRows: LookupRawValue[][] = [];
  const unmatchedSheetRowNumbers: number[] = [];

  let totalTargetRows = 0;
  let matchedRows = 0;
  let filledCells = 0;
  let duplicateSkippedRows = 0;
  let duplicateResolvedRows = 0;
  let unmatchedRows = 0;
  let overwrittenCells = 0;
  let sumNonNumericWarnings = 0;
  let normalizedExtraMatchCount = 0;

  for (let targetRowIndex = targetDataStart; targetRowIndex < target.rows.length; targetRowIndex += 1) {
    const dataRowIndex = totalTargetRows;
    totalTargetRows += 1;
    const targetRow = target.rows[targetRowIndex] ?? [];
    const targetRawRow = target.rawValues?.[targetRowIndex];
    const displayRow = Array.from({ length: outputHeaders.length }, (_, col) => (col < targetWidth ? cellText(targetRow, col) : ""));
    const rawRow: LookupRawValue[] = Array.from({ length: outputHeaders.length }, (_, col) => (
      col < targetWidth ? cellRaw(targetRawRow, targetRow, col) : null
    ));
    outputRows.push(displayRow);
    outputRawRows.push(rawRow);

    const targetKeyParts = config.targetKeyColumns.map((col) => cellText(targetRow, col));
    const emptyTargetKey = hasEmptyKeyPart(targetKeyParts, config.normalization);
    const exactKey = buildCompositeKey(targetKeyParts);
    const normalizedKey = normalizeLookupKey(targetKeyParts, config.normalization);
    const exactEntries = emptyTargetKey ? undefined : exactMap.get(exactKey);
    const entries = emptyTargetKey ? [] : normalizedMap.get(normalizedKey) ?? [];
    const targetRowNumber = targetRowIndex + 1;

    if ((!exactEntries || exactEntries.length === 0) && entries.length > 0) {
      normalizedExtraMatchCount += 1;
      if (normalizedExtraMatchExamples.length < 3) {
        normalizedExtraMatchExamples.push({
          targetKey: keyDisplay(targetKeyParts),
          referenceKey: keyDisplay(entries[0].keyParts),
          targetRowNumber,
        });
      }
    }

    if (entries.length === 0) {
      unmatchedRows += 1;
      unmatchedRowIndices.push(dataRowIndex);
      unmatchedSheetRowNumbers.push(targetRowNumber);
      unmatchedSheetRows.push([
        targetRowNumber,
        ...Array.from({ length: targetWidth }, (_, col) => cellRaw(targetRawRow, targetRow, col)),
      ]);
    } else {
      matchedRows += 1;
    }

    const isDuplicate = entries.length > 1;
    const policy: DuplicateKeyPolicy = config.duplicatePolicy;
    if (isDuplicate) {
      if (policy === "warn-skip") duplicateSkippedRows += 1;
      else duplicateResolvedRows += 1;
    }

    if (duplicateCandidatesCol >= 0) {
      if (isDuplicate) {
        displayRow[duplicateCandidatesCol] = buildDuplicateSummary(
          entries,
          placements[0]?.referenceColIndex,
          config.locale ?? "en",
          targetKeyParts,
        );
        rawRow[duplicateCandidatesCol] = displayRow[duplicateCandidatesCol];
      } else {
        displayRow[duplicateCandidatesCol] = "";
        rawRow[duplicateCandidatesCol] = "";
      }
    }

    for (const placement of placements) {
      const metaKey = `${dataRowIndex}:${placement.outputColIndex}`;
      const outputCol = placement.outputColIndex;

      if (entries.length === 0) {
        cellMetas[metaKey] = { status: "unmatched" };
        continue;
      }

      if (isDuplicate && policy === "warn-skip") {
        const note = buildDuplicateSummary(entries, placement.referenceColIndex, config.locale ?? "en", targetKeyParts);
        cellMetas[metaKey] = { status: "warning", note };
        continue;
      }

      const resolveSingleEntry = (entry: ReferenceMatchEntry): { display: string; raw: LookupRawValue } => ({
        display: entry.displayValues[placement.referenceColIndex] ?? "",
        raw: entry.rawValues[placement.referenceColIndex] ?? null,
      });

      let computed: { display: string; raw: LookupRawValue } | undefined;
      let forcedStatus: "filled" | "warning" | undefined;
      let forcedNote: string | undefined;

      if (!isDuplicate) {
        computed = resolveSingleEntry(entries[0]);
      } else if (policy === "first") {
        computed = resolveSingleEntry(entries[0]);
      } else if (policy === "last") {
        computed = resolveSingleEntry(entries[entries.length - 1]);
      } else if (policy === "join") {
        const joined = entries
          .map((entry) => entry.displayValues[placement.referenceColIndex] ?? "")
          .filter((value) => value.length > 0)
          .join(config.joinSeparator ?? DEFAULT_JOIN_SEPARATOR);
        computed = { display: joined, raw: joined };
      } else if (policy === "sum") {
        let sum = 0;
        let numericCount = 0;
        const nonNumeric: string[] = [];
        for (const entry of entries) {
          const parsed = parseNumericValue(entry, placement.referenceColIndex);
          if (parsed === undefined) {
            nonNumeric.push(entry.displayValues[placement.referenceColIndex] ?? "");
          } else {
            sum += parsed;
            numericCount += 1;
          }
        }
        if (nonNumeric.length > 0) {
          sumNonNumericWarnings += 1;
          forcedStatus = "warning";
          forcedNote = config.locale === "ko"
            ? `합계 열에 숫자가 아닌 값이 포함되어 있습니다: ${nonNumeric.slice(0, 3).join(", ")}`
            : `Sum contains non-numeric value(s): ${nonNumeric.slice(0, 3).join(", ")}`;
          computed = numericCount > 0 ? { display: formatSum(sum), raw: sum } : { display: "", raw: "" };
        } else {
          computed = { display: formatSum(sum), raw: sum };
        }
      } else {
        computed = resolveSingleEntry(entries[0]);
      }

      if (!computed) computed = { display: "", raw: null };

      if (config.writeMode === "append-columns" || placement.appended) {
        displayRow[outputCol] = computed.display;
        rawRow[outputCol] = computed.raw;
        if (forcedStatus === "warning") {
          cellMetas[metaKey] = { status: "warning", note: forcedNote };
        } else {
          cellMetas[metaKey] = { status: "filled", note: forcedNote };
          filledCells += 1;
        }
        continue;
      }

      const existingDisplay = displayRow[outputCol];
      if (config.writeMode === "fill-empty-only") {
        if (existingDisplay.trim().length === 0) {
          displayRow[outputCol] = computed.display;
          rawRow[outputCol] = computed.raw;
          if (forcedStatus === "warning") {
            cellMetas[metaKey] = { status: "warning", note: forcedNote };
          } else {
            cellMetas[metaKey] = { status: "filled", note: forcedNote };
            filledCells += 1;
          }
        }
        continue;
      }

      if (existingDisplay !== computed.display) {
        displayRow[outputCol] = computed.display;
        rawRow[outputCol] = computed.raw;
        cellMetas[metaKey] = {
          status: forcedStatus ?? "filled",
          previousValue: existingDisplay,
          note: forcedNote ?? `${existingDisplay} → ${computed.display}`,
        };
        overwrittenCells += 1;
        if (forcedStatus !== "warning") filledCells += 1;
      }
    }
  }

  return {
    outputHeaders,
    outputRows,
    outputRawRows,
    cellMetas,
    totalTargetRows,
    matchedRows,
    filledCells,
    duplicateSkippedRows,
    duplicateResolvedRows,
    unmatchedRows,
    overwrittenCells,
    sumNonNumericWarnings,
    normalizedExtraMatchCount,
    normalizedExtraMatchExamples,
    unmatchedRowIndices,
    unmatchedSheet: {
      headers: [config.locale === "ko" ? "원본 행" : "Row", ...targetHeaders],
      rows: unmatchedSheetRows,
      rowNumbers: unmatchedSheetRowNumbers,
    },
  };
}

function toExportCell(
  rawValue: LookupRawValue,
  displayValue: string,
  meta: SheetCellMeta | undefined,
): XlsxExportCell {
  const value = rawValue !== null && rawValue !== undefined && rawValue !== "" ? rawValue : displayValue;
  const status = meta?.status && meta.status !== "normal" && meta.status !== "error" ? meta.status : undefined;
  return {
    value,
    status,
    note: meta?.note,
  };
}

/** Build styled XLSX sheet definitions for the lookup result and optional unmatched rows sheet. */
export function buildLookupExportSheets(result: LookupResult, options: LookupExportOptions = {}): XlsxExportSheet[] {
  const rows = result.outputRows.map((displayRow, rowIndex) => displayRow.map((displayValue, colIndex) => {
    const rawValue = result.outputRawRows[rowIndex]?.[colIndex] ?? null;
    const meta = result.cellMetas[`${rowIndex}:${colIndex}`];
    return toExportCell(rawValue, displayValue, meta);
  }));
  const sheets: XlsxExportSheet[] = [{
    name: options.resultSheetName ?? "Result",
    headers: result.outputHeaders,
    rows,
    freezeHeader: true,
  }];
  if (options.includeUnmatchedSheet && result.unmatchedSheet.rows.length > 0) {
    sheets.push({
      name: options.unmatchedSheetName ?? "Unmatched_Rows",
      headers: result.unmatchedSheet.headers,
      rows: result.unmatchedSheet.rows,
      freezeHeader: true,
    });
  }
  return sheets;
}

/** Build a pasted table from a clipboard matrix with an auto-detected or explicit header row. */
export function createLookupTableFromMatrix(
  rows: string[][],
  options: { sheetName: string; fileName: string; headerRow?: number; format?: LookupTableData["format"] },
): LookupTableData {
  let width = 0;
  for (const row of rows) {
    if (row.length > width) width = row.length;
  }
  const headerRow = options.headerRow ?? detectHeaderRow(rows);
  const headers = Array.from({ length: width }, (_, index) => rows[headerRow - 1]?.[index] ?? columnIndexToLetter(index));
  return {
    sheetName: options.sheetName,
    rows,
    headerRow,
    headers: headers.map((header, index) => (header && header.length > 0 ? header : columnIndexToLetter(index))),
    fileName: options.fileName,
    format: options.format ?? "paste",
  };
}

export interface LookupTableSource {
  fileName: string;
  format: LookupSourceFormat;
  ooxmlLoss: OoxmlLossScanResult;
  sheets: LookupParsedSheet[];
}

/** Build the selected sheet table data for a parsed workbook. */
export function buildLookupTableData(
  book: LookupTableSource | undefined,
  sheetName: string,
  headerRow: number,
): LookupTableData | undefined {
  if (!book) return undefined;
  const sheet = book.sheets.find((candidate) => candidate.name === sheetName) ?? book.sheets[0];
  if (!sheet) return undefined;
  let maxRowWidth = 0;
  if (sheet.rowCount > 0) {
    for (const row of sheet.rows) {
      if (row.length > maxRowWidth) maxRowWidth = row.length;
    }
  }
  const width = Math.max(sheet.columnCount, maxRowWidth);
  const safeHeaderRow = Math.min(Math.max(1, headerRow), Math.max(1, sheet.rowCount));
  const headerRowValues = sheet.rows[safeHeaderRow - 1] ?? [];
  const headers = Array.from({ length: width }, (_, index) => {
    const value = headerRowValues[index];
    return value && value.length > 0 ? value : columnIndexToLetter(index);
  });
  return {
    sheetName: sheet.name,
    rows: sheet.rows,
    rawValues: sheet.rawValues,
    headerRow: safeHeaderRow,
    headers,
    fileName: book.fileName,
    format: book.format,
    ooxmlLoss: book.ooxmlLoss,
  };
}
