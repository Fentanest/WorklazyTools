import type { VideoCodec, VideoSmartBitratePreset, VideoTask, VideoTimeRange } from "./types";

export function appendVideoRateControl(args: string[], codec: VideoCodec, bitrate: string, crf: number) {
  if (codec === "vp9") {
    args.push("-b:v", bitrate || "0", "-crf", String(crf), "-row-mt", "1", "-deadline", "good", "-cpu-used", "4");
    return;
  }
  args.push("-preset", "veryfast");
  if (bitrate === "0") {
    args.push("-crf", String(crf));
    return;
  }
  args.push("-b:v", bitrate, "-maxrate", bitrate, "-bufsize", doubleBitrate(bitrate));
}

export function resolveVideoEncodingThreadCount(hardwareConcurrency: number | undefined, _multiThreaded: boolean) {
  const concurrency = hardwareConcurrency || 2;
  return Math.min(4, Math.max(1, concurrency));
}

export function resolveAudioSampleRate(sampleRate: "source" | number, codec: "aac" | "mp3" | "opus") {
  if (sampleRate === "source") return sampleRate;
  if (codec === "opus") return nearest(sampleRate, [8_000, 12_000, 16_000, 24_000, 48_000]);
  if (codec === "mp3") return Math.min(48_000, sampleRate);
  return nearest(sampleRate, [8_000, 11_025, 12_000, 16_000, 22_050, 24_000, 32_000, 44_100, 48_000, 64_000, 88_200, 96_000]);
}

export function resolveConcatFrameRate(frameRates: readonly (number | undefined)[], fallback = 30) {
  const validRates = frameRates.filter((value): value is number => Number.isFinite(value) && (value ?? 0) > 0 && (value ?? 0) <= 240);
  // Re-encoded segments are joined with stream copy, so an unknown-rate batch still needs one shared compatibility rate.
  return validRates.length ? Math.max(...validRates) : fallback;
}

export function parseFfmpegFrameRateFromLogs(lines: readonly string[]): number | undefined {
  for (const line of lines) {
    if (!/Video:/i.test(line)) continue;
    const match = line.match(/(\d+(?:\.\d+)?)\s*fps\b/i) ?? line.match(/(\d+(?:\.\d+)?)\s*tbr\b/i);
    if (!match) continue;
    const value = Number(match[1]);
    if (Number.isFinite(value) && value > 0 && value <= 240) return value;
  }
  return undefined;
}

export function resolveSmartVideoBitrateMbps(
  preset: VideoSmartBitratePreset,
  width: number,
  height: number,
  frameRate = 30,
) {
  const baseMbps = preset === "smart-high" ? 10 : preset === "smart-compact" ? 3 : 6;
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 1920;
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 1080;
  const areaRatio = Math.max(0.01, (safeWidth * safeHeight) / (1920 * 1080));
  const fpsScale = Number.isFinite(frameRate) && frameRate > 40 ? 1.35 : 1;
  const scaled = Math.min(45, Math.max(0.8, baseMbps * Math.pow(areaRatio, 0.75) * fpsScale));
  return Math.round(scaled * 10) / 10;
}

export function resolveSmartVideoBitrate(
  preset: VideoSmartBitratePreset,
  width: number,
  height: number,
  frameRate = 30,
) {
  return `${resolveSmartVideoBitrateMbps(preset, width, height, frameRate)}M`;
}

export function createGifFilter(
  task: Extract<VideoTask, { kind: "gif" }>,
  dimensions?: readonly [number, number],
  duration?: number,
) {
  const scale = dimensions ? `scale=${dimensions[0]}:${dimensions[1]}:flags=lanczos` : `scale=min(${task.width}\\,iw):-2:flags=lanczos`;
  const masks = duration && duration > 0 ? normalizeGifMaskRanges(task.videoMaskRanges ?? [], duration) : [];
  if (!masks.length) {
    return `fps=${task.fps},${scale},split[s0][s1];[s0]palettegen=max_colors=192[p];[s1][p]paletteuse=dither=sierra2_4a`;
  }
  if ((task.videoMaskStyle ?? "blackout") === "blackout") {
    return `fps=${task.fps},${scale},${createBlackoutDrawboxFilter(masks)},split[s0][s1];[s0]palettegen=max_colors=192[p];[s1][p]paletteuse=dither=sierra2_4a`;
  }
  const totalDuration = duration!;
  const keep = complementRanges(masks, totalDuration);
  const pieces = [
    ...keep.map((range) => ({ ...range, mask: false })),
    ...masks.map((range) => ({ ...range, mask: true })),
  ].sort((left, right) => left.start - right.start || left.end - right.end);
  const filters: string[] = [];
  filters.push(`[0:v:0]split=${pieces.length}${pieces.map((_, index) => `[vs${index}]`).join("")}`);
  pieces.forEach((piece, index) => {
    if (!piece.mask) {
      filters.push(`[vs${index}]trim=start=${piece.start.toFixed(6)}:end=${piece.end.toFixed(6)},setpts=PTS-STARTPTS[vp${index}]`);
      return;
    }
    const pieceDuration = Math.max(0.001, piece.end - piece.start);
    filters.push(`[vs${index}]trim=start=${piece.start.toFixed(6)}:end=${piece.end.toFixed(6)},setpts=PTS-STARTPTS,select=eq(n\\,0),setpts=PTS-STARTPTS,loop=loop=-1:size=1:start=0,trim=duration=${pieceDuration.toFixed(6)},setpts=PTS-STARTPTS[vp${index}]`);
  });
  filters.push(`${pieces.map((_, index) => `[vp${index}]`).join("")}concat=n=${pieces.length}:v=1:a=0[vout]`);
  filters.push(`[vout]fps=${task.fps},${scale},split[s0][s1]`);
  filters.push("[s0]palettegen=max_colors=192[p]");
  filters.push("[s1][p]paletteuse=dither=sierra2_4a");
  return filters.join(";");
}

function normalizeGifMaskRanges(ranges: readonly VideoTimeRange[], duration: number): VideoTimeRange[] {
  const minimumLength = Math.min(0.05, duration);
  const cleaned = ranges
    .map((range) => ({
      start: Math.min(duration, Math.max(0, Number.isFinite(range.start) ? range.start : 0)),
      end: Math.min(duration, Math.max(0, Number.isFinite(range.end) ? range.end : 0)),
    }))
    .filter((range) => range.end - range.start >= minimumLength)
    .sort((left, right) => left.start - right.start || left.end - right.end);
  const merged: VideoTimeRange[] = [];
  for (const range of cleaned) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end + 1e-9) {
      last.end = Math.max(last.end, range.end);
      continue;
    }
    merged.push({ ...range });
  }
  return merged;
}

function complementRanges(ranges: readonly VideoTimeRange[], duration: number): VideoTimeRange[] {
  const complement: VideoTimeRange[] = [];
  let cursor = 0;
  for (const range of ranges) {
    if (range.start - cursor >= Math.min(0.05, duration) - 1e-9) complement.push({ start: cursor, end: range.start });
    cursor = Math.max(cursor, range.end);
  }
  if (duration - cursor >= Math.min(0.05, duration) - 1e-9) complement.push({ start: cursor, end: duration });
  return complement;
}

export function createBlackoutDrawboxFilter(ranges: readonly Pick<VideoTimeRange, "start" | "end">[], baseFilter = "") {
  const enable = ranges
    .map((range) => `between(t,${range.start.toFixed(6)},${range.end.toFixed(6)})`)
    .join("+") || "0";
  const maskFilter = `drawbox=x=0:y=0:w=iw:h=ih:color=black@1:t=fill:enable='${enable}'`;
  return baseFilter ? `${baseFilter},${maskFilter}` : maskFilter;
}

export const VIDEO_MASK_AUDIO_COPY_ARGS = ["-map", "0:a:0?", "-c:a", "copy"] as const;

export function isSmartBitratePreset(value: string): value is VideoSmartBitratePreset {
  return value === "smart-high" || value === "smart-standard" || value === "smart-compact";
}

export function outputDimensionsForSource(
  width: number,
  height: number,
  aspect: "source" | "9:16" | "1:1" | "16:9",
  resolution: "source" | "1080" | "720" | "480",
) {
  const sourceShortSide = Math.min(width, height);
  const shortSide = even(resolution === "source" ? sourceShortSide : Math.min(sourceShortSide, Number(resolution)));
  if (aspect === "9:16") return [shortSide, even(shortSide * 16 / 9)] as const;
  if (aspect === "1:1") return [shortSide, shortSide] as const;
  if (aspect === "16:9") return [even(shortSide * 16 / 9), shortSide] as const;
  if (width <= height) return [shortSide, even(shortSide * height / width)] as const;
  return [even(shortSide * width / height), shortSide] as const;
}

export function even(value: number) {
  const rounded = Math.max(2, Math.round(value));
  return rounded % 2 === 0 ? rounded : rounded - 1;
}

function doubleBitrate(value: string) {
  const match = value.match(/^(\d+(?:\.\d+)?)([kKmM])$/);
  return match ? `${Number(match[1]) * 2}${match[2].toUpperCase()}` : value;
}

function nearest(value: number, candidates: number[]) {
  return candidates.reduce((best, candidate) => Math.abs(candidate - value) < Math.abs(best - value) ? candidate : best);
}
