import { type PDFImage, type PDFPage } from "pdf-lib";

import { QR_LABEL_FONT_PATH } from "../../qr-studio/qrBulk.ts";
import { throwIfAborted, yieldBeforeResultRegistration, yieldToEventLoop } from "../../../utils/cooperativeCancel.ts";
import { finishOutputName } from "../outputName.ts";
import {
  viewportPointToPdf,
  type PdfViewportGeometry,
} from "./geometry.ts";
import type { PageSelectionState } from "./selection.ts";
import {
  addImageXObjectAtPdfCorners,
  addWatermarkXObject,
  assertBackgroundPlacementSupported,
  createTextWatermarkXObject,
  createWatermarkPlacements,
  embedWatermarkImage,
  inspectWatermarkRisksCooperatively,
  validateWatermarkResult,
  type WatermarkPlacement,
} from "./watermark.ts";
import { applyNormalizedStamp, stampPdfCorners, type StampPdfCorners } from "./stamp.ts";
import {
  hasStructureChanges,
  rebuildPdfStructure,
  PdfStructureError,
  type PdfStructureOptions,
} from "./structure.ts";
import {
  PdfRasterError,
  preflightRasterPages,
  rasterizePdf,
  type PdfRasterOptions,
} from "./raster.ts";
import { estimateRasterOutputWarning } from "./canvasPolicy.ts";
import {
  createPdfFinishResultStore,
  PdfFinishStorageError,
  type PdfFinishResultStore,
  type PdfFinishStorageMode,
} from "./resultStorage.ts";
import {
  degrees,
  embedCustomPdfFont,
  embedHelvetica,
  getPdfFontCharacterSet,
  loadPdfDocument,
  rgb,
  type PDFDocument,
} from "../../../utils/pdfFontEmbed.ts";
import {
  colorComponents,
  engineErrorForPreflight,
  pageUserUnit,
  pdfPageViewport,
  PDF_FINISH_OUTPUT_OPACITY,
  PdfFinishEngineError,
  preparePages,
  preparedTextErrors,
  validateOptions,
  type PdfFinishDecorationOptions,
  type PdfFinishEngineErrorCode,
  type PdfFinishPreflightError,
  type PdfFinishPreflightErrorCode,
  type PdfFinishPreflightResult,
  type PdfFinishTextDecorationOptions,
  type PdfFinishWarningCode,
  type PreparedPage,
} from "./engineValidation.ts";
import {
  createPageDecorationPlan,
  fontNeedsNoto,
  prepareFontDecision,
  watermarkTextOperators,
  type PageDecorationPlan,
} from "./enginePlan.ts";


export { PdfFinishEngineError, PDF_FINISH_OUTPUT_OPACITY, pdfPageViewport };
export type {
  PdfFinishDecorationOptions,
  PdfFinishEngineErrorCode,
  PdfFinishPreflightError,
  PdfFinishPreflightErrorCode,
  PdfFinishPreflightResult,
  PdfFinishTextDecorationOptions,
  PdfFinishWarningCode,
};

const FULL_NOTO_SIZE = 4_644_748;
const FULL_NOTO_SHA256 = "69975a0ac8472717870aefeab0a4d52739308d90856b9955313b2ad5e0148d68";

export interface PdfFinishInputFile {
  key: string;
  file: File;
  selection: PageSelectionState;
}

export interface PdfFinishOutput {
  key: string;
  fileName: string;
  blob: Blob;
  storage: PdfFinishStorageMode;
  dispose: () => Promise<void>;
  warnings: PdfFinishWarningCode[];
}

export interface PdfFinishProgress {
  phase: "reading" | "font" | "decorating" | "rasterizing" | "saving";
  completed: number;
  total: number;
  percent: number;
}

export interface PdfFinishEngineInput {
  files: readonly PdfFinishInputFile[];
  options: PdfFinishDecorationOptions;
  locale: string;
  signal?: AbortSignal;
  clock?: () => Date;
  onProgress?: (progress: PdfFinishProgress) => void;
  loadFontAsset?: (signal?: AbortSignal) => Promise<ArrayBuffer>;
  outputName?: { suffix: string; fallback: string };
  allowRiskyDocuments?: boolean;
  validateWatermarkOutput?: typeof validateWatermarkResult;
  resultStore?: PdfFinishResultStore;
}

export class PdfFinishCanceledError extends DOMException {
  readonly partialResults: readonly PdfFinishOutput[];

  constructor(message: string, partialResults: readonly PdfFinishOutput[]) {
    super(message, "AbortError");
    this.partialResults = [...partialResults];
  }
}

export class PdfFinishPartialError extends PdfFinishEngineError {
  readonly partialResults: readonly PdfFinishOutput[];

  constructor(code: PdfFinishEngineErrorCode, partialResults: readonly PdfFinishOutput[], cause?: unknown) {
    super(code, {}, cause);
    this.name = "PdfFinishPartialError";
    this.partialResults = [...partialResults];
  }
}

export async function pdfFinishOutputBytes(output: PdfFinishOutput) {
  return output.blob.arrayBuffer();
}

interface ImageWatermarkPlan {
  kind: "watermark-image";
  physicalPage: number;
  page: PDFPage;
  image: PDFImage;
  viewport: PdfViewportGeometry;
  watermarkPlacements: WatermarkPlacement[];
}

interface ImageStampPlan {
  kind: "stamp-image";
  physicalPage: number;
  page: PDFPage;
  image: PDFImage;
  corners: StampPdfCorners;
}

type DecorationPlan = PageDecorationPlan | ImageWatermarkPlan | ImageStampPlan;

interface BatchFontResources {
  getFontAsset: () => Promise<ArrayBuffer>;
  getCharacterSet: () => Promise<number[]>;
}

function report(input: PdfFinishEngineInput, phase: PdfFinishProgress["phase"], completed: number, total: number) {
  input.onProgress?.({ phase, completed, total, percent: total ? Math.round(completed / total * 100) : 0 });
}

function baseTextOptions(options: PdfFinishDecorationOptions): PdfFinishTextDecorationOptions {
  return {
    template: options.template,
    region: options.region === "center" ? "bottom-center" : options.region,
    fontSize: options.fontSize,
    color: options.color,
    margin: options.margin,
    startNumber: options.startNumber,
    startPage: options.startPage,
    excludeCover: options.excludeCover,
    opacity: options.opacity,
    bottomMask: options.bottomMask,
  };
}

async function defaultLoadFontAsset(signal?: AbortSignal) {
  throwIfAborted(signal);
  try {
    const response = await fetch(new URL(`${import.meta.env.BASE_URL}${QR_LABEL_FONT_PATH}`, window.location.origin), { signal });
    if (!response.ok) throw new Error("HTTP");
    const bytes = await response.arrayBuffer();
    throwIfAborted(signal);
    if (bytes.byteLength !== FULL_NOTO_SIZE) throw new Error("SIZE");
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    throwIfAborted(signal);
    const hash = [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
    if (hash !== FULL_NOTO_SHA256) throw new Error("SHA");
    return bytes;
  } catch (error) {
    throwIfAborted(signal);
    throw new PdfFinishEngineError("font-asset", {}, error);
  }
}

function isProtectedLoadError(error: unknown) {
  return error instanceof Error && /encrypt|password|permission/iu.test(`${error.name} ${error.message}`);
}

async function loadDocument(file: File, signal?: AbortSignal, structure?: PdfStructureOptions) {
  try {
    throwIfAborted(signal);
    const bytes = await file.arrayBuffer();
    throwIfAborted(signal);
    const rebuilt = hasStructureChanges(structure) ? await rebuildPdfStructure(bytes, structure!) : undefined;
    const document = rebuilt?.document ?? await loadPdfDocument(bytes);
    throwIfAborted(signal);
    return document;
  } catch (error) {
    throwIfAborted(signal);
    if (error instanceof PdfStructureError) {
      throw new PdfFinishEngineError(error.reason === "unsupported-form" ? "form-unsupported" : "structure-unsupported", {}, error);
    }
    throw new PdfFinishEngineError(isProtectedLoadError(error) ? "protected-document" : "unreadable-document", {}, error);
  }
}

async function saveDocument(document: PDFDocument) {
  try {
    return await document.save({ updateFieldAppearances: false });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    if (error instanceof PdfFinishEngineError) throw error;
    throw new PdfFinishEngineError("save-failed", {}, error);
  }
}

function addTextWarnings(target: Set<PdfFinishWarningCode>, preparedPages: readonly PreparedPage[]) {
  if (preparedPages.some(({ prepared }) => prepared.warnings.length > 0)) target.add("unknown-token");
}

function createBatchFontResources(input: PdfFinishEngineInput): BatchFontResources {
  let assetPromise: Promise<ArrayBuffer> | undefined;
  let characterSetPromise: Promise<number[]> | undefined;
  const getFontAsset = async () => {
    throwIfAborted(input.signal);
    assetPromise ??= (input.loadFontAsset ?? defaultLoadFontAsset)(input.signal);
    try {
      const bytes = await assetPromise;
      throwIfAborted(input.signal);
      return bytes;
    } catch (error) {
      throwIfAborted(input.signal);
      if (error instanceof PdfFinishEngineError) throw error;
      throw new PdfFinishEngineError("font-asset", {}, error);
    }
  };
  return {
    getFontAsset,
    getCharacterSet: async () => {
      characterSetPromise ??= getFontAsset().then((bytes) => getPdfFontCharacterSet(bytes));
      const characterSet = await characterSetPromise;
      throwIfAborted(input.signal);
      return characterSet;
    },
  };
}

function imageWatermarkError(source: PdfFinishInputFile, physicalPage: number, code: "image-format" | "empty-placement" | "tile-limit" | "invalid-layout" | "background-placement"): PdfFinishPreflightError {
  return { code, field: code === "image-format" ? "image" : "watermark", fileKey: source.key, physicalPage };
}

async function analyzeImageWatermark(
  input: PdfFinishEngineInput,
  source: PdfFinishInputFile,
  document: PDFDocument,
  warnings: Set<PdfFinishWarningCode>,
): Promise<{ document: PDFDocument; plans: ImageWatermarkPlan[]; warnings: Set<PdfFinishWarningCode>; errors: PdfFinishPreflightError[] }> {
  const settings = input.options.watermark;
  if (!settings?.image) return { document, plans: [], warnings, errors: [imageWatermarkError(source, source.selection.exactPages[0] ?? 1, "image-format")] };
  let image: PDFImage;
  try {
    image = await embedWatermarkImage(document, settings.image, input.signal);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    return { document, plans: [], warnings, errors: [imageWatermarkError(source, source.selection.exactPages[0] ?? 1, "image-format")] };
  }
  const plans: ImageWatermarkPlan[] = [];
  const errors: PdfFinishPreflightError[] = [];
  for (const physicalPage of source.selection.exactPages) {
    throwIfAborted(input.signal);
    await yieldToEventLoop();
    throwIfAborted(input.signal);
    const page = document.getPages()[physicalPage - 1];
    if (!page) throw new PdfFinishEngineError("invalid-field", { field: "selection" });
    const viewport = pdfPageViewport(page);
    const scale = Math.min(
      viewport.width * settings.sizePercent / 100 / image.width,
      viewport.height * settings.sizePercent / 100 / image.height,
    );
    const width = image.width * scale;
    const height = image.height * scale;
    const placement = createWatermarkPlacements({ viewport, width, height, settings, margin: input.options.margin });
    if (!placement.ok) {
      errors.push(imageWatermarkError(source, physicalPage, placement.error));
      continue;
    }
    try {
      if (settings.layer === "background") assertBackgroundPlacementSupported(page);
    } catch {
      errors.push(imageWatermarkError(source, physicalPage, "background-placement"));
      continue;
    }
    plans.push({ kind: "watermark-image", physicalPage, page, image, viewport, watermarkPlacements: placement.placements });
  }
  return { document, plans, warnings, errors };
}

async function analyzeStamp(
  input: PdfFinishEngineInput,
  source: PdfFinishInputFile,
  document: PDFDocument,
  warnings: Set<PdfFinishWarningCode>,
): Promise<{ document: PDFDocument; plans: ImageStampPlan[]; warnings: Set<PdfFinishWarningCode>; errors: PdfFinishPreflightError[] }> {
  const settings = input.options.stamp;
  if (!settings?.image) return { document, plans: [], warnings, errors: [imageWatermarkError(source, source.selection.exactPages[0] ?? 1, "image-format")] };
  let image: PDFImage;
  try {
    image = await embedWatermarkImage(document, settings.image, input.signal);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    return { document, plans: [], warnings, errors: [imageWatermarkError(source, source.selection.exactPages[0] ?? 1, "image-format")] };
  }
  const intrinsicAspect = image.width / image.height;
  if (!Number.isFinite(intrinsicAspect) || intrinsicAspect <= 0
      || Math.abs(intrinsicAspect / settings.placement.aspect - 1) > 0.001) {
    return { document, plans: [], warnings, errors: [imageWatermarkError(source, source.selection.exactPages[0] ?? 1, "image-format")] };
  }
  const plans: ImageStampPlan[] = [];
  for (const physicalPage of source.selection.exactPages) {
    throwIfAborted(input.signal);
    await yieldToEventLoop();
    throwIfAborted(input.signal);
    const page = document.getPages()[physicalPage - 1];
    if (!page) throw new PdfFinishEngineError("invalid-field", { field: "selection" });
    const viewport = pdfPageViewport(page);
    const applied = applyNormalizedStamp(settings.placement, viewport);
    const corners = stampPdfCorners(applied, {
      width: viewport.width,
      height: viewport.height,
      convertToPdfPoint: (x, y) => {
        const point = viewportPointToPdf(viewport.transform, x, y);
        return [point.x, point.y];
      },
    });
    plans.push({ kind: "stamp-image", physicalPage, page, image, corners });
  }
  return { document, plans, warnings, errors: [] };
}

async function analyzeDocument(
  input: PdfFinishEngineInput,
  source: PdfFinishInputFile,
  batchDate: Date,
  resources: BatchFontResources,
  fileIndex: number,
): Promise<{ document?: PDFDocument; plans: DecorationPlan[]; warnings: Set<PdfFinishWarningCode>; errors: PdfFinishPreflightError[] }> {
  const warnings = new Set<PdfFinishWarningCode>();
  const document = await loadDocument(source.file, input.signal, input.options.structure);
  if (input.options.watermark) {
    for (const warning of await inspectWatermarkRisksCooperatively(document, input.signal)) warnings.add(warning);
  }

  const fallbackText = input.options.textDecorations === undefined && !input.options.watermark && !input.options.stamp
    ? [baseTextOptions(input.options)]
    : [];
  const textDecorations = input.options.textDecorations ?? fallbackText;
  const textSources = [
    ...(input.options.watermark?.content === "text"
      ? [{ settings: baseTextOptions(input.options), watermark: input.options.watermark }]
      : []),
    ...textDecorations.map((settings) => ({ settings, watermark: undefined })),
  ].map((item) => ({ ...item, pages: preparePages(source, item.settings, input.locale, new Date(batchDate.getTime())) }));
  const preparedPages = textSources.flatMap(({ pages }) => pages);
  const textErrors = textSources.flatMap(({ settings, pages }) => preparedTextErrors(source, settings, pages));
  for (const { pages } of textSources) addTextWarnings(warnings, pages);
  if (textErrors.length > 0) return { document, plans: [], warnings, errors: textErrors };

  const needsNoto = fontNeedsNoto(preparedPages);
  let characterSet: number[] = [];
  if (needsNoto) {
    report(input, "font", fileIndex, input.files.length);
    characterSet = await resources.getCharacterSet();
  }
  const decision = preparedPages.length > 0 ? prepareFontDecision(preparedPages, characterSet) : undefined;
  if (decision?.blocked) {
    const errors = decision.missing.map((missing) => ({
      code: "missing-glyph" as const,
      field: "template" as const,
      fileKey: source.key,
      physicalPage: Number.parseInt(missing.field.replace(/^page-/u, ""), 10),
      line: missing.line,
      column: missing.column,
      codePoint: missing.codePoint,
    }));
    return { document, plans: [], warnings, errors };
  }

  throwIfAborted(input.signal);
  const font = decision
    ? decision.font === "noto"
      ? await embedCustomPdfFont(document, await resources.getFontAsset())
      : await embedHelvetica(document)
    : undefined;
  throwIfAborted(input.signal);
  if (decision?.font === "noto") warnings.add("embedded-font");

  const backgroundPlans: DecorationPlan[] = [];
  const foregroundPlans: DecorationPlan[] = [];
  const textPlans: DecorationPlan[] = [];
  const stampPlans: DecorationPlan[] = [];
  const errors: PdfFinishPreflightError[] = [];

  if (input.options.watermark?.content === "image") {
    const analyzed = await analyzeImageWatermark(input, source, document, warnings);
    errors.push(...analyzed.errors);
    (input.options.watermark.layer === "background" ? backgroundPlans : foregroundPlans).push(...analyzed.plans);
  }
  for (const { settings, watermark, pages } of textSources) {
    if (!font) throw new PdfFinishEngineError("invalid-layout");
    const target = watermark
      ? watermark.layer === "background" ? backgroundPlans : foregroundPlans
      : textPlans;
    for (const preparedPage of pages) {
      throwIfAborted(input.signal);
      await yieldToEventLoop();
      throwIfAborted(input.signal);
      const plan = createPageDecorationPlan(document, source, preparedPage, settings, font, watermark);
      if ("code" in plan) errors.push(plan);
      else {
        target.push(plan);
        for (const warning of plan.warnings) warnings.add(warning);
      }
    }
  }
  if (input.options.stamp) {
    const analyzed = await analyzeStamp(input, source, document, warnings);
    errors.push(...analyzed.errors);
    stampPlans.push(...analyzed.plans);
  }
  return { document, plans: [...backgroundPlans, ...foregroundPlans, ...textPlans, ...stampPlans], warnings, errors };
}

function preflightRasterDocument(source: PdfFinishInputFile, document: PDFDocument, options: PdfRasterOptions) {
  const raster = preflightRasterPages(source.selection.exactPages.map((pageNumber) => {
    const page = document.getPages()[pageNumber - 1];
    if (!page) throw new PdfFinishEngineError("invalid-field", { field: "selection" });
    const viewport = pdfPageViewport(page);
    return { pageNumber, widthPoints: viewport.width, heightPoints: viewport.height };
  }), options.dpi);
  const outputWarning = raster.supported ? estimateRasterOutputWarning({
    pages: raster.plans.map(({ measurement, appliedDpi }) => ({ pixels: measurement.pixels, dpi: appliedDpi })),
    format: options.format,
    inputBytes: source.file.size,
  }) : undefined;
  return { raster, outputWarning };
}

async function decorateDocument(input: PdfFinishEngineInput, plans: readonly DecorationPlan[], warnings: Set<PdfFinishWarningCode>, completed: { value: number }, total: number) {
  for (const plan of plans) {
    throwIfAborted(input.signal);
    await yieldToEventLoop();
    throwIfAborted(input.signal);
    const watermark = input.options.watermark;
    if (plan.kind === "stamp-image") {
      await addImageXObjectAtPdfCorners(plan.page, plan.image.ref, plan.corners, input.signal);
    } else if (plan.kind === "watermark-image") {
      if (!watermark) throw new PdfFinishEngineError("invalid-layout");
      await addWatermarkXObject(plan.page, plan.image.ref, 1, 1, plan.viewport, plan.watermarkPlacements, watermark.opacity, watermark.layer, input.signal);
    } else if (plan.kind === "watermark-text") {
      if (!watermark || !plan.watermarkPlacements || !plan.watermarkWidth || !plan.watermarkHeight || !plan.watermarkBBoxHeight) throw new PdfFinishEngineError("invalid-layout");
      const form = createTextWatermarkXObject(
        plan.page.doc,
        plan.font.ref,
        watermarkTextOperators(plan),
        plan.watermarkWidth,
        plan.watermarkBBoxHeight,
      );
      await addWatermarkXObject(plan.page, form.reference, plan.watermarkWidth, plan.watermarkHeight, plan.viewport, plan.watermarkPlacements, watermark.opacity, watermark.layer, input.signal);
    } else {
      if (plan.bottomMask) {
        plan.page.drawRectangle({
          x: plan.bottomMask.x,
          y: plan.bottomMask.y,
          width: plan.bottomMask.width,
          height: plan.bottomMask.height,
          color: rgb(1, 1, 1),
          opacity: 1,
        });
      }
      const color = colorComponents(plan.color);
      const unit = pageUserUnit(plan.page);
      for (const run of plan.runs) {
        const point = viewportPointToPdf(plan.viewport.transform, run.x, plan.viewport.height - run.y);
        plan.page.drawText(run.text, {
          x: point.x,
          y: point.y,
          size: plan.fontSize / unit,
          font: plan.font,
          color: rgb(...color),
          rotate: degrees(plan.textRotation),
          opacity: plan.opacity,
        });
      }
    }
    completed.value += 1;
    report(input, "decorating", completed.value, total);
  }
}

export async function preflightPdfFiles(input: PdfFinishEngineInput): Promise<PdfFinishPreflightResult> {
  validateOptions(input.options);
  if (!input.files.length || input.files.some(({ selection }) => !selection.canExecute || selection.exactPages.length === 0)) {
    throw new PdfFinishEngineError("invalid-field", { field: "selection" });
  }
  const batchDate = (input.clock ?? (() => new Date()))();
  if (!(batchDate instanceof Date) || Number.isNaN(batchDate.getTime())) throw new PdfFinishEngineError("invalid-field", { field: "clock" });
  const resources = createBatchFontResources(input);
  const warnings = new Set<PdfFinishWarningCode>();
  const errors: PdfFinishPreflightError[] = [];
  let embeddedFontOutputCount = 0;
  for (const [fileIndex, source] of input.files.entries()) {
    throwIfAborted(input.signal);
    await yieldToEventLoop();
    throwIfAborted(input.signal);
    const analyzed = await analyzeDocument(input, source, batchDate, resources, fileIndex);
    for (const warning of analyzed.warnings) warnings.add(warning);
    if (analyzed.warnings.has("embedded-font")) embeddedFontOutputCount += 1;
    errors.push(...analyzed.errors);
    if (input.options.raster?.enabled && analyzed.document) {
      const { raster, outputWarning } = preflightRasterDocument(source, analyzed.document, input.options.raster);
      if (!raster.supported) {
        errors.push({
          code: "raster-unsupported",
          field: "raster",
          fileKey: source.key,
          physicalPage: raster.unsupportedPage ?? source.selection.exactPages[0],
        });
      } else {
        if (raster.plans.some(({ downgraded }) => downgraded)) warnings.add("raster-dpi-lowered");
        if (outputWarning?.warn) warnings.add("raster-output-large");
      }
    }
  }
  return { errors, warnings: [...warnings], embeddedFontOutputCount };
}

export async function finishPdfFiles(input: PdfFinishEngineInput): Promise<PdfFinishOutput[]> {
  validateOptions(input.options);
  if (!input.files.length || input.files.some(({ selection }) => !selection.canExecute || selection.exactPages.length === 0)) {
    throw new PdfFinishEngineError("invalid-field", { field: "selection" });
  }
  const batchDate = (input.clock ?? (() => new Date()))();
  if (!(batchDate instanceof Date) || Number.isNaN(batchDate.getTime())) throw new PdfFinishEngineError("invalid-field", { field: "clock" });
  const fallbackCount = input.options.textDecorations === undefined && !input.options.watermark && !input.options.stamp ? 1 : 0;
  const decorationCount = (input.options.textDecorations?.length ?? fallbackCount)
    + (input.options.watermark ? 1 : 0)
    + (input.options.stamp ? 1 : 0);
  const total = input.files.reduce((sum, { selection }) => sum + selection.exactPages.length * decorationCount, 0);
  const completed = { value: 0 };
  const resources = createBatchFontResources(input);
  const outputs: PdfFinishOutput[] = [];
  let resultStore = input.resultStore;
  try {
    resultStore ??= await createPdfFinishResultStore();
    for (const [fileIndex, source] of input.files.entries()) {
      throwIfAborted(input.signal);
      await yieldToEventLoop();
      throwIfAborted(input.signal);
      report(input, "reading", fileIndex, input.files.length);
      throwIfAborted(input.signal);
      const analyzed = await analyzeDocument(input, source, batchDate, resources, fileIndex);
      if (analyzed.errors.length > 0) throw engineErrorForPreflight(analyzed.errors);
      if (input.options.watermark && [...analyzed.warnings].some((warning) => warning.startsWith("risky-")) && !input.allowRiskyDocuments) {
        throw new PdfFinishEngineError("risk-confirmation-required");
      }
      const document = analyzed.document;
      if (!document) throw new PdfFinishEngineError("invalid-layout");
      if (input.options.raster?.enabled) {
        const { raster, outputWarning } = preflightRasterDocument(source, document, input.options.raster);
        if (!raster.supported) throw new PdfFinishEngineError("raster-unsupported", { physicalPage: raster.unsupportedPage });
        if (raster.plans.some(({ downgraded }) => downgraded)) analyzed.warnings.add("raster-dpi-lowered");
        if (outputWarning?.warn) analyzed.warnings.add("raster-output-large");
      }
      await decorateDocument(input, analyzed.plans, analyzed.warnings, completed, total);
      throwIfAborted(input.signal);
      report(input, "saving", fileIndex, input.files.length);
      // Let the saving state paint before pdf-lib enters its indivisible
      // serialization step. That step cannot be interrupted synchronously, so a
      // large document must at least retain visible, truthful progress.
      await yieldToEventLoop();
      throwIfAborted(input.signal);
      let bytes = await saveDocument(document);
      throwIfAborted(input.signal);
      if (input.options.watermark || input.options.stamp) {
        try {
          await (input.validateWatermarkOutput ?? validateWatermarkResult)(bytes, source.selection.totalPages, source.selection.exactPages, input.options.watermark?.layer ?? "foreground", input.signal);
        } catch (error) {
          if (error instanceof Error && error.name === "AbortError") throw error;
          throw new PdfFinishEngineError("output-validation", {}, error);
        }
        throwIfAborted(input.signal);
      }
      if (input.options.raster?.enabled) {
        try {
          const raster = await rasterizePdf({
            bytes,
            selectedPages: source.selection.exactPages,
            options: input.options.raster,
            language: input.locale.toLowerCase().startsWith("ko") ? "ko" : "en",
            signal: input.signal,
            onPage: (rasterCompleted, rasterTotal) => report(input, "rasterizing", rasterCompleted, rasterTotal),
          });
          bytes = raster.bytes;
          if (raster.downgradedPages.length) analyzed.warnings.add("raster-dpi-lowered");
        } catch (error) {
          if (error instanceof Error && error.name === "AbortError") throw error;
          if (error instanceof PdfRasterError && ["unsupported-page", "canvas"].includes(error.reason)) {
            throw new PdfFinishEngineError("raster-unsupported", { physicalPage: error.pageNumber }, error);
          }
          throw new PdfFinishEngineError("raster-failed", {}, error);
        }
      }
      await yieldBeforeResultRegistration(input.signal);
      let stored;
      try {
        stored = await resultStore.store(bytes, finishOutputName(source.file.name, input.locale, input.outputName), input.signal);
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") throw error;
        if (error instanceof PdfFinishStorageError) {
          throw new PdfFinishPartialError(error.reason === "memory-limit" ? "result-memory-limit" : "result-storage", outputs, error);
        }
        if (error instanceof PdfFinishEngineError) throw error;
        throw new PdfFinishEngineError("save-failed", {}, error);
      }
      outputs.push({
        key: source.key,
        fileName: finishOutputName(source.file.name, input.locale, input.outputName),
        blob: stored.blob,
        storage: stored.mode,
        dispose: stored.dispose,
        warnings: [...analyzed.warnings],
      });
    }
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError" && outputs.length > 0) {
      throw new PdfFinishCanceledError(error.message, outputs);
    }
    if (outputs.length > 0 && !(error instanceof PdfFinishPartialError)) {
      // Only the read/save boundaries can attribute a failure to those stages.
      // Unknown processing failures use the same code with or without results.
      const code = error instanceof PdfFinishEngineError ? error.code : "processing-failed";
      throw new PdfFinishPartialError(code, outputs, error);
    }
    if (outputs.length === 0) await resultStore?.dispose();
    if (error instanceof Error && error.name === "AbortError") throw error;
    if (error instanceof PdfFinishEngineError) throw error;
    throw new PdfFinishEngineError("processing-failed", {}, error);
  }
  return outputs;
}
