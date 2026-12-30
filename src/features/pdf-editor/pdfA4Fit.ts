import { degrees, PDFDocument, PDFName, PDFNumber, type PDFPage } from "pdf-lib";

export const A4_PORTRAIT_WIDTH = 595.28;
export const A4_PORTRAIT_HEIGHT = 841.89;
export const A4_LANDSCAPE_WIDTH = 841.89;
export const A4_LANDSCAPE_HEIGHT = 595.28;
export const A4_SIZE_TOLERANCE = 2;

export type A4LandscapeMode = "keep-landscape" | "fit-portrait";

export interface PdfA4FitOptions {
  enabled?: boolean;
  landscapeMode?: A4LandscapeMode;
}

export interface VisiblePageBox {
  left: number;
  bottom: number;
  right: number;
  top: number;
  width: number;
  height: number;
}

export interface A4FitTransform {
  targetWidth: number;
  targetHeight: number;
  sourceVisualWidth: number;
  sourceVisualHeight: number;
  scale: number;
  offsetX: number;
  offsetY: number;
  boundingBox: { left: number; bottom: number; right: number; top: number };
  matrix: [number, number, number, number, number, number];
}

function normalizeRotation(value: number): 0 | 90 | 180 | 270 {
  const normalized = ((Math.round(value / 90) * 90) % 360 + 360) % 360;
  return normalized === 0 || normalized === 90 || normalized === 180 || normalized === 270 ? normalized : 0;
}

function pageUserUnit(page: PDFPage) {
  const raw = page.node.get(PDFName.of("UserUnit"));
  const resolved = raw ? page.doc.context.lookup(raw) : undefined;
  return resolved instanceof PDFNumber && resolved.asNumber() > 0 ? resolved.asNumber() : 1;
}

export function visiblePageBox(page: PDFPage): VisiblePageBox {
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  const mediaLeft = Math.min(media.x, media.x + media.width);
  const mediaRight = Math.max(media.x, media.x + media.width);
  const mediaBottom = Math.min(media.y, media.y + media.height);
  const mediaTop = Math.max(media.y, media.y + media.height);
  const cropLeft = Math.min(crop.x, crop.x + crop.width);
  const cropRight = Math.max(crop.x, crop.x + crop.width);
  const cropBottom = Math.min(crop.y, crop.y + crop.height);
  const cropTop = Math.max(crop.y, crop.y + crop.height);
  const left = Math.max(mediaLeft, cropLeft);
  const right = Math.min(mediaRight, cropRight);
  const bottom = Math.max(mediaBottom, cropBottom);
  const top = Math.min(mediaTop, cropTop);
  if (right > left && top > bottom) return { left, bottom, right, top, width: right - left, height: top - bottom };
  const width = mediaRight - mediaLeft;
  const height = mediaTop - mediaBottom;
  return { left: mediaLeft, bottom: mediaBottom, right: mediaRight, top: mediaTop, width, height };
}

export function isStandardA4Size(width: number, height: number): boolean {
  const near = (left: number, right: number) => Math.abs(left - right) <= A4_SIZE_TOLERANCE;
  return (near(width, A4_PORTRAIT_WIDTH) && near(height, A4_PORTRAIT_HEIGHT))
    || (near(width, A4_LANDSCAPE_WIDTH) && near(height, A4_LANDSCAPE_HEIGHT));
}

export function isStandardA4Page(page: PDFPage): boolean {
  const box = visiblePageBox(page);
  const unit = pageUserUnit(page);
  return isStandardA4Size(box.width * unit, box.height * unit);
}

function viewportTransform(box: VisiblePageBox, rotation: 0 | 90 | 180 | 270, unit: number): [number, number, number, number, number, number] {
  const negativeX = -box.left * unit || 0;
  const negativeY = -box.bottom * unit || 0;
  if (rotation === 90) return [0, unit, unit, 0, negativeY, negativeX];
  if (rotation === 180) return [-unit, 0, 0, unit, box.right * unit, negativeY];
  if (rotation === 270) return [0, -unit, -unit, 0, box.top * unit, box.right * unit];
  return [unit, 0, 0, -unit, negativeX, box.top * unit];
}

export function computeA4FitTransform(
  page: PDFPage,
  pageRotationDelta: number,
  landscapeMode: A4LandscapeMode,
): A4FitTransform {
  const box = visiblePageBox(page);
  const unit = pageUserUnit(page);
  const rotation = normalizeRotation(normalizeRotation(page.getRotation().angle) + pageRotationDelta);
  const swapped = rotation === 90 || rotation === 270;
  const sourceVisualWidth = (swapped ? box.height : box.width) * unit;
  const sourceVisualHeight = (swapped ? box.width : box.height) * unit;
  const landscape = sourceVisualWidth > sourceVisualHeight;
  let targetWidth = A4_PORTRAIT_WIDTH;
  let targetHeight = A4_PORTRAIT_HEIGHT;
  if (landscape) {
    if (landscapeMode === "fit-portrait") {
      targetWidth = A4_PORTRAIT_WIDTH;
      targetHeight = A4_PORTRAIT_HEIGHT;
    } else {
      targetWidth = A4_LANDSCAPE_WIDTH;
      targetHeight = A4_LANDSCAPE_HEIGHT;
    }
  }
  const scale = Math.min(targetWidth / sourceVisualWidth, targetHeight / sourceVisualHeight);
  const offsetX = (targetWidth - sourceVisualWidth * scale) / 2;
  const offsetY = (targetHeight - sourceVisualHeight * scale) / 2;
  const [a, b, c, d, e, f] = viewportTransform(box, rotation, unit);
  return {
    targetWidth,
    targetHeight,
    sourceVisualWidth,
    sourceVisualHeight,
    scale,
    offsetX,
    offsetY,
    boundingBox: { left: box.left, bottom: box.bottom, right: box.right, top: box.top },
    matrix: [
      scale * a,
      -scale * b,
      scale * c,
      -scale * d,
      scale * e + offsetX,
      targetHeight - offsetY - scale * f,
    ],
  };
}

export async function addA4FittedPage(
  output: PDFDocument,
  sourcePage: PDFPage,
  pageRotationDelta: number,
  landscapeMode: A4LandscapeMode,
): Promise<PDFPage> {
  const fit = computeA4FitTransform(sourcePage, pageRotationDelta, landscapeMode);
  if (!sourcePage.node.normalizedEntries().Contents) {
    return output.addPage([fit.targetWidth, fit.targetHeight]);
  }
  const embedded = await output.embedPage(sourcePage, fit.boundingBox, fit.matrix);
  const page = output.addPage([fit.targetWidth, fit.targetHeight]);
  page.drawPage(embedded, { x: 0, y: 0, width: embedded.width, height: embedded.height });
  return page;
}

export async function copyOrFitPage(
  output: PDFDocument,
  source: PDFDocument,
  plan: { sourceId: string; pageIndex: number; rotation: number },
  options?: PdfA4FitOptions,
): Promise<PDFPage> {
  const sourcePage = source.getPages()[plan.pageIndex];
  if (!sourcePage) throw new Error("SOURCE_PAGE_NOT_FOUND");
  if (options?.enabled && !isStandardA4Page(sourcePage)) {
    return addA4FittedPage(output, sourcePage, plan.rotation, options.landscapeMode ?? "keep-landscape");
  }
  const [copied] = await output.copyPages(source, [plan.pageIndex]);
  copied.setRotation(degrees(normalizeRotation(copied.getRotation().angle + plan.rotation)));
  output.addPage(copied);
  return copied;
}
