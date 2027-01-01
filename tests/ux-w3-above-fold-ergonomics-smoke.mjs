import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { chromium } from "playwright";
import { PNG } from "pngjs";
import { startRecoveryServer } from "./recovery-server.mjs";

let server;
let browser;
let railImage;

before(async () => {
  server = await startRecoveryServer({ root: process.env.UX_W3_DIST || "dist", port: 0 });
  browser = await chromium.launch({
    executablePath: "/usr/bin/google-chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const png = new PNG({ width: 960, height: 640 });
  png.data.fill(210);
  railImage = PNG.sync.write(png);
});

after(async () => {
  await browser?.close();
  await server?.close();
});

async function openPage(options = {}) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    serviceWorkers: "block",
    ...options,
  });
  await context.addInitScript(() => {
    window.__WORKLAZY_MOCK_PROVIDERS__ = true;
    window.__w3LayoutShifts = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (!entry.hadRecentInput) window.__w3LayoutShifts.push(entry.value);
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== server.url && !/^(data:|blob:)/.test(url.protocol)) return route.abort();
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  return { context, page };
}

async function ready(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

const inputRect = (page, selector) => page.locator(selector).evaluate((element) => {
  const rect = element.getBoundingClientRect();
  return { top: rect.top, bottom: rect.bottom, height: rect.height, width: rect.width, viewport: innerHeight };
});

test("empty-home hides personalization synchronously and reappears after a tool visit", async () => {
  const expectedSlugs = ["office-editor", "hwp-editor", "pdf-editor", "document-compare", "excel-merger", "excel-lookup", "excel-compare", "table-extractor", "image-studio", "photo-editor", "foliotrace"];
  for (const language of ["ko", "en"]) {
    const { context, page } = await openPage({ viewport: { width: 1440, height: 900 } });
    try {
      await page.goto(`${server.url}/${language}/`, { waitUntil: "domcontentloaded" });
      await page.locator(".wl-hero").waitFor();
      await ready(page);
      assert.equal(await page.locator('[data-testid="home-personalization"]').count(), 0);
      const home = await page.evaluate(() => {
        const section = document.querySelector('[data-testid="home-featured-tools"]');
        const slugs = [...(section?.querySelectorAll('[data-ui-component="tool-card"]') ?? [])].map((card) => card.getAttribute("href")?.split("/").at(-1));
        const cards = [...(section?.querySelectorAll(".ui-tool-card") ?? [])].map((card) => {
          const rect = card.getBoundingClientRect();
          return { top: rect.top, bottom: rect.bottom };
        });
        const hero = document.querySelector(".home-page .wl-hero")?.getBoundingClientRect();
        return {
          slugs,
          cards,
          heroHeight: hero?.height ?? Infinity,
          viewport: innerHeight,
          shifts: window.__w3LayoutShifts.reduce((sum, value) => sum + value, 0),
        };
      });
      assert.deepEqual(home.slugs, expectedSlugs);
      assert.ok(home.heroHeight <= 235, `desktop hero must stay within 235px (${language}): ${JSON.stringify(home)}`);
      assert.ok(home.cards[0].top < 380, `first tool card row must enter the first screen (${language}): ${JSON.stringify(home)}`);
      assert.ok(home.cards[7].bottom <= 900, `second tool card row must fit the first screen (${language}): ${JSON.stringify(home)}`);
      assert.equal(home.shifts, 0, "initial home paint must not shift");

      await page.goto(`${server.url}/${language}/tools/text-tools/`, { waitUntil: "domcontentloaded" });
      await page.locator('[data-testid="text-tools-input"]').waitFor();
      await page.waitForFunction(() => JSON.parse(localStorage.getItem("worklazy:recent-tools") || "[]").includes("text-tools"));
      await page.goto(`${server.url}/${language}/`, { waitUntil: "domcontentloaded" });
      await page.locator('[data-testid="home-personalization"]').waitFor();
      assert.equal(await page.locator('[data-testid="home-personalization"] [data-personalization="recent"] a').count(), 1);
    } finally {
      await context.close();
    }
  }
});

test("mobile home choose button stays above bottom tabs", async () => {
  for (const language of ["ko", "en"]) {
    const { context, page } = await openPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    try {
      await page.goto(`${server.url}/${language}/`, { waitUntil: "domcontentloaded" });
      await page.locator('[data-testid="home-dropzone"]').waitFor();
      await page.locator(".bottom-tabs").waitFor();
      await ready(page);
      const layout = await page.evaluate(() => {
        const button = document.querySelector('[data-testid="home-dropzone"] button');
        const tabs = document.querySelector(".bottom-tabs");
        const card = document.querySelector('[data-testid="home-featured-tools"] [data-ui-component="tool-card"]');
        return {
          buttonBottom: button?.getBoundingClientRect().bottom ?? Infinity,
          tabsTop: tabs?.getBoundingClientRect().top ?? -Infinity,
          firstCardTop: card?.getBoundingClientRect().top ?? Infinity,
        };
      });
      assert.ok(layout.buttonBottom <= layout.tabsTop, `home choose button is covered by bottom tabs (${language}): ${JSON.stringify(layout)}`);
      assert.ok(layout.firstCardTop <= layout.tabsTop - 70, `first featured tool card must sit above bottom tabs (${language}): ${JSON.stringify(layout)}`);

      await page.locator('[data-testid="home-dropzone"] input[type="file"]').setInputFiles([
        { name: "sample.png", mimeType: "image/png", buffer: railImage },
        { name: "sample.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: Buffer.from("sample docx") },
      ]);
      await page.locator(".home-drop-actions button").first().waitFor();
      await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {}))));
      const actionHeights = await page.locator(".home-drop-actions button").evaluateAll((elements) => elements.map((element) => {
        const rect = element.getBoundingClientRect();
        return { label: element.textContent?.trim() ?? "", height: Math.round(rect.height * 100) / 100 };
      }));
      assert.ok(actionHeights.length >= 2, `home dropzone actions missing on mobile (${language}): ${JSON.stringify(actionHeights)}`);
      for (const item of actionHeights) {
        assert.ok(item.height >= 44, `mobile dropzone action shorter than 44px (${language}): ${JSON.stringify(item)}`);
      }
    } finally {
      await context.close();
    }
  }
});

test("tools catalog wraps all desktop categories and keeps mobile horizontal scrolling", async () => {
  for (const viewport of [{ width: 1280, height: 800 }, { width: 1440, height: 900 }]) {
    const { context, page } = await openPage({ viewport });
    try {
      await page.goto(`${server.url}/ko/tools/`, { waitUntil: "domcontentloaded" });
      await page.locator(".tool-category-filter").waitFor();
      await ready(page);
      const layout = await page.evaluate(() => {
        const filter = document.querySelector(".tool-category-filter");
        const container = filter.getBoundingClientRect();
        const buttons = [...filter.querySelectorAll("button")].map((button) => {
          const rect = button.getBoundingClientRect();
          return { right: rect.right, label: button.querySelector("span")?.textContent ?? "" };
        });
        const search = document.querySelector(".tool-search").getBoundingClientRect();
        const controls = document.querySelector(".tool-catalog-controls").getBoundingClientRect();
        const viewButtons = [...document.querySelectorAll(".tool-view-switch button")].map((button) => {
          const rect = button.getBoundingClientRect();
          return { left: rect.left, height: rect.height, text: button.textContent?.trim() ?? "" };
        });
        const doSelect = document.querySelector('[data-testid="tools-do-filter"]')?.getBoundingClientRect();
        return {
          container: { left: container.left, right: container.right },
          buttons,
          viewButtons,
          doSelectRight: doSelect?.right ?? 0,
          sameBar: Math.abs(search.top - controls.top) < 24 && search.right <= controls.left + 2,
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      assert.equal(layout.buttons.length, 8);
      assert.equal(layout.viewButtons.length, 2);
      assert.ok(layout.viewButtons.every((button) => button.height <= 48), `view switch buttons wrapped at ${viewport.width}: ${JSON.stringify(layout)}`);
      assert.ok(layout.doSelectRight <= layout.viewButtons[0].left + 0.5, `tools do-filter overlaps view switch at ${viewport.width}: ${JSON.stringify(layout)}`);
      assert.ok(layout.buttons.every((button) => button.right <= layout.container.right + 1), `category clipped at ${viewport.width}: ${JSON.stringify(layout)}`);
      assert.ok(layout.buttons.some((button) => button.label.includes("투자·공시")));
      assert.ok(layout.sameBar, `desktop search and catalog controls must share one row: ${JSON.stringify(layout)}`);
      assert.ok(layout.overflow <= 1, `tools page overflows horizontally by ${layout.overflow}px`);
    } finally {
      await context.close();
    }
  }
  const { context, page } = await openPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(`${server.url}/ko/tools/`, { waitUntil: "domcontentloaded" });
    await page.locator(".tool-category-filter").waitFor();
    await ready(page);
    const layout = await page.evaluate(() => {
      const filter = document.querySelector(".tool-category-filter");
      return {
        scrollable: filter.scrollWidth > filter.clientWidth,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    assert.equal(layout.scrollable, true, "mobile category strip must remain horizontally scrollable");
    assert.ok(layout.overflow <= 1, `mobile tools page overflows horizontally by ${layout.overflow}px`);
  } finally {
    await context.close();
  }
});

test("text, converter, and formatter editors sit in the first screen with Ctrl+Enter shortcuts", async () => {
  for (const viewport of [{ width: 1280, height: 800 }, { width: 1440, height: 900 }]) {
    const { context, page } = await openPage({ viewport });
    try {
      await page.goto(`${server.url}/ko/tools/text-tools/`, { waitUntil: "domcontentloaded" });
      await page.locator('[data-testid="text-tools-input"]').waitFor();
      await ready(page);
      const textTools = await inputRect(page, '[data-testid="text-tools-input"]');
      assert.ok(textTools.top < 450 && textTools.top >= 0 && textTools.top < textTools.viewport, `text-tools input must be above the fold at ${viewport.width}: ${JSON.stringify(textTools)}`);
      const guideLinkCount = await page.locator('a[href="#tool-guide-title"]').count();
      assert.equal(guideLinkCount, 1, "text-tools keeps only the canonical intro guide link");
      const metricsColumns = await page.locator('[data-testid="text-metrics-bar"] .grid').first().evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(" ").length);
      assert.ok(metricsColumns >= 3, `metrics strip should keep its compact grid: ${metricsColumns}`);

      await page.goto(`${server.url}/ko/tools/data-converter/`, { waitUntil: "domcontentloaded" });
      await page.locator('[data-testid="data-converter-input"]').waitFor();
      await ready(page);
      const converter = await inputRect(page, '[data-testid="data-converter-input"]');
      assert.ok(converter.top < 450 && converter.top >= 0 && converter.top < converter.viewport, `data-converter input must be above the fold at ${viewport.width}: ${JSON.stringify(converter)}`);
      const converterInput = page.locator('[data-testid="data-converter-input"]');
      await converterInput.fill("ime,val\nx,1");
      await converterInput.evaluate((element) => element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", ctrlKey: true, bubbles: true, cancelable: true, isComposing: true })));
      await page.waitForTimeout(150);
      assert.equal(await page.locator('[data-testid="data-converter-output"]').inputValue(), "", "IME composing Ctrl+Enter must not convert");
      await converterInput.focus();
      await page.keyboard.press("Control+Enter");
      await page.waitForFunction(() => document.querySelector('[data-testid="data-converter-output"]')?.value.includes('"x"'));
      assert.match(await page.locator('[data-testid="data-converter-output"]').inputValue(), /\bval\b/);

      await page.goto(`${server.url}/ko/tools/text-formatter/`, { waitUntil: "domcontentloaded" });
      await page.locator('[data-testid="formatter-input"]').waitFor();
      await ready(page);
      const formatter = await inputRect(page, '[data-testid="formatter-input"]');
      assert.ok(formatter.top < 450 && formatter.top >= 0 && formatter.top < formatter.viewport, `text-formatter input must be above the fold at ${viewport.width}: ${JSON.stringify(formatter)}`);
      const formatterInput = page.locator('[data-testid="formatter-input"]');
      await formatterInput.fill('{"ime":1}');
      await formatterInput.evaluate((element) => element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", ctrlKey: true, bubbles: true, cancelable: true, isComposing: true })));
      await page.waitForTimeout(150);
      assert.equal(await page.locator('[data-testid="formatter-output"]').inputValue(), "", "IME composing Ctrl+Enter must not format");
      await formatterInput.focus();
      await page.keyboard.press("Control+Enter");
      await page.waitForFunction(() => document.querySelector('[data-testid="formatter-output"]')?.value.includes('\n  "ime"'));
      assert.match(await page.locator('[data-testid="formatter-output"]').inputValue(), /\n  "ime": 1/);
    } finally {
      await context.close();
    }
  }
});

test("excel-merger keeps one guide link and one privacy badge on standard and preserve routes", async () => {
  const { context, page } = await openPage({ viewport: { width: 1440, height: 900 } });
  try {
    for (const route of ["/ko/tools/excel-merger/", "/ko/tools/excel-merger/xls-preserve/"]) {
      await page.goto(`${server.url}${route}`, { waitUntil: "domcontentloaded" });
      await page.locator('[data-testid="excel-merger-page"]').waitFor();
      await ready(page);
      const badges = await page.evaluate(() => ({
        privacy: document.querySelectorAll(".privacy-inline").length,
        customPill: [...document.querySelectorAll("div")].filter((element) => element.textContent?.trim() === "브라우저에서 바로 사용").length,
        guides: [...document.querySelectorAll('a[href="#tool-guide-title"]')].filter((element) => element.getClientRects().length > 0).length,
      }));
      assert.equal(badges.privacy, 1, `${route} must show one privacy badge`);
      assert.equal(badges.customPill, 0, `${route} must not show the custom green pill`);
      assert.ok(badges.guides >= 1, `${route} must keep a visible guide link`);
      const link = page.locator('a[href="#tool-guide-title"]').first();
      await link.click();
      await page.waitForFunction(() => location.hash === "#tool-guide-title");
      await page.waitForTimeout(900);
      const landed = await page.evaluate(() => {
        const heading = document.getElementById("tool-guide-title");
        const rect = heading?.getBoundingClientRect();
        const headers = [...document.querySelectorAll(".wl-topbar,.mobile-header,.app-topbar")].filter((element) => element.getClientRects().length);
        return {
          hash: location.hash,
          top: rect?.top ?? -1,
          bottom: rect?.bottom ?? -1,
          headerBottom: Math.max(0, ...headers.map((element) => element.getBoundingClientRect().bottom)),
          viewport: innerHeight,
        };
      });
      assert.equal(landed.hash, "#tool-guide-title");
      assert.ok(landed.top >= landed.headerBottom, `${route} guide heading hidden under header: ${JSON.stringify(landed)}`);
      assert.ok(landed.bottom <= landed.viewport, `${route} guide heading below viewport: ${JSON.stringify(landed)}`);
    }
  } finally {
    await context.close();
  }
});

test("compare and cleaner action bars unify privacy and use desktop-only sticky bars", async () => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 800 }]) {
    const { context, page } = await openPage({ viewport });
    try {
      for (const [tool, actionId] of [["document-compare", "document-action-bar"], ["excel-cleaner", "excel-cleaner-actions"]]) {
        await page.goto(`${server.url}/ko/tools/${tool}/`, { waitUntil: "domcontentloaded" });
        await page.locator(`[data-testid="${actionId}"]`).waitFor();
        await ready(page);
        const initial = await page.evaluate((id) => {
          const bar = document.querySelector(`[data-testid="${id}"]`);
          const style = getComputedStyle(bar);
          return {
            position: style.position,
            bottom: style.bottom,
            privacy: document.querySelectorAll(".privacy-inline").length,
            customPill: [...document.querySelectorAll("div")].filter((element) => element.textContent?.trim() === "서버 전송 없이 비교").length,
            pageHeight: document.documentElement.scrollHeight,
            viewport: innerHeight,
          };
        }, actionId);
        assert.equal(initial.position, "sticky", `${tool} action bar must be sticky on desktop ${viewport.width}`);
        if (tool === "document-compare") {
          assert.equal(initial.privacy, 1);
          assert.equal(initial.customPill, 0);
        }
        const stickyState = await page.evaluate(async (id) => {
          const bar = document.querySelector(`[data-testid="${id}"]`);
          scrollTo({ top: 300, behavior: "instant" });
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const rect = bar.getBoundingClientRect();
          return { scrollY, top: rect.top, bottom: rect.bottom, viewport: innerHeight, position: getComputedStyle(bar).position };
        }, actionId);
        assert.equal(stickyState.scrollY, 300);
        assert.equal(stickyState.position, "sticky");
        assert.ok(stickyState.top < stickyState.viewport && stickyState.bottom > 0, `${tool} action bar scrolled out of view: ${JSON.stringify(stickyState)}`);
        assert.ok(stickyState.bottom <= stickyState.viewport + 1 && stickyState.bottom >= stickyState.viewport - 32, `${tool} action bar must stay near the viewport bottom: ${JSON.stringify(stickyState)}`);
        if (tool === "document-compare") {
          const buttonWidth = await page.locator('[data-testid="document-action-bar"] [data-ui-component="primary-button"]').evaluate((element) => element.getBoundingClientRect().width);
          assert.ok(Math.abs(buttonWidth - 190) <= 0.5, `document compare primary button width changed: ${buttonWidth}`);
        }
      }
    } finally {
      await context.close();
    }
  }
  const { context, page } = await openPage({ viewport: { width: 390, height: 844 } });
  try {
    for (const [tool, actionId] of [["document-compare", "document-action-bar"], ["excel-cleaner", "excel-cleaner-actions"]]) {
      await page.goto(`${server.url}/ko/tools/${tool}/`, { waitUntil: "domcontentloaded" });
      await page.locator(`[data-testid="${actionId}"]`).waitFor();
      await ready(page);
      const position = await page.locator(`[data-testid="${actionId}"]`).evaluate((element) => getComputedStyle(element).position);
      assert.notEqual(position, "sticky", `${tool} action bar must not be sticky on mobile`);
    }
  } finally {
    await context.close();
  }
});

test("image studio flyout toggles measure 24x24 on desktop", async () => {
  const { context, page } = await openPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(`${server.url}/ko/tools/image-studio/`, { waitUntil: "domcontentloaded" });
    await page.locator(".asp-image-editor .lower-canvas").waitFor();
    await page.locator('[data-testid="library-image-editor"] input[type="file"]').first().setInputFiles({
      name: "rail-fixture.png",
      mimeType: "image/png",
      buffer: railImage,
    });
    await page.waitForFunction(() => !document.querySelector('[data-testid="image-editor-add-to-batch"]')?.disabled);
    await ready(page);
    const toggles = await page.locator(".asp-tool-rail .asp-rail__flyout-toggle").evaluateAll((elements) => elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    }));
    assert.equal(toggles.length, 3);
    assert.ok(toggles.every(({ width, height }) => Math.abs(width - 24) <= 0.5 && Math.abs(height - 24) <= 0.5), `flyout toggles must be 24x24: ${JSON.stringify(toggles)}`);
  } finally {
    await context.close();
  }
});

test("HWP ready badge wraps on mobile and keeps compact height on desktop", async () => {
  for (const [language, expected] of [["ko", "HWP 편집기를 사용할 수 있습니다."], ["en", "The HWP editor is ready."]]) {
    const { context, page } = await openPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    try {
      await page.goto(`${server.url}/${language}/tools/hwp-editor/`, { waitUntil: "domcontentloaded" });
      await page.locator('[data-testid="hwp-editor-shell"] iframe').waitFor();
      await page.waitForFunction(() => document.querySelector(".ui-operation-progress.ui-status-success")?.getAttribute("data-quiet-success") === "true");
      await ready(page);
      const metrics = await page.evaluate((copy) => {
        const card = document.querySelector(".ui-operation-progress.ui-status-success");
        const message = card.querySelector(".ui-operation-current-message");
        const toggle = card.querySelector(".ui-operation-log-toggle");
        const previous = card.previousElementSibling;
        const messageStyle = getComputedStyle(message);
        const lineHeight = Number.parseFloat(messageStyle.lineHeight) || 20;
        const messageRect = message.getBoundingClientRect();
        return {
          text: message.textContent?.trim() ?? "",
          cardHeight: card.getBoundingClientRect().height,
          toggleHeight: toggle.getBoundingClientRect().height,
          gap: previous ? card.getBoundingClientRect().top - previous.getBoundingClientRect().bottom : Infinity,
          whiteSpace: messageStyle.whiteSpace,
          textOverflow: messageStyle.textOverflow,
          scrollWidth: message.scrollWidth,
          clientWidth: message.clientWidth,
          messageHeight: messageRect.height,
          lineHeight,
          hasCopy: message.textContent?.includes(copy) ?? false,
        };
      }, expected);
      assert.equal(metrics.hasCopy, true, `HWP badge copy missing: ${JSON.stringify(metrics)}`);
      assert.equal(metrics.whiteSpace, "normal", `mobile HWP badge must wrap: ${JSON.stringify(metrics)}`);
      assert.notEqual(metrics.textOverflow, "ellipsis");
      assert.ok(metrics.scrollWidth <= metrics.clientWidth + 1, `mobile HWP badge text is clipped: ${JSON.stringify(metrics)}`);
      assert.ok(metrics.messageHeight <= metrics.lineHeight * 2 + 2, `mobile HWP badge exceeds two lines: ${JSON.stringify(metrics)}`);
      assert.ok(metrics.toggleHeight >= 44, `mobile log toggle must be at least 44px: ${JSON.stringify(metrics)}`);
      assert.ok(metrics.gap >= 10, `mobile HWP badge must clear the card above: ${JSON.stringify(metrics)}`);
    } finally {
      await context.close();
    }
  }
  const { context, page } = await openPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(`${server.url}/ko/tools/hwp-editor/`, { waitUntil: "domcontentloaded" });
    await page.locator('[data-testid="hwp-editor-shell"] iframe').waitFor();
    await page.waitForFunction(() => document.querySelector(".ui-operation-progress.ui-status-success")?.getAttribute("data-quiet-success") === "true");
    await ready(page);
    const height = await page.locator(".ui-operation-progress.ui-status-success").evaluate((card) => card.getBoundingClientRect().height);
    assert.ok(height <= 56, `desktop quiet success card height ${height}px must stay <= 56px`);
  } finally {
    await context.close();
  }
});

test("topbar search blurs the input after navigating by candidate or submit", async () => {
  const { context, page } = await openPage({ viewport: { width: 1280, height: 900 } });
  try {
    await page.goto(`${server.url}/ko/`, { waitUntil: "domcontentloaded" });
    const searchInput = page.locator(".wl-search input");
    await searchInput.waitFor();
    await ready(page);
    await page.keyboard.press("Control+k");
    await page.locator(".topbar-search-popup").waitFor();
    await page.keyboard.type("PDF");
    await page.locator(".topbar-search-popup [role='option']").first().waitFor();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.waitForURL((url) => url.pathname.startsWith("/ko/tools/") && url.pathname.replace(/\/$/, "") !== "/ko/tools");
    assert.equal(await page.evaluate(() => Boolean(document.activeElement?.matches(".wl-search input"))), false, "candidate navigation must blur the search input");

    await page.goto(`${server.url}/ko/`, { waitUntil: "domcontentloaded" });
    await page.locator(".wl-search input").waitFor();
    await ready(page);
    await page.locator(".wl-search input").fill("엑셀");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => location.pathname.replace(/\/$/, "") === "/ko/tools");
    assert.equal(await page.evaluate(() => Boolean(document.activeElement?.matches(".wl-search input"))), false, "search submit navigation must blur the search input");
  } finally {
    await context.close();
  }
});

test("narrow desktop 834px and 960px keep headings below topbar and converter format selects readable", async () => {
  for (const width of [834, 960]) {
    for (const language of ["ko", "en"]) {
      const { context, page } = await openPage({ viewport: { width, height: 900 } });
      try {
        for (const tool of ["data-converter", "text-formatter"]) {
          await page.goto(`${server.url}/${language}/tools/${tool}/`, { waitUntil: "domcontentloaded" });
          await page.locator("h1").waitFor();
          await ready(page);
          const clearance = await page.evaluate(() => {
            const topbar = document.querySelector(".wl-topbar")?.getBoundingClientRect();
            const heading = document.querySelector("h1")?.getBoundingClientRect();
            return {
              topbarBottom: topbar?.bottom ?? 0,
              headingTop: heading?.top ?? -1,
              overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            };
          });
          assert.ok(
            clearance.headingTop >= clearance.topbarBottom,
            `${language}/${tool} heading covered by topbar at ${width}px: ${JSON.stringify(clearance)}`,
          );
          assert.ok(clearance.overflow <= 1, `${language}/${tool} overflows horizontally at ${width}px: ${clearance.overflow}px`);
        }
      } finally {
        await context.close();
      }
    }
  }

  for (const width of [834, 900]) {
    for (const language of ["ko", "en"]) {
      const { context, page } = await openPage({ viewport: { width, height: 900 } });
      try {
        await page.goto(`${server.url}/${language}/tools/data-converter/`, { waitUntil: "domcontentloaded" });
        await page.locator('[data-testid="converter-route"]').waitFor();
        await ready(page);
        const selects = await page.locator('[data-testid="converter-route"] select').evaluateAll((elements) => {
          const canvas = document.createElement("canvas");
          const ctx = canvas.getContext("2d");
          return elements.map((element) => {
            const style = getComputedStyle(element);
            const rect = element.getBoundingClientRect();
            const text = element.selectedOptions[0]?.textContent?.trim() ?? "";
            ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
            const textWidth = ctx.measureText(text).width;
            const innerWidth = rect.width - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
            return { text, width: rect.width, innerWidth, textWidth };
          });
        });
        assert.equal(selects.length, 2);
        for (const item of selects) {
          assert.ok(
            item.innerWidth >= Math.max(48, item.textWidth + 8),
            `${language} converter format select crushed at ${width}px: ${JSON.stringify(item)}`,
          );
        }
      } finally {
        await context.close();
      }
    }
  }
});

test("home hero clears the fixed topbar at 821-1020px and mixed file dropzone actions stay inside the dropzone", async () => {
  for (const width of [821, 834, 960, 1020]) {
    for (const language of ["ko", "en"]) {
      const { context, page } = await openPage({ viewport: { width, height: 900 } });
      try {
        await page.goto(`${server.url}/${language}/`, { waitUntil: "domcontentloaded" });
        await page.locator(".wl-hero").waitFor();
        await page.locator(".wl-hero-badge").waitFor();
        await ready(page);
        await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {}))));
        const clearance = await page.evaluate(() => {
          const topbar = document.querySelector(".wl-topbar")?.getBoundingClientRect();
          const hero = document.querySelector(".wl-hero")?.getBoundingClientRect();
          const badge = document.querySelector(".wl-hero-badge")?.getBoundingClientRect();
          return {
            scrollY: window.scrollY,
            topbarBottom: topbar?.bottom ?? Infinity,
            heroTop: hero?.top ?? -1,
            badgeTop: badge?.top ?? -1,
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          };
        });
        assert.equal(clearance.scrollY, 0, `${language} home did not start at the top at ${width}px`);
        assert.ok(clearance.heroTop >= clearance.topbarBottom, `${language} home hero covered by topbar at ${width}px: ${JSON.stringify(clearance)}`);
        assert.ok(clearance.badgeTop >= clearance.topbarBottom + 8, `${language} home hero badge too close to topbar at ${width}px: ${JSON.stringify(clearance)}`);
        assert.ok(clearance.overflow <= 1, `${language} home overflows horizontally at ${width}px: ${clearance.overflow}px`);
      } finally {
        await context.close();
      }
    }
  }

  for (const width of [821, 834, 960, 1020]) {
    const { context, page } = await openPage({ viewport: { width, height: 900 } });
    try {
      await page.goto(`${server.url}/en/`, { waitUntil: "domcontentloaded" });
      await page.locator('[data-testid="home-dropzone"]').waitFor();
      await ready(page);
      await page.locator('[data-testid="home-dropzone"] input[type="file"]').setInputFiles([
        { name: "sample.png", mimeType: "image/png", buffer: railImage },
        { name: "sample.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: Buffer.from("sample docx") },
      ]);
      await page.locator(".home-drop-actions button").first().waitFor();
      await ready(page);
      const layout = await page.evaluate(() => {
        const dropzone = document.querySelector('[data-testid="home-dropzone"]').getBoundingClientRect();
        const buttons = [...document.querySelectorAll(".home-drop-actions button")].map((button) => {
          const rect = button.getBoundingClientRect();
          return { receiver: button.getAttribute("data-receiver") ?? "", label: button.textContent?.trim() ?? "", right: rect.right };
        });
        return {
          dropzoneRight: dropzone.right,
          buttons,
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      assert.ok(layout.buttons.length >= 1, `en dropzone actions missing at ${width}px: ${JSON.stringify(layout)}`);
      const receivers = layout.buttons.map((button) => button.receiver);
      assert.ok(receivers.includes("photo-editor"), `en dropzone photo-editor action missing at ${width}px: ${JSON.stringify(layout)}`);
      assert.ok(receivers.includes("document-to-pdf"), `en dropzone document-to-pdf action missing at ${width}px: ${JSON.stringify(layout)}`);
      for (const button of layout.buttons) {
        assert.ok(button.right <= layout.dropzoneRight + 0.5, `en dropzone action overflows dropzone at ${width}px: ${JSON.stringify({ ...button, dropzoneRight: layout.dropzoneRight })}`);
      }
      assert.equal(layout.overflow, 0, `en dropzone page overflows horizontally at ${width}px: ${layout.overflow}px`);
    } finally {
      await context.close();
    }
  }
});

test("english 1280x800 editors stay above the fold, selects do not clip, and text-tools copy does not shift layout", async () => {
  const { context, page } = await openPage({ viewport: { width: 1280, height: 800 } });
  try {
    const measureSelect = (locator) => locator.evaluate((element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      const text = element.selectedOptions[0]?.textContent?.trim() ?? "";
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const textWidth = ctx.measureText(text).width;
      const innerWidth = rect.width - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
      return { text, width: rect.width, innerWidth, textWidth };
    });

    await page.goto(`${server.url}/en/tools/data-converter/`, { waitUntil: "domcontentloaded" });
    await page.locator('[data-testid="data-converter-input"]').waitFor();
    await ready(page);
    const converter = await inputRect(page, '[data-testid="data-converter-input"]');
    assert.ok(converter.top < 450 && converter.top >= 0, `en data-converter input must be above 450px at 1280x800: ${JSON.stringify(converter)}`);
    const encodingSelect = await measureSelect(page.locator('[data-tool-page="data-converter"] select').nth(2));
    assert.ok(encodingSelect.innerWidth >= encodingSelect.textWidth + 16, `en data-converter encoding select clips: ${JSON.stringify(encodingSelect)}`);

    await page.goto(`${server.url}/en/tools/text-formatter/`, { waitUntil: "domcontentloaded" });
    await page.locator('[data-testid="formatter-input"]').waitFor();
    await ready(page);
    const formatter = await inputRect(page, '[data-testid="formatter-input"]');
    assert.ok(formatter.top < 450 && formatter.top >= 0, `en text-formatter input must be above 450px at 1280x800: ${JSON.stringify(formatter)}`);
    const indentSelect = await measureSelect(page.locator('[data-testid="formatter-settings"] select').first());
    assert.ok(indentSelect.innerWidth >= indentSelect.textWidth + 16, `en formatter indent select clips: ${JSON.stringify(indentSelect)}`);

    await page.locator('[data-testid="formatter-settings"] button', { hasText: "SQL" }).click();
    const dialectSelectLocator = page.locator('[data-testid="formatter-settings"] select').first();
    await dialectSelectLocator.selectOption("transactsql");
    await ready(page);
    const dialectSelect = await measureSelect(dialectSelectLocator);
    assert.ok(dialectSelect.innerWidth >= dialectSelect.textWidth + 16, `en formatter SQL dialect select clips: ${JSON.stringify(dialectSelect)}`);

    await page.goto(`${server.url}/ko/tools/text-formatter/`, { waitUntil: "domcontentloaded" });
    await page.locator('[data-testid="formatter-settings"]').waitFor();
    await page.locator('[data-testid="formatter-settings"] button', { hasText: "SQL" }).click();
    const koDialectSelectLocator = page.locator('[data-testid="formatter-settings"] select').first();
    await koDialectSelectLocator.selectOption("transactsql");
    await ready(page);
    const koDialectSelect = await measureSelect(koDialectSelectLocator);
    assert.ok(koDialectSelect.innerWidth >= koDialectSelect.textWidth + 16, `ko formatter SQL dialect select clips: ${JSON.stringify(koDialectSelect)}`);

    await context.grantPermissions(["clipboard-write"], { origin: server.url });
    await page.goto(`${server.url}/ko/tools/text-tools/`, { waitUntil: "domcontentloaded" });
    await page.locator('[data-testid="text-tools-input"]').waitFor();
    await ready(page);
    await page.locator('[data-testid="text-tools-input"]').fill("  hello world  ");
    await page.locator('[data-testid="text-tools-input"]').focus();
    await page.keyboard.press("Control+Enter");
    await page.waitForFunction(() => document.querySelector('[data-testid="text-tools-output"]')?.value === "hello world");
    await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {}))));
    const measureTops = () => page.evaluate(() => ({
      input: document.querySelector('[data-testid="text-tools-input"]').getBoundingClientRect().top + window.scrollY,
      metrics: document.querySelector('[data-testid="text-metrics-bar"]').getBoundingClientRect().top + window.scrollY,
    }));
    const topsBeforeFirstCopy = await measureTops();
    await page.locator('[data-testid="text-tools-editors"] button').filter({ hasText: "복사" }).click();
    await page.waitForFunction(() => (document.querySelector('[data-tool-page="text-tools"] [role="status"]')?.textContent?.trim().length ?? 0) > 0);
    await page.locator('[data-testid="post-action-retention-bar"]').waitFor();
    const topsAfterFirstCopy = await measureTops();
    assert.ok(Math.abs(topsAfterFirstCopy.input - topsBeforeFirstCopy.input) <= 1, `first text-tools copy shifted input by ${topsAfterFirstCopy.input - topsBeforeFirstCopy.input}px`);
    assert.ok(Math.abs(topsAfterFirstCopy.metrics - topsBeforeFirstCopy.metrics) <= 1, `first text-tools copy shifted metrics bar by ${topsAfterFirstCopy.metrics - topsBeforeFirstCopy.metrics}px`);

    const topsBeforeSecondCopy = await measureTops();
    await page.locator('[data-testid="text-tools-editors"] button').filter({ hasText: "복사" }).click();
    await ready(page);
    const topsAfterSecondCopy = await measureTops();
    assert.ok(Math.abs(topsAfterSecondCopy.input - topsBeforeSecondCopy.input) <= 1, `second text-tools copy shifted input by ${topsAfterSecondCopy.input - topsBeforeSecondCopy.input}px`);
    assert.ok(Math.abs(topsAfterSecondCopy.metrics - topsBeforeSecondCopy.metrics) <= 1, `second text-tools copy shifted metrics bar by ${topsAfterSecondCopy.metrics - topsBeforeSecondCopy.metrics}px`);

    await page.goto(`${server.url}/ko/tools/data-converter/`, { waitUntil: "domcontentloaded" });
    await page.locator('[data-testid="data-converter-input"]').waitFor();
    await ready(page);
    await page.locator('[data-testid="data-converter-input"]').fill("name,val\nx,1");
    await page.locator('[data-testid="data-converter-input"]').focus();
    await page.keyboard.press("Control+Enter");
    await page.waitForFunction(() => document.querySelector('[data-testid="data-converter-output"]')?.value.includes("\"val\""));
    await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {}))));
    assert.equal(await page.locator('[data-testid="post-action-retention-bar"]').count(), 0, "data-converter retention bar must stay hidden before the first copy");
    const measureConverterTops = () => page.evaluate(() => ({
      input: document.querySelector('[data-testid="data-converter-input"]').getBoundingClientRect().top + window.scrollY,
      primary: document.querySelector('[data-tool-page="data-converter"] [data-ui-component="primary-button"]').getBoundingClientRect().top + window.scrollY,
    }));
    const converterBeforeCopy = await measureConverterTops();
    await page.locator('[data-testid="data-converter-editors"] button').filter({ hasText: "복사" }).click();
    await page.locator('[data-testid="post-action-retention-bar"]').waitFor();
    await ready(page);
    const converterAfterCopy = await measureConverterTops();
    assert.ok(Math.abs(converterAfterCopy.primary - converterBeforeCopy.primary) <= 1, `first data-converter copy shifted convert button by ${converterAfterCopy.primary - converterBeforeCopy.primary}px`);
    assert.ok(Math.abs(converterAfterCopy.input - converterBeforeCopy.input) <= 1, `first data-converter copy shifted input by ${converterAfterCopy.input - converterBeforeCopy.input}px`);

    await page.goto(`${server.url}/ko/tools/text-formatter/`, { waitUntil: "domcontentloaded" });
    await page.locator('[data-testid="formatter-input"]').waitFor();
    await ready(page);
    await page.locator('[data-testid="formatter-input"]').fill('{"ime":1}');
    await page.locator('[data-testid="formatter-input"]').focus();
    await page.keyboard.press("Control+Enter");
    await page.waitForFunction(() => document.querySelector('[data-testid="formatter-output"]')?.value.includes('\n  "ime"'));
    await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {}))));
    assert.equal(await page.locator('[data-testid="post-action-retention-bar"]').count(), 0, "text-formatter retention bar must stay hidden before the first copy");
    const measureFormatterTops = () => page.evaluate(() => ({
      input: document.querySelector('[data-testid="formatter-input"]').getBoundingClientRect().top + window.scrollY,
      actions: document.querySelector('[data-testid="formatter-actions"]').getBoundingClientRect().top + window.scrollY,
    }));
    const formatterBeforeCopy = await measureFormatterTops();
    await page.locator('[data-testid="formatter-editors"] button').filter({ hasText: "복사" }).click();
    await page.locator('[data-testid="post-action-retention-bar"]').waitFor();
    await ready(page);
    const formatterAfterCopy = await measureFormatterTops();
    assert.ok(Math.abs(formatterAfterCopy.actions - formatterBeforeCopy.actions) <= 1, `first text-formatter copy shifted actions by ${formatterAfterCopy.actions - formatterBeforeCopy.actions}px`);
    assert.ok(Math.abs(formatterAfterCopy.input - formatterBeforeCopy.input) <= 1, `first text-formatter copy shifted input by ${formatterAfterCopy.input - formatterBeforeCopy.input}px`);
  } finally {
    await context.close();
  }
});

test("desktop sticky action bars never cover keyboard Tab focus on excel-cleaner and document-compare", async () => {
  const { context, page } = await openPage({ viewport: { width: 1440, height: 900 } });
  try {
    for (const [tool, actionId] of [["excel-cleaner", "excel-cleaner-actions"], ["document-compare", "document-action-bar"]]) {
      await page.goto(`${server.url}/ko/tools/${tool}/`, { waitUntil: "domcontentloaded" });
      await page.locator(`[data-testid="${actionId}"]`).waitFor();
      await ready(page);
      await page.evaluate(() => {
        document.documentElement.style.scrollBehavior = "auto";
        window.scrollTo(0, 0);
      });
      await page.locator("main h1").evaluate((el) => {
        el.setAttribute("tabindex", "-1");
        el.focus();
      });

      const covered = [];
      const seen = new Set();
      for (let step = 0; step < 80; step += 1) {
        await page.keyboard.press("Tab");
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const info = await page.evaluate((id) => {
          const active = document.activeElement;
          const main = document.querySelector("main");
          const bar = document.querySelector(`[data-testid="${id}"]`);
          if (!active || !main || !bar || !main.contains(active) || bar.contains(active)) {
            return { inScope: false, inFooter: Boolean(active?.closest("footer")) };
          }
          const a = active.getBoundingClientRect();
          const b = bar.getBoundingClientRect();
          const barStyle = getComputedStyle(bar);
          const overlapX = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
          const overlapY = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
          return {
            inScope: true,
            inFooter: false,
            key: `${active.tagName}:${active.getAttribute("data-testid") || ""}:${(active.textContent || "").trim().slice(0, 30)}:${Math.round(a.top)}`,
            tag: active.tagName,
            text: (active.textContent || active.getAttribute("aria-label") || "").trim().slice(0, 40),
            barPosition: barStyle.position,
            overlapX,
            overlapY,
            activeRect: { top: Math.round(a.top), bottom: Math.round(a.bottom) },
            barRect: { top: Math.round(b.top), bottom: Math.round(b.bottom) },
          };
        }, actionId);
        if (info.inFooter) break;
        if (!info.inScope) continue;
        if (seen.has(info.key)) continue;
        seen.add(info.key);
        if (info.overlapX > 0 && info.overlapY > 0) covered.push(info);
      }
      assert.equal(covered.length, 0, `${tool} sticky action bar covered focused elements during Tab traversal: ${JSON.stringify(covered)}`);
    }
  } finally {
    await context.close();
  }
});
