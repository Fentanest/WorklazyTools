import { DOMParser, XMLSerializer, type Document as XmlDocument, type Element as XmlElement, type Node as XmlNode } from "@xmldom/xmldom";
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from "@zip.js/zip.js";
import * as XLSX from "xlsx";

import { PREFLIGHT_LIMITS, PreflightError, type LocalizedText, type PreflightFormat, type PreflightLinkItem } from "../types.ts";

const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const ZIP_SIGNATURES = [
  [0x50, 0x4b, 0x03, 0x04],
  [0x50, 0x4b, 0x05, 0x06],
  [0x50, 0x4b, 0x07, 0x08],
];
const XML_PART = /\.(xml|rels|hpf)$/i;
const CONTROL_CHARACTER = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;

export interface FormatSniffResult {
  format: PreflightFormat;
  actualFormat: PreflightFormat;
  declaredExtension: string;
  extensionMismatch: boolean;
  encrypted: boolean;
}

export interface ZipArchiveEntry {
  filename: string;
  directory: boolean;
  encrypted: boolean;
  uncompressedSize: number;
  compressedSize: number;
  compressionMethod: number;
  bytes?: Uint8Array;
}

function localized(ko: string, en: string): LocalizedText {
  return { ko, en };
}

function matchesMagic(bytes: Uint8Array, signature: readonly number[]): boolean {
  if (bytes.length < signature.length) return false;
  for (let index = 0; index < signature.length; index += 1) {
    if (bytes[index] !== signature[index]) return false;
  }
  return true;
}

function toUint8Input(input: ArrayBuffer | Uint8Array | ArrayBufferView | number[]): Uint8Array {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (Array.isArray(input)) return Uint8Array.from(input);
  return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
}

export function normalizeBytes(input: ArrayBuffer | Uint8Array | ArrayBufferView): Uint8Array {
  return toUint8Input(input);
}

export function getDeclaredExtension(fileName: string): string {
  const base = fileName.split(/[\\/]/u).pop() ?? fileName;
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase();
}

export function isWordFormat(format: PreflightFormat): boolean {
  return format === "docx" || format === "doc";
}

export function isHwpFormat(format: PreflightFormat): boolean {
  return format === "hwpx" || format === "hwp";
}

export function validateDocumentPairFamily(mainFormat: PreflightFormat, predFormat: PreflightFormat): void {
  const allowed = (isWordFormat(mainFormat) && isWordFormat(predFormat))
    || (isHwpFormat(mainFormat) && isHwpFormat(predFormat));
  if (!allowed) {
    throw new PreflightError(
      "PAIR_FAMILY_MISMATCH",
      localized("본 문서와 전임자 문서의 형식 계열이 다릅니다. Word 계열은 Word 계열끼리, 한글 계열은 한글 계열끼리 비교할 수 있습니다.", "The main document and predecessor document belong to different format families. Compare Word files with Word files and HWP files with HWP files."),
      `${mainFormat} vs ${predFormat}`,
    );
  }
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let length = 0;
  for (const part of parts) length += part.length;
  const output = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    try {
      const digest = await subtle.digest("SHA-256", bytes as unknown as BufferSource);
      return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    } catch {
      // Fall through to the pure implementation when Web Crypto rejects a view.
    }
  }
  return sha256HexFallback(bytes);
}

function sha256HexFallback(bytes: Uint8Array): string {
  const initial = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ];
  const constants = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const bitLength = bytes.length * 8;
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000), false);
  view.setUint32(paddedLength - 4, bitLength >>> 0, false);
  const hash = initial.slice();
  const words = new Uint32Array(64);
  const rotateRight = (value: number, shift: number) => (value >>> shift) | (value << (32 - shift));
  for (let chunk = 0; chunk < paddedLength; chunk += 64) {
    for (let index = 0; index < 16; index += 1) words[index] = view.getUint32(chunk + index * 4, false);
    for (let index = 16; index < 64; index += 1) {
      const s0 = rotateRight(words[index - 15], 7) ^ rotateRight(words[index - 15], 18) ^ (words[index - 15] >>> 3);
      const s1 = rotateRight(words[index - 2], 17) ^ rotateRight(words[index - 2], 19) ^ (words[index - 2] >>> 10);
      words[index] = (words[index - 16] + s0 + words[index - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = hash;
    for (let index = 0; index < 64; index += 1) {
      const s1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + constants[index] + words[index]) >>> 0;
      const s0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    hash[0] = (hash[0] + a) >>> 0; hash[1] = (hash[1] + b) >>> 0;
    hash[2] = (hash[2] + c) >>> 0; hash[3] = (hash[3] + d) >>> 0;
    hash[4] = (hash[4] + e) >>> 0; hash[5] = (hash[5] + f) >>> 0;
    hash[6] = (hash[6] + g) >>> 0; hash[7] = (hash[7] + h) >>> 0;
  }
  return hash.map((value) => value.toString(16).padStart(8, "0")).join("");
}

function archiveLimitError(detail: string): PreflightError {
  return new PreflightError(
    "ARCHIVE_LIMIT_EXCEEDED",
    localized("문서 압축 구조가 허용 한도를 초과했습니다.", "The document archive exceeds the allowed limits."),
    detail,
  );
}

function corruptArchiveError(detail: string): PreflightError {
  return new PreflightError(
    "CORRUPT_CONTAINER",
    localized("문서 컨테이너가 손상되어 열 수 없습니다.", "The document container is damaged and cannot be opened."),
    detail,
  );
}

async function collectZipEntries(bytes: Uint8Array, readData: boolean): Promise<ZipArchiveEntry[]> {
  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
  try {
    let rawEntries: Awaited<ReturnType<typeof reader.getEntries>>;
    try {
      rawEntries = await reader.getEntries();
    } catch (error) {
      throw corruptArchiveError(error instanceof Error ? error.message : String(error));
    }
    if (rawEntries.length > PREFLIGHT_LIMITS.maxZipEntries) {
      throw archiveLimitError(`entry count ${rawEntries.length}`);
    }
    const entries: ZipArchiveEntry[] = [];
    let declaredXmlBytes = 0;
    for (const raw of rawEntries) {
      const uncompressedSize = raw.uncompressedSize ?? 0;
      const compressedSize = raw.compressedSize ?? 0;
      const entry: ZipArchiveEntry = {
        filename: raw.filename,
        directory: raw.directory === true,
        encrypted: raw.encrypted === true,
        uncompressedSize,
        compressedSize,
        compressionMethod: raw.compressionMethod ?? 0,
      };
      if (!entry.directory && XML_PART.test(entry.filename)) {
        if (uncompressedSize > PREFLIGHT_LIMITS.maxSingleXmlBytes) {
          throw archiveLimitError(`single XML part ${entry.filename}: ${uncompressedSize}`);
        }
        declaredXmlBytes += uncompressedSize;
        if (declaredXmlBytes > PREFLIGHT_LIMITS.maxTotalXmlBytes) {
          throw archiveLimitError(`total XML size ${declaredXmlBytes}`);
        }
      }
      entries.push(entry);
    }
    if (!readData) return entries;
    let actualXmlBytes = 0;
    for (let index = 0; index < rawEntries.length; index += 1) {
      const raw = rawEntries[index];
      const entry = entries[index];
      if (entry.directory || entry.encrypted) continue;
      let data: Uint8Array;
      try {
        const fileEntry = raw as { getData: (writer: Uint8ArrayWriter) => Promise<Uint8Array> };
        data = await fileEntry.getData(new Uint8ArrayWriter());
      } catch (error) {
        throw corruptArchiveError(error instanceof Error ? error.message : String(error));
      }
      if (XML_PART.test(entry.filename)) {
        if (data.length > PREFLIGHT_LIMITS.maxSingleXmlBytes) {
          throw archiveLimitError(`single XML part ${entry.filename}: ${data.length}`);
        }
        actualXmlBytes += data.length;
        if (actualXmlBytes > PREFLIGHT_LIMITS.maxTotalXmlBytes) {
          throw archiveLimitError(`total XML size ${actualXmlBytes}`);
        }
      }
      entry.bytes = data;
      entry.uncompressedSize = data.length;
    }
    return entries;
  } finally {
    await reader.close().catch(() => {});
  }
}

export async function inspectZipMetadata(bytes: Uint8Array): Promise<ZipArchiveEntry[]> {
  if (bytes.length > PREFLIGHT_LIMITS.maxFileBytes) {
    throw new PreflightError("FILE_TOO_LARGE", localized("파일이 50 MiB 제한을 초과했습니다.", "The file exceeds the 50 MiB limit."), String(bytes.length));
  }
  return collectZipEntries(bytes, false);
}

export async function readZipArchive(bytes: Uint8Array): Promise<ZipArchiveEntry[]> {
  if (bytes.length > PREFLIGHT_LIMITS.maxFileBytes) {
    throw new PreflightError("FILE_TOO_LARGE", localized("파일이 50 MiB 제한을 초과했습니다.", "The file exceeds the 50 MiB limit."), String(bytes.length));
  }
  return collectZipEntries(bytes, true);
}

async function readSingleZipEntry(bytes: Uint8Array, filename: string): Promise<Uint8Array | undefined> {
  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
  try {
    const entries = await reader.getEntries();
    const entry = entries.find((candidate) => candidate.filename === filename);
    if (!entry || entry.directory || entry.encrypted) return undefined;
    const fileEntry = entry as { uncompressedSize?: number; getData: (writer: Uint8ArrayWriter) => Promise<Uint8Array> };
    if ((fileEntry.uncompressedSize ?? 0) > PREFLIGHT_LIMITS.maxSingleXmlBytes) {
      throw archiveLimitError(`single XML part ${filename}`);
    }
    return await fileEntry.getData(new Uint8ArrayWriter());
  } catch (error) {
    if (error instanceof PreflightError) throw error;
    throw corruptArchiveError(error instanceof Error ? error.message : String(error));
  } finally {
    await reader.close().catch(() => {});
  }
}

function findCfbPath(container: { FullPaths?: string[]; FileIndex?: Array<{ content?: Uint8Array | ArrayBuffer | number[] }> }, name: string): { path: string; bytes: Uint8Array } | undefined {
  const paths = container.FullPaths ?? [];
  const fileIndex = container.FileIndex ?? [];
  for (let index = 0; index < paths.length; index += 1) {
    const path = paths[index].replace(/^\/+/u, "");
    if (path === name || path.endsWith(`/${name}`)) {
      const content = fileIndex[index]?.content;
      if (content !== undefined) return { path, bytes: toUint8Input(content) };
    }
  }
  try {
    const found = XLSX.CFB.find(container, name) ?? XLSX.CFB.find(container, `/${name}`);
    if (found?.content !== undefined) return { path: found.name ?? name, bytes: toUint8Input(found.content) };
  } catch {
    // Fall through to absence.
  }
  return undefined;
}

function cfbEntriesSummary(container: { FullPaths?: string[] }): string[] {
  return (container.FullPaths ?? []).map((path) => path.replace(/^\/+/u, ""));
}

function sniffOle(bytes: Uint8Array): FormatSniffResult {
  let container: { FullPaths?: string[]; FileIndex?: Array<{ content?: Uint8Array | ArrayBuffer | number[] }> };
  try {
    container = XLSX.CFB.read(bytes, { type: "array" });
  } catch (error) {
    throw corruptArchiveError(error instanceof Error ? error.message : String(error));
  }
  const paths = cfbEntriesSummary(container);
  const hasStream = (name: string) => paths.some((path) => path === name || path.endsWith(`/${name}`));
  if (hasStream("EncryptedPackage") || hasStream("EncryptionInfo")) {
    return { format: "docx", actualFormat: "docx", declaredExtension: "", extensionMismatch: false, encrypted: true };
  }
  const fileHeader = findCfbPath(container, "FileHeader");
  if (fileHeader) {
    const header = fileHeader.bytes;
    if (header.length < 40) throw corruptArchiveError("HWP FileHeader is truncated");
    const signature = "HWP Document File";
    for (let index = 0; index < signature.length; index += 1) {
      if (header[index] !== signature.charCodeAt(index)) throw corruptArchiveError("HWP FileHeader signature mismatch");
    }
    const flags = header[36] | (header[37] << 8) | (header[38] << 16) | (header[39] << 24);
    if ((flags & 0x04) !== 0) {
      throw new PreflightError("DISTRIBUTION_LOCKED", localized("배포용 문서는 점검할 수 없습니다.", "Distribution-protected documents cannot be inspected."));
    }
    if ((flags & 0x10) !== 0) {
      throw new PreflightError("DRM_PROTECTED", localized("DRM 보호 문서는 점검할 수 없습니다.", "DRM-protected documents cannot be inspected."));
    }
    return { format: "hwp", actualFormat: "hwp", declaredExtension: "", extensionMismatch: false, encrypted: (flags & 0x02) !== 0 };
  }
  const wordDocument = findCfbPath(container, "WordDocument");
  if (wordDocument) {
    const stream = wordDocument.bytes;
    if (stream.length < 12) throw corruptArchiveError("WordDocument stream is truncated");
    const flags = stream[0x0a] | (stream[0x0b] << 8);
    if ((flags & 0x0100) !== 0) {
      throw new PreflightError("ENCRYPTED_DOCUMENT", localized("암호로 보호된 DOC 문서입니다.", "This DOC document is password-protected."));
    }
    return { format: "doc", actualFormat: "doc", declaredExtension: "", extensionMismatch: false, encrypted: false };
  }
  throw new PreflightError("UNSUPPORTED_FORMAT", localized("지원하지 않는 문서 형식입니다.", "This document format is not supported."), paths.filter((path) => !path.endsWith("/")).slice(0, 8).join(", "));
}

export async function sniffPreflightFormat(bytesInput: ArrayBuffer | Uint8Array, fileName: string): Promise<FormatSniffResult> {
  const bytes = toUint8Input(bytesInput);
  if (bytes.length > PREFLIGHT_LIMITS.maxFileBytes) {
    throw new PreflightError("FILE_TOO_LARGE", localized("파일이 50 MiB 제한을 초과했습니다.", "The file exceeds the 50 MiB limit."), String(bytes.length));
  }
  const declaredExtension = getDeclaredExtension(fileName);
  let result: FormatSniffResult;
  if (ZIP_SIGNATURES.some((signature) => matchesMagic(bytes, signature))) {
    const entries = await inspectZipMetadata(bytes);
    const names = entries.map((entry) => entry.filename);
    const manifestBytes = names.includes("META-INF/manifest.xml") ? await readSingleZipEntry(bytes, "META-INF/manifest.xml") : undefined;
    const manifestText = manifestBytes ? new TextDecoder("utf-8").decode(manifestBytes) : "";
    const manifestEncrypted = /encryption-data/iu.test(manifestText);
    const hasSection = names.some((name) => /^Contents\/section\d+\.xml$/u.test(name));
    const hasDocx = names.includes("[Content_Types].xml") && names.includes("word/document.xml");
    let format: PreflightFormat;
    if (hasSection) format = "hwpx";
    else if (hasDocx) format = "docx";
    else if (manifestEncrypted && !names.includes("[Content_Types].xml")) format = "hwpx";
    else throw new PreflightError("UNSUPPORTED_FORMAT", localized("지원하지 않는 압축 문서 형식입니다.", "This ZIP document format is not supported."), names.slice(0, 8).join(", "));
    result = {
      format,
      actualFormat: format,
      declaredExtension,
      extensionMismatch: declaredExtension !== "" && declaredExtension !== format,
      encrypted: entries.some((entry) => entry.encrypted) || manifestEncrypted,
    };
  } else if (matchesMagic(bytes, OLE_SIGNATURE)) {
    result = sniffOle(bytes);
    result.declaredExtension = declaredExtension;
    result.extensionMismatch = declaredExtension !== "" && declaredExtension !== result.actualFormat;
  } else {
    throw new PreflightError("UNSUPPORTED_FORMAT", localized("지원하지 않는 문서 형식입니다. HWPX, HWP, DOCX, DOC 파일만 점검할 수 있습니다.", "This document format is not supported. Only HWPX, HWP, DOCX and DOC files can be inspected."));
  }
  return result;
}

export function makeErrorLocalized(ko: string, en: string): LocalizedText {
  return localized(ko, en);
}

export function decodeUtf8Strict(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    throw new PreflightError("CORRUPT_XML", localized("문서의 XML 텍스트를 해독할 수 없습니다.", "The XML text in the document could not be decoded."), error instanceof Error ? error.message : String(error));
  }
}

export function parseXmlStrict(xml: string): XmlDocument {
  try {
    return new DOMParser({ onError: () => { throw new Error("XML_INVALID"); } }).parseFromString(xml, "application/xml");
  } catch (error) {
    throw new PreflightError("CORRUPT_XML", localized("문서의 XML 구조가 손상되었습니다.", "The XML structure in the document is damaged."), error instanceof Error ? error.message : String(error));
  }
}

export function serializeXml(node: XmlNode): string {
  return new XMLSerializer().serializeToString(node);
}

export function localNameOf(node: XmlNode): string {
  const element = node as XmlElement;
  if (typeof element.localName === "string" && element.localName) return element.localName;
  const name = node.nodeName ?? "";
  const colon = name.indexOf(":");
  return colon >= 0 ? name.slice(colon + 1) : name;
}

export function childElements(parent: XmlNode, name?: string): XmlElement[] {
  const result: XmlElement[] = [];
  for (let child = parent.firstChild; child; child = child.nextSibling) {
    if (child.nodeType !== 1) continue;
    if (name === undefined || localNameOf(child) === name) result.push(child as XmlElement);
  }
  return result;
}

export function firstChildElement(parent: XmlNode, name: string): XmlElement | null {
  for (let child = parent.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1 && localNameOf(child) === name) return child as XmlElement;
  }
  return null;
}

export function getAttributeValue(element: XmlElement, name: string): string | null {
  const plain = element.getAttribute(name);
  if (plain !== null && plain !== "") return plain;
  for (let index = 0; index < element.attributes.length; index += 1) {
    const attribute = element.attributes.item(index);
    if (!attribute) continue;
    if (attribute.localName === name || attribute.name.endsWith(`:${name}`)) return attribute.value;
  }
  return null;
}

export function escapeXmlText(value: string): string {
  return value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
}

export function escapeXmlAttribute(value: string): string {
  return escapeXmlText(value).replace(/"/gu, "&quot;").replace(/'/gu, "&apos;");
}

export function assertValidXmlPatchValue(value: string): void {
  if (typeof value !== "string" || CONTROL_CHARACTER.test(value) || LONE_SURROGATE.test(value)) {
    throw new PreflightError(
      "INVALID_PATCH_VALUE",
      localized("치환할 문구에 XML에 넣을 수 없는 제어문자나 잘못된 문자가 있습니다.", "The replacement text contains a control character or malformed character that cannot be written to XML."),
    );
  }
}

export function classifyLinkTarget(target: string): PreflightLinkItem["kind"] {
  const trimmed = target.trim();
  if (/^mailto:/iu.test(trimmed)) return "mailto";
  if (/^\\\\/u.test(trimmed)) return "unc-path";
  if (/^file:\/\//iu.test(trimmed)) return "local-path";
  if (/^[A-Za-z]:[\\/]/u.test(trimmed)) return "local-path";
  if (/^\/(?:Users|home|Volumes)\//u.test(trimmed)) return "local-path";
  return "url";
}

export function normalizeXmlText(value: string): string {
  return value.replace(/\r\n?/gu, "\n");
}

export function splitLinesKeepOffsets(text: string): Array<{ line: string; start: number; end: number }> {
  const lines: Array<{ line: string; start: number; end: number }> = [];
  let start = 0;
  for (let index = 0; index <= text.length; index += 1) {
    if (index === text.length || text[index] === "\n") {
      lines.push({ line: text.slice(start, index), start, end: index });
      start = index + 1;
    }
  }
  return lines;
}

export { concatBytes };
