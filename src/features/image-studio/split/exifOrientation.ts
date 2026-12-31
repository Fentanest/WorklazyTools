import { stripImageMetadata } from "../../image-privacy/metadataStripper.ts";
import type { SplitRect } from "./autoDetectSlices.ts";

export type ExifOrientation = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export interface ImageDimensions {
  width: number;
  height: number;
}

export type CanvasTransformMatrix = [number, number, number, number, number, number];

export function normalizeExifOrientation(value: number | null | undefined): ExifOrientation {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 8
    ? (value as ExifOrientation)
    : 1;
}

export function rawDimensionsFromVisual(visual: ImageDimensions, orientation: number): ImageDimensions {
  const normalized = normalizeExifOrientation(orientation);
  if (normalized >= 5 && normalized <= 8) {
    return { width: visual.height, height: visual.width };
  }
  return { width: visual.width, height: visual.height };
}

export function visualDimensionsFromRaw(raw: ImageDimensions, orientation: number): ImageDimensions {
  const normalized = normalizeExifOrientation(orientation);
  if (normalized >= 5 && normalized <= 8) {
    return { width: raw.height, height: raw.width };
  }
  return { width: raw.width, height: raw.height };
}

/**
 * Maps a visual (EXIF-oriented) slice rectangle back to raw sensor pixel coordinates.
 */
export function visualSliceToRawRect(
  slice: SplitRect,
  rawSize: ImageDimensions,
  orientation: number,
): SplitRect {
  const normalized = normalizeExifOrientation(orientation);
  const { x, y, width: w, height: h } = slice;
  const { width: rawW, height: rawH } = rawSize;
  switch (normalized) {
    case 1:
      return { x, y, width: w, height: h };
    case 2:
      return { x: rawW - (x + w), y, width: w, height: h };
    case 3:
      return { x: rawW - (x + w), y: rawH - (y + h), width: w, height: h };
    case 4:
      return { x, y: rawH - (y + h), width: w, height: h };
    case 5:
      return { x: y, y: x, width: h, height: w };
    case 6:
      return { x: y, y: rawH - (x + w), width: h, height: w };
    case 7:
      return { x: rawW - (y + h), y: rawH - (x + w), width: h, height: w };
    case 8:
      return { x: rawW - (y + h), y: x, width: h, height: w };
  }
}

export function orientationCanvasTransform(
  sliceWidth: number,
  sliceHeight: number,
  orientation: number,
): CanvasTransformMatrix {
  const normalized = normalizeExifOrientation(orientation);
  const w = sliceWidth;
  const h = sliceHeight;
  switch (normalized) {
    case 1:
      return [1, 0, 0, 1, 0, 0];
    case 2:
      return [-1, 0, 0, 1, w, 0];
    case 3:
      return [-1, 0, 0, -1, w, h];
    case 4:
      return [1, 0, 0, -1, 0, h];
    case 5:
      return [0, 1, 1, 0, 0, 0];
    case 6:
      return [0, 1, -1, 0, w, 0];
    case 7:
      return [0, -1, -1, 0, w, h];
    case 8:
      return [0, -1, 1, 0, 0, h];
  }
}

/**
 * In HTML Living Standard / Chromium 159, ImageOrientation "none" is a legacy alias
 * for "from-image" and still applies container EXIF orientation during createImageBitmap.
 * Removing container EXIF orientation bytes losslessly lets createImageBitmap crop
 * the exact raw sensor sub-rectangle without decoding the full image.
 */
export function createUnorientedSourceBlob(sourceBuffer: ArrayBuffer, mimeType: string): Blob {
  try {
    const stripped = stripImageMetadata(sourceBuffer);
    return new Blob([stripped.bytes], { type: stripped.mimeType });
  } catch {
    const copy = new Uint8Array(sourceBuffer.slice(0));
    overwriteTiffOrientationInPlace(copy, 1);
    return new Blob([copy], { type: mimeType || "application/octet-stream" });
  }
}

function overwriteTiffOrientationInPlace(bytes: Uint8Array, targetOrientation: number): void {
  for (let offset = 0; offset + 14 <= bytes.length; offset += 1) {
    const little = bytes[offset] === 0x49 && bytes[offset + 1] === 0x49 && bytes[offset + 2] === 42 && bytes[offset + 3] === 0;
    const big = bytes[offset] === 0x4d && bytes[offset + 1] === 0x4d && bytes[offset + 2] === 0 && bytes[offset + 3] === 42;
    if (!little && !big) continue;
    const ifdOffset = little ? readU32LE(bytes, offset + 4) : readU32BE(bytes, offset + 4);
    const ifdStart = offset + ifdOffset;
    if (ifdStart < offset || ifdStart + 2 > bytes.length) continue;
    const count = little ? (bytes[ifdStart] | (bytes[ifdStart + 1] << 8)) : ((bytes[ifdStart] << 8) | bytes[ifdStart + 1]);
    if (count > 256) continue;
    for (let index = 0; index < count; index += 1) {
      const entry = ifdStart + 2 + index * 12;
      if (entry + 12 > bytes.length) break;
      const tag = little ? (bytes[entry] | (bytes[entry + 1] << 8)) : ((bytes[entry] << 8) | bytes[entry + 1]);
      if (tag !== 0x0112) continue;
      const type = little ? (bytes[entry + 2] | (bytes[entry + 3] << 8)) : ((bytes[entry + 2] << 8) | bytes[entry + 3]);
      if (type === 3) {
        if (little) {
          bytes[entry + 8] = targetOrientation & 0xff;
          bytes[entry + 9] = 0;
        } else {
          bytes[entry + 8] = 0;
          bytes[entry + 9] = targetOrientation & 0xff;
        }
        return;
      }
    }
  }
}

export function readRawImageDimensions(input: ArrayBuffer | Uint8Array): ImageDimensions | null {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length >= 24
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52) {
    const width = readU32BE(bytes, 16);
    const height = readU32BE(bytes, 20);
    return width >= 1 && height >= 1 ? { width, height } : null;
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    let offset = 2;
    while (offset < bytes.length) {
      if (bytes[offset] !== 0xff) return null;
      while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
      if (offset >= bytes.length) return null;
      const marker = bytes[offset];
      offset += 1;
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > bytes.length) return null;
      const length = (bytes[offset] << 8) | bytes[offset + 1];
      if (length < 2 || offset + length > bytes.length) return null;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        if (length < 7) return null;
        const height = (bytes[offset + 3] << 8) | bytes[offset + 4];
        const width = (bytes[offset + 5] << 8) | bytes[offset + 6];
        return width >= 1 && height >= 1 ? { width, height } : null;
      }
      offset += length;
    }
    return null;
  }
  if (bytes.length >= 30
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    const riffSize = readU32LE(bytes, 4);
    const riffEnd = Math.min(bytes.length, 8 + riffSize);
    let offset = 12;
    while (offset + 8 <= riffEnd) {
      const id = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
      const size = readU32LE(bytes, offset + 4);
      const dataStart = offset + 8;
      if (dataStart + size > riffEnd) break;
      if (id === "VP8X" && size >= 10) {
        const width = 1 + (bytes[dataStart + 4] | (bytes[dataStart + 5] << 8) | (bytes[dataStart + 6] << 16));
        const height = 1 + (bytes[dataStart + 7] | (bytes[dataStart + 8] << 8) | (bytes[dataStart + 9] << 16));
        return width >= 1 && height >= 1 ? { width, height } : null;
      }
      if (id === "VP8 " && size >= 10 && bytes[dataStart + 3] === 0x9d && bytes[dataStart + 4] === 0x01 && bytes[dataStart + 5] === 0x2a) {
        const width = (bytes[dataStart + 6] | (bytes[dataStart + 7] << 8)) & 0x3fff;
        const height = (bytes[dataStart + 8] | (bytes[dataStart + 9] << 8)) & 0x3fff;
        return width >= 1 && height >= 1 ? { width, height } : null;
      }
      if (id === "VP8L" && size >= 5 && bytes[dataStart] === 0x2f) {
        const bits = readU32LE(bytes, dataStart + 1);
        const width = (bits & 0x3fff) + 1;
        const height = ((bits >>> 14) & 0x3fff) + 1;
        return width >= 1 && height >= 1 ? { width, height } : null;
      }
      offset = dataStart + size + (size & 1);
    }
  }
  return null;
}

export async function resolveRawImageDimensions(
  sourceBuffer: ArrayBuffer,
  unorientedBlob: Blob,
  orientation: ExifOrientation,
  sourceSize?: ImageDimensions,
): Promise<ImageDimensions> {
  if (sourceSize && Number.isFinite(sourceSize.width) && Number.isFinite(sourceSize.height)
    && sourceSize.width >= 1 && sourceSize.height >= 1) {
    return rawDimensionsFromVisual(
      { width: Math.round(sourceSize.width), height: Math.round(sourceSize.height) },
      orientation,
    );
  }
  const fromHeader = readRawImageDimensions(sourceBuffer);
  if (fromHeader) return fromHeader;
  const probe = await createImageBitmap(unorientedBlob, { imageOrientation: "none" });
  try {
    return { width: probe.width, height: probe.height };
  } finally {
    probe.close();
  }
}

export async function decodeOrientedSliceBitmap(
  cropSourceBlob: Blob,
  slice: SplitRect,
  orientation: ExifOrientation,
  rawSize?: ImageDimensions,
): Promise<ImageBitmap> {
  if (orientation === 1) {
    return createImageBitmap(cropSourceBlob, slice.x, slice.y, slice.width, slice.height);
  }
  if (!rawSize) {
    throw new Error("SPLIT_MISSING_RAW_DIMENSIONS");
  }
  const rawRect = visualSliceToRawRect(slice, rawSize, orientation);
  return createImageBitmap(
    cropSourceBlob,
    rawRect.x,
    rawRect.y,
    rawRect.width,
    rawRect.height,
    { imageOrientation: "none" },
  );
}

export function drawOrientedSliceToContext(
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  bitmap: ImageBitmap,
  slice: SplitRect,
  orientation: ExifOrientation,
  fillWhiteBackground: boolean,
): void {
  context.setTransform(1, 0, 0, 1, 0, 0);
  if (fillWhiteBackground) {
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, slice.width, slice.height);
  }
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  if (orientation !== 1) {
    const [a, b, c, d, e, f] = orientationCanvasTransform(slice.width, slice.height, orientation);
    context.setTransform(a, b, c, d, e, f);
  }
  context.drawImage(bitmap, 0, 0);
  context.setTransform(1, 0, 0, 1, 0, 0);
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}
