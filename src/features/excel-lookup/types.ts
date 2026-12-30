import type { SheetCellMeta } from "../../components/spreadsheet/types.ts";
import type { SpreadsheetInputFormat } from "../spreadsheet-core/inputAdapter.ts";
import type { OoxmlLossScanResult } from "../spreadsheet-core/ooxmlLossScanner.ts";

export type LookupRawValue = string | number | boolean | Date | null;

export type LookupSourceFormat = SpreadsheetInputFormat | "paste";

export interface LookupTableData {
  sheetName: string;
  rows: string[][];
  rawValues?: LookupRawValue[][];
  headerRow: number;
  headers: string[];
  fileName: string;
  format: LookupSourceFormat;
  ooxmlLoss?: OoxmlLossScanResult;
}

export interface LookupNormalizationOptions {
  trimCollapseWhitespace: boolean;
  ignoreCase: boolean;
  equateNumericStrings: boolean;
  stripCorporateDesignators: boolean;
  ignoreLeadingZeros: boolean;
  ignoreHyphens: boolean;
}

export const DEFAULT_LOOKUP_NORMALIZATION: Readonly<LookupNormalizationOptions> = Object.freeze({
  trimCollapseWhitespace: true,
  ignoreCase: true,
  equateNumericStrings: true,
  stripCorporateDesignators: false,
  ignoreLeadingZeros: false,
  ignoreHyphens: false,
});

export type DuplicateKeyPolicy = "warn-skip" | "first" | "last" | "sum" | "join";

export type LookupWriteMode = "append-columns" | "fill-empty-only" | "overwrite-existing";

export interface LookupReturnColumnMapping {
  referenceColIndex: number;
  targetColIndex?: number;
  outputHeader: string;
}

export interface LookupConfig {
  referenceKeyColumns: number[];
  targetKeyColumns: number[];
  returnColumns: LookupReturnColumnMapping[];
  normalization: LookupNormalizationOptions;
  duplicatePolicy: DuplicateKeyPolicy;
  writeMode: LookupWriteMode;
  includeDuplicateCandidatesColumn: boolean;
  includeUnmatchedSheet: boolean;
  joinSeparator?: string;
  locale?: "ko" | "en";
}

export interface LookupNormalizedExtraMatchExample {
  targetKey: string;
  referenceKey: string;
  targetRowNumber: number;
}

export interface LookupUnmatchedSheet {
  headers: string[];
  rows: LookupRawValue[][];
  rowNumbers: number[];
}

export interface LookupResult {
  outputHeaders: string[];
  outputRows: string[][];
  outputRawRows: LookupRawValue[][];
  cellMetas: Record<string, SheetCellMeta>;
  totalTargetRows: number;
  matchedRows: number;
  filledCells: number;
  duplicateSkippedRows: number;
  duplicateResolvedRows: number;
  unmatchedRows: number;
  overwrittenCells: number;
  sumNonNumericWarnings: number;
  normalizedExtraMatchCount: number;
  normalizedExtraMatchExamples: LookupNormalizedExtraMatchExample[];
  unmatchedRowIndices: number[];
  unmatchedSheet: LookupUnmatchedSheet;
}

export interface LookupParsedSheet {
  name: string;
  rows: string[][];
  rawValues: LookupRawValue[][];
  rowCount: number;
  columnCount: number;
}

export interface LookupParsedWorkbook {
  format: SpreadsheetInputFormat;
  ooxmlLoss: OoxmlLossScanResult;
  sheets: LookupParsedSheet[];
}

export type LookupWorkerRequest =
  | { type: "parse-file"; fileName: string; buffer: ArrayBuffer }
  | { type: "run-lookup"; reference: LookupTableData; target: LookupTableData; config: LookupConfig }
  | {
    type: "export-xlsx";
    result: LookupResult;
    includeUnmatchedSheet: boolean;
    resultSheetName: string;
    unmatchedSheetName: string;
  };

export interface LookupExportOptions {
  includeUnmatchedSheet?: boolean;
  resultSheetName?: string;
  unmatchedSheetName?: string;
}
