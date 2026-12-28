import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import ExcelJS from "exceljs";
import JSZip from "jszip";
import * as XLSX from "xlsx";

import { businessStatusColumnId, companyCompareColumnId } from "../../src/features/excel-cleaner/derivedColumns.ts";
import { runExcelCleanerPipeline } from "../../src/features/excel-cleaner/engine.ts";
import { excelCleanerExtraCopy } from "../../src/features/excel-cleaner/excelCleanerExtraCopy.ts";
import { formulaNeedsValueDowngrade, transformFormulaReferences } from "../../src/features/excel-cleaner/formulaTransform.ts";
import { createCleanerSheetModels, ExcelCleanerError, preflightExcelCleaner, validatePipelineColumnLineage } from "../../src/features/excel-cleaner/model.ts";
import { buildExcelCleanerOutputs, hasCsvInjectionRisk, protectCsvValue } from "../../src/features/excel-cleaner/output.ts";
import { buildPresetPipeline, EXCEL_CLEANER_PRESET_IDS } from "../../src/features/excel-cleaner/presets.ts";
import { EXCEL_CLEANER_RECIPES_KEY, readRecipes } from "../../src/features/excel-cleaner/recipeStore.ts";
import { activeColumnsFor, columnsBeforeRule, defaultRule, lineageSteps, type RuleFieldLabels } from "../../src/features/excel-cleaner/ruleForm.ts";
import { createSampleOrderWorkbookFile } from "../../src/features/excel-cleaner/sampleWorkbook.ts";
import { ExcelCleanerValidationError, validateExcelCleanerPipeline } from "../../src/features/excel-cleaner/schema.ts";
import { EXCEL_CLEANER_RULE_TYPES, type CleanerSheetModel, type ExcelCleanerPipeline, type ExcelCleanerRule } from "../../src/features/excel-cleaner/types.ts";
import { parseSpreadsheetInput, type SpreadsheetBookData } from "../../src/features/spreadsheet-core/inputAdapter.ts";
import { runModuleWorker } from "../../src/utils/workerLifecycle.ts";

const rid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

test("synthetic cleaner fixtures cover formula kinds, caches, names, tables, merges, and both date systems", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "worklazy-excel-cleaner-unit-"));
  try {
    const generation = execFileSync(process.execPath, ["scripts/generate-excel-cleaner-fixtures.mjs", directory], { encoding: "utf8" });
    assert.match(generation, /"complex-formula\.xlsx"/u);
    const parse = async (name: string) => {
      const bytes = await fs.readFile(path.join(directory, name));
      return parseSpreadsheetInput(name, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    };
    const formula = await parse("formula.xlsx");
    assert.deepEqual(formula.sheets[0].cells.filter((cell) => cell.formula).map((cell) => [cell.address, cell.formulaType, cell.cacheState, cell.cachedValue]), [
      ["D2", "normal", "present", 3], ["E2", "normal", "present", 3], ["F2", "normal", "present", 6], ["D3", "normal", "present", 9],
    ]);
    const complex = await parse("complex-formula.xlsx");
    assert.deepEqual(new Set(complex.sheets[0].cells.filter((cell) => cell.formula).map((cell) => cell.formulaType)), new Set(["shared", "array"]));
    assert.equal(complex.definedNames[0].name, "NamedInput");
    assert.equal(complex.sheets[0].tables[0].ref, "E1:E3");
    assert.equal(preflightExcelCleaner(complex, [{ sheetName: "Complex", headerRow: 1 }], pipeline([])).downgradeFormulas, true);
    const missing = await parse("missing-cache.xlsx");
    assert.throws(() => preflightExcelCleaner(missing, [{ sheetName: "Missing Cache", headerRow: 1 }], pipeline([])), (error: unknown) => error instanceof ExcelCleanerError && error.code === "FORMULA_CACHE_MISSING" && error.details[0] === "Missing Cache!B2");
    const merged = await parse("merged.xlsx");
    assert.deepEqual(merged.sheets[0].merges, ["A2:B3"]);
    const dates1900 = await parse("date-1900.xlsx");
    const dates1904 = await parse("date-1904.xlsx");
    assert.equal(dates1900.date1904, false);
    assert.equal(dates1904.date1904, true);
    const serial1900 = createCleanerSheetModels(dates1900, [{ sheetName: "Dates 1900", headerRow: 1 }], false)[0].rows[0].cells["column:2"].value;
    const serial1904 = createCleanerSheetModels(dates1904, [{ sheetName: "Dates 1904", headerRow: 1 }], false)[0].rows[0].cells["column:2"].value;
    assert.equal(serial1900, 45351);
    assert.equal(serial1904, 43889);
    const normalized1900 = runExcelCleanerPipeline(createCleanerSheetModels(dates1900, [{ sheetName: "Dates 1900", headerRow: 1 }], false), pipeline([{ type: "unify-date-format", id: rid(90), columnIds: ["column:2"], outputFormat: "yyyy-mm-dd", inputHint: "serial" }]), { date1904: false });
    const normalized1904 = runExcelCleanerPipeline(createCleanerSheetModels(dates1904, [{ sheetName: "Dates 1904", headerRow: 1 }], false), pipeline([{ type: "unify-date-format", id: rid(91), columnIds: ["column:2"], outputFormat: "yyyy-mm-dd", inputHint: "serial" }]), { date1904: true });
    assert.equal((normalized1900.sheets[0].rows[0].cells["column:2"].value as Date).toISOString(), "2024-02-29T00:00:00.000Z");
    assert.equal((normalized1904.sheets[0].rows[0].cells["column:2"].value as Date).toISOString(), "2024-02-29T00:00:00.000Z");
    const mismatched = await parse("header-mismatch.xlsx");
    assert.throws(() => createCleanerSheetModels(mismatched, [{ sheetName: "Valid", headerRow: 1 }, { sheetName: "Mismatch", headerRow: 1 }], false), (error: unknown) => error instanceof ExcelCleanerError && error.code === "HEADER_MISMATCH");
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("all 31 rule variants round-trip with fixed IDs, defaults, required keys, and unknown-key rejection", () => {
  const rules: ExcelCleanerRule[] = [
    { type: "trim-edge-empty", id: rid(1) }, { type: "remove-empty-rows", id: rid(2) }, { type: "remove-empty-columns", id: rid(3) },
    { type: "collapse-consecutive-empty", id: rid(4), axis: "rows", minRun: 1 }, { type: "unmerge-cells", id: rid(5) }, { type: "unmerge-fill-down", id: rid(6) },
    { type: "rename-column", id: rid(7), columnId: "column:1", newName: "Renamed" }, { type: "reorder-columns", id: rid(8), order: ["column:1"] },
    { type: "delete-columns", id: rid(9), columnIds: ["column:1"] }, { type: "combine-columns", id: rid(10), columnIds: ["column:1", "column:2"], outputColumnId: "out:10", outputName: "Combined" },
    { type: "split-column", id: rid(11), columnId: "column:1", mode: "delimiter", pattern: ",", maxParts: 2, outputColumnIds: ["out:11a", "out:11b"], outputNames: ["One", "Two"] },
    { type: "add-constant-column", id: rid(12), value: "fixed", outputColumnId: "out:12", outputName: "Fixed" }, { type: "add-row-number-column", id: rid(13), outputColumnId: "out:13", outputName: "Row" },
    { type: "trim-whitespace", id: rid(14) }, { type: "collapse-spaces", id: rid(15) }, { type: "normalize-newlines", id: rid(16) },
    { type: "remove-invisible-chars", id: rid(17) }, { type: "normalize-unicode", id: rid(18) }, { type: "find-replace", id: rid(19), find: "a" },
    { type: "regex-replace", id: rid(20), pattern: "a+" }, { type: "dedupe-rows", id: rid(21) }, { type: "dedupe-by-columns", id: rid(22), columnIds: ["column:1"], keep: "latest", dateColumnId: "column:2" },
    { type: "filter-rows", id: rid(23), mode: "keep", columnId: "column:1", operator: "empty" }, { type: "fill-empty-cells", id: rid(24), source: "constant", value: 0 },
    { type: "convert-numeric-strings", id: rid(25) }, { type: "unify-date-format", id: rid(26), columnIds: ["column:1"], outputFormat: "yyyy-mm-dd" },
    { type: "format-phone-number", id: rid(27), columnIds: ["column:1"] }, { type: "format-business-number", id: rid(28), columnIds: ["column:1"] },
    { type: "pad-leading-zeros", id: rid(29), columnIds: ["column:1"], mode: "postal5" },
    { type: "normalize-company-name", id: rid(30), columnIds: ["column:1"] },
    { type: "add-korean-amount-column", id: rid(31), columnId: "column:1", outputColumnId: "amount-ko", outputName: "금액(한글)" },
  ];
  const parsed = validateExcelCleanerPipeline(JSON.stringify({ version: 1, rules }));
  assert.deepEqual(parsed.rules.map((rule) => rule.type), EXCEL_CLEANER_RULE_TYPES);
  assert.equal((parsed.rules[0] as Extract<ExcelCleanerRule, { type: "trim-edge-empty" }>).axis, "both");
  assert.equal((parsed.rules[9] as Extract<ExcelCleanerRule, { type: "combine-columns" }>).removeSources, true);
  assert.equal((parsed.rules[19] as Extract<ExcelCleanerRule, { type: "regex-replace" }>).flags, "g");
  parsed.rules.forEach((rule) => assert.throws(() => validateExcelCleanerPipeline({ version: 1, rules: [{ ...rule, ignored: true }] }), ExcelCleanerValidationError));
  const required: Partial<Record<ExcelCleanerRule["type"], string[]>> = {
    "collapse-consecutive-empty": ["axis", "minRun"], "rename-column": ["columnId", "newName"], "reorder-columns": ["order"], "delete-columns": ["columnIds"],
    "combine-columns": ["columnIds", "outputColumnId", "outputName"], "split-column": ["columnId", "mode", "pattern", "maxParts", "outputColumnIds", "outputNames"],
    "add-constant-column": ["value", "outputColumnId", "outputName"], "add-row-number-column": ["outputColumnId", "outputName"], "find-replace": ["find"], "regex-replace": ["pattern"],
    "dedupe-by-columns": ["columnIds", "keep", "dateColumnId"], "filter-rows": ["mode", "columnId", "operator"], "fill-empty-cells": ["source", "value"],
    "unify-date-format": ["columnIds", "outputFormat"], "format-phone-number": ["columnIds"], "format-business-number": ["columnIds"],
    "pad-leading-zeros": ["columnIds", "mode", "length"], "normalize-company-name": ["columnIds"], "add-korean-amount-column": ["columnId", "outputColumnId", "outputName"],
  };
  parsed.rules.forEach((rule) => (required[rule.type] ?? []).forEach((key) => {
    if (rule.type === "dedupe-by-columns" && key === "dateColumnId" && rule.keep !== "latest") return;
    if (rule.type === "fill-empty-cells" && key === "value" && rule.source !== "constant") return;
    if (rule.type === "pad-leading-zeros" && key === "length" && rule.mode === "postal5") return;
    const missing = { ...rule } as Record<string, unknown>;
    delete missing[key];
    assert.throws(() => validateExcelCleanerPipeline({ version: 1, rules: [missing] }), ExcelCleanerValidationError, `${rule.type}.${key}`);
  }));
  const defaults = validateExcelCleanerPipeline({ version: 1, rules: [
    { type: "trim-edge-empty", id: rid(51) },
    { type: "normalize-newlines", id: rid(52) },
    { type: "find-replace", id: rid(53), find: "x" },
    { type: "regex-replace", id: rid(54), pattern: "x" },
    { type: "add-row-number-column", id: rid(55), outputColumnId: "n", outputName: "N" },
    { type: "unify-date-format", id: rid(56), columnIds: ["column:1"], outputFormat: "yyyymmdd" },
    { type: "format-phone-number", id: rid(57), columnIds: ["column:1"] },
    { type: "format-business-number", id: rid(60), columnIds: ["column:1"] },
    { type: "normalize-company-name", id: rid(61), columnIds: ["column:1"] },
    { type: "add-korean-amount-column", id: rid(62), columnId: "column:1", outputColumnId: "amount", outputName: "Amount" },
  ] }).rules;
  assert.deepEqual(defaults.map((rule) => {
    if (rule.type === "trim-edge-empty") return rule.axis;
    if (rule.type === "normalize-newlines") return rule.replaceWith;
    if (rule.type === "find-replace") return [rule.replace, rule.caseSensitive];
    if (rule.type === "regex-replace") return [rule.flags, rule.replace];
    if (rule.type === "add-row-number-column") return [rule.startAt, rule.position];
    if (rule.type === "unify-date-format") return rule.inputHint;
    if (rule.type === "format-phone-number") return [rule.style, rule.recoverDroppedZero];
    if (rule.type === "format-business-number") return [rule.style, rule.addStatusColumn];
    if (rule.type === "normalize-company-name") return [rule.mode, rule.style];
    if (rule.type === "add-korean-amount-column") return rule.style;
  }), ["both", "space", ["", true], ["g", ""], [1, "start"], "auto", ["dash", false], ["dash", false], ["compare-column", "(주)"], "formal"]);
  assert.throws(() => validateExcelCleanerPipeline({ version: 1, rules: [{ type: "pad-leading-zeros", id: rid(63), columnIds: ["column:1"], mode: "custom", length: 1 }] }), ExcelCleanerValidationError);
  assert.throws(() => validateExcelCleanerPipeline({ version: 1, rules: [{ type: "pad-leading-zeros", id: rid(63), columnIds: ["column:1"], mode: "custom", length: 21 }] }), ExcelCleanerValidationError);
  assert.throws(() => validateExcelCleanerPipeline({ version: 1, rules: [{ type: "regex-replace", id: rid(1), pattern: "a", flags: "y" }] }), ExcelCleanerValidationError);
  assert.doesNotThrow(() => validateExcelCleanerPipeline({ version: 1, rules: [{ type: "regex-replace", id: rid(58), pattern: "x".repeat(500), flags: "gimsu" }] }));
  assert.throws(() => validateExcelCleanerPipeline({ version: 1, rules: [{ type: "regex-replace", id: rid(58), pattern: "x".repeat(501) }] }), ExcelCleanerValidationError);
  assert.doesNotThrow(() => validateExcelCleanerPipeline({ version: 1, rules: [{ type: "collapse-consecutive-empty", id: rid(59), axis: "columns", minRun: 1000 }] }));
  assert.throws(() => validateExcelCleanerPipeline({ version: 1, rules: [{ type: "collapse-consecutive-empty", id: rid(59), axis: "rows", minRun: 0 }] }), ExcelCleanerValidationError);
  assert.throws(() => validateExcelCleanerPipeline({ version: 1, rules: [{ type: "collapse-consecutive-empty", id: rid(1), axis: "rows", minRun: 1001 }] }), ExcelCleanerValidationError);
  assert.throws(() => validateExcelCleanerPipeline({ version: 1, rules: [{ type: "split-column", id: rid(1), columnId: "a", mode: "delimiter", pattern: ",", maxParts: 2, outputColumnIds: ["x"], outputNames: ["X", "Y"] }] }), ExcelCleanerValidationError);
  assert.throws(() => validateExcelCleanerPipeline({ version: 1, rules: Array.from({ length: 101 }, (_, index) => ({ type: "dedupe-rows", id: rid(index + 100) })) }), ExcelCleanerValidationError);
});

test("column lineage persists generated IDs and rejects duplicates, deleted references, and incomplete reorder sets", () => {
  const columns = [{ id: "column:1", name: "A" }, { id: "column:2", name: "B" }];
  const valid = pipeline([
    { type: "combine-columns", id: rid(1), columnIds: ["column:1", "column:2"], outputColumnId: "combined", outputName: "Combined", removeSources: false },
    { type: "split-column", id: rid(2), columnId: "combined", mode: "delimiter", pattern: ",", maxParts: 2, outputColumnIds: ["left", "right"], outputNames: ["Left", "Right"] },
    { type: "trim-whitespace", id: rid(3), columnIds: ["left", "right"] },
  ]);
  assert.deepEqual(validatePipelineColumnLineage(columns, valid), ["left", "right", "column:1", "column:2"]);
  assert.throws(() => validatePipelineColumnLineage(columns, pipeline([{ type: "delete-columns", id: rid(4), columnIds: ["column:1"] }, { type: "trim-whitespace", id: rid(5), columnIds: ["column:1"] }])), (error: unknown) => error instanceof ExcelCleanerError && error.code === "COLUMN_ID_MISSING");
  assert.throws(() => validatePipelineColumnLineage(columns, pipeline([{ type: "add-constant-column", id: rid(6), value: "x", outputColumnId: "column:1", outputName: "bad" }])), (error: unknown) => error instanceof ExcelCleanerError && error.code === "COLUMN_ID_DUPLICATE");
  assert.throws(() => validatePipelineColumnLineage(columns, pipeline([{ type: "reorder-columns", id: rid(7), order: ["column:1"] }])), (error: unknown) => error instanceof ExcelCleanerError && error.code === "COLUMN_ORDER_INVALID");
});

test("token-aware formula transforms cover row/column delete, insert, reorder, absolute ranges, and #REF", () => {
  const rowDelete = transformFormulaReferences('A2+$B$3+SUM(C2:D5)+"A2"', { rows: [null, 1, null, 2, 3, 4] });
  assert.deepEqual(rowDelete, { formula: '#REF!+$B$2+SUM(C2:D4)+"A2"', degraded: false });
  assert.equal(transformFormulaReferences("B2+A2:C2", { columns: [null, 1, null, 2] }).formula, "#REF!+A2:B2");
  assert.equal(transformFormulaReferences("B2+A2:C2", { columns: [null, 1, 3, 4], expandInsertedColumns: true }).formula, "C2+A2:D2");
  assert.deepEqual(transformFormulaReferences("SUM(A2:B2)", { columns: [null, 1, 3] }), { formula: "SUM(A2:B2)", degraded: true, reason: "NONCONTIGUOUS_REFERENCE" });
  assert.equal(transformFormulaReferences("LOG10(A2)", { rows: [null, 1, 7] }).formula, "LOG10(A7)");
  assert.equal(formulaNeedsValueDowngrade("Other!A1"), true);
  assert.equal(formulaNeedsValueDowngrade("Table1[Amount]"), true);
  assert.equal(formulaNeedsValueDowngrade("INDIRECT(\"A1\")"), true);
});

test("preflight distinguishes missing caches and downgrade warnings and enforces unmerge-before-structure", () => {
  const value = book({ formula: "A2", cachedValue: 1, cacheState: "present", formulaType: "shared" });
  value.definedNames = [{ name: "Named", ranges: ["Data!$A$2"] }];
  value.sheets[0].tables = [{ name: "T", displayName: "T", ref: "A1:A2", columns: ["A"] }];
  assert.throws(() => preflightExcelCleaner({ ...value, sheets: [{ ...value.sheets[0], cells: [{ ...value.sheets[0].cells[0], cacheState: "missing" }] }] }, [{ sheetName: "Data", headerRow: 1 }], pipeline([])), (error: unknown) => error instanceof ExcelCleanerError && error.code === "FORMULA_CACHE_MISSING" && error.details[0] === "Data!A2");
  const checked = preflightExcelCleaner(value, [{ sheetName: "Data", headerRow: 1 }], pipeline([]));
  assert.equal(checked.downgradeFormulas, true);
  assert.deepEqual(new Set(checked.warnings), new Set(["SHARED_FORMULAS_TO_VALUES", "DEFINED_NAMES_TO_VALUES", "TABLE_FORMULAS_TO_VALUES"]));
  const legacy = preflightExcelCleaner({ ...value, format: "xls", definedNames: [], sheets: [{ ...value.sheets[0], tables: [], cells: value.sheets[0].cells.map((cell) => ({ ...cell, formulaType: "normal" })) }] }, [{ sheetName: "Data", headerRow: 1 }], pipeline([]));
  assert.deepEqual(legacy.warnings, ["LEGACY_FORMULAS_TO_VALUES"]);
  assert.throws(() => preflightExcelCleaner({ ...value, definedNames: [], sheets: [{ ...value.sheets[0], tables: [], merges: ["A2:B2"] }] }, [{ sheetName: "Data", headerRow: 1 }], pipeline([{ type: "delete-columns", id: rid(1), columnIds: ["column:1"] }, { type: "unmerge-cells", id: rid(2) }])), (error: unknown) => error instanceof ExcelCleanerError && error.code === "MERGE_RULE_ORDER");
});

test("text, regex, filter, dedupe, fill, number, date, phone, and business rules preserve failures and stored formula values", () => {
  const sheet = model([
    ["  A\u00a0  B\r\n", "001", "2026/09/03", "01012345678", "1234567890", "same", "2026-09-01"],
    ["aa    bb", "1,234.5", "bad", "bad", "bad", "same", "2026-09-02"],
    ["aab", "", "20260904", "021234567", "1112233333", "other", ""],
  ]);
  sheet.rows[0].cells["column:2"].numberFormat = "@";
  sheet.rows[0].cells["column:6"] = { value: 99, formula: "1+98", cachedValue: "same", cacheState: "present", formulaType: "normal" };
  const result = runExcelCleanerPipeline([sheet], pipeline([
    { type: "trim-whitespace", id: rid(1), columnIds: ["column:1"] },
    { type: "remove-invisible-chars", id: rid(2), columnIds: ["column:1"] },
    { type: "collapse-spaces", id: rid(3), columnIds: ["column:1"] },
    { type: "normalize-newlines", id: rid(4), columnIds: ["column:1"], replaceWith: "space" },
    { type: "find-replace", id: rid(5), columnIds: ["column:1"], find: "aa", replace: "A", caseSensitive: true },
    { type: "regex-replace", id: rid(6), columnIds: ["column:1"], pattern: "b", flags: "gi", replace: "B" },
    { type: "convert-numeric-strings", id: rid(7), columnIds: ["column:2"] },
    { type: "unify-date-format", id: rid(8), columnIds: ["column:3"], outputFormat: "yyyy-mm-dd" },
    { type: "format-phone-number", id: rid(9), columnIds: ["column:4"] },
    { type: "format-business-number", id: rid(10), columnIds: ["column:5"] },
    { type: "dedupe-by-columns", id: rid(11), columnIds: ["column:6"], keep: "latest", dateColumnId: "column:7" },
    { type: "fill-empty-cells", id: rid(12), columnIds: ["column:2"], source: "constant", value: "0" },
  ]));
  assert.equal(result.sheets[0].rows.length, 2);
  assert.equal(result.sheets[0].rows[0].cells["column:2"].value, 1234.5);
  assert.equal(result.sheets[0].rows[1].cells["column:2"].value, "0");
  assert.equal(result.sheets[0].rows[0].cells["column:4"].value, "bad");
  assert.equal(result.sheets[0].rows[1].cells["column:4"].value, "02-123-4567");
  assert.equal(result.summary.duplicates, 1);
  assert.equal(result.summary.excludedRows, 1);
  assert.equal(result.summary.conversionFailures, 3);
  assert.ok(result.errors.every((item) => item.reason === "CONVERSION_FAILED"));
  assert.equal(result.excluded[0].values.includes("same"), true);
});

test("structure kernels unmerge atomically, persist derived IDs, and downgrade only a noncontiguous formula cell", () => {
  const sheet = model([["a", "b", "c", "=cached"], ["d", "e", "f", 2]]);
  sheet.merges = ["A2:B2"];
  sheet.rows[0].cells["column:1"].value = "master";
  sheet.rows[0].cells["column:4"] = { value: 1, formula: "SUM(A2:B2)", cachedValue: 1, cacheState: "present", formulaType: "normal" };
  const result = runExcelCleanerPipeline([sheet], pipeline([
    { type: "unmerge-fill-down", id: rid(1) },
    { type: "reorder-columns", id: rid(2), order: ["column:1", "column:3", "column:2", "column:4"] },
    { type: "combine-columns", id: rid(3), columnIds: ["column:1", "column:2"], separator: "/", outputColumnId: "combined", outputName: "Combined", removeSources: false },
    { type: "split-column", id: rid(4), columnId: "combined", mode: "delimiter", pattern: "/", maxParts: 2, outputColumnIds: ["part-a", "part-b"], outputNames: ["Part A", "Part B"] },
    { type: "add-constant-column", id: rid(5), value: "x", outputColumnId: "constant", outputName: "Constant" },
    { type: "add-row-number-column", id: rid(6), startAt: 0, outputColumnId: "row-number", outputName: "Row" },
  ]));
  assert.equal(result.sheets[0].merges.length, 0);
  assert.equal(result.sheets[0].rows[0].cells["column:2"].value, "master");
  assert.equal(result.sheets[0].rows[0].cells["column:4"].formulaDegraded, true);
  assert.equal(result.errors[0].reason, "NONCONTIGUOUS_REFERENCE");
  assert.equal(result.sheets[0].rows[0].cells["part-a"].value, "master");
  assert.equal(result.sheets[0].rows[0].cells["part-b"].value, "master");
  assert.equal(result.sheets[0].rows[0].cells["row-number"].value, 0);
});

test("XLSX output appends four reports, reopens formulas, and CSV modes warn or prefix dangerous leading characters", async () => {
  const sheet = model([["=1+1", "+2"], ["safe", " leading"]]);
  sheet.name = "Change Summary";
  sheet.rows[1].cells["column:2"] = { value: 2, formula: "1+1", cachedValue: 2, cacheState: "present", formulaType: "normal" };
  const engine = runExcelCleanerPipeline([sheet], pipeline([]));
  const raw = await buildExcelCleanerOutputs(engine, { fileName: "input.xlsx", language: "en", pipeline: pipeline([]), csvSafeMode: false, confirmFormulaDowngrade: false }, "both");
  assert.equal(raw.length, 2);
  assert.equal(raw[1].csvRiskCount, 2);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(raw[0].buffer);
  assert.equal(workbook.worksheets.length, 5);
  assert.equal(workbook.worksheets[0].name, "Change Summary");
  assert.equal(workbook.worksheets[1].name, "Change Summary (2)");
  assert.equal(workbook.worksheets[0].getCell("B3").formula, "1+1");
  const safe = await buildExcelCleanerOutputs(engine, { fileName: "input.xlsx", language: "en", pipeline: pipeline([]), csvSafeMode: true, confirmFormulaDowngrade: false }, "csv");
  const csv = new TextDecoder().decode(safe[0].buffer);
  assert.match(csv, /'=1\+1/u);
  assert.equal(hasCsvInjectionRisk("\tcmd"), true);
  assert.equal(protectCsvValue("@cmd"), "'@cmd");

  const shifted = model([["remove", 1, 2, null], ["keep", 3, 4, null]]);
  shifted.rows[1].cells["column:4"] = { value: 7, formula: "B3+C3", cachedValue: 7, cacheState: "present", formulaType: "normal" };
  const shiftedResult = runExcelCleanerPipeline([shifted], pipeline([{ type: "filter-rows", id: rid(70), mode: "delete", columnId: "column:1", operator: "equals", value: "remove" }]));
  const shiftedOutput = await buildExcelCleanerOutputs(shiftedResult, { fileName: "shifted.xlsx", language: "en", pipeline: pipeline([{ type: "filter-rows", id: rid(70), mode: "delete", columnId: "column:1", operator: "equals", value: "remove" }]), csvSafeMode: false, confirmFormulaDowngrade: false }, "xlsx");
  const shiftedWorkbook = new ExcelJS.Workbook();
  await shiftedWorkbook.xlsx.load(shiftedOutput[0].buffer);
  assert.equal(shiftedWorkbook.getWorksheet("Data")!.getCell("D2").formula, "B2+C2");
});

for (const consumeSource of [false, true]) for (const downgradeFormulas of [false, true]) for (const confirmFormulaDowngrade of [false, true]) {
  test(`cleaner preserves raw and formula XLSX errors separately from literals (consumeSource=${consumeSource}, downgradeFormulas=${downgradeFormulas}, confirmFormulaDowngrade=${confirmFormulaDowngrade})`, async () => {
    const errors: ExcelJS.CellErrorValue["error"][] = ["#DIV/0!", "#N/A", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#NULL!"];
    const input = new ExcelJS.Workbook();
    const sheet = input.addWorksheet("Data");
    sheet.addRow(["Raw error", "Literal", "Formula error cache", "Formula string cache"]);
    errors.forEach((error) => sheet.addRow([{ error }, error, { formula: "1/0", result: { error } }, { formula: `\"${error}\"`, result: error }]));
    const parsed = await parseSpreadsheetInput("errors.xlsx", await input.xlsx.writeBuffer() as unknown as ArrayBuffer);
    const selections = [{ sheetName: "Data", headerRow: 1 }];
    assert.equal(preflightExcelCleaner(parsed, selections, pipeline([])).downgradeFormulas, false);
    errors.forEach((error, index) => {
      const cells = parsed.sheets[0].cells.filter(({ row }) => row === index + 2);
      assert.deepEqual(cells.map(({ type, value }) => [type, value]), [["error", error], ["string", error], ["error", error], ["string", error]]);
    });
    const models = createCleanerSheetModels(parsed, selections, downgradeFormulas, { consumeSource });
    assert.equal(parsed.sheets[0].cells.length === 0, consumeSource);
    const rules = pipeline([{ type: "trim-whitespace", id: rid(80) }]);
    const result = runExcelCleanerPipeline(models, rules);
    const outputs = await buildExcelCleanerOutputs(result, { fileName: "errors.xlsx", language: "en", pipeline: rules, csvSafeMode: false, confirmFormulaDowngrade }, "both");
    const reopened = new ExcelJS.Workbook();
    await reopened.xlsx.load(outputs[0].buffer);
    const cleaned = reopened.getWorksheet("Data")!;
    const archive = await JSZip.loadAsync(outputs[0].buffer);
    const xml = await archive.file("xl/worksheets/sheet1.xml")!.async("string");
    const otherReader = XLSX.read(outputs[0].buffer, { type: "array" }).Sheets.Data;
    const errorCodes = [7, 42, 15, 23, 29, 36, 0];
    errors.forEach((error, index) => {
      const row = index + 2;
      assert.equal(cleaned.getCell(`A${row}`).type, ExcelJS.ValueType.Error);
      assert.deepEqual(cleaned.getCell(`A${row}`).value, { error });
      assert.equal(cleaned.getCell(`B${row}`).type, ExcelJS.ValueType.String);
      assert.equal(cleaned.getCell(`B${row}`).value, error);
      for (const [column, formula] of [["C", "1/0"], ["D", `\"${error}\"`]]) {
        const cell = cleaned.getCell(`${column}${row}`);
        // Only consented, degraded error caches become text.
        const errorValue = column === "C" && !confirmFormulaDowngrade;
        assert.equal(cell.type, downgradeFormulas ? errorValue ? ExcelJS.ValueType.Error : ExcelJS.ValueType.String : ExcelJS.ValueType.Formula);
        if (downgradeFormulas) assert.deepEqual(cell.value, errorValue ? { error } : error);
        else {
          assert.equal(cell.formula, formula);
          assert.deepEqual(cell.result, column === "C" ? { error } : error);
          if (column === "D") assert.equal(cell.effectiveType, ExcelJS.ValueType.String);
        }
      }
      for (const column of ["A", "B", "C", "D"]) {
        const address = `${column}${row}`;
        const isError = column === "A" || column === "C" && (!downgradeFormulas || !confirmFormulaDowngrade);
        const cellXml = xml.match(new RegExp(`<c\\b[^>]*\\br="${address}"[^>]*>.*?</c>`, "u"))?.[0];
        assert.ok(cellXml, address);
        assert.equal(/\bt="e"/u.test(cellXml), isError, cellXml);
        if (isError) assert.ok(cellXml.includes(`<v>${error}</v>`), cellXml);
        assert.equal(otherReader[address].t, isError ? "e" : "s", address);
        assert.equal(otherReader[address].v, isError ? errorCodes[index] : error, address);
        assert.equal(otherReader[address].f, !downgradeFormulas && (column === "C" || column === "D") ? column === "C" ? "1/0" : `"${error}"` : undefined);
      }
    });
    const expectedCsv = ["Raw error,Literal,Formula error cache,Formula string cache", ...errors.map((error) => [error, error, error, error].join(","))].join("\r\n");
    assert.equal(new TextDecoder().decode(outputs[1].buffer), expectedCsv);
    assert.equal(outputs[1].csvRiskCount, 0);
    const safeCsv = await buildExcelCleanerOutputs(result, { fileName: "errors.xlsx", language: "en", pipeline: rules, csvSafeMode: true, confirmFormulaDowngrade }, "csv");
    assert.equal(new TextDecoder().decode(safeCsv[0].buffer), expectedCsv);
  });
}

for (const consumeSource of [false, true]) for (const phase of ["projection", "rule"] as const) for (const confirmFormulaDowngrade of [false, true]) {
  test(`cleaner applies consent to actual formula degradation (consumeSource=${consumeSource}, phase=${phase}, confirmFormulaDowngrade=${confirmFormulaDowngrade})`, async () => {
    const input = new ExcelJS.Workbook();
    if (phase === "projection") input.addWorksheet("Template").addRow(["A", "B", "C", "Error cache", "Literal cache"]);
    const sheet = input.addWorksheet("Data");
    sheet.addRow(phase === "projection" ? ["A", "C", "B", "Error cache", "Literal cache"] : ["A", "B", "C", "Error cache", "Literal cache"]);
    sheet.addRow([1, 2, 3, { formula: "SUM(A2:B2)", result: { error: "#DIV/0!" } }, { formula: 'IF(SUM(A2:B2),"#DIV/0!","#DIV/0!")', result: "#DIV/0!" }]);
    const parsed = await parseSpreadsheetInput("degraded.xlsx", await input.xlsx.writeBuffer() as unknown as ArrayBuffer);
    const selections = parsed.sheets.map((sheet) => ({ sheetName: sheet.name, headerRow: 1 }));
    const rules = pipeline(phase === "rule" ? [{ type: "reorder-columns", id: rid(86), order: ["column:1", "column:3", "column:2", "column:4", "column:5"] }] : []);
    const checked = preflightExcelCleaner(parsed, selections, rules);
    assert.equal(checked.downgradeFormulas, false);
    const result = runExcelCleanerPipeline(createCleanerSheetModels(parsed, selections, checked.downgradeFormulas, { consumeSource }), rules);
    const row = result.sheets.find(({ name }) => name === "Data")!.rows[0];
    for (const id of ["column:4", "column:5"]) assert.equal(row.cells[id].formulaDegraded, true);
    const [output] = await buildExcelCleanerOutputs(result, { fileName: "degraded.xlsx", language: "en", pipeline: rules, csvSafeMode: false, confirmFormulaDowngrade }, "xlsx");
    const reopened = new ExcelJS.Workbook();
    await reopened.xlsx.load(output.buffer);
    assert.deepEqual(reopened.getWorksheet("Data")!.getCell("D2").value, confirmFormulaDowngrade ? "#DIV/0!" : { error: "#DIV/0!" });
    assert.equal(reopened.getWorksheet("Data")!.getCell("E2").value, "#DIV/0!");
    const archive = await JSZip.loadAsync(output.buffer);
    const xml = await archive.file(`xl/worksheets/sheet${phase === "projection" ? 2 : 1}.xml`)!.async("string");
    const cellXml = xml.match(/<c\b[^>]*\br="D2"[^>]*>.*?<\/c>/u)?.[0];
    assert.ok(cellXml);
    assert.equal(/\bt="e"/u.test(cellXml), !confirmFormulaDowngrade);
    if (!confirmFormulaDowngrade) assert.ok(cellXml.includes("<v>#DIV/0!</v>"));
    assert.doesNotMatch(xml, /<f\b/u);
    const otherReader = XLSX.read(output.buffer, { type: "array" }).Sheets.Data;
    assert.deepEqual([otherReader.D2.t, otherReader.D2.v, otherReader.D2.f], confirmFormulaDowngrade ? ["s", "#DIV/0!", undefined] : ["e", 7, undefined]);
    assert.deepEqual([otherReader.E2.t, otherReader.E2.v, otherReader.E2.f], ["s", "#DIV/0!", undefined]);
  });
}

for (const consumeSource of [false, true]) for (const downgradeFormulas of [false, true]) for (const confirmFormulaDowngrade of [false, true]) {
  test(`cleaner keeps scalar and nonstandard error formula caches unchanged (consumeSource=${consumeSource}, downgradeFormulas=${downgradeFormulas}, confirmFormulaDowngrade=${confirmFormulaDowngrade})`, async () => {
    const input = new ExcelJS.Workbook();
    const sheet = input.addWorksheet("Data");
    sheet.addRow(["Cache"]);
    const scalars = [0, 42, true, false, "text", "#DIV/0!"];
    scalars.forEach((result) => sheet.addRow([{ formula: "1+1", result }]));
    const nonstandardErrors = ["#GETTING_DATA", "#SPILL!", "#CUSTOM!", "#div/0!", "#DIV/0! "];
    nonstandardErrors.forEach(() => sheet.addRow([{ formula: "1/0", result: { error: "#DIV/0!" } }]));
    const parsed = await parseSpreadsheetInput("caches.xlsx", await input.xlsx.writeBuffer() as unknown as ArrayBuffer);
    // Inject adapter-level values: extensions outside ExcelJS's seven-code
    // union must retain the existing formula-cache string fallback.
    nonstandardErrors.forEach((error, index) => {
      const cell = parsed.sheets[0].cells.find(({ row }) => row === scalars.length + index + 2)!;
      assert.equal(cell.type, "error");
      cell.value = cell.cachedValue = error;
    });
    const rules = pipeline([]);
    const models = createCleanerSheetModels(parsed, [{ sheetName: "Data", headerRow: 1 }], downgradeFormulas, { consumeSource });
    assert.equal(parsed.sheets[0].cells.length === 0, consumeSource);
    const outputs = await buildExcelCleanerOutputs(runExcelCleanerPipeline(models, rules), { fileName: "caches.xlsx", language: "en", pipeline: rules, csvSafeMode: false, confirmFormulaDowngrade }, "xlsx");
    const reopened = new ExcelJS.Workbook();
    await reopened.xlsx.load(outputs[0].buffer);
    const otherReader = XLSX.read(outputs[0].buffer, { type: "array" }).Sheets.Data;
    const archive = await JSZip.loadAsync(outputs[0].buffer);
    const xml = await archive.file("xl/worksheets/sheet1.xml")!.async("string");
    assert.doesNotMatch(xml, /\bt="e"/u);
    [...scalars, ...nonstandardErrors].forEach((value, index) => {
      const address = `A${index + 2}`;
      const cell = reopened.getWorksheet("Data")!.getCell(address);
      assert.equal(cell.formula, downgradeFormulas ? undefined : index < scalars.length ? "1+1" : "1/0");
      assert.equal(downgradeFormulas ? cell.value : cell.result, value, address);
      assert.equal(otherReader[address].v, value, address);
      assert.equal(otherReader[address].t, typeof value === "string" ? "s" : typeof value === "boolean" ? "b" : "n", address);
    });
  });
}

for (const consumeSource of [false, true]) {
  test(`cleaner carries raw errors through fill/reorder and writes replacements and constants as strings (consumeSource=${consumeSource})`, async () => {
    const input = new ExcelJS.Workbook();
    const sheet = input.addWorksheet("Data");
    sheet.addRows([["Raw error", "Literal"], [{ error: "#DIV/0!" }, "#N/A"], [{ error: "#REF!" }, "plain"], [null, "filled"]]);
    const parsed = await parseSpreadsheetInput("errors.xlsx", await input.xlsx.writeBuffer() as unknown as ArrayBuffer);
    const models = createCleanerSheetModels(parsed, [{ sheetName: "Data", headerRow: 1 }], false, { consumeSource });
    const rules = pipeline([
      { type: "fill-empty-cells", id: rid(81), columnIds: ["column:1"], source: "above" },
      { type: "find-replace", id: rid(82), columnIds: ["column:1"], find: "#DIV/0!", replace: "#N/A" },
      { type: "find-replace", id: rid(83), columnIds: ["column:2"], find: "plain", replace: "#REF!" },
      { type: "reorder-columns", id: rid(84), order: ["column:2", "column:1"] },
      { type: "add-constant-column", id: rid(85), value: "#NULL!", outputColumnId: "constant", outputName: "Constant" },
    ]);
    const outputs = await buildExcelCleanerOutputs(runExcelCleanerPipeline(models, rules), { fileName: "errors.xlsx", language: "en", pipeline: rules, csvSafeMode: false, confirmFormulaDowngrade: false }, "xlsx");
    const reopened = new ExcelJS.Workbook();
    await reopened.xlsx.load(outputs[0].buffer);
    const cleaned = reopened.getWorksheet("Data")!;
    assert.equal(cleaned.getCell("A2").value, "#N/A");
    assert.equal(cleaned.getCell("A3").value, "#REF!");
    assert.equal(cleaned.getCell("B2").value, "#N/A");
    for (const address of ["A2", "A3", "B2", "C2", "C3", "C4"]) assert.equal(cleaned.getCell(address).type, ExcelJS.ValueType.String);
    for (const address of ["B3", "B4"]) {
      assert.equal(cleaned.getCell(address).type, ExcelJS.ValueType.Error);
      assert.deepEqual(cleaned.getCell(address).value, { error: "#REF!" });
    }
  });
}

test("XLSX cleaner output replaces disallowed text in sheet names, values, and formulas", async () => {
  const sheet = model([["A\u0000B", "ignored"]]);
  sheet.name = "Data\uFFFF";
  sheet.columns[0].name = "Header\uFFFE";
  sheet.rows[0].cells["column:2"] = {
    value: "ignored",
    formula: `"formula\uFFFE"`,
    cachedValue: "cached\uD800value",
    cacheState: "present",
    formulaType: "normal",
  };
  const engine = runExcelCleanerPipeline([sheet], pipeline([]));
  const outputs = await buildExcelCleanerOutputs(
    engine,
    { fileName: "input.xlsx", language: "en", pipeline: pipeline([]), csvSafeMode: false, confirmFormulaDowngrade: false },
    "xlsx",
  );
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(outputs[0].buffer);
  const cleaned = workbook.getWorksheet("Data�")!;
  assert.equal(cleaned.getCell("A1").value, "Header�");
  assert.equal(cleaned.getCell("A2").value, "A�B");
  assert.equal(cleaned.getCell("B2").formula, `"formula�"`);
  assert.equal(cleaned.getCell("B2").result, "cached�value");
});

test("XLSX cleaner output sanitizes preserved number formats without changing safe formats or numbers", async () => {
  const fddNoncharacters = Array.from({ length: 0x20 }, (_, index) => String.fromCodePoint(0xfdd0 + index)).join("");
  const formats = [
    `0\"A\uFFFEB\"`,
    `0\"C\uFFFFD\"`,
    `#,##0.00;[Red]-#,##0.00;\"한글\\문자 ₩$€😀\"`,
    "yyyy-mm-dd",
    `0\"${fddNoncharacters}\"`,
  ];
  const sourceBook = XLSX.utils.book_new();
  const sourceSheet = XLSX.utils.aoa_to_sheet([["A", "B", "C", "D", "E"], [123, 123, 123, "date", 123]]);
  formats.forEach((numberFormat, index) => { sourceSheet[XLSX.utils.encode_cell({ r: 1, c: index })].z = numberFormat; });
  XLSX.utils.book_append_sheet(sourceBook, sourceSheet, "Data");
  const input = XLSX.write(sourceBook, { type: "array", bookType: "biff8" }) as ArrayBuffer;
  const parsed = await parseSpreadsheetInput("formats.xls", input);
  assert.deepEqual(parsed.sheets[0].cells.filter(({ row }) => row === 2).map(({ numberFormat }) => numberFormat), formats);

  const preflight = preflightExcelCleaner(parsed, [{ sheetName: "Data", headerRow: 1 }], pipeline([]));
  const result = runExcelCleanerPipeline(createCleanerSheetModels(parsed, [{ sheetName: "Data", headerRow: 1 }], preflight.downgradeFormulas), pipeline([]));
  const outputs = await buildExcelCleanerOutputs(result, { fileName: "formats.xls", language: "en", pipeline: pipeline([]), csvSafeMode: false, confirmFormulaDowngrade: false }, "xlsx");
  const reopened = new ExcelJS.Workbook();
  await reopened.xlsx.load(outputs[0].buffer);
  const cleaned = reopened.getWorksheet("Data")!;
  const archive = await JSZip.loadAsync(outputs[0].buffer);
  const stylesXml = await archive.file("xl/styles.xml")!.async("string");
  assert.match(stylesXml, /한글\\문자/u);
  assert.equal(stylesXml.includes("\uFFFE"), false);
  assert.equal(stylesXml.includes("\uFFFF"), false);
  assert.deepEqual(["A2", "B2", "C2", "D2", "E2"].map((address) => cleaned.getCell(address).value), [123, 123, 123, "date", 123]);
  assert.deepEqual(["A2", "B2", "C2", "D2", "E2"].map((address) => cleaned.getCell(address).numFmt), [
    `0\"A�B\"`,
    `0\"C�D\"`,
    formats[2].replace("\\", ""),
    formats[3],
    formats[4],
  ]);

  const styleOnly = model([[123]]);
  styleOnly.rows[0].cells["column:1"].style = { numFmt: `0\"style\uFFFEvalue\"` };
  const styleOutput = await buildExcelCleanerOutputs(
    runExcelCleanerPipeline([styleOnly], pipeline([])),
    { fileName: "style.xlsx", language: "en", pipeline: pipeline([]), csvSafeMode: false, confirmFormulaDowngrade: false },
    "xlsx",
  );
  const styleReopened = new ExcelJS.Workbook();
  await styleReopened.xlsx.load(styleOutput[0].buffer);
  assert.equal(styleReopened.getWorksheet("Data")!.getCell("A2").numFmt, `0\"style�value\"`);
  assert.equal(styleReopened.getWorksheet("Data")!.getCell("A2").value, 123);
});

test("visual rule defaults cover all 31 rule types and lineage tracks generated columns while skipping disabled rules", () => {
  const columns = [{ id: "column:1", name: "고객명" }, { id: "column:2", name: "연락처" }];
  const labels: RuleFieldLabels = { combined: "Combined", newColumn: "New column", rowNumber: "Row number", part: (number) => `Part ${number}` };
  const defaultRules = EXCEL_CLEANER_RULE_TYPES.map((type) => defaultRule(type, columns, labels));
  assert.doesNotThrow(() => validateExcelCleanerPipeline({ version: 1, rules: defaultRules }));
  assert.throws(() => defaultRule("rename-column", [], labels), /COLUMN_REQUIRED/u);
  const rules: ExcelCleanerRule[] = [
    { type: "rename-column", id: rid(1), columnId: "column:1", newName: "이름" },
    { type: "combine-columns", id: rid(2), columnIds: ["column:1", "column:2"], separator: "-", outputColumnId: "combined", outputName: "결합", removeSources: true },
    { type: "split-column", id: rid(3), columnId: "combined", mode: "delimiter", pattern: "-", maxParts: 2, outputColumnIds: ["left", "right"], outputNames: ["왼쪽", "오른쪽"], removeSource: true },
    { type: "add-constant-column", id: rid(4), value: "x", outputColumnId: "constant", outputName: "고정", position: "end" },
    { type: "add-row-number-column", id: rid(5), startAt: 1, outputColumnId: "number", outputName: "번호", position: "start" },
  ];
  const steps = lineageSteps(columns, rules);
  assert.deepEqual(steps[1][0], { id: "column:1", name: "이름" });
  assert.deepEqual(steps[2].map((column) => column.id), ["combined"]);
  assert.deepEqual(steps[3].map((column) => column.name), ["왼쪽", "오른쪽"]);
  assert.deepEqual(steps[5].map((column) => column.id), ["number", "left", "right", "constant"]);
  const drafts = rules.map((rule, index) => ({ rule, enabled: index !== 1 }));
  assert.deepEqual(columnsBeforeRule(columns, drafts, 2).map((column) => column.id), ["column:1", "column:2"]);
  assert.deepEqual(activeColumnsFor(columns, drafts).map((column) => column.id), ["number", "column:1", "column:2", "constant"]);
});

test("starter presets auto-match headers, skip unmatched rules, and switch CSV safe options", () => {
  const matched = [
    { id: "column:1", name: "고객명" },
    { id: "column:2", name: "연락처" },
    { id: "column:3", name: "주문번호" },
  ];
  assert.deepEqual(EXCEL_CLEANER_PRESET_IDS, ["shop-orders", "client-directory", "report-table", "csv-safe", "kr-tax-accounting"]);
  const shop = buildPresetPipeline("shop-orders", matched);
  validateExcelCleanerPipeline(shop.pipeline);
  assert.deepEqual(shop.pipeline.rules.map((rule) => rule.type), ["trim-whitespace", "collapse-spaces", "format-phone-number", "dedupe-by-columns"]);
  assert.deepEqual((shop.pipeline.rules[2] as Extract<ExcelCleanerRule, { type: "format-phone-number" }>).columnIds, ["column:2"]);
  assert.equal((shop.pipeline.rules[2] as Extract<ExcelCleanerRule, { type: "format-phone-number" }>).recoverDroppedZero, true);
  assert.deepEqual((shop.pipeline.rules[3] as Extract<ExcelCleanerRule, { type: "dedupe-by-columns" }>).columnIds, ["column:3"]);
  const fallbackColumns = [{ id: "column:1", name: "기타" }, { id: "column:2", name: "비고" }];
  const fallbackShop = buildPresetPipeline("shop-orders", fallbackColumns);
  assert.deepEqual(fallbackShop.pipeline.rules.map((rule) => rule.type), ["trim-whitespace", "collapse-spaces"]);
  assert.deepEqual(fallbackShop.skippedRules, ["format-phone-number", "dedupe-by-columns"]);
  const client = buildPresetPipeline("client-directory", [{ id: "column:1", name: "상호" }, { id: "column:2", name: "사업자번호" }, { id: "column:3", name: "등록일자" }]);
  validateExcelCleanerPipeline(client.pipeline);
  assert.deepEqual((client.pipeline.rules[1] as Extract<ExcelCleanerRule, { type: "format-business-number" }>).columnIds, ["column:2"]);
  assert.equal((client.pipeline.rules[2] as Extract<ExcelCleanerRule, { type: "unify-date-format" }>).outputFormat, "yyyy-mm-dd");
  assert.deepEqual((client.pipeline.rules[2] as Extract<ExcelCleanerRule, { type: "unify-date-format" }>).columnIds, ["column:3"]);
  const report = buildPresetPipeline("report-table", matched);
  validateExcelCleanerPipeline(report.pipeline);
  assert.deepEqual(report.pipeline.rules.map((rule) => rule.type), ["unmerge-fill-down", "remove-empty-rows", "trim-whitespace"]);
  const csv = buildPresetPipeline("csv-safe", matched);
  validateExcelCleanerPipeline(csv.pipeline);
  assert.equal(csv.output, "csv");
  assert.equal(csv.csvSafeMode, true);
  assert.deepEqual(csv.pipeline.rules.map((rule) => rule.type), ["trim-whitespace", "remove-invisible-chars"]);
  const taxColumns = [
    { id: "column:1", name: "상호" }, { id: "column:2", name: "연락처" }, { id: "column:3", name: "사업자번호" },
    { id: "column:4", name: "등록일자" }, { id: "column:5", name: "우편번호" }, { id: "column:6", name: "금액" },
  ];
  const tax = buildPresetPipeline("kr-tax-accounting", taxColumns);
  validateExcelCleanerPipeline(tax.pipeline);
  assert.equal(validatePipelineColumnLineage(taxColumns, tax.pipeline).length, taxColumns.length + 3);
  const taxPhone = tax.pipeline.rules.find((rule): rule is Extract<ExcelCleanerRule, { type: "format-phone-number" }> => rule.type === "format-phone-number")!;
  assert.equal(taxPhone.recoverDroppedZero, true);
  const taxBiz = tax.pipeline.rules.find((rule): rule is Extract<ExcelCleanerRule, { type: "format-business-number" }> => rule.type === "format-business-number")!;
  assert.equal(taxBiz.addStatusColumn, true);
  const taxDate = tax.pipeline.rules.find((rule): rule is Extract<ExcelCleanerRule, { type: "unify-date-format" }> => rule.type === "unify-date-format")!;
  assert.equal(taxDate.outputFormat, "yyyy-mm-dd");
  const taxCompany = tax.pipeline.rules.find((rule): rule is Extract<ExcelCleanerRule, { type: "normalize-company-name" }> => rule.type === "normalize-company-name")!;
  assert.equal(taxCompany.mode, "compare-column");
});

test("sample order workbook loads, applies the shop preset, keeps BOM CSV output, and returns a pre-rule initialSample", async () => {
  const sample = await createSampleOrderWorkbookFile();
  assert.equal(sample.name, "worklazy-sample-orders.xlsx");
  const bytes = await sample.arrayBuffer();
  const parsed = await parseSpreadsheetInput(sample.name, bytes);
  assert.equal(parsed.sheets[0].name, "주문");
  const headers = parsed.sheets[0].cells.filter((cell) => cell.row === 1).map((cell) => cell.value);
  assert.deepEqual(headers, ["주문번호", "고객명", "연락처", "주문일", "사업자번호", "메모"]);
  const columns = headers.map((name, index) => ({ id: `column:${index + 1}`, name: String(name) }));
  const preset = buildPresetPipeline("shop-orders", columns).pipeline;
  const preflight = preflightExcelCleaner(parsed, [{ sheetName: "주문", headerRow: 1 }], preset);
  const result = runExcelCleanerPipeline(createCleanerSheetModels(parsed, [{ sheetName: "주문", headerRow: 1 }], preflight.downgradeFormulas), preset);
  assert.ok(result.initialSample && result.initialSample.length > 1);
  assert.ok(result.stages.at(-1)!.sample.some((row) => row.includes("010-1234-5678")));
  assert.ok(result.initialSample.some((row) => row.includes("01012345678")));
  assert.equal(result.summary.duplicates, 1);
  assert.ok(result.summary.deletedRows >= 1);
  const csv = await buildExcelCleanerOutputs(result, { fileName: sample.name, language: "ko", pipeline: preset, csvSafeMode: true, confirmFormulaDowngrade: false }, "csv");
  const raw = new Uint8Array(csv[0].buffer);
  assert.deepEqual([...raw.slice(0, 3)], [0xef, 0xbb, 0xbf]);
});

test("worker watchdog reports the active rule while user cancellation remains AbortError", async () => {
  const stalled = fakeWorker((worker) => queueMicrotask(() => worker.emit({ type: "rule-start", ruleId: rid(20), progress: 10 })));
  await assert.rejects(runModuleWorker(() => stalled as unknown as Worker, {}, {
    inactivityTimeoutMs: 15, timeoutMessage: "timed out", canceledMessage: "canceled", startErrorMessage: "start", resultErrorMessage: "result",
  }), (error: unknown) => error instanceof Error && (error as Error & { code?: string; ruleId?: string }).code === "WORKER_TIMEOUT" && (error as Error & { ruleId?: string }).ruleId === rid(20));
  const controller = new AbortController();
  const canceled = runModuleWorker(() => fakeWorker(() => undefined) as unknown as Worker, {}, {
    signal: controller.signal, inactivityTimeoutMs: 50, canceledMessage: "canceled", startErrorMessage: "start", resultErrorMessage: "result",
  });
  controller.abort();
  await assert.rejects(canceled, (error: unknown) => error instanceof DOMException && error.name === "AbortError");
});

test("invalid calendar dates fail without rollover and Korean date format emits exact text", () => {
  const invalid = ["2026-02-30", "2026.2.30", "2026-04-31", "2026-02-29", "2026-13-01", "2026-02-30 12:00"];
  const badSheet = model(invalid.map((value) => [value]));
  const badRule: ExcelCleanerRule = { type: "unify-date-format", id: rid(101), columnIds: ["column:1"], outputFormat: "yyyy-mm-dd" };
  const badResult = runExcelCleanerPipeline([badSheet], pipeline([badRule]));
  assert.equal(badResult.summary.conversionFailures, invalid.length);
  assert.equal(badResult.errors.filter((item) => item.reason === "CONVERSION_FAILED").length, invalid.length);
  assert.deepEqual(badSheet.rows.map((row) => row.cells["column:1"].value), invalid);

  const valid = ["2026-02-28", "2026.2.28", "2026/02/28", "20260228", "2026년 2월 28일", "2026-02-28 14:30:15"];
  const goodSheet = model(valid.map((value) => [value]));
  const koreanRule: ExcelCleanerRule = { type: "unify-date-format", id: rid(102), columnIds: ["column:1"], outputFormat: "yyyy년 mm월 dd일" };
  const goodResult = runExcelCleanerPipeline([goodSheet], pipeline([koreanRule]));
  assert.equal(goodResult.summary.conversionFailures, 0);
  assert.deepEqual(goodSheet.rows.map((row) => row.cells["column:1"].value), valid.map(() => "2026년 02월 28일"));
  assert.ok(goodSheet.rows.every((row) => row.cells["column:1"].numberFormat === "@"));

  const isoSheet = model([["2026-03-05"]]);
  runExcelCleanerPipeline([isoSheet], pipeline([{ type: "unify-date-format", id: rid(103), columnIds: ["column:1"], outputFormat: "yyyy-mm-dd" }]));
  assert.equal((isoSheet.rows[0].cells["column:1"].value as Date).toISOString(), "2026-03-05T00:00:00.000Z");

  const partial = ["2026-12", "2026.12", "2026/12", "202612", "2026-11", "2026-10", "2026-02-30", "2026.2.30"];
  const partialSheet = model(partial.map((value) => [value]));
  const partialResult = runExcelCleanerPipeline([partialSheet], pipeline([{ type: "unify-date-format", id: rid(113), columnIds: ["column:1"], outputFormat: "yyyy-mm-dd" }]));
  assert.equal(partialResult.summary.conversionFailures, partial.length);
  assert.equal(partialResult.errors.filter((item) => item.reason === "CONVERSION_FAILED").length, partial.length);
  assert.deepEqual(partialSheet.rows.map((row) => row.cells["column:1"].value), partial);

  const spacedSheet = model([["2026. 12. 25"]]);
  const spacedResult = runExcelCleanerPipeline([spacedSheet], pipeline([{ type: "unify-date-format", id: rid(114), columnIds: ["column:1"], outputFormat: "yyyy-mm-dd" }]));
  assert.equal(spacedResult.summary.conversionFailures, 0);
  assert.equal((spacedSheet.rows[0].cells["column:1"].value as Date).toISOString(), "2026-12-25T00:00:00.000Z");
});

test("numeric eight-digit dates parse as YYYYMMDD while invalid and extreme serials fail", () => {
  const numericRule: ExcelCleanerRule = { type: "unify-date-format", id: rid(115), columnIds: ["column:1"], outputFormat: "yyyy-mm-dd" };
  const validSheet = model([[20261225]]);
  const validResult = runExcelCleanerPipeline([validSheet], pipeline([numericRule]));
  assert.equal(validResult.summary.conversionFailures, 0);
  assert.equal(validResult.errors.length, 0);
  assert.equal((validSheet.rows[0].cells["column:1"].value as Date).toISOString(), "2026-12-25T00:00:00.000Z");

  const invalid = [202612, 0, 20260230, -5, 99999999];
  const invalidSheet = model(invalid.map((value) => [value]));
  const invalidResult = runExcelCleanerPipeline([invalidSheet], pipeline([{ ...numericRule, id: rid(116) }]));
  assert.equal(invalidResult.summary.conversionFailures, invalid.length);
  assert.equal(invalidResult.errors.filter((item) => item.reason === "CONVERSION_FAILED").length, invalid.length);
  assert.deepEqual(invalidSheet.rows.map((row) => row.cells["column:1"].value), invalid);

  const serial1900Sheet = model([[45351]]);
  const serial1900Result = runExcelCleanerPipeline([serial1900Sheet], pipeline([{ ...numericRule, id: rid(117) }]));
  assert.equal(serial1900Result.summary.conversionFailures, 0);
  assert.equal((serial1900Sheet.rows[0].cells["column:1"].value as Date).toISOString(), "2024-02-29T00:00:00.000Z");

  const serial1904Sheet = model([[43889]]);
  const serial1904Result = runExcelCleanerPipeline([serial1904Sheet], pipeline([{ ...numericRule, id: rid(118) }]), { date1904: true });
  assert.equal(serial1904Result.summary.conversionFailures, 0);
  assert.equal((serial1904Sheet.rows[0].cells["column:1"].value as Date).toISOString(), "2024-02-29T00:00:00.000Z");
});

test("kr-tax-accounting preset skips rules with no matching column and leaves the No column untouched", () => {
  const columns = [
    { id: "column:1", name: "No" }, { id: "column:2", name: "상호" },
    { id: "column:3", name: "사업자번호" }, { id: "column:4", name: "전화번호" }, { id: "column:5", name: "금액" },
  ];
  const preset = buildPresetPipeline("kr-tax-accounting", columns, "ko");
  assert.deepEqual(preset.skippedRules, ["unify-date-format", "pad-leading-zeros"]);
  assert.deepEqual(preset.pipeline.rules.map((rule) => rule.type), [
    "trim-whitespace", "collapse-spaces", "format-phone-number", "format-business-number",
    "normalize-company-name", "add-korean-amount-column",
  ]);
  const sheet = model([
    [1, "가나다", "1234567891", "01012345678", "1,000"],
    [2, "라마바", "1234567892", "01012345679", "2,000"],
  ]);
  const result = runExcelCleanerPipeline([sheet], preset.pipeline);
  assert.equal(result.ruleStats.some((stats) => stats.type === "unify-date-format" || stats.type === "pad-leading-zeros"), false);
  assert.deepEqual(sheet.rows.map((row) => row.cells["column:1"].value), [1, 2]);
  assert.ok(sheet.rows.every((row) => typeof row.cells["column:1"].value === "number"));
  assert.equal(result.summary.conversionFailures, 0);
});

test("business number checksum derives status column and keeps text number format", () => {
  const rule: ExcelCleanerRule = {
    type: "format-business-number", id: rid(104), columnIds: ["column:1"], style: "dash",
    addStatusColumn: true, statusColumnId: "biz-status", statusColumnName: "사업자번호 검증",
  };
  const sheet = model([["1234567891"], [1234567892], ["12345"], ["123-45-67891"], ["bad"]]);
  const result = runExcelCleanerPipeline([sheet], pipeline([rule]));
  const statusId = businessStatusColumnId(rule as Extract<ExcelCleanerRule, { type: "format-business-number" }>);
  assert.deepEqual(sheet.columns.map((column) => column.id), ["column:1", statusId]);
  assert.deepEqual(sheet.rows.map((row) => row.cells[statusId].value), ["유효", "검증 숫자 오류", "자릿수 오류", "유효", "자릿수 오류"]);
  assert.equal(sheet.rows[0].cells["column:1"].value, "123-45-67891");
  assert.equal(sheet.rows[0].cells["column:1"].numberFormat, "@");
  assert.equal(result.summary.conversionFailures, 2);
  assert.deepEqual(validatePipelineColumnLineage(model([[]]).columns, pipeline([rule])), ["column:1", "biz-status"]);
  const labels = lineageSteps([{ id: "column:1", name: "사업자번호" }], [rule]);
  assert.equal(labels.at(-1)?.at(-1)?.name, "사업자번호 검증");
});

test("phone number restores dropped zeros across the seven patterns, reports extensions, and preserves legacy recipes", () => {
  const patterns: Array<[unknown, string]> = [
    [21234567, "02-123-4567"], [212345678, "02-1234-5678"],
    [311234567, "031-123-4567"], [3112345678, "031-1234-5678"],
    [1012345678, "010-1234-5678"], [111234567, "011-123-4567"],
    [7012345678, "070-1234-5678"], [50112345678, "0501-1234-5678"],
    ["1555-1234", "1555-1234"], ["+82 10-1234-5678", "010-1234-5678"],
    ["82-2-1234-5678", "02-1234-5678"], ["+82 010-1234-5678", "010-1234-5678"],
  ];
  const sheet = model([...patterns.map(([input]) => [input]), ["02-1234-5678 내선 101"], ["02-1234-5678 ext. 4"]]);
  const rule: ExcelCleanerRule = { type: "format-phone-number", id: rid(105), columnIds: ["column:1"], recoverDroppedZero: true };
  const result = runExcelCleanerPipeline([sheet], pipeline([rule]));
  assert.deepEqual(sheet.rows.slice(0, patterns.length).map((row) => row.cells["column:1"].value), patterns.map(([, expected]) => expected));
  assert.ok(sheet.rows.slice(0, patterns.length).every((row) => row.cells["column:1"].numberFormat === "@"));
  assert.equal(sheet.rows[patterns.length].cells["column:1"].value, "02-1234-5678 내선 101");
  assert.equal(sheet.rows[patterns.length + 1].cells["column:1"].value, "02-1234-5678 ext. 4");
  assert.equal(result.summary.conversionFailures, 2);
  assert.equal(result.summary.recoveredZeros, 10);
  assert.equal(result.ruleStats[0].recoveredZeros, 10);
  assert.equal(result.errors.filter((item) => item.reason === "CONVERSION_FAILED").length, 2);

  const legacy = JSON.stringify({ version: 1, rules: [{ type: "format-phone-number", id: rid(106), columnIds: ["column:1"] }] });
  assert.equal((validateExcelCleanerPipeline(legacy).rules[0] as Extract<ExcelCleanerRule, { type: "format-phone-number" }>).recoverDroppedZero, false);
  assert.equal((defaultRule("format-phone-number", [{ id: "column:1", name: "연락처" }], { combined: "a", newColumn: "b", rowNumber: "c", part: (n) => String(n) }) as Extract<ExcelCleanerRule, { type: "format-phone-number" }>).recoverDroppedZero, true);
  const storage = { getItem: (key: string) => key === EXCEL_CLEANER_RECIPES_KEY ? JSON.stringify([{ name: "옛 레시피", savedAt: 0, pipeline: JSON.parse(legacy) }]) : null, setItem: () => undefined, removeItem: () => undefined };
  const loaded = readRecipes(storage);
  assert.equal(loaded.status, "ok");
  assert.equal((loaded.recipes[0].pipeline.rules[0] as Extract<ExcelCleanerRule, { type: "format-phone-number" }>).recoverDroppedZero, false);
});

test("pad-leading-zeros pads short numeric cells, reports old hyphenated postal codes, and preserves zeros in XLSX", async () => {
  const sheet = model([[123], [12345], ["0123"], ["123-456"], ["12A34"], [-12], [12.3]]);
  sheet.rows[0].cells["column:1"].value = 123;
  const rule: ExcelCleanerRule = { type: "pad-leading-zeros", id: rid(107), columnIds: ["column:1"], mode: "postal5" };
  const result = runExcelCleanerPipeline([sheet], pipeline([rule]));
  assert.deepEqual(sheet.rows.map((row) => row.cells["column:1"].value), ["00123", "12345", "00123", "123-456", "12A34", -12, 12.3]);
  assert.equal(sheet.rows[0].cells["column:1"].numberFormat, "@");
  assert.equal(result.summary.conversionFailures, 4);
  assert.equal(result.errors.filter((item) => item.reason === "CONVERSION_FAILED").length, 4);

  const output = await buildExcelCleanerOutputs(result, { fileName: "postal.xlsx", language: "ko", pipeline: pipeline([rule]), csvSafeMode: false, confirmFormulaDowngrade: false }, "xlsx");
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(output[0].buffer);
  assert.equal(workbook.getWorksheet("Data")!.getCell("A2").value, "00123");
  assert.equal(workbook.getWorksheet("Data")!.getCell("A2").numFmt, "@");
  const otherReader = XLSX.read(output[0].buffer, { type: "array", cellNF: true }).Sheets.Data;
  assert.equal(otherReader.A2.t, "s");
  assert.equal(otherReader.A2.v, "00123");
  assert.equal(otherReader.A2.z, "@");
});

test("normalize-company-name replaces stock suffix in place without touching plain names, and compare-column leaves source untouched", () => {
  const inPlaceRule: ExcelCleanerRule = { type: "normalize-company-name", id: rid(108), columnIds: ["column:1"], mode: "in-place", style: "(주)" };
  const inPlace = model([["주식회사 가나다"], ["가나다（주）"], ["㈜한빛"], ["한빛 주식회사"], ["주식회사  한빛"], ["네이버"], ["유한회사 한빛"], ["가나다 유한회사"]]);
  runExcelCleanerPipeline([inPlace], pipeline([inPlaceRule]));
  assert.deepEqual(inPlace.rows.map((row) => row.cells["column:1"].value), ["(주) 가나다", "가나다(주)", "(주)한빛", "한빛 (주)", "(주) 한빛", "네이버", "유한회사 한빛", "가나다 유한회사"]);

  const fullRule: ExcelCleanerRule = { ...inPlaceRule, id: rid(112), style: "주식회사" };
  const full = model([["㈜한빛"], ["한빛 (주)"], ["네이버"], ["유한회사 한빛"]]);
  runExcelCleanerPipeline([full], pipeline([fullRule]));
  assert.deepEqual(full.rows.map((row) => row.cells["column:1"].value), ["주식회사한빛", "한빛 주식회사", "네이버", "유한회사 한빛"]);

  const compareRule: ExcelCleanerRule = { type: "normalize-company-name", id: rid(109), columnIds: ["column:1"], mode: "compare-column", style: "주식회사", outputColumnId: "company-key", outputName: "법인명 대조" };
  const compare = model([["주식회사  가나다  무역"], ["(유) 다나라"]]);
  const result = runExcelCleanerPipeline([compare], pipeline([compareRule]));
  assert.equal(result.summary.conversionFailures, 0);
  assert.deepEqual(compare.columns.map((column) => column.id), ["column:1", companyCompareColumnId(compareRule as Extract<ExcelCleanerRule, { type: "normalize-company-name" }>)]);
  assert.deepEqual(compare.rows.map((row) => row.cells["column:1"].value), ["주식회사  가나다  무역", "(유) 다나라"]);
  assert.deepEqual(compare.rows.map((row) => row.cells["company-key"].value), ["가나다 무역", "다나라"]);
  assert.deepEqual(validatePipelineColumnLineage(model([[]]).columns, pipeline([compareRule])), ["column:1", "company-key"]);
  assert.equal(lineageSteps([{ id: "column:1", name: "상호" }], [compareRule]).at(-1)?.at(-1)?.name, "법인명 대조");
});

test("add-korean-amount-column converts BigInt amounts and reports invalid cells", () => {
  const rule: ExcelCleanerRule = { type: "add-korean-amount-column", id: rid(110), columnId: "column:1", style: "formal", outputColumnId: "amount-ko", outputName: "금액(한글)" };
  const sheet = model([["1,250,000"], ["0"], ["1 250 000원"], [12345678901234567890n.toString()], [-100], [12.5], ["12만원"]]);
  const result = runExcelCleanerPipeline([sheet], pipeline([rule]));
  assert.deepEqual(sheet.rows.map((row) => row.cells["amount-ko"].value), [
    "금 일백이십오만원정", "금 영원정", "금 일백이십오만원정", "금 일천이백삼십사경오천육백칠십팔조구천십이억삼천사백오십육만칠천팔백구십원정", "", "", "",
  ]);
  assert.equal(sheet.rows[0].cells["amount-ko"].numberFormat, "@");
  assert.equal(result.summary.conversionFailures, 3);
  assert.equal(result.errors.filter((item) => item.reason === "CONVERSION_FAILED").length, 3);
  assert.deepEqual(validatePipelineColumnLineage(model([[]]).columns, pipeline([rule])), ["column:1", "amount-ko"]);

  const plain = model([["1250000"], ["0"]]);
  runExcelCleanerPipeline([plain], pipeline([{ ...rule, style: "plain", id: rid(111) }]));
  assert.deepEqual(plain.rows.map((row) => row.cells["amount-ko"].value), ["일백이십오만", "영"]);
});

test("extra bilingual copy keeps English free of Korean characters", () => {
  for (const language of ["ko", "en"] as const) {
    const copy = excelCleanerExtraCopy(language);
    assert.equal(Object.keys(copy.rules).length, 3);
    assert.equal(copy.presets["kr-tax-accounting"].length > 0, true);
    if (language === "en") {
      assert.doesNotMatch(JSON.stringify(copy), /[가-힣ㄱ-ㅎ]/u);
    }
  }
});

function pipeline(rules: ExcelCleanerRule[]): ExcelCleanerPipeline { return { version: 1, rules }; }
function model(values: unknown[][]): CleanerSheetModel {
  const width = Math.max(1, ...values.map((row) => row.length));
  const columns = Array.from({ length: width }, (_, index) => ({ id: `column:${index + 1}`, name: `C${index + 1}`, sourceColumn: index + 1 }));
  return { name: "Data", headerRow: 1, columns, merges: [], rows: values.map((valuesRow, rowIndex) => ({ id: `row:${rowIndex + 2}`, sourceRow: rowIndex + 2, cells: Object.fromEntries(columns.map((column, columnIndex) => [column.id, { value: (valuesRow[columnIndex] ?? null) as never, sourceRow: rowIndex + 2, sourceColumn: columnIndex + 1 }])) })) };
}
function book(formula: { formula: string; cachedValue: number; cacheState: "present" | "missing"; formulaType: "normal" | "shared" | "array" }): SpreadsheetBookData {
  return { format: "xlsx", date1904: false, supportsStyleComparison: true, definedNames: [], sheets: [{ name: "Data", rowCount: 2, columnCount: 1, merges: [], tables: [], rowLineage: [{ id: "row:1", sourceRow: 1 }, { id: "row:2", sourceRow: 2 }], columnLineage: [{ id: "column:1", sourceColumn: 1 }], cells: [{ row: 2, column: 1, address: "A2", type: "number", value: formula.cachedValue, ...formula, sourceRow: 2, sourceColumn: 1, rowLineageId: "row:2", columnLineageId: "column:1" }] }] };
}

function fakeWorker(post: (worker: { emit: (value: unknown) => void }) => void) {
  const worker = {
    onmessage: undefined as ((event: MessageEvent) => void) | undefined,
    onerror: undefined as ((event: ErrorEvent) => void) | undefined,
    postMessage: () => post({ emit: (value) => worker.onmessage?.({ data: value } as MessageEvent) }),
    terminate: () => undefined,
  };
  return worker;
}
