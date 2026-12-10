import { sniffDocumentFormat } from "../document-compare/documentFormat";
import { documentCapabilities, documentProvenance } from "../document-compare/documentCapabilities";
/// <reference lib="webworker" />

import initRhwp, { HwpDocument } from "@rhwp/core";
import rhwpWasmUrl from "@rhwp/core/rhwp_bg.wasm?url";

import type { WordTableCell, WordTableCellBox, WordTableLayout, WordTableLayoutCell } from "../excel-merger/types";
import {
  compareDocumentModels,
  type ComparisonBlock,
  type ComparisonModel,
  type ComparisonRecord,
  type ComparisonTable,
} from "../document-compare/documentComparison";
import type { HwpCompareOptions, HwpWorkerPairResult } from "./hwpWorkerClient";
import { buildHwpRedline } from "./hwpRedline";
import { isOutOfMemory, outOfMemoryMessage } from "../document-compare/memoryFailure";
import { screenResult } from "../document-compare/screenResult";

interface PairPayload {
  beforeName: string;
  afterName: string;
  beforeBuffer: ArrayBuffer;
  afterBuffer: ArrayBuffer;
  beforePassword?: string;
  afterPassword?: string;
}

interface HwpParagraph extends ComparisonRecord {}

interface HwpTable extends ComparisonTable {
  section: number;
  paragraph: number;
  control: number;
  cellPath?: CellPathStep[];
  location: string;
  grid: WordTableCell[][];
  /** The rhwp table path, used by the redline pass's `*ByPath` cell APIs. */
  path: TablePathStep[];
  /** Real (addressable) cells keyed by grid position; merged-away positions are absent. */
  cellsByPos: Record<string, { cellIdx: number; row: number; col: number; rawParagraphs: string[] }>;
}

/** One step of the rhwp cell path. Table-addressing steps carry only `controlIndex`; cell steps add the cell and paragraph. */
interface TablePathStep {
  controlIndex: number;
  cellIndex?: number;
  cellParaIndex?: number;
}

interface CellPathStep {
  controlIndex: number;
  cellIndex: number;
  cellParaIndex: number;
}

interface TableCellBox {
  cellIdx: number;
  row: number;
  col: number;
  rowSpan?: number;
  colSpan?: number;
}

type TableStory = "body" | "header" | "footer";

interface TableAncestor {
  kind: "table" | "textbox" | "caption";
  tableNumber?: number;
  row?: number;
  col?: number;
}

interface TableReadTarget {
  story: TableStory;
  section: number;
  parentPara: number;
  path: TablePathStep[];
  cellPath?: CellPathStep[];
  cells: TableCellBox[];
  tableNumber: number;
  ancestors: TableAncestor[];
}

/** One step of the rhwp container walk (`getControlCodes`), which also names the
 * container kind (`area`) that the step addresses. */
interface ControlPathStep {
  controlIndex: number;
  cellIndex?: number;
  cellParaIndex?: number;
  area?: string;
  applyTo?: number;
}

interface ControlWalkEntry {
  kind: string;
  section: number;
  para: number;
  path: ControlPathStep[];
  control?: number;
}

/** A table found by `readTables`, addressed the same way the container walk
 * addresses it (section, body paragraph, path). */
interface TableIndexEntry {
  number: number;
  story: TableStory;
  section: number;
  cells: TableCellBox[];
  table: HwpTable;
}

interface ContainerNumbering {
  textBox: Map<string, number>;
  figureCaption: Map<string, number>;
}

interface HwpBlock extends ComparisonBlock {
  table?: HwpTable;
}

interface HwpModel extends ComparisonModel {
  blocks: HwpBlock[];
  headerFooter: HwpParagraph[];
  notes: HwpParagraph[];
}

const worker = self as unknown as DedicatedWorkerGlobalScope;
let initialization: Promise<unknown> | undefined;
let currentLanguage: "ko" | "en" = "ko";
const L = (ko: string, english: string) => currentLanguage === "en" ? english : ko;

worker.onmessage = async (event: MessageEvent<{ pairs: PairPayload[]; options: HwpCompareOptions; language?: "ko" | "en" }>) => {
  try {
    currentLanguage = event.data.language === "en" ? "en" : "ko";
    await ensureRhwp();
    const { pairs, options } = event.data;
    const results: HwpWorkerPairResult[] = [];
    for (let index = 0; index < pairs.length; index += 1) {
      const pair = pairs[index];
      const start = (index / Math.max(1, pairs.length)) * 100;
      const size = 100 / Math.max(1, pairs.length);
      progress(start + size * 0.05, L(`[${index + 1}/${pairs.length}] ${pair.beforeName} 문서 구조를 읽는 중…`, `[${index + 1}/${pairs.length}] Reading the structure of ${pair.beforeName}…`));
      const before = parseDocument(pair.beforeName, pair.beforeBuffer, pair.beforePassword, options);
      progress(start + size * 0.38, L(`[${index + 1}/${pairs.length}] ${pair.afterName} 문서 구조를 읽는 중…`, `[${index + 1}/${pairs.length}] Reading the structure of ${pair.afterName}…`));
      const after = parseDocument(pair.afterName, pair.afterBuffer, pair.afterPassword, options);
      progress(start + size * 0.72, L(`[${index + 1}/${pairs.length}] 문단과 표의 대응 관계를 분석하는 중…`, `[${index + 1}/${pairs.length}] Matching paragraphs and tables…`));
      try {
        const beforeFormat = sniffDocumentFormat(pair.beforeBuffer) === "hwpx" ? "hwpx" : "hwp";
        const afterFormat = sniffDocumentFormat(pair.afterBuffer) === "hwpx" ? "hwpx" : "hwp";
        before.capabilities = documentCapabilities(beforeFormat,before); after.capabilities = documentCapabilities(afterFormat,after);
        before.provenance = await documentProvenance(pair.beforeBuffer,pair.beforeBuffer);
        after.provenance = await documentProvenance(pair.afterBuffer,pair.afterBuffer);
        const comparison = compareDocumentModels(pair.beforeName, pair.afterName, before, after, options, currentLanguage);
        // Only the page's part of the manifest is kept: the redline document is painted on a copy
        // of the revised file, not generated from the manifest.
        const entry: HwpWorkerPairResult = { result: screenResult(comparison) };
        if (options.trackedDocument) {
          const redline = buildHwpRedline({
            beforeName: pair.beforeName,
            afterName: pair.afterName,
            before,
            after,
            comparison,
            formatting: options.formatting,
            tables: options.tables,
            afterBuffer: pair.afterBuffer,
            afterPassword: pair.afterPassword,
            afterFormat,
            language: currentLanguage,
          });
          if (redline.trackedBuffer) {
            entry.trackedBuffer = redline.trackedBuffer;
            entry.trackedFormat = redline.trackedFormat;
          }
          if (redline.warning) entry.result.warnings.push(redline.warning);
        }
        results.push(entry);
      } catch (error) {
        throw asStageError("compare", undefined, error);
      }
      progress(start + size, L(`[${index + 1}/${pairs.length}] HWP 비교 완료`, `[${index + 1}/${pairs.length}] HWP comparison complete`));
      await yieldToWorker();
    }
    worker.postMessage({ type: "result", result: results });
  } catch (error) {
    const failure = asStageError("compare", undefined, error);
    logStageError(failure);
    worker.postMessage({ type: "error", error: { message: userMessage(failure), stage: failure.stage } });
  }
};

function ensureRhwp() {
  if (!initialization) {
    const scope = globalThis as typeof globalThis & { measureTextWidth?: (font: string, text: string) => number };
    scope.measureTextWidth = (font, text) => {
      if (typeof OffscreenCanvas === "undefined") return String(text).length * 7;
      const canvas = new OffscreenCanvas(1, 1);
      const context = canvas.getContext("2d");
      if (!context) return String(text).length * 7;
      context.font = font || "10pt sans-serif";
      return context.measureText(String(text)).width;
    };
    initialization = initRhwp({ module_or_path: rhwpWasmUrl });
  }
  return initialization;
}

function parseDocument(name: string, buffer: ArrayBuffer, password: string | undefined, options: HwpCompareOptions): HwpModel {
  let document: HwpDocument;
  try {
    const bytes = new Uint8Array(buffer);
    document = password ? HwpDocument.openWithPassword(bytes, password) : new HwpDocument(bytes);
  } catch (error) {
    throw new CompareStageError("open", name, error);
  }
  try {
    const outlineLabels = readOutlineLabels(document);
    const walk = readContainerWalk(document);
    const walkTableStories = new Map<string, TableStory>();
    for (const entry of walk) {
      if (entry.kind !== "표") continue;
      const key = tableIndexKey(entry.section, entry.para, entry.path, entry.control);
      if (key) walkTableStories.set(key, storyOfPath(entry.path));
    }
    const numbering = buildWalkNumbering(walk, walkTableStories);
    const tableRead = readTables(document, walk, options);
    const tables = options.tables ? tableRead.body : [];

    const blocks: HwpBlock[] = [];
    const headerFooter: HwpParagraph[] = options.metadata
      ? [...readHeaderFooterWalk(document, walk, options, numbering, tableRead, walkTableStories), ...tableRead.headerFooter.map((table) => ({ text: flattenTable(table), format: "", location: table.location }))]
      : [];
    const notes: HwpParagraph[] = [];
    const emittedTables = new Set<string>();
    const seenNotes = new Set<string>();
    const unreadable = new Set<string>(tableRead.unreadable);
    const warningsLater: string[] = [];
    const basePageWarning = L("바탕쪽 글은 비교하지 않습니다.", "Text on the base page is not compared.");
    const hiddenWarning = L("숨은 설명 글은 비교하지 않습니다.", "Hidden explanation text is not compared.");

    for (const entry of walk) {
      if (entry.kind === "바탕쪽") {
        if (!warningsLater.includes(basePageWarning)) warningsLater.push(basePageWarning);
        continue;
      }
      if (entry.kind === "숨은 설명") {
        if (!warningsLater.includes(hiddenWarning)) warningsLater.push(hiddenWarning);
        continue;
      }
      if (entry.kind !== "문단 시작") continue;
      const path = entry.path;
      const last = path[path.length - 1];
      if (!last) {
        // Body paragraph: unchanged reading and location.
        const key = `${entry.section}:${entry.para}`;
        const rawText = document.getTextRange(entry.section, entry.para, 0, document.getParagraphLength(entry.section, entry.para));
        const text = cleanText(rawText);
        const outline = outlineLabels.get(key);
        const displayText = [outline, text].filter(Boolean).join(" ");
        if (displayText) {
          const pageNumber = bodyPageNumber(document, entry.section, entry.para);
          blocks.push({
            type: "paragraph",
            nativeSource: {format:"hwp",story:"body",section:entry.section,paragraph:entry.para},
            text: displayText,
            rawText,
            format: options.formatting ? bodyFormat(document, entry.section, entry.para, text.length) : "",
            location: L(`제${entry.section + 1}구역 ${entry.para + 1}문단`, `Section ${entry.section + 1}, paragraph ${entry.para + 1}`),
            ...(pageNumber !== undefined ? { pageNumber } : {}),
          });
        }
        continue;
      }
      if (!includedByOptions(path, options)) continue;
      const story = storyOfPath(path);
      const buriedNote = path.slice(0, -1).find((step) => step.area === "footnote" || step.area === "endnote");
      if (buriedNote) {
        unreadable.add(unreadableLabel(document, entry, path));
        continue;
      }
      if (last.area === "cell") {
        if (story !== "body") continue; // header/footer table text is compared with the header/footer table record
        const key = tableIndexKey(entry.section, entry.para, path.slice(0, -1), last.controlIndex);
        const found = key ? tableRead.index.get(key) : undefined;
        if (!key || !found) throw new StructureReadError(L("걷기에서 찾은 표를 표 목록에서 찾지 못했습니다.", "A table found by the container walk is missing from the table list."));
        if (!emittedTables.has(key)) {
          emittedTables.add(key);
          blocks.push({
            type: "table",
            nativeSource: {format:"hwp",story:"body",section:found.table.section,paragraph:found.table.paragraph,control:found.table.control,...(found.table.cellPath ? {cellPath: found.table.cellPath} : {})},
            text: flattenTable(found.table),
            format: "",
            location: found.table.location,
            table: found.table,
          });
        }
        continue;
      }
      if (last.area === "header" || last.area === "footer") continue; // readHeaderFooterWalk owns the story text
      if (last.area === "footnote" || last.area === "endnote") {
        const group = noteGroupKey(entry, path);
        if (seenNotes.has(group)) continue;
        seenNotes.add(group);
        const note = readNote(document, entry, options, numbering, tableRead, walkTableStories);
        if (note.text) notes.push(note);
        continue;
      }
      if (last.area === "textBox" || last.area === "caption") {
        if (last.area === "caption" && path.length >= 2 && last.cellIndex === 65534 && !isTableCaption(entry.section, entry.para, path, walkTableStories)) {
          unreadable.add(containerParagraphLabel(entry.section, entry.para, path, path.length - 1, story, numbering, tableRead, walkTableStories));
          continue;
        }
        const read = readContainerParagraph(document, entry, options);
        if (!read.text) continue;
        const location = containerParagraphLabel(entry.section, entry.para, path, path.length - 1, story, numbering, tableRead, walkTableStories);
        if (story === "body") {
          blocks.push({
            type: "paragraph",
            nativeSource: {format:"hwp",story:"body",section:entry.section,paragraph:entry.para,cellPath: addressablePath(path)},
            text: read.text,
            rawText: read.rawText,
            format: read.format,
            location,
          });
        } else {
          headerFooter.push({ text: read.text, format: read.format, location });
        }
        continue;
      }
      // Any paragraph whose container kind this reader does not know would be
      // dropped silently, so fail loudly instead.
      throw new StructureReadError(L(
        `알 수 없는 컨테이너 문단(area=${last.area ?? "?"})을 만났습니다.`,
        `Unknown container paragraph (area=${last.area ?? "?"}) was encountered.`,
      ));
    }

    const warnings: string[] = [
      L("그리기 개체와 일부 고급 구조는 원문 위치를 모두 추적하지 못하며, 긴 문단의 서식은 표본 위치를 비교합니다.", "Drawing objects and some advanced structures lack complete source mapping; formatting in long paragraphs is sampled."),
      L("HWP/HWPX 의 검토 메모와 변경 추적 기록은 비교하지 않습니다. 해당 기록이 있는 문서는 변경 내용을 모두 적용한 사본으로 비교해 주세요.", "Review comments and tracked changes in HWP/HWPX files are not compared. For files with these records, compare copies with the changes accepted."),
    ];
    warnings.push(...warningsLater);
    const mergedTables = [...tables, ...(options.metadata ? tableRead.headerFooter : [])];
    if (mergedTables.some((table) => table.grid.some((row) => row.some((cell) => /병합|merged/i.test(cell.location))))) {
      warnings.push(L("병합 셀은 시작 셀의 내용으로 비교하며 병합 범위 자체의 세부 차이는 단순화될 수 있습니다.", "Merged cells are compared by their leading cell; detailed differences in the merged range may be simplified."));
    }
    if (unreadable.size) {
      const list = [...unreadable].join(", ");
      warnings.push(L(
        `다음 위치의 글은 문서 형식상 읽을 주소가 없어 비교하지 않았습니다: ${list}`,
        `Text at the following locations has no readable address in this document format and was not compared: ${list}`,
      ));
    }
    return { blocks, headerFooter, notes, warnings };
  } catch (error) {
    throw asStageError("structure", name, error);
  } finally {
    document.free();
  }
}

function readOutlineLabels(document: HwpDocument) {
  const labels = new Map<string, string>();
  const parsed = safeJson<{ outline?: Array<{ section?: number; paragraph?: number; number?: string }> }>(document.getOutlineNavigation(), {});
  for (const item of parsed.outline ?? []) {
    if (item.section === undefined || item.paragraph === undefined || !item.number) continue;
    labels.set(`${item.section}:${item.paragraph}`, cleanText(item.number));
  }
  return labels;
}

function readTables(document: HwpDocument, walk: ControlWalkEntry[], options: HwpCompareOptions) {
  const body: HwpTable[] = [];
  const headerFooter: HwpTable[] = [];
  const index = new Map<string, TableIndexEntry>();
  const unreadable: string[] = [];
  const counters: Record<TableStory, number> = { body: 0, header: 0, footer: 0 };
  const tableEntries = walk.filter((entry) => entry.kind === "표");
  const tableKeys = new Set<string>();
  for (const entry of tableEntries) {
    const key = tableIndexKey(entry.section, entry.para, entry.path, entry.control);
    if (key) tableKeys.add(key);
  }
  for (const entry of tableEntries) {
    const story = storyOfPath(entry.path);
    if (story === "body" ? !options.tables : !options.metadata) continue;
    if (!includedByOptions(entry.path, options)) continue;
    if (isUnreadableTablePath(entry, entry.path, tableKeys)) {
      unreadable.push(unreadableTableLabel(document, entry));
      continue;
    }
    const key = tableIndexKey(entry.section, entry.para, entry.path, entry.control);
    if (!key || entry.control === undefined) throw new StructureReadError(L("걷기에서 표 주소를 읽지 못했습니다.", "A table address could not be read from the container walk."));
    if (index.has(key)) continue;
    counters[story] += 1;
    const tableNumber = counters[story];
    const path: TablePathStep[] = [...entry.path.map((step) => stepWithDefinedAddress(step)), { controlIndex: entry.control }];
    const { cells } = readTableCells(document, entry.section, entry.para, path);
    const storyStep = entry.path.findIndex((step) => step.area === "header" || step.area === "footer");
    const containerSteps = storyStep >= 0 ? entry.path.slice(storyStep + 1) : entry.path;
    const cellPath = containerSteps.length ? containerSteps.map((step) => addressableStep(step)) : undefined;
    const ancestors = collectTableAncestors(entry, index);
    const table = readTable(document, {
      story,
      section: entry.section,
      parentPara: entry.para,
      path,
      ...(cellPath ? { cellPath } : {}),
      cells,
      tableNumber,
      ancestors,
    }, story === "body" ? body.length : headerFooter.length);
    index.set(key, { number: tableNumber, story, section: entry.section, cells, table });
    if (story === "body") body.push(table);
    else headerFooter.push(table);
  }
  return { body, headerFooter, index, unreadable };
}

/** Reads the model cells of one table: `cellCount` cells, each addressed by the
 * path API so a table that spans pages keeps the model cell numbers (the page
 * bbox list restarts its `cellIdx` on every page fragment). */
function readTableCells(document: HwpDocument, section: number, para: number, path: TablePathStep[]) {
  const dimensions = parseJson<{ rowCount?: number; colCount?: number; cellCount?: number }>(
    document.getTableDimensionsByPath(section, para, JSON.stringify(path)),
    "table dimensions",
  );
  if (!Number.isFinite(dimensions.cellCount)) throw new StructureReadError(L("표의 칸 수를 읽지 못했습니다.", "The table cell count could not be read."));
  const cells: TableCellBox[] = [];
  for (let cellIdx = 0; cellIdx < dimensions.cellCount!; cellIdx += 1) {
    const cellPath = [...path.slice(0, -1), { ...path[path.length - 1], cellIndex: cellIdx, cellParaIndex: 0 }];
    const info = parseJson<{ row?: number; col?: number; rowSpan?: number; colSpan?: number }>(
      document.getCellInfoByPath(section, para, JSON.stringify(cellPath)),
      "cell info",
    );
    if (!Number.isFinite(info.row) || !Number.isFinite(info.col)) throw new StructureReadError(L("표 칸의 행·열을 읽지 못했습니다.", "A table cell row and column could not be read."));
    cells.push({ cellIdx, row: info.row!, col: info.col!, rowSpan: info.rowSpan, colSpan: info.colSpan });
  }
  return { cells, rowCount: dimensions.rowCount, colCount: dimensions.colCount };
}

/** Container steps of a table path, outer→inner. A step whose prefix addresses
 * a table is a table cell; other steps are text boxes or captions. */
function collectTableAncestors(entry: ControlWalkEntry, index: Map<string, TableIndexEntry>): TableAncestor[] {
  const ancestors: TableAncestor[] = [];
  entry.path.forEach((step, stepIndex) => {
    if (step.area === "header" || step.area === "footer") return;
    if (step.area === "textBox") {
      ancestors.push({ kind: "textbox" });
      return;
    }
    if (step.area === "caption") {
      ancestors.push({ kind: "caption" });
      return;
    }
    if (step.area !== "cell") {
      throw new StructureReadError(L(`표 경로에 알 수 없는 컨테이너(area=${step.area ?? "?"})가 있습니다.`, `A table path has an unknown container (area=${step.area ?? "?"}).`));
    }
    const key = tableIndexKey(entry.section, entry.para, entry.path.slice(0, stepIndex), step.controlIndex);
    const parent = key ? index.get(key) : undefined;
    if (!parent) throw new StructureReadError(L("칸이 든 바깥 표를 찾지 못했습니다.", "The outer table that owns a cell could not be found."));
    const cell = parent.cells.find((item) => item.cellIdx === step.cellIndex);
    if (!cell) throw new StructureReadError(L("칸 안 표가 든 바깥 표 칸을 찾지 못했습니다.", "The outer table cell that holds a nested table could not be found."));
    ancestors.push({ kind: "table", tableNumber: parent.number, row: cell.row, col: cell.col });
  });
  return ancestors;
}

/** A table below a footnote/endnote step, or below a shape caption, has no
 * public path address; it is skipped with a visible warning instead of reading
 * some other table. */
function isUnreadableTablePath(entry: ControlWalkEntry, path: ControlPathStep[], tableKeys: Set<string>) {
  if (path.some((step) => step.area === "footnote" || step.area === "endnote")) return true;
  return path.some((step, index) => {
    if (step.area !== "caption" || step.cellIndex !== 65534) return false;
    const owner = tableIndexKey(entry.section, entry.para, path.slice(0, index), step.controlIndex);
    return !owner || !tableKeys.has(owner);
  });
}

function unreadableTableLabel(document: HwpDocument, entry: ControlWalkEntry) {
  const noteIndex = entry.path.findIndex((step) => step.area === "footnote" || step.area === "endnote");
  if (noteIndex >= 0) {
    const noteStep = entry.path[noteIndex];
    const prefix = entry.path.slice(0, noteIndex);
    const response = prefix.length
      ? document.getFootnoteInfoByPath(entry.section, entry.para, JSON.stringify(addressablePath(prefix)), noteStep.controlIndex)
      : document.getFootnoteInfo(entry.section, entry.para, noteStep.controlIndex);
    const info = parseRhwpNoteInfo(response);
    const number = info.ok && info.number !== undefined ? ` ${info.number}` : "";
    const kind = noteStep.area === "footnote" ? L("각주", "Footnote") : L("미주", "Endnote");
    const inner = entry.path.slice(noteIndex + 1).map((step) => tablePathStepName(step));
    const chain = inner.length ? ` ${L("안", "inside")} ${inner.join(L(" 안 ", " › "))}` : "";
    return L(`${kind}${number}${chain} ${L("안 표", "table")}`, `${kind}${number}${chain} table`);
  }
  const names = entry.path.map((step) => tablePathStepName(step));
  return names.length ? L(`${names.join(" 안 ")} 안 표`, `table inside ${names.join(" › ")}`) : L("표", "table");
}

function tablePathStepName(step: ControlPathStep) {
  if (step.area === "cell") return L("표 칸", "table cell");
  if (step.area === "textBox") return L("글상자", "text box");
  if (step.area === "caption") return L("캡션", "caption");
  if (step.area === "header") return L("머리말", "header");
  if (step.area === "footer") return L("꼬리말", "footer");
  return step.area ?? L("컨테이너", "container");
}

function addressableStep(step: ControlPathStep): CellPathStep {
  if (![step.controlIndex, step.cellIndex, step.cellParaIndex].every((value) => typeof value === "number" && Number.isFinite(value))) {
    throw new StructureReadError(L("문서 구조 걷기의 컨테이너 주소를 읽지 못했습니다.", "A container address from the document walk could not be read."));
  }
  return { controlIndex: step.controlIndex, cellIndex: step.cellIndex!, cellParaIndex: step.cellParaIndex! };
}
function readTable(document: HwpDocument, target: TableReadTarget, index: number): HwpTable {
  const { story, section, parentPara, path, cellPath, ancestors, tableNumber } = target;
  const pathJson = JSON.stringify(path);
  const dimensions = parseJson<{ rowCount?: number; colCount?: number }>(document.getTableDimensionsByPath(section, parentPara, pathJson), "table dimensions");
  const rowCount = Math.max(1, dimensions.rowCount ?? 1);
  const colCount = Math.max(1, dimensions.colCount ?? 1);
  const baseLocation = tableBaseLocation(story, section, tableNumber);
  const grid: WordTableCell[][] = Array.from({ length: rowCount }, (_, row) => Array.from({ length: colCount }, (_, col) => emptyCell(L(`${baseLocation} ${row + 1}행 ${col + 1}열`, `${baseLocation}, row ${row + 1}, column ${col + 1}`))));
  const cellParagraphPath = (cellIndex: number, cellParagraph: number) => JSON.stringify([
    ...path.slice(0, -1),
    { ...path[path.length - 1], cellIndex, cellParaIndex: cellParagraph },
  ]);
  // The redline pass edits cells by grid position and measures against the raw (uncleaned) cell
  // paragraphs, whose UTF-16 offsets are the ones rhwp's insert/format APIs address.
  const cellsByPos: HwpTable["cellsByPos"] = {};
  const cellProperties = new Map<number, CellProperties>();

  for (const cell of target.cells) {
    const paragraphs: string[] = [];
    const rawParagraphs: string[] = [];
    const formats: unknown[] = [];
    const paragraphCount = document.getCellParagraphCountByPath(section, parentPara, cellParagraphPath(cell.cellIdx, 0));
    for (let cellParagraph = 0; cellParagraph < paragraphCount; cellParagraph += 1) {
      const paragraphPath = cellParagraphPath(cell.cellIdx, cellParagraph);
      const length = document.getCellParagraphLengthByPath(section, parentPara, paragraphPath);
      const raw = document.getTextInCellByPath(section, parentPara, paragraphPath, 0, length);
      rawParagraphs.push(raw);
      paragraphs.push(cleanText(raw));
      try { formats.push(safeJson(document.getCellParaPropertiesAtByPath(section, parentPara, paragraphPath), {})); } catch { /* 지원되지 않는 셀 서식은 건너뜁니다. */ }
      if (length > 0) {
        try { formats.push(safeJson(document.getCellCharPropertiesAtByPath(section, parentPara, paragraphPath, 0), {})); } catch { /* 동일 */ }
      }
    }
    let properties: CellProperties = {};
    try {
      properties = safeJson<CellProperties>(document.getCellPropertiesByPath(section, parentPara, cellParagraphPath(cell.cellIdx, 0), cell.cellIdx), {});
      formats.push(properties);
    } catch { /* 동일 */ }
    cellProperties.set(cell.cellIdx, properties);
    const merged = (cell.rowSpan ?? 1) > 1 || (cell.colSpan ?? 1) > 1;
    const location = L(`${baseLocation} ${cell.row + 1}행 ${cell.col + 1}열${merged ? " (병합 셀)" : ""}`, `${baseLocation}, row ${cell.row + 1}, column ${cell.col + 1}${merged ? " (merged cell)" : ""}`);
    if (!grid[cell.row]?.[cell.col]) continue;
    grid[cell.row][cell.col] = {
      text: paragraphs.filter(Boolean).join("\n"),
      format: stableStringify(formats),
      location,
      segments: [],
      comments: [],
    };
    cellsByPos[`${cell.row}:${cell.col}`] = { cellIdx: cell.cellIdx, row: cell.row, col: cell.col, rawParagraphs };
  }
  return {
    section,
    paragraph: parentPara,
    control: path[path.length - 1].controlIndex,
    ...(cellPath ? { cellPath } : {}),
    sourceIndex: index,
    location: tableLocation(story, section, tableNumber, ancestors),
    grid,
    path,
    cellsByPos,
    layout: buildTableLayout(document, story, section, parentPara, pathJson, target.cells, cellProperties, rowCount, colCount),
  };
}

interface CellProperties {
  width?: number;
  height?: number;
  isHeader?: boolean;
  fillType?: string;
  fillColor?: string;
}

interface CellBbox {
  cellIdx?: number;
  row?: number;
  col?: number;
  pageIndex?: number;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

/** The table's original layout: column widths, row heights, header rows, master cell
 * spans/fills and page-space boxes. A caller that cannot read a fact leaves it out
 * rather than inventing one; a table whose widths cannot be solved reports unit
 * "none" so consumers never treat placeholder 1s as real widths. */
function buildTableLayout(
  document: HwpDocument,
  story: TableStory,
  section: number,
  parentPara: number,
  pathJson: string,
  cells: TableCellBox[],
  properties: Map<number, CellProperties>,
  rowCount: number,
  colCount: number,
): WordTableLayout {
  // rhwp's path-based layout API only resolves body controls; header/footer tables
  // are flattened to headerFooter text and are never rendered as WordTableComparison,
  // so their path lookup throws. For those stories keep the layout facts empty instead
  // of swallowing errors on the body path.
  const tableProperties = story === "body"
    ? safeJson<{ repeatHeader?: boolean }>(document.getTablePropertiesByPath(section, parentPara, pathJson), {})
    : {};
  const bboxes = story === "body"
    ? safeJson<CellBbox[]>(document.getTableCellBboxesByPath(section, parentPara, pathJson), [])
    : [];

  const cellsByRow = new Map<number, TableCellBox[]>();
  for (const cell of cells) {
    const row = cellsByRow.get(cell.row);
    if (row) row.push(cell);
    else cellsByRow.set(cell.row, [cell]);
  }
  let headerByConsecutive = 0;
  for (let row = 0; row < rowCount; row += 1) {
    const masters = cellsByRow.get(row);
    if (!masters || !masters.every((cell) => properties.get(cell.cellIdx)?.isHeader === true)) break;
    headerByConsecutive += 1;
  }
  const headerByRepeat = tableProperties.repeatHeader === true
    ? Math.min(rowCount, Math.max(1, ...(cellsByRow.get(0) ?? []).map((cell) => cell.rowSpan ?? 1)))
    : 0;
  const headerRows = Math.max(headerByRepeat, headerByConsecutive);

  const byCellIndex = new Map(cells.map((cell) => [cell.cellIdx, cell]));
  const byRowCol = new Map(cells.map((cell) => [`${cell.row}:${cell.col}`, cell]));
  const boxes: WordTableCellBox[] = [];
  for (const bbox of bboxes) {
    // The bbox list restarts `cellIdx` on every page fragment, so an index match is
    // only valid when its row/col agree; otherwise the fragment's row/col is the address.
    const indexed = bbox.cellIdx !== undefined ? byCellIndex.get(bbox.cellIdx) : undefined;
    const master = indexed && indexed.row === bbox.row && indexed.col === bbox.col
      ? indexed
      : bbox.row !== undefined && bbox.col !== undefined ? byRowCol.get(`${bbox.row}:${bbox.col}`) : undefined;
    if (!master) continue;
    if (![bbox.pageIndex, bbox.x, bbox.y, bbox.w, bbox.h].every((value) => typeof value === "number" && Number.isFinite(value))) continue;
    boxes.push({ row: master.row, col: master.col, page: bbox.pageIndex!, x: bbox.x!, y: bbox.y!, w: bbox.w!, h: bbox.h! });
  }

  const rowHeights: number[] = Array.from({ length: rowCount }, () => 0);
  for (const box of boxes) {
    if (box.row < 0 || box.row >= rowCount) continue;
    if ((byRowCol.get(`${box.row}:${box.col}`)?.rowSpan ?? 1) !== 1) continue;
    if (box.h > rowHeights[box.row]) rowHeights[box.row] = box.h;
  }
  const fallbackHeights: number[] = Array.from({ length: rowCount }, () => 0);
  for (const cell of cells) {
    if (cell.row < 0 || cell.row >= rowCount || (cell.rowSpan ?? 1) !== 1) continue;
    const unitHeight = properties.get(cell.cellIdx)?.height;
    if (typeof unitHeight === "number" && Number.isFinite(unitHeight) && unitHeight > 0) {
      fallbackHeights[cell.row] = Math.max(fallbackHeights[cell.row], Math.round(unitHeight * (96 / 7200) * 10) / 10);
    }
  }
  for (let row = 0; row < rowCount; row += 1) {
    if (rowHeights[row] === 0) rowHeights[row] = fallbackHeights[row];
  }

  const measured = cells.flatMap((cell) => {
    const width = properties.get(cell.cellIdx)?.width;
    return typeof width === "number" && Number.isFinite(width) && width > 0 ? [{ col: cell.col, colSpan: cell.colSpan ?? 1, width }] : [];
  });
  const solved = solveColumnWidths(measured, colCount);
  const widthKnown = solved !== undefined && solved.every((width) => Number.isFinite(width) && width > 0);
  const layoutCells: WordTableLayoutCell[] = cells
    .map((cell) => {
      const facts = properties.get(cell.cellIdx);
      const fill = normalizeFill(facts);
      const header = facts?.isHeader === true || cell.row < headerRows;
      return {
        row: cell.row,
        col: cell.col,
        rowSpan: cell.rowSpan ?? 1,
        colSpan: cell.colSpan ?? 1,
        ...(fill ? { fill } : {}),
        ...(header ? { header: true } : {}),
      };
    })
    .sort((left, right) => left.row - right.row || left.col - right.col);

  return {
    unit: widthKnown ? "hwpunit" : "none",
    colWidths: widthKnown ? solved! : Array.from({ length: colCount }, () => 1),
    ...(rowHeights.some((height) => height > 0) ? { rowHeightsPx: rowHeights } : {}),
    headerRows,
    cells: layoutCells,
    ...(boxes.length ? { boxes } : {}),
  };
}

function normalizeFill(properties: CellProperties | undefined) {
  if (!properties || properties.fillType === undefined || properties.fillType === "none") return undefined;
  const color = properties.fillColor;
  return typeof color === "string" && /^#[0-9a-fA-F]{6}$/.test(color) ? color.toUpperCase() : undefined;
}

/** Solve the boundary array of the table grid from cells whose width is known.
 * Every cell fixes one boundary from the other; gaps between known boundaries are
 * interpolated evenly and a trailing gap is filled with the mean known column width. */
function solveColumnWidths(cells: Array<{ col: number; colSpan: number; width: number }>, colCount: number) {
  if (colCount <= 0) return undefined;
  const boundaries: Array<number | null> = Array.from({ length: colCount + 1 }, () => null);
  boundaries[0] = 0;
  let changed = true;
  while (changed) {
    changed = false;
    for (const cell of cells) {
      const start = cell.col;
      const end = cell.col + cell.colSpan;
      if (start < 0 || end > colCount) continue;
      if (boundaries[start] !== null && boundaries[end] === null) {
        boundaries[end] = boundaries[start]! + cell.width;
        changed = true;
      } else if (boundaries[end] !== null && boundaries[start] === null) {
        boundaries[start] = boundaries[end]! - cell.width;
        changed = true;
      }
    }
  }
  const known = boundaries.flatMap((value, index) => value !== null ? [index] : []);
  let mean = 1;
  if (known.length > 1) {
    const widths = known.slice(1).map((index, position) => boundaries[index]! - boundaries[known[position]]!).filter((width) => width > 0);
    if (widths.length) mean = widths.reduce((sum, width) => sum + width, 0) / widths.length;
  }
  for (let index = 0; index < boundaries.length; index += 1) {
    if (boundaries[index] !== null) continue;
    const left = [...known].reverse().find((candidate) => candidate < index);
    const right = known.find((candidate) => candidate > index);
    if (left !== undefined && right !== undefined) {
      boundaries[index] = boundaries[left]! + (boundaries[right]! - boundaries[left]!) * ((index - left) / (right - left));
    } else if (left !== undefined) {
      boundaries[index] = boundaries[left]! + mean * (index - left);
    } else if (right !== undefined) {
      boundaries[index] = boundaries[right]! - mean * (right - index);
    }
  }
  const widths = Array.from({ length: colCount }, (_, index) => boundaries[index + 1]! - boundaries[index]!);
  return widths.every((width) => Number.isFinite(width) && width > 0) ? widths : undefined;
}

function bodyPageNumber(document: HwpDocument, section: number, para: number): number | undefined {
  try {
    const position = safeJson<{ ok?: boolean; page?: number }>(document.getPageOfPosition(section, para), {});
    return position.ok === true && Number.isFinite(position.page) ? position.page! + 1 : undefined;
  } catch {
    return undefined;
  }
}

function tableBaseLocation(story: TableStory, section: number, tableNumber: number) {
  if (story === "header") return L(`${section + 1}구역 머리말 표 ${tableNumber}`, `Section ${section + 1}, header table ${tableNumber}`);
  if (story === "footer") return L(`${section + 1}구역 꼬리말 표 ${tableNumber}`, `Section ${section + 1}, footer table ${tableNumber}`);
  return L(`표 ${tableNumber}`, `Table ${tableNumber}`);
}

function tableLocation(story: TableStory, section: number, tableNumber: number, ancestors: TableAncestor[]) {
  const base = tableBaseLocation(story, section, tableNumber);
  if (!ancestors.length) return base;
  const tables = ancestors.filter((ancestor): ancestor is TableAncestor & { tableNumber: number; row: number; col: number } => ancestor.kind === "table");
  const containers = ancestors.filter((ancestor) => ancestor.kind === "textbox" || ancestor.kind === "caption").map((ancestor) => ancestor.kind as "textbox" | "caption");
  const koContainers = containers.map((kind) => kind === "textbox" ? L("글상자", "text box") : L("캡션", "caption"));
  const enContainers = containers.map((kind) => kind === "textbox" ? "a text box" : "a caption");
  if (!tables.length) {
    if (!containers.length) return base;
    return L(`${base} (${koContainers.join(" 안 ")} 안)`, `${base} (inside ${enContainers.join(", ")})`);
  }
  const last = tables[tables.length - 1];
  const chain = tables.map((ancestor) => ancestor.tableNumber).join(" > ");
  if (containers.length) {
    return L(
      `${base} (${koContainers.join(" 안 ")} 안 바깥 표 ${chain} 안, ${last.row + 1}행 ${last.col + 1}열 칸)`,
      `${base} (in ${enContainers.join(", ")}, inside Table ${chain}, row ${last.row + 1}, column ${last.col + 1})`,
    );
  }
  return L(
    `${base} (바깥 표 ${chain} 안, ${last.row + 1}행 ${last.col + 1}열 칸)`,
    `${base} (inside Table ${chain}, row ${last.row + 1}, column ${last.col + 1})`,
  );
}


function readContainerWalk(document: HwpDocument): ControlWalkEntry[] {
  const entries = parseJson<ControlWalkEntry[]>(
    document.getControlCodes(JSON.stringify(["문단 시작", "표", "바탕쪽", "숨은 설명"])),
    "container walk",
  );
  if (!Array.isArray(entries)) throw new StructureReadError("문서 구조 걷기 응답을 읽지 못했습니다.");
  for (const entry of entries) {
    if (typeof entry.kind !== "string" || !Number.isFinite(entry.section) || !Number.isFinite(entry.para) || !Array.isArray(entry.path)) {
      throw new StructureReadError("문서 구조 걷기 항목을 읽지 못했습니다.");
    }
    for (const step of entry.path) {
      if (typeof step.controlIndex !== "number" || !Number.isFinite(step.controlIndex)) {
        throw new StructureReadError("문서 구조 걷기의 컨테이너 주소를 읽지 못했습니다.");
      }
    }
  }
  return entries;
}

function storyStepIndex(path: ControlPathStep[]) {
  return path.findIndex((step) => step.area === "header" || step.area === "footer");
}

/** The story a path belongs to: the first header/footer step anywhere in it,
 * because a header/footer can also sit inside a table cell (`cell>header`). */
function storyOfPath(path: ControlPathStep[]): TableStory {
  const index = storyStepIndex(path);
  if (index < 0) return "body";
  return path[index].area === "footer" ? "footer" : "header";
}

function includedByOptions(path: ControlPathStep[], options: HwpCompareOptions) {
  if (!options.tables && path.some((step) => step.area === "cell")) return false;
  if (!options.metadata && path.some((step) => step.area === "header" || step.area === "footer" || step.area === "footnote" || step.area === "endnote")) return false;
  return true;
}

/** The table address the container walk implies, using only the three address
 * values rhwp's path API keeps (controlIndex, cellIndex, cellParaIndex). */
function tableIndexKey(section: number, para: number, path: ControlPathStep[], control: number | undefined) {
  if (typeof control !== "number" || !Number.isFinite(control)) return undefined;
  const steps: TablePathStep[] = path.map((step) => stepWithDefinedAddress(step));
  return `${section}|${para}|${JSON.stringify([...steps, { controlIndex: control }])}`;
}

function stepWithDefinedAddress(step: ControlPathStep): TablePathStep {
  const value: TablePathStep = { controlIndex: step.controlIndex };
  if (step.cellIndex !== undefined) value.cellIndex = step.cellIndex;
  if (step.cellParaIndex !== undefined) value.cellParaIndex = step.cellParaIndex;
  return value;
}

function addressablePath(path: ControlPathStep[]): CellPathStep[] {
  return path.map((step) => {
    if (![step.controlIndex, step.cellIndex, step.cellParaIndex].every((value) => typeof value === "number" && Number.isFinite(value))) {
      throw new StructureReadError("문서 구조 걷기의 컨테이너 주소를 읽지 못했습니다.");
    }
    return { controlIndex: step.controlIndex, cellIndex: step.cellIndex!, cellParaIndex: step.cellParaIndex! };
  });
}

function containerIdentity(section: number, para: number, path: ControlPathStep[], index: number) {
  const prefix = path.slice(0, index).map((step) => stepWithDefinedAddress(step));
  return `${section}|${para}|${JSON.stringify(prefix)}|${path[index].controlIndex}|${path[index].cellIndex ?? 0}`;
}

function buildWalkNumbering(walk: ControlWalkEntry[], walkTableStories: Map<string, TableStory>): ContainerNumbering {
  const textBox = new Map<string, number>();
  const figureCaption = new Map<string, number>();
  const textBoxCounters: Record<TableStory, number> = { body: 0, header: 0, footer: 0 };
  const captionCounters: Record<TableStory, number> = { body: 0, header: 0, footer: 0 };
  for (const entry of walk) {
    if (entry.kind !== "문단 시작") continue;
    const story = storyOfPath(entry.path);
    entry.path.forEach((step, index) => {
      if (step.area !== "textBox" && step.area !== "caption") return;
      const identity = containerIdentity(entry.section, entry.para, entry.path, index);
      if (step.area === "textBox") {
        if (textBox.has(identity)) return;
        textBoxCounters[story] += 1;
        textBox.set(identity, textBoxCounters[story]);
        return;
      }
      if (figureCaption.has(identity)) return;
      const ownerKey = tableIndexKey(entry.section, entry.para, entry.path.slice(0, index), step.controlIndex);
      if (ownerKey && walkTableStories.has(ownerKey)) return; // table captions are numbered by their table
      captionCounters[story] += 1;
      figureCaption.set(identity, captionCounters[story]);
    });
  }
  return { textBox, figureCaption };
}

function isTableCaption(section: number, para: number, path: ControlPathStep[], walkTableStories: Map<string, TableStory>) {
  const ownerKey = tableIndexKey(section, para, path.slice(0, -1), path[path.length - 1].controlIndex);
  return Boolean(ownerKey && walkTableStories.has(ownerKey));
}

function tableCaptionBase(section: number, para: number, path: ControlPathStep[], walkTableStories: Map<string, TableStory>, tableRead: { index: Map<string, TableIndexEntry> }) {
  const ownerKey = tableIndexKey(section, para, path.slice(0, -1), path[path.length - 1].controlIndex);
  const owner = ownerKey ? tableRead.index.get(ownerKey) : undefined;
  if (owner) return `${tableBaseLocation(owner.story, owner.section, owner.number)} ${L("캡션", "caption")}`;
  if (ownerKey && walkTableStories.has(ownerKey)) return L("표 캡션", "Table caption");
  return undefined;
}

/** The visible name of one outer container in a paragraph's location context. */
function containerStepName(section: number, para: number, path: ControlPathStep[], index: number, numbering: ContainerNumbering, tableRead: { index: Map<string, TableIndexEntry> }, walkTableStories: Map<string, TableStory>) {
  const step = path[index];
  const identity = containerIdentity(section, para, path, index);
  if (step.area === "cell") {
    const key = tableIndexKey(section, para, path.slice(0, index), step.controlIndex);
    const owner = key ? tableRead.index.get(key) : undefined;
    if (!owner) throw new StructureReadError(L("칸이 든 표의 번호를 찾지 못했습니다.", "The table that owns a cell could not be found."));
    const cell = owner.cells.find((item) => item.cellIdx === step.cellIndex);
    if (!cell) throw new StructureReadError(L("칸의 행·열을 찾지 못했습니다.", "The row and column of a cell could not be found."));
    const base = tableBaseLocation(owner.story, owner.section, owner.number);
    return L(`${base} ${cell.row + 1}행 ${cell.col + 1}열 칸`, `${base}, row ${cell.row + 1}, column ${cell.col + 1} cell`);
  }
  if (step.area === "textBox") {
    const number = numbering.textBox.get(identity);
    if (number === undefined) throw new StructureReadError(L("글상자 번호를 찾지 못했습니다.", "The text box number could not be found."));
    return L(`글상자 ${number}`, `Text box ${number}`);
  }
  if (step.area === "caption") {
    const tableBase = tableCaptionBase(section, para, path.slice(0, index + 1), walkTableStories, tableRead);
    if (tableBase) return tableBase;
    const number = numbering.figureCaption.get(identity);
    if (number === undefined) throw new StructureReadError(L("캡션 번호를 찾지 못했습니다.", "The caption number could not be found."));
    return L(`그림 캡션 ${number}`, `Figure caption ${number}`);
  }
  if (step.area === "header" || step.area === "footer") return headerFooterName(section, step);
  return step.area ?? L("컨테이너", "container");
}

function applyToLabel(applyTo: number, english: boolean) {
  if (applyTo === 1) return english ? "even pages" : "짝수 쪽";
  if (applyTo === 2) return english ? "odd pages" : "홀수 쪽";
  return english ? "both pages" : "양 쪽";
}

function headerFooterName(section: number, step: ControlPathStep) {
  const kind = step.area === "footer" ? L("꼬리말", "footer") : L("머리말", "header");
  const applyTo = step.applyTo ?? 0;
  return L(`${section + 1}구역 ${kind}(${applyToLabel(applyTo, false)})`, `Section ${section + 1}, ${kind} (${applyToLabel(applyTo, true)})`);
}

/** Location of a paragraph that lives directly in a text box or caption. */
function containerParagraphLabel(section: number, para: number, path: ControlPathStep[], index: number, story: TableStory, numbering: ContainerNumbering, tableRead: { index: Map<string, TableIndexEntry> }, walkTableStories: Map<string, TableStory>) {
  const step = path[index];
  const paragraphNumber = (step.cellParaIndex ?? 0) + 1;
  const identity = containerIdentity(section, para, path, index);
  let base: string;
  if (step.area === "textBox") {
    const number = numbering.textBox.get(identity);
    if (number === undefined) throw new StructureReadError(L("글상자 번호를 찾지 못했습니다.", "The text box number could not be found."));
    base = L(`글상자 ${number} ${paragraphNumber}문단`, `Text box ${number}, paragraph ${paragraphNumber}`);
  } else {
    const tableBase = tableCaptionBase(section, para, path.slice(0, index + 1), walkTableStories, tableRead);
    if (tableBase) {
      base = `${tableBase} ${L(`${paragraphNumber}문단`, `paragraph ${paragraphNumber}`)}`;
    } else {
      const number = numbering.figureCaption.get(identity);
      if (number === undefined) throw new StructureReadError(L("캡션 번호를 찾지 못했습니다.", "The caption number could not be found."));
      base = L(`그림 캡션 ${number} ${paragraphNumber}문단`, `Figure caption ${number}, paragraph ${paragraphNumber}`);
    }
  }
  const indices = paragraphContextIndices(path, path.length - 1);
  if (story === "body") {
    return `${base}${contextSuffix(section, para, path, indices, numbering, tableRead, walkTableStories, true)}`;
  }
  const storyStep = path[storyStepIndex(path)];
  return `${headerFooterName(section, storyStep)} ${base}${contextSuffix(section, para, path, indices, numbering, tableRead, walkTableStories, false)}`;
}

/** Every container step except the paragraph's own container (`exclude`) and the
 * story step, which the location already names. */
function paragraphContextIndices(path: ControlPathStep[], exclude: number) {
  const storyIndex = storyStepIndex(path);
  const indices: number[] = [];
  for (let index = 0; index < path.length; index += 1) {
    if (index === exclude || index === storyIndex) continue;
    indices.push(index);
  }
  return indices;
}

function contextSuffix(section: number, para: number, path: ControlPathStep[], indices: number[], numbering: ContainerNumbering, tableRead: { index: Map<string, TableIndexEntry> }, walkTableStories: Map<string, TableStory>, bodyFallback: boolean) {
  if (!indices.length) {
    if (!bodyFallback) return "";
    return L(` (제${section + 1}구역 ${para + 1}문단)`, ` (section ${section + 1}, paragraph ${para + 1})`);
  }
  const names = indices.map((index) => containerStepName(section, para, path, index, numbering, tableRead, walkTableStories));
  return L(` (${names.join(" 안 ")} 안)`, ` (inside ${names.join(" › ")})`);
}

function noteGroupKey(entry: ControlWalkEntry, path: ControlPathStep[]) {
  const last = path[path.length - 1];
  return `${entry.section}|${entry.para}|${JSON.stringify(path.slice(0, -1).map((step) => stepWithDefinedAddress(step)))}|${last.controlIndex}|${last.area}`;
}

/** rhwp v0.9.2 (and main) `src/document_core/commands/footnote_ops.rs:815-818`
 * `note_info_json` escapes only `\` and `"` in this response and leaves raw
 * control characters (tab U+0009 and friends) inside the JSON strings, so a
 * plain `JSON.parse` fails with "Bad control character in string literal".
 * Repair exactly that known defect, losslessly: only raw U+0000–U+001F inside
 * string literals become \uXXXX; characters outside strings and existing
 * escapes are untouched. Once upstream escapes control characters, remove this
 * and go back to `parseJson`. Do not use it for other rhwp responses. */
function parseRhwpNoteInfo(response: string) {
  let repaired = "";
  let inString = false;
  for (let index = 0; index < response.length; index += 1) {
    const char = response[index];
    if (!inString) {
      if (char === "\"") inString = true;
      repaired += char;
      continue;
    }
    if (char === "\\") {
      // Keep an existing escape pair exactly as it is.
      repaired += char;
      if (index + 1 < response.length) {
        index += 1;
        repaired += response[index];
      }
      continue;
    }
    if (char === "\"") {
      inString = false;
      repaired += char;
      continue;
    }
    const code = char.charCodeAt(0);
    if (code <= 0x1f) {
      repaired += `\\u${code.toString(16).padStart(4, "0")}`;
      continue;
    }
    repaired += char;
  }
  let parsed: { ok?: boolean; number?: number; texts?: string[]; paraCount?: number };
  try {
    parsed = JSON.parse(repaired) as typeof parsed;
  } catch {
    throw new StructureReadError(L("footnote info 응답을 해석하지 못했습니다.", "footnote info response could not be read."));
  }
  return parsed;
}

function readHeaderFooterParagraph(document: HwpDocument, entry: ControlWalkEntry) {
  const pathJson = JSON.stringify(addressablePath(entry.path));
  const length = document.getCellParagraphLengthByPath(entry.section, entry.para, pathJson);
  return cleanText(document.getTextInCellByPath(entry.section, entry.para, pathJson, 0, length));
}

/** Groups every header/footer paragraph by its control (section, body paragraph,
 * prefix path, control, area) and emits one record per control. This also reads
 * headers/footers inside table cells (`cell>header`) and several headers of the
 * same kind in one section, which the section lookup could not. */
function readHeaderFooterWalk(document: HwpDocument, walk: ControlWalkEntry[], options: HwpCompareOptions, numbering: ContainerNumbering, tableRead: { index: Map<string, TableIndexEntry> }, walkTableStories: Map<string, TableStory>) {
  const groups: Array<{ entry: ControlWalkEntry; path: ControlPathStep[]; applyTo: number; texts: string[]; paraCount: number }> = [];
  const byKey = new Map<string, (typeof groups)[number]>();
  if (!options.metadata) return [];
  for (const entry of walk) {
    if (entry.kind !== "문단 시작" || !entry.path.length) continue;
    const last = entry.path[entry.path.length - 1];
    if (last.area !== "header" && last.area !== "footer") continue;
    if (!includedByOptions(entry.path, options)) continue;
    const key = `${entry.section}|${entry.para}|${JSON.stringify(entry.path.slice(0, -1).map((step) => stepWithDefinedAddress(step)))}|${last.controlIndex}|${last.area}`;
    let group = byKey.get(key);
    if (!group) {
      group = { entry, path: entry.path, applyTo: last.applyTo ?? 0, texts: [], paraCount: 0 };
      byKey.set(key, group);
      groups.push(group);
    }
    group.paraCount += 1;
    const text = readHeaderFooterParagraph(document, entry);
    if (text) group.texts.push(text);
  }
  const ordinals = new Map<string, number>();
  const records: HwpParagraph[] = [];
  for (const group of groups) {
    const storyKey = `${group.entry.section}|${group.path[group.path.length - 1].area}|${group.applyTo}`;
    const ordinal = (ordinals.get(storyKey) ?? 0) + 1;
    ordinals.set(storyKey, ordinal);
    if (!group.texts.length) continue;
    const indices = paragraphContextIndices(group.path, group.path.length - 1);
    const suffix = contextSuffix(group.entry.section, group.entry.para, group.path, indices, numbering, tableRead, walkTableStories, false);
    const name = headerFooterName(group.entry.section, group.path[group.path.length - 1]);
    records.push({
      text: group.texts.join("\n"),
      format: options.formatting ? stableStringify({ applyTo: group.applyTo, paraCount: group.paraCount }) : "",
      location: `${name}${ordinal > 1 ? ` ${ordinal}` : ""}${suffix}`,
    });
  }
  return records;
}

function readNote(document: HwpDocument, entry: ControlWalkEntry, options: HwpCompareOptions, numbering: ContainerNumbering, tableRead: { index: Map<string, TableIndexEntry> }, walkTableStories: Map<string, TableStory>): HwpParagraph {
  const path = entry.path;
  const last = path[path.length - 1];
  const prefix = path.slice(0, -1);
  const response = prefix.length
    ? document.getFootnoteInfoByPath(entry.section, entry.para, JSON.stringify(addressablePath(prefix)), last.controlIndex)
    : document.getFootnoteInfo(entry.section, entry.para, last.controlIndex);
  const info = parseRhwpNoteInfo(response);
  if (!info.ok) throw new StructureReadError(L("각주·미주 정보를 읽지 못했습니다.", "Footnote or endnote information could not be read."));
  const text = (info.texts ?? []).map(cleanText).filter(Boolean).join("\n");
  const kind = last.area === "footnote" ? L("각주", "Footnote") : L("미주", "Endnote");
  const number = info.number === undefined ? "" : ` ${info.number}`;
  const story = storyOfPath(path);
  const indices = paragraphContextIndices(path, path.length - 1);
  const suffix = contextSuffix(entry.section, entry.para, path, indices, numbering, tableRead, walkTableStories, false);
  const base = story === "body" ? `${kind}${number}` : `${headerFooterName(entry.section, path[storyStepIndex(path)])} ${kind}${number}`;
  return {
    text,
    format: options.formatting ? stableStringify({ paraCount: info.paraCount }) : "",
    location: `${base}${suffix}`,
  };
}

/** Label of a paragraph that sits inside a footnote/endnote container: rhwp's
 * path API cannot address it, so the walk tells us and we warn visibly. */
function unreadableLabel(document: HwpDocument, entry: ControlWalkEntry, path: ControlPathStep[]) {
  const noteIndex = path.findIndex((step) => step.area === "footnote" || step.area === "endnote");
  const noteStep = path[noteIndex];
  const prefix = path.slice(0, noteIndex);
  const response = prefix.length
    ? document.getFootnoteInfoByPath(entry.section, entry.para, JSON.stringify(addressablePath(prefix)), noteStep.controlIndex)
    : document.getFootnoteInfo(entry.section, entry.para, noteStep.controlIndex);
  const info = parseRhwpNoteInfo(response);
  const number = info.ok && info.number !== undefined ? ` ${info.number}` : "";
  const kind = noteStep.area === "footnote" ? L("각주", "Footnote") : L("미주", "Endnote");
  const inner = path.slice(noteIndex + 1).map((step) => {
    if (step.area === "cell") return L("표", "table");
    if (step.area === "textBox") return L("글상자", "text box");
    if (step.area === "caption") return L("캡션", "caption");
    return step.area ?? L("컨테이너", "container");
  });
  const chain = inner.length ? ` ${L("안", "inside")} ${inner.join(L(" 안 ", " › "))}` : "";
  return L(`${kind}${number}${chain}`, `${kind}${number}${chain}`);
}

function readContainerParagraph(document: HwpDocument, entry: ControlWalkEntry, options: HwpCompareOptions) {
  const path = entry.path;
  const last = path[path.length - 1];
  const section = entry.section;
  const para = entry.para;
  let length: number;
  let text: string;
  const formats: unknown[] = [];
  if (path.length === 1) {
    if (last.cellIndex === undefined || last.cellParaIndex === undefined) throw new StructureReadError(L("컨테이너 문단 주소를 읽지 못했습니다.", "A container paragraph address could not be read."));
    length = document.getCellParagraphLength(section, para, last.controlIndex, last.cellIndex, last.cellParaIndex);
    text = document.getTextInCell(section, para, last.controlIndex, last.cellIndex, last.cellParaIndex, 0, length);
    if (options.formatting) {
      try { formats.push(safeJson(document.getCellParaPropertiesAt(section, para, last.controlIndex, last.cellIndex, last.cellParaIndex), {})); } catch { /* 지원되지 않는 컨테이너 서식은 건너뜁니다. */ }
      if (length > 0) {
        try { formats.push(safeJson(document.getCellCharPropertiesAt(section, para, last.controlIndex, last.cellIndex, last.cellParaIndex, 0), {})); } catch { /* 동일 */ }
      }
      try { formats.push(safeJson(document.getCellProperties(section, para, last.controlIndex, last.cellIndex), {})); } catch { /* 동일 */ }
    }
  } else {
    const pathJson = JSON.stringify(addressablePath(path));
    length = document.getCellParagraphLengthByPath(section, para, pathJson);
    text = document.getTextInCellByPath(section, para, pathJson, 0, length);
    if (options.formatting) {
      try { formats.push(safeJson(document.getCellParaPropertiesAtByPath(section, para, pathJson), {})); } catch { /* 지원되지 않는 컨테이너 서식은 건너뜁니다. */ }
      if (length > 0) {
        try { formats.push(safeJson(document.getCellCharPropertiesAtByPath(section, para, pathJson, 0), {})); } catch { /* 동일 */ }
      }
      try { formats.push(safeJson(document.getCellPropertiesByPath(section, para, pathJson, last.cellIndex ?? 0), {})); } catch { /* 동일 */ }
    }
  }
  return { text: cleanText(text), rawText: text, format: options.formatting ? stableStringify(formats) : "" };
}


function bodyFormat(document: HwpDocument, section: number, paragraph: number, length: number) {
  const values: unknown[] = [safeJson(document.getParaPropertiesAt(section, paragraph), {})];
  const offsets = representativeOffsets(length);
  for (const offset of offsets) {
    try { values.push(safeJson(document.getCharPropertiesAt(section, paragraph, offset), {})); } catch { /* 빈 문단 등 */ }
  }
  return stableStringify(values);
}

function cleanText(value: string) {
  return String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffc]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function representativeOffsets(length: number) {
  if (length <= 0) return [];
  if (length <= 64) return Array.from({ length }, (_, index) => index);
  return Array.from(new Set(Array.from({ length: 32 }, (_, index) => Math.min(length - 1, Math.round((index / 31) * (length - 1))))));
}

function stableStringify(value: unknown) {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => [key, sortValue(item)]));
  return value;
}

function safeJson<T>(value: string, fallback: T): T {
  try { return JSON.parse(value) as T; } catch { return fallback; }
}

function emptyCell(location: string): WordTableCell {
  return { text: "", format: "", location, segments: [], comments: [] };
}

function flattenTable(table: HwpTable) {
  return table.grid.map(rowText).filter(Boolean).join(" | ");
}

function rowText(row: WordTableCell[]) {
  return row.map((cell) => cell.text).join("\u241f");
}

function progress(value: number, message: string) {
  worker.postMessage({ type: "progress", progress: Math.max(0, Math.min(100, Math.round(value))), message });
}

function yieldToWorker() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

type CompareStage = "open" | "structure" | "compare";

class StructureReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StructureReadError";
  }
}

class CompareStageError extends Error {
  readonly stage: CompareStage;
  readonly file?: string;
  readonly original: unknown;
  constructor(stage: CompareStage, file: string | undefined, original: unknown) {
    super(original instanceof Error ? original.message : String(original ?? ""));
    this.name = "CompareStageError";
    this.stage = stage;
    this.file = file;
    this.original = original;
  }
}

function asStageError(stage: CompareStage, file: string | undefined, error: unknown) {
  return error instanceof CompareStageError ? error : new CompareStageError(stage, file, error);
}

function parseJson<T>(value: string, label: string): T {
  try { return JSON.parse(value) as T; } catch { throw new StructureReadError(`${label} 응답을 해석하지 못했습니다.`); }
}

function logStageError(error: CompareStageError) {
  const detail = error.original instanceof Error ? error.original.stack ?? error.original.message : String(error.original ?? "");
  console.error(`[hwp-compare] stage=${error.stage}${error.file ? ` file=${error.file}` : ""}`, detail);
}

function memoryMessage(error: unknown) {
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (isOutOfMemory(error)) return outOfMemoryMessage(currentLanguage === "en" ? "en" : "ko");
  if (/memory|allocation|out of bounds|too large/i.test(message)) {
    return L("문서가 너무 커서 현재 브라우저에서 비교하지 못했습니다. 다른 탭을 닫고 다시 시도해 주세요.", "The document is too large for this browser session. Close other tabs and try again.");
  }
  return undefined;
}

function userMessage(error: CompareStageError) {
  const file = error.file ?? "";
  const original = error.original;
  const message = original instanceof Error ? original.message : String(original ?? "");
  if (error.stage === "open") {
    if (/password|decrypt|encrypted|비밀번호|암호/i.test(message)) {
      return L(`${file}: 암호로 보호된 문서입니다. 파일 목록의 암호 입력란에 열기 암호를 입력해 주세요.`, `${file}: this document is password-protected. Enter its open password in the file list.`);
    }
    const memory = memoryMessage(original);
    if (memory) return `${file}: ${memory}`;
    return L(`${file}: HWP 문서를 읽지 못했습니다. 올바른 HWP·HWPX 파일인지, 파일이 손상되지 않았는지 확인해 주세요.`, `${file}: Could not read the HWP document. Check that it is a valid, undamaged HWP or HWPX file.`);
  }
  if (error.stage === "structure") {
    const memory = memoryMessage(original);
    if (memory) return `${file}: ${memory}`;
    return L(`${file}: 문서는 열었지만 비교에 필요한 구조를 읽는 중 오류가 났습니다. 페이지를 새로고침한 뒤 다시 시도해 주세요.`, `${file}: The document opened, but an error occurred while reading the structure needed for comparison. Reload the page and try again.`);
  }
  return memoryMessage(original) ?? L("두 문서를 비교하는 중 사이트 오류가 났습니다. 페이지를 새로고침한 뒤 다시 시도해 주세요.", "A site error occurred while comparing the two documents. Reload the page and try again.");
}

export {};
