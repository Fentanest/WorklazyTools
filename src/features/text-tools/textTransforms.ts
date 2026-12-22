import { camelCase, capitalCase, kebabCase, snakeCase } from "change-case";

export type TextAction =
  | "trim-lines"
  | "collapse-spaces"
  | "remove-linebreaks"
  | "dedupe-lines"
  | "camel"
  | "snake"
  | "kebab"
  | "title"
  | "sort-asc"
  | "sort-desc"
  | "remove-empty-lines";

export const TEXT_ACTIONS: readonly TextAction[] = [
  "trim-lines",
  "collapse-spaces",
  "remove-linebreaks",
  "dedupe-lines",
  "camel",
  "snake",
  "kebab",
  "title",
  "sort-asc",
  "sort-desc",
  "remove-empty-lines",
];

/** The first two actions keep their original order for existing smoke/visual contracts. */
export const QUICK_TEXT_ACTIONS: readonly TextAction[] = TEXT_ACTIONS.slice(0, 8);
export const LINE_TEXT_ACTIONS: readonly TextAction[] = TEXT_ACTIONS.slice(8);

export function transformText(text: string, action: TextAction): string {
  if (action === "trim-lines") return text.split(/\r?\n/).map((line) => line.trim()).join("\n").replace(/\n{3,}/g, "\n\n");
  if (action === "collapse-spaces") return text.replace(/[\t ]{2,}/g, " ").replace(/[\t ]+$/gm, "");
  if (action === "remove-linebreaks") return text.replace(/\s*\r?\n\s*/g, " ").replace(/[\t ]{2,}/g, " ").trim();
  if (action === "dedupe-lines") {
    const seen = new Set<string>();
    return text.split(/\r?\n/).filter((line) => {
      const key = line.trim();
      if (!key) return true;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).join("\n");
  }
  if (action === "sort-asc") return text.split(/\r?\n/).sort((left, right) => left.localeCompare(right, undefined, { numeric: true })).join("\n");
  if (action === "sort-desc") return text.split(/\r?\n/).sort((left, right) => right.localeCompare(left, undefined, { numeric: true })).join("\n");
  if (action === "remove-empty-lines") return text.split(/\r?\n/).filter((line) => line.trim().length > 0).join("\n");
  const transformLine = action === "camel" ? camelCase : action === "snake" ? snakeCase : action === "kebab" ? kebabCase : capitalCase;
  return text.split(/(\r?\n)/).map((part) => /^\r?\n$/.test(part) ? part : transformLine(part)).join("");
}

export type NumberingFormat = "1." | "01.";

export interface LineAffixOptions {
  prefix: string;
  suffix: string;
  numbering: boolean;
  numberingFormat: NumberingFormat;
}

export function applyLineAffix(text: string, options: LineAffixOptions): string {
  if (!text) return text;
  return text.split(/\r?\n/).map((line, index) => {
    const number = options.numbering
      ? `${options.numberingFormat === "01." ? String(index + 1).padStart(2, "0") : index + 1}. `
      : "";
    return `${options.prefix}${number}${line}${options.suffix}`;
  }).join("\n");
}

export interface FindReplaceOptions {
  find: string;
  replacement: string;
  caseSensitive: boolean;
  useRegex: boolean;
}

export function isValidRegex(pattern: string): boolean {
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

function findReplaceRegex(options: FindReplaceOptions): RegExp {
  const flags = options.caseSensitive ? "g" : "gi";
  const pattern = options.useRegex ? options.find : options.find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(pattern, flags);
}

export function findReplaceMatches(text: string, options: FindReplaceOptions): number {
  if (!options.find) return 0;
  return text.match(findReplaceRegex(options))?.length ?? 0;
}

export function replaceText(text: string, options: FindReplaceOptions): string {
  if (!options.find) return text;
  return text.replace(findReplaceRegex(options), options.replacement);
}
