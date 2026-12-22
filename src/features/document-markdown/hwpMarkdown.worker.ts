/// <reference lib="webworker" />
import initRhwp, { HwpDocument } from "@rhwp/core";
import rhwpWasmUrl from "@rhwp/core/rhwp_bg.wasm?url";
import {
  formatBlocksToMarkdown,
  hwpMarkdownError,
  isHwpMarkdownError,
  normalizeInlineText,
  type MarkdownBlock,
} from "./hwpMarkdownFormat.ts";
import type { MarkdownWorkerMessage } from "./markdownWorkerPool.ts";

const scope = self as unknown as DedicatedWorkerGlobalScope;
const originalFetch = globalThis.fetch.bind(globalThis);
// The HWP path never loads remote runtimes; block any external fetch from the worker.
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), self.location.href);
  if (url.origin !== self.location.origin) return Promise.reject(new Error("EXTERNAL_REQUEST_BLOCKED"));
  return originalFetch(input, init);
};

let rhwpReady: Promise<unknown> | undefined;

function ensureRhwp() {
  if (!rhwpReady) {
    const target = globalThis as typeof globalThis & { measureTextWidth?: (font: string, text: string) => number };
    target.measureTextWidth = (font, text) => {
      if (typeof OffscreenCanvas === "undefined") return String(text).length * 7;
      const canvas = new OffscreenCanvas(1, 1);
      const context = canvas.getContext("2d");
      if (!context) return String(text).length * 7;
      context.font = font || "10pt sans-serif";
      return context.measureText(String(text)).width;
    };
    rhwpReady = initRhwp({ module_or_path: rhwpWasmUrl }).catch(error => {
      rhwpReady = undefined;
      throw error;
    });
  }
  return rhwpReady;
}

function progress(id: number, value: number, phase: string) {
  scope.postMessage({ id, type: "progress", progress: value, phase } satisfies MarkdownWorkerMessage);
}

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

interface ControlPathStep {
  controlIndex: number;
  cellIndex?: number;
  cellParaIndex?: number;
  area?: string;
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

function headingLevelFromStyleName(name: string | undefined): number {
  if (!name) return 0;
  const trimmed = name.trim();
  if (/^(?:제목|title|heading)$/i.test(trimmed)) return 1;
  const match = /(?:개요|제목|heading|outline)\s*([1-6])/i.exec(trimmed);
  return match ? Number(match[1]) : 0;
}

function stepAddress(step: ControlPathStep) {
  const value: { controlIndex: number; cellIndex?: number; cellParaIndex?: number } = { controlIndex: step.controlIndex };
  if (typeof step.cellIndex === "number") value.cellIndex = step.cellIndex;
  if (typeof step.cellParaIndex === "number") value.cellParaIndex = step.cellParaIndex;
  return value;
}

function readTableRows(document: HwpDocument, section: number, paragraph: number, pathSteps: Array<{ controlIndex: number; cellIndex?: number; cellParaIndex?: number }>): string[][] | undefined {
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
      const cellPath = JSON.stringify([...pathSteps.slice(0, -1), { ...lastStep, cellIndex, cellParaIndex: cellParagraph }]);
      const length = document.getCellParagraphLengthByPath(section, paragraph, cellPath);
      if (length <= 0) continue;
      const text = normalizeInlineText(document.getTextInCellByPath(section, paragraph, cellPath, 0, length));
      if (text) paragraphs.push(text);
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

function extractBlocks(document: HwpDocument): MarkdownBlock[] {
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
    const pathSteps = [...entry.path.map(stepAddress), { controlIndex }];
    const rows = readTableRows(document, entry.section, entry.para, pathSteps);
    if (rows) blocks.push({ type: "table", rows });
  }
  return blocks;
}

scope.onmessage = async (event: MessageEvent<MarkdownWorkerMessage>) => {
  const { id, buffer } = event.data ?? {} as MarkdownWorkerMessage;
  let document: HwpDocument | undefined;
  try {
    if (typeof id !== "number" || !buffer) throw hwpMarkdownError("CONVERSION_FAILED");
    progress(id, 10, "runtime");
    await ensureRhwp();
    progress(id, 55, "converting");
    try {
      document = new HwpDocument(new Uint8Array(buffer));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/password|decrypt|encrypted|비밀번호|암호/i.test(message)) throw hwpMarkdownError("ENCRYPTED", message);
      throw hwpMarkdownError("CONVERSION_FAILED", message);
    }
    const blocks = extractBlocks(document);
    const markdown = formatBlocksToMarkdown(blocks);
    if (!markdown.trim()) throw hwpMarkdownError("NO_TEXT");
    progress(id, 95, "converting");
    scope.postMessage({ id, type: "result", result: markdown } satisfies MarkdownWorkerMessage);
  } catch (reason) {
    const message = reason instanceof Error ? reason.message : String(reason);
    const code = isHwpMarkdownError(reason) ? reason.code
      : /password|decrypt|encrypted|비밀번호|암호/i.test(message) ? "ENCRYPTED"
      : "CONVERSION_FAILED";
    scope.postMessage({ id, type: "error", code } satisfies MarkdownWorkerMessage);
  } finally {
    document?.free();
  }
};
