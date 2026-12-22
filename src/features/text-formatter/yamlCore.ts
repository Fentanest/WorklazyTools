// Local, dependency-free YAML subset parser/formatter for the code formatter
// and table converter. Supports nested mappings/sequences, flow collections,
// quoted and block scalars, comments, and 1-based line/column errors.

export class YamlError extends Error {
  readonly line: number;
  readonly column: number;
  constructor(message: string, line: number, column: number) {
    super(message);
    this.name = "YamlError";
    this.line = line;
    this.column = column;
  }
}

interface RawLine {
  number: number;
  raw: string;
  indent: number;
  content: string;
  blank: boolean;
  hasComment: boolean;
}

function toLines(text: string): RawLine[] {
  const source = text.replace(/\r\n?/g, "\n").split("\n");
  return source.map((raw, index) => {
    let indent = 0;
    while (indent < raw.length && (raw[indent] === " " || raw[indent] === "\t")) {
      if (raw[indent] === "\t") {
        throw new YamlError("Tab indentation is not allowed in YAML.", index + 1, indent + 1);
      }
      indent += 1;
    }
    const rest = raw.slice(indent);
    const trimmedStart = rest.trimStart();
    if (trimmedStart === "") {
      return { number: index + 1, raw, indent, content: "", blank: true, hasComment: false };
    }
    if (trimmedStart.startsWith("#")) {
      return { number: index + 1, raw, indent, content: "", blank: true, hasComment: true };
    }
    const stripped = stripComment(rest);
    const content = stripped.content.trimEnd();
    return {
      number: index + 1,
      raw,
      indent,
      content,
      blank: content === "",
      hasComment: stripped.hasComment,
    };
  });
}

function stripComment(value: string): { content: string; hasComment: boolean } {
  let single = false;
  let double = false;
  let escaped = false;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (double) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') double = false;
      continue;
    }
    if (single) {
      if (ch === "'" && value[i + 1] === "'") { i += 1; continue; }
      if (ch === "'") single = false;
      continue;
    }
    if (ch === '"') { double = true; continue; }
    if (ch === "'") { single = true; continue; }
    if (ch === "#" && (i === 0 || /\s/.test(value[i - 1]))) {
      return { content: value.slice(0, i).trimEnd(), hasComment: true };
    }
  }
  return { content: value, hasComment: false };
}

function isDocStart(line: RawLine): boolean {
  return line.indent === 0 && (line.content === "---" || line.content.startsWith("--- "));
}

function isDocEnd(line: RawLine): boolean {
  return line.indent === 0 && line.content === "...";
}

function isDocMarker(line: RawLine): boolean {
  return isDocStart(line) || isDocEnd(line);
}

function setMappingProperty(target: Record<string, unknown>, key: string, value: unknown, line: number, column: number) {
  if (Object.prototype.hasOwnProperty.call(target, key)) {
    throw new YamlError(`Duplicate mapping key "${key}".`, line, column);
  }
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

function findMappingColon(value: string): number {
  let single = false;
  let double = false;
  let escaped = false;
  let depth = 0;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (double) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') double = false;
      continue;
    }
    if (single) {
      if (ch === "'" && value[i + 1] === "'") { i += 1; continue; }
      if (ch === "'") single = false;
      continue;
    }
    if (ch === '"') { double = true; continue; }
    if (ch === "'") { single = true; continue; }
    if (ch === "[" || ch === "{") { depth += 1; continue; }
    if (ch === "]" || ch === "}") { depth -= 1; continue; }
    if (ch === ":" && depth === 0 && (i === value.length - 1 || /\s/.test(value[i + 1]))) return i;
  }
  return -1;
}

function isBlockScalarIndicator(value: string): boolean {
  return /^[|>][+-]?\d*$/.test(value.trim());
}

interface FlowContext {
  text: string;
  pos: number;
  line: number;
  baseColumn: number;
}

class FlowParser {
  private ctx: FlowContext;
  constructor(text: string, line: number, column: number) {
    this.ctx = { text, pos: 0, line, baseColumn: column };
  }
  private fail(message: string): never {
    throw new YamlError(message, this.ctx.line, this.ctx.baseColumn + this.ctx.pos);
  }
  private ws() {
    while (this.ctx.pos < this.ctx.text.length && /\s/.test(this.ctx.text[this.ctx.pos])) this.ctx.pos += 1;
  }
  peek(): string | undefined { return this.ctx.text[this.ctx.pos]; }
  parseQuotedOnly(): string { return this.peek() === '"' ? this.parseDouble() : this.parseSingle(); }
  parseValue(): unknown {
    this.ws();
    const ch = this.peek();
    if (ch === undefined) this.fail("Unexpected end of flow value.");
    if (ch === "{") return this.parseMap();
    if (ch === "[") return this.parseSeq();
    if (ch === '"') return this.parseDouble();
    if (ch === "'") return this.parseSingle();
    const start = this.ctx.pos;
    while (this.ctx.pos < this.ctx.text.length && !/[,}\]]/.test(this.ctx.text[this.ctx.pos])) {
      if (this.ctx.text[this.ctx.pos] === ":" && /\s/.test(this.ctx.text[this.ctx.pos + 1] ?? " ")) break;
      this.ctx.pos += 1;
    }
    const raw = this.ctx.text.slice(start, this.ctx.pos).trim();
    if (!raw) this.fail("Expected a value in flow collection.");
    return parsePlainScalar(raw);
  }
  private parseKey(): string {
    this.ws();
    const ch = this.peek();
    if (ch === '"') return String(this.parseDouble());
    if (ch === "'") return String(this.parseSingle());
    const start = this.ctx.pos;
    while (this.ctx.pos < this.ctx.text.length && !/[:,}\]]/.test(this.ctx.text[this.ctx.pos])) this.ctx.pos += 1;
    const raw = this.ctx.text.slice(start, this.ctx.pos).trim();
    if (!raw) this.fail("Expected a mapping key.");
    return raw;
  }
  private parseMap(): Record<string, unknown> {
    this.ctx.pos += 1;
    const result: Record<string, unknown> = {};
    this.ws();
    if (this.peek() === "}") { this.ctx.pos += 1; return result; }
    for (;;) {
      this.ws();
      if (this.peek() === "}") { this.ctx.pos += 1; return result; }
      const keyPos = this.ctx.pos;
      const key = this.parseKey();
      this.ws();
      if (this.peek() !== ":") this.fail("Expected ':' in flow mapping.");
      this.ctx.pos += 1;
      this.ws();
      let value: unknown;
      if (this.peek() === "," || this.peek() === "}") value = null;
      else value = this.parseValue();
      setMappingProperty(result, key, value, this.ctx.line, this.ctx.baseColumn + keyPos);
      this.ws();
      const sep = this.peek();
      if (sep === ",") { this.ctx.pos += 1; continue; }
      if (sep === "}") { this.ctx.pos += 1; return result; }
      this.fail("Expected ',' or '}' in flow mapping.");
    }
  }
  private parseSeq(): unknown[] {
    this.ctx.pos += 1;
    const result: unknown[] = [];
    this.ws();
    if (this.peek() === "]") { this.ctx.pos += 1; return result; }
    for (;;) {
      this.ws();
      if (this.peek() === "]") { this.ctx.pos += 1; return result; }
      result.push(this.parseValue());
      this.ws();
      const sep = this.peek();
      if (sep === ",") { this.ctx.pos += 1; continue; }
      if (sep === "]") { this.ctx.pos += 1; return result; }
      this.fail("Expected ',' or ']' in flow sequence.");
    }
  }
  private parseDouble(): string {
    const start = this.ctx.pos;
    this.ctx.pos += 1;
    let out = "";
    while (this.ctx.pos < this.ctx.text.length) {
      const ch = this.ctx.text[this.ctx.pos++];
      if (ch === '"') return out;
      if (ch === "\\") {
        const esc = this.ctx.text[this.ctx.pos++];
        if (esc === undefined) this.fail("Unterminated escape sequence.");
        if (esc === "n") out += "\n";
        else if (esc === "r") out += "\r";
        else if (esc === "t") out += "\t";
        else if (esc === "b") out += "\b";
        else if (esc === "f") out += "\f";
        else if (esc === "/") out += "/";
        else if (esc === '"') out += '"';
        else if (esc === "\\") out += "\\";
        else if (esc === "u") {
          const hex = this.ctx.text.slice(this.ctx.pos, this.ctx.pos + 4);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.fail("Invalid unicode escape.");
          out += String.fromCharCode(Number.parseInt(hex, 16));
          this.ctx.pos += 4;
        } else this.fail(`Unsupported escape sequence \\${esc}.`);
      } else out += ch;
    }
    this.ctx.pos = start;
    this.fail("Unterminated double-quoted string.");
  }
  private parseSingle(): string {
    this.ctx.pos += 1;
    let out = "";
    while (this.ctx.pos < this.ctx.text.length) {
      const ch = this.ctx.text[this.ctx.pos++];
      if (ch === "'") {
        if (this.ctx.text[this.ctx.pos] === "'") { out += "'"; this.ctx.pos += 1; continue; }
        return out;
      }
      out += ch;
    }
    this.fail("Unterminated single-quoted string.");
  }
  done() {
    this.ws();
    if (this.ctx.pos !== this.ctx.text.length) this.fail("Unexpected characters after value.");
  }
}

function parsePlainScalar(raw: string): string | number | boolean | null {
  const value = raw.trim();
  if (value === "" || value === "~" || /^null$/i.test(value)) return null;
  if (/^(true|false)$/i.test(value)) return value.toLowerCase() === "true";
  if (/^[+-]?0x[0-9a-fA-F]+$/.test(value)) return Number.parseInt(value, 16);
  if (/^[+-]?(?:(?:0|[1-9]\d*)(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) return Number(value);
  return value;
}

class Parser {
  private lines: RawLine[];
  private index = 0;
  private hasComments = false;
  constructor(text: string) {
    this.lines = toLines(text);
  }
  parseDocumentsWithMeta(): { documents: Array<{ value: unknown; line: number; column: number }>; hasComments: boolean } {
    const documents: Array<{ value: unknown; line: number; column: number }> = [];
    let pendingStart: RawLine | null = null;
    for (;;) {
      const line = this.peek();
      if (!line) {
        if (pendingStart) {
          documents.push({ value: null, line: pendingStart.number, column: 1 });
        }
        break;
      }
      if (isDocEnd(line)) {
        if (pendingStart) {
          documents.push({ value: null, line: pendingStart.number, column: 1 });
          pendingStart = null;
        }
        this.consume(line);
        continue;
      }
      if (isDocStart(line)) {
        if (pendingStart) {
          documents.push({ value: null, line: pendingStart.number, column: 1 });
          pendingStart = null;
        }
        this.consume(line);
        const rest = line.content.slice(3).trim();
        if (rest) {
          const value = this.parseInlineDocValue(rest, line, 5);
          documents.push({ value, line: line.number, column: 1 });
          continue;
        }
        pendingStart = line;
        continue;
      }
      const docLine = pendingStart ? pendingStart.number : line.number;
      const docCol = pendingStart ? 1 : line.indent + 1;
      pendingStart = null;
      const value = this.parseBlock(line.indent);
      documents.push({ value: value === undefined ? null : value, line: docLine, column: docCol });
      const after = this.peek();
      if (after && !isDocMarker(after)) {
        throw new YamlError("Unexpected content after document.", after.number, after.indent + 1);
      }
    }
    return { documents, hasComments: this.hasComments };
  }
  private consume(line: RawLine) {
    if (line.hasComment) this.hasComments = true;
    this.index += 1;
  }
  private parseInlineDocValue(rest: string, line: RawLine, column: number): unknown {
    if (rest.startsWith("{") || rest.startsWith("[")) {
      const flowText = this.gatherFlow(rest, line);
      return this.parseFlow(line, flowText, column);
    }
    if (isBlockScalarIndicator(rest)) {
      return this.parseBlockScalar(0, rest);
    }
    return this.parseQuotedOrScalar(rest, line.number, column);
  }
  private peek(): RawLine | undefined {
    while (this.index < this.lines.length) {
      const line = this.lines[this.index];
      if (line.blank) {
        if (line.hasComment) this.hasComments = true;
        this.index += 1;
        continue;
      }
      return line;
    }
    return undefined;
  }
  private parseBlock(indent: number): unknown {
    const line = this.peek();
    if (!line || isDocMarker(line)) return null;
    if (line.indent < indent) return null;
    if (line.indent > indent) throw new YamlError("Unexpected indentation.", line.number, line.indent + 1);
    if (line.content === "-" || line.content.startsWith("- ")) return this.parseSequence(indent);
    if (findMappingColon(line.content) >= 0) return this.parseMapping(indent);
    if (line.content.startsWith("{") || line.content.startsWith("[")) {
      this.consume(line);
      const flowText = this.gatherFlow(line.content, line);
      return this.parseFlow(line, flowText, line.indent + 1);
    }
    if (line.content.startsWith('"') || line.content.startsWith("'")) {
      this.consume(line);
      return this.parseQuoted(line.content, line.number, line.indent + 1);
    }
    if (isBlockScalarIndicator(line.content)) {
      this.consume(line);
      return this.parseBlockScalar(indent, line.content);
    }
    this.consume(line);
    return parsePlainScalar(line.content);
  }
  private parseMapping(indent: number, initial?: { line: RawLine; rest: string; colon: number }, seed?: { key: string; value: unknown }): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    if (seed) setMappingProperty(result, seed.key, seed.value, 1, 1);
    if (initial) {
      this.assignPair(result, initial.line, initial.rest, initial.colon, indent);
    }
    for (;;) {
      const line = this.peek();
      if (!line || isDocMarker(line) || line.indent < indent) break;
      if (line.indent > indent) throw new YamlError("Unexpected indentation in mapping.", line.number, line.indent + 1);
      if (line.content === "-" || line.content.startsWith("- ")) break;
      const colon = findMappingColon(line.content);
      if (colon < 0) throw new YamlError("Expected a 'key: value' mapping entry.", line.number, line.indent + 1);
      this.consume(line);
      this.assignPair(result, line, line.content, colon, indent);
    }
    return result;
  }
  private assignPair(result: Record<string, unknown>, line: RawLine, content: string, colon: number, indent: number, keyColumn = line.indent + 1) {
    const keyRaw = content.slice(0, colon).trim();
    if (!keyRaw) throw new YamlError("Mapping key is empty.", line.number, keyColumn);
    const key = this.keyText(keyRaw, line.number, keyColumn);
    const rest = content.slice(colon + 1).trim();
    let value: unknown;
    if (rest === "") {
      const next = this.peek();
      if (next && !isDocMarker(next) && next.indent > indent) value = this.parseBlock(next.indent);
      else if (next && !isDocMarker(next) && next.indent === indent && (next.content === "-" || next.content.startsWith("- "))) value = this.parseSequence(indent);
      else value = null;
    } else if (isBlockScalarIndicator(rest)) {
      value = this.parseBlockScalar(indent, rest);
    } else if (rest.startsWith("{") || rest.startsWith("[")) {
      const flowText = this.gatherFlow(rest, line);
      value = this.parseFlow(line, flowText, keyColumn + colon + 1);
    } else {
      value = this.parseQuotedOrScalar(rest, line.number, keyColumn + colon + 1);
    }
    setMappingProperty(result, key, value, line.number, keyColumn);
  }
  private keyText(raw: string, line: number, column: number): string {
    if (raw.startsWith('"') || raw.startsWith("'")) return this.parseQuoted(raw, line, column);
    return raw;
  }
  private parseSequence(indent: number): unknown[] {
    const result: unknown[] = [];
    for (;;) {
      const line = this.peek();
      if (!line || isDocMarker(line) || line.indent < indent) break;
      if (line.indent > indent) throw new YamlError("Unexpected indentation in sequence.", line.number, line.indent + 1);
      if (!(line.content === "-" || line.content.startsWith("- "))) break;
      this.consume(line);
      const afterDash = line.content === "-" ? "" : line.content.slice(1);
      const trimmed = afterDash.trim();
      if (trimmed === "") {
        const next = this.peek();
        if (next && !isDocMarker(next) && next.indent > indent) result.push(this.parseBlock(next.indent));
        else result.push(null);
        continue;
      }
      const offset = afterDash.length - afterDash.trimStart().length;
      const itemIndent = indent + 1 + offset;
      if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
        const flowText = this.gatherFlow(trimmed, line);
        result.push(this.parseFlow(line, flowText, itemIndent + 1));
        continue;
      }
      if (isBlockScalarIndicator(trimmed)) {
        result.push(this.parseBlockScalar(indent, trimmed));
        continue;
      }
      const colon = findMappingColon(trimmed);
      if (colon >= 0) {
        const item: Record<string, unknown> = {};
        this.assignPair(item, line, trimmed, colon, itemIndent, itemIndent + 1);
        for (;;) {
          const next = this.peek();
          if (!next || isDocMarker(next) || next.indent < itemIndent) break;
          if (next.indent > itemIndent) throw new YamlError("Unexpected indentation in sequence mapping.", next.number, next.indent + 1);
          if (next.content === "-" || next.content.startsWith("- ")) break;
          const nextColon = findMappingColon(next.content);
          if (nextColon < 0) throw new YamlError("Expected a 'key: value' mapping entry.", next.number, next.indent + 1);
          this.consume(next);
          this.assignPair(item, next, next.content, nextColon, itemIndent);
        }
        result.push(item);
        continue;
      }
      result.push(this.parseQuotedOrScalar(trimmed, line.number, itemIndent + 1));
    }
    return result;
  }
  private gatherFlow(first: string, line: RawLine): string {
    let text = first;
    for (;;) {
      const balance = flowBalance(text);
      if (balance === 0) return text;
      if (balance < 0) throw new YamlError("Unexpected closing bracket in flow collection.", line.number, line.indent + 1);
      if (this.index >= this.lines.length) throw new YamlError("Unterminated flow collection.", line.number, line.indent + 1);
      const next = this.lines[this.index];
      if (isDocMarker(next)) throw new YamlError("Unterminated flow collection.", line.number, line.indent + 1);
      this.consume(next);
      text += ` ${next.content}`;
    }
  }
  private parseFlow(line: RawLine, text: string, column: number): unknown {
    const parser = new FlowParser(text, line.number, column);
    const value = parser.parseValue();
    parser.done();
    return value;
  }
  private parseQuotedOrScalar(raw: string, line: number, column: number): unknown {
    if (raw.startsWith('"') || raw.startsWith("'")) return this.parseQuoted(raw, line, column);
    if (/^[&*!]/.test(raw)) throw new YamlError("Anchors, aliases and tags are not supported.", line, column);
    return parsePlainScalar(raw);
  }
  private parseQuoted(raw: string, line: number, column: number): string {
    const parser = new FlowParser(raw, line, column);
    const value = parser.parseQuotedOnly();
    parser.done();
    return value;
  }
  private parseBlockScalar(parentIndent: number, indicator: string): string {
    const folded = indicator.startsWith(">");
    const chomp = indicator.includes("-") ? "strip" : indicator.includes("+") ? "keep" : "clip";
    const collected: RawLine[] = [];
    let contentIndent: number | null = null;
    while (this.index < this.lines.length) {
      const line = this.lines[this.index];
      if (line.raw.trim() === "") {
        collected.push(line);
        this.index += 1;
        continue;
      }
      const rawIndent = line.raw.length - line.raw.trimStart().length;
      if (rawIndent <= parentIndent) break;
      if (contentIndent === null) contentIndent = rawIndent;
      if (rawIndent < contentIndent) break;
      collected.push(line);
      this.index += 1;
    }
    if (contentIndent === null) return "";
    const values = collected.map((line) => line.raw.trim() === "" ? "" : line.raw.slice(contentIndent));
    let trailingBlank = 0;
    while (values.length && values[values.length - 1] === "") { values.pop(); trailingBlank += 1; }
    let body: string;
    if (folded) {
      const parts: string[] = [];
      for (const value of values) {
        if (value === "") parts.push("\n");
        else {
          if (parts.length && !parts[parts.length - 1].endsWith("\n")) parts.push(" ");
          parts.push(value);
        }
      }
      body = parts.join("");
    } else {
      body = values.join("\n");
    }
    if (chomp === "strip") return body;
    if (chomp === "keep") return body + "\n".repeat(values.length ? 1 + trailingBlank : trailingBlank);
    return body ? `${body}\n` : "";
  }
}

function flowBalance(text: string): number {
  let single = false;
  let double = false;
  let escaped = false;
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (double) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') double = false;
      continue;
    }
    if (single) {
      if (ch === "'" && text[i + 1] === "'") { i += 1; continue; }
      if (ch === "'") single = false;
      continue;
    }
    if (ch === '"') double = true;
    else if (ch === "'") single = true;
    else if (ch === "[" || ch === "{") depth += 1;
    else if (ch === "]" || ch === "}") depth -= 1;
  }
  return depth;
}

export function parseYamlDocuments(text: string): unknown[] {
  if (typeof text !== "string") throw new YamlError("YAML input must be text.", 1, 1);
  const { documents } = new Parser(text).parseDocumentsWithMeta();
  return documents.length ? documents.map((doc) => doc.value) : [null];
}

export function parseYaml(text: string): unknown {
  if (typeof text !== "string") throw new YamlError("YAML input must be text.", 1, 1);
  const { documents } = new Parser(text).parseDocumentsWithMeta();
  if (documents.length === 0) return null;
  if (documents.length > 1) {
    throw new YamlError("Multiple YAML documents (---) are not supported as a single document.", documents[1].line, documents[1].column);
  }
  return documents[0].value;
}

export function containsYamlComments(text: string): boolean {
  if (typeof text !== "string") return false;
  return new Parser(text).parseDocumentsWithMeta().hasComments;
}

function needsYamlQuote(value: string): boolean {
  if (value === "") return true;
  if (/^\s|\s$/.test(value)) return true;
  if (/[\r\n\t]/.test(value)) return true;
  if (/^(?:~|null|true|false|yes|no|on|off|y|n|[+-]?\.inf|\.nan)$/i.test(value)) return true;
  if (/^[+-]?0[xXoObB][0-9a-fA-F_]+$/.test(value)) return true;
  if (/^[+-]?0\d+$/.test(value)) return true;
  if (/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) return true;
  if (value === "---" || value === "...") return true;
  if (/^[!&*|>'%@`{}[\],#?:-]/.test(value)) return true;
  if (value.includes(": ") || value.includes(" #")) return true;
  if (value.endsWith(":")) return true;
  return false;
}

function yamlString(value: string): string {
  return needsYamlQuote(value) ? JSON.stringify(value) : value;
}

function emitBlock(value: unknown, level: number, indent: number): string {
  const pad = " ".repeat(level * indent);
  const childPad = " ".repeat((level + 1) * indent);
  if (value === null || value === undefined) return `${pad}null`;
  if (typeof value === "boolean" || typeof value === "number") return `${pad}${String(value)}`;
  if (typeof value === "string") return `${pad}${yamlString(value)}`;
  if (Array.isArray(value)) {
    if (!value.length) return `${pad}[]`;
    return value.map((item) => {
      if (item === null || item === undefined || typeof item !== "object") return `${pad}- ${emitBlock(item, 0, indent)}`;
      if (Array.isArray(item)) {
        if (!item.length) return `${pad}- []`;
        return `${pad}-\n${emitBlock(item, level + 1, indent)}`;
      }
      const record = item as Record<string, unknown>;
      if (!Object.keys(record).length) return `${pad}- {}`;
      return `${pad}-\n${emitBlock(record, level + 1, indent)}`;
    }).join("\n");
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (!keys.length) return `${pad}{}`;
  return keys.map((key) => {
    const item = record[key];
    const keyText = yamlString(key);
    if (item === null || item === undefined || typeof item !== "object") return `${pad}${keyText}: ${emitBlock(item, 0, indent)}`;
    if (Array.isArray(item)) {
      if (!item.length) return `${pad}${keyText}: []`;
      return `${pad}${keyText}:\n${emitBlock(item, level + 1, indent)}`;
    }
    if (!Object.keys(item as Record<string, unknown>).length) return `${pad}${keyText}: {}`;
    return `${pad}${keyText}:\n${emitBlock(item, level + 1, indent)}`;
  }).join("\n");
}

function emitFlow(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  if (typeof value === "string") return yamlString(value);
  if (Array.isArray(value)) return `[${value.map(emitFlow).join(", ")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.entries(record).map(([key, item]) => `${yamlString(key)}: ${emitFlow(item)}`).join(", ")}}`;
}

export function stringifyYaml(value: unknown, indent = 2): string {
  return `${emitBlock(value, 0, indent)}\n`;
}

export function stringifyFlowYaml(value: unknown): string {
  return `${emitFlow(value)}\n`;
}

export function formatYamlWithMeta(text: string, mode: "pretty" | "minify", indent = 2): { result: string; hasComments: boolean; documentCount: number } {
  if (typeof text !== "string") throw new YamlError("YAML input must be text.", 1, 1);
  const { documents, hasComments } = new Parser(text).parseDocumentsWithMeta();
  const values = documents.length ? documents.map((doc) => doc.value) : [null];
  const result = values.map((doc) => mode === "pretty" ? stringifyYaml(doc, indent) : stringifyFlowYaml(doc)).join("---\n");
  return { result, hasComments, documentCount: values.length };
}

export function formatYaml(text: string, mode: "pretty" | "minify", indent = 2): string {
  return formatYamlWithMeta(text, mode, indent).result;
}
