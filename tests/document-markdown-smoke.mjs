import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { PDFDocument } from "pdf-lib";
import { startOwnedPreview, stopOwnedPreview } from "./helpers/owned-preview.mjs";

const repositoryRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const base = process.env.TEST_BASE_URL || "http://127.0.0.1:4187";
const fixture = path.join(import.meta.dirname, "fixtures/document-converters");
const expected = JSON.parse(await fs.readFile(path.join(fixture, "markdown-expected.json"), "utf8"));
const richExpected = JSON.parse(await fs.readFile(path.join(fixture, "rich-markdown-expected.json"), "utf8"));
let server, browser, page;
const external = [];
const errors = [];
before(async () => {
  if (!process.env.TEST_BASE_URL) {
    server = await startOwnedPreview({ repositoryRoot, port: Number(new URL(base).port) });
  }
  browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const context = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 1280, height: 900 } });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  await context.addInitScript(() => localStorage.setItem("worklazy_privacy_consent_v2", "denied"));
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin === new URL(base).origin || ["data:", "blob:"].includes(url.protocol)) return route.continue();
    external.push(url.origin); return route.abort();
  });
  page = await context.newPage();
  page.setDefaultTimeout(120000);
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", message => { if (message.type() === "error") { console.error("[browser]", message.text()); errors.push("[console] " + message.text()); } });
  await page.goto(base + "/en/tools/document-markdown");
  await page.locator("[data-tool-page='document-markdown']").waitFor();
});
after(async () => {
  try { await browser?.close(); } finally { if (server) await stopOwnedPreview(server); }
});
for (const extension of ["docx", "xlsx", "xls", "pptx", "pdf"]) {
  test(extension.toUpperCase() + " uses actual MarkItDown and matches native Python output", async () => {
    await page.locator("input[type=file]").setInputFiles(path.join(fixture, "sample." + extension));
    await page.getByRole("button", { name: "Create Markdown", exact: true }).click();
    const link = page.getByTestId("markdown-download");
    await page.waitForFunction(() => document.querySelector("[data-testid=markdown-download], [role=alert]"));
    assert.equal(await page.getByRole("alert").allTextContents().then(x => x.join(" ")), "");
    await link.waitFor();
    const markdown = await link.evaluate(async element => (await fetch(element.href)).text());
    assert.equal(markdown, expected[extension]);
    assert.equal(await link.getAttribute("download"), "sample.md");
    assert.equal(await page.locator("textarea").inputValue(), expected[extension]);
    assert.equal(await page.locator("[role=alert]").count(), 0);
  });
}
for (const extension of ["docx", "xlsx", "pdf"]) {
  test("rich " + extension + " matches unmodified native MarkItDown", async () => {
    await page.locator("input[type=file]").setInputFiles(path.join(fixture, "rich." + extension));
    await page.getByRole("button", { name: "Create Markdown", exact: true }).click();
    await page.waitForFunction(() => document.querySelector("[data-testid=markdown-download], [role=alert]"));
    assert.deepEqual(await page.getByRole("alert").allTextContents(), []);
    await page.getByTestId("markdown-download").waitFor();
    assert.equal(await page.locator("textarea").inputValue(), richExpected[extension]);
    assert.match(richExpected[extension], /한글/);
    assert.match(richExpected[extension], /42/);
  });
}
test("unsupported input and damaged DOCX cannot leave a stale successful download", async () => {
  await page.locator("input[type=file]").setInputFiles({ name: "legacy.doc", mimeType: "application/msword", buffer: Buffer.from("unsupported") });
  await page.getByRole("alert").waitFor();
  assert.equal(await page.getByTestId("markdown-download").count(), 0);
  assert.equal(await page.getByRole("button", { name: "Create Markdown", exact: true }).isDisabled(), true);
  await page.locator("input[type=file]").setInputFiles({ name: "broken.docx", mimeType: "application/octet-stream", buffer: Buffer.from("not an Office ZIP") });
  await page.getByRole("button", { name: "Create Markdown", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "could not be converted" }).waitFor();
  assert.equal(await page.getByTestId("markdown-download").count(), 0);
});
test("a PDF with no text reports the OCR limitation instead of producing an empty result", async () => {
  const pdf = await PDFDocument.create(); pdf.addPage([300, 400]);
  await page.locator("input[type=file]").setInputFiles({ name: "no-text.pdf", mimeType: "application/pdf", buffer: Buffer.from(await pdf.save()) });
  await page.getByRole("button", { name: "Create Markdown", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "No text was extracted" }).waitFor();
  assert.equal(await page.getByTestId("markdown-download").count(), 0);
});
test('encrypted OOXML is rejected before parsing or downloading another runtime', async () => {
  await page.locator('input[type=file]').setInputFiles(path.join(fixture, 'encrypted.docx'));
  await page.getByRole('button', { name: 'Create Markdown', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'Password-protected' }).waitFor();
  assert.equal(await page.getByTestId('markdown-download').count(), 0);
});
test("cancel terminates initialization and a new file can be converted", async () => {
  let held;
  const pattern = "**/vendor/markitdown/0.1.8/converters.zip";
  await page.route(pattern, route => { held = route; });
  await page.locator("input[type=file]").setInputFiles(path.join(fixture, "sample.docx"));
  await page.getByRole("button", { name: "Create Markdown", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".ui-operation-progress.ui-status-running"));
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.unroute(pattern);
  if (held) await held.abort().catch(() => {});
  assert.equal(await page.getByTestId("markdown-download").count(), 0);
  await page.locator("input[type=file]").setInputFiles(path.join(fixture, "sample.xlsx"));
  await page.getByRole("button", { name: "Create Markdown", exact: true }).click();
  await page.getByTestId("markdown-download").waitFor();
  assert.equal(await page.locator("textarea").inputValue(), expected.xlsx);
});
test("Korean mobile page remains usable and document processing makes no external request", async () => {
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("markdown-download").click()]);
  assert.equal(download.suggestedFilename(), "sample.md");
  assert.equal(await download.failure(), null);
  page = await page.context().newPage();
  page.setDefaultTimeout(120000);
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(base + "/ko/tools/document-markdown/");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Markdown 만들기", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
});
test("copy button, shortcut, metrics and safe raw/preview tabs work on the result", async () => {
  const clean = await page.context().newPage();
  clean.setDefaultTimeout(120000);
  clean.on("pageerror", error => errors.push(error.message));
  try {
    await clean.goto(base + "/en/tools/document-markdown");
    await clean.locator("input[type=file]").setInputFiles(path.join(fixture, "rich.docx"));
    await clean.getByRole("button", { name: "Create Markdown", exact: true }).click();
    await clean.getByTestId("markdown-download").waitFor();
    const markdown = await clean.locator("textarea").inputValue();
    const metrics = clean.getByTestId("markdown-metrics");
    assert.match(await metrics.textContent(), /Characters/);
    assert.match(await metrics.textContent(), /Lines/);
    assert.match(await metrics.textContent(), /Est\. LLM tokens/);
    assert.ok(await metrics.textContent().then(text => Number(text.match(/Characters:\s*([\d,]+)/)?.[1].replaceAll(",", "")) === markdown.length));
    const copy = clean.getByTestId("markdown-copy");
    assert.ok(await copy.evaluate(element => element.getBoundingClientRect().height) >= 36);
    await copy.click();
    await clean.getByText("Copied Markdown to clipboard.").waitFor();
    assert.equal(await clean.evaluate(() => navigator.clipboard.readText()), markdown);
    await clean.locator("body").click({ position: { x: 5, y: 5 } });
    await clean.keyboard.press("Control+Shift+C");
    await clean.waitForFunction(() => document.body.innerText.includes("Copied Markdown to clipboard."), undefined, { timeout: 10000 });
    const tabs = clean.getByTestId("markdown-view-tabs");
    assert.equal(await tabs.getByRole("tab").count(), 2);
    assert.equal(await tabs.getByRole("tab", { name: "Raw Markdown" }).getAttribute("aria-selected"), "true");
    await tabs.getByRole("tab", { name: "Preview" }).click();
    assert.equal(await tabs.getByRole("tab", { name: "Preview" }).getAttribute("aria-selected"), "true");
    const panel = tabs.getByRole("tabpanel");
    assert.match(await panel.textContent(), /한글/);
    assert.equal(await panel.locator("script, iframe, img").count(), 0);
    await tabs.getByRole("tab", { name: "Preview" }).press("ArrowLeft");
    assert.equal(await tabs.getByRole("tab", { name: "Raw Markdown" }).getAttribute("aria-selected"), "true");
    await tabs.getByRole("tab", { name: "Raw Markdown" }).press("End");
    assert.equal(await tabs.getByRole("tab", { name: "Preview" }).getAttribute("aria-selected"), "true");
    await tabs.getByRole("tab", { name: "Preview" }).press("Home");
    assert.equal(await tabs.getByRole("tab", { name: "Raw Markdown" }).getAttribute("aria-selected"), "true");
  } finally {
    await clean.close();
  }
});
test("Pyodide worker and converter bundle are reused across consecutive conversions", async () => {
  const clean = await page.context().newPage();
  clean.setDefaultTimeout(120000);
  let pyodideLoads = 0;
  let converterZips = 0;
  clean.on("request", request => {
    if (request.url().endsWith("/pyodide.mjs")) pyodideLoads++;
    if (request.url().endsWith("/vendor/markitdown/0.1.8/converters.zip")) converterZips++;
  });
  try {
    await clean.goto(base + "/en/tools/document-markdown");
    await clean.locator("input[type=file]").setInputFiles(path.join(fixture, "sample.docx"));
    await clean.getByRole("button", { name: "Create Markdown", exact: true }).click();
    await clean.getByTestId("markdown-download").waitFor();
    assert.equal(await clean.locator("textarea").inputValue(), expected.docx);
    await clean.locator("input[type=file]").setInputFiles(path.join(fixture, "sample.xlsx"));
    await clean.getByRole("button", { name: "Create Markdown", exact: true }).click();
    await clean.waitForFunction(previous => document.querySelector("textarea")?.value !== previous, expected.docx);
    assert.equal(await clean.locator("textarea").inputValue(), expected.xlsx);
    assert.equal(pyodideLoads, 1, "Pyodide runtime must be loaded once per pooled worker");
    assert.equal(converterZips, 1, "converters.zip must be fetched once per pooled worker");
  } finally {
    await clean.close();
  }
});

async function openClean(language = "en") {
  const clean = await page.context().newPage();
  clean.setDefaultTimeout(120000);
  clean.on("pageerror", error => errors.push(error.message));
  clean.on("console", message => { if (message.type() === "error") errors.push("[console] " + message.text()); });
  await clean.goto(base + `/${language}/tools/document-markdown`);
  await clean.locator("[data-tool-page='document-markdown']").waitFor();
  return clean;
}

test("HWPX fixture converts locally without loading Pyodide", async () => {
  const clean = await openClean("en");
  let pyodideLoads = 0;
  clean.on("request", request => { if (request.url().endsWith("/pyodide.mjs")) pyodideLoads++; });
  try {
    await clean.locator("input[type=file]").setInputFiles(path.join(fixture, "sample.hwpx"));
    await clean.getByRole("button", { name: "Create Markdown", exact: true }).click();
    await clean.getByTestId("markdown-download").waitFor();
    const markdown = await clean.locator("textarea").inputValue();
    assert.match(markdown, /한글 HWP PDF 검증 FIRST PAGE/);
    assert.equal(pyodideLoads, 0, "HWPX must not boot the Pyodide worker");
  } finally {
    await clean.close();
  }
});

test("binary HWP rich fixture extracts Korean text and GFM table without loading Pyodide", async () => {
  const clean = await openClean("en");
  let pyodideLoads = 0;
  clean.on("request", request => { if (request.url().endsWith("/pyodide.mjs")) pyodideLoads++; });
  try {
    await clean.locator("input[type=file]").setInputFiles(path.join(fixture, "rich.hwp"));
    await clean.getByRole("button", { name: "Create Markdown", exact: true }).click();
    await clean.getByTestId("markdown-download").waitFor();
    const markdown = await clean.locator("textarea").inputValue();
    for (const token of ["한글 HWP PDF 검증 FIRST PAGE", "한글 SECOND PAGE", "항목", "수량", "테스트", "42"]) {
      assert.ok(markdown.includes(token), `missing ${token} in ${markdown}`);
    }
    assert.match(markdown, /\| 항목 \| 수량 \|\n\| --- \| --- \|\n\| 테스트 \| 42 \|/);
    assert.equal(pyodideLoads, 0, "binary HWP must use the dedicated local worker");
  } finally {
    await clean.close();
  }
});

test("Try sample HWPX converts immediately, previews and copies without Pyodide", async () => {
  const clean = await openClean("en");
  let pyodideLoads = 0;
  clean.on("request", request => { if (request.url().endsWith("/pyodide.mjs")) pyodideLoads++; });
  try {
    await clean.getByTestId("markdown-sample-hwpx").click();
    await clean.getByTestId("markdown-download").waitFor();
    const markdown = await clean.locator("textarea").inputValue();
    assert.match(markdown, /^# HWPX to Markdown/);
    assert.match(markdown, /## Headings, lists and tables in one pass/);
    assert.match(markdown, /- Local conversion/);
    assert.match(markdown, /1\. Choose a file/);
    assert.match(markdown, /\| Item \\\| Detail \| Value \|/);
    assert.match(markdown, /\| First line<br>Second line \| 42 \|/);
    assert.equal(pyodideLoads, 0);
    const tabs = clean.getByTestId("markdown-view-tabs");
    await tabs.getByRole("tab", { name: "Preview" }).click();
    const panel = tabs.getByRole("tabpanel");
    await panel.getByText("HWPX to Markdown", { exact: true }).waitFor();
    assert.equal(await panel.locator("table").count(), 1);
    assert.equal(await panel.locator("th", { hasText: "Item | Detail" }).count(), 1);
    assert.equal(await panel.locator("script, iframe, img").count(), 0);
    await clean.getByTestId("markdown-copy").click();
    await clean.getByText("Copied Markdown to clipboard.").waitFor();
    assert.equal(await clean.evaluate(() => navigator.clipboard.readText()), markdown);
  } finally {
    await clean.close();
  }
});

test("mixed HWPX and DOCX batch conversion completes with two downloads", async () => {
  const clean = await openClean("en");
  try {
    await clean.locator("input[type=file]").setInputFiles([path.join(fixture, "sample.hwpx"), path.join(fixture, "sample.docx")]);
    await clean.getByTestId("conversion-batch").waitFor();
    await clean.getByRole("button", { name: "Convert queued files", exact: true }).click();
    await clean.waitForFunction(() => document.querySelectorAll("[data-testid=batch-row][data-state=running],[data-testid=batch-row][data-state=pending]").length === 0);
    assert.deepEqual(await clean.getByTestId("batch-row").evaluateAll(rows => rows.map(row => row.dataset.state)), ["success", "success"]);
    assert.equal(await clean.getByTestId("batch-download").count(), 2);
    const contents = await clean.getByTestId("batch-download").evaluateAll(async links => Promise.all(links.map(async link => (await fetch(link.href)).text())));
    assert.match(contents[0], /한글 HWP PDF 검증 FIRST PAGE/);
    assert.equal(contents[1], expected.docx);
  } finally {
    await clean.close();
  }
});

test("encrypted and damaged HWPX files show localized errors without downloads", async () => {
  const clean = await openClean("en");
  try {
    await clean.locator("input[type=file]").setInputFiles({ name: "secret.hwpx", mimeType: "application/hwp+zip", buffer: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0]) });
    await clean.getByRole("button", { name: "Create Markdown", exact: true }).click();
    await clean.getByRole("alert").filter({ hasText: "Password-protected" }).waitFor();
    assert.equal(await clean.getByTestId("markdown-download").count(), 0);
    await clean.locator("input[type=file]").setInputFiles({ name: "broken.hwpx", mimeType: "application/hwp+zip", buffer: Buffer.from("not a zip") });
    await clean.getByRole("button", { name: "Create Markdown", exact: true }).click();
    await clean.getByRole("alert").filter({ hasText: "could not be converted" }).waitFor();
    assert.equal(await clean.getByTestId("markdown-download").count(), 0);
  } finally {
    await clean.close();
  }
});

test("sample HWPX result stays within 390px mobile width with zero external requests and runtime errors", async () => {
  const clean = await openClean("ko");
  try {
    await clean.setViewportSize({ width: 390, height: 844 });
    await clean.getByTestId("markdown-sample-hwpx").waitFor();
    assert.equal(await clean.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await clean.getByTestId("markdown-sample-hwpx").click();
    await clean.getByTestId("markdown-download").waitFor();
    assert.equal(await clean.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
  } finally {
    await clean.close();
  }
});

async function clickMarkdownHandoff(targetPage, testId) {
  await targetPage.getByTestId(testId).click();
  const leave = targetPage.getByTestId("unsaved-leave");
  try {
    await leave.waitFor({ state: "visible", timeout: 1500 });
    await leave.click();
  } catch {
    // No unsaved-work confirmation dialog was required.
  }
}

test("Markdown result exposes text-tools and text-compare handoff buttons and delivers text to both", async () => {
  const enPage = await openClean("en");
  try {
    await enPage.getByTestId("markdown-sample-hwpx").click();
    await enPage.getByTestId("markdown-download").waitFor();
    const markdown = await enPage.locator("textarea").inputValue();
    const toolsBtn = enPage.getByTestId("markdown-handoff-text-tools-text");
    const compareBtn = enPage.getByTestId("markdown-handoff-text-compare-text");
    await toolsBtn.waitFor();
    await compareBtn.waitFor();
    assert.match(await toolsBtn.innerText(), /Send to text tools/);
    assert.match(await compareBtn.innerText(), /Send to text compare/);
    await clickMarkdownHandoff(enPage, "markdown-handoff-text-tools-text");
    await enPage.waitForURL("**/en/tools/text-tools");
    await enPage.waitForFunction((expectedText) => document.querySelector('[data-testid="text-tools-input"]')?.value === expectedText, markdown);
  } finally {
    await enPage.close();
  }

  const koPage = await openClean("ko");
  try {
    await koPage.getByTestId("markdown-sample-hwpx").click();
    await koPage.getByTestId("markdown-download").waitFor();
    const markdown = await koPage.locator("textarea").inputValue();
    const toolsBtn = koPage.getByTestId("markdown-handoff-text-tools-text");
    const compareBtn = koPage.getByTestId("markdown-handoff-text-compare-text");
    await toolsBtn.waitFor();
    await compareBtn.waitFor();
    assert.match(await toolsBtn.innerText(), /텍스트 도구로 보내기/);
    assert.match(await compareBtn.innerText(), /텍스트 비교로 보내기/);
    await clickMarkdownHandoff(koPage, "markdown-handoff-text-compare-text");
    await koPage.waitForURL("**/ko/tools/text-compare");
    await koPage.waitForFunction((expectedText) => document.querySelector('[data-testid="text-compare-left"]')?.value === expectedText, markdown);
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
  } finally {
    await koPage.close();
  }
});
