export type ByteMode = "utf8" | "euckr";

export interface TextMetrics {
  charsWithSpaces: number;
  charsWithoutSpaces: number;
  bytes: number;
  words: number;
  lines: number;
  manuscriptSheets: number;
}

export interface GoalProgress {
  percent: number;
  remaining: number;
  exceeded: boolean;
}

const UTF8_ENCODER = new TextEncoder();
const MANUSCRIPT_SHEET_CHARS = 200;

/**
 * Counts characters in UTF-16 code units so the spaced and unspaced counts use
 * one consistent basis (the unspaced count follows `input.replace(/\s/g, "").length`).
 */
export function countCharacters(text: string) {
  return { charsWithSpaces: text.length, charsWithoutSpaces: text.replace(/\s/g, "").length };
}

/**
 * UTF-8 uses TextEncoder (Hangul = 3 bytes). EUC-KR / 자소서·NEIS counts
 * ASCII and line breaks as 1 byte, Hangul·CJK·full-width as 2 bytes.
 * Non-BMP code points are approximated as one 2-byte non-ASCII unit.
 */
export function countBytes(text: string, mode: ByteMode): number {
  if (mode === "utf8") return UTF8_ENCODER.encode(text).length;
  let bytes = 0;
  for (const character of text) bytes += (character.codePointAt(0) ?? 0) <= 0x7f ? 1 : 2;
  return bytes;
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

export function countLines(text: string): number {
  if (!text) return 0;
  return text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n").length;
}

export function countManuscriptSheets(charsWithSpaces: number): number {
  return charsWithSpaces === 0 ? 0 : Math.round((charsWithSpaces / MANUSCRIPT_SHEET_CHARS) * 10) / 10;
}

export function computeTextMetrics(text: string, byteMode: ByteMode): TextMetrics {
  const { charsWithSpaces, charsWithoutSpaces } = countCharacters(text);
  return {
    charsWithSpaces,
    charsWithoutSpaces,
    bytes: countBytes(text, byteMode),
    words: countWords(text),
    lines: countLines(text),
    manuscriptSheets: countManuscriptSheets(charsWithSpaces),
  };
}

export function goalProgress(charsWithSpaces: number, goal: number | null): GoalProgress {
  if (!goal || goal <= 0) return { percent: 0, remaining: 0, exceeded: false };
  return {
    percent: Math.min(100, Math.round((charsWithSpaces / goal) * 100)),
    remaining: Math.max(0, goal - charsWithSpaces),
    exceeded: charsWithSpaces > goal,
  };
}
