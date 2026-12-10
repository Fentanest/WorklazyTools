/** Browser port of Stirling-Office-Convert (0.2.2 base 673aab8d, plus 0.5.0 fixes
 * 76630140, 9797ef71, 86a10ffb): extract/{PageData,Glyph,FontInfo,ShadowText,PageReader.dedupe},
 * model/{Paragraph,Picture,RunStyle}, slides/{Slide,Frame,PictureShape,PageFit},
 * layout/{LineBuilder,ParagraphBuilder}, and RunBuilder tracked spacing. PDFBox input
 * and Java OOXML streams are supplied by PDF.js and the existing browser writers.
 */
export interface FontInfo { family: string; bold: boolean; italic: boolean; serif: boolean; mono: boolean }
export interface Glyph {
  text: string; x: number; width: number; baseline: number; size: number;
  ascent: number; descent: number; font: FontInfo; rgb: number; seq: number;
  spaceWidth: number; invisible: boolean; rotation: number;
}
export interface Frame { x: number; y: number; width: number; height: number; rotation: number }
export interface Picture { blob: Blob; width: number; height: number; cropLeft: number; cropTop: number; cropRight: number; cropBottom: number; rotation: number; description: string }
export interface RunStyle { font: string; size: number; bold: boolean; italic: boolean; rgb: number; spacing?: number }
export interface Paragraph { lines: TextLine[]; x: number; top: number; right: number; bottom: number }
export interface TextLine { glyphs: Glyph[]; text: string; x: number; right: number; baseline: number; top: number; bottom: number; size: number; spacing?: number }
export interface PageData {
  index: number; width: number; height: number; direction: number;
  glyphs: Glyph[]; hidden: Glyph[]; rotated: Glyph[];
  pictures: Array<{ frame: Frame; picture: Picture; order: number; background?: boolean }>;
  annotations: number;
  fallback?: { blob: Blob; reason: string };
  graphicsBackground?: Blob;
}
export type SlideShape = { kind: "text"; frame: Frame; text: string; style: RunStyle; order: number }
  | { kind: "picture"; frame: Frame; picture: Picture; order: number };
export interface Slide { page: number; background: number; shapes: SlideShape[] }

const MAX_TRACKING_EM = 1.5;
const TRACKED = 0.02;
const TRACKED_BY = 0.3;
const TRACKED_GLYPHS = 5;
const SHADOW_REACH = 0.2;
const SHADOW_DRIFT = 0.03;
const SHADOW_MAX_CANDIDATES = 16;
const FAKE_BOLD_OFFSET = 0.05;
const DEDUPE_WORK_LIMIT = 10_000_000;
const DEDUPE_CELL_SPAN_LIMIT = 1_000_000;

/** Stirling LineBuilder's tracking-aware 0.9-em segment break and RunBuilder tracked spacing. */
export function buildStirlingLines(glyphs: Glyph[]): TextLine[] {
  const ink = glyphs.filter(g => g.text.trim() && !g.invisible);
  const rows: Glyph[][] = [];
  for (const glyph of [...ink].sort((a, b) => a.baseline - b.baseline || a.x - b.x)) {
    const row = rows.find(group => Math.abs(group[0].baseline - glyph.baseline) <= Math.max(group[0].size, glyph.size) * 0.35);
    if (row) row.push(glyph);
    else rows.push([glyph]);
  }
  const lines: TextLine[] = [];
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    const tracking = trackingOf(row);
    let segment: Glyph[] = [];
    const add = () => {
      if (!segment.length) return;
      const spacing = trackedSpacing(segment, tracking);
      lines.push({ glyphs: segment, text: joinGlyphs(segment, tracking), x: segment[0].x,
        right: Math.max(...segment.map(g => g.x + g.width)), baseline: segment[0].baseline,
        top: Math.min(...segment.map(g => g.baseline - g.ascent)), bottom: Math.max(...segment.map(g => g.baseline + g.descent)),
        size: median(segment.map(g => g.size)), ...(spacing !== undefined ? { spacing } : {}) });
      segment = [];
    };
    for (const glyph of row) {
      const previous = segment.at(-1);
      if (previous && glyph.x - (previous.x + previous.width) > 0.9 * Math.min(previous.size, glyph.size) + tracking) add();
      segment.push(glyph);
    }
    add();
  }
  return lines.sort((a, b) => a.baseline - b.baseline || a.x - b.x);
}

function trackingOf(row: Glyph[]): number {
  if (row.length < 8) return 0;
  const gaps: number[] = [];
  for (let i = 1; i < row.length; i++) {
    gaps.push(row[i].x - (row[i - 1].x + row[i - 1].width));
  }
  if (gaps.length < 7) return 0;
  gaps.sort((a, b) => a - b);
  const tracking = gaps[Math.floor(gaps.length / 3)];
  const size = row[0].size;
  return tracking > 0.05 * size && tracking < MAX_TRACKING_EM * size ? tracking : 0;
}

function wordThreshold(previous: Glyph, glyph: Glyph, tracking: number): number {
  const size = Math.max(Math.min(previous.size, glyph.size), 1);
  return Math.max(
    0.1 * size,
    0.4 * Math.min(previous.spaceWidth, glyph.spaceWidth),
    tracking > 0 ? tracking + 0.1 * size : 0,
  );
}

function joinGlyphs(glyphs: Glyph[], tracking: number): string {
  let text = "";
  for (const [index, glyph] of glyphs.entries()) {
    const previous = glyphs[index - 1];
    if (previous) {
      const gap = glyph.x - (previous.x + previous.width);
      const threshold = wordThreshold(previous, glyph, tracking);
      if (gap > threshold && !/\s$/.test(text) && !/^\s/.test(glyph.text)) text += " ";
    }
    text += glyph.text;
  }
  return text;
}

function trackedSpacing(segment: Glyph[], tracking: number): number | undefined {
  let sumPlaced = 0;
  let sumWidth = 0;
  let count = 0;
  for (let i = 0; i + 1 < segment.length; i++) {
    const prev = segment[i];
    const next = segment[i + 1];
    const gap = next.x - (prev.x + prev.width);
    const threshold = wordThreshold(prev, next, tracking);
    if (gap > threshold || /\s$/.test(prev.text) || /^\s/.test(next.text)) continue;
    const placed = next.x - prev.x;
    if (prev.width > 0 && placed > 0.3 * prev.width && placed < 2 * prev.width) {
      sumPlaced += placed;
      sumWidth += prev.width;
      count += 1;
    }
  }
  if (count < TRACKED_GLYPHS || sumWidth <= 0) return undefined;
  const perGlyph = (sumPlaced - sumWidth) / count;
  if (Math.abs(perGlyph) < TRACKED_BY || Math.abs(sumPlaced / sumWidth - 1) < TRACKED) return undefined;
  const rounded = Math.floor(Math.max(-2, Math.min(4, perGlyph)) * 20 + 0.5) / 20;
  return rounded !== 0 ? rounded : undefined;
}

interface ShadowRun {
  glyphs: Glyph[];
  text: string;
  first: Glyph;
}

/** Port of Stirling-Office-Convert ShadowText (86a10ffb), adapted for PDF.js multi-character items. */
export function dropShadowText(glyphs: Glyph[]): Glyph[] {
  if (glyphs.length < 2) return glyphs;
  const index = new Map<string, ShadowRun[]>();
  const dropped = new Set<Glyph>();
  const bolded = new Set<Glyph>();
  for (const run of shadowRuns(glyphs)) {
    const twin = findShadowTwin(index, run);
    if (!twin) {
      addShadowIndex(index, run);
    } else if (twin.first.rgb !== run.first.rgb) {
      for (const g of twin.glyphs) dropped.add(g);
      const bucket = index.get(shadowHome(twin));
      if (bucket) {
        const pos = bucket.indexOf(twin);
        if (pos >= 0) bucket.splice(pos, 1);
      }
      addShadowIndex(index, run);
    } else {
      if (Math.abs(twin.first.x - run.first.x) > FAKE_BOLD_OFFSET
        || Math.abs(twin.first.baseline - run.first.baseline) > FAKE_BOLD_OFFSET) {
        for (const g of twin.glyphs) bolded.add(g);
      }
      for (const g of run.glyphs) dropped.add(g);
    }
  }
  if (!dropped.size) return glyphs;
  return glyphs
    .filter(g => !dropped.has(g))
    .map(g => (bolded.has(g) ? { ...g, font: { ...g.font, bold: true } } : g));
}

function shadowRuns(glyphs: Glyph[]): ShadowRun[] {
  let bySeq = glyphs;
  for (let i = 1; i < glyphs.length; i++) {
    if (glyphs[i].seq < glyphs[i - 1].seq) {
      bySeq = [...glyphs].sort((a, b) => a.seq - b.seq);
      break;
    }
  }
  const out: ShadowRun[] = [];
  let current: Glyph[] = [];
  for (const g of bySeq) {
    if (current.length && !continuesShadow(current[current.length - 1], g)) {
      addShadowRun(out, current);
      current = [];
    }
    current.push(g);
  }
  addShadowRun(out, current);
  return out;
}

function continuesShadow(prev: Glyph, g: Glyph): boolean {
  if (g.rgb !== prev.rgb) return false;
  if (!(Math.abs(g.size - prev.size) < 0.01 * prev.size)) return false;
  if (!(Math.abs(g.baseline - prev.baseline) < 0.1 * prev.size)) return false;
  if (!(g.x - (prev.x + prev.width) < prev.size)) return false;
  const prevChars = Math.max(1, Array.from(prev.text).length);
  const prevLastX = prev.x + prev.width - prev.width / prevChars;
  return g.x > prevLastX - 0.1 * prev.size;
}

function addShadowRun(out: ShadowRun[], glyphs: Glyph[]): void {
  if (!glyphs.length) return;
  let first: Glyph | null = null;
  let printing = 0;
  let text = "";
  for (const g of glyphs) {
    let nonSpace = 0;
    for (const ch of Array.from(g.text)) {
      if (!/\s/.test(ch)) nonSpace += 1;
    }
    if (nonSpace > 0) {
      printing += nonSpace;
      if (!first) first = g;
    }
    text += g.text;
  }
  if (printing >= 2 && first && Number.isFinite(first.x) && Number.isFinite(first.baseline) && first.size > 0) {
    out.push({ glyphs, text, first });
  }
}

function shadowCell(run: ShadowRun, value: number): number {
  return Math.floor(value / Math.max(1, Math.round(run.first.size)));
}

function shadowCells(from: number, to: number): number {
  return to - from >= 1 ? (to - from >= 2 ? 2 : 1) : 0;
}

function shadowKey(run: ShadowRun, cx: number, cy: number): string {
  return `${cx}\0${cy}\0${Math.round(run.first.size)}\0${run.text}`;
}

function shadowHome(run: ShadowRun): string {
  return shadowKey(run, shadowCell(run, run.first.x), shadowCell(run, run.first.baseline));
}

function addShadowIndex(index: Map<string, ShadowRun[]>, run: ShadowRun): void {
  const key = shadowHome(run);
  const list = index.get(key);
  if (list) list.push(run);
  else index.set(key, [run]);
}

function findShadowTwin(index: Map<string, ShadowRun[]>, run: ShadowRun): ShadowRun | null {
  const reach = SHADOW_REACH * run.first.size;
  const x0 = shadowCell(run, run.first.x - reach);
  const y0 = shadowCell(run, run.first.baseline - reach);
  const nx = shadowCells(x0, shadowCell(run, run.first.x + reach));
  const ny = shadowCells(y0, shadowCell(run, run.first.baseline + reach));
  for (let ix = 0; ix <= nx; ix++) {
    for (let iy = 0; iy <= ny; iy++) {
      const near = index.get(shadowKey(run, x0 + ix, y0 + iy));
      if (!near) continue;
      for (let i = 0; i < near.length && i < SHADOW_MAX_CANDIDATES; i++) {
        if (isShadowTwin(near[i], run)) return near[i];
      }
    }
  }
  return null;
}

function isShadowTwin(a: ShadowRun, b: ShadowRun): boolean {
  const size = b.first.size;
  if (a.text !== b.text || a.glyphs.length !== b.glyphs.length || Math.abs(a.first.size - size) >= 0.5) {
    return false;
  }
  const dx = b.first.x - a.first.x;
  const dy = b.first.baseline - a.first.baseline;
  if (Math.abs(dx) > SHADOW_REACH * size || Math.abs(dy) > SHADOW_REACH * size) return false;
  const drift = SHADOW_DRIFT * size + 0.05;
  for (let i = 0; i < a.glyphs.length; i++) {
    const p = a.glyphs[i];
    const q = b.glyphs[i];
    if (p.text !== q.text
      || Math.abs(q.x - p.x - dx) > drift
      || Math.abs(q.baseline - p.baseline - dy) > drift
      || Math.abs((q.x + q.width) - (p.x + p.width) - dx) > drift) {
      return false;
    }
  }
  return true;
}

/** Port of Stirling-Office-Convert PageReader.dedupe with 86a10ffb doubled-letter guard. */
export function dedupeGlyphs(glyphs: Glyph[]): Glyph[] {
  if (glyphs.length < 2) return glyphs;
  const grid = new Map<string, Glyph[]>();
  const dropped = new Set<Glyph>();
  const bolded = new Set<Glyph>();
  let remaining = DEDUPE_WORK_LIMIT;
  const addCell = (cx: number, cy: number, g: Glyph) => {
    const key = `${cx},${cy}`;
    const list = grid.get(key);
    if (list) list.push(g);
    else grid.set(key, [g]);
  };
  for (const g of glyphs) {
    if (!g.text.trim()) continue;
    const gx = Math.floor(g.x);
    const gy = Math.floor(g.baseline);
    const reachX = Math.max(0.6, g.width * 0.25);
    const reachY = Math.max(0.6, g.size * 0.1);
    const x0 = Math.floor(g.x - reachX);
    const x1 = Math.floor(g.x + reachX);
    const y0 = Math.floor(g.baseline - reachY);
    const y1 = Math.floor(g.baseline + reachY);
    if (!Number.isFinite(reachX) || !Number.isFinite(reachY)
      || (x1 - x0 + 1) * (y1 - y0 + 1) > DEDUPE_CELL_SPAN_LIMIT) {
      throw new Error("Text geometry exceeds the duplicate-detection work limit");
    }
    let twin: Glyph | null = null;
    outer:
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        if (--remaining < 0) throw new Error("Page exceeds the duplicate-detection work limit");
        const cell = grid.get(`${cx},${cy}`);
        if (!cell) continue;
        for (const o of cell) {
          if (--remaining < 0) throw new Error("Page exceeds the duplicate-detection work limit");
          if (o.text === g.text
            && Math.abs(o.x - g.x) < reachX
            && Math.abs(o.baseline - g.baseline) < reachY
            && Math.abs(o.size - g.size) < 0.5
            && !(o.seq === g.seq - 1 && g.x - o.x > Math.max(0.75 * o.width, 0.12 * o.size))) {
            twin = o;
            break outer;
          }
        }
      }
    }
    if (twin && twin.rgb !== g.rgb) {
      dropped.add(twin);
      const twinCell = grid.get(`${Math.floor(twin.x)},${Math.floor(twin.baseline)}`);
      if (twinCell) {
        const pos = twinCell.indexOf(twin);
        if (pos >= 0) twinCell.splice(pos, 1);
      }
      addCell(gx, gy, g);
    } else if (twin) {
      if (Math.abs(twin.x - g.x) > FAKE_BOLD_OFFSET || Math.abs(twin.baseline - g.baseline) > FAKE_BOLD_OFFSET) {
        bolded.add(twin);
      }
      dropped.add(g);
    } else {
      addCell(gx, gy, g);
    }
  }
  if (!dropped.size) return glyphs;
  return glyphs
    .filter(g => !dropped.has(g))
    .map(g => (bolded.has(g) ? { ...g, font: { ...g.font, bold: true } } : g));
}

/** Stirling ParagraphBuilder's pitch and look break rules used for text frames. */
export function buildStirlingParagraphs(lines: TextLine[]): Paragraph[] {
  const output: Paragraph[] = [];
  let current: TextLine[] = [];
  const flush = () => {
    if (!current.length) return;
    output.push({ lines: current, x: Math.min(...current.map(line => line.x)), right: Math.max(...current.map(line => line.right)),
      top: Math.min(...current.map(line => line.top)), bottom: Math.max(...current.map(line => line.bottom)) });
    current = [];
  };
  for (const line of lines) {
    const previous = current.at(-1);
    if (previous) {
      const size = Math.max(previous.size, line.size);
      const pitches = current.slice(1).map((item, index) => item.baseline - current[index].baseline);
      const expected = pitches.length ? median(pitches) : Math.max(size * 1.2, previous.bottom - previous.top);
      const pitch = line.baseline - previous.baseline;
      const look = Math.abs(line.size - previous.size) > 0.12 * size
        || line.glyphs[0].font.mono !== previous.glyphs[0].font.mono;
      if (pitch > expected * 1.28 + 0.8 || pitch < previous.size * 0.5 || look || Math.abs(line.x - previous.x) > 0.6 * size) flush();
    }
    current.push(line);
  }
  flush();
  return output;
}

/** SlideBuilder's page/shape model and paint ordering, fitted with PageFit. */
export function buildStirlingSlide(page: PageData): Slide {
  if (page.fallback) {
    const picture: Picture = { blob: page.fallback.blob, width: page.width, height: page.height,
      cropLeft: 0, cropTop: 0, cropRight: 0, cropBottom: 0, rotation: 0,
      description: `PDF page ${page.index + 1}: ${page.fallback.reason}` };
    return { page: page.index, background: 0xffffff, shapes: [{ kind: "picture",
      frame: { x: 0, y: 0, width: page.width, height: page.height, rotation: 0 },
      picture, order: 0 }] };
  }
  const shapes: SlideShape[] = [];
  if (page.graphicsBackground) {
    shapes.push({ kind: "picture", frame: { x: 0, y: 0, width: page.width, height: page.height, rotation: 0 },
      picture: { blob: page.graphicsBackground, width: page.width, height: page.height,
        cropLeft: 0, cropTop: 0, cropRight: 0, cropBottom: 0, rotation: 0,
        description: `PDF page ${page.index + 1} non-text graphics` }, order: -1 });
  }
  const lines = buildStirlingLines(page.glyphs);
  for (const paragraph of buildStirlingParagraphs(lines)) {
    for (const line of paragraph.lines) {
      const first = line.glyphs[0];
      shapes.push({ kind: "text", frame: { x: line.x, y: line.top, width: Math.max(1, line.right - line.x), height: Math.max(1, line.bottom - line.top), rotation: first.rotation },
        text: line.text, style: { font: first.font.family, size: line.size, bold: first.font.bold, italic: first.font.italic, rgb: first.rgb,
          ...(line.spacing !== undefined ? { spacing: line.spacing } : {}) }, order: first.seq });
    }
  }
  for (const item of page.pictures) shapes.push({ kind: "picture", frame: item.frame, picture: item.picture,
    order: item.background ? -1 : item.order });
  return { page: page.index, background: 0xffffff, shapes: shapes.sort((a, b) => a.order - b.order) };
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] || 0;
}
