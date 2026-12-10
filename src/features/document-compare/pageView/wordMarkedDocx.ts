import JSZip from "jszip";
import { DOMParser, XMLSerializer, type Document as XmlDocument, type Element as XmlElement, type Node as XmlNode } from "@xmldom/xmldom";

import type { PageOverlayTarget, PageViewSide } from "./types.ts";

const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

// Elements that must appear AFTER <w:pPr>/<w:shd> in OOXML CT_PPr schema order.
const PPR_AFTER_SHD = new Set([
  "tabs",
  "suppressAutoHyphens",
  "kinsoku",
  "wordWrap",
  "overflowPunct",
  "topLinePunct",
  "autoSpaceDE",
  "autoSpaceDN",
  "bidi",
  "adjustRightInd",
  "snapToGrid",
  "spacing",
  "ind",
  "contextualSpacing",
  "mirrorIndents",
  "suppressOverlap",
  "jc",
  "textDirection",
  "textAlignment",
  "textboxTightWrap",
  "outlineLvl",
  "divId",
  "cnfStyle",
  "rPr",
  "sectPr",
  "pPrChange",
]);

// Elements that must appear AFTER <w:tcPr>/<w:shd> in OOXML CT_TcPr schema order.
const TCPR_AFTER_SHD = new Set([
  "noWrap",
  "tcMar",
  "textDirection",
  "tcFitText",
  "vAlign",
  "hideMark",
  "headers",
  "cellIns",
  "cellDel",
  "cellMerge",
  "tcPrChange",
]);

export interface MarkedDocxResult {
  markedBytes: Uint8Array;
  /** Map of target.id -> 6-digit uppercase hex RGB string (e.g. "FFD8D4"). */
  colorMap: Record<string, string>;
  markedCount: number;
}

interface PlacedCell {
  gridCol: number;
  span: number;
  cell: XmlElement;
  vMerge: "none" | "restart" | "continue";
}

function localNameOf(node: XmlNode): string {
  const el = node as XmlElement;
  if (typeof el.localName === "string" && el.localName) return el.localName;
  const name = el.nodeName || "";
  const colon = name.indexOf(":");
  return colon >= 0 ? name.slice(colon + 1) : name;
}

function isWElement(node: XmlNode | null | undefined, localName?: string): node is XmlElement {
  if (!node || node.nodeType !== 1) return false;
  const el = node as XmlElement;
  if (el.namespaceURI && el.namespaceURI !== W_NS) return false;
  if (!el.namespaceURI && !el.nodeName.startsWith("w:")) return false;
  return localName ? localNameOf(el) === localName : true;
}

function childWElements(parent: XmlNode, localName?: string): XmlElement[] {
  const out: XmlElement[] = [];
  for (let node = parent.firstChild; node; node = node.nextSibling) {
    if (isWElement(node, localName)) out.push(node);
  }
  return out;
}

function firstChildWElement(parent: XmlNode, localName: string): XmlElement | null {
  for (let node = parent.firstChild; node; node = node.nextSibling) {
    if (isWElement(node, localName)) return node;
  }
  return null;
}

function getWAttr(el: XmlElement, localName: string): string | null {
  const nsVal = el.getAttributeNS(W_NS, localName);
  if (nsVal !== null && nsVal !== "") return nsVal;
  const prefixed = el.getAttribute(`w:${localName}`);
  if (prefixed !== null && prefixed !== "") return prefixed;
  const plain = el.getAttribute(localName);
  return plain !== null && plain !== "" ? plain : null;
}

function getGridInteger(container: XmlElement | null, name: string, minimum: number, fallback: number | null): number | null {
  if (!container) return fallback;
  const node = firstChildWElement(container, name);
  if (!node) return fallback;
  const raw = getWAttr(node, "val");
  if (raw === null) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < minimum) return fallback;
  return parsed;
}

/**
 * Yields body-level `<w:p>` and `<w:tbl>` blocks in the exact same order as
 * `compare.py:_iter_story_blocks` (including unwrapping `<w:sdt>/<w:sdtContent>`).
 */
export function iterWordStoryBlocks(container: XmlElement): XmlElement[] {
  const blocks: XmlElement[] = [];
  const visit = (node: XmlElement) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (!isWElement(child)) continue;
      const name = localNameOf(child);
      if (name === "p" || name === "tbl") {
        blocks.push(child);
      } else if (name === "sdt") {
        const content = firstChildWElement(child, "sdtContent");
        if (content) visit(content);
      }
    }
  };
  visit(container);
  return blocks;
}

/**
 * Places each row's `<w:tc>` on the real `tblGrid` columns — exact TypeScript mirror of
 * `compare.py:_table_row_grid_layout`, including fail-closed fallback when row width > tblGrid.
 */
export function computeWordTableRowGridLayout(rows: XmlElement[], tblGridCount: number): PlacedCell[][] {
  const activeMergeSpans = new Map<number, number>();
  const rawLayout: Array<{ placed: PlacedCell[]; width: number }> = [];

  for (const row of rows) {
    const trPr = firstChildWElement(row, "trPr");
    const gridBefore = getGridInteger(trPr, "gridBefore", 0, 0) ?? 0;
    const gridAfter = getGridInteger(trPr, "gridAfter", 0, 0) ?? 0;
    const placed: PlacedCell[] = [];
    let column = gridBefore;

    for (const cell of childWElements(row, "tc")) {
      const tcPr = firstChildWElement(cell, "tcPr");
      const explicitSpan = getGridInteger(tcPr, "gridSpan", 1, null);
      const vMergeEl = tcPr ? firstChildWElement(tcPr, "vMerge") : null;
      let span: number;
      let vMerge: PlacedCell["vMerge"] = "none";

      if (!vMergeEl) {
        span = explicitSpan ?? 1;
        for (let c = column; c < column + span; c += 1) activeMergeSpans.delete(c);
      } else if (getWAttr(vMergeEl, "val") === "restart") {
        vMerge = "restart";
        span = explicitSpan ?? 1;
        for (let c = column; c < column + span; c += 1) activeMergeSpans.delete(c);
        activeMergeSpans.set(column, span);
      } else {
        vMerge = "continue";
        span = explicitSpan !== null ? explicitSpan : (activeMergeSpans.get(column) ?? 1);
        activeMergeSpans.set(column, span);
      }

      placed.push({ gridCol: column, span, cell, vMerge });
      column += span;
    }

    rawLayout.push({ placed, width: column + gridAfter });
  }

  if (tblGridCount > 0 && rawLayout.some((entry) => entry.width > tblGridCount)) {
    return rows.map((row) =>
      childWElements(row, "tc").map((cell, index) => ({
        gridCol: index,
        span: 1,
        cell,
        vMerge: "none" as const,
      })),
    );
  }

  return rawLayout.map((entry) => entry.placed);
}

/** Extracts all 6-digit hex color strings used in XML parts to prevent marker color collisions. */
export function collectUsedHexColors(xmlStrings: string[]): Set<string> {
  const used = new Set<string>();
  const hexAttrPattern = /(?:w:fill|w:color|val)="([0-9a-fA-F]{6})"/g;
  for (const xml of xmlStrings) {
    let match: RegExpExecArray | null;
    while ((match = hexAttrPattern.exec(xml)) !== null) {
      used.add(match[1].toUpperCase());
    }
  }
  return used;
}

function rgbDistanceInf(hexA: string, hexB: string): number {
  const a = Number.parseInt(hexA, 16);
  const b = Number.parseInt(hexB, 16);
  return Math.max(
    Math.abs(((a >> 16) & 0xff) - ((b >> 16) & 0xff)),
    Math.abs(((a >> 8) & 0xff) - ((b >> 8) & 0xff)),
    Math.abs((a & 0xff) - (b & 0xff)),
  );
}

/**
 * Generates `count` visually soft pastel RGB hex colors that do not collide with any
 * existing document color (keeping at least distance 2 from used colors, and spacing
 * marker colors by step 4 first so ±1 raster quantization cannot collide).
 */
export function pickDistinctMarkerColors(
  usedHexColors: Set<string>,
  count: number,
  side: PageViewSide,
): string[] {
  const chosen: string[] = [];
  if (count <= 0) return chosen;
  const reserved = new Set<string>([...usedHexColors].map((c) => c.toUpperCase()));

  const isSafe = (hex: string, minDistFromUsed: number) => {
    if (reserved.has(hex)) return false;
    if (minDistFromUsed > 0) {
      for (const existing of usedHexColors) {
        if (rgbDistanceInf(hex, existing) < minDistFromUsed) return false;
      }
    }
    return true;
  };

  const toHex = (r: number, g: number, b: number) =>
    ((r << 16) | (g << 8) | b).toString(16).toUpperCase().padStart(6, "0");

  // Pass 1: well-spaced pastel palette (step 4, min distance 2 from existing doc colors)
  // Pass 2: denser pastel palette (step 2) if a document has > 300 changes
  const passes: Array<{ step: number; minUsedDist: number }> = [
    { step: 4, minUsedDist: 2 },
    { step: 2, minUsedDist: 1 },
    { step: 1, minUsedDist: 0 },
  ];

  for (const { step, minUsedDist } of passes) {
    if (chosen.length >= count) break;
    if (side === "before") {
      // Soft blue pastel cube
      for (let b = 0xfc; b >= 0xe4 && chosen.length < count; b -= step) {
        for (let g = 0xe8; g >= 0xc8 && chosen.length < count; g -= step) {
          for (let r = 0xdc; r >= 0xb8 && chosen.length < count; r -= step) {
            const hex = toHex(r, g, b);
            if (isSafe(hex, minUsedDist)) {
              reserved.add(hex);
              chosen.push(hex);
            }
          }
        }
      }
    } else {
      // Soft pink/coral pastel cube
      for (let r = 0xfc; r >= 0xe4 && chosen.length < count; r -= step) {
        for (let g = 0xde; g >= 0xbc && chosen.length < count; g -= step) {
          for (let b = 0xda; b >= 0xb8 && chosen.length < count; b -= step) {
            const hex = toHex(r, g, b);
            if (isSafe(hex, minUsedDist)) {
              reserved.add(hex);
              chosen.push(hex);
            }
          }
        }
      }
    }
  }

  return chosen;
}

/** Parses 1-based Word body paragraph number from location strings or explicit 0-based index. */
export function resolveWordParagraphOneBased(
  location: string,
  explicitZeroBased?: number,
): number | null {
  if (typeof explicitZeroBased === "number" && Number.isInteger(explicitZeroBased) && explicitZeroBased >= 0) {
    return explicitZeroBased + 1;
  }
  const text = location.trim();
  if (!text) return null;
  // Korean: "본문 3번째 문단", "1쪽 3문단"
  const koBody = /본문\s*(\d+)\s*번째\s*문단/.exec(text);
  if (koBody) return Number.parseInt(koBody[1], 10);
  // English: "Body paragraph 3"
  const enBody = /Body\s+paragraph\s+(\d+)/i.exec(text);
  if (enBody) return Number.parseInt(enBody[1], 10);
  // Generic paragraph fallback (only when not inside a table/header/footer/note)
  if (!/표|table|머리말|꼬리말|header|footer|각주|미주|footnote|endnote/i.test(text)) {
    const koPara = /(\d+)\s*문단/.exec(text);
    if (koPara) return Number.parseInt(koPara[1], 10);
    const enPara = /paragraph\s+(\d+)/i.exec(text);
    if (enPara) return Number.parseInt(enPara[1], 10);
  }
  return null;
}

function setShadingInOrder(doc: XmlDocument, pr: XmlElement, fillHex: string, afterSet: Set<string>) {
  for (const existing of childWElements(pr, "shd")) {
    pr.removeChild(existing);
  }
  const shd = doc.createElementNS(W_NS, "w:shd");
  shd.setAttributeNS(W_NS, "w:val", "clear");
  shd.setAttributeNS(W_NS, "w:color", "auto");
  shd.setAttributeNS(W_NS, "w:fill", fillHex);

  let anchor: XmlNode | null = null;
  for (let child = pr.firstChild; child; child = child.nextSibling) {
    if (isWElement(child) && afterSet.has(localNameOf(child))) {
      anchor = child;
      break;
    }
  }
  if (anchor) pr.insertBefore(shd, anchor);
  else pr.appendChild(shd);
}

function ensurePropertyElement(doc: XmlDocument, parent: XmlElement, tagName: "pPr" | "tcPr"): XmlElement {
  const existing = firstChildWElement(parent, tagName);
  if (existing) return existing;
  const created = doc.createElementNS(W_NS, `w:${tagName}`);
  if (parent.firstChild) parent.insertBefore(created, parent.firstChild);
  else parent.appendChild(created);
  return created;
}

/** Strips run-level shading/highlight inside a marked element (display copy only) so marker pixels stay visible. */
function clearConflictingRunShading(container: XmlElement) {
  const visit = (node: XmlElement) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (!isWElement(child)) continue;
      const name = localNameOf(child);
      if (name === "rPr") {
        for (const sub of [...childWElements(child, "shd"), ...childWElements(child, "highlight")]) {
          child.removeChild(sub);
        }
      } else if (name !== "tbl") {
        // Do not recurse into nested tables when marking an outer cell/paragraph
        visit(child);
      }
    }
  };
  visit(container);
}

/**
 * Builds an in-memory display copy of a DOCX archive where each changed paragraph and table cell
 * on `side` is painted with a unique pastel `<w:shd>` background color.
 * The caller's input bytes are never mutated.
 */
export async function createMarkedDocxCopy(
  docxBytes: Uint8Array | ArrayBuffer,
  side: PageViewSide,
  targets: PageOverlayTarget[],
): Promise<MarkedDocxResult> {
  const inputCopy = docxBytes instanceof Uint8Array ? docxBytes.slice() : new Uint8Array(docxBytes.slice(0));
  const zip = await JSZip.loadAsync(inputCopy);
  const docFile = zip.file("word/document.xml");
  if (!docFile) {
    throw new Error("DOCX archive is missing word/document.xml.");
  }

  const documentXml = await docFile.async("string");
  const extraXmlParts: string[] = [documentXml];
  for (const partName of ["word/styles.xml", "word/theme/theme1.xml"]) {
    const part = zip.file(partName);
    if (part) extraXmlParts.push(await part.async("string"));
  }
  const usedColors = collectUsedHexColors(extraXmlParts);

  // Build lookup tables for targets that exist on this side
  const paragraphTargetIds = new Map<number, string>();
  const cellTargetIds = new Map<string, string>();
  const activeTargetIds: string[] = [];

  for (const target of targets) {
    if (target.sourceRef.where === "paragraph") {
      const loc = side === "before" ? target.sourceRef.beforeLocation : target.sourceRef.afterLocation;
      const explicitIdx = side === "before" ? target.sourceRef.beforeParagraphIndex : target.sourceRef.afterParagraphIndex;
      const oneBased = resolveWordParagraphOneBased(loc, explicitIdx);
      if (oneBased !== null && !paragraphTargetIds.has(oneBased)) {
        paragraphTargetIds.set(oneBased, target.id);
        activeTargetIds.push(target.id);
      }
    } else {
      const tIdx = side === "before" ? target.sourceRef.beforeTableIndex : target.sourceRef.afterTableIndex;
      const row = side === "before" ? target.sourceRef.beforeRow : target.sourceRef.afterRow;
      const col = side === "before" ? target.sourceRef.beforeCol : target.sourceRef.afterCol;
      if (tIdx !== null && row !== null && col !== null) {
        const key = `${tIdx}:${row}:${col}`;
        if (!cellTargetIds.has(key)) {
          cellTargetIds.set(key, target.id);
          activeTargetIds.push(target.id);
        }
      }
    }
  }

  const palette = pickDistinctMarkerColors(usedColors, activeTargetIds.length, side);
  const colorMap: Record<string, string> = {};
  activeTargetIds.forEach((id, index) => {
    if (palette[index]) colorMap[id] = palette[index];
  });

  if (activeTargetIds.length === 0) {
    return { markedBytes: inputCopy, colorMap, markedCount: 0 };
  }

  const doc = new DOMParser().parseFromString(documentXml, "application/xml");
  const root = doc.documentElement;
  const body = root ? firstChildWElement(root, "body") : null;
  if (!body) {
    throw new Error("DOCX word/document.xml is missing w:body.");
  }

  let paragraphNo = 0;
  let tableIdx = 0;
  let markedCount = 0;
  const appliedColorMap: Record<string, string> = {};

  for (const block of iterWordStoryBlocks(body)) {
    const name = localNameOf(block);
    if (name === "p") {
      paragraphNo += 1;
      const targetId = paragraphTargetIds.get(paragraphNo);
      if (targetId && colorMap[targetId]) {
        const fill = colorMap[targetId];
        const pPr = ensurePropertyElement(doc, block, "pPr");
        setShadingInOrder(doc, pPr, fill, PPR_AFTER_SHD);
        clearConflictingRunShading(block);
        appliedColorMap[targetId] = fill;
        markedCount += 1;
      }
    } else if (name === "tbl") {
      const currentTableIdx = tableIdx;
      tableIdx += 1;
      const rows = childWElements(block, "tr");
      const tblGrid = firstChildWElement(block, "tblGrid");
      const tblGridCount = tblGrid ? childWElements(tblGrid, "gridCol").length : 0;
      const gridLayout = computeWordTableRowGridLayout(rows, tblGridCount);

      // Track active marked vertical merges by grid column so continuation cells get painted too
      const activeMarkedVMerge = new Map<number, string>();

      for (let r = 0; r < gridLayout.length; r += 1) {
        const rowCells = gridLayout[r];
        for (const placed of rowCells) {
          const key = `${currentTableIdx}:${r}:${placed.gridCol}`;
          const targetId = cellTargetIds.get(key);
          let fill: string | undefined;

          if (targetId && colorMap[targetId]) {
            fill = colorMap[targetId];
            appliedColorMap[targetId] = fill;
            markedCount += 1;
            if (placed.vMerge === "restart") {
              activeMarkedVMerge.set(placed.gridCol, fill);
            } else {
              activeMarkedVMerge.delete(placed.gridCol);
            }
          } else if (placed.vMerge === "continue" && activeMarkedVMerge.has(placed.gridCol)) {
            fill = activeMarkedVMerge.get(placed.gridCol);
          } else {
            activeMarkedVMerge.delete(placed.gridCol);
          }

          if (fill) {
            const tcPr = ensurePropertyElement(doc, placed.cell, "tcPr");
            setShadingInOrder(doc, tcPr, fill, TCPR_AFTER_SHD);
            // Also clear paragraph/run shading inside the cell so cell shading is unobstructed
            for (const p of childWElements(placed.cell, "p")) {
              const pPr = firstChildWElement(p, "pPr");
              if (pPr) {
                for (const pShd of childWElements(pPr, "shd")) pPr.removeChild(pShd);
              }
              clearConflictingRunShading(p);
            }
          }
        }
      }
    }
  }

  const serialized = new XMLSerializer().serializeToString(doc);
  zip.file("word/document.xml", serialized);
  const markedBytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
  return { markedBytes, colorMap: appliedColorMap, markedCount };
}
