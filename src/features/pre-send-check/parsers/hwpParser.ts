import { HwpDocument } from "@rhwp/core";

import {
  PreflightError,
  type LocalizedText,
  type PreflightCapabilities,
  type PreflightDocument,
  type PreflightDynamicField,
  type PreflightLinkItem,
  type PreflightSegment,
  type PreflightTrackedChangeSummary,
  type StoryZone,
  type TableCoordinate,
  type TextRunSpan,
} from "../types.ts";
import { hasOleCompoundSignature } from "../../../utils/hwpxTemplate.ts";
import {
  classifyLinkTarget,
  computeSha256Hex,
  getDeclaredExtension,
  normalizeBytes,
  sniffPreflightFormat,
} from "./formatSniffer.ts";
import { collectAttachmentMentionsFromSegments } from "./hwpxParser.ts";
import { detectImageMime, scanMediaExif } from "./mediaExifScanner.ts";
import { parseOleContainerSummary } from "./oleSummaryParser.ts";

const APPROVAL_KEYWORD = /^(?:담당|기안|작성|검토|협조|심사|전결|결재|승인|팀장|실장|부장|과장|본부장|센터장)$/u;

interface PathStep {
  controlIndex: number;
  cellIndex?: number;
  cellParaIndex?: number;
  area?: string;
  applyTo?: number;
}

interface WalkEntry {
  kind: string;
  section: number;
  para: number;
  path: PathStep[];
  control?: number;
  offset?: number;
}

interface CellInfo {
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
}

interface TableInfo {
  tableNumber: number;
  rowCount: number;
  colCount: number;
  isApprovalBoxCandidate: boolean;
  cells: Map<number, CellInfo>;
}

interface SummaryJson {
  title?: string;
  subject?: string;
  author?: string;
  date?: string;
  keywords?: string;
  comments?: string;
  lastSavedBy?: string;
  createdAt?: string | null;
  lastSavedAt?: string | null;
}

interface MemoJson {
  id?: number;
  index?: number;
  author?: string;
  date?: string;
  text?: string;
  place?: string;
}

interface FieldJson {
  fieldId?: number;
  fieldType?: string;
  name?: string;
  guide?: string;
  command?: string;
  value?: string;
  location?: unknown;
}

function localized(ko: string, en: string): LocalizedText {
  return { ko, en };
}

function parseJsonValue<T>(text: string, label: string): T {
  try {
    return JSON.parse(text) as T;
  } catch (error) {
    throw new PreflightError("PARSE_FAILED", localized("HWP 문서 구조를 해석하지 못했습니다.", "The HWP document structure could not be parsed."), `${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function safeJson<T>(text: string, fallback: T, label: string, unreadable: LocalizedText[]): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    unreadable.push(localized(`${label} 정보를 읽지 못했습니다.`, `${label} information could not be read.`));
    return fallback;
  }
}

function cleanHwpText(value: string): string {
  return value.replace(/\r\n?/gu, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, "");
}

function addressablePath(path: readonly PathStep[]): Array<{ controlIndex: number; cellIndex: number; cellParaIndex: number }> | undefined {
  const result: Array<{ controlIndex: number; cellIndex: number; cellParaIndex: number }> = [];
  for (const step of path) {
    if (typeof step.controlIndex !== "number" || typeof step.cellIndex !== "number" || typeof step.cellParaIndex !== "number") return undefined;
    result.push({ controlIndex: step.controlIndex, cellIndex: step.cellIndex, cellParaIndex: step.cellParaIndex });
  }
  return result;
}

function addressableTablePath(path: readonly PathStep[], controlIndex: number): Array<{ controlIndex: number }> | undefined {
  const result: Array<{ controlIndex: number }> = [];
  for (const step of path) {
    if (typeof step.controlIndex !== "number") return undefined;
    result.push({ controlIndex: step.controlIndex });
  }
  result.push({ controlIndex });
  return result;
}

function pathKey(section: number, para: number, path: readonly PathStep[]): string {
  return `${section}|${para}|${JSON.stringify(path.map((step) => ({ controlIndex: step.controlIndex, cellIndex: step.cellIndex, cellParaIndex: step.cellParaIndex })))}`;
}

function zoneForPath(path: readonly PathStep[]): StoryZone {
  for (let index = path.length - 1; index >= 0; index -= 1) {
    const area = path[index].area ?? "";
    if (area === "cell") return "table-cell";
    if (area === "header") return "header";
    if (area === "footer") return "footer";
    if (area === "footnote") return "footnote";
    if (area === "endnote") return "endnote";
    if (area === "textBox") return "textbox";
    if (area === "caption") return "caption";
    if (/숨은|hidden/iu.test(area)) return "hidden-text";
  }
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
    case "textbox":
      return localized(`글상자 ${paragraphIndex}번째 문단`, `Text box paragraph ${paragraphIndex}`);
    case "caption":
      return localized(`캡션 ${paragraphIndex}번째 문단`, `Caption paragraph ${paragraphIndex}`);
    case "hidden-text":
      return localized(`숨은 설명 ${paragraphIndex}번째 문단`, `Hidden comment paragraph ${paragraphIndex}`);
    default:
      return localized(`본문 ${paragraphIndex}번째 문단`, `Body paragraph ${paragraphIndex}`);
  }
}

interface CellMeta {
  table: TableInfo;
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
}

function readCellParagraphText(document: HwpDocument, section: number, para: number, pathJson: string): string {
  const length = document.getCellParagraphLengthByPath(section, para, pathJson);
  if (length <= 0) return "";
  return cleanHwpText(document.getTextInCellByPath(section, para, pathJson, 0, length));
}

function buildTables(
  document: HwpDocument,
  walk: readonly WalkEntry[],
  unreadable: LocalizedText[],
): { tablesByKey: Map<string, TableInfo>; cellsByKey: Map<string, CellMeta> } {
  const tablesByKey = new Map<string, TableInfo>();
  const cellsByKey = new Map<string, CellMeta>();
  let tableNumber = 0;
  for (const entry of walk) {
    if (entry.kind !== "표") continue;
    if (typeof entry.control !== "number") continue;
    const prefix = entry.path;
    const tablePath = addressableTablePath(prefix, entry.control);
    if (!tablePath) {
      unreadable.push(localized("표 위치를 읽지 못했습니다.", "A table location could not be read."));
      continue;
    }
    const key = pathKey(entry.section, entry.para, prefix);
    if (tablesByKey.has(key)) continue;
    tableNumber += 1;
    const tablePathJson = JSON.stringify(tablePath);
    let dimensions: { rowCount?: number; colCount?: number; cellCount?: number };
    try {
      dimensions = JSON.parse(document.getTableDimensionsByPath(entry.section, entry.para, tablePathJson)) as { rowCount?: number; colCount?: number; cellCount?: number };
    } catch {
      unreadable.push(localized(`표 ${tableNumber}의 크기를 읽지 못했습니다.`, `The size of Table ${tableNumber} could not be read.`));
      continue;
    }
    const rowCount = Math.max(1, dimensions.rowCount ?? 1);
    const colCount = Math.max(1, dimensions.colCount ?? 1);
    const cellCount = Number.isFinite(dimensions.cellCount) ? dimensions.cellCount ?? 0 : 0;
    const cells = new Map<number, CellInfo>();
    const cellTexts: string[] = [];
    for (let cellIndex = 0; cellIndex < cellCount; cellIndex += 1) {
      const cellPath = [...tablePath.slice(0, -1), { ...tablePath[tablePath.length - 1], cellIndex, cellParaIndex: 0 }];
      const cellPathJson = JSON.stringify(cellPath);
      try {
        const info = JSON.parse(document.getCellInfoByPath(entry.section, entry.para, cellPathJson)) as { row?: number; col?: number; rowSpan?: number; colSpan?: number };
        cells.set(cellIndex, {
          row: info.row ?? 0,
          col: info.col ?? 0,
          rowSpan: Math.max(1, info.rowSpan ?? 1),
          colSpan: Math.max(1, info.colSpan ?? 1),
        });
        const paragraphCount = document.getCellParagraphCountByPath(entry.section, entry.para, cellPathJson);
        let text = "";
        for (let cellParagraph = 0; cellParagraph < paragraphCount; cellParagraph += 1) {
          const paragraphPath = [...tablePath.slice(0, -1), { ...tablePath[tablePath.length - 1], cellIndex, cellParaIndex: cellParagraph }];
          text += readCellParagraphText(document, entry.section, entry.para, JSON.stringify(paragraphPath));
        }
        cellTexts.push(text);
      } catch {
        unreadable.push(localized(`표 ${tableNumber}의 ${cellIndex + 1}번째 칸 정보를 읽지 못했습니다.`, `Cell ${cellIndex + 1} of Table ${tableNumber} could not be read.`));
      }
    }
    const approvalMatches = cellTexts.filter((text) => APPROVAL_KEYWORD.test(text.trim())).length;
    const isApprovalBoxCandidate = rowCount >= 2 && rowCount <= 5 && colCount >= 2 && colCount <= 8 && approvalMatches >= 2;
    const table: TableInfo = { tableNumber, rowCount, colCount, isApprovalBoxCandidate, cells };
    tablesByKey.set(key, table);
    for (const [cellIndex, cell] of cells) {
      cellsByKey.set(`${key}|${cellIndex}`, { table, ...cell });
    }
  }
  return { tablesByKey, cellsByKey };
}

function fieldKind(field: FieldJson): { kind?: PreflightDynamicField["kind"]; link?: boolean } {
  const raw = `${field.fieldType ?? ""} ${field.name ?? ""} ${field.command ?? ""}`.toUpperCase();
  if (raw.includes("HYPERLINK") || raw.includes("LINK")) return { link: true };
  if (/CLICK|누름틀|CLICKHERE/u.test(raw)) return { kind: "click-here" };
  if (/DATE|날짜/u.test(raw)) return { kind: "date" };
  if (/TIME|시간/u.test(raw)) return { kind: "time" };
  if (/LASTSAVED|마지막/u.test(raw)) return { kind: "last-saved-by" };
  if (/USERNAME|USER_INFO|USERINFO|작성자/u.test(raw)) return { kind: "author" };
  if (/AUTHOR|지은이/u.test(raw)) return { kind: "author" };
  if (/FILENAME|파일명/u.test(raw)) return { kind: "filename" };
  if (/SUMMARY|DOCPROPERTY|문서/u.test(raw)) return { kind: "docproperty" };
  return {};
}

export async function parseHwpDocument(
  bytesInput: Uint8Array | ArrayBuffer,
  fileName: string,
  options: { password?: string } = {},
): Promise<PreflightDocument> {
  const bytes = normalizeBytes(bytesInput);
  const declaredExtension = getDeclaredExtension(fileName);
  const sniff = await sniffPreflightFormat(bytes, fileName);
  if (sniff.actualFormat !== "hwp" && sniff.actualFormat !== "hwpx") {
    throw new PreflightError("UNSUPPORTED_FORMAT", localized("HWP/HWPX 형식이 아닙니다.", "This file is not an HWP or HWPX document."), sniff.actualFormat);
  }
  let doc: HwpDocument | undefined;
  try {
    if (options.password !== undefined) {
      try {
        doc = HwpDocument.openWithPassword(bytes, options.password);
      } catch (error) {
        throw new PreflightError(
          "WRONG_PASSWORD",
          localized("문서 비밀번호가 올바르지 않습니다.", "The document password is incorrect."),
          error instanceof Error ? error.message : String(error),
        );
      }
    } else {
      try {
        doc = new HwpDocument(bytes);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/password|비밀번호|암호|encrypt|decrypt/iu.test(message)) {
          throw new PreflightError("ENCRYPTED_DOCUMENT", localized("암호로 보호된 HWP 문서입니다. 비밀번호를 입력해 주세요.", "This HWP document is password-protected. Enter its password."), message);
        }
        throw new PreflightError("PARSE_FAILED", localized("HWP 문서를 열지 못했습니다.", "The HWP document could not be opened."), message);
      }
    }
    const unreadableLocations: LocalizedText[] = [];
    const oleSummary = hasOleCompoundSignature(bytes) ? parseOleContainerSummary(bytes) : undefined;
    const metadata = oleSummary?.metadata ?? {
      status: "absent" as const,
      customProperties: [],
      hasPreviewImage: false,
    };
    const documentSummary = safeJson<SummaryJson>(doc.getDocumentSummary(), {}, "문서 요약", unreadableLocations);
    if (documentSummary.title) metadata.title = documentSummary.title;
    if (documentSummary.subject) metadata.subject = documentSummary.subject;
    if (documentSummary.author) metadata.creator = documentSummary.author;
    if (documentSummary.keywords) metadata.keywords = documentSummary.keywords;
    if (documentSummary.comments) metadata.description = documentSummary.comments;
    if (documentSummary.lastSavedBy) metadata.lastModifiedBy = documentSummary.lastSavedBy;
    if (documentSummary.createdAt) metadata.createdAt = documentSummary.createdAt;
    if (documentSummary.lastSavedAt) metadata.modifiedAt = documentSummary.lastSavedAt;
    const hasSummaryValues = Boolean(
      documentSummary.title || documentSummary.subject || documentSummary.author || documentSummary.keywords
      || documentSummary.comments || documentSummary.lastSavedBy || documentSummary.createdAt || documentSummary.lastSavedAt,
    );
    if (metadata.status === "absent" && hasSummaryValues) metadata.status = "ok";

    const walk = parseJsonValue<WalkEntry[]>(
      doc.getControlCodes(JSON.stringify(["문단 시작", "표", "바탕쪽", "숨은 설명", "그림", "누름틀"])),
      "container walk",
    );
    if (!Array.isArray(walk)) {
      throw new PreflightError("PARSE_FAILED", localized("HWP 문서 구조 목록이 올바르지 않습니다.", "The HWP document structure list is invalid."));
    }
    const { cellsByKey } = buildTables(doc, walk, unreadableLocations);
    const segments: PreflightSegment[] = [];
    const hiddenCommentMarkers: PreflightDocument["hiddenCommentMarkers"] = [];
    const dynamicFields: PreflightDynamicField[] = [];
    const links: PreflightLinkItem[] = [];
    const paragraphCounters = new Map<string, number>();
    let segmentCounter = 0;

    for (const entry of walk) {
      if (entry.kind === "숨은 설명") {
        const index = hiddenCommentMarkers.length + 1;
        hiddenCommentMarkers.push({
          location: localized(`숨은 설명 ${index}`, `Hidden comment ${index}`),
        });
        continue;
      }
      if (entry.kind !== "문단 시작") continue;
      if (typeof entry.section !== "number" || typeof entry.para !== "number") continue;
      const zone = zoneForPath(entry.path);
      if (zone === "footnote" || zone === "endnote") {
        const buried = entry.path.slice(0, -1).some((step) => step.area === "footnote" || step.area === "endnote");
        if (buried) {
          unreadableLocations.push(localized("각주·미주 안의 문단 위치를 읽지 못했습니다.", "A paragraph inside a note could not be read."));
          continue;
        }
      }
      let text = "";
      try {
        if (entry.path.length === 0) {
          const length = doc.getParagraphLength(entry.section, entry.para);
          text = length > 0 ? cleanHwpText(doc.getTextRange(entry.section, entry.para, 0, length)) : "";
        } else {
          const path = addressablePath(entry.path);
          if (!path) {
            unreadableLocations.push(localized("문단의 컨테이너 위치를 읽지 못했습니다.", "A paragraph container location could not be read."));
            continue;
          }
          text = readCellParagraphText(doc, entry.section, entry.para, JSON.stringify(path));
        }
      } catch {
        unreadableLocations.push(localized("문단 텍스트를 읽지 못했습니다.", "A paragraph text could not be read."));
        continue;
      }
      if (!text.trim()) continue;
      let cellMeta: CellMeta | undefined;
      if (entry.path.length > 0) {
        const last = entry.path[entry.path.length - 1];
        if (last.area === "cell" && typeof last.controlIndex === "number" && typeof last.cellIndex === "number") {
          const prefix = entry.path.slice(0, -1);
          cellMeta = cellsByKey.get(`${pathKey(entry.section, entry.para, prefix)}|${last.cellIndex}`);
        }
      }
      const baseZone: StoryZone = cellMeta ? "table-cell" : zone;
      const counterKey = `${entry.section}:${baseZone}:${cellMeta?.table.tableNumber ?? 0}:${cellMeta?.row ?? 0}:${cellMeta?.col ?? 0}:${JSON.stringify(entry.path.map((step) => step.area ?? ""))}`;
      const paragraphIndex = (paragraphCounters.get(counterKey) ?? 0) + 1;
      paragraphCounters.set(counterKey, paragraphIndex);
      segmentCounter += 1;
      const tableCoordinate: TableCoordinate | undefined = cellMeta
        ? {
            tableNumber: cellMeta.table.tableNumber,
            row: cellMeta.row + 1,
            col: cellMeta.col + 1,
            rowSpan: cellMeta.rowSpan,
            colSpan: cellMeta.colSpan,
            rowCount: cellMeta.table.rowCount,
            colCount: cellMeta.table.colCount,
            isApprovalBoxCandidate: cellMeta.table.isApprovalBoxCandidate,
          }
        : undefined;
      const runs: TextRunSpan[] = [{ start: 0, end: text.length, rawText: text, ...(baseZone === "hidden-text" ? { hidden: true } : {}) }];
      segments.push({
        id: `hwp:${entry.section}:${segmentCounter}`,
        zone: baseZone,
        sectionIndex: entry.section,
        paragraphIndex,
        location: locationFor(baseZone, paragraphIndex, cellMeta),
        ...(tableCoordinate ? { table: tableCoordinate } : {}),
        text,
        runs,
      });
    }

    const memoList = safeJson<MemoJson[]>(doc.getMemoList(), [], "메모 목록", unreadableLocations);
    if (Array.isArray(memoList)) {
      memoList.forEach((memo, index) => {
        const text = cleanHwpText(String(memo.text ?? ""));
        if (!text.trim()) return;
        segmentCounter += 1;
        segments.push({
          id: `hwp:memo:${segmentCounter}`,
          zone: "comment",
          sectionIndex: 0,
          paragraphIndex: index + 1,
          location: localized(`메모 ${index + 1}`, `Comment ${index + 1}`),
          ...(memo.author ? { author: memo.author } : {}),
          ...(memo.date ? { createdAt: memo.date } : {}),
          text,
          runs: [{ start: 0, end: text.length, rawText: text }],
        });
      });
    }

    const fieldList = safeJson<FieldJson[]>(doc.getFieldList(), [], "필드 목록", unreadableLocations);
    if (Array.isArray(fieldList)) {
      for (const field of fieldList) {
        const classification = fieldKind(field);
        const code = field.command || field.fieldType || field.name || "field";
        if (classification.link) {
          const target = extractFieldLinkTarget(field);
          if (target) {
            links.push({
              kind: classifyLinkTarget(target),
              target,
              zone: "body",
              location: localized("하이퍼링크 필드", "Hyperlink field"),
            });
          }
          continue;
        }
        if (classification.kind) {
          const guideText = field.guide || field.name || undefined;
          dynamicFields.push({
            kind: classification.kind,
            fieldCode: code,
            ...(guideText ? { guideText } : {}),
            ...(field.value ? { currentValue: field.value } : {}),
            ...(classification.kind === "click-here" ? { isUnfilledPlaceholder: !field.value } : {}),
            zone: "body",
            location: localized("자동 필드", "Dynamic field"),
          });
        }
      }
    }

    const imageInputs: Array<{ internalPath: string; bytes: Uint8Array; mimeType: string }> = [];
    let imageCounter = 0;
    for (const entry of walk) {
      if (entry.kind !== "그림") continue;
      if (typeof entry.section !== "number" || typeof entry.para !== "number") continue;
      imageCounter += 1;
      const path = addressablePath(entry.path) ?? [];
      const controlCandidates: number[] = [];
      if (typeof entry.control === "number") controlCandidates.push(entry.control);
      const last = entry.path[entry.path.length - 1];
      if (last && typeof last.controlIndex === "number" && !controlCandidates.includes(last.controlIndex)) controlCandidates.push(last.controlIndex);
      if (controlCandidates.length === 0) controlCandidates.push(0);
      let data: Uint8Array | undefined;
      let mime = "";
      for (const controlIndex of controlCandidates) {
        for (const pathJson of [JSON.stringify(path), "[]", ""]) {
          try {
            const candidate = doc.getControlImageData(entry.section, entry.para, pathJson, controlIndex);
            if (candidate && candidate.length > 0) {
              data = candidate;
              try {
                mime = doc.getControlImageMime(entry.section, entry.para, pathJson, controlIndex);
              } catch {
                mime = "";
              }
              break;
            }
          } catch {
            // Try the next address form for the same image control.
          }
        }
        if (data) break;
      }
      if (!data || data.length === 0) {
        unreadableLocations.push(localized(`그림 ${imageCounter}의 이미지 데이터를 읽지 못했습니다.`, `Image data for picture ${imageCounter} could not be read.`));
        continue;
      }
      imageInputs.push({
        internalPath: `hwp:image:${entry.section}:${entry.para}:${imageCounter}`,
        bytes: data,
        mimeType: mime || detectImageMime(data, ""),
      });
    }
    const media = [];
    for (const input of imageInputs) {
      const sha256 = await computeSha256Hex(input.bytes);
      media.push(...scanMediaExif([{ ...input, sha256 }]));
    }

    const trackedChangeSummary: PreflightTrackedChangeSummary = {
      hasTrackedChanges: false,
      hasDeletions: false,
      hasInsertions: false,
      hasFormattingOnly: false,
      hasComplexStructureChanges: false,
      complexReasons: [],
      canAutoAcceptAll: false,
    };
    const capabilities: PreflightCapabilities = {
      canInspectTrackedChanges: false,
      canInspectComments: true,
      canInspectHiddenText: true,
      canInspectEmbeddedExif: true,
      canInspectPreviewCache: true,
      canInspectDocumentHistory: true,
      canInspectDynamicFields: true,
      unreadableLocations,
      uninspectedItems: [
        localized("변경 추적의 삭제 원문은 HWP 형식에서 읽지 않습니다.", "Original text of tracked-change deletions is not read from HWP files."),
      ],
    };
    return {
      fileName,
      fileSize: bytes.length,
      declaredExtension,
      actualFormat: sniff.actualFormat,
      extensionMismatch: declaredExtension !== "" && declaredExtension !== sniff.actualFormat,
      patchable: false,
      sha256: await computeSha256Hex(bytes),
      segments,
      metadata,
      links,
      media,
      dynamicFields,
      embeddedObjects: oleSummary?.embeddedObjects ?? [],
      documentHistory: oleSummary?.documentHistory ?? { present: false, versionCount: 0, entries: [] },
      hiddenCommentMarkers,
      trackedChangeSummary,
      attachmentMentions: collectAttachmentMentionsFromSegments(segments),
      capabilities,
    };
  } finally {
    doc?.free();
  }
}

function extractFieldLinkTarget(field: FieldJson): string {
  const source = `${field.command ?? ""} ${field.name ?? ""} ${field.value ?? ""}`;
  const quoted = /["']([^"']+)["']/u.exec(source);
  if (quoted) return quoted[1].trim();
  const url = /(?:https?:\/\/|mailto:)\S+/iu.exec(source);
  if (url) return url[0];
  const command = (field.command ?? "").trim();
  if (/^(?:https?:|mailto:)/iu.test(command)) return command;
  return "";
}

export async function parseHwp(
  bytesInput: Uint8Array | ArrayBuffer,
  fileName: string,
  options: { password?: string } = {},
): Promise<PreflightDocument> {
  return parseHwpDocument(bytesInput, fileName, options);
}
