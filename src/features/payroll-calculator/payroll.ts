import { differenceInCalendarDays, addYears, format, isValid, parseISO, subMonths } from "date-fns";
import { amount } from "./payrollAmount.ts";

// All rate numerators share this denominator; floating rates below are display-only.
const RATE_SCALE = 100_000;
const RATE = { pension: 4_750, health: 3_595, longTermCare: 13_140, employment: 900 } as const;

export type PayrollMode = "weekly" | "net" | "severance";
export type PayBasis = "monthly" | "annual";
export type WorkplaceSize = "over5" | "under5";

export const PAYROLL_ANNUAL_PRESETS = [30_000_000, 40_000_000, 50_000_000, 70_000_000, 100_000_000] as const;
export const PAYROLL_SALARY_TABLE_BRACKETS = [
  26_000_000, 30_000_000, 36_000_000, 40_000_000, 45_000_000, 50_000_000,
  60_000_000, 70_000_000, 80_000_000, 100_000_000, 120_000_000,
] as const;

export const PAYROLL_STANDARD = {
  effectiveDate: "2026-07-01",
  pensionEmployeeRate: RATE.pension / RATE_SCALE,
  pensionMinBase: 410_000,
  pensionMaxBase: 6_590_000,
  healthEmployeeRate: RATE.health / RATE_SCALE,
  longTermCareToHealthRate: RATE.longTermCare / RATE_SCALE,
  employmentEmployeeRate: RATE.employment / RATE_SCALE,
  minimumWageYear: 2026,
  minimumWage2026: 10_320,
  minimumWageMonthlyHours: 209,
  minimumWage2026Monthly: 2_156_880,
} as const;

export function calculateWeeklyAllowance(weeklyHours: number, hourlyWage: number) {
  const eligible = weeklyHours >= 15;
  const paidHours = amount(eligible ? Math.min(weeklyHours, 40) : 0).multiply(8, 40);
  return { eligible, paidHours: paidHours.toNumber(), allowance: paidHours.multiply(hourlyWage).round() };
}

export function calculateWeeklyPayDetailed(input: {
  weeklyHours: number;
  hourlyWage: number;
  overtimeHours?: number;
  workplaceSize?: WorkplaceSize;
}) {
  const weekly = calculateWeeklyAllowance(input.weeklyHours, input.hourlyWage);
  const baseExact = amount(input.weeklyHours).multiply(input.hourlyWage);
  const holidayHours = amount(weekly.paidHours);
  const overtimeHours = Math.max(0, input.overtimeHours ?? 0);
  const multiplier = input.workplaceSize === "over5" ? 1.5 : 1;
  const extraExact = amount(overtimeHours).multiply(input.hourlyWage).multiply(multiplier);
  const weeklyTotalExact = baseExact.add(weekly.allowance).add(extraExact);
  const effectiveHourlyWage = weekly.eligible && input.weeklyHours > 0
    ? baseExact.add(weekly.allowance).multiply(1, input.weeklyHours).toNumber()
    : input.hourlyWage;
  const monthlyHours = weekly.eligible && input.weeklyHours === 40
    ? amount(209)
    : amount(input.weeklyHours).add(holidayHours).multiply(365, 84);
  const monthlyPayExact = monthlyHours.multiply(input.hourlyWage).add(extraExact.multiply(365, 84));
  return {
    eligible: weekly.eligible,
    paidHours: weekly.paidHours,
    holidayHours: weekly.paidHours,
    allowance: weekly.allowance,
    baseWeeklyPay: baseExact.round(),
    overtimeHours,
    multiplier,
    extraPay: extraExact.round(),
    weeklyTotal: weeklyTotalExact.round(),
    effectiveHourlyWage,
    monthlyHours: monthlyHours.toNumber(),
    monthlyEstimatedPay: monthlyPayExact.round(),
  };
}

export function calculateNetPay(monthlySalary: number, dependents: number, children: number) {
  const salary = amount(monthlySalary);
  const pension = pensionBase(monthlySalary).multiply(RATE.pension, RATE_SCALE).floor(10);
  const health = salary.multiply(RATE.health, RATE_SCALE).floor(10);
  // Care insurance uses the already truncated health premium, not the raw premium.
  const longTermCare = amount(health).multiply(RATE.longTermCare, RATE_SCALE).floor(10);
  const employment = salary.multiply(RATE.employment, RATE_SCALE).floor(10);
  const incomeTax = monthlyIncomeTax(monthlySalary, Math.max(1, dependents), children).floor(10);
  const localTax = amount(incomeTax).multiply(1, 10).floor(10);
  const deductions = pension + health + longTermCare + employment + incomeTax + localTax;
  return { pension, health, longTermCare, employment, incomeTax, localTax, deductions, net: salary.subtract(deductions).max(0).toNumber() };
}

export function calculateNetPayDetailed(input: {
  monthlySalary: number;
  dependents: number;
  children: number;
  nonTaxable?: number;
  withholdingRatePercent?: number;
  smeReduction?: boolean;
}) {
  const gross = amount(input.monthlySalary).max(0);
  const nonTaxable = amount(Math.max(0, input.nonTaxable ?? 0));
  const taxable = gross.subtract(nonTaxable).max(0);
  const grossMonthly = gross.toNumber();
  const nonTaxableMonthly = nonTaxable.toNumber();
  const taxableMonthly = taxable.toNumber();
  const withholdingRatePercent = Number.isFinite(input.withholdingRatePercent) ? input.withholdingRatePercent as number : 100;
  const smeReduction = Boolean(input.smeReduction);
  const empty = {
    grossMonthly,
    nonTaxableMonthly,
    taxableMonthly,
    withholdingRatePercent,
    pension: 0,
    health: 0,
    longTermCare: 0,
    employment: 0,
    incomeTax: 0,
    localTax: 0,
    deductions: 0,
    smeReductionApplied: false,
    smeReductionMonthly: 0,
  };
  if (!(grossMonthly > 0) || !(taxableMonthly > 0)) {
    return { ...empty, net: gross.max(0).toNumber() };
  }
  const pension = pensionBase(taxableMonthly).multiply(RATE.pension, RATE_SCALE).floor(10);
  const health = amount(taxableMonthly).multiply(RATE.health, RATE_SCALE).floor(10);
  const longTermCare = amount(health).multiply(RATE.longTermCare, RATE_SCALE).floor(10);
  const employment = amount(taxableMonthly).multiply(RATE.employment, RATE_SCALE).floor(10);
  const computedIncomeTax = monthlyIncomeTax(taxableMonthly, Math.max(1, input.dependents), input.children);
  const withheldTax = computedIncomeTax.multiply(withholdingRatePercent, 100);
  const monthlyReductionCap = amount(2_000_000).multiply(1, 12);
  const reduction = smeReduction ? withheldTax.multiply(90, 100).min(monthlyReductionCap) : amount(0);
  const incomeTax = withheldTax.subtract(reduction).max(0).floor(10);
  const localTax = amount(incomeTax).multiply(1, 10).floor(10);
  const deductions = amount(pension).add(health).add(longTermCare).add(employment).add(incomeTax).add(localTax);
  return {
    grossMonthly,
    nonTaxableMonthly,
    taxableMonthly,
    withholdingRatePercent,
    pension,
    health,
    longTermCare,
    employment,
    incomeTax,
    localTax,
    deductions: deductions.toNumber(),
    net: gross.subtract(deductions).max(0).toNumber(),
    smeReductionApplied: smeReduction,
    smeReductionMonthly: reduction.floor(1),
  };
}

export function estimateMonthlyIncomeTax(monthly: number, dependents: number, children: number) {
  return monthlyIncomeTax(monthly, dependents, children).toNumber();
}

export function monthlySalaryFromBasis(value: number, basis: PayBasis, severanceIncluded: boolean): number {
  if (basis === "monthly") return value;
  return amount(value).multiply(1, severanceIncluded ? 13 : 12).toNumber();
}

export function salaryInBasis(monthlySalary: number, basis: PayBasis, severanceIncluded: boolean): number {
  if (basis === "monthly") return monthlySalary;
  return amount(monthlySalary).multiply(severanceIncluded ? 13 : 12).toNumber();
}

export function calculateThreeMonthDays(retirementDate: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(retirementDate)) throw new RangeError("Invalid retirement date");
  const retirement = parseISO(retirementDate);
  if (!isValid(retirement) || format(retirement, "yyyy-MM-dd") !== retirementDate) throw new RangeError("Invalid retirement date");
  return differenceInCalendarDays(retirement, subMonths(retirement, 3));
}

function serviceYearsForTax(hireDate: string, retirementDate: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(hireDate) || !/^\d{4}-\d{2}-\d{2}$/.test(retirementDate)) throw new RangeError("Invalid service dates");
  const hire = parseISO(hireDate), retirement = parseISO(retirementDate);
  if (!isValid(hire) || !isValid(retirement) || format(hire, "yyyy-MM-dd") !== hireDate || format(retirement, "yyyy-MM-dd") !== retirementDate) {
    throw new RangeError("Invalid service dates");
  }
  if (retirementDate < hireDate) throw new RangeError("Retirement date precedes hire date");
  let fullYears = 0;
  while (true) {
    const boundary = addYears(hire, fullYears + 1);
    if (boundary.getTime() <= retirement.getTime()) fullYears++;
    else break;
  }
  return fullYears + 1;
}

function emptyRetirementTax(grossSeverance: number) {
  const rounded = amount(grossSeverance).round();
  const safeRounded = Number.isFinite(rounded) ? rounded : 0;
  return {
    grossSeverance,
    roundedSeverance: safeRounded,
    serviceYears: 0,
    serviceDeduction: 0,
    convertedSalary: 0,
    convertedDeduction: 0,
    convertedTaxBase: 0,
    convertedTax: 0,
    incomeTax: 0,
    localTax: 0,
    totalTax: 0,
    netSeverance: safeRounded,
  };
}

export function calculateRetirementTax(grossSeverance: number, hireDate: string, retirementDate: string) {
  const serviceYears = serviceYearsForTax(hireDate, retirementDate);
  const gross = amount(grossSeverance).max(0);
  const roundedGross = amount(grossSeverance).round();
  const yearAmount = amount(serviceYears);
  const serviceDeduction = serviceYears <= 5 ? yearAmount.multiply(1_000_000)
    : serviceYears <= 10 ? amount(5_000_000).add(yearAmount.subtract(5).multiply(2_000_000))
    : serviceYears <= 20 ? amount(15_000_000).add(yearAmount.subtract(10).multiply(2_500_000))
    : amount(40_000_000).add(yearAmount.subtract(20).multiply(3_000_000));
  const convertedSalary = gross.subtract(serviceDeduction).max(0).multiply(12).multiply(1, serviceYears);
  const convertedDeduction = convertedSalary.lessThanOrEqual(8_000_000) ? convertedSalary
    : convertedSalary.lessThanOrEqual(70_000_000) ? amount(8_000_000).add(convertedSalary.subtract(8_000_000).multiply(60, 100))
    : convertedSalary.lessThanOrEqual(100_000_000) ? amount(45_200_000).add(convertedSalary.subtract(70_000_000).multiply(55, 100))
    : convertedSalary.lessThanOrEqual(300_000_000) ? amount(61_700_000).add(convertedSalary.subtract(100_000_000).multiply(45, 100))
    : amount(151_700_000).add(convertedSalary.subtract(300_000_000).multiply(35, 100));
  const convertedTaxBase = convertedSalary.subtract(convertedDeduction).max(0);
  const convertedTax = progressiveTax(convertedTaxBase);
  const incomeTax = convertedTax.multiply(serviceYears, 12).floor(10);
  const localTax = amount(incomeTax).multiply(1, 10).floor(10);
  const totalTax = amount(incomeTax).add(localTax);
  const netSeverance = amount(roundedGross).subtract(totalTax).max(0).toNumber();
  return {
    grossSeverance,
    roundedSeverance: roundedGross,
    serviceYears,
    serviceDeduction: serviceDeduction.toNumber(),
    convertedSalary: convertedSalary.toNumber(),
    convertedDeduction: convertedDeduction.toNumber(),
    convertedTaxBase: convertedTaxBase.toNumber(),
    convertedTax: convertedTax.toNumber(),
    incomeTax,
    localTax,
    totalTax: totalTax.toNumber(),
    netSeverance,
  };
}

function pensionBase(monthly: number) {
  return amount(monthly).max(PAYROLL_STANDARD.pensionMinBase).min(PAYROLL_STANDARD.pensionMaxBase);
}

function monthlyIncomeTax(monthly: number, dependents: number, children: number) {
  const gross = amount(monthly).multiply(12);
  const earnedDeduction = (gross.lessThanOrEqual(5_000_000) ? gross.multiply(70, 100)
    : gross.lessThanOrEqual(15_000_000) ? gross.subtract(5_000_000).multiply(40, 100).add(3_500_000)
    : gross.lessThanOrEqual(45_000_000) ? gross.subtract(15_000_000).multiply(15, 100).add(7_500_000)
    : gross.lessThanOrEqual(100_000_000) ? gross.subtract(45_000_000).multiply(5, 100).add(12_000_000)
    : gross.subtract(100_000_000).multiply(2, 100).add(14_750_000)).min(20_000_000);
  const personal = amount(dependents).multiply(1_500_000);
  // Preserve the estimator's untruncated annual pension deduction.
  const pensionDeduction = pensionBase(monthly).multiply(RATE.pension, RATE_SCALE).multiply(12);
  const simplifiedSpecial = dependents === 1 ? gross.multiply(4, 100).add(3_100_000)
    : dependents === 2 ? gross.multiply(4, 100).add(3_600_000) : gross.multiply(7, 100).add(5_000_000);
  const base = gross.subtract(earnedDeduction).subtract(personal).subtract(pensionDeduction).subtract(simplifiedSpecial).max(0);
  const calculated = progressiveTax(base);
  const calculatedCredit = calculated.lessThanOrEqual(1_300_000) ? calculated.multiply(55, 100) : calculated.subtract(1_300_000).multiply(30, 100).add(715_000);
  const creditCap = gross.lessThanOrEqual(33_000_000) ? amount(740_000)
    : gross.lessThanOrEqual(70_000_000) ? amount(740_000).subtract(gross.subtract(33_000_000).multiply(8, 1_000)).max(660_000)
    : amount(660_000).subtract(gross.subtract(70_000_000).multiply(5, 1_000)).max(500_000);
  const childCredit = children <= 0 ? amount(0) : children === 1 ? amount(250_000) : children === 2 ? amount(550_000) : amount(children).subtract(2).multiply(400_000).add(550_000);
  return calculated.subtract(calculatedCredit.min(creditCap)).subtract(childCredit).max(0).multiply(1, 12);
}

function progressiveTax(base: ReturnType<typeof amount>) {
  const brackets = [[14_000_000, 6], [50_000_000, 15], [88_000_000, 24], [150_000_000, 35], [300_000_000, 38], [500_000_000, 40], [1_000_000_000, 42]] as const;
  let remaining = base; let previous = 0; let tax = amount(0);
  for (const [limit, rate] of brackets) {
    const taxable = remaining.min(limit - previous);
    if (taxable.lessThanOrEqual(0)) return tax;
    tax = tax.add(taxable.multiply(rate, 100));
    remaining = remaining.subtract(taxable);
    previous = limit;
  }
  tax = tax.add(remaining.multiply(45, 100));
  return tax;
}

function severanceBreakdown(input: { hireDate: string; retirementDate: string; wagesThreeMonths: number; annualBonus: number; annualLeavePay: number; periodDays: number; weeklyHours: number }) {
  const serviceDays = differenceInCalendarDays(parseISO(input.retirementDate), parseISO(input.hireDate)) + 1;
  const eligible = serviceDays >= 365 && input.weeklyHours >= 15;
  const includedExtra = amount(input.annualBonus).add(input.annualLeavePay).multiply(3, 12);
  const averageDailyWage = input.periodDays > 0 ? amount(input.wagesThreeMonths).add(includedExtra).multiply(1, input.periodDays) : amount(0);
  const severance = eligible ? averageDailyWage.multiply(30).multiply(serviceDays, 365) : amount(0);
  return { eligible, serviceDays, includedExtra, averageDailyWage, severance };
}

export function calculateSeverance(input: { hireDate: string; retirementDate: string; wagesThreeMonths: number; annualBonus: number; annualLeavePay: number; periodDays: number; weeklyHours: number }) {
  const breakdown = severanceBreakdown(input);
  return {
    eligible: breakdown.eligible,
    serviceDays: breakdown.serviceDays,
    includedExtra: breakdown.includedExtra.toNumber(),
    averageDailyWage: breakdown.averageDailyWage.toNumber(),
    severance: breakdown.eligible ? breakdown.severance.toNumber() : 0,
  };
}

export function calculateSeveranceDetailed(input: {
  hireDate: string;
  retirementDate: string;
  wagesThreeMonths: number;
  annualBonus: number;
  annualLeavePay: number;
  periodDays: number;
  weeklyHours: number;
  dailyOrdinaryWage?: number;
}) {
  const breakdown = severanceBreakdown(input);
  const ordinaryWage = amount(Math.max(0, input.dailyOrdinaryWage ?? 0));
  const ordinaryWageApplied = breakdown.eligible && ordinaryWage.toNumber() > 0 && !ordinaryWage.lessThanOrEqual(breakdown.averageDailyWage);
  const appliedDailyWage = ordinaryWageApplied ? ordinaryWage : breakdown.averageDailyWage;
  const severanceAmount = breakdown.eligible ? appliedDailyWage.multiply(30).multiply(breakdown.serviceDays, 365) : amount(0);
  const tax = breakdown.eligible
    ? calculateRetirementTax(severanceAmount.toNumber(), input.hireDate, input.retirementDate)
    : emptyRetirementTax(0);
  return {
    eligible: breakdown.eligible,
    serviceDays: breakdown.serviceDays,
    includedExtra: breakdown.includedExtra.toNumber(),
    averageDailyWage: breakdown.averageDailyWage.toNumber(),
    ordinaryWageApplied,
    dailyOrdinaryWage: Math.max(0, input.dailyOrdinaryWage ?? 0),
    appliedDailyWage: appliedDailyWage.toNumber(),
    severance: breakdown.eligible ? severanceAmount.toNumber() : 0,
    tax,
  };
}

export function parsePayrollQuery(search: string) {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const rawMode = params.get("mode");
  const mode: PayrollMode | undefined = rawMode === "weekly" || rawMode === "net" || rawMode === "severance" ? rawMode : undefined;
  const rawLeave = params.get("annualLeavePay");
  let annualLeavePay: number | undefined;
  if (rawLeave !== null && /^\d+$/.test(rawLeave.trim())) {
    const value = Number(rawLeave.trim());
    if (Number.isSafeInteger(value)) annualLeavePay = value;
  }
  const validDate = (value: string | null): string | undefined => {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
    const date = parseISO(value);
    return isValid(date) && format(date, "yyyy-MM-dd") === value ? value : undefined;
  };
  return {
    mode,
    annualLeavePay,
    hireDate: validDate(params.get("hireDate")),
    retirementDate: validDate(params.get("retirementDate")),
  };
}
