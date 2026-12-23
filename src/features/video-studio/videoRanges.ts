import type {
  VideoEditMode,
  VideoGroupId,
  VideoItem,
  VideoSegment,
  VideoTimeRange,
  VideoTrackTarget,
} from "./types";

export const MIN_VIDEO_RANGE_SECONDS = 0.05;

export interface VideoRangeApplicationSummary {
  appliedGroups: number;
  appliedItems: number;
  shortenedItems: number;
  skippedShortItems: number;
  unmatchedSlots: number;
}

export function clampVideoRange(start: number, end: number, duration: number) {
  const safeDuration = Number.isFinite(duration) ? Math.max(0, duration) : 0;
  const minimumLength = Math.min(MIN_VIDEO_RANGE_SECONDS, safeDuration);
  let nextStart = Math.min(safeDuration, Math.max(0, Number.isFinite(start) ? start : 0));
  let nextEnd = Math.min(safeDuration, Math.max(0, Number.isFinite(end) ? end : safeDuration));

  if (nextEnd - nextStart < minimumLength) {
    if (nextEnd >= minimumLength) nextStart = nextEnd - minimumLength;
    else {
      nextStart = 0;
      nextEnd = minimumLength;
    }
  }

  return { start: nextStart, end: nextEnd };
}

export function applyVideoRangeToGroup(items: VideoItem[], source: VideoItem) {
  return items.map((item) => {
    if (item.group !== source.group) return item;
    if (item.id !== source.id && item.duration <= source.start) return item;
    const range = clampVideoRange(source.start, source.end, item.duration);
    if (isRangeSynced(item, range)) return item;
    return { ...item, ...range, segments: [{ id: item.segments?.[0]?.id ?? "segment-default", start: range.start, end: range.end }] };
  });
}

function isRangeSynced(item: VideoItem, range: VideoTimeRange) {
  return item.start === range.start
    && item.end === range.end
    && (!item.segments || (item.segments.length === 1 && item.segments[0].start === range.start && item.segments[0].end === range.end));
}

export function applyGroupRangesByPosition(
  items: VideoItem[],
  sourceGroup: VideoGroupId,
  requestedTargetGroups: VideoGroupId[],
) {
  const sourceItems = items.filter((item) => item.group === sourceGroup);
  const targetGroups = Array.from(new Set(requestedTargetGroups.filter((group) => group !== sourceGroup)));
  const targetSet = new Set(targetGroups);
  const positions = new Map<string, number>();
  const counts = new Map<VideoGroupId, number>();

  items.forEach((item) => {
    const position = counts.get(item.group) ?? 0;
    positions.set(item.id, position);
    counts.set(item.group, position + 1);
  });

  let appliedItems = 0;
  let shortenedItems = 0;
  let skippedShortItems = 0;
  const groupsWithApplications = new Set<VideoGroupId>();
  const nextItems = items.map((item) => {
    if (!targetSet.has(item.group)) return item;
    const source = sourceItems[positions.get(item.id) ?? -1];
    if (!source) return item;
    if (item.duration <= source.start) {
      skippedShortItems += 1;
      return item;
    }
    const range = clampVideoRange(source.start, source.end, item.duration);
    appliedItems += 1;
    groupsWithApplications.add(item.group);
    if (range.end < source.end) shortenedItems += 1;
    if (isRangeSynced(item, range)) return item;
    return { ...item, ...range, segments: [{ id: item.segments?.[0]?.id ?? "segment-default", start: range.start, end: range.end }] };
  });

  const unmatchedSlots = targetGroups.reduce((total, group) => (
    total + Math.abs(sourceItems.length - (counts.get(group) ?? 0))
  ), 0);

  return {
    items: nextItems,
    summary: {
      appliedGroups: groupsWithApplications.size,
      appliedItems,
      shortenedItems,
      skippedShortItems,
      unmatchedSlots,
    } satisfies VideoRangeApplicationSummary,
  };
}

export interface QuantizedVideoRange extends VideoTimeRange {
  quantizedEnd: number;
  quantizedDuration: number;
  frameCount: number;
  startFrameIndex: number;
  outputStartMicroseconds: number;
  outputEndMicroseconds: number;
}

export type EffectiveVideoEditRanges =
  | { kind: "cut"; ranges: VideoTimeRange[]; blocked: boolean }
  | { kind: "audio-extract"; ranges: VideoTimeRange[]; blocked: boolean }
  | { kind: "audio-mask"; ranges: VideoTimeRange[]; maskRanges: VideoTimeRange[]; blocked: boolean }
  | { kind: "silent-video-cut"; ranges: VideoTimeRange[]; blocked: boolean }
  | { kind: "video-mask"; ranges: VideoTimeRange[]; maskRanges: VideoTimeRange[]; blocked: boolean };

export function normalizeVideoSegments(
  segments: readonly VideoSegment[] | undefined,
  duration: number,
  fallbackStart?: number,
  fallbackEnd?: number,
): VideoSegment[] {
  const safeDuration = Number.isFinite(duration) ? Math.max(0, duration) : 0;
  if (safeDuration <= 0) return [];
  const cleaned: VideoSegment[] = [];
  for (const [index, segment] of (segments ?? []).entries()) {
    const start = clampToDuration(segment.start, safeDuration);
    const end = clampToDuration(segment.end, safeDuration);
    if (end - start < Math.min(MIN_VIDEO_RANGE_SECONDS, safeDuration) - 1e-9) continue;
    cleaned.push({ id: segment.id || `segment-${index}`, start, end });
  }
  cleaned.sort((left, right) => left.start - right.start || left.end - right.end);
  const merged: VideoSegment[] = [];
  for (const segment of cleaned) {
    const last = merged[merged.length - 1];
    if (last && segment.start < last.end - 1e-9) {
      last.end = Math.max(last.end, segment.end);
      continue;
    }
    merged.push({ ...segment });
  }
  if (merged.length || fallbackStart === undefined || fallbackEnd === undefined) return merged;
  const fallback = clampVideoRange(fallbackStart, fallbackEnd, safeDuration);
  if (fallback.end <= fallback.start) return [];
  return [{ id: "segment-default", start: fallback.start, end: fallback.end }];
}

export function normalizeEditableSegments(segments: readonly VideoSegment[] | undefined, duration: number): VideoSegment[] {
  return normalizeVideoSegments(segments, duration);
}

export function ensureDefaultSegment(segments: readonly VideoSegment[] | undefined, duration: number): VideoSegment[] {
  return normalizeVideoSegments(segments, duration, 0, duration);
}

export function computeComplementSegments(segments: readonly VideoTimeRange[], duration: number): VideoTimeRange[] {
  const safeDuration = Number.isFinite(duration) ? Math.max(0, duration) : 0;
  if (safeDuration <= 0) return [];
  const normalized = normalizeTimeRanges(segments, safeDuration);
  const complement: VideoTimeRange[] = [];
  let cursor = 0;
  for (const range of normalized) {
    if (range.start - cursor >= MIN_VIDEO_RANGE_SECONDS - 1e-9) {
      complement.push({ start: cursor, end: range.start });
    }
    cursor = Math.max(cursor, range.end);
  }
  if (safeDuration - cursor >= MIN_VIDEO_RANGE_SECONDS - 1e-9) {
    complement.push({ start: cursor, end: safeDuration });
  }
  return complement;
}

export function resolveEffectiveEditRanges(
  segments: readonly VideoTimeRange[],
  duration: number,
  editMode: VideoEditMode,
  trackTarget: VideoTrackTarget,
): EffectiveVideoEditRanges {
  const safeDuration = Number.isFinite(duration) ? Math.max(0, duration) : 0;
  const ranges = normalizeTimeRanges(segments, safeDuration);
  const fullRange: VideoTimeRange[] = safeDuration > 0 ? [{ start: 0, end: safeDuration }] : [];
  if (trackTarget === "both") {
    if (editMode === "remove") {
      const complement = computeComplementSegments(ranges, safeDuration);
      return { kind: "cut", ranges: complement, blocked: complement.length === 0 };
    }
    return { kind: "cut", ranges, blocked: ranges.length === 0 };
  }
  if (trackTarget === "audio") {
    if (editMode === "remove") {
      return {
        kind: "audio-mask",
        ranges: fullRange,
        maskRanges: ranges,
        blocked: ranges.length === 0 || safeDuration <= 0,
      };
    }
    return { kind: "audio-extract", ranges, blocked: ranges.length === 0 };
  }
  if (editMode === "remove") {
    return {
      kind: "video-mask",
      ranges: fullRange,
      maskRanges: ranges,
      blocked: ranges.length === 0 || safeDuration <= 0,
    };
  }
  return { kind: "silent-video-cut", ranges, blocked: ranges.length === 0 };
}

export function quantizeRangesToFrameGrid(
  ranges: readonly Pick<VideoTimeRange, "start" | "end">[],
  frameRate: number,
): QuantizedVideoRange[] {
  if (!Number.isFinite(frameRate) || frameRate <= 0) return [];
  const quantized: QuantizedVideoRange[] = [];
  let cumulativeFrames = 0;
  for (const range of ranges) {
    const start = Number.isFinite(range.start) ? Math.max(0, range.start) : 0;
    const end = Number.isFinite(range.end) ? Math.max(start, range.end) : start;
    const frameCount = Math.max(1, Math.round((end - start) * frameRate));
    const quantizedDuration = frameCount / frameRate;
    const quantizedEnd = start + quantizedDuration;
    const startFrameIndex = cumulativeFrames;
    const outputStartMicroseconds = Math.round(startFrameIndex * 1_000_000 / frameRate);
    const outputEndMicroseconds = Math.round((startFrameIndex + frameCount) * 1_000_000 / frameRate);
    quantized.push({
      start,
      end,
      quantizedEnd,
      quantizedDuration,
      frameCount,
      startFrameIndex,
      outputStartMicroseconds,
      outputEndMicroseconds,
    });
    cumulativeFrames += frameCount;
  }
  return quantized;
}

export function findNearestPrecedingKeyframe(keyframes: readonly number[] | undefined, timeSeconds: number): number | undefined {
  if (!keyframes?.length) return undefined;
  const sorted = keyframes.filter((value) => Number.isFinite(value)).sort((left, right) => left - right);
  if (!sorted.length) return undefined;
  let preceding: number | undefined;
  for (const keyframe of sorted) {
    if (keyframe <= timeSeconds + 1e-6) preceding = keyframe;
    else break;
  }
  return preceding ?? sorted[0];
}

export function findTimeRange<T extends VideoTimeRange>(ranges: readonly T[], timeSeconds: number): T | undefined {
  return ranges.find((range) => timeSeconds >= range.start - 1e-9 && timeSeconds < range.end - 1e-9);
}

export function isTimeWithinRanges(ranges: readonly VideoTimeRange[], timeSeconds: number) {
  return findTimeRange(ranges, timeSeconds) !== undefined;
}

export interface ResolvedMaskRange<Style extends string> extends VideoTimeRange {
  style: Style;
}

export interface InputScopedMaskRange<Style extends string> extends VideoTimeRange {
  style?: Style;
  inputIndex?: number;
  fullInput?: boolean;
}

/**
 * Resolves mask ranges into input-local coordinates [0, inputDurationSeconds] for a single input segment.
 * Ranges with inputIndex apply only to that input (preserving exact frame-grid alignment across concat);
 * ranges without inputIndex are treated as global output-timeline seconds and shifted by globalCoordinateOffsetSeconds.
 */
export function resolveMaskRangesForInput<Style extends string>(
  ranges: readonly InputScopedMaskRange<Style>[] | undefined,
  defaultStyle: Style,
  inputIndex: number,
  inputDurationSeconds: number,
  globalCoordinateOffsetSeconds: number,
): ResolvedMaskRange<Style>[] {
  if (!ranges?.length || !(inputDurationSeconds > 0)) return [];
  const resolved: ResolvedMaskRange<Style>[] = [];
  for (const range of ranges) {
    const style = range.style ?? defaultStyle;
    if (range.inputIndex !== undefined) {
      if (range.inputIndex !== inputIndex) continue;
      if (range.fullInput) {
        resolved.push({ start: 0, end: inputDurationSeconds, style });
        continue;
      }
      const start = Math.max(0, Math.min(inputDurationSeconds, Number.isFinite(range.start) ? range.start : 0));
      const end = Math.max(start, Math.min(inputDurationSeconds, Number.isFinite(range.end) ? range.end : 0));
      if (end - start > 1e-9) resolved.push({ start, end, style });
      continue;
    }
    const start = Math.max(0, Math.min(inputDurationSeconds, (Number.isFinite(range.start) ? range.start : 0) - globalCoordinateOffsetSeconds));
    const end = Math.max(start, Math.min(inputDurationSeconds, (Number.isFinite(range.end) ? range.end : 0) - globalCoordinateOffsetSeconds));
    if (end - start > 1e-9) resolved.push({ start, end, style });
  }
  return resolved;
}

/**
 * Resolves mask ranges onto the concrete output timeline built from the encoder's actual per-input segment durations.
 */
export function resolveMaskRangesToOutputTimeline<Style extends string>(
  ranges: readonly InputScopedMaskRange<Style>[] | undefined,
  defaultStyle: Style,
  segmentDurations: readonly number[],
): ResolvedMaskRange<Style>[] {
  if (!ranges?.length || !segmentDurations.length) return [];
  const segments: Array<{ start: number; end: number; duration: number }> = [];
  let cursor = 0;
  for (const rawDuration of segmentDurations) {
    const duration = Number.isFinite(rawDuration) ? Math.max(0, rawDuration) : 0;
    segments.push({ start: cursor, end: cursor + duration, duration });
    cursor += duration;
  }
  const totalDuration = cursor;
  if (!(totalDuration > 0)) return [];
  const resolved: ResolvedMaskRange<Style>[] = [];
  for (const range of ranges) {
    const style = range.style ?? defaultStyle;
    if (range.inputIndex !== undefined) {
      const segment = segments[range.inputIndex];
      if (!segment || !(segment.duration > 0)) continue;
      if (range.fullInput) {
        resolved.push({ start: segment.start, end: segment.end, style });
        continue;
      }
      const localStart = Math.max(0, Math.min(segment.duration, Number.isFinite(range.start) ? range.start : 0));
      const localEnd = Math.max(localStart, Math.min(segment.duration, Number.isFinite(range.end) ? range.end : 0));
      if (localEnd - localStart > 1e-9) {
        resolved.push({ start: segment.start + localStart, end: segment.start + localEnd, style });
      }
      continue;
    }
    const start = Math.max(0, Math.min(totalDuration, Number.isFinite(range.start) ? range.start : 0));
    const end = Math.max(start, Math.min(totalDuration, Number.isFinite(range.end) ? range.end : 0));
    if (end - start > 1e-9) resolved.push({ start, end, style });
  }
  return resolved;
}

function clampToDuration(value: number, duration: number) {
  return Math.min(duration, Math.max(0, Number.isFinite(value) ? value : 0));
}

function normalizeTimeRanges(ranges: readonly VideoTimeRange[], duration: number): VideoTimeRange[] {
  if (duration <= 0) return [];
  const minimumLength = Math.min(MIN_VIDEO_RANGE_SECONDS, duration);
  const cleaned = ranges
    .map((range) => ({
      start: clampToDuration(range.start, duration),
      end: clampToDuration(range.end, duration),
    }))
    .filter((range) => range.end - range.start >= minimumLength - 1e-9)
    .sort((left, right) => left.start - right.start || left.end - right.end);
  const merged: VideoTimeRange[] = [];
  for (const range of cleaned) {
    if (range.end <= range.start) continue;
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end + 1e-9) {
      last.end = Math.max(last.end, range.end);
      continue;
    }
    merged.push({ ...range });
  }
  return merged;
}
