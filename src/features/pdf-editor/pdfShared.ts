import type { PdfWorkerResult } from "./types";

export function movePdfItem<T>(items: T[], from: number, to: number) {
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/** Move an ID-selected block in its current visual order, before a remaining item (or to the end). */
export function movePdfItemsById<T extends { id: string }>(items: readonly T[], movingIds: ReadonlySet<string>, beforeId?: string): T[] {
  if (beforeId && movingIds.has(beforeId)) return [...items];
  const moving = items.filter(item => movingIds.has(item.id));
  const remaining = items.filter(item => !movingIds.has(item.id));
  const beforeIndex = beforeId ? remaining.findIndex(item => item.id === beforeId) : remaining.length;
  if (!moving.length || beforeIndex < 0) return [...items];
  return [...remaining.slice(0, beforeIndex), ...moving, ...remaining.slice(beforeIndex)];
}

/** Map order preserves first source appearance, and page objects retain edits and thumbnail identity. */
export function groupPdfPagesBySource<T extends { id: string; sourceId: string }>(pages: readonly T[]) {
  const groups = new Map<string, { id: string; pages: T[] }>();
  for (const page of pages) {
    let group = groups.get(page.sourceId);
    if (!group) { group = { id: page.sourceId, pages: [] }; groups.set(page.sourceId, group); }
    group.pages.push(page);
  }
  return [...groups.values()];
}

export function pdfPageIndexesById(pages: readonly { id: string }[], pageIds: readonly string[]) {
  const selected = new Set(pageIds);
  return pages.flatMap((page, index) => selected.has(page.id) ? [index] : []);
}

export function normalizePdfRotation(value: number): 0 | 90 | 180 | 270 {
  return (((value % 360) + 360) % 360) as 0 | 90 | 180 | 270;
}

export function pdfBinaryResult(bytes: Uint8Array | ArrayBuffer, fileName: string, mimeType: string, warnings: string[]): PdfWorkerResult {
  const buffer = bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return { buffer, fileName, mimeType, warnings };
}

export function ensurePdfExtension(name: string, extension: string) {
  const base = name.trim().replace(/\.[^.]+$/, "") || "worklazy-result";
  return `${base}.${extension}`;
}

export function sanitizePdfFileName(name: string, fallback: string) {
  return name.trim().replace(/[\\/:*?"<>|]+/g, "-") || fallback;
}

export function compactPdfPageRange(indexes: readonly number[], sortAscending = false) {
  const uniqueIndexes = [...new Set(indexes.filter((index) => Number.isInteger(index) && index >= 0))];
  if (!uniqueIndexes.length) return "";
  if (sortAscending) uniqueIndexes.sort((left, right) => left - right);
  const numbers = uniqueIndexes.map((index) => index + 1);
  const parts: string[] = [];
  let start = numbers[0];
  let previous = numbers[0];
  let direction = 0;
  for (let index = 1; index <= numbers.length; index += 1) {
    const current = numbers[index];
    const nextDirection = current === undefined ? 0 : Math.sign(current - previous);
    if (current !== undefined && Math.abs(current - previous) === 1 && (direction === 0 || direction === nextDirection)) {
      direction = nextDirection;
      previous = current;
      continue;
    }
    parts.push(start === previous ? String(start) : `${start}-${previous}`);
    start = current;
    previous = current;
    direction = 0;
  }
  return parts.join(", ");
}

export function splitPdfPageRanges(pageCount: number, boundaryAfterIndexes: readonly number[]) {
  if (pageCount <= 0) return [];
  const boundaries = [...new Set(boundaryAfterIndexes)]
    .filter((index) => Number.isInteger(index) && index >= 0 && index < pageCount - 1)
    .sort((left, right) => left - right);
  const groups: number[][] = [];
  let start = 0;
  for (const boundary of boundaries) {
    groups.push(Array.from({ length: boundary - start + 1 }, (_, index) => start + index));
    start = boundary + 1;
  }
  groups.push(Array.from({ length: pageCount - start }, (_, index) => start + index));
  return groups;
}

export function extractContinuousSplitBoundaries(pageCount: number, rangeIndexesList: readonly (readonly number[])[]): number[] | null {
  if (pageCount <= 0 || rangeIndexesList.length < 2) return null;
  const boundaries: number[] = [];
  let expectedStart = 0;
  for (let groupIndex = 0; groupIndex < rangeIndexesList.length; groupIndex += 1) {
    const range = rangeIndexesList[groupIndex];
    if (!range.length) return null;
    for (let offset = 0; offset < range.length; offset += 1) {
      if (range[offset] !== expectedStart + offset) return null;
    }
    const last = range[range.length - 1];
    if (groupIndex < rangeIndexesList.length - 1) boundaries.push(last);
    expectedStart = last + 1;
  }
  return expectedStart - 1 === pageCount - 1 ? boundaries : null;
}

export function splitBoundariesEveryNPages(pageCount: number, pagesPerFile: number): number[] {
  const step = Math.max(1, Math.floor(pagesPerFile));
  if (pageCount <= 1 || !Number.isFinite(step) || step >= pageCount) return [];
  const boundaries: number[] = [];
  for (let boundary = step - 1; boundary < pageCount - 1; boundary += step) boundaries.push(boundary);
  return boundaries;
}

export function splitBoundariesIntoEqualParts(pageCount: number, partCount: number): number[] {
  const parts = Math.min(pageCount, Math.max(1, Math.floor(partCount)));
  if (pageCount <= 1 || parts <= 1) return [];
  const base = Math.floor(pageCount / parts);
  const remainder = pageCount % parts;
  const boundaries: number[] = [];
  let total = 0;
  for (let partIndex = 0; partIndex < parts - 1; partIndex += 1) {
    total += base + (partIndex < remainder ? 1 : 0);
    boundaries.push(total - 1);
  }
  return boundaries;
}

export function splitBoundariesBySource(pages: readonly { sourceId: string }[]): number[] {
  const boundaries: number[] = [];
  for (let index = 0; index < pages.length - 1; index += 1) {
    if (pages[index].sourceId !== pages[index + 1].sourceId) boundaries.push(index);
  }
  return boundaries;
}

export function hasOverlappingPdfRanges(rangeIndexesList: readonly (readonly number[])[]): boolean {
  const seen = new Set<number>();
  for (const range of rangeIndexesList) {
    for (const pageIndex of range) {
      if (seen.has(pageIndex)) return true;
      seen.add(pageIndex);
    }
  }
  return false;
}

export function mergePdfRangeIndexes(previousIndexes: readonly number[], currentIndexes: readonly number[]): number[] {
  return [...new Set([...previousIndexes, ...currentIndexes])];
}

export async function mapWithConcurrency<T, R>(items: readonly T[], concurrency: number, mapper: (item: T, index: number) => Promise<R>) {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(items.length, Math.max(1, Math.floor(concurrency)));
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(items[index], index);
    }
  }));
  return results;
}
