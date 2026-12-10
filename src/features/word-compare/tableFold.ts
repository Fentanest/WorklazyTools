import type { WordTableLayout, WordTableLayoutCell, WordTableComparison, WordTableCell } from "../excel-merger/types";

import {
  DEFAULT_UNMEASURED_COL_PX,
  DEFAULT_WIDE_TABLE_LAYOUT_MODE,
  HWPUNIT_TO_PX,
  TWIPS_TO_PX,
  WIDE_TABLE_STACK_THRESHOLD,
  type WideTableLayoutMode,
} from "./tableViewConfig.ts";

export interface FoldedTableRow {
  row: number;
  cells: FoldedTableCell[];
}

export interface FoldedTableCell {
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
  /** A vertical merge that started above this visible segment; drawn in muted italic
   *  so the row keeps its context without pretending the merge restarts here. */
  continued: boolean;
  source: WordTableLayoutCell;
}

export interface FoldedTableSegment {
  type: "rows";
  startRow: number;
  endRow: number;
  rows: FoldedTableRow[];
}

export interface FoldedTableBand {
  type: "fold";
  fromRow: number;
  toRow: number;
  hiddenCount: number;
}

export type FoldedTableBlock = FoldedTableSegment | FoldedTableBand;

export type TableRowRange = readonly [number, number];

/** Build a 1x1 cell layout from the side grid when the extractor could not provide one.
 *  Without this, a minimal `WordTableComparison` (or the word-mobile fixture) renders an
 *  empty table body because the fold renderer only walks `layout.cells`. */
export function synthesizeTableLayout(layout: WordTableLayout | undefined, grid: WordTableCell[][]): WordTableLayout {
  if (layout?.cells?.length) return layout;
  const columnCount = Math.max(grid[0]?.length ?? 0, layout?.colWidths.length ?? 0, 1);
  const rowCount = Math.max(grid.length, layout?.rowHeightsPx?.length ?? 0);
  const cells: WordTableLayoutCell[] = [];
  for (let row = 0; row < rowCount; row += 1) {
    const columns = Math.max(grid[row]?.length ?? 0, columnCount);
    for (let col = 0; col < columns; col += 1) {
      cells.push({ row, col, rowSpan: 1, colSpan: 1, ...(row < (layout?.headerRows ?? 0) ? { header: true } : {}) });
    }
  }
  const validWidths = Boolean(layout
    && layout.colWidths.length === columnCount
    && layout.colWidths.every((width) => Number.isFinite(width) && width > 0));
  return {
    unit: validWidths ? layout!.unit : "none",
    colWidths: validWidths ? layout!.colWidths : Array.from({ length: columnCount }, () => 1),
    headerRows: layout?.headerRows ?? 0,
    cells,
    ...(layout?.rowHeightsPx ? { rowHeightsPx: layout.rowHeightsPx } : {}),
    ...(layout?.boxes ? { boxes: layout.boxes } : {}),
  };
}

/** Natural width of a table at 100%. Unknown units fall back to a readable column width
 *  instead of treating placeholder widths as real measurements. */
export function tableNaturalWidthPx(layout: WordTableLayout | undefined, fallbackColCount: number) {
  if (layout?.unit === "hwpunit") {
    return sumFinite(layout.colWidths) * HWPUNIT_TO_PX;
  }
  if (layout?.unit === "twips") {
    return sumFinite(layout.colWidths) * TWIPS_TO_PX;
  }
  return Math.max(1, fallbackColCount) * DEFAULT_UNMEASURED_COL_PX;
}

/** Ratio that fits the natural table width into the available half-width. */
export function computeHalfFitScale(naturalWidthPx: number, halfAvailablePx: number) {
  return Math.min(1, halfAvailablePx / Math.max(1, naturalWidthPx));
}

/** A desktop table is stacked above/below only when the user pinned it, or when
 *  fitting it next to its pair would shrink the text below the agreed ratio.
 *  Mobile always uses the Before/After single-pane switcher. */
export function shouldStackWideTable(
  halfFitScale: number,
  isMobile: boolean,
  mode: WideTableLayoutMode = DEFAULT_WIDE_TABLE_LAYOUT_MODE,
  threshold: number = WIDE_TABLE_STACK_THRESHOLD,
): boolean {
  if (isMobile) return false;
  if (mode === "side-by-side") return false;
  if (mode === "stacked") return true;
  return halfFitScale < threshold;
}

/** Rows that own at least one changed grid slot, including every row covered by a
 *  merged cell that changed. */
export function collectChangedTableRows(table: WordTableComparison): { beforeRows: Set<number>; afterRows: Set<number> } {
  const beforeRows = new Set<number>();
  const afterRows = new Set<number>();
  collectRowsForSide(table, "before", table.beforeKinds, beforeRows);
  collectRowsForSide(table, "after", table.afterKinds, afterRows);
  return { beforeRows, afterRows };
}

function collectRowsForSide(
  table: WordTableComparison,
  side: "before" | "after",
  kinds: WordTableComparison["beforeKinds"],
  rows: Set<number>,
) {
  const layout = table.layout?.[side];
  for (const [rowIndex, row] of kinds.entries()) {
    for (const [columnIndex, kind] of row.entries()) {
      if (kind === "unchanged") continue;
      const master = layout?.cells.find((cell) => cell.row === rowIndex && cell.col === columnIndex);
      const rowSpan = Math.max(1, master?.rowSpan ?? 1);
      for (let covered = rowIndex; covered < Math.min(kinds.length, rowIndex + rowSpan); covered += 1) {
        rows.add(covered);
      }
    }
  }
}

/** Fold unchanged rows for the "show changes only" mode.
 *
 *  - The top `max(1, headerRows)` rows always stay.
 *  - Rows listed in `changedRows` or in a user-expanded range stay.
 *  - Runs of hidden rows become one `fold` band; visible rows become one segment.
 *  - A merged cell crossing a fold boundary is re-drawn inside every visible segment,
 *    with `rowSpan` clipped to that segment and `continued` when it started above it. */
export function buildFoldedTableRows(
  layout: WordTableLayout | undefined,
  rowCount: number,
  changedRows: ReadonlySet<number>,
  foldUnchanged: boolean,
  expandedRanges: readonly TableRowRange[] = [],
): FoldedTableBlock[] {
  const total = Math.max(0, rowCount);
  if (total === 0) return [];
  if (!foldUnchanged) return [segmentFor(layout, 0, total - 1)];

  const keepTop = Math.max(1, layout?.headerRows ?? 0);
  const visible = new Set<number>();
  for (let row = 0; row < Math.min(keepTop, total); row += 1) visible.add(row);
  for (const row of changedRows) {
    if (Number.isInteger(row) && row >= 0 && row < total) visible.add(row);
  }
  for (const [from, to] of expandedRanges) {
    const start = Math.max(0, Math.min(from, to));
    const end = Math.min(total - 1, Math.max(from, to));
    for (let row = start; row <= end; row += 1) visible.add(row);
  }

  const blocks: FoldedTableBlock[] = [];
  let row = 0;
  while (row < total) {
    if (visible.has(row)) {
      let end = row;
      while (end + 1 < total && visible.has(end + 1)) end += 1;
      blocks.push(segmentFor(layout, row, end));
      row = end + 1;
      continue;
    }
    const from = row;
    let end = row;
    while (end + 1 < total && !visible.has(end + 1)) end += 1;
    blocks.push({ type: "fold", fromRow: from, toRow: end, hiddenCount: end - from + 1 });
    row = end + 1;
  }
  return blocks;
}

function segmentFor(layout: WordTableLayout | undefined, startRow: number, endRow: number): FoldedTableSegment {
  const rows: FoldedTableRow[] = [];
  for (let row = startRow; row <= endRow; row += 1) rows.push({ row, cells: [] });
  const cells = [...(layout?.cells ?? [])].sort((left, right) => left.row - right.row || left.col - right.col);
  for (const cell of cells) {
    const cellEnd = cell.row + Math.max(1, cell.rowSpan) - 1;
    if (cellEnd < startRow || cell.row > endRow) continue;
    const firstRow = Math.max(cell.row, startRow);
    const clippedEnd = Math.min(cellEnd, endRow);
    const target = rows[firstRow - startRow];
    if (!target) continue;
    target.cells.push({
      row: firstRow,
      col: cell.col,
      rowSpan: clippedEnd - firstRow + 1,
      colSpan: Math.max(1, cell.colSpan),
      continued: cell.row < startRow,
      source: cell,
    });
  }
  for (const row of rows) row.cells.sort((left, right) => left.col - right.col);
  return { type: "rows", startRow, endRow, rows };
}

function sumFinite(values: number[]) {
  return values.reduce((sum, value) => sum + (Number.isFinite(value) && value > 0 ? value : 0), 0);
}
