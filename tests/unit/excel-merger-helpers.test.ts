import assert from "node:assert/strict";
import test from "node:test";

import { build } from "esbuild";

import {
  normalizeOutputName,
  parseSheetPositions,
  retentionForFile,
} from "../../src/features/excel-merger/excelMergerHelpers.ts";

test("sheet position patterns parse tokens, ranges, open ends, and clamp to the sheet count", () => {
  assert.deepEqual(parseSheetPositions("1,3,3", 4), [0, 2]);
  assert.deepEqual(parseSheetPositions("-2", 4), [0, 1]);
  assert.deepEqual(parseSheetPositions("3-", 4), [2, 3]);
  assert.deepEqual(parseSheetPositions("4-2", 4), [3, 2, 1]);
  assert.deepEqual(parseSheetPositions("1-10", 3), [0, 1, 2]);
  assert.deepEqual(parseSheetPositions("not-a-position", 3), []);
});

test("retention selection follows the file extension and defaults to preserving both", () => {
  const retention = { xlsx: { formulas: true, formatting: false }, xls: { formulas: false, formatting: true } };
  assert.deepEqual(retentionForFile("book.xlsx", retention), { formulas: true, formatting: false });
  assert.deepEqual(retentionForFile("BOOK.XLS", retention), { formulas: false, formatting: true });
  assert.deepEqual(retentionForFile("data.csv", retention), { formulas: false, formatting: false });
  assert.deepEqual(retentionForFile("book.xlsm", retention), { formulas: true, formatting: true });
});

test("output file names sanitize path characters and add one xlsx extension", () => {
  assert.equal(normalizeOutputName(" report:2026 ", "fallback"), "report_2026.xlsx");
  assert.equal(normalizeOutputName("   ", "fallback"), "fallback.xlsx");
  assert.equal(normalizeOutputName("already.XLSX", "fallback"), "already.XLSX");
  assert.equal(normalizeOutputName("a/b\\c?d", "fallback"), "a_b_c_d.xlsx");
});

test("preserve URLs carry formula and formatting flags on the localized path", async () => {
  const result = await build({
    entryPoints: ["src/features/excel-merger/excelMergerHelpers.ts"],
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    logLevel: "silent",
    define: { "import.meta.env": JSON.stringify({ BASE_URL: "/base/" }) },
  });
  const helpers = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`);
  const previous = globalThis.window;
  Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { origin: "https://example.test" } } });
  try {
    assert.equal(helpers.createPreserveUrl("/tools/excel-merger/xls-preserve/", { formulas: true, formatting: false }), "/base/tools/excel-merger/xls-preserve/?formula=1&format=0");
    assert.equal(helpers.createPreserveUrl("/tools/excel-merger/xls-preserve", { formulas: false, formatting: true }), "/base/tools/excel-merger/xls-preserve?formula=0&format=1");
  } finally {
    if (previous === undefined) Reflect.deleteProperty(globalThis, "window");
    else Object.defineProperty(globalThis, "window", { configurable: true, value: previous });
  }
});
