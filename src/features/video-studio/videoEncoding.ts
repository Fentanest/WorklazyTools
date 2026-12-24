import type { VideoCodec, VideoMaskRange, VideoMaskStyle, VideoSmartBitratePreset, VideoTask, VideoTimeRange } from "./types";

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

export interface FfmpegVideoStreamInfo {
  codec: string;
  profile?: string;
  pixelFormat?: string;
  width: number;
  height: number;
  frameRate?: number;
}

export interface FfmpegAudioStreamInfo {
  codec: string;
  profile?: string;
  sampleRate?: number;
  channels?: number;
  channelLayout?: string;
}

export interface FfmpegInputStreamInfo {
  video?: FfmpegVideoStreamInfo;
  audio?: FfmpegAudioStreamInfo;
}

export interface ConcatAudioNormalizationAnalysis {
  anyHasAudio: boolean;
  hasSilentInput: boolean;
  hasMismatchedAudio: boolean;
  requiresNormalization: boolean;
}

const CHANNEL_COUNTS_BY_LAYOUT: Record<string, number> = {
  mono: 1,
  stereo: 2,
  "2.1": 3,
  "3.0": 3,
  "4.0": 4,
  quad: 4,
  "5.0": 5,
  "5.1": 6,
  "5.1(side)": 6,
  "5.1(back)": 6,
  "6.1": 7,
  "7.1": 8,
};

export function parseFfmpegInputStreamInfo(lines: readonly string[]): FfmpegInputStreamInfo {
  const result: FfmpegInputStreamInfo = {};
  for (const line of lines) {
    if (!result.video && /Video:/i.test(line)) {
      const codecMatch = line.match(/Video:\s*([A-Za-z0-9_+-]+)(?:\s*\(([^)]*)\))?/i);
      if (codecMatch) {
        const dimensions = line.match(/(\d{2,5})x(\d{2,5})/);
        if (dimensions) {
          const beforeDimensions = line.slice(0, dimensions.index ?? 0);
          const pixelMatch = beforeDimensions.match(/\b(yuvj?[a-z0-9_]+|nv\d+[a-z0-9_]*|p010[a-z0-9_]*|p016[a-z0-9_]*|rgb[a-z0-9_]*|bgr[a-z0-9_]*|gray[a-z0-9_]*)\b/i);
          result.video = {
            codec: codecMatch[1].toLowerCase(),
            ...(codecMatch[2] ? { profile: codecMatch[2].trim() } : {}),
            ...(pixelMatch ? { pixelFormat: pixelMatch[1].toLowerCase() } : {}),
            width: Number(dimensions[1]),
            height: Number(dimensions[2]),
            ...(parseFfmpegFrameRateFromLogs([line]) !== undefined ? { frameRate: parseFfmpegFrameRateFromLogs([line]) } : {}),
          };
        }
      }
      continue;
    }
    if (!result.audio && /Audio:/i.test(line)) {
      const codecMatch = line.match(/Audio:\s*([A-Za-z0-9_+-]+)(?:\s*\(([^)]*)\))?/i);
      if (!codecMatch) continue;
      const sampleRateMatch = line.match(/(\d+)\s*Hz/i);
      const layoutMatch = line.match(/,\s*(\d+)\s*Hz,\s*([^,]+)/i);
      const layout = layoutMatch ? layoutMatch[2].trim().replace(/\s+/g, " ") : undefined;
      const channelsMatch = layout ? layout.match(/(\d+)\s*channels?/i) : null;
      const channelCount = channelsMatch ? Number(channelsMatch[1]) : layout ? CHANNEL_COUNTS_BY_LAYOUT[layout.toLowerCase()] : undefined;
      result.audio = {
        codec: codecMatch[1].toLowerCase(),
        ...(codecMatch[2] ? { profile: codecMatch[2].trim() } : {}),
        ...(sampleRateMatch ? { sampleRate: Number(sampleRateMatch[1]) } : {}),
        ...(Number.isFinite(channelCount) && (channelCount ?? 0) > 0 ? { channels: channelCount } : {}),
        ...(layout ? { channelLayout: layout } : {}),
      };
    }
  }
  return result;
}

export function analyzeConcatAudioNormalization(streams: readonly FfmpegInputStreamInfo[]): ConcatAudioNormalizationAnalysis {
  const audioStreams = streams.map((stream) => stream.audio).filter((audio): audio is FfmpegAudioStreamInfo => Boolean(audio));
  const anyHasAudio = audioStreams.length > 0;
  const hasSilentInput = anyHasAudio && audioStreams.length < streams.length;
  let hasMismatchedAudio = false;
  if (audioStreams.length > 0) {
    const first = audioStreams[0];
    if (!(first.sampleRate && first.sampleRate > 0) || !(first.channels && first.channels > 0)) hasMismatchedAudio = true;
    for (const audio of audioStreams.slice(1)) {
      if (
        !(audio.sampleRate && audio.sampleRate > 0)
        || !(audio.channels && audio.channels > 0)
        || audio.codec !== first.codec
        || audio.sampleRate !== first.sampleRate
        || audio.channels !== first.channels
      ) {
        hasMismatchedAudio = true;
      }
    }
  }
  return {
    anyHasAudio,
    hasSilentInput,
    hasMismatchedAudio,
    requiresNormalization: anyHasAudio && (hasSilentInput || hasMismatchedAudio),
  };
}

export interface CopyConcatMp4VideoSignature {
  codec: string;
  sampleEntry: string;
  width: number;
  height: number;
  avcC?: string;
  hvcC?: string;
}

export interface CopyConcatVideoStreamDescriptor {
  streamInfo: FfmpegInputStreamInfo;
  mp4Signature?: CopyConcatMp4VideoSignature | null;
  parameterSetSignature?: string;
}

export function extractVideoParameterSetSignature(lines: readonly string[]): string | undefined {
  const signatureLines: string[] = [];
  let collecting = false;
  for (const rawLine of lines) {
    const prefixed = rawLine.match(/^\[[^\]]*\]\s?(.*)$/);
    const content = (prefixed ? prefixed[1] : rawLine).replace(/\s+$/, "");
    const trimmed = content.trim();
    if (!trimmed) continue;
    if (/^[A-Za-z][A-Za-z0-9 /_-]*$/.test(trimmed)) {
      collecting = trimmed === "Video Parameter Set"
        || trimmed === "Sequence Parameter Set"
        || trimmed === "Picture Parameter Set";
      if (collecting) signatureLines.push(trimmed);
      continue;
    }
    if (collecting) signatureLines.push(trimmed.replace(/\s+/g, " "));
  }
  return signatureLines.length ? signatureLines.join("\n") : undefined;
}

export function areCopyConcatVideoStreamsCompatible(streams: readonly CopyConcatVideoStreamDescriptor[]) {
  if (streams.length <= 1) return true;
  const first = streams[0];
  const firstVideo = first.streamInfo.video;
  if (!firstVideo) return false;
  for (const descriptor of streams.slice(1)) {
    const video = descriptor.streamInfo.video;
    if (!video) return false;
    if (
      video.codec !== firstVideo.codec
      || (video.profile ?? "") !== (firstVideo.profile ?? "")
      || (video.pixelFormat ?? "") !== (firstVideo.pixelFormat ?? "")
      || video.width !== firstVideo.width
      || video.height !== firstVideo.height
    ) {
      return false;
    }
  }
  const mp4Signatures = streams.map((descriptor) => descriptor.mp4Signature);
  if (mp4Signatures.every((signature): signature is CopyConcatMp4VideoSignature => Boolean(signature))) {
    const base = mp4Signatures[0];
    for (const signature of mp4Signatures.slice(1)) {
      if (
        signature.codec !== base.codec
        || signature.sampleEntry !== base.sampleEntry
        || signature.width !== base.width
        || signature.height !== base.height
        || (signature.avcC ?? "") !== (base.avcC ?? "")
        || (signature.hvcC ?? "") !== (base.hvcC ?? "")
      ) {
        return false;
      }
    }
    return true;
  }
  if (firstVideo.codec === "hevc" || firstVideo.codec === "h264") {
    const baseParameterSet = first.parameterSetSignature;
    if (!baseParameterSet) return false;
    for (const descriptor of streams.slice(1)) {
      if (!descriptor.parameterSetSignature || descriptor.parameterSetSignature !== baseParameterSet) return false;
    }
  }
  return true;
}

export function createSilentAudioInputArguments(durationSeconds: number) {
  const duration = Math.max(0.001, Number.isFinite(durationSeconds) ? durationSeconds : 0.001);
  return [
    "-f", "lavfi",
    "-t", duration.toFixed(6),
    "-i", "anullsrc=channel_layout=stereo:sample_rate=48000",
  ];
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
  const defaultStyle = task.videoMaskStyle ?? "blackout";
  const masks = duration && duration > 0 ? normalizeVideoMaskRanges(task.videoMaskRanges ?? [], duration, defaultStyle) : [];
  if (!masks.length) {
    return `fps=${task.fps},${scale},split[s0][s1];[s0]palettegen=max_colors=192[p];[s1][p]paletteuse=dither=sierra2_4a`;
  }
  if (masks.every((range) => range.style === "blackout")) {
    return `${createBlackoutDrawboxFilter(masks)},fps=${task.fps},${scale},split[s0][s1];[s0]palettegen=max_colors=192[p];[s1][p]paletteuse=dither=sierra2_4a`;
  }
  const filters = [
    buildVideoMaskFilterGraph(masks, defaultStyle, duration!, "[0:v:0]", "[vout]"),
    `[vout]fps=${task.fps},${scale},split[s0][s1]`,
    "[s0]palettegen=max_colors=192[p]",
    "[s1][p]paletteuse=dither=sierra2_4a",
  ];
  return filters.join(";");
}

export function normalizeVideoMaskRanges(
  ranges: readonly VideoMaskRange[],
  duration: number,
  defaultStyle: VideoMaskStyle = "blackout",
): Array<{ start: number; end: number; style: VideoMaskStyle }> {
  const minimumLength = Math.min(0.05, duration);
  const cleaned = ranges
    .map((range) => ({
      start: Math.min(duration, Math.max(0, Number.isFinite(range.start) ? range.start : 0)),
      end: Math.min(duration, Math.max(0, Number.isFinite(range.end) ? range.end : 0)),
      style: range.style ?? defaultStyle,
    }))
    .filter((range) => range.end - range.start >= minimumLength)
    .sort((left, right) => left.start - right.start || left.end - right.end);
  const merged: Array<{ start: number; end: number; style: VideoMaskStyle }> = [];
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

type ResolvedVideoMaskPiece =
  | { kind: "normal"; start: number; end: number }
  | { kind: "blackout"; start: number; end: number }
  | { kind: "freeze-first"; start: number; end: number }
  | { kind: "normal-then-freeze"; start: number; freezeStart: number; end: number }
  | { kind: "prev-frame-freeze"; start: number; end: number };

export function buildVideoMaskFilterGraph(
  ranges: readonly VideoMaskRange[],
  defaultStyle: VideoMaskStyle,
  duration: number,
  inputLabel: string,
  outputLabel: string,
) {
  const masks = normalizeVideoMaskRanges(ranges, duration, defaultStyle);
  const keep = complementRanges(masks, duration);
  const rawPieces: Array<{ kind: "normal" | VideoMaskStyle; start: number; end: number }> = [
    ...keep.map((range) => ({ kind: "normal" as const, start: range.start, end: range.end })),
    ...masks.map((range) => ({ kind: range.style, start: range.start, end: range.end })),
  ].sort((left, right) => left.start - right.start || left.end - right.end);

  const pieces: ResolvedVideoMaskPiece[] = [];
  for (const piece of rawPieces) {
    if (piece.kind === "normal" || piece.kind === "blackout") {
      pieces.push({ kind: piece.kind, start: piece.start, end: piece.end });
      continue;
    }
    if (piece.start <= 1e-6) {
      pieces.push({ kind: "freeze-first", start: piece.start, end: piece.end });
      continue;
    }
    const previous = pieces[pieces.length - 1];
    if (previous && previous.kind === "normal" && Math.abs(previous.end - piece.start) <= 1e-6) {
      pieces[pieces.length - 1] = {
        kind: "normal-then-freeze",
        start: previous.start,
        freezeStart: piece.start,
        end: piece.end,
      };
      continue;
    }
    pieces.push({ kind: "prev-frame-freeze", start: piece.start, end: piece.end });
  }

  const formatPieceFilter = (piece: ResolvedVideoMaskPiece, source: string, sink: string) => {
    if (piece.kind === "normal") {
      return `${source}trim=start=${piece.start.toFixed(6)}:end=${piece.end.toFixed(6)},setpts=PTS-STARTPTS${sink}`;
    }
    if (piece.kind === "blackout") {
      return `${source}trim=start=${piece.start.toFixed(6)}:end=${piece.end.toFixed(6)},setpts=PTS-STARTPTS,drawbox=x=0:y=0:w=iw:h=ih:color=black@1:t=fill${sink}`;
    }
    if (piece.kind === "normal-then-freeze") {
      const freezeDuration = Math.max(0.001, piece.end - piece.freezeStart);
      const totalPieceDuration = Math.max(0.001, piece.end - piece.start);
      return `${source}trim=start=${piece.start.toFixed(6)}:end=${piece.freezeStart.toFixed(6)},setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=${freezeDuration.toFixed(6)},trim=duration=${totalPieceDuration.toFixed(6)},setpts=PTS-STARTPTS${sink}`;
    }
    if (piece.kind === "prev-frame-freeze") {
      const grabStart = Math.max(0, piece.start - 1);
      const grabDuration = Math.max(0.001, piece.start - grabStart);
      const freezeDuration = Math.max(0.001, piece.end - piece.start);
      return `${source}trim=start=${grabStart.toFixed(6)}:end=${piece.start.toFixed(6)},setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=${freezeDuration.toFixed(6)},trim=start=${grabDuration.toFixed(6)}:duration=${freezeDuration.toFixed(6)},setpts=PTS-STARTPTS${sink}`;
    }
    const pieceDuration = Math.max(0.001, piece.end - piece.start);
    return `${source}trim=start=${piece.start.toFixed(6)}:end=${piece.end.toFixed(6)},setpts=PTS-STARTPTS,select=eq(n\\,0),setpts=PTS-STARTPTS,loop=loop=-1:size=1:start=0,trim=duration=${pieceDuration.toFixed(6)},setpts=PTS-STARTPTS${sink}`;
  };

  if (pieces.length === 1) {
    return formatPieceFilter(pieces[0], inputLabel, outputLabel);
  }
  const filters: string[] = [];
  filters.push(`${inputLabel}split=${pieces.length}${pieces.map((_, index) => `[vs${index}]`).join("")}`);
  pieces.forEach((piece, index) => {
    filters.push(formatPieceFilter(piece, `[vs${index}]`, `[vp${index}]`));
  });
  filters.push(`${pieces.map((_, index) => `[vp${index}]`).join("")}concat=n=${pieces.length}:v=1:a=0${outputLabel}`);
  return filters.join(";");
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

export function createGifConcatSegmentFilter(
  task: Extract<VideoTask, { kind: "gif" }>,
  width: number,
  height: number,
  duration: number,
): { kind: "vf" | "filter_complex"; filter: string } {
  const scalePad = `scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1`;
  const defaultStyle = task.videoMaskStyle ?? "blackout";
  const masks = task.videoMaskRanges?.length ? normalizeVideoMaskRanges(task.videoMaskRanges, duration, defaultStyle) : [];
  if (!masks.length) {
    return { kind: "vf", filter: `fps=${task.fps},${scalePad}` };
  }
  if (masks.every((range) => range.style === "blackout")) {
    return { kind: "vf", filter: `${createBlackoutDrawboxFilter(masks)},fps=${task.fps},${scalePad}` };
  }
  const filter = [
    `[0:v:0]${scalePad}[vbase]`,
    buildVideoMaskFilterGraph(masks, defaultStyle, duration, "[vbase]", "[vmasked]"),
    `[vmasked]fps=${task.fps}[vout]`,
  ].join(";");
  return { kind: "filter_complex", filter };
}

export function createVideoMaskFilter(
  ranges: readonly VideoMaskRange[],
  defaultStyle: VideoMaskStyle,
  duration: number,
  spatialBaseFilter: string,
  concatFrameRate?: number,
): { kind: "vf" | "filter_complex"; filter: string } {
  const masks = normalizeVideoMaskRanges(ranges, duration, defaultStyle);
  const postFps = concatFrameRate && Number.isFinite(concatFrameRate) && concatFrameRate > 0
    ? `fps=${concatFrameRate}`
    : "";
  if (masks.every((range) => range.style === "blackout")) {
    const masked = createBlackoutDrawboxFilter(masks, spatialBaseFilter);
    return { kind: "vf", filter: postFps ? `${masked},${postFps}` : masked };
  }
  const maskInputFilter = spatialBaseFilter || "scale=iw:ih";
  const maskOutputLabel = postFps ? "[vmasked]" : "[vout]";
  const filters = [
    `[0:v:0]${maskInputFilter}[vbase]`,
    buildVideoMaskFilterGraph(masks, defaultStyle, duration, "[vbase]", maskOutputLabel),
    ...(postFps ? [`[vmasked]${postFps}[vout]`] : []),
  ];
  return { kind: "filter_complex", filter: filters.join(";") };
}

export function isVideoInputTrimmed(input: { start: number; end: number; duration: number }) {
  return input.start > 1e-3 || input.end < input.duration - 1e-3;
}

export function shouldCopyVideoAudio(
  task: Extract<VideoTask, { kind: "encode" }>,
  input: { start: number; end: number; duration: number },
  normalizeForConcat = false,
) {
  return task.audioMode === "copy"
    && task.container !== "webm"
    && !normalizeForConcat
    && !isVideoInputTrimmed(input);
}

export type VideoConcatSegmentAudioCodec = "pcm_s16le" | "aac" | "opus" | "mp3" | "copy" | "none";

export interface VideoConcatSegmentFormat {
  extension: string;
  audioCodec: VideoConcatSegmentAudioCodec;
}

export function resolveConcatSegmentFormat(
  task: VideoTask,
  usePcmConcatAudio = shouldUsePcmConcatAudio(task),
): VideoConcatSegmentFormat {
  if (task.kind === "gif") return { extension: "mp4", audioCodec: "none" };
  if (task.kind === "audio") {
    return {
      extension: task.format === "aac" ? "m4a" : task.format,
      audioCodec: task.format === "wav" ? "pcm_s16le" : task.format === "mp3" ? "mp3" : "aac",
    };
  }
  if (usePcmConcatAudio) {
    // MKV accepts H.264/HEVC/AV1/VP9 together with PCM; MOV rejects AV1/VP9 streams.
    return { extension: "mkv", audioCodec: task.audioMode === "remove" ? "none" : "pcm_s16le" };
  }
  if (task.audioMode === "remove") return { extension: task.container, audioCodec: "none" };
  if (task.container === "webm") return { extension: task.container, audioCodec: "opus" };
  return { extension: task.container, audioCodec: task.audioMode === "copy" ? "copy" : "aac" };
}

export function createConcatSegmentAudioEncoderArguments(
  format: VideoConcatSegmentFormat,
  task: Extract<VideoTask, { kind: "encode" }>,
): string[] {
  switch (format.audioCodec) {
    case "none":
      return ["-an"];
    case "copy":
      return ["-c:a", "copy"];
    case "pcm_s16le":
      return ["-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2"];
    case "mp3":
      return ["-c:a", "libmp3lame", "-b:a", task.audioBitrate || "192k", "-ar", "48000", "-ac", "2"];
    case "opus":
    case "aac":
      return [
        "-c:a", format.audioCodec === "opus" ? "libopus" : "aac",
        "-b:a", task.audioBitrate || "192k",
        "-ar", "48000",
        "-ac", "2",
      ];
  }
}

export function appendVideoEncodeAudioArguments(
  args: string[],
  task: Extract<VideoTask, { kind: "encode" }>,
  input: { start: number; end: number; duration: number },
  normalizeForConcat = false,
  concatFormat?: VideoConcatSegmentFormat,
  audioInputLabel = "0:a:0?",
) {
  if (task.audioMode === "remove") {
    args.push("-an");
    return;
  }
  if (shouldCopyVideoAudio(task, input, normalizeForConcat)) {
    args.push(...VIDEO_MASK_AUDIO_COPY_ARGS);
    return;
  }
  if (normalizeForConcat) {
    // Every concat segment uses the task-wide intermediate audio codec so segment streams stay identical.
    const format = concatFormat ?? resolveConcatSegmentFormat(task);
    if (format.audioCodec === "none") {
      args.push("-an");
      return;
    }
    if (format.audioCodec === "copy") {
      args.push(...VIDEO_MASK_AUDIO_COPY_ARGS);
      return;
    }
    args.push("-map", audioInputLabel);
    if (format.audioCodec === "pcm_s16le") args.push("-af", "aresample=48000:async=1:first_pts=0");
    args.push(...createConcatSegmentAudioEncoderArguments(format, task));
    return;
  }
  const audioCodec = task.container === "webm" ? "opus" : "aac";
  const audioBitrate = task.audioBitrate || "192k";
  const sampleRate = resolveAudioSampleRate(task.audioSampleRate, audioCodec);
  const aresample = sampleRate === "source"
    ? "aresample=async=1:first_pts=0"
    : `aresample=${sampleRate}:async=1:first_pts=0`;
  args.push(
    "-map", audioInputLabel,
    "-af", aresample,
    "-c:a", audioCodec === "opus" ? "libopus" : "aac",
    "-b:a", audioBitrate,
  );
  if (sampleRate !== "source") args.push("-ar", String(sampleRate));
}

export function shouldUsePcmConcatAudio(task: VideoTask): task is Extract<VideoTask, { kind: "encode" }> {
  return task.kind === "encode"
    && task.audioMode !== "remove"
    && (task.bitrate !== "copy" || Boolean(task.videoMaskRanges?.length) || Boolean(task.audioMaskRanges?.length));
}

export function createVideoConcatFinalArguments(
  listName: string,
  task: Extract<VideoTask, { kind: "encode" }>,
  outputName: string,
  usePcmConcatAudio: boolean,
) {
  const args = ["-f", "concat", "-safe", "0", "-i", listName];
  if (usePcmConcatAudio) {
    const audioCodec = task.container === "webm" ? "opus" : "aac";
    const audioBitrate = task.audioBitrate || "192k";
    args.push(
      "-map", "0:v:0",
      "-c:v", "copy",
      "-map", "0:a:0?",
      "-c:a", audioCodec === "opus" ? "libopus" : "aac",
      "-b:a", audioBitrate,
      "-ar", "48000",
      "-ac", "2",
    );
    if (task.codec === "hevc" && task.container === "mp4") args.push("-tag:v", "hvc1");
  } else {
    args.push("-c", "copy");
  }
  if (task.container === "mp4") args.push("-movflags", "+faststart");
  args.push(outputName);
  return args;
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
