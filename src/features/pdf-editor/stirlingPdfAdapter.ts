import type { PDFPageProxy } from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { getPdfWorkerOptions } from "./pdfConfig";
import { dedupeGlyphs, dropShadowText, type FontInfo, type Frame, type Glyph, type PageData, type Picture } from "./stirlingLayout";

class OffscreenCanvasFactory {
  create(width: number, height: number) {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("PDF image canvas unavailable");
    return { canvas, context };
  }
  reset(entry: { canvas: OffscreenCanvas }, width: number, height: number) { entry.canvas.width = width; entry.canvas.height = height; }
  destroy(entry: { canvas: OffscreenCanvas | null; context: OffscreenCanvasRenderingContext2D | null }) {
    if (entry.canvas) entry.canvas.width = entry.canvas.height = 1;
    entry.canvas = null; entry.context = null;
  }
}

/** PDF.js replacement for Stirling's PDFBox PageReader/GlyphCollector.
 * A PDF.js viewport applies CropBox, UserUnit and page rotation before all
 * coordinates are passed to the Stirling slide and HWPX writers. */
export async function readStirlingPages(file: File, sourcePageIndexes: readonly number[], progress?: (index: number) => void): Promise<PageData[]> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  const fontSet = (self as unknown as DedicatedWorkerGlobalScope).fonts;
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), password: "",
    ...getPdfWorkerOptions(), isOffscreenCanvasSupported: true, isImageDecoderSupported: false,
    useWorkerFetch: false, disableFontFace: !fontSet,
    ownerDocument: fontSet ? { fonts: fontSet } as unknown as Document : undefined,
    CanvasFactory: OffscreenCanvasFactory });
  try {
    const pdf = await task.promise;
    const pages: PageData[] = [];
    let retainedBytes = 0;
    for (const [index, sourceIndex] of sourcePageIndexes.entries()) {
      if (!Number.isInteger(sourceIndex) || sourceIndex < 0 || sourceIndex >= pdf.numPages) throw new Error("Invalid selected PDF page");
      const page = await readStirlingPage(await pdf.getPage(sourceIndex + 1), sourceIndex);
      retainedBytes += page.fallback?.blob.size ?? (page.graphicsBackground?.size ?? 0)
        + page.pictures.reduce((sum, picture) => sum + picture.picture.blob.size, 0);
      // Encoded image bytes expand again in PptxGenJS. Keep an independent
      // document-wide budget in addition to the per-page render pixel limit.
      if (retainedBytes > 96 * 1024 ** 2) throw new Error("Editable document image budget exceeded");
      pages.push(page);
      progress?.(index);
    }
    return pages;
  } finally { await task.destroy(); }
}

export async function readStirlingPage(page: PDFPageProxy, sourceIndex: number): Promise<PageData> {
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const graphics = await extractPlacedImages(page, viewport);
  const rawGlyphs = collectPageGlyphs(page, content, viewport, graphics.textOps);
  const glyphs = dedupeGlyphs(dropShadowText(rawGlyphs));
  const annotationData = await page.getAnnotations({ intent: "display" });
  const annotations = annotationData.length;
  const glyphBoxes = glyphs.map(glyph => ({ x: glyph.x, y: glyph.baseline - glyph.ascent, width: glyph.width,
    height: glyph.ascent + glyph.descent }));
  // An OCR text layer (or a poster-like page) is drawn over a full-page scan.
  // Those glyphs belong to the editable text on top of the image, so the scan
  // is placed behind them instead of forcing a complete-page picture fallback.
  const scanBackdrops = graphics.pictures.filter(item => isScanBackdrop(item, viewport, glyphs));
  const isBackdropFrame = (frame: Frame) => scanBackdrops.some(item => sameFrame(item.frame, frame));
  const reasons = [...graphics.unsupported];
  if (annotations) reasons.push("annotations");
  if (page.rotate % 360 !== 0 && (glyphs.length || graphics.imageFrames.length)) reasons.push("page rotation");
  if (graphics.invisibleTextOperators && graphics.imageFrames.length) reasons.push("existing invisible OCR layer");
  if (glyphs.some(glyph => Math.abs(glyph.rotation) > 2)) reasons.push("rotated text");
  if (graphics.imageFrames.some(frame => !isBackdropFrame(frame) && glyphs.some((glyph, index) => overlaps(frame, glyphBoxes[index]))))
    reasons.push("overlapping text and picture paint order");
  if (graphics.filledAfterTextFrames.some(frame => glyphs.some((glyph, index) => overlaps(frame, glyphBoxes[index]))))
    reasons.push("opaque vector overpaint");
  // Vector table rules and decorations can be flattened into a text-free
  // backdrop while the PDF.js text runs stay editable at source positions.
  // Bitmaps whose only obstacle was vector paint remain separate objects: the
  // backdrop render skips their paint operators so they are not drawn twice.
  const uniqueReasons = [...new Set(reasons)];
  const backgroundGraphics = uniqueReasons.length === 1 && uniqueReasons[0] === "vector artwork or table rules";
  const graphicsBackground = backgroundGraphics ? await renderPageFallback(page, annotationData, true, graphics.separatedOperatorIndexes) : undefined;
  if (backgroundGraphics) reasons.length = 0;
  // Image and text item indices come from different PDF.js streams. They can
  // share a slide only if their visible bounds are disjoint.
  const fallback = reasons.length ? { blob: await renderPageFallback(page, annotationData), reason: [...new Set(reasons)].join(", ") } : undefined;
  return { index: sourceIndex, width: viewport.width, height: viewport.height, direction: page.rotate,
    glyphs: fallback ? [] : glyphs, hidden: [],
    rotated: fallback ? [] : glyphs.filter(g => Math.abs(g.rotation) > 2),
    pictures: fallback ? [] : graphics.pictures.map(item => ({ ...item,
      background: !graphicsBackground && scanBackdrops.includes(item) })),
    annotations, fallback, graphicsBackground };
}

function sameFrame(a: Frame, b: Frame) {
  return Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5
    && Math.abs(a.width - b.width) < 0.5 && Math.abs(a.height - b.height) < 0.5;
}

/** A bitmap drawn before visible text that covers the whole page and contains
 * every glyph is a scan/poster backdrop, not artwork layered over editable text. */
function isScanBackdrop(item: { frame: Frame; textPaintedAfter: boolean }, viewport: { width: number; height: number }, glyphs: Glyph[]) {
  if (!item.textPaintedAfter) return false;
  const frame = item.frame;
  if (frame.width * frame.height < viewport.width * viewport.height * 0.8) return false;
  return glyphs.every(glyph => {
    const x = glyph.x + glyph.width / 2, y = glyph.baseline - (glyph.ascent - glyph.descent) / 2;
    return x >= frame.x && x <= frame.x + frame.width && y >= frame.y && y <= frame.y + frame.height;
  });
}

function overlaps(a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) {
  return Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 0.5
    && Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 0.5;
}

interface DecodedImage { width: number; height: number; kind?: number; bitmap?: ImageBitmap; data?: Uint8Array | Uint8ClampedArray }
type ImagePlacement = { frame: Frame; picture: Picture; order: number };
type ExtractedImage = ImagePlacement & { textPaintedAfter: boolean };
/** A vector paint operator later in the content stream than a bitmap. `frame`
 * is null when PDF.js reported no finite bounds, which is treated as covering
 * every earlier bitmap so the bitmap is never silently layered out of order. */
type VectorPaint = { index: number; frame: Frame | null };

interface OpGlyph {
  text: string;
  x: number;
  width: number;
  baseline: number;
  size: number;
  rotation: number;
}

interface TextOpRecord {
  index: number;
  rgb: number;
  fontName: string;
  size: number;
  baseline: number;
  minX: number;
  maxX: number;
  normText: string;
  hasCharSpacing: boolean;
  hasNegativeKerning: boolean;
  singleGlyphKerningRuns: number;
  vertical: boolean;
  invisible: boolean;
  spaceWidth: number;
  glyphs: OpGlyph[];
}

interface GraphicsState {
  matrix: number[];
  fillRgb: number;
  textMode: number;
  charSpacing: number;
  wordSpacing: number;
  textHScale: number;
  leading: number;
  fontName: string;
  fontSize: number;
  fontDirection: number;
  textRise: number;
  textMatrix: number[] | null;
  textX: number;
  textY: number;
  textLineX: number;
  textLineY: number;
}

interface ParsedTextItem {
  str: string;
  normText: string;
  x: number;
  width: number;
  baseline: number;
  size: number;
  rotation: number;
  ascentRatio: number;
  descentRatio: number;
  font: FontInfo;
  spaceWidth: number;
}

interface PdfFontObject {
  name?: string;
  bold?: boolean;
  black?: boolean;
  italic?: boolean;
  vertical?: boolean;
  fontMatrix?: number[];
}

function defaultGraphicsState(): GraphicsState {
  return {
    matrix: [1, 0, 0, 1, 0, 0],
    fillRgb: 0x000000,
    textMode: 0,
    charSpacing: 0,
    wordSpacing: 0,
    textHScale: 1,
    leading: 0,
    fontName: "",
    fontSize: 0,
    fontDirection: 1,
    textRise: 0,
    textMatrix: null,
    textX: 0,
    textY: 0,
    textLineX: 0,
    textLineY: 0,
  };
}

function cloneGraphicsState(state: GraphicsState): GraphicsState {
  return {
    ...state,
    matrix: [...state.matrix],
    textMatrix: state.textMatrix ? [...state.textMatrix] : null,
  };
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function packRgb(r: number, g: number, b: number): number {
  return (clampByte(r) << 16) | (clampByte(g) << 8) | clampByte(b);
}

function parseFillRgbArgs(args: unknown[] | undefined): number | null {
  if (!args?.length) return null;
  if (typeof args[0] === "string") {
    const raw = args[0].trim();
    const hex6 = /^#([0-9a-f]{6})$/i.exec(raw);
    if (hex6) return parseInt(hex6[1], 16);
    const hex3 = /^#([0-9a-f]{3})$/i.exec(raw);
    if (hex3) {
      const [r, g, b] = hex3[1];
      return parseInt(`${r}${r}${g}${g}${b}${b}`, 16);
    }
    const rgbMatch = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(raw);
    if (rgbMatch) return packRgb(Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3]));
    return null;
  }
  const tuple = ArrayBuffer.isView(args[0]) ? Array.from(args[0] as Uint8Array) : args;
  if (tuple.length >= 3 && tuple.slice(0, 3).every(value => typeof value === "number" && Number.isFinite(value))) {
    const [r, g, b] = tuple as number[];
    const scale = !ArrayBuffer.isView(args[0]) && Math.max(r, g, b) <= 1 ? 255 : 1;
    return packRgb(r * scale, g * scale, b * scale);
  }
  return null;
}

function readFontObject(page: PDFPageProxy, fontName: string): PdfFontObject | null {
  if (!fontName || !page.commonObjs.has(fontName)) return null;
  return page.commonObjs.get(fontName) as PdfFontObject | null;
}

function collectPageGlyphs(
  page: PDFPageProxy,
  content: Awaited<ReturnType<PDFPageProxy["getTextContent"]>>,
  viewport: ReturnType<PDFPageProxy["getViewport"]>,
  textOps: readonly TextOpRecord[],
): Glyph[] {
  const items: ParsedTextItem[] = [];
  for (const item of content.items) {
    if (!("str" in item) || !item.str.trim()) continue;
    const [a, b, , , e, f] = item.transform.map(Number);
    const [x, baseline] = viewport.convertToViewportPoint(e, f);
    const direction = Math.hypot(a, b) || 1;
    const [rightX, rightY] = viewport.convertToViewportPoint(e + item.width * a / direction, f + item.width * b / direction);
    const style = content.styles[item.fontName];
    const fontObj = readFontObject(page, item.fontName);
    const size = Math.max(1, Math.hypot(a, b));
    const rotation = Math.atan2(rightY - baseline, rightX - x) * 180 / Math.PI;
    const fontFamily = style?.fontFamily || "Arial";
    const fontHint = `${fontFamily} ${fontObj?.name ?? ""}`;
    const font: FontInfo = {
      family: fontFamily,
      bold: Boolean(fontObj?.bold || fontObj?.black) || /bold|black|heavy/i.test(fontHint),
      italic: Boolean(fontObj?.italic) || /italic|oblique/i.test(fontHint),
      serif: /serif|times|batang|명조/i.test(fontHint),
      mono: /mono|courier/i.test(fontHint),
    };
    const count = Math.max(1, Array.from(item.str).length);
    const width = Math.max(0.1, Math.hypot(rightX - x, rightY - baseline));
    items.push({
      str: item.str,
      normText: item.str.replace(/\s+/g, "").normalize("NFKC"),
      x: Math.min(x, rightX),
      width,
      baseline,
      size,
      rotation,
      ascentRatio: style?.ascent ?? 0.8,
      descentRatio: Math.abs(style?.descent ?? -0.2),
      font,
      spaceWidth: Math.max(size * 0.25, width / count),
    });
  }

  const glyphs: Glyph[] = [];
  const usedOps = new Set<number>();
  const expandedOps = new Set<number>();
  let opCursor = 0;
  let opCharOffset = 0;

  for (const item of items) {
    const match = matchTextOp(textOps, item, opCursor, opCharOffset, usedOps, expandedOps);
    if (match) {
      const op = textOps[match.index];
      const expand = expandedOps.has(match.index) || shouldExpandOp(op, item);
      if (expand) {
        if (!expandedOps.has(match.index)) {
          expandedOps.add(match.index);
          for (const g of op.glyphs) {
            glyphs.push({
              text: g.text,
              x: g.x,
              width: g.width,
              baseline: g.baseline,
              size: g.size,
              ascent: Math.max(0.1, item.ascentRatio * g.size),
              descent: Math.max(0.1, item.descentRatio * g.size),
              font: item.font,
              rgb: op.rgb,
              seq: glyphs.length,
              spaceWidth: op.spaceWidth,
              invisible: false,
              rotation: g.rotation,
            });
          }
        }
      } else {
        glyphs.push({
          text: item.str,
          x: item.x,
          width: item.width,
          baseline: item.baseline,
          size: item.size,
          ascent: Math.max(0.1, item.ascentRatio * item.size),
          descent: Math.max(0.1, item.descentRatio * item.size),
          font: item.font,
          rgb: op.rgb,
          seq: glyphs.length,
          spaceWidth: item.spaceWidth,
          invisible: false,
          rotation: item.rotation,
        });
      }
      const nextOffset = match.offset + item.normText.length;
      if (nextOffset >= op.normText.length) {
        usedOps.add(match.index);
        let nextIndex = match.index + 1;
        let consumed = op.normText.length - match.offset;
        while (consumed < item.normText.length && nextIndex < textOps.length) {
          const nextOp = textOps[nextIndex];
          if (usedOps.has(nextIndex) || !sameLineOp(nextOp, item)) break;
          const remaining = item.normText.slice(consumed);
          if (!remaining.startsWith(nextOp.normText)) break;
          usedOps.add(nextIndex);
          consumed += nextOp.normText.length;
          nextIndex += 1;
        }
        opCursor = nextIndex;
        opCharOffset = 0;
      } else {
        opCursor = match.index;
        opCharOffset = nextOffset;
      }
    } else {
      glyphs.push({
        text: item.str,
        x: item.x,
        width: item.width,
        baseline: item.baseline,
        size: item.size,
        ascent: Math.max(0.1, item.ascentRatio * item.size),
        descent: Math.max(0.1, item.descentRatio * item.size),
        font: item.font,
        rgb: 0x222222,
        seq: glyphs.length,
        spaceWidth: item.spaceWidth,
        invisible: false,
        rotation: item.rotation,
      });
    }
  }
  return glyphs;
}

function sameLineOp(op: TextOpRecord, item: ParsedTextItem): boolean {
  const yTol = Math.max(2, item.size * 0.35);
  const xTol = Math.max(2, item.size * 0.5);
  return Math.abs(op.baseline - item.baseline) <= yTol
    && item.x <= op.maxX + xTol
    && item.x + item.width >= op.minX - xTol;
}

function opMatchesItem(op: TextOpRecord, item: ParsedTextItem, offset: number): boolean {
  if (!sameLineOp(op, item)) return false;
  const remaining = op.normText.slice(offset);
  if (!remaining || !item.normText) return false;
  return remaining.startsWith(item.normText)
    || item.normText.startsWith(remaining)
    || (item.normText.length >= 2 && remaining.includes(item.normText));
}

function matchTextOp(
  textOps: readonly TextOpRecord[],
  item: ParsedTextItem,
  opCursor: number,
  opCharOffset: number,
  usedOps: ReadonlySet<number>,
  expandedOps: ReadonlySet<number>,
): { index: number; offset: number } | null {
  if (opCursor < textOps.length && !usedOps.has(opCursor) && opMatchesItem(textOps[opCursor], item, opCharOffset)) {
    return { index: opCursor, offset: opCharOffset };
  }
  const windowEnd = Math.min(textOps.length, opCursor + 32);
  for (let i = opCursor; i < windowEnd; i++) {
    if (usedOps.has(i)) continue;
    const offset = i === opCursor ? opCharOffset : 0;
    if (opMatchesItem(textOps[i], item, offset)) return { index: i, offset };
  }
  let bestIndex = -1;
  let bestScore = Infinity;
  for (let i = 0; i < textOps.length; i++) {
    if (usedOps.has(i) && !expandedOps.has(i)) continue;
    if (!opMatchesItem(textOps[i], item, 0)) continue;
    const score = Math.abs(textOps[i].baseline - item.baseline) + Math.abs(textOps[i].minX - item.x);
    if (score < bestScore) {
      bestScore = score;
      bestIndex = i;
    }
  }
  return bestIndex >= 0 ? { index: bestIndex, offset: 0 } : null;
}

function shouldExpandOp(op: TextOpRecord, item: ParsedTextItem): boolean {
  if (op.vertical || op.glyphs.length < 2) return false;
  if (op.hasCharSpacing) return true;
  return op.hasNegativeKerning && (/\S \S \S/.test(item.str) || op.singleGlyphKerningRuns >= 3);
}

function recordShowTextOp(
  page: PDFPageProxy,
  viewport: ReturnType<PDFPageProxy["getViewport"]>,
  state: GraphicsState,
  opIndex: number,
  rawEntries: unknown,
  invisible: boolean,
): TextOpRecord | null {
  if (!Array.isArray(rawEntries) || state.fontSize === 0) return null;
  const tm = state.textMatrix ?? [1, 0, 0, 1, 0, 0];
  const combined = multiply(state.matrix, tm);
  const fontObj = readFontObject(page, state.fontName);
  const fontMatrix = fontObj?.fontMatrix ?? [0.001, 0, 0, 0.001, 0, 0];
  const vertical = Boolean(fontObj?.vertical);
  const spacingDir = vertical ? 1 : -1;
  const effTextHScale = state.textHScale * state.fontDirection;
  const widthAdvanceScale = state.fontSize * (fontMatrix[0] || 0.001);
  const effectiveSize = Math.max(1, Math.hypot(combined[0], combined[1]) * state.fontSize);

  const opGlyphs: OpGlyph[] = [];
  let tx = 0;
  let hasNegativeKerning = false;
  let pendingNegativeKerning = false;
  let runGlyphCount = 0;
  let singleGlyphKerningRuns = 0;
  let measuredSpaceWidth = 0;

  for (const entry of rawEntries) {
    if (typeof entry === "number") {
      if (entry < -50 && runGlyphCount > 0) {
        if (runGlyphCount === 1) singleGlyphKerningRuns += 1;
        pendingNegativeKerning = true;
        runGlyphCount = 0;
      }
      tx += spacingDir * entry * state.fontSize / 1000;
      continue;
    }
    if (!entry || typeof entry !== "object") continue;
    const glyphObj = entry as { unicode?: string; width?: number; isSpace?: boolean };
    const unicode = typeof glyphObj.unicode === "string" ? glyphObj.unicode : "";
    const gWidth = typeof glyphObj.width === "number" && Number.isFinite(glyphObj.width) ? glyphObj.width : 0;
    const isSpace = Boolean(glyphObj.isSpace);
    const spacing = (isSpace ? state.wordSpacing : 0) + state.charSpacing;
    const glyphAdv = gWidth * widthAdvanceScale;

    if (!vertical) {
      const gx0 = state.textX + tx * effTextHScale;
      const gy0 = state.textY + state.textRise;
      const gx1 = state.textX + (tx + glyphAdv) * effTextHScale;
      const [vx0, vy0] = viewport.convertToViewportPoint(
        combined[0] * gx0 + combined[2] * gy0 + combined[4],
        combined[1] * gx0 + combined[3] * gy0 + combined[5],
      );
      const [vx1, vy1] = viewport.convertToViewportPoint(
        combined[0] * gx1 + combined[2] * gy0 + combined[4],
        combined[1] * gx1 + combined[3] * gy0 + combined[5],
      );
      const viewportWidth = Math.hypot(vx1 - vx0, vy1 - vy0);
      if (isSpace && viewportWidth > 0 && measuredSpaceWidth === 0) {
        measuredSpaceWidth = viewportWidth;
      }
      if (unicode.trim()) {
        if (pendingNegativeKerning) {
          hasNegativeKerning = true;
          pendingNegativeKerning = false;
        }
        runGlyphCount += 1;
        opGlyphs.push({
          text: unicode,
          x: Math.min(vx0, vx1),
          width: Math.max(0.1, viewportWidth),
          baseline: vy0,
          size: effectiveSize,
          rotation: Math.atan2(vy1 - vy0, vx1 - vx0) * 180 / Math.PI,
        });
      } else {
        runGlyphCount = 0;
        pendingNegativeKerning = false;
      }
    } else if (unicode.trim()) {
      const gx0 = state.textX;
      const gy0 = state.textY + state.textRise - tx;
      const [vx0, vy0] = viewport.convertToViewportPoint(
        combined[0] * gx0 + combined[2] * gy0 + combined[4],
        combined[1] * gx0 + combined[3] * gy0 + combined[5],
      );
      opGlyphs.push({
        text: unicode,
        x: vx0,
        width: Math.max(0.1, effectiveSize),
        baseline: vy0,
        size: effectiveSize,
        rotation: 0,
      });
    }

    tx += vertical ? glyphAdv - spacing * state.fontDirection : glyphAdv + spacing * state.fontDirection;
  }

  if (runGlyphCount === 1 && hasNegativeKerning) {
    singleGlyphKerningRuns += 1;
  }

  if (vertical) state.textY -= tx;
  else state.textX += tx * effTextHScale;

  if (!opGlyphs.length) return null;
  const normText = opGlyphs.map(g => g.text).join("").replace(/\s+/g, "").normalize("NFKC");
  if (!normText) return null;
  return {
    index: opIndex,
    rgb: state.fillRgb,
    fontName: state.fontName,
    size: effectiveSize,
    baseline: opGlyphs[0].baseline,
    minX: Math.min(...opGlyphs.map(g => g.x)),
    maxX: Math.max(...opGlyphs.map(g => g.x + g.width)),
    normText,
    hasCharSpacing: Math.abs(state.charSpacing) > 0.05 * Math.abs(state.fontSize),
    hasNegativeKerning,
    singleGlyphKerningRuns,
    vertical,
    invisible,
    spaceWidth: Math.max(effectiveSize * 0.25, measuredSpaceWidth || effectiveSize * 0.28),
    glyphs: opGlyphs,
  };
}

async function extractPlacedImages(page: PDFPageProxy, viewport: ReturnType<PDFPageProxy["getViewport"]>) {
  const { OPS } = await import("pdfjs-dist");
  const list = await page.getOperatorList();
  const result: ImagePlacement[] = [];
  const imageFrames: Frame[] = [];
  const filledAfterTextFrames: Frame[] = [];
  const vectorPaints: VectorPaint[] = [];
  const textOps: TextOpRecord[] = [];
  const stack: GraphicsState[] = [];
  let state = defaultGraphicsState();
  let totalPixels = 0;
  let invisibleTextOperators = 0, visibleTextOperators = 0;
  let visibleTextPainted = false;
  let lastVisibleTextIndex = -1;
  const unsupported = new Set<string>();
  let clipped = false;
  const paintedVectorOps = new Set([OPS.stroke, OPS.closeStroke, OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke,
    OPS.closeFillStroke, OPS.closeEOFillStroke]);
  const vectorPaint = new Set([OPS.constructPath, ...paintedVectorOps, OPS.shadingFill]);
  for (let index = 0; index < list.fnArray.length; index++) {
    const op = list.fnArray[index];
    const args = list.argsArray[index];
    const matrix = state.matrix;
    if (vectorPaint.has(op)) {
      unsupported.add("vector artwork or table rules");
      const paint = op === OPS.constructPath ? args?.[0] as number | undefined : op;
      const paints = op === OPS.constructPath ? (paint === undefined || paintedVectorOps.has(paint as number)) : true;
      if (paints) {
        const bounds = op === OPS.constructPath ? args?.[2] as ArrayLike<number> | undefined : undefined;
        vectorPaints.push({ index, frame: vectorBoundsFrame(bounds, matrix, viewport) });
      }
      if (op === OPS.constructPath && visibleTextPainted) {
        const bounds = args?.[2] as ArrayLike<number> | undefined;
        if ((paint === OPS.fill || paint === OPS.eoFill || paint === OPS.fillStroke || paint === OPS.eoFillStroke)
          && bounds?.length === 4 && Array.from(bounds).every(Number.isFinite)) {
          const corners = [[bounds[0], bounds[1]], [bounds[2], bounds[1]], [bounds[0], bounds[3]], [bounds[2], bounds[3]]]
            .map(([u, v]) => viewport.convertToViewportPoint(matrix[0] * u + matrix[2] * v + matrix[4],
              matrix[1] * u + matrix[3] * v + matrix[5]));
          const x = Math.min(...corners.map(point => point[0])), y = Math.min(...corners.map(point => point[1]));
          filledAfterTextFrames.push({ x, y, width: Math.max(0, Math.max(...corners.map(point => point[0])) - x),
            height: Math.max(0, Math.max(...corners.map(point => point[1])) - y), rotation: 0 });
        }
      }
    }
    if (op === OPS.clip || op === OPS.eoClip) clipped = true;
    if (op === OPS.beginGroup || op === OPS.paintImageXObjectRepeat || op === OPS.paintImageMaskXObject
      || op === OPS.paintImageMaskXObjectRepeat || op === OPS.paintInlineImageXObjectGroup
      || op === OPS.paintImageMaskXObjectGroup || op === OPS.paintSolidColorImageMask) unsupported.add("unsupported image or transparency operation");
    if (op === OPS.setFillRGBColor) {
      const parsed = parseFillRgbArgs(args);
      if (parsed !== null) state.fillRgb = parsed;
      continue;
    }
    if (op === OPS.setFillGray) {
      const gray = Number(args?.[0]);
      if (Number.isFinite(gray)) {
        const channel = clampByte(gray <= 1 ? gray * 255 : gray);
        state.fillRgb = (channel << 16) | (channel << 8) | channel;
      }
      continue;
    }
    if (op === OPS.setFillCMYKColor) {
      if (args?.length >= 4 && args.slice(0, 4).every((value: unknown) => typeof value === "number" && Number.isFinite(value))) {
        const [c, m, y, k] = args as number[];
        state.fillRgb = packRgb((1 - c) * (1 - k) * 255, (1 - m) * (1 - k) * 255, (1 - y) * (1 - k) * 255);
      }
      continue;
    }
    if (op === OPS.setTextRenderingMode) { state.textMode = Number(args?.[0]) || 0; continue; }
    if (op === OPS.beginText) {
      state.textMatrix = null;
      state.textX = state.textLineX = 0;
      state.textY = state.textLineY = 0;
      continue;
    }
    if (op === OPS.endText) continue;
    if (op === OPS.setCharSpacing) { state.charSpacing = Number(args?.[0]) || 0; continue; }
    if (op === OPS.setWordSpacing) { state.wordSpacing = Number(args?.[0]) || 0; continue; }
    if (op === OPS.setHScale) { state.textHScale = (Number(args?.[0]) || 100) / 100; continue; }
    if (op === OPS.setLeading) { state.leading = -(Number(args?.[0]) || 0); continue; }
    if (op === OPS.setTextRise) { state.textRise = Number(args?.[0]) || 0; continue; }
    if (op === OPS.setFont) {
      state.fontName = String(args?.[0] ?? "");
      const rawSize = Number(args?.[1]) || 0;
      if (rawSize < 0) { state.fontSize = -rawSize; state.fontDirection = -1; }
      else { state.fontSize = rawSize; state.fontDirection = 1; }
      continue;
    }
    if (op === OPS.setTextMatrix) {
      const m = args?.length === 1 && args[0]?.length === 6 ? Array.from(args[0] as ArrayLike<number>, Number)
        : args?.length === 6 ? args.map(Number) : null;
      if (m) {
        state.textMatrix = m;
        state.textX = state.textLineX = 0;
        state.textY = state.textLineY = 0;
      }
      continue;
    }
    if (op === OPS.moveText) {
      state.textX = state.textLineX += Number(args?.[0]) || 0;
      state.textY = state.textLineY += Number(args?.[1]) || 0;
      continue;
    }
    if (op === OPS.setLeadingMoveText) {
      const tx = Number(args?.[0]) || 0, ty = Number(args?.[1]) || 0;
      state.leading = ty;
      state.textX = state.textLineX += tx;
      state.textY = state.textLineY += ty;
      continue;
    }
    if (op === OPS.nextLine) {
      state.textX = state.textLineX;
      state.textY = state.textLineY += state.leading;
      continue;
    }
    if (op === OPS.showText || op === OPS.showSpacedText || op === OPS.nextLineShowText || op === OPS.nextLineSetSpacingShowText) {
      const invisible = state.textMode === 3 || state.textMode === 7;
      if (invisible) invisibleTextOperators++;
      else { visibleTextOperators++; visibleTextPainted = true; lastVisibleTextIndex = index; }
      if (op === OPS.nextLineShowText) {
        state.textX = state.textLineX;
        state.textY = state.textLineY += state.leading;
      } else if (op === OPS.nextLineSetSpacingShowText) {
        state.wordSpacing = Number(args?.[0]) || 0;
        state.charSpacing = Number(args?.[1]) || 0;
        state.textX = state.textLineX;
        state.textY = state.textLineY += state.leading;
      }
      const rawEntries = op === OPS.nextLineSetSpacingShowText ? args?.[2] : args?.[0];
      const textOp = recordShowTextOp(page, viewport, state, index, rawEntries, invisible);
      if (textOp) textOps.push(textOp);
      continue;
    }
    if (op === OPS.save) { stack.push(cloneGraphicsState(state)); continue; }
    if (op === OPS.restore) { state = stack.pop() ?? defaultGraphicsState(); continue; }
    if (op === OPS.paintFormXObjectBegin) {
      stack.push(cloneGraphicsState(state));
      const formMatrix = args?.[0] as number[] | null | undefined;
      if (formMatrix && formMatrix.length === 6) state.matrix = multiply(state.matrix, formMatrix);
      continue;
    }
    if (op === OPS.paintFormXObjectEnd) { state = stack.pop() ?? defaultGraphicsState(); continue; }
    if (op === OPS.transform) { state.matrix = multiply(state.matrix, args as number[]); continue; }
    if (op !== OPS.paintImageXObject && op !== OPS.paintInlineImageXObject) continue;
    if (clipped) unsupported.add("clipped image");
    if (Math.abs(matrix[1]) > 0.01 || Math.abs(matrix[2]) > 0.01
      || matrix[0] < -0.01 || matrix[3] < -0.01 || matrix[0] * matrix[3] - matrix[1] * matrix[2] < 0) {
      unsupported.add("rotated or reflected image");
    }
    const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([u, v]) => {
      const pdfX = matrix[0] * u + matrix[2] * v + matrix[4];
      const pdfY = matrix[1] * u + matrix[3] * v + matrix[5];
      return viewport.convertToViewportPoint(pdfX, pdfY);
    });
    const x = Math.min(...corners.map(p => p[0])), y = Math.min(...corners.map(p => p[1]));
    const width = Math.max(...corners.map(p => p[0])) - x, height = Math.max(...corners.map(p => p[1])) - y;
    if (width >= 0.5 && height >= 0.5) imageFrames.push({ x, y, width, height, rotation: 0 });
    const decoded: DecodedImage | null = op === OPS.paintInlineImageXObject
      ? args[0]
      : await new Promise(resolve => {
        const id = args[0] as string;
        (id.startsWith("g_") ? page.commonObjs : page.objs).get(id, resolve);
      });
    if (!decoded) throw new Error(`PDF image decode failed on page ${page.pageNumber}`);
    totalPixels += decoded.width * decoded.height;
    if (decoded.width * decoded.height > 12_000_000 || totalPixels > 24_000_000 || result.length >= 64) {
      unsupported.add("high-resolution image extraction"); continue;
    }
    if (width < 0.5 || height < 0.5) continue;
    // Vector table rules and decorations do not block bitmap extraction; those
    // bitmaps stay separate only when no later vector paint covers them. Every
    // other reason (clipping, rotation, unsupported image ops, high resolution)
    // still preserves the whole page as a picture.
    if (blockingImageReasons(unsupported).length) continue;
    const blob = await encodeImage(decoded);
    const picture: Picture = { blob, width, height, cropLeft: 0, cropTop: 0, cropRight: 0, cropBottom: 0,
      rotation: Math.round(Math.atan2(corners[1][1] - corners[0][1], corners[1][0] - corners[0][0]) * 180 / Math.PI),
      description: `PDF page ${page.pageNumber} image` };
    result.push({ frame: { x, y, width, height, rotation: picture.rotation }, picture, order: index });
  }
  // A bitmap painted before a later vector stroke or fill cannot be pulled out
  // of the backdrop without changing the source paint order, so it stays in the
  // backdrop. Bitmaps with no covering paint become separate editable objects.
  const separated: ExtractedImage[] = [];
  const separatedOperatorIndexes: number[] = [];
  for (const item of result) {
    const covered = vectorPaints.some(paint => paint.index > item.order && (paint.frame === null || overlaps(paint.frame, item.frame)));
    if (covered) continue;
    separated.push({ ...item, textPaintedAfter: lastVisibleTextIndex > item.order });
    separatedOperatorIndexes.push(item.order);
  }
  return { pictures: separated, separatedOperatorIndexes, imageFrames, filledAfterTextFrames,
    invisibleTextOperators, visibleTextOperators, textOps, unsupported: [...unsupported] };
}

function blockingImageReasons(unsupported: Set<string>) {
  return [...unsupported].filter(reason => reason !== "vector artwork or table rules");
}

function vectorBoundsFrame(bounds: ArrayLike<number> | undefined, matrix: number[],
  viewport: ReturnType<PDFPageProxy["getViewport"]>): Frame | null {
  if (!bounds || bounds.length !== 4 || !Array.from(bounds).every(Number.isFinite)) return null;
  const corners = [[bounds[0], bounds[1]], [bounds[2], bounds[1]], [bounds[0], bounds[3]], [bounds[2], bounds[3]]]
    .map(([u, v]) => viewport.convertToViewportPoint(matrix[0] * u + matrix[2] * v + matrix[4],
      matrix[1] * u + matrix[3] * v + matrix[5]));
  const x = Math.min(...corners.map(point => point[0])), y = Math.min(...corners.map(point => point[1]));
  return { x, y, width: Math.max(0, Math.max(...corners.map(point => point[0])) - x),
    height: Math.max(0, Math.max(...corners.map(point => point[1])) - y), rotation: 0 };
}

async function renderPageFallback(page: PDFPageProxy, annotations: Array<{ annotationType?: number; subtype?: string; rect?: number[] }>, omitText = false, omitOperatorIndexes?: readonly number[]): Promise<Blob> {
  const { OPS } = await import("pdfjs-dist");
  const omitted = new Set(omitOperatorIndexes ?? []);
  const list = omitText || omitted.size ? await page.getOperatorList() : undefined;
  const textOps = new Set([OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText]);
  const natural = page.getViewport({ scale: 1 });
  const scale = Math.min(2, Math.sqrt(12_000_000 / (natural.width * natural.height)));
  const viewport = page.getViewport({ scale });
  const canvas = new OffscreenCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
  try {
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("PDF page render canvas unavailable");
    await page.render({ canvas: canvas as unknown as HTMLCanvasElement,
      canvasContext: context as unknown as CanvasRenderingContext2D,
      viewport, background: "#ffffff",
      operationsFilter: list ? index => !omitted.has(index) && !(omitText && textOps.has(list.fnArray[index])) : undefined }).promise;
    await drawAnnotationMarkers(context, viewport, annotations);
    return await canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 });
  } finally { canvas.width = 1; canvas.height = 1; }
}

async function drawAnnotationMarkers(context: OffscreenCanvasRenderingContext2D, viewport: ReturnType<PDFPageProxy["getViewport"]>,
  annotations: Array<{ annotationType?: number; subtype?: string; rect?: number[] }>) {
  const notes = annotations.filter(item => item.annotationType === 1 || item.subtype === "Text");
  if (!notes.length) return;
  // Port the rectangles from pdfjs-dist/web/images/annotation-note.svg. PDF.js
  // displays text-note icons in its DOM annotation layer, outside page.render.
  for (const note of notes) {
    if (!note.rect || note.rect.length < 4) continue;
    const [x1, y1] = viewport.convertToViewportPoint(note.rect[0], note.rect[1]);
    const [x2, y2] = viewport.convertToViewportPoint(note.rect[2], note.rect[3]);
    const x = Math.min(x1, x2), y = Math.min(y1, y2);
    const width = Math.max(12, Math.abs(x2 - x1)), height = Math.max(12, Math.abs(y2 - y1));
    context.save();
    context.fillStyle = "#ffff00";
    context.strokeStyle = "#000000";
    context.lineWidth = Math.max(1, width / 32);
    context.fillRect(x, y, width, height);
    context.strokeRect(x, y, width, height);
    context.fillStyle = "#000000";
    for (const ratio of [0.23, 0.43, 0.63, 0.82]) context.fillRect(x + width * 0.12, y + height * ratio, width * 0.76, Math.max(1, height / 32));
    context.restore();
  }
}

function multiply(m: number[], n: number[]) {
  return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
}

async function encodeImage(image: DecodedImage): Promise<Blob> {
  const canvas = new OffscreenCanvas(image.width, image.height);
  canvas.width = image.width; canvas.height = image.height;
  try {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Image canvas unavailable");
    if (image.bitmap) context.drawImage(image.bitmap, 0, 0);
    else if (image.data) {
      const rgba = context.createImageData(image.width, image.height);
      for (let pixel = 0; pixel < image.width * image.height; pixel++) {
        const offset = pixel * 4;
        if (image.kind === 3) rgba.data.set(image.data.subarray(offset, offset + 4), offset);
        else if (image.kind === 2) rgba.data.set([image.data[pixel * 3], image.data[pixel * 3 + 1], image.data[pixel * 3 + 2], 255], offset);
        else if (image.kind === 1) {
          const value = image.data[Math.floor(pixel / image.width) * Math.ceil(image.width / 8) + ((pixel % image.width) >> 3)] & (128 >> ((pixel % image.width) & 7)) ? 255 : 0;
          rgba.data.set([value, value, value, 255], offset);
        } else throw new Error("Unsupported PDF image encoding");
      }
      context.putImageData(rgba, 0, 0);
    } else throw new Error("PDF image pixels missing");
    return await canvas.convertToBlob({ type: "image/png" });
  } finally { canvas.width = 1; canvas.height = 1; }
}
