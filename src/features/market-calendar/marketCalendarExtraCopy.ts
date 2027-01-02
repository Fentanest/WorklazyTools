export interface MarketCalendarExtraCopy {
  viewToggleLabel: string;
  monthlyView: string;
  annualView: string;
  summaryNext: string;
  summaryUpcoming: string;
  summaryEmpty: string;
  summaryUnverified: string;
  dateColumn: string;
  statusColumn: string;
  detailColumn: string;
  koreaSessionColumn: string;
  noSessions: string;
  kstChange: string;
  icsDownload: string;
  icsDescription: string;
  icsNotice: string;
  icsDisabledHeld: string;
  icsDisabledStale: string;
  icsDisabledPending: string;
  yearNavLabel: string;
  yearFallbackNotice: string;
  hoursChangedShort: string;
  hoursChangedAria: string;
  legendLabel: string;
  legendOpen: string;
  legendHoursChanged: string;
  legendClosed: string;
  legendUnknown: string;
}

const ko: MarketCalendarExtraCopy = {
  viewToggleLabel: "달력 보기 방식",
  monthlyView: "월간 달력",
  annualView: "연간 휴장·조기폐장 표",
  summaryNext: "다음 휴장·조기폐장",
  summaryUpcoming: "다가오는 휴장·조기폐장",
  summaryEmpty: "예정된 휴장·조기폐장 일정이 없습니다.",
  summaryUnverified: "확인이 필요해 예정 일정을 표시하지 않습니다.",
  dateColumn: "날짜",
  statusColumn: "상태",
  detailColumn: "사유",
  koreaSessionColumn: "한국 시간 세션",
  noSessions: "—",
  kstChange: "한국 시간 시작 시각 변경: {{date}}부터 {{from}} → {{to}}",
  icsDownload: "달력(.ics) 내려받기",
  icsDescription: "내려받은 시점의 사본이며 임시 휴장은 자동 반영되지 않습니다. 확정된 휴장·조기폐장 일정만 포함합니다.",
  icsNotice: "내려받은 시점의 사본이며 임시 휴장은 자동 반영되지 않습니다",
  icsDisabledHeld: "이 거래소의 일정은 아직 확정되지 않아 .ics를 내려받을 수 없어요.",
  icsDisabledStale: "최신 확인이 필요한 일정이라 .ics를 내려받을 수 없어요.",
  icsDisabledPending: "공개된 일정 범위가 없어 .ics를 내려받을 수 없어요.",
  yearNavLabel: "연도 이동",
  yearFallbackNotice: "요청한 {{requested}}년 일정은 공개 범위에 없어 가장 가까운 {{resolved}}년 달력을 표시합니다.",
  hoursChangedShort: "시간변동",
  hoursChangedAria: "개장 (거래 시간 변동)",
  legendLabel: "달력 색상 안내",
  legendOpen: "개장",
  legendHoursChanged: "시간 변동 (조기폐장·늦은 개장)",
  legendClosed: "휴장",
  legendUnknown: "미정",
};

const en: MarketCalendarExtraCopy = {
  viewToggleLabel: "Calendar view",
  monthlyView: "Monthly calendar",
  annualView: "Annual closures and early closes",
  summaryNext: "Next closure or early close",
  summaryUpcoming: "Upcoming closures and early closes",
  summaryEmpty: "No scheduled closures or early closes.",
  summaryUnverified: "Upcoming events are hidden until the schedule is verified.",
  dateColumn: "Date",
  statusColumn: "Status",
  detailColumn: "Reason",
  koreaSessionColumn: "Korea time session",
  noSessions: "—",
  kstChange: "Korea-time session start changes from {{date}}: {{from}} → {{to}}",
  icsDownload: "Download calendar (.ics)",
  icsDescription: "Snapshot at download time; ad-hoc market closures are not updated automatically. Includes confirmed closures and early closes only.",
  icsNotice: "Snapshot at download time; ad-hoc market closures are not updated automatically.",
  icsDisabledHeld: "This exchange schedule is not confirmed yet, so the .ics file cannot be downloaded.",
  icsDisabledStale: "This schedule needs a fresh check, so the .ics file cannot be downloaded.",
  icsDisabledPending: "No published calendar scope is available, so the .ics file cannot be downloaded.",
  yearNavLabel: "Change year",
  yearFallbackNotice: "The {{requested}} schedule is outside the published range; showing the nearest available year ({{resolved}}).",
  hoursChangedShort: "Modified",
  hoursChangedAria: "Open (modified hours)",
  legendLabel: "Calendar color legend",
  legendOpen: "Open",
  legendHoursChanged: "Modified hours (early close / late open)",
  legendClosed: "Closed",
  legendUnknown: "Pending",
};

export function marketCalendarExtraCopy(language: string): MarketCalendarExtraCopy {
  return language.startsWith("ko") ? ko : en;
}

export function marketCalendarSummaryEmptyCopy(
  language: string,
  scope: { included: boolean; validity: string } | undefined,
): string {
  const copy = marketCalendarExtraCopy(language);
  return scope?.included && scope.validity === "valid" ? copy.summaryEmpty : copy.summaryUnverified;
}

export function formatExtraCopy(template: string, values: Record<string, string | number>): string {
  return Object.entries(values).reduce((result, [key, value]) => result.replaceAll(`{{${key}}}`, String(value)), template);
}
