import { type PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { featureMessage } from "../../i18n/featureMessages";
import type { AppLanguage } from "../../i18n/languages";
import { cn } from "../../lib/utils";
import {
  addTimelineSegment,
  commitTimelineDrag,
  computeTimelineComplement,
  createTimelineHistory,
  DEFAULT_SNAP_PIXELS,
  deleteTimelineSegment,
  moveTimelineSegment,
  normalizeTimelineSegments,
  pushTimelineHistory,
  redoTimelineHistory,
  replaceTimelinePresent,
  resolveTimelineShortcutAction,
  snapThresholdSecondsFromPixels,
  splitTimelineSegmentAt,
  undoTimelineHistory,
  updateTimelineSegmentEdge,
  type TimelineAudioMaskStyle,
  type TimelineEditMode,
  type TimelineSegment,
  type TimelineShortcutAction,
  type TimelineSnapshot,
  type TimelineTrackTarget,
  type TimelineVideoMaskStyle,
} from "./videoTimelineState";

const ZOOM_LEVELS = [1, 2, 4, 8, 16];
const MIN_TOUCH = "min-h-[44px] min-w-[44px]";

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function formatTime(seconds: number) {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const minutes = Math.floor(safe / 60);
  const rest = safe - minutes * 60;
  return `${String(minutes).padStart(2, "0")}:${rest.toFixed(2).padStart(5, "0")}`;
}

export interface VideoTimelineProps {
  language: AppLanguage;
  duration: number;
  segments: readonly TimelineSegment[];
  editMode: TimelineEditMode;
  trackTarget: TimelineTrackTarget;
  videoMaskStyle: TimelineVideoMaskStyle;
  audioMaskStyle: TimelineAudioMaskStyle;
  activeSegmentId?: string | null;
  currentTime?: number;
  keyframes?: readonly number[];
  videoUrl?: string | null;
  canExtractThumbnails?: boolean;
  frameRate?: number;
  showKeyframeSnapNotice?: boolean;
  keyframeSnapNoticeTime?: number;
  zoom?: number;
  canUndo?: boolean;
  canRedo?: boolean;
  onSegmentsChange?: (segments: TimelineSegment[], activeSegmentId: string | null) => void;
  onSnapshotChange?: (snapshot: TimelineSnapshot) => void;
  onSeek?: (time: number) => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onSnapToKeyframe?: (time: number) => void;
  onShortcutAction?: (action: TimelineShortcutAction) => void;
}

export function VideoTimeline({
  language,
  duration,
  segments,
  editMode,
  trackTarget,
  videoMaskStyle,
  audioMaskStyle,
  activeSegmentId = null,
  currentTime = 0,
  keyframes = [],
  videoUrl = null,
  canExtractThumbnails = true,
  frameRate,
  showKeyframeSnapNotice = false,
  keyframeSnapNoticeTime,
  zoom: controlledZoom,
  canUndo: externalCanUndo,
  canRedo: externalCanRedo,
  onSegmentsChange,
  onSnapshotChange,
  onSeek,
  onUndo,
  onRedo,
  onSnapToKeyframe,
  onShortcutAction,
}: VideoTimelineProps) {
  const msg = (key: string, values?: Record<string, unknown>) => featureMessage(language, `video.messages.VideoTimeline.${key}`, values);

  const totalDuration = Number.isFinite(duration) ? Math.max(0, duration) : 0;
  const initialSnapshot = useMemo<TimelineSnapshot>(() => ({
    segments: normalizeTimelineSegments(segments, totalDuration),
    editMode,
    trackTarget,
    videoMaskStyle,
    audioMaskStyle,
    activeSegmentId,
  }), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [history, setHistory] = useState(() => createTimelineHistory(initialSnapshot));
  const [zoom, setZoom] = useState(() => clamp(controlledZoom ?? 1, 1, 16));
  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const [dragPreview, setDragPreview] = useState<{ start: number; end: number } | null>(null);
  const [startDraft, setStartDraft] = useState("");
  const [endDraft, setEndDraft] = useState("");

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const filmstripCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const draggingRef = useRef(false);
  const lastEmittedSegmentsRef = useRef<string | null>(null);
  const lastEmittedSnapshotRef = useRef<string | null>(null);
  const lastPropsSignatureRef = useRef<string | null>(null);

  const present = history.present;
  const displayedTime = scrubTime ?? currentTime;

  useEffect(() => {
    if (controlledZoom !== undefined) setZoom(clamp(controlledZoom, 1, 16));
  }, [controlledZoom]);

  useEffect(() => {
    const normalized = normalizeTimelineSegments(segments, totalDuration);
    const signature = JSON.stringify({
      segments: normalized,
      editMode,
      trackTarget,
      videoMaskStyle,
      audioMaskStyle,
      activeSegmentId,
    });
    if (lastPropsSignatureRef.current === signature) return;
    lastPropsSignatureRef.current = signature;
    const externalSnapshot: TimelineSnapshot = {
      segments: normalized,
      editMode,
      trackTarget,
      videoMaskStyle,
      audioMaskStyle,
      activeSegmentId,
    };
    setHistory((current) => draggingRef.current
      ? replaceTimelinePresent(current, externalSnapshot)
      : pushTimelineHistory(current, externalSnapshot));
  }, [segments, totalDuration, editMode, trackTarget, videoMaskStyle, audioMaskStyle, activeSegmentId]);

  useEffect(() => {
    const fullSignature = JSON.stringify({
      segments: present.segments,
      editMode: present.editMode,
      trackTarget: present.trackTarget,
      videoMaskStyle: present.videoMaskStyle,
      audioMaskStyle: present.audioMaskStyle,
      activeSegmentId: present.activeSegmentId,
    });
    const segmentsSignature = JSON.stringify({ segments: present.segments, activeSegmentId: present.activeSegmentId });
    if (lastEmittedSnapshotRef.current === null) {
      lastEmittedSnapshotRef.current = fullSignature;
      lastEmittedSegmentsRef.current = segmentsSignature;
      return;
    }
    if (lastEmittedSnapshotRef.current !== fullSignature) {
      // Update the props signature first so the parent's echo cannot push a duplicate history entry and wipe Redo.
      lastEmittedSnapshotRef.current = fullSignature;
      lastPropsSignatureRef.current = fullSignature;
      onSnapshotChange?.(present);
    }
    if (lastEmittedSegmentsRef.current !== segmentsSignature) {
      lastEmittedSegmentsRef.current = segmentsSignature;
      onSegmentsChange?.(present.segments, present.activeSegmentId);
    }
  }, [present, onSnapshotChange, onSegmentsChange]);

  // Low-memory filmstrip: at most 12 frames drawn on one 1280x64 canvas.
  useEffect(() => {
    const canvas = filmstripCanvasRef.current;
    if (!canvas || !videoUrl || canExtractThumbnails === false || typeof document === "undefined") return;
    let cancelled = false;
    const hidden = document.createElement("video");
    hidden.preload = "metadata";
    hidden.muted = true;
    hidden.playsInline = true;
    const frameCount = 12;
    let frameIndex = 0;

    const seekNext = () => {
      if (cancelled || frameIndex >= frameCount || !(hidden.duration > 0)) return;
      hidden.currentTime = Math.min(((frameIndex + 0.5) / frameCount) * hidden.duration, Math.max(0, hidden.duration - 0.001));
    };
    const onLoadedMetadata = () => {
      if (cancelled) return;
      const context = canvas.getContext?.("2d");
      if (!context) return;
      canvas.width = 1280;
      canvas.height = 64;
      seekNext();
    };
    const onSeeked = () => {
      if (cancelled) return;
      const context = canvas.getContext?.("2d");
      if (context && hidden.videoWidth > 0) {
        const slotWidth = canvas.width / frameCount;
        context.drawImage(hidden, frameIndex * slotWidth, 0, slotWidth, canvas.height);
      }
      frameIndex += 1;
      seekNext();
    };
    hidden.addEventListener("loadedmetadata", onLoadedMetadata);
    hidden.addEventListener("seeked", onSeeked);
    hidden.src = videoUrl;
    hidden.load?.();
    return () => {
      cancelled = true;
      hidden.removeEventListener("loadedmetadata", onLoadedMetadata);
      hidden.removeEventListener("seeked", onSeeked);
      hidden.removeAttribute("src");
      hidden.load?.();
    };
  }, [videoUrl, canExtractThumbnails]);

  const timeFromClientX = (clientX: number) => {
    const viewport = viewportRef.current;
    if (!viewport || totalDuration <= 0) return 0;
    const rect = viewport.getBoundingClientRect();
    const contentWidth = Math.max(1, (rect.width > 0 ? rect.width : viewport.clientWidth || 800) * zoom);
    const offset = clientX - rect.left + viewport.scrollLeft;
    return clamp(offset / contentWidth, 0, 1) * totalDuration;
  };

  const snapTargetsFor = (shiftKey: boolean) => shiftKey
    ? []
    : [displayedTime, ...keyframes].filter((value) => Number.isFinite(value));

  const snapThreshold = (shiftKey: boolean) => shiftKey
    ? 0
    : snapThresholdSecondsFromPixels(viewportRef.current?.clientWidth ?? 800, totalDuration, zoom, DEFAULT_SNAP_PIXELS);

  const commit = (updater: (snapshot: TimelineSnapshot) => TimelineSnapshot) => {
    setHistory((current) => pushTimelineHistory(current, updater(current.present)));
  };

  const preview = (updater: (snapshot: TimelineSnapshot) => TimelineSnapshot) => {
    setHistory((current) => replaceTimelinePresent(current, updater(current.present)));
  };

  const startScrub = (event: ReactPointerEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch {}
    const time = timeFromClientX(event.clientX);
    setScrubTime(time);
    onSeek?.(time);
    const onMove = (moveEvent: PointerEvent) => {
      const next = timeFromClientX(moveEvent.clientX);
      setScrubTime(next);
      onSeek?.(next);
    };
    const onUp = () => {
      setScrubTime(null);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const startEdgeDrag = (event: ReactPointerEvent<HTMLElement>, segmentId: string, edge: "start" | "end") => {
    event.preventDefault();
    event.stopPropagation();
    try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch {}
    const initial = present.segments.find((segment) => segment.id === segmentId);
    if (!initial) return;
    const dragBase = present;
    const initialSegments = present.segments.map((segment) => ({ ...segment }));
    const startX = event.clientX;
    const initialTime = initial[edge];
    const targets = snapTargetsFor(event.shiftKey);
    const threshold = snapThreshold(event.shiftKey);
    draggingRef.current = true;
    preview((snapshot) => ({ ...snapshot, activeSegmentId: segmentId }));

    const onMove = (moveEvent: PointerEvent) => {
      const viewport = viewportRef.current;
      const width = viewport ? (viewport.clientWidth || 800) * zoom : 800 * zoom;
      const pixelsPerSecond = width / Math.max(totalDuration, 0.001);
      const nextTime = initialTime + (moveEvent.clientX - startX) / pixelsPerSecond;
      preview((snapshot) => ({
        ...snapshot,
        segments: updateTimelineSegmentEdge(
          initialSegments,
          segmentId,
          edge,
          nextTime,
          totalDuration,
          targets,
          threshold,
        ),
      }));
    };
    const onUp = () => {
      draggingRef.current = false;
      setHistory((current) => commitTimelineDrag(current, dragBase));
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const startBodyDrag = (event: ReactPointerEvent<HTMLElement>, segmentId: string) => {
    event.stopPropagation();
    try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch {}
    const dragBase = present;
    const initialSegments = present.segments.map((segment) => ({ ...segment }));
    const startX = event.clientX;
    let moved = false;
    draggingRef.current = true;
    preview((snapshot) => ({ ...snapshot, activeSegmentId: segmentId }));

    const onMove = (moveEvent: PointerEvent) => {
      const viewport = viewportRef.current;
      const width = viewport ? (viewport.clientWidth || 800) * zoom : 800 * zoom;
      const pixelsPerSecond = width / Math.max(totalDuration, 0.001);
      const delta = (moveEvent.clientX - startX) / pixelsPerSecond;
      if (!moved && Math.abs(moveEvent.clientX - startX) < 3) return;
      moved = true;
      preview((snapshot) => ({
        ...snapshot,
        segments: moveTimelineSegment(initialSegments, segmentId, delta, totalDuration),
      }));
    };
    const onUp = () => {
      draggingRef.current = false;
      setHistory((current) => commitTimelineDrag(current, dragBase));
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const startEmptyTrackDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch {}
    const startTime = timeFromClientX(event.clientX);
    setDragPreview({ start: startTime, end: startTime });
    const onMove = (moveEvent: PointerEvent) => {
      setDragPreview({ start: startTime, end: timeFromClientX(moveEvent.clientX) });
    };
    const onUp = (upEvent: PointerEvent) => {
      const endTime = timeFromClientX(upEvent.clientX);
      setDragPreview(null);
      if (Math.abs(endTime - startTime) >= 0.05) {
        let createdId: string | null = null;
        commit((snapshot) => {
          const next = addTimelineSegment(
            snapshot.segments,
            totalDuration,
            startTime,
            endTime,
            () => `segment-${Date.now()}-${Math.round(startTime * 1000)}`,
          );
          createdId = next.find((segment) => !snapshot.segments.some((old) => old.id === segment.id))?.id ?? null;
          return { ...snapshot, segments: next, activeSegmentId: createdId ?? snapshot.activeSegmentId };
        });
      }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const activeSegment = present.segments.find((segment) => segment.id === present.activeSegmentId) ?? null;

  useEffect(() => {
    setStartDraft(activeSegment ? activeSegment.start.toFixed(2) : "");
    setEndDraft(activeSegment ? activeSegment.end.toFixed(2) : "");
  }, [activeSegment?.id, activeSegment?.start, activeSegment?.end]);

  const commitDraft = (edge: "start" | "end", draft: string) => {
    if (!activeSegment) return;
    const parsed = draft.trim() === "" ? Number.NaN : Number(draft);
    if (!Number.isFinite(parsed)) {
      setStartDraft(activeSegment.start.toFixed(2));
      setEndDraft(activeSegment.end.toFixed(2));
      return;
    }
    const nextSegments = updateTimelineSegmentEdge(present.segments, activeSegment.id, edge, parsed, totalDuration);
    commit((snapshot) => ({ ...snapshot, segments: nextSegments }));
    const updated = nextSegments.find((segment) => segment.id === activeSegment.id);
    if (updated) {
      if (edge === "start") setStartDraft(updated.start.toFixed(2));
      else setEndDraft(updated.end.toFixed(2));
    }
  };

  const excludedRanges = useMemo(
    () => (present.editMode === "keep" ? computeTimelineComplement(present.segments, totalDuration) : []),
    [present.editMode, present.segments, totalDuration],
  );
  const rulerTicks = useMemo(() => {
    if (totalDuration <= 0) return [0];
    return Array.from({ length: 7 }, (_, index) => (totalDuration * index) / 6);
  }, [totalDuration]);
  const visibleKeyframes = useMemo(() => {
    const sorted = [...keyframes].filter((value) => Number.isFinite(value) && value >= 0 && value <= totalDuration).sort((a, b) => a - b);
    if (sorted.length <= 24 || totalDuration <= 0) return sorted;
    const minSpacing = Math.min(0.25, totalDuration / 24);
    const thinned: number[] = [];
    for (const value of sorted) {
      if (!thinned.length || value - thinned[thinned.length - 1] >= minSpacing) thinned.push(value);
    }
    return thinned;
  }, [keyframes, totalDuration]);

  const noticeStart = keyframeSnapNoticeTime ?? activeSegment?.start ?? null;
  const precedingKeyframe = noticeStart === null || !keyframes.length
    ? null
    : keyframes.filter((value) => value <= noticeStart + 1e-9).sort((a, b) => b - a)[0] ?? null;
  const snapError = noticeStart !== null && precedingKeyframe !== null ? noticeStart - precedingKeyframe : 0;
  const showSnapBanner = Boolean(showKeyframeSnapNotice && precedingKeyframe !== null && snapError > 0.05 && noticeStart !== null);

  const applySnapToKeyframe = () => {
    if (precedingKeyframe === null) return;
    onSnapToKeyframe?.(precedingKeyframe);
    if (activeSegment) {
      commit((snapshot) => ({
        ...snapshot,
        segments: updateTimelineSegmentEdge(
          snapshot.segments,
          activeSegment.id,
          "start",
          precedingKeyframe,
          totalDuration,
        ),
      }));
    }
  };

  const handleAddSegment = () => {
    const startTime = clamp(displayedTime, 0, Math.max(0, totalDuration - 0.05));
    let createdId: string | null = null;
    commit((snapshot) => {
      const next = addTimelineSegment(
        snapshot.segments,
        totalDuration,
        startTime,
        Math.min(totalDuration, startTime + Math.min(2, Math.max(0.05, totalDuration - startTime))),
      );
      createdId = next.find((segment) => !snapshot.segments.some((old) => old.id === segment.id))?.id ?? null;
      return { ...snapshot, segments: next, activeSegmentId: createdId ?? snapshot.activeSegmentId };
    });
  };

  const handleSplit = () => {
    let createdId: string | null = null;
    commit((snapshot) => {
      const next = splitTimelineSegmentAt(
        snapshot.segments,
        displayedTime,
        totalDuration,
        snapshot.editMode,
        () => `segment-split-${Date.now()}-${Math.round(displayedTime * 1000)}`,
      );
      createdId = next.find((segment) => !snapshot.segments.some((old) => old.id === segment.id))?.id ?? null;
      return { ...snapshot, segments: next, activeSegmentId: createdId ?? snapshot.activeSegmentId };
    });
  };

  const handleDeleteActive = (segmentId = present.activeSegmentId) => {
    if (!segmentId) return;
    commit((snapshot) => ({
      ...snapshot,
      segments: deleteTimelineSegment(snapshot.segments, segmentId),
      activeSegmentId: snapshot.activeSegmentId === segmentId ? null : snapshot.activeSegmentId,
    }));
  };

  const handleShortcut = (event: React.KeyboardEvent<HTMLElement>) => {
    const action = resolveTimelineShortcutAction({
      key: event.key,
      shiftKey: event.shiftKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
      target: event.target as HTMLElement | null,
    });
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    onShortcutAction?.(action);

    if (action === "undo") {
      if (onUndo) onUndo();
      else setHistory((current) => undoTimelineHistory(current));
      return;
    }
    if (action === "redo") {
      if (onRedo) onRedo();
      else setHistory((current) => redoTimelineHistory(current));
      return;
    }
    if (action === "zoom-in") { setZoom((current) => clamp(ZOOM_LEVELS.find((level) => level > current) ?? 16, 1, 16)); return; }
    if (action === "zoom-out") { setZoom((current) => clamp([...ZOOM_LEVELS].reverse().find((level) => level < current) ?? 1, 1, 16)); return; }
    if (action === "zoom-reset") { setZoom(1); return; }
    if (action === "split") { handleSplit(); return; }
    if (action === "delete-segment") { handleDeleteActive(); return; }
    if ((action === "set-in" || action === "set-out") && activeSegment) {
      const edge = action === "set-in" ? "start" : "end";
      commit((snapshot) => ({
        ...snapshot,
        segments: updateTimelineSegmentEdge(snapshot.segments, activeSegment.id, edge, displayedTime, totalDuration),
      }));
      return;
    }
    if (action === "step-frame-back" || action === "step-frame-forward" || action === "step-sec-back" || action === "step-sec-forward") {
      const step = action.startsWith("step-sec") ? 1 : (frameRate && frameRate > 0 ? 1 / frameRate : 0.04);
      const direction = action.endsWith("back") ? -1 : 1;
      onSeek?.(clamp(displayedTime + step * direction, 0, totalDuration));
    }
  };

  const modeBadge = present.editMode === "keep"
    ? msg("keepModeBadge")
    : present.trackTarget === "both" ? msg("removeBothBadge")
      : present.trackTarget === "audio" ? msg("removeAudioBadge")
        : msg("removeVideoBadge");

  const canUndo = externalCanUndo ?? history.canUndo;
  const canRedo = externalCanRedo ?? history.canRedo;

  return (
    <Card
      className="video-timeline gap-3 rounded-2xl p-3"
      tabIndex={0}
      aria-label={msg("timelineAria")}
      onKeyDown={handleShortcut}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" className={cn(MIN_TOUCH, "rounded-xl px-3")} data-testid="video-timeline-add-segment" onClick={handleAddSegment}>{msg("addSegment")}</Button>
        <Button type="button" variant="outline" className={cn(MIN_TOUCH, "rounded-xl px-3")} data-testid="video-timeline-split" onClick={handleSplit}>{msg("split")}</Button>
        <Button type="button" variant="outline" className={cn(MIN_TOUCH, "rounded-xl px-3")} data-testid="video-timeline-delete-segment" disabled={!activeSegment} onClick={() => handleDeleteActive()}>{msg("deleteSegment")}</Button>
        <Button type="button" variant="outline" className={cn(MIN_TOUCH, "rounded-xl px-3")} data-testid="video-timeline-undo" disabled={!canUndo} onClick={() => onUndo ? onUndo() : setHistory((current) => undoTimelineHistory(current))}>{msg("undo")}</Button>
        <Button type="button" variant="outline" className={cn(MIN_TOUCH, "rounded-xl px-3")} data-testid="video-timeline-redo" disabled={!canRedo} onClick={() => onRedo ? onRedo() : setHistory((current) => redoTimelineHistory(current))}>{msg("redo")}</Button>
        <div className="flex min-h-[44px] flex-wrap items-center gap-1 rounded-xl bg-muted/60 p-1" role="group" aria-label={msg("zoomLabel")}>
          <Button type="button" variant="ghost" className={cn(MIN_TOUCH, "rounded-lg px-2")} data-testid="video-timeline-zoom-out" onClick={() => setZoom((current) => clamp([...ZOOM_LEVELS].reverse().find((level) => level < current) ?? 1, 1, 16))}>-</Button>
          {ZOOM_LEVELS.map((level) => (
            <Button
              key={level}
              type="button"
              variant={zoom === level ? "default" : "ghost"}
              className={cn(MIN_TOUCH, "rounded-lg px-2 text-xs tabular-nums")}
              data-testid={`video-timeline-zoom-${level}`}
              aria-pressed={zoom === level}
              onClick={() => setZoom(level)}
            >
              {level}×
            </Button>
          ))}
          <Button type="button" variant="ghost" className={cn(MIN_TOUCH, "rounded-lg px-2")} data-testid="video-timeline-zoom-in" onClick={() => setZoom((current) => clamp(ZOOM_LEVELS.find((level) => level > current) ?? 16, 1, 16))}>+</Button>
          <Button type="button" variant="ghost" className={cn(MIN_TOUCH, "rounded-lg px-2 text-xs")} data-testid="video-timeline-zoom-reset" onClick={() => setZoom(1)}>{msg("zoomFit")}</Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold tabular-nums text-muted-foreground">
        <span>{msg("currentTime")}: {formatTime(displayedTime)} / {formatTime(totalDuration)}</span>
        <span>{msg("segmentSummary", { p0: present.segments.length, p1: formatTime(present.segments.reduce((sum, segment) => sum + (segment.end - segment.start), 0)) })}</span>
      </div>

      {showSnapBanner && noticeStart !== null && precedingKeyframe !== null && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-foreground" role="status" data-testid="video-keyframe-snap-notice">
          <span>{msg("keyframeSnapNotice", { p0: formatTime(precedingKeyframe), p1: formatTime(noticeStart) })}</span>
          <Button type="button" variant="outline" className={cn(MIN_TOUCH, "rounded-xl px-3 text-xs")} data-testid="video-snap-to-keyframe" onClick={applySnapToKeyframe}>{msg("snapToKeyframe")}</Button>
        </div>
      )}

      <div
        ref={viewportRef}
        className="video-timeline-viewport w-full overflow-x-auto overflow-y-hidden rounded-xl border border-border bg-muted/30"
        data-testid="video-timeline-viewport"
      >
        <div className="relative h-[112px]" style={{ width: `${zoom * 100}%` }}>
          <div
            className="relative h-8 border-b border-border bg-background/60"
            role="slider"
            aria-label={msg("timeRulerAria")}
            aria-valuemin={0}
            aria-valuemax={totalDuration}
            aria-valuenow={displayedTime}
            tabIndex={0}
            onPointerDown={startScrub}
          >
            {rulerTicks.map((tick, index) => (
              <span
                key={index}
                className="pointer-events-none absolute top-0 bottom-0 border-l border-border/60 pl-1 text-[10px] tabular-nums text-muted-foreground"
                style={{ left: `${totalDuration > 0 ? tick / totalDuration * 100 : 0}%` }}
              >
                {formatTime(tick)}
              </span>
            ))}
            {visibleKeyframes.map((time, index) => (
              <span
                key={`kf-${index}`}
                data-testid="video-timeline-keyframe"
                aria-label={msg("keyframeMarkerAria")}
                className="pointer-events-none absolute bottom-0 size-2 -translate-x-1/2 rotate-45 bg-sky-500"
                style={{ left: `${totalDuration > 0 ? time / totalDuration * 100 : 0}%` }}
              />
            ))}
          </div>

          <div
            className="relative h-[80px] select-none bg-background"
            data-testid="video-timeline-track"
            onPointerDown={startEmptyTrackDrag}
          >
            <canvas
              ref={filmstripCanvasRef}
              className="video-timeline-filmstrip pointer-events-none absolute inset-0 size-full object-fill opacity-70"
              data-testid="video-timeline-filmstrip"
              aria-label={msg("filmstripAria")}
            />
            <div className="pointer-events-none absolute inset-0 bg-[repeating-linear-gradient(90deg,transparent_0,transparent_calc(100%/12),rgba(148,163,184,.18)_calc(100%/12),rgba(148,163,184,.18)_calc(100%/12+1px))]" aria-hidden="true" />

            {excludedRanges.map((range, index) => (
              <div
                key={range.id}
                data-testid="video-timeline-excluded"
                aria-label={msg("excludedOverlayAria")}
                className="pointer-events-none absolute top-0 bottom-0 bg-[repeating-linear-gradient(135deg,rgba(15,23,42,.62)_0,rgba(15,23,42,.62)_6px,rgba(15,23,42,.32)_6px,rgba(15,23,42,.32)_12px)]"
                style={{ left: `${totalDuration > 0 ? range.start / totalDuration * 100 : 0}%`, width: `${totalDuration > 0 ? (range.end - range.start) / totalDuration * 100 : 0}%` }}
              />
            ))}

            {dragPreview && (
              <div
                className="pointer-events-none absolute top-1 bottom-1 rounded-lg border-2 border-dashed border-pink-500 bg-pink-500/20"
                style={{
                  left: `${totalDuration > 0 ? Math.min(dragPreview.start, dragPreview.end) / totalDuration * 100 : 0}%`,
                  width: `${totalDuration > 0 ? Math.abs(dragPreview.end - dragPreview.start) / totalDuration * 100 : 0}%`,
                }}
              />
            )}

            {present.segments.map((segment, index) => {
              const active = segment.id === present.activeSegmentId;
              const isRemove = present.editMode === "remove";
              return (
                <div
                  key={segment.id}
                  data-testid="video-timeline-segment"
                  data-active={active || undefined}
                  data-mode={present.editMode}
                  aria-label={msg("segmentAria", { p0: index + 1, p1: formatTime(segment.start), p2: formatTime(segment.end) })}
                  className={cn(
                    "absolute top-1 bottom-1 rounded-lg border-2 text-center text-[11px] font-bold",
                    isRemove
                      ? "border-red-500 bg-[repeating-linear-gradient(135deg,rgba(239,68,68,.55)_0,rgba(239,68,68,.55)_7px,rgba(239,68,68,.2)_7px,rgba(239,68,68,.2)_14px)] text-white"
                      : active
                        ? "border-pink-600 bg-pink-500/35 text-foreground shadow-[0_0_0_2px_rgba(236,72,153,.25)]"
                        : "border-pink-500/70 bg-pink-400/20 text-foreground",
                  )}
                  style={{
                    left: `${totalDuration > 0 ? segment.start / totalDuration * 100 : 0}%`,
                    width: `${totalDuration > 0 ? (segment.end - segment.start) / totalDuration * 100 : 0}%`,
                  }}
                  onPointerDown={(event) => startBodyDrag(event, segment.id)}
                >
                  <span className="pointer-events-none block truncate px-2 pt-2 text-[10px] leading-tight">{modeBadge}</span>
                  <span
                    data-testid="video-timeline-handle-start"
                    role="slider"
                    aria-label={msg("handleStartAria")}
                    aria-valuemin={0}
                    aria-valuemax={totalDuration}
                    aria-valuenow={segment.start}
                    className="absolute top-0 bottom-0 left-0 flex w-[44px] min-w-[44px] cursor-ew-resize items-center justify-start"
                    onPointerDown={(event) => startEdgeDrag(event, segment.id, "start")}
                  >
                    <span className="ml-0.5 h-full w-1 rounded-l bg-pink-600" />
                  </span>
                  <span
                    data-testid="video-timeline-handle-end"
                    role="slider"
                    aria-label={msg("handleEndAria")}
                    aria-valuemin={0}
                    aria-valuemax={totalDuration}
                    aria-valuenow={segment.end}
                    className="absolute top-0 bottom-0 right-0 flex w-[44px] min-w-[44px] cursor-ew-resize items-center justify-end"
                    onPointerDown={(event) => startEdgeDrag(event, segment.id, "end")}
                  >
                    <span className="mr-0.5 h-full w-1 rounded-r bg-pink-600" />
                  </span>
                </div>
              );
            })}

            <div
              data-testid="video-timeline-playhead"
              role="slider"
              aria-label={msg("playheadAria")}
              aria-valuemin={0}
              aria-valuemax={totalDuration}
              aria-valuenow={displayedTime}
              className="pointer-events-none absolute top-0 bottom-0 z-20 w-0.5 bg-rose-600"
              style={{ left: `${totalDuration > 0 ? displayedTime / totalDuration * 100 : 0}%` }}
            >
              <span
                className="pointer-events-auto absolute -top-8 left-0 -translate-x-1/2 flex h-8 w-[44px] min-w-[44px] cursor-ew-resize items-center justify-center rounded-t-full bg-rose-600 text-[10px] font-bold text-white"
                onPointerDown={startScrub}
              >
                ▼
              </span>
            </div>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        {activeSegment ? (
          <>
            <label className="flex items-center gap-1 font-bold">
              <span>{msg("startLabel")}</span>
              <input
                type="number"
                step="0.01"
                min={0}
                max={totalDuration}
                className={cn(MIN_TOUCH, "w-24 rounded-lg border border-border bg-background px-2 tabular-nums")}
                aria-label={msg("startLabel")}
                value={startDraft}
                onChange={(event) => setStartDraft(event.target.value)}
                onBlur={() => commitDraft("start", startDraft)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") commitDraft("start", startDraft);
                  else if (event.key === "Escape") {
                    setStartDraft(activeSegment.start.toFixed(2));
                    event.currentTarget.blur();
                  }
                }}
              />
            </label>
            <label className="flex items-center gap-1 font-bold">
              <span>{msg("endLabel")}</span>
              <input
                type="number"
                step="0.01"
                min={0}
                max={totalDuration}
                className={cn(MIN_TOUCH, "w-24 rounded-lg border border-border bg-background px-2 tabular-nums")}
                aria-label={msg("endLabel")}
                value={endDraft}
                onChange={(event) => setEndDraft(event.target.value)}
                onBlur={() => commitDraft("end", endDraft)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") commitDraft("end", endDraft);
                  else if (event.key === "Escape") {
                    setEndDraft(activeSegment.end.toFixed(2));
                    event.currentTarget.blur();
                  }
                }}
              />
            </label>
            <Button type="button" variant="outline" className={cn(MIN_TOUCH, "rounded-xl px-3 text-xs")} data-testid="video-timeline-set-in" onClick={() => commit((snapshot) => ({ ...snapshot, segments: updateTimelineSegmentEdge(snapshot.segments, activeSegment.id, "start", displayedTime, totalDuration) }))}>{msg("setIn")}</Button>
            <Button type="button" variant="outline" className={cn(MIN_TOUCH, "rounded-xl px-3 text-xs")} data-testid="video-timeline-set-out" onClick={() => commit((snapshot) => ({ ...snapshot, segments: updateTimelineSegmentEdge(snapshot.segments, activeSegment.id, "end", displayedTime, totalDuration) }))}>{msg("setOut")}</Button>
          </>
        ) : (
          <span className="text-muted-foreground">{msg("emptyTrackHint")}</span>
        )}
      </div>

      {present.segments.length > 0 && (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label={msg("segmentListLabel")}>
          {present.segments.map((segment, index) => (
            <span
              key={segment.id}
              data-testid="video-timeline-segment-chip"
              className={cn(
                "inline-flex min-h-[44px] items-center gap-1 rounded-full border px-2 text-[11px] font-bold tabular-nums",
                segment.id === present.activeSegmentId
                  ? "border-pink-600 bg-pink-600/15 text-pink-800 dark:border-pink-400 dark:bg-pink-500/25 dark:text-pink-100"
                  : "border-border bg-card text-foreground dark:border-zinc-500 dark:bg-zinc-800 dark:text-zinc-100",
              )}
            >
              <button
                type="button"
                className="min-h-[44px] cursor-pointer border-0 bg-transparent px-1.5 text-current shadow-none"
                aria-label={msg("selectChip", { p0: index + 1 })}
                onClick={() => commit((snapshot) => ({ ...snapshot, activeSegmentId: segment.id }))}
              >
                {msg("segmentCount", { p0: index + 1 })} · {formatTime(segment.start)}–{formatTime(segment.end)}
              </button>
              <button
                type="button"
                className="min-h-[44px] min-w-[44px] cursor-pointer rounded-full border-0 bg-transparent text-current shadow-none hover:bg-destructive/15 dark:hover:bg-red-500/25"
                aria-label={msg("removeChip", { p0: index + 1 })}
                onClick={() => handleDeleteActive(segment.id)}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      <div data-testid="video-timeline-shortcut-hint" className="mt-2 text-xs text-muted-foreground">{msg("shortcutHint")}</div>
    </Card>
  );
}
