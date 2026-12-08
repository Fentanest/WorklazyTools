import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Settings } from 'luxon'
import { dateDescriptions, dateHasSpecialMark, dateNoteLines, dateReasonKeys, formatLastUpdated, koreaSessionRange, publicationTextKey, type CalendarTextKey } from '../../src/features/market-calendar/calendarDisplay.ts'
import type { CalendarRow } from '../../src/features/market-calendar/loadCalendar.ts'
import ko from '../../src/locales/ko/features.json' with { type: 'json' }
import en from '../../src/locales/en/features.json' with { type: 'json' }
const row: CalendarRow = { date: '20261127', venue: 'nyse', status: 'open', special: null, reason: null, sessions: [{ code: 'regular', start: '09:30:00', end: '13:00:00', tz: 'America/New_York' }], notes: [] }
const text = (lang: 'ko' | 'en') => (key: CalendarTextKey, values: Record<string, string | number> = {}) => Object.entries(values).reduce((s, [k, v]) => s.replaceAll(`{{${k}}}`, String(v)), (lang === 'ko' ? ko : en).marketCalendar[key])

test('duplicate publisher notes and hidden internal codes collapse to one early-close explanation', () => {
  const sample = { ...row, special: 'Early Close', notes: ['조기폐장: 13:00 종료', '조기폐장: 13:00 종료', 'krx_csat_unregistered_guard', 'cross_check_mismatch: xkrx=open vs holidays_kr=closed', '특수일: Early Close'] }
  const before = structuredClone(sample)
  assert.deepEqual(dateReasonKeys(sample), ['earlyClose'])
  assert.equal(dateHasSpecialMark(sample), true)
  assert.deepEqual(dateNoteLines(sample, text('ko')), [])
  assert.deepEqual(dateDescriptions(sample, text('ko')), ['조기폐장 · 13:00 마감 (뉴욕 시간)'])
  assert.deepEqual(dateDescriptions(sample, text('en')), ['Early close at 13:00 (New York time)'])
  assert.deepEqual(sample, before, 'public API rows must remain byte-equivalent data')
  assert.deepEqual(dateDescriptions({ ...sample, status: 'unknown', sessions: [] }, text('ko')), ['아직 확정되지 않은 일정'])
})

test('holiday reasons are concise and deduplicated across special and notes', () => {
  assert.deepEqual(dateDescriptions({ ...row, venue: 'krx', status: 'closed', sessions: [], special: '신정', notes: ['특수일: 신정', '신정'] }, text('ko')), ['신정 휴장'])
  assert.deepEqual(dateDescriptions({ ...row, venue: 'krx', status: 'closed', sessions: [], special: '연말휴장일' }, text('en')), ['Closed for the year-end holiday'])
  const weekend = { ...row, venue: 'krx' as const, date: '20260103', status: 'closed' as const, sessions: [] }
  assert.deepEqual(dateDescriptions(weekend, text('ko')), ['주말 휴장'])
  assert.equal(dateHasSpecialMark(weekend), true)
})

test('weekend detection needs no sources and follows each venue\'s Saturday history', () => {
  const closed = (venue: CalendarRow['venue'], date: string): CalendarRow => ({ ...row, venue, date, status: 'closed', sessions: [], special: null, reason: null, notes: [] })
  // KRX/Saturday closures are weekends from 2026 onward and after the 1998-12-05 last Saturday session.
  assert.deepEqual(dateReasonKeys(closed('krx', '20260103')), ['weekend'])
  assert.deepEqual(dateDescriptions(closed('krx', '20260103'), text('ko')), ['주말 휴장'])
  assert.equal(dateHasSpecialMark(closed('krx', '20260103')), true)
  assert.deepEqual(dateReasonKeys(closed('krx', '20260104')), ['weekend'])
  assert.deepEqual(dateReasonKeys(closed('krx', '20251227')), ['weekend'])
  assert.equal(dateHasSpecialMark(closed('krx', '20251227')), true)
  // KRX traded Saturdays until 1998-12-05, so earlier Saturday closures are holidays, not weekends.
  assert.deepEqual(dateReasonKeys(closed('krx', '19900127')), [])
  assert.deepEqual(dateReasonKeys(closed('krx', '19981212')), ['weekend'])
  assert.deepEqual(dateReasonKeys(closed('nyse', '19900127')), ['weekend'])
})

test('weekday public holidays are not mistaken for weekends', () => {
  const constitution = { ...row, venue: 'krx' as const, date: '20260717', status: 'closed' as const, sessions: [], special: '제헌절' }
  assert.deepEqual(dateReasonKeys(constitution), ['constitutionHolidayLabel'])
  assert.deepEqual(dateDescriptions(constitution, text('ko')), ['제헌절 휴장'])
})

test('last update is one readable Korea timestamp with no raw ISO or generation identifier', () => {
  const value = '2026-10-18T21:32:33.672905+00:00'
  assert.equal(formatLastUpdated(value, 'ko'), '2026년 10월 19일 오전 6:32 (한국 시간)')
  assert.equal(formatLastUpdated(value, 'en'), 'Oct 19, 2026, 6:32 AM KST')
  assert.equal(formatLastUpdated('not-a-date', 'ko'), null)
})

test('last update keeps Korean and English labels when ICU falls back to English', t => {
  const DateTimeFormat = Intl.DateTimeFormat
  Settings.resetCaches()
  t.after(() => Settings.resetCaches())
  t.mock.method(Intl, 'DateTimeFormat', function (_locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
    return new DateTimeFormat('en-US', options)
  })
  assert.equal(new Intl.DateTimeFormat('ko').resolvedOptions().locale, 'en-US', 'simulate missing Korean ICU data')
  const value = '2026-10-18T21:32:33.672905+00:00'
  assert.equal(formatLastUpdated(value, 'ko'), '2026년 10월 19일 오전 6:32 (한국 시간)')
  assert.equal(formatLastUpdated(value, 'en'), 'Oct 19, 2026, 6:32 AM KST')
})

test('last update ignores ICU textual parts, separators and day-period labels', t => {
  const formatToParts = Intl.DateTimeFormat.prototype.formatToParts
  Settings.resetCaches()
  t.after(() => Settings.resetCaches())
  t.mock.method(Intl.DateTimeFormat.prototype, 'formatToParts', function (this: Intl.DateTimeFormat, value?: Date | number) {
    return [...formatToParts.call(this, value).map(part => ({
      ...part,
      value: part.type === 'literal' ? ' / ' : part.type === 'dayPeriod' ? 'ICU_PERIOD' : part.type === 'month' && !/^\d+$/.test(part.value) ? 'ICU_MONTH' : part.value,
    })), { type: 'dayPeriod', value: 'ICU_PERIOD' }]
  })
  const probe = new Intl.DateTimeFormat('en-US', { hour: 'numeric', hour12: true }).formatToParts(0)
  assert.ok(probe.some(part => part.value === 'ICU_PERIOD'), 'simulate different ICU labels')
  for (const [value, koValue, enValue] of [
    ['2026-10-18T21:32:33.672905+00:00', '2026년 10월 19일 오전 6:32 (한국 시간)', 'Oct 19, 2026, 6:32 AM KST'],
    ['2026-12-31T15:00:00Z', '2027년 1월 1일 오전 12:00 (한국 시간)', 'Jan 1, 2027, 12:00 AM KST'],
    ['2026-10-19T03:05:00Z', '2026년 10월 19일 오후 12:05 (한국 시간)', 'Oct 19, 2026, 12:05 PM KST'],
    ['2026-10-19T14:09:00Z', '2026년 10월 19일 오후 11:09 (한국 시간)', 'Oct 19, 2026, 11:09 PM KST'],
  ]) {
    assert.equal(formatLastUpdated(value, 'ko-KR'), koValue)
    assert.equal(formatLastUpdated(value, 'en-US'), enValue)
  }
})

test('U.S. hours include the correct Korea date across winter and summer time', () => {
  assert.equal(koreaSessionRange('20261127', row.sessions[0], 'en'), 'Nov 27, 23:30–Nov 28, 03:00')
  assert.equal(koreaSessionRange('20260702', row.sessions[0], 'ko'), '7월 2일 22:30–7월 3일 02:00')
  assert.equal(koreaSessionRange('20261127', { ...row.sessions[0], tz: 'Asia/Seoul' }, 'ko'), null)
  assert.equal(koreaSessionRange('20261127', { ...row.sessions[0], tz: 'Invalid/Zone' }, 'ko'), null)
})

test('KRX special sessions keep their published day names', () => {
  const open = (venue: CalendarRow['venue'], special: string | null, notes: string[], sessions: CalendarRow['sessions']): CalendarRow =>
    ({ ...row, venue, status: 'open', special, reason: null, sessions, notes })
  const krxAuction = [
    { code: 'regular', start: '10:00:00', end: '15:30:00', tz: 'Asia/Seoul' },
    { code: 'opening_auction', start: '09:30:00', end: '10:00:00', tz: 'Asia/Seoul' },
    { code: 'closing_auction', start: '15:20:00', end: '15:30:00', tz: 'Asia/Seoul' },
  ] as CalendarRow['sessions']
  const csat = open('krx', '대학수학능력시험', [], krxAuction)
  assert.deepEqual(dateReasonKeys(csat), ['csatDayLabel'])
  assert.deepEqual(dateDescriptions(csat, text('ko')), ['대학수학능력시험일'])
  assert.deepEqual(dateDescriptions(csat, text('en')), ['College Scholastic Ability Test day'])
  const yearOpen = open('nxt', '연초 개장일', [], krxAuction)
  assert.deepEqual(dateReasonKeys(yearOpen), ['yearOpen'])
  assert.deepEqual(dateDescriptions(yearOpen, text('ko')), ['연초 개장일'])
  assert.deepEqual(dateDescriptions(yearOpen, text('en')), ['First trading day of the year'])
})

test('KRX observed holidays and the year-end closure keep their labels', () => {
  const closed = (special: string): CalendarRow => ({ ...row, venue: 'krx', status: 'closed', sessions: [], special, reason: null, notes: [] })
  const labor = closed('근로자의날(대체휴일)')
  assert.deepEqual(dateReasonKeys(labor), ['koreanLaborObserved'])
  assert.deepEqual(dateDescriptions(labor, text('ko')), ['노동절 대체휴일 휴장'])
  const yearEnd = closed('연말휴장일')
  assert.deepEqual(dateReasonKeys(yearEnd), ['yearEndClosureLabel'])
  assert.deepEqual(dateDescriptions(yearEnd, text('ko')), ['연말 휴장'])
})

test('NYSE and Nasdaq early closes keep one New York-time explanation', () => {
  const early = (venue: CalendarRow['venue'], notes: string[], sessions: CalendarRow['sessions']): CalendarRow =>
    ({ ...row, venue, status: 'open', special: 'Early Close', reason: null, notes, sessions })
  const nyse = early('nyse', [], row.sessions)
  assert.deepEqual(dateReasonKeys(nyse), ['earlyClose'])
  assert.deepEqual(dateDescriptions(nyse, text('ko')), ['조기폐장 · 13:00 마감 (뉴욕 시간)'])
  assert.deepEqual(dateDescriptions(nyse, text('en')), ['Early close at 13:00 (New York time)'])
})

test('Nasdaq overnight guidance is a sentence without a dot; early close plus guidance keeps the dot', () => {
  assert.equal(publicationTextKey('nasdaq_overnight_provisional'), 'overnightProvisional')
  const overnight = [{ code: 'regular', start: '09:30:00', end: '16:00:00', tz: 'America/New_York' },
    { code: 'overnight', start: '21:00:00', end: '03:55:00', tz: 'America/New_York' }]
  const guidance: CalendarRow = { ...row, venue: 'nasdaq', date: '20261207', status: 'open', special: null, reason: null, notes: ['nasdaq_overnight_provisional'], sessions: overnight }
  assert.equal(dateHasSpecialMark(guidance), false)
  assert.deepEqual(dateReasonKeys(guidance), [])
  assert.deepEqual(dateNoteLines(guidance, text('ko')), ['야간 거래 시간과 시행 일정은 거래소 후속 공지에 따라 바뀔 수 있어요.'])
  assert.deepEqual(dateNoteLines(guidance, text('en')), ['Overnight session hours and launch timing may change per follow-up exchange notices.'])
  const early: CalendarRow = { ...guidance, special: 'Early Close', sessions: row.sessions }
  assert.deepEqual(dateReasonKeys(early), ['earlyClose'])
  assert.equal(dateHasSpecialMark(early), true)
  assert.deepEqual(dateDescriptions(early, text('ko')), [
    '조기폐장 · 13:00 마감 (뉴욕 시간)',
    '야간 거래 시간과 시행 일정은 거래소 후속 공지에 따라 바뀔 수 있어요.',
  ])
})

test('hidden internal codes never surface as a dot, reason, or note', () => {
  for (const code of ['krx_csat_unregistered_guard', 'Exchange Holiday', 'cross_check_mismatch: xkrx=open vs holidays_kr=closed', 'cross_check_mismatch_krx: xkrx=closed vs holidays_kr=open', 'online_cross_check_failure: nasdaq']) {
    assert.equal(publicationTextKey(code), null, code)
    const sample: CalendarRow = { ...row, date: '20261207', status: 'open', special: null, reason: code, notes: [code] }
    assert.deepEqual(dateReasonKeys(sample), [], code)
    assert.equal(dateHasSpecialMark(sample), false, code)
    assert.deepEqual(dateNoteLines(sample, text('ko')), [], code)
  }
})

test('nasdaq generic-legend cell dot follows the same-day nyse reference line', () => {
  const nasdaq: CalendarRow = { date: '20270101', venue: 'nasdaq', status: 'closed', sessions: [],
    special: 'Exchange Holiday', reason: null, notes: [] }
  const nyse: CalendarRow = { date: '20270101', venue: 'nyse', status: 'closed', sessions: [],
    special: 'New Year’s Day', reason: null, notes: [] }
  assert.equal(dateHasSpecialMark(nasdaq, nyse), true)
  assert.equal(dateHasSpecialMark(nasdaq, undefined), false)
  assert.equal(dateHasSpecialMark(nasdaq, { ...nyse, date: '20270102' }), false)
})
