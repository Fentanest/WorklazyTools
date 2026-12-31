import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import ExcelJS from "exceljs";
import puppeteer from "puppeteer-core";

const run = promisify(execFile);
const baseUrl = process.env.TEST_BASE_URL || "http://127.0.0.1:4173";
const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "worklazy-xls-preserve-"));
const sourceXlsx = path.join(temporaryDirectory, "styled-legacy.xlsx");
const convertedSourceXls = path.join(temporaryDirectory, "styled-legacy.xls");
const sourceXls = path.join(temporaryDirectory, "전각 ８５８ 실제 OLE 보존.xls");
const spreadsheetMl = path.join(temporaryDirectory, "전각 ８５８ 한글 공백 SpreadsheetML.xls");
const brokenOleXls = path.join(temporaryDirectory, "개별 변환 실패.xls");
const sheetJsFailureXls = path.join(temporaryDirectory, "값 경로도 실패.xls");
const biffStyleXls = path.join(temporaryDirectory, "biff-style.xls");
const biffSheetsXls = path.join(temporaryDirectory, "biff-sheets.xls");
const biffFormulaXls = path.join(temporaryDirectory, "biff-formula.xls");

try {
  await createStyledWorkbook(sourceXlsx);
  await createSpreadsheetMl(spreadsheetMl);
  const profileDirectory = path.join(temporaryDirectory, "libreoffice-profile");
  await fs.mkdir(profileDirectory);
  await run("/usr/bin/libreoffice", [
    "--headless",
    `-env:UserInstallation=${pathToFileURL(profileDirectory).href}`,
    "--convert-to",
    "xls:MS Excel 97",
    "--outdir",
    temporaryDirectory,
    sourceXlsx,
  ], { timeout: 60_000 });
  await fs.rename(convertedSourceXls, sourceXls);
  await fs.copyFile(sourceXls, brokenOleXls);
  await fs.writeFile(sheetJsFailureXls, Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1));
  await fs.copyFile(sourceXls, biffStyleXls);
  const biffProfileDirectory = path.join(temporaryDirectory, "libreoffice-biff-profile");
  await fs.mkdir(biffProfileDirectory);
  await createBiffWorkbooks(temporaryDirectory);
  for (const baseName of ["biff-sheets", "biff-formula"]) {
    await run("/usr/bin/libreoffice", [
      "--headless",
      `-env:UserInstallation=${pathToFileURL(biffProfileDirectory).href}`,
      "--convert-to",
      "xls:MS Excel 97",
      "--outdir",
      temporaryDirectory,
      path.join(temporaryDirectory, `${baseName}.xlsx`),
    ], { timeout: 60_000 });
  }

  const browser = await puppeteer.launch({
    executablePath: "/usr/bin/google-chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  try {
    const page = await browser.newPage();
    await page.evaluateOnNewDocument(() => {
      window.__WORKLAZY_MOCK_PROVIDERS__ = true;
      window.__bentoWorkers = [];
      window.__bentoIntercept = { failNextConvert: false, intercepted: [] };
      const NativeWorker = window.Worker;
      window.Worker = function (...args) {
        const worker = new NativeWorker(...args);
        const originalPostMessage = worker.postMessage.bind(worker);
        const originalTerminate = worker.terminate.bind(worker);
        const record = { url: String(args[0]), terminated: false };
        window.__bentoWorkers.push(record);
        worker.postMessage = (message, transfer) => {
          if (message?.type === "convert" && window.__bentoIntercept.failNextConvert) {
            window.__bentoIntercept.failNextConvert = false;
            window.__bentoIntercept.intercepted.push({
              operationMessage: document.querySelector(".ui-operation-current-message")?.textContent || "",
              outputFormat: message.outputFormat,
              inputExt: message.inputExt,
              bytes: message.inputData?.length ?? 0,
            });
            setTimeout(() => {
              const event = new MessageEvent("message", { data: { id: message.id, type: "error", error: "Failed to load document" } });
              if (typeof worker.onmessage === "function") worker.onmessage(event);
              else worker.dispatchEvent(event);
            }, 0);
            return;
          }
          return originalPostMessage(message, transfer);
        };
        worker.terminate = () => {
          record.terminated = true;
          return originalTerminate();
        };
        return worker;
      };
      window.Worker.prototype = NativeWorker.prototype;
    });
    page.setDefaultTimeout(480_000);
    // Keep this functional smoke out of production analytics/ad inventory.
    // Provider entry scripts are local stubs; all other third-party traffic is blocked.
    const pageErrors = [];
    let officeRequests = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) officeRequests = []; });
    page.on("request", (request) => {
      const url = request.url();
      if (url.includes("/vendor/libreoffice-converter/") || url.includes("/vendor/zetaoffice/")) officeRequests.push(url);
    });
    const readOfficeRequests = async () => {
      const resources = await page.evaluate(() => performance.getEntriesByType("resource")
        .map((entry) => entry.name)
        .filter((name) => name.includes("/vendor/libreoffice-converter/") || name.includes("/vendor/zetaoffice/")));
      return [...new Set([...officeRequests, ...resources])];
    };
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      const url = request.url();
      if (!/^https?:\/\//.test(url) || new URL(url).hostname === "127.0.0.1") return request.continue();
      const headers = { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" };
      if (url.startsWith("https://www.googletagmanager.com/gtag/js")) return request.respond({ status: 200, contentType: "text/javascript", headers, body: "" });
      if (url === "https://wcs.pstatic.net/wcslog.js") return request.respond({ status: 200, contentType: "text/javascript", headers, body: "window.wcs={event:function(){}};window.wcs_do=function(){}" });
      if (url.startsWith("https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js")) return request.respond({ status: 200, contentType: "text/javascript", headers, body: "window.adsbygoogle=[]" });
      if (url === "https://ads-partners.coupang.com/g.js") return request.respond({ status: 200, contentType: "text/javascript", headers, body: "window.PartnersCoupang={G:function(){}}" });
      return request.abort();
    });

    await page.goto(`${baseUrl}/ko/tools/excel-merger/`, { waitUntil: "networkidle0" });
    await page.evaluate(() => localStorage.setItem("worklazy_privacy_consent_v2", "granted"));
    await page.reload({ waitUntil: "networkidle0" });
    await page.waitForSelector('[data-ui-part="toggle-switch"][aria-label="XLSX 수식 보존"]');
    await page.waitForSelector("script[data-worklazy-adsense]");
    const categories = await page.$$eval('[data-testid="excel-settings-category"] > h3', (items) => items.map((item) => item.textContent));
    if (categories.join(",") !== "XLSX 입력,XLS 입력,CSV 입력,빈 영역 정리,병합 세부 설정") {
      throw new Error(`Excel settings were not categorized as expected: ${categories.join(",")}`);
    }
    const baseDefaults = await readRetentionToggles(page);
    if (JSON.stringify(baseDefaults) !== JSON.stringify({ xlsxFormulas: true, xlsxFormatting: true, xlsFormulas: false, xlsFormatting: false })) {
      throw new Error(`Excel retention defaults are incorrect: ${JSON.stringify(baseDefaults)}`);
    }

    await (await page.$('input[type="file"]')).uploadFile(sourceXlsx);
    await page.waitForFunction(() => document.querySelector("[data-testid=excel-file-status][data-state=ready]"));
    if ((await readOfficeRequests()).length) throw new Error("Office assets were requested for an XLSX-only selection.");
    assertRetention(await mergeAndInspect(page), { formula: true, formatting: true }, "XLSX formulas + formatting");
    await page.click('[data-ui-part="toggle-switch"][aria-label="XLSX 서식 보존"]');
    assertRetention(await mergeAndInspect(page), { formula: true, formatting: false }, "XLSX formulas only");
    await page.click('[data-ui-part="toggle-switch"][aria-label="XLSX 수식 보존"]');
    assertRetention(await mergeAndInspect(page), { formula: false, formatting: false }, "XLSX values only");
    await page.click('[data-ui-part="toggle-switch"][aria-label="XLSX 서식 보존"]');
    assertRetention(await mergeAndInspect(page), { formula: false, formatting: true }, "XLSX formatting only");

    await confirmRetentionNavigation(page, "XLS 수식 보존", "/tools/excel-merger/xls-preserve/");
    await page.waitForSelector('[data-ui-part="toggle-switch"][aria-label="XLS 수식 보존"][aria-checked="true"]');
    await page.waitForSelector("script[data-worklazy-google-analytics]");
    await page.waitForSelector("script[data-worklazy-naver-analytics]");
    if (!new URL(page.url()).search.endsWith("formula=1&format=0")) throw new Error(`XLS formula-only route is incorrect: ${page.url()}`);
    const boundary = await page.evaluate(() => ({
      isolated: crossOriginIsolated,
      marker: Boolean(document.querySelector('meta[name="worklazy-excel-preserve-isolation"]')),
      noIndex: document.querySelector('meta[name="robots"]')?.content || "",
      ads: Boolean(document.querySelector("script[data-worklazy-adsense]")),
      googleAnalytics: Boolean(document.querySelector("script[data-worklazy-google-analytics]")),
      naverAnalytics: Boolean(document.querySelector("script[data-worklazy-naver-analytics]")),
      heading: document.querySelector("h1")?.textContent || "",
    }));
    if (!boundary.isolated || !boundary.marker || boundary.noIndex !== "noindex, nofollow"
      || boundary.ads || !boundary.googleAnalytics || !boundary.naverAnalytics || boundary.heading !== "엑셀 시트·자료 합치기") {
      throw new Error(`XLS preservation boundary or shared UI is incomplete: ${JSON.stringify(boundary)}`);
    }

    await (await page.$('input[type="file"]')).uploadFile(sourceXlsx, spreadsheetMl);
    await page.waitForFunction(() => {
      const cards = [...document.querySelectorAll("[data-testid=excel-file-item]")];
      return cards.length === 2 && cards.every((card) => card.querySelector("[data-testid=excel-file-status][data-state=ready]"));
    });
    const disguisedXmlBatch = await page.evaluate(() => ({
      names: [...document.querySelectorAll("[data-testid=excel-file-item] [data-testid=excel-file-meta] strong")].map((item) => item.textContent),
      sheetNames: [...document.querySelectorAll("[data-testid=excel-sheet-name-chip] > span")].map((item) => item.textContent),
    }));
    const observedDisguisedRequests = await readOfficeRequests();
    const disguisedConverterRequests = observedDisguisedRequests.filter((url) => url.includes("/vendor/libreoffice-converter/2.3.1/"));
    const disguisedZetaRequests = observedDisguisedRequests.filter((url) => url.includes("/vendor/zetaoffice/"));
    if (!disguisedXmlBatch.names.includes("전각 ８５８ 한글 공백 SpreadsheetML.xls")
      || !disguisedXmlBatch.sheetNames.includes("XML 혼합 시트")
      || disguisedConverterRequests.length === 0
      || disguisedZetaRequests.length !== 0) {
      throw new Error(`SpreadsheetML signature routing or original-name display failed: ${JSON.stringify({ disguisedXmlBatch, disguisedConverterRequests, disguisedZetaRequests })}`);
    }
    const disguisedXmlMerged = await mergeAndInspect(page);
    assertRetention(disguisedXmlMerged, { formula: true, formatting: true }, "XLSX + disguised SpreadsheetML batch");
    const convertedXmlSheet = disguisedXmlMerged.worksheets.find((sheet) => sheet.a1 === "SpreadsheetML <CDATA> & merged");
    if (!convertedXmlSheet || convertedXmlSheet.fill || convertedXmlSheet.bold) {
      throw new Error(`SpreadsheetML CDATA content was not preserved in the merged workbook: ${JSON.stringify(disguisedXmlMerged.worksheets)}`);
    }
    await page.click('[data-ui-part="toggle-switch"][aria-label="XLS 서식 보존"]');
    await page.waitForFunction(() => location.search.includes("formula=1") && location.search.includes("format=1"));
    const formattedSpreadsheetMl = await mergeAndInspect(page);
    const formattedXmlSheet = formattedSpreadsheetMl.worksheets.find((sheet) => sheet.a1 === "SpreadsheetML <CDATA> & merged");
    if (!formattedXmlSheet
      || formattedXmlSheet.fill !== "FFFFE699"
      || formattedXmlSheet.bold !== true
      || formattedXmlSheet.a1Color === "FFFFFFFF"
      || formattedXmlSheet.a1Color !== "FF000000"
      || formattedXmlSheet.row3Colors.some((color) => color === "FFFFFFFF" || color !== "FF000000")
      || JSON.stringify(formattedXmlSheet.row3Formats) !== JSON.stringify(["m/d/yyyy", "0.00%", "0.00", "#,##0.00"])) {
      throw new Error(`Converted SpreadsheetML formatting was not preserved: ${JSON.stringify(formattedSpreadsheetMl.worksheets)}`);
    }
    await page.click('[data-ui-part="toggle-switch"][aria-label="XLS 서식 보존"]');
    await page.waitForFunction(() => location.search.includes("formula=1") && location.search.includes("format=0"));
    await withRetentionDialogs(page, "beforeunload", () => page.reload({ waitUntil: "networkidle0" }));
    await page.waitForSelector('[data-ui-part="toggle-switch"][aria-label="XLS 수식 보존"][aria-checked="true"]');

    await page.evaluate(() => {
      window.__xlsProgressSamples = [];
      new MutationObserver(() => {
        const progress = document.querySelector(".ui-operation-progress-track")?.getAttribute("aria-valuenow") || "";
        const message = document.querySelector(".ui-operation-current-message")?.textContent || "";
        const sample = `${progress}:${message}`;
        if (message && !window.__xlsProgressSamples.includes(sample)) window.__xlsProgressSamples.push(sample);
      }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
    });
    await (await page.$('input[type="file"]')).uploadFile(sourceXls);
    await page.waitForFunction(() => document.querySelector(".ui-operation-progress.ui-status-success") || document.querySelector(":is(.error-banner,[data-testid=excel-merge-error])"));
    const preparationError = await page.$eval(":is(.error-banner,[data-testid=excel-merge-error])", (element) => element.textContent || "").catch(() => "");
    if (preparationError) throw new Error(`XLS preservation preparation failed: ${preparationError}`);
    await page.waitForFunction(() => document.querySelector("[data-testid=excel-file-status][data-state=ready]"));
    const preparation = await page.evaluate(() => ({ samples: window.__xlsProgressSamples }));
    const preparationRequests = await readOfficeRequests();
    const preparationConverterRequests = preparationRequests.filter((url) => url.includes("/vendor/libreoffice-converter/2.3.1/"));
    const preparationZetaRequests = preparationRequests.filter((url) => url.includes("/vendor/zetaoffice/"));
    if (!preparation.samples.some((sample) => sample.includes("MB") || sample.includes("저장된 변환 파일"))
      || new Set(preparation.samples.map((sample) => sample.split(":", 1)[0])).size < 4
      || preparation.samples.length > 140
      || !preparationConverterRequests.some((url) => url.includes("/soffice.wasm.gz"))
      || !preparationConverterRequests.some((url) => url.includes("/soffice.data.gz"))
      || preparationZetaRequests.length !== 0) {
      throw new Error(`XLS download progress or Bento asset state is incomplete: ${JSON.stringify({ preparation, preparationConverterRequests, preparationZetaRequests })}`);
    }

    const formulaOnly = await mergeAndInspect(page);
    assertRetention(formulaOnly, { formula: true, formatting: false }, "XLS formulas only");
    const warning = await page.$eval("[data-testid=excel-result-warnings]", (element) => element.textContent || "");
    if (!warning.includes("선택한 수식·서식 보존 설정")) {
      throw new Error(`XLS preservation compatibility notice is missing: ${warning}`);
    }

    await page.click('[data-ui-part="toggle-switch"][aria-label="XLS 서식 보존"]');
    await page.waitForFunction(() => location.search.includes("formula=1") && location.search.includes("format=1"));
    if (await page.$$eval("[data-testid=excel-file-item]", (items) => items.length) !== 1) throw new Error("Switching between XLS preservation options cleared the selected file.");
    const formulasAndFormatting = await mergeAndInspect(page);
    assertRetention(formulasAndFormatting, { formula: true, formatting: true }, "XLS formulas + formatting");

    await page.click('[data-ui-part="toggle-switch"][aria-label="XLS 수식 보존"]');
    await page.waitForFunction(() => location.search.includes("formula=0") && location.search.includes("format=1"));
    assertRetention(await mergeAndInspect(page), { formula: false, formatting: true }, "XLS formatting only");

    await confirmRetentionNavigation(page, "XLS 서식 보존", "/tools/excel-merger/");
    await page.waitForSelector('[data-ui-part="toggle-switch"][aria-label="XLS 수식 보존"][aria-checked="false"]');
    await page.waitForSelector("script[data-worklazy-adsense]");
    const returned = await page.evaluate(() => ({
      marker: Boolean(document.querySelector('meta[name="worklazy-excel-preserve-isolation"]')),
      ads: Boolean(document.querySelector("script[data-worklazy-adsense]")),
      heading: document.querySelector("h1")?.textContent || "",
      fileCount: document.querySelectorAll("[data-testid=excel-file-item]").length,
    }));
    if (returned.marker || !returned.ads || returned.heading !== "엑셀 시트·자료 합치기" || returned.fileCount !== 0) {
      throw new Error(`Switching back did not restore the standard Excel screen safely: ${JSON.stringify(returned)}`);
    }
    await page.click('[data-ui-part="toggle-switch"][aria-label="XLS 서식 보존"]');
    await page.waitForFunction(() => location.pathname.endsWith("/tools/excel-merger/xls-preserve/") && location.search.includes("formula=0") && location.search.includes("format=1"));
    await page.waitForSelector('input[type="file"]');
    await page.evaluate(() => { window.__bentoIntercept.failNextConvert = true; });
    await (await page.$('input[type="file"]')).uploadFile(sourceXlsx, brokenOleXls);
    await page.waitForFunction(() => {
      const cards = [...document.querySelectorAll("[data-testid=excel-file-item]")];
      return cards.length === 2 && cards.every((card) => !card.querySelector("[data-testid=excel-file-status][data-state=checking]"));
    });
    const isolatedFailure = await page.evaluate(() => ({
      banner: document.querySelector(":is(.error-banner,[data-testid=excel-merge-error])")?.textContent || "",
      cards: [...document.querySelectorAll("[data-testid=excel-file-item]")].map((card) => ({
        name: card.querySelector("[data-testid=excel-file-meta] strong")?.textContent || "",
        state: card.querySelector("[data-testid=excel-file-status]")?.dataset.state || "",
        error: card.querySelector("[data-testid=excel-file-warning], [data-testid=excel-file-error]")?.textContent || "",
      })),
      intercepted: window.__bentoIntercept.intercepted,
      liveBentoWorkers: window.__bentoWorkers.filter((record) => record.url.includes("browser.worker.global.js") && !record.terminated).length,
    }));
    const readyXlsx = isolatedFailure.cards.find((card) => card.name === path.basename(sourceXlsx));
    const failedXls = isolatedFailure.cards.find((card) => card.name === path.basename(brokenOleXls));
    if (isolatedFailure.intercepted.length !== 1
      || !isolatedFailure.intercepted[0].operationMessage.includes(path.basename(brokenOleXls))
      || isolatedFailure.intercepted[0].outputFormat !== "xlsx"
      || isolatedFailure.liveBentoWorkers < 1
      || !readyXlsx?.state.includes("ready") || !failedXls?.state.includes("degradedLegacy")
      || !failedXls.error.includes("이 파일은 서식 없이 병합됩니다") || !failedXls.error.includes("수식은 보존되지 않습니다")
      || isolatedFailure.banner || await page.$eval(":is(.summary-card,[data-testid=excel-merge-summary]) [data-ui-component=primary-button]", (button) => button.disabled)) {
      throw new Error(`A failed legacy conversion contaminated its batch: ${JSON.stringify(isolatedFailure)}`);
    }
    const degradedMerged = await mergeAndInspect(page);
    const degradedSheet = degradedMerged.worksheets.at(-1);
    if (degradedSheet?.formula || degradedSheet?.fill || degradedSheet?.bold) {
      throw new Error(`A degraded legacy input retained formulas or formatting: ${JSON.stringify(degradedSheet)}`);
    }

    await withRetentionDialogs(page, "beforeunload", () => page.reload({ waitUntil: "networkidle0" }));
    await page.waitForSelector('[data-ui-part="toggle-switch"][aria-label="XLS 서식 보존"][aria-checked="true"]');
    await (await page.$('input[type="file"]')).uploadFile(sourceXlsx, sheetJsFailureXls);
    await page.waitForFunction(() => {
      const cards = [...document.querySelectorAll("[data-testid=excel-file-item]")];
      return cards.length === 2 && cards.every((card) => !card.querySelector("[data-testid=excel-file-status][data-state=checking]"));
    });
    const sheetJsFailure = await page.evaluate(() => ({
      banner: document.querySelector(":is(.error-banner,[data-testid=excel-merge-error])")?.textContent || "",
      cards: [...document.querySelectorAll("[data-testid=excel-file-item]")].map((card) => ({
        name: card.querySelector("[data-testid=excel-file-meta] strong")?.textContent || "",
        state: card.querySelector("[data-testid=excel-file-status]")?.dataset.state || "",
        error: card.querySelector("[data-testid=excel-file-error]")?.textContent || "",
      })),
      intercepted: window.__bentoIntercept.intercepted.length,
    }));
    const failedValuePath = sheetJsFailure.cards.find((card) => card.name === path.basename(sheetJsFailureXls));
    if (!failedValuePath?.state.includes("error") || !failedValuePath.error.includes("XLSX로 다시 저장")
      || sheetJsFailure.banner || sheetJsFailure.intercepted !== 0) {
      throw new Error(`SheetJS fallback failure did not use the isolated resave guidance: ${JSON.stringify(sheetJsFailure)}`);
    }

    const runtimeFailureContext = await browser.createBrowserContext();
    try {
      const runtimeFailurePage = await runtimeFailureContext.newPage();
      runtimeFailurePage.setDefaultTimeout(60_000);
      await runtimeFailurePage.evaluateOnNewDocument(() => {
        Object.defineProperty(globalThis, "SharedArrayBuffer", { configurable: true, value: undefined });
      });
      await runtimeFailurePage.goto(`${baseUrl}/ko/tools/excel-merger/xls-preserve/?formula=0&format=1`, { waitUntil: "networkidle0" });
      await runtimeFailurePage.waitForSelector('input[type="file"]');
      await (await runtimeFailurePage.$('input[type="file"]')).uploadFile(sourceXlsx, sourceXls);
      await runtimeFailurePage.waitForFunction(() => document.querySelectorAll("[data-testid=excel-file-status][data-state=error]").length === 2);
      const runtimeFailure = await runtimeFailurePage.evaluate(() => ({
        errorCards: document.querySelectorAll("[data-testid=excel-file-status][data-state=error]").length,
        banner: document.querySelector(":is(.error-banner,[data-testid=excel-merge-error])")?.textContent || "",
        degradedCards: document.querySelectorAll("[data-testid=excel-file-status][data-state=degradedLegacy]").length,
      }));
      if (runtimeFailure.errorCards !== 2 || runtimeFailure.degradedCards !== 0 || !runtimeFailure.banner.includes("브라우저 환경")) {
        throw new Error(`Runtime startup failure did not stop the complete added batch: ${JSON.stringify(runtimeFailure)}`);
      }
    } finally {
      await runtimeFailureContext.close();
    }
    await withRetentionDialogs(page, "beforeunload", () => page.goto(`${baseUrl}/ko/tools/excel-merger/xls-preserve/?formula=1&format=1`, { waitUntil: "networkidle0" }));
    await page.waitForSelector('input[type="file"]');
    await (await page.$('input[type="file"]')).uploadFile(biffStyleXls, biffSheetsXls, biffFormulaXls);
    await page.waitForFunction(() => {
      const cards = [...document.querySelectorAll("[data-testid=excel-file-item]")];
      return cards.length === 3 && cards.every((card) => card.querySelector("[data-testid=excel-file-status][data-state=ready]"));
    });
    const biffMerged = await downloadMergedWorkbook(page);
    const biffRequests = await readOfficeRequests();
    if (!biffRequests.some((url) => url.includes("/vendor/libreoffice-converter/2.3.1/soffice.wasm.gz"))
      || biffRequests.some((url) => url.includes("/vendor/zetaoffice/"))) {
      throw new Error(`BIFF8 preservation did not stay on the Bento path: ${JSON.stringify(biffRequests)}`);
    }
    const biffStyled = biffMerged.worksheets.find((sheet) => sheet.getCell("B1").value === "병합 셀");
    const biffSales = biffMerged.worksheets.find((sheet) => sheet.name.includes("매출 2026"));
    const biffCosts = biffMerged.worksheets.find((sheet) => sheet.name.includes("비용 내역"));
    const biffFormula = biffMerged.worksheets.find((sheet) => sheet.name.includes("수식 참조"));
    if (!biffStyled || !biffSales || !biffCosts || !biffFormula) {
      throw new Error(`BIFF8 merged sheets were not retained: ${JSON.stringify(biffMerged.worksheets.map((sheet) => sheet.name))}`);
    }
    const biffStyleOk = biffStyled.getCell("A1").font?.bold === true
      && biffStyled.getCell("A1").fill?.fgColor?.argb === "FFFFE699"
      && biffStyled.getCell("A1").border?.top?.style === "thin"
      && biffStyled.getCell("A1").alignment?.horizontal === "center"
      && biffStyled.getCell("A1").numFmt === "0.00"
      && biffStyled.getCell("A3").formula === "SUM(A1:A2)"
      && biffStyled.getCell("B1").isMerged && biffStyled.getCell("C1").isMerged;
    const biffSheetsOk = biffSales.getCell("B2").value === 1234.5
      && biffSales.getCell("B2").numFmt === "#,##0.00"
      && biffCosts.getCell("A1").value === "비용 합계";
    const biffFormulaOk = biffFormula.getCell("A1").value === -100
      && biffFormula.getCell("A2").value === 200
      && biffFormula.getCell("A3").formula === "A1+A2"
      && biffFormula.getCell("A1").numFmt.toLowerCase() === "#,##0;[red]-#,##0"
      && biffFormula.getCell("A2").numFmt === "₩#,##0"
      && biffFormula.getCell("B1").numFmt === "yyyy-mm-dd"
      && biffFormula.getCell("A1").border?.top?.style === "thin"
      && biffFormula.getCell("B1").border?.bottom?.style === "thin";
    if (!biffStyleOk || !biffSheetsOk || !biffFormulaOk) {
      throw new Error(`BIFF8 preservation mismatch: ${JSON.stringify({
        style: { bold: biffStyled.getCell("A1").font?.bold, fill: biffStyled.getCell("A1").fill?.fgColor?.argb, border: biffStyled.getCell("A1").border?.top?.style, alignment: biffStyled.getCell("A1").alignment?.horizontal, numFmt: biffStyled.getCell("A1").numFmt, formula: biffStyled.getCell("A3").formula, merged: biffStyled.getCell("B1").isMerged && biffStyled.getCell("C1").isMerged },
        sales: { value: biffSales.getCell("B2").value, numFmt: biffSales.getCell("B2").numFmt, costA1: biffCosts.getCell("A1").value },
        formula: { a1: biffFormula.getCell("A1").value, a2: biffFormula.getCell("A2").value, a3: biffFormula.getCell("A3").formula, a1Fmt: biffFormula.getCell("A1").numFmt, a2Fmt: biffFormula.getCell("A2").numFmt, b1Fmt: biffFormula.getCell("B1").numFmt, a1Border: biffFormula.getCell("A1").border?.top?.style, b1Border: biffFormula.getCell("B1").border?.bottom?.style },
      })}`);
    }

    const fullBiffBytes = await fs.readFile(sourceXls);
    const truncatedPaths = [];
    for (const [percent, ratio] of [[50, 0.5], [60, 0.6], [90, 0.9]]) {
      const truncatedPath = path.join(temporaryDirectory, `truncated-${percent}.xls`);
      await fs.writeFile(truncatedPath, fullBiffBytes.subarray(0, Math.floor(fullBiffBytes.length * ratio)));
      truncatedPaths.push(truncatedPath);
    }
    await withRetentionDialogs(page, "beforeunload", () => page.reload({ waitUntil: "networkidle0" }));
    await page.waitForSelector('input[type="file"]');
    const truncatedBatchStart = Date.now();
    await (await page.$('input[type="file"]')).uploadFile(biffStyleXls, ...truncatedPaths);
    await page.waitForFunction(() => {
      const cards = [...document.querySelectorAll("[data-testid=excel-file-item]")];
      return cards.length === 4 && cards.every((card) => !card.querySelector("[data-testid=excel-file-status][data-state=checking]"));
    }, { timeout: 30_000 });
    const truncatedBatchElapsedMs = Date.now() - truncatedBatchStart;
    const truncatedBatch = await page.evaluate(() => ({
      banner: document.querySelector(":is(.error-banner,[data-testid=excel-merge-error])")?.textContent || "",
      cards: [...document.querySelectorAll("[data-testid=excel-file-item]")].map((card) => ({
        name: card.querySelector("[data-testid=excel-file-meta] strong")?.textContent || "",
        state: card.querySelector("[data-testid=excel-file-status]")?.dataset.state || "",
      })),
    }));
    const validCardInTruncatedBatch = truncatedBatch.cards.find((card) => card.name === path.basename(biffStyleXls));
    const truncatedCards = truncatedBatch.cards.filter((card) => card.name.startsWith("truncated-"));
    if (truncatedBatchElapsedMs >= 30_000
      || truncatedBatch.banner
      || validCardInTruncatedBatch?.state !== "ready"
      || truncatedCards.length !== 3
      || truncatedCards.some((card) => card.state !== "degradedLegacy" && card.state !== "error")) {
      throw new Error(`Truncated XLS files were not isolated cleanly within 30s: ${JSON.stringify({ truncatedBatchElapsedMs, truncatedBatch })}`);
    }
    await withRetentionDialogs(page, "beforeunload", () => page.goto(`${baseUrl}/ko/tools/excel-merger/`, { waitUntil: "networkidle0" }));
    await page.waitForFunction(() => location.pathname.endsWith("/tools/excel-merger/"));
    if (pageErrors.length) throw new Error(`XLS preservation browser errors:\n${pageErrors.join("\n")}`);
    console.log(`Excel retention smoke passed: four XLSX states, three XLS preservation states, ${preparation.samples.length} progress states, all three degradation branches, and three BIFF8 Bento samples.`);
  } finally {
    await browser.close();
  }
} finally {
  await fs.rm(temporaryDirectory, { recursive: true, force: true });
}

async function readRetentionToggles(page) {
  const labels = {
    xlsxFormulas: "XLSX 수식 보존",
    xlsxFormatting: "XLSX 서식 보존",
    xlsFormulas: "XLS 수식 보존",
    xlsFormatting: "XLS 서식 보존",
  };
  return page.evaluate((toggleLabels) => Object.fromEntries(Object.entries(toggleLabels).map(([key, label]) => [
    key,
    document.querySelector(`[data-ui-part="toggle-switch"][aria-label="${label}"]`)?.getAttribute("aria-checked") === "true",
  ])), labels);
}

async function confirmRetentionNavigation(page, label, destination) {
  await withRetentionDialogs(page, "confirm", async () => {
    await page.click(`[data-ui-part="toggle-switch"][aria-label="${label}"]`);
    await page.waitForFunction((path) => location.pathname.endsWith(path), {}, destination);
  });
}

async function withRetentionDialogs(page, firstType, navigate) {
  const dialogs = [];
  const handleDialog = async (dialog) => {
    dialogs.push(dialog.type());
    if (dialog.type() === "confirm" || dialog.type() === "beforeunload") await dialog.accept();
    else await dialog.dismiss();
  };
  page.on("dialog", handleDialog);
  try {
    // Retention has its own confirmation and the current files can also
    // trigger the browser's unload confirmation during the same navigation.
    await navigate();
    if (dialogs[0] !== firstType || dialogs.slice(1).some(type => type !== "beforeunload")) {
      throw new Error(`Unexpected retention navigation dialogs: ${JSON.stringify(dialogs)}`);
    }
    console.log(`XLS retention navigation to ${new URL(page.url()).pathname}: ${dialogs.join(", ")}`);
  } finally {
    page.off("dialog", handleDialog);
  }
}

async function mergeAndInspect(page) {
  await page.waitForFunction(() => !document.querySelector(":is(.summary-card,[data-testid=excel-merge-summary]) [data-ui-component=primary-button]")?.disabled);
  await page.click(":is(.summary-card,[data-testid=excel-merge-summary]) [data-ui-component=primary-button]");
  await page.waitForSelector(":is(.result-download,[data-testid=excel-result-download])");
  const bytes = await page.$eval(":is(.result-download,[data-testid=excel-result-download])", async (link) => {
    const response = await fetch(link.href);
    return Array.from(new Uint8Array(await response.arrayBuffer()));
  });
  const merged = new ExcelJS.Workbook();
  await merged.xlsx.load(Buffer.from(bytes));
  const sheet = merged.worksheets[0];
  return {
    bytes: bytes.length,
    formula: sheet.getCell("A3").formula,
    value: sheet.getCell("A3").value,
    bold: sheet.getCell("A1").font?.bold,
    color: sheet.getCell("A1").font?.color?.argb,
    fill: sheet.getCell("A1").fill?.fgColor?.argb,
    border: sheet.getCell("A1").border?.top?.style,
    alignment: sheet.getCell("A1").alignment?.horizontal,
    numberFormat: sheet.getCell("A1").numFmt,
    merged: sheet.getCell("B1").isMerged && sheet.getCell("C1").isMerged,
    worksheets: merged.worksheets.map((worksheet) => ({
      name: worksheet.name,
      a1: worksheet.getCell("A1").value,
      a1Color: worksheet.getCell("A1").font?.color?.argb,
      formula: worksheet.getCell("A3").formula,
      bold: worksheet.getCell("A1").font?.bold,
      fill: worksheet.getCell("A1").fill?.fgColor?.argb,
      row3Colors: ["A3", "B3", "C3", "D3"].map((address) => worksheet.getCell(address).font?.color?.argb),
      row3Formats: ["A3", "B3", "C3", "D3"].map((address) => worksheet.getCell(address).numFmt),
    })),
  };
}

function assertRetention(actual, expected, label) {
  const formulaPreserved = actual.formula === "SUM(A1:A2)";
  const formattingPreserved = actual.bold === true
    && actual.color === "FF1F4E78"
    && actual.fill === "FFFFE699"
    && actual.border === "thin"
    && actual.alignment === "center"
    && actual.numberFormat === "0.00"
    && actual.merged;
  if (formulaPreserved !== expected.formula || formattingPreserved !== expected.formatting || actual.bytes < 512) {
    throw new Error(`${label} retention mismatch: ${JSON.stringify(actual)}`);
  }
}

async function downloadMergedWorkbook(page) {
  await page.waitForFunction(() => !document.querySelector(":is(.summary-card,[data-testid=excel-merge-summary]) [data-ui-component=primary-button]")?.disabled);
  await page.click(":is(.summary-card,[data-testid=excel-merge-summary]) [data-ui-component=primary-button]");
  await page.waitForSelector(":is(.result-download,[data-testid=excel-result-download])");
  const bytes = await page.$eval(":is(.result-download,[data-testid=excel-result-download])", async (link) => {
    const response = await fetch(link.href);
    return Array.from(new Uint8Array(await response.arrayBuffer()));
  });
  const merged = new ExcelJS.Workbook();
  await merged.xlsx.load(Buffer.from(bytes));
  return merged;
}

async function createBiffWorkbooks(directory) {
  const sheets = new ExcelJS.Workbook();
  const sales = sheets.addWorksheet("매출 2026");
  sales.getCell("A1").value = "매출 합계";
  sales.getCell("B2").value = 1234.5;
  sales.getCell("B2").numFmt = "#,##0.00";
  const costs = sheets.addWorksheet("비용 내역");
  costs.getCell("A1").value = "비용 합계";
  costs.getCell("B2").value = 987.65;
  costs.getCell("B2").numFmt = "#,##0.00";
  await sheets.xlsx.writeFile(path.join(directory, "biff-sheets.xlsx"));

  const formula = new ExcelJS.Workbook();
  const calc = formula.addWorksheet("수식 참조");
  calc.getCell("A1").value = -100;
  calc.getCell("A1").numFmt = "#,##0;[Red]-#,##0";
  calc.getCell("A2").value = 200;
  calc.getCell("A2").numFmt = "₩#,##0";
  calc.getCell("A3").value = { formula: "A1+A2", result: 100 };
  calc.getCell("B1").value = new Date("2026-03-15T00:00:00.000Z");
  calc.getCell("B1").numFmt = "yyyy-mm-dd";
  for (const address of ["A1", "A2", "A3", "B1"]) {
    calc.getCell(address).border = { top: { style: "thin" }, bottom: { style: "thin" }, left: { style: "thin" }, right: { style: "thin" } };
  }
  await formula.xlsx.writeFile(path.join(directory, "biff-formula.xlsx"));
}

async function createStyledWorkbook(filePath) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("보존 확인");
  sheet.getCell("A1").value = 2;
  sheet.getCell("A2").value = 3;
  sheet.getCell("A3").value = { formula: "SUM(A1:A2)", result: 5 };
  sheet.getCell("A1").font = { bold: true, color: { argb: "FF1F4E78" } };
  sheet.getCell("A1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFE699" } };
  sheet.getCell("A1").border = { top: { style: "thin", color: { argb: "FF000000" } } };
  sheet.getCell("A1").alignment = { horizontal: "center", vertical: "middle" };
  sheet.getCell("A1").numFmt = "0.00";
  sheet.mergeCells("B1:C1");
  sheet.getCell("B1").value = "병합 셀";
  await workbook.xlsx.writeFile(filePath);
}

async function createSpreadsheetMl(filePath) {
  await fs.writeFile(filePath, `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="Header"><Font ss:Bold="1"/><Interior ss:Color="#FFE699" ss:Pattern="Solid"/></Style>
  <Style ss:ID="ShortDate"><NumberFormat ss:Format="Short Date"/></Style>
  <Style ss:ID="PercentFmt"><NumberFormat ss:Format="Percent"/></Style>
  <Style ss:ID="FixedFmt"><NumberFormat ss:Format="Fixed"/></Style>
  <Style ss:ID="StandardFmt"><NumberFormat ss:Format="Standard"/></Style>
 </Styles>
 <Worksheet ss:Name="XML 혼합 시트">
  <Table>
   <Row><Cell ss:StyleID="Header"><Data ss:Type="String"><![CDATA[SpreadsheetML <CDATA> & merged]]></Data></Cell></Row>
   <Row><Cell><Data ss:Type="Number">858</Data></Cell></Row>
   <Row>
    <Cell ss:StyleID="ShortDate"><Data ss:Type="DateTime">2026-03-15T00:00:00.000</Data></Cell>
    <Cell ss:StyleID="PercentFmt"><Data ss:Type="Number">0.25</Data></Cell>
    <Cell ss:StyleID="FixedFmt"><Data ss:Type="Number">12.3</Data></Cell>
    <Cell ss:StyleID="StandardFmt"><Data ss:Type="Number">1234.5</Data></Cell>
   </Row>
  </Table>
 </Worksheet>
</Workbook>
`, "utf8");
}
