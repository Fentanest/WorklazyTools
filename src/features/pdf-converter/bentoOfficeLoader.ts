import { WorkerBrowserConverter, type InputFormat } from "@matbee/libreoffice-converter/browser";
import { ChunkedAssetError, fetchChunkedAssetBytes, sha256Hex } from "../../lib/chunkedAssetLoader.ts";
import { ensureVendorCoiServiceWorker } from "../../lib/vendorCoiServiceWorker.ts";
import { hasOleCompoundSignatureBytes, hasSpreadsheetMlSignature } from "../spreadsheet-core/signatures.ts";

// Adapted from BentoPDF src/js/utils/libreoffice-loader.ts at
// 3a5f146d1b89d54dc7ca576aa6797c8bd3e42b97. The package is pinned to
// @matbee/libreoffice-converter 2.3.1 and all runtime assets come from that
// package. This variant owns its Blob URLs and supports aborting initialization.
export interface BentoProgressDetail {
  phase: "downloading" | "initializing" | "converting";
  loaded?: number;
  total?: number;
  fileNumber?: number;
  fileCount?: number;
}

export class BentoConvertError extends Error {
  readonly recoverable: boolean;

  constructor(message: string, recoverable: boolean, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "BentoConvertError";
    this.recoverable = recoverable;
  }
}

export class BentoOfficeLoader {
  private converter: WorkerBrowserConverter | undefined;
  private initializing: Promise<void> | undefined;
  private readonly urls = new Set<string>();
  private readonly controller = new AbortController();
  private readonly downloadProgress = new Map<string, { loaded: number; total: number }>();
  private lastProgress = 0;

  private readonly assetBase: string;
  private report: (percent: number, detail?: BentoProgressDetail) => void;

  constructor(assetBase: string, report: (percent: number, detail?: BentoProgressDetail) => void) {
    this.assetBase = assetBase;
    this.report = report;
  }

  setProgress(report: (percent: number, detail?: BentoProgressDetail) => void) {
    this.report = report;
    this.lastProgress = this.converter?.isReady() ? 90 : 0;
  }

  async initialize() {
    if (this.converter?.isReady()) return;
    if (this.initializing) return this.initializing;
    this.initializing = this.initializeOnce();
    try { await this.initializing; }
    catch (error) { this.dispose(); throw error; }
    finally { this.initializing = undefined; }
  }

  private async initializeOnce() {
    this.downloadProgress.clear();
    const wasm = this.objectUrl("soffice.wasm.gz", "application/wasm");
    const data = this.objectUrl("soffice.data.gz", "application/octet-stream");
    let wasmUrl: string;
    let dataUrl: string;
    try {
      [wasmUrl, dataUrl] = await Promise.all([wasm, data]);
    } catch (error) {
      this.controller.abort();
      await Promise.allSettled([wasm, data]);
      throw error;
    }
    this.controller.signal.throwIfAborted();
    this.emit(60, { phase: "initializing" });
    this.controller.signal.throwIfAborted();
    const base = new URL(this.assetBase);
    await ensureVendorCoiServiceWorker(import.meta.env?.BASE_URL ?? "/", new URL("browser.worker.global.js", base).href);
    this.controller.signal.throwIfAborted();
    const converter = new WorkerBrowserConverter({
      sofficeJs: new URL("soffice.js", base).href,
      sofficeWasm: wasmUrl,
      sofficeData: dataUrl,
      sofficeWorkerJs: new URL("soffice.worker.js", base).href,
      // Invalidate previously cached workers that can exhaust the ready pthread pool.
      browserWorkerJs: new URL("browser.worker.global.js?worklazy=native-threads-1", base).href,
      onProgress: info => {
        const converting = info.phase === "converting" && Boolean(this.converter?.isReady());
        this.emit(
          converting ? Math.min(99, 91 + Math.round(info.percent * .08)) : Math.min(89, 60 + Math.round(info.percent * .29)),
          { phase: converting ? "converting" : "initializing" },
        );
      },
    });
    this.converter = converter;
    await converter.initialize();
    this.controller.signal.throwIfAborted();
    this.emit(90, { phase: "initializing" });
    this.controller.signal.throwIfAborted();
  }

  async convert(file: File, outputFormat: "pdf" | "xlsx" = "pdf"): Promise<Uint8Array> {
    await this.initialize();
    this.controller.signal.throwIfAborted();
    const extension = file.name.split(".").at(-1)?.toLowerCase() ?? "";
    if (!["doc", "docx", "xls", "xlsx", "ppt", "pptx"].includes(extension)) throw new Error("unsupported-office-format");
    const bytes = new Uint8Array(await file.arrayBuffer());
    this.controller.signal.throwIfAborted();
    if (extension === "xls" && hasOleCompoundSignatureBytes(bytes) && !validateOleSpreadsheetIntegrity(bytes)) {
      throw new BentoConvertError("convert-failed", true);
    }
    let converted: Uint8Array;
    try {
      const spreadsheetMl = extension === "xls" && hasSpreadsheetMlSignature(bytes);
      const inputBytes = spreadsheetMl ? await normalizeSpreadsheetMl(bytes) : bytes;
      if (spreadsheetMl && outputFormat === "xlsx") {
        this.verifyOutput(inputBytes, "xlsx");
        return inputBytes;
      }
      const inputFormat = (spreadsheetMl ? "xlsx" : extension) as InputFormat;
      const inputName = spreadsheetMl ? file.name.replace(/\.[^.]+$/, ".xlsx") : file.name;
      const result = await this.converter!.convert(inputBytes, { outputFormat, inputFormat }, inputName);
      converted = result.data;
      this.verifyOutput(converted, outputFormat);
    } catch (reason) {
      throw await this.classifyFailure(reason);
    }
    // Upstream sends the result before its `finally` destroys the LOK document.
    // A queued ping is handled only after that cleanup returns.
    if (!await this.waitForCleanup(10_000)) throw new BentoConvertError("office-operation-timeout", false);
    return converted;
  }

  private verifyOutput(bytes: Uint8Array, outputFormat: "pdf" | "xlsx") {
    if (outputFormat === "pdf") {
      if (bytes.length < 5 || new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") {
        throw new Error("office-convert-verification-failed");
      }
      return;
    }
    if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
      throw new Error("office-convert-verification-failed");
    }
  }

  private async classifyFailure(reason: unknown): Promise<Error> {
    if (this.controller.signal.aborted || isAbortError(reason)) {
      return reason instanceof Error ? reason : new DOMException("Cancelled", "AbortError");
    }
    if (reason instanceof BentoConvertError) return reason;
    const message = conversionFailureMessage(reason);
    if (message === "office-operation-timeout") return new BentoConvertError(message, false, { cause: reason });
    const alive = Boolean(this.converter?.isReady()) && await this.waitForCleanup(10_000);
    return new BentoConvertError(message, alive, { cause: reason });
  }

  private async waitForCleanup(timeoutMs: number): Promise<boolean> {
    const pending = (this.converter as unknown as {
      sendMessage(type: string): Promise<unknown>;
    }).sendMessage("worklazy-ping").then(() => true, () => false);
    let timer: number | undefined;
    const timeout = new Promise<boolean>(resolve => {
      timer = window.setTimeout(() => resolve(false), timeoutMs);
    });
    try { return await Promise.race([pending, timeout]); }
    finally { if (timer !== undefined) clearTimeout(timer); }
  }

  dispose() {
    this.controller.abort();
    // WorkerBrowserConverter.destroy() awaits a worker message and cannot be
    // used for a forced cancellation. Terminate its actual owned Worker.
    const runtime = this.converter as unknown as {
      worker?: Worker | null;
      pendingRequests?: Map<number, { reject: (error: Error) => void }>;
    } | undefined;
    if (runtime?.pendingRequests) {
      for (const pending of runtime.pendingRequests.values()) pending.reject(new DOMException("Cancelled", "AbortError"));
      runtime.pendingRequests.clear();
    }
    try { runtime?.worker?.terminate(); }
    catch { /* The Worker may already be gone after an initialization error. */ }
    this.converter = undefined;
    for (const url of this.urls) URL.revokeObjectURL(url);
    this.urls.clear();
  }

  private emit(value: number, detail?: BentoProgressDetail) {
    if (value > this.lastProgress) {
      this.lastProgress = value;
      this.report(value, detail);
    }
  }

  private reportDownload(name: string, loaded: number, total: number) {
    this.downloadProgress.set(name, { loaded, total });
    if (this.downloadProgress.size < 2) return;
    let loadedTotal = 0;
    let totalBytes = 0;
    for (const progress of this.downloadProgress.values()) {
      loadedTotal += progress.loaded;
      totalBytes += progress.total;
    }
    const percent = 2 + Math.min(57, Math.floor((loadedTotal / Math.max(1, totalBytes)) * 57));
    const activeIndex = [...this.downloadProgress.values()].findIndex((progress) => progress.loaded < progress.total);
    this.emit(percent, {
      phase: "downloading",
      loaded: loadedTotal,
      total: totalBytes,
      fileNumber: activeIndex >= 0 ? activeIndex + 1 : this.downloadProgress.size,
      fileCount: this.downloadProgress.size,
    });
  }

  private async objectUrl(name: string, mimeType: string) {
    try {
      let result;
      try {
        result = await fetchChunkedAssetBytes(new URL(`${name}.parts.json`, this.assetBase).href, {
          signal: this.controller.signal,
          onProgress: ({ loaded, total }) => this.reportDownload(name, loaded, total),
        });
      } catch (error) {
        if (typeof error === "object" && error !== null && (error as { name?: unknown }).name === "AbortError") throw error;
        if (error instanceof ChunkedAssetError) throw new Error("asset-download-failed");
        throw new Error("asset-download-failed");
      }
      const { bytes, manifest } = result;
      this.reportDownload(name, manifest.totalBytes, manifest.totalBytes);
      let outputBytes = bytes;
      if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
        if (!manifest.uncompressedSha256) throw new Error("asset-download-failed");
        const decompressed = new Uint8Array(await new Response(
          new Blob([bytes as unknown as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"), { signal: this.controller.signal }),
        ).arrayBuffer());
        if (await sha256Hex(decompressed) !== manifest.uncompressedSha256) throw new Error("asset-download-failed");
        outputBytes = decompressed;
      }
      this.controller.signal.throwIfAborted();
      const url = URL.createObjectURL(new Blob([outputBytes as unknown as BlobPart], { type: mimeType }));
      this.urls.add(url);
      return url;
    } catch (error) {
      if (typeof error === "object" && error !== null && (error as { name?: unknown }).name === "AbortError") throw error;
      throw new Error("asset-download-failed");
    }
  }
}

function isAbortError(reason: unknown): boolean {
  return typeof reason === "object" && reason !== null && (reason as { name?: unknown }).name === "AbortError";
}

function conversionFailureMessage(reason: unknown): string {
  if (reason instanceof Error && (reason.message === "office-convert-verification-failed" || reason.message === "office-operation-timeout" || reason.message === "convert-failed")) {
    return reason.message;
  }
  return "convert-failed";
}

type XmlDomParserLike = {
  parseFromString(source: string, mimeType: "application/xml"): Document;
};

async function resolveXmlDomParser(): Promise<XmlDomParserLike> {
  if (typeof globalThis.DOMParser !== "undefined") {
    return new globalThis.DOMParser();
  }
  const { DOMParser: NodeDomParser } = await import("@xmldom/xmldom");
  return new NodeDomParser() as unknown as XmlDomParserLike;
}

const SPREADSHEET_ML_NAMED_FORMATS: Record<string, string | null> = {
  general: null,
  "general number": "0.############",
  "general date": "m/d/yyyy h:mm",
  "long date": "dddd, mmmm dd, yyyy",
  "medium date": "dd-mmm-yy",
  "short date": "m/d/yyyy",
  "long time": "h:mm:ss AM/PM",
  "medium time": "h:mm AM/PM",
  "short time": "hh:mm",
  currency: "$#,##0.00;($#,##0.00)",
  "euro currency": "[$€-2] #,##0.00;([$€-2] #,##0.00)",
  fixed: "0.00",
  standard: "#,##0.00",
  percent: "0.00%",
  scientific: "0.00E+00",
  "yes/no": "\"Yes\";\"Yes\";\"No\"",
  "true/false": "\"True\";\"True\";\"False\"",
  "on/off": "\"On\";\"On\";\"Off\"",
};

function resolveSpreadsheetMlNumberFormat(format: string | undefined): string | null | undefined {
  if (!format) return undefined;
  const key = format.trim().toLowerCase();
  if (!key) return undefined;
  if (Object.prototype.hasOwnProperty.call(SPREADSHEET_ML_NAMED_FORMATS, key)) {
    return SPREADSHEET_ML_NAMED_FORMATS[key];
  }
  return format;
}

export async function normalizeSpreadsheetMl(bytes: Uint8Array): Promise<Uint8Array> {
  const [{ readSpreadsheetMlWorkbook }, { default: JSZip }, domParser] = await Promise.all([
    import("../excel-merger/excelWorkerHelpers.ts"),
    import("jszip"),
    resolveXmlDomParser(),
  ]);
  const workbook = readSpreadsheetMlWorkbook(bytes);
  applySpreadsheetMlStyles(workbook, new TextDecoder("utf-8").decode(bytes), domParser);
  const rawXlsx = new Uint8Array(await workbook.xlsx.writeBuffer());
  const archive = await JSZip.loadAsync(rawXlsx);
  const stylesFile = archive.file("xl/styles.xml");
  if (stylesFile) {
    // ExcelJS writes default font 0 with `<color theme="1"/>` while emitting `xl/theme/theme1.xml`
    // in `<a:dk1>, <a:lt1>` order where index 1 resolves to `FFFFFF` in LibreOffice Calc and theme bakers.
    const stylesXml = await stylesFile.async("string");
    const normalizedStylesXml = stylesXml.replace(
      /<color\b(?=[^>]*\btheme=(?:"1"|'1'))[^>]*\/>/gi,
      '<color rgb="FF000000"/>',
    );
    if (normalizedStylesXml !== stylesXml) {
      archive.file("xl/styles.xml", normalizedStylesXml);
      return await archive.generateAsync({ type: "uint8array" });
    }
  }
  return rawXlsx;
}

function applySpreadsheetMlStyles(
  workbook: { worksheets: any[]; getWorksheet(name?: string): any },
  xml: string,
  domParser: XmlDomParserLike,
) {
  let document: Document;
  try {
    document = domParser.parseFromString(xml, "application/xml");
  } catch {
    return;
  }
  if (document.getElementsByTagName("parsererror").length) return;
  const styleElements = new Map<string, Element>();
  for (const element of elementsByLocalName(document, "Style")) {
    const id = attribute(element, "ID");
    if (id) styleElements.set(id, element);
  }
  const cache = new Map<string, Record<string, any>>();
  const resolveStyle = (id: string, seen = new Set<string>()): Record<string, any> => {
    const cached = cache.get(id);
    if (cached) return cached;
    const element = styleElements.get(id);
    if (!element || seen.has(id)) return {};
    seen.add(id);
    const parentId = attribute(element, "Parent");
    const style = parentId ? { ...resolveStyle(parentId, seen) } : {};
    for (const child of childrenByLocalName(element)) {
      switch (child.localName) {
        case "Font": {
          const font = parseSpreadsheetMlFont(child);
          style.font = { ...(style.font ?? {}), ...font };
          break;
        }
        case "Interior": {
          const fill = parseSpreadsheetMlFill(child);
          if (fill) style.fill = fill;
          break;
        }
        case "Alignment": {
          style.alignment = { ...(style.alignment ?? {}), ...parseSpreadsheetMlAlignment(child) };
          break;
        }
        case "Borders": {
          const borders = parseSpreadsheetMlBorders(child);
          if (Object.keys(borders).length) style.borders = { ...(style.borders ?? {}), ...borders };
          break;
        }
        case "NumberFormat": {
          const mapped = resolveSpreadsheetMlNumberFormat(attribute(child, "Format"));
          if (mapped === null) {
            delete style.numFmt;
            style.clearNumFmt = true;
          } else if (mapped !== undefined) {
            style.numFmt = mapped;
            delete style.clearNumFmt;
          }
          break;
        }
      }
    }
    if (style.font && !style.font.color) {
      style.font = { ...style.font, color: { argb: "FF000000" } };
    }
    cache.set(id, style);
    return style;
  };

  const worksheets = elementsByLocalName(document, "Worksheet");
  for (const [worksheetIndex, worksheetElement] of worksheets.entries()) {
    const name = attribute(worksheetElement, "Name");
    const worksheet = (name ? workbook.getWorksheet(name) : undefined) ?? workbook.worksheets[worksheetIndex];
    if (!worksheet) continue;
    let rowNumber = 0;
    const table = childrenByLocalName(worksheetElement).find((child) => child.localName === "Table");
    if (!table) continue;
    for (const row of childrenByLocalName(table)) {
      if (row.localName !== "Row") continue;
      const rowIndex = Number(attribute(row, "Index"));
      rowNumber = Number.isInteger(rowIndex) && rowIndex > 0 ? rowIndex : rowNumber + 1;
      const rowStyleId = attribute(row, "StyleID");
      let columnNumber = 0;
      for (const cell of childrenByLocalName(row)) {
        if (cell.localName !== "Cell") continue;
        const cellIndex = Number(attribute(cell, "Index"));
        columnNumber = Number.isInteger(cellIndex) && cellIndex > 0 ? cellIndex : columnNumber + 1;
        const styleId = attribute(cell, "StyleID") ?? rowStyleId;
        if (!styleId || !styleElements.has(styleId)) continue;
        const style = resolveStyle(styleId);
        const target = worksheet.getCell(rowNumber, columnNumber);
        if (style.font) target.font = style.font;
        if (style.fill) target.fill = style.fill;
        if (style.alignment) target.alignment = style.alignment;
        if (style.borders) target.border = style.borders;
        if (style.numFmt) target.numFmt = style.numFmt;
        else if (style.clearNumFmt && target.style) delete target.style.numFmt;
      }
    }
  }
}

function elementsByLocalName(root: Document | Element, name: string): Element[] {
  return Array.from(root.getElementsByTagName("*")).filter((element) => element.localName === name);
}

function childrenByLocalName(element: Element): Element[] {
  return Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1);
}

function attribute(element: Element, name: string): string | undefined {
  const direct = element.getAttribute(`ss:${name}`) ?? element.getAttribute(name);
  if (direct !== null) return direct;
  for (const item of Array.from(element.attributes)) if (item.localName === name) return item.value;
  return undefined;
}

function parseSpreadsheetMlColor(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const hex = value.trim().replace(/^#/, "");
  if (/^[0-9a-f]{6}$/i.test(hex)) return `FF${hex.toUpperCase()}`;
  if (/^[0-9a-f]{8}$/i.test(hex)) return hex.toUpperCase();
  return undefined;
}

function parseSpreadsheetMlFont(element: Element): Record<string, unknown> {
  const font: Record<string, unknown> = {};
  const name = attribute(element, "FontName") ?? attribute(element, "Name");
  if (name) font.name = name;
  const size = Number(attribute(element, "Size"));
  if (Number.isFinite(size) && size > 0) font.size = size;
  if (["1", "true", "on"].includes((attribute(element, "Bold") ?? "").toLowerCase())) font.bold = true;
  if (["1", "true", "on"].includes((attribute(element, "Italic") ?? "").toLowerCase())) font.italic = true;
  if (["1", "true", "on"].includes((attribute(element, "StrikeThrough") ?? "").toLowerCase())) font.strike = true;
  const underline = (attribute(element, "Underline") ?? "").toLowerCase();
  if (underline && underline !== "none") font.underline = underline === "double" ? "double" : "single";
  const rawColor = attribute(element, "Color");
  const color = rawColor?.trim().toLowerCase() === "automatic"
    ? "FF000000"
    : parseSpreadsheetMlColor(rawColor);
  if (color) font.color = { argb: color };
  return font;
}

function parseSpreadsheetMlFill(element: Element): Record<string, unknown> | undefined {
  const rawColor = attribute(element, "Color");
  const rawPatternAttr = attribute(element, "Pattern");
  if (!rawColor && !rawPatternAttr) return undefined;
  const color = parseSpreadsheetMlColor(rawColor);
  const rawPattern = (rawPatternAttr ?? "Solid").toLowerCase();
  if (!rawPattern || rawPattern === "none") return undefined;
  if (!color && rawPattern === "solid") return undefined;
  const patterns: Record<string, string> = {
    solid: "solid",
    none: "none",
    gray125: "gray125",
    gray0625: "gray0625",
    gray50: "mediumGray",
    gray75: "darkGray",
    gray25: "lightGray",
    gray40: "mediumGray",
  };
  const pattern = patterns[rawPattern] ?? rawPattern;
  const fill: Record<string, unknown> = { type: "pattern", pattern };
  if (color) fill.fgColor = { argb: color };
  return fill;
}

function parseSpreadsheetMlAlignment(element: Element): Record<string, unknown> {
  const alignment: Record<string, unknown> = {};
  const horizontal = attribute(element, "Horizontal");
  if (horizontal) alignment.horizontal = horizontal === "CenterAcrossSelection" ? "centerContinuous" : horizontal.toLowerCase();
  const vertical = attribute(element, "Vertical");
  if (vertical) alignment.vertical = vertical.toLowerCase();
  for (const [attr, key] of [["WrapText", "wrapText"], ["ShrinkToFit", "shrinkToFit"], ["JustifyLastLine", "justifyLastLine"]] as const) {
    const value = (attribute(element, attr) ?? "").toLowerCase();
    if (["1", "true", "on"].includes(value)) alignment[key] = true;
  }
  const indent = Number(attribute(element, "Indent"));
  if (Number.isInteger(indent) && indent > 0) alignment.indent = indent;
  return alignment;
}

function parseSpreadsheetMlBorders(element: Element): Record<string, unknown> {
  const borders: Record<string, unknown> = {};
  for (const border of childrenByLocalName(element)) {
    if (border.localName !== "Border") continue;
    const position = (attribute(border, "Position") ?? "").toLowerCase();
    const lineStyle = (attribute(border, "LineStyle") ?? "").toLowerCase();
    if (!position || !lineStyle || lineStyle === "none") continue;
    const weight = Number(attribute(border, "Weight") ?? "1");
    const styles: Record<string, string> = {
      continuous: weight >= 3 ? "thick" : weight === 2 ? "medium" : "thin",
      solid: weight >= 3 ? "thick" : weight === 2 ? "medium" : "thin",
      dash: "dashed",
      dot: "dotted",
      dashdot: "dashDot",
      dashdotdot: "dashDotDot",
      double: "double",
      hair: "hair",
    };
    const side = position === "diagonalleft" || position === "diagonalright" ? "diagonal" : position;
    const entry: Record<string, unknown> = { style: styles[lineStyle] ?? "thin" };
    const color = parseSpreadsheetMlColor(attribute(border, "Color"));
    if (color) entry.color = { argb: color };
    borders[side] = entry;
  }
  return borders;
}

const OLE_CFB_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const;
const CFB_MAX_REG_SECT = 0xfffffffa;
const CFB_END_OF_CHAIN = 0xfffffffe;
const CFB_FREE_SECT = 0xffffffff;

function isBiffBofRecord(recordId: number): boolean {
  return recordId === 0x0809 || recordId === 0x0409 || recordId === 0x0209 || recordId === 0x0009;
}

/** Verify MS-CFB sector chains and BIFF Workbook/Book substream boundaries before invoking LibreOffice WASM. */
export function validateOleSpreadsheetIntegrity(bytes: Uint8Array): boolean {
  if (bytes.length < 512) return false;
  for (let index = 0; index < OLE_CFB_SIGNATURE.length; index += 1) {
    if (bytes[index] !== OLE_CFB_SIGNATURE[index]) return false;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sectorShift = view.getUint16(0x1e, true);
  if (sectorShift !== 9 && sectorShift !== 12) return false;
  const miniSectorShift = view.getUint16(0x20, true);
  if (miniSectorShift !== 6) return false;

  const sectorSize = 1 << sectorShift;
  const miniSectorSize = 1 << miniSectorShift;
  const headerSize = sectorSize;
  if (bytes.length - headerSize < sectorSize) return false;

  const totalFullSectors = Math.floor((bytes.length - headerSize) / sectorSize);
  const isValidPhysicalSector = (secId: number): boolean => (
    secId >= 0
    && secId <= CFB_MAX_REG_SECT
    && secId < totalFullSectors
    && headerSize + (secId + 1) * sectorSize <= bytes.length
  );

  const numFatSectors = view.getUint32(0x2c, true);
  const firstDirSecId = view.getUint32(0x30, true);
  const miniStreamCutoffSize = view.getUint32(0x38, true);
  const firstMiniFatSecId = view.getUint32(0x3c, true);
  const numMiniFatSectors = view.getUint32(0x40, true);
  const firstDifatSecId = view.getUint32(0x44, true);
  const numDifatSectors = view.getUint32(0x48, true);

  if (numFatSectors === 0 || numFatSectors > totalFullSectors || miniStreamCutoffSize === 0) return false;
  if (!isValidPhysicalSector(firstDirSecId)) return false;

  const fatSectorIds: number[] = [];
  for (let index = 0; index < 109; index += 1) {
    const secId = view.getUint32(0x4c + index * 4, true);
    if (secId === CFB_FREE_SECT || secId === CFB_END_OF_CHAIN) continue;
    if (!isValidPhysicalSector(secId)) return false;
    fatSectorIds.push(secId);
  }

  if (numDifatSectors > 0 || (firstDifatSecId !== CFB_END_OF_CHAIN && firstDifatSecId !== CFB_FREE_SECT)) {
    let difatSec = firstDifatSecId;
    const visitedDifat = new Set<number>();
    const pointersPerDifatSector = (sectorSize >>> 2) - 1;
    while (difatSec !== CFB_END_OF_CHAIN && difatSec !== CFB_FREE_SECT) {
      if (!isValidPhysicalSector(difatSec) || visitedDifat.has(difatSec)) return false;
      visitedDifat.add(difatSec);
      const sectorOffset = headerSize + difatSec * sectorSize;
      for (let slot = 0; slot < pointersPerDifatSector; slot += 1) {
        const secId = view.getUint32(sectorOffset + slot * 4, true);
        if (secId === CFB_FREE_SECT || secId === CFB_END_OF_CHAIN) continue;
        if (!isValidPhysicalSector(secId)) return false;
        fatSectorIds.push(secId);
      }
      difatSec = view.getUint32(sectorOffset + sectorSize - 4, true);
    }
    if (numDifatSectors > 0 && visitedDifat.size !== numDifatSectors) return false;
  }

  if (fatSectorIds.length !== numFatSectors) return false;

  const entriesPerSector = sectorSize >>> 2;
  const fat = new Uint32Array(fatSectorIds.length * entriesPerSector);
  for (let index = 0; index < fatSectorIds.length; index += 1) {
    const sectorOffset = headerSize + fatSectorIds[index] * sectorSize;
    const baseIndex = index * entriesPerSector;
    for (let slot = 0; slot < entriesPerSector; slot += 1) {
      fat[baseIndex + slot] = view.getUint32(sectorOffset + slot * 4, true);
    }
  }

  for (let secId = 0; secId < fat.length; secId += 1) {
    const next = fat[secId];
    if (next === CFB_FREE_SECT) continue;
    if (!isValidPhysicalSector(secId)) return false;
    if (next <= CFB_MAX_REG_SECT && !isValidPhysicalSector(next)) return false;
  }

  const readFatChain = (startSecId: number): number[] | null => {
    if (startSecId === CFB_END_OF_CHAIN) return [];
    const chain: number[] = [];
    const visited = new Set<number>();
    let current = startSecId;
    while (current !== CFB_END_OF_CHAIN) {
      if (!isValidPhysicalSector(current) || current >= fat.length || visited.has(current)) return null;
      visited.add(current);
      chain.push(current);
      current = fat[current];
    }
    return chain;
  };

  const dirChain = readFatChain(firstDirSecId);
  if (!dirChain || dirChain.length === 0) return false;

  let rootEntry: { startSecId: number; streamSize: number } | undefined;
  let workbookEntry: { startSecId: number; streamSize: number } | undefined;
  let bookFallbackEntry: { startSecId: number; streamSize: number } | undefined;
  const dirEntriesPerSector = sectorSize >>> 7;

  for (const dirSecId of dirChain) {
    const sectorOffset = headerSize + dirSecId * sectorSize;
    for (let slot = 0; slot < dirEntriesPerSector; slot += 1) {
      const entryOffset = sectorOffset + slot * 128;
      const objectType = bytes[entryOffset + 0x42];
      if (objectType === 0) continue;
      const nameByteLength = view.getUint16(entryOffset + 0x40, true);
      if (nameByteLength < 2 || nameByteLength > 64 || (nameByteLength & 1) !== 0) return false;
      const startSecId = view.getUint32(entryOffset + 0x74, true);
      // MS-CFB v3 ignores the upper 32 bits of qwSize because legacy writers may leave them uninitialized.
      const streamSize = sectorShift === 9
        ? view.getUint32(entryOffset + 0x78, true)
        : view.getUint32(entryOffset + 0x7c, true) * 0x100000000 + view.getUint32(entryOffset + 0x78, true);
      if (!Number.isSafeInteger(streamSize) || streamSize < 0) return false;

      if (objectType === 5 && !rootEntry) {
        rootEntry = { startSecId, streamSize };
        continue;
      }
      if (objectType !== 2) continue;

      let name = "";
      for (let pos = 0; pos + 2 < nameByteLength; pos += 2) {
        const code = view.getUint16(entryOffset + pos, true);
        if (code === 0) break;
        name += String.fromCharCode(code);
      }
      const lower = name.toLowerCase();
      if (lower === "workbook" && !workbookEntry) {
        workbookEntry = { startSecId, streamSize };
      } else if (lower === "book" && !bookFallbackEntry) {
        bookFallbackEntry = { startSecId, streamSize };
      }
    }
  }

  const targetEntry = workbookEntry ?? bookFallbackEntry;
  if (!targetEntry || targetEntry.streamSize < 8) return false;

  const streamSize = targetEntry.streamSize;
  const biffStream = new Uint8Array(streamSize);

  if (streamSize >= miniStreamCutoffSize) {
    const chain = readFatChain(targetEntry.startSecId);
    if (!chain || chain.length * sectorSize < streamSize) return false;
    let written = 0;
    for (const secId of chain) {
      if (written >= streamSize) break;
      const chunkLength = Math.min(sectorSize, streamSize - written);
      const sourceStart = headerSize + secId * sectorSize;
      biffStream.set(bytes.subarray(sourceStart, sourceStart + chunkLength), written);
      written += chunkLength;
    }
    if (written < streamSize) return false;
  } else {
    if (!rootEntry || rootEntry.streamSize < streamSize) return false;
    const rootChain = readFatChain(rootEntry.startSecId);
    if (!rootChain || rootChain.length * sectorSize < rootEntry.streamSize) return false;

    const miniStream = new Uint8Array(rootEntry.streamSize);
    let rootWritten = 0;
    for (const secId of rootChain) {
      if (rootWritten >= rootEntry.streamSize) break;
      const chunkLength = Math.min(sectorSize, rootEntry.streamSize - rootWritten);
      const sourceStart = headerSize + secId * sectorSize;
      miniStream.set(bytes.subarray(sourceStart, sourceStart + chunkLength), rootWritten);
      rootWritten += chunkLength;
    }
    if (rootWritten < rootEntry.streamSize) return false;

    if (firstMiniFatSecId === CFB_END_OF_CHAIN || firstMiniFatSecId === CFB_FREE_SECT) return false;
    const miniFatChain = readFatChain(firstMiniFatSecId);
    if (!miniFatChain || miniFatChain.length === 0) return false;
    if (numMiniFatSectors > 0 && miniFatChain.length !== numMiniFatSectors) return false;

    const miniFat = new Uint32Array(miniFatChain.length * entriesPerSector);
    for (let index = 0; index < miniFatChain.length; index += 1) {
      const sectorOffset = headerSize + miniFatChain[index] * sectorSize;
      const baseIndex = index * entriesPerSector;
      for (let slot = 0; slot < entriesPerSector; slot += 1) {
        miniFat[baseIndex + slot] = view.getUint32(sectorOffset + slot * 4, true);
      }
    }

    const miniChain: number[] = [];
    const visitedMini = new Set<number>();
    let currentMini = targetEntry.startSecId;
    while (currentMini !== CFB_END_OF_CHAIN) {
      if (
        currentMini < 0
        || currentMini > CFB_MAX_REG_SECT
        || currentMini >= miniFat.length
        || (currentMini + 1) * miniSectorSize > miniStream.length
        || visitedMini.has(currentMini)
      ) {
        return false;
      }
      visitedMini.add(currentMini);
      miniChain.push(currentMini);
      currentMini = miniFat[currentMini];
    }
    if (miniChain.length * miniSectorSize < streamSize) return false;

    let written = 0;
    for (const miniSecId of miniChain) {
      if (written >= streamSize) break;
      const chunkLength = Math.min(miniSectorSize, streamSize - written);
      const sourceStart = miniSecId * miniSectorSize;
      biffStream.set(miniStream.subarray(sourceStart, sourceStart + chunkLength), written);
      written += chunkLength;
    }
    if (written < streamSize) return false;
  }

  const streamView = new DataView(biffStream.buffer, biffStream.byteOffset, biffStream.byteLength);
  const boundSheetOffsets: number[] = [];

  const walkSubstream = (startOffset: number, collectBoundsheets: boolean): number => {
    if (startOffset < 0 || startOffset + 4 > streamSize) return -1;
    const firstRecordId = streamView.getUint16(startOffset, true);
    const firstRecordLength = streamView.getUint16(startOffset + 2, true);
    if (!isBiffBofRecord(firstRecordId) || startOffset + 4 + firstRecordLength > streamSize) return -1;

    let offset = startOffset + 4 + firstRecordLength;
    let depth = 1;
    while (depth > 0) {
      if (offset + 4 > streamSize) return -1;
      const recordId = streamView.getUint16(offset, true);
      const recordLength = streamView.getUint16(offset + 2, true);
      if (offset + 4 + recordLength > streamSize) return -1;
      if (isBiffBofRecord(recordId)) {
        depth += 1;
      } else if (recordId === 0x000a) {
        depth -= 1;
      } else if (collectBoundsheets && depth === 1 && recordId === 0x0085) {
        if (recordLength < 6) return -1;
        boundSheetOffsets.push(streamView.getUint32(offset + 4, true));
      }
      offset += 4 + recordLength;
    }
    return offset;
  };

  const globalsEnd = walkSubstream(0, true);
  if (globalsEnd < 0) return false;

  const globalsBofId = streamView.getUint16(0, true);
  const globalsBofLen = streamView.getUint16(2, true);
  if (globalsBofId === 0x0809 && globalsBofLen >= 4 && streamView.getUint16(6, true) === 0x0005 && boundSheetOffsets.length === 0) {
    return false;
  }

  for (const sheetOffset of boundSheetOffsets) {
    if (sheetOffset < globalsEnd || sheetOffset >= streamSize) return false;
    if (walkSubstream(sheetOffset, false) < 0) return false;
  }

  return true;
}
