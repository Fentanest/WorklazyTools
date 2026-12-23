import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { VideoSegment, VideoTask, VideoTimeRange, VideoWorkerInput } from "../../src/features/video-studio/types.ts";
import {
  computeComplementSegments,
  findNearestPrecedingKeyframe,
  normalizeVideoSegments,
  quantizeRangesToFrameGrid,
  resolveEffectiveEditRanges,
} from "../../src/features/video-studio/videoRanges.ts";
import {
  createBlackoutDrawboxFilter,
  isSmartBitratePreset,
  parseFfmpegFrameRateFromLogs,
  resolveSmartVideoBitrate,
  VIDEO_MASK_AUDIO_COPY_ARGS,
} from "../../src/features/video-studio/videoEncoding.ts";
import { decideVideoProcessingRoute } from "../../src/features/video-studio/videoRouting.ts";
import { createVideoWebCodecsEncoderConfig } from "../../src/features/video-studio/videoWebCodecs.ts";
import {
  createAudioConcatFfmpegArguments,
  createAudioMaskFilterGraph,
  createHybridAudioFfmpegArguments,
} from "../../src/features/video-studio/videoHybridAudio.ts";
import { createVideoOutputName, getVideoOutputMimeType } from "../../src/features/video-studio/videoProcessingShared.ts";
import { estimateVideoJobOutputBytes } from "../../src/features/video-studio/videoOutputEstimate.ts";
import { probeMp4MetadataLightweight } from "../../src/features/video-studio/videoMp4Probe.ts";
import { resolveVideoFfmpegRuntimeUrls } from "../../src/features/video-studio/videoFfmpegRuntime.ts";

const labels = {
  concatenated: "joined",
  passthrough: "copied",
  converted: "converted",
  animation: "animation",
  audio: "audio",
};

function videoInput(duration = 60): VideoWorkerInput {
  return {
    fileName: "source.mp4",
    file: new File([new Uint8Array([0])], "source.mp4", { type: "video/mp4" }),
    fileSize: 100_000_000,
    duration,
    width: 1920,
    height: 1080,
    frameRate: 30,
    start: 0,
    end: duration,
  };
}

const encodeTask: Extract<VideoTask, { kind: "encode" }> = {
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

test("3x2 edit modes normalize ranges and compute complement boundaries", () => {
  const duration = 10;
  const requested: VideoTimeRange[] = [
    { start: 0, end: 0 },
    { start: 2, end: 4 },
    { start: 3, end: 5 },
    { start: 8, end: 10.5 },
    { start: 1, end: 1.02 },
  ];
  const normalized: VideoTimeRange[] = [{ start: 2, end: 5 }, { start: 8, end: 10 }];

  const bothKeep = resolveEffectiveEditRanges(requested, duration, "keep", "both");
  assert.equal(bothKeep.kind, "cut");
  assert.deepEqual(bothKeep.ranges, normalized);
  assert.equal(bothKeep.blocked, false);

  const bothRemove = resolveEffectiveEditRanges(requested, duration, "remove", "both");
  assert.equal(bothRemove.kind, "cut");
  assert.deepEqual(bothRemove.ranges, [{ start: 0, end: 2 }, { start: 5, end: 8 }]);
  assert.equal(bothRemove.blocked, false);

  const audioKeep = resolveEffectiveEditRanges(requested, duration, "keep", "audio");
  assert.equal(audioKeep.kind, "audio-extract");
  assert.deepEqual(audioKeep.ranges, normalized);

  const audioRemove = resolveEffectiveEditRanges(requested, duration, "remove", "audio");
  assert.equal(audioRemove.kind, "audio-mask");
  assert.deepEqual(audioRemove.ranges, [{ start: 0, end: 10 }]);
  assert.deepEqual(audioRemove.maskRanges, normalized);
  assert.equal(audioRemove.blocked, false);

  const videoKeep = resolveEffectiveEditRanges(requested, duration, "keep", "video");
  assert.equal(videoKeep.kind, "silent-video-cut");
  assert.deepEqual(videoKeep.ranges, normalized);

  const videoRemove = resolveEffectiveEditRanges(requested, duration, "remove", "video");
  assert.equal(videoRemove.kind, "video-mask");
  assert.deepEqual(videoRemove.ranges, [{ start: 0, end: 10 }]);
  assert.deepEqual(videoRemove.maskRanges, normalized);

  const fullCover = [{ start: 0, end: 10 }];
  const blockedCut = resolveEffectiveEditRanges(fullCover, duration, "remove", "both");
  assert.equal(blockedCut.blocked, true);
  assert.deepEqual(blockedCut.ranges, []);
  assert.equal(resolveEffectiveEditRanges([], duration, "keep", "both").blocked, true);
  assert.equal(resolveEffectiveEditRanges([], duration, "remove", "audio").blocked, true);

  assert.deepEqual(computeComplementSegments([{ start: 5, end: 7 }, { start: 2, end: 4 }, { start: 3, end: 5 }], 10), [
    { start: 0, end: 2 },
    { start: 7, end: 10 },
  ]);
  assert.deepEqual(computeComplementSegments([{ start: 0, end: 9.97 }], 10), []);
  assert.deepEqual(computeComplementSegments([{ start: 0.03, end: 9.97 }], 10), []);

  const segments: VideoSegment[] = [
    { id: "a", start: -1, end: 2 },
    { id: "b", start: 1.5, end: 3 },
    { id: "c", start: 4, end: 4.03 },
    { id: "d", start: 8, end: 20 },
  ];
  assert.deepEqual(normalizeVideoSegments(segments, 10), [
    { id: "a", start: 0, end: 3 },
    { id: "d", start: 8, end: 10 },
  ]);
  assert.deepEqual(normalizeVideoSegments([{ id: "s", start: 2, end: 2.01 }], 10, 1, 5), [
    { id: "segment-default", start: 1, end: 5 },
  ]);
  assert.deepEqual(normalizeVideoSegments([{ id: "left", start: 0, end: 1 }, { id: "right", start: 1, end: 8 }], 8), [
    { id: "left", start: 0, end: 1 },
    { id: "right", start: 1, end: 8 },
  ]);
  assert.deepEqual(normalizeVideoSegments([{ id: "left", start: 0, end: 1 }, { id: "min", start: 2, end: 2.05 }], 8), [
    { id: "left", start: 0, end: 1 },
    { id: "min", start: 2, end: 2.05 },
  ]);
});

test("twenty frame-grid segments accumulate zero millisecond drift", () => {
  const frameRate = 29.97;
  const ranges: VideoTimeRange[] = Array.from({ length: 20 }, (_, index) => ({
    start: index * 1.37,
    end: index * 1.37 + 0.97,
  }));
  const quantized = quantizeRangesToFrameGrid(ranges, frameRate);
  assert.equal(quantized.length, 20);
  let previousEnd = 0;
  for (let index = 0; index < quantized.length; index += 1) {
    const range = quantized[index];
    const expectedFrames = Math.max(1, Math.round((ranges[index].end - ranges[index].start) * frameRate));
    assert.equal(range.frameCount, expectedFrames);
    assert.ok(Math.abs(range.quantizedEnd - (ranges[index].start + expectedFrames / frameRate)) < 1e-12);
    assert.equal(range.outputStartMicroseconds, previousEnd);
    previousEnd = range.outputEndMicroseconds;
  }
  const totalFrames = quantized.reduce((sum, range) => sum + range.frameCount, 0);
  assert.equal(quantized[quantized.length - 1].outputEndMicroseconds, Math.round(totalFrames * 1_000_000 / frameRate));

  assert.equal(findNearestPrecedingKeyframe([0, 2.5, 5], 3.2), 2.5);
  assert.equal(findNearestPrecedingKeyframe([2.5, 0, 5], 5), 5);
  assert.equal(findNearestPrecedingKeyframe([2.5, 5], 0.1), 2.5);
  assert.equal(findNearestPrecedingKeyframe(undefined, 1), undefined);
  assert.equal(findNearestPrecedingKeyframe([], 1), undefined);
});

test("F2 smart bitrate presets scale and route target WebCodecs with mask rules", () => {
  assert.equal(resolveSmartVideoBitrate("smart-high", 1920, 1080, 30), "10M");
  assert.equal(resolveSmartVideoBitrate("smart-standard", 1920, 1080, 30), "6M");
  assert.equal(resolveSmartVideoBitrate("smart-compact", 1920, 1080, 30), "3M");
  assert.equal(resolveSmartVideoBitrate("smart-compact", 640, 360, 30), "0.8M");
  assert.equal(resolveSmartVideoBitrate("smart-standard", 1920, 1080, 60), "8.1M");
  assert.equal(resolveSmartVideoBitrate("smart-high", 7680, 4320, 60), "45M");
  assert.equal(isSmartBitratePreset("smart-standard"), true);
  assert.equal(isSmartBitratePreset("5M"), false);

  const encoderConfig = createVideoWebCodecsEncoderConfig({ ...encodeTask, bitrate: "smart-standard" }, 1920, 1080, 30);
  assert.equal(encoderConfig.bitrate, 6_000_000);

  const base = {
    container: "mp4",
    codec: "h264",
    bitrateMode: "target",
    audioMode: "encode",
    opfsAvailable: true,
    quota: "enough",
    estimatedOutputBytes: 64 * 1024 * 1024,
  } as const;
  assert.deepEqual(
    {
      route: decideVideoProcessingRoute({ ...base, webCodecsCompatible: true }).route,
      planned: decideVideoProcessingRoute({ ...base, webCodecsCompatible: true }).plannedStreamingRoute,
      reason: decideVideoProcessingRoute({ ...base, webCodecsCompatible: true }).reasonCode,
    },
    { route: "webcodecs", planned: "webcodecs", reason: "WEBCODECS_READY" },
  );

  const copyBase = {
    container: "mp4",
    codec: "h264",
    bitrateMode: "copy",
    audioMode: "remove",
    opfsAvailable: true,
    quota: "enough",
    estimatedOutputBytes: 64 * 1024 * 1024,
  } as const;
  assert.equal(decideVideoProcessingRoute({ ...copyBase, streamCopyCompatible: true }).route, "stream-copy");
  const audioMask = decideVideoProcessingRoute({ ...copyBase, hasAudioMask: true, streamCopyCompatible: true });
  assert.equal(audioMask.route, "hybrid");
  assert.equal(audioMask.plannedStreamingRoute, "stream-copy");
  assert.equal(audioMask.reasonCode, "HYBRID_READY");
  assert.equal(decideVideoProcessingRoute({ ...copyBase, hasAudioMask: true }).reasonCode, "STREAM_COPY_PENDING");
  const audioMaskWithAudioEncode = decideVideoProcessingRoute({
    ...copyBase,
    audioMode: "encode",
    hasAudioMask: true,
    streamCopyCompatible: true,
  });
  assert.equal(audioMaskWithAudioEncode.route, "hybrid");
  assert.equal(audioMaskWithAudioEncode.plannedStreamingRoute, "stream-copy");
  assert.equal(audioMaskWithAudioEncode.reasonCode, "HYBRID_READY");
  assert.equal(
    decideVideoProcessingRoute({ ...copyBase, audioMode: "encode", hasAudioMask: true }).reasonCode,
    "STREAM_COPY_PENDING",
  );
  const videoMask = decideVideoProcessingRoute({ ...copyBase, hasVideoMask: true, webCodecsCompatible: true });
  assert.equal(videoMask.route, "webcodecs");
  assert.equal(videoMask.plannedStreamingRoute, "webcodecs");
  assert.equal(videoMask.reasonCode, "WEBCODECS_READY");
  assert.equal(decideVideoProcessingRoute({ ...copyBase, hasVideoMask: true }).reasonCode, "WEBCODECS_PENDING");

  const job = { name: "clip", mode: "individual" as const, inputs: [videoInput()] };
  assert.equal(estimateVideoJobOutputBytes(job, { kind: "audio", format: "wav", bitrate: "192k", sampleRate: "source" }), 192_000 * 60);
  assert.equal(
    estimateVideoJobOutputBytes(job, { ...encodeTask, bitrate: "smart-standard" }),
    (6_000_000 / 8) * 60 * 1.1,
  );
});

test("audio keep/remove and video blackout produce the required FFmpeg contracts", () => {
  const wavTask: Extract<VideoTask, { kind: "audio" }> = {
    kind: "audio",
    format: "wav",
    bitrate: "192k",
    sampleRate: 48_000,
  };
  assert.equal(createVideoOutputName("clip.mov", wavTask, false, labels), "clip-audio.wav");
  assert.equal(createVideoOutputName("clip.mov", wavTask, true, labels), "clip-joined-audio.wav");
  assert.equal(getVideoOutputMimeType("clip.wav"), "audio/wav");

  const wavArgs = createAudioConcatFfmpegArguments(
    [{ start: 1, end: 2 }, { start: 3, end: 4.5 }],
    ["a.mp4", "a.mp4"],
    wavTask,
    "out.wav",
  );
  const wavFilter = wavArgs[wavArgs.indexOf("-filter_complex") + 1];
  assert.match(wavFilter, /\[0:a:0\]atrim=start=1\.000000:end=2\.000000,asetpts=PTS-STARTPTS,afade=t=out:st=0\.996000:d=0\.004,aresample=48000,aformat=/);
  assert.match(wavFilter, /\[1:a:0\]atrim=start=3\.000000:end=4\.500000,asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0\.004,aresample=48000/);
  assert.match(wavFilter, /\[a0\]\[a1\]concat=n=2:v=0:a=1\[audio-concat\]/);
  assert.equal(wavArgs[wavArgs.indexOf("-c:a") + 1], "pcm_s16le");
  assert.equal(wavArgs.includes("-b:a"), false);
  const singleWavArgs = createAudioConcatFfmpegArguments([{ start: 0, end: 2 }], ["a.mp4"], wavTask, "one.wav");
  const singleWavFilter = singleWavArgs[singleWavArgs.indexOf("-filter_complex") + 1];
  assert.match(singleWavFilter, /\[0:a:0\]atrim=start=0\.000000:end=2\.000000,asetpts=PTS-STARTPTS,aresample=48000,aformat=.*\[audio-concat\]/);

  const muteArgs = createHybridAudioFfmpegArguments(
    [{ start: 0, end: 4 }],
    ["source.mp4"],
    { ...encodeTask, audioMaskRanges: [{ start: 1, end: 2 }], audioMaskStyle: "mute" },
    "mask.m4a",
  );
  const muteFilter = muteArgs[muteArgs.indexOf("-filter_complex") + 1];
  assert.match(muteFilter, /atrim=start=1\.000000:end=2\.000000,asetpts=PTS-STARTPTS,volume=0,aresample=48000/);
  assert.match(muteFilter, /afade=t=out:st=0\.996000:d=0\.004/);
  assert.match(muteFilter, /afade=t=in:st=0:d=0\.004/);
  assert.match(muteFilter, /concat=n=3:v=0:a=1\[hybrid-audio\]/);
  assert.equal(muteArgs[muteArgs.indexOf("-c:a") + 1], "aac");

  const bleepFilter = createAudioMaskFilterGraph([{ start: 1, end: 2 }], "bleep", 4, "[0:a:0]");
  assert.match(bleepFilter, /sine=frequency=1000:sample_rate=48000:duration=1\.000000,volume=0\.25/);
  assert.match(bleepFilter, /afade=t=in:st=0:d=0\.004/);
  assert.match(bleepFilter, /afade=t=out:st=0\.996000:d=0\.004/);
  assert.match(bleepFilter, /concat=n=3:v=0:a=1\[masked-audio\]/);

  const hybridArgs = createHybridAudioFfmpegArguments(
    [{ start: 1, end: 2.01 }, { start: 2.5, end: 3.5 }],
    ["a.mp4", "b.mp4"],
    { ...encodeTask, audioMode: "encode" },
    "hybrid.m4a",
    30,
  );
  const hybridFilter = hybridArgs[hybridArgs.indexOf("-filter_complex") + 1];
  assert.match(hybridFilter, /\[0:a:0\]atrim=start=1\.000000:end=2\.000000,asetpts=PTS-STARTPTS,aresample=48000,aformat=.*afade=t=out:st=0\.996000:d=0\.004/);
  assert.match(hybridFilter, /\[1:a:0\]atrim=start=2\.500000:end=3\.500000,asetpts=PTS-STARTPTS,aresample=48000,aformat=.*afade=t=in:st=0:d=0\.004/);

  const drawbox = createBlackoutDrawboxFilter([{ start: 1, end: 2 }, { start: 3, end: 3.5 }]);
  assert.match(drawbox, /drawbox=x=0:y=0:w=iw:h=ih:color=black@1:t=fill:enable='between\(t,1\.000000,2\.000000\)\+between\(t,3\.000000,3\.500000\)'/);
  assert.equal(VIDEO_MASK_AUDIO_COPY_ARGS.includes("-c:a"), true);
  assert.equal(VIDEO_MASK_AUDIO_COPY_ARGS[VIDEO_MASK_AUDIO_COPY_ARGS.indexOf("-c:a") + 1], "copy");
});

test("F7 FPS log parsing, lightweight MP4 probe, and shared runtime URLs work", async () => {
  assert.equal(parseFfmpegFrameRateFromLogs(["  Stream #0:0: Video: h264 (High), yuv420p, 640x360, 60 fps, 60 tbr, 15360 tbn"]), 60);
  assert.equal(parseFfmpegFrameRateFromLogs(["  Stream #0:0: Video: h264, 1920x1080, 29.97 fps, 29.97 tbr"]), 29.97);
  assert.equal(parseFfmpegFrameRateFromLogs(["  Stream #0:0: Video: mpeg4, yuv420p, 1280x720, 25 tbr, 25 tbn"]), 25);
  assert.equal(parseFfmpegFrameRateFromLogs(["  Stream #0:1: Audio: aac, 48000 Hz, stereo, 128 kb/s"]), undefined);

  const urls = resolveVideoFfmpegRuntimeUrls("/", "https://example.test", "/ko/tools/video-studio/");
  assert.equal(urls.primary.singleCoreURL, "https://example.test/vendor/ffmpeg-audio/single/ffmpeg-core.js");
  assert.equal(urls.primary.singleWasmURL, "https://example.test/vendor/ffmpeg-audio/single/ffmpeg-core.wasm");
  assert.equal(urls.primary.classWorkerURL, "https://example.test/vendor/ffmpeg-audio/ffmpeg-worker.js");
  assert.equal(urls.legacy.singleCoreURL, "https://example.test/ko/tools/video-studio/runtime/single/ffmpeg-core.js");
  assert.equal(
    resolveVideoFfmpegRuntimeUrls("/", "https://example.test", "/en/tools/video-studio/").legacy.singleCoreURL,
    "https://example.test/en/tools/video-studio/runtime/single/ffmpeg-core.js",
  );

  const fixtureDir = mkdtempSync(join(tmpdir(), "video-p1-engine-"));
  try {
    const fixturePath = join(fixtureDir, "fixture.mp4");
    execFileSync("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "testsrc=size=160x120:rate=30:duration=2",
      "-c:v", "libx264", "-pix_fmt", "yuv420p",
      "-g", "15", "-keyint_min", "15", "-sc_threshold", "0",
      fixturePath,
    ]);
    const file = new File([readFileSync(fixturePath)], "fixture.mp4", { type: "video/mp4" });
    const metadata = await probeMp4MetadataLightweight(file);
    assert.ok(metadata);
    assert.equal(metadata.width, 160);
    assert.equal(metadata.height, 120);
    assert.ok(Math.abs(metadata.duration - 2) < 0.1);
    assert.ok(metadata.frameRate !== undefined && Math.abs(metadata.frameRate - 30) < 0.01);
    assert.equal(metadata.keyframes[0], 0);
    assert.ok(metadata.keyframes.length >= 2);
    for (let index = 1; index < metadata.keyframes.length; index += 1) {
      assert.ok(metadata.keyframes[index] > metadata.keyframes[index - 1]);
    }
    assert.equal(await probeMp4MetadataLightweight(new File([new Uint8Array([1, 2, 3])], "notes.txt")), null);
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }
});
