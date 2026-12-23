import type { VideoOutputJob, VideoTask } from "./types.ts";
import { isSmartBitratePreset, outputDimensionsForSource, resolveSmartVideoBitrate } from "./videoEncoding.ts";

export function estimateVideoJobOutputBytes(
  job: VideoOutputJob,
  task?: VideoTask,
  sourceAudioBitratesBps: readonly (number | null | undefined)[] = [],
) {
  if (task?.kind === "audio" && task.format === "wav") {
    return 48_000 * 2 * 2 * estimateVideoJobDuration(job);
  }
  if (task?.kind === "encode" && task.bitrate !== "copy" && task.bitrate !== "0") {
    const durationSeconds = estimateVideoJobDuration(job);
    const firstInput = job.inputs[0];
    const [outputWidth, outputHeight] = outputDimensionsForSource(
      firstInput?.width ?? 1920,
      firstInput?.height ?? 1080,
      task.aspect,
      task.resolution,
    );
    const resolvedBitrate = isSmartBitratePreset(task.bitrate)
      ? resolveSmartVideoBitrate(task.bitrate, outputWidth, outputHeight, firstInput?.frameRate ?? 30)
      : task.bitrate;
    const videoBitrateBps = parseBitrate(resolvedBitrate, "M", 1_000_000);
    const audioBitrateBps = task.audioMode === "remove"
      ? 0
      : task.audioMode === "encode"
        ? parseBitrate(task.audioBitrate, "k", 1_000)
        : estimateCopiedAudioBitrate(sourceAudioBitratesBps, job.inputs.length);
    return ((videoBitrateBps + audioBitrateBps) / 8) * durationSeconds * 1.1;
  }
  return job.inputs.reduce((total, input) => {
    const selectedRatio = input.duration > 0
      ? Math.min(1, Math.max(0, (input.end - input.start) / input.duration))
      : 1;
    return total + input.fileSize * selectedRatio;
  }, 0);
}

export function estimateVideoJobDuration(job: VideoOutputJob) {
  return job.inputs.reduce((total, input) => total + Math.max(0.05, input.end - input.start), 0);
}

export function taskForVideoJob(task: VideoTask, job: VideoOutputJob): VideoTask {
  if (task.kind === "gif") {
    if (!job.videoMaskRanges?.length) return task;
    return {
      ...task,
      videoMaskRanges: job.videoMaskRanges,
      videoMaskStyle: job.videoMaskStyle ?? task.videoMaskStyle ?? "blackout",
    };
  }
  if (task.kind !== "encode") return task;
  let next: Extract<VideoTask, { kind: "encode" }> = { ...task };
  if (job.audioModeOverride === "encode") {
    next = { ...next, audioMode: "encode", audioBitrate: "192k", audioSampleRate: "source" };
  } else if (job.audioModeOverride === "remove") {
    next = { ...next, audioMode: "remove" };
  }
  const hasTransform = next.resolution !== "source" || next.aspect !== "source" || next.rotation !== 0 || next.flipHorizontal;
  if (job.audioMaskRanges?.length) {
    next = {
      ...next,
      audioMaskRanges: job.audioMaskRanges,
      audioMaskStyle: job.audioMaskStyle ?? next.audioMaskStyle ?? "mute",
      audioMode: "encode",
    };
    if (next.container === "webm") {
      next = {
        ...next,
        codec: "vp9",
        bitrate: next.bitrate === "copy" ? "smart-standard" : next.bitrate,
      };
    } else if (hasTransform && next.bitrate === "copy") {
      next = { ...next, bitrate: "smart-standard" };
    }
  }
  if (job.videoMaskRanges?.length) {
    next = {
      ...next,
      videoMaskRanges: job.videoMaskRanges,
      videoMaskStyle: job.videoMaskStyle ?? next.videoMaskStyle ?? "blackout",
      bitrate: next.bitrate === "copy" ? "smart-standard" : next.bitrate,
    };
    if (next.container === "webm") {
      next = {
        ...next,
        codec: "vp9",
        audioMode: next.audioMode === "remove" ? "remove" : "encode",
      };
    }
  }
  if (job.forceReencode && next.bitrate === "copy") {
    next = {
      ...next,
      bitrate: "smart-standard",
    };
  }
  if (next.container === "webm" && next.bitrate !== "copy") {
    next = {
      ...next,
      codec: "vp9",
      audioMode: next.audioMode === "remove" ? "remove" : "encode",
    };
  }
  return next;
}

export function isTargetBitrateVideoEncodeTask(task: VideoTask): task is Extract<VideoTask, { kind: "encode" }> {
  return task.kind === "encode" && task.bitrate !== "copy" && task.bitrate !== "0";
}

function estimateCopiedAudioBitrate(values: readonly (number | null | undefined)[], inputCount: number) {
  if (values.length !== inputCount || values.some((value) => value === undefined)) return 320_000;
  const known = values.filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0);
  return known.length ? Math.max(...known) : 0;
}

function parseBitrate(value: string, suffix: "M" | "k", multiplier: number) {
  const match = new RegExp(`^(\\d+(?:\\.\\d+)?)${suffix}$`, "i").exec(value);
  return match ? Number(match[1]) * multiplier : 0;
}
