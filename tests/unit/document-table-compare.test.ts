import assert from "node:assert/strict";
import test from "node:test";

import type { WordDiffItem, WordTableCell } from "../../src/features/word-compare/types.ts";
import {
  cellPageNumbers,
  compareTable,
  emptyCell,
  resolveTableColumnHeader,
  rowText,
  sameComments,
  tableViewKind,
  toAxisPair,
  transpose,
  type ComparisonLanguage,
} from "../../src/features/document-compare/documentTableCompare.ts";

const labels: ComparisonLanguage = {
  emptyCell: (row, column) => `Empty cell ${row}:${column}`,
  table: (index) => `Table ${index}`,
};

const cell = (text: string, location = "cell", comments: WordTableCell["comments"] = []): WordTableCell => ({
  text, format: "", location, segments: [], comments,
});

test("rowText, emptyCell, transpose and toAxisPair preserve synthetic column labels", () => {
  assert.equal(rowText([cell("A"), cell("B")]), "A\u241fB");
  assert.deepEqual(emptyCell("Empty cell 1:2"), { text: "", format: "", location: "Empty cell 1:2", segments: [], comments: [] });
  const columns = transpose([[cell("A"), cell("B")], [cell("C")]], labels);
  assert.equal(columns.length, 2);
  assert.deepEqual(columns[1].map((entry) => entry.text), ["B", ""]);
  assert.equal(columns[1][1].location, "Empty cell 2:2");
  assert.deepEqual(toAxisPair({ beforeIndex: 0, afterIndex: null }), { beforeIndex: 0, afterIndex: null });
});

test("cellPageNumbers takes the earliest page of each master cell", () => {
  const pages = cellPageNumbers({
    unit: "none", colWidths: [1, 1], headerRows: 0, cells: [],
    boxes: [
      { row: 0, col: 0, page: 1, x: 0, y: 0, w: 10, h: 10 },
      { row: 0, col: 0, page: 3, x: 0, y: 0, w: 10, h: 10 },
      { row: 1, col: 0, page: 2, x: 0, y: 0, w: 10, h: 10 },
    ],
  });
  assert.deepEqual([...pages], [["0:0", 2], ["1:0", 3]]);
  assert.equal(cellPageNumbers(undefined).size, 0);
});

test("resolveTableColumnHeader follows explicit header rows with colSpan cells", () => {
  const grid = [[cell("Year"), cell("Amount")], [cell("2025"), cell("100")]];
  const layout = {
    unit: "none" as const, colWidths: [1, 1], headerRows: 1,
    cells: [
      { row: 0, col: 0, rowSpan: 1, colSpan: 2 },
      { row: 0, col: 1, rowSpan: 1, colSpan: 1 },
    ],
  };
  assert.equal(resolveTableColumnHeader(grid, layout, 1, 0), "Year");
  assert.equal(resolveTableColumnHeader(grid, layout, 1, 1), "Year Amount");
  assert.equal(resolveTableColumnHeader(grid, undefined, 1, 1), "Amount");
  assert.equal(resolveTableColumnHeader(grid, undefined, 0, 1), undefined);
});

test("compareTable reports changed, added and deleted cells with page and header context", () => {
  const before = {
    location: "Table 1",
    grid: [[cell("Year", "A1"), cell("Amount", "B1")], [cell("2025", "A2"), cell("100", "B2")]],
    sourceIndex: 0,
    layout: {
      unit: "none" as const, colWidths: [1, 1], headerRows: 1,
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 1 },
        { row: 0, col: 1, rowSpan: 1, colSpan: 1 },
      ],
      boxes: [{ row: 1, col: 1, page: 2, x: 0, y: 0, w: 10, h: 10 }],
    },
  };
  const after = {
    location: "Table 1",
    grid: [[cell("Year", "A1"), cell("Amount", "B1")], [cell("2025", "A2"), cell("150", "B2")], [cell("2026", "A3"), cell("300", "B3")]],
    sourceIndex: 0,
  };
  const changes: WordDiffItem[] = [];
  const comparison = compareTable(before, after, 0, changes, false, labels);
  assert.equal(comparison.kind, "changed");
  assert.equal(comparison.beforeIndex, 0);
  assert.equal(comparison.afterIndex, 0);
  assert.deepEqual(comparison.rowPairs, [
    { beforeIndex: 0, afterIndex: 0 },
    { beforeIndex: 1, afterIndex: 1 },
    { beforeIndex: null, afterIndex: 2 },
  ]);
  assert.deepEqual(comparison.beforeKinds[1], ["unchanged", "changed"]);
  assert.deepEqual(comparison.afterKinds[2], ["added", "added"]);
  assert.equal(changes.length, 3);
  assert.equal(changes[0].location, "B2");
  assert.equal(changes[0].pageNumber, 3);
  assert.equal(changes[0].columnHeader, "Amount");
  assert.deepEqual(changes[0].segments, [
    { type: "deleted", text: "100" },
    { type: "added", text: "150" },
  ]);
  assert.equal(changes[1].kind, "added");
  assert.equal(tableViewKind(comparison), "changed");
  assert.equal(sameComments([{ id: "1", author: "A", text: "note" }], [{ id: "2", author: "A", text: "note" }]), true);
  assert.equal(sameComments([{ id: "1", author: "A", text: "old" }], [{ id: "2", author: "A", text: "new" }]), false);
});
