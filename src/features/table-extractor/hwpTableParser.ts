import type { HwpDocument } from "@rhwp/core";

import {
  ExtractionAccumulator,
  formatNestedTableText,
  normalizeExtractedText,
} from "./extraction.ts";
import {
  defaultTableTitle,
  type ExtractedTable,
  type ExtractionResult,
  type TableCell,
  type TableExtractionOptions,
} from "./types.ts";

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

interface NestedTableTarget {
  section: number;
  para: number;
  pathSteps: TablePathStep[];
  key: string;
}

interface TableReadOutcome {
  table: ExtractedTable | null;
  nested: ExtractedTable[];
}

function parseJson<T>(value: string, label: string): T {
  try {
    return JSON.parse(value) as T;
  } catch (error) {
    throw new Error(`${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function safeJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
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

function readTable(
  document: HwpDocument,
  section: number,
  paragraph: number,
  pathSteps: TablePathStep[],
  title: string,
  options: TableExtractionOptions,
  acc: ExtractionAccumulator,
  nestedTablesByCellPara: Map<string, NestedTableTarget[]>,
  visited: Set<string>,
): TableReadOutcome {
  const tableKey = pathKey(section, paragraph, pathSteps);
  if (visited.has(tableKey)) return { table: null, nested: [] };
  visited.add(tableKey);
  const pathJson = JSON.stringify(pathSteps);
  const dimensions = parseJson<{ rowCount?: number; colCount?: number; cellCount?: number }>(
    document.getTableDimensionsByPath(section, paragraph, pathJson),
    "table dimensions",
  );
  let rowCount = Math.max(1, dimensions.rowCount ?? 1);
  let colCount = Math.max(1, dimensions.colCount ?? 1);
  const cellCount = Number.isFinite(dimensions.cellCount) ? dimensions.cellCount! : 0;
  const cells: TableCell[] = [];
  const nested: ExtractedTable[] = [];
  let hasText = false;
  const lastStep = pathSteps[pathSteps.length - 1];

  for (let cellIndex = 0; cellIndex < cellCount; cellIndex += 1) {
    const cellBaseSteps = [...pathSteps.slice(0, -1), { ...lastStep, cellIndex, cellParaIndex: 0 }];
    const cellPathJson = JSON.stringify(cellBaseSteps);
    const info = parseJson<{ row?: number; col?: number; rowSpan?: number; colSpan?: number }>(
      document.getCellInfoByPath(section, paragraph, cellPathJson),
      "cell info",
    );
    if (!Number.isFinite(info.row) || !Number.isFinite(info.col)) {
      throw new Error("cell info is missing row or column");
    }
    const row = info.row!;
    const col = info.col!;
    const rowSpan = Math.max(1, info.rowSpan ?? 1);
    const colSpan = Math.max(1, info.colSpan ?? 1);
    rowCount = Math.max(rowCount, row + rowSpan);
    colCount = Math.max(colCount, col + colSpan);
    const paragraphCount = document.getCellParagraphCountByPath(section, paragraph, cellPathJson);
    const paragraphTexts: string[] = [];
    for (let cellParagraph = 0; cellParagraph < paragraphCount; cellParagraph += 1) {
      const cellParaSteps = [...pathSteps.slice(0, -1), { ...lastStep, cellIndex, cellParaIndex: cellParagraph }];
      const cellParaPathJson = JSON.stringify(cellParaSteps);
      const length = document.getCellParagraphLengthByPath(section, paragraph, cellParaPathJson);
      const rawText = length > 0
        ? normalizeExtractedText(document.getTextInCellByPath(section, paragraph, cellParaPathJson, 0, length))
        : "";
      const nestedTargets = nestedTablesByCellPara.get(pathKey(section, paragraph, cellParaSteps)) ?? [];
      const cellParts: string[] = [];
      if (rawText) cellParts.push(rawText);
      for (const target of nestedTargets) {
        const nestedTitle = options.language === "en"
          ? `${title} (row ${row + 1}, column ${col + 1})`
          : `${title} (${row + 1}행 ${col + 1}열)`;
        const outcome = readTable(
          document,
          target.section,
          target.para,
          target.pathSteps,
          nestedTitle,
          options,
          acc,
          nestedTablesByCellPara,
          visited,
        );
        if (!outcome.table) {
          nested.push(...outcome.nested);
          continue;
        }
        if (options.nestedTables === "inline") {
          const flattened = formatNestedTableText(outcome.table);
          if (flattened) cellParts.push(flattened);
        } else {
          nested.push(outcome.table, ...outcome.nested);
        }
      }
      const cellText = normalizeExtractedText(cellParts.join("\n"));
      if (cellText) paragraphTexts.push(cellText);
    }
    const text = normalizeExtractedText(paragraphTexts.join("\n"));
    if (text) hasText = true;
    cells.push({ row, col, rowSpan, colSpan, text });
  }

  if (!cells.length) {
    acc.skip("empty-table", title);
    return { table: null, nested };
  }
  if (!hasText) {
    acc.skip("empty-table", title);
    return { table: null, nested };
  }
  return {
    table: { title, rowCount, colCount, cells },
    nested,
  };
}

export function extractHwpTables(document: HwpDocument, options: TableExtractionOptions): ExtractionResult {
  const acc = new ExtractionAccumulator();
  const info = safeJson<{ encrypted?: boolean }>(document.getDocumentInfo(), {});
  if (info.encrypted === true) {
    acc.skip("encrypted");
    return acc.result("unreadable", { errorCode: "ENCRYPTED" });
  }
  let walk: ControlWalkEntry[];
  try {
    walk = parseJson<ControlWalkEntry[]>(
      document.getControlCodes(JSON.stringify(["문단 시작", "표"])),
      "container walk",
    );
  } catch (error) {
    acc.skip("corrupt", error instanceof Error ? error.message : String(error));
    return acc.result("unreadable", { errorCode: "PARSE_FAILED" });
  }
  if (!Array.isArray(walk)) {
    acc.skip("corrupt", "invalid container walk");
    return acc.result("unreadable", { errorCode: "PARSE_FAILED" });
  }

  try {
    const nestedTablesByCellPara = new Map<string, NestedTableTarget[]>();
    const seenNested = new Set<string>();
    const seenTextboxTables = new Set<string>();
    for (const entry of walk) {
      if (!entry || entry.kind !== "표" || !Array.isArray(entry.path) || entry.path.length === 0) continue;
      if (entry.path.some((step) => step?.area === "textBox")) {
        const key = `${entry.section}:${entry.para}:${JSON.stringify(entry.path)}:${entry.control ?? 0}`;
        if (!seenTextboxTables.has(key)) {
          seenTextboxTables.add(key);
          acc.skip("textbox-table", "textBox");
        }
        continue;
      }
      if (!Number.isFinite(entry.section) || !Number.isFinite(entry.para)) continue;
      if (!entry.path.every((step) =>
        typeof step.controlIndex === "number"
        && typeof step.cellIndex === "number"
        && typeof step.cellParaIndex === "number")) continue;
      const controlIndex = typeof entry.control === "number" ? entry.control : 0;
      const parentSteps = entry.path.map(stepAddress);
      const tableSteps = [...parentSteps, { controlIndex }];
      const tableKey = pathKey(entry.section, entry.para, tableSteps);
      if (seenNested.has(tableKey)) continue;
      seenNested.add(tableKey);
      const parentKey = pathKey(entry.section, entry.para, parentSteps);
      const list = nestedTablesByCellPara.get(parentKey) ?? [];
      list.push({ section: entry.section, para: entry.para, pathSteps: tableSteps, key: tableKey });
      nestedTablesByCellPara.set(parentKey, list);
    }

    const paragraphTexts = new Map<string, string>();
    const topLevelEvents = walk
      .filter((entry) =>
        entry
        && Array.isArray(entry.path)
        && entry.path.length === 0
        && (entry.kind === "문단 시작" || entry.kind === "표")
        && Number.isFinite(entry.section)
        && Number.isFinite(entry.para))
      .map((entry) => ({ ...entry, order: entry.kind === "문단 시작" ? 0 : 1 }))
      .sort((left, right) =>
        left.section - right.section
        || left.para - right.para
        || left.order - right.order);

    const seenTables = new Set<string>();
    let lastParagraphText = "";
    let tableNumber = 0;
    for (const entry of topLevelEvents) {
      if (entry.kind === "문단 시작") {
        const paragraphKey = `${entry.section}:${entry.para}`;
        let text = paragraphTexts.get(paragraphKey);
        if (text === undefined) {
          const length = document.getParagraphLength(entry.section, entry.para);
          text = length > 0
            ? normalizeExtractedText(document.getTextRange(entry.section, entry.para, 0, length))
            : "";
          paragraphTexts.set(paragraphKey, text);
        }
        if (text) lastParagraphText = text;
        continue;
      }
      const controlIndex = typeof entry.control === "number" ? entry.control : 0;
      const tableKey = `${entry.section}:${entry.para}:${controlIndex}`;
      if (seenTables.has(tableKey)) continue;
      seenTables.add(tableKey);
      tableNumber += 1;
      const title = lastParagraphText || defaultTableTitle(tableNumber, options.language);
      lastParagraphText = "";
      const outcome = readTable(
        document,
        entry.section,
        entry.para,
        [{ controlIndex }],
        title,
        options,
        acc,
        nestedTablesByCellPara,
        new Set(),
      );
      if (outcome.table) acc.add(outcome.table);
      for (const nested of outcome.nested) acc.add(nested);
    }
    if (acc.tables.length === 0 && !acc.truncated) return acc.result("empty");
    return acc.result("ok");
  } catch (error) {
    acc.skip("corrupt", error instanceof Error ? error.message : String(error));
    return acc.result("unreadable", { errorCode: "PARSE_FAILED" });
  }
}
