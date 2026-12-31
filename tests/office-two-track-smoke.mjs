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
  const server = http.createServer(async (req, res) => {
    const parsed = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = decodeURIComponent(parsed.pathname);
    const cfHeaders = useCfHeaders ? Object.fromEntries(resolveCfHeadersForUrl(pathname, cfRules)) : {};
    const baseHeaders = { ...cfHeaders, "cache-control": "no-store" };
    const isHead = req.method === "HEAD";
    try {
      let target = path.resolve(distRoot, `.${pathname}`);
      if (!target.startsWith(`${distRoot}${path.sep}`) && target !== distRoot) {
        res.writeHead(403, baseHeaders);
        res.end(isHead ? undefined : "Forbidden");
        return;
      }
      let stat = await fs.stat(target).catch(() => null);
      if (stat?.isDirectory()) {
        if (!pathname.endsWith("/")) {
          res.writeHead(308, { ...baseHeaders, location: `${pathname}/${parsed.search}` });
          res.end();
          return;
        }
        target = path.join(target, "index.html");
        stat = await fs.stat(target).catch(() => null);
      }
      if (!stat?.isFile()) {
        res.writeHead(404, { ...baseHeaders, "content-type": "text/plain; charset=utf-8" });
        res.end(isHead ? undefined : "Not Found");
        return;
      }
      if (isHead) {
        res.writeHead(200, { ...baseHeaders, "content-type": contentType(target), "content-length": stat.size });
        res.end();
        return;
      }
      const body = await fs.readFile(target);
      res.writeHead(200, { ...baseHeaders, "content-type": contentType(target), "content-length": body.length });
      res.end(body);
    } catch {
      res.writeHead(500, baseHeaders);
      res.end(isHead ? undefined : "Internal Server Error");
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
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
    <w:p><w:r><w:t>투트랙 한글 문서 본문 검증입니다.</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>`);
  return zip.generateAsync({ type: "nodebuffer" });
}

async function createXlsxBuffer(marker) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("요약");
  sheet.addRow(["항목", "금액"]);
  sheet.addRow([marker, 125000]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

async function createPptxBuffer(marker) {
  const presentation = new PptxGenJS();
  const slide = presentation.addSlide();
  slide.addText(marker, { x: 0.6, y: 0.6, w: 8, h: 1, fontSize: 24, bold: true });
  slide.addText("프레젠테이션 한글 본문 확인", { x: 0.6, y: 2.0, w: 8, h: 1, fontSize: 16 });
  return Buffer.from(await presentation.write({ outputType: "uint8array" }));
}

async function createMinimalOdsBuffer(marker) {
  const zip = new JSZip();
  zip.file("mimetype", "application/vnd.oasis.opendocument.spreadsheet", { compression: "STORE" });
  zip.file("META-INF/manifest.xml", `<?xml version="1.0" encoding="UTF-8"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0">
  <manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.spreadsheet"/>
  <manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>
</manifest:manifest>`);
  zip.file("content.xml", `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content
  xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
  xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
  xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"
  office:version="1.2">
  <office:body>
    <office:spreadsheet>
      <table:table table:name="Sheet1">
        <table:table-row>
          <table:table-cell office:value-type="string"><text:p>${marker}</text:p></table:table-cell>
          <table:table-cell office:value-type="float" office:value="42"><text:p>42</text:p></table:table-cell>
        </table:table-row>
      </table:table>
    </office:spreadsheet>
  </office:body>
</office:document-content>`);
  return zip.generateAsync({ type: "nodebuffer" });
}

function createRtfBuffer() {
  return Buffer.from("{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 NanumGothic;}}\\f0\\fs24 RTF_SMOKE_MARKER_2026 \\u54620?\\u44544?}", "ascii");
}

async function readDownload(download) {
  const filePath = await download.path();
  assert.ok(filePath, "download path must exist");
  return fs.readFile(filePath);
}

async function extractZipXmlText(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const chunks = [];
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir || !name.endsWith(".xml")) continue;
    chunks.push(await entry.async("string"));
  }
  return chunks.join("\n");
}

async function createSession(browser, server, { locale = "ko-KR", viewport = { width: 1440, height: 900 }, stubAdsense = false } = {}) {
  const context = await browser.newContext({ locale, viewport, acceptDownloads: true });
  await context.addInitScript((enableMockProviders) => {
    window.__docToken = Math.random().toString(36).slice(2);
    if (enableMockProviders) window.__WORKLAZY_MOCK_PROVIDERS__ = true;
  }, stubAdsense);
  const externalRequests = [];
  const localRequests = [];
  const errorResponses = [];
  const consoleErrors = [];
  const pageErrors = [];
  await context.route("**/*", async (route) => {
    const url = route.request().url();
    if (url.startsWith(server.url) || url.startsWith("data:") || url.startsWith("blob:")) {
      if (url.startsWith(server.url)) localRequests.push(url.slice(server.url.length));
      return route.continue();
    }
    if (stubAdsense) {
      const parsed = new URL(url);
      if (url.startsWith("https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js")) {
        return route.fulfill({
          status: 200,
          contentType: "application/javascript",
          headers: { "Access-Control-Allow-Origin": "*" },
          body: "window.adsbygoogle = window.adsbygoogle || [];",
        });
      }
      if (/^(?:www\.googletagmanager\.com|wcs\.pstatic\.net|ads-partners\.coupang\.com)$/.test(parsed.hostname)) {
        const body = parsed.hostname === "wcs.pstatic.net"
          ? "window.wcs={event(){}};window.wcs_do=function(){};"
          : parsed.hostname === "ads-partners.coupang.com"
            ? "window.PartnersCoupang={G:function(){}};"
            : "";
        return route.fulfill({
          status: 200,
          contentType: "application/javascript",
          headers: { "Access-Control-Allow-Origin": "*" },
          body,
        });
      }
    }
    externalRequests.push(url);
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
    if (response.status() >= 400) {
      errorResponses.push({ url: url.slice(server.url.length), status: response.status() });
    }
  });
  return { context, page, externalRequests, localRequests, errorResponses, consoleErrors, pageErrors };
}

function assertClean(session, label) {
  assert.deepEqual(session.externalRequests, [], `${label}: external requests detected: ${JSON.stringify(session.externalRequests)}`);
  assert.deepEqual(session.pageErrors, [], `${label}: page errors: ${JSON.stringify(session.pageErrors)}`);
  assert.deepEqual(session.consoleErrors, [], `${label}: console errors: ${JSON.stringify(session.consoleErrors)}`);
  assert.deepEqual(session.errorResponses, [], `${label}: HTTP errors: ${JSON.stringify(session.errorResponses)}`);
}

async function waitTrack1Editing(page, label) {
  await page.locator('[data-testid="office-track1-frame"]').waitFor({ state: "visible", timeout: 45_000 });
  await page.waitForFunction(
    () => document.querySelector('[data-testid="office-canvas-shell"]')?.getAttribute("data-active") === "true"
      && !document.querySelector('[data-testid="office-save"]')?.hasAttribute("disabled"),
    null,
    { timeout: 60_000 },
  );
  const alert = await page.locator('[role="alert"]').textContent().catch(() => "");
  assert.equal(alert, "", `${label}: unexpected Track 1 alert: ${alert}`);
}

async function waitCraftEditing(page, expectedApp, label) {
  const frameEl = page.locator(`[data-testid="office-craft-frame"][data-app="${expectedApp}"]`);
  await frameEl.waitFor({ state: "visible", timeout: 90_000 });
  await page.waitForFunction(
    () => document.querySelector('[data-testid="office-canvas-shell"]')?.getAttribute("data-active") === "true"
      && !document.querySelector('[data-testid="office-save"]')?.hasAttribute("disabled"),
    null,
    { timeout: 90_000 },
  );
  const alert = await page.locator('[role="alert"]').textContent().catch(() => "");
  assert.equal(alert, "", `${label}: unexpected Craft alert: ${alert}`);
  const frame = await (await frameEl.elementHandle()).contentFrame();
  assert.ok(frame, `${label}: craft contentFrame missing`);
  await frame.waitForFunction((app) => Boolean(window[app] && typeof window[app].docInspect === "function"), expectedApp, { timeout: 30_000 });
  return frame;
}

async function editTrack1Docx(page, text) {
  const frameEl = await page.locator('[data-testid="office-track1-frame"]').elementHandle();
  const frame = await frameEl.contentFrame();
  const editable = frame.locator('[contenteditable="true"]').first();
  await editable.waitFor({ state: "visible", timeout: 30_000 });
  await editable.click();
  await page.keyboard.press("End");
  await page.keyboard.type(` ${text}`);
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음")
      || (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("unsaved changes"),
    null,
    { timeout: 15_000 },
  );
}

async function editTrack1Sheet(page, text) {
  const frameEl = await page.locator('[data-testid="office-track1-frame"]').elementHandle();
  const frame = await frameEl.contentFrame();
  const formulaBar = frame.locator(".ic-formula-bar-editor-wrapper textarea, .ic-formula-bar-editor-wrapper").first();
  await formulaBar.waitFor({ state: "visible", timeout: 30_000 });
  await frame.locator(".sheet-host").first().click({ position: { x: 180, y: 150 } });
  await formulaBar.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음")
      || (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("unsaved changes"),
    null,
    { timeout: 15_000 },
  );
}

async function run() {
  const cfServer = await startStaticServer({ useCfHeaders: true });
  const plainServer = await startStaticServer({ useCfHeaders: false });
  const browser = await chromium.launch({
    executablePath: "/usr/bin/google-chrome",
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--use-gl=angle",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
    ],
  });

  const summary = {};
  try {
    const docxBuffer = await createDocxBuffer("DOCX_BASE_MARKER");
    const xlsxBuffer = await createXlsxBuffer("XLSX_BASE_MARKER");
    const pptxBuffer = await createPptxBuffer("PPTX_BASE_MARKER");
    const odsBuffer = await createMinimalOdsBuffer("ODS_BASE_MARKER");
    const rtfBuffer = createRtfBuffer();
    const docBuffer = await fs.readFile(path.join(projectRoot, "tests/fixtures/document-converters/sample.doc"));
    const xlsBuffer = await fs.readFile(path.join(projectRoot, "tests/fixtures/document-converters/sample.xls"));
    const pptBuffer = await fs.readFile(path.join(projectRoot, "tests/fixtures/document-converters/sample.ppt"));
    const csvBuffer = Buffer.from("항목,코드,금액\n사과,00123,5000\n", "utf8");

    // 1. Track 1 DOCX edit -> Save -> Switch to Track 2 (WordCraft) preserves saved edit + Discord/external open blocked + Save download + legacy cache purge.
    {
      const session = await createSession(browser, cfServer, { locale: "ko-KR" });
      try {
        await session.page.goto(`${cfServer.url}/ko/tools/office-editor/`, { waitUntil: "domcontentloaded" });
        await session.page.evaluate(async () => {
          const legacyCache = await caches.open("worklazy-office-legacy-smoke");
          await legacyCache.put(new Request("/legacy-probe.txt"), new Response("old"));
          const keepCache = await caches.open("worklazy-models-v1");
          await keepCache.put(new Request("/keep-probe.txt"), new Response("keep"));
        });
        // Intro drop -> memory handoff (ad-free) -> /ko/tools/office-editor/app/
        await session.page.locator('[data-testid="office-landing-drop"] input[type="file"]').setInputFiles({
          name: "report.docx",
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          buffer: docxBuffer,
        });
        await session.page.waitForURL((url) => url.pathname.endsWith("/ko/tools/office-editor/app/") || url.pathname.endsWith("/ko/tools/office-editor/app"), { timeout: 30_000 });
        await waitTrack1Editing(session.page, "docx track1");

        // Legacy worklazy-office-* cache must be purged while unrelated cache stays.
        const cachesAfterBoot = await session.page.evaluate(async () => caches.keys());
        assert.equal(cachesAfterBoot.includes("worklazy-office-legacy-smoke"), false, "legacy worklazy-office-* cache must be purged on app boot");
        assert.equal(cachesAfterBoot.includes("worklazy-models-v1"), true, "unrelated caches must remain intact");

        const savedMarker = "WORD_SAVED_BEFORE_TRACK2_2026";
        await editTrack1Docx(session.page, savedMarker);
        const dl1Promise = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        const dl1Bytes = await readDownload(await dl1Promise);
        assert.ok((await extractZipXmlText(dl1Bytes)).includes(savedMarker), "Track 1 saved docx must contain edit");

        // Switch to Track 2 (WordCraft) after save -> modified bytes must be forwarded.
        const switchBtn = session.page.locator('[data-testid="office-switch-legacy"]');
        const switchText = (await switchBtn.textContent()) || "";
        assert.ok(switchText.includes("46"), `WordCraft switch button must mention ~46 MB: ${switchText}`);
        await switchBtn.click();
        const wcFrame = await waitCraftEditing(session.page, "wordcraft", "track1->wordcraft");

        const wcInspect = await wcFrame.evaluate(async () => {
          const doc = await window.wordcraft.docInspect();
          const ui = await window.wordcraft.uiInspect();
          const externalBlocked = window.open("https://discord.gg/example", "_blank");
          return {
            docText: JSON.stringify(doc),
            uiLang: ui?.ui?.language,
            showDiscord: ui?.ui?.showDiscord,
            externalBlocked: externalBlocked === null,
          };
        });
        assert.ok(wcInspect.docText.includes(savedMarker), `WordCraft must receive saved Track 1 edit: ${wcInspect.docText.slice(0, 300)}`);
        assert.equal(wcInspect.uiLang, "ko", "WordCraft on /ko must use Korean UI");
        assert.equal(wcInspect.showDiscord, false, "WordCraft must hide Discord button");
        assert.equal(wcInspect.externalBlocked, true, "WordCraft frame guard must block external window.open");

        // Host Save button in Track 2 downloads valid DOCX with the preserved edit.
        const wcSavePromise = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        const wcSaveBytes = await readDownload(await wcSavePromise);
        assert.equal(wcSaveBytes[0], 0x50);
        assert.equal(wcSaveBytes[1], 0x4b);
        assert.ok((await extractZipXmlText(wcSaveBytes)).includes(savedMarker), "WordCraft host Save must preserve edit");

        assertClean(session, "docx track1->wordcraft->save");
        summary.docxTwoTrack = { savedEditForwarded: true, uiLang: "ko", externalBlocked: true, legacyCachePurged: true };
        console.log("PASS 1: DOCX Track 1(save) -> WordCraft -> Host Save + Guard + Legacy Cache Purge");
      } finally {
        await session.context.close();
      }
    }

    // 2. Track 1 XLSX edit -> Save -> GridCraft -> Track 2 -> Track 1 -> Track 2 re-switch + Ctrl+S + CSV Track 1.
    {
      const session = await createSession(browser, cfServer, { locale: "ko-KR" });
      try {
        await session.page.goto(`${cfServer.url}/ko/tools/office-editor/app/`, { waitUntil: "domcontentloaded" });
        await session.page.locator('[data-testid="office-app-dropzone"] input[type="file"]').setInputFiles({
          name: "budget.xlsx",
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          buffer: xlsxBuffer,
        });
        await waitTrack1Editing(session.page, "xlsx track1");

        const sheetMarker = "SHEET_SAVED_FOR_GRIDCRAFT_2026";
        await editTrack1Sheet(session.page, sheetMarker);
        const dl1 = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        assert.ok((await extractZipXmlText(await readDownload(await dl1))).includes(sheetMarker));

        // Switch Track 1 -> GridCraft
        await session.page.locator('[data-testid="office-switch-legacy"]').click();
        const gcFrame1 = await waitCraftEditing(session.page, "gridcraft", "track1->gridcraft");
        const gcSaveDl = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.keyboard.press("Control+s");
        const gcSavedBytes = await readDownload(await gcSaveDl);
        assert.ok((await extractZipXmlText(gcSavedBytes)).includes(sheetMarker), "GridCraft Ctrl+S save must preserve Track 1 edit");

        // Switch Track 2 -> Track 1 (accept confirmation dialog)
        session.page.once("dialog", (dialog) => dialog.accept());
        await session.page.locator('[data-testid="office-switch-track1"]').click();
        await waitTrack1Editing(session.page, "gridcraft->track1");

        // Re-switch Track 1 -> Track 2 in same session (Track 2 -> Track 1 -> Track 2)
        await session.page.locator('[data-testid="office-switch-legacy"]').click();
        const gcFrame2 = await waitCraftEditing(session.page, "gridcraft", "track2->track1->track2");
        assert.ok(gcFrame1 !== gcFrame2, "re-switch must mount a fresh GridCraft frame cleanly");

        // Also open CSV in Track 1
        session.page.once("dialog", (dialog) => dialog.accept());
        await session.page.locator('[data-testid="office-file-picker"]').setInputFiles({
          name: "codes.csv",
          mimeType: "text/csv",
          buffer: csvBuffer,
        });
        await waitTrack1Editing(session.page, "csv track1");
        assertClean(session, "xlsx roundtrip + csv");
        summary.xlsxRoundtrip = { track1To2: true, ctrlSSave: true, track2To1To2: true, csvOk: true };
        console.log("PASS 2: XLSX Track 1 -> GridCraft (Ctrl+S) -> Track 1 -> GridCraft + CSV");
      } finally {
        await session.context.close();
      }
    }

    // 3. Track 1 PPTX -> DeckCraft beta notice + Track 2 loading Cancel restores Track 1 edits & dirty state.
    {
      const session = await createSession(browser, cfServer, { locale: "ko-KR" });
      const held = [];
      try {
        await session.page.goto(`${cfServer.url}/ko/tools/office-editor/app/`, { waitUntil: "domcontentloaded" });
        await session.page.locator('[data-testid="office-app-dropzone"] input[type="file"]').setInputFiles({
          name: "deck.pptx",
          mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
          buffer: pptxBuffer,
        });
        await waitTrack1Editing(session.page, "pptx track1");
        const switchBtn = session.page.locator('[data-testid="office-switch-legacy"]');
        const btnText = (await switchBtn.textContent()) || "";
        assert.ok(btnText.includes("베타") && btnText.includes("영문 메뉴") && btnText.includes("한글 본문"), `DeckCraft button must show honest beta notice: ${btnText}`);
        await switchBtn.click();
        await waitCraftEditing(session.page, "deckcraft", "pptx->deckcraft");
        const betaBanner = (await session.page.locator('[data-testid="office-craft-beta-notice"]').textContent()) || "";
        assert.ok(betaBanner.includes("베타") && betaBanner.includes("영문 메뉴") && betaBanner.includes("한글 본문"), `DeckCraft beta banner mismatch: ${betaBanner}`);
        const dcSaveDl = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        const dcBytes = await readDownload(await dcSaveDl);
        assert.equal(dcBytes[0], 0x50);
        assert.equal(dcBytes[1], 0x4b);

        // Cancel during Track 2 download restores Track 1 unsaved edits
        await session.context.route("**/vendor/wordcraft/**/*.part-*", async (route) => {
          held.push(route);
        });
        await session.page.locator('[data-testid="office-file-picker"]').setInputFiles({
          name: "cancel-test.docx",
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          buffer: docxBuffer,
        });
        await waitTrack1Editing(session.page, "cancel docx track1");
        const unsavedMarker = "CANCEL_RECOVERY_MARKER_2026";
        await editTrack1Docx(session.page, unsavedMarker);
        await session.page.locator('[data-testid="office-switch-legacy"]').click();
        const cancelBtn = session.page.locator('[data-testid="office-cancel-download"]');
        await cancelBtn.waitFor({ state: "visible", timeout: 15_000 });
        await cancelBtn.click();
        await waitTrack1Editing(session.page, "cancel restored track1");
        await session.page.waitForFunction(
          () => (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes("저장하지 않은 변경 있음"),
          null,
          { timeout: 10_000 },
        );
        const restoredDl = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        assert.ok((await extractZipXmlText(await readDownload(await restoredDl))).includes(unsavedMarker), "cancelled Track 2 switch must restore Track 1 unsaved edits");

        assertClean(session, "deckcraft + cancel recovery");
        summary.deckcraftAndCancel = { betaNoticeHonest: true, cancelRestoredEdits: true };
        console.log("PASS 3: PPTX -> DeckCraft beta notice/save + Track 2 Cancel restores Track 1 edits");
      } finally {
        while (held.length) await held.pop().abort().catch(() => {});
        await session.context.close();
      }
    }

    // 4. Route language independence from navigator.language:
    //    4a) ko-KR browser on /en/ -> WordCraft & GridCraft English UI!
    //    4b) en-US browser on /ko/ -> WordCraft & GridCraft Korean UI!
    {
      // 4a: ko-KR browser on /en/
      const enSession = await createSession(browser, cfServer, { locale: "ko-KR" });
      try {
        await enSession.page.goto(`${cfServer.url}/en/tools/office-editor/app/`, { waitUntil: "domcontentloaded" });
        await enSession.page.locator('[data-testid="office-app-dropzone"] input[type="file"]').setInputFiles({
          name: "legacy-en.doc",
          mimeType: "application/msword",
          buffer: docBuffer,
        });
        const wcEnFrame = await waitCraftEditing(enSession.page, "wordcraft", "ko-KR browser on /en wordcraft");
        const wcEnState = await wcEnFrame.evaluate(async () => {
          const ui = await window.wordcraft.uiInspect();
          return { lang: ui?.ui?.language, src: window.location.search };
        });
        assert.equal(wcEnState.lang, "en", `ko-KR browser on /en must boot WordCraft in English: ${JSON.stringify(wcEnState)}`);
        assert.match(wcEnState.src, /lang=en/);

        await enSession.page.locator('[data-testid="office-file-picker"]').setInputFiles({
          name: "legacy-en.xls",
          mimeType: "application/vnd.ms-excel",
          buffer: xlsBuffer,
        });
        const gcEnFrame = await waitCraftEditing(enSession.page, "gridcraft", "ko-KR browser on /en gridcraft");
        const gcEnSearch = await gcEnFrame.evaluate(() => window.location.search);
        assert.match(gcEnSearch, /lang=en/);
        assertClean(enSession, "ko-KR browser on /en");
        console.log("PASS 4a: ko-KR browser on /en/ boots WordCraft & GridCraft with lang=en");
      } finally {
        await enSession.context.close();
      }

      // 4b: en-US browser on /ko/
      const koSession = await createSession(browser, cfServer, { locale: "en-US" });
      try {
        await koSession.page.goto(`${cfServer.url}/ko/tools/office-editor/app/`, { waitUntil: "domcontentloaded" });
        await koSession.page.locator('[data-testid="office-app-dropzone"] input[type="file"]').setInputFiles({
          name: "legacy-ko.doc",
          mimeType: "application/msword",
          buffer: docBuffer,
        });
        const wcKoFrame = await waitCraftEditing(koSession.page, "wordcraft", "en-US browser on /ko wordcraft");
        const wcKoState = await wcKoFrame.evaluate(async () => {
          const ui = await window.wordcraft.uiInspect();
          return { lang: ui?.ui?.language, src: window.location.search };
        });
        assert.equal(wcKoState.lang, "ko", `en-US browser on /ko must boot WordCraft in Korean: ${JSON.stringify(wcKoState)}`);
        assert.match(wcKoState.src, /lang=ko/);

        await koSession.page.locator('[data-testid="office-file-picker"]').setInputFiles({
          name: "legacy-ko.xls",
          mimeType: "application/vnd.ms-excel",
          buffer: xlsBuffer,
        });
        const gcKoFrame = await waitCraftEditing(koSession.page, "gridcraft", "en-US browser on /ko gridcraft");
        const gcKoSearch = await gcKoFrame.evaluate(() => window.location.search);
        assert.match(gcKoSearch, /lang=ko/);
        assertClean(koSession, "en-US browser on /ko");
        summary.languageIndependence = { koBrowserOnEn: "en", enBrowserOnKo: "ko" };
        console.log("PASS 4b: en-US browser on /ko/ boots WordCraft & GridCraft with lang=ko");
      } finally {
        await koSession.context.close();
      }
    }

    // 5. PC legacy auto-entry (.doc/.rtf, .xls/.ods, .ppt) with 0 auto modals + .odp honest rejection + openInOfficeEditor 30s IDB handoff.
    {
      const session = await createSession(browser, cfServer, { locale: "ko-KR", stubAdsense: true });
      let unexpectedDialogs = 0;
      session.page.on("dialog", async (dialog) => {
        unexpectedDialogs += 1;
        await dialog.dismiss();
      });
      try {
        // .odp rejected honestly on intro page
        await session.page.goto(`${cfServer.url}/ko/tools/office-editor/`, { waitUntil: "domcontentloaded" });
        await session.page.waitForSelector("script[data-worklazy-adsense]", { state: "attached", timeout: 10_000 });
        await session.page.locator('[data-testid="office-landing-drop"] input[type="file"]').setInputFiles({
          name: "slides.odp",
          mimeType: "application/vnd.oasis.opendocument.presentation",
          buffer: Buffer.from("PK\x03\x04fake-odp"),
        });
        const odpAlert = await session.page.locator('[role="alert"]').textContent({ timeout: 10_000 });
        assert.ok(odpAlert.includes(".odp") && odpAlert.includes("지원하지 않습니다"), `intro .odp rejection mismatch: ${odpAlert}`);

        // Real AdSenseLoader mounted script[data-worklazy-adsense] -> 30s documentHandoff full-reload path
        const docTokenBefore = await session.page.evaluate(() => window.__docToken);
        await session.page.locator('[data-testid="office-landing-drop"] input[type="file"]').setInputFiles({
          name: "sample.rtf",
          mimeType: "application/rtf",
          buffer: rtfBuffer,
        });
        await session.page.waitForURL((url) => url.pathname.includes("/ko/tools/office-editor/app"), { timeout: 30_000 });
        const rtfFrame = await waitCraftEditing(session.page, "wordcraft", "legacy .rtf auto entry");
        assert.notEqual(await session.page.evaluate(() => window.__docToken), docTokenBefore, "ad-bearing handoff must perform a clean full document reload");
        assert.equal(await session.page.locator("script[data-worklazy-adsense]").count(), 0, "workspace must remain ad-free after documentHandoff");
        assert.equal(await session.page.evaluate(() => sessionStorage.getItem("worklazy-document-transition:office-editor")), null, "handoff token must be deleted immediately");
        const rtfText = JSON.stringify(await rtfFrame.evaluate(() => window.wordcraft.docInspect()));
        assert.ok(rtfText.includes("RTF_SMOKE_MARKER_2026"), `RTF content not opened in WordCraft: ${rtfText.slice(0, 200)}`);

        // .ods -> GridCraft auto entry
        await session.page.locator('[data-testid="office-file-picker"]').setInputFiles({
          name: "calc.ods",
          mimeType: "application/vnd.oasis.opendocument.spreadsheet",
          buffer: odsBuffer,
        });
        await waitCraftEditing(session.page, "gridcraft", "legacy .ods auto entry");

        // .ppt -> DeckCraft auto entry + save as .pptx
        await session.page.locator('[data-testid="office-file-picker"]').setInputFiles({
          name: "legacy.ppt",
          mimeType: "application/vnd.ms-powerpoint",
          buffer: pptBuffer,
        });
        await waitCraftEditing(session.page, "deckcraft", "legacy .ppt auto entry");
        const pptSaveDl = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        const pptSaved = await pptSaveDl;
        assert.match(pptSaved.suggestedFilename(), /\.pptx$/i, `DeckCraft .ppt save must output .pptx: ${pptSaved.suggestedFilename()}`);
        const pptSavedBytes = await readDownload(pptSaved);
        assert.equal(pptSavedBytes[0], 0x50);
        assert.equal(pptSavedBytes[1], 0x4b);

        // .odp rejected honestly inside /app too
        await session.page.locator('[data-testid="office-file-picker"]').setInputFiles({
          name: "unsupported.odp",
          mimeType: "application/vnd.oasis.opendocument.presentation",
          buffer: Buffer.from("PK\x03\x04fake-odp"),
        });
        const appOdpAlert = await session.page.locator('[role="alert"]').textContent({ timeout: 10_000 });
        assert.ok(appOdpAlert.includes(".odp") && appOdpAlert.includes("지원하지 않습니다"), `app .odp rejection mismatch: ${appOdpAlert}`);

        assert.equal(unexpectedDialogs, 0, "legacy auto-entry must open with 0 auto modals");
        assertClean(session, "legacy rtf/ods/ppt + odp rejection + ad-handoff");
        summary.legacyAutoEntry = { rtf: true, ods: true, pptToPptx: true, odpRejected: true, autoModals: 0 };
        console.log("PASS 5: PC legacy auto-entry (.rtf/.ods/.ppt) + 30s IDB handoff + .odp rejection");
      } finally {
        await session.context.close();
      }
    }

    // 6. Headerless GitHub Pages simulation (plainServer) WITH root service-worker.js active!
    //    Verifies frozen public/service-worker.js:6 COEP on /tools/office-editor/app/ coexists cleanly with Track 1 & Track 2 via ensureVendorCoiServiceWorker.
    {
      const session = await createSession(browser, plainServer, { locale: "ko-KR" });
      try {
        // Visit root page first so production root /service-worker.js activates (exact GitHub Pages returning-user scenario).
        await session.page.goto(`${plainServer.url}/ko/tools/office-editor/`, { waitUntil: "networkidle" });
        await session.page.waitForFunction(async () => {
          const regs = await navigator.serviceWorker.getRegistrations();
          return regs.some((reg) => Boolean(reg.active));
        }, null, { timeout: 15_000 });

        await session.page.goto(`${plainServer.url}/ko/tools/office-editor/app/`, { waitUntil: "domcontentloaded" });
        await session.page.locator('[data-testid="office-app-landing"]').waitFor({ state: "visible", timeout: 30_000 });
        const swState = await session.page.evaluate(() => ({
          crossOriginIsolated: window.crossOriginIsolated,
          controller: navigator.serviceWorker.controller?.scriptURL || "",
        }));
        assert.equal(swState.crossOriginIsolated, true, "frozen root service-worker.js grants COEP on /tools/office-editor/app/");

        // Track 1 DOCX works under root SW + headerless server via /vendor/coi-serviceworker.js
        await session.page.locator('[data-testid="office-app-new-docx"]').click();
        await waitTrack1Editing(session.page, "plainServer + rootSW Track 1 docx");

        // Track 2 GridCraft (.xls) works under root SW + headerless server without ERR_BLOCKED_BY_RESPONSE
        await session.page.locator('[data-testid="office-file-picker"]').setInputFiles({
          name: "ghpages.xls",
          mimeType: "application/vnd.ms-excel",
          buffer: xlsBuffer,
        });
        await waitCraftEditing(session.page, "gridcraft", "plainServer + rootSW Track 2 gridcraft");
        const plainSave = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        const plainBytes = await readDownload(await plainSave);
        assert.equal(plainBytes[0], 0x50);
        assert.equal(plainBytes[1], 0x4b);

        assertClean(session, "plainServer + frozen root SW Track 1 & Track 2");
        summary.githubPagesWithFrozenRootSw = { crossOriginIsolated: swState.crossOriginIsolated, track1Ok: true, track2Ok: true };
        console.log("PASS 6: Headerless GitHub Pages + active frozen root service-worker.js Track 1 & Track 2");
      } finally {
        await session.context.close();
      }
    }

    console.log("OFFICE_TWO_TRACK_SMOKE_PASS", JSON.stringify(summary));
  } finally {
    await browser.close();
    await cfServer.close();
    await plainServer.close();
  }
}

await run();
