/// <reference lib="webworker" />

import { extractJpegExifSegment, injectJpegExifSegment, readImageOrientation } from "../../image-privacy/metadataStripper.ts";
import { createResultDownload } from "../../../utils/resultDownload.ts";
import { validateSplitSliceSize } from "./autoDetectSlices.ts";
import {
  createUnorientedSourceBlob,
  decodeOrientedSliceBitmap,
  drawOrientedSliceToContext,
  normalizeExifOrientation,
  resolveRawImageDimensions,
} from "./exifOrientation.ts";
import { formatSplitCopy, splitCopy } from "./imageSplitCopy.ts";
import type { SplitOutputFile, SplitWorkerRequest, SplitWorkerResponse } from "./imageSplitTypes.ts";
import type { ImageOutputFormat } from "../types.ts";

const worker = self as unknown as DedicatedWorkerGlobalScope;
let language: "ko" | "en" = "ko";

worker.onmessage = async (event: MessageEvent<SplitWorkerRequest>) => {
  try {
    language = event.data.language === "en" ? "en" : "ko";
    ensureOffscreenSupport();
    const result = await splitImageInWorker(event.data);
    post({ type: "result", result });
  } catch (error) {
    post({ type: "error", error: normalizeError(error) });
  } finally {
    worker.close();
  }
};

function post(message: SplitWorkerResponse) {
  worker.postMessage(message);
}

function ensureOffscreenSupport() {
  if (typeof OffscreenCanvas === "undefined" || typeof createImageBitmap === "undefined") {
    throw codedError("OFFSCREEN_UNAVAILABLE", splitCopy(language).offscreenUnavailable);
  }
  const probe = new OffscreenCanvas(1, 1);
  if (typeof probe.convertToBlob !== "function") {
    throw codedError("OFFSCREEN_UNAVAILABLE", splitCopy(language).offscreenUnavailable);
  }
}

async function splitImageInWorker(request: SplitWorkerRequest) {
  const copy = splitCopy(language);
  const { source, sourceSize, slices, options, archiveName } = request;
  if (!slices.length) throw codedError("SPLIT_NO_SLICES", copy.noSlices);
  for (const slice of slices) {
    const violation = validateSplitSliceSize(slice.width, slice.height, options.tier);
    if (violation) {
      throw codedError("SPLIT_SLICE_TOO_LARGE", formatSplitCopy(copy.sliceTooLarge, { max: violation.maxEdge }));
    }
  }
  const sourceIsJpeg = source.mimeType === "image/jpeg" || /\.jpe?g$/i.test(source.name);
  const sourceExif = !options.stripMetadata && sourceIsJpeg ? extractJpegExifSegment(source.buffer) : undefined;
  const orientation = normalizeExifOrientation(readImageOrientation(source.buffer));
  const cropSourceBlob = orientation === 1
    ? new Blob([source.buffer], { type: source.mimeType || "application/octet-stream" })
    : createUnorientedSourceBlob(source.buffer, source.mimeType);
  const rawSize = orientation === 1
    ? undefined
    : await resolveRawImageDimensions(source.buffer, cropSourceBlob, orientation, sourceSize);
  const files: SplitOutputFile[] = [];

  for (let index = 0; index < slices.length; index += 1) {
    const slice = slices[index];
    let bitmap: ImageBitmap | undefined;
    let canvas: OffscreenCanvas | undefined;
    try {
      bitmap = await decodeOrientedSliceBitmap(cropSourceBlob, slice, orientation, rawSize);
      canvas = new OffscreenCanvas(slice.width, slice.height);
      const context = canvas.getContext("2d", { alpha: true });
      if (!context) throw codedError("SPLIT_CANVAS_ERROR", copy.canvasError);
      drawOrientedSliceToContext(context, bitmap, slice, orientation, options.format === "jpeg");
      let blob = await canvas.convertToBlob({ type: `image/${options.format}`, quality: options.quality });
      const actualFormat = formatFromMime(blob.type, options.format);
      if (!options.stripMetadata && actualFormat === "jpeg" && sourceExif) {
        blob = new Blob([injectJpegExifSegment(new Uint8Array(await blob.arrayBuffer()), sourceExif, true)], { type: "image/jpeg" });
      }
      files.push({
        fileName: `${options.baseName}-${String(index + 1).padStart(2, "0")}.${formatExtension(actualFormat)}`,
        blob,
        mimeType: blob.type,
        size: blob.size,
      });
    } finally {
      bitmap?.close();
      if (canvas) {
        canvas.width = 1;
        canvas.height = 1;
      }
    }
    progress(8 + ((index + 1) / slices.length) * 74, `[${index + 1}/${slices.length}] ${copy.processed}`);
  }

  if (files.length > 1) progress(84, formatSplitCopy(copy.bundling, { count: files.length }));
  const output = await createResultDownload(
    files,
    archiveName,
    undefined,
    ({ loadedBytes, totalBytes }) => {
      const percent = totalBytes > 0 ? (loadedBytes / totalBytes) * 100 : 0;
      progress(84 + percent * 0.15, `${copy.zipping} ${Math.round(percent)}%`);
    },
    { level: 6 },
  );
  const buffer = await output.blob.arrayBuffer();
  progress(100, copy.processed);
  return {
    buffer,
    fileName: output.fileName,
    mimeType: output.blob.type,
    warnings: [],
    images: files,
  };
}

function progress(value: number, message: string) {
  post({ type: "progress", progress: Math.round(value), message });
}

function codedError(code: string, message: string) {
  return Object.assign(new Error(message), { code });
}

function formatExtension(format: ImageOutputFormat) {
  return format === "jpeg" ? "jpg" : format;
}

function formatFromMime(mimeType: string, requested: ImageOutputFormat): ImageOutputFormat {
  if (mimeType === "image/png") return "png";
  if (mimeType === "image/jpeg") return "jpeg";
  if (mimeType === "image/webp") return "webp";
  return requested;
}

function normalizeError(error: unknown) {
  const code = typeof error === "object" && error && "code" in error
    ? String((error as { code?: unknown }).code)
    : "SPLIT_ENCODE_ERROR";
  const message = error instanceof Error ? error.message : String(error);
  return { code, message };
}

export {};
