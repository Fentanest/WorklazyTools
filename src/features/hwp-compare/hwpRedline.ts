import { HwpDocument } from "@rhwp/core";

import { alignDocumentSequence, alignSequence, type SequenceGroup } from "../document-compare/documentAlignment";
import { diffText } from "../document-compare/documentComparison";
import type { ComparisonBlock, ComparisonTable } from "../document-compare/documentComparison";
import type { WordCompareResult } from "../word-compare/types";

/**
 * The input the HWP worker keeps for the redline pass: the same models it compared, plus the
 * raw paragraph text (`rawText`, `rawParagraphs`) the rhwp offset APIs address. `text` keeps the
 * display form (outline numbers and cleaned control characters) used for matching; every character
 * edit is measured on the raw form so `insertText`/`applyCharFormat` receive rhwp's own offsets.
 */
export interface RedlineTablePathStep {
  controlIndex: number;
  cellIndex?: number;
  cellParaIndex?: number;
}

export interface RedlineCellMeta {
  cellIdx: number;
  row: number;
  col: number;
  rawParagraphs: string[];
}

export interface RedlineTable extends ComparisonTable {
  section: number;
  paragraph: number;
  control: number;
  path: RedlineTablePathStep[];
  cellsByPos: Record<string, RedlineCellMeta>;
}

export interface RedlineBlock extends ComparisonBlock {
  rawText?: string;
  table?: RedlineTable;
}

export interface RedlineModel {
  blocks: RedlineBlock[];
}

export interface HwpRedlineInput {
  beforeName: string;
  afterName: string;
  before: RedlineModel;
  after: RedlineModel;
  comparison: WordCompareResult;
  formatting: boolean;
  tables: boolean;
  afterBuffer: ArrayBuffer;
  afterPassword?: string;
  afterFormat: "hwp" | "hwpx";
  language: "ko" | "en";
}

export interface HwpRedlineResult {
  trackedBuffer?: ArrayBuffer;
  trackedFormat: "hwp" | "hwpx";
  /** A localized sentence for the screen warnings when the redline document could not be made. */
  warning?: string;
}

const ADD_FORMAT = JSON.stringify({ bold: true, textColor: "#dc2626" });
const DEL_FORMAT = JSON.stringify({ strikethrough: true, strikeColor: "#1d4ed8", textColor: "#1d4ed8" });
const MOVE_FROM_FORMAT = JSON.stringify({ strikethrough: true, strikeColor: "#15803d", textColor: "#15803d" });
const MOVE_TO_FORMAT = JSON.stringify({ underline: true, textColor: "#15803d" });
const NOTE_FORMAT = JSON.stringify({ bold: true, textColor: "#7c2d12", shadeColor: "#fff3b0" });
const SHADE_FORMAT = JSON.stringify({ shadeColor: "#ede9fe" });
const CELL_CHANGED_FILL = "#fff3b0";
const CELL_FORMAT_FILL = "#ede9fe";

class RedlineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RedlineError";
  }
}

interface EditTarget {
  section: number;
  paragraph: number;
  /** Cell/text-box paragraph path ("cell_path_json"). Absent for body paragraphs. */
  path?: string;
}

type EditOp =
  | { type: "add"; start: number; end: number; text: string }
  | { type: "del"; offset: number; text: string };

interface Insertion {
  section: number;
  /** Paragraph to insert before; `null` appends at the end of the section. */
  insertBeforePara: number | null;
  text: string;
  /** Character shape for the inserted line; deleted lines default to blue strikethrough. */
  format?: string;
}

/**
 * Paints the comparison onto a copy of the revised HWP/HWPX document and saves it in the same
 * format as the input. It never falls back to another format: every failure returns
 * `trackedBuffer: undefined` with a localized warning.
 */
export function buildHwpRedline(input: HwpRedlineInput): HwpRedlineResult {
  const L = (ko: string, en: string) => input.language === "en" ? en : ko;
  const format = input.afterFormat;
  const doc = openRevisedDocument(input);
  if (!doc) return failure(format, L, L("수정 후 문서를 다시 열지 못했습니다", "the revised document could not be reopened"));
  try {
    assertDocumentInfo(doc, L);
    const insertions: Insertion[] = [];
    const moves = paintDocument(doc, input, insertions, L);
    insertDeletedParagraphs(doc, insertions, L);
    insertNoteParagraph(doc, input, moves, L);
    const saved = format === "hwpx" ? doc.exportHwpx() : doc.exportHwp();
    if (!saved || saved.byteLength === 0) throw new RedlineError(L("저장한 파일이 비어 있습니다", "the saved file is empty"));
    const buffer = saved.buffer.slice(saved.byteOffset, saved.byteOffset + saved.byteLength) as ArrayBuffer;
    const metadataChanged = input.comparison.changes.some((change) =>
      change.section === "headerFooter" || change.section === "note" || change.section === "comment");
    return {
      trackedBuffer: buffer,
      trackedFormat: format,
      ...(metadataChanged ? { warning: L(
        "머리말·꼬리말·각주·미주·메모 변경은 한글 변경 표시 문서가 아닌 화면 비교 결과에서 확인해 주세요.",
        "Review header, footer, footnote, endnote and comment changes in the on-screen comparison, not in the HWP redline document.",
      ) } : {}),
    };
  } catch (error) {
    console.error("[hwp-redline] stage=paint", error);
    const reason = error instanceof RedlineError
      ? error.message
      : L("문서 구조를 변경 표시로 칠하지 못했습니다", "the document structure could not be marked");
    return failure(format, L, reason);
  } finally {
    doc.free();
  }
}

function openRevisedDocument(input: HwpRedlineInput): HwpDocument | undefined {
  try {
    const bytes = new Uint8Array(input.afterBuffer);
    return input.afterPassword ? HwpDocument.openWithPassword(bytes, input.afterPassword) : new HwpDocument(bytes);
  } catch (error) {
    console.error("[hwp-redline] stage=open", error);
    return undefined;
  }
}

function failure(format: "hwp" | "hwpx", L: (ko: string, en: string) => string, reason: string): HwpRedlineResult {
  return {
    trackedFormat: format,
    warning: L(
      `한글 변경 표시 문서를 만들 수 없습니다(${reason}). 화면 비교 결과는 그대로 확인할 수 있습니다.`,
      `Could not create the HWP redline document (${reason}). The on-screen comparison is still available.`,
    ),
  };
}

/**
 * rhwp 0.9.2 writes `applyCharFormat` through the document's character-shape table. Documents built
 * by `HwpDocument.createEmpty()` without `createBlankDocument()` have an empty DocInfo
 * (`fontsUsed` and styles both empty), and painting them overwrites every character size or style
 * (measured on the reported failure: the whole body becomes fontSize 0 or red bold). Real files
 * saved by Hangul Word Processor always carry that table, so an empty one stops the redline here.
 */
function assertDocumentInfo(doc: HwpDocument, L: (ko: string, en: string) => string) {
  const info = parseJson<{ fontsUsed?: unknown[] }>(doc.getDocumentInfo(), "document info");
  const styles = parseJson<unknown[]>(doc.getStyleList(), "style list");
  const fonts = Array.isArray(info.fontsUsed) ? info.fontsUsed : [];
  const styleList = Array.isArray(styles) ? styles : [];
  if (fonts.length === 0 && styleList.length === 0) {
    throw new RedlineError(L("문서에 글자 모양·스타일 정보가 없습니다", "the document has no character-shape or style information"));
  }
}

function paintDocument(doc: HwpDocument, input: HwpRedlineInput, insertions: Insertion[], L: (ko: string, en: string) => string) {
  const groups = alignDocumentSequence(input.before.blocks, input.after.blocks, {
    textOf: (block) => block.text,
    compatible: (left, right) => left.type === right.type,
    canGroup: (block) => block.type === "paragraph",
    include: (block) => block.type === "table"
      ? input.tables
      : Boolean(block.text.trim()) || Boolean(block.comments?.length) || Boolean(block.source?.opaqueSignature),
  });
  // The comparison result lists one table entry per table group, in the same group order.
  let tableIndex = 0;
  const nextPositions = nextAfterPositions(groups, input.after.blocks);
  const movedInsertions: Array<{ beforeIndex: number; insertion: Insertion }> = [];
  let movedCount = 0;
  for (const [groupIndex, group] of groups.entries()) {
    const leftBlocks = group.beforeIndexes.map((index) => input.before.blocks[index]);
    const rightBlocks = group.afterIndexes.map((index) => input.after.blocks[index]);
    if (leftBlocks.some((block) => block.type === "table") || rightBlocks.some((block) => block.type === "table")) {
      const comparison = input.comparison.tables[tableIndex];
      tableIndex += 1;
      if (!comparison) throw new RedlineError(L("표 비교 결과를 찾지 못했습니다", "the table comparison result could not be found"));
      const leftTable = leftBlocks.find((block) => block.type === "table")?.table;
      const rightTable = rightBlocks.find((block) => block.type === "table")?.table;
      if (rightTable) {
        paintTable(doc, comparison, leftTable, rightTable, insertions, L);
        continue;
      }
      if (leftTable) {
        queueDeletedTable(leftTable, nextPositions[groupIndex], insertions);
      }
      continue;
    }
    if (!leftBlocks.length) {
      for (const block of rightBlocks) {
        const text = rawTextOf(block);
        if (!text.length) continue;
        const target = targetOf(block, L);
        applyCharacterFormat(doc, target, 0, text.length, ADD_FORMAT, L);
        assertAppliedFont(doc, target, 0, L);
      }
      continue;
    }
    if (!rightBlocks.length) {
      const section = sectionOf(leftBlocks[0]);
      const position = nextPositions[groupIndex];
      const insertBefore = position && position.section === section ? position.paragraph : undefined;
      for (const block of leftBlocks) {
        const text = displayTextOf(block);
        if (!text.trim().length) continue;
        insertions.push({ section, insertBeforePara: insertBefore ?? null, text });
      }
      continue;
    }
    if (group.moved && leftBlocks.length === 1 && rightBlocks.length === 1) {
      // Word shows a moved paragraph struck through at its old position and underlined at the new
      // one. Insert the struck original before its nearest surviving anchor, and mark the
      // destination green (edits inside it keep the red/blue change marks on top).
      const before = leftBlocks[0];
      const after = rightBlocks[0];
      const section = sectionOf(before);
      const anchor = moveBeforeAnchor(group, groups, input.after.blocks);
      const text = displayTextOf(before);
      if (text.trim().length) {
        movedInsertions.push({
          beforeIndex: group.beforeIndexes[0],
          insertion: { section, insertBeforePara: anchor && anchor.section === section ? anchor.paragraph : null, text, format: MOVE_FROM_FORMAT },
        });
      }
      movedCount += 1;
      const target = targetOf(after, L);
      const afterText = rawTextOf(after);
      if (afterText.length) {
        applyCharacterFormat(doc, target, 0, afterText.length, MOVE_TO_FORMAT, L);
        assertAppliedFont(doc, target, 0, L);
      }
      const ops = diffOps(rawTextOf(before), afterText);
      if (ops.length) applyCharacterEdits(doc, target, afterText, ops, L);
      continue;
    }
    paintParagraphGroup(doc, leftBlocks, rightBlocks, input, L);
  }
  movedInsertions.sort((left, right) => left.beforeIndex - right.beforeIndex);
  for (const moved of movedInsertions) insertions.push(moved.insertion);
  return movedCount;
}

/** The paragraph position of the nearest surviving block after `group` in the original order:
 * inserting the struck moved copy before it keeps its place in the first version. */
function moveBeforeAnchor(group: SequenceGroup, groups: SequenceGroup[], afterBlocks: RedlineBlock[]): Position | undefined {
  const original = Math.min(...group.beforeIndexes);
  let nextBefore = Number.POSITIVE_INFINITY;
  let anchor: Position | undefined;
  for (const other of groups) {
    if (other === group || other.moved || !other.beforeIndexes.length || !other.afterIndexes.length) continue;
    const before = Math.min(...other.beforeIndexes);
    if (before <= original || before >= nextBefore) continue;
    const position = positionOf(afterBlocks[other.afterIndexes[0]]);
    if (!position) continue;
    nextBefore = before;
    anchor = position;
  }
  return anchor;
}

function paintParagraphGroup(doc: HwpDocument, leftBlocks: RedlineBlock[], rightBlocks: RedlineBlock[], input: HwpRedlineInput, L: (ko: string, en: string) => string) {
  const beforeRaw = leftBlocks.map(rawTextOf);
  const afterRaw = rightBlocks.map(rawTextOf);
  const beforeJoined = beforeRaw.join("\n");
  const afterJoined = afterRaw.join("\n");
  if (beforeJoined === afterJoined) {
    const textChanged = leftBlocks.map((block) => block.text).join("\n") !== rightBlocks.map((block) => block.text).join("\n");
    const formattingChanged = input.formatting
      && (leftBlocks.length !== 1 || rightBlocks.length !== 1 || leftBlocks[0].format !== rightBlocks[0].format);
    if (!textChanged && !formattingChanged) return;
    // An outline label change (or a 1:1 formatting change) only shades the surviving paragraph.
    for (const block of rightBlocks) {
      const text = rawTextOf(block);
      if (!text.length) continue;
      const target = targetOf(block, L);
      applyCharacterFormat(doc, target, 0, text.length, SHADE_FORMAT, L);
      assertAppliedFont(doc, target, 0, L);
    }
    return;
  }
  if (leftBlocks.length === 1 && rightBlocks.length === 1) {
    const target = targetOf(rightBlocks[0], L);
    applyCharacterEdits(doc, target, afterRaw[0], diffOps(beforeRaw[0], afterRaw[0]), L);
    return;
  }
  const opsByBlock = blockCharacterOps(beforeRaw, afterRaw);
  rightBlocks.forEach((block, index) => {
    if (!opsByBlock[index].length) return;
    const target = targetOf(block, L);
    applyCharacterEdits(doc, target, afterRaw[index], opsByBlock[index], L);
  });
}

function paintTable(
  doc: HwpDocument,
  comparison: WordCompareResult["tables"][number],
  beforeTable: RedlineTable | undefined,
  afterTable: RedlineTable,
  insertions: Insertion[],
  L: (ko: string, en: string) => string,
) {
  const rowBefore = new Map<number, number | null>();
  for (const pair of comparison.rowPairs) if (pair.afterIndex !== null) rowBefore.set(pair.afterIndex, pair.beforeIndex);
  const columnBefore = new Map<number, number | null>();
  for (const pair of comparison.columnPairs) if (pair.afterIndex !== null) columnBefore.set(pair.afterIndex, pair.beforeIndex);

  for (let row = 0; row < comparison.afterKinds.length; row += 1) {
    for (let column = 0; column < (comparison.afterKinds[row]?.length ?? 0); column += 1) {
      const kind = comparison.afterKinds[row]?.[column];
      if (kind !== "changed" && kind !== "added" && kind !== "deleted" && kind !== "format") continue;
      const cell = afterTable.cellsByPos[`${row}:${column}`];
      if (!cell) continue; // A merged-away grid position has no addressable cell.
      setCellFill(doc, afterTable, cell.cellIdx, kind === "format" ? CELL_FORMAT_FILL : CELL_CHANGED_FILL, L);
      if (kind === "format") continue;
      const beforeRow = rowBefore.get(row);
      const beforeColumn = columnBefore.get(column);
      const beforeCell = beforeTable && beforeRow !== null && beforeRow !== undefined && beforeColumn !== null && beforeColumn !== undefined
        ? beforeTable.cellsByPos[`${beforeRow}:${beforeColumn}`]
        : undefined;
      if (kind === "added" || kind === "deleted" || !beforeCell) {
        for (let paragraph = 0; paragraph < cell.rawParagraphs.length; paragraph += 1) {
          const text = cell.rawParagraphs[paragraph];
          if (!text.length) continue;
          const target = cellTarget(afterTable, cell.cellIdx, paragraph);
          applyCharacterFormat(doc, target, 0, text.length, ADD_FORMAT, L);
          assertAppliedFont(doc, target, 0, L);
        }
        continue;
      }
      paintCellText(doc, afterTable, cell, beforeCell, L);
    }
  }

  for (const pair of comparison.rowPairs) {
    if (pair.afterIndex !== null || pair.beforeIndex === null) continue;
    const row = comparison.before[pair.beforeIndex];
    if (!row) continue;
    const line = row.map((cell) => cell.text.trim()).filter(Boolean).join(" | ");
    if (!line) continue;
    insertions.push({
      section: afterTable.section,
      // The deleted row is summarised right below the surviving table, not above it.
      insertBeforePara: afterTable.paragraph + 1,
      text: line,
    });
  }
}

/** Marks the text changes of one surviving cell: additions red bold, deletions inserted struck out.
 * Cell paragraphs are paired with `alignSequence`; a paragraph that only the before file has is
 * queued as struck text inside the nearest surviving cell paragraph (paragraphs in a cell cannot be
 * re-created through the path API, so its text is restored, not its paragraph break). */
function paintCellText(doc: HwpDocument, table: RedlineTable, cell: RedlineCellMeta, before: RedlineCellMeta, L: (ko: string, en: string) => string) {
  const pending: Array<{ paraIndex: number; offset: number; text: string }> = [];
  if (before.rawParagraphs.length === 1 && cell.rawParagraphs.length === 1) {
    const target = cellTarget(table, cell.cellIdx, 0);
    applyCharacterEdits(doc, target, cell.rawParagraphs[0], diffOps(before.rawParagraphs[0], cell.rawParagraphs[0]), L);
    return;
  }
  const pairs = alignSequence(before.rawParagraphs, cell.rawParagraphs, (text) => text);
  for (const pair of pairs) {
    if (pair.afterIndex === null) {
      const text = pair.beforeIndex === null ? "" : before.rawParagraphs[pair.beforeIndex];
      if (!text.trim()) continue;
      // Restore the deleted paragraph's text where its neighbour still exists (reverse order below).
      const paraIndex = Math.min(pair.beforeIndex ?? 0, Math.max(0, cell.rawParagraphs.length - 1));
      const end = cell.rawParagraphs[paraIndex]?.length ?? 0;
      pending.push({ paraIndex, offset: end, text: ` ${text}` });
      continue;
    }
    const afterText = cell.rawParagraphs[pair.afterIndex];
    const target = cellTarget(table, cell.cellIdx, pair.afterIndex);
    if (pair.beforeIndex === null) {
      if (!afterText.length) continue;
      applyCharacterFormat(doc, target, 0, afterText.length, ADD_FORMAT, L);
      assertAppliedFont(doc, target, 0, L);
      continue;
    }
    const beforeText = before.rawParagraphs[pair.beforeIndex];
    if (beforeText === afterText) continue;
    applyCharacterEdits(doc, target, afterText, diffOps(beforeText, afterText), L);
  }
  pending.sort((left, right) => right.paraIndex - left.paraIndex || right.offset - left.offset);
  for (const item of pending) {
    const target = cellTarget(table, cell.cellIdx, item.paraIndex);
    okay(doc.insertTextInCellByPath(target.section, target.paragraph, target.path!, item.offset, item.text), L);
    const end = item.offset + item.text.length;
    okay(doc.applyCharFormatInCellByPath(target.section, target.paragraph, target.path!, item.offset, end, DEL_FORMAT), L);
    assertAppliedFont(doc, target, item.offset, L);
  }
}

function queueDeletedTable(table: RedlineTable, next: Position | undefined, insertions: Insertion[]) {
  const section = table.section;
  const insertBefore = next && next.section === section ? next.paragraph : null;
  for (const row of table.grid) {
    const line = row.map((cell) => cell.text.trim()).filter(Boolean).join(" | ");
    if (!line) continue;
    insertions.push({ section, insertBeforePara: insertBefore, text: line });
  }
}

/** Inserts deleted body paragraphs/tables/rows back into the revised document as struck-out text.
 * Applying from the last section and paragraph backwards keeps the already computed addresses valid;
 * paragraph 0 is written with `insertText` + `splitParagraph` because `insertParagraph(sec, 0)` moves
 * the section and column definitions that paragraph owns. */
function insertDeletedParagraphs(doc: HwpDocument, insertions: Insertion[], L: (ko: string, en: string) => string) {
  const grouped = new Map<string, { section: number; paragraph: number | null; lines: Array<{ text: string; format?: string }> }>();
  for (const insertion of insertions) {
    const key = `${insertion.section}|${insertion.insertBeforePara}`;
    let entry = grouped.get(key);
    if (!entry) {
      entry = { section: insertion.section, paragraph: insertion.insertBeforePara, lines: [] };
      grouped.set(key, entry);
    }
    entry.lines.push({ text: insertion.text, format: insertion.format });
  }
  const order = (value: number | null) => value === null ? Number.POSITIVE_INFINITY : value;
  const entries = [...grouped.values()].sort((left, right) => right.section - left.section || order(right.paragraph) - order(left.paragraph));
  for (const entry of entries) {
    const count = doc.getParagraphCount(entry.section);
    if (count <= 0) continue;
    if (entry.paragraph === 0) {
      for (const line of [...entry.lines].reverse()) {
        okay(doc.insertText(entry.section, 0, 0, line.text), L);
        okay(doc.splitParagraph(entry.section, 0, line.text.length), L);
        okay(doc.applyCharFormat(entry.section, 0, 0, line.text.length, line.format ?? DEL_FORMAT), L);
        assertAppliedFont(doc, { section: entry.section, paragraph: 0 }, 0, L);
      }
      continue;
    }
    let index = entry.paragraph === null ? count : Math.min(entry.paragraph, count);
    for (const line of entry.lines) {
      okay(doc.insertParagraph(entry.section, index), L);
      okay(doc.insertText(entry.section, index, 0, line.text), L);
      okay(doc.applyCharFormat(entry.section, index, 0, line.text.length, line.format ?? DEL_FORMAT), L);
      assertAppliedFont(doc, { section: entry.section, paragraph: index }, 0, L);
      index += 1;
    }
  }
}

function insertNoteParagraph(doc: HwpDocument, input: HwpRedlineInput, moves: number, L: (ko: string, en: string) => string) {
  const changeCount = input.comparison.changes.length;
  const moveHint = moves > 0
    ? input.language === "en"
      ? " · Green strikethrough/underline = moved"
      : " · 초록 취소선/밑줄 = 이동"
    : "";
  const note = (input.language === "en"
    ? `[Redline Copy] ${input.beforeName} → ${input.afterName} · ${changeCount} changes · Blue strikethrough = deleted, Red bold = added, Yellow cell = changed cell (layout may differ slightly from the original)`
    : `[변경 표시본] ${input.beforeName} → ${input.afterName} · 바뀐 곳 ${changeCount}개 · 파란 취소선 = 삭제, 빨간 굵은 글자 = 추가, 노란 칸 = 바뀐 칸 (배치가 원본과 조금 다를 수 있음)`) + moveHint;
  // Paragraph 0 carries the section/column definitions: write the note at its start and split,
  // never insert a paragraph before it.
  okay(doc.insertText(0, 0, 0, note), L);
  okay(doc.splitParagraph(0, 0, note.length), L);
  okay(doc.applyCharFormat(0, 0, 0, note.length, NOTE_FORMAT), L);
  const props = parseJson<{ fontSize?: number }>(doc.getCharPropertiesAt(0, 0, 0), "note character properties");
  if (!(typeof props.fontSize === "number" && props.fontSize > 0)) {
    throw new RedlineError(L("적용한 글자의 크기를 확인하지 못했습니다", "the applied character size could not be verified"));
  }
}

function setCellFill(doc: HwpDocument, table: RedlineTable, cellIdx: number, color: string, L: (ko: string, en: string) => string) {
  const path = cellPathJson(table, cellIdx, 0);
  const properties = parseJson<Record<string, unknown>>(doc.getCellPropertiesByPath(table.section, table.paragraph, path, cellIdx), "cell properties");
  okay(doc.setCellPropertiesByPath(table.section, table.paragraph, path, cellIdx, JSON.stringify({ ...properties, fillType: "solid", fillColor: color })), L);
}

function cellTarget(table: RedlineTable, cellIdx: number, paraIndex: number): EditTarget {
  return { section: table.section, paragraph: table.paragraph, path: cellPathJson(table, cellIdx, paraIndex) };
}

function cellPathJson(table: RedlineTable, cellIdx: number, paraIndex: number) {
  const last = table.path[table.path.length - 1];
  return JSON.stringify([
    ...table.path.slice(0, -1),
    { ...last, cellIndex: cellIdx, cellParaIndex: paraIndex },
  ]);
}

function targetOf(block: RedlineBlock, L: (ko: string, en: string) => string): EditTarget {
  const source = block.nativeSource;
  if (!source || source.format !== "hwp") throw new RedlineError(L("문서 위치 정보가 없습니다", "the document position is missing"));
  return source.cellPath?.length
    ? { section: source.section ?? 0, paragraph: source.paragraph, path: JSON.stringify(source.cellPath) }
    : { section: source.section ?? 0, paragraph: source.paragraph };
}

function rawTextOf(block: RedlineBlock) {
  return block.rawText ?? block.text;
}

function displayTextOf(block: RedlineBlock) {
  return block.text;
}

function sectionOf(block: RedlineBlock) {
  return block.nativeSource?.section ?? block.table?.section ?? 0;
}

interface Position {
  section: number;
  paragraph: number;
}

/** For every group, the paragraph position of the next surviving body block after it. */
function nextAfterPositions(groups: SequenceGroup[], after: RedlineBlock[]) {
  const positions: Array<Position | undefined> = groups.map(() => undefined);
  let next: Position | undefined;
  for (let index = groups.length - 1; index >= 0; index -= 1) {
    positions[index] = next;
    for (const blockIndex of groups[index].afterIndexes) {
      const block = after[blockIndex];
      const position = positionOf(block);
      if (position) next = position;
    }
  }
  return positions;
}

function positionOf(block: RedlineBlock): Position | undefined {
  const source = block.nativeSource;
  if (source && source.format === "hwp") return { section: source.section ?? 0, paragraph: source.paragraph };
  if (block.table) return { section: block.table.section, paragraph: block.table.paragraph };
  return undefined;
}

function diffOps(before: string, after: string): EditOp[] {
  const ops: EditOp[] = [];
  let offset = 0;
  for (const segment of diffText(before, after)) {
    if (segment.type === "equal") {
      offset += segment.text.length;
      continue;
    }
    if (segment.type === "added") {
      if (segment.text.length) ops.push({ type: "add", start: offset, end: offset + segment.text.length, text: segment.text });
      offset += segment.text.length;
      continue;
    }
    if (segment.text.length) ops.push({ type: "del", offset, text: segment.text });
  }
  return ops;
}

/** Maps one diff of the joined paragraph texts onto each surviving block's own offsets. */
function blockCharacterOps(beforeTexts: string[], afterTexts: string[]): EditOp[][] {
  const ops: EditOp[][] = afterTexts.map(() => []);
  const starts: number[] = [];
  let total = 0;
  for (let index = 0; index < afterTexts.length; index += 1) {
    starts.push(total);
    total += afterTexts[index].length;
    if (index < afterTexts.length - 1) total += 1;
  }
  const locate = (offset: number) => {
    let block = 0;
    for (let index = 0; index < afterTexts.length; index += 1) if (offset >= starts[index]) block = index;
    const local = offset - starts[block];
    if (local > afterTexts[block].length) return { block: Math.min(block + 1, afterTexts.length - 1), offset: 0 };
    return { block, offset: local };
  };
  let offset = 0;
  for (const segment of diffText(beforeTexts.join("\n"), afterTexts.join("\n"))) {
    if (segment.type === "equal") {
      offset += segment.text.length;
      continue;
    }
    if (segment.type === "added") {
      const end = offset + segment.text.length;
      afterTexts.forEach((text, index) => {
        const start = Math.max(offset, starts[index]) - starts[index];
        const stop = Math.min(end, starts[index] + text.length) - starts[index];
        if (stop > start) ops[index].push({ type: "add", start, end: stop, text: text.slice(start, stop) });
      });
      offset = end;
      continue;
    }
    const text = segment.text.replace(/\n/g, " ");
    if (!text.length) continue;
    const position = locate(offset);
    ops[position.block].push({ type: "del", offset: position.offset, text });
  }
  return ops;
}

function applyCharacterEdits(doc: HwpDocument, target: EditTarget, afterText: string, ops: EditOp[], L: (ko: string, en: string) => string) {
  // Back to front: an inserted character shifts later offsets of the same paragraph.
  for (let index = ops.length - 1; index >= 0; index -= 1) {
    const op = ops[index];
    if (op.type === "add") {
      if (op.end <= op.start) continue;
      if (op.start < 0 || op.end > afterText.length) throw new RedlineError(L("문단 위치가 비교 결과와 맞지 않습니다", "a paragraph offset does not match the comparison"));
      assertRangeText(doc, target, op.start, op.text, L);
      applyCharacterFormat(doc, target, op.start, op.end, ADD_FORMAT, L);
      assertAppliedFont(doc, target, op.start, L);
      continue;
    }
    if (op.offset < 0 || op.offset > afterText.length) throw new RedlineError(L("문단 위치가 비교 결과와 맞지 않습니다", "a paragraph offset does not match the comparison"));
    insertText(doc, target, op.offset, op.text, L);
    assertRangeText(doc, target, op.offset, op.text, L);
    applyCharacterFormat(doc, target, op.offset, op.offset + op.text.length, DEL_FORMAT, L);
    assertAppliedFont(doc, target, op.offset, L);
  }
}

/** The comparison offsets are rhwp's own, so the range must hold exactly the compared text before
 * it is painted; a mismatch stops the redline instead of marking the wrong characters. */
function assertRangeText(doc: HwpDocument, target: EditTarget, offset: number, text: string, L: (ko: string, en: string) => string) {
  const actual = target.path
    ? doc.getTextInCellByPath(target.section, target.paragraph, target.path, offset, text.length)
    : doc.getTextRange(target.section, target.paragraph, offset, text.length);
  if (actual !== text) {
    throw new RedlineError(L("문단 위치가 비교 결과와 맞지 않습니다", "a paragraph offset does not match the comparison"));
  }
}

function insertText(doc: HwpDocument, target: EditTarget, offset: number, text: string, L: (ko: string, en: string) => string) {
  okay(target.path
    ? doc.insertTextInCellByPath(target.section, target.paragraph, target.path, offset, text)
    : doc.insertText(target.section, target.paragraph, offset, text), L);
}

function applyCharacterFormat(doc: HwpDocument, target: EditTarget, start: number, end: number, props: string, L: (ko: string, en: string) => string) {
  if (end <= start) return;
  okay(target.path
    ? doc.applyCharFormatInCellByPath(target.section, target.paragraph, target.path, start, end, props)
    : doc.applyCharFormat(target.section, target.paragraph, start, end, props), L);
}

function assertAppliedFont(doc: HwpDocument, target: EditTarget, offset: number, L: (ko: string, en: string) => string) {
  const props = parseJson<{ fontSize?: number }>(target.path
    ? doc.getCellCharPropertiesAtByPath(target.section, target.paragraph, target.path, offset)
    : doc.getCharPropertiesAt(target.section, target.paragraph, offset), "applied character properties");
  if (!(typeof props.fontSize === "number" && props.fontSize > 0)) {
    throw new RedlineError(L("적용한 글자의 크기를 확인하지 못했습니다", "the applied character size could not be verified"));
  }
}

function okay(response: string, L: (ko: string, en: string) => string) {
  let parsed: { ok?: boolean; message?: string };
  try {
    parsed = JSON.parse(response) as { ok?: boolean; message?: string };
  } catch {
    throw new RedlineError(L("rhwp 응답을 해석하지 못했습니다", "an rhwp response could not be read"));
  }
  if (parsed && parsed.ok === false) {
    throw new RedlineError(L("rhwp가 편집을 거절했습니다", "rhwp rejected an edit"));
  }
}

function parseJson<T>(value: string, label: string): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    throw new RedlineError(`${label} 응답을 해석하지 못했습니다`);
  }
}
