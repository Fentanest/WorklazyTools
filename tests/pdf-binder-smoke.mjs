import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

import { chromium } from "playwright";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNull,
  PDFRawStream,
  StandardFonts,
  decodePDFRawStream,
} from "pdf-lib";

import { startRecoveryServer } from "./recovery-server.mjs";
import { createTempOutputDir } from "./helpers/temp-output.mjs";

const outDir = createTempOutputDir({ envVar: "PDF_BINDER_EVIDENCE", prefix: "worklazy-pdf-binder-" });
const out = outDir.path;
const server = await startRecoveryServer({ root: process.env.PDF_BINDER_DIST || "dist", port: 0 });
let browser;

async function makePdf(name, labels, withExistingOutline) {
  const document = await PDFDocument.create({ updateMetadata: false });
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (const label of labels) {
    const page = document.addPage([612, 792]);
    page.drawText(label, { x: 48, y: 700, size: 28, font });
  }
  if (withExistingOutline) {
    const outlinesRef = document.context.nextRef();
    const itemRef = document.context.nextRef();
    const item = document.context.obj({
      Title: PDFHexString.fromText("기존 세부 책갈피"),
      Parent: outlinesRef,
      Dest: [document.getPage(0).ref, PDFName.of("XYZ"), PDFNull, PDFNull, PDFNull],
    });
    document.context.assign(itemRef, item);
    const root = document.context.obj({
      Type: "Outlines",
      First: itemRef,
      Last: itemRef,
      Count: 1,
    });
    document.context.assign(outlinesRef, root);
    document.catalog.set(PDFName.of("Outlines"), outlinesRef);
  }
  return { name, mimeType: "application/pdf", buffer: Buffer.from(await document.save()) };
}

function readOutlines(document) {
  const rootRaw = document.catalog.get(PDFName.of("Outlines"));
  assert.ok(rootRaw, "catalog must contain /Outlines");
  const root = document.context.lookup(rootRaw);
  assert.ok(root instanceof PDFDict);
  const items = [];
  let currentRaw = root.get(PDFName.of("First"));
  while (currentRaw) {
    const item = document.context.lookup(currentRaw);
    assert.ok(item instanceof PDFDict);
    items.push(item);
    currentRaw = item.get(PDFName.of("Next"));
  }
  return { root, items };
}

function pageContent(document, pageIndex) {
  const raw = document.getPage(pageIndex).node.get(PDFName.of("Contents"));
  assert.ok(raw);
  const resolved = document.context.lookup(raw);
  const entries = resolved instanceof PDFArray ? resolved.asArray() : [raw];
  return entries.map((entry) => {
    const stream = document.context.lookup(entry);
    assert.ok(stream instanceof PDFRawStream);
    return Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1");
  }).join("\n");
}

async function pdfText(bytes) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes) });
  try {
    const document = await task.promise;
    const texts = [];
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const content = await (await document.getPage(pageNumber)).getTextContent();
      texts.push(content.items.map((item) => item.str ?? "").join(" "));
    }
    return texts;
  } finally {
    await task.destroy();
  }
}

const firstPdf = await makePdf("01_갑제1호증_계약서.pdf", ["A1", "A2"], false);
const secondPdf = await makePdf("02_부록_산출내역.pdf", ["B1", "B2", "B3"], true);

const waitReady = (page) => page.waitForFunction(() => {
  const panel = document.querySelector("[data-testid='pdf-finish-ready']");
  return panel?.getAttribute("data-preflight-status") === "ready"
    && !panel.querySelector("[data-testid='pdf-finish-preflight-error']");
});

const finishAction = (page) => page.locator("[data-testid='pdf-finish-ready'] [data-ui-component='primary-button']");

try {
  browser = await chromium.launch({
    executablePath: process.env.CHROME_EXECUTABLE || "/usr/bin/google-chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, locale: "ko-KR", serviceWorkers: "block" });
  await context.addInitScript(() => localStorage.setItem("worklazy_privacy_consent_v2", "denied"));
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (!["http:", "https:", "blob:", "data:"].includes(url.protocol) || url.origin === new URL(server.url).origin) return route.continue();
    return route.abort("blockedbyclient");
  });

  await page.goto(`${server.url}/ko/tools/pdf-editor/`, { waitUntil: "networkidle" });
  await page.locator('input[type="file"]').first().setInputFiles([firstPdf, secondPdf]);
  await page.waitForFunction(() => document.querySelectorAll(".pdf-page-card").length === 5);

  const dividers = page.locator('[data-testid="pdf-file-divider"]');
  assert.equal(await dividers.count(), 2, "each source file must show a divider bar at its first page");
  const dividerTexts = await dividers.allTextContents();
  assert.match(dividerTexts[0], /01_갑제1호증_계약서\.pdf/);
  assert.match(dividerTexts[1], /02_부록_산출내역\.pdf/);
  assert.equal(await page.locator('.pdf-page-card').first().locator('[data-testid="pdf-file-divider"]').count(), 1);

  const existingNotice = page.locator('[data-testid="pdf-organize-existing-outlines-notice"]');
  await existingNotice.waitFor();
  assert.equal(
    (await existingNotice.innerText()).trim(),
    "원본 파일의 세부 책갈피는 옮겨지지 않으며 파일별 새 목차로 만들어집니다",
  );

  const bookmarkToggle = page.locator('[data-testid="pdf-organize-bookmarks-toggle"]');
  assert.equal(await bookmarkToggle.isChecked(), true, "file bookmarks default on for multiple files");
  assert.equal(await page.locator('[data-testid="pdf-organize-bookmark-pagemode"]').isChecked(), true);
  const bookmarkInputs = page.locator('[data-testid="pdf-organize-bookmark-title"]');
  assert.equal(await bookmarkInputs.count(), 2);
  assert.equal(await bookmarkInputs.nth(0).inputValue(), "01_갑제1호증_계약서");
  assert.equal(await bookmarkInputs.nth(1).inputValue(), "02_부록_산출내역");
  await bookmarkInputs.nth(0).fill("01_갑제1호증_수정");

  const a4Toggle = page.locator('[data-testid="pdf-organize-a4-toggle"]');
  assert.equal(await a4Toggle.isChecked(), false, "A4 fitting defaults off");
  await a4Toggle.check();
  const a4Notice = page.locator('[data-testid="pdf-organize-a4-notice"]');
  await a4Notice.waitFor();
  assert.equal(
    (await a4Notice.innerText()).trim(),
    "비규격 쪽을 A4에 맞추면 해당 쪽의 링크·입력 양식이 일반 페이지로 평탄화됩니다",
  );
  assert.equal(await page.locator('[data-testid="pdf-organize-a4-landscape"] input[value="keep-landscape"]').isChecked(), true);

  const createButton = page.locator("[data-testid='pdf-output-card'] .pdf-output-action-zone [data-ui-component='primary-button']");
  await createButton.click();
  const mergedDownloadLink = page.locator("[data-testid='pdf-download']");
  await mergedDownloadLink.waitFor({ timeout: 120000 });
  const [mergedDownload] = await Promise.all([page.waitForEvent("download"), mergedDownloadLink.click()]);
  const mergedPath = path.join(out, "merged-binder.pdf");
  await mergedDownload.saveAs(mergedPath);
  const mergedBytes = await fs.readFile(mergedPath);
  const merged = await PDFDocument.load(mergedBytes, { updateMetadata: false });
  assert.equal(merged.getPageCount(), 5);
  for (const mergedPage of merged.getPages()) {
    assert.ok(Math.abs(mergedPage.getWidth() - 595.28) <= 0.1, `page width ${mergedPage.getWidth()} is not portrait A4`);
    assert.ok(Math.abs(mergedPage.getHeight() - 841.89) <= 0.1, `page height ${mergedPage.getHeight()} is not portrait A4`);
  }
  const { root: outlineRoot, items: outlineItems } = readOutlines(merged);
  assert.equal((outlineRoot.get(PDFName.of("Count"))).asNumber(), 2);
  assert.equal(outlineItems.length, 2);
  const outlineTitles = outlineItems.map((item) => {
    const title = item.get(PDFName.of("Title"));
    assert.ok(title instanceof PDFHexString);
    assert.ok(title.asString().toUpperCase().startsWith("FEFF"), "outline title must be stored as UTF-16BE hex");
    return title.decodeText();
  });
  assert.deepEqual(outlineTitles, ["01_갑제1호증_수정", "02_부록_산출내역"]);
  const firstDestination = merged.context.lookup(outlineItems[0].get(PDFName.of("Dest")));
  const secondDestination = merged.context.lookup(outlineItems[1].get(PDFName.of("Dest")));
  assert.ok(firstDestination instanceof PDFArray && secondDestination instanceof PDFArray);
  assert.equal(firstDestination.get(0).toString(), merged.getPage(0).ref.toString());
  assert.equal(secondDestination.get(0).toString(), merged.getPage(2).ref.toString());
  assert.equal(merged.catalog.get(PDFName.of("PageMode"))?.toString(), "/UseOutlines");

  const continueButton = page.locator('[data-testid="pdf-organize-continue-page-numbers"]');
  await continueButton.click();
  await page.locator("[data-testid='pdf-finish-ready'][data-pdf-finish-tab='page-numbers']").waitFor({ timeout: 60000 });
  assert.ok(new URL(page.url()).pathname.includes("/tools/pdf-editor/finish"), "continue action must open the finish route");
  await waitReady(page);
  const template = page.locator("[data-testid='pdf-finish-template']");
  await page.waitForFunction(() => document.querySelector("[data-testid='pdf-finish-template']")?.value === "- {page} / {pages} -");
  assert.equal(await template.inputValue(), "- {page} / {pages} -");
  assert.equal(await page.locator('[data-testid="pdf-finish-include-page-numbers"]').isChecked(), true);

  const maskWarning = page.locator('[data-testid="pdf-finish-bottom-mask-warning"]');
  assert.equal(
    (await maskWarning.innerText()).trim(),
    "인쇄·열람용 덮기입니다 — 흰 사각형 아래의 기존 글자 데이터는 파일 안에 남습니다. 민감 정보를 완전히 제거하려면 '개인정보 가리기' 도구를 쓰세요.",
  );
  assert.equal(await maskWarning.isVisible(), true);

  const action = finishAction(page);
  await page.locator('[data-testid="pdf-finish-bottom-mask"] [role="switch"]').click();
  await page.locator('[data-testid="pdf-finish-bottom-mask-value"]').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="pdf-finish-bottom-mask-preview"]').length === 3);
  const previewPages = await page.locator('[data-testid="pdf-finish-bottom-mask-preview"]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-mask-page")));
  assert.deepEqual(previewPages, ["1", "3", "5"]);
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="pdf-finish-bottom-mask-previews"] [data-testid="pdf-finish-mask-preview-rect"]').length === 3);
  assert.equal(await action.isDisabled(), true, "mask execution must stay locked until the previews are confirmed");
  const confirm = page.locator('[data-testid="pdf-finish-bottom-mask-confirm"]');
  assert.equal(await confirm.isChecked(), false);
  await waitReady(page);
  await confirm.check();
  await page.waitForFunction(() => {
    const button = document.querySelector("[data-testid='pdf-finish-ready'] [data-ui-component='primary-button']");
    return button instanceof HTMLButtonElement && !button.disabled;
  });

  const maskValue = page.locator('[data-testid="pdf-finish-bottom-mask-value"]');
  await maskValue.fill("5");
  await page.waitForFunction(() => {
    const confirmBox = document.querySelector('[data-testid="pdf-finish-bottom-mask-confirm"]');
    const button = document.querySelector("[data-testid='pdf-finish-ready'] [data-ui-component='primary-button']");
    return confirmBox instanceof HTMLInputElement && !confirmBox.checked && button instanceof HTMLButtonElement && button.disabled;
  });
  await maskValue.fill("4");
  await waitReady(page);
  await confirm.check();
  await page.waitForFunction(() => {
    const button = document.querySelector("[data-testid='pdf-finish-ready'] [data-ui-component='primary-button']");
    return button instanceof HTMLButtonElement && !button.disabled;
  });

  const maskUnit = page.locator('[data-testid="pdf-finish-bottom-mask-unit"]');
  await maskUnit.selectOption("pt");
  await page.waitForFunction(() => {
    const confirmBox = document.querySelector('[data-testid="pdf-finish-bottom-mask-confirm"]');
    const button = document.querySelector("[data-testid='pdf-finish-ready'] [data-ui-component='primary-button']");
    return confirmBox instanceof HTMLInputElement && !confirmBox.checked && button instanceof HTMLButtonElement && button.disabled;
  });
  await maskValue.fill("12");
  await waitReady(page);
  await confirm.check();
  await page.waitForFunction(() => {
    const button = document.querySelector("[data-testid='pdf-finish-ready'] [data-ui-component='primary-button']");
    return button instanceof HTMLButtonElement && !button.disabled;
  });
  await maskUnit.selectOption("percent");
  await maskValue.fill("4");
  await waitReady(page);
  await page.waitForFunction(() => {
    const confirmBox = document.querySelector('[data-testid="pdf-finish-bottom-mask-confirm"]');
    return confirmBox instanceof HTMLInputElement && !confirmBox.checked;
  });
  assert.equal(await action.isDisabled(), true, "changing the unit must reset the preview confirmation");
  await confirm.check();
  await page.waitForFunction(() => {
    const button = document.querySelector("[data-testid='pdf-finish-ready'] [data-ui-component='primary-button']");
    return button instanceof HTMLButtonElement && !button.disabled;
  });

  await action.click();
  const finalLink = page.locator("[data-testid='pdf-finish-ready'] [data-testid='pdf-download']");
  await finalLink.waitFor({ timeout: 120000 });
  const [finalDownload] = await Promise.all([page.waitForEvent("download"), finalLink.click()]);
  const finalPath = path.join(out, "finished-binder.pdf");
  await finalDownload.saveAs(finalPath);
  const finalBytes = await fs.readFile(finalPath);
  const finished = await PDFDocument.load(finalBytes, { updateMetadata: false });
  assert.equal(finished.getPageCount(), 5);
  for (let pageIndex = 0; pageIndex < finished.getPageCount(); pageIndex += 1) {
    const content = pageContent(finished, pageIndex);
    const colorIndex = content.indexOf("1 1 1 rg");
    assert.ok(colorIndex >= 0, `page ${pageIndex + 1} must draw the white bottom mask`);
    const pathIndex = content.indexOf(" m", colorIndex);
    const fillIndex = content.indexOf("\nf", pathIndex);
    const textIndex = content.indexOf("BT");
    assert.ok(pathIndex > colorIndex && fillIndex > pathIndex && textIndex > fillIndex, `page ${pageIndex + 1} must draw the page number after the mask`);
  }
  const finalText = await pdfText(finalBytes);
  assert.match(finalText[0], /-\s*1\s*\/\s*5\s*-/u);
  assert.match(finalText[4], /-\s*5\s*\/\s*5\s*-/u);
  assert.equal(await page.locator("[data-route-error]").count(), 0);
  assert.deepEqual(pageErrors, []);
  console.log("pdf-binder-smoke ok: divider bands, existing outline notice, Korean UTF-16BE outlines + /UseOutlines, A4 fit, finish handoff preset, required 3-page mask preview gate and final masked PDF.");
  await context.close();
} finally {
  await browser?.close();
  await server.close();
  await outDir.cleanup();
}
