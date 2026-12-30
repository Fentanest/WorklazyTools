import type {
  ContentLossReport,
  HmlConvertFormat,
  HmlQuickConvertRequest,
  HmlQuickConvertWorkerResponse,
  HmlVerificationSummary,
} from "./hmlQuickConvert.ts";

export interface HmlQuickConvertProgress {
  progress: number;
  phase: string;
  loadedBytes?: number;
  totalBytes?: number;
}

export interface HmlVerificationFailureInfo {
  verificationFailed: true;
  recovered: boolean;
  pageCountBefore: number | null;
  pageCountAfter: number | null;
}

export interface HmlQuickConvertSuccess {
  bytes: Uint8Array;
  contentLoss: ContentLossReport;
  verification?: HmlVerificationSummary;
}

export class HmlQuickConvertError extends Error {
  readonly code: string;
  readonly verification?: HmlVerificationFailureInfo;

  constructor(code: string, message: string, verification?: HmlVerificationFailureInfo) {
    super(message);
    this.name = "HmlQuickConvertError";
    this.code = code;
    if (verification) this.verification = verification;
  }
}

export interface HmlQuickConvertClient {
  convert(
    buffer: ArrayBuffer,
    format: HmlConvertFormat,
    options?: { signal?: AbortSignal; onProgress?: (progress: HmlQuickConvertProgress) => void },
  ): Promise<HmlQuickConvertSuccess>;
  cancel(): void;
  dispose(): void;
}

export function createHmlQuickConvertClient(
  createWorker: () => Worker = () => new Worker(new URL("./hmlQuickConvert.worker.ts", import.meta.url), { type: "module" }),
): HmlQuickConvertClient {
  let worker: Worker | undefined;
  let disposed = false;
  let nextId = 1;
  let pending: {
    id: number;
    resolve: (value: HmlQuickConvertSuccess) => void;
    reject: (reason: unknown) => void;
    onProgress?: (progress: HmlQuickConvertProgress) => void;
    cleanup: () => void;
  } | undefined;

  const terminateWorker = () => {
    if (!worker) return;
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
    worker.terminate();
    worker = undefined;
  };

  const rejectPending = (error: unknown) => {
    const current = pending;
    pending = undefined;
    if (!current) return;
    current.cleanup();
    current.reject(error);
  };

  const handleMessage = (event: MessageEvent<HmlQuickConvertWorkerResponse>) => {
    const data = event.data;
    if (!data || typeof data !== "object" || !pending || data.id !== pending.id) return;
    if (data.type === "progress") {
      if (pending.onProgress) {
        pending.onProgress({
          progress: typeof data.progress === "number" && Number.isFinite(data.progress) ? data.progress : 0,
          phase: data.phase,
          ...(data.loadedBytes === undefined ? {} : { loadedBytes: data.loadedBytes }),
          ...(data.totalBytes === undefined ? {} : { totalBytes: data.totalBytes }),
        });
      }
      return;
    }
    const current = pending;
    pending = undefined;
    current.cleanup();
    if (data.type === "result") {
      current.resolve({
        bytes: new Uint8Array(data.bytes),
        contentLoss: data.contentLoss,
        ...(data.verification ? { verification: data.verification } : {}),
      });
      return;
    }
    const failure: HmlVerificationFailureInfo | undefined = data.verificationFailed
      ? {
          verificationFailed: true,
          recovered: data.recovered === true,
          pageCountBefore: data.pageCountBefore ?? null,
          pageCountAfter: data.pageCountAfter ?? null,
        }
      : undefined;
    current.reject(new HmlQuickConvertError(data.code, data.message || data.code, failure));
  };

  const ensureWorker = () => {
    if (disposed) throw new HmlQuickConvertError("RUNTIME_UNAVAILABLE", "HML conversion client disposed");
    if (!worker) {
      const created = createWorker();
      created.onmessage = handleMessage;
      created.onerror = () => {
        terminateWorker();
        rejectPending(new HmlQuickConvertError("RUNTIME_UNAVAILABLE", "HML conversion worker failed"));
      };
      created.onmessageerror = () => {
        terminateWorker();
        rejectPending(new HmlQuickConvertError("EXPORT_FAILED", "HML conversion worker message failed"));
      };
      worker = created;
    }
    return worker;
  };

  const convert: HmlQuickConvertClient["convert"] = async (buffer, format, options = {}) => {
    if (options.signal?.aborted) throw new DOMException("Cancelled", "AbortError");
    const target = ensureWorker();
    if (pending) throw new HmlQuickConvertError("BUSY", "HML conversion already running");
    const id = nextId++;
    return new Promise<HmlQuickConvertSuccess>((resolve, reject) => {
      const onAbort = () => {
        if (!pending || pending.id !== id) return;
        terminateWorker();
        rejectPending(new DOMException("Cancelled", "AbortError"));
      };
      options.signal?.addEventListener("abort", onAbort, { once: true });
      const cleanup = () => options.signal?.removeEventListener("abort", onAbort);
      pending = { id, resolve, reject, onProgress: options.onProgress, cleanup };
      try {
        const request: HmlQuickConvertRequest = { id, buffer, format };
        target.postMessage(request, [buffer]);
      } catch (error) {
        pending = undefined;
        cleanup();
        reject(new HmlQuickConvertError("EXPORT_FAILED", error instanceof Error ? error.message : String(error)));
      }
    });
  };

  const cancel = () => {
    terminateWorker();
    rejectPending(new DOMException("Cancelled", "AbortError"));
  };

  const dispose = () => {
    disposed = true;
    cancel();
  };

  return { convert, cancel, dispose };
}
