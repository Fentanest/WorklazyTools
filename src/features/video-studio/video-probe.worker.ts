/// <reference lib="webworker" />

import { FFmpeg, FFFSType } from "@ffmpeg/ffmpeg";
import { FEATURE_MESSAGE_TOKEN_PREFIX, workerMessage as featureMessage } from "../../i18n/workerMessages";
import { resolveVideoFfmpegRuntimeUrls } from "./videoFfmpegRuntime.ts";

const worker = self as unknown as DedicatedWorkerGlobalScope;

worker.onmessage = async (event: MessageEvent<{ file: File; language?: "ko" | "en" }>) => {
  const language = event.data.language === "en" ? "en" : "ko";
  let ffmpeg: FFmpeg | undefined;
  const lines: string[] = [];
  const mountPoint = "/worklazy-probe";
  const createFfmpeg = () => {
    const instance = new FFmpeg();
    instance.on("log", ({ message }) => lines.push(message));
    return instance;
  };
  try {
    ffmpeg = createFfmpeg();
    const runtimeUrls = resolveVideoFfmpegRuntimeUrls(import.meta.env.BASE_URL, worker.location.origin, worker.location.pathname);
    const file = event.data.file;
    if (!(file instanceof File) || !file.size) throw new Error(featureMessage(language, "video.messages.videoProbe.unableToReadTheVideoFile"));
    worker.postMessage({ type: "progress", message: featureMessage(language, "video.messages.videoProbe.browserPreviewIsUnavailableInspectingVideoMetadataDirectly") });
    try {
      await ffmpeg.load({
        coreURL: runtimeUrls.primary.singleCoreURL,
        wasmURL: runtimeUrls.primary.singleWasmURL,
        classWorkerURL: runtimeUrls.primary.classWorkerURL,
      });
    } catch {
      ffmpeg.terminate();
      ffmpeg = createFfmpeg();
      await ffmpeg.load({
        coreURL: runtimeUrls.legacy.singleCoreURL,
        wasmURL: runtimeUrls.legacy.singleWasmURL,
        classWorkerURL: runtimeUrls.legacy.classWorkerURL,
      });
    }
    await ffmpeg.createDir(mountPoint);
    const extension = file.name.split(".").pop()?.replace(/[^a-z0-9]/gi, "").toLowerCase() || "video";
    const sourceName = `source.${extension}`;
    const mounted = await ffmpeg.mount(FFFSType.WORKERFS, { blobs: [{ name: sourceName, data: file }] }, mountPoint);
    if (!mounted) throw new Error(featureMessage(language, "video.messages.videoProbe.unableToAttachTheVideoFileToThe"));
    await ffmpeg.exec(["-hide_banner", "-i", `${mountPoint}/${sourceName}`]);
    const metadata = parseMetadata(lines, language);
    worker.postMessage({ type: "result", result: metadata });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    worker.postMessage({
      type: "error",
      error: message.startsWith(FEATURE_MESSAGE_TOKEN_PREFIX)
        ? message
        : featureMessage(language, "video.messages.videoWorkerClient.unableToReadVideoMetadata"),
    });
  } finally {
    await ffmpeg?.unmount(mountPoint).catch(() => undefined);
    await ffmpeg?.deleteDir(mountPoint).catch(() => undefined);
    ffmpeg?.terminate();
    worker.close();
  }
};

function parseMetadata(lines: string[], language: "ko" | "en") {
    const log = lines.join("\n");
  const durationMatch = log.match(/Duration:\s*(\d{1,2}):(\d{2}):(\d{2}(?:\.\d+)?)/i);
  const videoLine = lines.find((line) => /Video:/i.test(line) && !/(?:attached pic|cover art)/i.test(line));
  const sizeMatch = videoLine?.match(/(?:^|[^\d])(\d{2,5})x(\d{2,5})(?:[^\d]|$)/);
  if (!durationMatch || !sizeMatch) throw new Error(featureMessage(language, "video.messages.videoProbe.unableToReadThisVideoSDurationAnd"));
  const duration = Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3]);
  let width = Number(sizeMatch[1]);
  let height = Number(sizeMatch[2]);
  const rotationMatch = log.match(/rotation of\s*(-?\d+(?:\.\d+)?)\s*degrees/i) || log.match(/rotate\s*:\s*(-?\d+(?:\.\d+)?)/i);
  const rotation = rotationMatch ? ((Math.round(Number(rotationMatch[1]) / 90) * 90) % 360 + 360) % 360 : 0;
  if (rotation === 90 || rotation === 270) [width, height] = [height, width];
  if (!Number.isFinite(duration) || duration <= 0 || !width || !height) throw new Error(featureMessage(language, "video.messages.videoProbe.theVideoMetadataIsInvalid"));
  const frameRateMatch = videoLine?.match(/(\d+(?:\.\d+)?)\s*fps/i) || videoLine?.match(/(\d+(?:\.\d+)?)\s*tbr/i);
  const frameRate = frameRateMatch ? Number(frameRateMatch[1]) : 0;
  return { duration, width, height, rotation, frameRate: Number.isFinite(frameRate) ? frameRate : 0 };
}

export {};
