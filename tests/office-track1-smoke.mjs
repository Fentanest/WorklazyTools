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

async function startStaticServer() {
  const headersPath = await fs.stat(path.join(distRoot, "_headers")).then(
    () => path.join(distRoot, "_headers"),
    () => path.join(projectRoot, "public", "_headers"),
  );
  const cfRules = parseAndValidateCfHeaders(await fs.readFile(headersPath, "utf8"));
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const parsed = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = decodeURIComponent(parsed.pathname);
    const cfHeaders = Object.fromEntries(resolveCfHeadersForUrl(pathname, cfRules));
    const baseHeaders = {
      ...cfHeaders,
      "cross-origin-opener-policy": "same-origin",
      "cross-origin-embedder-policy": "require-corp",
      "cache-control": "no-store",
    };
    try {
      let target = path.resolve(distRoot, `.${pathname}`);
      if (!target.startsWith(`${distRoot}${path.sep}`) && target !== distRoot) {
        requests.push({ pathname, status: 403, bytes: 0 });
        res.writeHead(403, baseHeaders);
        res.end("Forbidden");
        return;
      }
      let stat = await fs.stat(target).catch(() => null);
      if (stat?.isDirectory()) {
        if (!pathname.endsWith("/")) {
          const location = `${pathname}/${parsed.search}`;
          requests.push({ pathname, status: 308, location, bytes: 0 });
          res.writeHead(308, { ...baseHeaders, location });
          res.end();
          return;
        }
        target = path.join(target, "index.html");
        stat = await fs.stat(target).catch(() => null);
      }
      if (!stat?.isFile()) {
        requests.push({ pathname, status: 404, bytes: 0 });
        res.writeHead(404, { ...baseHeaders, "content-type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }
      const body = await fs.readFile(target);
      requests.push({ pathname, status: 200, bytes: body.length, csp: Boolean(baseHeaders["content-security-policy"]) });
      res.writeHead(200, {
        ...baseHeaders,
        "content-type": contentType(target),
        "content-length": body.length,
      });
      res.end(body);
    } catch (error) {
      requests.push({ pathname, status: 500, error: String(error), bytes: 0 });
      res.writeHead(500, baseHeaders);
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

async function createPptxBuffer(marker) {
  const pptx = new PptxGenJS();
  const slide = pptx.addSlide();
  slide.addText(marker, { x: 0.8, y: 0.8, w: 8.4, h: 1.2, fontSize: 28, bold: true, color: "1E293B" });
  slide.addText("한글 프레젠테이션 렌더링 검증 본문 2026", { x: 0.8, y: 2.3, w: 8.4, h: 1.0, fontSize: 18, color: "334155" });
  return Buffer.from(await pptx.write({ outputType: "nodebuffer" }));
}

function createCsvBuffer(marker) {
  return Buffer.from(`항목,금액,비고\n${marker},125000,정상\n한글항목,375000,확인\n`, "utf8");
}

async function readDownload(download) {
  const stream = await download.createReadStream();
  assert.ok(stream, "download stream missing");
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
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

async function createSession(browser, server, { viewport = { width: 1440, height: 900 }, hasTouch = false, locale = "ko-KR" } = {}) {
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
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  page.on("response", (response) => {
    const url = response.url();
    if (!url.startsWith(server.url)) return;
    const status = response.status();
    const relative = url.slice(server.url.length);
    if (status >= 300 && status < 400) redirects.push({ url: relative, status });
    if (status >= 400) errorResponses.push({ url: relative, status });
    if (relative.startsWith("/vendor/office-fast/") || relative.startsWith("/vendor/pptist/")) {
      const headers = response.headers();
      vendorFrameHeaders.push({
        url: relative,
        csp: headers["content-security-policy"] || "",
        corp: headers["cross-origin-resource-policy"] || "",
        xfo: headers["x-frame-options"] || "",
      });
    }
  });
  return { context, page, externalRequests, localRequests, redirects, errorResponses, consoleErrors, pageErrors, vendorFrameHeaders };
}

function assertCleanEnvironment(session, label) {
  assert.deepEqual(session.externalRequests, [], `${label}: external requests: ${JSON.stringify(session.externalRequests)}`);
  assert.deepEqual(session.consoleErrors, [], `${label}: console errors: ${JSON.stringify(session.consoleErrors)}`);
  assert.deepEqual(session.pageErrors, [], `${label}: page errors: ${JSON.stringify(session.pageErrors)}`);
  assert.deepEqual(session.errorResponses, [], `${label}: HTTP errors: ${JSON.stringify(session.errorResponses)}`);
  assert.deepEqual(session.redirects, [], `${label}: redirects: ${JSON.stringify(session.redirects)}`);
  assert.equal(session.localRequests.filter((url) => url.includes("/vendor/zetaoffice/")).length, 0, `${label}: ZetaOffice must not be requested`);
  for (const item of session.vendorFrameHeaders) {
    assert.match(item.csp, /default-src 'self'.*frame-ancestors 'self'/, `${label}: missing HTTP CSP on ${item.url}`);
    assert.equal(item.corp, "same-origin", `${label}: missing CORP on ${item.url}`);
    assert.equal(item.xfo, "SAMEORIGIN", `${label}: missing X-Frame-Options on ${item.url}`);
  }
}

async function waitForTrack1Ready(page, expectedPath, label) {
  await page.waitForURL((url) => url.pathname === expectedPath, { timeout: 30_000 });
  await page.locator('[data-tool-page="office-editor-app"]').waitFor({ timeout: 30_000 });
  await page.locator('[data-testid="office-track1-frame"]').waitFor({ timeout: 30_000 });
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

async function runSmoke() {
  const server = await startStaticServer();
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
        assert.ok(intro.fast.includes("PC") && intro.fast.includes("모바일"), "fast support scope must mention PC and mobile");
        assert.ok(intro.legacy.includes("PC"), "legacy support scope must mention PC");
        for (const forbidden of ["IronCalc", "docx-editor", "Rust WASM", "1초대", "300ms"]) {
          assert.ok(!intro.body.includes(forbidden), `intro page must not expose "${forbidden}"`);
        }
        assert.deepEqual(intro.body.match(/[\u4e00-\u9fff]/g) || [], [], "intro page must not contain Chinese UI text");
        assertCleanEnvironment(session, "intro");
        summary.intro = { adReady: true, formats: true, hiddenInternals: true };
        console.log("PASS intro page");
      } finally {
        await session.context.close();
      }
    }

    // 2. Direct app entry must not auto-download ZetaOffice.
    {
      const session = await createSession(browser, server);
      try {
        await session.page.goto(`${server.url}/ko/tools/office-editor/app/`, { waitUntil: "domcontentloaded" });
        await session.page.locator('[data-testid="office-app-landing"]').waitFor({ timeout: 30_000 });
        for (const ext of ["docx", "xlsx", "pptx"]) {
          assert.ok(await session.page.locator(`[data-testid="office-app-new-${ext}"]`).isVisible(), `direct entry blank ${ext} missing`);
        }
        assert.ok(await session.page.locator('[data-testid="office-app-dropzone"] input[type="file"]').isVisible() || await session.page.locator('[data-testid="office-app-dropzone"] input[type="file"]').count() === 1, "direct entry dropzone missing");
        await session.page.waitForTimeout(500);
        assertCleanEnvironment(session, "direct entry");
        summary.directEntry = { noDownload: true };
        console.log("PASS direct entry landing");
      } finally {
        await session.context.close();
      }
    }

    // 3. Blank document buttons from the introduction open Track 1 immediately.
    const blankCases = [
      { format: "docx", path: "/vendor/office-fast/1.0.0/docx/", name: "새 워드 문서.docx" },
      { format: "xlsx", path: "/vendor/office-fast/1.0.0/sheet/", name: "새 엑셀 시트.xlsx" },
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
        assert.ok(session.vendorFrameHeaders.length > 0, `blank ${blank.format} must load vendor assets with HTTP CSP`);
        assertCleanEnvironment(session, `blank ${blank.format}`);
        console.log(`PASS blank ${blank.format}`);
      } finally {
        await session.context.close();
      }
    }

    // 4. Dropped files open Track 1 and edit/save round-trip in docx/xlsx/pptx.
    const markers = {
      docx: "TRACK1_DOCX_한글원본_2026",
      xlsx: "TRACK1_SHEET_한글원본_2026",
      pptx: "TRACK1_PPT_한글원본_2026",
      csv: "TRACK1_CSV_한글원본_2026",
    };
    const files = {
      docx: {
        fileName: "sample-korean.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        buffer: await createDocxBuffer(markers.docx),
        path: "/vendor/office-fast/1.0.0/docx/",
        edit: "추가편집한글",
      },
      xlsx: {
        fileName: "sample-korean.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: await createXlsxBuffer(markers.xlsx),
        path: "/vendor/office-fast/1.0.0/sheet/",
        edit: "시트수정한글",
      },
      pptx: {
        fileName: "sample-korean.pptx",
        mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        buffer: await createPptxBuffer(markers.pptx),
        path: "/vendor/pptist/2.0.0/?lang=ko",
        edit: "슬라이드수정한글",
      },
      csv: {
        fileName: "sample-korean.csv",
        mimeType: "text/csv",
        buffer: createCsvBuffer(markers.csv),
        path: "/vendor/office-fast/1.0.0/sheet/",
        edit: "CSV수정한글",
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
        assert.ok(afterOpenStorage.databases.every((name) => ["worklazy-office-handoff", "worklazy-document-transition"].includes(name)), `${format} unexpected IndexedDB database: ${JSON.stringify(afterOpenStorage.databases)}`);
        assert.equal(afterOpenStorage.handoffRecords, 0, `${format} pending handoff record must be consumed`);
        if (format === "csv") {
          assertCleanEnvironment(session, "drop csv");
          console.log("PASS drop csv opens Track 1 sheet");
          continue;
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
        } else if (format === "xlsx") {
          const formulaBar = frame.locator(".ic-formula-bar-editor-wrapper").first();
          await formulaBar.click();
          await formulaBar.locator("input, textarea").first().evaluate((element) => element.select());
          await session.page.keyboard.insertText(fixture.edit);
          await session.page.keyboard.press("Enter");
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

        // Unsaved guard: leaving via the guide link must show the confirmation dialog.
        await session.page.locator('[data-testid="office-app-toolbar"] a').first().click();
        const stayButton = session.page.locator('[data-testid="unsaved-stay"]');
        await stayButton.waitFor({ state: "visible", timeout: 10_000 });
        assert.equal(new URL(session.page.url()).pathname, "/ko/tools/office-editor/app/", `${format} dirty navigation must be blocked by unsaved guard`);
        await stayButton.click();
        await stayButton.waitFor({ state: "hidden", timeout: 10_000 });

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
        const zip = await JSZip.loadAsync(bytes);
        let xmlText = "";
        for (const [name, entry] of Object.entries(zip.files)) {
          if (!entry.dir && name.endsWith(".xml")) xmlText += await entry.async("string");
        }
        const plainText = xmlText.replace(/<[^>]+>/g, "");
        assert.ok(plainText.includes(markers[format]), `${format} exported OOXML must preserve original marker`);
        assert.ok(plainText.includes(fixture.edit), `${format} exported OOXML must contain edited Korean text`);
        assert.equal(download.suggestedFilename(), fixture.fileName, `${format} download file name should remain original format`);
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

    // 5. English PPTist UI must also contain zero Chinese.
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
        const src = await session.page.locator('[data-testid="office-track1-frame"]').getAttribute("src");
        assert.equal(src, "/vendor/pptist/2.0.0/?lang=en");
        const frame = await frameFor(session.page);
        await frame.locator(".layout-content-right .tabs").waitFor({ timeout: 15_000 });
        assert.equal(await frame.evaluate(() => document.documentElement.lang), "en", "PPTist iframe language must be en");
        let hits = await auditCjkDom(frame);
        assert.deepEqual(hits, [], `PPTist English DOM must not contain Chinese: ${JSON.stringify(hits.slice(0, 10))}`);
        const tabs = frame.locator(".layout-content-right .tabs .tab");
        const tabCount = await tabs.count();
        for (let index = 0; index < tabCount; index += 1) {
          await tabs.nth(index).click();
          await session.page.waitForTimeout(150);
          hits = await auditCjkDom(frame);
          assert.deepEqual(hits, [], `PPTist English tab ${index} must not contain Chinese: ${JSON.stringify(hits.slice(0, 10))}`);
        }
        const license = session.page.locator('[data-testid="office-pptist-license"]');
        assert.ok((await license.textContent()).includes("PPTist (AGPL-3.0)"), "English host AGPL notice missing");
        // worklazy:set-lang must switch the rendered UI language live.
        await frame.evaluate(() => {
          window.postMessage({ type: "worklazy:set-lang", lang: "ko" }, "*");
        });
        await session.page.waitForFunction(() => true);
        await frame.locator("body").evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
        assert.equal(await frame.evaluate(() => document.documentElement.lang), "ko", "worklazy:set-lang must update document language");
        assertCleanEnvironment(session, "en pptx");
        summary.enPptx = { chineseUi: 0, liveLangSwitch: true };
        console.log("PASS English PPTist UI and set-lang");
      } finally {
        await session.context.close();
      }
    }

    // 6. Mobile legacy formats show honest guide cards without downloading ZetaOffice.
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
          // Remove the selected file and return to the landing state for the next format.
          await session.page.locator('[data-testid="office-mobile-legacy-file"] button').click();
          await session.page.locator('[data-testid="office-app-landing"]').waitFor({ state: "visible", timeout: 10_000 });
          console.log(`PASS mobile legacy ${mobileCase.extension}`);
        }
        summary.mobileLegacy = { formats: mobileCases.map((item) => item.extension), overflowPx: 0 };
      } finally {
        await session.context.close();
      }
    }

    // 7. Desktop legacy format request must be the only path that starts ZetaOffice downloads;
    // this smoke checks the switch button is present without downloading 264 MB.
    console.log("ALL OFFICE TRACK 1 SMOKE CHECKS PASSED");
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await browser.close();
    await server.close();
  }
}

await runSmoke();
