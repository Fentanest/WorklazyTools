import { DOMParser, type Element as XmlElement, type Node as XmlNode } from "@xmldom/xmldom";
import { TextWriter, Uint8ArrayReader, ZipReader } from "@zip.js/zip.js";
import {
  escapeTableCell,
  formatBlocksToMarkdown,
  formatNestedTableText,
  hwpMarkdownError,
  isHwpMarkdownError,
  isOleCompoundFile,
  normalizeInlineText,
  type MarkdownBlock,
} from "./hwpMarkdownFormat.ts";

export {
  escapeTableCell,
  formatBlocksToMarkdown,
  hwpMarkdownError,
  isHwpMarkdownError,
  isOleCompoundFile,
  isZipContainer,
  normalizeTableRows,
  type HwpMarkdownError,
  type HwpMarkdownErrorCode,
  type MarkdownBlock,
} from "./hwpMarkdownFormat.ts";

interface StyleDefinition {
  name: string;
  englishName: string;
}

interface ParagraphShapeDefinition {
  headingType: string;
  level: number;
}

interface CharacterShapeDefinition {
  height: number;
  bold: boolean;
}

interface HwpxDefinitions {
  styles: Map<string, StyleDefinition>;
  paragraphShapes: Map<string, ParagraphShapeDefinition>;
  characterShapes: Map<string, CharacterShapeDefinition>;
}

function localNameOf(node: XmlNode): string {
  const element = node as XmlElement;
  if (typeof element.localName === "string" && element.localName) return element.localName.toLowerCase();
  const name = element.nodeName || "";
  const colon = name.indexOf(":");
  return (colon >= 0 ? name.slice(colon + 1) : name).toLowerCase();
}

function childElements(parent: XmlNode, localName?: string): XmlElement[] {
  const result: XmlElement[] = [];
  for (let node = parent.firstChild; node; node = node.nextSibling) {
    if (node.nodeType !== 1) continue;
    if (localName && localNameOf(node) !== localName) continue;
    result.push(node as XmlElement);
  }
  return result;
}

function descendantElements(parent: XmlNode, localName: string): XmlElement[] {
  const result: XmlElement[] = [];
  const visit = (node: XmlNode) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      if (localNameOf(child) === localName) result.push(child as XmlElement);
      visit(child);
    }
  };
  visit(parent);
  return result;
}

function firstDescendant(parent: XmlNode, localName: string): XmlElement | undefined {
  for (let child = parent.firstChild; child; child = child.nextSibling) {
    if (child.nodeType !== 1) continue;
    if (localNameOf(child) === localName) return child as XmlElement;
    const nested = firstDescendant(child, localName);
    if (nested) return nested;
  }
  return undefined;
}

function attribute(element: XmlElement, ...names: string[]): string | undefined {
  for (const name of names) {
    const value = element.getAttribute(name);
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return undefined;
}

function parseInteger(value: string | undefined, fallback = 0): number {
  if (value === undefined) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseXml(text: string, label: string): XmlElement {
  let failure: string | undefined;
  try {
    const parser = new DOMParser({
      onError: (level: string, message: string) => {
        if (level === "error" || level === "fatalError") failure = message;
      },
    });
    const document = parser.parseFromString(text, "application/xml");
    const root = document?.documentElement as XmlElement | undefined;
    if (failure || !root) throw new Error(failure || "missing root element");
    return root;
  } catch (error) {
    if (isHwpMarkdownError(error)) throw error;
    throw hwpMarkdownError("CONVERSION_FAILED", `${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function headingLevelFromStyleName(name: string | undefined, englishName?: string): number {
  for (const candidate of [name, englishName]) {
    if (!candidate) continue;
    const trimmed = candidate.trim();
    if (/^(?:제목|title|heading)$/i.test(trimmed)) return 1;
    const match = /(?:개요|제목|heading|outline)\s*([1-6])/i.exec(trimmed);
    if (match) return Number(match[1]);
  }
  return 0;
}

function readDefinitions(headerXml: string | undefined): HwpxDefinitions {
  const definitions: HwpxDefinitions = {
    styles: new Map(),
    paragraphShapes: new Map(),
    characterShapes: new Map(),
  };
  if (!headerXml?.trim()) return definitions;
  const root = parseXml(headerXml, "Contents/header.xml");
  for (const element of descendantElements(root, "style")) {
    const id = attribute(element, "id");
    if (!id) continue;
    definitions.styles.set(id, {
      name: attribute(element, "name") ?? "",
      englishName: attribute(element, "englishName") ?? "",
    });
  }
  for (const element of descendantElements(root, "parapr")) {
    const id = attribute(element, "id");
    if (!id) continue;
    const heading = firstDescendant(element, "heading");
    definitions.paragraphShapes.set(id, {
      headingType: (attribute(heading ?? element, "type") ?? "").toUpperCase(),
      level: parseInteger(attribute(heading ?? element, "level"), 0),
    });
  }
  for (const element of descendantElements(root, "charpr")) {
    const id = attribute(element, "id");
    if (!id) continue;
    const boldAttr = attribute(element, "bold", "fontBold");
    const bold = boldAttr === "1" || boldAttr?.toLowerCase() === "true" || Boolean(firstDescendant(element, "bold"));
    definitions.characterShapes.set(id, {
      height: parseInteger(attribute(element, "height"), 1000),
      bold,
    });
  }
  return definitions;
}

const BLOCKED_PARAGRAPH_ELEMENTS = new Set([
  "shapecomment",
  "header",
  "footer",
  "masterpage",
  "secpr",
  "linesegarray",
  "footnote",
  "endnote",
]);

type ParagraphPiece =
  | { kind: "text"; text: string; firstCharPrId?: string }
  | { kind: "table"; element: XmlElement };

function appendTextWithinElement(element: XmlElement, append: (value: string) => void) {
  const visit = (node: XmlNode) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 3 || child.nodeType === 4) {
        append((child as unknown as { data?: string }).data ?? child.nodeValue ?? "");
        continue;
      }
      if (child.nodeType !== 1) continue;
      const name = localNameOf(child);
      if (name === "tab") { append(" "); continue; }
      if (name === "linebreak") { append("\n"); continue; }
      if (name === "nbspace" || name === "nbsp") { append(" "); continue; }
      if (name === "tbl" || BLOCKED_PARAGRAPH_ELEMENTS.has(name) || name.startsWith("markpen")) continue;
      visit(child);
    }
  };
  visit(element);
}

/** Collects body text only from hp:t (plus tab/lineBreak/nbSpace) and separates hp:tbl controls. */
function readParagraphPieces(paragraph: XmlElement): ParagraphPiece[] {
  const pieces: ParagraphPiece[] = [];
  let buffer = "";
  let firstCharPrId: string | undefined;
  const append = (value: string) => { buffer += value; };
  const flush = () => {
    const text = normalizeInlineText(buffer);
    buffer = "";
    if (text) pieces.push({ kind: "text", text, firstCharPrId });
  };
  const visit = (node: XmlNode) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      // Indentation/whitespace text nodes between OWPML elements are not body text.
      if (child.nodeType !== 1) continue;
      const element = child as XmlElement;
      const name = localNameOf(element);
      if (name === "t") { appendTextWithinElement(element, append); continue; }
      if (name === "tbl") { flush(); pieces.push({ kind: "table", element }); continue; }
      if (BLOCKED_PARAGRAPH_ELEMENTS.has(name)) continue;
      if (name === "tab") { append(" "); continue; }
      if (name === "linebreak") { append("\n"); continue; }
      if (name === "nbspace" || name === "nbsp") { append(" "); continue; }
      if (name.startsWith("markpen")) continue;
      if (name === "run" && !firstCharPrId) firstCharPrId = attribute(element, "charPrIDRef", "charPrIdRef", "charPrID");
      visit(element);
    }
  };
  visit(paragraph);
  flush();
  return pieces;
}

function cellParagraphs(cell: XmlElement): XmlElement[] {
  const paragraphs: XmlElement[] = [];
  for (const child of childElements(cell)) {
    const name = localNameOf(child);
    if (name === "p") {
      paragraphs.push(child);
      continue;
    }
    if (name === "sublist") {
      for (const subChild of childElements(child)) {
        if (localNameOf(subChild) === "p") paragraphs.push(subChild);
      }
    }
  }
  return paragraphs;
}

function readCellText(cell: XmlElement): string {
  const texts = cellParagraphs(cell).map(paragraph => readParagraphPieces(paragraph)
    .flatMap(piece => {
      if (piece.kind === "text") return [piece.text];
      const nested = readTable(piece.element);
      const nestedText = nested ? formatNestedTableText(nested) : "";
      return nestedText ? [nestedText] : [];
    })
    .join("\n"))
    .filter(Boolean);
  return texts.join("\n");
}

function readTable(table: XmlElement): string[][] | undefined {
  const rows = childElements(table, "tr");
  if (!rows.length) return undefined;
  const placed: Array<{ row: number; col: number; rowSpan: number; colSpan: number; text: string }> = [];
  let rowCount = parseInteger(attribute(table, "rowCnt"), 0);
  let columnCount = parseInteger(attribute(table, "colCnt"), 0);
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const cells = childElements(rows[rowIndex], "tc");
    let nextColumn = 0;
    for (const cell of cells) {
      // OWPML places <hp:subList> before <hp:cellAddr>/<hp:cellSpan>; reading direct
      // children avoids grabbing an inner nested table cell's address (0,0).
      const address = childElements(cell, "celladdr")[0];
      const spanElement = childElements(cell, "cellspan")[0];
      const row = parseInteger(attribute(cell, "rowAddr") ?? (address ? attribute(address, "rowAddr") : undefined), rowIndex);
      const col = parseInteger(attribute(cell, "colAddr") ?? (address ? attribute(address, "colAddr") : undefined), nextColumn);
      const rowSpan = Math.max(1, parseInteger(attribute(cell, "rowSpan") ?? (spanElement ? attribute(spanElement, "rowSpan") : undefined), 1));
      const colSpan = Math.max(1, parseInteger(attribute(cell, "colSpan") ?? (spanElement ? attribute(spanElement, "colSpan") : undefined), 1));
      placed.push({ row, col, rowSpan, colSpan, text: readCellText(cell) });
      nextColumn = col + colSpan;
      rowCount = Math.max(rowCount, row + rowSpan);
      columnCount = Math.max(columnCount, col + colSpan);
    }
  }
  rowCount = Math.max(rowCount, rows.length);
  if (rowCount <= 0 || columnCount <= 0) return undefined;
  const grid: string[][] = Array.from({ length: rowCount }, () => Array.from({ length: columnCount }, () => ""));
  for (const cell of placed) {
    if (cell.row < 0 || cell.col < 0 || cell.row >= rowCount || cell.col >= columnCount) continue;
    if (!grid[cell.row][cell.col]) grid[cell.row][cell.col] = cell.text;
  }
  if (!grid.some(row => row.some(cell => cell.trim().length > 0))) return undefined;
  return grid;
}

function collectParagraphContent(paragraph: XmlElement, definitions: HwpxDefinitions, blocks: MarkdownBlock[]) {
  for (const piece of readParagraphPieces(paragraph)) {
    if (piece.kind === "table") {
      const rows = readTable(piece.element);
      if (rows) blocks.push({ type: "table", rows });
      continue;
    }
    blocks.push(resolveTextBlock(paragraph, piece.text, piece.firstCharPrId, definitions));
  }
}

function resolveTextBlock(paragraph: XmlElement, text: string, firstCharPrId: string | undefined, definitions: HwpxDefinitions): MarkdownBlock {
  const styleId = attribute(paragraph, "styleIDRef", "styleIdRef", "styleID");
  const paragraphShapeId = attribute(paragraph, "paraPrIDRef", "paraPrIdRef", "paraPrID");
  const style = styleId ? definitions.styles.get(styleId) : undefined;
  const paragraphShape = paragraphShapeId ? definitions.paragraphShapes.get(paragraphShapeId) : undefined;
  const styleHeading = style ? headingLevelFromStyleName(style.name, style.englishName) : 0;
  const headingType = paragraphShape?.headingType ?? "";
  if (headingType === "OUTLINE") return { type: "heading", level: Math.max(1, Math.min(6, (paragraphShape?.level ?? 0) + 1)), text };
  if (headingType === "NUMBER" || headingType === "BULLET") {
    return { type: "list", ordered: headingType === "NUMBER", level: Math.max(0, paragraphShape?.level ?? 0), text };
  }
  if (styleHeading > 0) return { type: "heading", level: styleHeading, text };
  const characterShape = firstCharPrId ? definitions.characterShapes.get(firstCharPrId) : undefined;
  if (characterShape && text.length <= 80 && !text.includes("\n")
    && ((characterShape.height >= 1600 && characterShape.bold) || characterShape.height >= 2200)) {
    return { type: "heading", level: characterShape.height >= 2400 ? 1 : 2, text };
  }
  return { type: "paragraph", text };
}

function parseSection(sectionXml: string, definitions: HwpxDefinitions): MarkdownBlock[] {
  const root = parseXml(sectionXml, "Contents/section.xml");
  const blocks: MarkdownBlock[] = [];
  for (const child of childElements(root)) {
    const name = localNameOf(child);
    if (name === "p") {
      collectParagraphContent(child, definitions, blocks);
      continue;
    }
    if (name === "tbl") {
      const rows = readTable(child);
      if (rows) blocks.push({ type: "table", rows });
      continue;
    }
    for (const paragraph of descendantElements(child, "p")) collectParagraphContent(paragraph, definitions, blocks);
  }
  return blocks;
}

/** Pure local HWPX (OWPML ZIP/XML) to Markdown converter used by both Node tests and browsers. */
export async function parseHwpxToMarkdown(input: Uint8Array | ArrayBuffer): Promise<string> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (isOleCompoundFile(bytes)) throw hwpMarkdownError("ENCRYPTED", "encrypted or legacy OLE container");
  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
  try {
    let entries;
    try {
      entries = await reader.getEntries();
    } catch (error) {
      throw hwpMarkdownError("CONVERSION_FAILED", `invalid HWPX archive: ${error instanceof Error ? error.message : String(error)}`);
    }
    const files = new Map(entries.filter(entry => !entry.directory).map(entry => [entry.filename, entry]));
    const readEntryText = async (name: string): Promise<string | undefined> => {
      const entry = files.get(name);
      if (!entry || !entry.getData) return undefined;
      try {
        return await entry.getData(new TextWriter());
      } catch (error) {
        throw hwpMarkdownError("CONVERSION_FAILED", `${name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    };
    const manifest = await readEntryText("META-INF/manifest.xml");
    if (manifest && /encryption-data/i.test(manifest)) {
      throw hwpMarkdownError("ENCRYPTED", "HWPX manifest declares encryption-data");
    }
    const header = await readEntryText("Contents/header.xml");
    const definitions = readDefinitions(header);
    const sectionNames = [...files.keys()]
      .map(name => ({ name, match: /^Contents\/section(\d+)\.xml$/i.exec(name) }))
      .filter((item): item is { name: string; match: RegExpExecArray } => item.match !== null)
      .sort((left, right) => Number(left.match[1]) - Number(right.match[1]));
    if (!sectionNames.length) throw hwpMarkdownError("CONVERSION_FAILED", "missing Contents/section*.xml");
    const blocks: MarkdownBlock[] = [];
    for (const section of sectionNames) {
      const xml = await readEntryText(section.name);
      if (xml === undefined) throw hwpMarkdownError("CONVERSION_FAILED", `missing ${section.name}`);
      blocks.push(...parseSection(xml, definitions));
    }
    const markdown = formatBlocksToMarkdown(blocks);
    if (!markdown.trim()) throw hwpMarkdownError("NO_TEXT");
    return markdown;
  } finally {
    await reader.close().catch(() => undefined);
  }
}
