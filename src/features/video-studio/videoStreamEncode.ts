import { WebMMuxer } from "./videoWebmMuxer.ts";
import { Muxer, StreamTarget } from "mp4-muxer";
import { findTimeRange, quantizeRangesToFrameGrid, resolveMaskRangesForInput } from "./videoRanges.ts";
import {
  createVideoWebCodecsAudioEncoderConfig,
  createVideoWebCodecsEncoderConfig,
  parsedVideoTrackFrameRate,
  resolveVideoWebCodecsBaseDimensions,
  resolveVideoWebCodecsFrameRate,
  resolveVideoWebCodecsOutputDimensions,
  type VideoWebCodecsMetrics,
} from "./videoWebCodecs.ts";
import { applyAudioPostProcessing, ContinuousAudioResampler, slicePlanarFrames, type AudioChunkFadeOptions } from "./videoAudioResampler.ts";
import { createVideoOutputName, type VideoFileLabels } from "./videoProcessingShared.ts";
import { workerMessage } from "../../i18n/workerMessages.ts";
import type { VideoProcessingFailureStage } from "./videoRouting.ts";
import type { VideoTask } from "./types.ts";
import type { VideoResultRandomAccessTarget } from "./videoResultStorage.worker.ts";
import type { VideoStreamInputDescriptor, VideoStreamRunRequest } from "./videoStreamWorkerClient.ts";
import type { HybridAudioQueue, ParsedInput } from "./videoStreamMp4Parser.ts";
import { muxCopiedAudio, type VideoProgressReporter } from "./videoStreamMuxer.ts";
import { readSelectedRecords } from "./videoStreamRecordReader.ts";
import { selectVideoStreamSamples } from "./videoStreamCopy.ts";
import {
  audioDecoderConfig,
  closeAudioData,
  closeVideoFrame,
  drawVideoFrame,
  exactArrayBuffer,
  flushAndCloseCodec,
  frameTimestamp,
  isQuotaError,
  throwCodecFailure,
  throwIfAborted,
  VideoStreamingStageError,
  videoDecoderConfig,
  waitForCodecQueue,
  waitForCombinedAudioDecodeCapacity,
  waitForCombinedDecodeCapacity,
  type FrameFreezeState,
} from "./videoStreamCodecUtils.ts";

const OUTPUT_CHUNK_BYTES = 1024 * 1024;

export interface EncodeWebCodecsDependencies {
  metrics?: VideoWebCodecsMetrics;
  reportProgress: VideoProgressReporter;
  setFailureStage: (stage: Exclude<VideoProcessingFailureStage, "audio">) => void;
}

export interface EncodeVideoInputOptions {
  input: ParsedInput;
  inputIndex: number;
  descriptor: VideoStreamInputDescriptor;
  task: Extract<VideoTask, { kind: "encode" }>;
  baseDimensions: readonly [number, number];
  frameRate: number;
  startFrameIndex: number;
  frameCount: number;
  quantizedDuration: number;
  segmentOffsetMicroseconds: number;
  totalDurationMicroseconds: number;
  normalizeForConcat: boolean;
  language: "ko" | "en";
  videoEncoder: VideoEncoder;
  target: VideoResultRandomAccessTarget;
  signal: AbortSignal;
  metrics?: VideoWebCodecsMetrics;
  reportProgress: VideoProgressReporter;
  onEncodedFrame: (timestamp: number, segmentStart: boolean) => boolean;
}

export async function encodeWebCodecsJob(
  request: VideoStreamRunRequest,
  inputs: ParsedInput[],
  target: VideoResultRandomAccessTarget,
  signal: AbortSignal,
  hybridAudio: HybridAudioQueue | undefined,
  deps: EncodeWebCodecsDependencies,
) {
  const { metrics, reportProgress, setFailureStage } = deps;
  const baseDimensions = resolveVideoWebCodecsBaseDimensions(request.job, request.task);
  const frameRate = resolveVideoWebCodecsFrameRate(
    request.job,
    inputs.map((input) => parsedVideoTrackFrameRate(input.video.samples)).filter((value): value is number => value !== undefined),
  );
  if (!baseDimensions || !frameRate) throw new Error("Output video configuration is unavailable");
  const [outputWidth, outputHeight] = resolveVideoWebCodecsOutputDimensions(baseDimensions, request.task.rotation);
  const firstAudio = inputs[0]?.profile.audio;
  const includeCopiedAudio = request.task.audioMode === "copy" && Boolean(firstAudio);
  const audioEncoderConfig = !hybridAudio && request.task.audioMode === "encode" && firstAudio
    ? createVideoWebCodecsAudioEncoderConfig(
        request.task,
        firstAudio.sampleRate!,
        firstAudio.channelCount!,
        request.job.mode === "concat",
      )
    : undefined;
  const writeResultData = (data: Uint8Array, position: number) => {
    throwIfAborted(signal);
    try {
      target.write(data, position);
    } catch (error) {
      throw new VideoStreamingStageError(isQuotaError(error) ? "quota" : "mux-write");
    }
  };
  const streamTarget = new StreamTarget({
    chunked: true,
    chunkSize: OUTPUT_CHUNK_BYTES,
    onData: writeResultData,
  });
  const webmOutput = request.task.container === "webm";
  const audioTrackConfig = webmOutput
    ? audioEncoderConfig ? {
      codec: "opus" as const,
      numberOfChannels: audioEncoderConfig.numberOfChannels,
      sampleRate: audioEncoderConfig.sampleRate,
    } : undefined
    : hybridAudio ? {
      codec: "aac" as const,
      numberOfChannels: hybridAudio.channelCount,
      sampleRate: hybridAudio.sampleRate,
    } : includeCopiedAudio ? {
      codec: "aac" as const,
      numberOfChannels: firstAudio!.channelCount!,
      sampleRate: firstAudio!.sampleRate!,
    } : audioEncoderConfig ? {
      codec: "aac" as const,
      numberOfChannels: audioEncoderConfig.numberOfChannels,
      sampleRate: audioEncoderConfig.sampleRate,
    } : undefined;
  interface EncodeMuxer {
    addVideoChunk(chunk: EncodedVideoChunk, meta?: EncodedVideoChunkMetadata): void;
    addAudioChunk(chunk: EncodedAudioChunk, meta?: EncodedAudioChunkMetadata): void;
    addAudioChunkRaw(data: Uint8Array, type: "key" | "delta", timestamp: number, duration: number, meta?: EncodedAudioChunkMetadata): void;
    finalize(): void;
  }
  const muxer: EncodeMuxer = webmOutput
    ? new WebMMuxer({
      video: {
        codec: "vp9",
        width: outputWidth,
        height: outputHeight,
        frameRate,
      },
      audio: audioTrackConfig?.codec === "opus" ? audioTrackConfig : undefined,
      onData: writeResultData,
    })
    : new Muxer({
      target: streamTarget,
      video: {
        codec: request.task.codec === "h264" ? "avc" : "hevc",
        width: outputWidth,
        height: outputHeight,
        frameRate,
      },
      audio: audioTrackConfig,
      fastStart: false,
      firstTimestampBehavior: "cross-track-offset",
    });

  let codecFailure: unknown;
  let hybridAudioIndex = 0;
  let hybridAudioMetadataSent = false;
  if (hybridAudio && Math.abs(hybridAudio.packets[0].timestamp) > 50_000) throw new Error("Encoded audio does not start with the video");
  const drainHybridAudio = (throughTimestamp = Number.POSITIVE_INFINITY) => {
    if (!hybridAudio) return;
    while (hybridAudioIndex < hybridAudio.packets.length && hybridAudio.packets[hybridAudioIndex].timestamp <= throughTimestamp) {
      const packet = hybridAudio.packets[hybridAudioIndex];
      const metadata = hybridAudioMetadataSent ? undefined : {
        decoderConfig: {
          codec: hybridAudio.codecName,
          numberOfChannels: hybridAudio.channelCount,
          sampleRate: hybridAudio.sampleRate,
          description: exactArrayBuffer(hybridAudio.configuration),
        },
      };
      muxer.addAudioChunkRaw(packet.data, "key", packet.timestamp, packet.duration, metadata);
      hybridAudioMetadataSent = true;
      hybridAudioIndex += 1;
      if (metrics) metrics.encodedAudioData += 1;
    }
  };
  let submittedVideoFrames = 0;
  let lastKeyFrameTimestamp = Number.NEGATIVE_INFINITY;
  const quantizedRanges = quantizeRangesToFrameGrid(request.job.inputs, frameRate);
  const totalDurationMicroseconds = Math.max(
    1,
    quantizedRanges[quantizedRanges.length - 1]?.outputEndMicroseconds
      ?? Math.round(request.job.inputs.reduce((total, input) => total + Math.max(0.05, input.end - input.start), 0) * 1_000_000),
  );
  const videoEncoder = new VideoEncoder({
    output(chunk, metadata) {
      try {
        muxer.addVideoChunk(chunk, metadata);
        drainHybridAudio(chunk.timestamp + (chunk.duration ?? 0));
        if (metrics) metrics.encodedVideoFrames += 1;
        reportProgress(
          "mux",
          Math.min(totalDurationMicroseconds, chunk.timestamp + (chunk.duration ?? 0)),
          totalDurationMicroseconds,
          workerMessage(request.language, "video.messages.video.finalizingCompletedVideo"),
        );
      } catch (error) {
        codecFailure ||= error;
      }
    },
    error(error) {
      codecFailure ||= error;
    },
  });
  videoEncoder.configure(createVideoWebCodecsEncoderConfig(request.task, outputWidth, outputHeight, frameRate));

  let audioEncoder: AudioEncoder | undefined;
  if (audioEncoderConfig) {
    audioEncoder = new AudioEncoder({
      output(chunk, metadata) {
        try {
          muxer.addAudioChunk(chunk, metadata);
          if (metrics) metrics.encodedAudioData += 1;
        } catch (error) {
          codecFailure ||= error;
        }
      },
      error(error) {
        codecFailure ||= error;
      },
    });
    audioEncoder.configure(audioEncoderConfig);
  }

  try {
    for (let index = 0; index < inputs.length; index += 1) {
      throwIfAborted(signal);
      const descriptor = request.job.inputs[index];
      const quantizedRange = quantizedRanges[index];
      await encodeVideoInput({
        input: inputs[index],
        inputIndex: index,
        descriptor,
        task: request.task,
        baseDimensions,
        frameRate,
        startFrameIndex: quantizedRange.startFrameIndex,
        frameCount: quantizedRange.frameCount,
        quantizedDuration: quantizedRange.quantizedDuration,
        segmentOffsetMicroseconds: quantizedRange.outputStartMicroseconds,
        totalDurationMicroseconds,
        normalizeForConcat: request.job.mode === "concat",
        language: request.language,
        videoEncoder,
        target,
        signal,
        metrics,
        reportProgress,
        onEncodedFrame(timestamp, segmentStart) {
          throwCodecFailure(codecFailure);
          const keyFrame = segmentStart || timestamp - lastKeyFrameTimestamp >= 2_000_000;
          if (keyFrame) lastKeyFrameTimestamp = timestamp;
          submittedVideoFrames += 1;
          reportProgress(
            "encode",
            Math.min(totalDurationMicroseconds, timestamp + Math.round(1_000_000 / frameRate)),
            totalDurationMicroseconds,
            workerMessage(request.language, "video.messages.video.encoding", { p0: request.task.container.toUpperCase() }),
          );
          return keyFrame;
        },
      });
    }
    await videoEncoder.flush();
    throwCodecFailure(codecFailure);

    if (includeCopiedAudio) {
      await muxCopiedAudio(request, inputs, muxer as Muxer<StreamTarget>, target, signal, frameRate, quantizedRanges, metrics);
    } else if (audioEncoder) {
      await encodeAudioInputs(request, inputs, audioEncoder, target, signal, () => throwCodecFailure(codecFailure), frameRate, metrics);
      await audioEncoder.flush();
      throwCodecFailure(codecFailure);
    } else if (hybridAudio) {
      drainHybridAudio();
    }
    if (!submittedVideoFrames) throw new Error("No video frames were encoded");
    throwIfAborted(signal);
    setFailureStage("mux-write");
    try {
      muxer.finalize();
      await target.flush();
    } catch (error) {
      if (error instanceof VideoStreamingStageError) throw error;
      throw new VideoStreamingStageError(isQuotaError(error) ? "quota" : "mux-write");
    }
    const outputName = createVideoOutputName(request.job.name, request.task, request.job.mode === "concat", request.fileLabels as VideoFileLabels);
    const output = await target.complete(outputName, webmOutput ? "video/webm" : "video/mp4");
    reportProgress("write", output.size, output.size, workerMessage(request.language, "video.messages.video.resultReadyCheckingTheNextJob", { p0: 1, p1: 1 }));
    return output;
  } finally {
    await flushAndCloseCodec(videoEncoder);
    if (audioEncoder) await flushAndCloseCodec(audioEncoder);
    if (hybridAudio) hybridAudio.packets.length = 0;
  }
}

export async function encodeVideoInput(options: EncodeVideoInputOptions) {
  const { input, inputIndex, descriptor, task, baseDimensions, frameRate, startFrameIndex, quantizedDuration, segmentOffsetMicroseconds, videoEncoder, target, signal, metrics } = options;
  const selection = selectVideoStreamSamples(input.video.samples, descriptor.start, descriptor.end, input.video.mediaTimeOffsetSeconds);
  if (!selection) throw new Error("The selected video range is unavailable");
  const selectedRecords = selection.samples.map((sample) => ({
    kind: "video" as const,
    sample,
    mediaTimeOffsetSeconds: input.video.mediaTimeOffsetSeconds,
  }));
  const canvasDimensions = resolveVideoWebCodecsOutputDimensions(baseDimensions, task.rotation);
  const canvas = new OffscreenCanvas(canvasDimensions[0], canvasDimensions[1]);
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("Video frame rendering is unavailable");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  const inputVideoMasks = resolveMaskRangesForInput(
    task.videoMaskRanges,
    task.videoMaskStyle ?? "blackout",
    inputIndex,
    quantizedDuration,
    options.normalizeForConcat ? segmentOffsetMicroseconds / 1_000_000 : descriptor.start,
  );
  let freezeState: FrameFreezeState | undefined;
  const needsFreeze = inputVideoMasks.some((range) => range.style === "freeze");
  if (needsFreeze) {
    const freezeCanvas = new OffscreenCanvas(canvasDimensions[0], canvasDimensions[1]);
    const freezeContext = freezeCanvas.getContext("2d", { alpha: false });
    if (freezeContext) freezeState = { canvas: freezeCanvas, context: freezeContext, hasFrame: false };
  }
  const segmentDurationMicroseconds = Math.max(1, Math.round((descriptor.end - descriptor.start) * 1_000_000));
  const expectedFrameCount = Math.max(1, options.frameCount);
  const startMicroseconds = Math.round(descriptor.start * 1_000_000);
  const endMicroseconds = Math.round(descriptor.end * 1_000_000);
  let nextFrameIndex = 0;
  let heldFrame: VideoFrame | undefined;
  let pendingFrames = 0;
  let processing = Promise.resolve();
  let decoderFailure: unknown;
  const decoder = new VideoDecoder({
    output(frame) {
      pendingFrames += 1;
      if (metrics) metrics.decodedVideoFrames += 1;
      processing = processing.then(async () => {
        throwIfAborted(signal);
        const timestamp = frame.timestamp;
        if (timestamp < startMicroseconds - 1 || timestamp >= endMicroseconds) {
          closeVideoFrame(frame, metrics);
          return;
        }
        const localTimestamp = Math.max(0, timestamp - startMicroseconds);
        if (heldFrame) {
          while (nextFrameIndex < expectedFrameCount && frameTimestamp(nextFrameIndex, frameRate) < Math.min(localTimestamp, segmentDurationMicroseconds)) {
            await encodeCanvasFrame(heldFrame, nextFrameIndex);
            nextFrameIndex += 1;
          }
          closeVideoFrame(heldFrame, metrics);
        }
        heldFrame = frame;
      }).catch((error) => {
        decoderFailure ||= error;
        closeVideoFrame(frame, metrics);
      }).finally(() => {
        pendingFrames -= 1;
      });
    },
    error(error) {
      decoderFailure ||= error;
    },
  });
  decoder.configure(videoDecoderConfig(input));

  const encodeCanvasFrame = async (source: VideoFrame, frameIndex: number) => {
    throwIfAborted(signal);
    throwCodecFailure(decoderFailure);
    await waitForCodecQueue(videoEncoder, "encodeQueueSize", 6, signal);
    if (metrics) {
      metrics.maxVideoEncodeQueueSize = Math.max(
        metrics.maxVideoEncodeQueueSize,
        videoEncoder.encodeQueueSize,
      );
    }
    const localTimestamp = frameTimestamp(frameIndex, frameRate);
    const absoluteFrameIndex = startFrameIndex + frameIndex;
    const outputTimestamp = frameTimestamp(absoluteFrameIndex, frameRate);
    const frameDurationMicroseconds = Math.max(1, frameTimestamp(absoluteFrameIndex + 1, frameRate) - outputTimestamp);
    const localTimeSeconds = localTimestamp / 1_000_000;
    drawVideoFrame(context, source, descriptor, task, baseDimensions, options.normalizeForConcat, localTimeSeconds, inputVideoMasks, freezeState);
    const frame = new VideoFrame(canvas, { timestamp: outputTimestamp, duration: frameDurationMicroseconds, alpha: "discard" });
    try {
      videoEncoder.encode(frame, { keyFrame: options.onEncodedFrame(outputTimestamp, frameIndex === 0) });
    } finally {
      closeVideoFrame(frame, metrics);
    }
  };

  try {
    await readSelectedRecords(input.file, selectedRecords, async (record, data) => {
      throwCodecFailure(decoderFailure);
      await waitForCombinedDecodeCapacity(decoder, () => pendingFrames, signal);
      const timestamp = Math.round((record.sample.cts / record.sample.timescale - record.mediaTimeOffsetSeconds) * 1_000_000);
      const duration = Math.max(1, Math.round(record.sample.duration / record.sample.timescale * 1_000_000));
      decoder.decode(new EncodedVideoChunk({
        type: record.sample.isSync ? "key" : "delta",
        timestamp,
        duration,
        data,
      }));
      if (metrics) {
        metrics.maxVideoDecodeQueueSize = Math.max(
          metrics.maxVideoDecodeQueueSize,
          decoder.decodeQueueSize,
        );
      }
      options.reportProgress(
        "decode",
        Math.min(options.totalDurationMicroseconds, segmentOffsetMicroseconds + Math.max(0, timestamp - startMicroseconds)),
        options.totalDurationMicroseconds,
        workerMessage(options.language, "video.messages.video.processing"),
      );
    }, target, signal, metrics);
    await decoder.flush();
    await processing;
    throwCodecFailure(decoderFailure);
    if (!heldFrame) throw new Error("The selected range contains no decodable video frames");
    while (nextFrameIndex < expectedFrameCount) {
      await encodeCanvasFrame(heldFrame, nextFrameIndex);
      nextFrameIndex += 1;
    }
  } finally {
    if (heldFrame) closeVideoFrame(heldFrame, metrics);
    await flushAndCloseCodec(decoder);
  }
}

export async function encodeAudioInputs(
  request: VideoStreamRunRequest,
  inputs: ParsedInput[],
  encoder: AudioEncoder,
  target: VideoResultRandomAccessTarget,
  signal: AbortSignal,
  throwAsyncFailure: () => void,
  frameRate: number,
  metrics?: VideoWebCodecsMetrics,
) {
  const firstAudio = inputs[0]?.profile.audio;
  if (!firstAudio) return;
  const outputConfig = createVideoWebCodecsAudioEncoderConfig(
    request.task,
    firstAudio.sampleRate!,
    firstAudio.channelCount!,
    request.job.mode === "concat",
  );
  const quantizedRanges = quantizeRangesToFrameGrid(request.job.inputs, frameRate);
  for (let inputIndex = 0; inputIndex < inputs.length; inputIndex += 1) {
    throwIfAborted(signal);
    const input = inputs[inputIndex];
    const descriptor = request.job.inputs[inputIndex];
    const quantizedRange = quantizedRanges[inputIndex];
    const trimEnd = quantizedRange.quantizedEnd;
    const segmentOffsetMicroseconds = quantizedRange.outputStartMicroseconds;
    if (!input.audio || !input.profile.audio) throw new Error("The audio track is unavailable");
    const samples = input.audio.samples.filter((sample) => {
      const start = sample.dts / sample.timescale - input.audio!.mediaTimeOffsetSeconds;
      const end = (sample.dts + sample.duration) / sample.timescale - input.audio!.mediaTimeOffsetSeconds;
      return end > descriptor.start + 1e-9 && start < trimEnd - 1e-9;
    });
    const records = samples.map((sample) => ({
      kind: "audio" as const,
      sample,
      mediaTimeOffsetSeconds: input.audio!.mediaTimeOffsetSeconds,
    }));
    let decoderFailure: unknown;
    let pendingAudio = 0;
    let processing = Promise.resolve();
    let encodedFrames = 0;
    const segmentStartOutputFrames = Math.round(quantizedRange.outputStartMicroseconds * outputConfig.sampleRate / 1_000_000);
    const segmentEndOutputFrames = Math.round(quantizedRange.outputEndMicroseconds * outputConfig.sampleRate / 1_000_000);
    const segmentOutputFrames = Math.max(1, segmentEndOutputFrames - segmentStartOutputFrames);
    const inputAudioMasks = resolveMaskRangesForInput(
      request.task.audioMaskRanges,
      request.task.audioMaskStyle ?? "mute",
      inputIndex,
      quantizedRange.quantizedDuration,
      quantizedRange.outputStartMicroseconds / 1_000_000,
    );
    const fadeOptions: AudioChunkFadeOptions | undefined = inputs.length > 1
      ? {
          fadeIn: inputIndex > 0,
          fadeOut: inputIndex < inputs.length - 1,
          fadeSeconds: 0.004,
        }
      : undefined;
    let resampler: ContinuousAudioResampler | undefined;
    const emitPcmFrames = async (planes: Float32Array, frameCount: number) => {
      const remainingCapacity = segmentOutputFrames - encodedFrames;
      if (remainingCapacity <= 0 || frameCount <= 0) return;
      const emitCount = Math.min(frameCount, remainingCapacity);
      const output = emitCount === frameCount
        ? planes
        : slicePlanarFrames(planes, frameCount, emitCount, outputConfig.numberOfChannels);
      applyAudioPostProcessing(
        output,
        emitCount,
        outputConfig.numberOfChannels,
        outputConfig.sampleRate,
        segmentOffsetMicroseconds,
        encodedFrames,
        segmentOutputFrames,
        fadeOptions,
        inputAudioMasks,
      );
      const timestamp = segmentOffsetMicroseconds + Math.round(encodedFrames / outputConfig.sampleRate * 1_000_000);
      const audioData = new AudioData({
        format: "f32-planar",
        sampleRate: outputConfig.sampleRate,
        numberOfFrames: emitCount,
        numberOfChannels: outputConfig.numberOfChannels,
        timestamp,
        data: output,
      });
      await waitForCodecQueue(encoder, "encodeQueueSize", 8, signal);
      if (metrics) {
        metrics.maxAudioEncodeQueueSize = Math.max(
          metrics.maxAudioEncodeQueueSize,
          encoder.encodeQueueSize,
        );
      }
      try {
        encoder.encode(audioData);
        encodedFrames += emitCount;
      } finally {
        audioData.close();
      }
    };
    const emitSyntheticFrames = async (frameCount: number) => {
      let remaining = frameCount;
      const maxChunkFrames = Math.max(1024, Math.round(outputConfig.sampleRate / 10));
      while (remaining > 0) {
        throwIfAborted(signal);
        throwAsyncFailure();
        const chunkFrames = Math.min(remaining, maxChunkFrames);
        const output = new Float32Array(chunkFrames * outputConfig.numberOfChannels);
        if (inputAudioMasks.length) {
          for (let frameIndex = 0; frameIndex < chunkFrames; frameIndex += 1) {
            const localSeconds = (encodedFrames + frameIndex) / outputConfig.sampleRate;
            const matchedMask = findTimeRange(inputAudioMasks, localSeconds);
            if (!matchedMask || matchedMask.style !== "bleep") continue;
            const timelineSeconds = segmentOffsetMicroseconds / 1_000_000 + localSeconds;
            const bleepValue = Math.sin(2 * Math.PI * 1000 * timelineSeconds) * 0.18;
            for (let channel = 0; channel < outputConfig.numberOfChannels; channel += 1) {
              output[channel * chunkFrames + frameIndex] = bleepValue;
            }
          }
        }
        const timestamp = segmentOffsetMicroseconds + Math.round(encodedFrames / outputConfig.sampleRate * 1_000_000);
        const synthetic = new AudioData({
          format: "f32-planar",
          sampleRate: outputConfig.sampleRate,
          numberOfFrames: chunkFrames,
          numberOfChannels: outputConfig.numberOfChannels,
          timestamp,
          data: output,
        });
        await waitForCodecQueue(encoder, "encodeQueueSize", 8, signal);
        if (metrics) {
          metrics.maxAudioEncodeQueueSize = Math.max(
            metrics.maxAudioEncodeQueueSize,
            encoder.encodeQueueSize,
          );
        }
        try {
          encoder.encode(synthetic);
          encodedFrames += chunkFrames;
        } finally {
          synthetic.close();
        }
        remaining -= chunkFrames;
      }
    };
    const decoder = new AudioDecoder({
      output(data) {
        pendingAudio += 1;
        if (metrics) metrics.decodedAudioData += 1;
        processing = processing.then(async () => {
          throwIfAborted(signal);
          throwAsyncFailure();
          const dataStartSeconds = data.timestamp / 1_000_000;
          const startFrame = Math.max(0, Math.ceil((descriptor.start - dataStartSeconds) * data.sampleRate - 1e-6));
          const endFrame = Math.min(
            data.numberOfFrames,
            Math.max(startFrame, Math.floor((trimEnd - dataStartSeconds) * data.sampleRate + 1e-6)),
          );
          const sourceFrameCount = endFrame - startFrame;
          if (sourceFrameCount <= 0) return;
          const effectiveChunkStartSeconds = dataStartSeconds + startFrame / data.sampleRate;
          const expectedFramesBeforeChunk = Math.min(
            segmentOutputFrames,
            Math.max(0, Math.round((effectiveChunkStartSeconds - descriptor.start) * outputConfig.sampleRate)),
          );
          if (expectedFramesBeforeChunk > encodedFrames + Math.round(outputConfig.sampleRate * 0.002)) {
            if (resampler) {
              const flushed = resampler.flush();
              if (flushed) await emitPcmFrames(flushed.planes, flushed.numberOfFrames);
              resampler = undefined;
            }
            if (expectedFramesBeforeChunk > encodedFrames) {
              await emitSyntheticFrames(expectedFramesBeforeChunk - encodedFrames);
            }
          }
          if (resampler && resampler.inputSampleRate !== data.sampleRate) {
            const flushed = resampler.flush();
            if (flushed) await emitPcmFrames(flushed.planes, flushed.numberOfFrames);
            resampler = undefined;
          }
          if (!resampler) {
            resampler = new ContinuousAudioResampler(
              data.sampleRate,
              outputConfig.sampleRate,
              outputConfig.numberOfChannels,
            );
          }
          const planes: Float32Array[] = [];
          for (let channel = 0; channel < data.numberOfChannels; channel += 1) {
            const plane = new Float32Array(sourceFrameCount);
            data.copyTo(plane, {
              format: "f32-planar",
              planeIndex: channel,
              frameOffset: startFrame,
              frameCount: sourceFrameCount,
            });
            planes.push(plane);
          }
          const resampled = resampler.push(planes, sourceFrameCount);
          if (resampled) await emitPcmFrames(resampled.planes, resampled.numberOfFrames);
        }).catch((error) => {
          decoderFailure ||= error;
        }).finally(() => {
          closeAudioData(data, metrics);
          pendingAudio -= 1;
        });
      },
      error(error) {
        decoderFailure ||= error;
      },
    });
    decoder.configure(audioDecoderConfig(input.profile.audio));
    try {
      await readSelectedRecords(input.file, records, async (record, bytes) => {
        throwCodecFailure(decoderFailure);
        await waitForCombinedAudioDecodeCapacity(decoder, () => pendingAudio, signal);
        const timestamp = Math.round((record.sample.dts / record.sample.timescale - record.mediaTimeOffsetSeconds) * 1_000_000);
        const duration = Math.max(1, Math.round(record.sample.duration / record.sample.timescale * 1_000_000));
        decoder.decode(new EncodedAudioChunk({ type: "key", timestamp, duration, data: bytes }));
        if (metrics) {
          metrics.maxAudioDecodeQueueSize = Math.max(
            metrics.maxAudioDecodeQueueSize,
            decoder.decodeQueueSize,
          );
        }
      }, target, signal, metrics);
      await decoder.flush();
      await processing;
      throwCodecFailure(decoderFailure);
      if (resampler) {
        const flushed = resampler.flush();
        if (flushed) await emitPcmFrames(flushed.planes, flushed.numberOfFrames);
        resampler = undefined;
      }
      if (encodedFrames < segmentOutputFrames) {
        await emitSyntheticFrames(segmentOutputFrames - encodedFrames);
      }
    } finally {
      await flushAndCloseCodec(decoder);
    }
  }
}
