import assert from "node:assert/strict";
import path from "node:path";
import { chromium } from "playwright";
import JSZip from "jszip";
import { PNG } from "pngjs";
import { startRecoveryServer } from "./recovery-server.mjs";

const fixtures = [
  { name: "ccitt-5pages.pdf", pages: 5 },
  { name: "ccitt-image-mask.pdf", pages: 1 },
];
const server = process.env.TEST_BASE_URL ? null : await startRecoveryServer({ root: "dist" });
const base = process.env.TEST_BASE_URL || server.url;
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const pageErrors = [];
const decodeWarnings = [];

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.route("**/*", route => {
    const url = route.request().url();
    return url.startsWith(base + "/") || /^(blob:|data:)/.test(url) ? route.continue() : route.abort();
  });
  await context.addInitScript(() => { window.__WORKLAZY_MOCK_PROVIDERS__ = true; });
  const page = await context.newPage();
  page.setDefaultTimeout(60000);
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => {
    if (message.type() === "warning" || message.type() === "error") {
      const text = message.text();
      if (/image|decode|ccitt|jbig2|wasm/i.test(text)) decodeWarnings.push(text);
    }
  });

  for (const fixture of fixtures) {
    await page.goto(`${base}/en/tools/pdf-converter/pdf-to-image/`, { waitUntil: "networkidle" });
    await page.locator('[data-tool-page="pdf-converter"] input[type="file"]').setInputFiles(
      path.join("tests/fixtures/pdf-ccitt", fixture.name),
    );
    const outputCard = page.getByTestId("pdf-output-card");
    await outputCard.locator("select").selectOption("96");
    await outputCard.getByRole("button", { name: "Create images", exact: true }).click();
    const link = page.getByTestId("pdf-download");
    await link.waitFor();
    const bytes = Buffer.from(await link.evaluate(async element =>
      Array.from(new Uint8Array(await (await fetch(element.href)).arrayBuffer()))));
    const isSinglePng = bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const entries = isSinglePng
      ? [{ name: `${fixture.name}.png`, bytes }]
      : Object.values((await JSZip.loadAsync(bytes)).files).filter(entry => !entry.dir).map(entry => ({ name: entry.name, bytes: null, entry }));
    assert.equal(entries.length, fixture.pages, `${fixture.name}: rendered page count`);
    for (const item of entries) {
      const png = PNG.sync.read(item.entry ? await item.entry.async("nodebuffer") : item.bytes);
      assert.ok(png.width > 0 && png.height > 0, `${fixture.name}/${item.name}: non-empty dimensions`);
      let dark = 0, light = 0;
      for (let i = 0; i < png.data.length; i += 4) {
        const luminance = 0.299 * png.data[i] + 0.587 * png.data[i + 1] + 0.114 * png.data[i + 2];
        if (luminance < 128) dark++;
        else if (luminance > 200) light++;
      }
      assert.ok(dark > 100, `${fixture.name}/${item.name}: decoded dark CCITT pixels (${dark})`);
      assert.ok(light > 100, `${fixture.name}/${item.name}: decoded light background pixels (${light})`);
    }
    console.log(`PASS ${fixture.name}: ${entries.length} CCITT page PNGs decoded with real black/white pixels`);
  }
  assert.deepEqual(decodeWarnings, [], "PDF.js image decode warnings");
  assert.deepEqual(pageErrors, [], "page errors");
  console.log("PDF_CCITT_REGRESSION_PASSED");
  await context.close();
} finally {
  await browser.close();
  await server?.close();
}
