import type { VideoItem } from "./types";

export function hasUsableVideoRange(
  item: Pick<VideoItem, "duration" | "start" | "end"> & Partial<Pick<VideoItem, "width" | "height">>,
) {
  return item.duration > 0
    && item.end > item.start
    && (item.width === undefined || item.width > 0)
    && (item.height === undefined || item.height > 0);
}

export function shouldProbeVideoMetadata(
  item: Pick<VideoItem, "duration" | "frameRate" | "frameRateProbeStatus"> & Partial<Pick<VideoItem, "width" | "height">>,
) {
  if (item.frameRateProbeStatus === "running" || item.frameRateProbeStatus === "done" || item.frameRateProbeStatus === "failed") return false;
  if (
    (item.width !== undefined && !(item.width > 0))
    || (item.height !== undefined && !(item.height > 0))
  ) return true;
  return !(Number.isFinite(item.duration) && item.duration > 0 && Number.isFinite(item.frameRate) && (item.frameRate ?? 0) > 0);
}
