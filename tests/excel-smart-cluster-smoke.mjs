import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import ExcelJS from "exceljs";
import JSZip from "jszip";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import puppeteer from "puppeteer-core";

const baseUrl = process.env.TEST_BASE_URL || "http://127.0.0.1:4173";
const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "worklazy-excel-smart-cluster-smoke-"));
const downloadRoot = path.join(temporaryDirectory, "downloads");

async function writeWorkbookBuffer(sheetName, rows, transform) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(sheetName);
  rows.forEach((row) => sheet.addRow(row));
  if (transform) transform(workbook, sheet);
  const raw = await workbook.xlsx.writeBuffer();
  return Buffer.from(raw);
}

async function writeWorkbookWithChart(filePath, sheetName, rows) {
  const baseBuffer = await writeWorkbookBuffer(sheetName, rows);
  const zip = await JSZip.loadAsync(baseBuffer);
  zip.file("xl/charts/chart1.xml", "<c:chartSpace xmlns:c=\"http://schemas.openxmlformats.org/drawingml/2006/chart\"/>");
  const patched = await zip.generateAsync({ type: "nodebuffer" });
  await fs.writeFile(filePath, patched);
}

async function writeDigitalTablePdf(filePath) {
  const pdfDoc = await PDFDocument.create();
  const page = pdfDoc.addPage([595, 842]);
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const left = 72;
  const top = 740;
  const colWidths = [180, 160];
  const rowHeight = 32;
  const rows = [
    ["Item", "Amount"],
    ["Notebook", "1200"],
    ["Pen", "3500"],
  ];
  const totalWidth = colWidths[0] + colWidths[1];
  const totalHeight = rowHeight * rows.length;

  for (let r = 0; r <= rows.length; r += 1) {
    const y = top - r * rowHeight;
    page.drawLine({
      start: { x: left, y },
      end: { x: left + totalWidth, y },
      thickness: 1,
      color: rgb(0, 0, 0),
    });
  }
  let xCursor = left;
  for (let c = 0; c <= colWidths.length; c += 1) {
    page.drawLine({
      start: { x: xCursor, y: top },
      end: { x: xCursor, y: top - totalHeight },
      thickness: 1,
      color: rgb(0, 0, 0),
    });
    if (c < colWidths.length) xCursor += colWidths[c];
  }
  for (let r = 0; r < rows.length; r += 1) {
    const textY = top - r * rowHeight - 21;
    page.drawText(rows[r][0], { x: left + 10, y: textY, size: 12, font, color: rgb(0, 0, 0) });
    page.drawText(rows[r][1], { x: left + colWidths[0] + 10, y: textY, size: 12, font, color: rgb(0, 0, 0) });
  }
  await fs.writeFile(filePath, await pdfDoc.save());
}

async function writeEmptyPdf(filePath) {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.addPage([595, 842]);
  await fs.writeFile(filePath, await pdfDoc.save());
}

async function waitForDownload(directory, previousNames, extension, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const entries = await fs.readdir(directory);
    const match = entries.find((name) => !previousNames.has(name) && name.endsWith(extension) && !name.endsWith(".crdownload"));
    if (match) {
      const fullPath = path.join(directory, match);
      const stat = await fs.stat(fullPath);
      if (stat.size > 0) return { name: match, bytes: await fs.readFile(fullPath) };
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out waiting for ${extension} download in ${directory}`);
}

async function triggerAndCollectDownload(client, subDir, extension, triggerFn) {
  const targetDir = path.join(downloadRoot, subDir);
  await fs.mkdir(targetDir, { recursive: true });
  await client.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: targetDir });
  const before = new Set(await fs.readdir(targetDir));
  await triggerFn();
  return waitForDownload(targetDir, before, extension);
}

try {
  await fs.mkdir(downloadRoot, { recursive: true });
  const compareLeftPath = path.join(temporaryDirectory, "compare-left.xlsx");
  const compareRightChartPath = path.join(temporaryDirectory, "compare-right-chart.xlsx");
  const mergeAPath = path.join(temporaryDirectory, "merge-a.xlsx");
  const mergeBPath = path.join(temporaryDirectory, "merge-b.xlsx");
  const tablePdfPath = path.join(temporaryDirectory, "digital-table.pdf");
  const emptyPdfPath = path.join(temporaryDirectory, "empty-page.pdf");
  const cleanerAmountPath = path.join(temporaryDirectory, "cleaner-amount.xlsx");

  await fs.writeFile(compareLeftPath, await writeWorkbookBuffer("Sheet1", [
    ["ID", "Amount"],
    ["A1", 100],
    ["A2", 200],
  ]));
  await writeWorkbookWithChart(compareRightChartPath, "Sheet1", [
    ["ID", "Amount"],
    ["A1", 150],
  ]);
  await fs.writeFile(mergeAPath, await writeWorkbookBuffer("SalesA", [
    ["구분", "금액"],
    ["A", 100],
    ["A", "200"],
    ["B", 50],
  ]));
  await fs.writeFile(mergeBPath, await writeWorkbookBuffer("SalesB", [
    ["금액", "구분", "비고"],
    [30, "A", "추가"],
  ]));
  await writeDigitalTablePdf(tablePdfPath);
  await writeEmptyPdf(emptyPdfPath);
  await fs.writeFile(cleanerAmountPath, await writeWorkbookBuffer("Amounts", [
    ["금액"],
    [1250000],
    [0],
  ]));

  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
    headless: true,
    protocolTimeout: 240_000,
    args: [
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost",
    ],
  });

  try {
    const ALLOWED_STATIC_PROVIDER_HOSTS = new Set([
      "www.googletagmanager.com",
      "wcs.pstatic.net",
      "pagead2.googlesyndication.com",
      "ads-partners.coupang.com",
    ]);
    const blockedStaticProviderRequests = [];
    const unexpectedExternalRequests = [];
    const postLoadExternalRequests = [];
    const pageErrors = [];
    const failedRequests = [];

    const openPage = async (urlPath) => {
      const page = await browser.newPage();
      let loaded = false;
      await page.setViewport({ width: 1360, height: 940, deviceScaleFactor: 1 });
      page.setDefaultTimeout(120_000);
      await page.evaluateOnNewDocument(() => {
        window.__WORKLAZY_MOCK_PROVIDERS__ = true;
      });
      // External network access is blocked at the Chromium resolver layer above
      // to avoid CDP request interception deadlocking Pyodide module workers.
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (["http:", "https:"].includes(url.protocol) && url.origin !== new URL(baseUrl).origin) {
          if (ALLOWED_STATIC_PROVIDER_HOSTS.has(url.hostname) && !loaded) {
            blockedStaticProviderRequests.push(request.url());
          } else if (loaded) {
            postLoadExternalRequests.push(`${urlPath}: ${request.url()}`);
          } else {
            unexpectedExternalRequests.push(`${urlPath}: ${request.url()}`);
          }
        }
      });
      page.on("pageerror", (error) => pageErrors.push(`${urlPath}: ${error.message}`));
      page.on("requestfailed", (request) => {
        const url = new URL(request.url());
        const reason = request.failure()?.errorText || "unknown";
        if (url.origin === new URL(baseUrl).origin && reason !== "net::ERR_ABORTED") {
          failedRequests.push(`${urlPath}: ${request.url()} ${reason}`);
        }
      });
      page.on("dialog", (dialog) => void dialog.accept());
      const client = await page.createCDPSession();
      await page.goto(`${baseUrl}${urlPath}`, { waitUntil: "networkidle2" });
      loaded = true;
      return { page, client };
    };

    // 1. excel-compare: paste 4 tabs + original highlight OOXML loss dialog
    let compareSummary;
    {
      const { page, client } = await openPage("/ko/tools/excel-compare/");
      try {
        await page.waitForSelector('[data-testid="excel-compare-input-source"]');
        const initialCompare = await page.evaluate(() => ({
          radios: document.querySelectorAll('[data-testid="excel-compare-mode-grid"] button[role="radio"]').length,
          fileInputs: document.querySelectorAll('[data-testid="excel-compare-page"] input[type="file"]').length,
          pasteMounted: Boolean(document.querySelector('[data-testid="excel-paste-side-left"]')),
        }));
        if (initialCompare.radios !== 3 || initialCompare.fileInputs !== 1 || initialCompare.pasteMounted) {
          throw new Error(`excel-compare initial contract failed: ${JSON.stringify(initialCompare)}`);
        }

        await page.click('[data-testid="excel-compare-input-source"] button[data-input-source="paste"]');
        await page.waitForSelector('[data-testid="excel-paste-preview-left"] textarea');
        await page.evaluate(() => {
          const fill = (selector, text) => {
            const textarea = document.querySelector(selector);
            const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
            setter.call(textarea, text);
            textarea.dispatchEvent(new Event("input", { bubbles: true }));
          };
          fill('[data-testid="excel-paste-preview-left"] textarea', "K1\t0\nK2\t100\nK3\t50");
          fill('[data-testid="excel-paste-preview-right"] textarea', "K1\t25\nK2\t100\nK4\t10");
        });
        await page.click('[data-testid="excel-paste-preview-left"] button');
        await page.click('[data-testid="excel-paste-preview-right"] button');
        await page.waitForSelector('[data-testid="excel-paste-detected-mode"]');
        const detectedMode = await page.$eval('[data-testid="excel-paste-detected-mode"]', (el) => el.getAttribute("data-mode"));
        if (detectedMode !== "key") throw new Error(`Expected paste key mode, got ${detectedMode}`);
        await page.click('[data-testid="excel-paste-tab-diff"]');
        const rateText = await page.$eval('[data-testid="excel-paste-change-rate"]', (el) => el.textContent?.trim() || "");
        if (rateText !== "0에서 증가") throw new Error(`Expected zero-base rate label, got: ${rateText}`);
        const pasteExport = await triggerAndCollectDownload(client, "compare-paste", ".xlsx", () => page.click('[data-testid="excel-paste-download"]'));
        const pasteBook = new ExcelJS.Workbook();
        await pasteBook.xlsx.load(pasteExport.bytes);
        const pasteSheetNames = pasteBook.worksheets.map((ws) => ws.name);
        if (JSON.stringify(pasteSheetNames) !== JSON.stringify(["양쪽_모두", "A에만_있음", "B에만_있음", "값_차이"])) {
          throw new Error(`Unexpected paste export sheet names: ${JSON.stringify(pasteSheetNames)}`);
        }

        await page.click('[data-testid="excel-compare-input-source"] button[data-input-source="file"]');
        await page.waitForSelector('[data-testid="excel-compare-page"] input[type="file"]');
        const compareInput = await page.$('[data-testid="excel-compare-page"] input[type="file"]');
        await compareInput.uploadFile(compareLeftPath, compareRightChartPath);
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="excel-sheet-fields"]').length === 2
          && !document.querySelector('[data-testid="excel-compare-actions"] [data-ui-component="primary-button"]')?.disabled);
        await page.click('[data-testid="excel-compare-actions"] [data-ui-component="primary-button"]');
        await page.waitForSelector('[data-testid="excel-highlight-save"]');
        await page.click('[data-testid="excel-highlight-save"]');
        await page.waitForSelector('[data-testid="excel-highlight-loss-dialog"]');
        const lossDialogText = await page.$eval('[data-testid="excel-highlight-loss-dialog"]', (el) => el.textContent || "");
        const hasReportAlt = Boolean(await page.$('[data-testid="excel-highlight-loss-report"]'));
        if (!lossDialogText.includes("chart1.xml") || !hasReportAlt) {
          throw new Error(`OOXML loss confirmation dialog incomplete: ${JSON.stringify({ lossDialogText, hasReportAlt })}`);
        }
        const highlightedExport = await triggerAndCollectDownload(client, "compare-highlight", ".xlsx", () => page.click('[data-testid="excel-highlight-loss-confirm"]'));
        const highlightedBook = new ExcelJS.Workbook();
        await highlightedBook.xlsx.load(highlightedExport.bytes);
        const highlightedCell = highlightedBook.getWorksheet("Sheet1")?.getCell("B2");
        if (highlightedCell?.fill?.type !== "pattern" || highlightedCell.fill.fgColor?.argb !== "FFFEF08A" || !highlightedBook.getWorksheet("삭제된_행_목록")) {
          throw new Error("Highlighted workbook missing yellow fill or removed rows sheet.");
        }
        compareSummary = { pasteMode: detectedMode, rateText, pasteSheetNames, highlighted: true };
      } finally {
        await page.close();
      }
    }

    // 2. excel-merger: header match, source column default OFF -> ON, SUMIFS summary, static VBA
    let mergerSummary;
    {
      const { page, client } = await openPage("/ko/tools/excel-merger/");
      try {
        await page.waitForSelector('[data-testid="excel-merger-page"]');
        const mergerInput = await page.$('[data-testid="excel-merger-page"] input[type="file"]');
        await mergerInput.uploadFile(mergeAPath, mergeBPath);
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="excel-sheet-selection-mode"]').length === 1
          && !document.querySelector('[data-testid="excel-merge-summary"] [data-ui-component="primary-button"]')?.disabled);
        const verticalButton = await page.$('[data-testid="excel-merge-mode"] button:nth-child(2)');
        await verticalButton.click();
        await page.waitForSelector('[data-testid="excel-vertical-options"]');
        const defaultSourceState = await page.evaluate(() => ({
          fileChecked: Boolean(document.querySelector('[data-testid="excel-source-file-toggle"]')?.checked),
          sheetChecked: Boolean(document.querySelector('[data-testid="excel-source-sheet-toggle"]')?.checked),
        }));
        if (defaultSourceState.fileChecked || defaultSourceState.sheetChecked) {
          throw new Error(`Source column toggles must default to OFF: ${JSON.stringify(defaultSourceState)}`);
        }
        await page.click('[data-testid="excel-vertical-strategy"] button:nth-child(2)');
        await page.waitForSelector('[data-testid="excel-header-diff-report"]');
        await page.waitForSelector('[data-testid="excel-merger-column-chips"]');
        await page.click('[data-testid="excel-source-file-toggle"]');
        await page.click('[data-testid="excel-summary-toggle"]');
        await page.waitForSelector('[data-testid="excel-summary-group-columns"]');
        await page.click('[data-testid="excel-summary-group-columns"] button[data-column-id="구분"]');
        await page.click('[data-testid="excel-summary-value-columns"] button[data-column-id="금액"]');
        await page.click('[data-testid="excel-merge-summary"] [data-ui-component="primary-button"]');
        await page.waitForSelector('[data-testid="excel-result-download"]');
        const excludedNotice = await page.$eval('[data-testid="excel-summary-excluded-notice"]', (el) => el.textContent || "");
        if (!excludedNotice.includes("1칸")) throw new Error(`Missing excluded text-number notice: ${excludedNotice}`);
        const mergedExport = await triggerAndCollectDownload(client, "merger-smart", ".xlsx", () => page.click('[data-testid="excel-result-download"]'));
        const mergedBook = new ExcelJS.Workbook();
        await mergedBook.xlsx.load(mergedExport.bytes);
        if (mergedBook.worksheets[0]?.name !== "요약") {
          throw new Error(`Expected first sheet to be 요약, got ${mergedBook.worksheets[0]?.name}`);
        }
        const summarySumCell = mergedBook.worksheets[0].getCell("B2").value;
        if (!summarySumCell || typeof summarySumCell !== "object" || !("formula" in summarySumCell)
          || !String(summarySumCell.formula).startsWith("SUMIFS(") || summarySumCell.result !== 130) {
          throw new Error(`Unexpected SUMIFS summary cell: ${JSON.stringify(summarySumCell)}`);
        }
        const dataFirstHeader = mergedBook.worksheets[1].getCell("A1").text;
        if (dataFirstHeader !== "출처_파일명") throw new Error(`Expected 출처_파일명 column, got ${dataFirstHeader}`);
        const vbaText = await page.$eval('[data-testid="excel-vba-snippet-code"]', (el) => el.textContent || "");
        if (!vbaText.includes("Const HEADER_ROWS As Long = 1") || !vbaText.includes("Const ADD_SOURCE_COLUMN As Boolean = False") || !vbaText.includes("extraColumns = IIf(ADD_SOURCE_COLUMN, 2, 0)")) {
          throw new Error("Static VBA snippet missing required constants or two-column offset.");
        }
        mergerSummary = { defaultSourceState, summarySheet: mergedBook.worksheets[0]?.name, sumResult: summarySumCell.result, excludedNotice };
      } finally {
        await page.close();
      }
    }

    // 3. table-extractor: lazy PDF findTables -> SheetPreviewGrid + merge notice + empty PDF OCR fallback
    let tableExtractorSummary;
    {
      let pdfTableCheck;
      const { page } = await openPage("/ko/tools/table-extractor/");
      try {
        await page.waitForSelector('input[type="file"]');
        const tableInput = await page.$('input[type="file"]');
        await tableInput.uploadFile(tablePdfPath);
        await page.waitForFunction(() => document.body.textContent?.includes("digital-table.pdf")
          && !document.querySelector('[data-ui-component="primary-button"]')?.disabled);
        await page.$eval('[data-ui-component="primary-button"]', (button) => button.click());
        await page.waitForSelector('[data-testid="table-grid-0"] [role="grid"]', { timeout: 120_000 });
        pdfTableCheck = await page.evaluate(() => ({
          hasGrid: Boolean(document.querySelector('[data-testid="table-grid-0"] [role="grid"]')),
          mergeNotice: document.querySelector('[data-testid="pdf-table-merge-notice"]')?.textContent || "",
          mergeFieldsetDisabled: Boolean(document.querySelector('fieldset[disabled]')),
        }));
        if (!pdfTableCheck.hasGrid || !pdfTableCheck.mergeNotice.includes("병합") || !pdfTableCheck.mergeFieldsetDisabled) {
          throw new Error(`PDF table extraction UI check failed: ${JSON.stringify(pdfTableCheck)}`);
        }
      } finally {
        await page.close();
      }
      const { page: emptyPage } = await openPage("/ko/tools/table-extractor/");
      try {
        await emptyPage.waitForSelector('input[type="file"]');
        const emptyInput = await emptyPage.$('input[type="file"]');
        await emptyInput.uploadFile(emptyPdfPath);
        await emptyPage.waitForFunction(() => document.body.textContent?.includes("empty-page.pdf")
          && !document.querySelector('[data-ui-component="primary-button"]')?.disabled);
        await emptyPage.$eval('[data-ui-component="primary-button"]', (button) => button.click());
        await emptyPage.waitForSelector('[data-testid="pdf-ocr-handoff-card"]', { timeout: 120_000 });
        tableExtractorSummary = { pdfTableCheck, ocrFallbackCard: true };
      } finally {
        await emptyPage.close();
      }
    }

    // 4. excel-cleaner: formal-hanja amount style & 31 rules unchanged
    let excelCleanerSummary;
    {
      const { page, client } = await openPage("/ko/tools/excel-cleaner/");
      try {
        await page.waitForSelector('[data-testid="excel-cleaner-add-rule"]');
        const cleanerRuleCount = await page.$$eval('[data-testid="excel-cleaner-add-rule"] option', (opts) => opts.length);
        if (cleanerRuleCount !== 31) throw new Error(`Expected 31 cleaner rules, got ${cleanerRuleCount}`);
        const cleanerInput = await page.$('[data-tool-page="excel-cleaner"] input[type="file"]');
        await cleanerInput.uploadFile(cleanerAmountPath);
        await page.waitForFunction(() => !document.querySelector('[data-testid="excel-cleaner-actions"] [data-ui-component="primary-button"]')?.disabled);
        await page.select('[data-testid="excel-cleaner-add-rule"] select', "add-korean-amount-column");
        await page.click('[data-testid="excel-cleaner-add-rule"] button');
        await page.waitForSelector('[data-testid="excel-cleaner-rule"] select');
        await page.select('[data-testid="excel-cleaner-rule"] select', "formal-hanja");
        await page.click('[data-testid="excel-cleaner-actions"] [data-ui-component="primary-button"]');
        await page.waitForSelector('[data-testid="excel-cleaner-download"][download$=".xlsx"]');
        const cleanerExport = await triggerAndCollectDownload(client, "cleaner-hanja", ".xlsx", () => page.click('[data-testid="excel-cleaner-download"][download$=".xlsx"]'));
        const cleanerBook = new ExcelJS.Workbook();
        await cleanerBook.xlsx.load(cleanerExport.bytes);
        const amountSheet = cleanerBook.getWorksheet("Amounts");
        const hanjaRow2 = amountSheet?.getCell("B2").text;
        const hanjaRow3 = amountSheet?.getCell("B3").text;
        if (hanjaRow2 !== "金 壹佰貳拾伍萬圓整" || hanjaRow3 !== "金 零圓整") {
          throw new Error(`Unexpected formal-hanja output: ${JSON.stringify({ hanjaRow2, hanjaRow3 })}`);
        }
        excelCleanerSummary = { cleanerRuleCount, hanjaRow2, hanjaRow3 };
      } finally {
        await page.close();
      }
    }

    if (unexpectedExternalRequests.length || postLoadExternalRequests.length || pageErrors.length || failedRequests.length) {
      throw new Error(`Browser smoke integrity failed: ${JSON.stringify({ unexpectedExternalRequests, postLoadExternalRequests, pageErrors, failedRequests })}`);
    }

    console.log(JSON.stringify({
      ok: true,
      compare: compareSummary,
      merger: mergerSummary,
      tableExtractor: tableExtractorSummary,
      excelCleaner: excelCleanerSummary,
      blockedStaticProviderRequests: blockedStaticProviderRequests.length,
      unexpectedExternalRequests: 0,
      postLoadExternalRequests: 0,
      pageErrors: 0,
      failedRequests: 0,
    }, null, 2));
  } finally {
    await browser.close();
  }
} finally {
  await fs.rm(temporaryDirectory, { recursive: true, force: true });
}
