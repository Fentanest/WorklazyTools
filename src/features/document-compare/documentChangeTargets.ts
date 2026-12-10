import type { WordDocumentViewItem, WordTableComparison } from "../excel-merger/types";

export interface DocumentBlockChangeTarget {
  kind: "block";
  key: string;
  itemIndex: number;
  elementId: string;
}

export interface DocumentCellChangeTarget {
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
 *  cell changed (a moved table, or a table whose formatting alone changed). */
export function collectDocumentChangeTargets(items: WordDocumentViewItem[], tables: WordTableComparison[]): DocumentChangeTarget[] {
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
          targets.push({
            kind: "cell",
            key: `cell:${itemIndex}:${table.index}:${alignedRowIndex}:${alignedColumnIndex}`,
            itemIndex,
            tableIndex: table.index,
            alignedRowIndex,
            alignedColumnIndex,
            beforeElementId: documentChangeCellElementId("before", itemIndex, table.index, alignedRowIndex, alignedColumnIndex),
            afterElementId: documentChangeCellElementId("after", itemIndex, table.index, alignedRowIndex, alignedColumnIndex),
          });
        });
      });
      if (targets.length !== before) return;
    }
    targets.push({ kind: "block", key: `block:${itemIndex}`, itemIndex, elementId: `comparison-change-${itemIndex}` });
  });
  return targets;
}
