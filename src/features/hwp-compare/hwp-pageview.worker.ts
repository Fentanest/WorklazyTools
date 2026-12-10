/// <reference lib="webworker" />

import initRhwp, { HwpDocument } from "@rhwp/core";
import rhwpWasmUrl from "@rhwp/core/rhwp_bg.wasm?url";

import type {
  HwpPageViewWorkerCloseRequest,
  HwpPageViewWorkerErrorResponse,
  HwpPageViewWorkerOpenRequest,
  HwpPageViewWorkerRenderRequest,
  HwpPageViewWorkerRequest,
  HwpPageViewWorkerResponse,
} from "./hwpPageViewClient";
import { extractHwpPageViewData, renderHwpPageSvg, type HwpPageViewLanguage } from "./hwpPageViewCore";
import { isOutOfMemory, outOfMemoryMessage } from "../document-compare/memoryFailure";

const worker = self as unknown as DedicatedWorkerGlobalScope;
let initialization: Promise<unknown> | undefined;
let beforeDoc: HwpDocument | undefined;
let afterDoc: HwpDocument | undefined;
let currentLanguage: HwpPageViewLanguage = "ko";

function ensureRhwp() {
  if (!initialization) {
    const scope = globalThis as typeof globalThis & { measureTextWidth?: (font: string, text: string) => number };
    scope.measureTextWidth = (font, text) => {
      if (typeof OffscreenCanvas === "undefined") return String(text).length * 7;
      const canvas = new OffscreenCanvas(1, 1);
      const context = canvas.getContext("2d");
      if (!context) return String(text).length * 7;
      context.font = font || "10pt sans-serif";
      return context.measureText(String(text)).width;
    };
    initialization = initRhwp({ module_or_path: rhwpWasmUrl });
  }
  return initialization;
}

function L(language: HwpPageViewLanguage, korean: string, english: string) {
  return language === "en" ? english : korean;
}

function freeDocuments() {
  beforeDoc?.free();
  afterDoc?.free();
  beforeDoc = undefined;
  afterDoc = undefined;
}

function openDocument(buffer: ArrayBuffer, password: string | undefined, language: HwpPageViewLanguage) {
  const bytes = new Uint8Array(buffer);
  try {
    return password ? HwpDocument.openWithPassword(bytes, password) : new HwpDocument(bytes);
  } catch (error) {
    if (isOutOfMemory(error)) throw error;
    throw new Error(L(
      language,
      "문서를 열지 못했습니다. 암호가 걸린 문서라면 암호를 확인해 주세요.",
      "Could not open the document. If it is password-protected, check the password.",
    ));
  }
}

function respond(message: HwpPageViewWorkerResponse) {
  worker.postMessage(message);
}

function respondError(requestId: number, stage: "open" | "scan" | "render", error: unknown, language: HwpPageViewLanguage) {
  const message = isOutOfMemory(error)
    ? outOfMemoryMessage(language)
    : error instanceof Error && error.message
      ? error.message
      : L(language, "HWP 문서를 처리하지 못했습니다.", "Could not process the HWP document.");
  respond({ type: "error", requestId, error: { message, stage } } satisfies HwpPageViewWorkerErrorResponse);
}

async function handleOpen(message: HwpPageViewWorkerOpenRequest) {
  const language = message.language === "en" ? "en" : "ko";
  currentLanguage = language;
  let nextBefore: HwpDocument | undefined;
  let nextAfter: HwpDocument | undefined;
  try {
    await ensureRhwp();
    nextBefore = openDocument(message.beforeBuffer, message.beforePassword, language);
    nextAfter = openDocument(message.afterBuffer, message.afterPassword, language);
  } catch (error) {
    nextBefore?.free();
    nextAfter?.free();
    respondError(message.requestId, "open", error, language);
    return;
  }
  let data;
  try {
    data = extractHwpPageViewData(nextBefore, nextAfter, message.targets, language);
  } catch (error) {
    nextBefore.free();
    nextAfter.free();
    respondError(message.requestId, "scan", error, language);
    return;
  }
  freeDocuments();
  beforeDoc = nextBefore;
  afterDoc = nextAfter;
  respond({
    type: "opened",
    requestId: message.requestId,
    beforePages: data.beforePages,
    afterPages: data.afterPages,
    boxes: data.boxes,
    pageNumbers: data.pageNumbers,
  });
}

function handleRenderPage(message: HwpPageViewWorkerRenderRequest) {
  const document = message.side === "before" ? beforeDoc : afterDoc;
  if (!document) {
    respond({
      type: "error",
      requestId: message.requestId,
      error: {
        message: L(currentLanguage, "먼저 원본 문서를 열어 주세요.", "Open the original document first."),
        stage: "render",
      },
    });
    return;
  }
  const rendered = renderHwpPageSvg(document, message.pageIndex, currentLanguage);
  respond({ type: "rendered", requestId: message.requestId, svg: rendered.svg, width: rendered.width, height: rendered.height });
}

function handleClose(message: HwpPageViewWorkerCloseRequest) {
  freeDocuments();
  respond({ type: "closed", requestId: message.requestId });
}

worker.onmessage = async (event: MessageEvent<HwpPageViewWorkerRequest>) => {
  const message = event.data;
  if (!message || typeof message.requestId !== "number") return;
  const language: HwpPageViewLanguage = "language" in message && message.language === "en" ? "en" : currentLanguage;
  try {
    if (message.type === "open") {
      await handleOpen(message);
      return;
    }
    if (message.type === "renderPage") {
      handleRenderPage(message);
      return;
    }
    if (message.type === "close") {
      handleClose(message);
    }
  } catch (error) {
    respondError(message.requestId, message.type === "renderPage" ? "render" : "open", error, language);
  }
};
