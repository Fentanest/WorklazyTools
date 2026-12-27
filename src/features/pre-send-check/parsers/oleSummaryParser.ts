import * as XLSX from "xlsx";

import { PreflightError, type LocalizedText, type PreflightDocumentHistory, type PreflightEmbeddedObject, type PreflightMetadata } from "../types.ts";

const SUMMARY_STREAM = "\u0005SummaryInformation";
const DOC_SUMMARY_STREAM = "\u0005DocumentSummaryInformation";
const HWP_SUMMARY_STREAM = "\u0005HwpSummaryInformation";
const USER_DEFINED_FMTID = "05d5cdd59c2e1b10939708002b2cf9ae";
const BAD_TEXT = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uFFFD]/u;

type DecodeResult = { ok: true; value: string } | { ok: false; detail: string; fallback: string };

export interface OleSummaryResult {
  metadata: PreflightMetadata;
  previewText?: string;
  hasPreviewImage: boolean;
  documentHistory: PreflightDocumentHistory;
  embeddedObjects: PreflightEmbeddedObject[];
}

interface PropertyValue {
  type: number;
  value: unknown;
}

function localized(ko: string, en: string): LocalizedText {
  return { ko, en };
}

function corruptContainer(detail: string): PreflightError {
  return new PreflightError("CORRUPT_CONTAINER", localized("OLE 문서 컨테이너가 손상되었습니다.", "The OLE document container is damaged."), detail);
}

function toUint8(content: Uint8Array | ArrayBuffer | number[]): Uint8Array {
  if (content instanceof Uint8Array) return content;
  if (content instanceof ArrayBuffer) return new Uint8Array(content);
  return Uint8Array.from(content);
}

interface CfbStream {
  path: string;
  name: string;
  bytes: Uint8Array;
}

function readCfbStreams(bytes: Uint8Array): CfbStream[] {
  let container: { FullPaths?: string[]; FileIndex?: Array<{ name?: string; type?: number; content?: Uint8Array | ArrayBuffer | number[] }> };
  try {
    container = XLSX.CFB.read(bytes, { type: "array" });
  } catch (error) {
    throw corruptContainer(error instanceof Error ? error.message : String(error));
  }
  const streams: CfbStream[] = [];
  const paths = container.FullPaths ?? [];
  const fileIndex = container.FileIndex ?? [];
  for (let index = 0; index < paths.length; index += 1) {
    const entry = fileIndex[index];
    if (!entry || entry.type !== 2 || entry.content === undefined) continue;
    let path = paths[index].replace(/^\/+/u, "");
    if (path.startsWith("Root Entry/")) path = path.slice("Root Entry/".length);
    if (!path || path.endsWith("/")) continue;
    const name = entry.name ?? path.split("/").pop() ?? path;
    streams.push({ path, name, bytes: toUint8(entry.content) });
  }
  return streams;
}

function encodingForCodePage(codePage: number): { label: string; fatal: boolean } {
  if (codePage === 1200) return { label: "utf-16le", fatal: true };
  if (codePage === 65001) return { label: "utf-8", fatal: true };
  if (codePage === 949 || codePage === 51949) return { label: "euc-kr", fatal: true };
  if (codePage === 1252) return { label: "windows-1252", fatal: false };
  return { label: "euc-kr", fatal: true };
}

function decodeText(bytes: Uint8Array, codePage: number): DecodeResult {
  const encoding = encodingForCodePage(codePage);
  let decoded: string;
  try {
    decoded = new TextDecoder(encoding.label, { fatal: encoding.fatal }).decode(bytes);
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error), fallback: "" };
  }
  const withoutNull = decoded.replace(/\u0000+$/u, "");
  if (BAD_TEXT.test(withoutNull)) {
    return { ok: false, detail: "replacement or control character", fallback: withoutNull };
  }
  return { ok: true, value: withoutNull };
}

function boundCheck(offset: number, length: number, limit: number, label: string): void {
  if (!Number.isInteger(offset) || !Number.isInteger(length) || offset < 0 || length < 0 || offset + length > limit) {
    throw corruptContainer(`${label} out of bounds (${offset}+${length} > ${limit})`);
  }
}

function readUint32(bytes: Uint8Array, offset: number, limit: number): number {
  boundCheck(offset, 4, limit, "uint32");
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function readUint16(bytes: Uint8Array, offset: number, limit: number): number {
  boundCheck(offset, 2, limit, "uint16");
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readInt32(bytes: Uint8Array, offset: number, limit: number): number {
  boundCheck(offset, 4, limit, "int32");
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24);
}

function fileTimeToIso(bytes: Uint8Array, offset: number, limit: number): string | undefined {
  boundCheck(offset, 8, limit, "FILETIME");
  let value = 0n;
  for (let index = 7; index >= 0; index -= 1) {
    value = (value << 8n) | BigInt(bytes[offset + index]);
  }
  if (value === 0n) return undefined;
  const milliseconds = Number(value / 10000n - 11644473600000n);
  if (!Number.isFinite(milliseconds)) return undefined;
  const date = new Date(milliseconds);
  const year = date.getUTCFullYear();
  if (year < 1980 || year > 2100) return undefined;
  return date.toISOString();
}

function readDictionary(bytes: Uint8Array, start: number, sectionEnd: number, codePage: number): Map<number, string> {
  const dictionary = new Map<number, string>();
  let offset = start;
  const count = readUint32(bytes, offset, sectionEnd);
  offset += 4;
  if (count > 4096) throw corruptContainer(`dictionary entry count ${count}`);
  const encoding = encodingForCodePage(codePage);
  for (let index = 0; index < count; index += 1) {
    const propertyId = readUint32(bytes, offset, sectionEnd);
    const length = readUint32(bytes, offset + 4, sectionEnd);
    offset += 8;
    const byteLength = encoding.label === "utf-16le" ? length * 2 : length;
    boundCheck(offset, byteLength, sectionEnd, "dictionary name");
    const decoded = decodeText(bytes.subarray(offset, offset + byteLength), codePage);
    if (!decoded.ok) {
      // A broken dictionary name must not silently label later properties.
      dictionary.set(propertyId, "");
    } else {
      dictionary.set(propertyId, decoded.value);
    }
    offset += byteLength;
    if (codePage === 1200 && (length % 2) !== 0) offset += 2;
  }
  if (offset % 4 !== 0) offset += 4 - (offset % 4);
  return dictionary;
}

function parseTypedValue(bytes: Uint8Array, start: number, sectionEnd: number, codePage: number): PropertyValue {
  const type = readUint32(bytes, start, sectionEnd) & 0xffff;
  let offset = start + 4;
  switch (type) {
    case 0x0002: {
      boundCheck(offset, 2, sectionEnd, "VT_I2");
      let value = bytes[offset] | (bytes[offset + 1] << 8);
      if (value & 0x8000) value -= 0x10000;
      return { type, value };
    }
    case 0x0003:
      return { type, value: readInt32(bytes, offset, sectionEnd) };
    case 0x0013:
      return { type, value: readUint32(bytes, offset, sectionEnd) };
    case 0x000B: {
      boundCheck(offset, 2, sectionEnd, "VT_BOOL");
      return { type, value: (bytes[offset] | (bytes[offset + 1] << 8)) !== 0 };
    }
    case 0x001E: {
      const length = readUint32(bytes, offset, sectionEnd);
      offset += 4;
      boundCheck(offset, length, sectionEnd, "VT_LPSTR");
      return { type, value: { bytes: bytes.subarray(offset, offset + length), codePage } };
    }
    case 0x001F: {
      const length = readUint32(bytes, offset, sectionEnd);
      offset += 4;
      boundCheck(offset, length * 2, sectionEnd, "VT_LPWSTR");
      return { type, value: { bytes: bytes.subarray(offset, offset + length * 2), codePage: 1200 } };
    }
    case 0x0040:
      return { type, value: fileTimeToIso(bytes, offset, sectionEnd) };
    case 0x0014: {
      boundCheck(offset, 8, sectionEnd, "VT_I8");
      let value = 0n;
      for (let index = 7; index >= 0; index -= 1) value = (value << 8n) | BigInt(bytes[offset + index]);
      return { type, value: value.toString() };
    }
    case 0x0015: {
      boundCheck(offset, 8, sectionEnd, "VT_UI8");
      let value = 0n;
      for (let index = 7; index >= 0; index -= 1) value = (value << 8n) | BigInt(bytes[offset + index]);
      return { type, value: value.toString() };
    }
    case 0x0005: {
      boundCheck(offset, 8, sectionEnd, "VT_R8");
      const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 8);
      return { type, value: String(view.getFloat64(0, true)) };
    }
    case 0x0004: {
      boundCheck(offset, 4, sectionEnd, "VT_R4");
      const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 4);
      return { type, value: String(view.getFloat32(0, true)) };
    }
    default:
      return { type, value: undefined };
  }
}

interface ParsedProperty {
  id: number;
  value: PropertyValue;
}

function propertyFieldName(pid: number): string {
  const names: Record<number, string> = {
    0x0002: "title", 0x0003: "subject", 0x0004: "creator", 0x0005: "keywords",
    0x0006: "description", 0x0007: "template", 0x0008: "lastModifiedBy", 0x0009: "revision",
    0x000a: "totalEditingTime", 0x000b: "lastPrintedAt", 0x000c: "createdAt", 0x000d: "modifiedAt",
    0x000e: "manager", 0x000f: "company", 0x0012: "application",
  };
  return names[pid] ?? `property:0x${pid.toString(16)}`;
}

function parsePropertySection(bytes: Uint8Array, sectionStart: number, bytesLength: number, userDefined: boolean): { properties: ParsedProperty[]; corruptFields: string[] } {
  if (sectionStart + 8 > bytesLength) throw corruptContainer("property section header truncated");
  const size = readUint32(bytes, sectionStart, bytesLength);
  if (size < 8 || sectionStart + size > bytesLength) throw corruptContainer("property section size out of bounds");
  const sectionEnd = sectionStart + size;
  const count = readUint32(bytes, sectionStart + 4, sectionEnd);
  if (count > 4096) throw corruptContainer(`property count ${count}`);
  if (sectionStart + 8 + count * 8 > sectionEnd) throw corruptContainer("property directory out of bounds");
  const entries: Array<{ id: number; offset: number }> = [];
  for (let index = 0; index < count; index += 1) {
    const base = sectionStart + 8 + index * 8;
    const id = readUint32(bytes, base, sectionEnd) & 0xffff;
    const offset = readUint32(bytes, base + 4, sectionEnd);
    if (offset < 8 || sectionStart + offset > sectionEnd) throw corruptContainer(`property ${id} offset out of bounds`);
    entries.push({ id, offset: sectionStart + offset });
  }
  let codePage = 949;
  const codePageEntry = entries.find((entry) => entry.id === 0x0001);
  if (codePageEntry) {
    try {
      const value = parseTypedValue(bytes, codePageEntry.offset, sectionEnd, 949);
      const raw = typeof value.value === "number" ? value.value : Number(value.value);
      if (Number.isFinite(raw)) {
        const unsigned = raw < 0 ? raw & 0xffff : raw;
        if (unsigned !== 0) codePage = unsigned;
      }
    } catch {
      throw corruptContainer("CodePage property is unreadable");
    }
  }
  let dictionary = new Map<number, string>();
  if (userDefined) {
    const dictionaryEntry = entries.find((entry) => entry.id === 0);
    if (dictionaryEntry) dictionary = readDictionary(bytes, dictionaryEntry.offset, sectionEnd, codePage);
  }
  const properties: ParsedProperty[] = [];
  const corruptFields: string[] = [];
  for (const entry of entries) {
    if (entry.id === 0 || entry.id === 1) continue;
    const parsed = parseTypedValue(bytes, entry.offset, sectionEnd, codePage);
    if (parsed.type === 0x001E || parsed.type === 0x001F) {
      const payload = parsed.value as { bytes: Uint8Array; codePage: number };
      const decoded = decodeText(payload.bytes, payload.codePage);
      if (!decoded.ok) {
        const name = userDefined ? `custom:${dictionary.get(entry.id) || `0x${entry.id.toString(16)}`}` : propertyFieldName(entry.id);
        corruptFields.push(name);
        continue;
      }
      parsed.value = decoded.value;
    }
    if (userDefined) {
      const name = dictionary.get(entry.id);
      if (!name) {
        if (!corruptFields.includes("customProperties")) corruptFields.push("customProperties");
        continue;
      }
      properties.push({ id: -1, value: { type: 0x001F, value: { __customName: name, __customValue: parsed.value } } });
      continue;
    }
    properties.push({ id: entry.id, value: parsed });
  }
  return { properties, corruptFields };
}

function fmtidHex(bytes: Uint8Array, offset: number, limit: number): string {
  boundCheck(offset, 16, limit, "FMTID");
  return Array.from(bytes.subarray(offset, offset + 16), (value) => value.toString(16).padStart(2, "0")).join("");
}

function parsePropertySetStream(bytes: Uint8Array): { sections: Array<{ fmtid: string; properties: ParsedProperty[]; corruptFields: string[] }> } {
  if (bytes.length < 28) throw corruptContainer("property set header truncated");
  const byteOrder = readUint16(bytes, 0, bytes.length);
  if (byteOrder !== 0xfffe) throw corruptContainer(`unexpected byte order 0x${byteOrder.toString(16)}`);
  const sectionCount = readUint32(bytes, 24, bytes.length);
  if (sectionCount < 1 || sectionCount > 2) throw corruptContainer(`section count ${sectionCount}`);
  const entriesOffset = 28;
  boundCheck(entriesOffset, sectionCount * 20, bytes.length, "section directory");
  const sections: Array<{ fmtid: string; properties: ParsedProperty[]; corruptFields: string[] }> = [];
  for (let index = 0; index < sectionCount; index += 1) {
    const entryOffset = entriesOffset + index * 20;
    const fmtid = fmtidHex(bytes, entryOffset, bytes.length);
    const sectionOffset = readUint32(bytes, entryOffset + 16, bytes.length);
    const userDefined = fmtid === USER_DEFINED_FMTID || index > 0;
    const parsed = parsePropertySection(bytes, sectionOffset, bytes.length, userDefined);
    sections.push({ fmtid, ...parsed });
  }
  return { sections };
}

function assignMetadataField(metadata: PreflightMetadata, pid: number, value: unknown): string | undefined {
  const text = typeof value === "string" ? value : typeof value === "number" ? String(value) : undefined;
  switch (pid) {
    case 0x0002:
      if (text !== undefined) metadata.title = text;
      return "title";
    case 0x0003:
      if (text !== undefined) metadata.subject = text;
      return "subject";
    case 0x0004:
      if (text !== undefined) metadata.creator = text;
      return "creator";
    case 0x0005:
      if (text !== undefined) metadata.keywords = text;
      return "keywords";
    case 0x0006:
      if (text !== undefined) metadata.description = text;
      return "description";
    case 0x0007:
      if (text !== undefined) metadata.template = text;
      return "template";
    case 0x0008:
      if (text !== undefined) metadata.lastModifiedBy = text;
      return "lastModifiedBy";
    case 0x0009:
      if (text !== undefined) metadata.revision = text;
      return "revision";
    case 0x000a:
      if (text !== undefined) metadata.totalEditingTime = text;
      return "totalEditingTime";
    case 0x000b:
      if (text !== undefined) metadata.lastPrintedAt = text;
      return "lastPrintedAt";
    case 0x000c:
      if (text !== undefined) metadata.createdAt = text;
      return "createdAt";
    case 0x000d:
      if (text !== undefined) metadata.modifiedAt = text;
      return "modifiedAt";
    case 0x000e:
      if (text !== undefined) metadata.manager = text;
      return "manager";
    case 0x000f:
      if (text !== undefined) metadata.company = text;
      return "company";
    case 0x0012:
      if (text !== undefined) metadata.application = text;
      return "application";
    default:
      return undefined;
  }
}

function decodePreviewText(bytes: Uint8Array): DecodeResult {
  try {
    const decoded = new TextDecoder("utf-16le", { fatal: true }).decode(bytes).replace(/\u0000+$/u, "");
    if (BAD_TEXT.test(decoded)) return { ok: false, detail: "control character in preview", fallback: decoded };
    return { ok: true, value: decoded };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error), fallback: "" };
  }
}

export function parseOleContainerSummary(bytesInput: Uint8Array | ArrayBuffer): OleSummaryResult {
  const bytes = bytesInput instanceof Uint8Array ? bytesInput : new Uint8Array(bytesInput);
  const streams = readCfbStreams(bytes);
  const byPath = new Map<string, CfbStream>();
  for (const stream of streams) {
    byPath.set(stream.path, stream);
    if (!byPath.has(stream.name)) byPath.set(stream.name, stream);
  }
  const metadata: PreflightMetadata = {
    status: "absent",
    customProperties: [],
    hasPreviewImage: false,
  };
  const corruptFields: string[] = [];
  let summaryPresent = false;
  const streamOrder = [SUMMARY_STREAM, HWP_SUMMARY_STREAM, DOC_SUMMARY_STREAM];
  for (const streamName of streamOrder) {
    const stream = byPath.get(streamName);
    if (!stream) continue;
    summaryPresent = true;
    const parsed = parsePropertySetStream(stream.bytes);
    for (const section of parsed.sections) {
      corruptFields.push(...section.corruptFields);
    }
    for (const section of parsed.sections) {
      const isUserDefined = section.fmtid === USER_DEFINED_FMTID || (streamName === DOC_SUMMARY_STREAM && parsed.sections.indexOf(section) > 0);
      for (const property of section.properties) {
        if (isUserDefined || property.id === -1) {
          const payload = property.value.value as { __customName?: string; __customValue?: unknown } | undefined;
          if (payload?.__customName) {
            const customValue = typeof payload.__customValue === "string" || typeof payload.__customValue === "number"
              ? String(payload.__customValue)
              : "";
            metadata.customProperties.push({ name: payload.__customName, value: customValue });
          }
          continue;
        }
        const assigned = assignMetadataField(metadata, property.id, property.value.value);
        if (assigned === undefined && property.value.value !== undefined) {
          // Unknown summary fields are ignored; known string fields were validated above.
        }
      }
    }
  }
  for (const stream of streams) {
    if (stream.name === "PrvText") {
      const decoded = decodePreviewText(stream.bytes);
      if (decoded.ok) {
        metadata.previewText = decoded.value;
      } else {
        corruptFields.push("previewText");
      }
    }
    if (stream.name === "PrvImage" || stream.path.endsWith("/PrvImage")) {
      metadata.hasPreviewImage = true;
    }
  }
  if (!summaryPresent) {
    metadata.status = "absent";
  } else if (corruptFields.length > 0) {
    metadata.status = "partial-corrupt";
    metadata.corruptFields = [...new Set(corruptFields)];
    metadata.corruptDetail = `Corrupted metadata fields: ${metadata.corruptFields.join(", ")}`;
  } else {
    metadata.status = "ok";
  }
  const historyEntries: string[] = [];
  const embeddedObjects: PreflightEmbeddedObject[] = [];
  const seenEmbedded = new Set<string>();
  for (const stream of streams) {
    const segments = stream.path.split("/");
    const baseName = segments[segments.length - 1];
    if (segments.includes("DocHistory") || baseName === "Versions" || segments.includes("Versions")) {
      historyEntries.push(stream.path);
    }
    const lowerBase = baseName.toLowerCase();
    const inObjectPool = segments.includes("ObjectPool");
    if (inObjectPool || lowerBase === "workbook" || lowerBase === "book") {
      if (seenEmbedded.has(stream.path)) continue;
      seenEmbedded.add(stream.path);
      const kind: PreflightEmbeddedObject["kind"] = lowerBase === "workbook" || lowerBase === "book" || /\.xlsx?$/iu.test(baseName) ? "excel" : "ole";
      embeddedObjects.push({ internalPath: stream.path, kind, byteSize: stream.bytes.length });
    }
  }
  historyEntries.sort();
  return {
    metadata,
    previewText: metadata.previewText,
    hasPreviewImage: metadata.hasPreviewImage,
    documentHistory: {
      present: historyEntries.length > 0,
      versionCount: historyEntries.length,
      entries: historyEntries,
    },
    embeddedObjects,
  };
}

export function parseOleSummary(bytes: Uint8Array | ArrayBuffer): OleSummaryResult {
  return parseOleContainerSummary(bytes);
}
