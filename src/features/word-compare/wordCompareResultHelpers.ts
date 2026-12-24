import { cn } from "../../lib/utils.ts";
import type { WordCommentViewItem, WordDocumentViewItem } from "./types.ts";

export type DocumentRenderRow =
  | { type: "item"; item: WordDocumentViewItem; index: number }
  | { type: "fold"; from: number; to: number; paragraphs: number; tables: number };

/** Fold unchanged paragraphs/table blocks into one band when changes-only mode is on.
 *  The original indices stay on the item rows so change targets can still find them. */
export function buildDocumentRows(
  items: WordDocumentViewItem[],
  foldUnchanged: boolean,
  expandedRanges: readonly (readonly [number, number])[],
): DocumentRenderRow[] {
  if (!foldUnchanged) return items.map((item, index) => ({ type: "item", item, index }));
  const expanded = new Set<number>();
  for (const [from, to] of expandedRanges) {
    const start = Math.max(0, Math.min(from, to));
    const end = Math.min(items.length - 1, Math.max(from, to));
    for (let index = start; index <= end; index += 1) expanded.add(index);
  }
  const hidden = (item: WordDocumentViewItem, index: number) => (item.kind === "unchanged" && !item.moved) && !expanded.has(index);
  const rows: DocumentRenderRow[] = [];
  let index = 0;
  while (index < items.length) {
    if (!hidden(items[index], index)) {
      rows.push({ type: "item", item: items[index], index });
      index += 1;
      continue;
    }
    const from = index;
    let paragraphs = 0;
    let tables = 0;
    while (index < items.length && hidden(items[index], index)) {
      if (items[index].blockType === "table") tables += 1;
      else paragraphs += 1;
      index += 1;
    }
    rows.push({ type: "fold", from, to: index - 1, paragraphs, tables });
  }
  return rows;
}

export function documentBlockClasses(item: WordDocumentViewItem, side: "before" | "after", missing: boolean, first: boolean, last: boolean, table: boolean) {
  const changedBefore = side === "before" && (item.kind === "changed" || item.kind === "deleted");
  const changedAfter = side === "after" && (item.kind === "changed" || item.kind === "added");
  return cn(
    "relative min-h-0 min-w-0 border-x border-[#dddde1] bg-white px-9 py-px",
    first && "pt-7",
    last && "min-h-20 rounded-b-lg border-b pb-12 shadow-[0_9px_15px_rgba(35,38,45,.08)]",
    table && "py-2",
    missing && "flex flex-col justify-center bg-[repeating-linear-gradient(-45deg,#fafafa,#fafafa_9px,#f6f6f8_9px,#f6f6f8_18px)]",
    changedBefore && "shadow-[inset_3px_0_#0000ff]",
    changedAfter && "shadow-[inset_3px_0_#ff2d2d]",
    item.kind === "format" && "shadow-[inset_3px_0_#7c3aed]",
    item.kind === "comment" && "shadow-[inset_3px_0_#ff9f0a]",
    item.kind === "moved" && "shadow-[inset_3px_0_#0f8b8d]",
  );
}

export function documentMetadataClasses(item: WordDocumentViewItem, inTable: boolean) {
  return cn(
    "pointer-events-none z-[2] flex justify-end",
    // The kind badge lives in the text flow so it can never cover document
    // text: paragraphs float it into the top-right corner and wrap the first
    // lines beside it; table blocks keep it on its own line above the table.
    // Narrow viewports flow it above the text on its own line as well.
    inTable ? "mb-1" : "float-right ml-2",
    "max-[820px]:float-none max-[820px]:static max-[820px]:mb-1",
    item.kind === "unchanged" && !item.moved && "hidden",
  );
}

export function documentParagraphClasses(kind: WordDocumentViewItem["kind"]) {
  return cn(
    "m-0 whitespace-pre-wrap break-anywhere font-serif text-[15px] leading-relaxed text-justify",
    kind === "format" && "rounded-md bg-violet-500/10 px-1.5 py-1",
  );
}

export function inlineCommentClasses(kind: WordCommentViewItem["kind"]) {
  return cn(
    "rounded-lg border border-amber-300 bg-amber-50 p-2.5",
    kind === "changed" && "border-l-[3px] border-l-amber-500",
    kind === "deleted" && "border-l-[3px] border-l-blue-700",
    kind === "added" && "border-l-[3px] border-l-red-600",
  );
}
