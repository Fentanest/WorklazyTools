import { createServer } from "vite";

import { DURATION_SECONDS, FRAME_RATE, HEIGHT, WIDTH } from "./fixtures.mjs";

export function uiHarnessModuleSource() {
  return `
import i18n, { ensureLanguageLoaded } from "/src/i18n/config.ts";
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
ensureLanguageLoaded(lang).then(() => i18n.changeLanguage(lang)).catch(() => undefined).then(renderApp);
`;
}

export function harnessHtml() {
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

export async function createSmokeViteServer(projectRoot) {
  const server = await createServer({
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
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}
