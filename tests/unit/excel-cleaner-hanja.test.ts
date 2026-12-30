import assert from "node:assert/strict";
import test from "node:test";

import { runExcelCleanerPipeline } from "../../src/features/excel-cleaner/engine.ts";
import { ExcelCleanerValidationError, validateExcelCleanerPipeline } from "../../src/features/excel-cleaner/schema.ts";
import { EXCEL_CLEANER_RULE_TYPES, type CleanerSheetModel, type ExcelCleanerPipeline, type ExcelCleanerRule } from "../../src/features/excel-cleaner/types.ts";

const rid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

function pipeline(rules: ExcelCleanerRule[]): ExcelCleanerPipeline { return { version: 1, rules }; }
function model(values: unknown[][]): CleanerSheetModel {
  const width = Math.max(1, ...values.map((row) => row.length));
  const columns = Array.from({ length: width }, (_, index) => ({ id: `column:${index + 1}`, name: `C${index + 1}`, sourceColumn: index + 1 }));
  return { name: "Data", headerRow: 1, columns, merges: [], rows: values.map((valuesRow, rowIndex) => ({ id: `row:${rowIndex + 2}`, sourceRow: rowIndex + 2, cells: Object.fromEntries(columns.map((column, columnIndex) => [column.id, { value: (valuesRow[columnIndex] ?? null) as never, sourceRow: rowIndex + 2, sourceColumn: columnIndex + 1 }])) })) };
}

const baseRule = {
  type: "add-korean-amount-column",
  id: rid(110),
  columnId: "column:1",
  outputColumnId: "amount-ko",
  outputName: "금액(한글)",
} as const;

test("formal-hanja adds a style without changing the 31 rule types", () => {
  assert.equal(EXCEL_CLEANER_RULE_TYPES.length, 31);
});

test("validateExcelCleanerPipeline accepts all amount styles and rejects unknown values", () => {
  for (const style of ["formal-hanja", "formal", "plain"] as const) {
    const validated = validateExcelCleanerPipeline(pipeline([{ ...baseRule, style }]));
    assert.equal((validated.rules[0] as Extract<ExcelCleanerRule, { type: "add-korean-amount-column" }>).style, style);
  }
  const legacy = validateExcelCleanerPipeline(pipeline([{ ...baseRule }]));
  assert.equal((legacy.rules[0] as Extract<ExcelCleanerRule, { type: "add-korean-amount-column" }>).style, "formal");
  assert.throws(() => validateExcelCleanerPipeline(pipeline([{ ...baseRule, style: "invalid" }])), ExcelCleanerValidationError);
});

test("add-korean-amount-column formal-hanja writes explicit-digit hanja and records conversion failures", () => {
  const rule: ExcelCleanerRule = { ...baseRule, style: "formal-hanja" };
  const sheet = model([
    ["0"], ["1"], ["10"], ["1250000"], ["100000000"], ["12345678901234567"], ["1,250,000원"], ["-500"], ["12.5"], ["abc"],
  ]);
  const result = runExcelCleanerPipeline([sheet], pipeline([rule]));
  assert.deepEqual(sheet.rows.map((row) => row.cells["amount-ko"].value), [
    "金 零圓整",
    "金 壹圓整",
    "金 壹拾圓整",
    "金 壹佰貳拾伍萬圓整",
    "金 壹億圓整",
    "金 壹京貳仟參佰肆拾伍兆陸仟柒佰捌拾玖億壹佰貳拾參萬肆仟伍佰陸拾柒圓整",
    "金 壹佰貳拾伍萬圓整",
    "", "", "",
  ]);
  assert.equal(sheet.rows[0].cells["amount-ko"].numberFormat, "@");
  assert.equal(result.summary.conversionFailures, 3);
  assert.equal(result.errors.filter((item) => item.reason === "CONVERSION_FAILED").length, 3);
});

test("formal-hanja spells out every nonzero digit and unit inside a four-digit group", () => {
  const rule: ExcelCleanerRule = { ...baseRule, id: rid(111), style: "formal-hanja" };
  const sheet = model([["1000"], ["1010"], ["10001"]]);
  runExcelCleanerPipeline([sheet], pipeline([rule]));
  assert.deepEqual(sheet.rows.map((row) => row.cells["amount-ko"].value), [
    "金 壹仟圓整",
    "金 壹仟壹拾圓整",
    "金 壹萬壹圓整",
  ]);
});
