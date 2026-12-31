import assert from "node:assert/strict";
import test from "node:test";

import { PNG } from "pngjs";
import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFString,
  StandardFonts,
  decodePDFRawStream,
  degrees,
} from "pdf-lib";

import {
  createOutlineEntriesForPlans,
  createPdfOutlines,
  hasPdfOutlines,
  pdfBytesHaveOutlines,
} from "../../src/features/pdf-editor/pdfOutlines.ts";
import {
  A4_LANDSCAPE_HEIGHT,
  A4_LANDSCAPE_WIDTH,
  A4_PORTRAIT_HEIGHT,
  A4_PORTRAIT_WIDTH,
  PdfA4FitAppearanceError,
  addA4FittedPage,
  computeA4FitTransform,
  copyOrFitPage,
  isStandardA4Size,
} from "../../src/features/pdf-editor/pdfA4Fit.ts";
import { finalizeCompressedPdfBytes } from "../../src/features/pdf-editor/pdfCompressedFinalize.ts";
import {
  bottomMaskPreviewPages,
  bottomMaskPdfRect,
  bottomMaskSelectedTargets,
} from "../../src/features/pdf-editor/finish/bottomMask.ts";
import { finishPdfFiles, pdfPageViewport } from "../../src/features/pdf-editor/finish/engine.ts";
import { validateOptions, type PdfFinishDecorationOptions } from "../../src/features/pdf-editor/finish/engineValidation.ts";
import { createPageSelection } from "../../src/features/pdf-editor/finish/selection.ts";

const approx = (actual: number, expected: number, epsilon = 0.01) => {
  assert.ok(Math.abs(actual - expected) <= epsilon, `${actual} != ${expected}`);
};

function outlineItems(document: PDFDocument) {
  const rootRaw = document.catalog.get(PDFName.of("Outlines"));
  assert.ok(rootRaw);
  const root = document.context.lookup(rootRaw);
  assert.ok(root instanceof PDFDict);
  const items: PDFDict[] = [];
  let currentRaw = root.get(PDFName.of("First"));
  while (currentRaw) {
    const item = document.context.lookup(currentRaw);
    assert.ok(item instanceof PDFDict);
    items.push(item);
    currentRaw = item.get(PDFName.of("Next"));
  }
  return { root, items };
}

function decodedContent(document: PDFDocument, pageIndex: number) {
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

function extractRectangle(content: string) {
  const colorIndex = content.indexOf("1 1 1 rg");
  assert.ok(colorIndex >= 0, `missing white fill: ${content}`);
  const maskSegment = content.slice(colorIndex);
  const pathStart = maskSegment.search(/(?:^|\n)(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?) m\n/);
  assert.ok(pathStart >= 0, `missing rectangle path: ${content}`);
  const segment = maskSegment.slice(pathStart);
  const pathEnd = segment.indexOf("\nf");
  assert.ok(pathEnd > 0, `missing rectangle fill: ${content}`);
  const path = segment.slice(0, pathEnd);
  const points = [...path.matchAll(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?) (?:m|l)/g)].map((match) => ({
    x: Number(match[1]),
    y: Number(match[2]),
  }));
  assert.ok(points.length >= 4, `rectangle path needs four points: ${content}`);
  const translations = [...maskSegment.slice(0, pathStart).matchAll(/1 0 0 1 (-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?) cm/g)];
  const translation = translations[0] ?? ["", "0", "0"];
  const minX = Math.min(...points.map(({ x }) => x));
  const maxX = Math.max(...points.map(({ x }) => x));
  const minY = Math.min(...points.map(({ y }) => y));
  const maxY = Math.max(...points.map(({ y }) => y));
  return {
    x: Number(translation[1]) + minX,
    y: Number(translation[2]) + minY,
    width: maxX - minX,
    height: maxY - minY,
    pathStart: colorIndex + pathStart,
  };
}

function formMatrices(document: PDFDocument, pageIndex: number) {
  const resources = document.getPage(pageIndex).node.Resources();
  const xObjects = resources?.lookupMaybe(PDFName.of("XObject"), PDFDict);
  if (!xObjects) return [];
  const matrices: number[][] = [];
  for (const [, reference] of xObjects.entries()) {
    const stream = document.context.lookup(reference);
    if (!(stream instanceof PDFRawStream)) continue;
    if (stream.dict.get(PDFName.of("Subtype")) !== PDFName.of("Form")) continue;
    const matrixRaw = stream.dict.get(PDFName.of("Matrix"));
    const matrix = document.context.lookup(matrixRaw);
    assert.ok(matrix instanceof PDFArray);
    matrices.push(matrix.asArray().map((entry) => {
      const number = document.context.lookup(entry);
      assert.ok(number instanceof PDFNumber);
      return number.asNumber();
    }));
  }
  return matrices;
}

test("outlines keep Korean titles as UTF-16BE hex strings and toggle PageMode", async () => {
  const document = await PDFDocument.create({ updateMetadata: false });
  document.addPage([595.28, 841.89]);
  document.addPage([595.28, 841.89]);
  const titles = ["01_갑제1호증_계약서", "02_부록_산출내역"];
  createPdfOutlines(document, [
    { title: titles[0], pageRef: document.getPage(0).ref },
    { title: titles[1], pageRef: document.getPage(1).ref },
  ], { openPane: true });

  const { root, items } = outlineItems(document);
  assert.equal(root.get(PDFName.of("Type")).toString(), "/Outlines");
  assert.equal((root.get(PDFName.of("Count")) as PDFNumber).asNumber(), 2);
  assert.equal(items.length, 2);
  assert.equal(document.catalog.get(PDFName.of("PageMode"))?.toString(), "/UseOutlines");
  items.forEach((item, index) => {
    const title = item.get(PDFName.of("Title"));
    assert.ok(title instanceof PDFHexString);
    assert.ok(title.asString().toUpperCase().startsWith("FEFF"), "title must carry a UTF-16BE BOM");
    assert.equal(title.decodeText(), titles[index]);
    assert.equal(item.get(PDFName.of("Parent")).toString(), document.catalog.get(PDFName.of("Outlines"))?.toString());
    const destination = document.context.lookup(item.get(PDFName.of("Dest")));
    assert.ok(destination instanceof PDFArray);
    assert.equal(destination.get(0).toString(), document.getPage(index).ref.toString());
    assert.equal(destination.get(1).toString(), "/XYZ");
    if (index === 0) assert.equal(item.get(PDFName.of("Prev")), undefined);
    else assert.ok(item.get(PDFName.of("Prev")));
    if (index === items.length - 1) assert.equal(item.get(PDFName.of("Next")), undefined);
    else assert.ok(item.get(PDFName.of("Next")));
  });

  createPdfOutlines(document, [
    { title: titles[0], pageRef: document.getPage(0).ref },
  ], { openPane: false });
  assert.equal(document.catalog.get(PDFName.of("PageMode")), undefined);

  const plain = await PDFDocument.create({ updateMetadata: false });
  plain.addPage([612, 792]);
  assert.equal(hasPdfOutlines(plain), false);
  assert.equal(await pdfBytesHaveOutlines(await plain.save()), false);

  createPdfOutlines(plain, [{ title: "한글 제목", pageRef: plain.getPage(0).ref }], { openPane: true });
  assert.equal(hasPdfOutlines(plain), true);
  const bytes = await plain.save();
  assert.equal(await pdfBytesHaveOutlines(bytes), true);
  const reloaded = await PDFDocument.load(bytes, { updateMetadata: false });
  const { items: reloadedItems } = outlineItems(reloaded);
  assert.equal((reloadedItems[0].get(PDFName.of("Title")) as PDFHexString).decodeText(), "한글 제목");
});

test("outline entries keep the first merged page of each source and editable titles", async () => {
  const document = await PDFDocument.create({ updateMetadata: false });
  document.addPage([612, 792]);
  document.addPage([612, 792]);
  document.addPage([612, 792]);
  const plans = [
    { sourceId: "a" },
    { sourceId: "b" },
    { sourceId: "a" },
  ];
  const entries = createOutlineEntriesForPlans(plans, document.getPages().map((page) => page.ref), {
    titles: { a: "01_갑제1호증_계약서", b: "" },
    fallbackNames: { a: "A.pdf", b: "02_부록_산출내역.pdf" },
  });
  assert.deepEqual(entries.map(({ title }) => title), ["01_갑제1호증_계약서", "02_부록_산출내역"]);
  assert.equal(entries.length, 2);
  assert.equal(entries[1].pageRef.toString(), document.getPage(1).ref.toString());
});

test("A4 fitting preserves A4 annotations and embeds non-standard pages with rotation and crop", async () => {
  assert.equal(isStandardA4Size(595, 842), true);
  assert.equal(isStandardA4Size(841, 595), true);
  assert.equal(isStandardA4Size(598, 842), false);

  const source = await PDFDocument.create({ updateMetadata: false });
  const font = await source.embedFont(StandardFonts.Helvetica);
  const standard = source.addPage([595, 842]);
  standard.drawText("Standard", { x: 40, y: 700, size: 24, font });
  const link = source.context.obj({
    Type: "Annot",
    Subtype: "Link",
    Rect: [40, 40, 180, 90],
    Border: [0, 0, 0],
    A: { Type: "Action", S: "URI", URI: PDFString.of("https://example.com/") },
  });
  standard.node.set(PDFName.of("Annots"), source.context.obj([source.context.register(link)]));
  const letter = source.addPage([612, 792]);
  letter.drawText("Letter", { x: 40, y: 700, size: 24, font });
  const landscape = source.addPage([900, 600]);
  landscape.drawText("Landscape", { x: 40, y: 500, size: 24, font });
  const rotated = source.addPage([612, 792]);
  rotated.setCropBox(20, 30, 500, 600);
  rotated.setRotation(degrees(90));
  rotated.drawText("Rotated", { x: 60, y: 120, size: 24, font });

  const output = await PDFDocument.create({ updateMetadata: false });
  await copyOrFitPage(output, source, { sourceId: "source", pageIndex: 0, rotation: 0 }, { enabled: true });
  await copyOrFitPage(output, source, { sourceId: "source", pageIndex: 1, rotation: 0 }, { enabled: true });
  await copyOrFitPage(output, source, { sourceId: "source", pageIndex: 2, rotation: 0 }, { enabled: true, landscapeMode: "keep-landscape" });
  await copyOrFitPage(output, source, { sourceId: "source", pageIndex: 2, rotation: 0 }, { enabled: true, landscapeMode: "fit-portrait" });
  await copyOrFitPage(output, source, { sourceId: "source", pageIndex: 3, rotation: 0 }, { enabled: true, landscapeMode: "keep-landscape" });

  const outputBytes = await output.save();
  const loaded = await PDFDocument.load(outputBytes, { updateMetadata: false });
  const pages = loaded.getPages();
  assert.equal(pages.length, 5);

  const copiedStandard = pages[0];
  approx(copiedStandard.getWidth(), 595);
  approx(copiedStandard.getHeight(), 842);
  const annots = copiedStandard.node.lookup(PDFName.of("Annots"), PDFArray);
  assert.equal(annots.size(), 1);
  const annotation = loaded.context.lookup(annots.get(0));
  assert.ok(annotation instanceof PDFDict);
  assert.equal(annotation.get(PDFName.of("Subtype"))?.toString(), "/Link");
  assert.equal(formMatrices(loaded, 0).length, 0, "standard A4 pages must stay on the copyPages path");

  const fittedLetter = pages[1];
  approx(fittedLetter.getWidth(), A4_PORTRAIT_WIDTH);
  approx(fittedLetter.getHeight(), A4_PORTRAIT_HEIGHT);
  const letterMatrices = formMatrices(loaded, 1);
  assert.equal(letterMatrices.length, 1);
  const letterScale = Math.min(A4_PORTRAIT_WIDTH / 612, A4_PORTRAIT_HEIGHT / 792);
  const letterOffsetY = (A4_PORTRAIT_HEIGHT - 792 * letterScale) / 2;
  approx(letterMatrices[0][0], letterScale, 0.0001);
  approx(letterMatrices[0][3], letterScale, 0.0001);
  approx(letterMatrices[0][4], 0, 0.0001);
  approx(letterMatrices[0][5], letterOffsetY, 0.0001);

  const landscapeKeep = pages[2];
  approx(landscapeKeep.getWidth(), A4_LANDSCAPE_WIDTH);
  approx(landscapeKeep.getHeight(), A4_LANDSCAPE_HEIGHT);
  const landscapePortrait = pages[3];
  approx(landscapePortrait.getWidth(), A4_PORTRAIT_WIDTH);
  approx(landscapePortrait.getHeight(), A4_PORTRAIT_HEIGHT);
  const landscapeTransform = computeA4FitTransform(landscape, 0, "keep-landscape");
  approx(landscapeTransform.scale, Math.min(A4_LANDSCAPE_WIDTH / 900, A4_LANDSCAPE_HEIGHT / 600), 0.0001);

  const rotatedFit = computeA4FitTransform(rotated, 0, "keep-landscape");
  approx(rotatedFit.sourceVisualWidth, 600);
  approx(rotatedFit.sourceVisualHeight, 500);
  approx(pages[4].getWidth(), A4_LANDSCAPE_WIDTH);
  approx(pages[4].getHeight(), A4_LANDSCAPE_HEIGHT);
  const rotatedMatrix = formMatrices(loaded, 4)[0];
  assert.ok(rotatedMatrix);
  const mapped = [
    [20, 30],
    [520, 30],
    [20, 630],
    [520, 630],
  ].map(([x, y]) => ({
    x: rotatedMatrix[0] * x + rotatedMatrix[2] * y + rotatedMatrix[4],
    y: rotatedMatrix[1] * x + rotatedMatrix[3] * y + rotatedMatrix[5],
  }));
  const minX = Math.min(...mapped.map(({ x }) => x));
  const maxX = Math.max(...mapped.map(({ x }) => x));
  const minY = Math.min(...mapped.map(({ y }) => y));
  const maxY = Math.max(...mapped.map(({ y }) => y));
  approx(minX, rotatedFit.offsetX, 0.01);
  approx(maxX, rotatedFit.offsetX + rotatedFit.sourceVisualWidth * rotatedFit.scale, 0.01);
  approx(minY, rotatedFit.offsetY, 0.01);
  approx(maxY, rotatedFit.offsetY + rotatedFit.sourceVisualHeight * rotatedFit.scale, 0.01);
});

test("bottom mask keeps the visual bottom strip across rotation and CropBox offsets", async () => {
  const source = await PDFDocument.create({ updateMetadata: false });
  for (const rotation of [0, 90, 180, 270]) {
    const page = source.addPage([400, 600]);
    page.setCropBox(20, 30, 300, 400);
    page.setRotation(degrees(rotation));
  }
  const file = new File([await source.save()], "mask-source.pdf", { type: "application/pdf" });
  const selection = createPageSelection(4, "1-4", "all", { startPage: 1, excludeCover: false });
  assert.ok(!("error" in selection));
  const baseOptions: PdfFinishDecorationOptions = {
    template: "P{page}",
    region: "bottom-center",
    fontSize: 10,
    color: "#34343a",
    margin: 18,
    startNumber: 1,
    startPage: 1,
    excludeCover: false,
    textDecorations: [{
      template: "P{page}",
      region: "bottom-center",
      fontSize: 10,
      color: "#34343a",
      margin: 18,
      startNumber: 1,
      startPage: 1,
      excludeCover: false,
      bottomMask: { unit: "percent", value: 4 },
    }],
  };
  assert.doesNotThrow(() => validateOptions(baseOptions));
  assert.doesNotThrow(() => validateOptions({
    ...baseOptions,
    textDecorations: [{ ...baseOptions.textDecorations![0], bottomMask: { unit: "pt", value: 8 } }],
  }));
  for (const bottomMask of [
    { unit: "percent" as const, value: 0.5 },
    { unit: "percent" as const, value: 26 },
    { unit: "pt" as const, value: 7 },
    { unit: "pt" as const, value: 181 },
  ]) {
    assert.throws(() => validateOptions({
      ...baseOptions,
      textDecorations: [{ ...baseOptions.textDecorations![0], bottomMask }],
    }), /PDF_FINISH_INVALID_FIELD/);
  }

  const [output] = await finishPdfFiles({
    files: [{ key: "mask", file, selection }],
    options: baseOptions,
    locale: "en-US",
  });
  const decorated = await PDFDocument.load(await output.blob.arrayBuffer(), { updateMetadata: false });
  assert.equal(decorated.getPageCount(), 4);
  for (let pageIndex = 0; pageIndex < 4; pageIndex += 1) {
    const page = decorated.getPage(pageIndex);
    const expected = bottomMaskPdfRect(pdfPageViewport(page), { unit: "percent", value: 4 });
    const content = decodedContent(decorated, pageIndex);
    const rectangle = extractRectangle(content);
    approx(rectangle.x, expected.x, 0.05);
    approx(rectangle.y, expected.y, 0.05);
    approx(rectangle.width, expected.width, 0.05);
    approx(rectangle.height, expected.height, 0.05);
    assert.ok(content.includes("1 1 1 rg"), `page ${pageIndex + 1} mask must be white`);
    const textIndex = content.indexOf("BT");
    assert.ok(textIndex > rectangle.pathStart, `page ${pageIndex + 1} text must be drawn after the mask`);
  }

  assert.deepEqual([1, 2, 3, 4, 5].map((count) => bottomMaskPreviewPages(count)), [
    [1],
    [1, 2],
    [1, 2, 3],
    [1, 2, 4],
    [1, 3, 5],
  ]);
  assert.deepEqual(bottomMaskSelectedTargets([2, 4, 6, 8, 10]), [2, 6, 10]);
});

async function extractPdfJsTexts(bytes: Uint8Array): Promise<string[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(bytes) });
  try {
    const document = await loadingTask.promise;
    const pages: string[] = [];
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      pages.push(content.items.map((item) => ("str" in item ? item.str : "")).join(" "));
    }
    return pages;
  } finally {
    await loadingTask.destroy();
  }
}

function collectNestedFormStreams(document: PDFDocument, pageIndex: number): string[] {
  const decoded: string[] = [];
  const seen = new Set<string>();
  const visitResources = (resources: PDFDict | undefined) => {
    const xObjects = resources?.lookupMaybe(PDFName.of("XObject"), PDFDict);
    if (!xObjects) return;
    for (const [, reference] of xObjects.entries()) {
      const key = reference.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      const stream = document.context.lookup(reference);
      if (!(stream instanceof PDFRawStream)) continue;
      if (stream.dict.get(PDFName.of("Subtype")) !== PDFName.of("Form")) continue;
      decoded.push(Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1"));
      const childResources = document.context.lookup(stream.dict.get(PDFName.of("Resources")));
      if (childResources instanceof PDFDict) visitResources(childResources);
    }
  };
  visitResources(document.getPage(pageIndex).node.Resources());
  return decoded;
}

test("A4 fitting bakes AcroForm text, checked checkboxes, visible annotation appearances, and Contents-less form pages without mutating source", async () => {
  const source = await PDFDocument.create({ updateMetadata: false });
  const font = await source.embedFont(StandardFonts.Helvetica);

  const pageWithBody = source.addPage([612, 792]);
  pageWithBody.drawText("LETTER-FORM-HEADER", { x: 48, y: 740, size: 16, font });

  const form = source.getForm();
  const textField = form.createTextField("applicant.name");
  textField.addToPage(pageWithBody, { x: 48, y: 660, width: 220, height: 28, borderWidth: 0 });
  textField.setText("FILLED-VALUE-KIM");

  const checkBox = form.createCheckBox("applicant.confirmed");
  checkBox.addToPage(pageWithBody, { x: 48, y: 600, width: 24, height: 24, borderWidth: 0 });
  checkBox.check();

  const stampAppearance = source.context.flateStream(
    "q 0.85 0.1 0.1 rg 0 0 160 44 re f 1 1 1 rg BT /F1 12 Tf 12 16 Td (STAMP-AP-VISIBLE) Tj ET Q",
    {
      Type: "XObject",
      Subtype: "Form",
      BBox: [0, 0, 160, 44],
      Matrix: [1, 0, 0, 1, 0, 0],
      Resources: { Font: { F1: font.ref } },
    },
  );
  const stampAppearanceRef = source.context.register(stampAppearance);
  const stampAnnot = source.context.obj({
    Type: "Annot",
    Subtype: "Stamp",
    Rect: [300, 600, 460, 644],
    F: 4,
    AP: { N: stampAppearanceRef },
  });

  const hiddenAppearance = source.context.flateStream(
    "BT /F1 12 Tf 0 0 Td (HIDDEN-ANNOT-IGNORED) Tj ET",
    {
      Type: "XObject",
      Subtype: "Form",
      BBox: [0, 0, 120, 24],
      Resources: { Font: { F1: font.ref } },
    },
  );
  const hiddenAnnot = source.context.obj({
    Type: "Annot",
    Subtype: "FreeText",
    Rect: [300, 520, 420, 544],
    F: 2,
    AP: { N: source.context.register(hiddenAppearance) },
  });

  const page0Annots = pageWithBody.node.lookup(PDFName.of("Annots"), PDFArray);
  page0Annots.push(source.context.register(stampAnnot));
  page0Annots.push(source.context.register(hiddenAnnot));

  const formOnlyPage = source.addPage([612, 792]);
  assert.equal(formOnlyPage.node.normalizedEntries().Contents, undefined);
  const formOnlyText = form.createTextField("formOnly.value");
  formOnlyText.addToPage(formOnlyPage, { x: 48, y: 680, width: 240, height: 28, borderWidth: 0 });
  formOnlyText.setText("FORM-ONLY-PAGE-KEEP");
  const formOnlyCheck = form.createCheckBox("formOnly.check");
  formOnlyCheck.addToPage(formOnlyPage, { x: 48, y: 620, width: 24, height: 24, borderWidth: 0 });
  formOnlyCheck.check();

  const output = await PDFDocument.create({ updateMetadata: false });
  await copyOrFitPage(output, source, { sourceId: "src", pageIndex: 0, rotation: 0 }, { enabled: true });
  await addA4FittedPage(output, formOnlyPage, 0, "keep-landscape");

  assert.ok(source.catalog.get(PDFName.of("AcroForm")), "source AcroForm must stay untouched");
  assert.equal(formOnlyPage.node.normalizedEntries().Contents, undefined, "source form-only page must stay unmutated");

  const outputBytes = await output.save();
  const loaded = await PDFDocument.load(outputBytes, { updateMetadata: false });
  assert.equal(loaded.getPageCount(), 2);
  for (const page of loaded.getPages()) {
    approx(page.getWidth(), A4_PORTRAIT_WIDTH);
    approx(page.getHeight(), A4_PORTRAIT_HEIGHT);
  }

  const page0Streams = collectNestedFormStreams(loaded, 0);
  assert.ok(page0Streams.length >= 4, `expected embedded page + text + checkbox + stamp XObjects, got ${page0Streams.length}`);
  assert.ok(page0Streams.some((stream) => stream.includes("STAMP-AP-VISIBLE")), "visible annotation appearance stream must be baked");
  assert.ok(page0Streams.some((stream) => /\bc\b|\bl\b|\bf\b/.test(stream) && !stream.includes("STAMP-AP-VISIBLE") && !stream.includes("LETTER-FORM-HEADER")), "checked checkbox vector appearance must be baked");

  const page1Streams = collectNestedFormStreams(loaded, 1);
  assert.ok(page1Streams.length >= 3, "Contents-less form-only page must embed baked widget appearances");

  const extractedTexts = await extractPdfJsTexts(outputBytes);
  assert.match(extractedTexts[0], /LETTER-FORM-HEADER/);
  assert.match(extractedTexts[0], /FILLED-VALUE-KIM/);
  assert.match(extractedTexts[0], /STAMP-AP-VISIBLE/);
  assert.doesNotMatch(extractedTexts[0], /HIDDEN-ANNOT-IGNORED/);
  assert.match(extractedTexts[1], /FORM-ONLY-PAGE-KEEP/);

  const reloadedStaleSource = await PDFDocument.load(
    await source.save({ updateFieldAppearances: false }),
    { updateMetadata: false },
  );
  const outputFromReloaded = await PDFDocument.create({ updateMetadata: false });
  await copyOrFitPage(outputFromReloaded, reloadedStaleSource, { sourceId: "reloaded", pageIndex: 0, rotation: 0 }, { enabled: true });
  await copyOrFitPage(outputFromReloaded, reloadedStaleSource, { sourceId: "reloaded", pageIndex: 1, rotation: 0 }, { enabled: true });
  const reloadedTexts = await extractPdfJsTexts(await outputFromReloaded.save());
  assert.match(reloadedTexts[0], /FILLED-VALUE-KIM/);
  assert.match(reloadedTexts[0], /STAMP-AP-VISIBLE/);
  assert.match(reloadedTexts[1], /FORM-ONLY-PAGE-KEEP/);
});

test("compressed PDF post-processing applies A4 fitting, Korean UTF-16BE Outlines, and /UseOutlines", async () => {
  const rawCompressed = await PDFDocument.create({ updateMetadata: false });
  const font = await rawCompressed.embedFont(StandardFonts.Helvetica);
  const p0 = rawCompressed.addPage([688.5, 891]);
  p0.drawText("IMG-PAGE-1", { x: 40, y: 800, size: 24, font });
  const p1 = rawCompressed.addPage([688.5, 891]);
  p1.drawText("IMG-PAGE-2", { x: 40, y: 800, size: 24, font });
  const p2 = rawCompressed.addPage([891, 688.5]);
  p2.drawText("IMG-PAGE-3-LANDSCAPE", { x: 40, y: 600, size: 24, font });

  const finalizedBytes = await finalizeCompressedPdfBytes({
    buffer: await rawCompressed.save(),
    pages: [
      { sourceId: "src-a", pageIndex: 0, rotation: 0 },
      { sourceId: "src-b", pageIndex: 1, rotation: 0 },
      { sourceId: "src-b", pageIndex: 2, rotation: 0 },
    ],
    sources: [
      { id: "src-a", name: "01_갑제1호증.pdf" },
      { id: "src-b", name: "02_별첨_도면.pdf" },
    ],
    options: {
      a4Fit: { enabled: true, landscapeMode: "keep-landscape" },
      outlines: {
        enabled: true,
        pageMode: true,
        titles: { "src-a": "01_갑제1호증_압축맞춤" },
      },
      pageNumbers: true,
    },
  });

  const finalized = await PDFDocument.load(finalizedBytes, { updateMetadata: false });
  assert.equal(finalized.getPageCount(), 3);
  approx(finalized.getPage(0).getWidth(), A4_PORTRAIT_WIDTH);
  approx(finalized.getPage(0).getHeight(), A4_PORTRAIT_HEIGHT);
  approx(finalized.getPage(1).getWidth(), A4_PORTRAIT_WIDTH);
  approx(finalized.getPage(1).getHeight(), A4_PORTRAIT_HEIGHT);
  approx(finalized.getPage(2).getWidth(), A4_LANDSCAPE_WIDTH);
  approx(finalized.getPage(2).getHeight(), A4_LANDSCAPE_HEIGHT);

  assert.equal(finalized.catalog.get(PDFName.of("PageMode"))?.toString(), "/UseOutlines");
  const { root, items } = outlineItems(finalized);
  assert.equal((root.get(PDFName.of("Count")) as PDFNumber).asNumber(), 2);
  assert.equal(items.length, 2);
  const titles = items.map((item) => {
    const title = item.get(PDFName.of("Title"));
    assert.ok(title instanceof PDFHexString);
    assert.ok(title.asString().toUpperCase().startsWith("FEFF"));
    return title.decodeText();
  });
  assert.deepEqual(titles, ["01_갑제1호증_압축맞춤", "02_별첨_도면"]);
  const firstDest = finalized.context.lookup(items[0].get(PDFName.of("Dest"))) as PDFArray;
  const secondDest = finalized.context.lookup(items[1].get(PDFName.of("Dest"))) as PDFArray;
  assert.equal(firstDest.get(0).toString(), finalized.getPage(0).ref.toString());
  assert.equal(secondDest.get(0).toString(), finalized.getPage(1).ref.toString());

  const texts = await extractPdfJsTexts(finalizedBytes);
  assert.match(texts[0], /1\s*\/\s*3/);
  assert.match(texts[2], /3\s*\/\s*3/);
});

test("A4 fitting omits Hidden and NoView widgets including inherited parent /F flags while keeping visible sibling widgets", async () => {
  const draft = await PDFDocument.create({ updateMetadata: false });
  const font = await draft.embedFont(StandardFonts.Helvetica);
  const page = draft.addPage([612, 792]);
  const form = draft.getForm();

  const shown = form.createTextField("shownField");
  shown.addToPage(page, { x: 48, y: 700, width: 180, height: 26, borderWidth: 0 });
  shown.setText("SHOWN");
  shown.updateAppearances(font);

  const hidden = form.createTextField("hiddenField");
  hidden.addToPage(page, { x: 48, y: 650, width: 180, height: 26, borderWidth: 0 });
  hidden.setText("HIDDENFIELD");
  hidden.updateAppearances(font);
  hidden.acroField.getWidgets()[0].dict.set(PDFName.of("F"), PDFNumber.of(2));

  const noView = form.createTextField("noViewField");
  noView.addToPage(page, { x: 48, y: 600, width: 180, height: 26, borderWidth: 0 });
  noView.setText("NOVIEWFIELD");
  noView.updateAppearances(font);
  noView.acroField.getWidgets()[0].dict.set(PDFName.of("F"), PDFNumber.of(32));

  const parentHidden = form.createTextField("parentHiddenField");
  parentHidden.addToPage(page, { x: 48, y: 550, width: 180, height: 26, borderWidth: 0 });
  parentHidden.setText("PARENTHIDDENFIELD");
  parentHidden.updateAppearances(font);
  parentHidden.acroField.getWidgets()[0].dict.delete(PDFName.of("F"));
  parentHidden.acroField.dict.set(PDFName.of("F"), PDFNumber.of(2));

  const mixed = form.createTextField("mixedParentField");
  mixed.addToPage(page, { x: 48, y: 500, width: 180, height: 26, borderWidth: 0 });
  mixed.addToPage(page, { x: 260, y: 500, width: 180, height: 26, borderWidth: 0 });
  mixed.setText("MIXEDVISIBLE");
  mixed.updateAppearances(font);
  mixed.acroField.dict.set(PDFName.of("F"), PDFNumber.of(2));
  const mixedWidgets = mixed.acroField.getWidgets();
  assert.equal(mixedWidgets.length, 2);
  mixedWidgets[0].dict.set(PDFName.of("F"), PDFNumber.of(4));
  mixedWidgets[1].dict.delete(PDFName.of("F"));

  const source = await PDFDocument.load(
    await draft.save({ updateFieldAppearances: false }),
    { updateMetadata: false },
  );
  const output = await PDFDocument.create({ updateMetadata: false });
  await copyOrFitPage(output, source, { sourceId: "flags", pageIndex: 0, rotation: 0 }, { enabled: true });

  const outputBytes = await output.save();
  const loaded = await PDFDocument.load(outputBytes, { updateMetadata: false });
  const streams = collectNestedFormStreams(loaded, 0);
  assert.equal(streams.length, 3, "only the embedded page, SHOWN widget, and single visible child widget must be baked");

  const [pageText] = await extractPdfJsTexts(outputBytes);
  assert.match(pageText, /\bSHOWN\b/);
  assert.doesNotMatch(pageText, /HIDDENFIELD/);
  assert.doesNotMatch(pageText, /NOVIEWFIELD/);
  assert.doesNotMatch(pageText, /PARENTHIDDENFIELD/);
  assert.equal((pageText.match(/MIXEDVISIBLE/g) ?? []).length, 1);
});

test("A4 fitting renders Korean NeedAppearances form values without /AP and fails closed when CJK font loading fails", async () => {
  const draft = await PDFDocument.create({ updateMetadata: false });
  const page = draft.addPage([612, 792]);
  const form = draft.getForm();

  const koreanField = form.createTextField("applicant.koreanName");
  koreanField.addToPage(page, { x: 48, y: 680, width: 220, height: 28, borderWidth: 0 });
  koreanField.setText("홍길동");

  const englishField = form.createTextField("applicant.englishCode");
  englishField.addToPage(page, { x: 48, y: 620, width: 220, height: 28, borderWidth: 0 });
  englishField.setText("ENG");

  for (const field of form.getFields()) {
    for (const widget of field.acroField.getWidgets()) {
      widget.dict.delete(PDFName.of("AP"));
    }
  }
  form.acroForm.dict.set(PDFName.of("NeedAppearances"), PDFBool.True);
  const noApBytes = await draft.save({ updateFieldAppearances: false });

  const source = await PDFDocument.load(noApBytes, { updateMetadata: false });
  const output = await PDFDocument.create({ updateMetadata: false });
  await copyOrFitPage(output, source, { sourceId: "cjk", pageIndex: 0, rotation: 0 }, { enabled: true });
  const [renderedText] = await extractPdfJsTexts(await output.save());
  assert.match(renderedText, /홍길동/);
  assert.match(renderedText, /\bENG\b/);

  const failingSource = await PDFDocument.load(noApBytes, { updateMetadata: false });
  const failingOutput = await PDFDocument.create({ updateMetadata: false });
  const injectedCause = new Error("FONT_LOAD_FAILURE");
  await assert.rejects(
    () => copyOrFitPage(
      failingOutput,
      failingSource,
      { sourceId: "cjk-fail", pageIndex: 0, rotation: 0 },
      {
        enabled: true,
        loadFallbackFont: async () => {
          throw injectedCause;
        },
      },
    ),
    (error: unknown) => {
      assert.ok(error instanceof PdfA4FitAppearanceError);
      assert.deepEqual(error.pages, [1]);
      assert.match(error.message, /1쪽/);
      assert.match(error.formatMessage("en"), /page 1\b/);
      assert.equal(error.cause, injectedCause);
      return true;
    },
  );

  const hiddenOnlyDraft = await PDFDocument.create({ updateMetadata: false });
  const hiddenOnlyPage = hiddenOnlyDraft.addPage([612, 792]);
  const hiddenOnlyForm = hiddenOnlyDraft.getForm();

  const visibleAscii = hiddenOnlyForm.createTextField("visible.ascii");
  visibleAscii.addToPage(hiddenOnlyPage, { x: 48, y: 680, width: 220, height: 28, borderWidth: 0 });
  visibleAscii.setText("ENG");

  const hiddenKorean = hiddenOnlyForm.createTextField("hidden.korean");
  hiddenKorean.addToPage(hiddenOnlyPage, { x: 48, y: 620, width: 220, height: 28, borderWidth: 0 });
  hiddenKorean.setText("숨김한글");
  hiddenKorean.acroField.getWidgets()[0].dict.set(PDFName.of("F"), PDFNumber.of(2));

  for (const field of hiddenOnlyForm.getFields()) {
    for (const widget of field.acroField.getWidgets()) {
      widget.dict.delete(PDFName.of("AP"));
    }
  }
  hiddenOnlyForm.acroForm.dict.set(PDFName.of("NeedAppearances"), PDFBool.True);

  const hiddenOnlySource = await PDFDocument.load(
    await hiddenOnlyDraft.save({ updateFieldAppearances: false }),
    { updateMetadata: false },
  );
  const hiddenOnlyOutput = await PDFDocument.create({ updateMetadata: false });
  await copyOrFitPage(
    hiddenOnlyOutput,
    hiddenOnlySource,
    { sourceId: "hidden-cjk", pageIndex: 0, rotation: 0 },
    {
      enabled: true,
      loadFallbackFont: async () => {
        throw new Error("HIDDEN_FIELD_MUST_NOT_LOAD_FONT");
      },
    },
  );
  const [hiddenOnlyText] = await extractPdfJsTexts(await hiddenOnlyOutput.save());
  assert.match(hiddenOnlyText, /\bENG\b/);
  assert.doesNotMatch(hiddenOnlyText, /숨김한글/);
});

test("A4 fitting preserves valid original /AP /N streams for unsupported Unicode form values under NeedAppearances", async () => {
  const draft = await PDFDocument.create({ updateMetadata: false });
  const font = await draft.embedFont(StandardFonts.Helvetica);
  const page = draft.addPage([612, 792]);
  const form = draft.getForm();

  const thaiField = form.createTextField("applicant.thaiName");
  thaiField.addToPage(page, { x: 48, y: 680, width: 220, height: 28, borderWidth: 0 });
  thaiField.acroField.dict.set(PDFName.of("V"), PDFHexString.fromText("สมชาย"));

  const thaiAppearance = draft.context.flateStream(
    "BT /F1 12 Tf 8 8 Td (THAI-ORIGINAL-AP-PRESERVED) Tj ET",
    {
      Type: "XObject",
      Subtype: "Form",
      BBox: [0, 0, 220, 28],
      Matrix: [1, 0, 0, 1, 0, 0],
      Resources: { Font: { F1: font.ref } },
    },
  );
  thaiField.acroField.getWidgets()[0].dict.set(
    PDFName.of("AP"),
    draft.context.obj({ N: draft.context.register(thaiAppearance) }),
  );
  form.acroForm.dict.set(PDFName.of("NeedAppearances"), PDFBool.True);

  const source = await PDFDocument.load(
    await draft.save({ updateFieldAppearances: false }),
    { updateMetadata: false },
  );
  const output = await PDFDocument.create({ updateMetadata: false });
  await copyOrFitPage(output, source, { sourceId: "thai-preserved", pageIndex: 0, rotation: 0 }, { enabled: true });

  const outputBytes = await output.save();
  const loaded = await PDFDocument.load(outputBytes, { updateMetadata: false });
  approx(loaded.getPage(0).getWidth(), A4_PORTRAIT_WIDTH);
  approx(loaded.getPage(0).getHeight(), A4_PORTRAIT_HEIGHT);

  const streams = collectNestedFormStreams(loaded, 0);
  assert.ok(
    streams.some((stream) => stream.includes("THAI-ORIGINAL-AP-PRESERVED")),
    "existing normal appearance stream must not be overwritten when fallback fonts lack glyphs",
  );

  const [pageText] = await extractPdfJsTexts(outputBytes);
  assert.match(pageText, /THAI-ORIGINAL-AP-PRESERVED/);
});

test("A4 fitting bakes pages lazily and fails closed on unsupported form characters without original appearances", async () => {
  const twoPageDraft = await PDFDocument.create({ updateMetadata: false });
  const page1 = twoPageDraft.addPage([612, 792]);
  const page2 = twoPageDraft.addPage([612, 792]);
  const twoPageForm = twoPageDraft.getForm();

  const koreanField = twoPageForm.createTextField("page1.koreanName");
  koreanField.addToPage(page1, { x: 48, y: 680, width: 220, height: 28, borderWidth: 0 });
  koreanField.setText("홍길동");
  koreanField.acroField.getWidgets()[0].dict.delete(PDFName.of("AP"));

  const unsupportedField = twoPageForm.createTextField("page2.unsupportedName");
  unsupportedField.addToPage(page2, { x: 48, y: 680, width: 220, height: 28, borderWidth: 0 });
  unsupportedField.setText("张伟");
  unsupportedField.acroField.getWidgets()[0].dict.delete(PDFName.of("AP"));

  twoPageForm.acroForm.dict.set(PDFName.of("NeedAppearances"), PDFBool.True);

  const twoPageSource = await PDFDocument.load(
    await twoPageDraft.save({ updateFieldAppearances: false }),
    { updateMetadata: false },
  );

  const page1OnlyOutput = await PDFDocument.create({ updateMetadata: false });
  await copyOrFitPage(
    page1OnlyOutput,
    twoPageSource,
    { sourceId: "lazy-two-page", pageIndex: 0, rotation: 0 },
    { enabled: true },
  );
  const [page1Text] = await extractPdfJsTexts(await page1OnlyOutput.save());
  assert.match(page1Text, /홍길동/);

  const page2Output = await PDFDocument.create({ updateMetadata: false });
  await assert.rejects(
    () => copyOrFitPage(
      page2Output,
      twoPageSource,
      { sourceId: "lazy-two-page", pageIndex: 1, rotation: 0 },
      { enabled: true },
    ),
    (error: unknown) => {
      assert.ok(error instanceof PdfA4FitAppearanceError);
      assert.deepEqual(error.pages, [2]);
      assert.match(error.message, /2쪽/);
      assert.match(error.formatMessage("en"), /page 2\b/);
      return true;
    },
  );

  const singleDraft = await PDFDocument.create({ updateMetadata: false });
  const singlePage = singleDraft.addPage([612, 792]);
  const singleForm = singleDraft.getForm();
  const singleUnsupported = singleForm.createTextField("single.unsupportedName");
  singleUnsupported.addToPage(singlePage, { x: 48, y: 680, width: 220, height: 28, borderWidth: 0 });
  singleUnsupported.setText("张伟");
  singleUnsupported.acroField.getWidgets()[0].dict.delete(PDFName.of("AP"));
  singleForm.acroForm.dict.set(PDFName.of("NeedAppearances"), PDFBool.True);

  const singleSource = await PDFDocument.load(
    await singleDraft.save({ updateFieldAppearances: false }),
    { updateMetadata: false },
  );
  const singleOutput = await PDFDocument.create({ updateMetadata: false });
  await assert.rejects(
    () => copyOrFitPage(
      singleOutput,
      singleSource,
      { sourceId: "single-unsupported", pageIndex: 0, rotation: 0 },
      { enabled: true },
    ),
    (error: unknown) => {
      assert.ok(error instanceof PdfA4FitAppearanceError);
      assert.deepEqual(error.pages, [1]);
      assert.match(error.message, /1쪽/);
      assert.match(error.formatMessage("en"), /page 1\b/);
      return true;
    },
  );

  const sequentialCjkDraft = await PDFDocument.create({ updateMetadata: false });
  const seqPage1 = sequentialCjkDraft.addPage([900, 600]);
  const seqPage2 = sequentialCjkDraft.addPage([612, 792]);
  const seqForm = sequentialCjkDraft.getForm();
  const seqField1 = seqForm.createTextField("seq.first");
  seqField1.addToPage(seqPage1, { x: 48, y: 500, width: 220, height: 28, borderWidth: 0 });
  seqField1.setText("홍길동");
  seqField1.acroField.getWidgets()[0].dict.delete(PDFName.of("AP"));
  const seqField2 = seqForm.createTextField("seq.second");
  seqField2.addToPage(seqPage2, { x: 48, y: 680, width: 220, height: 28, borderWidth: 0 });
  seqField2.setText("김철수");
  seqField2.acroField.getWidgets()[0].dict.delete(PDFName.of("AP"));
  seqForm.acroForm.dict.set(PDFName.of("NeedAppearances"), PDFBool.True);

  const seqSource = await PDFDocument.load(
    await sequentialCjkDraft.save({ updateFieldAppearances: false }),
    { updateMetadata: false },
  );
  const seqOutput = await PDFDocument.create({ updateMetadata: false });
  await copyOrFitPage(seqOutput, seqSource, { sourceId: "seq", pageIndex: 0, rotation: 0 }, { enabled: true, landscapeMode: "keep-landscape" });
  await copyOrFitPage(seqOutput, seqSource, { sourceId: "seq", pageIndex: 0, rotation: 0 }, { enabled: true, landscapeMode: "fit-portrait" });
  await copyOrFitPage(seqOutput, seqSource, { sourceId: "seq", pageIndex: 1, rotation: 0 }, { enabled: true });
  const seqTexts = await extractPdfJsTexts(await seqOutput.save());
  assert.equal(seqTexts.length, 3);
  assert.match(seqTexts[0], /홍길동/);
  assert.match(seqTexts[1], /홍길동/);
  assert.match(seqTexts[2], /김철수/);
});

test("A4 fitting resolves /Ch /Opt [exportValue, displayName] and /I selections for dropdowns and option lists", async () => {
  const koreanComboDraft = await PDFDocument.create({ updateMetadata: false });
  const koreanComboPage = koreanComboDraft.addPage([612, 792]);
  const koreanComboForm = koreanComboDraft.getForm();
  const koreanCombo = koreanComboForm.createDropdown("region.code");
  koreanCombo.addToPage(koreanComboPage, { x: 48, y: 680, width: 220, height: 28, borderWidth: 0 });
  koreanCombo.acroField.dict.set(
    PDFName.of("Opt"),
    koreanComboDraft.context.obj([
      [PDFHexString.fromText("11"), PDFHexString.fromText("서울특별시")],
      [PDFHexString.fromText("26"), PDFHexString.fromText("부산광역시")],
    ]),
  );
  koreanCombo.acroField.dict.set(PDFName.of("V"), PDFString.of("11"));
  koreanCombo.acroField.getWidgets()[0].dict.delete(PDFName.of("AP"));

  const koreanComboSource = await PDFDocument.load(
    await koreanComboDraft.save({ updateFieldAppearances: false }),
    { updateMetadata: false },
  );
  const koreanComboOutput = await PDFDocument.create({ updateMetadata: false });
  await copyOrFitPage(
    koreanComboOutput,
    koreanComboSource,
    { sourceId: "kr-combo", pageIndex: 0, rotation: 0 },
    { enabled: true },
  );
  const [koreanComboText] = await extractPdfJsTexts(await koreanComboOutput.save());
  assert.match(koreanComboText, /서울특별시/);
  assert.doesNotMatch(koreanComboText, /\b11\b/);

  const englishComboDraft = await PDFDocument.create({ updateMetadata: false });
  const englishComboPage = englishComboDraft.addPage([612, 792]);
  const englishComboForm = englishComboDraft.getForm();
  const englishCombo = englishComboForm.createDropdown("city.code");
  englishCombo.setOptions(["CODE11", "CODE26"]);
  englishCombo.select("CODE11");
  englishCombo.addToPage(englishComboPage, { x: 48, y: 680, width: 220, height: 28, borderWidth: 0 });
  englishCombo.acroField.dict.set(
    PDFName.of("Opt"),
    englishComboDraft.context.obj([
      [PDFString.of("CODE11"), PDFString.of("Seoul City")],
      [PDFString.of("CODE26"), PDFString.of("Busan")],
    ]),
  );
  englishCombo.acroField.dict.set(PDFName.of("V"), PDFString.of("CODE11"));
  englishComboForm.acroForm.dict.set(PDFName.of("NeedAppearances"), PDFBool.True);

  const englishComboSource = await PDFDocument.load(
    await englishComboDraft.save({ updateFieldAppearances: false }),
    { updateMetadata: false },
  );
  const englishComboOutput = await PDFDocument.create({ updateMetadata: false });
  await copyOrFitPage(
    englishComboOutput,
    englishComboSource,
    { sourceId: "en-combo", pageIndex: 0, rotation: 0 },
    { enabled: true },
  );
  assert.equal(
    (englishComboSource.getForm().getDropdown("city.code").acroField.dict.get(PDFName.of("V")) as PDFString).decodeText(),
    "CODE11",
    "source document choice /V must remain unmutated",
  );
  const [englishComboText] = await extractPdfJsTexts(await englishComboOutput.save());
  assert.match(englishComboText, /Seoul City/);
  assert.doesNotMatch(englishComboText, /CODE11/);

  const optionListDraft = await PDFDocument.create({ updateMetadata: false });
  const optionListPage = optionListDraft.addPage([612, 792]);
  const optionListForm = optionListDraft.getForm();
  const optionList = optionListForm.createOptionList("evidence.list");
  optionList.addToPage(optionListPage, { x: 48, y: 560, width: 220, height: 90, borderWidth: 0 });
  optionList.acroField.dict.set(
    PDFName.of("Opt"),
    optionListDraft.context.obj([
      [PDFHexString.fromText("01"), PDFHexString.fromText("갑제1호증")],
      [PDFHexString.fromText("02"), PDFHexString.fromText("을제1호증")],
    ]),
  );
  optionList.acroField.dict.delete(PDFName.of("V"));
  optionList.acroField.dict.set(PDFName.of("I"), optionListDraft.context.obj([PDFNumber.of(1)]));
  optionList.acroField.getWidgets()[0].dict.delete(PDFName.of("AP"));

  const optionListSource = await PDFDocument.load(
    await optionListDraft.save({ updateFieldAppearances: false }),
    { updateMetadata: false },
  );
  const optionListOutput = await PDFDocument.create({ updateMetadata: false });
  await copyOrFitPage(
    optionListOutput,
    optionListSource,
    { sourceId: "kr-listbox", pageIndex: 0, rotation: 0 },
    { enabled: true },
  );
  const optionListBytes = await optionListOutput.save();
  const [optionListText] = await extractPdfJsTexts(optionListBytes);
  assert.match(optionListText, /갑제1호증/);
  assert.match(optionListText, /을제1호증/);
  assert.doesNotMatch(optionListText, /\b01\b/);
  assert.doesNotMatch(optionListText, /\b02\b/);
});

test("A4 fitting preserves captionless image PDFButton /AP /N Form XObjects under NeedAppearances", async () => {
  const draft = await PDFDocument.create({ updateMetadata: false });
  const page = draft.addPage([612, 792]);
  const form = draft.getForm();

  const png = new PNG({ width: 8, height: 6 });
  for (let index = 0; index < png.data.length; index += 4) {
    png.data[index] = 18;
    png.data[index + 1] = 104;
    png.data[index + 2] = 214;
    png.data[index + 3] = 255;
  }
  const embeddedPhoto = await draft.embedPng(PNG.sync.write(png));

  const photoButton = form.createButton("applicant.photo");
  photoButton.addToPage("", page, { x: 420, y: 620, width: 120, height: 140, borderWidth: 0 });
  photoButton.setImage(embeddedPhoto);

  const submitButton = form.createButton("applicant.submit");
  submitButton.addToPage("", page, { x: 48, y: 620, width: 100, height: 32, borderWidth: 0 });
  const submitWidget = submitButton.acroField.getWidgets()[0].dict;
  submitWidget.lookup(PDFName.of("MK"), PDFDict).set(PDFName.of("CA"), PDFHexString.fromText("제출"));
  submitWidget.delete(PDFName.of("AP"));

  form.acroForm.dict.set(PDFName.of("NeedAppearances"), PDFBool.True);

  const source = await PDFDocument.load(
    await draft.save({ updateFieldAppearances: false }),
    { updateMetadata: false },
  );
  const output = await PDFDocument.create({ updateMetadata: false });
  await copyOrFitPage(
    output,
    source,
    { sourceId: "photo-button", pageIndex: 0, rotation: 0 },
    { enabled: true },
  );

  const outputBytes = await output.save();
  const loaded = await PDFDocument.load(outputBytes, { updateMetadata: false });
  approx(loaded.getPage(0).getWidth(), A4_PORTRAIT_WIDTH);
  approx(loaded.getPage(0).getHeight(), A4_PORTRAIT_HEIGHT);
  assert.equal(loaded.getPage(0).node.lookupMaybe(PDFName.of("Annots"), PDFArray)?.size() ?? 0, 0);

  const escapePdfName = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const hasDoInvocation = (streamContent: string, xObjectName: PDFName) =>
    new RegExp(`${escapePdfName(xObjectName.toString())}\\s+Do\\b`).test(streamContent);

  let matchedFlattenedImageButtons = 0;
  const topContent = decodedContent(loaded, 0);
  const topXObjects = loaded.getPage(0).node.Resources()?.lookupMaybe(PDFName.of("XObject"), PDFDict);
  assert.ok(topXObjects);

  for (const [pageFormName, pageFormRef] of topXObjects.entries()) {
    if (!hasDoInvocation(topContent, pageFormName)) continue;
    const pageForm = loaded.context.lookup(pageFormRef);
    if (!(pageForm instanceof PDFRawStream) || pageForm.dict.get(PDFName.of("Subtype")) !== PDFName.of("Form")) {
      continue;
    }
    const pageFormContent = Buffer.from(decodePDFRawStream(pageForm).decode()).toString("latin1");
    const pageFormResources = loaded.context.lookup(pageForm.dict.get(PDFName.of("Resources")));
    if (!(pageFormResources instanceof PDFDict)) continue;
    const annotXObjects = pageFormResources.lookupMaybe(PDFName.of("XObject"), PDFDict);
    if (!annotXObjects) continue;

    for (const [annotFormName, annotFormRef] of annotXObjects.entries()) {
      if (!hasDoInvocation(pageFormContent, annotFormName)) continue;
      const annotForm = loaded.context.lookup(annotFormRef);
      if (!(annotForm instanceof PDFRawStream) || annotForm.dict.get(PDFName.of("Subtype")) !== PDFName.of("Form")) {
        continue;
      }
      const annotFormContent = Buffer.from(decodePDFRawStream(annotForm).decode()).toString("latin1");
      const annotFormResources = loaded.context.lookup(annotForm.dict.get(PDFName.of("Resources")));
      if (!(annotFormResources instanceof PDFDict)) continue;
      const childXObjects = annotFormResources.lookupMaybe(PDFName.of("XObject"), PDFDict);
      if (!childXObjects) continue;

      for (const [imageName, imageRef] of childXObjects.entries()) {
        if (!hasDoInvocation(annotFormContent, imageName)) continue;
        const imageObj = loaded.context.lookup(imageRef);
        if (!(imageObj instanceof PDFRawStream) || imageObj.dict.get(PDFName.of("Subtype")) !== PDFName.of("Image")) {
          continue;
        }
        const width = imageObj.dict.lookup(PDFName.of("Width"), PDFNumber).asNumber();
        const height = imageObj.dict.lookup(PDFName.of("Height"), PDFNumber).asNumber();
        if (width === 8 && height === 6) {
          matchedFlattenedImageButtons += 1;
          assert.doesNotMatch(annotFormContent, /0\.75\s+0\.75\s+0\.75\s+rg/);
          const decodedPixels = decodePDFRawStream(imageObj).decode();
          assert.equal(decodedPixels.length, 8 * 6 * 3);
          assert.deepEqual([...decodedPixels.slice(0, 3)], [18, 104, 214]);
        }
      }
    }
  }

  assert.equal(
    matchedFlattenedImageButtons,
    1,
    "flattened page must retain the button's original /AP /N Form XObject with its embedded PNG Image XObject and Do operator",
  );

  const [renderedText] = await extractPdfJsTexts(outputBytes);
  assert.match(renderedText, /제출/);
});
