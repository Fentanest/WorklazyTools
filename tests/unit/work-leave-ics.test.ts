import assert from "node:assert/strict";
import test from "node:test";

import {
  clearFormHandoff,
  consumeFormHandoff,
  validatePayrollFormHandoffData,
  writeFormHandoff,
} from "../../src/app/formHandoff.ts";
import { calculateAnnualLeave, getKoreanHolidays, validateWorkDate, WorkDateError, workDayClassifier } from "../../src/features/work-calculator/workCalculator.ts";
import { buildPayrollCalculatorLink, buildPayrollHandoffData, calculateLeaveBalance, calculateLeavePromotionDeadlines, calculatePeriodPresetEnd, findGoldenHolidays } from "../../src/features/work-calculator/workLeave.ts";
import { buildVacationIcs, escapeIcsText } from "../../src/features/work-calculator/workIcs.ts";
import { dateOrdinal } from "../../src/features/work-calculator/workDate.ts";
import { parsePayrollQuery } from "../../src/features/payroll-calculator/payroll.ts";

test("leave balance subtracts used leave and rounds unused leave pay from ordinary wage", () => {
  const balance = calculateLeaveBalance({ grantedDays: 15, usedDays: 3.25, monthlyOrdinaryWage: 3_000_000, monthlyHours: 209, dailyHours: 8 });
  assert.equal(balance.remainingDays, 11.75);
  assert.equal(balance.excessDays, 0);
  assert.ok(Math.abs(balance.dailyOrdinaryWage - (3_000_000 * 8) / 209) < 1e-9);
  assert.equal(balance.unusedLeavePay, 1_349_282);

  const over = calculateLeaveBalance({ grantedDays: 10, usedDays: 12.5, monthlyOrdinaryWage: 3_000_000, monthlyHours: 209, dailyHours: 8 });
  assert.equal(over.remainingDays, 0);
  assert.equal(over.excessDays, 2.5);
  assert.equal(over.unusedLeavePay, 0);

  const zeroHours = calculateLeaveBalance({ grantedDays: 15, usedDays: 0, monthlyOrdinaryWage: 3_000_000, monthlyHours: 0, dailyHours: 8 });
  assert.equal(zeroHours.dailyOrdinaryWage, 0);
  assert.equal(zeroHours.unusedLeavePay, 0);
});

test("leave calculator passes payroll values through formHandoff and navigates without query", () => {
  clearFormHandoff();
  const link = buildPayrollCalculatorLink("ko");
  assert.equal(link, "/ko/tools/payroll-calculator");
  assert.equal(link.includes("?"), false);
  assert.equal(buildPayrollCalculatorLink("en"), "/en/tools/payroll-calculator");

  const data = buildPayrollHandoffData({ annualLeavePay: 1_349_282, hireDate: "2026-01-01" });
  assert.deepEqual(data, { mode: "severance", annualLeavePay: 1_349_282, hireDate: "2026-01-01" });
  assert.deepEqual(buildPayrollHandoffData({ annualLeavePay: 1234.6 }), { mode: "severance", annualLeavePay: 1235 });
  assert.deepEqual(buildPayrollHandoffData({ annualLeavePay: -50, hireDate: "2026-02-30" }), { mode: "severance", annualLeavePay: 0 });

  assert.equal(writeFormHandoff({ sourceTool: "work-calculator", targetTool: "payroll-calculator", data }), true);
  const consumed = consumeFormHandoff("payroll-calculator", validatePayrollFormHandoffData);
  assert.deepEqual(consumed?.data, data);
  assert.equal(consumed?.sourceTool, "work-calculator");
  clearFormHandoff();
});

test("payroll query parser still parses legacy bookmarked query values", () => {
  const parsed = parsePayrollQuery("?mode=severance&annualLeavePay=1349282&hireDate=2026-01-01");
  assert.deepEqual(parsed, { mode: "severance", annualLeavePay: 1_349_282, hireDate: "2026-01-01", retirementDate: undefined });
  assert.deepEqual(parsePayrollQuery("?annualLeavePay=bad&hireDate=2026-02-30"), {
    mode: undefined,
    annualLeavePay: undefined,
    hireDate: undefined,
    retirementDate: undefined,
  });
});

test("leave promotion deadlines cover general annual leave and the first-year rule", () => {
  const general = calculateLeavePromotionDeadlines("2020-01-01", "2026-01-15", "hire");
  assert.equal(general.type, "general");
  assert.equal(general.periodStart, "2026-01-01");
  assert.equal(general.useEnd, "2026-12-31");
  assert.deepEqual(general.items.map(item => [item.id, item.windowStart, item.dueDate, item.status]), [
    ["generalFirst", "2026-07-01", "2026-07-10", "upcoming"],
    ["generalSecond", "2026-10-31", "2026-10-31", "upcoming"],
  ]);
  assert.equal(calculateLeavePromotionDeadlines("2020-01-01", "2026-06-30", "fiscal").items[0].status, "upcoming");
  const during = calculateLeavePromotionDeadlines("2020-01-01", "2026-07-01", "fiscal");
  assert.equal(during.periodStart, "2026-01-01");
  assert.equal(during.items[0].status, "active");
  assert.equal(during.items[1].status, "upcoming");
  assert.equal(calculateLeavePromotionDeadlines("2020-01-01", "2026-07-10", "fiscal").items[0].status, "active");
  assert.equal(calculateLeavePromotionDeadlines("2020-01-01", "2026-07-11", "fiscal").items[0].status, "passed");
  const after = calculateLeavePromotionDeadlines("2020-01-01", "2026-11-01", "hire");
  assert.deepEqual(after.items.map(item => item.status), ["passed", "passed"]);

  const firstYear = calculateLeavePromotionDeadlines("2026-01-01", "2026-06-01", "hire");
  assert.equal(firstYear.type, "firstYear");
  assert.equal(firstYear.useEnd, "2026-12-31");
  assert.deepEqual(firstYear.items.map(item => [item.id, item.windowStart, item.dueDate, item.status]), [
    ["firstYearNineFirst", "2026-10-01", "2026-10-10", "upcoming"],
    ["firstYearNineSecond", "2026-11-30", "2026-11-30", "upcoming"],
    ["firstYearTwoFirst", "2026-12-01", "2026-12-05", "upcoming"],
    ["firstYearTwoSecond", "2026-12-21", "2026-12-21", "upcoming"],
  ]);
  assert.equal(calculateLeavePromotionDeadlines("2026-01-01", "2026-09-30", "hire").items[0].status, "upcoming");
  assert.equal(calculateLeavePromotionDeadlines("2026-01-01", "2026-10-10", "hire").items[0].status, "active");
  assert.equal(calculateLeavePromotionDeadlines("2026-01-01", "2026-10-11", "hire").items[0].status, "passed");
  assert.equal(calculateLeavePromotionDeadlines("2026-01-01", "2026-12-01", "hire").items[2].status, "active");
  assert.equal(calculateLeavePromotionDeadlines("2026-01-01", "2026-12-05", "hire").items[2].status, "active");
  assert.equal(calculateLeavePromotionDeadlines("2026-01-01", "2026-12-06", "hire").items[2].status, "passed");
  assert.throws(() => calculateLeavePromotionDeadlines("2026-06-01", "2026-01-01", "hire"), WorkDateError);
});

test("leave promotion deadlines handle hire-date mid-month, leap-year and short-month boundaries", () => {
  // Mid-month hire date (March 15): expiry boundary is next year's March 15
  const marchGeneral = calculateLeavePromotionDeadlines("2020-03-15", "2026-06-01", "hire");
  assert.equal(marchGeneral.periodStart, "2026-03-15");
  assert.equal(marchGeneral.useEnd, "2027-03-14");
  assert.deepEqual(marchGeneral.items.map(item => [item.id, item.windowStart, item.dueDate]), [
    ["generalFirst", "2026-09-15", "2026-09-24"],
    ["generalSecond", "2027-01-14", "2027-01-14"],
  ]);

  const marchFirstYear = calculateLeavePromotionDeadlines("2026-03-15", "2026-06-01", "hire");
  assert.equal(marchFirstYear.useEnd, "2027-03-14");
  assert.deepEqual(marchFirstYear.items.map(item => [item.id, item.windowStart, item.dueDate]), [
    ["firstYearNineFirst", "2026-12-15", "2026-12-24"],
    ["firstYearNineSecond", "2027-02-14", "2027-02-14"],
    ["firstYearTwoFirst", "2027-02-15", "2027-02-19"],
    ["firstYearTwoSecond", "2027-03-04", "2027-03-04"],
  ]);

  // Leap-day hire (2024-02-29): first year ends 2025-02-28 (boundary 2025-03-01), leap cycle ends 2028-02-29 (boundary 2028-03-01)
  const leapFirstYear = calculateLeavePromotionDeadlines("2024-02-29", "2024-06-01", "hire");
  assert.equal(leapFirstYear.useEnd, "2025-02-28");
  assert.deepEqual(leapFirstYear.items.map(item => [item.id, item.windowStart, item.dueDate]), [
    ["firstYearNineFirst", "2024-12-01", "2024-12-10"],
    ["firstYearNineSecond", "2025-01-31", "2025-01-31"],
    ["firstYearTwoFirst", "2025-02-01", "2025-02-05"],
    ["firstYearTwoSecond", "2025-02-18", "2025-02-18"],
  ]);

  const leapGeneral = calculateLeavePromotionDeadlines("2024-02-29", "2027-06-01", "hire");
  assert.equal(leapGeneral.periodStart, "2027-03-01");
  assert.equal(leapGeneral.useEnd, "2028-02-29");
  assert.deepEqual(leapGeneral.items.map(item => [item.id, item.windowStart, item.dueDate]), [
    ["generalFirst", "2027-09-01", "2027-09-10"],
    ["generalSecond", "2027-12-31", "2027-12-31"],
  ]);

  // Short-month clamping (August 31 boundary -> Feb 28 in non-leap year, Feb 29 in leap year; June 30 -> June 29)
  const aug31NonLeap = calculateLeavePromotionDeadlines("2020-08-31", "2026-10-01", "hire");
  assert.equal(aug31NonLeap.useEnd, "2027-08-30");
  assert.deepEqual(aug31NonLeap.items.map(item => [item.id, item.windowStart, item.dueDate]), [
    ["generalFirst", "2027-02-28", "2027-03-09"],
    ["generalSecond", "2027-06-29", "2027-06-29"],
  ]);

  const aug31Leap = calculateLeavePromotionDeadlines("2020-08-31", "2027-10-01", "hire");
  assert.equal(aug31Leap.useEnd, "2028-08-30");
  assert.deepEqual(aug31Leap.items.map(item => [item.id, item.windowStart, item.dueDate]), [
    ["generalFirst", "2028-02-29", "2028-03-09"],
    ["generalSecond", "2028-06-29", "2028-06-29"],
  ]);

  // 30-day month expiry (Oct 1 hire -> useEnd Sep 30, boundary Oct 1 -> 2nd notice is July 31, not July 30)
  const oct1General = calculateLeavePromotionDeadlines("2020-10-01", "2026-01-15", "hire");
  assert.equal(oct1General.useEnd, "2026-09-30");
  assert.deepEqual(oct1General.items.map(item => [item.id, item.windowStart, item.dueDate]), [
    ["generalFirst", "2026-04-01", "2026-04-10"],
    ["generalSecond", "2026-07-31", "2026-07-31"],
  ]);
});

test("period presets calculate civil month ends and inclusive maternity leave days", () => {
  assert.equal(calculatePeriodPresetEnd("2026-01-01", "probation3Months"), "2026-03-31");
  assert.equal(calculatePeriodPresetEnd("2026-01-31", "probation3Months"), "2026-04-30");
  assert.equal(calculatePeriodPresetEnd("2026-01-01", "parentalLeave90"), "2026-03-31");
  assert.equal(calculatePeriodPresetEnd("2026-01-01", "parentalLeaveTwins120"), "2026-04-30");
  assert.throws(() => calculatePeriodPresetEnd("2026-02-30", "probation3Months"), WorkDateError);
});

test("golden holiday suggestions use 1-2 weekdays for a continuous 4+ day rest", () => {
  const custom: string[] = [];
  const classify = workDayClassifier(custom, "ko");
  const golden = findGoldenHolidays(2026, custom, "ko");
  assert.ok(golden.length > 0);
  assert.ok(golden.some(item => item.start === "2026-02-14" && item.end === "2026-02-22" && item.days === 9 && item.leaveDates.join(",") === "2026-02-19,2026-02-20"));
  for (const item of golden) {
    assert.ok(item.days >= 4);
    assert.ok(item.leaveDays === 1 || item.leaveDays === 2);
    assert.equal(item.leaveDates.length, item.leaveDays);
    for (const date of item.leaveDates) assert.equal(classify(date).business, true, date);
    for (let day = dateOrdinal(item.start); day <= dateOrdinal(item.end); day++) {
      const date = new Date(day * 86_400_000).toISOString().slice(0, 10);
      assert.ok(!classify(date).business || item.leaveDates.includes(date), `${item.id}:${date}`);
    }
    assert.equal(dateOrdinal(item.end) - dateOrdinal(item.start) + 1, item.days);
  }
  assert.throws(() => findGoldenHolidays(1999), RangeError);
});

test("ICS export uses strict CRLF, exclusive all-day end dates and escaped text", () => {
  assert.equal(escapeIcsText("a,b;c\\d\ne"), "a\\,b\\;c\\\\d\\ne");
  const ics = buildVacationIcs([
    { date: "2026-01-02", units: 0.5 },
    { date: "2026-01-01", units: 1 },
  ], {
    now: new Date("2026-01-01T00:00:00Z"),
    summaryFull: "Leave, full; day\\test\nline",
    summaryHalf: "Half day",
    description: "Schedule, local",
  });
  assert.ok(ics.endsWith("END:VCALENDAR\r\n"));
  assert.equal(ics.replaceAll("\r\n", "").includes("\n"), false);
  assert.match(ics, /^BEGIN:VCALENDAR\r\nVERSION:2\.0\r\nPRODID:-\/\/WorklazyTools\/\/WorkCalculator\/\/EN\r\nCALSCALE:GREGORIAN\r\n/);
  assert.equal((ics.match(/BEGIN:VEVENT/g) ?? []).length, 2);
  assert.match(ics, /DTSTAMP:20260101T000000Z\r\nDTSTART;VALUE=DATE:20260101\r\nDTEND;VALUE=DATE:20260102\r\n/);
  assert.match(ics, /DTSTART;VALUE=DATE:20260102\r\nDTEND;VALUE=DATE:20260103\r\n/);
  assert.match(ics, /SUMMARY:Leave\\, full\\; day\\\\test\\nline\r\n/);
  assert.match(ics, /SUMMARY:Half day\r\n/);
  assert.match(ics, /DESCRIPTION:Schedule\\, local\r\n/);
  assert.match(ics, /UID:worklazytools-vacation-20260101-0@worklazytools\.local\r\n/);
});

test("existing leave calculations remain compatible with new modules", () => {
  assert.equal(calculateAnnualLeave("2026-01-01", "2026-11-15", "hire").monthly.total, 10);
  assert.ok(getKoreanHolidays(2026).some(holiday => holiday.date === "2026-02-17"));
  assert.ok(validateWorkDate("2026-01-01", "start"));
});
