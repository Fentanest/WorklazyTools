/// <reference lib="webworker" />
import initRhwp, { HwpDocument } from "@rhwp/core";
import rhwpWasmUrl from "@rhwp/core/rhwp_bg.wasm?url";
import { extractHwpBlocks } from "./hwpBinaryExtract.ts";
import {
  formatBlocksToMarkdown,
  hwpMarkdownError,
  isHwpMarkdownError,
} from "./hwpMarkdownFormat.ts";
import type { MarkdownWorkerMessage } from "./markdownWorkerPool.ts";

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

function progress(id: number, value: number, phase: string) {
  scope.postMessage({ id, type: "progress", progress: value, phase } satisfies MarkdownWorkerMessage);
}

scope.onmessage = async (event: MessageEvent<MarkdownWorkerMessage>) => {
  const { id, buffer } = event.data ?? {} as MarkdownWorkerMessage;
  let document: HwpDocument | undefined;
  try {
    if (typeof id !== "number" || !buffer) throw hwpMarkdownError("CONVERSION_FAILED");
    progress(id, 10, "runtime");
    await ensureRhwp();
    progress(id, 55, "converting");
    try {
      document = new HwpDocument(new Uint8Array(buffer));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/password|decrypt|encrypted|비밀번호|암호/i.test(message)) throw hwpMarkdownError("ENCRYPTED", message);
      throw hwpMarkdownError("CONVERSION_FAILED", message);
    }
    const blocks = extractHwpBlocks(document);
    const markdown = formatBlocksToMarkdown(blocks);
    if (!markdown.trim()) throw hwpMarkdownError("NO_TEXT");
    progress(id, 95, "converting");
    scope.postMessage({ id, type: "result", result: markdown } satisfies MarkdownWorkerMessage);
  } catch (reason) {
    const message = reason instanceof Error ? reason.message : String(reason);
    const code = isHwpMarkdownError(reason) ? reason.code
      : /password|decrypt|encrypted|비밀번호|암호/i.test(message) ? "ENCRYPTED"
      : "CONVERSION_FAILED";
    scope.postMessage({ id, type: "error", code } satisfies MarkdownWorkerMessage);
  } finally {
    document?.free();
  }
};
