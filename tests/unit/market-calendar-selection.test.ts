import { test } from 'node:test'
import assert from 'node:assert/strict'
import { calendarSelectionSearch, moveCalendarSelection, parseCalendarSelection, readCalendarSelection, resolveAvailableCalendarYear } from '../../src/features/market-calendar/calendarSelection.ts'
import { formatExtraCopy, marketCalendarExtraCopy } from '../../src/features/market-calendar/marketCalendarExtraCopy.ts'
import { safeAnalyticsPage } from '../../src/app/publicService.ts'

test('month arrows cross December and January; year arrows preserve month and reset day', () => {
  const december = { venue: 'nyse', year: 2026, month: 12, day: 31 } as const
  const january = { ...december, year: 2027, month: 1, day: 1 }
  assert.deepEqual(moveCalendarSelection(december, 1, [2026, 2027]), january)
  assert.deepEqual(moveCalendarSelection(january, -1, [2026, 2027]), { ...december, day: 1 })
  assert.deepEqual(moveCalendarSelection(december, 12, [2026, 2027]), { ...december, year: 2027, day: 1 })
  assert.deepEqual(moveCalendarSelection({ ...january, day: 19 }, -12, [2026, 2027]), { ...january, year: 2026 })
})

test('arrow targets are unavailable beyond published years, including a gap or an empty list', () => {
  const selection = { venue: 'krx', year: 2026, month: 1, day: 19 } as const
  assert.equal(moveCalendarSelection(selection, -1, [2026, 2027]), null)
  assert.equal(moveCalendarSelection(selection, -12, [2026, 2027]), null)
  assert.equal(moveCalendarSelection({ ...selection, year: 2027, month: 12 }, 1, [2026, 2027]), null)
  assert.equal(moveCalendarSelection({ ...selection, year: 2027 }, 12, [2026, 2027]), null)
  assert.equal(moveCalendarSelection(selection, 12, [2026, 2028]), null)
  assert.equal(moveCalendarSelection(selection, 1, []), null)
  assert.deepEqual(moveCalendarSelection(selection, 1, [2026]), { ...selection, month: 2, day: 1 })
})

test('unpublished year resolves to the nearest published year with ties to the latest', () => {
  assert.equal(resolveAvailableCalendarYear(1980, []), 1980)
  assert.equal(resolveAvailableCalendarYear(2027, [1985, 2025, 2027]), 2027)
  assert.equal(resolveAvailableCalendarYear(1980, [1985, 2025, 2027]), 1985)
  assert.equal(resolveAvailableCalendarYear(2030, [1985, 2025, 2027]), 2027)
  assert.equal(resolveAvailableCalendarYear(2016, [1985, 2015, 2020, 2027]), 2015)
  assert.equal(resolveAvailableCalendarYear(2018, [1985, 2015, 2020, 2027]), 2020)
  assert.equal(resolveAvailableCalendarYear(2026, [2025, 2027]), 2027)
  assert.equal(resolveAvailableCalendarYear(2026, [2027, 2025]), 2027)
  assert.equal(resolveAvailableCalendarYear(2026, [2027, 1985, 2025]), 2027)
})

test('year fallback notice copy formats requested and resolved years in Korean and English', () => {
  const ko = formatExtraCopy(marketCalendarExtraCopy('ko').yearFallbackNotice, { requested: '2030', resolved: '2027' })
  assert.equal(ko, '요청한 2030년 일정은 공개 범위에 없어 가장 가까운 2027년 달력을 표시합니다.')
  const en = formatExtraCopy(marketCalendarExtraCopy('en').yearFallbackNotice, { requested: '2030', resolved: '2027' })
  assert.equal(en, 'The 2030 schedule is outside the published range; showing the nearest available year (2027).')
  assert.doesNotMatch(en, /[가-힣]/)
})

test('calendar selectors survive the document URL round trip, including held scopes', () => {
  const selected = { venue: 'nasdaq', year: 2027, month: 11, day: 19 } as const
  const search = calendarSelectionSearch(selected)
  assert.deepEqual(readCalendarSelection(new URLSearchParams(search.toString()), new Date(2026, 9, 19)), selected)
  assert.deepEqual(parseCalendarSelection(new URLSearchParams('venue=nasdaq&year=2027&month=11')), { ...selected, day: 1 })
  assert.deepEqual(readCalendarSelection(new URLSearchParams(), new Date(2026, 9, 19)), { venue: 'krx', year: 2026, month: 10, day: 1 })
})

test('calendar URL selection rejects malformed dates, extra keys and duplicate keys', () => {
  for (const search of [
    'venue=unknown&year=2027&month=11', 'venue=nasdaq&year=27&month=11',
    'venue=nasdaq&year=2027&month=13', 'venue=nasdaq&year=2027&month=11&day=31',
    'venue=nasdaq&year=2027&month=2&day=29', 'venue=nasdaq&year=2027&day=1',
    'venue=nasdaq&year=2027&month=11&venue=krx', 'venue=nasdaq&year=2027&month=11&note=private',
    'venue=nasdaq&year=2027&month=11&day=1&day=2', 'venue=nasdaq&year=2027&month=11&day=0',
  ]) {
    assert.equal(parseCalendarSelection(new URLSearchParams(search)), null, search)
    assert.equal(safeAnalyticsPage('/en/tools/market-calendar/', '?' + search), null, search)
  }
  assert.deepEqual(parseCalendarSelection(new URLSearchParams('venue=krx&year=2028&month=2&day=29')), { venue: 'krx', year: 2028, month: 2, day: 29 })
})

test('public calendar choices keep normal readiness while analytics metadata stays query-free', () => {
  for (const lang of ['ko', 'en']) {
    const page = safeAnalyticsPage(`/${lang}/tools/market-calendar/`, '?venue=nasdaq&year=2027&month=11&day=19')
    assert.deepEqual(page, { path: `/${lang}/tools/market-calendar/`, title: 'Worklazy Tools · tools · market-calendar' })
    assert.equal(safeAnalyticsPage(`/${lang}/tools/market-calendar/`, '?venue=nasdaq&year=2027&month=11#private', '#private'), null)
    assert.equal(safeAnalyticsPage(`/${lang}/tools/market-calendar/`, '?venue=nasdaq&year=2027&month=11&q=private'), null)
  }
})
