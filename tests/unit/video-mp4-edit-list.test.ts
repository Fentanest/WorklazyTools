import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createFile, type ISOFile, type Movie, type Sample, type Track } from "mp4box";
import { Muxer, ArrayBufferTarget } from "mp4-muxer";

import { insertVideoEditListInMoov } from "../../src/features/video-studio/videoMp4EditList.ts";

interface TopLevelBox {
  type: string;
  start: number;
  size: number;
  headerSize: number;
}

function topLevelBoxes(bytes: Uint8Array, view: DataView) {
  const boxes: TopLevelBox[] = [];
  let offset = 0;
  while (offset + 8 <= bytes.length) {
    let size = view.getUint32(offset, false);
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
    let headerSize = 8;
    if (size === 1) {
      size = view.getUint32(offset + 8, false) * 4294967296 + view.getUint32(offset + 12, false);
      headerSize = 16;
    }
    boxes.push({ type, start: offset, size, headerSize });
    offset += size;
  }
  return boxes;
}

function exactArrayBuffer(bytes: Uint8Array) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function findDescriptor(root: any, tag: number): any {
  if (!root) return undefined;
  if (root.tag === tag) return root;
  for (const child of root.descs || []) {
    const found = findDescriptor(child, tag);
    if (found) return found;
  }
  return undefined;
}

function parseMovie(bytes: Uint8Array) {
  const parser = createFile(false) as ISOFile<unknown, unknown>;
  let movie: Movie | undefined;
  parser.onReady = (value) => { movie = value; };
  const buffer = exactArrayBuffer(bytes) as ArrayBuffer & { fileStart?: number };
  buffer.fileStart = 0;
  parser.appendBuffer(buffer as never, true);
  parser.flush();
  assert.ok(movie, "mp4box could not parse the generated MP4");
  return { parser, movie };
}

function readTrackSamples(parser: ISOFile<unknown, unknown>, track: Track) {
  return parser.getTrackSamplesInfo(track.id) as Array<Sample & { description?: any }>;
}

function createMuxedBFrameMp4(directory: string) {
  const source = join(directory, "source.mp4");
  execFileSync("ffmpeg", [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=30:duration=1.5",
    "-f", "lavfi", "-i", "sine=frequency=997:sample_rate=48000:duration=1.5",
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23", "-bf", "2",
    "-g", "30", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2",
    "-shortest", source,
  ]);
  const sourceBytes = readFileSync(source);
  const sourceU8 = new Uint8Array(sourceBytes.buffer, sourceBytes.byteOffset, sourceBytes.byteLength);
  const { parser, movie } = parseMovie(sourceU8);
  const videoTrack = movie.videoTracks[0];
  const audioTrack = movie.audioTracks[0];
  const videoSamples = readTrackSamples(parser, videoTrack);
  const audioSamples = readTrackSamples(parser, audioTrack);
  const avcC = videoSamples[0].description.avcC;
  const avcConfig = sourceU8.subarray(avcC.start + (avcC.hdr_size ?? 8), avcC.start + avcC.size);
  const audioEntry = audioSamples[0].description;
  const esds = audioEntry.esds || audioEntry.wave?.esds || audioEntry.wave?.esdss?.[0];
  const audioConfig = esds?.esd?.findDescriptor?.(5)?.data || findDescriptor(esds?.esd, 5)?.data;
  assert.ok(audioConfig?.byteLength, "AAC configuration was not found");

  const videoOffset = videoTrack.edits?.length ? videoTrack.edits[0].media_time / videoTrack.timescale : 0;
  const audioOffset = audioTrack.edits?.length ? audioTrack.edits[0].media_time / audioTrack.timescale : 0;
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: "avc", width: 160, height: 90 },
    audio: { codec: "aac", numberOfChannels: 2, sampleRate: 48000 },
    fastStart: false,
    firstTimestampBehavior: "cross-track-offset",
  });
  let firstVideo = true;
  for (const sample of videoSamples) {
    const data = sourceU8.slice(sample.offset, sample.offset + sample.size);
    const decodeSeconds = sample.dts / sample.timescale - videoOffset;
    const presentationSeconds = sample.cts / sample.timescale - videoOffset;
    const presentationMicroseconds = Math.round(presentationSeconds * 1_000_000);
    const decodeMicroseconds = Math.round(decodeSeconds * 1_000_000);
    muxer.addVideoChunkRaw(
      data,
      sample.is_sync ? "key" : "delta",
      presentationMicroseconds,
      Math.round(sample.duration / sample.timescale * 1_000_000),
      firstVideo ? {
        decoderConfig: {
          codec: videoTrack.codec,
          codedWidth: 160,
          codedHeight: 90,
          description: exactArrayBuffer(avcConfig),
        },
      } : undefined,
      presentationMicroseconds - decodeMicroseconds,
    );
    firstVideo = false;
  }
  let firstAudio = true;
  for (const sample of audioSamples) {
    const data = sourceU8.slice(sample.offset, sample.offset + sample.size);
    const presentationSeconds = sample.cts / sample.timescale - audioOffset;
    const timestamp = Math.round(presentationSeconds * 1_000_000);
    if (timestamp < 0) continue;
    muxer.addAudioChunkRaw(
      data,
      "key",
      timestamp,
      Math.round(sample.duration / sample.timescale * 1_000_000),
      firstAudio ? {
        decoderConfig: {
          codec: audioTrack.codec,
          numberOfChannels: 2,
          sampleRate: 48000,
          description: exactArrayBuffer(audioConfig),
        },
      } : undefined,
    );
    firstAudio = false;
  }
  muxer.finalize();
  return new Uint8Array(target.buffer);
}

function streamStartTimes(filePath: string) {
  const stdout = execFileSync("ffprobe", [
    "-v", "error", "-show_entries", "stream=codec_type,start_time", "-of", "json", filePath,
  ], { encoding: "utf8" });
  const streams = JSON.parse(stdout).streams as Array<{ codec_type: string; start_time?: string }>;
  const video = streams.find((stream) => stream.codec_type === "video");
  const audio = streams.find((stream) => stream.codec_type === "audio");
  assert.ok(video && audio, "Expected video and audio streams");
  return { video: Number(video.start_time), audio: Number(audio.start_time) };
}

test("insertVideoEditListInMoov aligns B-frame video start time with audio", () => {
  const directory = mkdtempSync(join(tmpdir(), "video-mp4-edit-list-"));
  try {
    const muxed = createMuxedBFrameMp4(directory);
    const view = new DataView(muxed.buffer, muxed.byteOffset, muxed.byteLength);
    const boxes = topLevelBoxes(muxed, view);
    const moov = boxes.find((box) => box.type === "moov");
    assert.ok(moov, "moov box is missing");
    const beforePath = join(directory, "before.mp4");
    writeFileSync(beforePath, muxed);
    const before = streamStartTimes(beforePath);
    assert.ok(Math.abs(before.video - 0.066667) <= 0.005, `unpatched video start_time=${before.video}`);
    assert.ok(Math.abs(before.audio) <= 0.005, `unpatched audio start_time=${before.audio}`);

    const moovBytes = muxed.slice(moov.start, moov.start + moov.size);
    const patchedMoov = insertVideoEditListInMoov(moovBytes, before.video);
    assert.equal(patchedMoov.byteLength, moovBytes.byteLength + 36);
    const patchedFile = new Uint8Array(muxed.length + (patchedMoov.byteLength - moovBytes.byteLength));
    patchedFile.set(muxed.subarray(0, moov.start), 0);
    patchedFile.set(patchedMoov, moov.start);
    const afterPath = join(directory, "after.mp4");
    writeFileSync(afterPath, patchedFile);
    const after = streamStartTimes(afterPath);
    assert.ok(Math.abs(after.video - after.audio) <= 0.005, `patched start times video=${after.video} audio=${after.audio}`);
    assert.ok(Math.abs(after.video) <= 0.005, `patched video start_time=${after.video}`);

    const reparsed = parseMovie(patchedFile);
    const edits = (reparsed.movie.videoTracks[0] as Track & { edits?: Array<Record<string, number>> }).edits;
    assert.equal(edits?.length, 1, `edits=${JSON.stringify(edits)}`);
    assert.ok((edits?.[0]?.media_time ?? 0) > 0, `edit media_time=${edits?.[0]?.media_time}`);
    assert.equal(edits?.[0]?.media_rate_integer, 1);
    assert.equal(edits?.[0]?.media_rate_fraction, 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("insertVideoEditListInMoov leaves non-positive times and malformed boxes unchanged", () => {
  const garbage = new Uint8Array([0, 0, 0, 12, 109, 111, 111, 118, 1, 2, 3, 4]);
  assert.equal(insertVideoEditListInMoov(garbage, 0.1), garbage);
  assert.equal(insertVideoEditListInMoov(garbage, 0), garbage);
  assert.equal(insertVideoEditListInMoov(garbage, Number.NaN), garbage);
});
