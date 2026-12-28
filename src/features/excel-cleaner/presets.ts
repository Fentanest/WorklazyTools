import { excelCleanerExtraCopy, type ExcelCleanerExtraLanguage } from "./excelCleanerExtraCopy.ts";
import type { ExcelCleanerPipeline, ExcelCleanerRule } from "./types.ts";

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
}

const PHONE_HEADERS = ["연락처", "전화", "휴대폰", "phone", "mobile", "tel"];
const ORDER_HEADERS = ["주문", "order"];
const BUSINESS_HEADERS = ["사업자", "biz", "business"];
const DATE_HEADERS = ["날짜", "일자", "date"];
const COMPANY_HEADERS = ["상호", "회사명", "법인명", "company"];
const POSTAL_HEADERS = ["우편", "postal", "zip"];
const AMOUNT_HEADERS = ["금액", "amount", "결제"];

function matchColumn(columns: readonly PresetColumn[], keywords: readonly string[]): string {
  if (!columns.length) throw new Error("COLUMNS_REQUIRED");
  const normalized = columns.map((column) => ({ id: column.id, name: column.name.trim().toLocaleLowerCase() }));
  const matched = normalized.find((column) => keywords.some((keyword) => column.name.includes(keyword.toLocaleLowerCase())));
  return (matched ?? normalized[0]).id;
}

function newId() { return crypto.randomUUID(); }

function buildRules(preset: ExcelCleanerPresetId, columns: readonly PresetColumn[], language: ExcelCleanerExtraLanguage): PresetBuildResult {
  switch (preset) {
    case "shop-orders": {
      return {
        pipeline: {
          version: 1,
          rules: [
            { type: "trim-whitespace", id: newId() },
            { type: "collapse-spaces", id: newId() },
            { type: "format-phone-number", id: newId(), columnIds: [matchColumn(columns, PHONE_HEADERS)], style: "dash", recoverDroppedZero: true },
            { type: "dedupe-by-columns", id: newId(), columnIds: [matchColumn(columns, ORDER_HEADERS)], keep: "first" },
          ] satisfies ExcelCleanerRule[],
        },
      };
    }
    case "client-directory": {
      return {
        pipeline: {
          version: 1,
          rules: [
            { type: "trim-whitespace", id: newId() },
            { type: "format-business-number", id: newId(), columnIds: [matchColumn(columns, BUSINESS_HEADERS)], style: "dash" },
            { type: "unify-date-format", id: newId(), columnIds: [matchColumn(columns, DATE_HEADERS)], outputFormat: "yyyy-mm-dd", inputHint: "auto" },
          ] satisfies ExcelCleanerRule[],
        },
      };
    }
    case "report-table": {
      return {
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
        pipeline: {
          version: 1,
          rules: [
            { type: "trim-whitespace", id: newId() },
            { type: "collapse-spaces", id: newId() },
            { type: "format-phone-number", id: newId(), columnIds: [matchColumn(columns, PHONE_HEADERS)], style: "dash", recoverDroppedZero: true },
            { type: "format-business-number", id: newId(), columnIds: [matchColumn(columns, BUSINESS_HEADERS)], style: "dash", addStatusColumn: true, statusColumnName: copy.defaults.statusColumn },
            { type: "unify-date-format", id: newId(), columnIds: [matchColumn(columns, DATE_HEADERS)], outputFormat: "yyyy-mm-dd", inputHint: "auto" },
            { type: "normalize-company-name", id: newId(), columnIds: [matchColumn(columns, COMPANY_HEADERS)], mode: "compare-column", style: "(주)", outputName: copy.defaults.compareColumn },
            { type: "pad-leading-zeros", id: newId(), columnIds: [matchColumn(columns, POSTAL_HEADERS)], mode: "postal5" },
            { type: "add-korean-amount-column", id: newId(), columnId: matchColumn(columns, AMOUNT_HEADERS), style: "formal", outputColumnId: `derived:amount:${newId()}`, outputName: copy.defaults.koreanAmountColumn },
          ] satisfies ExcelCleanerRule[],
        },
      };
    }
  }
}

export function buildPresetPipeline(preset: ExcelCleanerPresetId, columns: readonly PresetColumn[], language: ExcelCleanerExtraLanguage = "ko"): PresetBuildResult {
  return buildRules(preset, columns, language);
}
