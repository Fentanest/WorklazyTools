import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { chromium } from "playwright";
import { startRecoveryServer } from "./recovery-server.mjs";

let server;
let browser;

before(async () => {
  server = await startRecoveryServer({ root: "dist", port: 0 });
  browser = await chromium.launch({
    executablePath: "/usr/bin/google-chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
});

after(async () => {
  await browser?.close();
  await server?.close();
});

async function openPage(options = {}) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    serviceWorkers: "block",
    ...options,
  });
  await context.addInitScript(() => {
    window.__WORKLAZY_MOCK_PROVIDERS__ = true;
  });
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== server.url && !/^(data:|blob:)/.test(url.protocol)) return route.abort();
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(45_000);
  return { context, page };
}

async function ready(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

test("skip link reveals on first Tab and moves focus into main", async () => {
  const { context, page } = await openPage();
  try {
    await page.goto(`${server.url}/ko/tools/`, { waitUntil: "domcontentloaded" });
    await page.locator(".wl-skip-link").waitFor();
    await page.locator(".ui-page-header").waitFor();
    await ready(page);
    await page.keyboard.press("Tab");
    const skip = await page.evaluate(() => {
      const active = document.activeElement;
      const link = document.querySelector(".wl-skip-link");
      const style = link ? getComputedStyle(link) : null;
      const rect = link?.getBoundingClientRect();
      return {
        activeClass: active?.className || "",
        opacity: style?.opacity || "",
        visibility: style?.visibility || "",
        top: rect?.top ?? -999,
        height: rect?.height ?? 0,
      };
    });
    assert.match(String(skip.activeClass), /wl-skip-link/);
    assert.equal(skip.opacity, "1");
    assert.notEqual(skip.visibility, "hidden");
    assert.ok(skip.height > 0 && skip.top >= 0, "skip link is visible in the viewport");
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "main-content");
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest("main"))), true);
    assert.equal(await page.evaluate(() => document.activeElement?.id !== "main-content"), true);
  } finally {
    await context.close();
  }
});

test("collapsed sidebar persists and has no hidden Tab stops", async () => {
  const { context, page } = await openPage();
  try {
    await page.goto(`${server.url}/ko/tools/`, { waitUntil: "domcontentloaded" });
    await page.locator(".wl-topbar button[aria-expanded]").waitFor();
    await ready(page);
    await page.locator(".wl-topbar button[aria-expanded]").click();
    assert.equal(await page.locator(".wl-topbar button[aria-expanded]").getAttribute("aria-expanded"), "false");
    assert.equal(await page.locator("aside.sidebar").evaluate((element) => element.hasAttribute("inert")), true);
    assert.equal(await page.evaluate(() => localStorage.getItem("worklazy:sidebar-collapsed")), "1");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator(".wl-topbar button[aria-expanded]").waitFor();
    assert.equal(await page.locator(".wl-topbar button[aria-expanded]").getAttribute("aria-expanded"), "false");
    assert.equal(await page.locator("aside.sidebar").evaluate((element) => element.hasAttribute("inert")), true);
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    let sidebarFocus = 0;
    for (let index = 0; index < 90; index += 1) {
      await page.keyboard.press("Tab");
      if (await page.evaluate(() => Boolean(document.activeElement?.closest("aside.sidebar")))) sidebarFocus += 1;
    }
    assert.equal(sidebarFocus, 0);
    await page.keyboard.press("Shift+Tab");
  } finally {
    await context.close();
  }
});

test("FileDropZone and tool search expose visible focus-within rings", async () => {
  const { context, page } = await openPage();
  try {
    await page.goto(`${server.url}/ko/tools/excel-merger/`, { waitUntil: "domcontentloaded" });
    const zone = page.locator('[data-ui-component="file-drop-zone"]').first();
    await zone.waitFor();
    const input = zone.locator('input[type="file"]');
    await zone.locator("[data-ui-part='drop-target'] button").first().focus();
    await page.keyboard.press("Shift+Tab");
    assert.equal(await input.evaluate((element) => element === document.activeElement), true);
    const dropOutline = await zone.locator("[data-ui-part='drop-target']").evaluate((element) => Number.parseFloat(getComputedStyle(element).outlineWidth));
    assert.ok(dropOutline >= 2, `expected drop target outline >= 2px, got ${dropOutline}`);
    const introHighlights = await page.locator(".ui-tool-intro-highlights span").evaluateAll((elements) => elements.map((element) => ({
      backgroundColor: getComputedStyle(element).backgroundColor,
      cursor: getComputedStyle(element).cursor,
    })));
    assert.ok(introHighlights.length > 0, "tool intro highlights are rendered");
    assert.ok(introHighlights.every((style) => style.backgroundColor === "rgba(0, 0, 0, 0)" && style.cursor === "default"), `tool intro highlights must be transparent inline summaries: ${JSON.stringify(introHighlights)}`);

    await page.goto(`${server.url}/ko/tools/`, { waitUntil: "domcontentloaded" });
    const toolsSearch = page.locator(".tool-search");
    await toolsSearch.waitFor();
    await toolsSearch.locator("input").focus();
    const searchOutline = await toolsSearch.evaluate((element) => Number.parseFloat(getComputedStyle(element).outlineWidth));
    assert.ok(searchOutline >= 2, `expected tool-search outline >= 2px, got ${searchOutline}`);
  } finally {
    await context.close();
  }
});

test("Ctrl+K palette navigates, protects the current tool, guards unsaved work, and submits free search", async () => {
  const { context, page } = await openPage();
  try {
    await page.goto(`${server.url}/ko/`, { waitUntil: "domcontentloaded" });
    await page.locator(".wl-search input").waitFor();
    await ready(page);
    await page.keyboard.press("Control+k");
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector(".wl-search input")), true);
    await page.locator(".topbar-search-popup").waitFor();
    await page.keyboard.type("PDF");
    await page.locator(".topbar-search-popup [role='option']").first().waitFor();
    assert.ok(await page.locator(".topbar-search-popup [role='option']").count() > 0);
    assert.equal(await page.locator(".topbar-search-popup [role='option'][data-active]").count(), 0);
    await page.keyboard.press("ArrowDown");
    assert.equal(await page.locator(".topbar-search-popup [role='option'][aria-selected='true']").count(), 1);
    await page.keyboard.press("Enter");
    await page.waitForURL((url) => url.pathname.startsWith("/ko/tools/") && url.pathname.replace(/\/$/, "") !== "/ko/tools");
    await page.locator(".ui-page-header").waitFor();
    await ready(page);
    const currentPath = new URL(page.url()).pathname;
    assert.equal(await page.locator(".topbar-search-popup").count(), 0);

    await page.keyboard.press("Control+k");
    await page.locator(".topbar-search-popup").waitFor();
    const currentOption = page.locator(".topbar-search-popup [role='option']").filter({ has: page.locator(".topbar-search-current-badge") });
    await currentOption.waitFor();
    assert.match(await currentOption.innerText(), /현재 도구/);
    await currentOption.click();
    assert.equal(new URL(page.url()).pathname, currentPath);
    assert.equal(await page.locator(".topbar-search-popup").count(), 0);

    await page.keyboard.press("Control+k");
    await page.locator(".topbar-search-popup").waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await page.locator(".topbar-search-popup").count(), 0);
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector(".wl-search input")), false);

    await page.goto(`${server.url}/ko/tools/text-tools/?tab=merge`, { waitUntil: "domcontentloaded" });
    const mergeEditor = page.locator("[data-testid='text-merger-editor'] textarea").first();
    await mergeEditor.waitFor();
    await mergeEditor.fill("미저장 작업 보호 시험");
    await page.keyboard.press("Control+k");
    await page.locator(".topbar-search-popup").waitFor();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.locator("[data-testid='unsaved-work-dialog']").waitFor({ state: "visible" });
    await page.locator("[data-testid='unsaved-stay']").click();

    await page.goto(`${server.url}/ko/`, { waitUntil: "domcontentloaded" });
    await page.locator(".wl-search input").waitFor();
    await page.locator(".wl-search input").fill("엑셀");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => location.pathname.replace(/\/$/, "") === "/ko/tools");
    await page.waitForFunction(() => document.querySelector("[data-testid='tools-search-input']")?.value === "엑셀");
    assert.equal(new URL(page.url()).search, "");
  } finally {
    await context.close();
  }
});

test("theme and accent controls switch with one click each", async () => {
  const { context, page } = await openPage();
  try {
    await page.goto(`${server.url}/ko/`, { waitUntil: "domcontentloaded" });
    await page.locator(".wl-theme-button").waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "light-coral");
    await page.locator(".wl-theme-button").click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === "dark-coral");
    await page.locator(".wl-theme-button").click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === "light-coral");
    await page.locator(".wl-accent-button").click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === "light-mint");
    await page.locator(".wl-theme-button").click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === "dark-mint");
  } finally {
    await context.close();
  }
});

test("sidebar favorite pin appears when seeded and navigates on click", async () => {
  const { context, page } = await openPage();
  try {
    await context.addInitScript(() => {
      localStorage.setItem("worklazy:favorite-tools", JSON.stringify(["excel-merger"]));
    });
    await page.goto(`${server.url}/ko/tools/`, { waitUntil: "domcontentloaded" });
    const favorites = page.locator("[data-testid='sidebar-favorites']");
    await favorites.waitFor();
    const link = favorites.locator("a[href$='/ko/tools/excel-merger']").first();
    await link.waitFor();
    await link.click();
    await page.waitForURL((url) => url.pathname.replace(/\/$/, "") === "/ko/tools/excel-merger");
  } finally {
    await context.close();
  }
});

test("mobile 390x844 uses one action theme button, keeps the home dropzone above tabs, and filters the sheet", async () => {
  const { context, page } = await openPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  try {
    await page.goto(`${server.url}/ko/`, { waitUntil: "domcontentloaded" });
    await page.locator("[data-testid='home-dropzone']").waitFor();
    await page.locator(".bottom-tabs").waitFor();
    await ready(page);
    const headerHeight = await page.locator(".mobile-header").evaluate((element) => element.getBoundingClientRect().height);
    assert.equal(headerHeight, 54);
    assert.equal(await page.locator(".wl-theme-button").count(), 1);
    assert.equal(await page.locator(".wl-theme-button").isVisible(), true);
    await page.locator(".wl-theme-button").click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === "dark-coral");
    await page.locator(".wl-theme-button").click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === "light-coral");

    assert.equal(await page.locator(".wl-topbar .wl-theme-button").count(), 0);
    assert.equal(await page.locator(".wl-topbar .wl-accent-button").count(), 0);
    assert.equal(await page.locator(".wl-topbar .wl-github-button").count(), 0);
    assert.equal(await page.locator(".wl-topbar button[aria-expanded]").count(), 0);
    const searchLayout = await page.locator(".wl-topbar .wl-search").evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { width: rect.width, height: rect.height, innerWidth };
    });
    assert.ok(searchLayout.width >= searchLayout.innerWidth - 40, `expected full-width mobile search, got ${searchLayout.width}`);
    assert.ok(searchLayout.height <= 40, `expected slim mobile search, got ${searchLayout.height}`);

    const homeLayout = await page.evaluate(() => {
      const button = document.querySelector("[data-testid='home-dropzone'] button");
      const tabs = document.querySelector(".bottom-tabs");
      return {
        buttonBottom: button?.getBoundingClientRect().bottom ?? Infinity,
        tabsTop: tabs?.getBoundingClientRect().top ?? -Infinity,
      };
    });
    assert.ok(homeLayout.buttonBottom <= homeLayout.tabsTop, `home choose button ${homeLayout.buttonBottom} overlaps bottom tabs ${homeLayout.tabsTop}`);

    await page.locator("#mobile-navigation-trigger").click();
    const sheet = page.locator("[data-slot='sheet-content']");
    await sheet.waitFor({ state: "visible" });
    await page.waitForFunction(() => document.querySelector("[data-slot='sheet-panel']")?.getAnimations().every((animation) => animation.playState === "finished"));
    assert.equal(await sheet.locator(".sheet-category-heading").count(), 7);
    const initialLinks = await sheet.locator("a.sheet-tool-item[href*='/tools/']").count();
    assert.ok(initialLinks >= 20);
    const searchInput = sheet.locator(".sheet-search input");
    await searchInput.fill("엑셀");
    await page.waitForFunction((initial) => {
      const content = document.querySelector("[data-slot='sheet-content']");
      const count = content?.querySelectorAll("a.sheet-tool-item[href*='/tools/']").length ?? 0;
      return count > 0 && count < initial;
    }, initialLinks);
    await searchInput.fill("zzz-no-match");
    await sheet.locator(".sheet-empty").waitFor();
    assert.match(await sheet.locator(".sheet-empty").innerText(), /일치하는 도구가 없습니다/);
    assert.equal(await sheet.locator("a.sheet-tool-item[href*='/tools/']").count(), 0);
  } finally {
    await context.close();
  }
});
