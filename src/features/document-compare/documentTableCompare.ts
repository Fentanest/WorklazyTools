import type {
  WordCellComment,
  WordDiffItem,
  WordTableAxisPair,
  WordTableCell,
  WordTableComparison,
  WordTableLayout,
  WordViewKind,
} from "../word-compare/types";
import { alignSequence, type SequencePair } from "./documentAlignment.ts";
import type { ComparisonTable } from "./documentComparison.ts";
import { diffText } from "./documentTextDiff.ts";

export interface ComparisonLanguage {
  emptyCell: (row: number, column: number) => string;
  table: (index: number) => string;
}

export function compareTable(
  before: ComparisonTable | undefined,
  after: ComparisonTable | undefined,
  index: number,
  changes: WordDiffItem[],
  formatting: boolean,
  labels: ComparisonLanguage,
): WordTableComparison {
  const beforeGrid = before?.grid ?? [];
  const afterGrid = after?.grid ?? [];
  const rowPairs = before && after
    ? alignSequence(beforeGrid, afterGrid, rowText).map(toAxisPair)
    : before ? beforeGrid.map((_, row) => ({ beforeIndex: row, afterIndex: null })) : afterGrid.map((_, row) => ({ beforeIndex: null, afterIndex: row }));
  const beforeColumns = transpose(beforeGrid, labels);
  const afterColumns = transpose(afterGrid, labels);
  const columnPairs = before && after
    ? alignSequence(beforeColumns, afterColumns, rowText).map(toAxisPair)
    : before ? beforeColumns.map((_, col) => ({ beforeIndex: col, afterIndex: null })) : afterColumns.map((_, col) => ({ beforeIndex: null, afterIndex: col }));
  const beforeKinds = beforeGrid.map((row) => row.map<WordViewKind>(() => "unchanged"));
  const afterKinds = afterGrid.map((row) => row.map<WordViewKind>(() => "unchanged"));
  const beforePages = cellPageNumbers(before?.layout);
  const afterPages = cellPageNumbers(after?.layout);

  for (const [alignedRowIndex, rowPair] of rowPairs.entries()) {
    for (const [alignedColumnIndex, columnPair] of columnPairs.entries()) {
      const beforeCell = rowPair.beforeIndex === null || columnPair.beforeIndex === null ? undefined : beforeGrid[rowPair.beforeIndex]?.[columnPair.beforeIndex];
      const afterCell = rowPair.afterIndex === null || columnPair.afterIndex === null ? undefined : afterGrid[rowPair.afterIndex]?.[columnPair.afterIndex];
      if (!beforeCell && !afterCell) continue;
      const commentChanged = beforeCell && afterCell && !sameComments(beforeCell.comments, afterCell.comments);
      const kind: WordViewKind = !beforeCell
        ? "added"
        : !afterCell
          ? "deleted"
          : beforeCell.text !== afterCell.text
            ? "changed"
            : commentChanged
              ? "comment"
              : formatting && beforeCell.format !== afterCell.format ? "format" : "unchanged";
      const segments = diffText(beforeCell?.text ?? "", afterCell?.text ?? "");
      if (beforeCell) {
        beforeCell.segments = segments;
        beforeKinds[rowPair.beforeIndex!][columnPair.beforeIndex!] = kind;
      }
      if (afterCell) {
        afterCell.segments = segments;
        afterKinds[rowPair.afterIndex!][columnPair.afterIndex!] = kind;
      }
      if (kind !== "unchanged" && kind !== "comment") {
        const beforePage = rowPair.beforeIndex === null || columnPair.beforeIndex === null
          ? undefined
          : beforePages.get(`${rowPair.beforeIndex}:${columnPair.beforeIndex}`);
        const afterPage = rowPair.afterIndex === null || columnPair.afterIndex === null
          ? undefined
          : afterPages.get(`${rowPair.afterIndex}:${columnPair.afterIndex}`);
        const pageNumber = afterPage ?? beforePage;
        const columnHeader = rowPair.afterIndex !== null && columnPair.afterIndex !== null
          ? resolveTableColumnHeader(afterGrid, after?.layout, rowPair.afterIndex, columnPair.afterIndex)
          : rowPair.beforeIndex !== null && columnPair.beforeIndex !== null
            ? resolveTableColumnHeader(beforeGrid, before?.layout, rowPair.beforeIndex, columnPair.beforeIndex)
            : undefined;
        changes.push({
          kind,
          section: "table",
          location: afterCell?.location || beforeCell?.location || labels.table(index + 1),
          beforeLocation: beforeCell?.location ?? "",
          afterLocation: afterCell?.location ?? "",
          before: beforeCell?.text ?? "",
          after: afterCell?.text ?? "",
          segments,
          tableIndex: index,
          beforeRow: rowPair.beforeIndex,
          beforeCol: columnPair.beforeIndex,
          afterRow: rowPair.afterIndex,
          afterCol: columnPair.afterIndex,
          alignedRowIndex,
          alignedColumnIndex,
          ...(beforePage !== undefined ? { beforePage } : {}),
          ...(afterPage !== undefined ? { afterPage } : {}),
          ...(pageNumber !== undefined ? { pageNumber } : {}),
          ...(columnHeader !== undefined ? { columnHeader } : {}),
        });
      }
    }
  }

  const allKinds = [...beforeKinds.flat(), ...afterKinds.flat()];
  const kind = !before ? "added" : !after ? "deleted" : allKinds.some((value) => value !== "unchanged") ? "changed" : "unchanged";
  return {
    index,
    kind,
    beforeIndex: before ? before.sourceIndex ?? index : null,
    afterIndex: after ? after.sourceIndex ?? index : null,
    before: beforeGrid,
    after: afterGrid,
    rowPairs,
    columnPairs,
    beforeKinds,
    afterKinds,
    layout: before?.layout || after?.layout ? { before: before?.layout, after: after?.layout } : undefined,
  };
}

/** 1-based page number of each master cell, taking the earliest page a cell fragment
 * appears on (a cell split over a page break has one box per fragment). */
export function cellPageNumbers(layout: WordTableLayout | undefined) {
  const pages = new Map<string, number>();
  for (const box of layout?.boxes ?? []) {
    const key = `${box.row}:${box.col}`;
    const page = box.page + 1;
    const current = pages.get(key);
    if (current === undefined || page < current) pages.set(key, page);
  }
  return pages;
}

/** Name a data cell by the header cells above it. Explicit header rows win; a table
 * without them treats its first row as the header for rows below it. */
export function resolveTableColumnHeader(grid: WordTableCell[][], layout: WordTableLayout | undefined, row: number, col: number): string | undefined {
  const explicitHeaderRows = layout?.headerRows ?? 0;
  const headerRowCount = explicitHeaderRows > 0 ? explicitHeaderRows : grid.length > 1 && row > 0 ? 1 : 0;
  if (headerRowCount === 0) return undefined;
  const texts: string[] = [];
  if (layout?.cells.length) {
    const cells = [...layout.cells]
      .filter((cell) => cell.row < headerRowCount && col >= cell.col && col < cell.col + cell.colSpan)
      .sort((left, right) => left.row - right.row || left.col - right.col);
    for (const cell of cells) {
      const text = grid[cell.row]?.[cell.col]?.text ?? "";
      const normalized = text.replace(/\s+/g, " ").trim();
      if (normalized) texts.push(normalized);
    }
  } else {
    for (let headerRow = 0; headerRow < headerRowCount; headerRow += 1) {
      const text = grid[headerRow]?.[col]?.text ?? "";
      const normalized = text.replace(/\s+/g, " ").trim();
      if (normalized) texts.push(normalized);
    }
  }
  const unique = [...new Set(texts)];
  return unique.length ? unique.join(" ") : undefined;
}

export function rowText(row: WordTableCell[]) {
  return row.map((cell) => cell.text).join("\u241f");
}

export function transpose(grid: WordTableCell[][], labels: ComparisonLanguage) {
  const width = Math.max(0, ...grid.map((row) => row.length));
  return Array.from({ length: width }, (_, column) => grid.map((row, rowIndex) => row[column] ?? emptyCell(labels.emptyCell(rowIndex + 1, column + 1))));
}

export function emptyCell(location: string): WordTableCell {
  return { text: "", format: "", location, segments: [], comments: [] };
}

export function toAxisPair(pair: SequencePair): WordTableAxisPair {
  return { beforeIndex: pair.beforeIndex, afterIndex: pair.afterIndex };
}

export function tableViewKind(table: WordTableComparison): WordViewKind {
  if (table.beforeIndex === null) return "added";
  if (table.afterIndex === null) return "deleted";
  const kinds = [...table.beforeKinds.flat(), ...table.afterKinds.flat()];
  if (kinds.some((kind) => kind === "added" || kind === "deleted" || kind === "changed")) return "changed";
  if (kinds.some((kind) => kind === "comment")) return "comment";
  if (kinds.some((kind) => kind === "format")) return "format";
  return "unchanged";
}

export function sameComments(before: WordCellComment[], after: WordCellComment[]) {
  return JSON.stringify(before.map(({ author, text }) => ({ author, text })))
    === JSON.stringify(after.map(({ author, text }) => ({ author, text })));
}
