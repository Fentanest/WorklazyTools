import {
  type FindingInput,
  bi,
  buildContextSnippet,
  createFinding,
  isKoreanDocument,
  makePatchSuggestion,
  ruleTogglesFor,
  scanLongText,
  sentenceAround,
} from "./koreanTextUtils.ts";
import { getKoreanHolidays } from "../../work-calculator/koreanHolidays.ts";
import {
  HOLIDAY_CHECKED_AT,
  HOLIDAY_MAX_YEAR,
  HOLIDAY_MIN_YEAR,
  HOLIDAY_RECORDED_THROUGH,
} from "../../work-calculator/holidayData.ts";
import { dateOrdinal, isoFromOrdinal, seoulToday, weekday } from "../../work-calculator/workDate.ts";
import { calculateBusinessDays } from "../../work-calculator/workCalculator.ts";
import type {
  LocalizedText,
  PreflightDocument,
  PreflightFinding,
  PreflightLanguage,
  PreflightOptions,
  PreflightSegment,
} from "../types.ts";
import type { PreflightFinding as Finding } from "../types.ts";

const MONTH_NAMES: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11,
  dec: 12, december: 12,
};

const MONTH_ALT = "Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?";
const WEEKDAY_ALT = "Sun(?:day)?|Mon(?:day)?|Tue(?:sday)?|Wed(?:nesday)?|Thu(?:rsday)?|Fri(?:day)?|Sat(?:urday)?";
const DATE_RE = new RegExp(
  `(?<![A-Za-z0-9._])(?:` +
  `(?:(?:'(\\d{2})|(\\d{4}))\\s*[.\\-/]\\s*(\\d{1,2})\\s*[.\\-/]\\s*(\\d{1,2})\\s*[.\\-]?)|` +
  `(?:(\\d{4})년\\s*(\\d{1,2})월\\s*(\\d{1,2})일?)|` +
  `(?:(\\d{1,2})월\\s*(\\d{1,2})일)|` +
  `(?:(?:${MONTH_ALT})\\.?\\s+(\\d{1,2})(?:,?\\s+)(?:(\\d{4}))?)|` +
  `(?:(\\d{1,2})\\s+(?:${MONTH_ALT})\\.?(?:,?\\s+(\\d{4}))?)|` +
  `(?:(\\d{1,2})\\s*\\.\\s*(\\d{1,2})\\s*\\.?(?![\\d.]))` +
  `)(?![\\d])`,
  "giu",
);

const WEEKDAY_SUFFIX_RE = new RegExp(
  `^\\s*[\\(（]\\s*(일요일|월요일|화요일|수요일|목요일|금요일|토요일|일|월|화|수|목|금|토|${WEEKDAY_ALT})\\s*[\\)）]`,
  "iu",
);
const WEEKDAY_PREFIX_RE = new RegExp(
  `(?:^|[\\s,(（])(일요일|월요일|화요일|수요일|목요일|금요일|토요일|일|월|화|수|목|금|토|${WEEKDAY_ALT})\\s*,?\\s*$`,
  "iu",
);
const WEEKDAY_INDEX: Record<string, number> = {
  sun: 0, sunday: 0, 일: 0, 일요일: 0,
  mon: 1, monday: 1, 월: 1, 월요일: 1,
  tue: 2, tuesday: 2, 화: 2, 화요일: 2,
  wed: 3, wednesday: 3, 수: 3, 수요일: 3,
  thu: 4, thursday: 4, 목: 4, 목요일: 4,
  fri: 5, friday: 5, 금: 5, 금요일: 5,
  sat: 6, saturday: 6, 토: 6, 토요일: 6,
};

const SCHEDULE_MARKER_RE = /예정|계획|까지|개최|제출\s*기한|마감|(?<![A-Za-z])due(?![A-Za-z])|(?<![A-Za-z])by(?![A-Za-z])|deadline|scheduled/iu;
const SCHEDULE_CONTEXT_RE = /일시|기한|마감|회의|개최|제출|납기|실시|시행|발송|접수|\d{1,2}:\d{2}/u;
const DATE_SLOT_RE = /시행일|작성일|보고일|기준일|(?<![A-Za-z])Date(?![A-Za-z])/u;
const RELATIVE_YEAR_RE = new RegExp(
  `(?<![가-힣A-Za-z])(금년|올해|작년|전년|내년|명년|후년|this\\s+year|last\\s+year|next\\s+year)\\s*(?:\\((\\d{4})\\)|(\\d{4})년)`,
  "giu",
);
const DOC_NUMBER_RE = /([가-힣A-Za-z]{1,12})-(\d{4})-(\d{2,8})(?![0-9])/gu;

export interface DateMention {
  start: number;
  end: number;
  raw: string;
  month: number;
  day: number;
  year?: number;
  hasYear: boolean;
  iso?: string;
  style: "dot" | "dash" | "slash" | "korean" | "english" | "yearless-dot";
  weekday?: { index: number; start: number; end: number; raw: string };
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function validCalendar(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  return probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day;
}

function weekdayFromToken(token: string): number | undefined {
  return WEEKDAY_INDEX[token.toLowerCase()];
}

function weekdayLabel(index: number, language: PreflightLanguage): string {
  const ko = ["일", "월", "화", "수", "목", "금", "토"];
  const en = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  return language === "en" ? en[index] : ko[index];
}

function weekdayReplacement(raw: string, index: number): string {
  const koShort = ["일", "월", "화", "수", "목", "금", "토"][index];
  const enShort = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][index];
  const enFull = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][index];
  if (new Set(["일요일", "월요일", "화요일", "수요일", "목요일", "금요일", "토요일"]).has(raw)) return `${koShort}요일`;
  if (new Set(["일", "월", "화", "수", "목", "금", "토"]).has(raw)) return koShort;
  const enFullNames = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  if (enFullNames.includes(raw.toLowerCase())) return enFull;
  return enShort;
}

function nearestYear(month: number, day: number, refDate: string): number | undefined {
  const refOrdinal = dateOrdinal(refDate);
  const refYear = Number(refDate.slice(0, 4));
  let best: number | undefined;
  let distance = Infinity;
  for (const year of [refYear - 1, refYear, refYear + 1]) {
    if (!validCalendar(year, month, day)) continue;
    const ord = dateOrdinal(`${year}-${pad(month)}-${pad(day)}`);
    const delta = Math.abs(ord - refOrdinal);
    if (delta < distance) {
      distance = delta;
      best = year;
    }
  }
  return distance <= 183 ? best : undefined;
}

export function extractDateMentions(text: string, referenceDate: string): DateMention[] {
  const results: DateMention[] = [];
  scanLongText(text, (part, offset) => {
    DATE_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = DATE_RE.exec(part)) !== null) {
      let year: number | undefined;
      let month = 0;
      let day = 0;
      let style: DateMention["style"] = "dot";
      if (match[1] || match[2]) {
        year = match[1] ? 2000 + Number(match[1]) : Number(match[2]);
        month = Number(match[3]);
        day = Number(match[4]);
        style = match[0].includes("/") ? "slash" : match[0].includes("-") ? "dash" : "dot";
      } else if (match[5]) {
        year = Number(match[5]);
        month = Number(match[6]);
        day = Number(match[7]);
        style = "korean";
      } else if (match[8]) {
        month = Number(match[8]);
        day = Number(match[9]);
        style = "korean";
      } else if (match[10]) {
        month = MONTH_NAMES[match[0].trim().split(/[\s.]+/u)[0].toLowerCase()] ?? 0;
        day = Number(match[10]);
        year = match[11] ? Number(match[11]) : undefined;
        style = "english";
      } else if (match[12]) {
        month = MONTH_NAMES[match[0].split(/[\s,]+/u)[1]?.toLowerCase() ?? ""] ?? 0;
        day = Number(match[12]);
        year = match[13] ? Number(match[13]) : undefined;
        style = "english";
      } else if (match[14]) {
        month = Number(match[14]);
        day = Number(match[15]);
        style = "yearless-dot";
      }
      if (!month || !day || month > 12 || day > 31) continue;
      const start = offset + match.index;
      const end = start + match[0].length;
      const resolvedYear = year ?? nearestYear(month, day, referenceDate);
      const iso = resolvedYear !== undefined && validCalendar(resolvedYear, month, day)
        ? `${resolvedYear}-${pad(month)}-${pad(day)}`
        : undefined;
      let weekday: DateMention["weekday"];
      const after = part.slice(match.index + match[0].length);
      const suffix = WEEKDAY_SUFFIX_RE.exec(after);
      if (suffix) {
        const index = weekdayFromToken(suffix[1]);
        if (index !== undefined) {
          const s = end + suffix[0].indexOf(suffix[1]);
          weekday = { index, start: s, end: s + suffix[1].length, raw: suffix[1] };
        }
      } else {
        const before = part.slice(Math.max(0, match.index - 20), match.index);
        const prefix = WEEKDAY_PREFIX_RE.exec(before);
        if (prefix) {
          const index = weekdayFromToken(prefix[1]);
          if (index !== undefined) {
            const s = offset + Math.max(0, match.index - 20) + prefix.index + prefix[0].indexOf(prefix[1]);
            weekday = { index, start: s, end: s + prefix[1].length, raw: prefix[1] };
          }
        }
      }
      results.push({
        start, end, raw: match[0], month, day,
        year: resolvedYear, hasYear: year !== undefined, iso, style, weekday,
      });
    }
  });
  return results.sort((a, b) => a.start - b.start);
}

export function buildHolidayNotice(language: PreflightLanguage): LocalizedText {
  return language === "en"
    ? {
        ko: `공휴일 자료: ${HOLIDAY_CHECKED_AT} 확인 · ${HOLIDAY_RECORDED_THROUGH}년까지 반영`,
        en: `Holiday data: checked ${HOLIDAY_CHECKED_AT} · recorded through ${HOLIDAY_RECORDED_THROUGH}`,
      }
    : {
        ko: `공휴일 자료: ${HOLIDAY_CHECKED_AT} 확인 · ${HOLIDAY_RECORDED_THROUGH}년까지 반영 (${HOLIDAY_MIN_YEAR}~${HOLIDAY_MAX_YEAR})`,
        en: `Holiday data: checked ${HOLIDAY_CHECKED_AT} · recorded through ${HOLIDAY_RECORDED_THROUGH} (${HOLIDAY_MIN_YEAR}-${HOLIDAY_MAX_YEAR})`,
      };
}

function holidayName(iso: string, language: PreflightLanguage, companyHolidays: readonly string[]): string | undefined {
  if (companyHolidays.includes(iso)) return language === "en" ? "Company holiday" : "회사 휴일";
  const year = Number(iso.slice(0, 4));
  if (year < HOLIDAY_MIN_YEAR || year > HOLIDAY_MAX_YEAR) return undefined;
  return getKoreanHolidays(year, language === "en" ? "en" : "ko").find(item => item.date === iso)?.name;
}

function diagnosticForPriorYear(iso: string | undefined, expectedWeekday: number, language: PreflightLanguage): LocalizedText | undefined {
  if (!iso) return undefined;
  const year = Number(iso.slice(0, 4));
  const priorIso = `${year - 1}-${iso.slice(5)}`;
  if (!validCalendar(year - 1, Number(iso.slice(5, 7)), Number(iso.slice(8, 10)))) return undefined;
  if (weekday(dateOrdinal(priorIso)) !== expectedWeekday) return undefined;
  return {
    ko: `작년(${year - 1}년) 달력의 요일입니다`,
    en: `Matches ${year - 1}'s calendar weekday`,
  };
}

export function auditDates(document: PreflightDocument, options: PreflightOptions): Finding[] {
  const findings: Finding[] = [];
  let seq = 0;
  const language = options.language;
  const referenceDate = options.referenceDate ?? seoulToday();
  const refYear = Number(referenceDate.slice(0, 4));
  const refOrdinal = dateOrdinal(referenceDate);
  const toggles = ruleTogglesFor(options);
  const pastDatesEnabled = !toggles.isDisabled("checkPastDates");
  const holidayEnabled = !toggles.isDisabled("checkKoreanHolidays");
  const profile = options.profile;
  const koreanDoc = isKoreanDocument(document);
  const dateSegments = document.segments.filter(segment => segment.zone !== "preview-cache" && segment.zone !== "field-instruction");
  const styleCounts = new Map<string, { count: number; example: string }>();
  const seenD5 = new Set<string>();
  let documentEffectiveYear: number | undefined;
  for (const segment of dateSegments) {
    if (!DATE_SLOT_RE.test(segment.text)) continue;
    const yearMention = extractDateMentions(segment.text, referenceDate)
      .find(item => item.year !== undefined && DATE_SLOT_RE.test(sentenceAround(segment.text, item.start).text));
    if (yearMention?.year !== undefined) {
      documentEffectiveYear = yearMention.year;
      break;
    }
  }

  const push = (input: FindingInput) => findings.push(createFinding(input, seq++));

  for (const segment of dateSegments) {
    const mentions = extractDateMentions(segment.text, referenceDate);
    for (const mention of mentions) {
      const effectiveYear = mention.hasYear ? mention.year : mention.year;
      const valid = effectiveYear !== undefined && validCalendar(effectiveYear, mention.month, mention.day);
      const snippet = buildContextSnippet(segment.text, mention.start, mention.end);
      const sentence = sentenceAround(segment.text, mention.start);
      const location = segment.location;

      if (!valid) {
        const foundYear = effectiveYear ?? refYear;
        if (!validCalendar(foundYear, mention.month, mention.day)) {
          push({
            ruleId: "D1",
            category: "date",
            severity: "critical",
            title: bi("없는 날짜", "Impossible date"),
            message: bi(
              `달력에 없는 날짜입니다: ${mention.raw.trim()}`,
              `Date does not exist in the calendar: ${mention.raw.trim()}`,
            ),
            recommendation: bi("날짜를 확인해 고치세요", "Check and correct the date"),
            location, zone: segment.zone, matchedValue: mention.raw.trim(), snippet,
            patch: makePatchSuggestion(segment, mention.start, mention.end, mention.raw.trim(), "FX1", false),
          });
          continue;
        }
      }

      if (mention.weekday && mention.iso) {
        const actual = weekday(dateOrdinal(mention.iso));
        if (actual !== mention.weekday.index) {
          const correct = weekdayLabel(actual, language);
          const prior = diagnosticForPriorYear(mention.iso, mention.weekday.index, language);
          const diagnostic = prior ? (language === "en" ? ` ${prior.en}` : ` ${prior.ko}`) : "";
          const ruleId = mention.hasYear ? "D2" : "D3";
          push({
            ruleId,
            category: "date",
            severity: "critical",
            title: bi(mention.hasYear ? "연도 있는 날짜-요일 불일치" : "연도 없는 날짜-요일 불일치",
              mention.hasYear ? "Weekday mismatch with year" : "Weekday mismatch without year"),
            message: bi(
              `${mention.raw.trim()}(${mention.weekday.raw})의 요일이 실제 요일(${correct})과 다릅니다.${diagnostic}`,
              `${mention.raw.trim()}(${mention.weekday.raw}) does not match the actual weekday (${correct}).${diagnostic}`,
            ),
            recommendation: bi(
              `요일을 (${correct})로 고치거나 날짜를 확인하세요`,
              `Change the weekday to (${correct}) or check the date`,
            ),
            location, zone: segment.zone, matchedValue: mention.raw.trim(), snippet,
            patch: makePatchSuggestion(segment, mention.weekday.start, mention.weekday.end,
              weekdayReplacement(mention.weekday.raw, actual), "FX2", false),
            meta: { mismatch: true },
          });
        }
      }

      if (pastDatesEnabled && mention.iso && mention.iso < referenceDate && SCHEDULE_MARKER_RE.test(sentence.text)) {
        push({
          ruleId: "D6",
          category: "date",
          severity: "warning",
          title: bi("지난 날짜에 예정·마감 표지", "Past date marked as upcoming or due"),
          message: bi(
            `${mention.raw.trim()}은 기준일(${referenceDate})보다 지난 날짜인데 예정·마감 문맥입니다`,
            `${mention.raw.trim()} is before the reference date (${referenceDate}) but appears in a due or upcoming context`,
          ),
          recommendation: bi("날짜가 지났는지 확인하세요", "Check whether this date has passed"),
          location, zone: segment.zone, matchedValue: mention.raw.trim(), snippet,
        });
      }

      if (pastDatesEnabled && mention.year !== undefined && mention.year < refYear &&
        (segment.zone === "header" || segment.zone === "footer" || DATE_SLOT_RE.test(sentence.text))) {
        push({
          ruleId: "D7",
          category: "date",
          severity: "warning",
          title: bi("머리말·날짜 자리의 과거 연도", "Past year in header or date slot"),
          message: bi(
            `날짜 자리에 기준 연도(${refYear})보다 과거인 ${mention.year}년이 적혀 있습니다`,
            `A date slot shows ${mention.year}, earlier than the reference year (${refYear})`,
          ),
          recommendation: bi("해당 연도를 갱신해야 하는지 확인하세요", "Check whether the year should be updated"),
          location, zone: segment.zone, matchedValue: mention.raw.trim(), snippet,
        });
      }

      if (holidayEnabled && koreanDoc && mention.iso &&
        SCHEDULE_CONTEXT_RE.test(sentence.text)) {
        const dayOfWeek = weekday(dateOrdinal(mention.iso));
        const holiday = holidayName(mention.iso, language, profile?.companyHolidays ?? []);
        if (dayOfWeek === 0 || dayOfWeek === 6 || holiday) {
          const reason = holiday ?? (dayOfWeek === 0 ? (language === "en" ? "Sunday" : "일요일") : language === "en" ? "Saturday" : "토요일");
          push({
            ruleId: "D9",
            category: "date",
            severity: "warning",
            title: bi("일정이 주말·공휴일", "Schedule falls on a weekend or holiday"),
            message: bi(
              `일정 ${mention.raw.trim()}은 ${reason}입니다 (공휴일 자료 ${HOLIDAY_CHECKED_AT} 확인 · ${HOLIDAY_RECORDED_THROUGH}년까지)`,
              `Schedule ${mention.raw.trim()} falls on ${reason} (holiday data checked ${HOLIDAY_CHECKED_AT}, through ${HOLIDAY_RECORDED_THROUGH})`,
            ),
            recommendation: bi("일정을 조정하거나 의도된 것인지 확인하세요", "Confirm or adjust the schedule"),
            location, zone: segment.zone, matchedValue: mention.raw.trim(), snippet,
          });
        }
      }

      if (pastDatesEnabled && mention.year !== undefined && mention.year < refYear &&
        !SCHEDULE_MARKER_RE.test(sentence.text) &&
        (segment.zone === "body" || segment.zone === "table-cell")) {
        push({
          ruleId: "D11",
          category: "date",
          severity: "info",
          title: bi("본문의 과거 연도", "Past year in body"),
          message: bi(`본문에 ${mention.year}년이 언급되었습니다`, `Body mentions the year ${mention.year}`),
          recommendation: bi("인용·실적 문맥이면 그대로 두세요", "Keep as is when citing past results"),
          location, zone: segment.zone, matchedValue: String(mention.year), snippet,
        });
      }

      if (pastDatesEnabled && mention.year !== undefined && Math.abs(mention.year - refYear) > 10 &&
        mention.year >= 1900 && mention.year <= 2999) {
        push({
          ruleId: "D13",
          category: "date",
          severity: "warning",
          title: bi("기준일과 먼 연도", "Year far from reference date"),
          message: bi(`${mention.year}년은 기준 연도(${refYear})와 10년 이상 차이가 납니다`,
            `${mention.year} is more than 10 years from the reference year (${refYear})`),
          recommendation: bi("오타인지 확인하세요", "Check for a typo"),
          location, zone: segment.zone, matchedValue: String(mention.year), snippet,
        });
      }

      const styleBucket = styleCounts.get(mention.style) ?? { count: 0, example: mention.raw.trim() };
      styleBucket.count += 1;
      styleCounts.set(mention.style, styleBucket);
    }

    for (let i = 0; i < mentions.length - 1; i++) {
      const first = mentions[i];
      const second = mentions[i + 1];
      const between = segment.text.slice(first.end, second.start);
      if (!/^\s*(?:~|～|–|—|부터|至)\s*$/u.test(between)) continue;
      const sameMonthScope = first.hasYear && second.hasYear || (!first.hasYear && !second.hasYear && first.month === second.month);
      if (!sameMonthScope || !first.iso || !second.iso) continue;
      const firstOrdinal = dateOrdinal(first.iso);
      const secondOrdinal = dateOrdinal(second.iso);
      if (secondOrdinal < firstOrdinal) {
        push({
          ruleId: "D4",
          category: "date",
          severity: "critical",
          title: bi("역전 기간", "Reversed date range"),
          message: bi(`기간의 끝(${second.raw.trim()})이 시작(${first.raw.trim()})보다 이릅니다`,
            `Range end (${second.raw.trim()}) precedes start (${first.raw.trim()})`),
          recommendation: bi("시작일과 종료일을 확인하세요", "Check the start and end dates"),
          location: segment.location, zone: segment.zone,
          matchedValue: `${first.raw.trim()} ~ ${second.raw.trim()}`,
          snippet: buildContextSnippet(segment.text, first.start, second.end),
        });
      }
      if (pastDatesEnabled) {
        const dayClaim = /^\s*\(\s*(\d{1,3})\s*(?:일간|일|days?)\s*\)/iu.exec(segment.text.slice(second.end));
        if (dayClaim) {
          const claimed = Number(dayClaim[1]);
          const calendarDays = secondOrdinal - firstOrdinal + 1;
          let businessDays: number | undefined;
          if (first.iso >= "2000-01-01" && second.iso <= "2050-12-31") {
            businessDays = calculateBusinessDays(first.iso, second.iso, profile?.companyHolidays ?? [], "ko").business;
          }
          if (claimed !== calendarDays && (businessDays === undefined || claimed !== businessDays)) {
            const whole = `${first.raw.trim()} ~ ${second.raw.trim()} ${dayClaim[0].trim()}`;
            push({
              ruleId: "D10",
              category: "date",
              severity: "warning",
              title: bi("기간과 일수 불일치", "Period and day count disagree"),
              message: bi(
                `${whole}: 달력 일수 ${calendarDays}일${businessDays !== undefined ? `, 영업일 ${businessDays}일` : ""}과 다릅니다`,
                `${whole}: differs from ${calendarDays} calendar days${businessDays !== undefined ? ` and ${businessDays} business days` : ""}`,
              ),
              recommendation: bi("기간 또는 일수를 확인하세요", "Check the period or stated day count"),
              location: segment.location, zone: segment.zone, matchedValue: whole,
            });
          }
        }
      }
    }

    if (pastDatesEnabled) {
      const quarterRe = /(?:([1-4])분기|Q([1-4]))\s*\(\s*(\d{1,2})\s*[~\-–]\s*(\d{1,2})월?\s*\)/giu;
      let qm: RegExpExecArray | null;
      while ((qm = quarterRe.exec(segment.text)) !== null) {
        const quarter = Number(qm[1] ?? qm[2]);
        const from = Number(qm[3]);
        const to = Number(qm[4]);
        const fiscalStart = profile?.fiscalStartMonth;
        let expectedFrom = (quarter - 1) * 3 + 1;
        let expectedTo = expectedFrom + 2;
        if (fiscalStart !== undefined && fiscalStart >= 1 && fiscalStart <= 12) {
          expectedFrom = ((fiscalStart + (quarter - 1) * 3 - 1) % 12) + 1;
          expectedTo = ((expectedFrom + 1) % 12) + 1;
          if (expectedFrom > expectedTo) continue;
        }
        if (from === expectedFrom && to === expectedTo) continue;
        push({
          ruleId: "D10",
          category: "date",
          severity: "warning",
          title: bi("분기와 월 불일치", "Quarter and months disagree"),
          message: bi(`${qm[0]}은 ${expectedFrom}~${expectedTo}월이 맞습니다`,
            `${qm[0]} should cover months ${expectedFrom}-${expectedTo}`),
          recommendation: bi("분기 또는 월 표기를 확인하세요", "Check the quarter or month label"),
          location: segment.location, zone: segment.zone, matchedValue: qm[0],
          snippet: buildContextSnippet(segment.text, qm.index, qm.index + qm[0].length),
        });
      }
    }

    {
      RELATIVE_YEAR_RE.lastIndex = 0;
      let rm: RegExpExecArray | null;
      while ((rm = RELATIVE_YEAR_RE.exec(segment.text)) !== null) {
        const rel = rm[1].toLowerCase().replace(/\s+/gu, " ");
        const offset = rel === "금년" || rel === "올해" || rel === "this year" ? 0
          : rel === "작년" || rel === "전년" || rel === "last year" ? -1
          : rel === "내년" || rel === "명년" || rel === "next year" ? 1 : 2;
        const expected = refYear + offset;
        const written = Number(rm[2] ?? rm[3]);
        if (written === expected) continue;
        const key = `${rm[0]}|${segment.id}`;
        if (seenD5.has(key)) continue;
        seenD5.add(key);
        push({
          ruleId: "D5",
          category: "date",
          severity: "critical",
          title: bi("상대 연도와 괄호 연도 충돌", "Relative year conflicts with stated year"),
          message: bi(`${rm[0]} — 기준일(${referenceDate}) 기준 ${expected}년이어야 합니다`,
            `${rm[0]} — should be ${expected} relative to ${referenceDate}`),
          recommendation: bi("연도를 확인해 고치세요", "Check and correct the year"),
          location: segment.location, zone: segment.zone, matchedValue: rm[0],
          snippet: buildContextSnippet(segment.text, rm.index, rm.index + rm[0].length),
        });
      }
    }

    if (pastDatesEnabled) {
      const docNumbers: number[] = [];
      DOC_NUMBER_RE.lastIndex = 0;
      let dm: RegExpExecArray | null;
      while ((dm = DOC_NUMBER_RE.exec(segment.text)) !== null) docNumbers.push(Number(dm[2]));
      if (docNumbers.length) {
        const effectiveYears = mentions.filter(item => item.year !== undefined)
          .map(item => item.year!)
          .concat(segment.zone === "header" || segment.zone === "footer" ? [] : []);
        const effectiveYear = documentEffectiveYear ?? effectiveYears[0];
        if (effectiveYear !== undefined) {
          for (const numberYear of new Set(docNumbers)) {
            if (numberYear === effectiveYear) continue;
            push({
              ruleId: "D8",
              category: "date",
              severity: "warning",
              title: bi("문서번호와 시행일 연도 불일치", "Document number year differs from effective date"),
              message: bi(`문서번호의 ${numberYear}년이 시행일 연도(${effectiveYear})와 다릅니다`,
                `Document number year ${numberYear} differs from the effective year ${effectiveYear}`),
              recommendation: bi("문서번호와 시행일 중 올바른 쪽을 확인하세요", "Check the document number or effective date"),
              location: segment.location, zone: segment.zone, matchedValue: String(numberYear),
            });
          }
        }
      }
    }
  }

  const totalDates = [...styleCounts.values()].reduce((sum, item) => sum + item.count, 0);
  if (pastDatesEnabled && totalDates >= 5 && styleCounts.size >= 2) {
    const sorted = [...styleCounts.entries()].sort((a, b) => b[1].count - a[1].count);
    const minority = sorted.slice(1).reduce((sum, item) => sum + item[1].count, 0);
    if (minority <= totalDates * 0.4) {
      push({
        ruleId: "D12",
        category: "date",
        severity: "info",
        title: bi("날짜 표기 꼴 혼용", "Mixed date formats"),
        message: bi(`날짜 ${totalDates}건 중 ${sorted.length}가지 표기 꼴이 섞여 있습니다`,
          `${sorted.length} date formats appear among ${totalDates} dates`),
        recommendation: bi("한 가지 표기 꼴로 통일하는 것을 검토하세요", "Consider using a single date format"),
        location: bi("문서 전체", "Whole document"),
        matchedValue: sorted.map(([style, item]) => `${style}:${item.count}`).join(", "),
        occurrenceCount: totalDates,
      });
    }
  }

  return findings;
}
