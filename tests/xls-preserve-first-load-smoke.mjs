import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import ExcelJS from "exceljs";
import puppeteer from "puppeteer-core";
import { parseAndValidateCfHeaders, resolveCfHeadersForUrl } from "../scripts/check-cf-pages-limits.mjs";
import { VIDEO_STUDIO_PUBLIC } from "../src/app/publicServiceConfig.mjs";

const run = promisify(execFile);
const distributionRoot = path.resolve("dist");
const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "worklazy-xls-first-load-"));
const serverRequests = [];
const fixturePaths = [];

function createStaticServer(headerRules = null, requestLog = null) {
  return http.createServer(async (request, response) => {
    try {
      const requestUrl = new URL(request.url || "/", "http://127.0.0.1");
      const pathname = decodeURIComponent(requestUrl.pathname);
      const requestedPath = pathname.endsWith("/") ? `${pathname}index.html` : pathname;
      const resolvedPath = path.resolve(distributionRoot, `.${requestedPath}`);
      const withinDistribution = resolvedPath === distributionRoot || resolvedPath.startsWith(`${distributionRoot}${path.sep}`);
      let filePath = withinDistribution ? resolvedPath : "";
      let status = 200;
      let fallback = false;

      if (!filePath || !(await isFile(filePath))) {
        filePath = path.join(distributionRoot, "404.html");
        status = 404;
        fallback = true;
      }

      const body = await fs.readFile(filePath);
      requestLog?.push({ method: request.method, pathname, status, fallback });
      const headers = {
        "Content-Length": body.length,
        "Content-Type": contentType(filePath),
        "Cache-Control": "no-store",
      };
      if (headerRules) {
        for (const [name, value] of resolveCfHeadersForUrl(pathname, headerRules)) {
          headers[name] = value;
        }
      }
      response.writeHead(status, headers);
      if (request.method === "HEAD") response.end();
      else response.end(body);
    } catch (error) {
      response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Static test server error");
      console.error(error);
    }
  });
}

const server = createStaticServer(null, serverRequests);
let cfHeadersServer = null;

try {
  for (let index = 1; index <= 4; index += 1) {
    const filePath = path.join(temporaryDirectory, `first-load-${index}.xlsx`);
    await createFixture(filePath, index);
    fixturePaths.push(filePath);
  }
  const directBiffXlsPath = await createBiffFixture(temporaryDirectory);
  const cfHeadersRules = parseAndValidateCfHeaders(await fs.readFile(path.join(distributionRoot, "_headers"), "utf8"));
  cfHeadersServer = createStaticServer(cfHeadersRules);

  await Promise.all([
    new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    }),
    new Promise((resolve, reject) => {
      cfHeadersServer.once("error", reject);
      cfHeadersServer.listen(0, "127.0.0.1", resolve);
    }),
  ]);
  const address = server.address();
  const cfAddress = cfHeadersServer.address();
  if (!address || typeof address === "string" || !cfAddress || typeof cfAddress === "string") {
    throw new Error("Static test servers did not expose TCP ports.");
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const cfBaseUrl = `http://127.0.0.1:${cfAddress.port}`;
  const fallbackResponse = await fetch(`${baseUrl}/production-fallback-check/`);
  const fallbackProbe = {
    status: fallbackResponse.status,
    body: await fallbackResponse.text(),
    coep: fallbackResponse.headers.get("cross-origin-embedder-policy") || "",
    coop: fallbackResponse.headers.get("cross-origin-opener-policy") || "",
    corp: fallbackResponse.headers.get("cross-origin-resource-policy") || "",
  };
  if (fallbackProbe.status !== 404 || !fallbackProbe.body.includes('name="robots" content="noindex, nofollow"')
    || fallbackProbe.coep || fallbackProbe.coop || fallbackProbe.corp) {
    throw new Error(`The headerless GitHub Pages-style 404 fallback is incomplete: ${JSON.stringify(fallbackProbe)}`);
  }

  const browser = await puppeteer.launch({
    executablePath: "/usr/bin/google-chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(60_000);
    // The later video navigation deliberately leaves four inspected inputs.
    page.on("dialog", async (dialog) => { console.log(`First-load navigation dialog: ${dialog.type()}`); await dialog.accept(); });
    const responseTrace = [];
    const requestFailures = [];
    const pageErrors = [];

    await page.evaluateOnNewDocument(() => {
      const snapshot = (event) => {
        const timeline = JSON.parse(localStorage.getItem("worklazy_xls_coi_timeline") || "[]");
        timeline.push({
          event,
          href: location.href,
          isolated: window.crossOriginIsolated,
          controller: navigator.serviceWorker?.controller?.scriptURL || "",
          time: Date.now(),
        });
        localStorage.setItem("worklazy_xls_coi_timeline", JSON.stringify(timeline.slice(-80)));
      };
      snapshot("document-start");
      document.addEventListener("DOMContentLoaded", () => snapshot("dom-content-loaded"), { once: true });
      window.addEventListener("load", () => snapshot("load"), { once: true });
      navigator.serviceWorker?.addEventListener("controllerchange", () => snapshot("controller-change"));
    });
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("requestfailed", (request) => requestFailures.push({
      url: request.url(),
      resourceType: request.resourceType(),
      error: request.failure()?.errorText || "unknown",
    }));
    page.on("response", (response) => {
      const responseUrl = new URL(response.url());
      if (response.request().isNavigationRequest()
        || responseUrl.pathname.endsWith("service-worker.js")
        || responseUrl.pathname.endsWith("coi-serviceworker.js")
        || /\/assets\/excel\.worker-[^/]+\.js$/.test(responseUrl.pathname)) {
        const headers = response.headers();
        responseTrace.push({
          url: response.url(),
          resourceType: response.request().resourceType(),
          status: response.status(),
          fromServiceWorker: response.fromServiceWorker(),
          coep: headers["cross-origin-embedder-policy"] || "",
          coop: headers["cross-origin-opener-policy"] || "",
          corp: headers["cross-origin-resource-policy"] || "",
        });
      }
    });

    await page.goto(`${baseUrl}/ko/tools/excel-merger/`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-ui-part="toggle-switch"][aria-label="XLS 수식 보존"]');
    await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith("/service-worker.js"));

    await Promise.all([
      page.waitForNavigation({ waitUntil: "domcontentloaded" }),
      page.click('[data-ui-part="toggle-switch"][aria-label="XLS 수식 보존"]'),
    ]);
    await page.waitForFunction(() => location.pathname === "/ko/tools/excel-merger/xls-preserve/");
    await page.waitForSelector('input[type="file"]');
    const firstEntry = await browserState(page);

    await (await page.$('input[type="file"]')).uploadFile(...fixturePaths);
    await page.waitForFunction(() => {
      const cards = [...document.querySelectorAll("[data-testid=excel-file-item]")];
      return cards.length === 4 && cards.every((card) => !card.querySelector("[data-testid=excel-file-status][data-state=checking]"));
    });
    const firstAttempt = await inspectionState(page);
    let afterManualReload = null;

    if (firstAttempt.ready !== 4) {
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForSelector('input[type="file"]');
      await (await page.$('input[type="file"]')).uploadFile(...fixturePaths);
      await page.waitForFunction(() => {
        const cards = [...document.querySelectorAll("[data-testid=excel-file-item]")];
        return cards.length === 4 && cards.every((card) => !card.querySelector("[data-testid=excel-file-status][data-state=checking]"));
      });
      afterManualReload = {
        browser: await browserState(page),
        inspection: await inspectionState(page),
      };
    }

    let videoState = null;
    let directEntry = null;
    if (firstAttempt.ready === 4) {
      const videoResponse = await page.goto(`${baseUrl}/ko/tools/video-studio/`, { waitUntil: "domcontentloaded" });
      if (VIDEO_STUDIO_PUBLIC) {
        await page.waitForSelector(".video-studio-page input[type=file]");
        videoState = {
          status: videoResponse?.status(),
          editorPresent: await page.$(".video-studio-page") !== null,
          isolationMarker: await page.$('meta[name="worklazy-video-isolation"]') !== null,
          coiWorker: await page.evaluate(() => Boolean(navigator.serviceWorker?.controller?.scriptURL?.endsWith("/tools/video-studio/coi-serviceworker.js"))),
        };
      } else {
        await page.waitForSelector('.tool-page[role="status"]');
        videoState = {
          status: videoResponse?.status(),
          editorPresent: await page.$(".video-studio-page") !== null,
          message: await page.$eval('.tool-page[role="status"] h1', (element) => element.textContent),
        };
      }

      const directContext = await browser.createBrowserContext();
      try {
        const directPage = await directContext.newPage();
        directPage.setDefaultTimeout(60_000);
        const requestOffset = serverRequests.length;
        await directPage.goto(`${baseUrl}/en/tools/excel-merger/xls-preserve/?formula=1&format=0`, { waitUntil: "domcontentloaded" });
        await directPage.waitForFunction(() => window.crossOriginIsolated === true
          && navigator.serviceWorker.controller?.scriptURL.endsWith("/coi-serviceworker.js"));
        await directPage.waitForSelector('input[type="file"]');
        directEntry = {
          browser: await browserState(directPage),
          documentRequests: serverRequests.slice(requestOffset).filter((item) => item.pathname === "/en/tools/excel-merger/xls-preserve/"),
        };
      } finally {
        await directContext.close();
      }
    }

    const directBiffHeaderless = await verifyDirectBiffConversion(browser, baseUrl, directBiffXlsPath, true);
    const directBiffCfHeaders = await verifyDirectBiffConversion(browser, cfBaseUrl, directBiffXlsPath, false);

    const timeline = await page.evaluate(() => JSON.parse(localStorage.getItem("worklazy_xls_coi_timeline") || "[]"));
    const evidence = {
      fallbackProbe: { ...fallbackProbe, body: "404.html" },
      firstEntry,
      firstAttempt,
      afterManualReload,
      videoState,
      directEntry,
      directBiffHeaderless,
      directBiffCfHeaders,
      serverRequests: serverRequests.filter((item) => item.pathname.includes("xls-preserve") || item.pathname.includes("excel.worker") || item.pathname.includes("video-studio")),
      responseTrace,
      requestFailures,
      pageErrors,
      timeline,
    };
    console.log(`XLS first-load evidence: ${JSON.stringify(evidence, null, 2)}`);

    if (firstEntry.path !== "/ko/tools/excel-merger/xls-preserve/" || firstEntry.status !== "noindex, nofollow") {
      throw new Error(`The generated XLS preservation document was not served: ${JSON.stringify(firstEntry)}`);
    }
    if (firstAttempt.ready !== 4 || firstAttempt.errors.length || firstAttempt.banner) {
      throw new Error(`XLS files did not pass inspection on the first entry without a manual reload: ${JSON.stringify(evidence)}`);
    }
    if (VIDEO_STUDIO_PUBLIC) {
      if (videoState?.status !== 200 || !videoState.editorPresent || videoState.isolationMarker || videoState.coiWorker) {
        throw new Error(`The published video route is not using the standard public contract: ${JSON.stringify(videoState)}`);
      }
    } else if (videoState?.status !== 404 || videoState.editorPresent
      || !videoState.message?.includes("현재 제공하지 않는 도구")) {
      throw new Error(`The unpublished video route unexpectedly exposed its editor: ${JSON.stringify(videoState)}`);
    }
    if (!directEntry?.browser.isolated
      || !directEntry.browser.controller.endsWith("/coi-serviceworker.js")
      || directEntry.documentRequests.length !== 2) {
      throw new Error(`Direct XLS preservation entry did not recover with exactly one automatic reload: ${JSON.stringify(directEntry)}`);
    }
    if (requestFailures.length || pageErrors.length) {
      throw new Error(`XLS first-load browser errors: ${JSON.stringify({ requestFailures, pageErrors })}`);
    }
    console.log("XLS preservation first-load smoke passed: four synthetic workbooks and direct-entry BIFF8 XLS conversion verified on both headerless and _headers servers.");
  } finally {
    await browser.close();
  }
} finally {
  await new Promise((resolve) => server.close(resolve));
  if (cfHeadersServer) await new Promise((resolve) => cfHeadersServer.close(resolve));
  await fs.rm(temporaryDirectory, { recursive: true, force: true });
}

async function verifyDirectBiffConversion(browser, targetBaseUrl, xlsFilePath, expectVendorServiceWorker) {
  const context = await browser.createBrowserContext();
  try {
    const directPage = await context.newPage();
    directPage.setDefaultTimeout(180_000);
    const pageErrors = [];
    directPage.on("pageerror", (error) => pageErrors.push(error.message));

    await directPage.goto(`${targetBaseUrl}/en/tools/excel-merger/xls-preserve/?formula=1&format=1`, { waitUntil: "domcontentloaded" });
    await directPage.waitForFunction(() => window.crossOriginIsolated === true
      && navigator.serviceWorker.controller?.scriptURL.endsWith("/coi-serviceworker.js"));
    await directPage.waitForSelector('input[type="file"]');

    await (await directPage.$('input[type="file"]')).uploadFile(xlsFilePath);
    await directPage.waitForFunction(() => {
      const cards = [...document.querySelectorAll("[data-testid=excel-file-item]")];
      return cards.length === 1 && !cards[0].querySelector("[data-testid=excel-file-status][data-state=checking]");
    }, { timeout: 180_000 });

    const inspection = await inspectionState(directPage);
    const browserSnapshot = await browserState(directPage);
    const vendorSwActive = await directPage.evaluate(async () => {
      const registrations = await navigator.serviceWorker.getRegistrations();
      return registrations.some((reg) => reg.scope.endsWith("/vendor/") && reg.active?.state === "activated");
    });

    if (inspection.ready !== 1
      || inspection.errors.length > 0
      || inspection.banner
      || pageErrors.length > 0
      || !browserSnapshot.controller.endsWith("/en/tools/excel-merger/xls-preserve/coi-serviceworker.js")
      || vendorSwActive !== expectVendorServiceWorker) {
      throw new Error(`Direct-entry BIFF8 XLS conversion failed on ${targetBaseUrl}: ${JSON.stringify({
        expectVendorServiceWorker,
        vendorSwActive,
        inspection,
        browserSnapshot,
        pageErrors,
      })}`);
    }
    return { targetBaseUrl, vendorSwActive, inspection, controller: browserSnapshot.controller };
  } finally {
    await context.close();
  }
}

async function isFile(filePath) {
  try {
    return (await fs.stat(filePath)).isFile();
  } catch {
    return false;
  }
}

function contentType(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  return {
    ".css": "text/css; charset=utf-8",
    ".gz": "application/gzip",
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".ttf": "font/ttf",
    ".wasm": "application/wasm",
  }[extension] || "application/octet-stream";
}

async function createFixture(filePath, index) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(`Sheet ${index}`);
  sheet.getCell("A1").value = index;
  sheet.getCell("A2").value = index + 1;
  sheet.getCell("A3").value = { formula: "SUM(A1:A2)", result: index * 2 + 1 };
  await workbook.xlsx.writeFile(filePath);
}

async function createBiffFixture(directory) {
  const xlsxPath = path.join(directory, "direct-biff.xlsx");
  const profileDir = path.join(directory, "libreoffice-profile");
  await fs.mkdir(profileDir, { recursive: true });
  await createFixture(xlsxPath, 7);
  await run("/usr/bin/libreoffice", [
    "--headless",
    `-env:UserInstallation=${pathToFileURL(profileDir).href}`,
    "--convert-to",
    "xls:MS Excel 97",
    "--outdir",
    directory,
    xlsxPath,
  ], { timeout: 60_000 });
  return path.join(directory, "direct-biff.xls");
}

async function browserState(page) {
  return page.evaluate(() => ({
    path: location.pathname,
    isolated: crossOriginIsolated,
    sharedArrayBuffer: typeof SharedArrayBuffer !== "undefined",
    controller: navigator.serviceWorker.controller?.scriptURL || "",
    marker: Boolean(document.querySelector('meta[name="worklazy-excel-preserve-isolation"]')),
    status: document.querySelector('meta[name="robots"]')?.content || "",
  }));
}

async function inspectionState(page) {
  return page.evaluate(() => ({
    ready: document.querySelectorAll("[data-testid=excel-file-item] [data-testid=excel-file-status][data-state=ready]").length,
    errors: [...document.querySelectorAll("[data-testid=excel-file-item] [data-testid=excel-file-error]")].map((item) => item.textContent || ""),
    banner: document.querySelector(":is(.error-banner,[data-testid=excel-merge-error])")?.textContent || "",
  }));
}
