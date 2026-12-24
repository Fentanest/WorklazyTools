import assert from "node:assert/strict";
import test from "node:test";

import {
  buildTableLayout,
  emptyCell,
  flattenTable,
  normalizeFill,
  rowText,
  solveColumnWidths,
  type CellProperties,
  type TableCellBox,
  type TableLayoutDocument,
} from "../../src/features/hwp-compare/hwpTableLayout.ts";

const cells: TableCellBox[] = [
  { cellIdx: 0, row: 0, col: 0 },
  { cellIdx: 1, row: 0, col: 1 },
  { cellIdx: 2, row: 1, col: 0, colSpan: 2 },
];

function documentWith(props: Record<string, unknown> = {}, bboxes: unknown[] = []): TableLayoutDocument {
  return {
    getTablePropertiesByPath: () => JSON.stringify(props),
    getTableCellBboxesByPath: () => JSON.stringify(bboxes),
  };
}

test("normalizeFill accepts only six-digit hex colors for filled cells", () => {
  assert.equal(normalizeFill(undefined), undefined);
  assert.equal(normalizeFill({ fillType: "none", fillColor: "#112233" }), undefined);
  assert.equal(normalizeFill({ fillColor: "#112233" }), undefined);
  assert.equal(normalizeFill({ fillType: "solid", fillColor: "#aabbcc" }), "#AABBCC");
  assert.equal(normalizeFill({ fillType: "solid", fillColor: "red" }), undefined);
});

test("solveColumnWidths propagates known boundaries and fills gaps with the mean width", () => {
  assert.equal(solveColumnWidths([], 0), undefined);
  assert.deepEqual(solveColumnWidths([{ col: 0, colSpan: 1, width: 100 }, { col: 1, colSpan: 1, width: 200 }], 2), [100, 200]);
  assert.deepEqual(solveColumnWidths([{ col: 0, colSpan: 2, width: 300 }, { col: 2, colSpan: 1, width: 100 }], 3), [150, 150, 100]);
  assert.deepEqual(solveColumnWidths([{ col: 0, colSpan: 1, width: 100 }, { col: 3, colSpan: 1, width: 100 }], 4), [100, 100, 100, 100]);
  assert.deepEqual(solveColumnWidths([{ col: 0, colSpan: 1, width: 100 }], 3), [100, 100, 100]);
});

test("buildTableLayout uses repeat header, hwpunit widths and fallback row heights", () => {
  const properties = new Map<number, CellProperties>([
    [0, { width: 2000, height: 7200, isHeader: true, fillType: "solid", fillColor: "#abcdef" }],
    [1, { width: 3000, height: 14400, isHeader: true }],
    [2, { width: 5000 }],
  ]);
  const layout = buildTableLayout(documentWith({ repeatHeader: true }), "body", 0, 0, "[]", cells, properties, 2, 2);
  assert.equal(layout.unit, "hwpunit");
  assert.deepEqual(layout.colWidths, [2000, 3000]);
  assert.equal(layout.headerRows, 1);
  assert.deepEqual(layout.rowHeightsPx, [192, 0]);
  assert.deepEqual(layout.cells, [
    { row: 0, col: 0, rowSpan: 1, colSpan: 1, fill: "#ABCDEF", header: true },
    { row: 0, col: 1, rowSpan: 1, colSpan: 1, header: true },
    { row: 1, col: 0, rowSpan: 1, colSpan: 2 },
  ]);
  assert.equal(layout.boxes, undefined);
});

test("buildTableLayout maps page fragment boxes by row and col when cellIdx restarts", () => {
  const bboxes = [
    { cellIdx: 0, row: 0, col: 0, pageIndex: 0, x: 10, y: 20, w: 100, h: 30 },
    { cellIdx: 0, row: 1, col: 0, pageIndex: 1, x: 11, y: 21, w: 101, h: 31 },
    { cellIdx: 99, row: 9, col: 9, pageIndex: 0, x: 0, y: 0, w: 10, h: 10 },
  ];
  const layout = buildTableLayout(documentWith({}, bboxes), "body", 0, 0, "[]", cells, new Map(), 2, 2);
  assert.equal(layout.unit, "hwpunit");
  assert.deepEqual(layout.colWidths, [1, 1]);
  assert.equal(layout.headerRows, 0);
  assert.deepEqual(layout.boxes, [
    { row: 0, col: 0, page: 0, x: 10, y: 20, w: 100, h: 30 },
    { row: 1, col: 0, page: 1, x: 11, y: 21, w: 101, h: 31 },
  ]);
  assert.deepEqual(layout.rowHeightsPx, [30, 31]);
});

test("header and footer tables keep empty layout facts instead of using body path data", () => {
  const properties = new Map<number, CellProperties>([[0, { width: 2000, isHeader: true }]]);
  const layout = buildTableLayout(
    documentWith({ repeatHeader: true }, [{ cellIdx: 0, row: 0, col: 0, pageIndex: 0, x: 1, y: 2, w: 3, h: 4 }]),
    "header", 0, 0, "[]", cells, properties, 2, 2,
  );
  assert.equal(layout.unit, "hwpunit");
  assert.deepEqual(layout.colWidths, [2000, 2000]);
  assert.equal(layout.headerRows, 0);
  assert.equal(layout.boxes, undefined);
});

test("flattenTable joins non-empty rows with the row separator", () => {
  const cell = (text: string, location: string) => ({ ...emptyCell(location), text });
  assert.equal(rowText([cell("A", "A1"), cell("B", "B1")]), "A\u241fB");
  assert.equal(flattenTable({ grid: [[cell("A", "A1"), cell("", "B1")], [cell("", "A2"), cell("C", "B2")]] }), "A\u241f | \u241fC");
});
