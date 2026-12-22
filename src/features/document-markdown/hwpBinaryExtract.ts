import type { HwpDocument } from "@rhwp/core";
import {
  formatNestedTableText,
  hwpMarkdownError,
  normalizeInlineText,
  type MarkdownBlock,
} from "./hwpMarkdownFormat.ts";

interface ControlPathStep {
  controlIndex: number;
  cellIndex?: number;
  cellParaIndex?: number;
  area?: string;
}

interface TablePathStep {
  controlIndex: number;
  cellIndex?: number;
  cellParaIndex?: number;
}

interface ControlWalkEntry {
  kind: string;
  section: number;
  para: number;
  path: ControlPathStep[];
  control?: number;
}

interface ParagraphProperties {
  headType?: string;
  paraLevel?: number;
}

interface CharacterProperties {
  fontSize?: number;
  bold?: boolean;
}

interface NestedTableTarget {
  section: number;
  para: number;
  pathSteps: TablePathStep[];
}

const BLOCKED_AREAS = new Set(["header", "footer", "footnote", "endnote"]);

function parseJson<T>(value: string, label: string): T {
  try {
    return JSON.parse(value) as T;
  } catch (error) {
    throw hwpMarkdownError("CONVERSION_FAILED", `${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function safeJson<T>(value: string, fallback: T): T {
  try { return JSON.parse(value) as T; } catch { return fallback; }
}

function headingLevelFromStyleName(name: string | undefined): number {
  if (!name) return 0;
  const trimmed = name.trim();
  if (/^(?:제목|title|heading)$/i.test(trimmed)) return 1;
  const match = /(?:개요|제목|heading|outline)\s*([1-6])/i.exec(trimmed);
  return match ? Number(match[1]) : 0;
}

function stepAddress(step: ControlPathStep): TablePathStep {
  const value: TablePathStep = { controlIndex: step.controlIndex };
  if (typeof step.cellIndex === "number") value.cellIndex = step.cellIndex;
  if (typeof step.cellParaIndex === "number") value.cellParaIndex = step.cellParaIndex;
  return value;
}

function pathKey(section: number, paragraph: number, steps: readonly TablePathStep[]): string {
  return `${section}:${paragraph}:${JSON.stringify(steps)}`;
}

function readTableRows(
  document: HwpDocument,
  section: number,
  paragraph: number,
  pathSteps: TablePathStep[],
  nestedTablesByCellPara: Map<string, NestedTableTarget[]>,
  visited: Set<string>,
): string[][] | undefined {
  const tableId = pathKey(section, paragraph, pathSteps);
  if (visited.has(tableId)) return undefined;
  visited.add(tableId);
  const pathJson = JSON.stringify(pathSteps);
  const dimensions = parseJson<{ rowCount?: number; colCount?: number; cellCount?: number }>(
    document.getTableDimensionsByPath(section, paragraph, pathJson),
    "table dimensions",
  );
  const rowCount = Math.max(1, dimensions.rowCount ?? 1);
  const columnCount = Math.max(1, dimensions.colCount ?? 1);
  const cellCount = Number.isFinite(dimensions.cellCount) ? dimensions.cellCount! : 0;
  const grid: string[][] = Array.from({ length: rowCount }, () => Array.from({ length: columnCount }, () => ""));
  let hasContent = false;
  const lastStep = pathSteps[pathSteps.length - 1];
  for (let cellIndex = 0; cellIndex < cellCount; cellIndex += 1) {
    const cellBase = [...pathSteps.slice(0, -1), { ...lastStep, cellIndex, cellParaIndex: 0 }];
    const cellPathJson = JSON.stringify(cellBase);
    const info = parseJson<{ row?: number; col?: number; rowSpan?: number; colSpan?: number }>(
      document.getCellInfoByPath(section, paragraph, cellPathJson),
      "cell info",
    );
    const row = info.row ?? 0;
    const column = info.col ?? 0;
    const paragraphCount = document.getCellParagraphCountByPath(section, paragraph, cellPathJson);
    const paragraphs: string[] = [];
    for (let cellParagraph = 0; cellParagraph < paragraphCount; cellParagraph += 1) {
      const cellParaSteps = [...pathSteps.slice(0, -1), { ...lastStep, cellIndex, cellParaIndex: cellParagraph }];
      const cellPath = JSON.stringify(cellParaSteps);
      const length = document.getCellParagraphLengthByPath(section, paragraph, cellPath);
      if (length > 0) {
        const text = normalizeInlineText(document.getTextInCellByPath(section, paragraph, cellPath, 0, length));
        if (text) paragraphs.push(text);
      }
      const nestedTargets = nestedTablesByCellPara.get(pathKey(section, paragraph, cellParaSteps));
      if (nestedTargets) {
        for (const nested of nestedTargets) {
          const nestedRows = readTableRows(document, nested.section, nested.para, nested.pathSteps, nestedTablesByCellPara, visited);
          const nestedText = nestedRows ? formatNestedTableText(nestedRows) : "";
          if (nestedText) paragraphs.push(nestedText);
        }
      }
    }
    const text = paragraphs.join("\n");
    if (text.trim()) hasContent = true;
    if (row >= 0 && row < rowCount && column >= 0 && column < columnCount && !grid[row][column]) grid[row][column] = text;
  }
  return hasContent ? grid : undefined;
}

function resolveParagraphBlock(document: HwpDocument, entry: ControlWalkEntry, text: string, outlineLevels: Map<string, number>): MarkdownBlock {
  const properties = safeJson<ParagraphProperties>(document.getParaPropertiesAt(entry.section, entry.para), {});
  const style = safeJson<{ name?: string }>(document.getStyleAt(entry.section, entry.para), {});
  const headingType = (properties.headType ?? "").toLowerCase();
  if (headingType === "outline") {
    const level = outlineLevels.get(`${entry.section}:${entry.para}`) ?? ((properties.paraLevel ?? 0) + 1);
    return { type: "heading", level: Math.max(1, Math.min(6, level)), text };
  }
  if (headingType === "number" || headingType === "bullet") {
    return { type: "list", ordered: headingType === "number", level: Math.max(0, properties.paraLevel ?? 0), text };
  }
  const styleLevel = headingLevelFromStyleName(style.name);
  if (styleLevel > 0) return { type: "heading", level: styleLevel, text };
  const character = safeJson<CharacterProperties>(document.getCharPropertiesAt(entry.section, entry.para, 0), {});
  const size = Number(character.fontSize) || 0;
  if (text.length <= 80 && !text.includes("\n") && ((character.bold === true && size >= 1600) || size >= 2200)) {
    return { type: "heading", level: size >= 2400 ? 1 : 2, text };
  }
  return { type: "paragraph", text };
}

/** Extracts top-level blocks and recursively inlines nested cell tables from a binary HWP document. */
export function extractHwpBlocks(document: HwpDocument): MarkdownBlock[] {
  const info = safeJson<{ encrypted?: boolean }>(document.getDocumentInfo(), {});
  if (info.encrypted === true) throw hwpMarkdownError("ENCRYPTED");
  const walk = parseJson<ControlWalkEntry[]>(document.getControlCodes(JSON.stringify(["문단 시작", "표"])), "container walk");
  if (!Array.isArray(walk)) throw hwpMarkdownError("CONVERSION_FAILED", "invalid container walk");
  const outline = safeJson<{ outline?: Array<{ section?: number; paragraph?: number; level?: number }> }>(document.getOutlineNavigation(), {});
  const outlineLevels = new Map<string, number>();
  for (const item of outline.outline ?? []) {
    if (Number.isFinite(item.section) && Number.isFinite(item.paragraph) && Number.isFinite(item.level)) {
      outlineLevels.set(`${item.section}:${item.paragraph}`, item.level!);
    }
  }

  const nestedTablesByCellPara = new Map<string, NestedTableTarget[]>();
  const seenNested = new Set<string>();
  for (const entry of walk) {
    if (!entry || entry.kind !== "표" || !Array.isArray(entry.path) || entry.path.length === 0) continue;
    if (!Number.isFinite(entry.section) || !Number.isFinite(entry.para)) continue;
    if (entry.path.some(step => step.area && BLOCKED_AREAS.has(step.area))) continue;
    if (!entry.path.every(step => typeof step.controlIndex === "number" && typeof step.cellIndex === "number" && typeof step.cellParaIndex === "number")) continue;
    const controlIndex = typeof entry.control === "number" ? entry.control : 0;
    const parentSteps = entry.path.map(stepAddress);
    const tableSteps = [...parentSteps, { controlIndex }];
    const tableKey = pathKey(entry.section, entry.para, tableSteps);
    if (seenNested.has(tableKey)) continue;
    seenNested.add(tableKey);
    const parentKey = pathKey(entry.section, entry.para, parentSteps);
    const list = nestedTablesByCellPara.get(parentKey) ?? [];
    list.push({ section: entry.section, para: entry.para, pathSteps: tableSteps });
    nestedTablesByCellPara.set(parentKey, list);
  }

  const blocks: MarkdownBlock[] = [];
  const seenParagraphs = new Set<string>();
  const seenTables = new Set<string>();
  for (const entry of walk) {
    if (!entry || (entry.kind !== "문단 시작" && entry.kind !== "표")) continue;
    if (!Array.isArray(entry.path) || entry.path.length > 0) continue;
    if (!Number.isFinite(entry.section) || !Number.isFinite(entry.para)) continue;
    if (entry.kind === "문단 시작") {
      const key = `${entry.section}:${entry.para}`;
      if (seenParagraphs.has(key)) continue;
      seenParagraphs.add(key);
      const length = document.getParagraphLength(entry.section, entry.para);
      if (length <= 0) continue;
      const text = normalizeInlineText(document.getTextRange(entry.section, entry.para, 0, length));
      if (!text) continue;
      blocks.push(resolveParagraphBlock(document, entry, text, outlineLevels));
      continue;
    }
    const controlIndex = typeof entry.control === "number" ? entry.control : 0;
    const key = `${entry.section}:${entry.para}:${controlIndex}`;
    if (seenTables.has(key)) continue;
    seenTables.add(key);
    const pathSteps = [{ controlIndex }];
    const rows = readTableRows(document, entry.section, entry.para, pathSteps, nestedTablesByCellPara, new Set());
    if (rows) blocks.push({ type: "table", rows });
  }
  return blocks;
}
