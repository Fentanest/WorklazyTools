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
  cellPath?: CellPathStep[];
  location: string;
  grid: WordTableCell[][];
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

interface ControlLayout {
  type?: string;
  secIdx?: number;
  paraIdx?: number;
  controlIdx?: number;
  parentParaIdx?: number;
  cellPath?: CellPathStep[];
  stableIndex?: number[];
  headerFooter?: { kind?: "header" | "footer"; outerParaIdx?: number; outerControlIdx?: number };
  rowCount?: number;
  colCount?: number;
  cells?: TableCellBox[];
}

type TableStory = "body" | "header" | "footer";

interface TableAncestor {
  kind: "table" | "textbox";
  tableNumber?: number;
  row?: number;
  col?: number;
}

interface ResolvedTable {
  story: TableStory;
  section: number;
  parentPara: number;
  path: TablePathStep[];
  nested: boolean;
  cellPath?: CellPathStep[];
  cells?: TableCellBox[];
  expectedRowCount?: number;
  expectedColCount?: number;
}

interface TableReadTarget {
  story: TableStory;
  section: number;
  parentPara: number;
  path: TablePathStep[];
  nested: boolean;
  cellPath?: CellPathStep[];
  cells: TableCellBox[];
  tableNumber: number;
  ancestors: TableAncestor[];
  expectedRowCount?: number;
  expectedColCount?: number;
}

interface TableRecord {
  number: number;
  cells: TableCellBox[];
  nested: boolean;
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
    const tableRead = options.tables || options.metadata ? readTables(document, options.tables, options.metadata) : { body: [], headerFooter: [] };
    const tables = options.tables ? tableRead.body : [];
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

    const headerFooter = options.metadata
      ? [...readHeaderFooters(document, options.formatting), ...tableRead.headerFooter.map((table) => ({ text: flattenTable(table), format: "", location: table.location }))]
      : [];
    const notes = options.metadata ? readNotes(document, options.formatting) : [];
    const warnings = [
      L("그리기 개체와 일부 고급 구조는 원문 위치를 모두 추적하지 못하며, 긴 문단의 서식은 표본 위치를 비교합니다.", "Drawing objects and some advanced structures lack complete source mapping; formatting in long paragraphs is sampled."),
      L("HWP/HWPX 의 검토 메모와 변경 추적 기록은 비교하지 않습니다. 해당 기록이 있는 문서는 변경 내용을 모두 적용한 사본으로 비교해 주세요.", "Review comments and tracked changes in HWP/HWPX files are not compared. For files with these records, compare copies with the changes accepted."),
    ];
    const mergedTables = [...tables, ...(options.metadata ? tableRead.headerFooter : [])];
    if (mergedTables.some((table) => table.grid.some((row) => row.some((cell) => /병합|merged/i.test(cell.location))))) {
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

function readTables(document: HwpDocument, readBody: boolean, readHeader: boolean) {
  const body: HwpTable[] = [];
  const headerFooter: HwpTable[] = [];
  const seen = new Set<string>();
  const records = new Map<string, TableRecord>();
  const counters: Record<TableStory, number> = { body: 0, header: 0, footer: 0 };
  const pending: ResolvedTable[] = [];
  if (!readBody && !readHeader) return { body, headerFooter };
  // Resolve every table on every page first so the parent test below can look
  // at the whole document, then process in page order. The order in which table
  // numbers are assigned is unchanged: page order, outer table before inner.
  const resolved: ResolvedTable[] = [];
  for (let page = 0; page < document.pageCount(); page += 1) {
    const layout = parseJson<{ controls?: ControlLayout[] }>(document.getPageControlLayout(page), "page control layout");
    for (const control of layout.controls ?? []) {
      if (control.type !== "table") continue;
      const isHeader = Boolean(control.headerFooter);
      if (isHeader ? !readHeader : !readBody) continue;
      const target = resolveTable(control);
      const key = tableKey(target);
      if (seen.has(key)) continue;
      seen.add(key);
      resolved.push(target);
    }
  }
  const tableKeys = new Set(resolved.map(tableKey));
  for (const target of resolved) {
    process(target);
    drain();
  }
  drain();
  if (pending.length) throw new StructureReadError("칸 안 표의 바깥 표 주소를 찾지 못했습니다.");
  return { body, headerFooter };

  function resolveTable(control: ControlLayout): ResolvedTable {
    const section = requireIndex(control.secIdx, "구역");
    const controlIndex = requireIndex(control.controlIdx, "컨트롤");
    const expectedRowCount = finiteIndex(control.rowCount);
    const expectedColCount = finiteIndex(control.colCount);
    if (control.headerFooter) {
      const outerPara = requireIndex(control.headerFooter.outerParaIdx, "머리말·꼬리말 바깥 문단");
      const outerControl = requireIndex(control.headerFooter.outerControlIdx, "머리말·꼬리말 바깥 컨트롤");
      const nested = Boolean(control.cellPath);
      const headerPara = nested ? requireIndex(control.parentParaIdx, "머리말·꼬리말 문단") : requireIndex(control.paraIdx, "머리말·꼬리말 문단");
      const prefix: TablePathStep = { controlIndex: outerControl, cellIndex: 0, cellParaIndex: headerPara };
      return {
        story: control.headerFooter.kind === "footer" ? "footer" : "header",
        section,
        parentPara: outerPara,
        path: nested ? [prefix, ...control.cellPath!, { controlIndex }] : [prefix, { controlIndex }],
        nested,
        cellPath: control.cellPath,
        cells: control.cells,
        expectedRowCount,
        expectedColCount,
      };
    }
    if (control.cellPath) {
      return {
        story: "body",
        section,
        parentPara: requireIndex(control.parentParaIdx, "부모 문단"),
        path: [...control.cellPath, { controlIndex }],
        nested: true,
        cellPath: control.cellPath,
        expectedRowCount,
        expectedColCount,
      };
    }
    const stable = control.stableIndex;
    if (stable && stable.length >= 6) {
      // rhwp omits cellPath/parentParaIdx for a table directly inside a text
      // box, but its public stableIndex still carries the container chain
      // `[section, paragraph, (control, cell, cellParagraph) × k, control]`.
      if ((stable.length - 3) % 3 !== 0) throw new StructureReadError("글상자 안 표의 안정 주소 모양을 읽지 못했습니다.");
      const containerPath = parseStableContainerPath(stable, section, requireIndex(control.paraIdx, "문단"), controlIndex);
      return {
        story: "body",
        section,
        parentPara: stable[1],
        path: [...containerPath, { controlIndex }],
        nested: true,
        cellPath: containerPath,
        expectedRowCount,
        expectedColCount,
      };
    }
    return { story: "body", section, parentPara: requireIndex(control.paraIdx, "문단"), path: [{ controlIndex }], nested: false,
      expectedRowCount, expectedColCount };
  }

  function process(target: ResolvedTable) {
    const parent = immediateParentKey(target);
    if (parent && !records.has(parent)) {
      pending.push(target);
      return;
    }
    create(target);
  }

  function drain() {
    let changed = true;
    while (changed) {
      changed = false;
      const remaining: ResolvedTable[] = [];
      for (const target of pending) {
        const parent = immediateParentKey(target);
        if (parent && !records.has(parent)) {
          remaining.push(target);
          continue;
        }
        create(target);
        changed = true;
      }
      pending.length = 0;
      pending.push(...remaining);
    }
  }

  function create(target: ResolvedTable) {
    const cells = target.cells ?? (target.story === "body"
      ? parseJson<TableCellBox[]>(document.getTableCellBboxesByPath(target.section, target.parentPara, JSON.stringify(target.path)), "table cells")
      : undefined);
    if (!cells) throw new StructureReadError("머리말·꼬리말 표의 칸 목록을 읽지 못했습니다.");
    const tableNumber = counters[target.story] + 1;
    counters[target.story] = tableNumber;
    const ancestors = collectAncestors(target);
    const table = readTable(document, { ...target, cells, tableNumber, ancestors }, target.story === "body" ? body.length : headerFooter.length);
    records.set(tableKey(target), { number: tableNumber, cells, nested: target.nested });
    if (target.story === "body") body.push(table);
    else headerFooter.push(table);
  }

  /** Walks every container step outer→inner. A step whose prefix path is a
   * table is a table cell; any other container step is a text box. */
  function collectAncestors(target: ResolvedTable): TableAncestor[] {
    if (!target.nested) return [];
    const ancestors: TableAncestor[] = [];
    const firstStep = target.story === "body" ? 0 : 1; // header/footer prefix is a story control, not a text box
    for (let step = firstStep; step < target.path.length - 1; step += 1) {
      const container = target.path[step];
      const key = tableKey({ ...target, path: prefixPathOf(target.path, step) });
      if (!tableKeys.has(key)) {
        ancestors.push({ kind: "textbox" });
        continue;
      }
      const parent = records.get(key);
      if (!parent) throw new StructureReadError("칸 안 표의 바깥 표 번호를 찾지 못했습니다.");
      if (container.cellIndex === undefined) throw new StructureReadError("칸 안 표의 바깥 표 칸 번호를 찾지 못했습니다.");
      const cell = parent.cells.find((item) => item.cellIdx === container.cellIndex);
      if (!cell) throw new StructureReadError("칸 안 표가 든 바깥 표 칸을 찾지 못했습니다.");
      ancestors.push({ kind: "table", tableNumber: parent.number, row: cell.row, col: cell.col });
    }
    return ancestors;
  }

  /** The path that addresses the container control at `step` itself. */
  function prefixPathOf(path: TablePathStep[], step: number): TablePathStep[] {
    return [...path.slice(0, step), { controlIndex: path[step].controlIndex }];
  }

  /** Only the innermost table container needs to be read first; a table inside
   * a text box has no parent table to wait for. */
  function immediateParentKey(target: ResolvedTable) {
    if (target.path.length < 2) return undefined;
    const step = target.path[target.path.length - 2];
    const key = tableKey({ ...target, path: prefixPathOf(target.path, target.path.length - 2) });
    return tableKeys.has(key) ? key : undefined;
  }

  function tableKey(target: ResolvedTable) {
    return `${target.story}|${target.section}|${target.parentPara}|${JSON.stringify(target.path)}`;
  }
}

function parseStableContainerPath(stable: number[], section: number, paragraph: number, controlIndex: number): CellPathStep[] {
  if (stable[0] !== section || stable[1] !== paragraph || stable[stable.length - 1] !== controlIndex) {
    throw new StructureReadError("글상자 안 표의 안정 주소가 쪽 개체 목록과 맞지 않습니다.");
  }
  const steps: CellPathStep[] = [];
  for (let offset = 2; offset < stable.length - 1; offset += 3) {
    const containerControl = stable[offset], cellIndex = stable[offset + 1], cellParaIndex = stable[offset + 2];
    if (![containerControl, cellIndex, cellParaIndex].every(Number.isFinite)) {
      throw new StructureReadError("글상자 안 표의 안정 주소 값을 읽지 못했습니다.");
    }
    steps.push({ controlIndex: containerControl, cellIndex, cellParaIndex });
  }
  return steps;
}

function requireIndex(value: number | undefined, label: string) {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new StructureReadError(`표의 ${label} 번호를 읽지 못했습니다.`);
  return value;
}

function finiteIndex(value: number | undefined) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readTable(document: HwpDocument, target: TableReadTarget, index: number): HwpTable {
  const { story, section, parentPara, path, nested, cellPath, ancestors, tableNumber } = target;
  const pathJson = JSON.stringify(path);
  const dimensions = parseJson<{ rowCount?: number; colCount?: number }>(document.getTableDimensionsByPath(section, parentPara, pathJson), "table dimensions");
  // Compare the addressable table with the page object list so a misread path
  // cannot silently read a different table that happens to sit in the body.
  if (target.expectedRowCount !== undefined && dimensions.rowCount !== undefined && dimensions.rowCount !== target.expectedRowCount) {
    throw new StructureReadError(`표 주소의 행 수가 쪽 개체 목록(${target.expectedRowCount})과 다릅니다.`);
  }
  if (target.expectedColCount !== undefined && dimensions.colCount !== undefined && dimensions.colCount !== target.expectedColCount) {
    throw new StructureReadError(`표 주소의 열 수가 쪽 개체 목록(${target.expectedColCount})과 다릅니다.`);
  }
  const rowCount = Math.max(1, dimensions.rowCount ?? 1);
  const colCount = Math.max(1, dimensions.colCount ?? 1);
  const baseLocation = tableBaseLocation(story, section, tableNumber);
  const grid: WordTableCell[][] = Array.from({ length: rowCount }, (_, row) => Array.from({ length: colCount }, (_, col) => emptyCell(L(`${baseLocation} ${row + 1}행 ${col + 1}열`, `${baseLocation}, row ${row + 1}, column ${col + 1}`))));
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
    try { formats.push(safeJson(document.getCellPropertiesByPath(section, parentPara, cellParagraphPath(cell.cellIdx, 0), cell.cellIdx), {})); } catch { /* 동일 */ }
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
  }
  return {
    section,
    paragraph: parentPara,
    control: path[path.length - 1].controlIndex,
    ...(nested && cellPath ? { cellPath } : {}),
    sourceIndex: index,
    location: tableLocation(story, section, tableNumber, ancestors),
    grid,
  };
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
  const inTextBox = ancestors.some((ancestor) => ancestor.kind === "textbox");
  if (!tables.length) return L(`${base} (글상자 안)`, `${base} (inside a text box)`);
  const last = tables[tables.length - 1];
  const chain = tables.map((ancestor) => ancestor.tableNumber).join(" > ");
  if (inTextBox) {
    return L(
      `${base} (글상자 안 바깥 표 ${chain} 안, ${last.row + 1}행 ${last.col + 1}열 칸)`,
      `${base} (in a text box, inside Table ${chain}, row ${last.row + 1}, column ${last.col + 1})`,
    );
  }
  return L(
    `${base} (바깥 표 ${chain} 안, ${last.row + 1}행 ${last.col + 1}열 칸)`,
    `${base} (inside Table ${chain}, row ${last.row + 1}, column ${last.col + 1})`,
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
