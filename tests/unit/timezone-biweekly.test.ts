import assert from "node:assert/strict";
import test from "node:test";
import { DateTime } from "luxon";

import { resolveTimezoneEntry } from "../../src/features/timezone-calculator/cities.ts";
import {
  formatOneLineCopy,
  recommendBiweeklyRotationPair,
  recommendMeetingSlots,
} from "../../src/features/timezone-calculator/timezonePlanner.ts";

function entry(id: string) {
  const resolved = resolveTimezoneEntry(id);
  assert.ok(resolved, `Missing time zone entry: ${id}`);
  return resolved;
}

test("zero exact-overlap cities get a balanced A/B biweekly rotation with alternating night burden", () => {
  const cities = [entry("seoul"), entry("new-york"), entry("london")];
  const recommendation = recommendMeetingSlots("2026-06-15", entry("seoul"), cities, "ko");
  assert.equal(recommendation.exactSlots.length, 0);

  const pair = recommendBiweeklyRotationPair("2026-06-15", entry("seoul"), cities, "ko");
  assert.ok(pair);
  assert.equal(pair.weekA.label, "A");
  assert.equal(pair.weekB.label, "B");
  assert.notEqual(pair.weekA.slot.instantMillis, pair.weekB.slot.instantMillis);
  assert.equal(pair.weekA.cityBurdens.length, cities.length);
  assert.equal(pair.weekB.cityBurdens.length, cities.length);

  const nightA = new Set(pair.weekA.cityBurdens.filter(city => city.classification === "night").map(city => city.id));
  const nightB = new Set(pair.weekB.cityBurdens.filter(city => city.classification === "night").map(city => city.id));
  assert.equal([...nightA].some(id => nightB.has(id)), false, "No city takes the night burden in both weeks");

  const burdenA = new Map(pair.weekA.cityBurdens.map(city => [city.id, city.deviationMinutes]));
  const burdenB = new Map(pair.weekB.cityBurdens.map(city => [city.id, city.deviationMinutes]));
  assert.ok(cities.some(city => (burdenA.get(city.id) ?? 0) < (burdenB.get(city.id) ?? 0)));
  assert.ok(cities.some(city => (burdenB.get(city.id) ?? 0) < (burdenA.get(city.id) ?? 0)));
  assert.ok(pair.weekA.favoredCityIds.length > 0);
  assert.ok(pair.weekB.favoredCityIds.length > 0);

  for (const week of [pair.weekA, pair.weekB]) {
    for (const city of week.cityBurdens) {
      const local = DateTime.fromMillis(week.slot.instantMillis, { zone: cities.find(item => item.id === city.id)!.zone });
      assert.equal(city.localTime, local.toFormat("HH:mm"));
    }
  }
});

test("cities with regular-hour overlap do not show a biweekly rotation pair", () => {
  const cities = [entry("seoul"), entry("tokyo")];
  assert.ok(recommendMeetingSlots("2026-01-15", entry("seoul"), cities, "ko").exactSlots.length > 0);
  assert.equal(recommendBiweeklyRotationPair("2026-01-15", entry("seoul"), cities, "ko"), null);
});

test("English one-line copy from the Korean screen has no Hangul and includes city names, times and offsets", () => {
  const base = DateTime.fromISO("2026-01-15T14:00", { zone: "Asia/Seoul" });
  const cities = [entry("seoul"), entry("new-york"), entry("london")];
  const english = formatOneLineCopy(base, entry("seoul"), cities, "en", 90);
  assert.doesNotMatch(english, /[가-힣]/);
  assert.match(english, /Seoul Thu, Jan 15, 2026 14:00–15:30 UTC\+09:00/);
  assert.match(english, /New York .*UTC-05:00/);
  assert.match(english, /London .*UTC\+00:00/);
});
