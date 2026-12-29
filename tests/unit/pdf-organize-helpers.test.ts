import assert from "node:assert/strict";
import test from "node:test";

import { build } from "esbuild";

async function loadOrganizeHelpers() {
  const result = await build({
    entryPoints: ["src/features/pdf-editor/pdfOrganizeHelpers.ts"],
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    logLevel: "silent",
    define: { "import.meta.env": JSON.stringify({ BASE_URL: "/" }) },
    plugins: [{
      name: "url-asset",
      setup(builder) {
        builder.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: "url-asset" }));
        builder.onLoad({ filter: /.*/, namespace: "url-asset" }, () => ({ contents: 'export default "";', loader: "js" }));
      },
    }],
  });
  return await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`);
}

const page = (id: string) => ({ id, sourceId: "src", sourceName: "doc.pdf", sourcePageIndex: 0, rotation: 0 });

test("organize range rows summarize, name, and evaluate ranges with duplicate and invalid errors", async () => {
  const helpers = await loadOrganizeHelpers();
  assert.equal(helpers.UNASSIGNED_SECTION_ID, "__unassigned__");
  assert.equal(helpers.uniqueRangeName([], "en"), "split-01");
  assert.equal(helpers.createRangeRow(2, "en").name, "split-02");
  assert.equal(helpers.rangeSummaryText({ id: "r1", name: "", range: "", indexes: [], error: "" }, "en"), "Empty range");
  const evaluated = helpers.evaluateRangeRows([
    { id: "r1", name: "first", range: "1-2", pageIds: ["p1", "p2"] },
    { id: "r2", name: "second", range: "not-a-range", pageIds: [] },
  ], 3, "en");
  assert.deepEqual(evaluated[0].indexes, [0, 1]);
  assert.equal(evaluated[0].error, "");
  assert.notEqual(evaluated[1].error, "");
  const duplicate = helpers.evaluateRangeRows([
    { id: "r1", name: "same", range: "1", pageIds: ["p1"] },
    { id: "r2", name: "same", range: "2", pageIds: ["p2"] },
  ], 3, "en");
  assert.equal(duplicate[0].error, "This file name duplicates another range.");
});

test("organize range row page membership follows explicit page IDs and evaluated indexes", async () => {
  const helpers = await loadOrganizeHelpers();
  const pages = [page("p1"), page("p2"), page("p3")];
  assert.deepEqual(helpers.collectRangeRowPageIds({ id: "r", name: "", range: "", pageIds: ["p3", "missing"] }, undefined, pages), ["p3"]);
  assert.deepEqual(helpers.collectRangeRowPageIndexes({ id: "r", name: "", range: "", pageIds: ["p3", "p1"] }, undefined, pages), [2, 0]);
  assert.deepEqual(helpers.collectRangeRowPageIds({ id: "r", name: "", range: "", pageIds: undefined }, { indexes: [1, 2], error: "" }, pages), ["p2", "p3"]);
  const updated = helpers.rangeRowWithPages({ id: "r", name: "", range: "" }, "2-3", pages, "en");
  assert.deepEqual(updated.pageIds, ["p2", "p3"]);
  assert.deepEqual(updated.orderIds, ["p1", "p2", "p3"]);
  const invalid = helpers.rangeRowWithPages({ id: "r", name: "", range: "" }, "not-a-range", pages, "en");
  assert.equal(invalid.pageIds, undefined);
});

test("organize cross-section reassignment moves selected pages into the target range row", async () => {
  const helpers = await loadOrganizeHelpers();
  const pages = [page("p1"), page("p2"), page("p3")];
  const nextPages = [page("p2"), page("p1"), page("p3")];
  const rows = [
    { id: "r1", name: "first", range: "1", pageIds: ["p1"], orderIds: ["p1", "p2", "p3"] },
    { id: "r2", name: "second", range: "2", pageIds: ["p2"], orderIds: ["p1", "p2", "p3"] },
  ];
  const evaluated = [
    { ...rows[0], indexes: [0], error: "" },
    { ...rows[1], indexes: [1], error: "" },
  ];
  const reassigned = helpers.reassignRowsAfterCrossSectionDrag(rows, evaluated, pages, nextPages, new Set(["p1"]), "r2");
  assert.deepEqual(reassigned[0].pageIds, []);
  assert.equal(reassigned[0].range, "");
  assert.deepEqual(reassigned[1].pageIds, ["p2", "p1"]);
  assert.equal(reassigned[1].range, "1-2");
  assert.deepEqual(reassigned[1].orderIds, ["p2", "p1", "p3"]);
});

test("organize selection helpers toggle IDs, apply ranges, and include anchor spans", async () => {
  const helpers = await loadOrganizeHelpers();
  const pages = [page("p1"), page("p2"), page("p3"), page("p4")];
  assert.deepEqual([...helpers.toggleSetItem(new Set(["a"]), "a")], []);
  assert.deepEqual([...helpers.toggleSetItem(new Set(["a"]), "b")], ["a", "b"]);
  assert.deepEqual([...helpers.setItemsSelected(new Set(["a"]), ["a", "b"], false)], []);
  assert.deepEqual([...helpers.setItemsSelected(new Set(["a"]), ["b", "c"], true)], ["a", "b", "c"]);
  assert.deepEqual(helpers.pageIdsBetweenAnchor(pages, "p2", "p4"), ["p2", "p3", "p4"]);
  assert.deepEqual(helpers.pageIdsBetweenAnchor(pages, undefined, "p3"), ["p3"]);
  assert.deepEqual(helpers.toPagePlan({ ...page("p7"), sourcePageIndex: 4, rotation: 90 }), { sourceId: "src", pageIndex: 4, rotation: 90 });
});

test("organize range evaluation separates range syntax errors from file name errors", async () => {
  const helpers = await loadOrganizeHelpers();
  const evaluated = helpers.evaluateRangeRows([
    { id: "r1", name: "first", range: "1-2" },
    { id: "r2", name: "second", range: "not-a-range" },
  ], 5, "en");
  assert.equal(evaluated[0].rangeError, "");
  assert.equal(evaluated[0].error, "");
  assert.equal(evaluated[1].rangeError, "Check the format of page range 'not-a-range'.");
  assert.equal(evaluated[1].error, evaluated[1].rangeError);
  const named = helpers.evaluateRangeRows([
    { id: "r1", name: "same", range: "1" },
    { id: "r2", name: "same", range: "2" },
  ], 5, "en");
  assert.equal(named[0].rangeError, "");
  assert.equal(named[0].error, "This file name duplicates another range.");
  const unnamed = helpers.evaluateRangeRows([
    { id: "r1", name: "", range: "1" },
    { id: "r2", name: "other", range: "2" },
  ], 5, "en");
  assert.equal(unnamed[0].rangeError, "");
  assert.equal(unnamed[0].error, "Enter an output file name.");
});

test("organize range display snapshot holds the last valid layout while editing", async () => {
  const helpers = await loadOrganizeHelpers();
  const rows = helpers.evaluateRangeRows([
    { id: "r1", name: "first", range: "1-2" },
    { id: "r2", name: "second", range: "4-5" },
  ], 5, "en");
  const snapshot = helpers.snapshotRangeIndexes(rows, 5);
  assert.deepEqual(snapshot, { r1: [0, 1], r2: [3, 4] });
  assert.deepEqual(helpers.snapshotRangeIndexes([{ id: "r", indexes: [0, 2, 5, -1, 1.5] }], 5), { r: [0, 2] });
  assert.equal(helpers.rangeIndexSnapshotsEqual(snapshot, { r1: [0, 1], r2: [3, 4] }), true);
  assert.equal(helpers.rangeIndexSnapshotsEqual(snapshot, { r1: [0, 2], r2: [3, 4] }), false);
  const live = helpers.evaluateRangeRows([
    { id: "r1", name: "first", range: "1-3" },
    { id: "r2", name: "second", range: "4-5" },
  ], 5, "en");
  assert.deepEqual(helpers.resolveRangeSectionDisplay(live, snapshot, true, 5).map((row) => row.indexes), [[0, 1], [3, 4]]);
  assert.deepEqual(helpers.resolveRangeSectionDisplay(live, snapshot, false, 5).map((row) => row.indexes), [[0, 1, 2], [3, 4]]);
  assert.deepEqual(helpers.resolveRangeSectionDisplay(live, { r1: [0, 1, 9] }, true, 5).map((row) => row.indexes), [[0, 1], []]);
});

test("organize inline range blur action keeps range input handoff and defers pointer gestures", async () => {
  const helpers = await loadOrganizeHelpers();
  assert.equal(helpers.decideInlineRangeBlurAction({ relatedTargetIsInlineRangeInput: true, pointerGestureActive: false }), "keep");
  assert.equal(helpers.decideInlineRangeBlurAction({ relatedTargetIsInlineRangeInput: true, pointerGestureActive: true }), "keep");
  assert.equal(helpers.decideInlineRangeBlurAction({ relatedTargetIsInlineRangeInput: false, pointerGestureActive: true }), "defer");
  assert.equal(helpers.decideInlineRangeBlurAction({ relatedTargetIsInlineRangeInput: false, pointerGestureActive: false }), "commit");
});

test("organize section click focus rule distinguishes fine pointers from touch", async () => {
  const helpers = await loadOrganizeHelpers();
  const mouse = { pointerType: "mouse", coarsePointer: false, empty: false, error: false };
  const penOnCoarse = { pointerType: "pen", coarsePointer: true, empty: false, error: false };
  const touch = { pointerType: "touch", coarsePointer: true, empty: false, error: false };
  assert.equal(helpers.shouldFocusInlineRangeOnSectionClick(mouse), true);
  assert.equal(helpers.shouldFocusInlineRangeOnSectionClick(penOnCoarse), true);
  assert.equal(helpers.shouldFocusInlineRangeOnSectionClick({ ...mouse, coarsePointer: true }), false);
  assert.equal(helpers.shouldFocusInlineRangeOnSectionClick(touch), false);
  assert.equal(helpers.shouldFocusInlineRangeOnSectionClick({ ...touch, coarsePointer: false }), false);
  assert.equal(helpers.shouldFocusInlineRangeOnSectionClick({ ...touch, empty: true }), true);
  assert.equal(helpers.shouldFocusInlineRangeOnSectionClick({ ...touch, error: true }), true);
});
