import { BentoConvertError, BentoOfficeLoader, type BentoProgressDetail } from "./bentoOfficeLoader";

interface Session {
  loader: BentoOfficeLoader;
  activeId: string | undefined;
  abortActive: (() => void) | undefined;
  idleTimer: number | undefined;
}

export interface OfficeProgressDetail {
  loaded?: number;
  total?: number;
  phase?: "downloading" | "initializing" | "converting";
  fileNumber?: number;
  fileCount?: number;
}

let session: Session | undefined;
let queue = Promise.resolve();
const ASSET_BASE = new URL("vendor/libreoffice-converter/2.3.1/", new URL(import.meta.env.BASE_URL, location.origin)).href;

function createSession(): Session {
  return {
    loader: new BentoOfficeLoader(ASSET_BASE, () => {}),
    activeId: undefined,
    abortActive: undefined,
    idleTimer: undefined,
  };
}

function disposeSession(current: Session) {
  if (session === current) session = undefined;
  if (current.idleTimer !== undefined) clearTimeout(current.idleTimer);
  current.loader.dispose();
}

/** End a batch and terminate the owned Bento worker without waiting for destroy(). */
export function releaseOfficePdfSession() {
  session?.abortActive?.();
  if (session) disposeSession(session);
}

/** True when an initialized conversion session can be reused without another download. */
export function hasActiveOfficeSession() {
  return Boolean(session && session.activeId === undefined);
}

function waitForTurn(previous: Promise<void>, signal: AbortSignal) {
  if (signal.aborted) return Promise.reject(new DOMException("Cancelled", "AbortError"));
  return new Promise<void>((resolve, reject) => {
    const abort = () => { signal.removeEventListener("abort", abort); reject(new DOMException("Cancelled", "AbortError")); };
    signal.addEventListener("abort", abort, { once: true });
    previous.then(() => { signal.removeEventListener("abort", abort); resolve(); }, reject);
  });
}

function isAbortError(reason: unknown): boolean {
  return typeof reason === "object" && reason !== null && (reason as { name?: unknown }).name === "AbortError";
}

function isRecoverable(reason: unknown): boolean {
  return typeof reason === "object" && reason !== null && (reason as { recoverable?: unknown }).recoverable === true;
}

function toOfficeDetail(detail: BentoProgressDetail | undefined): OfficeProgressDetail | undefined {
  if (!detail) return undefined;
  return {
    phase: detail.phase,
    loaded: detail.loaded,
    total: detail.total,
    fileNumber: detail.fileNumber,
    fileCount: detail.fileCount,
  };
}

async function convertOffice(
  file: File,
  signal: AbortSignal,
  outputFormat: "pdf" | "xlsx",
  progress: (value: number, detail?: OfficeProgressDetail) => void,
) {
  if (!crossOriginIsolated || typeof SharedArrayBuffer === "undefined") throw new Error("isolation-required");
  const extension = file.name.split(".").at(-1)?.toLowerCase() ?? "";
  if (!["doc", "docx", "xls", "xlsx", "ppt", "pptx"].includes(extension)) throw new Error("unsupported-office-format");
  if (outputFormat === "xlsx") {
    if (extension !== "xls") throw new Error("unsupported-office-format");
  } else {
    const header = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    const compound = header[0] === 0xd0 && header[1] === 0xcf && header[2] === 0x11 && header[3] === 0xe0;
    const zip = header[0] === 0x50 && header[1] === 0x4b && header[2] === 0x03 && header[3] === 0x04;
    if (["docx", "xlsx", "pptx"].includes(extension)) {
      if (compound) throw new Error("encrypted-document");
      if (!zip) throw new Error("invalid-office-file");
    }
  }
  const previous = queue;
  let release!: () => void;
  queue = new Promise<void>(resolve => { release = resolve; });
  try {
    await waitForTurn(previous, signal);
    signal.throwIfAborted();
    const current = session ?? (session = createSession());
    if (current.idleTimer !== undefined) clearTimeout(current.idleTimer);
    const operationId = crypto.randomUUID();
    current.activeId = operationId;
    return await new Promise<{ bytes: Uint8Array; fileName: string }>((resolve, reject) => {
      let settled = false;
      let convertTimeout: number | undefined;
      const createTimeoutError = () => (typeof BentoConvertError === "function"
        ? new BentoConvertError("office-operation-timeout", false)
        : Object.assign(new Error("office-operation-timeout"), { name: "BentoConvertError", recoverable: false }));
      const finish = (error?: Error, output?: { bytes: Uint8Array; fileName: string }, reset = false) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (convertTimeout !== undefined) clearTimeout(convertTimeout);
        signal.removeEventListener("abort", abort);
        current.activeId = undefined;
        current.abortActive = undefined;
        if (reset) disposeSession(current);
        else current.idleTimer = window.setTimeout(() => { if (session === current) disposeSession(current); }, 30_000);
        if (error) reject(error); else resolve(output!);
      };
      const abort = () => finish(new DOMException("Cancelled", "AbortError"), undefined, true);
      current.abortActive = abort;
      const timeout = window.setTimeout(() => finish(createTimeoutError(), undefined, true), 180_000);
      current.loader.setProgress((value, detail) => {
        if (!settled && session === current && current.activeId === operationId) progress(value, toOfficeDetail(detail));
      });
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) { abort(); return; }
      void (async () => {
        try {
          await current.loader.initialize();
          if (settled || session !== current) return;
          progress(91, { phase: "converting" });
          if (settled || session !== current) return;
          convertTimeout = window.setTimeout(() => finish(createTimeoutError(), undefined, true), 30_000);
          const bytes = await current.loader.convert(file, outputFormat);
          if (convertTimeout !== undefined) {
            clearTimeout(convertTimeout);
            convertTimeout = undefined;
          }
          if (settled || session !== current) return;
          progress(100, { phase: "converting" });
          finish(undefined, { bytes, fileName: file.name.replace(/\.[^.]+$/, "") + `.${outputFormat}` });
        } catch (reason) {
          const error = reason instanceof Error
            ? reason
            : isAbortError(reason) ? new DOMException("Cancelled", "AbortError") : new Error("conversion-failed");
          const keepSession = outputFormat === "xlsx"
            && isRecoverable(error)
            && !isAbortError(error)
            && error.message !== "office-operation-timeout";
          finish(error, undefined, !keepSession);
        }
      })();
    });
  } finally { void previous.then(release); }
}

/** Serial conversion over one browser Worker; the caller owns the download. */
export async function convertOfficePdf(file: File, signal: AbortSignal, progress: (value: number) => void) {
  return convertOffice(file, signal, "pdf", value => progress(value));
}

/** Convert a legacy .xls workbook (OLE or SpreadsheetML) to .xlsx without dropping the live worker on file errors. */
export async function convertOfficeXlsx(
  file: File,
  signal: AbortSignal,
  progress: (value: number, detail?: OfficeProgressDetail) => void,
) {
  return convertOffice(file, signal, "xlsx", progress);
}
