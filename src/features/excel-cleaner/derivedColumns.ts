import type { ExcelCleanerRule } from "./types.ts";

export type BusinessNumberRule = Extract<ExcelCleanerRule, { type: "format-business-number" }>;
export type CompanyNameRule = Extract<ExcelCleanerRule, { type: "normalize-company-name" }>;

export function businessStatusColumnId(rule: BusinessNumberRule): string {
  return rule.statusColumnId ?? `derived:biz-status:${rule.id}`;
}

export function hasBusinessStatusColumn(rule: BusinessNumberRule): boolean {
  return rule.addStatusColumn === true;
}

export function companyCompareColumnId(rule: CompanyNameRule): string {
  return rule.outputColumnId ?? `derived:company-compare:${rule.id}`;
}

export function hasCompanyCompareColumn(rule: CompanyNameRule): boolean {
  return (rule.mode ?? "compare-column") === "compare-column";
}
