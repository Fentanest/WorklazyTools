import type { MergeMode } from "./types.ts";
import {
  columnLettersToNumber,
  columnNumberToLetters,
  planKey,
  quoteSheetName,
  type SheetPlan,
} from "./excelWorkerHelpers.ts";

export type MissingReferenceWarning = (sheetName: string) => void;

export function translateFormula(
  formula: string,
  currentPlan: SheetPlan,
  planLookup: Map<string, SheetPlan>,
  mode: MergeMode,
  warnMissingSheet: MissingReferenceWarning,
) {
  const parts = formula.split(/("(?:[^"]|"")*")/g);
  const qualifier = "(?:(?:'((?:[^']|'')+)'|([A-Za-z_\\uAC00-\\uD7A3][A-Za-z0-9_.\\uAC00-\\uD7A3]*))!)?";
  const cell = "(\\$?)([A-Z]{1,3})(\\$?)(\\d+)";
  const referencePattern = new RegExp(`(?<![A-Za-z0-9_.])${qualifier}${cell}(?:\\s*:\\s*${qualifier}${cell})?(?![A-Za-z0-9_(])`, "g");

  return parts.map((part, index) => {
    if (index % 2 === 1) return part;
    return part.replace(referencePattern, (match, quotedSheet, plainSheet, absoluteColumn, letters, absoluteRow, digits, quotedSheet2, plainSheet2, absoluteColumn2, letters2, absoluteRow2, digits2) => {
      const firstSheet = (quotedSheet || plainSheet)?.replace(/''/g, "'");
      const first = translateReference({ absoluteColumn, letters, absoluteRow, digits, referencedSheet: firstSheet }, currentPlan, planLookup, mode, warnMissingSheet);
      if (!first || !letters2) return first || match;
      const secondSheet = (quotedSheet2 || plainSheet2)?.replace(/''/g, "'") || firstSheet;
      const second = translateReference({ absoluteColumn: absoluteColumn2, letters: letters2, absoluteRow: absoluteRow2, digits: digits2, referencedSheet: secondSheet, omitInheritedQualifier: !quotedSheet2 && !plainSheet2 }, currentPlan, planLookup, mode, warnMissingSheet);
      return second ? `${first}:${second}` : match;
    });
  }).join("");
}

export function translateReference(reference: { absoluteColumn: string; letters: string; absoluteRow: string; digits: string; referencedSheet?: string; omitInheritedQualifier?: boolean }, currentPlan: SheetPlan, planLookup: Map<string, SheetPlan>, mode: MergeMode, warnMissingSheet: MissingReferenceWarning) {
  let referencePlan = currentPlan;
  if (reference.referencedSheet) {
    const found = findPlan(planLookup, currentPlan.fileIndex, reference.referencedSheet);
    if (!found) {
      warnMissingSheet(reference.referencedSheet);
      return undefined;
    }
    referencePlan = found;
  }
  const rowOffset = mode === "sheets" ? 0 : referencePlan.rowOffset - referencePlan.skipRows;
  const columnOffset = mode === "sheets" ? 0 : referencePlan.columnOffset;
  const row = Number(reference.digits) + rowOffset;
  const column = columnLettersToNumber(reference.letters) + columnOffset;
  const sheetQualifier = reference.referencedSheet && !reference.omitInheritedQualifier ? `${quoteSheetName(referencePlan.target.name)}!` : "";
  return `${sheetQualifier}${reference.absoluteColumn}${columnNumberToLetters(column)}${reference.absoluteRow}${row}`;
}

export function findPlan(planLookup: Map<string, SheetPlan>, fileIndex: number, sheetName: string) {
  const exact = planLookup.get(planKey(fileIndex, sheetName));
  if (exact) return exact;
  for (const plan of planLookup.values()) {
    if (plan.fileIndex === fileIndex && plan.source.name.toLowerCase() === sheetName.toLowerCase()) return plan;
  }
  return undefined;
}
