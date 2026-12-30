import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_VERTICAL_OVERLAP_PX,
  a4PortraitHeight,
  autoDetectSlices,
  createGridSlices,
  createVerticalSlices,
  validateSplitSliceSize,
} from "../../src/features/image-studio/split/autoDetectSlices.ts";

type Rgb = [number, number, number];

function makeBuffer(width: number, height: number, background: Rgb) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    rgba[index * 4] = background[0];
    rgba[index * 4 + 1] = background[1];
    rgba[index * 4 + 2] = background[2];
    rgba[index * 4 + 3] = 255;
  }
  const fillRect = (x: number, y: number, rectWidth: number, rectHeight: number, color: Rgb) => {
    for (let py = y; py < y + rectHeight; py += 1) {
      for (let px = x; px < x + rectWidth; px += 1) {
        const index = (py * width + px) * 4;
        rgba[index] = color[0];
        rgba[index + 1] = color[1];
        rgba[index + 2] = color[2];
        rgba[index + 3] = 255;
      }
    }
  };
  return { rgba, fillRect };
}

test("auto detect splits a white-background 2x2 grid into four pieces", () => {
  const { rgba, fillRect } = makeBuffer(400, 400, [255, 255, 255]);
  fillRect(40, 40, 120, 120, [220, 38, 38]);
  fillRect(240, 40, 120, 120, [22, 163, 74]);
  fillRect(40, 240, 120, 120, [37, 99, 235]);
  fillRect(240, 240, 120, 120, [202, 138, 4]);
  const result = autoDetectSlices(rgba, 400, 400);
  assert.equal(result.detected, true);
  assert.equal(result.slices.length, 4);
  assert.deepEqual(result.xCuts, [200]);
  assert.deepEqual(result.yCuts, [200]);
  for (const slice of result.slices) {
    assert.equal(slice.width, 120);
    assert.equal(slice.height, 120);
  }
  assert.equal(autoDetectSlices(rgba, 400, 400, { minWidth: 200, minHeight: 200 }).detected, false);
});

test("auto detect estimates a dark border median background and splits one row of three", () => {
  const { rgba, fillRect } = makeBuffer(600, 200, [30, 41, 59]);
  fillRect(40, 40, 120, 120, [248, 113, 113]);
  fillRect(240, 40, 120, 120, [74, 222, 128]);
  fillRect(440, 40, 120, 120, [147, 197, 253]);
  const result = autoDetectSlices(rgba, 600, 200);
  assert.equal(result.detected, true);
  assert.deepEqual(result.background, [30, 41, 59]);
  assert.equal(result.slices.length, 3);
  assert.equal(result.slices.every((slice) => slice.width === 120 && slice.height === 120), true);
  assert.equal(result.xCuts.length, 2);
  assert.equal(result.yCuts.length, 0);
});

test("auto detect refuses to split when no orthogonal margins exist", () => {
  const solid = makeBuffer(200, 200, [255, 255, 255]);
  assert.equal(autoDetectSlices(solid.rgba, 200, 200).detected, false);

  const { rgba, fillRect } = makeBuffer(300, 300, [255, 255, 255]);
  fillRect(100, 20, 100, 260, [51, 65, 85]);
  fillRect(20, 100, 260, 100, [51, 65, 85]);
  const overlapping = autoDetectSlices(rgba, 300, 300);
  assert.equal(overlapping.detected, false);
  assert.deepEqual(overlapping.slices, []);
  assert.deepEqual(overlapping.xCuts, []);
  assert.deepEqual(overlapping.yCuts, []);
});

test("even grid split creates rows times columns pieces", () => {
  const grid = createGridSlices(800, 600, 2, 3);
  assert.equal(grid.slices.length, 6);
  assert.deepEqual(grid.xCuts, [267, 533]);
  assert.deepEqual(grid.yCuts, [300]);
  assert.equal(grid.slices.reduce((sum, slice) => sum + slice.width * slice.height, 0), 800 * 600);
  assert.deepEqual(grid.slices.map((slice) => [slice.x, slice.y, slice.width, slice.height]), [
    [0, 0, 267, 300],
    [267, 0, 266, 300],
    [533, 0, 267, 300],
    [0, 300, 267, 300],
    [267, 300, 266, 300],
    [533, 300, 267, 300],
  ]);
  assert.equal(createGridSlices(400, 400, 1, 1).slices.length, 1);
});

test("vertical height split defaults to no overlap and supports overlap plus A4 height", () => {
  assert.equal(DEFAULT_VERTICAL_OVERLAP_PX, 0);
  const plain = createVerticalSlices(100, 3000, 1200);
  assert.deepEqual(plain.slices.map((slice) => [slice.y, slice.height]), [[0, 1200], [1200, 1200], [2400, 600]]);
  assert.equal(plain.lastHeight, 600);

  const overlapped = createVerticalSlices(100, 3000, 1200, 100);
  assert.deepEqual(overlapped.slices.map((slice) => [slice.y, slice.height]), [[0, 1200], [1100, 1200], [2200, 800]]);
  assert.equal(overlapped.lastHeight, 800);
  assert.equal(overlapped.slices[1].y + overlapped.slices[1].height - overlapped.slices[2].y, 100);

  assert.equal(a4PortraitHeight(600), Math.round(600 * 297 / 210));
  assert.equal(a4PortraitHeight(600), 849);
  assert.equal(createVerticalSlices(600, 1200, a4PortraitHeight(600), 0).lastHeight, 351);
});

test("D6 slice validation rejects pieces above the desktop and mobile caps", () => {
  assert.equal(validateSplitSliceSize(8192, 8192, "B"), null);
  assert.deepEqual(validateSplitSliceSize(8193, 100, "B"), {
    code: "SPLIT_SLICE_TOO_LARGE",
    maxEdge: 8192,
    width: 8193,
    height: 100,
  });
  assert.equal(validateSplitSliceSize(4096, 4096, "A"), null);
  assert.deepEqual(validateSplitSliceSize(4097, 100, "A"), {
    code: "SPLIT_SLICE_TOO_LARGE",
    maxEdge: 4096,
    width: 4097,
    height: 100,
  });
  assert.equal(validateSplitSliceSize(8192, 4097, "A")?.code, "SPLIT_SLICE_TOO_LARGE");
});
