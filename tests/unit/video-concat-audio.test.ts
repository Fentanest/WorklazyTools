import assert from "node:assert/strict";
import test from "node:test";

import {
  analyzeConcatAudioNormalization,
  createSilentAudioInputArguments,
  parseFfmpegInputStreamInfo,
} from "../../src/features/video-studio/videoEncoding.ts";
import { resolveStreamCopyAudioModeSuggestions } from "../../src/features/video-studio/videoProbe.ts";

const video48Log = "  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709), 640x360 [SAR 1:1 DAR 16:9], 30 fps, 30 tbr, 15360 tbn (default)";
const aac48StereoLog = "  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 192 kb/s (default)";
const aac441StereoLog = "  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, stereo, fltp, 128 kb/s (default)";
const aac48MonoLog = "  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, mono, fltp, 128 kb/s (default)";
const hevcMain10Log = "  Stream #0:0[0x1](und): Video: hevc (Main 10) (hvc1 / 0x31637668), yuv420p10le(tv, bt709, progressive), 1280x720 [SAR 1:1 DAR 16:9], 29.97 fps, 29.97 tbr, 15360 tbn (default)";

test("FFmpeg input logs expose video and audio stream details once", () => {
  const parsed = parseFfmpegInputStreamInfo([
    "Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'sample.mp4':",
    "  Duration: 00:00:08.00, start: 0.000000, bitrate: 1280 kb/s",
    video48Log,
    aac441StereoLog,
  ]);
  assert.deepEqual(parsed.video, {
    codec: "h264",
    profile: "High",
    pixelFormat: "yuv420p",
    width: 640,
    height: 360,
    frameRate: 30,
  });
  assert.deepEqual(parsed.audio, {
    codec: "aac",
    profile: "LC",
    sampleRate: 44100,
    channels: 2,
    channelLayout: "stereo",
  });

  const hevc = parseFfmpegInputStreamInfo([hevcMain10Log]);
  assert.deepEqual(hevc.video, {
    codec: "hevc",
    profile: "Main 10",
    pixelFormat: "yuv420p10le",
    width: 1280,
    height: 720,
    frameRate: 29.97,
  });
  assert.equal(hevc.audio, undefined);
  assert.deepEqual(parseFfmpegInputStreamInfo(["Input #0, mov,mp4, from 'silent.mp4':", "  Stream #0:0: Video: h264, yuv420p, 640x360, 30 fps"]).audio, undefined);
});

test("concat audio analysis flags mixed sample rates, mixed channels, and silent inputs", () => {
  const video = parseFfmpegInputStreamInfo([video48Log]);
  const aac48 = parseFfmpegInputStreamInfo([video48Log, aac48StereoLog]);
  const aac441 = parseFfmpegInputStreamInfo([video48Log, aac441StereoLog]);
  const aacMono = parseFfmpegInputStreamInfo([video48Log, aac48MonoLog]);

  assert.deepEqual(analyzeConcatAudioNormalization([aac48, aac48]), {
    anyHasAudio: true,
    hasSilentInput: false,
    hasMismatchedAudio: false,
    requiresNormalization: false,
  });
  assert.deepEqual(analyzeConcatAudioNormalization([aac48, aac441]), {
    anyHasAudio: true,
    hasSilentInput: false,
    hasMismatchedAudio: true,
    requiresNormalization: true,
  });
  assert.deepEqual(analyzeConcatAudioNormalization([aac48, aacMono]), {
    anyHasAudio: true,
    hasSilentInput: false,
    hasMismatchedAudio: true,
    requiresNormalization: true,
  });
  assert.deepEqual(analyzeConcatAudioNormalization([video, aac48]), {
    anyHasAudio: true,
    hasSilentInput: true,
    hasMismatchedAudio: false,
    requiresNormalization: true,
  });
  assert.deepEqual(analyzeConcatAudioNormalization([video, video]), {
    anyHasAudio: false,
    hasSilentInput: false,
    hasMismatchedAudio: false,
    requiresNormalization: false,
  });
  const unknownAudio = { video };
  unknownAudio.audio = { codec: "aac" } as never;
  assert.equal(analyzeConcatAudioNormalization([aac48, unknownAudio as never]).hasMismatchedAudio, true);
});

test("silent concat inputs are generated as 48kHz stereo anullsrc matching the segment duration", () => {
  assert.deepEqual(createSilentAudioInputArguments(2.5), [
    "-f", "lavfi",
    "-t", "2.500000",
    "-i", "anullsrc=channel_layout=stereo:sample_rate=48000",
  ]);
  assert.deepEqual(createSilentAudioInputArguments(0), [
    "-f", "lavfi",
    "-t", "0.001000",
    "-i", "anullsrc=channel_layout=stereo:sample_rate=48000",
  ]);
});

test("MP4 copy concat offers audio conversion alongside removal only within the safe output size", () => {
  const probe = {
    audioAlternatives: { remove: { compatible: true }, encode: { compatible: true } },
  };
  assert.deepEqual(resolveStreamCopyAudioModeSuggestions(probe, 512 * 1024 * 1024), ["encode", "remove"]);
  assert.deepEqual(resolveStreamCopyAudioModeSuggestions(probe, 2 * 1024 * 1024 * 1024), ["remove"]);
  assert.deepEqual(resolveStreamCopyAudioModeSuggestions({ audioAlternatives: { remove: { compatible: true } } }, 512 * 1024 * 1024), ["remove"]);
});
