import type { ArchiveEntry } from "./archive.ts";
import { decodeUtf8, encodeUtf8, findEntry } from "./archive.ts";
import { allElements, localNameOf, parseXmlStrict, serializeXml, type XmlElement } from "./xml.ts";
import { emptyHiddenInfo, type HiddenInfoCounts, type ZipDocumentFormat } from "./types.ts";

export interface PropertyClearResult {
  entries: ArchiveEntry[];
  modifiedPaths: string[];
  removedPaths: string[];
  applied: boolean;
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

export function clearPptxXlsxProperties(
  entries: readonly ArchiveEntry[],
  format: ZipDocumentFormat,
  clearAuthors = true,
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
    for (const entry of entries) {
      if (/^xl\/comments[^/]*\.xml$/iu.test(entry.filename) || /^xl\/comments\/[^/]+\.xml$/iu.test(entry.filename)) {
        counts.comments += countElements(decodeUtf8(entry.bytes), "comment");
        continue;
      }
      if (/^xl\/threadedComments\/[^/]+\.xml$/iu.test(entry.filename)) {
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
