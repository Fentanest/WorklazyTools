/// <reference lib="webworker" />

import { workerMessage } from "../../i18n/workerMessages.ts";
import { createVideoWorkerResult, createVideoOutputName, type VideoFileLabels } from "./videoProcessingShared.ts";
import {
  createVideoResultRandomAccessTarget,
  type VideoResultRandomAccessTarget,
} from "./videoResultStorage.worker.ts";
import {
  compareVideoStreamInputProfiles,
  type VideoStreamCopyMetrics,
  type VideoStreamCopyProbeResult,
} from "./videoStreamCopy.ts";
import {
  assessVideoWebCodecsSupport,
  assessVideoHybridSupport,
  createVideoWebCodecsAudioEncoderConfig,
  createVideoWebCodecsEncoderConfig,
  parsedVideoTrackFrameRate,
  resolveVideoWebCodecsBaseDimensions,
  resolveVideoWebCodecsFrameRate,
  resolveVideoWebCodecsOutputDimensions,
  type VideoWebCodecsMetrics,
  type VideoWebCodecsProbeResult,
} from "./videoWebCodecs.ts";
import type {
  VideoStreamJobDescriptor,
  VideoStreamPreflightRequest,
  VideoStreamRunRequest,
} from "./videoStreamWorkerClient.ts";
import type { VideoProgressStage } from "./videoProcessingProgress.ts";
import type { VideoProcessingFailureStage } from "./videoRouting.ts";
import type { VideoAudioMode, VideoTask } from "./types.ts";
import { capabilityProbeCause, parserProbeCause } from "./videoProbe.ts";
import { createVideoProgressCoalescer } from "./videoProgressCoalescer.ts";
import {
  collectedDolbyVisionBaseLayers,
  parseHybridAudio,
  parseInput,
  probeAssessment,
  type HybridAudioQueue,
  type ParsedInput,
  type VideoParsePurpose,
} from "./videoStreamMp4Parser.ts";
import {
  audioDecoderConfig,
  compareAudioProfiles,
  createMetrics,
  createWebCodecsMetrics,
  isAbortError,
  isQuotaError,
  isReasonError,
  throwIfAborted,
  validDescriptorFrameRate,
  videoDecoderConfig,
  VideoStreamingStageError,
} from "./videoStreamCodecUtils.ts";
import { muxJob } from "./videoStreamMuxer.ts";
import { encodeWebCodecsJob } from "./videoStreamEncode.ts";

const worker = self as DedicatedWorkerGlobalScope;
const progressCoalescer = createVideoProgressCoalescer(({ stage, completedUnits, totalUnits, message }) => {
  worker.postMessage({ type: "progress", stage, completedUnits, totalUnits, message });
});
const INPUT_REQUEST_TIMEOUT_MS = 60_000;

interface PendingInput {
  resolve: (file: File) => void;
  reject: (error: Error) => void;
  timeout: number;
}

const pendingInputs = new Map<string, PendingInput>();
const parsedInputCache = new Map<string, ParsedInput>();
let active = false;
let activeCopyMetrics: VideoStreamCopyMetrics | undefined;
let activeWebCodecsMetrics: VideoWebCodecsMetrics | undefined;
let activeAbortController: AbortController | undefined;
let activeFailureStage: Exclude<VideoProcessingFailureStage, "audio"> = "video-codec";

worker.onmessage = (event: MessageEvent) => {
  if (event.data?.type === "input-file") {
    const pending = pendingInputs.get(event.data.fileId);
    if (!pending || !(event.data.file instanceof File)) return;
    pendingInputs.delete(event.data.fileId);
    worker.clearTimeout(pending.timeout);
    pending.resolve(event.data.file);
    return;
  }
  if (event.data?.type === "cancel") {
    activeAbortController?.abort();
    for (const pending of pendingInputs.values()) {
      worker.clearTimeout(pending.timeout);
      pending.reject(new DOMException("Canceled", "AbortError"));
    }
    pendingInputs.clear();
    return;
  }
  if (active || (event.data?.type !== "preflight" && event.data?.type !== "start")) return;
  active = true;
  activeAbortController = new AbortController();
  void (event.data.type === "preflight"
    ? handlePreflight(event.data.request as VideoStreamPreflightRequest, activeAbortController.signal)
    : handleStart(event.data.request as VideoStreamRunRequest, activeAbortController.signal)
  ).catch((error) => {
    worker.postMessage({
      type: isAbortError(error) ? "canceled" : "error",
      failureStage: error instanceof VideoStreamingStageError ? error.stage : activeFailureStage,
    });
  }).finally(closeWorker);
};

worker.postMessage({ type: "ready" });

async function handlePreflight(request: VideoStreamPreflightRequest, signal: AbortSignal) {
  const probe = request.operation === "webcodecs"
    ? await inspectWebCodecsJob(request.job, request.task, signal)
    : request.operation === "hybrid"
      ? await inspectHybridJob(request.job, request.task, signal)
      : await inspectJob(request.job, request.audioMode, signal);
  worker.postMessage({ type: "preflight-result", probe });
}

async function handleStart(request: VideoStreamRunRequest, signal: AbortSignal) {
  activeFailureStage = request.operation === "stream-copy" ? "mux-write" : "video-codec";
  if ((request.task.container !== "mp4" && request.task.container !== "webm") || !request.resultStorage) {
    throw new Error("Unsupported streaming request");
  }
  if (request.operation === "webcodecs" || request.operation === "hybrid") {
    if (request.task.bitrate === "0" || (request.task.bitrate === "copy" && !(request.operation === "webcodecs" && request.task.videoMaskRanges?.length))) {
      throw new Error("Unsupported encoding request");
    }
    await handleWebCodecsStart(request, signal);
    return;
  }
  if (request.task.bitrate !== "copy") {
    throw new Error("Unsupported direct-copy request");
  }
  activeCopyMetrics = request.collectMetrics ? createMetrics() : undefined;
  const files = await requestJobFiles(request.job, Boolean(activeCopyMetrics), signal);
  const parsedInputs: ParsedInput[] = [];
  let metadataCompleted = 0;
  const metadataTotal = Math.max(1, files.reduce((total, file) => total + file.size, 0));
  const copyAudioMode = request.hybridAudioBuffer ? "remove" : request.task.audioMode;
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index];
    throwIfAborted(signal);
    const parsed = await parseInputCached(
      request.job.inputs[index].fileId,
      file,
      "stream-copy",
      copyAudioMode,
      (logicalPosition) => {
      reportProgress(
        "demux",
        metadataCompleted + logicalPosition,
        metadataTotal,
        workerMessage(request.language, "video.messages.video.checkingSourceForDirectCopy", { p0: index + 1, p1: files.length }),
      );
      },
      signal,
      false,
      activeCopyMetrics,
    );
    parsedInputs.push(parsed);
    metadataCompleted += file.size;
  }
  if (!compareVideoStreamInputProfiles(parsedInputs.map((input) => input.profile), copyAudioMode === "copy")) {
    throw new Error("Input track profiles do not match");
  }
  reportProgress("demux", metadataTotal, metadataTotal, workerMessage(request.language, "video.messages.video.sourceTracksReady"));
  reportProgress("decode", 1, 1, workerMessage(request.language, "video.messages.video.copyingWithoutChangingPictureQuality"));
  reportProgress("encode", 1, 1, workerMessage(request.language, "video.messages.video.copyingWithoutChangingPictureQuality"));

  const outputName = createVideoOutputName(request.job.name, request.task, request.job.mode === "concat", request.fileLabels as VideoFileLabels);
  let writtenBytes = 0;
  let target: VideoResultRandomAccessTarget | undefined;
  try {
    activeFailureStage = "quota";
    try {
      target = await createVideoResultRandomAccessTarget(
        request.resultStorage,
        outputName,
        request.estimatedOutputBytes,
        (cumulativeBytes, _position, byteLength) => {
          if (activeCopyMetrics) {
            activeCopyMetrics.outputCumulativeBytesMonotonic &&= cumulativeBytes >= activeCopyMetrics.outputLastCumulativeBytes;
            activeCopyMetrics.outputLastCumulativeBytes = cumulativeBytes;
            activeCopyMetrics.outputWriteCalls += 1;
            activeCopyMetrics.maxOutputWriteBytes = Math.max(activeCopyMetrics.maxOutputWriteBytes, byteLength);
          }
          writtenBytes = cumulativeBytes;
          reportProgress(
            "write",
            writtenBytes,
            Math.max(request.estimatedOutputBytes, writtenBytes),
            workerMessage(request.language, "video.messages.video.savingCompletedVideoProgressively"),
          );
        },
      );
    } catch (error) {
      throw new VideoStreamingStageError(isQuotaError(error) ? "quota" : "mux-write");
    }
    activeFailureStage = "mux-write";
    const output = await muxJob(request, parsedInputs, target, {
      signal,
      metrics: activeCopyMetrics,
      reportProgress,
    });
    if (activeCopyMetrics) activeCopyMetrics.outputFileSize = output.size;
    worker.postMessage({ type: "output", output });
    worker.postMessage({
      type: "result",
      result: {
        ...createVideoWorkerResult(1, request.task, (key, values) => workerMessage(request.language, key, values)),
        metrics: activeCopyMetrics,
      },
    });
  } catch (error) {
    await target?.discard().catch(() => undefined);
    throw error;
  }
}

async function inspectWebCodecsJob(
  job: VideoStreamJobDescriptor,
  task: Extract<VideoTask, { kind: "encode" }>,
  signal?: AbortSignal,
): Promise<VideoWebCodecsProbeResult> {
  try {
    const videoMaskNeedsEncode = Boolean(task.videoMaskRanges?.length);
    const webmVp9Encode = task.container === "webm" && task.codec === "vp9" && task.bitrate !== "copy" && task.audioMode !== "copy";
    if ((task.container !== "mp4" && !webmVp9Encode) || (task.bitrate === "copy" && !videoMaskNeedsEncode) || task.bitrate === "0" || (task.container === "mp4" && task.codec === "vp9")) {
      return { compatible: false, reasonCode: "INPUT_UNSUPPORTED" };
    }
    if (job.mode === "concat" && job.inputs.some((input) => !validDescriptorFrameRate(input.frameRate))) {
      return {
        compatible: false,
        reasonCode: "CONCAT_FRAME_RATE_UNAVAILABLE",
        cause: capabilityProbeCause("CONCAT_FRAME_RATE_UNAVAILABLE"),
      };
    }
    const files = await requestJobFiles(job, false, signal);
    const inputs: ParsedInput[] = [];
    for (let index = 0; index < files.length; index += 1) {
      throwIfAborted(signal);
      const file = files[index];
      inputs.push(await parseInputCached(
        job.inputs[index].fileId,
        file,
        "encode",
        task.audioMode,
        undefined,
        signal,
        task.container === "webm",
      ));
    }
    const support = await assessParsedWebCodecsSupport(job, task, inputs);
    const audioAlternatives = support.compatible ? undefined : {
      remove: task.audioMode === "remove"
        ? undefined
        : probeAssessment(await assessParsedWebCodecsSupport(job, { ...task, audioMode: "remove" }, inputs)),
      encode: task.audioMode === "remove"
        ? undefined
        : probeAssessment(await assessParsedHybridAlternativeSupport(job, task, inputs, task.audioMode === "encode" && !inputs.some((input) => input.audioReasonCode))),
    };
    return {
      ...support,
      sourceAudioBitratesBps: inputs.map((input) => input.sourceAudio?.bitrateBps ?? (input.sourceAudio ? undefined : null)),
      dvBaseLayer: collectedDolbyVisionBaseLayers(inputs),
      audioAlternatives,
    };
  } catch (error) {
    if (isAbortError(error)) throw error;
    const reasonCode = isReasonError(error) ? error.reasonCode : "NOT_ISO_BMFF";
    return { compatible: false, reasonCode: "INPUT_UNSUPPORTED", cause: parserProbeCause(reasonCode) };
  }
}

async function inspectHybridJob(
  job: VideoStreamJobDescriptor,
  task: Extract<VideoTask, { kind: "encode" }>,
  signal?: AbortSignal,
) {
  try {
    if (task.audioMode !== "encode" || task.container !== "mp4" || task.bitrate === "copy" || task.bitrate === "0" || task.codec === "vp9") {
      return { compatible: false, reasonCode: "INPUT_UNSUPPORTED" } as const;
    }
    if (job.mode === "concat" && job.inputs.some((input) => !validDescriptorFrameRate(input.frameRate))) {
      return {
        compatible: false,
        reasonCode: "CONCAT_FRAME_RATE_UNAVAILABLE",
        cause: capabilityProbeCause("CONCAT_FRAME_RATE_UNAVAILABLE"),
      } as const;
    }
    const files = await requestJobFiles(job, false, signal);
    const inputs: ParsedInput[] = [];
    for (let index = 0; index < files.length; index += 1) {
      inputs.push(await parseInputCached(job.inputs[index].fileId, files[index], "hybrid", "hybrid", undefined, signal));
    }
    const baseDimensions = resolveVideoWebCodecsBaseDimensions(job, task);
    const frameRate = resolveVideoWebCodecsFrameRate(
      job,
      inputs.map((input) => parsedVideoTrackFrameRate(input.video.samples)).filter((value): value is number => value !== undefined),
    );
    const firstAudio = inputs[0]?.sourceAudio;
    if (!baseDimensions || !frameRate) return { compatible: false, reasonCode: "CONCAT_FRAME_RATE_UNAVAILABLE" } as const;
    const [width, height] = resolveVideoWebCodecsOutputDimensions(baseDimensions, task.rotation);
    const support = await assessVideoHybridSupport({
      videoDecoderConfigs: inputs.map(videoDecoderConfig),
      videoEncoderConfig: createVideoWebCodecsEncoderConfig(task, width, height, frameRate),
      audioEncoderConfig: firstAudio
        ? createVideoWebCodecsAudioEncoderConfig(task, firstAudio.sampleRate, firstAudio.channelCount, job.mode === "concat")
        : undefined,
      hasAudio: inputs.every((input) => Boolean(input.sourceAudio)),
    });
    return {
      ...support,
      sourceAudioBitratesBps: inputs.map((input) => input.sourceAudio?.bitrateBps ?? (input.sourceAudio ? undefined : null)),
      dvBaseLayer: collectedDolbyVisionBaseLayers(inputs),
    };
  } catch (error) {
    if (isAbortError(error)) throw error;
    const reasonCode = isReasonError(error) ? error.reasonCode : "NOT_ISO_BMFF";
    return { compatible: false, reasonCode: "INPUT_UNSUPPORTED", cause: parserProbeCause(reasonCode) } as const;
  }
}

async function assessParsedWebCodecsSupport(
  job: VideoStreamJobDescriptor,
  task: Extract<VideoTask, { kind: "encode" }>,
  inputs: readonly ParsedInput[],
) {
  if (task.audioMode !== "remove") {
    const audioReasonCode = inputs.find((input) => input.audioReasonCode)?.audioReasonCode;
    if (audioReasonCode) {
      return {
        compatible: false,
        reasonCode: "INPUT_UNSUPPORTED",
        cause: parserProbeCause(audioReasonCode),
      } as const;
    }
  }
  const baseDimensions = resolveVideoWebCodecsBaseDimensions(job, task);
  const measuredFrameRates = inputs.map((input) => parsedVideoTrackFrameRate(input.video.samples));
  const frameRate = resolveVideoWebCodecsFrameRate(job, measuredFrameRates.filter((value): value is number => value !== undefined));
  if (!baseDimensions || !frameRate) return { compatible: false, reasonCode: "CONCAT_FRAME_RATE_UNAVAILABLE" } as const;
  const [outputWidth, outputHeight] = resolveVideoWebCodecsOutputDimensions(baseDimensions, task.rotation);
  const audioPresenceMatches = inputs.every((input) => Boolean(input.audio) === Boolean(inputs[0]?.audio));
  const audioTracksCompatible = audioPresenceMatches && (
    task.audioMode !== "copy" || job.mode !== "concat" || compareAudioProfiles(inputs)
  );
  const firstAudio = inputs[0]?.profile.audio;
  const audioEncoderConfig = firstAudio
    ? createVideoWebCodecsAudioEncoderConfig(task, firstAudio.sampleRate!, firstAudio.channelCount!, job.mode === "concat")
    : undefined;
  return assessVideoWebCodecsSupport({
    videoDecoderConfigs: inputs.map(videoDecoderConfig),
    videoEncoderConfig: createVideoWebCodecsEncoderConfig(task, outputWidth, outputHeight, frameRate),
    audioMode: task.audioMode,
    audioDecoderConfigs: task.audioMode === "encode"
      ? inputs.flatMap((input) => input.profile.audio ? [audioDecoderConfig(input.profile.audio)] : [])
      : [],
    audioEncoderConfig,
    audioTracksCompatible: task.audioMode === "remove" ? true : audioTracksCompatible,
  });
}

async function assessParsedHybridAlternativeSupport(
  job: VideoStreamJobDescriptor,
  task: Extract<VideoTask, { kind: "encode" }>,
  inputs: readonly ParsedInput[],
  requireAudioEncoderUnsupported: boolean,
) {
  if (!requireAudioEncoderUnsupported) return inspectParsedHybridSupport(job, task, inputs);
  const baseDimensions = resolveVideoWebCodecsBaseDimensions(job, task);
  const frameRate = resolveVideoWebCodecsFrameRate(
    job,
    inputs.map((input) => parsedVideoTrackFrameRate(input.video.samples)).filter((value): value is number => value !== undefined),
  );
  const firstAudio = inputs[0]?.sourceAudio;
  if (!baseDimensions || !frameRate) {
    return {
      compatible: false,
      reasonCode: "CONCAT_FRAME_RATE_UNAVAILABLE",
      cause: capabilityProbeCause("CONCAT_FRAME_RATE_UNAVAILABLE"),
    } as const;
  }
  const [width, height] = resolveVideoWebCodecsOutputDimensions(baseDimensions, task.rotation);
  return assessVideoHybridSupport({
    videoDecoderConfigs: inputs.map(videoDecoderConfig),
    videoEncoderConfig: createVideoWebCodecsEncoderConfig(task, width, height, frameRate),
    audioEncoderConfig: firstAudio
      ? createVideoWebCodecsAudioEncoderConfig(task, firstAudio.sampleRate, firstAudio.channelCount, job.mode === "concat")
      : undefined,
    hasAudio: inputs.every((input) => Boolean(input.sourceAudio)),
  });
}

async function inspectParsedHybridSupport(
  job: VideoStreamJobDescriptor,
  task: Extract<VideoTask, { kind: "encode" }>,
  inputs: readonly ParsedInput[],
) {
  const baseDimensions = resolveVideoWebCodecsBaseDimensions(job, task);
  const frameRate = resolveVideoWebCodecsFrameRate(
    job,
    inputs.map((input) => parsedVideoTrackFrameRate(input.video.samples)).filter((value): value is number => value !== undefined),
  );
  const firstAudio = inputs[0]?.sourceAudio;
  if (!baseDimensions || !frameRate) return { compatible: false, reasonCode: "CONCAT_FRAME_RATE_UNAVAILABLE" } as const;
  const [width, height] = resolveVideoWebCodecsOutputDimensions(baseDimensions, task.rotation);
  const videoSupport = await assessVideoWebCodecsSupport({
    videoDecoderConfigs: inputs.map(videoDecoderConfig),
    videoEncoderConfig: createVideoWebCodecsEncoderConfig(task, width, height, frameRate),
    audioMode: "remove",
    audioDecoderConfigs: [],
    audioTracksCompatible: true,
  });
  if (!videoSupport.compatible) return videoSupport;
  return firstAudio && inputs.every((input) => Boolean(input.sourceAudio))
    ? { compatible: true, reasonCode: "READY" } as const
    : {
        compatible: false,
        reasonCode: "AUDIO_TRACK_UNAVAILABLE",
        cause: capabilityProbeCause("AUDIO_TRACK_UNAVAILABLE"),
      } as const;
}

async function handleWebCodecsStart(request: VideoStreamRunRequest, signal: AbortSignal) {
  activeWebCodecsMetrics = request.collectMetrics ? createWebCodecsMetrics() : undefined;
  const files = await requestJobFiles(request.job, Boolean(activeWebCodecsMetrics), signal);
  const parsedInputs: ParsedInput[] = [];
  let metadataCompleted = 0;
  const metadataTotal = Math.max(1, files.reduce((total, file) => total + file.size, 0));
  for (let index = 0; index < files.length; index += 1) {
    throwIfAborted(signal);
    const parsed = await parseInputCached(
      request.job.inputs[index].fileId,
      files[index],
      request.operation === "hybrid" ? "hybrid" : "encode",
      request.operation === "hybrid" ? "hybrid" : request.task.audioMode,
      (logicalPosition) => {
      reportProgress(
        "demux",
        metadataCompleted + logicalPosition,
        metadataTotal,
        workerMessage(request.language, "video.messages.video.checkingSourceForEncoding", { p0: index + 1, p1: files.length }),
      );
      },
      signal,
      request.task.container === "webm",
      activeWebCodecsMetrics,
    );
    parsedInputs.push(parsed);
    metadataCompleted += files[index].size;
  }
  const support = request.operation === "hybrid"
    ? await inspectParsedHybridSupport(request.job, request.task, parsedInputs)
    : await assessParsedWebCodecsSupport(request.job, request.task, parsedInputs);
  if (!support.compatible) throw new Error(support.reasonCode);
  reportProgress("demux", metadataTotal, metadataTotal, workerMessage(request.language, "video.messages.video.sourceReadyForEncoding"));

  const outputName = createVideoOutputName(request.job.name, request.task, request.job.mode === "concat", request.fileLabels as VideoFileLabels);
  let target: VideoResultRandomAccessTarget | undefined;
  try {
    activeFailureStage = "quota";
    try {
      target = await createVideoResultRandomAccessTarget(
        request.resultStorage!,
        outputName,
        request.estimatedOutputBytes,
        (cumulativeBytes, _position, byteLength) => {
          if (activeWebCodecsMetrics) {
            activeWebCodecsMetrics.outputCumulativeBytesMonotonic &&= cumulativeBytes >= activeWebCodecsMetrics.outputLastCumulativeBytes;
            activeWebCodecsMetrics.outputLastCumulativeBytes = cumulativeBytes;
            activeWebCodecsMetrics.outputWriteCalls += 1;
            activeWebCodecsMetrics.maxOutputWriteBytes = Math.max(activeWebCodecsMetrics.maxOutputWriteBytes, byteLength);
          }
          reportProgress(
            "write",
            cumulativeBytes,
            Math.max(request.estimatedOutputBytes, cumulativeBytes),
            workerMessage(request.language, "video.messages.video.savingCompletedVideoProgressively"),
          );
        },
      );
    } catch (error) {
      throw new VideoStreamingStageError(isQuotaError(error) ? "quota" : "mux-write");
    }
    let hybridAudioQueue: HybridAudioQueue | undefined;
    if (request.operation === "hybrid") {
      if (!request.hybridAudioBuffer) throw new Error("Hybrid audio is unavailable");
      activeFailureStage = "audio-demux";
      try {
        hybridAudioQueue = await parseHybridAudio(new File([request.hybridAudioBuffer], "hybrid-audio.m4a", { type: "audio/mp4" }), signal, activeWebCodecsMetrics);
      } catch (error) {
        if (isAbortError(error)) throw error;
        throw new VideoStreamingStageError("audio-demux");
      }
      request.hybridAudioBuffer = undefined;
    }
    activeFailureStage = "video-codec";
    const output = await encodeWebCodecsJob(request, parsedInputs, target, signal, hybridAudioQueue, {
      metrics: activeWebCodecsMetrics,
      reportProgress,
      setFailureStage: (stage) => {
        activeFailureStage = stage;
      },
    });
    if (activeWebCodecsMetrics) activeWebCodecsMetrics.outputFileSize = output.size;
    worker.postMessage({ type: "output", output });
    worker.postMessage({
      type: "result",
      result: {
        ...createVideoWorkerResult(1, request.task, (key, values) => workerMessage(request.language, key, values)),
        metrics: activeWebCodecsMetrics,
      },
    });
  } catch (error) {
    await target?.discard().catch(() => undefined);
    throw error;
  }
}

async function inspectJob(job: VideoStreamJobDescriptor, audioMode: VideoAudioMode, signal?: AbortSignal): Promise<VideoStreamCopyProbeResult> {
  try {
    const files = await requestJobFiles(job, false, signal);
    const inputs: ParsedInput[] = [];
    for (let index = 0; index < files.length; index += 1) {
      inputs.push(await parseInputCached(job.inputs[index].fileId, files[index], "stream-copy", audioMode, undefined, signal));
    }
    const removeCompatible = compareVideoStreamInputProfiles(inputs.map((input) => input.profile), false);
    const anyHasAudio = inputs.some((input) => Boolean(input.audio || input.audioReasonCode || input.sourceAudio));
    const removeAlternative = { remove: { compatible: removeCompatible } };
    const audioAlternatives = audioMode === "copy" && removeCompatible && anyHasAudio
      ? { ...removeAlternative, encode: { compatible: true } }
      : removeAlternative;
    const audioReasonCode = audioMode === "copy" ? inputs.find((input) => input.audioReasonCode)?.audioReasonCode : undefined;
    if (audioReasonCode) {
      return {
        compatible: false,
        reasonCode: audioReasonCode,
        cause: parserProbeCause(audioReasonCode),
        audioAlternatives,
      };
    }
    if (!compareVideoStreamInputProfiles(inputs.map((input) => input.profile), audioMode === "copy")) {
      return {
        compatible: false,
        reasonCode: "CONCAT_TRACK_MISMATCH",
        cause: parserProbeCause("CONCAT_TRACK_MISMATCH"),
        audioAlternatives,
      };
    }
    return {
      compatible: true,
      codec: inputs[0].profile.codec,
      reasonCode: "READY",
      sourceAudioBitratesBps: inputs.map((input) => input.audio ? input.audio.bitrateBps : null),
    };
  } catch (error) {
    if (isAbortError(error)) throw error;
    const reasonCode = isReasonError(error) ? error.reasonCode : "NOT_ISO_BMFF";
    return { compatible: false, reasonCode, cause: parserProbeCause(reasonCode) };
  }
}

async function parseInputCached(
  fileId: string,
  file: File,
  purpose: VideoParsePurpose,
  audioMode: VideoAudioMode | "hybrid",
  onProgress?: (logicalPosition: number) => void,
  signal?: AbortSignal,
  allowLeadingEmptyEdit = false,
  metrics?: VideoStreamCopyMetrics | VideoWebCodecsMetrics,
): Promise<ParsedInput> {
  const cacheKey = `${fileId}:${allowLeadingEmptyEdit ? "empty-edit" : "strict"}`;
  const cached = parsedInputCache.get(cacheKey);
  if (cached) {
    onProgress?.(file.size);
    return cached;
  }
  const parsed = await parseInput(file, purpose, audioMode, onProgress, signal, allowLeadingEmptyEdit, metrics);
  parsedInputCache.set(cacheKey, parsed);
  return parsed;
}

async function requestJobFiles(job: VideoStreamJobDescriptor, instrumentWholeReads = false, signal?: AbortSignal) {
  const files: File[] = [];
  for (const input of job.inputs) {
    throwIfAborted(signal);
    const file = await requestInputFile(input.fileId, input.fileName);
    if (instrumentWholeReads) instrumentWholeFileArrayBuffer(file);
    files.push(file);
  }
  return files;
}

function requestInputFile(fileId: string, fileName: string) {
  return new Promise<File>((resolve, reject) => {
    const timeout = worker.setTimeout(() => {
      pendingInputs.delete(fileId);
      reject(new Error("Input file request timed out"));
    }, INPUT_REQUEST_TIMEOUT_MS);
    pendingInputs.set(fileId, { resolve, reject, timeout });
    worker.postMessage({ type: "request-input-file", fileId, fileName });
  });
}

function reportProgress(stage: VideoProgressStage, completedUnits: number, totalUnits: number, message: string, explicitCompletion = false) {
  progressCoalescer.report(stage, completedUnits, totalUnits, message, explicitCompletion);
}

function closeWorker() {
  for (const pending of pendingInputs.values()) {
    worker.clearTimeout(pending.timeout);
    pending.reject(new Error("Video operation ended"));
  }
  pendingInputs.clear();
  activeAbortController = undefined;
  worker.close();
}

function instrumentWholeFileArrayBuffer(file: File) {
  const original = file.arrayBuffer.bind(file);
  try {
    Object.defineProperty(file, "arrayBuffer", {
      configurable: true,
      value: () => {
        const metrics = activeCopyMetrics || activeWebCodecsMetrics;
        if (metrics) metrics.inputWholeArrayBufferCalls += 1;
        return original();
      },
    });
  } catch {
    // This optional counter does not alter the bounded File.slice() production read path.
  }
}
