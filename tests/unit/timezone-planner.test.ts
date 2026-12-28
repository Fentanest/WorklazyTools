import assert from "node:assert/strict";
import test from "node:test";
import { DateTime } from "luxon";

import {
  ALL_CITIES,
  CITY_BY_ID,
  EXTENDED_BUSINESS_CITIES,
  WORLD_CITIES,
  cityName,
  countryName,
  isValidTimeZone,
  resolveTimezoneEntry,
  searchTimezones,
} from "../../src/features/timezone-calculator/cities.ts";
import {
  buildBookmarkQuery,
  buildTimelineRows,
  classifyLocalHour,
  compareSlotScores,
  deviationMinutesFromComfort,
  formatHalfHourLabel,
  formatMeetingSummary,
  hourStepFromTime,
  parseBookmarkQuery,
  recommendMeetingSlots,
  type SummaryLabels,
} from "../../src/features/timezone-calculator/timezonePlanner.ts";

const koLabels: SummaryLabels = {
  title: "회의 시각 요약",
  reference: "기준",
  day: {
    same: "같은 날짜", next: "다음 날", previous: "전날",
    after: (count) => `${count}일 뒤`, before: (count) => `${count}일 전`,
  },
  difference: {
    same: "기준과 같은 시각",
    ahead: (hours) => `기준보다 ${hours}시간 빠름`,
    behind: (hours) => `기준보다 ${hours}시간 느림`,
  },
  status: { comfortable: "쾌적", flexible: "조율", night: "심야" },
};

const enLabels: SummaryLabels = {
  title: "Meeting times",
  reference: "Reference",
  day: {
    same: "Same date", next: "Next day", previous: "Previous day",
    after: (count) => `${count} days later`, before: (count) => `${count} days earlier`,
  },
  difference: {
    same: "Same time as reference",
    ahead: (hours) => `${hours} hours ahead`,
    behind: (hours) => `${hours} hours behind`,
  },
  status: { comfortable: "Comfortable", flexible: "Flexible", night: "Night" },
};

function entry(id: string) {
  const resolved = resolveTimezoneEntry(id);
  assert.ok(resolved, `Missing time zone entry: ${id}`);
  return resolved;
}

test("the 44 default map pins stay intact while 65 global business cities extend the catalog", () => {
  assert.equal(WORLD_CITIES.length, 44);
  assert.equal(CITY_BY_ID.size, 44);
  assert.equal(EXTENDED_BUSINESS_CITIES.length, 65);
  assert.ok(ALL_CITIES.length >= 105 && ALL_CITIES.length <= 120);
  assert.equal(new Set(ALL_CITIES.map((city) => city.id)).size, ALL_CITIES.length);
  assert.ok(ALL_CITIES.every((city) => isValidTimeZone(city.zone)));
  assert.ok(ALL_CITIES.every((city) => city.city.trim() && cityName(city, "en").trim() && city.country.trim() && countryName(city, "en").trim()));
  assert.ok(EXTENDED_BUSINESS_CITIES.filter((city) => city.id !== "utc").every((city) => city.coordinates));

  for (const id of ["utc", "san-francisco", "frankfurt", "ho-chi-minh", "bengaluru", "shanghai", "busan", "wellington", "montevideo", "monterrey"]) {
    assert.ok(CITY_BY_ID.has(id) || EXTENDED_BUSINESS_CITIES.some((city) => city.id === id), `Missing hub: ${id}`);
  }
  assert.equal(entry("san-francisco").zone, "America/Los_Angeles");
  assert.equal(entry("utc").zone, "UTC");
  assert.equal(entry("utc").coordinates, undefined);
});

test("curated aliases and worldwide IANA zones are searchable without external APIs", () => {
  for (const alias of ["실리콘밸리", "SF", "NYC", "LA", "GMT", "UTC", "KST", "JST", "PST", "EST", "CET"]) {
    assert.ok(searchTimezones(alias, "ko").length > 0, `No result for alias ${alias}`);
  }
  for (const zone of ["Asia/Kathmandu", "Pacific/Fiji", "Etc/GMT+5"]) {
    assert.ok(searchTimezones(zone, "en").some((result) => result.zone === zone), `No result for ${zone}`);
    assert.equal(resolveTimezoneEntry(`iana:${zone}`)?.zone, zone);
    assert.equal(resolveTimezoneEntry(`iana:${zone}`)?.id, `iana:${zone}`);
  }
  assert.equal(resolveTimezoneEntry("UTC")?.id, "utc");
  assert.equal(resolveTimezoneEntry("Asia/Not_A_Zone"), undefined);
  assert.equal(resolveTimezoneEntry("unknown-city"), undefined);
});

test("local hour classification matches the comfortable, flexible and night windows", () => {
  assert.equal(classifyLocalHour(9), "comfortable");
  assert.equal(classifyLocalHour(17.99), "comfortable");
  assert.equal(classifyLocalHour(7), "flexible");
  assert.equal(classifyLocalHour(8.99), "flexible");
  assert.equal(classifyLocalHour(18), "flexible");
  assert.equal(classifyLocalHour(20.99), "flexible");
  assert.equal(classifyLocalHour(21), "night");
  assert.equal(classifyLocalHour(6.99), "night");
  assert.equal(classifyLocalHour(0), "night");
  assert.equal(classifyLocalHour(25), "night");
  assert.equal(classifyLocalHour(33), "comfortable");
  assert.equal(formatHalfHourLabel(0), "00:00");
  assert.equal(formatHalfHourLabel(47), "23:30");
  assert.equal(hourStepFromTime("14:30"), 29);
});

test("timeline columns represent the same instant across cities, not each city's own midnight", () => {
  const base = DateTime.fromISO("2026-01-15T14:00", { zone: "Asia/Seoul" });
  const rows = buildTimelineRows(base, [entry("seoul"), entry("new-york"), entry("london")], "ko");
  assert.equal(rows.length, 3);
  assert.ok(rows.every((row) => row.hours.length === 24));
  assert.ok(rows[0].hours.every((cell) => cell.localHour === String(cell.hour).padStart(2, "0")));

  const at14 = rows.map((row) => row.hours[14]);
  assert.deepEqual(at14.map((cell) => cell.localHour), ["14", "00", "05"]);
  assert.deepEqual(at14.map((cell) => cell.classification), ["comfortable", "night", "night"]);

  const at0 = rows.map((row) => row.hours[0]);
  assert.deepEqual(at0.map((cell) => cell.localHour), ["00", "10", "15"]);
  assert.deepEqual(at0.map((cell) => cell.classification), ["night", "comfortable", "comfortable"]);
});

test("deviation minutes measure the shortest circular distance to 09:00-18:00", () => {
  assert.equal(deviationMinutesFromComfort(9), 0);
  assert.equal(deviationMinutesFromComfort(17), 0);
  assert.equal(deviationMinutesFromComfort(18), 0);
  assert.equal(deviationMinutesFromComfort(7), 120);
  assert.equal(deviationMinutesFromComfort(8.5), 30);
  assert.equal(deviationMinutesFromComfort(20.5), 150);
  assert.equal(deviationMinutesFromComfort(21), 180);
  assert.equal(deviationMinutesFromComfort(0), 360);
  assert.equal(deviationMinutesFromComfort(24), 360);
});

test("recommendation returns exact overlaps first, then least-disruptive compromise slots", () => {
  const exact = recommendMeetingSlots("2026-01-15", entry("seoul"), [entry("seoul"), entry("tokyo")], "ko");
  assert.ok(exact.exactSlots.length > 0);
  assert.equal(exact.compromiseSlots.length, 0);

  const threeContinents = recommendMeetingSlots("2026-06-15", entry("seoul"), [entry("seoul"), entry("new-york"), entry("london")], "ko");
  assert.equal(threeContinents.exactSlots.length, 0);
  assert.ok(threeContinents.compromiseSlots.length >= 4 && threeContinents.compromiseSlots.length <= 6);
  for (let i = 1; i < threeContinents.compromiseSlots.length; i += 1) {
    assert.ok(compareSlotScores(threeContinents.compromiseSlots[i - 1].score, threeContinents.compromiseSlots[i].score) <= 0);
  }
  // Seoul 20:00 / London 12:00 / New York 07:00 avoids every night city.
  assert.equal(threeContinents.compromiseSlots[0].score.nightCount, 0);
  assert.equal(threeContinents.compromiseSlots[0].score.deviationMinutes, 240);
  assert.equal(threeContinents.compromiseSlots[0].cities.length, 3);
  assert.ok(threeContinents.compromiseSlots[0].cities.every((city) => city.classification !== "night"));
});

test("meeting summary is localized and includes local dates, offsets and statuses", () => {
  const base = DateTime.fromISO("2026-01-15T14:00", { zone: "Asia/Seoul" });
  const cities = [entry("seoul"), entry("new-york"), entry("london")];
  const ko = formatMeetingSummary(base, entry("seoul"), cities, "ko", koLabels);
  assert.match(ko, /회의 시각 요약/);
  assert.match(ko, /서울 \| .*쾌적/);
  assert.match(ko, /뉴욕 \| .*UTC-05:00/);
  assert.match(ko, /기준: 2026-01-15 14:00/);

  const en = formatMeetingSummary(base, entry("seoul"), cities, "en", enLabels);
  assert.match(en, /Meeting times/);
  assert.match(en, /Reference: 2026-01-15 14:00/);
  assert.doesNotMatch(en, /[가-힣]/);
});

test("URL bookmark query parses and serializes valid cities, base, date and time", () => {
  const parsed = parseBookmarkQuery("?cities=seoul,san-francisco,utc,unknown,iana:Asia/Kathmandu&base=london&date=2026-01-15&time=14:30");
  assert.deepEqual(parsed, {
    cities: ["seoul", "san-francisco", "utc", "iana:Asia/Kathmandu"],
    base: "london",
    date: "2026-01-15",
    time: "14:30",
  });
  assert.deepEqual(parseBookmarkQuery("?cities=seoul,seoul,tokyo,london,paris,berlin,rome,madrid&base=bad&date=2026-99-99&time=99:99").cities?.length, 6);
  assert.equal(parseBookmarkQuery("?base=bad&date=2026-99-99&time=99:99").base, undefined);
  assert.equal(parseBookmarkQuery("?base=bad&date=2026-99-99&time=99:99").date, undefined);
  assert.equal(parseBookmarkQuery("?base=bad&date=2026-99-99&time=99:99").time, undefined);

  const query = buildBookmarkQuery({ cityIds: ["seoul", "utc", "iana:Asia/Kathmandu"], baseCityId: "seoul", date: "2026-01-15", time: "14:30" });
  assert.equal(query, "?cities=seoul%2Cutc%2Ciana%3AAsia%2FKathmandu&base=seoul&date=2026-01-15&time=14%3A30");
  assert.deepEqual(parseBookmarkQuery(query), {
    cities: ["seoul", "utc", "iana:Asia/Kathmandu"],
    base: "seoul",
    date: "2026-01-15",
    time: "14:30",
  });
});

test("DST transition days produce 23/25 timeline columns and exact 30-minute slot instants", async () => {
  const { buildBaseDaySteps } = await import("../../src/features/timezone-calculator/timezonePlanner.ts");
  const ny = entry("new-york");
  const london = entry("london");

  const ordinary = DateTime.fromISO("2026-01-15T09:00", { zone: ny.zone });
  assert.equal(buildBaseDaySteps(ordinary, 60).length, 24);

  const spring = DateTime.fromISO("2026-03-08T09:00", { zone: ny.zone });
  const springRows = buildTimelineRows(spring, [ny, london], "en");
  assert.equal(springRows[0].hours.length, 23);
  assert.deepEqual(springRows[0].hours.slice(0, 4).map((cell) => cell.baseTime), ["00:00", "01:00", "03:00", "04:00"]);
  assert.equal(springRows[0].hours[0].offsetMinutes, -300);
  assert.equal(springRows[0].hours[2].offsetMinutes, -240);
  assert.equal(buildBaseDaySteps(spring, 30).length, 46);
  const springSlots = recommendMeetingSlots("2026-03-08", ny, [ny, london], "en");
  const allSpringSlots = [...springSlots.exactSlots, ...springSlots.compromiseSlots];
  assert.ok(allSpringSlots.length > 0);
  for (const slot of allSpringSlots) {
    const local = DateTime.fromMillis(slot.instantMillis, { zone: ny.zone });
    assert.equal(slot.baseTime, local.toFormat("HH:mm"));
    assert.equal(slot.offsetMinutes, local.offset);
    assert.notEqual(slot.baseTime, "02:00");
    assert.notEqual(slot.baseTime, "02:30");
  }

  const fall = DateTime.fromISO("2026-11-01T09:00", { zone: ny.zone });
  const fallRows = buildTimelineRows(fall, [ny, london], "en");
  assert.equal(fallRows[0].hours.length, 25);
  const repeated = fallRows[0].hours.filter((cell) => cell.baseTime === "01:00");
  assert.equal(repeated.length, 2);
  assert.deepEqual(repeated.map((cell) => `${cell.localHour} ${cell.localOffsetNameShort}`), ["01 EDT", "01 EST"]);
  assert.deepEqual(repeated.map((cell) => cell.duplicateBaseHour), [true, true]);
  assert.deepEqual(repeated.map((cell) => cell.offsetMinutes), [-240, -300]);
  assert.equal(repeated[1].instantMillis - repeated[0].instantMillis, 3_600_000);
  assert.equal(new Set(fallRows[0].hours.map((cell) => cell.instantMillis)).size, 25);
  const fallHalfHours = buildBaseDaySteps(fall, 30);
  assert.equal(fallHalfHours.length, 50);
  assert.equal(fallHalfHours.filter((step) => step.baseTime === "01:00").length, 2);
  const fallSlots = recommendMeetingSlots("2026-11-01", ny, [ny, london], "en");
  const allFallSlots = [...fallSlots.exactSlots, ...fallSlots.compromiseSlots];
  assert.ok(allFallSlots.length > 0);
  for (const slot of allFallSlots) {
    const local = DateTime.fromMillis(slot.instantMillis, { zone: ny.zone });
    assert.equal(slot.baseTime, local.toFormat("HH:mm"));
    assert.equal(slot.offsetMinutes, local.offset);
    assert.ok(slot.instantMillis >= fallHalfHours[0].instantMillis && slot.instantMillis <= fallHalfHours.at(-1)!.instantMillis);
  }
});

test("meeting duration computes end times and midnight shift for 30/60/90/120 minutes", async () => {
  const { midnightShiftLabel, timeRangeLabel } = await import("../../src/features/timezone-calculator/timezoneExtraCopy.ts");
  const base = DateTime.fromISO("2026-01-15T23:30", { zone: "Asia/Seoul" });
  for (const [minutes, expectedKo] of [
    [30, "23:30–00:00 +1일"],
    [60, "23:30–00:30 +1일"],
    [90, "23:30–01:00 +1일"],
    [120, "23:30–01:30 +1일"],
  ] as const) {
    assert.equal(timeRangeLabel(base, base.plus({ minutes }), "ko"), expectedKo);
    assert.equal(midnightShiftLabel(base, base.plus({ minutes }), "en"), "+1d");
  }
  const midnight = DateTime.fromISO("2026-01-15T00:30", { zone: "Asia/Seoul" });
  const beforeMidnight = midnight.minus({ minutes: 60 });
  assert.equal(midnightShiftLabel(beforeMidnight, midnight, "ko"), "+1일");
  assert.equal(midnightShiftLabel(midnight, beforeMidnight, "en"), "-1d");
  const summary = formatMeetingSummary(base, entry("seoul"), [entry("seoul"), entry("new-york")], "en", enLabels, 120);
  assert.match(summary, /23:30–01:30 \+1d/);
  assert.doesNotMatch(summary, /[가-힣]/);
});

test("one-line copy includes dates, weekdays, ranges and UTC offsets without the calendar emoji", async () => {
  const { formatOneLineCopy } = await import("../../src/features/timezone-calculator/timezonePlanner.ts");
  const base = DateTime.fromISO("2026-01-15T14:00", { zone: "Asia/Seoul" });
  const cities = [entry("seoul"), entry("new-york"), entry("london")];
  const ko = formatOneLineCopy(base, entry("seoul"), cities, "ko", 90);
  assert.doesNotMatch(ko, /📅/);
  assert.doesNotMatch(ko, /\r|\n/);
  assert.match(ko, /서울 2026\. 01\. 15 · 목 14:00–15:30 UTC\+09:00/);
  assert.match(ko, /뉴욕 .*UTC-05:00/);

  const en = formatOneLineCopy(base, entry("seoul"), cities, "en", 90);
  assert.doesNotMatch(en, /📅|[가-힣]/);
  assert.match(en, /Seoul Thu, Jan 15, 2026 14:00–15:30 UTC\+09:00/);
  assert.match(en, /New York .*UTC-05:00/);
});

test("meeting ICS uses UTC DTSTART/DTEND, folds at 75 octets and links a query-free canonical URL", async () => {
  const { buildMeetingIcs } = await import("../../src/features/timezone-calculator/meetingIcs.ts");
  const base = DateTime.fromISO("2026-01-15T14:00", { zone: "Asia/Seoul" });
  const cities = [entry("seoul"), entry("new-york"), entry("london")];
  const ics = buildMeetingIcs(base, entry("seoul"), cities, "en", 90, new Date("2026-01-01T00:00:00Z"));
  const unfolded = ics.replace(/\r\n /g, "");
  assert.match(unfolded, /DTSTART:20260115T050000Z/);
  assert.match(unfolded, /DTEND:20260115T063000Z/);
  assert.match(unfolded, /DTSTAMP:20260101T000000Z/);
  assert.match(unfolded, /UID:20260115T050000Z\./);
  assert.match(unfolded, /SUMMARY:Meeting times \(WorklazyTools\)/);
  assert.match(unfolded, /DESCRIPTION:.*New York/s);
  assert.match(unfolded, /URL:https:\/\/worklazy\.net\/en\/tools\/timezone-calculator\//);
  assert.doesNotMatch(unfolded, /\?cities=|[가-힣]/);
  for (const line of ics.split("\r\n")) {
    assert.ok(new TextEncoder().encode(line).length <= 75, `ICS line exceeds 75 octets: ${line}`);
  }
  const koIcs = buildMeetingIcs(base, entry("seoul"), [entry("seoul")], "ko", 60, new Date("2026-01-01T00:00:00Z"));
  assert.match(koIcs.replace(/\r\n /g, ""), /URL:https:\/\/worklazy\.net\/ko\/tools\/timezone-calculator\//);
});

test("meeting ICS normalizes start seconds and milliseconds to :00", async () => {
  const { buildMeetingIcs } = await import("../../src/features/timezone-calculator/meetingIcs.ts");
  const base = DateTime.fromISO("2026-01-15T14:00:47.321", { zone: "Asia/Seoul" });
  const ics = buildMeetingIcs(base, entry("seoul"), [entry("seoul")], "en", 60, new Date("2026-01-01T00:00:00Z"));
  const unfolded = ics.replace(/\r\n /g, "");
  assert.match(unfolded, /DTSTART:20260115T050000Z/);
  assert.match(unfolded, /DTEND:20260115T060000Z/);
  assert.doesNotMatch(unfolded, /20260115T050047Z|20260115T060047Z/);
});

test("Korean holiday badges cover 2026-03-01 and mark years past HOLIDAY_RECORDED_THROUGH unverified", async () => {
  const { cityDateBadges } = await import("../../src/features/timezone-calculator/timezoneExtraCopy.ts");
  const { HOLIDAY_RECORDED_THROUGH } = await import("../../src/features/work-calculator/holidayData.ts");
  const holiday = DateTime.fromISO("2026-03-01T10:00", { zone: "Asia/Seoul" });
  assert.deepEqual(cityDateBadges(entry("seoul"), holiday, "ko"), { weekend: true, holidayName: "삼일절", holidayUnverified: false });
  assert.equal(cityDateBadges(entry("busan"), holiday, "en").holidayName, "March First Independence Movement Day");

  const unverified = DateTime.fromISO(`${HOLIDAY_RECORDED_THROUGH + 1}-03-01T10:00`, { zone: "Asia/Seoul" });
  assert.deepEqual(cityDateBadges(entry("seoul"), unverified, "ko"), { weekend: false, holidayName: null, holidayUnverified: true });
  assert.equal(cityDateBadges(entry("seoul"), unverified, "en").holidayUnverified, true);

  const ordinary = DateTime.fromISO("2026-01-15T10:00", { zone: "Asia/Seoul" });
  assert.deepEqual(cityDateBadges(entry("seoul"), ordinary, "ko"), { weekend: false, holidayName: null, holidayUnverified: false });
});
