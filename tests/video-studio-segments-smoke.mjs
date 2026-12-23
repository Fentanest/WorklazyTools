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
  scenarios: {},
  probe: {},
  environment: {},
  pageErrors: [],
  consoleErrors: [],
};

let server;
let browser;
let page;
let cdp;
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
  const baseUrl = `http://127.0.0.1:${address.port}`;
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
              document.documentElement.style.scrollBehavior = "auto";
              window.scrollTo(0, 0);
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
    document.documentElement.style.scrollBehavior = "auto";
    const rect = handle.getBoundingClientRect();
    window.scrollTo(0, Math.max(0, window.scrollY + rect.top - window.innerHeight / 2));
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
