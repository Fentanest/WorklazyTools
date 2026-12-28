/// <reference lib="webworker" />
import initRhwp, { HwpDocument } from "@rhwp/core";
import rhwpWasmUrl from "@rhwp/core/rhwp_bg.wasm?url";

import { createRhwpInitializer } from "../../utils/rhwpInit";
import { extractHwpTables } from "./hwpTableParser.ts";
import type { HwpTableWorkerRequest, TableWorkerResponse } from "./tableWorkerProtocol.ts";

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

const initializeRhwp = createRhwpInitializer(async () => {
  configureMeasureText();
  await initRhwp({ module_or_path: rhwpWasmUrl });
});

function progress(value: number, phase: string) {
  scope.postMessage({ type: "progress", progress: value, phase } satisfies TableWorkerResponse);
}

function isPasswordError(message: string): boolean {
  return /password|비밀번호|암호|encrypt|decrypt/i.test(message);
}

scope.onmessage = async (event: MessageEvent<HwpTableWorkerRequest>) => {
  const request = event.data;
  progress(5, "runtime");
  try {
    await initializeRhwp();
  } catch {
    scope.postMessage({ type: "error", code: "RUNTIME_UNAVAILABLE" } satisfies TableWorkerResponse);
    return;
  }
  progress(35, "reading");
  let document: HwpDocument | undefined;
  try {
    const bytes = new Uint8Array(request.buffer);
    try {
      document = request.password
        ? HwpDocument.openWithPassword(bytes, request.password)
        : new HwpDocument(bytes);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (isPasswordError(message)) {
        scope.postMessage({
          type: "error",
          code: request.password ? "WRONG_PASSWORD" : "ENCRYPTED",
        } satisfies TableWorkerResponse);
      } else {
        scope.postMessage({ type: "error", code: "PARSE_FAILED" } satisfies TableWorkerResponse);
      }
      return;
    }
    const result = extractHwpTables(document, request.options);
    progress(95, "parsing");
    scope.postMessage({ type: "result", result } satisfies TableWorkerResponse);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    scope.postMessage({
      type: "error",
      code: isPasswordError(message) ? (request.password ? "WRONG_PASSWORD" : "ENCRYPTED") : "PARSE_FAILED",
    } satisfies TableWorkerResponse);
  } finally {
    document?.free();
  }
};
