import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import PptxGenJS from "pptxgenjs";
import { chromium } from "playwright";
import {
  parseAndValidateCfHeaders,
  resolveCfHeadersForUrl,
} from "../scripts/check-cf-pages-limits.mjs";

const projectRoot = path.resolve(import.meta.dirname, "..");
const distRoot = path.join(projectRoot, "dist");
const CJK = /[\u4e00-\u9fff]/;
const HANGUL = /[가-힣]/;
const ONE_PIXEL_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function contentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return ({
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".wasm": "application/wasm",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".ico": "image/x-icon",
    ".ttf": "font/ttf",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".txt": "text/plain; charset=utf-8",
    ".xml": "application/xml; charset=utf-8",
  })[ext] || "application/octet-stream";
}

async function startStaticServer({ useCfHeaders = true } = {}) {
  let cfRules = [];
  if (useCfHeaders) {
    const headersPath = await fs.stat(path.join(distRoot, "_headers")).then(
      () => path.join(distRoot, "_headers"),
      () => path.join(projectRoot, "public", "_headers"),
    );
    cfRules = parseAndValidateCfHeaders(await fs.readFile(headersPath, "utf8"));
  }
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const parsed = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = decodeURIComponent(parsed.pathname);
    const cfHeaders = useCfHeaders ? Object.fromEntries(resolveCfHeadersForUrl(pathname, cfRules)) : {};
    const baseHeaders = {
      ...cfHeaders,
      "cache-control": "no-store",
    };
    const isHead = req.method === "HEAD";
    try {
      let target = path.resolve(distRoot, `.${pathname}`);
      if (!target.startsWith(`${distRoot}${path.sep}`) && target !== distRoot) {
        requests.push({ pathname, method: req.method, status: 403, bytes: 0 });
        res.writeHead(403, baseHeaders);
        if (isHead) {
          res.end();
          return;
        }
        res.end("Forbidden");
        return;
      }
      let stat = await fs.stat(target).catch(() => null);
      if (stat?.isDirectory()) {
        if (!pathname.endsWith("/")) {
          const location = `${pathname}/${parsed.search}`;
          requests.push({ pathname, method: req.method, status: 308, location, bytes: 0 });
          res.writeHead(308, { ...baseHeaders, location });
          res.end();
          return;
        }
        target = path.join(target, "index.html");
        stat = await fs.stat(target).catch(() => null);
      }
      if (!stat?.isFile()) {
        requests.push({ pathname, method: req.method, status: 404, bytes: 0 });
        res.writeHead(404, { ...baseHeaders, "content-type": "text/plain; charset=utf-8" });
        if (isHead) {
          res.end();
          return;
        }
        res.end("Not Found");
        return;
      }
      if (isHead) {
        requests.push({ pathname, method: "HEAD", status: 200, bytes: 0, csp: Boolean(baseHeaders["content-security-policy"]) });
        res.writeHead(200, {
          ...baseHeaders,
          "content-type": contentType(target),
          "content-length": stat.size,
        });
        res.end();
        return;
      }
      const body = await fs.readFile(target);
      requests.push({ pathname, method: req.method, status: 200, bytes: body.length, csp: Boolean(baseHeaders["content-security-policy"]) });
      res.writeHead(200, {
        ...baseHeaders,
        "content-type": contentType(target),
        "content-length": body.length,
      });
      res.end(body);
    } catch (error) {
      requests.push({ pathname, method: req.method, status: 500, error: String(error), bytes: 0 });
      res.writeHead(500, baseHeaders);
      if (isHead) {
        res.end();
        return;
      }
      res.end("Internal Server Error");
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    }),
  };
}

async function createDocxBuffer(marker) {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`);
  zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`);
  zip.file("word/_rels/document.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`);
  zip.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>${marker}</w:t></w:r></w:p>
    <w:p><w:r><w:t>워크레이지 한글 본문 검증 문단입니다. 가나다라마바사 12345.</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>`);
  return zip.generateAsync({ type: "nodebuffer" });
}

async function createXlsxBuffer(marker) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("요약");
  sheet.addRow(["항목", "금액", "비고"]);
  sheet.addRow([marker, 125000, "정상"]);
  sheet.addRow(["한글항목", 375000, "확인"]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

async function createLargeXlsxBuffer(rowCount = 5000, colCount = 10) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("대용량시트");
  for (let r = 1; r <= rowCount; r += 1) {
    const row = new Array(colCount);
    for (let c = 0; c < colCount; c += 1) {
      row[c] = c === 0 ? `ROW_${r}` : r * 100 + c;
    }
    sheet.addRow(row);
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

async function createTextCoercionXlsxBuffer() {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("형변환검증");
  sheet.getCell("A1").value = "123";
  sheet.getCell("A2").value = "77";
  sheet.getCell("A3").value = "2026-01-15";
  sheet.getCell("A4").value = "25%";
  sheet.getCell("A5").value = "TRUE";
  sheet.getCell("B1").value = { formula: "SUM(A1:A2)", result: 0 };
  sheet.getCell("C1").value = 50;
  sheet.getCell("D1").value = { formula: "SUM(C1:C1)", result: 50 };
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

async function createFormattedDateTimeXlsxBuffer() {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("날짜시간보존");
  sheet.getCell("A1").value = new Date(Date.UTC(2026, 0, 15));
  sheet.getCell("A1").numFmt = 'yyyy"년" m"월" d"일"';
  sheet.getCell("B1").value = { formula: "A1+1", result: new Date(Date.UTC(2026, 0, 16)) };
  sheet.getCell("B1").numFmt = 'yyyy"년" m"월" d"일"';
  sheet.getCell("A2").value = new Date(Date.UTC(2026, 0, 15));
  sheet.getCell("A2").numFmt = "yyyy. m. d.";
  sheet.getCell("B2").value = { formula: "A2+1", result: new Date(Date.UTC(2026, 0, 16)) };
  sheet.getCell("B2").numFmt = "yyyy. m. d.";
  sheet.getCell("A3").value = new Date(Date.UTC(2026, 0, 15, 14, 30, 0));
  sheet.getCell("A3").numFmt = "h:mm AM/PM";
  sheet.getCell("B3").value = { formula: "A3+1", result: new Date(Date.UTC(2026, 0, 16, 14, 30, 0)) };
  sheet.getCell("B3").numFmt = "h:mm AM/PM";
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

async function createLossyXlsxBuffer() {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("보고서");
  sheet.pageSetup.orientation = "landscape";
  sheet.autoFilter = "A1:B2";
  sheet.addRow(["구분", "상태"]);
  sheet.addRow(["항목A", "승인"]);
  sheet.getCell("A1").note = "검토 메모";
  sheet.getCell("B2").dataValidation = {
    type: "list",
    allowBlank: true,
    formulae: ['"승인,대기"'],
  };
  const imageId = workbook.addImage({ base64: ONE_PIXEL_PNG_BASE64, extension: "png" });
  sheet.addImage(imageId, "C1:D2");
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

async function createPptxBuffer(marker) {
  const pptx = new PptxGenJS();
  const slide = pptx.addSlide();
  slide.addText(marker, { x: 0.8, y: 0.8, w: 8.4, h: 1.2, fontSize: 28, bold: true, color: "1E293B" });
  slide.addText("한글 프레젠테이션 렌더링 검증 본문 2026", { x: 0.8, y: 2.3, w: 8.4, h: 1.0, fontSize: 18, color: "334155" });
  return Buffer.from(await pptx.write({ outputType: "nodebuffer" }));
}

async function createChartPptxBuffer(seriesName) {
  const pptx = new PptxGenJS();
  const slide = pptx.addSlide();
  slide.addChart(
    pptx.ChartType.bar,
    [{ name: seriesName, labels: ["1분기", "2분기"], values: [120, 180] }],
    { x: 0.8, y: 0.8, w: 7.5, h: 4.2 },
  );
  return Buffer.from(await pptx.write({ outputType: "nodebuffer" }));
}

async function createTablePptxBuffer() {
  const pptx = new PptxGenJS();
  const slide = pptx.addSlide();
  slide.addTable(
    [
      ["구분", "수량"],
      ["품목A", "15"],
    ],
    { x: 0.8, y: 0.8, w: 6.5, h: 2.2 },
  );
  return Buffer.from(await pptx.write({ outputType: "nodebuffer" }));
}

function createCsvBuffer(marker) {
  return Buffer.from(`항목,금액,비고\n${marker},125000,정상\n한글항목,375000,확인\n`, "utf8");
}

function createLargeCsvBuffer(totalRows = 12500) {
  const lines = ["번호,코드,금액"];
  for (let row = 2; row <= totalRows; row += 1) {
    lines.push(`${row - 1},ITEM_${row},${row * 10}`);
  }
  return Buffer.from(`${lines.join("\n")}\n`, "utf8");
}

function createCp949KoreanCsvBuffer() {
  // Exact CP949 bytes for: "사번,이름\n00123,홍길동\n01012345678,김철수"
  return Buffer.from(
    "bbe7b9f82cc0ccb8a70a30303132332cc8abb1e6b5bf0a30313031323334353637382cb1e8c3b6bcf6",
    "hex",
  );
}

async function readDownload(download) {
  const stream = await download.createReadStream();
  assert.ok(stream, "download stream missing");
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function extractZipXmlText(bytes, { includeNestedOoxml = false, excludeThemeFonts = false } = {}) {
  const zip = await JSZip.loadAsync(bytes);
  let xmlText = "";
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    if (excludeThemeFonts && /(?:^|\/)theme\/theme\d+\.xml$/i.test(name)) continue;
    if (name.endsWith(".xml") || name.endsWith(".rels")) {
      xmlText += `\n${await entry.async("string")}`;
    } else if (includeNestedOoxml && name.endsWith(".xlsx")) {
      const nestedBytes = await entry.async("nodebuffer");
      xmlText += `\n${await extractZipXmlText(nestedBytes, { includeNestedOoxml: false, excludeThemeFonts })}`;
    }
  }
  return xmlText;
}

async function extractPptxSlidePlainText(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  let text = "";
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    if (/^ppt\/slides\/slide\d+\.xml$/i.test(name)) {
      const xml = await entry.async("string");
      text += `\n${xml.replace(/<[^>]+>/g, "")}`;
    }
  }
  return text;
}

async function readStorage(page) {
  return page.evaluate(async () => {
    const localStorageKeys = [];
    for (let i = 0; i < localStorage.length; i += 1) localStorageKeys.push(localStorage.key(i));
    const sessionStorageKeys = [];
    for (let i = 0; i < sessionStorage.length; i += 1) sessionStorageKeys.push(sessionStorage.key(i));
    const databases = typeof indexedDB !== "undefined" && typeof indexedDB.databases === "function"
      ? (await indexedDB.databases()).map((item) => item.name).filter(Boolean).sort()
      : [];
    let handoffRecords = 0;
    if (databases.includes("worklazy-office-handoff")) {
      handoffRecords = await new Promise((resolve) => {
        const request = indexedDB.open("worklazy-office-handoff");
        request.onerror = () => resolve(-1);
        request.onsuccess = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains("records")) { db.close(); resolve(0); return; }
          const tx = db.transaction("records", "readonly");
          const count = tx.objectStore("records").count();
          count.onsuccess = () => { db.close(); resolve(count.result); };
          count.onerror = () => { db.close(); resolve(-1); };
        };
      });
    }
    return { localStorageKeys: localStorageKeys.sort(), sessionStorageKeys: sessionStorageKeys.sort(), databases, handoffRecords };
  });
}

async function createSession(
  browser,
  server,
  {
    viewport = { width: 1440, height: 900 },
    hasTouch = false,
    locale = "ko-KR",
    ignoreSimulatedZetaFailure = false,
  } = {},
) {
  const context = await browser.newContext({ locale, viewport, hasTouch, acceptDownloads: true });
  const externalRequests = [];
  const localRequests = [];
  const redirects = [];
  const errorResponses = [];
  const consoleErrors = [];
  const pageErrors = [];
  const vendorFrameHeaders = [];
  await context.route("**/*", async (route) => {
    const req = route.request();
    const url = req.url();
    if (url.startsWith(server.url) || url.startsWith("data:") || url.startsWith("blob:")) {
      if (url.startsWith(server.url)) localRequests.push(url.slice(server.url.length));
      return route.continue();
    }
    externalRequests.push({ url, method: req.method(), resourceType: req.resourceType() });
    return route.abort();
  });
  const page = await context.newPage();
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    if (ignoreSimulatedZetaFailure && /Failed to load resource: the server responded with a status of 503/i.test(text)) {
      return;
    }
    consoleErrors.push(text);
  });
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  page.on("response", (response) => {
    const url = response.url();
    if (!url.startsWith(server.url)) return;
    const status = response.status();
    const relative = url.slice(server.url.length);
    if (status >= 300 && status < 400) redirects.push({ url: relative, status });
    if (status >= 400) {
      if (ignoreSimulatedZetaFailure && relative.includes("/vendor/zetaoffice/") && status === 503) {
        return;
      }
      errorResponses.push({ url: relative, status });
    }
    if (relative.startsWith("/vendor/office-fast/") || relative.startsWith("/vendor/pptist/")) {
      const headers = response.headers();
      vendorFrameHeaders.push({
        url: relative,
        csp: headers["content-security-policy"] || "",
        corp: headers["cross-origin-resource-policy"] || "",
        coep: headers["cross-origin-embedder-policy"] || "",
        xfo: headers["x-frame-options"] || "",
      });
    }
  });
  return { context, page, externalRequests, localRequests, redirects, errorResponses, consoleErrors, pageErrors, vendorFrameHeaders };
}

function assertCleanEnvironment(
  session,
  label,
  { allowZetaOffice = false, expectHttpVendorHeaders = true } = {},
) {
  assert.deepEqual(session.externalRequests, [], `${label}: external requests: ${JSON.stringify(session.externalRequests)}`);
  assert.deepEqual(session.consoleErrors, [], `${label}: console errors: ${JSON.stringify(session.consoleErrors)}`);
  assert.deepEqual(session.pageErrors, [], `${label}: page errors: ${JSON.stringify(session.pageErrors)}`);
  assert.deepEqual(session.errorResponses, [], `${label}: HTTP errors: ${JSON.stringify(session.errorResponses)}`);
  assert.deepEqual(session.redirects, [], `${label}: redirects: ${JSON.stringify(session.redirects)}`);
  if (!allowZetaOffice) {
    assert.equal(
      session.localRequests.filter((url) => url.includes("/vendor/zetaoffice/")).length,
      0,
      `${label}: ZetaOffice must not be requested`,
    );
  }
  if (expectHttpVendorHeaders) {
    for (const item of session.vendorFrameHeaders) {
      assert.match(item.csp, /default-src 'self'.*frame-ancestors 'self'/, `${label}: missing HTTP CSP on ${item.url}`);
      assert.equal(item.corp, "same-origin", `${label}: missing CORP on ${item.url}`);
      assert.equal(item.coep, "require-corp", `${label}: missing COEP on ${item.url}`);
      assert.equal(item.xfo, "SAMEORIGIN", `${label}: missing X-Frame-Options on ${item.url}`);
    }
  }
}

async function waitForTrack1Ready(page, expectedPath, label) {
  await page.waitForURL((url) => url.pathname === expectedPath, { timeout: 45_000 });
  await page.locator('[data-tool-page="office-editor-app"]').waitFor({ timeout: 45_000 });
  await page.locator('[data-testid="office-track1-frame"]').waitFor({ timeout: 45_000 });
  await page.waitForFunction(() => {
    const save = document.querySelector('[data-testid="office-save"]');
    return Boolean(save && !save.disabled);
  }, null, { timeout: 60_000 });
  const url = page.url();
  const parsed = new URL(url);
  assert.equal(parsed.search, "", `${label}: URL must not have query data`);
  assert.equal(parsed.hash, "", `${label}: URL must not have hash data`);
  assert.ok(!parsed.pathname.includes("."), `${label}: file name must not appear in URL`);
}

function frameFor(page) {
  const handle = page.locator('[data-testid="office-track1-frame"]').elementHandle();
  return handle.then((element) => element.contentFrame());
}

async function auditCjkDom(frame) {
  return frame.evaluate(() => {
    const cjk = /[\u4e00-\u9fff]/;
    const hits = [];
    if (cjk.test(document.title)) hits.push({ kind: "title", text: document.title });
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (parent && parent.closest("script, style, noscript")) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let node = walker.nextNode();
    while (node) {
      const text = node.nodeValue || "";
      if (cjk.test(text)) hits.push({ kind: "text", text: text.trim().slice(0, 120) });
      node = walker.nextNode();
    }
    for (const element of document.querySelectorAll("*")) {
      for (const name of ["title", "placeholder", "aria-label", "data-label", "data-placeholder", "data-range", "data-tooltip"]) {
        const value = element.getAttribute(name) || "";
        if (cjk.test(value)) hits.push({ kind: name, text: value.slice(0, 120) });
      }
    }
    return hits;
  });
}

async function startTrack1Flow(session, server, { source, fileName, mimeType, buffer, language = "ko" }) {
  const { page } = session;
  await page.goto(`${server.url}/${language}/tools/office-editor/`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-tool-page="office-editor"][data-ad-content-ready="true"]').waitFor({ timeout: 30_000 });
  const beforeStorage = await readStorage(page);
  if (source === "blank") {
    await page.locator(`[data-testid="office-new-${fileName}"]`).click();
  } else {
    await page.locator('[data-testid="office-landing-drop"] input[type="file"]').setInputFiles({ name: fileName, mimeType, buffer });
  }
  return beforeStorage;
}

async function editSheetFormulaBar(page, frame, text) {
  const formulaBar = frame.locator(".ic-formula-bar-editor-wrapper").first();
  await formulaBar.click();
  await formulaBar.locator("input, textarea").first().evaluate((element) => element.select());
  await page.keyboard.insertText(text);
  await page.keyboard.press("Enter");
}

function parseSheetCellAddress(address) {
  const match = /^([A-Z]+)(\d+)$/.exec((address || "").trim());
  assert.ok(match, `unexpected sheet cell address: ${address}`);
  let col = 0;
  for (const ch of match[1]) {
    col = col * 26 + (ch.charCodeAt(0) - 64);
  }
  return { col, row: Number(match[2]) };
}

async function navigateSheetToCell(page, frame, targetAddress) {
  const target = parseSheetCellAddress(targetAddress);
  const hasContainerFocus = await frame.evaluate(
    () => document.hasFocus() && Boolean(document.activeElement?.classList?.contains("ic-workbook-container")),
  );
  if (!hasContainerFocus) {
    await frame.locator(".sheet-host canvas, .sheet-host").first().click({ position: { x: 120, y: 120 } });
  }
  const addressLocator = frame.locator(".ic-formula-bar-address").first();
  await addressLocator.waitFor({ state: "visible", timeout: 10_000 });
  for (let step = 0; step < 40; step += 1) {
    const currentText = ((await addressLocator.textContent()) || "").trim();
    if (currentText === targetAddress) return;
    const current = parseSheetCellAddress(currentText);
    if (current.col < target.col) {
      await page.keyboard.press("ArrowRight");
    } else if (current.col > target.col) {
      await page.keyboard.press("ArrowLeft");
    } else if (current.row < target.row) {
      await page.keyboard.press("ArrowDown");
    } else if (current.row > target.row) {
      await page.keyboard.press("ArrowUp");
    }
  }
  const finalText = ((await addressLocator.textContent()) || "").trim();
  assert.equal(finalText, targetAddress, `failed to navigate sheet to ${targetAddress}`);
}

async function verifyUnsavedGuardBlocksLeave(page, expectedPathname, label) {
  await page.locator('[data-testid="office-app-toolbar"] a').first().click();
  const stayButton = page.locator('[data-testid="unsaved-stay"]');
  await stayButton.waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(new URL(page.url()).pathname, expectedPathname, `${label}: dirty navigation must be blocked by unsaved guard`);
  await stayButton.click();
  await stayButton.waitFor({ state: "hidden", timeout: 10_000 });
}

async function runSmoke() {
  const server = await startStaticServer({ useCfHeaders: true });
  const plainServer = await startStaticServer({ useCfHeaders: false });
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_EXECUTABLE || "/usr/bin/google-chrome",
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--enable-unsafe-swiftshader"],
  });
  const summary = { timestamp: new Date().toISOString() };
  try {
    // 1. Introduction page honesty and ad eligibility.
    {
      const session = await createSession(browser, server);
      try {
        const headCheck = await fetch(`${server.url}/ko/tools/office-editor/`, { method: "HEAD" });
        assert.equal(headCheck.status, 200, "HEAD request must return 200");
        assert.equal(headCheck.headers.get("cross-origin-embedder-policy"), null, "intro page must not have injected COEP");
        assert.equal((await headCheck.text()).length, 0, "HEAD response body must be empty");

        await session.page.goto(`${server.url}/ko/tools/office-editor/`, { waitUntil: "domcontentloaded" });
        await session.page.locator('[data-tool-page="office-editor"][data-ad-content-ready="true"]').waitFor({ timeout: 30_000 });
        const intro = await session.page.evaluate(() => {
          const fast = document.querySelector('[data-testid="office-format-fast"]')?.textContent || "";
          const legacy = document.querySelector('[data-testid="office-format-legacy"]')?.textContent || "";
          const body = document.body.innerText;
          return {
            fast, legacy, body,
            formatGrid: Boolean(document.querySelector('[data-testid="office-format-grid"]')),
            startPanel: Boolean(document.querySelector('[data-testid="office-start-panel"]')),
            drop: Boolean(document.querySelector('[data-testid="office-landing-drop"]')),
            markdown: Boolean(document.querySelector('[data-testid="office-to-markdown-link"]')),
            blankButtons: ["docx", "xlsx", "pptx"].every((ext) => Boolean(document.querySelector(`[data-testid="office-new-${ext}"]`))),
          };
        });
        assert.equal(intro.formatGrid, true, "format support grid missing");
        assert.equal(intro.startPanel, true, "start panel missing");
        assert.equal(intro.drop, true, "intro drop zone missing");
        assert.equal(intro.markdown, true, "markdown link missing");
        assert.equal(intro.blankButtons, true, "blank document buttons missing");
        for (const format of [".docx", ".xlsx", ".csv", ".pptx"]) {
          assert.ok(intro.fast.includes(format), `fast support card missing ${format}`);
        }
        for (const format of [".doc", ".odt", ".xls", ".ods", ".ppt", ".odp"]) {
          assert.ok(intro.legacy.includes(format), `legacy support card missing ${format}`);
        }
        assert.ok(!intro.fast.includes("원본 형식으로 저장합니다"), "fast support card must not unconditionally promise full original preservation");
        for (const requiredDetail of ["머리글", "메모", "변경 추적", "유효성 검사", "자동 필터", "인쇄 설정", "CP949", "SmartArt"]) {
          assert.ok(intro.fast.includes(requiredDetail), `fast support card must honestly describe "${requiredDetail}"`);
        }
        assert.ok(intro.fast.includes("PC") && intro.fast.includes("모바일"), "fast support scope must mention PC and mobile");
        assert.ok(intro.legacy.includes("PC"), "legacy support scope must mention PC");
        for (const forbidden of ["IronCalc", "docx-editor", "Rust WASM", "1초대", "300ms"]) {
          assert.ok(!intro.body.includes(forbidden), `intro page must not expose "${forbidden}"`);
        }
        assert.deepEqual(intro.body.match(/[\u4e00-\u9fff]/g) || [], [], "intro page must not contain Chinese UI text");
        assertCleanEnvironment(session, "intro");
        summary.intro = { adReady: true, formats: true, honestScope: true, hiddenInternals: true };
        console.log("PASS intro page honesty");
      } finally {
        await session.context.close();
      }
    }

    // 2. Direct app entry on _headers server must isolate via COI SW and not auto-download ZetaOffice.
    {
      const session = await createSession(browser, server);
      try {
        await session.page.goto(`${server.url}/ko/tools/office-editor/app/`, { waitUntil: "domcontentloaded" });
        await session.page.waitForFunction(() => window.crossOriginIsolated === true, null, { timeout: 30_000 });
        await session.page.locator('[data-testid="office-app-landing"]').waitFor({ timeout: 30_000 });
        for (const ext of ["docx", "xlsx", "pptx"]) {
          assert.ok(await session.page.locator(`[data-testid="office-app-new-${ext}"]`).isVisible(), `direct entry blank ${ext} missing`);
        }
        assert.ok(
          await session.page.locator('[data-testid="office-app-dropzone"] input[type="file"]').isVisible() ||
            await session.page.locator('[data-testid="office-app-dropzone"] input[type="file"]').count() === 1,
          "direct entry dropzone missing",
        );
        await session.page.waitForTimeout(400);
        assertCleanEnvironment(session, "direct entry");
        summary.directEntry = { noDownload: true, crossOriginIsolated: true };
        console.log("PASS direct entry landing");
      } finally {
        await session.context.close();
      }
    }

    // 3. Blank document buttons from the introduction open Track 1 immediately under real dist/_headers.
    const blankCases = [
      { format: "docx", path: "/vendor/office-fast/1.0.0/docx/?lang=ko", name: "새 워드 문서.docx" },
      { format: "xlsx", path: "/vendor/office-fast/1.0.0/sheet/?lang=ko", name: "새 엑셀 시트.xlsx" },
      { format: "pptx", path: "/vendor/pptist/2.0.0/?lang=ko", name: "새 프레젠테이션.pptx" },
    ];
    for (const blank of blankCases) {
      const session = await createSession(browser, server);
      try {
        const beforeStorage = await startTrack1Flow(session, server, { source: "blank", fileName: blank.format });
        await waitForTrack1Ready(session.page, "/ko/tools/office-editor/app/", `blank ${blank.format}`);
        const src = await session.page.locator('[data-testid="office-track1-frame"]').getAttribute("src");
        assert.equal(src, blank.path, `blank ${blank.format} iframe src mismatch`);
        const toolbar = await session.page.locator('[data-testid="office-toolbar-document"]').textContent();
        assert.ok(toolbar.includes(blank.name), `blank ${blank.format} file name missing in toolbar: ${toolbar}`);
        const afterStorage = await readStorage(session.page);
        assert.deepEqual(afterStorage.localStorageKeys, beforeStorage.localStorageKeys, `blank ${blank.format} must not add localStorage keys`);
        assert.deepEqual(afterStorage.sessionStorageKeys, beforeStorage.sessionStorageKeys, `blank ${blank.format} must not add sessionStorage keys`);
        assert.ok(session.vendorFrameHeaders.length > 0, `blank ${blank.format} must load vendor assets with HTTP headers`);
        assertCleanEnvironment(session, `blank ${blank.format}`);
        console.log(`PASS blank ${blank.format} (_headers server)`);
      } finally {
        await session.context.close();
      }
    }

    // 4. Dropped files open Track 1 and edit/save round-trip in docx/xlsx/csv/pptx on dist/_headers server.
    const markers = {
      docx: "TRACK1_DOCX_한글원본_2026",
      xlsx: "TRACK1_SHEET_한글원본_2026",
      pptx: "TRACK1_PPT_한글원본_2026",
      csv: "TRACK1_CSV_한글원본_2026",
    };
    const files = {
      docx: {
        fileName: "sample-korean.docx",
        expectedOutName: "sample-korean.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        buffer: await createDocxBuffer(markers.docx),
        path: "/vendor/office-fast/1.0.0/docx/?lang=ko",
        edit: "추가편집한글",
      },
      xlsx: {
        fileName: "sample-korean.xlsx",
        expectedOutName: "sample-korean.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: await createXlsxBuffer(markers.xlsx),
        path: "/vendor/office-fast/1.0.0/sheet/?lang=ko",
        edit: "시트수정한글",
      },
      csv: {
        fileName: "sample-korean.csv",
        expectedOutName: "sample-korean.xlsx",
        mimeType: "text/csv",
        buffer: createCsvBuffer(markers.csv),
        path: "/vendor/office-fast/1.0.0/sheet/?lang=ko",
        edit: "CSV수정한글",
      },
      pptx: {
        fileName: "sample-korean.pptx",
        expectedOutName: "sample-korean.pptx",
        mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        buffer: await createPptxBuffer(markers.pptx),
        path: "/vendor/pptist/2.0.0/?lang=ko",
        edit: "슬라이드수정한글",
      },
    };

    for (const format of ["docx", "xlsx", "csv", "pptx"]) {
      const fixture = files[format];
      const session = await createSession(browser, server);
      try {
        const beforeStorage = await startTrack1Flow(session, server, {
          source: "drop",
          fileName: fixture.fileName,
          mimeType: fixture.mimeType,
          buffer: fixture.buffer,
        });
        await waitForTrack1Ready(session.page, "/ko/tools/office-editor/app/", `drop ${format}`);
        const src = await session.page.locator('[data-testid="office-track1-frame"]').getAttribute("src");
        assert.equal(src, fixture.path, `${format} iframe src mismatch`);
        const toolbar = await session.page.locator('[data-testid="office-toolbar-document"]').textContent();
        assert.ok(toolbar.includes(fixture.fileName), `${format} file name missing in toolbar`);
        const afterOpenStorage = await readStorage(session.page);
        assert.deepEqual(afterOpenStorage.localStorageKeys, beforeStorage.localStorageKeys, `${format} must not add localStorage keys`);
        assert.deepEqual(afterOpenStorage.sessionStorageKeys, beforeStorage.sessionStorageKeys, `${format} must not add sessionStorage keys`);
        assert.ok(
          afterOpenStorage.databases.every((name) => ["worklazy-office-handoff", "worklazy-document-transition"].includes(name)),
          `${format} unexpected IndexedDB database: ${JSON.stringify(afterOpenStorage.databases)}`,
        );
        assert.equal(afterOpenStorage.handoffRecords, 0, `${format} pending handoff record must be consumed`);

        if (format === "xlsx" || format === "pptx") {
          assert.equal(
            await session.page.locator('[data-testid="office-track1-loss-notice"]').count(),
            0,
            `plain ${format} must not show false-positive loss warning`,
          );
        }
        if (format === "csv") {
          const csvNotice = session.page.locator('[data-testid="office-track1-csv-notice"]');
          await csvNotice.waitFor({ state: "visible", timeout: 10_000 });
          const noticeText = await csvNotice.textContent();
          assert.ok(noticeText.includes("UTF-8"), `UTF-8 CSV notice must report UTF-8: ${noticeText}`);
          assert.ok(noticeText.includes("저장 시 XLSX 형식으로 내려받습니다"), `CSV notice must state XLSX download format: ${noticeText}`);
        }

        const frame = await frameFor(session.page);
        assert.ok(frame, `${format} iframe missing`);
        if (format === "docx") {
          const editable = frame.locator('[contenteditable="true"]').first();
          await editable.click({ position: { x: 20, y: 20 } });
          await session.page.keyboard.press("Control+End");
          await session.page.keyboard.press("Enter");
          await session.page.keyboard.insertText(fixture.edit);
          await frame.locator('[contenteditable="true"]').first().waitFor();
        } else if (format === "xlsx" || format === "csv") {
          await editSheetFormulaBar(session.page, frame, fixture.edit);
        } else if (format === "pptx") {
          const textElement = frame.locator(".viewport .editable-element .ProseMirror, .viewport .ProseMirror").first();
          await textElement.dblclick({ force: true });
          const editor = frame.locator('.viewport .ProseMirror[contenteditable="true"]').first();
          await editor.waitFor({ timeout: 5_000 });
          await editor.click();
          await session.page.keyboard.press("Control+End");
          await session.page.keyboard.insertText(` ${fixture.edit}`);
          await frame.locator(".viewport-wrapper").first().click({ position: { x: 10, y: 10 }, force: true });
        }
        await session.page.waitForFunction(() => {
          const documentLabel = document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "";
          return documentLabel.includes("저장하지 않은 변경 있음");
        }, null, { timeout: 15_000 });

        await verifyUnsavedGuardBlocksLeave(session.page, "/ko/tools/office-editor/app/", format);

        if (format === "pptx") {
          const license = session.page.locator('[data-testid="office-pptist-license"]');
          await license.waitFor({ state: "visible", timeout: 10_000 });
          const licenseText = await license.textContent();
          assert.ok(licenseText.includes("PPTist (AGPL-3.0)"), `pptx host license text missing: ${licenseText}`);
          const link = license.locator("a");
          assert.equal(await link.getAttribute("href"), "https://github.com/Fentanest/WorklazyTools/tree/main/scripts/pptist-overlay");
          assert.equal(await link.getAttribute("target"), "_blank");
          assert.equal(await link.getAttribute("rel"), "noopener noreferrer");
          assert.ok(await session.page.locator('[data-testid="office-switch-legacy"]').isVisible(), "desktop Track 1 must show legacy switch button");
        }

        const downloadPromise = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        const download = await downloadPromise;
        const bytes = await readDownload(download);
        assert.equal(bytes[0], 0x50, `${format} export must start with PK`);
        assert.equal(bytes[1], 0x4b, `${format} export must start with PK`);
        assert.equal(bytes[2], 0x03, `${format} export must be ZIP`);
        assert.equal(bytes[3], 0x04, `${format} export must be ZIP`);
        const xmlText = await extractZipXmlText(bytes);
        const plainText = xmlText.replace(/<[^>]+>/g, "");
        assert.ok(plainText.includes(markers[format]), `${format} exported OOXML must preserve original marker`);
        assert.ok(plainText.includes(fixture.edit), `${format} exported OOXML must contain edited Korean text`);
        assert.equal(download.suggestedFilename(), fixture.expectedOutName, `${format} download file name mismatch`);
        await session.page.waitForFunction(() => {
          const documentLabel = document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "";
          return !documentLabel.includes("저장하지 않은 변경 있음");
        }, null, { timeout: 10_000 });

        if (format === "pptx") {
          const frameAfter = await frameFor(session.page);
          const koHits = await auditCjkDom(frameAfter);
          assert.deepEqual(koHits, [], `PPTist Korean DOM must not contain Chinese: ${JSON.stringify(koHits.slice(0, 10))}`);
          const tabs = frameAfter.locator(".layout-content-right .tabs .tab");
          const tabCount = await tabs.count();
          for (let index = 0; index < tabCount; index += 1) {
            await tabs.nth(index).click();
            await session.page.waitForTimeout(150);
            const hits = await auditCjkDom(frameAfter);
            assert.deepEqual(hits, [], `PPTist Korean tab ${index} must not contain Chinese: ${JSON.stringify(hits.slice(0, 10))}`);
          }
        }
        await session.page.waitForTimeout(200);
        const finalStorage = await readStorage(session.page);
        assert.deepEqual(finalStorage.localStorageKeys, beforeStorage.localStorageKeys, `${format} save must not add localStorage keys`);
        assert.deepEqual(finalStorage.sessionStorageKeys, beforeStorage.sessionStorageKeys, `${format} save must not add sessionStorage keys`);
        assertCleanEnvironment(session, `edit/save ${format}`);
        summary[format] = { opened: true, dirtyGuard: true, exportedBytes: bytes.length, editedXml: true, chineseUi: 0 };
        console.log(`PASS ${format} edit/save/guard (${bytes.length} bytes)`);

        if (format === "docx") {
          const hadFontCache = await session.page.evaluate(async () => (await caches.keys()).includes("docx-editor-fonts"));
          assert.equal(hadFontCache, true, "docx quick editor must populate docx-editor-fonts CacheStorage");
          await session.page.goto(`${server.url}/ko/privacy/`, { waitUntil: "domcontentloaded" });
          const cacheSection = session.page.locator('[data-testid="privacy-office-font-cache"]');
          await cacheSection.waitFor({ state: "visible", timeout: 30_000 });
          await cacheSection.locator("button").click();
          const status = cacheSection.locator('[role="status"]');
          await status.waitFor({ state: "visible", timeout: 10_000 });
          assert.ok((await status.textContent() || "").includes("초기화"), "privacy office font cache status text mismatch");
          const hasFontCacheAfter = await session.page.evaluate(async () => (await caches.keys()).includes("docx-editor-fonts"));
          assert.equal(hasFontCacheAfter, false, "privacy clear button must delete docx-editor-fonts CacheStorage");
          assertCleanEnvironment(session, "privacy office font cache clear");
          summary.privacyOfficeFontCache = { hadCacheBefore: hadFontCache, clearedAfterClick: !hasFontCacheAfter };
          console.log("PASS privacy office font cache one-click clear");
        }
      } finally {
        await session.context.close();
      }
    }

    // 5. Pure static server without _headers (GitHub Pages simulation): direct entry & intro handoff for docx/xlsx/pptx via /vendor/coi-serviceworker.js fallback.
    {
      const plainVendorHead = await fetch(`${plainServer.url}/vendor/office-fast/1.0.0/docx/index.html`, { method: "HEAD" });
      assert.equal(plainVendorHead.status, 200, "plain server vendor HEAD must return 200");
      assert.equal(plainVendorHead.headers.get("cross-origin-embedder-policy"), null, "plain server must not send COEP header");

      // 5a. Direct entry to /ko/tools/office-editor/app/ opening docx, xlsx, pptx
      {
        const session = await createSession(browser, plainServer);
        try {
          await session.page.goto(`${plainServer.url}/ko/tools/office-editor/app/`, { waitUntil: "domcontentloaded" });
          await session.page.waitForFunction(() => window.crossOriginIsolated === true, null, { timeout: 30_000 });
          await session.page.locator('[data-testid="office-app-landing"]').waitFor({ state: "visible", timeout: 30_000 });
          await session.page.locator('[data-testid="office-app-new-docx"]').click();
          await waitForTrack1Ready(session.page, "/ko/tools/office-editor/app/", "plain direct docx");

          const hasVendorSw = await session.page.evaluate(async () => {
            const regs = await navigator.serviceWorker.getRegistrations();
            return regs.some((reg) => (reg.active?.scriptURL || "").endsWith("/vendor/coi-serviceworker.js"));
          });
          assert.equal(hasVendorSw, true, "plain static server must activate /vendor/coi-serviceworker.js fallback");

          for (const format of ["xlsx", "pptx"]) {
            await session.page.goto(`${plainServer.url}/ko/tools/office-editor/app/`, { waitUntil: "domcontentloaded" });
            await session.page.locator('[data-testid="office-app-landing"]').waitFor({ state: "visible", timeout: 30_000 });
            await session.page.locator(`[data-testid="office-app-new-${format}"]`).click();
            await waitForTrack1Ready(session.page, "/ko/tools/office-editor/app/", `plain direct ${format}`);
          }
          assertCleanEnvironment(session, "plain static direct entry", { expectHttpVendorHeaders: false });
          console.log("PASS plain static server (GitHub Pages mode) direct entry docx/xlsx/pptx");
        } finally {
          await session.context.close();
        }
      }

      // 5b. Intro page handoff entry opening docx, xlsx, pptx on fresh headerless browser contexts
      for (const format of ["docx", "xlsx", "pptx"]) {
        const session = await createSession(browser, plainServer);
        try {
          await startTrack1Flow(session, plainServer, { source: "blank", fileName: format });
          await waitForTrack1Ready(session.page, "/ko/tools/office-editor/app/", `plain intro ${format}`);
          assertCleanEnvironment(session, `plain static intro ${format}`, { expectHttpVendorHeaders: false });
          console.log(`PASS plain static server (GitHub Pages mode) intro handoff ${format}`);
        } finally {
          await session.context.close();
        }
      }
      summary.githubPagesFallback = { directEntry: ["docx", "xlsx", "pptx"], introHandoff: ["docx", "xlsx", "pptx"] };
    }

    // 6. Save -> switch to precision editor preserves saved edits + cancel returns to Track 1 + failure offers recovery download/return.
    {
      const session = await createSession(browser, server, { ignoreSimulatedZetaFailure: true });
      let zetaMode = "hold";
      const heldRoutes = [];
      try {
        await session.context.route("**/vendor/zetaoffice/**", async (route) => {
          if (zetaMode === "fail") {
            await route.fulfill({ status: 503, contentType: "text/plain", body: "Simulated download failure" });
            return;
          }
          heldRoutes.push(route);
        });

        await startTrack1Flow(session, server, {
          source: "drop",
          fileName: files.xlsx.fileName,
          mimeType: files.xlsx.mimeType,
          buffer: files.xlsx.buffer,
        });
        await waitForTrack1Ready(session.page, "/ko/tools/office-editor/app/", "save-then-switch xlsx");
        const frame1 = await frameFor(session.page);
        const savedEditMarker = "저장후정밀전환검증_2026";
        await editSheetFormulaBar(session.page, frame1, savedEditMarker);
        await session.page.waitForFunction(
          () => (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 15_000 },
        );

        // Save first so track1Dirty becomes false while track1ModifiedSinceOpen remains true.
        const firstSavePromise = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        const firstSavedBytes = await readDownload(await firstSavePromise);
        assert.ok((await extractZipXmlText(firstSavedBytes)).includes(savedEditMarker), "first saved xlsx must contain edit");
        await session.page.waitForFunction(
          () => !(document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 10_000 },
        );

        // Switch to precision editor while ZetaOffice asset download is held pending, then click Cancel.
        await session.page.locator('[data-testid="office-switch-legacy"]').click();
        const cancelBtn = session.page.locator('[data-testid="office-cancel-download"]');
        await cancelBtn.waitFor({ state: "visible", timeout: 15_000 });
        await cancelBtn.click();

        // Must immediately return to Track 1 without an error banner and preserve the saved edit (not originalFile).
        await waitForTrack1Ready(session.page, "/ko/tools/office-editor/app/", "returned after cancel 1");
        assert.equal(await session.page.locator('[role="alert"]').count(), 0, "cancelling precision download must not trap user on error alert");

        const verifyReturnedSavePromise = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        const verifyReturnedBytes = await readDownload(await verifyReturnedSavePromise);
        const verifyReturnedXml = await extractZipXmlText(verifyReturnedBytes);
        assert.ok(
          verifyReturnedXml.includes(savedEditMarker),
          "switchToLegacy after save must pass modified document instead of reverting to originalFile",
        );

        // Make an unsaved edit, switch to precision editor, verify unsaved guard stays active during download, then cancel and verify dirty badge restores.
        const frame2 = await frameFor(session.page);
        const unsavedEditMarker = "취소전미저장편집_2026";
        await editSheetFormulaBar(session.page, frame2, unsavedEditMarker);
        await session.page.waitForFunction(
          () => (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 15_000 },
        );

        await session.page.locator('[data-testid="office-switch-legacy"]').click();
        await cancelBtn.waitFor({ state: "visible", timeout: 15_000 });
        await verifyUnsavedGuardBlocksLeave(session.page, "/ko/tools/office-editor/app/", "legacy downloading unsaved guard");
        await cancelBtn.click();

        await waitForTrack1Ready(session.page, "/ko/tools/office-editor/app/", "returned after cancel 2");
        await session.page.waitForFunction(
          () => (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 10_000 },
        );

        // Simulate precision editor download failure and verify recovery download + return to quick editor buttons.
        zetaMode = "fail";
        while (heldRoutes.length) {
          const pendingRoute = heldRoutes.pop();
          await pendingRoute.abort().catch(() => {});
        }
        await session.page.locator('[data-testid="office-switch-legacy"]').click();
        const returnBtn = session.page.locator('[data-testid="office-return-track1"]');
        const recoveryDlBtn = session.page.locator('[data-testid="office-download-recovery"]');
        await returnBtn.waitFor({ state: "visible", timeout: 15_000 });
        await recoveryDlBtn.waitFor({ state: "visible", timeout: 15_000 });

        const recoveryDlPromise = session.page.waitForEvent("download", { timeout: 30_000 });
        await recoveryDlBtn.click();
        const recoveryBytes = await readDownload(await recoveryDlPromise);
        const recoveryXml = await extractZipXmlText(recoveryBytes);
        assert.ok(recoveryXml.includes(savedEditMarker) && recoveryXml.includes(unsavedEditMarker), "recovery download must contain all edits");

        await returnBtn.click();
        await waitForTrack1Ready(session.page, "/ko/tools/office-editor/app/", "returned after legacy error");
        assertCleanEnvironment(session, "save -> switch -> cancel/recover", { allowZetaOffice: true });
        summary.legacyTransitionProtection = {
          savedEditsForwarded: true,
          cancelReturnsToTrack1: true,
          unsavedGuardInherited: true,
          errorRecoveryButtons: true,
        };
        console.log("PASS save -> precision switch modified forwarding & cancel/error recovery");
      } finally {
        while (heldRoutes.length) {
          const pendingRoute = heldRoutes.pop();
          await pendingRoute.abort().catch(() => {});
        }
        await session.context.close();
      }
    }

    // 7. Sheet unsaved detection: arrow keys clean -> mouse Bold dirty & guard -> save resets -> mouse Add Sheet dirty & guard.
    {
      const session = await createSession(browser, server);
      try {
        await startTrack1Flow(session, server, {
          source: "drop",
          fileName: files.xlsx.fileName,
          mimeType: files.xlsx.mimeType,
          buffer: files.xlsx.buffer,
        });
        await waitForTrack1Ready(session.page, "/ko/tools/office-editor/app/", "sheet dirty detection");
        const frame = await frameFor(session.page);

        // Arrow navigation alone must NOT mark the sheet dirty.
        await frame.locator(".sheet-host canvas, .sheet-host").first().click({ position: { x: 120, y: 120 } });
        for (const key of ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"]) {
          await session.page.keyboard.press(key);
        }
        await session.page.waitForTimeout(300);
        const afterArrowsLabel = await session.page.locator('[data-testid="office-toolbar-document"]').textContent();
        assert.ok(!afterArrowsLabel.includes("저장하지 않은 변경 있음"), `arrow keys alone must not mark sheet dirty: ${afterArrowsLabel}`);

        for (let step = 0; step < 6; step += 1) {
          const formulaText = ((await frame.locator(".ic-formula-bar-editor-wrapper").first().textContent()) || "").trim();
          if (formulaText.length > 0) break;
          await session.page.keyboard.press(step % 2 === 0 ? "ArrowUp" : "ArrowLeft");
        }
        await session.page.keyboard.press("F2");
        const openCellTextarea = frame
          .locator(".sheet-host .ic-editor-container:not(.ic-editor-container--hidden) textarea")
          .first();
        await openCellTextarea.waitFor({ state: "visible", timeout: 5_000 });
        const existingCellText = await openCellTextarea.inputValue();
        assert.ok(existingCellText.length > 0, "F2 must open cell editor on a populated cell");
        await session.page.keyboard.press("Enter");
        await session.page.waitForTimeout(250);
        const afterNoChangeEnterLabel = await session.page.locator('[data-testid="office-toolbar-document"]').textContent();
        assert.ok(
          !afterNoChangeEnterLabel.includes("저장하지 않은 변경 있음"),
          `opening populated cell (${existingCellText}) with F2 and pressing Enter without change must not mark sheet dirty: ${afterNoChangeEnterLabel}`,
        );

        // Mouse-only toolbar Bold click must mark dirty and arm unsaved guard.
        await frame.locator('[aria-label="굵게"]').first().click();
        await session.page.waitForFunction(
          () => (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 10_000 },
        );
        await verifyUnsavedGuardBlocksLeave(session.page, "/ko/tools/office-editor/app/", "sheet mouse bold");

        // Undo back to initial revision must restore clean state; Redo must re-mark dirty.
        await frame.locator('[aria-label="실행 취소"]').first().click();
        await session.page.waitForFunction(
          () => !(document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 10_000 },
        );
        await frame.locator('[aria-label="다시 실행"]').first().click();
        await session.page.waitForFunction(
          () => (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 10_000 },
        );

        // Save must clear dirty state.
        const saveDlPromise = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        await readDownload(await saveDlPromise);
        await session.page.waitForFunction(
          () => !(document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 10_000 },
        );

        // Subsequent mouse-only Add Sheet click after first save must re-trigger dirty state and unsaved guard.
        await frame.locator('[aria-label="시트 추가"]').first().click();
        await session.page.waitForFunction(
          () => (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 10_000 },
        );
        await verifyUnsavedGuardBlocksLeave(session.page, "/ko/tools/office-editor/app/", "sheet mouse add-sheet after save");

        assertCleanEnvironment(session, "sheet dirty detection");
        summary.sheetDirtyDetection = {
          arrowClean: true,
          mouseBoldDirty: true,
          undoRestoresClean: true,
          saveResets: true,
          postSaveMouseAddSheetDirty: true,
        };
        console.log("PASS sheet dirty detection (arrows clean, Undo/Redo revision tracking, mouse Bold/Add Sheet, post-save re-edit)");
      } finally {
        await session.context.close();
      }
    }

    // 7b. Enter-less cell direct typing & formula bar typing: 1-char immediate dirty, unsaved leave guard, and precision switch value preservation.
    {
      const session = await createSession(browser, server);
      const heldRoutes = [];
      try {
        await session.context.route("**/vendor/zetaoffice/**", async (route) => {
          heldRoutes.push(route);
        });

        await startTrack1Flow(session, server, {
          source: "drop",
          fileName: files.xlsx.fileName,
          mimeType: files.xlsx.mimeType,
          buffer: files.xlsx.buffer,
        });
        await waitForTrack1Ready(session.page, "/ko/tools/office-editor/app/", "sheet uncommitted typing");
        let frame = await frameFor(session.page);

        // 1-char direct cell typing without Enter must immediately mark dirty, and Escape must restore clean.
        await frame.locator(".sheet-host").first().click({ position: { x: 180, y: 180 } });
        await session.page.keyboard.press("ArrowDown");
        await session.page.keyboard.press("ArrowDown");
        await session.page.keyboard.type("Z");
        await session.page.waitForFunction(
          () => (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 2_000 },
        );
        await session.page.keyboard.press("Escape");
        await session.page.waitForFunction(
          () => !(document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 2_000 },
        );

        // Direct cell typing "typedCellNoEnter" without Enter -> immediate dirty -> leave warning -> precision switch preserves value.
        await session.page.keyboard.type("typedCellNoEnter", { delay: 10 });
        await session.page.waitForFunction(
          () => (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 2_000 },
        );
        await verifyUnsavedGuardBlocksLeave(session.page, "/ko/tools/office-editor/app/", "cell typing without Enter");

        await session.page.locator('[data-testid="office-switch-legacy"]').click();
        const cancelBtn = session.page.locator('[data-testid="office-cancel-download"]');
        await cancelBtn.waitFor({ state: "visible", timeout: 15_000 });
        await cancelBtn.click();
        await waitForTrack1Ready(session.page, "/ko/tools/office-editor/app/", "returned after cell no-enter switch");

        const cellSaveDl1 = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        const cellSavedBytes1 = await readDownload(await cellSaveDl1);
        assert.ok(
          (await extractZipXmlText(cellSavedBytes1)).includes("typedCellNoEnter"),
          "typedCellNoEnter without Enter must be preserved across precision editor switch",
        );
        await session.page.waitForFunction(
          () => !(document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 10_000 },
        );

        // Also verify direct cell typing without Enter followed immediately by precision switch (without clicking leave link first).
        frame = await frameFor(session.page);
        await frame.locator(".sheet-host").first().click({ position: { x: 180, y: 210 } });
        await session.page.keyboard.press("ArrowDown");
        await session.page.keyboard.press("ArrowDown");
        await session.page.keyboard.press("ArrowDown");
        await session.page.keyboard.type("typedCellDirectSwitchNoEnter", { delay: 10 });
        await session.page.waitForFunction(
          () => (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 2_000 },
        );
        await session.page.locator('[data-testid="office-switch-legacy"]').click();
        await cancelBtn.waitFor({ state: "visible", timeout: 15_000 });
        await cancelBtn.click();
        await waitForTrack1Ready(session.page, "/ko/tools/office-editor/app/", "returned after direct cell no-enter switch");

        const cellSaveDl2 = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        const cellSavedBytes2 = await readDownload(await cellSaveDl2);
        const cellSavedXml2 = await extractZipXmlText(cellSavedBytes2);
        assert.ok(
          cellSavedXml2.includes("typedCellNoEnter") && cellSavedXml2.includes("typedCellDirectSwitchNoEnter"),
          "direct cell typing without Enter must flush into export on immediate precision switch",
        );
        await session.page.waitForFunction(
          () => !(document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 10_000 },
        );

        // Formula bar typing "typedFormulaBarNoEnter" without Enter -> immediate dirty -> leave warning -> precision switch preserves value.
        frame = await frameFor(session.page);
        await frame.locator(".sheet-host").first().click({ position: { x: 240, y: 220 } });
        await session.page.keyboard.press("ArrowDown");
        await session.page.keyboard.press("ArrowRight");
        await frame.locator(".ic-formula-bar-editor-wrapper").first().click();
        await session.page.waitForTimeout(120);
        assert.equal(
          (await session.page.locator('[data-testid="office-toolbar-document"]').textContent() || "").includes("저장하지 않은 변경 있음"),
          false,
          "focusing formula bar without typing must not falsely mark dirty",
        );

        await session.page.keyboard.type("typedFormulaBarNoEnter", { delay: 10 });
        await session.page.waitForFunction(
          () => (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 2_000 },
        );
        await verifyUnsavedGuardBlocksLeave(session.page, "/ko/tools/office-editor/app/", "formula bar typing without Enter");

        await session.page.locator('[data-testid="office-switch-legacy"]').click();
        await cancelBtn.waitFor({ state: "visible", timeout: 15_000 });
        await cancelBtn.click();
        await waitForTrack1Ready(session.page, "/ko/tools/office-editor/app/", "returned after formula bar no-enter switch");

        const fbSaveDl1 = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        const fbSavedBytes1 = await readDownload(await fbSaveDl1);
        assert.ok(
          (await extractZipXmlText(fbSavedBytes1)).includes("typedFormulaBarNoEnter"),
          "typedFormulaBarNoEnter without Enter must be preserved across precision editor switch",
        );
        await session.page.waitForFunction(
          () => !(document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 10_000 },
        );

        // Formula bar typing without Enter followed immediately by precision switch (without clicking leave link first).
        frame = await frameFor(session.page);
        await frame.locator(".sheet-host").first().click({ position: { x: 240, y: 240 } });
        await session.page.keyboard.press("ArrowDown");
        await session.page.keyboard.press("ArrowDown");
        await frame.locator(".ic-formula-bar-editor-wrapper").first().click();
        await session.page.keyboard.type("typedFormulaBarDirectSwitchNoEnter", { delay: 10 });
        await session.page.waitForFunction(
          () => (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 2_000 },
        );
        await session.page.locator('[data-testid="office-switch-legacy"]').click();
        await cancelBtn.waitFor({ state: "visible", timeout: 15_000 });
        await cancelBtn.click();
        await waitForTrack1Ready(session.page, "/ko/tools/office-editor/app/", "returned after direct formula bar switch");

        const fbSaveDl2 = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        const fbSavedBytes2 = await readDownload(await fbSaveDl2);
        const fbSavedXml2 = await extractZipXmlText(fbSavedBytes2);
        assert.ok(
          fbSavedXml2.includes("typedFormulaBarNoEnter") && fbSavedXml2.includes("typedFormulaBarDirectSwitchNoEnter"),
          "formula bar typing without Enter must flush into export on immediate precision switch",
        );
        await session.page.waitForFunction(
          () => !(document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 10_000 },
        );

        frame = await frameFor(session.page);
        await frame.locator(".sheet-host").first().click({ position: { x: 180, y: 240 } });
        await session.page.keyboard.press("ArrowDown");
        await session.page.keyboard.press("ArrowDown");
        await session.page.keyboard.press("ArrowDown");
        const sheetCtrlSDl1 = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.keyboard.type("AAA", { delay: 5 });
        await session.page.keyboard.press("Control+s");
        const sheetCtrlSBytes1 = await readDownload(await sheetCtrlSDl1);
        const sheetCtrlSXml1 = (await extractZipXmlText(sheetCtrlSBytes1)).replace(/<[^>]+>/g, "");
        assert.ok(sheetCtrlSXml1.includes("AAA"), "1st Ctrl+S XLSX export without Enter must include 'AAA'");
        await session.page.waitForFunction(
          () => !(document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 10_000 },
        );

        await session.page.keyboard.type("BBB", { delay: 10 });
        await session.page.keyboard.press("Enter");
        await session.page.waitForFunction(
          () => (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 5_000 },
        );
        const sheetCtrlSDl2 = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        const sheetCtrlSBytes2 = await readDownload(await sheetCtrlSDl2);
        const sheetCtrlSXml2 = (await extractZipXmlText(sheetCtrlSBytes2)).replace(/<[^>]+>/g, "");
        assert.ok(sheetCtrlSXml2.includes("BBB"), "2nd Ctrl+S XLSX export after typing 'BBB' without mouse re-click must include 'BBB'");
        await session.page.waitForFunction(
          () => !(document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 10_000 },
        );

        assertCleanEnvironment(session, "sheet uncommitted typing", { allowZetaOffice: true });
        summary.uncommittedSheetTyping = {
          singleCharImmediateDirty: true,
          escapeCancelsClean: true,
          cellNoEnterPreserved: true,
          formulaBarNoEnterPreserved: true,
        };
        console.log("PASS sheet Enter-less cell & formula bar typing immediate dirty guard and precision switch flush");
      } finally {
        while (heldRoutes.length) {
          const pendingRoute = heldRoutes.pop();
          await pendingRoute.abort().catch(() => {});
        }
        await session.context.close();
      }
    }

    // 7c. Large 50,000-cell (5,000 rows x 10 cols) XLSX single-cell edit dirty detection latency (< 250ms).
    {
      const session = await createSession(browser, server);
      try {
        const large50kBuffer = await createLargeXlsxBuffer(5000, 10);
        await startTrack1Flow(session, server, {
          source: "drop",
          fileName: "large-50000-cells.xlsx",
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          buffer: large50kBuffer,
        });
        await waitForTrack1Ready(session.page, "/ko/tools/office-editor/app/", "50000-cell xlsx");
        const frame = await frameFor(session.page);

        assert.equal(
          (await session.page.locator('[data-testid="office-toolbar-document"]').textContent() || "").includes("저장하지 않은 변경 있음"),
          false,
          "50,000-cell XLSX must open in clean state",
        );

        await frame.locator(".sheet-host").first().click({ position: { x: 180, y: 180 } });

        // Measure committed model edit (Bold click -> flushSendQueue O(1) dirty detection) on 50,000-cell sheet.
        const boldStartMs = await session.page.evaluate(() => performance.now());
        await frame.locator('[aria-label="굵게"]').first().click();
        await session.page.waitForFunction(
          () => (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 5_000 },
        );
        const committedDirtyMs = Math.round(((await session.page.evaluate(() => performance.now())) - boldStartMs) * 10) / 10;
        assert.ok(
          committedDirtyMs < 250,
          `50,000-cell XLSX committed edit dirty detection took ${committedDirtyMs}ms (must be < 250ms)`,
        );

        // Undo returns 50,000-cell sheet to clean, then measure direct cell typing without Enter (< 250ms).
        await frame.locator('[aria-label="실행 취소"]').first().click();
        await session.page.waitForFunction(
          () => !(document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 5_000 },
        );
        await frame.locator(".sheet-host").first().click({ position: { x: 220, y: 200 } });
        const typeStartMs = await session.page.evaluate(() => performance.now());
        await session.page.keyboard.type("F");
        await session.page.waitForFunction(
          () => (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 5_000 },
        );
        const typingDirtyMs = Math.round(((await session.page.evaluate(() => performance.now())) - typeStartMs) * 10) / 10;
        assert.ok(
          typingDirtyMs < 250,
          `50,000-cell XLSX typing dirty detection took ${typingDirtyMs}ms (must be < 250ms)`,
        );
        await session.page.keyboard.type("AST50K", { delay: 10 });
        await session.page.keyboard.press("Enter");

        assertCleanEnvironment(session, "50000-cell xlsx latency");
        summary.largeSheet50kLatency = { cells: 50000, committedDirtyMs, typingDirtyMs };
        console.log(`PASS 50,000-cell XLSX edit responsiveness (committed=${committedDirtyMs}ms, typing=${typingDirtyMs}ms < 250ms)`);
      } finally {
        await session.context.close();
      }
    }

    // 7d. Text-stored numbers, dates, percentages, and booleans: F2+Enter & re-entry coercion vs unchanged F2+Enter clean retention.
    {
      const session = await createSession(browser, server);
      try {
        await startTrack1Flow(session, server, {
          source: "drop",
          fileName: "text-coercion.xlsx",
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          buffer: await createTextCoercionXlsxBuffer(),
        });
        await waitForTrack1Ready(session.page, "/ko/tools/office-editor/app/", "text coercion xlsx");
        const frame = await frameFor(session.page);

        const isToolbarDirty = async () =>
          ((await session.page.locator('[data-testid="office-toolbar-document"]').textContent()) || "").includes(
            "저장하지 않은 변경 있음",
          );
        const saveAndLoadWorkbook = async () => {
          const dlPromise = session.page.waitForEvent("download", { timeout: 30_000 });
          await session.page.locator('[data-testid="office-save"]').click();
          const bytes = await readDownload(await dlPromise);
          const wb = new ExcelJS.Workbook();
          await wb.xlsx.load(bytes);
          await session.page.waitForFunction(
            () => !(document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
            null,
            { timeout: 10_000 },
          );
          return wb.worksheets[0];
        };
        const pressF2AndEnter = async (address, expectedEditorText) => {
          await navigateSheetToCell(session.page, frame, address);
          await session.page.keyboard.press("F2");
          const textarea = frame
            .locator(".sheet-host .ic-editor-container:not(.ic-editor-container--hidden) textarea")
            .first();
          await textarea.waitFor({ state: "visible", timeout: 5_000 });
          if (expectedEditorText !== undefined) {
            assert.equal(await textarea.inputValue(), expectedEditorText, `${address} editor text mismatch`);
          }
          await session.page.keyboard.press("Enter");
        };

        assert.equal(await isToolbarDirty(), false, "text-coercion workbook must open clean");

        // Initial export preserves text "123"/"77" and SUM(A1:A2) result 0.
        const wsInitial = await saveAndLoadWorkbook();
        assert.equal(typeof wsInitial.getCell("A1").value, "string", "initial A1 must be stored as string");
        assert.equal(wsInitial.getCell("A1").value, "123");
        assert.equal(typeof wsInitial.getCell("A2").value, "string", "initial A2 must be stored as string");
        assert.equal(wsInitial.getCell("A2").value, "77");
        assert.equal(wsInitial.getCell("B1").formula, "SUM(A1:A2)");
        assert.equal(wsInitial.getCell("B1").result, 0, "initial B1 SUM(A1:A2) over text cells must evaluate to 0");

        // Unchanged F2+Enter on already numeric C1 and formula D1 must remain clean.
        await pressF2AndEnter("C1", "50");
        await session.page.waitForTimeout(200);
        assert.equal(await isToolbarDirty(), false, "unchanged F2+Enter on numeric C1 must remain clean");

        await pressF2AndEnter("D1", "=SUM(C1:C1)");
        await session.page.waitForTimeout(200);
        assert.equal(await isToolbarDirty(), false, "unchanged F2+Enter on formula D1 must remain clean");

        // F2+Enter on text "123" in A1 must coerce to numeric 123, mark dirty, and update B1 SUM to 123.
        await pressF2AndEnter("A1", "123");
        await session.page.waitForFunction(
          () => (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 5_000 },
        );
        const wsAfterA1 = await saveAndLoadWorkbook();
        const a1Converted = wsAfterA1.getCell("A1").value;
        assert.equal(typeof a1Converted, "number", "A1 after F2+Enter must serialize as number");
        assert.equal(a1Converted, 123);
        assert.equal(wsAfterA1.getCell("B1").result, 123, "B1 SUM(A1:A2) must update to 123 after A1 coercion");

        // Re-typing "77" + Enter on text "77" in A2 must coerce to numeric 77, mark dirty, and update B1 SUM to 200.
        await navigateSheetToCell(session.page, frame, "A2");
        await session.page.keyboard.type("77", { delay: 10 });
        await session.page.keyboard.press("Enter");
        await session.page.waitForFunction(
          () => (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 5_000 },
        );
        const wsAfterA2 = await saveAndLoadWorkbook();
        const a2Converted = wsAfterA2.getCell("A2").value;
        assert.equal(typeof a2Converted, "number", "A2 after re-typing '77'+Enter must serialize as number");
        assert.equal(a2Converted, 77);
        assert.equal(wsAfterA2.getCell("B1").result, 200, "B1 SUM(A1:A2) must update to 200 after A2 coercion");

        // Unchanged F2+Enter on converted numeric A1 and formula B1 must now remain clean.
        await pressF2AndEnter("A1", "123");
        await session.page.waitForTimeout(200);
        assert.equal(await isToolbarDirty(), false, "unchanged F2+Enter on converted numeric A1 must remain clean");

        await pressF2AndEnter("B1", "=SUM(A1:A2)");
        await session.page.waitForTimeout(200);
        assert.equal(await isToolbarDirty(), false, "unchanged F2+Enter on formula B1 must remain clean");

        // F2+Enter on text date ("2026-01-15"), percentage ("25%"), and boolean ("TRUE") must coerce types & formats.
        await pressF2AndEnter("A3", "2026-01-15");
        await session.page.waitForFunction(
          () => (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 5_000 },
        );
        await pressF2AndEnter("A4", "25%");
        await pressF2AndEnter("A5", "TRUE");

        const wsAfterExtras = await saveAndLoadWorkbook();
        const a3Cell = wsAfterExtras.getCell("A3");
        assert.ok(a3Cell.value instanceof Date, "A3 after F2+Enter must serialize as Date");
        assert.equal(a3Cell.value.toISOString().slice(0, 10), "2026-01-15");
        assert.equal(a3Cell.numFmt, "yyyy-mm-dd");

        const a4Cell = wsAfterExtras.getCell("A4");
        assert.equal(typeof a4Cell.value, "number", "A4 after F2+Enter must serialize as numeric percentage");
        assert.equal(a4Cell.value, 0.25);
        assert.equal(a4Cell.numFmt, "#,##0%");

        const a5Cell = wsAfterExtras.getCell("A5");
        assert.equal(typeof a5Cell.value, "boolean", "A5 after F2+Enter must serialize as boolean");
        assert.equal(a5Cell.value, true);

        // Subsequent unchanged F2+Enter on converted date/percentage/boolean cells must remain clean.
        await pressF2AndEnter("A3", "2026-01-15");
        await pressF2AndEnter("A4", "0.25");
        await pressF2AndEnter("A5", "TRUE");
        await session.page.waitForTimeout(200);
        assert.equal(
          await isToolbarDirty(),
          false,
          "unchanged F2+Enter on already converted date, percentage, and boolean cells must remain clean",
        );

        assertCleanEnvironment(session, "sheet text coercion");
        summary.sheetTextCoercion = {
          textNumberF2EnterTo123: true,
          textNumberRetypeTo200: true,
          datePercentBooleanCoerced: true,
          unchangedConvertedCellsClean: true,
        };
        console.log("PASS sheet text-stored number/date/percentage/boolean F2+Enter & re-entry coercion and no-op clean retention");
      } finally {
        await session.context.close();
      }

      const dateSession = await createSession(browser, server);
      try {
        await startTrack1Flow(dateSession, server, {
          source: "drop",
          fileName: "formatted-datetime.xlsx",
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          buffer: await createFormattedDateTimeXlsxBuffer(),
        });
        await waitForTrack1Ready(dateSession.page, "/ko/tools/office-editor/app/", "formatted date/time xlsx");
        const dateFrame = await frameFor(dateSession.page);

        const isToolbarDirty = async () =>
          ((await dateSession.page.locator('[data-testid="office-toolbar-document"]').textContent()) || "").includes(
            "저장하지 않은 변경 있음",
          );
        const pressF2AndEnter = async (address, expectedEditorText) => {
          await navigateSheetToCell(dateSession.page, dateFrame, address);
          await dateSession.page.keyboard.press("F2");
          const textarea = dateFrame
            .locator(".ic-worksheet-editor-wrapper .ic-editor-container:not(.ic-editor-container--hidden) textarea")
            .first();
          await textarea.waitFor({ state: "visible", timeout: 5_000 });
          if (expectedEditorText !== undefined) {
            assert.equal(await textarea.inputValue(), expectedEditorText, `${address} editor text mismatch`);
          }
          await dateSession.page.keyboard.press("Enter");
        };

        assert.equal(await isToolbarDirty(), false, "formatted date/time workbook must open clean");

        await pressF2AndEnter("A1", "2026년 1월 15일");
        await dateSession.page.waitForTimeout(200);
        assert.equal(
          await isToolbarDirty(),
          false,
          'unchanged F2+Enter on A1 (yyyy"년" m"월" d"일") must not mark sheet dirty',
        );

        await navigateSheetToCell(dateSession.page, dateFrame, "C1");
        const c1OutlineBox = await dateFrame.locator(".ic-worksheet-cell-outline").first().boundingBox();
        assert.ok(c1OutlineBox, "C1 cell outline bounding box missing");
        await navigateSheetToCell(dateSession.page, dateFrame, "A1");
        const a1OutlineBox = await dateFrame.locator(".ic-worksheet-cell-outline").first().boundingBox();
        assert.ok(a1OutlineBox, "A1 cell outline bounding box missing");

        await dateSession.page.mouse.dblclick(
          a1OutlineBox.x + a1OutlineBox.width / 2,
          a1OutlineBox.y + a1OutlineBox.height / 2,
        );
        const inlineEditor = dateFrame
          .locator(".ic-worksheet-editor-wrapper .ic-editor-container:not(.ic-editor-container--hidden) textarea")
          .first();
        await inlineEditor.waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(await inlineEditor.inputValue(), "2026년 1월 15일", "A1 double-click inline editor text mismatch");

        await dateSession.page.mouse.click(
          c1OutlineBox.x + c1OutlineBox.width / 2,
          c1OutlineBox.y + c1OutlineBox.height / 2,
        );
        await dateFrame
          .locator(".ic-worksheet-editor-wrapper .ic-editor-container:not(.ic-editor-container--hidden)")
          .waitFor({ state: "hidden", timeout: 5_000 });
        assert.equal(
          ((await dateFrame.locator(".ic-formula-bar-address").first().textContent()) || "").trim(),
          "C1",
          "clicking C1 after A1 double-click must move active selection to C1",
        );
        await dateSession.page.waitForTimeout(200);
        assert.equal(
          await isToolbarDirty(),
          false,
          "double-clicking A1 and clicking C1 without editing must not mark sheet dirty",
        );

        await pressF2AndEnter("A2", "2026. 1. 15.");
        await dateSession.page.waitForTimeout(200);
        assert.equal(await isToolbarDirty(), false, "unchanged F2+Enter on A2 (yyyy. m. d.) must not mark sheet dirty");

        await pressF2AndEnter("A3", "2:30 PM");
        await dateSession.page.waitForTimeout(200);
        assert.equal(await isToolbarDirty(), false, "unchanged F2+Enter on A3 (h:mm AM/PM) must not mark sheet dirty");

        const saveDlPromise = dateSession.page.waitForEvent("download", { timeout: 30_000 });
        await dateSession.page.locator('[data-testid="office-save"]').click();
        const savedDateBytes = await readDownload(await saveDlPromise);
        const savedDateWb = new ExcelJS.Workbook();
        await savedDateWb.xlsx.load(savedDateBytes);
        const wsDates = savedDateWb.worksheets[0];
        assert.ok(wsDates, "saved formatted date/time worksheet missing");

        const toUtcEpochMs = (val, label) => {
          assert.notEqual(typeof val, "string", `${label} must not be overwritten as string (${JSON.stringify(val)})`);
          assert.ok(
            val instanceof Date || typeof val === "number",
            `${label} must remain Date or numeric serial, got ${typeof val}: ${JSON.stringify(val)}`,
          );
          return val instanceof Date ? val.getTime() : Math.round((val - 25569) * 86_400_000);
        };

        const expectedCells = [
          { addr: "A1", ms: Date.UTC(2026, 0, 15), formulaAddr: "B1", formula: "A1+1", resultMs: Date.UTC(2026, 0, 16) },
          { addr: "A2", ms: Date.UTC(2026, 0, 15), formulaAddr: "B2", formula: "A2+1", resultMs: Date.UTC(2026, 0, 16) },
          {
            addr: "A3",
            ms: Date.UTC(2026, 0, 15, 14, 30, 0),
            formulaAddr: "B3",
            formula: "A3+1",
            resultMs: Date.UTC(2026, 0, 16, 14, 30, 0),
          },
        ];
        for (const item of expectedCells) {
          const sourceVal = wsDates.getCell(item.addr).value;
          const actualSourceMs = toUtcEpochMs(sourceVal, item.addr);
          assert.ok(
            Math.abs(actualSourceMs - item.ms) < 1_000,
            `${item.addr} timestamp mismatch: expected ${new Date(item.ms).toISOString()}, got ${new Date(actualSourceMs).toISOString()}`,
          );

          const formulaCell = wsDates.getCell(item.formulaAddr);
          assert.equal(formulaCell.formula, item.formula, `${item.formulaAddr} formula mismatch`);
          const formulaResult = formulaCell.result;
          assert.equal(
            Boolean(formulaResult && typeof formulaResult === "object" && "error" in formulaResult),
            false,
            `${item.formulaAddr} formula result must not be an error: ${JSON.stringify(formulaResult)}`,
          );
          const actualResultMs = toUtcEpochMs(formulaResult, `${item.formulaAddr} result`);
          assert.ok(
            Math.abs(actualResultMs - item.resultMs) < 1_000,
            `${item.formulaAddr} result timestamp mismatch: expected ${new Date(item.resultMs).toISOString()}, got ${new Date(actualResultMs).toISOString()}`,
          );
        }

        await dateSession.page.waitForFunction(
          () => !(document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 10_000 },
        );

        await navigateSheetToCell(dateSession.page, dateFrame, "A1");
        await dateSession.page.keyboard.press("F2");
        const editA1Textarea = dateFrame
          .locator(".ic-worksheet-editor-wrapper .ic-editor-container:not(.ic-editor-container--hidden) textarea")
          .first();
        await editA1Textarea.waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(await editA1Textarea.inputValue(), "2026년 1월 15일", "A1 editor text before Korean date edit mismatch");
        await editA1Textarea.fill("2026년 1월 16일");
        await dateSession.page.keyboard.press("Enter");

        await navigateSheetToCell(dateSession.page, dateFrame, "C2");
        await editSheetFormulaBar(dateSession.page, dateFrame, "2026년 2월 30일");

        await dateSession.page.waitForFunction(
          () => (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 5_000 },
        );

        const editedDateDlPromise = dateSession.page.waitForEvent("download", { timeout: 30_000 });
        await dateSession.page.locator('[data-testid="office-save"]').click();
        const editedDateBytes = await readDownload(await editedDateDlPromise);
        const editedDateWb = new ExcelJS.Workbook();
        await editedDateWb.xlsx.load(editedDateBytes);
        const wsEditedDates = editedDateWb.worksheets[0];
        assert.ok(wsEditedDates, "edited formatted date/time worksheet missing");

        const editedA1Ms = toUtcEpochMs(wsEditedDates.getCell("A1").value, "edited A1");
        assert.ok(
          Math.abs(editedA1Ms - Date.UTC(2026, 0, 16)) < 1_000,
          `edited A1 timestamp mismatch: expected 2026-01-16, got ${new Date(editedA1Ms).toISOString()}`,
        );
        assert.equal(wsEditedDates.getCell("A1").numFmt, 'yyyy"년" m"월" d"일"', "edited A1 Korean date numFmt must be preserved");

        const editedB1 = wsEditedDates.getCell("B1");
        assert.equal(editedB1.formula, "A1+1", "edited B1 formula mismatch");
        assert.equal(
          Boolean(editedB1.result && typeof editedB1.result === "object" && "error" in editedB1.result),
          false,
          `edited B1 formula result must not be #VALUE! or error: ${JSON.stringify(editedB1.result)}`,
        );
        const editedB1Ms = toUtcEpochMs(editedB1.result, "edited B1 result");
        assert.ok(
          Math.abs(editedB1Ms - Date.UTC(2026, 0, 17)) < 1_000,
          `edited B1 result timestamp mismatch: expected 2026-01-17 (serial 46039), got ${new Date(editedB1Ms).toISOString()}`,
        );

        const invalidKoDateVal = wsEditedDates.getCell("C2").value;
        assert.equal(typeof invalidKoDateVal, "string", "non-existent calendar date '2026년 2월 30일' must stay string");
        assert.equal(invalidKoDateVal, "2026년 2월 30일", "non-existent calendar date text must be preserved verbatim");

        await dateSession.page.waitForFunction(
          () => !(document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 10_000 },
        );
        await pressF2AndEnter("A1", "2026년 1월 16일");
        await dateSession.page.waitForTimeout(200);
        assert.equal(await isToolbarDirty(), false, "unchanged F2+Enter on edited Korean date A1 must remain clean");

        assertCleanEnvironment(dateSession, "formatted date/time no-op retention and Korean date edit");
        summary.sheetTextCoercion.formattedDateTimeNoOpPreserved = true;
        summary.sheetTextCoercion.koreanDateEditNormalized = true;
        console.log("PASS sheet non-ISO date/time formatted cell unchanged F2+Enter, Korean date edit normalization, and invalid date preservation");
      } finally {
        await dateSession.context.close();
      }
    }

    // 8. Large 12,500-row CSV & real CP949 Korean CSV with leading zeros.
    {
      // 8a. 12,500-row CSV full preservation
      {
        const session = await createSession(browser, server);
        try {
          await startTrack1Flow(session, server, {
            source: "drop",
            fileName: "large-12500.csv",
            mimeType: "text/csv",
            buffer: createLargeCsvBuffer(12500),
          });
          await waitForTrack1Ready(session.page, "/ko/tools/office-editor/app/", "12500-row csv");
          const csvNotice = session.page.locator('[data-testid="office-track1-csv-notice"]');
          await csvNotice.waitFor({ state: "visible", timeout: 15_000 });
          assert.ok((await csvNotice.textContent()).includes("12,500"), "CSV notice must report 12,500 rows");

          const dlPromise = session.page.waitForEvent("download", { timeout: 45_000 });
          await session.page.locator('[data-testid="office-save"]').click();
          const bytes = await readDownload(await dlPromise);
          const wb = new ExcelJS.Workbook();
          await wb.xlsx.load(bytes);
          const ws = wb.worksheets[0];
          assert.ok(ws, "saved 12,500-row xlsx worksheet missing");
          assert.equal(ws.rowCount, 12500, `expected all 12,500 CSV rows in saved XLSX, got ${ws.rowCount}`);
          assert.equal(String(ws.getCell("B12500").text || ws.getCell("B12500").value), "ITEM_12500", "row 12,500 value missing");
          assertCleanEnvironment(session, "12500-row csv");
          console.log("PASS 12,500-row CSV preserved without silent truncation");
        } finally {
          await session.context.close();
        }
      }

      // 8b. Real CP949 Korean CSV with leading-zero identifiers
      {
        const session = await createSession(browser, server);
        try {
          await startTrack1Flow(session, server, {
            source: "drop",
            fileName: "korean-cp949.csv",
            mimeType: "text/csv",
            buffer: createCp949KoreanCsvBuffer(),
          });
          await waitForTrack1Ready(session.page, "/ko/tools/office-editor/app/", "cp949 csv");
          const csvNotice = session.page.locator('[data-testid="office-track1-csv-notice"]');
          await csvNotice.waitFor({ state: "visible", timeout: 15_000 });
          const noticeText = await csvNotice.textContent();
          assert.ok(noticeText.includes("CP949"), `CP949 CSV notice must report CP949 encoding: ${noticeText}`);
          assert.ok(noticeText.includes("앞자리 0"), `CP949 CSV notice must mention leading-zero preservation: ${noticeText}`);
          assert.ok(noticeText.includes("저장 시 XLSX 형식으로 내려받습니다"), `CP949 CSV notice must mention XLSX output: ${noticeText}`);

          const dlPromise = session.page.waitForEvent("download", { timeout: 30_000 });
          await session.page.locator('[data-testid="office-save"]').click();
          const bytes = await readDownload(await dlPromise);
          const xmlText = await extractZipXmlText(bytes);
          assert.equal(xmlText.includes("\uFFFD"), false, "CP949 CSV export must contain 0 replacement characters (U+FFFD)");

          const wb = new ExcelJS.Workbook();
          await wb.xlsx.load(bytes);
          const ws = wb.worksheets[0];
          assert.equal(String(ws.getCell("A1").text || ws.getCell("A1").value), "사번");
          assert.equal(String(ws.getCell("B1").text || ws.getCell("B1").value), "이름");
          assert.equal(String(ws.getCell("A2").text || ws.getCell("A2").value), "00123", "leading zero in 00123 must be preserved");
          assert.equal(String(ws.getCell("B2").text || ws.getCell("B2").value), "홍길동");
          assert.equal(String(ws.getCell("A3").text || ws.getCell("A3").value), "01012345678", "leading zero in 01012345678 must be preserved");
          assert.equal(String(ws.getCell("B3").text || ws.getCell("B3").value), "김철수");
          assertCleanEnvironment(session, "cp949 csv");
          console.log("PASS CP949 Korean CSV encoding & leading-zero preservation");
        } finally {
          await session.context.close();
        }
      }
      summary.csvIntegrity = { rows12500: true, cp949Hangul: true, leadingZerosPreserved: true };
    }

    // 9. Loss pre-warning notice, PPTX chart Korean series name preservation, and PPTX table initial clean state.
    {
      // 9a. Rich .xlsx shows loss pre-warning banner with precision-editor switch button
      {
        const session = await createSession(browser, server);
        try {
          await startTrack1Flow(session, server, {
            source: "drop",
            fileName: "rich-loss-warning.xlsx",
            mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            buffer: await createLossyXlsxBuffer(),
          });
          await waitForTrack1Ready(session.page, "/ko/tools/office-editor/app/", "lossy xlsx");
          const lossNotice = session.page.locator('[data-testid="office-track1-loss-notice"]');
          await lossNotice.waitFor({ state: "visible", timeout: 15_000 });
          const lossText = await lossNotice.textContent();
          for (const expectedItem of ["그림", "메모", "데이터 유효성 검사", "자동 필터", "인쇄 설정", "빠른 편집기에서 저장하면 위 항목이 제외되거나 단순화됩니다"]) {
            assert.ok(lossText.includes(expectedItem), `loss notice missing "${expectedItem}": ${lossText}`);
          }
          assert.ok(await session.page.locator('[data-testid="office-loss-switch-legacy"]').isVisible(), "desktop loss notice must show precision editor switch button");
          assertCleanEnvironment(session, "lossy xlsx notice");
          console.log("PASS rich XLSX loss pre-warning banner");
        } finally {
          await session.context.close();
        }
      }

      // 9b. PPTX with chart series name '매출액' preserves '매출액' on save with zero '系列1'
      {
        const session = await createSession(browser, server);
        try {
          await startTrack1Flow(session, server, {
            source: "drop",
            fileName: "chart-series-korean.pptx",
            mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            buffer: await createChartPptxBuffer("매출액"),
          });
          await waitForTrack1Ready(session.page, "/ko/tools/office-editor/app/", "chart series pptx");
          const chartLossNotice = session.page.locator('[data-testid="office-track1-loss-notice"]');
          await chartLossNotice.waitFor({ state: "visible", timeout: 15_000 });
          const chartLossText = (await chartLossNotice.textContent()) || "";
          assert.ok(chartLossText.includes("복합 차트 서식"), `chart-only PPTX loss notice must mention chart formatting: ${chartLossText}`);
          assert.equal(chartLossText.includes("매크로"), false, `chart-only PPTX loss notice must not warn about macros: ${chartLossText}`);
          assert.equal(chartLossText.includes("내장 개체"), false, `chart-only PPTX loss notice must not warn about embedded objects: ${chartLossText}`);

          const dlPromise = session.page.waitForEvent("download", { timeout: 30_000 });
          await session.page.locator('[data-testid="office-save"]').click();
          const bytes = await readDownload(await dlPromise);
          const allXml = await extractZipXmlText(bytes, { includeNestedOoxml: true, excludeThemeFonts: true });
          assert.ok(allXml.includes("매출액"), "exported PPTX chart XML must preserve Korean series name '매출액'");
          assert.equal(allXml.includes("系列1"), false, "exported PPTX chart XML must not overwrite series name with '系列1'");
          assert.equal(CJK.test(allXml), false, "exported PPTX chart XML must contain 0 Chinese characters");
          assertCleanEnvironment(session, "chart series pptx");
          console.log("PASS PPTX chart series name '매출액' preserved (0 '系列1')");
        } finally {
          await session.context.close();
        }
      }

      // 9c. PPTX with table must NOT become dirty immediately after opening before user edits
      {
        const session = await createSession(browser, server);
        try {
          await startTrack1Flow(session, server, {
            source: "drop",
            fileName: "table-clean.pptx",
            mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            buffer: await createTablePptxBuffer(),
          });
          await waitForTrack1Ready(session.page, "/ko/tools/office-editor/app/", "table clean pptx");
          await session.page.waitForTimeout(450);
          const docLabel = await session.page.locator('[data-testid="office-toolbar-document"]').textContent();
          assert.ok(!docLabel.includes("저장하지 않은 변경 있음"), `table PPTX must not be dirty immediately on open: ${docLabel}`);
          assert.equal(await session.page.locator('[data-testid="office-track1-loss-notice"]').count(), 0, "table-only PPTX must not show loss notice");
          assertCleanEnvironment(session, "table clean pptx");
          console.log("PASS table PPTX remains clean on open");
        } finally {
          await session.context.close();
        }
      }
      summary.lossAndPptxIntegrity = { xlsxLossNotice: true, chartSeriesPreserved: true, tableInitialClean: true };
    }

    // 10. KO/EN UI language consistency, zero 'pro review module', zero Chinese in PPTist chart/formula, and Ctrl+S in docx.
    {
      // 10a. /en docx UI must be English (zero Hangul, zero Chinese)
      {
        const session = await createSession(browser, server, { locale: "en-US" });
        try {
          await startTrack1Flow(session, server, { source: "blank", language: "en", fileName: "docx" });
          await waitForTrack1Ready(session.page, "/en/tools/office-editor/app/", "en docx");
          assert.equal(await session.page.locator('[data-testid="office-track1-frame"]').getAttribute("src"), "/vendor/office-fast/1.0.0/docx/?lang=en");
          const frame = await frameFor(session.page);
          const uiText = await frame.evaluate(() => {
            const controls = [...document.querySelectorAll('button, [role="menuitem"], [role="toolbar"] *')];
            return controls
              .map((el) => `${el.textContent || ""} ${el.getAttribute("aria-label") || ""} ${el.getAttribute("title") || ""}`)
              .join(" ");
          });
          for (const enMenu of ["File", "Insert", "Format", "Review"]) {
            assert.ok(uiText.includes(enMenu), `/en docx must render "${enMenu}" menu in English`);
          }
          assert.equal(HANGUL.test(uiText), false, `/en docx toolbar/menu must not contain Korean UI text: ${uiText.match(/[가-힣]+/g)}`);
          assert.deepEqual(await auditCjkDom(frame), [], "/en docx DOM must contain 0 Chinese characters");
          assertCleanEnvironment(session, "en docx");
          console.log("PASS /en docx English UI");
        } finally {
          await session.context.close();
        }
      }

      // 10b. /en sheet UI must be English (zero Hangul, zero Chinese)
      {
        const session = await createSession(browser, server, { locale: "en-US" });
        try {
          await startTrack1Flow(session, server, { source: "blank", language: "en", fileName: "xlsx" });
          await waitForTrack1Ready(session.page, "/en/tools/office-editor/app/", "en sheet");
          assert.equal(await session.page.locator('[data-testid="office-track1-frame"]').getAttribute("src"), "/vendor/office-fast/1.0.0/sheet/?lang=en");
          const frame = await frameFor(session.page);
          await frame.locator('[aria-label="Bold"]').first().waitFor({ state: "visible", timeout: 15_000 });
          await frame.locator('[aria-label="Add sheet"]').first().waitFor({ state: "visible", timeout: 15_000 });
          const uiLabels = await frame.evaluate(() =>
            [...document.querySelectorAll("button, [aria-label], [title]")]
              .map((el) => `${el.getAttribute("aria-label") || ""} ${el.getAttribute("title") || ""}`)
              .join(" "),
          );
          assert.equal(HANGUL.test(uiLabels), false, `/en sheet UI labels must not contain Korean: ${uiLabels.match(/[가-힣]+/g)}`);
          assert.deepEqual(await auditCjkDom(frame), [], "/en sheet DOM must contain 0 Chinese characters");
          assertCleanEnvironment(session, "en sheet");
          console.log("PASS /en sheet English UI");
        } finally {
          await session.context.close();
        }
      }

      // 10c. /en pptist UI (including hamburger menu, export dialog, shortcuts drawer) must be English with 0 Hangul and 0 Chinese
      {
        const session = await createSession(browser, server, { locale: "en-US" });
        try {
          await startTrack1Flow(session, server, {
            source: "drop",
            language: "en",
            fileName: files.pptx.fileName,
            mimeType: files.pptx.mimeType,
            buffer: files.pptx.buffer,
          });
          await waitForTrack1Ready(session.page, "/en/tools/office-editor/app/", "en pptx");
          assert.equal(await session.page.locator('[data-testid="office-track1-frame"]').getAttribute("src"), "/vendor/pptist/2.0.0/?lang=en");
          const frame = await frameFor(session.page);
          await frame.locator(".layout-content-right .tabs").waitFor({ timeout: 15_000 });
          assert.equal(await frame.evaluate(() => document.documentElement.lang), "en", "PPTist iframe language must be en");
          assert.deepEqual(await auditCjkDom(frame), [], "PPTist English initial DOM must contain 0 Chinese");

          // Check right-hand property tabs
          const tabs = frame.locator(".layout-content-right .tabs .tab");
          const tabCount = await tabs.count();
          for (let index = 0; index < tabCount; index += 1) {
            await tabs.nth(index).click();
            await session.page.waitForTimeout(120);
            assert.deepEqual(await auditCjkDom(frame), [], `PPTist English tab ${index} must not contain Chinese`);
          }

          // Open hamburger menu and check import/export/menu items
          await frame.locator(".editor-header .left .menu-item").first().click();
          await frame.locator(".tippy-box .import-section").first().waitFor({ state: "visible", timeout: 10_000 });
          const hamburgerText = await frame.locator(".tippy-box").first().innerText();
          assert.equal(HANGUL.test(hamburgerText), false, `/en PPTist hamburger menu must not contain Korean: ${hamburgerText}`);
          assert.deepEqual(await auditCjkDom(frame), [], "/en PPTist hamburger menu must not contain Chinese");

          // Open shortcuts drawer from hamburger menu
          const shortcutMenuItem = frame
            .locator(".tippy-box .popover-menu-item")
            .filter({ hasText: /shortcut|hotkey|quick/i })
            .first();
          await shortcutMenuItem.click();
          await frame.locator(".drawer").first().waitFor({ state: "visible", timeout: 10_000 });
          const drawerText = await frame.locator(".drawer").first().innerText();
          assert.equal(HANGUL.test(drawerText), false, `/en PPTist shortcuts drawer must not contain Korean: ${drawerText.slice(0, 120)}`);
          assert.deepEqual(await auditCjkDom(frame), [], "/en PPTist shortcuts drawer must not contain Chinese");
          await frame.locator(".drawer .close-btn").first().click();

          // Open export dialog
          await frame.locator(".editor-header .left .menu-item").first().click();
          await frame.locator(".tippy-box .popover-menu-item").filter({ hasText: /export/i }).first().click();
          await frame.locator(".export-dialog").first().waitFor({ state: "visible", timeout: 10_000 });
          const exportText = await frame.locator(".export-dialog").first().innerText();
          assert.equal(HANGUL.test(exportText), false, `/en PPTist export dialog must not contain Korean: ${exportText.slice(0, 120)}`);
          assert.deepEqual(await auditCjkDom(frame), [], "/en PPTist export dialog must not contain Chinese");
          await frame.locator(".modal .mask").filter({ visible: true }).first().click({ position: { x: 5, y: 5 }, force: true });

          // Also check AGPL license panel in /en
          const license = session.page.locator('[data-testid="office-pptist-license"]');
          assert.ok((await license.textContent()).includes("PPTist (AGPL-3.0)"), "English host AGPL notice missing");

          // worklazy:set-lang must switch live to ko
          await frame.evaluate(() => {
            window.postMessage({ type: "worklazy:set-lang", lang: "ko" }, "*");
          });
          await frame.locator("body").evaluate(() => new Promise((resolve) => setTimeout(resolve, 120)));
          assert.equal(await frame.evaluate(() => document.documentElement.lang), "ko", "worklazy:set-lang must update document language");

          assertCleanEnvironment(session, "en pptx full menus");
          console.log("PASS /en PPTist (hamburger, shortcuts, export, live set-lang)");
        } finally {
          await session.context.close();
        }
      }

      // 10d. /ko docx Insert & Review Korean menus, 0 'pro review module', and Ctrl+S host download
      {
        const session = await createSession(browser, server);
        try {
          await startTrack1Flow(session, server, {
            source: "drop",
            fileName: files.docx.fileName,
            mimeType: files.docx.mimeType,
            buffer: files.docx.buffer,
          });
          await waitForTrack1Ready(session.page, "/ko/tools/office-editor/app/", "ko docx menus & Ctrl+S");
          const frame = await frameFor(session.page);

          // Open '삽입' menu and verify Korean items
          await frame.getByRole("menuitem", { name: "삽입" }).or(frame.locator("button", { hasText: /^삽입$/ })).first().click();
          await session.page.waitForTimeout(150);
          const insertHtml = await frame.evaluate(() => document.body.innerText);
          assert.equal(/Header & Footer|Horizontal Rule|Insert Table/i.test(insertHtml), false, `/ko docx Insert menu must not leave English items: ${insertHtml.slice(0, 200)}`);
          assert.equal(/pro review module/i.test(await frame.evaluate(() => document.documentElement.outerHTML)), false, "docx Insert DOM must not mention 'pro review module'");
          await session.page.keyboard.press("Escape");

          // Open '검토' menu and verify Korean items + 0 'pro review module' anywhere in DOM
          const reviewTrigger = frame.getByRole("menuitem", { name: "검토" }).or(frame.locator("button", { hasText: /^검토$/ })).first();
          await reviewTrigger.click();
          await session.page.waitForTimeout(150);
          const reviewText = await frame.evaluate(() => document.body.innerText);
          assert.equal(/Track Changes|Display for Review|Accept All|Reject All/i.test(reviewText), false, `/ko docx Review menu must not leave English items: ${reviewText.slice(0, 200)}`);
          const fullReviewHtml = await frame.evaluate(() => document.documentElement.outerHTML);
          assert.equal(/pro review module/i.test(fullReviewHtml), false, "docx Review DOM must contain 0 'pro review module' references");
          await reviewTrigger.click();
          await session.page.waitForTimeout(150);

          const editable = frame.locator('[contenteditable="true"]').first();
          await editable.click({ position: { x: 180, y: 180 } });
          await session.page.keyboard.press("Control+End");
          await session.page.keyboard.press("Enter");

          const ctrlSDownload1Promise = session.page.waitForEvent("download", { timeout: 30_000 });
          await session.page.keyboard.type("AAA");
          await session.page.keyboard.press("Control+s");
          const ctrlSBytes1 = await readDownload(await ctrlSDownload1Promise);
          const ctrlSXml1 = (await extractZipXmlText(ctrlSBytes1)).replace(/<[^>]+>/g, "");
          assert.ok(ctrlSXml1.includes("AAA"), "1st Ctrl+S inside docx iframe must download DOCX containing 'AAA'");
          await session.page.waitForFunction(
            () => !(document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
            null,
            { timeout: 10_000 },
          );

          await session.page.keyboard.type("BBB");
          await session.page.waitForFunction(
            () => (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
            null,
            { timeout: 5_000 },
          );
          const docxPlainBody = ((await editable.textContent()) || "").replace(/\u200b/g, "");
          assert.ok(
            docxPlainBody.includes("AAABBB"),
            `docx editor must preserve focus across Ctrl+S and contain 'AAABBB' without mouse re-click, got: ${docxPlainBody.slice(-80)}`,
          );

          const ctrlSDownload2Promise = session.page.waitForEvent("download", { timeout: 30_000 });
          await session.page.locator('[data-testid="office-save"]').click();
          const ctrlSBytes2 = await readDownload(await ctrlSDownload2Promise);
          const ctrlSXml2 = (await extractZipXmlText(ctrlSBytes2)).replace(/<[^>]+>/g, "");
          assert.ok(ctrlSXml2.includes("AAABBB"), "2nd saved DOCX export must contain 'AAABBB'");
          await session.page.waitForFunction(
            () => !(document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
            null,
            { timeout: 10_000 },
          );

          assertCleanEnvironment(session, "ko docx menus & Ctrl+S");
          console.log("PASS /ko docx Korean Insert/Review menus, 0 'pro review module', and Ctrl+S focus-preserving save");
        } finally {
          await session.context.close();
        }
      }

      // 10e. PPTist formula placeholder Chinese 0건 & newly inserted chart saved PPTX XML Chinese 0건
      {
        const session = await createSession(browser, server);
        try {
          await startTrack1Flow(session, server, { source: "blank", fileName: "pptx" });
          await waitForTrack1Ready(session.page, "/ko/tools/office-editor/app/", "pptist chart & formula");
          const frame = await frameFor(session.page);

          // Formula dialog placeholder check
          await frame.locator(".add-element-handler .insert-handler-item").filter({ hasText: /수식|Formula/i }).first().click();
          const latexInput = frame.locator(".latex-editor textarea").first();
          await latexInput.waitFor({ state: "visible", timeout: 10_000 });
          const placeholder = (await latexInput.getAttribute("placeholder")) || "";
          assert.ok(placeholder.length > 0, "LaTeX formula input placeholder must not be empty");
          assert.equal(CJK.test(placeholder), false, `LaTeX formula placeholder must contain 0 Chinese characters: ${placeholder}`);
          assert.deepEqual(await auditCjkDom(frame), [], "LaTeX formula dialog DOM must contain 0 Chinese characters");
          await frame.locator(".modal .mask").filter({ visible: true }).first().click({ position: { x: 5, y: 5 }, force: true });
          await session.page.waitForTimeout(200);

          // Insert chart in PPTist and verify exported PPTX XML (including any embedded workbook) has 0 Chinese characters
          await frame.locator(".add-element-handler .insert-handler-item").filter({ hasText: /차트|Chart/i }).first().click();
          const firstChart = frame.locator(".chart-pool .chart-content").first();
          await firstChart.waitFor({ state: "visible", timeout: 10_000 });
          await firstChart.click();
          await session.page.waitForTimeout(250);
          assert.deepEqual(await auditCjkDom(frame), [], "PPTist canvas after chart insertion must contain 0 Chinese characters");

          const dlPromise = session.page.waitForEvent("download", { timeout: 30_000 });
          await session.page.locator('[data-testid="office-save"]').click();
          const chartPptxBytes = await readDownload(await dlPromise);
          const exportedChartXml = await extractZipXmlText(chartPptxBytes, { includeNestedOoxml: true, excludeThemeFonts: true });
          assert.equal(CJK.test(exportedChartXml), false, `PPTist inserted chart exported XML must contain 0 Chinese characters: ${(exportedChartXml.match(/[\u4e00-\u9fff]+/g) || []).slice(0, 5)}`);

          assertCleanEnvironment(session, "pptist chart & formula");
          console.log("PASS PPTist formula placeholder & inserted chart XML contain 0 Chinese characters");
        } finally {
          await session.context.close();
        }
      }

      // 10f. PPTist immediate (<= 30ms) Ctrl+S debounce flush, focus retention without mouse re-click, and in-flight save dirty preservation
      {
        const session = await createSession(browser, server);
        try {
          await startTrack1Flow(session, server, {
            source: "drop",
            fileName: files.pptx.fileName,
            mimeType: files.pptx.mimeType,
            buffer: files.pptx.buffer,
          });
          await waitForTrack1Ready(session.page, "/ko/tools/office-editor/app/", "pptist immediate Ctrl+S & focus");
          const frame = await frameFor(session.page);

          const textElement = frame.locator(".viewport .editable-element .ProseMirror, .viewport .ProseMirror").first();
          await textElement.dblclick({ force: true });
          const editor = frame.locator('.viewport .ProseMirror[contenteditable="true"]').first();
          await editor.waitFor({ timeout: 5_000 });
          await editor.click();
          await session.page.keyboard.press("Control+End");

          const pptDownload1Promise = session.page.waitForEvent("download", { timeout: 30_000 });
          await session.page.keyboard.insertText("AAA");
          const ctrlSDelayMs = await frame.evaluate(() => {
            const started = performance.now();
            window.dispatchEvent(
              new KeyboardEvent("keydown", {
                key: "s",
                code: "KeyS",
                ctrlKey: true,
                bubbles: true,
                cancelable: true,
              }),
            );
            return Math.round((performance.now() - started) * 10) / 10;
          });
          assert.ok(ctrlSDelayMs <= 30, `PPTist immediate Ctrl+S dispatch took ${ctrlSDelayMs}ms (expected <= 30ms)`);
          const pptBytes1 = await readDownload(await pptDownload1Promise);
          const pptSlidePlain1 = await extractPptxSlidePlainText(pptBytes1);
          assert.ok(pptSlidePlain1.includes("AAA"), "1st immediate Ctrl+S PPTX slide XML must include 'AAA' without waiting 300ms");
          await session.page.waitForFunction(
            () => !(document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
            null,
            { timeout: 10_000 },
          );

          await session.page.keyboard.type("BBB");
          await session.page.waitForFunction(
            () => (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
            null,
            { timeout: 5_000 },
          );
          const pptEditorText = ((await editor.textContent()) || "").replace(/\u200b/g, "");
          assert.ok(
            pptEditorText.includes("AAABBB"),
            `PPTist editor must preserve focus across Ctrl+S and contain 'AAABBB' without mouse re-click, got: ${pptEditorText}`,
          );

          const pptDownload2Promise = session.page.waitForEvent("download", { timeout: 30_000 });
          await session.page.keyboard.press("Control+s");
          const pptBytes2 = await readDownload(await pptDownload2Promise);
          const pptSlidePlain2 = await extractPptxSlidePlainText(pptBytes2);
          assert.ok(pptSlidePlain2.includes("AAABBB"), "2nd Ctrl+S PPTX slide XML must include 'AAABBB'");
          await session.page.waitForFunction(
            () => !(document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
            null,
            { timeout: 10_000 },
          );

          // Typing additional input while exportPPTX (~200ms) is in flight must preserve unsaved state after download finishes.
          const pptInFlightDlPromise = session.page.waitForEvent("download", { timeout: 30_000 });
          await session.page.keyboard.type("C1");
          await session.page.keyboard.press("Control+s");
          await session.page.waitForTimeout(40);
          await session.page.keyboard.type("C2");
          await readDownload(await pptInFlightDlPromise);
          const pptEditorAfterInFlight = ((await editor.textContent()) || "").replace(/\u200b/g, "");
          assert.ok(
            pptEditorAfterInFlight.includes("AAABBBC1C2"),
            `PPTist editor must keep focus across repeated Ctrl+S and contain 'AAABBBC1C2', got: ${pptEditorAfterInFlight}`,
          );
          await session.page.waitForFunction(
            () => (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
            null,
            { timeout: 5_000 },
          );

          assertCleanEnvironment(session, "pptist immediate Ctrl+S & focus");
          console.log("PASS PPTist immediate Ctrl+S flush (<= 30ms), focus retention ('AAABBB'), and in-flight save dirty preservation");
        } finally {
          await session.context.close();
        }
      }
      summary.i18nAndShortcuts = {
        enDocxSheetPptist: true,
        koDocxMenusAndZeroPro: true,
        docxCtrlSDownload: true,
        pptistZeroChineseChartAndFormula: true,
        pptistImmediateCtrlSAndFocus: true,
      };
    }

    // 11. Mobile legacy formats show honest guide cards without downloading ZetaOffice.
    const mobileCases = [
      { extension: "doc", links: ["/ko/tools/table-extractor", "/ko/tools/pdf-converter/document-to-pdf", "/ko/tools/document-compare"] },
      { extension: "xls", links: ["/ko/tools/excel-merger", "/ko/tools/excel-cleaner", "/ko/tools/document-markdown", "/ko/tools/pdf-converter/document-to-pdf"] },
      { extension: "ppt", links: ["/ko/tools/pdf-converter/document-to-pdf"] },
      { extension: "odt", links: [] },
    ];
    {
      const session = await createSession(browser, server, { viewport: { width: 390, height: 844 }, hasTouch: true });
      try {
        await session.page.goto(`${server.url}/ko/tools/office-editor/app/`, { waitUntil: "domcontentloaded" });
        await session.page.waitForFunction(() => window.crossOriginIsolated === true, null, { timeout: 30_000 });
        await session.page.locator('[data-testid="office-app-landing"]').waitFor({ timeout: 30_000 });
        for (const mobileCase of mobileCases) {
          await session.page.locator('[data-testid="office-app-dropzone"] input[type="file"]').setInputFiles({
            name: `legacy-sample.${mobileCase.extension}`,
            mimeType: "application/octet-stream",
            buffer: Buffer.from(`synthetic legacy ${mobileCase.extension}`),
          });
          const guide = session.page.locator('[data-testid="office-mobile-legacy-guide"]');
          await guide.waitFor({ state: "visible", timeout: 15_000 });
          const links = await guide.locator("a").evaluateAll((elements) => elements.map((element) => element.getAttribute("href")));
          assert.deepEqual(links, mobileCase.links, `mobile ${mobileCase.extension} guide links mismatch`);
          const text = await guide.textContent();
          if (mobileCase.links.length === 0) {
            assert.ok(text.includes("PC"), `mobile ${mobileCase.extension} must honestly say to use a PC`);
            assert.ok(text.includes("모바일 도구가 없습니다"), `mobile ${mobileCase.extension} must state no mobile tool supports it`);
          }
          const overflowPx = await session.page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
          assert.equal(overflowPx, 0, `mobile ${mobileCase.extension} overflowPx must be 0`);
          const url = new URL(session.page.url());
          assert.equal(url.search, "", `mobile ${mobileCase.extension} URL query must stay empty`);
          assert.equal(url.hash, "", `mobile ${mobileCase.extension} URL hash must stay empty`);
          await session.page.waitForTimeout(150);
          assertCleanEnvironment(session, `mobile ${mobileCase.extension}`);
          await session.page.locator('[data-testid="office-mobile-legacy-file"] button').click();
          await session.page.locator('[data-testid="office-app-landing"]').waitFor({ state: "visible", timeout: 10_000 });
          console.log(`PASS mobile legacy ${mobileCase.extension}`);
        }
        summary.mobileLegacy = { formats: mobileCases.map((item) => item.extension), overflowPx: 0 };
      } finally {
        await session.context.close();
      }
    }

    console.log("ALL OFFICE TRACK 1 SMOKE CHECKS PASSED");
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await browser.close();
    await server.close();
    await plainServer.close();
  }
}

await runSmoke();
