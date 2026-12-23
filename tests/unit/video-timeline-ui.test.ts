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
} from "../../src/features/video-studio/videoTimelineState.ts";

// Node's --experimental-strip-types does not load TSX or extensionless imports;
// compile only the TSX component modules for this JSDOM+React suite in memory.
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
    if (url.endsWith(".tsx")) {
      const output = ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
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

test("estimateSmartBitrateMbps scales from 1080p30 baseline 10/6/3 Mbps", () => {
  assert.equal(estimateSmartBitrateMbps("smart-high"), 10);
  assert.equal(estimateSmartBitrateMbps("smart-standard"), 6);
  assert.equal(estimateSmartBitrateMbps("smart-compact"), 3);
  assert.equal(estimateSmartBitrateMbps("smart-standard", 1280, 720, 30), 2.67);
  assert.equal(estimateSmartBitrateMbps("smart-standard", 1920, 1080, 60), 12);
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
