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
export const MAX_SPLIT_PIECES = 500;

const MIN_BORDER_MATCH_RATIO = 0.45;
const MAX_AUTO_DETECT_LEAVES = 64;
const MAX_AUTO_DETECT_SLICES = 36;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

function colorDifference(
  r: number,
  g: number,
  b: number,
  background: [number, number, number],
): number {
  return Math.max(
    Math.abs(r - background[0]),
    Math.abs(g - background[1]),
    Math.abs(b - background[2]),
  );
}

function borderBackgroundWithConfidence(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  tolerance: number,
): { background: [number, number, number]; borderMatchRatio: number } {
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
  const background: [number, number, number] = [median(reds), median(greens), median(blues)];
  if (!reds.length) return { background, borderMatchRatio: 0 };
  let matched = 0;
  for (let index = 0; index < reds.length; index += 1) {
    if (colorDifference(reds[index], greens[index], blues[index], background) <= tolerance) {
      matched += 1;
    }
  }
  return { background, borderMatchRatio: matched / reds.length };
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

function mergeCloseSegments(segments: Segment[], minGap: number): Segment[] {
  if (segments.length <= 1) return segments;
  const merged: Segment[] = [{ ...segments[0] }];
  for (let index = 1; index < segments.length; index += 1) {
    const current = segments[index];
    const previous = merged[merged.length - 1];
    if (current.start - previous.end < minGap) {
      previous.end = current.end;
    } else {
      merged.push({ ...current });
    }
  }
  return merged;
}

function isUniformBackgroundGap(
  rgba: Uint8ClampedArray,
  width: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  background: [number, number, number],
  maxMeanDeviation: number,
): boolean {
  const count = (x1 - x0) * (y1 - y0);
  if (count <= 0) return false;
  let totalDeviation = 0;
  for (let y = y0; y < y1; y += 1) {
    const rowBase = y * width * 4;
    for (let x = x0; x < x1; x += 1) {
      const index = rowBase + x * 4;
      totalDeviation += colorDifference(rgba[index], rgba[index + 1], rgba[index + 2], background);
    }
  }
  return totalDeviation / count <= maxMeanDeviation;
}

function filterSegmentsByGapUniformity(
  segments: Segment[],
  rect: BufferRect,
  axis: "x" | "y",
  rgba: Uint8ClampedArray,
  width: number,
  background: [number, number, number],
  maxMeanDeviation: number,
): Segment[] {
  if (segments.length <= 1) return segments;
  const filtered: Segment[] = [{ ...segments[0] }];
  for (let index = 1; index < segments.length; index += 1) {
    const current = segments[index];
    const previous = filtered[filtered.length - 1];
    const uniform = axis === "x"
      ? isUniformBackgroundGap(
        rgba,
        width,
        rect.x0 + previous.end,
        rect.y0,
        rect.x0 + current.start,
        rect.y1,
        background,
        maxMeanDeviation,
      )
      : isUniformBackgroundGap(
        rgba,
        width,
        rect.x0,
        rect.y0 + previous.end,
        rect.x1,
        rect.y0 + current.start,
        background,
        maxMeanDeviation,
      );
    if (uniform) {
      filtered.push({ ...current });
    } else {
      previous.end = current.end;
    }
  }
  return filtered;
}

function mergeIntervals(intervals: Segment[]): Segment[] {
  if (!intervals.length) return [];
  const sorted = [...intervals].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Segment[] = [{ ...sorted[0] }];
  for (let index = 1; index < sorted.length; index += 1) {
    const current = sorted[index];
    const previous = merged[merged.length - 1];
    if (current.start <= previous.end) {
      previous.end = Math.max(previous.end, current.end);
    } else {
      merged.push({ ...current });
    }
  }
  return merged;
}

function collectCutsFromValidSlices(
  slices: SplitRect[],
  sourceWidth: number,
  sourceHeight: number,
): { xCuts: number[]; yCuts: number[] } {
  const cutXs = new Set<number>();
  const cutYs = new Set<number>();
  const record = (midpoint: number, limit: number, target: Set<number>) => {
    const rounded = Math.round(midpoint);
    if (rounded > 0 && rounded < limit) target.add(rounded);
  };
  const visit = (subset: SplitRect[]) => {
    if (subset.length <= 1) return;
    const xGroups = mergeIntervals(subset.map((slice) => ({ start: slice.x, end: slice.x + slice.width })));
    const yGroups = mergeIntervals(subset.map((slice) => ({ start: slice.y, end: slice.y + slice.height })));
    if (xGroups.length > 1 && (yGroups.length <= 1 || xGroups.length >= yGroups.length)) {
      for (let index = 1; index < xGroups.length; index += 1) {
        record((xGroups[index - 1].end + xGroups[index].start) / 2, sourceWidth, cutXs);
      }
      for (const group of xGroups) {
        visit(subset.filter((slice) => slice.x >= group.start && slice.x + slice.width <= group.end));
      }
      return;
    }
    if (yGroups.length > 1) {
      for (let index = 1; index < yGroups.length; index += 1) {
        record((yGroups[index - 1].end + yGroups[index].start) / 2, sourceHeight, cutYs);
      }
      for (const group of yGroups) {
        visit(subset.filter((slice) => slice.y >= group.start && slice.y + slice.height <= group.end));
      }
    }
  };
  visit(slices);
  return {
    xCuts: [...cutXs].sort((a, b) => a - b),
    yCuts: [...cutYs].sort((a, b) => a - b),
  };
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
  const tolerance = 12 + (100 - sensitivity) * 0.6;
  const { background, borderMatchRatio } = borderBackgroundWithConfidence(rgba, width, height, tolerance);
  if (borderMatchRatio < MIN_BORDER_MATCH_RATIO) {
    return { detected: false, background, xCuts: [], yCuts: [], slices: [] };
  }

  const minDim = Math.min(width, height);
  const minGapBuf = minDim >= 240 ? Math.max(3, Math.round(minDim * 0.008)) : 2;
  const maxGapDeviation = Math.min(18, tolerance * 0.45);
  const foreground = new Uint8Array(width * height);
  for (let index = 0, pixel = 0; pixel < foreground.length; pixel += 1, index += 4) {
    if (colorDifference(rgba[index], rgba[index + 1], rgba[index + 2], background) > tolerance) {
      foreground[pixel] = 1;
    }
  }

  const leaves: BufferRect[] = [];
  let overSegmented = false;

  const splitRegion = (rect: BufferRect) => {
    if (overSegmented) return;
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
    const rawXSegments = mergeCloseSegments(nonEmptySegments(columnHas), minGapBuf);
    const rawYSegments = mergeCloseSegments(nonEmptySegments(rowHas), minGapBuf);
    if (!rawXSegments.length || !rawYSegments.length) return;

    const xSegments = filterSegmentsByGapUniformity(rawXSegments, rect, "x", rgba, width, background, maxGapDeviation);
    const ySegments = filterSegmentsByGapUniformity(rawYSegments, rect, "y", rgba, width, background, maxGapDeviation);

    if (xSegments.length > 1 && (ySegments.length <= 1 || xSegments.length >= ySegments.length)) {
      for (const segment of xSegments) {
        splitRegion({ x0: rect.x0 + segment.start, x1: rect.x0 + segment.end, y0: rect.y0, y1: rect.y1 });
        if (overSegmented) return;
      }
      return;
    }
    if (ySegments.length > 1) {
      for (const segment of ySegments) {
        splitRegion({ x0: rect.x0, x1: rect.x1, y0: rect.y0 + segment.start, y1: rect.y0 + segment.end });
        if (overSegmented) return;
      }
      return;
    }
    leaves.push({
      x0: rect.x0 + xSegments[0].start,
      x1: rect.x0 + xSegments[0].end,
      y0: rect.y0 + ySegments[0].start,
      y1: rect.y0 + ySegments[0].end,
    });
    if (leaves.length > MAX_AUTO_DETECT_LEAVES) {
      overSegmented = true;
    }
  };

  splitRegion({ x0: 0, y0: 0, x1: width, y1: height });
  if (overSegmented || leaves.length > MAX_AUTO_DETECT_LEAVES) {
    return { detected: false, background, xCuts: [], yCuts: [], slices: [] };
  }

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

  if (slices.length < 2 || slices.length > MAX_AUTO_DETECT_SLICES) {
    return { detected: false, background, xCuts: [], yCuts: [], slices: [] };
  }
  const { xCuts, yCuts } = collectCutsFromValidSlices(slices, sourceWidth, sourceHeight);
  return {
    detected: true,
    background,
    xCuts,
    yCuts,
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

export function estimateVerticalSliceCount(
  height: number,
  sliceHeight: number,
  overlapPx: number = DEFAULT_VERTICAL_OVERLAP_PX,
): number {
  const h = Math.max(1, Math.round(height));
  const pieceHeight = Math.round(sliceHeight);
  const overlap = Math.round(overlapPx);
  if (!Number.isFinite(pieceHeight) || pieceHeight < 1) return 0;
  if (!Number.isFinite(overlap) || overlap < 0 || overlap >= pieceHeight) return 0;
  if (pieceHeight >= h) return 1;
  return Math.ceil((h - overlap) / (pieceHeight - overlap));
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
  if (estimateVerticalSliceCount(h, pieceHeight, overlap) > MAX_SPLIT_PIECES) {
    throw new Error("SPLIT_TOO_MANY_PIECES");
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
