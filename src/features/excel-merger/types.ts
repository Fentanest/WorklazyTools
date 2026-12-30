import type { ExcelThemePalette } from "./excelThemeColors";

export type MergeMode = "sheets" | "vertical" | "horizontal";
export type VerticalStrategy = "position" | "header";
export type SheetNameRule = "file-sheet" | "sheet-file" | "sheet";
export type SheetSelectionMode = "all" | "positions" | "custom";

export interface ExcelMergeSummaryOptions {
  enabled: boolean;
  groupColumns: string[];
  valueColumns: string[];
  metrics: {
    sum: boolean;
    average: boolean;
    count: boolean;
  };
}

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
  verticalStrategy?: VerticalStrategy;
  includeSourceFile?: boolean;
  includeSourceSheet?: boolean;
  headerRows?: Record<string, number>;
  selectedColumns?: string[];
  summary?: ExcelMergeSummaryOptions;
  xlsxFormulas?: boolean;
}

export interface ExcelMergeResult {
  buffer: ArrayBuffer;
  fileCount: number;
  sheetCount: number;
  outputSheetCount: number;
  encrypted: boolean;
  warnings: string[];
  summaryTextNumericExcludedCount: number;
}

export interface ExcelInspectionResult {
  id: string;
  encrypted: boolean;
  sheetNames: string[];
  themePalette?: ExcelThemePalette;
  suggestedHeaderRow?: number;
  sheetHeaderRows?: Record<string, number>;
  sheetPreviews?: Record<string, string[][]>;
  error?: string;
}
