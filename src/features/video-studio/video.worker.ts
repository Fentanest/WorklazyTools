/// <reference lib="webworker" />

import { FFmpeg, FFFSType } from "@ffmpeg/ffmpeg";

import type {
  VideoAudioMaskRange,
  VideoMaskRange,
  VideoOutputJob,
  VideoResultStorageSession,
  VideoTask,
  VideoWorkerInput,
} from "./types";
import { UserFacingVideoError } from "./videoErrors";
import { probeMp4VideoTrackSignature } from "./videoMp4Probe";
import {
  analyzeConcatAudioNormalization,
  appendVideoEncodeAudioArguments,
  areCopyConcatVideoStreamsCompatible,
  appendVideoRateControl,
  createConcatSegmentAudioEncoderArguments,
  createGifConcatSegmentFilter,
  createGifFilter,
  createSilentAudioInputArguments,
  createVideoConcatFinalArguments,
  extractVideoParameterSetSignature,
  createVideoMaskFilter,
  even,
  isSmartBitratePreset,
  outputDimensionsForSource,
  parseFfmpegFrameRateFromLogs,
  parseFfmpegInputStreamInfo,
  resolveAudioSampleRate,
  resolveConcatFrameRate,
  resolveConcatSegmentFormat,
  resolveSmartVideoBitrate,
  resolveVideoEncodingThreadCount,
  shouldUsePcmConcatAudio,
  type CopyConcatMp4VideoSignature,
  type FfmpegInputStreamInfo,
  type VideoConcatSegmentFormat,
} from "./videoEncoding";
import { taskForVideoJob } from "./videoOutputEstimate.ts";
import { createAudioConcatFfmpegArguments, createAudioMaskFilterGraph } from "./videoHybridAudio.ts";
import { resolveMaskRangesForInput } from "./videoRanges.ts";
import { resolveVideoFfmpegRuntimeUrls } from "./videoFfmpegRuntime.ts";
import { offloadConcatSegment, withMountedConcatSegments, type ConcatSegmentBlob } from "./videoConcatSegments";
import { workerMessage as featureMessage } from "../../i18n/workerMessages";
import { persistVideoWorkerResult } from "./videoResultStorage.worker";
import {
  createVideoOutputName,
  createVideoWorkerResult,
  getVideoOutputMimeType,
  normalizeVideoProcessingError,
  type VideoFileLabels,
} from "./videoProcessingShared";

const worker = self as unknown as DedicatedWorkerGlobalScope;

interface ProgressStage {
  start: number;
  end: number;
  duration: number;
  label: string;
  startedAt: number;
  lastRatio: number;
  lastSampleAt: number;
  smoothedRate: number;
  sampleCount: number;
}

type VideoWorkerInputDescriptor = Omit<VideoWorkerInput, "file"> & { fileId: string };
interface VideoWorkerOutputJobDescriptor {
  name: string;
  mode: "individual" | "concat";
  inputs: VideoWorkerInputDescriptor[];
  audioModeOverride?: "remove" | "encode";
  forceReencode?: boolean;
  audioMaskRanges?: VideoAudioMaskRange[];
  audioMaskStyle?: "mute" | "bleep";
  videoMaskRanges?: VideoMaskRange[];
  videoMaskStyle?: "blackout" | "freeze";
}
interface VideoWorkerStartRequest {
  mode: "batch";
  jobs: VideoWorkerOutputJobDescriptor[];
  task: VideoTask;
  language: "ko" | "en";
  fileLabels: VideoFileLabels;
  resultStorage?: VideoResultStorageSession;
}
type VideoWorkerCommand =
  | { type: "start"; request: VideoWorkerStartRequest }
  | { type: "input-file"; fileId: string; file: File };

const pendingInputFiles = new Map<string, { resolve: (file: File) => void; reject: (error: Error) => void }>();
let processing = false;
let currentLanguage: "ko" | "en" = "ko";
let currentFileLabels: VideoFileLabels = { concatenated: "concatenated", passthrough: "passthrough", converted: "converted", animation: "animation", audio: "audio" };

worker.onmessage = (event: MessageEvent<VideoWorkerCommand>) => {
  const command = event.data;
  if (command.type === "input-file") {
    const pending = pendingInputFiles.get(command.fileId);
    if (!pending) return;
    pendingInputFiles.delete(command.fileId);
    if (command.file instanceof File && command.file.size > 0) pending.resolve(command.file);
    else pending.reject(new Error(featureMessage(currentLanguage, "video.messages.video.theSourceVideoIsEmptyOrBrowserFile")));
    return;
  }
  if (command.type === "start") {
    currentLanguage = command.request.language === "en" ? "en" : "ko";
    currentFileLabels = command.request.fileLabels;
    if (processing) {
      worker.postMessage({ type: "error", error: { message: featureMessage(currentLanguage, "video.messages.video.aVideoJobIsAlreadyRunning"), code: "VIDEO_WORKER_BUSY" } });
      return;
    }
    processing = true;
    void processRequest(command.request);
  }
};

worker.postMessage({ type: "ready" });

async function processRequest(request: VideoWorkerStartRequest) {
  let ffmpeg: FFmpeg | undefined;
  const temporaryFiles = new Set<string>();
  const mountedDirectories = new Set<string>();
  let progressStage = createProgressStage(28, 90, 1, featureMessage(currentLanguage, "video.messages.video.processing"));
  let lastProgress = -1;
  let lastProgressAt = 0;
  const ffmpegDiagnostics: string[] = [];

  const reportFfmpegProgress = ({ progress: rawProgress, time }: { progress: number; time: number }) => {
    const timeProgress = progressStage.duration > 0 && time > 0 ? time / 1_000_000 / progressStage.duration : 0;
    const ratio = clamp(timeProgress > 0 ? timeProgress : rawProgress || 0, 0, 1);
    const value = Math.round(progressStage.start + ratio * (progressStage.end - progressStage.start));
    const now = performance.now();
    if (value === lastProgress || (now - lastProgressAt < 250 && value < progressStage.end)) return;
    lastProgress = value;
    lastProgressAt = now;
    const remaining = estimateStageRemaining(progressStage, ratio, now);
    const eta = remaining === undefined ? (ratio >= 0.04 ? featureMessage(currentLanguage, "video.messages.video.estimatingTimeRemaining") : "") : featureMessage(currentLanguage, "video.messages.video.aboutForThisStage", { p0: formatDuration(remaining) });
    progress(value, featureMessage(currentLanguage, "video.messages.video.progressWithEta", {
      p0: progressStage.label,
      p1: Math.round(ratio * 100),
      p2: eta,
    }));
  };
  const collectFfmpegDiagnostic = ({ message }: { message: string }) => {
    if (!message) return;
    ffmpegDiagnostics.push(message);
    if (ffmpegDiagnostics.length > 80) ffmpegDiagnostics.splice(0, ffmpegDiagnostics.length - 80);
  };
  try {
    const createFfmpeg = () => {
      const instance = new FFmpeg();
      instance.on("progress", reportFfmpegProgress);
      instance.on("log", collectFfmpegDiagnostic);
      return instance;
    };
    ffmpeg = createFfmpeg();
    validateRequest(request);
    progress(3, featureMessage(currentLanguage, "video.messages.video.loadingTheVideoEngineTheFirstRunMay"));
    const runtimeUrls = resolveVideoFfmpegRuntimeUrls(import.meta.env.BASE_URL, worker.location.origin, worker.location.pathname);
    const multiThreadCandidate = worker.crossOriginIsolated && typeof SharedArrayBuffer !== "undefined" && worker.navigator.hardwareConcurrency > 1;
    let multiThreaded = false;
    try {
      await ffmpeg.load({
        coreURL: runtimeUrls.primary.singleCoreURL,
        wasmURL: runtimeUrls.primary.singleWasmURL,
        classWorkerURL: runtimeUrls.primary.classWorkerURL,
      });
    } catch {
      ffmpeg.terminate();
      ffmpeg = createFfmpeg();
      progress(7, featureMessage(currentLanguage, "video.messages.video.multiThreadStartupFailedSwitchingToCompatibilityMode"));
      let loadedLegacy = false;
      if (multiThreadCandidate) {
        try {
          await ffmpeg.load({
            coreURL: runtimeUrls.legacy.multiCoreURL,
            wasmURL: runtimeUrls.legacy.multiWasmURL,
            workerURL: runtimeUrls.legacy.multiWorkerURL,
            classWorkerURL: runtimeUrls.legacy.classWorkerURL,
          });
          multiThreaded = true;
          loadedLegacy = true;
        } catch {
          ffmpeg.terminate();
          ffmpeg = createFfmpeg();
        }
      }
      if (!loadedLegacy) {
        await ffmpeg.load({
          coreURL: runtimeUrls.legacy.singleCoreURL,
          wasmURL: runtimeUrls.legacy.singleWasmURL,
          classWorkerURL: runtimeUrls.legacy.classWorkerURL,
        });
      }
    }
    progress(20, featureMessage(currentLanguage, "video.messages.video.engineReadyPreparingGroupOutputs", { p0: featureMessage(currentLanguage, multiThreaded ? "video.messages.video.engineMultiThreaded" : "video.messages.video.engineSingleThreaded") }));

    const jobDurations = request.jobs.map(jobDuration);
    const totalJobDuration = jobDurations.reduce((sum, duration) => sum + duration, 0);
    let completedJobDuration = 0;
    for (let jobIndex = 0; jobIndex < request.jobs.length; jobIndex += 1) {
      const job = request.jobs[jobIndex];
      const jobTask = taskForVideoJob(request.task, job as unknown as VideoOutputJob);
      const jobStart = 23 + (completedJobDuration / totalJobDuration) * 67;
      const jobEnd = 23 + ((completedJobDuration + jobDurations[jobIndex]) / totalJobDuration) * 67;
      const result = await processJob(ffmpeg, job, jobTask, jobIndex, temporaryFiles, mountedDirectories, multiThreaded, (ratioStart, ratioEnd, duration, label) => {
        progressStage = createProgressStage(
          jobStart + (jobEnd - jobStart) * ratioStart,
          jobStart + (jobEnd - jobStart) * ratioEnd,
          duration,
          label,
        );
        lastProgress = -1;
        progress(progressStage.start, featureMessage(currentLanguage, "video.messages.video.preparing", { p0: label }));
      });
      completedJobDuration += jobDurations[jobIndex];
      const storedResult = await persistVideoWorkerResult(
        result.bytes,
        result.name,
        getVideoOutputMimeType(result.name),
        request.resultStorage,
      );
      worker.postMessage({
        type: "output",
        output: storedResult.output,
      }, storedResult.transfer);
      progress(
        23 + (completedJobDuration / totalJobDuration) * 67,
        featureMessage(currentLanguage, "video.messages.video.resultReadyCheckingTheNextJob", { p0: jobIndex + 1, p1: request.jobs.length }),
      );
    }

    const result = createVideoWorkerResult(request.jobs.length, request.task, (key, values) => featureMessage(currentLanguage, key, values));
    progress(100, featureMessage(currentLanguage, "video.messages.video.resultsCreated", { p0: result.outputCount }));
    worker.postMessage({ type: "result", result });
  } catch (error) {
    worker.postMessage({
      type: "error",
      error: normalizeVideoProcessingError(error, ffmpegDiagnostics, (key, values) => featureMessage(currentLanguage, key, values)),
    });
  } finally {
    pendingInputFiles.forEach(({ reject }) => reject(new Error(featureMessage(currentLanguage, "video.messages.video.sourceFileAttachmentWasCanceledBecauseTheVideo"))));
    pendingInputFiles.clear();
    for (const name of temporaryFiles) await ffmpeg?.deleteFile(name).catch(() => undefined);
    for (const directory of mountedDirectories) {
      await ffmpeg?.unmount(directory).catch(() => undefined);
      await ffmpeg?.deleteDir(directory).catch(() => undefined);
    }
    ffmpeg?.terminate();
    worker.close();
  }
}

async function processJob(
  ffmpeg: FFmpeg,
  job: VideoWorkerOutputJobDescriptor,
  task: VideoTask,
  jobIndex: number,
  temporaryFiles: Set<string>,
  mountedDirectories: Set<string>,
  multiThreaded: boolean,
  setStage: (start: number, end: number, duration: number, label: string) => void,
) {
  const inputNames: string[] = [];
  const jobDirectories: string[] = [];
  const mountedInputNames = new Map<string, string>();
  const mountedInputFiles = new Map<string, File>();
  const existingTemporaryFiles = new Set(temporaryFiles);
  try {
    for (let inputIndex = 0; inputIndex < job.inputs.length; inputIndex += 1) {
      const input = job.inputs[inputIndex];
      const connectionStart = 0.01 + (inputIndex / job.inputs.length) * 0.04;
      const connectionEnd = 0.01 + ((inputIndex + 1) / job.inputs.length) * 0.04;
      setStage(connectionStart, connectionEnd, 1, featureMessage(currentLanguage, "video.messages.video.attachingSourceFile", { p0: job.name, p1: inputIndex + 1, p2: job.inputs.length }));
      const existingInputName = mountedInputNames.get(input.fileId);
      if (existingInputName) {
        inputNames.push(existingInputName);
        continue;
      }
      const sourceName = `input.${sanitizeExtension(getExtension(input.fileName) || "mp4")}`;
      const mountPoint = `/worklazy-input-${jobIndex}-${jobDirectories.length}`;
      const inputName = `${mountPoint}/${sourceName}`;
      jobDirectories.push(mountPoint);
      const file = await requestInputFile(input.fileId, input.fileName);
      await ffmpeg.createDir(mountPoint);
      const mounted = await ffmpeg.mount(FFFSType.WORKERFS, { blobs: [{ name: sourceName, data: file }] }, mountPoint);
      if (!mounted) throw new Error(featureMessage(currentLanguage, "video.messages.video.thisBrowserSVideoEngineCannotAttachLarge"));
      mountedDirectories.add(mountPoint);
      mountedInputNames.set(input.fileId, inputName);
      mountedInputFiles.set(inputName, file);
      inputNames.push(inputName);
    }

    if (job.mode === "individual") {
      const input = job.inputs[0];
      const outputName = createVideoOutputName(job.name || input.fileName, task, false, currentFileLabels);
      temporaryFiles.add(outputName);
      setStage(0.08, 0.92, input.end - input.start, featureMessage(currentLanguage, "video.messages.video.jobTask", { p0: job.name, p1: describeTask(task) }));
      const exitCode = await ffmpeg.exec(createSingleArguments(input, inputNames[0], outputName, task, multiThreaded));
      if (exitCode !== 0) throw new Error(processingFailureMessage(job.name, task));
      const bytes = await readBytes(ffmpeg, outputName);
      return { name: outputName, bytes };
    }

    if (task.kind === "audio") {
      const outputName = createVideoOutputName(job.name, task, true, currentFileLabels);
      temporaryFiles.add(outputName);
      setStage(0.08, 0.92, jobDuration(job), featureMessage(currentLanguage, "video.messages.video.audioExtraction", { p0: task.format.toUpperCase() }));
      const exitCode = await ffmpeg.exec(createAudioConcatFfmpegArguments(job.inputs, inputNames, task, outputName));
      if (exitCode !== 0) throw new Error(processingFailureMessage(job.name, task));
      const bytes = await readBytes(ffmpeg, outputName);
      return { name: outputName, bytes };
    }

    return await processConcatJob(ffmpeg, job, task, jobIndex, inputNames, mountedInputFiles, temporaryFiles, multiThreaded, setStage);
  } finally {
    for (const name of [...temporaryFiles]) {
      if (existingTemporaryFiles.has(name)) continue;
      await ffmpeg.deleteFile(name).catch(() => undefined);
      temporaryFiles.delete(name);
    }
    for (const directory of jobDirectories) {
      await ffmpeg.unmount(directory).catch(() => undefined);
      await ffmpeg.deleteDir(directory).catch(() => undefined);
      mountedDirectories.delete(directory);
    }
  }
}

async function processConcatJob(
  ffmpeg: FFmpeg,
  job: VideoWorkerOutputJobDescriptor,
  task: VideoTask,
  jobIndex: number,
  inputNames: string[],
  mountedInputFiles: Map<string, File>,
  temporaryFiles: Set<string>,
  multiThreaded: boolean,
  setStage: (start: number, end: number, duration: number, label: string) => void,
) {
  const segmentBlobs: ConcatSegmentBlob[] = [];
  const segmentMountPoint = `/worklazy-concat-segments-${jobIndex}`;
  const concatDimensions = task.kind === "encode"
    ? outputDimensions(job.inputs[0], task)
    : task.kind === "gif"
      ? gifDimensions(job.inputs[0], task.width)
      : undefined;
  const concatFrameRateInputs = job.inputs.map((input) => input.frameRate);
  const inputProbes = new Map<string, { info: FfmpegInputStreamInfo; frameRate?: number }>();
  if (task.kind === "encode" && job.inputs.length > 1) {
    for (const inputName of inputNames) {
      if (inputProbes.has(inputName)) continue;
      inputProbes.set(inputName, await probeInputStreamInfo(ffmpeg, inputName));
    }
  }
  const streamInfos = task.kind === "encode" && job.inputs.length > 1
    ? inputNames.map((inputName) => inputProbes.get(inputName)!.info)
    : undefined;
  const concatAudioAnalysis = streamInfos ? analyzeConcatAudioNormalization(streamInfos) : undefined;
  if (task.kind === "encode" && task.bitrate === "copy" && job.inputs.length > 1 && streamInfos) {
    const mp4Signatures: Array<CopyConcatMp4VideoSignature | null> = [];
    for (let index = 0; index < job.inputs.length; index += 1) {
      const file = mountedInputFiles.get(inputNames[index]);
      mp4Signatures.push(file ? await probeMp4VideoTrackSignature(file) : null);
    }
    const needsParameterSets = (streamInfos[0]?.video?.codec === "h264" || streamInfos[0]?.video?.codec === "hevc")
      && mp4Signatures.some((signature) => !signature);
    const parameterSets: Array<string | undefined> = [];
    if (needsParameterSets) {
      for (let index = 0; index < inputNames.length; index += 1) {
        const lines = await probeInputLogs(ffmpeg, [
          "-hide_banner", "-i", inputNames[index],
          "-map", "0:v:0", "-c:v", "copy", "-bsf:v", "trace_headers",
          "-frames:v", "1", "-f", "null", "-",
        ]);
        parameterSets[index] = extractVideoParameterSetSignature(lines);
      }
    }
    const streams = streamInfos.map((streamInfo, index) => ({
      streamInfo,
      mp4Signature: mp4Signatures[index],
      parameterSetSignature: parameterSets[index],
    }));
    if (!areCopyConcatVideoStreamsCompatible(streams)) {
      throw new UserFacingVideoError(featureMessage(currentLanguage, "video.messages.video.incompatibleCopyConcatVideoStreams"));
    }
  }
  const needsFrameRateProbe = task.kind === "encode" && (task.bitrate !== "copy" || Boolean(task.videoMaskRanges?.length));
  if (needsFrameRateProbe) {
    for (let index = 0; index < concatFrameRateInputs.length; index += 1) {
      if (isValidFrameRate(concatFrameRateInputs[index])) continue;
      const probed = streamInfos
        ? inputProbes.get(inputNames[index])?.frameRate
        : await probeInputFrameRate(ffmpeg, inputNames[index]);
      if (probed) concatFrameRateInputs[index] = probed;
    }
  }
  const concatFrameRate = needsFrameRateProbe
    ? resolveConcatFrameRate(concatFrameRateInputs)
    : undefined;
  const concatAudioMode = task.kind === "encode" ? task.audioMode : undefined;
  const usePcmConcatAudio = shouldUsePcmConcatAudio(task)
    || (concatAudioMode !== undefined && concatAudioMode !== "remove" && concatAudioAnalysis?.requiresNormalization === true);
  const concatSegmentFormat = resolveConcatSegmentFormat(task, usePcmConcatAudio);
  const totalDuration = jobDuration(job);
  const segmentEnd = task.kind === "gif" ? 0.76 : 0.9;
  const segmentBudget = segmentEnd - 0.04;
  let completedDuration = 0;
  for (let inputIndex = 0; inputIndex < job.inputs.length; inputIndex += 1) {
    const input = job.inputs[inputIndex];
    const inputDuration = Math.max(0.05, input.end - input.start);
    const segmentTask = segmentTaskForConcat(task, inputIndex, completedDuration, inputDuration);
    const segmentName = `job-${jobIndex}-segment-${inputIndex}.${concatSegmentFormat.extension}`;
    temporaryFiles.add(segmentName);
    setStage(
      0.04 + (completedDuration / totalDuration) * segmentBudget,
      0.04 + ((completedDuration + inputDuration) / totalDuration) * segmentBudget,
      inputDuration,
      featureMessage(currentLanguage, "video.messages.video.preparingSelectedRange", { p0: job.name, p1: inputIndex + 1, p2: job.inputs.length }),
    );
    const silentAudio = task.kind === "encode"
      && task.audioMode !== "remove"
      && Boolean(concatAudioAnalysis?.anyHasAudio && usePcmConcatAudio && !streamInfos?.[inputIndex]?.audio);
    const exitCode = await ffmpeg.exec(createConcatSegmentArguments(input, inputNames[inputIndex], segmentName, segmentTask, multiThreaded, concatDimensions, concatFrameRate, concatSegmentFormat, silentAudio));
    if (exitCode !== 0) throw new Error(processingFailureMessage(featureMessage(currentLanguage, "video.messages.video.videoIn", { p0: job.name, p1: inputIndex + 1 }), task));
    segmentBlobs.push(await offloadConcatSegment(ffmpeg, segmentName));
    temporaryFiles.delete(segmentName);
    completedDuration += inputDuration;
  }

  return withMountedConcatSegments(ffmpeg, segmentMountPoint, segmentBlobs, async (segmentNames) => {
    const listName = `job-${jobIndex}-concat.txt`;
    temporaryFiles.add(listName);
    await ffmpeg.writeFile(listName, segmentNames.map((name) => `file '${name}'`).join("\n"));
    if (task.kind === "gif") {
      const joinedName = `job-${jobIndex}-joined.mp4`;
      temporaryFiles.add(joinedName);
      setStage(0.76, 0.84, totalDuration, featureMessage(currentLanguage, "video.messages.video.concatenatingVideosInOrder", { p0: job.name }));
      const concatCode = await ffmpeg.exec(["-f", "concat", "-safe", "0", "-i", listName, "-c", "copy", joinedName]);
      if (concatCode !== 0) throw new Error(featureMessage(currentLanguage, "video.messages.video.unableToConcatenateGifSegmentsFor", { p0: job.name }));
      const outputName = createVideoOutputName(job.name, task, true, currentFileLabels);
      temporaryFiles.add(outputName);
      setStage(0.84, 0.96, totalDuration, featureMessage(currentLanguage, "video.messages.video.creatingGif", { p0: job.name }));
      // Per-segment video masks were already rendered in each segment's local timeline before concat.
      const filter = createGifFilter({ ...task, videoMaskRanges: undefined }, concatDimensions, totalDuration);
      const gifCode = await ffmpeg.exec(["-i", joinedName, "-filter_complex", filter, "-loop", "0", outputName]);
      if (gifCode !== 0) throw new Error(featureMessage(currentLanguage, "video.messages.video.unableToCreateTheGif", { p0: job.name }));
      return { name: outputName, bytes: await readBytes(ffmpeg, outputName) };
    }

    const outputName = createVideoOutputName(job.name, task, true, currentFileLabels);
    temporaryFiles.add(outputName);
    setStage(0.9, 0.96, totalDuration, featureMessage(currentLanguage, "video.messages.video.concatenatingInOrder", { p0: job.name }));
    const concatArgs = task.kind === "encode"
      ? createVideoConcatFinalArguments(listName, task, outputName, usePcmConcatAudio)
      : ["-f", "concat", "-safe", "0", "-i", listName, "-c", "copy", outputName];
    const concatCode = await ffmpeg.exec(concatArgs);
    if (concatCode !== 0) {
      if (task.kind === "encode" && (task.bitrate === "copy" || task.audioMode === "copy")) {
        throw new Error(featureMessage(currentLanguage, "video.messages.video.containsIncompatibleCodecsDimensionsOrAudioStreamsAnd", { p0: job.name }));
      }
      throw new Error(featureMessage(currentLanguage, "video.messages.video.unableToCombineTheSelectedRangesForInto", { p0: job.name }));
    }
    return { name: outputName, bytes: await readBytes(ffmpeg, outputName) };
  });
}

function segmentTaskForConcat(task: VideoTask, inputIndex: number, segmentStart: number, segmentDuration: number): VideoTask {
  if (task.kind === "gif") {
    if (!task.videoMaskRanges?.length) return task;
    const videoMaskRanges = resolveMaskRangesForInput(
      task.videoMaskRanges,
      task.videoMaskStyle ?? "blackout",
      inputIndex,
      segmentDuration,
      segmentStart,
    );
    const { videoMaskRanges: _videoMaskRanges, ...rest } = task;
    return {
      ...rest,
      ...(videoMaskRanges.length ? { videoMaskRanges } : {}),
    };
  }
  if (task.kind !== "encode") return task;
  if (!task.videoMaskRanges?.length && !task.audioMaskRanges?.length) return task;
  const videoMaskRanges = resolveMaskRangesForInput(
    task.videoMaskRanges,
    task.videoMaskStyle ?? "blackout",
    inputIndex,
    segmentDuration,
    segmentStart,
  );
  const audioMaskRanges = resolveMaskRangesForInput(
    task.audioMaskRanges,
    task.audioMaskStyle ?? "mute",
    inputIndex,
    segmentDuration,
    segmentStart,
  );
  const { videoMaskRanges: _videoMaskRanges, audioMaskRanges: _audioMaskRanges, ...rest } = task;
  return {
    ...rest,
    ...(videoMaskRanges.length ? { videoMaskRanges } : {}),
    ...(audioMaskRanges.length ? { audioMaskRanges } : {}),
  } as Extract<VideoTask, { kind: "encode" }>;
}

function createSingleArguments(input: VideoWorkerInputDescriptor, inputName: string, outputName: string, task: VideoTask, multiThreaded: boolean) {
  const prefix = trimPrefix(input, inputName);
  if (task.kind === "gif") {
    const duration = Math.max(0.05, input.end - input.start);
    return [...prefix, "-filter_complex", createGifFilter(task, undefined, duration), "-loop", "0", outputName];
  }
  if (task.kind === "audio") return createAudioOnlyArguments(prefix, task, outputName);
  if (task.audioMaskRanges?.length) return createAudioMaskEncodeArguments(prefix, input, task, outputName, multiThreaded);
  if (task.videoMaskRanges?.length) return createVideoMaskEncodeArguments(prefix, input, task, outputName, false, multiThreaded);
  if (task.bitrate === "copy") {
    const args = [...prefix, "-map", "0:v:0", "-c:v", "copy"];
    appendVideoAudioArguments(args, task);
    args.push("-avoid_negative_ts", "make_zero");
    if (task.container === "mp4" && input.fileSize < 512 * 1024 * 1024) args.push("-movflags", "+faststart");
    args.push(outputName);
    return args;
  }
  const [outputWidth, outputHeight] = outputDimensions(input, task);
  const resolvedBitrate = resolveEffectiveVideoBitrate(task, outputWidth, outputHeight, input.frameRate);
  return createEncodeArguments(prefix, input, task, outputName, false, multiThreaded, outputDimensions(input, task), input.fileSize, undefined, resolvedBitrate);
}

function createConcatSegmentArguments(input: VideoWorkerInputDescriptor, inputName: string, outputName: string, task: VideoTask, multiThreaded: boolean, concatDimensions: readonly [number, number] | undefined, concatFrameRate: number | undefined, segmentFormat: VideoConcatSegmentFormat, silentAudio = false) {
  const basePrefix = trimPrefix(input, inputName);
  const silentDuration = Math.max(0.05, input.end - input.start);
  const prefix = silentAudio
    ? [...basePrefix, ...createSilentAudioInputArguments(silentDuration)]
    : basePrefix;
  const audioInputLabel = silentAudio ? "1:a:0" : "0:a:0?";
  if (task.kind === "audio") {
    return createAudioOnlyArguments(prefix, task, outputName);
  }
  if (task.kind === "gif") {
    const [width, height] = concatDimensions || gifDimensions(input, task.width);
    const duration = Math.max(0.05, input.end - input.start);
    const filterSpec = createGifConcatSegmentFilter(task, width, height, duration);
    if (filterSpec.kind === "vf") {
      return [...prefix, "-an", "-vf", filterSpec.filter, "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", outputName];
    }
    return [...prefix, "-an", "-filter_complex", filterSpec.filter, "-map", "[vout]", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", outputName];
  }
  if (task.audioMaskRanges?.length) {
    return createAudioMaskEncodeArguments(prefix, input, task, outputName, multiThreaded, true, concatDimensions, concatFrameRate, segmentFormat, audioInputLabel);
  }
  if (task.videoMaskRanges?.length) {
    return createVideoMaskEncodeArguments(prefix, input, task, outputName, true, multiThreaded, concatDimensions, concatFrameRate, segmentFormat, audioInputLabel);
  }
  if (task.bitrate === "copy") {
    const args = [...prefix, "-map", "0:v:0", "-c:v", "copy"];
    appendVideoEncodeAudioArguments(args, task, input, true, segmentFormat, audioInputLabel);
    args.push("-avoid_negative_ts", "make_zero", outputName);
    return args;
  }
  const [outputWidth, outputHeight] = concatDimensions ?? outputDimensions(input, task);
  const resolvedBitrate = resolveEffectiveVideoBitrate(task, outputWidth, outputHeight, concatFrameRate ?? input.frameRate);
  return createEncodeArguments(prefix, input, task, outputName, true, multiThreaded, concatDimensions, 0, concatFrameRate, resolvedBitrate, segmentFormat, audioInputLabel);
}

function createEncodeArguments(prefix: string[], input: VideoWorkerInputDescriptor, task: Extract<VideoTask, { kind: "encode" }>, outputName: string, normalizeForConcat: boolean, multiThreaded: boolean, concatDimensions?: readonly [number, number], inputFileSize = 0, concatFrameRate?: number, resolvedBitrate?: string, concatFormat?: VideoConcatSegmentFormat, audioInputLabel = "0:a:0?") {
  const args = [...prefix, "-map", "0:v:0"];
  const filter = createVideoFilter(task, normalizeForConcat, concatDimensions, concatFrameRate);
  if (filter) args.push("-vf", filter);
  args.push("-c:v", codecName(task.codec));
  const effectiveBitrate = resolvedBitrate ?? resolveEffectiveVideoBitrate(
    task,
    concatDimensions?.[0] ?? 1920,
    concatDimensions?.[1] ?? 1080,
    concatFrameRate ?? 30,
  );
  appendVideoRateControl(args, task.codec, effectiveBitrate === "copy" ? "0" : effectiveBitrate, task.crf);
  args.push("-threads", String(resolveVideoEncodingThreadCount(worker.navigator.hardwareConcurrency, multiThreaded)));
  if (task.codec === "hevc" && task.container === "mp4") args.push("-tag:v", "hvc1");
  appendVideoEncodeAudioArguments(args, task, input, normalizeForConcat, concatFormat, audioInputLabel);
  if (task.container === "mp4" && !normalizeForConcat && inputFileSize < 512 * 1024 * 1024) args.push("-movflags", "+faststart");
  args.push(outputName);
  return args;
}

function createAudioOnlyArguments(prefix: string[], task: Extract<VideoTask, { kind: "audio" }>, outputName: string) {
  if (task.format === "wav") {
    const args = [...prefix, "-map", "0:a:0", "-vn", "-c:a", "pcm_s16le"];
    if (task.sampleRate !== "source") args.push("-ar", String(Math.round(Number(task.sampleRate))));
    args.push(outputName);
    return args;
  }
  const args = [...prefix, "-map", "0:a:0", "-vn", "-c:a", task.format === "mp3" ? "libmp3lame" : "aac", "-b:a", task.bitrate];
  appendSampleRate(args, task.sampleRate, task.format === "mp3" ? "mp3" : "aac");
  args.push(outputName);
  return args;
}

function createAudioMaskEncodeArguments(
  prefix: string[],
  input: VideoWorkerInputDescriptor,
  task: Extract<VideoTask, { kind: "encode" }>,
  outputName: string,
  multiThreaded = false,
  normalizeForConcat = false,
  concatDimensions?: readonly [number, number],
  concatFrameRate?: number,
  concatFormat?: VideoConcatSegmentFormat,
  audioInputLabel = "0:a:0?",
) {
  const duration = Math.max(0.05, input.end - input.start);
  const filter = createAudioMaskFilterGraph(task.audioMaskRanges ?? [], task.audioMaskStyle ?? "mute", duration, `[${audioInputLabel.replace(/\?$/, "")}]`);
  const audioCodec = task.container === "webm" ? "opus" : "aac";
  const reencodeVideo = task.container === "webm" || task.bitrate !== "copy";
  const args = [...prefix, "-map", "0:v:0"];
  if (reencodeVideo) {
    const [outputWidth, outputHeight] = (normalizeForConcat && concatDimensions) ? concatDimensions : outputDimensions(input, task);
    const frameRate = concatFrameRate ?? input.frameRate;
    const resolvedBitrate = resolveEffectiveVideoBitrate(task, outputWidth, outputHeight, frameRate);
    const videoFilter = createVideoFilter(task, normalizeForConcat, [outputWidth, outputHeight], frameRate);
    if (videoFilter) args.push("-vf", videoFilter);
    args.push("-c:v", codecName(task.codec));
    appendVideoRateControl(args, task.codec, resolvedBitrate === "copy" ? "0" : resolvedBitrate, task.crf);
    args.push("-threads", String(resolveVideoEncodingThreadCount(worker.navigator.hardwareConcurrency, multiThreaded)));
    if (task.codec === "hevc" && task.container === "mp4") args.push("-tag:v", "hvc1");
  } else {
    args.push("-c:v", "copy");
  }
  args.push(
    "-filter_complex", filter,
    "-map", "[masked-audio]",
  );
  if (normalizeForConcat) {
    const format = concatFormat ?? resolveConcatSegmentFormat(task);
    args.push(...createConcatSegmentAudioEncoderArguments(format, task));
  } else {
    args.push(
      "-c:a", audioCodec === "opus" ? "libopus" : "aac", "-b:a", task.audioBitrate,
      "-ar", "48000",
    );
  }
  if (task.container === "mp4" && !normalizeForConcat && input.fileSize < 512 * 1024 * 1024) args.push("-movflags", "+faststart");
  args.push(outputName);
  return args;
}

function createVideoMaskEncodeArguments(
  prefix: string[],
  input: VideoWorkerInputDescriptor,
  task: Extract<VideoTask, { kind: "encode" }>,
  outputName: string,
  normalizeForConcat: boolean,
  multiThreaded: boolean,
  concatDimensions?: readonly [number, number],
  concatFrameRate?: number,
  concatFormat?: VideoConcatSegmentFormat,
  audioInputLabel = "0:a:0?",
) {
  const duration = Math.max(0.05, input.end - input.start);
  const style = task.videoMaskStyle ?? "blackout";
  const [outputWidth, outputHeight] = (normalizeForConcat && concatDimensions) ? concatDimensions : outputDimensions(input, task);
  const frameRate = concatFrameRate ?? input.frameRate;
  const resolvedBitrate = resolveEffectiveVideoBitrate(task, outputWidth, outputHeight, frameRate);
  const bitrate = resolvedBitrate === "copy" ? "0" : resolvedBitrate;
  const spatialBaseFilter = createVideoFilter(task, normalizeForConcat, [outputWidth, outputHeight], undefined);
  const maskFilter = createVideoMaskFilter(
    task.videoMaskRanges ?? [],
    style,
    duration,
    spatialBaseFilter,
    normalizeForConcat ? concatFrameRate : undefined,
  );
  const threadArgs = ["-threads", String(resolveVideoEncodingThreadCount(worker.navigator.hardwareConcurrency, multiThreaded))];
  const tagArgs = task.codec === "hevc" && task.container === "mp4" ? ["-tag:v", "hvc1"] : [];
  const faststartArgs = task.container === "mp4" && !normalizeForConcat && input.fileSize < 512 * 1024 * 1024 ? ["-movflags", "+faststart"] : [];
  const audioArgs: string[] = [];
  appendVideoEncodeAudioArguments(audioArgs, task, input, normalizeForConcat, concatFormat, audioInputLabel);
  if (maskFilter.kind === "vf") {
    const args = [...prefix, "-map", "0:v:0", "-vf", maskFilter.filter, "-c:v", codecName(task.codec)];
    appendVideoRateControl(args, task.codec, bitrate, task.crf);
    args.push(...threadArgs, ...tagArgs, ...audioArgs, ...faststartArgs, outputName);
    return args;
  }
  const args = [...prefix, "-filter_complex", maskFilter.filter, "-map", "[vout]", "-c:v", codecName(task.codec)];
  appendVideoRateControl(args, task.codec, bitrate, task.crf);
  args.push(...threadArgs, ...tagArgs, ...audioArgs, ...faststartArgs, outputName);
  return args;
}

function resolveEffectiveVideoBitrate(
  task: Extract<VideoTask, { kind: "encode" }>,
  width: number,
  height: number,
  frameRate: number | undefined,
) {
  if (isSmartBitratePreset(task.bitrate)) {
    return resolveSmartVideoBitrate(task.bitrate, width, height, frameRate ?? 30);
  }
  return task.bitrate;
}

function isValidFrameRate(value: number | undefined): value is number {
  return Number.isFinite(value) && (value ?? 0) > 0 && (value ?? 0) <= 240;
}

async function probeInputLogs(ffmpeg: FFmpeg, args: string[]) {
  const lines: string[] = [];
  const onLog = ({ message }: { message: string }) => {
    if (message) lines.push(message);
  };
  ffmpeg.on("log", onLog);
  try {
    await ffmpeg.exec(args);
  } catch {
    // FFmpeg intentionally reports input metadata with exit code 1 when no output is requested; logs are the payload.
  } finally {
    ffmpeg.off("log", onLog);
  }
  return lines;
}

async function probeInputStreamInfo(ffmpeg: FFmpeg, inputName: string) {
  const lines = await probeInputLogs(ffmpeg, ["-hide_banner", "-i", inputName]);
  const info = parseFfmpegInputStreamInfo(lines);
  const frameRate = info.video?.frameRate ?? parseFfmpegFrameRateFromLogs(lines);
  return { info, frameRate };
}

async function probeInputFrameRate(ffmpeg: FFmpeg, inputName: string) {
  const lines = await probeInputLogs(ffmpeg, ["-hide_banner", "-i", inputName]);
  return parseFfmpegFrameRateFromLogs(lines);
}

function appendVideoAudioArguments(args: string[], task: Extract<VideoTask, { kind: "encode" }>) {
  if (task.audioMode === "remove") {
    args.push("-an");
    return;
  }
  args.push("-map", "0:a:0?");
  if (task.audioMode === "copy" && task.container !== "webm") {
    args.push("-c:a", "copy");
    return;
  }
  const audioCodec = task.container === "webm" ? "opus" : "aac";
  args.push("-c:a", audioCodec === "opus" ? "libopus" : "aac", "-b:a", task.audioBitrate);
  appendSampleRate(args, task.audioSampleRate, audioCodec);
}

function appendSampleRate(args: string[], sampleRate: "source" | number, codec: "aac" | "mp3" | "opus") {
  const resolved = resolveAudioSampleRate(sampleRate, codec);
  if (resolved !== "source") args.push("-ar", String(resolved));
}

function createVideoFilter(task: Extract<VideoTask, { kind: "encode" }>, normalizeForConcat: boolean, concatDimensions?: readonly [number, number], concatFrameRate?: number) {
  const frameRateFilter = normalizeForConcat && concatFrameRate ? `fps=${concatFrameRate},` : "";
  if (task.aspect !== "source") {
    const [width, height] = concatDimensions || aspectDimensions(task.aspect, task.resolution);
    return appendTransformFilters(`${frameRateFilter}crop=min(iw\\,ih*${width}/${height}):min(ih\\,iw*${height}/${width}),scale=${width}:${height}:flags=lanczos,setsar=1`, task);
  }
  if (normalizeForConcat) {
    const [width, height] = concatDimensions || landscapeDimensions(task.resolution);
    return appendTransformFilters(`${frameRateFilter}scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1`, task);
  }
  const resize = task.resolution !== "source"
    ? `scale=w='if(lte(iw,ih),min(iw,${task.resolution}),-2)':h='if(gt(iw,ih),min(ih,${task.resolution}),-2)':flags=lanczos`
    : "";
  return appendTransformFilters(resize, task);
}

function trimPrefix(input: VideoWorkerInputDescriptor, inputName: string) {
  return ["-ss", input.start.toFixed(3), "-i", inputName, "-t", Math.max(0.05, input.end - input.start).toFixed(3)];
}

function validateRequest(request: VideoWorkerStartRequest) {
  if (request.mode !== "batch" || !request.jobs.length) throw new Error(featureMessage(currentLanguage, "video.messages.video.thereAreNoVideoGroupsToExport"));
  for (const job of request.jobs) {
    if (!job.inputs.length) throw new Error(featureMessage(currentLanguage, "video.messages.video.isEmpty", { p0: job.name }));
    if (job.mode === "individual" && job.inputs.length !== 1) throw new Error(featureMessage(currentLanguage, "video.messages.video.anIndividualOutputJobMustContainExactlyOne"));
    job.inputs.forEach(validateInput);
    const jobTask = taskForVideoJob(request.task, job as unknown as VideoOutputJob);
    if (jobTask.kind === "encode") {
      if (jobTask.bitrate !== "copy" && jobTask.codec === "hevc") {
        throw new UserFacingVideoError(featureMessage(currentLanguage, "video.messages.video.hevcEncodeIsNotAvailableInBrowserCompatibilityEncoding"));
      }
      if (jobTask.container === "webm" && jobTask.codec !== "vp9" && jobTask.bitrate !== "copy") throw new Error(featureMessage(currentLanguage, "video.messages.video.exportWebmWithTheVp9Codec"));
      if (jobTask.bitrate === "copy" && (jobTask.resolution !== "source" || jobTask.aspect !== "source" || jobTask.rotation !== 0 || jobTask.flipHorizontal)) {
        throw new Error(featureMessage(currentLanguage, "video.messages.video.passthroughRequiresSourceResolutionAndAspectRatio"));
      }
      validateVideoBitrate(jobTask.bitrate);
      if (jobTask.audioMode === "encode") {
        validateAudioBitrate(jobTask.audioBitrate);
        validateSampleRate(jobTask.audioSampleRate, jobTask.container === "webm" ? "opus" : "aac");
      }
    }
    if (jobTask.kind === "audio") {
      if (jobTask.format !== "wav") validateAudioBitrate(jobTask.bitrate);
      validateSampleRate(jobTask.sampleRate, jobTask.format === "mp3" ? "mp3" : "aac");
    }
  }
}

function validateVideoBitrate(value: string) {
  if (value === "copy" || value === "0" || isSmartBitratePreset(value)) return;
  const numeric = Number(value.replace(/M$/i, ""));
  if (!/^\d+(\.\d+)?M$/i.test(value) || !Number.isFinite(numeric) || numeric < 0.1 || numeric > 200) {
    throw new Error(featureMessage(currentLanguage, "video.messages.video.enterAVideoBitrateBetween01And"));
  }
}

function validateAudioBitrate(value: string) {
  const numeric = Number(value.replace(/k$/i, ""));
  if (!/^\d+k$/i.test(value) || !Number.isFinite(numeric) || numeric < 32 || numeric > 512) {
    throw new Error(featureMessage(currentLanguage, "video.messages.video.enterAnAudioBitrateBetween32And512"));
  }
}

function validateSampleRate(value: "source" | number, codec: "aac" | "mp3" | "opus") {
  if (value === "source") return;
  const maximum = codec === "aac" ? 96_000 : 48_000;
  if (!Number.isInteger(value) || value < 8_000 || value > maximum) {
    throw new Error(featureMessage(currentLanguage, "video.messages.video.enterASampleRateBetween8000And", { p0: maximum.toLocaleString() }));
  }
}

function validateInput(input: VideoWorkerInputDescriptor) {
  if (!input.fileId || !input.fileName) throw new Error(featureMessage(currentLanguage, "video.messages.video.theVideoFileReferenceIsInvalid"));
  if (!Number.isFinite(input.duration) || input.duration <= 0) throw new Error(featureMessage(currentLanguage, "video.messages.video.unableToDetermineVideoDuration"));
  if (!Number.isFinite(input.width) || !Number.isFinite(input.height) || input.width <= 0 || input.height <= 0) throw new Error(featureMessage(currentLanguage, "video.messages.video.unableToDetermineVideoDimensions"));
  if (!Number.isFinite(input.start) || !Number.isFinite(input.end) || input.start < 0 || input.end <= input.start || input.end > input.duration + 0.25) {
    throw new Error(featureMessage(currentLanguage, "video.messages.video.checkTheStartAndEndTimes"));
  }
}

function requestInputFile(fileId: string, fileName: string) {
  return new Promise<File>((resolve, reject) => {
    pendingInputFiles.set(fileId, { resolve, reject });
    worker.postMessage({ type: "request-input-file", fileId, fileName });
  });
}

async function readBytes(ffmpeg: FFmpeg, outputName: string) {
  const data = await ffmpeg.readFile(outputName);
  if (typeof data === "string") throw new Error(featureMessage(currentLanguage, "video.messages.video.theOutputFileIsNotValidBinaryData"));
  return data;
}

function describeTask(task: VideoTask) {
  if (task.kind === "gif") return featureMessage(currentLanguage, "video.messages.video.gifConversion");
  if (task.kind === "audio") return featureMessage(currentLanguage, "video.messages.video.audioExtraction", { p0: task.format.toUpperCase() });
  return task.bitrate === "copy" ? featureMessage(currentLanguage, "video.messages.video.passthroughWithoutReEncoding") : featureMessage(currentLanguage, "video.messages.video.encoding", { p0: task.container.toUpperCase() });
}

function processingFailureMessage(name: string, task: VideoTask) {
  if (task.kind === "encode" && task.audioMode === "copy") {
    return featureMessage(currentLanguage, "video.messages.video.theFirstAudioTrackInCannotBeCopied", { p0: name });
  }
  if (task.kind === "audio") return featureMessage(currentLanguage, "video.messages.video.unableToExtractTheFirstAudioTrackFrom", { p0: name, p1: task.format.toUpperCase() });
  return featureMessage(currentLanguage, "video.messages.video.unableToProcessUsing", { p0: name, p1: describeTask(task) });
}

function createProgressStage(start: number, end: number, duration: number, label: string): ProgressStage {
  const now = performance.now();
  return {
    start,
    end,
    duration: Math.max(0.05, duration),
    label,
    startedAt: now,
    lastRatio: 0,
    lastSampleAt: now,
    smoothedRate: 0,
    sampleCount: 0,
  };
}

function estimateStageRemaining(stage: ProgressStage, ratio: number, now: number) {
  if (ratio > stage.lastRatio) {
    const elapsed = (now - stage.lastSampleAt) / 1000;
    const advanced = ratio - stage.lastRatio;
    if (elapsed >= 0.15 && advanced > 0) {
      const rate = advanced / elapsed;
      if (Number.isFinite(rate) && rate > 0) {
        stage.smoothedRate = stage.smoothedRate > 0 ? stage.smoothedRate * 0.72 + rate * 0.28 : rate;
        stage.sampleCount += 1;
      }
      stage.lastRatio = ratio;
      stage.lastSampleAt = now;
    }
  }

  const elapsed = (now - stage.startedAt) / 1000;
  if (elapsed < 5 || ratio < 0.04 || ratio >= 1 || stage.sampleCount < 3 || stage.smoothedRate <= 0) return undefined;
  const remaining = (1 - ratio) / stage.smoothedRate;
  return Number.isFinite(remaining) && remaining >= 0 ? remaining : undefined;
}

function jobDuration(job: VideoWorkerOutputJobDescriptor) {
  return Math.max(0.05, job.inputs.reduce((sum, input) => sum + Math.max(0.05, input.end - input.start), 0));
}

function aspectDimensions(aspect: "9:16" | "1:1" | "16:9", resolution: "source" | "1080" | "720" | "480") {
  const shortSide = resolution === "source" ? 1080 : Number(resolution);
  if (aspect === "9:16") return [even(shortSide), even(shortSide * 16 / 9)] as const;
  if (aspect === "1:1") return [even(shortSide), even(shortSide)] as const;
  return [even(shortSide * 16 / 9), even(shortSide)] as const;
}

function landscapeDimensions(resolution: "source" | "1080" | "720" | "480") {
  const height = resolution === "source" ? 720 : Number(resolution);
  return [even(height * 16 / 9), even(height)] as const;
}

function outputDimensions(input: VideoWorkerInputDescriptor, task: Extract<VideoTask, { kind: "encode" }>) {
  return outputDimensionsForSource(input.width, input.height, task.aspect, task.resolution);
}

function gifDimensions(input: VideoWorkerInputDescriptor, maximumWidth: number) {
  const width = even(Math.min(maximumWidth, input.width));
  return [width, even(width * input.height / input.width)] as const;
}

function appendTransformFilters(base: string, task: Extract<VideoTask, { kind: "encode" }>) {
  const filters = base ? [base] : [];
  if (task.rotation === 90) filters.push("transpose=1");
  if (task.rotation === 180) filters.push("hflip", "vflip");
  if (task.rotation === 270) filters.push("transpose=2");
  if (task.flipHorizontal) filters.push("hflip");
  return filters.join(",");
}

function codecName(codec: "h264" | "hevc" | "vp9") {
  return codec === "h264" ? "libx264" : codec === "hevc" ? "libx265" : "libvpx-vp9";
}

function progress(value: number, message: string) {
  worker.postMessage({ type: "progress", progress: Math.round(value), message });
}

function getExtension(name: string) { return name.split(".").pop()?.toLowerCase() || ""; }
function sanitizeExtension(value: string) { return value.replace(/[^a-z0-9]/gi, "").slice(0, 8) || "mp4"; }
function clamp(value: number, min: number, max: number) { return Math.min(max, Math.max(min, value)); }
function formatDuration(seconds: number) {
  if (seconds < 60) return featureMessage(currentLanguage, "video.messages.video.sec", { p0: Math.max(1, Math.round(seconds)) });
  return featureMessage(currentLanguage, "video.messages.video.minSec", { p0: Math.floor(seconds / 60), p1: Math.round(seconds % 60) });
}

export {};
