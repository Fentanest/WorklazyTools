import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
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

async function readSheetXmlByName(buffer, sheetName) {
  const zip = await JSZip.loadAsync(buffer);
  const wbXml = await zip.file("xl/workbook.xml").async("string");
  const relsXml = await zip.file("xl/_rels/workbook.xml.rels").async("string");
  const sheetMatch = [...wbXml.matchAll(/<sheet\s+[^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)]
    .find((m) => m[1] === sheetName);
  if (!sheetMatch) throw new Error(`Sheet ${sheetName} not found in workbook.xml`);
  const relMatch = [...relsXml.matchAll(/<Relationship\s+[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)]
    .find((m) => m[1] === sheetMatch[2]);
  if (!relMatch) throw new Error(`Relationship ${sheetMatch[2]} not found`);
  const target = relMatch[2].replace(/^\/+/, "");
  return zip.file(target.startsWith("xl/") ? target : `xl/${target}`).async("string");
}

async function readSheetValuesByName(buffer, sheetName) {
  const xml = await readSheetXmlByName(buffer, sheetName);
  const values = new Map();
  for (const m of xml.matchAll(/<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const body = m[3] ?? "";
    const vMatch = body.match(/<v>([\s\S]*?)<\/v>/);
    const tMatch = m[2].match(/t="([^"]+)"/);
    if (vMatch) {
      values.set(m[1], tMatch?.[1] === "e" ? { error: vMatch[1] } : (tMatch?.[1] === "s" ? vMatch[1] : Number(vMatch[1])));
    }
  }
  return values;
}

async function readSheetFormulaOpenTagsByName(buffer, sheetName) {
  const xml = await readSheetXmlByName(buffer, sheetName);
  const tags = new Map();
  for (const m of xml.matchAll(/<c r="([A-Z]+\d+)"[^>]*?(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const body = m[2] ?? "";
    const fMatch = body.match(/(<f(?:\s[^>]*)?>)[\s\S]*?<\/f>/);
    if (fMatch) tags.set(m[1], fMatch[1]);
  }
  return tags;
}

async function recalcWorkbookWithSoffice(bytes) {
  const recalcDir = path.join(temporaryDirectory, `soffice-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  await fs.mkdir(recalcDir, { recursive: true });
  const zip = await JSZip.loadAsync(bytes);
  for (const name of Object.keys(zip.files)) {
    if (name.startsWith("xl/worksheets/sheet") && name.endsWith(".xml")) {
      const xml = await zip.file(name).async("string");
      zip.file(name, xml.replace(/(<f[^>]*>[\s\S]*?<\/f>)<v>[\s\S]*?<\/v>/g, "$1"));
    }
  }
  const inPath = path.join(recalcDir, "in.xlsx");
  await fs.writeFile(inPath, await zip.generateAsync({ type: "nodebuffer" }));
  execFileSync("/usr/bin/soffice", [
    "--headless",
    `-env:UserInstallation=file://${path.join(recalcDir, "lo")}`,
    "--convert-to", "xlsx",
    "--outdir", path.join(recalcDir, "out"),
    inPath,
  ], { stdio: "pipe" });
  return fs.readFile(path.join(recalcDir, "out", "in.xlsx"));
}

async function writeWorkbookBuffer(sheetName, rows, transform) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(sheetName);
  rows.forEach((row) => sheet.addRow(row));
  if (transform) transform(workbook, sheet);
  const raw = await workbook.xlsx.writeBuffer();
  return Buffer.from(raw);
}

async function writeWorkbookWithChart(filePath, sheetName, rows) {
  const baseBuffer = await writeWorkbookBuffer(sheetName, rows, (_workbook, sheet) => {
    const thin = { style: "thin" };
    for (let r = 1; r <= rows.length; r += 1) {
      for (let c = 1; c <= rows[0].length; c += 1) {
        sheet.getCell(r, c).border = { top: thin, bottom: thin, left: thin, right: thin };
      }
    }
  });
  const zip = await JSZip.loadAsync(baseBuffer);
  zip.file("xl/charts/chart1.xml", "<c:chartSpace xmlns:c=\"http://schemas.openxmlformats.org/drawingml/2006/chart\"/>");
  const patched = await zip.generateAsync({ type: "nodebuffer" });
  await fs.writeFile(filePath, patched);
}

// 1x1 solid gray PNG for full-page cover image test
const SOLID_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

async function writeDigitalTablePdf(filePath, options = {}) {
  const pdfDoc = await PDFDocument.create();
  if (options.withCoverImagePage) {
    const coverPage = pdfDoc.addPage([595, 842]);
    const pngImage = await pdfDoc.embedPng(Buffer.from(SOLID_PNG_BASE64, "base64"));
    coverPage.drawImage(pngImage, { x: 0, y: 0, width: 595, height: 842 });
  }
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
  const mergeFormulaAPath = path.join(temporaryDirectory, "merge-formula-a.xlsx");
  const mergeFormulaBPath = path.join(temporaryDirectory, "merge-formula-b.xlsx");
  const tablePdfPath = path.join(temporaryDirectory, "digital-table.pdf");
  const coverTablePdfPath = path.join(temporaryDirectory, "cover-and-table.pdf");
  const emptyPdfPath = path.join(temporaryDirectory, "empty-page.pdf");
  const cleanerAmountPath = path.join(temporaryDirectory, "cleaner-amount.xlsx");

  const applyThinBorders = (_workbook, sheet) => {
    const thin = { style: "thin" };
    for (let r = 1; r <= sheet.rowCount; r += 1) {
      for (let c = 1; c <= sheet.columnCount; c += 1) {
        sheet.getCell(r, c).border = { top: thin, bottom: thin, left: thin, right: thin };
      }
    }
  };
  await fs.writeFile(compareLeftPath, await writeWorkbookBuffer("Sheet1", [
    ["ID", "Item", "Qty", "Amount"],
    ["A1", "Apple", 1, 100],
    ["A2", "Pear", 2, 200],
    ["A3", "Grape", 3, 300],
    ["A4", "Peach", 4, 400],
  ], applyThinBorders));
  await writeWorkbookWithChart(compareRightChartPath, "Sheet1", [
    ["ID", "Item", "Qty", "Amount"],
    ["A1", "Apple", 1, 150],
    ["A2", "Pear", 2, 200],
    ["A4", "Peach", 4, 400],
  ]);
  await fs.writeFile(mergeAPath, await writeWorkbookBuffer("SalesA", [
    ["구분", "단가", "수량", "금액"],
    ["영업", 50, 2, { formula: "B2*C2", result: 100 }],
    [null, 25, 2, { formula: "B3*C3", result: 50 }],
    ["영업", 100, 2, "200"],
    ["기타", 100, 1, 100],
    ["기타", null, null, null],
  ], (_workbook, sheet) => {
    sheet.mergeCells("A2:A3");
    sheet.mergeCells("D5:D6");
  }));
  await fs.writeFile(mergeBPath, await writeWorkbookBuffer("SalesB", [
    ["금액", "구분", "비고"],
    [30, "영업", "추가"],
  ]));
  await fs.writeFile(mergeFormulaAPath, await writeWorkbookBuffer("PartA", [
    ["코드", "사번", "금액", "사번누계"],
    [{ formula: 'IF(1=1,"","x")' }, 1001, 40, { formula: "SUM(B:B)", result: 7028 }],
    [null, 1002, 60, null],
    ["오류혼합", 1003, 100, null],
    ["오류혼합", 1004, { formula: "1/0", result: { error: "#DIV/0!" } }, null],
    ["오류단독", 1005, { formula: "1/0", result: { error: "#DIV/0!" } }, null],
    ["텍스트전용", 1006, "미정", null],
    [{ formula: "NA()", result: { error: "#N/A" } }, 1007, 999, null],
  ]));
  await fs.writeFile(mergeFormulaBPath, await writeWorkbookBuffer("PartB", [
    ["금액", "코드", "사번"],
    [100, "001", 2001],
    [200, "001", 2002],
    [50, "1", 2003],
    [{ formula: "1/0", result: { error: "#DIV/0!" } }, "1", 2004],
    ["비대상", 1, 2005],
  ]));
  await writeDigitalTablePdf(tablePdfPath);
  await writeDigitalTablePdf(coverTablePdfPath, { withCoverImagePage: true });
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
        const highlightedSheet = highlightedBook.getWorksheet("Sheet1");
        const highlightedCell = highlightedSheet?.getCell("D2");
        if (highlightedCell?.fill?.type !== "pattern" || highlightedCell.fill.fgColor?.argb !== "FFFEF08A" || !highlightedBook.getWorksheet("삭제된_행_목록")) {
          throw new Error("Highlighted workbook missing yellow fill or removed rows sheet.");
        }
        for (let r = 1; r <= 4; r += 1) {
          for (let c = 1; c <= 4; c += 1) {
            if (r === 2 && c === 4) continue;
            const unchangedCell = highlightedSheet?.getCell(r, c);
            if (unchangedCell?.fill?.fgColor?.argb === "FFFEF08A") {
              throw new Error(`Unchanged bordered cell ${unchangedCell.address} was incorrectly highlighted yellow.`);
            }
          }
        }
        compareSummary = { pasteMode: detectedMode, rateText, pasteSheetNames, highlighted: true, unchangedUncolored: true };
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
        const ensureExactChipSelection = async (pickerTestId, targetColumnId) => {
          const buttons = await page.$$(`[data-testid="${pickerTestId}"] button[data-column-id]`);
          for (const button of buttons) {
            const info = await button.evaluate((el) => ({
              id: el.getAttribute("data-column-id"),
              pressed: el.getAttribute("aria-pressed") === "true",
            }));
            if ((info.id === targetColumnId) !== info.pressed) {
              await button.click();
            }
          }
        };
        await ensureExactChipSelection("excel-summary-group-columns", "구분");
        await ensureExactChipSelection("excel-summary-value-columns", "금액");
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
        const dataSheet = mergedBook.worksheets[1];
        const dataFirstHeader = dataSheet.getCell("A1").text;
        if (dataFirstHeader !== "출처_파일명") throw new Error(`Expected 출처_파일명 column, got ${dataFirstHeader}`);
        const row2Formula = dataSheet.getCell("E2").value;
        const row3Formula = dataSheet.getCell("E3").value;
        if (!row2Formula || typeof row2Formula !== "object" || row2Formula.formula !== "C2*D2"
          || !row3Formula || typeof row3Formula !== "object" || row3Formula.formula !== "C3*D3") {
          throw new Error(`B2 formula column offset failed: ${JSON.stringify({ row2Formula, row3Formula })}`);
        }
        if (!(dataSheet.model.merges ?? []).includes("E5:E6") || dataSheet.getCell("E6").type !== ExcelJS.ValueType.Merge) {
          throw new Error(`B4 merged amount transfer failed: merges=${JSON.stringify(dataSheet.model.merges)}`);
        }
        const summarySheet = mergedBook.worksheets[0];
        const summarySumCell = summarySheet.getCell("B2").value;
        if (!summarySumCell || typeof summarySumCell !== "object" || !("formula" in summarySumCell)
          || !String(summarySumCell.formula).startsWith("SUMIFS(") || summarySumCell.result !== 130) {
          throw new Error(`Unexpected SUMIFS summary cell: ${JSON.stringify(summarySumCell)}`);
        }
        const blankSumCell = summarySheet.getCell("B3").value;
        const otherSumCell = summarySheet.getCell("B4").value;
        if (blankSumCell?.result !== 50 || otherSumCell?.result !== 100) {
          throw new Error(`Unexpected B3/B4 summary totals: ${JSON.stringify({ blankSumCell, otherSumCell })}`);
        }
        let sofficeRecalcVerified = false;
        if (existsSync("/usr/bin/soffice")) {
          const recalcBytes = await recalcWorkbookWithSoffice(mergedExport.bytes);
          const recalcData = await readSheetValuesByName(recalcBytes, dataSheet.name);
          const recalcSummary = await readSheetValuesByName(recalcBytes, "요약");
          if (recalcData.get("E2") !== 100 || recalcData.get("E3") !== 50) {
            throw new Error(`B2 soffice recalc mismatch: ${JSON.stringify({ E2: recalcData.get("E2"), E3: recalcData.get("E3") })}`);
          }
          if (recalcSummary.get("B2") !== 130 || recalcSummary.get("B3") !== 50 || recalcSummary.get("B4") !== 100) {
            throw new Error(`B3/B4 soffice recalc mismatch: ${JSON.stringify({ B2: recalcSummary.get("B2"), B3: recalcSummary.get("B3"), B4: recalcSummary.get("B4") })}`);
          }
          sofficeRecalcVerified = true;
        }
        const vbaText = await page.$eval('[data-testid="excel-vba-snippet-code"]', (el) => el.textContent || "");
        if (!vbaText.includes("Const HEADER_ROWS As Long = 1") || !vbaText.includes("Const ADD_SOURCE_COLUMN As Boolean = False") || !vbaText.includes("extraColumns = IIf(ADD_SOURCE_COLUMN, 2, 0)")) {
          throw new Error("Static VBA snippet missing required constants or two-column offset.");
        }
        mergerSummary = {
          defaultSourceState,
          summarySheet: mergedBook.worksheets[0]?.name,
          sumResult: summarySumCell.result,
          blankResult: blankSumCell.result,
          mergedAmountResult: otherSumCell.result,
          sofficeRecalcVerified,
          excludedNotice,
        };
      } finally {
        await page.close();
      }
    }

    // 2b. excel-merger: empty-result formula, #N/A group exclusion, #DIV/0! preservation, whole-column warning, default summary value column
    {
      const { page, client } = await openPage("/ko/tools/excel-merger/");
      try {
        await page.waitForSelector('[data-testid="excel-merger-page"]');
        const mergerInput = await page.$('[data-testid="excel-merger-page"] input[type="file"]');
        await mergerInput.uploadFile(mergeFormulaAPath, mergeFormulaBPath);
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="excel-sheet-selection-mode"]').length === 1
          && !document.querySelector('[data-testid="excel-merge-summary"] [data-ui-component="primary-button"]')?.disabled);
        await (await page.$('[data-testid="excel-merge-mode"] button:nth-child(2)')).click();
        await page.waitForSelector('[data-testid="excel-vertical-options"]');
        await page.click('[data-testid="excel-vertical-strategy"] button:nth-child(2)');
        await page.waitForSelector('[data-testid="excel-merger-column-chips"]');
        await page.click('[data-testid="excel-summary-toggle"]');
        await page.waitForSelector('[data-testid="excel-summary-value-columns"]');
        const autoSelectedSummary = await page.evaluate(() => ({
          groups: [...document.querySelectorAll('[data-testid="excel-summary-group-columns"] button[data-column-id][aria-pressed="true"]')]
            .map((el) => el.getAttribute("data-column-id")),
          values: [...document.querySelectorAll('[data-testid="excel-summary-value-columns"] button[data-column-id][aria-pressed="true"]')]
            .map((el) => el.getAttribute("data-column-id")),
        }));
        if (JSON.stringify(autoSelectedSummary.groups) !== JSON.stringify(["코드"])
          || JSON.stringify(autoSelectedSummary.values) !== JSON.stringify(["금액"])) {
          throw new Error(`Expected auto-selected summary columns 코드/금액 (skipping 사번), got ${JSON.stringify(autoSelectedSummary)}`);
        }
        await page.evaluate(() => {
          const checkboxes = [...document.querySelectorAll('[data-testid="excel-summary-options"] input[type="checkbox"]')];
          const avgCheckbox = checkboxes[2];
          if (avgCheckbox && !avgCheckbox.checked) avgCheckbox.click();
        });
        await page.click('[data-testid="excel-source-file-toggle"]');
        await page.click('[data-testid="excel-merge-summary"] [data-ui-component="primary-button"]');
        await page.waitForSelector('[data-testid="excel-result-download"]');
        const warningsText = await page.$eval('[data-testid="excel-result-warnings"]', (el) => el.textContent || "");
        if (!warningsText.includes("기준 열에 수식 오류(#N/A 등)가 있는 1행은 요약 집계에서 제외되었습니다")) {
          throw new Error(`Missing group-column error exclusion warning: ${warningsText}`);
        }
        if (!warningsText.includes("전체 열 참조(예: B:B)가 포함된 수식 1칸은 병합된 전체 데이터를 기준으로 재계산됩니다")) {
          throw new Error(`Missing whole-column formula warning: ${warningsText}`);
        }
        const formulaExport = await triggerAndCollectDownload(client, "merger-formula-error", ".xlsx", () => page.click('[data-testid="excel-result-download"]'));
        const formulaBook = new ExcelJS.Workbook();
        await formulaBook.xlsx.load(formulaExport.bytes);
        const formulaSummary = formulaBook.getWorksheet("요약");
        const formulaData = formulaBook.getWorksheet("병합 결과");
        if (!formulaSummary || !formulaData) throw new Error("Missing 요약 or 병합 결과 worksheet in formula export.");
        const wholeColCell = formulaData.getCell("E2").value;
        if (!wholeColCell || typeof wholeColCell !== "object" || wholeColCell.formula !== "SUM(C:C)") {
          throw new Error(`Expected translated whole-column formula SUM(C:C), got ${JSON.stringify(wholeColCell)}`);
        }
        const groupLabels = [2, 3, 4, 5, 6, 7, 8].map((r) => formulaSummary.getCell(r, 1).value);
        if (JSON.stringify(groupLabels) !== JSON.stringify(["(빈칸)", "오류혼합", "오류단독", "텍스트전용", "001", "1", 1])
          || formulaSummary.getCell(9, 1).value !== null) {
          throw new Error(`Unexpected summary group labels: ${JSON.stringify(groupLabels)}`);
        }
        if (formulaSummary.getCell(10, 1).text !== "기준 열에 수식 오류(#N/A 등)가 있는 1행은 요약 집계에서 제외되었습니다") {
          throw new Error(`Missing summary sheet bottom notice: ${formulaSummary.getCell(10, 1).text}`);
        }
        const storedSummary = await readSheetValuesByName(formulaExport.bytes, "요약");
        const expectedCells = {
          B2: 100, C2: 50, D2: 2,
          B3: { error: "#DIV/0!" }, C3: { error: "#DIV/0!" }, D3: 2,
          B4: { error: "#DIV/0!" }, C4: { error: "#DIV/0!" }, D4: 1,
          B5: 0, C5: 0, D5: 1,
          B6: 300, C6: 150, D6: 2,
          B7: { error: "#DIV/0!" }, C7: { error: "#DIV/0!" }, D7: 2,
          B8: 0, C8: 0, D8: 1,
        };
        for (const [addr, expected] of Object.entries(expectedCells)) {
          if (JSON.stringify(storedSummary.get(addr)) !== JSON.stringify(expected)) {
            throw new Error(`Stored summary cell ${addr} mismatch: expected ${JSON.stringify(expected)}, got ${JSON.stringify(storedSummary.get(addr))}`);
          }
        }
        const summaryFormulaTags = await readSheetFormulaOpenTagsByName(formulaExport.bytes, "요약");
        for (const row of [2, 3, 4, 5]) {
          for (const col of ["B", "C", "D"]) {
            const addr = `${col}${row}`;
            const tag = summaryFormulaTags.get(addr);
            if (tag !== "<f>") {
              throw new Error(`Expected standard <f> at ${addr}, got ${JSON.stringify(tag)}`);
            }
          }
        }
        for (const row of [6, 7, 8]) {
          for (const col of ["B", "C", "D"]) {
            const addr = `${col}${row}`;
            const tag = summaryFormulaTags.get(addr);
            const expectedTag = `<f t="array" ref="${addr}">`;
            if (tag !== expectedTag) {
              throw new Error(`Expected ${expectedTag} at ${addr}, got ${JSON.stringify(tag)}`);
            }
          }
        }
        let formulaRecalcVerified = false;
        if (existsSync("/usr/bin/soffice")) {
          const recalcBytes = await recalcWorkbookWithSoffice(formulaExport.bytes);
          const recalcSummary = await readSheetValuesByName(recalcBytes, "요약");
          const recalcData = await readSheetValuesByName(recalcBytes, "병합 결과");
          for (const addr of Object.keys(expectedCells)) {
            if (JSON.stringify(recalcSummary.get(addr)) !== JSON.stringify(storedSummary.get(addr))) {
              throw new Error(`soffice recalc mismatch at ${addr}: stored=${JSON.stringify(storedSummary.get(addr))} recalc=${JSON.stringify(recalcSummary.get(addr))}`);
            }
          }
          if (recalcData.get("E2") !== 17043) {
            throw new Error(`Expected whole-column SUM(C:C) recalc 17043, got ${JSON.stringify(recalcData.get("E2"))}`);
          }
          formulaRecalcVerified = true;
        }
        mergerSummary.formulaErrorAlignment = {
          autoSelectedSummary,
          wholeColFormula: wholeColCell.formula,
          checkedSummaryCells: Object.keys(expectedCells).length,
          formulaRecalcVerified,
        };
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
      const { page: coverPage } = await openPage("/ko/tools/table-extractor/");
      let coverPdfCheck;
      try {
        await coverPage.waitForSelector('input[type="file"]');
        const coverInput = await coverPage.$('input[type="file"]');
        await coverInput.uploadFile(coverTablePdfPath);
        await coverPage.waitForFunction(() => document.body.textContent?.includes("cover-and-table.pdf")
          && !document.querySelector('[data-ui-component="primary-button"]')?.disabled);
        await coverPage.$eval('[data-ui-component="primary-button"]', (button) => button.click());
        await coverPage.waitForSelector('[data-testid="table-grid-0"] [role="grid"]', { timeout: 120_000 });
        coverPdfCheck = await coverPage.evaluate(() => ({
          hasGrid: Boolean(document.querySelector('[data-testid="table-grid-0"] [role="grid"]')),
          imagePagesNotice: document.querySelector('[data-testid="pdf-image-pages-notice"]')?.textContent || "",
          ocrFallbackShown: Boolean(document.querySelector('[data-testid="pdf-ocr-handoff-card"]')),
        }));
        if (!coverPdfCheck.hasGrid || !coverPdfCheck.imagePagesNotice.includes("1개 쪽") || coverPdfCheck.ocrFallbackShown) {
          throw new Error(`Cover-image + digital-table PDF extraction check failed: ${JSON.stringify(coverPdfCheck)}`);
        }
      } finally {
        await coverPage.close();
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
        tableExtractorSummary = { pdfTableCheck, coverPdfCheck, ocrFallbackCard: true };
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
