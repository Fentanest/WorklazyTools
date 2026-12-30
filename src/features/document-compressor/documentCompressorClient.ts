import {
  DocumentCompressorError,
  type CompressionResult,
  type DocumentCompressorErrorCode,
  type LegacyDocumentFormat,
  type PdfCompressionResult,
  type SizeAnalysis,
  type ZipDocumentFormat,
} from "./types.ts";
import type { CompressorWorkerRequest, CompressorWorkerResponse } from "./workerTypes.ts";

let requestCounter = 0;

export interface WorkerJob<T> {
  promise: Promise<T>;
  cancel(): void;
}

type WorkerRequestInput =
  | { type: "analyze"; bytes: Uint8Array; fileName: string }
  | { type: "compress-zip"; bytes: Uint8Array; fileName: string; format: ZipDocumentFormat; targetBytes: number; stripProperties?: boolean; clearAuthors?: boolean; clearAppProperties?: boolean }
  | { type: "compress-pdf"; bytes: Uint8Array; fileName: string; targetBytes: number; stripProperties?: boolean; clearAuthors?: boolean };

function runCompressorWorker<T>(
  request: WorkerRequestInput,
  onProgress?: (progress: number, stage?: number) => void,
): WorkerJob<T> {
  const id = ++requestCounter;
  let worker: Worker;
  try {
    worker = new Worker(new URL("./documentCompressor.worker.ts", import.meta.url), { type: "module" });
  } catch {
    return {
      promise: Promise.reject(new DocumentCompressorError("processing-failed", "The background worker could not start.")),
      cancel() {},
    };
  }
  let settled = false;
  let resolvePromise!: (value: T) => void;
  let rejectPromise!: (reason: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  const finish = () => {
    settled = true;
    worker.onmessage = null;
    worker.onerror = null;
    worker.onmessageerror = null;
    worker.terminate();
  };
  worker.onmessage = (event: MessageEvent<CompressorWorkerResponse>) => {
    if (settled) return;
    const message = event.data;
    if (!message || message.id !== id) return;
    if (message.type === "progress") {
      onProgress?.(message.progress, message.stage);
      return;
    }
    if (message.type === "result") {
      finish();
      resolvePromise(message.result as T);
      return;
    }
    finish();
    rejectPromise(new DocumentCompressorError(message.code as DocumentCompressorErrorCode, message.message, {
      ...(message.legacyFormat ? { legacyFormat: message.legacyFormat as LegacyDocumentFormat } : {}),
      ...(message.details ? { details: message.details } : {}),
    }));
  };
  worker.onerror = () => {
    if (settled) return;
    finish();
    rejectPromise(new DocumentCompressorError("processing-failed", "The compression worker stopped unexpectedly."));
  };
  worker.onmessageerror = () => {
    if (settled) return;
    finish();
    rejectPromise(new DocumentCompressorError("processing-failed", "The compression worker returned unreadable data."));
  };
  const payload: CompressorWorkerRequest = { id, ...request };
  try {
    worker.postMessage(payload);
  } catch {
    finish();
    rejectPromise(new DocumentCompressorError("processing-failed", "The file could not be sent to the compression worker."));
  }
  return {
    promise,
    cancel() {
      if (settled) return;
      finish();
      rejectPromise(new DOMException("Compression cancelled", "AbortError"));
    },
  };
}

export function analyzeInWorker(bytes: Uint8Array, fileName: string): WorkerJob<SizeAnalysis> {
  return runCompressorWorker<SizeAnalysis>({ type: "analyze", bytes, fileName });
}

export function compressZipInWorker(
  bytes: Uint8Array,
  fileName: string,
  format: ZipDocumentFormat,
  targetBytes: number,
  stripProperties: boolean,
  clearAuthors: boolean,
  clearAppProperties: boolean,
  onProgress: (progress: number, stage?: number) => void,
): WorkerJob<CompressionResult> {
  return runCompressorWorker<CompressionResult>({
    type: "compress-zip",
    bytes,
    fileName,
    format,
    targetBytes,
    stripProperties,
    clearAuthors,
    clearAppProperties,
  }, onProgress);
}

export function compressPdfInWorker(
  bytes: Uint8Array,
  fileName: string,
  targetBytes: number,
  stripProperties: boolean,
  clearAuthors: boolean,
  onProgress: (progress: number, stage?: number) => void,
): WorkerJob<PdfCompressionResult> {
  return runCompressorWorker<PdfCompressionResult>({
    type: "compress-pdf",
    bytes,
    fileName,
    targetBytes,
    stripProperties,
    clearAuthors,
  }, onProgress);
}
