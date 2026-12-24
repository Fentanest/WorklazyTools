import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

import puppeteer from "puppeteer-core";
import { createTempOutputDir } from "./helpers/temp-output.mjs";
import {
  DURATION_SECONDS,
  FRAME_RATE,
  HEIGHT,
  WIDTH,
  createAuditFixturePaths,
  generateAllAuditFixtures,
  generateMainFixture,
} from "./helpers/video-studio-smoke/fixtures.mjs";
import { createSmokeViteServer } from "./helpers/video-studio-smoke/harness.mjs";
import {
  executableVersion,
  ffprobeDuration,
  ffprobeFile,
  ffprobeStreamStartTimes,
  fullDecodeCheck,
  measureAllFrameYAvgs,
  measureAudioDb,
  measureFlashBeepSync,
  measureFrameYAvgs,
  measureRawDecodedAudio,
  measureTimelineAudioDb,
  measureToneFrequencyHz,
  measureToneOnsetSeconds,
  measureYAvg,
  monotonicDts,
  packetSizes,
  packetsOfStream,
  readPngSize,
  sleep,
  streamOfType,
  syncMetrics,
} from "./helpers/video-studio-smoke/media-probe.mjs";
import {
  createAuditPageRunner,
  dragTimelineStartHandle,
  focusTimelineCard,
  pressCombination,
  readPlayhead,
  readTimelineSegments,
  waitForPlayhead,
  waitForSegmentCount,
  waitForUiFixtureLoaded,
} from "./helpers/video-studio-smoke/ui-driver.mjs";

const projectRoot = path.resolve(new URL("..", import.meta.url).pathname);

function argumentValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const tempOutput = createTempOutputDir({
  explicitPath: argumentValue("--output-dir"),
  cliFlag: "--output-dir",
  prefix: "worklazy-video-segments-smoke-",
});
const outputDirectory = tempOutput.path;
const fixturePath = path.join(outputDirectory, "segment-fixture-640x360-8s.mp4");
const auditFixtureDirectory = path.join(outputDirectory, "audit-fixtures");
const auditFixtures = createAuditFixturePaths(auditFixtureDirectory);
const captureDirectoryArgument = argumentValue("--capture-dir");
const captureDirectory = captureDirectoryArgument ? path.resolve(captureDirectoryArgument) : undefined;
const chromePath = process.env.CHROME_PATH || "/usr/bin/google-chrome";
const PAGE_TIMEOUT_MS = 600_000;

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
  const fixtureArguments = await generateMainFixture(fixturePath);
  summary.fixture = {
    path: fixturePath,
    bytes: (await fs.stat(fixturePath)).size,
    width: WIDTH,
    height: HEIGHT,
    frameRate: FRAME_RATE,
    durationSeconds: DURATION_SECONDS,
    baselineVolumeDb: await measureAudioDb(fixturePath, 0, 2),
    baselineBrightnessYAvg: await measureYAvg(fixturePath, 0.5, 1),
    generationCommand: ["ffmpeg", ...fixtureArguments],
  };

  await fs.mkdir(auditFixtureDirectory, { recursive: true });
  await generateAllAuditFixtures(auditFixtures);
  for (const [key, filePath] of Object.entries(auditFixtures)) {
    summary.auditFixtures[key] = {
      path: filePath,
      bytes: (await fs.stat(filePath)).size,
      durationSeconds: Number((await ffprobeDuration(filePath)).toFixed(3)),
    };
  }

  const smokeServer = await createSmokeViteServer(projectRoot);
  server = smokeServer.server;
  baseUrl = smokeServer.baseUrl;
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

  await runCoreScenarios({ page, outputDirectory, fixturePath, summary });
  await runUiScenarios({ page, baseUrl, fixturePath, summary });
  if (captureDirectory) {
    await captureUiScreenshots({ browser, baseUrl, fixturePath, captureDirectory, summary });
  }

  const auditDriver = createAuditPageRunner({
    browser,
    baseUrl,
    outputDirectory,
    pageTimeoutMs: PAGE_TIMEOUT_MS,
    pageErrors: summary.pageErrors,
    consoleErrors: summary.consoleErrors,
    audit: summary.audit,
  });
  await runAuditScenarios({ auditFixtures, auditDriver });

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

async function runCoreScenarios({ page, outputDirectory, fixturePath, summary }) {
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
}

async function runUiScenarios({ page, baseUrl, fixturePath, summary }) {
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
}

async function captureUiScreenshots({ browser, baseUrl, fixturePath, captureDirectory, summary }) {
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

async function runAuditScenarios({ auditFixtures, auditDriver }) {
  const {
    withAuditPage,
    runAuditScenario,
    uploadAuditFiles,
    clickElement,
    clickButtonByText,
    setAuditEditMode,
    setAuditTrackTarget,
    activateAuditCard,
    seekTimelineByRuler,
    addTimelineSegment,
    selectFirstTimelineSegment,
    replaceTimelineInputValue,
    setTimelineEdge,
    setSegmentRange,
    setTrimLaneEnd,
    clickOutputAndDownload,
    seekAuditPreviewVideo,
    selectHevcCodec,
    expectBlockedOutput,
  } = auditDriver;

  // Two files with different blackout ranges.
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

  // Trim end per file in a multi-file group.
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

  // Audio starts 0.578s late; mute 6.5-7.5s without shifting earlier tones.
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

  // 12 kept segments concatenated with default audioMode=copy.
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

  // Switch keep -> remove, undo with Ctrl+Z, export stays at the kept range.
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

  // Freeze preview canvas has non-black pixels.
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

  // Typing "25" into the end input must not clamp after the first digit.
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

  // Short-audio file (8s video / 7.5s audio) merged with second file trimmed to 4s.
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

  // Single silent file in a 2-file merge + per-file mixed mask styles.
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

  // GIF and FFmpeg-path MP4 (delayed audio) 2-4s freeze shows 1s scene, not 2s scene.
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

  // Untrimmed 4.01s lead file + second file freeze & blackout: zero exposed frames.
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

  // 12 x 1.25s segments in first file + silent second file: full silence through end, intact
  // first-file tail.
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

  // 150s 44.1kHz source -> WebM (48kHz Opus) + late mute: zero cumulative drift and zero residual sound.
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

  // Long-GOP (-g 240, tone only in deleted 3.2-4.8s) ripple cut 3-5s across MKV, delayed MP4, CRF
  // MP4.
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

  // 1.25s x 12 + 4s file MKV merge must be ~19.2s (not 22.3s).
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

  // Blackout mask before fps= resampling: zero exposed frames in single GIF, merged GIF, and
  // 30+24fps MKV.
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

  // 48kHz 440Hz + 44.1kHz 880Hz copy merge must normalize audio to 48kHz without pitch corruption.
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

  // Silent first input + audio second input keeps the second audio in every concat path.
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

  // Browser-can't-decode HEVC still resolves probe dimensions and exports from the UI.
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

  // HEVC streams with different parameter sets cannot be copy-concatenated.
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

  // HEVC encodes that would require the compatibility engine are blocked before starting.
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
