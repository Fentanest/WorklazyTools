import assert from "node:assert/strict";
import test from "node:test";

import {
  compactPdfPageRange,
  extractContinuousSplitBoundaries,
  hasOverlappingPdfRanges,
  mapWithConcurrency,
  mergePdfRangeIndexes,
  splitBoundariesBySource,
  splitBoundariesEveryNPages,
  splitBoundariesIntoEqualParts,
  splitPdfPageRanges,
} from "../../src/features/pdf-editor/pdfShared.ts";

test("bounded PDF page rendering preserves order and concurrency", async () => {
  let active = 0;
  let peak = 0;
  const values = await mapWithConcurrency([5, 4, 3, 2, 1], 3, async (value) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, value));
    active -= 1;
    return value * 2;
  });
  assert.deepEqual(values, [10, 8, 6, 4, 2]);
  assert.equal(peak, 3);
});

test("PDF page ranges compact visual selection without losing custom order", () => {
  assert.equal(compactPdfPageRange([0, 1, 2, 4]), "1-3, 5");
  assert.equal(compactPdfPageRange([4, 0, 1, 2]), "5, 1-3");
  assert.equal(compactPdfPageRange([4, 3, 2]), "5-3");
  assert.equal(compactPdfPageRange([4, 0, 1, 2], true), "1-3, 5");
});

test("quick PDF splitting creates complete continuous page groups", () => {
  assert.deepEqual(splitPdfPageRanges(7, [1, 4]), [[0, 1], [2, 3, 4], [5, 6]]);
  assert.deepEqual(splitPdfPageRanges(3, []), [[0, 1, 2]]);
  assert.deepEqual(splitPdfPageRanges(4, [2, 2, 9, -1]), [[0, 1, 2], [3]]);
});

test("continuous split boundaries round-trip contiguous ranges and reject gaps or overlap", () => {
  assert.deepEqual(extractContinuousSplitBoundaries(7, [[0, 1], [2, 3, 4], [5, 6]]), [1, 4]);
  assert.equal(extractContinuousSplitBoundaries(3, [[0, 1, 2]]), null);
  assert.equal(extractContinuousSplitBoundaries(4, [[0], [], [1, 2, 3]]), null);
  assert.equal(extractContinuousSplitBoundaries(4, [[0, 1], [3]]), null);
  assert.equal(extractContinuousSplitBoundaries(4, [[0, 2], [1, 3]]), null);
  assert.equal(extractContinuousSplitBoundaries(4, [[1, 2], [3]]), null);
  assert.equal(extractContinuousSplitBoundaries(3, [[0, 1], [1, 2]]), null);
});

test("quick split presets produce boundaries for pages per file, equal parts and source changes", () => {
  assert.deepEqual(splitBoundariesEveryNPages(7, 2), [1, 3, 5]);
  assert.deepEqual(splitBoundariesEveryNPages(6, 3), [2]);
  assert.deepEqual(splitBoundariesEveryNPages(2, 2), []);
  assert.deepEqual(splitBoundariesEveryNPages(1, 1), []);
  assert.deepEqual(splitBoundariesIntoEqualParts(10, 3), [3, 6]);
  assert.deepEqual(splitBoundariesIntoEqualParts(7, 2), [3]);
  assert.deepEqual(splitBoundariesIntoEqualParts(5, 9), [0, 1, 2, 3]);
  assert.deepEqual(splitBoundariesIntoEqualParts(1, 2), []);
  assert.deepEqual(splitBoundariesBySource([{ sourceId: "a" }, { sourceId: "a" }, { sourceId: "b" }, { sourceId: "b" }]), [1]);
});

test("overlap detection catches repeated pages across and within ranges and merge keeps order without duplicates", () => {
  assert.equal(hasOverlappingPdfRanges([[0, 1], [2, 3]]), false);
  assert.equal(hasOverlappingPdfRanges([[0, 1], [1, 2]]), true);
  assert.equal(hasOverlappingPdfRanges([[0, 1, 1]]), true);
  assert.deepEqual(mergePdfRangeIndexes([2, 0], [0, 3, 2, 1]), [2, 0, 3, 1]);
});
