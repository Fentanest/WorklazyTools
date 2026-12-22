import assert from "node:assert/strict";
import test from "node:test";

import {
  calculateNetPay,
  calculateNetPayDetailed,
  calculateRetirementTax,
  calculateSeveranceDetailed,
  calculateThreeMonthDays,
  calculateWeeklyPayDetailed,
  estimateMonthlyIncomeTax,
  monthlySalaryFromBasis,
  parsePayrollQuery,
  PAYROLL_STANDARD,
  salaryInBasis,
} from "../../src/features/payroll-calculator/payroll.ts";

test("2026 payroll standard keeps existing rates and adds the statutory minimum wage", () => {
  assert.equal(PAYROLL_STANDARD.minimumWage2026, 10_320);
  assert.equal(PAYROLL_STANDARD.minimumWageYear, 2026);
  assert.equal(PAYROLL_STANDARD.minimumWageMonthlyHours, 209);
  assert.equal(PAYROLL_STANDARD.minimumWage2026Monthly, 2_156_880);
  assert.equal(PAYROLL_STANDARD.pensionEmployeeRate, 0.0475);
  assert.equal(PAYROLL_STANDARD.effectiveDate, "2026-07-01");
});

test("detailed net pay keeps the default calculation and separates non-taxable pay", () => {
  const base = calculateNetPayDetailed({ monthlySalary: 3_000_000, dependents: 1, children: 0 });
  const existing = calculateNetPay(3_000_000, 1, 0);
  for (const key of ["pension", "health", "longTermCare", "employment", "incomeTax", "localTax", "deductions", "net"] as const) {
    assert.equal(base[key], existing[key], key);
  }
  assert.equal(base.net, 2_647_620);
  assert.equal(base.taxableMonthly, 3_000_000);

  const meal = calculateNetPayDetailed({ monthlySalary: 3_000_000, dependents: 1, children: 0, nonTaxable: 200_000 });
  const taxable = calculateNetPay(2_800_000, 1, 0);
  assert.equal(meal.taxableMonthly, 2_800_000);
  assert.equal(meal.pension, taxable.pension);
  assert.equal(meal.health, taxable.health);
  assert.equal(meal.longTermCare, taxable.longTermCare);
  assert.equal(meal.employment, taxable.employment);
  assert.equal(meal.incomeTax, taxable.incomeTax);
  assert.equal(meal.localTax, taxable.localTax);
  assert.equal(meal.deductions, taxable.deductions);
  assert.equal(meal.net, 3_000_000 - meal.deductions);
  assert.equal(meal.net, taxable.net + 200_000);
});

test("detailed net pay handles zero and fully non-taxable boundaries without negative take-home", () => {
  assert.equal(calculateNetPayDetailed({ monthlySalary: 0, dependents: 1, children: 0 }).net, 0);
  const exempt = calculateNetPayDetailed({ monthlySalary: 2_000_000, dependents: 1, children: 0, nonTaxable: 2_000_000 });
  assert.equal(exempt.taxableMonthly, 0);
  assert.equal(exempt.deductions, 0);
  assert.equal(exempt.net, 2_000_000);
  const tiny = calculateNetPayDetailed({ monthlySalary: 10_000, dependents: 1, children: 0 });
  assert.equal(tiny.net, 0);
  assert.ok(tiny.deductions > tiny.grossMonthly);
});

test("withholding rate and SME reduction follow the decimal and 10-won rules", () => {
  const at80 = calculateNetPayDetailed({ monthlySalary: 3_000_000, dependents: 1, children: 0, withholdingRatePercent: 80 });
  assert.equal(at80.incomeTax, 44_260);
  assert.equal(at80.localTax, 4_420);
  assert.equal(at80.net, 2_659_800);
  const at120 = calculateNetPayDetailed({ monthlySalary: 3_000_000, dependents: 1, children: 0, withholdingRatePercent: 120 });
  assert.equal(at120.incomeTax, 66_400);
  assert.equal(at120.localTax, 6_640);
  assert.equal(at120.net, 2_635_440);

  const sme = calculateNetPayDetailed({ monthlySalary: 3_000_000, dependents: 1, children: 0, smeReduction: true });
  assert.equal(sme.smeReductionApplied, true);
  assert.equal(sme.smeReductionMonthly, 49_800);
  assert.equal(sme.incomeTax, 5_530);
  assert.equal(sme.localTax, 550);
  assert.equal(sme.net, 2_702_400);

  const capped = calculateNetPayDetailed({ monthlySalary: 20_000_000, dependents: 1, children: 0, smeReduction: true });
  const monthlyCap = 2_000_000 / 12;
  const expected = Math.floor((estimateMonthlyIncomeTax(20_000_000, 1, 0) - monthlyCap) / 10) * 10;
  assert.equal(capped.smeReductionMonthly, 166_666);
  assert.equal(capped.incomeTax, expected);
});

test("monthly and annual salary conversion uses 12 or 13 payments", () => {
  assert.equal(salaryInBasis(3_000_000, "monthly", false), 3_000_000);
  assert.equal(salaryInBasis(3_000_000, "annual", false), 36_000_000);
  assert.equal(salaryInBasis(3_000_000, "annual", true), 39_000_000);
  assert.equal(monthlySalaryFromBasis(45_000_000, "annual", false), 3_750_000);
  assert.ok(Math.abs(monthlySalaryFromBasis(45_000_000, "annual", true) - 45_000_000 / 13) < 1e-6);
  assert.equal(monthlySalaryFromBasis(3_000_000, "monthly", true), 3_000_000);
});

test("three-month calendar day count matches retirement month lengths", () => {
  assert.equal(calculateThreeMonthDays("2026-06-01"), 92);
  assert.equal(calculateThreeMonthDays("2026-05-01"), 89);
  assert.equal(calculateThreeMonthDays("2024-05-01"), 90);
  assert.equal(calculateThreeMonthDays("2026-04-01"), 90);
  assert.throws(() => calculateThreeMonthDays("2026-02-30"), RangeError);
});

test("retirement tax applies service years, converted salary brackets and local income tax", () => {
  const result = calculateRetirementTax(30_000_000, "2020-01-01", "2025-12-31");
  assert.equal(result.serviceYears, 6);
  assert.equal(result.serviceDeduction, 7_000_000);
  assert.equal(result.convertedSalary, 46_000_000);
  assert.equal(result.convertedDeduction, 30_800_000);
  assert.equal(result.convertedTaxBase, 15_200_000);
  assert.equal(result.convertedTax, 1_020_000);
  assert.equal(result.incomeTax, 510_000);
  assert.equal(result.localTax, 51_000);
  assert.equal(result.totalTax, 561_000);
  assert.equal(result.netSeverance, 29_439_000);

  assert.equal(calculateRetirementTax(500_000, "2025-01-01", "2025-12-31").serviceYears, 1);
  assert.equal(calculateRetirementTax(500_000, "2025-01-01", "2025-12-31").incomeTax, 0);
  assert.equal(calculateRetirementTax(500_000, "2025-01-01", "2025-12-31").netSeverance, 500_000);
  assert.equal(calculateRetirementTax(500_000, "2025-01-01", "2026-01-01").serviceYears, 2);
  assert.equal(calculateRetirementTax(500_000, "2024-01-01", "2024-12-31").serviceYears, 1);
});

test("severance details apply daily ordinary wage only when it exceeds average daily wage", () => {
  const base = {
    hireDate: "2025-01-01",
    retirementDate: "2025-12-31",
    wagesThreeMonths: 9_000_000,
    annualBonus: 0,
    annualLeavePay: 0,
    periodDays: 90,
    weeklyHours: 40,
  };
  const highOrdinary = calculateSeveranceDetailed({ ...base, dailyOrdinaryWage: 200_000 });
  assert.equal(highOrdinary.averageDailyWage, 100_000);
  assert.equal(highOrdinary.ordinaryWageApplied, true);
  assert.equal(highOrdinary.appliedDailyWage, 200_000);
  assert.equal(highOrdinary.severance, 6_000_000);
  assert.equal(highOrdinary.tax.netSeverance, 5_829_500);
  const lowOrdinary = calculateSeveranceDetailed({ ...base, dailyOrdinaryWage: 50_000 });
  assert.equal(lowOrdinary.ordinaryWageApplied, false);
  assert.equal(lowOrdinary.severance, 3_000_000);
  assert.equal(lowOrdinary.tax.netSeverance, 2_964_800);
});

test("weekly pay details include effective hourly wage, monthly conversion and workplace premium", () => {
  const full = calculateWeeklyPayDetailed({ weeklyHours: 40, hourlyWage: 10_000 });
  assert.equal(full.allowance, 80_000);
  assert.equal(full.baseWeeklyPay, 400_000);
  assert.equal(full.effectiveHourlyWage, 12_000);
  assert.equal(full.weeklyTotal, 480_000);
  assert.equal(full.monthlyHours, 209);
  assert.equal(full.monthlyEstimatedPay, 2_090_000);

  const part = calculateWeeklyPayDetailed({ weeklyHours: 20, hourlyWage: 12_000 });
  assert.equal(part.allowance, 48_000);
  assert.equal(part.effectiveHourlyWage, 14_400);
  assert.ok(Math.abs(part.monthlyHours - (24 * 365) / (12 * 7)) < 1e-9);
  assert.equal(part.monthlyEstimatedPay, 1_251_429);

  const over5 = calculateWeeklyPayDetailed({ weeklyHours: 40, hourlyWage: 10_000, overtimeHours: 2, workplaceSize: "over5" });
  assert.equal(over5.multiplier, 1.5);
  assert.equal(over5.extraPay, 30_000);
  assert.equal(over5.weeklyTotal, 510_000);
  const under5 = calculateWeeklyPayDetailed({ weeklyHours: 40, hourlyWage: 10_000, overtimeHours: 2, workplaceSize: "under5" });
  assert.equal(under5.multiplier, 1);
  assert.equal(under5.extraPay, 20_000);
  const ineligible = calculateWeeklyPayDetailed({ weeklyHours: 14, hourlyWage: 10_000 });
  assert.equal(ineligible.eligible, false);
  assert.equal(ineligible.allowance, 0);
  assert.equal(ineligible.effectiveHourlyWage, 10_000);
});

test("payroll URL query parsing accepts only valid modes, integers and real dates", () => {
  const parsed = parsePayrollQuery("?mode=severance&annualLeavePay=2000000&hireDate=2024-01-01&retirementDate=2026-06-01");
  assert.deepEqual(parsed, { mode: "severance", annualLeavePay: 2_000_000, hireDate: "2024-01-01", retirementDate: "2026-06-01" });
  const invalid = parsePayrollQuery("?mode=other&annualLeavePay=-5&hireDate=2026-02-30&retirementDate=abc");
  assert.deepEqual(invalid, { mode: undefined, annualLeavePay: undefined, hireDate: undefined, retirementDate: undefined });
  assert.equal(parsePayrollQuery("?annualLeavePay=12.5").annualLeavePay, undefined);
  assert.equal(parsePayrollQuery("?mode=net").mode, "net");
});
