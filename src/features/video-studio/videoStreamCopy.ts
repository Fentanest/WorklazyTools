import type { VideoCodec } from "./types";
import type { VideoAudioAlternativeProbes, VideoParserReasonCode, VideoProbeCause } from "./videoProbe";

export type VideoStreamCopyReasonCode =
  | "READY"
  | VideoParserReasonCode;

export interface VideoStreamTrackProfile {
  codecName: string;
  sampleEntry: string;
  configuration: Uint8Array;
  width?: number;
  height?: number;
  channelCount?: number;
  sampleRate?: number;
}

export interface VideoStreamInputProfile {
  codec: Extract<VideoCodec, "h264" | "hevc">;
  video: VideoStreamTrackProfile;
  audio?: VideoStreamTrackProfile;
}

export interface VideoStreamCopyProbeResult {
  compatible: boolean;
  codec?: Extract<VideoCodec, "h264" | "hevc">;
  reasonCode: VideoStreamCopyReasonCode;
  cause?: VideoProbeCause;
  audioAlternatives?: VideoAudioAlternativeProbes;
  sourceAudioBitratesBps?: Array<number | null | undefined>;
}

export interface VideoStreamCopyMetrics {
  inputWholeArrayBufferCalls: number;
  inputSliceArrayBufferCalls: number;
  inputBytesRead: number;
  maxInputSliceBytes: number;
  outputWriteCalls: number;
  outputCumulativeBytesMonotonic: boolean;
  outputLastCumulativeBytes: number;
  maxOutputWriteBytes: number;
  outputFileSize: number;
  segments: Array<{
    requestedStartSeconds: number;
    requestedEndSeconds: number;
    snappedPresentationSeconds: number;
    firstVideoDecodeSeconds: number;
    firstAudioDecodeSeconds?: number;
  }>;
}

export interface VideoStreamSampleInfo {
  number: number;
  offset: number;
  size: number;
  dts: number;
  cts: number;
  duration: number;
  timescale: number;
  isSync: boolean;
}

export interface VideoStreamSampleSelection {
  samples: VideoStreamSampleInfo[];
  snappedPresentationSeconds: number;
  firstDecodeSeconds: number;
  endDecodeSeconds: number;
}

export function compareVideoStreamInputProfiles(profiles: readonly VideoStreamInputProfile[], includeAudio: boolean) {
  const first = profiles[0];
  if (!first) return false;
  return profiles.every((profile) => (
    profile.codec === first.codec
    && equalTrackProfile(profile.video, first.video)
    && (!includeAudio || equalOptionalTrackProfile(profile.audio, first.audio))
  ));
}

export function compareVideoStreamAudioProfiles(profiles: readonly VideoStreamInputProfile[]) {
  const first = profiles[0]?.audio;
  return profiles.length > 0 && profiles.every((profile) => equalOptionalTrackProfile(profile.audio, first));
}

export function selectVideoStreamSamples(
  samples: readonly VideoStreamSampleInfo[],
  startSeconds: number,
  endSeconds: number,
  mediaTimeOffsetSeconds: number,
): VideoStreamSampleSelection | undefined {
  let keyframeIndex = -1;
  let keyframePresentation = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index];
    if (!sample.isSync) continue;
    const presentation = sample.cts / sample.timescale - mediaTimeOffsetSeconds;
    if (presentation <= startSeconds + 1e-9 && presentation >= keyframePresentation) {
      keyframeIndex = index;
      keyframePresentation = presentation;
    }
  }
  if (keyframeIndex < 0) keyframeIndex = samples.findIndex((sample) => sample.isSync);
  if (keyframeIndex < 0) return undefined;

  const keyframe = samples[keyframeIndex];
  const selected = samples.slice(keyframeIndex).filter((sample) => (
    sample.dts / sample.timescale - mediaTimeOffsetSeconds < endSeconds - 1e-9
  ));
  if (!selected.length) return undefined;
  const last = selected[selected.length - 1];
  return {
    samples: selected,
    snappedPresentationSeconds: keyframe.cts / keyframe.timescale - mediaTimeOffsetSeconds,
    firstDecodeSeconds: keyframe.dts / keyframe.timescale - mediaTimeOffsetSeconds,
    endDecodeSeconds: (last.dts + last.duration) / last.timescale - mediaTimeOffsetSeconds,
  };
}

const MAX_NORMAL_FRAME_DURATION_SECONDS = 0.25;
const MAX_NORMAL_BFRAME_REORDER_FRAMES = 16;

export interface VideoStreamSegmentTiming {
  videoOriginDecodeSeconds: number;
  audioOriginSeconds: number;
  audioEndLimitSeconds: number;
  videoDurationSeconds: number;
}

export function resolveStreamCopySegmentTiming(
  video: VideoStreamSampleSelection,
  videoMediaTimeOffsetSeconds: number,
  requestedEndSeconds: number,
): VideoStreamSegmentTiming {
  const durations: number[] = [];
  for (const sample of video.samples) {
    const sampleDuration = sample.duration / sample.timescale;
    if (Number.isFinite(sampleDuration) && sampleDuration > 0) {
      durations.push(sampleDuration);
    }
  }
  const recentDurations = durations.slice(-30).sort((left, right) => left - right);
  const medianFrameDuration = recentDurations.length
    ? recentDurations[Math.floor(recentDurations.length / 2)]
    : 0;
  const normalFrameDuration = medianFrameDuration > 0 && medianFrameDuration <= MAX_NORMAL_FRAME_DURATION_SECONDS
    ? medianFrameDuration
    : 0;
  const maxNormalSampleDuration = normalFrameDuration > 0
    ? Math.min(MAX_NORMAL_FRAME_DURATION_SECONDS, normalFrameDuration * 2.5)
    : 0;

  let maxPresentationEndSeconds = video.snappedPresentationSeconds;
  for (const sample of video.samples) {
    const decode = sample.dts / sample.timescale - videoMediaTimeOffsetSeconds;
    const presentation = sample.cts / sample.timescale - videoMediaTimeOffsetSeconds;
    const sampleDuration = sample.duration / sample.timescale;
    const presentationDuration = presentation > decode + 1e-6
      && normalFrameDuration > 0
      && sampleDuration > maxNormalSampleDuration + 1e-6
      ? normalFrameDuration
      : sampleDuration;
    const sampleEnd = presentation + presentationDuration;
    if (sampleEnd > maxPresentationEndSeconds) maxPresentationEndSeconds = sampleEnd;
  }
  const lastVideoSample = video.samples[video.samples.length - 1];
  const lastVideoDecodeOffsetSeconds = Math.max(
    0,
    lastVideoSample.dts / lastVideoSample.timescale - videoMediaTimeOffsetSeconds - video.firstDecodeSeconds,
  );
  const videoPresentationDurationSeconds = Math.max(0, maxPresentationEndSeconds - video.snappedPresentationSeconds);
  const videoDecodeDurationSeconds = Math.max(0, video.endDecodeSeconds - video.firstDecodeSeconds);
  const videoDurationSeconds = videoPresentationDurationSeconds > lastVideoDecodeOffsetSeconds + 1e-6
    ? videoPresentationDurationSeconds
    : videoDecodeDurationSeconds;
  const audioOriginSeconds = Math.max(video.firstDecodeSeconds, video.snappedPresentationSeconds);
  const audioEndLimitSeconds = resolveAudioEndLimitSeconds(
    video,
    videoMediaTimeOffsetSeconds,
    requestedEndSeconds,
    normalFrameDuration,
    maxNormalSampleDuration,
  );
  return {
    videoOriginDecodeSeconds: video.firstDecodeSeconds,
    audioOriginSeconds,
    audioEndLimitSeconds,
    videoDurationSeconds,
  };
}

function resolveAudioEndLimitSeconds(
  video: VideoStreamSampleSelection,
  videoMediaTimeOffsetSeconds: number,
  requestedEndSeconds: number,
  normalFrameDuration: number,
  maxNormalSampleDuration: number,
): number {
  if (!(normalFrameDuration > 0)) return requestedEndSeconds;

  const firstVideoCto = Math.max(0, video.snappedPresentationSeconds - video.firstDecodeSeconds);
  const maxSpecCto = normalFrameDuration * MAX_NORMAL_BFRAME_REORDER_FRAMES;
  const inRangeCtos: number[] = [];
  let maxInRangePresentation = video.snappedPresentationSeconds;
  let audioEndLimitSeconds = requestedEndSeconds;
  const overhangSamples: Array<{ presentation: number; cto: number; duration: number }> = [];

  for (const sample of video.samples) {
    const decode = sample.dts / sample.timescale - videoMediaTimeOffsetSeconds;
    const presentation = sample.cts / sample.timescale - videoMediaTimeOffsetSeconds;
    const cto = Math.max(0, presentation - decode);
    const duration = sample.duration / sample.timescale;
    if (presentation <= requestedEndSeconds + 1e-9) {
      if (presentation > maxInRangePresentation) maxInRangePresentation = presentation;
      if (cto <= maxSpecCto + 1e-6) inRangeCtos.push(cto);
      if (duration > 0 && duration <= maxNormalSampleDuration + 1e-6) {
        const normalEnd = presentation + Math.min(duration, normalFrameDuration);
        if (normalEnd > audioEndLimitSeconds) audioEndLimitSeconds = normalEnd;
      }
    } else {
      overhangSamples.push({ presentation, cto, duration });
    }
  }

  if (!overhangSamples.length) return audioEndLimitSeconds;

  const recentInRangeCtos = inRangeCtos.slice(-30);
  let observedNormalCto = firstVideoCto <= maxSpecCto + 1e-6 ? firstVideoCto : 0;
  for (const cto of recentInRangeCtos) {
    if (cto > observedNormalCto) observedNormalCto = cto;
  }
  const maxAllowedCto = Math.min(
    maxSpecCto,
    Math.max(observedNormalCto, firstVideoCto * 2) + normalFrameDuration,
  ) + 1e-6;
  overhangSamples.sort((left, right) => left.presentation - right.presentation);
  let previousPresentation = maxInRangePresentation;
  for (const sample of overhangSamples) {
    if (sample.cto > maxAllowedCto) break;
    if (sample.presentation - previousPresentation > maxAllowedCto) break;
    const frameDuration = sample.duration > 0 ? Math.min(sample.duration, normalFrameDuration) : normalFrameDuration;
    const candidateEnd = sample.presentation + frameDuration;
    if (candidateEnd > audioEndLimitSeconds) audioEndLimitSeconds = candidateEnd;
    previousPresentation = sample.presentation;
  }
  return audioEndLimitSeconds;
}

export function selectAudioStreamSamples(
  samples: readonly VideoStreamSampleInfo[],
  startDecodeSeconds: number,
  endSeconds: number,
  mediaTimeOffsetSeconds: number,
) {
  return samples.filter((sample) => {
    const decodeSeconds = sample.dts / sample.timescale - mediaTimeOffsetSeconds;
    return decodeSeconds >= startDecodeSeconds - 1e-9 && decodeSeconds < endSeconds - 1e-9;
  });
}

export interface CopiedAudioInputSource {
  samples: readonly VideoStreamSampleInfo[];
  mediaTimeOffsetSeconds: number;
  startSeconds: number;
  endSeconds?: number;
}

export interface CopiedAudioSamplePlacement {
  sample: VideoStreamSampleInfo;
  timestampMicroseconds: number;
  durationMicroseconds: number;
}

export function planCopiedAudioSamples(
  sources: readonly CopiedAudioInputSource[],
  quantizedRanges: readonly Pick<{ outputStartMicroseconds: number; outputEndMicroseconds: number }, "outputStartMicroseconds" | "outputEndMicroseconds">[],
): CopiedAudioSamplePlacement[][] {
  const singleInput = sources.length === 1;
  let runningAudioEndMicroseconds = 0;
  return sources.map((source, inputIndex) => {
    const placements: CopiedAudioSamplePlacement[] = [];
    if (singleInput) {
      for (const sample of source.samples) {
        const sourceTimestamp = sample.cts / sample.timescale - source.mediaTimeOffsetSeconds;
        if (source.endSeconds !== undefined && sourceTimestamp >= source.endSeconds - 1e-9) break;
        placements.push({
          sample,
          timestampMicroseconds: Math.max(0, Math.round((sourceTimestamp - source.startSeconds) * 1_000_000)),
          durationMicroseconds: Math.max(1, Math.round(sample.duration / sample.timescale * 1_000_000)),
        });
      }
      return placements;
    }
    const range = quantizedRanges[inputIndex];
    if (!range) return placements;
    const segmentOutputStartMicroseconds = range.outputStartMicroseconds;
    const segmentOutputEndMicroseconds = range.outputEndMicroseconds;
    let segmentAudioEndMicroseconds = runningAudioEndMicroseconds;
    for (const sample of source.samples) {
      const sampleDuration = sample.duration / sample.timescale;
      if (!(sampleDuration > 0)) continue;
      const sourceTimestamp = sample.cts / sample.timescale - source.mediaTimeOffsetSeconds;
      if (sourceTimestamp < source.startSeconds - 1e-9) continue;
      if (source.endSeconds !== undefined && sourceTimestamp >= source.endSeconds - 1e-9) break;
      const relativeStartMicroseconds = Math.round(Math.max(0, sourceTimestamp - source.startSeconds) * 1_000_000);
      const alignedStartMicroseconds = segmentOutputStartMicroseconds + relativeStartMicroseconds;
      const timestampMicroseconds = Math.max(segmentAudioEndMicroseconds, alignedStartMicroseconds);
      const durationMicroseconds = Math.max(1, Math.round(sampleDuration * 1_000_000));
      const candidateEndMicroseconds = timestampMicroseconds + durationMicroseconds;
      if (timestampMicroseconds >= segmentOutputEndMicroseconds) break;
      if (
        placements.length > 0
        && candidateEndMicroseconds > segmentOutputEndMicroseconds
        && Math.abs(candidateEndMicroseconds - segmentOutputEndMicroseconds) > Math.abs(segmentAudioEndMicroseconds - segmentOutputEndMicroseconds)
      ) {
        break;
      }
      placements.push({
        sample,
        timestampMicroseconds,
        durationMicroseconds,
      });
      segmentAudioEndMicroseconds = candidateEndMicroseconds;
    }
    runningAudioEndMicroseconds = segmentAudioEndMicroseconds;
    return placements;
  });
}

function equalOptionalTrackProfile(left: VideoStreamTrackProfile | undefined, right: VideoStreamTrackProfile | undefined) {
  if (!left || !right) return left === right;
  return equalTrackProfile(left, right);
}

function equalTrackProfile(left: VideoStreamTrackProfile, right: VideoStreamTrackProfile) {
  return left.codecName === right.codecName
    && left.sampleEntry === right.sampleEntry
    && left.width === right.width
    && left.height === right.height
    && left.channelCount === right.channelCount
    && left.sampleRate === right.sampleRate
    && equalBytes(left.configuration, right.configuration);
}

function equalBytes(left: Uint8Array, right: Uint8Array) {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}
