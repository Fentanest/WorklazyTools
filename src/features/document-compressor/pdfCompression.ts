import {
  EncryptedPDFError,
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFString,
  decodePDFRawStream,
  type PDFObject,
} from "pdf-lib";

import { encodePngFromSamples } from "./imageEncoding.ts";
import { exifMetadataByteLength, inspectImageMagic } from "./imageFormat.ts";
import {
  COMPRESSION_LADDER,
  DETECTED_PROPERTY_ORDER,
  DocumentCompressorError,
  LOW_IMAGE_SHARE_RATIO,
  PDF_IMAGE_STAGES,
  REDUCTION_THRESHOLD,
  UNMET_REASON_MESSAGES,
  emptyHiddenInfo,
  normalizeTargetBytes,
  rasterMimeType,
  type PdfCompressionResult,
  type PdfFirstStageOptions,
  type PdfSecondStageOptions,
  type PdfSecondStageResult,
  type PdfTextExtract,
  type DetectedPropertyKey,
  type PdfTextVerifier,
  type RasterFormat,
  type SizeAnalysis,
  type SkippedCategory,
  type SkippedItem,
} from "./types.ts";

interface PdfImageCandidate {
  ref: PDFRef;
  originalStream: PDFRawStream;
  originalBytes: Uint8Array;
  width: number;
  height: number;
  inputFormat: RasterFormat;
  inputBytes: Uint8Array;
}

interface PdfImageInspection {
  eligible: PdfImageCandidate[];
  skippedItems: SkippedItem[];
  rasterImageBytes: number;
  rasterImageCount: number;
  opaquePngBytes: number;
  otherMediaBytes: number;
  smallImageCount: number;
}

function resolveObject(context: PDFDocument["context"], value: PDFObject | undefined): PDFObject | undefined {
  if (value === undefined) return undefined;
  return context.lookup(value);
}

function dictName(context: PDFDocument["context"], dict: PDFDict, key: string): string | undefined {
  const resolved = resolveObject(context, dict.get(PDFName.of(key)));
  return resolved instanceof PDFName ? resolved.decodeText() : undefined;
}

function dictNumber(context: PDFDocument["context"], dict: PDFDict, key: string): number | undefined {
  const resolved = resolveObject(context, dict.get(PDFName.of(key)));
  return resolved instanceof PDFNumber ? resolved.asNumber() : undefined;
}

function colorSpaceStatus(context: PDFDocument["context"], dict: PDFDict): { allowed: boolean; name?: string; reason?: SkippedCategory } {
  const resolved = resolveObject(context, dict.get(PDFName.of("ColorSpace")));
  if (resolved instanceof PDFName) {
    const name = resolved.decodeText();
    if (name === "DeviceRGB" || name === "DeviceGray") return { allowed: true, name };
    return { allowed: false, name, reason: "pdf-ineligible-colorspace" };
  }
  if (resolved instanceof PDFArray && resolved.size() === 1) {
    const first = resolveObject(context, resolved.get(0));
    if (first instanceof PDFName) {
      const name = first.decodeText();
      if (name === "DeviceRGB" || name === "DeviceGray") return { allowed: true, name };
      return { allowed: false, name, reason: "pdf-ineligible-colorspace" };
    }
  }
  return { allowed: false, reason: "pdf-ineligible-colorspace" };
}

function hasMaskEntries(context: PDFDocument["context"], dict: PDFDict): boolean {
  const sMask = resolveObject(context, dict.get(PDFName.of("SMask")));
  if (sMask !== undefined) return true;
  const mask = resolveObject(context, dict.get(PDFName.of("Mask")));
  if (mask !== undefined) return true;
  const imageMask = resolveObject(context, dict.get(PDFName.of("ImageMask")));
  return imageMask instanceof PDFBool && imageMask.asBoolean();
}

function collectReferencedMaskRefs(document: PDFDocument): Set<string> {
  const referenced = new Set<string>();
  const addMaskRefs = (value: PDFObject) => {
    if (value instanceof PDFRef) {
      referenced.add(value.toString());
      return;
    }
    if (value instanceof PDFArray) {
      for (let index = 0; index < value.size(); index += 1) {
        const item = value.get(index);
        if (item instanceof PDFRef) referenced.add(item.toString());
      }
    }
  };
  const visit = (value: PDFObject | PDFDict | undefined) => {
    if (!value) return;
    if (value instanceof PDFDict) {
      for (const [key, entry] of value.entries()) {
        if (entry instanceof PDFDict || entry instanceof PDFArray) visit(entry);
        const name = key.decodeText();
        if (name === "SMask" || name === "Mask") addMaskRefs(entry);
      }
      return;
    }
    if (value instanceof PDFArray) {
      for (let index = 0; index < value.size(); index += 1) {
        const item = value.get(index);
        if (item instanceof PDFDict || item instanceof PDFArray) visit(item);
      }
    }
  };
  for (const [, object] of document.context.enumerateIndirectObjects()) {
    if (object instanceof PDFRawStream) visit(object.dict);
    else if (object instanceof PDFDict) visit(object);
  }
  return referenced;
}

function inspectPdfImages(document: PDFDocument): PdfImageInspection {
  const context = document.context;
  const referencedMaskRefs = collectReferencedMaskRefs(document);
  const eligible: PdfImageCandidate[] = [];
  const skippedItems: SkippedItem[] = [];
  let rasterImageBytes = 0;
  let rasterImageCount = 0;
  let opaquePngBytes = 0;
  let otherMediaBytes = 0;
  let smallImageCount = 0;

  for (const [ref, object] of context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    const dict = object.dict;
    if (dictName(context, dict, "Subtype") !== "Image") continue;
    const streamBytes = object.contents.length;
    rasterImageBytes += streamBytes;
    rasterImageCount += 1;
    const path = `XObject ${ref.toString()}`;
    const skipped = (category: SkippedCategory) => {
      skippedItems.push({ path, category, reason: category, bytes: streamBytes });
    };
    if (referencedMaskRefs.has(ref.toString()) || hasMaskEntries(context, dict)) {
      skipped("pdf-masked-image");
      continue;
    }
    const width = dictNumber(context, dict, "Width");
    const height = dictNumber(context, dict, "Height");
    const bits = dictNumber(context, dict, "BitsPerComponent");
    const colorSpace = colorSpaceStatus(context, dict);
    const filterResolved = resolveObject(context, dict.get(PDFName.of("Filter")));
    const filter = filterResolved instanceof PDFName ? filterResolved.decodeText() : undefined;
    if (!width || !height) {
      skipped("pdf-ineligible-image");
      continue;
    }
    if (bits !== 8) {
      skipped("pdf-ineligible-bits");
      continue;
    }
    if (!colorSpace.allowed) {
      skipped("pdf-ineligible-colorspace");
      continue;
    }
    if (filter !== "DCTDecode" && filter !== "FlateDecode") {
      skipped("pdf-ineligible-filter");
      continue;
    }
    if (filter === "FlateDecode" && resolveObject(context, dict.get(PDFName.of("DecodeParms"))) !== undefined) {
      skipped("pdf-ineligible-filter");
      continue;
    }
    if (Math.min(width, height) <= 256 || streamBytes < 32 * 1024) {
      skipped("pdf-small-image");
      smallImageCount += 1;
      continue;
    }
    let inputFormat: RasterFormat;
    let inputBytes: Uint8Array;
    if (filter === "DCTDecode") {
      inputFormat = "jpeg";
      inputBytes = object.contents.slice();
      const jpeg = inspectImageMagic(inputBytes);
      if (jpeg.kind === "raster" && jpeg.isCmyk) {
        skipped("pdf-ineligible-colorspace");
        continue;
      }
    } else {
      let decoded: Uint8Array;
      try {
        decoded = decodePDFRawStream(object).decode();
      } catch {
        skipped("pdf-ineligible-image");
        continue;
      }
      const components = colorSpace.name === "DeviceGray" ? 1 : 3;
      const expected = width * height * components;
      if (decoded.length !== expected) {
        skipped("pdf-ineligible-image");
        continue;
      }
      try {
        inputBytes = encodePngFromSamples(width, height, components as 1 | 3, decoded.subarray(0, expected));
      } catch {
        skipped("pdf-ineligible-image");
        continue;
      }
      inputFormat = "png";
      if (components === 3) opaquePngBytes += streamBytes;
    }
    eligible.push({ ref, originalStream: object, originalBytes: object.contents.slice(), width, height, inputFormat, inputBytes });
  }
  return { eligible, skippedItems, rasterImageBytes, rasterImageCount, opaquePngBytes, otherMediaBytes, smallImageCount };
}

function containsAscii(bytes: Uint8Array, needle: string): boolean {
  if (!needle.length) return true;
  const first = needle.charCodeAt(0);
  const limit = bytes.length - needle.length;
  outer: for (let index = 0; index <= limit; index += 1) {
    if (bytes[index] !== first) continue;
    for (let offset = 1; offset < needle.length; offset += 1) {
      if (bytes[index + offset] !== needle.charCodeAt(offset)) continue outer;
    }
    return true;
  }
  return false;
}

export function detectPdfDigitalSignature(document: PDFDocument, bytes: Uint8Array): boolean {
  for (const [, object] of document.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict)) continue;
    if (dictName(document.context, object, "Type") === "Sig") return true;
    if (object.get(PDFName.of("ByteRange")) !== undefined) return true;
  }
  return containsAscii(bytes, "/ByteRange");
}

async function loadPdf(bytes: Uint8Array): Promise<PDFDocument> {
  try {
    return await PDFDocument.load(bytes.slice(), { ignoreEncryption: false, updateMetadata: false });
  } catch (error) {
    if (error instanceof EncryptedPDFError) throw new DocumentCompressorError("encrypted", "Encrypted PDF documents are not supported.");
    throw new DocumentCompressorError("damaged", "The PDF could not be read.", {
      details: error instanceof Error ? error.message : String(error),
    });
  }
}

const PDF_INFO_PROPERTY_KEYS: ReadonlyArray<readonly [string, DetectedPropertyKey]> = [
  ["Author", "creator"],
  ["Title", "title"],
  ["Subject", "subject"],
  ["Keywords", "keywords"],
  ["Creator", "pdfCreator"],
  ["Producer", "pdfProducer"],
];

function detectPdfPropertyKeys(document: PDFDocument): DetectedPropertyKey[] {
  const found = new Set<DetectedPropertyKey>();
  const info = resolveObject(document.context, document.context.trailerInfo.Info);
  if (info instanceof PDFDict) {
    for (const [name, key] of PDF_INFO_PROPERTY_KEYS) {
      const value = resolveObject(document.context, info.get(PDFName.of(name)));
      if (value instanceof PDFString || value instanceof PDFHexString) {
        if (value.decodeText().trim().length > 0) found.add(key);
      }
    }
  }
  const hasXmpStream = (dict: PDFDict): boolean => {
    const metadata = resolveObject(document.context, dict.get(PDFName.of("Metadata")));
    return metadata instanceof PDFRawStream && metadata.contents.length > 0;
  };
  if (hasXmpStream(document.catalog) || document.getPages().some(page => hasXmpStream(page.node))) {
    found.add("xmpMetadata");
  }
  return DETECTED_PROPERTY_ORDER.filter(key => found.has(key));
}

export async function analyzePdfDocument(bytes: Uint8Array): Promise<SizeAnalysis> {
  const document = await loadPdf(bytes);
  const inspection = inspectPdfImages(document);
  const imageBytes = inspection.rasterImageBytes + inspection.otherMediaBytes;
  const ratio = bytes.length > 0 ? imageBytes / bytes.length : 0;
  return {
    format: "pdf",
    totalBytes: bytes.length,
    rasterImageBytes: inspection.rasterImageBytes,
    otherMediaBytes: inspection.otherMediaBytes,
    imageBytes,
    imagePercent: ratio * 100,
    imageShareRatio: ratio,
    lowImageShare: imageBytes === 0 || ratio < LOW_IMAGE_SHARE_RATIO,
    rasterImageCount: inspection.rasterImageCount,
    otherMediaCount: 0,
    hiddenInfo: emptyHiddenInfo(),
    preservedSmallImages: inspection.smallImageCount,
    pdfPageCount: document.getPageCount(),
    hasDigitalSignature: detectPdfDigitalSignature(document, bytes),
    detectedPropertyNames: detectPdfPropertyKeys(document),
  };
}

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException("Compression cancelled", "AbortError");
}

export async function compressPdfFirstStage(options: PdfFirstStageOptions): Promise<PdfCompressionResult> {
  const targetBytes = normalizeTargetBytes(options.targetBytes);
  const document = await loadPdf(options.bytes);
  const hasDigitalSignature = detectPdfDigitalSignature(document, options.bytes);
  const inspection = inspectPdfImages(document);
  const skippedItems = [...inspection.skippedItems];
  const clearMetadata = Boolean(options.stripProperties) && options.clearAuthors !== false;
  if (clearMetadata) {
    document.setAuthor("");
    document.setCreator("");
    document.setProducer("");
    document.setTitle("");
    document.setSubject("");
    document.setKeywords([]);
    const catalogMetadata = document.catalog.get(PDFName.of("Metadata"));
    if (catalogMetadata instanceof PDFRef) document.context.delete(catalogMetadata);
    document.catalog.delete(PDFName.of("Metadata"));
    for (const page of document.getPages()) {
      const pageMetadata = page.node.get(PDFName.of("Metadata"));
      if (pageMetadata instanceof PDFRef) document.context.delete(pageMetadata);
      page.node.delete(PDFName.of("Metadata"));
    }
  }
  const failedTranscode = new Set<string>();
  let outputBytes: Uint8Array;
  let stagesAttempted = 0;
  let stageReached: number | null = null;
  let modifiedPaths: string[] = [];

  const restoreOriginals = () => {
    for (const candidate of inspection.eligible) {
      document.context.assign(candidate.ref, candidate.originalStream);
    }
  };

  if (options.bytes.length <= targetBytes) {
    outputBytes = clearMetadata ? await document.save({ useObjectStreams: true }) : options.bytes.slice();
  } else if (!inspection.eligible.length) {
    outputBytes = await document.save({ useObjectStreams: true });
  } else {
    outputBytes = await document.save({ useObjectStreams: true });
    for (let stageIndex = 0; stageIndex < COMPRESSION_LADDER.length; stageIndex += 1) {
      checkAborted(options.signal);
      const stage = COMPRESSION_LADDER[stageIndex]!;
      const stageNumber = stageIndex + 1;
      options.onProgress?.({ value: Math.round((stageIndex / COMPRESSION_LADDER.length) * 85), stage: stageNumber });
      restoreOriginals();
      const acceptedPaths: string[] = [];
      for (const candidate of inspection.eligible) {
        checkAborted(options.signal);
        const path = `XObject ${candidate.ref.toString()}`;
        if (failedTranscode.has(path)) continue;
        let transcoded;
        try {
          transcoded = await options.transcoder.transcode({
            bytes: candidate.inputBytes,
            inputFormat: candidate.inputFormat,
            outputFormat: "jpeg",
            maxLongEdge: stage.maxLongEdge,
            quality: stage.quality,
          });
        } catch (error) {
          if (error instanceof DOMException && error.name === "AbortError") throw error;
          failedTranscode.add(path);
          skippedItems.push({ path, category: "unreadable-image", reason: "unreadable-image", bytes: candidate.originalBytes.length });
          continue;
        }
        if (transcoded.format !== "jpeg" || transcoded.mimeType !== rasterMimeType("jpeg")) {
          throw new DocumentCompressorError("verification-failed", "The transcoder did not produce a JPEG image.", { details: path });
        }
        if (exifMetadataByteLength(transcoded.bytes) > 0) {
          throw new DocumentCompressorError("verification-failed", "Re-encoded image output still contains EXIF metadata.", { details: path });
        }
        if (transcoded.bytes.length >= candidate.originalBytes.length * REDUCTION_THRESHOLD) continue;
        const nextDict = candidate.originalStream.dict.clone();
        nextDict.set(PDFName.of("Width"), PDFNumber.of(transcoded.width));
        nextDict.set(PDFName.of("Height"), PDFNumber.of(transcoded.height));
        nextDict.set(PDFName.of("ColorSpace"), PDFName.of("DeviceRGB"));
        nextDict.set(PDFName.of("BitsPerComponent"), PDFNumber.of(8));
        nextDict.set(PDFName.of("Filter"), PDFName.of("DCTDecode"));
        nextDict.delete(PDFName.of("DecodeParms"));
        nextDict.set(PDFName.of("Length"), PDFNumber.of(transcoded.bytes.length));
        document.context.assign(candidate.ref, PDFRawStream.of(nextDict, transcoded.bytes.slice()));
        acceptedPaths.push(path);
      }
      outputBytes = await document.save({ useObjectStreams: true });
      stagesAttempted = stageNumber;
      stageReached = stageNumber;
      modifiedPaths = acceptedPaths;
      if (outputBytes.length <= targetBytes) break;
    }
  }

  checkAborted(options.signal);
  options.onProgress?.({ value: 90, stage: stageReached ?? 0 });

  const goalMet = outputBytes.length <= targetBytes;
  const imageBytes = inspection.rasterImageBytes + inspection.otherMediaBytes;
  const ratio = options.bytes.length > 0 ? imageBytes / options.bytes.length : 0;
  const unmetReason = goalMet
    ? undefined
    : {
        code: imageBytes === 0 || ratio < LOW_IMAGE_SHARE_RATIO ? "low-image-share" as const : "target-too-small" as const,
        message: imageBytes === 0 || ratio < LOW_IMAGE_SHARE_RATIO
          ? UNMET_REASON_MESSAGES["low-image-share"]
          : UNMET_REASON_MESSAGES["target-too-small"],
      };
  return {
    format: "pdf",
    bytes: outputBytes,
    originalBytes: options.bytes.length,
    outputBytes: outputBytes.length,
    reductionPercent: options.bytes.length > 0 ? Math.max(0, (1 - outputBytes.length / options.bytes.length) * 100) : 0,
    targetBytes,
    goalMet,
    unmetReason,
    stagesAttempted,
    stageReached,
    modifiedPaths,
    skippedItems,
    preservedSmallImages: inspection.smallImageCount,
    requiresPreSendCheckHandoff: false,
    propertyClearingApplied: clearMetadata,
    hiddenInfo: emptyHiddenInfo(),
    hasDigitalSignature,
    recommendedSecondStage: outputBytes.length > targetBytes,
  };
}

export async function verifyCompressedPdfTextIntegrity(
  originalBytes: Uint8Array,
  outputBytes: Uint8Array,
  verifier: PdfTextVerifier,
): Promise<PdfTextExtract> {
  let original: PdfTextExtract;
  let output: PdfTextExtract;
  try {
    original = await verifier.extract(originalBytes);
    output = await verifier.extract(outputBytes);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new DocumentCompressorError("verification-failed", "The PDF text integrity check could not be completed.", {
      details: error instanceof Error ? error.message : String(error),
    });
  }
  if (original.pageCount !== output.pageCount) {
    throw new DocumentCompressorError("verification-failed", "Compressed PDF page count changed.", {
      details: `${original.pageCount} -> ${output.pageCount}`,
    });
  }
  if (original.pageItemCounts.length !== output.pageItemCounts.length) {
    throw new DocumentCompressorError("verification-failed", "Compressed PDF page text counts are incomplete.");
  }
  for (let index = 0; index < original.pageItemCounts.length; index += 1) {
    if (original.pageItemCounts[index] !== output.pageItemCounts[index]) {
      throw new DocumentCompressorError("verification-failed", "Compressed PDF page text changed.", {
        details: `page ${index + 1}: ${original.pageItemCounts[index]} -> ${output.pageItemCounts[index]}`,
      });
    }
  }
  return output;
}

export async function compressPdfSecondStage(options: PdfSecondStageOptions): Promise<PdfSecondStageResult> {
  const targetBytes = normalizeTargetBytes(options.targetBytes);
  let outputBytes = options.bytes;
  let stagesAttempted = 0;
  let stageReached: number | null = null;
  let pagesRendered = 0;
  for (let stageIndex = 0; stageIndex < PDF_IMAGE_STAGES.length; stageIndex += 1) {
    checkAborted(options.signal);
    const stage = PDF_IMAGE_STAGES[stageIndex]!;
    const stageNumber = stageIndex + 1;
    options.onProgress?.({ value: Math.round((stageIndex / PDF_IMAGE_STAGES.length) * 90), stage: stageNumber });
    const pages = await options.renderer.renderPages(options.bytes, {
      dpi: stage.dpi,
      quality: stage.quality,
      signal: options.signal,
      onPage: (completed, total) => {
        options.onProgress?.({ value: Math.round(((stageIndex + completed / Math.max(1, total)) / PDF_IMAGE_STAGES.length) * 90), stage: stageNumber });
      },
    });
    if (!pages.length) throw new DocumentCompressorError("damaged", "The PDF has no pages to render.");
    pagesRendered = pages.length;
    const rendered = await PDFDocument.create();
    for (const page of pages) {
      checkAborted(options.signal);
      const embedded = await rendered.embedJpg(page.jpegBytes);
      const pdfPage = rendered.addPage([page.pageWidth, page.pageHeight]);
      pdfPage.drawImage(embedded, { x: 0, y: 0, width: page.pageWidth, height: page.pageHeight });
    }
    outputBytes = await rendered.save({ useObjectStreams: true });
    stagesAttempted = stageNumber;
    stageReached = stageNumber;
    if (outputBytes.length <= targetBytes) break;
  }
  checkAborted(options.signal);
  options.onProgress?.({ value: 100, stage: stageReached ?? 0 });
  return {
    bytes: outputBytes,
    outputBytes: outputBytes.length,
    goalMet: outputBytes.length <= targetBytes,
    stagesAttempted,
    stageReached,
    pages: pagesRendered,
  };
}
