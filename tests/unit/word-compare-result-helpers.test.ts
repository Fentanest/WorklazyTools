import assert from "node:assert/strict";
import test from "node:test";

import type { WordDocumentViewItem } from "../../src/features/word-compare/types.ts";
import {
  buildDocumentRows,
  documentBlockClasses,
  documentMetadataClasses,
  documentParagraphClasses,
  inlineCommentClasses,
} from "../../src/features/word-compare/wordCompareResultHelpers.ts";

const item = (kind: WordDocumentViewItem["kind"], blockType: "paragraph" | "table" = "paragraph"): WordDocumentViewItem => ({
  kind,
  blockType,
  section: "body",
  beforeLocation: "p1",
  afterLocation: "p1",
  before: "before",
  after: "after",
  segments: [],
  comments: [],
});

test("buildDocumentRows keeps original indices when not folding", () => {
  const items = [item("unchanged"), item("changed"), item("added", "table")];
  assert.deepEqual(buildDocumentRows(items, false, []), items.map((entry, index) => ({ type: "item", item: entry, index })));
});

test("buildDocumentRows folds unchanged runs and honors expanded ranges", () => {
  const items = [
    item("changed"),
    item("unchanged"),
    item("unchanged", "table"),
    item("changed"),
    item("unchanged"),
  ];
  assert.deepEqual(buildDocumentRows(items, true, []), [
    { type: "item", item: items[0], index: 0 },
    { type: "fold", from: 1, to: 2, paragraphs: 1, tables: 1 },
    { type: "item", item: items[3], index: 3 },
    { type: "fold", from: 4, to: 4, paragraphs: 1, tables: 0 },
  ]);
  assert.deepEqual(buildDocumentRows(items, true, [[1, 2]]), [
    { type: "item", item: items[0], index: 0 },
    { type: "item", item: items[1], index: 1 },
    { type: "item", item: items[2], index: 2 },
    { type: "item", item: items[3], index: 3 },
    { type: "fold", from: 4, to: 4, paragraphs: 1, tables: 0 },
  ]);
});

test("block and paragraph class helpers reflect side, missing state and change kind", () => {
  const changed = item("changed");
  assert.match(documentBlockClasses(changed, "before", false, true, false, false), /pt-7/);
  assert.match(documentBlockClasses(changed, "before", false, false, true, true), /min-h-20.*py-2/);
  assert.match(documentBlockClasses(changed, "before", false, false, false, false), /shadow-\[inset_3px_0_#0000ff\]/);
  assert.match(documentBlockClasses(changed, "after", false, false, false, false), /shadow-\[inset_3px_0_#ff2d2d\]/);
  assert.match(documentBlockClasses(item("moved"), "before", true, false, false, false), /flex flex-col justify-center/);
  assert.match(documentMetadataClasses(item("unchanged"), false), /hidden/);
  assert.match(documentMetadataClasses(changed, true), /mb-1/);
  assert.match(documentParagraphClasses("format"), /bg-violet-500\/10/);
  assert.doesNotMatch(documentParagraphClasses("unchanged"), /bg-violet-500\/10/);
  assert.match(inlineCommentClasses("changed"), /border-l-amber-500/);
  assert.match(inlineCommentClasses("deleted"), /border-l-blue-700/);
});
