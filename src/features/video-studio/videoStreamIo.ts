import type { VideoStreamCopyMetrics } from "./videoStreamCopy.ts";
import type { VideoWebCodecsMetrics } from "./videoWebCodecs.ts";
import { throwIfAborted } from "./videoStreamCodecUtils.ts";

export type VideoStreamIoMetrics = VideoStreamCopyMetrics | VideoWebCodecsMetrics;

export async function readInputSlice(
  file: File,
  start: number,
  end: number,
  signal?: AbortSignal,
  metrics?: VideoStreamIoMetrics,
) {
  throwIfAborted(signal);
  const byteLength = Math.max(0, end - start);
  if (metrics) {
    metrics.inputSliceArrayBufferCalls += 1;
    metrics.inputBytesRead += byteLength;
    metrics.maxInputSliceBytes = Math.max(metrics.maxInputSliceBytes, byteLength);
  }
  const buffer = await file.slice(start, end).arrayBuffer();
  throwIfAborted(signal);
  return buffer;
}
