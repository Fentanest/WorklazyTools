import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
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
  resolveMaskRangesForInput,
  resolveMaskRangesToOutputTimeline,
} from "../../src/features/video-studio/videoRanges.ts";
import {
  applyAudioPostProcessing,
  ContinuousAudioResampler,
} from "../../src/features/video-studio/videoAudioResampler.ts";
import {
  appendVideoEncodeAudioArguments,
  buildVideoMaskFilterGraph,
  createBlackoutDrawboxFilter,
  createConcatSegmentAudioEncoderArguments,
  createGifConcatSegmentFilter,
  createGifFilter,
  createVideoConcatFinalArguments,
  createVideoMaskFilter,
  isSmartBitratePreset,
  isVideoInputTrimmed,
  parseFfmpegFrameRateFromLogs,
  resolveConcatSegmentFormat,
  resolveSmartVideoBitrate,
  resolveSmartVideoBitrateMbps,
  shouldCopyVideoAudio,
  shouldUsePcmConcatAudio,
  VIDEO_MASK_AUDIO_COPY_ARGS,
} from "../../src/features/video-studio/videoEncoding.ts";
import { decideVideoProcessingRoute } from "../../src/features/video-studio/videoRouting.ts";
import { createVideoWebCodecsAudioEncoderConfig, createVideoWebCodecsEncoderConfig } from "../../src/features/video-studio/videoWebCodecs.ts";
import {
  createAudioConcatFfmpegArguments,
  createAudioMaskFfmpegArguments,
  createAudioMaskFilterGraph,
  createHybridAudioFfmpegArguments,
} from "../../src/features/video-studio/videoHybridAudio.ts";
import { createVideoOutputName, getVideoOutputMimeType } from "../../src/features/video-studio/videoProcessingShared.ts";
import { estimateVideoJobOutputBytes, taskForVideoJob } from "../../src/features/video-studio/videoOutputEstimate.ts";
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
  const resizedBitrate = Number(resolveSmartVideoBitrate("smart-standard", 1280, 720, 30).slice(0, -1)) * 1_000_000;
  assert.equal(
    estimateVideoJobOutputBytes(job, { ...encodeTask, bitrate: "smart-standard", resolution: "720", aspect: "source" }),
    (resizedBitrate / 8) * 60 * 1.1,
  );
  assert.equal(resolveSmartVideoBitrateMbps("smart-standard", 1920, 1080, 30), 6);
  assert.equal(resolveSmartVideoBitrateMbps("smart-standard", 1280, 720, 30), 3.3);
});

test("job-level mask wiring isolates gif and encode tasks per job", () => {
  const gifJob = { name: "gif", mode: "individual" as const, inputs: [videoInput()], videoMaskRanges: [{ start: 1, end: 2 }] };
  const gifTask = taskForVideoJob({ kind: "gif", fps: 12, width: 720 }, gifJob);
  assert.equal(gifTask.kind, "gif");
  if (gifTask.kind === "gif") {
    assert.deepEqual(gifTask.videoMaskRanges, [{ start: 1, end: 2 }]);
    assert.equal(gifTask.videoMaskStyle, "blackout");
  }

  const audioMasked = taskForVideoJob(
    { ...encodeTask, bitrate: "copy", audioBitrate: "320k", audioSampleRate: 44_100 },
    { name: "audio-mask", mode: "individual", inputs: [videoInput()], audioMaskRanges: [{ start: 1, end: 2 }] },
  );
  assert.equal(audioMasked.kind, "encode");
  if (audioMasked.kind === "encode") {
    assert.equal(audioMasked.audioMode, "encode");
    assert.equal(audioMasked.audioBitrate, "320k");
    assert.equal(audioMasked.audioSampleRate, 44_100);
    assert.equal(audioMasked.audioMaskStyle, "mute");
    assert.equal(audioMasked.bitrate, "copy");
  }

  const webmAudioMasked = taskForVideoJob(
    { ...encodeTask, container: "webm", codec: "vp9", bitrate: "copy", audioMode: "encode", audioBitrate: "256k", audioSampleRate: 48_000 },
    { name: "webm", mode: "individual", inputs: [videoInput()], audioMaskRanges: [{ start: 1, end: 2 }], audioMaskStyle: "bleep" },
  );
  assert.equal(webmAudioMasked.kind, "encode");
  if (webmAudioMasked.kind === "encode") {
    assert.equal(webmAudioMasked.bitrate, "smart-standard");
    assert.equal(webmAudioMasked.audioMode, "encode");
    assert.equal(webmAudioMasked.audioMaskStyle, "bleep");
    assert.equal(webmAudioMasked.audioBitrate, "256k");
  }

  const webmVideoMasked = taskForVideoJob(
    { ...encodeTask, container: "webm", codec: "vp9", bitrate: "copy", audioMode: "copy" },
    { name: "webm-video", mode: "individual", inputs: [videoInput()], videoMaskRanges: [{ start: 1, end: 2 }], forceReencode: true },
  );
  assert.equal(webmVideoMasked.kind, "encode");
  if (webmVideoMasked.kind === "encode") {
    assert.equal(webmVideoMasked.codec, "vp9");
    assert.equal(webmVideoMasked.bitrate, "smart-standard");
    assert.equal(webmVideoMasked.audioMode, "encode");
    assert.equal(webmVideoMasked.videoMaskStyle, "blackout");
  }

  const forcedCopy = taskForVideoJob(
    { ...encodeTask, container: "webm", codec: "h264", bitrate: "copy", audioMode: "copy" },
    { name: "forced", mode: "individual", inputs: [videoInput()], forceReencode: true },
  );
  assert.equal(forcedCopy.kind, "encode");
  if (forcedCopy.kind === "encode") {
    assert.equal(forcedCopy.bitrate, "smart-standard");
    assert.equal(forcedCopy.codec, "vp9");
    assert.equal(forcedCopy.audioMode, "encode");
  }

  const webmSimple = taskForVideoJob(
    { ...encodeTask, container: "webm", codec: "vp9", bitrate: "smart-standard", audioMode: "copy" },
    { name: "webm-simple", mode: "individual", inputs: [videoInput()] },
  );
  assert.equal(webmSimple.kind, "encode");
  if (webmSimple.kind === "encode") {
    assert.equal(webmSimple.codec, "vp9");
    assert.equal(webmSimple.audioMode, "encode");
  }

  const webmSilent = taskForVideoJob(
    { ...encodeTask, container: "webm", codec: "vp9", bitrate: "smart-standard", audioMode: "remove" },
    { name: "webm-silent", mode: "individual", inputs: [videoInput()] },
  );
  assert.equal(webmSilent.kind, "encode");
  if (webmSilent.kind === "encode") {
    assert.equal(webmSilent.audioMode, "remove");
  }

  const opusConfig = createVideoWebCodecsAudioEncoderConfig(
    { ...encodeTask, container: "webm", codec: "vp9", audioMode: "encode", audioSampleRate: "source" },
    44_100,
    2,
    false,
  );
  assert.equal(opusConfig.codec, "opus");
  assert.equal(opusConfig.sampleRate, 48_000);
});

test("GIF and FFmpeg video mask filters freeze the preceding frame when start > 0 and support mixed styles", () => {
  const plain = createGifFilter({ kind: "gif", fps: 12, width: 720 }, undefined, 4);
  assert.match(plain, /scale=min\(720\\,iw\):-2:flags=lanczos/);
  assert.equal(plain.includes("drawbox"), false);

  const blackout = createGifFilter(
    { kind: "gif", fps: 12, width: 720, videoMaskRanges: [{ start: 1, end: 2 }], videoMaskStyle: "blackout" },
    undefined,
    4,
  );
  assert.match(blackout, /drawbox=x=0:y=0:w=iw:h=ih:color=black@1:t=fill:enable='between\(t,1\.000000,2\.000000\)',fps=12,scale=min\(720\\,iw\):-2:flags=lanczos/);
  assert.ok(blackout.indexOf("drawbox=") < blackout.indexOf("fps=12"), "GIF blackout drawbox must run before fps=");
  assert.match(blackout, /split\[s0\]\[s1\];\[s0\]palettegen=max_colors=192\[p\];\[s1\]\[p\]paletteuse=dither=sierra2_4a/);

  const freeze = createGifFilter(
    { kind: "gif", fps: 12, width: 720, videoMaskRanges: [{ start: 1, end: 2 }], videoMaskStyle: "freeze" },
    undefined,
    4,
  );
  assert.match(freeze, /\[0:v:0\]split=2/);
  assert.match(freeze, /tpad=stop_mode=clone:stop_duration=1\.000000/);
  assert.equal(freeze.includes("select=eq(n\\,0)"), false);
  assert.match(freeze, /\[vout\]fps=12,scale=min\(720\\,iw\):-2:flags=lanczos,split\[s0\]\[s1\]/);
  assert.match(freeze, /\[s1\]\[p\]paletteuse=dither=sierra2_4a/);

  const freezeZero = createGifFilter(
    { kind: "gif", fps: 12, width: 720, videoMaskRanges: [{ start: 0, end: 2 }], videoMaskStyle: "freeze" },
    undefined,
    4,
  );
  assert.match(freezeZero, /select=eq\(n\\,0\)/);

  const mixedGraph = buildVideoMaskFilterGraph(
    [{ start: 1, end: 2, style: "freeze" }, { start: 3, end: 4, style: "blackout" }],
    "blackout",
    5,
    "[vbase]",
    "[vout]",
  );
  assert.match(mixedGraph, /tpad=stop_mode=clone:stop_duration=1\.000000/);
  assert.match(mixedGraph, /drawbox=x=0:y=0:w=iw:h=ih:color=black@1:t=fill/);

  const fixtureDir = mkdtempSync(join(tmpdir(), "video-p1-d3-freeze-"));
  try {
    const srcPath = join(fixtureDir, "stepped.mp4");
    const gifPath = join(fixtureDir, "freeze.gif");
    const mp4Path = join(fixtureDir, "freeze.mp4");
    execFileSync("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "color=c=black:s=160x120:r=30:d=6,geq=lum='18+28*floor(T)':cb=128:cr=128",
      "-c:v", "libx264", "-pix_fmt", "yuv420p",
      srcPath,
    ]);
    const gifFilter = createGifFilter(
      { kind: "gif", fps: 12, width: 480, videoMaskRanges: [{ start: 2, end: 4 }], videoMaskStyle: "freeze" },
      undefined,
      6,
    );
    execFileSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-i", srcPath, "-filter_complex", gifFilter, "-loop", "0", gifPath]);
    const mp4Filter = `[0:v:0]scale=iw:ih[vbase];${buildVideoMaskFilterGraph([{ start: 2, end: 4 }], "freeze", 6, "[vbase]", "[vout]")}`;
    execFileSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-i", srcPath, "-filter_complex", mp4Filter, "-map", "[vout]", "-c:v", "libx264", "-pix_fmt", "yuv420p", mp4Path]);
    for (const out of [gifPath, mp4Path]) {
      const beforeY = measureLuma(out, 1.3, 0.4);
      const frozenY = measureLuma(out, 2.3, 1.4);
      const afterY = measureLuma(out, 4.3, 0.4);
      assert.ok(Math.abs(frozenY - beforeY) <= 8, `${out}: frozen Y=${frozenY} did not match previous frame Y=${beforeY}`);
      assert.ok(frozenY <= 60, `${out}: frozen Y=${frozenY} showed hidden 2s frame (~74)`);
      assert.ok(afterY >= 115, `${out}: after Y=${afterY} did not resume normal playback`);
    }
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }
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
  assert.match(bleepFilter, /sine=frequency=1000:sample_rate=48000:duration=1\.000000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,volume=2\.0/);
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

test("audio masks preserve a 0.578s delayed source start and match bleep loudness", () => {
  const fixtureDir = mkdtempSync(join(tmpdir(), "video-p1-audio-mask-"));
  try {
    const tonePath = join(fixtureDir, "tone.wav");
    execFileSync("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "aevalsrc='if(between(t,0.422,1.422),0.5*sin(2*PI*1000*t),0)':s=48000:d=7.422",
      tonePath,
    ]);
    const delayedPath = join(fixtureDir, "delayed.mp4");
    execFileSync("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "testsrc=size=160x120:rate=10:duration=8",
      "-itsoffset", "0.578", "-i", tonePath,
      "-map", "0:v:0", "-map", "1:a:0",
      "-c:v", "libx264", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "128k",
      delayedPath,
    ]);
    const maskTask: Extract<VideoTask, { kind: "encode" }> = {
      ...encodeTask,
      bitrate: "copy",
      audioMode: "encode",
      audioBitrate: "192k",
      audioSampleRate: 48_000,
      audioMaskRanges: [{ start: 2.5, end: 3.5 }],
      audioMaskStyle: "bleep",
    };
    const args = createAudioMaskFfmpegArguments(
      [{ start: 0, end: 8 }],
      [delayedPath],
      maskTask,
      "args-out.m4a",
      30,
    );
    execFileSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", ...args], { cwd: fixtureDir });
    const graph = createAudioMaskFilterGraph([{ start: 2.5, end: 3.5 }], "bleep", 8, "[0:a:0]");
    const graphOutput = join(fixtureDir, "graph-out.m4a");
    execFileSync("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error",
      "-i", delayedPath,
      "-filter_complex", graph,
      "-map", "[masked-audio]",
      "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
      graphOutput,
    ]);

    for (const output of [join(fixtureDir, "args-out.m4a"), graphOutput]) {
      assert.ok(volumeMaxDb(output, 0, 0.5) <= -60, `${output}: leading silence`);
      assert.ok(volumeMaxDb(output, 0.45, 0.85) <= -60, `${output}: delayed start was shifted early`);
      assert.ok(volumeMaxDb(output, 1.05, 1.45) > -20, `${output}: original tone was not preserved`);
      assert.ok(volumeMaxDb(output, 6.5, 7.5) <= -60, `${output}: trailing silence`);
      const bleepMean = volumeMeanDb(output, 2.6, 3.4);
      assert.ok(bleepMean >= -22 && bleepMean <= -14, `${output}: bleep mean ${bleepMean}dB`);
    }
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }
});

test("lightweight MP4 probe reports display rotation and swaps dimensions", async () => {
  const fixtureDir = mkdtempSync(join(tmpdir(), "video-p1-rotation-"));
  try {
    const basePath = join(fixtureDir, "base.mp4");
    execFileSync("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "testsrc=size=160x120:rate=30:duration=2",
      "-c:v", "libx264", "-pix_fmt", "yuv420p",
      basePath,
    ]);
    for (const rotation of [90, 180, 270] as const) {
      const rotatedPath = join(fixtureDir, `rot${rotation}.mp4`);
      execFileSync("ffmpeg", [
        "-y", "-hide_banner", "-loglevel", "error",
        "-display_rotation:v:0", String(rotation),
        "-i", basePath,
        "-c", "copy",
        rotatedPath,
      ]);
      const metadata = await probeMp4MetadataLightweight(new File([readFileSync(rotatedPath)], `rot${rotation}.mp4`, { type: "video/mp4" }));
      assert.ok(metadata);
      assert.equal(metadata.rotation, rotation);
      assert.equal(metadata.width, rotation === 180 ? 160 : 120);
      assert.equal(metadata.height, rotation === 180 ? 120 : 160);
    }
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }
});

test("E1 input-local mask resolution aligns with quantized frame-grid boundaries for 4.01s and 1.25s x 12", () => {
  const inputs401 = [
    { start: 0, end: 4.01 },
    { start: 0, end: 6.0 },
  ];
  const quantized401 = quantizeRangesToFrameGrid(inputs401, 30);
  assert.equal(quantized401[0].frameCount, 120);
  assert.equal(quantized401[1].outputStartMicroseconds, 4_000_000);
  const masks401 = [{ start: 2, end: 3, inputIndex: 1 as const, style: "freeze" as const }];
  assert.deepEqual(
    resolveMaskRangesForInput(masks401, "freeze", 0, quantized401[0].quantizedDuration, 0),
    [],
  );
  assert.deepEqual(
    resolveMaskRangesForInput(masks401, "freeze", 1, quantized401[1].quantizedDuration, quantized401[1].outputStartMicroseconds / 1_000_000),
    [{ start: 2, end: 3, style: "freeze" }],
  );
  const timeline401 = resolveMaskRangesToOutputTimeline(
    masks401,
    "freeze",
    quantized401.map((range) => range.quantizedDuration),
  );
  assert.deepEqual(timeline401, [{ start: 6, end: 7, style: "freeze" }]);

  const twelvePlusSilent = [
    ...Array.from({ length: 12 }, (_, index) => ({ start: index * 1.5, end: index * 1.5 + 1.25 })),
    { start: 0, end: 4.0 },
  ];
  const quantized12 = quantizeRangesToFrameGrid(twelvePlusSilent, 30);
  assert.equal(quantized12[12].startFrameIndex, 456);
  assert.equal(quantized12[12].outputStartMicroseconds, 15_200_000);
  assert.equal(quantized12[12].outputEndMicroseconds, 19_200_000);
  const silentMask = [{ start: 0, end: 4.0, inputIndex: 12, fullInput: true, style: "mute" as const }];
  for (let index = 0; index < 12; index += 1) {
    assert.deepEqual(
      resolveMaskRangesForInput(silentMask, "mute", index, quantized12[index].quantizedDuration, quantized12[index].outputStartMicroseconds / 1_000_000),
      [],
    );
  }
  assert.deepEqual(
    resolveMaskRangesForInput(silentMask, "mute", 12, quantized12[12].quantizedDuration, quantized12[12].outputStartMicroseconds / 1_000_000),
    [{ start: 0, end: 4, style: "mute" }],
  );
  const resolvedSilentTimeline = resolveMaskRangesToOutputTimeline(
    silentMask,
    "mute",
    quantized12.map((range) => range.quantizedDuration),
  );
  assert.ok(Math.abs(resolvedSilentTimeline[0].start - 15.2) < 1e-9);
  assert.ok(Math.abs(resolvedSilentTimeline[0].end - 19.2) < 1e-9);

  const hybridArgs = createAudioMaskFfmpegArguments(
    twelvePlusSilent,
    twelvePlusSilent.map((_, index) => (index < 12 ? "lead.mp4" : "silent.mp4")),
    {
      ...encodeTask,
      audioMode: "encode",
      audioMaskRanges: silentMask,
      audioMaskStyle: "mute",
    },
    "merged-audio.m4a",
    30,
  );
  const filterGraph = hybridArgs[hybridArgs.indexOf("-filter_complex") + 1];
  assert.match(filterGraph, /atrim=start=0\.000000:end=15\.200000/);
  assert.match(filterGraph, /atrim=start=15\.200000:end=19\.200000,asetpts=PTS-STARTPTS,volume=0/);
});

test("E2 ContinuousAudioResampler resamples 240s 44.1kHz -> 48kHz across 10,000+ chunks with zero drift and clean 200s mute", () => {
  const inputRate = 44_100;
  const outputRate = 48_000;
  const durationSeconds = 240;
  const totalInputFrames = inputRate * durationSeconds; // 10,584,000 samples
  const chunkSize = 1024;
  const resampler = new ContinuousAudioResampler(inputRate, outputRate, 2);
  const muteMasks = [{ start: 199.95, end: 200.35, style: "mute" as const }];

  let totalOutputFrames = 0;
  let chunkCount = 0;
  let earlyFirstToneFrame = -1;
  let lateFirstToneFrame = -1;
  let mutedMaxAbs = 0;
  let postMuteResidualMaxAbs = 0;

  const inspectChunk = (planes: Float32Array, count: number, baseOutputFrame: number) => {
    applyAudioPostProcessing(
      planes,
      count,
      2,
      outputRate,
      0,
      baseOutputFrame,
      outputRate * durationSeconds,
      undefined,
      muteMasks,
    );
    for (let index = 0; index < count; index += 1) {
      const globalFrame = baseOutputFrame + index;
      const sampleAbs = Math.abs(planes[index]);
      const t = globalFrame / outputRate;
      if (t >= 19.9 && t <= 20.3 && earlyFirstToneFrame < 0 && sampleAbs > 0.1) {
        earlyFirstToneFrame = globalFrame;
      }
      if (t >= 219.9 && t <= 220.3 && lateFirstToneFrame < 0 && sampleAbs > 0.1) {
        lateFirstToneFrame = globalFrame;
      }
      if (t >= 199.95 && t < 200.35 && sampleAbs > mutedMaxAbs) {
        mutedMaxAbs = sampleAbs;
      }
      if (t >= 200.35 && t <= 200.55 && sampleAbs > postMuteResidualMaxAbs) {
        postMuteResidualMaxAbs = sampleAbs;
      }
    }
  };

  const leftChunk = new Float32Array(chunkSize);
  const rightChunk = new Float32Array(chunkSize);
  for (let inputOffset = 0; inputOffset < totalInputFrames; inputOffset += chunkSize) {
    const count = Math.min(chunkSize, totalInputFrames - inputOffset);
    for (let index = 0; index < count; index += 1) {
      const t = (inputOffset + index) / inputRate;
      const active = (t >= 20.0 && t < 20.2) || (t >= 199.95 && t < 200.35) || (t >= 220.0 && t < 220.2);
      const value = active ? 0.5 * Math.sin(2 * Math.PI * 1000 * t) : 0;
      leftChunk[index] = value;
      rightChunk[index] = value;
    }
    const resampled = resampler.push(
      [leftChunk.subarray(0, count), rightChunk.subarray(0, count)],
      count,
    );
    chunkCount += 1;
    if (resampled) {
      inspectChunk(resampled.planes, resampled.numberOfFrames, totalOutputFrames);
      totalOutputFrames += resampled.numberOfFrames;
    }
  }
  const tail = resampler.flush();
  if (tail) {
    inspectChunk(tail.planes, tail.numberOfFrames, totalOutputFrames);
    totalOutputFrames += tail.numberOfFrames;
  }

  assert.ok(chunkCount > 10_000, `expected >10,000 chunks, got ${chunkCount}`);
  assert.ok(
    Math.abs(totalOutputFrames - outputRate * durationSeconds) <= 1,
    `output frames=${totalOutputFrames} expected=${outputRate * durationSeconds}`,
  );
  const earlyOnsetSeconds = earlyFirstToneFrame / outputRate;
  const lateOnsetSeconds = lateFirstToneFrame / outputRate;
  const earlyErrorMs = Math.abs(earlyOnsetSeconds - 20.0) * 1000;
  const lateErrorMs = Math.abs(lateOnsetSeconds - 220.0) * 1000;
  assert.ok(earlyErrorMs <= 1.0, `early tone onset error=${earlyErrorMs}ms`);
  assert.ok(lateErrorMs <= 1.0, `late tone onset error=${lateErrorMs}ms`);
  assert.ok(Math.abs((lateOnsetSeconds - 220.0) - (earlyOnsetSeconds - 20.0)) * 1000 <= 0.5, "drift across 200s must be ~0ms");
  assert.ok(mutedMaxAbs <= 1e-6, `muted region had residual sample ${mutedMaxAbs}`);
  assert.ok(postMuteResidualMaxAbs <= 1e-3, `post-mute region had drifted residual sample ${postMuteResidualMaxAbs}`);

  // Verify chunk-boundary interpolation continuity on a smooth ramp (44.1kHz -> 48kHz).
  const rampResampler = new ContinuousAudioResampler(44_100, 48_000, 1);
  const rampOutputs: number[] = [];
  for (let start = 0; start < 4096; start += 1024) {
    const buf = new Float32Array(1024);
    for (let i = 0; i < 1024; i += 1) buf[i] = (start + i) / 4096;
    const out = rampResampler.push([buf], 1024);
    if (out) {
      for (let i = 0; i < out.numberOfFrames; i += 1) rampOutputs.push(out.planes[i]);
    }
  }
  for (let i = 1; i < rampOutputs.length; i += 1) {
    const step = rampOutputs[i] - rampOutputs[i - 1];
    assert.ok(step > 0 && step < 0.0005, `discontinuity at output sample ${i}: step=${step}`);
  }

  // Verify downsampling (48kHz -> 24kHz) and 1:1 passthrough (48kHz -> 48kHz).
  const down = new ContinuousAudioResampler(48_000, 24_000, 1);
  let downTotal = 0;
  for (let i = 0; i < 100; i += 1) {
    const out = down.push([new Float32Array(1023)], 1023);
    if (out) downTotal += out.numberOfFrames;
  }
  const downTail = down.flush();
  if (downTail) downTotal += downTail.numberOfFrames;
  assert.equal(downTotal, Math.round(102_300 * 24_000 / 48_000));

  const same = new ContinuousAudioResampler(48_000, 48_000, 2);
  const sameOut = same.push([new Float32Array(512).fill(0.25), new Float32Array(512).fill(-0.25)], 512);
  assert.equal(sameOut?.numberOfFrames, 512);
  assert.equal(same.flush(), undefined);
});

test("F1 FFmpeg trimmed/concat/masked video re-encode never uses -c:a copy and excludes deleted audio packets", () => {
  const mkvCopyAudioTask: Extract<VideoTask, { kind: "encode" }> = {
    ...encodeTask,
    container: "mkv",
    bitrate: "smart-standard",
    audioMode: "copy",
    audioBitrate: "192k",
    audioSampleRate: "source",
  };
  const untrimmed = { start: 0, end: 8, duration: 8 };
  const trimmedStart = { start: 5, end: 8, duration: 8 };
  const trimmedEnd = { start: 0, end: 3, duration: 8 };

  assert.equal(isVideoInputTrimmed(untrimmed), false);
  assert.equal(isVideoInputTrimmed(trimmedStart), true);
  assert.equal(isVideoInputTrimmed(trimmedEnd), true);

  assert.equal(shouldCopyVideoAudio(mkvCopyAudioTask, untrimmed, false), true);
  assert.equal(shouldCopyVideoAudio(mkvCopyAudioTask, trimmedStart, false), false);
  assert.equal(shouldCopyVideoAudio(mkvCopyAudioTask, trimmedEnd, false), false);
  assert.equal(shouldCopyVideoAudio(mkvCopyAudioTask, untrimmed, true), false);

  const untrimmedArgs: string[] = [];
  appendVideoEncodeAudioArguments(untrimmedArgs, mkvCopyAudioTask, untrimmed, false);
  assert.deepEqual(untrimmedArgs, ["-map", "0:a:0?", "-c:a", "copy"]);

  const trimmedArgs: string[] = [];
  appendVideoEncodeAudioArguments(trimmedArgs, mkvCopyAudioTask, trimmedStart, false);
  assert.equal(trimmedArgs.includes("copy"), false);
  assert.equal(trimmedArgs[trimmedArgs.indexOf("-c:a") + 1], "aac");
  assert.equal(trimmedArgs[trimmedArgs.indexOf("-af") + 1], "aresample=async=1:first_pts=0");
  assert.equal(trimmedArgs[trimmedArgs.indexOf("-map") + 1], "0:a:0?");

  const concatArgs: string[] = [];
  appendVideoEncodeAudioArguments(concatArgs, mkvCopyAudioTask, untrimmed, true);
  assert.equal(concatArgs.includes("copy"), false);
  assert.equal(concatArgs[concatArgs.indexOf("-c:a") + 1], "pcm_s16le");
  assert.equal(concatArgs[concatArgs.indexOf("-af") + 1], "aresample=48000:async=1:first_pts=0");
  assert.equal(concatArgs[concatArgs.indexOf("-ar") + 1], "48000");
  assert.equal(concatArgs[concatArgs.indexOf("-ac") + 1], "2");
  assert.equal(shouldUsePcmConcatAudio(mkvCopyAudioTask), true);
  const finalMkvArgs = createVideoConcatFinalArguments("list.txt", mkvCopyAudioTask, "out.mkv", true);
  assert.equal(finalMkvArgs[finalMkvArgs.indexOf("-c:v") + 1], "copy");
  assert.equal(finalMkvArgs[finalMkvArgs.indexOf("-c:a") + 1], "aac");
  assert.equal(finalMkvArgs[finalMkvArgs.indexOf("-ar") + 1], "48000");
  assert.equal(finalMkvArgs[finalMkvArgs.indexOf("-ac") + 1], "2");

  const removeArgs: string[] = [];
  appendVideoEncodeAudioArguments(removeArgs, { ...mkvCopyAudioTask, audioMode: "remove" }, trimmedStart, true);
  assert.deepEqual(removeArgs, ["-an"]);
  assert.equal(shouldUsePcmConcatAudio({ ...mkvCopyAudioTask, audioMode: "remove" }), false);

  const webmArgs: string[] = [];
  appendVideoEncodeAudioArguments(webmArgs, { ...mkvCopyAudioTask, container: "webm", codec: "vp9" }, untrimmed, false);
  assert.equal(webmArgs[webmArgs.indexOf("-c:a") + 1], "libopus");

  // Real ffmpeg verification: 8s long-GOP (-g 240) delayed-audio source with tone ONLY in deleted 3.2..4.8s.
  const fixtureDir = mkdtempSync(join(tmpdir(), "video-p1-f1-trim-"));
  try {
    const delayedSrc = join(fixtureDir, "delayed-long-gop.mp4");
    execFileSync("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=30:duration=8",
      "-itsoffset", "0.578", "-f", "lavfi", "-i", "aevalsrc='if(between(t,2.622,4.222),0.5*sin(2*PI*1000*t),0)':s=48000:d=7.422",
      "-map", "0:v:0", "-map", "1:a:0",
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23",
      "-g", "240", "-keyint_min", "240", "-sc_threshold", "0", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
      delayedSrc,
    ]);
    for (const container of ["mkv", "mp4"] as const) {
      const task: Extract<VideoTask, { kind: "encode" }> = { ...mkvCopyAudioTask, container };
      const seg0 = join(fixtureDir, `seg0-${container}.mov`);
      const seg1 = join(fixtureDir, `seg1-${container}.mov`);
      const listPath = join(fixtureDir, `list-${container}.txt`);
      const outPath = join(fixtureDir, `out.${container}`);
      const seg0Audio: string[] = [];
      const seg1Audio: string[] = [];
      appendVideoEncodeAudioArguments(seg0Audio, task, trimmedEnd, true);
      appendVideoEncodeAudioArguments(seg1Audio, task, trimmedStart, true);
      execFileSync("ffmpeg", [
        "-y", "-hide_banner", "-loglevel", "error",
        "-ss", "0.000", "-i", delayedSrc, "-t", "3.000",
        "-map", "0:v:0", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23",
        ...seg0Audio, seg0,
      ]);
      execFileSync("ffmpeg", [
        "-y", "-hide_banner", "-loglevel", "error",
        "-ss", "5.000", "-i", delayedSrc, "-t", "3.000",
        "-map", "0:v:0", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23",
        ...seg1Audio, seg1,
      ]);
      execFileSync("sh", ["-c", `printf "file '%s'\nfile '%s'\n" "$1" "$2" > "$3"`, "_", seg0, seg1, listPath]);
      execFileSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", ...createVideoConcatFinalArguments(listPath, task, outPath, true)]);
      const rawPcm = spawnSync("ffmpeg", [
        "-hide_banner", "-loglevel", "error", "-i", outPath, "-vn", "-ac", "1", "-ar", "48000", "-f", "f32le", "-acodec", "pcm_f32le", "-",
      ], { maxBuffer: 32 * 1024 * 1024 });
      assert.equal(rawPcm.status, 0);
      const samples = new Float32Array(rawPcm.stdout.buffer, rawPcm.stdout.byteOffset, Math.floor(rawPcm.stdout.byteLength / 4));
      let maxAbs = 0;
      for (let i = 0; i < samples.length; i += 1) {
        const value = Math.abs(samples[i]);
        if (value > maxAbs) maxAbs = value;
      }
      assert.ok(maxAbs < 1e-3, `${container}: deleted audio leaked into raw PCM (maxAbs=${maxAbs})`);
    }
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }
});

test("G1 concat segments use one task-wide PCM audio codec and MKV intermediate extension across all branches", () => {
  const untrimmed = { start: 0, end: 8, duration: 8 };
  const audioMaskTask: Extract<VideoTask, { kind: "encode" }> = {
    ...encodeTask,
    container: "mp4",
    codec: "h264",
    bitrate: "copy",
    audioMode: "copy",
    audioBitrate: "192k",
    audioSampleRate: "source",
    audioMaskRanges: [{ start: 1, end: 2, style: "mute" }],
    audioMaskStyle: "mute",
  };
  assert.equal(shouldUsePcmConcatAudio(audioMaskTask), true);
  const taskFormat = resolveConcatSegmentFormat(audioMaskTask);
  assert.deepEqual(taskFormat, { extension: "mkv", audioCodec: "pcm_s16le" });

  // Copy branch segment (no mask on this input) must still emit PCM audio in an MKV intermediate, never AAC or copy.
  const unmaskedSegmentTask: Extract<VideoTask, { kind: "encode" }> = {
    ...audioMaskTask,
    audioMaskRanges: undefined,
    audioMaskStyle: undefined,
  };
  const copyBranchArgs = ["-map", "0:v:0", "-c:v", "copy"];
  appendVideoEncodeAudioArguments(copyBranchArgs, unmaskedSegmentTask, untrimmed, true, taskFormat);
  assert.equal(copyBranchArgs[copyBranchArgs.indexOf("-c:a") + 1], "pcm_s16le");
  assert.equal(copyBranchArgs[copyBranchArgs.indexOf("-af") + 1], "aresample=48000:async=1:first_pts=0");
  assert.equal(copyBranchArgs[copyBranchArgs.indexOf("-ar") + 1], "48000");
  assert.equal(copyBranchArgs[copyBranchArgs.indexOf("-ac") + 1], "2");
  assert.equal(copyBranchArgs.includes("0:a:0?"), true);

  // Mute branch (audio mask segment) uses the same task-wide format for its masked audio output.
  assert.deepEqual(
    createConcatSegmentAudioEncoderArguments(taskFormat, audioMaskTask),
    ["-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2"],
  );

  // Video blackout branch uses the same task-wide PCM format and MKV extension.
  const videoMaskTask: Extract<VideoTask, { kind: "encode" }> = {
    ...encodeTask,
    container: "mp4",
    codec: "h264",
    bitrate: "smart-standard",
    audioMode: "copy",
    audioBitrate: "192k",
    audioSampleRate: "source",
    videoMaskRanges: [{ start: 1, end: 2, style: "blackout" }],
    videoMaskStyle: "blackout",
  };
  assert.equal(shouldUsePcmConcatAudio(videoMaskTask), true);
  const videoMaskFormat = resolveConcatSegmentFormat(videoMaskTask);
  assert.deepEqual(videoMaskFormat, { extension: "mkv", audioCodec: "pcm_s16le" });
  const videoMaskArgs: string[] = [];
  appendVideoEncodeAudioArguments(videoMaskArgs, { ...videoMaskTask, videoMaskRanges: undefined, videoMaskStyle: undefined }, untrimmed, true, videoMaskFormat);
  assert.equal(videoMaskArgs[videoMaskArgs.indexOf("-c:a") + 1], "pcm_s16le");

  // MP4/MKV/WebM outputs all resolve to MKV intermediates when PCM concat audio is active.
  for (const [container, codec] of [["mp4", "h264"], ["mkv", "h264"], ["webm", "vp9"]] as const) {
    const format = resolveConcatSegmentFormat({
      ...encodeTask,
      container,
      codec,
      bitrate: "copy",
      audioMode: "encode",
      audioMaskRanges: [{ start: 0.5, end: 1.5, style: "mute" }],
    });
    assert.deepEqual(format, { extension: "mkv", audioCodec: "pcm_s16le" }, `${container}/${codec} concat format`);
  }

  // Pure copy concat without masks keeps the task container and copy audio (no PCM/MKV rewrite).
  const pureCopyTask: Extract<VideoTask, { kind: "encode" }> = {
    ...encodeTask,
    container: "mp4",
    bitrate: "copy",
    audioMode: "copy",
  };
  assert.equal(shouldUsePcmConcatAudio(pureCopyTask), false);
  assert.deepEqual(resolveConcatSegmentFormat(pureCopyTask), { extension: "mp4", audioCodec: "copy" });
});

test("F2 GIF single/concat and mixed-fps MKV filters apply video masks strictly before fps= resampling", () => {
  const singleGif = createGifFilter(
    { kind: "gif", fps: 12, width: 720, videoMaskRanges: [{ start: 2.03, end: 3.04 }], videoMaskStyle: "blackout" },
    undefined,
    5,
  );
  assert.ok(singleGif.includes("drawbox=") && singleGif.includes("fps=12"));
  assert.ok(singleGif.indexOf("drawbox=") < singleGif.indexOf("fps=12"), `single GIF: ${singleGif}`);

  const concatGifBlackout = createGifConcatSegmentFilter(
    { kind: "gif", fps: 12, width: 480, videoMaskRanges: [{ start: 2.03, end: 3.04 }], videoMaskStyle: "blackout" },
    320,
    180,
    5,
  );
  assert.equal(concatGifBlackout.kind, "vf");
  assert.ok(concatGifBlackout.filter.indexOf("drawbox=") < concatGifBlackout.filter.indexOf("fps=12"), `concat GIF blackout: ${concatGifBlackout.filter}`);

  const concatGifFreeze = createGifConcatSegmentFilter(
    { kind: "gif", fps: 12, width: 480, videoMaskRanges: [{ start: 2.03, end: 3.04 }], videoMaskStyle: "freeze" },
    320,
    180,
    5,
  );
  assert.equal(concatGifFreeze.kind, "filter_complex");
  assert.ok(concatGifFreeze.filter.indexOf("tpad=") < concatGifFreeze.filter.indexOf("fps=12"), `concat GIF freeze: ${concatGifFreeze.filter}`);

  const mkvBlackout = createVideoMaskFilter(
    [{ start: 2.04, end: 3.04 }],
    "blackout",
    5,
    "scale=320:180:force_original_aspect_ratio=decrease:flags=lanczos,pad=320:180:(ow-iw)/2:(oh-ih)/2,setsar=1",
    30,
  );
  assert.equal(mkvBlackout.kind, "vf");
  assert.ok(mkvBlackout.filter.indexOf("drawbox=") < mkvBlackout.filter.indexOf("fps=30"), `MKV blackout: ${mkvBlackout.filter}`);

  const mkvFreeze = createVideoMaskFilter(
    [{ start: 2.04, end: 3.04 }],
    "freeze",
    5,
    "scale=320:180:force_original_aspect_ratio=decrease:flags=lanczos,pad=320:180:(ow-iw)/2:(oh-ih)/2,setsar=1",
    30,
  );
  assert.equal(mkvFreeze.kind, "filter_complex");
  assert.ok(mkvFreeze.filter.indexOf("tpad=") < mkvFreeze.filter.indexOf("fps=30"), `MKV freeze: ${mkvFreeze.filter}`);

  // Real ffmpeg verification: scene switches to lum=109 at 2.0333s (30fps) / 2.0417s (24fps) -> 0 exposed frames.
  const fixtureDir = mkdtempSync(join(tmpdir(), "video-p1-f2-fps-"));
  try {
    const src30 = join(fixtureDir, "src30.mp4");
    const src24 = join(fixtureDir, "src24.mp4");
    execFileSync("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "color=c=black:s=160x90:r=30:d=5,geq=lum='if(lt(N,61),38,if(lt(N,92),109,180))':cb=128:cr=128",
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "18", "-pix_fmt", "yuv420p",
      src30,
    ]);
    execFileSync("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "color=c=black:s=160x90:r=24:d=5,geq=lum='if(lt(N,49),38,if(lt(N,73),109,180))':cb=128:cr=128",
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "18", "-pix_fmt", "yuv420p",
      src24,
    ]);

    const gifOut = join(fixtureDir, "single.gif");
    execFileSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-i", src30, "-filter_complex", singleGif, "-loop", "0", gifOut]);

    const gifSegOut = join(fixtureDir, "concat-seg.mp4");
    execFileSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-i", src30, "-an", "-vf", concatGifBlackout.filter, "-c:v", "libx264", "-preset", "ultrafast", "-crf", "18", gifSegOut]);

    const mkvOut = join(fixtureDir, "mixed.mkv");
    execFileSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-i", src24, "-an", "-vf", mkvBlackout.filter, "-c:v", "libx264", "-preset", "ultrafast", "-crf", "18", mkvOut]);

    for (const outPath of [gifOut, gifSegOut, mkvOut]) {
      const probe = spawnSync("ffmpeg", [
        "-hide_banner", "-nostats", "-loglevel", "error",
        "-i", outPath, "-an", "-vf", "signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-",
        "-f", "null", "-",
      ], { encoding: "utf8" });
      assert.equal(probe.status, 0, probe.stderr);
      const values = [...`${probe.stdout ?? ""}\n${probe.stderr ?? ""}`.matchAll(/lavfi\.signalstats\.YAVG=(\d+(?:\.\d+)?)/g)]
        .map((match) => Number(match[1]));
      assert.ok(values.length > 0, `YAVG missing for ${outPath}`);
      const exposed = values.filter((value) => value >= 80 && value <= 140);
      assert.equal(exposed.length, 0, `${outPath}: exposed hidden scene frames (${exposed.join(", ")})`);
    }
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }
});

function volumeStats(file: string, start: number, end: number) {
  const result = spawnSync("ffmpeg", [
    "-hide_banner",
    "-i", file,
    "-af", `atrim=start=${start.toFixed(3)}:end=${end.toFixed(3)},volumedetect`,
    "-f", "null", "-",
  ], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const output = result.stderr ?? "";
  const max = /max_volume:\s*(-?\d+(?:\.\d+)?) dB/.exec(output);
  const mean = /mean_volume:\s*(-?\d+(?:\.\d+)?) dB/.exec(output);
  return {
    max: max ? Number(max[1]) : Number.NEGATIVE_INFINITY,
    mean: mean ? Number(mean[1]) : Number.NEGATIVE_INFINITY,
  };
}

function volumeMaxDb(file: string, start: number, end: number) {
  return volumeStats(file, start, end).max;
}

function volumeMeanDb(file: string, start: number, end: number) {
  return volumeStats(file, start, end).mean;
}

function measureLuma(file: string, start: number, duration: number) {
  const result = spawnSync("ffmpeg", [
    "-hide_banner", "-nostats", "-loglevel", "error",
    "-ss", start.toFixed(3), "-t", duration.toFixed(3), "-i", file,
    "-an", "-vf", "signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-",
    "-f", "null", "-",
  ], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const values = [...`${result.stdout ?? ""}\n${result.stderr ?? ""}`.matchAll(/lavfi\.signalstats\.YAVG=(\d+(?:\.\d+)?)/g)]
    .map((match) => Number(match[1]));
  assert.ok(values.length > 0, `YAVG missing for ${file}`);
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
