import type { ModuleWorkerProgress } from "../../utils/workerLifecycle.ts";
import type { PdfTableExtractionPayload } from "./pdfTableExtractor.ts";

type Request = { id: number; type: "extract-tables"; pdf: Blob };
type Reply = { id: number; type: "progress"; value: number }
  | ({ id: number; type: "result" } & PdfTableExtractionPayload)
  | { id: number; type: "error"; code: string };

export function extractPdfTableMatrices(
  file: File,
  signal: AbortSignal,
  onProgress: (progress: ModuleWorkerProgress) => void,
): Promise<PdfTableExtractionPayload> {
  if (signal.aborted) return Promise.reject(new DOMException("Cancelled", "AbortError"));
  let worker: Worker;
  try {
    worker = new Worker(new URL("../../features/pdf-editor/bentoPdf.worker.ts", import.meta.url), { type: "module" });
  } catch {
    return Promise.reject(new Error("RUNTIME_UNAVAILABLE"));
  }
  const id = 1;
  return new Promise<PdfTableExtractionPayload>((resolve, reject) => {
    let inactivityTimer: ReturnType<typeof setTimeout> | undefined;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const timeoutError = () => Object.assign(new Error("WORKER_TIMEOUT"), { code: "WORKER_TIMEOUT" });
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      if (inactivityTimer) clearTimeout(inactivityTimer);
      if (deadlineTimer) clearTimeout(deadlineTimer);
      signal.removeEventListener("abort", abort);
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      worker.terminate();
      action();
    };
    const armInactivityTimer = () => {
      if (inactivityTimer) clearTimeout(inactivityTimer);
      inactivityTimer = setTimeout(() => finish(() => reject(timeoutError())), 120_000);
    };
    const abort = () => finish(() => reject(new DOMException("Cancelled", "AbortError")));
    const message = (event: MessageEvent<Reply>) => {
      const reply = event.data;
      if (!reply || reply.id !== id) return;
      if (reply.type === "progress") {
        armInactivityTimer();
        onProgress({ progress: reply.value, phase: reply.value < 28 ? "runtime" : "scanning" });
        return;
      }
      if (reply.type === "error") {
        finish(() => reject(new Error(reply.code)));
        return;
      }
      if (!Array.isArray(reply.tables) || !Number.isFinite(reply.pageCount)) {
        finish(() => reject(new Error("PARSE_FAILED")));
        return;
      }
      finish(() => resolve(reply));
    };
    signal.addEventListener("abort", abort, { once: true });
    worker.onmessage = message;
    worker.onerror = (event) => {
      event.preventDefault();
      finish(() => reject(new Error("RUNTIME_UNAVAILABLE")));
    };
    worker.onmessageerror = () => finish(() => reject(new Error("PARSE_FAILED")));
    armInactivityTimer();
    deadlineTimer = setTimeout(() => finish(() => reject(timeoutError())), 180_000);
    worker.postMessage({ id, type: "extract-tables", pdf: file } satisfies Request);
  });
}
