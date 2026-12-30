/// <reference lib="webworker" />

import { degrees, PDFDocument, rgb, StandardFonts } from "pdf-lib";

import type {
  PdfBinderA4Options,
  PdfOutlinesOptions,
  PdfPagePlan,
  PdfWorkerInput,
  PdfWorkerResult,
} from "./types";
import { ensurePdfExtension as ensureExtension, normalizePdfRotation as normalizeRotation, pdfBinaryResult as binaryResult, sanitizePdfFileName as sanitizeFileName } from "./pdfShared";
import { copyOrFitPage } from "./pdfA4Fit.ts";
import { createOutlineEntriesForPlans, createPdfOutlines, hasPdfOutlines } from "./pdfOutlines.ts";
import { workerMessage as featureMessage } from "../../i18n/workerMessages";
import { createResultDownload } from "../../utils/resultDownload.ts";

const worker = self as unknown as DedicatedWorkerGlobalScope;
let currentLanguage: "ko" | "en" = "ko";
interface PdfDecorationOptions {
  watermarkImage?: ArrayBuffer;
  pageNumbers?: boolean;
  outlines?: PdfOutlinesOptions;
  a4Fit?: PdfBinderA4Options;
}
type PdfWorkerReply = PdfWorkerResult | { outlines: Record<string, boolean> };

worker.onmessage = async (event: MessageEvent) => {
  try {
    currentLanguage = event.data.language === "en" ? "en" : "ko";
    const { type } = event.data as { type: string };
    let result: PdfWorkerReply;
    if (type === "merge") result = await mergePages(event.data);
    else if (type === "export-groups") result = await exportGroups(event.data);
    else if (type === "images-to-pdf") result = await buildImagePdf(event.data);
    else if (type === "combine-ocr-pdfs") result = await combineOcrPdfs(event.data);
    else if (type === "detect-outlines") result = await detectOutlines(event.data);
    else throw new PdfWorkerError(featureMessage(currentLanguage, "pdf.messages.pdf.unsupportedPdfOperation"), "UNSUPPORTED_REQUEST");
    const transfer: Transferable[] = "buffer" in result && result.buffer ? [result.buffer] : [];
    worker.postMessage({ type: "result", result }, transfer);
  } catch (error) {
    const normalized = normalizeError(error);
    worker.postMessage({ type: "error", error: normalized });
  }
};

function progress(value: number, message: string) {
  worker.postMessage({ type: "progress", progress: Math.round(value), message });
}

async function mergePages(data: {
  inputs: PdfWorkerInput[];
  pages: PdfPagePlan[];
  fileName: string;
  options?: PdfDecorationOptions;
}): Promise<PdfWorkerResult> {
  if (!data.pages.length) throw new PdfWorkerError(featureMessage(currentLanguage, "pdf.messages.pdf.thereAreNoPagesToExport"), "NO_PAGES");
  progress(4, featureMessage(currentLanguage, "pdf.messages.pdf.readingSourcePdfs"));
  const sources = await loadSources(data.inputs, 8, 22);
  const output = await createPlannedPdf(sources, data.pages, (index) => {
    progress(30 + ((index + 1) / data.pages.length) * 58, featureMessage(currentLanguage, "pdf.messages.pdf.placingPage", { p0: index + 1, p1: data.pages.length }));
  }, data.options?.a4Fit);
  if (data.options?.outlines?.enabled) {
    const pageRefs = output.getPages().map((page) => page.ref);
    const fallbackNames = Object.fromEntries(data.inputs.map((input) => [input.id, input.name]));
    const entries = createOutlineEntriesForPlans(data.pages, pageRefs, {
      titles: data.options.outlines.titles,
      fallbackNames,
    });
    createPdfOutlines(output, entries, { openPane: data.options.outlines.pageMode ?? true });
  }
  await decoratePdf(output, data.options);
  progress(92, featureMessage(currentLanguage, "pdf.messages.pdf.writingPageOrderAndRotationsToThePdf"));
  const bytes = await output.save({ useObjectStreams: true });
  return pdfResult(bytes, ensureExtension(data.fileName, "pdf"), [
    featureMessage(currentLanguage, "pdf.messages.pdf.editingAPdfInvalidatesItsDigitalSignatures"),
    featureMessage(currentLanguage, "pdf.messages.pdf.formsBookmarksAttachmentsAndSomeAdvancedPdfObjects"),
  ]);
}

async function exportGroups(data: {
  inputs: PdfWorkerInput[];
  groups: Array<{ fileName: string; pages: PdfPagePlan[] }>;
  archiveName: string;
  splitPdfFallback: string;
  options?: PdfDecorationOptions;
}): Promise<PdfWorkerResult> {
  if (!data.groups.length) throw new PdfWorkerError(featureMessage(currentLanguage, "pdf.messages.pdf.thereAreNoPdfGroupsToExport"), "NO_GROUPS");
  if (data.groups.some((group) => !group.pages.length)) throw new PdfWorkerError(featureMessage(currentLanguage, "pdf.messages.pdf.aPdfGroupContainsNoPages"), "EMPTY_GROUP");
  progress(3, featureMessage(currentLanguage, "pdf.messages.pdf.readingSourcePdfs"));
  const sources = await loadSources(data.inputs, 3, 20);
  const archiveFiles: Array<{ fileName: string; blob: Blob }> = [];
  for (let groupIndex = 0; groupIndex < data.groups.length; groupIndex += 1) {
    const group = data.groups[groupIndex];
    const output = await createPlannedPdf(sources, group.pages, (pageIndex) => {
      const groupProgress = (groupIndex + (pageIndex + 1) / group.pages.length) / data.groups.length;
      progress(23 + groupProgress * 62, featureMessage(currentLanguage, "pdf.messages.pdf.buildingPage", { p0: groupIndex + 1, p1: data.groups.length, p2: group.fileName, p3: pageIndex + 1, p4: group.pages.length }));
    }, data.options?.a4Fit);
    await decoratePdf(output, data.options);
    archiveFiles.push({
      fileName: ensureExtension(sanitizeFileName(group.fileName, data.splitPdfFallback), "pdf"),
      blob: new Blob([await output.save({ useObjectStreams: true })], { type: "application/pdf" }),
    });
  }
  if (archiveFiles.length > 1) progress(88, featureMessage(currentLanguage, "pdf.messages.pdf.packingPdfsIntoAZip", { p0: data.groups.length }));
  const output = await createResultDownload(
    archiveFiles, ensureExtension(data.archiveName, "zip"),
    undefined,
    ({ loadedBytes, totalBytes }) => {
      const percent = (loadedBytes / totalBytes) * 100;
      progress(88 + percent * 0.1, featureMessage(currentLanguage, "pdf.messages.pdf.compressingZip", { p0: Math.round(percent) }));
    },
    { level: 6 },
  );
  return binaryResult(await output.blob.arrayBuffer(), output.fileName, output.blob.type, [
    featureMessage(currentLanguage, "pdf.messages.pdf.editingAPdfInvalidatesItsDigitalSignatures"),
    featureMessage(currentLanguage, "pdf.messages.pdf.formsBookmarksAttachmentsAndSomeAdvancedPdfObjects"),
  ]);
}

async function decoratePdf(document: PDFDocument, options?: PdfDecorationOptions) {
  if (!options?.pageNumbers && !options?.watermarkImage) return;
  const font = options.pageNumbers ? await document.embedFont(StandardFonts.Helvetica) : undefined;
  const watermark = options.watermarkImage ? await document.embedPng(options.watermarkImage) : undefined;
  const pages = document.getPages();
  pages.forEach((page, index) => {
    const { width, height } = page.getSize();
    if (watermark) {
      const targetWidth = Math.min(width * 0.72, watermark.width * 0.55);
      const targetHeight = targetWidth * watermark.height / watermark.width;
      page.drawImage(watermark, {
        x: (width - targetWidth) / 2,
        y: (height - targetHeight) / 2,
        width: targetWidth,
        height: targetHeight,
        rotate: degrees(-32),
        opacity: 0.2,
      });
    }
    if (font) {
      const label = `${index + 1} / ${pages.length}`;
      const size = 9;
      page.drawText(label, { x: (width - font.widthOfTextAtSize(label, size)) / 2, y: 12, size, font, color: rgb(0.35, 0.35, 0.38), opacity: 0.9 });
    }
  });
}

async function loadSources(inputs: PdfWorkerInput[], progressStart: number, progressSize: number) {
  const sources = new Map<string, PDFDocument>();
  for (let index = 0; index < inputs.length; index += 1) {
    const input = inputs[index];
    sources.set(input.id, await loadPdf(input.buffer));
    progress(progressStart + ((index + 1) / inputs.length) * progressSize, featureMessage(currentLanguage, "pdf.messages.pdf.ready", { p0: index + 1, p1: inputs.length, p2: input.name }));
  }
  return sources;
}

async function createPlannedPdf(
  sources: Map<string, PDFDocument>,
  pages: PdfPagePlan[],
  onPage?: (pageIndex: number) => void,
  a4Fit?: PdfBinderA4Options,
) {
  const output = await PDFDocument.create();
  copyDocumentMetadata(pages[0] ? sources.get(pages[0].sourceId) : undefined, output);
  for (let index = 0; index < pages.length; index += 1) {
    const plan = pages[index];
    const source = sources.get(plan.sourceId);
    if (!source) throw new PdfWorkerError(featureMessage(currentLanguage, "pdf.messages.pdf.theSourcePageCouldNotBeFound"), "SOURCE_NOT_FOUND");
    await copyOrFitPage(output, source, plan, a4Fit);
    onPage?.(index);
  }
  return output;
}

async function detectOutlines(data: { inputs: PdfWorkerInput[] }): Promise<{ outlines: Record<string, boolean> }> {
  const outlines: Record<string, boolean> = {};
  for (const input of data.inputs) {
    const document = await loadPdf(input.buffer);
    outlines[input.id] = hasPdfOutlines(document);
  }
  return { outlines };
}

async function buildImagePdf(data: {
  inputs: PdfWorkerInput[];
  pageMode: "a4" | "letter" | "image";
  layout?: import("./imagePdfLayout.ts").ImagePdfLayoutOptions;
  fileName: string;
  options?: PdfDecorationOptions;
}): Promise<PdfWorkerResult> {
  if (!data.inputs.length) throw new PdfWorkerError(featureMessage(currentLanguage, "pdf.messages.pdf.thereAreNoImagesToConvert"), "NO_IMAGES");
  // Keep the pinned legacy merge worker header untouched; image conversion owns its own imports.
  const { computeImagePdfPlacement } = await import("./imagePdfLayout.ts");
  const { clip, endPath, popGraphicsState, pushGraphicsState, rectangle } = await import("pdf-lib");
  const output = await PDFDocument.create();
  const layout: import("./imagePdfLayout.ts").ImagePdfLayoutOptions = data.layout ?? {
    pageSize: data.pageMode, orientation: "auto", margin: "normal", fitMode: "contain",
  };
  for (let index = 0; index < data.inputs.length; index += 1) {
    const input = data.inputs[index];
    const imageType = detectImageType(input.buffer);
    if (!imageType) throw new PdfWorkerError(featureMessage(currentLanguage, "pdf.messages.pdf.thisIsNotAJpgOrPngImage", { p0: input.name }), "UNSUPPORTED_IMAGE");
    let image;
    try { image = imageType === "png" ? await output.embedPng(input.buffer) : await output.embedJpg(input.buffer); }
    catch (cause) {
      throw Object.assign(new PdfWorkerError(featureMessage(currentLanguage, "pdf.imageInput.embedFailure", { index: index+1, name: input.name }), "INVALID_IMAGE"),
        { imageId: input.id, stage: "embed", errorName: cause instanceof Error ? cause.name : "Error" });
    }
    const placement = computeImagePdfPlacement(image.width * 0.75, image.height * 0.75, layout);
    const page = output.addPage([placement.pageWidth, placement.pageHeight]);
    if (placement.clipRect) {
      const { x, y, width, height } = placement.clipRect;
      page.pushOperators(pushGraphicsState(), rectangle(x, y, width, height), clip(), endPath());
    }
    page.drawImage(image, { x: placement.drawX, y: placement.drawY, width: placement.drawWidth, height: placement.drawHeight });
    if (placement.clipRect) page.pushOperators(popGraphicsState());
    progress(8 + ((index + 1) / data.inputs.length) * 82, featureMessage(currentLanguage, "pdf.messages.pdf.placed", { p0: index + 1, p1: data.inputs.length, p2: input.name }));
  }
  await decoratePdf(output, data.options);
  let bytes: Uint8Array;
  progress(94, featureMessage(currentLanguage, "pdf.imageInput.saving"));
  try { bytes = await output.save({ useObjectStreams: true }); }
  catch (cause) { throw Object.assign(new PdfWorkerError(featureMessage(currentLanguage, "pdf.imageInput.saveFailure"), "PDF_SAVE_FAILED"),
    { stage: "save", errorName: cause instanceof Error ? cause.name : "Error" }); }
  return pdfResult(bytes, ensureExtension(data.fileName, "pdf"), [
    featureMessage(currentLanguage, "pdf.messages.pdf.imageBasedCompressionRedrawsPagesSoSearchableText"),
  ]);
}

async function combineOcrPdfs(data: { buffers: ArrayBuffer[]; fileName: string }): Promise<PdfWorkerResult> {
  if (!data.buffers.length) throw new PdfWorkerError(featureMessage(currentLanguage, "pdf.messages.pdf.thereAreNoSearchablePdfPages"), "NO_PAGES");
  const output = await PDFDocument.create();
  for (let index = 0; index < data.buffers.length; index += 1) {
    const source = await loadPdf(data.buffers[index]);
    const copied = await output.copyPages(source, source.getPageIndices());
    copied.forEach((page) => output.addPage(page));
    progress(8 + ((index + 1) / data.buffers.length) * 82, featureMessage(currentLanguage, "pdf.messages.pdf.combiningOcrPage", { p0: index + 1, p1: data.buffers.length }));
  }
  return pdfResult(await output.save(), ensureExtension(data.fileName, "pdf"), [
    featureMessage(currentLanguage, "pdf.messages.pdf.searchablePdfsRebuildEveryPageAsAnImage"),
    featureMessage(currentLanguage, "pdf.messages.pdf.recognizedTextMayDifferFromTheSourceDepending"),
  ]);
}

async function loadPdf(buffer: ArrayBuffer) {
  try {
    return await PDFDocument.load(buffer, { ignoreEncryption: false, updateMetadata: false });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/encrypt/i.test(message)) throw new PdfWorkerError(featureMessage(currentLanguage, "pdf.messages.pdf.passwordProtectedPdfsCannotBeEditedTryAgain"), "ENCRYPTED_PDF");
    throw new PdfWorkerError(featureMessage(currentLanguage, "pdf.messages.pdf.unableToReadThePdfItMayBe"), "INVALID_PDF");
  }
}

function pdfResult(bytes: Uint8Array, fileName: string, warnings: string[]) {
  return binaryResult(bytes, fileName, "application/pdf", warnings);
}

function detectImageType(buffer: ArrayBuffer): "png" | "jpeg" | undefined {
  const bytes = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 12));
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return "png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  return undefined;
}

function copyDocumentMetadata(source: PDFDocument | undefined, output: PDFDocument) {
  if (!source) return;
  const values = [
    [source.getTitle(), (value: string) => output.setTitle(value)],
    [source.getAuthor(), (value: string) => output.setAuthor(value)],
    [source.getSubject(), (value: string) => output.setSubject(value)],
    [source.getCreator(), (value: string) => output.setCreator(value)],
    [source.getProducer(), (value: string) => output.setProducer(value)],
  ] as const;
  values.forEach(([value, setter]) => { if (value) setter(value); });
  const keywords = source.getKeywords();
  if (keywords) output.setKeywords(keywords.split(/[,;]\s*/).filter(Boolean));
  const created = source.getCreationDate();
  const modified = source.getModificationDate();
  if (created) output.setCreationDate(created);
  if (modified) output.setModificationDate(modified);
}

class PdfWorkerError extends Error {
  constructor(message: string, public code?: string) {
    super(message);
  }
}

function normalizeError(error: unknown) {
  if (error instanceof PdfWorkerError) return { ...error, message: error.message, code: error.code };
  const message = error instanceof Error ? error.message : featureMessage(currentLanguage, "pdf.messages.pdf.anUnknownErrorOccurredWhileProcessingThePdf");
  return { message, code: "PDF_PROCESSING_ERROR" };
}

export {};
