import assert from "node:assert/strict";
import test from "node:test";

import { findPlan, translateFormula, translateReference } from "../../src/features/excel-merger/excelSheetCopy.ts";
import { planKey, type SheetPlan } from "../../src/features/excel-merger/excelWorkerHelpers.ts";

function plan(fileIndex: number, sourceName: string, targetName: string, offsets: { rowOffset?: number; columnOffset?: number; skipRows?: number } = {}): SheetPlan {
  return {
    fileIndex,
    source: { name: sourceName } as never,
    target: { name: targetName } as never,
    rowOffset: offsets.rowOffset ?? 0,
    columnOffset: offsets.columnOffset ?? 0,
    skipRows: offsets.skipRows ?? 0,
  } as SheetPlan;
}

test("formula translation shifts references by mode offsets and keeps sheet mode untouched", () => {
  const current = plan(0, "Data", "Merged", { rowOffset: 10, columnOffset: 2 });
  const warning = () => assert.fail("unexpected missing sheet warning");
  assert.equal(translateFormula("SUM(A1:B2)", current, new Map(), "sheets", warning), "SUM(A1:B2)");
  assert.equal(translateFormula("SUM(A1:B2)", current, new Map(), "vertical", warning), "SUM(C11:D12)");
  assert.equal(translateFormula("SUM($A$1:B2)", current, new Map(), "horizontal", warning), "SUM($C$11:D12)");
  assert.equal(translateFormula('"A1"&A1', current, new Map(), "horizontal", warning), '"A1"&C11');
});

test("formula translation resolves sheet-qualified references, skips headers, and warns on excluded sheets", () => {
  const current = plan(0, "Data", "Merged", { rowOffset: 4, columnOffset: 1 });
  const other = plan(0, "Other", "Other Merged", { rowOffset: 8, columnOffset: 0, skipRows: 2 });
  const lookup = new Map([
    [planKey(0, "Data"), current],
    [planKey(0, "Other"), other],
  ]);
  const warnings: string[] = [];
  const warn = (sheetName: string) => warnings.push(sheetName);
  assert.equal(findPlan(lookup, 0, "other"), other);
  assert.equal(translateFormula("Other!A1+Data!$B$2", current, lookup, "vertical", warn), "'Other Merged'!A7+'Merged'!$C$6");
  assert.equal(translateFormula("Missing!A1", current, lookup, "vertical", warn), "Missing!A1");
  assert.deepEqual(warnings, ["Missing"]);
});

test("formula translation recognizes unquoted Hangul sheet names", () => {
  const current = plan(0, "Data", "Merged");
  const hangul = String.fromCodePoint(0xd55c, 0xae00);
  const source = plan(0, hangul, "Output");
  const lookup = new Map([
    [planKey(0, "Data"), current],
    [planKey(0, hangul), source],
  ]);
  assert.equal(translateReference({ absoluteColumn: "", letters: "AA", absoluteRow: "", digits: "3" }, current, lookup, "sheets", () => {}), "AA3");
  assert.equal(translateFormula(`${hangul}!A1`, current, lookup, "sheets", () => {}), "'Output'!A1");
});
