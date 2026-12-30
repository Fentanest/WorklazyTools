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

function buildBannerAndTwoCardsImage() {
  const png = new PNG({ width: 600, height: 520 });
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
  fill(40, 40, 520, 200, [30, 64, 175]);
  fill(40, 280, 240, 200, [22, 163, 74]);
  fill(320, 280, 240, 200, [220, 38, 38]);
  return PNG.sync.write(png);
}

function injectExifOrientationIntoJpeg(jpegBytes, orientation) {
  const exif = Buffer.alloc(36);
  exif.set([0xff, 0xe1, 0x00, 0x22], 0);
  exif.write("Exif\0\0", 4, "latin1");
  exif.set([0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08], 10);
  exif.set([0x00, 0x01], 18);
  exif.set([0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01], 20);
  exif[28] = 0;
  exif[29] = orientation & 0xff;
  exif[30] = 0;
  exif[31] = 0;
  exif.set([0x00, 0x00, 0x00, 0x00], 32);

  const src = Buffer.from(jpegBytes);
  assert.equal(src[0], 0xff);
  assert.equal(src[1], 0xd8);
  let insertAt = 2;
  if (src[2] === 0xff && src[3] === 0xe0) {
    const app0Len = src.readUInt16BE(4);
    insertAt = 4 + app0Len;
  }
  return Buffer.concat([src.subarray(0, insertAt), exif, src.subarray(insertAt)]);
}

async function buildOrientedFourBandJpeg(page, orientation) {
  const rawBase64 = await page.evaluate(async (orient) => {
    const bands = ["#dc1e1e", "#1eb43c", "#1e50dc", "#ebc814"];
    const canvas = document.createElement("canvas");
    if (orient === 6 || orient === 8) {
      canvas.width = 400;
      canvas.height = 120;
    } else {
      canvas.width = 120;
      canvas.height = 400;
    }
    const ctx = canvas.getContext("2d");
    if (orient === 3) {
      for (let i = 0; i < 4; i += 1) {
        ctx.fillStyle = bands[3 - i];
        ctx.fillRect(0, i * 100, 120, 100);
      }
    } else if (orient === 6) {
      for (let i = 0; i < 4; i += 1) {
        ctx.fillStyle = bands[i];
        ctx.fillRect(i * 100, 0, 100, 120);
      }
    } else if (orient === 8) {
      for (let i = 0; i < 4; i += 1) {
        ctx.fillStyle = bands[3 - i];
        ctx.fillRect(i * 100, 0, 100, 120);
      }
    }
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.98));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  }, orientation);
  return injectExifOrientationIntoJpeg(Buffer.from(rawBase64, "base64"), orientation);
}

function classifyBandColor([r, g, b]) {
  if (r > 180 && g > 150 && b < 90) return "yellow";
  if (r > 180 && g < 90 && b < 90) return "red";
  if (g > 130 && r < 90 && b < 110) return "green";
  if (b > 170 && r < 90 && g < 120) return "blue";
  return `unknown(${r},${g},${b})`;
}

function pngCenterRgb(buffer) {
  const decoded = PNG.sync.read(buffer);
  const cx = Math.floor(decoded.width / 2);
  const cy = Math.floor(decoded.height / 2);
  const idx = (cy * decoded.width + cx) * 4;
  return {
    width: decoded.width,
    height: decoded.height,
    rgb: [decoded.data[idx], decoded.data[idx + 1], decoded.data[idx + 2]],
  };
}

const gridPng = buildGridImage();
const gridUpload = { name: "split-grid.png", mimeType: "image/png", buffer: gridPng };
const bannerUpload = { name: "split-banner.png", mimeType: "image/png", buffer: buildBannerAndTwoCardsImage() };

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

test("split tab: irregular top banner plus two bottom cards keeps 3 pieces and full ~520px banner width", async () => {
  const { context, page } = await openPage(1280, "ko", 950);
  try {
    await page.locator('[data-testid="image-studio-tabs"] button').nth(4).click();
    const panel = page.locator('[data-image-owner="split"]');
    await panel.waitFor();
    await panel.locator('input[type="file"]').setInputFiles(bannerUpload);
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="split-piece"]').length === 3);
    assert.equal(await page.locator('[data-testid="split-piece"]').count(), 3);
    assert.equal(await page.locator('[data-testid="split-cut-x-0"]').count(), 0);

    const downloading = page.waitForEvent("download");
    await page.locator('[data-testid="image-split-action"] button').click();
    const download = await downloading;
    const bytes = await fs.readFile(await download.path());
    const zip = await JSZip.loadAsync(bytes);
    const pngNames = Object.keys(zip.files).filter((name) => !zip.files[name].dir && name.endsWith(".png")).sort();
    assert.equal(pngNames.length, 3);

    const bannerPng = PNG.sync.read(await zip.files[pngNames[0]].async("nodebuffer"));
    const leftCardPng = PNG.sync.read(await zip.files[pngNames[1]].async("nodebuffer"));
    const rightCardPng = PNG.sync.read(await zip.files[pngNames[2]].async("nodebuffer"));
    assert.equal(bannerPng.width, 520);
    assert.equal(bannerPng.height, 200);
    assert.equal(leftCardPng.width, 240);
    assert.equal(leftCardPng.height, 200);
    assert.equal(rightCardPng.width, 240);
    assert.equal(rightCardPng.height, 200);
  } catch (error) {
    await page.screenshot({ path: path.join(output, "irregular-banner-failure.png"), fullPage: true }).catch(() => {});
    throw error;
  } finally {
    await context.close();
  }
});

test("split tab: EXIF orientation 6, 8, and 3 four-band JPEGs export upright Red-Green-Blue-Yellow slices", async () => {
  const { context, page } = await openPage(1280, "ko", 950);
  try {
    await page.locator('[data-testid="image-studio-tabs"] button').nth(4).click();
    const panel = page.locator('[data-image-owner="split"]');
    await panel.waitFor();

    for (const orientation of [6, 8, 3]) {
      const jpegBuffer = await buildOrientedFourBandJpeg(page, orientation);
      await panel.locator('input[type="file"]').setInputFiles({
        name: `exif-${orientation}.jpg`,
        mimeType: "image/jpeg",
        buffer: jpegBuffer,
      });

      await page.locator('[data-testid="split-mode-grid"]').click();
      const rowsInput = page.locator('[data-testid="split-rows"]');
      const colsInput = page.locator('[data-testid="split-columns"]');
      await rowsInput.fill("4");
      await colsInput.fill("1");
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="split-piece"]').length === 4);

      const downloadingAll = page.waitForEvent("download");
      await page.locator('[data-testid="image-split-action"] button').click();
      const downloadAll = await downloadingAll;
      const zipAll = await JSZip.loadAsync(await fs.readFile(await downloadAll.path()));
      const allNames = Object.keys(zipAll.files).filter((name) => !zipAll.files[name].dir && name.endsWith(".png")).sort();
      assert.equal(allNames.length, 4, `orientation ${orientation} expected 4 files`);

      const colorsAll = [];
      for (const name of allNames) {
        const info = pngCenterRgb(await zipAll.files[name].async("nodebuffer"));
        assert.equal(info.width, 120);
        assert.equal(info.height, 100);
        colorsAll.push(classifyBandColor(info.rgb));
      }
      assert.deepEqual(colorsAll, ["red", "green", "blue", "yellow"], `orientation ${orientation} band order`);

      await page.locator('[data-testid="split-piece"][data-piece-index="1"]').click();
      const downloadingExcluded = page.waitForEvent("download");
      await page.locator('[data-testid="image-split-action"] button').click();
      const downloadExcluded = await downloadingExcluded;
      const zipExcluded = await JSZip.loadAsync(await fs.readFile(await downloadExcluded.path()));
      const excludedNames = Object.keys(zipExcluded.files).filter((name) => !zipExcluded.files[name].dir && name.endsWith(".png")).sort();
      assert.equal(excludedNames.length, 3);
      const colorsExcluded = [];
      for (const name of excludedNames) {
        const info = pngCenterRgb(await zipExcluded.files[name].async("nodebuffer"));
        colorsExcluded.push(classifyBandColor(info.rgb));
      }
      assert.deepEqual(colorsExcluded, ["red", "blue", "yellow"], `orientation ${orientation} excluded band order`);
    }
  } catch (error) {
    await page.screenshot({ path: path.join(output, "exif-orientation-failure.png"), fullPage: true }).catch(() => {});
    throw error;
  } finally {
    await context.close();
  }
});

test("split tab: draft number inputs keep typed 450 without jumping to 599, clear results on row change, and guard empty/excessive vertical height", async () => {
  const { context, page } = await openPage(1280, "ko", 950);
  try {
    await page.locator('[data-testid="image-studio-tabs"] button').nth(4).click();
    const panel = page.locator('[data-image-owner="split"]');
    await panel.waitFor();
    await panel.locator('input[type="file"]').setInputFiles(gridUpload);

    await page.locator('[data-testid="split-mode-grid"]').click();
    await page.locator('[data-testid="split-rows"]').fill("1");
    await page.locator('[data-testid="split-columns"]').fill("2");
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="split-piece"]').length === 2);

    const cutInput = page.locator('[data-testid="split-cut-x-input-0"]');
    await cutInput.fill("400");
    assert.equal(await cutInput.inputValue(), "400");
    await cutInput.fill("");
    assert.equal(await cutInput.inputValue(), "");
    await cutInput.pressSequentially("450");
    assert.equal(await cutInput.inputValue(), "450");
    assert.equal(await page.locator('[data-testid="split-cut-x-0"]').getAttribute("aria-valuenow"), "450");

    const downloading = page.waitForEvent("download");
    await page.locator('[data-testid="image-split-action"] button').click();
    await downloading;
    await page.locator('[data-testid="image-split-results"]').waitFor();
    await page.locator('[data-testid="split-rows"]').fill("3");
    assert.equal(await page.locator('[data-testid="image-split-results"]').count(), 0);

    await page.locator('[data-testid="split-mode-vertical"]').click();
    const heightInput = page.locator('[data-testid="split-height"]');
    await heightInput.fill("");
    assert.equal(await heightInput.inputValue(), "");
    assert.equal(await page.locator('[data-testid="split-piece"]').count(), 0);
    assert.equal(await page.locator('[data-testid="split-vertical-invalid"]').isVisible(), true);
    assert.equal(await page.locator('[data-testid="image-split-action"] button').isDisabled(), true);

    await heightInput.pressSequentially("800");
    assert.equal(await heightInput.inputValue(), "800");
    assert.equal(await page.locator('[data-testid="split-vertical-invalid"]').count(), 0);
    assert.equal(await page.locator('[data-testid="split-piece"]').count(), 2);

    await heightInput.fill("2");
    assert.equal(await page.locator('[data-testid="split-piece"]').count(), 0);
    assert.equal(await page.locator('[data-testid="split-vertical-invalid"]').isVisible(), true);
  } catch (error) {
    await page.screenshot({ path: path.join(output, "number-input-draft-failure.png"), fullPage: true }).catch(() => {});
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
