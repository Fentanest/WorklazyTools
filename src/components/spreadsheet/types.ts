import type { ReactNode } from "react";

export type SheetCellStatus = "normal" | "filled" | "warning" | "unmatched" | "error";

export interface SheetCellMeta {
  status?: SheetCellStatus;
  previousValue?: string;
  note?: string;
  mergedFrom?: { row: number; col: number };
}

export interface SheetPreviewColumn {
  index: number;
  letter: string;
  label: string;
  width?: number;
  highlight?: "key" | "value" | "added" | "none";
  badgeText?: string;
}

export interface ParsedClipboardCellMerge {
  row: number;
  col: number;
  originRow: number;
  originCol: number;
  rowSpan: number;
  colSpan: number;
}

export interface ParsedClipboardTable {
  rows: string[][];
  rowCount: number;
  columnCount: number;
  source: "html-table" | "tsv" | "csv";
  mergedCells: ParsedClipboardCellMerge[];
}

export interface SheetPreviewGridLabels {
  legendFilled: string;
  legendWarning: string;
  legendUnmatched: string;
  legendError: string;
  statusIdle: string;
  statusPrevious: string;
  statusCurrent: string;
  statusMerged: string;
  statusNote: string;
  emptyTable: string;
  rowNumberHeader: string;
  pasteLabel: string;
  pastePlaceholder: string;
  pasteApply: string;
  pasteClear: string;
  inlineDiffToggle: string;
}

export const DEFAULT_SHEET_PREVIEW_GRID_LABELS: Readonly<SheetPreviewGridLabels> = Object.freeze({
  legendFilled: "Filled",
  legendWarning: "Warning",
  legendUnmatched: "Unmatched",
  legendError: "Error",
  statusIdle: "No cell selected",
  statusPrevious: "Previous",
  statusCurrent: "Current",
  statusMerged: "Merged",
  statusNote: "Note",
  emptyTable: "No data",
  rowNumberHeader: "Row",
  pasteLabel: "Paste table",
  pastePlaceholder: "Paste cells copied from a spreadsheet",
  pasteApply: "Apply",
  pasteClear: "Clear",
  inlineDiffToggle: "Inline difference",
});

export interface SheetPreviewGridProps {
  columns: readonly SheetPreviewColumn[];
  rows?: readonly (readonly string[])[];
  rowCount?: number;
  getCellValue?: (rowIndex: number, colIndex: number) => string;
  getCellMeta?: (rowIndex: number, colIndex: number) => SheetCellMeta | undefined;
  rowNumberOffset?: number;
  rowNumbers?: readonly number[];
  renderColumnHeaderAction?: (column: SheetPreviewColumn) => ReactNode;
  onColumnHeaderClick?: (columnIndex: number) => void;
  headerHeight?: number;
  height?: number;
  rowHeight?: number;
  overscanRows?: number;
  overscanCols?: number;
  showInlineDiff?: boolean;
  showPasteArea?: boolean;
  onPasteTable?: (parsed: ParsedClipboardTable) => void;
  labels?: Partial<SheetPreviewGridLabels>;
  ariaLabel?: string;
  dataTestId?: string;
}

export function columnIndexToLetter(index: number): string {
  if (!Number.isInteger(index) || index < 0) throw new RangeError(`Invalid column index: ${index}`);
  let remaining = index;
  let letter = "";
  while (remaining >= 0) {
    letter = String.fromCharCode(65 + (remaining % 26)) + letter;
    remaining = Math.floor(remaining / 26) - 1;
  }
  return letter;
}
