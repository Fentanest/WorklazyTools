import type { TenureDuration } from "./tenureEngine.ts";

export type TenureLanguage = "ko" | "en";

const ko = {
  eyebrow: "TENURE CALCULATOR",
  title: "재직 기간 계산기",
  description: "여러 경력의 재직 기간을 겹침 없이 합산하고 인정 비율과 제외 기간을 반영합니다.",
  privacyNote: "입력한 회사명과 경력 날짜는 저장하거나 전송하지 않습니다.",
  rowsTitle: "경력 행",
  rowsDescription: "경력은 최대 20개, 행당 제외 기간은 최대 10건까지 입력할 수 있습니다.",
  addRow: "경력 추가",
  removeRow: "행 삭제",
  companyLabel: "회사명 (선택)",
  companyPlaceholder: "회사명",
  startLabel: "입사일",
  endLabel: "퇴사일",
  currentLabel: "재직 중",
  profileHireChip: "내 업무 공간 입사일 불러오기",
  recognitionLabel: "인정 비율",
  recognition100: "100%",
  recognition80: "80%",
  recognition50: "50%",
  recognitionCustom: "직접 입력",
  customPercentLabel: "직접 입력 (%)",
  exclusionsLabel: "제외 기간",
  exclusionsNote: "제외 기간은 전부 제외(0%)로 계산합니다.",
  addExclusion: "제외 기간 추가",
  removeExclusion: "제외 기간 삭제",
  exclusionStartLabel: "제외 시작일",
  exclusionEndLabel: "제외 종료일",
  rowLimit: "경력 행은 최대 20개까지 추가할 수 있습니다.",
  exclusionLimit: "제외 기간은 행당 최대 10건까지 추가할 수 있습니다.",
  optionsTitle: "계산 옵션",
  includeEndLabel: "초일·말일 포함",
  excludeEndLabel: "종료일 미포함",
  durationModeLabel: "연·월·일 환산",
  durationCalendar: "구간별 역력 합산",
  durationFixed30: "총 일수 ÷ 30 고정",
  remainderLabel: "남는 일수 처리",
  remainderExact: "그대로",
  remainderRoundUp15: "15일 이상 1개월 올림",
  remainderFloor: "버림",
  summaryTitle: "합산 재직 기간",
  summaryEmpty: "유효한 경력 행이 없습니다.",
  yearUnit: "년",
  monthUnit: "개월",
  dayUnit: "일",
  recognizedDaysLabel: "총 인정 일수",
  calendarUnionDaysLabel: "달력 합집합 일수",
  overlapTitle: "중복 경력 기간",
  clampedNotice: "경력 기간 밖 제외 기간은 겹치는 부분만 반영했습니다. ({count}건)",
  severanceScopeNote: "법정 퇴직금은 한 사업장의 계속근로기간 기준입니다.",
  rowResultTitle: "행별 결과",
  copyRowShortKo: "행 국문 단축 복사",
  copyRowShortEn: "행 영문 단축 복사",
  timelineTitle: "경력 타임라인",
  timelineEmployment: "재직",
  timelineGap: "공백",
  timelineOverlap: "겹침",
  timelineExclusion: "제외",
  timelineAriaLabel: "경력 타임라인: 재직 {employment}일, 공백 {gap}일, 겹침 {overlap}일, 제외 {exclusion}일",
  badgeOneYear: "이 회사 재직 1년 이상",
  calendarDaysLabel: "달력 일수",
  rowRecognizedDaysLabel: "인정 일수",
  payrollButton: "퇴직금 계산기",
  workButton: "연차 계산기",
  copyTitle: "복사",
  copyKo: "국문 이력서 형식 복사",
  copyEn: "영문 Resume 형식 복사",
  copyTsv: "TSV 복사",
  copied: "복사했습니다.",
  copyFailed: "복사하지 못했습니다.",
  handoffFailed: "이동하지 못했습니다. 다시 시도해 주세요.",
  errorInvalidDate: "날짜를 입력하거나 올바른 날짜를 선택해 주세요.",
  errorOutOfRange: "1950-01-01 ~ 2099-12-31 범위의 날짜를 입력해 주세요.",
  errorEndBeforeStart: "종료일은 시작일보다 앞설 수 없습니다.",
  errorInvalidRecognition: "인정 비율은 0~100 사이여야 합니다.",
  errorTooManyExclusions: "제외 기간은 행당 최대 10건까지 입력할 수 있습니다.",
  errorInvalidExclusionDate: "제외 기간 날짜를 확인해 주세요.",
} as const;

export type TenureCopy = { readonly [K in keyof typeof ko]: string };

const en: TenureCopy = {
  eyebrow: "TENURE CALCULATOR",
  title: "Tenure Calculator",
  description: "Total tenure across career periods without double counting, applying recognition rates and excluded periods.",
  privacyNote: "Company names and career dates are never saved or sent.",
  rowsTitle: "Career rows",
  rowsDescription: "Add up to 20 career rows and up to 10 excluded periods per row.",
  addRow: "Add career",
  removeRow: "Remove row",
  companyLabel: "Company (optional)",
  companyPlaceholder: "Company name",
  startLabel: "Start date",
  endLabel: "End date",
  currentLabel: "Currently employed",
  profileHireChip: "Load my workspace hire date",
  recognitionLabel: "Recognition",
  recognition100: "100%",
  recognition80: "80%",
  recognition50: "50%",
  recognitionCustom: "Custom",
  customPercentLabel: "Custom (%)",
  exclusionsLabel: "Excluded periods",
  exclusionsNote: "Excluded periods count as 0%.",
  addExclusion: "Add exclusion",
  removeExclusion: "Remove exclusion",
  exclusionStartLabel: "Exclusion start",
  exclusionEndLabel: "Exclusion end",
  rowLimit: "You can add up to 20 career rows.",
  exclusionLimit: "You can add up to 10 excluded periods per row.",
  optionsTitle: "Calculation options",
  includeEndLabel: "Include start and end dates",
  excludeEndLabel: "Exclude end date",
  durationModeLabel: "Year/month/day conversion",
  durationCalendar: "Calendar intervals",
  durationFixed30: "Fixed 30-day months",
  remainderLabel: "Remaining days",
  remainderExact: "Exact",
  remainderRoundUp15: "Round up at 15 days",
  remainderFloor: "Drop",
  summaryTitle: "Total tenure",
  summaryEmpty: "No valid career rows.",
  yearUnit: "y",
  monthUnit: "m",
  dayUnit: "d",
  recognizedDaysLabel: "Total recognized days",
  calendarUnionDaysLabel: "Calendar union days",
  overlapTitle: "Overlapping career periods",
  clampedNotice: "Excluded periods outside a career row were applied only where they overlap. ({count})",
  severanceScopeNote: "Statutory severance pay is based on continuous service at a single employer.",
  rowResultTitle: "Row results",
  copyRowShortKo: "Copy row short (Korean)",
  copyRowShortEn: "Copy row short (English)",
  timelineTitle: "Career timeline",
  timelineEmployment: "Employed",
  timelineGap: "Gap",
  timelineOverlap: "Overlap",
  timelineExclusion: "Excluded",
  timelineAriaLabel: "Career timeline: {employment} days employed, {gap} days gap, {overlap} days overlap, {exclusion} days excluded",
  badgeOneYear: "1+ year at this employer",
  calendarDaysLabel: "Calendar days",
  rowRecognizedDaysLabel: "Recognized days",
  payrollButton: "Severance calculator",
  workButton: "Leave calculator",
  copyTitle: "Copy",
  copyKo: "Copy Korean resume format",
  copyEn: "Copy English resume format",
  copyTsv: "Copy TSV",
  copied: "Copied.",
  copyFailed: "Could not copy.",
  handoffFailed: "Could not open the next tool. Please try again.",
  errorInvalidDate: "Enter a valid date.",
  errorOutOfRange: "Enter a date between 1950-01-01 and 2099-12-31.",
  errorEndBeforeStart: "The end date cannot be before the start date.",
  errorInvalidRecognition: "Recognition must be between 0 and 100.",
  errorTooManyExclusions: "You can enter up to 10 excluded periods per row.",
  errorInvalidExclusionDate: "Check the excluded period dates.",
};

export function tenureText(language: TenureLanguage): TenureCopy {
  return language === "en" ? en : ko;
}

function formatNumber(value: number, language: TenureLanguage, maximumFractionDigits = 4): string {
  return new Intl.NumberFormat(language === "en" ? "en-US" : "ko-KR", { maximumFractionDigits }).format(value);
}

export function formatTenureDuration(duration: TenureDuration, language: TenureLanguage): string {
  const copy = tenureText(language);
  return `${formatNumber(duration.years, language)}${copy.yearUnit} ${formatNumber(duration.months, language)}${copy.monthUnit} ${formatNumber(duration.days, language)}${copy.dayUnit}`;
}

export interface TenureCopyRow {
  company: string;
  start: string;
  end: string;
  current?: boolean;
  recognitionPercent: number;
  calendarDays: number;
  recognizedDays: number;
  qualifiesOneYearAtCompany: boolean;
}

export interface TenureCopySummary {
  duration: TenureDuration;
  recognizedDays: number;
  calendarUnionDays: number;
}

function displayCompany(company: string, language: TenureLanguage): string {
  const trimmed = company.trim();
  if (trimmed) return trimmed;
  return language === "en" ? "(Company not entered)" : "(회사명 미입력)";
}

export function formatTenureResumeKo(rows: readonly TenureCopyRow[], summary: TenureCopySummary): string {
  const lines = [
    "국문 이력서 — 경력 사항",
    `총 재직 기간: ${formatTenureDuration(summary.duration, "ko")} (인정 ${formatNumber(summary.recognizedDays, "ko")}일 / 달력 ${formatNumber(summary.calendarUnionDays, "ko")}일)`,
    "",
  ];
  rows.forEach((row, index) => {
    lines.push(`${index + 1}. ${displayCompany(row.company, "ko")}`);
    lines.push(`   재직 기간: ${row.start} ~ ${row.end}`);
    lines.push(`   인정 비율: ${formatNumber(row.recognitionPercent, "ko", 2)}%`);
    if (index < rows.length - 1) lines.push("");
  });
  return lines.join("\n");
}

export function formatTenureResumeEn(rows: readonly TenureCopyRow[], summary: TenureCopySummary): string {
  const lines = [
    "Resume - Work Experience",
    `Total tenure: ${formatTenureDuration(summary.duration, "en")} (recognized ${formatNumber(summary.recognizedDays, "en")} days / calendar ${formatNumber(summary.calendarUnionDays, "en")} days)`,
    "",
  ];
  rows.forEach((row, index) => {
    lines.push(`${index + 1}. ${displayCompany(row.company, "en")}`);
    lines.push(`   Period: ${row.start} - ${row.end}`);
    lines.push(`   Recognition: ${formatNumber(row.recognitionPercent, "en", 2)}%`);
    if (index < rows.length - 1) lines.push("");
  });
  return lines.join("\n");
}

export function formatTenureTsv(rows: readonly TenureCopyRow[], language: TenureLanguage): string {
  const header = language === "en"
    ? ["Company", "Start", "End", "Recognition (%)", "Calendar days", "Recognized days", "1+ year"]
    : ["회사명", "입사일", "퇴사일", "인정 비율 (%)", "달력 일수", "인정 일수", "1년 이상"];
  const lines = [header.join("\t")];
  for (const row of rows) {
    lines.push([
      displayCompany(row.company, language),
      row.start,
      row.end,
      formatNumber(row.recognitionPercent, language, 2),
      formatNumber(row.calendarDays, language),
      formatNumber(row.recognizedDays, language),
      row.qualifiesOneYearAtCompany ? (language === "en" ? "Yes" : "예") : (language === "en" ? "No" : "아니오"),
    ].join("\t"));
  }
  return lines.join("\n");
}

const MONTH_NAMES_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

function shortDurationMonths(start: string, end: string): { years: number; months: number } {
  const [startYear, startMonth] = start.split("-").map(Number);
  const [endYear, endMonth] = end.split("-").map(Number);
  const total = Math.max(1, (endYear - startYear) * 12 + (endMonth - startMonth) + 1);
  return { years: Math.floor(total / 12), months: total % 12 };
}

function koMonthLabel(iso: string): string {
  return `${iso.slice(0, 4)}.${iso.slice(5, 7)}`;
}

function enMonthLabel(iso: string): string {
  return `${MONTH_NAMES_EN[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
}

export function formatTenureRowShortKo(row: TenureCopyRow): string {
  const { years, months } = shortDurationMonths(row.start, row.end);
  const duration = [years ? `${years}년` : "", months ? `${months}개월` : ""].filter(Boolean).join(" ");
  const range = `${koMonthLabel(row.start)} ~ ${row.current ? "재직 중" : koMonthLabel(row.end)}`;
  const short = `${range} (${duration})`;
  const company = row.company.trim();
  return company ? `${company} · ${short}` : short;
}

export function formatTenureRowShortEn(row: TenureCopyRow): string {
  const { years, months } = shortDurationMonths(row.start, row.end);
  const duration = [
    years ? `${years} ${years === 1 ? "yr" : "yrs"}` : "",
    months ? `${months} ${months === 1 ? "mo" : "mos"}` : "",
  ].filter(Boolean).join(" ");
  const range = `${enMonthLabel(row.start)} – ${row.current ? "Present" : enMonthLabel(row.end)}`;
  const short = `${range} (${duration})`;
  const company = row.company.trim();
  return company ? `${company} · ${short}` : short;
}

export function buildTenurePayrollHandoffData(row: { start: string; end: string; company?: string }): {
  mode: "severance";
  hireDate: string;
  retirementDate: string;
} {
  return { mode: "severance", hireDate: row.start, retirementDate: row.end };
}

export function buildTenureWorkHandoffData(row: { start: string; end: string; company?: string }): {
  mode: "leave";
  hireDate: string;
  asOfDate: string;
} {
  return { mode: "leave", hireDate: row.start, asOfDate: row.end };
}
