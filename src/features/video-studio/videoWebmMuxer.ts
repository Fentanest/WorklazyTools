/**
 * Minimal streaming-friendly WebM (Matroska subset) muxer for WebCodecs VP9 + Opus output.
 *
 * The pinned single-core ffmpeg.wasm core (0.12.10) crashes inside libvpx-vp9 and libopus, so WebM
 * export uses the browser WebCodecs encoders and this muxer instead. Packets are buffered until
 * finalize() so the Info/Duration element can be written up front; this matches the size of the
 * short clips produced through this path.
 */

export interface WebMMuxerOptions {
  video: {
    codec: "vp9";
    width: number;
    height: number;
    frameRate: number;
  };
  audio?: {
    codec: "opus";
    numberOfChannels: number;
    sampleRate: number;
  };
  onData: (data: Uint8Array, position: number) => void;
}

interface WebMPacket {
  trackNumber: number;
  timestamp: number;
  duration: number;
  key: boolean;
  data: Uint8Array;
}

const ID = {
  EBML: 0x1a45dfa3,
  EBMLVersion: 0x4286,
  EBMLReadVersion: 0x42f7,
  EBMLMaxIDLength: 0x42f2,
  EBMLMaxSizeLength: 0x42f3,
  DocType: 0x4282,
  DocTypeVersion: 0x4287,
  DocTypeReadVersion: 0x4285,
  Segment: 0x18538067,
  Info: 0x1549a966,
  TimecodeScale: 0x2ad7b1,
  MuxingApp: 0x4d80,
  WritingApp: 0x5741,
  Duration: 0x4489,
  Tracks: 0x1654ae6b,
  TrackEntry: 0xae,
  TrackNumber: 0xd7,
  TrackUID: 0x73c5,
  TrackType: 0x83,
  CodecID: 0x86,
  CodecPrivate: 0x63a2,
  CodecDelay: 0x56aa,
  SeekPreRoll: 0x56bb,
  Video: 0xe0,
  PixelWidth: 0xb0,
  PixelHeight: 0xba,
  Audio: 0xe1,
  SamplingFrequency: 0xb5,
  Channels: 0x9f,
  Cluster: 0x1f43b675,
  Timecode: 0xe7,
  SimpleBlock: 0xa3,
} as const;

const TIMECODE_SCALE_NS = 1_000_000;
const MAX_CLUSTER_SPAN_MS = 30_000;

export class WebMMuxer {
  private readonly packets: WebMPacket[] = [];
  private opusHead?: Uint8Array;

  constructor(private readonly options: WebMMuxerOptions) {}

  addVideoChunk(chunk: EncodedVideoChunk, _meta?: EncodedVideoChunkMetadata) {
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    this.packets.push({
      trackNumber: 1,
      timestamp: chunk.timestamp,
      duration: chunk.duration ?? 0,
      key: chunk.type === "key",
      data,
    });
  }

  addAudioChunk(chunk: EncodedAudioChunk, meta?: EncodedAudioChunkMetadata) {
    this.rememberOpusHead(meta);
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    this.packets.push({
      trackNumber: 2,
      timestamp: chunk.timestamp,
      duration: chunk.duration ?? 0,
      key: chunk.type === "key",
      data,
    });
  }

  addAudioChunkRaw(data: Uint8Array, type: "key" | "delta", timestamp: number, duration: number, meta?: EncodedAudioChunkMetadata) {
    this.rememberOpusHead(meta);
    this.packets.push({
      trackNumber: 2,
      timestamp,
      duration,
      key: type === "key",
      data: data.slice(),
    });
  }

  finalize() {
    if (!this.packets.length) throw new Error("No encoded packets to mux");
    this.packets.sort((left, right) => left.timestamp - right.timestamp || left.trackNumber - right.trackNumber);
    const baseTimestamp = Math.min(...this.packets.map((packet) => packet.timestamp));
    const durationMs = Math.max(
      1,
      Math.ceil(Math.max(...this.packets.map((packet) => packet.timestamp - baseTimestamp + Math.max(0, packet.duration))) / 1000),
    );
    const info = element(ID.Info, concatBytes([
      uintElement(ID.TimecodeScale, TIMECODE_SCALE_NS),
      stringElement(ID.MuxingApp, "worklazy-video-studio"),
      stringElement(ID.WritingApp, "worklazy-video-studio"),
      floatElement(ID.Duration, durationMs),
    ]));
    const tracks = element(ID.Tracks, concatBytes([
      videoTrackEntry(this.options.video.width, this.options.video.height),
      ...(this.options.audio ? [audioTrackEntry(this.options.audio, this.opusHead ?? defaultOpusHead(this.options.audio.numberOfChannels, this.options.audio.sampleRate))] : []),
    ]));
    const clusters = buildClusters(this.packets, baseTimestamp);
    const segment = element(ID.Segment, concatBytes([info, tracks, ...clusters]));
    const header = element(ID.EBML, concatBytes([
      uintElement(ID.EBMLVersion, 1),
      uintElement(ID.EBMLReadVersion, 1),
      uintElement(ID.EBMLMaxIDLength, 4),
      uintElement(ID.EBMLMaxSizeLength, 8),
      stringElement(ID.DocType, "webm"),
      uintElement(ID.DocTypeVersion, 4),
      uintElement(ID.DocTypeReadVersion, 2),
    ]));
    this.options.onData(concatBytes([header, segment]), 0);
  }

  private rememberOpusHead(meta?: EncodedAudioChunkMetadata) {
    if (this.opusHead || !meta?.decoderConfig?.description) return;
    const description = meta.decoderConfig.description;
    this.opusHead = description instanceof ArrayBuffer
      ? new Uint8Array(description.slice(0))
      : new Uint8Array(description.buffer.slice(description.byteOffset, description.byteOffset + description.byteLength));
  }
}

function videoTrackEntry(width: number, height: number) {
  return element(ID.TrackEntry, concatBytes([
    uintElement(ID.TrackNumber, 1),
    uintElement(ID.TrackUID, 1),
    uintElement(ID.TrackType, 1),
    stringElement(ID.CodecID, "V_VP9"),
    element(ID.Video, concatBytes([
      uintElement(ID.PixelWidth, Math.max(1, Math.round(width))),
      uintElement(ID.PixelHeight, Math.max(1, Math.round(height))),
    ])),
  ]));
}

function audioTrackEntry(audio: NonNullable<WebMMuxerOptions["audio"]>, opusHead: Uint8Array) {
  const preSkip = opusHead.length >= 12 ? opusHead[10] | (opusHead[11] << 8) : 0;
  const codecDelayNs = Math.round(preSkip * 1_000_000_000 / Math.max(1, audio.sampleRate));
  return element(ID.TrackEntry, concatBytes([
    uintElement(ID.TrackNumber, 2),
    uintElement(ID.TrackUID, 2),
    uintElement(ID.TrackType, 2),
    stringElement(ID.CodecID, "A_OPUS"),
    binaryElement(ID.CodecPrivate, opusHead),
    uintElement(ID.CodecDelay, codecDelayNs),
    uintElement(ID.SeekPreRoll, 80_000_000),
    element(ID.Audio, concatBytes([
      floatElement(ID.SamplingFrequency, audio.sampleRate),
      uintElement(ID.Channels, Math.max(1, Math.round(audio.numberOfChannels))),
    ])),
  ]));
}

function defaultOpusHead(channels: number, sampleRate: number) {
  const head = new Uint8Array(19);
  head.set(new TextEncoder().encode("OpusHead"), 0);
  head[8] = 1;
  head[9] = Math.max(1, Math.round(channels));
  head[10] = 0x38;
  head[11] = 0x01;
  const view = new DataView(head.buffer);
  view.setUint32(12, sampleRate, true);
  return head;
}

function buildClusters(packets: readonly WebMPacket[], baseTimestamp: number) {
  const clusters: Uint8Array[] = [];
  let currentStartMs: number | null = null;
  let currentBlocks: Uint8Array[] = [];
  const flush = () => {
    if (currentStartMs === null) return;
    clusters.push(element(ID.Cluster, concatBytes([
      uintElement(ID.Timecode, currentStartMs),
      ...currentBlocks,
    ])));
    currentBlocks = [];
    currentStartMs = null;
  };
  for (const packet of packets) {
    const packetMs = Math.max(0, Math.round((packet.timestamp - baseTimestamp) / 1000));
    if (currentStartMs === null || packetMs - currentStartMs > MAX_CLUSTER_SPAN_MS || packetMs < currentStartMs) {
      flush();
      currentStartMs = packetMs;
    }
    const relative = packetMs - currentStartMs;
    const blockHeader = new Uint8Array(4);
    blockHeader[0] = 0x80 | packet.trackNumber;
    new DataView(blockHeader.buffer).setInt16(1, relative, false);
    blockHeader[3] = packet.key ? 0x80 : 0x00;
    currentBlocks.push(element(ID.SimpleBlock, concatBytes([blockHeader, packet.data])));
  }
  flush();
  return clusters;
}

function element(id: number, payload: Uint8Array) {
  return concatBytes([idBytes(id), sizeVint(payload.byteLength), payload]);
}

function uintElement(id: number, value: number) {
  return element(id, uintBytes(value));
}

function floatElement(id: number, value: number) {
  const buffer = new ArrayBuffer(8);
  new DataView(buffer).setFloat64(0, value, false);
  return element(id, new Uint8Array(buffer));
}

function stringElement(id: number, value: string) {
  return element(id, new TextEncoder().encode(value));
}

function binaryElement(id: number, value: Uint8Array) {
  return element(id, value);
}

function idBytes(id: number) {
  const bytes: number[] = [];
  let value = id;
  while (value > 0) {
    bytes.unshift(value % 256);
    value = Math.floor(value / 256);
  }
  return Uint8Array.from(bytes);
}

function sizeVint(length: number) {
  const bytes = new Uint8Array(8);
  bytes[0] = 0x01;
  let value = length;
  for (let index = 7; index >= 1; index -= 1) {
    bytes[index] = value % 256;
    value = Math.floor(value / 256);
  }
  return bytes;
}

function uintBytes(value: number) {
  if (value <= 0) return Uint8Array.of(0);
  const bytes: number[] = [];
  let remaining = value;
  while (remaining > 0) {
    bytes.unshift(remaining % 256);
    remaining = Math.floor(remaining / 256);
  }
  return Uint8Array.from(bytes);
}

function concatBytes(parts: readonly Uint8Array[]) {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}
