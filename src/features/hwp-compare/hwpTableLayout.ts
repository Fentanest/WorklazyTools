import type { WordTableCell, WordTableCellBox, WordTableLayout, WordTableLayoutCell } from "../word-compare/types";
import { safeJson, type TableStory } from "./hwpWorkerHelpers.ts";

export interface CellProperties {
  width?: number;
  height?: number;
  isHeader?: boolean;
  fillType?: string;
  fillColor?: string;
}

export interface CellBbox {
  cellIdx?: number;
  row?: number;
  col?: number;
  pageIndex?: number;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

export interface TableCellBox {
  cellIdx: number;
  row: number;
  col: number;
  rowSpan?: number;
  colSpan?: number;
}

export interface TableLayoutDocument {
  getTablePropertiesByPath(section: number, para: number, pathJson: string): string;
  getTableCellBboxesByPath(section: number, para: number, pathJson: string): string;
}

export function emptyCell(location: string): WordTableCell {
  return { text: "", format: "", location, segments: [], comments: [] };
}

export function flattenTable(table: { grid: WordTableCell[][] }) {
  return table.grid.map(rowText).filter(Boolean).join(" | ");
}

export function rowText(row: WordTableCell[]) {
  return row.map((cell) => cell.text).join("\u241f");
}

export function normalizeFill(properties: CellProperties | undefined) {
  if (!properties || properties.fillType === undefined || properties.fillType === "none") return undefined;
  const color = properties.fillColor;
  return typeof color === "string" && /^#[0-9a-fA-F]{6}$/.test(color) ? color.toUpperCase() : undefined;
}

/** Solve the boundary array of the table grid from cells whose width is known.
 * Every cell fixes one boundary from the other; gaps between known boundaries are
 * interpolated evenly and a trailing gap is filled with the mean known column width. */
export function solveColumnWidths(cells: Array<{ col: number; colSpan: number; width: number }>, colCount: number) {
  if (colCount <= 0) return undefined;
  const boundaries: Array<number | null> = Array.from({ length: colCount + 1 }, () => null);
  boundaries[0] = 0;
  let changed = true;
  while (changed) {
    changed = false;
    for (const cell of cells) {
      const start = cell.col;
      const end = cell.col + cell.colSpan;
      if (start < 0 || end > colCount) continue;
      if (boundaries[start] !== null && boundaries[end] === null) {
        boundaries[end] = boundaries[start]! + cell.width;
        changed = true;
      } else if (boundaries[end] !== null && boundaries[start] === null) {
        boundaries[start] = boundaries[end]! - cell.width;
        changed = true;
      }
    }
  }
  const known = boundaries.flatMap((value, index) => value !== null ? [index] : []);
  let mean = 1;
  if (known.length > 1) {
    const widths = known.slice(1).map((index, position) => boundaries[index]! - boundaries[known[position]]!).filter((width) => width > 0);
    if (widths.length) mean = widths.reduce((sum, width) => sum + width, 0) / widths.length;
  }
  for (let index = 0; index < boundaries.length; index += 1) {
    if (boundaries[index] !== null) continue;
    const left = [...known].reverse().find((candidate) => candidate < index);
    const right = known.find((candidate) => candidate > index);
    if (left !== undefined && right !== undefined) {
      boundaries[index] = boundaries[left]! + (boundaries[right]! - boundaries[left]!) * ((index - left) / (right - left));
    } else if (left !== undefined) {
      boundaries[index] = boundaries[left]! + mean * (index - left);
    } else if (right !== undefined) {
      boundaries[index] = boundaries[right]! - mean * (right - index);
    }
  }
  const widths = Array.from({ length: colCount }, (_, index) => boundaries[index + 1]! - boundaries[index]!);
  return widths.every((width) => Number.isFinite(width) && width > 0) ? widths : undefined;
}

/** The table's original layout: column widths, row heights, header rows, master cell
 * spans/fills and page-space boxes. A caller that cannot read a fact leaves it out
 * rather than inventing one; a table whose widths cannot be solved reports unit
 * "none" so consumers never treat placeholder 1s as real widths. */
export function buildTableLayout(
  document: TableLayoutDocument,
  story: TableStory,
  section: number,
  parentPara: number,
  pathJson: string,
  cells: TableCellBox[],
  properties: Map<number, CellProperties>,
  rowCount: number,
  colCount: number,
): WordTableLayout {
  // rhwp's path-based layout API only resolves body controls; header/footer tables
  // are flattened to headerFooter text and are never rendered as WordTableComparison,
  // so their path lookup throws. For those stories keep the layout facts empty instead
  // of swallowing errors on the body path.
  const tableProperties = story === "body"
    ? safeJson<{ repeatHeader?: boolean }>(document.getTablePropertiesByPath(section, parentPara, pathJson), {})
    : {};
  const bboxes = story === "body"
    ? safeJson<CellBbox[]>(document.getTableCellBboxesByPath(section, parentPara, pathJson), [])
    : [];

  const cellsByRow = new Map<number, TableCellBox[]>();
  for (const cell of cells) {
    const row = cellsByRow.get(cell.row);
    if (row) row.push(cell);
    else cellsByRow.set(cell.row, [cell]);
  }
  let headerByConsecutive = 0;
  for (let row = 0; row < rowCount; row += 1) {
    const masters = cellsByRow.get(row);
    if (!masters || !masters.every((cell) => properties.get(cell.cellIdx)?.isHeader === true)) break;
    headerByConsecutive += 1;
  }
  const headerByRepeat = tableProperties.repeatHeader === true
    ? Math.min(rowCount, Math.max(1, ...(cellsByRow.get(0) ?? []).map((cell) => cell.rowSpan ?? 1)))
    : 0;
  const headerRows = Math.max(headerByRepeat, headerByConsecutive);

  const byCellIndex = new Map(cells.map((cell) => [cell.cellIdx, cell]));
  const byRowCol = new Map(cells.map((cell) => [`${cell.row}:${cell.col}`, cell]));
  const boxes: WordTableCellBox[] = [];
  for (const bbox of bboxes) {
    // The bbox list restarts `cellIdx` on every page fragment, so an index match is
    // only valid when its row/col agree; otherwise the fragment's row/col is the address.
    const indexed = bbox.cellIdx !== undefined ? byCellIndex.get(bbox.cellIdx) : undefined;
    const master = indexed && indexed.row === bbox.row && indexed.col === bbox.col
      ? indexed
      : bbox.row !== undefined && bbox.col !== undefined ? byRowCol.get(`${bbox.row}:${bbox.col}`) : undefined;
    if (!master) continue;
    if (![bbox.pageIndex, bbox.x, bbox.y, bbox.w, bbox.h].every((value) => typeof value === "number" && Number.isFinite(value))) continue;
    boxes.push({ row: master.row, col: master.col, page: bbox.pageIndex!, x: bbox.x!, y: bbox.y!, w: bbox.w!, h: bbox.h! });
  }

  const rowHeights: number[] = Array.from({ length: rowCount }, () => 0);
  for (const box of boxes) {
    if (box.row < 0 || box.row >= rowCount) continue;
    if ((byRowCol.get(`${box.row}:${box.col}`)?.rowSpan ?? 1) !== 1) continue;
    if (box.h > rowHeights[box.row]) rowHeights[box.row] = box.h;
  }
  const fallbackHeights: number[] = Array.from({ length: rowCount }, () => 0);
  for (const cell of cells) {
    if (cell.row < 0 || cell.row >= rowCount || (cell.rowSpan ?? 1) !== 1) continue;
    const unitHeight = properties.get(cell.cellIdx)?.height;
    if (typeof unitHeight === "number" && Number.isFinite(unitHeight) && unitHeight > 0) {
      fallbackHeights[cell.row] = Math.max(fallbackHeights[cell.row], Math.round(unitHeight * (96 / 7200) * 10) / 10);
    }
  }
  for (let row = 0; row < rowCount; row += 1) {
    if (rowHeights[row] === 0) rowHeights[row] = fallbackHeights[row];
  }

  const measured = cells.flatMap((cell) => {
    const width = properties.get(cell.cellIdx)?.width;
    return typeof width === "number" && Number.isFinite(width) && width > 0 ? [{ col: cell.col, colSpan: cell.colSpan ?? 1, width }] : [];
  });
  const solved = solveColumnWidths(measured, colCount);
  const widthKnown = solved !== undefined && solved.every((width) => Number.isFinite(width) && width > 0);
  const layoutCells: WordTableLayoutCell[] = cells
    .map((cell) => {
      const facts = properties.get(cell.cellIdx);
      const fill = normalizeFill(facts);
      const header = facts?.isHeader === true || cell.row < headerRows;
      return {
        row: cell.row,
        col: cell.col,
        rowSpan: cell.rowSpan ?? 1,
        colSpan: cell.colSpan ?? 1,
        ...(fill ? { fill } : {}),
        ...(header ? { header: true } : {}),
      };
    })
    .sort((left, right) => left.row - right.row || left.col - right.col);

  return {
    unit: widthKnown ? "hwpunit" : "none",
    colWidths: widthKnown ? solved! : Array.from({ length: colCount }, () => 1),
    ...(rowHeights.some((height) => height > 0) ? { rowHeightsPx: rowHeights } : {}),
    headerRows,
    cells: layoutCells,
    ...(boxes.length ? { boxes } : {}),
  };
}
