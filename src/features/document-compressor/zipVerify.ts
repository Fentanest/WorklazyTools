import { decodeUtf8, readArchiveEntries, type ArchiveEntry } from "./archive.ts";
import { allElements, localNameOf, parseXmlStrict } from "./xml.ts";
import { DocumentCompressorError, type ZipDocumentFormat } from "./types.ts";

function fail(detail: string): never {
  throw new DocumentCompressorError("verification-failed", "Compressed document failed self-verification.", { details: detail });
}

const MEDIA_PREFIXES = ["word/media/", "ppt/media/", "xl/media/", "bindata/"];

function isMediaPath(path: string): boolean {
  const lower = path.toLowerCase();
  return MEDIA_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

function isCoreXml(format: ZipDocumentFormat, filename: string): boolean {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".rels")) return true;
  if (lower === "word/document.xml" || lower === "ppt/presentation.xml" || lower === "xl/workbook.xml") return true;
  if (lower === "[content_types].xml" || lower === "contents/content.hpf") return true;
  if (/^contents\/section[^/]*\.xml$/u.test(lower)) return true;
  return false;
}

function resolveRelative(pathBase: string, target: string): string {
  const cleaned = target.split("#")[0]!.replace(/\\/gu, "/");
  if (cleaned.startsWith("/")) return normalizePath(cleaned.slice(1));
  return normalizePath(`${pathBase}${cleaned}`);
}

function normalizePath(path: string): string {
  const stack: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  return stack.join("/");
}

function relsBasePath(relsPath: string): string {
  if (relsPath === "_rels/.rels") return "";
  const match = /^(.*)\/_rels\/[^/]+\.rels$/u.exec(relsPath);
  return match?.[1] ? `${match[1]}/` : "";
}

function hasHwpxMimetypeFirstEntry(bytes: Uint8Array): boolean {
  if (bytes.length < 30) return false;
  const signature = bytes[0]! | (bytes[1]! << 8) | (bytes[2]! << 16) | (bytes[3]! << 24);
  if ((signature >>> 0) !== 0x04034b50) return false;
  const method = bytes[8]! | (bytes[9]! << 8);
  if (method !== 0) return false;
  const nameLength = bytes[26]! | (bytes[27]! << 8);
  if (30 + nameLength > bytes.length) return false;
  let name = "";
  for (let index = 0; index < nameLength; index += 1) name += String.fromCharCode(bytes[30 + index]!);
  return name === "mimetype";
}

function verifyReferences(entries: readonly ArchiveEntry[], names: Set<string>, modifiedMediaPaths: readonly string[]): void {
  const modified = new Set(modifiedMediaPaths);
  for (const path of modifiedMediaPaths) {
    const entry = entries.find((candidate) => candidate.filename === path);
    if (!entry || !entry.bytes.length) fail(`Missing modified media entry: ${path}`);
  }
  for (const entry of entries) {
    const lower = entry.filename.toLowerCase();
    let xml: string;
    try {
      xml = decodeUtf8(entry.bytes);
    } catch {
      continue;
    }
    if (lower.endsWith(".rels")) {
      const document = parseXmlStrict(xml);
      const base = relsBasePath(entry.filename);
      for (const element of allElements(document)) {
        if (localNameOf(element) !== "Relationship") continue;
        const target = element.getAttribute("Target") ?? "";
        if (!target || /^[a-z][a-z0-9+.-]*:/iu.test(target) || target.startsWith("#")) continue;
        const resolved = resolveRelative(base, target);
        if ((modified.has(resolved) || isMediaPath(resolved)) && !names.has(resolved)) {
          fail(`Broken media reference ${target} -> ${resolved} in ${entry.filename}`);
        }
      }
    } else if (lower === "contents/content.hpf") {
      const document = parseXmlStrict(xml);
      for (const element of allElements(document)) {
        if (localNameOf(element) !== "item") continue;
        const href = element.getAttribute("href") ?? "";
        if (!href || /^[a-z][a-z0-9+.-]*:/iu.test(href)) continue;
        const resolved = normalizePath(href.replace(/^\/+/u, ""));
        if ((modified.has(resolved) || isMediaPath(resolved)) && !names.has(resolved)) {
          fail(`Broken HWPX media reference ${href} in Contents/content.hpf`);
        }
      }
    }
  }
}

function verifyEntries(format: ZipDocumentFormat, entries: readonly ArchiveEntry[], outputBytes: Uint8Array, modifiedMediaPaths: readonly string[]): void {
  const names = new Set(entries.map((entry) => entry.filename));
  const required = format === "docx"
    ? ["word/document.xml", "[Content_Types].xml"]
    : format === "pptx"
      ? ["ppt/presentation.xml", "[Content_Types].xml"]
      : format === "xlsx"
        ? ["xl/workbook.xml", "[Content_Types].xml"]
        : ["Contents/content.hpf", "mimetype"];
  for (const requiredName of required) {
    if (!names.has(requiredName)) fail(`Missing required entry: ${requiredName}`);
  }
  if (format === "hwpx" && !entries.some((entry) => /^Contents\/section[^/]*\.xml$/iu.test(entry.filename))) {
    fail("Missing HWPX section XML.");
  }
  for (const entry of entries) {
    if (!isCoreXml(format, entry.filename)) continue;
    let xml: string;
    try {
      xml = decodeUtf8(entry.bytes);
      parseXmlStrict(xml);
    } catch (error) {
      fail(`Malformed XML ${entry.filename}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  verifyReferences(entries, names, modifiedMediaPaths);
  if (format === "hwpx" && !hasHwpxMimetypeFirstEntry(outputBytes)) {
    fail("HWPX mimetype is not the first uncompressed entry.");
  }
}

export interface ZipVerificationResult {
  verified: true;
  entryCount: number;
}

export async function verifyCompressedZip(input: {
  format: ZipDocumentFormat;
  outputBytes: Uint8Array;
  modifiedMediaPaths?: readonly string[];
}): Promise<ZipVerificationResult> {
  let entries: ArchiveEntry[];
  try {
    entries = await readArchiveEntries(input.outputBytes);
  } catch (error) {
    fail(`The output archive could not be reopened: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    verifyEntries(input.format, entries, input.outputBytes, input.modifiedMediaPaths ?? []);
  } catch (error) {
    if (error instanceof DocumentCompressorError) throw error;
    fail(error instanceof Error ? error.message : String(error));
  }
  return { verified: true, entryCount: entries.length };
}
