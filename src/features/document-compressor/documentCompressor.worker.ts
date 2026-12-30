/// <reference lib="webworker" />

import { analyzeDocumentSize } from "./analyze.ts";
import { compressPdfFirstStage } from "./pdfCompression.ts";
import { createBrowserRasterTranscoder } from "./rasterTranscoder.ts";
import { compressZipDocument } from "./zipCompression.ts";
import { DocumentCompressorError, isAbortError } from "./types.ts";
import type { CompressorWorkerRequest, CompressorWorkerResponse } from "./workerTypes.ts";

const scope = self as unknown as DedicatedWorkerGlobalScope;

function respond(message: CompressorWorkerResponse): void {
  scope.postMessage(message);
}

scope.onmessage = async (event: MessageEvent<CompressorWorkerRequest>) => {
  const request = event.data;
  if (!request || typeof request.id !== "number") return;
  const progress = (value: number, stage?: number) => {
    respond({ id: request.id, type: "progress", progress: value, ...(stage ? { stage } : {}) });
  };
  try {
    const bytes = request.bytes instanceof Uint8Array ? request.bytes : new Uint8Array(request.bytes);
    if (request.type === "analyze") {
      const result = await analyzeDocumentSize(bytes, request.fileName);
      respond({ id: request.id, type: "result", result });
      return;
    }
    const targetBytes = request.targetBytes;
    if (typeof targetBytes !== "number") throw new DocumentCompressorError("invalid-target", "A target size is required.");
    if (request.type === "compress-zip") {
      if (!request.format) throw new DocumentCompressorError("unsupported-format", "A ZIP document format is required.");
      const result = await compressZipDocument(bytes, {
        format: request.format,
        targetBytes,
        stripProperties: request.stripProperties,
        clearAuthors: request.clearAuthors,
        clearAppProperties: request.clearAppProperties,
        transcoder: createBrowserRasterTranscoder(),
        onProgress: (update) => progress(update.value, update.stage),
      });
      respond({ id: request.id, type: "result", result });
      return;
    }
    if (request.type === "compress-pdf") {
      const result = await compressPdfFirstStage({
        bytes,
        targetBytes,
        stripProperties: request.stripProperties,
        clearAuthors: request.clearAuthors,
        transcoder: createBrowserRasterTranscoder(),
        onProgress: (update) => progress(update.value, update.stage),
      });
      respond({ id: request.id, type: "result", result });
      return;
    }
    throw new DocumentCompressorError("unsupported-format", "Unknown compressor request.");
  } catch (error) {
    if (error instanceof DocumentCompressorError) {
      respond({
        id: request.id,
        type: "error",
        code: error.code,
        message: error.message,
        ...(error.legacyFormat ? { legacyFormat: error.legacyFormat } : {}),
        ...(error.details ? { details: error.details } : {}),
      });
      return;
    }
    if (isAbortError(error)) {
      respond({ id: request.id, type: "error", code: "canceled", message: "Cancelled." });
      return;
    }
    respond({
      id: request.id,
      type: "error",
      code: "processing-failed",
      message: error instanceof Error ? error.message : "Processing failed.",
    });
  }
};
