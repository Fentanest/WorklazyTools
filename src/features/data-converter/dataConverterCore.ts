import Papa from "papaparse";

import { parseYaml, stringifyYaml, YamlError } from "../text-formatter/yamlCore.ts";

export type TableInputFormat = "csv" | "tsv" | "json" | "jsonl" | "html" | "markdown" | "yaml";
export type TableOutputFormat = "csv" | "tsv" | "json" | "jsonl" | "html" | "markdown" | "yaml" | "sql" | "xlsx";
export type MarkdownAlign = "left" | "center" | "right";
export type SqlDialect = "postgresql" | "mysql" | "sqlite";

export interface CsvTableData {
  headers: string[];
  rows: string[][];
  warnings: string[];
}
export type TableData = CsvTableData;

export interface ParseTableOptions {
  korean?: boolean;
  flatten?: boolean;
}
export interface SerializeTableOptions {
  align?: MarkdownAlign;
  sqlTable?: string;
  sqlDialect?: SqlDialect;
}

export function detectTabDelimited(text: string): boolean {
  let start = 0;
  while (start < text.length) {
    let end = text.indexOf("\n", start);
    if (end < 0) end = text.length;
    const line = text.slice(start, end);
    if (line.trim() !== "") return line.includes("\t");
    start = end + 1;
  }
  return false;
}

export function parseCsvStream(text: string, korean: boolean, delimiter = ",") {
  return new Promise<CsvTableData>((resolve, reject) => {
    const records: Record<string, string>[] = [];
    const warnings: string[] = [];
    let headers: string[] = [];
    let aborted = false;
    Papa.parse<Record<string, string>>(text, {
      header: true,
      skipEmptyLines: "greedy",
      chunkSize: 256 * 1024,
      delimiter,
      transformHeader: (header, index) => header.trim() || `${korean ? "열" : "Column "}${index + 1}`,
      chunk: (results: Papa.ParseResult<Record<string, string>>, parser: Papa.Parser) => {
        const fatal = results.errors.find((error) => error.type !== "FieldMismatch");
        const mismatchCount = results.errors.filter((error) => error.type === "FieldMismatch").length;
        if (mismatchCount) warnings.push(korean ? `${mismatchCount}개 행의 열 개수가 헤더와 달라 빈 값을 보완하거나 남는 값을 제외했습니다.` : `${mismatchCount} rows had a different column count; missing values were filled and extras were omitted.`);
        if (fatal) {
          aborted = true;
          reject(new Error(`${fatal.row !== undefined ? `${korean ? `${fatal.row + 1}행` : `Row ${fatal.row + 1}`}: ` : ""}${fatal.message}`));
          parser.abort();
          return;
        }
        headers = results.meta.fields ?? headers;
        records.push(...results.data);
      },
      complete: () => {
        if (aborted) return;
        resolve({ headers, rows: records.map((row) => headers.map((header) => row[header] ?? "")), warnings });
      },
      error: (error: Error) => reject(error),
    });
  });
}

export async function parseTable(format: TableInputFormat, text: string, options: ParseTableOptions = {}): Promise<TableData> {
  const korean = options.korean !== false;
  if (format === "csv") return parseCsvStream(text, korean, ",");
  if (format === "tsv") return parseCsvStream(text, korean, "\t");
  if (format === "json") return parseJsonTable(text, korean, Boolean(options.flatten));
  if (format === "jsonl") return parseJsonLinesTable(text, korean, Boolean(options.flatten));
  if (format === "html") return parseHtmlTable(text, korean);
  if (format === "markdown") return parseMarkdownTable(text, korean);
  if (format === "yaml") {
    let value: unknown;
    try { value = parseYaml(text); }
    catch (error) {
      if (error instanceof YamlError) {
        const prefix = korean ? `YAML ${error.line}행 ${error.column}열: ` : `YAML line ${error.line}, column ${error.column}: `;
        throw new Error(`${prefix}${error.message}`);
      }
      throw new Error(error instanceof Error ? error.message : String(error));
    }
    return tableFromValue(value, korean, Boolean(options.flatten));
  }
  throw new Error(korean ? "지원하지 않는 입력 형식입니다." : "Unsupported input format.");
}

export function flattenObject(value: Record<string, unknown>, prefix = "", output: Record<string, unknown> = {}): Record<string, unknown> {
  for (const [key, item] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (item !== null && typeof item === "object" && !Array.isArray(item) && !(item instanceof Date)) {
      const child = item as Record<string, unknown>;
      if (Object.keys(child).length === 0) output[path] = "";
      else flattenObject(child, path, output);
    } else output[path] = item;
  }
  return output;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function tableFromRecords(records: Record<string, unknown>[], korean: boolean, flatten: boolean): TableData {
  const prepared = records.map((record) => flatten ? flattenObject(record) : record);
  const headers: string[] = [];
  const seen = new Set<string>();
  for (const record of prepared) {
    for (const key of Object.keys(record)) {
      if (!seen.has(key)) { seen.add(key); headers.push(key); }
    }
  }
  return { headers, rows: prepared.map((record) => headers.map((header) => cellText(record[header]))), warnings: [] };
}

function tableFromArrayRows(rows: unknown[][], korean: boolean): TableData {
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  const headers = Array.from({ length: width }, (_, index) => `${korean ? "열" : "Column "}${index + 1}`);
  return { headers, rows: rows.map((row) => headers.map((_, index) => cellText(row[index]))), warnings: [] };
}

function tableFromValue(value: unknown, korean: boolean, flatten: boolean): TableData {
  if (isRecord(value)) return tableFromRecords([value], korean, flatten);
  if (!Array.isArray(value)) throw new Error(korean ? "JSON 또는 YAML 최상위 값은 객체 또는 배열이어야 합니다." : "The top-level JSON or YAML value must be an object or an array.");
  if (value.length === 0) return { headers: [], rows: [], warnings: [] };
  if (value.every((item) => Array.isArray(item))) return tableFromArrayRows(value as unknown[][], korean);
  if (value.every(isRecord)) return tableFromRecords(value as Record<string, unknown>[], korean, flatten);
  if (value.every((item) => item === null || typeof item !== "object")) {
    return { headers: [korean ? "값" : "value"], rows: value.map((item) => [cellText(item)]), warnings: [] };
  }
  throw new Error(korean ? "배열의 모든 행이 같은 형태(객체 또는 배열)여야 합니다." : "All rows in the array must share the same shape (objects or arrays).");
}

function jsonErrorLineColumn(text: string, message: string): { line?: number; column?: number } {
  const position = message.match(/position\s+(\d+)/i);
  if (!position) return {};
  const index = Math.min(Number(position[1]), text.length);
  const before = text.slice(0, index);
  const lines = before.split("\n");
  return { line: lines.length, column: (lines[lines.length - 1]?.length ?? 0) + 1 };
}

function parseJsonTable(text: string, korean: boolean, flatten: boolean): TableData {
  let value: unknown;
  try { value = JSON.parse(text); }
  catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const location = jsonErrorLineColumn(text, message);
    const suffix = location.line ? (korean ? ` (${location.line}행 ${location.column}열)` : ` (line ${location.line}, column ${location.column})`) : "";
    throw new Error(korean ? `JSON 문법 오류: ${message}${suffix}` : `JSON syntax error: ${message}${suffix}`);
  }
  return tableFromValue(value, korean, flatten);
}

function parseJsonLinesTable(text: string, korean: boolean, flatten: boolean): TableData {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const values: unknown[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line) continue;
    try { values.push(JSON.parse(line)); }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(korean ? `JSONL ${index + 1}행 문법 오류: ${message}` : `JSONL syntax error on line ${index + 1}: ${message}`);
    }
  }
  if (!values.length) throw new Error(korean ? "JSONL에 읽을 행이 없습니다." : "The JSONL input has no rows.");
  return tableFromValue(values, korean, flatten);
}

function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (match, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower === "amp") return "&";
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "quot") return '"';
    if (lower === "apos") return "'";
    if (lower === "nbsp") return " ";
    if (lower.startsWith("#x")) return String.fromCodePoint(Number.parseInt(lower.slice(2), 16));
    if (lower.startsWith("#")) return String.fromCodePoint(Number.parseInt(lower.slice(1), 10));
    return match;
  });
}

interface ParsedCell { text: string; colspan: number; rowspan: number; header: boolean; }

function parseHtmlCellAttributes(attributes: string): { colspan: number; rowspan: number } {
  const read = (name: string) => {
    const match = attributes.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
    const raw = match?.[1] ?? match?.[2] ?? match?.[3] ?? "1";
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 1000) : 1;
  };
  return { colspan: read("colspan"), rowspan: read("rowspan") };
}

function findTagEnd(text: string, start: number): number {
  let quote = "";
  for (let index = start; index < text.length; index += 1) {
    const ch = text[index];
    if (quote) { if (ch === quote) quote = ""; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === ">") return index;
  }
  return -1;
}

function parseHtmlTable(text: string, korean: boolean): TableData {
  let index = 0;
  let tableDepth = 0;
  let inCell = false;
  let cellHeader = false;
  let cellColspan = 1;
  let cellRowspan = 1;
  let cellBuffer = "";
  const rawRows: ParsedCell[][] = [];
  let currentRow: ParsedCell[] | null = null;
  let found = false;

  const finishCell = () => {
    if (!inCell) return;
    const normalized = decodeHtmlEntities(cellBuffer)
      .replace(/\u00a0/g, " ")
      .split("\n")
      .map((line) => line.replace(/[\t ]+/g, " ").trim())
      .join("\n")
      .trim();
    if (currentRow) currentRow.push({ text: normalized, colspan: cellColspan, rowspan: cellRowspan, header: cellHeader });
    inCell = false;
    cellBuffer = "";
  };
  const finishRow = () => {
    finishCell();
    if (currentRow && (currentRow.length > 0 || rawRows.length === 0)) rawRows.push(currentRow);
    currentRow = null;
  };

  while (index < text.length) {
    const nextTag = text.indexOf("<", index);
    if (nextTag < 0) {
      if (inCell) cellBuffer += text.slice(index);
      break;
    }
    if (inCell && nextTag > index) cellBuffer += text.slice(index, nextTag);
    if (text.startsWith("<!--", nextTag)) {
      const end = text.indexOf("-->", nextTag + 4);
      index = end < 0 ? text.length : end + 3;
      continue;
    }
    if (text[nextTag + 1] === "!" || text[nextTag + 1] === "?") {
      const end = findTagEnd(text, nextTag + 2);
      index = end < 0 ? text.length : end + 1;
      continue;
    }
    const tagEnd = findTagEnd(text, nextTag + 2);
    if (tagEnd < 0) {
      if (inCell) cellBuffer += text.slice(nextTag);
      break;
    }
    const rawTag = text.slice(nextTag + 1, tagEnd);
    const closing = rawTag.trimStart().startsWith("/");
    const body = closing ? rawTag.trimStart().slice(1).trimStart() : rawTag.trimStart();
    const nameMatch = body.match(/^([a-zA-Z][a-zA-Z0-9:-]*)/);
    const tag = nameMatch ? nameMatch[1].toLowerCase() : "";
    const attributes = nameMatch ? body.slice(nameMatch[1].length) : "";
    const selfClosing = /\/\s*$/.test(rawTag);
    index = tagEnd + 1;

    if (tag === "script" || tag === "style") {
      if (!closing && !selfClosing) {
        const close = new RegExp(`</\\s*${tag}\\s*>`, "i");
        const rest = text.slice(index);
        const match = close.exec(rest);
        index = match ? index + match.index + match[0].length : text.length;
      }
      continue;
    }
    if (tag === "table") {
      if (!closing) {
        if (!found) { tableDepth = 1; found = true; }
        else tableDepth += 1;
      } else if (found) {
        tableDepth -= 1;
        if (tableDepth <= 0) { finishRow(); break; }
      }
      continue;
    }
    if (tableDepth !== 1) continue;
    if (tag === "tr") {
      if (!closing) { finishRow(); currentRow = []; }
      else finishRow();
      continue;
    }
    if (tag === "td" || tag === "th") {
      if (!closing) {
        finishCell();
        if (!currentRow) currentRow = [];
        inCell = true;
        cellHeader = tag === "th";
        const parsed = parseHtmlCellAttributes(attributes);
        cellColspan = parsed.colspan;
        cellRowspan = parsed.rowspan;
        cellBuffer = "";
      } else finishCell();
      continue;
    }
    if (tag === "br" && inCell) { cellBuffer += "\n"; continue; }
  }
  finishRow();

  if (!rawRows.length) throw new Error(korean ? "HTML에서 table 행을 찾지 못했습니다." : "No table rows were found in the HTML.");
  const grid: string[][] = [];
  const occupied: boolean[][] = [];
  const mark = (row: number, col: number) => { occupied[row] ??= []; occupied[row][col] = true; };
  const isOccupied = (row: number, col: number) => Boolean(occupied[row]?.[col]);
  for (let rowIndex = 0; rowIndex < rawRows.length; rowIndex += 1) {
    grid[rowIndex] ??= [];
    let col = 0;
    for (const cell of rawRows[rowIndex]) {
      while (isOccupied(rowIndex, col)) col += 1;
      for (let dr = 0; dr < cell.rowspan; dr += 1) {
        const targetRow = rowIndex + dr;
        grid[targetRow] ??= [];
        for (let dc = 0; dc < cell.colspan; dc += 1) {
          const targetCol = col + dc;
          grid[targetRow][targetCol] = cell.text;
          mark(targetRow, targetCol);
        }
      }
      col += cell.colspan;
    }
  }
  const width = grid.reduce((max, row) => Math.max(max, row.length), 0);
  const normalize = (row: string[] | undefined) => Array.from({ length: width }, (_, index) => row?.[index] ?? "");
  const headers = normalize(grid[0]);
  const rows = grid.slice(1).map(normalize);
  return { headers, rows, warnings: [] };
}

function splitMarkdownRow(line: string): string[] {
  let value = line.trim();
  if (value.startsWith("|")) value = value.slice(1);
  if (value.endsWith("|") && !value.endsWith("\\|")) value = value.slice(0, -1);
  const cells: string[] = [];
  let current = "";
  for (let index = 0; index < value.length; index += 1) {
    const ch = value[index];
    if (ch === "\\" && value[index + 1] === "|") { current += "|"; index += 1; continue; }
    if (ch === "|") { cells.push(current.trim()); current = ""; continue; }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function parseMarkdownTable(text: string, korean: boolean): TableData {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let start = -1;
  for (let index = 0; index < lines.length - 1; index += 1) {
    if (!lines[index].includes("|")) continue;
    const separator = splitMarkdownRow(lines[index + 1]);
    if (separator.length > 0 && separator.every((cell) => /^:?-{3,}:?$/.test(cell))) { start = index; break; }
  }
  if (start < 0) throw new Error(korean ? "Markdown 표(헤더와 구분선)를 찾지 못했습니다." : "No Markdown table (header and separator row) was found.");
  const headers = splitMarkdownRow(lines[start]);
  const rows: string[][] = [];
  for (let index = start + 2; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.trim() || !line.includes("|")) break;
    const cells = splitMarkdownRow(line);
    rows.push(headers.map((_, column) => cells[column] ?? ""));
  }
  return { headers, rows, warnings: [] };
}

export function applyColumnSelection(table: TableData, selected: readonly number[]): TableData {
  const indices = selected.filter((index) => index >= 0 && index < table.headers.length);
  return {
    headers: indices.map((index) => table.headers[index]),
    rows: table.rows.map((row) => indices.map((index) => row[index] ?? "")),
    warnings: table.warnings,
  };
}

export function sortTableRows(table: TableData, column: number | null, direction: "ascending" | "descending" | null): TableData {
  if (column === null || direction === null || column < 0 || column >= table.headers.length) return table;
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const rows = table.rows.map((row, index) => ({ row, index })).sort((a, b) => {
    const left = a.row[column] ?? "";
    const right = b.row[column] ?? "";
    if (left === "" && right !== "") return 1;
    if (right === "" && left !== "") return -1;
    const compared = collator.compare(left, right);
    if (compared !== 0) return direction === "ascending" ? compared : -compared;
    return a.index - b.index;
  }).map((entry) => entry.row);
  return { ...table, rows };
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function markdownCell(value: string): string {
  return value.replaceAll("|", "\\|").replace(/\r?\n/g, "<br>");
}

export function quoteColumnIdentifier(name: string, dialect: SqlDialect): string {
  const clean = name.trim() || "column";
  if (dialect === "mysql") return `\`${clean.replaceAll("`", "``")}\``;
  return `"${clean.replaceAll('"', '""')}"`;
}

export function quoteTableIdentifier(name: string, dialect: SqlDialect): string {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("SQL table name cannot be empty.");
  const parts = trimmed.split(".");
  if (parts.some((part) => part.trim() === "")) {
    throw new Error(`Invalid SQL table name "${name}": empty identifier segment around '.'.`);
  }
  return parts.map((part) => {
    const clean = part.trim();
    if (dialect === "mysql") return `\`${clean.replaceAll("`", "``")}\``;
    return `"${clean.replaceAll('"', '""')}"`;
  }).join(".");
}

function sqlValue(value: string, dialect: SqlDialect): string {
  if (value === "") return "NULL";
  if (/^true$/i.test(value)) return dialect === "postgresql" ? "TRUE" : "1";
  if (/^false$/i.test(value)) return dialect === "postgresql" ? "FALSE" : "0";
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value)) return value;
  if (dialect === "mysql") {
    return `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'").replaceAll("\n", "\\n").replaceAll("\r", "\\r")}'`;
  }
  return `'${value.replaceAll("'", "''")}'`;
}

export function serializeSql(headers: string[], rows: string[][], options: SerializeTableOptions = {}): string {
  const dialect = options.sqlDialect ?? "postgresql";
  const table = options.sqlTable?.trim() || "table_name";
  const columns = headers.map((header) => quoteColumnIdentifier(header, dialect)).join(", ");
  const qualified = quoteTableIdentifier(table, dialect);
  return rows.map((row) => `INSERT INTO ${qualified} (${columns}) VALUES (${headers.map((_, index) => sqlValue(row[index] ?? "", dialect)).join(", ")});`).join("\n");
}

export function serializeTable(format: Exclude<TableOutputFormat, "xlsx">, headers: string[], rows: string[][], options: SerializeTableOptions = {}): string {
  if (format === "csv") return Papa.unparse({ fields: headers, data: rows }, { newline: "\n", delimiter: "," });
  if (format === "tsv") return Papa.unparse({ fields: headers, data: rows }, { newline: "\n", delimiter: "\t" });
  if (format === "json") return JSON.stringify(rows.map((row) => Object.fromEntries(headers.map((header, index) => [header, row[index] ?? ""]))), null, 2);
  if (format === "jsonl") return rows.map((row) => JSON.stringify(Object.fromEntries(headers.map((header, index) => [header, row[index] ?? ""])))).join("\n");
  if (format === "html") {
    return `<table>\n  <thead>\n    <tr>${headers.map((header) => `<th>${escapeHtml(header)}</th>`).join("")}</tr>\n  </thead>\n  <tbody>\n${rows.map((row) => `    <tr>${headers.map((_, index) => `<td>${escapeHtml(row[index] ?? "")}</td>`).join("")}</tr>`).join("\n")}\n  </tbody>\n</table>`;
  }
  if (format === "markdown") {
    const align = options.align ?? "left";
    const separator = align === "center" ? ":---:" : align === "right" ? "---:" : ":---";
    const headerLine = `| ${headers.map((header) => markdownCell(header)).join(" | ")} |`;
    const separatorLine = `| ${headers.map(() => separator).join(" | ")} |`;
    const body = rows.map((row) => `| ${headers.map((_, index) => markdownCell(row[index] ?? "")).join(" | ")} |`);
    return [headerLine, separatorLine, ...body].join("\n");
  }
  if (format === "yaml") {
    const data = rows.map((row) => Object.fromEntries(headers.map((header, index) => [header, row[index] ?? ""])));
    return stringifyYaml(data, 2);
  }
  if (format === "sql") return serializeSql(headers, rows, options);
  throw new Error("Unsupported output format.");
}

export async function serializeXlsx(headers: string[], rows: string[][], sheetName = "Sheet1"): Promise<Uint8Array> {
  const ExcelJSModule = await import("exceljs");
  const ExcelJS = (ExcelJSModule.default ?? ExcelJSModule) as typeof import("exceljs");
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(sheetName.slice(0, 31) || "Sheet1");
  sheet.addRow(headers);
  for (const row of rows) sheet.addRow(headers.map((_, index) => row[index] ?? ""));
  const buffer = await workbook.xlsx.writeBuffer();
  return buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer as ArrayBuffer);
}
