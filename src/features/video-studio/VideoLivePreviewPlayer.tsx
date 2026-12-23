import { type MutableRefObject, type Ref, type SyntheticEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { featureMessage } from "../../i18n/featureMessages";
import type { AppLanguage } from "../../i18n/languages";
import { cn } from "../../lib/utils";
import {
  computeTimelineComplement,
  evaluateLivePreviewAtTime,
  type TimelineAudioMaskStyle,
  type TimelineEditMode,
  type TimelineSegment,
  type TimelineTrackTarget,
  type TimelineVideoMaskStyle,
} from "./videoTimelineState";

type OverlayKind = "none" | "blackout" | "freeze";

interface BleepController {
  start: () => void;
  stop: () => void;
}

function createBleepController(): BleepController | null {
  if (typeof window === "undefined") return null;
  const audioCtor = window.AudioContext
    ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!audioCtor) return null;

  let context: AudioContext | null = null;
  let oscillator: OscillatorNode | null = null;
  let gain: GainNode | null = null;

  return {
    start() {
      if (oscillator) return;
      context = new audioCtor();
      oscillator = context.createOscillator();
      gain = context.createGain();
      oscillator.type = "sine";
      oscillator.frequency.value = 1000;
      gain.gain.setValueAtTime(0, context.currentTime);
      gain.gain.linearRampToValueAtTime(0.18, context.currentTime + 0.015);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start();
    },
    stop() {
      const activeOscillator = oscillator;
      const activeGain = gain;
      const activeContext = context;
      oscillator = null;
      gain = null;
      context = null;
      if (activeOscillator && activeContext && activeGain) {
        const now = activeContext.currentTime;
        activeGain.gain.cancelScheduledValues(now);
        activeGain.gain.setValueAtTime(activeGain.gain.value, now);
        activeGain.gain.linearRampToValueAtTime(0, now + 0.015);
        activeOscillator.stop(now + 0.02);
      }
      if (activeContext && activeContext.state !== "closed") void activeContext.close();
    },
  };
}

function setExternalVideoRef(
  external: Ref<HTMLVideoElement> | undefined,
  element: HTMLVideoElement | null,
) {
  if (typeof external === "function") external(element);
  else if (external && typeof external === "object") {
    (external as MutableRefObject<HTMLVideoElement | null>).current = element;
  }
}

export interface VideoLivePreviewPlayerProps {
  language: AppLanguage;
  videoUrl?: string | null;
  videoRef?: Ref<HTMLVideoElement>;
  duration: number;
  segments: readonly TimelineSegment[];
  editMode: TimelineEditMode;
  trackTarget: TimelineTrackTarget;
  videoMaskStyle: TimelineVideoMaskStyle;
  audioMaskStyle: TimelineAudioMaskStyle;
  previewEdited?: boolean;
  onPreviewEditedChange?: (previewEdited: boolean) => void;
  onTimeUpdate?: (time: number) => void;
  onLoadedMetadata?: (event: SyntheticEvent<HTMLVideoElement>) => void;
  onError?: (event: SyntheticEvent<HTMLVideoElement>) => void;
}

export function VideoLivePreviewPlayer({
  language,
  videoUrl,
  videoRef,
  duration,
  segments,
  editMode,
  trackTarget,
  videoMaskStyle,
  audioMaskStyle,
  previewEdited: controlledPreviewEdited,
  onPreviewEditedChange,
  onTimeUpdate,
  onLoadedMetadata,
  onError,
}: VideoLivePreviewPlayerProps) {
  const msg = (key: string, values?: Record<string, unknown>) => featureMessage(language, `video.messages.VideoLivePreviewPlayer.${key}`, values);

  const [internalPreviewEdited, setInternalPreviewEdited] = useState(false);
  const previewEdited = controlledPreviewEdited ?? internalPreviewEdited;
  const [overlay, setOverlay] = useState<OverlayKind>("none");
  const [freezeFallbackBlack, setFreezeFallbackBlack] = useState(false);
  const [bleepActive, setBleepActive] = useState(false);
  const [playbackBlocked, setPlaybackBlocked] = useState(false);

  const videoElementRef = useRef<HTMLVideoElement | null>(null);
  const freezeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const hasCapturedFreezeFrameRef = useRef(false);
  const originalMutedRef = useRef(false);
  const previousOverlayRef = useRef<OverlayKind>("none");
  const bleepRef = useRef<BleepController | null>(null);

  const setPreviewEdited = useCallback((next: boolean) => {
    if (controlledPreviewEdited === undefined) setInternalPreviewEdited(next);
    onPreviewEditedChange?.(next);
  }, [controlledPreviewEdited, onPreviewEditedChange]);

  const stopBleep = useCallback(() => {
    bleepRef.current?.stop();
    bleepRef.current = null;
    setBleepActive(false);
  }, []);

  const captureFreezeFrame = useCallback(() => {
    const video = videoElementRef.current;
    const canvas = freezeCanvasRef.current;
    if (!video || !canvas || !(video.videoWidth > 0) || !(video.videoHeight > 0)) return false;
    const context = canvas.getContext?.("2d");
    if (!context) return false;
    const width = Math.min(video.videoWidth, 1280);
    const height = Math.max(1, Math.round(width * video.videoHeight / video.videoWidth));
    canvas.width = width;
    canvas.height = height;
    context.drawImage(video, 0, 0, width, height);
    hasCapturedFreezeFrameRef.current = true;
    return true;
  }, []);

  const retryFreezeCapture = useCallback(() => {
    if (previousOverlayRef.current !== "freeze") return;
    if (captureFreezeFrame()) setFreezeFallbackBlack(false);
  }, [captureFreezeFrame]);

  const evaluateAt = useCallback((time: number) => {
    const video = videoElementRef.current;
    if (!video) return;
    const resolvedDuration = Number.isFinite(duration) && duration > 0
      ? duration
      : (Number.isFinite(video.duration) ? video.duration : 0);
    const result = evaluateLivePreviewAtTime({
      currentTime: time,
      duration: resolvedDuration,
      segments,
      editMode,
      trackTarget,
      videoMaskStyle,
      audioMaskStyle,
    });

    if (result.jumpToTime !== null) {
      if (Math.abs(video.currentTime - result.jumpToTime) > 1e-3) {
        video.currentTime = result.jumpToTime;
        onTimeUpdate?.(result.jumpToTime);
      }
      const jumped = evaluateLivePreviewAtTime({
        currentTime: result.jumpToTime,
        duration: resolvedDuration,
        segments,
        editMode,
        trackTarget,
        videoMaskStyle,
        audioMaskStyle,
      });
      video.muted = jumped.muteAudio;
      setOverlay(jumped.videoOverlay);
      if (jumped.bleepActive && !video.paused) {
        if (!bleepRef.current) bleepRef.current = createBleepController();
        bleepRef.current?.start();
        setBleepActive(true);
      } else {
        stopBleep();
      }
      return;
    }

    if (result.endOfPreview) {
      video.pause();
      const kept = editMode === "keep" ? segments : computeTimelineComplement(segments, resolvedDuration);
      const resetTime = kept[0]?.start ?? 0;
      if (Math.abs(video.currentTime - resetTime) > 1e-3) {
        video.currentTime = resetTime;
        onTimeUpdate?.(resetTime);
      }
      video.muted = originalMutedRef.current;
      setOverlay("none");
      stopBleep();
      previousOverlayRef.current = "none";
      return;
    }

    onTimeUpdate?.(time);
    video.muted = result.muteAudio;
    if (result.bleepActive && !video.paused) {
      if (!bleepRef.current) bleepRef.current = createBleepController();
      bleepRef.current?.start();
      setBleepActive(true);
    } else {
      stopBleep();
    }

    const nextOverlay = result.videoOverlay;
    if (nextOverlay === "none"
      && editMode === "remove" && trackTarget === "video" && videoMaskStyle === "freeze"
      && video.readyState >= 2 && video.videoWidth > 0) {
      captureFreezeFrame();
    }
    if (nextOverlay === "freeze" && previousOverlayRef.current !== "freeze") {
      if (hasCapturedFreezeFrameRef.current) setFreezeFallbackBlack(false);
      else setFreezeFallbackBlack(!captureFreezeFrame());
    }
    previousOverlayRef.current = nextOverlay;
    setOverlay(nextOverlay);
  }, [audioMaskStyle, captureFreezeFrame, duration, editMode, onTimeUpdate, segments, stopBleep, trackTarget, videoMaskStyle]);

  const togglePlayback = useCallback((nextPreview: boolean) => {
    setPlaybackBlocked(false);
    setPreviewEdited(nextPreview);
    const video = videoElementRef.current;
    if (!video) return;
    if (video.paused) {
      const playback = video.play?.();
      if (playback && typeof playback.catch === "function") {
        playback.catch(() => setPlaybackBlocked(true));
      }
    } else {
      video.pause?.();
    }
  }, [setPreviewEdited]);

  useEffect(() => {
    hasCapturedFreezeFrameRef.current = false;
    previousOverlayRef.current = "none";
    setOverlay("none");
    setFreezeFallbackBlack(false);
  }, [videoUrl]);

  useEffect(() => {
    const video = videoElementRef.current;
    if (!video) return;
    if (!previewEdited) {
      video.muted = originalMutedRef.current;
      setOverlay("none");
      previousOverlayRef.current = "none";
      stopBleep();
      return;
    }
    originalMutedRef.current = video.muted;
    evaluateAt(video.currentTime);

    type FrameCallbackVideo = HTMLVideoElement & {
      requestVideoFrameCallback?: (callback: () => void) => number;
      cancelVideoFrameCallback?: (handle: number) => void;
    };
    const frameVideo = video as FrameCallbackVideo;
    let frameHandle: number | null = null;
    let rafHandle: number | null = null;
    if (typeof frameVideo.requestVideoFrameCallback === "function") {
      const onFrame = () => {
        evaluateAt(frameVideo.currentTime);
        frameHandle = frameVideo.requestVideoFrameCallback?.(onFrame) ?? null;
      };
      frameHandle = frameVideo.requestVideoFrameCallback(onFrame);
    } else if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function" && video.readyState > 0) {
      const onAnimationFrame = () => {
        if (!video.paused) evaluateAt(video.currentTime);
        rafHandle = window.requestAnimationFrame(onAnimationFrame);
      };
      rafHandle = window.requestAnimationFrame(onAnimationFrame);
    }
    return () => {
      if (frameHandle !== null) frameVideo.cancelVideoFrameCallback?.(frameHandle);
      if (rafHandle !== null) window.cancelAnimationFrame?.(rafHandle);
    };
  }, [evaluateAt, previewEdited, stopBleep]);

  useEffect(() => () => stopBleep(), [stopBleep]);

  const overlayVisible = overlay !== "none";
  const overlayBadge = useMemo(() => {
    if (overlay === "blackout" || (overlay === "freeze" && freezeFallbackBlack)) return msg("blackoutBadge");
    if (overlay === "freeze") return msg("freezeBadge");
    return bleepActive ? msg("bleepActiveBadge") : null;
  }, [bleepActive, freezeFallbackBlack, msg, overlay]);

  return (
    <Card className="video-live-preview-player gap-3 rounded-2xl p-3">
      <div className="relative aspect-video w-full max-h-[420px] overflow-hidden rounded-xl bg-black">
        {videoUrl ? (
          <video
            ref={(element) => {
              videoElementRef.current = element;
              setExternalVideoRef(videoRef, element);
            }}
            className="size-full object-contain"
            src={videoUrl}
            playsInline
            preload="metadata"
            aria-label={msg("videoAriaLabel")}
            onTimeUpdate={(event) => {
              onTimeUpdate?.(event.currentTarget.currentTime);
              if (previewEdited) evaluateAt(event.currentTarget.currentTime);
            }}
            onLoadedMetadata={onLoadedMetadata}
            onLoadedData={retryFreezeCapture}
            onSeeked={retryFreezeCapture}
            onError={onError}
            onPause={() => stopBleep()}
          />
        ) : (
          <div className="grid size-full place-items-center text-xs text-white/70">{msg("previewHint")}</div>
        )}
        <canvas
          ref={freezeCanvasRef}
          data-testid="video-preview-freeze-canvas"
          className={cn(
            "pointer-events-none absolute inset-0 size-full object-contain",
            !(overlay === "freeze" && !freezeFallbackBlack) && "hidden opacity-0 pointer-events-none",
          )}
          aria-hidden="true"
        />
        {overlayVisible && (
          <div
            data-testid="video-preview-mask-overlay"
            data-overlay={overlay}
            className={cn(
              "pointer-events-none absolute inset-0",
              overlay === "blackout" || freezeFallbackBlack ? "bg-black"
                : overlay === "freeze" ? "bg-transparent" : "bg-black/85",
            )}
          >
            {overlayBadge && (
              <span className="absolute top-2 right-2 rounded-full bg-white/15 px-2 py-1 text-[11px] font-bold text-white">
                {overlayBadge}
              </span>
            )}
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          className="min-h-[44px] flex-1 rounded-xl px-3"
          data-testid="video-original-play-toggle"
          aria-pressed={!previewEdited}
          onClick={() => togglePlayback(false)}
        >
          {msg("originalPlay")}
        </Button>
        <Button
          type="button"
          variant={previewEdited ? "default" : "outline"}
          className="min-h-[44px] flex-1 rounded-xl px-3"
          data-testid="video-live-preview-toggle"
          aria-pressed={previewEdited}
          onClick={() => togglePlayback(true)}
        >
          {msg("previewPlay")}
        </Button>
      </div>
      {playbackBlocked && <p role="status" className="text-xs font-bold text-destructive">{msg("playbackBlocked")}</p>}
    </Card>
  );
}
