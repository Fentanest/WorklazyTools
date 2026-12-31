/// <reference lib="webworker" />

import { PDFDocument } from "pdf-lib";

import type {
  PdfBinderA4Options,
  PdfOutlinesOptions,
  PdfPagePlan,
  PdfWorkerInput,
  PdfWorkerResult,
} from "./types";
import { ensurePdfExtension as ensureExtension, pdfBinaryResult as binaryResult, sanitizePdfFileName as sanitizeFileName } from "./pdfShared";
import { PdfA4FitAppearanceError, copyOrFitPage } from "./pdfA4Fit.ts";
import { decorateBinderPdf, finalizeCompressedPdfDocument } from "./pdfCompressedFinalize.ts";
import { createOutlineEntriesForPlans, createPdfOutlines, hasPdfOutlines } from "./pdfOutlines.ts";
import { workerMessage as featureMessage } from "../../i18n/workerMessages";
import { createResultDownload } from "../../utils/resultDownload.ts";

const worker = self as unknown as DedicatedWorkerGlobalScope;
let currentLanguage: "ko" | "en" = "ko";

interface PdfBinderDecorationOptions {
  watermarkImage?: ArrayBuffer;
  pageNumbers?: boolean;
  outlines?: PdfOutlinesOptions;
  a4Fit?: PdfBinderA4Options;
}

type PdfBinderReply = PdfWorkerResult | { outlines: Record<string, boolean> };

worker.onmessage = async (event: MessageEvent) => {
  try {
    currentLanguage = event.data.language === "en" ? "en" : "ko";
    const { type } = event.data as { type: string };
    let result: PdfBinderReply;
    if (type === "merge") result = await mergePages(event.data);
    else if (type === "export-groups") result = await exportGroups(event.data);
    else if (type === "detect-outlines") result = await detectOutlines(event.data);
    else if (type === "finalize-compressed") result = await finalizeCompressed(event.data);
    else throw new PdfBinderWorkerError(featureMessage(currentLanguage, "pdf.messages.pdf.unsupportedPdfOperation"), "UNSUPPORTED_REQUEST");
    const transfer: Transferable[] = "buffer" in result && result.buffer ? [result.buffer] : [];
    worker.postMessage({ type: "result", result }, transfer);
  } catch (error) {
    worker.postMessage({ type: "error", error: normalizeError(error) });
  }
};

function progress(value: number, message: string) {
  worker.postMessage({ type: "progress", progress: Math.round(value), message });
}

async function mergePages(data: {
  inputs: PdfWorkerInput[];
  pages: PdfPagePlan[];
  fileName: string;
  options?: PdfBinderDecorationOptions;
}): Promise<PdfWorkerResult> {
  if (!data.pages.length) throw new PdfBinderWorkerError(featureMessage(currentLanguage, "pdf.messages.pdf.thereAreNoPagesToExport"), "NO_PAGES");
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
  options?: PdfBinderDecorationOptions;
}): Promise<PdfWorkerResult> {
  if (!data.groups.length) throw new PdfBinderWorkerError(featureMessage(currentLanguage, "pdf.messages.pdf.thereAreNoPdfGroupsToExport"), "NO_GROUPS");
  if (data.groups.some((group) => !group.pages.length)) throw new PdfBinderWorkerError(featureMessage(currentLanguage, "pdf.messages.pdf.aPdfGroupContainsNoPages"), "EMPTY_GROUP");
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

async function detectOutlines(data: { inputs: PdfWorkerInput[] }): Promise<{ outlines: Record<string, boolean> }> {
  const outlines: Record<string, boolean> = {};
  for (const input of data.inputs) {
    const document = await loadPdf(input.buffer);
    outlines[input.id] = hasPdfOutlines(document);
  }
  return { outlines };
}

async function finalizeCompressed(data: {
  buffer: ArrayBuffer;
  pages: PdfPagePlan[];
  sources: Array<{ id: string; name: string }>;
  fileName: string;
  options?: PdfBinderDecorationOptions;
}): Promise<PdfWorkerResult> {
  if (!data.pages.length) throw new PdfBinderWorkerError(featureMessage(currentLanguage, "pdf.messages.pdf.thereAreNoPagesToExport"), "NO_PAGES");
  progress(8, featureMessage(currentLanguage, "pdf.messages.pdf.readingSourcePdfs"));
  const compressedSource = await loadPdf(data.buffer);
  const output = await finalizeCompressedPdfDocument(compressedSource, {
    pages: data.pages,
    sources: data.sources,
    options: data.options,
    onPage: (index) => {
      progress(20 + ((index + 1) / data.pages.length) * 68, featureMessage(currentLanguage, "pdf.messages.pdf.placingPage", { p0: index + 1, p1: data.pages.length }));
    },
  });
  progress(92, featureMessage(currentLanguage, "pdf.messages.pdf.writingPageOrderAndRotationsToThePdf"));
  const bytes = await output.save({ useObjectStreams: true });
  return pdfResult(bytes, ensureExtension(data.fileName, "pdf"), [
    featureMessage(currentLanguage, "pdf.messages.pdf.imageBasedCompressionRedrawsPagesSoSearchableText"),
  ]);
}

async function decoratePdf(document: PDFDocument, options?: PdfBinderDecorationOptions) {
  await decorateBinderPdf(document, options);
}

async function loadSources(inputs: PdfWorkerInput[], start: number, span: number) {
  const map = new Map<string, PDFDocument>();
  for (let index = 0; index < inputs.length; index += 1) {
    const input = inputs[index];
    progress(start + ((index + 1) / inputs.length) * span, featureMessage(currentLanguage, "pdf.messages.pdf.reading", { p0: input.name }));
    map.set(input.id, await loadPdf(input.buffer));
  }
  return map;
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
    if (!source) throw new PdfBinderWorkerError(featureMessage(currentLanguage, "pdf.messages.pdf.theSourcePageCouldNotBeFound"), "SOURCE_NOT_FOUND");
    await copyOrFitPage(output, source, plan, a4Fit);
    onPage?.(index);
  }
  return output;
}

async function loadPdf(buffer: ArrayBuffer) {
  try {
    return await PDFDocument.load(buffer, { ignoreEncryption: false, updateMetadata: false });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/encrypt/i.test(message)) throw new PdfBinderWorkerError(featureMessage(currentLanguage, "pdf.messages.pdf.passwordProtectedPdfsCannotBeEditedTryAgain"), "ENCRYPTED_PDF");
    throw new PdfBinderWorkerError(featureMessage(currentLanguage, "pdf.messages.pdf.unableToReadThePdfItMayBe"), "INVALID_PDF");
  }
}

function pdfResult(bytes: Uint8Array, fileName: string, warnings: string[]) {
  return binaryResult(bytes, fileName, "application/pdf", warnings);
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

class PdfBinderWorkerError extends Error {
  constructor(message: string, public code?: string) {
    super(message);
  }
}

function normalizeError(error: unknown) {
  if (error instanceof PdfBinderWorkerError) return { message: error.message, code: error.code };
  if (error instanceof PdfA4FitAppearanceError) return { message: error.formatMessage(currentLanguage), code: error.code };
  const message = error instanceof Error ? error.message : featureMessage(currentLanguage, "pdf.messages.pdf.anUnknownErrorOccurredWhileProcessingThePdf");
  return { message, code: "PDF_PROCESSING_ERROR" };
}

export {};
