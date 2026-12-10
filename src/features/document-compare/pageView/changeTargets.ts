import type { WordDocumentViewItem, WordTableComparison, WordTableCell, WordViewKind } from "../../excel-merger/types";
import type { PageOverlayTarget, ParagraphSourceRef } from "./types";

export interface ParsedHwpParagraphLocation {
  /** 0-based section index. */
  section: number;
  /** 0-based paragraph index within the section body. */
  paragraphIndex: number;
}

/**
 * Reads the body-paragraph part of an HWP location label such as `제1구역 3문단`
 * or `Section 1, paragraph 3`. Container labels carry that pattern only as a
 * trailing context (`글상자 1 2문단 (제1구역 5문단 안)`), so the pattern must start
 * the label; otherwise the parent paragraph would be highlighted by mistake.
 */
export function parseHwpParagraphLocation(location: string | null | undefined): ParsedHwpParagraphLocation | undefined {
  if (!location) return undefined;
  const korean = /^\s*제\s*(\d+)\s*구역\s*(\d+)\s*문단/.exec(location);
  if (korean) return toParagraphLocation(korean[1], korean[2]);
  const english = /^\s*Section\s+(\d+)\s*,?\s*paragraph\s+(\d+)/i.exec(location);
  if (english) return toParagraphLocation(english[1], english[2]);
  return undefined;
}

function toParagraphLocation(section: string, paragraph: string): ParsedHwpParagraphLocation | undefined {
  const sectionNumber = Number(section);
  const paragraphNumber = Number(paragraph);
  if (!Number.isInteger(sectionNumber) || !Number.isInteger(paragraphNumber)) return undefined;
  if (sectionNumber < 1 || paragraphNumber < 1) return undefined;
  return { section: sectionNumber - 1, paragraphIndex: paragraphNumber - 1 };
}

function cellText(cell: WordTableCell | undefined) {
  return (cell?.text ?? "").replace(/\s+/g, " ").trim();
}

/** The non-empty header cell that owns `column` in one header row. rhwp leaves a
 * merged cell's covered columns as empty placeholders, so an empty column belongs
 * to the nearest filled cell on its left. */
function headerCellText(row: WordTableCell[] | undefined, column: number) {
  if (!row) return "";
  const direct = cellText(row[column]);
  if (direct) return direct;
  for (let index = column - 1; index >= 0; index -= 1) {
    const text = cellText(row[index]);
    if (text) return text;
  }
  return "";
}

/**
 * Column header for a table cell, read from the table's leading header row(s):
 * `변경 금액`, or `분기별 집행(%) · 3분기` when the first row is a merged group
 * header and the second row names each sub-column.
 */
export function extractTableColumnHeader(grid: WordTableCell[][] | undefined, column: number): string | undefined {
  if (!grid?.length || column < 0) return undefined;
  const group = headerCellText(grid[0], column);
  if (!group) return undefined;
  const direct = cellText(grid[0]?.[column]);
  if (direct) return direct;
  const sub = cellText(grid[1]?.[column]);
  return sub ? `${group} · ${sub}` : group;
}

function changeKind(beforeKind: WordViewKind | undefined, afterKind: WordViewKind | undefined, fallback: WordViewKind): WordViewKind {
  if (afterKind && afterKind !== "unchanged") return afterKind;
  if (beforeKind && beforeKind !== "unchanged") return beforeKind;
  return fallback;
}

function cellSegments(beforeCell: WordTableCell | undefined, afterCell: WordTableCell | undefined) {
  if (afterCell?.segments.length) return afterCell.segments;
  if (beforeCell?.segments.length) return beforeCell.segments;
  return [];
}

/**
 * One `PageOverlayTarget` per navigable change in the comparison views: a changed
 * paragraph is one target, a changed table yields one target per changed cell (the
 * same granularity as the change list), and a table change without cell changes
 * (moved table, formatting-only table) stays one table-level target.
 */
export function buildPageOverlayTargets(items: WordDocumentViewItem[], tables: WordTableComparison[]): PageOverlayTarget[] {
  const targets: Array<Omit<PageOverlayTarget, "number">> = [];
  items.forEach((item, itemIndex) => {
    if (item.kind === "unchanged" && !item.moved) return;
    const table = item.blockType === "table" && item.tableIndex !== undefined
      ? tables.find((candidate) => candidate.index === item.tableIndex)
      : undefined;
    if (table) {
      const beforeCount = targets.length;
      const headerGrid = table.after.length ? table.after : table.before;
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
          const headerColumn = columnPair.afterIndex ?? columnPair.beforeIndex;
          targets.push({
            id: `cell:${itemIndex}:${table.index}:${alignedRowIndex}:${alignedColumnIndex}`,
            kind: changeKind(beforeKind, afterKind, item.kind),
            where: "cell",
            label: afterCell?.location || beforeCell?.location || item.afterLocation || item.beforeLocation,
            ...(headerColumn !== null ? { header: extractTableColumnHeader(headerGrid, headerColumn) } : {}),
            beforeText: beforeCell?.text ?? "",
            afterText: afterCell?.text ?? "",
            segments: cellSegments(beforeCell, afterCell),
            sourceRef: {
              where: "cell",
              tableIndex: table.index,
              beforeTableIndex: rowPair.beforeIndex === null || columnPair.beforeIndex === null ? null : table.beforeIndex,
              afterTableIndex: rowPair.afterIndex === null || columnPair.afterIndex === null ? null : table.afterIndex,
              beforeRow: rowPair.beforeIndex,
              beforeCol: columnPair.beforeIndex,
              afterRow: rowPair.afterIndex,
              afterCol: columnPair.afterIndex,
            },
          });
        });
      });
      if (targets.length !== beforeCount) return;
      // A table that moved or changed only in formatting has no changed cell to box,
      // but it is still one navigable change.
      targets.push({
        id: `block:${itemIndex}`,
        kind: item.kind,
        where: "cell",
        label: item.afterLocation || item.beforeLocation,
        beforeText: item.before,
        afterText: item.after,
        segments: item.segments,
        sourceRef: {
          where: "cell",
          tableIndex: table.index,
          beforeTableIndex: table.beforeIndex,
          afterTableIndex: table.afterIndex,
          beforeRow: null,
          beforeCol: null,
          afterRow: null,
          afterCol: null,
        },
      });
      return;
    }
    const beforeParsed = parseHwpParagraphLocation(item.beforeLocation);
    const afterParsed = parseHwpParagraphLocation(item.afterLocation);
    const sourceRef: ParagraphSourceRef = {
      where: "paragraph",
      beforeLocation: item.beforeLocation,
      afterLocation: item.afterLocation,
      ...(beforeParsed ? { beforeSection: beforeParsed.section, beforeParagraphIndex: beforeParsed.paragraphIndex } : {}),
      ...(afterParsed ? { afterSection: afterParsed.section, afterParagraphIndex: afterParsed.paragraphIndex } : {}),
    };
    targets.push({
      id: `block:${itemIndex}`,
      kind: item.kind,
      where: "paragraph",
      label: item.afterLocation || item.beforeLocation,
      beforeText: item.before,
      afterText: item.after,
      segments: item.segments,
      sourceRef,
    });
  });
  return targets.map((target, index) => ({ ...target, number: index + 1 }));
}
