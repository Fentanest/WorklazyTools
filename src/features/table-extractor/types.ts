export const TABLE_MAX_BYTES = 50 * 1024 * 1024;
export const TABLE_MAX_COUNT = 200;
export const TABLE_MAX_CELLS = 200_000;

export type TableSourceFormat = "hwpx" | "docx" | "doc" | "hwp" | "pdf" | "encrypted-office" | "unknown";
export type NestedTableMode = "inline" | "separate";
export type TableMergeMode = "preserve" | "unmerge-fill";
export type TableExportLayout = "multi-sheet" | "single-sheet";

export interface TableCell {
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
  text: string;
}

export interface ExtractedTable {
  title: string;
  rowCount: number;
  colCount: number;
  cells: TableCell[];
  isLegacyDocFlattened?: boolean;
  isPdfFlattened?: boolean;
}

export type SkippedTableReason =
  | "encrypted"
  | "picture-table"
  | "picture-only-document"
  | "textbox-table"
  | "empty-table"
  | "table-limit"
  | "cell-limit"
  | "corrupt";

export interface SkippedTable {
  reason: SkippedTableReason;
  detail?: string;
}

export type ExtractionErrorCode =
  | "ENCRYPTED"
  | "ENCRYPTED_OFFICE"
  | "CORRUPT"
  | "PARSE_FAILED"
  | "UNSUPPORTED"
  | "WRONG_PASSWORD"
  | "RUNTIME_UNAVAILABLE";

export interface ExtractionResult {
  status: "ok" | "empty" | "unreadable";
  errorCode?: ExtractionErrorCode;
  tables: ExtractedTable[];
  skippedTables: SkippedTable[];
  truncated?: boolean;
  truncatedReason?: "tables" | "cells";
  pdfScanFallback?: boolean;
  pdfImageOnlyPagesWithoutTables?: number;
}

export interface TableExtractionOptions {
  nestedTables: NestedTableMode;
  language: "ko" | "en";
}

export interface TableTransformOptions {
  mergeMode: TableMergeMode;
  convertNumbers: boolean;
}

export interface ExportedCell {
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
  value: string | number;
  isText: boolean;
  numFmt?: string;
  wrapText?: boolean;
}

export interface ExportedTable {
  title: string;
  rowCount: number;
  colCount: number;
  cells: ExportedCell[];
}

export function defaultTableTitle(index: number, language: "ko" | "en"): string {
  return language === "en" ? `Table ${index}` : `표 ${index}`;
}

export function extractionResult(
  status: ExtractionResult["status"],
  tables: ExtractedTable[],
  skippedTables: SkippedTable[],
  extra: Partial<Pick<ExtractionResult, "errorCode" | "truncated" | "truncatedReason">> = {},
): ExtractionResult {
  return { status, tables, skippedTables, ...extra };
}
