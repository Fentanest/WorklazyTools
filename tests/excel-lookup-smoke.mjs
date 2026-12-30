import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import AxeBuilder from "@axe-core/playwright";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { chromium } from "playwright";
import puppeteer from "puppeteer-core";

import { startOwnedPreview, stopOwnedPreview } from "./helpers/owned-preview.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "worklazy-excel-lookup-smoke-"));
const downloadDirectory = path.join(temporaryDirectory, "downloads");
const port = Number(process.env.EXCEL_LOOKUP_SMOKE_PORT || 4186);
const mode = process.env.EXCEL_LOOKUP_SMOKE_MODE || "preview";
const baseUrl = process.env.TEST_BASE_URL || `http://127.0.0.1:${port}`;

let ownedServer;
let browser;
try {
  await fs.mkdir(downloadDirectory, { recursive: true });
  if (!process.env.TEST_BASE_URL) {
    ownedServer = await startOwnedPreview({
      repositoryRoot,
      port,
      mode,
      readinessPath: "/ko/tools/excel-lookup/",
    });
  }

  browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1360, height: 940, deviceScaleFactor: 1 });
  page.setDefaultTimeout(60_000);
  const client = await page.createCDPSession();
  await client.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: downloadDirectory });

  const blockedExternal = [];
  const pageErrors = [];
  const failedSameOrigin = [];
  await client.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] });
  client.on("Fetch.requestPaused", (event) => {
    const url = new URL(event.request.url);
    if (["http:", "https:"].includes(url.protocol) && url.origin !== new URL(baseUrl).origin) {
      blockedExternal.push(event.request.url);
      void client.send("Fetch.failRequest", { requestId: event.requestId, errorReason: "BlockedByClient" }).catch(() => {});
    } else {
      void client.send("Fetch.continueRequest", { requestId: event.requestId }).catch(() => {});
    }
  });
  page.on("dialog", (dialog) => { void dialog.accept(); });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("requestfailed", (request) => {
    if (new URL(request.url()).origin === new URL(baseUrl).origin) {
      failedSameOrigin.push(`${request.url()} ${request.failure()?.errorText || "unknown"}`);
    }
  });

  const results = {};

  async function openLookup(p, language = "ko") {
    await p.goto(`${baseUrl}/${language}/tools/excel-lookup/`, { waitUntil: "domcontentloaded" });
    await p.waitForSelector('[data-tool-page="excel-lookup"]');
    await p.waitForSelector('[data-testid="excel-lookup-reference-panel"]');
  }

  async function setTextarea(p, selector, value) {
    await p.$eval(selector, (element, next) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
      setter.call(element, next);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    }, value);
  }

  async function clickButtonByText(p, scopeSelector, text) {
    const clicked = await p.evaluate((scope, label) => {
      const root = document.querySelector(scope);
      if (!root) return false;
      const button = [...root.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);
      if (!button) return false;
      button.click();
      return true;
    }, scopeSelector, text);
    assert.equal(clicked, true, `Button "${text}" not found in ${scopeSelector}`);
  }

  async function pasteText(p, side, text) {
    const panel = `[data-testid="excel-lookup-${side}-panel"]`;
    await p.waitForSelector(`${panel} textarea`);
    await setTextarea(p, `${panel} textarea`, text);
    await clickButtonByText(p, panel, "적용");
    await p.waitForSelector(`${panel} [data-testid="excel-lookup-${side}-key-btn-0"]`);
  }

  async function pasteHtml(p, side, html) {
    const panel = `[data-testid="excel-lookup-${side}-panel"]`;
    await p.waitForSelector(`${panel} textarea`);
    await p.$eval(`${panel} textarea`, (element, markup) => {
      const transfer = new DataTransfer();
      transfer.setData("text/html", markup);
      transfer.setData("text/plain", markup.replace(/<[^>]+>/g, "\t"));
      element.focus();
      element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }));
    }, html);
    await p.waitForSelector(`${panel} [data-testid="excel-lookup-${side}-key-btn-0"]`);
  }

  async function uploadFile(p, side, filePath) {
    const input = await p.waitForSelector(`[data-testid="excel-lookup-${side}-panel"] input[type="file"]`);
    await input.uploadFile(filePath);
    await p.waitForSelector(`[data-testid="excel-lookup-${side}-key-btn-0"]`);
  }

  async function selectColumns(p, referenceColumns, targetColumns, returnColumns) {
    for (const index of referenceColumns) await p.click(`[data-testid="excel-lookup-reference-key-btn-${index}"]`);
    for (const index of targetColumns) await p.click(`[data-testid="excel-lookup-target-key-btn-${index}"]`);
    for (const index of returnColumns) await p.click(`[data-testid="excel-lookup-return-btn-${index}"]`);
  }

  async function waitForResult(p, rows) {
    await p.waitForSelector('[data-testid="excel-lookup-result-panel"] [role="grid"]');
    if (rows !== undefined) {
      await p.waitForFunction((expected) => {
        const grid = document.querySelector('[data-testid="excel-lookup-result-panel"] [role="grid"]');
        return grid && Number(grid.getAttribute("aria-rowcount")) === expected + 1;
      }, { timeout: 30_000 }, rows);
    }
  }

  async function resultCell(p, rowIndex, columnIndex) {
    return p.evaluate((row, column) => {
      const grid = document.querySelector('[data-testid="excel-lookup-result-panel"] [role="grid"]');
      if (!grid) return null;
      const cell = [...grid.querySelectorAll('[role="gridcell"]')].find(
        (element) => element.getAttribute("aria-rowindex") === String(row + 2)
          && element.getAttribute("aria-colindex") === String(column + 2),
      );
      if (!cell) return null;
      return {
        text: cell.querySelector("span:not([aria-hidden])")?.textContent ?? "",
        label: cell.getAttribute("aria-label") ?? "",
        background: getComputedStyle(cell).backgroundColor,
        tabIndex: cell.tabIndex,
      };
    }, rowIndex, columnIndex);
  }

  async function waitForDownload(directory, fileName, timeoutMs = 60_000) {
    const target = path.join(directory, fileName);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const entries = await fs.readdir(directory).catch(() => []);
      if (entries.includes(fileName) && !entries.some((entry) => entry.endsWith(".crdownload"))) return target;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`Download did not finish: ${fileName}`);
  }

  await openLookup(page);
  const referenceHtml = "<table><tr><th>Key</th><th>Region</th><th>Value</th></tr>"
    + "<tr><td>A</td><td>E</td><td>10</td></tr>"
    + "<tr><td>B</td><td>W</td><td>20</td></tr></table>";
  await pasteHtml(page, "reference", referenceHtml);
  const targetCsv = path.join(temporaryDirectory, "target.csv");
  await fs.writeFile(targetCsv, "Key,Region,Note\nA,E,first\nB,W,second\nC,W,missing", "utf8");
  await uploadFile(page, "target", targetCsv);

  await page.click('[data-testid="excel-lookup-reference-key-btn-0"]');
  await page.click('[data-testid="excel-lookup-target-key-btn-0"]');
  await page.click('[data-testid="excel-lookup-return-btn-2"]');
  await waitForResult(page, 3);
  assert.equal((await resultCell(page, 0, 3))?.text, "10");
  assert.equal((await resultCell(page, 1, 3))?.text, "20");
  assert.equal((await resultCell(page, 2, 3))?.text, "");
  assert.match((await resultCell(page, 0, 3))?.background ?? "", /rgb\(220, 252, 231\)/);

  await page.click('[data-testid="excel-lookup-reference-key-btn-1"]');
  await page.click('[data-testid="excel-lookup-target-key-btn-1"]');
  await waitForResult(page, 3);
  assert.equal((await resultCell(page, 0, 3))?.text, "10");
  assert.equal((await resultCell(page, 1, 3))?.text, "20");
  const compositeBadges = await page.$$eval(
    '[data-testid="excel-lookup-reference-panel"] [data-column-badge]',
    (badges) => badges.map((badge) => badge.textContent?.trim()),
  );
  assert.ok(compositeBadges.includes("1") && compositeBadges.includes("2"), `Composite key badges missing: ${JSON.stringify(compositeBadges)}`);
  results.scenario1 = { htmlPaste: true, compositeKey: true, threeClickPreview: true };

  const gridA11y = await page.evaluate(() => {
    const grid = document.querySelector('[data-testid="excel-lookup-result-panel"] [role="grid"]');
    return { rowcount: grid?.getAttribute("aria-rowcount"), colcount: grid?.getAttribute("aria-colcount") };
  });
  assert.equal(gridA11y.rowcount, "4");
  assert.equal(gridA11y.colcount, "5");
  await page.evaluate(() => {
    const grid = document.querySelector('[data-testid="excel-lookup-result-panel"] [role="grid"]');
    grid?.querySelector('[role="gridcell"][tabindex="0"]')?.focus();
  });
  const statusBefore = await page.$eval('[data-testid="excel-lookup-result-panel"] [aria-live="polite"]', (el) => el.textContent ?? "");
  await page.keyboard.press("ArrowRight");
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-colindex") === "3");
  await page.keyboard.press("ArrowDown");
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-rowindex") === "3" && document.activeElement?.getAttribute("aria-colindex") === "3");
  await page.keyboard.press("Home");
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-colindex") === "2");
  await page.keyboard.press("End");
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-colindex") === "5");
  const activeState = await page.evaluate(() => ({
    role: document.activeElement?.getAttribute("role"),
    row: document.activeElement?.getAttribute("aria-rowindex"),
    col: document.activeElement?.getAttribute("aria-colindex"),
    label: document.activeElement?.getAttribute("aria-label"),
    status: document.querySelector('[data-testid="excel-lookup-result-panel"] [aria-live="polite"]')?.textContent ?? "",
  }));
  assert.equal(activeState.role, "gridcell");
  assert.equal(activeState.row, "3");
  assert.equal(activeState.col, "5");
  assert.notEqual(activeState.status, statusBefore);
  assert.match(activeState.status, /D3|D|E/);
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  const mobileOverflow = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    width: document.documentElement.scrollWidth,
    inner: window.innerWidth,
  }));
  assert.ok(mobileOverflow.overflow <= 0, `Mobile horizontal overflow: ${JSON.stringify(mobileOverflow)}`);
  await page.setViewport({ width: 1360, height: 940, deviceScaleFactor: 1 });
  results.scenario2 = { gridA11y, activeState, mobileOverflow };

  await openLookup(page);
  await pasteText(page, "reference", "Key\tValue\nDUP\t10\nDUP\t20\nOK\t30");
  await pasteText(page, "target", "Key\tNote\nDUP\tx\nOK\ty\nMISS\tz");
  await selectColumns(page, [0], [0], [1]);
  await waitForResult(page, 3);
  const duplicateCell = await resultCell(page, 0, 2);
  assert.equal(duplicateCell?.text, "");
  assert.match(duplicateCell?.background ?? "", /rgb\(254, 240, 138\)/);
  assert.match(duplicateCell?.label ?? "", /확인 필요|중복 키/);
  const unmatchedCell = await resultCell(page, 2, 2);
  assert.equal(unmatchedCell?.text, "");
  assert.match(unmatchedCell?.background ?? "", /rgb\(255, 228, 230\)/);
  assert.match(unmatchedCell?.label ?? "", /미일치|Unmatched/);
  await page.evaluate(() => {
    const label = [...document.querySelectorAll("label")].find((item) => item.textContent?.includes("중복 후보"));
    label?.querySelector('input[type="checkbox"]')?.click();
  });
  await page.waitForFunction(() => {
    const panel = document.querySelector('[data-testid="excel-lookup-result-panel"]');
    return panel?.textContent?.includes("중복 키 (2건)") && panel.textContent.includes("중복 후보");
  });
  const koreanResultText = await page.$eval('[data-testid="excel-lookup-result-panel"]', (panel) => panel.textContent ?? "");
  assert.equal(koreanResultText.includes("Duplicate key"), false);
  assert.equal(koreanResultText.includes("Duplicate candidates"), false);
  await clickButtonByText(page, '[data-testid="excel-lookup-result-panel"]', "미일치만");
  await page.waitForFunction(() => {
    const grid = document.querySelector('[data-testid="excel-lookup-result-panel"] [role="grid"]');
    return grid?.getAttribute("aria-rowcount") === "2";
  });
  const filteredRowNumber = await page.$eval('[data-testid="excel-lookup-result-panel"] [role="rowheader"]', (node) => node.textContent?.trim() ?? "");
  assert.equal(filteredRowNumber, "4");
  const filteredCells = await page.$$eval('[data-testid="excel-lookup-result-panel"] [role="gridcell"]', (cells) => cells.map((cell) => cell.textContent ?? ""));
  assert.ok(filteredCells.some((text) => text.includes("MISS")));
  results.scenario3 = { warning: duplicateCell, unmatched: unmatchedCell, candidatesColumn: true, unmatchedFilter: true, filteredRowNumber };

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Data");
  sheet.addRow(["Key", "Note"]);
  sheet.addRow(["A", "keep"]);
  const baseWorkbook = await workbook.xlsx.writeBuffer();
  const archive = await JSZip.loadAsync(baseWorkbook);
  archive.file("xl/charts/chart1.xml", "<c:chartSpace xmlns:c=\"http://schemas.openxmlformats.org/drawingml/2006/chart\"/>");
  archive.file("xl/vbaProject.bin", Buffer.from("macro-project"));
  const contentTypes = await archive.file("[Content_Types].xml").async("string");
  archive.file(
    "[Content_Types].xml",
    contentTypes.replace(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
      "application/vnd.ms-excel.sheet.macroEnabled.main+xml",
    ),
  );
  const macroWorkbookPath = path.join(temporaryDirectory, "target-with-chart-and-vba.xlsm");
  await fs.writeFile(macroWorkbookPath, await archive.generateAsync({ type: "nodebuffer" }));
  await openLookup(page);
  await pasteText(page, "reference", "Key\tValue\nA\t10");
  await uploadFile(page, "target", macroWorkbookPath);
  await page.waitForSelector('[data-testid="excel-lookup-ooxml-notice"]');
  const ooxmlNotice = await page.$eval('[data-testid="excel-lookup-ooxml-notice"]', (element) => element.textContent ?? "");
  assert.match(ooxmlNotice, /차트/);
  assert.match(ooxmlNotice, /매크로/);
  assert.match(ooxmlNotice, /\.xlsm/);
  assert.match(ooxmlNotice, /\.xlsx/);
  results.scenario4 = { ooxmlNotice };

  await openLookup(page);
  await pasteText(page, "reference", "Key\tPhone\tPostal\tFormula\nA\t01012345678\t06236\t=SUM(1,2)");
  await pasteText(page, "target", "Key\tNote\nA\tkeep");
  await selectColumns(page, [0], [0], [1, 2, 3]);
  await waitForResult(page, 1);
  for (const file of await fs.readdir(downloadDirectory)) await fs.rm(path.join(downloadDirectory, file), { recursive: true, force: true });
  await page.click('[data-testid="excel-lookup-export-btn"]');
  const exportedPath = await waitForDownload(downloadDirectory, "excel-lookup-result.xlsx");
  const exportedBytes = await fs.readFile(exportedPath);
  assert.deepEqual([...exportedBytes.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
  const exportedWorkbook = new ExcelJS.Workbook();
  await exportedWorkbook.xlsx.load(exportedBytes);
  const resultSheet = exportedWorkbook.worksheets[0];
  const row2 = resultSheet.getRow(2);
  assert.equal(row2.getCell(1).value, "A");
  assert.equal(row2.getCell(3).value, "01012345678");
  assert.equal(row2.getCell(3).numFmt, "@");
  assert.equal(row2.getCell(4).value, "06236");
  assert.equal(row2.getCell(4).numFmt, "@");
  assert.equal(row2.getCell(5).value, "=SUM(1,2)");
  assert.equal(row2.getCell(5).numFmt, "@");
  results.scenario5 = { zipSignature: true, phone: row2.getCell(3).value, postal: row2.getCell(4).value, formulaText: row2.getCell(5).value };

  await openLookup(page);
  await pasteText(page, "reference", "Key\tRegion\tValue\nA\tE\t10\nB\tW\t20");
  await pasteText(page, "target", "Key\tRegion\tNote\nA\tE\tx\nB\tW\ty");
  await selectColumns(page, [0], [0], [2]);
  await page.waitForFunction(() => {
    const panel = document.querySelector('[data-testid="excel-lookup-formula-panel"]');
    return panel?.textContent?.includes("XLOOKUP") && panel.textContent.includes("VLOOKUP");
  });
  const formulaRight = await page.$eval('[data-testid="excel-lookup-formula-panel"]', (element) => element.textContent ?? "");
  assert.match(formulaRight, /XLOOKUP/);
  assert.match(formulaRight, /INDEX\/MATCH/);
  assert.match(formulaRight, /VLOOKUP/);
  const formulas = await page.$$eval('[data-testid="excel-lookup-formula-panel"] code', (nodes) => nodes.map((node) => node.textContent ?? ""));
  assert.ok(formulas.some((formula) => formula.startsWith("=XLOOKUP(")), JSON.stringify(formulas));
  assert.ok(formulas.some((formula) => formula.startsWith("=INDEX(")), JSON.stringify(formulas));
  assert.ok(formulas.some((formula) => formula.startsWith("=VLOOKUP(")), JSON.stringify(formulas));
  const notices = await page.$$eval('[data-testid="excel-lookup-formula-panel"] ul li', (items) => items.map((item) => item.textContent ?? ""));
  assert.equal(notices.length, 2);
  assert.match(notices.join(" "), /정규화/);
  assert.match(notices.join(" "), /첫 번째 일치/);

  await page.click('[data-testid="excel-lookup-reference-key-btn-0"]');
  await page.click('[data-testid="excel-lookup-reference-key-btn-2"]');
  await page.click('[data-testid="excel-lookup-target-key-btn-0"]');
  await page.click('[data-testid="excel-lookup-target-key-btn-2"]');
  await page.waitForFunction(() => {
    const panel = document.querySelector('[data-testid="excel-lookup-formula-panel"]');
    return panel?.textContent?.includes("왼쪽");
  });
  const formulaLeft = await page.$eval('[data-testid="excel-lookup-formula-panel"]', (element) => element.textContent ?? "");
  assert.match(formulaLeft, /왼쪽/);
  results.scenario6 = { rightFormulas: formulas, notices, leftOfKeyNotice: true };

  await openLookup(page);
  await pasteText(page, "reference", "사번\t급여\n1\t100\n\t900");
  await pasteText(page, "target", "사번\t이름\n1\t가\n\t신입\n9\t나");
  await selectColumns(page, [0], [0], [1]);
  await waitForResult(page, 3);
  const emptyKeyCell = await resultCell(page, 1, 2);
  assert.equal(emptyKeyCell?.text, "");
  assert.match(emptyKeyCell?.background ?? "", /rgb\(255, 228, 230\)/);
  assert.match(emptyKeyCell?.label ?? "", /미일치|Unmatched/);
  const emptyKeyName = await resultCell(page, 1, 1);
  assert.equal(emptyKeyName?.text, "신입");
  const emptyKeyResultText = await page.$eval('[data-testid="excel-lookup-result-panel"]', (panel) => panel.textContent ?? "");
  assert.equal(emptyKeyResultText.includes("900"), false);
  results.emptyKey = { blankText: emptyKeyCell?.text, background: emptyKeyCell?.background };

  await openLookup(page);
  const lineBreakHtml = "<table><tr><th>Key</th><th>Note</th></tr>"
    + "<tr><td>1</td><td>서울시<br>강남구</td></tr>"
    + "<tr><td>2</td><td>긴\r\n  글자</td></tr></table>";
  await pasteHtml(page, "reference", lineBreakHtml);
  const htmlCellTexts = await page.evaluate(() => {
    const grid = document.querySelector('[data-testid="excel-lookup-reference-panel"] [role="grid"]');
    const read = (rowIndex, colIndex) => {
      const cell = [...(grid?.querySelectorAll('[role="gridcell"]') ?? [])].find((element) => (
        element.getAttribute("aria-rowindex") === String(rowIndex + 2)
        && element.getAttribute("aria-colindex") === String(colIndex + 2)
      ));
      return {
        text: cell?.querySelector("span:not([aria-hidden])")?.textContent ?? "",
        label: cell?.getAttribute("aria-label") ?? "",
      };
    };
    return { first: read(1, 1), second: read(2, 1) };
  });
  assert.equal(htmlCellTexts.first.text, "서울시\n강남구");
  assert.ok(htmlCellTexts.first.label.includes("서울시\n강남구"));
  assert.equal(htmlCellTexts.second.text, "긴 글자");
  results.htmlWhitespace = htmlCellTexts;

  await openLookup(page);
  const largeReferencePath = path.join(temporaryDirectory, "large-reference.csv");
  const largeReferenceLines = ["Key,Value"];
  for (let index = 0; index < 20_000; index += 1) largeReferenceLines.push(`K${index},V${index}`);
  await fs.writeFile(largeReferencePath, largeReferenceLines.join("\n"), "utf8");
  const raceTargetPath = path.join(temporaryDirectory, "race-target.csv");
  await fs.writeFile(raceTargetPath, "Key,Note\nK0,first\nK19999,last", "utf8");
  const raceReferenceInput = await page.waitForSelector('[data-testid="excel-lookup-reference-panel"] input[type="file"]');
  const raceTargetInput = await page.waitForSelector('[data-testid="excel-lookup-target-panel"] input[type="file"]');
  await raceReferenceInput.uploadFile(largeReferencePath);
  await raceTargetInput.uploadFile(raceTargetPath);
  await page.waitForSelector('[data-testid="excel-lookup-reference-panel"] [data-testid="excel-lookup-reference-key-btn-0"]', { timeout: 60_000 });
  await page.waitForSelector('[data-testid="excel-lookup-target-panel"] [data-testid="excel-lookup-target-key-btn-0"]', { timeout: 60_000 });
  await page.waitForFunction(() => {
    const referenceGrid = document.querySelector('[data-testid="excel-lookup-reference-panel"] [role="grid"]');
    const targetGrid = document.querySelector('[data-testid="excel-lookup-target-panel"] [role="grid"]');
    return referenceGrid?.getAttribute("aria-rowcount") === "20002"
      && targetGrid?.getAttribute("aria-rowcount") === "4";
  }, { timeout: 60_000 });
  await selectColumns(page, [0], [0], [1]);
  await waitForResult(page, 2);
  assert.equal((await resultCell(page, 0, 2))?.text, "V0");
  assert.equal((await resultCell(page, 1, 2))?.text, "V19999");
  results.twoFileRace = { referenceRows: 20_001, targetRows: 3, matched: true };

  await openLookup(page);
  await pasteText(page, "reference", "Key\tValue\nA\t10");
  await pasteText(page, "target", "Key\tNote\nA\tx");
  const headerLayouts = [];
  for (const width of [390, 360]) {
    await page.setViewport({ width, height: 844, deviceScaleFactor: 2 });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const layout = await page.evaluate(() => {
      const measurePanel = (side) => {
        const panel = document.querySelector(`[data-testid="excel-lookup-${side}-panel"]`);
        const buttons = [...(panel?.querySelectorAll('[data-testid*="-key-btn-"], [data-testid*="-return-btn-"]') ?? [])];
        return buttons.map((button) => {
          const rect = button.getBoundingClientRect();
          const headerRect = button.closest('[role="columnheader"]')?.getBoundingClientRect();
          return {
            testId: button.getAttribute("data-testid"),
            height: rect.height,
            top: rect.top,
            bottom: rect.bottom,
            left: rect.left,
            right: rect.right,
            headerTop: headerRect?.top ?? 0,
            headerBottom: headerRect?.bottom ?? 0,
            headerLeft: headerRect?.left ?? 0,
            headerRight: headerRect?.right ?? 0,
          };
        });
      };
      const referenceButtons = measurePanel("reference");
      const targetButtons = measurePanel("target");
      const gaps = referenceButtons
        .filter((button) => button.testId?.includes("-key-btn-"))
        .map((keyButton) => {
          const index = keyButton.testId?.split("-key-btn-")[1];
          const returnButton = referenceButtons.find((button) => button.testId === `excel-lookup-return-btn-${index}`);
          return returnButton ? keyButton.bottom <= returnButton.top + 0.5 : false;
        });
      return {
        referenceButtons,
        targetButtons,
        gaps,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    assert.ok(layout.referenceButtons.length >= 2, `Reference header buttons missing at ${width}px`);
    assert.ok(layout.targetButtons.length >= 1, `Target header buttons missing at ${width}px`);
    for (const button of [...layout.referenceButtons, ...layout.targetButtons]) {
      assert.ok(button.height >= 40, `${button.testId} height ${button.height} < 40 at ${width}px`);
      assert.ok(button.bottom <= button.headerBottom + 0.5, `${button.testId} overflows header bottom at ${width}px`);
      assert.ok(button.top >= button.headerTop - 0.5, `${button.testId} overflows header top at ${width}px`);
      assert.ok(button.left >= button.headerLeft - 0.5 && button.right <= button.headerRight + 0.5, `${button.testId} overflows header horizontally at ${width}px`);
    }
    assert.ok(layout.gaps.length > 0 && layout.gaps.every(Boolean), `Reference header buttons overlap at ${width}px`);
    assert.ok(layout.overflow <= 0, `Horizontal overflow ${layout.overflow}px at ${width}px`);
    headerLayouts.push({ width, ...layout });
  }
  await page.setViewport({ width: 1360, height: 940, deviceScaleFactor: 1 });
  results.headerLayout = headerLayouts;

  await openLookup(page);
  const privateValue = "PRIVATE-CELL-91ab7c";
  const privateTargetName = "private-target-5e2d.csv";
  const privateTargetPath = path.join(temporaryDirectory, privateTargetName);
  await fs.writeFile(privateTargetPath, "Key,Note\nK9X7,row", "utf8");
  await pasteText(page, "reference", `Key\tValue\nK9X7\t${privateValue}`);
  await uploadFile(page, "target", privateTargetPath);
  await selectColumns(page, [0], [0], [1]);
  await waitForResult(page, 1);
  await page.waitForSelector('[data-testid="post-action-retention-bar"]');
  await page.click('[data-testid="excel-lookup-export-btn"]');
  await waitForDownload(downloadDirectory, "excel-lookup-result.xlsx");
  const privacySnapshot = await page.evaluate(() => ({
    href: window.location.href,
    local: JSON.stringify(Object.fromEntries(Array.from({ length: localStorage.length }, (_, index) => {
      const key = localStorage.key(index);
      return [key, key ? localStorage.getItem(key) : null];
    }))),
    session: JSON.stringify(Object.fromEntries(Array.from({ length: sessionStorage.length }, (_, index) => {
      const key = sessionStorage.key(index);
      return [key, key ? sessionStorage.getItem(key) : null];
    }))),
    barVisible: Boolean(document.querySelector('[data-testid="post-action-retention-bar"]')),
  }));
  assert.equal(privacySnapshot.barVisible, true);
  for (const [label, value] of Object.entries(privacySnapshot)) {
    if (label === "barVisible") continue;
    assert.ok(!value.includes(privateValue), `${label} leaked a cell value`);
    assert.ok(!value.includes(privateTargetName), `${label} leaked an uploaded file name`);
  }
  results.scenario7 = { retentionBar: true, privacyLeak: 0 };

  const a11yProfiles = [
    { name: "ko/light-coral/desktop", language: "ko", theme: "light-coral", scheme: "light", viewport: { width: 1360, height: 940 }, mobile: false },
    { name: "ko/dark-coral/mobile", language: "ko", theme: "dark-coral", scheme: "dark", viewport: { width: 390, height: 844 }, mobile: true },
    { name: "en/light-coral/mobile", language: "en", theme: "light-coral", scheme: "light", viewport: { width: 390, height: 844 }, mobile: true },
    { name: "en/dark-coral/desktop", language: "en", theme: "dark-coral", scheme: "dark", viewport: { width: 1360, height: 940 }, mobile: false },
  ];
  const a11yBrowser = await chromium.launch({
    executablePath: process.env.CHROME_EXECUTABLE || process.env.CHROME_PATH || "/usr/bin/google-chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--force-device-scale-factor=1"],
  });
  const axeSummary = [];
  try {
    for (const profile of a11yProfiles) {
      const context = await a11yBrowser.newContext({
        viewport: profile.viewport,
        isMobile: profile.mobile,
        hasTouch: profile.mobile,
        deviceScaleFactor: profile.mobile ? 2 : 1,
        serviceWorkers: "block",
        colorScheme: profile.scheme,
        reducedMotion: "reduce",
        locale: profile.language === "ko" ? "ko-KR" : "en-US",
        timezoneId: "Asia/Seoul",
      });
      try {
        await context.route("**/*", (route) => {
          const url = new URL(route.request().url());
          return url.origin === new URL(baseUrl).origin || ["data:", "blob:"].includes(url.protocol)
            ? route.continue() : route.abort();
        });
        await context.addInitScript(({ theme }) => {
          window.localStorage.setItem("worklazy-theme", theme);
        }, { theme: profile.theme });
        const a11yPage = await context.newPage();
        const profileErrors = [];
        a11yPage.on("pageerror", (error) => profileErrors.push(error.message));
        await a11yPage.goto(`${baseUrl}/${profile.language}/tools/excel-lookup/`, { waitUntil: "domcontentloaded" });
        await a11yPage.waitForSelector('[data-testid="excel-lookup-reference-panel"]');
        const applyLabel = profile.language === "ko" ? "적용" : "Apply";
        const pasteOnProfile = async (side, text) => {
          const panel = `[data-testid="excel-lookup-${side}-panel"]`;
          const textarea = a11yPage.locator(`${panel} textarea`);
          await textarea.waitFor();
          await textarea.fill(text);
          await a11yPage.locator(`${panel} button`, { hasText: applyLabel }).first().click();
          await a11yPage.locator(`${panel} [data-testid="excel-lookup-${side}-key-btn-0"]`).waitFor();
        };
        await pasteOnProfile("reference", "Key\tValue\nA\t10\nB\t20");
        await pasteOnProfile("target", "Key\tNote\nA\tx\nB\ty");
        await a11yPage.locator('[data-testid="excel-lookup-reference-key-btn-0"]').click();
        await a11yPage.locator('[data-testid="excel-lookup-target-key-btn-0"]').click();
        await a11yPage.locator('[data-testid="excel-lookup-return-btn-1"]').click();
        await a11yPage.waitForSelector('[data-testid="excel-lookup-result-panel"] [role="grid"]');
        await a11yPage.waitForSelector('[data-testid="excel-lookup-formula-panel"] code');
        await a11yPage.waitForFunction(() => {
          const grid = document.querySelector('[data-testid="excel-lookup-result-panel"] [role="grid"]');
          return grid?.getAttribute("aria-rowcount") === "3";
        });
        const audit = await new AxeBuilder({ page: a11yPage }).analyze();
        assert.equal(
          audit.violations.length,
          0,
          `${profile.name} axe violations: ${JSON.stringify(audit.violations.map((violation) => ({
            id: violation.id,
            impact: violation.impact,
            nodes: violation.nodes.map((node) => node.target),
          })))}`,
        );
        assert.equal(profileErrors.length, 0, `${profile.name} page errors: ${profileErrors.join("\n")}`);
        axeSummary.push({ profile: profile.name, violations: audit.violations.length });
      } finally {
        await context.close();
      }
    }
  } finally {
    await a11yBrowser.close();
  }
  results.axeProfiles = axeSummary;

  assert.equal(blockedExternal.length, 0, `External requests were attempted: ${blockedExternal.join(", ")}`);
  assert.equal(pageErrors.length, 0, `Browser page errors:\n${pageErrors.join("\n")}`);
  assert.equal(failedSameOrigin.length, 0, `Same-origin request failures:\n${failedSameOrigin.join("\n")}`);
  results.firewall = { blockedExternal: blockedExternal.length, pageErrors: pageErrors.length, failedSameOrigin: failedSameOrigin.length };

  console.log(`Excel lookup smoke passed: ${JSON.stringify(results)}`);
} finally {
  await browser?.close().catch(() => {});
  if (ownedServer) await stopOwnedPreview(ownedServer).catch(() => {});
  await fs.rm(temporaryDirectory, { recursive: true, force: true }).catch(() => {});
}
