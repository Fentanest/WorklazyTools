import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { build } from "esbuild";
import { Path, Polygon, Rect, Triangle } from "fabric";

import { alignEditorObjects, enforceEditorLayerInvariant, moveEditorLayer, orderEditorLayerBlock } from "../../src/features/image-studio/imageEditorLayers.ts";
import { applyEditorShapeStyle, createEditorShape, getEditorShapeGeometry, getEditorShapeStyleCapabilities } from "../../src/features/image-studio/imageEditorShapes.ts";
import { anchorRegionEffect, mapCanvasSelectionToImagePixels, orderRegionEffectsAboveBase, resolveRegionEffectSourceStrength } from "../../src/features/image-studio/regionEffectTransform.ts";
import { imageDirectDirty } from "../../src/features/image-studio/imageDirect.ts";
import { actualShrinkNotice, draftD6Props, flattenWorkingSceneTarget } from "../../src/features/image-studio/editor/d6Policy.ts";
import {
  buildAtempoFilter,
  clampAudioSpeed,
  computeWaveformPeaks,
  createSampleAudioDocument,
  detectSilenceRegions,
  isEntirelySilent,
  mergeAudioClips,
  removeSilenceRegions,
  resampleLinear,
} from "../../src/features/audio-studio/audioPcm.ts";
import { audioHistoryLimit, createAudioFileName, formatAudioTime, sniffAudioSampleRate } from "../../src/features/audio-studio/audioHelpers.ts";
import {
  addTimelineSegment,
  commitTimelineDrag,
  computeTimelineComplement,
  createTimelineHistory,
  deleteTimelineSegment,
  estimateSmartBitrate,
  evaluateLivePreviewAtTime,
  moveTimelineSegment,
  normalizeTimelineSegments,
  pushTimelineHistory,
  redoTimelineHistory,
  replaceTimelinePresent,
  splitTimelineSegmentAt,
  undoTimelineHistory,
  updateTimelineSegmentEdge,
} from "../../src/features/video-studio/videoTimelineState.ts";
import { resolveEffectiveEditRanges, resolveMaskRangesToOutputTimeline } from "../../src/features/video-studio/videoRanges.ts";
import { buildVideoMaskFilterGraph } from "../../src/features/video-studio/videoEncoding.ts";

function taggedRect(worklazyRole) {
  const object = new Rect({ width: 10, height: 10 });
  object.worklazyRole = worklazyRole;
  return object;
}

function mockCanvas(initial) {
  const objects = [...initial];
  return {
    getObjects: () => [...objects],
    moveObjectTo: (object, index) => {
      const previous = objects.indexOf(object);
      if (previous < 0 || previous === index) return false;
      objects.splice(previous, 1);
      objects.splice(index, 0, object);
      return true;
    },
  };
}

test("imageEditorLayers keeps base, effects, additional layers and overlays ordered", () => {
  const base = taggedRect("base");
  const effect = taggedRect("region-effect");
  const overlay = taggedRect("crop-overlay");
  const text = taggedRect();
  const shape = taggedRect();
  assert.deepEqual(
    orderEditorLayerBlock([shape, effect, overlay, base, text], base, (object) => object.worklazyRole),
    [base, effect, shape, text, overlay],
  );
  const canvas = mockCanvas([shape, effect, base, text, overlay]);
  base.visible = false;
  enforceEditorLayerInvariant(canvas, base);
  assert.deepEqual(canvas.getObjects(), [base, effect, shape, text, overlay]);
  assert.equal(effect.visible, false);

  const moveCanvas = mockCanvas([base, effect, text, shape, overlay]);
  assert.equal(moveEditorLayer(moveCanvas, base, shape, "back"), true);
  assert.deepEqual(moveCanvas.getObjects(), [base, effect, shape, text, overlay]);
  assert.equal(moveEditorLayer(moveCanvas, base, shape, { additionalIndex: 1 }), true);
  assert.deepEqual(moveCanvas.getObjects(), [base, effect, text, shape, overlay]);
  assert.equal(moveEditorLayer(moveCanvas, base, effect, "front"), false);
  assert.equal(moveEditorLayer(moveCanvas, base, base, "front"), false);

  const first = new Rect({ left: 80, top: 90, width: 70, height: 35 });
  const second = new Rect({ left: 260, top: 220, width: 45, height: 90 });
  assert.equal(alignEditorObjects([first, second], "left"), true);
  const leftBounds = [first.getBoundingRect(), second.getBoundingRect()];
  assert.ok(Math.abs(leftBounds[0].left - leftBounds[1].left) < 1e-7);
  assert.equal(first.left, 80);
  assert.equal(alignEditorObjects([first, second], "bottom"), true);
  const bottomBounds = [first.getBoundingRect(), second.getBoundingRect()];
  assert.ok(Math.abs((bottomBounds[0].top + bottomBounds[0].height) - (bottomBounds[1].top + bottomBounds[1].height)) < 1e-7);
  assert.equal(alignEditorObjects([first], "left"), false);
});

test("imageEditorShapes applies style capabilities and serializes rounded and polygon geometry", () => {
  const kinds = ["line", "circle", "rounded-rect", "triangle", "star", "hexagon", "speech-bubble", "arrow", "double-arrow", "highlighter"];
  const polygonPointCounts = { star: 10, hexagon: 6, arrow: 7, "double-arrow": 10 };
  for (const kind of kinds) {
    const object = createEditorShape(kind, "#123456", 7);
    const capabilities = getEditorShapeStyleCapabilities(kind);
    assert.equal(object.worklazyShapeKind, kind);
    assert.equal(applyEditorShapeStyle(object, "color", "#abcdef"), true, kind);
    if (kind === "line") assert.equal(object.stroke, "#abcdef");
    else assert.equal(object.fill, "#abcdef");
    assert.deepEqual(
      capabilities,
      kind === "highlighter"
        ? { fill: true, stroke: false, strokeWidth: false }
        : kind === "line"
          ? { fill: false, stroke: true, strokeWidth: true }
          : { fill: true, stroke: true, strokeWidth: true },
    );
    assert.equal(applyEditorShapeStyle(object, "stroke", "#010203"), capabilities.stroke);
    assert.equal(applyEditorShapeStyle(object, "width", 13), capabilities.strokeWidth);
    if (capabilities.stroke) assert.equal(object.stroke, "#010203");
    if (capabilities.strokeWidth) assert.equal(object.strokeWidth, 13);
    const geometry = JSON.parse(getEditorShapeGeometry(object));
    assert.ok(geometry.width > 0 && geometry.height > 0, kind);
    if (polygonPointCounts[kind]) assert.equal(geometry.points.length, polygonPointCounts[kind]);
    else if (!object.points) assert.equal(geometry.points, undefined);
  }
  const rounded = createEditorShape("rounded-rect", "#123456", 4);
  assert.deepEqual(JSON.parse(getEditorShapeGeometry(rounded)), { width: 220, height: 140 });
  const star = createEditorShape("star", "#123456", 4);
  const starGeometry = JSON.parse(getEditorShapeGeometry(star));
  assert.equal(starGeometry.points[0][0], 100);
  assert.equal(starGeometry.points[0][1], 0);
  assert.ok(star instanceof Polygon);
  assert.ok(createEditorShape("rounded-rect", "#000000", 1) instanceof Rect);
  assert.ok(createEditorShape("triangle", "#000000", 1) instanceof Triangle);
  assert.ok(createEditorShape("speech-bubble", "#000000", 1) instanceof Path);
});

test("regionEffectTransform maps anchors, strength, ordering and canvas selections", () => {
  assert.deepEqual(anchorRegionEffect([1, 2, 3, 4, 10, 20], 5, 6), [1, 2, 3, 4, 33, 54]);
  assert.equal(resolveRegionEffectSourceStrength(10, 2, 4, 1), 10 / 3);
  assert.equal(resolveRegionEffectSourceStrength(8, -2, 2, 1), 4);
  assert.equal(resolveRegionEffectSourceStrength(5, 0, 0, 0), 5000);

  const a = { name: "a" };
  const effect1 = { name: "e1" };
  const base = { name: "base" };
  const effect2 = { name: "e2" };
  const b = { name: "b" };
  const isEffect = (object) => object === effect1 || object === effect2;
  assert.deepEqual(orderRegionEffectsAboveBase([a, effect1, base, effect2, b], base, isEffect), [a, base, effect1, effect2, b]);
  assert.deepEqual(orderRegionEffectsAboveBase([a, b], base, isEffect), [a, b]);
  assert.deepEqual(orderRegionEffectsAboveBase([effect1, a, b], base, isEffect), [effect1, a, b]);

  const identity = mapCanvasSelectionToImagePixels({
    selection: { left: 10, top: 20, width: 30, height: 40 },
    imageTransform: [1, 0, 0, 1, 0, 0],
    cropX: 0,
    cropY: 0,
    imageWidth: 100,
    imageHeight: 100,
    sourceWidth: 200,
    sourceHeight: 200,
  });
  assert.deepEqual(identity, {
    bounds: { left: 60, top: 70, width: 30, height: 40 },
    polygon: [
      { x: 60, y: 70 },
      { x: 90, y: 70 },
      { x: 90, y: 110 },
      { x: 60, y: 110 },
    ],
  });
  const scaled = mapCanvasSelectionToImagePixels({
    selection: { left: 20, top: 10, width: 40, height: 20 },
    imageTransform: [2, 0, 0, 2, 20, 10],
    cropX: 0,
    cropY: 0,
    imageWidth: 100,
    imageHeight: 100,
    sourceWidth: 200,
    sourceHeight: 200,
  });
  assert.deepEqual(scaled.bounds, { left: 50, top: 50, width: 20, height: 10 });
  assert.deepEqual(scaled.polygon, [
    { x: 50, y: 50 },
    { x: 70, y: 50 },
    { x: 70, y: 60 },
    { x: 50, y: 60 },
  ]);
  assert.throws(() => mapCanvasSelectionToImagePixels({
    selection: { left: 0, top: 0, width: 10, height: 10 },
    imageTransform: [0, 0, 0, 0, 0, 0],
    cropX: 0,
    cropY: 0,
    imageWidth: 100,
    imageHeight: 100,
    sourceWidth: 100,
    sourceHeight: 100,
  }), /Invalid image transform/);
  assert.throws(() => mapCanvasSelectionToImagePixels({
    selection: { left: 0, top: 0, width: 10, height: 10 },
    imageTransform: [1, 0, 0, 1, 500, 500],
    cropX: 0,
    cropY: 0,
    imageWidth: 100,
    imageHeight: 100,
    sourceWidth: 100,
    sourceHeight: 100,
  }), /does not overlap the image/);
});

test("imageDirectDirty and D6 policy expose draft limits, shrink notices and flattened targets", () => {
  const idle = {
    file: null,
    historyLength: 0,
    emptyReadyHistoryLength: 0,
    regionEffectBusy: false,
    stickerBusy: false,
    status: "idle",
    result: null,
    otherTabHasInput: false,
    otherTabHasResult: false,
    otherTabRunning: false,
  };
  assert.equal(imageDirectDirty(idle), false);
  assert.equal(imageDirectDirty({ ...idle, historyLength: 2, emptyReadyHistoryLength: 2 }), false);
  for (const patch of [
    { file: {} },
    { historyLength: 1 },
    { regionEffectBusy: true },
    { stickerBusy: true },
    { status: "running" },
    { result: {} },
    { otherTabHasInput: true },
    { otherTabHasResult: true },
    { otherTabRunning: true },
  ]) {
    assert.equal(imageDirectDirty({ ...idle, ...patch }), true, JSON.stringify(Object.keys(patch)));
  }

  assert.deepEqual(draftD6Props("A"), {
    jpegExportQuality: 95,
    resolutionLimits: { inputMaxDimension: 4096, cropMaxPixels: 16_777_216, flattenMaxPixels: 16_777_216, limitUrlInputs: true },
  });
  assert.deepEqual(draftD6Props("B"), {
    jpegExportQuality: 95,
    resolutionLimits: { inputMaxDimension: 8192, cropMaxPixels: 67_108_864, flattenMaxPixels: 67_108_864, limitUrlInputs: true },
  });

  assert.equal(
    actualShrinkNotice({ width: 1000, height: 800 }, { width: 800, height: 640 }, "ko"),
    "이미지가 1000×800에서 800×640픽셀로 줄어들었습니다. 현재 편집에는 줄어든 이미지를 사용합니다.",
  );
  assert.equal(
    actualShrinkNotice({ width: 1000, height: 800 }, { width: 800, height: 640 }, "en"),
    "The image was reduced from 1000×800 to 800×640 pixels. Editing uses the reduced image.",
  );
  assert.equal(actualShrinkNotice({ width: 1000, height: 800 }, { width: 1000, height: 800 }, "en"), null);
  assert.equal(actualShrinkNotice({ width: 1000, height: 800 }, { width: 1200, height: 900 }, "en"), null);
  assert.equal(actualShrinkNotice({ width: 0, height: 800 }, { width: 100, height: 100 }, "en"), null);

  assert.deepEqual(flattenWorkingSceneTarget({ width: 1920, height: 1080 }, 16_777_216), { width: 1920, height: 1080 });
  assert.deepEqual(flattenWorkingSceneTarget({ width: 4000, height: 3000 }, 4_000_000), { width: 2309, height: 1732 });
  assert.deepEqual(flattenWorkingSceneTarget({ width: 10000, height: 1 }, 100), { width: 100, height: 1 });
  assert.equal(flattenWorkingSceneTarget({ width: 4000, height: 3000 }, 0), undefined);
  assert.equal(flattenWorkingSceneTarget({ width: 4000.5, height: 3000 }, 1_000_000), undefined);
});

test("calculateCollageLayout builds vertical, horizontal and grid cells and rejects impossible sizes", async () => {
  const directory = mkdtempSync(join(tmpdir(), "rbase-collage-layout-"));
  try {
    const outfile = join(directory, "collageLayout.mjs");
    await build({
      entryPoints: [resolve("src/features/image-studio/collageLayout.ts")],
      bundle: true,
      format: "esm",
      platform: "neutral",
      mainFields: ["module", "main"],
      outfile,
      logLevel: "silent",
    });
    const { calculateCollageLayout, CollageLayoutError } = await import(pathToFileURL(outfile).href);
    const baseOptions = { layout: "grid", columns: 2, width: 400, gap: 10, background: "#ffffff", format: "png", quality: 0.9 };

    assert.deepEqual(calculateCollageLayout([{ width: 200, height: 100 }, { width: 100, height: 200 }], { ...baseOptions, layout: "vertical" }), {
      width: 400,
      height: 1010,
      cells: [
        { x: 0, y: 0, width: 400, height: 200 },
        { x: 0, y: 210, width: 400, height: 800 },
      ],
    });

    assert.deepEqual(
      calculateCollageLayout(
        [{ width: 200, height: 100 }, { width: 100, height: 200 }, { width: 126, height: 63 }],
        { ...baseOptions, layout: "horizontal" },
      ),
      {
        width: 400,
        height: 252,
        cells: [
          { x: 0, y: 0, width: 126, height: 252 },
          { x: 136, y: 0, width: 126, height: 252 },
          { x: 272, y: 0, width: 126, height: 252 },
        ],
      },
    );
    assert.throws(
      () => calculateCollageLayout([{ width: 1, height: 1 }, { width: 1, height: 1 }, { width: 1, height: 1 }], { ...baseOptions, layout: "horizontal", width: 20, gap: 10 }),
      (error) => error instanceof CollageLayoutError && error.code === "COLLAGE_SIZE",
    );

    assert.deepEqual(
      calculateCollageLayout(
        [{ width: 200, height: 100 }, { width: 200, height: 100 }, { width: 200, height: 100 }],
        { ...baseOptions, layout: "grid", columns: 2, width: 300 },
      ),
      {
        width: 300,
        height: 228,
        cells: [
          { x: 0, y: 0, width: 145, height: 109 },
          { x: 155, y: 0, width: 145, height: 109 },
          { x: 0, y: 119, width: 145, height: 109 },
        ],
      },
    );
    assert.deepEqual(
      calculateCollageLayout(
        [{ width: 200, height: 100 }, { width: 200, height: 100 }],
        { ...baseOptions, layout: "grid", columns: 5, width: 300 },
      ),
      {
        width: 300,
        height: 109,
        cells: [
          { x: 0, y: 0, width: 145, height: 109 },
          { x: 155, y: 0, width: 145, height: 109 },
        ],
      },
    );
    assert.throws(
      () => calculateCollageLayout([{ width: 1, height: 1 }, { width: 1, height: 1 }], { ...baseOptions, layout: "grid", columns: 2, width: 11, gap: 10 }),
      (error) => error instanceof CollageLayoutError && error.code === "COLLAGE_COLUMNS",
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("audioPcm resamples, merges, filters speed, detects silence, removes regions and builds sample audio", () => {
  assert.deepEqual(Array.from(resampleLinear(new Float32Array([5]), 3)), [5, 5, 5]);
  assert.deepEqual(Array.from(resampleLinear(new Float32Array([]), 3)), [0, 0, 0]);
  assert.deepEqual(Array.from(resampleLinear(new Float32Array([1, 2]), 0)), []);
  const source = new Float32Array([1, 2]);
  const sameLength = resampleLinear(source, 2);
  assert.deepEqual(Array.from(sameLength), [1, 2]);
  assert.notEqual(sameLength, source);
  const interpolated = resampleLinear(new Float32Array([0, 10]), 3);
  assert.ok(Math.abs(interpolated[1] - 20 / 3) < 1e-6);
  assert.equal(interpolated[2], 10);

  const merged = mergeAudioClips(
    [
      { name: "one.wav", channels: [new Float32Array([1, 1, 1, 1]), new Float32Array([0.5, 0.5, 0.5, 0.5])], sampleRate: 4 },
      { name: "two.wav", channels: [new Float32Array([2, 2, 2, 2])], sampleRate: 8 },
    ],
    0.125,
  );
  assert.equal(merged.sampleRate, 8);
  assert.equal(merged.length, 11);
  assert.equal(merged.duration, 11 / 8);
  assert.equal(merged.sourceName, "one-merged.wav");
  assert.deepEqual(Array.from(merged.channels[0]), [1, 1, 1, 1, 1, 1, 1, 1.5, 2, 2, 2]);
  assert.deepEqual(Array.from(merged.channels[1]), [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 1.25, 2, 2, 2]);
  assert.throws(() => mergeAudioClips([], 0), /At least one audio clip/);
  assert.throws(() => mergeAudioClips([{ channels: [], sampleRate: 8 }], 0), /contain no samples/);

  assert.equal(buildAtempoFilter(1.25), "atempo=1.25");
  assert.equal(buildAtempoFilter(3), "atempo=2,atempo=1.5");
  assert.equal(buildAtempoFilter(0.25), "atempo=0.5,atempo=0.5");
  assert.throws(() => buildAtempoFilter(0), /positive finite number/);
  assert.throws(() => buildAtempoFilter(Number.NaN), /positive finite number/);
  assert.equal(clampAudioSpeed(Number.NaN), 1);
  assert.equal(clampAudioSpeed(Number.POSITIVE_INFINITY), 1);
  assert.equal(clampAudioSpeed(0.1), 0.5);
  assert.equal(clampAudioSpeed(3), 2);
  assert.equal(clampAudioSpeed(1.25), 1.25);

  const silenceChannel = new Float32Array(1000);
  for (let index = 0; index < silenceChannel.length; index += 1) silenceChannel[index] = 0.2;
  for (let index = 100; index < 300; index += 1) silenceChannel[index] = 0;
  for (let index = 500; index < 550; index += 1) silenceChannel[index] = 0;
  assert.deepEqual(
    detectSilenceRegions([silenceChannel], 1000, { thresholdDb: -40, minSilenceSeconds: 0.1, paddingSeconds: 0.02 }),
    [{ start: 120, end: 280 }],
  );
  assert.deepEqual(detectSilenceRegions([], 1000), []);
  assert.deepEqual(detectSilenceRegions([new Float32Array(10)], 0), []);
  assert.equal(isEntirelySilent([new Float32Array([0, 0])]), true);
  assert.equal(isEntirelySilent([new Float32Array([0.005, 0])]), true);
  assert.equal(isEntirelySilent([new Float32Array([0.02, 0])]), false);
  assert.equal(isEntirelySilent([new Float32Array(0)]), false);
  assert.equal(isEntirelySilent([]), false);

  const removed = removeSilenceRegions(
    [new Float32Array([10, 10, 0, 0, 20, 20, 20, 20])],
    8,
    [{ start: 2, end: 4 }],
    1,
  );
  assert.equal(removed.length, 5);
  assert.equal(removed.duration, 5 / 8);
  assert.deepEqual(Array.from(removed.channels[0]), [10, 15, 20, 20, 20]);
  const removedWithoutFade = removeSilenceRegions(
    [new Float32Array([1, 2, 3, 4, 5, 6])],
    6,
    [{ start: 2, end: 4 }],
    0,
  );
  assert.deepEqual(Array.from(removedWithoutFade.channels[0]), [1, 2, 5, 6]);
  assert.deepEqual(removeSilenceRegions([], 8, [], 0), { channels: [], length: 0, duration: 0 });

  assert.deepEqual(Array.from(computeWaveformPeaks([new Float32Array([0, -0.5, 1.5, -0.25, 0.75])], 10)[0]), [0, 0.5, 1, 0.25, 0.75]);
  assert.deepEqual(
    Array.from(computeWaveformPeaks([new Float32Array([0, 0.2, -0.8, 0.1, -0.4, 0.9, 0.3, -0.6])], 2)[0]),
    [Math.fround(0.8), Math.fround(0.9)],
  );
  assert.deepEqual(computeWaveformPeaks([], 10), []);
  assert.deepEqual(Array.from(computeWaveformPeaks([new Float32Array(0)], 10)[0]), [0]);

  const sampleDocument = createSampleAudioDocument(8000);
  assert.equal(sampleDocument.sampleRate, 8000);
  assert.equal(sampleDocument.length, 25_600);
  assert.equal(sampleDocument.duration, 3.2);
  assert.equal(sampleDocument.sourceName, "sample-audio.wav");
  assert.equal(sampleDocument.channels.length, 2);
  assert.equal(sampleDocument.channels[0].length, 25_600);
  assert.deepEqual(Array.from(sampleDocument.channels[0].subarray(0, 2)), Array.from(sampleDocument.channels[1].subarray(0, 2)));
  assert.ok(Math.abs(sampleDocument.channels[0][1] - Math.sin(2 * Math.PI * 440 / 8000) * 0.35) < 1e-6);
  assert.equal(sampleDocument.channels[0][Math.round(1.4 * 8000)], 0);
  assert.ok(
    Math.abs(
      sampleDocument.channels[0][Math.round(2.0 * 8000)]
      - (Math.sin(2 * Math.PI * 554.37 * 2) + Math.sin(2 * Math.PI * 659.25 * 2)) * 0.18,
    ) < 1e-5,
  );
  assert.ok(
    Math.abs(
      sampleDocument.channels[0][Math.round(3.1 * 8000)]
      - (Math.sin(2 * Math.PI * 554.37 * 3.1) + Math.sin(2 * Math.PI * 659.25 * 3.1)) * 0.18 * 0.25,
    ) < 1e-5,
  );
  assert.equal(createSampleAudioDocument(Number.NaN).sampleRate, 44_100);
});

test("audioHelpers format time, file names, history limits and sample rates", () => {
  assert.equal(formatAudioTime(3661.25), "01:01:01.250");
  assert.equal(formatAudioTime(1.5), "00:00:01.500");
  assert.equal(formatAudioTime(90_061), "25:01:01.000");
  assert.equal(formatAudioTime(-5), "00:00:00.000");
  assert.equal(formatAudioTime(Number.NaN), "00:00:00.000");
  assert.equal(formatAudioTime(Number.POSITIVE_INFINITY), "00:00:00.000");

  assert.equal(createAudioFileName("folder/my:song.mp3", "wav", "trimmed"), "folder-my-song-trimmed.wav");
  assert.equal(createAudioFileName("clip.wav", "mp3", "converted"), "clip-converted.mp3");
  assert.equal(createAudioFileName(".wav", "m4a", "edited"), "worklazy-audio-edited.m4a");

  const small = { channels: [new Float32Array(10)], sampleRate: 8000, length: 10, duration: 0.00125, sourceName: "small.wav" };
  assert.equal(audioHistoryLimit(small), 12);
  const medium = { channels: [new Float32Array(2 * 1024 * 1024), new Float32Array(2 * 1024 * 1024)], sampleRate: 8000, length: 1, duration: 1, sourceName: "medium.wav" };
  assert.equal(audioHistoryLimit(medium), 8);

  const wav = new ArrayBuffer(44);
  const view = new DataView(wav);
  writeAscii(view, 0, "RIFF");
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint32(24, 48_000, true);
  assert.equal(sniffAudioSampleRate(wav, "source.wav"), 48_000);
  const lowRate = wav.slice(0);
  new DataView(lowRate).setUint32(24, 100, true);
  assert.equal(sniffAudioSampleRate(lowRate, "low.wav"), undefined);
  assert.equal(sniffAudioSampleRate(Uint8Array.from([0xff, 0xfb, 0x94, 0x00]).buffer, "source.mp3"), 48_000);
  assert.equal(sniffAudioSampleRate(new ArrayBuffer(2), "unknown.bin"), undefined);
});

function writeAscii(view, offset, value) {
  for (let index = 0; index < value.length; index += 1) view.setUint8(offset + index, value.charCodeAt(index));
}

test("audioProcessor.worker EXPORT_WAV writes a real PCM WAV with gain, fades and selection trim", async () => {
  const directory = mkdtempSync(join(tmpdir(), "rbase-audio-worker-"));
  try {
    const outfile = join(directory, "audioProcessor.worker.mjs");
    await build({
      entryPoints: [resolve("src/features/audio-studio/audioProcessor.worker.ts")],
      bundle: true,
      format: "esm",
      platform: "neutral",
      mainFields: ["module", "main"],
      define: { "import.meta.env.BASE_URL": JSON.stringify("/") },
      outfile,
      logLevel: "silent",
    });
    const messages = [];
    const waiters = new Map();
    let sequence = 0;
    const worker = {
      postMessage(message) {
        messages.push(message);
        if (message.type !== "result" && message.type !== "error") return;
        const waiter = waiters.get(message.requestId);
        if (!waiter) return;
        waiters.delete(message.requestId);
        if (message.type === "result") waiter.resolve(message.result);
        else waiter.reject(new Error(message.error));
      },
      location: { origin: "http://localhost" },
      onmessage: null,
    };
    const send = (request) => {
      const requestId = `request-${++sequence}`;
      return new Promise((resolveRequest, rejectRequest) => {
        waiters.set(requestId, { resolve: resolveRequest, reject: rejectRequest });
        worker.onmessage({ data: { ...request, requestId } });
      });
    };
    const previousSelf = globalThis.self;
    globalThis.self = worker;
    try {
      await import(`${pathToFileURL(outfile).href}?audio=${Date.now()}`);
      const gainOut = await send({
        command: "GAIN",
        document: { channels: [new Float32Array(8000).fill(0.5), new Float32Array(8000).fill(0.5)], sampleRate: 8000, length: 8000 },
        start: 0,
        end: 1,
        gain: 0.5,
      });
      assert.equal(gainOut.length, 8000);
      assert.equal(gainOut.duration, 1);
      assert.equal(gainOut.channels[0][0], 0.25);
      assert.equal(gainOut.channels[1][7999], 0.25);

      const fadeInOut = await send({
        command: "FADE_IN",
        document: { channels: gainOut.channels, sampleRate: 8000, length: 8000 },
        start: 0,
        end: 0.1,
      });
      assert.equal(fadeInOut.channels[0][0], 0);
      assert.ok(Math.abs(fadeInOut.channels[0][400] - 0.25 * 400 / 799) < 1e-6);

      const fadeOutOut = await send({
        command: "FADE_OUT",
        document: { channels: fadeInOut.channels, sampleRate: 8000, length: 8000 },
        start: 0.2,
        end: 0.3,
      });
      assert.equal(fadeOutOut.channels[0][1600], 0.25);
      assert.equal(fadeOutOut.channels[0][2399], 0);

      const exported = await send({
        command: "EXPORT_WAV",
        document: { channels: fadeOutOut.channels, sampleRate: 8000, length: 8000 },
        exportSelection: true,
        start: 0,
        end: 0.3,
        fileName: "clip.wav",
      });
      assert.equal(exported.length, 2400);
      assert.equal(exported.duration, 0.3);
      assert.equal(exported.output.fileName, "clip.wav");
      assert.equal(exported.output.mimeType, "audio/wav");
      const bytes = new Uint8Array(exported.output.buffer);
      assert.equal(bytes.byteLength, 44 + 2400 * 2 * 2);
      const view = new DataView(exported.output.buffer);
      assert.equal(ascii(view, 0, 4), "RIFF");
      assert.equal(view.getUint32(4, true), 36 + 9600);
      assert.equal(ascii(view, 8, 4), "WAVE");
      assert.equal(ascii(view, 12, 4), "fmt ");
      assert.equal(view.getUint32(16, true), 16);
      assert.equal(view.getUint16(20, true), 1);
      assert.equal(view.getUint16(22, true), 2);
      assert.equal(view.getUint32(24, true), 8000);
      assert.equal(view.getUint32(28, true), 32_000);
      assert.equal(view.getUint16(32, true), 4);
      assert.equal(view.getUint16(34, true), 16);
      assert.equal(ascii(view, 36, 4), "data");
      assert.equal(view.getUint32(40, true), 9600);

      const sampleAt = (index, channel) => view.getInt16(44 + (index * 2 + channel) * 2, true);
      assert.equal(sampleAt(0, 0), 0);
      assert.equal(sampleAt(0, 1), 0);
      assert.equal(sampleAt(399, 0), 4090);
      assert.equal(sampleAt(400, 0), 4101);
      assert.equal(sampleAt(799, 0), 8191);
      assert.equal(sampleAt(1600, 0), 8191);
      assert.equal(sampleAt(2399, 0), 0);
      assert.equal(sampleAt(2399, 1), 0);
      assert.equal(sampleAt(2000, 1), 4090);
    } finally {
      globalThis.self = previousSelf;
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

function ascii(view, offset, length) {
  let text = "";
  for (let index = 0; index < length; index += 1) text += String.fromCharCode(view.getUint8(offset + index));
  return text;
}

test("videoTimelineState normalizes, edits, splits, complements and handles undo/redo history", () => {
  assert.deepEqual(
    normalizeTimelineSegments(
      [
        { id: "b", start: 4, end: 6 },
        { id: "a", start: 1, end: 3 },
        { id: "overlap", start: 2, end: 5 },
        { id: "out", start: 9, end: 12 },
      ],
      10,
    ),
    [
      { id: "a", start: 1, end: 3 },
      { id: "overlap", start: 3, end: 5 },
      { id: "b", start: 5, end: 6 },
      { id: "out", start: 9, end: 10 },
    ],
  );
  assert.deepEqual(normalizeTimelineSegments([{ id: "tiny", start: 9.99, end: 10 }], 10), [{ id: "tiny", start: 9.95, end: 10 }]);
  assert.deepEqual(normalizeTimelineSegments([], 10), []);
  assert.deepEqual(normalizeTimelineSegments([{ id: "a", start: 0, end: 1 }], 0), []);

  assert.deepEqual(
    addTimelineSegment([{ id: "a", start: 2, end: 4 }], 10, 6, 7, () => "new"),
    [{ id: "a", start: 2, end: 4 }, { id: "new", start: 6, end: 7 }],
  );
  assert.deepEqual(
    addTimelineSegment([{ id: "a", start: 2, end: 4 }], 10, 3, 9, () => "new"),
    [{ id: "a", start: 2, end: 4 }, { id: "new", start: 4, end: 9 }],
  );
  assert.deepEqual(addTimelineSegment([{ id: "a", start: 0, end: 10 }], 10, 2, 3), [{ id: "a", start: 0, end: 10 }]);

  const edgeSegments = [{ id: "a", start: 1, end: 3 }, { id: "b", start: 4, end: 6 }];
  assert.deepEqual(updateTimelineSegmentEdge(edgeSegments, "a", "end", 3.8, 10), [
    { id: "a", start: 1, end: 3.8 },
    { id: "b", start: 4, end: 6 },
  ]);
  assert.deepEqual(updateTimelineSegmentEdge(edgeSegments, "a", "end", 3.6, 10, [3.5, 4.1], 0.3), [
    { id: "a", start: 1, end: 3.5 },
    { id: "b", start: 4, end: 6 },
  ]);
  assert.deepEqual(updateTimelineSegmentEdge(edgeSegments, "a", "end", 9, 10), [
    { id: "a", start: 1, end: 4 },
    { id: "b", start: 4, end: 6 },
  ]);
  assert.deepEqual(updateTimelineSegmentEdge(edgeSegments, "b", "start", 3.5, 10), [
    { id: "a", start: 1, end: 3 },
    { id: "b", start: 3.5, end: 6 },
  ]);
  assert.deepEqual(updateTimelineSegmentEdge(edgeSegments, "missing", "start", 0, 10), edgeSegments);
  assert.deepEqual(updateTimelineSegmentEdge([{ id: "a", start: 1, end: 3 }], "a", "start", Number.NaN, 5), [{ id: "a", start: 0, end: 3 }]);
  assert.deepEqual(updateTimelineSegmentEdge([{ id: "a", start: 1, end: 3 }], "a", "end", Number.NaN, 5), [{ id: "a", start: 1, end: 1.05 }]);

  assert.deepEqual(moveTimelineSegment(edgeSegments, "a", 2, 10), [
    { id: "a", start: 2, end: 4 },
    { id: "b", start: 4, end: 6 },
  ]);
  assert.deepEqual(moveTimelineSegment(edgeSegments, "b", 5, 10), [
    { id: "a", start: 1, end: 3 },
    { id: "b", start: 8, end: 10 },
  ]);
  assert.deepEqual(moveTimelineSegment(edgeSegments, "a", Number.NaN, 10), edgeSegments);
  assert.deepEqual(moveTimelineSegment(edgeSegments, "missing", 1, 10), edgeSegments);

  assert.deepEqual(
    splitTimelineSegmentAt([{ id: "a", start: 1, end: 5 }], 3, 10, "keep", () => "b"),
    [{ id: "a", start: 1, end: 3 }, { id: "b", start: 3, end: 5 }],
  );
  assert.deepEqual(
    splitTimelineSegmentAt([{ id: "a", start: 1, end: 5 }], 1.03, 10, "keep"),
    [{ id: "a", start: 1, end: 5 }],
  );
  assert.deepEqual(
    splitTimelineSegmentAt([{ id: "a", start: 1, end: 3 }], 5, 10, "remove", () => "r"),
    [{ id: "a", start: 1, end: 3 }, { id: "r", start: 5, end: 7 }],
  );
  assert.deepEqual(
    splitTimelineSegmentAt([{ id: "a", start: 1, end: 3 }], 9.98, 10, "remove", () => "r"),
    [{ id: "a", start: 1, end: 3 }, { id: "r", start: 9.95, end: 10 }],
  );
  assert.deepEqual(deleteTimelineSegment(edgeSegments, "a"), [{ id: "b", start: 4, end: 6 }]);
  assert.deepEqual(
    computeTimelineComplement([{ id: "a", start: 2, end: 4 }, { id: "b", start: 6, end: 8 }], 10),
    [
      { id: "gap-0", start: 0, end: 2 },
      { id: "gap-1", start: 4, end: 6 },
      { id: "gap-2", start: 8, end: 10 },
    ],
  );
  assert.deepEqual(computeTimelineComplement([{ id: "a", start: 0, end: 10 }], 10), []);

  const snapshot = {
    segments: [{ id: "a", start: 1, end: 2 }],
    editMode: "keep",
    trackTarget: "both",
    videoMaskStyle: "blackout",
    audioMaskStyle: "mute",
    activeSegmentId: "a",
  };
  const created = createTimelineHistory(snapshot);
  assert.equal(created.canUndo, false);
  assert.equal(created.canRedo, false);
  assert.notEqual(created.present.segments, snapshot.segments);
  const pushed = pushTimelineHistory(created, { editMode: "remove" });
  assert.equal(pushed.past.length, 1);
  assert.equal(pushed.present.editMode, "remove");
  assert.equal(pushed.canUndo, true);
  assert.equal(pushed.canRedo, false);
  assert.equal(pushTimelineHistory(pushed, { editMode: "remove" }), pushed);
  const undone = undoTimelineHistory(pushed);
  assert.equal(undone.present.editMode, "keep");
  assert.equal(undone.canUndo, false);
  assert.equal(undone.canRedo, true);
  const redone = redoTimelineHistory(undone);
  assert.equal(redone.present.editMode, "remove");
  assert.equal(redone.canUndo, true);
  assert.equal(redone.canRedo, false);
  assert.equal(undoTimelineHistory(created), created);
  assert.equal(redoTimelineHistory(created), created);
  const replaced = replaceTimelinePresent(created, { ...snapshot, editMode: "remove" });
  assert.equal(replaced.past.length, 0);
  assert.equal(replaced.present.editMode, "remove");
  const committed = commitTimelineDrag(replaced, snapshot);
  assert.equal(committed.past.length, 1);
  assert.equal(committed.past[0].editMode, "keep");
  assert.equal(committed.future.length, 0);
});

test("videoTimelineState evaluates live preview modes and estimates smart bitrate", () => {
  const segments = [{ id: "a", start: 2, end: 4 }];
  const baseInput = {
    currentTime: 1,
    duration: 10,
    segments,
    editMode: "keep",
    trackTarget: "both",
    videoMaskStyle: "blackout",
    audioMaskStyle: "bleep",
  };
  assert.deepEqual(evaluateLivePreviewAtTime(baseInput), {
    jumpToTime: 2,
    endOfPreview: false,
    muteAudio: false,
    bleepActive: false,
    videoOverlay: "none",
    insideActiveRange: false,
  });
  assert.deepEqual(evaluateLivePreviewAtTime({ ...baseInput, currentTime: 3 }), {
    jumpToTime: null,
    endOfPreview: false,
    muteAudio: false,
    bleepActive: false,
    videoOverlay: "none",
    insideActiveRange: true,
  });
  assert.deepEqual(evaluateLivePreviewAtTime({ ...baseInput, currentTime: 5 }), {
    jumpToTime: null,
    endOfPreview: true,
    muteAudio: false,
    bleepActive: false,
    videoOverlay: "none",
    insideActiveRange: false,
  });
  assert.deepEqual(evaluateLivePreviewAtTime({ ...baseInput, editMode: "remove", currentTime: 3 }), {
    jumpToTime: 4,
    endOfPreview: false,
    muteAudio: false,
    bleepActive: false,
    videoOverlay: "none",
    insideActiveRange: true,
  });
  assert.deepEqual(evaluateLivePreviewAtTime({ ...baseInput, editMode: "remove", currentTime: 1 }), {
    jumpToTime: null,
    endOfPreview: false,
    muteAudio: false,
    bleepActive: false,
    videoOverlay: "none",
    insideActiveRange: false,
  });
  assert.deepEqual(evaluateLivePreviewAtTime({ ...baseInput, trackTarget: "video", currentTime: 1 }), {
    jumpToTime: 2,
    endOfPreview: false,
    muteAudio: true,
    bleepActive: false,
    videoOverlay: "none",
    insideActiveRange: false,
  });
  assert.deepEqual(evaluateLivePreviewAtTime({ ...baseInput, trackTarget: "audio", currentTime: 3 }), {
    jumpToTime: null,
    endOfPreview: false,
    muteAudio: false,
    bleepActive: false,
    videoOverlay: "none",
    insideActiveRange: true,
  });
  assert.deepEqual(evaluateLivePreviewAtTime({ ...baseInput, editMode: "remove", trackTarget: "audio", currentTime: 3 }), {
    jumpToTime: null,
    endOfPreview: false,
    muteAudio: true,
    bleepActive: true,
    videoOverlay: "none",
    insideActiveRange: true,
  });
  assert.deepEqual(evaluateLivePreviewAtTime({ ...baseInput, editMode: "remove", trackTarget: "audio", audioMaskStyle: "mute", currentTime: 3 }), {
    jumpToTime: null,
    endOfPreview: false,
    muteAudio: true,
    bleepActive: false,
    videoOverlay: "none",
    insideActiveRange: true,
  });
  assert.deepEqual(evaluateLivePreviewAtTime({ ...baseInput, editMode: "remove", trackTarget: "video", videoMaskStyle: "freeze", currentTime: 3 }), {
    jumpToTime: null,
    endOfPreview: false,
    muteAudio: false,
    bleepActive: false,
    videoOverlay: "freeze",
    insideActiveRange: true,
  });

  assert.deepEqual(estimateSmartBitrate("smart-standard", { duration: 10, width: 1920, height: 1080, frameRate: 30 }), {
    bitrateMbps: 6,
    estimatedBytes: 8_250_000,
  });
  assert.deepEqual(estimateSmartBitrate("smart-high", { duration: 10, width: 3840, height: 2160, frameRate: 60 }), {
    bitrateMbps: 38.2,
    estimatedBytes: 52_525_000,
  });
  assert.deepEqual(estimateSmartBitrate("smart-compact", { duration: 10, width: 320, height: 180, frameRate: 30 }), {
    bitrateMbps: 0.8,
    estimatedBytes: 1_100_000,
  });
  assert.deepEqual(estimateSmartBitrate("smart-high", { duration: 0 }), { bitrateMbps: 10, estimatedBytes: 0 });
});

test("3x2 edit modes normalize single/split ranges and plan masks and filter graphs", () => {
  const duration = 10;
  const single = normalizeTimelineSegments([{ id: "s", start: 2, end: 4 }], duration).map(({ start, end }) => ({ start, end }));
  const split = normalizeTimelineSegments([{ id: "s1", start: 5, end: 6 }, { id: "s2", start: 2, end: 3 }], duration)
    .map(({ start, end }) => ({ start, end }));
  assert.deepEqual(single, [{ start: 2, end: 4 }]);
  assert.deepEqual(split, [{ start: 2, end: 3 }, { start: 5, end: 6 }]);

  assert.deepEqual(resolveEffectiveEditRanges(single, duration, "keep", "both"), {
    kind: "cut",
    ranges: [{ start: 2, end: 4 }],
    blocked: false,
  });
  assert.deepEqual(resolveEffectiveEditRanges(split, duration, "keep", "both"), {
    kind: "cut",
    ranges: [{ start: 2, end: 3 }, { start: 5, end: 6 }],
    blocked: false,
  });
  assert.deepEqual(resolveEffectiveEditRanges(single, duration, "keep", "audio"), {
    kind: "audio-extract",
    ranges: [{ start: 2, end: 4 }],
    blocked: false,
  });
  assert.deepEqual(resolveEffectiveEditRanges(single, duration, "keep", "video"), {
    kind: "silent-video-cut",
    ranges: [{ start: 2, end: 4 }],
    blocked: false,
  });
  assert.deepEqual(resolveEffectiveEditRanges(single, duration, "remove", "both"), {
    kind: "cut",
    ranges: [{ start: 0, end: 2 }, { start: 4, end: 10 }],
    blocked: false,
  });
  assert.deepEqual(resolveEffectiveEditRanges(split, duration, "remove", "both"), {
    kind: "cut",
    ranges: [{ start: 0, end: 2 }, { start: 3, end: 5 }, { start: 6, end: 10 }],
    blocked: false,
  });
  assert.deepEqual(resolveEffectiveEditRanges(single, duration, "remove", "audio"), {
    kind: "audio-mask",
    ranges: [{ start: 0, end: 10 }],
    maskRanges: [{ start: 2, end: 4 }],
    blocked: false,
  });
  assert.deepEqual(resolveEffectiveEditRanges(split, duration, "remove", "video"), {
    kind: "video-mask",
    ranges: [{ start: 0, end: 10 }],
    maskRanges: [{ start: 2, end: 3 }, { start: 5, end: 6 }],
    blocked: false,
  });

  assert.deepEqual(
    resolveMaskRangesToOutputTimeline(
      [
        { inputIndex: 1, start: 0.5, end: 1.5, style: "freeze" },
        { start: 1, end: 2.5, style: "blackout" },
        { inputIndex: 0, fullInput: true, style: "freeze" },
      ],
      "blackout",
      [2, 3],
    ),
    [
      { start: 2.5, end: 3.5, style: "freeze" },
      { start: 1, end: 2.5, style: "blackout" },
      { start: 0, end: 2, style: "freeze" },
    ],
  );

  assert.equal(
    buildVideoMaskFilterGraph([{ start: 2, end: 4, style: "blackout" }], "blackout", 10, "[0:v:0]", "[vout]"),
    "[0:v:0]split=3[vs0][vs1][vs2];[vs0]trim=start=0.000000:end=2.000000,setpts=PTS-STARTPTS[vp0];[vs1]trim=start=2.000000:end=4.000000,setpts=PTS-STARTPTS,drawbox=x=0:y=0:w=iw:h=ih:color=black@1:t=fill[vp1];[vs2]trim=start=4.000000:end=10.000000,setpts=PTS-STARTPTS[vp2];[vp0][vp1][vp2]concat=n=3:v=1:a=0[vout]",
  );
  assert.equal(
    buildVideoMaskFilterGraph([{ start: 1, end: 2, style: "freeze" }], "blackout", 4, "[0:v:0]", "[vout]"),
    "[0:v:0]split=2[vs0][vs1];[vs0]trim=start=0.000000:end=1.000000,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=1.000000,trim=duration=2.000000,setpts=PTS-STARTPTS[vp0];[vs1]trim=start=2.000000:end=4.000000,setpts=PTS-STARTPTS[vp1];[vp0][vp1]concat=n=2:v=1:a=0[vout]",
  );
  const startFreeze = buildVideoMaskFilterGraph([{ start: 0, end: 1, style: "freeze" }], "blackout", 3, "[0:v:0]", "[vout]");
  assert.ok(startFreeze.includes("select=eq(n\\,0),setpts=PTS-STARTPTS,loop=loop=-1:size=1:start=0,trim=duration=1.000000"));
  assert.ok(startFreeze.includes("concat=n=2:v=1:a=0[vout]"));
});
