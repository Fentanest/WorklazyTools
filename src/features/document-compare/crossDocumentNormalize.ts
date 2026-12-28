import type { ComparisonModel, ComparisonRecord } from "./documentComparison.ts";

const SPECIAL_SPACES = /[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000\uFEFF]/g;
const AUTO_NUMBERING = /^\s*(?:\(?\d{1,3}[.)]|[가-힣][.)]|\(?[a-zA-Z][.)]|[①-⑳]|[•◦▪▫‣⁃*-])\s+/;

function normalizeLine(line: string, ignoreAutoNumbering: boolean) {
  const cleaned = line.replace(SPECIAL_SPACES, " ").replace(/[ \t]+$/, "");
  if (!ignoreAutoNumbering) return cleaned;
  const unnumbered = cleaned.replace(AUTO_NUMBERING, "");
  return unnumbered.length ? unnumbered : cleaned;
}

function normalizeText(text: string, ignoreAutoNumbering: boolean) {
  return text.split("\n").map((line) => normalizeLine(line, ignoreAutoNumbering)).join("\n");
}

function normalizeRecord<T extends ComparisonRecord>(record: T, ignoreAutoNumbering: boolean): T {
  const normalized: T = {
    ...record,
    text: normalizeText(record.text, ignoreAutoNumbering),
    ...(record.rawText !== undefined ? { rawText: normalizeText(record.rawText, ignoreAutoNumbering) } : {}),
    format: "",
  };
  delete normalized.formatRuns;
  return normalized;
}

export function normalizeCrossComparisonModel(
  model: ComparisonModel,
  options: { ignoreAutoNumbering: boolean },
): ComparisonModel {
  const { ignoreAutoNumbering } = options;
  return {
    ...model,
    storyFacts: undefined,
    noteFacts: undefined,
    comments: [],
    headerFooter: [],
    notes: [],
    blocks: model.blocks.map((block) => ({
      ...normalizeRecord(block, ignoreAutoNumbering),
      ...(block.table ? {
        table: {
          ...block.table,
          grid: block.table.grid.map((row) => row.map((cell) => ({
            ...normalizeRecord(cell, ignoreAutoNumbering),
            segments: [],
            comments: [],
          }))),
        },
      } : {}),
    })),
  };
}
