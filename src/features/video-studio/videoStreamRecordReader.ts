import type { VideoResultRandomAccessTarget } from "./videoResultStorage.worker.ts";
import type { VideoStreamSampleInfo } from "./videoStreamCopy.ts";
import { readInputSlice, type VideoStreamIoMetrics } from "./videoStreamIo.ts";
import { reasonError, throwIfAborted } from "./videoStreamCodecUtils.ts";

const SAMPLE_READ_WINDOW_BYTES = 8 * 1024 * 1024;

export interface SelectedRecord {
  kind: "video" | "audio";
  sample: VideoStreamSampleInfo;
  mediaTimeOffsetSeconds: number;
  timestampMicroseconds?: number;
  durationMicroseconds?: number;
}

export async function readSelectedRecords(
  file: File,
  records: readonly SelectedRecord[],
  onRecord: (record: SelectedRecord, data: Uint8Array) => void | Promise<void>,
  target: VideoResultRandomAccessTarget | undefined,
  signal?: AbortSignal,
  metrics?: VideoStreamIoMetrics,
) {
  let index = 0;
  while (index < records.length) {
    throwIfAborted(signal);
    const start = records[index].sample.offset;
    const windowLimit = Math.min(file.size, start + SAMPLE_READ_WINDOW_BYTES);
    let end = windowLimit;
    let endIndex = index;
    while (endIndex < records.length) {
      const recordEnd = records[endIndex].sample.offset + records[endIndex].sample.size;
      if (recordEnd > windowLimit) {
        if (endIndex === index) {
          end = recordEnd;
          endIndex += 1;
        }
        break;
      }
      endIndex += 1;
    }
    if (end > file.size || end <= start) throw reasonError("SAMPLE_TABLE_UNAVAILABLE");
    const bytes = new Uint8Array(await readInputSlice(file, start, end, signal, metrics));
    for (let recordIndex = index; recordIndex < endIndex; recordIndex += 1) {
      const record = records[recordIndex];
      throwIfAborted(signal);
      const relativeStart = record.sample.offset - start;
      const relativeEnd = relativeStart + record.sample.size;
      if (relativeStart < 0 || relativeEnd > bytes.byteLength) throw reasonError("SAMPLE_TABLE_UNAVAILABLE");
      await onRecord(record, bytes.subarray(relativeStart, relativeEnd));
    }
    await target?.flush();
    index = endIndex;
  }
}
