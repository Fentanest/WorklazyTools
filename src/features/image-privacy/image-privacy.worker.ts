/// <reference lib="webworker" />

import ExifReader from "exifreader";
import type { ExpandedTags } from "exifreader";
import { createZipArchiveBlob } from "../../utils/zipArchive.ts";
import { HeicUnsupportedError, isHeicBuffer, isHeicFile } from "../../utils/heicDecode.ts";
import { readJpegOrientation, stripImageMetadata } from "./metadataStripper.ts";

interface PrivacyInput { name: string; type: string; buffer: ArrayBuffer }
type OrientationMode = "keep-orientation" | "bake-orientation";

interface TagDetail { group: string; name: string; value: string }

interface PrivacyMetadata {
  make: string;
  model: string;
  lensModel: string;
  software: string;
  dateTime: string;
  latitude: string;
  longitude: string;
  orientation: string;
  orientationValue: number | null;
  foundCount: number;
  hasGps: boolean;
}

interface DiagnosticItem {
  name: string;
  type: string;
  size: number;
  format: "jpeg" | "png" | "webp" | "heic" | "unknown";
  isHeic: boolean;
  metadata: PrivacyMetadata;
  tags: TagDetail[];
  inspectError?: string;
}

interface CleanedFile { sourceName: string; fileName: string; mimeType: string; bytes: Uint8Array; metadata: PrivacyMetadata; removedCount: number; lossless: boolean; keptIcc: boolean; orientationKept: boolean; format: string; outputFormat: string }

type WorkerRequest = {
  type?: "inspect" | "clean";
  files: PrivacyInput[];
  language?: string;
  anonymizeNames?: boolean;
  orientationMode?: OrientationMode;
};

const EMPTY_METADATA: PrivacyMetadata = {
  make: "", model: "", lensModel: "", software: "", dateTime: "",
  latitude: "", longitude: "", orientation: "", orientationValue: null,
  foundCount: 0, hasGps: false,
};

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const language = event.data.language === "en" ? "en" : "ko";
  try {
    if (event.data.type === "inspect") {
      if (!event.data.files.length) throw new Error(local(language, "확인할 사진을 선택해 주세요.", "Choose at least one photo."));
      const items = event.data.files.map(inspectInput);
      self.postMessage({ type: "inspection", items });
      return;
    }
    if (!event.data.files.length) throw new Error(local(language, "사진을 한 장 이상 선택해 주세요.", "Choose at least one photo."));
    const anonymizeNames = event.data.type === "clean" ? event.data.anonymizeNames === true : false;
    const orientationMode: OrientationMode = event.data.type === "clean" && event.data.orientationMode === "bake-orientation"
      ? "bake-orientation"
      : "keep-orientation";
    await cleanFiles(event.data.files, language, anonymizeNames, orientationMode);
  } catch (error) {
    const code = error instanceof HeicUnsupportedError || (typeof error === "object" && error && "code" in error && (error as { code?: string }).code === "HEIC_UNSUPPORTED")
      ? "HEIC_UNSUPPORTED"
      : "PROCESSING_ERROR";
    const message = code === "HEIC_UNSUPPORTED"
      ? local(
        language,
        "이 브라우저는 HEIC·HEIF 사진을 변환하지 못했습니다. Safari 또는 HEIC를 지원하는 브라우저에서 열거나 JPG·PNG·WebP로 변환한 뒤 다시 시도해 주세요.",
        "This browser could not convert the HEIC/HEIF photo. Open it in Safari or another browser with HEIC support, or convert it to JPG, PNG or WebP and try again.",
      )
      : local(language, "사진의 메타데이터를 처리하지 못했습니다.", "The photo metadata could not be processed.");
    self.postMessage({ type: "error", code, message });
  }
};

function inspectInput(input: PrivacyInput): DiagnosticItem {
  const bytes = new Uint8Array(input.buffer);
  const isHeic = isHeicFile({ name: input.name, type: input.type }) || isHeicBuffer(bytes);
  const format = detectFormat(bytes, isHeic);
  let tags: Partial<ExpandedTags> = {};
  let inspectError: string | undefined;
  try {
    tags = ExifReader.load(input.buffer, { async: false, expanded: true }) as Partial<ExpandedTags>;
  } catch {
    inspectError = "METADATA_READ_FAILED";
  }
  const exif = (tags.exif || {}) as Record<string, unknown>;
  const gps = (tags.gps || {}) as Record<string, unknown>;
  const orientationTag = exif.Orientation;
  const orientationValue = parseOrientationTag(orientationTag) ?? (!isHeic && format === "jpeg" ? readJpegOrientation(bytes) : null);
  const latitudeValue = Number(gps.Latitude);
  const longitudeValue = Number(gps.Longitude);
  const metadata: PrivacyMetadata = {
    make: tagText(exif, "Make"),
    model: tagText(exif, "Model"),
    lensModel: tagText(exif, "LensModel"),
    software: tagText(exif, "Software"),
    dateTime: tagText(exif, "DateTimeOriginal") || tagText(exif, "DateTime"),
    latitude: coordinateText(latitudeValue),
    longitude: coordinateText(longitudeValue),
    orientation: orientationValue !== null ? String(orientationValue) : (tagText(exif, "Orientation")),
    orientationValue,
    foundCount: countMetadataTags(tags as ExpandedTags),
    hasGps: Number.isFinite(latitudeValue) || Number.isFinite(longitudeValue) || Object.keys(gps).length > 0,
  };
  return {
    name: input.name,
    type: input.type,
    size: input.buffer.byteLength,
    format,
    isHeic,
    metadata,
    tags: collectTagDetails(tags as ExpandedTags),
    ...(inspectError ? { inspectError } : {}),
  };
}

async function cleanFiles(inputs: PrivacyInput[], language: "ko" | "en", anonymizeNames: boolean, orientationMode: OrientationMode) {
  const cleaned: CleanedFile[] = [];
  const usedNames = new Set<string>();
  for (let index = 0; index < inputs.length; index += 1) {
    const input = inputs[index];
    const diagnostic = inspectInput(input);
    const metadata = diagnostic.metadata;
    let bytes: Uint8Array;
    let mimeType: string;
    let removedCount = 0;
    let lossless = true;
    let keptIcc = false;
    let orientationKept = false;
    let format: string = diagnostic.format;

    if (diagnostic.isHeic) {
      const transcoded = await transcodeHeicInWorker(input, language);
      bytes = new Uint8Array(await transcoded.arrayBuffer());
      mimeType = transcoded.type || "image/jpeg";
      lossless = false;
      format = "heic";
    } else if (diagnostic.format === "jpeg" || diagnostic.format === "png" || diagnostic.format === "webp") {
      const rotated = metadata.orientationValue !== null && metadata.orientationValue >= 2 && metadata.orientationValue <= 8;
      if (orientationMode === "bake-orientation" && rotated) {
        const baked = await bakeOrientationInWorker(input);
        bytes = new Uint8Array(await baked.arrayBuffer());
        mimeType = baked.type || formatMime(diagnostic.format);
        lossless = false;
        orientationKept = false;
        removedCount = metadata.foundCount;
      } else {
        const stripped = stripImageMetadata(input.buffer, { keepOrientation: orientationMode === "keep-orientation" });
        bytes = stripped.bytes;
        mimeType = stripped.mimeType;
        format = stripped.format;
        removedCount = stripped.removedCount;
        lossless = true;
        keptIcc = stripped.keptIcc;
        orientationKept = orientationMode === "keep-orientation"
          && stripped.format === "jpeg"
          && stripped.orientation !== null
          && stripped.orientation >= 2
          && stripped.orientation <= 8;
      }
    } else {
      throw new Error("UNSUPPORTED_IMAGE_FORMAT");
    }

    const fileName = buildOutputName(input.name, mimeType, index, anonymizeNames, language, usedNames);
    cleaned.push({
      sourceName: input.name,
      fileName,
      mimeType,
      bytes,
      metadata,
      removedCount,
      lossless,
      keptIcc,
      orientationKept,
      format,
      outputFormat: formatNameFromMime(mimeType),
    });
  }

  const cleanedFiles = cleaned.map((item) => ({
    fileName: item.fileName,
    mimeType: item.mimeType,
    buffer: toArrayBuffer(item.bytes),
  }));
  let buffer: ArrayBuffer;
  let fileName: string;
  let mimeType: string;
  if (cleaned.length === 1) {
    buffer = toArrayBuffer(cleaned[0].bytes);
    fileName = cleaned[0].fileName;
    mimeType = cleaned[0].mimeType;
  } else {
    const archive = await createZipArchiveBlob(
      cleaned.map((item) => ({
        fileName: item.fileName,
        blob: new Blob([item.bytes], { type: item.mimeType }),
      })),
      undefined,
      undefined,
      undefined,
      { level: 6 },
    );
    buffer = await archive.arrayBuffer();
    fileName = language === "en" ? "worklazy-metadata-removed.zip" : "worklazy-메타데이터제거.zip";
    mimeType = "application/zip";
  }
  const metadata = cleaned.length === 1 ? cleaned[0].metadata : EMPTY_METADATA;
  const response = {
    type: "result",
    items: cleaned.map((item) => ({
      sourceName: item.sourceName,
      outputName: item.fileName,
      metadata: item.metadata,
      foundCount: item.metadata.foundCount,
      removedCount: item.removedCount,
      lossless: item.lossless,
      keptIcc: item.keptIcc,
      orientationKept: item.orientationKept,
      format: item.format,
      outputFormat: item.outputFormat,
    })),
    metadata,
    buffer,
    mimeType,
    fileName,
    cleanedFiles,
    allLossless: cleaned.every((item) => item.lossless),
  };
  self.postMessage(response, [buffer, ...cleanedFiles.map((item) => item.buffer)]);
}

async function transcodeHeicInWorker(input: PrivacyInput, language: "ko" | "en") {
  if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas === "undefined") {
    throw new HeicUnsupportedError();
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(new Blob([input.buffer], { type: input.type || "image/heic" }), { imageOrientation: "from-image" });
  } catch {
    throw new HeicUnsupportedError(language);
  }
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("canvas-unavailable");
    context.drawImage(bitmap, 0, 0);
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.94 });
    canvas.width = 1;
    canvas.height = 1;
    return blob;
  } finally {
    bitmap.close();
  }
}

async function bakeOrientationInWorker(input: PrivacyInput) {
  if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas === "undefined") {
    throw new Error("canvas-unavailable");
  }
  const bitmap = await createImageBitmap(new Blob([input.buffer], { type: input.type || "application/octet-stream" }), { imageOrientation: "from-image" });
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("canvas-unavailable");
    context.drawImage(bitmap, 0, 0);
    const requested = input.type === "image/png" ? "image/png" : input.type === "image/webp" ? "image/webp" : "image/jpeg";
    const blob = await canvas.convertToBlob({ type: requested, quality: 0.94 });
    canvas.width = 1;
    canvas.height = 1;
    return blob;
  } finally {
    bitmap.close();
  }
}

function detectFormat(bytes: Uint8Array, isHeic: boolean): DiagnosticItem["format"] {
  if (isHeic) return "heic";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") return "webp";
  return "unknown";
}

function buildOutputName(originalName: string, mimeType: string, index: number, anonymizeNames: boolean, language: "ko" | "en", usedNames: Set<string>) {
  const extension = mimeType === "image/png" ? "png" : mimeType === "image/webp" ? "webp" : "jpg";
  if (anonymizeNames) return `photo-${String(index + 1).padStart(2, "0")}.${extension}`;
  const base = sanitizeName(originalName.replace(/\.[^.]+$/, "")) || "image";
  const suffix = language === "en" ? "metadata-removed" : "메타데이터제거";
  let fileName = `${base}-${suffix}.${extension}`;
  let counter = 2;
  while (usedNames.has(fileName.toLowerCase())) {
    fileName = `${base}-${counter}-${suffix}.${extension}`;
    counter += 1;
  }
  usedNames.add(fileName.toLowerCase());
  return fileName;
}

function tagText(tags: Record<string, unknown>, name: string) {
  const tag = tags[name] as { description?: string; value?: unknown } | undefined;
  if (!tag || typeof tag !== "object") return "";
  if (typeof tag.description === "string") return tag.description;
  if (Array.isArray(tag.value)) return tag.value.join(", ");
  return tag.value === undefined || tag.value === null ? "" : String(tag.value);
}

function parseOrientationTag(tag: unknown): number | null {
  if (!tag || typeof tag !== "object") return null;
  const value = (tag as { value?: unknown }).value;
  const raw = Array.isArray(value) ? value[0] : value;
  const numeric = typeof raw === "number" ? raw : Number(raw);
  return Number.isInteger(numeric) && numeric >= 1 && numeric <= 8 ? numeric : null;
}

function coordinateText(value: number) {
  return Number.isFinite(value) ? Number(value).toFixed(6).replace(/0+$/, "").replace(/\.$/, "") : "";
}

function countMetadataTags(tags: ExpandedTags) {
  return [tags.exif, tags.gps, tags.xmp, tags.iptc].reduce((count, group) => {
    if (!group) return count;
    return count + Object.keys(group).filter((key) => key !== "_raw" && !key.startsWith("_")).length;
  }, 0);
}

function collectTagDetails(tags: ExpandedTags): TagDetail[] {
  const details: TagDetail[] = [];
  for (const group of ["exif", "gps", "xmp", "iptc"] as const) {
    const value = tags[group] as Record<string, unknown> | undefined;
    if (!value) continue;
    for (const [name, tag] of Object.entries(value)) {
      if (name === "_raw" || name.startsWith("_")) continue;
      let text: string;
      if (tag && typeof tag === "object" && "description" in tag) {
        const description = (tag as { description?: unknown }).description;
        const raw = (tag as { value?: unknown }).value;
        text = typeof description === "string" && description ? description : raw === undefined ? "" : Array.isArray(raw) ? raw.join(", ") : String(raw);
      } else {
        text = tag === undefined || tag === null ? "" : String(tag);
      }
      if (!text) continue;
      details.push({ group, name, value: text.length > 160 ? `${text.slice(0, 157)}...` : text });
    }
  }
  return details;
}

function sanitizeName(name: string) {
  return name.trim().replace(/[\\/:*?"<>|]+/g, "-");
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function formatMime(format: string) {
  return `image/${format}`;
}

function formatNameFromMime(mimeType: string) {
  if (mimeType === "image/png") return "png";
  if (mimeType === "image/webp") return "webp";
  return "jpeg";
}

function ascii(bytes: Uint8Array, start: number, end: number) {
  let value = "";
  for (let index = start; index < end; index += 1) value += String.fromCharCode(bytes[index]);
  return value;
}

function local(language: "ko" | "en", korean: string, english: string) {
  return language === "en" ? english : korean;
}

export {};
