import assert from "node:assert/strict";
import test from "node:test";

import {
  EDITOR_EXPORT_MAX_DIMENSION,
  clampEditorDimension,
  getOriginalQualityExportPlan,
  normalizeEditorDimensions,
  resizeLockedDimensions,
  stripExtension,
} from "../../src/features/image-studio/imageEditorExport.ts";
import {
  canFitCropRatio,
  createRegionDragSelection,
  fabricColorToHex,
  fitCropRatioDimensions,
  isRegionMode,
} from "../../src/features/image-studio/imageEditorCanvasUtils.ts";

test("clampEditorDimension and normalizeEditorDimensions bound positive rounded dimensions", () => {
  assert.equal(clampEditorDimension(12.6, 4096), 13);
  assert.equal(clampEditorDimension(0, 4096), 1);
  assert.equal(clampEditorDimension(Number.NaN, 4096), 1);
  assert.equal(clampEditorDimension(9999, 4096), 4096);
  assert.deepEqual(normalizeEditorDimensions({ width: -4, height: 8200 }, 4096), { width: 1, height: 4096 });
});

test("resizeLockedDimensions preserves source aspect ratio within the dimension limit", () => {
  assert.deepEqual(resizeLockedDimensions(200, "width", { width: 800, height: 400 }, 4096), { width: 200, height: 100 });
  assert.deepEqual(resizeLockedDimensions(2000, "height", { width: 800, height: 400 }, 4096), { width: 4000, height: 2000 });
  assert.deepEqual(resizeLockedDimensions(8000, "width", { width: 800, height: 400 }, 4096), { width: 4096, height: 2048 });
});

test("getOriginalQualityExportPlan limits oversized exports and reports reduction", () => {
  const reduced = getOriginalQualityExportPlan({ width: 10000, height: 5000 }, 1, EDITOR_EXPORT_MAX_DIMENSION);
  assert.equal(reduced.reduced, true);
  assert.deepEqual(reduced.dimensions, { width: 8192, height: 4096 });
  assert.equal(reduced.multiplier, 8192 / 10000);

  const normal = getOriginalQualityExportPlan({ width: 1000, height: 500 }, 1.5, EDITOR_EXPORT_MAX_DIMENSION);
  assert.equal(normal.reduced, false);
  assert.deepEqual(normal.dimensions, { width: 1500, height: 750 });
});

test("stripExtension removes the final extension only", () => {
  assert.equal(stripExtension("photo.final.png"), "photo.final");
  assert.equal(stripExtension("photo"), "photo");
});

test("isRegionMode distinguishes crop and effect from other interaction modes", () => {
  assert.equal(isRegionMode("crop"), true);
  assert.equal(isRegionMode("effect"), true);
  assert.equal(isRegionMode("select"), false);
  assert.equal(isRegionMode("pencil"), false);
});

test("fitCropRatioDimensions and canFitCropRatio enforce preset ratios and minimum size", () => {
  assert.deepEqual(fitCropRatioDimensions(900, 600, 16 / 9, 320), { width: 320, height: 180 });
  assert.equal(canFitCropRatio(900, 600, 16 / 9), true);
  assert.equal(canFitCropRatio(9, 9, 16 / 9), false);
  assert.equal(canFitCropRatio(900, 600, 0), false);
});

test("createRegionDragSelection clamps drag and centered selections to canvas bounds", () => {
  assert.deepEqual(createRegionDragSelection({ x: 50, y: 40 }, { x: 150, y: 120 }, 900, 600, undefined, false), {
    left: 50, top: 40, width: 100, height: 80,
  });
  assert.deepEqual(createRegionDragSelection({ x: 250, y: 200 }, { x: 350, y: 260 }, 900, 600, 2, true), {
    left: 150, top: 150, width: 200, height: 100,
  });
  assert.deepEqual(createRegionDragSelection({ x: 10, y: 10 }, { x: 100, y: 100 }, 200, 200, undefined, true), {
    left: 0, top: 0, width: 20, height: 20,
  });
});

test("fabricColorToHex normalizes hex and rgb colors and uses the fallback otherwise", () => {
  assert.equal(fabricColorToHex("#ABCDEF", "#000000"), "#abcdef");
  assert.equal(fabricColorToHex("#f0a", "#000000"), "#ff00aa");
  assert.equal(fabricColorToHex("rgb(29, 29, 31)", "#000000"), "#1d1d1f");
  assert.equal(fabricColorToHex("transparent", "#1d1d1f"), "#1d1d1f");
  assert.equal(fabricColorToHex(undefined, "#ffffff"), "#ffffff");
});
