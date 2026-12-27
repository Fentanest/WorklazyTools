import type { Document as XmlDocument, Element as XmlElement, Node as XmlNode } from "@xmldom/xmldom";

import {
  PreflightError,
  type LocalizedText,
  type PatchTarget,
  type PreflightAttachmentMentions,
  type PreflightCapabilities,
  type PreflightDocument,
  type PreflightDynamicField,
  type PreflightEmbeddedObject,
  type PreflightHiddenMarker,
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
  type ZipArchiveEntry,
} from "./formatSniffer.ts";
import { detectImageMime, scanMediaExif, type MediaExifInput } from "./mediaExifScanner.ts";

const HP_NS = "http://www.hancom.co.kr/hwpml/2011/paragraph";
const HWPX_MIMETYPE = "application/hwp+zip";
const APPROVAL_KEYWORD = /^(?:담당|기안|작성|검토|협조|심사|전결|결재|승인|팀장|실장|부장|과장|본부장|센터장)$/u;
const IMAGE_EXTENSION = /\.(?:jpe?g|png|gif|webp|tiff?|bmp|svg|emf|wmf)$/iu;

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

function firstDirect(parent: XmlNode, name: string): XmlElement | null {
  for (let child = parent.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1 && localNameOf(child) === name) return child as XmlElement;
  }
  return null;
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

function ancestorElements(node: XmlNode): XmlElement[] {
  const ancestors: XmlElement[] = [];
  let current = node.parentNode;
  while (current) {
    if (current.nodeType === 1) ancestors.push(current as XmlElement);
    current = current.parentNode;
  }
  return ancestors;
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

function cellTextWithoutNestedTables(cell: XmlElement): string {
  let text = "";
  const visit = (node: XmlNode) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      const element = child as XmlElement;
      const name = localNameOf(element);
      if (name === "tbl") continue;
      if (name === "t") {
        for (const textNode of directTextNodes(element)) text += textNode.nodeValue ?? "";
        continue;
      }
      visit(element);
    }
  };
  visit(cell);
  return text;
}

function buildTableMetadata(root: XmlElement): { tables: Map<XmlElement, TableMeta>; cells: Map<XmlElement, CellMeta> } {
  const tables = new Map<XmlElement, TableMeta>();
  const cells = new Map<XmlElement, CellMeta>();
  let tableNumber = 0;
  for (const table of elementsByLocalName(root, "tbl")) {
    tableNumber += 1;
    const rows = directElements(table, "tr");
    let colCount = 0;
    const rawCells: Array<{ cell: XmlElement; row: number; col: number; rowSpan: number; colSpan: number }> = [];
    rows.forEach((row, rowIndex) => {
      directElements(row, "tc").forEach((cell, cellIndex) => {
        const addr = firstDirect(cell, "cellAddr");
        const span = firstDirect(cell, "cellSpan");
        const rowAddress = Number(addr ? getAttributeValue(addr, "rowAddr") : rowIndex);
        const colAddress = Number(addr ? getAttributeValue(addr, "colAddr") : cellIndex);
        const rowSpan = Math.max(1, Number(span ? getAttributeValue(span, "rowSpan") : 1) || 1);
        const colSpan = Math.max(1, Number(span ? getAttributeValue(span, "colSpan") : 1) || 1);
        const row = Number.isFinite(rowAddress) ? rowAddress : rowIndex;
        const col = Number.isFinite(colAddress) ? colAddress : cellIndex;
        colCount = Math.max(colCount, col + colSpan);
        rawCells.push({ cell, row, col, rowSpan, colSpan });
      });
    });
    const declaredCols = Number(getAttributeValue(table, "colCnt") ?? "0");
    if (Number.isFinite(declaredCols) && declaredCols > 0) colCount = Math.max(colCount, declaredCols);
    const rowCount = rows.length;
    const approvalMatches = rawCells.filter(({ cell }) => APPROVAL_KEYWORD.test(cellTextWithoutNestedTables(cell).trim())).length;
    const isApprovalBoxCandidate = rowCount >= 2 && rowCount <= 5 && colCount >= 2 && colCount <= 8 && approvalMatches >= 2;
    const meta: TableMeta = { tableNumber, rowCount, colCount, isApprovalBoxCandidate };
    tables.set(table, meta);
    for (const raw of rawCells) cells.set(raw.cell, { table: meta, ...raw });
  }
  return { tables, cells };
}

interface CollectedRun {
  span: TextRunSpan;
  zone: StoryZone;
}

interface ClickHereState {
  dynamicField: PreflightDynamicField;
  guideText?: string;
  visibleText: string;
  hasObjectContent: boolean;
}

interface FieldState {
  id?: string;
  typeCode: string;
  nonPatchableKind: TextRunSpan["nonPatchableKind"];
  link?: PreflightLinkItem;
  linkVisibleText: string;
  clickHere?: ClickHereState;
}

interface StoryState {
  deleteDepth: number;
  insertDepth: number;
  markpenDepth: number;
  dutmalDepth: number;
  hyperlinkDepth: number;
  deleteMeta: { author?: string; date?: string };
  insertMeta: { author?: string; date?: string };
  fields: FieldState[];
}

function collectVisibleSubtree(root: XmlElement): { text: string; hasObject: boolean } {
  let text = "";
  let hasObject = false;
  let deleteDepth = 0;
  let inTextElement = 0;
  const visit = (node: XmlNode) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 3 || child.nodeType === 4) {
        if (inTextElement > 0 && deleteDepth === 0) text += child.nodeValue ?? "";
        continue;
      }
      if (child.nodeType !== 1) continue;
      const element = child as XmlElement;
      const name = localNameOf(element);
      if (name === "hiddenComment" || name === "memo") continue;
      if (name === "deleteBegin") { deleteDepth += 1; continue; }
      if (name === "deleteEnd") { deleteDepth = Math.max(0, deleteDepth - 1); continue; }
      if (name === "fieldBegin") {
        const type = getAttributeValue(element, "type") ?? getAttributeValue(element, "fieldType") ?? "";
        if (type.toUpperCase() === "MEMO") continue;
      }
      if (name === "fieldEnd") continue;
      if (name === "pic" || name === "ole" || name === "equation" || name === "chart") {
        if (deleteDepth === 0) hasObject = true;
      }
      if (name === "tab") {
        if (inTextElement > 0 && deleteDepth === 0) text += "\t";
        continue;
      }
      if (name === "lineBreak") {
        if (inTextElement > 0 && deleteDepth === 0) text += "\n";
        continue;
      }
      if (name === "nbSpace" || name === "fwSpace") {
        if (inTextElement > 0 && deleteDepth === 0) text += " ";
        continue;
      }
      const isText = name === "t";
      if (isText) inTextElement += 1;
      visit(element);
      if (isText) inTextElement -= 1;
    }
  };
  visit(root);
  return { text, hasObject };
}

function finalizeFieldState(field: FieldState): void {
  if (field.clickHere) {
    const visible = field.clickHere.visibleText.trim();
    const guide = field.clickHere.guideText?.trim();
    field.clickHere.dynamicField.isUnfilledPlaceholder = !field.clickHere.hasObjectContent && (visible === "" || (guide !== undefined && visible === guide));
    if (visible) field.clickHere.dynamicField.currentValue = visible;
  }
  if (field.link) {
    const visible = field.linkVisibleText.trim();
    if (visible) field.link.visibleText = visible;
  }
}

function createStoryState(): StoryState {
  return {
    deleteDepth: 0,
    insertDepth: 0,
    markpenDepth: 0,
    dutmalDepth: 0,
    hyperlinkDepth: 0,
    deleteMeta: {},
    insertMeta: {},
    fields: [],
  };
}

function storyRootForParagraph(paragraph: XmlElement, sectionRoot: XmlElement): XmlElement {
  let current: XmlNode | null = paragraph.parentNode ?? paragraph;
  while (current && current.nodeType === 1) {
    const element = current as XmlElement;
    const name = localNameOf(element);
    if (name === "fieldBegin") {
      const type = getAttributeValue(element, "type") ?? getAttributeValue(element, "fieldType") ?? "";
      if (type.toUpperCase() === "MEMO") return element;
    }
    if (["tc", "subList", "header", "footer", "footNote", "footnote", "endNote", "endnote", "drawText", "caption", "hiddenComment", "memo"].includes(name)) {
      return element;
    }
    current = element.parentNode;
  }
  return sectionRoot;
}

function readFieldParameters(fieldBegin: XmlElement): Record<string, string> {
  const values: Record<string, string> = {};
  const parameters = firstDirect(fieldBegin, "parameters") ?? elementsByLocalName(fieldBegin, "parameters")[0];
  if (!parameters) return values;
  for (const child of [...elementsByLocalName(parameters, "stringParam"), ...elementsByLocalName(parameters, "integerParam")]) {
    const name = getAttributeValue(child, "name");
    if (!name) continue;
    values[name] = textContentOf(child);
  }
  return values;
}

function fieldParam(values: Record<string, string>, name: string): string | undefined {
  const direct = values[name];
  if (direct !== undefined) return direct;
  const lower = name.toLowerCase();
  for (const key of Object.keys(values)) {
    if (key.toLowerCase() === lower) return values[key];
  }
  return undefined;
}

function nearestMemoField(node: XmlNode): XmlElement | undefined {
  let current = node.parentNode;
  while (current) {
    if (current.nodeType === 1 && localNameOf(current) === "fieldBegin") {
      const type = getAttributeValue(current as XmlElement, "type") ?? getAttributeValue(current as XmlElement, "fieldType") ?? "";
      if (type.toUpperCase() === "MEMO") return current as XmlElement;
    }
    current = current.parentNode;
  }
  return undefined;
}

function classifyZone(paragraph: XmlElement): StoryZone {
  if (nearestMemoField(paragraph) || hasAncestor(paragraph, "memo")) return "comment";
  if (hasAncestor(paragraph, "tc")) return "table-cell";
  if (hasAncestor(paragraph, "header")) return "header";
  if (hasAncestor(paragraph, "footer")) return "footer";
  if (hasAncestor(paragraph, "footNote") || hasAncestor(paragraph, "footnote")) return "footnote";
  if (hasAncestor(paragraph, "endNote") || hasAncestor(paragraph, "endnote")) return "endnote";
  if (hasAncestor(paragraph, "hiddenComment")) return "hidden-text";
  if (hasAncestor(paragraph, "caption")) return "caption";
  if (hasAncestor(paragraph, "drawText") || hasAncestor(paragraph, "subList")) return "textbox";
  return "body";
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
      return localized(`메모 ${paragraphIndex}번째 문단`, `Comment paragraph ${paragraphIndex}`);
    case "hidden-text":
      return localized(`숨은 설명 ${paragraphIndex}번째 문단`, `Hidden comment paragraph ${paragraphIndex}`);
    case "textbox":
      return localized(`글상자 ${paragraphIndex}번째 문단`, `Text box paragraph ${paragraphIndex}`);
    case "caption":
      return localized(`캡션 ${paragraphIndex}번째 문단`, `Caption paragraph ${paragraphIndex}`);
    case "preview-cache":
      return localized("미리보기 캐시", "Preview cache");
    default:
      return localized(`본문 ${paragraphIndex}번째 문단`, `Body paragraph ${paragraphIndex}`);
  }
}

function normalizeLinkCandidate(candidate: string): string {
  const quoted = /["']([^"']+)["']/u.exec(candidate);
  if (quoted) return quoted[1].trim();
  const stripped = candidate.replace(/^\s*HYPERLINK\s+/iu, "").trim();
  if (stripped && !/^HYPERLINK$/iu.test(stripped)) return stripped;
  return "";
}

function extractLinkTargetFromField(attrs: Record<string, string>): string {
  const candidates = [attrs.command, attrs.Command, attrs.url, attrs.href, attrs.target, attrs.direction, attrs.Direction]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0);
  for (const candidate of candidates) {
    const target = normalizeLinkCandidate(candidate);
    if (target) return target;
  }
  return "";
}

function decodeHwpCommandTarget(command: string): string {
  let raw = "";
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    if (char === "\\" && index + 1 < command.length) {
      const next = command[index + 1];
      if (next === ":" || next === ";" || next === "\\") {
        raw += next;
        index += 1;
        continue;
      }
    }
    if (char === ";") break;
    raw += char;
  }
  return normalizeLinkCandidate(raw.trim());
}

function extractLinkTargetFromFieldBegin(params: Record<string, string>, attrs: Record<string, string>): string {
  const path = fieldParam(params, "Path");
  if (path && path.trim().length > 0) return path.trim();
  const command = fieldParam(params, "Command");
  if (command && command.trim().length > 0) {
    const target = decodeHwpCommandTarget(command);
    if (target) return target;
  }
  return extractLinkTargetFromField(attrs);
}

function extractGuideText(params: Record<string, string>, attrs: Record<string, string>): string | undefined {
  const direction = fieldParam(params, "Direction");
  if (direction && direction.trim().length > 0) return direction.trim();
  const command = fieldParam(params, "Command");
  if (command) {
    const match = /Direction:wstring:\d+:([\s\S]*?)(?:\s+HelpState:|$)/u.exec(command);
    if (match && match[1].trim().length > 0) return match[1].trim();
  }
  const fallback = attrs.Direction ?? attrs.direction ?? attrs.Command ?? attrs.command ?? attrs.guide ?? attrs.name;
  return fallback && fallback.trim().length > 0 ? fallback.trim() : undefined;
}

function fieldKindFor(code: string): { kind?: PreflightDynamicField["kind"]; nonPatchable?: TextRunSpan["nonPatchableKind"]; linkKind?: boolean } {
  const upper = code.toUpperCase();
  if (upper.includes("CLICK_HERE")) return { kind: "click-here", nonPatchable: "field" };
  if (upper.includes("HYPERLINK")) return { nonPatchable: "hyperlink", linkKind: true };
  if (upper.includes("CREATEDATE")) return { nonPatchable: "field" };
  if (upper.includes("DATE")) return { kind: "date", nonPatchable: "field" };
  if (upper.includes("TIME")) return { kind: "time", nonPatchable: "field" };
  if (upper.includes("TIME") === false && upper.includes("USER_INFO")) return { kind: "author", nonPatchable: "field" };
  if (upper.includes("USERNAME") || upper.includes("USERINITIALS")) return { kind: "username", nonPatchable: "field" };
  if (upper.includes("AUTHOR")) return { kind: "author", nonPatchable: "field" };
  if (upper.includes("LASTSAVEDBY")) return { kind: "last-saved-by", nonPatchable: "field" };
  if (upper.includes("SUMMARY")) return { kind: "docproperty", nonPatchable: "field" };
  if (upper.includes("FILENAME")) return { kind: "filename", nonPatchable: "field" };
  if (upper.includes("DOCPROPERTY")) return { kind: "docproperty", nonPatchable: "field" };
  if (upper.includes("DATE") || upper.includes("CREATEDATE")) return { kind: "date", nonPatchable: "field" };
  return { nonPatchable: "field" };
}

function collectAttachmentMentionsFromSegments(segments: readonly PreflightSegment[]): PreflightAttachmentMentions {
  const referenced = new Set<number>();
  const listed = new Set<number>();
  let hasUnnumberedMention = false;
  const text = segments
    .filter((segment) => segment.zone === "body" || segment.zone === "table-cell")
    .map((segment) => segment.text)
    .join("\n");
  for (const match of text.matchAll(/(?:붙임|별첨)\s*(\d+)/gu)) {
    const value = Number.parseInt(match[1], 10);
    if (Number.isFinite(value)) referenced.add(value);
  }
  for (const line of text.split(/\n+/u)) {
    const listMatch = /^\s*(?:붙임|별첨)\s*(\d+)\s*[.)]\s*/u.exec(line);
    if (listMatch) {
      const value = Number.parseInt(listMatch[1], 10);
      if (Number.isFinite(value)) listed.add(value);
    }
    const inlineList = /(?:붙임|별첨)\s*(\d+)\s*[.)]/gu;
    for (const match of line.matchAll(inlineList)) {
      const value = Number.parseInt(match[1], 10);
      if (Number.isFinite(value)) listed.add(value);
    }
  }
  const withoutNumbered = text.replace(/(?:붙임|별첨)\s*\d+/gu, "");
  if (/(?:붙임|별첨)/u.test(withoutNumbered)) hasUnnumberedMention = true;
  if (/(?:^|\s)(?:Attachment|Appendix)\b/imu.test(text) && !/(?:Attachment|Appendix)\s*\d+/imu.test(text)) hasUnnumberedMention = true;
  return {
    referencedNumbers: [...referenced].sort((left, right) => left - right),
    hasUnnumberedMention,
    listedNumbers: [...listed].sort((left, right) => left - right),
  };
}

export { collectAttachmentMentionsFromSegments };

interface ContentHpfInfo {
  metadata: PreflightMetadata;
  manifest: Map<string, { href: string; mediaType?: string }>;
}

function parseContentHpf(entry: ZipArchiveEntry | undefined, entries: readonly ZipArchiveEntry[]): ContentHpfInfo {
  const metadata: PreflightMetadata = { status: "absent", customProperties: [], hasPreviewImage: false };
  const manifest = new Map<string, { href: string; mediaType?: string }>();
  if (!entry?.bytes) return { metadata, manifest };
  const xml = decodeUtf8Strict(entry.bytes);
  const doc = parseXmlStrict(xml);
  const root = doc.documentElement;
  if (!root) throw new PreflightError("CORRUPT_XML", localized("HWPX content.hpf 루트가 없습니다.", "The HWPX content.hpf has no root element."));
  metadata.status = "ok";
  const metadataElement = elementsByLocalName(root, "metadata")[0];
  if (metadataElement) {
    const visit = (node: XmlNode) => {
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.nodeType !== 1) continue;
        const element = child as XmlElement;
        const name = (getAttributeValue(element, "name") ?? localNameOf(element)).toLowerCase();
        const textValue = textContentOf(element).trim();
        const contentAttr = getAttributeValue(element, "content");
        const value = textValue ? textValue : (contentAttr ?? "");
        if (value) {
          if (name === "creator") metadata.creator = value;
          else if (name === "lastmodifiedby") metadata.lastModifiedBy = value;
          else if (name === "createddate" || name === "created") metadata.createdAt = value;
          else if (name === "modifieddate" || name === "modified") metadata.modifiedAt = value;
          else if (name === "title") metadata.title = value;
          else if (name === "subject") metadata.subject = value;
          else if (name === "keyword" || name === "keywords") metadata.keywords = value;
          else if (name === "description") metadata.description = value;
          else if (name === "company") metadata.company = value;
          else if (name === "manager") metadata.manager = value;
        }
        visit(element);
      }
    };
    visit(metadataElement);
  }
  for (const item of elementsByLocalName(root, "item")) {
    const id = getAttributeValue(item, "id");
    const href = getAttributeValue(item, "href");
    if (!id || !href) continue;
    manifest.set(id, { href, ...(getAttributeValue(item, "media-type") ? { mediaType: getAttributeValue(item, "media-type") ?? undefined } : {}) });
  }
  const previewImage = entries.find((candidate) => candidate.filename === "Preview/PrvImage.png" && !candidate.directory);
  if (previewImage) {
    metadata.hasPreviewImage = true;
    metadata.previewImagePath = "Preview/PrvImage.png";
  }
  return { metadata, manifest };
}

function resolveHrefPath(href: string): string {
  if (href.startsWith("/")) return href.slice(1);
  if (href.startsWith("Contents/") || href.startsWith("BinData/") || href.startsWith("Preview/")) return href;
  return `Contents/${href}`;
}

export async function parseHwpxDocument(bytesInput: Uint8Array | ArrayBuffer, fileName: string): Promise<PreflightDocument> {
  const bytes = normalizeBytes(bytesInput);
  const declaredExtension = getDeclaredExtension(fileName);
  const entries = await readZipArchive(bytes);
  const entryMap = new Map<string, ZipArchiveEntry>();
  for (const entry of entries) if (!entry.directory) entryMap.set(entry.filename, entry);
  if (entries.some((entry) => entry.encrypted)) {
    throw new PreflightError("ENCRYPTED_DOCUMENT", localized("암호로 보호된 HWPX 문서입니다.", "This HWPX document is password-protected."));
  }
  const manifestEntry = entryMap.get("META-INF/manifest.xml");
  if (manifestEntry?.bytes) {
    const manifestText = new TextDecoder("utf-8").decode(manifestEntry.bytes);
    if (/encryption-data/iu.test(manifestText)) {
      throw new PreflightError("ENCRYPTED_DOCUMENT", localized("암호로 보호된 HWPX 문서입니다.", "This HWPX document is password-protected."));
    }
  }
  const contentHpf = parseContentHpf(entryMap.get("Contents/content.hpf"), entries);
  const metadata = contentHpf.metadata;
  const unreadableLocations: LocalizedText[] = [];
  const previewEntry = entryMap.get("Preview/PrvText.txt");
  if (previewEntry?.bytes) {
    try {
      metadata.previewText = decodeUtf8Strict(previewEntry.bytes).replace(/\u0000+$/u, "");
    } catch {
      unreadableLocations.push(localized("미리보기 캐시 텍스트를 읽지 못했습니다.", "Preview cache text could not be read."));
    }
  }
  const historyEntries = entries
    .filter((entry) => !entry.directory && entry.filename.startsWith("DocHistory/"))
    .map((entry) => entry.filename)
    .sort();
  const documentHistory = {
    present: historyEntries.length > 0,
    versionCount: historyEntries.length,
    entries: historyEntries,
  };

  const trackChangeAuthors = new Map<string, { author?: string; date?: string }>();
  const headerEntry = entryMap.get("Contents/header.xml");
  if (headerEntry?.bytes) {
    const headerDoc = parseXmlStrict(decodeUtf8Strict(headerEntry.bytes));
    const authorNames = new Map<string, string>();
    for (const element of elementsByLocalName(headerDoc, "trackChangeAuthor")) {
      const id = getAttributeValue(element, "id") ?? getAttributeValue(element, "Id");
      if (!id) continue;
      const name = getAttributeValue(element, "name") ?? getAttributeValue(element, "author") ?? getAttributeValue(element, "Name") ?? textContentOf(element).trim();
      if (name) authorNames.set(id, name);
      trackChangeAuthors.set(id, { author: name || undefined, date: getAttributeValue(element, "date") ?? getAttributeValue(element, "Date") ?? undefined });
    }
    for (const element of elementsByLocalName(headerDoc, "trackChange")) {
      const id = getAttributeValue(element, "id") ?? getAttributeValue(element, "Id");
      if (!id) continue;
      const authorId = getAttributeValue(element, "authorID") ?? getAttributeValue(element, "authorId") ?? getAttributeValue(element, "AuthorID");
      const directAuthor = getAttributeValue(element, "name") ?? getAttributeValue(element, "author") ?? getAttributeValue(element, "Name") ?? getAttributeValue(element, "Author");
      const author = directAuthor ?? (authorId ? authorNames.get(authorId) : undefined) ?? textContentOf(element).trim();
      const date = getAttributeValue(element, "date") ?? getAttributeValue(element, "Date") ?? undefined;
      trackChangeAuthors.set(id, { author: author || undefined, date });
    }
  }

  const sectionEntries = entries
    .filter((entry) => !entry.directory && /^Contents\/section(\d+)\.xml$/u.test(entry.filename))
    .sort((left, right) => {
      const leftIndex = Number(/^Contents\/section(\d+)\.xml$/u.exec(left.filename)?.[1] ?? "0");
      const rightIndex = Number(/^Contents\/section(\d+)\.xml$/u.exec(right.filename)?.[1] ?? "0");
      return leftIndex - rightIndex;
    });
  if (sectionEntries.length === 0) {
    throw new PreflightError("CORRUPT_CONTAINER", localized("HWPX 본문 구역이 없습니다.", "The HWPX document has no body section."));
  }
  const sectionDocs: Array<{ sectionIndex: number; doc: XmlDocument; zipPath: string; xml: string }> = [];
  for (const entry of sectionEntries) {
    if (!entry.bytes) throw new PreflightError("CORRUPT_CONTAINER", localized("HWPX 본문 구역을 읽지 못했습니다.", "The HWPX body section could not be read."));
    const xml = decodeUtf8Strict(entry.bytes);
    const doc = parseXmlStrict(xml);
    const sectionIndex = Number(/^Contents\/section(\d+)\.xml$/u.exec(entry.filename)?.[1] ?? "0");
    sectionDocs.push({ sectionIndex, doc, zipPath: entry.filename, xml });
  }

  const segments: PreflightSegment[] = [];
  const links: PreflightLinkItem[] = [];
  const dynamicFields: PreflightDynamicField[] = [];
  const hiddenCommentMarkers: PreflightHiddenMarker[] = [];
  const embeddedObjects: PreflightEmbeddedObject[] = [];
  const segmentCounters = new Map<string, number>();
  let segmentCounter = 0;
  let hasInsertions = false;
  let hasDeletions = false;

  for (const { sectionIndex, doc, zipPath } of sectionDocs) {
    const root = doc.documentElement;
    if (!root) continue;
    const { cells: cellMetaMap } = buildTableMetadata(root);
    const storyStates = new Map<XmlElement, StoryState>();
    const storyStateFor = (paragraph: XmlElement): StoryState => {
      const key = storyRootForParagraph(paragraph, root);
      const existing = storyStates.get(key);
      if (existing) return existing;
      const created = createStoryState();
      storyStates.set(key, created);
      return created;
    };
    for (const paragraph of elementsByLocalName(root, "p")) {
      const baseZone = classifyZone(paragraph);
      const nearestCell = nearestAncestor(paragraph, "tc");
      const cellMeta = nearestCell ? cellMetaMap.get(nearestCell) : undefined;
      const zoneKey = baseZone;
      const paragraphIndex = (segmentCounters.get(`${sectionIndex}:${zoneKey}:${cellMeta?.table.tableNumber ?? 0}:${cellMeta?.row ?? 0}:${cellMeta?.col ?? 0}`) ?? 0) + 1;
      segmentCounters.set(`${sectionIndex}:${zoneKey}:${cellMeta?.table.tableNumber ?? 0}:${cellMeta?.row ?? 0}:${cellMeta?.col ?? 0}`, paragraphIndex);
      const runs: CollectedRun[] = [];
      const state = storyStateFor(paragraph);
      const currentNonPatchable = (): TextRunSpan["nonPatchableKind"] | undefined => {
        if (state.deleteDepth > 0 || state.insertDepth > 0) return "revision";
        if (state.dutmalDepth > 0) return "dutmal";
        if (state.hyperlinkDepth > 0) return "hyperlink";
        const activeField = state.fields[state.fields.length - 1];
        if (activeField) return activeField.nonPatchableKind;
        return undefined;
      };
      const zoneForRun = (element: XmlNode): StoryZone => {
        if (state.deleteDepth > 0) return "tracked-delete";
        if (nearestMemoField(element) || hasAncestor(element, "memo")) return "comment";
        if (hasAncestor(element, "hiddenComment")) return "hidden-text";
        if (hasAncestor(element, "header")) return "header";
        if (hasAncestor(element, "footer")) return "footer";
        if (hasAncestor(element, "footNote") || hasAncestor(element, "footnote")) return "footnote";
        if (hasAncestor(element, "endNote") || hasAncestor(element, "endnote")) return "endnote";
        if (hasAncestor(element, "caption")) return "caption";
        if (hasAncestor(element, "drawText")) return "textbox";
        return baseZone;
      };
      const resolveChangeMeta = (element: XmlElement): { author?: string; date?: string } => {
        const tcId = getAttributeValue(element, "TcId") ?? getAttributeValue(element, "tcid") ?? getAttributeValue(element, "tcId");
        const id = getAttributeValue(element, "Id") ?? getAttributeValue(element, "id");
        const mapped = (tcId ? trackChangeAuthors.get(tcId) : undefined) ?? (id ? trackChangeAuthors.get(id) : undefined);
        return {
          author: mapped?.author ?? getAttributeValue(element, "author") ?? getAttributeValue(element, "Author") ?? undefined,
          date: mapped?.date ?? getAttributeValue(element, "date") ?? getAttributeValue(element, "Date") ?? undefined,
        };
      };
      const accumulateFieldText = (text: string) => {
        if (state.deleteDepth > 0) return;
        for (const field of state.fields) {
          if (field.link) field.linkVisibleText += text;
          if (field.clickHere) field.clickHere.visibleText += text;
        }
      };
      const addTextRun = (text: string, patchTarget: PatchTarget | undefined, styleKey: string | undefined, source: XmlNode) => {
        if (!text) return;
        const zone = zoneForRun(source);
        const revision = state.deleteDepth > 0
          ? { kind: "delete" as const, ...state.deleteMeta }
          : state.insertDepth > 0
            ? { kind: "insert" as const, ...state.insertMeta }
            : undefined;
        const nonPatchableKind = currentNonPatchable();
        accumulateFieldText(text);
        const span: TextRunSpan = {
          start: 0,
          end: 0,
          rawText: text,
          ...(zone === "hidden-text" ? { hidden: true } : {}),
          ...(state.markpenDepth > 0 ? { highlight: true } : {}),
          ...(styleKey ? { styleKey } : {}),
          ...(revision ? { revision } : {}),
          ...(nonPatchableKind ? { nonPatchableKind } : {}),
          ...(patchTarget ? { patchTarget } : {}),
        };
        runs.push({ span, zone });
      };
      const addSynthetic = (text: string, kind: NonNullable<TextRunSpan["syntheticBreak"]>, styleKey: string | undefined, source: XmlNode) => {
        const zone = zoneForRun(source);
        const revision = state.deleteDepth > 0
          ? { kind: "delete" as const, ...state.deleteMeta }
          : state.insertDepth > 0
            ? { kind: "insert" as const, ...state.insertMeta }
            : undefined;
        const nonPatchableKind = currentNonPatchable();
        accumulateFieldText(text);
        const span: TextRunSpan = {
          start: 0,
          end: 0,
          rawText: text,
          syntheticBreak: kind,
          ...(zone === "hidden-text" ? { hidden: true } : {}),
          ...(state.markpenDepth > 0 ? { highlight: true } : {}),
          ...(styleKey ? { styleKey } : {}),
          ...(revision ? { revision } : {}),
          ...(nonPatchableKind ? { nonPatchableKind } : {}),
        };
        runs.push({ span, zone });
      };
      const handleFieldBegin = (element: XmlElement) => {
        const attrNames = ["type", "fieldType", "name", "command", "Command", "Direction", "direction", "url", "href", "target", "guide"];
        const attrs: Record<string, string> = {};
        for (const attrName of attrNames) {
          const value = getAttributeValue(element, attrName);
          if (value !== null) attrs[attrName] = value;
        }
        const params = readFieldParameters(element);
        const typeAttr = attrs.type ?? attrs.fieldType ?? "";
        if (typeAttr.toUpperCase() === "MEMO") return;
        const code = typeAttr || fieldParam(params, "Command") || attrs.command || attrs.Command || attrs.name || "";
        const classification = fieldKindFor(code);
        const field: FieldState = {
          id: getAttributeValue(element, "id") ?? getAttributeValue(element, "Id") ?? undefined,
          typeCode: code,
          nonPatchableKind: classification.nonPatchable,
          linkVisibleText: "",
        };
        if (classification.linkKind) {
          const target = extractLinkTargetFromFieldBegin(params, attrs);
          if (target) {
            const link: PreflightLinkItem = {
              kind: classifyLinkTarget(target),
              target,
              zone: zoneForRun(element),
              location: locationFor(baseZone, paragraphIndex, cellMeta),
              zipPath,
            };
            links.push(link);
            field.link = link;
          }
        } else if (classification.kind) {
          const guideText = classification.kind === "click-here"
            ? extractGuideText(params, attrs)
            : (fieldParam(params, "Direction") ?? attrs.Direction ?? attrs.direction ?? attrs.Command ?? attrs.command ?? attrs.guide ?? attrs.name ?? undefined);
          const dynamicField: PreflightDynamicField = {
            kind: classification.kind,
            fieldCode: code || classification.kind,
            ...(guideText ? { guideText } : {}),
            zone: zoneForRun(element),
            location: locationFor(baseZone, paragraphIndex, cellMeta),
          };
          if (classification.kind === "click-here") {
            field.clickHere = { dynamicField, ...(guideText !== undefined ? { guideText } : {}), visibleText: "", hasObjectContent: false };
          }
          dynamicFields.push(dynamicField);
        }
        state.fields.push(field);
      };
      const handleFieldEnd = (element: XmlElement) => {
        const beginRef = getAttributeValue(element, "beginIDRef") ?? getAttributeValue(element, "beginIdRef") ?? getAttributeValue(element, "beginidref");
        let index = -1;
        if (beginRef) {
          for (let cursor = state.fields.length - 1; cursor >= 0; cursor -= 1) {
            if (state.fields[cursor].id === beginRef) {
              index = cursor;
              break;
            }
          }
          if (index < 0) return;
        } else {
          index = state.fields.length - 1;
          if (index < 0) return;
        }
        const [field] = state.fields.splice(index, 1);
        finalizeFieldState(field);
      };
      const walk = (node: XmlNode, styleKey: string | undefined) => {
        for (let child = node.firstChild; child; child = child.nextSibling) {
          if (child.nodeType !== 1) continue;
          const element = child as XmlElement;
          const name = localNameOf(element);
          if (name === "p" || name === "tbl" || name === "drawText" || name === "subList") {
            const activeClickFields = state.deleteDepth === 0 ? state.fields.filter(field => field.clickHere) : [];
            if (activeClickFields.length > 0) {
              const collected = collectVisibleSubtree(element);
              for (const field of activeClickFields) {
                if (collected.text) field.clickHere!.visibleText += collected.text;
                if (collected.hasObject) field.clickHere!.hasObjectContent = true;
              }
            }
            continue;
          }
          if (state.deleteDepth === 0 && (name === "pic" || name === "ole" || name === "equation" || name === "chart")) {
            for (const field of state.fields) {
              if (field.clickHere) field.clickHere.hasObjectContent = true;
            }
          }
          let nextStyleKey = styleKey;
          if (name === "run") {
            const charPrId = getAttributeValue(element, "charPrIDRef") ?? getAttributeValue(element, "charPrIdRef") ?? "0";
            nextStyleKey = `hwpx:charPr:${charPrId}`;
          }
          if (name === "deleteBegin") {
            state.deleteMeta = resolveChangeMeta(element);
            state.deleteDepth += 1;
            continue;
          }
          if (name === "deleteEnd") {
            state.deleteDepth = Math.max(0, state.deleteDepth - 1);
            continue;
          }
          if (name === "insertBegin") {
            state.insertMeta = resolveChangeMeta(element);
            state.insertDepth += 1;
            continue;
          }
          if (name === "insertEnd") {
            state.insertDepth = Math.max(0, state.insertDepth - 1);
            continue;
          }
          if (name === "markpenBegin") {
            state.markpenDepth += 1;
            continue;
          }
          if (name === "markpenEnd") {
            state.markpenDepth = Math.max(0, state.markpenDepth - 1);
            continue;
          }
          if (name === "dutmal") {
            state.dutmalDepth += 1;
          }
          if (name === "hyperlink") {
            state.hyperlinkDepth += 1;
            const target = getAttributeValue(element, "href") ?? getAttributeValue(element, "url") ?? getAttributeValue(element, "target");
            if (target) {
              links.push({
                kind: classifyLinkTarget(target),
                target,
                visibleText: textContentOf(element).trim(),
                zone: zoneForRun(element),
                location: locationFor(baseZone, paragraphIndex, cellMeta),
                zipPath,
              });
            }
          }
          if (name === "fieldBegin") {
            handleFieldBegin(element);
            continue;
          }
          if (name === "fieldEnd") {
            handleFieldEnd(element);
            continue;
          }
          if (name === "tab") {
            addSynthetic("\t", "tab", nextStyleKey, element);
            continue;
          }
          if (name === "lineBreak") {
            addSynthetic("\n", "linebreak", nextStyleKey, element);
            continue;
          }
          if (name === "nbSpace" || name === "fwSpace") {
            addSynthetic(" ", "nbspace", nextStyleKey, element);
            continue;
          }
          if (name === "t") {
            const textElement = element;
            const elementPath = buildElementPath(textElement, root);
            let textNodeIndex = 0;
            const processTextChildren = (parent: XmlNode, rootLevel: boolean) => {
              for (let textChild = parent.firstChild; textChild; textChild = textChild.nextSibling) {
                if (textChild.nodeType === 3 || textChild.nodeType === 4) {
                  const value = textChild.nodeValue ?? "";
                  if (rootLevel) {
                    const patchTarget: PatchTarget = {
                      format: "hwpx",
                      zipPath,
                      elementPath,
                      textNodeIndex,
                    };
                    if (value) addTextRun(value, patchTarget, nextStyleKey, textElement);
                    textNodeIndex += 1;
                  } else if (value) {
                    addTextRun(value, undefined, nextStyleKey, textElement);
                  }
                  continue;
                }
                if (textChild.nodeType !== 1) continue;
                const marker = textChild as XmlElement;
                const markerName = localNameOf(marker);
                if (markerName === "deleteBegin") {
                  state.deleteMeta = resolveChangeMeta(marker);
                  state.deleteDepth += 1;
                  continue;
                }
                if (markerName === "deleteEnd") {
                  state.deleteDepth = Math.max(0, state.deleteDepth - 1);
                  continue;
                }
                if (markerName === "insertBegin") {
                  state.insertMeta = resolveChangeMeta(marker);
                  state.insertDepth += 1;
                  continue;
                }
                if (markerName === "insertEnd") {
                  state.insertDepth = Math.max(0, state.insertDepth - 1);
                  continue;
                }
                if (markerName === "markpenBegin") {
                  state.markpenDepth += 1;
                  continue;
                }
                if (markerName === "markpenEnd") {
                  state.markpenDepth = Math.max(0, state.markpenDepth - 1);
                  continue;
                }
                if (markerName === "tab") {
                  addSynthetic("\t", "tab", nextStyleKey, textElement);
                  continue;
                }
                if (markerName === "lineBreak") {
                  addSynthetic("\n", "linebreak", nextStyleKey, textElement);
                  continue;
                }
                if (markerName === "nbSpace" || markerName === "fwSpace") {
                  addSynthetic(" ", "nbspace", nextStyleKey, textElement);
                  continue;
                }
                if (markerName === "fieldBegin") {
                  handleFieldBegin(marker);
                  continue;
                }
                if (markerName === "fieldEnd") {
                  handleFieldEnd(marker);
                  continue;
                }
                if (markerName === "dutmal") {
                  state.dutmalDepth += 1;
                  processTextChildren(marker, false);
                  state.dutmalDepth = Math.max(0, state.dutmalDepth - 1);
                  continue;
                }
                processTextChildren(marker, false);
              }
            };
            processTextChildren(textElement, true);
            continue;
          }
          walk(element, nextStyleKey);
          if (name === "dutmal") state.dutmalDepth = Math.max(0, state.dutmalDepth - 1);
          if (name === "hyperlink") state.hyperlinkDepth = Math.max(0, state.hyperlinkDepth - 1);
        }
      };
      walk(paragraph, undefined);

      if (runs.length === 0) continue;
      let group: CollectedRun[] = [];
      const flushGroup = () => {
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
        group = [];
        if (!text) return;
        segmentCounter += 1;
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
        const memoField = nearestMemoField(paragraph);
        const memoFieldParams = memoField ? readFieldParameters(memoField) : {};
        const memoAncestor = nearestAncestor(paragraph, "memo");
        const author = zone === "comment"
          ? (fieldParam(memoFieldParams, "Author") ?? (memoAncestor ? getAttributeValue(memoAncestor, "author") ?? undefined : undefined))
          : undefined;
        const createdAt = zone === "comment"
          ? (fieldParam(memoFieldParams, "CreateDateTime") ?? (memoAncestor ? getAttributeValue(memoAncestor, "date") ?? undefined : undefined))
          : undefined;
        segments.push({
          id: `hwpx:${sectionIndex}:${zipPath}:${segmentCounter}`,
          zone,
          sectionIndex,
          paragraphIndex,
          location: locationFor(zone, paragraphIndex, cellMeta),
          ...(tableCoordinate ? { table: tableCoordinate } : {}),
          ...(author ? { author } : {}),
          ...(createdAt ? { createdAt } : {}),
          text,
          runs: spans,
        });
      };
      for (const run of runs) {
        if (group.length > 0 && group[0].zone !== run.zone) flushGroup();
        group.push(run);
      }
      flushGroup();
      for (const run of runs) {
        if (run.span.revision?.kind === "delete") hasDeletions = true;
        if (run.span.revision?.kind === "insert") hasInsertions = true;
      }
    }
    for (const story of storyStates.values()) {
      for (const field of story.fields) finalizeFieldState(field);
      story.fields = [];
    }
    for (const hidden of elementsByLocalName(root, "hiddenComment")) {
      const text = textContentOf(hidden).trim();
      const index = hiddenCommentMarkers.length + 1;
      hiddenCommentMarkers.push({
        location: localized(`숨은 설명 ${index}`, `Hidden comment ${index}`),
        ...(text ? { text } : {}),
      });
    }
    for (const ole of elementsByLocalName(root, "ole")) {
      const refId = getAttributeValue(ole, "binaryItemIDRef") ?? getAttributeValue(ole, "binItemIDRef") ?? getAttributeValue(ole, "id");
      const manifestItem = refId ? contentHpf.manifest.get(refId) : undefined;
      const path = manifestItem ? resolveHrefPath(manifestItem.href) : `BinData/ole-${embeddedObjects.length + 1}.ole`;
      if (!embeddedObjects.some((item) => item.internalPath === path)) {
        const entry = entryMap.get(path);
        embeddedObjects.push({
          internalPath: path,
          kind: /\.(?:xlsx?|xlsm)$/iu.test(path) ? "excel" : "ole",
          ...(entry ? { byteSize: entry.bytes?.length ?? entry.uncompressedSize } : {}),
          location: localized("본문 내장 개체", "Embedded object in body"),
        });
      }
    }
  }

  for (const entry of entries) {
    if (entry.directory) continue;
    if (!entry.filename.startsWith("BinData/")) continue;
    if (!/\.ole$/iu.test(entry.filename)) continue;
    if (embeddedObjects.some((item) => item.internalPath === entry.filename)) continue;
    embeddedObjects.push({
      internalPath: entry.filename,
      kind: "ole",
      byteSize: entry.bytes?.length ?? entry.uncompressedSize,
    });
  }

  if (metadata.previewText !== undefined) {
    const text = metadata.previewText;
    segments.push({
      id: "hwpx:preview-cache",
      zone: "preview-cache",
      sectionIndex: 0,
      paragraphIndex: 0,
      location: localized("미리보기 캐시", "Preview cache"),
      text,
      runs: [{ start: 0, end: text.length, rawText: text }],
    });
  }

  const mediaRefs = new Map<string, { altText?: string; inApprovalBox?: boolean; originalName?: string }>();
  for (const { doc } of sectionDocs) {
    const root = doc.documentElement;
    if (!root) continue;
    const { cells } = buildTableMetadata(root);
    for (const pic of [...elementsByLocalName(root, "pic"), ...elementsByLocalName(root, "img")]) {
      if (localNameOf(pic) === "img" && hasAncestor(pic, "pic")) continue;
      const imgElement = localNameOf(pic) === "img" ? pic : elementsByLocalName(pic, "img")[0];
      if (!imgElement) continue;
      const refId = getAttributeValue(imgElement, "binaryItemIDRef") ?? getAttributeValue(imgElement, "binItemIDRef")
        ?? getAttributeValue(imgElement, "src") ?? getAttributeValue(imgElement, "href");
      if (!refId) continue;
      const manifestItem = contentHpf.manifest.get(refId);
      const path = manifestItem ? resolveHrefPath(manifestItem.href) : refId;
      const commentHost = localNameOf(pic) === "pic" ? pic : nearestAncestor(pic, "pic") ?? pic;
      const shapeComment = elementsByLocalName(commentHost, "shapeComment")[0];
      const altText = shapeComment ? textContentOf(shapeComment).trim() : undefined;
      const cellAncestor = nearestAncestor(pic, "tc");
      const cell = cellAncestor ? cells.get(cellAncestor) : undefined;
      const inApprovalBox = cell?.table.isApprovalBoxCandidate === true;
      const previous = mediaRefs.get(path) ?? {};
      mediaRefs.set(path, {
        ...(altText || previous.altText ? { altText: altText || previous.altText } : {}),
        ...(inApprovalBox || previous.inApprovalBox ? { inApprovalBox: true } : {}),
        ...(previous.originalName ? { originalName: previous.originalName } : {}),
      });
    }
  }
  const mediaInputs: MediaExifInput[] = [];
  const imageEntries = entries.filter((entry) => !entry.directory && entry.bytes && (
    (entry.filename.startsWith("BinData/") && (IMAGE_EXTENSION.test(entry.filename) || detectImageMime(entry.bytes, entry.filename).startsWith("image/")))
    || (entry.filename.startsWith("BinData/") && !/\.(?:ole|bin)$/iu.test(entry.filename))
  ));
  for (const entry of imageEntries) {
    if (!entry.bytes) continue;
    const ref = mediaRefs.get(entry.filename) ?? {};
    const manifestMime = [...contentHpf.manifest.values()].find((item) => resolveHrefPath(item.href) === entry.filename)?.mediaType;
    const sha256 = await computeSha256Hex(entry.bytes);
    mediaInputs.push({
      internalPath: entry.filename,
      bytes: entry.bytes,
      mimeType: manifestMime ?? detectImageMime(entry.bytes, entry.filename),
      sha256,
      ...(ref.originalName ? { originalName: ref.originalName } : {}),
      ...(ref.altText ? { altText: ref.altText } : {}),
      ...(ref.inApprovalBox ? { inApprovalBox: true } : {}),
    });
  }
  const media = scanMediaExif(mediaInputs);

  const trackedChangeSummary: PreflightTrackedChangeSummary = {
    hasTrackedChanges: hasInsertions || hasDeletions,
    hasDeletions,
    hasInsertions,
    hasFormattingOnly: false,
    hasComplexStructureChanges: false,
    complexReasons: [],
    canAutoAcceptAll: false,
  };
  const capabilities: PreflightCapabilities = {
    canInspectTrackedChanges: true,
    canInspectComments: true,
    canInspectHiddenText: true,
    canInspectEmbeddedExif: true,
    canInspectPreviewCache: true,
    canInspectDocumentHistory: true,
    canInspectDynamicFields: true,
    unreadableLocations,
    uninspectedItems: [],
  };
  const sha256 = await computeSha256Hex(bytes);
  return {
    fileName,
    fileSize: bytes.length,
    declaredExtension,
    actualFormat: "hwpx",
    extensionMismatch: declaredExtension !== "" && declaredExtension !== "hwpx",
    patchable: true,
    sha256,
    segments,
    metadata,
    links,
    media,
    dynamicFields,
    embeddedObjects,
    documentHistory,
    hiddenCommentMarkers,
    trackedChangeSummary,
    attachmentMentions: collectAttachmentMentionsFromSegments(segments),
    capabilities,
  };
}

export async function parseHwpx(bytesInput: Uint8Array | ArrayBuffer, fileName: string): Promise<PreflightDocument> {
  return parseHwpxDocument(bytesInput, fileName);
}

export { HWPX_MIMETYPE };
