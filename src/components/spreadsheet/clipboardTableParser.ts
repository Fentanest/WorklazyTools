import type { ParsedClipboardCellMerge, ParsedClipboardTable } from "./types.ts";

const MAX_SPAN = 1000;

function normalizeRows(rows: string[][]): string[][] {
  let columnCount = 0;
  for (const row of rows) columnCount = Math.max(columnCount, row.length);
  for (const row of rows) {
    while (row.length < columnCount) row.push("");
  }
  return rows;
}

function parseSpanAttribute(value: string | null): number {
  if (!value) return 1;
  const trimmed = value.trim();
  if (!/^\d+$/u.test(trimmed)) return 1;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return 1;
  return Math.min(parsed, MAX_SPAN);
}

const BLOCK_TAGS = new Set(["P", "DIV", "LI", "TR", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "PRE"]);

function extractCellText(node: Node): string {
  if (node.nodeType === 3) return (node.nodeValue ?? "").replace(/[\t\r\n ]+/gu, " ");
  if (node.nodeType !== 1) return "";
  const element = node as Element;
  const tagName = element.tagName.toUpperCase();
  if (tagName === "SCRIPT" || tagName === "STYLE") return "";
  if (tagName === "BR") return "\r";
  let text = "";
  for (const child of Array.from(node.childNodes)) text += extractCellText(child);
  return BLOCK_TAGS.has(tagName) ? `\n${text}\n` : text;
}

function normalizeExtractedCellText(raw: string): string {
  const lines: string[] = [];
  for (const block of raw.split("\n")) {
    const trimmed = block.replace(/^[ \t]+|[ \t]+$/gu, "");
    if (trimmed.length === 0) continue;
    // HTML: a single <br> at the end of a block does not create a new line.
    const blockText = trimmed.endsWith("\r") ? trimmed.slice(0, -1) : trimmed;
    if (blockText.length === 0) continue;
    for (const brLine of blockText.split("\r")) {
      lines.push(brLine.replace(/^[ \t]+|[ \t]+$/gu, ""));
    }
  }
  return lines.join("\n");
}

function nearestTable(element: Element): Element | null {
  let current: Element | null = element.parentElement;
  while (current) {
    if (current.tagName.toUpperCase() === "TABLE") return current;
    current = current.parentElement;
  }
  return null;
}

export function parseHtmlTableString(html: string, domParser?: DOMParser): ParsedClipboardTable | null {
  if (!/<table(?:\s|>)/iu.test(html)) return null;
  const parser = domParser ?? new DOMParser();
  const doc = parser.parseFromString(html, "text/html");
  const table = doc.getElementsByTagName("table")[0];
  if (!table) return null;

  const rowElements = Array.from(table.getElementsByTagName("tr")).filter((row) => (
    nearestTable(row) === table && row.parentElement?.closest("table") === table
  ));
  const rawRows = rowElements.map((row) => Array.from(row.children)
    .filter((cell) => cell.parentElement === row && (cell.tagName.toUpperCase() === "TD" || cell.tagName.toUpperCase() === "TH"))
    .map((cell) => ({
      text: normalizeExtractedCellText(extractCellText(cell)),
      rowSpan: parseSpanAttribute(cell.getAttribute("rowspan")),
      colSpan: parseSpanAttribute(cell.getAttribute("colspan")),
    })));

  const rowCount = rawRows.length;
  const grid: string[][] = Array.from({ length: rowCount }, () => []);
  const occupied: Array<Set<number>> = Array.from({ length: rowCount }, () => new Set<number>());
  const mergedCells: ParsedClipboardCellMerge[] = [];

  for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
    let colIndex = 0;
    for (const cell of rawRows[rowIndex]) {
      while (occupied[rowIndex]?.has(colIndex)) colIndex += 1;
      const rowSpan = Math.max(1, Math.min(cell.rowSpan, rowCount - rowIndex));
      const colSpan = Math.max(1, cell.colSpan);
      for (let r = rowIndex; r < rowIndex + rowSpan; r += 1) {
        for (let c = colIndex; c < colIndex + colSpan; c += 1) {
          grid[r][c] = cell.text;
          occupied[r].add(c);
          if (r !== rowIndex || c !== colIndex) {
            mergedCells.push({
              row: r,
              col: c,
              originRow: rowIndex,
              originCol: colIndex,
              rowSpan,
              colSpan,
            });
          }
        }
      }
      colIndex += colSpan;
    }
  }

  normalizeRows(grid);
  mergedCells.sort((left, right) => left.row - right.row || left.col - right.col);
  let columnCount = 0;
  for (const row of grid) columnCount = Math.max(columnCount, row.length);
  return {
    rows: grid,
    rowCount,
    columnCount,
    source: "html-table",
    mergedCells,
  };
}

export function parseDelimitedText(text: string, delimiter?: "\t" | ","): string[][] {
  const separator = delimiter ?? (text.includes("\t") ? "\t" : ",");
  if (text.length === 0) return [];
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let fieldStarted = false;
  let inQuotes = false;
  let index = 0;
  while (index < text.length) {
    const character = text[index];
    if (inQuotes) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 2;
        } else {
          inQuotes = false;
          index += 1;
        }
      } else {
        field += character;
        index += 1;
      }
      continue;
    }
    if (character === '"' && !fieldStarted && field.length === 0) {
      inQuotes = true;
      fieldStarted = true;
      index += 1;
      continue;
    }
    if (character === separator) {
      row.push(field);
      field = "";
      fieldStarted = false;
      index += 1;
      continue;
    }
    if (character === "\r" || character === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      fieldStarted = false;
      if (character === "\r" && text[index + 1] === "\n") index += 2;
      else index += 1;
      continue;
    }
    field += character;
    fieldStarted = true;
    index += 1;
  }
  if (field.length > 0 || fieldStarted || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return normalizeRows(rows);
}

export function parseClipboardTable(
  input: { html?: string | null; text?: string | null },
  options?: { domParser?: DOMParser },
): ParsedClipboardTable {
  if (input.html) {
    const parsedHtml = parseHtmlTableString(input.html, options?.domParser);
    if (parsedHtml) return parsedHtml;
  }
  const text = input.text ?? "";
  const isTabSeparated = text.includes("\t");
  const rows = parseDelimitedText(text, isTabSeparated ? "\t" : ",");
  let columnCount = 0;
  for (const row of rows) columnCount = Math.max(columnCount, row.length);
  return {
    rows,
    rowCount: rows.length,
    columnCount,
    source: isTabSeparated ? "tsv" : "csv",
    mergedCells: [],
  };
}
