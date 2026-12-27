import type { Document as XmlDocument, Element as XmlElement, Node as XmlNode } from "@xmldom/xmldom";
import JSZip from "jszip";
import officeCrypto from "officecrypto-tool";

import { stripImageMetadata } from "../../image-privacy/metadataStripper.ts";
import {
  PreflightError,
  type LocalizedText,
  type MetadataScrubPlan,
  type PatchOutcome,
  type PatchPlan,
  type PreflightDocument,
  type SkippedPatchItem,
} from "../types.ts";
import {
  assertValidXmlPatchValue,
  decodeUtf8Strict,
  getAttributeValue,
  localNameOf,
  normalizeBytes,
  parseXmlStrict,
  readZipArchive,
  serializeXml,
  sniffPreflightFormat,
  type ZipArchiveEntry,
} from "../parsers/formatSniffer.ts";
import {
  appendTextElement,
  applyResolvedTextPatches,
  buildSuggestedFileName,
  cleanLocalPathText,
  directXmlChildElements,
  elementsByLocalName,
  makeSkippedPatch,
  removeElement,
  resolveTextPatchOperations,
} from "./hwpxPatcher.ts";
import { verifyPatchedArchive } from "./verifyPatchedArchive.ts";

function localized(ko: string, en: string): LocalizedText {
  return { ko, en };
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

function resolveRelationshipTarget(relsPath: string, target: string): string {
  const cleaned = target.split("#")[0].replace(/\\/gu, "/");
  if (cleaned.startsWith("/")) return cleaned.slice(1);
  let baseDir: string;
  if (relsPath === "_rels/.rels") baseDir = "";
  else {
    const match = /^(.*)\/_rels\/[^/]+\.rels$/u.exec(relsPath);
    baseDir = match?.[1] ? `${match[1]}/` : "";
  }
  const stack: string[] = [];
  for (const part of `${baseDir}${cleaned}`.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  return stack.join("/");
}

function removeChildElementByName(doc: XmlDocument, parent: XmlElement, name: string): boolean {
  let changed = false;
  for (const element of elementsByLocalName(parent, name)) {
    if (removeElement(element)) changed = true;
  }
  void doc;
  return changed;
}

function clearOrReplaceElement(doc: XmlDocument, root: XmlElement, name: string, mode: { clear?: boolean; replace?: string }): boolean {
  const elements = elementsByLocalName(root, name);
  if (mode.clear) {
    let changed = false;
    for (const element of elements) if (removeElement(element)) changed = true;
    return changed;
  }
  if (mode.replace !== undefined) {
    if (elements.length > 0) {
      appendTextElement(doc, elements[0], mode.replace);
      for (const extra of elements.slice(1)) removeElement(extra);
      return true;
    }
  }
  return false;
}

function applyCoreMetadataScrub(doc: XmlDocument, plan: MetadataScrubPlan): string[] {
  const root = doc.documentElement;
  if (!root) return [];
  const fields: string[] = [];
  if (plan.clearCreator && clearOrReplaceElement(doc, root, "creator", { clear: true })) fields.push("creator");
  if (plan.replaceCreator !== undefined && clearOrReplaceElement(doc, root, "creator", { replace: plan.replaceCreator })) fields.push("creator");
  if (plan.clearLastModifiedBy && clearOrReplaceElement(doc, root, "lastModifiedBy", { clear: true })) fields.push("lastModifiedBy");
  if (plan.replaceLastModifiedBy !== undefined && clearOrReplaceElement(doc, root, "lastModifiedBy", { replace: plan.replaceLastModifiedBy })) fields.push("lastModifiedBy");
  if (plan.clearTitle && clearOrReplaceElement(doc, root, "title", { clear: true })) fields.push("title");
  if (plan.clearSubject && clearOrReplaceElement(doc, root, "subject", { clear: true })) fields.push("subject");
  if (plan.clearKeywords && clearOrReplaceElement(doc, root, "keywords", { clear: true })) fields.push("keywords");
  if (plan.clearDescription && clearOrReplaceElement(doc, root, "description", { clear: true })) fields.push("description");
  if (plan.resetRevision && clearOrReplaceElement(doc, root, "revision", { clear: true })) fields.push("revision");
  if (plan.clearLastPrinted && clearOrReplaceElement(doc, root, "lastPrinted", { clear: true })) fields.push("lastPrinted");
  return fields;
}

function applyAppMetadataScrub(doc: XmlDocument, plan: MetadataScrubPlan): string[] {
  const root = doc.documentElement;
  if (!root) return [];
  const fields: string[] = [];
  if (plan.clearCompany && removeChildElementByName(doc, root, "Company")) fields.push("company");
  if (plan.clearManager && removeChildElementByName(doc, root, "Manager")) fields.push("manager");
  if (plan.resetTotalEditingTime && removeChildElementByName(doc, root, "TotalTime")) fields.push("totalEditingTime");
  return fields;
}

function patchTrackedChangesInDom(doc: XmlDocument): boolean {
  let changed = false;
  const transformChildren = (parent: XmlNode): void => {
    let child = parent.firstChild;
    while (child) {
      const next = child.nextSibling;
      if (child.nodeType === 1) {
        const element = child as XmlElement;
        const name = localNameOf(element);
        if (name === "del" || name === "moveFrom") {
          parent.removeChild(element);
          changed = true;
          child = next;
          continue;
        }
        if (name === "ins" || name === "moveTo") {
          transformChildren(element);
          let inner = element.firstChild;
          while (inner) {
            const innerNext = inner.nextSibling;
            parent.insertBefore(inner, element);
            inner = innerNext;
          }
          parent.removeChild(element);
          changed = true;
          child = next;
          continue;
        }
        transformChildren(element);
      }
      child = next;
    }
  };
  transformChildren(doc.documentElement ?? doc);
  return changed;
}

function isStoryPartPath(path: string): boolean {
  return /^word\/(?:document|header\d*|footer\d*|footnotes|endnotes)\.xml$/u.test(path);
}

export async function patchDocxDocument(
  bytesInput: Uint8Array | ArrayBuffer,
  document: PreflightDocument,
  plan: PatchPlan,
  options: { password?: string } = {},
): Promise<PatchOutcome> {
  const originalBytes = normalizeBytes(bytesInput);
  let workingBytes = originalBytes;
  let needsDecrypt = false;
  try {
    const sniff = await sniffPreflightFormat(originalBytes, document.fileName);
    if (sniff.encrypted) needsDecrypt = true;
  } catch (error) {
    if (error instanceof PreflightError && error.code === "ENCRYPTED_DOCUMENT") needsDecrypt = true;
    else throw error;
  }
  if (needsDecrypt) {
    if (!options.password) {
      throw new PreflightError("ENCRYPTED_DOCUMENT", localized("암호로 보호된 DOCX 문서입니다. 비밀번호를 입력해 주세요.", "This DOCX document is password-protected. Enter its password."));
    }
    try {
      workingBytes = normalizeBytes(await officeCrypto.decrypt(originalBytes, { password: options.password }));
    } catch (error) {
      throw new PreflightError("WRONG_PASSWORD", localized("문서 비밀번호가 올바르지 않습니다.", "The document password is incorrect."), error instanceof Error ? error.message : String(error));
    }
  }
  for (const patch of plan.textPatches) assertValidXmlPatchValue(patch.replacementText);
  const workingEntries: ZipArchiveEntry[] = (await readZipArchive(workingBytes)).map((entry) => ({ ...entry }));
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
      throw new PreflightError("CORRUPT_XML", localized("수정할 DOCX XML 파트를 찾지 못했습니다.", "The DOCX XML part to modify could not be found."), zipPath);
    }
    const dom = parseXmlStrict(decodeUtf8Strict(entry.bytes));
    domCache.set(zipPath, dom);
    return dom;
  };
  const markDirty = (zipPath: string) => {
    dirtyPaths.add(zipPath);
    intendedModifiedPaths.add(zipPath);
  };
  const removeEntryPath = (path: string): boolean => {
    if (removedPaths.has(path)) return true;
    if (!entryMap.has(path)) return false;
    removedPaths.add(path);
    intendedModifiedPaths.add(path);
    return true;
  };

  const { resolved, skipped, crossStyleBoundaryPatchIds } = resolveTextPatchOperations(document, plan, "docx");
  const applied = applyResolvedTextPatches({
    resolved,
    skipped,
    format: "docx",
    getDom,
    modifiedPaths: dirtyPaths,
  });
  for (const path of dirtyPaths) intendedModifiedPaths.add(path);

  let commentsRemovedCount = 0;
  if (plan.removeComments) {
    const commentPartPaths = workingEntries
      .filter((entry) => !entry.directory && /^word\/comments[^/]*\.xml$/u.test(entry.filename))
      .map((entry) => entry.filename);
    const commentRelsPaths = workingEntries
      .filter((entry) => !entry.directory && /^word\/_rels\/comments[^/]*\.rels$/u.test(entry.filename))
      .map((entry) => entry.filename);
    for (const path of commentPartPaths) {
      const entry = entryMap.get(path);
      if (entry?.bytes) {
        const dom = parseXmlStrict(decodeUtf8Strict(entry.bytes));
        commentsRemovedCount += elementsByLocalName(dom, "comment").length;
      }
      removeEntryPath(path);
    }
    for (const path of commentRelsPaths) removeEntryPath(path);
    const removedCommentTargets = new Set([...commentPartPaths, ...commentRelsPaths]);
    if (entryMap.has("[Content_Types].xml")) {
      const dom = getDom("[Content_Types].xml");
      let changed = false;
      for (const override of elementsByLocalName(dom, "Override")) {
        const partName = getAttributeValue(override, "PartName");
        if (!partName) continue;
        const normalized = partName.replace(/^\/+/u, "");
        if (commentPartPaths.includes(normalized)) {
          if (removeElement(override)) changed = true;
        }
      }
      if (changed) markDirty("[Content_Types].xml");
    }
    for (const entry of workingEntries) {
      if (entry.directory || !entry.bytes || removedPaths.has(entry.filename)) continue;
      if (!/\.rels$/iu.test(entry.filename)) continue;
      const dom = getDom(entry.filename);
      let changed = false;
      for (const relationship of elementsByLocalName(dom, "Relationship")) {
        const type = getAttributeValue(relationship, "Type") ?? "";
        const target = getAttributeValue(relationship, "Target") ?? "";
        const resolvedTarget = target ? resolveRelationshipTarget(entry.filename, target) : "";
        if (type.endsWith("/comments") || removedCommentTargets.has(resolvedTarget)) {
          if (removeElement(relationship)) changed = true;
        }
      }
      if (changed) markDirty(entry.filename);
    }
    const storyPaths = workingEntries
      .filter((entry) => !entry.directory && !removedPaths.has(entry.filename) && isStoryPartPath(entry.filename))
      .map((entry) => entry.filename);
    for (const path of storyPaths) {
      const dom = getDom(path);
      let changed = false;
      for (const markerName of ["commentRangeStart", "commentRangeEnd", "commentReference"]) {
        for (const marker of elementsByLocalName(dom, markerName)) {
          const parent = marker.parentNode;
          if (!parent) continue;
          removeElement(marker);
          changed = true;
          if (localNameOf(parent) === "r") {
            const remaining = directXmlChildElements(parent as XmlElement);
            const onlyProperties = remaining.every((child) => localNameOf(child) === "rPr");
            const text = (parent as XmlElement).textContent ?? "";
            if (onlyProperties && text.trim() === "") {
              removeElement(parent);
            }
          }
        }
      }
      if (changed) markDirty(path);
    }
  }

  const metadataScrubbedFields: string[] = [];
  if (plan.metadataScrub) {
    const scrub = plan.metadataScrub;
    if (entryMap.has("docProps/core.xml")) {
      const dom = getDom("docProps/core.xml");
      const fields = applyCoreMetadataScrub(dom, scrub);
      if (fields.length > 0) {
        metadataScrubbedFields.push(...fields);
        markDirty("docProps/core.xml");
      }
    }
    if (entryMap.has("docProps/app.xml")) {
      const dom = getDom("docProps/app.xml");
      const fields = applyAppMetadataScrub(dom, scrub);
      if (fields.length > 0) {
        metadataScrubbedFields.push(...fields);
        markDirty("docProps/app.xml");
      }
    }
    if (entryMap.has("docProps/custom.xml") && !removedPaths.has("docProps/custom.xml")) {
      const dom = getDom("docProps/custom.xml");
      const root = dom.documentElement;
      if (root) {
        const properties = elementsByLocalName(root, "property");
        const requestedNames = new Set((scrub.removeCustomPropertyNames ?? []).map((name) => name.toLowerCase()));
        const removeAll = scrub.removeAllCustomProperties === true;
        const toRemove = properties.filter((property) => {
          if (removeAll) return true;
          const name = getAttributeValue(property, "name");
          return name !== null && requestedNames.has(name.toLowerCase());
        });
        if (toRemove.length > 0) {
          const remainingCount = properties.length - toRemove.length;
          if (removeAll || remainingCount === 0) {
            removeEntryPath("docProps/custom.xml");
            if (entryMap.has("[Content_Types].xml")) {
              const contentTypes = getDom("[Content_Types].xml");
              let changed = false;
              for (const override of elementsByLocalName(contentTypes, "Override")) {
                const partName = getAttributeValue(override, "PartName")?.replace(/^\/+/u, "");
                if (partName === "docProps/custom.xml") {
                  if (removeElement(override)) changed = true;
                }
              }
              if (changed) markDirty("[Content_Types].xml");
            }
            if (entryMap.has("_rels/.rels")) {
              const rels = getDom("_rels/.rels");
              let changed = false;
              for (const relationship of elementsByLocalName(rels, "Relationship")) {
                const type = getAttributeValue(relationship, "Type") ?? "";
                const target = getAttributeValue(relationship, "Target") ?? "";
                if (type.endsWith("/custom-properties") || resolveRelationshipTarget("_rels/.rels", target) === "docProps/custom.xml") {
                  if (removeElement(relationship)) changed = true;
                }
              }
              if (changed) markDirty("_rels/.rels");
            }
            metadataScrubbedFields.push("customProperties");
            for (const property of toRemove) {
              const name = getAttributeValue(property, "name");
              if (name) metadataScrubbedFields.push(`custom:${name}`);
            }
          } else {
            let changed = false;
            for (const property of toRemove) {
              const name = getAttributeValue(property, "name");
              if (name) metadataScrubbedFields.push(`custom:${name}`);
              if (removeElement(property)) changed = true;
            }
            if (changed) markDirty("docProps/custom.xml");
          }
        }
      }
    }
  }

  let trackedChangesAccepted = false;
  if (plan.acceptAllTrackedChanges) {
    if (document.trackedChangeSummary.canAutoAcceptAll !== true) {
      skipped.push(makeSkippedPatch("FX5", "complex-tracked-changes"));
    } else {
      const storyPaths = workingEntries
        .filter((entry) => !entry.directory && !removedPaths.has(entry.filename) && isStoryPartPath(entry.filename))
        .map((entry) => entry.filename);
      let changedAny = false;
      for (const path of storyPaths) {
        const dom = getDom(path);
        if (patchTrackedChangesInDom(dom)) {
          markDirty(path);
          changedAny = true;
        }
      }
      trackedChangesAccepted = changedAny;
    }
  }

  let mediaExifStrippedCount = 0;
  if (plan.stripMediaExif) {
    for (const entry of workingEntries) {
      if (entry.directory || !entry.bytes || removedPaths.has(entry.filename)) continue;
      if (!entry.filename.startsWith("word/media/")) continue;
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
    const storyPaths = workingEntries
      .filter((entry) => !entry.directory && !removedPaths.has(entry.filename)
        && /^word\/(?:document|header\d*|footer\d*|comments[^/]*|footnotes|endnotes)\.xml$/u.test(entry.filename))
      .map((entry) => entry.filename);
    for (const path of storyPaths) {
      const dom = getDom(path);
      let changed = false;
      for (const elementName of ["docPr", "cNvPr"]) {
        for (const element of elementsByLocalName(dom, elementName)) {
          const descr = getAttributeValue(element, "descr");
          if (!descr) continue;
          const cleaned = cleanLocalPathText(descr);
          if (!cleaned.cleaned) continue;
          element.setAttribute("descr", cleaned.text);
          mediaAltPathsCleanedCount += 1;
          changed = true;
        }
      }
      if (changed) markDirty(path);
    }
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
  const zip = new JSZip();
  for (const entry of workingEntries) {
    if (entry.directory || removedPaths.has(entry.filename) || !entry.bytes) continue;
    zip.file(entry.filename, entry.bytes, { binary: true });
  }
  const patchedBytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 6 } });
  const verificationResult = await verifyPatchedArchive({
    format: "docx",
    originalBytes: workingBytes,
    patchedBytes,
    originalDocument: document,
    intendedModifiedPaths,
    appliedTextPatches: applied.appliedOperations.map((operation) => ({ originalText: operation.originalText, replacementText: operation.replacementText })),
    acceptAllTrackedApplied: trackedChangesAccepted,
    fileName: document.fileName,
  });
  const skippedPatches: SkippedPatchItem[] = [...skipped];
  return {
    bytes: patchedBytes,
    suggestedFileName: buildSuggestedFileName(document.fileName, "docx"),
    appliedTextPatchCount: applied.appliedCount,
    crossStyleBoundaryPatchIds,
    skippedPatches,
    metadataScrubbedFields: [...new Set(metadataScrubbedFields)],
    commentsRemovedCount,
    trackedChangesAccepted,
    previewTextRegenerated: false,
    previewImageRemoved: false,
    mediaExifStrippedCount,
    mediaAltPathsCleanedCount,
    verification: verificationResult.report,
    reparsedDocument: verificationResult.reparsedDocument,
  };
}

export async function patchDocx(
  bytesInput: Uint8Array | ArrayBuffer,
  document: PreflightDocument,
  plan: PatchPlan,
  options: { password?: string } = {},
): Promise<PatchOutcome> {
  return patchDocxDocument(bytesInput, document, plan, options);
}
