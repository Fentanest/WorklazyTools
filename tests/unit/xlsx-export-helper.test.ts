import assert from "node:assert/strict";
import test from "node:test";

import ExcelJS from "exceljs";
import JSZip from "jszip";

import {
  applySafeCellValue,
  buildStyledXlsxWorkbook,
  measureCjkDisplayWidth,
  needsTextProtection,
  STYLE_POOL,
  writeStyledXlsxBuffer,
} from "../../src/features/spreadsheet-core/xlsxExportWorkerHelper.ts";
import { sanitizeXlsxText } from "../../src/utils/xlsxReport.ts";
import { scanOoxmlLoss } from "../../src/features/spreadsheet-core/ooxmlLossScanner.ts";

test("STYLE_POOL stays frozen and shares the same fill objects across cells and 50,000 rows build", () => {
  assert.ok(Object.isFrozen(STYLE_POOL));
  assert.ok(Object.isFrozen(STYLE_POOL.header));
  assert.ok(Object.isFrozen(STYLE_POOL.header.fill));
  assert.ok(Object.isFrozen(STYLE_POOL.filled.fill));
  assert.ok(Object.isFrozen(STYLE_POOL.warning.fill));
  assert.ok(Object.isFrozen(STYLE_POOL.unmatched.fill));

  const directWorkbook = new ExcelJS.Workbook();
  const directSheet = directWorkbook.addWorksheet("Direct");
  applySafeCellValue(directSheet.getCell("A1"), { value: "a", status: "filled" });
  applySafeCellValue(directSheet.getCell("A2"), { value: "b", status: "filled" });
  applySafeCellValue(directSheet.getCell("A3"), { value: "c", status: "warning" });
  applySafeCellValue(directSheet.getCell("A4"), { value: "d", status: "unmatched" });
  assert.equal(directSheet.getCell("A1").fill, STYLE_POOL.filled.fill);
  assert.equal(directSheet.getCell("A2").fill, STYLE_POOL.filled.fill);
  assert.equal(directSheet.getCell("A3").fill, STYLE_POOL.warning.fill);
  assert.equal(directSheet.getCell("A4").fill, STYLE_POOL.unmatched.fill);

  const rows = Array.from({ length: 50_000 }, (_, index) => [
    index,
    {
      value: `row-${index}`,
      status: index % 3 === 0 ? ("filled" as const) : ("warning" as const),
    },
  ]);
  const workbook = buildStyledXlsxWorkbook([
    {
      name: "Large",
      headers: ["index", "value"],
      rows,
      freezeHeader: true,
    },
  ]);
  const sheet = workbook.getWorksheet("Large");
  assert.ok(sheet);
  assert.equal(sheet.rowCount, 50_001);
  assert.equal(sheet.getCell("A2").value, 0);
  assert.equal(sheet.getCell("B50001").value, "row-49999");
  assert.equal(sheet.getCell("B2").fill, STYLE_POOL.filled.fill);
  assert.equal(sheet.getCell("B3").fill, STYLE_POOL.warning.fill);
  assert.deepEqual(sheet.views, [{ state: "frozen", ySplit: 1 }]);
  assert.equal(sheet.getCell("A1").font, STYLE_POOL.header.font);
  assert.equal(sheet.getCell("A1").fill, STYLE_POOL.header.fill);
});

test("writeStyledXlsxBuffer protects text, formula prefixes and control characters through ExcelJS", async () => {
  assert.equal(needsTextProtection("01012345678"), true);
  assert.equal(needsTextProtection("06236"), true);
  assert.equal(needsTextProtection("=1+1"), true);
  assert.equal(needsTextProtection("+cmd"), true);
  assert.equal(needsTextProtection("-2+3"), true);
  assert.equal(needsTextProtection("@SUM(A1)"), true);
  assert.equal(needsTextProtection("12345"), false);
  assert.equal(needsTextProtection("0"), false);

  const rows = [
    ["01012345678"],
    ["06236"],
    ["=1+1"],
    ["+cmd"],
    ["-2+3"],
    ["@SUM(A1)"],
    [{ value: "ctrl\u0000char", note: "memo\u0000safe" }],
    [{ value: 1234, forceText: true }],
    ["regular"],
  ];
  const buffer = await writeStyledXlsxBuffer([
    { name: "Safety", headers: ["value"], rows },
  ], { creator: "Worklazy Test" });
  assert.ok(buffer instanceof ArrayBuffer);
  assert.ok(buffer.byteLength > 0);

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sheet = workbook.getWorksheet("Safety");
  assert.ok(sheet);
  assert.equal(workbook.creator, "Worklazy Test");
  assert.equal(sheet.getCell("A1").font?.bold, true);
  assert.deepEqual(sheet.getCell("A1").fill, STYLE_POOL.header.fill);

  const expectedProtected = [
    ["01012345678"],
    ["06236"],
    ["=1+1"],
    ["+cmd"],
    ["-2+3"],
    ["@SUM(A1)"],
  ];
  expectedProtected.forEach(([value], index) => {
    const cell = sheet.getCell(index + 2, 1);
    assert.equal(cell.value, value);
    assert.equal(cell.numFmt, "@");
  });

  const sanitizedValue = sanitizeXlsxText("ctrl\u0000char");
  const sanitizedNote = sanitizeXlsxText("memo\u0000safe");
  const controlCell = sheet.getCell("A8");
  assert.equal(controlCell.value, sanitizedValue);
  assert.equal(controlCell.value, "ctrl\uFFFDchar");
  assert.equal(controlCell.note, sanitizedNote);
  assert.equal(controlCell.note, "memo\uFFFDsafe");
  assert.equal(String(controlCell.value).includes("\u0000"), false);
  assert.equal(String(controlCell.note).includes("\u0000"), false);

  assert.equal(sheet.getCell("A9").value, "1234");
  assert.equal(sheet.getCell("A9").numFmt, "@");
  assert.equal(sheet.getCell("A10").value, "regular");
});

test("CJK display width counts wide characters twice and drives wider Excel columns", () => {
  assert.equal(measureCjkDisplayWidth("abc"), 3);
  assert.equal(measureCjkDisplayWidth("한글"), 4);
  assert.equal(measureCjkDisplayWidth("漢字"), 4);
  assert.equal(measureCjkDisplayWidth("カナ"), 4);
  assert.equal(measureCjkDisplayWidth("Ａ！"), 4);
  assert.equal(measureCjkDisplayWidth("a\n가나다"), 6);

  const workbook = buildStyledXlsxWorkbook([
    {
      name: "Widths",
      headers: ["English", "Korean"],
      rows: [["short", "가나다라마바"]],
    },
  ]);
  const sheet = workbook.getWorksheet("Widths");
  assert.ok(sheet);
  const englishWidth = sheet.getColumn(1).width ?? 0;
  const koreanWidth = sheet.getColumn(2).width ?? 0;
  assert.ok(koreanWidth > englishWidth, `expected wider CJK column (${koreanWidth} > ${englishWidth})`);
  assert.ok(englishWidth >= 10 && koreanWidth <= 52);
});

test("scanOoxmlLoss detects every lossy OOXML category and leaves a plain workbook clean", async () => {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", '<Types><Override ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/></Types>');
  zip.file("xl/workbook.xml", "<workbook/>");
  zip.file("xl/vbaProject.bin", new Uint8Array([1, 2, 3]));
  zip.file("xl/charts/chart1.xml", "<chart/>");
  zip.file("xl/pivotTables/pivotTable1.xml", "<pivotTable/>");
  zip.file("xl/slicers/slicer1.xml", "<slicer/>");
  zip.file("xl/timelines/timeline1.xml", "<timeline/>");
  zip.file("xl/drawings/drawing1.xml", "<drawing/>");
  zip.file("xl/externalLinks/externalLink1.xml", "<externalLink/>");
  zip.file("xl/worksheets/sheet1.xml", "<worksheet><extLst><sparklineGroups/></extLst></worksheet>");
  zip.file("xl/threadedComments/threadedComment1.xml", "<threadedComment/>");
  zip.file("xl/ctrlProps/ctrlProp1.xml", "<ctrlProp/>");
  const lossyBytes = await zip.generateAsync({ type: "uint8array" });
  const lossy = await scanOoxmlLoss(lossyBytes);
  assert.equal(lossy.hasPotentialLoss, true);
  assert.equal(lossy.isMacroEnabled, true);
  assert.deepEqual(lossy.categories, [
    "macros",
    "charts",
    "pivotTables",
    "slicers",
    "drawings",
    "externalLinks",
    "sparklinesOrExtensions",
    "threadedComments",
    "controls",
  ]);
  const byCategory = new Map(lossy.items.map((item) => [item.category, item]));
  assert.deepEqual(byCategory.get("macros"), { category: "macros", count: 1, entries: ["xl/vbaProject.bin"] });
  assert.deepEqual(byCategory.get("charts"), { category: "charts", count: 1, entries: ["xl/charts/chart1.xml"] });
  assert.deepEqual(byCategory.get("pivotTables"), { category: "pivotTables", count: 1, entries: ["xl/pivotTables/pivotTable1.xml"] });
  assert.deepEqual(byCategory.get("slicers"), {
    category: "slicers",
    count: 2,
    entries: ["xl/slicers/slicer1.xml", "xl/timelines/timeline1.xml"],
  });
  assert.deepEqual(byCategory.get("drawings"), { category: "drawings", count: 1, entries: ["xl/drawings/drawing1.xml"] });
  assert.deepEqual(byCategory.get("externalLinks"), {
    category: "externalLinks",
    count: 1,
    entries: ["xl/externalLinks/externalLink1.xml"],
  });
  assert.deepEqual(byCategory.get("sparklinesOrExtensions"), {
    category: "sparklinesOrExtensions",
    count: 1,
    entries: ["xl/worksheets/sheet1.xml"],
  });
  assert.deepEqual(byCategory.get("threadedComments"), {
    category: "threadedComments",
    count: 1,
    entries: ["xl/threadedComments/threadedComment1.xml"],
  });
  assert.deepEqual(byCategory.get("controls"), {
    category: "controls",
    count: 1,
    entries: ["xl/ctrlProps/ctrlProp1.xml"],
  });

  const plainWorkbook = new ExcelJS.Workbook();
  plainWorkbook.addWorksheet("Plain").getCell("A1").value = "ok";
  const plainBytes = new Uint8Array(await plainWorkbook.xlsx.writeBuffer());
  const plain = await scanOoxmlLoss(plainBytes.buffer.slice(plainBytes.byteOffset, plainBytes.byteOffset + plainBytes.byteLength));
  assert.deepEqual(plain, { hasPotentialLoss: false, isMacroEnabled: false, categories: [], items: [] });

  const notZip = await scanOoxmlLoss(new Uint8Array([1, 2, 3, 4]));
  assert.deepEqual(notZip, { hasPotentialLoss: false, isMacroEnabled: false, categories: [], items: [] });
});
