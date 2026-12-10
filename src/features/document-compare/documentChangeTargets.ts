import type { WordDiffItem, WordDocumentViewItem, WordTableComparison, WordViewKind } from "../excel-merger/types";

export interface DocumentChangeTargetMetadata {
  changeKind: WordViewKind;
  /** Human-readable location, e.g. `표 1 · 5행 2열`. */
  label: string;
  columnHeader?: string;
  beforeText: string;
  afterText: string;
  segments: WordDiffItem["segments"];
  pageNumber?: number;
  beforeRow?: number | null;
  beforeCol?: number | null;
  afterRow?: number | null;
  afterCol?: number | null;
}

export interface DocumentBlockChangeTarget extends DocumentChangeTargetMetadata {
  kind: "block";
  key: string;
  itemIndex: number;
  elementId: string;
}

export interface DocumentCellChangeTarget extends DocumentChangeTargetMetadata {
  kind: "cell";
  key: string;
  itemIndex: number;
  tableIndex: number;
  alignedRowIndex: number;
  alignedColumnIndex: number;
  beforeElementId: string;
  afterElementId: string;
}

export type DocumentChangeTarget = DocumentBlockChangeTarget | DocumentCellChangeTarget;

/** The table cell element ids the result page renders for one changed cell. */
export function documentChangeCellElementId(
  side: "before" | "after",
  itemIndex: number,
  tableIndex: number,
  alignedRowIndex: number,
  alignedColumnIndex: number,
) {
  return `comparison-change-${itemIndex}-table-${tableIndex}-${alignedRowIndex}-${alignedColumnIndex}-${side}`;
}

/** One change target per changed table cell; a table block itself is one target only when no
 *  cell changed (a moved table, or a table whose formatting alone changed).
 *
 *  The optional `changes` argument only fills display metadata (column header, page number,
 *  kind); the two-argument call keeps working for callers that do not have the change list. */
export function collectDocumentChangeTargets(
  items: WordDocumentViewItem[],
  tables: WordTableComparison[],
  changes?: WordDiffItem[],
  language?: "ko" | "en",
): DocumentChangeTarget[] {
  const targets: DocumentChangeTarget[] = [];
  items.forEach((item, itemIndex) => {
    if (item.kind === "unchanged" && !item.moved) return;
    const table = item.blockType === "table" && item.tableIndex !== undefined
      ? tables.find((candidate) => candidate.index === item.tableIndex)
      : undefined;
    if (table) {
      const before = targets.length;
      table.rowPairs.forEach((rowPair, alignedRowIndex) => {
        table.columnPairs.forEach((columnPair, alignedColumnIndex) => {
          const beforeCell = rowPair.beforeIndex === null || columnPair.beforeIndex === null
            ? undefined
            : table.before[rowPair.beforeIndex]?.[columnPair.beforeIndex];
          const afterCell = rowPair.afterIndex === null || columnPair.afterIndex === null
            ? undefined
            : table.after[rowPair.afterIndex]?.[columnPair.afterIndex];
          if (!beforeCell && !afterCell) return;
          const beforeKind = rowPair.beforeIndex === null || columnPair.beforeIndex === null
            ? undefined
            : table.beforeKinds[rowPair.beforeIndex]?.[columnPair.beforeIndex];
          const afterKind = rowPair.afterIndex === null || columnPair.afterIndex === null
            ? undefined
            : table.afterKinds[rowPair.afterIndex]?.[columnPair.afterIndex];
          const changed = (beforeKind !== undefined && beforeKind !== "unchanged")
            || (afterKind !== undefined && afterKind !== "unchanged");
          if (!changed) return;
          const change = findTableChange(
            changes,
            table.index,
            alignedRowIndex,
            alignedColumnIndex,
            rowPair.beforeIndex,
            columnPair.beforeIndex,
            rowPair.afterIndex,
            columnPair.afterIndex,
          );
          const columnHeader = change?.columnHeader
            ?? (rowPair.afterIndex !== null && columnPair.afterIndex !== null
              ? tableColumnHeader(table, "after", rowPair.afterIndex, columnPair.afterIndex)
              : rowPair.beforeIndex !== null && columnPair.beforeIndex !== null
                ? tableColumnHeader(table, "before", rowPair.beforeIndex, columnPair.beforeIndex)
                : undefined);
          const afterPage = rowPair.afterIndex !== null && columnPair.afterIndex !== null
            ? tableCellPage(table, "after", rowPair.afterIndex, columnPair.afterIndex)
            : undefined;
          const beforePage = rowPair.beforeIndex !== null && columnPair.beforeIndex !== null
            ? tableCellPage(table, "before", rowPair.beforeIndex, columnPair.beforeIndex)
            : undefined;
          const pageNumber = change?.pageNumber ?? afterPage ?? beforePage;
          targets.push({
            kind: "cell",
            key: `cell:${itemIndex}:${table.index}:${alignedRowIndex}:${alignedColumnIndex}`,
            itemIndex,
            tableIndex: table.index,
            alignedRowIndex,
            alignedColumnIndex,
            beforeElementId: documentChangeCellElementId("before", itemIndex, table.index, alignedRowIndex, alignedColumnIndex),
            afterElementId: documentChangeCellElementId("after", itemIndex, table.index, alignedRowIndex, alignedColumnIndex),
            changeKind: resolvedChangeKind(beforeKind, afterKind),
            label: change?.location || afterCell?.location || beforeCell?.location || tableLabel(table.index, language),
            ...(columnHeader ? { columnHeader } : {}),
            beforeText: change?.before ?? beforeCell?.text ?? "",
            afterText: change?.after ?? afterCell?.text ?? "",
            segments: change?.segments ?? afterCell?.segments ?? beforeCell?.segments ?? [],
            ...(pageNumber !== undefined ? { pageNumber } : {}),
            beforeRow: rowPair.beforeIndex,
            beforeCol: columnPair.beforeIndex,
            afterRow: rowPair.afterIndex,
            afterCol: columnPair.afterIndex,
          });
        });
      });
      if (targets.length !== before) return;
    }
    const blockChange = changes?.find((change) => change.section !== "table"
      && (change.location === item.afterLocation || change.location === item.beforeLocation));
    const pageNumber = item.pageNumber ?? item.afterPage ?? item.beforePage ?? blockChange?.pageNumber;
    targets.push({
      kind: "block",
      key: `block:${itemIndex}`,
      itemIndex,
      elementId: `comparison-change-${itemIndex}`,
      changeKind: item.kind,
      label: item.afterLocation || item.beforeLocation || (language === "en" ? "Document body" : "본문"),
      ...(blockChange?.columnHeader ? { columnHeader: blockChange.columnHeader } : {}),
      beforeText: item.before,
      afterText: item.after,
      segments: item.segments,
      ...(pageNumber !== undefined ? { pageNumber } : {}),
      beforeRow: null,
      beforeCol: null,
      afterRow: null,
      afterCol: null,
    });
  });
  return targets;
}

function findTableChange(
  changes: WordDiffItem[] | undefined,
  tableIndex: number,
  alignedRowIndex: number,
  alignedColumnIndex: number,
  beforeRow: number | null,
  beforeCol: number | null,
  afterRow: number | null,
  afterCol: number | null,
) {
  return changes?.find((change) => change.section === "table"
    && change.tableIndex === tableIndex
    && ((change.alignedRowIndex === alignedRowIndex && change.alignedColumnIndex === alignedColumnIndex)
      || (change.beforeRow === beforeRow && change.beforeCol === beforeCol
        && change.afterRow === afterRow && change.afterCol === afterCol)));
}

function resolvedChangeKind(beforeKind: WordViewKind | undefined, afterKind: WordViewKind | undefined): WordViewKind {
  if (beforeKind !== undefined && beforeKind !== "unchanged") return beforeKind;
  if (afterKind !== undefined && afterKind !== "unchanged") return afterKind;
  return "unchanged";
}

/** Name a data cell by the header cells above it. Explicit header rows win; a table
 *  without them treats its first row as the header for rows below it. */
function tableColumnHeader(table: WordTableComparison, side: "before" | "after", row: number, col: number) {
  const grid = table[side];
  const layout = table.layout?.[side];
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
  return texts.length ? [...new Set(texts)].join(" ") : undefined;
}

function tableCellPage(table: WordTableComparison, side: "before" | "after", row: number, col: number) {
  let page: number | undefined;
  for (const box of table.layout?.[side]?.boxes ?? []) {
    if (box.row !== row || box.col !== col) continue;
    const candidate = box.page + 1;
    if (page === undefined || candidate < page) page = candidate;
  }
  return page;
}

function tableLabel(index: number, language: "ko" | "en" | undefined) {
  return language === "en" ? `Table ${index + 1}` : `표 ${index + 1}`;
}
