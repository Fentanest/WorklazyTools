import { DateTime } from "luxon";

import { escapeIcsText, formatIcsUtcTimestamp, joinIcsLines } from "../../utils/icsFormat.ts";
import { cityName, type TimezoneEntry } from "./cities.ts";
import { localDateLabel, timeRangeLabel, TIMEZONE_EXTRA_COPY, type TimezoneLanguage } from "./timezoneExtraCopy.ts";

export const MEETING_ICS_FILENAME = "worklazy-meeting.ics";

export function buildMeetingIcs(
  base: DateTime,
  baseCity: TimezoneEntry,
  cities: readonly TimezoneEntry[],
  language: TimezoneLanguage,
  durationMinutes: number,
  now: Date = new Date(),
): string {
  if (!base.isValid) throw new RangeError("Invalid meeting start time");
  const normalizedBase = base.set({ second: 0, millisecond: 0 });
  const start = new Date(normalizedBase.toMillis());
  const end = new Date(normalizedBase.plus({ minutes: durationMinutes }).toMillis());
  const dtStart = formatIcsUtcTimestamp(start);
  const dtEnd = formatIcsUtcTimestamp(end);
  const url = `https://worklazy.net/${language}/tools/timezone-calculator/`;
  const summary = language === "en" ? "Meeting times (WorklazyTools)" : "회의 시각 (WorklazyTools)";
  const lines = [
    `${TIMEZONE_EXTRA_COPY[language].reference} ${cityName(baseCity, language)} ${localDateLabel(normalizedBase, language)} ${timeRangeLabel(normalizedBase, normalizedBase.plus({ minutes: durationMinutes }), language)} UTC${normalizedBase.toFormat("ZZ")}`,
  ];
  const seen = new Set<string>();
  for (const city of [baseCity, ...cities]) {
    if (seen.has(city.id)) continue;
    seen.add(city.id);
    const local = normalizedBase.setZone(city.zone).setLocale(language);
    if (!local.isValid) continue;
    lines.push(`${cityName(city, language)} ${localDateLabel(local, language)} ${timeRangeLabel(local, local.plus({ minutes: durationMinutes }), language)} UTC${local.toFormat("ZZ")}`);
  }
  lines.push("", url);
  const description = lines.join("\n");
  return joinIcsLines([
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//WorklazyTools//Timezone Calculator//EN",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${dtStart}.${normalizedBase.toMillis()}@worklazy.net`,
    `DTSTAMP:${formatIcsUtcTimestamp(now)}`,
    `DTSTART:${dtStart}`,
    `DTEND:${dtEnd}`,
    `SUMMARY:${escapeIcsText(summary)}`,
    `DESCRIPTION:${escapeIcsText(description)}`,
    `URL:${url}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ]);
}

export function downloadMeetingIcs(content: string, filename = MEETING_ICS_FILENAME): void {
  const blob = new Blob([content], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
