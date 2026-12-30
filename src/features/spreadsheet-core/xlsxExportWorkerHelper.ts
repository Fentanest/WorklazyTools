import ExcelJS from "exceljs";

import {
  sanitizeXlsxText,
  uniqueWorksheetName,
  writeXlsxWorkbook,
} from "../../utils/xlsxReport.ts";

export type XlsxCellStatus = "normal" | "filled" | "warning" | "unmatched";

export interface XlsxExportCell {
  value: string | number | boolean | Date | null;
  status?: XlsxCellStatus;
  note?: string;
  forceText?: boolean;
}

export interface XlsxExportSheet {
  name: string;
  headers: readonly string[];
  rows: ReadonlyArray<ReadonlyArray<string | number | boolean | Date | null | XlsxExportCell>>;
  freezeHeader?: boolean;
}

const HEADER_FILL = Object.freeze({
  type: "pattern" as const,
  pattern: "solid" as const,
  fgColor: Object.freeze({ argb: "FFEFF6FF" }),
});
const HEADER_FONT = Object.freeze({ bold: true });

export const STYLE_POOL = Object.freeze({
  header: Object.freeze({
    font: HEADER_FONT,
    fill: HEADER_FILL,
  }),
  filled: Object.freeze({
    fill: Object.freeze({
      type: "pattern" as const,
      pattern: "solid" as const,
      fgColor: Object.freeze({ argb: "FFDCFCE7" }),
    }),
  }),
  warning: Object.freeze({
    fill: Object.freeze({
      type: "pattern" as const,
      pattern: "solid" as const,
      fgColor: Object.freeze({ argb: "FFFEF08A" }),
    }),
  }),
  unmatched: Object.freeze({
    fill: Object.freeze({
      type: "pattern" as const,
      pattern: "solid" as const,
      fgColor: Object.freeze({ argb: "FFFFE4E6" }),
    }),
  }),
  textNumFmt: "@",
});

const CJK_PATTERN = /[\u1100-\u11FF\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFE10-\uFE6F\uFF01-\uFF60\uFFE0-\uFFE6]/u;

export function needsTextProtection(value: string): boolean {
  return /^0\d+$/u.test(value) || /^[=+\-@]/u.test(value);
}

export function measureCjkDisplayWidth(value: string): number {
  const lines = value.split(/\r\n|\r|\n/u);
  let widest = 0;
  for (const line of lines) {
    let width = 0;
    for (const character of line) width += CJK_PATTERN.test(character) ? 2 : 1;
    if (width > widest) widest = width;
  }
  return widest;
}

export function applySafeCellValue(
  cell: ExcelJS.Cell,
  input: string | number | boolean | Date | null | XlsxExportCell,
): void {
  let value: string | number | boolean | Date | null;
  let status: XlsxCellStatus | undefined;
  let note: string | undefined;
  let forceText = false;
  if (input !== null && typeof input === "object" && !(input instanceof Date)) {
    value = input.value;
    status = input.status;
    note = input.note;
    forceText = input.forceText === true;
  } else {
    value = input;
  }

  if (typeof value === "string") {
    const sanitized = sanitizeXlsxText(value);
    cell.value = sanitized;
    if (forceText || needsTextProtection(sanitized)) cell.numFmt = STYLE_POOL.textNumFmt;
  } else if (forceText && value !== null && value !== undefined) {
    const sanitized = sanitizeXlsxText(String(value));
    cell.value = sanitized;
    cell.numFmt = STYLE_POOL.textNumFmt;
  } else {
    cell.value = value ?? null;
  }

  if (status === "filled" || status === "warning" || status === "unmatched") {
    cell.fill = STYLE_POOL[status].fill;
  }
  if (note !== undefined) cell.note = sanitizeXlsxText(note);
}

function exportCellDisplayText(input: string | number | boolean | Date | null | XlsxExportCell): string {
  const value = input !== null && typeof input === "object" && !(input instanceof Date) ? input.value : input;
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

export function buildStyledXlsxWorkbook(
  sheets: readonly XlsxExportSheet[],
  options?: { creator?: string },
): ExcelJS.Workbook {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = options?.creator ?? "Worklazy Tools";
  workbook.created = new Date();
  workbook.modified = new Date();

  for (const sheetDefinition of sheets) {
    const worksheet = workbook.addWorksheet(uniqueWorksheetName(workbook, sheetDefinition.name));
    const displayWidths: number[] = [];

    const recordWidth = (columnIndex: number, text: string) => {
      const width = measureCjkDisplayWidth(text);
      displayWidths[columnIndex] = Math.max(displayWidths[columnIndex] ?? 0, width);
    };

    if (sheetDefinition.headers.length > 0) {
      const headerRow = worksheet.addRow([]);
      sheetDefinition.headers.forEach((header, index) => {
        const cell = headerRow.getCell(index + 1);
        cell.value = sanitizeXlsxText(header);
        cell.numFmt = STYLE_POOL.textNumFmt;
        cell.font = STYLE_POOL.header.font;
        cell.fill = STYLE_POOL.header.fill;
        recordWidth(index, header);
      });
    }

    for (const rowValues of sheetDefinition.rows) {
      const row = worksheet.addRow([]);
      rowValues.forEach((value, index) => {
        applySafeCellValue(row.getCell(index + 1), value);
        recordWidth(index, exportCellDisplayText(value));
      });
    }

    for (let index = 0; index < displayWidths.length; index += 1) {
      const width = Math.min(52, Math.max(10, (displayWidths[index] ?? 0) + 2));
      worksheet.getColumn(index + 1).width = width;
    }

    if (sheetDefinition.freezeHeader !== false) {
      worksheet.views = [{ state: "frozen", ySplit: 1 }];
    }
  }

  return workbook;
}

export async function writeStyledXlsxBuffer(
  sheets: readonly XlsxExportSheet[],
  options?: { creator?: string },
): Promise<ArrayBuffer> {
  const workbook = buildStyledXlsxWorkbook(sheets, options);
  const output: unknown = await writeXlsxWorkbook(workbook);
  if (output instanceof ArrayBuffer) return output;
  if (ArrayBuffer.isView(output)) {
    return output.buffer.slice(output.byteOffset, output.byteOffset + output.byteLength) as ArrayBuffer;
  }
  const bytes = output as ArrayLike<number>;
  const copy = new Uint8Array(bytes.length);
  for (let index = 0; index < bytes.length; index += 1) copy[index] = bytes[index];
  return copy.buffer;
}
