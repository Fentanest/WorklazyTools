import type { VideoProcessingFailureStage } from "./videoRouting.ts";
import type { VideoParserReasonCode } from "./videoProbe.ts";
import type { VideoTask } from "./types.ts";
import { compareVideoStreamAudioProfiles, type VideoStreamCopyMetrics, type VideoStreamInputProfile } from "./videoStreamCopy.ts";
import type { VideoWebCodecsMetrics } from "./videoWebCodecs.ts";
import type { ParsedInput } from "./videoStreamMp4Parser.ts";
import type { VideoStreamInputDescriptor } from "./videoStreamWorkerClient.ts";
import { resolveVideoFrameCanvasTransform, resolveVideoFrameTransformLayout } from "./videoWebCodecs.ts";
import { findTimeRange, type ResolvedMaskRange } from "./videoRanges.ts";
import { isStorageQuotaError } from "./videoResultStorage.ts";
import { VideoResultQuotaError } from "./videoResultStorage.worker.ts";

export class VideoStreamingStageError extends Error {
  readonly stage: Exclude<VideoProcessingFailureStage, "audio">;

  constructor(stage: Exclude<VideoProcessingFailureStage, "audio">) {
    super(stage);
    this.stage = stage;
  }
}

export function isQuotaError(error: unknown) {
  return error instanceof VideoResultQuotaError || isStorageQuotaError(error);
}

export function reasonError(reasonCode: VideoParserReasonCode) {
  return Object.assign(new Error(reasonCode), { reasonCode });
}

export function isReasonError(error: unknown): error is Error & { reasonCode: VideoParserReasonCode } {
  return error instanceof Error && "reasonCode" in error;
}

export function exactArrayBuffer(bytes: Uint8Array) {
  return bytes.slice().buffer;
}

export function createMetrics(): VideoStreamCopyMetrics {
  return {
    inputWholeArrayBufferCalls: 0,
    inputSliceArrayBufferCalls: 0,
    inputBytesRead: 0,
    maxInputSliceBytes: 0,
    outputWriteCalls: 0,
    outputCumulativeBytesMonotonic: true,
    outputLastCumulativeBytes: 0,
    maxOutputWriteBytes: 0,
    outputFileSize: 0,
    segments: [],
  };
}

export function createWebCodecsMetrics(): VideoWebCodecsMetrics {
  return {
    inputWholeArrayBufferCalls: 0,
    inputSliceArrayBufferCalls: 0,
    inputBytesRead: 0,
    maxInputSliceBytes: 0,
    outputWriteCalls: 0,
    outputCumulativeBytesMonotonic: true,
    outputLastCumulativeBytes: 0,
    maxOutputWriteBytes: 0,
    outputFileSize: 0,
    decodedVideoFrames: 0,
    closedVideoFrames: 0,
    encodedVideoFrames: 0,
    decodedAudioData: 0,
    closedAudioData: 0,
    encodedAudioData: 0,
    maxVideoDecodeQueueSize: 0,
    maxVideoEncodeQueueSize: 0,
    maxAudioDecodeQueueSize: 0,
    maxAudioEncodeQueueSize: 0,
  };
}

export function videoDecoderConfig(input: ParsedInput): VideoDecoderConfig {
  return {
    codec: input.profile.video.codecName,
    codedWidth: input.profile.video.width,
    codedHeight: input.profile.video.height,
    description: exactArrayBuffer(input.profile.video.configuration),
    hardwareAcceleration: "no-preference",
  };
}

export function audioDecoderConfig(profile: NonNullable<VideoStreamInputProfile["audio"]>): AudioDecoderConfig {
  return {
    codec: profile.codecName,
    sampleRate: profile.sampleRate!,
    numberOfChannels: profile.channelCount!,
    description: exactArrayBuffer(profile.configuration),
  };
}

export function compareAudioProfiles(inputs: readonly ParsedInput[]) {
  return compareVideoStreamAudioProfiles(inputs.map((input) => input.profile));
}

export function validDescriptorFrameRate(value: number | undefined) {
  return Number.isFinite(value) && (value ?? 0) > 0 && (value ?? 0) <= 240;
}

export function frameTimestamp(frameIndex: number, frameRate: number) {
  return Math.round(frameIndex * 1_000_000 / frameRate);
}

export interface FrameFreezeState {
  canvas: OffscreenCanvas;
  context: OffscreenCanvasRenderingContext2D;
  hasFrame: boolean;
}

export function drawVideoFrame(
  context: OffscreenCanvasRenderingContext2D,
  frame: VideoFrame,
  descriptor: VideoStreamInputDescriptor,
  task: Extract<VideoTask, { kind: "encode" }>,
  baseDimensions: readonly [number, number],
  normalizeForConcat: boolean,
  localTimeSeconds: number,
  inputVideoMasks: readonly ResolvedMaskRange<"blackout" | "freeze">[],
  freezeState?: FrameFreezeState,
) {
  const sourceWidth = frame.displayWidth || descriptor.width;
  const sourceHeight = frame.displayHeight || descriptor.height;
  const layout = resolveVideoFrameTransformLayout(
    { width: sourceWidth, height: sourceHeight },
    task,
    baseDimensions,
    normalizeForConcat,
  );
  const activeMask = inputVideoMasks.length
    ? findTimeRange(inputVideoMasks, localTimeSeconds)
    : undefined;
  if (activeMask) {
    const maskStyle = activeMask.style;
    context.setTransform(1, 0, 0, 1, 0, 0);
    if (maskStyle === "freeze" && freezeState) {
      if (freezeState.hasFrame) {
        context.drawImage(freezeState.canvas, 0, 0);
        return;
      }
    } else {
      context.fillStyle = "#000";
      context.fillRect(0, 0, layout.outputWidth, layout.outputHeight);
      return;
    }
  }
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.fillStyle = "#000";
  context.fillRect(0, 0, layout.outputWidth, layout.outputHeight);
  const matrix = resolveVideoFrameCanvasTransform(task.rotation, task.flipHorizontal, baseDimensions);
  context.setTransform(...matrix);
  context.drawImage(
    frame,
    layout.sourceX,
    layout.sourceY,
    layout.sourceWidth,
    layout.sourceHeight,
    layout.destinationX,
    layout.destinationY,
    layout.destinationWidth,
    layout.destinationHeight,
  );
  context.setTransform(1, 0, 0, 1, 0, 0);
  if (freezeState) {
    freezeState.context.setTransform(1, 0, 0, 1, 0, 0);
    freezeState.context.drawImage(context.canvas, 0, 0);
    freezeState.hasFrame = true;
  }
}

export function closeVideoFrame(frame: VideoFrame, metrics?: VideoWebCodecsMetrics) {
  try {
    frame.close();
  } finally {
    if (metrics) metrics.closedVideoFrames += 1;
  }
}

export function closeAudioData(data: AudioData, metrics?: VideoWebCodecsMetrics) {
  try {
    data.close();
  } finally {
    if (metrics) metrics.closedAudioData += 1;
  }
}

type QueueCodec = EventTarget & {
  state: CodecState;
  decodeQueueSize?: number;
  encodeQueueSize?: number;
};

export async function waitForCombinedDecodeCapacity(decoder: VideoDecoder, pending: () => number, signal: AbortSignal) {
  while (decoder.decodeQueueSize + pending() >= 8) await waitForCodecQueueSignal(decoder, signal);
}

export async function waitForCombinedAudioDecodeCapacity(decoder: AudioDecoder, pending: () => number, signal: AbortSignal) {
  while (decoder.decodeQueueSize + pending() >= 12) await waitForCodecQueueSignal(decoder, signal);
}

export async function waitForCodecQueue(
  codec: QueueCodec,
  property: "decodeQueueSize" | "encodeQueueSize",
  limit: number,
  signal: AbortSignal,
) {
  while ((codec[property] ?? 0) >= limit) await waitForCodecQueueSignal(codec, signal);
}

export function waitForCodecQueueSignal(codec: QueueCodec, signal: AbortSignal) {
  throwIfAborted(signal);
  return new Promise<void>((resolve, reject) => {
    const timeout = globalThis.setTimeout(done, 8);
    const aborted = () => {
      cleanup();
      reject(new DOMException("Canceled", "AbortError"));
    };
    function cleanup() {
      globalThis.clearTimeout(timeout);
      codec.removeEventListener("dequeue", done);
      signal.removeEventListener("abort", aborted);
    }
    function done() {
      cleanup();
      resolve();
    }
    codec.addEventListener("dequeue", done, { once: true });
    signal.addEventListener("abort", aborted, { once: true });
  });
}

export async function flushAndCloseCodec(codec: { state: CodecState; flush: () => Promise<void>; close: () => void }) {
  if (codec.state === "closed") return;
  await codec.flush().catch(() => undefined);
  try { codec.close(); } catch { /* the error callback may have closed it */ }
}

export function throwCodecFailure(error: unknown): asserts error is undefined {
  if (error) throw error;
}

export function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException("Canceled", "AbortError");
}

export function isAbortError(error: unknown) {
  return error instanceof DOMException && error.name === "AbortError";
}
