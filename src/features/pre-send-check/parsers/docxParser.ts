import type { Document as XmlDocument, Element as XmlElement, Node as XmlNode } from "@xmldom/xmldom";
import officeCrypto from "officecrypto-tool";

import { computeWordTableRowGridLayout, iterWordStoryBlocks } from "../../document-compare/pageView/wordMarkedDocx.ts";
import {
  PreflightError,
  type LocalizedText,
  type PatchTarget,
  type PreflightCapabilities,
  type PreflightDocument,
  type PreflightDynamicField,
  type PreflightEmbeddedObject,
  type PreflightLinkItem,
  type PreflightMetadata,
  type PreflightSegment,
  type PreflightTrackedChangeSummary,
  type StoryZone,
  type TableCoordinate,
  type TextRunSpan,
} from "../types.ts";
import {
  classifyLinkTarget,
  computeSha256Hex,
  decodeUtf8Strict,
  getAttributeValue,
  getDeclaredExtension,
  localNameOf,
  normalizeBytes,
  parseXmlStrict,
  readZipArchive,
  serializeXml,
  sniffPreflightFormat,
  type ZipArchiveEntry,
} from "./formatSniffer.ts";
import { collectAttachmentMentionsFromSegments } from "./hwpxParser.ts";
import { detectImageMime, scanMediaExif, type MediaExifInput } from "./mediaExifScanner.ts";

const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const APPROVAL_KEYWORD = /^(?:담당|기안|작성|검토|협조|심사|전결|결재|승인|팀장|실장|부장|과장|본부장|센터장|Prepared|Reviewed|Approved|Approver|Drafter|Manager|Director|Reviewer|Confirmer)$/u;
const COMPLEX_TRACK_TAGS = new Set([
  "moveFrom", "moveTo", "tblPrChange", "tblGridChange", "trPrChange", "tcPrChange",
  "pPrChange", "sectPrChange", "rPrChange", "tblPrExChange", "cellIns", "cellDel", "cellMerge",
]);
const ALLOWED_TRACK_CHILDREN = new Set([
  "r", "proofErr", "bookmarkStart", "bookmarkEnd", "commentRangeStart", "commentRangeEnd",
  "commentReference", "lastRenderedPageBreak", "noProof", "permStart", "permEnd",
]);
const IMAGE_MEDIA_EXTENSION = /\.(?:jpe?g|png|gif|webp|tiff?|bmp|svg|emf|wmf)$/iu;

function localized(ko: string, en: string): LocalizedText {
  return { ko, en };
}

function elementsByLocalName(root: XmlNode, name: string): XmlElement[] {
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

function directElements(parent: XmlNode, name?: string): XmlElement[] {
  const result: XmlElement[] = [];
  for (let child = parent.firstChild; child; child = child.nextSibling) {
    if (child.nodeType !== 1) continue;
    if (name === undefined || localNameOf(child) === name) result.push(child as XmlElement);
  }
  return result;
}

function firstChild(parent: XmlNode, name: string): XmlElement | null {
  for (let child = parent.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1 && localNameOf(child) === name) return child as XmlElement;
  }
  return null;
}

function nearestAncestor(node: XmlNode, name: string): XmlElement | undefined {
  let current = node.parentNode;
  while (current) {
    if (current.nodeType === 1 && localNameOf(current) === name) return current as XmlElement;
    current = current.parentNode;
  }
  return undefined;
}

function hasAncestor(node: XmlNode, name: string): boolean {
  return nearestAncestor(node, name) !== undefined;
}

function descendantsByLocalName(root: XmlNode, name: string): XmlElement[] {
  return elementsByLocalName(root, name);
}

function textContentOf(element: XmlElement): string {
  let text = "";
  const visit = (node: XmlNode) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 3 || child.nodeType === 4) text += child.nodeValue ?? "";
      else if (child.nodeType === 1) visit(child);
    }
  };
  visit(element);
  return text;
}

function buildElementPath(element: XmlElement, root: XmlElement): number[] {
  const path: number[] = [];
  let current: XmlNode = element;
  while (current !== root && current.parentNode) {
    const parent = current.parentNode;
    const siblings = directElements(parent);
    const index = siblings.indexOf(current as XmlElement);
    if (index < 0) break;
    path.unshift(index);
    current = parent;
  }
  return path;
}

function directTextNodes(element: XmlElement): XmlNode[] {
  const nodes: XmlNode[] = [];
  for (let child = element.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 3 || child.nodeType === 4) nodes.push(child);
  }
  return nodes;
}

function getWAttr(element: XmlElement, name: string): string | null {
  const nsValue = element.getAttributeNS(W_NS, name);
  if (nsValue !== null && nsValue !== "") return nsValue;
  const prefixed = element.getAttribute(`w:${name}`);
  if (prefixed !== null && prefixed !== "") return prefixed;
  return getAttributeValue(element, name);
}

function getRelAttr(element: XmlElement, name: string): string | null {
  const nsValue = element.getAttributeNS(R_NS, name);
  if (nsValue !== null && nsValue !== "") return nsValue;
  const prefixed = element.getAttribute(`r:${name}`);
  if (prefixed !== null && prefixed !== "") return prefixed;
  return getAttributeValue(element, name);
}

function isTrueProperty(element: XmlElement | null): boolean {
  if (!element) return false;
  const val = getWAttr(element, "val");
  if (val === null) return true;
  return !/^(?:0|false|off|none)$/iu.test(val);
}

interface Relationship {
  id: string;
  type: string;
  target: string;
  targetMode: string;
  partPath: string;
  relsPath: string;
}

function parseRelationships(entries: readonly ZipArchiveEntry[]): { relsByPart: Map<string, Map<string, Relationship>>; all: Relationship[] } {
  const relsByPart = new Map<string, Map<string, Relationship>>();
  const all: Relationship[] = [];
  for (const entry of entries) {
    if (entry.directory || !entry.bytes) continue;
    if (!/^(?:word\/_rels\/[^/]+\.rels|_rels\/\.rels)$/u.test(entry.filename)) continue;
    const doc = parseXmlStrict(decodeUtf8Strict(entry.bytes));
    const root = doc.documentElement;
    if (!root) continue;
    const partPath = entry.filename === "_rels/.rels"
      ? ""
      : `word/${entry.filename.slice("word/_rels/".length).replace(/\.rels$/u, "")}`;
    const map = relsByPart.get(partPath) ?? new Map<string, Relationship>();
    for (const rel of elementsByLocalName(root, "Relationship")) {
      const id = getAttributeValue(rel, "Id") ?? getAttributeValue(rel, "id");
      const type = getAttributeValue(rel, "Type") ?? "";
      const target = getAttributeValue(rel, "Target") ?? "";
      const targetMode = getAttributeValue(rel, "TargetMode") ?? "Internal";
      if (!id) continue;
      const relationship: Relationship = { id, type, target, targetMode, partPath, relsPath: entry.filename };
      map.set(id, relationship);
      all.push(relationship);
    }
    relsByPart.set(partPath, map);
  }
  return { relsByPart, all };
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
  const parts = `${baseDir}${cleaned}`.split("/");
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  return stack.join("/");
}

function parseMetadata(entries: Map<string, ZipArchiveEntry>): PreflightMetadata {
  const metadata: PreflightMetadata = { status: "absent", customProperties: [], hasPreviewImage: false };
  let present = false;
  const core = entries.get("docProps/core.xml");
  if (core?.bytes) {
    present = true;
    const doc = parseXmlStrict(decodeUtf8Strict(core.bytes));
    const root = doc.documentElement;
    if (root) {
      const read = (name: string) => {
        const element = elementsByLocalName(root, name)[0];
        const value = element ? textContentOf(element).trim() : "";
        return value || undefined;
      };
      const title = read("title");
      if (title) metadata.title = title;
      const subject = read("subject");
      if (subject) metadata.subject = subject;
      const creator = read("creator");
      if (creator) metadata.creator = creator;
      const lastModifiedBy = read("lastModifiedBy");
      if (lastModifiedBy) metadata.lastModifiedBy = lastModifiedBy;
      const keywords = read("keywords");
      if (keywords) metadata.keywords = keywords;
      const description = read("description");
      if (description) metadata.description = description;
      const created = read("created");
      if (created) metadata.createdAt = created;
      const modified = read("modified");
      if (modified) metadata.modifiedAt = modified;
      const lastPrinted = read("lastPrinted");
      if (lastPrinted) metadata.lastPrintedAt = lastPrinted;
      const revision = read("revision");
      if (revision) metadata.revision = revision;
    }
  }
  const app = entries.get("docProps/app.xml");
  if (app?.bytes) {
    present = true;
    const doc = parseXmlStrict(decodeUtf8Strict(app.bytes));
    const root = doc.documentElement;
    if (root) {
      const read = (name: string) => {
        const element = elementsByLocalName(root, name)[0];
        const value = element ? textContentOf(element).trim() : "";
        return value || undefined;
      };
      const company = read("Company");
      if (company) metadata.company = company;
      const manager = read("Manager");
      if (manager) metadata.manager = manager;
      const application = read("Application");
      if (application) metadata.application = application;
      const template = read("Template");
      if (template) metadata.template = template;
      const totalTime = read("TotalTime");
      if (totalTime) metadata.totalEditingTime = totalTime;
      const revision = read("Revision");
      if (revision && !metadata.revision) metadata.revision = revision;
    }
  }
  const custom = entries.get("docProps/custom.xml");
  if (custom?.bytes) {
    present = true;
    const doc = parseXmlStrict(decodeUtf8Strict(custom.bytes));
    const root = doc.documentElement;
    if (root) {
      for (const property of elementsByLocalName(root, "property")) {
        const name = getAttributeValue(property, "name");
        if (!name) continue;
        let value = "";
        for (const child of directElements(property)) {
          value = textContentOf(child);
          break;
        }
        if (!value) value = textContentOf(property);
        metadata.customProperties.push({ name, value: value.trim() });
      }
    }
  }
  metadata.status = present ? "ok" : "absent";
  return metadata;
}

interface TableMeta {
  tableNumber: number;
  rowCount: number;
  colCount: number;
  isApprovalBoxCandidate: boolean;
}

interface CellMeta {
  table: TableMeta;
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
}

function locationFor(zone: StoryZone, paragraphIndex: number, cell: CellMeta | undefined): LocalizedText {
  if (cell) {
    return localized(
      `표 ${cell.table.tableNumber} · ${cell.row + 1}행 ${cell.col + 1}열`,
      `Table ${cell.table.tableNumber}, row ${cell.row + 1}, col ${cell.col + 1}`,
    );
  }
  switch (zone) {
    case "header":
      return localized(`머리말 ${paragraphIndex}번째 문단`, `Header paragraph ${paragraphIndex}`);
    case "footer":
      return localized(`꼬리말 ${paragraphIndex}번째 문단`, `Footer paragraph ${paragraphIndex}`);
    case "footnote":
      return localized(`각주 ${paragraphIndex}번째 문단`, `Footnote paragraph ${paragraphIndex}`);
    case "endnote":
      return localized(`미주 ${paragraphIndex}번째 문단`, `Endnote paragraph ${paragraphIndex}`);
    case "comment":
      return localized(`댓글 ${paragraphIndex}번째 문단`, `Comment paragraph ${paragraphIndex}`);
    case "hidden-text":
      return localized(`숨은 텍스트 ${paragraphIndex}번째 문단`, `Hidden text paragraph ${paragraphIndex}`);
    case "textbox":
      return localized(`글상자 ${paragraphIndex}번째 문단`, `Text box paragraph ${paragraphIndex}`);
    default:
      return localized(`본문 ${paragraphIndex}번째 문단`, `Body paragraph ${paragraphIndex}`);
  }
}

function cellText(cell: XmlElement): string {
  let text = "";
  const visit = (node: XmlNode) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      const element = child as XmlElement;
      const name = localNameOf(element);
      if (name === "tbl") continue;
      if (name === "t" || name === "delText") {
        for (const textNode of directTextNodes(element)) text += textNode.nodeValue ?? "";
        continue;
      }
      visit(element);
    }
  };
  visit(cell);
  return text;
}

function classifyPartZone(partPath: string): StoryZone {
  if (/^word\/header\d*\.xml$/u.test(partPath)) return "header";
  if (/^word\/footer\d*\.xml$/u.test(partPath)) return "footer";
  if (partPath === "word/footnotes.xml") return "footnote";
  if (partPath === "word/endnotes.xml") return "endnote";
  if (partPath === "word/comments.xml") return "comment";
  return "body";
}

function isSeparatorNote(paragraph: XmlElement): boolean {
  const noteParent = nearestAncestor(paragraph, "footnote") ?? nearestAncestor(paragraph, "endnote");
  if (!noteParent) return false;
  const type = getWAttr(noteParent, "type");
  if (type && /separator|continuation/iu.test(type)) return true;
  const id = getWAttr(noteParent, "id");
  if (id === "-1" || id === "0") return true;
  return false;
}

function fieldKindForInstruction(instruction: string): { kind?: PreflightDynamicField["kind"]; linkKind?: "hyperlink" | "image" } {
  const trimmed = instruction.trim();
  const token = /^([A-Za-z_]+)/u.exec(trimmed)?.[1]?.toUpperCase() ?? "";
  if (token === "CREATEDATE") return {};
  if (token === "HYPERLINK") return { linkKind: "hyperlink" };
  if (token === "INCLUDEPICTURE") return { linkKind: "image" };
  switch (token) {
    case "DATE":
    case "PRINTDATE":
    case "SAVEDATE":
      return { kind: "date" };
    case "TIME":
      return { kind: "time" };
    case "AUTHOR":
      return { kind: "author" };
    case "LASTSAVEDBY":
      return { kind: "last-saved-by" };
    case "USERNAME":
    case "USERINITIALS":
      return { kind: "username" };
    case "FILENAME":
      return { kind: "filename" };
    case "DOCPROPERTY":
      return { kind: "docproperty" };
    default:
      return {};
  }
}

function extractFieldTarget(instruction: string): string {
  const quoted = /"([^"]+)"/u.exec(instruction);
  if (quoted) return quoted[1].trim();
  const after = instruction.trim().replace(/^[A-Za-z_]+\s*/u, "").trim();
  return after;
}

function classifyZoneForElement(element: XmlElement, baseZone: StoryZone): StoryZone {
  if (hasAncestor(element, "comment")) return "comment";
  if (hasAncestor(element, "footnote")) return "footnote";
  if (hasAncestor(element, "endnote")) return "endnote";
  if (hasAncestor(element, "tc")) return "table-cell";
  if (hasAncestor(element, "hdr")) return "header";
  if (hasAncestor(element, "ftr")) return "footer";
  if (hasAncestor(element, "txbxContent")) return "textbox";
  return baseZone;
}

interface StoryPart {
  path: string;
  doc: XmlDocument;
  root: XmlElement;
  baseZone: StoryZone;
  rels: Map<string, Relationship>;
}

interface ProcessingState {
  segments: PreflightSegment[];
  links: PreflightLinkItem[];
  dynamicFields: PreflightDynamicField[];
  embeddedObjects: PreflightEmbeddedObject[];
  mediaRefs: Map<string, { altText?: string; originalName?: string; inApprovalBox?: boolean }>;
  cellApproval: Map<XmlElement, boolean>;
  paragraphCounters: Map<string, number>;
  segmentCounter: number;
  tableCounter: number;
  commentCounter: number;
  handledSdt: Set<XmlElement>;
  stats: { hasInsertions: boolean; hasDeletions: boolean };
  registerLink: (link: PreflightLinkItem) => void;
}

function buildTableMeta(root: XmlElement): { cellMetas: Map<XmlElement, CellMeta> } {
  const cellMetas = new Map<XmlElement, CellMeta>();
  let tableNumber = 0;
  const visitTables = (container: XmlElement, outerCell: CellMeta | undefined) => {
    for (const block of iterWordStoryBlocks(container)) {
      if (localNameOf(block) === "tbl") {
        tableNumber += 1;
        const rows = directElements(block, "tr");
        const grid = firstChild(block, "tblGrid");
        const gridCount = grid ? directElements(grid, "gridCol").length : 0;
        const layout = computeWordTableRowGridLayout(rows, gridCount);
        const rawCells: Array<{ cell: XmlElement; row: number; col: number; rowSpan: number; colSpan: number }> = [];
        let colCount = 0;
        for (let rowIndex = 0; rowIndex < layout.length; rowIndex += 1) {
          for (const placed of layout[rowIndex]) {
            let rowSpan = 1;
            if (placed.vMerge === "restart") {
              for (let nextRow = rowIndex + 1; nextRow < layout.length; nextRow += 1) {
                const continuation = layout[nextRow].find((candidate) => candidate.gridCol === placed.gridCol);
                if (continuation?.vMerge === "continue") rowSpan += 1;
                else break;
              }
            }
            colCount = Math.max(colCount, placed.gridCol + placed.span);
            rawCells.push({ cell: placed.cell, row: rowIndex, col: placed.gridCol, rowSpan, colSpan: placed.span });
          }
        }
        const rowCount = rows.length;
        const approvalMatches = rawCells.filter(({ cell }) => APPROVAL_KEYWORD.test(cellText(cell).trim())).length;
        const isApprovalBoxCandidate = rowCount >= 2 && rowCount <= 5 && colCount >= 2 && colCount <= 8 && approvalMatches >= 2;
        const meta: TableMeta = { tableNumber, rowCount, colCount, isApprovalBoxCandidate };
        for (const raw of rawCells) {
          const cellMeta: CellMeta = {
            table: meta,
            row: raw.row,
            col: raw.col,
            rowSpan: raw.rowSpan,
            colSpan: raw.colSpan,
          };
          cellMetas.set(raw.cell, cellMeta);
          visitTables(raw.cell, cellMeta);
        }
      }
    }
  };
  visitTables(root, undefined);
  return { cellMetas };
}

function sideTextOfSimpleField(element: XmlElement): string {
  return textContentOf(element);
}

function parseStoryPart(
  part: StoryPart,
  entries: Map<string, ZipArchiveEntry>,
  state: ProcessingState,
  relsByPart: Map<string, Map<string, Relationship>>,
): void {
  const root = part.root;
  const container = part.path === "word/document.xml" ? elementsByLocalName(root, "body")[0] ?? root : root;
  const { cellMetas } = buildTableMeta(container);
  for (const [cell, meta] of cellMetas) state.cellApproval.set(cell, meta.table.isApprovalBoxCandidate);

  const processBlocks = (currentContainer: XmlElement, cellMeta: CellMeta | undefined, commentAuthor: string | undefined, commentCreatedAt: string | undefined) => {
    for (const block of iterWordStoryBlocks(currentContainer)) {
      const blockName = localNameOf(block);
      if (blockName === "tbl") {
        state.tableCounter += 1;
        const rows = directElements(block, "tr");
        const grid = firstChild(block, "tblGrid");
        const gridCount = grid ? directElements(grid, "gridCol").length : 0;
        const layout = computeWordTableRowGridLayout(rows, gridCount);
        const cellsForTable: CellMeta[] = [];
        let colCount = 0;
        for (let rowIndex = 0; rowIndex < layout.length; rowIndex += 1) {
          for (const placed of layout[rowIndex]) {
            let rowSpan = 1;
            if (placed.vMerge === "restart") {
              for (let nextRow = rowIndex + 1; nextRow < layout.length; nextRow += 1) {
                const continuation = layout[nextRow].find((candidate) => candidate.gridCol === placed.gridCol);
                if (continuation?.vMerge === "continue") rowSpan += 1;
                else break;
              }
            }
            colCount = Math.max(colCount, placed.gridCol + placed.span);
            cellsForTable.push({
              table: { tableNumber: state.tableCounter, rowCount: rows.length, colCount: 0, isApprovalBoxCandidate: false },
              row: rowIndex,
              col: placed.gridCol,
              rowSpan,
              colSpan: placed.span,
            });
          }
        }
        const approvalMatches = cellsForTable.filter((meta, index) => {
          const allCells = layout.flat();
          return APPROVAL_KEYWORD.test(cellText(allCells[index].cell).trim());
        }).length;
        const isApprovalBoxCandidate = rows.length >= 2 && rows.length <= 5 && colCount >= 2 && colCount <= 8 && approvalMatches >= 2;
        const tableMeta: TableMeta = { tableNumber: state.tableCounter, rowCount: rows.length, colCount, isApprovalBoxCandidate };
        let flatIndex = 0;
        for (let rowIndex = 0; rowIndex < layout.length; rowIndex += 1) {
          for (const placed of layout[rowIndex]) {
            const cellMetaForTable = cellsForTable[flatIndex];
            flatIndex += 1;
            cellMetaForTable.table = tableMeta;
            state.cellApproval.set(placed.cell, isApprovalBoxCandidate);
            processBlocks(placed.cell, cellMetaForTable, commentAuthor, commentCreatedAt);
          }
        }
        continue;
      }
      if (blockName !== "p") continue;
      if (part.baseZone === "footnote" || part.baseZone === "endnote") {
        if (isSeparatorNote(block)) continue;
      }
      processParagraph(block, cellMeta, commentAuthor, commentCreatedAt, part, state, entries, relsByPart);
    }
  };

  if (part.path === "word/comments.xml") {
    for (const comment of elementsByLocalName(root, "comment")) {
      state.commentCounter += 1;
      const author = getWAttr(comment, "author") ?? undefined;
      const createdAt = getWAttr(comment, "date") ?? undefined;
      processBlocks(comment, undefined, author, createdAt);
    }
  } else if (part.baseZone === "footnote" || part.baseZone === "endnote") {
    const noteName = part.baseZone === "footnote" ? "footnote" : "endnote";
    for (const note of directElements(root, noteName)) {
      const type = getWAttr(note, "type");
      const id = getWAttr(note, "id");
      if ((type && /separator|continuation/iu.test(type)) || id === "-1" || id === "0") continue;
      processBlocks(note, undefined, undefined, undefined);
    }
  } else {
    processBlocks(container, undefined, undefined, undefined);
  }
}

interface FieldContext {
  instruction: string;
  phase: "instr" | "result";
  classified: boolean;
  nonPatchableKind?: TextRunSpan["nonPatchableKind"];
  dynamic?: PreflightDynamicField;
  link?: PreflightLinkItem;
  resultText: string;
}

function processParagraph(
  paragraph: XmlElement,
  cellMeta: CellMeta | undefined,
  commentAuthor: string | undefined,
  commentCreatedAt: string | undefined,
  part: StoryPart,
  state: ProcessingState,
  entries: Map<string, ZipArchiveEntry>,
  relsByPart: Map<string, Map<string, Relationship>>,
): void {
  const baseZone: StoryZone = cellMeta ? "table-cell" : part.baseZone;
  const commentCount = commentAuthor !== undefined ? state.commentCounter : 0;
  void commentCount;
  const counterKey = `${part.path}:${baseZone}:${cellMeta?.table.tableNumber ?? 0}:${cellMeta?.row ?? 0}:${cellMeta?.col ?? 0}`;
  const paragraphIndex = (state.paragraphCounters.get(counterKey) ?? 0) + 1;
  state.paragraphCounters.set(counterKey, paragraphIndex);
  const baseLocation = locationFor(baseZone, paragraphIndex, cellMeta);
  const collected: Array<{ span: TextRunSpan; zone: StoryZone }> = [];
  const fields: FieldContext[] = [];
  const hyperlinkDepth = { value: 0 };
  const insMeta: { value?: { author?: string; date?: string } } = {};
  const delMeta: { value?: { author?: string; date?: string } } = {};
  const root = part.root;
  const paragraphHidden = false;

  const classifyField = (context: FieldContext) => {
    if (context.classified) return;
    context.classified = true;
    const instruction = context.instruction;
    const type = fieldKindForInstruction(instruction);
    if (type.linkKind) {
      const target = extractFieldTarget(instruction);
      context.nonPatchableKind = "field";
      if (target) {
        const kind = type.linkKind === "image" ? "external-media" as const : classifyLinkTarget(target);
        const link: PreflightLinkItem = {
          kind,
          target,
          zone: baseZone,
          location: baseLocation,
          zipPath: part.path,
        };
        context.link = link;
        state.links.push(link);
      }
      return;
    }
    context.nonPatchableKind = "field";
    if (type.kind) {
      const dynamicField: PreflightDynamicField = {
        kind: type.kind,
        fieldCode: instruction.trim(),
        zone: baseZone,
        location: baseLocation,
      };
      context.dynamic = dynamicField;
      state.dynamicFields.push(dynamicField);
    }
  };
  const finalizeField = (context: FieldContext) => {
    classifyField(context);
    if (context.link) {
      const text = context.resultText.trim();
      if (text) context.link.visibleText = text;
    }
    if (context.dynamic && context.resultText.trim()) context.dynamic.currentValue = context.resultText.trim();
  };
  const fieldNonPatchable = (): TextRunSpan["nonPatchableKind"] | undefined => {
    const active = fields[fields.length - 1];
    if (!active) return undefined;
    classifyField(active);
    return active.nonPatchableKind ?? "field";
  };
  const activeFieldForText = (): FieldContext | undefined => {
    const active = fields[fields.length - 1];
    if (!active) return undefined;
    classifyField(active);
    return active.phase === "result" ? active : undefined;
  };

  const addRun = (
    text: string,
    kind: { patchTarget?: PatchTarget; hidden?: boolean; highlight?: boolean; styleKey?: string; syntheticBreak?: TextRunSpan["syntheticBreak"]; revision?: TextRunSpan["revision"]; nonPatchableKind?: TextRunSpan["nonPatchableKind"]; forceZone?: StoryZone },
    source: XmlNode,
    isDelText = false,
  ) => {
    if (!text) return;
    let zone: StoryZone;
    if (kind.forceZone) zone = kind.forceZone;
    else if (delMeta.value) zone = "tracked-delete";
    else if (kind.hidden) zone = "hidden-text";
    else zone = classifyZoneForElement(source as XmlElement, baseZone);
    const field = activeFieldForText();
    if (field) field.resultText += text;
    let nonPatchable = kind.nonPatchableKind;
    if (!nonPatchable && kind.revision) nonPatchable = "revision";
    if (!nonPatchable && hyperlinkDepth.value > 0) nonPatchable = "hyperlink";
    if (!nonPatchable && fields.length > 0) nonPatchable = fieldNonPatchable();
    const span: TextRunSpan = {
      start: 0,
      end: 0,
      rawText: text,
      ...(kind.hidden ? { hidden: true } : {}),
      ...(kind.highlight ? { highlight: true } : {}),
      ...(kind.styleKey ? { styleKey: kind.styleKey } : {}),
      ...(kind.revision ? { revision: kind.revision } : {}),
      ...(kind.syntheticBreak ? { syntheticBreak: kind.syntheticBreak } : {}),
      ...(nonPatchable ? { nonPatchableKind: nonPatchable } : {}),
      ...(kind.patchTarget ? { patchTarget: kind.patchTarget } : {}),
    };
    if (zone === "hidden-text") span.hidden = true;
    if (delMeta.value || insMeta.value) {
      // Tracked-change spans are tagged with their revision regardless of which field was active.
      span.nonPatchableKind = "revision";
    }
    void isDelText;
    collected.push({ span, zone });
    if (span.revision?.kind === "delete") state.stats.hasDeletions = true;
    if (span.revision?.kind === "insert") state.stats.hasInsertions = true;
  };

  const walkInline = (node: XmlNode, styleKey: string, parentHidden: boolean, parentHighlight: boolean) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      const element = child as XmlElement;
      const name = localNameOf(element);
      if (name === "pPr" || name === "rPr" || name === "bookmarkStart" || name === "bookmarkEnd") continue;
      if (name === "sdt") {
        const sdtPr = firstChild(element, "sdtPr");
        if (sdtPr && descendantsByLocalName(sdtPr, "showingPlcHdr").length > 0) {
          state.handledSdt.add(element);
          const alias = firstChild(sdtPr, "alias") ?? firstChild(sdtPr, "tag");
          const fieldCode = alias ? getWAttr(alias, "val") ?? "content-control" : "content-control";
          const content = firstChild(element, "sdtContent");
          const value = content ? textContentOf(content).trim() : "";
          state.dynamicFields.push({
            kind: "content-control",
            fieldCode,
            ...(value ? { guideText: value } : {}),
            ...(value ? { currentValue: value } : {}),
            isUnfilledPlaceholder: true,
            zone: classifyZoneForElement(element, baseZone),
            location: baseLocation,
          });
        }
        const content = firstChild(element, "sdtContent");
        if (content) walkInline(content, styleKey, parentHidden, parentHighlight);
        continue;
      }
      if (name === "hyperlink") {
        const relId = getRelAttr(element, "id");
        const rel = relId ? part.rels.get(relId) : undefined;
        const target = rel?.target;
        const visibleText = textContentOf(element).trim();
        if (target) {
          state.registerLink({
            kind: classifyLinkTarget(target),
            target,
            ...(visibleText ? { visibleText } : {}),
            zone: classifyZoneForElement(element, baseZone),
            location: baseLocation,
            zipPath: part.path,
          });
        }
        hyperlinkDepth.value += 1;
        walkInline(element, styleKey, parentHidden, parentHighlight);
        hyperlinkDepth.value = Math.max(0, hyperlinkDepth.value - 1);
        continue;
      }
      if (name === "ins" || name === "moveTo") {
        const previous = insMeta.value;
        insMeta.value = {
          author: getWAttr(element, "author") ?? undefined,
          date: getWAttr(element, "date") ?? undefined,
        };
        walkInline(element, styleKey, parentHidden, parentHighlight);
        insMeta.value = previous;
        continue;
      }
      if (name === "del" || name === "moveFrom") {
        const previous = delMeta.value;
        delMeta.value = {
          author: getWAttr(element, "author") ?? undefined,
          date: getWAttr(element, "date") ?? undefined,
        };
        walkInline(element, styleKey, parentHidden, parentHighlight);
        delMeta.value = previous;
        continue;
      }
      if (name === "fldSimple") {
        const instruction = getWAttr(element, "instr") ?? getAttributeValue(element, "instr") ?? "";
        const context: FieldContext = { instruction, phase: "result", classified: false, resultText: "" };
        fields.push(context);
        walkInline(element, styleKey, parentHidden, parentHighlight);
        fields.pop();
        finalizeField(context);
        continue;
      }
      if (name === "r") {
        const rPr = firstChild(element, "rPr");
        const hidden = parentHidden || isTrueProperty(rPr ? firstChild(rPr, "vanish") : null) || isTrueProperty(rPr ? firstChild(rPr, "webHidden") : null);
        const highlightElement = rPr ? firstChild(rPr, "highlight") : null;
        const highlightValue = highlightElement ? getWAttr(highlightElement, "val") : null;
        const highlight = parentHighlight || (highlightElement !== null && !/^(?:none|)$/iu.test(highlightValue ?? ""));
        const runStyleKey = rPr ? `docx:rPr:${serializeXml(rPr)}` : "docx:rPr:none";
        const childHidden = hidden;
        // Iterate run children directly so field characters inside a run are ordered correctly.
        for (let runChild = element.firstChild; runChild; runChild = runChild.nextSibling) {
          if (runChild.nodeType !== 1) continue;
          const runElement = runChild as XmlElement;
          const runName = localNameOf(runElement);
          if (runName === "rPr" || runName === "br") {
            if (runName === "br") addRun("\n", { syntheticBreak: "linebreak", hidden: childHidden, highlight, styleKey: runStyleKey }, runElement);
            continue;
          }
          if (runName === "tab") {
            addRun("\t", { syntheticBreak: "tab", hidden: childHidden, highlight, styleKey: runStyleKey }, runElement);
            continue;
          }
          if (runName === "cr") {
            addRun("\n", { syntheticBreak: "linebreak", hidden: childHidden, highlight, styleKey: runStyleKey }, runElement);
            continue;
          }
          if (runName === "fldChar") {
            const fldType = getWAttr(runElement, "fldCharType") ?? getAttributeValue(runElement, "fldCharType") ?? "";
            if (fldType === "begin") {
              fields.push({ instruction: "", phase: "instr", classified: false, resultText: "" });
            } else if (fldType === "separate") {
              const active = fields[fields.length - 1];
              if (active) {
                classifyField(active);
                active.phase = "result";
              }
            } else if (fldType === "end") {
              const active = fields.pop();
              if (active) finalizeField(active);
            }
            continue;
          }
          if (runName === "instrText") {
            const active = fields[fields.length - 1];
            if (active && active.phase === "instr") active.instruction += runElement.textContent ?? "";
            else if (active) active.instruction += runElement.textContent ?? "";
            continue;
          }
          if (runName === "t" || runName === "delText") {
            const textNodes = directTextNodes(runElement);
            const elementPath = buildElementPath(runElement, root);
            const isDel = runName === "delText" || delMeta.value !== undefined;
            textNodes.forEach((textNode, textNodeIndex) => {
              const value = textNode.nodeValue ?? "";
              if (!value) return;
              const patchTarget: PatchTarget = {
                format: "docx",
                zipPath: part.path,
                elementPath,
                textNodeIndex,
                ...(runName === "delText" ? { isDelText: true } : {}),
              };
              const revision = delMeta.value
                ? { kind: "delete" as const, ...delMeta.value }
                : insMeta.value
                  ? { kind: "insert" as const, ...insMeta.value }
                  : undefined;
              addRun(value, {
                patchTarget,
                hidden: childHidden,
                highlight,
                styleKey: runStyleKey,
                ...(revision ? { revision } : {}),
                ...(isDel ? { forceZone: "tracked-delete" as const } : {}),
              }, runElement, runName === "delText");
            });
            continue;
          }
          if (runName === "drawing" || runName === "pict") {
            collectDrawingMedia(runElement, part, entries, state, baseLocation);
            continue;
          }
          walkInline(runElement, runStyleKey, childHidden, highlight);
        }
        continue;
      }
      walkInline(element, styleKey, parentHidden, parentHighlight);
    }
  };
  walkInline(paragraph, "docx:rPr:none", paragraphHidden, false);
  for (const context of fields) finalizeField(context);
  if (collected.length === 0) return;

  const flushGroup = (group: Array<{ span: TextRunSpan; zone: StoryZone }>) => {
    if (group.length === 0) return;
    const zone = group[0].zone;
    const spans = group.map((item) => item.span);
    let offset = 0;
    for (const span of spans) {
      span.start = offset;
      offset += span.rawText.length;
      span.end = offset;
    }
    const text = spans.map((span) => span.rawText).join("");
    if (!text) return;
    state.segmentCounter += 1;
    const tableCoordinate: TableCoordinate | undefined = cellMeta
      ? {
          tableNumber: cellMeta.table.tableNumber,
          row: cellMeta.row,
          col: cellMeta.col,
          rowSpan: cellMeta.rowSpan,
          colSpan: cellMeta.colSpan,
          rowCount: cellMeta.table.rowCount,
          colCount: cellMeta.table.colCount,
          isApprovalBoxCandidate: cellMeta.table.isApprovalBoxCandidate,
        }
      : undefined;
    state.segments.push({
      id: `docx:${part.path}:${state.segmentCounter}`,
      zone,
      sectionIndex: 0,
      paragraphIndex,
      location: locationFor(zone, paragraphIndex, cellMeta),
      ...(tableCoordinate ? { table: tableCoordinate } : {}),
      ...(commentAuthor ? { author: commentAuthor } : {}),
      ...(commentCreatedAt ? { createdAt: commentCreatedAt } : {}),
      text,
      runs: spans,
    });
  };
  let group: Array<{ span: TextRunSpan; zone: StoryZone }> = [];
  for (const item of collected) {
    if (group.length > 0 && group[0].zone !== item.zone) {
      flushGroup(group);
      group = [];
    }
    group.push(item);
  }
  flushGroup(group);
}

function collectDrawingMedia(
  element: XmlElement,
  part: StoryPart,
  entries: Map<string, ZipArchiveEntry>,
  state: ProcessingState,
  baseLocation: LocalizedText,
): void {
  void baseLocation;
  const docPr = descendantsByLocalName(element, "docPr")[0];
  const cNvPr = descendantsByLocalName(element, "cNvPr")[0];
  const nameAttr = docPr ? getAttributeValue(docPr, "name") : cNvPr ? getAttributeValue(cNvPr, "name") : null;
  const altText = (docPr ? getAttributeValue(docPr, "descr") ?? getAttributeValue(docPr, "title") : null)
    ?? (cNvPr ? getAttributeValue(cNvPr, "descr") : null)
    ?? undefined;
  const refElements = [...descendantsByLocalName(element, "blip"), ...descendantsByLocalName(element, "imagedata")];
  const cellAncestor = nearestAncestor(element, "tc");
  const inApprovalBox = cellAncestor ? state.cellApproval.get(cellAncestor) === true : false;
  for (const refElement of refElements) {
    const relId = getRelAttr(refElement, "embed") ?? getRelAttr(refElement, "link") ?? getRelAttr(refElement, "id");
    if (!relId) continue;
    const rel = part.rels.get(relId);
    if (!rel) continue;
    if (/external/iu.test(rel.targetMode)) {
      state.registerLink({
        kind: "external-media",
        target: rel.target,
        ...(altText ? { visibleText: altText } : {}),
        zone: "body",
        location: locationFor("body", 0, undefined),
        zipPath: part.path,
      });
      continue;
    }
    const path = resolveRelationshipTarget(rel.relsPath, rel.target);
    if (!entries.has(path)) continue;
    const previous = state.mediaRefs.get(path) ?? {};
    state.mediaRefs.set(path, {
      ...(altText || previous.altText ? { altText: altText || previous.altText } : {}),
      ...(nameAttr || previous.originalName ? { originalName: nameAttr || previous.originalName } : {}),
      ...(inApprovalBox || previous.inApprovalBox ? { inApprovalBox: true } : {}),
    });
  }
}

function allDescendantElements(root: XmlNode): XmlElement[] {
  const result: XmlElement[] = [];
  const visit = (node: XmlNode) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      result.push(child as XmlElement);
      visit(child);
    }
  };
  visit(root);
  return result;
}

function analyzeTrackedChanges(storyParts: readonly StoryPart[]): PreflightTrackedChangeSummary {
  let hasTrackedChanges = false;
  let hasInsertions = false;
  let hasDeletions = false;
  const complexReasons = new Set<string>();
  for (const part of storyParts) {
    if (part.path.endsWith("comments.xml")) continue;
    for (const element of [...elementsByLocalName(part.root, "ins"), ...elementsByLocalName(part.root, "del"), ...elementsByLocalName(part.root, "moveFrom"), ...elementsByLocalName(part.root, "moveTo")]) {
      hasTrackedChanges = true;
      const name = localNameOf(element);
      if (name === "ins" || name === "moveTo") hasInsertions = true;
      if (name === "del" || name === "moveFrom") hasDeletions = true;
      if (COMPLEX_TRACK_TAGS.has(name)) complexReasons.add(`w:${name}`);
    }
    for (const tag of COMPLEX_TRACK_TAGS) {
      if (elementsByLocalName(part.root, tag).length > 0) {
        hasTrackedChanges = true;
        complexReasons.add(`w:${tag}`);
      }
    }
    for (const del of elementsByLocalName(part.root, "del")) {
      const rPr = nearestAncestor(del, "rPr");
      if (rPr && nearestAncestor(rPr, "pPr")) {
        complexReasons.add("paragraph-mark-deletion");
      }
    }
    for (const change of [...elementsByLocalName(part.root, "ins"), ...elementsByLocalName(part.root, "del"), ...elementsByLocalName(part.root, "moveFrom"), ...elementsByLocalName(part.root, "moveTo")]) {
      const changeName = localNameOf(change);
      const descendants = allDescendantElements(change);
      for (const child of directElements(change)) {
        const childName = localNameOf(child);
        if (childName === "tbl" || childName === "p" || childName === "drawing") {
          complexReasons.add(`w:${changeName} contains w:${childName}`);
        } else if (!ALLOWED_TRACK_CHILDREN.has(childName)) {
          complexReasons.add(`w:${changeName} contains unsupported w:${childName}`);
        }
      }
      for (const descendant of descendants) {
        const name = localNameOf(descendant);
        if (name === "tbl" || name === "p" || name === "drawing") {
          complexReasons.add(`w:${changeName} contains w:${name}`);
        }
      }
    }
  }
  const hasComplexStructureChanges = complexReasons.size > 0;
  const hasFormattingOnly = hasTrackedChanges && !hasInsertions && !hasDeletions;
  return {
    hasTrackedChanges,
    hasDeletions,
    hasInsertions,
    hasFormattingOnly,
    hasComplexStructureChanges,
    complexReasons: [...complexReasons],
    canAutoAcceptAll: hasTrackedChanges && !hasComplexStructureChanges,
  };
}

export async function parseDocxDocument(
  bytesInput: Uint8Array | ArrayBuffer,
  fileName: string,
  options: { password?: string } = {},
): Promise<PreflightDocument> {
  const originalBytes = normalizeBytes(bytesInput);
  const declaredExtension = getDeclaredExtension(fileName);
  let bytes = originalBytes;
  let sniff: Awaited<ReturnType<typeof sniffPreflightFormat>> | undefined;
  let caughtEncrypted = false;
  try {
    sniff = await sniffPreflightFormat(originalBytes, fileName);
  } catch (error) {
    if (error instanceof PreflightError && error.code === "ENCRYPTED_DOCUMENT") {
      if (!options.password) throw error;
      caughtEncrypted = true;
      sniff = undefined;
    } else {
      throw error;
    }
  }
  if (sniff?.encrypted || caughtEncrypted) {
    if (!options.password) {
      throw new PreflightError("ENCRYPTED_DOCUMENT", localized("암호로 보호된 DOCX 문서입니다. 비밀번호를 입력해 주세요.", "This DOCX document is password-protected. Enter its password."));
    }
    try {
      const decrypted = await officeCrypto.decrypt(originalBytes, { password: options.password });
      bytes = normalizeBytes(decrypted);
    } catch (error) {
      throw new PreflightError("WRONG_PASSWORD", localized("문서 비밀번호가 올바르지 않습니다.", "The document password is incorrect."), error instanceof Error ? error.message : String(error));
    }
  }
  const entries = await readZipArchive(bytes);
  if (entries.some((entry) => entry.encrypted)) {
    throw new PreflightError("ENCRYPTED_DOCUMENT", localized("암호로 보호된 DOCX 문서입니다. 비밀번호를 입력해 주세요.", "This DOCX document is password-protected. Enter its password."));
  }
  const entryMap = new Map<string, ZipArchiveEntry>();
  for (const entry of entries) if (!entry.directory) entryMap.set(entry.filename, entry);
  if (!entryMap.has("word/document.xml") && !entryMap.has("[Content_Types].xml")) {
    throw new PreflightError("CORRUPT_CONTAINER", localized("DOCX 본문을 찾지 못했습니다.", "The DOCX document body could not be found."));
  }
  const metadata = parseMetadata(entryMap);
  const { relsByPart, all: allRelationships } = parseRelationships(entries);
  const links: PreflightLinkItem[] = [];
  const registerLink = (link: PreflightLinkItem) => {
    const existing = links.find((candidate) => candidate.kind === link.kind && candidate.target === link.target);
    if (existing) {
      if (link.visibleText && !existing.visibleText) existing.visibleText = link.visibleText;
      return;
    }
    links.push(link);
  };
  for (const rel of allRelationships) {
    if (!/^external$/iu.test(rel.targetMode)) continue;
    if (rel.type.endsWith("/hyperlink")) {
      registerLink({
        kind: classifyLinkTarget(rel.target),
        target: rel.target,
        zone: "body",
        location: localized("외부 링크", "External link"),
        zipPath: rel.relsPath,
      });
    } else if (rel.type.endsWith("/attachedTemplate")) {
      registerLink({
        kind: "external-template",
        target: rel.target,
        zone: "body",
        location: localized("외부 서식 파일", "External template"),
        zipPath: rel.relsPath,
      });
    } else if (/\/image$/u.test(rel.type) || /\/image[^/]*$/u.test(rel.type)) {
      registerLink({
        kind: "external-media",
        target: rel.target,
        zone: "body",
        location: localized("외부 이미지", "External image"),
        zipPath: rel.relsPath,
      });
    } else {
      registerLink({
        kind: classifyLinkTarget(rel.target),
        target: rel.target,
        zone: "body",
        location: localized("외부 링크", "External link"),
        zipPath: rel.relsPath,
      });
    }
  }
  const embeddedObjects: PreflightEmbeddedObject[] = [];
  const progIdByRel = new Map<string, string>();
  const documentEntry = entryMap.get("word/document.xml");
  if (documentEntry?.bytes) {
    const doc = parseXmlStrict(decodeUtf8Strict(documentEntry.bytes));
    const root = doc.documentElement;
    if (root) {
      for (const ole of elementsByLocalName(root, "OLEObject")) {
        const relId = getRelAttr(ole, "id");
        const progId = getAttributeValue(ole, "ProgID") ?? undefined;
        if (relId && progId) progIdByRel.set(relId, progId);
      }
    }
  }
  for (const entry of entries) {
    if (entry.directory || !entry.bytes) continue;
    if (!entry.filename.startsWith("word/embeddings/")) continue;
    const ext = entry.filename.split(".").pop()?.toLowerCase() ?? "";
    const kind: PreflightEmbeddedObject["kind"] = ext === "xlsx" || ext === "xls" || ext === "xlsm" ? "excel" : (ext === "bin" || ext === "ole" ? "ole" : "package");
    embeddedObjects.push({
      internalPath: entry.filename,
      kind,
      byteSize: entry.bytes.length,
    });
  }
  for (const rel of allRelationships) {
    if (/^external$/iu.test(rel.targetMode)) continue;
    if (!(rel.type.endsWith("/oleObject") || rel.type.endsWith("/package"))) continue;
    const path = resolveRelationshipTarget(rel.relsPath, rel.target);
    if (embeddedObjects.some((item) => item.internalPath === path)) continue;
    const entry = entryMap.get(path);
    const ext = path.split(".").pop()?.toLowerCase() ?? "";
    const kind: PreflightEmbeddedObject["kind"] = /\/package$/u.test(rel.type) ? "package" : (ext === "xlsx" || ext === "xls" ? "excel" : "ole");
    const progId = progIdByRel.get(rel.id);
    embeddedObjects.push({
      internalPath: path,
      kind,
      ...(progId ? { progId } : {}),
      ...(entry ? { byteSize: entry.bytes?.length ?? entry.uncompressedSize } : {}),
    });
  }

  const storyParts: StoryPart[] = [];
  const storySpecs: Array<{ path: string; baseZone: StoryZone }> = [];
  if (entryMap.has("word/document.xml")) storySpecs.push({ path: "word/document.xml", baseZone: "body" });
  for (const name of [...entryMap.keys()].filter((name) => /^word\/header\d*\.xml$/u.test(name)).sort()) {
    storySpecs.push({ path: name, baseZone: "header" });
  }
  for (const name of [...entryMap.keys()].filter((name) => /^word\/footer\d*\.xml$/u.test(name)).sort()) {
    storySpecs.push({ path: name, baseZone: "footer" });
  }
  for (const name of ["word/comments.xml", "word/footnotes.xml", "word/endnotes.xml"]) {
    if (entryMap.has(name)) storySpecs.push({ path: name, baseZone: classifyPartZone(name) });
  }
  const state: ProcessingState = {
    segments: [],
    links,
    dynamicFields: [],
    embeddedObjects,
    mediaRefs: new Map(),
    cellApproval: new Map(),
    paragraphCounters: new Map(),
    segmentCounter: 0,
    tableCounter: 0,
    commentCounter: 0,
    handledSdt: new Set(),
    stats: { hasInsertions: false, hasDeletions: false },
    registerLink,
  };
  for (const spec of storySpecs) {
    const entry = entryMap.get(spec.path);
    if (!entry?.bytes) continue;
    const doc = parseXmlStrict(decodeUtf8Strict(entry.bytes));
    const root = doc.documentElement;
    if (!root) continue;
    const part: StoryPart = {
      path: spec.path,
      doc,
      root,
      baseZone: spec.baseZone,
      rels: relsByPart.get(spec.path) ?? new Map(),
    };
    storyParts.push(part);
    parseStoryPart(part, entryMap, state, relsByPart);
  }
  for (const part of storyParts) {
    for (const sdt of elementsByLocalName(part.root, "sdt")) {
      if (state.handledSdt.has(sdt)) continue;
      const sdtPr = firstChild(sdt, "sdtPr");
      if (!sdtPr || descendantsByLocalName(sdtPr, "showingPlcHdr").length === 0) continue;
      state.handledSdt.add(sdt);
      const alias = firstChild(sdtPr, "alias") ?? firstChild(sdtPr, "tag");
      const fieldCode = alias ? getWAttr(alias, "val") ?? "content-control" : "content-control";
      const content = firstChild(sdt, "sdtContent");
      const value = content ? textContentOf(content).trim() : "";
      state.dynamicFields.push({
        kind: "content-control",
        fieldCode,
        ...(value ? { guideText: value } : {}),
        ...(value ? { currentValue: value } : {}),
        isUnfilledPlaceholder: true,
        zone: classifyZoneForElement(sdt, part.baseZone),
        location: locationFor(classifyZoneForElement(sdt, part.baseZone), 1, undefined),
      });
    }
  }
  const mediaInputs: MediaExifInput[] = [];
  for (const entry of entries) {
    if (entry.directory || !entry.bytes) continue;
    if (!entry.filename.startsWith("word/media/")) continue;
    if (!IMAGE_MEDIA_EXTENSION.test(entry.filename) && !detectImageMime(entry.bytes, entry.filename).startsWith("image/")) continue;
    const ref = state.mediaRefs.get(entry.filename) ?? {};
    mediaInputs.push({
      internalPath: entry.filename,
      bytes: entry.bytes,
      mimeType: detectImageMime(entry.bytes, entry.filename),
      sha256: await computeSha256Hex(entry.bytes),
      ...(ref.originalName ? { originalName: ref.originalName } : {}),
      ...(ref.altText ? { altText: ref.altText } : {}),
      ...(ref.inApprovalBox ? { inApprovalBox: true } : {}),
    });
  }
  const media = scanMediaExif(mediaInputs);
  const trackedChangeSummary = analyzeTrackedChanges(storyParts);
  const capabilities: PreflightCapabilities = {
    canInspectTrackedChanges: true,
    canInspectComments: true,
    canInspectHiddenText: true,
    canInspectEmbeddedExif: true,
    canInspectPreviewCache: false,
    canInspectDocumentHistory: false,
    canInspectDynamicFields: true,
    unreadableLocations: [],
    uninspectedItems: [],
  };
  return {
    fileName,
    fileSize: originalBytes.length,
    declaredExtension,
    actualFormat: "docx",
    extensionMismatch: declaredExtension !== "" && declaredExtension !== "docx",
    patchable: true,
    sha256: await computeSha256Hex(originalBytes),
    segments: state.segments,
    metadata,
    links: state.links,
    media,
    dynamicFields: state.dynamicFields,
    embeddedObjects: state.embeddedObjects,
    documentHistory: { present: false, versionCount: 0, entries: [] },
    hiddenCommentMarkers: [],
    trackedChangeSummary,
    attachmentMentions: collectAttachmentMentionsFromSegments(state.segments),
    capabilities,
  };
}

export async function parseDocx(
  bytesInput: Uint8Array | ArrayBuffer,
  fileName: string,
  options: { password?: string } = {},
): Promise<PreflightDocument> {
  return parseDocxDocument(bytesInput, fileName, options);
}
