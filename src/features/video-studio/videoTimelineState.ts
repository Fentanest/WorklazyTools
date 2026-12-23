/**
 * Pure timeline model for the video-studio Phase 1 UI.
 *
 * The structural types intentionally mirror the engine contract added on the
 * parallel engine branch so Wave B can assign them 1:1 without adapters.
 */

export const MIN_TIMELINE_SEGMENT_SECONDS = 0.05;
export const MAX_TIMELINE_HISTORY = 50;
export const DEFAULT_REMOVE_SEGMENT_SECONDS = 2;
export const DEFAULT_SNAP_PIXELS = 6;

export type TimelineEditMode = "keep" | "remove";
export type TimelineTrackTarget = "both" | "audio" | "video";
export type TimelineVideoMaskStyle = "blackout" | "freeze";
export type TimelineAudioMaskStyle = "mute" | "bleep";
export type TimelineMultiSegmentOutput = "concat" | "separate";
export type TimelineSmartBitratePreset = "smart-high" | "smart-standard" | "smart-compact";
export type TimelineBitrateChoice = "copy" | TimelineSmartBitratePreset;

export type TimelineShortcutAction =
  | "toggle-play"
  | "toggle-preview-play"
  | "step-frame-back"
  | "step-frame-forward"
  | "step-sec-back"
  | "step-sec-forward"
  | "set-in"
  | "set-out"
  | "split"
  | "delete-segment"
  | "zoom-in"
  | "zoom-out"
  | "zoom-reset"
  | "undo"
  | "redo";

export interface TimelineSegment {
  id: string;
  start: number;
  end: number;
}

export interface TimelineSnapshot {
  segments: TimelineSegment[];
  editMode: TimelineEditMode;
  trackTarget: TimelineTrackTarget;
  videoMaskStyle: TimelineVideoMaskStyle;
  audioMaskStyle: TimelineAudioMaskStyle;
  activeSegmentId: string | null;
}

export interface TimelineHistory {
  past: TimelineSnapshot[];
  present: TimelineSnapshot;
  future: TimelineSnapshot[];
  canUndo: boolean;
  canRedo: boolean;
}

export interface TimelineShortcutInput {
  key: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  target?: { tagName?: string; isContentEditable?: boolean } | null;
}

export interface LivePreviewInput {
  currentTime: number;
  duration: number;
  segments: readonly TimelineSegment[];
  editMode: TimelineEditMode;
  trackTarget: TimelineTrackTarget;
  videoMaskStyle: TimelineVideoMaskStyle;
  audioMaskStyle: TimelineAudioMaskStyle;
}

export interface LivePreviewResult {
  jumpToTime: number | null;
  endOfPreview: boolean;
  muteAudio: boolean;
  bleepActive: boolean;
  videoOverlay: "none" | "blackout" | "freeze";
  insideActiveRange: boolean;
}

export type SegmentIdFactory = () => string;

function clamp(value: number, min: number, max: number) {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function safeDuration(duration: number) {
  return Number.isFinite(duration) ? Math.max(0, duration) : 0;
}

function cloneSnapshot(snapshot: TimelineSnapshot): TimelineSnapshot {
  return {
    ...snapshot,
    segments: snapshot.segments.map((segment) => ({ ...segment })),
  };
}

function isSameSnapshot(a: TimelineSnapshot, b: TimelineSnapshot) {
  return a.editMode === b.editMode
    && a.trackTarget === b.trackTarget
    && a.videoMaskStyle === b.videoMaskStyle
    && a.audioMaskStyle === b.audioMaskStyle
    && a.activeSegmentId === b.activeSegmentId
    && a.segments.length === b.segments.length
    && a.segments.every((segment, index) => (
      segment.id === b.segments[index].id
      && Math.abs(segment.start - b.segments[index].start) < 1e-6
      && Math.abs(segment.end - b.segments[index].end) < 1e-6
    ));
}

function nextDefaultSegmentId(segments: readonly TimelineSegment[]): string {
  const existing = new Set(segments.map((segment) => segment.id));
  let counter = segments.length + 1;
  while (existing.has(`segment-${counter}`)) counter += 1;
  return `segment-${counter}`;
}

function freeGaps(segments: readonly TimelineSegment[], duration: number): TimelineSegment[] {
  const normalized = normalizeTimelineSegments(segments, duration);
  const gaps: TimelineSegment[] = [];
  let cursor = 0;
  normalized.forEach((segment, index) => {
    if (segment.start - cursor >= MIN_TIMELINE_SEGMENT_SECONDS - 1e-9) {
      gaps.push({ id: `gap-${index}`, start: cursor, end: segment.start });
    }
    cursor = segment.end;
  });
  if (duration - cursor >= MIN_TIMELINE_SEGMENT_SECONDS - 1e-9) {
    gaps.push({ id: `gap-${normalized.length}`, start: cursor, end: duration });
  }
  return gaps;
}

/** Converts a 6px horizontal tolerance into timeline seconds. */
export function snapThresholdSecondsFromPixels(
  viewportWidthPixels: number,
  duration: number,
  zoom = 1,
  snapPixels = DEFAULT_SNAP_PIXELS,
) {
  const width = Math.max(1, viewportWidthPixels);
  const scale = Math.max(0.01, zoom);
  return (snapPixels / width) * (safeDuration(duration) / scale);
}

function snapTime(
  candidate: number,
  snapTargets: readonly number[] | undefined,
  thresholdSeconds: number | undefined,
) {
  if (!snapTargets?.length) return candidate;
  const threshold = thresholdSeconds === undefined
    ? DEFAULT_SNAP_PIXELS / 100
    : Math.max(0, thresholdSeconds);
  let nearest: number | null = null;
  let bestDistance = Infinity;
  for (const target of snapTargets) {
    if (!Number.isFinite(target)) continue;
    const distance = Math.abs(target - candidate);
    if (distance <= threshold && distance < bestDistance) {
      bestDistance = distance;
      nearest = target;
    }
  }
  return nearest === null ? candidate : nearest;
}

/** Clamps to [0, duration], enforces 0.05s minimum, sorts and removes overlaps. */
export function normalizeTimelineSegments(
  segments: readonly TimelineSegment[],
  duration: number,
): TimelineSegment[] {
  const total = safeDuration(duration);
  const minimum = Math.min(MIN_TIMELINE_SEGMENT_SECONDS, total);
  if (minimum <= 0 || !segments.length) return [];

  const sorted = segments
    .map((segment) => ({
      id: segment.id,
      start: clamp(segment.start, 0, total),
      end: clamp(segment.end, 0, total),
    }))
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const result: TimelineSegment[] = [];
  let cursor = 0;
  for (const segment of sorted) {
    let start = Math.max(segment.start, cursor);
    let end = Math.max(start, segment.end);
    if (end > total) end = total;
    if (end - start < minimum - 1e-9) {
      start = Math.max(cursor, Math.min(start, total - minimum));
      end = Math.min(total, start + minimum);
      start = Math.max(cursor, end - minimum);
    }
    if (end - start < minimum - 1e-9 || start < cursor - 1e-9) continue;
    result.push({ id: segment.id, start, end });
    cursor = end;
  }
  return result;
}

/** Adds a segment in the free gap closest to the requested range. */
export function addTimelineSegment(
  segments: readonly TimelineSegment[],
  duration: number,
  start: number,
  end: number,
  idFactory?: SegmentIdFactory,
): TimelineSegment[] {
  const total = safeDuration(duration);
  const gaps = freeGaps(segments, total);
  if (!gaps.length) return normalizeTimelineSegments(segments, total);

  const requestedStart = clamp(Math.min(start, end), 0, total);
  const requestedEnd = clamp(Math.max(start, end), 0, total);
  let bestGap = gaps[0];
  let bestOverlap = -Infinity;
  for (const gap of gaps) {
    const overlap = Math.min(requestedEnd, gap.end) - Math.max(requestedStart, gap.start);
    const distance = Math.abs(gap.start - requestedStart) + Math.abs(gap.end - requestedEnd);
    const score = overlap > 0 ? overlap - distance * 1e-6 : -1e6 - distance;
    if (score > bestOverlap) {
      bestOverlap = score;
      bestGap = gap;
    }
  }

  const minimum = Math.min(MIN_TIMELINE_SEGMENT_SECONDS, bestGap.end - bestGap.start);
  let nextStart = clamp(requestedStart, bestGap.start, bestGap.end - minimum);
  let nextEnd = clamp(requestedEnd, nextStart + minimum, bestGap.end);
  if (nextEnd - nextStart < minimum - 1e-9) {
    nextStart = bestGap.start;
    nextEnd = Math.min(bestGap.end, nextStart + Math.max(MIN_TIMELINE_SEGMENT_SECONDS, requestedEnd - requestedStart));
  }
  if (nextEnd - nextStart < minimum - 1e-9) return normalizeTimelineSegments(segments, total);

  const id = idFactory ? idFactory() : nextDefaultSegmentId(segments);
  return normalizeTimelineSegments(
    [...segments, { id, start: nextStart, end: nextEnd }],
    total,
  );
}

/** Drags one edge with neighbor clamping and optional magnetic snapping. */
export function updateTimelineSegmentEdge(
  segments: readonly TimelineSegment[],
  segmentId: string,
  edge: "start" | "end",
  nextTime: number,
  duration: number,
  snapTargets?: readonly number[],
  snapThresholdSeconds?: number,
): TimelineSegment[] {
  const total = safeDuration(duration);
  const normalized = normalizeTimelineSegments(segments, total);
  const index = normalized.findIndex((segment) => segment.id === segmentId);
  if (index < 0) return normalized;

  const segment = normalized[index];
  const previous = normalized[index - 1];
  const following = normalized[index + 1];
  const minEdge = edge === "start" ? (previous?.end ?? 0) : segment.start + MIN_TIMELINE_SEGMENT_SECONDS;
  const maxEdge = edge === "start" ? segment.end - MIN_TIMELINE_SEGMENT_SECONDS : (following?.start ?? total);

  if (maxEdge < minEdge - 1e-9) return normalized;
  const snapped = snapTime(nextTime, snapTargets, snapThresholdSeconds);
  const time = clamp(snapped, minEdge, maxEdge);
  if (Math.abs(time - segment[edge]) < 1e-6) return normalized;

  return normalized.map((entry, at) => (
    at === index ? { ...entry, [edge]: time } : entry
  ));
}

/** Moves a segment keeping its length, bounded by adjacent segments. */
export function moveTimelineSegment(
  segments: readonly TimelineSegment[],
  segmentId: string,
  deltaSeconds: number,
  duration: number,
): TimelineSegment[] {
  const total = safeDuration(duration);
  const normalized = normalizeTimelineSegments(segments, total);
  const index = normalized.findIndex((segment) => segment.id === segmentId);
  if (index < 0 || !Number.isFinite(deltaSeconds)) return normalized;

  const segment = normalized[index];
  const length = segment.end - segment.start;
  const minStart = normalized[index - 1]?.end ?? 0;
  const maxStart = (normalized[index + 1]?.start ?? total) - length;
  if (maxStart < minStart - 1e-9) return normalized;

  const nextStart = clamp(segment.start + deltaSeconds, minStart, maxStart);
  if (Math.abs(nextStart - segment.start) < 1e-6) return normalized;
  return normalized.map((entry, at) => (
    at === index ? { ...entry, start: nextStart, end: nextStart + length } : entry
  ));
}

/** Splits an interior segment or inserts a 2s removal segment at the playhead. */
export function splitTimelineSegmentAt(
  segments: readonly TimelineSegment[],
  timeSeconds: number,
  duration: number,
  editMode: TimelineEditMode,
  idFactory?: SegmentIdFactory,
): TimelineSegment[] {
  const total = safeDuration(duration);
  const normalized = normalizeTimelineSegments(segments, total);
  const time = clamp(timeSeconds, 0, total);

  const containing = normalized.find((segment) => (
    time > segment.start + MIN_TIMELINE_SEGMENT_SECONDS - 1e-9
    && time < segment.end - MIN_TIMELINE_SEGMENT_SECONDS - 1e-9
  ));
  if (containing) {
    const id = idFactory ? idFactory() : nextDefaultSegmentId(normalized);
    return normalized.flatMap((segment) => (
      segment.id !== containing.id
        ? [segment]
        : [{ ...segment, end: time }, { id, start: time, end: segment.end }]
    ));
  }

  if (editMode !== "remove") return normalized;
  const gaps = freeGaps(normalized, total);
  const gap = gaps.find((entry) => time >= entry.start - 1e-9 && time <= entry.end + 1e-9);
  if (!gap || gap.end - gap.start < MIN_TIMELINE_SEGMENT_SECONDS - 1e-9) return normalized;

  const minimum = Math.min(MIN_TIMELINE_SEGMENT_SECONDS, gap.end - gap.start);
  let nextStart = clamp(time, gap.start, gap.end - minimum);
  let nextEnd = Math.min(gap.end, nextStart + DEFAULT_REMOVE_SEGMENT_SECONDS);
  if (nextEnd - nextStart < minimum - 1e-9) {
    nextStart = gap.end - minimum;
    nextEnd = gap.end;
  }
  const id = idFactory ? idFactory() : nextDefaultSegmentId(normalized);
  return normalizeTimelineSegments(
    [...normalized, { id, start: nextStart, end: nextEnd }],
    total,
  );
}

export function deleteTimelineSegment(
  segments: readonly TimelineSegment[],
  segmentId: string,
): TimelineSegment[] {
  return segments.filter((segment) => segment.id !== segmentId);
}

/** Computes R complement (kept ranges) with fragments shorter than 0.05s removed. */
export function computeTimelineComplement(
  segments: readonly TimelineSegment[],
  duration: number,
): TimelineSegment[] {
  return freeGaps(segments, safeDuration(duration));
}

export function createTimelineHistory(snapshot: TimelineSnapshot): TimelineHistory {
  return {
    past: [],
    present: cloneSnapshot(snapshot),
    future: [],
    canUndo: false,
    canRedo: false,
  };
}

function withHistoryFlags(history: Omit<TimelineHistory, "canUndo" | "canRedo">): TimelineHistory {
  return {
    ...history,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
  };
}

export function pushTimelineHistory(
  history: TimelineHistory,
  next: TimelineSnapshot | Partial<TimelineSnapshot>,
): TimelineHistory {
  const merged: TimelineSnapshot = cloneSnapshot({ ...history.present, ...next });
  if (isSameSnapshot(history.present, merged)) return history;
  return withHistoryFlags({
    past: [...history.past, history.present].slice(-MAX_TIMELINE_HISTORY),
    present: merged,
    future: [],
  });
}

export function undoTimelineHistory(history: TimelineHistory): TimelineHistory {
  if (!history.past.length) return history;
  return withHistoryFlags({
    past: history.past.slice(0, -1),
    present: cloneSnapshot(history.past[history.past.length - 1]),
    future: [history.present, ...history.future].slice(0, MAX_TIMELINE_HISTORY),
  });
}

export function redoTimelineHistory(history: TimelineHistory): TimelineHistory {
  if (!history.future.length) return history;
  return withHistoryFlags({
    past: [...history.past, history.present].slice(-MAX_TIMELINE_HISTORY),
    present: cloneSnapshot(history.future[0]),
    future: history.future.slice(1),
  });
}

/** Updates only the live present during a continuous pointer drag (no undo entry). */
export function replaceTimelinePresent(history: TimelineHistory, next: TimelineSnapshot): TimelineHistory {
  return withHistoryFlags({
    past: history.past,
    present: cloneSnapshot(next),
    future: history.future,
  });
}

/** Records exactly one undo entry for the whole drag when its result differs from the drag start. */
export function commitTimelineDrag(history: TimelineHistory, dragBase: TimelineSnapshot): TimelineHistory {
  if (isSameSnapshot(dragBase, history.present)) return history;
  return withHistoryFlags({
    past: [...history.past, cloneSnapshot(dragBase)].slice(-MAX_TIMELINE_HISTORY),
    present: cloneSnapshot(history.present),
    future: [],
  });
}

export function canUndo(history: TimelineHistory) {
  return history.past.length > 0;
}

export function canRedo(history: TimelineHistory) {
  return history.future.length > 0;
}

function isInsideRanges(time: number, ranges: readonly TimelineSegment[], duration: number) {
  return ranges.some((range) => (
    time >= range.start - 1e-9
    && (time < range.end - 1e-9 || (duration > 0 && Math.abs(time - duration) < 1e-9 && Math.abs(range.end - duration) < 1e-9))
  ));
}

function nextRangeStart(time: number, ranges: readonly TimelineSegment[]) {
  for (const range of ranges) {
    if (range.start > time + 1e-9) return range.start;
  }
  return null;
}

/** Evaluates the 3x2 edit modes at one playback timestamp without encoding. */
export function evaluateLivePreviewAtTime(input: LivePreviewInput): LivePreviewResult {
  const duration = safeDuration(input.duration);
  const time = clamp(input.currentTime, 0, duration);
  const active = normalizeTimelineSegments(input.segments, duration);
  const insideActiveRange = isInsideRanges(time, active, duration);

  const base: LivePreviewResult = {
    jumpToTime: null,
    endOfPreview: false,
    muteAudio: false,
    bleepActive: false,
    videoOverlay: "none",
    insideActiveRange,
  };

  const isJumpMode = input.editMode === "keep" || input.trackTarget === "both";
  const keptRanges = input.editMode === "keep"
    ? active
    : computeTimelineComplement(active, duration);

  if (isJumpMode) {
    const muteAudio = input.editMode === "keep" && input.trackTarget === "video";
    if (!isInsideRanges(time, keptRanges, duration)) {
      const jump = nextRangeStart(time, keptRanges);
      if (jump === null) return { ...base, muteAudio, endOfPreview: true };
      return { ...base, muteAudio, jumpToTime: jump };
    }
    return { ...base, muteAudio };
  }

  if (input.trackTarget === "audio") {
    if (input.editMode === "keep") return base;
    return {
      ...base,
      muteAudio: insideActiveRange,
      bleepActive: insideActiveRange && input.audioMaskStyle === "bleep",
    };
  }

  // video x remove: continuous timeline with visual mask and original audio.
  return {
    ...base,
    videoOverlay: insideActiveRange ? input.videoMaskStyle : "none",
  };
}

function isTypingTarget(target: TimelineShortcutInput["target"]) {
  const tag = target?.tagName?.toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable === true;
}

/** Maps keyboard events to timeline actions, never interfering with form or button activation. */
export function resolveTimelineShortcutAction(input: TimelineShortcutInput): TimelineShortcutAction | null {
  const targetTag = input.target?.tagName?.toUpperCase();
  if (isTypingTarget(input.target)) return null;
  if ((targetTag === "BUTTON" || targetTag === "A") && (input.key === "Enter" || input.key === " " || input.key === "Spacebar" || input.key === "Space")) {
    return null;
  }

  const key = input.key;
  const lower = key.length === 1 ? key.toLowerCase() : key;
  const modifier = input.ctrlKey || input.metaKey;

  if (modifier) {
    if (input.altKey) return null;
    if (lower === "z") return input.shiftKey ? "redo" : "undo";
    if (lower === "y") return "redo";
    return null;
  }
  if (input.altKey) return null;

  if (key === " " || key === "Spacebar" || key === "Space") {
    return input.shiftKey ? "toggle-preview-play" : "toggle-play";
  }
  if (key === "ArrowLeft") return input.shiftKey ? "step-sec-back" : "step-frame-back";
  if (key === "ArrowRight") return input.shiftKey ? "step-sec-forward" : "step-frame-forward";
  if (lower === "i" || key === "[") return "set-in";
  if (lower === "o" || key === "]") return "set-out";
  if (lower === "s") return "split";
  if (key === "Delete" || key === "Backspace") return "delete-segment";
  if (key === "+" || key === "=") return "zoom-in";
  if (key === "-" || key === "_") return "zoom-out";
  if (key === "0") return "zoom-reset";
  return null;
}

export const SMART_BITRATE_BASE_MBPS: Record<TimelineSmartBitratePreset, number> = {
  "smart-high": 10,
  "smart-standard": 6,
  "smart-compact": 3,
};

/** Resolution/FPS proportional estimate anchored at 1080p30 = 10/6/3 Mbps. */
export function estimateSmartBitrateMbps(
  preset: TimelineSmartBitratePreset,
  width = 1920,
  height = 1080,
  frameRate = 30,
) {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 1920;
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 1080;
  const safeFps = Number.isFinite(frameRate) && frameRate > 0 ? frameRate : 30;
  const pixelRatio = (safeWidth * safeHeight) / (1920 * 1080);
  const fpsRatio = safeFps / 30;
  const scale = clamp(pixelRatio * fpsRatio, 0.25, 4);
  return Math.round(SMART_BITRATE_BASE_MBPS[preset] * scale * 100) / 100;
}

/** Estimated output bytes including a 1.1x container/muxing margin. */
export function estimateSmartBitrateBytes(
  preset: TimelineSmartBitratePreset,
  duration: number,
  width = 1920,
  height = 1080,
  frameRate = 30,
) {
  return Math.round((estimateSmartBitrateMbps(preset, width, height, frameRate) * 1_000_000 / 8) * safeDuration(duration) * 1.1);
}

export function estimateSmartBitrate(
  preset: TimelineSmartBitratePreset,
  options: { duration?: number; width?: number; height?: number; frameRate?: number } = {},
) {
  const bitrateMbps = estimateSmartBitrateMbps(preset, options.width, options.height, options.frameRate);
  return {
    bitrateMbps,
    estimatedBytes: estimateSmartBitrateBytes(preset, options.duration ?? 0, options.width, options.height, options.frameRate),
  };
}
