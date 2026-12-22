import type { ImagePdfLayoutOptions } from "./types";

export type { ImagePdfLayoutOptions } from "./types";

export const DEFAULT_IMAGE_PDF_LAYOUT: ImagePdfLayoutOptions = {
  pageSize: "a4", orientation: "auto", margin: "normal", fitMode: "contain",
};

const PAGE_DIMENSIONS = { a4: { short: 595.28, long: 841.89 }, letter: { short: 612, long: 792 } };
const MARGIN_PT = { none: 0, narrow: 14, normal: 28 };

export interface ImagePdfPlacement {
  pageWidth: number;
  pageHeight: number;
  drawX: number;
  drawY: number;
  drawWidth: number;
  drawHeight: number;
  clipRect?: { x: number; y: number; width: number; height: number };
}

/** Pure placement calculation shared by the UI summary and the PDF worker. */
export function computeImagePdfPlacement(
  imageWidthPt: number,
  imageHeightPt: number,
  layout: Partial<ImagePdfLayoutOptions> = DEFAULT_IMAGE_PDF_LAYOUT,
): ImagePdfPlacement {
  const { pageSize, orientation, margin, fitMode } = { ...DEFAULT_IMAGE_PDF_LAYOUT, ...layout };
  // "image" keeps the legacy exact original-size page with zero margin.
  if (pageSize === "image") {
    return { pageWidth: imageWidthPt, pageHeight: imageHeightPt,
      drawX: 0, drawY: 0, drawWidth: imageWidthPt, drawHeight: imageHeightPt };
  }
  const { short, long } = PAGE_DIMENSIONS[pageSize];
  const portrait = orientation === "auto" ? imageHeightPt >= imageWidthPt : orientation === "portrait";
  const pageWidth = portrait ? short : long;
  const pageHeight = portrait ? long : short;
  const marginPt = MARGIN_PT[margin];
  const availW = pageWidth - marginPt * 2;
  const availH = pageHeight - marginPt * 2;
  const scale = fitMode === "cover"
    ? Math.max(availW / imageWidthPt, availH / imageHeightPt)
    : Math.min(availW / imageWidthPt, availH / imageHeightPt);
  const drawWidth = imageWidthPt * scale;
  const drawHeight = imageHeightPt * scale;
  return {
    pageWidth, pageHeight,
    drawX: (pageWidth - drawWidth) / 2,
    drawY: (pageHeight - drawHeight) / 2,
    drawWidth, drawHeight,
    ...(fitMode === "cover" ? { clipRect: { x: marginPt, y: marginPt, width: availW, height: availH } } : {}),
  };
}
