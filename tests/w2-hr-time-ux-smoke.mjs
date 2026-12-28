import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test, { after, before } from "node:test";
import { chromium } from "playwright";

import { startOwnedPreview, stopOwnedPreview } from "./helpers/owned-preview.mjs";

const root = path.resolve(".");
const port = Number(process.env.W2_UX_TEST_PORT || 5198);
const base = process.env.TEST_BASE_URL || `http://127.0.0.1:${port}`;
const captureDir = process.env.W2_UX_CAPTURE_DIR ? path.resolve(process.env.W2_UX_CAPTURE_DIR) : "";

let server;
let browser;

before(async () => {
  if (captureDir) await fs.mkdir(captureDir, { recursive: true });
  if (!process.env.TEST_BASE_URL) server = await startOwnedPreview({ repositoryRoot: root, port });
  browser = await chromium.launch({
    executablePath: process.env.CHROME_EXECUTABLE || "/usr/bin/google-chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
});

after(async () => {
  try { await browser?.close(); } finally { if (server) await stopOwnedPreview(server); }
});

async function newIsolatedPage(options = {}) {
  const { width = 1280, height = 900, theme = "light-coral", locale = "ko-KR" } = options;
  const context = await browser.newContext({
    viewport: { width, height },
    locale,
    reducedMotion: "reduce",
    serviceWorkers: "block",
    acceptDownloads: true,
  });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(base).origin });
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    return ["data:", "blob:"].includes(url.protocol) || url.origin === new URL(base).origin
      ? route.continue()
      : route.abort();
  });
  await context.addInitScript((chosenTheme) => {
    window.__WORKLAZY_MOCK_PROVIDERS__ = true;
    if (location.protocol === "http:" || location.protocol === "https:") {
      try { localStorage.setItem("worklazy-theme", chosenTheme); } catch {}
      document.addEventListener("DOMContentLoaded", () => {
        if (document.documentElement) document.documentElement.dataset.theme = chosenTheme;
      }, { once: true });
    }
  }, theme);
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  return { context, page, errors };
}

async function maybeShot(page, name) {
  if (!captureDir) return;
  await page.evaluate(async () => {
    if (document.fonts?.ready) await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await page.screenshot({ path: path.join(captureDir, `${name}.png`), fullPage: true });
}

test("payroll-calculator: 2026 weekly minimum wage, net presets/tax/table, severance auto-days/tax & keyboard UX", async () => {
  const { context, page, errors } = await newIsolatedPage({ width: 1280, height: 900, theme: "light-coral" });
  try {
    await page.goto(`${base}/ko/tools/payroll-calculator`, { waitUntil: "networkidle" });
    await page.getByTestId("payroll-mode").waitFor();

    // Weekly tab: below 2026 minimum wage -> warning + 1-click apply (no double currency unit)
    const minNotice = await page.getByTestId("payroll-minimum-wage-notice").innerText();
    assert.doesNotMatch(minNotice, /₩[\d,]+원|₩[\d,]+\s*KRW/);
    await page.getByTestId("payroll-weekly-wage").fill("9500");
    await page.getByTestId("payroll-minimum-wage-warning").waitFor();
    assert.doesNotMatch(await page.getByTestId("payroll-minimum-wage-warning").innerText(), /₩[\d,]+원/);
    await page.getByTestId("payroll-apply-minimum-wage").click();
    assert.equal(await page.getByTestId("payroll-weekly-wage").inputValue(), "10,320");
    assert.equal(await page.getByTestId("payroll-minimum-wage-warning").count(), 0);
    assert.match(await page.getByTestId("payroll-weekly-breakdown").innerText(), /412,800/);

    // Overtime & workplace size 5+ vs <5
    await page.getByTestId("payroll-overtime-hours").fill("2");
    assert.match(await page.getByTestId("payroll-weekly-breakdown").innerText(), /30,960/);
    await page.getByTestId("payroll-workplace-size").getByRole("button").nth(1).click();
    assert.match(await page.getByTestId("payroll-weekly-breakdown").innerText(), /20,640/);

    // Copy summary + aria-live
    await page.getByTestId("payroll-copy-weekly").click();
    await page.waitForFunction(() => Boolean(document.querySelector("[data-testid='payroll-copy-weekly-status']")?.textContent?.trim()));
    await maybeShot(page, "payroll-ko-light-1280-weekly");

    // Keyboard tab switch to net mode
    const firstModeBtn = page.getByTestId("payroll-mode").getByRole("button").nth(0);
    await firstModeBtn.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await page.getByTestId("payroll-breakdown").waitFor();

    // Default monthly 3,000,000 -> 2,647,620
    assert.match(await page.getByTestId("payroll-result").locator("strong").innerText(), /2,647,620/);

    // Annual preset 5,000만 + meal non-taxable 20만 + SME reduction + comparison table apply
    await page.getByTestId("payroll-annual-presets").getByRole("button").nth(2).click();
    assert.equal(await page.getByTestId("payroll-salary").inputValue(), "50,000,000");
    await page.getByTestId("payroll-nontaxable-meal").click();
    assert.equal(await page.getByTestId("payroll-non-taxable").inputValue(), "200,000");
    await page.getByTestId("payroll-sme-reduction").check();
    await page.getByTestId("payroll-sme-reduction-info").waitFor();
    await page.getByTestId("payroll-salary-table").locator("summary").click();
    await page.getByTestId("payroll-salary-apply-70000000").click();
    assert.equal(await page.getByTestId("payroll-salary").inputValue(), "70,000,000");
    await maybeShot(page, "payroll-ko-light-1280-net");

    // Switch to severance tab
    await page.getByTestId("payroll-mode").getByRole("button").nth(2).click();
    await page.getByTestId("payroll-severance-detail").waitFor();
    await page.getByTestId("payroll-hire-date").fill("2020-01-01");
    await page.getByTestId("payroll-retirement-date").fill("2026-05-01");
    assert.equal(await page.getByTestId("payroll-period-days").inputValue(), "89");
    await page.getByTestId("payroll-retirement-date").fill("2026-06-01");
    assert.equal(await page.getByTestId("payroll-period-days").inputValue(), "92");

    // Manual override + reset button
    await page.getByTestId("payroll-period-days").fill("90");
    await page.getByTestId("payroll-period-reset").click();
    assert.equal(await page.getByTestId("payroll-period-days").inputValue(), "92");

    // Ordinary daily wage floor check + side-by-side gross/tax/net summary
    await page.getByTestId("payroll-daily-ordinary-wage").fill("200000");
    await page.getByTestId("payroll-ordinary-wage-notice").waitFor();
    await page.getByTestId("payroll-severance-summary").waitFor();
    assert.equal(await page.getByTestId("payroll-severance-summary").locator("> div").count(), 3);
    await maybeShot(page, "payroll-ko-light-1280-severance");

    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("work-calculator: leave balance, promotion deadlines, presets, golden holidays .ics download & payroll handoff", async () => {
  const { context, page, errors } = await newIsolatedPage({ width: 1280, height: 900, theme: "light-coral" });
  try {
    await page.goto(`${base}/ko/tools/work-calculator`, { waitUntil: "networkidle" });
    await page.getByTestId("work-offset-presets").waitFor();

    // Business presets + calendar presets
    await page.locator("#work-anchor").fill("2026-01-01");
    await page.getByTestId("work-preset-business-10").click();
    assert.equal(await page.locator("#work-offset-count").inputValue(), "10");
    await page.getByTestId("work-preset-probation3Months").click();
    assert.match(await page.getByTestId("work-preset-result").innerText(), /2026-03-31/);
    await page.getByTestId("work-preset-parentalLeaveTwins120").click();
    assert.match(await page.getByTestId("work-preset-result").innerText(), /2026-04-30/);

    await page.getByTestId("work-golden-year").fill("2026");
    const firstGolden = page.locator("[data-testid^='work-golden-2026-']").first();
    await firstGolden.waitFor();
    await firstGolden.getByRole("button").nth(0).click();
    assert.equal(await page.getByTestId("work-export-ics").isDisabled(), false);

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId("work-export-ics").click(),
    ]);
    assert.match(download.suggestedFilename(), /\.ics$/);
    const downloadedPath = await download.path();
    const icsText = await fs.readFile(downloadedPath, "utf8");
    assert.match(icsText, /^BEGIN:VCALENDAR\r\n/);
    assert.match(icsText, /DTSTART;VALUE=DATE:2026\d{4}\r\n/);
    assert.match(icsText, /END:VCALENDAR\r\n$/);
    await maybeShot(page, "work-ko-light-1280-business");

    // Leave mode: used leave +0.25 / +0.5 / +1, promotion deadlines, link to payroll
    await page.getByTestId("work-mode").getByRole("button").nth(1).click();
    await page.getByTestId("work-leave-balance").waitFor();
    await page.locator("#work-hire").fill("2020-01-01");
    await page.locator("#work-asOf").fill("2026-06-15");
    // Excess leave check (no double unit) then reset
    await page.getByTestId("work-used-leave").fill("30");
    const excessText = await page.getByTestId("work-excess-leave").innerText();
    assert.doesNotMatch(excessText, /일일|days\s+days/);
    await page.getByTestId("work-used-reset").click();
    await page.getByTestId("work-used-add-quarter").click();
    await page.getByTestId("work-used-add-half").click();
    await page.getByTestId("work-used-add-full").click();
    assert.equal(await page.getByTestId("work-used-leave").inputValue(), "1.75");
    await page.getByTestId("work-leave-promotion").waitFor();
    const generalPromoText = await page.getByTestId("work-leave-promotion").innerText();
    assert.match(generalPromoText, /2026-07-01\s*~\s*2026-07-10/);
    assert.match(generalPromoText, /2026-10-31/);
    await maybeShot(page, "work-ko-light-1280-leave");

    // First-year promotion特례
    await page.locator("#work-hire").fill("2026-01-01");
    await page.locator("#work-asOf").fill("2026-06-15");
    await page.getByTestId("work-promotion-firstYearNineFirst").waitFor();
    const firstYearPromoText = await page.getByTestId("work-leave-promotion").innerText();
    assert.match(firstYearPromoText, /2026-10-01\s*~\s*2026-10-10/);
    assert.match(firstYearPromoText, /2026-11-30/);
    assert.match(firstYearPromoText, /2026-12-01\s*~\s*2026-12-05/);
    assert.match(firstYearPromoText, /2026-12-21/);

    // Navigate to payroll via link and confirm severance + annualLeavePay populated
    const expectedPayText = await page.getByTestId("work-unused-leave-pay").innerText();
    const expectedDigits = expectedPayText.replace(/[^\d]/g, "");
    await page.getByTestId("work-send-to-payroll").click();
    await page.waitForURL(/\/ko\/tools\/payroll-calculator$/);
    assert.equal(new URL(page.url()).search, "");
    const handoffStatus = page.locator('[data-testid="payroll-handoff-status"][role="status"]');
    await handoffStatus.waitFor();
    const filledLeavePay = (await page.getByTestId("payroll-annual-leave-pay").inputValue()).replace(/[^\d]/g, "");
    assert.equal(filledLeavePay, expectedDigits);

    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("timezone-calculator: 100+ city & IANA search, Esc/Arrow keyboard UX, same-instant 24h timeline, compromise slots & URL bookmark", async () => {
  const { context, page, errors } = await newIsolatedPage({ width: 1280, height: 900, theme: "light-coral" });
  try {
    await page.goto(`${base}/ko/tools/timezone-calculator`, { waitUntil: "networkidle" });
    await page.getByTestId("timezone-timeline").waitFor();
    assert.equal(await page.getByTestId("timezone-map-pin").count(), 44);

    // Search Silicon Valley via keyboard ArrowDown + Enter -> adds pin (45)
    const searchInput = page.getByTestId("timezone-city-search").locator("input");
    await searchInput.fill("실리콘밸리");
    await page.getByTestId("timezone-search-results").waitFor();
    await searchInput.press("ArrowDown");
    await searchInput.press("Enter");
    assert.equal(await page.getByTestId("timezone-map-pin").count(), 45);
    assert.equal(await page.getByTestId("timezone-world-clocks").locator("article").count(), 5);

    // Search IANA Kathmandu -> Esc closes & clears
    await searchInput.fill("Kathmandu");
    await page.getByTestId("timezone-search-results").waitFor();
    await searchInput.press("Escape");
    assert.equal(await page.getByTestId("timezone-search-results").count(), 0);
    assert.equal(await searchInput.inputValue(), "");

    // Add UTC -> stays 45 pins (no coords) and 6 clocks
    await searchInput.fill("UTC");
    await page.getByTestId("timezone-search-results").waitFor();
    await searchInput.press("ArrowDown");
    await searchInput.press("Enter");
    assert.equal(await page.getByTestId("timezone-map-pin").count(), 45);
    assert.equal(await page.getByTestId("timezone-world-clocks").locator("article").count(), 6);

    // Timeline slider keyboard navigation
    const slider = page.locator("#timezone-timeline-slider");
    await slider.focus();
    await slider.press("Home");
    assert.equal(await page.locator("input[type='time']").inputValue(), "00:00");
    await slider.press("ArrowRight");
    assert.equal(await page.locator("input[type='time']").inputValue(), "00:30");
    await slider.press("Shift+ArrowRight");
    assert.equal(await page.locator("input[type='time']").inputValue(), "02:30");
    await slider.press("End");
    assert.equal(await page.locator("input[type='time']").inputValue(), "23:30");

    // Verify same-instant alignment on column 14 (Seoul 14 vs New York 00 vs London 05 on 2026-01-15)
    await page.locator("input[type='date']").fill("2026-01-15");
    const timeline = page.getByTestId("timezone-timeline");
    const seoul14 = await timeline.locator("div.mb-1\\.5").nth(0).locator("button").nth(14).innerText();
    const ny14 = await timeline.locator("div.mb-1\\.5").nth(1).locator("button").nth(14).innerText();
    const london14 = await timeline.locator("div.mb-1\\.5").nth(2).locator("button").nth(14).innerText();
    assert.deepEqual([seoul14.trim(), ny14.trim(), london14.trim()], ["14", "00", "05"]);

    // Compromise recommendation apply + copy buttons
    await page.getByRole("button", { name: "이 시간으로 적용" }).first().click();
    await page.getByTestId("timezone-copy-summary").click();
    await page.getByTestId("timezone-copy-link").click();
    await maybeShot(page, "timezone-ko-light-1280");

    // Bookmark restore
    await page.goto(`${base}/ko/tools/timezone-calculator?cities=seoul,san-francisco,london,utc&base=seoul&date=2026-06-15&time=20:00`, { waitUntil: "networkidle" });
    assert.equal(await page.getByTestId("timezone-world-clocks").locator("article").count(), 4);
    assert.equal(await page.locator("input[type='date']").inputValue(), "2026-06-15");
    assert.equal(await page.locator("input[type='time']").inputValue(), "20:00");

    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("mobile 320px/390px and desktop 1920px dark/light + EN localization have zero overflow and zero Korean leaks", async () => {
  const matrix = [
    { lang: "ko", theme: "dark-coral", width: 390, height: 844 },
    { lang: "en", theme: "dark-coral", width: 320, height: 800 },
    { lang: "en", theme: "light-coral", width: 1920, height: 1080 },
  ];
  for (const { lang, theme, width, height } of matrix) {
    const { context, page, errors } = await newIsolatedPage({ width, height, theme, locale: lang === "en" ? "en-US" : "ko-KR" });
    try {
      for (const tool of ["payroll-calculator", "work-calculator", "timezone-calculator"]) {
        await page.goto(`${base}/${lang}/tools/${tool}`, { waitUntil: "networkidle" });
        await page.locator(`[data-tool-page='${tool}']`).waitFor();
        const metrics = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          korean: document.body.innerText.match(/[가-힣]+/g) || [],
        }));
        assert.ok(metrics.scrollWidth <= metrics.innerWidth, `${tool} ${lang} ${theme} ${width}px overflow: ${JSON.stringify(metrics)}`);
        if (lang === "en") assert.deepEqual(metrics.korean, [], `${tool} EN leaked Korean: ${metrics.korean.join(",")}`);

        if (tool === "payroll-calculator" && width === 390) {
          await page.getByTestId("payroll-mode").getByRole("button").nth(1).click();
          await maybeShot(page, `${tool}-${lang}-${theme}-${width}-net`);
          await page.getByTestId("payroll-mode").getByRole("button").nth(2).click();
          await maybeShot(page, `${tool}-${lang}-${theme}-${width}-severance`);
        } else if (tool === "work-calculator" && width === 390) {
          await page.getByTestId("work-mode").getByRole("button").nth(1).click();
          await maybeShot(page, `${tool}-${lang}-${theme}-${width}-leave`);
        } else if (width === 390 || (lang === "en" && width === 1920)) {
          await maybeShot(page, `${tool}-${lang}-${theme}-${width}`);
        }
      }
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
});
