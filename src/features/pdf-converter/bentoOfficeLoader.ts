import { WorkerBrowserConverter, type InputFormat } from "@matbee/libreoffice-converter/browser";
import { ChunkedAssetError, fetchChunkedAssetBytes, sha256Hex } from "../../lib/chunkedAssetLoader";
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
    let converted: Uint8Array;
    try {
      if (hasOleCompoundSignatureBytes(bytes) && bytes.length < 512) throw new Error("convert-failed");
      const spreadsheetMl = extension === "xls" && hasSpreadsheetMlSignature(bytes);
      const inputBytes = spreadsheetMl ? await normalizeSpreadsheetMl(bytes) : bytes;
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

async function normalizeSpreadsheetMl(bytes: Uint8Array): Promise<Uint8Array> {
  const { readSpreadsheetMlWorkbook } = await import("../excel-merger/excelWorkerHelpers.ts");
  const workbook = readSpreadsheetMlWorkbook(bytes);
  applySpreadsheetMlStyles(workbook, new TextDecoder("utf-8").decode(bytes));
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}

function applySpreadsheetMlStyles(workbook: { worksheets: any[]; getWorksheet(name?: string): any }, xml: string) {
  const document = new DOMParser().parseFromString(xml, "application/xml");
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
          const format = attribute(child, "Format");
          if (format && format !== "General") style.numFmt = format;
          break;
        }
      }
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
      }
    }
  }
}

function elementsByLocalName(root: Document | Element, name: string): Element[] {
  return [...root.getElementsByTagName("*")].filter((element) => element.localName === name);
}

function childrenByLocalName(element: Element): Element[] {
  return [...element.childNodes].filter((node): node is Element => node.nodeType === 1);
}

function attribute(element: Element, name: string): string | undefined {
  const direct = element.getAttribute(`ss:${name}`) ?? element.getAttribute(name);
  if (direct !== null) return direct;
  for (const item of [...element.attributes]) if (item.localName === name) return item.value;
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
  const color = parseSpreadsheetMlColor(attribute(element, "Color"));
  if (color) font.color = { argb: color };
  return font;
}

function parseSpreadsheetMlFill(element: Element): Record<string, unknown> | undefined {
  const color = parseSpreadsheetMlColor(attribute(element, "Color"));
  const rawPattern = (attribute(element, "Pattern") ?? "Solid").toLowerCase();
  if (!color && (!rawPattern || rawPattern === "none")) return undefined;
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
