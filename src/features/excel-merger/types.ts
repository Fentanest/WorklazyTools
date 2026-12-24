import type { ExcelThemePalette } from "./excelThemeColors";

export type MergeMode = "sheets" | "vertical" | "horizontal";
export type SheetNameRule = "file-sheet" | "sheet-file" | "sheet";
export type SheetSelectionMode = "all" | "positions" | "custom";

export interface ExcelInputPayload {
  id: string;
  name: string;
  displayName?: string;
  preservedLegacy?: boolean;
  degradedLegacy?: boolean;
  buffer: ArrayBuffer;
  password?: string;
  selectedSheetNames?: string[];
  csvEncoding?: "auto" | "utf-8" | "euc-kr";
  retention?: ExcelRetentionOptions;
}

export interface ExcelRetentionOptions {
  formulas: boolean;
  formatting: boolean;
}

export interface ExcelMergeOptions {
  mergeMode: MergeMode;
  trimEmptyEdges: boolean;
  sheetTrimRows: boolean;
  sheetTrimColumns: boolean;
  sheetTrimThreshold: number;
  skipHeaderRows: number;
  sheetNameRule: SheetNameRule;
  outputPassword?: string;
}

export interface ExcelMergeResult {
  buffer: ArrayBuffer;
  fileCount: number;
  sheetCount: number;
  outputSheetCount: number;
  encrypted: boolean;
  warnings: string[];
}

export interface ExcelInspectionResult {
  id: string;
  encrypted: boolean;
  sheetNames: string[];
  themePalette?: ExcelThemePalette;
  error?: string;
}
