export type EditorState =
  | "idle"
  | "downloading"
  | "preparing"
  | "ready"
  | "opening"
  | "editing"
  | "saving"
  | "error";

export type OfficeErrorKind =
  | "abort"
  | "insecure-context"
  | "isolation-required"
  | "cache-unavailable"
  | "asset-download-failed"
  | "office-operation-timeout"
  | "save-failed"
  | "office-save-verification-failed"
  | "pdf-failed"
  | "unknown";

export const OFFICE_ACCEPT = ".docx,.doc,.odt,.xlsx,.csv,.xls,.ods,.pptx,.ppt,.odp";
export const OFFICE_EXTENSIONS = new Set([
  "docx",
  "doc",
  "odt",
  "xlsx",
  "csv",
  "xls",
  "ods",
  "pptx",
  "ppt",
  "odp",
]);

export function isSupportedOfficeFile(file: File) {
  return OFFICE_EXTENSIONS.has(file.name.split(".").pop()?.toLowerCase() ?? "");
}

export function formatOfficeBytes(bytes: number) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function computeAssetDownloadPercent(loaded: number, total: number) {
  return Math.max(2, Math.min(80, Math.round((loaded / Math.max(1, total)) * 80)));
}

export function isOfficeDropDisabled(state: EditorState, runtimeTainted: boolean, hasRuntime: boolean) {
  return state === "opening" ||
    state === "saving" ||
    (state === "error" && runtimeTainted && !hasRuntime);
}

export function isOfficeFocusMode(state: EditorState) {
  return state === "editing" || state === "saving";
}

export function classifyOfficeError(reason: unknown): OfficeErrorKind {
  if (reason instanceof DOMException && reason.name === "AbortError") return "abort";
  const code = reason instanceof Error ? reason.message : String(reason);
  if (code === "insecure-context") return "insecure-context";
  if (code === "isolation-required") return "isolation-required";
  if (code === "cache-unavailable") return "cache-unavailable";
  if (code === "asset-download-failed") return "asset-download-failed";
  if (code === "office-operation-timeout") return "office-operation-timeout";
  if (code === "save-failed") return "save-failed";
  if (code === "office-save-verification-failed") return "office-save-verification-failed";
  if (["convert-failed", "unsupported-office-format", "office-convert-verification-failed"].includes(code)) return "pdf-failed";
  return "unknown";
}
