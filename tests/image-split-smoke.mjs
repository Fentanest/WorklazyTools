import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import JSZip from "jszip";
import { PNG } from "pngjs";
import { startRecoveryServer } from "./recovery-server.mjs";
import { createTempOutputDir } from "./helpers/temp-output.mjs";

const outputDir = createTempOutputDir({ prefix: "worklazy-image-split-smoke-" });
const output = outputDir.path;
let browser;
let server;
let base;

before(async () => {
  if (!process.env.TEST_BASE_URL) server = await startRecoveryServer({ root: "dist" });
  base = process.env.TEST_BASE_URL || server.url;
  browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox", "--disable-dev-shm-usage"] });
});

after(async () => {
  await browser?.close();
  await server?.close();
  if (outputDir.keep) console.log(`Image split screenshots: ${output}`);
  await outputDir.cleanup();
});

async function openPage(width, language = "ko", height = 900) {
  const mobile = width <= 620;
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: mobile ? 2 : 1,
    isMobile: mobile,
    hasTouch: mobile,
    serviceWorkers: "block",
  });
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    return ["data:", "blob:"].includes(url.protocol) || url.origin === new URL(base).origin ? route.continue() : route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on("dialog", (dialog) => void dialog.dismiss());
  await page.goto(`${base}/${language}/tools/image-studio/`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="image-studio-tabs"] button').first().waitFor();
  return { context, page };
}

function buildGridImage() {
  const png = new PNG({ width: 600, height: 1200 });
  png.data.fill(255);
  const fill = (x, y, width, height, color) => {
    for (let py = y; py < y + height; py += 1) {
      for (let px = x; px < x + width; px += 1) {
        const index = (py * png.width + px) * 4;
        png.data[index] = color[0];
        png.data[index + 1] = color[1];
        png.data[index + 2] = color[2];
        png.data[index + 3] = 255;
      }
    }
  };
  fill(40, 40, 200, 200, [220, 38, 38]);
  fill(360, 40, 200, 200, [22, 163, 74]);
  fill(40, 800, 200, 200, [37, 99, 235]);
  fill(360, 800, 200, 200, [202, 138, 4]);
  return PNG.sync.write(png);
}

const gridPng = buildGridImage();
const gridUpload = { name: "split-grid.png", mimeType: "image/png", buffer: gridPng };

for (const width of [1280, 390]) {
  for (const language of ["ko", "en"]) {
    test(`${width}px ${language}: five split tabs stay in one row of five equal cells`, async () => {
      const { context, page } = await openPage(width, language);
      try {
        const tabs = page.locator('[data-testid="image-studio-tabs"] button');
        await tabs.first().waitFor();
        assert.equal(await tabs.count(), 5);
        const metrics = await tabs.evaluateAll((buttons) => buttons.map((button) => {
          const rect = button.getBoundingClientRect();
          const style = getComputedStyle(button);
          return {
            text: button.textContent.trim(),
            top: rect.top,
            left: rect.left,
            width: rect.width,
            height: rect.height,
            flexDirection: style.flexDirection,
          };
        }));
        const expectedLabels = language === "ko" ? ["편집", "일괄", "콜라주", "GIF", "분할"] : ["Edit", "Batch", "Collage", "GIF", "Split"];
        assert.deepEqual(metrics.map((item) => item.text), expectedLabels);
        const firstTop = metrics[0].top;
        assert.ok(metrics.every((item) => Math.abs(item.top - firstTop) <= 1), `tabs wrapped into multiple rows: ${JSON.stringify(metrics)}`);
        assert.equal(new Set(metrics.map((item) => Math.round(item.left))).size, 5);
        assert.ok(metrics.every((item) => item.height >= 44), `tab touch height below 44px: ${JSON.stringify(metrics)}`);
        assert.ok(metrics.every((item) => item.flexDirection === "column"), "tab icons must sit above their labels");
        const grid = await page.locator('[data-testid="image-studio-tabs"]').evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(" ").filter(Boolean).length);
        assert.equal(grid, 5);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        assert.ok(overflow <= 0, `page has horizontal overflow: ${overflow}px`);
      } catch (error) {
        await page.screenshot({ path: path.join(output, `tabs-${width}-${language}-failure.png`) }).catch(() => {});
        throw error;
      } finally {
        await context.close();
      }
    });
  }
}

test("split tab: auto detect 2x2, exclude one piece, export three PNGs in ZIP", async () => {
  const { context, page } = await openPage(1280, "ko", 950);
  try {
    await page.locator('[data-testid="image-studio-tabs"] button').nth(4).click();
    const panel = page.locator('[data-image-owner="split"]');
    await panel.waitFor();
    await panel.locator('input[type="file"]').setInputFiles(gridUpload);
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="split-piece"]').length === 4);
    assert.equal(await page.locator('[data-testid="split-piece"]').count(), 4);

    const firstPiece = page.locator('[data-testid="split-piece"]').first();
    assert.equal(await firstPiece.getAttribute("aria-pressed"), "true");
    await firstPiece.click();
    assert.equal(await firstPiece.getAttribute("aria-pressed"), "false");
    assert.equal(await firstPiece.getAttribute("data-excluded"), "true");
    assert.match(await page.locator('[data-testid="split-piece-count"]').innerText(), /3\/4/);

    const downloading = page.waitForEvent("download");
    await page.locator('[data-testid="image-split-action"] button').click();
    const download = await downloading;
    assert.match(download.suggestedFilename(), /split-grid.*\.zip$/);
    const bytes = await fs.readFile(await download.path());
    const zip = await JSZip.loadAsync(bytes);
    const pngEntries = Object.values(zip.files).filter((entry) => !entry.dir && entry.name.endsWith(".png"));
    assert.equal(pngEntries.length, 3);
    for (const entry of pngEntries) {
      const data = await entry.async("nodebuffer");
      assert.equal(data.subarray(0, 4).toString("hex"), "89504e47");
    }
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="image-split-result"]').length === 3);
    assert.equal(await page.locator('[data-testid="image-split-send-pdf"]').count(), 1);
  } catch (error) {
    await page.screenshot({ path: path.join(output, "zip-flow-failure.png"), fullPage: true }).catch(() => {});
    throw error;
  } finally {
    await context.close();
  }
});

test("split tab: vertical mode defaults overlap to 0, A4 preset, last height, single file download", async () => {
  const { context, page } = await openPage(1280, "ko", 950);
  try {
    await page.locator('[data-testid="image-studio-tabs"] button').nth(4).click();
    const panel = page.locator('[data-image-owner="split"]');
    await panel.waitFor();
    await panel.locator('input[type="file"]').setInputFiles(gridUpload);

    await page.locator('[data-testid="split-mode-vertical"]').click();
    assert.equal(await page.locator('[data-testid="split-overlap"]').inputValue(), "0");
    assert.match(await page.locator('[data-testid="split-overlap-help"]').innerText(), /0px/);

    await page.locator('[data-testid="split-a4"]').click();
    assert.equal(await page.locator('[data-testid="split-height"]').inputValue(), "849");
    assert.equal(await page.locator('[data-testid="split-last-height"]').innerText(), "351px");

    await page.locator('[data-testid="split-mode-auto"]').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="split-piece"]').length === 4);
    for (const index of [1, 2, 3]) {
      await page.locator(`[data-testid="split-piece"][data-piece-index="${index}"]`).click();
    }
    assert.equal(await page.locator('[data-testid="split-piece"][data-excluded="true"]').count(), 3);

    const downloading = page.waitForEvent("download");
    await page.locator('[data-testid="image-split-action"] button').click();
    const download = await downloading;
    const filename = download.suggestedFilename();
    assert.ok(filename.endsWith(".png") && !filename.endsWith(".zip"), `single selection must download one image: ${filename}`);
    const bytes = await fs.readFile(await download.path());
    assert.equal(bytes.subarray(0, 4).toString("hex"), "89504e47");
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="image-split-result"]').length === 1);
  } catch (error) {
    await page.screenshot({ path: path.join(output, "vertical-flow-failure.png"), fullPage: true }).catch(() => {});
    throw error;
  } finally {
    await context.close();
  }
});

test("image split page never displays forbidden studio wording", async () => {
  for (const language of ["ko", "en"]) {
    const { context, page } = await openPage(1280, language, 950);
    try {
      await page.locator('[data-testid="image-studio-tabs"] button').nth(4).click();
      await page.locator('[data-image-owner="split"]').waitFor();
      const text = await page.locator("[data-tool-page]").innerText();
      assert.equal(text.includes("사진 편집"), false);
      assert.equal(text.includes("Photo Editor"), false);
      assert.equal(text.includes("Image Studio"), false);
      assert.equal(text.includes("이미지 스튜디오"), false);
    } finally {
      await context.close();
    }
  }
});
