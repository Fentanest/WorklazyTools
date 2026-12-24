import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const projectRoot = new URL("../../", import.meta.url);
function resolveFile(candidate: URL): URL | null {
  const filePath = fileURLToPath(candidate);
  for (const suffix of ["", ".tsx", ".ts", ".mjs", ".js", "/index.tsx", "/index.ts"]) {
    const fullPath = `${filePath}${suffix}`;
    if (existsSync(fullPath) && statSync(fullPath).isFile()) return pathToFileURL(fullPath);
  }
  return null;
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    let candidate: URL | null = null;
    if (specifier.startsWith("@/")) candidate = new URL(`./src/${specifier.slice(2)}`, projectRoot);
    else if (specifier.startsWith("./") || specifier.startsWith("../")) {
      candidate = context.parentURL ? new URL(specifier, context.parentURL) : null;
    }
    const found = candidate ? resolveFile(candidate) : null;
    if (found) return { url: found.href, format: found.pathname.endsWith(".json") ? "json" : undefined, shortCircuit: true };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".json")) {
      return { format: "json", source: readFileSync(fileURLToPath(url), "utf8"), shortCircuit: true };
    }
    if (url.endsWith(".tsx") || url.endsWith(".ts")) {
      const source = readFileSync(fileURLToPath(url), "utf8").replaceAll("import.meta.env", "({ VITE_LOCAL_QA: '' })");
      const output = ts.transpileModule(source, {
        fileName: fileURLToPath(url),
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
          verbatimModuleSyntax: true,
        },
      });
      return { format: "module", source: output.outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const helpers = await import("../../src/features/video-studio/videoStudioHelpers.ts");
const { featureMessage } = await import("../../src/i18n/featureMessages.ts");
const { UserFacingVideoError } = await import("../../src/features/video-studio/videoErrors.ts");

const baseSettings = {
  outputFormat: "mp4",
  codec: "h264",
  resolution: "source",
  aspect: "source",
  crf: 23,
  rotation: 0,
  flipHorizontal: false,
  bitrate: "copy",
  customVideoBitrate: "4.5",
  audioMode: "copy",
  audioBitrate: "192k",
  customAudioBitrate: "192",
  audioSampleRate: "source",
  customAudioSampleRate: "48000",
  gifFps: 12,
  gifWidth: 720,
};

function videoItem(overrides = {}) {
  return {
    id: "a",
    file: new File([new Uint8Array([1, 2, 3])], "clip.mp4", { type: "video/mp4", lastModified: 123 }),
    url: "blob:clip",
    duration: 2,
    width: 160,
    height: 90,
    start: 0,
    end: 2,
    group: 1,
    ...overrides,
  };
}

test("createTask maps output formats, bitrate presets, and custom values", () => {
  assert.deepEqual(helpers.createTask({ ...baseSettings, outputFormat: "gif", gifFps: 15, gifWidth: 480 }), { kind: "gif", fps: 15, width: 480 });
  assert.deepEqual(helpers.createTask(baseSettings), {
    kind: "encode",
    container: "mp4",
    codec: "h264",
    resolution: "source",
    aspect: "source",
    crf: 23,
    bitrate: "copy",
    audioMode: "copy",
    audioBitrate: "192k",
    audioSampleRate: "source",
    rotation: 0,
    flipHorizontal: false,
  });
  assert.deepEqual(helpers.createTask({
    ...baseSettings,
    codec: "hevc",
    resolution: "720",
    aspect: "9:16",
    rotation: 90,
    flipHorizontal: true,
    bitrate: "custom",
    customVideoBitrate: "4.5",
    audioMode: "encode",
    audioBitrate: "custom",
    customAudioBitrate: "192.4",
    audioSampleRate: "custom",
    customAudioSampleRate: "44100",
  }), {
    kind: "encode",
    container: "mp4",
    codec: "hevc",
    resolution: "720",
    aspect: "9:16",
    crf: 23,
    bitrate: "4.5M",
    audioMode: "encode",
    audioBitrate: "192k",
    audioSampleRate: 44_100,
    rotation: 90,
    flipHorizontal: true,
  });
  assert.deepEqual(helpers.createTask({ ...baseSettings, outputFormat: "wav", audioBitrate: "custom", customAudioBitrate: "256" }), {
    kind: "audio",
    format: "wav",
    bitrate: "0",
    sampleRate: "source",
  });
  assert.deepEqual(helpers.createTask({ ...baseSettings, outputFormat: "mp3", audioBitrate: "320k" }), {
    kind: "audio",
    format: "mp3",
    bitrate: "320k",
    sampleRate: "source",
  });
});

test("format validation and audio output classification match UI rules", () => {
  assert.equal(helpers.isNumberInRange("0.1", 0.1, 200), true);
  assert.equal(helpers.isNumberInRange("200", 0.1, 200), true);
  assert.equal(helpers.isNumberInRange("200.1", 0.1, 200), false);
  assert.equal(helpers.isNumberInRange("", 0.1, 200), false);
  assert.equal(helpers.isNumberInRange("abc", 0.1, 200), false);
  assert.equal(helpers.isIntegerInRange("32", 32, 512), true);
  assert.equal(helpers.isIntegerInRange("32.5", 32, 512), false);
  assert.equal(helpers.isIntegerInRange("512", 32, 512), true);
  assert.equal(helpers.isIntegerInRange("513", 32, 512), false);
  assert.equal(helpers.isIntegerInRange("   ", 32, 512), false);

  assert.equal(helpers.isAudioOutput({ mimeType: "audio/mpeg", fileName: "result.mp3" }), true);
  assert.equal(helpers.isAudioOutput({ mimeType: "video/mp4", fileName: "result.MP3" }), true);
  assert.equal(helpers.isAudioOutput({ mimeType: "video/mp4", fileName: "result.mp4" }), false);
});

test("formatTime renders minutes and tenths with non-finite fallback", () => {
  assert.equal(helpers.formatTime(0), "00:00.0");
  assert.equal(helpers.formatTime(61.24), "01:01.2");
  assert.equal(helpers.formatTime(65.99), "01:06.0");
  assert.equal(helpers.formatTime(Number.NaN), "00:00.0");
  assert.equal(helpers.formatTime(Number.POSITIVE_INFINITY), "00:00.0");
});

test("job identity, group defaults, file keys, handoff channel names, and worker inputs keep their values", () => {
  const first = videoItem();
  const second = videoItem({ id: "b", file: new File([new Uint8Array([9])], "second.mp4", { lastModified: 456 }) });
  assert.equal(helpers.videoJobKey({ name: "merged", mode: "concat", items: [first, second] }), "concat:a:b");
  assert.equal(helpers.fileKey(first.file), "clip.mp4:3:123");
  assert.equal(helpers.audioHandoffChannelName("handoff-7"), "worklazy-audio-handoff-handoff-7");
  assert.ok(helpers.createId().length > 0);
  assert.notEqual(helpers.createId(), helpers.createId());

  const settings = helpers.createGroupSettings();
  assert.deepEqual(Object.keys(settings), ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
  assert.ok(Object.values(settings).every((entry) => entry.sync === false && entry.outputMode === "individual"));

  assert.deepEqual(helpers.toWorkerInput(first), {
    fileName: "clip.mp4",
    file: first.file,
    fileSize: 3,
    duration: 2,
    width: 160,
    height: 90,
    frameRate: undefined,
    start: 0,
    end: 2,
  });
});

test("hasIncompatibleConcatDimensions checks only concat groups or the combined output", () => {
  const portrait = videoItem({ id: "b", width: 90, height: 160 });
  const landscape = videoItem({ id: "a", width: 160, height: 90 });
  const groups = [
    { group: 1, items: [landscape] },
    { group: 2, items: [landscape, portrait] },
  ];
  const concatGroup2 = {
    ...helpers.createGroupSettings(),
    1: { sync: false, outputMode: "individual" },
    2: { sync: false, outputMode: "concat" },
  };
  assert.equal(helpers.hasIncompatibleConcatDimensions([landscape, portrait], groups, concatGroup2, false), true);
  assert.equal(helpers.hasIncompatibleConcatDimensions([landscape, portrait], groups, helpers.createGroupSettings(), false), false);
  assert.equal(helpers.hasIncompatibleConcatDimensions([landscape, portrait], groups, helpers.createGroupSettings(), true), true);
  assert.equal(helpers.hasIncompatibleConcatDimensions([landscape], groups.slice(0, 1), concatGroup2, true), false);
});

test("routeNoticesForJob produces localization keys for Dolby Vision, route guidance, and high resolution", () => {
  const job = { name: "clip", mode: "individual", items: [videoItem()] };
  const videoJob = { name: "clip", mode: "individual", inputs: [helpers.toWorkerInput(videoItem())] };
  const task = helpers.createTask(baseSettings);
  const route = {
    jobIndex: 0,
    decision: { route: "ffmpeg", reasonCode: "CONTAINER_REQUIRES_FFMPEG" },
    probeDetails: [],
    dvBaseLayer: { compatIds: [1] },
  };
  const notices = helpers.routeNoticesForJob(route, job, videoJob, task, "en");
  assert.deepEqual(notices, [
    {
      jobKey: "individual:a",
      jobName: "clip",
      message: featureMessage("en", "video.messages.VideoStudioPage.dolbyVisionHdr10BaseLayerNotice"),
    },
    {
      jobKey: "individual:a",
      jobName: "clip",
      message: featureMessage("en", "video.messages.VideoStudioPage.routeContainerSettingUsesCompatibilityProcessing"),
    },
  ]);

  const highResolutionJob = { name: "uhd", mode: "individual", items: [videoItem({ width: 3840, height: 2160 })] };
  const encodeTask = helpers.createTask({ ...baseSettings, bitrate: "5M" });
  const highResolutionNotices = helpers.routeNoticesForJob(
    { jobIndex: 0, decision: { route: "ffmpeg", reasonCode: "CRF_REQUIRES_FFMPEG" }, probeDetails: [] },
    highResolutionJob,
    videoJob,
    encodeTask,
    "ko",
  );
  assert.equal(highResolutionNotices.length, 2);
  assert.equal(highResolutionNotices[1].message, featureMessage("ko", "video.messages.VideoStudioPage.highResolutionCompatibilityProcessingNotice"));

  const progressive = helpers.routeNoticesForJob(
    { jobIndex: 0, decision: { route: "stream-copy", reasonCode: "STREAM_COPY_READY" }, probeDetails: [] },
    job,
    videoJob,
    task,
    "en",
  );
  assert.deepEqual(progressive, []);
});

test("toUserFacingVideoError maps user-facing, memory, unreadable, and unknown failures", () => {
  assert.equal(helpers.toUserFacingVideoError(new UserFacingVideoError("specific failure"), "en"), "specific failure");
  assert.equal(
    helpers.toUserFacingVideoError(new RangeError("allocation"), "en"),
    featureMessage("en", "video.messages.VideoStudioPage.theCompletedVideoOrIntermediateDataExceededThe"),
  );
  assert.equal(
    helpers.toUserFacingVideoError(new DOMException("unreadable", "NotReadableError"), "ko"),
    featureMessage("ko", "video.messages.VideoStudioPage.theSelectedVideoCannotBeReadItMay"),
  );
  assert.equal(
    helpers.toUserFacingVideoError(new Error("unexpected"), "en"),
    featureMessage("en", "video.messages.VideoStudioPage.videoProcessingFailed"),
  );
});

test("triggerDownloadUrl creates an anchor with the target URL and file name and clicks it", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
  const anchor = { href: "", download: "", clicked: 0, click() { this.clicked += 1; } };
  const created: string[] = [];
  try {
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: { createElement(tag: string) { created.push(tag); return anchor; } },
    });
    helpers.triggerDownloadUrl("blob:result", "result.mp4");
    assert.deepEqual(created, ["a"]);
    assert.equal(anchor.href, "blob:result");
    assert.equal(anchor.download, "result.mp4");
    assert.equal(anchor.clicked, 1);
  } finally {
    if (previous) Object.defineProperty(globalThis, "document", previous);
    else delete globalThis.document;
  }
});
