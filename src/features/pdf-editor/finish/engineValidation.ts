import { PDFName, PDFNumber, type PDFPage } from "pdf-lib";

import {
  FILENAME_LIMIT_MAX,
  FILENAME_LIMIT_MIN,
  filenameBaseName,
  truncateFilenameByGraphemes,
} from "./tokens.ts";
import { displayNumber, tokenPageCount } from "./selection.ts";
import { preprocessText, type PreparedText } from "./text.ts";
import type { FinishRegion, PdfPageRotation, PdfViewportGeometry } from "./geometry.ts";
import type { PdfWatermarkSettings, WatermarkRiskCode } from "./watermark.ts";
import type { PdfStampSettings } from "./stamp.ts";
import type { PdfStructureOptions } from "./structure.ts";
import type { PdfRasterOptions } from "./raster.ts";
import { isValidBottomMask, type PdfBottomMaskOptions } from "./bottomMask.ts";
import type { PdfFinishInputFile } from "./engine.ts";

export const PDF_FINISH_OUTPUT_OPACITY = 0.9;

export type PdfFinishEngineErrorCode =
  | "protected-document"
  | "unreadable-document"
  | "save-failed"
  | "processing-failed"
  | "invalid-field"
  | "control-character"
  | "date-format"
  | "missing-glyph"
  | "narrow-region"
  | "invalid-margin"
  | "invalid-layout"
  | "font-asset"
  | "image-format"
  | "empty-text"
  | "empty-placement"
  | "tile-limit"
  | "background-placement"
  | "risk-confirmation-required"
  | "structure-unsupported"
  | "form-unsupported"
  | "raster-unsupported"
  | "raster-failed"
  | "result-memory-limit"
  | "result-storage"
  | "output-validation";

export class PdfFinishEngineError extends Error {
  readonly code: PdfFinishEngineErrorCode;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(code: PdfFinishEngineErrorCode, details: Readonly<Record<string, unknown>> = {}, cause?: unknown) {
    super(`PDF_FINISH_${code.toUpperCase().replaceAll("-", "_")}`, cause === undefined ? undefined : { cause });
    this.name = "PdfFinishEngineError";
    this.code = code;
    this.details = details;
  }
}

export type PdfFinishWarningCode =
  | "unknown-token"
  | "horizontal-overflow"
  | "vertical-overflow"
  | "embedded-font"
  | "raster-dpi-lowered"
  | "raster-output-large"
  | WatermarkRiskCode;

export type PdfFinishPreflightErrorCode =
  | "control-character"
  | "date-format"
  | "missing-glyph"
  | "narrow-region"
  | "invalid-margin"
  | "invalid-layout"
  | "image-format"
  | "empty-text"
  | "empty-placement"
  | "tile-limit"
  | "background-placement"
  | "raster-unsupported";

export interface PdfFinishPreflightError {
  code: PdfFinishPreflightErrorCode;
  field: "template" | "fontSize" | "margin" | "watermark" | "image" | "raster";
  fileKey: string;
  physicalPage: number;
  line?: number;
  column?: number;
  codePoint?: number;
  token?: string;
}

export interface PdfFinishPreflightResult {
  errors: PdfFinishPreflightError[];
  warnings: PdfFinishWarningCode[];
  embeddedFontOutputCount: number;
}

export interface PdfFinishTextDecorationOptions {
  template: string;
  region: FinishRegion;
  fontSize: number;
  color: string;
  margin: number;
  startNumber: number;
  startPage: number;
  excludeCover: boolean;
  opacity?: number;
  bottomMask?: PdfBottomMaskOptions;
  // Header-footer filename policy marker. Absent = legacy width ellipsis;
  // { limit: null } = fit the filename cell without character truncation;
  // { limit: 1..1000 } = grapheme truncation, then width fit.
  // Only the header decoration carries it; base inheritance, fallback and
  // watermark copies never propagate it, so page-number and watermark
  // filename tokens are unaffected.
  filenamePolicy?: { limit: number | null };
}

export interface PdfFinishDecorationOptions extends Omit<PdfFinishTextDecorationOptions, "region"> {
  region: FinishRegion | "center";
  textDecorations?: readonly PdfFinishTextDecorationOptions[];
  watermark?: PdfWatermarkSettings;
  stamp?: PdfStampSettings;
  structure?: PdfStructureOptions;
  raster?: PdfRasterOptions;
}

export interface PreparedPage {
  physicalPage: number;
  prepared: PreparedText;
}

export function validateFilenamePolicy(options: PdfFinishDecorationOptions) {
  for (const decoration of [options, ...(options.textDecorations ?? [])]) {
    const policy = decoration.filenamePolicy;
    if (policy === undefined) continue;
    if (policy.limit !== null
      && (!Number.isSafeInteger(policy.limit) || policy.limit < FILENAME_LIMIT_MIN || policy.limit > FILENAME_LIMIT_MAX)) {
      throw new PdfFinishEngineError("invalid-field", { field: "template" });
    }
  }
}

export function validateOptions(options: PdfFinishDecorationOptions) {
  validateFilenamePolicy(options);
  for (const decoration of [options, ...(options.textDecorations ?? [])]) {
    if (!Number.isFinite(decoration.fontSize) || decoration.fontSize < 6 || decoration.fontSize > 72) throw new PdfFinishEngineError("invalid-field", { field: "fontSize" });
    if (!Number.isFinite(decoration.margin) || decoration.margin < 0 || decoration.margin > 144) throw new PdfFinishEngineError("invalid-field", { field: "margin" });
    if (!Number.isSafeInteger(decoration.startNumber)) throw new PdfFinishEngineError("invalid-field", { field: "startNumber" });
    if (!Number.isSafeInteger(decoration.startPage) || decoration.startPage < 1) throw new PdfFinishEngineError("invalid-field", { field: "startPage" });
    if (!/^#[0-9a-f]{6}$/iu.test(decoration.color)) throw new PdfFinishEngineError("invalid-field", { field: "color" });
    if (decoration.opacity !== undefined && (!Number.isFinite(decoration.opacity) || decoration.opacity < 0 || decoration.opacity > 1)) {
      throw new PdfFinishEngineError("invalid-field", { field: "opacity" });
    }
    if (decoration.bottomMask !== undefined && !isValidBottomMask(decoration.bottomMask)) {
      throw new PdfFinishEngineError("invalid-field", { field: "bottomMask" });
    }
  }
  if (options.textDecorations?.some(({ region }) => !("top-left top-center top-right bottom-left bottom-center bottom-right".split(" ") as FinishRegion[]).includes(region))) {
    throw new PdfFinishEngineError("invalid-field", { field: "region" });
  }
  if (options.structure && !(["preserve", "remove", "flatten"] as const).includes(options.structure.formMode)) {
    throw new PdfFinishEngineError("invalid-field", { field: "structure" });
  }
  if (options.raster && (typeof options.raster.enabled !== "boolean"
      || !([150, 200, 300] as const).includes(options.raster.dpi)
      || !(["png", "jpeg"] as const).includes(options.raster.format))) {
    throw new PdfFinishEngineError("invalid-field", { field: "raster" });
  }
  if (options.stamp) {
    const { placement } = options.stamp;
    if (!options.stamp.image
        || [placement.cx, placement.cy, placement.rw, placement.aspect].some((value) => !Number.isFinite(value))
        || placement.cx < 0 || placement.cx > 1
        || placement.cy < 0 || placement.cy > 1
        || placement.rw <= 0 || placement.rw > 1
        || placement.aspect <= 0) {
      throw new PdfFinishEngineError("invalid-field", { field: "stamp" });
    }
  }
  const watermark = options.watermark;
  if (!watermark) return;
  if (!(["text", "image"] as const).includes(watermark.content)
      || !(["background", "foreground"] as const).includes(watermark.layer)
      || !(["single", "tile"] as const).includes(watermark.pattern)
      || !(["top-left", "top-center", "top-right", "center", "bottom-left", "bottom-center", "bottom-right"] as const).includes(watermark.region)) {
    throw new PdfFinishEngineError("invalid-field", { field: "watermark" });
  }
  if (!Number.isFinite(watermark.rotation) || watermark.rotation < -180 || watermark.rotation > 180
      || !Number.isFinite(watermark.opacity) || watermark.opacity < 0.01 || watermark.opacity > 1
      || !Number.isFinite(watermark.sizePercent) || watermark.sizePercent < 1 || watermark.sizePercent > 100
      || !Number.isFinite(watermark.gap) || watermark.gap < 0 || watermark.gap > 2_000
      || !Number.isFinite(watermark.offsetX) || watermark.offsetX < -2_000 || watermark.offsetX > 2_000
      || !Number.isFinite(watermark.offsetY) || watermark.offsetY < -2_000 || watermark.offsetY > 2_000) {
    throw new PdfFinishEngineError("invalid-field", { field: "watermark" });
  }
  if (watermark.content === "image" && !watermark.image) throw new PdfFinishEngineError("image-format", { field: "image" });
}

export function colorComponents(value: string) {
  return [1, 3, 5].map((offset) => Number.parseInt(value.slice(offset, offset + 2), 16) / 255) as [number, number, number];
}

export function normalizeRotation(value: number): PdfPageRotation {
  const normalized = (Math.round(value / 90) * 90 % 360 + 360) % 360;
  if (normalized === 0 || normalized === 90 || normalized === 180 || normalized === 270) return normalized;
  return 0;
}

export function pageUserUnit(page: PDFPage) {
  const raw = page.node.get(PDFName.of("UserUnit"));
  const resolved = raw ? page.doc.context.lookup(raw) : undefined;
  return resolved instanceof PDFNumber && resolved.asNumber() > 0 ? resolved.asNumber() : 1;
}

export function pdfPageViewport(page: PDFPage): PdfViewportGeometry {
  const crop = page.getCropBox();
  const media = page.getMediaBox();
  const rotation = normalizeRotation(page.getRotation().angle);
  const unit = pageUserUnit(page);
  const mediaXMin = Math.min(media.x, media.x + media.width);
  const mediaYMin = Math.min(media.y, media.y + media.height);
  const mediaXMax = Math.max(media.x, media.x + media.width);
  const mediaYMax = Math.max(media.y, media.y + media.height);
  const cropXMin = Math.min(crop.x, crop.x + crop.width);
  const cropYMin = Math.min(crop.y, crop.y + crop.height);
  const cropXMax = Math.max(crop.x, crop.x + crop.width);
  const cropYMax = Math.max(crop.y, crop.y + crop.height);
  const intersection = {
    xMin: Math.max(mediaXMin, cropXMin),
    yMin: Math.max(mediaYMin, cropYMin),
    xMax: Math.min(mediaXMax, cropXMax),
    yMax: Math.min(mediaYMax, cropYMax),
  };
  const visible = intersection.xMax > intersection.xMin && intersection.yMax > intersection.yMin
    ? intersection
    : { xMin: mediaXMin, yMin: mediaYMin, xMax: mediaXMax, yMax: mediaYMax };
  const width = visible.xMax - visible.xMin;
  const height = visible.yMax - visible.yMin;
  const negativeX = -visible.xMin * unit || 0;
  const negativeY = -visible.yMin * unit || 0;
  if (rotation === 90) return { width: height * unit, height: width * unit, rotation, transform: [0, unit, unit, 0, negativeY, negativeX] };
  if (rotation === 180) return { width: width * unit, height: height * unit, rotation, transform: [-unit, 0, 0, unit, visible.xMax * unit, negativeY] };
  if (rotation === 270) return { width: height * unit, height: width * unit, rotation, transform: [0, -unit, -unit, 0, visible.yMax * unit, visible.xMax * unit] };
  return { width: width * unit, height: height * unit, rotation, transform: [unit, 0, 0, -unit, negativeX, visible.yMax * unit] };
}

export function policyFilename(fileName: string, options: PdfFinishTextDecorationOptions): string {
  const base = filenameBaseName(fileName);
  const policy = options.filenamePolicy;
  if (!policy || policy.limit === null) return base;
  const truncated = truncateFilenameByGraphemes(base, policy.limit);
  if (truncated === null) throw new PdfFinishEngineError("invalid-field", { field: "template" });
  return truncated;
}

export function preparePages(file: PdfFinishInputFile, options: PdfFinishTextDecorationOptions, locale: string, batchDate: Date): PreparedPage[] {
  const totalPages = tokenPageCount(file.selection.totalPages);
  return file.selection.exactPages.map((physicalPage): PreparedPage => ({
    physicalPage,
    prepared: preprocessText(options.template, {
      page: displayNumber(physicalPage, options.startNumber, options),
      pages: totalPages,
      filename: policyFilename(file.file.name, options),
      date: batchDate,
      locale,
    }),
  }));
}

export function templatePosition(template: string, offset: number) {
  const prefix = template.slice(0, offset).replace(/\r\n?/g, "\n");
  const lines = prefix.split("\n");
  return { line: lines.length, column: [...(lines.at(-1) ?? "")].length + 1 };
}

export function preparedTextErrors(source: PdfFinishInputFile, options: PdfFinishTextDecorationOptions, pages: readonly PreparedPage[]): PdfFinishPreflightError[] {
  return pages.flatMap(({ physicalPage, prepared }): PdfFinishPreflightError[] => {
    if (!prepared.text.trim()) {
      return [{ code: "empty-text" as const, field: "template" as const, fileKey: source.key, physicalPage }];
    }
    return prepared.errors.map((error) => {
      if (error.code === "date-format") {
        return {
          code: "date-format" as const,
          field: "template" as const,
          fileKey: source.key,
          physicalPage,
          ...templatePosition(options.template, error.offset),
          token: error.token,
        };
      }
      return {
        code: "control-character" as const,
        field: "template" as const,
        fileKey: source.key,
        physicalPage,
        line: error.line,
        column: error.column,
        codePoint: error.codePoint,
      };
    });
  });
}

export function engineErrorForPreflight(errors: readonly PdfFinishPreflightError[]) {
  const first = errors[0];
  if (!first) return new PdfFinishEngineError("invalid-layout");
  if (first.code === "missing-glyph") {
    return new PdfFinishEngineError("missing-glyph", {
      missing: errors.filter(({ code }) => code === "missing-glyph").map(({ fileKey, physicalPage, line, column, codePoint }) => ({
        field: fileKey,
        physicalPage,
        line,
        column,
        codePoint,
      })),
    });
  }
  return new PdfFinishEngineError(first.code, { ...first, errors });
}
