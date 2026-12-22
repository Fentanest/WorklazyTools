export type InlineNode =
  | { type: "text"; text: string }
  | { type: "strong"; children: InlineNode[] }
  | { type: "em"; children: InlineNode[] }
  | { type: "code"; text: string }
  | { type: "link"; href: string; children: InlineNode[] };

export type BlockNode =
  | { type: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; children: InlineNode[] }
  | { type: "paragraph"; children: InlineNode[] }
  | { type: "list"; ordered: boolean; items: InlineNode[][] }
  | { type: "blockquote"; blocks: BlockNode[] }
  | { type: "codeBlock"; language?: string; code: string }
  | { type: "table"; header: InlineNode[][]; rows: InlineNode[][][] }
  | { type: "hr" };

const SAFE_PROTOCOL = /^(?:https?:\/\/|mailto:)/i;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*)$/;
const HORIZONTAL_RULE = /^\s*(?:[-*_])(?:\s*[-*_]){2,}\s*$/;
const FENCE = /^\s*(`{3,}|~{3,})\s*(.*)$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/;
const BLOCKQUOTE = /^\s*>\s?/;
const UNORDERED_ITEM = /^\s*[-*+]\s+(.*)$/;
const ORDERED_ITEM = /^\s*\d+[.)]\s+(.*)$/;

/** Only absolute http(s) and mailto destinations become clickable hrefs. */
export function isSafeMarkdownHref(url: string): boolean {
  return SAFE_PROTOCOL.test(url.trim()) && !/[\u0000-\u001f]/u.test(url);
}

function splitCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "");
  const cells: string[] = [];
  let current = "";
  for (let index = 0; index < trimmed.length; index += 1) {
    const char = trimmed[index];
    if (char === "\\" && trimmed[index + 1] === "|") { current += "|"; index += 1; continue; }
    if (char === "|") { cells.push(current.trim()); current = ""; continue; }
    current += char;
  }
  if (current.trim() || !trimmed.endsWith("|")) cells.push(current.trim());
  return cells;
}

export function parseInlineMarkdown(source: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let text = "";
  const flush = () => { if (text) { nodes.push({ type: "text", text }); text = ""; } };
  for (let index = 0; index < source.length;) {
    const rest = source.slice(index);
    const code = /^`([^`\n]+)`/.exec(rest);
    if (code) {
      flush(); nodes.push({ type: "code", text: code[1] }); index += code[0].length; continue;
    }
    const link = /^\[([^\]\n]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/.exec(rest);
    if (link) {
      flush();
      if (isSafeMarkdownHref(link[2])) nodes.push({ type: "link", href: link[2], children: parseInlineMarkdown(link[1]) });
      else nodes.push({ type: "text", text: link[0] });
      index += link[0].length; continue;
    }
    const strong = /^\*\*([^*\n]+)\*\*/.exec(rest);
    if (strong) {
      flush(); nodes.push({ type: "strong", children: parseInlineMarkdown(strong[1]) }); index += strong[0].length; continue;
    }
    const em = /^\*([^*\n]+)\*/.exec(rest);
    if (em) {
      flush(); nodes.push({ type: "em", children: parseInlineMarkdown(em[1]) }); index += em[0].length; continue;
    }
    text += source[index]; index += 1;
  }
  flush();
  return nodes;
}

function startsBlock(line: string): boolean {
  return !line.trim() || HEADING.test(line) || HORIZONTAL_RULE.test(line) || FENCE.test(line)
    || BLOCKQUOTE.test(line) || UNORDERED_ITEM.test(line) || ORDERED_ITEM.test(line);
}

export function parseSafeMarkdown(source: string): BlockNode[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: BlockNode[] = [];
  for (let index = 0; index < lines.length;) {
    const line = lines[index];
    if (!line.trim()) { index++; continue; }
    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1][0];
      const length = fence[1].length;
      const language = fence[2].trim();
      const code: string[] = [];
      index++;
      while (index < lines.length && !new RegExp(`^\\s*${marker === "`" ? "`" : "~"}{${length},}\\s*$`).test(lines[index])) {
        code.push(lines[index]); index++;
      }
      if (index < lines.length) index++;
      blocks.push({ type: "codeBlock", ...(language ? { language } : {}), code: code.join("\n") });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1].length as 1 | 2 | 3 | 4 | 5 | 6,
        children: parseInlineMarkdown(heading[2].trim()) });
      index++; continue;
    }
    if (HORIZONTAL_RULE.test(line)) { blocks.push({ type: "hr" }); index++; continue; }
    if (line.includes("|") && index + 1 < lines.length && TABLE_SEPARATOR.test(lines[index + 1])) {
      const header = splitCells(line).map(parseInlineMarkdown);
      index += 2;
      const rows: InlineNode[][][] = [];
      while (index < lines.length && lines[index].includes("|") && lines[index].trim()) {
        rows.push(splitCells(lines[index]).map(parseInlineMarkdown));
        index++;
      }
      blocks.push({ type: "table", header, rows });
      continue;
    }
    if (BLOCKQUOTE.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length && BLOCKQUOTE.test(lines[index])) {
        quoted.push(lines[index].replace(BLOCKQUOTE, "")); index++;
      }
      blocks.push({ type: "blockquote", blocks: parseSafeMarkdown(quoted.join("\n")) });
      continue;
    }
    const unordered = UNORDERED_ITEM.exec(line);
    const ordered = ORDERED_ITEM.exec(line);
    if (unordered || ordered) {
      const listOrdered = Boolean(ordered);
      const pattern = listOrdered ? ORDERED_ITEM : UNORDERED_ITEM;
      const items: InlineNode[][] = [];
      while (index < lines.length) {
        const match = pattern.exec(lines[index]);
        if (!match) break;
        items.push(parseInlineMarkdown(match[1]));
        index++;
      }
      blocks.push({ type: "list", ordered: listOrdered, items });
      continue;
    }
    const paragraph: string[] = [];
    while (index < lines.length && !startsBlock(lines[index])) {
      paragraph.push(lines[index].trim());
      index++;
    }
    blocks.push({ type: "paragraph", children: parseInlineMarkdown(paragraph.join(" ")) });
  }
  return blocks;
}
