import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { VideoTask } from "../../src/features/video-studio/types.ts";
import {
  areCopyConcatVideoStreamsCompatible,
  extractVideoParameterSetSignature,
  type CopyConcatVideoStreamDescriptor,
  type FfmpegInputStreamInfo,
} from "../../src/features/video-studio/videoEncoding.ts";
import { hasUsableVideoRange, shouldProbeVideoMetadata } from "../../src/features/video-studio/videoMetadata.ts";
import { probeMp4VideoTrackSignature } from "../../src/features/video-studio/videoMp4Probe.ts";
import { isBlockedFfmpegHevcEncode } from "../../src/features/video-studio/videoRouting.ts";

test("zero probe dimensions never keep a video range or block the metadata probe", () => {
  assert.equal(hasUsableVideoRange({ duration: 8, start: 0, end: 8 }), true);
  assert.equal(hasUsableVideoRange({ duration: 8, start: 0, end: 8, width: 640, height: 360 }), true);
  assert.equal(hasUsableVideoRange({ duration: 8, start: 0, end: 8, width: 0, height: 360 }), false);
  assert.equal(hasUsableVideoRange({ duration: 8, start: 0, end: 8, width: 640, height: 0 }), false);
  assert.equal(shouldProbeVideoMetadata({ duration: 8, frameRate: 30, frameRateProbeStatus: "done" }), false);
  assert.equal(shouldProbeVideoMetadata({ duration: 8, frameRate: undefined, frameRateProbeStatus: undefined, width: 0, height: 0 }), true);
  assert.equal(shouldProbeVideoMetadata({ duration: 8, frameRate: 30, frameRateProbeStatus: "failed", width: 0, height: 0 }), false);
});

test("FFmpeg HEVC encoding is blocked on the FFmpeg route while WebCodecs and copy stay allowed", () => {
  const base: Extract<VideoTask, { kind: "encode" }> = {
    kind: "encode",
    container: "mp4",
    codec: "hevc",
    resolution: "source",
    aspect: "source",
    crf: 23,
    bitrate: "smart-standard",
    audioMode: "copy",
    audioBitrate: "192k",
    audioSampleRate: "source",
    rotation: 0,
    flipHorizontal: false,
  };
  assert.equal(isBlockedFfmpegHevcEncode(base, "ffmpeg"), true);
  assert.equal(isBlockedFfmpegHevcEncode(base, "webcodecs"), false);
  assert.equal(isBlockedFfmpegHevcEncode(base, "hybrid"), false);
  assert.equal(isBlockedFfmpegHevcEncode({ ...base, bitrate: "copy" }, "ffmpeg"), false);
  assert.equal(isBlockedFfmpegHevcEncode({ ...base, codec: "h264" }, "ffmpeg"), false);
  assert.equal(isBlockedFfmpegHevcEncode({ kind: "gif", fps: 12, width: 480 }, "ffmpeg"), false);
});

test("copy concat detects mismatched HEVC configuration from MP4 hvcC and from trace_headers parameter sets", async () => {
  const fixtureDir = mkdtempSync(join(tmpdir(), "video-hevc-compat-"));
  try {
    const paramsA = "log-level=error:ref=1:bframes=0";
    const paramsB = "log-level=error:ref=4:bframes=3";
    const makeMp4 = (name: string, params: string) => {
      const target = join(fixtureDir, name);
      execFileSync("ffmpeg", [
        "-y", "-hide_banner", "-loglevel", "error",
        "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=30:duration=1",
        "-an",
        "-c:v", "libx265", "-preset", "ultrafast", "-crf", "30",
        "-x265-params", params, "-pix_fmt", "yuv420p", "-tag:v", "hvc1",
        target,
      ]);
      return target;
    };
    const mp4A = makeMp4("a.mp4", paramsA);
    const mp4B = makeMp4("b.mp4", paramsB);
    const mkvA = join(fixtureDir, "a.mkv");
    const mkvB = join(fixtureDir, "b.mkv");
    for (const [source, target] of [[mp4A, mkvA], [mp4B, mkvB]] as const) {
      execFileSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-i", source, "-c", "copy", target]);
    }

    const signatureA = await probeMp4VideoTrackSignature(new File([readFileSync(mp4A)], "a.mp4", { type: "video/mp4" }));
    const signatureB = await probeMp4VideoTrackSignature(new File([readFileSync(mp4B)], "b.mp4", { type: "video/mp4" }));
    assert.ok(signatureA && signatureB, "MP4 signatures were not extracted");
    assert.equal(signatureA.codec, "hevc");
    assert.equal(signatureA.sampleEntry, "hvc1");
    assert.equal(signatureA.width, 160);
    assert.equal(signatureA.height, 90);
    assert.ok(signatureA.hvcC && signatureB.hvcC);
    assert.notEqual(signatureA.hvcC, signatureB.hvcC);
    assert.equal(await probeMp4VideoTrackSignature(new File([readFileSync(mkvA)], "a.mkv")), null);

    const streamInfo: FfmpegInputStreamInfo = {
      video: { codec: "hevc", profile: "Main", pixelFormat: "yuv420p", width: 160, height: 90, frameRate: 30 },
    };
    const mp4Descriptors = (second: typeof signatureA): CopyConcatVideoStreamDescriptor[] => [
      { streamInfo, mp4Signature: signatureA },
      { streamInfo, mp4Signature: second },
    ];
    assert.equal(areCopyConcatVideoStreamsCompatible(mp4Descriptors(signatureA)), true);
    assert.equal(areCopyConcatVideoStreamsCompatible(mp4Descriptors(signatureB)), false);
    const dimensionMismatch: CopyConcatVideoStreamDescriptor[] = [
      { streamInfo, mp4Signature: signatureA },
      { streamInfo: { video: { ...streamInfo.video!, width: 320 } }, mp4Signature: signatureA },
    ];
    assert.equal(areCopyConcatVideoStreamsCompatible(dimensionMismatch), false);

    const trace = (filePath: string) => {
      const result = spawnSync("ffmpeg", [
        "-hide_banner", "-i", filePath,
        "-map", "0:v:0", "-c:v", "copy", "-bsf:v", "trace_headers",
        "-frames:v", "1", "-f", "null", "-",
      ], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
      return `${result.stderr ?? ""}`.split(/\r?\n/);
    };
    const parameterA = extractVideoParameterSetSignature(trace(mkvA));
    const parameterB = extractVideoParameterSetSignature(trace(mkvB));
    assert.ok(parameterA && parameterB, "trace_headers parameter sets were not extracted");
    assert.match(parameterA, /Video Parameter Set/);
    assert.match(parameterA, /Sequence Parameter Set/);
    assert.match(parameterA, /Picture Parameter Set/);
    assert.notEqual(parameterA, parameterB);
    assert.equal(areCopyConcatVideoStreamsCompatible([
      { streamInfo, mp4Signature: null, parameterSetSignature: parameterA },
      { streamInfo, mp4Signature: null, parameterSetSignature: parameterA },
    ]), true);
    assert.equal(areCopyConcatVideoStreamsCompatible([
      { streamInfo, mp4Signature: null, parameterSetSignature: parameterA },
      { streamInfo, mp4Signature: null, parameterSetSignature: parameterB },
    ]), false);
    assert.equal(areCopyConcatVideoStreamsCompatible([
      { streamInfo, mp4Signature: null, parameterSetSignature: parameterA },
      { streamInfo, mp4Signature: null, parameterSetSignature: undefined },
    ]), false);
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }
});
