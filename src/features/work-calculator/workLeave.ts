import { isValidIsoDate } from "../../app/formHandoff.ts";
import { amount } from "../payroll-calculator/payrollAmount.ts";
import { workDayClassifier } from "./workCalculator.ts";
import { addIsoDays, DAY_MS, dateOrdinal, isoFromOrdinal, nextPeriodBoundary, validateWorkDate, WorkDateError } from "./workDate.ts";
import type { WorkLanguage } from "./workCalculatorTypes.ts";

export interface LeaveBalanceInput {
  grantedDays: number;
  usedDays: number;
  monthlyOrdinaryWage: number;
  monthlyHours: number;
  dailyHours: number;
}

export function calculateLeaveBalance(input: LeaveBalanceInput) {
  const granted = amount(Math.max(0, Number.isFinite(input.grantedDays) ? input.grantedDays : 0));
  const used = amount(Math.max(0, Number.isFinite(input.usedDays) ? input.usedDays : 0));
  const remainingDays = granted.subtract(used).max(0).toNumber();
  const excessDays = used.subtract(granted).max(0).toNumber();
  const validHours = input.monthlyHours > 0 && input.dailyHours > 0 && Number.isFinite(input.monthlyOrdinaryWage);
  const dailyOrdinaryWageAmount = validHours
    ? amount(Math.max(0, input.monthlyOrdinaryWage)).multiply(input.dailyHours, input.monthlyHours)
    : amount(0);
  const dailyOrdinaryWage = dailyOrdinaryWageAmount.toNumber();
  const unusedLeavePay = validHours
    ? dailyOrdinaryWageAmount.multiply(remainingDays).round()
    : 0;
  return {
    grantedDays: granted.toNumber(),
    usedDays: used.toNumber(),
    remainingDays,
    excessDays,
    dailyOrdinaryWage,
    unusedLeavePay,
  };
}

export function buildPayrollCalculatorLink(language: WorkLanguage): string {
  return `/${language}/tools/payroll-calculator`;
}

export function buildPayrollHandoffData(input: { annualLeavePay: number; hireDate?: string }): {
  mode: "severance";
  annualLeavePay: number;
  hireDate?: string;
} {
  return {
    mode: "severance",
    annualLeavePay: Math.max(0, Math.round(input.annualLeavePay)),
    ...(isValidIsoDate(input.hireDate) ? { hireDate: input.hireDate } : {}),
  };
}

export type PromotionDeadlineId = "generalFirst" | "generalSecond" | "firstYearNineFirst" | "firstYearNineSecond" | "firstYearTwoFirst" | "firstYearTwoSecond";
export type PromotionStatus = "upcoming" | "active" | "passed";

export interface PromotionDeadlineItem {
  id: PromotionDeadlineId;
  windowStart: string;
  dueDate: string;
  status: PromotionStatus;
}

export interface LeavePromotionSchedule {
  type: "general" | "firstYear";
  periodStart: string;
  useEnd: string;
  items: PromotionDeadlineItem[];
}

/** Calendar date N months before a period-expiry boundary (day after useEnd), clamped to month end in UTC. */
function monthsBeforeBoundary(boundaryIso: string, months: number): string {
  const [year, month, day] = boundaryIso.split("-").map(Number);
  const target = new Date(Date.UTC(year, month - 1 - months, 1));
  const y = target.getUTCFullYear();
  const m = target.getUTCMonth();
  const monthEnd = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return isoFromOrdinal(Date.UTC(y, m, Math.min(day, monthEnd)) / DAY_MS);
}

function promotionStatus(asOf: string, windowStart: string, dueDate: string): PromotionStatus {
  if (asOf < windowStart) return "upcoming";
  if (asOf <= dueDate) return "active";
  return "passed";
}

function promotionItem(id: PromotionDeadlineId, asOf: string, windowStart: string, dueDate: string): PromotionDeadlineItem {
  return { id, windowStart, dueDate, status: promotionStatus(asOf, windowStart, dueDate) };
}

export function calculateLeavePromotionDeadlines(hireIso: string, asOfIso: string, method: "hire" | "fiscal"): LeavePromotionSchedule {
  validateWorkDate(hireIso, "hire", "ko", "leave");
  validateWorkDate(asOfIso, "asOf", "ko", "leave");
  if (asOfIso < hireIso) throw new WorkDateError("order", "asOf", asOfIso, "ko");
  let completedYears = 0;
  let cycleStart = hireIso;
  let nextBoundary = nextPeriodBoundary(hireIso, 12);
  while (nextBoundary <= asOfIso) {
    completedYears++;
    cycleStart = nextBoundary;
    nextBoundary = nextPeriodBoundary(cycleStart, 12);
  }
  if (completedYears === 0) {
    const firstYearBoundary = nextPeriodBoundary(hireIso, 12);
    const firstYearEnd = addIsoDays(firstYearBoundary, -1);
    const nineStart = monthsBeforeBoundary(firstYearBoundary, 3);
    const nineDue = addIsoDays(nineStart, 9);
    const twoStart = monthsBeforeBoundary(firstYearBoundary, 1);
    const nineSecondDue = addIsoDays(twoStart, -1);
    const twoDue = addIsoDays(twoStart, 4);
    const twoSecondDue = addIsoDays(firstYearEnd, -10);
    return {
      type: "firstYear",
      periodStart: hireIso,
      useEnd: firstYearEnd,
      items: [
        promotionItem("firstYearNineFirst", asOfIso, nineStart, nineDue),
        promotionItem("firstYearNineSecond", asOfIso, nineSecondDue, nineSecondDue),
        promotionItem("firstYearTwoFirst", asOfIso, twoStart, twoDue),
        promotionItem("firstYearTwoSecond", asOfIso, twoSecondDue, twoSecondDue),
      ],
    };
  }
  const fiscalYear = Number(asOfIso.slice(0, 4));
  const periodStart = method === "hire" ? cycleStart : `${fiscalYear}-01-01`;
  const useBoundary = method === "hire" ? nextBoundary : `${fiscalYear + 1}-01-01`;
  const useEnd = addIsoDays(useBoundary, -1);
  const firstStart = monthsBeforeBoundary(useBoundary, 6);
  const firstDue = addIsoDays(firstStart, 9);
  const secondDue = addIsoDays(monthsBeforeBoundary(useBoundary, 2), -1);
  return {
    type: "general",
    periodStart,
    useEnd,
    items: [
      promotionItem("generalFirst", asOfIso, firstStart, firstDue),
      promotionItem("generalSecond", asOfIso, secondDue, secondDue),
    ],
  };
}

export type PeriodPreset = "probation3Months" | "parentalLeave90" | "parentalLeaveTwins120";

export function calculatePeriodPresetEnd(anchorIso: string, preset: PeriodPreset): string {
  validateWorkDate(anchorIso, "start", "ko", "business");
  if (preset === "probation3Months") return addIsoDays(nextPeriodBoundary(anchorIso, 3), -1);
  if (preset === "parentalLeave90") return addIsoDays(anchorIso, 89);
  if (preset === "parentalLeaveTwins120") return addIsoDays(anchorIso, 119);
  throw new RangeError("Unknown period preset");
}

export interface GoldenHolidayCandidate {
  id: string;
  start: string;
  end: string;
  days: number;
  leaveDates: string[];
  leaveDays: number;
}

const MAX_GOLDEN_HOLIDAYS = 12;

export function findGoldenHolidays(year: number, custom: string[] = [], language: WorkLanguage = "ko"): GoldenHolidayCandidate[] {
  if (!Number.isInteger(year) || year < 2000 || year > 2050) throw new RangeError("Holiday data supports 2000–2050");
  const classify = workDayClassifier(custom, language);
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const rangeStart = yearStart > "2000-01-08" ? addIsoDays(yearStart, -7) : "2000-01-01";
  const rangeEnd = yearEnd < "2050-12-24" ? addIsoDays(yearEnd, 7) : "2050-12-31";
  const startOrd = dateOrdinal(rangeStart);
  const endOrd = dateOrdinal(rangeEnd);
  const business = new Map<number, boolean>();
  for (let ordinal = startOrd; ordinal <= endOrd; ordinal++) {
    business.set(ordinal, classify(isoFromOrdinal(ordinal)).business);
  }
  const yearStartOrd = dateOrdinal(yearStart);
  const yearEndOrd = dateOrdinal(yearEnd);
  const businessDays: number[] = [];
  for (let ordinal = yearStartOrd; ordinal <= yearEndOrd; ordinal++) {
    if (business.get(ordinal)) businessDays.push(ordinal);
  }
  const runFor = (leave: number[]): { start: number; end: number; days: number } | null => {
    const leaveSet = new Set(leave);
    const isRest = (ordinal: number) => {
      if (ordinal < startOrd || ordinal > endOrd) return false;
      return !business.get(ordinal) || leaveSet.has(ordinal);
    };
    let lo = Math.min(...leave), hi = Math.max(...leave);
    if (!leave.every((ordinal) => isRest(ordinal))) return null;
    while (lo > startOrd && isRest(lo - 1)) lo--;
    while (hi < endOrd && isRest(hi + 1)) hi++;
    for (let ordinal = lo; ordinal <= hi; ordinal++) if (!isRest(ordinal)) return null;
    return { start: lo, end: hi, days: hi - lo + 1 };
  };
  const candidates = new Map<string, GoldenHolidayCandidate>();
  const consider = (leave: number[]) => {
    const run = runFor(leave);
    if (!run || run.days < 4) return;
    const leaveDates = [...leave].sort((a, b) => a - b).map(isoFromOrdinal);
    const start = isoFromOrdinal(run.start), end = isoFromOrdinal(run.end);
    const key = `${start}|${end}`;
    const next: GoldenHolidayCandidate = {
      id: `${start}_${end}`,
      start,
      end,
      days: run.days,
      leaveDates,
      leaveDays: leaveDates.length,
    };
    const existing = candidates.get(key);
    if (!existing || next.leaveDays < existing.leaveDays) candidates.set(key, next);
  };
  for (const ordinal of businessDays) consider([ordinal]);
  for (let i = 0; i < businessDays.length; i++) {
    for (let j = i + 1; j < businessDays.length; j++) consider([businessDays[i], businessDays[j]]);
  }
  return [...candidates.values()]
    .sort((a, b) => b.days - a.days || a.leaveDays - b.leaveDays || a.start.localeCompare(b.start))
    .slice(0, MAX_GOLDEN_HOLIDAYS);
}

