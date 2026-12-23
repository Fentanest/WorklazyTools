import { findTimeRange, type ResolvedMaskRange } from "./videoRanges.ts";

export interface ResampledAudioChunk {
  planes: Float32Array;
  numberOfFrames: number;
}

export interface AudioChunkFadeOptions {
  fadeIn: boolean;
  fadeOut: boolean;
  fadeSeconds: number;
}

/**
 * Continuous drift-free linear audio resampler across chunk boundaries.
 *
 * Uses exact reduced rational sample-rate ratios (P = inputRate / gcd, Q = outputRate / gcd)
 * and tracks cumulative input/output frame indices plus the trailing sample of the prior chunk
 * so resampling (e.g. 44.1kHz -> 48kHz) accumulates zero rounding drift and remains continuous
 * across chunk boundaries.
 */
export class ContinuousAudioResampler {
  readonly inputSampleRate: number;
  readonly outputSampleRate: number;
  readonly outputChannels: number;
  private readonly p: number;
  private readonly q: number;
  private readonly previousInputSamples: Float32Array;
  private hasPreviousSample = false;
  private totalInputFrames = 0;
  private nextOutputFrame = 0;

  constructor(
    inputSampleRate: number,
    outputSampleRate: number,
    outputChannels: number,
  ) {
    this.inputSampleRate = inputSampleRate;
    this.outputSampleRate = outputSampleRate;
    this.outputChannels = outputChannels;
    const safeIn = Math.max(1, Math.round(inputSampleRate));
    const safeOut = Math.max(1, Math.round(outputSampleRate));
    const divisor = gcd(safeIn, safeOut);
    this.p = safeIn / divisor;
    this.q = safeOut / divisor;
    this.previousInputSamples = new Float32Array(Math.max(1, outputChannels));
  }

  get emittedOutputFrames() {
    return this.nextOutputFrame;
  }

  get consumedInputFrames() {
    return this.totalInputFrames;
  }

  push(inputPlanes: readonly Float32Array[], sourceFrameCount: number): ResampledAudioChunk | undefined {
    if (sourceFrameCount <= 0 || !inputPlanes.length) return undefined;
    const chunkBaseInputIndex = this.totalInputFrames;
    const lastAvailableIndex = chunkBaseInputIndex + sourceFrameCount - 1;

    if (this.p === 1 && this.q === 1) {
      const output = new Float32Array(sourceFrameCount * this.outputChannels);
      for (let channel = 0; channel < this.outputChannels; channel += 1) {
        const destination = output.subarray(channel * sourceFrameCount, (channel + 1) * sourceFrameCount);
        for (let frameIndex = 0; frameIndex < sourceFrameCount; frameIndex += 1) {
          destination[frameIndex] = channelSample(inputPlanes, channel, frameIndex, this.outputChannels);
        }
        this.previousInputSamples[channel] = destination[sourceFrameCount - 1];
      }
      this.hasPreviousSample = true;
      this.totalInputFrames += sourceFrameCount;
      this.nextOutputFrame += sourceFrameCount;
      return { planes: output, numberOfFrames: sourceFrameCount };
    }

    const maxReadyOutputFrame = Math.floor((lastAvailableIndex * this.q) / this.p);
    const outputFrameCount = maxReadyOutputFrame - this.nextOutputFrame + 1;
    let result: ResampledAudioChunk | undefined;
    if (outputFrameCount > 0) {
      const output = new Float32Array(outputFrameCount * this.outputChannels);
      const startOutputFrame = this.nextOutputFrame;
      for (let channel = 0; channel < this.outputChannels; channel += 1) {
        const destination = output.subarray(channel * outputFrameCount, (channel + 1) * outputFrameCount);
        const previousSample = this.previousInputSamples[channel];
        for (let index = 0; index < outputFrameCount; index += 1) {
          const globalOutputFrame = startOutputFrame + index;
          const scaled = globalOutputFrame * this.p;
          const leftGlobalIndex = Math.floor(scaled / this.q);
          const remainder = scaled - leftGlobalIndex * this.q;
          const leftLocalIndex = leftGlobalIndex - chunkBaseInputIndex;
          const left = leftLocalIndex < 0
            ? previousSample
            : channelSample(inputPlanes, channel, leftLocalIndex, this.outputChannels);
          if (remainder === 0) {
            destination[index] = left;
          } else {
            const rightLocalIndex = leftLocalIndex + 1;
            const right = rightLocalIndex < 0
              ? previousSample
              : channelSample(inputPlanes, channel, Math.min(sourceFrameCount - 1, rightLocalIndex), this.outputChannels);
            destination[index] = left + (right - left) * (remainder / this.q);
          }
        }
      }
      this.nextOutputFrame = maxReadyOutputFrame + 1;
      result = { planes: output, numberOfFrames: outputFrameCount };
    }

    for (let channel = 0; channel < this.outputChannels; channel += 1) {
      this.previousInputSamples[channel] = channelSample(inputPlanes, channel, sourceFrameCount - 1, this.outputChannels);
    }
    this.hasPreviousSample = true;
    this.totalInputFrames += sourceFrameCount;
    return result;
  }

  flush(): ResampledAudioChunk | undefined {
    if (!this.hasPreviousSample || this.totalInputFrames <= 0) return undefined;
    const targetTotalOutputFrames = Math.round((this.totalInputFrames * this.q) / this.p);
    const remainingFrames = targetTotalOutputFrames - this.nextOutputFrame;
    if (remainingFrames <= 0) return undefined;
    const output = new Float32Array(remainingFrames * this.outputChannels);
    for (let channel = 0; channel < this.outputChannels; channel += 1) {
      output.fill(this.previousInputSamples[channel], channel * remainingFrames, (channel + 1) * remainingFrames);
    }
    this.nextOutputFrame = targetTotalOutputFrames;
    return { planes: output, numberOfFrames: remainingFrames };
  }
}

export function applyAudioPostProcessing(
  planes: Float32Array,
  outputFrameCount: number,
  outputChannels: number,
  outputSampleRate: number,
  segmentOffsetMicroseconds: number,
  priorOutputFrames: number,
  segmentOutputFrames: number,
  fade?: AudioChunkFadeOptions,
  inputAudioMasks?: readonly ResolvedMaskRange<"mute" | "bleep">[],
) {
  const gains = createFadeGains(
    outputFrameCount,
    priorOutputFrames,
    segmentOutputFrames,
    outputSampleRate,
    fade,
  );
  const hasMasks = Boolean(inputAudioMasks?.length);
  if (!gains && !hasMasks) return;
  const segmentOffsetSeconds = segmentOffsetMicroseconds / 1_000_000;
  for (let frameIndex = 0; frameIndex < outputFrameCount; frameIndex += 1) {
    const localSeconds = (priorOutputFrames + frameIndex) / outputSampleRate;
    const matchedMask = hasMasks ? findTimeRange(inputAudioMasks!, localSeconds) : undefined;
    if (matchedMask) {
      const value = matchedMask.style === "bleep"
        ? Math.sin(2 * Math.PI * 1000 * (segmentOffsetSeconds + localSeconds)) * 0.18
        : 0;
      for (let channel = 0; channel < outputChannels; channel += 1) {
        planes[channel * outputFrameCount + frameIndex] = value;
      }
      continue;
    }
    if (gains) {
      const gain = gains[frameIndex];
      if (gain !== 1) {
        for (let channel = 0; channel < outputChannels; channel += 1) {
          planes[channel * outputFrameCount + frameIndex] *= gain;
        }
      }
    }
  }
}

export function slicePlanarFrames(
  planes: Float32Array,
  sourceFrameCount: number,
  targetFrameCount: number,
  channels: number,
) {
  const sliced = new Float32Array(targetFrameCount * channels);
  for (let channel = 0; channel < channels; channel += 1) {
    const sourceOffset = channel * sourceFrameCount;
    sliced.set(planes.subarray(sourceOffset, sourceOffset + targetFrameCount), channel * targetFrameCount);
  }
  return sliced;
}

function createFadeGains(
  outputFrameCount: number,
  priorOutputFrames: number,
  segmentOutputFrames: number,
  outputSampleRate: number,
  fade?: AudioChunkFadeOptions,
) {
  if (!fade || (!fade.fadeIn && !fade.fadeOut)) return undefined;
  const fadeFrames = Math.max(1, Math.round(Math.max(0, fade.fadeSeconds) * outputSampleRate));
  const gains = new Float32Array(outputFrameCount);
  for (let frameIndex = 0; frameIndex < outputFrameCount; frameIndex += 1) {
    const absoluteIndex = priorOutputFrames + frameIndex;
    let gain = 1;
    if (fade.fadeIn) gain = Math.min(gain, Math.max(0, Math.min(1, absoluteIndex / fadeFrames)));
    if (fade.fadeOut) gain = Math.min(gain, Math.max(0, Math.min(1, (segmentOutputFrames - 1 - absoluteIndex) / fadeFrames)));
    gains[frameIndex] = gain;
  }
  return gains;
}

function channelSample(planes: readonly Float32Array[], outputChannel: number, frameIndex: number, outputChannels: number) {
  if (outputChannels === 1 && planes.length > 1) {
    let sum = 0;
    for (let index = 0; index < planes.length; index += 1) sum += planes[index][frameIndex];
    return sum / planes.length;
  }
  if (planes.length === 1) return planes[0][frameIndex];
  return planes[Math.min(outputChannel, planes.length - 1)][frameIndex];
}

function gcd(left: number, right: number) {
  let a = Math.abs(Math.round(left));
  let b = Math.abs(Math.round(right));
  while (b !== 0) {
    const remainder = a % b;
    a = b;
    b = remainder;
  }
  return Math.max(1, a);
}
