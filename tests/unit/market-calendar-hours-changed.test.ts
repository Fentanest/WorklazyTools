import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dateHasModifiedHours } from '../../src/features/market-calendar/calendarDisplay.ts'
import type { CalendarRow } from '../../src/features/market-calendar/loadCalendar.ts'

const sessions = (...items: [string, string, string?][]): CalendarRow['sessions'] =>
  items.map(([start, end, code = 'regular']) => ({ code, start, end, tz: 'Asia/Seoul' }))

const krxRegular = sessions(['09:00:00', '15:30:00'])
const krxPre2016 = sessions(['09:00:00', '15:00:00'])
const usRegularFull = [{ code: 'regular', start: '09:30:00', end: '16:00:00', tz: 'America/New_York' }]
const usEarlyClose = [{ code: 'regular', start: '09:30:00', end: '13:00:00', tz: 'America/New_York' }]

function openRow(date: string, venue: CalendarRow['venue'], rowSessions: CalendarRow['sessions'], extra: Partial<CalendarRow> = {}): CalendarRow {
  return { date, venue, status: 'open', sessions: rowSessions, special: null, reason: null, notes: [], ...extra }
}

function weekdayRows(startDate: string, count: number, venue: CalendarRow['venue'], rowSessions: CalendarRow['sessions']): CalendarRow[] {
  const [year, month, day] = startDate.split('-').map(Number)
  const rows: CalendarRow[] = []
  for (let offset = 0; rows.length < count; offset += 1) {
    const date = new Date(Date.UTC(year, month - 1, day + offset))
    const weekday = date.getUTCDay()
    if (weekday === 0 || weekday === 6) continue
    rows.push(openRow(date.toISOString().slice(0, 10).replaceAll('-', ''), venue, rowSessions))
  }
  return rows
}

test('explicit modified-hours reasons mark open rows without venue history', () => {
  assert.equal(dateHasModifiedHours(openRow('20261127', 'nyse', usEarlyClose, { special: 'Early Close' })), true)
  assert.equal(dateHasModifiedHours(openRow('20261127', 'nasdaq', usEarlyClose, { special: 'Early Close' })), true)
  for (const venue of ['krx', 'nxt'] as const) {
    assert.equal(dateHasModifiedHours(openRow('20270104', venue, sessions(['10:00:00', '15:30:00']), { special: '연초 개장일' })), true)
  }
  const csat = openRow('20261119', 'krx', sessions(['10:00:00', '16:30:00']), { special: '대학수학능력시험' })
  assert.equal(dateHasModifiedHours(csat), true)
})

test('unlabeled NXT launch and CSAT days differ from the normal session signature', () => {
  const nxtNormal = sessions(['09:00:00', '15:30:00'])
  nxtNormal[0].code = 'main'
  const launch = openRow('20250304', 'nxt', [{ code: 'main', start: '10:00:00', end: '15:20:00', tz: 'Asia/Seoul' }])
  const launchHistory = [...weekdayRows('2025-02-24', 5, 'nxt', nxtNormal), launch]
  assert.equal(dateHasModifiedHours(launch, launchHistory), true)

  const csat = openRow('20251113', 'nxt', [
    { code: 'main', start: '10:00:30', end: '16:20:00', tz: 'Asia/Seoul' },
    { code: 'after', start: '16:40:00', end: '20:00:00', tz: 'Asia/Seoul' },
  ])
  const csatHistory = [...weekdayRows('2025-11-03', 8, 'nxt', nxtNormal), csat]
  assert.equal(dateHasModifiedHours(csat, csatHistory), true)
})

test('1995 KRX Saturday half session is modified beside weekday regular sessions', () => {
  const weekdays = weekdayRows('1995-01-02', 5, 'krx', krxPre2016)
  const saturday = openRow('19950107', 'krx', [{ code: 'regular', start: '09:30:00', end: '11:30:00', tz: 'Asia/Seoul' }])
  const venueRows = [...weekdays, saturday]
  assert.equal(dateHasModifiedHours(saturday, venueRows), true)
  assert.equal(dateHasModifiedHours(weekdays[0], venueRows), false)
})

test('small venue fixture treats the majority signature as normal', () => {
  const regularDays = [
    openRow('20260504', 'krx', krxRegular),
    openRow('20260505', 'krx', krxRegular),
  ]
  const modified = openRow('20260506', 'krx', sessions(['10:00:00', '15:30:00']))
  const venueRows = [...regularDays, modified]
  assert.equal(dateHasModifiedHours(modified, venueRows), true)
  assert.equal(dateHasModifiedHours(regularDays[0], venueRows), false)
})

test('normal weekdays, permanent KRX hour reform, Nasdaq overnight, and DST changes stay regular', () => {
  const krxWeekdays = weekdayRows('2026-03-02', 5, 'krx', krxRegular)
  assert.equal(dateHasModifiedHours(krxWeekdays[0], krxWeekdays), false)

  const beforeReform = weekdayRows('2016-07-25', 5, 'krx', krxPre2016)
  const afterReform = weekdayRows('2016-08-01', 5, 'krx', sessions(['09:00:00', '15:30:00']))
  const reformRows = [...beforeReform, ...afterReform]
  assert.equal(dateHasModifiedHours(beforeReform[0], reformRows), false)
  assert.equal(dateHasModifiedHours(afterReform[0], reformRows), false)

  const overnightSessions = [
    { code: 'regular', start: '09:30:00', end: '16:00:00', tz: 'America/New_York' },
    { code: 'overnight', start: '21:00:00', end: '03:55:00', tz: 'America/New_York' },
  ]
  const overnightDays = weekdayRows('2027-01-04', 5, 'nasdaq', overnightSessions)
    .map(row => ({ ...row, notes: ['nasdaq_overnight_provisional'] }))
  assert.equal(dateHasModifiedHours(overnightDays[0], overnightDays), false)
  assert.equal(dateHasModifiedHours(overnightDays[0], [overnightDays[0]]), false)
  assert.equal(dateHasModifiedHours(overnightDays[0]), false)

  const beforeDst = weekdayRows('2027-03-08', 5, 'nyse', usRegularFull)
  const afterDst = weekdayRows('2027-03-15', 5, 'nyse', usRegularFull)
  const dstRows = [...beforeDst, ...afterDst]
  assert.equal(dateHasModifiedHours(beforeDst[0], dstRows), false)
  assert.equal(dateHasModifiedHours(afterDst[0], dstRows), false)
})

test('one-to-one ties without a confirmed normal signature do not flag regular days', () => {
  const regular = openRow('20261124', 'nyse', usRegularFull)
  const earlyClose = openRow('20261127', 'nyse', usEarlyClose, { special: 'Early Close' })
  assert.equal(dateHasModifiedHours(earlyClose, [regular, earlyClose]), true)
  assert.equal(dateHasModifiedHours(regular, [regular, earlyClose]), false)

  const unlabeledModified = openRow('20261125', 'krx', sessions(['10:00:00', '15:30:00']))
  const regularKrx = openRow('20261124', 'krx', krxRegular)
  assert.equal(dateHasModifiedHours(regularKrx, [regularKrx, unlabeledModified]), false)
  assert.equal(dateHasModifiedHours(unlabeledModified, [regularKrx, unlabeledModified]), false)
})

test('closed and undecided days are never modified hours', () => {
  const venueRows = weekdayRows('2026-03-02', 5, 'krx', krxRegular)
  const closed: CalendarRow = { ...openRow('20260306', 'krx', []), status: 'closed', special: 'Early Close' }
  const unknown: CalendarRow = { ...openRow('20260306', 'krx', krxRegular), status: 'unknown' }
  assert.equal(dateHasModifiedHours(closed, venueRows), false)
  assert.equal(dateHasModifiedHours(unknown, venueRows), false)
})

test('dateHasModifiedHours does not mutate the row or venue rows', () => {
  const venueRows = [
    ...weekdayRows('2025-02-24', 5, 'nxt', sessions(['09:00:00', '15:30:00'])),
    openRow('20250304', 'nxt', [{ code: 'main', start: '10:00:00', end: '15:20:00', tz: 'Asia/Seoul' }]),
  ]
  const row = venueRows.at(-1)!
  const rowBefore = structuredClone(row)
  const rowsBefore = structuredClone(venueRows)
  assert.equal(dateHasModifiedHours(row, venueRows), true)
  assert.deepEqual(row, rowBefore)
  assert.deepEqual(venueRows, rowsBefore)
})
