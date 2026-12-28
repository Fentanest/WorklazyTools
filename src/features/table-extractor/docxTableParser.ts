import { DOMParser, type Element as XmlElement, type Node as XmlNode } from "@xmldom/xmldom";
import { TextWriter, Uint8ArrayReader, ZipReader } from "@zip.js/zip.js";

import { computeWordTableRowGridLayout, iterWordStoryBlocks } from "../document-compare/pageView/wordMarkedDocx.ts";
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
  const name = (typeof element.localName === "string" && element.localName) || element.nodeName || "";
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

function textContentOf(element: XmlElement): string {
  return element.textContent ?? "";
}

function attribute(element: XmlElement, ...names: string[]): string | undefined {
  for (const name of names) {
    const value = element.getAttribute(name);
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return undefined;
}

const ALLOWED_PARAGRAPH_CONTAINERS = new Set([
  "r",
  "hyperlink",
  "ins",
  "fldsimple",
  "sdt",
  "sdtcontent",
  "smarttag",
  "customxml",
  "moveto",
  "choice",
]);

function hasDescendant(root: XmlNode, names: ReadonlySet<string>): boolean {
  let found = false;
  const visit = (node: XmlNode) => {
    if (found) return;
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      if (names.has(localNameOf(child))) {
        found = true;
        return;
      }
      visit(child);
    }
  };
  visit(root);
  return found;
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

function collectParagraphText(paragraph: XmlElement): string {
  let output = "";
  const inFieldInstrStack: boolean[] = [];
  const visitRun = (run: XmlElement) => {
    for (let child = run.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      const element = child as XmlElement;
      const name = localNameOf(element);
      if (name === "fldchar") {
        const fieldType = attribute(element, "w:fldCharType", "fldCharType");
        if (fieldType === "begin") inFieldInstrStack.push(true);
        else if (fieldType === "separate" && inFieldInstrStack.length) {
          inFieldInstrStack[inFieldInstrStack.length - 1] = false;
        } else if (fieldType === "end") inFieldInstrStack.pop();
        continue;
      }
      if (inFieldInstrStack.some(Boolean)) continue;
      if (name === "t") output += textContentOf(element);
      else if (name === "tab") output += "\t";
      else if (name === "br" || name === "cr") output += "\n";
      else if (name === "nobreakhyphen") output += "-";
    }
  };
  const visit = (node: XmlNode) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      const element = child as XmlElement;
      const name = localNameOf(element);
      if (name === "alternatecontent") {
        for (const choice of childElements(element, "choice")) visit(choice);
        continue;
      }
      if (name === "r") {
        visitRun(element);
        continue;
      }
      if (ALLOWED_PARAGRAPH_CONTAINERS.has(name)) visit(element);
    }
  };
  visit(paragraph);
  return normalizeExtractedText(output);
}

function cellParagraphs(cell: XmlElement): XmlElement[] {
  const paragraphs: XmlElement[] = [];
  const visit = (node: XmlNode) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      const name = localNameOf(child);
      if (name === "tbl" || name === "txbxcontent") continue;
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

function findCellNestedTables(cell: XmlElement): XmlElement[] {
  const tables: XmlElement[] = [];
  const visit = (node: XmlNode) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      const name = localNameOf(child);
      if (name === "txbxcontent") continue;
      if (name === "tbl") {
        tables.push(child as XmlElement);
        continue;
      }
      visit(child);
    }
  };
  visit(cell);
  return tables;
}

function findTextboxTables(root: XmlNode): XmlElement[] {
  const tables: XmlElement[] = [];
  const visit = (node: XmlNode) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      const element = child as XmlElement;
      if (localNameOf(element) === "txbxcontent") {
        const collect = (container: XmlNode) => {
          for (let inner = container.firstChild; inner; inner = inner.nextSibling) {
            if (inner.nodeType !== 1) continue;
            if (localNameOf(inner) === "tbl") {
              tables.push(inner as XmlElement);
              continue;
            }
            collect(inner);
          }
        };
        collect(element);
        continue;
      }
      visit(element);
    }
  };
  visit(root);
  return tables;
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
  const grid = firstChildElement(tableElement, "tblgrid");
  const gridCount = grid ? childElements(grid, "gridcol").length : 0;
  const layout = computeWordTableRowGridLayout(rows, gridCount);
  const rowCount = layout.length;
  let colCount = 0;
  const covered = new Set<string>();
  const masters: Array<{ row: number; col: number; rowSpan: number; colSpan: number; cell: XmlElement }> = [];
  for (let rowIndex = 0; rowIndex < layout.length; rowIndex += 1) {
    for (const placed of layout[rowIndex]) {
      colCount = Math.max(colCount, placed.gridCol + placed.span);
      if (placed.vMerge === "continue" && covered.has(`${rowIndex}:${placed.gridCol}`)) continue;
      let rowSpan = 1;
      if (placed.vMerge === "restart") {
        for (let nextRow = rowIndex + 1; nextRow < layout.length; nextRow += 1) {
          const continuation = layout[nextRow].find((candidate) =>
            candidate.gridCol === placed.gridCol && candidate.vMerge === "continue",
          );
          if (!continuation) break;
          rowSpan += 1;
          covered.add(`${nextRow}:${placed.gridCol}`);
          for (let extraColumn = 1; extraColumn < placed.span; extraColumn += 1) {
            covered.add(`${nextRow}:${placed.gridCol + extraColumn}`);
          }
        }
      }
      masters.push({ row: rowIndex, col: placed.gridCol, rowSpan, colSpan: placed.span, cell: placed.cell });
    }
  }
  if (!masters.length || rowCount <= 0 || colCount <= 0) {
    acc.skip("empty-table", title);
    return { table: null, nested: [] };
  }
  const nested: ExtractedTable[] = [];
  const cells: TableCell[] = [];
  let hasText = false;
  const rowLabel = (index: number) => (options.language === "en" ? `row ${index + 1}` : `${index + 1}행`);
  const columnLabel = (index: number) => (options.language === "en" ? `column ${index + 1}` : `${index + 1}열`);
  for (const master of masters) {
    const baseParts = cellParagraphs(master.cell).map(collectParagraphText).filter(Boolean);
    const nestedParts: string[] = [];
    for (const nestedElement of findCellNestedTables(master.cell)) {
      const nestedTitle = `${title} (${rowLabel(master.row)} ${columnLabel(master.col)})`;
      const outcome = readTableElement(nestedElement, nestedTitle, acc, options);
      if (!outcome.table) {
        nested.push(...outcome.nested);
        continue;
      }
      if (options.nestedTables === "inline") {
        const flattened = formatNestedTableText(outcome.table);
        if (flattened) nestedParts.push(flattened);
      } else {
        nested.push(outcome.table, ...outcome.nested);
      }
    }
    const text = normalizeExtractedText([...baseParts, ...nestedParts].join("\n"));
    if (text) hasText = true;
    cells.push({ row: master.row, col: master.col, rowSpan: master.rowSpan, colSpan: master.colSpan, text });
  }
  const hasPicture = hasDescendant(tableElement, new Set(["drawing", "pict", "object"]));
  if (!hasText && hasPicture) {
    acc.skip("picture-table", title);
    return { table: null, nested };
  }
  if (!hasText) {
    acc.skip("empty-table", title);
    return { table: null, nested };
  }
  return {
    table: { title, rowCount, colCount, cells },
    nested,
  };
}

function addOutcome(outcome: TableReadOutcome, acc: ExtractionAccumulator): void {
  if (outcome.table) acc.add(outcome.table);
  for (const nested of outcome.nested) acc.add(nested);
}

export async function parseDocxTables(
  input: Uint8Array | ArrayBuffer,
  options: TableExtractionOptions,
): Promise<ExtractionResult> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const acc = new ExtractionAccumulator();
  if (isOleCompoundBytes(bytes)) {
    acc.skip("encrypted", "EncryptedPackage OLE container");
    return acc.result("unreadable", { errorCode: "ENCRYPTED_OFFICE" });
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
    const rawDocumentEntry = entries.find((entry) => !entry.directory && entry.filename === "word/document.xml");
    if (!rawDocumentEntry || rawDocumentEntry.directory) {
      acc.skip("corrupt", "missing word/document.xml");
      return acc.result("unreadable", { errorCode: "CORRUPT" });
    }
    const documentEntry = rawDocumentEntry as { getData: (writer: TextWriter) => Promise<string> };
    let xml: string;
    try {
      xml = await documentEntry.getData(new TextWriter());
    } catch (error) {
      acc.skip("corrupt", error instanceof Error ? error.message : String(error));
      return acc.result("unreadable", { errorCode: "CORRUPT" });
    }
    let root: XmlElement;
    try {
      root = parseXml(xml, "word/document.xml");
    } catch (error) {
      acc.skip("corrupt", error instanceof Error ? error.message : String(error));
      return acc.result("unreadable", { errorCode: "PARSE_FAILED" });
    }
    for (const _table of findTextboxTables(root)) acc.skip("textbox-table", "w:txbxContent");
    const body = (() => {
      const queue: XmlNode[] = [root];
      while (queue.length) {
        const current = queue.shift()!;
        for (let child = current.firstChild; child; child = child.nextSibling) {
          if (child.nodeType !== 1) continue;
          if (localNameOf(child) === "body") return child as XmlElement;
          queue.push(child);
        }
      }
      return root;
    })();
    let lastParagraphText = "";
    let tableNumber = 0;
    for (const block of iterWordStoryBlocks(body)) {
      const name = localNameOf(block);
      if (name === "p") {
        const text = collectParagraphText(block);
        if (text) lastParagraphText = text;
        continue;
      }
      if (name === "tbl") {
        tableNumber += 1;
        const title = lastParagraphText || defaultTableTitle(tableNumber, options.language);
        lastParagraphText = "";
        addOutcome(readTableElement(block, title, acc, options), acc);
      }
    }
    const hasBodyPicture = hasDescendant(body, new Set(["drawing", "pict", "object"]));
    if (acc.tables.length === 0 && !acc.truncated) {
      if (hasBodyPicture) acc.skip("picture-only-document");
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
