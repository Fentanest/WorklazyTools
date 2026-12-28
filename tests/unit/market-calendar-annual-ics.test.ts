import { test } from 'node:test'
import assert from 'node:assert/strict'
import { calendarSelectionSearch, isAllowedCalendarSearch, parseCalendarSelection, parseCalendarViewOnly, readCalendarSelection } from '../../src/features/market-calendar/calendarSelection.ts'
import {
  annualCalendarEntries,
  annualCalendarRows,
  buildMarketCalendarIcs,
  calendarIcsAvailability,
  kstSessionStartChanges,
  upcomingMarketEvents,
} from '../../src/features/market-calendar/marketCalendarAnnual.ts'
import { dateDescriptions, koreaSessionRange, sessionDetails, type CalendarTextKey } from '../../src/features/market-calendar/calendarDisplay.ts'
import type { CalendarManifest, CalendarRow } from '../../src/features/market-calendar/loadCalendar.ts'
import { marketCalendarExtraCopy, marketCalendarSummaryEmptyCopy } from '../../src/features/market-calendar/marketCalendarExtraCopy.ts'
import { safeAnalyticsPage } from '../../src/app/publicService.ts'
import ko from '../../src/locales/ko/features.json' with { type: 'json' }
import en from '../../src/locales/en/features.json' with { type: 'json' }

const text = (lang: 'ko' | 'en') => (key: CalendarTextKey, values: Record<string, string | number> = {}) =>
  Object.entries(values).reduce((result, [name, value]) => result.replaceAll(`{{${name}}}`, String(value)), (lang === 'ko' ? ko : en).marketCalendar[key])

const session = (code: string, start: string, end: string, tz: string) => ({ code, start, end, tz })
const row = (overrides: Partial<CalendarRow> & Pick<CalendarRow, 'date' | 'venue' | 'status'>): CalendarRow => ({
  sessions: [], special: null, reason: null, notes: [], ...overrides,
})

const makeManifest = (scopeOverrides: Partial<CalendarManifest['scopes'][number]> = {}): CalendarManifest => ({
  schema_version: 2,
  generation_id: 'test-generation',
  created_at: '2026-10-18T12:00:00Z',
  files: [{ path: 'calendar-2026.json', year: 2026, sha256: 'a'.repeat(64) }],
  scopes: [{
    venue: 'nyse', year: 2026, included: true, validity: 'valid',
    last_checked_at: '2026-10-18T11:00:00Z', reason: null, basis: 'library_rules', ...scopeOverrides,
  }],
})

test('calendar selection accepts explicit view modes and rejects malformed or extra view values', () => {
  assert.deepEqual(parseCalendarSelection(new URLSearchParams('venue=nasdaq&year=2027&month=11&view=annual')),
    { venue: 'nasdaq', year: 2027, month: 11, day: 1, view: 'annual' })
  assert.deepEqual(parseCalendarSelection(new URLSearchParams('venue=nyse&year=2026&month=11&day=27&view=monthly')),
    { venue: 'nyse', year: 2026, month: 11, day: 27, view: 'monthly' })
  for (const search of [
    'venue=nasdaq&year=2027&month=11&view=weekly',
    'venue=nasdaq&year=2027&month=11&view=annual&view=monthly',
    'venue=nasdaq&year=2027&month=11&view=annual&note=private',
  ]) {
    assert.equal(parseCalendarSelection(new URLSearchParams(search)), null, search)
    assert.equal(safeAnalyticsPage('/en/tools/market-calendar/', `?${search}`), null, search)
  }
  assert.ok(safeAnalyticsPage('/en/tools/market-calendar/', '?venue=nasdaq&year=2027&month=11&view=annual'))
  assert.equal(calendarSelectionSearch({ venue: 'nasdaq', year: 2027, month: 11, day: 1, view: 'annual' }).get('view'), 'annual')
  assert.equal(calendarSelectionSearch({ venue: 'nasdaq', year: 2027, month: 11, day: 1, view: 'monthly' }).has('view'), false)
})

test('view-only calendar queries are accepted and reflected in the default selection', () => {
  const date = new Date(2026, 9, 19)
  assert.equal(parseCalendarSelection(new URLSearchParams('view=annual')), null)
  assert.equal(parseCalendarViewOnly(new URLSearchParams('view=annual')), 'annual')
  assert.equal(parseCalendarViewOnly(new URLSearchParams('view=monthly')), 'monthly')
  assert.equal(parseCalendarViewOnly(new URLSearchParams('view=annual&view=annual')), null)
  assert.equal(parseCalendarViewOnly(new URLSearchParams('view=weekly')), null)
  assert.equal(parseCalendarViewOnly(new URLSearchParams('note=private')), null)
  assert.equal(isAllowedCalendarSearch(new URLSearchParams('view=annual')), true)
  assert.equal(isAllowedCalendarSearch(new URLSearchParams('venue=krx&year=2026&month=1')), true)
  assert.equal(isAllowedCalendarSearch(new URLSearchParams('view=weekly')), false)
  assert.deepEqual(safeAnalyticsPage('/ko/tools/market-calendar/', '?view=annual'), { path: '/ko/tools/market-calendar/', title: 'Worklazy Tools · tools · market-calendar' })
  assert.equal(safeAnalyticsPage('/ko/tools/market-calendar/', '?view=weekly'), null)
  assert.deepEqual(readCalendarSelection(new URLSearchParams('view=annual'), date),
    { venue: 'krx', year: 2026, month: 10, day: 1, view: 'annual' })
  assert.deepEqual(readCalendarSelection(new URLSearchParams('view=monthly'), date),
    { venue: 'krx', year: 2026, month: 10, day: 1, view: 'monthly' })
  assert.deepEqual(readCalendarSelection(new URLSearchParams(), date),
    { venue: 'krx', year: 2026, month: 10, day: 1 })
})

test('annual rows include non-weekend closures, early closes, unknown days and match monthly detail', () => {
  const rows: CalendarRow[] = [
    row({ date: '20261124', venue: 'nyse', status: 'open', sessions: [session('regular', '09:30:00', '16:00:00', 'America/New_York')] }),
    row({ date: '20261125', venue: 'nyse', status: 'unknown' }),
    row({ date: '20261126', venue: 'nyse', status: 'closed', special: 'Thanksgiving Day' }),
    row({ date: '20261127', venue: 'nyse', status: 'open', special: 'Early Close', sessions: [session('regular', '09:30:00', '13:00:00', 'America/New_York')] }),
    row({ date: '20261128', venue: 'nyse', status: 'closed' }),
    row({ date: '20261126', venue: 'krx', status: 'closed', special: '추수감사절' }),
  ]
  assert.deepEqual(annualCalendarRows(rows, 'nyse', 2026).map(item => item.date), ['20261125', '20261126', '20261127'])
  const entries = annualCalendarEntries(rows, 'nyse', 2026, text('ko'), 'ko')
  assert.equal(entries.length, 3)
  for (const entry of entries) {
    assert.deepEqual(entry.descriptions, dateDescriptions(entry.row, text('ko')))
    assert.deepEqual(entry.sessions, sessionDetails(entry.row, text('ko'), 'ko'))
  }
  const early = entries.find(entry => entry.row.date === '20261127')!
  assert.deepEqual(early.descriptions, ['조기폐장 · 13:00 마감 (뉴욕 시간)'])
  assert.equal(early.sessions[0].korea, koreaSessionRange('20261127', row({ date: '20261127', venue: 'nyse', status: 'open', sessions: [session('regular', '09:30:00', '13:00:00', 'America/New_York')] }).sessions[0], 'ko'))
})

test('Korea session start change finds the first New York open day after DST and no Korean change', () => {
  const regularNy = (date: string) => row({
    date, venue: 'nyse', status: 'open', sessions: [session('regular', '09:30:00', '16:00:00', 'America/New_York')],
  })
  const usRows = [regularNy('20270315'), regularNy('20270312')]
  assert.deepEqual(kstSessionStartChanges(usRows, 'nyse', 2027, 'ko'), [{
    date: '20270315', previousDate: '20270312',
    from: '3월 12일 23:30–3월 13일 06:00', to: '3월 15일 22:30–3월 16일 05:00',
    previousOffset: -300, offset: -240,
  }])
  const regularKr = (date: string) => row({
    date, venue: 'krx', status: 'open', sessions: [session('regular', '09:00:00', '15:30:00', 'Asia/Seoul')],
  })
  assert.deepEqual(kstSessionStartChanges([regularKr('20260315'), regularKr('20260312')], 'krx', 2026, 'ko'), [])
})

test('ICS export includes only valid scope closures and early closes with deterministic events and folding', () => {
  const rows: CalendarRow[] = [
    row({ date: '20261124', venue: 'nyse', status: 'open', sessions: [session('regular', '09:30:00', '16:00:00', 'America/New_York')] }),
    row({ date: '20261125', venue: 'nyse', status: 'unknown' }),
    row({ date: '20261126', venue: 'nyse', status: 'closed', special: 'Thanksgiving Day' }),
    row({ date: '20261127', venue: 'nyse', status: 'open', special: 'Early Close', sessions: [session('regular', '09:30:00', '13:00:00', 'America/New_York')] }),
    row({ date: '20261128', venue: 'nyse', status: 'closed' }),
  ]
  const manifest = makeManifest()
  const ics = buildMarketCalendarIcs({ manifest, rows, venue: 'nyse', year: 2026, language: 'ko', text: text('ko') })
  const unfolded = ics.replace(/\r\n[ \t]/g, '')
  assert.equal(calendarIcsAvailability(manifest, 'nyse', 2026).enabled, true)
  assert.ok(unfolded.includes('UID:worklazy-market-nyse-20261126-closed@worklazy.net'))
  assert.ok(unfolded.includes('UID:worklazy-market-nyse-20261127-early-close@worklazy.net'))
  assert.ok(!unfolded.includes('worklazy-market-nyse-20261125'))
  assert.ok(!unfolded.includes('worklazy-market-nyse-20261128'))
  assert.ok(!unfolded.includes('worklazy-market-nyse-20261124'))
  assert.ok(unfolded.includes('DTSTAMP:20261018T120000Z'))
  assert.ok(unfolded.includes('DTSTART;VALUE=DATE:20261126'))
  assert.ok(unfolded.includes('DTEND;VALUE=DATE:20261127'))
  assert.ok(unfolded.includes(marketCalendarExtraCopy('ko').icsNotice))
  assert.ok(unfolded.includes(manifest.created_at))
  assert.ok(ics.includes('\r\n '), 'long UTF-8 lines are folded')
  for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line, 'utf8') <= 75, line)

  const icsEn = buildMarketCalendarIcs({ manifest, rows, venue: 'nyse', year: 2026, language: 'en', text: text('en') })
    .replace(/\r\n[ \t]/g, '')
  assert.ok(icsEn.includes(marketCalendarExtraCopy('en').icsNotice.replaceAll(';', '\\;')))
  assert.doesNotMatch(marketCalendarExtraCopy('en').icsDescription, /[가-힣]/)
  assert.ok(Object.values(marketCalendarExtraCopy('en')).every(value => !/[가-힣]/.test(value)))
})

test('ICS export is unavailable for stale, held, and excluded scopes', () => {
  assert.deepEqual(calendarIcsAvailability(makeManifest({ validity: 'stale' }), 'nyse', 2026), { enabled: false, reason: 'stale' })
  assert.deepEqual(calendarIcsAvailability(makeManifest({ validity: 'held' }), 'nyse', 2026), { enabled: false, reason: 'held' })
  assert.deepEqual(calendarIcsAvailability(makeManifest({ included: false }), 'nyse', 2026), { enabled: false, reason: 'pending' })
  assert.deepEqual(calendarIcsAvailability(makeManifest({ year: 2027 }), 'nyse', 2026), { enabled: false, reason: 'pending' })
  assert.throws(() => buildMarketCalendarIcs({
    manifest: makeManifest({ validity: 'stale' }), rows: [], venue: 'nyse', year: 2026, language: 'ko', text: text('ko'),
  }), /Calendar export unavailable/)
})

test('summary empty copy distinguishes verified no-event scope from unverified scopes', () => {
  assert.equal(marketCalendarSummaryEmptyCopy('ko', { included: true, validity: 'valid' }), '예정된 휴장·조기폐장 일정이 없습니다.')
  assert.equal(marketCalendarSummaryEmptyCopy('ko', { included: true, validity: 'stale' }), '확인이 필요해 예정 일정을 표시하지 않습니다.')
  assert.equal(marketCalendarSummaryEmptyCopy('ko', { included: true, validity: 'held' }), '확인이 필요해 예정 일정을 표시하지 않습니다.')
  assert.equal(marketCalendarSummaryEmptyCopy('ko', { included: false, validity: 'valid' }), '확인이 필요해 예정 일정을 표시하지 않습니다.')
  assert.equal(marketCalendarSummaryEmptyCopy('ko', undefined), '확인이 필요해 예정 일정을 표시하지 않습니다.')
  assert.equal(marketCalendarSummaryEmptyCopy('en', { included: true, validity: 'valid' }), 'No scheduled closures or early closes.')
  for (const scope of [{ included: true, validity: 'stale' }, { included: true, validity: 'held' }, { included: false, validity: 'valid' }, undefined]) {
    const copy = marketCalendarSummaryEmptyCopy('en', scope)
    assert.equal(copy, 'Upcoming events are hidden until the schedule is verified.')
    assert.doesNotMatch(copy, /[가-힣]/)
  }
  assert.doesNotMatch(JSON.stringify(marketCalendarExtraCopy('en')), /[가-힣]/)
})

test('upcoming summary lists at most five valid-scope closures and early closes from today', () => {
  const rows: CalendarRow[] = [
    row({ date: '20261126', venue: 'nyse', status: 'closed', special: 'Thanksgiving Day' }),
    row({ date: '20261127', venue: 'nyse', status: 'open', special: 'Early Close', sessions: [session('regular', '09:30:00', '13:00:00', 'America/New_York')] }),
    row({ date: '20261128', venue: 'nyse', status: 'closed' }),
    row({ date: '20261123', venue: 'nyse', status: 'closed', special: 'Thanksgiving Day' }),
    row({ date: '20261125', venue: 'nyse', status: 'unknown' }),
  ]
  const manifest = makeManifest()
  assert.deepEqual(upcomingMarketEvents(rows, manifest, 'nyse', '20261126', 5).map(event => [event.row.date, event.kind]),
    [['20261126', 'closed'], ['20261127', 'early-close']])
  const staleRows = [...rows, row({ date: '20261224', venue: 'nyse', status: 'closed', special: 'Christmas Day' })]
  const staleManifest = makeManifest()
  staleManifest.scopes.push({ ...staleManifest.scopes[0], year: 2027, validity: 'stale' })
  staleRows.push(row({ date: '20270101', venue: 'nyse', status: 'closed', special: 'New Year’s Day' }))
  assert.deepEqual(upcomingMarketEvents(staleRows, staleManifest, 'nyse', '20261201', 5).map(event => event.row.date),
    ['20261224'])
})
