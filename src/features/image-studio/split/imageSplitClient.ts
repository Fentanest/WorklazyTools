import { extractJpegExifSegment, injectJpegExifSegment, readImageOrientation } from "../../image-privacy/metadataStripper.ts";
import { createResultDownload } from "../../../utils/resultDownload.ts";
import { validateSplitSliceSize, type SplitRect } from "./autoDetectSlices.ts";
import {
  createUnorientedSourceBlob,
  decodeOrientedSliceBitmap,
  drawOrientedSliceToContext,
  normalizeExifOrientation,
  resolveRawImageDimensions,
  type ImageDimensions,
} from "./exifOrientation.ts";
import { formatSplitCopy, splitCopy, type ImageSplitLanguage } from "./imageSplitCopy.ts";
import type {
  SplitEncodeOptions,
  SplitOutputFile,
  SplitWorkerRequest,
  SplitWorkerResponse,
  SplitWorkerResult,
} from "./imageSplitTypes.ts";
import type { ImageOutputFormat, ImageWorkerInput, ImageWorkerProgress } from "../types.ts";

function codedError(code: string, message: string) {
  return Object.assign(new Error(message), { code });
}

function validateSlices(slices: SplitRect[], options: SplitEncodeOptions, language: ImageSplitLanguage) {
  const copy = splitCopy(language);
  if (!slices.length) throw codedError("SPLIT_NO_SLICES", copy.noSlices);
  for (const slice of slices) {
    if (![slice.x, slice.y, slice.width, slice.height].every((value) => Number.isFinite(value))
      || slice.x < 0 || slice.y < 0 || slice.width < 1 || slice.height < 1) {
      throw codedError("SPLIT_SLICE_INVALID", copy.sliceInvalid);
    }
    const violation = validateSplitSliceSize(slice.width, slice.height, options.tier);
    if (violation) {
      throw codedError("SPLIT_SLICE_TOO_LARGE", formatSplitCopy(copy.sliceTooLarge, { max: violation.maxEdge }));
    }
  }
}

async function runSplitWorker(
  request: SplitWorkerRequest,
  transfers: ArrayBuffer[],
  onProgress: ImageWorkerProgress | undefined,
  signal: AbortSignal | undefined,
  language: ImageSplitLanguage,
) {
  const worker = new Worker(new URL("./imageSplit.worker.ts", import.meta.url), { type: "module" });
  return new Promise<SplitWorkerResult>((resolve, reject) => {
    let settled = false;
    const finish = () => {
      if (settled) return false;
      settled = true;
      signal?.removeEventListener("abort", abort);
      worker.terminate();
      return true;
    };
    const abort = () => {
      if (!finish()) return;
      reject(new DOMException(language === "en" ? "The split operation was cancelled." : "분할 작업이 취소되었습니다.", "AbortError"));
    };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) return abort();
    worker.onmessage = (event: MessageEvent<SplitWorkerResponse>) => {
      const data = event.data;
      if (data.type === "progress") {
        onProgress?.(data.progress, data.message || splitCopy(language).processing);
        return;
      }
      if (!finish()) return;
      if (data.type === "result") resolve(data.result);
      else reject(codedError(data.error?.code || "SPLIT_ENCODE_ERROR", data.error?.message || splitCopy(language).processing));
    };
    worker.onerror = (event) => {
      if (!finish()) return;
      reject(codedError("SPLIT_WORKER_ERROR", event.message || splitCopy(language).processing));
    };
    worker.postMessage(request, transfers);
  });
}

async function runMainThreadSplit(
  file: File,
  slices: SplitRect[],
  options: SplitEncodeOptions,
  archiveName: string,
  onProgress: ImageWorkerProgress | undefined,
  signal: AbortSignal | undefined,
  language: ImageSplitLanguage,
  sourceSize?: ImageDimensions,
): Promise<SplitWorkerResult> {
  const copy = splitCopy(language);
  const sourceBuffer = await file.arrayBuffer();
  const sourceIsJpeg = file.type === "image/jpeg" || /\.jpe?g$/i.test(file.name);
  const sourceExif = !options.stripMetadata && sourceIsJpeg ? extractJpegExifSegment(sourceBuffer) : undefined;
  const orientation = normalizeExifOrientation(readImageOrientation(sourceBuffer));
  const cropSourceBlob: Blob = orientation === 1
    ? file
    : createUnorientedSourceBlob(sourceBuffer, file.type);
  const rawSize = orientation === 1
    ? undefined
    : await resolveRawImageDimensions(sourceBuffer, cropSourceBlob, orientation, sourceSize);
  const files: SplitOutputFile[] = [];

  for (let index = 0; index < slices.length; index += 1) {
    signal?.throwIfAborted();
    const slice = slices[index];
    let bitmap: ImageBitmap | undefined;
    let canvas: HTMLCanvasElement | undefined;
    try {
      bitmap = await decodeOrientedSliceBitmap(cropSourceBlob, slice, orientation, rawSize);
      canvas = document.createElement("canvas");
      canvas.width = slice.width;
      canvas.height = slice.height;
      const context = canvas.getContext("2d", { alpha: true });
      if (!context) throw codedError("SPLIT_CANVAS_ERROR", copy.canvasError);
      drawOrientedSliceToContext(context, bitmap, slice, orientation, options.format === "jpeg");
      let blob = await new Promise<Blob>((resolve, reject) => {
        canvas!.toBlob((value) => value ? resolve(value) : reject(codedError("SPLIT_ENCODE_ERROR", copy.canvasError)), `image/${options.format}`, options.quality);
      });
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
    signal?.throwIfAborted();
    onProgress?.(8 + ((index + 1) / slices.length) * 74, `[${index + 1}/${slices.length}] ${copy.processed}`);
  }

  if (files.length > 1) onProgress?.(84, formatSplitCopy(copy.bundling, { count: files.length }));
  const output = await createResultDownload(
    files,
    archiveName,
    signal,
    ({ loadedBytes, totalBytes }) => {
      const percent = totalBytes > 0 ? (loadedBytes / totalBytes) * 100 : 0;
      onProgress?.(84 + percent * 0.15, `${copy.zipping} ${Math.round(percent)}%`);
    },
    { level: 6 },
  );
  signal?.throwIfAborted();
  const buffer = await output.blob.arrayBuffer();
  onProgress?.(100, copy.processed);
  return {
    buffer,
    fileName: output.fileName,
    mimeType: output.blob.type,
    warnings: [],
    images: files,
  };
}

export async function splitImages(
  file: File,
  slices: SplitRect[],
  options: SplitEncodeOptions,
  archiveName: string,
  onProgress?: ImageWorkerProgress,
  signal?: AbortSignal,
  language: ImageSplitLanguage = "ko",
  sourceSize?: ImageDimensions,
): Promise<SplitWorkerResult> {
  validateSlices(slices, options, language);
  signal?.throwIfAborted();
  if (typeof Worker === "undefined") {
    return runMainThreadSplit(file, slices, options, archiveName, onProgress, signal, language, sourceSize);
  }
  const source: ImageWorkerInput = {
    name: file.name,
    mimeType: file.type,
    buffer: await file.arrayBuffer(),
  };
  const request: SplitWorkerRequest = {
    type: "split",
    source,
    sourceSize,
    slices,
    options,
    archiveName,
    language,
  };
  try {
    return await runSplitWorker(request, [source.buffer], onProgress, signal, language);
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String((error as { code?: unknown }).code) : "";
    if (code === "OFFSCREEN_UNAVAILABLE") {
      return runMainThreadSplit(file, slices, options, archiveName, onProgress, signal, language, sourceSize);
    }
    throw error;
  }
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
