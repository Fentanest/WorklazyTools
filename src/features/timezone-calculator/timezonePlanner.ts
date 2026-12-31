import { DateTime } from "luxon";

import { cityName, isValidTimeZone, resolveTimezoneEntry, type TimezoneEntry } from "./cities.ts";
import { localDateLabel, timeRangeLabel } from "./timezoneExtraCopy.ts";

export type HourClass = "comfortable" | "flexible" | "night";

export const TIMELINE_STEP_MINUTES = 30;
export const TIMELINE_STEPS = 48;
export const MAX_COMPROMISE_SLOTS = 5;

export function classifyLocalHour(hourFloat: number): HourClass {
  const hour = ((hourFloat % 24) + 24) % 24;
  if (hour >= 9 && hour < 18) return "comfortable";
  if ((hour >= 7 && hour < 9) || (hour >= 18 && hour < 21)) return "flexible";
  return "night";
}

export function formatHalfHourLabel(step: number): string {
  const clamped = Math.min(TIMELINE_STEPS - 1, Math.max(0, Math.round(step)));
  const hour = Math.floor(clamped / 2);
  const minute = (clamped % 2) * TIMELINE_STEP_MINUTES;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export function hourStepFromTime(time: string): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!match) return 0;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return 0;
  return Math.min(TIMELINE_STEPS - 1, Math.floor((hour * 60 + minute) / TIMELINE_STEP_MINUTES));
}

export interface BaseDayStep {
  step: number;
  baseDate: string;
  baseTime: string;
  instantMillis: number;
  offsetMinutes: number;
  offsetNameShort: string;
}

export function buildBaseDaySteps(base: DateTime, stepMinutes: number): readonly BaseDayStep[] {
  const zone = base.zoneName ?? "UTC";
  const dayStart = base.setZone(zone).startOf("day");
  const dayEndMillis = dayStart.plus({ days: 1 }).toMillis();
  const steps: BaseDayStep[] = [];
  for (let instant = dayStart, step = 0; instant.toMillis() < dayEndMillis; step += 1) {
    if (!instant.isValid) break;
    steps.push({
      step,
      baseDate: instant.toISODate() ?? "",
      baseTime: instant.toFormat("HH:mm"),
      instantMillis: instant.toMillis(),
      offsetMinutes: instant.offset,
      offsetNameShort: instant.offsetNameShort ?? `UTC${instant.toFormat("ZZ")}`,
    });
    instant = instant.plus({ minutes: stepMinutes });
  }
  return steps;
}

export interface SlotCityState {
  id: string;
  name: string;
  localTime: string;
  classification: HourClass;
}

export interface SlotScore {
  nightCount: number;
  deviationMinutes: number;
  comfortableCount: number;
}

export interface MeetingSlot {
  key: number;
  step: number;
  base: string;
  baseDate: string;
  baseTime: string;
  instantMillis: number;
  offsetMinutes: number;
  offsetNameShort: string;
  cities: readonly SlotCityState[];
}

export interface CompromiseSlot extends MeetingSlot {
  score: SlotScore;
}

export interface MeetingRecommendation {
  exactSlots: readonly MeetingSlot[];
  compromiseSlots: readonly CompromiseSlot[];
}

export function scoreCityStates(states: readonly SlotCityState[], deviationByCity: readonly number[]): SlotScore {
  let nightCount = 0;
  let comfortableCount = 0;
  let deviationMinutes = 0;
  for (let index = 0; index < states.length; index += 1) {
    const classification = states[index].classification;
    if (classification === "night") nightCount += 1;
    if (classification === "comfortable") comfortableCount += 1;
    deviationMinutes += deviationByCity[index] ?? 0;
  }
  return { nightCount, deviationMinutes, comfortableCount };
}

export function compareSlotScores(a: SlotScore, b: SlotScore): number {
  return a.nightCount - b.nightCount
    || a.deviationMinutes - b.deviationMinutes
    || b.comfortableCount - a.comfortableCount;
}

export function deviationMinutesFromComfort(hourFloat: number): number {
  const hour = ((hourFloat % 24) + 24) % 24;
  if (classifyLocalHour(hour) === "comfortable") return 0;
  // Shortest circular distance to the 09:00–18:00 window on a 24-hour clock.
  return Math.round(Math.min((9 - hour + 24) % 24, (hour - 18 + 24) % 24) * 60);
}

export interface TimelineCell {
  hour: number;
  localHour: string;
  localTime: string;
  classification: HourClass;
  baseTime: string;
  instantMillis: number;
  offsetMinutes: number;
  offsetNameShort: string;
  localOffsetNameShort: string;
  duplicateBaseHour: boolean;
  duplicateLocalHour: boolean;
}

export interface TimelineRow {
  entry: TimezoneEntry;
  hours: readonly TimelineCell[];
}

export function buildTimelineRows(base: DateTime, cities: readonly TimezoneEntry[], language: "ko" | "en"): readonly TimelineRow[] {
  const columns = buildBaseDaySteps(base, 60);
  const duplicateBaseTimes = new Set(columns
    .filter((column, index) => columns.some((other, otherIndex) => otherIndex !== index && other.baseTime === column.baseTime))
    .map((column) => column.baseTime));
  return cities.map((entry) => {
    const locals = columns.map((column) => {
      const local = DateTime.fromMillis(column.instantMillis, { zone: entry.zone }).setLocale(language);
      return {
        localHour: local.isValid ? local.toFormat("HH") : "--",
        localTime: local.isValid ? local.toFormat("HH:mm") : "--:--",
        classification: local.isValid ? classifyLocalHour(local.hour + local.minute / 60) : "night" as HourClass,
        localOffsetNameShort: local.isValid ? local.offsetNameShort ?? `UTC${local.toFormat("ZZ")}` : "--",
      };
    });
    return {
      entry,
      hours: columns.map((column, index) => ({
        hour: index,
        ...locals[index],
        baseTime: column.baseTime,
        instantMillis: column.instantMillis,
        offsetMinutes: column.offsetMinutes,
        offsetNameShort: column.offsetNameShort,
        duplicateBaseHour: duplicateBaseTimes.has(column.baseTime),
        duplicateLocalHour: locals.some((other, otherIndex) => otherIndex !== index && other.localHour === locals[index].localHour),
      })),
    };
  });
}

function localState(instant: DateTime, city: TimezoneEntry, language: "ko" | "en"): { state: SlotCityState; deviation: number } {
  const local = instant.setZone(city.zone).setLocale(language);
  if (!local.isValid) return {
    state: { id: city.id, name: cityName(city, language), localTime: "--:--", classification: "night" },
    deviation: 24 * 60,
  };
  const hour = local.hour + local.minute / 60;
  const classification = classifyLocalHour(hour);
  return { state: { id: city.id, name: cityName(city, language), localTime: local.toFormat("HH:mm"), classification }, deviation: deviationMinutesFromComfort(hour) };
}

interface EvaluatedPoint {
  step: number;
  instant: DateTime;
  base: string;
  baseDate: string;
  baseTime: string;
  instantMillis: number;
  offsetMinutes: number;
  offsetNameShort: string;
  states: readonly SlotCityState[];
  score: SlotScore;
  deviations: readonly number[];
}

function evaluateBaseDayPoints(
  date: string,
  baseCity: TimezoneEntry,
  cities: readonly TimezoneEntry[],
  language: "ko" | "en",
): readonly EvaluatedPoint[] {
  if (cities.length < 2) return [];
  const start = DateTime.fromISO(`${date}T00:00`, { zone: baseCity.zone }).setLocale(language);
  if (!start.isValid) return [];

  const steps = buildBaseDaySteps(start, TIMELINE_STEP_MINUTES);
  const duplicateBaseTimes = new Set(steps
    .filter((step, index) => steps.some((other, otherIndex) => otherIndex !== index && other.baseTime === step.baseTime))
    .map((step) => step.baseTime));
  return steps.map((stepInfo) => {
    const instant = DateTime.fromMillis(stepInfo.instantMillis, { zone: baseCity.zone }).setLocale(language);
    const evaluated = cities.map((city) => localState(instant, city, language));
    const base = `${stepInfo.baseTime}${duplicateBaseTimes.has(stepInfo.baseTime) ? ` ${stepInfo.offsetNameShort}` : ""} (${cityName(baseCity, language)})`;
    return {
      step: stepInfo.step,
      instant,
      base,
      baseDate: stepInfo.baseDate,
      baseTime: stepInfo.baseTime,
      instantMillis: stepInfo.instantMillis,
      offsetMinutes: stepInfo.offsetMinutes,
      offsetNameShort: stepInfo.offsetNameShort,
      states: evaluated.map(({ state }) => state),
      score: scoreCityStates(evaluated.map(({ state }) => state), evaluated.map(({ deviation }) => deviation)),
      deviations: evaluated.map(({ deviation }) => deviation),
    };
  });
}

export function recommendMeetingSlots(
  date: string,
  baseCity: TimezoneEntry,
  cities: readonly TimezoneEntry[],
  language: "ko" | "en",
): MeetingRecommendation {
  const points = evaluateBaseDayPoints(date, baseCity, cities, language);
  if (!points.length) return { exactSlots: [], compromiseSlots: [] };

  const exactSlots: MeetingSlot[] = points
    .filter((point) => point.score.nightCount === 0 && point.score.deviationMinutes === 0)
    .map(({ step, instant, base, baseDate, baseTime, instantMillis, offsetMinutes, offsetNameShort, states }) => ({
      key: instant.toMillis(), step, base, baseDate, baseTime, instantMillis, offsetMinutes, offsetNameShort, cities: states,
    }));
  if (exactSlots.length > 0) return { exactSlots, compromiseSlots: [] };

  const ranked = [...points].sort((a, b) => compareSlotScores(a.score, b.score) || a.step - b.step);
  const compromiseSlots: CompromiseSlot[] = [];
  for (const point of ranked) {
    if (compromiseSlots.some((selected) => Math.abs(selected.step - point.step) < 2)) continue;
    compromiseSlots.push({
      key: point.instant.toMillis(),
      step: point.step,
      base: point.base,
      baseDate: point.baseDate,
      baseTime: point.baseTime,
      instantMillis: point.instantMillis,
      offsetMinutes: point.offsetMinutes,
      offsetNameShort: point.offsetNameShort,
      cities: point.states,
      score: point.score,
    });
    if (compromiseSlots.length >= MAX_COMPROMISE_SLOTS) break;
  }
  return { exactSlots: [], compromiseSlots };
}

export interface BiweeklyRotationWeek {
  label: "A" | "B";
  slot: MeetingSlot;
  favoredCityIds: readonly string[];
  cityBurdens: readonly { id: string; name: string; localTime: string; classification: HourClass; deviationMinutes: number }[];
}

export interface BiweeklyRotationPair {
  weekA: BiweeklyRotationWeek;
  weekB: BiweeklyRotationWeek;
}

function toMeetingSlot(point: EvaluatedPoint): MeetingSlot {
  return {
    key: point.instant.toMillis(),
    step: point.step,
    base: point.base,
    baseDate: point.baseDate,
    baseTime: point.baseTime,
    instantMillis: point.instantMillis,
    offsetMinutes: point.offsetMinutes,
    offsetNameShort: point.offsetNameShort,
    cities: point.states,
  };
}

function rotationWeek(label: "A" | "B", point: EvaluatedPoint): BiweeklyRotationWeek {
  return {
    label,
    slot: toMeetingSlot(point),
    favoredCityIds: point.states
      .filter((_, index) => point.deviations[index] === Math.min(...point.deviations))
      .map((state) => state.id),
    cityBurdens: point.states.map((state, index) => ({
      id: state.id,
      name: state.name,
      localTime: state.localTime,
      classification: state.classification,
      deviationMinutes: point.deviations[index],
    })),
  };
}

function compareRank(a: readonly number[], b: readonly number[]): number {
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return 0;
}

export function recommendBiweeklyRotationPair(
  date: string,
  baseCity: TimezoneEntry,
  cities: readonly TimezoneEntry[],
  language: "ko" | "en",
): BiweeklyRotationPair | null {
  const recommendation = recommendMeetingSlots(date, baseCity, cities, language);
  if (recommendation.exactSlots.length > 0) return null;
  const points = evaluateBaseDayPoints(date, baseCity, cities, language);
  if (points.length < 2) return null;

  let best: { first: EvaluatedPoint; second: EvaluatedPoint; rank: number[] } | null = null;
  for (let firstIndex = 0; firstIndex < points.length; firstIndex += 1) {
    for (let secondIndex = firstIndex + 1; secondIndex < points.length; secondIndex += 1) {
      const first = points[firstIndex];
      const second = points[secondIndex];
      const firstFavored = first.deviations.filter((value, index) => value < second.deviations[index]).length;
      const secondFavored = second.deviations.filter((value, index) => value < first.deviations[index]).length;
      if (firstFavored === 0 || secondFavored === 0) continue;

      let nightOverlap = 0;
      let minTotal = Number.POSITIVE_INFINITY;
      let maxTotal = Number.NEGATIVE_INFINITY;
      for (let index = 0; index < cities.length; index += 1) {
        if (first.states[index].classification === "night" && second.states[index].classification === "night") nightOverlap += 1;
        const total = first.deviations[index] + second.deviations[index];
        if (total < minTotal) minTotal = total;
        if (total > maxTotal) maxTotal = total;
      }
      const rank = [
        nightOverlap,
        maxTotal - minTotal,
        first.score.nightCount + second.score.nightCount,
        first.score.deviationMinutes + second.score.deviationMinutes,
        first.step,
        second.step,
      ];
      if (!best || compareRank(rank, best.rank) < 0) best = { first, second, rank };
    }
  }

  return best ? { weekA: rotationWeek("A", best.first), weekB: rotationWeek("B", best.second) } : null;
}

export interface SummaryLabels {
  title: string;
  reference: string;
  day: {
    same: string;
    next: string;
    previous: string;
    after: (count: number) => string;
    before: (count: number) => string;
  };
  difference: {
    same: string;
    ahead: (hours: string) => string;
    behind: (hours: string) => string;
  };
  status: Record<HourClass, string>;
}

export function formatDayShift(base: DateTime, local: DateTime, day: SummaryLabels["day"]): string {
  const baseDay = Date.UTC(base.year, base.month - 1, base.day);
  const localDay = Date.UTC(local.year, local.month - 1, local.day);
  const difference = Math.round((localDay - baseDay) / 86_400_000);
  if (difference === 0) return day.same;
  if (difference === 1) return day.next;
  if (difference === -1) return day.previous;
  return difference > 0 ? day.after(difference) : day.before(Math.abs(difference));
}

export function formatTimeDifference(base: DateTime, local: DateTime, difference: SummaryLabels["difference"]): string {
  const hours = (local.offset - base.offset) / 60;
  if (hours === 0) return difference.same;
  const amount = Number.isInteger(hours) ? Math.abs(hours).toString() : Math.abs(hours).toFixed(1);
  return hours > 0 ? difference.ahead(amount) : difference.behind(amount);
}

export function formatMeetingSummary(
  base: DateTime,
  baseCity: TimezoneEntry,
  cities: readonly TimezoneEntry[],
  language: "ko" | "en",
  labels: SummaryLabels,
  durationMinutes = 60,
): string {
  const heading = `${labels.title} · ${localDateLabel(base, language)} ${base.toFormat("HH:mm")} (${cityName(baseCity, language)})`;
  const referenceRange = timeRangeLabel(base, base.plus({ minutes: durationMinutes }), language);
  const lines = [heading, `${labels.reference}: ${base.toFormat("yyyy-MM-dd")} ${referenceRange} UTC${base.toFormat("ZZ")}`];
  for (const city of cities) {
    const local = base.setZone(city.zone).setLocale(language);
    if (!local.isValid) continue;
    const classification = classifyLocalHour(local.hour + local.minute / 60);
    const range = timeRangeLabel(local, local.plus({ minutes: durationMinutes }), language);
    lines.push([
      cityName(city, language),
      local.toFormat(language === "en" ? "ccc, LLL dd, yyyy HH:mm" : "yyyy. LL. dd · ccc HH:mm"),
      `UTC${local.toFormat("ZZ")}`,
      formatDayShift(base, local, labels.day),
      formatTimeDifference(base, local, labels.difference),
      labels.status[classification],
      range,
    ].join(" | "));
  }
  return lines.join("\n");
}

export function formatOneLineCopy(
  base: DateTime,
  baseCity: TimezoneEntry,
  cities: readonly TimezoneEntry[],
  language: "ko" | "en",
  durationMinutes = 60,
): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  for (const city of [baseCity, ...cities]) {
    if (seen.has(city.id)) continue;
    seen.add(city.id);
    const local = base.setZone(city.zone).setLocale(language);
    if (!local.isValid) continue;
    const range = timeRangeLabel(local, local.plus({ minutes: durationMinutes }), language);
    parts.push(`${cityName(city, language)} ${localDateLabel(local, language)} ${range} UTC${local.toFormat("ZZ")}`);
  }
  return parts.join(" | ");
}

export interface BookmarkState {
  cities?: string[];
  base?: string;
  date?: string;
  time?: string;
}

const VALID_DATE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function parseBookmarkQuery(search: string): BookmarkState {
  const params = new URLSearchParams(search);
  const state: BookmarkState = {};

  const rawCities = params.get("cities");
  if (rawCities) {
    const seen = new Set<string>();
    const cities: string[] = [];
    for (const token of rawCities.split(",")) {
      const entry = resolveTimezoneEntry(token);
      if (!entry || seen.has(entry.id)) continue;
      seen.add(entry.id);
      cities.push(entry.id);
      if (cities.length >= 6) break;
    }
    if (cities.length) state.cities = cities;
  }

  const base = resolveTimezoneEntry(params.get("base") ?? "");
  if (base) state.base = base.id;

  const date = params.get("date") ?? "";
  if (VALID_DATE.test(date) && DateTime.fromISO(date).isValid) state.date = date;

  const time = params.get("time") ?? "";
  if (VALID_TIME.test(time)) state.time = time;

  return state;
}

export function buildBookmarkQuery(state: {
  cityIds: readonly string[];
  baseCityId: string;
  date: string;
  time: string;
}): string {
  const params = new URLSearchParams();
  params.set("cities", state.cityIds.join(","));
  params.set("base", state.baseCityId);
  params.set("date", state.date);
  params.set("time", state.time);
  return `?${params.toString()}`;
}

export function isSupportedZone(zone: string): boolean {
  return isValidTimeZone(zone);
}
