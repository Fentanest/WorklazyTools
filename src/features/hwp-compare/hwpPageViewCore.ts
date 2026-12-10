import type { HwpDocument } from "@rhwp/core";

import { parseHwpParagraphLocation } from "../document-compare/pageView/changeTargets.ts";
import type {
  PageDimension,
  PageNumberMap,
  PageOverlayBox,
  PageOverlayBoxes,
  PageOverlayTarget,
} from "../document-compare/pageView/types.ts";

export type HwpPageViewLanguage = "ko" | "en";

/** Everything the Original Page View needs from one HWP pair besides lazily rendered pages. */
export interface HwpPageViewData {
  beforePages: PageDimension[];
  afterPages: PageDimension[];
  boxes: PageOverlayBoxes;
  pageNumbers: PageNumberMap;
}

interface TablePathStep {
  controlIndex: number;
  cellIndex?: number;
  cellParaIndex?: number;
}

/** A body table addressed the same way the comparison numbers it (document order). */
interface BodyTableAddress {
  section: number;
  paragraph: number;
  control: number;
  path: TablePathStep[];
}

interface ControlWalkStep {
  controlIndex?: number;
  cellIndex?: number;
  cellParaIndex?: number;
  area?: string;
}

interface TableCellBoxJson {
  cellIdx?: number;
  row?: number;
  col?: number;
  pageIndex?: number;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

interface SelectionRectJson {
  pageIndex?: number;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

interface PageInfoJson {
  width?: number;
  height?: number;
}

function L(language: HwpPageViewLanguage, korean: string, english: string) {
  return language === "en" ? english : korean;
}

function parseJson<T>(document: HwpDocument, value: string, read: string, language: HwpPageViewLanguage): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    throw new Error(L(language, `${read} 응답을 읽지 못했습니다. 문서를 다시 열어 주세요.`, `Could not read the ${read} response. Please reopen the document.`));
  }
}

function finite(value: unknown, read: string, language: HwpPageViewLanguage): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(L(language, `${read} 값을 읽지 못했습니다.`, `Could not read the ${read} value.`));
  }
  return value;
}

/** Page sizes for every page, in the page's natural coordinate space. */
export function readHwpPageDimensions(document: HwpDocument, language: HwpPageViewLanguage = "ko"): PageDimension[] {
  const count = document.pageCount();
  const pages: PageDimension[] = [];
  for (let page = 0; page < count; page += 1) {
    const info = parseJson<PageInfoJson>(document, document.getPageInfo(page), "page info", language);
    pages.push({
      page,
      width: finite(info.width, "page width", language),
      height: finite(info.height, "page height", language),
    });
  }
  return pages;
}

function stepAddress(step: ControlWalkStep, language: HwpPageViewLanguage): TablePathStep {
  const value: TablePathStep = { controlIndex: finite(step.controlIndex, "container address", language) };
  if (step.cellIndex !== undefined) value.cellIndex = step.cellIndex;
  if (step.cellParaIndex !== undefined) value.cellParaIndex = step.cellParaIndex;
  return value;
}

function tableKey(address: BodyTableAddress) {
  return `${address.section}|${address.paragraph}|${JSON.stringify([...address.path, { controlIndex: address.control }])}`;
}

/** Body tables in document order: the n-th entry is comparison table index n. The
 *  filtering mirrors `readTables` in `hwp-compare.worker.ts`: header/footer and
 *  footnote/endnote tables, tables under an unaddressed caption, and duplicate walk
 *  entries are not body tables, so skipping them keeps the comparison table index
 *  aligned with the real document. */
function readBodyTables(document: HwpDocument, language: HwpPageViewLanguage): BodyTableAddress[] {
  const entries = parseJson<Array<{ kind?: string; section?: number; para?: number; control?: number; path?: ControlWalkStep[] }>>(
    document,
    document.getControlCodes(JSON.stringify(["표"])),
    "table walk",
    language,
  );
  if (!Array.isArray(entries)) {
    throw new Error(L(language, "표 목록 응답을 읽지 못했습니다.", "Could not read the table list."));
  }
  const normalized = entries
    .filter((entry) => entry.kind === "표")
    .map((entry) => ({
      address: {
        section: finite(entry.section, "table section", language),
        paragraph: finite(entry.para, "table paragraph", language),
        control: finite(entry.control, "table control", language),
        path: (entry.path ?? []).map((step) => stepAddress(step, language)),
      } satisfies BodyTableAddress,
      steps: entry.path ?? [],
    }));
  const tableKeys = new Set(normalized.map((entry) => tableKey(entry.address)));
  const tables: BodyTableAddress[] = [];
  const seen = new Set<string>();
  for (const entry of normalized) {
    const { address, steps } = entry;
    if (steps.some((step) => step.area === "header" || step.area === "footer" || step.area === "footnote" || step.area === "endnote")) continue;
    // A caption unterminated at 65534 with no owner table has no readable address
    // in the comparison either; including it here would shift every later index.
    const unreadable = steps.some((step, index) => step.area === "caption" && step.cellIndex === 65534 && !tableKeys.has(tableKey({
      section: address.section,
      paragraph: address.paragraph,
      control: finite(step.controlIndex, "caption control", language),
      path: address.path.slice(0, index),
    })));
    if (unreadable) continue;
    const key = tableKey(address);
    if (seen.has(key)) continue;
    seen.add(key);
    tables.push(address);
  }
  return tables;
}

/** Every cell bbox of one table, read once; callers filter by model row/column. */
function readTableBoxes(document: HwpDocument, table: BodyTableAddress, language: HwpPageViewLanguage): TableCellBoxJson[] {
  const pathJson = JSON.stringify([...table.path, { controlIndex: table.control }]);
  const raw = table.path.length
    ? document.getTableCellBboxesByPath(table.section, table.paragraph, pathJson)
    : document.getTableCellBboxes(table.section, table.paragraph, table.control);
  const boxes = parseJson<TableCellBoxJson[]>(document, raw, "table cell boxes", language);
  if (!Array.isArray(boxes)) {
    throw new Error(L(language, "표 칸 위치 응답을 읽지 못했습니다.", "Could not read the table cell positions."));
  }
  return boxes;
}

function overlayBox(box: TableCellBoxJson, language: HwpPageViewLanguage): PageOverlayBox {
  return {
    page: finite(box.pageIndex, "cell page", language),
    x: finite(box.x, "cell x", language),
    y: finite(box.y, "cell y", language),
    w: finite(box.w, "cell width", language),
    h: finite(box.h, "cell height", language),
  };
}

/** One bounding box per page: several line rectangles of the same page are merged so a
 *  wrapped paragraph is highlighted as one clean area instead of a stack of strips. */
function paragraphBoxes(document: HwpDocument, section: number, paragraph: number, language: HwpPageViewLanguage): PageOverlayBox[] {
  const length = document.getParagraphLength(section, paragraph);
  if (!Number.isFinite(length) || length <= 0) return [];
  const rects = parseJson<SelectionRectJson[]>(document, document.getSelectionRects(section, paragraph, 0, paragraph, length), "paragraph boxes", language);
  if (!Array.isArray(rects)) {
    throw new Error(L(language, "문단 위치 응답을 읽지 못했습니다.", "Could not read the paragraph positions."));
  }
  const byPage = new Map<number, { left: number; top: number; right: number; bottom: number }>();
  for (const rect of rects) {
    const page = finite(rect.pageIndex, "paragraph page", language);
    const x = finite(rect.x, "paragraph x", language);
    const y = finite(rect.y, "paragraph y", language);
    const w = finite(rect.width, "paragraph width", language);
    const h = finite(rect.height, "paragraph height", language);
    const current = byPage.get(page);
    if (!current) {
      byPage.set(page, { left: x, top: y, right: x + w, bottom: y + h });
      continue;
    }
    current.left = Math.min(current.left, x);
    current.top = Math.min(current.top, y);
    current.right = Math.max(current.right, x + w);
    current.bottom = Math.max(current.bottom, y + h);
  }
  return [...byPage.entries()]
    .sort(([left], [right]) => left - right)
    .map(([page, area]) => ({ page, x: area.left, y: area.top, w: area.right - area.left, h: area.bottom - area.top }));
}

function paragraphAddress(target: PageOverlayTarget, side: "before" | "after") {
  const ref = target.sourceRef;
  if (ref.where !== "paragraph") return undefined;
  const location = side === "before" ? ref.beforeLocation : ref.afterLocation;
  const parsed = parseHwpParagraphLocation(location);
  const section = side === "before" ? ref.beforeSection : ref.afterSection;
  const paragraphIndex = side === "before" ? ref.beforeParagraphIndex : ref.afterParagraphIndex;
  const resolvedSection = section ?? parsed?.section;
  const resolvedParagraph = paragraphIndex ?? parsed?.paragraphIndex;
  if (resolvedSection === undefined || resolvedParagraph === undefined) return undefined;
  return { section: resolvedSection, paragraph: resolvedParagraph };
}

function tableAddress(tables: BodyTableAddress[], index: number | null, language: HwpPageViewLanguage) {
  if (index === null) return undefined;
  const table = tables[index];
  if (!table) {
    throw new Error(L(language, `비교 결과의 표 ${index + 1}을 원본 문서에서 찾지 못했습니다.`, `Table ${index + 1} from the comparison could not be found in the original document.`));
  }
  return table;
}

/**
 * Reads page sizes and changed-area boxes for both HWP documents. Only changed body
 * tables are queried for cell boxes; paragraphs without readable coordinates are left
 * without an overlay instead of being placed at a guessed position.
 */
export function extractHwpPageViewData(
  beforeDoc: HwpDocument,
  afterDoc: HwpDocument,
  targets: PageOverlayTarget[],
  language: HwpPageViewLanguage = "ko",
): HwpPageViewData {
  const beforePages = readHwpPageDimensions(beforeDoc, language);
  const afterPages = readHwpPageDimensions(afterDoc, language);
  const beforeTables = readBodyTables(beforeDoc, language);
  const afterTables = readBodyTables(afterDoc, language);
  const boxes: PageOverlayBoxes = { before: {}, after: {} };
  const pageNumbers: PageNumberMap = {};
  const tableBoxCache = new Map<string, TableCellBoxJson[]>();
  const paragraphCache = new Map<string, PageOverlayBox[]>();

  const tableBoxesFor = (side: "before" | "after", tableIndex: number) => {
    const key = `${side}:${tableIndex}`;
    const cached = tableBoxCache.get(key);
    if (cached) return cached;
    const table = tableAddress(side === "before" ? beforeTables : afterTables, tableIndex, language);
    const result = table ? readTableBoxes(side === "before" ? beforeDoc : afterDoc, table, language) : [];
    tableBoxCache.set(key, result);
    return result;
  };

  const cellBoxesFor = (side: "before" | "after", tableIndex: number, row: number, column: number) => {
    // `cellIdx` restarts on every page fragment of a split table, so cells are
    // matched by their model row and column, never by the page-local cell index.
    return tableBoxesFor(side, tableIndex)
      .filter((box) => box.row === row && box.col === column)
      .map((box) => overlayBox(box, language))
      .sort((left, right) => left.page - right.page || left.y - right.y || left.x - right.x);
  };

  const paragraphBoxesFor = (side: "before" | "after", section: number, paragraph: number) => {
    const key = `${side}:${section}:${paragraph}`;
    const cached = paragraphCache.get(key);
    if (cached) return cached;
    const result = paragraphBoxes(side === "before" ? beforeDoc : afterDoc, section, paragraph, language);
    paragraphCache.set(key, result);
    return result;
  };

  for (const target of targets) {
    const ref = target.sourceRef;
    let beforeBoxes: PageOverlayBox[] = [];
    let afterBoxes: PageOverlayBox[] = [];
    if (ref.where === "cell") {
      if (ref.beforeTableIndex !== null && ref.beforeRow !== null && ref.beforeCol !== null) {
        beforeBoxes = cellBoxesFor("before", ref.beforeTableIndex, ref.beforeRow, ref.beforeCol);
      }
      if (ref.afterTableIndex !== null && ref.afterRow !== null && ref.afterCol !== null) {
        afterBoxes = cellBoxesFor("after", ref.afterTableIndex, ref.afterRow, ref.afterCol);
      }
    } else {
      const before = paragraphAddress(target, "before");
      const after = paragraphAddress(target, "after");
      if (before) beforeBoxes = paragraphBoxesFor("before", before.section, before.paragraph);
      if (after) afterBoxes = paragraphBoxesFor("after", after.section, after.paragraph);
    }
    if (beforeBoxes.length) boxes.before[target.id] = beforeBoxes;
    if (afterBoxes.length) boxes.after[target.id] = afterBoxes;
    const numbers: { before?: number; after?: number } = {};
    if (beforeBoxes.length) numbers.before = beforeBoxes[0].page;
    if (afterBoxes.length) numbers.after = afterBoxes[0].page;
    if (numbers.before !== undefined || numbers.after !== undefined) pageNumbers[target.id] = numbers;
  }

  return { beforePages, afterPages, boxes, pageNumbers };
}

/** Renders exactly one page as an SVG document. */
export function renderHwpPageSvg(document: HwpDocument, pageIndex: number, language: HwpPageViewLanguage = "ko"): { svg: string; width: number; height: number } {
  const count = document.pageCount();
  if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= count) {
    throw new Error(L(language, `${pageIndex + 1}쪽을 그릴 수 없습니다. 문서는 ${count}쪽입니다.`, `Page ${pageIndex + 1} cannot be rendered. The document has ${count} pages.`));
  }
  const info = parseJson<PageInfoJson>(document, document.getPageInfo(pageIndex), "page info", language);
  const svg = document.renderPageSvg(pageIndex);
  if (typeof svg !== "string" || !svg.trimStart().startsWith("<svg")) {
    throw new Error(L(language, `${pageIndex + 1}쪽 SVG를 만들지 못했습니다.`, `Could not render page ${pageIndex + 1} as SVG.`));
  }
  return { svg, width: finite(info.width, "page width", language), height: finite(info.height, "page height", language) };
}
