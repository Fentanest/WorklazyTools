import ExifReader, { type ExpandedTags } from "exifreader";

import { PREFLIGHT_LIMITS, type PreflightMediaItem } from "../types.ts";

export interface MediaExifInput {
  internalPath: string;
  bytes: Uint8Array;
  mimeType?: string;
  sha256?: string;
  originalName?: string;
  altText?: string;
  inApprovalBox?: boolean;
}

type TagLike = { description?: unknown; value?: unknown };

function isJpeg(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function isPng(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
}

function isWebp(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
  return ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP";
}

function isTiff(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  return (bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00)
    || (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a);
}

export function isRasterImageBytes(bytes: Uint8Array): boolean {
  return isJpeg(bytes) || isPng(bytes) || isWebp(bytes) || isTiff(bytes);
}

export function detectImageMime(bytes: Uint8Array, fallbackPath?: string): string {
  if (isJpeg(bytes)) return "image/jpeg";
  if (isPng(bytes)) return "image/png";
  if (isWebp(bytes)) return "image/webp";
  if (isTiff(bytes)) return "image/tiff";
  const ext = fallbackPath?.split(".").pop()?.toLowerCase() ?? "";
  const byExtension: Record<string, string> = {
    jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
    gif: "image/gif", tif: "image/tiff", tiff: "image/tiff", bmp: "image/bmp",
    svg: "image/svg+xml", emf: "image/x-emf", wmf: "image/x-wmf",
  };
  return byExtension[ext] ?? "application/octet-stream";
}

function toExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer | SharedArrayBuffer;
  if (copy instanceof ArrayBuffer) return copy;
  const result = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(result).set(bytes);
  return result;
}

function tagText(tags: Record<string, unknown>, name: string): string | undefined {
  const tag = tags[name] as TagLike | undefined;
  if (!tag) return undefined;
  if (typeof tag.description === "string" && tag.description.trim()) return tag.description.trim();
  if (typeof tag.value === "string" && tag.value.trim()) return tag.value.trim();
  if (typeof tag.value === "number" && Number.isFinite(tag.value)) return String(tag.value);
  if (Array.isArray(tag.value)) return tag.value.map((item) => String(item)).join(", ").trim() || undefined;
  return undefined;
}

function findInGroups(groups: Array<Record<string, unknown>>, names: string[]): string | undefined {
  for (const name of names) {
    for (const group of groups) {
      const direct = tagText(group, name);
      if (direct !== undefined) return direct;
      for (const key of Object.keys(group)) {
        if (key.toLowerCase() === name.toLowerCase()) {
          const value = tagText(group, key);
          if (value !== undefined) return value;
        }
      }
    }
  }
  return undefined;
}

function countTags(tags: Partial<ExpandedTags>): number {
  let count = 0;
  for (const groupName of ["exif", "gps", "iptc", "xmp", "photoshop", "pngText", "png", "riff", "jfif", "icc", "makerNotes", "composite"] as const) {
    const group = (tags as Record<string, unknown>)[groupName];
    if (!group || typeof group !== "object") continue;
    for (const key of Object.keys(group as Record<string, unknown>)) {
      if (key === "_raw" || key.startsWith("_")) continue;
      count += 1;
    }
  }
  return count;
}

export function scanMediaExif(inputs: readonly MediaExifInput[]): PreflightMediaItem[] {
  const items: PreflightMediaItem[] = [];
  let totalScannedBytes = 0;
  let scannedCount = 0;
  for (const input of inputs) {
    const mimeType = input.mimeType ?? detectImageMime(input.bytes, input.internalPath);
    const item: PreflightMediaItem = {
      internalPath: input.internalPath,
      byteSize: input.bytes.length,
      mimeType,
      ...(input.sha256 ? { sha256: input.sha256 } : {}),
      ...(input.originalName ? { originalName: input.originalName } : {}),
      ...(input.altText ? { altText: input.altText } : {}),
      ...(input.inApprovalBox ? { inApprovalBox: true } : {}),
    };
    if (!isRasterImageBytes(input.bytes)) {
      item.scanSkippedReason = "unsupported-vector";
      items.push(item);
      continue;
    }
    if (scannedCount >= PREFLIGHT_LIMITS.maxExifImages) {
      item.scanSkippedReason = "count-cap";
      items.push(item);
      continue;
    }
    if (totalScannedBytes + input.bytes.length > PREFLIGHT_LIMITS.maxTotalExifBytes) {
      item.scanSkippedReason = "size-cap";
      items.push(item);
      continue;
    }
    const slice = input.bytes.length > PREFLIGHT_LIMITS.exifSliceThresholdBytes
      ? input.bytes.subarray(0, PREFLIGHT_LIMITS.exifSliceBytes)
      : input.bytes;
    scannedCount += 1;
    totalScannedBytes += input.bytes.length;
    try {
      const tags = ExifReader.load(toExactArrayBuffer(slice), { async: false, expanded: true }) as Partial<ExpandedTags>;
      const exif = (tags.exif ?? {}) as Record<string, unknown>;
      const gps = (tags.gps ?? {}) as Record<string, unknown>;
      const iptc = (tags.iptc ?? {}) as Record<string, unknown>;
      const xmp = (tags.xmp ?? {}) as Record<string, unknown>;
      const photoshop = (tags.photoshop ?? {}) as Record<string, unknown>;
      const groups = [exif, iptc, xmp, photoshop];
      const make = findInGroups(groups, ["Make"]);
      const model = findInGroups(groups, ["Model"]);
      const software = findInGroups(groups, ["Software"]);
      const artist = findInGroups(groups, ["Artist", "XPAuthor", "OwnerName", "CameraOwnerName", "Copyright"]);
      const dateTimeOriginal = findInGroups(groups, ["DateTimeOriginal", "CreateDate"]);
      item.exif = {
        hasGps: Object.keys(gps).length > 0,
        ...(make ? { make } : {}),
        ...(model ? { model } : {}),
        ...(software ? { software } : {}),
        ...(artist ? { artist } : {}),
        ...(dateTimeOriginal ? { dateTimeOriginal } : {}),
        tagCount: countTags(tags),
      };
    } catch {
      item.scanSkippedReason = "corrupt-exif";
    }
    items.push(item);
  }
  return items;
}

export function scanDocumentMediaExif(inputs: readonly MediaExifInput[]): PreflightMediaItem[] {
  return scanMediaExif(inputs);
}
