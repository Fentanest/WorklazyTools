import { Muxer, StreamTarget } from "mp4-muxer";
import { insertVideoEditListInMoov } from "./videoMp4EditList.ts";
import { quantizeRangesToFrameGrid } from "./videoRanges.ts";
import {
  planCopiedAudioSamples,
  resolveStreamCopySegmentTiming,
  selectAudioStreamSamples,
  selectVideoStreamSamples,
  type VideoStreamCopyMetrics,
} from "./videoStreamCopy.ts";
import { parseHybridAudio, type ParsedInput } from "./videoStreamMp4Parser.ts";
import { readSelectedRecords, type SelectedRecord } from "./videoStreamRecordReader.ts";
import type { VideoStreamIoMetrics } from "./videoStreamIo.ts";
import {
  exactArrayBuffer,
  isQuotaError,
  reasonError,
  throwIfAborted,
  VideoStreamingStageError,
} from "./videoStreamCodecUtils.ts";
import { createVideoOutputName } from "./videoProcessingShared.ts";
import { workerMessage } from "../../i18n/workerMessages.ts";
import type { VideoResultRandomAccessTarget } from "./videoResultStorage.worker.ts";
import type { VideoProgressStage } from "./videoProcessingProgress.ts";
import type { VideoStreamInputDescriptor, VideoStreamRunRequest } from "./videoStreamWorkerClient.ts";

export { readSelectedRecords, type SelectedRecord } from "./videoStreamRecordReader.ts";

const OUTPUT_CHUNK_BYTES = 1024 * 1024;

export type VideoProgressReporter = (
  stage: VideoProgressStage,
  completedUnits: number,
  totalUnits: number,
  message: string,
  explicitCompletion?: boolean,
) => void;

export interface MuxJobOptions {
  signal?: AbortSignal;
  metrics?: VideoStreamCopyMetrics;
  reportProgress: VideoProgressReporter;
}

export async function muxCopiedAudio(
  request: VideoStreamRunRequest,
  inputs: ParsedInput[],
  muxer: Muxer<StreamTarget>,
  target: VideoResultRandomAccessTarget,
  signal: AbortSignal,
  frameRate: number,
  quantizedRanges: readonly { outputStartMicroseconds: number; outputEndMicroseconds: number }[],
  metrics?: VideoStreamIoMetrics,
) {
  const firstAudio = inputs[0]?.profile.audio;
  if (!firstAudio) return;
  let sentMetadata = false;
  const effectiveQuantizedRanges = quantizedRanges.length
    ? quantizedRanges
    : quantizeRangesToFrameGrid(request.job.inputs, frameRate);
  const sources = inputs.map((input, inputIndex) => {
    const descriptor = request.job.inputs[inputIndex];
    if (!input.audio) throw new Error("The audio track is unavailable");
    const samples = selectAudioStreamSamples(
      input.audio.samples,
      descriptor.start,
      descriptor.end,
      input.audio.mediaTimeOffsetSeconds,
    );
    return {
      samples,
      mediaTimeOffsetSeconds: input.audio.mediaTimeOffsetSeconds,
      startSeconds: descriptor.start,
      endSeconds: descriptor.end,
    };
  });
  const plans = planCopiedAudioSamples(sources, effectiveQuantizedRanges);
  for (let inputIndex = 0; inputIndex < inputs.length; inputIndex += 1) {
    throwIfAborted(signal);
    const input = inputs[inputIndex];
    const records: SelectedRecord[] = plans[inputIndex].map((placement) => ({
      kind: "audio" as const,
      sample: placement.sample,
      mediaTimeOffsetSeconds: input.audio!.mediaTimeOffsetSeconds,
      timestampMicroseconds: placement.timestampMicroseconds,
      durationMicroseconds: placement.durationMicroseconds,
    }));
    await readSelectedRecords(input.file, records, (record, data) => {
      const timestamp = record.timestampMicroseconds ?? 0;
      const duration = record.durationMicroseconds ?? Math.max(1, Math.round(record.sample.duration / record.sample.timescale * 1_000_000));
      const metadata = sentMetadata ? undefined : {
        decoderConfig: {
          codec: firstAudio.codecName,
          numberOfChannels: firstAudio.channelCount!,
          sampleRate: firstAudio.sampleRate!,
          description: exactArrayBuffer(firstAudio.configuration),
        },
      };
      muxer.addAudioChunkRaw(data, "key", timestamp, duration, metadata);
      sentMetadata = true;
    }, target, signal, metrics);
  }
}

export async function muxJob(
  request: VideoStreamRunRequest,
  inputs: ParsedInput[],
  target: VideoResultRandomAccessTarget,
  options: MuxJobOptions,
) {
  const { signal, metrics, reportProgress } = options;
  const first = inputs[0];
  const hybridAudio = request.hybridAudioBuffer
    ? await parseHybridAudio(new File([request.hybridAudioBuffer], "hybrid-audio.m4a", { type: "audio/mp4" }), signal, metrics)
    : undefined;
  if (request.hybridAudioBuffer) request.hybridAudioBuffer = undefined;
  const includeAudio = !hybridAudio && request.task.audioMode === "copy" && Boolean(first.audio && first.profile.audio);
  const selections = inputs.map((input, inputIndex) => selectInputSamples(input, request.job.inputs[inputIndex], includeAudio));
  if (metrics) {
    metrics.segments = selections.map((selection, index) => ({
      requestedStartSeconds: request.job.inputs[index].start,
      requestedEndSeconds: request.job.inputs[index].end,
      snappedPresentationSeconds: selection.snappedPresentationSeconds,
      firstVideoDecodeSeconds: selection.firstVideoDecodeSeconds,
      firstAudioDecodeSeconds: selection.firstAudioDecodeSeconds,
    }));
  }
  const firstSelection = selections[0];
  const firstVideoCtoSeconds = firstSelection
    ? Math.max(0, Math.round((firstSelection.snappedPresentationSeconds - firstSelection.firstVideoDecodeSeconds) * 1_000_000)) / 1_000_000
    : 0;
  const patchEditList = firstVideoCtoSeconds > 0;
  let ftypSize = 0;
  let moovStart: number | undefined;
  let moovEnd = 0;
  const moovChunks: Array<{ position: number; data: Uint8Array }> = [];
  const writeTarget = (data: Uint8Array, position: number) => {
    try {
      target.write(data, position);
    } catch (error) {
      throw new VideoStreamingStageError(isQuotaError(error) ? "quota" : "mux-write");
    }
  };
  const streamTarget = new StreamTarget({
    chunked: true,
    chunkSize: OUTPUT_CHUNK_BYTES,
    onData(data, position) {
      if (!patchEditList) {
        writeTarget(data, position);
        return;
      }
      if (position === 0 && data.byteLength >= 8) {
        const type = String.fromCharCode(data[4], data[5], data[6], data[7]);
        if (type === "ftyp") {
          const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
          const size = view.getUint32(0, false);
          if (size >= 8 && size <= data.byteLength) ftypSize = size;
        }
      }
      if (ftypSize > 0 && moovStart === undefined && position <= ftypSize && position + data.byteLength >= ftypSize + 8) {
        const offset = ftypSize - position;
        if (String.fromCharCode(data[offset + 4], data[offset + 5], data[offset + 6], data[offset + 7]) === "mdat") {
          const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
          let mdatSize = view.getUint32(offset, false);
          let headerSize = 8;
          if (mdatSize === 1 && offset + 16 <= data.byteLength) {
            mdatSize = view.getUint32(offset + 8, false) * 4294967296 + view.getUint32(offset + 12, false);
            headerSize = 16;
          }
          if (mdatSize > headerSize) moovStart = ftypSize + mdatSize;
        }
      }
      if (moovStart !== undefined && position + data.byteLength > moovStart) {
        if (position < moovStart) {
          const prefixLength = Math.min(data.byteLength, moovStart - position);
          writeTarget(data.subarray(0, prefixLength), position);
        }
        const moovOffset = Math.max(0, moovStart - position);
        if (moovOffset < data.byteLength) {
          moovChunks.push({ position: position + moovOffset, data: data.slice(moovOffset) });
          moovEnd = Math.max(moovEnd, position + data.byteLength);
        }
        return;
      }
      writeTarget(data, position);
    },
  });
  const muxer = new Muxer({
    target: streamTarget,
    video: {
      codec: first.profile.codec === "h264" ? "avc" : "hevc",
      width: first.profile.video.width!,
      height: first.profile.video.height!,
    },
    audio: hybridAudio ? {
      codec: "aac",
      numberOfChannels: hybridAudio.channelCount,
      sampleRate: hybridAudio.sampleRate,
    } : includeAudio ? {
      codec: "aac",
      numberOfChannels: first.profile.audio!.channelCount!,
      sampleRate: first.profile.audio!.sampleRate!,
    } : undefined,
    fastStart: false,
    firstTimestampBehavior: "cross-track-offset",
  });
  const selectedBytes = selections.reduce((total, selection) => total + selection.records.reduce((sum, record) => sum + record.sample.size, 0), 0);
  let copiedBytes = 0;
  let segmentOffsetMicroseconds = 0;
  let sentVideoMetadata = false;
  let sentAudioMetadata = false;
  let hybridAudioIndex = 0;
  let hybridAudioMetadataSent = false;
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
    }
  };
  for (let inputIndex = 0; inputIndex < inputs.length; inputIndex += 1) {
    throwIfAborted(signal);
    const input = inputs[inputIndex];
    const selection = selections[inputIndex];
    await readSelectedRecords(input.file, selection.records, async (record, data) => {
      const decodeSeconds = record.sample.dts / record.sample.timescale - record.mediaTimeOffsetSeconds;
      const presentationSeconds = record.sample.cts / record.sample.timescale - record.mediaTimeOffsetSeconds;
      const durationMicroseconds = Math.max(1, Math.round(record.sample.duration / record.sample.timescale * 1_000_000));
      if (record.kind === "video") {
        const decodeMicroseconds = Math.max(0, Math.round((decodeSeconds - selection.videoOriginDecodeSeconds) * 1_000_000)) + segmentOffsetMicroseconds;
        const presentationMicroseconds = Math.max(0, Math.round((presentationSeconds - selection.videoOriginDecodeSeconds) * 1_000_000)) + segmentOffsetMicroseconds;
        const metadata = sentVideoMetadata ? undefined : {
          decoderConfig: {
            codec: first.profile.video.codecName,
            codedWidth: first.profile.video.width,
            codedHeight: first.profile.video.height,
            description: exactArrayBuffer(first.profile.video.configuration),
          },
        };
        muxer.addVideoChunkRaw(
          data,
          record.sample.isSync ? "key" : "delta",
          presentationMicroseconds,
          durationMicroseconds,
          metadata,
          presentationMicroseconds - decodeMicroseconds,
        );
        sentVideoMetadata = true;
        drainHybridAudio(presentationMicroseconds);
      } else {
        const presentationMicroseconds = Math.max(0, Math.round((presentationSeconds - selection.audioOriginSeconds) * 1_000_000)) + segmentOffsetMicroseconds;
        const metadata = sentAudioMetadata ? undefined : {
          decoderConfig: {
            codec: first.profile.audio!.codecName,
            numberOfChannels: first.profile.audio!.channelCount!,
            sampleRate: first.profile.audio!.sampleRate!,
            description: exactArrayBuffer(first.profile.audio!.configuration),
          },
        };
        muxer.addAudioChunkRaw(data, "key", presentationMicroseconds, durationMicroseconds, metadata);
        sentAudioMetadata = true;
      }
      copiedBytes += record.sample.size;
      reportProgress(
        "mux",
        copiedBytes,
        Math.max(1, selectedBytes),
        workerMessage(request.language, "video.messages.video.copyingSelectedRange", { p0: inputIndex + 1, p1: inputs.length }),
      );
    }, target, signal, metrics);
    segmentOffsetMicroseconds += Math.max(1, Math.round(selection.durationSeconds * 1_000_000));
  }
  drainHybridAudio();
  if (hybridAudio) {
    if (!hybridAudioMetadataSent) throw new Error("Masked audio samples are unavailable");
    hybridAudio.packets.length = 0;
  }
  muxer.finalize();
  if (patchEditList && moovStart !== undefined && moovChunks.length) {
    const moovBytes = new Uint8Array(moovEnd - moovStart);
    for (const chunk of moovChunks) {
      const offset = chunk.position - moovStart;
      if (offset >= 0 && offset + chunk.data.byteLength <= moovBytes.byteLength) {
        moovBytes.set(chunk.data, offset);
      }
    }
    const patchedMoov = insertVideoEditListInMoov(moovBytes, firstVideoCtoSeconds);
    writeTarget(patchedMoov, moovStart);
  }
  await target.flush();
  reportProgress("mux", selectedBytes, Math.max(1, selectedBytes), workerMessage(request.language, "video.messages.video.finalizingCompletedVideo"), true);
  const outputName = createVideoOutputName(request.job.name, request.task, request.job.mode === "concat", request.fileLabels);
  const output = await target.complete(outputName, "video/mp4");
  reportProgress("write", output.size, output.size, workerMessage(request.language, "video.messages.video.resultReadyCheckingTheNextJob", { p0: 1, p1: 1 }), true);
  return output;
}

export function selectInputSamples(input: ParsedInput, descriptor: VideoStreamInputDescriptor, includeAudio: boolean) {
  const video = selectVideoStreamSamples(
    input.video.samples,
    descriptor.start,
    descriptor.end,
    input.video.mediaTimeOffsetSeconds,
  );
  if (!video) throw reasonError("SAMPLE_TABLE_UNAVAILABLE");
  const timing = resolveStreamCopySegmentTiming(video, input.video.mediaTimeOffsetSeconds, descriptor.end);
  const audioSamples = includeAudio && input.audio
    ? selectAudioStreamSamples(
        input.audio.samples,
        timing.audioOriginSeconds,
        timing.audioEndLimitSeconds,
        input.audio.mediaTimeOffsetSeconds,
      )
    : [];
  const records: SelectedRecord[] = [
    ...video.samples.map((sample) => ({ kind: "video" as const, sample, mediaTimeOffsetSeconds: input.video.mediaTimeOffsetSeconds })),
    ...audioSamples.map((sample) => ({ kind: "audio" as const, sample, mediaTimeOffsetSeconds: input.audio!.mediaTimeOffsetSeconds })),
  ].sort((left, right) => left.sample.offset - right.sample.offset);
  const audioFirstDecode = audioSamples[0]
    ? audioSamples[0].dts / audioSamples[0].timescale - input.audio!.mediaTimeOffsetSeconds
    : Number.POSITIVE_INFINITY;
  const audioEndDecode = audioSamples.length
    ? (audioSamples[audioSamples.length - 1].dts + audioSamples[audioSamples.length - 1].duration) / audioSamples[audioSamples.length - 1].timescale - input.audio!.mediaTimeOffsetSeconds
    : Number.NEGATIVE_INFINITY;
  const audioDurationSeconds = Number.isFinite(audioEndDecode)
    ? Math.max(0, audioEndDecode - timing.audioOriginSeconds)
    : 0;
  return {
    records,
    videoOriginDecodeSeconds: timing.videoOriginDecodeSeconds,
    audioOriginSeconds: timing.audioOriginSeconds,
    durationSeconds: Math.max(timing.videoDurationSeconds, audioDurationSeconds),
    snappedPresentationSeconds: video.snappedPresentationSeconds,
    firstVideoDecodeSeconds: video.firstDecodeSeconds,
    firstAudioDecodeSeconds: Number.isFinite(audioFirstDecode) ? audioFirstDecode : undefined,
  };
}

