import type { MaskRect } from './types.ts';
import type { MasksByPage } from './uiState.ts';
import { maskExists } from './uiState.ts';

export type PiiCategory = 'rrn' | 'phone' | 'email' | 'financial';

export interface PiiSuggestion {
  id: string;
  pageIndex: number;
  category: PiiCategory;
  maskedPreview: string;
  rect: MaskRect;
}

export interface PiiScanResult {
  hasTextLayer: boolean;
  suggestions: PiiSuggestion[];
}

export type Matrix6 = readonly [number, number, number, number, number, number];

export interface PdfViewportLike {
  transform: Matrix6;
  width: number;
  height: number;
}

export interface PdfTextItem {
  str: string;
  transform: Matrix6;
  width: number;
  height: number;
}

export interface PdfPageText {
  viewport: PdfViewportLike;
  items: readonly PdfTextItem[];
}

export interface DetectPiiOptions {
  strictRrn?: boolean;
}

interface ItemGeometry {
  rect: MaskRect;
  baseline: number;
  fontHeight: number;
}

interface LineEntry {
  str: string;
  geometry: ItemGeometry;
}

interface TextSegment {
  text: string;
  entryIndex: number;
  start: number;
  end: number;
}

interface PatternMatch {
  category: PiiCategory;
  start: number;
  end: number;
  raw: string;
}

const CATEGORY_PRIORITY: Record<PiiCategory, number> = { rrn: 0, phone: 1, email: 2, financial: 3 };
const PAD_X = 0.004;
const PAD_Y = 0.003;
const LINE_TOLERANCE = 0.6;
const SPACE_WIDTH_RATIO = 0.3;

const RRN_SHAPE = /^\d{6}-[1-8]\d{6}$/;
const RRN_PATTERN = /(?<!\d)(\d{6}-[1-8]\d{6})(?!\d)/g;
const PHONE_PATTERN = /(?<!\d)((?:01[016789]|02|0[3-6][1-5]|070)[-.\s]?\d{3,4}[-.\s]?\d{4})(?!\d)/g;
const EMAIL_PATTERN = /(?<![A-Za-z0-9._%+-])([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})(?![A-Za-z0-9-])/g;
const CARD_PATTERN = /(?<![\d-])(\d{4}[-\s]?\d{4}[-\s]?\d{4}[-\s]?\d{4})(?![\d-])/g;
const ACCOUNT_PATTERN = /(?<![\d-])(\d{3,4}-\d{2,6}-\d{4,7})(?![\d-])/g;

/** PDF.js affine matrix composition: a followed by b (a * b). */
export function multiplyTransform(a: Matrix6, b: Matrix6): Matrix6 {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

/** Maps a PDF.js text item into a normalized viewport rectangle using the composed affine transform. */
export function textItemGeometry(item: PdfTextItem, viewport: PdfViewportLike): ItemGeometry | null {
  if (!Number.isFinite(viewport.width) || !Number.isFinite(viewport.height) || viewport.width <= 0 || viewport.height <= 0)
    return null;
  const combined = multiplyTransform(viewport.transform, item.transform);
  const scaleX = Math.hypot(item.transform[0], item.transform[1]);
  const scaleY = Math.hypot(item.transform[2], item.transform[3]);
  // PDF.js text item width/height are already scaled into PDF user units; divide out
  // the font scale from the composed matrix so they are not scaled twice.
  const ux = scaleX > 0 ? item.width / scaleX : 0;
  const uy = scaleY > 0 ? item.height / scaleY : 0;
  const vx = ux * combined[0], vy = ux * combined[1];
  // PDF +Y is the glyph ascender direction; viewport.transform flips PDF Y-up
  // into canvas Y-down, so +uy * combined[2..3] points toward the top of the glyph.
  const hx = uy * combined[2], hy = uy * combined[3];
  // Descenders (g/p/y) extend opposite the ascender from the baseline.
  const dx = -0.2 * hx, dy = -0.2 * hy;
  const ox = combined[4], oy = combined[5];
  const xs = [ox, ox + vx, ox + hx, ox + vx + hx, ox + dx, ox + vx + dx];
  const ys = [oy, oy + vy, oy + hy, oy + vy + hy, oy + dy, oy + vy + dy];
  const x0 = Math.min(...xs) / viewport.width;
  const x1 = Math.max(...xs) / viewport.width;
  const y0 = Math.min(...ys) / viewport.height;
  const y1 = Math.max(...ys) / viewport.height;
  return {
    rect: { x: clampUnit(x0), y: clampUnit(y0), w: Math.max(0, Math.min(1 - clampUnit(x0), x1 - x0)), h: Math.max(0, Math.min(1 - clampUnit(y0), y1 - y0)) },
    baseline: oy / viewport.height,
    fontHeight: Math.abs(uy) * Math.hypot(combined[2], combined[3]) / viewport.height,
  };
}

function clampUnit(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}

/** Classic Korean RRN check digit; note post-2020 numbers may not satisfy it. */
export function isValidRrnChecksum(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  if (digits.length !== 13)
    return false;
  const weights = [2, 3, 4, 5, 6, 7, 8, 9, 2, 3, 4, 5];
  const sum = weights.reduce((total, weight, index) => total + Number(digits[index]) * weight, 0);
  return (11 - (sum % 11)) % 10 === Number(digits[12]);
}

export function luhnValid(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  if (!/^\d{13,19}$/.test(digits))
    return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = Number(digits[i]);
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

function isValidRrn(raw: string, strictRrn: boolean): boolean {
  if (!RRN_SHAPE.test(raw))
    return false;
  const month = Number(raw.slice(2, 4));
  const day = Number(raw.slice(4, 6));
  if (month < 1 || month > 12 || day < 1 || day > 31)
    return false;
  return !strictRrn || isValidRrnChecksum(raw);
}

function isValidAccount(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  return digits.length >= 10 && digits.length <= 14;
}

/** Returns a masked display string only; never returns or embeds the raw match. */
export function maskPiiPreview(category: PiiCategory, raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (category === 'rrn') {
    const dash = raw.indexOf('-');
    if (dash < 0)
      return '*'.repeat(raw.length);
    const visible = dash + 2;
    return raw.slice(0, visible) + '*'.repeat(Math.max(0, raw.length - visible));
  }
  if (category === 'phone') {
    const area = digits.startsWith('02') ? digits.slice(0, 2) : digits.slice(0, 3);
    const tail = digits.slice(-4);
    const middle = Math.max(0, digits.length - area.length - tail.length);
    return `${area}-${'*'.repeat(middle)}-${tail}`;
  }
  if (category === 'email') {
    const at = raw.indexOf('@');
    if (at < 0)
      return '*'.repeat(raw.length);
    return `${raw.slice(0, Math.min(2, raw.length))}***@${raw.slice(at + 1)}`;
  }
  if (digits.length === 16)
    return `${digits.slice(0, 4)}-****-****-${digits.slice(-4)}`;
  const groups = raw.split('-');
  if (groups.length < 2)
    return '*'.repeat(raw.length);
  return [groups[0], ...groups.slice(1).map(group => '*'.repeat(group.length))].join('-');
}

function collectMatches(text: string, strictRrn: boolean): PatternMatch[] {
  const found: PatternMatch[] = [];
  const add = (pattern: RegExp, category: PiiCategory, predicate: (raw: string) => boolean) => {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const raw = match[1];
      if (predicate(raw))
        found.push({ category, start: match.index ?? 0, end: (match.index ?? 0) + raw.length, raw });
    }
  };
  add(RRN_PATTERN, 'rrn', raw => isValidRrn(raw, strictRrn));
  add(PHONE_PATTERN, 'phone', () => true);
  add(EMAIL_PATTERN, 'email', () => true);
  add(CARD_PATTERN, 'financial', luhnValid);
  add(ACCOUNT_PATTERN, 'financial', isValidAccount);
  found.sort((a, b) => a.start - b.start || CATEGORY_PRIORITY[a.category] - CATEGORY_PRIORITY[b.category] || b.end - a.end);
  const accepted: PatternMatch[] = [];
  for (const candidate of found) {
    if (accepted.some(existing => candidate.start < existing.end && existing.start < candidate.end))
      continue;
    accepted.push(candidate);
  }
  return accepted;
}

function buildLineSegments(line: readonly LineEntry[]): { text: string; segments: TextSegment[] } {
  let text = '';
  const segments: TextSegment[] = [];
  for (let i = 0; i < line.length; i++) {
    const entry = line[i];
    if (i > 0) {
      const previous = line[i - 1];
      const gap = entry.geometry.rect.x - (previous.geometry.rect.x + previous.geometry.rect.w);
      const spaceWidth = Math.max(previous.geometry.fontHeight, entry.geometry.fontHeight) * SPACE_WIDTH_RATIO;
      if (gap > spaceWidth)
        text += ' ';
    }
    const start = text.length;
    text += entry.str;
    segments.push({ text: entry.str, entryIndex: i, start, end: text.length });
  }
  return { text, segments };
}

function matchRect(match: PatternMatch, line: readonly LineEntry[], segments: readonly TextSegment[]): MaskRect | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  let fontHeight = 0;
  let parts = 0;
  for (const segment of segments) {
    if (segment.end <= match.start || segment.start >= match.end)
      continue;
    const rect = line[segment.entryIndex].geometry.rect;
    const from = Math.max(0, match.start - segment.start);
    const to = Math.min(segment.text.length, match.end - segment.start);
    const left = segment.text.length > 0 ? rect.x + (from / segment.text.length) * rect.w : rect.x;
    const right = segment.text.length > 0 ? rect.x + (to / segment.text.length) * rect.w : rect.x + rect.w;
    x0 = Math.min(x0, left);
    x1 = Math.max(x1, right);
    y0 = Math.min(y0, rect.y);
    y1 = Math.max(y1, rect.y + rect.h);
    fontHeight = Math.max(fontHeight, line[segment.entryIndex].geometry.fontHeight);
    parts++;
  }
  if (parts === 0)
    return null;
  const padX = Math.max(PAD_X, fontHeight * 0.12);
  const padY = Math.max(PAD_Y, fontHeight * 0.12);
  const left = clampUnit(x0 - padX);
  const top = clampUnit(y0 - padY);
  const right = clampUnit(x1 + padX);
  const bottom = clampUnit(y1 + padY);
  return { x: left, y: top, w: Math.max(Number.EPSILON, right - left), h: Math.max(Number.EPSILON, bottom - top) };
}

function splitLines(entries: readonly LineEntry[]): LineEntry[][] {
  const sorted = [...entries].sort((a, b) => a.geometry.baseline - b.geometry.baseline || a.geometry.rect.x - b.geometry.rect.x);
  const lines: LineEntry[][] = [];
  let current: LineEntry[] = [];
  for (const entry of sorted) {
    const reference = current[0];
    if (reference && Math.abs(entry.geometry.baseline - reference.geometry.baseline) > LINE_TOLERANCE * Math.max(entry.geometry.fontHeight, reference.geometry.fontHeight)) {
      lines.push(current.sort((a, b) => a.geometry.rect.x - b.geometry.rect.x));
      current = [];
    }
    current.push(entry);
  }
  if (current.length)
    lines.push(current.sort((a, b) => a.geometry.rect.x - b.geometry.rect.x));
  return lines;
}

/** Detects PII suggestions from PDF text items; returns only masked previews and normalized rectangles. */
export function detectPiiFromPages(pages: readonly PdfPageText[], options: DetectPiiOptions = {}): PiiScanResult {
  const strictRrn = options.strictRrn === true;
  const suggestions: PiiSuggestion[] = [];
  let hasTextLayer = false;
  for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
    const page = pages[pageIndex];
    const entries: LineEntry[] = [];
    for (const item of page.items) {
      if (!item.str || item.str.length === 0)
        continue;
      if (item.str.trim().length > 0)
        hasTextLayer = true;
      const geometry = textItemGeometry(item, page.viewport);
      if (geometry)
        entries.push({ str: item.str, geometry });
    }
    if (entries.length === 0)
      continue;
    for (const line of splitLines(entries)) {
      const { text, segments } = buildLineSegments(line);
      for (const match of collectMatches(text, strictRrn)) {
        const rect = matchRect(match, line, segments);
        if (!rect)
          continue;
        suggestions.push({
          id: `pii-${pageIndex}-${suggestions.length}`,
          pageIndex,
          category: match.category,
          maskedPreview: maskPiiPreview(match.category, match.raw),
          rect,
        });
      }
    }
  }
  return { hasTextLayer, suggestions };
}

/** Merges selected suggestions into a single masks-by-page update, skipping already-applied coordinates. */
export function mergePiiMasks(
  current: MasksByPage,
  suggestions: readonly PiiSuggestion[],
  selected: ReadonlySet<string>,
): { next: MasksByPage; added: number } {
  const next: MasksByPage = Object.fromEntries(
    Object.entries(current).map(([page, masks]) => [page, masks.map(mask => ({ ...mask }))]),
  );
  let added = 0;
  for (const suggestion of suggestions) {
    if (!selected.has(suggestion.id))
      continue;
    const masks = next[suggestion.pageIndex] ?? [];
    if (maskExists(masks, suggestion.rect))
      continue;
    next[suggestion.pageIndex] = [...masks, { ...suggestion.rect }];
    added++;
  }
  return { next, added };
}
