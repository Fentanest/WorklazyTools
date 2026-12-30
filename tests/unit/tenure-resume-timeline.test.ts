import assert from "node:assert/strict";
import test from "node:test";

import {
  formatTenureRowShortEn,
  formatTenureRowShortKo,
  type TenureCopyRow,
} from "../../src/features/tenure-calculator/tenureCopy.ts";
import { buildTenureTimelineLayout } from "../../src/features/tenure-calculator/tenureTimeline.ts";

const baseRow: TenureCopyRow = {
  company: "",
  start: "2021-03-01",
  end: "2023-08-31",
  recognitionPercent: 100,
  calendarDays: 914,
  recognizedDays: 914,
  qualifiesOneYearAtCompany: true,
};

test("timeline layout classifies employment, gap, overlap and exclusion across the full span", () => {
  const layout = buildTenureTimelineLayout([
    {
      start: "2021-03-01", end: "2023-08-31",
      exclusions: [{ start: "2022-01-01", end: "2022-01-31" }],
    },
    { start: "2023-06-01", end: "2024-02-29" },
    { start: "2024-09-01", end: "2024-12-31" },
  ]);
  assert.ok(layout);
  assert.equal(layout.start, "2021-03-01");
  assert.equal(layout.end, "2024-12-31");
  assert.equal(layout.segments.reduce((sum, segment) => sum + segment.days, 0), layout.totalDays);
  assert.ok(Math.abs(layout.segments.reduce((sum, segment) => sum + segment.ratio, 0) - 1) < 1e-9);
  assert.equal(layout.segments[0].startPercent, 0);
  assert.equal(layout.segments.at(-1)?.endPercent, 100);
  for (let index = 1; index < layout.segments.length; index += 1) {
    assert.equal(layout.segments[index].startPercent, layout.segments[index - 1].endPercent);
  }
  assert.equal(
    Object.values(layout.daysByKind).reduce((sum, days) => sum + days, 0),
    layout.totalDays,
  );
  for (const kind of ["employment", "gap", "overlap", "exclusion"] as const) {
    assert.ok(layout.daysByKind[kind] > 0, `Missing segment kind: ${kind}`);
  }
  assert.equal(layout.segments.find(segment => segment.start === "2022-01-01")?.kind, "exclusion");
  assert.equal(layout.segments.find(segment => segment.start === "2023-06-01")?.kind, "overlap");
  assert.equal(layout.segments.find(segment => segment.start === "2024-03-01")?.kind, "gap");
  assert.equal(layout.segments.find(segment => segment.start === "2021-03-01")?.kind, "employment");
});

test("row short copy formats use inclusive months, singular/plural units and Present for current work", () => {
  assert.equal(formatTenureRowShortKo(baseRow), "2021.03 ~ 2023.08 (2년 6개월)");
  assert.equal(formatTenureRowShortKo({ ...baseRow, company: "Acme" }), "Acme · 2021.03 ~ 2023.08 (2년 6개월)");
  assert.equal(formatTenureRowShortEn(baseRow), "Mar 2021 – Aug 2023 (2 yrs 6 mos)");
  assert.equal(formatTenureRowShortEn({ ...baseRow, company: "Acme" }), "Acme · Mar 2021 – Aug 2023 (2 yrs 6 mos)");

  const oneYearOneMonth = { ...baseRow, start: "2021-03-01", end: "2022-03-31" };
  assert.equal(formatTenureRowShortKo(oneYearOneMonth), "2021.03 ~ 2022.03 (1년 1개월)");
  assert.equal(formatTenureRowShortEn(oneYearOneMonth), "Mar 2021 – Mar 2022 (1 yr 1 mo)");

  const monthsOnly = { ...baseRow, end: "2021-08-31" };
  assert.equal(formatTenureRowShortKo(monthsOnly), "2021.03 ~ 2021.08 (6개월)");
  assert.equal(formatTenureRowShortEn(monthsOnly), "Mar 2021 – Aug 2021 (6 mos)");

  const yearsOnly = { ...baseRow, end: "2023-02-28" };
  assert.equal(formatTenureRowShortKo(yearsOnly), "2021.03 ~ 2023.02 (2년)");
  assert.equal(formatTenureRowShortEn(yearsOnly), "Mar 2021 – Feb 2023 (2 yrs)");

  const current = { ...baseRow, current: true };
  assert.equal(formatTenureRowShortKo(current), "2021.03 ~ 재직 중 (2년 6개월)");
  assert.equal(formatTenureRowShortEn(current), "Mar 2021 – Present (2 yrs 6 mos)");
});
