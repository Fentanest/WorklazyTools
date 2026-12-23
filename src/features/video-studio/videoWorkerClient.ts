import type { VideoWorkerOutput, VideoWorkerOutputHandler, VideoWorkerProgress, VideoWorkerRequest, VideoWorkerResult } from "./types";
import type { AppLanguage } from "../../i18n/languages";
import videoProbeWorkerUrl from "./video-probe.worker.ts?worker&url";
import videoProcessorWorkerUrl from "./video.worker.ts?worker&url";
import { localizedVideoWorkerUrl } from "./localizedWorkerUrl";
import { featureMessage, resolveFeatureMessage } from "../../i18n/featureMessages";
import { FEATURE_MESSAGE_TOKEN_PREFIX } from "../../i18n/workerMessages";
import { UserFacingVideoError } from "./videoErrors";
import { VideoOutputQueue } from "./videoOutputQueue";
import { probeMp4MetadataLightweight } from "./videoMp4Probe";

type VideoWorkerInputDescriptor = Omit<VideoWorkerRequest["jobs"][number]["inputs"][number], "file"> & { fileId: string };
interface VideoWorkerStartRequest {
  mode: "batch";
  jobs: Array<{
    name: string;
    mode: "individual" | "concat";
    inputs: VideoWorkerInputDescriptor[];
    audioModeOverride?: "remove" | "encode";
    forceReencode?: boolean;
    audioMaskRanges?: VideoWorkerRequest["jobs"][number]["audioMaskRanges"];
    audioMaskStyle?: VideoWorkerRequest["jobs"][number]["audioMaskStyle"];
    videoMaskRanges?: VideoWorkerRequest["jobs"][number]["videoMaskRanges"];
    videoMaskStyle?: VideoWorkerRequest["jobs"][number]["videoMaskStyle"];
  }>;
  task: VideoWorkerRequest["task"];
  resultStorage?: VideoWorkerRequest["resultStorage"];
  language: AppLanguage;
  fileLabels: { concatenated: string; passthrough: string; converted: string; animation: string; audio: string };
}

export interface VideoProbeResult {
  duration: number;
  width: number;
  height: number;
  rotation?: number;
  frameRate?: number;
  keyframes?: number[];
}

const VIDEO_PROBE_TIMEOUT_MS = 60_000;

export async function probeVideoMetadata(file: File, signal?: AbortSignal, language: AppLanguage = "ko"): Promise<VideoProbeResult> {
  try {
    const lightweight = await probeMp4MetadataLightweight(file, signal);
    if (lightweight) return lightweight;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new DOMException(featureMessage(language, "video.messages.videoWorkerClient.videoMetadataInspectionWasCanceled"), "AbortError");
    }
  }
  if (signal?.aborted) {
    throw new DOMException(featureMessage(language, "video.messages.videoWorkerClient.videoMetadataInspectionWasCanceled"), "AbortError");
  }
  return probeVideoMetadataWithFfmpegWorker(file, signal, language);
}

function probeVideoMetadataWithFfmpegWorker(file: File, signal?: AbortSignal, language: AppLanguage = "ko") {
  const worker = new Worker(localizedVideoWorkerUrl(videoProbeWorkerUrl), { type: "module" });
  return new Promise<VideoProbeResult>((resolve, reject) => {
    let settled = false;
    const timeout = window.setTimeout(() => {
      if (!finish()) return;
      reject(new UserFacingVideoError(featureMessage(language, "video.messages.videoWorkerClient.videoMetadataInspectionTimedOut")));
    }, VIDEO_PROBE_TIMEOUT_MS);
    const finish = () => {
      if (settled) return false;
      settled = true;
      window.clearTimeout(timeout);
      signal?.removeEventListener("abort", abort);
      worker.terminate();
      return true;
    };
    const abort = () => {
      if (!finish()) return;
      reject(new DOMException(featureMessage(language, "video.messages.videoWorkerClient.videoMetadataInspectionWasCanceled"), "AbortError"));
    };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) return abort();
    worker.onmessage = (event: MessageEvent) => {
      if (event.data.type === "progress") return;
      if (!finish()) return;
      if (event.data.type === "result") resolve(event.data.result as VideoProbeResult);
      else reject(new UserFacingVideoError(resolveSafeWorkerMessage(event.data.error, language, "video.messages.videoWorkerClient.unableToReadVideoMetadata")));
    };
    worker.onerror = (event) => {
      if (!finish()) return;
      reject(new UserFacingVideoError(featureMessage(language, "video.messages.videoWorkerClient.unableToStartVideoMetadataInspection")));
    };
    worker.postMessage({ file, language });
  });
}

export function runFfmpegVideoTask(
  request: VideoWorkerRequest,
  onProgress?: VideoWorkerProgress,
  onOutput?: VideoWorkerOutputHandler,
  signal?: AbortSignal,
  language: AppLanguage = "ko",
) {
  const worker = new Worker(localizedVideoWorkerUrl(videoProcessorWorkerUrl), { type: "module" });
  const inputFiles = new Map<string, File>();
  const startRequest: VideoWorkerStartRequest = {
    mode: request.mode,
    task: request.task,
    resultStorage: request.resultStorage,
    language,
    fileLabels: {
      concatenated: featureMessage(language, "video.messages.video.concatenated"),
      passthrough: featureMessage(language, "video.messages.video.passthrough"),
      converted: featureMessage(language, "video.messages.video.converted"),
      animation: featureMessage(language, "video.messages.video.animation"),
      audio: featureMessage(language, "video.messages.video.audio"),
    },
    jobs: request.jobs.map((job, jobIndex) => ({
      name: job.name,
      mode: job.mode,
      inputs: job.inputs.map(({ file, ...input }, inputIndex) => {
        const fileId = `${jobIndex}-${inputIndex}`;
        inputFiles.set(fileId, file);
        return { ...input, fileId };
      }),
      audioModeOverride: job.audioModeOverride,
      forceReencode: job.forceReencode,
      audioMaskRanges: job.audioMaskRanges,
      audioMaskStyle: job.audioMaskStyle,
      videoMaskRanges: job.videoMaskRanges,
      videoMaskStyle: job.videoMaskStyle,
    })),
  };
  return new Promise<VideoWorkerResult>((resolve, reject) => {
    let settled = false;
    let started = false;
    let terminalMessageReceived = false;
    let abortRequested = false;
    const outputHandlers = new VideoOutputQueue();
    let startupTimer: number | undefined;
    const finish = () => {
      if (settled) return false;
      settled = true;
      if (startupTimer !== undefined) window.clearTimeout(startupTimer);
      signal?.removeEventListener("abort", abort);
      inputFiles.clear();
      worker.terminate();
      return true;
    };
    const abort = () => {
      if (settled || abortRequested) return;
      abortRequested = true;
      terminalMessageReceived = true;
      if (startupTimer !== undefined) window.clearTimeout(startupTimer);
      worker.terminate();
      const rejectAfterOutputs = () => {
        if (finish()) reject(new DOMException(featureMessage(language, "video.messages.videoWorkerClient.videoProcessingWasCanceled"), "AbortError"));
      };
      void outputHandlers.wait().then(rejectAfterOutputs, rejectAfterOutputs);
    };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) {
      abort();
      return;
    }
    worker.onmessage = (event: MessageEvent) => {
      const data = event.data as {
        type: "ready" | "request-input-file" | "progress" | "output" | "result" | "error";
        fileId?: string;
        fileName?: string;
        progress?: number;
        message?: string;
        output?: VideoWorkerOutput;
        result?: VideoWorkerResult;
        error?: { message?: string; code?: string };
      };
      if (data.type === "ready") {
        if (started || settled) return;
        started = true;
        if (startupTimer !== undefined) window.clearTimeout(startupTimer);
        onProgress?.(1, featureMessage(language, "video.messages.videoWorkerClient.videoWorkspaceReadySendingTheJobList"));
        window.setTimeout(() => {
          if (settled) return;
          try {
            worker.postMessage({ type: "start", request: startRequest });
          } catch (error) {
            if (finish()) reject(new UserFacingVideoError(featureMessage(language, "video.messages.videoWorkerClient.unableToSendTheVideoJobListTo")));
          }
        }, 0);
        return;
      }
      if (data.type === "request-input-file") {
        const file = data.fileId ? inputFiles.get(data.fileId) : undefined;
        if (!file) {
          terminalMessageReceived = true;
          worker.terminate();
          const inputError = new UserFacingVideoError(featureMessage(language, "video.messages.videoWorkerClient.theBrowserFileReferenceForIsUnavailableSelect", { p0: data.fileName || featureMessage(language, "video.messages.videoWorkerClient.originalVideo") }));
          const rejectAfterOutputs = () => { if (finish()) reject(inputError); };
          void outputHandlers.wait().then(rejectAfterOutputs, rejectAfterOutputs);
          return;
        }
        try {
          worker.postMessage({ type: "input-file", fileId: data.fileId, file });
        } catch (error) {
          terminalMessageReceived = true;
          worker.terminate();
          const inputError = new UserFacingVideoError(featureMessage(language, "video.messages.videoWorkerClient.unableToSendTheFileReferenceToThe", { p0: file.name }));
          const rejectAfterOutputs = () => { if (finish()) reject(inputError); };
          void outputHandlers.wait().then(rejectAfterOutputs, rejectAfterOutputs);
        }
        return;
      }
      if (data.type === "progress") {
        if (terminalMessageReceived || settled) return;
        onProgress?.(data.progress ?? 0, resolveSafeWorkerMessage(data.message, language, "video.messages.videoWorkerClient.processingVideo"));
        return;
      }
      if (data.type === "output") {
        if (data.output) {
          const pendingOutput = outputHandlers.enqueue(async () => {
            if (settled) return;
            await onOutput?.(data.output!);
          });
          void pendingOutput.catch(() => {
            if (!finish()) return;
            reject(abortRequested
              ? new DOMException(featureMessage(language, "video.messages.videoWorkerClient.videoProcessingWasCanceled"), "AbortError")
              : new UserFacingVideoError(featureMessage(language, "video.messages.videoWorkerClient.unableToStoreTheCompletedVideoResult")));
          });
        }
        return;
      }
      if (terminalMessageReceived || settled) return;
      terminalMessageReceived = true;
      if (data.type === "result") {
        const result = data.result as VideoWorkerResult;
        void outputHandlers.wait().then(() => {
          if (!finish()) return;
          resolve({ ...result, warnings: result.warnings.map((warning) => resolveFeatureMessage(language, warning)) });
        }, () => {
          if (!finish()) return;
          reject(new UserFacingVideoError(featureMessage(language, "video.messages.videoWorkerClient.unableToStoreTheCompletedVideoResult")));
        });
      } else {
        const workerError = new UserFacingVideoError(resolveSafeWorkerMessage(data.error?.message, language, "video.messages.videoWorkerClient.anErrorOccurredWhileProcessingTheVideo"), data.error?.code);
        const rejectAfterOutputs = () => { if (finish()) reject(workerError); };
        void outputHandlers.wait().then(rejectAfterOutputs, rejectAfterOutputs);
      }
    };
    worker.onerror = (event) => {
      if (terminalMessageReceived || settled) return;
      terminalMessageReceived = true;
      const rejectAfterOutputs = () => {
        if (finish()) reject(new UserFacingVideoError(featureMessage(language, "video.messages.videoWorkerClient.unableToStartVideoProcessing")));
      };
      void outputHandlers.wait().then(rejectAfterOutputs, rejectAfterOutputs);
    };
    startupTimer = window.setTimeout(() => {
      if (!finish()) return;
      reject(new UserFacingVideoError(featureMessage(language, "video.messages.videoWorkerClient.theVideoWorkspaceDidNotStartWithin30")));
    }, 30_000);
  });
}

function resolveSafeWorkerMessage(message: string | undefined, language: AppLanguage, fallbackKey: string) {
  return message?.startsWith(FEATURE_MESSAGE_TOKEN_PREFIX)
    ? resolveFeatureMessage(language, message)
    : featureMessage(language, fallbackKey);
}
