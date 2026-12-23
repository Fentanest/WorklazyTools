import type { VideoCodec, VideoSmartBitratePreset, VideoTimeRange } from "./types";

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

export function resolveSmartVideoBitrate(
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
  const rounded = Math.round(scaled * 10) / 10;
  return `${rounded}M`;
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
