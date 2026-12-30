/// <reference lib="webworker" />
import initRhwp from "@rhwp/core";
import rhwpWasmUrl from "@rhwp/core/rhwp_bg.wasm?url";

import { fetchChunkedAssetBytes } from "../../lib/chunkedAssetLoader";
import { createRhwpInitializer } from "../../utils/rhwpInit";
import {
  convertHmlDocument,
  type HmlConvertPhase,
  type HmlQuickConvertRequest,
  type HmlQuickConvertWorkerResponse,
  type HmlVerificationSummary,
} from "./hmlQuickConvert.ts";

const scope = self as unknown as DedicatedWorkerGlobalScope;

function configureMeasureText() {
  const target = globalThis as typeof globalThis & { measureTextWidth?: (font: string, text: string) => number };
  target.measureTextWidth = (font, text) => {
    if (typeof OffscreenCanvas === "undefined") return String(text).length * 7;
    const canvas = new OffscreenCanvas(1, 1);
    const context = canvas.getContext("2d");
    if (!context) return String(text).length * 7;
    context.font = font || "10pt sans-serif";
    return context.measureText(String(text)).width;
  };
}

function resolvePartsUrl(target: string): string {
  const location = globalThis.location;
  if (location && typeof location.origin === "string" && location.origin !== "null" && target.startsWith("/")) {
    return new URL(target, location.origin).href;
  }
  return new URL(target, location?.href).href;
}

let activeRequestId = 0;

function postProgress(
  id: number,
  progress: number,
  phase: "runtime" | HmlConvertPhase,
  loadedBytes?: number,
  totalBytes?: number,
) {
  const message: HmlQuickConvertWorkerResponse = {
    type: "progress",
    id,
    progress,
    phase,
    ...(loadedBytes === undefined ? {} : { loadedBytes }),
    ...(totalBytes === undefined ? {} : { totalBytes }),
  };
  scope.postMessage(message);
}

function postError(
  id: number,
  code: string,
  message?: string,
  failure?: {
    recovered: boolean;
    pageCountBefore: number | null;
    pageCountAfter: number | null;
  },
) {
  const response: HmlQuickConvertWorkerResponse = {
    type: "error",
    id,
    code,
    ...(message ? { message } : {}),
    ...(failure ? { verificationFailed: true as const, ...failure } : {}),
  };
  scope.postMessage(response);
}

const initializeRhwp = createRhwpInitializer(async () => {
  configureMeasureText();
  const requestId = activeRequestId;
  if (rhwpWasmUrl.endsWith(".parts.json")) {
    const { bytes } = await fetchChunkedAssetBytes(resolvePartsUrl(rhwpWasmUrl), {
      onProgress: ({ loaded, total }) => {
        const ratio = total > 0 ? loaded / total : 0;
        postProgress(requestId, 5 + ratio * 70, "runtime", loaded, total);
      },
    });
    await initRhwp({ module_or_path: bytes });
  } else {
    await initRhwp({ module_or_path: rhwpWasmUrl });
  }
});

scope.onmessage = (event: MessageEvent<HmlQuickConvertRequest>) => {
  void handleMessage(event.data);
};

async function handleMessage(request: HmlQuickConvertRequest) {
  activeRequestId = request.id;
  postProgress(request.id, 5, "runtime");
  try {
    await initializeRhwp();
  } catch {
    postError(request.id, "RUNTIME_UNAVAILABLE");
    return;
  }
  try {
    const result = convertHmlDocument(new Uint8Array(request.buffer), request.format, (phase) => {
      postProgress(request.id, phase === "verifying" ? 82 : 90, phase);
    });
    if (!result.ok) {
      postError(
        request.id,
        result.code,
        result.message,
        result.code === "VERIFICATION_FAILED"
          ? {
              recovered: result.recovered === true,
              pageCountBefore: result.pageCountBefore ?? null,
              pageCountAfter: result.pageCountAfter ?? null,
            }
          : undefined,
      );
      return;
    }
    const bytes = result.bytes.buffer as ArrayBuffer;
    const verification: HmlVerificationSummary | undefined = result.verification;
    const response: HmlQuickConvertWorkerResponse = {
      type: "result",
      id: request.id,
      bytes,
      contentLoss: result.contentLoss,
      ...(verification ? { verification } : {}),
    };
    scope.postMessage(response, [bytes]);
  } catch (error) {
    postError(request.id, "EXPORT_FAILED", error instanceof Error ? error.message : String(error));
  }
}
