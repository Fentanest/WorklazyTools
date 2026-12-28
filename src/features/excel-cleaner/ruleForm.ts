import { businessStatusColumnId, companyCompareColumnId, hasBusinessStatusColumn, hasCompanyCompareColumn } from "./derivedColumns.ts";
import type { ExcelCleanerPipeline, ExcelCleanerRule, ExcelCleanerRuleType } from "./types.ts";

export interface ColumnOption {
  id: string;
  name: string;
}

export interface RuleFieldLabels {
  combined: string;
  newColumn: string;
  rowNumber: string;
  part: (number: number) => string;
  statusColumn?: string;
  compareColumn?: string;
  koreanAmountColumn?: string;
}

export function columnLetter(column: number): string {
  let value = column;
  let result = "";
  while (value > 0) {
    value -= 1;
    result = String.fromCharCode(65 + (value % 26)) + result;
    value = Math.floor(value / 26);
  }
  return result;
}

export function columnDisplayParts(column: ColumnOption): { letter?: string; name: string } {
  const base = column.id.match(/^column:(\d+)$/u);
  if (base) return { letter: columnLetter(Number(base[1])), name: column.name };
  return { name: column.name };
}

export function lineageSteps(initialColumns: readonly ColumnOption[], rules: readonly ExcelCleanerRule[]): ColumnOption[][] {
  let columns = initialColumns.map((column) => ({ ...column }));
  const steps: ColumnOption[][] = [columns.map((column) => ({ ...column }))];
  for (const rule of rules) {
    columns = applyLineageRule(columns, rule);
    steps.push(columns.map((column) => ({ ...column })));
  }
  return steps;
}

function applyLineageRule(columns: ColumnOption[], rule: ExcelCleanerRule): ColumnOption[] {
  switch (rule.type) {
    case "rename-column":
      return columns.map((column) => column.id === rule.columnId ? { ...column, name: rule.newName } : column);
    case "reorder-columns": {
      if (rule.order.length !== columns.length || new Set(rule.order).size !== columns.length || rule.order.some((id) => !columns.some((column) => column.id === id))) return columns;
      const byId = new Map(columns.map((column) => [column.id, column]));
      return rule.order.map((id) => ({ ...byId.get(id)! }));
    }
    case "delete-columns": {
      const removed = new Set(rule.columnIds);
      return columns.filter((column) => !removed.has(column.id));
    }
    case "combine-columns": {
      const sourceIds = new Set(rule.columnIds);
      const source = columns.filter((column) => sourceIds.has(column.id));
      if (!source.length) return columns;
      const firstIndex = Math.min(...source.map((column) => columns.findIndex((candidate) => candidate.id === column.id)));
      const output: ColumnOption = { id: rule.outputColumnId, name: rule.outputName };
      const next = (rule.removeSources ?? true) ? columns.filter((column) => !sourceIds.has(column.id)) : [...columns];
      next.splice(Math.min(firstIndex, next.length), 0, output);
      return next;
    }
    case "split-column": {
      const index = columns.findIndex((column) => column.id === rule.columnId);
      if (index < 0) return columns;
      const next = (rule.removeSource ?? true) ? columns.filter((column) => column.id !== rule.columnId) : [...columns];
      next.splice(index, 0, ...rule.outputColumnIds.map((id, position) => ({ id, name: rule.outputNames[position] ?? id })));
      return next;
    }
    case "add-constant-column":
    case "add-row-number-column": {
      const output: ColumnOption = { id: rule.outputColumnId, name: rule.outputName };
      if (columns.some((column) => column.id === output.id)) return columns;
      const position = rule.position ?? (rule.type === "add-row-number-column" ? "start" : "end");
      return position === "start" ? [output, ...columns] : [...columns, output];
    }
    case "format-business-number": {
      if (!hasBusinessStatusColumn(rule)) return columns;
      const id = businessStatusColumnId(rule);
      if (columns.some((column) => column.id === id)) return columns;
      return [...columns, { id, name: rule.statusColumnName || "Business number check" }];
    }
    case "normalize-company-name": {
      if (!hasCompanyCompareColumn(rule)) return columns;
      const id = companyCompareColumnId(rule);
      if (columns.some((column) => column.id === id)) return columns;
      const index = columns.findIndex((column) => column.id === rule.columnIds[0]);
      if (index < 0) return columns;
      const next = [...columns];
      next.splice(index + 1, 0, { id, name: rule.outputName || "Company name (compare)" });
      return next;
    }
    case "add-korean-amount-column": {
      if (columns.some((column) => column.id === rule.outputColumnId)) return columns;
      const index = columns.findIndex((column) => column.id === rule.columnId);
      if (index < 0) return columns;
      const next = [...columns];
      next.splice(index + 1, 0, { id: rule.outputColumnId, name: rule.outputName });
      return next;
    }
    default:
      return columns;
  }
}

export function enabledRulesFrom(drafts: ReadonlyArray<{ rule: ExcelCleanerRule; enabled: boolean }>): ExcelCleanerRule[] {
  return drafts.filter((draft) => draft.enabled).map((draft) => draft.rule);
}

export function activeColumnsFor(initialColumns: readonly ColumnOption[], drafts: ReadonlyArray<{ rule: ExcelCleanerRule; enabled: boolean }>): ColumnOption[] {
  const steps = lineageSteps(initialColumns, enabledRulesFrom(drafts));
  return steps[steps.length - 1];
}

export function columnsBeforeRule(initialColumns: readonly ColumnOption[], drafts: ReadonlyArray<{ rule: ExcelCleanerRule; enabled: boolean }>, index: number): ColumnOption[] {
  const enabledBefore = drafts.slice(0, index).filter((draft) => draft.enabled).map((draft) => draft.rule);
  const steps = lineageSteps(initialColumns, enabledBefore);
  return steps[steps.length - 1];
}

function derivedId() { return `derived:${crypto.randomUUID()}`; }

export function defaultRule(type: ExcelCleanerRuleType, columns: readonly ColumnOption[], labels: RuleFieldLabels): ExcelCleanerRule {
  const id = crypto.randomUUID();
  const first = columns[0]?.id;
  const second = columns[1]?.id;
  const requireOne = () => { if (!first) throw new Error("COLUMN_REQUIRED"); return first; };
  const requireTwo = () => { if (!first || !second) throw new Error("COLUMNS_REQUIRED"); return [first, second]; };
  switch (type) {
    case "trim-edge-empty": return { type, id, axis: "both" };
    case "remove-empty-rows":
    case "remove-empty-columns":
    case "unmerge-cells":
    case "unmerge-fill-down":
    case "dedupe-rows":
      return { type, id };
    case "collapse-consecutive-empty": return { type, id, axis: "rows", minRun: 2 };
    case "rename-column": {
      const columnId = requireOne();
      return { type, id, columnId, newName: columns.find((column) => column.id === columnId)?.name || labels.newColumn };
    }
    case "reorder-columns": return { type, id, order: columns.map((column) => column.id) };
    case "delete-columns": return { type, id, columnIds: [requireOne()] };
    case "combine-columns": return { type, id, columnIds: requireTwo(), separator: " ", outputColumnId: derivedId(), outputName: labels.combined, removeSources: true };
    case "split-column": return { type, id, columnId: requireOne(), mode: "delimiter", pattern: ",", maxParts: 2, outputColumnIds: [derivedId(), derivedId()], outputNames: [labels.part(1), labels.part(2)], removeSource: true };
    case "add-constant-column": return { type, id, value: "", outputColumnId: derivedId(), outputName: labels.newColumn, position: "end" };
    case "add-row-number-column": return { type, id, startAt: 1, outputColumnId: derivedId(), outputName: labels.rowNumber, position: "start" };
    case "trim-whitespace":
    case "collapse-spaces":
    case "remove-invisible-chars":
    case "normalize-unicode":
    case "convert-numeric-strings":
      return { type, id };
    case "normalize-newlines": return { type, id, replaceWith: "space" };
    case "find-replace": return { type, id, find: "find", replace: "", caseSensitive: true };
    case "regex-replace": return { type, id, pattern: "\\s+", flags: "g", replace: " " };
    case "dedupe-by-columns": return { type, id, columnIds: [requireOne()], keep: "first" };
    case "filter-rows": return { type, id, mode: "keep", columnId: requireOne(), operator: "empty", caseSensitive: true };
    case "fill-empty-cells": return { type, id, source: "above" };
    case "unify-date-format": return { type, id, columnIds: [requireOne()], outputFormat: "yyyy-mm-dd", inputHint: "auto" };
    case "format-phone-number":
      return { type, id, columnIds: [requireOne()], style: "dash", recoverDroppedZero: true };
    case "format-business-number":
      return { type, id, columnIds: [requireOne()], style: "dash", addStatusColumn: false };
    case "pad-leading-zeros":
      return { type, id, columnIds: [requireOne()], mode: "postal5" };
    case "normalize-company-name":
      return { type, id, columnIds: [requireOne()], mode: "compare-column", style: "(주)", outputColumnId: derivedId(), outputName: labels.compareColumn || "Company name (compare)" };
    case "add-korean-amount-column":
      return { type, id, columnId: requireOne(), style: "formal", outputColumnId: derivedId(), outputName: labels.koreanAmountColumn || "Amount in Korean" };
  }
}

export function syncSplitOutputs(rule: Extract<ExcelCleanerRule, { type: "split-column" }>, nextMax: number, labels: RuleFieldLabels): Extract<ExcelCleanerRule, { type: "split-column" }> {
  const maxParts = Math.min(50, Math.max(1, Math.floor(nextMax) || 1));
  const outputColumnIds = Array.from({ length: maxParts }, (_, index) => rule.outputColumnIds[index] ?? derivedId());
  const outputNames = Array.from({ length: maxParts }, (_, index) => rule.outputNames[index] ?? labels.part(index + 1));
  return { ...rule, maxParts, outputColumnIds, outputNames };
}

export function pipelineForValidation(drafts: ReadonlyArray<{ rule: ExcelCleanerRule; enabled: boolean }>): { rules: unknown[]; draftIndexes: number[] } {
  const rules: unknown[] = [];
  const draftIndexes: number[] = [];
  drafts.forEach((draft, index) => {
    if (!draft.enabled) return;
    rules.push(draft.rule);
    draftIndexes.push(index);
  });
  return { rules, draftIndexes };
}

export function pipelineWithRules(rules: ExcelCleanerRule[]): ExcelCleanerPipeline {
  return { version: 1, rules };
}
