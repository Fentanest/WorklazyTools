import { Buffer } from "buffer";
import ExcelJS from "exceljs";

import type { SpreadsheetInputFormat } from "../spreadsheet-core/inputAdapter.ts";
import { STYLE_POOL, writeStyledXlsxBuffer, type XlsxExportCell, type XlsxExportSheet } from "../spreadsheet-core/xlsxExportWorkerHelper.ts";
import { sanitizeXlsxText, uniqueWorksheetName, writeXlsxWorkbook } from "../../utils/xlsxReport.ts";
import type { ExcelComparePreviewSheet, ExcelCompareRecord } from "./types.ts";

export interface HighlightOriginalWorkbookInput {
  rightBuffer: ArrayBuffer;
  rightFormat: SpreadsheetInputFormat;
  rightSheetName: string;
  records: readonly ExcelCompareRecord[];
  rightPreview?: ExcelComparePreviewSheet;
  language?: "ko" | "en";
}

const HIGHLIGHT_FILL = {
  type: "pattern" as const,
  pattern: "solid" as const,
  fgColor: { argb: "FFFEF08A" },
};

function warningFill() {
  const fill = STYLE_POOL.warning.fill;
  return {
    ...fill,
    fgColor: { ...(fill.fgColor ?? HIGHLIGHT_FILL.fgColor) },
  };
}

export function appendCellNote(existing: ExcelJS.Cell["note"], addition: string): string | ExcelJS.Comment {
  const sanitized = sanitizeXlsxText(addition);
  if (existing === undefined || existing === null || existing === "") return sanitized;
  if (typeof existing === "string") return `${existing}\n${sanitized}`;
  const comment = existing as ExcelJS.Comment;
  const texts = Array.isArray(comment.texts) ? comment.texts : [];
  return { ...comment, texts: [...texts, { text: `\n${sanitized}` }] };
}

function changeNote(record: ExcelCompareRecord, language: "ko" | "en"): string {
  if (language === "en") {
    if (record.status === "added") return `Added: ${record.rightValue}`;
    return `Before: ${record.leftValue} → After: ${record.rightValue}`;
  }
  if (record.status === "added") return `추가됨: ${record.rightValue}`;
  return `변경 전: ${record.leftValue} → 변경 후: ${record.rightValue}`;
}

interface RemovedRowTable {
  sheetName: string;
  headers: string[];
  rows: string[][];
}

function removedRowTable(records: readonly ExcelCompareRecord[], language: "ko" | "en"): RemovedRowTable | undefined {
  const grouped = new Map<number, Map<number, string>>();
  let maxColumn = 0;
  records.forEach((record) => {
    if (record.status !== "removed" || record.leftRow === null || record.leftColumn === null) return;
    const cells = grouped.get(record.leftRow) ?? new Map<number, string>();
    cells.set(record.leftColumn, record.leftValue);
    grouped.set(record.leftRow, cells);
    maxColumn = Math.max(maxColumn, record.leftColumn);
  });
  if (grouped.size === 0) return undefined;
  const columnCount = Math.max(1, maxColumn);
  const headers = [
    language === "en" ? "Original row" : "원본 행",
    ...Array.from({ length: columnCount }, (_, index) => columnLetter(index + 1)),
  ];
  const rows = [...grouped.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([leftRow, cells]) => [
      String(leftRow),
      ...Array.from({ length: columnCount }, (_, index) => cells.get(index + 1) ?? ""),
    ]);
  return {
    sheetName: language === "en" ? "Removed_Rows" : "삭제된_행_목록",
    headers,
    rows,
  };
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

function isNativeWorkbook(format: SpreadsheetInputFormat): boolean {
  return format === "xlsx" || format === "xlsm";
}

function applyTargetMarker(worksheet: ExcelJS.Worksheet, records: readonly ExcelCompareRecord[], language: "ko" | "en") {
  const touched = new Map<string, ExcelJS.Cell>();
  records.forEach((record) => {
    if (record.status !== "changed" && record.status !== "added") return;
    if (record.rightRow === null || record.rightColumn === null) return;
    const cell = worksheet.getCell(record.rightRow, record.rightColumn);
    if (!touched.has(cell.address)) touched.set(cell.address, cell);
    cell.style = { ...cell.style, fill: warningFill() };
    cell.note = appendCellNote(cell.note, changeNote(record, language));
  });
}

function appendRemovedRowsSheet(workbook: ExcelJS.Workbook, table: RemovedRowTable | undefined) {
  if (!table) return;
  const worksheet = workbook.addWorksheet(uniqueWorksheetName(workbook, table.sheetName, "Removed_Rows"));
  const headerRow = worksheet.addRow(table.headers);
  headerRow.font = { bold: true };
  table.headers.forEach((header, index) => {
    const cell = headerRow.getCell(index + 1);
    cell.value = sanitizeXlsxText(header);
    cell.numFmt = "@";
  });
  table.rows.forEach((values) => {
    const row = worksheet.addRow([]);
    values.forEach((value, index) => {
      const cell = row.getCell(index + 1);
      cell.value = sanitizeXlsxText(value);
      cell.numFmt = "@";
    });
  });
}

async function highlightNativeWorkbook(input: HighlightOriginalWorkbookInput, language: "ko" | "en"): Promise<ArrayBuffer> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(input.rightBuffer));
  const worksheet = workbook.getWorksheet(input.rightSheetName)
    ?? workbook.worksheets.find((sheet) => sheet.name === input.rightSheetName);
  if (!worksheet) throw new Error("HIGHLIGHT_SHEET_NOT_FOUND");
  applyTargetMarker(worksheet, input.records, language);
  appendRemovedRowsSheet(workbook, removedRowTable(input.records, language));
  return toArrayBuffer(await writeXlsxWorkbook(workbook));
}

function previewCellText(cell: ExcelComparePreviewSheet["cells"][number]): string {
  if (cell.displayValue !== undefined) return cell.displayValue;
  if (cell.value instanceof Date) return cell.value.toISOString();
  if (cell.value === null || cell.value === undefined) return "";
  return String(cell.value);
}

async function highlightReconstructedWorkbook(input: HighlightOriginalWorkbookInput, language: "ko" | "en"): Promise<ArrayBuffer> {
  const preview = input.rightPreview;
  const rowCount = preview?.rowCount ?? 0;
  const columnCount = preview?.columnCount ?? 0;
  const matrix: string[][] = Array.from({ length: rowCount }, () => Array.from({ length: columnCount }, () => ""));
  preview?.cells.forEach((cell) => {
    if (cell.row < 1 || cell.row > rowCount || cell.column < 1 || cell.column > columnCount) return;
    matrix[cell.row - 1][cell.column - 1] = previewCellText(cell);
  });
  const markers = new Map<string, string[]>();
  input.records.forEach((record) => {
    if (record.status !== "changed" && record.status !== "added") return;
    if (record.rightRow === null || record.rightColumn === null) return;
    const key = `${record.rightRow}:${record.rightColumn}`;
    const notes = markers.get(key) ?? [];
    notes.push(changeNote(record, language));
    markers.set(key, notes);
  });
  const sheetRows: Array<Array<string | XlsxExportCell>> = [];
  for (let row = 1; row <= rowCount; row += 1) {
    const outputRow: Array<string | XlsxExportCell> = [];
    for (let column = 1; column <= columnCount; column += 1) {
      const value = matrix[row - 1]?.[column - 1] ?? "";
      const notes = markers.get(`${row}:${column}`);
      if (notes && notes.length > 0) {
        outputRow.push({ value, status: "warning", note: notes.join("\n") });
      } else {
        outputRow.push(value);
      }
    }
    sheetRows.push(outputRow);
  }
  const sheets: XlsxExportSheet[] = [{
    name: input.rightSheetName || "Right",
    headers: [],
    rows: sheetRows,
    freezeHeader: false,
  }];
  const removed = removedRowTable(input.records, language);
  if (removed) {
    sheets.push({ name: removed.sheetName, headers: removed.headers, rows: removed.rows });
  }
  return writeStyledXlsxBuffer(sheets, { creator: "Worklazy Tools" });
}

export async function highlightOriginalWorkbook(input: HighlightOriginalWorkbookInput): Promise<ArrayBuffer> {
  const language = input.language ?? "ko";
  if (isNativeWorkbook(input.rightFormat)) return highlightNativeWorkbook(input, language);
  return highlightReconstructedWorkbook(input, language);
}

function toArrayBuffer(output: unknown): ArrayBuffer {
  if (output instanceof ArrayBuffer) return output;
  if (ArrayBuffer.isView(output)) {
    const bytes = new Uint8Array(output.buffer, output.byteOffset, output.byteLength);
    return bytes.slice().buffer;
  }
  const bytes = output as ArrayLike<number>;
  const copy = new Uint8Array(bytes.length);
  for (let index = 0; index < bytes.length; index += 1) copy[index] = bytes[index];
  return copy.buffer;
}
