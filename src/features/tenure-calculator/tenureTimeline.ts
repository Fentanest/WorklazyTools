import { dateOrdinal, isoFromOrdinal } from "../work-calculator/workDate.ts";
import type { TenureRowInput } from "./tenureEngine.ts";

export type TenureTimelineSegmentKind = "employment" | "gap" | "overlap" | "exclusion";

export interface TenureTimelineSegment {
  kind: TenureTimelineSegmentKind;
  start: string;
  end: string;
  days: number;
  ratio: number;
  startPercent: number;
  endPercent: number;
}

export interface TenureTimelineLayout {
  start: string;
  end: string;
  totalDays: number;
  segments: TenureTimelineSegment[];
  daysByKind: Record<TenureTimelineSegmentKind, number>;
}

export function buildTenureTimelineLayout(
  rows: readonly TenureRowInput[],
  includeEnd = true,
): TenureTimelineLayout | null {
  const active = rows.flatMap((row) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.start) || !/^\d{4}-\d{2}-\d{2}$/.test(row.end)) return [];
    const startOrdinal = dateOrdinal(row.start);
    const endOrdinal = dateOrdinal(row.end) - (includeEnd ? 0 : 1);
    if (endOrdinal < startOrdinal) return [];
    const exclusions = (row.exclusions ?? []).flatMap((exclusion) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(exclusion.start) || !/^\d{4}-\d{2}-\d{2}$/.test(exclusion.end)) return [];
      const from = Math.max(startOrdinal, dateOrdinal(exclusion.start));
      const to = Math.min(endOrdinal, dateOrdinal(exclusion.end));
      return from <= to ? [{ from, to }] : [];
    });
    return [{ startOrdinal, endOrdinal, exclusions }];
  });
  if (!active.length) return null;

  const minOrdinal = Math.min(...active.map((row) => row.startOrdinal));
  const maxOrdinal = Math.max(...active.map((row) => row.endOrdinal));
  const totalDays = maxOrdinal - minOrdinal + 1;
  const counts = new Uint8Array(totalDays);
  const excluded = new Uint8Array(totalDays);
  for (const row of active) {
    for (let index = row.startOrdinal - minOrdinal; index <= row.endOrdinal - minOrdinal; index += 1) {
      counts[index] += 1;
    }
    for (const exclusion of row.exclusions) {
      for (let index = exclusion.from - minOrdinal; index <= exclusion.to - minOrdinal; index += 1) {
        excluded[index] += 1;
      }
    }
  }

  const daysByKind: Record<TenureTimelineSegmentKind, number> = {
    employment: 0, gap: 0, overlap: 0, exclusion: 0,
  };
  const segments: TenureTimelineSegment[] = [];
  let cursor = 0;
  while (cursor < totalDays) {
    const kind: TenureTimelineSegmentKind = excluded[cursor] > 0 ? "exclusion"
      : counts[cursor] >= 2 ? "overlap"
        : counts[cursor] >= 1 ? "employment" : "gap";
    let end = cursor + 1;
    while (end < totalDays) {
      const next: TenureTimelineSegmentKind = excluded[end] > 0 ? "exclusion"
        : counts[end] >= 2 ? "overlap"
          : counts[end] >= 1 ? "employment" : "gap";
      if (next !== kind) break;
      end += 1;
    }
    const days = end - cursor;
    daysByKind[kind] += days;
    segments.push({
      kind,
      start: isoFromOrdinal(minOrdinal + cursor),
      end: isoFromOrdinal(minOrdinal + end - 1),
      days,
      ratio: days / totalDays,
      startPercent: (cursor / totalDays) * 100,
      endPercent: (end / totalDays) * 100,
    });
    cursor = end;
  }

  return {
    start: isoFromOrdinal(minOrdinal),
    end: isoFromOrdinal(maxOrdinal),
    totalDays,
    segments,
    daysByKind,
  };
}
