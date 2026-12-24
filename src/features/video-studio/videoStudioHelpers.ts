import type { AppLanguage } from "../../i18n/languages";
import { featureMessage } from "../../i18n/featureMessages";
import type {
  GroupOutputMode,
  VideoAspect,
  VideoAudioBitrate,
  VideoAudioMaskRange,
  VideoAudioMaskStyle,
  VideoAudioMode,
  VideoAudioSampleRate,
  VideoBitrate,
  VideoCodec,
  VideoEditMode,
  VideoGroupId,
  VideoGroupSettings,
  VideoItem,
  VideoMaskRange,
  VideoMaskStyle,
  VideoMultiSegmentOutput,
  VideoOutputFormat,
  VideoOutputJob,
  VideoResolution,
  VideoRotation,
  VideoResultData,
  VideoTask,
  VideoTrackTarget,
  VideoWorkerInput,
} from "./types";
import { VIDEO_GROUP_IDS } from "./types";
import { taskForVideoJob } from "./videoOutputEstimate";
import { isUserFacingVideoError } from "./videoErrors";
import { dolbyVisionBaseLayerGuidance } from "./videoDolbyVision";
import {
  guidanceCodeForProbeCause,
  guidanceCodeForRouteReason,
  primaryVideoProbeCause,
  type VideoRouteGuidanceCode,
} from "./videoRouteGuidance";
import { resolveEffectiveEditRanges } from "./videoRanges";
import type { VideoProcessingJobRoute } from "./videoProcessingClient";

type GroupSettings = VideoGroupSettings;

export interface VideoJobEntry {
  name: string;
  mode: "individual" | "concat";
  items: VideoItem[];
}

export interface AudioModeSuggestion {
  jobKey: string;
  jobName: string;
  message: string;
  modes: Array<"remove" | "encode">;
}

export interface VideoRouteNotice {
  jobKey: string;
  jobName: string;
  message: string;
}

export interface DownloadableVideoOutput {
  id: string;
  fileName: string;
  mimeType: string;
  blob: File;
  data: VideoResultData;
  url: string;
}

export interface WritableVideoFileHandle {
  createWritable: () => Promise<{ write: (data: Blob) => Promise<void>; close: () => Promise<void>; abort: () => Promise<void> }>;
}

export interface WritableVideoDirectoryHandle {
  getFileHandle: (name: string, options: { create: true }) => Promise<WritableVideoFileHandle>;
}

export type DirectoryPickerWindow = Window & {
  showDirectoryPicker?: () => Promise<WritableVideoDirectoryHandle>;
};

export function createTask(settings: {
  outputFormat: VideoOutputFormat;
  codec: VideoCodec;
  resolution: VideoResolution;
  aspect: VideoAspect;
  crf: number;
  rotation: VideoRotation;
  flipHorizontal: boolean;
  bitrate: VideoBitrate;
  customVideoBitrate: string;
  audioMode: VideoAudioMode;
  audioBitrate: VideoAudioBitrate;
  customAudioBitrate: string;
  audioSampleRate: VideoAudioSampleRate;
  customAudioSampleRate: string;
  gifFps: 10 | 12 | 15 | 20;
  gifWidth: 480 | 720 | 1080;
}): VideoTask {
  if (settings.outputFormat === "gif") return { kind: "gif", fps: settings.gifFps, width: settings.gifWidth };
  const resolvedAudioBitrate = settings.audioBitrate === "custom" ? `${Math.round(Number(settings.customAudioBitrate))}k` : settings.audioBitrate;
  const resolvedSampleRate = settings.audioSampleRate === "custom"
    ? Math.round(Number(settings.customAudioSampleRate))
    : settings.audioSampleRate === "source" ? "source" as const : Number(settings.audioSampleRate);
  if (settings.outputFormat === "mp3" || settings.outputFormat === "aac" || settings.outputFormat === "wav") {
    return { kind: "audio", format: settings.outputFormat, bitrate: settings.outputFormat === "wav" ? "0" : resolvedAudioBitrate, sampleRate: resolvedSampleRate };
  }
  const resolvedVideoBitrate = settings.bitrate === "custom" ? `${Number(settings.customVideoBitrate)}M` : settings.bitrate;
  return {
    kind: "encode",
    container: settings.outputFormat,
    codec: settings.codec,
    resolution: settings.resolution,
    aspect: settings.aspect,
    crf: settings.crf,
    bitrate: resolvedVideoBitrate,
    audioMode: settings.audioMode,
    audioBitrate: resolvedAudioBitrate,
    audioSampleRate: resolvedSampleRate,
    rotation: settings.rotation,
    flipHorizontal: settings.flipHorizontal,
  };
}

export function videoJobKey(job: VideoJobEntry) {
  return `${job.mode}:${job.items.map((item) => item.id).join(":")}`;
}

export function routeGuidanceMessage(code: VideoRouteGuidanceCode, language: AppLanguage) {
  const keys: Record<VideoRouteGuidanceCode, string> = {
    "source-structure": "video.messages.VideoStudioPage.routeSourceStructureRequiresCompatibilityProcessing",
    "video-format": "video.messages.VideoStudioPage.routeVideoFormatRequiresCompatibilityProcessing",
    "audio-format": "video.messages.VideoStudioPage.routeAudioFormatRequiresCompatibilityProcessing",
    timeline: "video.messages.VideoStudioPage.routeTimelineRequiresCompatibilityProcessing",
    concat: "video.messages.VideoStudioPage.routeConcatTracksRequireCompatibilityProcessing",
    "frame-rate": "video.messages.VideoStudioPage.routeFrameRateRequiresCompatibilityProcessing",
    "video-capability": "video.messages.VideoStudioPage.routeVideoCapabilityRequiresCompatibilityProcessing",
    "audio-capability": "video.messages.VideoStudioPage.routeAudioCapabilityRequiresCompatibilityProcessing",
    "container-setting": "video.messages.VideoStudioPage.routeContainerSettingUsesCompatibilityProcessing",
    "codec-setting": "video.messages.VideoStudioPage.routeCodecSettingUsesCompatibilityProcessing",
    "quality-setting": "video.messages.VideoStudioPage.routeQualitySettingUsesCompatibilityProcessing",
    "storage-route": "video.messages.VideoStudioPage.routeStorageStateUsesCompatibilityProcessing",
    generic: "video.messages.VideoStudioPage.routeCurrentSettingsUseCompatibilityProcessing",
  };
  return featureMessage(language, keys[code]);
}

export function audioSuggestionMessage(modes: Array<"remove" | "encode">, language: AppLanguage) {
  if (modes.includes("encode")) {
    return featureMessage(language, modes.includes("remove")
      ? "video.messages.VideoStudioPage.sourceAudioNeedsConversionOrRemoval"
      : "video.messages.VideoStudioPage.sourceAudioNeedsConversion");
  }
  return featureMessage(language, "video.messages.VideoStudioPage.sourceAudioCannotBeCopiedRemoveItForLargeFiles");
}

export function routeNoticesForJob(
  route: VideoProcessingJobRoute,
  job: VideoJobEntry,
  videoJob: VideoOutputJob,
  task: VideoTask,
  language: AppLanguage,
): VideoRouteNotice[] {
  const notices: VideoRouteNotice[] = [];
  const jobKey = videoJobKey(job);
  if (route.dvBaseLayer) {
    const guidance = dolbyVisionBaseLayerGuidance(route.dvBaseLayer.compatIds);
    const key = guidance === "hdr10"
      ? "video.messages.VideoStudioPage.dolbyVisionHdr10BaseLayerNotice"
      : guidance === "sdr"
        ? "video.messages.VideoStudioPage.dolbyVisionSdrBaseLayerNotice"
        : guidance === "hlg"
          ? "video.messages.VideoStudioPage.dolbyVisionHlgBaseLayerNotice"
          : "video.messages.VideoStudioPage.dolbyVisionMixedBaseLayerNotice";
    notices.push({ jobKey, jobName: job.name, message: featureMessage(language, key) });
  }
  if (route.decision.route === "ffmpeg") {
    const cause = primaryVideoProbeCause(route.probeDetails);
    const guidanceCode = cause
      ? guidanceCodeForProbeCause(cause)
      : guidanceCodeForRouteReason(route.decision.reasonCode);
    if (guidanceCode) notices.push({ jobKey, jobName: job.name, message: routeGuidanceMessage(guidanceCode, language) });
    const jobTask = taskForVideoJob(task, videoJob);
    if (jobTask.kind === "encode" && jobTask.bitrate !== "copy" && jobTask.bitrate !== "0"
      && job.items.some((item) => item.width >= 3840 || item.height >= 2160)) {
      notices.push({
        jobKey,
        jobName: job.name,
        message: featureMessage(language, "video.messages.VideoStudioPage.highResolutionCompatibilityProcessingNotice"),
      });
    }
  }
  return notices;
}

export function toWorkerInput(item: VideoItem): VideoWorkerInput {
  return { fileName: item.file.name, file: item.file, fileSize: item.file.size, duration: item.duration, width: item.width, height: item.height, frameRate: item.frameRate, start: item.start, end: item.end };
}

export interface WaveBOutputPlanOptions {
  items: VideoItem[];
  groups: Array<{ group: VideoGroupId; items: VideoItem[] }>;
  groupSettings: Record<VideoGroupId, GroupSettings>;
  allGroupsOneFile: boolean;
  editMode: VideoEditMode;
  trackTarget: VideoTrackTarget;
  videoMaskStyle: VideoMaskStyle;
  audioMaskStyle: VideoAudioMaskStyle;
  multiSegmentOutput: VideoMultiSegmentOutput;
  task: VideoTask;
  language: AppLanguage;
}

export interface WaveBOutputPlan {
  jobs: VideoOutputJob[];
  /** Strictly 1:1 with jobs, preserving source VideoItem references for routing notices. */
  entries: VideoJobEntry[];
  task: VideoTask;
  blocked: boolean;
}

/** Converts each file's 3x2 edit state into isolated engine jobs via resolveEffectiveEditRanges. */
export function buildWaveBOutputPlan(options: WaveBOutputPlanOptions): WaveBOutputPlan {
  const { items, language } = options;
  const task = options.task;
  let blocked = false;
  const contributions = new Map<string, Array<{ job: VideoOutputJob; item: VideoItem }>>();
  const inputForRange = (item: VideoItem, range: { start: number; end: number }): VideoWorkerInput => ({
    ...toWorkerInput(item),
    start: range.start,
    end: range.end,
  });

  for (const item of items) {
    if (!(item.duration > 0)) continue;
    const itemEditMode = item.editMode ?? options.editMode;
    const itemTrackTarget = item.trackTarget ?? options.trackTarget;
    const itemVideoMaskStyle = item.videoMaskStyle ?? options.videoMaskStyle;
    const itemAudioMaskStyle = item.audioMaskStyle ?? options.audioMaskStyle;
    const itemMultiSegmentOutput = item.multiSegmentOutput ?? options.multiSegmentOutput;
    const rawSegments = item.segments ?? [{ id: "segment-default", start: item.start, end: item.end }];
    const effective = resolveEffectiveEditRanges(rawSegments, item.duration, itemEditMode, itemTrackTarget);
    const noExplicitRemoveRange = itemEditMode === "remove" && rawSegments.length === 0;
    if (effective.blocked || noExplicitRemoveRange) {
      blocked = true;
      continue;
    }
    const baseName = item.file.name.replace(/\.[^.]+$/, "");
    const fullInput = inputForRange(item, { start: 0, end: item.duration });

    if (effective.kind === "audio-mask") {
      contributions.set(item.id, [{
        job: {
          name: `${baseName}-audio-masked`,
          mode: "individual",
          inputs: [fullInput],
          audioMaskRanges: effective.maskRanges,
          audioMaskStyle: itemAudioMaskStyle,
        },
        item,
      }]);
      continue;
    }
    if (effective.kind === "video-mask") {
      contributions.set(item.id, [{
        job: {
          name: `${baseName}-video-masked`,
          mode: "individual",
          inputs: [fullInput],
          videoMaskRanges: effective.maskRanges,
          videoMaskStyle: itemVideoMaskStyle,
          forceReencode: true,
        },
        item,
      }]);
      continue;
    }

    const ranges = effective.ranges;
    if (!ranges.length) continue;
    const needsReencode = (itemEditMode === "remove" && (itemTrackTarget === "both" || itemTrackTarget === "video"))
      || (ranges.length > 1 && itemMultiSegmentOutput === "concat" && (itemTrackTarget === "both" || itemTrackTarget === "video"));
    const commonJob = {
      forceReencode: needsReencode || undefined,
      ...(effective.kind === "silent-video-cut" ? { audioModeOverride: "remove" as const } : {}),
    };
    if (ranges.length >= 2 && itemEditMode === "keep" && itemMultiSegmentOutput === "separate") {
      contributions.set(item.id, ranges.map((range, index) => ({
        job: {
          ...commonJob,
          name: `${baseName}-clip-${index + 1}`,
          mode: "individual" as const,
          inputs: [inputForRange(item, range)],
        },
        item,
      })));
    } else {
      contributions.set(item.id, [{
        job: {
          ...commonJob,
          name: ranges.length > 1 || itemEditMode === "remove"
            ? `${baseName}-${itemEditMode === "remove" ? "cut" : "joined"}`
            : baseName,
          mode: ranges.length > 1 ? "concat" : "individual",
          inputs: ranges.map((range) => inputForRange(item, range)),
        },
        item,
      }]);
    }
  }

  const jobs: VideoOutputJob[] = [];
  const entries: VideoJobEntry[] = [];
  const pushJob = (job: VideoOutputJob, sourceItems: VideoItem[]) => {
    jobs.push(job);
    entries.push({ name: job.name, mode: job.mode, items: sourceItems });
  };
  const appendMerged = (name: string, groupContributions: Array<{ job: VideoOutputJob; item: VideoItem }>) => {
    if (!groupContributions.length) return;
    if (groupContributions.length === 1) {
      pushJob(groupContributions[0].job, [groupContributions[0].item]);
      return;
    }
    const overrides = groupContributions.map(({ job }) => job.audioModeOverride);
    const allRemoveAudio = overrides.every((value) => value === "remove");
    const audioModeOverride = overrides.every((value) => value === overrides[0]) ? overrides[0] : undefined;
    const rawAudioMasks: Array<{ start: number; end: number; style: VideoAudioMaskStyle; inputIndex: number; fullInput?: boolean }> = [];
    const rawVideoMasks: Array<{ start: number; end: number; style: VideoMaskStyle; inputIndex: number; fullInput?: boolean }> = [];
    let inputIndexOffset = 0;
    for (const { job } of groupContributions) {
      if (!allRemoveAudio && job.audioModeOverride === "remove") {
        for (let localInputIndex = 0; localInputIndex < job.inputs.length; localInputIndex += 1) {
          const input = job.inputs[localInputIndex];
          const inputDuration = Math.max(0.05, input.end - input.start);
          rawAudioMasks.push({
            start: 0,
            end: inputDuration,
            style: "mute",
            inputIndex: inputIndexOffset + localInputIndex,
            fullInput: true,
          });
        }
      } else {
        for (const range of job.audioMaskRanges ?? []) {
          rawAudioMasks.push({
            start: range.start,
            end: range.end,
            style: range.style ?? job.audioMaskStyle ?? "mute",
            inputIndex: inputIndexOffset + (range.inputIndex ?? 0),
            ...(range.fullInput ? { fullInput: true } : {}),
          });
        }
      }
      for (const range of job.videoMaskRanges ?? []) {
        rawVideoMasks.push({
          start: range.start,
          end: range.end,
          style: range.style ?? job.videoMaskStyle ?? "blackout",
          inputIndex: inputIndexOffset + (range.inputIndex ?? 0),
          ...(range.fullInput ? { fullInput: true } : {}),
        });
      }
      inputIndexOffset += job.inputs.length;
    }
    const audioMaskStyle = rawAudioMasks[0]?.style;
    const hasMixedAudioStyles = rawAudioMasks.some((range) => range.style !== audioMaskStyle);
    const audioMaskRanges: VideoAudioMaskRange[] = rawAudioMasks.map((range) => ({
      start: range.start,
      end: range.end,
      inputIndex: range.inputIndex,
      ...(range.fullInput ? { fullInput: true } : {}),
      ...(hasMixedAudioStyles ? { style: range.style } : {}),
    }));
    const videoMaskStyle = rawVideoMasks[0]?.style;
    const hasMixedVideoStyles = rawVideoMasks.some((range) => range.style !== videoMaskStyle);
    const videoMaskRanges: VideoMaskRange[] = rawVideoMasks.map((range) => ({
      start: range.start,
      end: range.end,
      inputIndex: range.inputIndex,
      ...(range.fullInput ? { fullInput: true } : {}),
      ...(hasMixedVideoStyles ? { style: range.style } : {}),
    }));
    pushJob({
      name,
      mode: "concat",
      inputs: groupContributions.flatMap(({ job }) => job.inputs),
      forceReencode: groupContributions.some(({ job }) => job.forceReencode) || undefined,
      audioModeOverride,
      audioMaskRanges: audioMaskRanges.length ? audioMaskRanges : undefined,
      audioMaskStyle,
      videoMaskRanges: videoMaskRanges.length ? videoMaskRanges : undefined,
      videoMaskStyle,
    }, [...new Map(groupContributions.map(({ item }) => [item.id, item])).values()]);
  };
  if (options.allGroupsOneFile) {
    appendMerged(
      featureMessage(language, "video.messages.VideoStudioPage.allGroups2"),
      items.flatMap((item) => contributions.get(item.id) ?? []),
    );
  } else {
    options.groups.forEach(({ group, items: groupItems }) => {
      if (options.groupSettings[group].outputMode === "concat") {
        appendMerged(
          `${featureMessage(language, "video.messages.VideoStudioPage.group2")}-${group}`,
          groupItems.flatMap((item) => contributions.get(item.id) ?? []),
        );
      } else {
        groupItems.forEach((item) => (contributions.get(item.id) ?? []).forEach(({ job, item: sourceItem }) => pushJob(job, [sourceItem])));
      }
    });
  }
  return { jobs, entries, task, blocked };
}

export function hasIncompatibleConcatDimensions(
  items: VideoItem[],
  groups: Array<{ group: VideoGroupId; items: VideoItem[] }>,
  settings: Record<VideoGroupId, GroupSettings>,
  allGroupsOneFile: boolean,
) {
  const targets = allGroupsOneFile ? [items] : groups.filter(({ group }) => settings[group].outputMode === "concat").map((group) => group.items);
  return targets.some((target) => target.length > 1 && target.some((item) => item.width !== target[0].width || item.height !== target[0].height));
}

export function createGroupSettings() {
  return Object.fromEntries(VIDEO_GROUP_IDS.map((group) => [group, { sync: false, outputMode: "individual" as GroupOutputMode }])) as Record<VideoGroupId, GroupSettings>;
}

export function createId() { return globalThis.crypto?.randomUUID?.() || `video-${Date.now()}-${Math.random().toString(36).slice(2)}`; }
export function fileKey(file: File) { return `${file.name}:${file.size}:${file.lastModified}`; }
export function isLikelyMobileDevice() { return typeof window !== "undefined" && (window.matchMedia("(pointer: coarse)").matches || window.innerWidth <= 760); }
export function isNumberInRange(value: string, min: number, max: number) {
  const numeric = Number(value);
  return value.trim() !== "" && Number.isFinite(numeric) && numeric >= min && numeric <= max;
}
export function isIntegerInRange(value: string, min: number, max: number) {
  const numeric = Number(value);
  return value.trim() !== "" && Number.isInteger(numeric) && numeric >= min && numeric <= max;
}
export function isAudioOutput(output: DownloadableVideoOutput) {
  return output.mimeType.startsWith("audio/") || /\.(mp3|m4a|aac|wav)$/i.test(output.fileName);
}
export function audioHandoffChannelName(id: string) { return `worklazy-audio-handoff-${id}`; }

export function toUserFacingVideoError(error: unknown, language: AppLanguage) {
  if (isUserFacingVideoError(error)) return error.message;
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof RangeError || /array buffer allocation failed|invalid typed array length|out of memory/i.test(message)) {
    return featureMessage(language, "video.messages.VideoStudioPage.theCompletedVideoOrIntermediateDataExceededThe");
  }
  if ((error instanceof DOMException && error.name === "NotReadableError") || /requested file could not be read|permission problems/i.test(message)) {
    return featureMessage(language, "video.messages.VideoStudioPage.theSelectedVideoCannotBeReadItMay");
  }
  return featureMessage(language, "video.messages.VideoStudioPage.videoProcessingFailed");
}
export function formatTime(seconds: number) {
  if (!Number.isFinite(seconds)) return "00:00.0";
  const minutes = Math.floor(seconds / 60);
  const remaining = seconds % 60;
  return `${String(minutes).padStart(2, "0")}:${remaining.toFixed(1).padStart(4, "0")}`;
}
export function triggerDownloadUrl(url: string, fileName: string) {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
}
