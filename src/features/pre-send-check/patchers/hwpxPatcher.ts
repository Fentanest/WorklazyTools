import type { Document as XmlDocument, Element as XmlElement, Node as XmlNode } from "@xmldom/xmldom";

import { stripImageMetadata } from "../../image-privacy/metadataStripper.ts";
import {
  PreflightError,
  type LocalizedText,
  type MetadataScrubPlan,
  type PatchOutcome,
  type PatchPlan,
  type PatchTarget,
  type PreflightDocument,
  type PreflightSegment,
  type SkippedPatchItem,
  type TextPatchOperation,
  type TextRunSpan,
} from "../types.ts";
import {
  assertValidXmlPatchValue,
  computeSha256Hex,
  decodeUtf8Strict,
  getAttributeValue,
  getDeclaredExtension,
  localNameOf,
  normalizeBytes,
  parseXmlStrict,
  readZipArchive,
  serializeXml,
  type ZipArchiveEntry,
} from "../parsers/formatSniffer.ts";
import { writeHwpxZip, type HwpxZipEntry } from "../../../utils/hwpxTemplate.ts";
import { verifyPatchedArchive } from "./verifyPatchedArchive.ts";

function localized(ko: string, en: string): LocalizedText {
  return { ko, en };
}

export function buildSuggestedFileName(fileName: string, format: "hwpx" | "docx"): string {
  const base = fileName.split(/[\\/]/u).pop() ?? fileName;
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return `${stem}-checked.${format}`;
}

export function makeSkippedPatch(patchId: string, reason: SkippedPatchItem["reason"]): SkippedPatchItem {
  switch (reason) {
    case "boundary-protected":
      return {
        patchId,
        reason,
        message: localized(
          "필드·링크·변경 추적·탭 같은 보호 구간과 겹쳐 수정하지 않았습니다.",
          "Not applied because the range overlaps a protected region such as a field, link, tracked change, or tab.",
        ),
      };
    case "overlap-conflict":
      return {
        patchId,
        reason,
        message: localized(
          "같은 문단의 다른 치환 구간과 겹쳐 수정하지 않았습니다.",
          "Not applied because it overlaps another replacement range in the same paragraph.",
        ),
      };
    case "target-not-found":
      return {
        patchId,
        reason,
        message: localized(
          "원본 문구 위치를 찾지 못해 수정하지 않았습니다.",
          "Not applied because the original text range could not be found.",
        ),
      };
    case "format-unsupported":
      return {
        patchId,
        reason,
        message: localized(
          "이 문서 형식에서는 해당 위치를 직접 수정할 수 없습니다.",
          "This target cannot be patched directly in this document format.",
        ),
      };
    case "complex-tracked-changes":
      return {
        patchId,
        reason,
        message: localized(
          "표·문단 구조 변화 등 복합 변경 추적이 있어 자동으로 모두 반영하지 않았습니다.",
          "Tracked changes containing complex structural edits were not auto-accepted.",
        ),
      };
  }
}

export interface ResolvedTextPatch {
  operation: TextPatchOperation;
  segment: PreflightSegment;
  runs: TextRunSpan[];
  crossesStyleBoundary: boolean;
}

export function resolveTextPatchOperations(
  document: PreflightDocument,
  plan: PatchPlan,
  format: "hwpx" | "docx",
): { resolved: ResolvedTextPatch[]; skipped: SkippedPatchItem[]; crossStyleBoundaryPatchIds: string[] } {
  const skipped: SkippedPatchItem[] = [];
  const crossStyleBoundaryPatchIds: string[] = [];
  for (const patch of plan.textPatches) {
    assertValidXmlPatchValue(patch.replacementText);
  }
  const segmentById = new Map(document.segments.map((segment) => [segment.id, segment]));
  const acceptedRanges = new Map<string, Array<{ start: number; end: number }>>();
  const resolved: ResolvedTextPatch[] = [];
  for (const operation of plan.textPatches) {
    const segment = segmentById.get(operation.segmentId);
    if (!segment) {
      skipped.push(makeSkippedPatch(operation.id, "target-not-found"));
      continue;
    }
    const { start, end } = operation;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > segment.text.length || start >= end) {
      skipped.push(makeSkippedPatch(operation.id, "target-not-found"));
      continue;
    }
    if (segment.text.slice(start, end) !== operation.originalText) {
      skipped.push(makeSkippedPatch(operation.id, "target-not-found"));
      continue;
    }
    const ranges = acceptedRanges.get(segment.id) ?? [];
    if (ranges.some((range) => start < range.end && end > range.start)) {
      skipped.push(makeSkippedPatch(operation.id, "overlap-conflict"));
      continue;
    }
    const overlappingRuns = segment.runs.filter((run) => run.start < end && run.end > start);
    if (overlappingRuns.length === 0) {
      skipped.push(makeSkippedPatch(operation.id, "target-not-found"));
      continue;
    }
    const boundaryProtected = overlappingRuns.some((run) => !run.patchTarget || run.nonPatchableKind !== undefined);
    if (boundaryProtected) {
      skipped.push(makeSkippedPatch(operation.id, "boundary-protected"));
      continue;
    }
    const formatUnsupported = overlappingRuns.some((run) => run.patchTarget?.format !== format);
    if (formatUnsupported) {
      skipped.push(makeSkippedPatch(operation.id, "format-unsupported"));
      continue;
    }
    const styleKeys = new Set(overlappingRuns.map((run) => run.styleKey ?? ""));
    const crossesStyleBoundary = styleKeys.size > 1;
    if (crossesStyleBoundary) crossStyleBoundaryPatchIds.push(operation.id);
    ranges.push({ start, end });
    acceptedRanges.set(segment.id, ranges);
    const orderedRuns = [...overlappingRuns].sort((left, right) => left.start - right.start);
    resolved.push({ operation, segment, runs: orderedRuns, crossesStyleBoundary });
  }
  return { resolved, skipped, crossStyleBoundaryPatchIds };
}

export function directXmlChildElements(parent: XmlNode): XmlElement[] {
  const result: XmlElement[] = [];
  for (let child = parent.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1) result.push(child as XmlElement);
  }
  return result;
}

export function resolveElementFromPath(doc: XmlDocument, path: readonly number[]): XmlElement | null {
  let current: XmlElement | null = doc.documentElement;
  for (const index of path) {
    if (!current) return null;
    const children = directXmlChildElements(current);
    current = children[index] ?? null;
  }
  return current;
}

export function resolvePatchTextNode(doc: XmlDocument, target: PatchTarget): { element: XmlElement; node: XmlNode } | null {
  const element = resolveElementFromPath(doc, target.elementPath);
  if (!element) return null;
  const textNodes: XmlNode[] = [];
  for (let child = element.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 3 || child.nodeType === 4) textNodes.push(child);
  }
  const node = textNodes[target.textNodeIndex];
  if (!node) return null;
  return { element, node };
}

export function elementsByLocalName(root: XmlNode, name: string): XmlElement[] {
  const result: XmlElement[] = [];
  const visit = (node: XmlNode) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      const element = child as XmlElement;
      if (localNameOf(element) === name) result.push(element);
      visit(element);
    }
  };
  visit(root);
  return result;
}

export function nearestAncestorByLocalName(node: XmlNode, name: string): XmlElement | undefined {
  let current = node.parentNode;
  while (current) {
    if (current.nodeType === 1 && localNameOf(current) === name) return current as XmlElement;
    current = current.parentNode;
  }
  return undefined;
}

export function removeElement(element: XmlNode): boolean {
  const parent = element.parentNode;
  if (!parent) return false;
  parent.removeChild(element);
  return true;
}

export function appendTextElement(doc: XmlDocument, element: XmlElement, text: string): void {
  while (element.firstChild) element.removeChild(element.firstChild);
  element.appendChild(doc.createTextNode(text));
}

function isTextNodeWithinHwpxRevision(element: XmlElement, node: XmlNode): boolean {
  if (localNameOf(element) !== "t") return false;
  let deleteDepth = 0;
  let insertDepth = 0;
  for (let child = element.firstChild; child; child = child.nextSibling) {
    if (child === node) return deleteDepth > 0 || insertDepth > 0;
    if (child.nodeType !== 1) continue;
    const name = localNameOf(child as XmlElement);
    if (name === "deleteBegin") deleteDepth += 1;
    else if (name === "deleteEnd") deleteDepth = Math.max(0, deleteDepth - 1);
    else if (name === "insertBegin") insertDepth += 1;
    else if (name === "insertEnd") insertDepth = Math.max(0, insertDepth - 1);
  }
  return false;
}

export interface ApplyTextPatchResult {
  appliedCount: number;
  skipped: SkippedPatchItem[];
  appliedOperations: TextPatchOperation[];
  modifiedPaths: Set<string>;
}

export function applyResolvedTextPatches(input: {
  resolved: readonly ResolvedTextPatch[];
  skipped: SkippedPatchItem[];
  format: "hwpx" | "docx";
  getDom: (zipPath: string) => XmlDocument;
  modifiedPaths: Set<string>;
}): { appliedCount: number; appliedOperations: TextPatchOperation[]; modifiedPaths: Set<string> } & { modifiedParagraphs: Map<string, Set<XmlElement>> } {
  const skipped = input.skipped;
  const appliedOperations: TextPatchOperation[] = [];
  const modifiedParagraphs = new Map<string, Set<XmlElement>>();
  const bySegment = new Map<string, ResolvedTextPatch[]>();
  for (const patch of input.resolved) {
    const list = bySegment.get(patch.segment.id) ?? [];
    list.push(patch);
    bySegment.set(patch.segment.id, list);
  }
  let appliedCount = 0;
  for (const patches of bySegment.values()) {
    const ordered = [...patches].sort((left, right) => right.operation.start - left.operation.start);
    for (const patch of ordered) {
      const operations: Array<{ element: XmlElement; node: XmlNode; localStart: number; localEnd: number; replacement: string; zipPath: string }> = [];
      let failed = false;
      let boundaryBlocked = false;
      let first = true;
      for (const run of patch.runs) {
        const target = run.patchTarget;
        if (!target) {
          failed = true;
          break;
        }
        const doc = input.getDom(target.zipPath);
        const resolvedNode = resolvePatchTextNode(doc, target);
        if (!resolvedNode) {
          failed = true;
          break;
        }
        if (input.format === "hwpx" && isTextNodeWithinHwpxRevision(resolvedNode.element, resolvedNode.node)) {
          boundaryBlocked = true;
          break;
        }
        const localStart = Math.max(patch.operation.start, run.start) - run.start;
        const localEnd = Math.min(patch.operation.end, run.end) - run.start;
        if (localEnd <= localStart) continue;
        operations.push({
          element: resolvedNode.element,
          node: resolvedNode.node,
          localStart,
          localEnd,
          replacement: first ? patch.operation.replacementText : "",
          zipPath: target.zipPath,
        });
        first = false;
      }
      if (boundaryBlocked) {
        skipped.push(makeSkippedPatch(patch.operation.id, "boundary-protected"));
        continue;
      }
      if (failed || operations.length === 0) {
        skipped.push(makeSkippedPatch(patch.operation.id, "target-not-found"));
        continue;
      }
      for (const operation of operations) {
        const current = operation.node.nodeValue ?? "";
        operation.node.nodeValue = current.slice(0, operation.localStart) + operation.replacement + current.slice(operation.localEnd);
        input.modifiedPaths.add(operation.zipPath);
        if (input.format === "docx" && localNameOf(operation.element) === "t") {
          const updated = operation.node.nodeValue ?? "";
          if (/^\s|\s$/u.test(updated)) {
            operation.element.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve");
          }
        }
        if (input.format === "hwpx") {
          const paragraph = nearestAncestorByLocalName(operation.element, "p");
          if (paragraph) {
            const list = modifiedParagraphs.get(operation.zipPath) ?? new Set<XmlElement>();
            list.add(paragraph);
            modifiedParagraphs.set(operation.zipPath, list);
          }
        }
      }
      appliedCount += 1;
      appliedOperations.push(patch.operation);
    }
  }
  return { appliedCount, appliedOperations, modifiedPaths: input.modifiedPaths, modifiedParagraphs };
}

export function cleanLocalPathText(text: string): { text: string; cleaned: boolean } {
  const pattern = /(?:file:\/\/\/[^\s"'<>]+|[A-Za-z]:\\[^\s"'<>]+|\\\\[^\s"'<>]+|\/(?:Users|home|Volumes)\/[^\s"'<>]+)/gu;
  let cleaned = false;
  const result = text.replace(pattern, (match) => {
    cleaned = true;
    const parts = match.split(/[\\/]/u).filter(Boolean);
    return parts[parts.length - 1] ?? "";
  });
  return { text: result, cleaned };
}

const HWPX_METADATA_NAMES: Record<string, string[]> = {
  creator: ["creator"],
  lastmodifiedby: ["lastmodifiedby"],
  title: ["title"],
  subject: ["subject"],
  keywords: ["keywords", "keyword"],
  description: ["description"],
  company: ["company"],
  manager: ["manager"],
  revision: ["revision"],
  totaleditingtime: ["totaleditingtime", "totaltimes", "editingtime"],
  lastprinted: ["lastprinted", "lastprintedat"],
};

function applyHwpxMetadataScrub(doc: XmlDocument, plan: MetadataScrubPlan): string[] {
  const root = doc.documentElement;
  if (!root) return [];
  const metadataElement = elementsByLocalName(root, "metadata")[0];
  if (!metadataElement) return [];
  const fields: string[] = [];
  const allMeta = () => {
    const elements: XmlElement[] = [];
    const visit = (node: XmlNode) => {
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.nodeType !== 1) continue;
        const element = child as XmlElement;
        if (localNameOf(element) === "meta" || ["title", "subject", "creator", "description", "keyword", "keywords", "language"].includes(localNameOf(element))) {
          elements.push(element);
        }
        visit(element);
      }
    };
    visit(metadataElement);
    return elements;
  };
  const nameOf = (element: XmlElement) => (getAttributeValue(element, "name") ?? localNameOf(element)).toLowerCase();
  const matches = (element: XmlElement, candidates: string[]) => candidates.includes(nameOf(element));
  const clear = (fieldKey: string, candidates: string[]) => {
    let changed = false;
    for (const element of allMeta()) {
      if (!matches(element, candidates)) continue;
      if (removeElement(element)) changed = true;
    }
    if (changed) fields.push(fieldKey);
  };
  const replace = (fieldKey: string, candidates: string[], value: string) => {
    const existing = allMeta().filter((element) => matches(element, candidates));
    if (existing.length > 0) {
      const target = existing[0];
      for (const extra of existing.slice(1)) removeElement(extra);
      if (localNameOf(target) === "meta" || getAttributeValue(target, "name") !== null) {
        target.setAttribute("content", value);
      }
      appendTextElement(doc, target, value);
      fields.push(fieldKey);
      return;
    }
    const meta = doc.createElementNS("http://www.idpf.org/2007/opf/", "opf:meta");
    meta.setAttribute("name", candidates[0]);
    meta.setAttribute("content", value);
    metadataElement.appendChild(meta);
    fields.push(fieldKey);
  };
  if (plan.clearCreator) clear("creator", HWPX_METADATA_NAMES.creator);
  if (plan.replaceCreator !== undefined) replace("creator", HWPX_METADATA_NAMES.creator, plan.replaceCreator);
  if (plan.clearLastModifiedBy) clear("lastModifiedBy", HWPX_METADATA_NAMES.lastmodifiedby);
  if (plan.replaceLastModifiedBy !== undefined) replace("lastModifiedBy", HWPX_METADATA_NAMES.lastmodifiedby, plan.replaceLastModifiedBy);
  if (plan.clearTitle) clear("title", HWPX_METADATA_NAMES.title);
  if (plan.clearSubject) clear("subject", HWPX_METADATA_NAMES.subject);
  if (plan.clearKeywords) clear("keywords", HWPX_METADATA_NAMES.keywords);
  if (plan.clearDescription) clear("description", HWPX_METADATA_NAMES.description);
  if (plan.clearCompany) clear("company", HWPX_METADATA_NAMES.company);
  if (plan.clearManager) clear("manager", HWPX_METADATA_NAMES.manager);
  if (plan.resetRevision) clear("revision", HWPX_METADATA_NAMES.revision);
  if (plan.resetTotalEditingTime) clear("totalEditingTime", HWPX_METADATA_NAMES.totaleditingtime);
  if (plan.clearLastPrinted) clear("lastPrinted", HWPX_METADATA_NAMES.lastprinted);
  return fields;
}

function isRasterStripSupported(bytes: Uint8Array): boolean {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true;
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return true;
  if (bytes.length >= 12) {
    const riff = String.fromCharCode(...bytes.subarray(0, 4));
    const webp = String.fromCharCode(...bytes.subarray(8, 12));
    return riff === "RIFF" && webp === "WEBP";
  }
  return false;
}

function isSectionPath(path: string): boolean {
  return /^Contents\/section\d+\.xml$/u.test(path);
}

function collectSectionEntryNames(entries: readonly ZipArchiveEntry[]): string[] {
  return entries.filter((entry) => !entry.directory && isSectionPath(entry.filename)).map((entry) => entry.filename);
}

function isMemoFieldElement(element: XmlElement): boolean {
  if (localNameOf(element) !== "fieldBegin") return false;
  const type = getAttributeValue(element, "type") ?? getAttributeValue(element, "fieldType") ?? "";
  return type.toUpperCase() === "MEMO";
}

function hasMemoFieldAncestor(node: XmlNode): boolean {
  let current = node.parentNode;
  while (current) {
    if (current.nodeType === 1 && isMemoFieldElement(current as XmlElement)) return true;
    current = current.parentNode;
  }
  return false;
}

function extractHwpxBodyText(doc: XmlDocument): string {
  const root = doc.documentElement;
  if (!root) return "";
  const lines: string[] = [];
  const storyDepths = new Map<XmlNode, { deleteDepth: number; insertDepth: number }>();
  const storyKeyFor = (paragraph: XmlElement): XmlNode => {
    let current: XmlNode | null = paragraph.parentNode ?? paragraph;
    while (current && current.nodeType === 1) {
      const element = current as XmlElement;
      const name = localNameOf(element);
      if (isMemoFieldElement(element)) return element;
      if (["tc", "subList", "header", "footer", "footNote", "footnote", "endNote", "endnote", "drawText", "caption", "hiddenComment", "memo"].includes(name)) return element;
      current = element.parentNode;
    }
    return root;
  };
  for (const paragraph of elementsByLocalName(root, "p")) {
    if (hasMemoFieldAncestor(paragraph) || nearestAncestorByLocalName(paragraph, "memo") || nearestAncestorByLocalName(paragraph, "hiddenComment")) continue;
    const key = storyKeyFor(paragraph);
    const depths = storyDepths.get(key) ?? { deleteDepth: 0, insertDepth: 0 };
    let text = "";
    const visitTextElement = (element: XmlElement) => {
      for (let child = element.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === 3 || child.nodeType === 4) {
          if (depths.deleteDepth === 0) text += child.nodeValue ?? "";
          continue;
        }
        if (child.nodeType !== 1) continue;
        const childElement = child as XmlElement;
        const childName = localNameOf(childElement);
        if (childName === "deleteBegin") depths.deleteDepth += 1;
        else if (childName === "deleteEnd") depths.deleteDepth = Math.max(0, depths.deleteDepth - 1);
        else if (childName === "insertBegin") depths.insertDepth += 1;
        else if (childName === "insertEnd") depths.insertDepth = Math.max(0, depths.insertDepth - 1);
        else if (childName === "tab") { if (depths.deleteDepth === 0) text += "\t"; }
        else if (childName === "lineBreak") { if (depths.deleteDepth === 0) text += "\n"; }
        else if (childName === "nbSpace" || childName === "fwSpace") { if (depths.deleteDepth === 0) text += " "; }
        else if (childName === "fieldBegin" && isMemoFieldElement(childElement)) continue;
        else visitTextElement(childElement);
      }
    };
    const visit = (node: XmlNode) => {
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.nodeType !== 1) continue;
        const element = child as XmlElement;
        const name = localNameOf(element);
        if (name === "p") continue;
        if (name === "tbl") continue;
        if (name === "fieldBegin" && isMemoFieldElement(element)) continue;
        if (name === "memo" || name === "hiddenComment") continue;
        if (name === "deleteBegin") {
          depths.deleteDepth += 1;
          continue;
        }
        if (name === "deleteEnd") {
          depths.deleteDepth = Math.max(0, depths.deleteDepth - 1);
          continue;
        }
        if (name === "insertBegin") {
          depths.insertDepth += 1;
          continue;
        }
        if (name === "insertEnd") {
          depths.insertDepth = Math.max(0, depths.insertDepth - 1);
          continue;
        }
        if (name === "t") {
          visitTextElement(element);
          continue;
        }
        visit(element);
      }
    };
    visit(paragraph);
    storyDepths.set(key, depths);
    if (text) lines.push(text);
  }
  return lines.join("\n");
}

export async function patchHwpxDocument(
  bytesInput: Uint8Array | ArrayBuffer,
  document: PreflightDocument,
  plan: PatchPlan,
): Promise<PatchOutcome> {
  const originalBytes = normalizeBytes(bytesInput);
  for (const patch of plan.textPatches) assertValidXmlPatchValue(patch.replacementText);
  const entries = (await readZipArchive(originalBytes)).map((entry) => ({ ...entry }));
  const workingEntries: ZipArchiveEntry[] = entries.map((entry) => ({ ...entry }));
  const entryMap = new Map<string, ZipArchiveEntry>();
  for (const entry of workingEntries) if (!entry.directory) entryMap.set(entry.filename, entry);
  const domCache = new Map<string, XmlDocument>();
  const dirtyPaths = new Set<string>();
  const intendedModifiedPaths = new Set<string>();
  const removedPaths = new Set<string>();
  const getDom = (zipPath: string): XmlDocument => {
    const cached = domCache.get(zipPath);
    if (cached) return cached;
    const entry = entryMap.get(zipPath);
    if (!entry?.bytes) {
      throw new PreflightError("CORRUPT_XML", localized("수정할 HWPX XML 파트를 찾지 못했습니다.", "The HWPX XML part to modify could not be found."), zipPath);
    }
    const dom = parseXmlStrict(decodeUtf8Strict(entry.bytes));
    domCache.set(zipPath, dom);
    return dom;
  };
  const markDirty = (zipPath: string) => {
    dirtyPaths.add(zipPath);
    intendedModifiedPaths.add(zipPath);
  };
  const { resolved, skipped, crossStyleBoundaryPatchIds } = resolveTextPatchOperations(document, plan, "hwpx");
  const applied = applyResolvedTextPatches({
    resolved,
    skipped,
    format: "hwpx",
    getDom,
    modifiedPaths: dirtyPaths,
  });
  for (const path of dirtyPaths) intendedModifiedPaths.add(path);
  for (const [zipPath, paragraphs] of applied.modifiedParagraphs) {
    const dom = getDom(zipPath);
    for (const paragraph of paragraphs) {
      for (const child of directXmlChildElements(paragraph)) {
        if (localNameOf(child) === "linesegarray") paragraph.removeChild(child);
      }
    }
    void dom;
    markDirty(zipPath);
  }

  let commentsRemovedCount = 0;
  if (plan.removeComments) {
    for (const sectionPath of collectSectionEntryNames(workingEntries)) {
      const dom = getDom(sectionPath);
      let changed = false;
      for (const memo of elementsByLocalName(dom, "memo")) {
        if (removeElement(memo)) {
          commentsRemovedCount += 1;
          changed = true;
        }
      }
      const memoFieldIds = new Set<string>();
      const removeCtrlIfEmpty = (parent: XmlNode | null) => {
        if (!parent || parent.nodeType !== 1) return;
        if (localNameOf(parent as XmlElement) !== "ctrl") return;
        if (directXmlChildElements(parent).length === 0) removeElement(parent);
      };
      for (const fieldBegin of elementsByLocalName(dom, "fieldBegin")) {
        if (!isMemoFieldElement(fieldBegin)) continue;
        const id = getAttributeValue(fieldBegin, "id") ?? getAttributeValue(fieldBegin, "Id");
        if (id) memoFieldIds.add(id);
        const parent = fieldBegin.parentNode;
        if (removeElement(fieldBegin)) {
          commentsRemovedCount += 1;
          changed = true;
          removeCtrlIfEmpty(parent);
        }
      }
      if (memoFieldIds.size > 0) {
        for (const fieldEnd of elementsByLocalName(dom, "fieldEnd")) {
          const ref = getAttributeValue(fieldEnd, "beginIDRef") ?? getAttributeValue(fieldEnd, "beginIdRef") ?? getAttributeValue(fieldEnd, "beginidref");
          if (!ref || !memoFieldIds.has(ref)) continue;
          const parent = fieldEnd.parentNode;
          if (removeElement(fieldEnd)) {
            changed = true;
            removeCtrlIfEmpty(parent);
          }
        }
      }
      if (changed) markDirty(sectionPath);
    }
  }

  const metadataScrubbedFields: string[] = [];
  if (plan.metadataScrub && entryMap.has("Contents/content.hpf")) {
    const dom = getDom("Contents/content.hpf");
    metadataScrubbedFields.push(...applyHwpxMetadataScrub(dom, plan.metadataScrub));
    if (metadataScrubbedFields.length > 0) markDirty("Contents/content.hpf");
  }

  let mediaExifStrippedCount = 0;
  if (plan.stripMediaExif) {
    for (const entry of workingEntries) {
      if (entry.directory || !entry.bytes) continue;
      if (!entry.filename.startsWith("BinData/")) continue;
      if (!isRasterStripSupported(entry.bytes)) continue;
      try {
        const stripped = stripImageMetadata(entry.bytes);
        if (stripped.removedCount > 0 || stripped.bytes.length !== entry.bytes.length) {
          entry.bytes = stripped.bytes;
          entry.uncompressedSize = stripped.bytes.length;
          intendedModifiedPaths.add(entry.filename);
          mediaExifStrippedCount += 1;
        }
      } catch (error) {
        throw new PreflightError("PARSE_FAILED", localized("내장 이미지의 메타데이터를 제거하지 못했습니다.", "Embedded image metadata could not be removed."), error instanceof Error ? error.message : String(error));
      }
    }
  }

  let mediaAltPathsCleanedCount = 0;
  if (plan.stripMediaAltTextPaths) {
    for (const sectionPath of collectSectionEntryNames(workingEntries)) {
      const dom = getDom(sectionPath);
      let changed = false;
      for (const comment of elementsByLocalName(dom, "shapeComment")) {
        const text = comment.textContent ?? "";
        const cleaned = cleanLocalPathText(text);
        if (!cleaned.cleaned) continue;
        appendTextElement(dom, comment, cleaned.text);
        mediaAltPathsCleanedCount += 1;
        changed = true;
      }
      if (changed) markDirty(sectionPath);
    }
  }

  let previewTextRegenerated = false;
  let previewImageRemoved = false;
  const removeManifestHref = (hrefs: string[]) => {
    if (!entryMap.has("Contents/content.hpf")) return;
    const dom = getDom("Contents/content.hpf");
    const manifest = elementsByLocalName(dom, "manifest")[0];
    if (!manifest) return;
    let changed = false;
    for (const item of elementsByLocalName(manifest, "item")) {
      const href = getAttributeValue(item, "href");
      if (href && hrefs.includes(href)) {
        if (removeElement(item)) changed = true;
      }
    }
    if (changed) markDirty("Contents/content.hpf");
  };
  const removeEntryPath = (path: string): boolean => {
    if (removedPaths.has(path)) return true;
    if (!entryMap.has(path)) return false;
    removedPaths.add(path);
    intendedModifiedPaths.add(path);
    return true;
  };
  const removeContainerRootfiles = (paths: string[]) => {
    if (!entryMap.has("META-INF/container.xml")) return;
    const dom = getDom("META-INF/container.xml");
    const root = dom.documentElement;
    if (!root) return;
    let changed = false;
    for (const rootfile of elementsByLocalName(root, "rootfile")) {
      const fullPath = getAttributeValue(rootfile, "full-path") ?? getAttributeValue(rootfile, "fullPath");
      if (fullPath && paths.includes(fullPath)) {
        if (removeElement(rootfile)) changed = true;
      }
    }
    if (changed) markDirty("META-INF/container.xml");
  };
  if (applied.appliedCount > 0) {
    const sectionNames = collectSectionEntryNames(workingEntries);
    const textParts: string[] = [];
    for (const sectionPath of sectionNames) {
      textParts.push(extractHwpxBodyText(getDom(sectionPath)));
    }
    const previewBytes = new TextEncoder().encode(textParts.join("\n").trim().slice(0, 2000));
    const previewEntry = entryMap.get("Preview/PrvText.txt");
    if (previewEntry) {
      previewEntry.bytes = previewBytes;
      previewEntry.uncompressedSize = previewBytes.length;
    } else {
      const newEntry: ZipArchiveEntry = {
        filename: "Preview/PrvText.txt",
        directory: false,
        encrypted: false,
        uncompressedSize: previewBytes.length,
        compressedSize: previewBytes.length,
        compressionMethod: 0,
        bytes: previewBytes,
      };
      workingEntries.push(newEntry);
      entryMap.set(newEntry.filename, newEntry);
    }
    intendedModifiedPaths.add("Preview/PrvText.txt");
    previewTextRegenerated = true;
    if (removeEntryPath("Preview/PrvImage.png")) previewImageRemoved = true;
    removeManifestHref(["Preview/PrvImage.png"]);
  } else if (plan.scrubPreviewDefault === true) {
    removeEntryPath("Preview/PrvText.txt");
    if (removeEntryPath("Preview/PrvImage.png")) previewImageRemoved = true;
    removeManifestHref(["Preview/PrvText.txt", "Preview/PrvImage.png"]);
    removeContainerRootfiles(["Preview/PrvText.txt"]);
  }

  for (const zipPath of dirtyPaths) {
    const dom = domCache.get(zipPath);
    if (!dom) continue;
    const entry = entryMap.get(zipPath);
    if (!entry) continue;
    const xmlBytes = new TextEncoder().encode(serializeXml(dom));
    entry.bytes = xmlBytes;
    entry.uncompressedSize = xmlBytes.length;
  }
  const finalEntries: HwpxZipEntry[] = workingEntries
    .filter((entry) => !entry.directory && !removedPaths.has(entry.filename) && entry.bytes)
    .map((entry) => ({ filename: entry.filename, bytes: entry.bytes as Uint8Array }));
  const patchedBytes = await writeHwpxZip(finalEntries);
  const verificationResult = await verifyPatchedArchive({
    format: "hwpx",
    originalBytes,
    patchedBytes,
    originalDocument: document,
    intendedModifiedPaths,
    appliedTextPatches: applied.appliedOperations.map((operation) => ({ originalText: operation.originalText, replacementText: operation.replacementText })),
    fileName: document.fileName,
  });
  const skippedPatches: SkippedPatchItem[] = [...skipped];
  return {
    bytes: patchedBytes,
    suggestedFileName: buildSuggestedFileName(document.fileName, "hwpx"),
    appliedTextPatchCount: applied.appliedCount,
    crossStyleBoundaryPatchIds,
    skippedPatches,
    metadataScrubbedFields,
    commentsRemovedCount,
    trackedChangesAccepted: false,
    previewTextRegenerated,
    previewImageRemoved,
    mediaExifStrippedCount,
    mediaAltPathsCleanedCount,
    verification: verificationResult.report,
    reparsedDocument: verificationResult.reparsedDocument,
  };
}

export async function patchHwpx(
  bytesInput: Uint8Array | ArrayBuffer,
  document: PreflightDocument,
  plan: PatchPlan,
): Promise<PatchOutcome> {
  return patchHwpxDocument(bytesInput, document, plan);
}

export async function hashZipEntry(bytes: Uint8Array): Promise<string> {
  return computeSha256Hex(bytes);
}
