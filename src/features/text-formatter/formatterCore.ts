import { XMLBuilder, XMLParser, XMLValidator } from "fast-xml-parser";

import { formatYamlWithMeta, YamlError } from "./yamlCore.ts";

export class FormatterError extends Error {
  readonly line?: number;
  readonly column?: number;
  constructor(message: string, line?: number, column?: number) {
    super(message);
    this.name = "FormatterError";
    this.line = line;
    this.column = column;
  }
}

const XML_VALUE_OPTIONS = {
  ignoreAttributes: false,
  preserveOrder: true,
  commentPropName: "#comment",
  cdataPropName: "#cdata",
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
} as const;

export function formatXml(text: string, mode: "pretty" | "minify", indent: number, korean: boolean) {
  const validation = XMLValidator.validate(text, { allowBooleanAttributes: true });
  if (validation !== true) {
    const message = korean
      ? `XML ${validation.err.line}행 ${validation.err.col}열: ${validation.err.msg}`
      : `XML line ${validation.err.line}, column ${validation.err.col}: ${validation.err.msg}`;
    throw new FormatterError(message, validation.err.line, validation.err.col);
  }

  const parser = new XMLParser(XML_VALUE_OPTIONS);
  const builder = new XMLBuilder({
    ...XML_VALUE_OPTIONS,
    format: mode === "pretty",
    indentBy: " ".repeat(indent),
    suppressEmptyNode: false,
  });
  return builder.build(parser.parse(text));
}

export function collapseSql(value: string, backslashEscapes: boolean) {
  let output = "";
  let quote = "";
  let pendingSpace = false;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (quote) {
      output += char;
      if (char === quote && value[index + 1] === quote) { output += value[++index]; continue; }
      if (char === quote && (!backslashEscapes || value[index - 1] !== "\\")) quote = "";
      continue;
    }
    if ((char === "-" && value[index + 1] === "-") || char === "#") {
      const start = char === "#" ? index + 1 : index + 2;
      const end = value.indexOf("\n", start);
      const comment = value.slice(start, end < 0 ? value.length : end).trim().replaceAll("*/", "* /");
      if (pendingSpace && output) output += " ";
      output += `/* ${comment} */`;
      pendingSpace = true;
      index = end < 0 ? value.length : end;
      continue;
    }
    if (char === "'" || char === '"' || char === "`") { if (pendingSpace && output) output += " "; pendingSpace = false; quote = char; output += char; continue; }
    if (/\s/.test(char)) { pendingSpace = true; continue; }
    if (pendingSpace && output && !/[,(]/.test(char) && !/[.(]$/.test(output)) output += " ";
    pendingSpace = false;
    output += char;
  }
  return output.trim();
}

export function containsUnsafeJsonInteger(text: string) {
  let quote = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quote = false;
      continue;
    }
    if (char === '"') { quote = true; continue; }
    if (char === "-" || /\d/.test(char)) {
      const match = text.slice(index).match(/^-?\d+(?![.eE\d])/);
      if (!match) continue;
      const integer = match[0];
      try { if (BigInt(integer) > BigInt(Number.MAX_SAFE_INTEGER) || BigInt(integer) < BigInt(Number.MIN_SAFE_INTEGER)) return true; }
      catch { /* JSON.parse reports syntax errors. */ }
      index += integer.length - 1;
    }
  }
  return false;
}

function lineColumnFromOffset(text: string, offset: number) {
  const index = Math.max(0, Math.min(offset, text.length));
  const before = text.slice(0, index);
  const lines = before.split("\n");
  return { line: lines.length, column: (lines[lines.length - 1]?.length ?? 0) + 1 };
}

export function jsonErrorPosition(text: string, error: unknown): { line?: number; column?: number } {
  const message = error instanceof Error ? error.message : String(error);
  const lineColumn = message.match(/line\s+(\d+)\s+column\s+(\d+)/i);
  if (lineColumn) return { line: Number(lineColumn[1]), column: Number(lineColumn[2]) };
  const position = message.match(/position\s+(\d+)/i);
  if (position) return lineColumnFromOffset(text, Number(position[1]));
  const token = message.match(/Unexpected token ['"](.)['"]/);
  if (token) {
    const index = text.indexOf(token[1]);
    if (index >= 0) return lineColumnFromOffset(text, index);
  }
  return {};
}

export function formatJsonText(text: string, mode: "pretty" | "minify", indent: number, korean: boolean): { result: string; warning: string } {
  let value: unknown;
  try { value = JSON.parse(text); }
  catch (error) {
    const position = jsonErrorPosition(text, error);
    const location = position.line ? (korean ? ` (${position.line}행 ${position.column}열)` : ` (line ${position.line}, column ${position.column})`) : "";
    const raw = error instanceof Error ? error.message : String(error);
    throw new FormatterError(`${raw}${location}`, position.line, position.column);
  }
  const warning = containsUnsafeJsonInteger(text)
    ? korean
      ? "JavaScript가 정확히 표현할 수 없는 큰 정수가 있습니다. 숫자를 문자열로 감싸지 않으면 값이 반올림될 수 있습니다."
      : "This JSON contains an integer JavaScript cannot represent exactly. Wrap it in quotes to prevent rounding."
    : "";
  return { result: JSON.stringify(value, null, mode === "pretty" ? indent : 0), warning };
}

export function formatYamlText(text: string, mode: "pretty" | "minify", indent: number, korean: boolean): { result: string; warning: string } {
  try {
    const formatted = formatYamlWithMeta(text, mode, indent);
    const warning = formatted.hasComments
      ? korean
        ? "입력 YAML의 주석(#)은 포맷 과정에서 보존되지 않습니다. 주석이 필요하면 원본을 따로 보관하세요."
        : "Comments (#) in the input YAML are not preserved during formatting. Keep the original if you need the comments."
      : "";
    return { result: formatted.result, warning };
  } catch (error) {
    if (error instanceof YamlError) {
      const message = korean
        ? `YAML ${error.line}행 ${error.column}열: ${error.message}`
        : `YAML line ${error.line}, column ${error.column}: ${error.message}`;
      throw new FormatterError(message, error.line, error.column);
    }
    throw error;
  }
}

export function sqlErrorPosition(error: unknown): { line?: number; column?: number } {
  const message = error instanceof Error ? error.message : String(error);
  const match = message.match(/line\s+(\d+)(?:\s*(?:,|and)?\s*column\s*(\d+))?/i);
  if (!match) return {};
  return { line: Number(match[1]), column: match[2] ? Number(match[2]) : 1 };
}

export function sortJsonKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJsonKeysDeep);
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort((a, b) => a.localeCompare(b, "en"))) {
      Object.defineProperty(sorted, key, {
        value: sortJsonKeysDeep(record[key]),
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    return sorted;
  }
  return value;
}

export function escapeJsonString(text: string): string {
  return JSON.stringify(text);
}

export function unescapeJsonString(text: string): string {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "string") return parsed;
  } catch { /* fall through to decoding escape sequences inside larger text */ }
  let changed = false;
  const decoded = text.replace(/\\(["\\/bfnrt]|u[0-9a-fA-F]{4})/g, (match, sequence: string) => {
    changed = true;
    if (sequence === "n") return "\n";
    if (sequence === "r") return "\r";
    if (sequence === "t") return "\t";
    if (sequence === "b") return "\b";
    if (sequence === "f") return "\f";
    if (sequence === "u") return String.fromCharCode(Number.parseInt(sequence.slice(1), 16));
    return sequence;
  });
  return changed ? decoded : text;
}
