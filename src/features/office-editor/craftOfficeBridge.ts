import { ensureVendorCoiServiceWorker } from "../../lib/vendorCoiServiceWorker.ts";
import {
  normalizeCraftTextBytesForEngine,
  validateCraftDocumentBytes,
  verifySavedCraftOoxmlBytes,
} from "./craftFileValidation.ts";

export type CraftOfficeApp = "wordcraft" | "gridcraft" | "deckcraft";

export interface CraftOfficeAppMeta {
  readonly app: CraftOfficeApp;
  readonly version: string;
  readonly extensions: readonly string[];
  readonly approxDownloadMb: number;
  readonly approxDownloadBytes: number;
  readonly track1Format: "docx" | "xlsx" | "pptx";
  readonly betaEnglishMenu: boolean;
}

export const CRAFT_OFFICE_APPS: Readonly<Record<CraftOfficeApp, CraftOfficeAppMeta>> = {
  wordcraft: {
    app: "wordcraft",
    version: "0.22.0",
    extensions: ["docx", "doc", "odt", "rtf"],
    approxDownloadMb: 46,
    approxDownloadBytes: 45_911_168,
    track1Format: "docx",
    betaEnglishMenu: false,
  },
  gridcraft: {
    app: "gridcraft",
    version: "0.20.0",
    extensions: ["xlsx", "xls", "xlsb", "ods", "csv"],
    approxDownloadMb: 14,
    approxDownloadBytes: 14_452_431,
    track1Format: "xlsx",
    betaEnglishMenu: false,
  },
  deckcraft: {
    app: "deckcraft",
    version: "0.21.0",
    extensions: ["pptx", "ppt", "potx", "ppsx"],
    approxDownloadMb: 26,
    approxDownloadBytes: 26_288_979,
    track1Format: "pptx",
    betaEnglishMenu: true,
  },
};

export const CRAFT_META_CSP =
  "connect-src 'self' blob: data:; img-src 'self' blob: data:; media-src 'self' blob: data:; font-src 'self' blob: data:; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'";

const CRAFT_CSP_META_MARKER = "craft-office-runtime-csp";
const GUARDED_OPEN_MARKER = "worklazyCraftOfficeOpenGuard";
const WORDCRAFT_CONFIG_KEY = "wordcraft/config.toml";
const LEGACY_OFFICE_CACHE_PREFIX = "worklazy-office-";
const UNSUPPORTED_LEGACY_OFFICE_EXTENSIONS = new Set(["odp"]);

type GuardedWindowOpen = Window["open"] & { [GUARDED_OPEN_MARKER]?: boolean };

const EXTENSION_TO_APP = new Map<string, CraftOfficeApp>([
  ...CRAFT_OFFICE_APPS.wordcraft.extensions.map((ext) => [ext, "wordcraft"] as const),
  ...CRAFT_OFFICE_APPS.gridcraft.extensions.map((ext) => [ext, "gridcraft"] as const),
  ...CRAFT_OFFICE_APPS.deckcraft.extensions.map((ext) => [ext, "deckcraft"] as const),
]);

function normalizeExtension(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return "";
  const dotIdx = trimmed.lastIndexOf(".");
  return dotIdx === -1 ? trimmed : trimmed.slice(dotIdx + 1);
}

export function craftAppForExtension(extensionOrFileName: string): CraftOfficeApp | undefined {
  return EXTENSION_TO_APP.get(normalizeExtension(extensionOrFileName));
}

export function craftMetaForApp(app: CraftOfficeApp): CraftOfficeAppMeta {
  return CRAFT_OFFICE_APPS[app];
}

export function craftMetaForExtension(extensionOrFileName: string): CraftOfficeAppMeta | undefined {
  const app = craftAppForExtension(extensionOrFileName);
  return app ? CRAFT_OFFICE_APPS[app] : undefined;
}

export function isUnsupportedLegacyOfficeExtension(extensionOrFileName: string): boolean {
  return UNSUPPORTED_LEGACY_OFFICE_EXTENSIONS.has(normalizeExtension(extensionOrFileName));
}

export function isCraftMobileOrTouchViewport(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(max-width: 820px)").matches
    || window.matchMedia("(pointer: coarse)").matches;
}

export function isCraftDesktopSupported(): boolean {
  if (typeof window === "undefined") return false;
  if (isCraftMobileOrTouchViewport()) return false;
  if (typeof navigator !== "undefined" && "gpu" in navigator && Boolean((navigator as Navigator & { gpu?: unknown }).gpu)) {
    return true;
  }
  if (typeof document === "undefined" || typeof document.createElement !== "function") return false;
  try {
    const canvas = document.createElement("canvas");
    if (!canvas || typeof canvas.getContext !== "function") return false;
    if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent ?? "")) {
      const protoGetContext = (window as unknown as { HTMLCanvasElement?: { prototype?: { getContext?: unknown } } })
        .HTMLCanvasElement?.prototype?.getContext;
      if (canvas.getContext === protoGetContext && String(protoGetContext).includes("notImplemented")) {
        return false;
      }
    }
    return Boolean(canvas.getContext("webgl2"));
  } catch {
    return false;
  }
}

export function craftIframeUrl(app: CraftOfficeApp, baseUrl: string, language: "ko" | "en"): string {
  const lang = language === "en" ? "en" : "ko";
  const base = baseUrl.replace(/\/+$/, "");
  const version = CRAFT_OFFICE_APPS[app].version;
  const suffix = app === "deckcraft" ? "&presenter=false" : "";
  return `${base}/vendor/${app}/${version}/?host=parent&lang=${lang}${suffix}`;
}

function pathnameOf(value: string): string {
  try {
    return new URL(value, "http://local.invalid").pathname;
  } catch {
    return value.split("?")[0]?.split("#")[0] ?? value;
  }
}

export function isAllowedCraftPath(pathname: string, expectedUrl: string): boolean {
  const actual = pathnameOf(pathname);
  const expected = pathnameOf(expectedUrl);
  const folder = expected.endsWith("/") ? expected.slice(0, -1) : expected;
  return actual === `${folder}/` || actual === `${folder}/index.html`;
}

export function injectCraftMetaCsp(doc: Document): void {
  if (doc.querySelector(`meta[data-craft-csp="${CRAFT_CSP_META_MARKER}"]`)) return;
  const meta = doc.createElement("meta");
  meta.setAttribute("http-equiv", "Content-Security-Policy");
  meta.setAttribute("content", CRAFT_META_CSP);
  meta.setAttribute("data-craft-csp", CRAFT_CSP_META_MARKER);
  const target = doc.head ?? doc.documentElement;
  if (target) target.appendChild(meta);
}

function withSafeOpenerFeatures(features?: string): string {
  const tokens = (features ?? "").split(",").map((token) => token.trim()).filter(Boolean);
  const lower = tokens.map((token) => token.toLowerCase());
  if (!lower.includes("noopener")) tokens.push("noopener");
  if (!lower.includes("noreferrer")) tokens.push("noreferrer");
  return tokens.join(",");
}

function resolveAllowedOrigin(win: Window): { origin: string; baseHref: string } {
  try {
    const href = win.location?.href;
    const origin = win.location?.origin;
    if (href && origin && origin !== "null") return { origin, baseHref: href };
  } catch {}
  if (typeof window !== "undefined" && window.location?.origin && window.location.origin !== "null") {
    return { origin: window.location.origin, baseHref: window.location.href };
  }
  return { origin: "http://local.invalid", baseHref: "http://local.invalid/" };
}

function isExternalHref(rawHref: string, win: Window): boolean {
  const trimmed = rawHref.trim();
  if (!trimmed || trimmed === "about:blank") return false;
  const { origin, baseHref } = resolveAllowedOrigin(win);
  try {
    const parsed = new URL(trimmed, baseHref);
    if (parsed.protocol === "blob:" || parsed.protocol === "data:") return false;
    return parsed.origin !== origin;
  } catch {
    return true;
  }
}

function guardCraftWindowOpen(win: Window): void {
  let originalOpen: Window["open"];
  try {
    originalOpen = win.open;
  } catch {
    return;
  }
  if (typeof originalOpen !== "function" || (originalOpen as GuardedWindowOpen)[GUARDED_OPEN_MARKER]) return;
  const guardedOpen = function (this: Window, ...args: Parameters<Window["open"]>) {
    const rawUrl = args[0];
    const href = typeof rawUrl === "string"
      ? rawUrl
      : rawUrl instanceof URL
        ? rawUrl.href
        : rawUrl
          ? String(rawUrl)
          : "";
    if (!href || href === "about:blank") {
      return Reflect.apply(originalOpen, win, args);
    }
    if (isExternalHref(href, win)) {
      return null;
    }
    const target = typeof args[1] === "string" && args[1] ? args[1] : "_blank";
    return Reflect.apply(originalOpen, win, [href, target, withSafeOpenerFeatures(args[2])]);
  } as GuardedWindowOpen;
  guardedOpen[GUARDED_OPEN_MARKER] = true;
  try {
    win.open = guardedOpen;
  } catch {
    try {
      Object.defineProperty(win, "open", { value: guardedOpen, configurable: true, writable: true });
    } catch {
      return;
    }
  }
}

function attachCraftDocumentGuard(
  win: Window,
  doc: Document,
  onEscapeFocus: () => void,
  onRequestSave?: () => void,
): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    const isSaveShortcut =
      (event.ctrlKey || event.metaKey)
      && !event.altKey
      && !event.shiftKey
      && (event.key === "s" || event.key === "S" || event.code === "KeyS");
    if (isSaveShortcut) {
      event.preventDefault();
      event.stopImmediatePropagation();
      onRequestSave?.();
      return;
    }
    const primary = event.altKey && event.shiftKey && (event.code === "KeyH" || event.key === "H" || event.key === "h");
    const secondary = event.ctrlKey && (event.key === "F6" || event.code === "F6");
    if (!primary && !secondary) return;
    event.preventDefault();
    onEscapeFocus();
  };
  const onLinkClick = (event: MouseEvent) => {
    const target = event.target as { closest?: (selector: string) => Element | null } | null;
    const anchor = target && typeof target.closest === "function"
      ? (target.closest("a[href]") as HTMLAnchorElement | null)
      : null;
    if (!anchor) return;
    const href = anchor.getAttribute("href") ?? anchor.href ?? "";
    if (isExternalHref(href, win)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };
  doc.addEventListener("keydown", onKeyDown, true);
  doc.addEventListener("click", onLinkClick, true);
  doc.addEventListener("auxclick", onLinkClick, true);
  guardCraftWindowOpen(win);
  try {
    injectCraftMetaCsp(doc);
  } catch {}
  return () => {
    doc.removeEventListener("keydown", onKeyDown, true);
    doc.removeEventListener("click", onLinkClick, true);
    doc.removeEventListener("auxclick", onLinkClick, true);
  };
}

export function installCraftFrameGuards(
  iframe: HTMLIFrameElement,
  expectedUrl: string,
  onEscapeFocus: () => void,
  onUnexpectedNavigate?: (href: string) => void,
  onRequestSave?: () => void,
): () => void {
  let detachDocument: (() => void) | undefined;

  const recoverEscape = () => {
    try {
      const win = iframe.contentWindow;
      if (win && win.location && typeof win.location.replace === "function") {
        win.location.replace(expectedUrl);
      } else {
        iframe.src = expectedUrl;
      }
    } catch {
      iframe.src = expectedUrl;
    }
  };

  const syncDocument = (fromLoad: boolean) => {
    detachDocument?.();
    detachDocument = undefined;
    let win: Window | null = null;
    let doc: Document | null = null;
    try {
      win = iframe.contentWindow;
      doc = iframe.contentDocument ?? win?.document ?? null;
    } catch {
      win = null;
      doc = null;
    }
    if (!win || !doc) {
      if (!fromLoad) return;
      onUnexpectedNavigate?.("cross-origin");
      recoverEscape();
      return;
    }
    let href = "";
    let pathname = "";
    try {
      href = win.location?.href ?? "";
      pathname = win.location?.pathname ?? "";
    } catch {
      if (!fromLoad) return;
      onUnexpectedNavigate?.("cross-origin");
      recoverEscape();
      return;
    }
    if (!fromLoad && (!href || href === "about:blank")) return;
    if (pathname && !isAllowedCraftPath(pathname, expectedUrl)) {
      onUnexpectedNavigate?.(href);
      recoverEscape();
      return;
    }
    detachDocument = attachCraftDocumentGuard(win, doc, onEscapeFocus, onRequestSave);
  };

  const onLoad = () => syncDocument(true);
  iframe.addEventListener?.("load", onLoad);
  syncDocument(false);

  return () => {
    iframe.removeEventListener?.("load", onLoad);
    detachDocument?.();
    detachDocument = undefined;
  };
}

export function patchWordCraftConfigToml(existing: string | null | undefined, language: "ko" | "en"): string {
  const lang = language === "en" ? "en" : "ko";
  const entries: ReadonlyArray<readonly [string, string]> = [
    ["language", JSON.stringify(lang)],
    ["showDiscord", "false"],
    ["fontDownloadNotice", "false"],
  ];
  if (!existing || !existing.trim()) {
    return ["schema_version = 1", ...entries.map(([key, val]) => `${key} = ${val}`), ""].join("\n");
  }
  const lines = existing.split(/\r?\n/);
  const sectionIdx = lines.findIndex((line) => /^\s*\[/.test(line));
  const topEnd = sectionIdx === -1 ? lines.length : sectionIdx;
  const topLines = lines.slice(0, topEnd);
  const restLines = lines.slice(topEnd);
  const missing: string[] = [];
  for (const [key, val] of entries) {
    const pattern = new RegExp(`^\\s*${key}\\s*=`);
    let foundIdx = -1;
    for (let i = 0; i < topLines.length; i += 1) {
      if (pattern.test(topLines[i])) {
        if (foundIdx === -1) {
          topLines[i] = `${key} = ${val}`;
          foundIdx = i;
        } else {
          topLines.splice(i, 1);
          i -= 1;
        }
      }
    }
    if (foundIdx === -1) missing.push(`${key} = ${val}`);
  }
  if (missing.length > 0) {
    const schemaIdx = topLines.findIndex((line) => /^\s*schema_version\s*=/.test(line));
    if (schemaIdx !== -1) {
      topLines.splice(schemaIdx + 1, 0, ...missing);
    } else {
      topLines.unshift("schema_version = 1", ...missing);
    }
  }
  return [...topLines, ...restLines].join("\n");
}

export function syncWordCraftLanguagePreference(language: "ko" | "en"): boolean {
  try {
    if (typeof localStorage === "undefined") return false;
    const existing = localStorage.getItem(WORDCRAFT_CONFIG_KEY);
    localStorage.setItem(WORDCRAFT_CONFIG_KEY, patchWordCraftConfigToml(existing, language));
    return true;
  } catch {
    return false;
  }
}

export function injectFileDropToCraft(iframe: HTMLIFrameElement, app: CraftOfficeApp, file: File): boolean {
  let win: Window | null = null;
  try {
    win = iframe.contentWindow;
  } catch {
    return false;
  }
  if (!win) return false;
  const winWithConstructors = win as unknown as {
    DataTransfer?: typeof DataTransfer;
    DragEvent?: typeof DragEvent;
  };
  const DataTransferCtor = winWithConstructors.DataTransfer;
  const DragEventCtor = winWithConstructors.DragEvent;
  if (typeof DataTransferCtor !== "function" || typeof DragEventCtor !== "function") return false;
  try {
    const canvas = win.document?.getElementById(`${app}_canvas`);
    if (!canvas) return false;
    const dataTransfer = new DataTransferCtor();
    dataTransfer.items.add(file);
    for (const type of ["dragenter", "dragover", "drop"]) {
      const event = new DragEventCtor(type, {
        bubbles: true,
        cancelable: true,
        dataTransfer,
        clientX: 32,
        clientY: 32,
      });
      canvas.dispatchEvent(event);
    }
    return true;
  } catch {
    return false;
  }
}

export async function purgeLegacyOfficeCaches(): Promise<string[]> {
  if (typeof caches === "undefined" || typeof caches.keys !== "function" || typeof caches.delete !== "function") {
    return [];
  }
  try {
    const keys = await caches.keys();
    const removed: string[] = [];
    for (const key of keys) {
      if (key.startsWith(LEGACY_OFFICE_CACHE_PREFIX)) {
        const deleted = await caches.delete(key).catch(() => false);
        if (deleted) removed.push(key);
      }
    }
    return removed;
  } catch {
    return [];
  }
}

export interface CraftProgressInfo {
  loadedBytes: number;
  totalBytes: number;
}

export interface CraftSavePayload {
  name: string;
  bytes: ArrayBuffer;
  saveAs: boolean;
  verified?: boolean;
  dirtyAfterSnapshot?: boolean;
}

export interface CraftBridgeOptions {
  app: CraftOfficeApp;
  baseUrl?: string;
  src?: string;
  language: "ko" | "en";
  onDirty: (dirty: boolean) => void;
  onRequestSave?: () => void;
  onExternalSave?: (payload: CraftSavePayload) => void;
  onFailed?: (error: string) => void;
  onProgress?: (progress: CraftProgressInfo) => void;
  onEscapeFocus?: () => void;
  onUnexpectedNavigate?: (href: string) => void;
  signal?: AbortSignal;
  readyTimeoutMs?: number;
  requestTimeoutMs?: number;
  fontsReadyTimeoutMs?: number;
}

export interface CraftOfficeSession {
  readonly app: CraftOfficeApp;
  readonly src: string;
  openFile(file: File): Promise<void>;
  saveBytes(options?: { format?: string; fileName?: string }): Promise<CraftSavePayload>;
  exportPdf(defaultFileName?: string): Promise<CraftSavePayload>;
  setLanguage(language: "ko" | "en"): { appliedLive: boolean; requiresReload: boolean };
  close(): void;
}

interface InternalCraftSavePayload extends CraftSavePayload {
  needsSavedAck?: boolean;
}

interface PendingCraftCommand {
  requestId: string;
  defaultName: string;
  resolve: (payload: InternalCraftSavePayload) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingCraftVoidCommand {
  requestId: string;
  resolve: () => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const SAVE_REQUEST_DEBOUNCE_MS = 120;
const SAVED_ACK_GUARD_MS = 1_500;

function hasZipMagic(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 4) return false;
  const view = new Uint8Array(buffer, 0, 4);
  return view[0] === 0x50 && view[1] === 0x4b && view[2] === 0x03 && view[3] === 0x04;
}

function nextCraftRequestId(): string {
  return `wl-craft-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function toArrayBuffer(raw: unknown): ArrayBuffer {
  if (raw instanceof ArrayBuffer) return raw;
  if (ArrayBuffer.isView(raw)) {
    const view = raw as ArrayBufferView;
    return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer;
  }
  throw new Error("save-failed");
}

function replaceExtension(fileName: string, nextExt: string): string {
  const base = fileName.replace(/\s*\(imported\)(?=\.[^.]+$|$)/i, "").replace(/\.[^.]+$/, "") || "document";
  return `${base}.${nextExt.replace(/^\./, "")}`;
}

function cleanCraftSavedName(rawName: string, fallbackName: string): string {
  const trimmed = rawName.trim();
  if (!trimmed) return fallbackName;
  return trimmed.replace(/\s*\(imported\)(?=\.[^.]+$)/i, "");
}

function resolveTargetOrigin(): string {
  if (typeof window !== "undefined" && window.location?.origin && window.location.origin !== "null") {
    return window.location.origin;
  }
  return "*";
}

export function connectCraftOfficeFrame(
  frame: HTMLIFrameElement,
  options: CraftBridgeOptions,
): Promise<CraftOfficeSession> {
  const {
    app,
    baseUrl = (import.meta as ImportMeta & { env?: { BASE_URL?: string } }).env?.BASE_URL ?? "/",
    language,
    onDirty,
    onRequestSave,
    onExternalSave,
    onFailed,
    onProgress,
    onEscapeFocus,
    onUnexpectedNavigate,
    signal,
    readyTimeoutMs = 90_000,
    requestTimeoutMs = 60_000,
    fontsReadyTimeoutMs = 15_000,
  } = options;
  const meta = CRAFT_OFFICE_APPS[app];
  const src = options.src ?? craftIframeUrl(app, baseUrl, language);

  if (app === "wordcraft") {
    syncWordCraftLanguagePreference(language);
  }

  return new Promise<CraftOfficeSession>((resolve, reject) => {
    let closed = false;
    let settled = false;
    let supportsOpenVerify = false;
    let fontsReady = app === "gridcraft";
    let lastSaveRequestAt = -Infinity;
    let lastOpenedFileName = `document.${meta.track1Format}`;
    let dirtyMutationSeq = 0;
    let pendingSavedAck: { seq: number; timer: ReturnType<typeof setTimeout> } | null = null;
    const inFlightSaveSeqs = new Set<{ seq: number }>();
    const pendingCommands: PendingCraftCommand[] = [];
    const pendingVoidCommands = new Map<string, PendingCraftVoidCommand>();
    const fontsReadyWaiters = new Set<() => void>();

    const clearPendingSavedAck = () => {
      if (pendingSavedAck !== null) {
        clearTimeout(pendingSavedAck.timer);
        pendingSavedAck = null;
      }
    };

    const notifyFontsReady = () => {
      if (fontsReady) return;
      fontsReady = true;
      for (const resolveWaiter of fontsReadyWaiters) {
        resolveWaiter();
      }
      fontsReadyWaiters.clear();
    };

    const waitForFontsReady = (timeoutMs: number): Promise<void> => {
      if (fontsReady || closed) return Promise.resolve();
      return new Promise<void>((resolveWaiter) => {
        const done = () => {
          clearTimeout(timer);
          fontsReadyWaiters.delete(done);
          resolveWaiter();
        };
        const timer = setTimeout(done, timeoutMs);
        (timer as unknown as { unref?: () => void }).unref?.();
        fontsReadyWaiters.add(done);
      });
    };

    const triggerRequestSave = () => {
      if (closed) return;
      const now = Date.now();
      if (now - lastSaveRequestAt < SAVE_REQUEST_DEBOUNCE_MS) return;
      lastSaveRequestAt = now;
      onRequestSave?.();
    };

    const removeGuards = installCraftFrameGuards(
      frame,
      src,
      () => onEscapeFocus?.(),
      onUnexpectedNavigate,
      triggerRequestSave,
    );

    const rejectAllPending = (error: Error) => {
      while (pendingCommands.length > 0) {
        const entry = pendingCommands.shift()!;
        clearTimeout(entry.timer);
        entry.reject(error);
      }
      for (const entry of pendingVoidCommands.values()) {
        clearTimeout(entry.timer);
        entry.reject(error);
      }
      pendingVoidCommands.clear();
    };

    const removePendingById = (requestId: string): PendingCraftCommand | undefined => {
      const idx = pendingCommands.findIndex((item) => item.requestId === requestId);
      if (idx === -1) return undefined;
      const [entry] = pendingCommands.splice(idx, 1);
      clearTimeout(entry.timer);
      return entry;
    };

    const postToFrame = (payload: Record<string, unknown>, transfer?: Transferable[]): boolean => {
      let win: Window | null = null;
      try {
        win = frame.contentWindow;
      } catch {
        win = null;
      }
      if (!win || typeof win.postMessage !== "function") return false;
      const targetOrigin = resolveTargetOrigin();
      if (transfer && transfer.length > 0) {
        win.postMessage(payload, targetOrigin, transfer);
      } else {
        win.postMessage(payload, targetOrigin);
      }
      return true;
    };

    const acknowledgeSaved = (seq: number, dirtyAfterSnapshot = false) => {
      if (closed) return;
      clearPendingSavedAck();
      const timer = setTimeout(() => {
        if (pendingSavedAck && pendingSavedAck.timer === timer) {
          pendingSavedAck = null;
        }
      }, SAVED_ACK_GUARD_MS);
      (timer as unknown as { unref?: () => void }).unref?.();
      pendingSavedAck = { seq, timer };
      postToFrame({
        type: `${app}:saved`,
        ...(dirtyAfterSnapshot ? { dirtyAfterSnapshot: true } : {}),
      });
    };

    let readyTimer: ReturnType<typeof setTimeout> | undefined;
    let stoppedPollTimer: ReturnType<typeof setInterval> | undefined;

    const clearBootTimers = () => {
      if (readyTimer !== undefined) {
        clearTimeout(readyTimer);
        readyTimer = undefined;
      }
      if (stoppedPollTimer !== undefined) {
        clearInterval(stoppedPollTimer);
        stoppedPollTimer = undefined;
      }
    };

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearBootTimers();
      clearPendingSavedAck();
      inFlightSaveSeqs.clear();
      notifyFontsReady();
      if (typeof window !== "undefined") {
        window.removeEventListener("message", onWindowMessage);
      }
      signal?.removeEventListener("abort", onAbort);
      removeGuards();
      rejectAllPending(new Error("office-closed"));
    };

    const onAbort = () => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new DOMException("Cancelled", "AbortError"));
        return;
      }
      cleanup();
    };

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });

    readyTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("office-operation-timeout"));
    }, readyTimeoutMs);
    (readyTimer as unknown as { unref?: () => void }).unref?.();

    stoppedPollTimer = setInterval(() => {
      if (settled || closed) {
        clearBootTimers();
        return;
      }
      try {
        const stopped = frame.contentDocument?.getElementById(`${app}_stopped`);
        if (stopped && stopped.hidden === false) {
          settled = true;
          const detail = stopped.textContent?.trim() || "asset-download-failed";
          cleanup();
          onFailed?.(detail);
          reject(new Error("asset-download-failed"));
        }
      } catch {}
    }, 250);
    (stoppedPollTimer as unknown as { unref?: () => void }).unref?.();

    const enqueueCommand = (
      message: Record<string, unknown>,
      defaultName: string,
    ): Promise<InternalCraftSavePayload> => {
      if (closed) return Promise.reject(new Error("office-closed"));
      const requestId = nextCraftRequestId();
      return new Promise<InternalCraftSavePayload>((resolveCmd, rejectCmd) => {
        const timer = setTimeout(() => {
          removePendingById(requestId);
          rejectCmd(new Error("office-operation-timeout"));
        }, requestTimeoutMs);
        (timer as unknown as { unref?: () => void }).unref?.();
        pendingCommands.push({
          requestId,
          defaultName,
          resolve: resolveCmd,
          reject: rejectCmd,
          timer,
        });
        const posted = postToFrame({ ...message, requestId });
        if (!posted) {
          removePendingById(requestId);
          rejectCmd(new Error("save-failed"));
        }
      });
    };

    const enqueueVoidCommand = (
      message: Record<string, unknown>,
      transfer?: Transferable[],
    ): Promise<void> => {
      if (closed) return Promise.reject(new Error("office-closed"));
      const requestId = nextCraftRequestId();
      return new Promise<void>((resolveCmd, rejectCmd) => {
        const timer = setTimeout(() => {
          pendingVoidCommands.delete(requestId);
          rejectCmd(new Error("office-operation-timeout"));
        }, requestTimeoutMs);
        (timer as unknown as { unref?: () => void }).unref?.();
        pendingVoidCommands.set(requestId, {
          requestId,
          resolve: resolveCmd,
          reject: rejectCmd,
          timer,
        });
        const posted = postToFrame({ ...message, requestId }, transfer);
        if (!posted) {
          clearTimeout(timer);
          pendingVoidCommands.delete(requestId);
          rejectCmd(new Error("office-open-failed"));
        }
      });
    };

    const session: CraftOfficeSession = {
      app,
      src,
      async openFile(file: File) {
        if (closed) throw new Error("office-closed");
        clearPendingSavedAck();
        lastOpenedFileName = file.name || `document.${meta.track1Format}`;
        const rawBytes = await file.arrayBuffer();
        await validateCraftDocumentBytes(lastOpenedFileName, rawBytes, app);
        const bytes = normalizeCraftTextBytesForEngine(rawBytes, app);
        if (closed) throw new Error("office-closed");
        if ((app === "wordcraft" || app === "deckcraft") && supportsOpenVerify && !fontsReady) {
          await waitForFontsReady(fontsReadyTimeoutMs);
          if (closed) throw new Error("office-closed");
        }
        if (supportsOpenVerify) {
          await enqueueVoidCommand(
            { type: "worklazy:craft-open-verify", name: lastOpenedFileName, bytes },
            [bytes],
          );
          return;
        }
        const posted = postToFrame({ type: `${app}:open`, name: lastOpenedFileName, bytes }, [bytes]);
        if (!posted) {
          if (!injectFileDropToCraft(frame, app, file)) {
            throw new Error("office-open-failed");
          }
        }
      },
      async saveBytes(saveOptions?: { format?: string; fileName?: string }) {
        const seqAtStart = dirtyMutationSeq;
        const flightToken = { seq: seqAtStart };
        inFlightSaveSeqs.add(flightToken);
        try {
          const targetFormat = saveOptions?.format
            ? normalizeExtension(saveOptions.format) || meta.track1Format
            : meta.track1Format;
          const baseName = saveOptions?.fileName || lastOpenedFileName;
          const defaultName = replaceExtension(baseName, targetFormat);
          const internalPayload = await enqueueCommand(
            {
              type: "worklazy:craft-save",
              format: targetFormat,
              path: defaultName,
            },
            defaultName,
          );
          await verifySavedCraftOoxmlBytes(app, internalPayload.name, internalPayload.bytes);
          const dirtyAfterSnapshot =
            Boolean(internalPayload.dirtyAfterSnapshot) || dirtyMutationSeq > seqAtStart;
          if (!closed && internalPayload.needsSavedAck) {
            acknowledgeSaved(seqAtStart, dirtyAfterSnapshot);
          }
          lastOpenedFileName = internalPayload.name;
          return {
            name: internalPayload.name,
            bytes: internalPayload.bytes,
            saveAs: internalPayload.saveAs,
            verified: true,
            dirtyAfterSnapshot,
          };
        } finally {
          inFlightSaveSeqs.delete(flightToken);
        }
      },
      async exportPdf(defaultFileName?: string) {
        const defaultName = defaultFileName || replaceExtension(lastOpenedFileName, "pdf");
        const { needsSavedAck: _needsSavedAck, ...payload } = await enqueueCommand(
          { type: "worklazy:craft-export-pdf" },
          defaultName,
        );
        return payload;
      },
      setLanguage(nextLanguage: "ko" | "en") {
        const normalized = nextLanguage === "en" ? "en" : "ko";
        if (app === "gridcraft") {
          if (!closed) postToFrame({ type: "worklazy:craft-set-lang", lang: normalized });
          return { appliedLive: true, requiresReload: false };
        }
        if (app === "wordcraft") {
          syncWordCraftLanguagePreference(normalized);
          return { appliedLive: false, requiresReload: true };
        }
        return { appliedLive: false, requiresReload: false };
      },
      close: cleanup,
    };

    function onWindowMessage(event: MessageEvent) {
      if (closed) return;
      if (event.source !== frame.contentWindow) return;
      if (
        event.origin
        && typeof window !== "undefined"
        && window.location?.origin
        && window.location.origin !== "null"
        && event.origin !== window.location.origin
      ) {
        return;
      }
      const data = event.data as Record<string, unknown> | undefined;
      if (!data || typeof data !== "object" || typeof data.type !== "string") return;

      if (data.type === "worklazy:craft-bridge-ready") {
        if (data.supportsOpenVerify === true) {
          supportsOpenVerify = true;
        }
        return;
      }

      if (data.type === "worklazy:craft-fonts-ready") {
        notifyFontsReady();
        return;
      }

      if (data.type === "worklazy:craft-request-save") {
        triggerRequestSave();
        return;
      }

      if (data.type === "worklazy:craft-progress") {
        if (
          typeof data.loadedBytes === "number"
          && typeof data.totalBytes === "number"
          && data.totalBytes > 0
        ) {
          onProgress?.({ loadedBytes: data.loadedBytes, totalBytes: data.totalBytes });
        }
        return;
      }

      if (data.type === `${app}:ready`) {
        if (!settled) {
          settled = true;
          clearBootTimers();
          resolve(session);
        }
        return;
      }

      if (data.type === "worklazy:craft-edit-activity") {
        if (data.app === undefined || data.app === app) {
          dirtyMutationSeq += 1;
        }
        return;
      }

      if (data.type === `${app}:dirty`) {
        if (typeof data.dirty === "boolean") {
          if (data.dirty) {
            dirtyMutationSeq += 1;
            onDirty(true);
          } else {
            if (pendingSavedAck !== null) {
              const ackSeq = pendingSavedAck.seq;
              clearPendingSavedAck();
              if (dirtyMutationSeq > ackSeq) {
                return;
              }
            }
            for (const token of inFlightSaveSeqs) {
              if (dirtyMutationSeq > token.seq) {
                return;
              }
            }
            onDirty(false);
          }
        }
        return;
      }

      if (data.type === `${app}:failed`) {
        const detail = typeof data.error === "string" && data.error ? data.error : "craft-failed";
        onFailed?.(detail);
        if (!settled) {
          settled = true;
          cleanup();
          reject(new Error(detail));
          return;
        }
        rejectAllPending(new Error(detail));
        return;
      }

      if (data.type === `${app}:save`) {
        let bytes: ArrayBuffer;
        try {
          bytes = toArrayBuffer(data.bytes);
        } catch (err) {
          const head = pendingCommands.shift();
          if (head) {
            clearTimeout(head.timer);
            head.reject(err instanceof Error ? err : new Error("save-failed"));
          }
          return;
        }
        const rawName = typeof data.name === "string" ? data.name : "";
        const saveAs = Boolean(data.saveAs);
        const payloadDirtyAfter = data.dirtyAfterSnapshot === true;
        const head = pendingCommands.shift();
        if (head) {
          clearTimeout(head.timer);
          const resolvedName = cleanCraftSavedName(rawName, head.defaultName);
          if (resolvedName.toLowerCase().endsWith(".pdf")) {
            postToFrame({ type: `${app}:saved` });
            head.resolve({ name: resolvedName, bytes, saveAs });
            return;
          }
          head.resolve({
            name: resolvedName,
            bytes,
            saveAs,
            dirtyAfterSnapshot: payloadDirtyAfter,
            needsSavedAck: true,
          });
          return;
        }
        const seqAtArrival = dirtyMutationSeq;
        const fallbackName = replaceExtension(lastOpenedFileName, meta.track1Format);
        const resolvedName = cleanCraftSavedName(rawName, fallbackName);
        if (resolvedName.toLowerCase().endsWith(".pdf")) {
          postToFrame({ type: `${app}:saved` });
          onExternalSave?.({ name: resolvedName, bytes, saveAs });
          return;
        }
        const flightToken = { seq: seqAtArrival };
        inFlightSaveSeqs.add(flightToken);
        const expectedFormat = meta.track1Format;
        const requestNormalizedSave = () => {
          const normalizedTargetName = replaceExtension(lastOpenedFileName, expectedFormat);
          void session
            .saveBytes({ format: expectedFormat, fileName: normalizedTargetName })
            .then((normalized) => {
              if (closed) return;
              const dirtyAfterSnapshot =
                payloadDirtyAfter
                || Boolean(normalized.dirtyAfterSnapshot)
                || dirtyMutationSeq > seqAtArrival;
              if (pendingSavedAck !== null) {
                pendingSavedAck.seq = Math.min(pendingSavedAck.seq, seqAtArrival);
              } else {
                acknowledgeSaved(seqAtArrival, dirtyAfterSnapshot);
              }
              lastOpenedFileName = normalized.name;
              onExternalSave?.({
                name: normalized.name,
                bytes: normalized.bytes,
                saveAs,
                verified: true,
                dirtyAfterSnapshot,
              });
            })
            .catch((err) => {
              if (closed) return;
              const code =
                err instanceof Error && err.message === "office-save-verification-failed"
                  ? "office-save-verification-failed"
                  : "save-failed";
              onFailed?.(code);
            })
            .finally(() => {
              inFlightSaveSeqs.delete(flightToken);
            });
        };
        if (normalizeExtension(resolvedName) === expectedFormat && hasZipMagic(bytes)) {
          void verifySavedCraftOoxmlBytes(app, resolvedName, bytes)
            .then(() => {
              inFlightSaveSeqs.delete(flightToken);
              if (closed) return;
              const dirtyAfterSnapshot = payloadDirtyAfter || dirtyMutationSeq > seqAtArrival;
              acknowledgeSaved(seqAtArrival, dirtyAfterSnapshot);
              lastOpenedFileName = resolvedName;
              onExternalSave?.({
                name: resolvedName,
                bytes,
                saveAs,
                verified: true,
                dirtyAfterSnapshot,
              });
            })
            .catch(() => {
              if (closed) {
                inFlightSaveSeqs.delete(flightToken);
                return;
              }
              requestNormalizedSave();
            });
          return;
        }
        requestNormalizedSave();
        return;
      }

      if (data.type === "worklazy:craft-command-result" && typeof data.requestId === "string") {
        const pendingVoid = pendingVoidCommands.get(data.requestId);
        if (pendingVoid) {
          clearTimeout(pendingVoid.timer);
          pendingVoidCommands.delete(data.requestId);
          if (data.ok === true) {
            pendingVoid.resolve();
          } else {
            const reason = typeof data.error === "string" && data.error ? data.error : "office-open-failed";
            pendingVoid.reject(new Error(reason));
          }
          return;
        }
        const pending = removePendingById(data.requestId);
        if (!pending) return;
        if (data.ok === true && data.bytes !== undefined) {
          try {
            const bytes = toArrayBuffer(data.bytes);
            const rawName = typeof data.name === "string" ? data.name : "";
            const resolvedName = cleanCraftSavedName(rawName, pending.defaultName);
            pending.resolve({
              name: resolvedName,
              bytes,
              saveAs: false,
              dirtyAfterSnapshot: data.dirtyAfterSnapshot === true,
              needsSavedAck: false,
            });
          } catch (err) {
            pending.reject(err instanceof Error ? err : new Error("save-failed"));
          }
          return;
        }
        const reason = typeof data.error === "string" && data.error ? data.error : "save-failed";
        pending.reject(new Error(reason));
      }
    }

    if (typeof window !== "undefined") {
      window.addEventListener("message", onWindowMessage);
    }

    void ensureVendorCoiServiceWorker(baseUrl, src).then(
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
