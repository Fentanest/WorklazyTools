import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { build } from "esbuild";

import { probeMp4MetadataLightweight } from "../../src/features/video-studio/videoMp4Probe.ts";
import { createVideoResultStorageSession, resolveVideoResultFile } from "../../src/features/video-studio/videoResultStorage.ts";
import {
  computeComplementSegments,
  findNearestPrecedingKeyframe,
  normalizeVideoSegments,
  quantizeRangesToFrameGrid,
  resolveEffectiveEditRanges,
  resolveMaskRangesForInput,
  resolveMaskRangesToOutputTimeline,
} from "../../src/features/video-studio/videoRanges.ts";
import {
  compareVideoStreamAudioProfiles,
  compareVideoStreamInputProfiles,
  planCopiedAudioSamples,
  resolveStreamCopySegmentTiming,
  selectAudioStreamSamples,
  selectVideoStreamSamples,
} from "../../src/features/video-studio/videoStreamCopy.ts";
import { offloadConcatSegment, withMountedConcatSegments } from "../../src/features/video-studio/videoConcatSegments.ts";
import {
  analyzeConcatAudioNormalization,
  areCopyConcatVideoStreamsCompatible,
  createVideoConcatFinalArguments,
  outputDimensionsForSource,
  shouldUsePcmConcatAudio,
} from "../../src/features/video-studio/videoEncoding.ts";
import { decideVideoProcessingRoute, isBlockedFfmpegHevcEncode, isSafeFfmpegOutputSize } from "../../src/features/video-studio/videoRouting.ts";
import { insertVideoEditListInMoov } from "../../src/features/video-studio/videoMp4EditList.ts";

const labels = {
  concatenated: "joined",
  passthrough: "copied",
  converted: "converted",
  animation: "animation",
  audio: "audio",
};

const copyTask = {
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
};

function sample(number, dts, cts, duration, timescale, isSync = false, offset = number * 100, size = 50) {
  return { number, offset, size, dts, cts, duration, timescale, isSync };
}

function profile(overrides = {}) {
  return {
    codec: "h264",
    video: {
      codecName: "avc1.64001f",
      sampleEntry: "avc1",
      configuration: new Uint8Array([1, 2, 3]),
      width: 160,
      height: 90,
    },
    audio: {
      codecName: "mp4a.40.2",
      sampleEntry: "mp4a",
      configuration: new Uint8Array([0x12, 0x10]),
      channelCount: 2,
      sampleRate: 48_000,
    },
    ...overrides,
  };
}

test("videoRanges normalize, complement, effective edits, frame quantization, keyframes and masks", () => {
  assert.deepEqual(
    normalizeVideoSegments(
      [
        { id: "b", start: 5, end: 8 },
        { id: "a", start: 1, end: 2 },
        { id: "c", start: 1.5, end: 3 },
        { id: "tiny", start: 4, end: 4.01 },
      ],
      10,
    ),
    [
      { id: "a", start: 1, end: 3 },
      { id: "b", start: 5, end: 8 },
    ],
  );
  assert.deepEqual(normalizeVideoSegments([], 10, 2, 4), [{ id: "segment-default", start: 2, end: 4 }]);
  assert.deepEqual(normalizeVideoSegments([], 0, 0, 1), []);

  assert.deepEqual(computeComplementSegments([{ start: 2, end: 4 }, { start: 5, end: 7 }], 10), [
    { start: 0, end: 2 },
    { start: 4, end: 5 },
    { start: 7, end: 10 },
  ]);
  assert.deepEqual(computeComplementSegments([], 10), [{ start: 0, end: 10 }]);
  assert.deepEqual(computeComplementSegments([{ start: 0, end: 10 }], 10), []);

  const editRanges = [{ start: 2, end: 4 }, { start: 6, end: 8 }];
  assert.deepEqual(resolveEffectiveEditRanges(editRanges, 10, "keep", "both"), {
    kind: "cut",
    ranges: [{ start: 2, end: 4 }, { start: 6, end: 8 }],
    blocked: false,
  });
  assert.deepEqual(resolveEffectiveEditRanges(editRanges, 10, "remove", "both"), {
    kind: "cut",
    ranges: [{ start: 0, end: 2 }, { start: 4, end: 6 }, { start: 8, end: 10 }],
    blocked: false,
  });
  assert.deepEqual(resolveEffectiveEditRanges(editRanges, 10, "keep", "audio"), {
    kind: "audio-extract",
    ranges: [{ start: 2, end: 4 }, { start: 6, end: 8 }],
    blocked: false,
  });
  assert.deepEqual(resolveEffectiveEditRanges(editRanges, 10, "remove", "audio"), {
    kind: "audio-mask",
    ranges: [{ start: 0, end: 10 }],
    maskRanges: [{ start: 2, end: 4 }, { start: 6, end: 8 }],
    blocked: false,
  });
  assert.deepEqual(resolveEffectiveEditRanges(editRanges, 10, "keep", "video"), {
    kind: "silent-video-cut",
    ranges: [{ start: 2, end: 4 }, { start: 6, end: 8 }],
    blocked: false,
  });
  assert.deepEqual(resolveEffectiveEditRanges(editRanges, 10, "remove", "video"), {
    kind: "video-mask",
    ranges: [{ start: 0, end: 10 }],
    maskRanges: [{ start: 2, end: 4 }, { start: 6, end: 8 }],
    blocked: false,
  });
  assert.equal(resolveEffectiveEditRanges([], 10, "keep", "both").blocked, true);

  const quantized = quantizeRangesToFrameGrid([{ start: 0, end: 1 }, { start: 1.5, end: 2.25 }], 30);
  assert.equal(quantized.length, 2);
  assert.deepEqual(
    {
      start: quantized[0].start,
      end: quantized[0].end,
      frameCount: quantized[0].frameCount,
      startFrameIndex: quantized[0].startFrameIndex,
      outputStartMicroseconds: quantized[0].outputStartMicroseconds,
      outputEndMicroseconds: quantized[0].outputEndMicroseconds,
      quantizedDuration: quantized[0].quantizedDuration,
    },
    { start: 0, end: 1, frameCount: 30, startFrameIndex: 0, outputStartMicroseconds: 0, outputEndMicroseconds: 1_000_000, quantizedDuration: 1 },
  );
  assert.equal(quantized[1].frameCount, 23);
  assert.equal(quantized[1].startFrameIndex, 30);
  assert.equal(quantized[1].outputStartMicroseconds, 1_000_000);
  assert.equal(quantized[1].outputEndMicroseconds, 1_766_667);
  assert.ok(Math.abs(quantized[1].quantizedEnd - (1.5 + 23 / 30)) < 1e-9);
  assert.deepEqual(quantizeRangesToFrameGrid([{ start: 0, end: 1 }], 0), []);
  assert.deepEqual(quantizeRangesToFrameGrid([{ start: 0, end: 1 }], Number.NaN), []);

  assert.equal(findNearestPrecedingKeyframe(undefined, 1), undefined);
  assert.equal(findNearestPrecedingKeyframe([], 1), undefined);
  assert.equal(findNearestPrecedingKeyframe([3, 0, 1.5, Number.NaN], 2), 1.5);
  assert.equal(findNearestPrecedingKeyframe([0, 1.5, 3], 5), 3);
  assert.equal(findNearestPrecedingKeyframe([0, 1.5, 3], -1), 0);
  assert.equal(findNearestPrecedingKeyframe([0, 1.5, 3], 1.4999995), 1.5);

  assert.deepEqual(
    resolveMaskRangesForInput(
      [
        { inputIndex: 0, start: 1, end: 3, style: "freeze" },
        { inputIndex: 1, start: 1, end: 2 },
        { inputIndex: 0, fullInput: true, style: "freeze" },
        { start: 2.5, end: 5, style: "blackout" },
        { start: 0, end: 1 },
        { inputIndex: 0, start: -1, end: 10 },
      ],
      "blackout",
      0,
      4,
      2,
    ),
    [
      { start: 1, end: 3, style: "freeze" },
      { start: 0, end: 4, style: "freeze" },
      { start: 0.5, end: 3, style: "blackout" },
      { start: 0, end: 4, style: "blackout" },
    ],
  );
  assert.deepEqual(resolveMaskRangesForInput(undefined, "blackout", 0, 4, 0), []);
  assert.deepEqual(resolveMaskRangesForInput([{ start: 0, end: 1 }], "blackout", 0, 0, 0), []);

  assert.deepEqual(
    resolveMaskRangesToOutputTimeline(
      [
        { inputIndex: 1, start: 0.5, end: 2, style: "blackout" },
        { inputIndex: 2, fullInput: true, style: "freeze" },
        { start: 1, end: 5.5, style: "freeze" },
        { inputIndex: 1, start: -1, end: 10 },
        { inputIndex: 0, start: 0.05, end: 0.05 },
      ],
      "blackout",
      [2, 3, 1],
    ),
    [
      { start: 2.5, end: 4, style: "blackout" },
      { start: 5, end: 6, style: "freeze" },
      { start: 1, end: 5.5, style: "freeze" },
      { start: 2, end: 5, style: "blackout" },
    ],
  );
  assert.deepEqual(resolveMaskRangesToOutputTimeline([{ start: 0, end: 1 }], "blackout", []), []);
});

test("videoStreamCopy profile comparison, sample selection, timing and audio placement", () => {
  const base = profile();
  const differentAudio = profile({ audio: { ...base.audio, sampleRate: 44_100 } });
  const differentVideo = profile({ video: { ...base.video, width: 320 } });
  assert.equal(compareVideoStreamInputProfiles([base, profile()], true), true);
  assert.equal(compareVideoStreamInputProfiles([base, differentAudio], true), false);
  assert.equal(compareVideoStreamInputProfiles([base, differentAudio], false), true);
  assert.equal(compareVideoStreamInputProfiles([base, differentVideo], true), false);
  assert.equal(compareVideoStreamInputProfiles([], true), false);
  assert.equal(compareVideoStreamAudioProfiles([base, profile()]), true);
  assert.equal(compareVideoStreamAudioProfiles([base, differentAudio]), false);
  assert.equal(compareVideoStreamAudioProfiles([profile({ audio: undefined }), profile({ audio: undefined })]), true);
  assert.equal(compareVideoStreamAudioProfiles([]), false);

  const videoSamples = [
    sample(0, 0, 0, 5, 10, true),
    sample(1, 5, 5, 5, 10),
    sample(2, 10, 10, 5, 10, true),
    sample(3, 15, 15, 5, 10),
    sample(4, 20, 20, 5, 10, true),
    sample(5, 25, 25, 5, 10),
  ];
  const selection = selectVideoStreamSamples(videoSamples, 1.4, 2.2, 0);
  assert.ok(selection);
  assert.deepEqual(selection.samples.map((entry) => entry.number), [2, 3, 4]);
  assert.equal(selection.snappedPresentationSeconds, 1);
  assert.equal(selection.firstDecodeSeconds, 1);
  assert.equal(selection.endDecodeSeconds, 2.5);
  const firstKeyframeFallback = selectVideoStreamSamples(videoSamples.slice(2), 0.2, 1.6, 0);
  assert.ok(firstKeyframeFallback);
  assert.deepEqual(firstKeyframeFallback.samples.map((entry) => entry.number), [2, 3]);
  assert.equal(firstKeyframeFallback.snappedPresentationSeconds, 1);
  assert.equal(selectVideoStreamSamples(videoSamples.map((entry) => ({ ...entry, isSync: false })), 0, 1, 0), undefined);

  const timingSamples = Array.from({ length: 30 }, (_, index) => sample(index, index * 1000, index * 1000, 1000, 30_000, index === 0));
  const timingSelection = selectVideoStreamSamples(timingSamples, 0, 1, 0);
  assert.ok(timingSelection);
  assert.deepEqual(resolveStreamCopySegmentTiming(timingSelection, 0, 1), {
    videoOriginDecodeSeconds: 0,
    audioOriginSeconds: 0,
    audioEndLimitSeconds: 1,
    videoDurationSeconds: 1,
  });

  const audioSamples = [
    sample(0, 0, 0, 1024, 48_000),
    sample(1, 1024, 1024, 1024, 48_000),
    sample(2, 2048, 2048, 1024, 48_000),
    sample(3, 3072, 3072, 1024, 48_000),
  ];
  assert.deepEqual(selectAudioStreamSamples(audioSamples, 0.02, 0.05, 0).map((entry) => entry.number), [1, 2]);
  assert.deepEqual(selectAudioStreamSamples(audioSamples, 0.02, 0.05, 0.01).map((entry) => entry.number), [2]);

  const singlePlanned = planCopiedAudioSamples(
    [{
      samples: [sample(0, 2, 2, 5, 10), sample(1, 7, 7, 5, 10), sample(2, 12, 12, 5, 10)],
      mediaTimeOffsetSeconds: 0,
      startSeconds: 0.2,
      endSeconds: 1.2,
    }],
    [{ outputStartMicroseconds: 0, outputEndMicroseconds: 1_000_000 }],
  );
  assert.deepEqual(
    singlePlanned[0].map((placement) => [placement.sample.number, placement.timestampMicroseconds, placement.durationMicroseconds]),
    [[0, 0, 500_000], [1, 500_000, 500_000]],
  );

  const multiPlanned = planCopiedAudioSamples(
    [
      {
        samples: [sample(0, 0, 0, 5, 10), sample(1, 5, 5, 5, 10)],
        mediaTimeOffsetSeconds: 0,
        startSeconds: 0,
        endSeconds: 1,
      },
      {
        samples: [sample(2, 0, 0, 5, 10), sample(3, 5, 5, 5, 10)],
        mediaTimeOffsetSeconds: 0,
        startSeconds: 0,
        endSeconds: 1,
      },
    ],
    [
      { outputStartMicroseconds: 0, outputEndMicroseconds: 1_000_000 },
      { outputStartMicroseconds: 1_000_000, outputEndMicroseconds: 2_000_000 },
    ],
  );
  assert.deepEqual(
    multiPlanned.map((placements) => placements.map((placement) => [placement.sample.number, placement.timestampMicroseconds, placement.durationMicroseconds])),
    [
      [[0, 0, 500_000], [1, 500_000, 500_000]],
      [[2, 1_000_000, 500_000], [3, 1_500_000, 500_000]],
    ],
  );
  assert.deepEqual(
    planCopiedAudioSamples(
      [
        { samples: [sample(0, 0, 0, 5, 10)], mediaTimeOffsetSeconds: 0, startSeconds: 0 },
        { samples: [sample(1, 0, 0, 5, 10)], mediaTimeOffsetSeconds: 0, startSeconds: 0 },
      ],
      [{ outputStartMicroseconds: 0, outputEndMicroseconds: 1_000_000 }],
    )[1],
    [],
  );
});

test("videoConcatSegments offloads and mounts concat segments with cleanup", async () => {
  const calls = [];
  let fileBytes = new Uint8Array([0, 1, 2, 3, 4]).subarray(1, 4);
  const filesystem = {
    async readFile(name) {
      calls.push(["readFile", name]);
      return fileBytes;
    },
    async deleteFile(name) {
      calls.push(["deleteFile", name]);
      return true;
    },
    async createDir(name) {
      calls.push(["createDir", name]);
      return true;
    },
    async mount(type, options, mountPoint) {
      calls.push(["mount", type, options.blobs.map((blob) => blob.name), mountPoint]);
      return true;
    },
    async unmount(mountPoint) {
      calls.push(["unmount", mountPoint]);
      return true;
    },
    async deleteDir(mountPoint) {
      calls.push(["deleteDir", mountPoint]);
      return true;
    },
  };
  const offloaded = await offloadConcatSegment(filesystem, "segment-0.mkv");
  assert.equal(offloaded.name, "segment-0.mkv");
  assert.deepEqual(new Uint8Array(await offloaded.data.arrayBuffer()), new Uint8Array([1, 2, 3]));
  assert.deepEqual(calls, [["readFile", "segment-0.mkv"], ["deleteFile", "segment-0.mkv"]]);
  await assert.rejects(
    () => offloadConcatSegment({ ...filesystem, readFile: async () => "text" }, "segment-1.mkv"),
    /not binary data/,
  );
  await assert.rejects(
    () => offloadConcatSegment({ ...filesystem, deleteFile: async () => false }, "segment-2.mkv"),
    /Unable to release concat segment segment-2\.mkv/,
  );

  calls.length = 0;
  const result = await withMountedConcatSegments(
    filesystem,
    "/segments",
    [{ name: "a.mkv", data: new Blob([new Uint8Array([7, 8])]) }],
    async (names) => {
      calls.push(["operation", names]);
      return names.length;
    },
  );
  assert.equal(result, 1);
  assert.deepEqual(calls, [
    ["createDir", "/segments"],
    ["mount", "WORKERFS", ["a.mkv"], "/segments"],
    ["operation", ["/segments/a.mkv"]],
    ["unmount", "/segments"],
    ["deleteDir", "/segments"],
  ]);

  calls.length = 0;
  await assert.rejects(
    () => withMountedConcatSegments(filesystem, "/segments", [], async () => { throw new Error("operation failed"); }),
    /operation failed/,
  );
  assert.deepEqual(calls.slice(-2), [["unmount", "/segments"], ["deleteDir", "/segments"]]);
  await assert.rejects(
    () => withMountedConcatSegments({ ...filesystem, mount: async () => false }, "/segments", [], async () => 1),
    /Unable to mount concat segments at \/segments/,
  );
  await assert.rejects(
    () => withMountedConcatSegments({ ...filesystem, createDir: async () => false }, "/segments", [], async () => 1),
    /Unable to create concat segment directory \/segments/,
  );
});

test("videoEncoding concatenation, audio normalization, bitrate audio policy and output dimensions", () => {
  const silent = { video: { codec: "h264", width: 160, height: 90 } };
  const aac48 = { video: { codec: "h264", width: 160, height: 90 }, audio: { codec: "aac", sampleRate: 48_000, channels: 2 } };
  assert.deepEqual(analyzeConcatAudioNormalization([silent, silent]), {
    anyHasAudio: false,
    hasSilentInput: false,
    hasMismatchedAudio: false,
    requiresNormalization: false,
  });
  assert.deepEqual(analyzeConcatAudioNormalization([aac48, aac48]), {
    anyHasAudio: true,
    hasSilentInput: false,
    hasMismatchedAudio: false,
    requiresNormalization: false,
  });
  assert.deepEqual(analyzeConcatAudioNormalization([aac48, silent]), {
    anyHasAudio: true,
    hasSilentInput: true,
    hasMismatchedAudio: false,
    requiresNormalization: true,
  });
  assert.deepEqual(analyzeConcatAudioNormalization([aac48, { ...aac48, audio: { ...aac48.audio, sampleRate: 44_100 } }]), {
    anyHasAudio: true,
    hasSilentInput: false,
    hasMismatchedAudio: true,
    requiresNormalization: true,
  });
  assert.equal(analyzeConcatAudioNormalization([{ audio: { codec: "aac" } }]).hasMismatchedAudio, true);

  assert.equal(areCopyConcatVideoStreamsCompatible([{ streamInfo: aac48 }]), true);
  assert.equal(
    areCopyConcatVideoStreamsCompatible([
      { streamInfo: aac48 },
      { streamInfo: { ...aac48, video: { ...aac48.video, width: 320 } } },
    ]),
    false,
  );
  const signature = { codec: "avc1.64001f", sampleEntry: "avc1", width: 160, height: 90, avcC: "config" };
  assert.equal(
    areCopyConcatVideoStreamsCompatible([
      { streamInfo: aac48, mp4Signature: signature },
      { streamInfo: aac48, mp4Signature: { ...signature } },
    ]),
    true,
  );
  assert.equal(
    areCopyConcatVideoStreamsCompatible([
      { streamInfo: aac48, mp4Signature: signature },
      { streamInfo: aac48, mp4Signature: { ...signature, avcC: "other" } },
    ]),
    false,
  );
  assert.equal(
    areCopyConcatVideoStreamsCompatible([
      { streamInfo: aac48, parameterSetSignature: "SPS" },
      { streamInfo: aac48, parameterSetSignature: "SPS" },
    ]),
    true,
  );
  assert.equal(
    areCopyConcatVideoStreamsCompatible([
      { streamInfo: aac48, parameterSetSignature: "SPS" },
      { streamInfo: aac48, parameterSetSignature: "OTHER" },
    ]),
    false,
  );
  assert.equal(
    areCopyConcatVideoStreamsCompatible([
      { streamInfo: aac48 },
      { streamInfo: aac48 },
    ]),
    false,
  );

  assert.equal(shouldUsePcmConcatAudio(copyTask), false);
  assert.equal(shouldUsePcmConcatAudio({ ...copyTask, bitrate: "5M" }), true);
  assert.equal(shouldUsePcmConcatAudio({ ...copyTask, videoMaskRanges: [{ start: 0, end: 1 }] }), true);
  assert.equal(shouldUsePcmConcatAudio({ ...copyTask, audioMaskRanges: [{ start: 0, end: 1 }] }), true);
  assert.equal(shouldUsePcmConcatAudio({ ...copyTask, audioMode: "remove" }), false);
  assert.equal(shouldUsePcmConcatAudio({ kind: "gif", fps: 10, width: 480 }), false);

  assert.deepEqual(
    createVideoConcatFinalArguments("list.txt", { ...copyTask, bitrate: "5M" }, "out.mp4", false),
    ["-f", "concat", "-safe", "0", "-i", "list.txt", "-c", "copy", "-movflags", "+faststart", "out.mp4"],
  );
  assert.deepEqual(
    createVideoConcatFinalArguments("list.txt", { ...copyTask, codec: "hevc", bitrate: "5M" }, "out.mp4", true),
    [
      "-f", "concat", "-safe", "0", "-i", "list.txt",
      "-map", "0:v:0", "-c:v", "copy", "-map", "0:a:0?",
      "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
      "-tag:v", "hvc1", "-movflags", "+faststart", "out.mp4",
    ],
  );
  assert.deepEqual(
    createVideoConcatFinalArguments("list.txt", { ...copyTask, container: "webm", codec: "vp9", bitrate: "5M", audioBitrate: "128k" }, "out.webm", true),
    [
      "-f", "concat", "-safe", "0", "-i", "list.txt",
      "-map", "0:v:0", "-c:v", "copy", "-map", "0:a:0?",
      "-c:a", "libopus", "-b:a", "128k", "-ar", "48000", "-ac", "2",
      "out.webm",
    ],
  );

  assert.deepEqual(outputDimensionsForSource(1920, 1080, "source", "source"), [1920, 1080]);
  assert.deepEqual(outputDimensionsForSource(1080, 1920, "source", "source"), [1080, 1920]);
  assert.deepEqual(outputDimensionsForSource(1920, 1080, "9:16", "720"), [720, 1280]);
  assert.deepEqual(outputDimensionsForSource(1080, 1920, "1:1", "480"), [480, 480]);
  assert.deepEqual(outputDimensionsForSource(1080, 1920, "16:9", "1080"), [1920, 1080]);
  assert.deepEqual(outputDimensionsForSource(641, 361, "source", "source"), [638, 360]);
});

test("videoRouting routes all streaming and fallback decisions", () => {
  const base = {
    container: "mp4",
    codec: "h264",
    bitrateMode: "copy",
    audioMode: "copy",
    opfsAvailable: true,
    quota: "enough",
    estimatedOutputBytes: 64 * 1024 * 1024,
  };
  assert.equal(decideVideoProcessingRoute({ ...base, bitrateMode: "crf" }).reasonCode, "CRF_REQUIRES_FFMPEG");
  assert.equal(decideVideoProcessingRoute({ ...base, container: "mkv" }).reasonCode, "CONTAINER_REQUIRES_FFMPEG");
  assert.equal(decideVideoProcessingRoute({ ...base, codec: "vp9" }).reasonCode, "CODEC_REQUIRES_FFMPEG");
  assert.equal(decideVideoProcessingRoute({ ...base, audioMode: "encode" }).reasonCode, "COPY_AUDIO_ENCODE_REQUIRES_FFMPEG");
  assert.equal(decideVideoProcessingRoute({ ...base, opfsAvailable: false }).reasonCode, "OPFS_UNAVAILABLE");
  assert.equal(decideVideoProcessingRoute({ ...base, quota: "unknown" }).reasonCode, "QUOTA_UNKNOWN");
  assert.equal(decideVideoProcessingRoute({ ...base, quota: "insufficient" }).reasonCode, "QUOTA_INSUFFICIENT");
  assert.equal(decideVideoProcessingRoute({ ...base, streamCopyCompatible: false }).reasonCode, "STREAM_COPY_INCOMPATIBLE");
  assert.equal(decideVideoProcessingRoute(base).reasonCode, "STREAM_COPY_PENDING");
  assert.deepEqual(decideVideoProcessingRoute({ ...base, streamCopyCompatible: true }), {
    route: "stream-copy",
    plannedStreamingRoute: "stream-copy",
    reasonCode: "STREAM_COPY_READY",
    failureFallbacks: {
      audio: { route: "ffmpeg", reasonCode: "FALLBACK_OUTPUT_WITHIN_SAFE_LIMIT" },
      "audio-demux": { route: "ffmpeg", reasonCode: "FALLBACK_OUTPUT_WITHIN_SAFE_LIMIT" },
      "video-codec": { route: "ffmpeg", reasonCode: "FALLBACK_OUTPUT_WITHIN_SAFE_LIMIT" },
      "mux-write": { route: "ffmpeg", reasonCode: "FALLBACK_OUTPUT_WITHIN_SAFE_LIMIT" },
      quota: { route: "ffmpeg", reasonCode: "FALLBACK_OUTPUT_WITHIN_SAFE_LIMIT" },
    },
  });
  assert.equal(decideVideoProcessingRoute({ ...base, streamCopyCompatible: true, hasAudioMask: true }).reasonCode, "HYBRID_READY");
  assert.equal(decideVideoProcessingRoute({ ...base, streamCopyCompatible: true, hasAudioMask: true }).route, "hybrid");
  assert.equal(decideVideoProcessingRoute({ ...base, bitrateMode: "target", audioMode: "remove" }).reasonCode, "WEBCODECS_PENDING");
  assert.equal(decideVideoProcessingRoute({ ...base, bitrateMode: "target", audioMode: "remove", webCodecsCompatible: true }).route, "webcodecs");
  assert.equal(decideVideoProcessingRoute({ ...base, bitrateMode: "target", audioMode: "remove", webCodecsCompatible: false }).reasonCode, "WEBCODECS_INCOMPATIBLE");
  assert.equal(decideVideoProcessingRoute({ ...base, bitrateMode: "target", audioMode: "remove", webCodecsCompatible: false, hybridCompatible: true }).route, "hybrid");
  assert.equal(decideVideoProcessingRoute({ ...base, bitrateMode: "target", audioMode: "remove", hasVideoMask: true }).plannedStreamingRoute, "webcodecs");
  assert.equal(
    decideVideoProcessingRoute({ ...base, estimatedOutputBytes: 1.5 * 1024 * 1024 * 1024 + 1 }).failureFallbacks["mux-write"].route,
    "reject",
  );
  assert.equal(decideVideoProcessingRoute({ ...base, bitrateMode: "crf" }).failureFallbacks.quota.route, "ffmpeg");

  assert.equal(isBlockedFfmpegHevcEncode({ ...copyTask, codec: "hevc", bitrate: "5M" }, "ffmpeg"), true);
  assert.equal(isBlockedFfmpegHevcEncode({ ...copyTask, codec: "hevc", bitrate: "copy" }, "ffmpeg"), false);
  assert.equal(isBlockedFfmpegHevcEncode({ ...copyTask, codec: "hevc", bitrate: "5M" }, "stream-copy"), false);
  assert.equal(isBlockedFfmpegHevcEncode({ kind: "gif", fps: 10, width: 480 }, "ffmpeg"), false);
  assert.equal(isSafeFfmpegOutputSize(1.5 * 1024 * 1024 * 1024), true);
  assert.equal(isSafeFfmpegOutputSize(1.5 * 1024 * 1024 * 1024 + 1), false);
  assert.equal(isSafeFfmpegOutputSize(0), true);
  assert.equal(isSafeFfmpegOutputSize(-1), false);
  assert.equal(isSafeFfmpegOutputSize(Number.NaN), false);
});

function parseBoxes(bytes, view, start, end) {
  const boxes = [];
  let offset = start;
  while (offset < end) {
    let size = view.getUint32(offset, false);
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
    let headerSize = 8;
    if (size === 1) {
      size = view.getUint32(offset + 8, false) * 4294967296 + view.getUint32(offset + 12, false);
      headerSize = 16;
    }
    boxes.push({ type, start: offset, size, headerSize, end: offset + size });
    offset += size;
  }
  return boxes;
}

test("insertVideoEditListInMoov writes a valid video elst box that ffprobe parses", () => {
  const directory = mkdtempSync(join(tmpdir(), "rbase-video-edit-list-"));
  try {
    const sourcePath = join(directory, "source.mp4");
    execFileSync("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=30:duration=1.5",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1.5",
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23", "-bf", "2",
      "-g", "30", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2",
      "-shortest", "-use_editlist", "0", sourcePath,
    ], { timeout: 30_000 });
    const source = new Uint8Array(readFileSync(sourcePath));
    const sourceView = new DataView(source.buffer, source.byteOffset, source.byteLength);
    const topLevel = parseBoxes(source, sourceView, 0, source.length);
    const moov = topLevel.find((box) => box.type === "moov");
    assert.ok(moov);
    const moovBytes = source.slice(moov.start, moov.end);
    const patchedMoov = insertVideoEditListInMoov(moovBytes, 0.1);
    assert.equal(patchedMoov.byteLength, moovBytes.byteLength + 36);
    assert.equal(insertVideoEditListInMoov(moovBytes, 0), moovBytes);
    assert.equal(insertVideoEditListInMoov(moovBytes, Number.NaN), moovBytes);
    assert.equal(insertVideoEditListInMoov(new Uint8Array([0, 0, 0, 12, 109, 111, 111, 118, 1, 2, 3, 4]), 0.1).byteLength, 12);

    const patchedView = new DataView(patchedMoov.buffer, patchedMoov.byteOffset, patchedMoov.byteLength);
    const [patchedMoovBox] = parseBoxes(patchedMoov, patchedView, 0, patchedMoov.length);
    assert.equal(patchedMoovBox.type, "moov");
    assert.equal(patchedMoovBox.size, patchedMoov.byteLength);
    const moovChildren = parseBoxes(patchedMoov, patchedView, patchedMoovBox.start + patchedMoovBox.headerSize, patchedMoovBox.end);
    const mvhd = moovChildren.find((box) => box.type === "mvhd");
    assert.ok(mvhd);
    const mvhdPayload = mvhd.start + mvhd.headerSize;
    const movieTimescale = patchedView.getUint32(mvhdPayload + 12, false);
    const movieDuration = patchedView.getUint32(mvhdPayload + 16, false);
    assert.ok(movieTimescale > 0 && movieDuration > 0);

    let videoTrack;
    let elst;
    let mediaTimescale = 0;
    for (const trak of moovChildren.filter((box) => box.type === "trak")) {
      const trakChildren = parseBoxes(patchedMoov, patchedView, trak.start + trak.headerSize, trak.end);
      const mdia = trakChildren.find((box) => box.type === "mdia");
      if (!mdia) continue;
      const mdiaChildren = parseBoxes(patchedMoov, patchedView, mdia.start + mdia.headerSize, mdia.end);
      const hdlr = mdiaChildren.find((box) => box.type === "hdlr");
      if (!hdlr) continue;
      const handlerType = String.fromCharCode(
        patchedMoov[hdlr.start + hdlr.headerSize + 8],
        patchedMoov[hdlr.start + hdlr.headerSize + 9],
        patchedMoov[hdlr.start + hdlr.headerSize + 10],
        patchedMoov[hdlr.start + hdlr.headerSize + 11],
      );
      if (handlerType !== "vide") continue;
      videoTrack = trak;
      const mdhd = mdiaChildren.find((box) => box.type === "mdhd");
      const mdhdPayload = mdhd.start + mdhd.headerSize;
      mediaTimescale = patchedView.getUint32(mdhdPayload + 12, false);
      const edts = trakChildren.find((box) => box.type === "edts");
      assert.ok(edts);
      assert.equal(edts.size, 36);
      const edtsChildren = parseBoxes(patchedMoov, patchedView, edts.start + edts.headerSize, edts.end);
      elst = edtsChildren.find((box) => box.type === "elst");
      break;
    }
    assert.ok(videoTrack && elst);
    assert.equal(elst.size, 28);
    const elstPayload = elst.start + elst.headerSize;
    assert.equal(patchedMoov[elstPayload], 0);
    assert.equal(patchedView.getUint32(elstPayload + 4, false), 1);
    assert.equal(patchedView.getUint32(elstPayload + 8, false), movieDuration);
    assert.equal(patchedView.getInt32(elstPayload + 12, false), Math.round(0.1 * mediaTimescale));
    assert.equal(patchedView.getInt16(elstPayload + 16, false), 1);
    assert.equal(patchedView.getInt16(elstPayload + 18, false), 0);

    const patchedFile = new Uint8Array(source.length + patchedMoov.length - moovBytes.length);
    patchedFile.set(source.subarray(0, moov.start), 0);
    patchedFile.set(patchedMoov, moov.start);
    patchedFile.set(source.subarray(moov.end), moov.start + patchedMoov.length);
    const patchedPath = join(directory, "patched.mp4");
    writeFileSync(patchedPath, patchedFile);
    const probe = JSON.parse(execFileSync("ffprobe", [
      "-v", "error", "-show_entries", "stream=codec_type,codec_name", "-of", "json", patchedPath,
    ], { encoding: "utf8" }));
    const streams = probe.streams.map((stream) => `${stream.codec_type}:${stream.codec_name}`);
    assert.deepEqual(streams.sort(), ["audio:aac", "video:h264"]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

function makeVideo(directory, name, { width = 160, height = 90, duration = 3, color = null, audioFrequency = 440, keyframeInterval = 1, bframes = 0 } = {}) {
  const path = join(directory, name);
  const videoSource = color
    ? `color=c=${color}:s=${width}x${height}:r=30:d=${duration}`
    : `testsrc2=size=${width}x${height}:rate=30:duration=${duration}`;
  execFileSync("ffmpeg", [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", videoSource,
    "-f", "lavfi", "-i", `sine=frequency=${audioFrequency}:sample_rate=48000:duration=${duration}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "28",
    "-bf", String(bframes), "-g", String(keyframeInterval), "-keyint_min", String(keyframeInterval), "-sc_threshold", "0",
    "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2",
    "-shortest", "-movflags", "+faststart", path,
  ], { timeout: 30_000 });
  return { path, file: new File([readFileSync(path)], name, { type: "video/mp4" }) };
}

function ffprobeJson(path) {
  return JSON.parse(execFileSync("ffprobe", [
    "-v", "error", "-show_format", "-show_streams", "-count_frames", "-of", "json", path,
  ], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 }));
}

function ffprobePackets(path) {
  const probe = JSON.parse(execFileSync("ffprobe", [
    "-v", "error", "-show_packets", "-show_data_hash", "md5", "-of", "json", path,
  ], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }));
  const video = [];
  const audio = [];
  for (const packet of probe.packets ?? []) {
    if (packet.codec_type === "video") {
      video.push(packet.data_hash);
    } else if (packet.codec_type === "audio") {
      audio.push({
        dts: Number(packet.dts_time),
        hash: packet.data_hash,
      });
    }
  }
  return { video, audio, audioHashes: audio.map((packet) => packet.hash) };
}

function audioHashesInRange(audioPackets, startSeconds, endSeconds) {
  return audioPackets
    .filter((packet) => packet.dts >= startSeconds - 1e-5 && packet.dts < endSeconds - 1e-5)
    .map((packet) => packet.hash);
}

function describeStreams(probe) {
  return {
    streams: probe.streams.map((stream) => ({
      type: stream.codec_type,
      codec: stream.codec_name,
      width: stream.width,
      height: stream.height,
      frames: stream.nb_read_frames === undefined ? undefined : Number(stream.nb_read_frames),
    })),
    duration: Number(probe.format.duration),
  };
}

function installStorage(storage) {
  const previous = Object.getOwnPropertyDescriptor(globalThis.navigator, "storage");
  Object.defineProperty(globalThis.navigator, "storage", { configurable: true, value: storage });
  return () => {
    if (previous) Object.defineProperty(globalThis.navigator, "storage", previous);
    else delete globalThis.navigator.storage;
  };
}

let runCounter = 0;

function createWorkerHarness(files) {
  const messages = [];
  let closed = false;
  let closedResolve;
  const closedPromise = new Promise((resolveClosed) => { closedResolve = resolveClosed; });
  let readyResolve;
  const ready = new Promise((resolveReady) => { readyResolve = resolveReady; });
  let terminalResolve;
  let terminalReject;
  const terminal = new Promise((resolveTerminal, rejectTerminal) => {
    terminalResolve = resolveTerminal;
    terminalReject = rejectTerminal;
  });
  const worker = {
    postMessage(message) {
      messages.push(message);
      if (message.type === "ready") {
        readyResolve();
      } else if (message.type === "request-input-file") {
        const file = files[message.fileId];
        queueMicrotask(() => worker.onmessage?.({ data: { type: "input-file", fileId: message.fileId, file } }));
      } else if (message.type === "preflight-result") {
        terminalResolve({ kind: "preflight", probe: message.probe, messages });
      } else if (message.type === "result") {
        terminalResolve({ kind: "result", result: message.result, messages });
      } else if (message.type === "error") {
        terminalReject(new Error(`worker failed at ${message.failureStage}`));
      } else if (message.type === "canceled") {
        terminalReject(new Error("worker canceled"));
      }
    },
    onmessage: null,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    close() {
      closed = true;
      closedResolve();
    },
  };
  return { worker, ready, terminal, closedPromise, messages, isClosed: () => closed };
}

async function runStreamWorker(bundleUrl, files, requestMessage) {
  const harness = createWorkerHarness(files);
  const previousSelf = globalThis.self;
  globalThis.self = harness.worker;
  try {
    await import(`${bundleUrl}?run=${++runCounter}`);
    await harness.ready;
    assert.ok(globalsReady(harness.worker));
    harness.worker.onmessage({ data: requestMessage });
    const outcome = await harness.terminal;
    await harness.closedPromise;
    assert.equal(harness.isClosed(), true);
    return outcome;
  } finally {
    globalThis.self = previousSelf;
  }
}

function globalsReady(worker) {
  return typeof worker.onmessage === "function";
}

function idSequence(...ids) {
  let index = 0;
  return () => ids[index++] || `id-${index}`;
}

class FakeStorageManager {
  constructor() {
    this.root = new FakeDirectoryHandle("root");
  }

  async getDirectory() {
    return this.root;
  }

  async estimate() {
    return { quota: 1024 * 1024 * 1024, usage: 0 };
  }
}

class FakeDirectoryHandle {
  constructor(name) {
    this.kind = "directory";
    this.children = new Map();
    this.name = name;
  }

  async getDirectoryHandle(name, options = {}) {
    const existing = this.children.get(name);
    if (existing instanceof FakeDirectoryHandle) return existing;
    if (existing || !options.create) throw new DOMException("Missing directory", "NotFoundError");
    const directory = new FakeDirectoryHandle(name);
    this.children.set(name, directory);
    return directory;
  }

  async getFileHandle(name, options = {}) {
    const existing = this.children.get(name);
    if (existing instanceof FakeFileHandle) return existing;
    if (existing || !options.create) throw new DOMException("Missing file", "NotFoundError");
    const file = new FakeFileHandle(name);
    this.children.set(name, file);
    return file;
  }

  async removeEntry(name) {
    if (!this.children.delete(name)) throw new DOMException("Missing entry", "NotFoundError");
  }

  async *entries() {
    for (const [name, handle] of this.children) yield [name, handle];
  }
}

class FakeFileHandle {
  constructor(name) {
    this.kind = "file";
    this.bytes = new Uint8Array();
    this.name = name;
  }

  async getFile() {
    return new File([this.bytes], this.name);
  }

  async createWritable() {
    const chunks = [];
    return {
      write: async (value) => { chunks.push(value); },
      close: async () => { this.bytes = new Uint8Array(await new Blob(chunks).arrayBuffer()); },
      abort: async () => undefined,
    };
  }

  async createSyncAccessHandle() {
    return {
      truncate: (size) => { this.bytes = this.bytes.slice(0, size); },
      write: (value, options = {}) => {
        const source = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        const at = options.at ?? 0;
        if (this.bytes.byteLength < at + source.byteLength) {
          const expanded = new Uint8Array(at + source.byteLength);
          expanded.set(this.bytes);
          this.bytes = expanded;
        }
        this.bytes.set(source, at);
        return source.byteLength;
      },
      flush: () => undefined,
      close: () => undefined,
    };
  }
}

function jobDescriptor(name, mode, entries) {
  return {
    name,
    mode,
    inputs: entries.map(({ fileId, fileName, duration, width = 160, height = 90, start, end }) => ({
      fileId,
      fileName,
      fileSize: 1000,
      duration,
      width,
      height,
      frameRate: 30,
      start,
      end,
    })),
  };
}

test("videoStream.worker stream-copy preflight and end-to-end MP4 output", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "rbase-video-stream-"));
  try {
    const bundlePath = join(directory, "videoStream.bundle.mjs");
    await build({
      entryPoints: [resolve("src/features/video-studio/videoStream.worker.ts")],
      bundle: true,
      format: "esm",
      platform: "neutral",
      mainFields: ["module", "main"],
      outfile: bundlePath,
      logLevel: "silent",
    });
    const bundleUrl = pathToFileURL(bundlePath).href;
    const base = makeVideo(directory, "base.mp4", { duration: 3, keyframeInterval: 1 });
    const clipA = makeVideo(directory, "clip-a.mp4", { duration: 1.5, color: "red", audioFrequency: 440, keyframeInterval: 15 });
    const clipB = makeVideo(directory, "clip-b.mp4", { duration: 1.5, color: "blue", audioFrequency: 660, keyframeInterval: 15 });
    const wide = makeVideo(directory, "wide.mp4", { duration: 1.5, width: 320, height: 180, keyframeInterval: 15 });
    const basePackets = ffprobePackets(base.path);
    const clipAPackets = ffprobePackets(clipA.path);
    const clipBPackets = ffprobePackets(clipB.path);
    assert.equal(basePackets.video.length, 90);
    assert.equal(clipAPackets.video.length, 45);
    assert.equal(clipBPackets.video.length, 45);
    assert.notDeepEqual(clipAPackets.video, clipBPackets.video);
    assert.notDeepEqual(clipAPackets.audioHashes, clipBPackets.audioHashes);

    await t.test("preflight accepts compatible single and concat inputs and rejects dimension mismatch", async () => {
      const single = await runStreamWorker(
        bundleUrl,
        { base: base.file },
        {
          type: "preflight",
          request: {
            operation: "stream-copy",
            audioMode: "copy",
            language: "en",
            job: jobDescriptor("base", "individual", [
              { fileId: "base", fileName: "base.mp4", duration: 3, start: 0, end: 3 },
            ]),
          },
        },
      );
      assert.equal(single.kind, "preflight");
      assert.equal(single.probe.compatible, true);
      assert.equal(single.probe.codec, "h264");
      assert.equal(single.probe.reasonCode, "READY");
      assert.equal(single.probe.sourceAudioBitratesBps.length, 1);
      assert.ok(single.probe.sourceAudioBitratesBps[0] > 0);

      const concat = await runStreamWorker(
        bundleUrl,
        { a: clipA.file, b: clipB.file },
        {
          type: "preflight",
          request: {
            operation: "stream-copy",
            audioMode: "copy",
            language: "en",
            job: jobDescriptor("merged", "concat", [
              { fileId: "a", fileName: "clip-a.mp4", duration: 1.5, start: 0, end: 1.5 },
              { fileId: "b", fileName: "clip-b.mp4", duration: 1.5, start: 0, end: 1.5 },
            ]),
          },
        },
      );
      assert.equal(concat.kind, "preflight");
      assert.equal(concat.probe.compatible, true);
      assert.equal(concat.probe.reasonCode, "READY");
      assert.equal(concat.probe.sourceAudioBitratesBps.length, 2);
      assert.ok(concat.probe.sourceAudioBitratesBps.every((value) => value > 0));

      const mismatch = await runStreamWorker(
        bundleUrl,
        { a: clipA.file, w: wide.file },
        {
          type: "preflight",
          request: {
            operation: "stream-copy",
            audioMode: "copy",
            language: "en",
            job: jobDescriptor("mismatch", "concat", [
              { fileId: "a", fileName: "clip-a.mp4", duration: 1.5, start: 0, end: 1.5 },
              { fileId: "w", fileName: "wide.mp4", duration: 1.5, width: 320, height: 180, start: 0, end: 1.5 },
            ]),
          },
        },
      );
      assert.equal(mismatch.kind, "preflight");
      assert.equal(mismatch.probe.compatible, false);
      assert.equal(mismatch.probe.reasonCode, "CONCAT_TRACK_MISMATCH");
      assert.deepEqual(mismatch.probe.cause, { causeKind: "parser", reasonCode: "CONCAT_TRACK_MISMATCH" });
    });

    async function startStream(name, mode, inputEntries, files, taskOverrides = {}) {
      const storage = new FakeStorageManager();
      const restoreStorage = installStorage(storage);
      try {
        const session = await createVideoResultStorageSession({ now: 1_000, createId: idSequence(`${name}-session`, `${name}-owner`), storage });
        assert.equal(session.mode, "opfs");
        const outcome = await runStreamWorker(
          bundleUrl,
          files,
          {
            type: "start",
            request: {
              operation: "stream-copy",
              job: jobDescriptor(name, mode, inputEntries),
              task: { ...copyTask, ...taskOverrides },
              resultStorage: session,
              estimatedOutputBytes: 4 * 1024 * 1024,
              fileLabels: labels,
              language: "en",
            },
          },
        );
        assert.equal(outcome.kind, "result");
        assert.equal(outcome.result.outputCount, 1);
        assert.ok(Array.isArray(outcome.result.warnings));
        const outputMessage = outcome.messages.find((message) => message.type === "output");
        assert.ok(outputMessage);
        const output = outputMessage.output;
        assert.ok(output.size > 0);
        assert.equal(output.mimeType, "video/mp4");
        const file = await resolveVideoResultFile(output);
        const bytes = new Uint8Array(await file.arrayBuffer());
        assert.equal(file.name, output.fileName);
        assert.equal(file.type, "video/mp4");
        assert.equal(bytes.byteLength, output.size);
        const outputPath = join(directory, `${name}-output.mp4`);
        writeFileSync(outputPath, bytes);
        return { output, file, bytes, outputPath };
      } finally {
        restoreStorage();
      }
    }

    await t.test("start stream-copy single trim preserves h264/aac tracks and frame timing", async () => {
      const { file, bytes, outputPath } = await startStream(
        "trim",
        "individual",
        [{ fileId: "base", fileName: "base.mp4", duration: 3, start: 0.5, end: 2.0 }],
        { base: base.file },
      );
      assert.equal(file.name, "trim-copied.mp4");
      const probe = ffprobeJson(outputPath);
      const summary = describeStreams(probe);
      assert.deepEqual(summary.streams, [
        { type: "video", codec: "h264", width: 160, height: 90, frames: 45 },
        { type: "audio", codec: "aac", width: undefined, height: undefined, frames: summary.streams[1].frames },
      ]);
      assert.ok(summary.streams[1].frames > 0);
      assert.ok(Math.abs(summary.duration - 1.5) <= 0.15, `duration=${summary.duration}`);
      const outputPackets = ffprobePackets(outputPath);
      const expectedAudio = audioHashesInRange(basePackets.audio, 0.5, 2.0);
      assert.ok(expectedAudio.length > 0);
      assert.deepEqual(outputPackets.video, basePackets.video.slice(15, 60));
      assert.deepEqual(outputPackets.audioHashes, expectedAudio);
      const metadata = await probeMp4MetadataLightweight(new File([bytes], "trim.mp4", { type: "video/mp4" }));
      assert.ok(metadata);
      assert.equal(metadata.width, 160);
      assert.equal(metadata.height, 90);
      assert.ok(Math.abs(metadata.duration - summary.duration) <= 0.1, `metadata=${metadata.duration} probe=${summary.duration}`);
      assert.ok(metadata.frameRate !== undefined && Math.abs(metadata.frameRate - 30) <= 0.5);
    });

    await t.test("start stream-copy concat keeps two disjoint kept segments", async () => {
      const { outputPath } = await startStream(
        "segments",
        "concat",
        [
          { fileId: "base", fileName: "base.mp4", duration: 3, start: 0, end: 1.0 },
          { fileId: "base", fileName: "base.mp4", duration: 3, start: 1.8, end: 2.8 },
        ],
        { base: base.file },
      );
      const summary = describeStreams(ffprobeJson(outputPath));
      assert.deepEqual(summary.streams.map((stream) => [stream.type, stream.codec]), [["video", "h264"], ["audio", "aac"]]);
      assert.deepEqual(summary.streams.map((stream) => [stream.width, stream.height]), [[160, 90], [undefined, undefined]]);
      assert.equal(summary.streams[0].frames, 60);
      assert.ok(Math.abs(summary.duration - 2.0) <= 0.15, `duration=${summary.duration}`);
      const outputPackets = ffprobePackets(outputPath);
      const expectedAudio = [
        ...audioHashesInRange(basePackets.audio, 0, 1.0),
        ...audioHashesInRange(basePackets.audio, 1.8, 2.8),
      ];
      assert.ok(expectedAudio.length > 0);
      assert.deepEqual(outputPackets.video, [
        ...basePackets.video.slice(0, 30),
        ...basePackets.video.slice(54, 84),
      ]);
      assert.deepEqual(outputPackets.audioHashes, expectedAudio);
    });

    await t.test("start stream-copy merges two source files in order", async () => {
      const { outputPath } = await startStream(
        "merged",
        "concat",
        [
          { fileId: "a", fileName: "clip-a.mp4", duration: 1.5, start: 0, end: 1.5 },
          { fileId: "b", fileName: "clip-b.mp4", duration: 1.5, start: 0, end: 1.5 },
        ],
        { a: clipA.file, b: clipB.file },
      );
      const summary = describeStreams(ffprobeJson(outputPath));
      assert.deepEqual(summary.streams.map((stream) => [stream.type, stream.codec]), [["video", "h264"], ["audio", "aac"]]);
      assert.equal(summary.streams[0].frames, 90);
      assert.ok(Math.abs(summary.duration - 3.0) <= 0.15, `duration=${summary.duration}`);
      const outputPackets = ffprobePackets(outputPath);
      const expectedAudio = [
        ...audioHashesInRange(clipAPackets.audio, 0, 1.5),
        ...audioHashesInRange(clipBPackets.audio, 0, 1.5),
      ];
      assert.ok(expectedAudio.length > 0);
      assert.deepEqual(outputPackets.video, [
        ...clipAPackets.video,
        ...clipBPackets.video,
      ]);
      assert.deepEqual(outputPackets.audioHashes, expectedAudio);
    });

    await t.test("start stream-copy audioMode remove drops the audio track", async () => {
      const { outputPath } = await startStream(
        "silent",
        "individual",
        [{ fileId: "base", fileName: "base.mp4", duration: 3, start: 0, end: 1.5 }],
        { base: base.file },
        { audioMode: "remove" },
      );
      const summary = describeStreams(ffprobeJson(outputPath));
      assert.deepEqual(summary.streams, [
        { type: "video", codec: "h264", width: 160, height: 90, frames: 45 },
      ]);
      assert.ok(Math.abs(summary.duration - 1.5) <= 0.15, `duration=${summary.duration}`);
      const outputPackets = ffprobePackets(outputPath);
      assert.deepEqual(outputPackets.video, basePackets.video.slice(0, 45));
      assert.deepEqual(outputPackets.audioHashes, []);
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
