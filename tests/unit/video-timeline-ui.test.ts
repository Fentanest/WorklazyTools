import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import ts from "typescript";

import {
  addTimelineSegment,
  computeTimelineComplement,
  createTimelineHistory,
  deleteTimelineSegment,
  estimateSmartBitrateMbps,
  evaluateLivePreviewAtTime,
  MAX_TIMELINE_HISTORY,
  moveTimelineSegment,
  pushTimelineHistory,
  redoTimelineHistory,
  resolveTimelineShortcutAction,
  splitTimelineSegmentAt,
  undoTimelineHistory,
  updateTimelineSegmentEdge,
  type TimelineSegment,
  type TimelineSnapshot,
} from "../../src/features/video-studio/videoTimelineState.ts";
import { resolveSmartVideoBitrate } from "../../src/features/video-studio/videoEncoding.ts";

// Node's --experimental-strip-types does not load TSX, extensionless imports,
// or TS parameter properties in transitive engine modules; compile TS/TSX in memory.
const projectRoot = new URL("../../", import.meta.url);
function resolveFile(candidate: URL): URL | null {
  const filePath = fileURLToPath(candidate);
  for (const suffix of ["", ".tsx", ".ts", ".mjs", ".js", "/index.tsx", "/index.ts"]) {
    const fullPath = `${filePath}${suffix}`;
    if (existsSync(fullPath) && statSync(fullPath).isFile()) return pathToFileURL(fullPath);
  }
  return null;
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.includes("?worker&url")) {
      const asset = specifier.split("?")[0];
      return { url: `data:text/javascript,export default ${JSON.stringify(asset)}`, format: "module", shortCircuit: true };
    }
    let candidate: URL | null = null;
    if (specifier.startsWith("@/")) candidate = new URL(`./src/${specifier.slice(2)}`, projectRoot);
    else if (specifier.startsWith("./") || specifier.startsWith("../")) {
      candidate = context.parentURL ? new URL(specifier, context.parentURL) : null;
    }
    const found = candidate ? resolveFile(candidate) : null;
    if (found) return { url: found.href, format: found.pathname.endsWith(".json") ? "json" : undefined, shortCircuit: true };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".json")) {
      return { format: "json", source: readFileSync(fileURLToPath(url), "utf8"), shortCircuit: true };
    }
    if (url.endsWith(".tsx") || url.endsWith(".ts")) {
      // Vite-only import.meta.env is replaced with a neutral object for Node unit loading.
      const source = readFileSync(fileURLToPath(url), "utf8").replaceAll("import.meta.env", "({ VITE_LOCAL_QA: '' })");
      const output = ts.transpileModule(source, {
        fileName: fileURLToPath(url),
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
          verbatimModuleSyntax: true,
        },
      });
      return { format: "module", source: output.outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
const { VideoTimeline } = await import("../../src/features/video-studio/VideoTimeline.tsx");
const { VideoEditModeControls } = await import("../../src/features/video-studio/VideoEditModeControls.tsx");
const { VideoLivePreviewPlayer } = await import("../../src/features/video-studio/VideoLivePreviewPlayer.tsx");
const { buildWaveBOutputPlan } = await import("../../src/features/video-studio/VideoStudioPage.tsx");

function snapshotSegments(segments: readonly TimelineSegment[]) {
  return segments.map(({ id, start, end }) => ({ id, start, end }));
}

function withDom(run: (dom: JSDOM, doc: Document) => Promise<void> | void) {
  const dom = new JSDOM("<div id='root'></div>", { url: "https://example.test/" });
  const saved = new Map(["window", "document", "IS_REACT_ACT_ENVIRONMENT"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })) {
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  return (async () => {
    try {
      await run(dom, dom.window.document);
    } finally {
      dom.window.close();
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  })();
}

test("addTimelineSegment clamps to free gaps, keeps minimum length and never overlaps", () => {
  const initial: TimelineSegment[] = [{ id: "a", start: 3, end: 5 }];
  const added = addTimelineSegment(initial, 10, 1, 4, () => "b");
  assert.deepEqual(snapshotSegments(added), [
    { id: "b", start: 1, end: 3 },
    { id: "a", start: 3, end: 5 },
  ]);

  const tiny = addTimelineSegment([], 10, 4, 4.001, () => "tiny");
  assert.equal(tiny.length, 1);
  assert.ok(tiny[0].end - tiny[0].start >= 0.05 - 1e-6);

  const full: TimelineSegment[] = [{ id: "all", start: 0, end: 10 }];
  assert.deepEqual(addTimelineSegment(full, 10, 2, 4, () => "x"), full);
});

test("updateTimelineSegmentEdge clamps against neighbors and snaps only within threshold", () => {
  const initial: TimelineSegment[] = [
    { id: "a", start: 0, end: 2 },
    { id: "b", start: 2, end: 5 },
    { id: "c", start: 5, end: 10 },
  ];
  const noNeighborCrossing = updateTimelineSegmentEdge(initial, "b", "start", 0.5, 10);
  assert.equal(noNeighborCrossing[1].start, 2);
  assert.equal(updateTimelineSegmentEdge(initial, "b", "end", 12, 10)[1].end, 5);

  const snapped = updateTimelineSegmentEdge(initial, "b", "start", 2.04, 10, [2.5, 1], 0.5);
  assert.equal(snapped[1].start, 2.5);
  const unsnapped = updateTimelineSegmentEdge(initial, "b", "start", 2.04, 10, [2.5, 1], 0.02);
  assert.equal(unsnapped[1].start, 2.04);
  const shiftMicroAdjust = updateTimelineSegmentEdge(initial, "b", "start", 2.04, 10, [2.5], 0);
  assert.equal(shiftMicroAdjust[1].start, 2.04);
});

test("moveTimelineSegment preserves length within adjacent boundaries", () => {
  const initial: TimelineSegment[] = [
    { id: "a", start: 0, end: 2 },
    { id: "b", start: 3, end: 5 },
    { id: "c", start: 7, end: 10 },
  ];
  assert.deepEqual(snapshotSegments(moveTimelineSegment(initial, "b", 1, 10)), [
    { id: "a", start: 0, end: 2 },
    { id: "b", start: 4, end: 6 },
    { id: "c", start: 7, end: 10 },
  ]);
  assert.deepEqual(snapshotSegments(moveTimelineSegment(initial, "b", 99, 10))[1], { id: "b", start: 5, end: 7 });
  assert.deepEqual(snapshotSegments(moveTimelineSegment(initial, "b", -99, 10))[1], { id: "b", start: 2, end: 4 });
});

test("splitTimelineSegmentAt splits interior ranges in keep mode and inserts 2s ranges in remove mode", () => {
  const kept = splitTimelineSegmentAt([{ id: "a", start: 0, end: 6 }], 2.5, 10, "keep", () => "b");
  assert.deepEqual(snapshotSegments(kept), [
    { id: "a", start: 0, end: 2.5 },
    { id: "b", start: 2.5, end: 6 },
  ]);

  const removed = splitTimelineSegmentAt([], 4, 10, "remove", () => "cut");
  assert.deepEqual(snapshotSegments(removed), [{ id: "cut", start: 4, end: 6 }]);
  const clampedAtEnd = splitTimelineSegmentAt([], 9, 10, "remove", () => "cut");
  assert.deepEqual(snapshotSegments(clampedAtEnd), [{ id: "cut", start: 9, end: 10 }]);
  assert.deepEqual(splitTimelineSegmentAt([], 4, 10, "keep", () => "x"), []);
});

test("deleteTimelineSegment and computeTimelineComplement produce the exact complement", () => {
  const segments: TimelineSegment[] = [
    { id: "a", start: 2, end: 4 },
    { id: "b", start: 6, end: 8 },
  ];
  assert.deepEqual(snapshotSegments(deleteTimelineSegment(segments, "a")), [{ id: "b", start: 6, end: 8 }]);
  assert.deepEqual(computeTimelineComplement(segments, 10).map(({ start, end }) => ({ start, end })), [
    { start: 0, end: 2 },
    { start: 4, end: 6 },
    { start: 8, end: 10 },
  ]);
  assert.deepEqual(computeTimelineComplement([
    { id: "a", start: 0, end: 2 },
    { id: "b", start: 2.02, end: 10 },
  ], 10).map(({ start, end }) => ({ start, end })), []);
});

test("timeline history keeps at most 50 steps and round-trips undo/redo", () => {
  const base = {
    segments: [] as TimelineSegment[],
    editMode: "keep" as const,
    trackTarget: "both" as const,
    videoMaskStyle: "blackout" as const,
    audioMaskStyle: "mute" as const,
    activeSegmentId: null,
  };
  let history = createTimelineHistory(base);
  assert.equal(history.canUndo, false);
  assert.equal(history.canRedo, false);

  for (let step = 1; step <= 55; step += 1) {
    history = pushTimelineHistory(history, { segments: [{ id: `s${step}`, start: 0, end: step }], activeSegmentId: `s${step}` });
  }
  assert.equal(history.past.length, MAX_TIMELINE_HISTORY);
  assert.equal(history.canUndo, true);
  assert.equal(history.canRedo, false);
  assert.equal(history.present.segments[0].id, "s55");

  const finalPresent = history.present;
  for (let step = 0; step < MAX_TIMELINE_HISTORY; step += 1) history = undoTimelineHistory(history);
  assert.equal(history.canUndo, false);
  assert.equal(history.canRedo, true);
  assert.equal(history.present.segments[0].id, "s5");
  assert.deepEqual(history.present, {
    ...finalPresent,
    segments: [{ id: "s5", start: 0, end: 5 }],
    activeSegmentId: "s5",
  });

  for (let step = 0; step < MAX_TIMELINE_HISTORY; step += 1) history = redoTimelineHistory(history);
  assert.equal(JSON.stringify(history.present), JSON.stringify(finalPresent));
  assert.equal(history.canRedo, false);
});

test("evaluateLivePreviewAtTime implements all six 3x2 modes", () => {
  const base = {
    duration: 10,
    segments: [{ id: "r", start: 4, end: 6 }],
    videoMaskStyle: "blackout" as const,
    audioMaskStyle: "mute" as const,
  };
  const evaluate = (mode: Parameters<typeof evaluateLivePreviewAtTime>[0]) => evaluateLivePreviewAtTime(mode);

  const bothKeep = evaluate({ ...base, currentTime: 2, editMode: "keep", trackTarget: "both" });
  assert.equal(bothKeep.jumpToTime, 4);
  assert.equal(bothKeep.endOfPreview, false);
  assert.equal(evaluate({ ...base, currentTime: 5, editMode: "keep", trackTarget: "both" }).jumpToTime, null);
  assert.equal(evaluate({ ...base, currentTime: 7, editMode: "keep", trackTarget: "both" }).endOfPreview, true);

  const bothRemove = evaluate({ ...base, currentTime: 4.5, editMode: "remove", trackTarget: "both" });
  assert.equal(bothRemove.jumpToTime, 6);
  assert.equal(bothRemove.endOfPreview, false);
  assert.equal(evaluate({ ...base, currentTime: 1, editMode: "remove", trackTarget: "both" }).jumpToTime, null);

  const audioKeep = evaluate({ ...base, currentTime: 2, editMode: "keep", trackTarget: "audio" });
  assert.equal(audioKeep.jumpToTime, 4);
  assert.equal(audioKeep.muteAudio, false);
  assert.equal(evaluate({ ...base, currentTime: 7, editMode: "keep", trackTarget: "audio" }).endOfPreview, true);

  const audioRemoveMute = evaluate({ ...base, currentTime: 5, editMode: "remove", trackTarget: "audio", audioMaskStyle: "mute" });
  assert.equal(audioRemoveMute.jumpToTime, null);
  assert.equal(audioRemoveMute.endOfPreview, false);
  assert.equal(audioRemoveMute.muteAudio, true);
  assert.equal(audioRemoveMute.bleepActive, false);
  const audioRemoveBleep = evaluate({ ...base, currentTime: 5, editMode: "remove", trackTarget: "audio", audioMaskStyle: "bleep" });
  assert.equal(audioRemoveBleep.muteAudio, true);
  assert.equal(audioRemoveBleep.bleepActive, true);
  assert.equal(evaluate({ ...base, currentTime: 1, editMode: "remove", trackTarget: "audio", audioMaskStyle: "bleep" }).bleepActive, false);

  const videoKeep = evaluate({ ...base, currentTime: 2, editMode: "keep", trackTarget: "video" });
  assert.equal(videoKeep.jumpToTime, 4);
  assert.equal(videoKeep.muteAudio, true);
  assert.equal(videoKeep.videoOverlay, "none");
  assert.equal(evaluate({ ...base, currentTime: 7, editMode: "keep", trackTarget: "video" }).endOfPreview, true);

  const videoRemoveBlackout = evaluate({ ...base, currentTime: 5, editMode: "remove", trackTarget: "video", videoMaskStyle: "blackout" });
  assert.equal(videoRemoveBlackout.jumpToTime, null);
  assert.equal(videoRemoveBlackout.muteAudio, false);
  assert.equal(videoRemoveBlackout.videoOverlay, "blackout");
  const videoRemoveFreeze = evaluate({ ...base, currentTime: 1, editMode: "remove", trackTarget: "video", videoMaskStyle: "freeze" });
  assert.equal(videoRemoveFreeze.videoOverlay, "none");
  assert.equal(evaluate({ ...base, currentTime: 5, editMode: "remove", trackTarget: "video", videoMaskStyle: "freeze" }).videoOverlay, "freeze");
});

test("resolveTimelineShortcutAction maps every shortcut and protects typing and button targets", () => {
  const action = (key: string, extra: Record<string, unknown> = {}) => resolveTimelineShortcutAction({ key, ...extra });
  assert.equal(action(" "), "toggle-play");
  assert.equal(action(" ", { shiftKey: true }), "toggle-preview-play");
  assert.equal(action("ArrowLeft"), "step-frame-back");
  assert.equal(action("ArrowRight"), "step-frame-forward");
  assert.equal(action("ArrowLeft", { shiftKey: true }), "step-sec-back");
  assert.equal(action("ArrowRight", { shiftKey: true }), "step-sec-forward");
  assert.equal(action("i"), "set-in");
  assert.equal(action("["), "set-in");
  assert.equal(action("o"), "set-out");
  assert.equal(action("]"), "set-out");
  assert.equal(action("s"), "split");
  assert.equal(action("Delete"), "delete-segment");
  assert.equal(action("Backspace"), "delete-segment");
  assert.equal(action("+"), "zoom-in");
  assert.equal(action("="), "zoom-in");
  assert.equal(action("-"), "zoom-out");
  assert.equal(action("0"), "zoom-reset");
  assert.equal(action("z", { ctrlKey: true }), "undo");
  assert.equal(action("z", { metaKey: true }), "undo");
  assert.equal(action("z", { ctrlKey: true, shiftKey: true }), "redo");
  assert.equal(action("y", { ctrlKey: true }), "redo");

  for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) {
    assert.equal(action(" ", { target: { tagName } }), null);
    assert.equal(action("z", { ctrlKey: true, target: { tagName } }), null);
  }
  assert.equal(action("s", { target: { isContentEditable: true } }), null);
  assert.equal(action("Enter", { target: { tagName: "BUTTON" } }), null);
  assert.equal(action(" ", { target: { tagName: "BUTTON" } }), null);
  assert.equal(action("Enter", { target: { tagName: "A" } }), null);
  assert.equal(action(" ", { target: { tagName: "A" } }), null);
  assert.equal(action("s", { target: { tagName: "BUTTON" } }), "split");
});

test("estimateSmartBitrateMbps matches resolveSmartVideoBitrate for every resolution and FPS", () => {
  const cases: Array<[Parameters<typeof estimateSmartBitrateMbps>[0], number, number, number]> = [
    ["smart-high", 1920, 1080, 30],
    ["smart-standard", 1920, 1080, 30],
    ["smart-compact", 1920, 1080, 30],
    ["smart-standard", 1280, 720, 30],
    ["smart-standard", 640, 360, 30],
    ["smart-standard", 1920, 1080, 60],
  ];
  for (const [preset, width, height, frameRate] of cases) {
    assert.equal(
      estimateSmartBitrateMbps(preset, width, height, frameRate),
      Number(resolveSmartVideoBitrate(preset, width, height, frameRate).replace(/M$/i, "")),
    );
  }
  assert.equal(estimateSmartBitrateMbps("smart-standard", 1920, 1080, 30), 6);
  assert.equal(estimateSmartBitrateMbps("smart-standard", 1920, 1080, 60), 8.1);
  assert.equal(estimateSmartBitrateMbps("smart-standard", 1280, 720, 30), 3.3);
  assert.equal(estimateSmartBitrateMbps("smart-standard", 640, 360, 30), 1.2);
});

test("VideoTimeline renders keep/remove styles, 44px hit targets and keyframe snap action", () => withDom(async (_dom, doc) => {
  const root = createRoot(doc.getElementById("root")!);
  const changes: Array<{ segments: TimelineSegment[]; activeSegmentId: string | null }> = [];
  const snapped: number[] = [];
  const render = (props: { editMode: "keep" | "remove"; trackTarget: "both" | "audio" | "video" }) => React.createElement(VideoTimeline, {
    language: "ko",
    duration: 10,
    segments: [{ id: "s1", start: 1, end: 3 }],
    editMode: props.editMode,
    trackTarget: props.trackTarget,
    videoMaskStyle: "blackout",
    audioMaskStyle: "mute",
    activeSegmentId: "s1",
    currentTime: 1,
    keyframes: [0.5, 5],
    canExtractThumbnails: false,
    showKeyframeSnapNotice: true,
    onSegmentsChange: (segments, activeSegmentId) => changes.push({ segments, activeSegmentId }),
    onSnapToKeyframe: (time) => snapped.push(time),
  });

  await act(async () => root.render(render({ editMode: "keep", trackTarget: "both" })));
  assert.equal(doc.querySelectorAll('[data-testid="video-timeline-segment"]').length, 1);
  assert.equal(doc.querySelector('[data-testid="video-timeline-segment"]')?.getAttribute("data-mode"), "keep");
  assert.equal(doc.querySelectorAll('[data-testid="video-timeline-excluded"]').length, 2);
  assert.equal(doc.querySelectorAll('[data-testid="video-timeline-handle-start"]').length, 1);
  assert.equal(doc.querySelectorAll('[data-testid="video-timeline-handle-end"]').length, 1);
  assert.equal(doc.querySelector('[data-testid="video-timeline-handle-start"]')?.className.includes("min-w-[44px]"), true);
  assert.equal(doc.querySelector('[data-testid="video-timeline-add-segment"]')?.className.includes("min-h-[44px]"), true);
  assert.equal(doc.querySelector('[data-testid="video-snap-to-keyframe"]') === null, false);

  await act(async () => {
    doc.querySelector('[data-testid="video-snap-to-keyframe"]')?.dispatchEvent(new _dom.window.MouseEvent("click", { bubbles: true }));
  });
  assert.equal(snapped.at(-1), 0.5);
  assert.equal(changes.at(-1)?.segments[0].start, 0.5);

  await act(async () => root.render(render({ editMode: "remove", trackTarget: "audio" })));
  assert.equal(doc.querySelector('[data-testid="video-timeline-segment"]')?.getAttribute("data-mode"), "remove");
  assert.equal(doc.querySelectorAll('[data-testid="video-timeline-excluded"]').length, 0);
  assert.equal(doc.querySelector('[data-testid="video-timeline-segment"]')?.textContent?.includes("무음"), true);

  await act(async () => root.render(render({ editMode: "remove", trackTarget: "video" })));
  assert.equal(doc.querySelector('[data-testid="video-timeline-segment"]')?.textContent?.includes("화면가림"), true);

  await act(async () => root.unmount());
}));

test("VideoTimeline segment chips keep dark contrast and show the shortcut hint", () => withDom(async (_dom, doc) => {
  const root = createRoot(doc.getElementById("root")!);
  await act(async () => root.render(React.createElement(VideoTimeline, {
    language: "ko",
    duration: 10,
    segments: [{ id: "s1", start: 1, end: 3 }, { id: "s2", start: 4, end: 6 }],
    editMode: "keep",
    trackTarget: "both",
    videoMaskStyle: "blackout",
    audioMaskStyle: "mute",
    activeSegmentId: "s1",
    canExtractThumbnails: false,
  })));

  const chips = [...doc.querySelectorAll('[data-testid="video-timeline-segment-chip"]')];
  assert.equal(chips.length, 2);
  assert.equal(chips[0].className.includes("border-pink-600"), true);
  assert.equal(chips[0].className.includes("bg-pink-600/15"), true);
  assert.equal(chips[0].className.includes("text-pink-800"), true);
  assert.equal(chips[0].className.includes("dark:border-pink-400"), true);
  assert.equal(chips[0].className.includes("dark:bg-pink-500/25"), true);
  assert.equal(chips[0].className.includes("dark:text-pink-100"), true);
  assert.equal(chips[1].className.includes("border-border"), true);
  assert.equal(chips[1].className.includes("bg-card"), true);
  assert.equal(chips[1].className.includes("text-foreground"), true);
  assert.equal(chips[1].className.includes("dark:border-zinc-500"), true);
  assert.equal(chips[1].className.includes("dark:bg-zinc-800"), true);
  assert.equal(chips[1].className.includes("dark:text-zinc-100"), true);
  const selectChip = chips[0].querySelectorAll("button")[0];
  assert.equal(selectChip?.className.includes("border-0"), true);
  assert.equal(selectChip?.className.includes("bg-transparent"), true);
  assert.equal(selectChip?.className.includes("text-current"), true);
  const removeChip = chips[0].querySelectorAll("button")[1];
  assert.equal(removeChip?.className.includes("border-0"), true);
  assert.equal(removeChip?.className.includes("bg-transparent"), true);
  assert.equal(removeChip?.className.includes("text-current"), true);
  assert.equal(removeChip?.className.includes("hover:bg-destructive/15"), true);
  assert.equal(removeChip?.className.includes("dark:hover:bg-red-500/25"), true);
  const hint = doc.querySelector('[data-testid="video-timeline-shortcut-hint"]');
  assert.equal(hint === null, false);
  assert.equal(hint?.className.includes("text-xs"), true);
  assert.equal(hint?.className.includes("text-muted-foreground"), true);
  assert.ok(hint?.textContent?.includes("Space 재생"));
  assert.ok(hint?.textContent?.includes("Ctrl+Z 실행 취소"));

  await act(async () => root.unmount());
}));

test("VideoEditModeControls switches modes, disables copy and shows blocked warning", () => withDom(async (_dom, doc) => {
  const root = createRoot(doc.getElementById("root")!);
  const modeChanges: string[] = [];
  const render = (props: { editMode: "keep" | "remove"; trackTarget: "both" | "audio" | "video"; isBlocked?: boolean }) => React.createElement(VideoEditModeControls, {
    language: "ko",
    editMode: props.editMode,
    trackTarget: props.trackTarget,
    videoMaskStyle: "blackout",
    audioMaskStyle: "bleep",
    bitrateChoice: "copy",
    segmentCount: 2,
    duration: 10,
    isBlocked: props.isBlocked,
    onChangeEditMode: (next) => modeChanges.push(next),
    onChangeTrackTarget: () => {},
    onChangeVideoMaskStyle: () => {},
    onChangeAudioMaskStyle: () => {},
  });

  await act(async () => root.render(render({ editMode: "keep", trackTarget: "both" })));
  assert.equal(doc.querySelector('[data-testid="video-edit-mode"]') === null, false);
  assert.equal(doc.querySelector('[data-testid="video-track-target"]') === null, false);
  assert.equal(doc.querySelector('[data-testid="video-smart-bitrate-presets"]') === null, false);
  assert.equal(doc.querySelector('[data-testid="video-smart-bitrate-presets"]')?.querySelector("button")?.className.includes("min-h-[44px]"), true);
  assert.equal(doc.querySelector('[data-bitrate-choice="copy"]')?.hasAttribute("disabled"), true);
  assert.equal(doc.querySelector('[role="alert"]') === null, true);

  await act(async () => {
    doc.querySelector('[data-tg-value="remove"]')?.dispatchEvent(new _dom.window.MouseEvent("click", { bubbles: true }));
  });
  assert.equal(modeChanges.at(-1), "remove");

  await act(async () => root.render(render({ editMode: "remove", trackTarget: "video", isBlocked: true })));
  assert.equal(doc.querySelector('[role="alert"]') === null, false);
  assert.equal(doc.body.textContent?.includes("검은 화면"), true);
  assert.equal(doc.body.textContent?.includes("직전 프레임 정지"), true);

  await act(async () => root.unmount());
}));

test("VideoLivePreviewPlayer evaluates overlays and mute state on timeupdate", () => withDom(async (dom, doc) => {
  dom.window.HTMLMediaElement.prototype.play = () => Promise.resolve();
  dom.window.HTMLMediaElement.prototype.pause = () => {};
  const root = createRoot(doc.getElementById("root")!);
  const times: number[] = [];
  await act(async () => root.render(React.createElement(VideoLivePreviewPlayer, {
    language: "ko",
    videoUrl: "blob:preview",
    duration: 10,
    segments: [{ id: "r", start: 4, end: 6 }],
    editMode: "remove",
    trackTarget: "video",
    videoMaskStyle: "blackout",
    audioMaskStyle: "mute",
    previewEdited: true,
    onTimeUpdate: (time) => times.push(time),
  })));

  assert.equal(doc.querySelector('[data-testid="video-live-preview-toggle"]') === null, false);
  assert.equal(doc.querySelector('[data-testid="video-live-preview-toggle"]')?.className.includes("min-h-[44px]"), true);
  const video = doc.querySelector("video")!;
  assert.equal(video === null, false);

  await act(async () => {
    video.currentTime = 5;
    video.dispatchEvent(new dom.window.Event("timeupdate", { bubbles: true }));
  });
  assert.equal(doc.querySelector('[data-testid="video-preview-mask-overlay"]') === null, false);
  assert.equal(doc.querySelector('[data-testid="video-preview-mask-overlay"]')?.getAttribute("data-overlay"), "blackout");
  assert.equal(video.muted, false);

  await act(async () => {
    video.currentTime = 1;
    video.dispatchEvent(new dom.window.Event("timeupdate", { bubbles: true }));
  });
  assert.equal(doc.querySelector('[data-testid="video-preview-mask-overlay"]') === null, true);
  assert.equal(times.at(-1), 1);

  await act(async () => root.render(React.createElement(VideoLivePreviewPlayer, {
    language: "en",
    videoUrl: "blob:preview",
    duration: 10,
    segments: [{ id: "r", start: 4, end: 6 }],
    editMode: "remove",
    trackTarget: "audio",
    videoMaskStyle: "blackout",
    audioMaskStyle: "mute",
    previewEdited: true,
  })));
  await act(async () => {
    video.currentTime = 5;
    video.dispatchEvent(new dom.window.Event("timeupdate", { bubbles: true }));
  });
  assert.equal(video.muted, true);
  assert.equal(doc.querySelector('[data-testid="video-preview-mask-overlay"]') === null, true);

  await act(async () => root.unmount());
}));

test("segment body drag moves 1:1 from drag start and pushes exactly one undo entry", () => withDom(async (dom, doc) => {
  const root = createRoot(doc.getElementById("root")!);
  const changes: TimelineSegment[][] = [];
  await act(async () => root.render(React.createElement(VideoTimeline, {
    language: "ko",
    duration: 10,
    segments: [{ id: "s1", start: 2, end: 4 }],
    editMode: "keep",
    trackTarget: "both",
    videoMaskStyle: "blackout",
    audioMaskStyle: "mute",
    activeSegmentId: "s1",
    canExtractThumbnails: false,
    onSegmentsChange: (segments) => changes.push(segments),
  })));

  const segment = doc.querySelector('[data-testid="video-timeline-segment"]')!;
  const pointer = (type: string, clientX: number, target: EventTarget) => {
    target.dispatchEvent(new dom.window.MouseEvent(type, { bubbles: true, button: 0, clientX }));
  };
  // Fallback track width in JSDOM is 800px for 10s => 80px per second.
  await act(async () => pointer("pointerdown", 100, segment));
  await act(async () => pointer("pointermove", 180, dom.window));
  await act(async () => pointer("pointermove", 260, dom.window));
  await act(async () => pointer("pointerup", 260, dom.window));

  assert.deepEqual(changes.at(-1), [{ id: "s1", start: 4, end: 6 }], "two moves of 80px each must sum to one 2s shift");

  await act(async () => {
    doc.querySelector('[data-testid="video-timeline-undo"]')?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
  });
  assert.deepEqual(changes.at(-1), [{ id: "s1", start: 2, end: 4 }], "one undo restores the whole drag");

  await act(async () => root.unmount());
}));

test("frame rate prop controls keyboard frame stepping", () => withDom(async (dom, doc) => {
  const root = createRoot(doc.getElementById("root")!);
  const seeks: number[] = [];
  await act(async () => root.render(React.createElement(VideoTimeline, {
    language: "ko",
    duration: 10,
    segments: [],
    editMode: "keep",
    trackTarget: "both",
    videoMaskStyle: "blackout",
    audioMaskStyle: "mute",
    currentTime: 0,
    frameRate: 25,
    canExtractThumbnails: false,
    onSeek: (time) => seeks.push(time),
  })));
  const timeline = doc.querySelector('[data-testid="video-timeline-viewport"]')!.parentElement!;
  await act(async () => {
    timeline.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  assert.equal(seeks.at(-1), 0.04);

  await act(async () => root.render(React.createElement(VideoTimeline, {
    language: "ko",
    duration: 10,
    segments: [],
    editMode: "keep",
    trackTarget: "both",
    videoMaskStyle: "blackout",
    audioMaskStyle: "mute",
    currentTime: 0,
    frameRate: 50,
    canExtractThumbnails: false,
    onSeek: (time) => seeks.push(time),
  })));
  await act(async () => {
    timeline.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  assert.equal(seeks.at(-1), 0.02);

  await act(async () => root.unmount());
}));

test("audio x remove hides re-encode presets and shows lossless video copy notice", () => withDom(async (_dom, doc) => {
  const root = createRoot(doc.getElementById("root")!);
  const render = (trackTarget: "audio" | "both") => React.createElement(VideoEditModeControls, {
    language: "ko",
    editMode: "remove",
    trackTarget,
    videoMaskStyle: "blackout",
    audioMaskStyle: "mute",
    bitrateChoice: "copy",
    segmentCount: 2,
    duration: 10,
    onChangeEditMode: () => {},
    onChangeTrackTarget: () => {},
    onChangeVideoMaskStyle: () => {},
    onChangeAudioMaskStyle: () => {},
  });

  await act(async () => root.render(render("audio")));
  assert.equal(doc.querySelector('[data-testid="video-smart-bitrate-presets"]') === null, true);
  assert.equal(doc.body.textContent?.includes("재인코딩 프리셋을 선택해 주세요"), false);
  assert.equal(doc.body.textContent?.includes("비디오 트랙은 재인코딩 없이 원본 그대로 무손실 복사됩니다"), true);

  await act(async () => root.render(render("both")));
  assert.equal(doc.querySelector('[data-testid="video-smart-bitrate-presets"]') === null, false);
  assert.equal(doc.body.textContent?.includes("재인코딩 프리셋을 선택해 주세요"), true);

  await act(async () => root.unmount());
}));

function waveBItem(overrides: Record<string, unknown> = {}) {
  return {
    id: "item-1",
    file: new File(["video"], "sample.mp4", { type: "video/mp4" }),
    url: "blob:sample",
    duration: 10,
    width: 1920,
    height: 1080,
    start: 0,
    end: 10,
    group: 1,
    frameRate: 30,
    ...overrides,
  } as Parameters<typeof buildWaveBOutputPlan>[0]["items"][number];
}

function waveBPlan(overrides: Record<string, unknown> = {}) {
  const item = waveBItem(overrides.item as Record<string, unknown> | undefined);
  return buildWaveBOutputPlan({
    items: [item],
    groups: [{ group: 1, items: [item] }],
    groupSettings: { 1: { sync: false, outputMode: "individual" } } as Parameters<typeof buildWaveBOutputPlan>[0]["groupSettings"],
    allGroupsOneFile: false,
    editMode: "keep",
    trackTarget: "both",
    videoMaskStyle: "blackout",
    audioMaskStyle: "mute",
    multiSegmentOutput: "concat",
    task: {
      kind: "encode",
      container: "mp4",
      codec: "h264",
      resolution: "source",
      aspect: "source",
      crf: 23,
      bitrate: "copy",
      audioMode: "copy",
      audioBitrate: "192k",
      audioSampleRate: "source",
      rotation: 0,
      flipHorizontal: false,
    },
    language: "ko",
    ...overrides,
  } as Parameters<typeof buildWaveBOutputPlan>[0]);
}

test("Wave B output plan handles keep single, multi concat, multi separate and blocked states", () => {
  const single = waveBPlan({ item: { segments: [{ id: "a", start: 2, end: 5 }] } });
  assert.equal(single.blocked, false);
  assert.equal(single.jobs.length, 1);
  assert.equal(single.jobs[0].mode, "individual");
  assert.deepEqual(single.jobs[0].inputs.map(({ start, end }) => ({ start, end })), [{ start: 2, end: 5 }]);
  assert.equal(single.task.kind === "encode" && single.task.bitrate, "copy");

  const segments = [{ id: "a", start: 1, end: 3 }, { id: "b", start: 5, end: 8 }];
  const joined = waveBPlan({ item: { segments } });
  assert.equal(joined.jobs.length, 1);
  assert.equal(joined.jobs[0].mode, "concat");
  assert.equal(joined.jobs[0].forceReencode, true);
  assert.equal(joined.task.kind === "encode" && joined.task.bitrate, "copy");

  const separate = waveBPlan({ item: { segments }, multiSegmentOutput: "separate" });
  assert.deepEqual(separate.jobs.map((job) => job.name), ["sample-clip-1", "sample-clip-2"]);
  assert.equal(separate.jobs.every((job) => job.mode === "individual"), true);

  const threeSegments = [
    { id: "a", start: 1, end: 2 },
    { id: "b", start: 3, end: 4 },
    { id: "c", start: 5, end: 6 },
  ];
  const threeSeparate = waveBPlan({ item: { segments: threeSegments }, multiSegmentOutput: "separate" });
  assert.equal(threeSeparate.jobs.length, 3);
  assert.equal(threeSeparate.entries.length, threeSeparate.jobs.length, "job entries must map 1:1 to preflight routes");
  threeSeparate.jobs.forEach((job, index) => {
    const entry = threeSeparate.entries[index];
    assert.equal(entry.name, job.name);
    assert.equal(entry.mode, job.mode);
    assert.equal(entry.items.length, job.inputs.length);
    assert.equal(entry.items[0].id, "item-1");
    assert.equal(entry.items[0].file, job.inputs[0].file);
  });
  assert.deepEqual(threeSeparate.jobs.map((job) => job.inputs.map(({ start, end }) => ({ start, end }))), [
    [{ start: 1, end: 2 }],
    [{ start: 3, end: 4 }],
    [{ start: 5, end: 6 }],
  ]);

  const blocked = waveBPlan({ item: { segments: [] } });
  assert.equal(blocked.blocked, true);
});

test("Wave B output plan implements both/audio/video remove and audio extract modes", () => {
  const removal = [{ id: "r", start: 4, end: 6 }];
  const bothRemove = waveBPlan({ editMode: "remove", trackTarget: "both", item: { segments: removal } });
  assert.equal(bothRemove.jobs[0].mode, "concat");
  assert.equal(bothRemove.jobs[0].forceReencode, true);
  assert.equal(bothRemove.task.kind === "encode" && bothRemove.task.bitrate, "copy");
  assert.deepEqual(bothRemove.jobs[0].inputs.map(({ start, end }) => ({ start, end })), [
    { start: 0, end: 4 },
    { start: 6, end: 10 },
  ]);

  const audioExtract = waveBPlan({
    editMode: "keep",
    trackTarget: "audio",
    item: { segments: [{ id: "a", start: 1, end: 3 }, { id: "b", start: 5, end: 7 }] },
    task: { kind: "audio", format: "wav", bitrate: "0", sampleRate: "source" },
  });
  assert.equal(audioExtract.task.kind === "audio" && audioExtract.task.format, "wav");
  assert.equal(audioExtract.jobs[0].mode, "concat");
  assert.equal(audioExtract.jobs[0].inputs.length, 2);

  const audioMask = waveBPlan({
    editMode: "remove",
    trackTarget: "audio",
    audioMaskStyle: "bleep",
    item: { segments: removal },
  });
  assert.equal(audioMask.jobs.length, 1);
  assert.deepEqual(audioMask.jobs[0].inputs.map(({ start, end }) => ({ start, end })), [{ start: 0, end: 10 }]);
  assert.equal(audioMask.task.kind === "encode" && audioMask.task.bitrate, "copy");
  assert.equal(audioMask.task.kind === "encode" && audioMask.task.audioMode, "copy");
  assert.equal(audioMask.jobs[0].audioMaskStyle, "bleep");
  assert.deepEqual(audioMask.jobs[0].audioMaskRanges, [{ start: 4, end: 6 }]);

  const videoKeep = waveBPlan({ editMode: "keep", trackTarget: "video", item: { segments: [{ id: "a", start: 1, end: 4 }] } });
  assert.equal(videoKeep.jobs[0].audioModeOverride, "remove");
  assert.equal(videoKeep.task.kind === "encode" && videoKeep.task.audioMode, "copy");

  const videoMask = waveBPlan({
    editMode: "remove",
    trackTarget: "video",
    videoMaskStyle: "freeze",
    item: { segments: removal },
  });
  assert.deepEqual(videoMask.jobs[0].inputs.map(({ start, end }) => ({ start, end })), [{ start: 0, end: 10 }]);
  assert.equal(videoMask.jobs[0].forceReencode, true);
  assert.equal(videoMask.task.kind === "encode" && videoMask.task.bitrate, "copy");
  assert.equal(videoMask.task.kind === "encode" && videoMask.task.audioMode, "copy");
  assert.equal(videoMask.jobs[0].videoMaskStyle, "freeze");
  assert.deepEqual(videoMask.jobs[0].videoMaskRanges, [{ start: 4, end: 6 }]);
});

test("VideoLivePreviewPlayer forwards loadedmetadata so the focused page can populate duration and probe", () => withDom(async (dom, doc) => {
  const root = createRoot(doc.getElementById("root")!);
  const metadataEvents: number[] = [];
  await act(async () => root.render(React.createElement(VideoLivePreviewPlayer, {
    language: "ko",
    videoUrl: "blob:sample",
    duration: 0,
    segments: [],
    editMode: "keep",
    trackTarget: "both",
    videoMaskStyle: "blackout",
    audioMaskStyle: "mute",
    previewEdited: false,
    onLoadedMetadata: (event) => metadataEvents.push(event.currentTarget.duration),
  })));
  const video = doc.querySelector("video")!;
  Object.defineProperty(video, "duration", { configurable: true, value: 12.5 });
  await act(async () => {
    video.dispatchEvent(new dom.window.Event("loadedmetadata", { bubbles: true }));
  });
  assert.equal(metadataEvents.at(-1), 12.5);

  await act(async () => root.unmount());
}));

test("Wave B output plan isolates per-file mask ranges, shifts concat offsets and protects unedited remove", () => {
  const a = waveBItem({
    id: "item-a",
    segments: [{ id: "a", start: 1.5, end: 2.5 }],
    editMode: "remove",
    trackTarget: "video",
    videoMaskStyle: "freeze",
  });
  const b = waveBItem({
    id: "item-b",
    file: new File(["video"], "second.mp4", { type: "video/mp4" }),
    url: "blob:second",
    segments: [{ id: "b", start: 5, end: 6 }],
    editMode: "remove",
    trackTarget: "audio",
    audioMaskStyle: "bleep",
  });
  const base = {
    items: [a, b],
    groups: [{ group: 1, items: [a, b] }],
    groupSettings: { 1: { sync: false, outputMode: "individual" } } as Parameters<typeof buildWaveBOutputPlan>[0]["groupSettings"],
  };

  const individual = buildWaveBOutputPlan({
    ...base,
    allGroupsOneFile: false,
    editMode: "keep",
    trackTarget: "both",
    videoMaskStyle: "blackout",
    audioMaskStyle: "mute",
    multiSegmentOutput: "concat",
    task: waveBPlan().task,
    language: "ko",
  } as Parameters<typeof buildWaveBOutputPlan>[0]);
  assert.equal(individual.blocked, false);
  assert.equal(individual.jobs.length, 2);
  assert.deepEqual(individual.jobs[0].videoMaskRanges, [{ start: 1.5, end: 2.5 }]);
  assert.equal(individual.jobs[0].videoMaskStyle, "freeze");
  assert.equal(individual.jobs[0].audioMaskRanges, undefined);
  assert.deepEqual(individual.jobs[1].audioMaskRanges, [{ start: 5, end: 6 }]);
  assert.equal(individual.jobs[1].audioMaskStyle, "bleep");
  assert.equal(individual.jobs[1].videoMaskRanges, undefined);
  assert.equal(individual.task.kind === "encode" && individual.task.audioMaskRanges, undefined);
  assert.equal(individual.task.kind === "encode" && individual.task.videoMaskRanges, undefined);
  assert.equal(individual.task.kind === "encode" && individual.task.audioMaskStyle, undefined);
  assert.equal(individual.task.kind === "encode" && individual.task.videoMaskStyle, undefined);
  assert.equal(individual.task.kind === "encode" && individual.task.bitrate, "copy");
  assert.equal(individual.jobs[0].forceReencode, true);
  assert.equal(individual.jobs[1].forceReencode, undefined);

  const untouched = waveBItem({ id: "item-c", file: new File(["video"], "third.mp4", { type: "video/mp4" }), url: "blob:third", editMode: "keep", trackTarget: "both" });
  const mixed = buildWaveBOutputPlan({
    items: [a, untouched],
    groups: [{ group: 1, items: [a, untouched] }],
    groupSettings: base.groupSettings,
    allGroupsOneFile: false,
    editMode: "remove",
    trackTarget: "audio",
    videoMaskStyle: "blackout",
    audioMaskStyle: "bleep",
    multiSegmentOutput: "concat",
    task: waveBPlan().task,
    language: "ko",
  } as Parameters<typeof buildWaveBOutputPlan>[0]);
  assert.equal(mixed.jobs.length, 2);
  assert.deepEqual(mixed.jobs[0].videoMaskRanges, [{ start: 1.5, end: 2.5 }]);
  assert.equal(mixed.jobs[1].videoMaskRanges, undefined);
  assert.equal(mixed.jobs[1].audioMaskRanges, undefined);
  assert.equal(mixed.task.kind === "encode" && mixed.task.videoMaskRanges, undefined);
  assert.equal(mixed.task.kind === "encode" && mixed.task.bitrate, "copy");
  assert.equal(mixed.jobs[0].forceReencode, true);
  assert.equal(mixed.jobs[1].forceReencode, undefined);

  const joined = buildWaveBOutputPlan({
    ...base,
    allGroupsOneFile: true,
    editMode: "keep",
    trackTarget: "both",
    videoMaskStyle: "blackout",
    audioMaskStyle: "mute",
    multiSegmentOutput: "concat",
    task: waveBPlan().task,
    language: "ko",
  } as Parameters<typeof buildWaveBOutputPlan>[0]);
  assert.equal(joined.jobs.length, 1);
  assert.equal(joined.jobs[0].mode, "concat");
  assert.deepEqual(joined.jobs[0].videoMaskRanges, [{ start: 1.5, end: 2.5, inputIndex: 0 }]);
  assert.deepEqual(joined.jobs[0].audioMaskRanges, [{ start: 5, end: 6, inputIndex: 1 }]);
  assert.equal(joined.jobs[0].audioMaskStyle, "bleep");

  const gif = buildWaveBOutputPlan({
    items: [a],
    groups: [{ group: 1, items: [a] }],
    groupSettings: base.groupSettings,
    allGroupsOneFile: false,
    editMode: "keep",
    trackTarget: "both",
    videoMaskStyle: "blackout",
    audioMaskStyle: "mute",
    multiSegmentOutput: "concat",
    task: { kind: "gif", fps: 12, width: 720 },
    language: "ko",
  } as Parameters<typeof buildWaveBOutputPlan>[0]);
  assert.equal(gif.task.kind, "gif");
  assert.deepEqual(gif.jobs[0].videoMaskRanges, [{ start: 1.5, end: 2.5 }]);
  assert.equal(gif.jobs[0].videoMaskStyle, "freeze");

  const fullUnedited = waveBPlan({
    editMode: "remove",
    trackTarget: "both",
    item: { segments: [] },
  });
  assert.equal(fullUnedited.blocked, true);
  assert.equal(fullUnedited.jobs.length, 0);
});

test("VideoTimeline undo/redo emits full snapshot including editMode to onSnapshotChange", () => withDom(async (dom, doc) => {
  const root = createRoot(doc.getElementById("root")!);
  const snapshots: TimelineSnapshot[] = [];
  let currentEditMode: "keep" | "remove" = "keep";
  const render = () => React.createElement(VideoTimeline, {
    language: "ko",
    duration: 10,
    segments: [{ id: "s1", start: 1, end: 3 }],
    editMode: currentEditMode,
    trackTarget: "both",
    videoMaskStyle: "blackout",
    audioMaskStyle: "mute",
    activeSegmentId: "s1",
    canExtractThumbnails: false,
    onSnapshotChange: (snapshot) => snapshots.push(snapshot),
  });

  await act(async () => root.render(render()));
  currentEditMode = "remove";
  await act(async () => root.render(render()));
  assert.equal(snapshots.at(-1)?.editMode, "remove");

  const timeline = doc.querySelector('[data-testid="video-timeline-viewport"]')!.parentElement!;
  await act(async () => {
    timeline.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }));
  });
  assert.equal(snapshots.at(-1)?.editMode, "keep");

  await act(async () => {
    timeline.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "y", ctrlKey: true, bubbles: true }));
  });
  assert.equal(snapshots.at(-1)?.editMode, "remove");

  await act(async () => root.unmount());
}));

test("VideoLivePreviewPlayer mounts freeze canvas before entry and captures a real frame", () => withDom(async (dom, doc) => {
  dom.window.HTMLMediaElement.prototype.play = () => Promise.resolve();
  dom.window.HTMLMediaElement.prototype.pause = () => {};
  Object.defineProperty(dom.window.HTMLMediaElement.prototype, "readyState", { configurable: true, value: 4 });
  Object.defineProperty(dom.window.HTMLVideoElement.prototype, "videoWidth", { configurable: true, value: 640 });
  Object.defineProperty(dom.window.HTMLVideoElement.prototype, "videoHeight", { configurable: true, value: 360 });
  const drawnTimes: number[] = [];
  Object.defineProperty(dom.window.HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => ({ drawImage: (source: HTMLVideoElement) => drawnTimes.push(source.currentTime) }),
  });
  const root = createRoot(doc.getElementById("root")!);
  await act(async () => root.render(React.createElement(VideoLivePreviewPlayer, {
    language: "ko",
    videoUrl: "blob:freeze",
    duration: 10,
    segments: [{ id: "r1", start: 1, end: 2 }, { id: "r2", start: 5, end: 6 }],
    editMode: "remove",
    trackTarget: "video",
    videoMaskStyle: "freeze",
    audioMaskStyle: "mute",
    previewEdited: true,
  })));

  const canvas = doc.querySelector('[data-testid="video-preview-freeze-canvas"]');
  assert.equal(canvas === null, false);

  const video = doc.querySelector("video")!;
  const timeUpdate = async (time: number) => {
    await act(async () => {
      video.currentTime = time;
      video.dispatchEvent(new dom.window.Event("timeupdate", { bubbles: true }));
    });
  };

  await timeUpdate(0.5);
  assert.equal(drawnTimes.at(-1), 0.5);
  assert.equal(canvas?.className.includes("hidden"), true);

  await timeUpdate(3.5);
  assert.equal(drawnTimes.at(-1), 3.5, "normal playback must keep updating the latest frame after earlier freeze intervals");

  await timeUpdate(5);
  assert.equal(drawnTimes.at(-1), 3.5, "second freeze interval must display the latest normal frame");
  assert.equal(doc.querySelector('[data-testid="video-preview-mask-overlay"]')?.getAttribute("data-overlay"), "freeze");
  assert.equal(canvas?.className.includes("hidden"), false);
  assert.equal(doc.body.textContent?.includes("직전 프레임 정지"), true);
  assert.equal(doc.body.textContent?.includes("화면 가림"), false);

  await act(async () => root.unmount());
}));

test("VideoTimeline numeric inputs defer clamping until Enter or blur and restore invalid drafts", () => withDom(async (dom, doc) => {
  const root = createRoot(doc.getElementById("root")!);
  const changes: TimelineSegment[][] = [];
  await act(async () => root.render(React.createElement(VideoTimeline, {
    language: "ko",
    duration: 30,
    segments: [{ id: "s1", start: 5, end: 10 }],
    editMode: "keep",
    trackTarget: "both",
    videoMaskStyle: "blackout",
    audioMaskStyle: "mute",
    activeSegmentId: "s1",
    canExtractThumbnails: false,
    onSegmentsChange: (segments) => changes.push(segments),
  })));

  const endInput = doc.querySelector('input[aria-label="끝 (초)"]') as HTMLInputElement;
  assert.equal(endInput === null, false);
  // React DOM loaded before JSDOM globals exist, so its IE-style input polyfill is active.
  (endInput as unknown as { attachEvent: () => void; detachEvent: () => void }).attachEvent = () => {};
  (endInput as unknown as { attachEvent: () => void; detachEvent: () => void }).detachEvent = () => {};
  await act(async () => {
    endInput.dispatchEvent(new dom.window.FocusEvent("focusin", { bubbles: true }));
  });
  const nativeValueSetter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
  const keyDown = async (key: string) => {
    await act(async () => {
      endInput.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key, bubbles: true }));
    });
  };
  const typeValue = async (value: string) => {
    await act(async () => {
      nativeValueSetter.call(endInput, value);
      endInput.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Process", bubbles: true }));
    });
  };

  await typeValue("2");
  assert.equal(endInput.value, "2", "first digit of 25 must not be clamped immediately");
  assert.equal(changes.length, 0);

  await typeValue("25");
  assert.equal(endInput.value, "25");
  await keyDown("Enter");
  assert.equal(changes.at(-1)?.[0].end, 25);
  assert.equal(endInput.value, "25.00");

  await typeValue("abc");
  await keyDown("Enter");
  assert.equal(endInput.value, "25.00");
  assert.equal(changes.at(-1)?.[0].end, 25);

  await typeValue("27");
  await act(async () => {
    endInput.dispatchEvent(new dom.window.FocusEvent("focusout", { bubbles: true }));
  });
  assert.equal(changes.at(-1)?.[0].end, 27);
  assert.equal(endInput.value, "27.00");

  await act(async () => root.unmount());
}));

test("Wave B merged output converts per-file silent video to mute ranges and preserves per-file mask styles", () => {
  const silentFirst = waveBItem({
    id: "silent-1",
    file: new File(["video"], "first.mp4", { type: "video/mp4" }),
    url: "blob:first",
    duration: 8,
    start: 0,
    end: 8,
    segments: [{ id: "s1", start: 0, end: 8 }],
    editMode: "keep",
    trackTarget: "video",
  });
  const normalSecond = waveBItem({
    id: "normal-2",
    file: new File(["video"], "second.mp4", { type: "video/mp4" }),
    url: "blob:second",
    duration: 8,
    start: 0,
    end: 8,
    segments: [{ id: "s2", start: 0, end: 8 }],
    editMode: "keep",
    trackTarget: "both",
  });
  const mergedSilent = buildWaveBOutputPlan({
    items: [silentFirst, normalSecond],
    groups: [{ group: 1, items: [silentFirst, normalSecond] }],
    groupSettings: { 1: { sync: false, outputMode: "concat" } } as Parameters<typeof buildWaveBOutputPlan>[0]["groupSettings"],
    allGroupsOneFile: false,
    editMode: "keep",
    trackTarget: "both",
    videoMaskStyle: "blackout",
    audioMaskStyle: "mute",
    multiSegmentOutput: "concat",
    task: waveBPlan().task,
    language: "ko",
  } as Parameters<typeof buildWaveBOutputPlan>[0]);
  assert.equal(mergedSilent.jobs.length, 1);
  assert.equal(mergedSilent.jobs[0].audioModeOverride, undefined);
  assert.deepEqual(mergedSilent.jobs[0].audioMaskRanges, [{ start: 0, end: 8, inputIndex: 0, fullInput: true }]);
  assert.equal(mergedSilent.jobs[0].audioMaskStyle, "mute");

  const freezeFirst = waveBItem({
    id: "freeze-1",
    duration: 6,
    start: 0,
    end: 6,
    segments: [{ id: "f1", start: 1, end: 2 }],
    editMode: "remove",
    trackTarget: "video",
    videoMaskStyle: "freeze",
  });
  const blackoutSecond = waveBItem({
    id: "blackout-2",
    file: new File(["video"], "b.mp4", { type: "video/mp4" }),
    url: "blob:b",
    duration: 6,
    start: 0,
    end: 6,
    segments: [{ id: "b1", start: 2, end: 3 }],
    editMode: "remove",
    trackTarget: "video",
    videoMaskStyle: "blackout",
  });
  const mergedStyles = buildWaveBOutputPlan({
    items: [freezeFirst, blackoutSecond],
    groups: [{ group: 1, items: [freezeFirst, blackoutSecond] }],
    groupSettings: { 1: { sync: false, outputMode: "concat" } } as Parameters<typeof buildWaveBOutputPlan>[0]["groupSettings"],
    allGroupsOneFile: false,
    editMode: "keep",
    trackTarget: "both",
    videoMaskStyle: "blackout",
    audioMaskStyle: "mute",
    multiSegmentOutput: "concat",
    task: waveBPlan().task,
    language: "ko",
  } as Parameters<typeof buildWaveBOutputPlan>[0]);
  assert.deepEqual(mergedStyles.jobs[0].videoMaskRanges, [
    { start: 1, end: 2, style: "freeze", inputIndex: 0 },
    { start: 2, end: 3, style: "blackout", inputIndex: 1 },
  ]);

  const bleepSecond = waveBItem({
    id: "bleep-2",
    file: new File(["video"], "c.mp4", { type: "video/mp4" }),
    url: "blob:c",
    duration: 6,
    start: 0,
    end: 6,
    segments: [{ id: "c1", start: 2, end: 3 }],
    editMode: "remove",
    trackTarget: "audio",
    audioMaskStyle: "bleep",
  });
  const mergedMixedAudio = buildWaveBOutputPlan({
    items: [silentFirst, bleepSecond],
    groups: [{ group: 1, items: [silentFirst, bleepSecond] }],
    groupSettings: { 1: { sync: false, outputMode: "concat" } } as Parameters<typeof buildWaveBOutputPlan>[0]["groupSettings"],
    allGroupsOneFile: false,
    editMode: "keep",
    trackTarget: "both",
    videoMaskStyle: "blackout",
    audioMaskStyle: "mute",
    multiSegmentOutput: "concat",
    task: waveBPlan().task,
    language: "ko",
  } as Parameters<typeof buildWaveBOutputPlan>[0]);
  assert.deepEqual(mergedMixedAudio.jobs[0].audioMaskRanges, [
    { start: 0, end: 8, style: "mute", inputIndex: 0, fullInput: true },
    { start: 2, end: 3, style: "bleep", inputIndex: 1 },
  ]);
});

test("Wave B merged output keeps masks input-local for non-integer frame durations (4.01s and 1.25s x 12)", () => {
  const lead401 = waveBItem({
    id: "lead-401",
    file: new File(["video"], "lead-401.mp4", { type: "video/mp4" }),
    url: "blob:lead-401",
    duration: 4.01,
    start: 0,
    end: 4.01,
    segments: [{ id: "s0", start: 0, end: 4.01 }],
    editMode: "keep",
    trackTarget: "both",
  });
  const maskedSecond = waveBItem({
    id: "second-freeze",
    file: new File(["video"], "second-freeze.mp4", { type: "video/mp4" }),
    url: "blob:second-freeze",
    duration: 6,
    start: 0,
    end: 6,
    segments: [{ id: "m1", start: 2, end: 3 }],
    editMode: "remove",
    trackTarget: "video",
    videoMaskStyle: "freeze",
  });
  const plan401 = buildWaveBOutputPlan({
    items: [lead401, maskedSecond],
    groups: [{ group: 1, items: [lead401, maskedSecond] }],
    groupSettings: { 1: { sync: false, outputMode: "concat" } } as Parameters<typeof buildWaveBOutputPlan>[0]["groupSettings"],
    allGroupsOneFile: false,
    editMode: "keep",
    trackTarget: "both",
    videoMaskStyle: "blackout",
    audioMaskStyle: "mute",
    multiSegmentOutput: "concat",
    task: waveBPlan().task,
    language: "ko",
  } as Parameters<typeof buildWaveBOutputPlan>[0]);
  assert.deepEqual(plan401.jobs[0].videoMaskRanges, [{ start: 2, end: 3, inputIndex: 1 }]);
  assert.equal(plan401.jobs[0].videoMaskStyle, "freeze");

  const twelveSegments = Array.from({ length: 12 }, (_, index) => ({
    id: `seg-${index}`,
    start: index * 1.5,
    end: index * 1.5 + 1.25,
  }));
  const leadTwelve = waveBItem({
    id: "lead-12",
    file: new File(["video"], "lead-12.mp4", { type: "video/mp4" }),
    url: "blob:lead-12",
    duration: 20,
    start: 0,
    end: 20,
    segments: twelveSegments,
    editMode: "keep",
    trackTarget: "both",
  });
  const silentSecond = waveBItem({
    id: "silent-second",
    file: new File(["video"], "silent-second.mp4", { type: "video/mp4" }),
    url: "blob:silent-second",
    duration: 4,
    start: 0,
    end: 4,
    segments: [{ id: "ss", start: 0, end: 4 }],
    editMode: "keep",
    trackTarget: "video",
  });
  const planTwelveSilent = buildWaveBOutputPlan({
    items: [leadTwelve, silentSecond],
    groups: [{ group: 1, items: [leadTwelve, silentSecond] }],
    groupSettings: { 1: { sync: false, outputMode: "concat" } } as Parameters<typeof buildWaveBOutputPlan>[0]["groupSettings"],
    allGroupsOneFile: false,
    editMode: "keep",
    trackTarget: "both",
    videoMaskStyle: "blackout",
    audioMaskStyle: "mute",
    multiSegmentOutput: "concat",
    task: waveBPlan().task,
    language: "ko",
  } as Parameters<typeof buildWaveBOutputPlan>[0]);
  assert.equal(planTwelveSilent.jobs[0].inputs.length, 13);
  assert.deepEqual(planTwelveSilent.jobs[0].audioMaskRanges, [{ start: 0, end: 4, inputIndex: 12, fullInput: true }]);
  assert.equal(planTwelveSilent.jobs[0].audioMaskStyle, "mute");
});

test("VideoLivePreviewPlayer stops seeking once video.currentTime is within 1ms rounding tolerance", () => withDom(async (dom, doc) => {
  dom.window.HTMLMediaElement.prototype.play = () => Promise.resolve();
  dom.window.HTMLMediaElement.prototype.pause = () => {};
  let storedTime = 0;
  let seekCount = 0;
  Object.defineProperty(dom.window.HTMLMediaElement.prototype, "currentTime", {
    configurable: true,
    get: () => storedTime,
    set: (value: number) => {
      seekCount += 1;
      // Mirror Chrome's microsecond truncation of floating-point seek targets.
      storedTime = Math.floor(value * 1_000_000) / 1_000_000;
    },
  });
  const root = createRoot(doc.getElementById("root")!);
  await act(async () => root.render(React.createElement(VideoLivePreviewPlayer, {
    language: "ko",
    videoUrl: "blob:loop-check",
    duration: 8,
    segments: [{ id: "s1", start: 0.45074746123, end: 4 }],
    editMode: "keep",
    trackTarget: "both",
    videoMaskStyle: "blackout",
    audioMaskStyle: "mute",
    previewEdited: true,
  })));
  const video = doc.querySelector("video")!;
  assert.equal(video === null, false);
  assert.equal(seekCount, 1);
  assert.equal(storedTime, 0.450747);

  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      video.dispatchEvent(new dom.window.Event("timeupdate", { bubbles: true }));
    });
  }
  assert.equal(seekCount, 1, "quantized currentTime within 1ms must not trigger a seek loop");

  await act(async () => root.unmount());
}));
