import { createFile, type ISOFile, type MP4BoxBuffer, type Movie, type Sample, type Track } from "mp4box";
import { parsedVideoTrackFrameRate } from "./videoWebCodecs.ts";

export interface Mp4VideoTrackSignature {
  codec: string;
  sampleEntry: string;
  width: number;
  height: number;
  avcC?: string;
  hvcC?: string;
}

interface SampleEntryBoxes {
  type?: string;
  avcC?: BoxPosition;
  hvcC?: BoxPosition;
}

interface BoxPosition {
  start?: number;
  size?: number;
  hdr_size?: number;
}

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
    const parsedWidth = Number(videoInfo?.width ?? videoTrack.track_width ?? 0);
    const parsedHeight = Number(videoInfo?.height ?? videoTrack.track_height ?? 0);
    if (!Number.isFinite(parsedWidth) || !Number.isFinite(parsedHeight) || parsedWidth <= 0 || parsedHeight <= 0) return null;
    const rotation = parseRotationFromMatrix(videoTrack.matrix);
    const [width, height] = rotation === 90 || rotation === 270
      ? [parsedHeight, parsedWidth]
      : [parsedWidth, parsedHeight];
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
      rotation,
      keyframes,
    };
  } catch (error) {
    if (isAbortError(error)) throw error;
    return null;
  }
}

export async function probeMp4VideoTrackSignature(
  file: File,
  signal?: AbortSignal,
): Promise<Mp4VideoTrackSignature | null> {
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
    const sampleEntry = safeTrackSamples(parser, videoTrack)[0]?.description as SampleEntryBoxes | undefined;
    if (!sampleEntry?.type) return null;
    const trackCodec = videoTrack.codec ?? "";
    const codec = trackCodec.startsWith("avc1") || trackCodec.startsWith("avc3")
      ? "h264"
      : trackCodec.startsWith("hvc1") || trackCodec.startsWith("hev1") || trackCodec.startsWith("dvh1") || trackCodec.startsWith("dvhe")
        ? "hevc"
        : trackCodec;
    let avcC: string | undefined;
    let hvcC: string | undefined;
    if (codec === "h264") {
      if (!sampleEntry.avcC) return null;
      avcC = bytesToHex(await readMp4BoxPayload(file, sampleEntry.avcC, signal));
    } else if (codec === "hevc") {
      if (!sampleEntry.hvcC) return null;
      hvcC = bytesToHex(await readMp4BoxPayload(file, sampleEntry.hvcC, signal));
    }
    return {
      codec,
      sampleEntry: sampleEntry.type,
      width,
      height,
      ...(avcC ? { avcC } : {}),
      ...(hvcC ? { hvcC } : {}),
    };
  } catch (error) {
    if (isAbortError(error)) throw error;
    return null;
  }
}

export function parseRotationFromMatrix(matrix: ArrayLike<number> | undefined): 0 | 90 | 180 | 270 {
  if (!matrix || matrix.length < 2) return 0;
  const a = Number(matrix[0]);
  const b = Number(matrix[1]);
  if (!Number.isFinite(a) || !Number.isFinite(b) || (a === 0 && b === 0)) return 0;
  const degrees = -Math.atan2(b, a) * 180 / Math.PI;
  const normalized = ((Math.round(degrees / 90) * 90) % 360 + 360) % 360;
  return normalized === 90 || normalized === 180 || normalized === 270 ? normalized : 0;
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

async function readMp4BoxPayload(file: File, box: BoxPosition, signal?: AbortSignal) {
  const start = box.start;
  const size = box.size;
  const headerSize = box.hdr_size ?? 8;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(size) || start! < 0 || size! <= headerSize || start! + size! > file.size) {
    throw new Error("Unavailable MP4 box payload");
  }
  return new Uint8Array(await readSlice(file, start! + headerSize, start! + size!, signal));
}

function bytesToHex(bytes: Uint8Array) {
  let output = "";
  for (const byte of bytes) output += byte.toString(16).padStart(2, "0");
  return output;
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
