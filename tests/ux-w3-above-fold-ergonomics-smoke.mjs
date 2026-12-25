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
  const { context, page } = await openPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(`${server.url}/ko/`, { waitUntil: "domcontentloaded" });
    await page.locator(".wl-hero").waitFor();
    await ready(page);
    assert.equal(await page.locator('[data-testid="home-personalization"]').count(), 0);
    const firstCards = await page.evaluate(() => {
      const heading = [...document.querySelectorAll(".home-section-head h2")].find((element) => element.textContent?.trim() === "바로 사용할 도구");
      const section = heading?.closest(".home-section");
      const cards = [...(section?.querySelectorAll(".ui-tool-card") ?? [])].map((card) => {
        const rect = card.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom };
      });
      return { cards, viewport: innerHeight, shifts: window.__w3LayoutShifts.reduce((sum, value) => sum + value, 0) };
    });
    assert.ok(firstCards.cards.length > 0, "featured tools must render on an empty home");
    assert.ok(firstCards.cards[0].top < firstCards.viewport, `first tool card row must enter the first screen: ${JSON.stringify(firstCards)}`);
    assert.equal(firstCards.shifts, 0, "initial home paint must not shift");

    await page.goto(`${server.url}/ko/tools/text-tools/`, { waitUntil: "domcontentloaded" });
    await page.locator('[data-testid="text-tools-input"]').waitFor();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("worklazy:recent-tools") || "[]").includes("text-tools"));
    await page.goto(`${server.url}/ko/`, { waitUntil: "domcontentloaded" });
    await page.locator('[data-testid="home-personalization"]').waitFor();
    assert.equal(await page.locator('[data-testid="home-personalization"] [data-personalization="recent"] a').count(), 1);
  } finally {
    await context.close();
  }
});

test("mobile home choose button stays above bottom tabs", async () => {
  const { context, page } = await openPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await page.goto(`${server.url}/ko/`, { waitUntil: "domcontentloaded" });
    await page.locator('[data-testid="home-dropzone"]').waitFor();
    await page.locator(".bottom-tabs").waitFor();
    await ready(page);
    const layout = await page.evaluate(() => {
      const button = document.querySelector('[data-testid="home-dropzone"] button');
      const tabs = document.querySelector(".bottom-tabs");
      return {
        buttonBottom: button?.getBoundingClientRect().bottom ?? Infinity,
        tabsTop: tabs?.getBoundingClientRect().top ?? -Infinity,
      };
    });
    assert.ok(layout.buttonBottom <= layout.tabsTop, `home choose button is covered by bottom tabs: ${JSON.stringify(layout)}`);
  } finally {
    await context.close();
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
          return { height: rect.height, text: button.textContent?.trim() ?? "" };
        });
        return {
          container: { left: container.left, right: container.right },
          buttons,
          viewButtons,
          sameBar: Math.abs(search.top - controls.top) < 24 && search.right <= controls.left + 2,
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      assert.equal(layout.buttons.length, 8);
      assert.equal(layout.viewButtons.length, 2);
      assert.ok(layout.viewButtons.every((button) => button.height <= 48), `view switch buttons wrapped at ${viewport.width}: ${JSON.stringify(layout)}`);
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
