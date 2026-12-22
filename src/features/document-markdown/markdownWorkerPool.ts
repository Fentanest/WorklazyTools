import type { ModuleWorkerProgress } from "../../utils/workerLifecycle";

export const MARKDOWN_WORKER_TIMEOUT_MS = 180_000;

export interface MarkdownWorkerMessage {
  id: number;
  buffer?: ArrayBuffer;
  extension?: string;
  type?: "progress" | "result" | "error";
  progress?: number;
  phase?: string;
  result?: string;
  code?: string;
}

interface PendingRequest {
  id: number;
  resolve: (result: string) => void;
  reject: (error: Error) => void;
  onProgress: (progress: ModuleWorkerProgress) => void;
  signal?: AbortSignal;
  timer: ReturnType<typeof setTimeout>;
  onAbort: () => void;
}

export interface MarkdownRunOptions {
  signal?: AbortSignal;
  onProgress?: (progress: ModuleWorkerProgress) => void;
  createWorker?: () => Worker;
}

function workerError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

/** Reuses one initialized Pyodide worker until cancellation, timeout or an error. */
export class MarkdownWorkerPool {
  private worker?: Worker;
  private pending?: PendingRequest;
  private nextId = 1;

  private readonly createWorker: () => Worker;

  constructor(createWorker: () => Worker) {
    this.createWorker = createWorker;
  }

  dispose(): void {
    const worker = this.worker;
    const pending = this.pending;
    this.worker = undefined;
    this.pending = undefined;
    if (pending) {
      clearTimeout(pending.timer);
      pending.signal?.removeEventListener("abort", pending.onAbort);
      pending.reject(new DOMException("Cancelled", "AbortError"));
    }
    if (worker) {
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      worker.terminate();
    }
  }

  run(buffer: ArrayBuffer, extension: string, options: MarkdownRunOptions = {}): Promise<string> {
    const { signal, onProgress = () => {} } = options;
    if (signal?.aborted) return Promise.reject(new DOMException("Cancelled", "AbortError"));
    if (this.pending) {
      // A running conversion always owns the worker; callers cancel before starting another.
      return Promise.reject(workerError("CONVERSION_BUSY", "Conversion already running"));
    }
    const create = options.createWorker ?? this.createWorker;
    try {
      this.worker ??= create();
    } catch {
      return Promise.reject(workerError("RUNTIME_UNAVAILABLE", "RUNTIME_UNAVAILABLE"));
    }
    const worker = this.worker;
    const id = this.nextId++;
    return new Promise<string>((resolve, reject) => {
      const clearHandlers = () => {
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
      };
      const failAndTerminate = (error: Error) => {
        const pending = this.pending;
        if (!pending || pending.id !== id) return;
        clearTimeout(pending.timer);
        pending.signal?.removeEventListener("abort", pending.onAbort);
        this.pending = undefined;
        if (this.worker === worker) {
          this.worker = undefined;
          clearHandlers();
          worker.terminate();
        }
        pending.reject(error);
      };
      const onAbort = () => failAndTerminate(new DOMException("Cancelled", "AbortError"));
      const timer = setTimeout(() => {
        failAndTerminate(workerError("WORKER_TIMEOUT", "CONVERSION_TIMEOUT"));
      }, MARKDOWN_WORKER_TIMEOUT_MS);
      this.pending = { id, resolve, reject, onProgress, signal, timer, onAbort };
      signal?.addEventListener("abort", onAbort, { once: true });

      worker.onmessage = (event: MessageEvent<MarkdownWorkerMessage>) => {
        const data = event.data;
        if (!data || data.id !== id) return;
        const pending = this.pending;
        if (!pending || pending.id !== id) return;
        clearTimeout(pending.timer);
        if (data.type === "progress") {
          pending.onProgress({ progress: typeof data.progress === "number" ? data.progress : 0, phase: data.phase });
          pending.timer = setTimeout(() => {
            failAndTerminate(workerError("WORKER_TIMEOUT", "CONVERSION_TIMEOUT"));
          }, MARKDOWN_WORKER_TIMEOUT_MS);
          return;
        }
        pending.signal?.removeEventListener("abort", pending.onAbort);
        this.pending = undefined;
        clearHandlers();
        if (data.type === "result" && typeof data.result === "string") {
          // Success keeps the initialized worker available for the next conversion.
          pending.resolve(data.result);
          return;
        }
        if (this.worker === worker) {
          this.worker = undefined;
          worker.terminate();
        }
        pending.reject(workerError(typeof data.code === "string" ? data.code : "CONVERSION_FAILED",
          typeof data.code === "string" ? data.code : "CONVERSION_FAILED"));
      };
      worker.onerror = (event) => {
        event.preventDefault();
        failAndTerminate(workerError("RUNTIME_UNAVAILABLE", "RUNTIME_UNAVAILABLE"));
      };
      worker.onmessageerror = () => {
        failAndTerminate(workerError("CONVERSION_FAILED", "CONVERSION_FAILED"));
      };
      try {
        worker.postMessage({ id, buffer, extension }, [buffer]);
      } catch {
        failAndTerminate(workerError("RUNTIME_UNAVAILABLE", "RUNTIME_UNAVAILABLE"));
      }
    });
  }
}
