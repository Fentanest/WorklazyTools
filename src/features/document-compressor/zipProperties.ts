import type { ArchiveEntry } from "./archive.ts";
import { decodeUtf8, encodeUtf8, findEntry } from "./archive.ts";
import { allElements, localNameOf, parseXmlStrict, serializeXml, type XmlElement } from "./xml.ts";
import {
  DETECTED_PROPERTY_ORDER,
  emptyHiddenInfo,
  type DetectedPropertyKey,
  type HiddenInfoCounts,
  type ZipDocumentFormat,
} from "./types.ts";

export interface PropertyClearResult {
  entries: ArchiveEntry[];
  modifiedPaths: string[];
  removedPaths: string[];
  applied: boolean;
}

const CORE_PROPERTY_KEYS = new Set(["creator", "lastModifiedBy", "title", "subject", "keywords", "description"]);
const APP_PROPERTY_KEYS = new Set(["Company", "Manager", "TotalTime"]);

export function detectOoxmlPropertyKeys(entries: readonly ArchiveEntry[], format: ZipDocumentFormat): DetectedPropertyKey[] {
  if (format !== "pptx" && format !== "xlsx") return [];
  const found = new Set<DetectedPropertyKey>();
  for (const entry of entries) {
    const lower = entry.filename.toLowerCase();
    if (lower === "docprops/core.xml" || lower === "docprops/app.xml") {
      const allowed = lower === "docprops/core.xml" ? CORE_PROPERTY_KEYS : APP_PROPERTY_KEYS;
      for (const element of allElements(parseXmlStrict(decodeUtf8(entry.bytes)))) {
        const name = localNameOf(element);
        if (!allowed.has(name)) continue;
        if ((element.textContent ?? "").trim().length > 0) found.add(name as DetectedPropertyKey);
      }
      continue;
    }
    if (lower.startsWith("docprops/thumbnail.")) found.add("thumbnail");
  }
  return DETECTED_PROPERTY_ORDER.filter(key => found.has(key));
}

function clearAuthorElements(xml: string): string {
  const document = parseXmlStrict(xml);
  let changed = false;
  for (const element of allElements(document)) {
    const name = localNameOf(element);
    if (name !== "creator" && name !== "lastModifiedBy") continue;
    while (element.firstChild) element.removeChild(element.firstChild);
    changed = true;
  }
  return changed ? serializeXml(document) : xml;
}

function removeThumbnailOverrides(xml: string): string {
  const document = parseXmlStrict(xml);
  let changed = false;
  for (const element of allElements(document)) {
    if (localNameOf(element) !== "Override") continue;
    const partName = element.getAttribute("PartName") ?? "";
    if (/^\/?docProps\/thumbnail\./iu.test(partName)) {
      element.parentNode?.removeChild(element);
      changed = true;
    }
  }
  return changed ? serializeXml(document) : xml;
}

function removeThumbnailRelationships(xml: string): string {
  const document = parseXmlStrict(xml);
  let changed = false;
  for (const element of allElements(document)) {
    if (localNameOf(element) !== "Relationship") continue;
    const target = (element.getAttribute("Target") ?? "").replace(/^\/+/u, "");
    if (/^docProps\/thumbnail\./iu.test(target)) {
      element.parentNode?.removeChild(element);
      changed = true;
    }
  }
  return changed ? serializeXml(document) : xml;
}

function clearAppPropertyElements(xml: string): string {
  const document = parseXmlStrict(xml);
  let changed = false;
  for (const element of allElements(document)) {
    const name = localNameOf(element);
    if (name !== "Company" && name !== "Manager" && name !== "TotalTime") continue;
    if (!element.firstChild) continue;
    while (element.firstChild) element.removeChild(element.firstChild);
    changed = true;
  }
  return changed ? serializeXml(document) : xml;
}

export function clearPptxXlsxProperties(
  entries: readonly ArchiveEntry[],
  format: ZipDocumentFormat,
  clearAuthors = true,
  clearAppProperties = false,
): PropertyClearResult {
  if (format !== "pptx" && format !== "xlsx") {
    return { entries: [...entries], modifiedPaths: [], removedPaths: [], applied: false };
  }
  const modifiedPaths: string[] = [];
  const removedPaths: string[] = [];
  const next: ArchiveEntry[] = [];
  for (const entry of entries) {
    const lower = entry.filename.toLowerCase();
    if (lower.startsWith("docprops/thumbnail.")) {
      removedPaths.push(entry.filename);
      continue;
    }
    let bytes = entry.bytes;
    if (entry.filename === "docProps/core.xml" && clearAuthors) {
      const updated = clearAuthorElements(decodeUtf8(bytes));
      if (updated !== decodeUtf8(bytes)) {
        bytes = encodeUtf8(updated);
        modifiedPaths.push(entry.filename);
      }
    } else if (entry.filename === "docProps/app.xml" && clearAppProperties) {
      const text = decodeUtf8(bytes);
      const updated = clearAppPropertyElements(text);
      if (updated !== text) {
        bytes = encodeUtf8(updated);
        modifiedPaths.push(entry.filename);
      }
    } else if (entry.filename === "[Content_Types].xml") {
      const text = decodeUtf8(bytes);
      const updated = removeThumbnailOverrides(text);
      if (updated !== text) {
        bytes = encodeUtf8(updated);
        modifiedPaths.push(entry.filename);
      }
    } else if (entry.filename === "_rels/.rels") {
      const text = decodeUtf8(bytes);
      const updated = removeThumbnailRelationships(text);
      if (updated !== text) {
        bytes = encodeUtf8(updated);
        modifiedPaths.push(entry.filename);
      }
    }
    next.push({ filename: entry.filename, bytes });
  }
  return { entries: next, modifiedPaths, removedPaths, applied: true };
}

function countElements(xml: string, name: string): number {
  const document = parseXmlStrict(xml);
  let count = 0;
  for (const element of allElements(document)) {
    if (localNameOf(element) === name) count += 1;
  }
  return count;
}

const LEGACY_COMMENT_PATTERN = /^xl\/comments[^/]*\.xml$/iu;
const COMMENT_DIRECTORY_PATTERN = /^xl\/comments\/[^/]+\.xml$/iu;
const THREADED_COMMENT_PATTERN = /^xl\/threadedComments\/[^/]+\.xml$/iu;

function isLegacyCommentPart(filename: string): boolean {
  return LEGACY_COMMENT_PATTERN.test(filename) || COMMENT_DIRECTORY_PATTERN.test(filename);
}

function normalizeCommentRef(value: string | null | undefined): string {
  return (value ?? "").trim().toUpperCase();
}

function resolveRelationshipTarget(relsFilename: string, target: string): string {
  const cleaned = target.replace(/\\/gu, "/");
  if (cleaned.startsWith("/")) return cleaned.slice(1).toLowerCase();
  const match = /^(.*)\/_rels\/[^/]+$/iu.exec(relsFilename);
  const segments = match && match[1] ? match[1].split("/").filter(Boolean) : [];
  for (const segment of cleaned.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") segments.pop();
    else segments.push(segment);
  }
  return segments.join("/").toLowerCase();
}

function collectThreadedRefs(entry: ArchiveEntry | undefined): Set<string> {
  const refs = new Set<string>();
  if (!entry) return refs;
  const document = parseXmlStrict(decodeUtf8(entry.bytes));
  for (const element of allElements(document)) {
    if (localNameOf(element).toLowerCase() !== "threadedcomment") continue;
    const ref = normalizeCommentRef(element.getAttribute("ref"));
    if (ref) refs.add(ref);
  }
  return refs;
}

function linkedThreadedRefsByLegacyPart(entries: readonly ArchiveEntry[]): Map<string, Set<string>> {
  const entriesByLowerPath = new Map(entries.map((entry) => [entry.filename.toLowerCase(), entry]));
  const linked = new Map<string, Set<string>>();
  for (const entry of entries) {
    if (!/^xl\/worksheets\/_rels\/[^/]+\.rels$/iu.test(entry.filename)) continue;
    const document = parseXmlStrict(decodeUtf8(entry.bytes));
    const legacyParts: string[] = [];
    const threadedParts: string[] = [];
    for (const element of allElements(document)) {
      if (localNameOf(element).toLowerCase() !== "relationship") continue;
      const target = element.getAttribute("Target");
      if (!target) continue;
      const resolved = resolveRelationshipTarget(entry.filename, target);
      if (THREADED_COMMENT_PATTERN.test(resolved)) threadedParts.push(resolved);
      else if (isLegacyCommentPart(resolved)) legacyParts.push(resolved);
    }
    if (!legacyParts.length || !threadedParts.length) continue;
    const refs = new Set<string>();
    for (const threadedPart of threadedParts) {
      for (const ref of collectThreadedRefs(entriesByLowerPath.get(threadedPart))) refs.add(ref);
    }
    for (const legacyPart of legacyParts) {
      const existing = linked.get(legacyPart) ?? new Set<string>();
      for (const ref of refs) existing.add(ref);
      linked.set(legacyPart, existing);
    }
  }
  return linked;
}

function countLegacyComments(xml: string, linkedThreadedRefs: ReadonlySet<string>): number {
  const document = parseXmlStrict(xml);
  let count = 0;
  for (const element of allElements(document)) {
    if (localNameOf(element).toLowerCase() !== "comment") continue;
    const ref = normalizeCommentRef(element.getAttribute("ref"));
    if (ref && linkedThreadedRefs.has(ref)) continue;
    if ((element.textContent ?? "").includes("[Threaded comment]")) continue;
    count += 1;
  }
  return count;
}

function notesSlideHasBodyText(xml: string): boolean {
  const document = parseXmlStrict(xml);
  for (const element of allElements(document)) {
    if (localNameOf(element) !== "t") continue;
    if ((element.textContent ?? "").trim().length === 0) continue;
    let ancestor: XmlElement | null = element.parentNode as XmlElement | null;
    let slideNumberField = false;
    while (ancestor) {
      if (ancestor.nodeType === 1) {
        if (localNameOf(ancestor) === "fld" && (ancestor.getAttribute("type") ?? "").toLowerCase() === "slidenum") {
          slideNumberField = true;
          break;
        }
      }
      ancestor = ancestor.parentNode as XmlElement | null;
    }
    if (!slideNumberField) return true;
  }
  return false;
}

export function countHiddenInfo(entries: readonly ArchiveEntry[], format: ZipDocumentFormat): HiddenInfoCounts {
  const counts = emptyHiddenInfo();
  if (format === "pptx") {
    for (const entry of entries) {
      if (/^ppt\/notesSlides\/[^/]+\.xml$/iu.test(entry.filename)) {
        if (notesSlideHasBodyText(decodeUtf8(entry.bytes))) counts.notesSlides += 1;
        continue;
      }
      if (/^ppt\/comments\/[^/]+\.xml$/iu.test(entry.filename) && !/commentAuthors\.xml$/iu.test(entry.filename)) {
        counts.comments += countElements(decodeUtf8(entry.bytes), "cm");
      }
    }
    return counts;
  }
  if (format === "xlsx") {
    const linkedThreadedRefs = linkedThreadedRefsByLegacyPart(entries);
    for (const entry of entries) {
      if (isLegacyCommentPart(entry.filename)) {
        counts.comments += countLegacyComments(
          decodeUtf8(entry.bytes),
          linkedThreadedRefs.get(entry.filename.toLowerCase()) ?? new Set<string>(),
        );
        continue;
      }
      if (THREADED_COMMENT_PATTERN.test(entry.filename)) {
        counts.comments += countElements(decodeUtf8(entry.bytes), "threadedComment");
      }
    }
    const workbook = findEntry(entries, "xl/workbook.xml");
    if (workbook) {
      const document = parseXmlStrict(decodeUtf8(workbook.bytes));
      for (const element of allElements(document)) {
        if (localNameOf(element) !== "sheet") continue;
        const state = (element.getAttribute("state") ?? "").toLowerCase();
        if (state === "hidden" || state === "veryhidden") counts.hiddenSheets += 1;
      }
    }
  }
  return counts;
}
