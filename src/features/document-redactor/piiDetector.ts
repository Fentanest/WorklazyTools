import type { MaskRect } from './types.ts';
import type { MasksByPage } from './uiState.ts';
import { maskExists } from './uiState.ts';

export type PiiCategory = 'rrn' | 'phone' | 'email' | 'bizno' | 'financial' | 'custom';
export type RrnMaskMode = 'full' | 'rear7' | 'rear6';
export type PhoneMaskMode = 'full' | 'middle';
export const DEFAULT_RRN_MASK_MODE: RrnMaskMode = 'rear7';
export const DEFAULT_PHONE_MASK_MODE: PhoneMaskMode = 'full';
export const MAX_CUSTOM_WORDS = 50;
export const MIN_CUSTOM_WORD_LENGTH = 2;
export const MAX_CUSTOM_WORD_LENGTH = 80;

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
  rrnMode?: RrnMaskMode;
  phoneMode?: PhoneMaskMode;
  includeBizno?: boolean;
  customWords?: readonly string[];
}

interface ItemGeometry {
  rect: MaskRect;
  baseline: number;
  fontHeight: number;
  ox: number;
  oy: number;
  ax: number;
  ay: number;
  hx: number;
  hy: number;
  dirX: number;
  dirY: number;
  advanceLen: number;
  fontHeightPx: number;
  viewportWidth: number;
  viewportHeight: number;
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
  maskStart: number;
  maskEnd: number;
  raw: string;
}

const CATEGORY_PRIORITY: Record<PiiCategory, number> = { rrn: 0, phone: 1, email: 2, bizno: 3, financial: 4, custom: 5 };
const LINE_TOLERANCE = 0.6;
const SPACE_WIDTH_RATIO = 0.3;
const ASCENDER_RATIO = 1.05;
const DESCENDER_RATIO = -0.25;
const INTERIOR_SPLIT_MARGIN_RATIO = 0.35;
const PAD_ALONG_RATIO = 0.12;
const PAD_ALONG_MIN_PX = 1.5;
const PAD_CROSS_RATIO = 0.05;
const PAD_CROSS_MIN_PX = 0.5;
const NARROW_GLYPHS = new Set(['i', 'j', 'l', 'I', "'", '|']);
const HALF_WIDTH_GLYPHS = new Set([' ', '.', ',', ':', ';', '!', '"', '(', ')', '[', ']', '/', '-', '–', 'f', 't', 'r']);
const WIDE_GLYPHS = new Set(['@', 'W', 'M', 'm', '%']);

const RRN_SHAPE = /^\d{6}[- –][1-8]\d{6}$/;
const RRN_PATTERN = /(?<!\d)(\d{6}[- –][1-8]\d{6})(?!\d)/g;
const PHONE_PATTERN = /(?<!\d)((?:01[016789]|02|0[3-6][1-5]|070)[-.\s]?\d{3,4}[-.\s]?\d{4})(?!\d)/g;
const PHONE_MASK_PATTERN = /^((?:01[016789]|02|0[3-6][1-5]|070)[-.\s]?)(\d{3,4})([-.\s]?\d{4})$/;
const BIZNO_PATTERN = /(?<![\d\-–])(\d{3}([- –])\d{2}\2\d{5})(?![\d\-–])/g;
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
  const ax = ux * combined[0], ay = ux * combined[1];
  // PDF +Y is the glyph ascender direction; viewport.transform flips PDF Y-up
  // into canvas Y-down, so +uy * combined[2..3] points toward the top of the glyph.
  const hx = uy * combined[2], hy = uy * combined[3];
  // Descenders (g/p/y) extend opposite the ascender from the baseline.
  const dx = -0.2 * hx, dy = -0.2 * hy;
  const ox = combined[4], oy = combined[5];
  const xs = [ox, ox + ax, ox + hx, ox + ax + hx, ox + dx, ox + ax + dx];
  const ys = [oy, oy + ay, oy + hy, oy + ay + hy, oy + dy, oy + ay + dy];
  const x0 = Math.min(...xs) / viewport.width;
  const x1 = Math.max(...xs) / viewport.width;
  const y0 = Math.min(...ys) / viewport.height;
  const y1 = Math.max(...ys) / viewport.height;
  const advanceLen = Math.hypot(ax, ay);
  const basisLen = Math.hypot(combined[0], combined[1]);
  const dirX = advanceLen > 0 ? ax / advanceLen : (basisLen > 0 ? combined[0] / basisLen : 1);
  const dirY = advanceLen > 0 ? ay / advanceLen : (basisLen > 0 ? combined[1] / basisLen : 0);
  const fontHeightPx = Math.hypot(hx, hy);
  return {
    rect: { x: clampUnit(x0), y: clampUnit(y0), w: Math.max(0, Math.min(1 - clampUnit(x0), x1 - x0)), h: Math.max(0, Math.min(1 - clampUnit(y0), y1 - y0)) },
    baseline: oy / viewport.height,
    fontHeight: fontHeightPx / viewport.height,
    ox,
    oy,
    ax,
    ay,
    hx,
    hy,
    dirX,
    dirY,
    advanceLen,
    fontHeightPx,
    viewportWidth: viewport.width,
    viewportHeight: viewport.height,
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

export function isValidBiznoChecksum(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  if (digits.length !== 10)
    return false;
  const weights = [1, 3, 7, 1, 3, 7, 1, 3, 5];
  let sum = 0;
  for (let i = 0; i < 9; i++)
    sum += Number(digits[i]) * weights[i];
  sum += Math.floor((Number(digits[8]) * 5) / 10);
  return (10 - (sum % 10)) % 10 === Number(digits[9]);
}

export interface CustomWordsParseResult {
  words: string[];
  ignoredShortCount: number;
  ignoredLongCount: number;
  truncatedCount: number;
}

export function foldAsciiLower(value: string): string {
  let folded = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    folded += code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : value[i];
  }
  return folded;
}

export function parseCustomWords(input: string | readonly string[]): CustomWordsParseResult {
  const entries = typeof input === 'string'
    ? (input.trim() === '' ? [] : input.split(/,|\r?\n/))
    : input;
  let ignoredShortCount = 0;
  let ignoredLongCount = 0;
  const seen = new Set<string>();
  const accepted: string[] = [];
  for (const entry of entries) {
    const word = entry.trim();
    if (word.length === 0)
      continue;
    if (word.length < MIN_CUSTOM_WORD_LENGTH) {
      ignoredShortCount++;
      continue;
    }
    if (word.length > MAX_CUSTOM_WORD_LENGTH) {
      ignoredLongCount++;
      continue;
    }
    const folded = foldAsciiLower(word);
    if (seen.has(folded))
      continue;
    seen.add(folded);
    accepted.push(word);
  }
  const words = accepted.slice(0, MAX_CUSTOM_WORDS);
  return { words, ignoredShortCount, ignoredLongCount, truncatedCount: accepted.length - words.length };
}

function isValidRrn(raw: string, strictRrn: boolean): boolean {
  if (!RRN_SHAPE.test(raw))
    return false;
  const month = Number(raw.slice(2, 4));
  const day = Number(raw.slice(4, 6));
  if (month < 1 || month > 12 || day < 1 || day > 31)
    return false;
  return (!strictRrn && raw[6] === '-') || isValidRrnChecksum(raw);
}

function isValidAccount(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  return digits.length >= 10 && digits.length <= 14;
}

/** Returns a masked display string only; never returns or embeds the raw match. */
export function maskPiiPreview(category: PiiCategory, raw: string): string {
  if (category === 'custom') {
    const chars = Array.from(raw);
    if (chars.length >= 2)
      return chars[0] + '*'.repeat(chars.length - 1);
    return '*'.repeat(Math.max(1, chars.length));
  }
  if (category === 'bizno') {
    const parts = /^(\d{3})([- –])(\d{2})\2(\d{5})$/.exec(raw);
    if (parts)
      return `${parts[1]}${parts[2]}${'*'.repeat(parts[3].length)}${parts[2]}${'*'.repeat(parts[4].length)}`;
    const groups = raw.split(/[- –]/);
    if (groups.length === 3)
      return [groups[0], '*'.repeat(groups[1].length), '*'.repeat(groups[2].length)].join('-');
    return '*'.repeat(raw.length);
  }
  const digits = raw.replace(/\D/g, '');
  if (category === 'rrn') {
    const separator = raw.search(/[- –]/);
    if (separator < 0)
      return '*'.repeat(raw.length);
    const visible = separator + 2;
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

interface MatchOptions {
  strictRrn: boolean;
  rrnMode: RrnMaskMode;
  phoneMode: PhoneMaskMode;
  includeBizno: boolean;
  customWords: readonly string[];
}

function collectMatches(text: string, options: MatchOptions): PatternMatch[] {
  const { strictRrn, rrnMode, phoneMode, includeBizno, customWords } = options;
  const found: PatternMatch[] = [];
  const add = (
    pattern: RegExp,
    category: PiiCategory,
    predicate: (raw: string) => boolean,
    maskRange?: (raw: string, start: number, end: number) => [number, number],
  ) => {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const raw = match[1];
      if (!predicate(raw))
        continue;
      const start = match.index ?? 0;
      const end = start + raw.length;
      const [maskStart, maskEnd] = maskRange ? maskRange(raw, start, end) : [start, end];
      found.push({ category, start, end, maskStart, maskEnd, raw });
    }
  };
  add(RRN_PATTERN, 'rrn', raw => isValidRrn(raw, strictRrn), (_raw, start, end) => {
    if (rrnMode === 'full')
      return [start, end];
    if (rrnMode === 'rear6')
      return [start + 8, end];
    return [start + 7, end];
  });
  add(PHONE_PATTERN, 'phone', () => true, (raw, start, end) => {
    if (phoneMode !== 'middle')
      return [start, end];
    const parts = PHONE_MASK_PATTERN.exec(raw);
    if (!parts)
      return [start, end];
    const maskStart = start + parts[1].length;
    return [maskStart, maskStart + parts[2].length];
  });
  add(EMAIL_PATTERN, 'email', () => true);
  if (includeBizno)
    add(BIZNO_PATTERN, 'bizno', raw => isValidBiznoChecksum(raw));
  add(CARD_PATTERN, 'financial', luhnValid);
  add(ACCOUNT_PATTERN, 'financial', isValidAccount);
  if (customWords.length > 0) {
    const foldedText = foldAsciiLower(text);
    for (const word of customWords) {
      const foldedWord = foldAsciiLower(word);
      if (!foldedWord)
        continue;
      let pos = 0;
      while (pos <= foldedText.length - foldedWord.length) {
        const index = foldedText.indexOf(foldedWord, pos);
        if (index < 0)
          break;
        const end = index + foldedWord.length;
        found.push({ category: 'custom', start: index, end, maskStart: index, maskEnd: end, raw: text.slice(index, end) });
        pos = index + word.length;
      }
    }
  }
  found.sort((a, b) => a.start - b.start || CATEGORY_PRIORITY[a.category] - CATEGORY_PRIORITY[b.category] || b.end - a.end);
  const accepted: PatternMatch[] = [];
  for (const candidate of found) {
    if (accepted.some(existing => (
      existing.category !== 'custom' && candidate.category !== 'custom'
        ? candidate.start < existing.end && existing.start < candidate.end
        : candidate.maskStart >= existing.maskStart && candidate.maskEnd <= existing.maskEnd
    )))
      continue;
    accepted.push(candidate);
  }
  return accepted;
}

function charWidthWeight(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0;
  // Hangul, CJK ideographs, and fullwidth forms are ~1.8x-2.0x a tabular digit.
  if (
    (cp >= 0x1100 && cp <= 0x11FF) ||
    (cp >= 0x3000 && cp <= 0x9FFF) ||
    (cp >= 0xAC00 && cp <= 0xD7AF) ||
    (cp >= 0xF900 && cp <= 0xFAFF) ||
    (cp >= 0xFF01 && cp <= 0xFF60) ||
    (cp >= 0xFFE0 && cp <= 0xFFE6)
  )
    return 2.0;
  if (WIDE_GLYPHS.has(ch))
    return 1.5;
  if (ch === 'w')
    return 1.3;
  if (NARROW_GLYPHS.has(ch))
    return 0.45;
  if (HALF_WIDTH_GLYPHS.has(ch))
    return 0.55;
  if (ch >= 'A' && ch <= 'Z')
    return 1.15;
  return 1.0;
}

function weightedSubstringFraction(text: string, from: number, to: number): [number, number] {
  let total = 0;
  let beforeStart = 0;
  let beforeEnd = 0;
  for (let i = 0; i < text.length; i++) {
    const weight = charWidthWeight(text[i]);
    if (i < from)
      beforeStart += weight;
    if (i < to)
      beforeEnd += weight;
    total += weight;
  }
  if (total <= 0)
    return [0, 1];
  return [beforeStart / total, beforeEnd / total];
}

function orientationBucket(dirX: number, dirY: number): number {
  const angle = Math.atan2(dirY, dirX);
  const normalized = angle < 0 ? angle + Math.PI * 2 : angle;
  return Math.round(normalized / (Math.PI / 12)) % 24;
}

function alongCoordinate(geom: ItemGeometry, dirX = geom.dirX, dirY = geom.dirY): number {
  return geom.ox * dirX + geom.oy * dirY;
}

function acrossCoordinate(geom: ItemGeometry, dirX = geom.dirX, dirY = geom.dirY): number {
  return geom.ox * -dirY + geom.oy * dirX;
}

function buildLineSegments(line: readonly LineEntry[]): { text: string; segments: TextSegment[] } {
  let text = '';
  const segments: TextSegment[] = [];
  const ref = line[0]?.geometry;
  for (let i = 0; i < line.length; i++) {
    const entry = line[i];
    if (i > 0 && ref) {
      const previous = line[i - 1].geometry;
      const prevEndAlong = (previous.ox + previous.ax) * ref.dirX + (previous.oy + previous.ay) * ref.dirY;
      const curStartAlong = alongCoordinate(entry.geometry, ref.dirX, ref.dirY);
      const gap = curStartAlong - prevEndAlong;
      const spaceWidth = Math.max(previous.fontHeightPx, entry.geometry.fontHeightPx) * SPACE_WIDTH_RATIO;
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
  let parts = 0;
  for (const segment of segments) {
    if (segment.end <= match.maskStart || segment.start >= match.maskEnd)
      continue;
    const geom = line[segment.entryIndex].geometry;
    const len = segment.text.length;
    const from = Math.max(0, match.maskStart - segment.start);
    const to = Math.min(len, match.maskEnd - segment.start);
    const rawStartFrac = len > 0 ? from / len : 0;
    const rawEndFrac = len > 0 ? to / len : 1;
    const [weightedStartFrac, weightedEndFrac] = weightedSubstringFraction(segment.text, from, to);
    // Compensate for font kerning / glyph width delta at interior substring boundaries while staying within [0, 1].
    const interiorMargin = geom.advanceLen > 0 ? (geom.fontHeightPx * INTERIOR_SPLIT_MARGIN_RATIO) / geom.advanceLen : 0;
    const startFrac = clampUnit(Math.min(rawStartFrac, weightedStartFrac) - (from > 0 ? interiorMargin : 0));
    const endFrac = clampUnit(Math.max(rawEndFrac, weightedEndFrac) + (to < len ? interiorMargin : 0));
    const padAlong = Math.max(PAD_ALONG_MIN_PX, geom.fontHeightPx * PAD_ALONG_RATIO);
    const padCross = Math.max(PAD_CROSS_MIN_PX, geom.fontHeightPx * PAD_CROSS_RATIO);
    const upX = geom.fontHeightPx > 0 ? geom.hx / geom.fontHeightPx : -geom.dirY;
    const upY = geom.fontHeightPx > 0 ? geom.hy / geom.fontHeightPx : geom.dirX;

    for (const [f, alongPad] of [[startFrac, -padAlong], [endFrac, padAlong]] as const) {
      for (const [d, crossPad] of [[DESCENDER_RATIO, -padCross], [ASCENDER_RATIO, padCross]] as const) {
        const px = geom.ox + f * geom.ax + alongPad * geom.dirX + d * geom.hx + crossPad * upX;
        const py = geom.oy + f * geom.ay + alongPad * geom.dirY + d * geom.hy + crossPad * upY;
        const nx = px / geom.viewportWidth;
        const ny = py / geom.viewportHeight;
        x0 = Math.min(x0, nx);
        x1 = Math.max(x1, nx);
        y0 = Math.min(y0, ny);
        y1 = Math.max(y1, ny);
      }
    }
    parts++;
  }
  if (parts === 0)
    return null;
  const left = clampUnit(x0);
  const top = clampUnit(y0);
  const right = clampUnit(x1);
  const bottom = clampUnit(y1);
  return { x: left, y: top, w: Math.max(Number.EPSILON, right - left), h: Math.max(Number.EPSILON, bottom - top) };
}

function splitLines(entries: readonly LineEntry[]): LineEntry[][] {
  const sorted = [...entries].sort((a, b) => {
    const bucketDiff = orientationBucket(a.geometry.dirX, a.geometry.dirY) - orientationBucket(b.geometry.dirX, b.geometry.dirY);
    if (bucketDiff !== 0)
      return bucketDiff;
    const acrossDiff = acrossCoordinate(a.geometry) - acrossCoordinate(b.geometry);
    if (Math.abs(acrossDiff) > 1e-6)
      return acrossDiff;
    return alongCoordinate(a.geometry) - alongCoordinate(b.geometry);
  });
  const lines: LineEntry[][] = [];
  let current: LineEntry[] = [];
  const flush = () => {
    if (current.length === 0)
      return;
    const ref = current[0].geometry;
    lines.push(current.sort((a, b) => alongCoordinate(a.geometry, ref.dirX, ref.dirY) - alongCoordinate(b.geometry, ref.dirX, ref.dirY)));
    current = [];
  };
  for (const entry of sorted) {
    const reference = current[0];
    if (reference) {
      const ref = reference.geometry;
      const dot = entry.geometry.dirX * ref.dirX + entry.geometry.dirY * ref.dirY;
      const acrossDelta = Math.abs(acrossCoordinate(entry.geometry, ref.dirX, ref.dirY) - acrossCoordinate(ref, ref.dirX, ref.dirY));
      const tolerance = LINE_TOLERANCE * Math.max(entry.geometry.fontHeightPx, ref.fontHeightPx);
      if (dot < 0.95 || acrossDelta > tolerance)
        flush();
    }
    current.push(entry);
  }
  flush();
  return lines;
}

/** Detects PII suggestions from PDF text items; returns only masked previews and normalized rectangles. */
export function detectPiiFromPages(pages: readonly PdfPageText[], options: DetectPiiOptions = {}): PiiScanResult {
  const strictRrn = options.strictRrn === true;
  const rrnMode = options.rrnMode ?? DEFAULT_RRN_MASK_MODE;
  const phoneMode = options.phoneMode ?? DEFAULT_PHONE_MASK_MODE;
  const includeBizno = options.includeBizno === true;
  const customWords = parseCustomWords(options.customWords ?? []).words;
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
      for (const match of collectMatches(text, { strictRrn, rrnMode, phoneMode, includeBizno, customWords })) {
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
