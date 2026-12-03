import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Settings } from 'luxon'
import { dateDescriptions, dateHasSpecialMark, dateNoteLines, dateReasonKeys, formatLastUpdated, koreaSessionRange, officialSources, publicationTextKey, type CalendarTextKey } from '../../src/features/market-calendar/calendarDisplay.ts'
import type { CalendarRow } from '../../src/features/market-calendar/loadCalendar.ts'
import ko from '../../src/locales/ko/features.json' with { type: 'json' }
import en from '../../src/locales/en/features.json' with { type: 'json' }
const row: CalendarRow = { date: '20261127', venue: 'nyse', status: 'open', special: null, reason: null, sessions: [{ code: 'regular', start: '09:30:00', end: '13:00:00', tz: 'America/New_York' }], notes: [], sources: [] }
const text = (lang: 'ko' | 'en') => (key: CalendarTextKey, values: Record<string, string | number> = {}) => Object.entries(values).reduce((s, [k, v]) => s.replaceAll(`{{${k}}}`, String(v)), (lang === 'ko' ? ko : en).marketCalendar[key])

test('duplicate publisher notes and internal records are hidden, with one early-close explanation', () => {
  const sample = { ...row, notes: ['현행판 기준', ...Array(5).fill('새 내부 메모'), '조기폐장: 13:00 종료', '특수일: Early Close', '공식 2026 조기폐장 일정의 미국 동부 현지시각 13:00 적용.'] }
  const before = structuredClone(sample)
  assert.deepEqual(dateReasonKeys(sample), ['earlyClose'])
  assert.equal(dateHasSpecialMark(sample), true)
  assert.deepEqual(dateNoteLines(sample, text('ko')), ['새 내부 메모'])
  assert.deepEqual(dateDescriptions(sample, text('ko')), ['조기폐장 · 13:00 마감 (뉴욕 시간)', '새 내부 메모'])
  assert.deepEqual(dateDescriptions(sample, text('en')), ['Early close at 13:00 (New York time)', '새 내부 메모'])
  assert.deepEqual(sample, before, 'public API rows must remain byte-equivalent data')
  assert.deepEqual(dateDescriptions({ ...sample, status: 'unknown', sessions: [] }, text('ko')), ['아직 확정되지 않은 일정'])
})

test('holiday reasons are concise and deduplicated across special and notes', () => {
  assert.deepEqual(dateDescriptions({ ...row, venue: 'krx', status: 'closed', sessions: [], special: '신정', notes: ['특수일: 신정', '신정', '현행판 기준'] }, text('ko')), ['신정 휴장'])
  assert.deepEqual(dateDescriptions({ ...row, status: 'closed', sessions: [], special: '연말휴장일' }, text('en')), ['Closed for the year-end holiday'])
  const weekend = { ...row, status: 'closed', sessions: [], sources: [{ id: 'rule:weekend', url: 'urn:market-calendar:rule:weekend', quote: '주말' }] }
  assert.deepEqual(dateDescriptions(weekend, text('ko')), ['주말 휴장'])
  assert.equal(dateHasSpecialMark(weekend), true)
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

test('source links are safe, unique by URL and keep the original excerpts', () => {
  assert.deepEqual(officialSources([{ id: 'a', url: 'https://example.com/notice', quote: 'A' }, { id: 'b', url: 'https://example.com/notice', quote: 'B' }, { id: 'c', url: 'urn:market-calendar:rule:weekend', quote: 'weekend' }]), [{ url: 'https://example.com/notice', quotes: ['A', 'B'] }])
})

test('proxy-based rows show which market the decision came from, in Korean and English', () => {
  const closed = (venue: CalendarRow['venue'], reason: string): CalendarRow =>
    ({ ...row, venue, status: 'closed', sessions: [], reason, notes: [] })
  const cases: Array<[CalendarRow, CalendarTextKey, string, string]> = [
    [closed('nyse', 'Nasdaq 공지에 따른 휴장(NYSE 자체 공지는 확인되지 않음)'), 'nasdaqNoticeProxyClosure', 'Nasdaq 공지(NYSE 자체 공지는 확인되지 않음) 휴장', 'Closed for Nasdaq notice (no NYSE notice confirmed)'],
    [closed('nxt', 'KRX 공지에 따른 휴장(NXT 자체 공지는 확인되지 않음)'), 'krxNoticeProxyClosure', 'KRX 공지(NXT 자체 공지는 확인되지 않음) 휴장', 'Closed for KRX notice (no NXT notice confirmed)'],
    [closed('krx', 'NXT 공지에 따른 휴장(KRX 자체 공지는 확인되지 않음)'), 'nxtNoticeProxyClosure', 'NXT 공지(KRX 자체 공지는 확인되지 않음) 휴장', 'Closed for NXT notice (no KRX notice confirmed)'],
    [closed('nasdaq', 'NYSE 연간표에 따른 종일 휴장, Nasdaq 자체 연간표 미확인'), 'nyseAnnualProxyClosure', 'NYSE 연간표(Nasdaq 자체 연간표 미확인) 휴장', 'Closed for the NYSE annual calendar (Nasdaq calendar unconfirmed)'],
  ]
  for (const [sample, key, koText, enText] of cases) {
    assert.deepEqual(dateReasonKeys(sample), [key])
    assert.deepEqual(dateDescriptions(sample, text('ko')), [koText])
    assert.deepEqual(dateDescriptions(sample, text('en')), [enText])
  }
  const weekday: CalendarRow = { ...row, venue: 'nasdaq', status: 'open', reason: 'NYSE 연간표 기준, Nasdaq 자체 연간표 미확인', notes: [] }
  assert.deepEqual(dateReasonKeys(weekday), ['nyseAnnualProxyWeekday'])
  assert.deepEqual(dateDescriptions(weekday, text('ko')), ['NYSE 연간표 기준, Nasdaq 자체 연간표 미확인'])
  assert.deepEqual(dateDescriptions(weekday, text('en')), ['Based on the NYSE annual calendar (Nasdaq calendar unconfirmed)'])
})

test('opening ceremony and csat day are visible; bare memos stay hidden without duplication', () => {
  const open = (venue: CalendarRow['venue'], special: string | null, notes: string[], sessions: CalendarRow['sessions']): CalendarRow =>
    ({ ...row, venue, status: 'open', special, reason: null, sessions, notes })
  const krxAuction = [
    { code: 'regular', start: '10:00:00', end: '15:30:00', tz: 'Asia/Seoul' },
    { code: 'opening_auction', start: '09:30:00', end: '10:00:00', tz: 'Asia/Seoul' },
    { code: 'closing_auction', start: '15:20:00', end: '15:30:00', tz: 'Asia/Seoul' },
  ] as CalendarRow['sessions']
  assert.equal(publicationTextKey('특수일'), null)
  assert.equal(publicationTextKey('Early close at 1:00 p.m.'), null)
  const ceremony = open('krx', '증시 개장식', ['특수일', '현행판 기준'], krxAuction)
  assert.deepEqual(dateReasonKeys(ceremony), ['openingCeremonyLabel'])
  assert.deepEqual(dateDescriptions(ceremony, text('ko')), ['증시 개장식'])
  assert.deepEqual(dateDescriptions(ceremony, text('en')), ['Market opening ceremony'])
  const csat = open('krx', '대학수학능력시험일', ['특수일', '현행판 기준'], krxAuction)
  assert.deepEqual(dateReasonKeys(csat), ['csatDayLabel'])
  assert.deepEqual(dateDescriptions(csat, text('ko')), ['대학수학능력시험일'])
  assert.deepEqual(dateDescriptions(csat, text('en')), ['College Scholastic Ability Test day'])
  const yearOpen = open('nxt', '연초 개장일', ['특수일', '현행판 기준'], krxAuction)
  assert.deepEqual(dateReasonKeys(yearOpen), ['yearOpen'])
  assert.deepEqual(dateDescriptions(yearOpen, text('ko')), ['연초 개장일'])
  const nasdaqEarly = open('nasdaq', 'Early Close', ['Early close at 1:00 p.m.'], row.sessions)
  assert.deepEqual(dateReasonKeys(nasdaqEarly), ['earlyClose'])
  assert.deepEqual(dateDescriptions(nasdaqEarly, text('ko')), ['조기폐장 · 13:00 마감 (뉴욕 시간)'])
  assert.deepEqual(dateDescriptions(nasdaqEarly, text('en')), ['Early close at 13:00 (New York time)'])
  const nyseEarly = open('nyse', 'Early Close', ['특수일'], row.sessions)
  assert.deepEqual(dateReasonKeys(nyseEarly), ['earlyClose'])
  assert.deepEqual(dateDescriptions(nyseEarly, text('en')), ['Early close at 13:00 (New York time)'])
})

test('nasdaq holiday shows closed detail, guidance sentence and the same-day nyse holiday name', () => {
  assert.equal(publicationTextKey('Exchange Holiday'), null)
  assert.equal(publicationTextKey('야간 세션 미확인 (2027-12-23 저녁 거래일 귀속)'), 'overnightUnconfirmed')
  const nasdaq: CalendarRow = { date: '20270101', venue: 'nasdaq', status: 'closed', sessions: [],
    special: 'Exchange Holiday', reason: null, notes: ['야간 세션 미확인 (2026-12-31 저녁 거래일 귀속)'], sources: [] }
  const nyse: CalendarRow = { date: '20270101', venue: 'nyse', status: 'closed', sessions: [],
    special: 'New Year’s Day', reason: null, notes: [], sources: [] }
  assert.deepEqual(dateReasonKeys(nasdaq), [])
  assert.equal(dateHasSpecialMark(nasdaq), false)
  assert.deepEqual(dateDescriptions(nyse, text('ko')), ['신정 휴장'])
  assert.deepEqual(dateDescriptions(nyse, text('en')), ['Closed for New Year’s Day'])
  assert.deepEqual(dateDescriptions(nasdaq, text('ko')), ['휴장일', '전날 저녁에 시작하는 야간 거래는 아직 확인되지 않았어요.'])
  assert.deepEqual(dateDescriptions(nasdaq, text('ko'), nyse),
    ['휴장일', '전날 저녁에 시작하는 야간 거래는 아직 확인되지 않았어요.', '뉴욕증권거래소 기준 신정'])
  assert.deepEqual(dateDescriptions(nasdaq, text('en'), nyse),
    ['Market closed', 'The overnight session that would start the previous evening is not confirmed yet.', 'New Year’s Day (per NYSE)'])
  assert.deepEqual(dateDescriptions(nasdaq, text('ko'), { ...nyse, date: '20270102' }),
    ['휴장일', '전날 저녁에 시작하는 야간 거래는 아직 확인되지 않았어요.'])
  const nasdaqEarly: CalendarRow = { date: '20271126', venue: 'nasdaq', status: 'open', sessions: row.sessions,
    special: 'Market Close at 1PM ET', reason: null, notes: ['야간 종료 시각은 변경될 수 있으며 후속 공지로 안내됨'], sources: [] }
  const nyseEarly: CalendarRow = { date: '20271126', venue: 'nyse', status: 'open', sessions: row.sessions,
    special: 'Early Close', reason: null, notes: [], sources: [] }
  assert.deepEqual(dateReasonKeys(nasdaqEarly), ['earlyClose'])
  assert.deepEqual(dateNoteLines(nasdaqEarly, text('ko')), ['야간 종료 시각은 바뀔 수 있어요. 후속 공지로 안내해 드려요.'])
  assert.deepEqual(dateDescriptions(nasdaqEarly, text('ko'), nyseEarly), dateDescriptions(nasdaqEarly, text('ko')))
  assert.deepEqual(dateDescriptions(nasdaqEarly, text('en'), nyseEarly), dateDescriptions(nasdaqEarly, text('en')))
})

test('real 2027 nasdaq rows: guidance-only open day has no dot, undecided texts stay verbatim', () => {
  assert.equal(publicationTextKey('Market Close at 1PM ET'), 'earlyClose')
  assert.equal(publicationTextKey('야간 종료 시각은 변경될 수 있으며 후속 공지로 안내됨'), 'overnightEndChangeable')
  assert.equal(publicationTextKey('Nasdaq 야간 거래 공지의 전제 조건 · Subject to SEC approval, Nasdaq will introduce a new trading session on the Nasdaq Stock Market from 9 p.m. to 3:55 a.m. ET.'), 'overnightPreconditionSession')
  assert.equal(publicationTextKey('Nasdaq 야간 거래 공지의 전제 조건 · The industry’s transition to a 23-hour trading day is currently expected to occur on Sunday, December 6, 2026, pending SIP readiness as well as any applicable SEC rule changes.'), 'overnightPreconditionTransition')
  assert.equal(publicationTextKey('collection:tiered_answer_unresolved:nasdaq-notice-eta2026-17; collection:tiered_answer_unresolved:nasdaq-notice-eta2026-27'), null)
  const guidanceDay: CalendarRow = { date: '20270104', venue: 'nasdaq', status: 'open', sessions: row.sessions,
    special: null, reason: null,
    notes: ['야간 종료 시각은 변경될 수 있으며 후속 공지로 안내됨',
      'Nasdaq 야간 거래 공지의 전제 조건 · Subject to SEC approval, Nasdaq will introduce a new trading session on the Nasdaq Stock Market from 9 p.m. to 3:55 a.m. ET.',
      'Nasdaq 야간 거래 공지의 전제 조건 · The industry’s transition to a 23-hour trading day is currently expected to occur on Sunday, December 6, 2026, pending SIP readiness as well as any applicable SEC rule changes.'], sources: [] }
  assert.equal(dateHasSpecialMark(guidanceDay), false)
  assert.deepEqual(dateDescriptions(guidanceDay, text('ko')), [
    '개장일',
    '야간 종료 시각은 바뀔 수 있어요. 후속 공지로 안내해 드려요.',
    'SEC 승인을 전제로 Nasdaq이 뉴욕 시간 21:00~다음 날 03:55에 새 야간 거래 시간대를 열어요.',
    '23시간 거래일 전환은 현재 2026년 12월 6일 일요일 예정이며, SIP 준비와 SEC 규정 변경이 전제돼요.',
  ])
  assert.deepEqual(dateDescriptions(guidanceDay, text('en')), [
    'Market open',
    'The overnight session end time may change. Check follow-up notices for updates.',
    'Subject to SEC approval, Nasdaq will introduce a new trading session from 9 p.m. to 3:55 a.m. ET.',
    "The industry's move to a 23-hour trading day is currently planned for Sunday, December 6, 2026, pending SIP readiness and any applicable SEC rule changes.",
  ])
  const early: CalendarRow = { date: '20271126', venue: 'nasdaq', status: 'open',
    sessions: [{ code: 'regular', start: '09:30:00', end: '13:00:00', tz: 'America/New_York' },
      { code: 'overnight', start: '21:00:00', end: '03:55:00', tz: 'America/New_York' }],
    special: 'Market Close at 1PM ET', reason: null,
    notes: ['야간 종료 시각은 변경될 수 있으며 후속 공지로 안내됨',
      'Nasdaq 야간 거래 공지의 전제 조건 · Subject to SEC approval, Nasdaq will introduce a new trading session on the Nasdaq Stock Market from 9 p.m. to 3:55 a.m. ET.',
      'Nasdaq 야간 거래 공지의 전제 조건 · The industry’s transition to a 23-hour trading day is currently expected to occur on Sunday, December 6, 2026, pending SIP readiness as well as any applicable SEC rule changes.'], sources: [] }
  assert.deepEqual(dateDescriptions(early, text('ko')), [
    '조기폐장 · 13:00 마감 (뉴욕 시간)',
    '야간 종료 시각은 바뀔 수 있어요. 후속 공지로 안내해 드려요.',
    'SEC 승인을 전제로 Nasdaq이 뉴욕 시간 21:00~다음 날 03:55에 새 야간 거래 시간대를 열어요.',
    '23시간 거래일 전환은 현재 2026년 12월 6일 일요일 예정이며, SIP 준비와 SEC 규정 변경이 전제돼요.',
  ])
  assert.equal(dateHasSpecialMark(early), true)
  assert.deepEqual(dateDescriptions(early, text('en')), [
    'Early close at 13:00 (New York time)',
    'The overnight session end time may change. Check follow-up notices for updates.',
    'Subject to SEC approval, Nasdaq will introduce a new trading session from 9 p.m. to 3:55 a.m. ET.',
    "The industry's move to a 23-hour trading day is currently planned for Sunday, December 6, 2026, pending SIP readiness and any applicable SEC rule changes.",
  ])
  const undecidedClosed: CalendarRow = { date: '20270104', venue: 'nasdaq', status: 'closed', sessions: [],
    special: 'Half-Day Observance', reason: null, notes: [], sources: [] }
  assert.equal(dateHasSpecialMark(undecidedClosed), true)
  assert.deepEqual(dateDescriptions(undecidedClosed, text('ko')), ['Half-Day Observance 휴장'])
  assert.deepEqual(dateDescriptions(undecidedClosed, text('en')), ['Closed for Half-Day Observance'])
  const undecidedNote: CalendarRow = { ...guidanceDay, notes: ['Overnight session hours pending confirmation'] }
  assert.deepEqual(dateNoteLines(undecidedNote, text('ko')), ['Overnight session hours pending confirmation'])
  assert.deepEqual(dateDescriptions(undecidedNote, text('ko')), ['개장일', 'Overnight session hours pending confirmation'])
})

test('nasdaq generic-legend cell dot follows the same-day nyse reference line', () => {
  const nasdaq: CalendarRow = { date: '20270101', venue: 'nasdaq', status: 'closed', sessions: [],
    special: 'Exchange Holiday', reason: null, notes: ['야간 세션 미확인 (2026-12-31 저녁 거래일 귀속)'], sources: [] }
  const nyse: CalendarRow = { date: '20270101', venue: 'nyse', status: 'closed', sessions: [],
    special: 'New Year’s Day', reason: null, notes: [], sources: [] }
  assert.equal(dateHasSpecialMark(nasdaq, nyse), true)
  assert.equal(dateHasSpecialMark(nasdaq, undefined), false)
  assert.equal(dateHasSpecialMark(nasdaq, { ...nyse, date: '20270102' }), false)
})

test('historical weekend closures show the weekend reason like 2026-27, other historical closures are unchanged', () => {
  const closed = { ...row, venue: 'krx' as const, status: 'closed' as const, sessions: [], sources: [] }
  assert.deepEqual(dateDescriptions({ ...closed, date: '20251227' }, text('ko')), ['주말 휴장'])
  assert.equal(dateHasSpecialMark({ ...closed, date: '20251227' }), true)
  assert.deepEqual(dateReasonKeys({ ...closed, date: '20251226' }), [])
  assert.deepEqual(dateReasonKeys({ ...closed, date: '20260103' }), [])
})

test('KRX Saturday closures up to 1998-12-05 are holidays; later KRX and all US weekends stay weekends', () => {
  const closed = { ...row, venue: 'krx' as const, status: 'closed' as const, sessions: [], sources: [] }
  assert.deepEqual(dateReasonKeys({ ...closed, date: '19900127' }), [])
  assert.deepEqual(dateReasonKeys({ ...closed, date: '19981212' }), ['weekend'])
  assert.deepEqual(dateReasonKeys({ ...closed, venue: 'nyse', date: '19900127' }), ['weekend'])
})
