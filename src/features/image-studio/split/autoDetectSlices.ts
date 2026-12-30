import { draftD6Props, type D6Tier } from "../editor/d6Policy.ts";

export interface SplitRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AutoDetectOptions {
  /** 1..100. Higher values accept smaller color differences as background. */
  sensitivity?: number;
  /** Minimum piece size in source-image pixels. */
  minWidth?: number;
  minHeight?: number;
  sourceWidth?: number;
  sourceHeight?: number;
}

export interface AutoDetectResult {
  detected: boolean;
  background: [number, number, number];
  xCuts: number[];
  yCuts: number[];
  slices: SplitRect[];
}

export interface GridSplitResult {
  xCuts: number[];
  yCuts: number[];
  slices: SplitRect[];
}

export interface VerticalSplitResult {
  slices: SplitRect[];
  lastHeight: number;
}

export interface SplitSliceLimitError {
  code: "SPLIT_SLICE_TOO_LARGE";
  maxEdge: number;
  width: number;
  height: number;
}

export const MIN_GRID_LINES = 1;
export const MAX_GRID_LINES = 20;
export const DEFAULT_VERTICAL_HEIGHT_PX = 1200;
export const DEFAULT_VERTICAL_OVERLAP_PX = 0;
export const MAX_VERTICAL_OVERLAP_PX = 120;
export const DEFAULT_MIN_SLICE_SIZE_PX = 32;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

function borderBackground(rgba: Uint8ClampedArray, width: number, height: number): [number, number, number] {
  const reds: number[] = [];
  const greens: number[] = [];
  const blues: number[] = [];
  const push = (x: number, y: number) => {
    const index = (y * width + x) * 4;
    reds.push(rgba[index]);
    greens.push(rgba[index + 1]);
    blues.push(rgba[index + 2]);
  };
  for (let x = 0; x < width; x += 1) {
    push(x, 0);
    if (height > 1) push(x, height - 1);
  }
  for (let y = 1; y < height - 1; y += 1) {
    push(0, y);
    if (width > 1) push(width - 1, y);
  }
  return [median(reds), median(greens), median(blues)];
}

interface BufferRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface Segment {
  start: number;
  end: number;
}

function nonEmptySegments(has: Uint8Array): Segment[] {
  const segments: Segment[] = [];
  let start = -1;
  for (let index = 0; index < has.length; index += 1) {
    if (has[index]) {
      if (start < 0) start = index;
    } else if (start >= 0) {
      segments.push({ start, end: index });
      start = -1;
    }
  }
  if (start >= 0) segments.push({ start, end: has.length });
  return segments;
}

export function autoDetectSlices(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: AutoDetectOptions = {},
): AutoDetectResult {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error("SPLIT_INVALID_DIMENSIONS");
  }
  if (rgba.length < width * height * 4) {
    throw new Error("SPLIT_INVALID_PIXELS");
  }
  const sensitivity = clamp(Math.round(options.sensitivity ?? 50), 1, 100);
  const minWidthPx = Math.max(1, Math.round(options.minWidth ?? DEFAULT_MIN_SLICE_SIZE_PX));
  const minHeightPx = Math.max(1, Math.round(options.minHeight ?? DEFAULT_MIN_SLICE_SIZE_PX));
  const sourceWidth = Math.max(1, Math.round(options.sourceWidth ?? width));
  const sourceHeight = Math.max(1, Math.round(options.sourceHeight ?? height));
  const background = borderBackground(rgba, width, height);
  const tolerance = 12 + (100 - sensitivity) * 0.6;
  const foreground = new Uint8Array(width * height);
  for (let index = 0, pixel = 0; pixel < foreground.length; pixel += 1, index += 4) {
    const difference = Math.max(
      Math.abs(rgba[index] - background[0]),
      Math.abs(rgba[index + 1] - background[1]),
      Math.abs(rgba[index + 2] - background[2]),
    );
    if (difference > tolerance) foreground[pixel] = 1;
  }

  const cutXs = new Set<number>();
  const cutYs = new Set<number>();
  const leaves: BufferRect[] = [];
  const recordCut = (value: number, sourceSize: number, bufferSize: number, target: Set<number>) => {
    const rounded = Math.round(value * sourceSize / bufferSize);
    if (rounded > 0 && rounded < sourceSize) target.add(rounded);
  };

  const splitRegion = (rect: BufferRect) => {
    const regionWidth = rect.x1 - rect.x0;
    const regionHeight = rect.y1 - rect.y0;
    if (regionWidth < 1 || regionHeight < 1) return;
    const columnHas = new Uint8Array(regionWidth);
    const rowHas = new Uint8Array(regionHeight);
    for (let y = rect.y0; y < rect.y1; y += 1) {
      const rowOffset = y * width;
      for (let x = rect.x0; x < rect.x1; x += 1) {
        if (foreground[rowOffset + x]) {
          columnHas[x - rect.x0] = 1;
          rowHas[y - rect.y0] = 1;
        }
      }
    }
    const xSegments = nonEmptySegments(columnHas);
    const ySegments = nonEmptySegments(rowHas);
    if (!xSegments.length || !ySegments.length) return;

    if (xSegments.length > 1 && (ySegments.length <= 1 || xSegments.length >= ySegments.length)) {
      for (let index = 1; index < xSegments.length; index += 1) {
        const gapStart = rect.x0 + xSegments[index - 1].end;
        const gapEnd = rect.x0 + xSegments[index].start;
        const midpoint = (gapStart + gapEnd) / 2;
        recordCut(midpoint, sourceWidth, width, cutXs);
      }
      for (const segment of xSegments) {
        splitRegion({ x0: rect.x0 + segment.start, x1: rect.x0 + segment.end, y0: rect.y0, y1: rect.y1 });
      }
      return;
    }
    if (ySegments.length > 1) {
      for (let index = 1; index < ySegments.length; index += 1) {
        const gapStart = rect.y0 + ySegments[index - 1].end;
        const gapEnd = rect.y0 + ySegments[index].start;
        const midpoint = (gapStart + gapEnd) / 2;
        recordCut(midpoint, sourceHeight, height, cutYs);
      }
      for (const segment of ySegments) {
        splitRegion({ x0: rect.x0, x1: rect.x1, y0: rect.y0 + segment.start, y1: rect.y0 + segment.end });
      }
      return;
    }
    leaves.push({
      x0: rect.x0 + xSegments[0].start,
      x1: rect.x0 + xSegments[0].end,
      y0: rect.y0 + ySegments[0].start,
      y1: rect.y0 + ySegments[0].end,
    });
  };

  splitRegion({ x0: 0, y0: 0, x1: width, y1: height });

  const slices: SplitRect[] = [];
  for (const leaf of leaves) {
    const x = Math.round(leaf.x0 * sourceWidth / width);
    const y = Math.round(leaf.y0 * sourceHeight / height);
    const right = Math.round(leaf.x1 * sourceWidth / width);
    const bottom = Math.round(leaf.y1 * sourceHeight / height);
    const slice = { x, y, width: right - x, height: bottom - y };
    if (slice.width >= minWidthPx && slice.height >= minHeightPx) slices.push(slice);
  }
  slices.sort((a, b) => a.y - b.y || a.x - b.x);

  if (slices.length < 2) {
    return { detected: false, background, xCuts: [], yCuts: [], slices: [] };
  }
  return {
    detected: true,
    background,
    xCuts: [...cutXs].sort((a, b) => a - b),
    yCuts: [...cutYs].sort((a, b) => a - b),
    slices,
  };
}

function normalizeCuts(cuts: number[], size: number): number[] {
  const unique = new Set<number>();
  for (const value of cuts) {
    if (!Number.isFinite(value)) continue;
    const rounded = Math.round(value);
    if (rounded > 0 && rounded < size) unique.add(rounded);
  }
  return [...unique].sort((a, b) => a - b);
}

function slicesFromEdges(width: number, height: number, xs: number[], ys: number[]): SplitRect[] {
  const slices: SplitRect[] = [];
  for (let row = 0; row < ys.length - 1; row += 1) {
    const y = ys[row];
    const sliceHeight = ys[row + 1] - y;
    if (sliceHeight < 1) continue;
    for (let column = 0; column < xs.length - 1; column += 1) {
      const x = xs[column];
      const sliceWidth = xs[column + 1] - x;
      if (sliceWidth < 1) continue;
      slices.push({ x, y, width: sliceWidth, height: sliceHeight });
    }
  }
  return slices;
}

export function slicesFromCuts(width: number, height: number, xCuts: number[], yCuts: number[]): GridSplitResult {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const xs = [0, ...normalizeCuts(xCuts, w), w];
  const ys = [0, ...normalizeCuts(yCuts, h), h];
  return {
    xCuts: xs.slice(1, -1),
    yCuts: ys.slice(1, -1),
    slices: slicesFromEdges(w, h, xs, ys),
  };
}

export function createGridSlices(width: number, height: number, rows: number, columns: number): GridSplitResult {
  const rowCount = Math.round(rows);
  const columnCount = Math.round(columns);
  if (rowCount < MIN_GRID_LINES || rowCount > MAX_GRID_LINES
    || columnCount < MIN_GRID_LINES || columnCount > MAX_GRID_LINES) {
    throw new Error("SPLIT_GRID_RANGE");
  }
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const xCuts: number[] = [];
  for (let column = 1; column < columnCount; column += 1) {
    xCuts.push(Math.round(w * column / columnCount));
  }
  const yCuts: number[] = [];
  for (let row = 1; row < rowCount; row += 1) {
    yCuts.push(Math.round(h * row / rowCount));
  }
  return slicesFromCuts(w, h, xCuts, yCuts);
}

export function a4PortraitHeight(width: number): number {
  return Math.round(width * 297 / 210);
}

export function createVerticalSlices(
  width: number,
  height: number,
  sliceHeight: number,
  overlapPx: number = DEFAULT_VERTICAL_OVERLAP_PX,
): VerticalSplitResult {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const pieceHeight = Math.round(sliceHeight);
  const overlap = Math.round(overlapPx);
  if (!Number.isFinite(pieceHeight) || pieceHeight < 1) throw new Error("SPLIT_VERTICAL_HEIGHT");
  if (!Number.isFinite(overlap) || overlap < 0 || overlap >= pieceHeight) throw new Error("SPLIT_VERTICAL_OVERLAP");
  if (pieceHeight >= h) {
    return { slices: [{ x: 0, y: 0, width: w, height: h }], lastHeight: h };
  }
  const step = pieceHeight - overlap;
  const slices: SplitRect[] = [];
  let y = 0;
  while (y < h) {
    const remaining = h - y;
    const piece = Math.min(pieceHeight, remaining);
    slices.push({ x: 0, y, width: w, height: piece });
    if (y + piece >= h) break;
    y += step;
  }
  return { slices, lastHeight: slices[slices.length - 1].height };
}

export function validateSplitSliceSize(width: number, height: number, tier: D6Tier): SplitSliceLimitError | null {
  const limits = draftD6Props(tier).resolutionLimits;
  const roundedWidth = Math.round(width);
  const roundedHeight = Math.round(height);
  if (!Number.isFinite(roundedWidth) || !Number.isFinite(roundedHeight)
    || roundedWidth < 1 || roundedHeight < 1) {
    return { code: "SPLIT_SLICE_TOO_LARGE", maxEdge: limits.inputMaxDimension, width, height };
  }
  if (roundedWidth > limits.inputMaxDimension
    || roundedHeight > limits.inputMaxDimension
    || roundedWidth * roundedHeight > limits.cropMaxPixels) {
    return { code: "SPLIT_SLICE_TOO_LARGE", maxEdge: limits.inputMaxDimension, width: roundedWidth, height: roundedHeight };
  }
  return null;
}
