export type VideoContainer = "mp4" | "mkv" | "webm";
export type VideoOutputFormat = VideoContainer | "gif" | "mp3" | "aac" | "wav";
export type VideoCodec = "h264" | "hevc" | "vp9";
export type VideoResolution = "source" | "1080" | "720" | "480";
export type VideoAspect = "source" | "9:16" | "1:1" | "16:9";
export type VideoSmartBitratePreset = "smart-high" | "smart-standard" | "smart-compact";
export type VideoBitrate = "copy" | VideoSmartBitratePreset | "0" | "2M" | "5M" | "8M" | "custom";
export type VideoEditMode = "keep" | "remove";
export type VideoTrackTarget = "both" | "audio" | "video";
export type VideoMaskStyle = "blackout" | "freeze";
export type VideoAudioMaskStyle = "mute" | "bleep";
export type VideoMultiSegmentOutput = "concat" | "separate";

export interface VideoSegment {
  id: string;
  start: number;
  end: number;
}

export interface VideoTimeRange {
  start: number;
  end: number;
}

export interface VideoMaskRange extends VideoTimeRange {
  style?: VideoMaskStyle;
  /** When set, start/end are local to inputs[inputIndex] (0 .. segment duration) rather than merged output seconds. */
  inputIndex?: number;
  /** Covers the entire quantized output duration of inputs[inputIndex]. */
  fullInput?: boolean;
}

export interface VideoAudioMaskRange extends VideoTimeRange {
  style?: VideoAudioMaskStyle;
  /** When set, start/end are local to inputs[inputIndex] (0 .. segment duration) rather than merged output seconds. */
  inputIndex?: number;
  /** Covers the entire quantized output duration of inputs[inputIndex]. */
  fullInput?: boolean;
}
export type VideoAudioMode = "copy" | "remove" | "encode";
export type VideoAudioBitrate = "128k" | "192k" | "256k" | "320k" | "custom";
export type VideoAudioSampleRate = "source" | "44100" | "48000" | "custom";
export type ResolvedAudioSampleRate = "source" | number;
export type VideoRotation = 0 | 90 | 180 | 270;
export type VideoGroupId = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;
export type GroupOutputMode = "individual" | "concat";
export type VideoFrameRateProbeStatus = "running" | "done" | "failed";

export interface VideoItem {
  id: string;
  file: File;
  url: string;
  duration: number;
  width: number;
  height: number;
  start: number;
  end: number;
  group: VideoGroupId;
  metadataSource?: "browser" | "ffmpeg";
  metadataError?: string;
  probing?: boolean;
  frameRate?: number;
  frameRateProbeStatus?: VideoFrameRateProbeStatus;
  segments?: VideoSegment[];
  keyframes?: number[];
  editMode?: VideoEditMode;
  trackTarget?: VideoTrackTarget;
  videoMaskStyle?: VideoMaskStyle;
  audioMaskStyle?: VideoAudioMaskStyle;
  multiSegmentOutput?: VideoMultiSegmentOutput;
}

export interface VideoGroupSettings {
  sync: boolean;
  outputMode: GroupOutputMode;
  audioItemId?: string;
}

export const VIDEO_GROUP_IDS: VideoGroupId[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
export const MAX_VIDEO_GROUP = VIDEO_GROUP_IDS[VIDEO_GROUP_IDS.length - 1];

export type VideoTask =
  | {
      kind: "gif";
      fps: number;
      width: 480 | 720 | 1080;
      videoMaskRanges?: VideoMaskRange[];
      videoMaskStyle?: VideoMaskStyle;
    }
  | {
      kind: "audio";
      format: "mp3" | "aac" | "wav";
      bitrate: string;
      sampleRate: ResolvedAudioSampleRate;
    }
  | {
      kind: "encode";
      container: VideoContainer | "wav";
      codec: VideoCodec;
      resolution: VideoResolution;
      aspect: VideoAspect;
      crf: number;
      bitrate: string;
      audioMode: VideoAudioMode;
      audioBitrate: string;
      audioSampleRate: ResolvedAudioSampleRate;
      rotation: VideoRotation;
      flipHorizontal: boolean;
      audioMaskRanges?: VideoAudioMaskRange[];
      audioMaskStyle?: VideoAudioMaskStyle;
      videoMaskRanges?: VideoMaskRange[];
      videoMaskStyle?: VideoMaskStyle;
    };

export interface VideoWorkerInput {
  fileName: string;
  file: File;
  fileSize: number;
  duration: number;
  width: number;
  height: number;
  frameRate?: number;
  start: number;
  end: number;
}

export interface VideoOutputJob {
  name: string;
  mode: "individual" | "concat";
  inputs: VideoWorkerInput[];
  /** Selects an audio rescue mode for this job without changing the rest of a batch. */
  audioModeOverride?: "remove" | "encode";
  /** Forces frame-accurate re-encoding (concat/Ripple Cut/masking cannot use stream copy). */
  forceReencode?: boolean;
  audioMaskRanges?: VideoAudioMaskRange[];
  audioMaskStyle?: VideoAudioMaskStyle;
  videoMaskRanges?: VideoMaskRange[];
  videoMaskStyle?: VideoMaskStyle;
}

export interface VideoWorkerRequest {
  mode: "batch";
  jobs: VideoOutputJob[];
  task: VideoTask;
  resultStorage?: VideoResultStorageSession;
}

export interface VideoResultStorageSession {
  mode: "memory" | "opfs";
  rootDirectoryName: string;
  sessionDirectoryName: string;
  sessionId: string;
  ownerId: string;
  createdAt: number;
  expiresAt: number;
}

export interface VideoOpfsResultReference {
  kind: "opfs";
  rootDirectoryName: string;
  sessionDirectoryName: string;
  sessionId: string;
  ownerId: string;
  entryName: string;
}

export type VideoResultData =
  | { kind: "buffer"; buffer: ArrayBuffer }
  | { kind: "file"; file: File }
  | VideoOpfsResultReference;

export interface VideoWorkerOutput {
  data: VideoResultData;
  fileName: string;
  mimeType: string;
  size: number;
}

export interface VideoWorkerResult {
  outputCount: number;
  warnings: string[];
}

export type VideoWorkerProgress = (progress: number, message: string, stageKey?: string) => void;
export type VideoWorkerOutputHandler = (output: VideoWorkerOutput) => void | Promise<void>;
