import { DOMParser, type Element as XmlElement, type Node as XmlNode } from "@xmldom/xmldom";
import { TextWriter, Uint8ArrayReader, ZipReader } from "@zip.js/zip.js";

import {
  ExtractionAccumulator,
  formatNestedTableText,
  normalizeExtractedText,
} from "./extraction.ts";
import { isOleCompoundBytes, isZipBytes } from "./sniff.ts";
import {
  defaultTableTitle,
  type ExtractedTable,
  type ExtractionResult,
  type TableCell,
  type TableExtractionOptions,
} from "./types.ts";

interface TableReadOutcome {
  table: ExtractedTable | null;
  nested: ExtractedTable[];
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
  for (let child = parent.firstChild; child; child = child.nextSibling) {
    if (child.nodeType !== 1) continue;
    if (localName && localNameOf(child) !== localName) continue;
    result.push(child as XmlElement);
  }
  return result;
}

function firstChildElement(parent: XmlNode, localName: string): XmlElement | undefined {
  return childElements(parent, localName)[0];
}

function attribute(element: XmlElement, ...names: string[]): string | undefined {
  for (const name of names) {
    const value = element.getAttribute(name);
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return undefined;
}

function parseInteger(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

interface DeleteState {
  deleteDepth: number;
}

function readHpTextElement(element: XmlElement, deleteState: DeleteState): string {
  let output = "";
  const visit = (node: XmlNode) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 3 || child.nodeType === 4) {
        if (deleteState.deleteDepth === 0) output += child.nodeValue ?? "";
        continue;
      }
      if (child.nodeType !== 1) continue;
      const name = localNameOf(child);
      if (name === "deletebegin") {
        deleteState.deleteDepth += 1;
        continue;
      }
      if (name === "deleteend") {
        deleteState.deleteDepth = Math.max(0, deleteState.deleteDepth - 1);
        continue;
      }
      if (name === "linebreak") {
        if (deleteState.deleteDepth === 0) output += "\n";
      } else if (name === "tab") {
        if (deleteState.deleteDepth === 0) output += "\t";
      } else if (name === "nbspace" || name === "nbsp") {
        if (deleteState.deleteDepth === 0) output += " ";
      } else if (name === "fwspace") {
        if (deleteState.deleteDepth === 0) output += "\u3000";
      } else if (name === "hyphen") {
        if (deleteState.deleteDepth === 0) output += "-";
      } else {
        visit(child);
      }
    }
  };
  visit(element);
  return output;
}

function readHpEquationElement(element: XmlElement): string {
  let output = "";
  for (const child of childElements(element)) {
    if (localNameOf(child) === "script") output += child.textContent ?? "";
  }
  return output;
}

function parseXml(text: string, label: string): XmlElement {
  let failure: string | undefined;
  const parser = new DOMParser({
    onError: (level: string, message: string) => {
      if (level === "error" || level === "fatalError") failure = message;
    },
  });
  const document = parser.parseFromString(text, "application/xml");
  const root = document?.documentElement as XmlElement | undefined;
  if (failure || !root) throw new Error(`${label}: ${failure || "missing root element"}`);
  return root;
}

function hasDescendant(root: XmlNode, names: ReadonlySet<string>): boolean {
  let found = false;
  const visit = (node: XmlNode) => {
    if (found) return;
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      const name = localNameOf(child);
      if (names.has(name)) {
        found = true;
        return;
      }
      visit(child);
    }
  };
  visit(root);
  return found;
}

function paragraphText(paragraph: XmlElement, deleteState: DeleteState): string {
  const parts: string[] = [];
  for (const piece of paragraphPieces(paragraph, deleteState)) {
    if (piece.kind === "text") parts.push(piece.text);
  }
  return normalizeExtractedText(parts.join("\n"));
}

function tableAddress(cell: XmlElement, rowIndex: number, fallbackColumn: number) {
  const address = firstChildElement(cell, "celladdr");
  const span = firstChildElement(cell, "cellspan");
  const row = parseInteger(attribute(cell, "rowAddr") ?? (address ? attribute(address, "rowAddr") : undefined), rowIndex);
  const col = parseInteger(attribute(cell, "colAddr") ?? (address ? attribute(address, "colAddr") : undefined), fallbackColumn);
  const rowSpan = Math.max(1, parseInteger(attribute(cell, "rowSpan") ?? (span ? attribute(span, "rowSpan") : undefined), 1));
  const colSpan = Math.max(1, parseInteger(attribute(cell, "colSpan") ?? (span ? attribute(span, "colSpan") : undefined), 1));
  return { row, col, rowSpan, colSpan };
}

function cellParagraphs(cell: XmlElement, acc?: ExtractionAccumulator): XmlElement[] {
  const paragraphs: XmlElement[] = [];
  const visit = (node: XmlNode) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      const name = localNameOf(child);
      if (name === "tbl") continue;
      if (HWPX_TEXTBOX_ELEMENTS.has(name)) {
        if (acc) recordTextboxTables(child as XmlElement, acc);
        continue;
      }
      if (name === "p") {
        paragraphs.push(child as XmlElement);
        continue;
      }
      visit(child);
    }
  };
  visit(cell);
  return paragraphs;
}

function findNestedTables(element: XmlElement): XmlElement[] {
  const tables: XmlElement[] = [];
  const visit = (node: XmlNode) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      const name = localNameOf(child);
      if (name === "tbl") {
        tables.push(child as XmlElement);
        continue;
      }
      visit(child);
    }
  };
  visit(element);
  return tables;
}

function paragraphPieces(
  paragraph: XmlElement,
  deleteState: DeleteState,
  acc?: ExtractionAccumulator,
): Array<{ kind: "text"; text: string } | { kind: "table"; element: XmlElement }> {
  const pieces: Array<{ kind: "text"; text: string } | { kind: "table"; element: XmlElement }> = [];
  let buffer = "";
  const flush = () => {
    const text = normalizeExtractedText(buffer);
    buffer = "";
    if (text) pieces.push({ kind: "text", text });
  };
  const handleInline = (element: XmlElement, name: string, allowTable: boolean): boolean => {
    if (name === "deletebegin") {
      deleteState.deleteDepth += 1;
      return true;
    }
    if (name === "deleteend") {
      deleteState.deleteDepth = Math.max(0, deleteState.deleteDepth - 1);
      return true;
    }
    if (name === "t") {
      buffer += readHpTextElement(element, deleteState);
      return true;
    }
    if (name === "linebreak") {
      if (deleteState.deleteDepth === 0) buffer += "\n";
      return true;
    }
    if (name === "tab") {
      if (deleteState.deleteDepth === 0) buffer += "\t";
      return true;
    }
    if (name === "nbspace" || name === "nbsp") {
      if (deleteState.deleteDepth === 0) buffer += " ";
      return true;
    }
    if (name === "fwspace") {
      if (deleteState.deleteDepth === 0) buffer += "\u3000";
      return true;
    }
    if (name === "hyphen") {
      if (deleteState.deleteDepth === 0) buffer += "-";
      return true;
    }
    if (name === "equation") {
      if (deleteState.deleteDepth === 0) buffer += readHpEquationElement(element);
      return true;
    }
    if (HWPX_SHAPE_ELEMENTS.has(name)) {
      if (acc) recordTextboxTables(element, acc);
      return true;
    }
    if (allowTable && name === "tbl") {
      flush();
      pieces.push({ kind: "table", element });
      return true;
    }
    return false;
  };
  const visitRun = (node: XmlNode) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      const element = child as XmlElement;
      const name = localNameOf(element);
      if (handleInline(element, name, true)) continue;
    }
  };
  for (let child = paragraph.firstChild; child; child = child.nextSibling) {
    if (child.nodeType !== 1) continue;
    const element = child as XmlElement;
    const name = localNameOf(element);
    if (name === "run") {
      visitRun(element);
      continue;
    }
    handleInline(element, name, false);
  }
  flush();
  return pieces;
}

function readTableElement(
  tableElement: XmlElement,
  title: string,
  acc: ExtractionAccumulator,
  options: TableExtractionOptions,
): TableReadOutcome {
  const rows = childElements(tableElement, "tr");
  if (!rows.length) {
    acc.skip("empty-table", title);
    return { table: null, nested: [] };
  }
  const nested: ExtractedTable[] = [];
  const cells: TableCell[] = [];
  let rowCount = Math.max(0, parseInteger(attribute(tableElement, "rowCnt"), 0));
  let colCount = Math.max(0, parseInteger(attribute(tableElement, "colCnt"), 0));
  let hasText = false;
  let hasPicture = hasDescendant(tableElement, new Set(["pic", "img", "ole"]));
  const rowNumber = (index: number) => (options.language === "en" ? `row ${index + 1}` : `${index + 1}행`);
  const columnNumber = (index: number) => (options.language === "en" ? `column ${index + 1}` : `${index + 1}열`);

  rows.forEach((rowElement, rowIndex) => {
    let nextColumn = 0;
    for (const cellElement of childElements(rowElement, "tc")) {
      const address = tableAddress(cellElement, rowIndex, nextColumn);
      nextColumn = address.col + address.colSpan;
      rowCount = Math.max(rowCount, address.row + address.rowSpan);
      colCount = Math.max(colCount, address.col + address.colSpan);
      const cellParts: string[] = [];
      const deleteState: DeleteState = { deleteDepth: 0 };
      for (const paragraph of cellParagraphs(cellElement, acc)) {
        const paragraphParts: string[] = [];
        for (const piece of paragraphPieces(paragraph, deleteState, acc)) {
          if (piece.kind === "text") {
            if (piece.text) paragraphParts.push(piece.text);
            continue;
          }
          const nestedTitle = `${title} (${rowNumber(address.row)} ${columnNumber(address.col)})`;
          const outcome = readTableElement(piece.element, nestedTitle, acc, options);
          const tables = outcome.table ? [outcome.table, ...outcome.nested] : outcome.nested;
          if (options.nestedTables === "inline") {
            for (const table of tables) {
              const flattened = formatNestedTableText(table);
              if (flattened) paragraphParts.push(flattened);
            }
          } else {
            nested.push(...tables);
          }
        }
        const paragraphTextValue = normalizeExtractedText(paragraphParts.join("\n"));
        if (paragraphTextValue) cellParts.push(paragraphTextValue);
      }
      const text = normalizeExtractedText(cellParts.join("\n"));
      if (text) hasText = true;
      cells.push({ row: address.row, col: address.col, rowSpan: address.rowSpan, colSpan: address.colSpan, text });
    }
  });

  rowCount = Math.max(rowCount, rows.length);
  if (!cells.length || rowCount <= 0 || colCount <= 0) {
    acc.skip("empty-table", title);
    return { table: null, nested };
  }
  if (!hasText && hasPicture) {
    if (!nested.length) acc.skip("picture-table", title);
    return { table: null, nested };
  }
  if (!hasText) {
    if (!nested.length) acc.skip("empty-table", title);
    return { table: null, nested };
  }
  return {
    table: { title, rowCount, colCount, cells },
    nested,
  };
}

const HWPX_SHAPE_ELEMENTS = new Set([
  "drawtext",
  "textbox",
  "rect",
  "ellipse",
  "polygon",
  "container",
  "arc",
  "curve",
  "connectline",
  "shapeobject",
]);
const HWPX_TEXTBOX_ELEMENTS = new Set(["drawtext", "textbox"]);

function skipTextboxTables(element: XmlElement, acc: ExtractionAccumulator): void {
  const count = findNestedTables(element).length;
  for (let index = 0; index < count; index += 1) acc.skip("textbox-table", "textbox");
}

function recordTextboxTables(element: XmlElement, acc: ExtractionAccumulator): void {
  if (HWPX_TEXTBOX_ELEMENTS.has(localNameOf(element))) {
    skipTextboxTables(element, acc);
    return;
  }
  const visit = (node: XmlNode) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      if (HWPX_TEXTBOX_ELEMENTS.has(localNameOf(child))) {
        skipTextboxTables(child as XmlElement, acc);
        continue;
      }
      visit(child);
    }
  };
  visit(element);
}

function findBodyTables(paragraph: XmlElement, acc: ExtractionAccumulator): XmlElement[] {
  const tables: XmlElement[] = [];
  const visitRun = (node: XmlNode) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      const element = child as XmlElement;
      const name = localNameOf(element);
      if (name === "tbl") {
        tables.push(element);
        continue;
      }
      if (HWPX_SHAPE_ELEMENTS.has(name)) recordTextboxTables(element, acc);
    }
  };
  for (let child = paragraph.firstChild; child; child = child.nextSibling) {
    if (child.nodeType !== 1) continue;
    const element = child as XmlElement;
    const name = localNameOf(element);
    if (name === "run") visitRun(element);
    else if (HWPX_SHAPE_ELEMENTS.has(name)) recordTextboxTables(element, acc);
  }
  return tables;
}

function addTable(outcome: TableReadOutcome, acc: ExtractionAccumulator): void {
  if (outcome.table) acc.add(outcome.table);
  for (const nested of outcome.nested) acc.add(nested);
}

function processSection(
  root: XmlElement,
  acc: ExtractionAccumulator,
  options: TableExtractionOptions,
  state: { tableNumber: number; lastParagraphText: string; bodyImages: boolean },
): void {
  if (hasDescendant(root, new Set(["pic", "img"]))) state.bodyImages = true;
  const deleteState: DeleteState = { deleteDepth: 0 };
  const processTable = (element: XmlElement, title: string) => {
    state.tableNumber += 1;
    const outcome = readTableElement(element, title, acc, options);
    addTable(outcome, acc);
  };
  for (const child of childElements(root)) {
    const name = localNameOf(child);
    if (name === "p") {
      const text = paragraphText(child, deleteState);
      if (text) state.lastParagraphText = text;
      const tables = findBodyTables(child, acc);
      for (const table of tables) {
        const title = state.lastParagraphText || defaultTableTitle(state.tableNumber + 1, options.language);
        state.lastParagraphText = "";
        processTable(table, title);
      }
      continue;
    }
    if (name === "tbl") {
      const title = state.lastParagraphText || defaultTableTitle(state.tableNumber + 1, options.language);
      state.lastParagraphText = "";
      processTable(child, title);
    }
  }
}

export async function parseHwpxTables(
  input: Uint8Array | ArrayBuffer,
  options: TableExtractionOptions,
): Promise<ExtractionResult> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const acc = new ExtractionAccumulator();
  if (isOleCompoundBytes(bytes)) {
    acc.skip("encrypted", "OLE container");
    return acc.result("unreadable", { errorCode: "ENCRYPTED" });
  }
  if (!isZipBytes(bytes)) {
    acc.skip("corrupt", "not a ZIP package");
    return acc.result("unreadable", { errorCode: "CORRUPT" });
  }
  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
  try {
    let entries;
    try {
      entries = await reader.getEntries();
    } catch (error) {
      acc.skip("corrupt", error instanceof Error ? error.message : String(error));
      return acc.result("unreadable", { errorCode: "CORRUPT" });
    }
    if (entries.some((entry) => entry.encrypted)) {
      acc.skip("encrypted");
      return acc.result("unreadable", { errorCode: "ENCRYPTED" });
    }
    const files = new Map(entries.filter((entry) => !entry.directory).map((entry) => [entry.filename, entry]));
    const readText = async (name: string): Promise<string | undefined> => {
      const entry = files.get(name);
      if (!entry?.getData) return undefined;
      return await entry.getData(new TextWriter());
    };
    const manifest = await readText("META-INF/manifest.xml");
    if (manifest && /encryption-data/i.test(manifest)) {
      acc.skip("encrypted", "META-INF/manifest.xml encryption-data");
      return acc.result("unreadable", { errorCode: "ENCRYPTED" });
    }
    const sectionNames = [...files.keys()]
      .map((name) => ({ name, match: /^Contents\/section(\d+)\.xml$/i.exec(name) }))
      .filter((item): item is { name: string; match: RegExpExecArray } => item.match !== null)
      .sort((left, right) => Number(left.match[1]) - Number(right.match[1]));
    if (!sectionNames.length) {
      acc.skip("corrupt", "missing Contents/section*.xml");
      return acc.result("unreadable", { errorCode: "CORRUPT" });
    }
    const state = { tableNumber: 0, lastParagraphText: "", bodyImages: false };
    for (const section of sectionNames) {
      const xml = await readText(section.name);
      if (xml === undefined) {
        acc.skip("corrupt", `missing ${section.name}`);
        return acc.result("unreadable", { errorCode: "CORRUPT" });
      }
      let root: XmlElement;
      try {
        root = parseXml(xml, section.name);
      } catch (error) {
        acc.skip("corrupt", error instanceof Error ? error.message : String(error));
        return acc.result("unreadable", { errorCode: "PARSE_FAILED" });
      }
      processSection(root, acc, options, state);
    }
    if (acc.tables.length === 0 && !acc.truncated) {
      if (state.bodyImages) acc.skip("picture-only-document");
      return acc.result("empty");
    }
    return acc.result("ok");
  } catch (error) {
    acc.skip("corrupt", error instanceof Error ? error.message : String(error));
    return acc.result("unreadable", { errorCode: "PARSE_FAILED" });
  } finally {
    await reader.close().catch(() => undefined);
  }
}
