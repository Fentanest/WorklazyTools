import type { Element as XmlElement, Node as XmlNode } from "@xmldom/xmldom";

import { PreflightError, type LocalizedText, type PatchVerificationReport, type PreflightDocument } from "../types.ts";
import { parseDocxDocument } from "../parsers/docxParser.ts";
import { parseHwpxDocument } from "../parsers/hwpxParser.ts";
import {
  computeSha256Hex,
  decodeUtf8Strict,
  getAttributeValue,
  inspectZipMetadata,
  localNameOf,
  parseXmlStrict,
  readZipArchive,
  type ZipArchiveEntry,
} from "../parsers/formatSniffer.ts";

export interface AppliedTextPatchExpectation {
  originalText: string;
  replacementText: string;
}

export interface VerifyPatchedArchiveInput {
  format: "hwpx" | "docx";
  originalBytes: Uint8Array;
  patchedBytes: Uint8Array;
  originalDocument: PreflightDocument;
  intendedModifiedPaths: Iterable<string>;
  appliedTextPatches?: readonly AppliedTextPatchExpectation[];
  acceptAllTrackedApplied?: boolean;
  fileName?: string;
}

export interface VerifyPatchedArchiveResult {
  report: PatchVerificationReport;
  reparsedDocument: PreflightDocument;
}

function localized(ko: string, en: string): LocalizedText {
  return { ko, en };
}

function elementsByLocalName(root: XmlElement, name: string): XmlElement[] {
  const result: XmlElement[] = [];
  const visit = (node: XmlNode) => {
    let child = node.firstChild;
    while (child) {
      if (child.nodeType === 1) {
        const element = child as XmlElement;
        if (localNameOf(element) === name) result.push(element);
        visit(element);
      }
      child = child.nextSibling;
    }
  };
  visit(root);
  return result;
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

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let start = 0;
  while (true) {
    const index = haystack.indexOf(needle, start);
    if (index < 0) break;
    count += 1;
    start = index + needle.length;
  }
  return count;
}

function failVerification(errors: string[]): never {
  throw new PreflightError(
    "PATCH_VERIFICATION_FAILED",
    localized("패치 결과 자가검증을 통과하지 못했습니다.", "The patched archive failed self-verification."),
    errors.join(" | "),
  );
}

const HWPX_INLINE_CONTROLS = new Set(["tab", "lineBreak", "nbSpace", "fwSpace", "deleteBegin", "deleteEnd", "insertBegin", "insertEnd"]);

interface HwpxSectionSnapshot {
  revisionMarkers: string[];
  inlineControlSequences: string[][];
  revisionTexts: Array<{ kind: "delete" | "insert"; text: string }>;
}

function snapshotHwpxSection(xml: string): HwpxSectionSnapshot {
  const doc = parseXmlStrict(xml);
  const root = doc.documentElement;
  if (!root) throw new Error("section has no root element");
  const revisionMarkers: string[] = [];
  const inlineControlSequences: string[][] = [];
  const revisionTexts: Array<{ kind: "delete" | "insert"; text: string }> = [];
  let deleteDepth = 0;
  let insertDepth = 0;
  const visit = (node: XmlNode, tokens: string[] | null) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 3 || child.nodeType === 4) {
        if (tokens !== null && (deleteDepth > 0 || insertDepth > 0)) {
          const text = child.nodeValue ?? "";
          if (text) revisionTexts.push({ kind: deleteDepth > 0 ? "delete" : "insert", text });
        }
        continue;
      }
      if (child.nodeType !== 1) continue;
      const element = child as XmlElement;
      const name = localNameOf(element);
      if (name === "fieldBegin") {
        const type = (getAttributeValue(element, "type") ?? getAttributeValue(element, "fieldType") ?? "").toUpperCase();
        if (type === "MEMO") continue;
      }
      if (name === "memo") continue;
      if (tokens !== null && HWPX_INLINE_CONTROLS.has(name)) tokens.push(name);
      if (name === "deleteBegin") {
        revisionMarkers.push(name);
        deleteDepth += 1;
        continue;
      }
      if (name === "deleteEnd") {
        revisionMarkers.push(name);
        deleteDepth = Math.max(0, deleteDepth - 1);
        continue;
      }
      if (name === "insertBegin") {
        revisionMarkers.push(name);
        insertDepth += 1;
        continue;
      }
      if (name === "insertEnd") {
        revisionMarkers.push(name);
        insertDepth = Math.max(0, insertDepth - 1);
        continue;
      }
      if (name === "t") {
        const childTokens: string[] = [];
        visit(element, childTokens);
        inlineControlSequences.push(childTokens);
        continue;
      }
      visit(element, tokens);
    }
  };
  visit(root, null);
  return { revisionMarkers, inlineControlSequences, revisionTexts };
}

export async function verifyPatchedArchive(input: VerifyPatchedArchiveInput): Promise<VerifyPatchedArchiveResult> {
  const errors: string[] = [];
  const fileName = input.fileName ?? input.originalDocument.fileName;
  const report: PatchVerificationReport = {
    passed: false,
    reparseOk: false,
    xmlWellFormed: false,
    unchangedEntriesVerified: 0,
    mutatedUnintendedEntries: [],
    errors,
  };
  let reparsedDocument: PreflightDocument | undefined;
  try {
    reparsedDocument = input.format === "hwpx"
      ? await parseHwpxDocument(input.patchedBytes, fileName)
      : await parseDocxDocument(input.patchedBytes, fileName);
    report.reparseOk = true;
  } catch (error) {
    report.reparseOk = false;
    errors.push(`reparse failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  let patchedEntries: ZipArchiveEntry[];
  try {
    patchedEntries = await readZipArchive(input.patchedBytes);
  } catch (error) {
    errors.push(`patched archive unreadable: ${error instanceof Error ? error.message : String(error)}`);
    failVerification(errors);
  }
  let xmlWellFormed = true;
  for (const entry of patchedEntries) {
    if (entry.directory || entry.encrypted) continue;
    if (!/\.(?:xml|rels|hpf)$/iu.test(entry.filename)) continue;
    if (!entry.bytes) {
      xmlWellFormed = false;
      errors.push(`missing bytes for XML part ${entry.filename}`);
      continue;
    }
    try {
      const xml = decodeUtf8Strict(entry.bytes);
      parseXmlStrict(xml);
    } catch (error) {
      xmlWellFormed = false;
      errors.push(`XML not well formed: ${entry.filename}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  report.xmlWellFormed = xmlWellFormed;

  if (input.format === "hwpx") {
    try {
      const metadata = await inspectZipMetadata(input.patchedBytes);
      const first = metadata[0];
      const valid = first !== undefined && first.filename === "mimetype" && !first.directory
        && (first.compressionMethod === 0 || first.compressedSize === first.uncompressedSize);
      report.hwpxMimetypeFirstStore = valid;
      if (!valid) errors.push("HWPX mimetype is not the first STORED entry");
    } catch (error) {
      report.hwpxMimetypeFirstStore = false;
      errors.push(`HWPX entry inspection failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (input.format === "docx") {
    let dangling = 0;
    const fileNames = new Set(patchedEntries.filter((entry) => !entry.directory).map((entry) => entry.filename));
    const contentTypes = patchedEntries.find((entry) => entry.filename === "[Content_Types].xml");
    if (contentTypes?.bytes) {
      try {
        const doc = parseXmlStrict(decodeUtf8Strict(contentTypes.bytes));
        const root = doc.documentElement;
        if (root) {
          for (const override of elementsByLocalName(root, "Override")) {
            const partName = getAttributeValue(override, "PartName");
            if (!partName) continue;
            const path = partName.replace(/^\/+/u, "");
            if (path === "[Content_Types].xml") continue;
            if (!fileNames.has(path)) dangling += 1;
          }
        }
      } catch (error) {
        errors.push(`[Content_Types].xml could not be verified: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    for (const entry of patchedEntries) {
      if (entry.directory || !entry.bytes) continue;
      if (!/\.rels$/iu.test(entry.filename)) continue;
      try {
        const doc = parseXmlStrict(decodeUtf8Strict(entry.bytes));
        const root = doc.documentElement;
        if (!root) continue;
        for (const relationship of elementsByLocalName(root, "Relationship")) {
          const targetMode = getAttributeValue(relationship, "TargetMode") ?? "Internal";
          if (/^external$/iu.test(targetMode)) continue;
          const target = getAttributeValue(relationship, "Target");
          if (!target) continue;
          if (target.startsWith("#")) continue;
          const resolved = resolveRelationshipTarget(entry.filename, target);
          if (!fileNames.has(resolved)) dangling += 1;
        }
      } catch (error) {
        errors.push(`relationships could not be verified: ${entry.filename}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    report.docxDanglingRefsCount = dangling;
    if (dangling > 0) errors.push(`DOCX dangling references: ${dangling}`);
  }

  const intended = new Set(input.intendedModifiedPaths);
  let originalEntries: ZipArchiveEntry[] = [];
  try {
    originalEntries = await readZipArchive(input.originalBytes);
  } catch (error) {
    errors.push(`original archive unreadable: ${error instanceof Error ? error.message : String(error)}`);
  }
  const patchedMap = new Map<string, ZipArchiveEntry>();
  for (const entry of patchedEntries) if (!entry.directory) patchedMap.set(entry.filename, entry);
  const originalMap = new Map<string, ZipArchiveEntry>();
  for (const entry of originalEntries) if (!entry.directory) originalMap.set(entry.filename, entry);
  if (input.format === "hwpx") {
    const sectionPaths = [...new Set([...originalMap.keys(), ...patchedMap.keys()])]
      .filter((filename) => /^Contents\/section\d+\.xml$/u.test(filename))
      .sort();
    for (const sectionPath of sectionPaths) {
      const originalEntry = originalMap.get(sectionPath);
      const patchedEntry = patchedMap.get(sectionPath);
      if (!originalEntry?.bytes || !patchedEntry?.bytes) {
        errors.push(`HWPX section entry missing for revision verification: ${sectionPath}`);
        continue;
      }
      try {
        const before = snapshotHwpxSection(decodeUtf8Strict(originalEntry.bytes));
        const after = snapshotHwpxSection(decodeUtf8Strict(patchedEntry.bytes));
        if (before.revisionMarkers.join(",") !== after.revisionMarkers.join(",")) {
          errors.push(`HWPX tracked-change marker sequence changed: ${sectionPath}`);
        }
        if (JSON.stringify(before.revisionTexts) !== JSON.stringify(after.revisionTexts)) {
          errors.push(`HWPX tracked-change region text changed: ${sectionPath}`);
        }
        if (JSON.stringify(before.inlineControlSequences) !== JSON.stringify(after.inlineControlSequences)) {
          errors.push(`HWPX inline control marker sequence changed: ${sectionPath}`);
        }
      } catch (error) {
        errors.push(`HWPX section revision verification failed: ${sectionPath}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  const mutated: string[] = [];
  let unchangedVerified = 0;
  for (const [filename, originalEntry] of originalMap) {
    if (intended.has(filename)) continue;
    const patchedEntry = patchedMap.get(filename);
    if (!patchedEntry || !patchedEntry.bytes || !originalEntry.bytes) {
      mutated.push(filename);
      continue;
    }
    const beforeHash = await computeSha256Hex(originalEntry.bytes);
    const afterHash = await computeSha256Hex(patchedEntry.bytes);
    if (beforeHash !== afterHash) mutated.push(filename);
    else unchangedVerified += 1;
  }
  for (const filename of patchedMap.keys()) {
    if (!originalMap.has(filename) && !intended.has(filename)) mutated.push(filename);
  }
  report.unchangedEntriesVerified = unchangedVerified;
  report.mutatedUnintendedEntries = mutated;
  if (mutated.length > 0) errors.push(`unintended entry mutation: ${mutated.join(", ")}`);

  const storyXmlTexts = patchedEntries
    .filter((entry) => entry.bytes && /^word\/(?:document|header\d*|footer\d*|footnotes|endnotes|comments)\.xml$/u.test(entry.filename))
    .map((entry) => new TextDecoder("utf-8").decode(entry.bytes));
  if (input.format === "docx") {
    let trackedRemaining = 0;
    for (const xml of storyXmlTexts) {
      trackedRemaining += (xml.match(/<w:(?:ins|del)\b/gu) ?? []).length;
    }
    report.trackedChangesRemainingCount = trackedRemaining;
    if (input.acceptAllTrackedApplied && trackedRemaining > 0) {
      errors.push(`tracked changes remain after FX5: ${trackedRemaining}`);
    }
  }

  if (reparsedDocument && input.appliedTextPatches && input.appliedTextPatches.length > 0) {
    const reparsedText = reparsedDocument.segments.map((segment) => segment.text).join("\n");
    const originalTextAll = input.originalDocument.segments.map((segment) => segment.text).join("\n");
    for (const patch of input.appliedTextPatches) {
      if (patch.replacementText) {
        if (!reparsedText.includes(patch.replacementText)) {
          errors.push(`applied patch replacement missing: ${patch.replacementText.slice(0, 40)}`);
        }
      } else if (patch.originalText) {
        const beforeCount = countOccurrences(originalTextAll, patch.originalText);
        const afterCount = countOccurrences(reparsedText, patch.originalText);
        if (afterCount >= beforeCount) {
          errors.push(`applied deletion still present: ${patch.originalText.slice(0, 40)}`);
        }
      }
    }
  }

  if (errors.length > 0 || !reparsedDocument || !report.reparseOk || !report.xmlWellFormed) {
    report.passed = false;
    report.errors = errors;
    failVerification(errors.length > 0 ? errors : ["verification failed"]);
  }
  report.passed = true;
  return { report, reparsedDocument };
}
