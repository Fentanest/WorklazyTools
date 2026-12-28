import assert from "node:assert/strict";
import test from "node:test";

import { validatePayrollFormHandoffData, validateWorkFormHandoffData } from "../../src/app/formHandoff.ts";
import { calculateTenure } from "../../src/features/tenure-calculator/tenureEngine.ts";
import {
  buildTenurePayrollHandoffData,
  buildTenureWorkHandoffData,
  formatTenureDuration,
  formatTenureResumeEn,
  formatTenureResumeKo,
  formatTenureTsv,
  tenureText,
} from "../../src/features/tenure-calculator/tenureCopy.ts";
import { addIsoDays } from "../../src/features/work-calculator/workDate.ts";

test("single continuous 100% rows use inverse calendar snap boundaries", () => {
  const fullYear = calculateTenure([{ start: "2026-01-01", end: "2026-12-31" }]);
  assert.deepEqual(fullYear.duration, { years: 1, months: 0, days: 0 });
  assert.equal(fullYear.recognizedDays, 365);
  assert.equal(fullYear.calendarUnionDays, 365);

  const leapYear = calculateTenure([{ start: "2024-02-29", end: "2025-02-28" }]);
  assert.deepEqual(leapYear.duration, { years: 1, months: 0, days: 0 });
  assert.equal(leapYear.recognizedDays, 366);
  assert.equal(leapYear.rowResults[0].calendarDays, 366);

  const shortMonth = calculateTenure([{ start: "2026-01-31", end: "2026-02-28" }]);
  assert.deepEqual(shortMonth.duration, { years: 0, months: 1, days: 0 });
  assert.equal(shortMonth.recognizedDays, 29);
});

test("single continuous rows do not carry 30 residual days into a month", () => {
  const almostYear = calculateTenure([{ start: "2025-01-01", end: "2025-12-30" }], { remainderMode: "exact" });
  assert.equal(almostYear.recognizedDays, 364);
  assert.deepEqual(almostYear.duration, { years: 0, months: 11, days: 30 });
  assert.equal(almostYear.rowResults[0].qualifiesOneYearAtCompany, false);

  assert.deepEqual(calculateTenure([{ start: "2025-01-01", end: "2025-12-30" }], { remainderMode: "floor" }).duration, { years: 0, months: 11, days: 0 });
  assert.deepEqual(calculateTenure([{ start: "2025-01-01", end: "2025-12-30" }], { remainderMode: "round-up-15" }).duration, { years: 1, months: 0, days: 0 });

  const fullYear = calculateTenure([{ start: "2025-01-01", end: "2025-12-31" }], { remainderMode: "exact" });
  assert.equal(fullYear.recognizedDays, 365);
  assert.deepEqual(fullYear.duration, { years: 1, months: 0, days: 0 });
  assert.equal(fullYear.rowResults[0].qualifiesOneYearAtCompany, true);

  assert.deepEqual(calculateTenure([{ start: "2026-01-01", end: "2026-01-30" }], { remainderMode: "exact" }).duration, { years: 0, months: 0, days: 30 });

  const longSpan = calculateTenure([{ start: "2024-07-01", end: "2026-08-30" }], { remainderMode: "exact" });
  assert.equal(longSpan.recognizedDays, 791);
  assert.deepEqual(longSpan.duration, { years: 2, months: 1, days: 30 });
});

test("29th-31st start dates keep the start-day anchor across short months", () => {
  assert.deepEqual(calculateTenure([{ start: "2025-01-30", end: "2025-12-29" }]).duration, { years: 0, months: 11, days: 0 });
  assert.deepEqual(calculateTenure([{ start: "2026-01-30", end: "2026-03-29" }]).duration, { years: 0, months: 2, days: 0 });
  assert.deepEqual(calculateTenure([{ start: "2023-01-30", end: "2026-04-14" }]).duration, { years: 3, months: 2, days: 16 });
  assert.deepEqual(calculateTenure([{ start: "2023-01-30", end: "2026-04-14" }], { remainderMode: "round-up-15" }).duration, { years: 3, months: 3, days: 0 });
  assert.deepEqual(calculateTenure([{ start: "2024-02-29", end: "2028-02-28" }]).duration, { years: 4, months: 0, days: 0 });
  assert.deepEqual(calculateTenure([{ start: "2026-01-01", end: "2026-12-31" }]).duration, { years: 1, months: 0, days: 0 });
  assert.deepEqual(calculateTenure([{ start: "2024-02-29", end: "2025-02-28" }]).duration, { years: 1, months: 0, days: 0 });
  assert.deepEqual(calculateTenure([{ start: "2026-01-31", end: "2026-02-28" }]).duration, { years: 0, months: 1, days: 0 });
});

test("single 100% row honors the fixed-30 duration mode", () => {
  const fixed = calculateTenure([{ start: "2026-01-01", end: "2026-12-31" }], { durationMode: "fixed-30" });
  assert.equal(fixed.recognizedDays, 365);
  assert.deepEqual(fixed.duration, { years: 1, months: 0, days: 5 });
});

test("overlapping rows use max basis points and extract exact overlap ranges", () => {
  const result = calculateTenure([
    { start: "2026-01-01", end: "2026-01-10", recognitionPercent: 100 },
    { start: "2026-01-05", end: "2026-01-15", recognitionPercent: 80 },
  ]);
  assert.equal(result.recognizedDays, 14);
  assert.equal(result.calendarUnionDays, 15);
  assert.deepEqual(result.overlapRanges, [{ start: "2026-01-05", end: "2026-01-10", days: 6 }]);

  const fullOverlap = calculateTenure([
    { start: "2026-01-01", end: "2026-01-10" },
    { start: "2026-01-05", end: "2026-01-15" },
  ]);
  assert.equal(fullOverlap.recognizedDays, 15);
  assert.deepEqual(fullOverlap.overlapRanges, [{ start: "2026-01-05", end: "2026-01-10", days: 6 }]);
});

test("multiple non-contiguous intervals compare calendar-intervals with fixed-30 and always report days", () => {
  const rows = [
    { start: "2026-02-01", end: "2026-02-28" },
    { start: "2026-04-01", end: "2026-04-30" },
  ];
  const calendar = calculateTenure(rows, { durationMode: "calendar-intervals" });
  assert.deepEqual(calendar.duration, { years: 0, months: 2, days: 0 });
  assert.equal(calendar.recognizedDays, 58);
  assert.equal(calendar.calendarUnionDays, 58);

  const fixed = calculateTenure(rows, { durationMode: "fixed-30" });
  assert.deepEqual(fixed.duration, { years: 0, months: 1, days: 28 });
  assert.equal(fixed.recognizedDays, 58);
  assert.equal(fixed.calendarUnionDays, 58);
});

test("excluded periods deduct 0% and out-of-range exclusions clamp to the intersection", () => {
  const inside = calculateTenure([
    {
      start: "2026-01-01",
      end: "2026-01-31",
      exclusions: [{ start: "2026-01-10", end: "2026-01-12" }],
    },
  ]);
  assert.equal(inside.recognizedDays, 28);
  assert.equal(inside.calendarUnionDays, 28);
  assert.equal(inside.clampedExclusionCount, 0);
  assert.equal(inside.hasClampedExclusion, false);
  assert.equal(inside.rowResults[0].clampedExclusionCount, 0);

  const clamped = calculateTenure([
    {
      start: "2026-01-01",
      end: "2026-01-31",
      exclusions: [{ start: "2025-12-20", end: "2026-01-02" }],
    },
  ]);
  assert.equal(clamped.recognizedDays, 29);
  assert.equal(clamped.clampedExclusionCount, 1);
  assert.equal(clamped.hasClampedExclusion, true);
  assert.equal(clamped.rowResults[0].clampedExclusionCount, 1);
});

test("remainder options and includeEnd switch follow arithmetic choices", () => {
  const rows = [{ start: "2026-01-01", end: "2026-02-19" }];
  assert.deepEqual(calculateTenure(rows, { remainderMode: "exact" }).duration, { years: 0, months: 1, days: 19 });
  assert.deepEqual(calculateTenure(rows, { remainderMode: "round-up-15" }).duration, { years: 0, months: 2, days: 0 });
  assert.deepEqual(calculateTenure(rows, { remainderMode: "floor" }).duration, { years: 0, months: 1, days: 0 });

  const inclusive = calculateTenure([{ start: "2026-01-01", end: "2026-01-10" }], { includeEnd: true });
  assert.equal(inclusive.recognizedDays, 10);
  assert.deepEqual(inclusive.duration, { years: 0, months: 0, days: 10 });
  const exclusive = calculateTenure([{ start: "2026-01-01", end: "2026-01-10" }], { includeEnd: false });
  assert.equal(exclusive.recognizedDays, 9);
  assert.deepEqual(exclusive.duration, { years: 0, months: 0, days: 9 });
});

test("single continuous rows with includeEnd off keep calendar snap boundaries", () => {
  const fullYear = calculateTenure([{ start: "2025-01-01", end: "2025-12-31" }], { includeEnd: false });
  assert.equal(fullYear.recognizedDays, 364);
  assert.deepEqual(fullYear.duration, { years: 0, months: 11, days: 30 });

  const month = calculateTenure([{ start: "2026-01-01", end: "2026-01-31" }], { includeEnd: false });
  assert.equal(month.recognizedDays, 30);
  assert.deepEqual(month.duration, { years: 0, months: 0, days: 30 });

  const year = calculateTenure([{ start: "2025-01-01", end: "2026-01-01" }], { includeEnd: false });
  assert.equal(year.recognizedDays, 365);
  assert.deepEqual(year.duration, { years: 1, months: 0, days: 0 });

  const sameDay = calculateTenure([{ start: "2025-01-01", end: "2025-01-01" }], { includeEnd: false });
  assert.equal(sameDay.recognizedDays, 0);
  assert.deepEqual(sameDay.duration, { years: 0, months: 0, days: 0 });
});

test("invalid rows keep row-level error codes while valid rows still calculate", () => {
  const result = calculateTenure([
    { start: "2026-01-01", end: "2026-01-10" },
    { start: "2026-02-01", end: "2026-01-01" },
    { start: "1949-12-31", end: "1950-01-05" },
  ]);
  assert.equal(result.valid, true);
  assert.equal(result.recognizedDays, 10);
  assert.deepEqual(result.duration, { years: 0, months: 0, days: 10 });
  assert.equal(result.rowResults[0].valid, true);
  assert.equal(result.rowResults[1].valid, false);
  assert.equal(result.rowResults[1].errorCode, "end-before-start");
  assert.equal(result.rowResults[2].valid, false);
  assert.equal(result.rowResults[2].errorCode, "out-of-range");

  assert.throws(
    () => calculateTenure(Array.from({ length: 21 }, () => ({ start: "2026-01-01", end: "2026-01-02" }))),
    RangeError,
  );
  const tooManyExclusions = calculateTenure([{
    start: "2026-01-01",
    end: "2026-01-31",
    exclusions: Array.from({ length: 11 }, () => ({ start: "2026-01-01", end: "2026-01-01" })),
  }]);
  assert.equal(tooManyExclusions.rowResults[0].valid, false);
  assert.equal(tooManyExclusions.rowResults[0].errorCode, "too-many-exclusions");
});

test("qualifiesOneYearAtCompany uses each row's own calendar days, not the combined total", () => {
  const twoHundredEach = calculateTenure([
    { start: "2026-01-01", end: addIsoDays("2026-01-01", 199) },
    { start: "2026-08-01", end: addIsoDays("2026-08-01", 199) },
  ]);
  assert.equal(twoHundredEach.rowResults[0].calendarDays, 200);
  assert.equal(twoHundredEach.rowResults[1].calendarDays, 200);
  assert.equal(twoHundredEach.recognizedDays, 400);
  assert.equal(twoHundredEach.rowResults[0].qualifiesOneYearAtCompany, false);
  assert.equal(twoHundredEach.rowResults[1].qualifiesOneYearAtCompany, false);

  const singleYear = calculateTenure([{ start: "2025-01-01", end: "2025-12-31" }]);
  assert.equal(singleYear.rowResults[0].calendarDays, 365);
  assert.equal(singleYear.rowResults[0].qualifiesOneYearAtCompany, true);
});

test("copy formats and handoff payloads keep company names out of handoff data", () => {
  const copyRow = {
    company: "Acme Corp",
    start: "2024-01-01",
    end: "2025-12-31",
    recognitionPercent: 100,
    calendarDays: 731,
    recognizedDays: 731,
    qualifiesOneYearAtCompany: true,
  };
  const summary = {
    duration: { years: 2, months: 0, days: 0 },
    recognizedDays: 731,
    calendarUnionDays: 731,
  };
  const ko = formatTenureResumeKo([copyRow], summary);
  assert.match(ko, /^국문 이력서/);
  assert.ok(ko.includes("Acme Corp"));
  assert.ok(ko.includes("2024-01-01 ~ 2025-12-31"));

  const en = formatTenureResumeEn([copyRow], summary);
  assert.match(en, /^Resume - Work Experience/);
  assert.ok(en.includes("Acme Corp"));
  assert.equal(/[가-힣]/.test(en), false);
  assert.equal(/[가-힣]/.test(formatTenureDuration(summary.duration, "en")), false);

  const tsvKo = formatTenureTsv([copyRow], "ko").split("\n");
  assert.equal(tsvKo.length, 2);
  assert.equal(tsvKo[0].split("\t").length, 7);
  assert.equal(tsvKo[1].split("\t")[0], "Acme Corp");
  assert.equal(tsvKo[1].split("\t").at(-1), "예");
  const tsvEn = formatTenureTsv([copyRow], "en");
  assert.equal(/[가-힣]/.test(tsvEn), false);

  const enStrings: unknown[] = [];
  const collect = (value: unknown) => {
    if (typeof value === "string") enStrings.push(value);
    else if (value && typeof value === "object") for (const item of Object.values(value)) collect(item);
  };
  collect(tenureText("en"));
  assert.ok(enStrings.length > 0);
  for (const text of enStrings) assert.equal(/[가-힣]/.test(String(text)), false, String(text));

  const payrollData = buildTenurePayrollHandoffData({ company: "Acme Corp", start: "2024-01-01", end: "2025-12-31" });
  assert.deepEqual(payrollData, { mode: "severance", hireDate: "2024-01-01", retirementDate: "2025-12-31" });
  assert.equal(JSON.stringify(payrollData).includes("Acme"), false);
  assert.deepEqual(validatePayrollFormHandoffData(payrollData), payrollData);

  const workData = buildTenureWorkHandoffData({ company: "Acme Corp", start: "2024-01-01", end: "2025-12-31" });
  assert.deepEqual(workData, { mode: "leave", hireDate: "2024-01-01", asOfDate: "2025-12-31" });
  assert.equal(JSON.stringify(workData).includes("Acme"), false);
  assert.deepEqual(validateWorkFormHandoffData(workData), workData);
});
