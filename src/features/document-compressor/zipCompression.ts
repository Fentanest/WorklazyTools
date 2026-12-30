import { readArchiveEntries, writeArchiveEntries, type ArchiveEntry } from "./archive.ts";
import { exifMetadataByteLength, inspectImageFile } from "./imageFormat.ts";
import {
  COMPRESSION_LADDER,
  DocumentCompressorError,
  LOW_IMAGE_SHARE_RATIO,
  REDUCTION_THRESHOLD,
  SMALL_IMAGE_BYTES,
  SMALL_IMAGE_EDGE,
  UNMET_REASON_MESSAGES,
  emptyHiddenInfo,
  normalizeTargetBytes,
  rasterMimeType,
  type CompressionResult,
  type HiddenInfoCounts,
  type RasterFormat,
  type SizeAnalysis,
  type SkippedCategory,
  type SkippedItem,
  type UnmetReason,
  type UnmetReasonCode,
  type ZipCompressionOptions,
  type ZipDocumentFormat,
} from "./types.ts";
import { clearPptxXlsxProperties, countHiddenInfo, detectOoxmlPropertyKeys } from "./zipProperties.ts";
import { verifyCompressedZip } from "./zipVerify.ts";

const AUDIO_VIDEO_EXTENSIONS = new Set([
  "mp4", "m4v", "m4a", "mov", "avi", "wmv", "webm", "mkv", "mpg", "mpeg",
  "mp3", "wav", "wma", "ogg", "aac", "flac",
]);

function mediaPrefix(format: ZipDocumentFormat): string {
  if (format === "docx") return "word/media/";
  if (format === "pptx") return "ppt/media/";
  if (format === "xlsx") return "xl/media/";
  return "bindata/";
}

function isTargetMediaPath(filename: string, format: ZipDocumentFormat): boolean {
  return filename.toLowerCase().startsWith(mediaPrefix(format));
}

function extensionOf(filename: string): string {
  const base = filename.split("/").pop() ?? filename;
  const dot = base.lastIndexOf(".");
  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : "";
}

function classifyPath(filename: string): SkippedCategory | "media" | "other" {
  const lower = filename.toLowerCase();
  if (/(?:^|\/)charts\/[^/]+\.xml$/u.test(lower)) return "chart";
  if (/(?:^|\/)embeddings\//u.test(lower)) return "embedded-object";
  if (AUDIO_VIDEO_EXTENSIONS.has(extensionOf(filename))) return "audio-video";
  return "other";
}

interface ClassifiedMediaEntry {
  entry: ArchiveEntry;
  eligible: boolean;
  format?: RasterFormat;
  width?: number;
  height?: number;
  hasAlpha?: boolean;
  isCmyk?: boolean;
  smallProtected?: boolean;
}

interface Classification {
  mediaEntries: ClassifiedMediaEntry[];
  skippedItems: SkippedItem[];
  rasterImageBytes: number;
  otherMediaBytes: number;
  rasterImageCount: number;
  otherMediaCount: number;
  preservedSmallImages: number;
  opaquePngBytes: number;
  eligible: ClassifiedMediaEntry[];
}

function classifyEntries(entries: readonly ArchiveEntry[], format: ZipDocumentFormat): Classification {
  const mediaEntries: ClassifiedMediaEntry[] = [];
  const skippedItems: SkippedItem[] = [];
  let rasterImageBytes = 0;
  let otherMediaBytes = 0;
  let rasterImageCount = 0;
  let otherMediaCount = 0;
  let preservedSmallImages = 0;
  let opaquePngBytes = 0;
  const eligible: ClassifiedMediaEntry[] = [];

  const addSkipped = (entry: ArchiveEntry, category: SkippedCategory, otherMedia: boolean) => {
    skippedItems.push({ path: entry.filename, category, reason: category, bytes: entry.bytes.length });
    if (otherMedia) {
      otherMediaBytes += entry.bytes.length;
      otherMediaCount += 1;
    }
  };

  for (const entry of entries) {
    const pathKind = classifyPath(entry.filename);
    if (pathKind === "chart" || pathKind === "embedded-object" || pathKind === "audio-video") {
      addSkipped(entry, pathKind, true);
      continue;
    }
    if (!isTargetMediaPath(entry.filename, format)) continue;
    const inspection = inspectImageFile(entry.bytes, entry.filename);
    if (inspection.kind === "raster") {
      rasterImageBytes += entry.bytes.length;
      rasterImageCount += 1;
      if (inspection.format === "png" && !inspection.hasAlpha) opaquePngBytes += entry.bytes.length;
      if (inspection.isCmyk) {
        addSkipped(entry, "cmyk-jpeg", false);
        mediaEntries.push({ entry, eligible: false, format: inspection.format, width: inspection.width, height: inspection.height, hasAlpha: inspection.hasAlpha, isCmyk: true });
        continue;
      }
      const shortEdge = Math.min(inspection.width, inspection.height);
      const smallProtected = entry.bytes.length < SMALL_IMAGE_BYTES || shortEdge <= SMALL_IMAGE_EDGE;
      if (smallProtected) {
        preservedSmallImages += 1;
        mediaEntries.push({ entry, eligible: false, format: inspection.format, width: inspection.width, height: inspection.height, hasAlpha: inspection.hasAlpha, smallProtected: true });
        continue;
      }
      const classified: ClassifiedMediaEntry = {
        entry,
        eligible: true,
        format: inspection.format,
        width: inspection.width,
        height: inspection.height,
        hasAlpha: inspection.hasAlpha,
      };
      mediaEntries.push(classified);
      eligible.push(classified);
      continue;
    }
    if (inspection.kind === "animated-gif") {
      addSkipped(entry, "animated-gif", true);
      continue;
    }
    if (inspection.kind === "vector") {
      addSkipped(entry, "vector", true);
      continue;
    }
    if (inspection.kind === "static-gif") {
      addSkipped(entry, "non-raster-media", true);
      continue;
    }
    addSkipped(entry, "non-raster-media", true);
  }
  return {
    mediaEntries,
    skippedItems,
    rasterImageBytes,
    otherMediaBytes,
    rasterImageCount,
    otherMediaCount,
    preservedSmallImages,
    opaquePngBytes,
    eligible,
  };
}

function shareRatio(imageBytes: number, totalBytes: number): number {
  return totalBytes > 0 ? imageBytes / totalBytes : 0;
}

export async function analyzeZipDocument(bytes: Uint8Array, format: ZipDocumentFormat): Promise<SizeAnalysis> {
  const entries = await readArchiveEntries(bytes);
  const classification = classifyEntries(entries, format);
  const imageBytes = classification.rasterImageBytes + classification.otherMediaBytes;
  const ratio = shareRatio(imageBytes, bytes.length);
  const hiddenInfo: HiddenInfoCounts = format === "pptx" || format === "xlsx" ? countHiddenInfo(entries, format) : emptyHiddenInfo();
  return {
    format,
    totalBytes: bytes.length,
    rasterImageBytes: classification.rasterImageBytes,
    otherMediaBytes: classification.otherMediaBytes,
    imageBytes,
    imagePercent: ratio * 100,
    imageShareRatio: ratio,
    lowImageShare: imageBytes === 0 || ratio < LOW_IMAGE_SHARE_RATIO,
    rasterImageCount: classification.rasterImageCount,
    otherMediaCount: classification.otherMediaCount,
    hiddenInfo,
    preservedSmallImages: classification.preservedSmallImages,
    ...(format === "pptx" || format === "xlsx"
      ? { detectedPropertyNames: detectOoxmlPropertyKeys(entries, format) }
      : {}),
  };
}

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException("Compression cancelled", "AbortError");
}

function unmetReasonFor(input: {
  totalBytes: number;
  imageBytes: number;
  otherMediaBytes: number;
  opaquePngBytes: number;
}): UnmetReason {
  const ratio = shareRatio(input.imageBytes, input.totalBytes);
  let code: UnmetReasonCode;
  if (input.imageBytes === 0 || ratio < LOW_IMAGE_SHARE_RATIO) code = "low-image-share";
  else if (input.otherMediaBytes >= input.totalBytes * 0.2) code = "vector-or-embedded-heavy";
  else if (input.opaquePngBytes >= input.totalBytes * 0.25) code = "opaque-png-heavy";
  else code = "target-too-small";
  return { code, message: UNMET_REASON_MESSAGES[code] };
}

export async function compressZipDocument(bytes: Uint8Array, options: ZipCompressionOptions): Promise<CompressionResult> {
  const targetBytes = normalizeTargetBytes(options.targetBytes);
  const format = options.format;
  const originalEntries = await readArchiveEntries(bytes);
  const hiddenInfo = format === "pptx" || format === "xlsx" ? countHiddenInfo(originalEntries, format) : emptyHiddenInfo();
  const requiresPreSendCheckHandoff = format === "docx" || format === "hwpx";
  const clearRequested = Boolean(options.stripProperties) && (format === "pptx" || format === "xlsx");
  const clearResult = clearRequested
    ? clearPptxXlsxProperties(
      originalEntries,
      format,
      options.clearAuthors !== false,
      options.clearAppProperties === true,
    )
    : { entries: [...originalEntries], modifiedPaths: [], removedPaths: [], applied: false };
  const baseEntries = clearResult.entries;
  const classification = classifyEntries(baseEntries, format);
  const skippedItems = [...classification.skippedItems];
  const propertyChangedPaths = [...clearResult.modifiedPaths, ...clearResult.removedPaths];
  const eligible = classification.eligible;

  checkAborted(options.signal);

  let outputBytes: Uint8Array;
  let stagesAttempted = 0;
  let stageReached: number | null = null;
  let modifiedMediaPaths: string[] = [];

  if (!eligible.length) {
    outputBytes = await writeArchiveEntries(baseEntries);
  } else {
    const baseBytes = await writeArchiveEntries(baseEntries);
    if (baseBytes.length <= targetBytes) {
      outputBytes = baseBytes;
    } else {
      outputBytes = baseBytes;
      const failedTranscode = new Set<string>();
      for (let stageIndex = 0; stageIndex < COMPRESSION_LADDER.length; stageIndex += 1) {
        checkAborted(options.signal);
        const stage = COMPRESSION_LADDER[stageIndex]!;
        const stageNumber = stageIndex + 1;
        options.onProgress?.({ value: Math.round((stageIndex / COMPRESSION_LADDER.length) * 85), stage: stageNumber });
        const replacements = new Map<string, Uint8Array>();
        for (const item of eligible) {
          checkAborted(options.signal);
          if (failedTranscode.has(item.entry.filename)) continue;
          const sourceFormat = item.format!;
          let transcoded;
          try {
            transcoded = await options.transcoder.transcode({
              bytes: item.entry.bytes,
              inputFormat: sourceFormat,
              outputFormat: sourceFormat,
              maxLongEdge: stage.maxLongEdge,
              quality: stage.quality,
            });
          } catch (error) {
            if (error instanceof DOMException && error.name === "AbortError") throw error;
            failedTranscode.add(item.entry.filename);
            skippedItems.push({
              path: item.entry.filename,
              category: "unreadable-image",
              reason: "unreadable-image",
              bytes: item.entry.bytes.length,
            });
            continue;
          }
          if (transcoded.format !== sourceFormat || transcoded.mimeType !== rasterMimeType(sourceFormat)) {
            throw new DocumentCompressorError("verification-failed", "The transcoder did not preserve the image format.", {
              details: `${item.entry.filename}: ${transcoded.format}/${transcoded.mimeType}`,
            });
          }
          if (exifMetadataByteLength(transcoded.bytes) > 0) {
            throw new DocumentCompressorError("verification-failed", "Re-encoded image output still contains EXIF metadata.", {
              details: item.entry.filename,
            });
          }
          if (transcoded.bytes.length < item.entry.bytes.length * REDUCTION_THRESHOLD) {
            replacements.set(item.entry.filename, transcoded.bytes);
          }
        }
        const stageEntries: ArchiveEntry[] = baseEntries.map((entry) => {
          const replaced = replacements.get(entry.filename);
          return replaced ? { filename: entry.filename, bytes: replaced } : entry;
        });
        outputBytes = await writeArchiveEntries(stageEntries);
        stagesAttempted = stageNumber;
        stageReached = stageNumber;
        modifiedMediaPaths = [...replacements.keys()];
        if (outputBytes.length <= targetBytes) break;
      }
    }
  }

  checkAborted(options.signal);
  await verifyCompressedZip({ format, outputBytes, modifiedMediaPaths });
  options.onProgress?.({ value: 100, stage: stageReached ?? 0 });

  const goalMet = outputBytes.length <= targetBytes;
  const imageBytes = classification.rasterImageBytes + classification.otherMediaBytes;
  const unmetReason = goalMet ? undefined : unmetReasonFor({
    totalBytes: bytes.length,
    imageBytes,
    otherMediaBytes: classification.otherMediaBytes,
    opaquePngBytes: classification.opaquePngBytes,
  });
  const modifiedPaths = [...new Set([...propertyChangedPaths, ...modifiedMediaPaths])];
  return {
    format,
    bytes: outputBytes,
    originalBytes: bytes.length,
    outputBytes: outputBytes.length,
    reductionPercent: bytes.length > 0 ? Math.max(0, (1 - outputBytes.length / bytes.length) * 100) : 0,
    targetBytes,
    goalMet,
    unmetReason,
    stagesAttempted,
    stageReached,
    modifiedPaths,
    skippedItems,
    preservedSmallImages: classification.preservedSmallImages,
    requiresPreSendCheckHandoff,
    propertyClearingApplied: clearResult.applied,
    hiddenInfo,
  };
}
