import ExcelJS from "exceljs";

import { sanitizeXlsxText } from "../../utils/xlsxReport.ts";
import { flattenCellNewlines, transformTable } from "./tableTransform.ts";
import type {
  ExportedCell,
  ExportedTable,
  ExtractedTable,
  TableExportLayout,
  TableMergeMode,
} from "./types.ts";

export interface XlsxBuildOptions {
  layout: TableExportLayout;
  mergeMode: TableMergeMode;
  convertNumbers: boolean;
  flattenNewlines?: boolean;
}

const MAX_SHEET_NAME_LENGTH = 31;
const SHEET_NAME_FORBIDDEN = /[\[\]:*?/\\]/g;
const SHEET_NAME_CONTROL = /[\u0000-\u001f\u007f]/g;

function truncateUtf16(value: string, maxUnits: number): string {
  const limit = Math.max(0, maxUnits);
  if (value.length <= limit) return value;
  const lastUnit = value.charCodeAt(limit - 1);
  const cut = limit >= 1 && lastUnit >= 0xd800 && lastUnit <= 0xdbff ? limit - 1 : limit;
  return value.slice(0, cut);
}

function cleanEdgeQuotes(value: string): string {
  return value.trim().replace(/^'+|'+$/g, "").trim();
}

function isReservedSheetName(value: string): boolean {
  return /^history$/i.test(value);
}

export function sanitizeSheetName(rawName: string, used: Set<string>, fallback = "Sheet"): string {
  const cleaned = cleanEdgeQuotes(truncateUtf16(
    String(rawName ?? "")
      .replace(SHEET_NAME_FORBIDDEN, " ")
      .replace(SHEET_NAME_CONTROL, " ")
      .replace(/\s+/g, " ")
      .trim(),
    MAX_SHEET_NAME_LENGTH,
  ));
  const safeBase = !cleaned
    ? (isReservedSheetName(fallback) ? "Sheet" : fallback)
    : (isReservedSheetName(cleaned) ? `${cleaned}_1` : cleaned);
  let candidate = cleanEdgeQuotes(truncateUtf16(safeBase, MAX_SHEET_NAME_LENGTH)) || "Sheet";
  let sequence = 1;
  while (used.has(candidate.toLocaleLowerCase("en-US"))) {
    sequence += 1;
    const suffix = `_${sequence}`;
    const trimmedBase = cleanEdgeQuotes(truncateUtf16(safeBase, MAX_SHEET_NAME_LENGTH - suffix.length));
    const next = isReservedSheetName(trimmedBase) ? `${trimmedBase}_1${suffix}` : `${trimmedBase}${suffix}`;
    candidate = cleanEdgeQuotes(truncateUtf16(next, MAX_SHEET_NAME_LENGTH)) || suffix;
  }
  used.add(candidate.toLocaleLowerCase("en-US"));
  return candidate;
}

function applyCell(cell: ExcelJS.Cell, source: ExportedCell, flattenNewlines: boolean): void {
  if (typeof source.value === "number") {
    cell.value = Number.isFinite(source.value) ? source.value : 0;
    if (source.numFmt) cell.numFmt = source.numFmt;
  } else {
    const text = flattenNewlines ? flattenCellNewlines(String(source.value ?? "")) : String(source.value ?? "");
    cell.value = sanitizeXlsxText(text);
    cell.numFmt = source.isText ? "@" : source.numFmt ?? "@";
  }
  if (!flattenNewlines && source.wrapText) cell.alignment = { ...(cell.alignment ?? {}), wrapText: true };
}

function writeTableCells(
  worksheet: ExcelJS.Worksheet,
  table: ExportedTable,
  baseRow: number,
  baseCol: number,
  mergeMode: TableMergeMode,
  flattenNewlines: boolean,
): void {
  if (mergeMode === "preserve") {
    for (const cell of table.cells) {
      if (cell.rowSpan <= 1 && cell.colSpan <= 1) continue;
      const topRow = baseRow + cell.row;
      const leftCol = baseCol + cell.col;
      const bottomRow = topRow + cell.rowSpan - 1;
      const rightCol = leftCol + cell.colSpan - 1;
      worksheet.mergeCells(topRow, leftCol, bottomRow, rightCol);
    }
  }
  for (const cell of table.cells) {
    applyCell(worksheet.getCell(baseRow + cell.row, baseCol + cell.col), cell, flattenNewlines);
  }
}

export async function buildXlsxBuffer(
  tables: readonly ExtractedTable[],
  options: XlsxBuildOptions,
): Promise<ArrayBuffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Worklazy Tools";
  const now = new Date();
  workbook.created = now;
  workbook.modified = now;
  const usedSheetNames = new Set<string>();
  const flattenNewlines = options.flattenNewlines === true;
  const transformed = tables.map((table) =>
    transformTable(table, { mergeMode: options.mergeMode, convertNumbers: options.convertNumbers }),
  );
  if (options.layout === "multi-sheet") {
    for (const table of transformed) {
      const sheetName = sanitizeSheetName(table.title, usedSheetNames);
      const worksheet = workbook.addWorksheet(sheetName);
      writeTableCells(worksheet, table, 1, 1, options.mergeMode, flattenNewlines);
    }
  } else {
    const worksheet = workbook.addWorksheet(sanitizeSheetName("Tables", usedSheetNames));
    let cursorRow = 1;
    for (const table of transformed) {
      const titleCell = worksheet.getCell(cursorRow, 1);
      titleCell.value = sanitizeXlsxText(flattenNewlines ? flattenCellNewlines(table.title) : table.title);
      titleCell.numFmt = "@";
      const tableStartRow = cursorRow + 1;
      writeTableCells(worksheet, table, tableStartRow, 1, options.mergeMode, flattenNewlines);
      cursorRow = tableStartRow + table.rowCount + 1;
    }
  }
  const written = await workbook.xlsx.writeBuffer();
  const bytes = written instanceof Uint8Array
    ? written
    : new Uint8Array(written as ArrayBuffer);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}
