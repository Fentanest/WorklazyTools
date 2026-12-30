import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import initRhwp, { HwpDocument } from "@rhwp/core";

const DIST_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");
const HWPX_SAMPLE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures/document-converters/sample.hwpx");
const HWP_SAMPLE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures/document-converters/sample.hwp");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
};

const HWPML_291 = `<?xml version="1.0" encoding="UTF-8"?><HWPML Style="embed" SubVersion="10.0.0.0" Version="2.91"><HEAD SecCnt="1"><DOCSETTING><BEGINNUMBER Page="1"/></DOCSETTING><MAPPINGTABLE><FACENAMELIST><FONTFACE Count="1" Lang="Hangul"><FONT Id="0" Name="Noto Sans KR" Type="rep"/></FONTFACE></FACENAMELIST><CHARSHAPELIST Count="1"><CHARSHAPE Height="1000" Id="0" TextColor="0"><FONTID Hangul="0" Latin="0" Hanja="0" Japanese="0" Other="0" Symbol="0" User="0"/></CHARSHAPE></CHARSHAPELIST><PARASHAPELIST Count="1"><PARASHAPE Align="Justify" Id="0"/></PARASHAPELIST><STYLELIST Count="1"><STYLE CharShape="0" EngName="Normal" Id="0" Name="Body" NextStyle="0" ParaShape="0" Type="Para"/></STYLELIST></MAPPINGTABLE></HEAD><BODY><SECTION Id="0"><P ParaShape="0" Style="0"><TEXT CharShape="0"><CHAR>hello</CHAR></TEXT></P></SECTION></BODY><TAIL></TAIL></HWPML>`;
const HML_BUFFER = Buffer.from(HWPML_291, "utf8");
const CFB_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];

const external = [];
const pageErrors = [];
const consoleErrors = [];

let server;
let base;
let browser;
let tempDir;
let appOrigin;

function assertMagic(bytes, expected, label) {
  assert.ok(bytes.length > 0, `${label} bytes must not be empty`);
  assert.deepEqual(Array.from(bytes.subarray(0, expected.length)), expected, `${label} magic mismatch`);
}

function extractDocumentText(bytes) {
  const document = new HwpDocument(new Uint8Array(bytes));
  try {
    const text = [];
    for (let section = 0; section < document.getSectionCount(); section += 1) {
      for (let paragraph = 0; paragraph < document.getParagraphCount(section); paragraph += 1) {
        text.push(document.getTextRange(section, paragraph, 0, document.getParagraphLength(section, paragraph)));
      }
    }
    return text.join("\n");
  } finally {
    document.free();
  }
}

async function startDistServer() {
  const serverInstance = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url || "/", "http://127.0.0.1");
      const pathname = decodeURIComponent(url.pathname);
      let filePath = path.resolve(DIST_ROOT, `.${pathname}`);
      if (filePath !== DIST_ROOT && !filePath.startsWith(`${DIST_ROOT}${path.sep}`)) {
        response.writeHead(403);
        response.end("Forbidden");
        return;
      }
      let stat = await fs.stat(filePath).catch(() => null);
      if (stat?.isDirectory()) {
        if (!pathname.endsWith("/")) {
          response.writeHead(301, { Location: `${pathname}/${url.search}` });
          response.end();
          return;
        }
        filePath = path.join(filePath, "index.html");
        stat = await fs.stat(filePath).catch(() => null);
      }
      if (!stat?.isFile()) {
        response.writeHead(404);
        response.end("Not found");
        return;
      }
      const extension = path.extname(filePath).toLowerCase();
      response.writeHead(200, {
        "Content-Type": MIME_TYPES[extension] ?? "application/octet-stream",
        "Cache-Control": "no-store",
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Embedder-Policy": "require-corp",
      });
      response.end(await fs.readFile(filePath));
    } catch (error) {
      response.writeHead(500);
      response.end(String(error));
    }
  });
  await new Promise((resolve, reject) => {
    serverInstance.once("error", reject);
    serverInstance.listen(0, "127.0.0.1", resolve);
  });
  return serverInstance;
}

before(async () => {
  globalThis.measureTextWidth = (_font, text) => Array.from(String(text)).length * 8;
  await initRhwp({ module_or_path: await fs.readFile(new URL("../node_modules/@rhwp/core/rhwp_bg.wasm", import.meta.url)) });
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "worklazy-hwp-editor-hml-smoke-"));
  if (process.env.TEST_BASE_URL) {
    base = process.env.TEST_BASE_URL.replace(/\/+$/, "");
  } else {
    server = await startDistServer();
    base = `http://127.0.0.1:${server.address().port}`;
  }
  appOrigin = new URL(base).origin;
  browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
});

after(async () => {
  await browser?.close();
  if (server) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  if (tempDir) await fs.rm(tempDir, { recursive: true, force: true });
  const tempExists = tempDir ? await fs.stat(tempDir).then(() => true, () => false) : false;
  console.log(`[hwp-editor-hml-smoke] external=${external.length} pageErrors=${pageErrors.length} consoleErrors=${consoleErrors.length} tempDirRemoved=${!tempExists}`);
  assert.deepEqual(external, [], "external network requests must be blocked and never occur");
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(consoleErrors, []);
  assert.equal(tempExists, false, "temporary download directory must be removed");
});

async function createPage(language, viewport = { width: 1280, height: 900 }) {
  const context = await browser.newContext({
    viewport,
    reducedMotion: "reduce",
    serviceWorkers: "block",
    acceptDownloads: true,
  });
  await context.addInitScript(() => {
    localStorage.setItem("worklazy_privacy_consent_v2", "denied");
    window.print = () => {
      try {
        const topWindow = window.top;
        if (!topWindow) return;
        topWindow.__hwpPrintCalls = Number(topWindow.__hwpPrintCalls || 0) + 1;
        topWindow.__hwpPrintCapture = { href: window.location.href };
      } catch {
      }
    };
  });
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin === appOrigin || ["blob:", "data:"].includes(url.protocol)) return route.continue();
    external.push(url.href);
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(120000);
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  await page.goto(`${base}/${language}/tools/hwp-editor/`, { waitUntil: "domcontentloaded" });
  return { context, page };
}

async function saveDownload(page, action, expectedName) {
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 120000 }),
    action(),
  ]);
  const suggested = download.suggestedFilename();
  const savedPath = path.join(tempDir, `${Date.now()}-${suggested}`);
  await download.saveAs(savedPath);
  const bytes = await fs.readFile(savedPath);
  assert.equal(suggested, expectedName);
  return bytes;
}

for (const language of ["ko", "en"]) {
  test(`${language}: HML quick actions show before Studio opening, convert to HWP/HWPX, and open the editor`, async () => {
    const { context, page } = await createPage(language);
    try {
      const input = page.locator('[data-tool-page="hwp-editor"] input[type=file]').first();
      await input.setInputFiles({ name: `sample-${language}.hml`, mimeType: "application/xml", buffer: HML_BUFFER });
      const card = page.getByTestId("hml-quick-actions-card");
      await card.waitFor({ state: "visible" });
      assert.equal(await page.getByTestId("hwp-focus-toolbar").count(), 0, "HML selection must not auto-open the Studio editor");
      const cardText = await card.innerText();
      const expectedNote = language === "ko"
        ? "편집 화면을 열고 인쇄 창을 띄웁니다. 대상에서 'PDF로 저장'을 고르세요."
        : "Opens the editor and launches the print dialog. Choose 'Save as PDF' as the destination.";
      assert.ok(cardText.includes(expectedNote), "PDF guidance line must be visible in the quick action card");
      if (language === "en") assert.doesNotMatch(cardText, /[가-힣]/u, "English quick action card must not contain Korean");

      const hwpBytes = await saveDownload(
        page,
        () => page.getByTestId("hml-quick-save-hwp").click(),
        `sample-${language}-compat.hwp`,
      );
      assertMagic(hwpBytes, CFB_MAGIC, "HWP");
      const badge = page.getByTestId("hml-content-loss-badge");
      await badge.waitFor({ state: "visible" });
      const firstBadgeText = await badge.innerText();
      if (language === "ko") assert.match(firstBadgeText, /^(손실 없음|주의 항목 \d+건)$/u);
      else assert.match(firstBadgeText, /^(No content loss|\d+ notice\(s\))$/u);

      const hwpxBytes = await saveDownload(
        page,
        () => page.getByTestId("hml-quick-save-hwpx").click(),
        `sample-${language}-compat.hwpx`,
      );
      assertMagic(hwpxBytes, ZIP_MAGIC, "HWPX");
      await badge.waitFor({ state: "visible" });

      await page.getByTestId("hml-quick-open-editor").click();
      await page.getByTestId("hwp-focus-toolbar").waitFor({ state: "visible" });
      assert.match(await page.getByTestId("hwp-focus-document").innerText(), new RegExp(`sample-${language}\\.hml`));
    } finally {
      await context.close();
    }
  });

  test(`${language}: HWPX and HWP files still open directly without the HML quick actions card`, async () => {
    const { context, page } = await createPage(language);
    try {
      const input = page.locator('[data-tool-page="hwp-editor"] input[type=file]').first();
      await input.setInputFiles({
        name: `sample-${language}.hwpx`,
        mimeType: "application/octet-stream",
        buffer: await fs.readFile(HWPX_SAMPLE),
      });
      await page.getByTestId("hwp-focus-toolbar").waitFor({ state: "visible" });
      assert.equal(await page.getByTestId("hml-quick-actions-card").count(), 0);
      assert.match(await page.getByTestId("hwp-focus-document").innerText(), new RegExp(`sample-${language}\\.hwpx`));

      await page.getByTestId("hwp-focus-open").setInputFiles({
        name: `sample-${language}.hwp`,
        mimeType: "application/x-hwp",
        buffer: await fs.readFile(HWP_SAMPLE),
      });
      await page.waitForFunction(
        name => document.querySelector('[data-testid="hwp-focus-document"] strong')?.textContent === name,
        `sample-${language}.hwp`,
      );
      assert.equal(await page.getByTestId("hml-quick-actions-card").count(), 0);
      await page.getByTestId("hwp-focus-toolbar").waitFor({ state: "visible" });
    } finally {
      await context.close();
    }
  });
}

test("HML PDF quick action opens the editor and executes the Studio print path", async () => {
  for (const [language, confirmLabel] of [["ko", "인쇄 창 열기"], ["en", "Open print dialog"]]) {
    const { context, page } = await createPage(language);
    try {
      await page.locator('[data-tool-page="hwp-editor"] input[type=file]').first().setInputFiles({
        name: `sample-${language}.hml`,
        mimeType: "application/xml",
        buffer: HML_BUFFER,
      });
      await page.getByTestId("hml-quick-actions-card").waitFor({ state: "visible" });
      await page.getByTestId("hml-quick-save-pdf").click();
      await page.getByTestId("hwp-focus-toolbar").waitFor({ state: "visible" });
      const confirm = page
        .frameLocator('[data-testid="hwp-editor-shell"] iframe')
        .getByRole("button", { name: confirmLabel, exact: true });
      await confirm.waitFor({ state: "visible" });
      await confirm.click();
      await page.waitForFunction(() => window.__hwpPrintCalls === 1);
      const capture = await page.evaluate(() => window.__hwpPrintCapture);
      assert.match(String(capture?.href ?? ""), /\/vendor\/rhwp-studio\/0\.9\.2\/print\.html$/);
      assert.equal(await page.getByTestId("hml-quick-actions-card").count(), 0);
      assert.match(await page.getByTestId("hwp-focus-document").innerText(), new RegExp(`sample-${language}\\.hml`));
    } finally {
      await context.close();
    }
  }
});

for (const [width, height] of [[360, 800], [390, 844]]) {
  for (const language of ["ko", "en"]) {
    test(`${language} ${width}x${height}: HML quick action card fits without horizontal overflow`, async () => {
      const { context, page } = await createPage(language, { width, height });
      try {
        await page.locator('[data-tool-page="hwp-editor"] input[type=file]').first().setInputFiles({
          name: `mobile-${language}.hml`,
          mimeType: "application/xml",
          buffer: HML_BUFFER,
        });
        const card = page.getByTestId("hml-quick-actions-card");
        await card.waitFor({ state: "visible" });
        const metrics = await page.evaluate(() => {
          const cardElement = document.querySelector('[data-testid="hml-quick-actions-card"]');
          const cardRect = cardElement.getBoundingClientRect();
          return {
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            cardRight: cardRect.right,
            buttons: Array.from(cardElement.querySelectorAll("button")).map(button => ({
              testId: button.getAttribute("data-testid"),
              right: button.getBoundingClientRect().right,
            })),
          };
        });
        assert.ok(metrics.scrollWidth <= metrics.innerWidth, `${language} ${width}px page overflows: ${metrics.scrollWidth} > ${metrics.innerWidth}`);
        assert.deepEqual(metrics.buttons.map(button => button.testId), [
          "hml-quick-save-hwp",
          "hml-quick-save-hwpx",
          "hml-quick-save-pdf",
          "hml-quick-open-editor",
        ]);
        for (const button of metrics.buttons) {
          assert.ok(button.right <= metrics.cardRight + 1, `${language} ${width}px ${button.testId} overflows the card`);
        }
      } finally {
        await context.close();
      }
    });
  }
}

test("Studio edits survive returning to the tool screen and card HWP/HWPX saves and re-entry", async () => {
  const { context, page } = await createPage("ko");
  try {
    await page.locator('[data-tool-page="hwp-editor"] input[type=file]').first().setInputFiles({
      name: "edited.hml",
      mimeType: "application/xml",
      buffer: HML_BUFFER,
    });
    const card = page.getByTestId("hml-quick-actions-card");
    await card.waitFor({ state: "visible" });
    await page.getByTestId("hml-quick-open-editor").click();
    await page.getByTestId("hwp-focus-toolbar").waitFor({ state: "visible" });
    const studio = page.frameLocator('[data-testid="hwp-editor-shell"] iframe');
    await studio.locator(".document-page-canvas").first().waitFor();
    await studio.locator(".document-page-canvas").first().click({ position: { x: 130, y: 130 } });
    await page.keyboard.type("EDITEDXYZ", { delay: 10 });
    await page.getByTestId("hwp-focus-toolbar").getByRole("button", { name: "도구 화면", exact: true }).click();
    await card.waitFor({ state: "visible" });

    const hwpBytes = await saveDownload(
      page,
      () => page.getByTestId("hml-quick-save-hwp").click(),
      "edited-compat.hwp",
    );
    assertMagic(hwpBytes, CFB_MAGIC, "HWP");
    assert.ok(extractDocumentText(hwpBytes).includes("EDITEDXYZ"), "card HWP save must keep the Studio edit");

    const hwpxBytes = await saveDownload(
      page,
      () => page.getByTestId("hml-quick-save-hwpx").click(),
      "edited-compat.hwpx",
    );
    assertMagic(hwpxBytes, ZIP_MAGIC, "HWPX");
    assert.ok(extractDocumentText(hwpxBytes).includes("EDITEDXYZ"), "card HWPX save must keep the Studio edit");

    await page.getByTestId("hml-quick-open-editor").click();
    await page.getByTestId("hwp-focus-toolbar").waitFor({ state: "visible" });
    await studio.locator(".document-page-canvas").first().waitFor();
    const editorBytes = await saveDownload(
      page,
      () => page.getByTestId("hwp-save").click(),
      "edited-편집.hwp",
    );
    assertMagic(editorBytes, CFB_MAGIC, "editor HWP");
    assert.ok(extractDocumentText(editorBytes).includes("EDITEDXYZ"), "re-entering the editor must keep the Studio edit");
  } finally {
    await context.close();
  }
});

test("KO to EN switch immediately localizes the broken HML card error", async () => {
  const { context, page } = await createPage("ko");
  try {
    await page.locator('[data-tool-page="hwp-editor"] input[type=file]').first().setInputFiles({
      name: "broken.hml",
      mimeType: "application/xml",
      buffer: Buffer.from('<?xml version="1.0"?><HWPML><BROKEN', "utf8"),
    });
    await page.getByTestId("hml-quick-actions-card").waitFor({ state: "visible" });
    await page.getByTestId("hml-quick-save-hwp").click();
    const error = page.getByTestId("hml-quick-error");
    await error.waitFor({ state: "visible" });
    assert.match(await error.innerText(), /HML 문서를 읽지 못했습니다/);
    await page.locator('select[data-ui-component="language-switcher"]:visible').first().selectOption("en");
    await page.waitForURL(/\/en\//);
    await page.waitForFunction(() => document.querySelector('[data-testid="hml-quick-error"]')?.textContent?.includes("Could not read the HML document"));
    const englishError = await page.getByTestId("hml-quick-error").innerText();
    assert.match(englishError, /^Could not read the HML document\./);
    assert.doesNotMatch(englishError, /[가-힣]/u);
  } finally {
    await context.close();
  }
});
