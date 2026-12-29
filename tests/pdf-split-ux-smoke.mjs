import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import JSZip from "jszip";
import { PDFDict, PDFDocument, PDFName, PDFRawStream, StandardFonts } from "pdf-lib";
import { createTempOutputDir } from "./helpers/temp-output.mjs";

const base = process.env.PDF_SPLIT_BASE_URL || "http://127.0.0.1:5184";
const outDir = createTempOutputDir({ envVar: "PDF_SPLIT_EVIDENCE", prefix: "worklazy-pdf-split-ux-" });
const out = outDir.path;

const fixtures = [];
const fixtureTexts = {
  A: ["Alpha", "Beta", "Gamma"],
  B: ["Delta", "Epsilon"],
};
for (const [prefix, labels] of Object.entries(fixtureTexts)) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const label of labels) pdf.addPage([300, 380]).drawText(label, { x: 40, y: 280, size: 36, font });
  const file = path.join(out, `${prefix}.pdf`);
  await fs.writeFile(file, await pdf.save());
  fixtures.push(file);
}

async function outputText(bytes) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loading = pdfjs.getDocument({ data: new Uint8Array(bytes), standardFontDataUrl: `${path.resolve("node_modules/pdfjs-dist/standard_fonts")}/` });
  const doc = await loading.promise;
  try {
    const labels = [];
    for (let index = 1; index <= doc.numPages; index += 1) {
      labels.push((await (await doc.getPage(index)).getTextContent()).items.map((item) => item.str || "").join(" ").trim());
    }
    return labels;
  } finally {
    await loading.destroy();
  }
}

function hasImageXObject(pdf, page) {
  const resources = page.node.Resources();
  const xObjects = resources?.lookupMaybe(PDFName.of("XObject"), PDFDict);
  return Boolean(xObjects?.entries().some(([, reference]) => {
    const object = pdf.context.lookup(reference);
    return object instanceof PDFRawStream && object.dict.get(PDFName.of("Subtype")) === PDFName.of("Image");
  }));
}

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
page.setDefaultTimeout(60_000);
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
await page.route("**/*", (route) => {
  const url = new URL(route.request().url());
  if (!["http:", "https:", "blob:", "data:"].includes(url.protocol) || url.origin === new URL(base).origin) return route.continue();
  return route.abort("blockedbyclient");
});

const cards = page.locator(".pdf-page-card");
const card = (name) => cards.filter({ has: page.locator(`.pdf-page-source[title="${name[0]}.pdf"]`) }).filter({ hasText: `Source page ${name.slice(1)}` });
const rangeSections = page.locator('.pdf-range-section:not([data-testid="pdf-unassigned-section"])');
const activeGroup = page.locator('.pdf-range-group[data-active="true"]');
const noHorizontalOverflow = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "page must not overflow horizontally");
const waitCards = (count) => page.waitForFunction((expected) => document.querySelectorAll(".pdf-page-card").length === expected, count);
async function uploadFixtures() {
  await page.locator('input[type="file"]').first().setInputFiles(fixtures);
  await waitCards(5);
}
async function downloadSingle(locator, name) {
  const waiting = page.waitForEvent("download");
  await locator.click();
  const download = await waiting;
  const file = path.join(out, name);
  await download.saveAs(file);
  return { file, suggested: download.suggestedFilename() };
}
async function dragPage(handleLocator, targetLocator, before = true) {
  await handleLocator.scrollIntoViewIfNeeded();
  await targetLocator.scrollIntoViewIfNeeded();
  const initialFrom = await handleLocator.boundingBox();
  const initialTo = await targetLocator.boundingBox();
  await page.evaluate((top) => window.scrollBy(0, top - 130), Math.min(initialFrom.y, initialTo.y));
  const from = await handleLocator.boundingBox();
  const to = await targetLocator.boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 12, from.y + from.height / 2 + 12, { steps: 5 });
  await page.waitForTimeout(180);
  await page.mouse.move(to.x + (before ? 8 : to.width - 8), to.y + to.height / 2, { steps: 20 });
  await page.waitForTimeout(250);
  await page.mouse.up();
  await page.waitForTimeout(250);
}
const pageOrder = () => cards.evaluateAll((nodes) => nodes.map((node) => `${node.querySelector(".pdf-page-source strong").textContent[0]}${node.querySelector(".pdf-page-source small").textContent.match(/\d+/)[0]}`));
async function openHeldOverlap(targetPage = page) {
  await targetPage.setViewportSize({ width: 1280, height: 1000 });
  await targetPage.goto(`${base}/en/tools/pdf-editor/`, { waitUntil: "networkidle" });
  await targetPage.locator('input[type="file"]').first().setInputFiles(fixtures);
  await targetPage.waitForFunction(() => document.querySelectorAll(".pdf-page-card").length === 5);
  await targetPage.getByRole("radio", { name: /One PDF per range/ }).click();
  await targetPage.waitForSelector(".pdf-range-group");
  await targetPage.getByTestId("pdf-range-chip-bar").getByRole("button", { name: "Add range", exact: true }).click();
  await targetPage.waitForFunction(() => document.querySelectorAll('[data-testid="pdf-range-section-range-input"]').length === 2);
  await targetPage.getByTestId("pdf-range-section-range-input").nth(1).fill("3-5");
  await targetPage.getByText("Overlaps another range. Finish editing to switch to the all-page view.").waitFor();
}

try {
  // ④ direct /split entry stays a single unsplit range and starts quick split with no boundaries.
  await page.goto(`${base}/en/tools/pdf-editor/split/`, { waitUntil: "networkidle" });
  await uploadFixtures();
  assert.equal(await page.getByRole("radio", { name: /One PDF per range/ }).getAttribute("aria-checked"), "true");
  assert.equal(await page.locator(".pdf-range-group").count(), 1);
  assert.equal(await page.locator(".pdf-range-group input").last().inputValue(), "1-5");
  await page.getByTestId("pdf-quick-split-bar").waitFor();
  assert.equal(await page.locator('.pdf-split-after[data-selected="true"]').count(), 0, "direct split must not restore boundaries automatically");
  assert.deepEqual(await page.locator(".pdf-page-card .pdf-group-file-labels span").allTextContents(), ["split-01", "split-01", "split-01", "split-01", "split-01"]);
  console.log("ok 1 - direct split entry keeps one whole range and quick split starts without boundaries");

  // ① colors / editing target / excluded labels, ② section view, sidebar accordion and overflow.
  await page.goto(`${base}/en/tools/pdf-editor/`, { waitUntil: "networkidle" });
  await uploadFixtures();
  await page.getByRole("radio", { name: /One PDF per range/ }).click();
  await page.waitForSelector(".pdf-range-group");
  await page.getByTestId("pdf-range-chip-bar").waitFor();
  await page.getByLabel("Group by range", { exact: true }).waitFor();
  const firstRangeInput = page.locator(".pdf-range-group input").last();
  await firstRangeInput.fill("1-2");
  await page.getByTestId("pdf-unassigned-badge").waitFor();
  assert.match(await page.getByTestId("pdf-unassigned-badge").innerText(), /3 excluded/);
  assert.equal(await rangeSections.count(), 1);
  assert.equal(await page.getByTestId("pdf-unassigned-section").count(), 1);
  assert.equal(await page.getByTestId("pdf-unassigned-section").evaluate((node) => getComputedStyle(node.querySelector(":scope > div > strong")).whiteSpace), "nowrap");
  assert.equal(await card("A1").locator(".pdf-range-color-bar").count(), 1);
  assert.equal(await card("A1").getAttribute("data-editing-target"), "true");
  assert.equal(await card("A3").locator(".pdf-excluded-badge").count(), 1);
  assert.equal(await card("A3").locator(".pdf-thumbnail-frame .pdf-excluded-badge").count(), 1);
  assert.equal(await card("A3").locator(".pdf-page-card-top .pdf-excluded-badge").count(), 0);
  assert.equal(await card("A3").locator(".pdf-group-badges").count(), 0);
  assert.ok(Number(await card("A3").evaluate((node) => getComputedStyle(node).opacity)) < 0.7, "excluded card must be dimmed");
  assert.deepEqual(await card("A1").locator(".pdf-group-badges b").allTextContents(), ["1"]);
  assert.deepEqual(await card("A1").locator(".pdf-group-file-labels span").allTextContents(), ["split-01"]);
  const layout = await page.$eval(".pdf-range-selection-toolbar", (toolbar) => ({ insideWorkspace: Boolean(toolbar.closest(".pdf-output-workspace")), workspacePosition: getComputedStyle(toolbar.closest(".pdf-output-workspace")).position }));
  assert.equal(layout.insideWorkspace, true);
  assert.equal(layout.workspacePosition, "sticky");
  assert.equal(await page.locator(".pdf-range-groups").evaluate((node) => ({ maxHeight: getComputedStyle(node).maxHeight, overflowY: getComputedStyle(node).overflowY })).then((style) => `${style.maxHeight}|${style.overflowY}`), "none|visible");

  // Add a second and third range through the sidebar; only the active row exposes inputs.
  await page.locator(".pdf-multi-range-actions button").last().click();
  assert.equal(await page.locator(".pdf-range-group").count(), 2);
  assert.equal(await page.locator(".pdf-range-group").nth(0).locator("input").count(), 0, "inactive row stays a one-line compact summary");
  await activeGroup.locator("input").first().fill("middle");
  await activeGroup.locator("input").last().fill("3-4");
  await page.locator(".pdf-multi-range-actions button").last().click();
  await activeGroup.locator("input").first().fill("last");
  await activeGroup.locator("input").last().fill("5");
  assert.equal(await page.getByTestId("pdf-unassigned-badge").count(), 0);
  assert.equal(await rangeSections.count(), 3);
  assert.equal(await page.getByTestId("pdf-range-chip").count(), 3);
  assert.match(await page.getByTestId("pdf-range-chip").nth(0).innerText(), /1\.[\s\S]*split-01[\s\S]*1-2/);
  assert.match(await activeGroup.innerText(), /last/);
  assert.equal(await page.locator(".pdf-range-group").nth(1).locator("input").count(), 0);
  assert.equal(await activeGroup.locator(".pdf-range-activate").getAttribute("aria-expanded"), "true");
  assert.equal(await page.locator(".pdf-range-group").nth(0).locator(".pdf-range-activate").getAttribute("aria-expanded"), "false");
  assert.equal(await page.locator(".pdf-range-activate .rounded-full").count(), 0);

  // Editing target for range 2 keeps range 1 and 3 vividly colored and included.
  await page.getByTestId("pdf-range-chip").nth(1).click();
  await page.waitForFunction(() => document.querySelectorAll(".pdf-range-group[data-active='true']").length === 1 && document.querySelector(".pdf-range-group[data-active='true']")?.textContent?.includes("middle"));
  assert.match(await page.getByTestId("pdf-editing-banner").innerText(), /Editing range 2 \(middle\)/);
  assert.equal(await page.getByTestId("pdf-editing-banner").getByRole("button").count(), 2);
  assert.equal(await card("A1").locator(".pdf-range-color-bar").count(), 1);
  assert.equal(await card("B2").locator(".pdf-range-color-bar").count(), 1);
  assert.equal(await card("A1").locator(".pdf-excluded-badge").count(), 0);
  assert.equal(await card("B2").locator(".pdf-excluded-badge").count(), 0);
  assert.ok(Number(await card("A1").evaluate((node) => getComputedStyle(node).opacity)) > 0.9);
  assert.ok(Number(await card("B2").evaluate((node) => getComputedStyle(node).opacity)) > 0.9);
  assert.equal(await card("A3").getAttribute("data-editing-target"), "true");
  assert.equal(await card("B1").getAttribute("data-editing-target"), "true");
  assert.equal((await card("A3").getAttribute("class")).split(/\s+/).includes("ring-2"), false, "range mode editing target must not stack the selected ring");
  assert.notEqual(await card("A1").locator(".pdf-range-color-bar").evaluate((node) => getComputedStyle(node).backgroundColor), await card("B2").locator(".pdf-range-color-bar").evaluate((node) => getComputedStyle(node).backgroundColor));
  console.log("ok 2 - included/edit-target/excluded visuals, range palette and compact sidebar accordion");

  // ② overlap falls back to the grid with multi-color badges and explains why.
  await page.locator(".pdf-range-group").nth(2).locator(".pdf-range-activate").click();
  await activeGroup.locator("input").last().fill("4-5");
  await page.waitForFunction(() => document.querySelectorAll(".pdf-range-section").length === 0);
  await page.getByText("Pages included in more than one range are shown in the all-page view.").waitFor();
  assert.equal(await page.getByLabel("Group by range", { exact: true }).isDisabled(), true);
  assert.deepEqual(await card("B1").locator(".pdf-group-badges b").allTextContents(), ["2", "3"]);
  assert.deepEqual(await card("B1").locator(".pdf-group-file-labels span").allTextContents(), ["middle", "last"]);
  await activeGroup.locator("input").last().fill("5");
  await page.waitForFunction(() => document.querySelectorAll(".pdf-range-section").length === 3);
  console.log("ok 3 - overlapping ranges fall back to the multi-badge grid with a reason notice");

  // ② merge range 2 into range 1.
  await rangeSections.nth(1).getByRole("button", { name: "Merge with previous", exact: true }).click();
  assert.equal(await page.locator(".pdf-range-group").count(), 2);
  assert.equal(await activeGroup.locator("input").last().inputValue(), "1-4");
  assert.equal(await rangeSections.count(), 2);
  console.log("ok 4 - merge with previous combines pages and removes the current range");

  // ⑥ unassigned badge + jump + add-all-as-new-range.
  await activeGroup.locator("input").last().fill("1-2");
  await page.getByTestId("pdf-unassigned-badge").waitFor();
  assert.match(await page.getByTestId("pdf-unassigned-badge").innerText(), /2 excluded/);
  assert.match(await page.getByTestId("pdf-unassigned-section").innerText(), /Excluded pages \(2\)/);
  await page.getByRole("button", { name: "Show excluded", exact: true }).click();
  assert.equal(await page.getByTestId("pdf-unassigned-section").isVisible(), true);
  await page.getByRole("button", { name: "Add excluded pages as a new range", exact: true }).first().click();
  assert.equal(await page.locator(".pdf-range-group").count(), 3);
  assert.equal(await page.getByTestId("pdf-unassigned-badge").count(), 0);
  assert.equal(await activeGroup.locator("input").last().inputValue(), "3-4");
  assert.equal(await activeGroup.locator("input").first().inputValue(), "split-02");
  console.log("ok 5 - unassigned pages show a badge and can be added as a new range in one click");

  // ⑦ immediate single-range PDF download uses decorations and keeps whole-result ownership untouched.
  await page.locator('.pdf-output-field input[maxlength="120"]').fill("CONFIDENTIAL");
  const pageNumberSwitch = page.getByRole("switch", { name: "Add page numbers", exact: true });
  if (await pageNumberSwitch.getAttribute("aria-checked") !== "true") await pageNumberSwitch.click();
  const single = await downloadSingle(rangeSections.nth(0).locator('[data-testid="pdf-range-save-single"]'), "single-range-1.pdf");
  assert.equal(single.suggested, "split-01.pdf");
  assert.equal(await page.getByTestId("pdf-download").count(), 0, "single range save must not create the whole result slot");
  const singleBytes = await fs.readFile(single.file);
  const singlePdf = await PDFDocument.load(singleBytes);
  assert.equal(singlePdf.getPageCount(), 2);
  for (const singlePage of singlePdf.getPages()) assert.equal(hasImageXObject(singlePdf, singlePage), true, "watermark option applied to single range");
  const singleTexts = await outputText(singleBytes);
  assert.match(singleTexts[0], /Alpha/);
  assert.match(singleTexts[1], /Beta/);
  assert.match(singleTexts[0], /\b1\b/);
  assert.match(singleTexts[1], /\b2\b/);
  console.log("ok 6 - individual range saves a real decorated PDF without touching the whole-result slot");

  // ④ quick split re-entry starts empty when current rows are not continuous,
  // ⑤ presets update the live preview, then apply.
  await page.locator(".pdf-multi-range-actions button").first().click();
  const quickBar = page.getByTestId("pdf-quick-split-bar");
  await quickBar.waitFor();
  assert.equal(await page.locator('.pdf-range-selection-toolbar[data-mode="quick-split"] > b').evaluate((node) => getComputedStyle(node).whiteSpace), "nowrap");
  assert.equal(await page.locator('.pdf-split-after[data-selected="true"]').count(), 0, "non-contiguous row order must not invent boundaries");
  const previewLabels = async () => cards.locator(".pdf-group-file-labels span").allTextContents();
  const previewNumbers = async () => cards.locator(".pdf-group-badges b").allTextContents();
  const previewColors = async () => cards.locator(".pdf-range-color-bar").evaluateAll((nodes) => [...new Set(nodes.map((node) => getComputedStyle(node).backgroundColor))]);
  assert.deepEqual(await previewLabels(), ["split-01", "split-01", "split-01", "split-01", "split-01"]);
  assert.equal((await previewColors()).length, 1);

  const numberInputs = quickBar.locator('input[type="number"]');
  await numberInputs.first().fill("2");
  await quickBar.locator("label").first().getByRole("button", { name: "Apply", exact: true }).click();
  assert.equal(await page.locator('.pdf-split-after[data-selected="true"]').count(), 2);
  assert.deepEqual(await previewLabels(), ["split-01", "split-01", "split-02", "split-02", "split-03"]);
  assert.deepEqual(await previewNumbers(), ["1", "1", "2", "2", "3"]);
  assert.equal((await previewColors()).length, 3);
  assert.equal(await quickBar.getByRole("button", { name: "5", exact: true }).isDisabled(), true);
  assert.equal(await quickBar.getByRole("button", { name: "2", exact: true }).isEnabled(), true);

  await quickBar.getByRole("button", { name: "Reset boundaries", exact: true }).click();
  assert.equal(await page.locator('.pdf-split-after[data-selected="true"]').count(), 0);
  assert.deepEqual(await previewLabels(), ["split-01", "split-01", "split-01", "split-01", "split-01"]);

  await numberInputs.nth(1).fill("3");
  await quickBar.locator("label").nth(1).getByRole("button", { name: "Apply", exact: true }).click();
  assert.equal(await page.locator('.pdf-split-after[data-selected="true"]').count(), 2);
  await numberInputs.nth(1).fill("9");
  await quickBar.locator("label").nth(1).getByRole("button", { name: "Apply", exact: true }).click();
  assert.equal(await numberInputs.nth(1).inputValue(), "5");
  assert.equal(await page.locator('.pdf-split-after[data-selected="true"]').count(), 4);

  const splitBySource = quickBar.getByRole("button", { name: "Split by source file", exact: true });
  assert.equal(await splitBySource.isEnabled(), true);
  await splitBySource.click();
  assert.equal(await page.locator('.pdf-split-after[data-selected="true"]').count(), 1);
  assert.deepEqual(await previewLabels(), ["split-01", "split-01", "split-01", "split-02", "split-02"]);
  assert.equal((await previewColors()).length, 2);
  await quickBar.getByRole("button", { name: "Apply continuous ranges", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll(".pdf-range-group").length === 2);
  assert.equal(await page.locator('.pdf-range-group[data-active="true"] input').last().inputValue(), "1-3");
  await page.locator(".pdf-range-group").nth(1).locator(".pdf-range-activate").click();
  assert.equal(await page.locator('.pdf-range-group[data-active="true"] input').last().inputValue(), "4-5");
  assert.equal(await rangeSections.count(), 2);
  await page.locator(".pdf-multi-range-actions button").first().click();
  await quickBar.waitFor();
  assert.equal(await page.locator('.pdf-split-after[data-selected="true"]').count(), 1);
  assert.deepEqual(await previewLabels(), ["split-01", "split-01", "split-01", "split-02", "split-02"]);
  await quickBar.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.equal(await page.locator(".pdf-range-group").count(), 2);
  console.log("ok 7 - quick split restores boundaries, presets preview live, and apply creates ranges");

  // Whole ZIP result stays owned while an individual range downloads.
  await page.getByRole("button", { name: "Create PDF ZIP", exact: true }).click();
  const zipLink = page.getByTestId("pdf-download");
  await zipLink.waitFor({ timeout: 120000 });
  const zipHref = await zipLink.getAttribute("href");
  assert.equal(await page.getByTestId("pdf-organize-send-to-finish").isDisabled(), true);
  const secondSingle = await downloadSingle(rangeSections.nth(0).locator('[data-testid="pdf-range-save-single"]'), "single-range-with-result.pdf");
  assert.equal(secondSingle.suggested, "split-01.pdf");
  assert.equal(await page.getByTestId("pdf-download").count(), 1);
  assert.equal(await page.getByTestId("pdf-download").getAttribute("href"), zipHref);
  const secondBytes = await fs.readFile(secondSingle.file);
  assert.equal((await PDFDocument.load(secondBytes)).getPageCount(), 3);
  assert.match((await outputText(secondBytes))[2], /Gamma/);
  console.log("ok 8 - individual range download preserves the whole-result download contract");

  // ② cross-section drag moves the page and reassigns range membership.
  assert.deepEqual(await pageOrder(), ["A1", "A2", "A3", "B1", "B2"]);
  await dragPage(card("A1").locator(".pdf-drag-handle"), card("B1"), true);
  await page.waitForFunction(() => {
    const order = [...document.querySelectorAll(".pdf-page-card")].map((node) => `${node.querySelector(".pdf-page-source strong").textContent[0]}${node.querySelector(".pdf-page-source small").textContent.match(/\d+/)[0]}`);
    return JSON.stringify(order) === JSON.stringify(["A2", "A3", "A1", "B1", "B2"]);
  }, null, { timeout: 15000 });
  assert.deepEqual(await pageOrder(), ["A2", "A3", "A1", "B1", "B2"]);
  await page.locator(".pdf-range-group").nth(0).locator(".pdf-range-activate").click();
  await page.waitForFunction(() => {
    const inputs = [...document.querySelectorAll(".pdf-range-group[data-active='true'] input")];
    return inputs[inputs.length - 1]?.value === "1-2";
  }, null, { timeout: 5000 });
  assert.equal(await activeGroup.locator("input").last().inputValue(), "1-2");
  await page.locator(".pdf-range-group").nth(1).locator(".pdf-range-activate").click();
  await page.waitForFunction(() => {
    const inputs = [...document.querySelectorAll(".pdf-range-group[data-active='true'] input")];
    return inputs[inputs.length - 1]?.value === "3-5";
  }, null, { timeout: 5000 });
  assert.equal(await activeGroup.locator("input").last().inputValue(), "3-5");
  assert.equal(await rangeSections.count(), 2);
  console.log("ok 9 - cross-section drag moves a page and updates both range memberships");

  // Mobile 390/320 overflow checks for range UI and output workspace.
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await noHorizontalOverflow();
    const overflow = await page.evaluate(() => ({
      chipBar: (() => { const node = document.querySelector('[data-testid="pdf-range-chip-bar"]'); return node ? node.scrollWidth - node.clientWidth : 0; })(),
      sections: [...document.querySelectorAll(".pdf-range-section")].map((node) => node.scrollWidth - node.clientWidth),
    }));
    assert.ok(overflow.chipBar <= 1, `chip bar overflows at ${width}px: ${overflow.chipBar}`);
    assert.ok(overflow.sections.every((delta) => delta <= 1), `range section overflows at ${width}px: ${overflow.sections}`);
    await page.screenshot({ path: path.join(out, `mobile-${width}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(".pdf-mobile-output-summary").click();
  await page.locator('.pdf-output-sidebar-shell[data-open="true"] .pdf-output-workspace').waitFor({ visible: true });
  assert.ok(await page.locator(".pdf-output-workspace").evaluate((node) => node.scrollWidth <= node.clientWidth + 1), "mobile output workspace must not overflow");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.querySelector(".pdf-output-sidebar-shell")?.getAttribute("data-open") !== "true");
  console.log("ok 10 - range sections, chip bar and output workspace fit at 390px and 320px");

  // Korean copy + dark mode at mobile width.
  await page.setViewportSize({ width: 320, height: 844 });
  await page.evaluate(() => localStorage.setItem("worklazy-theme", "dark-coral"));
  await page.goto(`${base}/ko/tools/pdf-editor/`, { waitUntil: "networkidle" });
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark-coral");
  await uploadFixtures();
  await page.locator(".pdf-mobile-output-summary").click();
  await page.locator('.pdf-output-sidebar-shell[data-open="true"] .pdf-output-workspace').waitFor({ visible: true });
  await page.getByRole("radio", { name: /여러 범위별 PDF/ }).click();
  await page.locator(".pdf-range-group input").last().fill("1-3");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.querySelector(".pdf-output-sidebar-shell")?.getAttribute("data-open") !== "true");
  await page.getByTestId("pdf-range-chip-bar").waitFor();
  await page.getByLabel("구간별로 묶어 보기", { exact: true }).waitFor();
  assert.match(await page.getByTestId("pdf-unassigned-badge").innerText(), /미포함 2장/);
  assert.match(await rangeSections.first().innerText(), /1-3 · 3장/);
  assert.equal(await rangeSections.first().locator('[data-testid="pdf-range-save-single"]').count(), 1);
  assert.equal(await page.getByRole("button", { name: "미포함 보기", exact: true }).count(), 1);
  assert.equal(await page.getByRole("button", { name: "미포함 페이지를 새 구간으로 추가", exact: true }).count(), 2);
  await noHorizontalOverflow();
  assert.ok(await page.getByTestId("pdf-range-chip-bar").evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
  await page.screenshot({ path: path.join(out, "ko-dark-320.png"), fullPage: true });
  console.log("ok 11 - Korean copy and dark mode render without mobile overflow");

  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.evaluate(() => localStorage.removeItem("worklazy-theme"));
  await page.goto(`${base}/en/tools/pdf-editor/`, { waitUntil: "networkidle" });
  await uploadFixtures();
  await page.getByRole("radio", { name: /One PDF per range/ }).click();
  await page.waitForSelector(".pdf-range-group");
  await card("B1").locator('input[type="checkbox"]').click();
  await card("B2").locator('input[type="checkbox"]').click();
  await page.getByTestId("pdf-range-chip-bar").getByRole("button", { name: "Add range", exact: true }).click();
  await card("B1").locator('input[type="checkbox"]').click();
  await card("B2").locator('input[type="checkbox"]').click();
  assert.equal(await page.locator('[data-move-selected="true"]').count(), 0, "range checkboxes must not populate move selection");
  assert.equal(await rangeSections.nth(0).locator(".pdf-page-card").count(), 3);
  assert.equal(await rangeSections.nth(1).locator(".pdf-page-card").count(), 2);
  assert.equal(await page.locator('.pdf-range-group[data-invalid="true"]').count(), 0);
  await dragPage(card("B1").locator(".pdf-drag-handle"), card("A2"), true);
  await page.waitForFunction(() => {
    const sections = [...document.querySelectorAll('.pdf-range-section:not([data-testid="pdf-unassigned-section"])')];
    return sections.length === 2 && sections[0].querySelectorAll(".pdf-page-card").length === 4 && sections[1].querySelectorAll(".pdf-page-card").length === 1;
  }, null, { timeout: 10000 });
  assert.deepEqual(await pageOrder(), ["A1", "B1", "A2", "A3", "B2"]);
  assert.equal(await rangeSections.nth(0).locator(".pdf-page-card").count(), 4);
  assert.equal(await rangeSections.nth(1).locator(".pdf-page-card").count(), 1);
  assert.equal(await rangeSections.nth(1).locator(".pdf-page-card").first().locator(".pdf-page-source small").innerText(), "Source page 2");
  assert.equal(await page.locator('.pdf-range-group[data-invalid="true"]').count(), 0);
  console.log("ok 12 - dragging one card across sections after checkbox editing moves only that card");

  const secondInlineName = rangeSections.nth(1).locator("input").first();
  await secondInlineName.fill("");
  assert.equal(await rangeSections.nth(1).locator(".pdf-page-card").count(), 1, "clearing inline name must keep pages in the section");
  assert.equal(await page.getByTestId("pdf-unassigned-section").count(), 0, "clearing inline name must not move pages to excluded section");
  assert.equal(await page.getByTestId("pdf-unassigned-badge").count(), 0);
  assert.equal(await rangeSections.nth(1).getAttribute("data-invalid"), "true");
  assert.equal(await page.locator('.pdf-range-group[data-invalid="true"]').count(), 1);
  assert.equal(await page.locator("[data-testid='pdf-output-card'] .pdf-output-action-zone [data-ui-component='primary-button']").isDisabled(), true);
  assert.equal(await rangeSections.nth(1).locator('[data-testid="pdf-range-save-single"]').isDisabled(), true);
  await secondInlineName.fill("split-01");
  assert.equal(await rangeSections.nth(0).locator(".pdf-page-card").count(), 4);
  assert.equal(await rangeSections.nth(1).locator(".pdf-page-card").count(), 1);
  assert.equal(await page.getByTestId("pdf-unassigned-section").count(), 0);
  assert.equal(await page.locator('.pdf-range-group[data-invalid="true"]').count(), 2);
  assert.equal(await page.locator("[data-testid='pdf-output-card'] .pdf-output-action-zone [data-ui-component='primary-button']").isDisabled(), true);
  await secondInlineName.fill("split-02");
  assert.equal(await page.locator('.pdf-range-group[data-invalid="true"]').count(), 0);
  assert.equal(await page.locator("[data-testid='pdf-output-card'] .pdf-output-action-zone [data-ui-component='primary-button']").isEnabled(), true);
  console.log("ok 13 - empty or duplicate inline filenames keep pages in their section while marking invalid and blocking export");

  // ⑭ section box click activation, pointer-specific focus, keyboard rules, and empty header summary.
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto(`${base}/en/tools/pdf-editor/`, { waitUntil: "networkidle" });
  await uploadFixtures();
  await page.getByRole("radio", { name: /One PDF per range/ }).click();
  await page.waitForSelector(".pdf-range-group");
  await page.locator(".pdf-range-group input").last().fill("1-2");
  await page.getByTestId("pdf-range-chip-bar").getByRole("button", { name: "Add range", exact: true }).click();
  await page.getByTestId("pdf-range-chip-bar").getByRole("button", { name: "Add range", exact: true }).click();
  await page.locator(".pdf-range-group input").last().fill("not-a-range");
  const pointerSections = page.locator('.pdf-range-section:not([data-testid="pdf-unassigned-section"])');
  assert.equal(await pointerSections.count(), 3);
  const pointerSectionIds = await pointerSections.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-range-section-id")));
  const emptyHeaderText = await pointerSections.nth(1).evaluate((node) => node.firstElementChild?.textContent || "");
  assert.doesNotMatch(emptyHeaderText, /Empty range/);
  assert.match(await pointerSections.nth(0).evaluate((node) => node.firstElementChild?.textContent || ""), /1-2 · 2 pages/);
  assert.match(await page.getByTestId("pdf-range-chip").nth(1).innerText(), /Empty range/);
  for (const index of [0, 1, 2]) {
    const attributes = await pointerSections.nth(index).evaluate((node) => ({ role: node.getAttribute("role"), hasTabIndex: node.hasAttribute("tabindex") }));
    assert.equal(attributes.role, null);
    assert.equal(attributes.hasTabIndex, false);
  }
  await page.evaluate(() => {
    window.__scrollCalls = 0;
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (...args) { window.__scrollCalls += 1; return original.apply(this, args); };
  });
  const focusedSection = async () => page.evaluate(() => ({
    testid: document.activeElement?.getAttribute("data-testid") || null,
    sectionId: document.activeElement?.closest(".pdf-range-section")?.getAttribute("data-range-section-id") || null,
  }));
  await pointerSections.nth(0).locator("div").first().locator("span").filter({ hasText: "1-2 · 2 pages" }).click();
  assert.equal(await pointerSections.nth(0).getAttribute("data-active"), "true");
  assert.deepEqual(await focusedSection(), { testid: "pdf-range-section-range-input", sectionId: pointerSectionIds[0] });
  assert.equal(await page.evaluate(() => window.__scrollCalls), 0);
  await pointerSections.nth(1).getByText("Empty range", { exact: true }).click();
  assert.equal(await pointerSections.nth(1).getAttribute("data-active"), "true");
  assert.deepEqual(await focusedSection(), { testid: "pdf-range-section-range-input", sectionId: pointerSectionIds[1] });
  assert.equal(await page.evaluate(() => window.__scrollCalls), 0);
  await pointerSections.nth(2).locator("em").first().click();
  assert.equal(await pointerSections.nth(2).getAttribute("data-active"), "true");
  assert.deepEqual(await focusedSection(), { testid: "pdf-range-section-range-input", sectionId: pointerSectionIds[2] });
  assert.equal(await page.evaluate(() => window.__scrollCalls), 0);
  await pointerSections.nth(0).locator(".pdf-range-section-activate").click();
  assert.equal(await page.evaluate(() => window.__scrollCalls), 0);
  assert.equal(await pointerSections.nth(0).getAttribute("data-active"), "true");
  await page.getByTestId("pdf-range-chip").nth(0).click();
  await page.waitForFunction(() => window.__scrollCalls > 0);
  assert.ok(await page.evaluate(() => window.__scrollCalls) > 0, "top range chip click must keep scrolling the target section");
  await pointerSections.nth(0).locator('[data-testid="pdf-range-save-single"]').focus();
  for (let step = 0; step < 2; step += 1) {
    await page.keyboard.press("Tab");
    const tabState = await page.evaluate(() => ({
      tag: document.activeElement?.tagName || "",
      activeId: document.querySelector('.pdf-range-section[data-active="true"]')?.getAttribute("data-range-section-id") || null,
    }));
    assert.equal(tabState.tag, "BUTTON");
    assert.equal(tabState.activeId, pointerSectionIds[0]);
  }
  const touchContext = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const touchPage = await touchContext.newPage();
  touchPage.setDefaultTimeout(60_000);
  await touchPage.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (!["http:", "https:", "blob:", "data:"].includes(url.protocol) || url.origin === new URL(base).origin) return route.continue();
    return route.abort("blockedbyclient");
  });
  await touchPage.goto(`${base}/en/tools/pdf-editor/`, { waitUntil: "networkidle" });
  await touchPage.locator('input[type="file"]').first().setInputFiles(fixtures);
  await touchPage.waitForFunction(() => document.querySelectorAll(".pdf-page-card").length === 5);
  await touchPage.locator(".pdf-mobile-output-summary").tap();
  await touchPage.locator('.pdf-output-sidebar-shell[data-open="true"] .pdf-output-workspace').waitFor({ visible: true });
  await touchPage.getByRole("radio", { name: /One PDF per range/ }).tap();
  await touchPage.waitForSelector(".pdf-range-group");
  await touchPage.locator('.pdf-range-group[data-active="true"] input').last().fill("1-2");
  await touchPage.locator(".pdf-multi-range-actions button").last().tap();
  await touchPage.locator(".pdf-multi-range-actions button").last().tap();
  await touchPage.locator('.pdf-range-group[data-active="true"] input').last().fill("not-a-range");
  await touchPage.keyboard.press("Escape");
  await touchPage.waitForFunction(() => document.querySelector(".pdf-output-sidebar-shell")?.getAttribute("data-open") !== "true");
  await touchPage.waitForFunction(() => document.querySelectorAll('.pdf-range-section:not([data-testid="pdf-unassigned-section"])').length === 3);
  const touchSections = touchPage.locator('.pdf-range-section:not([data-testid="pdf-unassigned-section"])');
  const touchSectionIds = await touchSections.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-range-section-id")));
  const touchFocus = async () => touchPage.evaluate(() => ({
    testid: document.activeElement?.getAttribute("data-testid") || null,
    sectionId: document.activeElement?.closest(".pdf-range-section")?.getAttribute("data-range-section-id") || null,
  }));
  await touchSections.nth(0).locator("div").first().locator("span").filter({ hasText: "1-2 · 2 pages" }).tap();
  assert.equal(await touchSections.nth(0).getAttribute("data-active"), "true");
  assert.equal((await touchFocus()).testid, null);
  await touchSections.nth(1).getByText("Empty range", { exact: true }).tap();
  assert.equal(await touchSections.nth(1).getAttribute("data-active"), "true");
  assert.deepEqual(await touchFocus(), { testid: "pdf-range-section-range-input", sectionId: touchSectionIds[1] });
  await touchSections.nth(2).locator("em").first().tap();
  assert.equal(await touchSections.nth(2).getAttribute("data-active"), "true");
  assert.deepEqual(await touchFocus(), { testid: "pdf-range-section-range-input", sectionId: touchSectionIds[2] });
  await touchContext.close();
  console.log("ok 14 - section clicks activate without scrolling, focus inline range input by pointer type, and empty headers drop the duplicate badge");

  // ⑮ inline range sync and committed layout hold while typing.
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto(`${base}/en/tools/pdf-editor/`, { waitUntil: "networkidle" });
  await uploadFixtures();
  await page.getByRole("radio", { name: /One PDF per range/ }).click();
  await page.waitForSelector(".pdf-range-group");
  assert.equal(await page.getByTestId("pdf-range-section-range-input").count(), 1);
  assert.equal(await page.getByTestId("pdf-range-section-range-input").first().inputValue(), "1-5");
  await page.locator(".pdf-range-group input").last().fill("1-2");
  assert.equal(await page.getByTestId("pdf-range-section-range-input").first().inputValue(), "1-2");
  await page.getByTestId("pdf-range-chip-bar").getByRole("button", { name: "Add range", exact: true }).click();
  await page.locator(".pdf-range-group input").last().fill("3-4");
  const holdSections = page.locator('.pdf-range-section:not([data-testid="pdf-unassigned-section"])');
  assert.equal(await holdSections.count(), 2);
  const sectionCardIds = (locator) => locator.locator(".pdf-page-card").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-page-id")));
  const firstHeldCards = await sectionCardIds(holdSections.nth(0));
  const secondHeldCards = await sectionCardIds(holdSections.nth(1));
  const heldUnassigned = await sectionCardIds(page.getByTestId("pdf-unassigned-section"));
  const heldSectionId = await holdSections.nth(0).getAttribute("data-range-section-id");
  const inlineSection = () => page.getByTestId("pdf-range-section-range-input").nth(0);
  await inlineSection().click();
  await page.evaluate((id) => { window.__heldSection = document.querySelector(`.pdf-range-section[data-range-section-id="${id}"]`); }, heldSectionId);
  const assertHeldLayout = async (value) => {
    assert.equal(await holdSections.count(), 2);
    assert.deepEqual(await sectionCardIds(holdSections.nth(0)), firstHeldCards);
    assert.deepEqual(await sectionCardIds(holdSections.nth(1)), secondHeldCards);
    assert.deepEqual(await sectionCardIds(page.getByTestId("pdf-unassigned-section")), heldUnassigned);
    assert.equal(await page.evaluate((id) => window.__heldSection === document.querySelector(`.pdf-range-section[data-range-section-id="${id}"]`), heldSectionId), true);
    assert.equal((await focusedSection()).testid, "pdf-range-section-range-input");
    assert.equal(await page.evaluate(() => document.activeElement?.value), value);
  };
  await inlineSection().fill("1-3");
  await page.getByText("Overlaps another range. Finish editing to switch to the all-page view.", { exact: true }).waitFor();
  assert.equal(await page.locator('.pdf-range-group[data-active="true"] input').last().inputValue(), "1-3");
  await assertHeldLayout("1-3");
  await inlineSection().fill("1-");
  assert.equal(await page.locator('.pdf-range-group[data-active="true"] input').last().inputValue(), "1-");
  await page.getByText("Overlaps another range. Finish editing to switch to the all-page view.", { exact: true }).waitFor();
  await assertHeldLayout("1-");
  await inlineSection().fill("a");
  await holdSections.nth(0).getByText("Check the format of page range 'a'.", { exact: true }).waitFor();
  const invalidHeaderText = await holdSections.nth(0).locator("div").first().innerText();
  assert.doesNotMatch(invalidHeaderText, /a · /);
  assert.equal(await holdSections.nth(0).locator("div").first().locator("span").filter({ hasText: " · " }).count(), 0);
  assert.equal(await page.locator('.pdf-range-group[data-active="true"] input').last().inputValue(), "a");
  assert.equal(await page.locator("[data-testid='pdf-output-card'] .pdf-output-action-zone [data-ui-component='primary-button']").isDisabled(), true);
  assert.equal(await holdSections.nth(0).locator('[data-testid="pdf-range-save-single"]').isDisabled(), true);
  await assertHeldLayout("a");
  await inlineSection().fill("");
  await holdSections.nth(0).getByText("Enter a page range.", { exact: true }).waitFor();
  assert.equal(await page.locator('.pdf-range-group[data-active="true"] input').last().inputValue(), "");
  assert.equal(await page.locator("[data-testid='pdf-output-card'] .pdf-output-action-zone [data-ui-component='primary-button']").isDisabled(), true);
  await assertHeldLayout("");
  await inlineSection().fill("1-3");
  await page.getByText("Overlaps another range. Finish editing to switch to the all-page view.", { exact: true }).waitFor();
  await inlineSection().press("Enter");
  await page.waitForFunction(() => document.querySelectorAll(".pdf-range-section").length === 0);
  await page.getByText("Pages included in more than one range are shown in the all-page view.").waitFor();
  assert.equal(await page.locator('.pdf-range-group[data-active="true"] input').last().inputValue(), "1-3");
  await page.locator('.pdf-range-group[data-active="true"] input').last().fill("1-2");
  await page.waitForFunction(() => document.querySelectorAll('.pdf-range-section:not([data-testid="pdf-unassigned-section"])').length === 2);
  await inlineSection().click();
  await inlineSection().fill("1");
  assert.equal(await holdSections.nth(0).locator(".pdf-page-card").count(), 1);
  assert.equal(await page.getByTestId("pdf-unassigned-section").locator(".pdf-page-card").count(), 2);
  await inlineSection().fill("1-2");
  assert.equal(await holdSections.nth(0).locator(".pdf-page-card").count(), 2);
  assert.equal(await page.getByTestId("pdf-unassigned-section").locator(".pdf-page-card").count(), 1);
  await inlineSection().fill("a");
  await holdSections.nth(0).getByText("Check the format of page range 'a'.", { exact: true }).waitFor();
  assert.equal(await holdSections.nth(0).locator(".pdf-page-card").count(), 2);
  assert.equal(await page.getByTestId("pdf-unassigned-section").locator(".pdf-page-card").count(), 1);
  await inlineSection().fill("1-2");
  assert.equal(await page.locator("[data-testid='pdf-output-card'] .pdf-output-action-zone [data-ui-component='primary-button']").isEnabled(), true);
  await inlineSection().fill("1-3");
  await page.getByText("Overlaps another range. Finish editing to switch to the all-page view.", { exact: true }).waitFor();
  assert.equal(await holdSections.count(), 2);
  await inlineSection().blur();
  await page.waitForFunction(() => document.querySelectorAll(".pdf-range-section").length === 0);
  await page.locator('.pdf-range-group[data-active="true"] input').last().fill("1-2");
  await page.waitForFunction(() => document.querySelectorAll('.pdf-range-section:not([data-testid="pdf-unassigned-section"])').length === 2);
  await inlineSection().click();
  await inlineSection().fill("1-2");
  await inlineSection().press("Enter");
  await page.waitForFunction(() => !document.querySelector('[data-testid="pdf-range-section-range-input"]:focus'));
  await page.locator('.pdf-range-group[data-active="true"] input').last().fill("1-3");
  await page.waitForFunction(() => document.querySelectorAll(".pdf-range-section").length === 0);
  console.log("ok 15 - inline range input syncs both ways and holds the committed layout during overlap and range errors");

  // ⑯ inactive section card checkbox removes its page into excluded pages without overlap.
  await page.goto(`${base}/en/tools/pdf-editor/`, { waitUntil: "networkidle" });
  await uploadFixtures();
  await page.getByRole("radio", { name: /One PDF per range/ }).click();
  await page.waitForSelector(".pdf-range-group");
  await page.locator(".pdf-range-group input").last().fill("1-2");
  await page.getByTestId("pdf-range-chip-bar").getByRole("button", { name: "Add range", exact: true }).click();
  await page.locator(".pdf-range-group input").last().fill("3-4");
  const p4Sections = page.locator('.pdf-range-section:not([data-testid="pdf-unassigned-section"])');
  const p4FirstCard = p4Sections.nth(0).locator(".pdf-page-card").first();
  const p4FirstCardId = await p4FirstCard.getAttribute("data-page-id");
  assert.equal(await p4FirstCard.locator('input[type="checkbox"]').isChecked(), true);
  assert.equal(await p4FirstCard.getAttribute("data-editing-target"), null);
  assert.equal(await p4Sections.nth(1).locator(".pdf-page-card").first().getAttribute("data-editing-target"), "true");
  await p4FirstCard.locator('input[type="checkbox"]').click();
  await page.waitForFunction((id) => Boolean(document.querySelector(`[data-testid="pdf-unassigned-section"] [data-page-id="${id}"]`)), p4FirstCardId);
  assert.equal(await p4Sections.nth(0).getAttribute("data-active"), "true");
  assert.equal(await page.locator(".pdf-range-group").nth(0).getAttribute("data-active"), "true");
  assert.equal(await page.locator(".pdf-range-group").nth(0).locator("input").last().inputValue(), "2");
  assert.equal(await p4Sections.count(), 2);
  assert.equal(await p4Sections.nth(0).locator(".pdf-page-card").count(), 1);
  assert.equal(await page.getByTestId("pdf-unassigned-section").locator(".pdf-page-card").count(), 2);
  assert.equal(await page.getByText("Pages included in more than one range are shown in the all-page view.").count(), 0);
  console.log("ok 16 - clicking a checkbox inside an inactive section activates that section and moves the page out without overlap");

  // ⑰ interactive controls inside another section do not activate it.
  await page.goto(`${base}/en/tools/pdf-editor/`, { waitUntil: "networkidle" });
  await uploadFixtures();
  await page.getByRole("radio", { name: /One PDF per range/ }).click();
  await page.waitForSelector(".pdf-range-group");
  await page.locator(".pdf-range-group input").last().fill("1-2");
  await page.getByTestId("pdf-range-chip-bar").getByRole("button", { name: "Add range", exact: true }).click();
  await page.locator(".pdf-range-group input").last().fill("3-4");
  const excludeSections = page.locator('.pdf-range-section:not([data-testid="pdf-unassigned-section"])');
  await excludeSections.nth(0).locator(".pdf-range-section-activate").click();
  assert.equal(await excludeSections.nth(0).getAttribute("data-active"), "true");
  const assertFirstRangeActive = async () => {
    assert.equal(await excludeSections.nth(0).getAttribute("data-active"), "true");
    assert.equal(await excludeSections.nth(1).getAttribute("data-active"), null);
  };
  const [rangeDownload] = await Promise.all([
    page.waitForEvent("download"),
    excludeSections.nth(1).locator('[data-testid="pdf-range-save-single"]').click(),
  ]);
  assert.match(rangeDownload.suggestedFilename(), /\.pdf$/);
  await page.waitForFunction(() => !document.querySelector(".ui-operation-progress.ui-status-running"));
  await assertFirstRangeActive();
  const secondSectionCard = excludeSections.nth(1).locator(".pdf-page-card").first();
  await secondSectionCard.locator('[data-page-action="rotate"]').click();
  await assertFirstRangeActive();
  await secondSectionCard.locator(".pdf-thumbnail-frame").click();
  await page.locator(".pdf-lightbox").waitFor({ state: "visible" });
  await assertFirstRangeActive();
  await page.locator(".pdf-lightbox-close").click();
  await page.waitForFunction(() => !document.querySelector(".pdf-lightbox"));
  await assertFirstRangeActive();
  console.log("ok 17 - save, rotate, and expand controls in another section leave the active range unchanged");

  // ⑱ Korean range copy and mobile overflow with inline range inputs.
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto(`${base}/ko/tools/pdf-editor/`, { waitUntil: "networkidle" });
  await uploadFixtures();
  await page.getByRole("radio", { name: /여러 범위별 PDF/ }).click();
  await page.waitForSelector(".pdf-range-group");
  await page.getByText("여러 범위별 PDF", { exact: true }).waitFor();
  await page.getByText("출력 구간 설정", { exact: true }).first().waitFor();
  assert.ok(await page.getByRole("button", { name: "구간 추가", exact: true }).count() >= 1);
  await page.locator(".pdf-range-group input").last().fill("1-2");
  await page.getByTestId("pdf-range-chip-bar").getByRole("button", { name: "구간 추가", exact: true }).click();
  await page.locator(".pdf-range-group input").last().fill("3-4");
  assert.equal(await page.getByTestId("pdf-range-section-range-input").first().getAttribute("aria-label"), "1번 구간 페이지 범위");
  assert.equal(await page.locator('.pdf-range-section:not([data-testid="pdf-unassigned-section"])').count(), 2);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await noHorizontalOverflow();
    const koreanOverflow = await page.evaluate(() => {
      const chipBar = document.querySelector('[data-testid="pdf-range-chip-bar"]');
      return {
        chipBar: chipBar ? chipBar.scrollWidth - chipBar.clientWidth : 0,
        sections: [...document.querySelectorAll(".pdf-range-section")].map((node) => node.scrollWidth - node.clientWidth),
      };
    });
    assert.ok(koreanOverflow.chipBar <= 1, `Korean chip bar overflows at ${width}px: ${koreanOverflow.chipBar}`);
    assert.ok(koreanOverflow.sections.every((delta) => delta <= 1), `Korean range sections overflow at ${width}px: ${koreanOverflow.sections}`);
  }
  console.log("ok 18 - Korean range copy renders and inline range section headers fit at 390px and 320px");

  // Held overlap: a single click on a range action or another inline range input must not be lost.
  await openHeldOverlap();
  assert.equal(await rangeSections.count(), 2);
  await page.getByRole("button", { name: "Create PDF ZIP", exact: true }).click();
  const heldZipLink = page.getByTestId("pdf-download");
  await heldZipLink.waitFor({ timeout: 120000 });
  await page.waitForFunction(() => document.querySelectorAll(".pdf-range-section").length === 0);
  await page.getByText("Pages included in more than one range are shown in the all-page view.").waitFor();
  const heldZipBytes = await heldZipLink.evaluate(async (link) => Array.from(new Uint8Array(await (await fetch(link.href)).arrayBuffer())));
  const heldZip = await JSZip.loadAsync(Buffer.from(heldZipBytes));
  const heldZipPdfNames = Object.keys(heldZip.files).filter((name) => name.endsWith(".pdf"));
  assert.equal(heldZipPdfNames.length, 2, "Create PDF ZIP must include both ranges on the first click");
  const heldZipPageCounts = [];
  for (const name of heldZipPdfNames) heldZipPageCounts.push((await PDFDocument.load(await heldZip.file(name).async("uint8array"))).getPageCount());
  assert.deepEqual(heldZipPageCounts.sort((left, right) => left - right), [3, 5]);
  assert.equal(await page.locator(".pdf-page-card").count(), 5);
  console.log("ok 19 - held overlap first click on Create PDF ZIP exports both ranges and switches to the standard grid");

  await openHeldOverlap();
  await rangeSections.nth(1).getByRole("button", { name: "Delete range 2", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.pdf-range-section:not([data-testid="pdf-unassigned-section"])').length === 1);
  assert.equal(await page.locator(".pdf-range-group").count(), 1);
  assert.equal(await page.getByTestId("pdf-range-section-range-input").count(), 1);
  assert.equal(await page.getByTestId("pdf-range-section-range-input").inputValue(), "1-5");
  console.log("ok 20 - held overlap first click on Delete range removes the range immediately");

  await openHeldOverlap();
  await rangeSections.nth(1).getByRole("button", { name: "Merge with previous", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll(".pdf-range-group").length === 1);
  await page.waitForFunction(() => document.querySelectorAll('.pdf-range-section:not([data-testid="pdf-unassigned-section"])').length === 1);
  assert.equal(await page.locator('.pdf-range-group[data-active="true"] input').last().inputValue(), "1-5");
  console.log("ok 21 - held overlap first click on Merge with previous merges the ranges immediately");

  await openHeldOverlap();
  const heldSaveWaiting = page.waitForEvent("download");
  await rangeSections.nth(1).locator('[data-testid="pdf-range-save-single"]').click();
  const heldSave = await heldSaveWaiting;
  assert.equal(heldSave.suggestedFilename(), "split-02.pdf");
  const heldSavePath = path.join(out, "held-overlap-split-02.pdf");
  await heldSave.saveAs(heldSavePath);
  const heldSaveBytes = await fs.readFile(heldSavePath);
  assert.equal((await PDFDocument.load(heldSaveBytes)).getPageCount(), 3);
  assert.match((await outputText(heldSaveBytes))[0], /Gamma/);
  console.log("ok 22 - held overlap first click on Save range downloads split-02.pdf immediately");

  await openHeldOverlap();
  const heldFirstInput = page.getByTestId("pdf-range-section-range-input").nth(0);
  const heldFirstSectionId = await rangeSections.nth(0).getAttribute("data-range-section-id");
  await heldFirstInput.click();
  assert.equal(await rangeSections.count(), 2);
  assert.deepEqual(await focusedSection(), { testid: "pdf-range-section-range-input", sectionId: heldFirstSectionId });
  await page.keyboard.press("Control+A");
  await page.keyboard.type("1-2");
  await page.waitForFunction(() => {
    const sections = [...document.querySelectorAll('.pdf-range-section:not([data-testid="pdf-unassigned-section"])')];
    return sections.length === 2 && sections[0].querySelectorAll(".pdf-page-card").length === 2 && sections[1].querySelectorAll(".pdf-page-card").length === 3;
  });
  assert.equal(await page.getByTestId("pdf-range-section-range-input").nth(0).inputValue(), "1-2");
  assert.equal(await page.getByTestId("pdf-range-section-range-input").nth(1).inputValue(), "3-5");

  const heldTouchContext = await browser.newContext({ viewport: { width: 1280, height: 1000 }, hasTouch: true });
  const heldTouchPage = await heldTouchContext.newPage();
  heldTouchPage.setDefaultTimeout(60_000);
  await heldTouchPage.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (!["http:", "https:", "blob:", "data:"].includes(url.protocol) || url.origin === new URL(base).origin) return route.continue();
    return route.abort("blockedbyclient");
  });
  try {
    await openHeldOverlap(heldTouchPage);
    const heldTouchSections = heldTouchPage.locator('.pdf-range-section:not([data-testid="pdf-unassigned-section"])');
    const heldTouchFirstSectionId = await heldTouchSections.nth(0).getAttribute("data-range-section-id");
    await heldTouchPage.getByTestId("pdf-range-section-range-input").nth(0).tap();
    assert.equal(await heldTouchSections.count(), 2);
    assert.deepEqual(await heldTouchPage.evaluate(() => ({
      testid: document.activeElement?.getAttribute("data-testid") || null,
      sectionId: document.activeElement?.closest(".pdf-range-section")?.getAttribute("data-range-section-id") || null,
    })), { testid: "pdf-range-section-range-input", sectionId: heldTouchFirstSectionId });
    await heldTouchPage.keyboard.press("Control+A");
    await heldTouchPage.keyboard.type("1-2");
    await heldTouchPage.waitForFunction(() => {
      const sections = [...document.querySelectorAll('.pdf-range-section:not([data-testid="pdf-unassigned-section"])')];
      return sections.length === 2 && sections[0].querySelectorAll(".pdf-page-card").length === 2 && sections[1].querySelectorAll(".pdf-page-card").length === 3;
    });
    assert.equal(await heldTouchPage.getByTestId("pdf-range-section-range-input").nth(0).inputValue(), "1-2");
    assert.equal(await heldTouchPage.getByTestId("pdf-range-section-range-input").nth(1).inputValue(), "3-5");
  } finally {
    await heldTouchContext.close();
  }
  console.log("ok 23 - held overlap first click on range 1 inline input keeps both sections and edits to 1-2 in mouse and touch contexts");

  await openHeldOverlap();
  const heldCreateButton = page.getByRole("button", { name: "Create PDF ZIP", exact: true });
  await heldCreateButton.scrollIntoViewIfNeeded();
  const heldCreateBox = await heldCreateButton.boundingBox();
  assert.ok(heldCreateBox);
  await page.mouse.move(heldCreateBox.x + heldCreateBox.width / 2, heldCreateBox.y + heldCreateBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(heldCreateBox.x + heldCreateBox.width / 2 - 180, heldCreateBox.y + heldCreateBox.height / 2 + 160, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelectorAll(".pdf-range-section").length === 0);
  await page.getByText("Pages included in more than one range are shown in the all-page view.").waitFor();
  assert.equal(await page.getByTestId("pdf-download").count(), 0);
  assert.equal(await page.locator(".ui-operation-progress.ui-status-running").count(), 0);
  assert.equal(await page.locator(".pdf-page-card").count(), 5);
  console.log("ok 24 - held overlap pointer drag off the export button does not export and exits to the standard grid");

  // ⑲ invalid or cleared inline range input must not let a card drag duplicate cards.
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto(`${base}/en/tools/pdf-editor/`, { waitUntil: "networkidle" });
  await uploadFixtures();
  await page.getByRole("radio", { name: /One PDF per range/ }).click();
  await page.waitForSelector(".pdf-range-group");
  await page.locator(".pdf-range-group input").last().fill("1-2");
  await page.getByTestId("pdf-range-chip-bar").getByRole("button", { name: "Add range", exact: true }).click();
  await page.locator(".pdf-range-group input").last().fill("3-4");
  const guardSections = page.locator('.pdf-range-section:not([data-testid="pdf-unassigned-section"])');
  const guardInlineRange = (index) => page.getByTestId("pdf-range-section-range-input").nth(index);
  assert.equal(await guardSections.count(), 2);
  assert.equal(await page.locator(".pdf-page-card").count(), 5);
  const sectionPageOrder = (locator) => locator.locator(".pdf-page-card").evaluateAll((nodes) => nodes.map((node) => `${node.querySelector(".pdf-page-source strong").textContent[0]}${node.querySelector(".pdf-page-source small").textContent.match(/\d+/)[0]}`));
  const uniqueCardCount = () => page.locator(".pdf-page-card").evaluateAll((nodes) => new Set(nodes.map((node) => node.getAttribute("data-page-id"))).size);
  for (const invalidValue of ["", "a"]) {
    await guardInlineRange(0).click();
    await guardInlineRange(0).fill(invalidValue);
    await dragPage(guardSections.nth(0).locator(".pdf-page-card").first().locator(".pdf-drag-handle"), guardSections.nth(1).locator(".pdf-page-card").first());
    assert.equal(await page.locator(".pdf-page-card").count(), 5, `dragging with inline range ${JSON.stringify(invalidValue)} must keep five cards`);
    assert.equal(await uniqueCardCount(), 5, `dragging with inline range ${JSON.stringify(invalidValue)} must not duplicate a card`);
    await guardInlineRange(0).fill("1-2");
    await page.waitForFunction(() => {
      const sections = [...document.querySelectorAll('.pdf-range-section:not([data-testid="pdf-unassigned-section"])')];
      return sections.length === 2 && sections[0].querySelectorAll(".pdf-page-card").length === 2 && sections[1].querySelectorAll(".pdf-page-card").length === 2;
    });
    assert.deepEqual(await sectionPageOrder(guardSections.nth(0)), ["A1", "A2"]);
    assert.equal(await page.locator(".pdf-page-card").count(), 5);
    assert.equal(await uniqueCardCount(), 5);
    await guardInlineRange(0).press("Enter");
    await page.waitForFunction(() => !document.querySelector('[data-testid="pdf-range-section-range-input"]:focus'));
  }
  await dragPage(guardSections.nth(0).locator(".pdf-page-card").first().locator(".pdf-drag-handle"), guardSections.nth(1).locator(".pdf-page-card").first());
  await page.waitForFunction(() => {
    const sections = [...document.querySelectorAll('.pdf-range-section:not([data-testid="pdf-unassigned-section"])')];
    return sections.length === 2 && sections[0].querySelectorAll(".pdf-page-card").length === 1 && sections[1].querySelectorAll(".pdf-page-card").length === 3;
  }, null, { timeout: 15000 });
  assert.equal(await guardSections.nth(0).locator(".pdf-page-card").count(), 1);
  assert.equal(await guardSections.nth(1).locator(".pdf-page-card").count(), 3);
  assert.equal(await page.locator(".pdf-page-card").count(), 5);
  console.log("ok 25 - dragging a card during inline range errors keeps five cards and normal cross-section drag still works");

  assert.deepEqual(errors, []);
  console.log(`1..25\n# tests 25\n# pass 25\n# fail 0\nEvidence: ${out}`);
} catch (error) {
  await page.screenshot({ path: path.join(out, "failure.png"), fullPage: true }).catch(() => {});
  console.error("Errors:", errors, "Evidence:", out);
  throw error;
} finally {
  await browser.close();
}
