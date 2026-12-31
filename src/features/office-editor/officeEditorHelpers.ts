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
  | "office-encrypted"
  | "save-failed"
  | "office-save-verification-failed"
  | "pdf-failed"
  | "unknown";

export const OFFICE_ACCEPT = ".docx,.doc,.odt,.rtf,.xlsx,.csv,.xls,.xlsb,.ods,.pptx,.ppt,.potx,.ppsx";
export const OFFICE_EXTENSIONS = new Set([
  "docx",
  "doc",
  "odt",
  "rtf",
  "xlsx",
  "csv",
  "xls",
  "xlsb",
  "ods",
  "pptx",
  "ppt",
  "potx",
  "ppsx",
]);

export function isSupportedOfficeFile(file: File) {
  return OFFICE_EXTENSIONS.has(file.name.split(".").pop()?.toLowerCase() ?? "");
}

export function unsupportedOdpMessage(language: "ko" | "en"): string {
  return language === "en"
    ? ".odp (OpenDocument Presentation) files are not supported. Convert the file to PPTX or PPT first."
    : ".odp(OpenDocument 프레젠테이션) 형식은 지원하지 않습니다. PPTX 또는 PPT 형식으로 변환한 뒤 열어 주세요.";
}

export function unsupportedOfficeFileMessage(file: File | undefined, language: "ko" | "en"): string {
  const ext = file?.name?.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "odp") return unsupportedOdpMessage(language);
  return language === "en"
    ? "Choose one DOCX, DOC, ODT, RTF, XLSX, CSV, XLS, XLSB, ODS, PPTX, PPT, POTX or PPSX file."
    : "DOCX, DOC, ODT, RTF, XLSX, CSV, XLS, XLSB, ODS, PPTX, PPT, POTX 또는 PPSX 파일 한 개를 선택해 주세요.";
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
  if (code === "office-encrypted") return "office-encrypted";
  if (code === "save-failed") return "save-failed";
  if (code === "office-save-verification-failed") return "office-save-verification-failed";
  if (["convert-failed", "unsupported-office-format", "office-convert-verification-failed", "pdf-failed"].includes(code)) return "pdf-failed";
  return "unknown";
}
