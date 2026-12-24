import type {
  ExcelInputPayload,
  ExcelInspectionResult,
  ExcelMergeOptions,
  ExcelMergeResult,
} from "./types";
import type {
  WordCompareResult,
  WordExcelReportOptions,
} from "../word-compare/types";
import type { ExcelThemePalette } from "./excelThemeColors";
import excelWorkerUrl from "./excel.worker.ts?worker&url";

type WorkerProgress = (progress: number, message: string) => void;
type AppLanguage = "ko" | "en";

interface WorkerErrorPayload {
  message: string;
  code?: string;
  fileName?: string;
}

function createExcelWorker() {
  const scriptUrl = new URL(excelWorkerUrl, import.meta.url);
  // A worker's entry request matches SW scope by its own URL. /assets/ is
  // outside the document-scoped isolation SW on headerless static hosts.
  // A Blob entry inherits document isolation; static import finishes loading
  // the bundled module before queued file-processing messages are dispatched.
  const objectUrl = globalThis.crossOriginIsolated
    ? URL.createObjectURL(new Blob([`import ${JSON.stringify(scriptUrl.href)};`], { type: "text/javascript" }))
    : undefined;
  try {
    const worker = new Worker(objectUrl ?? scriptUrl, { type: "module" });
    return { worker, dispose: () => { worker.terminate(); if (objectUrl) URL.revokeObjectURL(objectUrl); } };
  } catch (error) {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    throw error;
  }
}

function runWorker<T>(
  message: object,
  transfer: Transferable[],
  onProgress?: WorkerProgress,
  language: AppLanguage = "ko",
  signal?: AbortSignal,
): Promise<T> {
  const { worker, dispose } = createExcelWorker();

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = () => { if (settled) return false; settled = true; signal?.removeEventListener("abort", abort); dispose(); return true; };
    const abort = () => { if (finish()) reject(new DOMException(language === "en" ? "The spreadsheet merge was cancelled." : "스프레드시트 병합을 취소했습니다.", "AbortError")); };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    worker.onmessage = (event: MessageEvent) => {
      const data = event.data as {
        type: "progress" | "result" | "error";
        progress?: number;
        message?: string;
        result?: T;
        error?: WorkerErrorPayload;
      };

      if (data.type === "progress") {
        onProgress?.(data.progress ?? 0, data.message ?? (language === "en" ? "Processing…" : "처리 중…"));
        return;
      }

      if (!finish()) return;
      if (data.type === "result") {
        resolve(data.result as T);
        return;
      }

      const error = new Error(data.error?.message || (language === "en" ? "An error occurred while processing the file." : "파일 처리 중 오류가 발생했습니다.")) as Error & WorkerErrorPayload;
      error.code = data.error?.code;
      error.fileName = data.error?.fileName;
      reject(error);
    };

    worker.onerror = (event) => {
      if (!finish()) return;
      event.preventDefault();
      reject(new Error(language === "en" ? "Could not start file processing. Reload the page and try again." : "파일 처리를 시작하지 못했습니다. 페이지를 새로고침한 뒤 다시 시도해 주세요."));
    };

    try { worker.postMessage(message, transfer); }
    catch (error) { if (finish()) reject(error); }
  });
}

export async function inspectExcelFiles(files: Array<{ id: string; file: File; displayName?: string; preservedLegacy?: boolean; degradedLegacy?: boolean; password?: string; csvEncoding?: ExcelInputPayload["csvEncoding"] }>, language: AppLanguage = "ko") {
  const payloads: ExcelInputPayload[] = [];
  for (const { id, file, displayName, preservedLegacy, degradedLegacy, password, csvEncoding } of files) {
    payloads.push({ id, name: file.name, displayName, preservedLegacy, degradedLegacy, buffer: await file.arrayBuffer(), password, csvEncoding });
  }
  return runWorker<ExcelInspectionResult[]>(
    { type: "inspect", files: payloads, language },
    payloads.map((file) => file.buffer),
    undefined,
    language,
  );
}

export async function mergeExcelFiles(
  files: Array<{ id: string; file: File; displayName?: string; preservedLegacy?: boolean; degradedLegacy?: boolean; themePalette?: ExcelThemePalette; password?: string; selectedSheetNames: string[]; csvEncoding?: ExcelInputPayload["csvEncoding"]; retention?: ExcelInputPayload["retention"] }>,
  options: ExcelMergeOptions,
  onProgress?: WorkerProgress,
  language: AppLanguage = "ko",
  signal?: AbortSignal,
) {
  const payloads: ExcelInputPayload[] = [];
  const themePalettes: Record<string, ExcelThemePalette> = {};
  for (const { id, file, displayName, preservedLegacy, degradedLegacy, themePalette, password, selectedSheetNames, csvEncoding, retention } of files) {
    if (signal?.aborted) throw new DOMException(language === "en" ? "The spreadsheet merge was cancelled." : "스프레드시트 병합을 취소했습니다.", "AbortError");
    payloads.push({ id, name: file.name, displayName, preservedLegacy, degradedLegacy, buffer: await file.arrayBuffer(), password, selectedSheetNames, csvEncoding, retention });
    if (themePalette) themePalettes[id] = themePalette;
  }

  return runWorker<ExcelMergeResult>(
    { type: "merge", files: payloads, options, themePalettes, language },
    payloads.map((file) => file.buffer),
    onProgress,
    language,
    signal,
  );
}

export function createWordExcelReport(result: WordCompareResult, onProgress?: WorkerProgress, language: AppLanguage = "ko", options?: WordExcelReportOptions) {
  return runWorker<ArrayBuffer>({ type: "word-report", result, language, options }, [], onProgress, language);
}

export function createWordExcelReports(results: WordCompareResult[], onProgress?: WorkerProgress, language: AppLanguage = "ko", signal?: AbortSignal, options?: WordExcelReportOptions) {
  return runWorker<ArrayBuffer[]>({ type: "word-reports", results, language, options }, [], onProgress, language, signal);
}
