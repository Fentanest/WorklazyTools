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

async function createMinimalOdtBuffer(marker) {
  const zip = new JSZip();
  zip.file("mimetype", "application/vnd.oasis.opendocument.text", { compression: "STORE" });
  zip.file("META-INF/manifest.xml", `<?xml version="1.0" encoding="UTF-8"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0">
  <manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/>
  <manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>
</manifest:manifest>`);
  zip.file("content.xml", `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content
  xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
  xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"
  office:version="1.2">
  <office:body>
    <office:text>
      <text:p>${marker}</text:p>
    </office:text>
  </office:body>
</office:document-content>`);
  return zip.generateAsync({ type: "nodebuffer" });
}

async function createPresentationVariantBuffer(basePptxBuffer, presentationContentType) {
  const zip = await JSZip.loadAsync(basePptxBuffer);
  const ctFile = zip.file("[Content_Types].xml");
  assert.ok(ctFile, "base pptx must have [Content_Types].xml");
  const updatedCt = (await ctFile.async("string")).replace(
    "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml",
    presentationContentType,
  );
  zip.file("[Content_Types].xml", updatedCt);
  return zip.generateAsync({ type: "nodebuffer" });
}

async function createDocxWithDocument2Buffer(marker) {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`);
  zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document2.xml"/>
</Relationships>`);
  zip.file("word/_rels/document2.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`);
  zip.file("word/document2.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>${marker}</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>`);
  return zip.generateAsync({ type: "nodebuffer" });
}

function buildEncryptedBiffXlsBuffer() {
  const sectorSize = 512;
  const workbookStreamSize = 4096;
  const workbookSectorCount = workbookStreamSize / sectorSize;
  const totalBytes = sectorSize * (1 + 2 + workbookSectorCount);
  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);

  out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  view.setUint16(0x18, 0x003e, true);
  view.setUint16(0x1a, 0x0003, true);
  view.setUint16(0x1c, 0xfffe, true);
  view.setUint16(0x1e, 9, true);
  view.setUint16(0x20, 6, true);
  view.setUint32(0x2c, 1, true);
  view.setUint32(0x30, 1, true);
  view.setUint32(0x38, 4096, true);
  view.setUint32(0x3c, 0xfffffffe, true);
  view.setUint32(0x40, 0, true);
  view.setUint32(0x44, 0xfffffffe, true);
  view.setUint32(0x48, 0, true);
  view.setUint32(0x4c, 0, true);
  for (let i = 1; i < 109; i += 1) {
    view.setUint32(0x4c + i * 4, 0xffffffff, true);
  }

  const fatOffset = sectorSize;
  for (let i = 0; i < 128; i += 1) {
    view.setUint32(fatOffset + i * 4, 0xffffffff, true);
  }
  view.setUint32(fatOffset + 0 * 4, 0xfffffffd, true);
  view.setUint32(fatOffset + 1 * 4, 0xfffffffe, true);
  for (let s = 0; s < workbookSectorCount; s += 1) {
    const secId = 2 + s;
    const nextSec = s + 1 < workbookSectorCount ? secId + 1 : 0xfffffffe;
    view.setUint32(fatOffset + secId * 4, nextSec, true);
  }

  const writeDirEntry = (slot, name, objectType, startSecId, streamSize) => {
    const base = sectorSize * 2 + slot * 128;
    for (let i = 0; i < name.length; i += 1) {
      view.setUint16(base + i * 2, name.charCodeAt(i), true);
    }
    view.setUint16(base + name.length * 2, 0, true);
    view.setUint16(base + 0x40, (name.length + 1) * 2, true);
    out[base + 0x42] = objectType;
    out[base + 0x43] = 1;
    view.setUint32(base + 0x44, 0xffffffff, true);
    view.setUint32(base + 0x48, 0xffffffff, true);
    view.setUint32(base + 0x4c, slot === 0 ? 1 : 0xffffffff, true);
    view.setUint32(base + 0x74, startSecId, true);
    view.setUint32(base + 0x78, streamSize, true);
  };

  writeDirEntry(0, "Root Entry", 5, 0xfffffffe, 0);
  writeDirEntry(1, "Workbook", 2, 2, workbookStreamSize);

  const streamBase = sectorSize * 3;
  view.setUint16(streamBase + 0, 0x0809, true);
  view.setUint16(streamBase + 2, 16, true);
  view.setUint16(streamBase + 4, 0x0600, true);
  view.setUint16(streamBase + 6, 0x0005, true);
  view.setUint16(streamBase + 20, 0x002f, true);
  view.setUint16(streamBase + 22, 54, true);
  view.setUint16(streamBase + 24, 0x0001, true);
  view.setUint16(streamBase + 78, 0x0085, true);
  view.setUint16(streamBase + 80, 14, true);
  view.setUint32(streamBase + 82, 0xdeadbeef, true);
  view.setUint16(streamBase + 96, 0x000a, true);
  view.setUint16(streamBase + 98, 0, true);

  return Buffer.from(out);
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

function saveHookInitScript() {
  if (!location.pathname.includes("/vendor/gridcraft/")) return;
  let armed = false;
  let held = false;
  let releaseResolvers = [];
  const releaseAll = () => {
    const resolvers = releaseResolvers;
    releaseResolvers = [];
    for (const resolve of resolvers) resolve();
  };
  const disarm = () => {
    armed = false;
    held = false;
    releaseAll();
  };
  const arm = () => {
    armed = true;
  };
  const isHeld = () => held;
  const release = () => {
    held = false;
    releaseAll();
  };
  window.__wltSaveHook = { arm, disarm, isHeld, release };
  let stored;
  let wrapped = false;
  const wrapApi = (api) => {
    if (!api || typeof api.execute !== "function" || wrapped) return;
    wrapped = true;
    const origExecute = api.execute.bind(api);
    api.execute = async (cmd, params) => {
      const result = await origExecute(cmd, params);
      if (cmd === "file.saveBytes" && armed) {
        armed = false;
        held = true;
        await new Promise((resolve) => { releaseResolvers.push(resolve); });
        held = false;
      }
      return result;
    };
  };
  Object.defineProperty(window, "gridcraft", {
    configurable: true,
    enumerable: true,
    get() { return stored; },
    set(value) {
      wrapApi(value);
      stored = value;
    },
  });
}

function continuousTypingHelpers(session) {
  const checkBeforeUnloadPrevented = () =>
    session.page.evaluate(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const ev = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(ev);
      return ev.defaultPrevented;
    });
  const isToolbarDirty = () =>
    session.page.evaluate(() =>
      (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes(
        "저장하지 않은 변경 있음",
      ),
    );
  const waitActiveFileName = (expectedName, label) =>
    session.page.waitForFunction(
      (name) =>
        document.querySelector('[data-testid="office-canvas-shell"]')?.getAttribute("data-active") === "true"
        && !document.querySelector('[data-testid="office-save"]')?.hasAttribute("disabled")
        && document.querySelector('[data-testid="office-toolbar-document"] strong')?.textContent === name,
      expectedName,
      { timeout: 90_000 },
    ).catch((err) => {
      throw new Error(`${label}: active file ${expectedName} did not settle (${err.message})`);
    });
  const waitToolbarDirty = (expected, label) =>
    session.page.waitForFunction(
      (exp) =>
        ((document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes(
          "저장하지 않은 변경 있음",
        )) === exp,
      expected,
      { timeout: 15_000 },
    ).catch((err) => {
      throw new Error(`${label}: expected dirty=${expected} (${err.message})`);
    });
  return { checkBeforeUnloadPrevented, isToolbarDirty, waitActiveFileName, waitToolbarDirty };
}

async function verifyGridCraftSaveSnapshotRace(session) {
  const { checkBeforeUnloadPrevented, isToolbarDirty, waitActiveFileName, waitToolbarDirty } = continuousTypingHelpers(session);
  const attempts = 2;
  const smallWorkbook = new ExcelJS.Workbook();
  const smallSheet = smallWorkbook.addWorksheet("Sheet1");
  for (let r = 1; r <= 3; r += 1) {
    smallSheet.addRow([`LEFT_SRC_${r}`, `RIGHT_INIT_${r}`, `STRIKE_TARGET_${r}`]);
  }
  const smallXlsxBuffer = Buffer.from(await smallWorkbook.xlsx.writeBuffer());
  const extractGridParts = async (buffer) => {
    const zip = await JSZip.loadAsync(buffer);
    const parts = [];
    for (const name of ["xl/worksheets/sheet1.xml", "xl/sharedStrings.xml", "xl/styles.xml"]) {
      const entry = zip.files[name];
      parts.push(entry && !entry.dir ? await entry.async("string") : null);
    }
    return JSON.stringify(parts);
  };

  await session.page.locator('[data-testid="office-file-picker"]').setInputFiles({
    name: "snapshot-hook-sheet.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: smallXlsxBuffer,
  });
  await waitTrack1Editing(session.page, "13e gridcraft snapshot-hook track1");
  await waitActiveFileName("snapshot-hook-sheet.xlsx", "13e gridcraft snapshot-hook track1 name");
  await session.page.locator('[data-testid="office-switch-legacy"]').click();
  const frame = await waitCraftEditing(session.page, "gridcraft", "13e gridcraft snapshot-hook xlsx");
  await waitActiveFileName("snapshot-hook-sheet.xlsx", "13e gridcraft snapshot-hook craft name");
  await frame.waitForFunction(() => Boolean(window.__wltSaveHook), null, { timeout: 10_000 });
  const ui = await frame.evaluate(() => window.gridcraft.uiInspect());
  const rect = Array.isArray(ui?.grid) ? ui.grid : [28, 215, 1100, 545];
  const b2Position = { x: Math.round(rect[0] + 100), y: Math.round(rect[1] + 25) };
  const focusCell = async (expectedCell) => {
    await frame.locator("#gridcraft_canvas").click({ position: b2Position });
    await frame.waitForFunction(async (cell) => (await window.gridcraft.docInspect())?.activeCell === cell, expectedCell, { timeout: 10_000 });
  };
  const focusC2 = async () => {
    await focusCell("B2");
    await session.page.keyboard.press("ArrowRight");
    await frame.waitForFunction(async () => (await window.gridcraft.docInspect())?.activeCell === "C2", null, { timeout: 10_000 });
  };
  const editFocusedCell = async (text) => {
    await session.page.keyboard.press("F2");
    await frame.waitForFunction(async () => (await window.gridcraft.uiInspect())?.editor !== null, null, { timeout: 10_000 });
    await session.page.keyboard.press("Control+a");
    await session.page.keyboard.type(text, { delay: 15 });
    await session.page.keyboard.press("Enter");
    await frame.waitForFunction(async () => (await window.gridcraft.uiInspect())?.editor === null, null, { timeout: 10_000 });
  };
  const liveGridParts = async () => {
    const liveBase64 = await frame.evaluate(async () => {
      const result = await window.gridcraft.execute("file.saveBytes", { format: "xlsx" });
      return typeof result?.base64 === "string"
        ? result.base64
        : (typeof result?.data === "string" ? result.data : "");
    });
    assert.ok(liveBase64, "13e gridcraft snapshot-hook live saveBytes must return xlsx payload");
    return extractGridParts(Buffer.from(liveBase64, "base64"));
  };

  await focusCell("B2");
  await editFocusedCell("RIGHT_CLEAN_2");
  await waitToolbarDirty(true, "13e gridcraft snapshot-hook pre-clean-save");
  const cleanDl = session.page.waitForEvent("download", { timeout: 60_000 });
  await session.page.keyboard.press("Control+s");
  const cleanSaved = await extractGridParts(await readDownload(await cleanDl));
  assert.ok(cleanSaved.includes("RIGHT_CLEAN_2"), "13e gridcraft snapshot-hook clean save must contain edited value");
  await waitToolbarDirty(false, "13e gridcraft snapshot-hook after clean save");
  await session.page.waitForTimeout(600);
  assert.equal(await isToolbarDirty(), false, "13e gridcraft snapshot-hook clean save must have 0 false-positive dirty");
  assert.equal(await checkBeforeUnloadPrevented(), false, "13e gridcraft snapshot-hook clean save must clear beforeunload");

  let postSnapshotHits = 0;
  try {
    await focusCell("B2");
    await editFocusedCell("RIGHT_PRE_R");
    await waitToolbarDirty(true, "13e gridcraft snapshot-hook pre-r-save");
    await focusCell("B2");
    await frame.evaluate(() => window.__wltSaveHook.arm());
    const rDownload = session.page.waitForEvent("download", { timeout: 60_000 });
    await session.page.keyboard.press("Control+s");
    await frame.waitForFunction(() => window.__wltSaveHook.isHeld() === true, null, { timeout: 15_000 });
    await session.page.keyboard.press("Control+r");
    await frame.waitForFunction(
      async () => (await window.gridcraft.execute("cell.get", { cell: "B2" }))?.input === "LEFT_SRC_2",
      null,
      { timeout: 10_000 },
    );
    await frame.evaluate(() => window.__wltSaveHook.release());
    const savedBuffer = await readDownload(await rDownload);
    const savedBody = await extractGridParts(savedBuffer);
    const liveBody = await liveGridParts();
    assert.notEqual(savedBody, liveBody, "13e gridcraft Ctrl+R after save snapshot must differ from the saved snapshot");
    assert.ok(savedBody.includes("RIGHT_PRE_R"), "13e gridcraft Ctrl+R snapshot must contain the pre-save edit");
    assert.ok(liveBody.includes("LEFT_SRC_2"), "13e gridcraft live document must contain the Ctrl+R right-fill result");
    postSnapshotHits += 1;
    await session.page.waitForTimeout(600);
    assert.equal(await isToolbarDirty(), true, "13e gridcraft post-snapshot Ctrl+R must keep unsaved indicator");
    assert.equal(await checkBeforeUnloadPrevented(), true, "13e gridcraft post-snapshot Ctrl+R must preserve beforeunload guard");

    await focusC2();
    await editFocusedCell("STRIKE_PRE_5");
    await waitToolbarDirty(true, "13e gridcraft snapshot-hook pre-5-save");
    await focusC2();
    await frame.evaluate(() => window.__wltSaveHook.arm());
    const fiveDownload = session.page.waitForEvent("download", { timeout: 60_000 });
    await session.page.keyboard.press("Control+s");
    await frame.waitForFunction(() => window.__wltSaveHook.isHeld() === true, null, { timeout: 15_000 });
    await session.page.keyboard.press("Control+5");
    await frame.waitForFunction(
      async () => (await window.gridcraft.execute("cell.get", { cell: "C2" }))?.style?.font?.strike === true,
      null,
      { timeout: 10_000 },
    );
    await frame.evaluate(() => window.__wltSaveHook.release());
    const savedBuffer5 = await readDownload(await fiveDownload);
    const savedBody5 = await extractGridParts(savedBuffer5);
    const liveBody5 = await liveGridParts();
    assert.notEqual(savedBody5, liveBody5, "13e gridcraft Ctrl+5 after save snapshot must differ from the saved snapshot");
    assert.ok(savedBody5.includes("STRIKE_PRE_5"), "13e gridcraft Ctrl+5 snapshot must contain the pre-save edit");
    assert.ok(savedBody5.includes("LEFT_SRC_2"), "13e gridcraft Ctrl+5 snapshot must include the prior Ctrl+R edit");
    postSnapshotHits += 1;
    await session.page.waitForTimeout(600);
    assert.equal(await isToolbarDirty(), true, "13e gridcraft post-snapshot Ctrl+5 must keep unsaved indicator");
    assert.equal(await checkBeforeUnloadPrevented(), true, "13e gridcraft post-snapshot Ctrl+5 must preserve beforeunload guard");
  } finally {
    await frame.evaluate(() => { window.__wltSaveHook.disarm(); });
  }
  assert.equal(postSnapshotHits, attempts, `13e gridcraft post-snapshot edits must be hit deterministically: ${postSnapshotHits}/${attempts}`);

  const finalDl = session.page.waitForEvent("download", { timeout: 60_000 });
  await session.page.keyboard.press("Control+s");
  const finalSaved = await extractGridParts(await readDownload(await finalDl));
  const finalLive = await liveGridParts();
  assert.equal(finalSaved, finalLive, "13e gridcraft final clean save must include post-snapshot edits");
  assert.ok(finalSaved.includes("LEFT_SRC_2"), "13e gridcraft final save must include the Ctrl+R edit");
  assert.ok(finalSaved.includes("STRIKE_PRE_5"), "13e gridcraft final save must include the Ctrl+5 pre-edit");
  await waitToolbarDirty(false, "13e gridcraft snapshot-hook final clean save");
  assert.equal(await isToolbarDirty(), false, "13e gridcraft snapshot-hook final save must clear unsaved indicator");
  assert.equal(await checkBeforeUnloadPrevented(), false, "13e gridcraft snapshot-hook final save must clear beforeunload");
  return { attempts, postSnapshotHits, lost: 0 };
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
    if ((process.env.OFFICE_SMOKE_ONLY || "").trim() === "13e") {
      const session = await createSession(browser, cfServer, { locale: "ko-KR" });
      try {
        await session.context.addInitScript(saveHookInitScript);
        await session.page.goto(`${cfServer.url}/ko/tools/office-editor/app/`, { waitUntil: "domcontentloaded" });
        const gridcraftLargeCtrlR = await verifyGridCraftSaveSnapshotRace(session);
        assertClean(session, "13e gridcraft save snapshot hook");
        summary.postSaveContinuousTyping = { gridcraftLargeCtrlR };
        console.log(`PASS 13e: deterministic GridCraft saveBytes snapshot hook ${JSON.stringify(gridcraftLargeCtrlR)}`);
      } finally {
        await session.context.close();
      }
      console.log("OFFICE_TWO_TRACK_SMOKE_PASS", JSON.stringify(summary));
      return;
    }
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

    // 7. Track 2 edit -> Host Save -> Switch to Track 1 -> Re-switch to Track 2 preserves edits across DOCX, XLSX, and PPTX (including 2 slides).
    {
      const session = await createSession(browser, cfServer, { locale: "ko-KR" });
      try {
        await session.page.goto(`${cfServer.url}/ko/tools/office-editor/app/`, { waitUntil: "domcontentloaded" });

        // 7a: DOCX
        const docxRoundtripMarker = "CRAFT_DOCX_SAVED_ROUNDTRIP_2026";
        await session.page.locator('[data-testid="office-app-dropzone"] input[type="file"]').setInputFiles({
          name: "roundtrip.docx",
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          buffer: docxBuffer,
        });
        await waitTrack1Editing(session.page, "7a docx track1");
        await session.page.locator('[data-testid="office-switch-legacy"]').click();
        const wc1 = await waitCraftEditing(session.page, "wordcraft", "7a track1->wordcraft");
        await wc1.evaluate(async (marker) => {
          await window.wordcraft.execute("text.insert", { text: ` ${marker} ` });
        }, docxRoundtripMarker);
        const wcDl1 = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        assert.ok((await extractZipXmlText(await readDownload(await wcDl1))).includes(docxRoundtripMarker));

        session.page.once("dialog", (d) => d.accept());
        await session.page.locator('[data-testid="office-switch-track1"]').click();
        await waitTrack1Editing(session.page, "7a wordcraft->track1");
        await session.page.locator('[data-testid="office-switch-legacy"]').click();
        const wc2 = await waitCraftEditing(session.page, "wordcraft", "7a track1->wordcraft again");
        const wc2InspectText = JSON.stringify(await wc2.evaluate(() => window.wordcraft.docInspect()));
        assert.ok(wc2InspectText.includes(docxRoundtripMarker), `WordCraft re-switch lost saved edit: ${wc2InspectText.slice(0, 300)}`);
        const wcDl2 = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        assert.ok((await extractZipXmlText(await readDownload(await wcDl2))).includes(docxRoundtripMarker));

        // 7b: XLSX
        const xlsxRoundtripMarker = "CRAFT_XLSX_SAVED_ROUNDTRIP_2026";
        await session.page.locator('[data-testid="office-file-picker"]').setInputFiles({
          name: "roundtrip.xlsx",
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          buffer: xlsxBuffer,
        });
        await waitTrack1Editing(session.page, "7b xlsx track1");
        await session.page.locator('[data-testid="office-switch-legacy"]').click();
        const gc1 = await waitCraftEditing(session.page, "gridcraft", "7b track1->gridcraft");
        await gc1.evaluate(async (marker) => {
          await window.gridcraft.execute("cell.set", { cell: "C5", input: marker });
        }, xlsxRoundtripMarker);
        const gcDl1 = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        assert.ok((await extractZipXmlText(await readDownload(await gcDl1))).includes(xlsxRoundtripMarker));

        session.page.once("dialog", (d) => d.accept());
        await session.page.locator('[data-testid="office-switch-track1"]').click();
        await waitTrack1Editing(session.page, "7b gridcraft->track1");
        await session.page.locator('[data-testid="office-switch-legacy"]').click();
        const gc2 = await waitCraftEditing(session.page, "gridcraft", "7b track1->gridcraft again");
        const gc2InspectText = JSON.stringify(await gc2.evaluate(() => window.gridcraft.docInspect()));
        assert.ok(gc2InspectText.includes("C5"), `GridCraft re-switch used range mismatch: ${gc2InspectText.slice(0, 300)}`);
        const gcDl2 = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        assert.ok((await extractZipXmlText(await readDownload(await gcDl2))).includes(xlsxRoundtripMarker));

        // 7c: PPTX (add 2nd slide)
        const pptxSlide2Marker = "CRAFT_PPTX_SLIDE2_2026";
        await session.page.locator('[data-testid="office-file-picker"]').setInputFiles({
          name: "roundtrip.pptx",
          mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
          buffer: pptxBuffer,
        });
        await waitTrack1Editing(session.page, "7c pptx track1");
        await session.page.locator('[data-testid="office-switch-legacy"]').click();
        const dc1 = await waitCraftEditing(session.page, "deckcraft", "7c track1->deckcraft");
        const dc1AfterAdd = await dc1.evaluate(async (marker) => {
          await window.deckcraft.execute("slide.new", {});
          await window.deckcraft.execute("shape.insert", {
            preset: "roundRect",
            rect: [100, 100, 340, 120],
            text: marker,
          });
          return window.deckcraft.docInspect();
        }, pptxSlide2Marker);
        assert.equal(dc1AfterAdd.slides.length, 2, "DeckCraft must have 2 slides after slide.new");
        const dcDl1 = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        const dcSaved1 = await readDownload(await dcDl1);
        assert.ok((await extractZipXmlText(dcSaved1)).includes(pptxSlide2Marker));

        session.page.once("dialog", (d) => d.accept());
        await session.page.locator('[data-testid="office-switch-track1"]').click();
        await waitTrack1Editing(session.page, "7c deckcraft->track1");
        await session.page.locator('[data-testid="office-switch-legacy"]').click();
        const dc2 = await waitCraftEditing(session.page, "deckcraft", "7c track1->deckcraft again");
        const dc2Doc = await dc2.evaluate(() => window.deckcraft.docInspect());
        assert.equal(dc2Doc.slides.length, 2, `DeckCraft re-switch must preserve 2 slides: ${JSON.stringify(dc2Doc)}`);
        const dcDl2 = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        const dcSaved2Xml = await extractZipXmlText(await readDownload(await dcDl2));
        assert.ok(dcSaved2Xml.includes(pptxSlide2Marker), "DeckCraft re-switch saved PPTX must preserve slide 2 text");

        assertClean(session, "craft edit->save->track1->craft 3 formats");
        summary.craftSavedRoundtrip = { docx: true, xlsx: true, pptxSlides: dc2Doc.slides.length };
        console.log("PASS 7: Craft Edit -> Save -> Track 1 -> Craft preserves DOCX, XLSX, and 2-slide PPTX");
      } finally {
        await session.context.close();
      }
    }

    // 8. CP949 CSV -> Cancel during GridCraft switch -> Re-switch to GridCraft preserves Korean text and leading-zero string "00123".
    {
      const session = await createSession(browser, cfServer, { locale: "ko-KR" });
      const held = [];
      const cp949CsvBuffer = Buffer.from([
        199, 215, 184, 241, 44, 196, 218, 181, 229, 10,
        187, 231, 176, 250, 44, 48, 48, 49, 50, 51, 10,
      ]);
      const holdGridCraftParts = async (route) => {
        held.push(route);
      };
      try {
        await session.page.goto(`${cfServer.url}/ko/tools/office-editor/app/`, { waitUntil: "domcontentloaded" });
        await session.page.locator('[data-testid="office-app-dropzone"] input[type="file"]').setInputFiles({
          name: "cp949-items.csv",
          mimeType: "text/csv",
          buffer: cp949CsvBuffer,
        });
        await waitTrack1Editing(session.page, "8 cp949 csv track1");
        const csvNotice = (await session.page.locator('[data-testid="office-track1-csv-notice"]').textContent()) || "";
        assert.ok(csvNotice.includes("CP949"), `Expected CP949 CSV notice: ${csvNotice}`);

        await session.context.route("**/vendor/gridcraft/**/*.part-*", holdGridCraftParts);
        await session.page.locator('[data-testid="office-switch-legacy"]').click();
        const cancelBtn = session.page.locator('[data-testid="office-cancel-download"]');
        await cancelBtn.waitFor({ state: "visible", timeout: 15_000 });
        await cancelBtn.click();
        await waitTrack1Editing(session.page, "8 cp949 cancel restored track1");

        await session.context.unroute("**/vendor/gridcraft/**/*.part-*", holdGridCraftParts);
        while (held.length) await held.pop().abort().catch(() => {});

        await session.page.locator('[data-testid="office-switch-legacy"]').click();
        const gcFrame = await waitCraftEditing(session.page, "gridcraft", "8 cp949 re-switch gridcraft");
        const gcDoc = await gcFrame.evaluate(() => window.gridcraft.docInspect());
        assert.equal(gcDoc.trust, "fromFile");

        const saveDl = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        const savedXlsxBytes = await readDownload(await saveDl);
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(savedXlsxBytes);
        const sheet = wb.worksheets[0];
        assert.equal(String(sheet.getCell(1, 1).value ?? ""), "항목");
        assert.equal(String(sheet.getCell(1, 2).value ?? ""), "코드");
        assert.equal(String(sheet.getCell(2, 1).value ?? ""), "사과");
        assert.equal(sheet.getCell(2, 2).value, "00123", "leading zero string 00123 must remain intact");

        assertClean(session, "cp949 csv cancel and re-switch");
        summary.cp949CancelReswitch = { koreanPreserved: true, leadingZero: "00123" };
        console.log("PASS 8: CP949 CSV Cancel + Re-switch to GridCraft preserves Korean & leading-zero 00123");
      } finally {
        await session.context.unroute("**/vendor/gridcraft/**/*.part-*", holdGridCraftParts).catch(() => {});
        while (held.length) await held.pop().abort().catch(() => {});
        await session.context.close();
      }
    }

    // 9. Four consecutive edit-save cycles (1: top Save, 2: top Save without conversion mis-notice, 3: canvas Ctrl+S, 4: top Save)
    //    with craftDirty reactivation verified on every subsequent edit across .ppt, .potx, .ppsx, .odt, .rtf, and .xls.
    {
      const session = await createSession(browser, cfServer, { locale: "ko-KR" });
      try {
        await session.page.goto(`${cfServer.url}/ko/tools/office-editor/app/`, { waitUntil: "domcontentloaded" });
        const odtBuffer = await createMinimalOdtBuffer("ODT_CONSEC_BASE_2026");
        const potxBuffer = await createPresentationVariantBuffer(
          pptxBuffer,
          "application/vnd.openxmlformats-officedocument.presentationml.template.main+xml",
        );
        const ppsxBuffer = await createPresentationVariantBuffer(
          pptxBuffer,
          "application/vnd.openxmlformats-officedocument.presentationml.slideshow.main+xml",
        );

        const multiSaveCases = [
          {
            ext: "ppt",
            stem: "consec-ppt",
            mimeType: "application/vnd.ms-powerpoint",
            buffer: pptBuffer,
            app: "deckcraft",
            targetExt: "pptx",
            requiredXmlEntry: "ppt/presentation.xml",
          },
          {
            ext: "potx",
            stem: "consec-potx",
            mimeType: "application/vnd.openxmlformats-officedocument.presentationml.template",
            buffer: potxBuffer,
            app: "deckcraft",
            targetExt: "pptx",
            requiredXmlEntry: "ppt/presentation.xml",
            checkPresentationMainCt: true,
          },
          {
            ext: "ppsx",
            stem: "consec-ppsx",
            mimeType: "application/vnd.openxmlformats-officedocument.presentationml.slideshow",
            buffer: ppsxBuffer,
            app: "deckcraft",
            targetExt: "pptx",
            requiredXmlEntry: "ppt/presentation.xml",
            checkPresentationMainCt: true,
          },
          {
            ext: "odt",
            stem: "consec-odt",
            mimeType: "application/vnd.oasis.opendocument.text",
            buffer: odtBuffer,
            app: "wordcraft",
            targetExt: "docx",
            requiredXmlEntry: "word/document.xml",
          },
          {
            ext: "rtf",
            stem: "consec-rtf",
            mimeType: "application/rtf",
            buffer: rtfBuffer,
            app: "wordcraft",
            targetExt: "docx",
            requiredXmlEntry: "word/document.xml",
          },
          {
            ext: "xls",
            stem: "consec-xls",
            mimeType: "application/vnd.ms-excel",
            buffer: xlsBuffer,
            app: "gridcraft",
            targetExt: "xlsx",
            requiredXmlEntry: "xl/workbook.xml",
          },
        ];

        const consecutiveReport = {};
        for (let caseIdx = 0; caseIdx < multiSaveCases.length; caseIdx += 1) {
          const tc = multiSaveCases[caseIdx];
          const inputLocator = caseIdx === 0
            ? session.page.locator('[data-testid="office-app-dropzone"] input[type="file"]')
            : session.page.locator('[data-testid="office-file-picker"]');
          await inputLocator.setInputFiles({
            name: `${tc.stem}.${tc.ext}`,
            mimeType: tc.mimeType,
            buffer: tc.buffer,
          });
          const frame = await waitCraftEditing(session.page, tc.app, `9 ${tc.ext} -> ${tc.app}`);
          const expectedOutName = `${tc.stem}.${tc.targetExt}`;
          const markers = [];

          for (let round = 1; round <= 4; round += 1) {
            const canvasFocusPos = tc.app === "wordcraft" ? { x: 500, y: 420 } : { x: 240, y: 200 };
            if (round === 2) {
              await frame.locator(`#${tc.app}_canvas`).click({ position: canvasFocusPos });
              await session.page.waitForTimeout(550);
              const idleToolbar = (await session.page.locator('[data-testid="office-toolbar-document"]').textContent()) || "";
              assert.equal(
                idleToolbar.includes("저장하지 않은 변경 있음"),
                false,
                `${tc.ext} round 2 plain click must not falsely set craftDirty: ${idleToolbar}`,
              );
            }

            const marker = `CONSEC_${tc.ext.toUpperCase()}_R${round}_2026`;
            markers.push(marker);
            if (tc.app === "deckcraft") {
              await frame.evaluate(
                async ({ m, r }) => {
                  await window.deckcraft.execute("shape.insert", {
                    preset: "roundRect",
                    rect: [60, 40 + r * 55, 420, 44],
                    text: m,
                  });
                },
                { m: marker, r: round },
              );
            } else if (tc.app === "wordcraft") {
              await frame.locator("#wordcraft_canvas").click({ position: canvasFocusPos });
              await frame.evaluate(async (m) => {
                await window.wordcraft.execute("text.insert", { text: `\n${m}` });
              }, marker);
            } else {
              await frame.evaluate(
                async ({ cell, m }) => {
                  await window.gridcraft.execute("cell.set", { cell, input: m });
                },
                { cell: `E${round + 1}`, m: marker },
              );
            }

            await session.page.waitForFunction(
              () =>
                (document.querySelector('[data-testid="office-toolbar-document"]')?.textContent || "").includes(
                  "저장하지 않은 변경 있음",
                ),
              null,
              { timeout: 15_000 },
            );

            const dlPromise = session.page.waitForEvent("download", { timeout: 30_000 });
            if (round === 3) {
              await frame.locator(`#${tc.app}_canvas`).click({ position: canvasFocusPos });
              await session.page.keyboard.press("Control+s");
            } else {
              await session.page.locator('[data-testid="office-save"]').click();
            }
            const dl = await dlPromise;
            assert.equal(
              dl.suggestedFilename(),
              expectedOutName,
              `${tc.ext} round ${round} must download ${expectedOutName}, got ${dl.suggestedFilename()}`,
            );
            assert.doesNotMatch(dl.suggestedFilename(), /\.(deckcraft|odt|rtf|ppt|potx|ppsx|xls)$/i);

            await session.page.waitForFunction(
              (expectedName) => {
                const docNode = document.querySelector('[data-testid="office-toolbar-document"]');
                const text = docNode?.textContent || "";
                const title = docNode?.querySelector("strong")?.textContent || "";
                return title === expectedName && !text.includes("저장하지 않은 변경 있음");
              },
              expectedOutName,
              { timeout: 15_000 },
            );

            const currentOpMsg =
              (await session.page
                .locator('[data-testid="office-progress-region"] .ui-operation-current-message')
                .textContent()) || "";
            if (round === 1) {
              assert.ok(
                currentOpMsg.includes(`원본 .${tc.ext.toUpperCase()}`) && currentOpMsg.includes(tc.targetExt.toUpperCase()),
                `${tc.ext} round 1 must display conversion notice: ${currentOpMsg}`,
              );
            } else {
              assert.equal(
                currentOpMsg.trim(),
                "저장한 파일을 내려받았습니다.",
                `${tc.ext} round ${round} must not show bogus conversion notice: ${currentOpMsg}`,
              );
            }

            const dlBytes = await readDownload(dl);
            assert.equal(dlBytes[0], 0x50);
            assert.equal(dlBytes[1], 0x4b);
            const zip = await JSZip.loadAsync(dlBytes, { checkCRC32: true });
            assert.equal(zip.file("mimetype"), null, `${tc.ext} round ${round} must not output non-OOXML mimetype`);
            assert.equal(zip.file("presentation.json"), null, `${tc.ext} round ${round} must not output .deckcraft`);
            assert.ok(
              zip.file(tc.requiredXmlEntry),
              `${tc.ext} round ${round} saved archive must contain ${tc.requiredXmlEntry}`,
            );
            if (tc.checkPresentationMainCt) {
              const ctXml = await zip.file("[Content_Types].xml").async("string");
              assert.match(
                ctXml,
                /PartName="\/ppt\/presentation\.xml"[^>]*ContentType="application\/vnd\.openxmlformats-officedocument\.presentationml\.presentation\.main\+xml"/,
                `${tc.ext} round ${round} must normalize presentation.xml ContentType to presentation.main+xml`,
              );
            }
            const allXml = await extractZipXmlText(dlBytes);
            for (const prevMarker of markers) {
              assert.ok(
                allXml.includes(prevMarker),
                `${tc.ext} round ${round} saved OOXML must contain ${prevMarker}`,
              );
            }
          }
          consecutiveReport[tc.ext] = { target: expectedOutName, rounds: 4, dirtyReactivated: true };
        }

        assertClean(session, "4-round consecutive save + dirty reactivation across 6 legacy formats");
        summary.consecutiveSaves = consecutiveReport;
        console.log("PASS 9: 4-round consecutive saves + craftDirty reactivation across .ppt/.potx/.ppsx/.odt/.rtf/.xls");
      } finally {
        await session.context.close();
      }
    }

    // 10. Genuine corrupted .doc, .xls, .ppt and BIFF FILEPASS encrypted .xls transition to honest error alerts.
    {
      const session = await createSession(browser, cfServer, { locale: "ko-KR" });
      try {
        await session.page.goto(`${cfServer.url}/ko/tools/office-editor/app/`, { waitUntil: "domcontentloaded" });
        const badCases = [
          {
            name: "corrupt.doc",
            mimeType: "application/msword",
            buffer: Buffer.from("not-a-valid-doc-container"),
            expectedAlert: "문서를 열지 못했습니다",
          },
          {
            name: "corrupt.xls",
            mimeType: "application/vnd.ms-excel",
            buffer: Buffer.from([0x13, 0x00, 0x07, 0xff, 0x02, 0x1b, 0x80, 0x00, 0x41]),
            expectedAlert: "문서를 열지 못했습니다",
          },
          {
            name: "corrupt.ppt",
            mimeType: "application/vnd.ms-powerpoint",
            buffer: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x01]),
            expectedAlert: "문서를 열지 못했습니다",
          },
          {
            name: "encrypted-biff.xls",
            mimeType: "application/vnd.ms-excel",
            buffer: buildEncryptedBiffXlsBuffer(),
            expectedAlert: "암호가 걸린 문서",
          },
        ];
        for (let idx = 0; idx < badCases.length; idx += 1) {
          const item = badCases[idx];
          const inputLocator = idx === 0
            ? session.page.locator('[data-testid="office-app-dropzone"] input[type="file"]')
            : session.page.locator('[data-testid="office-file-picker"]');
          await inputLocator.setInputFiles({
            name: item.name,
            mimeType: item.mimeType,
            buffer: item.buffer,
          });
          await session.page.waitForFunction(
            (expectedName) =>
              document.querySelector('[data-testid="office-toolbar-document"] strong')?.textContent === expectedName
              && Array.from(document.querySelectorAll('[data-testid="office-app-toolbar"] button')).some((btn) =>
                (btn.textContent || "").includes("다시 시도"),
              )
              && Boolean(document.querySelector('[role="alert"]')),
            item.name,
            { timeout: 90_000 },
          );
          const alertText = (await session.page.locator('[role="alert"]').textContent()) || "";
          assert.ok(
            alertText.includes(item.expectedAlert),
            `${item.name} must show honest alert (${item.expectedAlert}): ${alertText}`,
          );
          const activeAttr = await session.page.locator('[data-testid="office-canvas-shell"]').getAttribute("data-active");
          assert.equal(activeAttr, "false", `${item.name} must not enter active editing state`);
          const opText = (await session.page.locator('[data-testid="office-progress-region"]').textContent()) || "";
          assert.equal(opText.includes("문서를 열었습니다"), false, `${item.name} must never claim document opened: ${opText}`);
        }

        assertClean(session, "corrupted doc/xls/ppt and encrypted xls honest error");
        summary.corruptedRejected = { doc: true, xls: true, ppt: true, encryptedBiffXls: true };
        console.log("PASS 10: Corrupted .doc / .xls / .ppt and BIFF FILEPASS encrypted .xls transition to honest role=alert errors");
      } finally {
        await session.context.close();
      }
    }

    // 11. GridCraft .xls/.ods automatic English modal dismissed (message === null) + Korean compatibility notice banner + DeckCraft Korean font pre-registered before open.
    {
      const session = await createSession(browser, cfServer, { locale: "ko-KR" });
      try {
        await session.page.goto(`${cfServer.url}/ko/tools/office-editor/app/`, { waitUntil: "domcontentloaded" });

        // .xls in GridCraft
        await session.page.locator('[data-testid="office-app-dropzone"] input[type="file"]').setInputFiles({
          name: "compat.xls",
          mimeType: "application/vnd.ms-excel",
          buffer: xlsBuffer,
        });
        const gcXlsFrame = await waitCraftEditing(session.page, "gridcraft", "11 .xls gridcraft");
        const xlsUi = await gcXlsFrame.evaluate(() => window.gridcraft.uiInspect());
        assert.equal(xlsUi?.message ?? null, null, `.xls open must have 0 blocking modal: ${JSON.stringify(xlsUi?.message)}`);
        const xlsCompat = (await session.page.locator('[data-testid="office-craft-compat-notice"]').textContent()) || "";
        assert.ok(xlsCompat.includes("구형 엑셀(.xls) 호환 안내") && xlsCompat.includes(".xlsx"), `.xls compat banner mismatch: ${xlsCompat}`);

        // .ods in GridCraft
        await session.page.locator('[data-testid="office-file-picker"]').setInputFiles({
          name: "compat.ods",
          mimeType: "application/vnd.oasis.opendocument.spreadsheet",
          buffer: odsBuffer,
        });
        const gcOdsFrame = await waitCraftEditing(session.page, "gridcraft", "11 .ods gridcraft");
        const odsUi = await gcOdsFrame.evaluate(() => window.gridcraft.uiInspect());
        assert.equal(odsUi?.message ?? null, null, `.ods open must have 0 blocking modal: ${JSON.stringify(odsUi?.message)}`);
        const odsCompat = (await session.page.locator('[data-testid="office-craft-compat-notice"]').textContent()) || "";
        assert.ok(odsCompat.includes("ODS 호환 안내") && odsCompat.includes(".xlsx"), `.ods compat banner mismatch: ${odsCompat}`);

        // DeckCraft Korean font pre-registered before open finishes
        await session.page.locator('[data-testid="office-file-picker"]').setInputFiles({
          name: "korean-font.ppt",
          mimeType: "application/vnd.ms-powerpoint",
          buffer: pptBuffer,
        });
        const dcFrame = await waitCraftEditing(session.page, "deckcraft", "11 deckcraft fonts ready");
        const fontsReady = await dcFrame.evaluate(() => window.__worklazyFontsReady === true);
        assert.equal(fontsReady, true, "DeckCraft must finish Korean font registration before open completes");

        assertClean(session, "gridcraft modal dismissal + compat banner + deckcraft font pre-registration");
        summary.compatAndFonts = { xlsModalNull: true, odsModalNull: true, compatBanners: true, deckcraftFontsReady: true };
        console.log("PASS 11: GridCraft .xls/.ods 0 modal + Korean compat banners + DeckCraft Korean font pre-registration");
      } finally {
        await session.context.close();
      }
    }

    // 12. Real-world content-first 6 Office variants open cleanly and save as valid target OOXML:
    //     (1) HTML table .xls, (2) Korean delimited text .xls (CP949 & UTF-8), (3) XLSX in .xls,
    //     (4) DOCX in .doc & HTML in .doc, (5) PPTX in .ppt, (6) word/document2.xml .docx (Track 1 -> WordCraft -> save).
    {
      const session = await createSession(browser, cfServer, { locale: "ko-KR" });
      try {
        await session.page.goto(`${cfServer.url}/ko/tools/office-editor/app/`, { waitUntil: "domcontentloaded" });

        // 12-1: HTML table .xls -> GridCraft (modal null + compat banner + .xlsx save & cell verification)
        const htmlTableXls = Buffer.from(
          `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><table><tr><th>부서</th><th>매출</th></tr><tr><td>영업1팀</td><td>125000</td></tr></table></body></html>`,
          "utf8",
        );
        await session.page.locator('[data-testid="office-app-dropzone"] input[type="file"]').setInputFiles({
          name: "erp-report.xls",
          mimeType: "application/vnd.ms-excel",
          buffer: htmlTableXls,
        });
        const gcHtmlFrame = await waitCraftEditing(session.page, "gridcraft", "12-1 html .xls gridcraft");
        const htmlXlsUi = await gcHtmlFrame.evaluate(() => window.gridcraft.uiInspect());
        assert.equal(htmlXlsUi?.message ?? null, null, `HTML .xls must dismiss import modal: ${JSON.stringify(htmlXlsUi?.message)}`);
        const htmlXlsCompat = (await session.page.locator('[data-testid="office-craft-compat-notice"]').textContent()) || "";
        assert.ok(htmlXlsCompat.includes("구형 엑셀(.xls) 호환 안내"), `HTML .xls compat banner mismatch: ${htmlXlsCompat}`);
        const htmlSaveDl = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        const htmlSaved = await htmlSaveDl;
        assert.equal(htmlSaved.suggestedFilename(), "erp-report.xlsx");
        const htmlWb = new ExcelJS.Workbook();
        await htmlWb.xlsx.load(await readDownload(htmlSaved));
        assert.equal(String(htmlWb.worksheets[0].getCell(1, 1).value ?? ""), "부서");
        assert.equal(String(htmlWb.worksheets[0].getCell(2, 1).value ?? ""), "영업1팀");
        assert.equal(Number(htmlWb.worksheets[0].getCell(2, 2).value), 125000);

        // 12-2: Korean delimited text .xls (CP949 CSV & UTF-8 TSV) -> GridCraft (modal null + .xlsx save & Korean preserved)
        const cp949DelimitedXls = Buffer.from([
          199, 215, 184, 241, 44, 196, 218, 181, 229, 10,
          187, 231, 176, 250, 44, 48, 48, 49, 50, 51, 10,
        ]);
        await session.page.locator('[data-testid="office-file-picker"]').setInputFiles({
          name: "delimited-ko.xls",
          mimeType: "application/vnd.ms-excel",
          buffer: cp949DelimitedXls,
        });
        const gcDelimFrame = await waitCraftEditing(session.page, "gridcraft", "12-2 delimited .xls gridcraft");
        const delimUi = await gcDelimFrame.evaluate(() => window.gridcraft.uiInspect());
        assert.equal(delimUi?.message ?? null, null, `Delimited .xls must have 0 modal: ${JSON.stringify(delimUi?.message)}`);
        const delimSaveDl = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        const delimSaved = await delimSaveDl;
        assert.equal(delimSaved.suggestedFilename(), "delimited-ko.xlsx");
        const delimWb = new ExcelJS.Workbook();
        await delimWb.xlsx.load(await readDownload(delimSaved));
        assert.equal(String(delimWb.worksheets[0].getCell(1, 1).value ?? ""), "항목");
        assert.equal(String(delimWb.worksheets[0].getCell(1, 2).value ?? ""), "코드");
        assert.equal(String(delimWb.worksheets[0].getCell(2, 1).value ?? ""), "사과");

        // 12-3: XLSX bytes saved as .xls -> GridCraft + .xlsx save
        await session.page.locator('[data-testid="office-file-picker"]').setInputFiles({
          name: "xlsx-inside.xls",
          mimeType: "application/vnd.ms-excel",
          buffer: xlsxBuffer,
        });
        await waitCraftEditing(session.page, "gridcraft", "12-3 xlsx-in-.xls gridcraft");
        const xlsxInXlsDl = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        const xlsxInXlsOut = await xlsxInXlsDl;
        assert.equal(xlsxInXlsOut.suggestedFilename(), "xlsx-inside.xlsx");
        assert.ok((await extractZipXmlText(await readDownload(xlsxInXlsOut))).includes("XLSX_BASE_MARKER"));

        // 12-4a: DOCX bytes saved as .doc -> WordCraft + .docx save
        await session.page.locator('[data-testid="office-file-picker"]').setInputFiles({
          name: "docx-inside.doc",
          mimeType: "application/msword",
          buffer: docxBuffer,
        });
        await waitCraftEditing(session.page, "wordcraft", "12-4a docx-in-.doc wordcraft");
        const docxInDocDl = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        const docxInDocOut = await docxInDocDl;
        assert.equal(docxInDocOut.suggestedFilename(), "docx-inside.docx");
        assert.ok((await extractZipXmlText(await readDownload(docxInDocOut))).includes("DOCX_BASE_MARKER"));

        // 12-4b: HTML document saved as .doc -> WordCraft + .docx save
        const htmlDocBuffer = Buffer.from(
          `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><h1>공문서HTML표제</h1><p>HTML_DOC_BODY_한글검증</p></body></html>`,
          "utf8",
        );
        await session.page.locator('[data-testid="office-file-picker"]').setInputFiles({
          name: "html-notice.doc",
          mimeType: "application/msword",
          buffer: htmlDocBuffer,
        });
        await waitCraftEditing(session.page, "wordcraft", "12-4b html .doc wordcraft");
        const htmlDocDl = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        const htmlDocOut = await htmlDocDl;
        assert.equal(htmlDocOut.suggestedFilename(), "html-notice.docx");
        const htmlDocOutXml = await extractZipXmlText(await readDownload(htmlDocOut));
        assert.ok(htmlDocOutXml.includes("HTML_DOC_BODY_한글검증"), "HTML .doc saved as .docx must preserve Korean body");

        // 12-5: PPTX bytes saved as .ppt -> DeckCraft + .pptx save
        await session.page.locator('[data-testid="office-file-picker"]').setInputFiles({
          name: "pptx-inside.ppt",
          mimeType: "application/vnd.ms-powerpoint",
          buffer: pptxBuffer,
        });
        await waitCraftEditing(session.page, "deckcraft", "12-5 pptx-in-.ppt deckcraft");
        const pptxInPptDl = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        const pptxInPptOut = await pptxInPptDl;
        assert.equal(pptxInPptOut.suggestedFilename(), "pptx-inside.pptx");
        assert.ok((await extractZipXmlText(await readDownload(pptxInPptOut))).includes("PPTX_BASE_MARKER"));

        // 12-6: DOCX with _rels/.rels -> word/document2.xml (Track 1 open -> switch to WordCraft -> .docx save)
        const doc2Marker = "DOC2_DYNAMIC_RELS_SMOKE_한글";
        const doc2Buffer = await createDocxWithDocument2Buffer(doc2Marker);
        await session.page.locator('[data-testid="office-file-picker"]').setInputFiles({
          name: "nondefault-part.docx",
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          buffer: doc2Buffer,
        });
        await waitTrack1Editing(session.page, "12-6 word/document2.xml track1");
        await session.page.locator('[data-testid="office-switch-legacy"]').click();
        const wcDoc2Frame = await waitCraftEditing(session.page, "wordcraft", "12-6 word/document2.xml wordcraft");
        const wcDoc2Text = JSON.stringify(await wcDoc2Frame.evaluate(() => window.wordcraft.docInspect()));
        assert.ok(wcDoc2Text.includes(doc2Marker), `WordCraft must open word/document2.xml body: ${wcDoc2Text.slice(0, 300)}`);
        const doc2SaveDl = session.page.waitForEvent("download", { timeout: 30_000 });
        await session.page.locator('[data-testid="office-save"]').click();
        const doc2Saved = await doc2SaveDl;
        assert.equal(doc2Saved.suggestedFilename(), "nondefault-part.docx");
        assert.ok((await extractZipXmlText(await readDownload(doc2Saved))).includes(doc2Marker));

        assertClean(session, "content-first 6 variants open and save");
        summary.contentFirstVariants = {
          htmlXls: true,
          delimitedXls: true,
          xlsxInXls: true,
          docxAndHtmlInDoc: true,
          pptxInPpt: true,
          document2Docx: true,
        };
        console.log("PASS 12: Content-first 6 Office variants (HTML/CSV .xls, XLSX-in-.xls, DOCX/HTML-in-.doc, PPTX-in-.ppt, word/document2.xml .docx) open & save");
      } finally {
        await session.context.close();
      }
    }

    // 13. Clean Ctrl+S (0 false-positive dirty, beforeunload cleared) and immediate continuous typing (0.25s intervals)
    //     right after Ctrl+S across WordCraft (.docx & .odt), GridCraft (.xlsx), and DeckCraft (.pptx):
    //     unsaved indicator and beforeunload defaultPrevented remain true, trailing text is absent from the first save
    //     snapshot, and trailing text remains alive in the editor.
    {
      const session = await createSession(browser, cfServer, { locale: "ko-KR" });
      try {
        await session.context.addInitScript(saveHookInitScript);
        await session.page.goto(`${cfServer.url}/ko/tools/office-editor/app/`, { waitUntil: "domcontentloaded" });
        const odtRaceBuffer = await createMinimalOdtBuffer("ODT_CONTINUOUS_BASE_2026");

        const { checkBeforeUnloadPrevented, isToolbarDirty, waitActiveFileName, waitToolbarDirty } = continuousTypingHelpers(session);

        // 13a & 13b: WordCraft (.docx and .odt)
        const wordcraftCases = [
          {
            key: "docx",
            fileName: "continuous-word.docx",
            mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            buffer: docxBuffer,
            viaTrack1: true,
          },
          {
            key: "odt",
            fileName: "continuous-word.odt",
            mimeType: "application/vnd.oasis.opendocument.text",
            buffer: odtRaceBuffer,
            viaTrack1: false,
          },
        ];

        for (let idx = 0; idx < wordcraftCases.length; idx += 1) {
          const wcCase = wordcraftCases[idx];
          const tag = wcCase.key.toUpperCase();
          const inputLocator = idx === 0
            ? session.page.locator('[data-testid="office-app-dropzone"] input[type="file"]')
            : session.page.locator('[data-testid="office-file-picker"]');
          await inputLocator.setInputFiles({
            name: wcCase.fileName,
            mimeType: wcCase.mimeType,
            buffer: wcCase.buffer,
          });
          if (wcCase.viaTrack1) {
            await waitTrack1Editing(session.page, `13 wordcraft ${wcCase.key} track1`);
            await waitActiveFileName(wcCase.fileName, `13 wordcraft ${wcCase.key} track1 name`);
            await session.page.locator('[data-testid="office-switch-legacy"]').click();
          }
          const wcFrame = await waitCraftEditing(session.page, "wordcraft", `13 wordcraft ${wcCase.key}`);
          await waitActiveFileName(wcCase.fileName, `13 wordcraft ${wcCase.key} craft name`);
          await wcFrame.locator("#wordcraft_canvas").click({ position: { x: 500, y: 420 } });
          await session.page.keyboard.press("End");

          const cleanMarker = `WC_CLEAN_${tag}_2026`;
          await session.page.keyboard.type(` ${cleanMarker}`, { delay: 15 });
          await waitToolbarDirty(true, `wordcraft ${wcCase.key} pre-clean-save`);
          assert.equal(await checkBeforeUnloadPrevented(), true, `wordcraft ${wcCase.key} dirty must prevent beforeunload`);

          const cleanDlPromise = session.page.waitForEvent("download", { timeout: 30_000 });
          await session.page.keyboard.press("Control+s");
          const cleanXml = await extractZipXmlText(await readDownload(await cleanDlPromise));
          assert.ok(cleanXml.includes(cleanMarker), `wordcraft ${wcCase.key} clean save must contain ${cleanMarker}`);
          await waitToolbarDirty(false, `wordcraft ${wcCase.key} after clean save`);
          await session.page.waitForTimeout(600);
          assert.equal(await isToolbarDirty(), false, `wordcraft ${wcCase.key} clean save must have 0 false-positive dirty`);
          assert.equal(await checkBeforeUnloadPrevented(), false, `wordcraft ${wcCase.key} clean save must clear beforeunload`);

          const preBurstMarker = `WC_PRE_${tag}_2026`;
          await session.page.keyboard.type(` ${preBurstMarker}`, { delay: 15 });
          await waitToolbarDirty(true, `wordcraft ${wcCase.key} pre-burst`);

          const burstDlPromise = session.page.waitForEvent("download", { timeout: 30_000 });
          await session.page.keyboard.press("Control+s");
          const burstTokens = [1, 2, 3, 4].map((n) => `WC_TAIL${n}_${tag}`);
          for (let step = 0; step < burstTokens.length; step += 1) {
            if (step > 0) await session.page.waitForTimeout(250);
            await session.page.keyboard.type(` ${burstTokens[step]}`);
          }
          const firstSavedXml = await extractZipXmlText(await readDownload(await burstDlPromise));
          await session.page.waitForTimeout(600);
          assert.equal(
            await isToolbarDirty(),
            true,
            `wordcraft ${wcCase.key} continuous typing across Ctrl+S must keep unsaved indicator`,
          );
          assert.equal(
            await checkBeforeUnloadPrevented(),
            true,
            `wordcraft ${wcCase.key} continuous typing across Ctrl+S must preserve beforeunload guard`,
          );
          assert.ok(firstSavedXml.includes(preBurstMarker), `wordcraft ${wcCase.key} first save must keep pre-save edit`);
          const trailingToken = burstTokens.at(-1);
          assert.equal(
            firstSavedXml.includes(trailingToken),
            false,
            `wordcraft ${wcCase.key} first save must not include trailing post-save token`,
          );
          const liveDocText = JSON.stringify(await wcFrame.evaluate(() => window.wordcraft.docInspect()));
          assert.ok(
            liveDocText.includes(trailingToken),
            `wordcraft ${wcCase.key} editor must retain trailing post-save token`,
          );

          const flushDlPromise = session.page.waitForEvent("download", { timeout: 30_000 });
          await session.page.keyboard.press("Control+s");
          const flushXml = await extractZipXmlText(await readDownload(await flushDlPromise));
          assert.ok(flushXml.includes(trailingToken), `wordcraft ${wcCase.key} follow-up save must persist trailing token`);
          await waitToolbarDirty(false, `wordcraft ${wcCase.key} follow-up clean save`);
          assert.equal(await checkBeforeUnloadPrevented(), false);
        }

        // 13c: GridCraft (.xlsx)
        {
          await session.page.locator('[data-testid="office-file-picker"]').setInputFiles({
            name: "continuous-sheet.xlsx",
            mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            buffer: xlsxBuffer,
          });
          await waitTrack1Editing(session.page, "13c gridcraft xlsx track1");
          await waitActiveFileName("continuous-sheet.xlsx", "13c gridcraft track1 name");
          await session.page.locator('[data-testid="office-switch-legacy"]').click();
          const gcFrame = await waitCraftEditing(session.page, "gridcraft", "13c gridcraft xlsx");
          await waitActiveFileName("continuous-sheet.xlsx", "13c gridcraft craft name");
          const gcUi = await gcFrame.evaluate(() => window.gridcraft.uiInspect());
          const gridRect = Array.isArray(gcUi?.grid) ? gcUi.grid : [28, 215, 1100, 545];
          const cellClickPos = {
            x: Math.round(gridRect[0] + 220),
            y: Math.round(gridRect[1] + 55),
          };
          await gcFrame.locator("#gridcraft_canvas").click({ position: cellClickPos });

          const gcCleanMarker = "GC_CLEAN_XLSX_2026";
          await session.page.keyboard.press("F2");
          await gcFrame.waitForFunction(
            async () => (await window.gridcraft.uiInspect())?.editor !== null,
            null,
            { timeout: 10_000 },
          );
          await session.page.keyboard.type(gcCleanMarker, { delay: 15 });
          await session.page.keyboard.press("Enter");
          await waitToolbarDirty(true, "gridcraft xlsx pre-clean-save");
          assert.equal(await checkBeforeUnloadPrevented(), true);

          const gcCleanDl = session.page.waitForEvent("download", { timeout: 30_000 });
          await session.page.keyboard.press("Control+s");
          const gcCleanXml = await extractZipXmlText(await readDownload(await gcCleanDl));
          assert.ok(gcCleanXml.includes(gcCleanMarker), "gridcraft clean save must contain committed cell value");
          await waitToolbarDirty(false, "gridcraft xlsx after clean save");
          await session.page.waitForTimeout(600);
          assert.equal(await isToolbarDirty(), false, "gridcraft clean save must have 0 false-positive dirty");
          assert.equal(await checkBeforeUnloadPrevented(), false, "gridcraft clean save must clear beforeunload");

          const gcPreMarker = "GC_PRE_XLSX_2026";
          await session.page.keyboard.press("F2");
          await gcFrame.waitForFunction(
            async () => (await window.gridcraft.uiInspect())?.editor !== null,
            null,
            { timeout: 10_000 },
          );
          await session.page.keyboard.type(gcPreMarker, { delay: 15 });
          await session.page.keyboard.press("Enter");
          await waitToolbarDirty(true, "gridcraft xlsx pre-burst");

          const gcBurstDl = session.page.waitForEvent("download", { timeout: 30_000 });
          await session.page.keyboard.press("Control+s");
          const gcTokens = ["GCTAIL1", "GCTAIL2", "GCTAIL3", "GCTAIL4"];
          for (let step = 0; step < gcTokens.length; step += 1) {
            if (step > 0) await session.page.waitForTimeout(250);
            await session.page.keyboard.type(gcTokens[step], { delay: 15 });
          }
          const gcFirstXml = await extractZipXmlText(await readDownload(await gcBurstDl));
          await session.page.waitForTimeout(600);
          assert.equal(await isToolbarDirty(), true, "gridcraft continuous typing across Ctrl+S must keep unsaved indicator");
          assert.equal(await checkBeforeUnloadPrevented(), true, "gridcraft continuous typing across Ctrl+S must preserve beforeunload guard");
          assert.ok(gcFirstXml.includes(gcPreMarker), "gridcraft first save must include pre-save cell edit");
          const gcTrailing = gcTokens.at(-1);
          assert.equal(gcFirstXml.includes(gcTrailing), false, "gridcraft first save must not include trailing post-save token");

          const gcLiveEditor = await gcFrame.evaluate(() => window.gridcraft.uiInspect());
          assert.ok(
            String(gcLiveEditor?.editor?.text ?? "").includes(gcTrailing),
            `gridcraft live cell editor must retain trailing post-save token: ${JSON.stringify(gcLiveEditor?.editor)}`,
          );
          await session.page.keyboard.press("Enter");

          const gcFlushDl = session.page.waitForEvent("download", { timeout: 30_000 });
          await session.page.keyboard.press("Control+s");
          const gcFlushXml = await extractZipXmlText(await readDownload(await gcFlushDl));
          assert.ok(gcFlushXml.includes(gcTrailing), "gridcraft follow-up save must persist trailing post-save cell value");
          await waitToolbarDirty(false, "gridcraft follow-up clean save");
          assert.equal(await checkBeforeUnloadPrevented(), false);
        }

        // 13d: DeckCraft (.pptx)
        {
          await session.page.locator('[data-testid="office-file-picker"]').setInputFiles({
            name: "continuous-slides.pptx",
            mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            buffer: pptxBuffer,
          });
          await waitTrack1Editing(session.page, "13d deckcraft pptx track1");
          await waitActiveFileName("continuous-slides.pptx", "13d deckcraft track1 name");
          await session.page.locator('[data-testid="office-switch-legacy"]').click();
          const dcFrame = await waitCraftEditing(session.page, "deckcraft", "13d deckcraft pptx");
          await waitActiveFileName("continuous-slides.pptx", "13d deckcraft craft name");
          const dcBetaNotice = (await session.page.locator('[data-testid="office-craft-beta-notice"]').textContent()) || "";
          assert.ok(
            dcBetaNotice.includes("첫 글자 입력 전까지 한글이 임시 기호로 보일 수 있으나"),
            `DeckCraft beta banner must include textbox placeholder glyph guidance: ${dcBetaNotice}`,
          );
          const dcUi = await dcFrame.evaluate(() => window.deckcraft.uiInspect());
          const slideRect = Array.isArray(dcUi?.slideRect) ? dcUi.slideRect : [320, 190, 738, 415];
          const textBoxPos = {
            x: Math.round(slideRect[0] + slideRect[2] * 0.2),
            y: Math.round(slideRect[1] + slideRect[3] * 0.18),
          };
          await dcFrame.locator("#deckcraft_canvas").click({ position: textBoxPos });
          await session.page.waitForTimeout(100);
          await dcFrame.locator("#deckcraft_canvas").dblclick({ position: textBoxPos });
          await dcFrame.waitForFunction(
            async () => (await window.deckcraft.docInspect())?.selection?.text !== null,
            null,
            { timeout: 10_000 },
          );
          await session.page.keyboard.press("End");

          const dcCleanMarker = "DC_CLEAN_PPTX_2026";
          await session.page.keyboard.type(` ${dcCleanMarker}`, { delay: 15 });
          await waitToolbarDirty(true, "deckcraft pptx pre-clean-save");
          assert.equal(await checkBeforeUnloadPrevented(), true);

          const dcCleanDl = session.page.waitForEvent("download", { timeout: 30_000 });
          await session.page.keyboard.press("Control+s");
          const dcCleanXml = await extractZipXmlText(await readDownload(await dcCleanDl));
          assert.ok(dcCleanXml.includes(dcCleanMarker), "deckcraft clean save must contain typed slide text");
          await waitToolbarDirty(false, "deckcraft pptx after clean save");
          await session.page.waitForTimeout(600);
          assert.equal(await isToolbarDirty(), false, "deckcraft clean save must have 0 false-positive dirty");
          assert.equal(await checkBeforeUnloadPrevented(), false, "deckcraft clean save must clear beforeunload");

          const dcPreMarker = "DC_PRE_PPTX_2026";
          await session.page.keyboard.type(` ${dcPreMarker}`, { delay: 15 });
          await waitToolbarDirty(true, "deckcraft pptx pre-burst");

          const dcBurstDl = session.page.waitForEvent("download", { timeout: 30_000 });
          await session.page.keyboard.press("Control+s");
          const dcTokens = ["DC_TAIL1", "DC_TAIL2", "DC_TAIL3", "DC_TAIL4"];
          for (let step = 0; step < dcTokens.length; step += 1) {
            if (step > 0) await session.page.waitForTimeout(250);
            await session.page.keyboard.type(` ${dcTokens[step]}`);
          }
          const dcFirstXml = await extractZipXmlText(await readDownload(await dcBurstDl));
          await session.page.waitForTimeout(600);
          assert.equal(await isToolbarDirty(), true, "deckcraft continuous typing across Ctrl+S must keep unsaved indicator");
          assert.equal(await checkBeforeUnloadPrevented(), true, "deckcraft continuous typing across Ctrl+S must preserve beforeunload guard");
          assert.ok(dcFirstXml.includes(dcPreMarker), "deckcraft first save must include pre-save slide text");
          const dcTrailing = dcTokens.at(-1);
          assert.equal(dcFirstXml.includes(dcTrailing), false, "deckcraft first save must not include trailing post-save token");

          const dcFlushDl = session.page.waitForEvent("download", { timeout: 30_000 });
          await session.page.keyboard.press("Control+s");
          const dcFlushXml = await extractZipXmlText(await readDownload(await dcFlushDl));
          assert.ok(dcFlushXml.includes(dcTrailing), "deckcraft editor must retain trailing post-save text and save it on follow-up");
          await waitToolbarDirty(false, "deckcraft follow-up clean save");
          assert.equal(await checkBeforeUnloadPrevented(), false);
        }

        const gridcraftLargeCtrlR = await verifyGridCraftSaveSnapshotRace(session);

        assertClean(session, "post-save continuous typing dirty & beforeunload preservation");
        summary.postSaveContinuousTyping = {
          wordcraftDocx: true,
          wordcraftOdt: true,
          gridcraftXlsx: true,
          deckcraftPptx: true,
          gridcraftLargeCtrlR,
        };
        console.log("PASS 13: Clean Ctrl+S + immediate 0.25s continuous typing preserves dirty & beforeunload across WordCraft (.docx/.odt), GridCraft (.xlsx), and DeckCraft (.pptx)");
      } finally {
        await session.context.close();
      }
    }

    // 14. Craft font picker readiness:
    //     - WordCraft 0.22.0 with uninstalled Malgun Gothic Korean+English DOCX:
    //       fonts ready, font.list includes bundled+NanumGothic families, ribbon ComboBox & dropdown & Ctrl+D Font Dialog
    //       never stall on "Loading fonts", and picking a font via the UI dropdown updates format.state and saved DOCX.
    //     - DeckCraft 0.21.0 with text shape selected:
    //       font ComboBox never stalls on "Loading fonts", both normally and when NanumGothic-Regular.ttf is unavailable.
    {
      const malgunDocxZip = new JSZip();
      malgunDocxZip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`);
      malgunDocxZip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`);
      malgunDocxZip.file("word/_rels/document.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`);
      malgunDocxZip.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:r>
        <w:rPr><w:rFonts w:ascii="Malgun Gothic" w:hAnsi="Malgun Gothic" w:eastAsia="Malgun Gothic"/></w:rPr>
        <w:t>한글 글꼴 피커 회귀 검증 Hello World</w:t>
      </w:r>
    </w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>`);
      const malgunDocxBuffer = await malgunDocxZip.generateAsync({ type: "nodebuffer" });

      const malgunPptx = new PptxGenJS();
      malgunPptx.addSlide().addText("한글 프레젠테이션 글꼴 검증 Hello", {
        x: 0.6,
        y: 0.6,
        w: 8,
        h: 1.2,
        fontSize: 28,
        fontFace: "Malgun Gothic",
      });
      const malgunPptxBuffer = Buffer.from(await malgunPptx.write({ outputType: "uint8array" }));

      const hasLoadingFontsNode = (tree) =>
        (tree?.nodes || []).some((node) => JSON.stringify(node).toLowerCase().includes("loading fonts"));

      const wcSession = await createSession(browser, cfServer, { locale: "ko-KR" });
      try {
        await wcSession.page.addInitScript(() => {
          window.__craftFontsReady = [];
          window.addEventListener("message", (event) => {
            if (event.data?.type === "worklazy:craft-fonts-ready") {
              window.__craftFontsReady.push(event.data.app);
            }
          });
        });
        await wcSession.page.goto(`${cfServer.url}/ko/tools/office-editor/app/`, { waitUntil: "domcontentloaded" });
        await wcSession.page.locator('[data-testid="office-app-dropzone"] input[type="file"]').setInputFiles({
          name: "malgun-font-picker.docx",
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          buffer: malgunDocxBuffer,
        });
        await waitTrack1Editing(wcSession.page, "14 wordcraft malgun track1");
        await wcSession.page.locator('[data-testid="office-switch-legacy"]').click();
        const wcFrame = await waitCraftEditing(wcSession.page, "wordcraft", "14 wordcraft malgun");
        await wcFrame.waitForFunction(() => window.__worklazyFontsReady === true, null, { timeout: 30_000 });
        await wcSession.page.waitForFunction(
          () => Array.isArray(window.__craftFontsReady) && window.__craftFontsReady.includes("wordcraft"),
          null,
          { timeout: 15_000 },
        );

        const wcFontList = await wcFrame.evaluate(() => window.wordcraft.execute("font.list", { all: true }));
        const wcFamilies = Array.isArray(wcFontList?.families) ? wcFontList.families : [];
        for (const requiredFamily of ["NanumGothic", "Inter", "Source Serif 4", "Source Sans 3", "JetBrains Mono"]) {
          assert.ok(
            wcFamilies.includes(requiredFamily),
            `WordCraft font.list({ all: true }) missing ${requiredFamily}: ${JSON.stringify(wcFamilies)}`,
          );
        }

        const closedTree = await wcFrame.evaluate(() => window.wordcraft.request("ui.accessTree", {}));
        assert.equal(hasLoadingFontsNode(closedTree), false, "WordCraft ribbon must not display Loading fonts");
        const fontCombo = (closedTree?.nodes || []).find((node) => node.role === "ComboBox" && node.name === "글꼴");
        assert.ok(fontCombo, "WordCraft ribbon Font ComboBox must exist");
        assert.equal(fontCombo.value, "Malgun Gothic", `Expected Malgun Gothic in Font ComboBox, got ${fontCombo.value}`);

        const wcEl = wcSession.page.locator('[data-testid="office-craft-frame"][data-app="wordcraft"]');
        const wcBox = await wcEl.boundingBox();
        assert.ok(wcBox, "WordCraft frame boundingBox missing");

        await wcFrame.locator("#wordcraft_canvas").click({ position: { x: 450, y: 350 } });
        await wcSession.page.keyboard.press("Control+a");
        await wcSession.page.waitForTimeout(150);

        await wcSession.page.mouse.click(Math.round(wcBox.x + 274), Math.round(wcBox.y + 86));
        await wcSession.page.waitForTimeout(350);
        const openTree = await wcFrame.evaluate(() => window.wordcraft.request("ui.accessTree", {}));
        assert.equal(hasLoadingFontsNode(openTree), false, "WordCraft open font dropdown must not display Loading fonts");
        const openNames = (openTree?.nodes || []).map((node) => node.name || "");
        for (const expectedItem of ["나눔고딕", "Inter", "Source Serif 4", "Source Sans 3", "JetBrains Mono"]) {
          assert.ok(
            openNames.includes(expectedItem),
            `WordCraft font dropdown missing ${expectedItem}: ${JSON.stringify(openNames.filter(Boolean).slice(0, 40))}`,
          );
        }

        await wcSession.page.mouse.click(Math.round(wcBox.x + 181), Math.round(wcBox.y + 175));
        await wcSession.page.waitForTimeout(350);
        const fmtAfterPick = await wcFrame.evaluate(() => window.wordcraft.execute("format.state", {}));
        assert.equal(
          fmtAfterPick?.font,
          "JetBrains Mono",
          `Expected UI dropdown pick to set JetBrains Mono, got ${JSON.stringify(fmtAfterPick)}`,
        );

        const wcFontSaveDl = wcSession.page.waitForEvent("download", { timeout: 30_000 });
        await wcSession.page.locator('[data-testid="office-save"]').click();
        const wcFontSavedXml = await extractZipXmlText(await readDownload(await wcFontSaveDl));
        assert.ok(wcFontSavedXml.includes("JetBrains Mono"), "Saved DOCX must persist font picked from WordCraft dropdown");

        await wcFrame.locator("#wordcraft_canvas").click({ position: { x: 450, y: 350 } });
        await wcSession.page.keyboard.press("Control+d");
        await wcSession.page.waitForTimeout(400);
        const dialogTree = await wcFrame.evaluate(() => window.wordcraft.request("ui.accessTree", {}));
        assert.equal(hasLoadingFontsNode(dialogTree), false, "WordCraft Ctrl+D font dialog must not display Loading fonts");
        const latinDialogCombo = (dialogTree?.nodes || []).find(
          (node) => node.role === "ComboBox" && node.name === "라틴 문자 글꼴:",
        );
        assert.equal(latinDialogCombo?.value, "JetBrains Mono");

        assertClean(wcSession, "wordcraft font picker readiness & UI selection");
      } finally {
        await wcSession.context.close();
      }

      const gcSession = await createSession(browser, cfServer, { locale: "ko-KR" });
      try {
        await gcSession.page.goto(`${cfServer.url}/ko/tools/office-editor/app/`, { waitUntil: "domcontentloaded" });
        await gcSession.page.locator('[data-testid="office-app-dropzone"] input[type="file"]').setInputFiles({
          name: "grid-font-picker.xlsx",
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          buffer: xlsxBuffer,
        });
        await waitTrack1Editing(gcSession.page, "14 gridcraft track1");
        await gcSession.page.locator('[data-testid="office-switch-legacy"]').click();
        await waitCraftEditing(gcSession.page, "gridcraft", "14 gridcraft font picker");
        const gcEl = gcSession.page.locator('[data-testid="office-craft-frame"][data-app="gridcraft"]');
        const gcBox = await gcEl.boundingBox();
        assert.ok(gcBox, "GridCraft frame boundingBox missing");
        await gcSession.page.mouse.click(Math.round(gcBox.x + 200), Math.round(gcBox.y + 89));
        await gcSession.page.waitForTimeout(350);
        await gcSession.page.mouse.click(Math.round(gcBox.x + 200), Math.round(gcBox.y + 165));
        await gcSession.page.waitForTimeout(350);
        const gcFontSaveDl = gcSession.page.waitForEvent("download", { timeout: 30_000 });
        await gcSession.page.locator('[data-testid="office-save"]').click();
        const gcSavedZip = await JSZip.loadAsync(await readDownload(await gcFontSaveDl));
        const gcStylesXml = await gcSavedZip.file("xl/styles.xml")?.async("string");
        assert.ok(
          gcStylesXml && gcStylesXml.includes('val="Aptos"'),
          "Saved XLSX must persist font picked from GridCraft dropdown",
        );
        assertClean(gcSession, "gridcraft font picker UI selection");
      } finally {
        await gcSession.context.close();
      }

      for (const blockNanumFont of [false, true]) {
        const dcSession = await createSession(browser, cfServer, { locale: "ko-KR" });
        try {
          if (blockNanumFont) {
            await dcSession.context.route("**/NanumGothic-Regular.ttf", (route) => route.abort());
          }
          await dcSession.page.goto(`${cfServer.url}/ko/tools/office-editor/app/`, { waitUntil: "domcontentloaded" });
          await dcSession.page.locator('[data-testid="office-app-dropzone"] input[type="file"]').setInputFiles({
            name: blockNanumFont ? "deck-font-blocked.pptx" : "deck-font-ready.pptx",
            mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            buffer: malgunPptxBuffer,
          });
          await waitTrack1Editing(dcSession.page, `14 deckcraft track1 block=${blockNanumFont}`);
          await dcSession.page.locator('[data-testid="office-switch-legacy"]').click();
          const dcFrame = await waitCraftEditing(dcSession.page, "deckcraft", `14 deckcraft block=${blockNanumFont}`);
          await dcFrame.waitForFunction(() => window.__worklazyFontsReady === true, null, { timeout: 30_000 });
          const dcUi = await dcFrame.evaluate(() => window.deckcraft.uiInspect());
          const slideRect = Array.isArray(dcUi?.slideRect) ? dcUi.slideRect : [320, 190, 738, 415];
          await dcFrame.locator("#deckcraft_canvas").click({
            position: {
              x: Math.round(slideRect[0] + slideRect[2] * 0.2),
              y: Math.round(slideRect[1] + slideRect[3] * 0.18),
            },
          });
          await dcSession.page.waitForTimeout(350);
          const dcTree = await dcFrame.evaluate(() => window.deckcraft.request("ui.accessTree", {}));
          assert.equal(
            hasLoadingFontsNode(dcTree),
            false,
            `DeckCraft (blockFont=${blockNanumFont}) must not display Loading fonts`,
          );
          const dcFontCombo = (dcTree?.nodes || []).find((node) => node.role === "ComboBox" && node.name === "Font");
          assert.ok(dcFontCombo, `DeckCraft (blockFont=${blockNanumFont}) Font ComboBox missing`);
          assert.equal(
            dcFontCombo.value,
            "Malgun Gothic",
            `DeckCraft (blockFont=${blockNanumFont}) expected Malgun Gothic, got ${dcFontCombo.value}`,
          );

          const dcEl = dcSession.page.locator('[data-testid="office-craft-frame"][data-app="deckcraft"]');
          const dcBox = await dcEl.boundingBox();
          assert.ok(dcBox, "DeckCraft frame boundingBox missing");
          await dcSession.page.mouse.click(Math.round(dcBox.x + 478), Math.round(dcBox.y + 88));
          await dcSession.page.waitForTimeout(400);
          const dcOpenTree = await dcFrame.evaluate(() => window.deckcraft.request("ui.accessTree", {}));
          assert.equal(
            hasLoadingFontsNode(dcOpenTree),
            false,
            `DeckCraft open dropdown (blockFont=${blockNanumFont}) must not display Loading fonts`,
          );
          const dcOpenNames = (dcOpenTree?.nodes || []).map((node) => node.name || "");
          assert.ok(dcOpenNames.includes("All Fonts"), "DeckCraft open font dropdown must show All Fonts");
          assert.ok(dcOpenNames.includes("Calibri (Body)"), "DeckCraft open font dropdown must show theme fonts");

          if (!blockNanumFont) {
            assert.ok(dcOpenNames.includes("NanumGothic"), "DeckCraft open font dropdown must show NanumGothic");
            await dcSession.page.mouse.click(Math.round(dcBox.x + 390), Math.round(dcBox.y + 196));
            await dcSession.page.waitForTimeout(350);
            const fmtNanum = await dcFrame.evaluate(() => window.deckcraft.execute("format.state", {}));
            assert.equal(fmtNanum?.font, "NanumGothic", `DeckCraft dropdown pick expected NanumGothic, got ${JSON.stringify(fmtNanum)}`);
            const dcNanumDl = dcSession.page.waitForEvent("download", { timeout: 30_000 });
            await dcSession.page.locator('[data-testid="office-save"]').click();
            const dcNanumXml = await extractZipXmlText(await readDownload(await dcNanumDl));
            assert.ok(dcNanumXml.includes('typeface="NanumGothic"'), "Saved PPTX must persist NanumGothic picked from DeckCraft dropdown");

            await dcSession.page.mouse.click(Math.round(dcBox.x + 478), Math.round(dcBox.y + 88));
            await dcSession.page.waitForTimeout(400);
            await dcSession.page.mouse.click(Math.round(dcBox.x + 390), Math.round(dcBox.y + 220));
            await dcSession.page.waitForTimeout(350);
            const fmtUbuntu = await dcFrame.evaluate(() => window.deckcraft.execute("format.state", {}));
            assert.equal(fmtUbuntu?.font, "Ubuntu", `DeckCraft dropdown pick expected Ubuntu, got ${JSON.stringify(fmtUbuntu)}`);
            const dcUbuntuDl = dcSession.page.waitForEvent("download", { timeout: 30_000 });
            await dcSession.page.locator('[data-testid="office-save"]').click();
            const dcUbuntuXml = await extractZipXmlText(await readDownload(await dcUbuntuDl));
            assert.ok(dcUbuntuXml.includes('typeface="Ubuntu"'), "Saved PPTX must persist Ubuntu picked from DeckCraft dropdown");
          }

          if (blockNanumFont) {
            assert.deepEqual(dcSession.externalRequests, []);
            assert.deepEqual(dcSession.pageErrors, []);
            assert.deepEqual(dcSession.errorResponses, []);
            const unexpectedConsoleErrors = dcSession.consoleErrors.filter(
              (msg) => !msg.includes("ERR_FAILED") && !msg.includes("NanumGothic-Regular.ttf"),
            );
            assert.deepEqual(unexpectedConsoleErrors, []);
          } else {
            assertClean(dcSession, "deckcraft font picker readiness & UI selection");
          }
        } finally {
          await dcSession.context.close();
        }
      }

      summary.craftFontPickers = {
        wordcraftReady: true,
        wordcraftUiPickSaved: "JetBrains Mono",
        wordcraftFontDialogReady: true,
        gridcraftUiPickSaved: "Aptos",
        deckcraftReady: true,
        deckcraftUiPickSaved: ["NanumGothic", "Ubuntu"],
        deckcraftBlockedFontDropdownReady: true,
      };
      console.log("PASS 14: WordCraft, GridCraft, and DeckCraft font dropdowns ready without Loading fonts stall (including UI selection, save persistence, Ctrl+D dialog, and blocked font fetch)");
    }

    console.log("OFFICE_TWO_TRACK_SMOKE_PASS", JSON.stringify(summary));
  } finally {
    await browser.close();
    await cfServer.close();
    await plainServer.close();
  }
}

await run();
