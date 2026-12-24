import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import { chromium } from "playwright";

import { startRecoveryServer } from "./recovery-server.mjs";

const RAW_KEY_RE = /\b(?:common|tools|features|pages|seo):[a-zA-Z0-9_.-]+|\bstatus\.preparing\b|\btextTools\.[a-zA-Z0-9_.-]+|\blanguage\.switchLabel\b/;

const koGuides = JSON.parse(await fs.readFile("src/locales/ko/guides.json", "utf8"));
const enGuides = JSON.parse(await fs.readFile("src/locales/en/guides.json", "utf8"));

async function createSamplePdfBuffer(pageCount = 2) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i += 1) {
    const page = doc.addPage([420, 595]);
    page.drawText(`R6 Locale Preserve Page ${i + 1}`, { x: 40, y: 520, size: 18 });
  }
  return Buffer.from(await doc.save());
}

const server = await startRecoveryServer({
  root: process.env.R6_DIST || "dist",
  port: Number(process.env.R6_TEST_PORT || "0"),
});

const browser = await chromium.launch({
  executablePath: process.env.CHROME_EXECUTABLE || "/usr/bin/google-chrome",
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

function resetServer() {
  server.state.fault = "";
  server.state.asset = "__none__";
  server.state.remaining = Infinity;
  server.state.delay = 0;
  server.state.transform = null;
  server.state.htmlRoot = null;
}

async function openContext() {
  const context = await browser.newContext({
    viewport: { width: 1365, height: 900 },
    locale: "ko-KR",
    serviceWorkers: "block",
  });
  await context.addInitScript(() => {
    localStorage.setItem("worklazy_privacy_consent_v2", "denied");
  });
  await context.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (route) => route.abort());
  return context;
}

async function attachRawKeyObserver(page) {
  await page.evaluate(() => {
    const rawRe = /\b(?:common|tools|features|pages|seo):[a-zA-Z0-9_.-]+|\bstatus\.preparing\b|\btextTools\.[a-zA-Z0-9_.-]+|\blanguage\.switchLabel\b/;
    window.__r6RawKeys = [];
    const scan = () => {
      const text = document.body?.innerText || "";
      const match = text.match(rawRe);
      if (match) window.__r6RawKeys.push(match[0]);
    };
    scan();
    window.__r6Observer = new MutationObserver(scan);
    window.__r6Observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
  });
}

async function runCase(name, fn) {
  resetServer();
  const requestStart = server.state.requests.length;
  const context = await openContext();
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  try {
    await fn({ page, context, pageErrors, requestStart });
    console.log(`PASS ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}: ${error?.stack || error}`);
    throw error;
  } finally {
    await context.close();
  }
}

try {
  // 1. Text input tool: first switch (unloaded en) + return switch (loaded ko)
  await runCase("text-tools-state-dom-focus-preservation", async ({ page, pageErrors, requestStart }) => {
    await page.goto(`${server.url}/ko/tools/text-tools/`, { waitUntil: "domcontentloaded" });
    await page.locator('[data-testid="text-tools-input"]').waitFor();
    assert.equal(
      server.state.requests.slice(requestStart).filter((req) => req.pathname.includes("locale-en-")).length,
      0,
      "initial /ko/ load must not request locale-en",
    );

    await attachRawKeyObserver(page);
    const sampleText = "R6-locale-preserve-문장-98765\nSecond line stays intact.";
    const textarea = page.locator('[data-testid="text-tools-input"]');
    await textarea.fill(sampleText);

    const switcher = page.locator('.wl-topbar select[data-ui-component="language-switcher"]');
    await page.evaluate(() => {
      window.__r6Textarea = document.querySelector('[data-testid="text-tools-input"]');
      window.__r6Switcher = document.querySelector('.wl-topbar select[data-ui-component="language-switcher"]');
    });
    await switcher.focus();
    await switcher.selectOption("en");

    await page.waitForURL(/\/en\/tools\/text-tools\/?$/);
    await page.waitForFunction(
      (expectedTitle) =>
        document.documentElement.lang === "en" &&
        document.querySelector("#tool-guide-title")?.textContent === expectedTitle,
      enGuides.textTools.title,
    );

    const afterEn = await page.evaluate(() => {
      const currentTextarea = document.querySelector('[data-testid="text-tools-input"]');
      return {
        value: currentTextarea?.value,
        sameTextareaNode: currentTextarea === window.__r6Textarea,
        switcherFocused: document.activeElement === window.__r6Switcher,
        activeTag: document.activeElement?.tagName,
        rawKeys: window.__r6RawKeys,
        bodyText: document.body.innerText,
      };
    });
    assert.equal(afterEn.value, sampleText, "first switch (ko->en) must preserve textarea value");
    assert.equal(afterEn.sameTextareaNode, true, "first switch (ko->en) must keep the same textarea DOM element (0 unmount)");
    assert.equal(afterEn.switcherFocused, true, `first switch (ko->en) must keep focus on language switcher (got ${afterEn.activeTag})`);
    assert.equal(afterEn.rawKeys.length, 0, `raw keys observed during ko->en: ${afterEn.rawKeys.join(", ")}`);
    assert.doesNotMatch(afterEn.bodyText, RAW_KEY_RE);
    assert.equal(pageErrors.length, 0, `pageerrors during ko->en: ${pageErrors.join("; ")}`);

    // Return switch (en -> ko, already loaded)
    await switcher.selectOption("ko");
    await page.waitForURL(/\/ko\/tools\/text-tools\/?$/);
    await page.waitForFunction(
      (expectedTitle) =>
        document.documentElement.lang === "ko" &&
        document.querySelector("#tool-guide-title")?.textContent === expectedTitle,
      koGuides.textTools.title,
    );

    const afterKo = await page.evaluate(() => {
      const currentTextarea = document.querySelector('[data-testid="text-tools-input"]');
      return {
        value: currentTextarea?.value,
        sameTextareaNode: currentTextarea === window.__r6Textarea,
        switcherFocused: document.activeElement === window.__r6Switcher,
        activeTag: document.activeElement?.tagName,
        rawKeys: window.__r6RawKeys,
        bodyText: document.body.innerText,
      };
    });
    assert.equal(afterKo.value, sampleText, "return switch (en->ko) must preserve textarea value");
    assert.equal(afterKo.sameTextareaNode, true, "return switch (en->ko) must keep the same textarea DOM element (0 unmount)");
    assert.equal(afterKo.switcherFocused, true, `return switch (en->ko) must keep focus on language switcher (got ${afterKo.activeTag})`);
    assert.equal(afterKo.rawKeys.length, 0, `raw keys observed during en->ko: ${afterKo.rawKeys.join(", ")}`);
    assert.doesNotMatch(afterKo.bodyText, RAW_KEY_RE);
    assert.equal(pageErrors.length, 0, `pageerrors during en->ko: ${pageErrors.join("; ")}`);
  });

  // 2. File upload tool (pdf-editor): uploaded PDF file + pages stay across unloaded & loaded switches
  await runCase("pdf-editor-file-state-preservation", async ({ page, pageErrors }) => {
    const pdfBuffer = await createSamplePdfBuffer(2);
    await page.goto(`${server.url}/ko/tools/pdf-editor/`, { waitUntil: "domcontentloaded" });
    await page.locator('[data-tool-page="pdf-editor"]').waitFor();
    await attachRawKeyObserver(page);

    const fileInput = page.locator('[data-tool-page="pdf-editor"] input[type="file"]').first();
    await fileInput.setInputFiles({
      name: "r6-preserve-sample.pdf",
      mimeType: "application/pdf",
      buffer: pdfBuffer,
    });

    await page.waitForFunction(() => document.querySelectorAll(".pdf-page-card").length === 2);
    await page.evaluate(() => {
      window.__r6FirstPdfCard = document.querySelector(".pdf-page-card");
      window.__r6Switcher = document.querySelector('.wl-topbar select[data-ui-component="language-switcher"]');
    });

    const switcher = page.locator('.wl-topbar select[data-ui-component="language-switcher"]');
    await switcher.focus();
    await switcher.selectOption("en");

    await page.waitForURL(/\/en\/tools\/pdf-editor\/?$/);
    await page.waitForFunction(
      (expectedTitle) =>
        document.documentElement.lang === "en" &&
        document.querySelector("#tool-guide-title")?.textContent === expectedTitle,
      enGuides["pdfEditor.standard"].title,
    );

    const afterEn = await page.evaluate(() => ({
      cardCount: document.querySelectorAll(".pdf-page-card").length,
      sameFirstCard: document.querySelector(".pdf-page-card") === window.__r6FirstPdfCard,
      hasFileName: Boolean(document.querySelector('.pdf-page-source[title="r6-preserve-sample.pdf"]')),
      switcherFocused: document.activeElement === window.__r6Switcher,
      rawKeys: window.__r6RawKeys,
      bodyText: document.body.innerText,
    }));
    assert.equal(afterEn.cardCount, 2, "first switch (ko->en) must preserve uploaded 2 PDF pages");
    assert.equal(afterEn.sameFirstCard, true, "first switch (ko->en) must keep mounted PDF card DOM");
    assert.equal(afterEn.hasFileName, true, "first switch (ko->en) must preserve uploaded PDF filename");
    assert.equal(afterEn.switcherFocused, true, "first switch (ko->en) must keep focus on language switcher");
    assert.equal(afterEn.rawKeys.length, 0, `raw keys observed during pdf ko->en: ${afterEn.rawKeys.join(", ")}`);
    assert.doesNotMatch(afterEn.bodyText, RAW_KEY_RE);
    assert.equal(pageErrors.length, 0, `pageerrors during pdf ko->en: ${pageErrors.join("; ")}`);

    // Return switch (en -> ko)
    await switcher.selectOption("ko");
    await page.waitForURL(/\/ko\/tools\/pdf-editor\/?$/);
    await page.waitForFunction(
      (expectedTitle) =>
        document.documentElement.lang === "ko" &&
        document.querySelector("#tool-guide-title")?.textContent === expectedTitle,
      koGuides["pdfEditor.standard"].title,
    );

    const afterKo = await page.evaluate(() => ({
      cardCount: document.querySelectorAll(".pdf-page-card").length,
      sameFirstCard: document.querySelector(".pdf-page-card") === window.__r6FirstPdfCard,
      hasFileName: Boolean(document.querySelector('.pdf-page-source[title="r6-preserve-sample.pdf"]')),
      switcherFocused: document.activeElement === window.__r6Switcher,
      rawKeys: window.__r6RawKeys,
      bodyText: document.body.innerText,
    }));
    assert.equal(afterKo.cardCount, 2, "return switch (en->ko) must preserve uploaded 2 PDF pages");
    assert.equal(afterKo.sameFirstCard, true, "return switch (en->ko) must keep mounted PDF card DOM");
    assert.equal(afterKo.hasFileName, true, "return switch (en->ko) must preserve uploaded PDF filename");
    assert.equal(afterKo.switcherFocused, true, "return switch (en->ko) must keep focus on language switcher");
    assert.equal(afterKo.rawKeys.length, 0, `raw keys observed during pdf en->ko: ${afterKo.rawKeys.join(", ")}`);
    assert.doesNotMatch(afterKo.bodyText, RAW_KEY_RE);
    assert.equal(pageErrors.length, 0, `pageerrors during pdf en->ko: ${pageErrors.join("; ")}`);
  });

  // 3a. Same-document non-switcher unloaded navigation (popstate to unloaded en with 400ms delay)
  await runCase("non-switcher-popstate-unloaded-preserves-state-and-seo", async ({ page, pageErrors, requestStart }) => {
    await page.goto(`${server.url}/ko/tools/text-tools/`, { waitUntil: "domcontentloaded" });
    await page.locator('[data-testid="text-tools-input"]').waitFor();
    assert.equal(
      server.state.requests.slice(requestStart).filter((req) => req.pathname.includes("locale-en-")).length,
      0,
      "initial /ko/ must not preload locale-en",
    );

    await attachRawKeyObserver(page);
    const sampleText = "R6-non-switcher-popstate-preserve-42";
    await page.locator('[data-testid="text-tools-input"]').fill(sampleText);
    await page.evaluate(() => {
      window.__r6Textarea = document.querySelector('[data-testid="text-tools-input"]');
    });

    server.state.asset = "locale-en-";
    server.state.delay = 400;

    // Trigger React Router navigation to unloaded /en/ without using LanguageSwitcher.
    await page.evaluate(() => {
      history.pushState({}, "", "/en/tools/text-tools/");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await page.waitForURL(/\/en\/tools\/text-tools\/?$/);

    // While locale-en is delayed 400ms, the textarea must remain mounted without crashing RouteSeo.
    const duringLoad = await page.evaluate(() => ({
      sameNode: document.querySelector('[data-testid="text-tools-input"]') === window.__r6Textarea,
      value: document.querySelector('[data-testid="text-tools-input"]')?.value,
    }));
    assert.equal(duringLoad.sameNode, true, "non-switcher unloaded navigation must not unmount while loading");
    assert.equal(duringLoad.value, sampleText);

    await page.waitForFunction(
      (expectedTitle) =>
        document.documentElement.lang === "en" &&
        document.querySelector("#tool-guide-title")?.textContent === expectedTitle &&
        document.title.includes("Text Cleanup"),
      enGuides.textTools.title,
    );

    const afterEn = await page.evaluate(() => ({
      sameNode: document.querySelector('[data-testid="text-tools-input"]') === window.__r6Textarea,
      value: document.querySelector('[data-testid="text-tools-input"]')?.value,
      rawKeys: window.__r6RawKeys,
      bodyText: document.body.innerText,
    }));
    assert.equal(afterEn.sameNode, true, "non-switcher navigation must keep the same textarea DOM element");
    assert.equal(afterEn.value, sampleText, "non-switcher navigation must preserve textarea value");
    assert.equal(afterEn.rawKeys.length, 0, `raw keys during non-switcher nav: ${afterEn.rawKeys.join(", ")}`);
    assert.doesNotMatch(afterEn.bodyText, RAW_KEY_RE);
    assert.equal(pageErrors.length, 0, `pageerrors during non-switcher nav: ${pageErrors.join("; ")}`);
  });

  // 3b. Cross-document reload + real browser Back to unloaded locale settles cleanly
  await runCase("reload-then-browser-back-unloaded-locale", async ({ page, pageErrors }) => {
    await page.goto(`${server.url}/en/tools/text-tools/`, { waitUntil: "domcontentloaded" });
    await page.locator('[data-testid="text-tools-input"]').waitFor();
    await page.locator('.wl-topbar select[data-ui-component="language-switcher"]').selectOption("ko");
    await page.waitForURL(/\/ko\/tools\/text-tools\/?$/);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator('[data-testid="text-tools-input"]').waitFor();

    await page.goBack({ waitUntil: "domcontentloaded" });
    await page.waitForURL(/\/en\/tools\/text-tools\/?$/);
    await page.waitForFunction(
      (expectedTitle) =>
        document.documentElement.lang === "en" &&
        document.querySelector("#tool-guide-title")?.textContent === expectedTitle,
      enGuides.textTools.title,
    );
    const bodyText = await page.locator("body").innerText();
    assert.doesNotMatch(bodyText, RAW_KEY_RE);
    assert.equal(pageErrors.length, 0, `pageerrors during reload+back: ${pageErrors.join("; ")}`);
  });

  // 3c. Race test: 1.5s delayed locale-en during rapid non-switcher en/ko/en/ko settles on ko with state intact
  await runCase("non-switcher-slow-race-settles-on-ko", async ({ page, pageErrors }) => {
    await page.goto(`${server.url}/ko/tools/text-tools/`, { waitUntil: "domcontentloaded" });
    await page.locator('[data-testid="text-tools-input"]').waitFor();
    await attachRawKeyObserver(page);

    const sampleText = "R6-race-state-preserved";
    await page.locator('[data-testid="text-tools-input"]').fill(sampleText);
    await page.evaluate(() => {
      window.__r6Textarea = document.querySelector('[data-testid="text-tools-input"]');
    });

    server.state.asset = "locale-en-";
    server.state.delay = 1500;

    // Rapid Back/Forward equivalent across unloaded en -> ko -> en -> ko while locale-en is 1.5s slow
    await page.evaluate(() => {
      history.pushState({}, "", "/en/tools/text-tools/");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await page.waitForTimeout(150);
    await page.evaluate(() => history.back());
    await page.waitForTimeout(150);
    await page.evaluate(() => history.forward());
    await page.waitForTimeout(150);
    await page.evaluate(() => history.back());
    await page.waitForTimeout(2000);

    const settled = await page.evaluate(() => ({
      pathname: location.pathname,
      lang: document.documentElement.lang,
      guideTitle: document.querySelector("#tool-guide-title")?.textContent,
      sameNode: document.querySelector('[data-testid="text-tools-input"]') === window.__r6Textarea,
      value: document.querySelector('[data-testid="text-tools-input"]')?.value,
      rawKeys: window.__r6RawKeys,
    }));
    assert.match(settled.pathname, /^\/ko\/tools\/text-tools\/?$/);
    assert.equal(settled.lang, "ko", "late locale-en response must not overwrite ko");
    assert.equal(settled.guideTitle, koGuides.textTools.title, "Korean guide must remain displayed");
    assert.equal(settled.sameNode, true, "race test must never unmount textarea");
    assert.equal(settled.value, sampleText, "race test must preserve textarea value");
    assert.equal(settled.rawKeys.length, 0, `raw keys during race: ${settled.rawKeys.join(", ")}`);
    assert.equal(pageErrors.length, 0, `pageerrors during race: ${pageErrors.join("; ")}`);
  });

  // 4. Chunk failure recovery (4 cases, no infinite reload)
  await runCase("recovery-permanent-404-ko", async ({ page }) => {
    let mainNavs = 0;
    page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) mainNavs += 1; });
    server.state.asset = "locale-ko-";
    server.state.fault = "404";
    await page.goto(`${server.url}/ko/tools/text-tools/`, { waitUntil: "domcontentloaded" });
    await page.locator("#startup-help:not([hidden])").waitFor();
    const helpText = await page.locator("#startup-help").innerText();
    assert.match(helpText, /불러오지|새로고침|홈/);
    const navsAtHelp = mainNavs;
    await page.waitForTimeout(2000);
    assert.equal(mainNavs, navsAtHelp, "permanent 404 ko must not loop reloads");
    assert.equal(navsAtHelp, 2, "permanent 404 ko should reload exactly once");
  });

  await runCase("recovery-permanent-abort-en", async ({ page }) => {
    let mainNavs = 0;
    page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) mainNavs += 1; });
    server.state.asset = "locale-en-";
    server.state.fault = "disconnect";
    await page.goto(`${server.url}/en/tools/text-tools/`, { waitUntil: "domcontentloaded" });
    await page.locator("#startup-help:not([hidden])").waitFor();
    const helpText = await page.locator("#startup-help").innerText();
    assert.match(helpText, /could not|Refresh|Home/i);
    const navsAtHelp = mainNavs;
    await page.waitForTimeout(2000);
    assert.equal(mainNavs, navsAtHelp, "permanent abort en must not loop reloads");
    assert.equal(navsAtHelp, 2, "permanent abort en should reload exactly once");
  });

  await runCase("recovery-transient-abort-ko", async ({ page, pageErrors }) => {
    let mainNavs = 0;
    page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) mainNavs += 1; });
    server.state.asset = "locale-ko-";
    server.state.fault = "disconnect";
    server.state.remaining = 1;
    await page.goto(`${server.url}/ko/tools/text-tools/`, { waitUntil: "domcontentloaded" });
    await page.locator('[data-testid="text-tools-input"]').waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.lang), "ko");
    assert.equal(mainNavs, 2, "transient abort ko should auto-reload once and recover");
    assert.equal(pageErrors.length, 0);
  });

  await runCase("recovery-spa-switch-404-en", async ({ page, requestStart }) => {
    let mainNavs = 0;
    page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) mainNavs += 1; });
    await page.goto(`${server.url}/ko/tools/text-tools/`, { waitUntil: "domcontentloaded" });
    await page.locator('[data-testid="text-tools-input"]').waitFor();

    server.state.asset = "locale-en-";
    server.state.fault = "404";
    await page.locator('.wl-topbar select[data-ui-component="language-switcher"]').selectOption("en");
    await page.locator("#startup-help:not([hidden])").waitFor();
    const helpText = await page.locator("#startup-help").innerText();
    assert.match(helpText, /could not|Refresh|Home/i);
    const navsAtHelp = mainNavs;
    await page.waitForTimeout(2000);
    assert.equal(mainNavs, navsAtHelp, "SPA switch 404 en must not loop reloads");
    const enDocReloads = server.state.requests
      .slice(requestStart)
      .filter((req) => req.pathname === "/en/tools/text-tools/" && req.status === 200).length;
    assert.equal(enDocReloads, 1, "SPA switch 404 en should reload the target locale document exactly once");
  });

  console.log("ALL R6 LOCALE SWITCH STATE & RECOVERY CASES PASSED (9/9)");
} finally {
  await browser.close();
  await server.close();
}
