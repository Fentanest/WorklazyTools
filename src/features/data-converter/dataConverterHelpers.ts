import { MAX_HANDOFF_TEXT_BYTES } from "../../app/memoryHandoff.ts";
import type { SpreadsheetSheetData } from "../spreadsheet-core/inputAdapter.ts";
import type { TableInputFormat, TableOutputFormat } from "./dataConverterCore.ts";
import type { TablePreviewPayload } from "./data-converter.worker.ts";

export type TextEncoding = "auto" | "utf-8" | "euc-kr";
export type SortDirection = "ascending" | "descending" | null;
export interface SortState { column: number | null; direction: SortDirection; }

export const INPUT_FORMATS: TableInputFormat[] = ["csv", "tsv", "json", "jsonl", "html", "markdown", "yaml"];
export const OUTPUT_FORMATS: TableOutputFormat[] = ["csv", "tsv", "json", "jsonl", "html", "markdown", "yaml", "sql", "xlsx"];
export const PREVIEW_DEBOUNCE_MS = 180;
export const SAMPLE_CSV = "order_id,product,quantity,amount\n1001,Notebook,2,24000\n1002,Keyboard,1,59000\n1003,Mouse,3,36000\n1004,Monitor,1,210000";

export function formatFromExtension(name: string): TableInputFormat {
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  if (extension === "tsv") return "tsv";
  if (extension === "json") return "json";
  if (extension === "jsonl" || extension === "ndjson") return "jsonl";
  if (extension === "html" || extension === "htm") return "html";
  if (extension === "md" || extension === "markdown") return "markdown";
  if (extension === "yaml" || extension === "yml") return "yaml";
  return "csv";
}

export function defaultAlternateTarget(source: TableInputFormat): TableOutputFormat {
  return source === "csv" ? "json" : "csv";
}

export function escapeTsvCell(value: string): string {
  if (/[\t\r\n"]/.test(value)) return `"${value.replaceAll('"', '""')}"`;
  return value;
}

export function sheetToTsv(sheet: SpreadsheetSheetData): string {
  const rowsCount = Math.max(1, sheet.rowCount);
  const columnsCount = Math.max(1, sheet.columnCount);
  const matrix: string[][] = Array.from({ length: rowsCount }, () => Array.from({ length: columnsCount }, () => ""));
  for (const cell of sheet.cells) {
    if (cell.row < 1 || cell.row > rowsCount || cell.column < 1 || cell.column > columnsCount) continue;
    matrix[cell.row - 1][cell.column - 1] = cell.displayValue ?? (cell.value === null || cell.value === undefined ? "" : String(cell.value));
  }
  const headers = matrix[0].map((value, index) => value || `Column ${index + 1}`);
  return [headers, ...matrix.slice(1)].map((row) => row.map(escapeTsvCell).join("\t")).join("\n");
}

export function selectedIndicesFrom(headers: readonly string[], hidden: ReadonlySet<number>): number[] {
  return headers.map((_, index) => index).filter((index) => !hidden.has(index));
}

export function fitsHandoffLimit(text: string): boolean {
  if (!text) return false;
  if (text.length > MAX_HANDOFF_TEXT_BYTES) return false;
  if (text.length * 3 <= MAX_HANDOFF_TEXT_BYTES) return true;
  return new TextEncoder().encode(text).byteLength <= MAX_HANDOFF_TEXT_BYTES;
}

export function nextSortState(sort: SortState, index: number): SortState {
  return sort.column !== index
    ? { column: index, direction: "ascending" }
    : sort.direction === "ascending"
      ? { column: index, direction: "descending" }
      : { column: null, direction: null };
}

export function buildSelectionArgs(
  preview: TablePreviewPayload | null,
  hidden: ReadonlySet<number>,
  sort: SortState,
): { selectedColumns: number[] | undefined; sortPayload: { column: number; direction: SortDirection } | undefined } {
  const selectedColumns = preview ? selectedIndicesFrom(preview.headers, hidden) : undefined;
  const sortIndex = preview && sort.column !== null && selectedColumns ? selectedColumns.indexOf(sort.column) : -1;
  const sortPayload = sortIndex >= 0 ? { column: sortIndex, direction: sort.direction } : undefined;
  return { selectedColumns, sortPayload };
}

export function resolveDownloadSpec(target: TableOutputFormat, output: string, xlsxBytes: Uint8Array | null) {
  if (target === "xlsx" && xlsxBytes) {
    return {
      blob: new Blob([xlsxBytes as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
      fileName: "worklazy-table.xlsx",
    };
  }
  const mime = target === "json" || target === "jsonl" ? "application/json" : target === "html" ? "text/html" : target === "markdown" ? "text/markdown" : target === "yaml" ? "text/yaml" : target === "sql" ? "text/plain" : "text/csv";
  const extension = target === "markdown" ? "md" : target;
  return {
    blob: new Blob([target === "csv" ? `\uFEFF${output}` : output], { type: `${mime};charset=utf-8` }),
    fileName: `worklazy-table.${extension}`,
  };
}

export function decodeText(buffer: ArrayBuffer, encoding: TextEncoding) {
  if (encoding !== "auto") return new TextDecoder(encoding, { fatal: true }).decode(buffer);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buffer); }
  catch { return new TextDecoder("euc-kr", { fatal: true }).decode(buffer); }
}
