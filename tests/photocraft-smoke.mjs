import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { chromium } from "playwright";
import { PNG } from "pngjs";

import { startRecoveryServer } from "./recovery-server.mjs";

const base = await startRecoveryServer({ root: "dist" });
const browser = await chromium.launch({
  executablePath: process.env.CHROME_EXECUTABLE || "/usr/bin/google-chrome",
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--enable-unsafe-swiftshader"],
});
const koPages = JSON.parse(await fs.readFile("src/locales/ko/pages.json", "utf8"));
const photoStorageCopy = koPages.privacy.photoEditorStorage;
const ADSENSE_URL_PREFIX = "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

function pngBuffer(width = 160, height = 120) {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (width * y + x) * 4;
      png.data[index] = (x * 7) % 256;
      png.data[index + 1] = (y * 5) % 256;
      png.data[index + 2] = 120;
      png.data[index + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

function solidShapePng(width = 240, height = 180) {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (width * y + x) * 4;
      const foreground = x >= 80 && x < 160 && y >= 50 && y < 130;
      png.data[index] = foreground ? 230 : 30;
      png.data[index + 1] = foreground ? 40 : 120;
      png.data[index + 2] = foreground ? 40 : 230;
      png.data[index + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

function psdBuffer(width = 64, height = 64) {
  const bytes = Buffer.alloc(26 + 4 + 4 + 4 + 2 + 3 * width * height);
  let offset = 0;
  bytes.write("8BPS", offset);
  offset += 4;
  bytes.writeUInt16BE(1, offset);
  offset += 2;
  offset += 6;
  bytes.writeUInt16BE(3, offset);
  offset += 2;
  bytes.writeUInt32BE(height, offset);
  offset += 4;
  bytes.writeUInt32BE(width, offset);
  offset += 4;
  bytes.writeUInt16BE(8, offset);
  offset += 2;
  bytes.writeUInt16BE(3, offset);
  offset += 2;
  offset += 4;
  offset += 4;
  offset += 4;
  bytes.writeUInt16BE(0, offset);
  offset += 2;
  for (let channel = 0; channel < 3; channel += 1) {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        bytes[offset++] = channel === 0 ? (x * 4) % 256 : channel === 1 ? (y * 4) % 256 : 180;
      }
    }
  }
  return bytes;
}

async function trackedContext({
  viewport = { width: 1440, height: 900 },
  hasTouch = false,
  mockProviders = false,
  stubAdsense = false,
  delayPartAaMs = 0,
  abortPhotoVendor = false,
} = {}) {
  const context = await browser.newContext({
    locale: "ko-KR",
    viewport,
    hasTouch,
    serviceWorkers: "allow",
    acceptDownloads: true,
  });
  await context.addInitScript((mock) => {
    if (mock) window.__WORKLAZY_MOCK_PROVIDERS__ = true;
    window.__docToken = `${Math.random().toString(36).slice(2)}-${Date.now()}`;
    window.__photoPreferenceHostWrites = 0;
    window.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      const record = { blockedURI: event.blockedURI, violatedDirective: event.violatedDirective };
      window.__cspViolations.push(record);
      try {
        if (window.top && window.top !== window) {
          window.top.__cspViolations = window.top.__cspViolations || [];
          window.top.__cspViolations.push(record);
        }
      } catch {}
    });
    if (window.top === window) {
      const originalSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function patchedSetItem(key, value) {
        if (key === "photocraft.preferences") window.__photoPreferenceHostWrites += 1;
        return originalSetItem.call(this, key, value);
      };
    }
  }, mockProviders);
  const externalRequests = [];
  const photoRequests = [];
  let delayedPartAa = 0;
  await context.route("**/*", async (route) => {
    const url = route.request().url();
    if (url.startsWith(base.url) || url.startsWith("data:") || url.startsWith("blob:")) {
      if (url.includes("/vendor/photocraft/")) photoRequests.push(url);
      if (abortPhotoVendor && url.includes("/vendor/photocraft/")) return route.abort();
      if (delayPartAaMs && /\/vendor\/photocraft\/0\.25\.0\/app\/[^/]+\.part-aa(?:\?.*)?$/.test(url)) {
        delayedPartAa += 1;
        await sleep(delayPartAaMs);
      }
      return route.continue();
    }
    externalRequests.push(url);
    if (stubAdsense && url.startsWith(ADSENSE_URL_PREFIX)) {
      return route.fulfill({
        status: 200,
        contentType: "application/javascript",
        headers: { "Access-Control-Allow-Origin": "*" },
        body: "window.adsbygoogle = window.adsbygoogle || [];",
      });
    }
    return route.abort();
  });
  return { context, externalRequests, photoRequests, delayedPartAa: () => delayedPartAa };
}

async function photoFrame(page) {
  const handle = await page.locator('[data-testid="photo-editor-iframe"]').elementHandle({ timeout: 20_000 });
  assert.ok(handle, "photo editor iframe is missing");
  const frame = await handle.contentFrame();
  assert.ok(frame, "photo editor iframe frame is unavailable");
  await frame.locator("#photocraft_canvas").waitFor({ timeout: 20_000 });
  return frame;
}

async function waitReady(page, timeout = 60_000) {
  await page.waitForSelector('[data-testid="photo-editor-status-badge"][data-status="ready"]', { timeout });
}

async function canvasHash(frame) {
  return hash(await frame.locator("#photocraft_canvas").screenshot());
}

async function canvasPixels(frame) {
  return PNG.sync.read(await frame.locator("#photocraft_canvas").screenshot());
}

function photoPixel(image, x, y) {
  const index = (image.width * y + x) * 4;
  return { r: image.data[index], g: image.data[index + 1], b: image.data[index + 2], a: image.data[index + 3] };
}

function isBlueBackground(pixel) {
  return pixel.b > pixel.r + 60 && pixel.b > pixel.g + 60;
}

function isRedForeground(pixel) {
  return pixel.r > pixel.b + 60 && pixel.r > pixel.g + 60;
}

async function waitForSolidShape(frame, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const image = await canvasPixels(frame);
    if (isBlueBackground(photoPixel(image, 310, 320)) && isRedForeground(photoPixel(image, 410, 395))) return image;
    await sleep(150);
  }
  throw new Error("solid blue background and red foreground did not render on the PhotoCraft canvas");
}

function hasCheckerboardBackground(image) {
  const brightness = new Set();
  for (let y = 307; y <= 350; y += 1) {
    for (let x = 295; x <= 365; x += 1) {
      const pixel = photoPixel(image, x, y);
      if (Math.abs(pixel.r - pixel.g) > 8 || Math.abs(pixel.g - pixel.b) > 8) return false;
      brightness.add(pixel.r);
    }
  }
  return Math.max(...brightness) - Math.min(...brightness) >= 20;
}

async function waitForRemovedBackground(frame, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const image = await canvasPixels(frame);
    if (hasCheckerboardBackground(image)) return image;
    await sleep(150);
  }
  throw new Error("Remove background did not turn the blue background area into a transparent checkerboard");
}

async function dropInPhotoCraft(frame, { name, mimeType, buffer }) {
  await frame.evaluate(({ name, mimeType, bytes }) => {
    const binary = atob(bytes);
    const data = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    const file = new File([data], name, { type: mimeType });
    const canvas = document.getElementById("photocraft_canvas");
    if (!canvas) throw new Error("PhotoCraft canvas is unavailable");
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    for (const type of ["dragenter", "dragover", "drop"]) {
      canvas.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: 16, clientY: 16 }));
    }
  }, { name, mimeType, bytes: buffer.toString("base64") });
}

async function dropOnLanding(page, file) {
  await page.goto(`${base.url}/ko/tools/photo-editor/`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="photo-editor-notices"]', { timeout: 20_000 });
  const input = page.locator('[data-testid="photo-editor-landing-drop"] input[type="file"]');
  await input.setInputFiles(file);
}

async function waitFileStatus(page, fileName, timeout = 10_000) {
  await page.waitForFunction(
    (name) => document.querySelector('[data-testid="photo-editor-file-status"]')?.textContent?.includes(name),
    fileName,
    { timeout },
  );
}

async function downloadPsd(page, frame) {
  await frame.locator("#photocraft_canvas").click({ position: { x: 200, y: 200 } });
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 20_000 }),
    frame.locator("#photocraft_canvas").press("Control+s"),
  ]);
  const filePath = await download.path();
  assert.ok(filePath, "Ctrl+S did not produce a local download path");
  const bytes = await fs.readFile(filePath);
  assert.ok(bytes.length > 1_000, `saved file is unexpectedly small: ${bytes.length}`);
  assert.equal(bytes.subarray(0, 4).toString("ascii"), "8BPS", "saved file must be a valid PSD");
  return { name: download.suggestedFilename(), size: bytes.length };
}

async function documentHandoffRecords(page) {
  return page.evaluate(() => new Promise((resolve) => {
    const request = indexedDB.open("worklazy-document-transition", 1);
    request.onerror = () => resolve(-1);
    request.onsuccess = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("handoffs")) {
        db.close();
        resolve(0);
        return;
      }
      const count = db.transaction("handoffs", "readonly").objectStore("handoffs").count();
      count.onsuccess = () => { db.close(); resolve(count.result); };
      count.onerror = () => { db.close(); resolve(-1); };
    };
  }));
}

try {
  {
    const tracked = await trackedContext();
    const { page, context } = { page: await tracked.context.newPage(), context: tracked.context };
    try {
      await page.goto(`${base.url}/ko/tools/photo-editor/`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector('[data-testid="photo-editor-notices"]');
      assert.equal(await page.locator('[data-testid^="photo-editor-notice-"]').count(), 6);
      assert.equal(await page.locator('[data-testid="photo-editor-quick-editor-link"]').getAttribute("href"), "/ko/tools/image-studio");
      assert.equal(await page.locator('[data-ad-content-ready="true"]').count(), 1);
      const landingText = [
        await page.title(),
        await page.locator('meta[name="description"]').getAttribute("content") ?? "",
        await page.locator("body").innerText(),
      ].join("\n");
      assert.doesNotMatch(landingText, /포토샵|Photoshop|ArtCraft/i);
      assert.equal(tracked.externalRequests.length, 0);
      console.log("PASS 1 landing notices, words, alternative link and ad readiness");
    } finally {
      await context.close();
    }
  }

  {
    const tracked = await trackedContext();
    const page = await tracked.context.newPage();
    try {
      await dropOnLanding(page, { name: "sample.png", mimeType: "image/png", buffer: pngBuffer() });
      await page.waitForSelector('[data-testid="photo-editor-iframe"]', { timeout: 20_000 });
      const docTokenBefore = await page.evaluate(() => window.__docToken);
      const frame = await photoFrame(page);
      const canvasBefore = await canvasHash(frame);
      await page.waitForURL(/\/ko\/tools\/photo-editor\/app\/?$/, { timeout: 15_000 });
      await waitFileStatus(page, "sample.png");
      await waitReady(page);
      await sleep(600);
      const canvasAfter = await canvasHash(frame);
      assert.notEqual(canvasBefore, canvasAfter, "canvas pixels must change after the dropped image opens");
      assert.equal(await page.evaluate(() => window.__docToken), docTokenBefore, "memory handoff must use SPA navigation");
      assert.equal(await page.locator('[data-testid="photo-editor-reinject"]').count(), 1);
      assert.equal(await page.locator('[data-testid="photo-editor-download-handoff"]').count(), 1);
      assert.equal(await documentHandoffRecords(page), 0);
      const photoFilesAfterReady = tracked.photoRequests.filter((url) => url.includes("/vendor/photocraft/0.25.0/"));
      assert.ok(photoFilesAfterReady.some((url) => url.endsWith("/vendor/photocraft/0.25.0/") || url.includes("/vendor/photocraft/0.25.0/index.html")));
      console.log("PASS 2 memoryHandoff PNG drop, SPA move, ready, canvas change and host buttons");
    } finally {
      await tracked.context.close();
    }
  }

  {
    const tracked = await trackedContext({ mockProviders: true, stubAdsense: true });
    const page = await tracked.context.newPage();
    try {
      await page.goto(`${base.url}/ko/tools/photo-editor/`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("script[data-worklazy-adsense]", { state: "attached", timeout: 10_000 });
      const docTokenBefore = await page.evaluate(() => window.__docToken);
      await page.locator('[data-testid="photo-editor-landing-drop"] input[type="file"]').setInputFiles({
        name: "ad-path.png",
        mimeType: "image/png",
        buffer: pngBuffer(),
      });
      await page.waitForSelector('[data-tool-page="photo-editor-app"]', { timeout: 20_000 });
      const mountAt = Date.now();
      await waitFileStatus(page, "ad-path.png", 5_000);
      const handoffElapsed = Date.now() - mountAt;
      assert.ok(handoffElapsed < 1_000, `document handoff was not consumed immediately after mount: ${handoffElapsed}ms`);
      assert.notEqual(await page.evaluate(() => window.__docToken), docTokenBefore, "ad-contaminated handoff must perform a full reload");
      assert.equal(await page.locator('script[data-worklazy-adsense]').count(), 0);
      assert.equal(await documentHandoffRecords(page), 0);
      assert.equal(await page.evaluate(() => sessionStorage.getItem("worklazy-document-transition:photo-editor")), null);
      assert.equal(await page.locator('[data-testid="photo-editor-file-status"]').textContent().then((text) => text.includes("ad-path.png")), true);
      await waitReady(page);
      console.log("PASS 3 documentHandoff full reload, immediate IDB deletion, ad-free workspace and boot");
    } finally {
      await tracked.context.close();
    }
  }

  {
    const tracked = await trackedContext({ delayPartAaMs: 40_000 });
    const page = await tracked.context.newPage();
    try {
      await dropOnLanding(page, { name: "slow.png", mimeType: "image/png", buffer: pngBuffer() });
      await page.waitForSelector('[data-testid="photo-editor-iframe"]', { timeout: 20_000 });
      await page.waitForSelector('[data-testid="photo-editor-status-badge"][data-status="loading"]', { timeout: 10_000 });
      const frame = await photoFrame(page);
      const loadingCanvas = await canvasHash(frame);
      await page.waitForFunction(() => {
        const badge = document.querySelector('[data-testid="photo-editor-status-badge"]');
        if (badge?.getAttribute("data-status") !== "loading") return false;
        const match = badge.textContent?.match(/(\d+)\s*(?:초 경과|s elapsed)/);
        return Boolean(match && Number(match[1]) >= 35);
      }, null, { timeout: 45_000 });
      assert.equal(await page.locator('[data-testid="photo-editor-boot-error"]').count(), 0);
      assert.equal(tracked.delayedPartAa(), 1);
      await waitReady(page, 45_000);
      await waitFileStatus(page, "slow.png");
      await sleep(600);
      assert.notEqual(await canvasHash(frame), loadingCanvas, "file must open after the delayed download completes");
      assert.equal(await page.locator('[data-testid="photo-editor-boot-error"]').count(), 0);
      console.log("PASS 4 40s delayed part-aa waited without timeout, elapsed >= 35s, then ready with file injected");
    } finally {
      await tracked.context.close();
    }
  }

  {
    const tracked = await trackedContext();
    const page = await tracked.context.newPage();
    const fontStatuses = [];
    page.on("response", (response) => {
      if (response.url().includes("/vendor/photocraft/0.25.0/fonts/NanumGothic-Regular.ttf")) {
        fontStatuses.push(response.status());
      }
    });
    try {
      await page.goto(`${base.url}/ko/`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(
        () => navigator.serviceWorker?.controller?.scriptURL?.endsWith("/service-worker.js"),
        null,
        { timeout: 30_000 },
      );
      await dropOnLanding(page, { name: "hangul.png", mimeType: "image/png", buffer: pngBuffer() });
      await page.waitForURL(/\/ko\/tools\/photo-editor\/app\/?$/, { timeout: 15_000 });
      await waitFileStatus(page, "hangul.png");
      await waitReady(page);
      assert.ok(await page.evaluate(() => navigator.serviceWorker?.controller?.scriptURL?.endsWith("/service-worker.js")), "root service worker must control the workspace document");
      const frame = await photoFrame(page);
      const canvas = frame.locator("#photocraft_canvas");
      await sleep(600);
      const beforeText = await canvasHash(frame);
      await canvas.click({ position: { x: 400, y: 300 } });
      await canvas.press("t");
      await sleep(300);
      await canvas.click({ position: { x: 500, y: 350 } });
      await page.keyboard.insertText("한글 테스트");
      await sleep(800);
      const afterText = await canvasHash(frame);
      assert.notEqual(afterText, beforeText, "Korean text entry must change the canvas pixels");
      for (let attempt = 0; attempt < 50 && !fontStatuses.includes(200); attempt += 1) await sleep(100);
      assert.ok(fontStatuses.includes(200), `NanumGothic font must load with HTTP 200: ${JSON.stringify(fontStatuses)}`);
      const savedPngFlow = await downloadPsd(page, frame);
      assert.match(savedPngFlow.name, /\.psd$/i);

      const psdPage = await tracked.context.newPage();
      try {
        await dropOnLanding(psdPage, { name: "layered.psd", mimeType: "image/vnd.adobe.photoshop", buffer: psdBuffer() });
        await psdPage.waitForSelector('[data-testid="photo-editor-iframe"]', { timeout: 20_000 });
        const psdFrame = await photoFrame(psdPage);
        const beforePsd = await canvasHash(psdFrame);
        await psdPage.waitForURL(/\/ko\/tools\/photo-editor\/app\/?$/, { timeout: 15_000 });
        await waitFileStatus(psdPage, "layered.psd");
        await waitReady(psdPage);
        await sleep(600);
        assert.notEqual(await canvasHash(psdFrame), beforePsd, "dropped PSD must change the canvas pixels");
        const savedPsdFlow = await downloadPsd(psdPage, psdFrame);
        assert.match(savedPsdFlow.name, /\.psd$/i);
        console.log(`PASS 5 SW controller, Korean text (font 200), Ctrl+S ${savedPngFlow.size}B PSD, PSD drop and re-save ${savedPsdFlow.size}B`);
      } finally {
        await psdPage.close();
      }
    } finally {
      await tracked.context.close();
    }
  }

  {
    const tracked = await trackedContext();
    const page = await tracked.context.newPage();
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(String(error)));
    try {
      await dropOnLanding(page, { name: "network.png", mimeType: "image/png", buffer: solidShapePng() });
      await page.waitForURL(/\/ko\/tools\/photo-editor\/app\/?$/, { timeout: 15_000 });
      await waitFileStatus(page, "network.png");
      await waitReady(page);
      const frame = await photoFrame(page);
      const canvas = frame.locator("#photocraft_canvas");
      const beforeRemoval = await waitForSolidShape(frame);
      assert.equal(isBlueBackground(photoPixel(beforeRemoval, 310, 320)), true, "dropped image must start with the solid blue background");
      assert.equal(isRedForeground(photoPixel(beforeRemoval, 410, 395)), true, "dropped image must start with the red foreground");
      await canvas.click({ position: { x: 380, y: 514 } });
      const afterRemoval = await waitForRemovedBackground(frame);
      assert.equal(hasCheckerboardBackground(afterRemoval), true, "Remove background must turn the blue background into a transparent checkerboard");
      assert.equal(isRedForeground(photoPixel(afterRemoval, 410, 395)), true, "Remove background must keep the red foreground pixel");
      assert.equal(await page.locator('[data-testid="photo-editor-boot-error"]').count(), 0);
      assert.equal(await page.evaluate(() => window.__photoPreferenceHostWrites), 0, "host must not call localStorage.setItem for photocraft.preferences");
      const openerWrapped = await page.evaluate(() => {
        const iframe = document.querySelector('[data-testid="photo-editor-iframe"]');
        return iframe?.contentWindow?.open?.worklazyPhotoCraftOpenGuard === true;
      });
      assert.equal(openerWrapped, true, "iframe contentWindow.open must carry the noopener/noreferrer guard");
      await page.evaluate(() => {
        document.querySelector('[data-testid="photo-editor-iframe"]').contentWindow.location.href = "/ko/tools/photo-editor/";
      });
      await page.waitForSelector('[data-testid="photo-editor-notice"]', { timeout: 10_000 });
      await page.waitForFunction(() => {
        const iframe = document.querySelector('[data-testid="photo-editor-iframe"]');
        try {
          return iframe?.contentWindow?.location?.pathname === "/vendor/photocraft/0.25.0/";
        } catch {
          return false;
        }
      }, null, { timeout: 10_000 });
      await waitReady(page, 30_000);
      assert.deepEqual(pageErrors, []);
      const frameViolations = await frame.evaluate(() => window.__cspViolations ?? []);
      const hostViolations = await page.evaluate(() => window.__cspViolations ?? []);
      assert.deepEqual(frameViolations, [], `iframe CSP violations: ${JSON.stringify(frameViolations)}`);
      assert.deepEqual(hostViolations, [], `CSP violations: ${JSON.stringify(hostViolations)}`);
      assert.deepEqual(tracked.externalRequests, [], `PhotoCraft must not make external requests: ${JSON.stringify(tracked.externalRequests)}`);
      console.log("PASS 6 Remove background turns blue background to checkerboard, keeps red foreground, external=0, CSP=0, host preferences write=0, open guard, path escape recovery");
    } finally {
      await tracked.context.close();
    }
  }

  {
    const tracked = await trackedContext({ viewport: { width: 390, height: 844 }, hasTouch: true, abortPhotoVendor: true });
    const page = await tracked.context.newPage();
    try {
      await page.goto(`${base.url}/ko/tools/photo-editor/app/`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector('[data-testid="photo-editor-mobile-gate"]', { timeout: 10_000 });
      await sleep(800);
      assert.equal(await page.locator('[data-testid="photo-editor-iframe"]').count(), 0);
      const beforeRequests = tracked.photoRequests.filter((url) => /photocraft-web-boot|\.part-aa/.test(url)).length;
      assert.equal(beforeRequests, 0, "mobile gate must block all PhotoCraft asset requests");
      await page.locator('[data-testid="photo-editor-mobile-proceed"]').click();
      await page.waitForSelector('[data-testid="photo-editor-iframe"]', { timeout: 5_000 });
      for (let attempt = 0; attempt < 50; attempt += 1) {
        if (tracked.photoRequests.some((url) => url.includes("/vendor/photocraft/0.25.0/"))) break;
        await sleep(100);
      }
      assert.ok(tracked.photoRequests.some((url) => url.includes("/vendor/photocraft/0.25.0/")), "proceeding must start loading the iframe document");
      console.log("PASS 7 mobile gate blocks downloads and proceed starts iframe load");
    } finally {
      await tracked.context.close();
    }
  }

  {
    const tracked = await trackedContext();
    const page = await tracked.context.newPage();
    try {
      await page.goto(`${base.url}/ko/tools/photo-editor/app/`, { waitUntil: "domcontentloaded" });
      await waitReady(page);
      const frame = await photoFrame(page);
      const canvas = frame.locator("#photocraft_canvas");
      await sleep(400);
      await canvas.click({ position: { x: 200, y: 200 } });
      await canvas.press("Alt+Shift+H");
      await page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "photo-editor-escape-target", null, { timeout: 5_000 });
      await canvas.click({ position: { x: 200, y: 200 } });
      await canvas.press("Control+F6");
      await page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "photo-editor-escape-target", null, { timeout: 5_000 });
      console.log("PASS 8 Alt+Shift+H and Ctrl+F6 move focus to the host escape target");
    } finally {
      await tracked.context.close();
    }
  }

  {
    const tracked = await trackedContext();
    const page = await tracked.context.newPage();
    try {
      await page.goto(`${base.url}/ko/privacy/`, { waitUntil: "domcontentloaded" });
      const card = page.locator('[data-testid="privacy-photocraft-storage"]');
      await card.waitFor({ timeout: 15_000 });
      await page.evaluate(async () => {
        localStorage.setItem("photocraft.preferences", JSON.stringify({ probe: 1 }));
        await new Promise((resolve, reject) => {
          const request = indexedDB.open("photocraft.presets", 2);
          request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains("files")) db.createObjectStore("files", { keyPath: "name" });
          };
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const tx = db.transaction("files", "readwrite");
            tx.objectStore("files").put({ name: "probe", data: "tip" });
            tx.oncomplete = () => { db.close(); resolve(); };
            tx.onerror = () => reject(tx.error);
          };
        });
      });
      await card.locator("button").click();
      await page.waitForFunction(
        (expected) => document.querySelector('[data-testid="privacy-photocraft-storage"] [role="status"]')?.textContent === expected,
        photoStorageCopy.ok,
        { timeout: 5_000 },
      );
      const cleared = await page.evaluate(async () => ({
        preference: localStorage.getItem("photocraft.preferences"),
        databases: (await indexedDB.databases()).map((entry) => entry.name),
      }));
      assert.equal(cleared.preference, null);
      assert.ok(!cleared.databases.includes("photocraft.presets"));

      await page.evaluate(async () => {
        localStorage.setItem("photocraft.preferences", JSON.stringify({ probe: 2 }));
        window.__blockingPresetDb = await new Promise((resolve, reject) => {
          const request = indexedDB.open("photocraft.presets", 2);
          request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains("files")) db.createObjectStore("files", { keyPath: "name" });
          };
          request.onerror = () => reject(request.error);
          request.onsuccess = () => resolve(request.result);
        });
      });
      await card.locator("button").click();
      await page.waitForFunction(
        (expected) => document.querySelector('[data-testid="privacy-photocraft-storage"] [role="status"]')?.textContent === expected,
        photoStorageCopy.blocked,
        { timeout: 5_000 },
      );
      assert.equal(await page.evaluate(() => localStorage.getItem("photocraft.preferences")), null);
      await page.evaluate(() => window.__blockingPresetDb?.close());
      console.log("PASS 9 privacy card clears preferences and presets and reports blocked with an open IDB connection");
    } finally {
      await tracked.context.close();
    }
  }

  {
    const tracked = await trackedContext();
    const page = await tracked.context.newPage();
    try {
      await page.goto(`${base.url}/ko/tools/photo-editor/`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector('[data-testid="photo-editor-notices"]', { timeout: 20_000 });
      await page.locator('[data-testid="photo-editor-open-app"]').click();
      await page.waitForURL(/\/ko\/tools\/photo-editor\/app\/?$/, { timeout: 15_000 });
      await waitReady(page);
      const frame = await photoFrame(page);
      await dropInPhotoCraft(frame, { name: "direct.png", mimeType: "image/png", buffer: solidShapePng() });
      await waitForSolidShape(frame);
      const appUrl = page.url();
      await page.locator('.sidebar a[href="/ko/tools/excel-merger"]').click();
      await page.locator('[data-testid="unsaved-work-dialog"]').waitFor({ state: "visible", timeout: 5_000 });
      assert.equal(await page.locator('[data-testid="unsaved-work-dialog"][open]').count(), 1);
      assert.equal(page.url(), appUrl);
      await page.locator('[data-testid="unsaved-stay"]').click();
      await page.locator('[data-testid="unsaved-work-dialog"]').waitFor({ state: "hidden", timeout: 5_000 });
      await page.goBack();
      await page.locator('[data-testid="unsaved-work-dialog"]').waitFor({ state: "visible", timeout: 5_000 });
      assert.equal(await page.locator('[data-testid="unsaved-work-dialog"][open]').count(), 1);
      assert.equal(page.url(), appUrl);
      await page.locator('[data-testid="unsaved-stay"]').click();
      await page.locator('[data-testid="unsaved-work-dialog"]').waitFor({ state: "hidden", timeout: 5_000 });
      console.log("PASS 10 direct-entry editor document guards sidebar navigation and browser back");
    } finally {
      await tracked.context.close();
    }
  }

  {
    const tracked = await trackedContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const page = await tracked.context.newPage();
    try {
      await dropOnLanding(page, { name: "mobile.png", mimeType: "image/png", buffer: solidShapePng() });
      await page.waitForURL(/\/ko\/tools\/photo-editor\/app\/?$/, { timeout: 15_000 });
      await page.waitForSelector('[data-testid="photo-editor-mobile-gate"]', { timeout: 10_000 });
      await page.waitForSelector('[data-testid="photo-editor-mobile-download"]', { timeout: 10_000 });
      await sleep(500);
      assert.equal(await page.locator('[data-testid="photo-editor-iframe"]').count(), 0);
      const vendorRequests = tracked.photoRequests.filter((url) => url.includes("/vendor/photocraft/"));
      assert.equal(vendorRequests.length, 0, `mobile gate must not request PhotoCraft assets: ${JSON.stringify(vendorRequests)}`);
      await page.locator('[data-testid="photo-editor-mobile-quick"]').click();
      await page.waitForURL(/\/ko\/tools\/image-studio\/?$/, { timeout: 15_000 });
      assert.equal(await page.locator('[data-testid="unsaved-work-dialog"][open]').count(), 0, "quick editor handoff must not show the unsaved-work dialog");
      await page.waitForSelector('[data-tool-page="image-studio"][data-editor-loaded="true"]', { timeout: 30_000 });
      assert.equal(await page.locator('[data-testid="image-handoff-recovery"]').count(), 0);
      console.log("PASS 11 mobile gate quick editor receives the dropped PNG without guard dialog or vendor requests");
    } finally {
      await tracked.context.close();
    }
  }
} finally {
  await browser.close();
  await base.close();
}
