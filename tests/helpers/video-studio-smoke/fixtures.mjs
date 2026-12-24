import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { FFMPEG_TIMEOUT_MS } from "./media-probe.mjs";

const execFileAsync = promisify(execFile);

export const DURATION_SECONDS = 8;
export const WIDTH = 640;
export const HEIGHT = 360;
export const FRAME_RATE = 30;

export function createAuditFixturePaths(auditFixtureDirectory) {
  return {
    b1a: path.join(auditFixtureDirectory, "b1-a.mp4"),
    b1b: path.join(auditFixtureDirectory, "b1-b.mp4"),
    b2a: path.join(auditFixtureDirectory, "b2-a.mp4"),
    b2b: path.join(auditFixtureDirectory, "b2-b.mp4"),
    b3: path.join(auditFixtureDirectory, "b3-delayed.mp4"),
    b4: path.join(auditFixtureDirectory, "b4-12seg.mp4"),
    b5: path.join(auditFixtureDirectory, "b5-undo.mp4"),
    b6: path.join(auditFixtureDirectory, "b6-freeze.mp4"),
    b7: path.join(auditFixtureDirectory, "b7-30s.mp4"),
    gifMask: path.join(auditFixtureDirectory, "gif-mask.mp4"),
    freeze0: path.join(auditFixtureDirectory, "freeze-0s.mp4"),
    webmMask: path.join(auditFixtureDirectory, "webm-mask.mp4"),
    d1Short: path.join(auditFixtureDirectory, "d1-short-audio.mp4"),
    d1Trim: path.join(auditFixtureDirectory, "d1-trimmed.mp4"),
    d2a: path.join(auditFixtureDirectory, "d2-a.mp4"),
    d2b: path.join(auditFixtureDirectory, "d2-b.mp4"),
    d2StyleA: path.join(auditFixtureDirectory, "d2-style-a.mp4"),
    d2StyleB: path.join(auditFixtureDirectory, "d2-style-b.mp4"),
    d3SteppedDelayed: path.join(auditFixtureDirectory, "d3-stepped-delayed.mp4"),
    webmCut: path.join(auditFixtureDirectory, "webm-cut.mp4"),
    e1Lead401: path.join(auditFixtureDirectory, "e1-lead-401.mp4"),
    e1SecondStepped: path.join(auditFixtureDirectory, "e1-second-stepped.mp4"),
    e1TwelveLead: path.join(auditFixtureDirectory, "e1-twelve-lead.mp4"),
    e1SilentSecond: path.join(auditFixtureDirectory, "e1-silent-second.mp4"),
    e2Source441k: path.join(auditFixtureDirectory, "e2-source-441k-150s.mp4"),
    f1LongGop: path.join(auditFixtureDirectory, "f1-long-gop.mp4"),
    f1LongGopDelayed: path.join(auditFixtureDirectory, "f1-long-gop-delayed.mp4"),
    f2Scene30: path.join(auditFixtureDirectory, "f2-scene-30.mp4"),
    f2Scene24: path.join(auditFixtureDirectory, "f2-scene-24.mp4"),
    f2Lead401Dark: path.join(auditFixtureDirectory, "f2-lead-401-dark.mp4"),
    g1H264A: path.join(auditFixtureDirectory, "g1-h264-a.mp4"),
    g1H264B: path.join(auditFixtureDirectory, "g1-h264-b.mp4"),
    g1SameA: path.join(auditFixtureDirectory, "g1-same-a.mp4"),
    g1SameB: path.join(auditFixtureDirectory, "g1-same-b.mp4"),
    g1Av1A: path.join(auditFixtureDirectory, "g1-av1-a.mp4"),
    g1Av1B: path.join(auditFixtureDirectory, "g1-av1-b.mp4"),
    g1Vp9A: path.join(auditFixtureDirectory, "g1-vp9-a.mp4"),
    g1Vp9B: path.join(auditFixtureDirectory, "g1-vp9-b.mp4"),
    ea48Tone: path.join(auditFixtureDirectory, "ea-48khz-440.mp4"),
    ea44Tone: path.join(auditFixtureDirectory, "ea-44khz-880.mp4"),
    ebSilent: path.join(auditFixtureDirectory, "eb-silent.mp4"),
    ebTone: path.join(auditFixtureDirectory, "eb-tone.mp4"),
    hevcSingle: path.join(auditFixtureDirectory, "hevc-single.mp4"),
    hevcA: path.join(auditFixtureDirectory, "hevc-a.mp4"),
    hevcB: path.join(auditFixtureDirectory, "hevc-b.mp4"),
    hevcAMkv: path.join(auditFixtureDirectory, "hevc-a.mkv"),
    hevcBMkv: path.join(auditFixtureDirectory, "hevc-b.mkv"),
    bframeTone: path.join(auditFixtureDirectory, "bframe-tone.mp4"),
    bframeFlashBeepA: path.join(auditFixtureDirectory, "bframe-flash-beep-a.mp4"),
    bframeFlashBeepB: path.join(auditFixtureDirectory, "bframe-flash-beep-b.mp4"),
    vfrFrozenNoB: path.join(auditFixtureDirectory, "vfr-frozen-nob.mp4"),
    vfrFrozenB: path.join(auditFixtureDirectory, "vfr-frozen-b.mp4"),
  };
}

export function mainFixtureArguments(filePath) {
  return [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `testsrc2=size=${WIDTH}x${HEIGHT}:rate=${FRAME_RATE}:duration=${DURATION_SECONDS}`,
    "-f", "lavfi", "-i", `sine=frequency=997:sample_rate=48000:duration=${DURATION_SECONDS}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23",
    "-g", "30", "-keyint_min", "30", "-sc_threshold", "0", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
    "-shortest", "-movflags", "+faststart", filePath,
  ];
}

export async function generateMainFixture(filePath) {
  const args = mainFixtureArguments(filePath);
  await execFileAsync("ffmpeg", args, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
  return args;
}

export async function generateAllAuditFixtures(auditFixtures) {
  await generateSimpleFixture(auditFixtures.b1a, { duration: 8 });
  await generateSimpleFixture(auditFixtures.b1b, { duration: 8 });
  await generateSimpleFixture(auditFixtures.b2a, { duration: 8 });
  await generateSimpleFixture(auditFixtures.b2b, { duration: 8 });
  await generateDelayedAudioFixture(auditFixtures.b3);
  await generateSimpleFixture(auditFixtures.b4, { duration: 20 });
  await generateSimpleFixture(auditFixtures.b5, { duration: 8 });
  await generateSimpleFixture(auditFixtures.b6, { duration: 8 });
  await generateSimpleFixture(auditFixtures.b7, { duration: 30 });
  await generateSimpleFixture(auditFixtures.gifMask, { duration: 3 });
  await generateSimpleFixture(auditFixtures.freeze0, { duration: 3 });
  await generateSimpleFixture(auditFixtures.webmMask, { duration: 2 });
  await generateShortAudioFixture(auditFixtures.d1Short, { videoDuration: 8, audioDuration: 7.5 });
  await generateTwoToneFixture(auditFixtures.d1Trim, { duration: 8 });
  await generateSimpleFixture(auditFixtures.d2a, { duration: 4 });
  await generateSimpleFixture(auditFixtures.d2b, { duration: 4 });
  await generateSteppedBrightnessFixture(auditFixtures.d2StyleA, { duration: 4 });
  await generateSteppedBrightnessFixture(auditFixtures.d2StyleB, { duration: 4 });
  await generateSteppedBrightnessFixture(auditFixtures.d3SteppedDelayed, { duration: 6, audioDelaySeconds: 0.578 });
  await generateSimpleFixture(auditFixtures.webmCut, { duration: 4 });
  await generateLongerAudioFixture(auditFixtures.e1Lead401, { videoDuration: 4.0, audioDuration: 4.01 });
  await generateSteppedBrightnessFixture(auditFixtures.e1SecondStepped, { duration: 6 });
  await generateSimpleFixture(auditFixtures.e1TwelveLead, { duration: 20 });
  await generateSimpleFixture(auditFixtures.e1SilentSecond, { duration: 4 });
  await generateLong441kToneFixture(auditFixtures.e2Source441k, { duration: 150 });
  await generateLongGopDeletedToneFixture(auditFixtures.f1LongGop, { duration: 8, audioDelaySeconds: 0 });
  await generateLongGopDeletedToneFixture(auditFixtures.f1LongGopDelayed, { duration: 8, audioDelaySeconds: 0.578 });
  await generateF2SceneSwitchFixture(auditFixtures.f2Scene30, { frameRate: 30, switchFrame: 61, endFrame: 92, duration: 5 });
  await generateF2SceneSwitchFixture(auditFixtures.f2Scene24, { frameRate: 24, switchFrame: 49, endFrame: 73, duration: 5 });
  await generateSolidLongerAudioFixture(auditFixtures.f2Lead401Dark, { videoDuration: 4.0, audioDuration: 4.01, luma: 38 });
  await generateG1H264Fixture(auditFixtures.g1H264A, { duration: 4, crf: 23, gop: 30, audioBitrate: "192k", audioRate: 48000 });
  await generateG1H264Fixture(auditFixtures.g1H264B, { duration: 4, crf: 23, gop: 30, audioBitrate: "128k", audioRate: 44100 });
  await fs.copyFile(auditFixtures.g1H264A, auditFixtures.g1SameA);
  await fs.copyFile(auditFixtures.g1H264A, auditFixtures.g1SameB);
  await generateG1VideoCodecFixture(auditFixtures.g1Av1A, { duration: 3, codec: "av1" });
  await fs.copyFile(auditFixtures.g1Av1A, auditFixtures.g1Av1B);
  await generateG1VideoCodecFixture(auditFixtures.g1Vp9A, { duration: 3, codec: "vp9" });
  await fs.copyFile(auditFixtures.g1Vp9A, auditFixtures.g1Vp9B);
  await generateToneFixture(auditFixtures.ea48Tone, { duration: 4, frequency: 440, sampleRate: 48000 });
  await generateToneFixture(auditFixtures.ea44Tone, { duration: 4, frequency: 880, sampleRate: 44100 });
  await generateSilentVideoFixture(auditFixtures.ebSilent, { duration: 4 });
  await generateToneFixture(auditFixtures.ebTone, { duration: 4, frequency: 997, sampleRate: 48000 });
  await generateHevcFixture(auditFixtures.hevcSingle, { duration: 2, width: 320, height: 180, x265Params: "log-level=error:ref=4:bframes=3", withAudio: true });
  await generateHevcFixture(auditFixtures.hevcA, { duration: 2, width: 320, height: 180, x265Params: "log-level=error:ref=1:bframes=0", withAudio: true });
  await generateHevcFixture(auditFixtures.hevcB, { duration: 2, width: 320, height: 180, x265Params: "log-level=error:ref=4:bframes=3", withAudio: true });
  for (const [source, target] of [[auditFixtures.hevcA, auditFixtures.hevcAMkv], [auditFixtures.hevcB, auditFixtures.hevcBMkv]]) {
    await execFileAsync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", source, "-c", "copy", target], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
  }
  await generateBFrameFixture(auditFixtures.bframeTone, { duration: 4 });
  await generateBFrameFlashBeepFixture(auditFixtures.bframeFlashBeepA, { duration: 8 });
  await fs.copyFile(auditFixtures.bframeFlashBeepA, auditFixtures.bframeFlashBeepB);
  await generateVfrFrozenBeepFixture(auditFixtures.vfrFrozenNoB, { duration: 8, bFrames: 0 });
  await generateVfrFrozenBeepFixture(auditFixtures.vfrFrozenB, { duration: 8, bFrames: 2 });
}

export async function generateSimpleFixture(filePath, { duration, width = 320, height = 180, frameRate = 30 }) {
  const args = [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `testsrc2=size=${width}x${height}:rate=${frameRate}:duration=${duration}`,
    "-f", "lavfi", "-i", `sine=frequency=997:sample_rate=48000:duration=${duration}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23",
    "-g", "30", "-keyint_min", "30", "-sc_threshold", "0", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
    "-shortest", "-movflags", "+faststart", filePath,
  ];
  await execFileAsync("ffmpeg", args, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
}

export async function generateDelayedAudioFixture(filePath) {
  const args = [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=9",
    "-itsoffset", "0.578",
    "-f", "lavfi", "-i", "aevalsrc='if(between(t,0.422,0.922)+between(t,6.222,6.722),0.5*sin(2*PI*1000*t),0)':s=48000:d=9",
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23",
    "-g", "30", "-keyint_min", "30", "-sc_threshold", "0", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
    "-shortest", "-movflags", "+faststart", filePath,
  ];
  await execFileAsync("ffmpeg", args, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
}

export async function generateShortAudioFixture(filePath, { videoDuration = 8, audioDuration = 7.5 }) {
  const args = [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `testsrc2=size=320x180:rate=30:duration=${videoDuration}`,
    "-f", "lavfi", "-i", `aevalsrc='if(between(t,0.3,0.6),0.5*sin(2*PI*1000*t),0)':s=48000:d=${audioDuration}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23",
    "-g", "30", "-keyint_min", "30", "-sc_threshold", "0", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
    "-movflags", "+faststart", filePath,
  ];
  await execFileAsync("ffmpeg", args, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
}

export async function generateTwoToneFixture(filePath, { duration = 8 }) {
  const args = [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `testsrc2=size=320x180:rate=30:duration=${duration}`,
    "-f", "lavfi", "-i", `aevalsrc='if(between(t,0.3,0.6)+between(t,4.3,4.6),0.5*sin(2*PI*1000*t),0)':s=48000:d=${duration}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23",
    "-g", "30", "-keyint_min", "30", "-sc_threshold", "0", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
    "-shortest", "-movflags", "+faststart", filePath,
  ];
  await execFileAsync("ffmpeg", args, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
}

export async function generateSteppedBrightnessFixture(filePath, { duration = 6, audioDelaySeconds = 0 }) {
  const lumExpr = "if(lt(T,1),18,if(lt(T,2),42,if(lt(T,3),95,if(lt(T,4),145,if(lt(T,5),185,215)))))";
  const audioInputs = audioDelaySeconds > 0
    ? ["-itsoffset", String(audioDelaySeconds), "-f", "lavfi", "-i", `sine=frequency=997:sample_rate=48000:duration=${Math.max(1, duration - audioDelaySeconds)}`]
    : ["-f", "lavfi", "-i", `sine=frequency=997:sample_rate=48000:duration=${duration}`];
  const args = [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `color=c=black:s=320x180:r=30:d=${duration},geq=lum='${lumExpr}':cb=128:cr=128`,
    ...audioInputs,
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23",
    "-g", "30", "-keyint_min", "30", "-sc_threshold", "0", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
    "-movflags", "+faststart", filePath,
  ];
  await execFileAsync("ffmpeg", args, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
}

export async function generateLongerAudioFixture(filePath, { videoDuration = 4.0, audioDuration = 4.01 }) {
  const args = [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `testsrc2=size=320x180:rate=30:duration=${videoDuration}`,
    "-f", "lavfi", "-i", `sine=frequency=997:sample_rate=48000:duration=${audioDuration}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23",
    "-g", "30", "-keyint_min", "30", "-sc_threshold", "0", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
    "-movflags", "+faststart", filePath,
  ];
  await execFileAsync("ffmpeg", args, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
}

export async function generateLong441kToneFixture(filePath, { duration = 150 }) {
  const args = [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `color=c=0x224466:s=160x90:r=10:d=${duration}`,
    "-f", "lavfi", "-i", `aevalsrc='if(between(t,15.0,15.4)+between(t,135.0,135.4)+between(t,140.0,140.3),0.5*sin(2*PI*1000*t),0)':s=44100:d=${duration}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "28",
    "-g", "50", "-keyint_min", "50", "-sc_threshold", "0", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2",
    "-shortest", "-movflags", "+faststart", filePath,
  ];
  await execFileAsync("ffmpeg", args, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
}

export async function generateLongGopDeletedToneFixture(filePath, { duration = 8, audioDelaySeconds = 0 }) {
  const toneStart = (3.2 - audioDelaySeconds).toFixed(3);
  const toneEnd = (4.8 - audioDelaySeconds).toFixed(3);
  const audioDur = (duration - audioDelaySeconds).toFixed(3);
  const audioArgs = audioDelaySeconds > 0
    ? ["-itsoffset", String(audioDelaySeconds), "-f", "lavfi", "-i", `aevalsrc='if(between(t,${toneStart},${toneEnd}),0.5*sin(2*PI*1000*t),0)':s=48000:d=${audioDur}`]
    : ["-f", "lavfi", "-i", `aevalsrc='if(between(t,${toneStart},${toneEnd}),0.5*sin(2*PI*1000*t),0)':s=48000:d=${audioDur}`];
  const args = [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `testsrc2=size=320x180:rate=30:duration=${duration}`,
    ...audioArgs,
    "-map", "0:v:0", "-map", "1:a:0",
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23",
    "-g", "240", "-keyint_min", "240", "-sc_threshold", "0", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
    "-movflags", "+faststart", filePath,
  ];
  await execFileAsync("ffmpeg", args, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
}

export async function generateF2SceneSwitchFixture(filePath, { frameRate = 30, switchFrame = 61, endFrame = 92, duration = 5 }) {
  const args = [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `color=c=black:s=320x180:r=${frameRate}:d=${duration},geq=lum='if(lt(N,${switchFrame}),38,if(lt(N,${endFrame}),109,180))':cb=128:cr=128`,
    "-f", "lavfi", "-i", `sine=frequency=997:sample_rate=48000:duration=${duration}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "18",
    "-g", String(frameRate), "-keyint_min", String(frameRate), "-sc_threshold", "0", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
    "-shortest", "-movflags", "+faststart", filePath,
  ];
  await execFileAsync("ffmpeg", args, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
}

export async function generateG1H264Fixture(filePath, { duration = 4, crf = 23, gop = 30, audioBitrate = "192k", audioRate = 48000 }) {
  const args = [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `testsrc2=size=320x180:rate=30:duration=${duration}`,
    "-f", "lavfi", "-i", `sine=frequency=997:sample_rate=${audioRate}:duration=${duration}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", String(crf),
    "-g", String(gop), "-keyint_min", String(gop), "-sc_threshold", "0", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", audioBitrate, "-ar", String(audioRate), "-ac", "2",
    "-shortest", "-movflags", "+faststart", filePath,
  ];
  await execFileAsync("ffmpeg", args, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
}

export async function generateG1VideoCodecFixture(filePath, { duration = 3, codec = "av1" }) {
  const videoArgs = codec === "av1"
    ? ["-c:v", "libsvtav1", "-preset", "12", "-crf", "50", "-pix_fmt", "yuv420p", "-g", "30"]
    : ["-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8", "-b:v", "400k", "-pix_fmt", "yuv420p", "-g", "30"];
  const args = [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `testsrc2=size=320x180:rate=30:duration=${duration}`,
    "-f", "lavfi", "-i", `sine=frequency=997:sample_rate=48000:duration=${duration}`,
    ...videoArgs,
    "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2",
    "-shortest", "-movflags", "+faststart", filePath,
  ];
  await execFileAsync("ffmpeg", args, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
}

export async function generateToneFixture(filePath, { duration = 4, frequency = 440, sampleRate = 48000, width = 320, height = 180, frameRate = 30 }) {
  const args = [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `testsrc2=size=${width}x${height}:rate=${frameRate}:duration=${duration}`,
    "-f", "lavfi", "-i", `sine=frequency=${frequency}:sample_rate=${sampleRate}:duration=${duration}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23",
    "-g", "30", "-keyint_min", "30", "-sc_threshold", "0", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k", "-ar", String(sampleRate), "-ac", "2",
    "-shortest", "-movflags", "+faststart", filePath,
  ];
  await execFileAsync("ffmpeg", args, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
}

export async function generateSilentVideoFixture(filePath, { duration = 4, width = 320, height = 180, frameRate = 30 }) {
  const args = [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `testsrc2=size=${width}x${height}:rate=${frameRate}:duration=${duration}`,
    "-an",
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23",
    "-g", "30", "-keyint_min", "30", "-sc_threshold", "0", "-pix_fmt", "yuv420p",
    "-movflags", "+faststart", filePath,
  ];
  await execFileAsync("ffmpeg", args, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
}

export async function generateHevcFixture(filePath, { duration = 2, width = 320, height = 180, frameRate = 30, x265Params = "log-level=error", withAudio = false }) {
  const audioInput = withAudio
    ? ["-f", "lavfi", "-i", `sine=frequency=997:sample_rate=48000:duration=${duration}`]
    : [];
  const audioCodec = withAudio
    ? ["-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2", "-shortest"]
    : ["-an"];
  const args = [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `testsrc2=size=${width}x${height}:rate=${frameRate}:duration=${duration}`,
    ...audioInput,
    "-c:v", "libx265", "-preset", "ultrafast", "-crf", "30",
    "-x265-params", x265Params,
    "-pix_fmt", "yuv420p", "-tag:v", "hvc1",
    ...audioCodec,
    "-movflags", "+faststart", filePath,
  ];
  await execFileAsync("ffmpeg", args, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
}

export async function generateBFrameFixture(filePath, { duration = 4, width = 320, height = 180, frameRate = 30 }) {
  const args = [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `testsrc2=size=${width}x${height}:rate=${frameRate}:duration=${duration}`,
    "-f", "lavfi", "-i", `sine=frequency=997:sample_rate=48000:duration=${duration}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23", "-bf", "2",
    "-g", "30", "-keyint_min", "30", "-sc_threshold", "0", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
    "-shortest", "-movflags", "+faststart", filePath,
  ];
  await execFileAsync("ffmpeg", args, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
}

export async function generateBFrameFlashBeepFixture(filePath, { duration = 8, width = 320, height = 180, frameRate = 30 }) {
  const args = [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `color=c=black:s=${width}x${height}:r=${frameRate}:d=${duration},geq=lum='if(eq(mod(N,${frameRate}),0)*gt(N,0),235,16)':cb=128:cr=128`,
    "-f", "lavfi", "-i", `aevalsrc='if(gte(t,1)*lt(mod(t,1),0.033333),0.8*sin(2*PI*1000*t),0)':s=48000:c=stereo:d=${duration}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "18", "-bf", "2",
    "-g", String(frameRate), "-keyint_min", String(frameRate), "-sc_threshold", "0", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
    "-shortest", "-movflags", "+faststart", filePath,
  ];
  await execFileAsync("ffmpeg", args, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
}

export async function generateVfrFrozenBeepFixture(filePath, { duration = 8, width = 320, height = 180, frameRate = 30, bFrames = 0 }) {
  const args = [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `testsrc2=size=${width}x${height}:rate=${frameRate}:duration=${duration}`,
    "-f", "lavfi", "-i", `aevalsrc='if(lt(mod(t,1),0.12),0.5*sin(2*PI*1000*t),0)':s=48000:c=stereo:d=${duration}`,
    "-vf", "select=not(gt(t\\,2.01)*lt(t\\,4.99))",
    "-fps_mode", "vfr",
    "-c:v", "libx264", "-preset", bFrames > 0 ? "veryfast" : "ultrafast", "-crf", "23", "-bf", String(bFrames),
    "-g", String(frameRate), "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
    "-movflags", "+faststart", filePath,
  ];
  await execFileAsync("ffmpeg", args, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
}

export async function generateSolidLongerAudioFixture(filePath, { videoDuration = 4.0, audioDuration = 4.01, luma = 38 }) {
  const args = [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `color=c=black:s=320x180:r=30:d=${videoDuration},geq=lum='${luma}':cb=128:cr=128`,
    "-f", "lavfi", "-i", `sine=frequency=997:sample_rate=48000:duration=${audioDuration}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23",
    "-g", "30", "-keyint_min", "30", "-sc_threshold", "0", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
    "-movflags", "+faststart", filePath,
  ];
  await execFileAsync("ffmpeg", args, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
}
