import * as XLSX from "xlsx";

import { detectOleCompoundKind, hasOleCompoundSignature } from "../../utils/hwpxTemplate.ts";
import { readArchiveEntries } from "./archive.ts";
import {
  DocumentCompressorError,
  MAX_INPUT_BYTES,
  type DocumentCompressorFormat,
  type LegacyDocumentFormat,
} from "./types.ts";

const LEGACY_BY_EXTENSION: Record<string, LegacyDocumentFormat> = {
  hwp: "hwp",
  doc: "doc",
  ppt: "ppt",
  xls: "xls",
};

function declaredExtension(fileName?: string): string {
  if (!fileName) return "";
  const base = fileName.split(/[\\/]/u).pop() ?? fileName;
  const dot = base.lastIndexOf(".");
  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : "";
}

function asciiSample(bytes: Uint8Array, start: number, length: number): string {
  let text = "";
  const end = Math.min(bytes.length, start + length);
  for (let index = start; index < end; index += 1) text += String.fromCharCode(bytes[index]!);
  return text;
}

function hasZipMagic(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b
    && (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)
    && (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08);
}

export function hasPdfMagic(bytes: Uint8Array): boolean {
  return asciiSample(bytes, 0, Math.min(bytes.length, 1024)).includes("%PDF-");
}

export function hasPdfEncryptMarker(bytes: Uint8Array): boolean {
  const start = Math.max(0, bytes.length - 65536);
  const sample = asciiSample(bytes, start, bytes.length - start);
  return /\/Encrypt(?:\s+\d+\s+\d+\s+R|\s*<<)/u.test(sample);
}

function legacyError(format: LegacyDocumentFormat): DocumentCompressorError {
  return new DocumentCompressorError("legacy-format", "Legacy formats must be converted before compression.", { legacyFormat: format });
}

function detectOleLegacy(bytes: Uint8Array, extension: string): LegacyDocumentFormat {
  try {
    const container = XLSX.CFB.read(bytes, { type: "array" }) as unknown as {
      FullPaths?: string[];
      FileIndex?: Array<{ content?: unknown }>;
    };
    const paths = (container.FullPaths ?? []).map((path) => path.replace(/^\/+/u, ""));
    if (paths.some((path) => /(?:^|\/)(?:EncryptedPackage|EncryptionInfo)$/u.test(path))) {
      throw new DocumentCompressorError("encrypted", "Encrypted documents are not supported.");
    }
    if (paths.some((path) => path.endsWith("WordDocument"))) return "doc";
    if (paths.some((path) => path.endsWith("PowerPoint Document"))) return "ppt";
    if (paths.some((path) => path.endsWith("Workbook") || path.endsWith("Book"))) return "xls";
  } catch (error) {
    if (error instanceof DocumentCompressorError) throw error;
    throw new DocumentCompressorError("encrypted", "The compound document could not be decoded.");
  }
  if (extension in LEGACY_BY_EXTENSION) return LEGACY_BY_EXTENSION[extension]!;
  throw new DocumentCompressorError("unsupported-format", "Unsupported compound document.");
}

async function detectZipFormat(bytes: Uint8Array, extension: string): Promise<DocumentCompressorFormat> {
  const entries = await readArchiveEntries(bytes);
  const names = new Set(entries.map((entry) => entry.filename));
  const manifest = entries.find((entry) => entry.filename === "META-INF/manifest.xml");
  if (manifest) {
    const manifestText = new TextDecoder("utf-8").decode(manifest.bytes);
    if (/encryption-data/iu.test(manifestText)) {
      throw new DocumentCompressorError("encrypted", "Encrypted documents are not supported.");
    }
  }
  if ([...names].some((name) => /^Contents\/section[^/]*\.xml$/iu.test(name))) return "hwpx";
  if (names.has("[Content_Types].xml")) {
    if (names.has("word/document.xml")) return "docx";
    if (names.has("ppt/presentation.xml")) return "pptx";
    if (names.has("xl/workbook.xml")) return "xlsx";
  }
  if (extension in LEGACY_BY_EXTENSION) throw legacyError(LEGACY_BY_EXTENSION[extension]!);
  throw new DocumentCompressorError("unsupported-format", "Unsupported ZIP document format.");
}

export async function detectDocumentFormat(bytes: Uint8Array, fileName?: string): Promise<DocumentCompressorFormat> {
  if (bytes.length > MAX_INPUT_BYTES) {
    throw new DocumentCompressorError("file-too-large", "The file exceeds the 100 MiB limit.");
  }
  if (!bytes.length) throw new DocumentCompressorError("damaged", "The file is empty.");
  const extension = declaredExtension(fileName);

  if (hasPdfMagic(bytes)) {
    if (hasPdfEncryptMarker(bytes)) throw new DocumentCompressorError("encrypted", "Encrypted documents are not supported.");
    return "pdf";
  }
  if (hasOleCompoundSignature(bytes)) {
    const kind = detectOleCompoundKind(bytes);
    if (kind === "encrypted") throw new DocumentCompressorError("encrypted", "Encrypted documents are not supported.");
    if (kind === "legacy_hwp") throw legacyError("hwp");
    throw legacyError(detectOleLegacy(bytes, extension));
  }
  if (hasZipMagic(bytes)) return detectZipFormat(bytes, extension);
  if (extension in LEGACY_BY_EXTENSION) throw legacyError(LEGACY_BY_EXTENSION[extension]!);
  throw new DocumentCompressorError("unsupported-format", "Unsupported document format.");
}
