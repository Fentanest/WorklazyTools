import { withSiteBasePath } from "../../app/siteBasePath.ts";

export const PHOTOCRAFT_IFRAME_PATH = "/vendor/photocraft/0.25.0/";
export const PHOTOCRAFT_META_CSP = "connect-src 'self' blob: data:; img-src 'self' blob: data:; media-src 'self' blob: data:; font-src 'self' blob: data:; frame-src 'none'; form-action 'none'";
const PHOTOCRAFT_CSP_META_MARKER = "photocraft-runtime-csp";
const PHOTOCRAFT_DOWNLOAD_FAILURE = /couldn['’]?t be downloaded|failed to download|could not download|unable to download|download failed/i;
const PHOTOCRAFT_PREFERENCES_KEY = "photocraft.preferences";
const PHOTOCRAFT_PRESETS_DATABASE = "photocraft.presets";
const GUARDED_OPEN_MARKER = "worklazyPhotoCraftOpenGuard";
type GuardedWindowOpen = Window["open"] & { [GUARDED_OPEN_MARKER]?: boolean };

export type PhotoCraftStorageClearStatus = "ok" | "blocked" | "error";
export interface PhotoCraftStorageClearResult {
  status: PhotoCraftStorageClearStatus;
}

export function photocraftIframeUrl(baseUrl: string): string {
  return withSiteBasePath(PHOTOCRAFT_IFRAME_PATH, baseUrl);
}

export function isAllowedPhotoCraftPath(pathname: string, expectedPath: string): boolean {
  const actual = pathnameOf(pathname);
  const expected = pathnameOf(expectedPath);
  const folder = expected.endsWith("/") ? expected.slice(0, -1) : expected;
  return actual === `${folder}/` || actual === `${folder}/index.html`;
}

function pathnameOf(value: string): string {
  try {
    return new URL(value, "http://local.invalid").pathname;
  } catch {
    return value;
  }
}

export function injectPhotoCraftMetaCsp(doc: Document): void {
  if (doc.querySelector(`meta[data-photocraft-csp="${PHOTOCRAFT_CSP_META_MARKER}"]`)) return;
  const meta = doc.createElement("meta");
  meta.setAttribute("http-equiv", "Content-Security-Policy");
  meta.setAttribute("content", PHOTOCRAFT_META_CSP);
  meta.setAttribute("data-photocraft-csp", PHOTOCRAFT_CSP_META_MARKER);
  const target = doc.head ?? doc.documentElement;
  if (target) target.appendChild(meta);
}

export function withSafeOpenerFeatures(features?: string): string {
  const tokens = (features ?? "").split(",").map((token) => token.trim()).filter(Boolean);
  const lower = tokens.map((token) => token.toLowerCase());
  if (!lower.includes("noopener")) tokens.push("noopener");
  if (!lower.includes("noreferrer")) tokens.push("noreferrer");
  return tokens.join(",");
}

function guardWindowOpen(win: Window): void {
  let originalOpen: Window["open"];
  try {
    originalOpen = win.open;
  } catch {
    return;
  }
  if (typeof originalOpen !== "function" || (originalOpen as GuardedWindowOpen)[GUARDED_OPEN_MARKER]) return;
  const guardedOpen = function (this: Window, ...args: Parameters<Window["open"]>) {
    const rawUrl = args[0];
    const href = typeof rawUrl === "string" ? rawUrl : rawUrl instanceof URL ? rawUrl.href : rawUrl ? String(rawUrl) : "";
    if (!href) return Reflect.apply(originalOpen, win, args);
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

function attachDocumentGuard(win: Window, doc: Document, onEscapeFocus: () => void): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    const primary = event.altKey && event.shiftKey && (event.code === "KeyH" || event.key === "H" || event.key === "h");
    const secondary = event.ctrlKey && (event.key === "F6" || event.code === "F6");
    if (!primary && !secondary) return;
    event.preventDefault();
    onEscapeFocus();
  };
  doc.addEventListener("keydown", onKeyDown, true);
  guardWindowOpen(win);
  try {
    injectPhotoCraftMetaCsp(doc);
  } catch {
    // A document that cannot accept a meta element still keeps the host key and path guards.
  }
  return () => doc.removeEventListener("keydown", onKeyDown, true);
}

export function installPhotoCraftFrameGuards(
  iframe: HTMLIFrameElement,
  expectedPath: string,
  onEscapeFocus: () => void,
  onUnexpectedNavigate?: (href: string) => void,
): () => void {
  let detachDocument: (() => void) | undefined;

  const recoverEscape = () => {
    try {
      const win = iframe.contentWindow;
      if (win) win.location.replace(expectedPath);
      else iframe.src = expectedPath;
    } catch {
      iframe.src = expectedPath;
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
      href = win.location.href;
      pathname = win.location.pathname;
    } catch {
      if (!fromLoad) return;
      onUnexpectedNavigate?.("cross-origin");
      recoverEscape();
      return;
    }
    if (!fromLoad && href === "about:blank") return;
    if (!isAllowedPhotoCraftPath(pathname, expectedPath)) {
      onUnexpectedNavigate?.(href);
      recoverEscape();
      return;
    }
    detachDocument = attachDocumentGuard(win, doc, onEscapeFocus);
  };

  const onLoad = () => syncDocument(true);
  iframe.addEventListener("load", onLoad);
  syncDocument(false);

  return () => {
    iframe.removeEventListener("load", onLoad);
    detachDocument?.();
    detachDocument = undefined;
  };
}

export interface PhotoCraftBootHandlers {
  onReady: () => void;
  onError: (detail: string) => void;
  signal?: AbortSignal;
}

export function observePhotoCraftBoot(
  iframe: HTMLIFrameElement,
  handlers: PhotoCraftBootHandlers,
): () => void {
  let done = false;
  let observer: MutationObserver | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let observedDoc: Document | undefined;

  const teardown = () => {
    observer?.disconnect();
    observer = undefined;
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
    handlers.signal?.removeEventListener("abort", onAbort);
  };

  const finish = (callback: () => void) => {
    if (done) return;
    done = true;
    teardown();
    callback();
  };

  const onAbort = () => {
    if (done) return;
    done = true;
    teardown();
  };

  const check = () => {
    if (done) return;
    let doc: Document | null = null;
    try {
      doc = iframe.contentDocument;
    } catch {
      doc = null;
    }
    if (!doc) return;
    if (doc !== observedDoc) {
      observer?.disconnect();
      observer = undefined;
      observedDoc = doc;
      const target = doc.documentElement ?? doc;
      if (target && typeof MutationObserver !== "undefined") {
        observer = new MutationObserver(poll);
        observer.observe(target, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["hidden"],
          characterData: true,
        });
      }
    }
    const stopped = doc.getElementById("photocraft_stopped");
    if (stopped && stopped.hidden === false) {
      const detail = doc.getElementById("photocraft_stopped_detail")?.textContent?.trim() || "photocraft stopped";
      finish(() => handlers.onError(detail));
      return;
    }
    const loading = doc.getElementById("photocraft_loading");
    if (loading) {
      const text = loading.textContent?.trim() ?? "";
      if (PHOTOCRAFT_DOWNLOAD_FAILURE.test(text)) {
        finish(() => handlers.onError(text || "download failed"));
        return;
      }
    }
    const ready = !loading
      && Boolean(doc.getElementById("photocraft_canvas"))
      && stopped?.hidden !== false;
    if (ready) finish(handlers.onReady);
  };

  const poll = () => {
    check();
  };

  if (handlers.signal?.aborted) return () => {};
  handlers.signal?.addEventListener("abort", onAbort, { once: true });
  check();
  if (!done) timer = setInterval(poll, 150);
  return () => {
    if (done) return;
    done = true;
    teardown();
  };
}

export function injectFileDropToPhotoCraft(iframe: HTMLIFrameElement, file: File): boolean {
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
    const canvas = win.document?.getElementById("photocraft_canvas");
    if (!canvas) return false;
    const dataTransfer = new DataTransferCtor();
    dataTransfer.items.add(file);
    for (const type of ["dragenter", "dragover", "drop"]) {
      const event = new DragEventCtor(type, {
        bubbles: true,
        cancelable: true,
        dataTransfer,
        clientX: 16,
        clientY: 16,
      });
      canvas.dispatchEvent(event);
    }
    return true;
  } catch {
    return false;
  }
}

export function isPhotoCraftMobileOrTouchViewport(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(max-width: 820px)").matches
    || window.matchMedia("(pointer: coarse)").matches;
}

export function clearPhotoCraftBrowserStorage(): Promise<PhotoCraftStorageClearResult> {
  return new Promise((resolve) => {
    let settled = false;
    let preferencesFailed = false;
    const finish = (status: PhotoCraftStorageClearStatus) => {
      if (settled) return;
      settled = true;
      resolve({ status });
    };
    try {
      if (typeof localStorage === "undefined") preferencesFailed = true;
      else localStorage.removeItem(PHOTOCRAFT_PREFERENCES_KEY);
    } catch {
      preferencesFailed = true;
    }
    if (typeof indexedDB === "undefined") {
      finish(preferencesFailed ? "error" : "ok");
      return;
    }
    try {
      const request = indexedDB.deleteDatabase(PHOTOCRAFT_PRESETS_DATABASE);
      request.onsuccess = () => finish(preferencesFailed ? "error" : "ok");
      request.onblocked = () => finish("blocked");
      request.onerror = () => finish("error");
    } catch {
      finish("error");
    }
  });
}
