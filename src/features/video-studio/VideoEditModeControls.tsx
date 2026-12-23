import { memo } from "react";

import { Card } from "../../components/ui/card";
import { formatBytes } from "../../components/ui";
import { featureMessage } from "../../i18n/featureMessages";
import type { AppLanguage } from "../../i18n/languages";
import { cn } from "../../lib/utils";
import {
  estimateSmartBitrate,
  type TimelineAudioMaskStyle,
  type TimelineBitrateChoice,
  type TimelineEditMode,
  type TimelineMultiSegmentOutput,
  type TimelineTrackTarget,
  type TimelineVideoMaskStyle,
} from "./videoTimelineState";

const touchButtonClass = "min-h-[44px] rounded-2xl border px-3 text-xs font-bold transition-colors";

export interface VideoEditModeControlsProps {
  language: AppLanguage;
  editMode: TimelineEditMode;
  trackTarget: TimelineTrackTarget;
  videoMaskStyle: TimelineVideoMaskStyle;
  audioMaskStyle: TimelineAudioMaskStyle;
  multiSegmentOutput?: TimelineMultiSegmentOutput;
  bitrateChoice?: TimelineBitrateChoice | null;
  segmentCount?: number;
  duration?: number;
  width?: number;
  height?: number;
  frameRate?: number;
  sourceSizeBytes?: number;
  isBlocked?: boolean;
  onChangeEditMode: (editMode: TimelineEditMode) => void;
  onChangeTrackTarget: (trackTarget: TimelineTrackTarget) => void;
  onChangeVideoMaskStyle: (videoMaskStyle: TimelineVideoMaskStyle) => void;
  onChangeAudioMaskStyle: (audioMaskStyle: TimelineAudioMaskStyle) => void;
  onChangeMultiSegmentOutput?: (output: TimelineMultiSegmentOutput) => void;
  onChangeBitrateChoice?: (choice: TimelineBitrateChoice) => void;
}

export const VideoEditModeControls = memo(function VideoEditModeControls({
  language,
  editMode,
  trackTarget,
  videoMaskStyle,
  audioMaskStyle,
  multiSegmentOutput = "concat",
  bitrateChoice = "smart-standard",
  segmentCount = 0,
  duration = 0,
  width = 1920,
  height = 1080,
  frameRate = 30,
  sourceSizeBytes = 0,
  isBlocked = false,
  onChangeEditMode,
  onChangeTrackTarget,
  onChangeVideoMaskStyle,
  onChangeAudioMaskStyle,
  onChangeMultiSegmentOutput,
  onChangeBitrateChoice,
}: VideoEditModeControlsProps) {
  const msg = (key: string, values?: Record<string, unknown>) => featureMessage(language, `video.messages.VideoEditModeControls.${key}`, values);

  const editOptions: Array<{ value: TimelineEditMode; label: string }> = [
    { value: "keep", label: msg("editModeKeep") },
    { value: "remove", label: msg("editModeRemove") },
  ];
  const trackOptions: Array<{ value: TimelineTrackTarget; label: string }> = editMode === "keep"
    ? [
      { value: "both", label: msg("targetBothKeep") },
      { value: "audio", label: msg("targetAudioKeep") },
      { value: "video", label: msg("targetVideoKeep") },
    ]
    : [
      { value: "both", label: msg("targetBothRemove") },
      { value: "audio", label: msg("targetAudioRemove") },
      { value: "video", label: msg("targetVideoRemove") },
    ];

  const trackHintKey = editMode === "remove"
    ? trackTarget === "both" ? "hintBothRemove" : trackTarget === "audio" ? "hintAudioRemove" : "hintVideoRemove"
    : null;

  const showMultiSegmentOutput = segmentCount >= 2
    && editMode === "keep"
    && (trackTarget === "both" || trackTarget === "video");
  const copyDisabled = (editMode === "remove" && trackTarget !== "audio")
    || (segmentCount >= 2 && multiSegmentOutput === "concat");
  const showBitratePresets = trackTarget !== "audio";
  const resolvedBitrateChoice: TimelineBitrateChoice | null = copyDisabled && bitrateChoice === "copy"
    ? "smart-standard"
    : bitrateChoice;
  const estimate = resolvedBitrateChoice === "copy"
    ? { bitrateMbps: 0, estimatedBytes: sourceSizeBytes }
    : estimateSmartBitrate(resolvedBitrateChoice ?? "smart-standard", { duration, width, height, frameRate });

  const bitrateChoices: Array<{ value: TimelineBitrateChoice; label: string; disabled?: boolean }> = [
    { value: "copy", label: msg("bitrateCopy"), disabled: copyDisabled },
    { value: "smart-high", label: msg("bitrateHigh") },
    { value: "smart-standard", label: msg("bitrateStandard") },
    { value: "smart-compact", label: msg("bitrateCompact") },
  ];

  return (
    <Card className="video-edit-mode-controls gap-4 rounded-2xl p-4">
      <div>
        <p className="mb-2 text-xs font-bold text-muted-foreground">{msg("editPurposeLabel")}</p>
        <div data-testid="video-edit-mode" className="grid grid-cols-1 gap-2 min-[480px]:grid-cols-2" role="group" aria-label={msg("editPurposeLabel")}>
          {editOptions.map((option) => (
            <button
              key={option.value}
              type="button"
              data-value={option.value}
              data-tg-value={option.value}
              aria-pressed={editMode === option.value}
              className={cn(touchButtonClass, "w-full whitespace-normal px-3 py-2 text-center leading-snug", editMode === option.value
                ? "border-pink-600 bg-pink-600/10 text-pink-700 dark:text-pink-300"
                : "border-border bg-background text-foreground hover:bg-muted")}
              onClick={() => onChangeEditMode(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <div>
        <p className="mb-2 text-xs font-bold text-muted-foreground">{msg("trackLabel")}</p>
        <div data-testid="video-track-target" className="grid grid-cols-1 gap-2 min-[480px]:grid-cols-3" role="group" aria-label={msg("trackLabel")}>
          {trackOptions.map((option) => (
            <button
              key={option.value}
              type="button"
              data-value={option.value}
              data-tg-value={option.value}
              aria-pressed={trackTarget === option.value}
              className={cn(touchButtonClass, "w-full whitespace-normal px-3 py-2 text-center leading-snug", trackTarget === option.value
                ? "border-pink-600 bg-pink-600/10 text-pink-700 dark:text-pink-300"
                : "border-border bg-background text-foreground hover:bg-muted")}
              onClick={() => onChangeTrackTarget(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
        {trackHintKey && <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{msg(trackHintKey)}</p>}
      </div>

      {showMultiSegmentOutput && onChangeMultiSegmentOutput && (
        <div>
          <p className="mb-2 text-xs font-bold text-muted-foreground">{msg("multiSegmentLabel")}</p>
          <div className="grid grid-cols-1 gap-2 min-[480px]:grid-cols-2">
            {(["concat", "separate"] as const).map((output) => (
              <button
                key={output}
                type="button"
                className={cn(touchButtonClass, "w-full", multiSegmentOutput === output
                  ? "border-pink-600 bg-pink-600/10 text-pink-700 dark:text-pink-300"
                  : "border-border bg-background text-foreground hover:bg-muted")}
                aria-pressed={multiSegmentOutput === output}
                onClick={() => onChangeMultiSegmentOutput(output)}
              >
                {msg(output === "concat" ? "multiSegmentConcat" : "multiSegmentSeparate")}
              </button>
            ))}
          </div>
        </div>
      )}

      {editMode === "remove" && trackTarget === "audio" && (
        <div>
          <p className="mb-2 text-xs font-bold text-muted-foreground">{msg("audioMaskLabel")}</p>
          <div className="grid grid-cols-1 gap-2 min-[480px]:grid-cols-2">
            {(["mute", "bleep"] as const).map((style: TimelineAudioMaskStyle) => (
              <button
                key={style}
                type="button"
                className={cn(touchButtonClass, "w-full", audioMaskStyle === style
                  ? "border-pink-600 bg-pink-600/10 text-pink-700 dark:text-pink-300"
                  : "border-border bg-background text-foreground hover:bg-muted")}
                aria-pressed={audioMaskStyle === style}
                onClick={() => onChangeAudioMaskStyle(style)}
              >
                {msg(style === "mute" ? "audioMaskMute" : "audioMaskBleep")}
              </button>
            ))}
          </div>
        </div>
      )}

      {editMode === "remove" && trackTarget === "video" && (
        <div>
          <p className="mb-2 text-xs font-bold text-muted-foreground">{msg("videoMaskLabel")}</p>
          <div className="grid grid-cols-1 gap-2 min-[480px]:grid-cols-2">
            {(["blackout", "freeze"] as const).map((style: TimelineVideoMaskStyle) => (
              <button
                key={style}
                type="button"
                className={cn(touchButtonClass, "w-full", videoMaskStyle === style
                  ? "border-pink-600 bg-pink-600/10 text-pink-700 dark:text-pink-300"
                  : "border-border bg-background text-foreground hover:bg-muted")}
                aria-pressed={videoMaskStyle === style}
                onClick={() => onChangeVideoMaskStyle(style)}
              >
                {msg(style === "blackout" ? "videoMaskBlackout" : "videoMaskFreeze")}
              </button>
            ))}
          </div>
        </div>
      )}

      {isBlocked && (
        <div role="alert" className="rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs font-bold text-destructive">
          {msg("blockedWarning")}
        </div>
      )}

      {!showBitratePresets && editMode === "remove" && (
        <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-bold text-emerald-800 dark:text-emerald-300" role="status">
          {msg("audioRemoveVideoCopyNotice")}
        </p>
      )}

      {showBitratePresets && (
      <div data-testid="video-smart-bitrate-presets">
        <p className="mb-2 text-xs font-bold text-muted-foreground">{msg("bitrateTitle")}</p>
        <div className="grid grid-cols-2 gap-2 min-[620px]:grid-cols-4" role="group" aria-label={msg("bitrateTitle")}>
          {bitrateChoices.map((choice) => (
            <button
              key={choice.value}
              type="button"
              disabled={choice.disabled}
              data-bitrate-choice={choice.value}
              aria-pressed={resolvedBitrateChoice === choice.value}
              className={cn(touchButtonClass, "w-full", resolvedBitrateChoice === choice.value
                ? "border-pink-600 bg-pink-600/10 text-pink-700 dark:text-pink-300"
                : "border-border bg-background text-foreground hover:bg-muted")}
              onClick={() => onChangeBitrateChoice?.(choice.value)}
            >
              {choice.label}
            </button>
          ))}
        </div>
        {copyDisabled && <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{msg("copyDisabledReason")}</p>}
        <p className="mt-2 text-xs font-bold tabular-nums text-muted-foreground">
          {msg("estimatedSize", { p0: formatBytes(estimate.estimatedBytes), p1: estimate.bitrateMbps })}
        </p>
      </div>
      )}
    </Card>
  );
});
