import { DateTime } from "luxon";

import { HOLIDAY_MAX_YEAR, HOLIDAY_MIN_YEAR, HOLIDAY_RECORDED_THROUGH } from "../work-calculator/holidayData.ts";
import { getKoreanHolidays } from "../work-calculator/koreanHolidays.ts";
import type { TimezoneEntry } from "./cities.ts";

export type TimezoneLanguage = "ko" | "en";

export interface TimezoneExtraCopy {
  durationLabel: string;
  durationOption: (minutes: number) => string;
  copyOneLine: string;
  copiedOneLine: string;
  copyOneLineEn: string;
  copiedOneLineEn: string;
  biweeklyTitle: string;
  biweeklyHelp: string;
  weekA: string;
  weekB: string;
  downloadIcs: string;
  downloadedIcs: string;
  icsFailed: string;
  weekend: string;
  holidayUnverified: string;
  reference: string;
  endDayShift: (days: number) => string;
}

export const TIMEZONE_EXTRA_COPY: Record<TimezoneLanguage, TimezoneExtraCopy> = {
  ko: {
    durationLabel: "회의 길이",
    durationOption: (minutes) => `${minutes}분`,
    copyOneLine: "한 줄 복사",
    copiedOneLine: "한 줄 회의 시각을 복사했습니다.",
    copyOneLineEn: "영문 한 줄 복사",
    copiedOneLineEn: "영문 한 줄 회의 시각을 복사했습니다.",
    biweeklyTitle: "격주 교대 추천",
    biweeklyHelp: "정규 업무시간 겹침이 없어 두 주 번갈아 부담을 나누는 방식입니다.",
    weekA: "A주",
    weekB: "B주",
    downloadIcs: "회의 .ics 다운로드",
    downloadedIcs: "회의 일정(.ics)을 내려받았습니다.",
    icsFailed: "일정 파일을 만들지 못했습니다.",
    weekend: "주말",
    holidayUnverified: "공휴일 확인 안 됨",
    reference: "기준",
    endDayShift: (days) => days > 0 ? `+${days}일` : `${days}일`,
  },
  en: {
    durationLabel: "Meeting duration",
    durationOption: (minutes) => `${minutes} min`,
    copyOneLine: "Copy one-line",
    copiedOneLine: "One-line meeting times copied.",
    copyOneLineEn: "Copy English one-line",
    copiedOneLineEn: "English one-line meeting times copied.",
    biweeklyTitle: "Biweekly rotation option",
    biweeklyHelp: "No regular-hour overlap exists, so these two weeks split the inconvenient hours.",
    weekA: "Week A",
    weekB: "Week B",
    downloadIcs: "Download .ics",
    downloadedIcs: "Meeting calendar (.ics) downloaded.",
    icsFailed: "Could not create the calendar file.",
    weekend: "Weekend",
    holidayUnverified: "Holiday unverified",
    reference: "Reference",
    endDayShift: (days) => days > 0 ? `+${days}d` : `${days}d`,
  },
};

export function calendarDayDifference(start: DateTime, end: DateTime): number {
  const startDay = Date.UTC(start.year, start.month - 1, start.day);
  const endDay = Date.UTC(end.year, end.month - 1, end.day);
  return Math.round((endDay - startDay) / 86_400_000);
}

export function midnightShiftLabel(start: DateTime, end: DateTime, language: TimezoneLanguage): string {
  const difference = calendarDayDifference(start, end);
  return difference === 0 ? "" : TIMEZONE_EXTRA_COPY[language].endDayShift(difference);
}

export function localDateLabel(local: DateTime, language: TimezoneLanguage): string {
  return local.toFormat(language === "en" ? "ccc, LLL dd, yyyy" : "yyyy. LL. dd · ccc");
}

export function timeRangeLabel(start: DateTime, end: DateTime, language: TimezoneLanguage): string {
  const shift = midnightShiftLabel(start, end, language);
  return `${start.toFormat("HH:mm")}–${end.toFormat("HH:mm")}${shift ? ` ${shift}` : ""}`;
}

export interface CityDateBadgeInfo {
  weekend: boolean;
  holidayName: string | null;
  holidayUnverified: boolean;
}

export function cityDateBadges(entry: TimezoneEntry, local: DateTime, language: TimezoneLanguage): CityDateBadgeInfo {
  const weekend = local.isValid && (local.weekday === 6 || local.weekday === 7);
  let holidayName: string | null = null;
  let holidayUnverified = false;
  if (entry.zone === "Asia/Seoul" && local.isValid) {
    const year = local.year;
    if (year < HOLIDAY_MIN_YEAR || year > HOLIDAY_RECORDED_THROUGH || year > HOLIDAY_MAX_YEAR) {
      holidayUnverified = true;
    } else {
      const isoDate = local.toISODate();
      const holiday = getKoreanHolidays(year, language).find((item) => item.date === isoDate);
      holidayName = holiday?.name ?? null;
    }
  }
  return { weekend, holidayName, holidayUnverified };
}
