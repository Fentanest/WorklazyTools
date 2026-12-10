import assert from "node:assert/strict";
import test from "node:test";

import { collectDocumentChangeTargets } from "../../src/features/document-compare/documentChangeTargets.ts";
import {
  buildFoldedTableRows,
  collectChangedTableRows,
  computeHalfFitScale,
  shouldStackWideTable,
  synthesizeTableLayout,
  tableNaturalWidthPx,
} from "../../src/features/word-compare/tableFold.ts";
import type { WordDiffItem, WordDocumentViewItem, WordTableComparison, WordTableCell } from "../../src/features/excel-merger/types.ts";
import {
  DEFAULT_WIDE_TABLE_LAYOUT_MODE,
  readStoredWideTableLayoutMode,
  WIDE_TABLE_LAYOUT_STORAGE_KEY,
  writeStoredWideTableLayoutMode,
} from "../../src/features/word-compare/tableViewConfig.ts";

function cell(text: string, location: string): WordTableCell {
  return { text, format: "", location, segments: [], comments: [] };
}

/** 5x3 table with one header row, a vertical merge at rows 2–4 in column 0 and one
 *  changed cell at row 2, column 1. */
function sampleTable(): WordTableComparison {
  const header = ["구분", "항목", "값"];
  const grid = (changed: boolean) => [
    header.map((text, column) => cell(text, `표 1 · 1행 ${column + 1}열`)),
    ["A", "B", "C"].map((text, column) => cell(text, `표 1 · 2행 ${column + 1}열`)),
    [changed ? "OLD" : "OLD", changed ? "새 값" : "옛 값", "D"].map((text, column) => cell(text, `표 1 · 3행 ${column + 1}열`)),
    ["병합", "E", "F"].map((text, column) => cell(text, `표 1 · 4행 ${column + 1}열`)),
    ["", "G", "H"].map((text, column) => cell(text, `표 1 · 5행 ${column + 1}열`)),
  ];
  const before = grid(false);
  const after = grid(true);
  before[2][1].segments = [{ type: "deleted", text: "옛" }, { type: "equal", text: " 값" }];
  after[2][1].segments = [{ type: "added", text: "새" }, { type: "equal", text: " 값" }];
  const beforeKinds = before.map((row) => row.map(() => "unchanged" as const));
  const afterKinds = after.map((row) => row.map(() => "unchanged" as const));
  beforeKinds[2][1] = "changed";
  afterKinds[2][1] = "changed";
  return {
    index: 0,
    kind: "changed",
    beforeIndex: 0,
    afterIndex: 0,
    before,
    after,
    rowPairs: Array.from({ length: 5 }, (_, row) => ({ beforeIndex: row, afterIndex: row })),
    columnPairs: Array.from({ length: 3 }, (_, column) => ({ beforeIndex: column, afterIndex: column })),
    beforeKinds: beforeKinds as unknown as WordTableComparison["beforeKinds"],
    afterKinds: afterKinds as unknown as WordTableComparison["afterKinds"],
    layout: {
      before: {
        unit: "hwpunit",
        colWidths: [2400, 2400, 2400],
        rowHeightsPx: [22, 22, 22, 22, 22],
        headerRows: 1,
        cells: [
          { row: 0, col: 0, rowSpan: 1, colSpan: 1, header: true },
          { row: 0, col: 1, rowSpan: 1, colSpan: 1, header: true },
          { row: 0, col: 2, rowSpan: 1, colSpan: 1, header: true },
          { row: 1, col: 0, rowSpan: 1, colSpan: 1 },
          { row: 1, col: 1, rowSpan: 1, colSpan: 1 },
          { row: 1, col: 2, rowSpan: 1, colSpan: 1 },
          { row: 2, col: 0, rowSpan: 3, colSpan: 1 },
          { row: 2, col: 1, rowSpan: 1, colSpan: 1 },
          { row: 2, col: 2, rowSpan: 1, colSpan: 1 },
          { row: 3, col: 1, rowSpan: 1, colSpan: 1 },
          { row: 3, col: 2, rowSpan: 1, colSpan: 1 },
          { row: 4, col: 1, rowSpan: 1, colSpan: 1 },
          { row: 4, col: 2, rowSpan: 1, colSpan: 1 },
        ],
        boxes: [{ row: 2, col: 1, page: 2, x: 0, y: 0, w: 10, h: 10 }],
      },
    },
  };
}

function sampleItems(): WordDocumentViewItem[] {
  return [{
    kind: "changed",
    section: "table",
    blockType: "table",
    tableIndex: 0,
    beforeLocation: "표 1",
    afterLocation: "표 1",
    before: "",
    after: "",
    segments: [],
    comments: [],
  }];
}

function sampleChange(): WordDiffItem {
  return {
    kind: "changed",
    section: "table",
    location: "표 1 · 3행 2열",
    beforeLocation: "표 1 · 3행 2열",
    afterLocation: "표 1 · 3행 2열",
    before: "옛 값",
    after: "새 값",
    segments: [{ type: "deleted", text: "옛" }, { type: "added", text: "새" }, { type: "equal", text: " 값" }],
    tableIndex: 0,
    beforeRow: 2,
    beforeCol: 1,
    afterRow: 2,
    afterCol: 1,
    alignedRowIndex: 2,
    alignedColumnIndex: 1,
    pageNumber: 3,
    columnHeader: "항목",
  };
}

test("natural width follows HWPUNIT, twips and unmeasured tables", () => {
  assert.equal(tableNaturalWidthPx({ unit: "hwpunit", colWidths: [7200], headerRows: 0, cells: [] }, 1), 96);
  assert.equal(tableNaturalWidthPx({ unit: "twips", colWidths: [1440], headerRows: 0, cells: [] }, 1), 96);
  assert.equal(tableNaturalWidthPx({ unit: "none", colWidths: [1, 1, 1], headerRows: 0, cells: [] }, 3), 330);
  assert.equal(tableNaturalWidthPx(undefined, 2), 220);
});

test("a desktop table stacks above and below only below the 70% half-width fit", () => {
  assert.equal(computeHalfFitScale(1000, 600), 0.6);
  assert.equal(computeHalfFitScale(1000, 1200), 1);
  assert.equal(shouldStackWideTable(computeHalfFitScale(1000, 600), false), true);
  assert.equal(shouldStackWideTable(computeHalfFitScale(1000, 800), false), false, "80% fit stays side by side");
  assert.equal(shouldStackWideTable(computeHalfFitScale(1000, 600), true), false, "mobile keeps the horizontal-scroll table");
});

test("wide-table layout mode overrides the automatic half-width rule", () => {
  assert.equal(shouldStackWideTable(0.69, false, "auto"), true, "69% auto fit stacks");
  assert.equal(shouldStackWideTable(0.70, false, "auto"), false, "70% auto fit stays side by side");
  assert.equal(shouldStackWideTable(0.84, false, "auto"), false, "84% auto fit stays side by side");
  assert.equal(shouldStackWideTable(0.35, false, "side-by-side"), false, "side-by-side is pinned even when very narrow");
  assert.equal(shouldStackWideTable(1, false, "stacked"), true, "stacked is pinned even at full width");
  for (const mode of ["auto", "side-by-side", "stacked"] as const) {
    assert.equal(shouldStackWideTable(0.1, true, mode), false, `mobile keeps the single-pane switcher (${mode})`);
  }
});

function memoryStorage(initial?: string) {
  const values = new Map<string, string>();
  if (initial !== undefined) values.set(WIDE_TABLE_LAYOUT_STORAGE_KEY, initial);
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}

test("wide-table layout choice round-trips through browser storage", () => {
  const storage = memoryStorage();
  assert.equal(readStoredWideTableLayoutMode(storage), DEFAULT_WIDE_TABLE_LAYOUT_MODE);
  for (const mode of ["auto", "side-by-side", "stacked"] as const) {
    writeStoredWideTableLayoutMode(mode, storage);
    assert.equal(readStoredWideTableLayoutMode(storage), mode);
  }
  assert.equal(readStoredWideTableLayoutMode(memoryStorage("nonsense")), "auto", "unknown stored strings fall back to auto");
});

test("wide-table layout storage failures never throw and fall back to auto", () => {
  const throwing = {
    getItem: () => { throw new Error("blocked"); },
    setItem: () => { throw new Error("blocked"); },
  };
  assert.equal(readStoredWideTableLayoutMode(throwing), "auto");
  assert.doesNotThrow(() => writeStoredWideTableLayoutMode("stacked", throwing));
});

test("changed rows include every row covered by a changed merged cell", () => {
  const table = sampleTable();
  table.layout!.after = table.layout!.before;
  table.beforeKinds[2][0] = "changed";
  table.afterKinds[2][0] = "changed";
  const rows = collectChangedTableRows(table);
  assert.deepEqual([...rows.beforeRows].sort((left, right) => left - right), [2, 3, 4]);
  assert.deepEqual([...rows.afterRows].sort((left, right) => left - right), [2, 3, 4]);
});

test("folding keeps header and changed rows, bands the gaps and re-clips a vertical merge", () => {
  const table = sampleTable();
  const layout = table.layout!.before!;
  const folded = buildFoldedTableRows(layout, 5, new Set([3]), true, []);
  assert.deepEqual(folded.map((block) => block.type === "fold" ? `fold:${block.fromRow}-${block.toRow}:${block.hiddenCount}` : `rows:${block.startRow}-${block.endRow}`),
    ["rows:0-0", "fold:1-2:2", "rows:3-3", "fold:4-4:1"]);
  const changedSegment = folded[2];
  assert.ok(changedSegment && changedSegment.type === "rows");
  const merged = changedSegment.rows[0].cells.find((entry) => entry.col === 0);
  assert.ok(merged, "the vertical merge is drawn inside the visible segment");
  assert.equal(merged!.rowSpan, 1, "the merge is clipped to the visible row");
  assert.equal(merged!.continued, true, "the cell above the fold is shown as continued");

  const expanded = buildFoldedTableRows(layout, 5, new Set([3]), true, [[1, 2]]);
  assert.deepEqual(expanded.map((block) => block.type === "fold" ? `fold:${block.fromRow}-${block.toRow}:${block.hiddenCount}` : `rows:${block.startRow}-${block.endRow}`),
    ["rows:0-3", "fold:4-4:1"]);
  const expandedRows = expanded[0];
  assert.ok(expandedRows && expandedRows.type === "rows");
  const restart = expandedRows.rows[2].cells.find((entry) => entry.col === 0);
  assert.equal(restart?.rowSpan, 2, "the merge is clipped to the visible rows when the fold band below hides the rest");
  assert.equal(restart?.continued, false);

  const all = buildFoldedTableRows(layout, 5, new Set([2]), false, []);
  assert.equal(all.length, 1);
  assert.ok(all[0].type === "rows" && all[0].startRow === 0 && all[0].endRow === 4);
});

test("a continued merged cell is sorted back into its real HTML column order", () => {
  const layout = {
    unit: "hwpunit" as const,
    colWidths: [100, 100, 100],
    headerRows: 1,
    cells: [
      { row: 0, col: 0, rowSpan: 1, colSpan: 1, header: true },
      { row: 0, col: 1, rowSpan: 1, colSpan: 1, header: true },
      { row: 0, col: 2, rowSpan: 1, colSpan: 1, header: true },
      { row: 1, col: 0, rowSpan: 1, colSpan: 1 },
      { row: 1, col: 1, rowSpan: 1, colSpan: 1 },
      { row: 1, col: 2, rowSpan: 1, colSpan: 1 },
      { row: 2, col: 2, rowSpan: 3, colSpan: 1 },
      { row: 2, col: 0, rowSpan: 1, colSpan: 1 },
      { row: 2, col: 1, rowSpan: 1, colSpan: 1 },
      { row: 3, col: 0, rowSpan: 1, colSpan: 1 },
      { row: 3, col: 1, rowSpan: 1, colSpan: 1 },
      { row: 4, col: 0, rowSpan: 1, colSpan: 1 },
      { row: 4, col: 1, rowSpan: 1, colSpan: 1 },
    ],
  };
  const folded = buildFoldedTableRows(layout, 5, new Set([3]), true, []);
  const visible = folded.find((block) => block.type === "rows" && block.startRow === 3);
  assert.ok(visible && visible.type === "rows");
  assert.deepEqual(visible.rows[0].cells.map((entry) => entry.col), [0, 1, 2], "the continued cell keeps column 2 after the ordinary cells");
  const continued = visible.rows[0].cells[2];
  assert.equal(continued.continued, true);
  assert.equal(continued.source.row, 2);
});

test("a table without a layout gets 1x1 cells from its grid instead of an empty body", () => {
  const grid = [
    [cell("A1", "1행 1열"), cell("B1", "1행 2열")],
    [cell("A2", "2행 1열"), cell("B2", "2행 2열")],
  ];
  const synthesized = synthesizeTableLayout(undefined, grid);
  assert.equal(synthesized.unit, "none");
  assert.equal(synthesized.cells.length, 4, "one cell per grid slot");
  assert.ok(synthesized.cells.every((entry) => entry.rowSpan === 1 && entry.colSpan === 1));
  const folded = buildFoldedTableRows(synthesized, 2, new Set(), false, []);
  assert.equal(folded.length, 1);
  assert.ok(folded[0].type === "rows");
  assert.deepEqual(folded[0].rows.map((row) => row.cells.map((entry) => entry.col)), [[0, 1], [0, 1]]);
});

test("change targets carry list metadata from the change list and from the layout alone", () => {
  const table = sampleTable();
  const items = sampleItems();
  const withChanges = collectDocumentChangeTargets(items, [table], [sampleChange()], "ko");
  assert.equal(withChanges.length, 1);
  const target = withChanges[0];
  assert.equal(target.kind, "cell");
  assert.equal(target.changeKind, "changed");
  assert.equal(target.label, "표 1 · 3행 2열");
  assert.equal(target.columnHeader, "항목");
  assert.equal(target.pageNumber, 3);
  assert.equal(target.beforeText, "옛 값");
  assert.equal(target.afterText, "새 값");
  assert.equal(target.beforeRow, 2);
  assert.equal(target.beforeCol, 1);
  assert.equal(target.afterRow, 2);
  assert.equal(target.afterCol, 1);

  const withoutChanges = collectDocumentChangeTargets(items, [table]);
  assert.equal(withoutChanges.length, 1);
  assert.equal(withoutChanges[0].columnHeader, "항목", "the header row is read from the layout");
  assert.equal(withoutChanges[0].pageNumber, 3, "the page comes from the measured cell box");
  assert.equal(withoutChanges[0].beforeText, "옛 값");
  assert.equal(withoutChanges[0].afterText, "새 값");
});
