import { ensureVendorCoiServiceWorker } from "../../lib/vendorCoiServiceWorker";

export type Track1Engine = "docx" | "sheet" | "pptist";

export type Track1Extension = "docx" | "xlsx" | "csv" | "pptx";

export const OFFICE_FONT_CACHE_NAME = "docx-editor-fonts";

export async function clearOfficeFontCache(): Promise<{ status: "ok" | "error" }> {
  if (typeof caches === "undefined" || typeof caches.delete !== "function") {
    return { status: "error" };
  }
  try {
    await caches.delete(OFFICE_FONT_CACHE_NAME);
    return { status: "ok" };
  } catch {
    return { status: "error" };
  }
}

export interface Track1CsvMeta {
  encoding: string;
  rowCount: number;
  colCount: number;
  leadingZeroCount: number;
}

export interface OfficeTrack1Session {
  loadFile(file: File): Promise<{ csvMeta?: Track1CsvMeta }>;
  createBlank(fileName: string): Promise<void>;
  exportBytes(): Promise<ArrayBuffer>;
  flushState(): Promise<{ dirty: boolean }>;
  setLanguage(language: "ko" | "en"): void;
  markSaved(): void;
  close(): void;
}

export interface BridgeOptions {
  engine: Track1Engine;
  src: string;
  language: "ko" | "en";
  onDirty: (dirty: boolean) => void;
  onRequestSave?: () => void;
  onRequestOpen?: () => void;
  signal?: AbortSignal;
  readyTimeoutMs?: number;
  requestTimeoutMs?: number;
}

interface PendingRequest {
  resolve: (message: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: number;
}

const FAST_EXTENSIONS = new Set<Track1Extension>(["docx", "xlsx", "csv", "pptx"]);
const LEGACY_EXTENSIONS = new Set(["doc", "odt", "rtf", "xls", "xlsb", "ods", "ppt", "potx", "ppsx"]);
const HOST_REQUEST_DEBOUNCE_MS = 120;

export function isTrack1Extension(extension: string): extension is Track1Extension {
  return FAST_EXTENSIONS.has(extension as Track1Extension);
}

export function isLegacyOfficeExtension(extension: string) {
  return LEGACY_EXTENSIONS.has(extension);
}

export function fileExtension(fileName: string) {
  return fileName.split(".").pop()?.toLowerCase() ?? "";
}

export function track1EngineFor(extension: Track1Extension): Track1Engine {
  if (extension === "docx") return "docx";
  if (extension === "pptx") return "pptist";
  return "sheet";
}

export function track1PathFor(engine: Track1Engine, baseUrl: string, language: "ko" | "en") {
  const base = baseUrl.replace(/\/+$/, "");
  if (engine === "docx") return `${base}/vendor/office-fast/1.0.0/docx/?lang=${language}`;
  if (engine === "sheet") return `${base}/vendor/office-fast/1.0.0/sheet/?lang=${language}`;
  return `${base}/vendor/pptist/2.0.0/?lang=${language}`;
}

export function outputFileNameFor(inputName: string, extension: string) {
  if (extension === "csv") {
    return `${inputName.replace(/\.[^.]+$/, "") || "spreadsheet"}.xlsx`;
  }
  return inputName;
}

export function mimeTypeForExtension(extension: "docx" | "xlsx" | "pptx") {
  if (extension === "docx") return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (extension === "xlsx") return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
}

export function isMobileOrTouchViewport() {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(max-width: 820px)").matches
    || window.matchMedia("(pointer: coarse)").matches;
}

function requestId() {
  return `wl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function parseCsvMeta(raw: unknown): Track1CsvMeta | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const candidate = raw as Record<string, unknown>;
  if (
    typeof candidate.encoding !== "string" ||
    typeof candidate.rowCount !== "number" ||
    typeof candidate.colCount !== "number" ||
    typeof candidate.leadingZeroCount !== "number"
  ) {
    return undefined;
  }
  return {
    encoding: candidate.encoding,
    rowCount: candidate.rowCount,
    colCount: candidate.colCount,
    leadingZeroCount: candidate.leadingZeroCount,
  };
}

export function connectOfficeTrack1Frame(frame: HTMLIFrameElement, options: BridgeOptions): Promise<OfficeTrack1Session> {
  const {
    engine,
    src,
    language,
    onDirty,
    onRequestSave,
    onRequestOpen,
    signal,
    readyTimeoutMs = 45_000,
    requestTimeoutMs = 60_000,
  } = options;
  return new Promise((resolve, reject) => {
    let port: MessagePort | undefined;
    let closed = false;
    let settled = false;
    let lastSaveRequestAt = -Infinity;
    let lastOpenRequestAt = -Infinity;
    const pending = new Map<string, PendingRequest>();

    const failAll = (error: Error) => {
      for (const entry of pending.values()) {
        window.clearTimeout(entry.timer);
        entry.reject(error);
      }
      pending.clear();
    };

    let readyTimer = 0;
    const cleanup = () => {
      closed = true;
      window.removeEventListener("message", onWindowMessage);
      signal?.removeEventListener("abort", onAbort);
      window.clearTimeout(readyTimer);
      if (port) {
        port.onmessage = null;
        port.close();
        port = undefined;
      }
      failAll(new Error("office-closed"));
    };
    const onAbort = () => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error("office-aborted"));
        return;
      }
      cleanup();
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    readyTimer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("office-ready-timeout"));
    }, readyTimeoutMs);

    const triggerHostRequest = (type: unknown): boolean => {
      if (closed) return false;
      const now = Date.now();
      if (type === "worklazy:request-host-save") {
        if (now - lastSaveRequestAt >= HOST_REQUEST_DEBOUNCE_MS) {
          lastSaveRequestAt = now;
          onRequestSave?.();
        }
        return true;
      }
      if (type === "worklazy:request-host-open") {
        if (now - lastOpenRequestAt >= HOST_REQUEST_DEBOUNCE_MS) {
          lastOpenRequestAt = now;
          onRequestOpen?.();
        }
        return true;
      }
      return false;
    };

    const sendOnPort = (message: Record<string, unknown>): Promise<Record<string, unknown>> => {
      if (!port) return Promise.reject(new Error("office-not-connected"));
      const id = requestId();
      return new Promise((resolveRequest, rejectRequest) => {
        const timer = window.setTimeout(() => {
          pending.delete(id);
          rejectRequest(new Error("office-request-timeout"));
        }, requestTimeoutMs);
        pending.set(id, { resolve: resolveRequest, reject: rejectRequest, timer });
        port!.postMessage({ ...message, requestId: id });
      });
    };

    const handlePortMessage = (data: Record<string, unknown>) => {
      if (!data || typeof data !== "object") return;
      if (triggerHostRequest(data.type)) return;
      if (data.type === "worklazy:dirty-change") {
        if (typeof data.dirty === "boolean") onDirty(data.dirty);
        return;
      }
      if (typeof data.requestId === "string") {
        const entry = pending.get(data.requestId);
        if (!entry) return;
        pending.delete(data.requestId);
        window.clearTimeout(entry.timer);
        entry.resolve(data);
      }
    };

    const connectPort = (target: Window) => {
      if (port) return;
      const channel = new MessageChannel();
      port = channel.port1;
      let portReady = false;
      port.onmessage = (event) => {
        const data = event.data as Record<string, unknown>;
        if (!portReady && data?.type === "worklazy:office-ready") {
          portReady = true;
          if (!settled) {
            settled = true;
            window.clearTimeout(readyTimer);
            if (port) port.postMessage({ type: "worklazy:set-lang", lang: language });
            const session: OfficeTrack1Session = {
              async loadFile(file: File) {
                const bytes = await file.arrayBuffer();
                const response = await sendOnPort({
                  type: "worklazy:load-file",
                  fileName: file.name,
                  mimeType: file.type,
                  bytes,
                });
                if (response.type !== "worklazy:loaded" || response.ok !== true) {
                  throw new Error(typeof response.error === "string" ? response.error : "office-load-failed");
                }
                const csvMeta = parseCsvMeta(response.csvMeta);
                return csvMeta ? { csvMeta } : {};
              },
              async createBlank(fileName: string) {
                const response = await sendOnPort({ type: "worklazy:create-blank", fileName });
                if (response.type !== "worklazy:loaded" || response.ok !== true) {
                  throw new Error(typeof response.error === "string" ? response.error : "office-create-failed");
                }
              },
              async exportBytes() {
                const response = await sendOnPort({ type: "worklazy:export-request" });
                if (response.type !== "worklazy:export-result" || response.ok === false) {
                  throw new Error(typeof response.error === "string" ? response.error : "office-export-failed");
                }
                if (response.bytes instanceof ArrayBuffer) return response.bytes;
                if (ArrayBuffer.isView(response.bytes)) {
                  const view = response.bytes as ArrayBufferView;
                  return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer;
                }
                throw new Error("office-export-failed");
              },
              async flushState() {
                const response = await sendOnPort({ type: "worklazy:flush-state" });
                if (response.type !== "worklazy:state-flushed" || response.ok !== true) {
                  throw new Error(typeof response.error === "string" ? response.error : "office-flush-failed");
                }
                return { dirty: Boolean(response.dirty) };
              },
              setLanguage(nextLanguage: "ko" | "en") {
                if (closed || !port) return;
                port.postMessage({ type: "worklazy:set-lang", lang: nextLanguage });
              },
              markSaved() {
                if (closed || !port) return;
                port.postMessage({ type: "worklazy:mark-saved" });
              },
              close: cleanup,
            };
            resolve(session);
          }
          return;
        }
        handlePortMessage(data);
      };
      port.start?.();
      target.postMessage({ type: "worklazy:connect" }, "*", [channel.port2]);
    };

    function onWindowMessage(event: MessageEvent) {
      if (event.source !== frame.contentWindow) return;
      const data = event.data as Record<string, unknown> | undefined;
      if (!data || typeof data !== "object") return;
      if (triggerHostRequest(data.type)) return;
      if (data.type !== "worklazy:office-ready") return;
      if (data.engine && data.engine !== engine) return;
      if (!port) connectPort(event.source as Window);
    }

    window.addEventListener("message", onWindowMessage);
    void ensureVendorCoiServiceWorker(import.meta.env.BASE_URL, src).then(
      () => {
        if (closed || settled || signal?.aborted) return;
        frame.src = src;
      },
      (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}
