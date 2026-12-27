import docToText, { type LegacyWordModel, type LegacyWordParagraph } from "legacy-word-doc-reader";

import {
  PreflightError,
  type LocalizedText,
  type PreflightCapabilities,
  type PreflightDocument,
  type PreflightSegment,
  type PreflightTrackedChangeSummary,
  type TableCoordinate,
  type TextRunSpan,
} from "../types.ts";
import {
  computeSha256Hex,
  getDeclaredExtension,
  normalizeBytes,
  sniffPreflightFormat,
} from "./formatSniffer.ts";
import { collectAttachmentMentionsFromSegments } from "./hwpxParser.ts";
import { parseOleContainerSummary } from "./oleSummaryParser.ts";

const APPROVAL_KEYWORD = /^(?:담당|기안|작성|검토|협조|심사|전결|결재|승인|팀장|실장|부장|과장|본부장|센터장)$/u;

function localized(ko: string, en: string): LocalizedText {
  return { ko, en };
}

function paragraphText(paragraph: LegacyWordParagraph): string {
  return (paragraph.runs ?? []).map((run) => typeof run.text === "string" ? run.text : "").join("");
}

function paragraphRuns(text: string): TextRunSpan[] {
  return text ? [{ start: 0, end: text.length, rawText: text }] : [];
}

function storySegments(
  paragraphs: LegacyWordParagraph[] | undefined,
  zone: PreflightSegment["zone"],
  idPrefix: string,
  koLabel: string,
  enLabel: string,
): PreflightSegment[] {
  const segments: PreflightSegment[] = [];
  let paragraphIndex = 0;
  const list = paragraphs ?? [];
  for (const paragraph of list) {
    if (paragraph.kind === "cell" || paragraph.kind === "rowEnd") continue;
    const text = paragraphText(paragraph);
    if (!text.trim()) continue;
    paragraphIndex += 1;
    segments.push({
      id: `${idPrefix}:${segments.length}`,
      zone,
      sectionIndex: 0,
      paragraphIndex,
      location: localized(`${koLabel} ${paragraphIndex}번째 문단`, `${enLabel} ${paragraphIndex}`),
      text,
      runs: paragraphRuns(text),
    });
  }
  return segments;
}

function bodySegments(body: LegacyWordParagraph[] | undefined): PreflightSegment[] {
  const segments: PreflightSegment[] = [];
  const list = body ?? [];
  let paragraphIndex = 0;
  let tableNumber = 0;
  let index = 0;
  const flushTable = (tableParagraphs: LegacyWordParagraph[]) => {
    if (tableParagraphs.length === 0) return;
    tableNumber += 1;
    const rows: LegacyWordParagraph[][] = [];
    let currentRow: LegacyWordParagraph[] = [];
    for (const paragraph of tableParagraphs) {
      currentRow.push(paragraph);
      if (paragraph.kind === "rowEnd") {
        rows.push(currentRow);
        currentRow = [];
      }
    }
    if (currentRow.length > 0) rows.push(currentRow);
    const rowCount = rows.length;
    const colCount = Math.max(1, ...rows.map((row) => row.length));
    const approvalMatches = rows.flat().filter((paragraph) => APPROVAL_KEYWORD.test(paragraphText(paragraph).trim())).length;
    const isApprovalBoxCandidate = rowCount >= 2 && rowCount <= 5 && colCount >= 2 && colCount <= 8 && approvalMatches >= 2;
    rows.forEach((row, rowIndex) => {
      row.forEach((cellParagraph, colIndex) => {
        const text = paragraphText(cellParagraph);
        if (!text.trim()) return;
        const table: TableCoordinate = {
          tableNumber,
          row: rowIndex + 1,
          col: colIndex + 1,
          rowSpan: 1,
          colSpan: 1,
          rowCount,
          colCount,
          isApprovalBoxCandidate,
        };
        segments.push({
          id: `doc:table:${tableNumber}:${rowIndex + 1}:${colIndex + 1}:${segments.length}`,
          zone: "table-cell",
          sectionIndex: 0,
          paragraphIndex: colIndex + 1,
          location: localized(`표 ${tableNumber} · ${rowIndex + 1}행 ${colIndex + 1}열`, `Table ${tableNumber}, row ${rowIndex + 1}, col ${colIndex + 1}`),
          table,
          text,
          runs: paragraphRuns(text),
        });
      });
    });
  };
  let tableParagraphs: LegacyWordParagraph[] = [];
  while (index < list.length) {
    const paragraph = list[index];
    index += 1;
    if (paragraph.kind === "cell" || paragraph.kind === "rowEnd") {
      tableParagraphs.push(paragraph);
      continue;
    }
    if (tableParagraphs.length > 0) {
      flushTable(tableParagraphs);
      tableParagraphs = [];
    }
    const text = paragraphText(paragraph);
    if (!text.trim()) continue;
    paragraphIndex += 1;
    segments.push({
      id: `doc:body:${segments.length}`,
      zone: "body",
      sectionIndex: 0,
      paragraphIndex,
      location: localized(`본문 ${paragraphIndex}번째 문단`, `Body paragraph ${paragraphIndex}`),
      text,
      runs: paragraphRuns(text),
    });
  }
  flushTable(tableParagraphs);
  return segments;
}

export async function parseDocDocument(bytesInput: Uint8Array | ArrayBuffer, fileName: string): Promise<PreflightDocument> {
  const bytes = normalizeBytes(bytesInput);
  const declaredExtension = getDeclaredExtension(fileName);
  const sniff = await sniffPreflightFormat(bytes, fileName);
  if (sniff.actualFormat !== "doc") {
    throw new PreflightError("UNSUPPORTED_FORMAT", localized("DOC 형식이 아닙니다.", "This file is not a DOC document."), sniff.actualFormat);
  }
  let model: LegacyWordModel | null;
  try {
    model = docToText.model(bytes);
  } catch (error) {
    throw new PreflightError("PARSE_FAILED", localized("DOC 문서를 해석하지 못했습니다.", "The DOC document could not be parsed."), error instanceof Error ? error.message : String(error));
  }
  if (!model) {
    throw new PreflightError("PARSE_FAILED", localized("DOC 문서를 해석하지 못했습니다. 손상되었거나 지원하지 않는 DOC 형식일 수 있습니다.", "The DOC document could not be parsed. It may be damaged or use an unsupported DOC variant."));
  }
  const oleSummary = parseOleContainerSummary(bytes);
  const segments: PreflightSegment[] = [
    ...bodySegments(model.body),
    ...storySegments(model.header, "header", "doc:header", "머리말", "Header"),
    ...storySegments(model.footer, "footer", "doc:footer", "꼬리말", "Footer"),
    ...storySegments(model.footnotes, "footnote", "doc:footnote", "각주", "Footnote"),
    ...storySegments(model.endnotes, "endnote", "doc:endnote", "미주", "Endnote"),
    ...storySegments(model.annotations, "comment", "doc:comment", "메모", "Comment"),
  ];
  const capabilities: PreflightCapabilities = {
    canInspectTrackedChanges: false,
    canInspectComments: true,
    canInspectHiddenText: false,
    canInspectEmbeddedExif: false,
    canInspectPreviewCache: false,
    canInspectDocumentHistory: true,
    canInspectDynamicFields: false,
    unreadableLocations: [],
    uninspectedItems: [
      localized("변경 추적 정보는 DOC 형식에서 점검하지 않습니다.", "Tracked changes are not inspected in DOC format."),
      localized("숨은 텍스트는 DOC 형식에서 점검하지 않습니다.", "Hidden text is not inspected in DOC format."),
      localized("내장 이미지의 EXIF 정보는 DOC 형식에서 점검하지 않습니다.", "Embedded image EXIF metadata is not inspected in DOC format."),
      localized("미리보기 캐시는 DOC 형식에서 점검하지 않습니다.", "Preview cache is not inspected in DOC format."),
      localized("자동 날짜·작성자 필드는 DOC 형식에서 점검하지 않습니다.", "Dynamic date and author fields are not inspected in DOC format."),
    ],
  };
  const trackedChangeSummary: PreflightTrackedChangeSummary = {
    hasTrackedChanges: false,
    hasDeletions: false,
    hasInsertions: false,
    hasFormattingOnly: false,
    hasComplexStructureChanges: false,
    complexReasons: [],
    canAutoAcceptAll: false,
  };
  return {
    fileName,
    fileSize: bytes.length,
    declaredExtension,
    actualFormat: "doc",
    extensionMismatch: declaredExtension !== "" && declaredExtension !== "doc",
    patchable: false,
    sha256: await computeSha256Hex(bytes),
    segments,
    metadata: oleSummary.metadata,
    links: [],
    media: [],
    dynamicFields: [],
    embeddedObjects: oleSummary.embeddedObjects,
    documentHistory: oleSummary.documentHistory,
    hiddenCommentMarkers: [],
    trackedChangeSummary,
    attachmentMentions: collectAttachmentMentionsFromSegments(segments),
    capabilities,
  };
}

export async function parseDoc(bytesInput: Uint8Array | ArrayBuffer, fileName: string): Promise<PreflightDocument> {
  return parseDocDocument(bytesInput, fileName);
}
