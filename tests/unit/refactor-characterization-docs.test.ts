import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import initRhwp, { HwpDocument } from "@rhwp/core";
import { build } from "esbuild";
import ExcelJS from "exceljs";
import { PDFArray, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from "pdf-lib";

import { compareDocumentModels, diffText } from "../../src/features/document-compare/documentComparison.ts";
import { alignDocumentSequence, normalizeForMatch, textSimilarity } from "../../src/features/document-compare/documentAlignment.ts";
import { sniffDocumentFormat, validateDocumentPairFormats } from "../../src/features/document-compare/documentFormat.ts";
import { deduplicateDocumentFiles, documentFileKey, reorderDocumentFiles } from "../../src/features/document-compare/filePairs.ts";
import { preserveCsvValue, readCsvWorkbook } from "../../src/features/excel-merger/csvImport.ts";
import { buildIncomingSheetReferenceIndex, hasIncomingSheetReference } from "../../src/features/excel-merger/sheetReferences.ts";
import { encodeWordReportCells } from "../../src/features/excel-merger/wordReportText.ts";
import { requiresLegacySpreadsheetConversion, xlsPreserveError } from "../../src/features/excel-merger/xlsPreserve.ts";
import { finishPdfFiles, pdfFinishOutputBytes, preflightPdfFiles, type PdfFinishEngineInput } from "../../src/features/pdf-editor/finish/engine.ts";
import {
  applyParity, createPageSelection, formatCanonicalRange, parseRange, toggleThumbnailPage,
} from "../../src/features/pdf-editor/finish/selection.ts";
import { createWatermarkPlacements, inspectWatermarkRisks } from "../../src/features/pdf-editor/finish/watermark.ts";
import { pdfPageViewport } from "../../src/features/pdf-editor/finish/engine.ts";
import {
  buildFoldedTableRows, collectChangedTableRows, computeHalfFitScale, shouldStackWideTable, synthesizeTableLayout,
} from "../../src/features/word-compare/tableFold.ts";

const repositoryRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");

async function samplePdfFile(name = "report.pdf") {
  const document = await PDFDocument.create({ updateMetadata: false });
  document.addPage([400, 600]);
  document.addPage([500, 700]);
  document.addPage([400, 600]);
  const bytes = await document.save();
  return { bytes, file: new File([bytes], name, { type: "application/pdf" }) };
}

function selection(totalPages: number, range: string) {
  const state = createPageSelection(totalPages, range, "all", { startPage: 1, excludeCover: false });
  assert.ok(!("error" in state));
  return state;
}

function toArrayBuffer(value: ArrayBuffer | Uint8Array | Buffer) {
  return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer;
}

function pdfFinishInput(
  file: File,
  selectionState: ReturnType<typeof selection>,
  pageNumberTemplate = "P{page}/{pages}",
  watermarkText = "CONFIDENTIAL",
): PdfFinishEngineInput {
  return {
    files: [{ key: "main", file, selection: selectionState }],
    options: {
      template: watermarkText,
      region: "center",
      fontSize: 28,
      color: "#c02038",
      margin: 18,
      startNumber: 1,
      startPage: 1,
      excludeCover: false,
      watermark: {
        content: "text",
        layer: "foreground",
        pattern: "single",
        region: "center",
        rotation: -32,
        opacity: 0.35,
        sizePercent: 60,
        gap: 54,
        offsetX: 12,
        offsetY: 18,
      },
      textDecorations: [
        {
          template: pageNumberTemplate,
          region: "bottom-right",
          fontSize: 10,
          color: "#112233",
          margin: 18,
          startNumber: 1,
          startPage: 1,
          excludeCover: false,
        },
      ],
    },
    locale: "en-US",
    clock: () => new Date(2026, 11, 24, 12),
  };
}

function decodedPageStreams(document: PDFDocument, pageIndex: number) {
  const page = document.getPage(pageIndex);
  const raw = page.node.get(PDFName.of("Contents"));
  assert.ok(raw);
  const resolved = document.context.lookup(raw);
  const entries = resolved instanceof PDFArray ? resolved.asArray() : [raw];
  return entries.map((entry) => {
    const stream = document.context.lookup(entry);
    assert.ok(stream instanceof PDFRawStream);
    return Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1");
  });
}

test("pdf finish selection parses ranges, applies parity and toggles thumbnails", () => {
  assert.deepEqual(parseRange("3,1-2,2", 4), { ok: true, pages: [1, 2, 3], canonicalText: "1-3" });
  assert.deepEqual(parseRange("", 4), { ok: false, pages: [], error: "empty-range" });
  assert.deepEqual(parseRange("3-1", 4), { ok: false, pages: [], error: "descending-range" });
  assert.deepEqual(parseRange("1-5", 4), { ok: false, pages: [], error: "page-out-of-bounds" });
  assert.equal(formatCanonicalRange([5, 1, 2, 2, 3, 7]), "1-3,5,7");
  assert.deepEqual(applyParity([1, 2, 3, 4, 5], "even"), [2, 4]);
  const initial = createPageSelection(5, "1-5", "even", { startPage: 1, excludeCover: false });
  assert.ok(!("error" in initial));
  assert.deepEqual(initial.exactPages, [2, 4]);
  assert.equal(initial.canExecute, true);
  const toggled = toggleThumbnailPage(initial, 2, { startPage: 1, excludeCover: false });
  assert.deepEqual(toggled.exactPages, [4]);
  assert.equal(toggled.parity, "all");
  assert.equal(toggled.rangeText, "4");
  const blocked = toggleThumbnailPage(initial, 1, { startPage: 2, excludeCover: true });
  assert.equal(blocked, initial);
});

test("pdf finish watermark risk inspection and placement geometry", async () => {
  const { file } = await samplePdfFile();
  const document = await PDFDocument.load(await file.arrayBuffer());
  assert.deepEqual(inspectWatermarkRisks(document), []);
  document.catalog.set(PDFName.of("OCProperties"), document.context.obj({}));
  assert.deepEqual(inspectWatermarkRisks(document), ["risky-optional-content"]);
  const viewport = pdfPageViewport(document.getPage(0));
  assert.deepEqual(viewport, { width: 400, height: 600, rotation: 0, transform: [1, 0, 0, -1, 0, 600] });
  const single = createWatermarkPlacements({
    viewport, width: 200, height: 40,
    settings: { pattern: "single", region: "center", rotation: -32, gap: 54, offsetX: 12, offsetY: 18 },
    margin: 18,
  });
  assert.equal(single.ok, true);
  if (single.ok) {
    assert.equal(single.placements.length, 1);
    assert.equal(single.placements[0].rotation, -32);
    assert.ok(Math.abs(single.placements[0].centerX - 200) < 1e-6);
    assert.ok(Math.abs(single.placements[0].centerY - 300) < 1e-6);
  }
  const tiled = createWatermarkPlacements({
    viewport, width: 120, height: 30,
    settings: { pattern: "tile", region: "center", rotation: 0, gap: 40, offsetX: 10, offsetY: 10 },
    margin: 18,
  });
  assert.equal(tiled.ok, true);
  if (tiled.ok) assert.ok(tiled.placements.length > 1);
  assert.deepEqual(createWatermarkPlacements({
    viewport, width: 0, height: 30,
    settings: { pattern: "single", region: "center", rotation: 0, gap: 40, offsetX: 0, offsetY: 0 },
    margin: 18,
  }), { ok: false, error: "invalid-layout" });
});

test("pdf finish preflight and execution decorate a real three-page PDF with page numbers and text watermark", async () => {
  const { file } = await samplePdfFile("quarterly.pdf");
  const state = selection(3, "1-3");
  const input = pdfFinishInput(file, state, "P{page}/{pages} · {filename}", "CONFIDENTIAL");
  const preflight = await preflightPdfFiles(input);
  assert.deepEqual(preflight, { errors: [], warnings: [], embeddedFontOutputCount: 0 });
  const [output] = await finishPdfFiles(input);
  try {
    assert.equal(output.fileName, "quarterly-finished.pdf");
    assert.equal(output.key, "main");
    assert.deepEqual(output.warnings, []);
    const outputBytes = await pdfFinishOutputBytes(output);
    const decorated = await PDFDocument.load(outputBytes, { updateMetadata: false });
    assert.equal(decorated.getPageCount(), 3);
    assert.deepEqual(decorated.getPages().map((page) => [page.getWidth(), page.getHeight()]), [[400, 600], [500, 700], [400, 600]]);
    for (let pageIndex = 0; pageIndex < 3; pageIndex += 1) {
      const streams = decodedPageStreams(decorated, pageIndex);
      assert.ok(streams.length >= 2, `page ${pageIndex + 1} expected both text decoration and watermark streams`);
      assert.ok(streams.some((stream) => /\/Watermark[^ ]* Do/u.test(stream)), `page ${pageIndex + 1} missing watermark XObject draw`);
    }
    const watermarkForms = decorated.context
      .enumerateIndirectObjects()
      .map(([, object]) => object)
      .filter((object): object is PDFRawStream => object instanceof PDFRawStream && object.dict.get(PDFName.of("Subtype")) === PDFName.of("Form"));
    assert.ok(watermarkForms.length >= 1);
    const confidentialHex = Buffer.from("CONFIDENTIAL", "latin1").toString("hex").toLowerCase();
    assert.ok(
      watermarkForms.every((form) => Buffer.from(decodePDFRawStream(form).decode()).toString("latin1").toLowerCase().includes(`<${confidentialHex}>`)),
    );

    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const task = pdfjs.getDocument({ data: new Uint8Array(outputBytes) });
    try {
      const parsed = await task.promise;
      assert.equal(parsed.numPages, 3);
      for (let pageNumber = 1; pageNumber <= 3; pageNumber += 1) {
        const content = await (await parsed.getPage(pageNumber)).getTextContent();
        const text = content.items.map((item: { str?: string }) => item.str ?? "").join(" ");
        assert.ok(text.includes("CONFIDENTIAL"), `page ${pageNumber} text missing watermark: ${text}`);
        assert.ok(text.includes(`P${pageNumber}/3 · quarterly`), `page ${pageNumber} text missing page number: ${text}`);
      }
    } finally {
      await task.destroy();
    }
  } finally {
    await output.dispose();
  }
});

test("excel csv import preserves leading zeros and reads real CSV bytes into an ExcelJS workbook", async () => {
  assert.equal(preserveCsvValue("00123"), "00123");
  assert.equal(preserveCsvValue("3.14"), "3.14");
  assert.equal(preserveCsvValue("TRUE"), "TRUE");
  assert.equal(preserveCsvValue(""), null);
  const workbook = await readCsvWorkbook("code,amount,flag\n00123,3.14,TRUE\n00042,0,\n", "items");
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ["items"]);
  const sheet = workbook.getWorksheet("items")!;
  assert.equal(sheet.rowCount, 3);
  assert.deepEqual(sheet.getRow(1).values.slice(1), ["code", "amount", "flag"]);
  assert.deepEqual(sheet.getRow(2).values.slice(1), ["00123", "3.14", "TRUE"]);
  assert.deepEqual(sheet.getRow(3).values.slice(1), ["00042", "0"]);
  assert.equal(sheet.getRow(3).getCell(3).value, null);
});

test("excel sheet copies are preserved by formulas and word report text encodes cell strings", async () => {
  const workbook = new ExcelJS.Workbook();
  const source = workbook.addWorksheet("Data");
  source.getCell("A1").value = 10;
  const summary = workbook.addWorksheet("Summary");
  summary.getCell("B1").value = { formula: "Data!A1*2", result: 20 };
  summary.getCell("B2").value = { formula: "'Data'!A1 + 1", result: 11 };
  const index = buildIncomingSheetReferenceIndex(workbook);
  assert.deepEqual([...index], [source.id]);
  assert.equal(hasIncomingSheetReference(workbook, source, index), true);
  assert.equal(hasIncomingSheetReference(workbook, summary, index), false);

  const report = new ExcelJS.Workbook();
  report.addWorksheet("Report").getCell("A1").value = "A_x000D_B\u0007";
  encodeWordReportCells(report);
  assert.equal(report.getWorksheet("Report")!.getCell("A1").value, "A_x005F_x000D_B_x0007_");
});

test("excel legacy spreadsheet signature detection and localized error messages", async () => {
  const ole = new Blob([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0])]);
  const xml = new Blob([new TextEncoder().encode("<?xml version=\"1.0\"?><Workbook xmlns=\"urn:schemas-microsoft-com:office:spreadsheet\"/>")]);
  const plain = new Blob([new TextEncoder().encode("header,value\na,1\n")]);
  assert.equal(await requiresLegacySpreadsheetConversion(ole), true);
  assert.equal(await requiresLegacySpreadsheetConversion(xml), true);
  assert.equal(await requiresLegacySpreadsheetConversion(plain), false);
  assert.equal(xlsPreserveError(new DOMException("stop", "AbortError"), "en"), "XLS preparation was cancelled.");
  assert.equal(xlsPreserveError(new Error("office-operation-timeout"), "en", "old.xls"), "Conversion of 'old.xls' took longer than expected. Keep this tab open and try again.");
  assert.equal(xlsPreserveError(new Error("isolation-required"), "ko").includes("최신 Chrome 또는 Edge"), true);
});

async function loadExcelWorker() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "wt-docs-excel-worker-"));
  const outfile = path.join(directory, "excel.worker.mjs");
  await build({
    entryPoints: [path.join(repositoryRoot, "src/features/excel-merger/excel.worker.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
    banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  });
  const messages: any[] = [];
  const previous = {
    self: (globalThis as any).self,
    postMessage: (globalThis as any).postMessage,
    onmessage: (globalThis as any).onmessage,
  };
  (globalThis as any).self = globalThis;
  (globalThis as any).postMessage = (message: any) => messages.push(message);
  try {
    await import(pathToFileURL(outfile).href);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  return {
    messages,
    onmessage: (globalThis as any).onmessage as (event: { data: unknown }) => Promise<void>,
    restore: () => {
      (globalThis as any).self = previous.self;
      (globalThis as any).postMessage = previous.postMessage;
      (globalThis as any).onmessage = previous.onmessage;
    },
  };
}

async function workbookBuffer(rowsBySheet: Record<string, string[][]>) {
  const workbook = new ExcelJS.Workbook();
  for (const [name, rows] of Object.entries(rowsBySheet)) workbook.addWorksheet(name).addRows(rows);
  return toArrayBuffer(await workbook.xlsx.writeBuffer());
}

test("excel worker merges two real XLSX workbooks vertically and removes the repeated header row", async () => {
  const worker = await loadExcelWorker();
  try {
    const first = await workbookBuffer({ Records: [["ID", "Name"], ["1", "Alpha"], ["2", "Beta"]] });
    const second = await workbookBuffer({ Records: [["ID", "Name"], ["3", "Gamma"], ["4", "Delta"]] });
    worker.messages.length = 0;
    await worker.onmessage({
      data: {
        type: "merge", language: "en",
        files: [
          { id: "a", name: "first.xlsx", buffer: first },
          { id: "b", name: "second.xlsx", buffer: second },
        ],
        options: {
          mergeMode: "vertical", trimEmptyEdges: false, sheetTrimRows: false, sheetTrimColumns: false,
          sheetTrimThreshold: 3, skipHeaderRows: 1, sheetNameRule: "file-sheet",
        },
      },
    });
    const final = worker.messages.at(-1);
    assert.equal(final.type, "result");
    assert.equal(final.result.fileCount, 2);
    assert.equal(final.result.sheetCount, 2);
    assert.equal(final.result.outputSheetCount, 1);
    const output = new ExcelJS.Workbook();
    await output.xlsx.load(final.result.buffer);
    const sheet = output.worksheets[0];
    assert.equal(sheet.name, "Merged Result");
    assert.equal(sheet.rowCount, 5);
    assert.deepEqual(sheet.getSheetValues().slice(1).map((row: any[]) => row.slice(1)), [
      ["ID", "Name"], ["1", "Alpha"], ["2", "Beta"], ["3", "Gamma"], ["4", "Delta"],
    ]);
  } finally {
    worker.restore();
  }
});

test("excel worker merges two real XLSX workbooks as separate sheets preserving each header", async () => {
  const worker = await loadExcelWorker();
  try {
    const first = await workbookBuffer({ Sales: [["Month", "Total"], ["2026-11", "1200"]] });
    const second = await workbookBuffer({ Costs: [["Month", "Total"], ["2026-11", "800"]] });
    worker.messages.length = 0;
    await worker.onmessage({
      data: {
        type: "merge", language: "en",
        files: [
          { id: "a", name: "sales.xlsx", buffer: first },
          { id: "b", name: "costs.xlsx", buffer: second },
        ],
        options: {
          mergeMode: "sheets", trimEmptyEdges: false, sheetTrimRows: false, sheetTrimColumns: false,
          sheetTrimThreshold: 3, skipHeaderRows: 0, sheetNameRule: "file-sheet",
        },
      },
    });
    const final = worker.messages.at(-1);
    assert.equal(final.type, "result");
    const output = new ExcelJS.Workbook();
    await output.xlsx.load(final.result.buffer);
    assert.deepEqual(output.worksheets.map((sheet) => sheet.name), ["sales_Sales", "costs_Costs"]);
    assert.deepEqual(output.worksheets[0].getRow(1).values.slice(1), ["Month", "Total"]);
    assert.deepEqual(output.worksheets[1].getRow(2).values.slice(1), ["2026-11", "800"]);
  } finally {
    worker.restore();
  }
});

function paragraphModel(text: string, location: string) {
  return { type: "paragraph" as const, text, format: "", location };
}

test("document compare computes diffs, sequence alignment, format sniffing and pair validation", async () => {
  assert.deepEqual(diffText("the quick brown fox", "the fast brown fox"), [
    { type: "equal", text: "the " }, { type: "deleted", text: "quick" },
    { type: "added", text: "fast" }, { type: "equal", text: " brown fox" },
  ]);
  assert.equal(normalizeForMatch("  Hello   World  "), "hello world");
  assert.equal(textSimilarity("hello world", "hello world"), 1);
  assert.equal(textSimilarity("hello world", "goodbye moon"), 0);
  const before = ["Keep first", "Old sentence", "Keep last"].map((text, index) => paragraphModel(text, `p${index + 1}`));
  const after = ["Keep first", "New sentence", "Keep last"].map((text, index) => paragraphModel(text, `p${index + 1}`));
  const groups = alignDocumentSequence(before, after, { textOf: (item) => item.text });
  assert.equal(groups.length, 3);
  assert.deepEqual(groups.map((group) => [group.beforeIndexes, group.afterIndexes]), [[[0], [0]], [[1], [1]], [[2], [2]]]);
  const model = (blocks: typeof before) => ({ blocks, headerFooter: [], notes: [], warnings: [] });
  const compared = compareDocumentModels("before.docx", "after.docx", model(before), model(after), { formatting: false, tables: false, metadata: false }, "en");
  assert.equal(compared.summary.changed, 1);
  assert.equal(compared.summary.unchanged, 2);
  assert.equal(compared.changes.length, 1);
  assert.equal(compared.changes[0].before, "Old sentence");
  assert.equal(compared.changes[0].after, "New sentence");
  assert.equal(compared.manifest.inputRevision.before, undefined);
  assert.equal(compared.manifest.policyVersion, "worklazy-document-1");

  const zip = new (await import("jszip")).default();
  zip.file("word/document.xml", "<w:document/>");
  const docx = toArrayBuffer(await zip.generateAsync({ type: "uint8array" }));
  assert.equal(sniffDocumentFormat(docx), "docx");
  const hwpxZip = new (await import("jszip")).default();
  hwpxZip.file("Contents/content.hpf", "<hp:document/>");
  const hwpx = toArrayBuffer(await hwpxZip.generateAsync({ type: "uint8array" }));
  assert.equal(sniffDocumentFormat(hwpx), "hwpx");
  assert.equal(sniffDocumentFormat(new Uint8Array(16).buffer), "unknown");
  assert.deepEqual(validateDocumentPairFormats("docx", "docx", "en"), {
    before: "docx", after: "docx", family: "word", trackedDocxEligible: true,
  });
  assert.deepEqual(validateDocumentPairFormats("docx", "hwp", "en"), {
    before: "docx", after: "hwp", family: "cross", trackedDocxEligible: false,
  });
  assert.throws(() => validateDocumentPairFormats("encrypted-office", "docx", "en"), /Password-protected Word files are not supported/);
  assert.deepEqual(validateDocumentPairFormats("hwp", "hwpx", "en"), {
    before: "hwp", after: "hwpx", family: "hwp", trackedDocxEligible: false,
  });
});

test("document compare file pair keys, reorder and deduplication", () => {
  const first = new File(["a"], "a.docx", {
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    lastModified: 1700000000000,
  });
  const second = new File(["bb"], "b.hwp", { lastModified: 1700000000001 });
  const duplicate = new File(["a"], "a.docx", { lastModified: 1700000000000 });
  assert.equal(documentFileKey(first), `a.docx:${first.size}:${first.lastModified}`);
  assert.deepEqual(reorderDocumentFiles([first, second], 0, 1).map((file) => file.name), ["b.hwp", "a.docx"]);
  assert.deepEqual(reorderDocumentFiles([first, second], 0, 5).map((file) => file.name), ["a.docx", "b.hwp"]);
  const files = [first, second, duplicate];
  assert.deepEqual(deduplicateDocumentFiles(files).map((file) => documentFileKey(file)), [
    documentFileKey(first), documentFileKey(second),
  ]);
});

test("word table fold synthesizes layout, measures fit and folds unchanged rows around merged cells", () => {
  const cell = (text: string) => ({ text, format: "", location: "cell", segments: [], comments: [] });
  const grid = [[cell("A"), cell("B")], [cell("C"), cell("D")], [cell("E"), cell("F")]];
  const layout = synthesizeTableLayout(undefined, grid);
  assert.equal(layout.unit, "none");
  assert.deepEqual(layout.colWidths, [1, 1]);
  assert.equal(layout.cells.length, 6);
  assert.deepEqual(layout.cells[0], { row: 0, col: 0, rowSpan: 1, colSpan: 1 });
  assert.equal(computeHalfFitScale(1000, 500), 0.5);
  assert.equal(computeHalfFitScale(200, 500), 1);
  assert.equal(shouldStackWideTable(0.5, false, "auto", 0.7), true);
  assert.equal(shouldStackWideTable(0.9, false, "auto", 0.7), false);
  assert.equal(shouldStackWideTable(0.2, true, "auto", 0.7), false);
  assert.equal(shouldStackWideTable(0.2, false, "side-by-side", 0.7), false);
  assert.equal(shouldStackWideTable(0.2, false, "stacked", 0.7), true);
  const mergedLayout = synthesizeTableLayout({
    unit: "twips", colWidths: [2000, 2000], headerRows: 1,
    cells: [
      { row: 0, col: 0, rowSpan: 1, colSpan: 1 },
      { row: 0, col: 1, rowSpan: 1, colSpan: 1 },
      { row: 1, col: 0, rowSpan: 3, colSpan: 1 },
      { row: 1, col: 1, rowSpan: 1, colSpan: 1 },
      { row: 2, col: 1, rowSpan: 1, colSpan: 1 },
      { row: 3, col: 1, rowSpan: 1, colSpan: 1 },
    ],
  }, grid);
  const kinds = [
    ["unchanged", "unchanged"], ["changed", "changed"], ["unchanged", "unchanged"], ["unchanged", "unchanged"],
  ];
  const changed = collectChangedTableRows({
    index: 0, kind: "changed", beforeIndex: 0, afterIndex: 0, before: grid, after: grid,
    rowPairs: [], columnPairs: [], beforeKinds: kinds as any, afterKinds: kinds as any,
    layout: { before: mergedLayout, after: mergedLayout },
  });
  assert.deepEqual([...changed.beforeRows], [1, 2, 3]);
  assert.deepEqual([...changed.afterRows], [1, 2, 3]);
  const blocks = buildFoldedTableRows(mergedLayout, 4, new Set([0, 3]), true);
  assert.deepEqual(blocks.map((block) => block.type === "fold" ? ["fold", block.fromRow, block.toRow, block.hiddenCount] : ["rows", block.startRow, block.endRow]), [
    ["rows", 0, 0], ["fold", 1, 2, 2], ["rows", 3, 3],
  ]);
  const tail = blocks[2] as Extract<typeof blocks[number], { type: "rows" }>;
  assert.deepEqual(tail.rows[0].cells, [
    {
      row: 3, col: 0, rowSpan: 1, colSpan: 1, continued: true,
      source: { row: 1, col: 0, rowSpan: 3, colSpan: 1 },
    },
    {
      row: 3, col: 1, rowSpan: 1, colSpan: 1, continued: false,
      source: { row: 3, col: 1, rowSpan: 1, colSpan: 1 },
    },
  ]);
});

async function loadHwpRedline() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "wt-docs-hwp-redline-"));
  const outfile = path.join(directory, "hwpRedline.mjs");
  const rhwpPath = path.resolve(repositoryRoot, "node_modules/@rhwp/core/rhwp.js");
  await build({
    stdin: {
      contents: 'export { buildHwpRedline } from "./src/features/hwp-compare/hwpRedline.ts";',
      resolveDir: repositoryRoot,
      loader: "ts",
    },
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
    external: ["@rhwp/core"],
    plugins: [{
      name: "rhwp-external",
      setup(plugin) {
        plugin.onResolve({ filter: /^@rhwp\/core$/ }, () => ({ path: rhwpPath, external: true }));
      },
    }],
  });
  try {
    return { module: await import(pathToFileURL(outfile).href) as typeof import("../../src/features/hwp-compare/hwpRedline.ts") };
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test("hwp redline paints a real HWP sample through the bundled module and records redline marks", async () => {
  const wasm = fs.readFileSync(path.join(repositoryRoot, "node_modules/@rhwp/core/rhwp_bg.wasm"));
  (globalThis as unknown as { measureTextWidth: (font: string, text: string) => number }).measureTextWidth = (_font, text) => Array.from(String(text)).length * 8;
  await initRhwp({ module_or_path: wasm });
  const samplePath = path.join(repositoryRoot, "public/vendor/rhwp-studio/0.9.2/samples/shift-return.hwp");
  const sample = new HwpDocument(new Uint8Array(fs.readFileSync(samplePath)));
  const beforeText = sample.getTextRange(0, 0, 0, sample.getParagraphLength(0, 0));
  const at = beforeText.indexOf("컴퓨터");
  assert.ok(at > 0);
  assert.deepEqual(JSON.parse(sample.deleteText(0, 0, at, "컴퓨터".length)), { ok: true, charOffset: at });
  assert.deepEqual(JSON.parse(sample.insertText(0, 0, at, "PC")), { ok: true, charOffset: at + 2 });
  const afterBytes = sample.exportHwp();
  const afterText = sample.getTextRange(0, 0, 0, sample.getParagraphLength(0, 0));
  sample.free();

  const nativeSource = { format: "hwp" as const, story: "body", paragraph: 0 };
  const blocksOf = (text: string) => [{
    type: "paragraph" as const, text, rawText: text, format: "", location: "p1", nativeSource,
  }];
  const models = [
    { blocks: blocksOf(beforeText), headerFooter: [], notes: [], warnings: [] },
    { blocks: blocksOf(afterText), headerFooter: [], notes: [], warnings: [] },
  ];
  const comparison = compareDocumentModels("before.hwp", "after.hwp", models[0], models[1], {
    formatting: false, tables: false, metadata: false,
  }, "en");
  assert.deepEqual(comparison.summary, { added: 0, deleted: 0, changed: 1, format: 0, unchanged: 0, moved: 0 });
  assert.equal(comparison.changes[0].before, beforeText);
  assert.equal(comparison.changes[0].after, afterText);

  const { module } = await loadHwpRedline();
  const result = module.buildHwpRedline({
    beforeName: "before.hwp", afterName: "after.hwp",
    before: { blocks: models[0].blocks }, after: { blocks: models[1].blocks },
    comparison, formatting: false, tables: false,
    afterBuffer: toArrayBuffer(afterBytes), afterFormat: "hwp", language: "en",
  });
  assert.equal(result.trackedFormat, "hwp");
  assert.equal(result.warning, undefined);
  assert.ok(result.trackedBuffer && result.trackedBuffer.byteLength > 0);
  const tracked = new HwpDocument(new Uint8Array(result.trackedBuffer!));
  assert.equal(tracked.getParagraphCount(0), 3);
  const body = tracked.getTextRange(0, 1, 0, tracked.getParagraphLength(0, 1));
  assert.equal(body, "한/글과 컴퓨터에서는PC에서는 다음과 같이 강제 줄바꿈\n과 하드 줄바꿈");
  const marks = Array.from({ length: body.length }, (_, index) => {
    const style = JSON.parse(tracked.getCharPropertiesAt(0, 1, index));
    return { char: body[index], color: style.textColor, strike: style.strikethrough, bold: style.bold };
  }).filter((mark) => mark.color === "#1d4ed8" || mark.color === "#dc2626");
  assert.equal(marks.filter((mark) => mark.strike && mark.color === "#1d4ed8").map((mark) => mark.char).join(""), "컴퓨터에서는");
  assert.equal(marks.filter((mark) => mark.bold && mark.color === "#dc2626").map((mark) => mark.char).join(""), "PC에서는");
  tracked.free();
});
