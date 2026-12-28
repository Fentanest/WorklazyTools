import { excelCleanerExtraCopy, type ExcelCleanerExtraLanguage } from "./excelCleanerExtraCopy.ts";
import type { ExcelCleanerPipeline, ExcelCleanerRule, ExcelCleanerRuleType } from "./types.ts";

export const EXCEL_CLEANER_PRESET_IDS = ["shop-orders", "client-directory", "report-table", "csv-safe", "kr-tax-accounting"] as const;
export type ExcelCleanerPresetId = typeof EXCEL_CLEANER_PRESET_IDS[number];

export interface PresetColumn {
  id: string;
  name: string;
}

export interface PresetBuildResult {
  pipeline: ExcelCleanerPipeline;
  output?: "csv";
  csvSafeMode?: boolean;
  skippedRules?: ExcelCleanerRuleType[];
}

const PHONE_HEADERS = ["연락처", "전화", "휴대폰", "phone", "mobile", "tel"];
const ORDER_HEADERS = ["주문", "order"];
const BUSINESS_HEADERS = ["사업자", "biz", "business"];
const DATE_HEADERS = ["날짜", "일자", "date"];
const COMPANY_HEADERS = ["상호", "회사명", "법인명", "company"];
const POSTAL_HEADERS = ["우편", "postal", "zip"];
const AMOUNT_HEADERS = ["금액", "amount", "결제"];

function findMatchingColumn(columns: readonly PresetColumn[], keywords: readonly string[]): string | undefined {
  if (!columns.length) throw new Error("COLUMNS_REQUIRED");
  const normalized = columns.map((column) => ({ id: column.id, name: column.name.trim().toLocaleLowerCase() }));
  const matched = normalized.find((column) => keywords.some((keyword) => column.name.includes(keyword.toLocaleLowerCase())));
  return matched?.id;
}

function newId() { return crypto.randomUUID(); }

function buildRules(preset: ExcelCleanerPresetId, columns: readonly PresetColumn[], language: ExcelCleanerExtraLanguage): PresetBuildResult {
  const skippedRules: ExcelCleanerRuleType[] = [];
  const withColumn = (type: ExcelCleanerRuleType, keywords: readonly string[], build: (columnId: string) => ExcelCleanerRule): ExcelCleanerRule[] => {
    const columnId = findMatchingColumn(columns, keywords);
    if (columnId === undefined) {
      skippedRules.push(type);
      return [];
    }
    return [build(columnId)];
  };
  switch (preset) {
    case "shop-orders": {
      return {
        skippedRules,
        pipeline: {
          version: 1,
          rules: [
            { type: "trim-whitespace", id: newId() },
            { type: "collapse-spaces", id: newId() },
            ...withColumn("format-phone-number", PHONE_HEADERS, (columnId) => ({ type: "format-phone-number", id: newId(), columnIds: [columnId], style: "dash", recoverDroppedZero: true })),
            ...withColumn("dedupe-by-columns", ORDER_HEADERS, (columnId) => ({ type: "dedupe-by-columns", id: newId(), columnIds: [columnId], keep: "first" })),
          ] satisfies ExcelCleanerRule[],
        },
      };
    }
    case "client-directory": {
      return {
        skippedRules,
        pipeline: {
          version: 1,
          rules: [
            { type: "trim-whitespace", id: newId() },
            ...withColumn("format-business-number", BUSINESS_HEADERS, (columnId) => ({ type: "format-business-number", id: newId(), columnIds: [columnId], style: "dash" })),
            ...withColumn("unify-date-format", DATE_HEADERS, (columnId) => ({ type: "unify-date-format", id: newId(), columnIds: [columnId], outputFormat: "yyyy-mm-dd", inputHint: "auto" })),
          ] satisfies ExcelCleanerRule[],
        },
      };
    }
    case "report-table": {
      return {
        skippedRules,
        pipeline: {
          version: 1,
          rules: [
            { type: "unmerge-fill-down", id: newId() },
            { type: "remove-empty-rows", id: newId() },
            { type: "trim-whitespace", id: newId() },
          ] satisfies ExcelCleanerRule[],
        },
      };
    }
    case "csv-safe": {
      return {
        output: "csv",
        csvSafeMode: true,
        skippedRules,
        pipeline: {
          version: 1,
          rules: [
            { type: "trim-whitespace", id: newId() },
            { type: "remove-invisible-chars", id: newId() },
          ] satisfies ExcelCleanerRule[],
        },
      };
    }
    case "kr-tax-accounting": {
      const copy = excelCleanerExtraCopy(language);
      return {
        skippedRules,
        pipeline: {
          version: 1,
          rules: [
            { type: "trim-whitespace", id: newId() },
            { type: "collapse-spaces", id: newId() },
            ...withColumn("format-phone-number", PHONE_HEADERS, (columnId) => ({ type: "format-phone-number", id: newId(), columnIds: [columnId], style: "dash", recoverDroppedZero: true })),
            ...withColumn("format-business-number", BUSINESS_HEADERS, (columnId) => ({ type: "format-business-number", id: newId(), columnIds: [columnId], style: "dash", addStatusColumn: true, statusColumnName: copy.defaults.statusColumn })),
            ...withColumn("unify-date-format", DATE_HEADERS, (columnId) => ({ type: "unify-date-format", id: newId(), columnIds: [columnId], outputFormat: "yyyy-mm-dd", inputHint: "auto" })),
            ...withColumn("normalize-company-name", COMPANY_HEADERS, (columnId) => ({ type: "normalize-company-name", id: newId(), columnIds: [columnId], mode: "compare-column", style: "(주)", outputName: copy.defaults.compareColumn })),
            ...withColumn("pad-leading-zeros", POSTAL_HEADERS, (columnId) => ({ type: "pad-leading-zeros", id: newId(), columnIds: [columnId], mode: "postal5" })),
            ...withColumn("add-korean-amount-column", AMOUNT_HEADERS, (columnId) => ({ type: "add-korean-amount-column", id: newId(), columnId, style: "formal", outputColumnId: `derived:amount:${newId()}`, outputName: copy.defaults.koreanAmountColumn })),
          ] satisfies ExcelCleanerRule[],
        },
      };
    }
  }
}

export function buildPresetPipeline(preset: ExcelCleanerPresetId, columns: readonly PresetColumn[], language: ExcelCleanerExtraLanguage = "ko"): PresetBuildResult {
  return buildRules(preset, columns, language);
}
