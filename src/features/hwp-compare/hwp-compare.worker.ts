import { sniffDocumentFormat } from "../document-compare/documentFormat";
import { documentCapabilities, documentProvenance } from "../document-compare/documentCapabilities";
/// <reference lib="webworker" />

import initRhwp, { HwpDocument } from "@rhwp/core";
import rhwpWasmUrl from "@rhwp/core/rhwp_bg.wasm?url";

import type { WordTableCell } from "../excel-merger/types";
import {
  compareDocumentModels,
  type ComparisonBlock,
  type ComparisonModel,
  type ComparisonRecord,
  type ComparisonTable,
} from "../document-compare/documentComparison";
import type { HwpCompareOptions, HwpWorkerPairResult } from "./hwpWorkerClient";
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
  cellPath?: TablePathStep[];
  location: string;
  grid: WordTableCell[][];
}

/** One step of the rhwp cell path: the control of a table, the cell inside it, and the cell paragraph. */
interface TablePathStep {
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

interface RenderNode {
  type?: string;
  pi?: number;
  ci?: number;
  row?: number;
  col?: number;
  children?: RenderNode[];
}

interface TableAncestor {
  tableNumber: number;
  row: number;
  col: number;
}

interface TableReadTarget {
  section: number;
  parentPara: number;
  path: TablePathStep[];
  ancestors: TableAncestor[];
  tableNumber: number;
  cells: TableCellBox[];
}

interface TableWalkState {
  section: number;
  parent?: {
    path: TablePathStep[];
    parentPara: number;
    tableNumber: number;
    ancestors: TableAncestor[];
    cellIndexes: Map<string, number>;
  };
  cell?: { row: number; col: number };
  opaque: boolean;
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
        before.capabilities = documentCapabilities(sniffDocumentFormat(pair.beforeBuffer) === "hwpx" ? "hwpx" : "hwp",before); after.capabilities = documentCapabilities(sniffDocumentFormat(pair.afterBuffer) === "hwpx" ? "hwpx" : "hwp",after);
        before.provenance = await documentProvenance(pair.beforeBuffer,pair.beforeBuffer);
        after.provenance = await documentProvenance(pair.afterBuffer,pair.afterBuffer);
        // Only the page's part of the manifest is kept: HWP has no tracked file to generate from it.
        results.push({ result: screenResult(compareDocumentModels(pair.beforeName, pair.afterName, before, after, options, currentLanguage)) });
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
    const tables = options.tables ? readTables(document) : [];
    const tablesByParagraph = new Map<string, HwpTable[]>();
    tables.forEach((table) => {
      const key = `${table.section}:${table.paragraph}`;
      tablesByParagraph.set(key, [...(tablesByParagraph.get(key) ?? []), table]);
    });

    const blocks: HwpBlock[] = [];
    for (let section = 0; section < document.getSectionCount(); section += 1) {
      for (let paragraph = 0; paragraph < document.getParagraphCount(section); paragraph += 1) {
        const key = `${section}:${paragraph}`;
        const text = cleanText(document.getTextRange(section, paragraph, 0, document.getParagraphLength(section, paragraph)));
        const outline = outlineLabels.get(key);
        const displayText = [outline, text].filter(Boolean).join(" ");
        if (displayText) {
          blocks.push({
            type: "paragraph",
            nativeSource: {format:"hwp",story:"body",section,paragraph},
            text: displayText,
            format: options.formatting ? bodyFormat(document, section, paragraph, text.length) : "",
            location: L(`제${section + 1}구역 ${paragraph + 1}문단`, `Section ${section + 1}, paragraph ${paragraph + 1}`),
          });
        }
        for (const table of tablesByParagraph.get(key) ?? []) {
          blocks.push({
            type: "table",
            nativeSource: {format:"hwp",story:"body",section:table.section,paragraph:table.paragraph,control:table.control,...(table.cellPath ? {cellPath: table.cellPath} : {})},
            text: flattenTable(table),
            format: "",
            location: table.location,
            table,
          });
        }
      }
    }

    const headerFooter = options.metadata ? readHeaderFooters(document, options.formatting) : [];
    const notes = options.metadata ? readNotes(document, options.formatting) : [];
    const warnings = [
      L("그리기 개체와 일부 고급 구조는 원문 위치를 모두 추적하지 못하며, 긴 문단의 서식은 표본 위치를 비교합니다.", "Drawing objects and some advanced structures lack complete source mapping; formatting in long paragraphs is sampled."),
      L("HWP/HWPX 의 검토 메모와 변경 추적 기록은 비교하지 않습니다. 해당 기록이 있는 문서는 변경 내용을 모두 적용한 사본으로 비교해 주세요.", "Review comments and tracked changes in HWP/HWPX files are not compared. For files with these records, compare copies with the changes accepted."),
    ];
    if (options.tables && tables.some((table) => table.grid.some((row) => row.some((cell) => /병합|merged/i.test(cell.location))))) {
      warnings.push(L("병합 셀은 시작 셀의 내용으로 비교하며 병합 범위 자체의 세부 차이는 단순화될 수 있습니다.", "Merged cells are compared by their leading cell; detailed differences in the merged range may be simplified."));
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

function readTables(document: HwpDocument) {
  const tables: HwpTable[] = [];
  const tableNumbers = new Map<string, number>();
  const cellCache = new Map<string, TableCellBox[]>();
  for (let page = 0; page < document.pageCount(); page += 1) {
    const pageInfo = parseJson<{ sectionIndex?: number }>(document.getPageInfo(page), "page info");
    const section = pageInfo.sectionIndex ?? 0;
    const tree = parseJson<RenderNode>(document.getPageRenderTree(page), "render tree");
    const body = (tree.children ?? []).find((node) => node.type === "Body");
    if (!body) continue;
    for (const child of body.children ?? []) visit(child, { section, opaque: false });
  }
  return tables;

  function visit(node: RenderNode, state: TableWalkState) {
    if (node.type === "Table") {
      if (state.opaque || (state.parent && !state.cell)) throw new StructureReadError("본문 문단·표 칸 밖의 그릇 안에 든 표는 원문 위치를 확인할 수 없습니다.");
      readRenderTable(node, state);
      return;
    }
    if (node.type === "Cell") {
      if (!state.parent) throw new StructureReadError("표 밖에서 표 칸을 발견했습니다.");
      const cell = { row: node.row ?? 0, col: node.col ?? 0 };
      for (const child of node.children ?? []) visit(child, { ...state, cell });
      return;
    }
    const allowedContainer = !state.opaque && !state.parent && node.type === "Column";
    const opaque = state.opaque || !allowedContainer;
    for (const child of node.children ?? []) visit(child, { ...state, opaque });
  }

  function readRenderTable(node: RenderNode, state: TableWalkState) {
    const ci = requireIndex(node.ci, "컨트롤");
    const pi = requireIndex(node.pi, "문단");
    let path: TablePathStep[];
    let parentPara: number;
    let ancestors: TableAncestor[];
    if (state.parent) {
      const cell = state.cell!;
      const cellIndex = state.parent.cellIndexes.get(`${cell.row}:${cell.col}`);
      if (cellIndex === undefined) throw new StructureReadError(`표 ${state.parent.tableNumber}의 ${cell.row + 1}행 ${cell.col + 1}열 칸 번호를 찾지 못했습니다.`);
      path = [
        ...state.parent.path.slice(0, -1),
        { ...state.parent.path[state.parent.path.length - 1], cellIndex, cellParaIndex: pi },
        { controlIndex: ci, cellIndex: 0, cellParaIndex: 0 },
      ];
      parentPara = state.parent.parentPara;
      ancestors = [...state.parent.ancestors, { tableNumber: state.parent.tableNumber, row: cell.row, col: cell.col }];
    } else {
      path = [{ controlIndex: ci, cellIndex: 0, cellParaIndex: 0 }];
      parentPara = pi;
      ancestors = [];
    }
    const key = `${state.section}|${parentPara}|${JSON.stringify(path)}`;
    let cells = cellCache.get(key);
    if (!cells) {
      cells = parseJson<TableCellBox[]>(document.getTableCellBboxesByPath(state.section, parentPara, JSON.stringify(path)), "table cells");
      cellCache.set(key, cells);
    }
    const cellIndexes = new Map(cells.map((cell) => [`${cell.row}:${cell.col}`, cell.cellIdx]));
    let tableNumber = tableNumbers.get(key);
    if (tableNumber === undefined) {
      tableNumber = tables.length + 1;
      tableNumbers.set(key, tableNumber);
      tables.push(readTable(document, { section: state.section, parentPara, path, ancestors, tableNumber, cells }, tables.length));
    }
    const childState: TableWalkState = {
      section: state.section,
      parent: { path, parentPara, tableNumber, ancestors, cellIndexes },
      opaque: false,
    };
    for (const child of node.children ?? []) visit(child, childState);
  }
}

function requireIndex(value: number | undefined, label: string) {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new StructureReadError(`표의 ${label} 번호를 읽지 못했습니다.`);
  return value;
}

function readTable(document: HwpDocument, target: TableReadTarget, index: number): HwpTable {
  const { section, parentPara, path, ancestors, tableNumber } = target;
  const pathJson = JSON.stringify(path);
  const dimensions = parseJson<{ rowCount?: number; colCount?: number }>(document.getTableDimensionsByPath(section, parentPara, pathJson), "table dimensions");
  const rowCount = Math.max(1, dimensions.rowCount ?? 1);
  const colCount = Math.max(1, dimensions.colCount ?? 1);
  const grid: WordTableCell[][] = Array.from({ length: rowCount }, (_, row) => Array.from({ length: colCount }, (_, col) => emptyCell(L(`표 ${tableNumber} ${row + 1}행 ${col + 1}열`, `Table ${tableNumber}, row ${row + 1}, column ${col + 1}`))));
  const cellParagraphPath = (cellIndex: number, cellParagraph: number) => JSON.stringify([
    ...path.slice(0, -1),
    { ...path[path.length - 1], cellIndex, cellParaIndex: cellParagraph },
  ]);

  for (const cell of target.cells) {
    const paragraphs: string[] = [];
    const formats: unknown[] = [];
    const paragraphCount = document.getCellParagraphCountByPath(section, parentPara, cellParagraphPath(cell.cellIdx, 0));
    for (let cellParagraph = 0; cellParagraph < paragraphCount; cellParagraph += 1) {
      const paragraphPath = cellParagraphPath(cell.cellIdx, cellParagraph);
      const length = document.getCellParagraphLengthByPath(section, parentPara, paragraphPath);
      paragraphs.push(cleanText(document.getTextInCellByPath(section, parentPara, paragraphPath, 0, length)));
      try { formats.push(safeJson(document.getCellParaPropertiesAtByPath(section, parentPara, paragraphPath), {})); } catch { /* 지원되지 않는 셀 서식은 건너뜁니다. */ }
      if (length > 0) {
        try { formats.push(safeJson(document.getCellCharPropertiesAtByPath(section, parentPara, paragraphPath, 0), {})); } catch { /* 동일 */ }
      }
    }
    try { formats.push(safeJson(document.getCellPropertiesByPath(section, parentPara, pathJson, cell.cellIdx), {})); } catch { /* 동일 */ }
    const merged = (cell.rowSpan ?? 1) > 1 || (cell.colSpan ?? 1) > 1;
    const location = L(`표 ${tableNumber} ${cell.row + 1}행 ${cell.col + 1}열${merged ? " (병합 셀)" : ""}`, `Table ${tableNumber}, row ${cell.row + 1}, column ${cell.col + 1}${merged ? " (merged cell)" : ""}`);
    if (!grid[cell.row]?.[cell.col]) continue;
    grid[cell.row][cell.col] = {
      text: paragraphs.filter(Boolean).join("\n"),
      format: stableStringify(formats),
      location,
      segments: [],
      comments: [],
    };
  }
  return {
    section,
    paragraph: parentPara,
    control: path[0].controlIndex,
    ...(ancestors.length ? { cellPath: path } : {}),
    sourceIndex: index,
    location: tableLocation(tableNumber, ancestors),
    grid,
  };
}

function tableLocation(tableNumber: number, ancestors: TableAncestor[]) {
  if (!ancestors.length) return L(`표 ${tableNumber}`, `Table ${tableNumber}`);
  const last = ancestors[ancestors.length - 1];
  const chain = ancestors.map((ancestor) => ancestor.tableNumber).join(" > ");
  return L(
    `표 ${tableNumber} (바깥 표 ${chain} 안, ${last.row + 1}행 ${last.col + 1}열 칸)`,
    `Table ${tableNumber} (inside Table ${chain}, row ${last.row + 1}, column ${last.col + 1})`,
  );
}

function readHeaderFooters(document: HwpDocument, formatting: boolean) {
  const records: HwpParagraph[] = [];
  const list = safeJson<{ items?: Array<{ sectionIdx: number; isHeader: boolean; applyTo: number; label?: string }> }>(document.getHeaderFooterList(0, true, 0), {});
  for (const item of list.items ?? []) {
    const info = safeJson<{ exists?: boolean; text?: string; paraCount?: number }>(document.getHeaderFooter(item.sectionIdx, item.isHeader, item.applyTo), {});
    if (!info.exists) continue;
    const text = cleanText(info.text ?? "");
    if (!text) continue;
    const kind = item.isHeader ? L("머리말", "Header") : L("꼬리말", "Footer");
    const format = formatting ? stableStringify({ applyTo: item.applyTo, paraCount: info.paraCount }) : "";
    records.push({ text, format, location: L(`${item.sectionIdx + 1}구역 ${item.label || kind}`, `Section ${item.sectionIdx + 1}, ${item.label || kind}`) });
  }
  return records;
}

function readNotes(document: HwpDocument, formatting: boolean) {
  const records: HwpParagraph[] = [];
  const controls = safeJson<Array<{
    ctrlId?: string;
    list?: number;
    para?: number;
    controlIndex?: number;
    section?: number;
    sectionIdx?: number;
    secIdx?: number;
  }>>(document.getControls(), []);
  const seen = new Set<string>();
  for (const control of controls) {
    if ((control.ctrlId !== "fn" && control.ctrlId !== "en") || control.para === undefined || control.controlIndex === undefined) continue;
    const declaredSection = control.sectionIdx ?? control.secIdx ?? control.section;
    const sections = declaredSection === undefined
      ? Array.from({ length: document.getSectionCount() }, (_, section) => section)
      : [declaredSection];
    for (const section of sections) {
      if (section < 0 || section >= document.getSectionCount()) continue;
      if (control.para >= document.getParagraphCount(section)) continue;
      try {
        const info = safeJson<{ ok?: boolean; number?: number; texts?: string[]; paraCount?: number }>(document.getFootnoteInfo(section, control.para, control.controlIndex), {});
        if (!info.ok) continue;
        const key = `${section}:${control.list ?? ""}:${control.para}:${control.controlIndex}:${control.ctrlId}:${info.number ?? ""}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const text = (info.texts ?? []).map(cleanText).filter(Boolean).join("\n");
        if (text) {
          const kind = control.ctrlId === "fn" ? L("각주", "Footnote") : L("미주", "Endnote");
          records.push({
            text,
            format: formatting ? stableStringify({ paraCount: info.paraCount }) : "",
            location: `${kind} ${info.number ?? records.length + 1}`,
          });
        }
        break;
      } catch { /* 표 셀 내부 등 현재 공개 좌표로 찾을 수 없는 주석은 건너뜁니다. */ }
    }
  }
  return records;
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
