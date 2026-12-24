import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import puppeteer from "puppeteer-core";
import { createServer } from "vite";
import { createTempOutputDir } from "./helpers/temp-output.mjs";

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(new URL("..", import.meta.url).pathname);
const tempOutput = createTempOutputDir({
  explicitPath: argumentValue("--output-dir"),
  cliFlag: "--output-dir",
  prefix: "worklazy-video-segments-smoke-",
});
const outputDirectory = tempOutput.path;
const fixturePath = path.join(outputDirectory, "segment-fixture-640x360-8s.mp4");
const auditFixtureDirectory = path.join(outputDirectory, "audit-fixtures");
const auditFixtures = {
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
const captureDirectoryArgument = argumentValue("--capture-dir");
const captureDirectory = captureDirectoryArgument ? path.resolve(captureDirectoryArgument) : undefined;
const chromePath = process.env.CHROME_PATH || "/usr/bin/google-chrome";
const DURATION_SECONDS = 8;
const WIDTH = 640;
const HEIGHT = 360;
const FRAME_RATE = 30;
const PAGE_TIMEOUT_MS = 600_000;
const FFMPEG_TIMEOUT_MS = 300_000;
const FIXTURE_ARGUMENTS = [
  "-hide_banner", "-loglevel", "error", "-y",
  "-f", "lavfi", "-i", `testsrc2=size=${WIDTH}x${HEIGHT}:rate=${FRAME_RATE}:duration=${DURATION_SECONDS}`,
  "-f", "lavfi", "-i", `sine=frequency=997:sample_rate=48000:duration=${DURATION_SECONDS}`,
  "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23",
  "-g", "30", "-keyint_min", "30", "-sc_threshold", "0", "-pix_fmt", "yuv420p",
  "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
  "-shortest", "-movflags", "+faststart", fixturePath,
];

const summary = {
  fixture: {},
  auditFixtures: {},
  scenarios: {},
  probe: {},
  audit: {},
  environment: {},
  pageErrors: [],
  consoleErrors: [],
};

let server;
let browser;
let page;
let cdp;
let baseUrl;
try {
  await fs.mkdir(outputDirectory, { recursive: true });
  await execFileAsync("ffmpeg", FIXTURE_ARGUMENTS, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
  summary.fixture = {
    path: fixturePath,
    bytes: (await fs.stat(fixturePath)).size,
    width: WIDTH,
    height: HEIGHT,
    frameRate: FRAME_RATE,
    durationSeconds: DURATION_SECONDS,
    baselineVolumeDb: await measureAudioDb(fixturePath, 0, 2),
    baselineBrightnessYAvg: await measureYAvg(fixturePath, 0.5, 1),
    generationCommand: ["ffmpeg", ...FIXTURE_ARGUMENTS],
  };

  await fs.mkdir(auditFixtureDirectory, { recursive: true });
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
  for (const [key, filePath] of Object.entries(auditFixtures)) {
    summary.auditFixtures[key] = {
      path: filePath,
      bytes: (await fs.stat(filePath)).size,
      durationSeconds: Number((await ffprobeDuration(filePath)).toFixed(3)),
    };
  }

  server = await createServer({
    root: projectRoot,
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0 },
    plugins: [{
      name: "video-studio-segments-smoke-harness",
      resolveId(id) {
        if (id === "/__virtual-video-studio-ui-harness.tsx" || id === "\0video-studio-ui-harness") {
          return "/__virtual-video-studio-ui-harness.tsx";
        }
        return null;
      },
      load(id) {
        if (id === "/__virtual-video-studio-ui-harness.tsx") return uiHarnessModuleSource();
        return null;
      },
      configureServer(viteServer) {
        viteServer.middlewares.use(async (request, response, next) => {
          try {
            if (request.url?.startsWith("/__video-studio-segments-smoke")) {
              response.setHeader("Content-Type", "text/html; charset=utf-8");
              response.end(harnessHtml());
              return;
            }
            if (request.url?.startsWith("/__video-studio-ui")) {
              const html = `<!doctype html>
<meta charset="utf-8">
<link rel="icon" href="data:,">
<div id="root"></div>
<script type="module" src="/__virtual-video-studio-ui-harness.tsx"></script>`;
              const transformed = await viteServer.transformIndexHtml(request.url, html);
              response.setHeader("Content-Type", "text/html; charset=utf-8");
              response.end(transformed);
              return;
            }
            next();
          } catch (error) {
            next(error);
          }
        });
      },
    }],
  });
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Vite did not bind a TCP port");
  baseUrl = `http://127.0.0.1:${address.port}`;
  browser = await puppeteer.launch({
    executablePath: chromePath,
    headless: true,
    protocolTimeout: PAGE_TIMEOUT_MS + 60_000,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--autoplay-policy=no-user-gesture-required"],
  });
  summary.environment.browser = await executableVersion(chromePath);
  page = await browser.newPage();
  page.setDefaultTimeout(PAGE_TIMEOUT_MS);
  page.on("pageerror", (error) => summary.pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") summary.consoleErrors.push(message.text());
  });
  cdp = await page.createCDPSession();
  await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: outputDirectory, eventsEnabled: true });

  await page.goto(`${baseUrl}/__video-studio-segments-smoke`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => typeof window.__videoSegmentsSmoke?.runScenario === "function");
  const fixtureInput = await page.$("#fixture");
  if (!fixtureInput) throw new Error("Fixture file input is unavailable");
  await fixtureInput.uploadFile(fixturePath);

  const isolated = await page.evaluate(() => window.crossOriginIsolated);
  assert.equal(isolated, false, "This smoke test must run in a non-cross-origin-isolated browser context");
  summary.environment.crossOriginIsolated = isolated;

  // Scenario 1 — 3 segments both x remove (Ripple Cut).
  const s1 = await runBrowserScenario("scenario1");
  await downloadScenarioOutput("scenario1", s1.outputFileName);
  const s1Path = path.join(outputDirectory, s1.outputFileName);
  const s1Probe = await ffprobeFile(s1Path);
  const s1Video = streamOfType(s1Probe, "video");
  const s1Audio = streamOfType(s1Probe, "audio");
  const s1VideoPackets = packetsOfStream(s1Probe, s1Video.index);
  const s1AudioPackets = packetsOfStream(s1Probe, s1Audio.index);
  const s1Sync = syncMetrics(s1VideoPackets, s1AudioPackets, Number(s1Audio.sample_rate));
  assert.ok(["webcodecs", "hybrid"].includes(s1.route), `scenario1 route was ${s1.route} (${s1.reasonCode})`);
  assert.equal(s1Video.codec_name, "h264");
  assert.equal(s1Audio.codec_name, "aac");
  assert.ok(Math.abs(s1Sync.deltaStartSeconds) <= 0.05, `scenario1 deltaStart=${s1Sync.deltaStartSeconds}`);
  assert.ok(
    Math.abs(s1Sync.driftSeconds) <= s1Sync.driftLimitSeconds + 1e-6,
    `scenario1 drift=${s1Sync.driftSeconds} limit=${s1Sync.driftLimitSeconds}`,
  );
  assert.ok(monotonicDts(s1VideoPackets), "scenario1 video DTS is not monotonic");
  assert.ok(monotonicDts(s1AudioPackets), "scenario1 audio DTS is not monotonic");
  const s1Duration = Number(s1Probe.format.duration);
  assert.ok(Math.abs(s1Duration - 5.0) <= 0.15, `scenario1 duration=${s1Duration}`);
  const s1Decode = await fullDecodeCheck(s1Path);
  assert.equal(s1Decode.exitCode, 0, `scenario1 full decode failed: ${s1Decode.stderr}`);
  summary.scenarios.scenario1 = {
    route: s1.route,
    reasonCode: s1.reasonCode,
    plannedStreamingRoute: s1.plannedStreamingRoute,
    ranges: s1.ranges,
    outputFileName: s1.outputFileName,
    outputBytes: s1.outputSize,
    elapsedMs: s1.elapsedMs,
    durationSeconds: s1Duration,
    deltaStartSeconds: s1Sync.deltaStartSeconds,
    driftSeconds: s1Sync.driftSeconds,
    driftLimitSeconds: s1Sync.driftLimitSeconds,
    videoDtsMonotonic: true,
    audioDtsMonotonic: true,
    fullDecodeExitCode: s1Decode.exitCode,
    progressFinal: s1.progressFinal,
  };
  assert.equal(summary.pageErrors.length, 0, `page errors: ${JSON.stringify(summary.pageErrors)}`);
  assert.equal(summary.consoleErrors.length, 0, `console errors: ${JSON.stringify(summary.consoleErrors)}`);

  // Scenario 2 — audio x remove (Mute): lossless video stream copy + masked AAC.
  const s2 = await runBrowserScenario("scenario2");
  await downloadScenarioOutput("scenario2", s2.outputFileName);
  const s2Path = path.join(outputDirectory, s2.outputFileName);
  const s2Probe = await ffprobeFile(s2Path);
  const fixtureProbe = await ffprobeFile(fixturePath);
  const s2Video = streamOfType(s2Probe, "video");
  const fixtureVideo = streamOfType(fixtureProbe, "video");
  const s2VideoPackets = packetsOfStream(s2Probe, s2Video.index);
  const fixtureVideoPackets = packetsOfStream(fixtureProbe, fixtureVideo.index);
  assert.equal(s2.route, "hybrid", `scenario2 route was ${s2.route} (${s2.reasonCode})`);
  assert.equal(s2.reasonCode, "HYBRID_READY");
  assert.equal(s2Video.codec_name, "h264");
  assert.equal(s2VideoPackets.length, fixtureVideoPackets.length, "scenario2 video packet count changed");
  assert.deepEqual(packetSizes(s2VideoPackets), packetSizes(fixtureVideoPackets), "scenario2 video packet sizes changed");
  const s2VideoBytes = packetSizes(s2VideoPackets).reduce((sum, size) => sum + size, 0);
  const fixtureVideoBytes = packetSizes(fixtureVideoPackets).reduce((sum, size) => sum + size, 0);
  assert.equal(s2VideoBytes, fixtureVideoBytes, "scenario2 video packet total changed");
  const s2Duration = Number(s2Probe.format.duration);
  assert.ok(Math.abs(s2Duration - 8.0) <= 0.15, `scenario2 duration=${s2Duration}`);
  const s2MutedDb = await measureAudioDb(s2Path, 2.15, 1.7);
  const s2KeepBeforeDb = await measureAudioDb(s2Path, 0.2, 1.6);
  const s2KeepAfterDb = await measureAudioDb(s2Path, 4.2, 3.3);
  assert.ok(s2MutedDb <= -60, `scenario2 muted region mean_volume=${s2MutedDb} dB`);
  assert.ok(s2KeepBeforeDb > -30, `scenario2 keep-before mean_volume=${s2KeepBeforeDb} dB`);
  assert.ok(s2KeepAfterDb > -30, `scenario2 keep-after mean_volume=${s2KeepAfterDb} dB`);
  summary.scenarios.scenario2 = {
    route: s2.route,
    reasonCode: s2.reasonCode,
    plannedStreamingRoute: s2.plannedStreamingRoute,
    outputFileName: s2.outputFileName,
    outputBytes: s2.outputSize,
    elapsedMs: s2.elapsedMs,
    durationSeconds: s2Duration,
    videoPacketCount: s2VideoPackets.length,
    videoPacketSizesIdentical: true,
    videoPacketBytes: s2VideoBytes,
    mutedMeanVolumeDb: s2MutedDb,
    keepBeforeMeanVolumeDb: s2KeepBeforeDb,
    keepAfterMeanVolumeDb: s2KeepAfterDb,
  };

  // Scenario 3 — video x remove (Blackout): lossless audio copy + blacked-out frames.
  const s3 = await runBrowserScenario("scenario3");
  await downloadScenarioOutput("scenario3", s3.outputFileName);
  const s3Path = path.join(outputDirectory, s3.outputFileName);
  const s3Probe = await ffprobeFile(s3Path);
  const s3Video = streamOfType(s3Probe, "video");
  const s3Audio = streamOfType(s3Probe, "audio");
  const fixtureAudio = streamOfType(fixtureProbe, "audio");
  const s3AudioPackets = packetsOfStream(s3Probe, s3Audio.index);
  const fixtureAudioPackets = packetsOfStream(fixtureProbe, fixtureAudio.index);
  assert.equal(s3Audio.codec_name, "aac");
  assert.equal(fixtureAudio.codec_name, "aac");
  const s3AudioSizes = packetSizes(s3AudioPackets);
  const fixtureAudioSizes = packetSizes(fixtureAudioPackets);
  // AAC fixtures carry one edit-list pre-roll priming packet with a negative pts_time
  // (MP4 edit media_time = 1024 samples = 21.333 ms). It is not presented; the copy path
  // selects presentation samples from decode time 0, so the output must exactly match the
  // original packets after removing only that leading edit-skipped pre-roll packet.
  const leadingEditSkipped = fixtureAudioPackets.filter((packet) => Number(packet.pts_time) < 0);
  assert.ok(leadingEditSkipped.length <= 1, `scenario3 unexpected multiple negative-pts audio packets: ${leadingEditSkipped.length}`);
  const presentedFixtureAudioPackets = fixtureAudioPackets.slice(leadingEditSkipped.length);
  const presentedFixtureAudioSizes = packetSizes(presentedFixtureAudioPackets);
  const s3AudioBytes = s3AudioSizes.reduce((sum, size) => sum + size, 0);
  const presentedFixtureAudioBytes = presentedFixtureAudioSizes.reduce((sum, size) => sum + size, 0);
  assert.equal(s3AudioPackets.length, presentedFixtureAudioPackets.length, "scenario3 presented audio packet count changed");
  assert.equal(s3AudioBytes, presentedFixtureAudioBytes, "scenario3 presented audio packet total bytes changed");
  assert.deepEqual(s3AudioSizes, presentedFixtureAudioSizes, "scenario3 presented audio packet sizes changed");
  const s3Duration = Number(s3Probe.format.duration);
  assert.ok(Math.abs(s3Duration - 8.0) <= 0.15, `scenario3 duration=${s3Duration}`);
  const s3MaskedYAvg = await measureYAvg(s3Path, 2.2, 1.6);
  const s3BeforeYAvg = await measureYAvg(s3Path, 0.5, 1.0);
  const s3AfterYAvg = await measureYAvg(s3Path, 4.5, 2.0);
  assert.ok(s3MaskedYAvg <= 20, `scenario3 masked YAVG=${s3MaskedYAvg}`);
  assert.ok(s3BeforeYAvg >= 45, `scenario3 before YAVG=${s3BeforeYAvg}`);
  assert.ok(s3AfterYAvg >= 45, `scenario3 after YAVG=${s3AfterYAvg}`);
  assert.equal(s3Video.codec_name, "h264");
  summary.scenarios.scenario3 = {
    route: s3.route,
    reasonCode: s3.reasonCode,
    plannedStreamingRoute: s3.plannedStreamingRoute,
    outputFileName: s3.outputFileName,
    outputBytes: s3.outputSize,
    elapsedMs: s3.elapsedMs,
    durationSeconds: s3Duration,
    originalAudioPacketCount: fixtureAudioPackets.length,
    editSkippedPrimingPacketCount: leadingEditSkipped.length,
    editSkippedPrimingPacketPtsTime: leadingEditSkipped[0] ? Number(leadingEditSkipped[0].pts_time) : null,
    editSkippedPrimingPacketBytes: leadingEditSkipped[0] ? Number(leadingEditSkipped[0].size) : 0,
    audioPacketCount: s3AudioPackets.length,
    audioPacketBytes: s3AudioBytes,
    presentedOriginalAudioPacketBytes: presentedFixtureAudioBytes,
    audioPacketSizesIdenticalToPresentedOriginal: true,
    maskedYAvg: s3MaskedYAvg,
    beforeYAvg: s3BeforeYAvg,
    afterYAvg: s3AfterYAvg,
  };

  // Scenario 4 — audio x keep (WAV / MP3) and video x keep (silent MP4).
  const scenario4Results = {};
  for (const [key, expected] of [
    ["scenario4-wav", { extension: ".wav", videoStreams: 0, audioCodec: "pcm_s16le" }],
    ["scenario4-mp3", { extension: ".mp3", videoStreams: 0, audioCodec: "mp3" }],
    ["scenario4-video", { extension: ".mp4", videoStreams: 1, videoCodec: "h264", audioStreams: 0 }],
  ]) {
    const result = await runBrowserScenario(key);
    assert.ok(result.outputFileName.endsWith(expected.extension), `${key} output name ${result.outputFileName}`);
    await downloadScenarioOutput(key, result.outputFileName);
    const outputPath = path.join(outputDirectory, result.outputFileName);
    const probe = await ffprobeFile(outputPath);
    const videos = probe.streams.filter((stream) => stream.codec_type === "video");
    const audios = probe.streams.filter((stream) => stream.codec_type === "audio");
    const duration = Number(probe.format.duration);
    assert.ok(Math.abs(duration - 3.0) <= 0.15, `${key} duration=${duration}`);
    assert.equal(videos.length, expected.videoStreams, `${key} video stream count`);
    if (expected.audioCodec) {
      assert.equal(audios.length, 1, `${key} audio stream count`);
      assert.equal(audios[0].codec_name, expected.audioCodec, `${key} audio codec`);
    }
    if (expected.videoCodec) assert.equal(videos[0].codec_name, expected.videoCodec, `${key} video codec`);
    if (expected.audioStreams !== undefined) assert.equal(audios.length, expected.audioStreams, `${key} audio stream count`);
    scenario4Results[key] = {
      route: result.route,
      reasonCode: result.reasonCode,
      outputFileName: result.outputFileName,
      outputBytes: result.outputSize,
      elapsedMs: result.elapsedMs,
      durationSeconds: duration,
      videoStreams: videos.length,
      videoCodec: videos[0]?.codec_name,
      audioStreams: audios.length,
      audioCodec: audios[0]?.codec_name,
    };
  }
  summary.scenarios.scenario4 = scenario4Results;

  // Scenario 5 — lightweight MP4 probe metadata + keyframes.
  const metadata = await page.evaluate(() => window.__videoSegmentsSmoke.runScenario("probe"));
  assert.ok(Math.abs(Number(metadata.frameRate) - 30) <= 0.5, `probe frameRate=${metadata.frameRate}`);
  assert.ok(Array.isArray(metadata.keyframes), "probe keyframes missing");
  assert.ok(metadata.keyframes.length >= 8, `probe keyframe count=${metadata.keyframes.length}`);
  assert.ok(metadata.keyframes.every((value, index) => Number.isFinite(value) && (index === 0 || value > metadata.keyframes[index - 1])));
  assert.equal(metadata.width, WIDTH);
  assert.equal(metadata.height, HEIGHT);
  summary.probe = {
    frameRate: metadata.frameRate,
    keyframeCount: metadata.keyframes.length,
    keyframes: metadata.keyframes,
    width: metadata.width,
    height: metadata.height,
    duration: metadata.duration,
    rotation: metadata.rotation,
  };

  // Scenario 5 — real VideoStudioPage UI interactions (mouse + keyboard + responsive).
  summary.ui = {};
  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  await page.goto(`${baseUrl}/__video-studio-ui?lang=ko&theme=light`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#root");
  const uiFileInput = await page.$('input[type="file"]');
  if (!uiFileInput) {
    throw new Error(`UI file input is missing: pageErrors=${JSON.stringify(summary.pageErrors)} consoleErrors=${JSON.stringify(summary.consoleErrors)} html=${(await page.content()).slice(0, 500)}`);
  }
  await uiFileInput.uploadFile(fixturePath);
  await waitForUiFixtureLoaded(page);
  const initialUi = await page.evaluate(() => ({
    focusEditor: Boolean(document.querySelector(".video-focus-editor")),
    previewToggle: Boolean(document.querySelector('[data-testid="video-live-preview-toggle"]')),
    timelineViewport: Boolean(document.querySelector('[data-testid="video-timeline-viewport"]')),
    keyframeCount: document.querySelectorAll('[data-testid="video-timeline-keyframe"]').length,
    segmentCount: document.querySelectorAll('[data-testid="video-timeline-segment"]').length,
    startTime: Number(document.querySelector('[data-testid="video-timeline-handle-start"]')?.getAttribute("aria-valuenow")),
    summaryText: document.querySelector(".video-single-file-summary")?.textContent ?? "",
  }));
  assert.equal(initialUi.focusEditor, true, "focused single-file editor is not rendered");
  assert.equal(initialUi.previewToggle, true, "live preview toggle is missing");
  assert.equal(initialUi.timelineViewport, true, "timeline viewport is missing");
  assert.ok(initialUi.keyframeCount >= 8, `UI keyframe markers=${initialUi.keyframeCount}`);
  assert.equal(initialUi.segmentCount, 1);
  assert.equal(initialUi.startTime, 0);
  assert.ok(initialUi.summaryText.includes("00:08.0"), `UI metadata summary=${initialUi.summaryText}`);

  const dragResult = await dragTimelineStartHandle(page, 0.45);
  assert.ok(dragResult.after > 0.05 && dragResult.after < 0.95, `UI handle drag start=${dragResult.before}->${dragResult.after}`);

  await focusTimelineCard(page);
  await pressCombination(page, ["Shift"], "ArrowRight");
  await waitForPlayhead(page, 1);
  const playheadAfterShiftRight = await readPlayhead(page);
  assert.ok(Math.abs(playheadAfterShiftRight - 1) <= 0.08, `Shift+ArrowRight playhead=${playheadAfterShiftRight}`);

  await page.keyboard.press("s");
  await waitForSegmentCount(page, 2);
  await sleep(120);
  const segmentsAfterSplit = await readTimelineSegments(page);
  assert.equal(segmentsAfterSplit.length, 2);

  // Move playhead one more second so the active split segment can adjust both In and Out.
  await focusTimelineCard(page);
  await pressCombination(page, ["Shift"], "ArrowRight");
  await waitForPlayhead(page, 2);
  await page.keyboard.press("i");
  await sleep(120);
  const segmentsAfterIn = await readTimelineSegments(page);
  assert.ok(
    segmentsAfterIn.length === 2 && segmentsAfterIn[1].start > segmentsAfterSplit[1].start + 0.5,
    `In shortcut did not adjust active start: ${JSON.stringify({ segmentsAfterSplit, segmentsAfterIn })}`,
  );
  await page.keyboard.press("o");
  await sleep(120);
  const segmentsAfterOut = await readTimelineSegments(page);
  assert.ok(
    segmentsAfterOut.length === 2 && segmentsAfterOut[1].end < segmentsAfterIn[1].end - 0.5,
    `Out shortcut did not adjust active end: ${JSON.stringify({ segmentsAfterIn, segmentsAfterOut })}`,
  );

  await page.keyboard.press("Delete");
  await waitForSegmentCount(page, 1);
  const segmentsAfterDelete = await readTimelineSegments(page);
  assert.equal(segmentsAfterDelete.length, 1);
  await sleep(120);

  await focusTimelineCard(page);
  await pressCombination(page, ["Control"], "z");
  await waitForSegmentCount(page, 2);
  const segmentsAfterUndo = await readTimelineSegments(page);
  assert.equal(segmentsAfterUndo.length, 2);
  assert.ok(Math.abs(segmentsAfterUndo[1].start - segmentsAfterOut[1].start) < 0.05, "Undo did not restore the second segment start");
  assert.ok(Math.abs(segmentsAfterUndo[1].end - segmentsAfterOut[1].end) < 0.05, "Undo did not restore the second segment end");

  await focusTimelineCard(page);
  await pressCombination(page, ["Shift"], "ArrowLeft");
  await pressCombination(page, ["Shift"], "ArrowLeft");
  await waitForPlayhead(page, 0);
  const playheadBeforePreview = await readPlayhead(page);
  assert.ok(Math.abs(playheadBeforePreview) <= 0.08, `playhead should return to 0 before preview toggle: ${playheadBeforePreview}`);
  await focusTimelineCard(page);
  await pressCombination(page, ["Shift"], "Space");
  await page.waitForFunction(
    () => document.querySelector('[data-testid="video-live-preview-toggle"]')?.getAttribute("aria-pressed") === "true",
    { timeout: 5000 },
  );
  const previewPressed = await page.evaluate(() => document.querySelector('[data-testid="video-live-preview-toggle"]')?.getAttribute("aria-pressed"));

  summary.ui.interactions = {
    initial: initialUi,
    drag: dragResult,
    playheadAfterShiftRight,
    segmentsAfterSplit,
    segmentsAfterIn,
    segmentsAfterOut,
    segmentsAfterDelete,
    segmentsAfterUndo,
    playheadBeforePreview,
    previewToggleAriaPressed: previewPressed,
  };

  // 390x844 responsive assertions: no horizontal overflow and no nested vertical timeline scrollbar.
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
  await page.waitForFunction(() => window.innerWidth === 390);
  await sleep(150);
  const responsiveMetrics = await page.evaluate(() => {
    const timeline = document.querySelector('[data-testid="video-timeline-viewport"]');
    const timelineStyle = timeline ? getComputedStyle(timeline) : null;
    const internalVerticalScroll = [];
    for (const element of document.querySelectorAll("*")) {
      const style = getComputedStyle(element);
      if (!/^(auto|scroll)$/.test(style.overflowY)) continue;
      if (element.scrollHeight > element.clientHeight + 1) {
        internalVerticalScroll.push(`${element.tagName.toLowerCase()}:${element.getAttribute("data-testid") || element.className || "?"}`);
      }
    }
    return {
      innerWidth: window.innerWidth,
      documentScrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      timelineOverflowY: timelineStyle?.overflowY ?? null,
      timelineOverflowX: timelineStyle?.overflowX ?? null,
      internalVerticalScroll,
    };
  });
  assert.ok(
    responsiveMetrics.documentScrollWidth <= responsiveMetrics.innerWidth + 1,
    `390px horizontal overflow: scrollWidth=${responsiveMetrics.documentScrollWidth} innerWidth=${responsiveMetrics.innerWidth}`,
  );
  assert.equal(responsiveMetrics.timelineOverflowY, "hidden");
  assert.equal(
    responsiveMetrics.internalVerticalScroll.length,
    0,
    `nested vertical scroll containers: ${JSON.stringify(responsiveMetrics.internalVerticalScroll)}`,
  );
  summary.ui.responsive = responsiveMetrics;

  if (captureDirectory) {
    await fs.mkdir(captureDirectory, { recursive: true });
    const screenshots = [];
    for (const lang of ["ko", "en"]) {
      for (const theme of ["light", "dark"]) {
        for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
          const capturePage = await browser.newPage();
          capturePage.setDefaultTimeout(PAGE_TIMEOUT_MS);
          capturePage.on("pageerror", (error) => summary.pageErrors.push(`[capture ${lang}-${theme}-${viewport.width}] ${error.message}`));
          capturePage.on("console", (message) => {
            if (message.type() === "error") summary.consoleErrors.push(`[capture ${lang}-${theme}-${viewport.width}] ${message.text()}`);
          });
          try {
            await capturePage.setViewport({ ...viewport, deviceScaleFactor: 1 });
            await capturePage.goto(`${baseUrl}/__video-studio-ui?lang=${lang}&theme=${theme}`, { waitUntil: "domcontentloaded" });
            await capturePage.waitForSelector("#root");
            const captureInput = await capturePage.$('input[type="file"]');
            assert.ok(captureInput, `capture file input missing for ${lang}-${theme}-${viewport.width}`);
            await captureInput.uploadFile(fixturePath);
            await waitForUiFixtureLoaded(capturePage);
            await focusTimelineCard(capturePage);
            await pressCombination(capturePage, ["Shift"], "ArrowRight");
            await waitForPlayhead(capturePage, 1);
            await capturePage.keyboard.press("s");
            await waitForSegmentCount(capturePage, 2);
            await capturePage.evaluate(() => {
              window.scrollTo({ top: 0, behavior: "instant" });
            });
            await sleep(200);
            const captureSegments = await readTimelineSegments(capturePage);
            assert.equal(captureSegments.length, 2, `capture ${lang}-${theme}-${viewport.width} is not in a 2-segment state`);
            const captureThemeState = await capturePage.evaluate(() => ({
              darkClass: document.documentElement.classList.contains("dark"),
              datasetTheme: document.documentElement.dataset.theme,
              storageTheme: window.localStorage.getItem("worklazy-theme"),
              pathnameSearch: window.location.search,
            }));
            assert.equal(captureThemeState.darkClass, theme === "dark");
            assert.equal(captureThemeState.datasetTheme, theme === "dark" ? "dark-coral" : "light-coral");
            assert.equal(captureThemeState.storageTheme, theme === "dark" ? "dark-coral" : "light-coral");
            const fileName = `${lang}-${theme}-${viewport.width}.png`;
            const targetPath = path.join(captureDirectory, fileName);
            await capturePage.screenshot({ path: targetPath, fullPage: true });
            const screenshotBytes = await fs.readFile(targetPath);
            const imageSize = readPngSize(screenshotBytes);
            assert.equal(imageSize.width, viewport.width, `capture ${fileName} width`);
            assert.ok(imageSize.height >= viewport.height, `capture ${fileName} height=${imageSize.height}`);
            screenshots.push({
              fileName,
              path: targetPath,
              bytes: screenshotBytes.byteLength,
              width: imageSize.width,
              height: imageSize.height,
              lang,
              theme,
              viewport,
              segmentCount: captureSegments.length,
            });
          } finally {
            await capturePage.close().catch(() => undefined);
          }
        }
      }
    }
    assert.equal(screenshots.length, 8);
    summary.ui.screenshots = screenshots;
  }

  // Audit conditions 1-8: real VideoStudioPage UI -> export -> downloaded file verification.
  await runAuditScenarios();

  assert.equal(summary.pageErrors.length, 0, `page errors: ${JSON.stringify(summary.pageErrors)}`);
  assert.equal(summary.consoleErrors.length, 0, `console errors: ${JSON.stringify(summary.consoleErrors)}`);
  console.log(JSON.stringify(summary, null, 2));
  console.log("video-studio segments smoke passed.");
} finally {
  await page?.evaluate(() => window.__videoSegmentsSmoke?.cleanup?.()).catch(() => undefined);
  await cdp?.detach().catch(() => undefined);
  await browser?.close().catch(() => undefined);
  await server?.close().catch(() => undefined);
  await tempOutput.cleanup().catch(() => tempOutput.cleanupSync());
}

async function runBrowserScenario(id) {
  const result = await page.evaluate((scenarioId) => window.__videoSegmentsSmoke.runScenario(scenarioId), id);
  if (!result || typeof result !== "object") throw new Error(`Browser scenario ${id} returned no result`);
  return result;
}

async function downloadScenarioOutput(id, fileName) {
  await page.evaluate(({ scenarioId, downloadName }) => window.__videoSegmentsSmoke.download(scenarioId, downloadName), {
    scenarioId: id,
    downloadName: fileName,
  });
  const destination = path.join(outputDirectory, fileName);
  const deadline = Date.now() + 120_000;
  let prior = -1;
  let stable = 0;
  while (Date.now() < deadline) {
    const size = await fs.stat(destination).then((stat) => stat.size, () => -1);
    stable = size > 0 && size === prior ? stable + 1 : 0;
    if (stable >= 3) return;
    prior = size;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out downloading ${fileName}`);
}

async function ffprobeFile(filePath) {
  const { stdout } = await execFileAsync("ffprobe", [
    "-v", "error",
    "-show_format", "-show_streams", "-show_packets",
    "-show_entries", "stream=index,codec_type,codec_name,width,height,r_frame_rate,sample_rate,duration:format=duration:packet=stream_index,pts_time,dts_time,duration_time,size,flags",
    "-of", "json", filePath,
  ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 128 * 1024 * 1024 });
  return JSON.parse(stdout);
}

function streamOfType(probe, codecType) {
  const stream = probe.streams.find((candidate) => candidate.codec_type === codecType);
  if (!stream) throw new Error(`Missing ${codecType} stream`);
  return stream;
}

function packetsOfStream(probe, streamIndex) {
  return probe.packets.filter((packet) => Number(packet.stream_index) === Number(streamIndex));
}

function packetSizes(packets) {
  return packets.map((packet) => Number(packet.size));
}

function syncMetrics(videoPackets, audioPackets, sampleRate) {
  if (!videoPackets.length || !audioPackets.length || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new Error("Incomplete packet data");
  }
  const firstVideo = videoPackets[0];
  const firstAudio = audioPackets[0];
  const lastVideo = videoPackets.at(-1);
  const lastAudio = audioPackets.at(-1);
  const deltaStartSeconds = Number(firstAudio.pts_time) - Number(firstVideo.pts_time);
  const deltaEndSeconds = Number(lastAudio.pts_time) + Number(lastAudio.duration_time)
    - Number(lastVideo.pts_time) - Number(lastVideo.duration_time);
  return {
    deltaStartSeconds,
    deltaEndSeconds,
    driftSeconds: deltaEndSeconds - deltaStartSeconds,
    driftLimitSeconds: 1024 / sampleRate,
  };
}

function monotonicDts(packets) {
  return packets.every((packet, index) => {
    const current = Number(packet.dts_time);
    if (!Number.isFinite(current)) return false;
    if (index === 0) return true;
    const previous = Number(packets[index - 1].dts_time);
    return current >= previous;
  });
}

async function fullDecodeCheck(filePath) {
  try {
    const { stderr } = await execFileAsync("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-i", filePath, "-f", "null", "-",
    ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
    return { exitCode: 0, stderr };
  } catch (error) {
    return { exitCode: error.code ?? 1, stderr: String(error.stderr || error.message) };
  }
}

async function measureTimelineAudioDb(filePath, startSeconds, durationSeconds) {
  const { stderr } = await execFileAsync("ffmpeg", [
    "-hide_banner", "-nostats", "-loglevel", "info",
    "-i", filePath,
    "-vn",
    "-af", `aresample=48000:async=1:first_pts=0,apad=whole_dur=${(startSeconds + durationSeconds + 0.5).toFixed(3)},atrim=start=${startSeconds.toFixed(3)}:duration=${durationSeconds.toFixed(3)},volumedetect`,
    "-f", "null", "-",
  ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
  const match = stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
  if (!match) throw new Error(`timeline volumedetect mean_volume missing for ${filePath}`);
  return Number(match[1]);
}

async function measureAudioDb(filePath, startSeconds, durationSeconds) {
  const { stderr } = await execFileAsync("ffmpeg", [
    "-hide_banner", "-nostats", "-loglevel", "info",
    "-ss", startSeconds.toFixed(3), "-t", durationSeconds.toFixed(3), "-i", filePath,
    "-vn", "-af", "volumedetect", "-f", "null", "-",
  ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
  const match = stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
  if (!match) throw new Error(`volumedetect mean_volume missing for ${filePath}`);
  return Number(match[1]);
}

async function measureYAvg(filePath, startSeconds, durationSeconds) {
  const { stdout, stderr } = await execFileAsync("ffmpeg", [
    "-hide_banner", "-nostats", "-loglevel", "error",
    "-ss", startSeconds.toFixed(3), "-t", durationSeconds.toFixed(3), "-i", filePath,
    "-an", "-vf", "signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-", "-f", "null", "-",
  ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
  const values = [...`${stdout}\n${stderr}`.matchAll(/lavfi\.signalstats\.YAVG=(\d+(?:\.\d+)?)/g)].map((match) => Number(match[1]));
  if (!values.length) throw new Error(`signalstats YAVG missing for ${filePath}`);
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

async function measureFrameYAvgs(filePath, startSeconds, endSeconds) {
  const { stdout, stderr } = await execFileAsync("ffmpeg", [
    "-hide_banner", "-nostats", "-loglevel", "error",
    "-i", filePath,
    "-an",
    "-vf", `trim=start=${startSeconds.toFixed(6)}:end=${endSeconds.toFixed(6)},signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-`,
    "-f", "null", "-",
  ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
  const values = [...`${stdout}\n${stderr}`.matchAll(/lavfi\.signalstats\.YAVG=(\d+(?:\.\d+)?)/g)].map((match) => Number(match[1]));
  if (!values.length) throw new Error(`frame signalstats YAVG missing for ${filePath} [${startSeconds}, ${endSeconds}]`);
  return values;
}

async function measureAllFrameYAvgs(filePath) {
  const { stdout, stderr } = await execFileAsync("ffmpeg", [
    "-hide_banner", "-nostats", "-loglevel", "error",
    "-i", filePath,
    "-an",
    "-vf", "signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-",
    "-f", "null", "-",
  ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
  const values = [...`${stdout}\n${stderr}`.matchAll(/lavfi\.signalstats\.YAVG=(\d+(?:\.\d+)?)/g)].map((match) => Number(match[1]));
  if (!values.length) throw new Error(`all-frame signalstats YAVG missing for ${filePath}`);
  return values;
}

async function measureRawDecodedAudio(filePath) {
  const sampleRate = 48_000;
  const { stdout: packetJson } = await execFileAsync("ffprobe", [
    "-v", "error", "-select_streams", "a:0",
    "-show_packets", "-show_entries", "packet=pts_time,dts_time,duration_time",
    "-of", "json", filePath,
  ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
  const packets = JSON.parse(packetJson).packets ?? [];
  let closePackets = 0;
  for (let index = 1; index < packets.length; index += 1) {
    const prev = Number(packets[index - 1].pts_time);
    const curr = Number(packets[index].pts_time);
    if (Number.isFinite(prev) && Number.isFinite(curr) && curr - prev < 0.005) {
      closePackets += 1;
    }
  }
  // Decode every audio packet sequentially to raw PCM (without timeline async dropping/resampling).
  const { stdout: pcmBuf } = await execFileAsync("ffmpeg", [
    "-hide_banner", "-nostats", "-loglevel", "error",
    "-i", filePath,
    "-vn", "-ac", "1", "-ar", String(sampleRate),
    "-f", "f32le", "-acodec", "pcm_f32le", "pipe:1",
  ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, encoding: "buffer" });
  const samples = new Float32Array(pcmBuf.buffer, pcmBuf.byteOffset, Math.floor(pcmBuf.byteLength / 4));
  let maxAbs = 0;
  let activeWindows = 0;
  const windowSize = 480; // 10ms at 48kHz
  for (let offset = 0; offset < samples.length; offset += windowSize) {
    let windowMax = 0;
    const end = Math.min(samples.length, offset + windowSize);
    for (let index = offset; index < end; index += 1) {
      const value = Math.abs(samples[index]);
      if (value > windowMax) windowMax = value;
      if (value > maxAbs) maxAbs = value;
    }
    if (windowMax > 0.02) activeWindows += 1;
  }
  return {
    packetCount: packets.length,
    closePackets,
    decodedDurationSeconds: Number((samples.length / sampleRate).toFixed(3)),
    maxAbs: Number(maxAbs.toFixed(6)),
    activeSeconds: Number((activeWindows * 0.01).toFixed(3)),
  };
}

async function measureToneOnsetSeconds(filePath, searchStartSeconds, searchDurationSeconds, threshold = 0.05) {
  const sampleRate = 48_000;
  const { stdout } = await execFileAsync("ffmpeg", [
    "-hide_banner", "-nostats", "-loglevel", "error",
    "-i", filePath,
    "-vn",
    "-af", `aresample=${sampleRate}:async=1:first_pts=0,atrim=start=${searchStartSeconds.toFixed(6)}:duration=${searchDurationSeconds.toFixed(6)}`,
    "-ac", "1", "-ar", String(sampleRate), "-f", "f32le", "pipe:1",
  ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, encoding: "buffer" });
  const samples = new Float32Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.byteLength / 4));
  const windowSize = 96; // 2ms RMS window at 48kHz
  for (let offset = 0; offset + windowSize <= samples.length; offset += 24) {
    let sumSq = 0;
    for (let index = 0; index < windowSize; index += 1) {
      const value = samples[offset + index];
      sumSq += value * value;
    }
    if (Math.sqrt(sumSq / windowSize) >= threshold) {
      return searchStartSeconds + offset / sampleRate;
    }
  }
  throw new Error(`No tone onset detected in ${filePath} [${searchStartSeconds}, ${searchStartSeconds + searchDurationSeconds}]`);
}

function uiHarnessModuleSource() {
  return `
import i18n from "/src/i18n/config.ts";
import "/src/styles/tailwind.css";
import "/src/styles/global.css";
import "/src/styles/worklazy-theme.css";
import React from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { VideoStudioPage } from "/src/features/video-studio/VideoStudioPage.tsx";

const params = new URLSearchParams(window.location.search);
const lang = params.get("lang") === "en" ? "en" : "ko";
const theme = params.get("theme") === "dark" ? "dark" : "light";
const resolvedTheme = theme === "dark" ? "dark-coral" : "light-coral";
document.documentElement.classList.toggle("dark", theme === "dark");
document.documentElement.dataset.theme = resolvedTheme;
window.localStorage.setItem("worklazy-theme", resolvedTheme);
const renderApp = () => {
  createRoot(document.getElementById("root")).render(
    <MemoryRouter initialEntries={["/" + lang + "/tools/video-studio"]}>
      <Routes>
        <Route path="/:lang/tools/video-studio" element={<VideoStudioPage />} />
      </Routes>
    </MemoryRouter>
  );
};
i18n.changeLanguage(lang).catch(() => undefined).then(renderApp);
`;
}

async function waitForUiFixtureLoaded(targetPage) {
  try {
    await targetPage.waitForFunction(() => {
      const summary = document.querySelector(".video-single-file-summary");
      const summaryText = summary?.textContent ?? "";
      return Boolean(document.querySelector(".video-focus-editor"))
        && Boolean(document.querySelector('[data-testid="video-live-preview-toggle"]'))
        && Boolean(document.querySelector('[data-testid="video-timeline-viewport"]'))
        && summaryText.includes("00:08.0")
        && document.querySelectorAll('[data-testid="video-timeline-keyframe"]').length >= 8;
    }, { timeout: 60_000 });
  } catch (error) {
    const state = await targetPage.evaluate(() => ({
      url: window.location.href,
      rootChildren: document.getElementById("root")?.childElementCount,
      bodyText: document.body.innerText.slice(0, 600),
      summaryText: document.querySelector(".video-single-file-summary")?.textContent ?? null,
      focusEditor: Boolean(document.querySelector(".video-focus-editor")),
      timeline: Boolean(document.querySelector('[data-testid="video-timeline-viewport"]')),
      keyframes: document.querySelectorAll('[data-testid="video-timeline-keyframe"]').length,
      fileInputs: document.querySelectorAll('input[type="file"]').length,
      videos: Array.from(document.querySelectorAll("video")).map((video) => ({ src: video.src.slice(0, 40), readyState: video.readyState, duration: video.duration, error: video.error?.message })),
    })).catch((evaluationError) => ({ evaluationError: String(evaluationError) }));
    throw new Error(`UI fixture did not become ready: ${JSON.stringify(state)}`);
  }
}

async function focusTimelineCard(targetPage) {
  const focused = await targetPage.evaluate(() => {
    const viewport = document.querySelector('[data-testid="video-timeline-viewport"]');
    const card = viewport?.closest('[tabindex="0"]');
    if (!card) return false;
    card.focus({ preventScroll: true });
    return document.activeElement === card;
  });
  assert.equal(focused, true, "timeline card could not be focused");
}

async function dragTimelineStartHandle(targetPage, seconds) {
  const before = await targetPage.evaluate(() => Number(
    document.querySelector('[data-testid="video-timeline-handle-start"]')?.getAttribute("aria-valuenow"),
  ));
  await targetPage.evaluate(() => {
    const handle = document.querySelector('[data-testid="video-timeline-handle-start"]');
    if (!handle) return;
    const rect = handle.getBoundingClientRect();
    window.scrollTo({ top: Math.max(0, window.scrollY + rect.top - window.innerHeight / 2), behavior: "instant" });
  });
  await sleep(120);
  const metrics = await targetPage.evaluate(() => {
    const handle = document.querySelector('[data-testid="video-timeline-handle-start"]');
    const viewport = document.querySelector('[data-testid="video-timeline-viewport"]');
    if (!handle || !viewport) return null;
    const handleRect = handle.getBoundingClientRect();
    const viewportRect = viewport.getBoundingClientRect();
    return {
      handleX: handleRect.left + Math.min(handleRect.width / 2, 22),
      handleY: handleRect.top + handleRect.height / 2,
      pixelsPerSecond: viewportRect.width / 8,
    };
  });
  if (!metrics) throw new Error("Timeline start handle is unavailable");
  const deltaX = Math.max(20, metrics.pixelsPerSecond * seconds);
  await targetPage.mouse.move(metrics.handleX, metrics.handleY);
  await sleep(30);
  await targetPage.mouse.down();
  await sleep(30);
  const moveSteps = 12;
  for (let step = 1; step <= moveSteps; step += 1) {
    await targetPage.mouse.move(metrics.handleX + (deltaX * step) / moveSteps, metrics.handleY);
    await sleep(16);
  }
  await targetPage.mouse.up();
  await sleep(200);
  try {
    await targetPage.waitForFunction((initial) => {
      const value = Number(document.querySelector('[data-testid="video-timeline-handle-start"]')?.getAttribute("aria-valuenow"));
      return Number.isFinite(value) && value > initial + 0.05;
    }, { timeout: 5000 }, before);
  } catch (error) {
    const diagnostic = await targetPage.evaluate(({ x, y }) => {
      const hit = document.elementFromPoint(x, y);
      return {
        hitTestId: hit?.closest("[data-testid]")?.getAttribute("data-testid") ?? null,
        hitTag: hit?.tagName ?? null,
        startValue: document.querySelector('[data-testid="video-timeline-handle-start"]')?.getAttribute("aria-valuenow"),
        segments: document.querySelectorAll('[data-testid="video-timeline-segment"]').length,
        viewport: { width: window.innerWidth, height: window.innerHeight, scrollY: window.scrollY },
      };
    }, { x: metrics.handleX, y: metrics.handleY });
    throw new Error(`Handle drag did not change start: metrics=${JSON.stringify(metrics)} diagnostic=${JSON.stringify(diagnostic)}`);
  }
  const after = await targetPage.evaluate(() => Number(
    document.querySelector('[data-testid="video-timeline-handle-start"]')?.getAttribute("aria-valuenow"),
  ));
  return { before, after };
}

async function pressCombination(targetPage, modifiers, key) {
  for (const modifier of modifiers) await targetPage.keyboard.down(modifier);
  try {
    await targetPage.keyboard.press(key);
  } finally {
    for (const modifier of [...modifiers].reverse()) await targetPage.keyboard.up(modifier);
  }
}

async function waitForPlayhead(targetPage, expected) {
  await targetPage.waitForFunction((value) => {
    const playhead = document.querySelector('[data-testid="video-timeline-playhead"]');
    if (!playhead) return false;
    const current = Number(playhead.getAttribute("aria-valuenow"));
    return Number.isFinite(current) && Math.abs(current - value) <= 0.08;
  }, { timeout: 5000 }, expected);
}

async function readPlayhead(targetPage) {
  return Number(await targetPage.$eval(
    '[data-testid="video-timeline-playhead"]',
    (element) => element.getAttribute("aria-valuenow"),
  ));
}

async function waitForSegmentCount(targetPage, count) {
  await targetPage.waitForFunction((expected) => (
    document.querySelectorAll('[data-testid="video-timeline-segment"]').length === expected
  ), { timeout: 5000 }, count);
}

async function readTimelineSegments(targetPage) {
  return await targetPage.evaluate(() => Array.from(document.querySelectorAll('[data-testid="video-timeline-segment"]')).map((segment) => ({
    start: Number(segment.querySelector('[data-testid="video-timeline-handle-start"]')?.getAttribute("aria-valuenow")),
    end: Number(segment.querySelector('[data-testid="video-timeline-handle-end"]')?.getAttribute("aria-valuenow")),
    active: segment.hasAttribute("data-active"),
  })));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readPngSize(bytes) {
  if (bytes.length < 24 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) {
    throw new Error("Expected a PNG screenshot");
  }
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
  };
}

function harnessHtml() {
  return `<!doctype html>
<meta charset="utf-8">
<link rel="icon" href="data:,">
<input id="fixture" type="file">
<script type="module">
  import { preflightVideoProcessingRoutes, runVideoProcessingTask } from "/src/features/video-studio/videoProcessingClient.ts";
  import { resolveEffectiveEditRanges } from "/src/features/video-studio/videoRanges.ts";
  import {
    createVideoResultStorageSession,
    releaseVideoResultStorageSession,
    resolveVideoResultFile,
  } from "/src/features/video-studio/videoResultStorage.ts";
  import { probeVideoMetadata } from "/src/features/video-studio/videoWorkerClient.ts";

  const DURATION = ${DURATION_SECONDS};
  const WIDTH = ${WIDTH};
  const HEIGHT = ${HEIGHT};
  const FRAME_RATE = ${FRAME_RATE};
  const outputs = new Map();

  function encodeTask(overrides) {
    return {
      kind: "encode",
      container: "mp4",
      codec: "h264",
      resolution: "source",
      aspect: "source",
      crf: 23,
      bitrate: "smart-standard",
      audioMode: "encode",
      audioBitrate: "192k",
      audioSampleRate: 48000,
      rotation: 0,
      flipHorizontal: false,
      ...overrides,
    };
  }

  function descriptor(baseInput, start, end) {
    return { ...baseInput, start, end };
  }

  async function runJob(id, jobDefinition) {
    const file = document.querySelector("#fixture").files[0];
    if (!(file instanceof File) || !file.size) throw new Error("Fixture file is missing");
    const baseInput = {
      fileName: file.name,
      file,
      fileSize: file.size,
      duration: DURATION,
      width: WIDTH,
      height: HEIGHT,
      frameRate: FRAME_RATE,
      start: 0,
      end: DURATION,
    };
    const built = jobDefinition(baseInput);
    const session = await createVideoResultStorageSession();
    if (session.mode !== "opfs") throw new Error("OPFS result storage is unavailable");
    try {
      const job = {
        name: id,
        mode: built.mode,
        inputs: built.inputs,
        ...(built.forceReencode ? { forceReencode: true } : {}),
      };
      const request = { mode: "batch", jobs: [job], task: built.task, resultStorage: session };
      const preflight = await preflightVideoProcessingRoutes(request);
      const jobRoute = preflight.jobs[0];
      const progress = [];
      let output;
      const startedAt = performance.now();
      const result = await runVideoProcessingTask(
        request,
        (value) => { progress.push(value); },
        (value) => { output = value; },
        undefined,
        "en",
        preflight,
      );
      const elapsedMs = performance.now() - startedAt;
      if (!output) throw new Error("No video output was produced");
      const resultFile = await resolveVideoResultFile(output);
      const bytes = await resultFile.arrayBuffer();
      const copy = new File([bytes], resultFile.name || output.fileName, { type: resultFile.type || output.mimeType });
      const url = URL.createObjectURL(copy);
      outputs.set(id, url);
      return {
        route: jobRoute.decision.route,
        reasonCode: jobRoute.decision.reasonCode,
        plannedStreamingRoute: jobRoute.decision.plannedStreamingRoute,
        outputFileName: output.fileName,
        outputSize: copy.size,
        elapsedMs,
        outputCount: result.outputCount,
        progressFinal: progress.at(-1),
        progressMonotonic: progress.every((value, index) => index === 0 || value >= progress[index - 1]),
        ...(built.extraResult ? built.extraResult() : {}),
      };
    } finally {
      await releaseVideoResultStorageSession(session).catch(() => undefined);
    }
  }

  window.__videoSegmentsSmoke = {
    async runScenario(id) {
      if (id === "probe") {
        const file = document.querySelector("#fixture").files[0];
        return await probeVideoMetadata(file, undefined, "en");
      }
      if (id === "scenario1") {
        return await runJob(id, (baseInput) => {
          const effective = resolveEffectiveEditRanges(
            [{ start: 1, end: 2 }, { start: 3.5, end: 4.5 }, { start: 6, end: 7 }],
            DURATION,
            "remove",
            "both",
          );
          if (effective.blocked || effective.kind !== "cut") throw new Error("Ripple cut ranges are blocked");
          return {
            mode: "concat",
            forceReencode: true,
            inputs: effective.ranges.map((range) => descriptor(baseInput, range.start, range.end)),
            task: encodeTask({ bitrate: "smart-standard", audioMode: "encode", audioBitrate: "192k", audioSampleRate: 48000 }),
            extraResult: () => ({ ranges: effective.ranges }),
          };
        });
      }
      if (id === "scenario2") {
        return await runJob(id, (baseInput) => ({
          mode: "individual",
          inputs: [descriptor(baseInput, 0, DURATION)],
          task: encodeTask({
            bitrate: "copy",
            audioMode: "encode",
            audioBitrate: "192k",
            audioSampleRate: 48000,
            audioMaskRanges: [{ start: 2, end: 4 }],
            audioMaskStyle: "mute",
          }),
        }));
      }
      if (id === "scenario3") {
        return await runJob(id, (baseInput) => ({
          mode: "individual",
          inputs: [descriptor(baseInput, 0, DURATION)],
          task: encodeTask({
            bitrate: "smart-standard",
            audioMode: "copy",
            videoMaskRanges: [{ start: 2, end: 4 }],
            videoMaskStyle: "blackout",
          }),
        }));
      }
      if (id === "scenario4-wav" || id === "scenario4-mp3") {
        const format = id === "scenario4-wav" ? "wav" : "mp3";
        return await runJob(id, (baseInput) => ({
          mode: "concat",
          inputs: [descriptor(baseInput, 1, 2.5), descriptor(baseInput, 4, 5.5)],
          task: { kind: "audio", format, bitrate: "192k", sampleRate: 48000 },
        }));
      }
      if (id === "scenario4-video") {
        return await runJob(id, (baseInput) => ({
          mode: "concat",
          inputs: [descriptor(baseInput, 1, 2.5), descriptor(baseInput, 4, 5.5)],
          task: encodeTask({ bitrate: "smart-standard", audioMode: "remove", audioBitrate: "192k", audioSampleRate: 48000 }),
        }));
      }
      throw new Error("Unknown scenario: " + id);
    },
    download(id, name) {
      const url = outputs.get(id);
      if (!url) throw new Error("Missing output URL for " + id);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = name;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
    },
    cleanup() {
      for (const url of outputs.values()) URL.revokeObjectURL(url);
      outputs.clear();
    },
  };
</script>`;
}

function argumentValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function executableVersion(executable) {
  return (await execFileAsync(executable, ["--version"])).stdout.trim();
}

async function measureToneFrequencyHz(filePath, startSeconds, durationSeconds) {
  const sampleRate = 48_000;
  const { stdout } = await execFileAsync("ffmpeg", [
    "-hide_banner", "-nostats", "-loglevel", "error",
    "-ss", startSeconds.toFixed(3), "-t", durationSeconds.toFixed(3),
    "-i", filePath,
    "-vn", "-ac", "1", "-ar", String(sampleRate), "-f", "f32le", "pipe:1",
  ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, encoding: "buffer" });
  const samples = new Float32Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.byteLength / 4));
  if (samples.length < sampleRate * 0.5) throw new Error(`Not enough decoded audio to measure tone in ${filePath}`);
  let firstCrossing = -1;
  let lastCrossing = -1;
  let crossings = 0;
  for (let index = 1; index < samples.length; index += 1) {
    if (samples[index - 1] <= 0 && samples[index] > 0) {
      const fraction = samples[index] === samples[index - 1]
        ? 0
        : -samples[index - 1] / (samples[index] - samples[index - 1]);
      const time = (index - 1 + fraction) / sampleRate;
      if (firstCrossing < 0) firstCrossing = time;
      if (lastCrossing >= 0) crossings += 1;
      lastCrossing = time;
    }
  }
  if (crossings < 1 || lastCrossing <= firstCrossing) throw new Error(`No tone frequency detected in ${filePath}`);
  return crossings / (lastCrossing - firstCrossing);
}

async function generateSimpleFixture(filePath, { duration, width = 320, height = 180, frameRate = 30 }) {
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

async function generateDelayedAudioFixture(filePath) {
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

async function generateShortAudioFixture(filePath, { videoDuration = 8, audioDuration = 7.5 }) {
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

async function generateTwoToneFixture(filePath, { duration = 8 }) {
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

async function generateSteppedBrightnessFixture(filePath, { duration = 6, audioDelaySeconds = 0 }) {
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

async function generateLongerAudioFixture(filePath, { videoDuration = 4.0, audioDuration = 4.01 }) {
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

async function generateLong441kToneFixture(filePath, { duration = 150 }) {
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

async function generateLongGopDeletedToneFixture(filePath, { duration = 8, audioDelaySeconds = 0 }) {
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

async function generateF2SceneSwitchFixture(filePath, { frameRate = 30, switchFrame = 61, endFrame = 92, duration = 5 }) {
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

async function generateG1H264Fixture(filePath, { duration = 4, crf = 23, gop = 30, audioBitrate = "192k", audioRate = 48000 }) {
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

async function generateG1VideoCodecFixture(filePath, { duration = 3, codec = "av1" }) {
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

async function generateToneFixture(filePath, { duration = 4, frequency = 440, sampleRate = 48000, width = 320, height = 180, frameRate = 30 }) {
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

async function generateSilentVideoFixture(filePath, { duration = 4, width = 320, height = 180, frameRate = 30 }) {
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

async function generateHevcFixture(filePath, { duration = 2, width = 320, height = 180, frameRate = 30, x265Params = "log-level=error", withAudio = false }) {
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

async function generateBFrameFixture(filePath, { duration = 4, width = 320, height = 180, frameRate = 30 }) {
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

async function generateBFrameFlashBeepFixture(filePath, { duration = 8, width = 320, height = 180, frameRate = 30 }) {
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

async function generateVfrFrozenBeepFixture(filePath, { duration = 8, width = 320, height = 180, frameRate = 30, bFrames = 0 }) {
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

async function measureFlashBeepSync(filePath) {
  const { stdout: vOut, stderr: vErr } = await execFileAsync("ffmpeg", [
    "-hide_banner", "-nostats", "-loglevel", "error",
    "-i", filePath, "-an",
    "-vf", "signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-",
    "-f", "null", "-",
  ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
  const flashes = [];
  let lastPts = null;
  for (const line of `${vOut}\n${vErr}`.split(/\r?\n/)) {
    const ptsMatch = /pts_time:(-?\d+(?:\.\d+)?)/.exec(line);
    if (ptsMatch) lastPts = Number(ptsMatch[1]);
    const yMatch = /lavfi\.signalstats\.YAVG=(\d+(?:\.\d+)?)/.exec(line);
    if (yMatch && lastPts !== null) {
      if (Number(yMatch[1]) > 120) flashes.push(lastPts);
      lastPts = null;
    }
  }
  const sampleRate = 48_000;
  const { stdout: pcmBuf } = await execFileAsync("ffmpeg", [
    "-hide_banner", "-nostats", "-loglevel", "error",
    "-i", filePath, "-vn",
    "-af", `aresample=${sampleRate}:async=1:first_pts=0`,
    "-ac", "1", "-ar", String(sampleRate), "-f", "f32le", "pipe:1",
  ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, encoding: "buffer" });
  const samples = new Float32Array(pcmBuf.buffer, pcmBuf.byteOffset, Math.floor(pcmBuf.byteLength / 4));
  const beeps = [];
  const win = 96;
  let inBeep = false;
  let weightedSum = 0;
  let energySum = 0;
  for (let i = 0; i + win <= samples.length; i += 24) {
    let energy = 0;
    for (let j = 0; j < win; j += 1) energy += samples[i + j] * samples[i + j];
    const rms = Math.sqrt(energy / win);
    const t = (i + win / 2) / sampleRate;
    if (rms > 0.12) {
      if (!inBeep) {
        inBeep = true;
        weightedSum = 0;
        energySum = 0;
      }
      weightedSum += t * energy;
      energySum += energy;
    } else if (inBeep) {
      inBeep = false;
      beeps.push(weightedSum / energySum);
    }
  }
  if (inBeep && energySum > 0) beeps.push(weightedSum / energySum);
  const deltasMs = [];
  for (const beepCenter of beeps) {
    let bestFlashCenter = null;
    let bestDiff = Number.POSITIVE_INFINITY;
    for (const flashPts of flashes) {
      const flashCenter = flashPts + 1 / 60;
      const diff = Math.abs(beepCenter - flashCenter);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestFlashCenter = flashCenter;
      }
    }
    if (bestFlashCenter !== null && bestDiff < 0.35) {
      deltasMs.push(Number(((beepCenter - bestFlashCenter) * 1000).toFixed(1)));
    }
  }
  const maxAbsDeltaMs = deltasMs.length ? Math.max(...deltasMs.map(Math.abs)) : Number.POSITIVE_INFINITY;
  return { flashCount: flashes.length, beepCount: beeps.length, deltasMs, maxAbsDeltaMs };
}

async function generateSolidLongerAudioFixture(filePath, { videoDuration = 4.0, audioDuration = 4.01, luma = 38 }) {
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

async function ffprobeStreamStartTimes(filePath) {
  const { stdout } = await execFileAsync("ffprobe", [
    "-v", "error", "-show_entries", "stream=codec_type,start_time",
    "-of", "json", filePath,
  ], { timeout: FFMPEG_TIMEOUT_MS });
  const streams = JSON.parse(stdout).streams ?? [];
  const video = streams.find((stream) => stream.codec_type === "video");
  const audio = streams.find((stream) => stream.codec_type === "audio");
  if (!video || !audio) throw new Error(`Missing video or audio stream in ${filePath}`);
  return { video: Number(video.start_time), audio: Number(audio.start_time) };
}

async function ffprobeDuration(filePath) {
  const { stdout } = await execFileAsync("ffprobe", [
    "-v", "error", "-show_entries", "format=duration",
    "-of", "default=nokey=1:noprint_wrappers=1", filePath,
  ], { timeout: FFMPEG_TIMEOUT_MS });
  return Number(stdout.trim());
}

async function openAuditPage() {
  const auditPage = await browser.newPage();
  auditPage.setDefaultTimeout(PAGE_TIMEOUT_MS);
  await auditPage.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  auditPage.on("pageerror", (error) => summary.pageErrors.push(`[audit] ${error.message}`));
  auditPage.on("console", (message) => {
    if (message.type() === "error") summary.consoleErrors.push(`[audit] ${message.text()}`);
  });
  const client = await auditPage.createCDPSession();
  await client.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: outputDirectory, eventsEnabled: true });
  await auditPage.goto(`${baseUrl}/__video-studio-ui?lang=ko&theme=light`, { waitUntil: "domcontentloaded" });
  await auditPage.waitForSelector("#root");
  await auditPage.waitForSelector('input[type="file"]');
  const isolated = await auditPage.evaluate(() => window.crossOriginIsolated);
  assert.equal(isolated, false, "Audit UI must run in a non-cross-origin-isolated context");
  return auditPage;
}

async function withAuditPage(fn) {
  const auditPage = await openAuditPage();
  try {
    return await fn(auditPage);
  } finally {
    await auditPage.close().catch(() => undefined);
  }
}

async function runAuditScenario(name, fn) {
  summary.audit[name] = await withAuditPage(fn);
}

async function uploadAuditFiles(auditPage, filePaths, expectedCount) {
  const input = await auditPage.waitForSelector('input[type="file"]');
  await input.uploadFile(...filePaths);
  try {
    await auditPage.waitForFunction((expected) => {
      const button = document.querySelector('[data-testid="video-output-actions"] button');
      if (!button || button.disabled) return false;
      if (expected === 1) {
        return Boolean(document.querySelector(".video-focus-editor"))
          && Boolean(document.querySelector('[data-testid="video-timeline-viewport"]'))
          && Boolean(document.querySelector(".video-single-file-summary")?.textContent?.trim());
      }
      const lanes = document.querySelectorAll(".video-trim-lane").length;
      const articles = document.querySelectorAll('[data-testid="video-group"] article').length;
      return document.querySelectorAll('[data-testid="video-group"]').length >= 1
        && articles === expected
        && lanes === expected
        && !document.querySelector(".video-trim-loading");
    }, { timeout: 60_000 }, expectedCount);
  } catch (error) {
    const state = await auditPage.evaluate(() => ({
      files: Array.from(document.querySelectorAll('input[type="file"]')).map((element) => element.files?.length ?? 0),
      groups: document.querySelectorAll('[data-testid="video-group"]').length,
      articles: document.querySelectorAll('[data-testid="video-group"] article').length,
      lanes: document.querySelectorAll(".video-trim-lane").length,
      loading: document.querySelectorAll(".video-trim-loading").length,
      buttonDisabled: document.querySelector('[data-testid="video-output-actions"] button')?.disabled,
      bodyText: document.body.innerText.slice(0, 1200),
      videos: Array.from(document.querySelectorAll("video")).map((video) => ({ readyState: video.readyState, duration: video.duration, error: video.error?.message })),
    })).catch((evaluationError) => ({ evaluationError: String(evaluationError) }));
    throw new Error(`Audit UI did not become ready: ${JSON.stringify(state)}`);
  }
}

async function clickElement(auditPage, selector, index = 0) {
  await auditPage.waitForSelector(selector, { timeout: 15_000 });
  const handles = await auditPage.$$(selector);
  const handle = handles[index];
  if (!handle) throw new Error(`Missing UI element ${selector}[${index}]`);
  await handle.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
  await sleep(40);
  await handle.click();
  await sleep(60);
}

async function clickButtonByText(auditPage, containerSelector, text) {
  await auditPage.waitForFunction(({ selector, needle }) => {
    const container = document.querySelector(selector);
    if (!container) return false;
    return Array.from(container.querySelectorAll("button")).some((button) => (button.textContent ?? "").includes(needle));
  }, { timeout: 10_000 }, { selector: containerSelector, needle: text });
  const buttons = await auditPage.$$(`${containerSelector} button`);
  for (const button of buttons) {
    const label = await button.evaluate((element) => element.textContent ?? "");
    if (!label.includes(text)) continue;
    await button.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
    await sleep(30);
    await button.click();
    await sleep(80);
    return;
  }
  throw new Error(`Button containing "${text}" was not found in ${containerSelector}`);
}

async function setAuditEditMode(auditPage, mode) {
  const selector = `[data-testid="video-edit-mode"] [data-value="${mode}"]`;
  await clickElement(auditPage, selector);
  await auditPage.waitForFunction(({ selector: target, expected }) => (
    document.querySelector(target)?.getAttribute("aria-pressed") === expected
  ), { timeout: 5000 }, { selector, expected: "true" });
}

async function setAuditTrackTarget(auditPage, target) {
  const selector = `[data-testid="video-track-target"] [data-value="${target}"]`;
  await clickElement(auditPage, selector);
  await auditPage.waitForFunction(({ selector: targetSelector }) => (
    document.querySelector(targetSelector)?.getAttribute("aria-pressed") === "true"
  ), { timeout: 5000 }, { selector });
}

async function activateAuditCard(auditPage, fileName) {
  await auditPage.waitForFunction((name) => (
    Array.from(document.querySelectorAll('[data-testid="video-group"] article')).some((article) => (article.textContent ?? "").includes(name))
  ), { timeout: 15_000 }, fileName);
  const articles = await auditPage.$$('[data-testid="video-group"] article');
  let target = null;
  for (const article of articles) {
    const text = await article.evaluate((element) => element.textContent ?? "");
    if (text.includes(fileName)) { target = article; break; }
  }
  if (!target) throw new Error(`Card not found for ${fileName}`);
  await target.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
  await sleep(50);
  const footer = await target.$(".video-card-footer strong");
  await (footer ?? target).click();
  await auditPage.waitForFunction((name) => {
    const activeCard = document.querySelector('[data-testid="video-group"] article[data-active]');
    const activeLane = document.querySelector(".video-trim-lane[data-active]");
    return Boolean(activeCard?.textContent?.includes(name)) && Boolean(activeLane?.textContent?.includes(name));
  }, { timeout: 5000 }, fileName);
  await sleep(120);
}

async function seekTimelineByRuler(auditPage, time) {
  const metrics = await auditPage.evaluate((targetTime) => {
    const ruler = document.querySelector('.video-timeline [role="slider"][aria-label="시간 눈금자"]');
    if (!ruler) return null;
    ruler.scrollIntoView({ block: "center", behavior: "instant" });
    const rect = ruler.getBoundingClientRect();
    const max = Number(ruler.getAttribute("aria-valuemax")) || 0;
    if (!(rect.width > 0) || !(max > 0)) return null;
    const ratio = Math.min(1, Math.max(0, targetTime / max));
    return { x: rect.left + Math.min(rect.width - 1, ratio * rect.width), y: rect.top + rect.height / 2 };
  }, time);
  if (!metrics) throw new Error(`Timeline ruler is unavailable for seek ${time}`);
  await auditPage.mouse.click(metrics.x, metrics.y);
  await auditPage.waitForFunction((expected) => {
    const playhead = document.querySelector('[data-testid="video-timeline-playhead"]');
    return playhead && Math.abs(Number(playhead.getAttribute("aria-valuenow")) - expected) <= 0.12;
  }, { timeout: 5000 }, time);
  await sleep(80);
}

async function addTimelineSegment(auditPage) {
  const before = await readTimelineSegments(auditPage);
  await clickElement(auditPage, '[data-testid="video-timeline-add-segment"]');
  await auditPage.waitForFunction((expected) => (
    document.querySelectorAll('[data-testid="video-timeline-segment"]').length === expected
  ), { timeout: 5000 }, before.length + 1);
  await auditPage.waitForFunction(() => (
    document.querySelectorAll(".video-timeline input[type='number']").length >= 2
  ), { timeout: 5000 });
}

async function selectFirstTimelineSegment(auditPage) {
  await auditPage.waitForSelector('.video-timeline button[aria-label^="구간 "][aria-label$=" 선택"]', { timeout: 10_000 });
  const chips = await auditPage.$$('.video-timeline button[aria-label^="구간 "][aria-label$=" 선택"]');
  if (!chips.length) throw new Error("Timeline segment chip is missing");
  await chips[0].evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
  await chips[0].click();
  await auditPage.waitForFunction(() => (
    document.querySelectorAll(".video-timeline input[type='number']").length >= 2
  ), { timeout: 5000 });
  await sleep(60);
}

async function replaceTimelineInputValue(auditPage, inputIndex, text, { pressEnter = true } = {}) {
  const inputs = await auditPage.$$(".video-timeline input[type='number']");
  const input = inputs[inputIndex];
  if (!input) throw new Error(`Timeline number input ${inputIndex} is missing`);
  await input.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
  await input.click();
  await auditPage.keyboard.down("Control");
  await auditPage.keyboard.press("a");
  await auditPage.keyboard.up("Control");
  await auditPage.keyboard.press("Backspace");
  await auditPage.keyboard.type(String(text));
  if (pressEnter) await auditPage.keyboard.press("Enter");
  await sleep(60);
}

async function setTimelineEdge(auditPage, edge, value) {
  await replaceTimelineInputValue(auditPage, edge === "start" ? 0 : 1, value);
  try {
    await auditPage.waitForFunction(({ edge: targetEdge, expected }) => {
      const segment = document.querySelector('[data-testid="video-timeline-segment"][data-active]')
        ?? document.querySelector('[data-testid="video-timeline-segment"]');
      const handle = segment?.querySelector(`[data-testid="video-timeline-handle-${targetEdge}"]`);
      if (!handle) return false;
      return Math.abs(Number(handle.getAttribute("aria-valuenow")) - expected) <= 0.011;
    }, { timeout: 5000 }, { edge, expected: Number(value) });
  } catch (error) {
    const state = await auditPage.evaluate(() => ({
      segments: Array.from(document.querySelectorAll('[data-testid="video-timeline-segment"]')).map((segment) => ({
        active: segment.hasAttribute("data-active"),
        start: segment.querySelector('[data-testid="video-timeline-handle-start"]')?.getAttribute("aria-valuenow"),
        end: segment.querySelector('[data-testid="video-timeline-handle-end"]')?.getAttribute("aria-valuenow"),
      })),
      inputs: Array.from(document.querySelectorAll(".video-timeline input[type='number']")).map((input) => input.value),
    }));
    throw new Error(`setTimelineEdge(${edge}, ${value}) failed: ${JSON.stringify(state)}`);
  }
}

async function setSegmentRange(auditPage, start, end) {
  await setTimelineEdge(auditPage, "end", end);
  await setTimelineEdge(auditPage, "start", start);
}

async function setTrimLaneEnd(auditPage, fileName, value) {
  const lanes = await auditPage.$$(".video-trim-lane");
  let target = null;
  for (const lane of lanes) {
    const text = await lane.evaluate((element) => element.textContent ?? "");
    if (text.includes(fileName)) { target = lane; break; }
  }
  if (!target) throw new Error(`Trim lane not found for ${fileName}`);
  const input = await target.$('[data-trim-boundary="end"] input');
  if (!input) throw new Error(`Trim end input not found for ${fileName}`);
  await input.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
  await input.click();
  await auditPage.keyboard.down("Control");
  await auditPage.keyboard.press("a");
  await auditPage.keyboard.up("Control");
  await auditPage.keyboard.press("Backspace");
  await auditPage.keyboard.type(String(value));
  await auditPage.keyboard.press("Enter");
  await auditPage.waitForFunction(({ name, expected }) => {
    const lane = Array.from(document.querySelectorAll(".video-trim-lane")).find((element) => (element.textContent ?? "").includes(name));
    const endInput = lane?.querySelector('[data-trim-boundary="end"] input');
    return endInput?.value === expected;
  }, { timeout: 5000 }, { name: fileName, expected: Number(value).toFixed(2) });
  await sleep(60);
}

async function clickOutputAndDownload(auditPage, expectedCount) {
  await clickElement(auditPage, '[data-testid="video-output-actions"] button');
  await auditPage.waitForFunction((expected) => {
    const progress = document.querySelector(".ui-operation-progress");
    if (progress?.classList.contains("ui-status-error")) return true;
    if (!progress?.classList.contains("ui-status-success")) return false;
    return document.querySelectorAll('[data-testid="video-result-download"]').length === expected;
  }, { timeout: PAGE_TIMEOUT_MS }, expectedCount);
  const state = await auditPage.evaluate(() => ({
    status: document.querySelector(".ui-operation-progress")?.className ?? "",
    message: document.querySelector(".ui-operation-current-message")?.textContent ?? "",
    links: Array.from(document.querySelectorAll('[data-testid="video-result-download"]')).map((anchor) => anchor.getAttribute("download") ?? ""),
  }));
  if (state.status.includes("ui-status-error")) throw new Error(`Export failed: ${state.message}`);
  assert.equal(state.links.length, expectedCount, `result download count: ${JSON.stringify(state.links)}`);
  const linkHandles = await auditPage.$$('[data-testid="video-result-download"]');
  const results = [];
  for (let index = 0; index < state.links.length; index += 1) {
    const fileName = state.links[index];
    assert.ok(fileName, `result download ${index} has no download filename`);
    const destination = path.join(outputDirectory, fileName);
    await fs.rm(destination, { force: true });
    await linkHandles[index].evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
    await sleep(30);
    await linkHandles[index].click();
    await waitForDownloadedFile(destination);
    results.push({ fileName, path: destination, bytes: (await fs.stat(destination)).size });
  }
  return results;
}

async function waitForDownloadedFile(filePath) {
  const deadline = Date.now() + 120_000;
  let prior = -1;
  let stable = 0;
  while (Date.now() < deadline) {
    const size = await fs.stat(filePath).then((stat) => stat.size, () => -1);
    stable = size > 0 && size === prior ? stable + 1 : 0;
    if (stable >= 3) return;
    prior = size;
    await sleep(250);
  }
  throw new Error(`Timed out downloading ${path.basename(filePath)}`);
}

async function seekAuditPreviewVideo(auditPage, target) {
  const result = await auditPage.evaluate((time) => new Promise((resolve) => {
    const video = document.querySelector(".video-live-preview-player video");
    if (!(video instanceof HTMLVideoElement)) { resolve({ ok: false, reason: "missing-video" }); return; }
    let resolved = false;
    const finish = (reason) => {
      if (resolved) return;
      resolved = true;
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("timeupdate", onTimeUpdate);
      resolve({ ok: true, reason, currentTime: video.currentTime, readyState: video.readyState, videoWidth: video.videoWidth });
    };
    const onSeeked = () => finish("seeked");
    const onTimeUpdate = () => { if (Math.abs(video.currentTime - time) <= 0.35) finish("timeupdate"); };
    video.addEventListener("seeked", onSeeked);
    video.addEventListener("timeupdate", onTimeUpdate);
    video.currentTime = time;
    window.setTimeout(() => finish("timeout"), 3000);
  }), target);
  await sleep(150);
  return result;
}

async function selectHevcCodec(auditPage) {
  await auditPage.waitForFunction(() => {
    const select = Array.from(document.querySelectorAll('[data-testid="video-encoding-settings"] select')).find((element) => element.querySelector('option[value="hevc"]'));
    return select instanceof HTMLSelectElement && !select.disabled;
  }, { timeout: 5000 });
  await auditPage.evaluate(() => {
    const select = Array.from(document.querySelectorAll('[data-testid="video-encoding-settings"] select')).find((element) => element.querySelector('option[value="hevc"]'));
    if (!(select instanceof HTMLSelectElement)) throw new Error("HEVC codec select is missing");
    select.value = "hevc";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await auditPage.waitForFunction(() => {
    const select = Array.from(document.querySelectorAll('[data-testid="video-encoding-settings"] select')).find((element) => element.querySelector('option[value="hevc"]'));
    return select instanceof HTMLSelectElement && select.value === "hevc";
  }, { timeout: 5000 });
  await sleep(100);
}

async function expectBlockedOutput(auditPage, label) {
  await clickElement(auditPage, '[data-testid="video-output-actions"] button');
  await auditPage.waitForFunction(() => Boolean(document.querySelector(".ui-operation-progress.ui-status-error")), { timeout: PAGE_TIMEOUT_MS });
  const state = await auditPage.evaluate(() => ({
    message: document.querySelector(".ui-operation-current-message")?.textContent ?? "",
    status: document.querySelector(".ui-operation-progress")?.className ?? "",
    downloads: document.querySelectorAll('[data-testid="video-result-download"]').length,
  }));
  assert.ok(state.status.includes("ui-status-error"), `${label} status=${state.status}`);
  assert.equal(state.downloads, 0, `${label} unexpectedly produced downloads`);
  return state.message;
}

async function runAuditScenarios() {
  // Condition 1 (B1) — two files with different blackout ranges.
  await runAuditScenario("b1", async (auditPage) => {
    await uploadAuditFiles(auditPage, [auditFixtures.b1a, auditFixtures.b1b], 2);
    await activateAuditCard(auditPage, "b1-a.mp4");
    await setAuditEditMode(auditPage, "remove");
    await setAuditTrackTarget(auditPage, "video");
    await clickButtonByText(auditPage, ".video-edit-mode-controls", "Blackout");
    await addTimelineSegment(auditPage);
    await setSegmentRange(auditPage, 1.5, 2.5);
    await activateAuditCard(auditPage, "b1-b.mp4");
    await setAuditEditMode(auditPage, "remove");
    await setAuditTrackTarget(auditPage, "video");
    await clickButtonByText(auditPage, ".video-edit-mode-controls", "Blackout");
    await addTimelineSegment(auditPage);
    await setSegmentRange(auditPage, 5, 6);
    const downloads = await clickOutputAndDownload(auditPage, 2);
    const fileA = downloads.find((entry) => entry.fileName.includes("b1-a"));
    const fileB = downloads.find((entry) => entry.fileName.includes("b1-b"));
    assert.ok(fileA && fileB, `b1 downloads: ${JSON.stringify(downloads)}`);
    const aMasked = await measureYAvg(fileA.path, 1.7, 0.6);
    const aKept = await measureYAvg(fileA.path, 5.2, 0.6);
    const bKept = await measureYAvg(fileB.path, 1.7, 0.6);
    const bMasked = await measureYAvg(fileB.path, 5.2, 0.6);
    assert.ok(aMasked <= 20, `b1-a masked YAVG=${aMasked}`);
    assert.ok(aKept >= 45, `b1-a kept YAVG=${aKept}`);
    assert.ok(bKept >= 45, `b1-b kept YAVG=${bKept}`);
    assert.ok(bMasked <= 20, `b1-b masked YAVG=${bMasked}`);
    return {
      b1a: { fileName: fileA.fileName, bytes: fileA.bytes, durationSeconds: Number((await ffprobeDuration(fileA.path)).toFixed(3)), maskedYAvg: aMasked, keptYAvg: aKept },
      b1b: { fileName: fileB.fileName, bytes: fileB.bytes, durationSeconds: Number((await ffprobeDuration(fileB.path)).toFixed(3)), keptYAvg: bKept, maskedYAvg: bMasked },
    };
  });

  // Condition 2 (B2) — trim end per file in a multi-file group.
  await runAuditScenario("b2", async (auditPage) => {
    await uploadAuditFiles(auditPage, [auditFixtures.b2a, auditFixtures.b2b], 2);
    await setTrimLaneEnd(auditPage, "b2-a.mp4", 4);
    await setTrimLaneEnd(auditPage, "b2-b.mp4", 5);
    const downloads = await clickOutputAndDownload(auditPage, 2);
    const fileA = downloads.find((entry) => entry.fileName.includes("b2-a"));
    const fileB = downloads.find((entry) => entry.fileName.includes("b2-b"));
    assert.ok(fileA && fileB, `b2 downloads: ${JSON.stringify(downloads)}`);
    const durationA = await ffprobeDuration(fileA.path);
    const durationB = await ffprobeDuration(fileB.path);
    assert.ok(Math.abs(durationA - 4.0) <= 0.15, `b2-a duration=${durationA}`);
    assert.ok(Math.abs(durationB - 5.0) <= 0.15, `b2-b duration=${durationB}`);
    return {
      b2a: { fileName: fileA.fileName, bytes: fileA.bytes, durationSeconds: Number(durationA.toFixed(3)) },
      b2b: { fileName: fileB.fileName, bytes: fileB.bytes, durationSeconds: Number(durationB.toFixed(3)) },
    };
  });

  // Condition 3 (B3) — audio starts 0.578s late; mute 6.5-7.5s without shifting earlier tones.
  await runAuditScenario("b3", async (auditPage) => {
    await uploadAuditFiles(auditPage, [auditFixtures.b3], 1);
    await setAuditEditMode(auditPage, "remove");
    await setAuditTrackTarget(auditPage, "audio");
    await clickButtonByText(auditPage, ".video-edit-mode-controls", "Silence");
    await addTimelineSegment(auditPage);
    await setSegmentRange(auditPage, 6.5, 7.5);
    const downloads = await clickOutputAndDownload(auditPage, 1);
    const output = downloads[0];
    const headSilenceDb = await measureAudioDb(output.path, 0.0, 0.45);
    const preToneSilenceDb = await measureAudioDb(output.path, 0.55, 0.35);
    const earlyToneDb = await measureAudioDb(output.path, 1.05, 0.4);
    const preLateToneSilenceDb = await measureAudioDb(output.path, 6.0, 0.4);
    const mutedRegionDb = await measureAudioDb(output.path, 6.6, 0.8);
    assert.ok(headSilenceDb <= -60, `b3 head silence dB=${headSilenceDb}`);
    assert.ok(preToneSilenceDb <= -60, `b3 0.55-0.90 dB=${preToneSilenceDb}`);
    assert.ok(earlyToneDb > -25, `b3 1.05-1.45 dB=${earlyToneDb}`);
    assert.ok(preLateToneSilenceDb <= -60, `b3 6.0-6.4 dB=${preLateToneSilenceDb}`);
    assert.ok(mutedRegionDb <= -60, `b3 muted region dB=${mutedRegionDb}`);
    return {
      fileName: output.fileName,
      bytes: output.bytes,
      durationSeconds: Number((await ffprobeDuration(output.path)).toFixed(3)),
      headSilenceDb,
      preToneSilenceDb,
      earlyToneDb,
      preLateToneSilenceDb,
      mutedRegionDb,
    };
  });

  // Condition 4 (B4) — 12 kept segments concatenated with default audioMode=copy.
  await runAuditScenario("b4", async (auditPage) => {
    await uploadAuditFiles(auditPage, [auditFixtures.b4], 1);
    const defaultAudioMode = await auditPage.evaluate(() => (
      document.querySelector('.video-audio-settings [data-ui-component="segmented-control"] [data-tg-value="copy"]')?.getAttribute("aria-pressed")
    ));
    assert.equal(defaultAudioMode, "true", "b4 audio mode must default to copy");
    await selectFirstTimelineSegment(auditPage);
    await setSegmentRange(auditPage, 0, 1.25);
    for (let index = 1; index < 12; index += 1) {
      const start = 1.5 * index;
      await seekTimelineByRuler(auditPage, start);
      await addTimelineSegment(auditPage);
      await setSegmentRange(auditPage, start, start + 1.25);
    }
    const segments = await readTimelineSegments(auditPage);
    assert.equal(segments.length, 12, `b4 segment count=${segments.length}`);
    const downloads = await clickOutputAndDownload(auditPage, 1);
    const output = downloads[0];
    const probe = await ffprobeFile(output.path);
    const video = streamOfType(probe, "video");
    const audio = streamOfType(probe, "audio");
    const videoPackets = packetsOfStream(probe, video.index);
    const audioPackets = packetsOfStream(probe, audio.index);
    const sync = syncMetrics(videoPackets, audioPackets, Number(audio.sample_rate));
    assert.ok(Math.abs(sync.driftSeconds) <= 0.021334, `b4 drift=${sync.driftSeconds}`);
    assert.ok(monotonicDts(videoPackets), "b4 video DTS is not monotonic");
    assert.ok(monotonicDts(audioPackets), "b4 audio DTS is not monotonic");
    const decode = await fullDecodeCheck(output.path);
    assert.equal(decode.exitCode, 0, `b4 full decode failed: ${decode.stderr}`);
    return {
      fileName: output.fileName,
      bytes: output.bytes,
      durationSeconds: Number(Number(probe.format.duration).toFixed(3)),
      segmentCount: segments.length,
      audioModeDefault: defaultAudioMode,
      driftSeconds: sync.driftSeconds,
      driftLimitSeconds: sync.driftLimitSeconds,
      videoDtsMonotonic: true,
      audioDtsMonotonic: true,
      fullDecodeExitCode: decode.exitCode,
    };
  });

  // Condition 5 (B5) — switch keep -> remove, undo with Ctrl+Z, export stays at the kept range.
  await runAuditScenario("b5", async (auditPage) => {
    await uploadAuditFiles(auditPage, [auditFixtures.b5], 1);
    await selectFirstTimelineSegment(auditPage);
    await setSegmentRange(auditPage, 2, 4);
    await setAuditEditMode(auditPage, "remove");
    await focusTimelineCard(auditPage);
    await pressCombination(auditPage, ["Control"], "z");
    await auditPage.waitForFunction(() => (
      document.querySelector('[data-testid="video-edit-mode"] [data-value="keep"]')?.getAttribute("aria-pressed") === "true"
      && document.querySelector('[data-testid="video-edit-mode"] [data-value="remove"]')?.getAttribute("aria-pressed") === "false"
    ), { timeout: 5000 });
    const modeAfterUndo = await auditPage.evaluate(() => ({
      keep: document.querySelector('[data-testid="video-edit-mode"] [data-value="keep"]')?.getAttribute("aria-pressed"),
      remove: document.querySelector('[data-testid="video-edit-mode"] [data-value="remove"]')?.getAttribute("aria-pressed"),
    }));
    assert.equal(modeAfterUndo.keep, "true");
    assert.equal(modeAfterUndo.remove, "false");
    const downloads = await clickOutputAndDownload(auditPage, 1);
    const output = downloads[0];
    const duration = await ffprobeDuration(output.path);
    assert.ok(Math.abs(duration - 2.0) <= 0.15, `b5 duration=${duration}`);
    return {
      fileName: output.fileName,
      bytes: output.bytes,
      durationSeconds: Number(duration.toFixed(3)),
      modeAfterUndo,
    };
  });

  // Condition 6 (B6) — freeze preview canvas has non-black pixels.
  await runAuditScenario("b6", async (auditPage) => {
    await uploadAuditFiles(auditPage, [auditFixtures.b6], 1);
    await setAuditEditMode(auditPage, "remove");
    await setAuditTrackTarget(auditPage, "video");
    await clickButtonByText(auditPage, ".video-edit-mode-controls", "Freeze");
    await addTimelineSegment(auditPage);
    await setSegmentRange(auditPage, 1, 4);
    await clickElement(auditPage, '[data-testid="video-live-preview-toggle"]');
    await auditPage.waitForFunction(() => (
      document.querySelector('[data-testid="video-live-preview-toggle"]')?.getAttribute("aria-pressed") === "true"
    ), { timeout: 5000 });
    const seekBefore = await seekAuditPreviewVideo(auditPage, 0.5);
    const seekInside = await seekAuditPreviewVideo(auditPage, 1.94);
    await auditPage.waitForFunction(() => (
      document.querySelector('[data-testid="video-preview-mask-overlay"]')?.getAttribute("data-overlay") === "freeze"
    ), { timeout: 5000 });
    const metrics = await auditPage.evaluate(() => {
      const overlay = document.querySelector('[data-testid="video-preview-mask-overlay"]');
      const canvas = document.querySelector('[data-testid="video-preview-freeze-canvas"]');
      if (!overlay || !(canvas instanceof HTMLCanvasElement)) return null;
      const context = canvas.getContext("2d");
      if (!context || !(canvas.width > 0) || !(canvas.height > 0)) {
        return { overlay: overlay.getAttribute("data-overlay"), badge: overlay.textContent ?? "", canvasHidden: canvas.classList.contains("hidden"), width: canvas.width, height: canvas.height, avgLuma: 0, nonBlackRatio: 0 };
      }
      const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let lumaSum = 0;
      let nonBlack = 0;
      const pixels = canvas.width * canvas.height;
      for (let offset = 0; offset < data.length; offset += 4) {
        const luma = 0.2126 * data[offset] + 0.7152 * data[offset + 1] + 0.0722 * data[offset + 2];
        lumaSum += luma;
        if (luma > 16) nonBlack += 1;
      }
      return {
        overlay: overlay.getAttribute("data-overlay"),
        badge: overlay.textContent ?? "",
        canvasHidden: canvas.classList.contains("hidden"),
        width: canvas.width,
        height: canvas.height,
        avgLuma: lumaSum / pixels,
        nonBlackRatio: nonBlack / pixels,
      };
    });
    assert.ok(metrics, "b6 preview overlay or canvas is missing");
    assert.equal(metrics.overlay, "freeze");
    assert.ok(metrics.badge.includes("정지"), `b6 overlay badge=${metrics.badge}`);
    assert.equal(metrics.canvasHidden, false, "b6 freeze canvas is hidden");
    assert.ok(metrics.width > 0 && metrics.height > 0, `b6 canvas size=${metrics.width}x${metrics.height}`);
    assert.ok(metrics.avgLuma > 25, `b6 avgLuma=${metrics.avgLuma}`);
    assert.ok(metrics.nonBlackRatio > 0.1, `b6 nonBlackRatio=${metrics.nonBlackRatio}`);
    return {
      seekBefore,
      seekInside,
      overlay: metrics.overlay,
      badge: metrics.badge.trim(),
      canvasWidth: metrics.width,
      canvasHeight: metrics.height,
      avgLuma: metrics.avgLuma,
      nonBlackRatio: metrics.nonBlackRatio,
    };
  });

  // Condition 7 (B7) — typing "25" into the end input must not clamp after the first digit.
  await runAuditScenario("b7", async (auditPage) => {
    await uploadAuditFiles(auditPage, [auditFixtures.b7], 1);
    await selectFirstTimelineSegment(auditPage);
    await replaceTimelineInputValue(auditPage, 0, "5");
    await auditPage.waitForFunction(() => {
      const handle = document.querySelector('[data-testid="video-timeline-handle-start"]');
      return handle && Math.abs(Number(handle.getAttribute("aria-valuenow")) - 5) <= 0.011;
    }, { timeout: 5000 });
    const endInputs = await auditPage.$$(".video-timeline input[type='number']");
    const endInput = endInputs[1];
    if (!endInput) throw new Error("b7 end input is missing");
    await endInput.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
    await endInput.click();
    await auditPage.keyboard.down("Control");
    await auditPage.keyboard.press("a");
    await auditPage.keyboard.up("Control");
    await auditPage.keyboard.press("Backspace");
    await auditPage.keyboard.type("2");
    const valueAfterFirstDigit = await endInput.evaluate((element) => element.value);
    assert.equal(valueAfterFirstDigit, "2", `b7 value after typing 2=${valueAfterFirstDigit}`);
    await auditPage.keyboard.type("5");
    await auditPage.keyboard.press("Enter");
    await auditPage.evaluate(() => document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined);
    await auditPage.waitForFunction(() => {
      const inputs = document.querySelectorAll(".video-timeline input[type='number']");
      const handle = document.querySelector('[data-testid="video-timeline-handle-end"]');
      return inputs[1]?.value === "25.00" && handle && Math.abs(Number(handle.getAttribute("aria-valuenow")) - 25) <= 0.011;
    }, { timeout: 5000 });
    const finalState = await auditPage.evaluate(() => ({
      endValue: document.querySelectorAll(".video-timeline input[type='number']")[1]?.value,
      handleEnd: Number(document.querySelector('[data-testid="video-timeline-handle-end"]')?.getAttribute("aria-valuenow")),
      handleStart: Number(document.querySelector('[data-testid="video-timeline-handle-start"]')?.getAttribute("aria-valuenow")),
    }));
    assert.equal(finalState.endValue, "25.00");
    assert.ok(Math.abs(finalState.handleEnd - 25) <= 0.011, `b7 handleEnd=${finalState.handleEnd}`);
    return { valueAfterFirstDigit, ...finalState };
  });

  // Condition 8 — GIF + mask, 0s freeze, MP4 -> WebM mute.
  summary.audit.b8 = {
    gif: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.gifMask], 1);
      await setAuditEditMode(auditPage, "remove");
      await setAuditTrackTarget(auditPage, "video");
      await clickButtonByText(auditPage, ".video-edit-mode-controls", "Blackout");
      await addTimelineSegment(auditPage);
      await setSegmentRange(auditPage, 1, 2);
      await auditPage.select('[data-testid="video-output-format"] select', "gif");
      await sleep(120);
      const downloads = await clickOutputAndDownload(auditPage, 1);
      const output = downloads[0];
      assert.ok(output.fileName.endsWith(".gif"), `b8 gif filename=${output.fileName}`);
      assert.ok(output.bytes > 0, "b8 gif file is empty");
      const maskedYAvg = await measureYAvg(output.path, 1.2, 0.6);
      const beforeYAvg = await measureYAvg(output.path, 0.2, 0.6);
      assert.ok(maskedYAvg <= 20, `b8 gif masked YAVG=${maskedYAvg}`);
      assert.ok(beforeYAvg >= 45, `b8 gif before YAVG=${beforeYAvg}`);
      return { fileName: output.fileName, bytes: output.bytes, durationSeconds: Number((await ffprobeDuration(output.path)).toFixed(3)), maskedYAvg, beforeYAvg };
    }),
    freeze0: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.freeze0], 1);
      await setAuditEditMode(auditPage, "remove");
      await setAuditTrackTarget(auditPage, "video");
      await clickButtonByText(auditPage, ".video-edit-mode-controls", "Freeze");
      await addTimelineSegment(auditPage);
      await setSegmentRange(auditPage, 0, 1.5);
      const downloads = await clickOutputAndDownload(auditPage, 1);
      const output = downloads[0];
      assert.ok(output.fileName.endsWith(".mp4"), `b8 freeze filename=${output.fileName}`);
      const frozenYAvg = await measureYAvg(output.path, 0.2, 1.1);
      assert.ok(frozenYAvg >= 45, `b8 0s freeze YAVG=${frozenYAvg}`);
      return { fileName: output.fileName, bytes: output.bytes, durationSeconds: Number((await ffprobeDuration(output.path)).toFixed(3)), frozenYAvg };
    }),
    webm: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.webmMask], 1);
      await setAuditEditMode(auditPage, "remove");
      await setAuditTrackTarget(auditPage, "audio");
      await clickButtonByText(auditPage, ".video-edit-mode-controls", "Silence");
      await addTimelineSegment(auditPage);
      await setSegmentRange(auditPage, 0.5, 1.5);
      await auditPage.select('[data-testid="video-output-format"] select', "webm");
      await sleep(120);
      const downloads = await clickOutputAndDownload(auditPage, 1);
      const output = downloads[0];
      assert.ok(output.fileName.endsWith(".webm"), `b8 webm filename=${output.fileName}`);
      const probe = await ffprobeFile(output.path);
      const video = streamOfType(probe, "video");
      const audio = streamOfType(probe, "audio");
      assert.equal(video.codec_name, "vp9", `b8 webm video codec=${video.codec_name}`);
      assert.equal(audio.codec_name, "opus", `b8 webm audio codec=${audio.codec_name}`);
      const mutedDb = await measureAudioDb(output.path, 0.6, 0.8);
      assert.ok(mutedDb <= -60, `b8 webm muted dB=${mutedDb}`);
      return {
        fileName: output.fileName,
        bytes: output.bytes,
        durationSeconds: Number(Number(probe.format.duration).toFixed(3)),
        videoCodec: video.codec_name,
        audioCodec: audio.codec_name,
        mutedDb,
      };
    }),
    webmBlackout: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.webmMask], 1);
      await setAuditEditMode(auditPage, "remove");
      await setAuditTrackTarget(auditPage, "video");
      await clickButtonByText(auditPage, ".video-edit-mode-controls", "Blackout");
      await addTimelineSegment(auditPage);
      await setSegmentRange(auditPage, 0.5, 1.5);
      await auditPage.select('[data-testid="video-output-format"] select', "webm");
      await sleep(120);
      const downloads = await clickOutputAndDownload(auditPage, 1);
      const output = downloads[0];
      assert.ok(output.fileName.endsWith(".webm"), `b8 webm blackout filename=${output.fileName}`);
      const probe = await ffprobeFile(output.path);
      const video = streamOfType(probe, "video");
      const audio = streamOfType(probe, "audio");
      assert.equal(video.codec_name, "vp9", `b8 webm blackout video codec=${video.codec_name}`);
      assert.equal(audio.codec_name, "opus", `b8 webm blackout audio codec=${audio.codec_name}`);
      const maskedYAvg = await measureYAvg(output.path, 0.7, 0.6);
      const beforeYAvg = await measureYAvg(output.path, 0.05, 0.35);
      assert.ok(maskedYAvg <= 20, `b8 webm blackout masked YAVG=${maskedYAvg}`);
      assert.ok(beforeYAvg >= 45, `b8 webm blackout before YAVG=${beforeYAvg}`);
      return {
        fileName: output.fileName,
        bytes: output.bytes,
        durationSeconds: Number(Number(probe.format.duration).toFixed(3)),
        videoCodec: video.codec_name,
        audioCodec: audio.codec_name,
        maskedYAvg,
        beforeYAvg,
      };
    }),
  };

  // Re-audit Condition 1 (D1) — short-audio file (8s video / 7.5s audio) merged with second file trimmed to 4s.
  await runAuditScenario("d1MergeAudioSync", async (auditPage) => {
    await uploadAuditFiles(auditPage, [auditFixtures.d1Short, auditFixtures.d1Trim], 2);
    await clickElement(auditPage, '[data-testid="video-group"] [data-tg-value="concat"]');
    await setTrimLaneEnd(auditPage, "d1-trimmed.mp4", 4);
    await auditPage.select(".video-bitrate-control select", "smart-standard");
    await sleep(80);
    const defaultAudioMode = await auditPage.evaluate(() => (
      document.querySelector('.video-audio-settings [data-ui-component="segmented-control"] [data-tg-value="copy"]')?.getAttribute("aria-pressed")
    ));
    assert.equal(defaultAudioMode, "true", "d1 audio mode must default to copy");
    const downloads = await clickOutputAndDownload(auditPage, 1);
    const output = downloads[0];
    const duration = await ffprobeDuration(output.path);
    assert.ok(Math.abs(duration - 12.0) <= 0.15, `d1 duration=${duration}`);
    const pulledEarlyDb = await measureTimelineAudioDb(output.path, 7.75, 0.2);
    const expectedToneDb = await measureTimelineAudioDb(output.path, 8.35, 0.2);
    const leakedCutToneDb = await measureTimelineAudioDb(output.path, 11.72, 0.25);
    assert.ok(pulledEarlyDb <= -55, `d1 audio pulled early at 7.75-7.95s: ${pulledEarlyDb} dB`);
    assert.ok(expectedToneDb > -25, `d1 second file 0.3s tone missing at 8.35-8.55s: ${expectedToneDb} dB`);
    assert.ok(leakedCutToneDb <= -55, `d1 cut-off 4.3s tone leaked near end: ${leakedCutToneDb} dB`);
    return {
      fileName: output.fileName,
      bytes: output.bytes,
      durationSeconds: Number(duration.toFixed(3)),
      pulledEarlyDb,
      expectedToneDb,
      leakedCutToneDb,
    };
  });

  // Re-audit Condition 2 (D2) — single silent file in a 2-file merge + per-file mixed mask styles.
  summary.audit.d2MergeSilentAndStyles = {
    silentFirst: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.d2a, auditFixtures.d2b], 2);
      await clickElement(auditPage, '[data-testid="video-group"] [data-tg-value="concat"]');
      await activateAuditCard(auditPage, "d2-a.mp4");
      await setAuditEditMode(auditPage, "keep");
      await setAuditTrackTarget(auditPage, "video");
      const downloads = await clickOutputAndDownload(auditPage, 1);
      const output = downloads[0];
      const duration = await ffprobeDuration(output.path);
      assert.ok(Math.abs(duration - 8.0) <= 0.15, `d2 silent merge duration=${duration}`);
      const firstFileDb = await measureTimelineAudioDb(output.path, 0.3, 3.3);
      const secondFileDb = await measureTimelineAudioDb(output.path, 4.3, 3.3);
      assert.ok(firstFileDb <= -60, `d2 first file audio leaked: ${firstFileDb} dB`);
      assert.ok(secondFileDb > -25, `d2 second file audio lost: ${secondFileDb} dB`);
      return {
        fileName: output.fileName,
        bytes: output.bytes,
        durationSeconds: Number(duration.toFixed(3)),
        firstFileDb,
        secondFileDb,
      };
    }),
    mixedMaskStyles: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.d2StyleA, auditFixtures.d2StyleB], 2);
      await clickElement(auditPage, '[data-testid="video-group"] [data-tg-value="concat"]');
      await activateAuditCard(auditPage, "d2-style-a.mp4");
      await setAuditEditMode(auditPage, "remove");
      await setAuditTrackTarget(auditPage, "video");
      await clickButtonByText(auditPage, ".video-edit-mode-controls", "Freeze");
      await addTimelineSegment(auditPage);
      await setSegmentRange(auditPage, 2, 3);
      await activateAuditCard(auditPage, "d2-style-b.mp4");
      await setAuditEditMode(auditPage, "remove");
      await setAuditTrackTarget(auditPage, "video");
      await clickButtonByText(auditPage, ".video-edit-mode-controls", "Blackout");
      await addTimelineSegment(auditPage);
      await setSegmentRange(auditPage, 2, 3);
      const downloads = await clickOutputAndDownload(auditPage, 1);
      const output = downloads[0];
      const file1BeforeY = await measureYAvg(output.path, 1.3, 0.4);
      const file1FrozenY = await measureYAvg(output.path, 2.3, 0.4);
      const file2BlackoutY = await measureYAvg(output.path, 6.3, 0.4);
      assert.ok(Math.abs(file1FrozenY - file1BeforeY) <= 10, `d2 mixed style file 1 freeze Y=${file1FrozenY} vs before Y=${file1BeforeY}`);
      assert.ok(file1FrozenY >= 20 && file1FrozenY <= 58, `d2 mixed style file 1 freeze Y=${file1FrozenY} expected 1s scene (~30-42)`);
      assert.ok(file2BlackoutY <= 12, `d2 mixed style file 2 blackout was overridden: Y=${file2BlackoutY}`);
      return {
        fileName: output.fileName,
        bytes: output.bytes,
        file1BeforeY,
        file1FrozenY,
        file2BlackoutY,
      };
    }),
  };

  // Re-audit Condition 3 (D3) — GIF and FFmpeg-path MP4 (delayed audio) 2-4s freeze shows 1s scene, not 2s scene.
  summary.audit.d3FreezePrevFrame = {
    gif: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.d3SteppedDelayed], 1);
      await setAuditEditMode(auditPage, "remove");
      await setAuditTrackTarget(auditPage, "video");
      await clickButtonByText(auditPage, ".video-edit-mode-controls", "Freeze");
      await addTimelineSegment(auditPage);
      await setSegmentRange(auditPage, 2, 4);
      await auditPage.select('[data-testid="video-output-format"] select', "gif");
      await sleep(80);
      const downloads = await clickOutputAndDownload(auditPage, 1);
      const output = downloads[0];
      assert.ok(output.fileName.endsWith(".gif"), `d3 gif filename=${output.fileName}`);
      const beforeY = await measureYAvg(output.path, 1.3, 0.4);
      const frozenY = await measureYAvg(output.path, 2.3, 1.4);
      const afterY = await measureYAvg(output.path, 4.3, 0.4);
      assert.ok(Math.abs(frozenY - beforeY) <= 10, `d3 gif frozen Y=${frozenY} vs 1s before Y=${beforeY}`);
      assert.ok(frozenY <= 60, `d3 gif frozen Y=${frozenY} showed hidden 2s frame (~95)`);
      assert.ok(afterY >= 165, `d3 gif after Y=${afterY}`);
      return { fileName: output.fileName, bytes: output.bytes, beforeY, frozenY, afterY };
    }),
    ffmpegMp4: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.d3SteppedDelayed], 1);
      await setAuditEditMode(auditPage, "remove");
      await setAuditTrackTarget(auditPage, "video");
      await clickButtonByText(auditPage, ".video-edit-mode-controls", "Freeze");
      await addTimelineSegment(auditPage);
      await setSegmentRange(auditPage, 2, 4);
      const downloads = await clickOutputAndDownload(auditPage, 1);
      const output = downloads[0];
      assert.ok(output.fileName.endsWith(".mp4"), `d3 ffmpeg mp4 filename=${output.fileName}`);
      const beforeY = await measureYAvg(output.path, 1.3, 0.4);
      const frozenY = await measureYAvg(output.path, 2.3, 1.4);
      const afterY = await measureYAvg(output.path, 4.3, 0.4);
      assert.ok(Math.abs(frozenY - beforeY) <= 8, `d3 ffmpeg mp4 frozen Y=${frozenY} vs 1s before Y=${beforeY}`);
      assert.ok(frozenY <= 60, `d3 ffmpeg mp4 frozen Y=${frozenY} showed hidden 2s frame (~95)`);
      assert.ok(afterY >= 165, `d3 ffmpeg mp4 after Y=${afterY}`);
      return { fileName: output.fileName, bytes: output.bytes, beforeY, frozenY, afterY };
    }),
  };

  // §3 #2 WebM regression — simple convert, ripple cut, and delayed-audio mute all succeed with VP9 + Opus.
  summary.audit.webmSimpleAndDelayed = {
    simpleConvert: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.webmMask], 1);
      await auditPage.select('[data-testid="video-output-format"] select', "webm");
      await auditPage.select(".video-bitrate-control select", "smart-standard");
      await sleep(80);
      const downloads = await clickOutputAndDownload(auditPage, 1);
      const output = downloads[0];
      assert.ok(output.fileName.endsWith(".webm"), `webm simple filename=${output.fileName}`);
      const probe = await ffprobeFile(output.path);
      assert.equal(streamOfType(probe, "video").codec_name, "vp9");
      assert.equal(streamOfType(probe, "audio").codec_name, "opus");
      const audioDb = await measureAudioDb(output.path, 0.2, 1.4);
      assert.ok(audioDb > -25, `webm simple audio dB=${audioDb}`);
      return { fileName: output.fileName, bytes: output.bytes, audioDb };
    }),
    rippleCut: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.webmCut], 1);
      await setAuditEditMode(auditPage, "remove");
      await setAuditTrackTarget(auditPage, "both");
      await addTimelineSegment(auditPage);
      await setSegmentRange(auditPage, 1, 2);
      await auditPage.select('[data-testid="video-output-format"] select', "webm");
      await sleep(80);
      const downloads = await clickOutputAndDownload(auditPage, 1);
      const output = downloads[0];
      assert.ok(output.fileName.endsWith(".webm"), `webm cut filename=${output.fileName}`);
      const probe = await ffprobeFile(output.path);
      assert.equal(streamOfType(probe, "video").codec_name, "vp9");
      assert.equal(streamOfType(probe, "audio").codec_name, "opus");
      const duration = Number(probe.format.duration);
      assert.ok(Math.abs(duration - 3.0) <= 0.15, `webm cut duration=${duration}`);
      const audioDb = await measureAudioDb(output.path, 0.2, 2.2);
      assert.ok(audioDb > -25, `webm cut audio dB=${audioDb}`);
      return { fileName: output.fileName, bytes: output.bytes, durationSeconds: Number(duration.toFixed(3)), audioDb };
    }),
    delayedAudioMute: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.b3], 1);
      await setAuditEditMode(auditPage, "remove");
      await setAuditTrackTarget(auditPage, "audio");
      await clickButtonByText(auditPage, ".video-edit-mode-controls", "Silence");
      await addTimelineSegment(auditPage);
      await setSegmentRange(auditPage, 6.5, 7.5);
      await auditPage.select('[data-testid="video-output-format"] select', "webm");
      await sleep(80);
      const downloads = await clickOutputAndDownload(auditPage, 1);
      const output = downloads[0];
      assert.ok(output.fileName.endsWith(".webm"), `webm delayed mute filename=${output.fileName}`);
      const probe = await ffprobeFile(output.path);
      assert.equal(streamOfType(probe, "video").codec_name, "vp9");
      assert.equal(streamOfType(probe, "audio").codec_name, "opus");
      const headSilenceDb = await measureAudioDb(output.path, 0.0, 0.45);
      const earlyToneDb = await measureAudioDb(output.path, 1.05, 0.4);
      const mutedDb = await measureAudioDb(output.path, 6.6, 0.8);
      assert.ok(headSilenceDb <= -60, `webm delayed head silence dB=${headSilenceDb}`);
      assert.ok(earlyToneDb > -25, `webm delayed early tone dB=${earlyToneDb}`);
      assert.ok(mutedDb <= -60, `webm delayed muted region dB=${mutedDb}`);
      return { fileName: output.fileName, bytes: output.bytes, headSilenceDb, earlyToneDb, mutedDb };
    }),
  };

  // DELTA2 Condition 1 (E1) — untrimmed 4.01s lead file + second file freeze & blackout: zero exposed frames.
  summary.audit.e1NonIntegerFrameMerge = {
    freeze: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.e1Lead401, auditFixtures.e1SecondStepped], 2);
      await clickElement(auditPage, '[data-testid="video-group"] [data-tg-value="concat"]');
      await activateAuditCard(auditPage, "e1-second-stepped.mp4");
      await setAuditEditMode(auditPage, "remove");
      await setAuditTrackTarget(auditPage, "video");
      await clickButtonByText(auditPage, ".video-edit-mode-controls", "Freeze");
      await addTimelineSegment(auditPage);
      await setSegmentRange(auditPage, 2, 3);
      const downloads = await clickOutputAndDownload(auditPage, 1);
      const output = downloads[0];
      const beforeY = await measureYAvg(output.path, 5.3, 0.4);
      const frameYs = await measureFrameYAvgs(output.path, 6.0, 6.99);
      const minY = Math.min(...frameYs);
      const maxY = Math.max(...frameYs);
      assert.ok(frameYs.length >= 28, `e1 freeze frame count=${frameYs.length}`);
      assert.ok(maxY <= 58, `e1 freeze exposed hidden 2s frame (~95): maxY=${maxY}, beforeY=${beforeY}, firstFrame=${frameYs[0]}`);
      assert.ok(Math.abs(maxY - beforeY) <= 10 && Math.abs(minY - beforeY) <= 10, `e1 freeze Y range [${minY}, ${maxY}] diverged from prev scene ${beforeY}`);
      return { fileName: output.fileName, bytes: output.bytes, beforeY, frameCount: frameYs.length, firstFrameY: frameYs[0], minY, maxY };
    }),
    blackout: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.e1Lead401, auditFixtures.e1SecondStepped], 2);
      await clickElement(auditPage, '[data-testid="video-group"] [data-tg-value="concat"]');
      await activateAuditCard(auditPage, "e1-second-stepped.mp4");
      await setAuditEditMode(auditPage, "remove");
      await setAuditTrackTarget(auditPage, "video");
      await clickButtonByText(auditPage, ".video-edit-mode-controls", "Blackout");
      await addTimelineSegment(auditPage);
      await setSegmentRange(auditPage, 2, 3);
      const downloads = await clickOutputAndDownload(auditPage, 1);
      const output = downloads[0];
      const frameYs = await measureFrameYAvgs(output.path, 6.0, 6.99);
      const maxY = Math.max(...frameYs);
      const afterY = await measureYAvg(output.path, 7.2, 0.4);
      assert.ok(frameYs.length >= 28, `e1 blackout frame count=${frameYs.length}`);
      assert.ok(frameYs[0] <= 8, `e1 blackout exposed first masked frame: firstFrameY=${frameYs[0]}`);
      assert.ok(maxY <= 8, `e1 blackout exposed masked frame: maxY=${maxY}`);
      assert.ok(afterY >= 120, `e1 blackout did not resume after mask: afterY=${afterY}`);
      return { fileName: output.fileName, bytes: output.bytes, frameCount: frameYs.length, firstFrameY: frameYs[0], maxY, afterY };
    }),
  };

  // DELTA2 Condition 2 (E1) — 12 x 1.25s segments in first file + silent second file: full silence through end, intact first-file tail.
  await runAuditScenario("e1TwelveSegmentsSilentSecond", async (auditPage) => {
    await uploadAuditFiles(auditPage, [auditFixtures.e1TwelveLead, auditFixtures.e1SilentSecond], 2);
    await clickElement(auditPage, '[data-testid="video-group"] [data-tg-value="concat"]');
    await activateAuditCard(auditPage, "e1-twelve-lead.mp4");
    await selectFirstTimelineSegment(auditPage);
    await setSegmentRange(auditPage, 0, 1.25);
    for (let index = 1; index < 12; index += 1) {
      const start = 1.5 * index;
      await seekTimelineByRuler(auditPage, start);
      await addTimelineSegment(auditPage);
      await setSegmentRange(auditPage, start, start + 1.25);
    }
    const leadSegments = await readTimelineSegments(auditPage);
    assert.equal(leadSegments.length, 12, `e1 lead segment count=${leadSegments.length}`);
    await activateAuditCard(auditPage, "e1-silent-second.mp4");
    await setAuditEditMode(auditPage, "keep");
    await setAuditTrackTarget(auditPage, "video");
    const downloads = await clickOutputAndDownload(auditPage, 1);
    const output = downloads[0];
    const duration = await ffprobeDuration(output.path);
    assert.ok(Math.abs(duration - 19.2) <= 0.15, `e1 12seg+silent duration=${duration}`);
    const firstFileTailDb = await measureTimelineAudioDb(output.path, 14.95, 0.2);
    const secondFileBodyDb = await measureTimelineAudioDb(output.path, 15.25, 3.65);
    const secondFileTailDb = await measureTimelineAudioDb(output.path, 18.95, 0.22);
    assert.ok(firstFileTailDb > -25, `e1 first file tail (14.95-15.15s) was erased: ${firstFileTailDb} dB`);
    assert.ok(secondFileBodyDb <= -55, `e1 silent second file body leaked audio: ${secondFileBodyDb} dB`);
    assert.ok(secondFileTailDb <= -55, `e1 silent second file tail (18.95-19.17s) leaked audio: ${secondFileTailDb} dB`);
    return {
      fileName: output.fileName,
      bytes: output.bytes,
      durationSeconds: Number(duration.toFixed(3)),
      firstFileTailDb,
      secondFileBodyDb,
      secondFileTailDb,
    };
  });

  // DELTA2 Condition 3 (E2) — 150s 44.1kHz source -> WebM (48kHz Opus) + late mute: zero cumulative drift and zero residual sound.
  await runAuditScenario("e2Webm441kDrift", async (auditPage) => {
    await uploadAuditFiles(auditPage, [auditFixtures.e2Source441k], 1);
    await setAuditEditMode(auditPage, "remove");
    await setAuditTrackTarget(auditPage, "audio");
    await clickButtonByText(auditPage, ".video-edit-mode-controls", "Silence");
    await addTimelineSegment(auditPage);
    await setSegmentRange(auditPage, 139.95, 140.35);
    await auditPage.select('[data-testid="video-output-format"] select', "webm");
    await sleep(120);
    const downloads = await clickOutputAndDownload(auditPage, 1);
    const output = downloads[0];
    assert.ok(output.fileName.endsWith(".webm"), `e2 webm filename=${output.fileName}`);
    const probe = await ffprobeFile(output.path);
    const video = streamOfType(probe, "video");
    const audio = streamOfType(probe, "audio");
    assert.equal(video.codec_name, "vp9", `e2 webm video codec=${video.codec_name}`);
    assert.equal(audio.codec_name, "opus", `e2 webm audio codec=${audio.codec_name}`);
    const duration = Number(probe.format.duration);
    assert.ok(Math.abs(duration - 150.0) <= 0.3, `e2 webm duration=${duration}`);
    const earlyOnsetSeconds = await measureToneOnsetSeconds(output.path, 14.5, 1.3);
    const lateOnsetSeconds = await measureToneOnsetSeconds(output.path, 134.5, 1.3);
    const earlyOffsetMs = (earlyOnsetSeconds - 15.0) * 1000;
    const lateOffsetMs = (lateOnsetSeconds - 135.0) * 1000;
    const driftMs = Math.abs(lateOffsetMs - earlyOffsetMs);
    const mutedDb = await measureTimelineAudioDb(output.path, 139.98, 0.34);
    const postMuteDb = await measureTimelineAudioDb(output.path, 140.35, 0.15);
    assert.ok(driftMs <= 5, `e2 44.1kHz -> 48kHz WebM drifted ${driftMs.toFixed(2)}ms (early=${earlyOffsetMs.toFixed(2)}ms, late=${lateOffsetMs.toFixed(2)}ms)`);
    assert.ok(mutedDb <= -55, `e2 muted window (139.98-140.32s) leaked audio: ${mutedDb} dB`);
    assert.ok(postMuteDb <= -55, `e2 post-mute window (140.35-140.50s) leaked drifted residual audio: ${postMuteDb} dB`);
    return {
      fileName: output.fileName,
      bytes: output.bytes,
      durationSeconds: Number(duration.toFixed(3)),
      earlyOffsetMs: Number(earlyOffsetMs.toFixed(2)),
      lateOffsetMs: Number(lateOffsetMs.toFixed(2)),
      driftMs: Number(driftMs.toFixed(2)),
      mutedDb,
      postMuteDb,
    };
  });

  // DELTA3 Condition 1 (F1) — long-GOP (-g 240, tone only in deleted 3.2-4.8s) ripple cut 3-5s across MKV, delayed MP4, CRF MP4.
  const verifyF1SilentCutOutput = async (output, label) => {
    const duration = await ffprobeDuration(output.path);
    assert.ok(Math.abs(duration - 6.0) <= 0.15, `${label} duration=${duration} expected ~6.0s`);
    const timelineDb = await measureTimelineAudioDb(output.path, 0, Math.max(0.5, duration - 0.05));
    assert.ok(timelineDb <= -55, `${label} timeline audio leaked: ${timelineDb} dB`);
    const raw = await measureRawDecodedAudio(output.path);
    assert.ok(raw.closePackets <= 2, `${label} overlapping audio packets detected: ${raw.closePackets}`);
    assert.ok(raw.maxAbs < 0.01, `${label} deleted audio leaked into raw decoded PCM: maxAbs=${raw.maxAbs}, activeSeconds=${raw.activeSeconds}`);
    assert.equal(raw.activeSeconds, 0, `${label} raw PCM had active deleted audio: ${raw.activeSeconds}s`);
    const decode = await fullDecodeCheck(output.path);
    assert.equal(decode.exitCode, 0, `${label} full decode failed: ${decode.stderr}`);
    return {
      fileName: output.fileName,
      bytes: output.bytes,
      durationSeconds: Number(duration.toFixed(3)),
      timelineDb,
      ...raw,
    };
  };

  summary.audit.f1RippleCutCompatibility = {
    mkv: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.f1LongGop], 1);
      await setAuditEditMode(auditPage, "remove");
      await setAuditTrackTarget(auditPage, "both");
      await addTimelineSegment(auditPage);
      await setSegmentRange(auditPage, 3, 5);
      await auditPage.select('[data-testid="video-output-format"] select', "mkv");
      await sleep(100);
      const downloads = await clickOutputAndDownload(auditPage, 1);
      assert.ok(downloads[0].fileName.endsWith(".mkv"), `f1 mkv filename=${downloads[0].fileName}`);
      return await verifyF1SilentCutOutput(downloads[0], "f1-mkv");
    }),
    delayedMp4: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.f1LongGopDelayed], 1);
      await setAuditEditMode(auditPage, "remove");
      await setAuditTrackTarget(auditPage, "both");
      await addTimelineSegment(auditPage);
      await setSegmentRange(auditPage, 3, 5);
      const downloads = await clickOutputAndDownload(auditPage, 1);
      assert.ok(downloads[0].fileName.endsWith(".mp4"), `f1 delayed mp4 filename=${downloads[0].fileName}`);
      return await verifyF1SilentCutOutput(downloads[0], "f1-delayed-mp4");
    }),
    crfMp4: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.f1LongGop], 1);
      await setAuditEditMode(auditPage, "remove");
      await setAuditTrackTarget(auditPage, "both");
      await addTimelineSegment(auditPage);
      await setSegmentRange(auditPage, 3, 5);
      await auditPage.select(".video-bitrate-control select", "0");
      await sleep(100);
      const downloads = await clickOutputAndDownload(auditPage, 1);
      assert.ok(downloads[0].fileName.endsWith(".mp4"), `f1 crf mp4 filename=${downloads[0].fileName}`);
      return await verifyF1SilentCutOutput(downloads[0], "f1-crf-mp4");
    }),
  };

  // DELTA3 Condition 2 (F1) — 1.25s x 12 + 4s file MKV merge must be ~19.2s (not 22.3s).
  await runAuditScenario("f1TwelveSegmentsMkvMerge", async (auditPage) => {
    await uploadAuditFiles(auditPage, [auditFixtures.e1TwelveLead, auditFixtures.e1SilentSecond], 2);
    await clickElement(auditPage, '[data-testid="video-group"] [data-tg-value="concat"]');
    await activateAuditCard(auditPage, "e1-twelve-lead.mp4");
    await selectFirstTimelineSegment(auditPage);
    await setSegmentRange(auditPage, 0, 1.25);
    for (let index = 1; index < 12; index += 1) {
      const start = 1.5 * index;
      await seekTimelineByRuler(auditPage, start);
      await addTimelineSegment(auditPage);
      await setSegmentRange(auditPage, start, start + 1.25);
    }
    const leadSegments = await readTimelineSegments(auditPage);
    assert.equal(leadSegments.length, 12, `f1 12seg mkv lead segment count=${leadSegments.length}`);
    await auditPage.select('[data-testid="video-output-format"] select', "mkv");
    await sleep(100);
    const downloads = await clickOutputAndDownload(auditPage, 1);
    const output = downloads[0];
    assert.ok(output.fileName.endsWith(".mkv"), `f1 12seg mkv filename=${output.fileName}`);
    const duration = await ffprobeDuration(output.path);
    assert.ok(Math.abs(duration - 19.2) <= 0.15, `f1 12seg+4s MKV duration=${duration} expected ~19.2s`);
    const decode = await fullDecodeCheck(output.path);
    assert.equal(decode.exitCode, 0, `f1 12seg mkv full decode failed: ${decode.stderr}`);
    return {
      fileName: output.fileName,
      bytes: output.bytes,
      durationSeconds: Number(duration.toFixed(3)),
      fullDecodeExitCode: decode.exitCode,
    };
  });

  // DELTA3 Condition 3 (F2) — blackout mask before fps= resampling: zero exposed frames in single GIF, merged GIF, and 30+24fps MKV.
  const verifyF2ZeroExposedFrames = async (output, label) => {
    const frameYs = await measureAllFrameYAvgs(output.path);
    const exposed = frameYs.filter((value) => value >= 80 && value <= 140);
    const blackCount = frameYs.filter((value) => value <= 18).length;
    const afterCount = frameYs.filter((value) => value >= 155).length;
    assert.equal(exposed.length, 0, `${label}: exposed hidden scene (~109) in ${exposed.length} frame(s): ${exposed.join(", ")}`);
    assert.ok(blackCount >= 5, `${label}: expected blackout frames, got ${blackCount}`);
    assert.ok(afterCount >= 5, `${label}: expected post-mask scene frames, got ${afterCount}`);
    return {
      fileName: output.fileName,
      bytes: output.bytes,
      totalFrames: frameYs.length,
      exposedFrames: exposed.length,
      blackFrames: blackCount,
      afterFrames: afterCount,
    };
  };

  summary.audit.f2MaskBeforeFps = {
    singleGif: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.f2Scene30], 1);
      await setAuditEditMode(auditPage, "remove");
      await setAuditTrackTarget(auditPage, "video");
      await clickButtonByText(auditPage, ".video-edit-mode-controls", "Blackout");
      await addTimelineSegment(auditPage);
      await setSegmentRange(auditPage, 2.03, 3.04);
      await auditPage.select('[data-testid="video-output-format"] select', "gif");
      await sleep(100);
      const downloads = await clickOutputAndDownload(auditPage, 1);
      assert.ok(downloads[0].fileName.endsWith(".gif"), `f2 single gif filename=${downloads[0].fileName}`);
      return await verifyF2ZeroExposedFrames(downloads[0], "f2-single-gif");
    }),
    mergedGif: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.f2Lead401Dark, auditFixtures.f2Scene30], 2);
      await clickElement(auditPage, '[data-testid="video-group"] [data-tg-value="concat"]');
      await activateAuditCard(auditPage, "f2-scene-30.mp4");
      await setAuditEditMode(auditPage, "remove");
      await setAuditTrackTarget(auditPage, "video");
      await clickButtonByText(auditPage, ".video-edit-mode-controls", "Blackout");
      await addTimelineSegment(auditPage);
      await setSegmentRange(auditPage, 2.03, 3.04);
      await auditPage.select('[data-testid="video-output-format"] select', "gif");
      await sleep(100);
      const downloads = await clickOutputAndDownload(auditPage, 1);
      assert.ok(downloads[0].fileName.endsWith(".gif"), `f2 merged gif filename=${downloads[0].fileName}`);
      return await verifyF2ZeroExposedFrames(downloads[0], "f2-merged-gif");
    }),
    mixedFpsMkv: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.f2Scene30, auditFixtures.f2Scene24], 2);
      await clickElement(auditPage, '[data-testid="video-group"] [data-tg-value="concat"]');
      await activateAuditCard(auditPage, "f2-scene-30.mp4");
      await setAuditEditMode(auditPage, "remove");
      await setAuditTrackTarget(auditPage, "video");
      await clickButtonByText(auditPage, ".video-edit-mode-controls", "Blackout");
      await addTimelineSegment(auditPage);
      await setSegmentRange(auditPage, 2.03, 3.04);
      await activateAuditCard(auditPage, "f2-scene-24.mp4");
      await setAuditEditMode(auditPage, "remove");
      await setAuditTrackTarget(auditPage, "video");
      await clickButtonByText(auditPage, ".video-edit-mode-controls", "Blackout");
      await addTimelineSegment(auditPage);
      await setSegmentRange(auditPage, 2.04, 3.04);
      await auditPage.select('[data-testid="video-output-format"] select', "mkv");
      await sleep(100);
      const downloads = await clickOutputAndDownload(auditPage, 1);
      assert.ok(downloads[0].fileName.endsWith(".mkv"), `f2 mixed fps mkv filename=${downloads[0].fileName}`);
      return await verifyF2ZeroExposedFrames(downloads[0], "f2-mixed-fps-mkv");
    }),
  };

  // DELTA4 Condition G1 — one muted input in a default-bitrate merge must keep both files' audio in place
  // for MP4/MKV outputs and AV1/VP9 MP4 inputs (shared PCM intermediate audio + MKV intermediates).
  const verifyG1ConcatAudio = async (output, { label, duration, mutedStart, mutedDuration, keptWindows, expectedVideoCodec }) => {
    const probe = await ffprobeFile(output.path);
    const video = streamOfType(probe, "video");
    const audio = streamOfType(probe, "audio");
    assert.equal(video.codec_name, expectedVideoCodec, `${label} video codec=${video.codec_name}`);
    assert.equal(audio.codec_name, "aac", `${label} audio codec=${audio.codec_name}`);
    const durationSeconds = Number(probe.format.duration);
    assert.ok(Math.abs(durationSeconds - duration) <= 0.15, `${label} duration=${durationSeconds} expected=${duration}`);
    const mutedDb = await measureAudioDb(output.path, mutedStart, mutedDuration);
    assert.ok(mutedDb <= -55, `${label} muted window dB=${mutedDb}`);
    const kept = {};
    for (const [name, start, length] of keptWindows) {
      const db = await measureAudioDb(output.path, start, length);
      assert.ok(db > -30 && db < -10, `${label} ${name} window dB=${db}`);
      kept[name] = db;
    }
    const decode = await fullDecodeCheck(output.path);
    assert.equal(decode.exitCode, 0, `${label} full decode failed: ${decode.stderr}`);
    return {
      fileName: output.fileName,
      bytes: output.bytes,
      durationSeconds: Number(durationSeconds.toFixed(3)),
      videoCodec: video.codec_name,
      audioCodec: audio.codec_name,
      mutedDb,
      kept,
      fullDecodeExitCode: decode.exitCode,
    };
  };
  const g1FirstMuted8 = {
    duration: 8,
    mutedStart: 1.15,
    mutedDuration: 0.7,
    keptWindows: [["firstBefore", 0.15, 0.6], ["firstAfter", 2.3, 1.4], ["secondBody", 4.15, 3.5]],
  };
  const g1SecondMuted8 = {
    duration: 8,
    mutedStart: 5.15,
    mutedDuration: 0.7,
    keptWindows: [["firstBody", 0.15, 3.5], ["secondBefore", 4.15, 0.65], ["secondAfter", 6.3, 1.4]],
  };
  const g1SecondMuted6 = {
    duration: 6,
    mutedStart: 4.15,
    mutedDuration: 0.7,
    keptWindows: [["firstBody", 0.15, 2.7], ["secondBefore", 3.15, 0.65], ["secondAfter", 5.3, 0.55]],
  };
  const g1Cases = {
    h264DifferentSecondMutedMp4: {
      files: [auditFixtures.g1H264A, auditFixtures.g1H264B],
      outputFormat: "mp4",
      muteFile: "g1-h264-b.mp4",
      muteRange: [1, 2],
      verify: { expectedVideoCodec: "h264", ...g1SecondMuted8 },
    },
    h264SameFirstMutedMp4: {
      files: [auditFixtures.g1SameA, auditFixtures.g1SameB],
      outputFormat: "mp4",
      muteFile: "g1-same-a.mp4",
      muteRange: [1, 2],
      verify: { expectedVideoCodec: "h264", ...g1FirstMuted8 },
    },
    h264DifferentSecondMutedMkv: {
      files: [auditFixtures.g1H264A, auditFixtures.g1H264B],
      outputFormat: "mkv",
      muteFile: "g1-h264-b.mp4",
      muteRange: [1, 2],
      verify: { expectedVideoCodec: "h264", ...g1SecondMuted8 },
    },
    h264SameFirstMutedMkv: {
      files: [auditFixtures.g1SameA, auditFixtures.g1SameB],
      outputFormat: "mkv",
      muteFile: "g1-same-a.mp4",
      muteRange: [1, 2],
      verify: { expectedVideoCodec: "h264", ...g1FirstMuted8 },
    },
    av1SecondMutedMp4: {
      files: [auditFixtures.g1Av1A, auditFixtures.g1Av1B],
      outputFormat: "mp4",
      muteFile: "g1-av1-b.mp4",
      muteRange: [1, 2],
      verify: { expectedVideoCodec: "av1", ...g1SecondMuted6 },
    },
    vp9SecondMutedMp4: {
      files: [auditFixtures.g1Vp9A, auditFixtures.g1Vp9B],
      outputFormat: "mp4",
      muteFile: "g1-vp9-b.mp4",
      muteRange: [1, 2],
      verify: { expectedVideoCodec: "vp9", ...g1SecondMuted6 },
    },
  };
  summary.audit.g1PcmConcatAudio = {};
  for (const [key, spec] of Object.entries(g1Cases)) {
    summary.audit.g1PcmConcatAudio[key] = await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, spec.files, 2);
      await clickElement(auditPage, '[data-testid="video-group"] [data-tg-value="concat"]');
      const defaultBitrate = await auditPage.$eval(".video-bitrate-control select", (element) => element.value);
      assert.equal(defaultBitrate, "copy", `${key} default video bitrate=${defaultBitrate}`);
      await activateAuditCard(auditPage, spec.muteFile);
      await setAuditEditMode(auditPage, "remove");
      await setAuditTrackTarget(auditPage, "audio");
      await clickButtonByText(auditPage, ".video-edit-mode-controls", "Silence");
      await addTimelineSegment(auditPage);
      await setSegmentRange(auditPage, spec.muteRange[0], spec.muteRange[1]);
      if (spec.outputFormat !== "mp4") {
        await auditPage.select('[data-testid="video-output-format"] select', spec.outputFormat);
        await sleep(100);
      }
      const downloads = await clickOutputAndDownload(auditPage, 1);
      const output = downloads[0];
      assert.ok(output.fileName.endsWith(`.${spec.outputFormat}`), `${key} filename=${output.fileName}`);
      const verified = await verifyG1ConcatAudio(output, { label: key, ...spec.verify });
      return {
        outputFormat: spec.outputFormat,
        mutedFile: spec.muteFile,
        muteRange: spec.muteRange,
        defaultVideoBitrate: defaultBitrate,
        ...verified,
      };
    });
  }

  // E-A — 48kHz 440Hz + 44.1kHz 880Hz copy merge must normalize audio to 48kHz without pitch corruption.
  const verifyToneConcat = async (output, { label, duration, firstHz, secondHz }) => {
    const probe = await ffprobeFile(output.path);
    const video = streamOfType(probe, "video");
    const audio = streamOfType(probe, "audio");
    assert.equal(video.codec_name, "h264", `${label} video codec=${video.codec_name}`);
    assert.equal(Number(audio.sample_rate), 48000, `${label} audio sample rate=${audio.sample_rate}`);
    const durationSeconds = Number(probe.format.duration);
    assert.ok(Math.abs(durationSeconds - duration) <= 0.2, `${label} duration=${durationSeconds}`);
    const measuredFirst = await measureToneFrequencyHz(output.path, 0.5, 2.5);
    const measuredSecond = await measureToneFrequencyHz(output.path, duration / 2 + 0.5, 2.5);
    assert.ok(Math.abs(measuredFirst - firstHz) <= 12, `${label} first tone=${measuredFirst.toFixed(1)}Hz expected=${firstHz}Hz`);
    assert.ok(Math.abs(measuredSecond - secondHz) <= 15, `${label} second tone=${measuredSecond.toFixed(1)}Hz expected=${secondHz}Hz`);
    return {
      fileName: output.fileName,
      bytes: output.bytes,
      durationSeconds: Number(durationSeconds.toFixed(3)),
      videoCodec: video.codec_name,
      audioCodec: audio.codec_name,
      audioSampleRate: Number(audio.sample_rate),
      firstToneHz: Number(measuredFirst.toFixed(1)),
      secondToneHz: Number(measuredSecond.toFixed(1)),
    };
  };
  summary.audit.eaMixedSampleRateConcat = {
    mkvCopy: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.ea48Tone, auditFixtures.ea44Tone], 2);
      await clickElement(auditPage, '[data-testid="video-group"] [data-tg-value="concat"]');
      await auditPage.select('[data-testid="video-output-format"] select', "mkv");
      await sleep(100);
      const downloads = await clickOutputAndDownload(auditPage, 1);
      assert.ok(downloads[0].fileName.endsWith(".mkv"), `ea mkv filename=${downloads[0].fileName}`);
      return await verifyToneConcat(downloads[0], { label: "ea-mkv-copy", duration: 8, firstHz: 440, secondHz: 880 });
    }),
    mp4ConvertAndKeep: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.ea48Tone, auditFixtures.ea44Tone], 2);
      await clickElement(auditPage, '[data-testid="video-group"] [data-tg-value="concat"]');
      await clickElement(auditPage, '[data-testid="video-output-actions"] button');
      const suggestion = await auditPage.waitForSelector(".video-audio-mode-suggestion", { timeout: 60_000 });
      const suggestionText = await suggestion.evaluate((element) => element.textContent ?? "");
      assert.ok(suggestionText.includes("음향 변환") || suggestionText.includes("conversion"), `ea suggestion=${suggestionText}`);
      const encodeButton = await auditPage.waitForSelector('[data-testid="video-audio-encode-suggestion"]', { timeout: 10_000 });
      assert.ok(encodeButton, "ea encode suggestion button missing");
      await clickElement(auditPage, '[data-testid="video-audio-encode-suggestion"]');
      const downloads = await clickOutputAndDownload(auditPage, 1);
      assert.ok(downloads[0].fileName.endsWith(".mp4"), `ea mp4 filename=${downloads[0].fileName}`);
      return await verifyToneConcat(downloads[0], { label: "ea-mp4-encode", duration: 8, firstHz: 440, secondHz: 880 });
    }),
  };

  // E-B — silent first input + audio second input keeps the second audio in every concat path.
  const verifySilentFirstConcat = async (output, { label, secondStart, secondDuration, expectedExtension }) => {
    assert.ok(output.fileName.endsWith(expectedExtension), `${label} filename=${output.fileName}`);
    const probe = await ffprobeFile(output.path);
    const video = streamOfType(probe, "video");
    const audio = streamOfType(probe, "audio");
    assert.equal(video.codec_name, "h264", `${label} video codec=${video.codec_name}`);
    assert.equal(audio.codec_name, "aac", `${label} audio codec=${audio.codec_name}`);
    const durationSeconds = Number(probe.format.duration);
    assert.ok(Math.abs(durationSeconds - 8) <= 0.2, `${label} duration=${durationSeconds}`);
    const firstSilenceDb = await measureAudioDb(output.path, 0.5, 2.5);
    const secondToneDb = await measureAudioDb(output.path, secondStart, secondDuration);
    assert.ok(firstSilenceDb <= -55, `${label} first segment audio dB=${firstSilenceDb}`);
    assert.ok(secondToneDb > -30, `${label} second segment audio missing dB=${secondToneDb}`);
    return {
      fileName: output.fileName,
      bytes: output.bytes,
      durationSeconds: Number(durationSeconds.toFixed(3)),
      videoCodec: video.codec_name,
      audioCodec: audio.codec_name,
      audioSampleRate: Number(audio.sample_rate),
      firstSilenceDb,
      secondToneDb,
    };
  };
  summary.audit.ebSilentFirstConcat = {
    crfMp4: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.ebSilent, auditFixtures.ebTone], 2);
      await clickElement(auditPage, '[data-testid="video-group"] [data-tg-value="concat"]');
      await auditPage.select(".video-bitrate-control select", "0");
      await sleep(100);
      const downloads = await clickOutputAndDownload(auditPage, 1);
      return await verifySilentFirstConcat(downloads[0], { label: "eb-crf-mp4", secondStart: 4.5, secondDuration: 2.5, expectedExtension: ".mp4" });
    }),
    mkvCopy: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.ebSilent, auditFixtures.ebTone], 2);
      await clickElement(auditPage, '[data-testid="video-group"] [data-tg-value="concat"]');
      await auditPage.select('[data-testid="video-output-format"] select', "mkv");
      await sleep(100);
      const downloads = await clickOutputAndDownload(auditPage, 1);
      return await verifySilentFirstConcat(downloads[0], { label: "eb-mkv-copy", secondStart: 4.5, secondDuration: 2.5, expectedExtension: ".mkv" });
    }),
    mp4ConvertAndKeep: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.ebSilent, auditFixtures.ebTone], 2);
      await clickElement(auditPage, '[data-testid="video-group"] [data-tg-value="concat"]');
      await clickElement(auditPage, '[data-testid="video-output-actions"] button');
      await auditPage.waitForSelector(".video-audio-mode-suggestion", { timeout: 60_000 });
      await clickElement(auditPage, '[data-testid="video-audio-encode-suggestion"]');
      const downloads = await clickOutputAndDownload(auditPage, 1);
      return await verifySilentFirstConcat(downloads[0], { label: "eb-mp4-encode", secondStart: 4.5, secondDuration: 2.5, expectedExtension: ".mp4" });
    }),
  };

  // E-C 1 — browser-can't-decode HEVC still resolves probe dimensions and exports from the UI.
  const verifyHevcSingleExport = async (output, { label, expectedExtension, expectedCodec }) => {
    assert.ok(output.fileName.endsWith(expectedExtension), `${label} filename=${output.fileName}`);
    const probe = await ffprobeFile(output.path);
    const video = streamOfType(probe, "video");
    assert.equal(video.codec_name, expectedCodec, `${label} video codec=${video.codec_name}`);
    assert.equal(Number(video.width), 320, `${label} width=${video.width}`);
    assert.equal(Number(video.height), 180, `${label} height=${video.height}`);
    const duration = Number(probe.format.duration);
    assert.ok(Math.abs(duration - 2) <= 0.2, `${label} duration=${duration}`);
    return {
      fileName: output.fileName,
      bytes: output.bytes,
      videoCodec: video.codec_name,
      width: Number(video.width),
      height: Number(video.height),
      durationSeconds: Number(duration.toFixed(3)),
    };
  };
  summary.audit.ecHevcMetadataCompatibility = {
    singleHevcMkvCopy: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.hevcSingle], 1);
      await auditPage.select('[data-testid="video-output-format"] select', "mkv");
      await sleep(100);
      const downloads = await clickOutputAndDownload(auditPage, 1);
      return await verifyHevcSingleExport(downloads[0], { label: "ec1-hevc-mkv-copy", expectedExtension: ".mkv", expectedCodec: "hevc" });
    }),
    singleHevcH264Crf: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.hevcSingle], 1);
      await auditPage.select(".video-bitrate-control select", "0");
      await sleep(100);
      const downloads = await clickOutputAndDownload(auditPage, 1);
      return await verifyHevcSingleExport(downloads[0], { label: "ec1-hevc-h264-crf", expectedExtension: ".mp4", expectedCodec: "h264" });
    }),
  };

  // E-C 2 — HEVC streams with different parameter sets cannot be copy-concatenated.
  const verifyIncompatibleHevcBlocked = async (auditPage, label) => {
    const message = await expectBlockedOutput(auditPage, label);
    assert.ok(message.includes("원본 복사로 합칠 수 없"), `${label} message=${message}`);
    assert.ok(message.includes("H.264"), `${label} message=${message}`);
    return { blockedMessage: message };
  };
  summary.audit.ecIncompatibleHevcConcat = {
    mp4Copy: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.hevcA, auditFixtures.hevcB], 2);
      await clickElement(auditPage, '[data-testid="video-group"] [data-tg-value="concat"]');
      return await verifyIncompatibleHevcBlocked(auditPage, "ec2-mp4-copy");
    }),
    mkvCopy: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.hevcAMkv, auditFixtures.hevcBMkv], 2);
      await clickElement(auditPage, '[data-testid="video-group"] [data-tg-value="concat"]');
      await auditPage.select('[data-testid="video-output-format"] select', "mkv");
      await sleep(100);
      return await verifyIncompatibleHevcBlocked(auditPage, "ec2-mkv-copy");
    }),
  };

  // C3 — HEVC encodes that would require the compatibility engine are blocked before starting.
  const verifyHevcEncodeBlocked = async (auditPage, label) => {
    await auditPage.waitForSelector('[data-testid="video-hevc-ffmpeg-blocked"]', { timeout: 10000 });
    const state = await auditPage.evaluate(() => ({
      notice: document.querySelector('[data-testid="video-hevc-ffmpeg-blocked"]')?.textContent ?? "",
      exportDisabled: document.querySelector('[data-testid="video-output-actions"] button')?.disabled === true,
      hevcOptionDisabled: Array.from(document.querySelectorAll('[data-testid="video-encoding-settings"] option'))
        .find((option) => option.getAttribute("value") === "hevc")?.disabled === true,
    }));
    assert.ok(state.notice.includes("브라우저 호환 인코딩") && state.notice.includes("HEVC") && state.notice.includes("H.264"), `${label} notice=${state.notice}`);
    assert.equal(state.exportDisabled, true, `${label} export button must be disabled`);
    assert.equal(state.hevcOptionDisabled, true, `${label} HEVC option must be disabled`);
    return state;
  };
  summary.audit.c3HevcEncodeBlocked = {
    crfMp4: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.ebTone], 1);
      await auditPage.select(".video-bitrate-control select", "smart-standard");
      await sleep(100);
      await selectHevcCodec(auditPage);
      await auditPage.select(".video-bitrate-control select", "0");
      return await verifyHevcEncodeBlocked(auditPage, "c3-crf-mp4");
    }),
    mkv: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.ebTone], 1);
      await auditPage.select(".video-bitrate-control select", "smart-standard");
      await sleep(100);
      await selectHevcCodec(auditPage);
      await auditPage.select('[data-testid="video-output-format"] select', "mkv");
      return await verifyHevcEncodeBlocked(auditPage, "c3-mkv");
    }),
  };

  // B-frame H.264 stream copy with a muted audio mask must align audio and video start times.
  summary.audit.bframeCopyMux = await withAuditPage(async (auditPage) => {
    await uploadAuditFiles(auditPage, [auditFixtures.bframeTone], 1);
    await setAuditEditMode(auditPage, "remove");
    await setAuditTrackTarget(auditPage, "audio");
    await clickButtonByText(auditPage, ".video-edit-mode-controls", "Silence");
    await addTimelineSegment(auditPage);
    await setSegmentRange(auditPage, 1, 2);
    const downloads = await clickOutputAndDownload(auditPage, 1);
    const output = downloads[0];
    assert.ok(output.fileName.endsWith(".mp4"), `bframe filename=${output.fileName}`);
    const startTimes = await ffprobeStreamStartTimes(output.path);
    assert.ok(Math.abs(startTimes.video - startTimes.audio) <= 0.01, `bframe start times video=${startTimes.video} audio=${startTimes.audio}`);
    const beforeDb = await measureAudioDb(output.path, 0.15, 0.6);
    const mutedDb = await measureAudioDb(output.path, 1.2, 0.6);
    const afterDb = await measureAudioDb(output.path, 2.3, 1.1);
    assert.ok(beforeDb > -30, `bframe before-mute audio dB=${beforeDb}`);
    assert.ok(mutedDb <= -60, `bframe muted audio dB=${mutedDb}`);
    assert.ok(afterDb > -30, `bframe after-mute audio dB=${afterDb}`);
    const decode = await fullDecodeCheck(output.path);
    assert.equal(decode.exitCode, 0, `bframe full decode failed: ${decode.stderr}`);
    return {
      fileName: output.fileName,
      bytes: output.bytes,
      durationSeconds: Number((await ffprobeDuration(output.path)).toFixed(3)),
      videoStartTime: startTimes.video,
      audioStartTime: startTimes.audio,
      beforeDb,
      mutedDb,
      afterDb,
      fullDecodeExitCode: decode.exitCode,
    };
  });

  // Content-time flash+beep A/V sync regression for B-frame stream copy across trim, merge, and muted hybrid audio.
  summary.audit.bframeContentSync = {
    trim2to6: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.bframeFlashBeepA], 1);
      await selectFirstTimelineSegment(auditPage);
      await setSegmentRange(auditPage, 2, 6);
      const downloads = await clickOutputAndDownload(auditPage, 1);
      const output = downloads[0];
      assert.ok(output.fileName.endsWith(".mp4"), `bframe trim 2-6 filename=${output.fileName}`);
      const sync = await measureFlashBeepSync(output.path);
      assert.ok(sync.deltasMs.length >= 4, `bframe trim 2-6 pairs=${JSON.stringify(sync)}`);
      assert.ok(sync.maxAbsDeltaMs <= 25, `bframe trim 2-6 maxAbsDeltaMs=${sync.maxAbsDeltaMs} deltas=${JSON.stringify(sync.deltasMs)}`);
      const decode = await fullDecodeCheck(output.path);
      assert.equal(decode.exitCode, 0, `bframe trim 2-6 decode failed: ${decode.stderr}`);
      return { fileName: output.fileName, durationSeconds: Number((await ffprobeDuration(output.path)).toFixed(3)), ...sync };
    }),
    trim25to6: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.bframeFlashBeepA], 1);
      await selectFirstTimelineSegment(auditPage);
      await setSegmentRange(auditPage, 2.5, 6);
      const downloads = await clickOutputAndDownload(auditPage, 1);
      const output = downloads[0];
      assert.ok(output.fileName.endsWith(".mp4"), `bframe trim 2.5-6 filename=${output.fileName}`);
      const sync = await measureFlashBeepSync(output.path);
      assert.ok(sync.deltasMs.length >= 4, `bframe trim 2.5-6 pairs=${JSON.stringify(sync)}`);
      assert.ok(sync.maxAbsDeltaMs <= 25, `bframe trim 2.5-6 maxAbsDeltaMs=${sync.maxAbsDeltaMs} deltas=${JSON.stringify(sync.deltasMs)}`);
      const decode = await fullDecodeCheck(output.path);
      assert.equal(decode.exitCode, 0, `bframe trim 2.5-6 decode failed: ${decode.stderr}`);
      return { fileName: output.fileName, durationSeconds: Number((await ffprobeDuration(output.path)).toFixed(3)), ...sync };
    }),
    concat2: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.bframeFlashBeepA, auditFixtures.bframeFlashBeepB], 2);
      await clickElement(auditPage, '[data-testid="video-group"] [data-tg-value="concat"]');
      const downloads = await clickOutputAndDownload(auditPage, 1);
      const output = downloads[0];
      assert.ok(output.fileName.endsWith(".mp4"), `bframe concat filename=${output.fileName}`);
      const durationSeconds = Number((await ffprobeDuration(output.path)).toFixed(3));
      assert.ok(Math.abs(durationSeconds - 16) <= 0.1, `bframe concat duration=${durationSeconds}`);
      const sync = await measureFlashBeepSync(output.path);
      assert.equal(sync.deltasMs.length, 14, `bframe concat pairs=${JSON.stringify(sync)}`);
      assert.ok(sync.maxAbsDeltaMs <= 25, `bframe concat maxAbsDeltaMs=${sync.maxAbsDeltaMs} deltas=${JSON.stringify(sync.deltasMs)}`);
      const decode = await fullDecodeCheck(output.path);
      assert.equal(decode.exitCode, 0, `bframe concat decode failed: ${decode.stderr}`);
      return { fileName: output.fileName, durationSeconds, ...sync };
    }),
    muteHybrid: await withAuditPage(async (auditPage) => {
      await uploadAuditFiles(auditPage, [auditFixtures.bframeFlashBeepA], 1);
      await setAuditEditMode(auditPage, "remove");
      await setAuditTrackTarget(auditPage, "audio");
      await clickButtonByText(auditPage, ".video-edit-mode-controls", "Silence");
      await addTimelineSegment(auditPage);
      await setSegmentRange(auditPage, 2.5, 3.5);
      const downloads = await clickOutputAndDownload(auditPage, 1);
      const output = downloads[0];
      assert.ok(output.fileName.endsWith(".mp4"), `bframe mute filename=${output.fileName}`);
      const sync = await measureFlashBeepSync(output.path);
      assert.equal(sync.flashCount, 7, `bframe mute flashCount=${sync.flashCount}`);
      assert.equal(sync.beepCount, 6, `bframe mute beepCount=${sync.beepCount}`);
      assert.equal(sync.deltasMs.length, 6, `bframe mute pairs=${JSON.stringify(sync)}`);
      assert.ok(sync.maxAbsDeltaMs <= 25, `bframe mute maxAbsDeltaMs=${sync.maxAbsDeltaMs} deltas=${JSON.stringify(sync.deltasMs)}`);
      const decode = await fullDecodeCheck(output.path);
      assert.equal(decode.exitCode, 0, `bframe mute decode failed: ${decode.stderr}`);
      return { fileName: output.fileName, durationSeconds: Number((await ffprobeDuration(output.path)).toFixed(3)), ...sync };
    }),
  };

  // VFR frozen-frame mid-hold trim (2~5s frozen screen trimmed to 0~3s) must stop audio at ~3.0s without leaking 3.5~5.0s audio.
  const verifyVfrFrozenTrim = async (fixturePath, label) => await withAuditPage(async (auditPage) => {
    await uploadAuditFiles(auditPage, [fixturePath], 1);
    await selectFirstTimelineSegment(auditPage);
    await setSegmentRange(auditPage, 0, 3);
    const downloads = await clickOutputAndDownload(auditPage, 1);
    const output = downloads[0];
    assert.ok(output.fileName.endsWith(".mp4"), `${label} filename=${output.fileName}`);
    const probe = await ffprobeFile(output.path);
    const audio = streamOfType(probe, "audio");
    const audioPackets = packetsOfStream(probe, audio.index);
    assert.ok(audioPackets.length > 0, `${label} audio packets missing`);
    const lastAudio = audioPackets.at(-1);
    const audioEndSeconds = Number(lastAudio.pts_time) + Number(lastAudio.duration_time);
    assert.ok(
      audioEndSeconds >= 2.95 && audioEndSeconds <= 3.15,
      `${label} audioEndSeconds=${audioEndSeconds.toFixed(3)} expected ~3.0-3.1s`,
    );
    const formatDuration = Number(probe.format.duration);
    assert.ok(
      formatDuration >= 2.95 && formatDuration <= 3.15,
      `${label} formatDuration=${formatDuration.toFixed(3)} expected ~3.0-3.1s`,
    );
    const keptBeep1Db = await measureAudioDb(output.path, 0.98, 0.16);
    const keptBeep2Db = await measureAudioDb(output.path, 1.98, 0.16);
    const leakedTailDb = await measureTimelineAudioDb(output.path, 3.5, 1.5);
    assert.ok(keptBeep1Db > -30, `${label} 1s beep missing: ${keptBeep1Db} dB`);
    assert.ok(keptBeep2Db > -30, `${label} 2s beep missing: ${keptBeep2Db} dB`);
    assert.ok(leakedTailDb <= -55, `${label} leaked cut audio in 3.5~5.0s: ${leakedTailDb} dB`);
    const decode = await fullDecodeCheck(output.path);
    assert.equal(decode.exitCode, 0, `${label} full decode failed: ${decode.stderr}`);
    return {
      fileName: output.fileName,
      formatDuration: Number(formatDuration.toFixed(3)),
      audioEndSeconds: Number(audioEndSeconds.toFixed(3)),
      keptBeep1Db,
      keptBeep2Db,
      leakedTailDb,
      fullDecodeExitCode: decode.exitCode,
    };
  });
  summary.audit.vfrFrozenTrim = {
    nonBFrame: await verifyVfrFrozenTrim(auditFixtures.vfrFrozenNoB, "vfr-frozen-nob-0-3"),
    withBFrames: await verifyVfrFrozenTrim(auditFixtures.vfrFrozenB, "vfr-frozen-b-0-3"),
  };
}
