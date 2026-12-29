import { fileAccepts, isolatedFileAccepts, type IsolatedReceiverId, type ReceiverId } from "./fileAccepts.ts";

export type FileKind = "spreadsheet" | "pdf" | "image" | "office" | "video" | "text" | "code" | "audio" | "archive" | "other";
export interface IntakeCandidate { receiverId: ReceiverId | IsolatedReceiverId | "office"; entryPath: string; files: File[]; roles?: ("template" | "data" | "before" | "after")[]; tab?: "edit" | "batch" }
export interface IntakeGroup { kind: FileKind | "mailmerge"; files: File[]; candidates: IntakeCandidate[]; hint?: "excel" | "data" | "pdf" | "image" | "template" }
export interface FileIntake { groups: IntakeGroup[]; count: number; tooMany: boolean; mixed: boolean }
const sheets = fileAccepts["excel-cleaner"].extensions as readonly string[];
const images = fileAccepts["image-batch"].extensions as readonly string[];
const textFiles = fileAccepts["text-tools"].extensions as readonly string[];
const formattedCodeFiles = fileAccepts["text-formatter"].extensions as readonly string[];
const codeFiles = (fileAccepts["text-compare"].extensions as readonly string[]).filter(ext => !textFiles.includes(ext));
const audioFiles = fileAccepts["audio-studio"].extensions as readonly string[];
const videoFiles = fileAccepts["video-studio"].extensions as readonly string[];
const zipFiles = fileAccepts["folder-compare"].extensions as readonly string[];
const preSendFiles = fileAccepts["pre-send-check"].extensions as readonly string[];
const tableExtractorFiles = fileAccepts["table-extractor"].extensions as readonly string[];
const compressorFiles = fileAccepts["document-compressor"].extensions as readonly string[];
const office = ["docx", "doc", "odt", "pptx", "ppt", "odp", "ods", "xlsx", "xls"];
const extension = (file: File) => file.name.includes(".") ? file.name.split(".").pop()!.toLowerCase() : "";
const documentFamily = (ext: string) => ext === "hwp" || ext === "hwpx" ? "hangul" : ext === "docx" || ext === "doc" ? "word" : "";

export async function classifyFile(file: File): Promise<{ file: File; kind: FileKind }> {
  let ext = extension(file);
  if (!ext || ext === "psd") {
    const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    const ascii = (start: number, end: number) => String.fromCharCode(...bytes.slice(start, end));
    if (ext === "psd" || ascii(0, 4) === "8BPS") {
      if (!ext) {
        ext = "psd";
        file = new File([file], `${file.name}.psd`, { type: file.type, lastModified: file.lastModified });
      }
    } else if (!ext) {
      if (ascii(0, 4) === "%PDF") ext = "pdf";
      else if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) ext = "jpg";
      else if ([137,80,78,71,13,10,26,10].every((value, index) => bytes[index] === value)) ext = "png";
      else if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") ext = "webp";
      // Receivers intentionally share an extension contract. Add the sniffed
      // suffix locally so preflight and the existing tool parser agree.
      if (ext) file = new File([file], `${file.name}.${ext}`, { type: file.type, lastModified: file.lastModified });
    }
  }
  const kind = sheets.includes(ext) ? "spreadsheet" : ext === "pdf" ? "pdf" : ext === "psd" || images.includes(ext) ? "image"
    : [...office, ...fileAccepts["document-compare"].extensions, ...fileAccepts["hwp-editor"].extensions].includes(ext) ? "office"
    : textFiles.includes(ext) ? "text" : codeFiles.includes(ext) ? "code" : audioFiles.includes(ext) ? "audio" : zipFiles.includes(ext) ? "archive"
    : videoFiles.includes(ext) || /^(mpeg|mpg|ogv)$/.test(ext) ? "video" : "other";
  return { file, kind };
}
function candidate(receiverId: ReceiverId, files: File[], extra: Partial<IntakeCandidate> = {}): IntakeCandidate {
  return { receiverId, entryPath: fileAccepts[receiverId].paths[0], files, ...extra };
}
function group(kind: FileKind, files: File[]): IntakeGroup {
  const first = files[0];
  const candidates: IntakeCandidate[] = [];
  let hint: IntakeGroup["hint"];
  if (kind === "spreadsheet") {
    candidates.push(candidate(files.length === 1 ? "excel-cleaner" : "excel-merger", files));
    if (files.length > 1 || extension(first) === "csv") candidates.push(candidate(files.length === 1 ? "excel-merger" : "excel-cleaner", files));
    else if (office.includes(extension(first))) candidates.push({ receiverId: "office", entryPath: "/tools/office-editor/app", files });
    if (files.length === 1 && compressorFiles.includes(extension(first))) candidates.push(candidate("document-compressor", files));
    hint = files.every(file => ["xlsx", "csv"].includes(extension(file))) ? "data" : "excel";
  } else if (kind === "pdf") {
    candidates.push(candidate("pdf-organize", files, { entryPath: files.length === 1 ? "/tools/pdf-editor" : "/tools/pdf-editor/merge" }), candidate("pdf-finish", files));
    if (files.length === 1) {
      candidates.push(
        candidate("pdf-to-image", files, { entryPath: "/tools/pdf-converter/pdf-to-image" }),
        candidate("pdf-to-document", files, { entryPath: "/tools/pdf-converter/pdf-to-document" }),
        candidate("document-markdown", files),
        candidate("document-compressor", files),
      );
      hint = "pdf";
    }
  } else if (kind === "text") {
    if (files.length === 1) candidates.push(candidate("text-tools", files));
    else if (files.length === 2) {
      candidates.push(candidate("text-compare", files, { roles: ["before", "after"] }), candidate("text-merger", files));
    } else if (files.length <= fileAccepts["text-merger"].max) candidates.push(candidate("text-merger", files));
  } else if (kind === "code") {
    if (files.length === 1) {
      if (formattedCodeFiles.includes(extension(first))) candidates.push(candidate("text-formatter", files));
      if (extension(first) === "json") candidates.push(candidate("data-converter", files));
    } else if (files.length === 2) candidates.push(candidate("text-compare", files, { roles: ["before", "after"] }));
  } else if (kind === "audio") {
    if (files.length === 1) candidates.push(candidate("audio-studio", files));
  } else if (kind === "archive") {
    if (files.length === 2) candidates.push(candidate("folder-compare", files, { roles: ["before", "after"] }));
  } else if (kind === "video") {
    if (files.every(file => videoFiles.includes(extension(file)))) candidates.push(candidate("video-studio", files));
  } else if (kind === "image") {
    const firstExt = extension(first);
    if (files.length === 1 && firstExt === "psd") {
      candidates.push(candidate("photo-editor", files, { entryPath: "/tools/photo-editor/app" }));
      hint = "image";
    } else if (files.length === 1) {
      candidates.push(
        candidate("image-edit", files, { tab: "edit" }),
        candidate("photo-editor", files, { entryPath: "/tools/photo-editor/app" }),
        candidate("image-privacy", files),
        candidate("image-batch", files, { tab: "batch" }),
      );
      hint = "image";
    } else if (files.every(file => images.includes(extension(file)))) {
      candidates.push(candidate("image-batch", files, { tab: "batch" }), candidate("image-privacy", files));
    }
  } else if (kind === "office" && files.length === 1 && fileAccepts["hwp-editor"].extensions.some(ext => ext === extension(first))) {
    candidates.push(candidate("hwp-editor", files));
    if (preSendFiles.includes(extension(first))) candidates.push(candidate("pre-send-check", files));
    if (["hwp", "hwpx"].includes(extension(first))) candidates.push(candidate("document-markdown", files));
    if (tableExtractorFiles.includes(extension(first))) candidates.push(candidate("table-extractor", files));
    if (compressorFiles.includes(extension(first))) candidates.push(candidate("document-compressor", files));
  } else if (kind === "office" && files.length === 1 && office.includes(extension(first))) {
    candidates.push({ receiverId: "office", entryPath: "/tools/office-editor/app", files });
    if (preSendFiles.includes(extension(first))) candidates.push(candidate("pre-send-check", files));
    if (extension(first) === "docx") hint = "template";
    if (tableExtractorFiles.includes(extension(first))) candidates.push(candidate("table-extractor", files));
    if (compressorFiles.includes(extension(first))) candidates.push(candidate("document-compressor", files));
  }
  // Only a complete pair of the same format is offered; never pick two out of a larger batch.
  const format = (file: File) => extension(file) === "jpeg" ? "jpg" : extension(file);
  const crossDocumentPair = files.length === 2 && kind === "office"
    && Boolean(documentFamily(extension(files[0]))) && Boolean(documentFamily(extension(files[1])))
    && documentFamily(extension(files[0])) !== documentFamily(extension(files[1]));
  if (files.length === 2 && (format(files[0]) === format(files[1]) || crossDocumentPair)) {
    const receiverId = kind === "spreadsheet" ? "excel-compare" : kind === "pdf" ? "pdf-compare"
      : kind === "image" ? "image-compare" : kind === "office" ? "document-compare" : undefined;
    if (receiverId && files.every(file => (fileAccepts[receiverId].extensions as readonly string[]).includes(extension(file)))) {
      candidates.push(candidate(receiverId, files, { roles: ["before", "after"] }));
    }
  }
  if (files.length === 2 && files.every(file => preSendFiles.includes(extension(file)))
    && (format(files[0]) === format(files[1]) || Boolean(documentFamily(extension(files[0])) && documentFamily(extension(files[0])) === documentFamily(extension(files[1]))))) {
    candidates.push(candidate("pre-send-check", files, { roles: ["before", "after"] }));
  }
  // Append isolated choices without changing the existing primary choices.
  for (const receiverId of Object.keys(isolatedFileAccepts) as IsolatedReceiverId[]) {
    const definition = isolatedFileAccepts[receiverId];
    if (receiverId === "xls-preserve" && !files.some(file => extension(file) === "xls")) continue;
    if (files.length <= definition.max && files.every(file => (definition.extensions as readonly string[]).includes(extension(file))))
      candidates.push({ receiverId, entryPath: definition.path, files });
  }
  return { kind, files, candidates, hint };
}
export async function intakeFiles(input: File[]): Promise<FileIntake> {
  if (!input.length || input.length > 50) return { groups: [], count: input.length, tooMany: input.length > 50, mixed: false };
  const classified = await Promise.all(input.map(classifyFile));
  const buckets = new Map<FileKind, File[]>();
  for (const item of classified) buckets.set(item.kind, [...(buckets.get(item.kind) ?? []), item.file]);
  const groups = [...buckets].map(([kind, files]) => group(kind, files));
  const templates = classified.filter(item => ["docx", "hwpx"].includes(extension(item.file)));
  const data = classified.filter(item => ["xlsx", "csv"].includes(extension(item.file)));
  if (templates.length === 1 && data.length >= 1 && data.length <= 49 && data.length + 1 === input.length) {
    const files = [templates[0].file, ...data.map(item => item.file)];
    groups.unshift({ kind: "mailmerge", files, candidates: [candidate("document-generator", files, { roles: files.map((_, index) => index ? "data" : "template") })] });
  }
  return { groups, count: input.length, tooMany: false, mixed: buckets.size > 1 };
}
