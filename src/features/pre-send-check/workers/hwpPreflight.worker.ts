/// <reference lib="webworker" />

import initRhwp from "@rhwp/core";
import rhwpWasmUrl from "@rhwp/core/rhwp_bg.wasm?url";
import {
  isPreflightError,
  PreflightError,
  type HwpWorkerRequest,
  type HwpWorkerResponse,
  type LocalizedText,
} from "../types.ts";
import { parseHwpDocument } from "../parsers/hwpParser.ts";

const scope = self as unknown as DedicatedWorkerGlobalScope;
const originalFetch = globalThis.fetch.bind(globalThis);
// The HWP path never loads remote runtimes; block any external fetch from the worker.
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), self.location.href);
  if (url.origin !== self.location.origin) return Promise.reject(new Error("EXTERNAL_REQUEST_BLOCKED"));
  return originalFetch(input, init);
};

let rhwpReady: Promise<unknown> | undefined;

function ensureRhwp() {
  if (!rhwpReady) {
    const target = globalThis as typeof globalThis & { measureTextWidth?: (font: string, text: string) => number };
    target.measureTextWidth = (font, text) => {
      if (typeof OffscreenCanvas === "undefined") return String(text).length * 7;
      const canvas = new OffscreenCanvas(1, 1);
      const context = canvas.getContext("2d");
      if (!context) return String(text).length * 7;
      context.font = font || "10pt sans-serif";
      return context.measureText(String(text)).width;
    };
    rhwpReady = initRhwp({ module_or_path: rhwpWasmUrl }).catch(error => {
      rhwpReady = undefined;
      throw error;
    });
  }
  return rhwpReady;
}

function post(response: HwpWorkerResponse) {
  scope.postMessage(response);
}

function errorResponse(id: number, reason: unknown): HwpWorkerResponse {
  if (isPreflightError(reason)) {
    return { id, type: "error", code: reason.code, localizedMessage: reason.localizedMessage, ...(reason.detail ? { detail: reason.detail } : {}) };
  }
  const detail = reason instanceof Error ? reason.message : String(reason);
  const localizedMessage: LocalizedText = {
    ko: "HWP 문서를 처리하는 중 오류가 발생했습니다.",
    en: "An error occurred while processing the HWP document.",
  };
  return { id, type: "error", code: "PARSE_FAILED", localizedMessage, detail };
}

scope.onmessage = async (event: MessageEvent<HwpWorkerRequest>) => {
  const request = event.data;
  const id = typeof request?.id === "number" ? request.id : 0;
  try {
    if (!request || request.type !== "parse-hwp" || typeof request.id !== "number") {
      throw new PreflightError("PARSE_FAILED", { ko: "잘못된 HWP 작업 요청입니다.", en: "Invalid HWP worker request." });
    }
    post({ id: request.id, type: "progress", progress: { phase: "runtime", percent: 10, message: { ko: "HWP 해석기를 준비하는 중입니다.", en: "Preparing the HWP parser." } } });
    await ensureRhwp();
    post({ id: request.id, type: "progress", progress: { phase: "parse", percent: 45, message: { ko: "HWP 문서를 읽는 중입니다.", en: "Reading the HWP document." } } });
    const document = await parseHwpDocument(new Uint8Array(request.bytes), request.fileName, request.password ? { password: request.password } : {});
    post({ id: request.id, type: "progress", progress: { phase: "parse", percent: 95, message: { ko: "HWP 문서를 읽었습니다.", en: "HWP document parsed." } } });
    post({ id: request.id, type: "parsed", document });
  } catch (reason) {
    post(errorResponse(id, reason));
  }
};
