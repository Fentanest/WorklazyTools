import { createFile, type ISOFile, type MP4BoxBuffer, type Movie, type Sample, type Track } from "mp4box";
import { parsedVideoTrackFrameRate } from "./videoWebCodecs.ts";

export interface LightweightMp4Metadata {
  duration: number;
  width: number;
  height: number;
  frameRate?: number;
  rotation: number;
  keyframes: number[];
}

const LIGHTWEIGHT_PROBE_CHUNK_BYTES = 1024 * 1024;

interface EditLike {
  media_time?: number;
  media_rate_integer?: number;
  media_rate_fraction?: number;
}

interface VideoInfoLike {
  width?: number;
  height?: number;
}

export async function probeMp4MetadataLightweight(
  file: File,
  signal?: AbortSignal,
): Promise<LightweightMp4Metadata | null> {
  if (!file.size || !isMp4FamilyName(file.name)) return null;
  try {
    throwIfAborted(signal);
    const parser = createFile(false) as ISOFile<unknown, unknown>;
    let info: Movie | undefined;
    let parserFailed = false;
    parser.onReady = (movie) => { info = movie; };
    parser.onError = () => { parserFailed = true; };
    let offset = 0;
    while (!info && offset < file.size) {
      throwIfAborted(signal);
      const end = Math.min(file.size, offset + LIGHTWEIGHT_PROBE_CHUNK_BYTES);
      const buffer = await readSlice(file, offset, end, signal) as MP4BoxBuffer;
      buffer.fileStart = offset;
      const nextOffset = parser.appendBuffer(buffer, end === file.size);
      if (parserFailed && !info) break;
      offset = Number.isFinite(nextOffset) && nextOffset > offset ? Math.min(file.size, nextOffset) : end;
    }
    if (!info) {
      parser.flush();
      if (!info) return null;
    }
    const videoTrack = info.videoTracks?.[0];
    if (!videoTrack) return null;
    const videoInfo = (videoTrack as unknown as { video?: VideoInfoLike }).video;
    const width = Number(videoInfo?.width ?? videoTrack.track_width ?? 0);
    const height = Number(videoInfo?.height ?? videoTrack.track_height ?? 0);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
    const movieDuration = info.timescale > 0 && info.duration ? info.duration / info.timescale : 0;
    const trackDuration = videoTrack.timescale > 0 && videoTrack.duration ? videoTrack.duration / videoTrack.timescale : 0;
    const duration = movieDuration > 0 ? movieDuration : trackDuration;
    if (!Number.isFinite(duration) || duration <= 0) return null;
    const samples = safeTrackSamples(parser, videoTrack);
    const frameRate = parsedVideoTrackFrameRate(samples.map((sample) => ({
      duration: sample.duration,
      timescale: sample.timescale,
    })));
    const mediaTimeOffsetSeconds = safeMediaTimeOffsetSeconds(videoTrack);
    const keyframes = Array.from(new Set(samples
      .filter((sample) => Boolean((sample as Sample & { is_sync?: boolean }).is_sync))
      .map((sample) => sample.cts / sample.timescale - mediaTimeOffsetSeconds)
      .filter((value) => Number.isFinite(value) && value >= 0)))
      .sort((left, right) => left - right);
    return {
      duration,
      width,
      height,
      frameRate,
      rotation: 0,
      keyframes,
    };
  } catch (error) {
    if (isAbortError(error)) throw error;
    return null;
  }
}

function safeTrackSamples(parser: ISOFile<unknown, unknown>, track: Track) {
  try {
    return parser.getTrackSamplesInfo(track.id) ?? [];
  } catch {
    return [];
  }
}

function safeMediaTimeOffsetSeconds(track: Track) {
  const edits = ((track as unknown as { edits?: EditLike[] }).edits) ?? [];
  if (edits.length !== 1) return 0;
  const edit = edits[0];
  if (!Number.isFinite(edit.media_time) || edit.media_time! < 0) return 0;
  if ((edit.media_rate_integer ?? 1) !== 1 || (edit.media_rate_fraction ?? 0) !== 0) return 0;
  return track.timescale > 0 ? edit.media_time! / track.timescale : 0;
}

function isMp4FamilyName(name: string) {
  const extension = name.split(".").pop()?.toLowerCase();
  return extension === "mp4" || extension === "mov" || extension === "m4v";
}

async function readSlice(file: File, start: number, end: number, signal?: AbortSignal) {
  throwIfAborted(signal);
  const buffer = await file.slice(start, end).arrayBuffer();
  throwIfAborted(signal);
  return buffer;
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException("Canceled", "AbortError");
}

function isAbortError(error: unknown) {
  return error instanceof DOMException && error.name === "AbortError";
}
