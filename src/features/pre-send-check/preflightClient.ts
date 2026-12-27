import {
  PreflightError,
  type HwpWorkerRequest,
  type HwpWorkerResponse,
  type LocalizedText,
  type PatchOutcome,
  type PatchPlan,
  type PreflightDocument,
  type PreflightOptions,
  type PreflightResult,
  type PreflightWorkerProgress,
  type PreflightWorkerRequest,
  type PreflightWorkerResponse,
} from "./types.ts";
import { validateDocumentPairFamily } from "./parsers/formatSniffer.ts";

export interface PreflightWorkerLike {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(type: "error", listener: (event: unknown) => void): void;
  terminate(): void;
}

export interface PreflightClientDependencies {
  createWorker?: () => PreflightWorkerLike;
  createHwpWorker?: () => PreflightWorkerLike;
}

export interface PreflightProgressCallback {
  (progress: PreflightWorkerProgress): void;
}

export interface PreflightClientParseOptions {
  password?: string;
  signal?: AbortSignal;
  onProgress?: PreflightProgressCallback;
}

export interface PreflightClientPredecessor {
  fileName: string;
  bytes: ArrayBuffer | Uint8Array;
  password?: string;
}

export interface PreflightClient {
  parse(fileName: string, bytes: ArrayBuffer | Uint8Array, options?: PreflightClientParseOptions): Promise<PreflightDocument>;
  audit(
    document: PreflightDocument,
    options: PreflightOptions,
    predecessorDocument?: PreflightDocument,
    signal?: AbortSignal,
    onProgress?: PreflightProgressCallback,
  ): Promise<PreflightResult>;
  parseAndAudit(
    fileName: string,
    bytes: ArrayBuffer | Uint8Array,
    options: PreflightOptions,
    predecessor?: PreflightClientPredecessor,
    signal?: AbortSignal,
    onProgress?: PreflightProgressCallback,
  ): Promise<PreflightResult>;
  patch(
    fileName: string,
    bytes: ArrayBuffer | Uint8Array,
    document: PreflightDocument,
    plan: PatchPlan,
    options?: { password?: string; signal?: AbortSignal; onProgress?: PreflightProgressCallback },
  ): Promise<PatchOutcome>;
  dispose(): void;
}

type WorkerKind = "main" | "hwp";

interface PendingEntry {
  kind: WorkerKind;
  resolve: (value: PreflightWorkerResponse | HwpWorkerResponse) => void;
  reject: (reason: unknown) => void;
  cleanup: () => void;
  onProgress?: PreflightProgressCallback;
}

function localized(ko: string, en: string): LocalizedText {
  return { ko, en };
}

function cancelledError(): PreflightError {
  return new PreflightError("WORKER_CANCELLED", localized("작업이 취소되었습니다.", "The operation was cancelled."));
}

function toArrayBufferCopy(bytes: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (bytes instanceof ArrayBuffer) return bytes.slice(0);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function createPreflightClient(dependencies: PreflightClientDependencies = {}): PreflightClient {
  const createMainWorker = dependencies.createWorker
    ?? (() => new Worker(new URL("./workers/preflight.worker.ts", import.meta.url), { type: "module" }) as unknown as PreflightWorkerLike);
  const createHwp = dependencies.createHwpWorker
    ?? (() => new Worker(new URL("./workers/hwpPreflight.worker.ts", import.meta.url), { type: "module" }) as unknown as PreflightWorkerLike);
  let mainWorker: PreflightWorkerLike | undefined;
  let hwpWorker: PreflightWorkerLike | undefined;
  const pending = new Map<number, PendingEntry>();
  let requestId = 0;
  let disposed = false;

  const rejectAllForKind = (kind: WorkerKind, error: PreflightError) => {
    for (const [id, entry] of [...pending.entries()]) {
      if (entry.kind !== kind) continue;
      pending.delete(id);
      entry.cleanup();
      entry.reject(error);
    }
  };

  const terminateWorker = (kind: WorkerKind, error: PreflightError = cancelledError()) => {
    const worker = kind === "main" ? mainWorker : hwpWorker;
    if (kind === "main") mainWorker = undefined;
    else hwpWorker = undefined;
    if (worker) {
      try { worker.terminate(); } catch { /* termination after abort is best-effort */ }
    }
    rejectAllForKind(kind, error);
  };

  const ensureWorker = (kind: WorkerKind): PreflightWorkerLike => {
    const existing = kind === "main" ? mainWorker : hwpWorker;
    if (existing) return existing;
    let worker: PreflightWorkerLike;
    try {
      worker = kind === "main" ? createMainWorker() : createHwp();
    } catch (error) {
      throw new PreflightError(
        "PARSE_FAILED",
        localized("문서 처리 워커를 시작하지 못했습니다.", "The document processing worker could not be started."),
        error instanceof Error ? error.message : String(error),
      );
    }
    worker.addEventListener("message", (event) => {
      const data = event.data as { id?: number; type?: string } | undefined;
      if (!data || typeof data.id !== "number") return;
      const entry = pending.get(data.id);
      if (!entry || entry.kind !== kind) return;
      if (data.type === "progress") {
        const progress = (data as { progress: PreflightWorkerProgress }).progress;
        entry.onProgress?.(progress);
        return;
      }
      pending.delete(data.id);
      entry.cleanup();
      if (data.type === "error") {
        const response = data as Extract<PreflightWorkerResponse, { type: "error" }>;
        entry.reject(new PreflightError(response.code, response.localizedMessage, response.detail));
        return;
      }
      entry.resolve(data as PreflightWorkerResponse | HwpWorkerResponse);
    });
    worker.addEventListener("error", () => {
      terminateWorker(kind, new PreflightError(
        "PARSE_FAILED",
        localized("문서 처리 워커에서 오류가 발생했습니다.", "The document processing worker failed."),
      ));
    });
    if (kind === "main") mainWorker = worker;
    else hwpWorker = worker;
    return worker;
  };

  const request = <T extends PreflightWorkerResponse | HwpWorkerResponse>(
    kind: WorkerKind,
    buildMessage: (id: number) => PreflightWorkerRequest | HwpWorkerRequest,
    signal?: AbortSignal,
    onProgress?: PreflightProgressCallback,
  ): Promise<T> => {
    if (disposed) {
      return Promise.reject(new PreflightError("PARSE_FAILED", localized("이미 정리된 문서 점검 클라이언트입니다.", "This pre-send check client has already been disposed.")));
    }
    if (signal?.aborted) return Promise.reject(cancelledError());
    let worker: PreflightWorkerLike;
    try {
      worker = ensureWorker(kind);
    } catch (error) {
      return Promise.reject(error);
    }
    const id = ++requestId;
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        terminateWorker(kind, cancelledError());
      };
      const cleanup = () => {
        signal?.removeEventListener("abort", onAbort);
      };
      const entry: PendingEntry = {
        kind,
        resolve: (value) => resolve(value as T),
        reject,
        cleanup,
        onProgress,
      };
      pending.set(id, entry);
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
      try {
        worker.postMessage(buildMessage(id));
      } catch (error) {
        pending.delete(id);
        cleanup();
        reject(new PreflightError(
          "PARSE_FAILED",
          localized("문서 처리 워커에 요청을 보내지 못했습니다.", "The request could not be sent to the document worker."),
          error instanceof Error ? error.message : String(error),
        ));
      }
    });
  };

  const parse = async (
    fileName: string,
    bytes: ArrayBuffer | Uint8Array,
    options: PreflightClientParseOptions = {},
  ): Promise<PreflightDocument> => {
    const buffer = toArrayBufferCopy(bytes);
    const response = await request<PreflightWorkerResponse>(
      "main",
      (id) => ({ id, type: "parse", fileName, bytes: buffer.slice(0), ...(options.password ? { password: options.password } : {}) }),
      options.signal,
      options.onProgress,
    );
    if (response.type === "parsed") return response.document;
    if (response.type === "needs-hwp-worker") {
      const hwpResponse = await request<HwpWorkerResponse>(
        "hwp",
        (id) => ({ id, type: "parse-hwp", fileName, bytes: buffer.slice(0), ...(options.password ? { password: options.password } : {}) }),
        options.signal,
        options.onProgress,
      );
      if (hwpResponse.type === "parsed") return hwpResponse.document;
      throw new PreflightError("PARSE_FAILED", localized("HWP 문서를 읽지 못했습니다.", "The HWP document could not be parsed."));
    }
    throw new PreflightError("PARSE_FAILED", localized("문서를 읽지 못했습니다.", "The document could not be parsed."));
  };

  const audit = async (
    document: PreflightDocument,
    options: PreflightOptions,
    predecessorDocument?: PreflightDocument,
    signal?: AbortSignal,
    onProgress?: PreflightProgressCallback,
  ): Promise<PreflightResult> => {
    const response = await request<PreflightWorkerResponse>(
      "main",
      (id) => ({
        id,
        type: "audit",
        document,
        options,
        ...(predecessorDocument ? { predecessorDocument } : {}),
      }),
      signal,
      onProgress,
    );
    if (response.type === "audited") return response.result;
    throw new PreflightError("PARSE_FAILED", localized("점검 결과를 받지 못했습니다.", "The audit result was not returned."));
  };

  const parseAndAudit = async (
    fileName: string,
    bytes: ArrayBuffer | Uint8Array,
    options: PreflightOptions,
    predecessor?: PreflightClientPredecessor,
    signal?: AbortSignal,
    onProgress?: PreflightProgressCallback,
  ): Promise<PreflightResult> => {
    const document = await parse(fileName, bytes, { signal, onProgress });
    let predecessorDocument: PreflightDocument | undefined;
    if (predecessor) {
      predecessorDocument = await parse(predecessor.fileName, predecessor.bytes, {
        ...(predecessor.password ? { password: predecessor.password } : {}),
        signal,
        onProgress,
      });
      validateDocumentPairFamily(document.actualFormat, predecessorDocument.actualFormat);
    }
    return audit(document, options, predecessorDocument, signal, onProgress);
  };

  const patch = async (
    fileName: string,
    bytes: ArrayBuffer | Uint8Array,
    document: PreflightDocument,
    plan: PatchPlan,
    options: { password?: string; signal?: AbortSignal; onProgress?: PreflightProgressCallback } = {},
  ): Promise<PatchOutcome> => {
    const buffer = toArrayBufferCopy(bytes);
    const response = await request<PreflightWorkerResponse>(
      "main",
      (id) => ({
        id,
        type: "patch",
        fileName,
        bytes: buffer,
        document,
        plan,
        ...(options.password ? { password: options.password } : {}),
      }),
      options.signal,
      options.onProgress,
    );
    if (response.type === "patched") return response.outcome;
    if (response.type === "needs-hwp-worker") {
      throw new PreflightError("UNSUPPORTED_PATCH_FORMAT", localized("이 문서 형식은 자동 수정을 지원하지 않습니다.", "This document format does not support automatic patching."), response.format);
    }
    throw new PreflightError("UNSUPPORTED_PATCH_FORMAT", localized("패치 결과를 받지 못했습니다.", "The patch result was not returned."));
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    terminateWorker("main", cancelledError());
    terminateWorker("hwp", cancelledError());
  };

  return { parse, audit, parseAndAudit, patch, dispose };
}
