import assert from "node:assert/strict";
import test from "node:test";

import {
  coalesceWordDiffSegments,
  diffCharacters,
  diffText,
  diffUnits,
  longestContiguousMatch,
  tokenize,
} from "../../src/features/document-compare/documentTextDiff.ts";

test("diffText preserves equal prefix, deletion and insertion", () => {
  assert.deepEqual(diffText("the quick brown fox", "the fast brown fox"), [
    { type: "equal", text: "the " },
    { type: "deleted", text: "quick" },
    { type: "added", text: "fast" },
    { type: "equal", text: " brown fox" },
  ]);
  assert.deepEqual(diffText("", ""), []);
  assert.deepEqual(diffText("same", "same"), [{ type: "equal", text: "same" }]);
});

test("tokenize keeps grouped numbers, words, whitespace and punctuation apart", () => {
  assert.deepEqual(tokenize("Total 1,234.50 USD!"), ["Total", " ", "1,234.50", " ", "USD", "!"]);
});

test("coalesceWordDiffSegments merges substitutions split by punctuation or spacing", () => {
  assert.deepEqual(diffText("one, $100", "two, $200"), [
    { type: "deleted", text: "one, $100" },
    { type: "added", text: "two, $200" },
  ]);
  assert.deepEqual(coalesceWordDiffSegments([
    { type: "deleted", text: "old" },
    { type: "equal", text: " " },
    { type: "added", text: "new" },
    { type: "equal", text: " tail" },
  ]), [
    { type: "deleted", text: "old " },
    { type: "added", text: " new" },
    { type: "equal", text: " tail" },
  ]);
  assert.deepEqual(coalesceWordDiffSegments([
    { type: "deleted", text: "removed" },
    { type: "equal", text: ", " },
    { type: "added", text: "inserted" },
  ]), [
    { type: "deleted", text: "removed" },
    { type: "equal", text: ", " },
    { type: "added", text: "inserted" },
  ]);
});

test("diffCharacters finds the longest contiguous character match and merges runs", () => {
  assert.deepEqual(diffCharacters("abcdef", "abXYef"), [
    { type: "equal", text: "ab" },
    { type: "deleted", text: "cd" },
    { type: "added", text: "XY" },
    { type: "equal", text: "ef" },
  ]);
  assert.deepEqual(longestContiguousMatch(["a", "b", "c"], ["x", "b", "c"], { leftStart: 0, leftEnd: 3, rightStart: 0, rightEnd: 3 }),
    { left: 1, right: 1, size: 2 });
  assert.deepEqual(diffUnits(["a"], ["b"], "a", "b"), [{ type: "deleted", text: "a" }, { type: "added", text: "b" }]);
});

test("large inputs fall back to whole-side replacement instead of quadratic tables", () => {
  const before = "x".repeat(1400);
  const after = "y".repeat(1400);
  assert.deepEqual(diffCharacters(before, after), [{ type: "deleted", text: before }, { type: "added", text: after }]);
  const words = Array.from({ length: 1400 }, () => "word");
  assert.deepEqual(diffUnits(words, words.map(() => "term"), before, after), [
    { type: "deleted", text: before },
    { type: "added", text: after },
  ]);
});
