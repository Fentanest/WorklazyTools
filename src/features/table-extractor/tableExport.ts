import ExcelJS from "exceljs";

import { sanitizeXlsxText } from "../../utils/xlsxReport.ts";
import { transformTable } from "./tableTransform.ts";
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
}

const MAX_SHEET_NAME_LENGTH = 31;
const SHEET_NAME_FORBIDDEN = /[\[\]:*?/\\]/g;
const SHEET_NAME_CONTROL = /[\u0000-\u001f\u007f]/g;

function truncateSheetName(value: string, length: number): string {
  return Array.from(value).slice(0, Math.max(0, length)).join("");
}

export function sanitizeSheetName(rawName: string, used: Set<string>, fallback = "Sheet"): string {
  let base = String(rawName ?? "")
    .replace(SHEET_NAME_FORBIDDEN, " ")
    .replace(SHEET_NAME_CONTROL, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^'+|'+$/g, "");
  if (!base) base = fallback;
  let candidate = truncateSheetName(base, MAX_SHEET_NAME_LENGTH) || fallback;
  let sequence = 1;
  while (used.has(candidate.toLocaleLowerCase("en-US"))) {
    sequence += 1;
    const suffix = `_${sequence}`;
    const trimmedBase = truncateSheetName(base, MAX_SHEET_NAME_LENGTH - suffix.length) || fallback;
    candidate = `${trimmedBase}${suffix}`;
  }
  used.add(candidate.toLocaleLowerCase("en-US"));
  return candidate;
}

function applyCell(cell: ExcelJS.Cell, source: ExportedCell): void {
  if (typeof source.value === "number") {
    cell.value = Number.isFinite(source.value) ? source.value : 0;
    if (source.numFmt) cell.numFmt = source.numFmt;
  } else {
    cell.value = sanitizeXlsxText(String(source.value ?? ""));
    cell.numFmt = source.isText ? "@" : source.numFmt ?? "@";
  }
  if (source.wrapText) cell.alignment = { ...(cell.alignment ?? {}), wrapText: true };
}

function writeTableCells(
  worksheet: ExcelJS.Worksheet,
  table: ExportedTable,
  baseRow: number,
  baseCol: number,
  mergeMode: TableMergeMode,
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
    applyCell(worksheet.getCell(baseRow + cell.row, baseCol + cell.col), cell);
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
  const transformed = tables.map((table) =>
    transformTable(table, { mergeMode: options.mergeMode, convertNumbers: options.convertNumbers }),
  );
  if (options.layout === "multi-sheet") {
    for (const table of transformed) {
      const sheetName = sanitizeSheetName(table.title, usedSheetNames);
      const worksheet = workbook.addWorksheet(sheetName);
      writeTableCells(worksheet, table, 1, 1, options.mergeMode);
    }
  } else {
    const worksheet = workbook.addWorksheet(sanitizeSheetName("Tables", usedSheetNames));
    let cursorRow = 1;
    for (const table of transformed) {
      const titleCell = worksheet.getCell(cursorRow, 1);
      titleCell.value = sanitizeXlsxText(table.title);
      titleCell.numFmt = "@";
      const tableStartRow = cursorRow + 1;
      writeTableCells(worksheet, table, tableStartRow, 1, options.mergeMode);
      cursorRow = tableStartRow + table.rowCount + 1;
    }
  }
  const written = await workbook.xlsx.writeBuffer();
  const bytes = written instanceof Uint8Array
    ? written
    : new Uint8Array(written as ArrayBuffer);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}
