import type { RasterFormat } from "./types.ts";

export type ImageInspection =
  | { kind: "raster"; format: RasterFormat; width: number; height: number; hasAlpha: boolean; isCmyk: boolean; components: number; adobeTransform?: number }
  | { kind: "animated-gif"; width: number; height: number; frames: number }
  | { kind: "static-gif"; width: number; height: number }
  | { kind: "vector"; format: "svg" | "emf" | "wmf" }
  | { kind: "unknown" };

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  if (bytes.length < signature.length) return false;
  for (let index = 0; index < signature.length; index += 1) {
    if (bytes[index] !== signature[index]) return false;
  }
  return true;
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  let text = "";
  for (let index = 0; index < length && start + index < bytes.length; index += 1) {
    text += String.fromCharCode(bytes[start + index]!);
  }
  return text;
}

function readU16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function readU16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (((bytes[offset] ?? 0) << 24) | ((bytes[offset + 1] ?? 0) << 16) | ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0)) >>> 0;
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (((bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8) | ((bytes[offset + 2] ?? 0) << 16) | ((bytes[offset + 3] ?? 0) << 24)) >>> 0);
}

function readI32LE(bytes: Uint8Array, offset: number): number {
  return readU32LE(bytes, offset) | 0;
}

const JPEG_SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

export function isJpegBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

export function parseJpegInfo(bytes: Uint8Array): { width: number; height: number; components: number; adobeTransform?: number } | null {
  if (!isJpegBytes(bytes)) return null;
  let width = 0;
  let height = 0;
  let components = 0;
  let adobeTransform: number | undefined;
  let offset = 2;
  while (offset + 3 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    let markerOffset = offset + 1;
    while (markerOffset < bytes.length && bytes[markerOffset] === 0xff) markerOffset += 1;
    if (markerOffset >= bytes.length) break;
    const marker = bytes[markerOffset]!;
    offset = markerOffset + 1;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9 || marker === 0xda) break;
    if (offset + 1 >= bytes.length) break;
    const length = readU16BE(bytes, offset);
    if (length < 2 || offset + length > bytes.length) break;
    const payload = offset + 2;
    if (JPEG_SOF_MARKERS.has(marker) && length >= 8) {
      height = readU16BE(bytes, payload + 1);
      width = readU16BE(bytes, payload + 3);
      components = bytes[payload + 5] ?? 0;
    } else if (marker === 0xee && length >= 13 && ascii(bytes, payload, 5) === "Adobe") {
      adobeTransform = bytes[payload + 11];
    }
    offset += length;
  }
  if (!width || !height) return null;
  return { width, height, components, adobeTransform };
}

function parsePngInfo(bytes: Uint8Array): { width: number; height: number; hasAlpha: boolean } | null {
  if (!startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return null;
  if (bytes.length < 33 || ascii(bytes, 12, 4) !== "IHDR") return null;
  const width = readU32BE(bytes, 16);
  const height = readU32BE(bytes, 20);
  const colorType = bytes[25]!;
  let hasAlpha = colorType === 4 || colorType === 6;
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = readU32BE(bytes, offset);
    const type = ascii(bytes, offset + 4, 4);
    if (type === "tRNS") hasAlpha = true;
    if (type === "IEND") break;
    offset += 12 + length;
  }
  if (!width || !height) return null;
  return { width, height, hasAlpha };
}

function parseWebpInfo(bytes: Uint8Array): { width: number; height: number; hasAlpha: boolean } | null {
  if (bytes.length < 30 || ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 4) !== "WEBP") return null;
  let offset = 12;
  let width = 0;
  let height = 0;
  let hasAlpha = false;
  while (offset + 8 <= bytes.length) {
    const fourcc = ascii(bytes, offset, 4);
    const size = readU32LE(bytes, offset + 4);
    const data = offset + 8;
    if (fourcc === "VP8X" && data + 10 <= bytes.length) {
      const flags = bytes[data]!;
      hasAlpha = (flags & 0x10) !== 0;
      width = 1 + ((bytes[data + 4] ?? 0) | ((bytes[data + 5] ?? 0) << 8) | ((bytes[data + 6] ?? 0) << 16));
      height = 1 + ((bytes[data + 7] ?? 0) | ((bytes[data + 8] ?? 0) << 8) | ((bytes[data + 9] ?? 0) << 16));
    } else if (fourcc === "VP8L" && data + 5 <= bytes.length && bytes[data] === 0x2f) {
      const bits = readU32LE(bytes, data + 1);
      width = (bits & 0x3fff) + 1;
      height = ((bits >>> 14) & 0x3fff) + 1;
      if (((bits >>> 28) & 1) === 1) hasAlpha = true;
    } else if (fourcc === "VP8 " && data + 10 <= bytes.length) {
      if (bytes[data + 3] === 0x9d && bytes[data + 4] === 0x01 && bytes[data + 5] === 0x2a) {
        width = readU16LE(bytes, data + 6) & 0x3fff;
        height = readU16LE(bytes, data + 8) & 0x3fff;
      }
    }
    offset = data + size + (size % 2);
    if (width && height) break;
  }
  if (!width || !height) return null;
  return { width, height, hasAlpha };
}

function parseBmpInfo(bytes: Uint8Array): { width: number; height: number; bitCount: number } | null {
  if (bytes.length < 30 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) return null;
  const dibSize = readU32LE(bytes, 14);
  if (dibSize < 12) return null;
  if (dibSize === 12) {
    const width = readU16LE(bytes, 18);
    const height = readU16LE(bytes, 20);
    const bitCount = readU16LE(bytes, 24);
    return width && height ? { width, height, bitCount } : null;
  }
  const width = readI32LE(bytes, 18);
  const height = Math.abs(readI32LE(bytes, 22));
  const bitCount = readU16LE(bytes, 28);
  return width && height ? { width, height, bitCount } : null;
}

function skipGifSubBlocks(bytes: Uint8Array, start: number): number {
  let offset = start;
  while (offset < bytes.length) {
    const size = bytes[offset]!;
    offset += 1;
    if (size === 0) return offset;
    offset += size;
  }
  return offset;
}

function parseGifInfo(bytes: Uint8Array): { width: number; height: number; frames: number } | null {
  if (bytes.length < 13) return null;
  const header = ascii(bytes, 0, 6);
  if (header !== "GIF87a" && header !== "GIF89a") return null;
  const width = readU16LE(bytes, 6);
  const height = readU16LE(bytes, 8);
  const packed = bytes[10]!;
  let offset = 13;
  if (packed & 0x80) offset += 3 * (1 << ((packed & 0x07) + 1));
  let frames = 0;
  while (offset < bytes.length) {
    const block = bytes[offset];
    offset += 1;
    if (block === 0x3b) break;
    if (block === 0x21) {
      if (offset >= bytes.length) break;
      offset += 1;
      offset = skipGifSubBlocks(bytes, offset);
      continue;
    }
    if (block === 0x2c) {
      frames += 1;
      if (offset + 9 > bytes.length) break;
      const localPacked = bytes[offset + 8]!;
      offset += 9;
      if (localPacked & 0x80) offset += 3 * (1 << ((localPacked & 0x07) + 1));
      if (offset < bytes.length) offset += 1;
      offset = skipGifSubBlocks(bytes, offset);
      continue;
    }
    break;
  }
  if (!width || !height) return null;
  return { width, height, frames };
}

function looksLikeSvg(bytes: Uint8Array): boolean {
  const sample = ascii(bytes, 0, Math.min(bytes.length, 1024)).trimStart();
  return /^<svg[\s>]/i.test(sample) || (/^<\?xml/i.test(sample) && /<svg[\s>]/i.test(sample));
}

function looksLikeEmf(bytes: Uint8Array): boolean {
  return bytes.length >= 44 && ascii(bytes, 40, 4) === " EMF";
}

function looksLikeWmf(bytes: Uint8Array): boolean {
  if (bytes.length >= 4 && bytes[0] === 0xd7 && bytes[1] === 0xcd && bytes[2] === 0xc6 && bytes[3] === 0x9a) return true;
  return bytes.length >= 4 && bytes[0] === 0x01 && bytes[1] === 0x00 && bytes[2] === 0x09 && bytes[3] === 0x00;
}

export function inspectImageMagic(bytes: Uint8Array): ImageInspection {
  if (isJpegBytes(bytes)) {
    const info = parseJpegInfo(bytes);
    if (!info) return { kind: "unknown" };
    const isCmyk = info.components === 4 || info.adobeTransform === 0 || info.adobeTransform === 2;
    return { kind: "raster", format: "jpeg", width: info.width, height: info.height, hasAlpha: false, isCmyk, components: info.components, adobeTransform: info.adobeTransform };
  }
  const png = parsePngInfo(bytes);
  if (png) return { kind: "raster", format: "png", width: png.width, height: png.height, hasAlpha: png.hasAlpha, isCmyk: false, components: png.hasAlpha ? 4 : 3 };
  const webp = parseWebpInfo(bytes);
  if (webp) return { kind: "raster", format: "webp", width: webp.width, height: webp.height, hasAlpha: webp.hasAlpha, isCmyk: false, components: webp.hasAlpha ? 4 : 3 };
  const bmp = parseBmpInfo(bytes);
  if (bmp) return { kind: "raster", format: "bmp", width: bmp.width, height: bmp.height, hasAlpha: bmp.bitCount === 32, isCmyk: false, components: bmp.bitCount === 32 ? 4 : 3 };
  const gif = parseGifInfo(bytes);
  if (gif) {
    return gif.frames >= 2
      ? { kind: "animated-gif", width: gif.width, height: gif.height, frames: gif.frames }
      : { kind: "static-gif", width: gif.width, height: gif.height };
  }
  if (looksLikeSvg(bytes)) return { kind: "vector", format: "svg" };
  if (looksLikeEmf(bytes)) return { kind: "vector", format: "emf" };
  if (looksLikeWmf(bytes)) return { kind: "vector", format: "wmf" };
  return { kind: "unknown" };
}

export function inspectImageFile(bytes: Uint8Array, filename: string): ImageInspection {
  const extension = filename.split(".").pop()?.toLowerCase() ?? "";
  const inspected = inspectImageMagic(bytes);
  if (inspected.kind !== "unknown") return inspected;
  if (extension === "svg") return { kind: "vector", format: "svg" };
  if (extension === "emf") return { kind: "vector", format: "emf" };
  if (extension === "wmf") return { kind: "vector", format: "wmf" };
  return inspected;
}

export function isTransparentPng(bytes: Uint8Array): boolean {
  const info = inspectImageMagic(bytes);
  return info.kind === "raster" && info.format === "png" && info.hasAlpha;
}

export function isOpaquePng(bytes: Uint8Array): boolean {
  const info = inspectImageMagic(bytes);
  return info.kind === "raster" && info.format === "png" && !info.hasAlpha;
}

function jpegApp1ExifByteLength(bytes: Uint8Array): number {
  if (!isJpegBytes(bytes)) return 0;
  let total = 0;
  let offset = 2;
  while (offset + 3 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    let markerOffset = offset + 1;
    while (markerOffset < bytes.length && bytes[markerOffset] === 0xff) markerOffset += 1;
    if (markerOffset >= bytes.length) break;
    const marker = bytes[markerOffset]!;
    offset = markerOffset + 1;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9 || marker === 0xda) break;
    if (offset + 1 >= bytes.length) break;
    const length = readU16BE(bytes, offset);
    if (length < 2 || offset + length > bytes.length) break;
    if (marker === 0xe1 && length >= 8 && ascii(bytes, offset + 2, 6) === "Exif\0\0") total += 2 + length;
    offset += length;
  }
  return total;
}

function pngChunkByteLength(bytes: Uint8Array, targetTypes: readonly string[]): number {
  if (!startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 0;
  let total = 0;
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = readU32BE(bytes, offset);
    const type = ascii(bytes, offset + 4, 4);
    if (targetTypes.includes(type)) total += 12 + length;
    if (type === "IEND") break;
    offset += 12 + length;
  }
  return total;
}

function webpChunkByteLength(bytes: Uint8Array, targetFourcc: string): number {
  if (bytes.length < 12 || ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 4) !== "WEBP") return 0;
  let total = 0;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const fourcc = ascii(bytes, offset, 4);
    const size = readU32LE(bytes, offset + 4);
    if (fourcc === targetFourcc) total += 8 + size + (size % 2);
    offset += 8 + size + (size % 2);
  }
  return total;
}

export function exifMetadataByteLength(bytes: Uint8Array): number {
  return jpegApp1ExifByteLength(bytes)
    + pngChunkByteLength(bytes, ["eXIf"])
    + webpChunkByteLength(bytes, "EXIF");
}

export function hasExifMetadata(bytes: Uint8Array): boolean {
  return exifMetadataByteLength(bytes) > 0;
}
