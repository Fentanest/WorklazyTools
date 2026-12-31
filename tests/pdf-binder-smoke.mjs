import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

import { chromium } from "playwright";
import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNull,
  PDFNumber,
  PDFRawStream,
  PDFString,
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

async function makeSizedPdf(name, labels, width, height) {
  const document = await PDFDocument.create({ updateMetadata: false });
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (const label of labels) {
    const page = document.addPage([width, height]);
    page.drawText(label, { x: 48, y: Math.max(48, height - 92), size: 28, font });
  }
  return { name, mimeType: "application/pdf", buffer: Buffer.from(await document.save()) };
}

async function makeLetterFormAnnotPdf(name) {
  const document = await PDFDocument.create({ updateMetadata: false });
  const font = await document.embedFont(StandardFonts.Helvetica);
  const page = document.addPage([612, 792]);
  const form = document.getForm();

  const textField = form.createTextField("applicantName");
  textField.addToPage(page, { x: 60, y: 650, width: 220, height: 32, borderWidth: 0 });
  textField.setText("FILLED-VALUE-KIM");

  const checkBox = form.createCheckBox("applicantAgree");
  checkBox.addToPage(page, { x: 60, y: 560, width: 36, height: 36, borderWidth: 0 });
  checkBox.check();

  const shownField = form.createTextField("applicantShown");
  shownField.addToPage(page, { x: 60, y: 460, width: 220, height: 32, borderWidth: 0 });
  shownField.setText("SHOWN");

  const hiddenField = form.createTextField("applicantHidden");
  hiddenField.addToPage(page, { x: 60, y: 400, width: 220, height: 32, borderWidth: 0 });
  hiddenField.setText("HIDDENFIELD");
  hiddenField.updateAppearances(font);
  hiddenField.acroField.getWidgets()[0].dict.set(PDFName.of("F"), PDFNumber.of(2));

  const koreanField = form.createTextField("applicantKoreanName");
  koreanField.addToPage(page, { x: 60, y: 340, width: 220, height: 32, borderWidth: 0 });
  koreanField.setText("홍길동");
  koreanField.acroField.getWidgets()[0].dict.delete(PDFName.of("AP"));

  const thaiField = form.createTextField("applicantThaiPreserved");
  thaiField.addToPage(page, { x: 60, y: 280, width: 220, height: 32, borderWidth: 0 });
  thaiField.acroField.dict.set(PDFName.of("V"), PDFHexString.fromText("สมชาย"));
  const thaiApStream = document.context.flateStream(
    "BT /F1 12 Tf 4 10 Td (THAI-ORIGINAL-AP-PRESERVED) Tj ET",
    {
      Type: "XObject",
      Subtype: "Form",
      BBox: [0, 0, 220, 32],
      Matrix: [1, 0, 0, 1, 0, 0],
      Resources: { Font: { F1: font.ref } },
    },
  );
  thaiField.acroField.getWidgets()[0].dict.set(
    PDFName.of("AP"),
    document.context.obj({ N: document.context.register(thaiApStream) }),
  );

  const regionDropdown = form.createDropdown("applicantRegionCode");
  regionDropdown.addToPage(page, { x: 60, y: 220, width: 220, height: 32, borderWidth: 0 });
  regionDropdown.acroField.dict.set(
    PDFName.of("Opt"),
    document.context.obj([
      [PDFHexString.fromText("11"), PDFHexString.fromText("서울특별시")],
      [PDFHexString.fromText("26"), PDFHexString.fromText("부산광역시")],
    ]),
  );
  regionDropdown.acroField.dict.set(PDFName.of("V"), PDFString.of("11"));
  regionDropdown.acroField.getWidgets()[0].dict.delete(PDFName.of("AP"));

  form.acroForm.dict.set(PDFName.of("NeedAppearances"), PDFBool.True);

  const stampStream = document.context.flateStream(
    "q 0.88 0.12 0.12 rg 0 0 160 50 re f Q",
    {
      Type: "XObject",
      Subtype: "Form",
      BBox: [0, 0, 160, 50],
      Matrix: [1, 0, 0, 1, 0, 0],
      Resources: { Font: { F1: font.ref } },
    },
  );
  const stampAnnot = document.context.obj({
    Type: "Annot",
    Subtype: "Stamp",
    Rect: [320, 560, 480, 610],
    F: 4,
    AP: { N: document.context.register(stampStream) },
  });
  page.node.lookup(PDFName.of("Annots"), PDFArray).push(document.context.register(stampAnnot));

  const formOnlyPage = document.addPage([612, 792]);
  const formOnlyField = form.createTextField("formOnlyField");
  formOnlyField.addToPage(formOnlyPage, { x: 60, y: 650, width: 220, height: 32, borderWidth: 0 });
  formOnlyField.setText("FORM-ONLY-E2E-KIM");

  return { name, mimeType: "application/pdf", buffer: Buffer.from(await document.save({ updateFieldAppearances: false })) };
}

async function makeUnsupportedNoApLetterPdf(name) {
  const document = await PDFDocument.create({ updateMetadata: false });
  const page = document.addPage([612, 792]);
  const form = document.getForm();
  const unsupportedField = form.createTextField("unsupportedChineseField");
  unsupportedField.addToPage(page, { x: 60, y: 650, width: 220, height: 32, borderWidth: 0 });
  unsupportedField.setText("张伟");
  unsupportedField.acroField.getWidgets()[0].dict.delete(PDFName.of("AP"));
  form.acroForm.dict.set(PDFName.of("NeedAppearances"), PDFBool.True);
  return { name, mimeType: "application/pdf", buffer: Buffer.from(await document.save({ updateFieldAppearances: false })) };
}

const firstPdf = await makePdf("01_갑제1호증_계약서.pdf", ["A1", "A2"], false);
const secondPdf = await makePdf("02_부록_산출내역.pdf", ["B1", "B2", "B3"], true);
const letterFormPdf = await makeLetterFormAnnotPdf("03_양식_주석_레터.pdf");
const unsupportedLetterFormPdf = await makeUnsupportedNoApLetterPdf("04_미지원_무외형_레터.pdf");
const batchThreePagePdf = await makeSizedPdf("01_본문_3쪽.pdf", ["P1", "P2", "P3"], 595.28, 841.89);
const batchFiveLandscapePdf = await makeSizedPdf("02_별첨_가로5쪽.pdf", ["L1", "L2", "L3", "L4", "L5"], 841.89, 595.28);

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

  // Letter AcroForm + checkbox + visible Stamp annotation fitted to A4
  const formFitPage = await context.newPage();
  formFitPage.setDefaultTimeout(60_000);
  formFitPage.on("pageerror", (error) => pageErrors.push(error.message));
  await formFitPage.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (!["http:", "https:", "blob:", "data:"].includes(url.protocol) || url.origin === new URL(server.url).origin) return route.continue();
    return route.abort("blockedbyclient");
  });
  await formFitPage.goto(`${server.url}/ko/tools/pdf-editor/`, { waitUntil: "networkidle" });
  await formFitPage.locator('input[type="file"]').first().setInputFiles([letterFormPdf]);
  await formFitPage.waitForFunction(() => document.querySelectorAll(".pdf-page-card").length === 2);
  await formFitPage.locator('[data-testid="pdf-organize-a4-toggle"]').check();
  await formFitPage.locator("[data-testid='pdf-output-card'] .pdf-output-action-zone [data-ui-component='primary-button']").click();
  const fittedFormDownloadLink = formFitPage.locator("[data-testid='pdf-download']");
  await fittedFormDownloadLink.waitFor({ timeout: 120000 });
  const [fittedFormDownload] = await Promise.all([formFitPage.waitForEvent("download"), fittedFormDownloadLink.click()]);
  const fittedFormPath = path.join(out, "form-annot-a4.pdf");
  await fittedFormDownload.saveAs(fittedFormPath);
  const fittedFormBytes = await fs.readFile(fittedFormPath);
  const fittedFormDoc = await PDFDocument.load(fittedFormBytes, { updateMetadata: false });
  assert.equal(fittedFormDoc.getPageCount(), 2);
  for (const fitted of fittedFormDoc.getPages()) {
    assert.ok(Math.abs(fitted.getWidth() - 595.28) <= 0.1);
    assert.ok(Math.abs(fitted.getHeight() - 841.89) <= 0.1);
  }
  const fittedFormTexts = await pdfText(fittedFormBytes);
  assert.match(fittedFormTexts[0], /FILLED-VALUE-KIM/);
  assert.match(fittedFormTexts[0], /\bSHOWN\b/);
  assert.match(fittedFormTexts[0], /홍길동/);
  assert.match(fittedFormTexts[0], /THAI-ORIGINAL-AP-PRESERVED/);
  assert.match(fittedFormTexts[0], /서울특별시/);
  assert.doesNotMatch(fittedFormTexts[0], /\b11\b/);
  assert.doesNotMatch(fittedFormTexts[0], /HIDDENFIELD/);
  assert.match(fittedFormTexts[1], /FORM-ONLY-E2E-KIM/);

  await formFitPage.goto(`${server.url}/ko/tools/pdf-editor/page-numbers/`, { waitUntil: "networkidle" });
  await formFitPage.locator("[data-testid='pdf-finish-ready'] input[type='file']").setInputFiles({
    name: "form-annot-a4.pdf",
    mimeType: "application/pdf",
    buffer: fittedFormBytes,
  });
  await formFitPage.waitForFunction(() => document.querySelector("[data-testid='pdf-finish-preview']")?.getAttribute("data-preview-status") === "ready");
  const pixelStats = await formFitPage.locator("[data-testid='pdf-finish-preview'] canvas").evaluate((canvas) => {
    if (!(canvas instanceof HTMLCanvasElement)) throw new Error("missing preview canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("missing 2d context");
    const countRegion = (x0Ratio, y0Ratio, x1Ratio, y1Ratio, predicate) => {
      const x0 = Math.max(0, Math.floor(canvas.width * x0Ratio));
      const y0 = Math.max(0, Math.floor(canvas.height * y0Ratio));
      const w = Math.max(1, Math.ceil(canvas.width * (x1Ratio - x0Ratio)));
      const h = Math.max(1, Math.ceil(canvas.height * (y1Ratio - y0Ratio)));
      const { data } = ctx.getImageData(x0, y0, w, h);
      let count = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (predicate(data[i], data[i + 1], data[i + 2])) count += 1;
      }
      return count;
    };
    const isDarkInk = (r, g, b) => r < 220 && g < 220 && b < 220;
    const isRedStamp = (r, g, b) => r > 180 && g < 90 && b < 90;
    return {
      textPixels: countRegion(0.098, 0.168, 0.457, 0.208, isDarkInk),
      checkPixels: countRegion(0.105, 0.273, 0.150, 0.306, isDarkInk),
      stampPixels: countRegion(0.530, 0.255, 0.780, 0.308, isRedStamp),
    };
  });
  assert.ok(pixelStats.textPixels > 10, `expected baked text field pixels > 10, got ${pixelStats.textPixels}`);
  assert.ok(pixelStats.checkPixels > 5, `expected baked checkbox checkmark pixels > 5, got ${pixelStats.checkPixels}`);
  assert.ok(pixelStats.stampPixels > 50, `expected baked visible stamp pixels > 50, got ${pixelStats.stampPixels}`);
  await formFitPage.close();

  const unsupportedFormPage = await context.newPage();
  unsupportedFormPage.setDefaultTimeout(60_000);
  unsupportedFormPage.on("pageerror", (error) => pageErrors.push(error.message));
  await unsupportedFormPage.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (!["http:", "https:", "blob:", "data:"].includes(url.protocol) || url.origin === new URL(server.url).origin) return route.continue();
    return route.abort("blockedbyclient");
  });
  await unsupportedFormPage.goto(`${server.url}/ko/tools/pdf-editor/`, { waitUntil: "networkidle" });
  await unsupportedFormPage.locator('input[type="file"]').first().setInputFiles([unsupportedLetterFormPdf]);
  await unsupportedFormPage.waitForFunction(() => document.querySelectorAll(".pdf-page-card").length === 1);
  await unsupportedFormPage.locator('[data-testid="pdf-organize-a4-toggle"]').check();
  await unsupportedFormPage.locator("[data-testid='pdf-output-card'] .pdf-output-action-zone [data-ui-component='primary-button']").click();
  const unsupportedError = unsupportedFormPage.locator('[data-testid="pdf-error"]');
  await unsupportedError.waitFor({ state: "visible", timeout: 60_000 });
  assert.match(await unsupportedError.innerText(), /1쪽/);
  assert.equal(await unsupportedFormPage.locator('[data-testid="pdf-download"]').count(), 0);
  await unsupportedFormPage.close();

  const compressedPage = await context.newPage();
  compressedPage.setDefaultTimeout(60_000);
  compressedPage.on("pageerror", (error) => pageErrors.push(error.message));
  await compressedPage.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (!["http:", "https:", "blob:", "data:"].includes(url.protocol) || url.origin === new URL(server.url).origin) return route.continue();
    return route.abort("blockedbyclient");
  });
  await compressedPage.goto(`${server.url}/ko/tools/pdf-editor/`, { waitUntil: "networkidle" });
  await compressedPage.locator('input[type="file"]').first().setInputFiles([firstPdf, secondPdf]);
  await compressedPage.waitForFunction(() => document.querySelectorAll(".pdf-page-card").length === 5);
  assert.equal(await compressedPage.locator('[data-testid="pdf-organize-bookmarks-toggle"]').isChecked(), true);
  assert.equal(await compressedPage.locator('[data-testid="pdf-organize-bookmark-pagemode"]').isChecked(), true);
  await compressedPage.locator('[data-testid="pdf-organize-bookmark-title"]').nth(0).fill("01_압축병합_갑호증");
  await compressedPage.locator('[data-testid="pdf-organize-a4-toggle"]').check();
  const compressionSwitch = compressedPage.getByRole("switch", { name: "이미지 기반 압축" });
  await compressionSwitch.click();
  assert.equal(await compressionSwitch.getAttribute("aria-checked"), "true");
  await compressedPage.locator("[data-testid='pdf-output-card'] .pdf-output-action-zone [data-ui-component='primary-button']").click();
  const compressedDownloadLink = compressedPage.locator("[data-testid='pdf-download']");
  await compressedDownloadLink.waitFor({ timeout: 120000 });
  const [compressedDownload] = await Promise.all([compressedPage.waitForEvent("download"), compressedDownloadLink.click()]);
  const compressedBinderPath = path.join(out, "compressed-binder.pdf");
  await compressedDownload.saveAs(compressedBinderPath);
  const compressedBytes = await fs.readFile(compressedBinderPath);
  const compressedDoc = await PDFDocument.load(compressedBytes, { updateMetadata: false });
  assert.equal(compressedDoc.getPageCount(), 5);
  for (const compressedMergedPage of compressedDoc.getPages()) {
    assert.ok(Math.abs(compressedMergedPage.getWidth() - 595.28) <= 0.1, `compressed page width ${compressedMergedPage.getWidth()} is not portrait A4`);
    assert.ok(Math.abs(compressedMergedPage.getHeight() - 841.89) <= 0.1, `compressed page height ${compressedMergedPage.getHeight()} is not portrait A4`);
  }
  const { root: compressedOutlineRoot, items: compressedOutlineItems } = readOutlines(compressedDoc);
  assert.equal(compressedOutlineRoot.get(PDFName.of("Count")).asNumber(), 2);
  assert.deepEqual(
    compressedOutlineItems.map((item) => item.get(PDFName.of("Title")).decodeText()),
    ["01_압축병합_갑호증", "02_부록_산출내역"],
  );
  assert.equal(compressedDoc.catalog.get(PDFName.of("PageMode"))?.toString(), "/UseOutlines");
  await compressedPage.close();

  const batchMaskPage = await context.newPage();
  batchMaskPage.setDefaultTimeout(60_000);
  batchMaskPage.on("pageerror", (error) => pageErrors.push(error.message));
  await batchMaskPage.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (!["http:", "https:", "blob:", "data:"].includes(url.protocol) || url.origin === new URL(server.url).origin) return route.continue();
    return route.abort("blockedbyclient");
  });
  await batchMaskPage.goto(`${server.url}/ko/tools/pdf-editor/page-numbers/`, { waitUntil: "networkidle" });
  await batchMaskPage.locator("[data-testid='pdf-finish-ready'] input[type='file']").setInputFiles([batchThreePagePdf, batchFiveLandscapePdf]);
  await waitReady(batchMaskPage);
  await batchMaskPage.locator('[data-testid="pdf-finish-bottom-mask"] [role="switch"]').click();
  await batchMaskPage.locator('[data-testid="pdf-finish-bottom-mask-value"]').waitFor();
  await batchMaskPage.waitForFunction(() => document.querySelectorAll('[data-testid="pdf-finish-bottom-mask-preview"]').length === 6);

  const fileHeaders = await batchMaskPage.locator('[data-testid="pdf-finish-bottom-mask-file-header"]').allTextContents();
  assert.deepEqual(fileHeaders.map((text) => text.trim()), ["01_본문_3쪽.pdf", "02_별첨_가로5쪽.pdf"]);

  const previewMeta = await batchMaskPage.locator('[data-testid="pdf-finish-bottom-mask-preview"]').evaluateAll((nodes) =>
    nodes.map((node) => ({
      file: node.getAttribute("data-mask-file"),
      page: node.getAttribute("data-mask-page"),
    })),
  );
  assert.deepEqual(previewMeta, [
    { file: "01_본문_3쪽.pdf", page: "1" },
    { file: "01_본문_3쪽.pdf", page: "2" },
    { file: "01_본문_3쪽.pdf", page: "3" },
    { file: "02_별첨_가로5쪽.pdf", page: "1" },
    { file: "02_별첨_가로5쪽.pdf", page: "2" },
    { file: "02_별첨_가로5쪽.pdf", page: "3" },
  ]);

  await batchMaskPage.waitForFunction(() => {
    const pages = [...document.querySelectorAll('[data-testid="pdf-finish-bottom-mask-page"]')];
    const rects = document.querySelectorAll('[data-testid="pdf-finish-bottom-mask-previews"] [data-testid="pdf-finish-mask-preview-rect"]');
    const confirmInput = document.querySelector('[data-testid="pdf-finish-bottom-mask-confirm"]');
    return pages.length === 6
      && rects.length === 6
      && pages.every((el) => {
        const canvas = el.querySelector("canvas");
        return el.getAttribute("data-preview-status") === "ready" && canvas instanceof HTMLCanvasElement && canvas.width > 0 && canvas.height > 0;
      })
      && confirmInput instanceof HTMLInputElement
      && !confirmInput.disabled;
  });

  const batchConfirm = batchMaskPage.locator('[data-testid="pdf-finish-bottom-mask-confirm"]');
  const batchAction = finishAction(batchMaskPage);
  assert.equal(await batchAction.isDisabled(), true);
  await batchConfirm.check();
  await batchMaskPage.waitForFunction(() => {
    const button = document.querySelector("[data-testid='pdf-finish-ready'] [data-ui-component='primary-button']");
    return button instanceof HTMLButtonElement && !button.disabled;
  });

  await batchMaskPage.locator('[data-testid="pdf-finish-bottom-mask-value"]').fill("6");
  await batchMaskPage.waitForFunction(() => {
    const confirmBox = document.querySelector('[data-testid="pdf-finish-bottom-mask-confirm"]');
    const button = document.querySelector("[data-testid='pdf-finish-ready'] [data-ui-component='primary-button']");
    return confirmBox instanceof HTMLInputElement && !confirmBox.checked && button instanceof HTMLButtonElement && button.disabled;
  });
  await waitReady(batchMaskPage);
  await batchConfirm.check();
  await batchMaskPage.waitForFunction(() => {
    const button = document.querySelector("[data-testid='pdf-finish-ready'] [data-ui-component='primary-button']");
    return button instanceof HTMLButtonElement && !button.disabled;
  });

  await batchMaskPage.locator("[data-ui-component='file-list'] li").nth(1).locator("button").click();
  await batchMaskPage.waitForFunction(() => {
    const confirmBox = document.querySelector('[data-testid="pdf-finish-bottom-mask-confirm"]');
    const previews = document.querySelectorAll('[data-testid="pdf-finish-bottom-mask-preview"]');
    const headers = document.querySelectorAll('[data-testid="pdf-finish-bottom-mask-file-header"]');
    const button = document.querySelector("[data-testid='pdf-finish-ready'] [data-ui-component='primary-button']");
    return confirmBox instanceof HTMLInputElement
      && !confirmBox.checked
      && previews.length === 3
      && headers.length === 0
      && button instanceof HTMLButtonElement
      && button.disabled;
  });
  await batchMaskPage.close();
  assert.deepEqual(pageErrors, []);
  console.log("pdf-binder-smoke ok: divider bands, existing outline notice, Korean UTF-16BE outlines + /UseOutlines, A4 fit (with AcroForm/checkbox/annotation baking), compressed merge outlines + A4 fit, finish handoff preset, single & multi-file required mask preview gate and final masked PDF.");
  await context.close();
} finally {
  await browser?.close();
  await server.close();
  await outDir.cleanup();
}
