import type { ArchiveEntry } from "./archive.ts";
import { decodeUtf8, encodeUtf8, findEntry } from "./archive.ts";
import { allElements, localNameOf, parseXmlStrict, serializeXml } from "./xml.ts";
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

export function countHiddenInfo(entries: readonly ArchiveEntry[], format: ZipDocumentFormat): HiddenInfoCounts {
  const counts = emptyHiddenInfo();
  if (format === "pptx") {
    counts.notesSlides = entries.filter((entry) => /^ppt\/notesSlides\/[^/]+\.xml$/iu.test(entry.filename)).length;
    counts.comments = entries.filter((entry) => /^ppt\/comments\/[^/]+\.xml$/iu.test(entry.filename) && !/commentAuthors\.xml$/iu.test(entry.filename)).length;
    return counts;
  }
  if (format === "xlsx") {
    counts.comments = entries.filter((entry) => /^xl\/comments[^/]*\.xml$/iu.test(entry.filename) || /^xl\/threadedComments\/[^/]+\.xml$/iu.test(entry.filename)).length;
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
