import type { VideoAudioMaskRange, VideoAudioMaskStyle, VideoTask, VideoWorkerInput } from "./types.ts";
import { resolveAudioSampleRate } from "./videoEncoding.ts";
import {
  computeComplementSegments,
  MIN_VIDEO_RANGE_SECONDS,
  quantizeRangesToFrameGrid,
  resolveMaskRangesToOutputTimeline,
} from "./videoRanges.ts";

export const HYBRID_AUDIO_SIZE_HEADROOM = 1.2;
export const HYBRID_AUDIO_FADE_SECONDS = 0.004;
const MIN_FADE_DURATION_SECONDS = 0.012;

export function estimateHybridAudioBytes(audioBitrateBps: number, durationSeconds: number) {
  return (audioBitrateBps / 8) * durationSeconds * HYBRID_AUDIO_SIZE_HEADROOM;
}

export function parseHybridAudioBitrate(value: string) {
  const match = /^(\d+)k$/i.exec(value);
  if (!match) throw new Error("Invalid audio bitrate");
  return Number(match[1]) * 1_000;
}

export function createHybridAudioFfmpegArguments(
  inputs: readonly Pick<VideoWorkerInput, "start" | "end">[],
  inputNames: readonly string[],
  task: Extract<VideoTask, { kind: "encode" }>,
  outputName: string,
  frameRate?: number,
) {
  if (!inputs.length || inputs.length !== inputNames.length) throw new Error("Invalid audio input list");
  if (task.audioMaskRanges?.length) {
    return createAudioMaskFfmpegArguments(inputs, inputNames, task, outputName, frameRate);
  }
  const concat = inputs.length > 1;
  const requestedRate = resolveAudioSampleRate(task.audioSampleRate, "aac");
  const outputRate = requestedRate === "source" ? (concat ? 48_000 : undefined) : requestedRate;
  const quantized = frameRateValidation(frameRate) ? quantizeRangesToFrameGrid(inputs, frameRate!) : undefined;
  const args = inputNames.flatMap((name) => ["-i", name]);
  const filters = inputs.map((input, index) => {
    const end = quantized ? quantized[index].quantizedEnd : input.end;
    const duration = Math.max(0, end - input.start);
    const chain = [
      `atrim=start=${formatSeconds(input.start)}:end=${formatSeconds(end)}`,
      "asetpts=PTS-STARTPTS",
    ];
    if (concat) {
      const rate = outputRate || 48_000;
      chain.push(`aresample=${rate}`, `aformat=sample_fmts=fltp:sample_rates=${rate}:channel_layouts=stereo`);
      if (index > 0 && duration > MIN_FADE_DURATION_SECONDS) {
        chain.push(`afade=t=in:st=0:d=${HYBRID_AUDIO_FADE_SECONDS}`);
      }
      if (index < inputs.length - 1 && duration > MIN_FADE_DURATION_SECONDS) {
        chain.push(`afade=t=out:st=${formatSeconds(duration - HYBRID_AUDIO_FADE_SECONDS)}:d=${HYBRID_AUDIO_FADE_SECONDS}`);
      }
    } else if (outputRate) {
      chain.push(`aresample=${outputRate}`, `aformat=sample_fmts=fltp:sample_rates=${outputRate}`);
    } else {
      chain.push("aresample=async=0:first_pts=0", "aformat=sample_fmts=fltp");
    }
    return `[${index}:a:0]${chain.join(",")}[a${index}]`;
  });
  const outputLabel = concat ? "hybrid-audio" : "a0";
  if (concat) filters.push(`${inputs.map((_, index) => `[a${index}]`).join("")}concat=n=${inputs.length}:v=0:a=1[${outputLabel}]`);
  args.push(
    "-filter_complex", filters.join(";"),
    "-map", `[${outputLabel}]`,
    "-vn", "-c:a", "aac", "-b:a", task.audioBitrate,
    "-movflags", "+faststart", outputName,
  );
  return args;
}

export function createAudioConcatFfmpegArguments(
  inputs: readonly Pick<VideoWorkerInput, "start" | "end">[],
  inputNames: readonly string[],
  task: Extract<VideoTask, { kind: "audio" }>,
  outputName: string,
) {
  if (!inputs.length || inputs.length !== inputNames.length) throw new Error("Invalid audio input list");
  const requestedRate = task.sampleRate === "source"
    ? 48_000
    : resolveAudioSampleRate(task.sampleRate, task.format === "mp3" ? "mp3" : "aac");
  const sampleRate = requestedRate === "source" ? 48_000 : requestedRate;
  const filters: string[] = [];
  inputs.forEach((input, index) => {
    const duration = Math.max(0.05, input.end - input.start);
    const chain = [
      `atrim=start=${formatSeconds(input.start)}:end=${formatSeconds(input.end)}`,
      "asetpts=PTS-STARTPTS",
    ];
    if (inputs.length > 1) {
      if (index > 0 && duration > MIN_FADE_DURATION_SECONDS) chain.push(`afade=t=in:st=0:d=${HYBRID_AUDIO_FADE_SECONDS}`);
      if (index < inputs.length - 1 && duration > MIN_FADE_DURATION_SECONDS) chain.push(`afade=t=out:st=${formatSeconds(duration - HYBRID_AUDIO_FADE_SECONDS)}:d=${HYBRID_AUDIO_FADE_SECONDS}`);
    }
    chain.push(`aresample=${sampleRate}`, `aformat=sample_fmts=fltp:sample_rates=${sampleRate}:channel_layouts=stereo`);
    const label = inputs.length > 1 ? `[a${index}]` : "[audio-concat]";
    filters.push(`[${index}:a:0]${chain.join(",")}${label}`);
  });
  if (inputs.length > 1) {
    filters.push(`${inputs.map((_, index) => `[a${index}]`).join("")}concat=n=${inputs.length}:v=0:a=1[audio-concat]`);
  }
  const args = [
    ...inputNames.flatMap((name) => ["-i", name]),
    "-filter_complex", filters.join(";"),
    "-map", "[audio-concat]",
    "-vn",
  ];
  if (task.format === "wav") args.push("-c:a", "pcm_s16le");
  else args.push("-c:a", task.format === "mp3" ? "libmp3lame" : "aac", "-b:a", task.bitrate);
  args.push("-ar", String(sampleRate), outputName);
  return args;
}

export function createAudioMaskFfmpegArguments(
  inputs: readonly Pick<VideoWorkerInput, "start" | "end">[],
  inputNames: readonly string[],
  task: Extract<VideoTask, { kind: "encode" }>,
  outputName: string,
  frameRate?: number,
) {
  if (!inputs.length || inputs.length !== inputNames.length) throw new Error("Invalid audio input list");
  const quantized = frameRateValidation(frameRate) ? quantizeRangesToFrameGrid(inputs, frameRate!) : undefined;
  const segments = inputs.map((input, index) => {
    const end = quantized ? quantized[index].quantizedEnd : input.end;
    return { start: input.start, end, duration: Math.max(0, end - input.start) };
  });
  const totalDuration = segments.reduce((sum, segment) => sum + segment.duration, 0);
  if (!Number.isFinite(totalDuration) || totalDuration <= 0) throw new Error("Invalid audio mask timeline");
  const defaultStyle = task.audioMaskStyle ?? "mute";
  const resolvedMasks = resolveMaskRangesToOutputTimeline(
    task.audioMaskRanges,
    defaultStyle,
    segments.map((segment) => segment.duration),
  );
  const masks = normalizeMaskRanges(resolvedMasks, totalDuration, defaultStyle);
  const keep = computeComplementSegments(masks, totalDuration);
  const pieces: Array<{ start: number; end: number; mask: boolean; style?: VideoAudioMaskStyle }> = [
    ...keep.map((range) => ({ ...range, mask: false })),
    ...masks.map((range) => ({ ...range, mask: true })),
  ].sort((left, right) => left.start - right.start || left.end - right.end);
  const filters: string[] = [];
  const sourceLabels = pieces.map(() => "");
  const sourcePieceIndices = pieces
    .map((piece, index) => piece.mask && piece.style === "bleep" ? -1 : index)
    .filter((index) => index >= 0);
  const baseLabel = inputs.length > 1 ? "[base-audio]" : "[base0]";
  if (sourcePieceIndices.length > 0) {
    inputs.forEach((input, index) => {
      const segment = segments[index];
      const chain = [
        "aresample=48000:async=1:first_pts=0",
        "aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo",
        `apad=whole_dur=${formatSeconds(segment.end)}`,
        `atrim=start=${formatSeconds(segment.start)}:end=${formatSeconds(segment.end)}`,
        "asetpts=PTS-STARTPTS",
      ];
      filters.push(`[${index}:a:0]${chain.join(",")}[base${index}]`);
    });
    if (inputs.length > 1) {
      filters.push(`${inputs.map((_, index) => `[base${index}]`).join("")}concat=n=${inputs.length}:v=0:a=1[base-audio]`);
    }
    if (sourcePieceIndices.length > 1) {
      filters.push(`${baseLabel}asplit=${sourcePieceIndices.length}${sourcePieceIndices.map((index) => `[piece${index}]`).join("")}`);
      sourcePieceIndices.forEach((pieceIndex) => { sourceLabels[pieceIndex] = `[piece${pieceIndex}]`; });
    } else {
      sourceLabels[sourcePieceIndices[0]] = baseLabel;
    }
  }
  pieces.forEach((piece, index) => {
    const duration = Math.max(0, piece.end - piece.start);
    if (piece.mask) {
      if (piece.style === "bleep") {
        const chain = [
          `sine=frequency=1000:sample_rate=48000:duration=${formatSeconds(duration)}`,
          "aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo",
          "volume=2.0",
        ];
        if (duration > MIN_FADE_DURATION_SECONDS) {
          chain.push(
            `afade=t=in:st=0:d=${HYBRID_AUDIO_FADE_SECONDS}`,
            `afade=t=out:st=${formatSeconds(duration - HYBRID_AUDIO_FADE_SECONDS)}:d=${HYBRID_AUDIO_FADE_SECONDS}`,
          );
        }
        filters.push(`${chain.join(",")}[mask-piece-${index}]`);
        return;
      }
      const chain = [
        `atrim=start=${formatSeconds(piece.start)}:end=${formatSeconds(piece.end)}`,
        "asetpts=PTS-STARTPTS",
        "volume=0",
        "aresample=48000",
        "aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo",
      ];
      filters.push(`${sourceLabels[index]}${chain.join(",")}[mask-piece-${index}]`);
      return;
    }
    const chain = [
      `atrim=start=${formatSeconds(piece.start)}:end=${formatSeconds(piece.end)}`,
      "asetpts=PTS-STARTPTS",
    ];
    if (duration > MIN_FADE_DURATION_SECONDS) {
      if (pieces[index - 1]?.mask) chain.push(`afade=t=in:st=0:d=${HYBRID_AUDIO_FADE_SECONDS}`);
      if (pieces[index + 1]?.mask) chain.push(`afade=t=out:st=${formatSeconds(duration - HYBRID_AUDIO_FADE_SECONDS)}:d=${HYBRID_AUDIO_FADE_SECONDS}`);
    }
    chain.push(
      "aresample=48000",
      "aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo",
    );
    filters.push(`${sourceLabels[index]}${chain.join(",")}[mask-piece-${index}]`);
  });
  filters.push(`${pieces.map((_, index) => `[mask-piece-${index}]`).join("")}concat=n=${pieces.length}:v=0:a=1[hybrid-audio]`);
  return [
    ...inputNames.flatMap((name) => ["-i", name]),
    "-filter_complex", filters.join(";"),
    "-map", "[hybrid-audio]",
    "-vn", "-c:a", "aac", "-b:a", task.audioBitrate,
    "-movflags", "+faststart", outputName,
  ];
}

export function createAudioMaskFilterGraph(
  ranges: readonly VideoAudioMaskRange[],
  style: VideoAudioMaskStyle,
  duration: number,
  sourceLabel = "[0:a:0]",
) {
  const totalDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
  if (totalDuration <= 0) throw new Error("Invalid audio mask timeline");
  const masks = normalizeMaskRanges(ranges, totalDuration, style);
  const keep = computeComplementSegments(masks, totalDuration);
  const pieces: Array<{ start: number; end: number; mask: boolean; style?: VideoAudioMaskStyle }> = [
    ...keep.map((range) => ({ ...range, mask: false })),
    ...masks.map((range) => ({ ...range, mask: true })),
  ].sort((left, right) => left.start - right.start || left.end - right.end);
  const filters: string[] = [];
  const sourceLabels = pieces.map(() => "");
  const sourcePieceIndices = pieces
    .map((piece, index) => piece.mask && piece.style === "bleep" ? -1 : index)
    .filter((index) => index >= 0);
  if (sourcePieceIndices.length > 0) {
    filters.push(`${sourceLabel}aresample=48000:async=1:first_pts=0,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,apad=whole_dur=${formatSeconds(totalDuration)},atrim=start=0:end=${formatSeconds(totalDuration)},asetpts=PTS-STARTPTS[mask-base]`);
    if (sourcePieceIndices.length > 1) {
      filters.push(`[mask-base]asplit=${sourcePieceIndices.length}${sourcePieceIndices.map((index) => `[mask${index}]`).join("")}`);
      sourcePieceIndices.forEach((pieceIndex) => { sourceLabels[pieceIndex] = `[mask${pieceIndex}]`; });
    } else {
      sourceLabels[sourcePieceIndices[0]] = "[mask-base]";
    }
  }
  pieces.forEach((piece, index) => {
    const pieceDuration = Math.max(0, piece.end - piece.start);
    if (piece.mask) {
      if (piece.style === "bleep") {
        const chain = [
          `sine=frequency=1000:sample_rate=48000:duration=${formatSeconds(pieceDuration)}`,
          "aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo",
          "volume=2.0",
        ];
        if (pieceDuration > MIN_FADE_DURATION_SECONDS) {
          chain.push(
            `afade=t=in:st=0:d=${HYBRID_AUDIO_FADE_SECONDS}`,
            `afade=t=out:st=${formatSeconds(pieceDuration - HYBRID_AUDIO_FADE_SECONDS)}:d=${HYBRID_AUDIO_FADE_SECONDS}`,
          );
        }
        filters.push(`${chain.join(",")}[mask-piece-${index}]`);
        return;
      }
      filters.push(`${sourceLabels[index]}atrim=start=${formatSeconds(piece.start)}:end=${formatSeconds(piece.end)},asetpts=PTS-STARTPTS,volume=0,aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[mask-piece-${index}]`);
      return;
    }
    const chain = [
      `atrim=start=${formatSeconds(piece.start)}:end=${formatSeconds(piece.end)}`,
      "asetpts=PTS-STARTPTS",
    ];
    if (pieceDuration > MIN_FADE_DURATION_SECONDS) {
      if (pieces[index - 1]?.mask) chain.push(`afade=t=in:st=0:d=${HYBRID_AUDIO_FADE_SECONDS}`);
      if (pieces[index + 1]?.mask) chain.push(`afade=t=out:st=${formatSeconds(pieceDuration - HYBRID_AUDIO_FADE_SECONDS)}:d=${HYBRID_AUDIO_FADE_SECONDS}`);
    }
    chain.push("aresample=48000", "aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo");
    filters.push(`${sourceLabels[index]}${chain.join(",")}[mask-piece-${index}]`);
  });
  filters.push(`${pieces.map((_, index) => `[mask-piece-${index}]`).join("")}concat=n=${pieces.length}:v=0:a=1[masked-audio]`);
  return filters.join(";");
}

function normalizeMaskRanges(
  ranges: readonly VideoAudioMaskRange[],
  duration: number,
  defaultStyle: VideoAudioMaskStyle,
): Array<{ start: number; end: number; style: VideoAudioMaskStyle }> {
  const minimumLength = Math.min(MIN_VIDEO_RANGE_SECONDS, duration);
  const cleaned = ranges
    .map((range) => ({
      start: Math.min(duration, Math.max(0, Number.isFinite(range.start) ? range.start : 0)),
      end: Math.min(duration, Math.max(0, Number.isFinite(range.end) ? range.end : 0)),
      style: range.style ?? defaultStyle,
    }))
    .filter((range) => range.end - range.start >= minimumLength)
    .sort((left, right) => left.start - right.start || left.end - right.end);
  const merged: Array<{ start: number; end: number; style: VideoAudioMaskStyle }> = [];
  for (const range of cleaned) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end + 1e-9) {
      if (last.style === range.style) {
        last.end = Math.max(last.end, range.end);
        continue;
      }
      const trimmedStart = last.end;
      if (range.end - trimmedStart >= minimumLength) {
        merged.push({ start: trimmedStart, end: range.end, style: range.style });
      }
      continue;
    }
    merged.push({ ...range });
  }
  return merged;
}

function frameRateValidation(frameRate: number | undefined): frameRate is number {
  return typeof frameRate === "number" && Number.isFinite(frameRate) && frameRate > 0 && frameRate <= 240;
}

function formatSeconds(value: number) {
  return value.toFixed(6);
}
