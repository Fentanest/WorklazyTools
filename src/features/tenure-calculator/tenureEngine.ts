import { addIsoDays, dateOrdinal, isoFromOrdinal, nextPeriodBoundary } from "../work-calculator/workDate.ts";

export const TENURE_MIN_DATE = "1950-01-01";
export const TENURE_MAX_DATE = "2099-12-31";
export const TENURE_MAX_ROWS = 20;
export const TENURE_MAX_EXCLUSIONS_PER_ROW = 10;

export type TenureRowErrorCode =
  | "invalid-date"
  | "out-of-range"
  | "end-before-start"
  | "invalid-recognition"
  | "too-many-exclusions"
  | "invalid-exclusion-date";
export type TenureRowErrorField = "start" | "end" | "recognitionPercent" | "exclusions";
export type TenureDurationMode = "calendar-intervals" | "fixed-30";
export type TenureRemainderMode = "exact" | "round-up-15" | "floor";

export interface TenureExclusionInput {
  start: string;
  end: string;
}

export interface TenureRowInput {
  start: string;
  end: string;
  recognitionPercent?: number;
  exclusions?: readonly TenureExclusionInput[];
}

export interface TenureCalculationOptions {
  includeEnd?: boolean;
  durationMode?: TenureDurationMode;
  remainderMode?: TenureRemainderMode;
}

export interface TenureDuration {
  years: number;
  months: number;
  days: number;
}

export interface TenureOverlapRange {
  start: string;
  end: string;
  days: number;
}

export interface TenureRowResult {
  index: number;
  valid: boolean;
  errorCode?: TenureRowErrorCode;
  errorField?: TenureRowErrorField;
  calendarDays: number;
  recognizedDays: number;
  qualifiesOneYearAtCompany: boolean;
  clampedExclusionCount: number;
}

export interface TenureCalculationResult {
  valid: boolean;
  rowResults: TenureRowResult[];
  duration: TenureDuration;
  recognizedDays: number;
  calendarUnionDays: number;
  overlapRanges: TenureOverlapRange[];
  clampedExclusionCount: number;
  hasClampedExclusion: boolean;
  durationMode: TenureDurationMode;
  remainderMode: TenureRemainderMode;
  includeEnd: boolean;
}

export function isValidTenureDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  if (value < TENURE_MIN_DATE || value > TENURE_MAX_DATE) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function valueDateIssue(value: string): "invalid-date" | "out-of-range" | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "invalid-date";
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return "invalid-date";
  if (value < TENURE_MIN_DATE || value > TENURE_MAX_DATE) return "out-of-range";
  return null;
}

function roundDays(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function fixedThirtyParts(totalDays: number): TenureDuration {
  const safeDays = Math.max(0, totalDays);
  const years = Math.floor(safeDays / 360);
  const afterYears = safeDays - years * 360;
  const months = Math.floor(afterYears / 30);
  const days = afterYears - months * 30;
  return { years, months, days };
}

function applyRemainder(duration: TenureDuration, remainderMode: TenureRemainderMode, carryDaysAtThirty = true): TenureDuration {
  let days = roundDays(Math.max(0, duration.days));
  let months = Math.max(0, duration.months);
  let years = Math.max(0, duration.years);
  if (carryDaysAtThirty) {
    const carryMonths = Math.floor(days / 30);
    months += carryMonths;
    days = roundDays(days - carryMonths * 30);
  }
  years += Math.floor(months / 12);
  months %= 12;
  if (remainderMode === "floor") {
    days = 0;
  } else if (remainderMode === "round-up-15" && days >= 15) {
    days = 0;
    months += 1;
    if (months >= 12) {
      years += 1;
      months -= 12;
    }
  }
  return { years, months, days };
}

function inverseCalendarSnap(startIso: string, endIso: string): TenureDuration {
  const boundaryEnd = addIsoDays(endIso, 1);
  let totalMonths = 0;
  for (let guard = 0; guard < 4_800; guard++) {
    const next = nextPeriodBoundary(startIso, totalMonths + 1);
    if (next > boundaryEnd) break;
    totalMonths += 1;
  }
  const anchor = totalMonths === 0 ? startIso : nextPeriodBoundary(startIso, totalMonths);
  const days = dateOrdinal(boundaryEnd) - dateOrdinal(anchor);
  return { years: Math.floor(totalMonths / 12), months: totalMonths % 12, days };
}

function calendarDurationFromRateMap(
  rates: Uint16Array,
  baseOrdinal: number,
  remainderMode: TenureRemainderMode,
): TenureDuration {
  let years = 0;
  let months = 0;
  let days = 0;
  let index = 0;
  while (index < rates.length) {
    if (rates[index] === 0) {
      index += 1;
      continue;
    }
    const rate = rates[index];
    const startIndex = index;
    while (index < rates.length && rates[index] === rate) index += 1;
    const length = index - startIndex;
    const startIso = isoFromOrdinal(baseOrdinal + startIndex);
    const endIso = isoFromOrdinal(baseOrdinal + index - 1);
    if (rate === 10_000) {
      const segment = inverseCalendarSnap(startIso, endIso);
      years += segment.years;
      months += segment.months;
      days += segment.days;
    } else {
      const recognized = (rate * length) / 10_000;
      const segment = fixedThirtyParts(recognized);
      years += segment.years;
      months += segment.months;
      days += segment.days;
    }
  }
  return applyRemainder({ years, months, days }, remainderMode);
}

interface ParsedRow {
  index: number;
  valid: boolean;
  errorCode?: TenureRowErrorCode;
  errorField?: TenureRowErrorField;
  startOrdinal: number;
  activeEndOrdinal: number;
  calendarDays: number;
  rateBp: number;
  exclusions: readonly TenureExclusionInput[];
  clampedExclusionCount: number;
}

function parseRow(
  row: TenureRowInput,
  index: number,
  includeEnd: boolean,
): ParsedRow {
  const empty: ParsedRow = {
    index,
    valid: false,
    startOrdinal: 0,
    activeEndOrdinal: -1,
    calendarDays: 0,
    rateBp: 10_000,
    exclusions: [],
    clampedExclusionCount: 0,
  };
  const startIssue = valueDateIssue(row.start);
  if (startIssue) return { ...empty, errorCode: startIssue, errorField: "start" };
  const endIssue = valueDateIssue(row.end);
  if (endIssue) return { ...empty, errorCode: endIssue, errorField: "end" };
  if (row.end < row.start) return { ...empty, errorCode: "end-before-start", errorField: "end" };
  const percent = row.recognitionPercent ?? 100;
  if (typeof percent !== "number" || !Number.isFinite(percent) || percent < 0 || percent > 100) {
    return { ...empty, errorCode: "invalid-recognition", errorField: "recognitionPercent" };
  }
  const exclusions = row.exclusions ?? [];
  if (exclusions.length > TENURE_MAX_EXCLUSIONS_PER_ROW) {
    return { ...empty, errorCode: "too-many-exclusions", errorField: "exclusions" };
  }
  for (const exclusion of exclusions) {
    if (valueDateIssue(exclusion.start) || valueDateIssue(exclusion.end) || exclusion.end < exclusion.start) {
      return { ...empty, errorCode: "invalid-exclusion-date", errorField: "exclusions" };
    }
  }
  const startOrdinal = dateOrdinal(row.start);
  const endOrdinal = dateOrdinal(row.end);
  const activeEndOrdinal = endOrdinal - (includeEnd ? 0 : 1);
  const calendarDays = Math.max(0, dateOrdinal(row.end) - dateOrdinal(row.start) + (includeEnd ? 1 : 0));
  return {
    index,
    valid: true,
    startOrdinal,
    activeEndOrdinal,
    calendarDays,
    rateBp: Math.round(percent * 100),
    exclusions,
    clampedExclusionCount: 0,
  };
}

export function calculateTenure(
  rows: readonly TenureRowInput[],
  options: TenureCalculationOptions = {},
): TenureCalculationResult {
  if (rows.length > TENURE_MAX_ROWS) {
    throw new RangeError(`At most ${TENURE_MAX_ROWS} career rows are supported`);
  }
  const includeEnd = options.includeEnd ?? true;
  const durationMode = options.durationMode ?? "calendar-intervals";
  const remainderMode = options.remainderMode ?? "exact";

  const parsed = rows.map((row, index) => parseRow(row, index, includeEnd));
  const validParsed = parsed.filter((row) => row.valid);
  const activeRows = validParsed.filter((row) => row.activeEndOrdinal >= row.startOrdinal);

  let minOrdinal = Number.POSITIVE_INFINITY;
  let maxOrdinal = Number.NEGATIVE_INFINITY;
  for (const row of activeRows) {
    if (row.startOrdinal < minOrdinal) minOrdinal = row.startOrdinal;
    if (row.activeEndOrdinal > maxOrdinal) maxOrdinal = row.activeEndOrdinal;
  }
  const hasRange = maxOrdinal >= minOrdinal;
  const length = hasRange ? maxOrdinal - minOrdinal + 1 : 0;
  const rates = new Uint16Array(length);
  const counts = new Uint8Array(length);
  const rowRecognized = new Map<number, number>();
  let clampedExclusionCount = 0;

  for (const row of validParsed) {
    if (activeRows.includes(row)) continue;
    row.clampedExclusionCount = row.exclusions.length;
    clampedExclusionCount += row.clampedExclusionCount;
  }
  for (const row of activeRows) {
    const rowLength = row.activeEndOrdinal - row.startOrdinal + 1;
    const excludedDiff = new Int32Array(rowLength + 1);
    let rowClamped = 0;
    for (const exclusion of row.exclusions) {
      const exStart = dateOrdinal(exclusion.start);
      const exEnd = dateOrdinal(exclusion.end);
      const interStart = Math.max(row.startOrdinal, exStart);
      const interEnd = Math.min(row.activeEndOrdinal, exEnd);
      if (interStart <= interEnd) {
        excludedDiff[interStart - row.startOrdinal] += 1;
        excludedDiff[interEnd - row.startOrdinal + 1] -= 1;
      }
      if (exStart < row.startOrdinal || exEnd > row.activeEndOrdinal) rowClamped += 1;
    }
    row.clampedExclusionCount = rowClamped;
    clampedExclusionCount += rowClamped;
    let excludedDepth = 0;
    let rowBpTotal = 0;
    for (let offset = 0; offset < rowLength; offset++) {
      excludedDepth += excludedDiff[offset];
      const excluded = excludedDepth > 0;
      const rate = excluded ? 0 : row.rateBp;
      rowBpTotal += rate;
      const index = row.startOrdinal - minOrdinal + offset;
      counts[index] += 1;
      if (rate > rates[index]) rates[index] = rate;
    }
    rowRecognized.set(row.index, roundDays(rowBpTotal / 10_000));
  }

  let totalBp = 0;
  let calendarUnionDays = 0;
  for (let index = 0; index < length; index++) {
    totalBp += rates[index];
    if (rates[index] > 0) calendarUnionDays += 1;
  }
  const recognizedDays = roundDays(totalBp / 10_000);

  const overlapRanges: TenureOverlapRange[] = [];
  for (let index = 0; index < length; index++) {
    if (counts[index] < 2) continue;
    const startIndex = index;
    while (index + 1 < length && counts[index + 1] >= 2) index += 1;
    const endIndex = index;
    overlapRanges.push({
      start: isoFromOrdinal(minOrdinal + startIndex),
      end: isoFromOrdinal(minOrdinal + endIndex),
      days: endIndex - startIndex + 1,
    });
  }

  let duration: TenureDuration;
  const singleSnap = validParsed.length === 1
    && activeRows.length === 1
    && includeEnd
    && durationMode !== "fixed-30"
    && validParsed[0].rateBp === 10_000
    && validParsed[0].exclusions.length === 0;
  if (singleSnap) {
    duration = applyRemainder(
      inverseCalendarSnap(isoFromOrdinal(validParsed[0].startOrdinal), isoFromOrdinal(validParsed[0].activeEndOrdinal)),
      remainderMode,
      false,
    );
  } else if (!hasRange) {
    duration = { years: 0, months: 0, days: 0 };
  } else if (durationMode === "fixed-30") {
    duration = applyRemainder(fixedThirtyParts(recognizedDays), remainderMode);
  } else {
    duration = calendarDurationFromRateMap(rates, minOrdinal, remainderMode);
  }

  const rowResults: TenureRowResult[] = parsed.map((row) => ({
    index: row.index,
    valid: row.valid,
    ...(row.errorCode ? { errorCode: row.errorCode } : {}),
    ...(row.errorField ? { errorField: row.errorField } : {}),
    calendarDays: row.valid ? row.calendarDays : 0,
    recognizedDays: row.valid ? (rowRecognized.get(row.index) ?? 0) : 0,
    qualifiesOneYearAtCompany: row.valid && row.calendarDays >= 365,
    clampedExclusionCount: row.valid ? row.clampedExclusionCount : 0,
  }));

  return {
    valid: activeRows.length > 0,
    rowResults,
    duration,
    recognizedDays,
    calendarUnionDays,
    overlapRanges,
    clampedExclusionCount,
    hasClampedExclusion: clampedExclusionCount > 0,
    durationMode,
    remainderMode,
    includeEnd,
  };
}
