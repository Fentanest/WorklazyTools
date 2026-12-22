import { DateTime } from "luxon";

import { cityName, isValidTimeZone, resolveTimezoneEntry, type TimezoneEntry } from "./cities.ts";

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
}

export interface TimelineRow {
  entry: TimezoneEntry;
  hours: readonly TimelineCell[];
}

export function buildTimelineRows(base: DateTime, cities: readonly TimezoneEntry[], language: "ko" | "en"): readonly TimelineRow[] {
  const baseDayStart = base.startOf("day");
  return cities.map((entry) => ({
    entry,
    hours: Array.from({ length: 24 }, (_, hour) => {
      const instant = baseDayStart.plus({ hours: hour });
      const local = instant.setZone(entry.zone).setLocale(language);
      return {
        hour,
        localHour: local.isValid ? local.toFormat("HH") : "--",
        localTime: local.isValid ? local.toFormat("HH:mm") : "--:--",
        classification: local.isValid ? classifyLocalHour(local.hour + local.minute / 60) : "night" as HourClass,
      };
    }),
  }));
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

export function recommendMeetingSlots(
  date: string,
  baseCity: TimezoneEntry,
  cities: readonly TimezoneEntry[],
  language: "ko" | "en",
): MeetingRecommendation {
  if (cities.length < 2) return { exactSlots: [], compromiseSlots: [] };
  const start = DateTime.fromISO(`${date}T00:00`, { zone: baseCity.zone }).setLocale(language);
  if (!start.isValid) return { exactSlots: [], compromiseSlots: [] };

  const points: Array<{ step: number; instant: DateTime; base: string; states: SlotCityState[]; score: SlotScore }> = [];
  for (let step = 0; step < TIMELINE_STEPS; step += 1) {
    const instant = start.plus({ minutes: step * TIMELINE_STEP_MINUTES });
    const evaluated = cities.map((city) => localState(instant, city, language));
    points.push({
      step,
      instant,
      base: `${instant.toFormat("HH:mm")} (${cityName(baseCity, language)})`,
      states: evaluated.map(({ state }) => state),
      score: scoreCityStates(evaluated.map(({ state }) => state), evaluated.map(({ deviation }) => deviation)),
    });
  }

  const exactSlots: MeetingSlot[] = points
    .filter((point) => point.score.nightCount === 0 && point.score.deviationMinutes === 0)
    .map(({ step, instant, base, states }) => ({ key: instant.toMillis(), step, base, cities: states }));
  if (exactSlots.length > 0) return { exactSlots, compromiseSlots: [] };

  const ranked = [...points].sort((a, b) => compareSlotScores(a.score, b.score) || a.step - b.step);
  const compromiseSlots: CompromiseSlot[] = [];
  for (const point of ranked) {
    if (compromiseSlots.some((selected) => Math.abs(selected.step - point.step) < 2)) continue;
    compromiseSlots.push({ key: point.instant.toMillis(), step: point.step, base: point.base, cities: point.states, score: point.score });
    if (compromiseSlots.length >= MAX_COMPROMISE_SLOTS) break;
  }
  return { exactSlots: [], compromiseSlots };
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
): string {
  const heading = `${labels.title} · ${base.toFormat(language === "en" ? "ccc, LLL dd, yyyy" : "yyyy. LL. dd · ccc")} ${base.toFormat("HH:mm")} (${cityName(baseCity, language)})`;
  const lines = [heading, `${labels.reference}: ${base.toFormat("yyyy-MM-dd HH:mm")} UTC${base.toFormat("ZZ")}`];
  for (const city of cities) {
    const local = base.setZone(city.zone).setLocale(language);
    if (!local.isValid) continue;
    const classification = classifyLocalHour(local.hour + local.minute / 60);
    lines.push([
      cityName(city, language),
      local.toFormat(language === "en" ? "ccc, LLL dd, yyyy HH:mm" : "yyyy. LL. dd · ccc HH:mm"),
      `UTC${local.toFormat("ZZ")}`,
      formatDayShift(base, local, labels.day),
      formatTimeDifference(base, local, labels.difference),
      labels.status[classification],
    ].join(" | "));
  }
  return lines.join("\n");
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
