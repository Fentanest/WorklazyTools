import { viewportPointToPdf, type PdfViewportGeometry } from "./geometry.ts";

export type BottomMaskUnit = "percent" | "pt";

export interface PdfBottomMaskOptions {
  unit: BottomMaskUnit;
  value: number;
}

export const BOTTOM_MASK_PERCENT_MIN = 1;
export const BOTTOM_MASK_PERCENT_MAX = 25;
export const BOTTOM_MASK_POINT_MIN = 8;
export const BOTTOM_MASK_POINT_MAX = 180;

export function isValidBottomMask(options: PdfBottomMaskOptions): boolean {
  if (options.unit !== "percent" && options.unit !== "pt") return false;
  if (!Number.isFinite(options.value)) return false;
  if (options.unit === "percent") return options.value >= BOTTOM_MASK_PERCENT_MIN && options.value <= BOTTOM_MASK_PERCENT_MAX;
  return options.value >= BOTTOM_MASK_POINT_MIN && options.value <= BOTTOM_MASK_POINT_MAX;
}

export function bottomMaskHeight(viewport: PdfViewportGeometry, options: PdfBottomMaskOptions): number {
  const requested = options.unit === "percent" ? viewport.height * options.value / 100 : options.value;
  if (!Number.isFinite(requested) || requested <= 0) return 0;
  return Math.min(viewport.height, requested);
}

export interface PdfRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function bottomMaskPdfRect(viewport: PdfViewportGeometry, options: PdfBottomMaskOptions): PdfRect {
  const height = bottomMaskHeight(viewport, options);
  const top = viewport.height - height;
  const corners = [
    [0, top],
    [viewport.width, top],
    [0, viewport.height],
    [viewport.width, viewport.height],
  ] as const;
  const points = corners.map(([x, y]) => viewportPointToPdf(viewport.transform, x, y));
  const minX = Math.min(...points.map(({ x }) => x));
  const maxX = Math.max(...points.map(({ x }) => x));
  const minY = Math.min(...points.map(({ y }) => y));
  const maxY = Math.max(...points.map(({ y }) => y));
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function bottomMaskPreviewPages(totalPages: number): number[] {
  if (!Number.isSafeInteger(totalPages) || totalPages <= 0) return [];
  if (totalPages === 1) return [1];
  if (totalPages === 2) return [1, 2];
  return [1, Math.ceil(totalPages / 2), totalPages];
}

export function bottomMaskSelectedTargets(selectedPages: readonly number[]): number[] {
  if (!selectedPages.length) return [];
  return bottomMaskPreviewPages(selectedPages.length).map((position) => selectedPages[position - 1]);
}
