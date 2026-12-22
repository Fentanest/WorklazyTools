import {
  generatePassword,
  generatePassphrase,
  getCharsets,
  type PassphraseSeparator,
} from "./securityPassword.ts";

export const PASSPHRASE_SEPARATORS: readonly PassphraseSeparator[] = ["-", "_", ".", " "];

export const PASSPHRASE_SEPARATOR_LOCALE_KEYS: Record<PassphraseSeparator, string> = {
  "-": "dash",
  "_": "underscore",
  ".": "dot",
  " ": "space",
};

export interface GeneratorConfig {
  mode: "random" | "passphrase";
  length: number;
  upper: boolean;
  lower: boolean;
  number: boolean;
  symbol: boolean;
  excludeAmbiguous: boolean;
  wordCount: number;
  separator: PassphraseSeparator;
  capitalize: boolean;
  includeNumber: boolean;
  bulkCount: 1 | 10 | 20 | 50;
}

export function generateEntries(config: GeneratorConfig, count: number): string[] {
  if (config.mode === "passphrase") {
    return Array.from({ length: count }, () => generatePassphrase(config));
  }
  const charsets = getCharsets(config.excludeAmbiguous);
  const selected = [
    config.upper && charsets.upper,
    config.lower && charsets.lower,
    config.number && charsets.number,
    config.symbol && charsets.symbol,
  ].filter((group): group is string => Boolean(group));
  if (!selected.length) return Array.from({ length: count }, () => "");
  return Array.from({ length: count }, () => generatePassword(config.length, selected));
}
