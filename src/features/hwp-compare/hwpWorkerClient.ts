import type { WordCompareResult } from "../word-compare/types";
import type { ComparisonModel } from "../document-compare/documentComparison.ts";
import { isOutOfMemory, outOfMemoryMessage } from "../document-compare/memoryFailure.ts";

export interface HwpCompareOptions {
  formatting: boolean;
  tables: boolean;
  metadata: boolean;
  trackedDocument: boolean;
}

export interface HwpFilePair {
  beforeFile: File;
  afterFile: File;
  beforePassword?: string;
  afterPassword?: string;
}

export interface HwpWorkerPairResult {
  result: WordCompareResult;
  trackedBuffer?: ArrayBuffer;
  trackedFormat?: "hwp" | "hwpx";
}

export async function extractHwpDocumentModel(
  file: File,
  password: string | undefined,
  options: Pick<HwpCompareOptions, "formatting" | "tables" | "metadata">,
  onProgress?: (progress: number, message: string) => void,
  language: "ko" | "en" = "ko",
  signal?: AbortSignal,
): Promise<ComparisonModel> {
  const canceledMessage = language === "en" ? "HWP comparison was cancelled." : "HWP 문서 비교를 취소했습니다.";
  if (signal?.aborted) throw new DOMException(canceledMessage, "AbortError");
  let buffer: ArrayBuffer;
  try { buffer = await file.arrayBuffer(); }
  catch { throw new Error(language === "en" ? "Could not read the selected HWP file. Choose the file again." : "선택한 HWP 파일을 읽지 못했습니다. 파일을 다시 선택해 주세요."); }
  if (signal?.aborted) throw new DOMException(canceledMessage, "AbortError");
  const worker = new Worker(new URL("./hwp-compare.worker.ts", import.meta.url), { type: "module" });

  return new Promise<ComparisonModel>((resolve, reject) => {
    let settled = false;
    const finish = () => { if (settled) return false; settled = true; signal?.removeEventListener("abort", abort); worker.terminate(); return true; };
    const abort = () => { if (finish()) reject(new DOMException(canceledMessage, "AbortError")); };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    worker.onmessage = (event: MessageEvent) => {
      if (settled) return;
      if (event.data?.type === "progress") {
        onProgress?.(event.data.progress, event.data.message);
        return;
      }
      if (!finish()) return;
      if (event.data?.type === "model" && event.data.model && Array.isArray(event.data.model.blocks)) {
        resolve(event.data.model as ComparisonModel);
        return;
      }
      reject(new Error(event.data?.type === "error" && typeof event.data.error?.message === "string"
        ? event.data.error.message
        : language === "en" ? "Could not read the HWP document." : "HWP 문서를 읽지 못했습니다."));
    };
    worker.onerror = (event) => {
      if (!finish()) return;
      event.preventDefault();
      if (isOutOfMemory(event.message)) { reject(new Error(outOfMemoryMessage(language))); return; }
      reject(new Error(language === "en" ? "Could not start HWP comparison. Reload the page and try again." : "HWP 문서 비교를 시작하지 못했습니다. 페이지를 새로고침한 뒤 다시 시도해 주세요."));
    };
    worker.onmessageerror = () => {
      if (finish()) reject(new Error(language === "en" ? "Could not read the comparison result." : "비교 결과를 읽지 못했습니다."));
    };
    try { worker.postMessage({
      type: "extract-model",
      name: file.name,
      buffer,
      password,
      options,
      language,
    }, [buffer]); }
    catch { if (finish()) reject(new Error(language === "en" ? "Could not start HWP comparison." : "HWP 문서 비교를 시작하지 못했습니다.")); }
  });
}

export async function compareHwpFilePairs(
  pairs: HwpFilePair[],
  options: HwpCompareOptions,
  onProgress?: (progress: number, message: string) => void,
  language: "ko" | "en" = "ko",
  signal?: AbortSignal,
) {
  const payloads: Array<{
    beforeName: string;
    afterName: string;
    beforePassword?: string;
    afterPassword?: string;
    beforeBuffer: ArrayBuffer;
    afterBuffer: ArrayBuffer;
  }> = [];
  for (const pair of pairs) {
    if (signal?.aborted) throw new DOMException(language === "en" ? "HWP comparison was cancelled." : "HWP 문서 비교를 취소했습니다.", "AbortError");
    payloads.push({
      beforeName: pair.beforeFile.name,
      afterName: pair.afterFile.name,
      beforePassword: pair.beforePassword,
      afterPassword: pair.afterPassword,
      beforeBuffer: await pair.beforeFile.arrayBuffer(),
      afterBuffer: await pair.afterFile.arrayBuffer(),
    });
  }
  const transfer = payloads.flatMap((pair) => [pair.beforeBuffer, pair.afterBuffer]);
  if (signal?.aborted) throw new DOMException(language === "en" ? "HWP comparison was cancelled." : "HWP 문서 비교를 취소했습니다.", "AbortError");
  const worker = new Worker(new URL("./hwp-compare.worker.ts", import.meta.url), { type: "module" });

  return new Promise<HwpWorkerPairResult[]>((resolve, reject) => {
    let settled = false;
    const finish = () => { if (settled) return false; settled = true; signal?.removeEventListener("abort", abort); worker.terminate(); return true; };
    const abort = () => { if (finish()) reject(new DOMException(language === "en" ? "HWP comparison was cancelled." : "HWP 문서 비교를 취소했습니다.", "AbortError")); };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    worker.onmessage = (event: MessageEvent) => {
      if (settled) return;
      if (event.data?.type === "progress") {
        onProgress?.(event.data.progress, event.data.message);
        return;
      }
      if (!finish()) return;
      if (event.data?.type === "result" && Array.isArray(event.data.result)) resolve(event.data.result as HwpWorkerPairResult[]);
      else reject(new Error(event.data?.type === "error" && typeof event.data.error?.message === "string"
        ? event.data.error.message
        : language === "en" ? "An error occurred while comparing HWP documents." : "HWP 문서 비교 중 오류가 발생했습니다."));
    };
    worker.onerror = (event) => {
      if (!finish()) return;
      event.preventDefault();
      if (isOutOfMemory(event.message)) { reject(new Error(outOfMemoryMessage(language))); return; }
      reject(new Error(language === "en" ? "Could not start HWP comparison. Reload the page and try again." : "HWP 문서 비교를 시작하지 못했습니다. 페이지를 새로고침한 뒤 다시 시도해 주세요."));
    };
    worker.onmessageerror = () => {
      if (finish()) reject(new Error(language === "en" ? "Could not read the comparison result." : "비교 결과를 읽지 못했습니다."));
    };
    try { worker.postMessage({ pairs: payloads, options, language }, transfer); }
    catch { if (finish()) reject(new Error(language === "en" ? "Could not start HWP comparison." : "HWP 문서 비교를 시작하지 못했습니다.")); }
  });
}
