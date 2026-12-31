import { Encodings } from "@pdf-lib/standard-fonts";
import { degrees as pdfDegrees, drawText as drawTextOperator, rgb as pdfRgb, type PDFDocument, type PDFFont, type PDFPage } from "pdf-lib";

import { createFinishAnchors, type PdfPageRotation, type PdfViewportGeometry } from "./geometry.ts";
import { bottomMaskPdfRect, type PdfRect } from "./bottomMask.ts";
import {
  createSixTextRegions,
  decideDocumentFont,
  layoutTextLines,
  layoutTextLinesPreserve,
  type LayoutRun,
  type TextFontProbe,
} from "./text.ts";
import {
  assertBackgroundPlacementSupported,
  createWatermarkPlacements,
  measureTextWatermarkBox,
  textWatermarkFontName,
  type PdfWatermarkSettings,
  type WatermarkPlacement,
} from "./watermark.ts";
import {
  colorComponents,
  pdfPageViewport,
  PDF_FINISH_OUTPUT_OPACITY,
  PdfFinishEngineError,
  type PdfFinishPreflightError,
  type PdfFinishTextDecorationOptions,
  type PdfFinishWarningCode,
  type PreparedPage,
} from "./engineValidation.ts";
import type { PdfFinishInputFile } from "./engine.ts";

export interface PageDecorationPlan extends PreparedPage {
  kind: "text-decoration" | "watermark-text";
  page: PDFPage;
  font: PDFFont;
  runs: LayoutRun[];
  warnings: PdfFinishWarningCode[];
  textRotation: PdfPageRotation;
  viewport: PdfViewportGeometry;
  fontSize: number;
  color: string;
  opacity: number;
  bottomMask?: PdfRect;
  watermarkPlacements?: WatermarkPlacement[];
  watermarkWidth?: number;
  watermarkHeight?: number;
  watermarkBBoxHeight?: number;
  watermarkBaselineOffset?: number;
}

export function helveticaProbe(): TextFontProbe {
  return {
    encodeText(text) {
      for (const character of text) Encodings.WinAnsi.encodeUnicodeCodePoint(character.codePointAt(0) ?? 0);
      return text;
    },
    widthOfTextAtSize() {
      return 0;
    },
  };
}

export function fontNeedsNoto(pages: readonly PreparedPage[]) {
  const probe = helveticaProbe();
  try {
    for (const page of pages) for (const line of page.prepared.lines) if (line) probe.encodeText(line);
    return false;
  } catch {
    return true;
  }
}

export function prepareFontDecision(preparedPages: readonly PreparedPage[], characterSet: readonly number[]) {
  return decideDocumentFont(
    preparedPages.map(({ physicalPage, prepared }) => ({ field: `page-${physicalPage}`, prepared })),
    helveticaProbe(),
    { encodeText: () => "", widthOfTextAtSize: () => 0, getCharacterSet: () => [...characterSet] },
  );
}

export function createPageDecorationPlan(
  document: PDFDocument,
  source: PdfFinishInputFile,
  preparedPage: PreparedPage,
  options: PdfFinishTextDecorationOptions,
  font: PDFFont,
  watermark?: PdfWatermarkSettings,
): PageDecorationPlan | PdfFinishPreflightError {
  const { physicalPage, prepared } = preparedPage;
  const page = document.getPages()[physicalPage - 1];
  if (!page) throw new PdfFinishEngineError("invalid-field", { field: "selection" });
  const viewport = pdfPageViewport(page);
  const margins = { top: options.margin, right: options.margin, bottom: options.margin, left: options.margin };
  if (watermark) {
    const availableWidth = viewport.width - options.margin * 2;
    const availableHeight = viewport.height - options.margin * 2;
    if (availableWidth <= 0 || availableHeight <= 0) {
      return { code: "invalid-margin", field: "margin", fileKey: source.key, physicalPage };
    }
    let width = availableWidth * watermark.sizePercent / 100;
    let regionHeight = availableHeight;
    let alignment: "left" | "center" | "right" = "center";
    if (watermark.region !== "center") {
      let region;
      try {
        region = createSixTextRegions(viewport.width, viewport.height, margins).find(({ region: name }) => name === watermark.region);
      } catch {
        return { code: "invalid-margin", field: "margin", fileKey: source.key, physicalPage };
      }
      if (!region) return { code: "invalid-layout", field: "watermark", fileKey: source.key, physicalPage };
      // A watermark occupies its configured width at any anchor, not a header/footer column.
      regionHeight = region.box.height;
      alignment = region.alignment;
    }
    if (width <= 0) return { code: "invalid-layout", field: "watermark", fileKey: source.key, physicalPage };
    const layout = layoutTextLines({
      lines: prepared.lines,
      size: options.fontSize,
      region: { x: 0, y: 0, width, height: regionHeight },
      alignment,
      vertical: "bottom",
      font,
    });
    if (!layout.ok) {
      return {
        code: layout.error === "narrow-region" ? "narrow-region" : "invalid-layout",
        field: "fontSize",
        fileKey: source.key,
        physicalPage,
      };
    }
    if (layout.runs.length === 0) return { code: "empty-placement", field: "watermark", fileKey: source.key, physicalPage };
    const textBox = measureTextWatermarkBox(font, options.fontSize, layout.lineHeight, layout.runs.length);
    const height = textBox.height;
    const placement = createWatermarkPlacements({ viewport, width, height, settings: watermark, margin: options.margin });
    if (!placement.ok) {
      return {
        code: placement.error,
        field: "watermark",
        fileKey: source.key,
        physicalPage,
      };
    }
    try {
      if (watermark.layer === "background") assertBackgroundPlacementSupported(page);
    } catch {
      return { code: "background-placement", field: "watermark", fileKey: source.key, physicalPage };
    }
    return {
      ...preparedPage,
      kind: "watermark-text",
      page,
      font,
      runs: layout.runs,
      warnings: layout.warnings,
      textRotation: 0,
      viewport,
      fontSize: options.fontSize,
      color: options.color,
      opacity: options.opacity ?? PDF_FINISH_OUTPUT_OPACITY,
      watermarkPlacements: placement.placements,
      watermarkWidth: width,
      watermarkHeight: height,
      watermarkBBoxHeight: textBox.bboxHeight,
      watermarkBaselineOffset: textBox.baselineOffset,
    };
  }
  let regions;
  let anchor;
  try {
    regions = createSixTextRegions(viewport.width, viewport.height, margins);
    anchor = createFinishAnchors(viewport, margins).find(({ region }) => region === options.region);
  } catch {
    return { code: "invalid-margin", field: "margin", fileKey: source.key, physicalPage };
  }
  const region = regions.find((candidate) => candidate.region === options.region);
  if (!region || !anchor) return { code: "invalid-layout", field: "fontSize", fileKey: source.key, physicalPage };
  const preserveFilename = options.filenamePolicy !== undefined && options.template.includes("{filename}");
  const layout = preserveFilename
    ? layoutTextLinesPreserve({
      lines: prepared.lines,
      size: options.fontSize,
      region: region.box,
      alignment: region.alignment,
      vertical: region.vertical,
      font,
    })
    : layoutTextLines({
      lines: prepared.lines,
      size: options.fontSize,
      region: region.box,
      alignment: region.alignment,
      vertical: region.vertical,
      font,
    });
  if (!layout.ok) {
    return {
      code: layout.error === "narrow-region" ? "narrow-region" : "invalid-layout",
      field: "fontSize",
      fileKey: source.key,
      physicalPage,
    };
  }
  return {
    ...preparedPage,
    kind: "text-decoration",
    page,
    font,
    runs: layout.runs,
    warnings: layout.warnings,
    textRotation: anchor.textRotation,
    viewport,
    fontSize: preserveFilename ? layout.size : options.fontSize,
    color: options.color,
    opacity: options.opacity ?? PDF_FINISH_OUTPUT_OPACITY,
    bottomMask: options.bottomMask ? bottomMaskPdfRect(viewport, options.bottomMask) : undefined,
  };
}

export function watermarkTextOperators(plan: PageDecorationPlan) {
  const color = colorComponents(plan.color);
  const fontName = textWatermarkFontName();
  return plan.runs.flatMap((run) => drawTextOperator(plan.font.encodeText(run.text), {
    x: run.x,
    y: run.y + (plan.watermarkBaselineOffset ?? 0),
    size: plan.fontSize,
    font: fontName,
    color: pdfRgb(...color),
    rotate: pdfDegrees(0),
    xSkew: pdfDegrees(0),
    ySkew: pdfDegrees(0),
  }));
}
