import assert from "node:assert/strict";
import test from "node:test";

import type { ParsedInput } from "../../src/features/video-studio/videoStreamMp4Parser.ts";
import { VideoResultQuotaError } from "../../src/features/video-studio/videoProcessingShared.ts";
import {
  audioDecoderConfig,
  closeAudioData,
  closeVideoFrame,
  compareAudioProfiles,
  createMetrics,
  createWebCodecsMetrics,
  exactArrayBuffer,
  flushAndCloseCodec,
  frameTimestamp,
  isAbortError,
  isQuotaError,
  isReasonError,
  reasonError,
  throwIfAborted,
  validDescriptorFrameRate,
  videoDecoderConfig,
  VideoStreamingStageError,
} from "../../src/features/video-studio/videoStreamCodecUtils.ts";

function parsedInput(audioSampleRate = 48_000): ParsedInput {
  return {
    file: new File([new Uint8Array([1])], "input.mp4", { type: "video/mp4" }),
    metadataBytesRead: 1,
    video: { track: {} as never, samples: [], mediaTimeOffsetSeconds: 0, bitrateBps: undefined },
    audio: { track: {} as never, samples: [], mediaTimeOffsetSeconds: 0, bitrateBps: undefined },
    profile: {
      codec: "h264",
      video: {
        codecName: "avc1.64001f",
        sampleEntry: "avc1",
        configuration: new Uint8Array([1, 2, 3]),
        width: 160,
        height: 90,
      },
      audio: {
        codecName: "mp4a.40.2",
        sampleEntry: "mp4a",
        configuration: new Uint8Array([0x12, 0x10]),
        channelCount: 2,
        sampleRate: audioSampleRate,
      },
    },
  };
}

test("metrics factories start at zeroed counters with monotonic output tracking", () => {
  assert.deepEqual(createMetrics(), {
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
  });
  const webCodecs = createWebCodecsMetrics();
  assert.equal(webCodecs.inputSliceArrayBufferCalls, 0);
  assert.equal(webCodecs.closedVideoFrames, 0);
  assert.equal(webCodecs.maxAudioEncodeQueueSize, 0);
  assert.equal(Object.keys(webCodecs).length, 19);
});

test("decoder configs and audio profile comparison use exact profile values", () => {
  const input = parsedInput();
  const videoConfig = videoDecoderConfig(input);
  assert.equal(videoConfig.codec, "avc1.64001f");
  assert.equal(videoConfig.codedWidth, 160);
  assert.equal(videoConfig.codedHeight, 90);
  assert.equal(videoConfig.hardwareAcceleration, "no-preference");
  assert.deepEqual(new Uint8Array(videoConfig.description as ArrayBuffer), new Uint8Array([1, 2, 3]));

  const audioConfig = audioDecoderConfig(input.profile.audio!);
  assert.equal(audioConfig.codec, "mp4a.40.2");
  assert.equal(audioConfig.sampleRate, 48_000);
  assert.equal(audioConfig.numberOfChannels, 2);
  assert.deepEqual(new Uint8Array(audioConfig.description as ArrayBuffer), new Uint8Array([0x12, 0x10]));

  const buffer = exactArrayBuffer(new Uint8Array([9, 8, 7]));
  assert.equal(buffer.byteLength, 3);
  assert.deepEqual(new Uint8Array(buffer), new Uint8Array([9, 8, 7]));

  assert.equal(compareAudioProfiles([input, parsedInput()]), true);
  assert.equal(compareAudioProfiles([input, parsedInput(44_100)]), false);
  assert.equal(compareAudioProfiles([]), false);
});

test("reason errors, abort errors, quota errors and stage errors keep their contracts", () => {
  const reason = reasonError("NOT_ISO_BMFF");
  assert.equal(reason.message, "NOT_ISO_BMFF");
  assert.equal(isReasonError(reason), true);
  assert.equal(isReasonError(new Error("other")), false);

  const controller = new AbortController();
  throwIfAborted(controller.signal);
  controller.abort();
  assert.throws(() => throwIfAborted(controller.signal), (error) => isAbortError(error));
  assert.equal(isAbortError(new Error("other")), false);

  assert.equal(isQuotaError(new VideoResultQuotaError()), true);
  assert.equal(isQuotaError(new Error("other")), false);

  const stage = new VideoStreamingStageError("mux-write");
  assert.equal(stage.stage, "mux-write");
  assert.equal(stage.message, "mux-write");
});

test("frame rate validation, frame timestamps, and codec close helpers match pipeline expectations", async () => {
  assert.equal(validDescriptorFrameRate(30), true);
  assert.equal(validDescriptorFrameRate(240), true);
  assert.equal(validDescriptorFrameRate(undefined), false);
  assert.equal(validDescriptorFrameRate(0), false);
  assert.equal(validDescriptorFrameRate(241), false);
  assert.equal(validDescriptorFrameRate(Number.NaN), false);

  assert.equal(frameTimestamp(0, 30), 0);
  assert.equal(frameTimestamp(1, 30), 33_333);
  assert.equal(frameTimestamp(30, 30), 1_000_000);
  assert.equal(frameTimestamp(1, 30) + frameTimestamp(2, 30), 100_000);

  let videoClosed = 0;
  const videoMetrics = createWebCodecsMetrics();
  closeVideoFrame({ close() { videoClosed += 1; } } as unknown as VideoFrame, videoMetrics);
  assert.equal(videoClosed, 1);
  assert.equal(videoMetrics.closedVideoFrames, 1);

  let audioClosed = 0;
  closeAudioData({ close() { audioClosed += 1; } } as unknown as AudioData, videoMetrics);
  assert.equal(audioClosed, 1);
  assert.equal(videoMetrics.closedAudioData, 1);

  let flushed = 0;
  let codecClosed = 0;
  await flushAndCloseCodec({
    state: "configured",
    flush: async () => { flushed += 1; },
    close: () => { codecClosed += 1; },
  });
  assert.equal(flushed, 1);
  assert.equal(codecClosed, 1);
  await flushAndCloseCodec({
    state: "closed",
    flush: async () => { flushed += 1; },
    close: () => { codecClosed += 1; },
  });
  assert.equal(flushed, 1);
  assert.equal(codecClosed, 1);
});
