import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  calendarDayDiffCompact,
  formatDdayBadge,
  upcomingKstSessionStartChanges,
} from '../../src/features/market-calendar/marketCalendarAnnual.ts'
import { marketCalendarExtraCopy } from '../../src/features/market-calendar/marketCalendarExtraCopy.ts'
import type { CalendarRow } from '../../src/features/market-calendar/loadCalendar.ts'

const regularNy = (date: string): CalendarRow => ({
  date, venue: 'nyse', status: 'open',
  sessions: [{ code: 'regular', start: '09:30:00', end: '16:00:00', tz: 'America/New_York' }],
  special: null, reason: null, notes: [],
})

const regularKr = (date: string): CalendarRow => ({
  date, venue: 'krx', status: 'open',
  sessions: [{ code: 'regular', start: '09:00:00', end: '15:30:00', tz: 'Asia/Seoul' }],
  special: null, reason: null, notes: [],
})

test('D-day badge counts calendar days from the KST reference date', () => {
  assert.equal(calendarDayDiffCompact('20261230', '20261230'), 0)
  assert.equal(formatDdayBadge(calendarDayDiffCompact('20261230', '20261230')), 'D-Day')
  assert.equal(calendarDayDiffCompact('20261230', '20261231'), 1)
  assert.equal(formatDdayBadge(calendarDayDiffCompact('20261230', '20261231')), 'D-1')
  assert.equal(calendarDayDiffCompact('20261230', '20270113'), 14)
  assert.equal(formatDdayBadge(calendarDayDiffCompact('20261230', '20270113')), 'D-14')
})

test('upcoming KST start change preview appears only within 30 days of a real DST transition', () => {
  const rows = [regularNy('20270311'), regularNy('20270312'), regularNy('20270315'), regularNy('20270316')]
  const within = upcomingKstSessionStartChanges(rows, 'nyse', '20270301', 'ko')
  assert.equal(within.length, 1)
  assert.equal(within[0].date, '20270315')
  assert.equal(within[0].daysUntil, 14)
  assert.equal(within[0].from, '3월 12일 23:30–3월 13일 06:00')
  assert.equal(within[0].to, '3월 15일 22:30–3월 16일 05:00')
  assert.ok(within[0].text.includes(marketCalendarExtraCopy('ko').kstChange.split('{{')[0]))
  assert.match(within[0].text, /2027-03-15/)

  assert.equal(upcomingKstSessionStartChanges(rows, 'nyse', '20270212', 'ko').length, 0)
  assert.equal(upcomingKstSessionStartChanges(rows, 'nyse', '20270316', 'ko').length, 0)
  assert.equal(upcomingKstSessionStartChanges(rows, 'nyse', '20270315', 'ko')[0].daysUntil, 0)

  assert.deepEqual(upcomingKstSessionStartChanges([regularKr('20270312'), regularKr('20270315')], 'krx', '20270301', 'ko'), [])
})
