import { createFile, type ISOFile, type MP4BoxBuffer, type Movie, type Sample, type Track } from "mp4box";
import { assessDolbyVisionBaseLayer, collectDolbyVisionBaseLayers } from "./videoDolbyVision.ts";
import type { VideoAudioMode, VideoCodec } from "./types.ts";
import type { VideoParserReasonCode, VideoProbeCause } from "./videoProbe.ts";
import type { VideoStreamInputProfile, VideoStreamSampleInfo } from "./videoStreamCopy.ts";
import { reasonError, throwIfAborted } from "./videoStreamCodecUtils.ts";
import { readInputSlice, type VideoStreamIoMetrics } from "./videoStreamIo.ts";
import { readSelectedRecords } from "./videoStreamRecordReader.ts";

export { readInputSlice } from "./videoStreamIo.ts";

const METADATA_CHUNK_BYTES = 1024 * 1024;

export interface SampleEntryLike {
  type?: string;
  avcC?: BoxLike;
  hvcC?: BoxLike;
  dvcC?: BoxLike;
  dvvC?: BoxLike;
  esds?: EsdsLike;
  wave?: { esds?: EsdsLike; esdss?: EsdsLike[] };
}

export interface BoxLike {
  start?: number;
  size?: number;
  hdr_size?: number;
}

export interface DescriptorLike {
  tag?: number;
  data?: Uint8Array;
  descs?: DescriptorLike[];
  findDescriptor?: (tag: number) => DescriptorLike | undefined;
}

export interface EsdsLike {
  esd?: DescriptorLike;
}

export interface TrackEditLike {
  segment_duration?: number;
  media_time?: number;
  media_rate_integer?: number;
  media_rate_fraction?: number;
}

export interface ParsedTrack {
  track: Track;
  samples: VideoStreamSampleInfo[];
  mediaTimeOffsetSeconds: number;
  bitrateBps: number | undefined;
}

export interface ParsedInput {
  file: File;
  profile: VideoStreamInputProfile;
  video: ParsedTrack;
  audio?: ParsedTrack;
  metadataBytesRead: number;
  sourceAudio?: { sampleRate: number; channelCount: number; bitrateBps: number | undefined };
  audioReasonCode?: Extract<VideoParserReasonCode, "AUDIO_CODEC_UNSUPPORTED" | "AUDIO_CONFIGURATION_UNAVAILABLE">;
  dvBaseLayerCompatId?: number;
}

export type VideoParsePurpose = "stream-copy" | "encode" | "hybrid";

export interface HybridAudioPacket {
  data: Uint8Array;
  timestamp: number;
  duration: number;
}

export interface HybridAudioQueue {
  packets: HybridAudioPacket[];
  codecName: string;
  configuration: Uint8Array;
  sampleRate: number;
  channelCount: number;
}

export async function parseInput(
  file: File,
  purpose: VideoParsePurpose,
  audioMode: VideoAudioMode | "hybrid",
  onProgress?: (logicalPosition: number) => void,
  signal?: AbortSignal,
  allowLeadingEmptyEdit = false,
  metrics?: VideoStreamIoMetrics,
): Promise<ParsedInput> {
  if (!file.size) throw reasonError("NOT_ISO_BMFF");
  const parser = createFile(false) as ISOFile<unknown, unknown>;
  let info: Movie | undefined;
  let parserFailure = false;
  parser.onReady = (value) => { info = value; };
  parser.onError = () => { parserFailure = true; };

  let offset = 0;
  let bytesRead = 0;
  const visitedOffsets = new Set<number>();
  while (!info && offset < file.size) {
    throwIfAborted(signal);
    if (visitedOffsets.has(offset)) throw reasonError("NOT_ISO_BMFF");
    visitedOffsets.add(offset);
    const end = Math.min(file.size, offset + METADATA_CHUNK_BYTES);
    const buffer = await readInputSlice(file, offset, end, signal, metrics) as MP4BoxBuffer;
    buffer.fileStart = offset;
    bytesRead += buffer.byteLength;
    const nextOffset = parser.appendBuffer(buffer, end === file.size);
    if (parserFailure && !info) throw reasonError("NOT_ISO_BMFF");
    onProgress?.(Math.min(file.size, Math.max(end, Number.isFinite(nextOffset) ? nextOffset : end)));
    if (info) break;
    offset = Number.isFinite(nextOffset) && nextOffset > offset ? Math.min(file.size, nextOffset) : end;
  }
  if (!info) {
    parser.flush();
    if (!info) throw reasonError("NOT_ISO_BMFF");
  }
  if (info.isFragmented) throw reasonError("FRAGMENTED_INPUT");
  const videoTrack = info.videoTracks[0];
  if (!videoTrack) throw reasonError("VIDEO_TRACK_UNAVAILABLE");
  const video = parseTrack(parser, videoTrack, info.timescale, allowLeadingEmptyEdit);
  const videoEntry = firstSampleEntry(videoTrack, parser);
  const codec = classifyVideoCodec(videoTrack.codec);
  if (!codec) throw reasonError("VIDEO_CODEC_UNSUPPORTED");
  const isDolbyVision = codec === "hevc" && (videoEntry.type === "dvh1" || videoEntry.type === "dvhe");
  if ((codec === "h264" && videoEntry.type !== "avc1") || (codec === "hevc" && videoEntry.type !== "hvc1" && !isDolbyVision)) {
    throw reasonError("VIDEO_SAMPLE_ENTRY_UNSUPPORTED");
  }
  if (isDolbyVision && purpose === "stream-copy") throw reasonError("VIDEO_SAMPLE_ENTRY_UNSUPPORTED");
  const videoBox = codec === "h264" ? videoEntry.avcC : videoEntry.hvcC;
  if (!videoBox) throw reasonError("VIDEO_CONFIGURATION_UNAVAILABLE");
  const videoConfiguration = await readBoxPayload(file, videoBox, "VIDEO_CONFIGURATION_UNAVAILABLE", metrics);
  let decoderCodecName = videoTrack.codec;
  let dvBaseLayerCompatId: number | undefined;
  if (isDolbyVision) {
    const dvcC = videoEntry.dvcC
      ? await readBoxPayload(file, videoEntry.dvcC, "DOLBY_VISION_CONFIGURATION_UNAVAILABLE", metrics)
      : undefined;
    const dvvC = videoEntry.dvvC
      ? await readBoxPayload(file, videoEntry.dvvC, "DOLBY_VISION_CONFIGURATION_UNAVAILABLE", metrics)
      : undefined;
    const assessment = assessDolbyVisionBaseLayer({ dvcC, dvvC, hevcConfiguration: videoConfiguration });
    if (!assessment.compatible) throw reasonError(assessment.reasonCode);
    decoderCodecName = assessment.decoderCodec;
    dvBaseLayerCompatId = assessment.compatibilityId;
  }

  let audio: ParsedTrack | undefined;
  let audioProfile: VideoStreamInputProfile["audio"];
  let sourceAudio: ParsedInput["sourceAudio"];
  let audioReasonCode: ParsedInput["audioReasonCode"];
  if (info.audioTracks[0]) {
    const audioTrack = info.audioTracks[0];
    sourceAudio = {
      sampleRate: audioTrack.audio?.sample_rate || 48_000,
      channelCount: audioTrack.audio?.channel_count || 2,
      bitrateBps: Number.isFinite(audioTrack.bitrate) && audioTrack.bitrate > 0 ? audioTrack.bitrate : undefined,
    };
    if (audioMode !== "hybrid" && audioMode !== "remove") {
      if (!audioTrack.codec.startsWith("mp4a.40.")) {
        audioReasonCode = "AUDIO_CODEC_UNSUPPORTED";
      } else {
        audio = parseTrack(parser, audioTrack, info.timescale, allowLeadingEmptyEdit);
        const audioEntry = firstSampleEntry(audioTrack, parser);
        if (audioEntry.type !== "mp4a") {
          audioReasonCode = "AUDIO_CODEC_UNSUPPORTED";
          audio = undefined;
        } else {
          const audioConfiguration = decoderSpecificInfo(audioEntry);
          if (!audioConfiguration?.byteLength) {
            audioReasonCode = "AUDIO_CONFIGURATION_UNAVAILABLE";
            audio = undefined;
          } else {
            audioProfile = {
              codecName: audioTrack.codec,
              sampleEntry: audioEntry.type,
              configuration: audioConfiguration.slice(),
              channelCount: audioTrack.audio?.channel_count,
              sampleRate: audioTrack.audio?.sample_rate,
            };
          }
        }
      }
    }
  }

  return {
    file,
    metadataBytesRead: bytesRead,
    sourceAudio,
    audioReasonCode,
    video,
    audio,
    dvBaseLayerCompatId,
    profile: {
      codec,
      video: {
        codecName: decoderCodecName,
        sampleEntry: videoEntry.type,
        configuration: videoConfiguration,
        width: videoTrack.video?.width,
        height: videoTrack.video?.height,
      },
      audio: audioProfile,
    },
  };
}

export async function parseHybridAudio(file: File, signal?: AbortSignal, metrics?: VideoStreamIoMetrics): Promise<HybridAudioQueue> {
  const parser = createFile(false) as ISOFile<unknown, unknown>;
  let info: Movie | undefined;
  parser.onReady = (value) => { info = value; };
  parser.onError = () => undefined;
  let offset = 0;
  while (!info && offset < file.size) {
    const end = Math.min(file.size, offset + METADATA_CHUNK_BYTES);
    const buffer = await readInputSlice(file, offset, end, signal, metrics) as MP4BoxBuffer;
    buffer.fileStart = offset;
    const next = parser.appendBuffer(buffer, end === file.size);
    offset = Number.isFinite(next) && next > offset ? Math.min(file.size, next) : end;
  }
  if (!info) {
    parser.flush();
    if (!info) throw new Error("Encoded audio metadata is unavailable");
  }
  const track = info.audioTracks[0];
  if (!track || !track.codec.startsWith("mp4a.40.")) throw new Error("Encoded audio track is unavailable");
  const parsed = parseTrack(parser, track);
  const entry = firstSampleEntry(track, parser);
  const configuration = decoderSpecificInfo(entry);
  if (!configuration?.byteLength || !track.audio?.sample_rate || !track.audio.channel_count) throw new Error("Encoded audio configuration is unavailable");
  const selected = parsed.samples.filter((sample) => (
    sample.cts / sample.timescale - parsed.mediaTimeOffsetSeconds >= -1e-9
  ));
  const packets: HybridAudioPacket[] = [];
  await readSelectedRecords(
    file,
    selected.map((sample) => ({ kind: "audio" as const, sample, mediaTimeOffsetSeconds: parsed.mediaTimeOffsetSeconds })),
    (record, data) => {
      packets.push({
        data: data.slice(),
        timestamp: Math.max(0, Math.round((record.sample.cts / record.sample.timescale - record.mediaTimeOffsetSeconds) * 1_000_000)),
        duration: Math.max(1, Math.round(record.sample.duration / record.sample.timescale * 1_000_000)),
      });
    },
    undefined,
    signal,
    metrics,
  );
  if (!packets.length) throw new Error("Encoded audio samples are unavailable");
  return {
    packets,
    codecName: track.codec,
    configuration: configuration.slice(),
    sampleRate: track.audio.sample_rate,
    channelCount: track.audio.channel_count,
  };
}

export function parseTrack(
  parser: ISOFile<unknown, unknown>,
  track: Track,
  movieTimescale = 1000,
  allowLeadingEmptyEdit = false,
): ParsedTrack {
  const sourceSamples = parser.getTrackSamplesInfo(track.id);
  if (!sourceSamples.length) throw reasonError("SAMPLE_TABLE_UNAVAILABLE");
  const mediaTimeOffsetSeconds = simpleMediaTimeOffset(track, movieTimescale, allowLeadingEmptyEdit);
  const samples = sourceSamples.map(normalizeSample);
  const firstDescriptionIndex = sourceSamples[0].description_index;
  if (sourceSamples.some((sample) => sample.description_index !== firstDescriptionIndex)) {
    throw reasonError(track.type === "audio" ? "AUDIO_CONFIGURATION_UNAVAILABLE" : "VIDEO_CONFIGURATION_UNAVAILABLE");
  }
  const bitrateBps = Number.isFinite(track.bitrate) && track.bitrate > 0 ? track.bitrate : undefined;
  return { track, samples, mediaTimeOffsetSeconds, bitrateBps };
}

export function firstSampleEntry(track: Track, parser: ISOFile<unknown, unknown>) {
  const entry = parser.getTrackSamplesInfo(track.id)[0]?.description as SampleEntryLike | undefined;
  if (!entry?.type) throw reasonError("SAMPLE_TABLE_UNAVAILABLE");
  return entry as SampleEntryLike & { type: string };
}

export function normalizeSample(sample: Sample): VideoStreamSampleInfo {
  if (!Number.isSafeInteger(sample.offset) || !Number.isSafeInteger(sample.size) || sample.offset < 0 || sample.size <= 0) {
    throw reasonError("SAMPLE_TABLE_UNAVAILABLE");
  }
  return {
    number: sample.number,
    offset: sample.offset,
    size: sample.size,
    dts: sample.dts,
    cts: sample.cts,
    duration: sample.duration,
    timescale: sample.timescale,
    isSync: sample.is_sync,
  };
}

export function simpleMediaTimeOffset(track: Track, movieTimescale = 1000, allowLeadingEmptyEdit = false) {
  const edits = (track.edits || []) as TrackEditLike[];
  if (!edits.length) return 0;
  if (
    allowLeadingEmptyEdit
    && edits.length === 2
    && edits[0].media_time === -1
    && Number.isFinite(edits[0].segment_duration)
    && edits[0].segment_duration! > 0
    && Number.isFinite(movieTimescale)
    && movieTimescale > 0
    && Number.isFinite(edits[1].media_time)
    && edits[1].media_time! >= 0
    && (edits[1].media_rate_integer ?? 1) === 1
    && (edits[1].media_rate_fraction ?? 0) === 0
  ) {
    return edits[1].media_time! / track.timescale - edits[0].segment_duration! / movieTimescale;
  }
  if (edits.length !== 1) throw reasonError("EDIT_LIST_UNSUPPORTED");
  const edit = edits[0];
  if (!Number.isFinite(edit.media_time) || edit.media_time! < 0
    || (edit.media_rate_integer ?? 1) !== 1 || (edit.media_rate_fraction ?? 0) !== 0) {
    throw reasonError("EDIT_LIST_UNSUPPORTED");
  }
  return edit.media_time! / track.timescale;
}

export async function readBoxPayload(file: File, box: BoxLike, reasonCode: VideoParserReasonCode, metrics?: VideoStreamIoMetrics) {
  const start = box.start;
  const size = box.size;
  const headerSize = box.hdr_size ?? 8;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(size) || start! < 0 || size! <= headerSize || start! + size! > file.size) {
    throw reasonError(reasonCode);
  }
  return new Uint8Array(await readInputSlice(file, start! + headerSize, start! + size!, undefined, metrics));
}

export function decoderSpecificInfo(entry: SampleEntryLike) {
  const esds = entry.esds || entry.wave?.esds || entry.wave?.esdss?.[0];
  const root = esds?.esd;
  const descriptor = root?.findDescriptor?.(5) || findDescriptor(root, 5);
  return descriptor?.data;
}

export function findDescriptor(root: DescriptorLike | undefined, tag: number): DescriptorLike | undefined {
  if (!root) return undefined;
  if (root.tag === tag) return root;
  for (const child of root.descs || []) {
    const result = findDescriptor(child, tag);
    if (result) return result;
  }
  return undefined;
}

export function classifyVideoCodec(codecName: string): Extract<VideoCodec, "h264" | "hevc"> | undefined {
  if (codecName.startsWith("avc1.")) return "h264" as const;
  if (codecName.startsWith("hvc1.") || codecName === "dvh1" || codecName.startsWith("dvh1.") || codecName === "dvhe" || codecName.startsWith("dvhe.")) return "hevc" as const;
  return undefined;
}

export function collectedDolbyVisionBaseLayers(inputs: readonly ParsedInput[]) {
  return collectDolbyVisionBaseLayers(inputs.map((input) => input.dvBaseLayerCompatId));
}

export function probeAssessment(result: { compatible: boolean; cause?: VideoProbeCause }) {
  return { compatible: result.compatible, cause: result.cause };
}
