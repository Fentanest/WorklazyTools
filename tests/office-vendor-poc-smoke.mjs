import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import PptxGenJS from "pptxgenjs";
import { chromium } from "playwright";

const projectRoot = path.resolve(import.meta.dirname, "..");
const publicRoot = path.join(projectRoot, "public");
const fixturesRoot = path.join(projectRoot, "tests", "fixtures", "document-converters");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function parseArgs(argv) {
  let track = "all";
  let jsonOut = null;
  let screenshotsDir = null;
  for (const arg of argv) {
    if (arg.startsWith("--track=")) track = arg.slice("--track=".length);
    else if (arg.startsWith("--json-out=")) jsonOut = arg.slice("--json-out=".length);
    else if (arg.startsWith("--screenshots-dir=")) screenshotsDir = arg.slice("--screenshots-dir=".length);
  }
  return { track, jsonOut, screenshotsDir };
}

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
  })[ext] || "application/octet-stream";
}

function hostHarnessHtml(iframeSrc) {
  return `<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Worklazy Office Vendor PoC Host</title>
  <style>
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; font-family: system-ui, sans-serif; background: #f8fafc; color: #0f172a; }
    #host-sentinel { height: 40px; padding: 8px 16px; background: #ffffff; border-bottom: 1px solid #e2e8f0; font-size: 14px; line-height: 24px; color: #0f172a; }
    #poc-frame { display: block; width: 100%; height: calc(100% - 40px); border: 0; }
  </style>
</head>
<body>
  <div id="host-sentinel" data-testid="host-sentinel">Worklazy PoC Host Sentinel</div>
  <iframe id="poc-frame" data-testid="poc-frame" src="${iframeSrc}"></iframe>
  <script>
    window.__hostMessages = [];
    window.addEventListener("message", (event) => {
      if (event.data && typeof event.data === "object") {
        window.__hostMessages.push(event.data);
      }
    });
  </script>
</body>
</html>`;
}

async function startVendorServer({ coi = false } = {}) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const parsed = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = decodeURIComponent(parsed.pathname);
    const baseHeaders = coi
      ? {
          "Cross-Origin-Opener-Policy": "same-origin",
          "Cross-Origin-Embedder-Policy": "require-corp",
          "Cross-Origin-Resource-Policy": "same-origin",
        }
      : {};

    if (pathname === "/__poc-host") {
      const target = parsed.searchParams.get("src") || "";
      const body = Buffer.from(hostHarnessHtml(target), "utf8");
      const headers = { ...baseHeaders, "Content-Type": "text/html; charset=utf-8", "Content-Length": body.length, "Cache-Control": "no-store" };
      requests.push({ pathname, status: 200, bytes: body.length });
      res.writeHead(200, headers);
      res.end(body);
      return;
    }

    try {
      let targetPath = path.resolve(publicRoot, `.${pathname}`);
      if (!targetPath.startsWith(`${publicRoot}${path.sep}`) && targetPath !== publicRoot) {
        requests.push({ pathname, status: 403, bytes: 0 });
        res.writeHead(403, baseHeaders);
        res.end("Forbidden");
        return;
      }
      let stat = await fs.stat(targetPath).catch(() => null);
      if (stat?.isDirectory()) {
        if (!pathname.endsWith("/")) {
          const location = `${pathname}/${parsed.search}`;
          requests.push({ pathname, status: 308, location, bytes: 0 });
          res.writeHead(308, { ...baseHeaders, Location: location });
          res.end();
          return;
        }
        targetPath = path.join(targetPath, "index.html");
        stat = await fs.stat(targetPath).catch(() => null);
      }
      if (!stat?.isFile()) {
        requests.push({ pathname, status: 404, bytes: 0 });
        res.writeHead(404, { ...baseHeaders, "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }
      const body = await fs.readFile(targetPath);
      const headers = {
        ...baseHeaders,
        "Content-Type": contentType(targetPath),
        "Content-Length": body.length,
        "Cache-Control": "no-store",
      };
      requests.push({ pathname, status: 200, bytes: body.length });
      res.writeHead(200, headers);
      res.end(body);
    } catch (error) {
      requests.push({ pathname, status: 500, error: String(error), bytes: 0 });
      res.writeHead(500, baseHeaders);
      res.end("Internal Error");
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  return {
    url: `http://127.0.0.1:${port}`,
    coi,
    requests,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    }),
  };
}

async function createKoreanDocxBuffer(markerText) {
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
    <w:p><w:r><w:t>${markerText}</w:t></w:r></w:p>
    <w:p><w:r><w:t>워크레이지 한글 본문 검증 문단입니다. 가나다라마바사 12345.</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>`);
  return zip.generateAsync({ type: "nodebuffer" });
}

async function createKoreanXlsxBuffer(markerText) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("매출요약");
  ws.addRow(["항목", "금액", "비고"]);
  ws.addRow([markerText, 125000, "정상"]);
  ws.addRow(["한글항목", 375000, "확인"]);
  ws.addRow(["합계", { formula: "SUM(B2:B3)", result: 500000 }, "자동합산"]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

async function createKoreanPptxBuffer(markerText) {
  const pptx = new PptxGenJS();
  const slide = pptx.addSlide();
  slide.addText(markerText, { x: 0.8, y: 0.8, w: 8.4, h: 1.2, fontSize: 28, bold: true, color: "1E293B" });
  slide.addText("한글 프레젠테이션 렌더링 검증 본문 2026", { x: 0.8, y: 2.3, w: 8.4, h: 1.0, fontSize: 18, color: "334155" });
  return Buffer.from(await pptx.write({ outputType: "nodebuffer" }));
}

function createKoreanRtfBuffer(markerText) {
  const encoded = Array.from(markerText).map((ch) => {
    const code = ch.charCodeAt(0);
    if (code < 128) return ch.replace(/[\\{}]/g, (m) => `\\${m}`);
    const signed = code > 32767 ? code - 65536 : code;
    return `\\u${signed}?`;
  }).join("");
  return Buffer.from(`{\\rtf1\\ansi\\ansicpg949\\deff0{\\fonttbl{\\f0 NanumGothic;}}\\uc1\\f0\\fs28 ${encoded}\\par Worklazy RTF Test 2026\\par}`, "ascii");
}

async function inspectBrowserStorage(page, sentinelStrings = []) {
  return page.evaluate(async (sentinels) => {
    const local = {};
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      const v = localStorage.getItem(k) ?? "";
      local[k] = { bytes: new TextEncoder().encode(v).length, preview: v.slice(0, 120) };
    }
    const session = {};
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const k = sessionStorage.key(i);
      const v = sessionStorage.getItem(k) ?? "";
      session[k] = { bytes: new TextEncoder().encode(v).length, preview: v.slice(0, 120) };
    }
    const cacheNames = typeof caches !== "undefined" ? await caches.keys() : [];
    const idbDatabases = [];
    const sentinelHits = [];

    const checkSentinels = (source, text) => {
      if (!text) return;
      for (const token of sentinels) {
        if (token && text.includes(token)) sentinelHits.push({ source, token });
      }
    };
    for (const [k, v] of Object.entries(local)) {
      checkSentinels(`localStorage:${k}`, k);
      checkSentinels(`localStorage:${k}`, localStorage.getItem(k) ?? "");
    }
    for (const [k] of Object.entries(session)) {
      checkSentinels(`sessionStorage:${k}`, k);
      checkSentinels(`sessionStorage:${k}`, sessionStorage.getItem(k) ?? "");
    }

    if (typeof indexedDB !== "undefined" && typeof indexedDB.databases === "function") {
      const dbs = await indexedDB.databases();
      for (const dbInfo of dbs) {
        const entry = { name: dbInfo.name, version: dbInfo.version, stores: [] };
        try {
          const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open(dbInfo.name);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          for (const storeName of Array.from(db.objectStoreNames)) {
            const records = await new Promise((resolve) => {
              const tx = db.transaction(storeName, "readonly");
              const req = tx.objectStore(storeName).getAll();
              req.onsuccess = () => resolve(req.result || []);
              req.onerror = () => resolve([]);
            });
            let totalBytes = 0;
            for (const rec of records) {
              const serialized = (() => {
                try {
                  return JSON.stringify(rec);
                } catch {
                  return String(rec);
                }
              })();
              totalBytes += new TextEncoder().encode(serialized).length;
              checkSentinels(`indexedDB:${dbInfo.name}/${storeName}`, serialized);
            }
            entry.stores.push({ name: storeName, count: records.length, approxBytes: totalBytes });
          }
          db.close();
        } catch (error) {
          entry.error = String(error);
        }
        idbDatabases.push(entry);
      }
    }

    return {
      localStorage: local,
      sessionStorage: session,
      indexedDB: idbDatabases,
      caches: cacheNames,
      sentinelHits,
    };
  }, sentinelStrings);
}

async function createFirewalledContext(browser, serverUrl, viewport = { width: 1440, height: 900 }, hasTouch = false) {
  const context = await browser.newContext({
    locale: "ko-KR",
    viewport,
    hasTouch,
    acceptDownloads: true,
  });
  const externalRequests = [];
  const localRequests = [];
  const redirects = [];
  const errorResponses = [];

  await context.route("**/*", async (route) => {
    const req = route.request();
    const url = req.url();
    if (url.startsWith(serverUrl) || url.startsWith("data:") || url.startsWith("blob:")) {
      if (url.startsWith(serverUrl)) localRequests.push(url.slice(serverUrl.length));
      return route.continue();
    }
    externalRequests.push({ url, method: req.method(), resourceType: req.resourceType() });
    return route.abort();
  });

  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  page.on("response", (res) => {
    const status = res.status();
    const url = res.url();
    if (url.startsWith(serverUrl)) {
      if (status >= 300 && status < 400) redirects.push({ url: url.slice(serverUrl.length), status });
      if (status >= 400) errorResponses.push({ url: url.slice(serverUrl.length), status });
    }
  });

  return { context, page, externalRequests, localRequests, redirects, errorResponses, consoleErrors, pageErrors };
}

async function dropOnCraftCanvas(frame, canvasId, { name, mimeType, buffer }) {
  await frame.evaluate(({ canvasId, name, mimeType, base64 }) => {
    const raw = atob(base64);
    const bytes = Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
    const file = new File([bytes], name, { type: mimeType });
    const canvas = document.getElementById(canvasId);
    if (!canvas) throw new Error(`Canvas #${canvasId} not found`);
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    for (const type of ["dragenter", "dragover", "drop"]) {
      canvas.dispatchEvent(new DragEvent(type, {
        bubbles: true,
        cancelable: true,
        dataTransfer,
        clientX: 120,
        clientY: 120,
      }));
    }
  }, { canvasId, name, mimeType, base64: buffer.toString("base64") });
}

async function runCraftPoc(browser, servers, screenshotsDir) {
  const manifest = JSON.parse(await fs.readFile(path.join(projectRoot, "scripts", "craft-office-manifest.json"), "utf8"));
  const markerDocx = "DOCX_KR_SENTINEL_2026_한글문서테스트";
  const markerRtf = "RTF_KR_SENTINEL_2026_한글알티에프";
  const markerXlsx = "XLSX_KR_SENTINEL_2026_한글시트테스트";
  const markerPptx = "PPTX_KR_SENTINEL_2026_한글슬라이드";

  const samples = {
    wordcraft: [
      { label: "docx-ko", name: "korean-word.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: await createKoreanDocxBuffer(markerDocx) },
      { label: "doc", name: "sample.doc", mimeType: "application/msword", buffer: await fs.readFile(path.join(fixturesRoot, "sample.doc")) },
      { label: "rtf-ko", name: "korean.rtf", mimeType: "application/rtf", buffer: createKoreanRtfBuffer(markerRtf) },
    ],
    gridcraft: [
      { label: "xlsx-ko", name: "korean-sheet.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: await createKoreanXlsxBuffer(markerXlsx) },
      { label: "xls", name: "sample.xls", mimeType: "application/vnd.ms-excel", buffer: await fs.readFile(path.join(fixturesRoot, "sample.xls")) },
    ],
    deckcraft: [
      { label: "pptx-ko", name: "korean-deck.pptx", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", buffer: await createKoreanPptxBuffer(markerPptx) },
      { label: "ppt", name: "sample.ppt", mimeType: "application/vnd.ms-powerpoint", buffer: await fs.readFile(path.join(fixturesRoot, "sample.ppt")) },
    ],
  };

  const results = {};

  for (const appKey of ["wordcraft", "gridcraft", "deckcraft"]) {
    const app = manifest.apps[appKey];
    const vendorUrlPath = `/vendor/${appKey}/${app.version}/`;
    const canvasId = `${appKey}_canvas`;
    const stoppedId = `${appKey}_stopped`;
    results[appKey] = { version: app.version, expectedChunks: app.chunkedWasm.partCount, modes: {} };

    for (const [modeName, server] of Object.entries(servers)) {
      const env = await createFirewalledContext(browser, server.url, { width: 1440, height: 900 }, false);
      try {
        await env.page.goto(`${server.url}/__poc-host?src=${encodeURIComponent(vendorUrlPath)}`, { waitUntil: "domcontentloaded" });
        const frameHandle = await env.page.locator("#poc-frame").elementHandle({ timeout: 20_000 });
        assert.ok(frameHandle, `${appKey} iframe missing`);
        const frame = await frameHandle.contentFrame();
        assert.ok(frame, `${appKey} contentFrame missing`);

        await frame.waitForFunction(
          () => Boolean(window.wasmBindings),
          null,
          { timeout: 60_000 },
        );
        if (appKey === "wordcraft" || appKey === "deckcraft") {
          await env.page.waitForFunction(
            (key) => (window.__hostMessages || []).some((m) => m.type === "worklazy:craft-fonts-ready" && m.app === key),
            appKey,
            { timeout: 30_000 },
          );
        }
        await sleep(appKey === "wordcraft" ? 2500 : 2000);

        const bootInfo = await frame.evaluate(({ canvasId, stoppedId }) => {
          const canvas = document.getElementById(canvasId);
          const stopped = document.getElementById(stoppedId);
          const rect = canvas?.getBoundingClientRect();
          return {
            crossOriginIsolated: window.crossOriginIsolated,
            hasCanvas: Boolean(canvas),
            canvasWidth: rect ? Math.round(rect.width) : 0,
            canvasHeight: rect ? Math.round(rect.height) : 0,
            stoppedVisible: Boolean(stopped && !stopped.hidden),
            stoppedText: stopped?.textContent?.trim() || "",
          };
        }, { canvasId, stoppedId });

        assert.equal(bootInfo.crossOriginIsolated, server.coi, `${appKey} (${modeName}) COI mismatch`);
        assert.equal(bootInfo.hasCanvas, true, `${appKey} canvas missing`);
        assert.ok(bootInfo.canvasWidth >= 800 && bootInfo.canvasHeight >= 500, `${appKey} canvas size unexpected: ${JSON.stringify(bootInfo)}`);
        assert.equal(bootInfo.stoppedVisible, false, `${appKey} stopped UI visible: ${bootInfo.stoppedText}`);

        const partRequests = env.localRequests.filter((u) => /\.part-\d+$/.test(u));
        const partsJsonRequests = env.localRequests.filter((u) => u.endsWith(".parts.json"));
        const monolithicWasmRequests = env.localRequests.filter((u) => u.endsWith(".wasm"));
        assert.equal(partsJsonRequests.length, 1, `${appKey} must fetch parts.json once`);
        assert.equal(partRequests.length, app.chunkedWasm.partCount, `${appKey} part request count mismatch: ${partRequests.length}`);
        assert.equal(monolithicWasmRequests.length, 0, `${appKey} must not request deleted monolithic wasm`);

        const progressMessages = await env.page.evaluate(() =>
          (window.__hostMessages || []).filter((m) => m.type === "worklazy:craft-progress"),
        );
        assert.ok(progressMessages.length >= app.chunkedWasm.partCount, `${appKey} missing craft progress messages`);

        const dropResults = [];
        if (modeName === "nonCoi") {
          for (const sample of samples[appKey]) {
            await frame.locator(`#${canvasId}`).press("Escape").catch(() => {});
            await sleep(400);
            const beforeHash = sha256(await frame.locator(`#${canvasId}`).screenshot());
            await dropOnCraftCanvas(frame, canvasId, sample);
            await sleep(2500);
            await frame.locator(`#${canvasId}`).press("Escape").catch(() => {});
            await sleep(600);
            const afterHash = sha256(await frame.locator(`#${canvasId}`).screenshot());
            const changed = beforeHash !== afterHash;
            if (screenshotsDir) {
              await fs.mkdir(screenshotsDir, { recursive: true });
              await frame.locator(`#${canvasId}`).screenshot({
                path: path.join(screenshotsDir, `craft-${appKey}-${sample.label}.png`),
              });
            }
            assert.equal(changed, true, `${appKey} canvas did not change after dropping ${sample.name}`);
            dropResults.push({ label: sample.label, fileName: sample.name, bytes: sample.buffer.length, canvasChanged: changed });
          }
          // Click canvas and type Korean text briefly to trigger any auto-save/IDB persistence
          await frame.locator(`#${canvasId}`).click({ position: { x: 450, y: 350 } });
          await env.page.keyboard.insertText("저장소점검한글");
          await sleep(1500);
        }

        const storage = await inspectBrowserStorage(env.page, [
          markerDocx, markerRtf, markerXlsx, markerPptx,
          "korean-word.docx", "korean-sheet.xlsx", "korean-deck.pptx", "저장소점검한글",
        ]);

        assert.deepEqual(env.externalRequests, [], `${appKey} (${modeName}) external requests: ${JSON.stringify(env.externalRequests)}`);
        assert.deepEqual(env.redirects, [], `${appKey} (${modeName}) redirects: ${JSON.stringify(env.redirects)}`);
        assert.deepEqual(env.errorResponses, [], `${appKey} (${modeName}) HTTP errors: ${JSON.stringify(env.errorResponses)}`);
        assert.deepEqual(env.consoleErrors, [], `${appKey} (${modeName}) console errors: ${JSON.stringify(env.consoleErrors)}`);
        assert.deepEqual(env.pageErrors, [], `${appKey} (${modeName}) page errors: ${JSON.stringify(env.pageErrors)}`);

        results[appKey].modes[modeName] = {
          bootInfo,
          partRequests: partRequests.length,
          progressEvents: progressMessages.length,
          externalRequests: env.externalRequests.length,
          redirects: env.redirects.length,
          errorResponses: env.errorResponses.length,
          consoleErrors: env.consoleErrors.length,
          pageErrors: env.pageErrors.length,
          drops: dropResults,
          storage,
        };
        console.log(`PASS craft/${appKey} [${modeName}] chunks=${partRequests.length} external=0 errors=0 drops=${dropResults.length} idb=${JSON.stringify(storage.indexedDB.map((d) => d.name))} ls=${JSON.stringify(Object.keys(storage.localStorage))}`);
      } finally {
        await env.context.close();
      }
    }
  }
  return results;
}

const FORBIDDEN_UI_PATTERN = /\b(upgrade to pro|buy pro|go pro|pricing|sign in|log in|ai generate|ai ppt|create with ai|chatgpt|openai)\b|유료\s*전환|프로\s*업그레이드|AI\s*생성|AI\s*PPT/i;

async function bridgeRpc(page, payload, expectedType, timeoutMs = 30_000) {
  const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const serialized = { ...payload, requestId };
  if (serialized.bytes instanceof Buffer || serialized.bytes instanceof Uint8Array) {
    serialized.bytesBase64 = Buffer.from(serialized.bytes).toString("base64");
    delete serialized.bytes;
  }
  return page.evaluate(({ serialized, expectedType, timeoutMs }) => new Promise((resolve, reject) => {
    const iframe = document.getElementById("poc-frame");
    if (!iframe || !iframe.contentWindow) {
      reject(new Error("poc-frame contentWindow missing"));
      return;
    }
    const timer = setTimeout(() => {
      window.removeEventListener("message", onMessage);
      reject(new Error(`Timeout waiting for ${expectedType} (${serialized.requestId})`));
    }, timeoutMs);

    function onMessage(event) {
      const data = event.data;
      if (!data || typeof data !== "object") return;
      if (data.type !== expectedType) return;
      if (data.requestId && data.requestId !== serialized.requestId) return;
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      if (data.bytes instanceof ArrayBuffer || ArrayBuffer.isView(data.bytes)) {
        const view = data.bytes instanceof ArrayBuffer
          ? new Uint8Array(data.bytes)
          : new Uint8Array(data.bytes.buffer, data.bytes.byteOffset, data.bytes.byteLength);
        let bin = "";
        for (let i = 0; i < view.length; i += 1) bin += String.fromCharCode(view[i]);
        resolve({ ...data, bytes: undefined, bytesBase64: btoa(bin), byteLength: view.length });
      } else {
        resolve(data);
      }
    }

    window.addEventListener("message", onMessage);
    const msg = { ...serialized };
    const transfer = [];
    if (msg.bytesBase64) {
      const bin = atob(msg.bytesBase64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) arr[i] = bin.charCodeAt(i);
      msg.bytes = arr.buffer;
      delete msg.bytesBase64;
      transfer.push(arr.buffer);
    }
    iframe.contentWindow.postMessage(msg, "*", transfer);
  }), { serialized, expectedType, timeoutMs });
}

async function runTrack1Poc(browser, servers, screenshotsDir) {
  const engines = [
    {
      key: "docx",
      urlPath: "/vendor/office-fast/1.0.0/docx/",
      fileName: "track1-korean.docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      marker: "TRACK1_DOCX_한글원본_2026",
      editSuffix: "추가편집한글",
      makeSample: (m) => createKoreanDocxBuffer(m),
    },
    {
      key: "sheet",
      urlPath: "/vendor/office-fast/1.0.0/sheet/",
      fileName: "track1-korean.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      marker: "TRACK1_SHEET_한글원본_2026",
      editSuffix: "시트수정",
      makeSample: (m) => createKoreanXlsxBuffer(m),
    },
    {
      key: "pptist",
      urlPath: "/vendor/pptist/2.0.0/",
      fileName: "track1-korean.pptx",
      mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      marker: "TRACK1_PPT_한글원본_2026",
      editSuffix: "슬라이드수정",
      makeSample: (m) => createKoreanPptxBuffer(m),
    },
  ];

  const results = {};

  for (const engine of engines) {
    results[engine.key] = { urlPath: engine.urlPath, modes: {}, mobile: null };
    const sampleBytes = await engine.makeSample(engine.marker);

    for (const [modeName, server] of Object.entries(servers)) {
      const env = await createFirewalledContext(browser, server.url, { width: 1440, height: 900 }, false);
      try {
        await env.page.goto(`${server.url}/__poc-host?src=${encodeURIComponent(engine.urlPath)}`, { waitUntil: "domcontentloaded" });
        const sentinelBefore = await env.page.evaluate(() => {
          const el = document.getElementById("host-sentinel");
          const cs = getComputedStyle(el);
          return { bg: cs.backgroundColor, color: cs.color, fontSize: cs.fontSize, height: cs.height, padding: cs.padding };
        });

        await env.page.waitForFunction(
          (key) => (window.__hostMessages || []).some((m) => m.type === "worklazy:office-ready" && (!m.engine || m.engine === key)),
          engine.key,
          { timeout: 45_000 },
        );
        const frameHandle = await env.page.locator("#poc-frame").elementHandle({ timeout: 10_000 });
        const frame = await frameHandle.contentFrame();
        assert.ok(frame, `${engine.key} frame missing`);

        const coiActual = await frame.evaluate(() => window.crossOriginIsolated);
        assert.equal(coiActual, server.coi, `${engine.key} (${modeName}) crossOriginIsolated mismatch`);

        const sentinelAfter = await env.page.evaluate(() => {
          const el = document.getElementById("host-sentinel");
          const cs = getComputedStyle(el);
          return { bg: cs.backgroundColor, color: cs.color, fontSize: cs.fontSize, height: cs.height, padding: cs.padding };
        });
        assert.deepEqual(sentinelAfter, sentinelBefore, `${engine.key} leaked CSS into host`);

        const domAudit = await frame.evaluate((patternSource) => {
          const re = new RegExp(patternSource, "i");
          const text = document.body?.innerText || "";
          const hits = [];
          for (const el of Array.from(document.querySelectorAll("button, a, [role='button'], [role='banner']"))) {
            const label = (el.textContent || el.getAttribute("aria-label") || el.getAttribute("title") || "").trim();
            if (label && re.test(label)) hits.push(label);
          }
          const agplNotice = /AGPL-?3\.0|WorklazyTools/i.test(document.body?.innerHTML || "");
          return { forbiddenHits: hits, bodyTextLen: text.length, agplNotice };
        }, FORBIDDEN_UI_PATTERN.source);
        assert.deepEqual(domAudit.forbiddenHits, [], `${engine.key} forbidden UI found: ${JSON.stringify(domAudit.forbiddenHits)}`);
        if (engine.key === "pptist") {
          assert.equal(domAudit.agplNotice, true, "PPTist must render AGPL-3.0 notice");
        }

        // Load sample file -> edit Korean text -> round-trip export
        const loadResp = await bridgeRpc(env.page, {
          type: "worklazy:load-file",
          fileName: engine.fileName,
          mimeType: engine.mimeType,
          bytes: sampleBytes,
        }, "worklazy:loaded");
        assert.equal(loadResp.ok, true, `${engine.key} load-file failed: ${JSON.stringify(loadResp)}`);
        await sleep(800);

        let editedChecked = false;
        if (modeName === "nonCoi") {
          if (engine.key === "docx") {
            const editable = frame.locator('[contenteditable="true"]').first();
            await editable.click({ position: { x: 20, y: 20 } });
            await env.page.keyboard.press("Control+End");
            await env.page.keyboard.press("Enter");
            await env.page.keyboard.insertText(engine.editSuffix);
            await sleep(500);
            editedChecked = true;
          } else if (engine.key === "sheet") {
            const formulaBar = frame.locator(".ic-formula-bar-editor-wrapper").first();
            await formulaBar.click();
            await sleep(200);
            await env.page.keyboard.insertText(` ${engine.editSuffix}`);
            await env.page.keyboard.press("Enter");
            await sleep(500);
            editedChecked = true;
          } else if (engine.key === "pptist") {
            const textEl = frame.locator(".viewport .editable-element .ProseMirror, .viewport .ProseMirror").first();
            await textEl.dblclick({ force: true });
            await sleep(300);
            const editor = frame.locator('.viewport .ProseMirror[contenteditable="true"]').first();
            await editor.waitFor({ timeout: 5_000 });
            await editor.click();
            await env.page.keyboard.press("Control+End");
            await env.page.keyboard.insertText(` ${engine.editSuffix}`);
            await frame.locator(".viewport-wrapper").first().click({ position: { x: 10, y: 10 }, force: true });
            await sleep(400);
            editedChecked = true;
          }
          assert.equal(editedChecked, true, `${engine.key} nonCoi edit step did not run`);
        }

        if (screenshotsDir && modeName === "nonCoi") {
          await fs.mkdir(screenshotsDir, { recursive: true });
          await env.page.screenshot({ path: path.join(screenshotsDir, `track1-${engine.key}-desktop.png`) });
        }

        const exportResp = await bridgeRpc(env.page, {
          type: "worklazy:export-request",
        }, "worklazy:export-result");
        assert.ok(exportResp.bytesBase64 && exportResp.byteLength > 100, `${engine.key} export-result empty`);
        const exportedBuf = Buffer.from(exportResp.bytesBase64, "base64");
        assert.equal(exportedBuf[0], 0x50, `${engine.key} export not ZIP (P)`);
        assert.equal(exportedBuf[1], 0x4b, `${engine.key} export not ZIP (K)`);
        assert.equal(exportedBuf[2], 0x03, `${engine.key} export not ZIP (\\x03)`);
        assert.equal(exportedBuf[3], 0x04, `${engine.key} export not ZIP (\\x04)`);

        // Verify marker text (and edited Korean text in nonCoi) survives inside exported OOXML ZIP XMLs
        const outZip = await JSZip.loadAsync(exportedBuf);
        let xmlDump = "";
        for (const [entryName, entry] of Object.entries(outZip.files)) {
          if (!entry.dir && entryName.endsWith(".xml")) {
            xmlDump += await entry.async("string");
          }
        }
        const plainXmlText = xmlDump.replace(/<[^>]+>/g, "");
        const markerPreserved = plainXmlText.includes(engine.marker);
        assert.equal(markerPreserved, true, `${engine.key} exported OOXML did not preserve Korean marker "${engine.marker}"`);
        const editPreserved = !editedChecked || plainXmlText.includes(engine.editSuffix);
        assert.equal(editPreserved, true, `${engine.key} exported OOXML did not reflect edited Korean text "${engine.editSuffix}"`);

        const dirtyEvents = await env.page.evaluate(() =>
          (window.__hostMessages || []).filter((m) => m.type === "worklazy:dirty-change" && m.dirty === true).length,
        );
        if (editedChecked) {
          assert.ok(dirtyEvents >= 1, `${engine.key} did not emit worklazy:dirty-change after edit`);
        }

        const storage = await inspectBrowserStorage(env.page, [engine.marker, engine.editSuffix, engine.fileName]);
        assert.deepEqual(storage.sentinelHits, [], `${engine.key} persisted document sentinel in storage: ${JSON.stringify(storage.sentinelHits)}`);
        if (engine.key === "pptist") {
          assert.equal(storage.indexedDB.length, 0, `PPTist must not create IndexedDB databases: ${JSON.stringify(storage.indexedDB)}`);
        }

        const fontLoaded = env.localRequests.some((u) => u.includes("NanumGothic-Regular.ttf"));

        assert.deepEqual(env.externalRequests, [], `${engine.key} (${modeName}) external requests: ${JSON.stringify(env.externalRequests)}`);
        assert.deepEqual(env.redirects, [], `${engine.key} (${modeName}) redirects: ${JSON.stringify(env.redirects)}`);
        assert.deepEqual(env.errorResponses, [], `${engine.key} (${modeName}) HTTP errors: ${JSON.stringify(env.errorResponses)}`);
        assert.deepEqual(env.consoleErrors, [], `${engine.key} (${modeName}) console errors: ${JSON.stringify(env.consoleErrors)}`);
        assert.deepEqual(env.pageErrors, [], `${engine.key} (${modeName}) page errors: ${JSON.stringify(env.pageErrors)}`);

        results[engine.key].modes[modeName] = {
          crossOriginIsolated: coiActual,
          hostCssIdentical: true,
          forbiddenUiCount: domAudit.forbiddenHits.length,
          agplNotice: domAudit.agplNotice,
          fontLoaded,
          exportedBytes: exportedBuf.length,
          markerPreserved,
          editPreserved: editedChecked ? editPreserved : null,
          dirtyEvents,
          externalRequests: 0,
          redirects: 0,
          errorResponses: 0,
          consoleErrors: 0,
          pageErrors: 0,
          storage,
        };
        console.log(`PASS track1/${engine.key} [${modeName}] export=${exportedBuf.length}B marker=${markerPreserved} edited=${editedChecked ? editPreserved : "n/a"} font=${fontLoaded} external=0 errors=0`);
      } finally {
        await env.context.close();
      }
    }

    // Mobile 390px test (non-COI)
    const mob = await createFirewalledContext(browser, servers.nonCoi.url, { width: 390, height: 844 }, true);
    try {
      await mob.page.goto(`${servers.nonCoi.url}/__poc-host?src=${encodeURIComponent(engine.urlPath)}`, { waitUntil: "domcontentloaded" });
      await mob.page.waitForFunction(
        (key) => (window.__hostMessages || []).some((m) => m.type === "worklazy:office-ready" && (!m.engine || m.engine === key)),
        engine.key,
        { timeout: 45_000 },
      );
      const loadResp = await bridgeRpc(mob.page, {
        type: "worklazy:load-file",
        fileName: engine.fileName,
        mimeType: engine.mimeType,
        bytes: sampleBytes,
      }, "worklazy:loaded");
      assert.equal(loadResp.ok, true, `${engine.key} mobile load failed`);
      await sleep(800);

      const frame = await (await mob.page.locator("#poc-frame").elementHandle()).contentFrame();
      const mobileMetrics = await frame.evaluate(() => ({
        innerWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        overflowPx: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
      }));

      if (screenshotsDir) {
        await fs.mkdir(screenshotsDir, { recursive: true });
        await mob.page.screenshot({ path: path.join(screenshotsDir, `track1-${engine.key}-mobile390.png`) });
      }

      assert.deepEqual(mob.externalRequests, [], `${engine.key} mobile external requests`);
      assert.deepEqual(mob.consoleErrors, [], `${engine.key} mobile console errors: ${JSON.stringify(mob.consoleErrors)}`);
      assert.deepEqual(mob.pageErrors, [], `${engine.key} mobile page errors: ${JSON.stringify(mob.pageErrors)}`);

      results[engine.key].mobile = {
        viewport: "390x844",
        ...mobileMetrics,
        externalRequests: 0,
        consoleErrors: 0,
        pageErrors: 0,
      };
      console.log(`PASS track1/${engine.key} [mobile-390] overflowPx=${mobileMetrics.overflowPx} external=0 errors=0`);
    } finally {
      await mob.context.close();
    }
  }
  return results;
}

async function main() {
  const { track, jsonOut, screenshotsDir } = parseArgs(process.argv.slice(2));
  const nonCoiServer = await startVendorServer({ coi: false });
  const coiServer = await startVendorServer({ coi: true });
  const servers = { nonCoi: nonCoiServer, coi: coiServer };
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_EXECUTABLE || "/usr/bin/google-chrome",
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--enable-unsafe-swiftshader"],
  });

  const summary = { track, timestamp: new Date().toISOString() };
  try {
    if (track === "all" || track === "track1") {
      summary.track1 = await runTrack1Poc(browser, servers, screenshotsDir);
    }
    if (track === "all" || track === "craft") {
      summary.craft = await runCraftPoc(browser, servers, screenshotsDir);
    }
    if (jsonOut) {
      await fs.mkdir(path.dirname(path.resolve(jsonOut)), { recursive: true });
      await fs.writeFile(jsonOut, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
    }
    console.log("ALL REQUESTED OFFICE VENDOR POC CHECKS PASSED");
  } finally {
    await browser.close();
    await nonCoiServer.close();
    await coiServer.close();
  }
}

await main();
