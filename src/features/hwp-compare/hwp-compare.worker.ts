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
    const tableRead = options.tables || options.metadata
      ? readTables(document, options.tables, options.metadata)
      : { body: [] as HwpTable[], headerFooter: [] as HwpTable[], index: new Map<string, TableIndexEntry>() };
    const tables = options.tables ? tableRead.body : [];
    const walk = readContainerWalk(document);
    const walkTableStories = new Map<string, TableStory>();
    const unreadableTableKeys = new Set<string>();
    for (const entry of walk) {
      if (entry.kind !== "표") continue;
      const key = tableIndexKey(entry.section, entry.para, entry.path, entry.control);
      if (!key) continue;
      walkTableStories.set(key, storyOfPath(entry.path));
      if (entry.path.some((step) => step.area === "footnote" || step.area === "endnote")) unreadableTableKeys.add(key);
    }
    const numbering = buildWalkNumbering(walk, walkTableStories);

    const blocks: HwpBlock[] = [];
    const headerFooter: HwpParagraph[] = options.metadata
      ? [...readHeaderFooters(document, options.formatting), ...tableRead.headerFooter.map((table) => ({ text: flattenTable(table), format: "", location: table.location }))]
      : [];
    const notes: HwpParagraph[] = [];
    const emittedTables = new Set<string>();
    const seenNotes = new Set<string>();
    const unreadable = new Set<string>();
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
        const text = cleanText(document.getTextRange(entry.section, entry.para, 0, document.getParagraphLength(entry.section, entry.para)));
        const outline = outlineLabels.get(key);
        const displayText = [outline, text].filter(Boolean).join(" ");
        if (displayText) {
          blocks.push({
            type: "paragraph",
            nativeSource: {format:"hwp",story:"body",section:entry.section,paragraph:entry.para},
            text: displayText,
            format: options.formatting ? bodyFormat(document, entry.section, entry.para, text.length) : "",
            location: L(`제${entry.section + 1}구역 ${entry.para + 1}문단`, `Section ${entry.section + 1}, paragraph ${entry.para + 1}`),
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
      if ((last.area === "header" || last.area === "footer") && path.length === 1) continue; // readHeaderFooters owns the story text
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

    validateTableWalk(tableRead, walkTableStories, unreadableTableKeys, options);
    for (const [key, entry] of tableRead.index) {
      if (options.tables && entry.story === "body" && !unreadableTableKeys.has(key) && !emittedTables.has(key)) {
        throw new StructureReadError(L("표 목록의 본문 표를 문서 걷기에서 읽지 못했습니다.", "A body table from the table list could not be read by the container walk."));
      }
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

function readTables(document: HwpDocument, readBody: boolean, readHeader: boolean) {
  const body: HwpTable[] = [];
  const headerFooter: HwpTable[] = [];
  const seen = new Set<string>();
  const records = new Map<string, TableRecord>();
  const index = new Map<string, TableIndexEntry>();
  const counters: Record<TableStory, number> = { body: 0, header: 0, footer: 0 };
  const pending: ResolvedTable[] = [];
  if (!readBody && !readHeader) return { body, headerFooter, index };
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
  return { body, headerFooter, index };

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
    index.set(tableIndexKeyOf(target), { number: tableNumber, story: target.story, section: target.section, cells, table });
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

  function tableIndexKeyOf(target: ResolvedTable) {
    return `${target.section}|${target.parentPara}|${JSON.stringify(target.path)}`;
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

function storyOfPath(path: ControlPathStep[]): TableStory {
  if (path[0]?.area === "header") return "header";
  if (path[0]?.area === "footer") return "footer";
  return "body";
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
  if (step.area === "header" || step.area === "footer") return headerFooterName(section, step.area);
  return step.area ?? L("컨테이너", "container");
}

function headerFooterName(section: number, area: string) {
  return area === "footer" ? L(`${section + 1}구역 꼬리말`, `Section ${section + 1}, footer`) : L(`${section + 1}구역 머리말`, `Section ${section + 1}, header`);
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
  if (story === "body") {
    return `${base}${contextSuffix(section, para, path, 0, path.length - 1, numbering, tableRead, walkTableStories)}`;
  }
  return `${headerFooterName(section, story)} ${base}${contextSuffix(section, para, path, 1, path.length - 1, numbering, tableRead, walkTableStories)}`;
}

function contextSuffix(section: number, para: number, path: ControlPathStep[], from: number, to: number, numbering: ContainerNumbering, tableRead: { index: Map<string, TableIndexEntry> }, walkTableStories: Map<string, TableStory>) {
  if (from >= to) {
    if (from > 0) return "";
    return L(` (제${section + 1}구역 ${para + 1}문단)`, ` (section ${section + 1}, paragraph ${para + 1})`);
  }
  const names: string[] = [];
  for (let index = from; index < to; index += 1) names.push(containerStepName(section, para, path, index, numbering, tableRead, walkTableStories));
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
  const suffix = story === "body"
    ? (prefix.length ? contextSuffix(entry.section, entry.para, path, 0, path.length - 1, numbering, tableRead, walkTableStories) : "")
    : contextSuffix(entry.section, entry.para, path, 1, path.length - 1, numbering, tableRead, walkTableStories);
  const base = story === "body" ? `${kind}${number}` : `${headerFooterName(entry.section, story)} ${kind}${number}`;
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
  return { text: cleanText(text), format: options.formatting ? stableStringify(formats) : "" };
}

/** Cross-checks the container walk against the page-object table list so a table
 * never silently disappears from either side. Unreadable footnote-region tables
 * are announced separately by the visible warning instead. */
function validateTableWalk(tableRead: { index: Map<string, TableIndexEntry> }, walkTableStories: Map<string, TableStory>, unreadableTableKeys: Set<string>, options: HwpCompareOptions) {
  for (const [key, story] of walkTableStories) {
    const enabled = story === "body" ? options.tables : options.metadata;
    if (!enabled || unreadableTableKeys.has(key)) continue;
    if (!tableRead.index.has(key)) throw new StructureReadError(L("걷기에서 찾은 표를 표 목록에서 찾지 못했습니다.", "A table found by the container walk is missing from the table list."));
  }
  for (const [key, entry] of tableRead.index) {
    const enabled = entry.story === "body" ? options.tables : options.metadata;
    if (!enabled) continue;
    if (!walkTableStories.has(key)) throw new StructureReadError(L("표 목록의 표를 문서 걷기에서 찾지 못했습니다.", "A table from the table list is missing from the container walk."));
  }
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
