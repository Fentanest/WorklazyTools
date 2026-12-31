// Shared intake contract. Keep this module independent of feature/page code.
export interface HandoffReceiverDefinition {
  paths: readonly string[]; extensions: readonly string[]; max: number;
  kind: "inspection" | "selection";
  // Future text receivers must opt in; the existing eight remain file-only.
  payload?: "text";
}
const spreadsheets = ["xlsx", "xlsm", "xls", "xlsb", "csv"];
const images = ["jpg", "jpeg", "png", "webp"];
export const fileAccepts = {
  "hwp-editor": { paths: ["/tools/hwp-editor"], extensions: ["hwp", "hwpx", "hml"], max: 1, kind: "inspection" },
  "office-editor": { paths: ["/tools/office-editor", "/tools/office-editor/app"], extensions: ["docx", "doc", "odt", "rtf", "xlsx", "csv", "xls", "xlsb", "ods", "pptx", "ppt", "potx", "ppsx"], max: 1, kind: "inspection" },
  "excel-compare": { paths: ["/tools/excel-compare"], extensions: spreadsheets, max: 2, kind: "inspection" },
  "pdf-compare": { paths: ["/tools/pdf-compare"], extensions: ["pdf"], max: 2, kind: "inspection" },
  "image-compare": { paths: ["/tools/image-compare"], extensions: images, max: 2, kind: "inspection" },
  "document-compare": { paths: ["/tools/document-compare"], extensions: ["docx", "doc", "hwp", "hwpx"], max: 2, kind: "inspection" },
  "pre-send-check": { paths: ["/tools/pre-send-check"], extensions: ["hwpx", "hwp", "docx", "doc"], max: 2, kind: "inspection" },
  "table-extractor": { paths: ["/tools/table-extractor"], extensions: ["hwpx", "hwp", "docx", "doc", "pdf"], max: 1, kind: "inspection" },
  "document-compressor": { paths: ["/tools/document-compressor"], extensions: ["docx", "pptx", "xlsx", "hwpx", "pdf"], max: 1, kind: "inspection" },
  "excel-cleaner": { paths: ["/tools/excel-cleaner"], extensions: spreadsheets, max: 50, kind: "inspection" },
  "excel-merger": { paths: ["/tools/excel-merger"], extensions: spreadsheets, max: 50, kind: "inspection" },
  "excel-lookup": { paths: ["/tools/excel-lookup"], extensions: spreadsheets, max: 2, kind: "inspection" },
  "document-generator": { paths: ["/tools/document-generator"], extensions: ["docx", "hwpx", "xlsx", "csv"], max: 50, kind: "inspection" },
  "image-privacy": { paths: ["/tools/image-privacy"], extensions: images, max: 50, kind: "selection" },
  "pdf-organize": { paths: ["/tools/pdf-editor", "/tools/pdf-editor/merge"], extensions: ["pdf"], max: 50, kind: "inspection" },
  "pdf-finish": { paths: ["/tools/pdf-editor/watermark"], extensions: ["pdf"], max: 50, kind: "inspection" },
  "image-edit": { paths: ["/tools/image-studio", "/tools/image-studio/resize", "/tools/image-studio/mosaic", "/tools/image-studio/watermark"], extensions: images, max: 1, kind: "inspection" },
  "photo-editor": { paths: ["/tools/photo-editor", "/tools/photo-editor/app"], extensions: ["jpg", "jpeg", "png", "webp", "psd"], max: 1, kind: "inspection" },
  "image-batch": { paths: ["/tools/image-studio"], extensions: images, max: 50, kind: "selection" },
  "image-to-pdf": { paths: ["/tools/pdf-converter/image-to-pdf"], extensions: images, max: 50, kind: "inspection" },
  "pdf-to-image": { paths: ["/tools/pdf-converter/pdf-to-image"], extensions: ["pdf"], max: 1, kind: "inspection" },
  "pdf-to-document": { paths: ["/tools/pdf-converter/pdf-to-document"], extensions: ["pdf"], max: 1, kind: "inspection" },
  "text-tools": { paths: ["/tools/text-tools"], extensions: ["txt", "md", "log"], max: 1, kind: "inspection" },
  "text-merger": { paths: ["/tools/text-tools"], extensions: ["txt", "md", "log", "csv", "json", "sql"], max: 50, kind: "selection" },
  "text-compare": { paths: ["/tools/text-compare"], extensions: ["txt", "md", "log", "json", "sql", "xml", "yaml", "yml"], max: 2, kind: "inspection" },
  "text-formatter": { paths: ["/tools/text-formatter"], extensions: ["json", "sql", "xml", "yaml", "yml"], max: 1, kind: "inspection" },
  "data-converter": { paths: ["/tools/data-converter"], extensions: ["json", "csv", "html", "htm"], max: 1, kind: "inspection" },
  "audio-studio": { paths: ["/tools/audio-studio"], extensions: ["mp3", "wav", "m4a", "flac", "ogg", "aac"], max: 1, kind: "inspection" },
  "video-studio": { paths: ["/tools/video-studio", "/tools/video-studio/trim", "/tools/video-studio/merge", "/tools/video-studio/extract-audio"], extensions: ["mp4", "mov", "m4v", "webm", "mkv", "avi"], max: 50, kind: "selection" },
  "folder-compare": { paths: ["/tools/folder-compare"], extensions: ["zip"], max: 2, kind: "inspection" },
  "document-markdown": { paths: ["/tools/document-markdown"], extensions: ["pdf", "docx", "xlsx", "xls", "pptx", "hwp", "hwpx"], max: 20, kind: "selection" },
  "text-tools-text": { paths: ["/tools/text-tools"], extensions: [], max: 1, kind: "selection", payload: "text" },
  "text-compare-text": { paths: ["/tools/text-compare"], extensions: [], max: 1, kind: "selection", payload: "text" },
} as const satisfies Record<string, HandoffReceiverDefinition>;
export type ReceiverId = keyof typeof fileAccepts;
export function acceptsFile(receiverId: ReceiverId, file: File): boolean {
  return (fileAccepts[receiverId].extensions as readonly string[]).includes(file.name.split(".").pop()?.toLowerCase() ?? "");
}

// Persistent targets stay separate: adding them must not opt memory senders in.
export const isolatedFileAccepts = {
  "document-redactor": { path: "/tools/document-redactor", extensions: ["pdf", "jpg", "jpeg", "png", "webp"], max: 20 },
  "document-to-pdf": { path: "/tools/pdf-converter/document-to-pdf", extensions: ["hwp", "hwpx", "doc", "docx", "xls", "xlsx", "ppt", "pptx"], max: 20 },
  "xls-preserve": { path: "/tools/excel-merger/xls-preserve", extensions: spreadsheets, max: 20 },
} as const;
export type IsolatedReceiverId = keyof typeof isolatedFileAccepts;
