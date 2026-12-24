import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { ParsedInput } from "../../src/features/video-studio/videoStreamMp4Parser.ts";
import { parseInput } from "../../src/features/video-studio/videoStreamMp4Parser.ts";
import { createMetrics, isReasonError } from "../../src/features/video-studio/videoStreamCodecUtils.ts";
import { muxJob, readSelectedRecords, selectInputSamples } from "../../src/features/video-studio/videoStreamMuxer.ts";

function sample(number: number, dts: number, cts: number, duration: number, timescale: number, isSync = false) {
  return { number, offset: number * 100, size: 50, dts, cts, duration, timescale, isSync };
}

function createMemoryTarget() {
  const chunks: Array<{ position: number; bytes: Uint8Array }> = [];
  let flushes = 0;
  return {
    flushes: () => flushes,
    target: {
      entryName: "fake",
      write(bytes: Uint8Array, position: number) {
        chunks.push({ position, bytes: bytes.slice() });
      },
      async flush() {
        flushes += 1;
      },
      async complete(fileName: string, mimeType: string) {
        const size = chunks.reduce((max, chunk) => Math.max(max, chunk.position + chunk.bytes.byteLength), 0);
        const output = new Uint8Array(size);
        for (const chunk of chunks) output.set(chunk.bytes, chunk.position);
        return { data: { kind: "buffer", buffer: output.buffer }, fileName, mimeType, size };
      },
      async discard() {},
    },
  };
}

function topLevelBoxTypes(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const types: string[] = [];
  let offset = 0;
  while (offset + 8 <= bytes.byteLength) {
    const size = view.getUint32(offset, false);
    if (size < 8) break;
    types.push(String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]));
    offset += size;
  }
  return types;
}

test("selectInputSamples selects synchronized video and audio records ordered by file offset", () => {
  const input = {
    file: new File([new Uint8Array([1])], "input.mp4"),
    metadataBytesRead: 1,
    profile: { codec: "h264", video: { codecName: "avc1.64001f", sampleEntry: "avc1", configuration: new Uint8Array([1]), width: 160, height: 90 } },
    video: {
      samples: [sample(0, 0, 0, 5, 10, true), sample(1, 5, 5, 5, 10), sample(2, 10, 10, 5, 10, true)],
      mediaTimeOffsetSeconds: 0,
      bitrateBps: undefined,
    },
    audio: {
      samples: [sample(3, 0, 0, 5, 10), sample(4, 5, 5, 5, 10)],
      mediaTimeOffsetSeconds: 0,
      bitrateBps: undefined,
    },
  } as unknown as ParsedInput;
  const selection = selectInputSamples(input, { start: 0, end: 1 }, true);
  assert.deepEqual(selection.records.map((record) => [record.kind, record.sample.number]), [
    ["video", 0],
    ["video", 1],
    ["audio", 3],
    ["audio", 4],
  ]);
  assert.equal(selection.videoOriginDecodeSeconds, 0);
  assert.equal(selection.snappedPresentationSeconds, 0);
  assert.equal(selection.firstVideoDecodeSeconds, 0);
  assert.equal(selection.firstAudioDecodeSeconds, 0);
  assert.equal(selection.durationSeconds, 1);
  assert.equal(selectInputSamples(input, { start: 0, end: 1 }, false).records.every((record) => record.kind === "video"), true);
});

test("readSelectedRecords reads only the requested record slices and flushes the target", async () => {
  const file = new File([new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])], "bytes.bin");
  const metrics = createMetrics();
  let flushes = 0;
  const target = {
    flush: async () => { flushes += 1; },
  } as never;
  const seen: Array<[number, Uint8Array]> = [];
  await readSelectedRecords(
    file,
    [
      { kind: "video", sample: { number: 0, offset: 2, size: 3, dts: 0, cts: 0, duration: 1, timescale: 1, isSync: true }, mediaTimeOffsetSeconds: 0 },
      { kind: "audio", sample: { number: 1, offset: 7, size: 2, dts: 0, cts: 0, duration: 1, timescale: 1, isSync: true }, mediaTimeOffsetSeconds: 0 },
    ],
    (record, data) => { seen.push([record.sample.number, data.slice()]); },
    target,
    undefined,
    metrics,
  );
  assert.deepEqual(seen, [[0, new Uint8Array([2, 3, 4])], [1, new Uint8Array([7, 8])]]);
  assert.equal(flushes, 1);
  assert.equal(metrics.inputSliceArrayBufferCalls, 1);
  assert.equal(metrics.inputBytesRead, 8);

  await assert.rejects(
    () => readSelectedRecords(
      file,
      [{ kind: "video", sample: { number: 0, offset: 9, size: 5, dts: 0, cts: 0, duration: 1, timescale: 1, isSync: true }, mediaTimeOffsetSeconds: 0 }],
      () => undefined,
      target,
    ),
    (error) => isReasonError(error) && error.reasonCode === "SAMPLE_TABLE_UNAVAILABLE",
  );
});

test("muxJob writes a real MP4 from stream-copy records, reports progress, and records metrics", async () => {
  const directory = mkdtempSync(join(tmpdir(), "video-stream-muxer-"));
  try {
    const sourcePath = join(directory, "source.mp4");
    execFileSync("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=30:duration=0.5",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=0.5",
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "28",
      "-bf", "0", "-g", "15", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2",
      "-shortest", "-movflags", "+faststart", sourcePath,
    ], { timeout: 30_000 });
    const file = new File([readFileSync(sourcePath)], "source.mp4", { type: "video/mp4" });
    const parsed = await parseInput(file, "stream-copy", "copy");
    const metrics = createMetrics();
    const { target, flushes } = createMemoryTarget();
    const progress: Array<{ stage: string; explicitCompletion?: boolean }> = [];
    const request = {
      operation: "stream-copy",
      language: "en",
      job: {
        name: "clip",
        mode: "individual",
        inputs: [{ fileId: "f0", fileName: "source.mp4", fileSize: file.size, duration: 0.5, width: 160, height: 90, frameRate: 30, start: 0, end: 0.5 }],
      },
      task: {
        kind: "encode",
        container: "mp4",
        codec: "h264",
        resolution: "source",
        aspect: "source",
        crf: 23,
        bitrate: "copy",
        audioMode: "copy",
        audioBitrate: "192k",
        audioSampleRate: 48_000,
        rotation: 0,
        flipHorizontal: false,
      },
      fileLabels: { concatenated: "joined", passthrough: "copied", converted: "converted", animation: "animation", audio: "audio" },
    } as never;
    const output = await muxJob(request, [parsed], target as never, {
      metrics,
      reportProgress(stage, _completed, _total, _message, explicitCompletion) {
        progress.push({ stage, explicitCompletion });
      },
    });
    assert.equal(output.fileName, "clip-copied.mp4");
    assert.equal(output.mimeType, "video/mp4");
    const bytes = new Uint8Array((output.data as { buffer: ArrayBuffer }).buffer);
    assert.equal(output.size, bytes.byteLength);
    const boxTypes = topLevelBoxTypes(bytes);
    assert.equal(boxTypes[0], "ftyp");
    assert.ok(boxTypes.includes("mdat"));
    assert.ok(boxTypes.includes("moov"));
    assert.ok(flushes() > 0);
    assert.equal(metrics.segments.length, 1);
    assert.equal(metrics.segments[0].requestedStartSeconds, 0);
    assert.equal(metrics.segments[0].requestedEndSeconds, 0.5);
    assert.equal(metrics.outputFileSize, 0);
    assert.ok(progress.some((entry) => entry.stage === "mux"));
    assert.equal(progress.at(-1)?.stage, "write");
    assert.equal(progress.at(-1)?.explicitCompletion, true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
