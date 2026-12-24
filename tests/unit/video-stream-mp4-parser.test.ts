import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { Track } from "mp4box";

import {
  classifyVideoCodec,
  decoderSpecificInfo,
  findDescriptor,
  normalizeSample,
  parseHybridAudio,
  parseInput,
  readBoxPayload,
  simpleMediaTimeOffset,
} from "../../src/features/video-studio/videoStreamMp4Parser.ts";
import { createMetrics, isReasonError } from "../../src/features/video-studio/videoStreamCodecUtils.ts";

function makeMp4(directory: string) {
  const path = join(directory, "source.mp4");
  execFileSync("ffmpeg", [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=30:duration=0.5",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=0.5",
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "28",
    "-bf", "0", "-g", "15", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2",
    "-shortest", "-movflags", "+faststart", path,
  ], { timeout: 30_000 });
  return new File([readFileSync(path)], "source.mp4", { type: "video/mp4" });
}

test("parseInput reads real h264/aac MP4 metadata, samples, and counts bounded slice reads", async () => {
  const directory = mkdtempSync(join(tmpdir(), "video-stream-parser-"));
  try {
    const file = makeMp4(directory);
    const metrics = createMetrics();
    const progress: number[] = [];
    const parsed = await parseInput(file, "stream-copy", "copy", (position) => progress.push(position), undefined, false, metrics);
    assert.equal(parsed.file, file);
    assert.equal(parsed.profile.codec, "h264");
    assert.equal(parsed.profile.video.sampleEntry, "avc1");
    assert.match(parsed.profile.video.codecName, /^avc1\./);
    assert.equal(parsed.profile.video.width, 160);
    assert.equal(parsed.profile.video.height, 90);
    assert.ok(parsed.profile.video.configuration.byteLength > 0);
    assert.equal(parsed.profile.audio?.sampleEntry, "mp4a");
    assert.match(parsed.profile.audio?.codecName ?? "", /^mp4a\.40\./);
    assert.equal(parsed.profile.audio?.sampleRate, 48_000);
    assert.equal(parsed.profile.audio?.channelCount, 2);
    assert.ok(parsed.profile.audio?.configuration.byteLength > 0);
    assert.ok(parsed.video.samples.length > 0);
    assert.ok(parsed.audio?.samples.length);
    assert.equal(parsed.metadataBytesRead, file.size);
    assert.equal(progress.at(-1), file.size);
    assert.ok(metrics.inputSliceArrayBufferCalls > 0);
    assert.ok(metrics.maxInputSliceBytes > 0);
    assert.ok(metrics.inputBytesRead >= metrics.maxInputSliceBytes);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("parseHybridAudio extracts AAC packets from the real MP4 audio track", async () => {
  const directory = mkdtempSync(join(tmpdir(), "video-stream-parser-"));
  try {
    const file = makeMp4(directory);
    const metrics = createMetrics();
    const queue = await parseHybridAudio(file, undefined, metrics);
    assert.match(queue.codecName, /^mp4a\.40\./);
    assert.equal(queue.sampleRate, 48_000);
    assert.equal(queue.channelCount, 2);
    assert.ok(queue.configuration.byteLength > 0);
    assert.ok(queue.packets.length > 0);
    assert.ok(queue.packets.every((packet) => packet.timestamp >= 0 && packet.duration >= 1 && packet.data.byteLength > 0));
    assert.ok(metrics.inputSliceArrayBufferCalls > 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("parseInput rejects empty and non-MP4 input with parser reason codes", async () => {
  await assert.rejects(
    () => parseInput(new File([], "empty.mp4", { type: "video/mp4" }), "stream-copy", "copy"),
    (error) => isReasonError(error) && error.reasonCode === "NOT_ISO_BMFF",
  );
  await assert.rejects(
    () => parseInput(new File(["not an mp4"], "text.mp4", { type: "video/mp4" }), "stream-copy", "copy"),
    (error) => isReasonError(error) && error.reasonCode === "NOT_ISO_BMFF",
  );
});

test("codec classification, descriptor lookup, edit list timing, sample normalization, and box payload", async () => {
  assert.equal(classifyVideoCodec("avc1.64001f"), "h264");
  assert.equal(classifyVideoCodec("hvc1.1.6.L93.B0"), "hevc");
  assert.equal(classifyVideoCodec("dvh1.08.03"), "hevc");
  assert.equal(classifyVideoCodec("dvhe.05.06"), "hevc");
  assert.equal(classifyVideoCodec("mp4a.40.2"), undefined);

  const audioSpecific = { tag: 5, data: new Uint8Array([0x12, 0x10]) };
  assert.equal(findDescriptor({ tag: 3, descs: [{ tag: 4, descs: [audioSpecific] }] }, 5), audioSpecific);
  assert.equal(findDescriptor(undefined, 5), undefined);
  assert.equal(decoderSpecificInfo({ type: "mp4a" }), undefined);
  assert.deepEqual(decoderSpecificInfo({ type: "mp4a", esds: { esd: { tag: 3, descs: [audioSpecific] } } }), new Uint8Array([0x12, 0x10]));
  assert.deepEqual(decoderSpecificInfo({ type: "mp4a", wave: { esdss: [{ esd: { tag: 3, descs: [audioSpecific] } }] } }), new Uint8Array([0x12, 0x10]));

  const track = (edits: Track["edits"], timescale = 1000) => ({ timescale, edits } as unknown as Track);
  assert.equal(simpleMediaTimeOffset(track([])), 0);
  assert.equal(simpleMediaTimeOffset(track([{ media_time: 1500, segment_duration: 1000, media_rate_integer: 1, media_rate_fraction: 0 }])), 1.5);
  assert.equal(
    simpleMediaTimeOffset(track([
      { media_time: -1, segment_duration: 200, media_rate_integer: 1, media_rate_fraction: 0 },
      { media_time: 1500, segment_duration: 1000, media_rate_integer: 1, media_rate_fraction: 0 },
    ]), 1000, true),
    1.3,
  );
  assert.throws(
    () => simpleMediaTimeOffset(track([{ media_time: -1, segment_duration: 200 }, { media_time: 1500 }])),
    (error) => isReasonError(error) && error.reasonCode === "EDIT_LIST_UNSUPPORTED",
  );

  assert.deepEqual(
    normalizeSample({ number: 2, offset: 100, size: 50, dts: 30, cts: 60, duration: 10, timescale: 30, is_sync: true } as never),
    { number: 2, offset: 100, size: 50, dts: 30, cts: 60, duration: 10, timescale: 30, isSync: true },
  );
  assert.throws(
    () => normalizeSample({ number: 0, offset: -1, size: 50, dts: 0, cts: 0, duration: 1, timescale: 1, is_sync: false } as never),
    (error) => isReasonError(error) && error.reasonCode === "SAMPLE_TABLE_UNAVAILABLE",
  );
  assert.throws(
    () => normalizeSample({ number: 0, offset: 0, size: 0, dts: 0, cts: 0, duration: 1, timescale: 1, is_sync: false } as never),
    (error) => isReasonError(error) && error.reasonCode === "SAMPLE_TABLE_UNAVAILABLE",
  );

  const payloadFile = new File([new Uint8Array([0, 0, 0, 10, 1, 2, 3, 4, 5, 6])], "box.bin");
  assert.deepEqual(await readBoxPayload(payloadFile, { start: 0, size: 10, hdr_size: 8 }, "VIDEO_CONFIGURATION_UNAVAILABLE"), new Uint8Array([5, 6]));
  await assert.rejects(
    () => readBoxPayload(payloadFile, { start: 8, size: 10, hdr_size: 8 }, "VIDEO_CONFIGURATION_UNAVAILABLE"),
    (error) => isReasonError(error) && error.reasonCode === "VIDEO_CONFIGURATION_UNAVAILABLE",
  );
});
