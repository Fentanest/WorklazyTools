import assert from "node:assert/strict";
import test from "node:test";

import type { WordCellComment } from "../../src/features/word-compare/types.ts";
import {
  compareDocumentModels,
  type ComparisonModel,
  type ComparisonRecord,
} from "../../src/features/document-compare/documentComparison.ts";
import type { DocumentSourceReference } from "../../src/features/document-compare/comparisonManifest.ts";
import {
  combineRecords,
  compareComments,
  compareRecord,
  decisionOf,
  expandedStyles,
  inlineFormattingChanges,
  markReplacedParagraphShapes,
  paragraphDecisions,
  scopedComparisonModel,
  scopedMetadata,
} from "../../src/features/document-compare/documentRecordCompare.ts";

const record = (text: string, location = "p1"): ComparisonRecord => ({ text, format: "", location });

test("combineRecords joins text, formats and locations", () => {
  assert.equal(combineRecords([]), undefined);
  const combined = combineRecords([
    { ...record("first", "p1"), format: "bold", pageNumber: 2 },
    { ...record("second", "p2"), format: "italic" },
  ]);
  assert.equal(combined?.text, "first\nsecond");
  assert.equal(combined?.format, "bold||paragraph-break||italic");
  assert.equal(combined?.location, "p1~p2");
  assert.equal(combined?.pageNumber, 2);
  assert.deepEqual(combined?.formatRuns, undefined);
});

test("decisionOf builds text segments and synthetic split comparisons", () => {
  const decision = decisionOf([record("Old sentence")], [record("New sentence")]);
  assert.equal(decision.type, "paragraph");
  assert.equal(decision.beforeText, "Old sentence");
  assert.equal(decision.afterText, "New sentence");
  assert.deepEqual(decision.segments.map((segment) => segment.type), ["deleted", "added", "equal"]);
  assert.equal(decision.comparisons.length, 1);

  const split = decisionOf([record("whole line")], [record("whole"), record(" line")]);
  assert.deepEqual(split.splitSlices, [[0, 5], [5, 10]]);
  assert.equal(split.comparisons.length, 3);
  assert.equal(paragraphDecisions([record("A")], [record("B")], "context").length, 2);
  assert.equal(paragraphDecisions([record("A")], [record("A")], "context").length, 1);
});

test("inlineFormattingChanges emits format-only changes on equal text", () => {
  const before: ComparisonRecord = {
    ...record("hello"),
    formatRuns: [{ text: "he", style: "bold" }, { text: "llo", style: "plain" }],
  };
  const after: ComparisonRecord = {
    ...record("hello"),
    formatRuns: [{ text: "he", style: "plain" }, { text: "llo", style: "plain" }],
  };
  assert.deepEqual(expandedStyles("hello", before.formatRuns!), ["bold", "bold", "plain", "plain", "plain"]);
  assert.equal(expandedStyles("other", before.formatRuns!), undefined);
  const changes = inlineFormattingChanges(before, after, "body");
  assert.equal(changes.length, 1);
  assert.equal(changes[0].kind, "format");
  assert.equal(changes[0].before, "he");
  assert.equal(changes[0].after, "he");
});

test("compareComments and compareRecord classify added, changed and unchanged items", () => {
  const before: WordCellComment[] = [{ id: "1", author: "A", text: "note" }];
  const after: WordCellComment[] = [{ id: "2", author: "B", text: "revised" }];
  const compared = compareComments(before, after);
  assert.equal(compared.length, 1);
  assert.equal(compared[0].kind, "changed");
  assert.equal(compared[0].beforeAuthor, "A");
  assert.equal(compared[0].afterAuthor, "B");

  const changes: import("../../src/features/word-compare/types.ts").WordDiffItem[] = [];
  const view = compareRecord(record("before", "p1"), record("after", "p1"), "headerFooter", changes, false);
  assert.equal(view.kind, "changed");
  assert.equal(changes.length, 1);
  assert.equal(changes[0].section, "headerFooter");
  assert.equal(compareRecord(record("same"), record("same"), "note", changes, false).kind, "unchanged");
});

test("scopedMetadata and scopedComparisonModel respect options and comment projections", () => {
  const model: ComparisonModel = {
    blocks: [{ type: "paragraph", ...record("Body") }],
    headerFooter: [record("Header")],
    notes: [record("Note")],
    comments: [{ ...record("Comment"), commentId: "c1" }],
    warnings: [],
  };
  assert.deepEqual(scopedMetadata(model, model.headerFooter, { formatting: false, tables: true, metadata: false }), []);
  assert.equal(scopedMetadata(model, model.headerFooter, { formatting: false, tables: true, metadata: true }).length, 1);
  const scoped = scopedComparisonModel(model, { formatting: false, tables: true, metadata: false });
  assert.deepEqual(scoped.comments, []);
  assert.deepEqual(scoped.headerFooter, []);
  assert.equal(scoped.blocks.length, 1);
});

test("markReplacedParagraphShapes marks multi-paragraph groups as replacements", () => {
  const manifest = {
    decisions: [],
    formattingMask: { effective: {} },
    sources: { before: [], after: [] },
  } as unknown as Parameters<typeof markReplacedParagraphShapes>[0];
  const source = (index: number): DocumentSourceReference => ({ part: "word/document.xml", path: [index], kind: "paragraph" });
  const decisions = [decisionOf([record("Alpha")], [record("Beta")])];
  decisions[0].before.push(source(0), source(1));
  decisions[0].after.push(source(0));
  markReplacedParagraphShapes(manifest, decisions);
  assert.equal(decisions[0].trackedRepresentation, "revision");
  decisions[0].after.push(source(1));
  markReplacedParagraphShapes(manifest, decisions);
  assert.equal(decisions[0].trackedRepresentation, "replace");
  assert.equal(decisions[0].trackedReason, "paragraph-shape");
});

test("compareDocumentModels throws exact Korean and English errors when formatting mask is disabled without DOCX source inventory", () => {
  const model: ComparisonModel = {
    blocks: [{ type: "paragraph", ...record("Body") }],
    headerFooter: [],
    notes: [],
    warnings: [],
  };
  const options = {
    formatting: true,
    tables: true,
    metadata: true,
    formattingMask: { numbering: false },
  };
  assert.throws(
    () => compareDocumentModels("before", "after", model, model, options, "ko"),
    (error: unknown) => error instanceof Error && error.message === "세부 서식 선택은 두 파일 모두 DOCX일 때 사용할 수 있습니다.",
  );
  assert.throws(
    () => compareDocumentModels("before", "after", model, model, options, "en"),
    (error: unknown) => error instanceof Error && error.message === "Detailed formatting groups require two DOCX files.",
  );
});
