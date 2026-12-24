import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

import { build } from "esbuild";

test("encodeWebCodecsJob and encodeVideoInput reject unusable video configuration before creating codecs", async () => {
  const directory = mkdtempSync(join(tmpdir(), "video-stream-encode-"));
  try {
    const bundlePath = join(directory, "videoStreamEncode.bundle.mjs");
    await build({
      entryPoints: [resolve("src/features/video-studio/videoStreamEncode.ts")],
      bundle: true,
      format: "esm",
      platform: "neutral",
      mainFields: ["module", "main"],
      outfile: bundlePath,
      logLevel: "silent",
    });
    const encode = await import(`${pathToFileURL(bundlePath).href}?run=${Date.now()}`);
    const task = {
      kind: "encode",
      container: "mp4",
      codec: "h264",
      resolution: "source",
      aspect: "source",
      crf: 23,
      bitrate: "5M",
      audioMode: "remove",
      audioBitrate: "192k",
      audioSampleRate: 48_000,
      rotation: 0,
      flipHorizontal: false,
    };
    const input = {
      file: new File([new Uint8Array([1])], "input.mp4", { type: "video/mp4" }),
      metadataBytesRead: 1,
      profile: {
        codec: "h264",
        video: { codecName: "avc1.64001f", sampleEntry: "avc1", configuration: new Uint8Array([1]), width: 160, height: 90 },
      },
      video: { samples: [], mediaTimeOffsetSeconds: 0, bitrateBps: undefined },
    };
    const request = {
      operation: "webcodecs",
      language: "en",
      job: {
        name: "clip",
        mode: "individual",
        inputs: [{ fileId: "f0", fileName: "input.mp4", fileSize: 1, duration: 1, width: 160, height: 90, start: 0, end: 1 }],
      },
      task,
      fileLabels: { concatenated: "joined", passthrough: "copied", converted: "converted", animation: "animation", audio: "audio" },
    };
    const deps = {
      metrics: undefined,
      reportProgress: () => undefined,
      setFailureStage: () => undefined,
    };
    const signal = new AbortController().signal;

    await assert.rejects(
      () => encode.encodeWebCodecsJob(request, [input], {}, signal, undefined, deps),
      /Output video configuration is unavailable/,
    );

    await assert.rejects(
      () => encode.encodeVideoInput({
        input,
        inputIndex: 0,
        descriptor: { start: 0, end: 1 },
        task,
        baseDimensions: [160, 90],
        frameRate: 30,
        startFrameIndex: 0,
        frameCount: 30,
        quantizedDuration: 1,
        segmentOffsetMicroseconds: 0,
        totalDurationMicroseconds: 1_000_000,
        normalizeForConcat: false,
        language: "en",
        videoEncoder: {},
        target: {},
        signal,
        reportProgress: () => undefined,
        onEncodedFrame: () => true,
      }),
      /The selected video range is unavailable/,
    );

    await encode.encodeAudioInputs(request, [{ ...input, profile: { ...input.profile, audio: undefined } }], {}, {}, signal, () => undefined, 30);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
