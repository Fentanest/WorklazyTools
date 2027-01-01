import { DateTime } from 'luxon'
import { type CalendarRow, type Venue } from './loadCalendar.ts'
import type { TranslationResources } from '../../i18n/resources.ts'
import publicationCopy from './publicationCopy.json' with { type: 'json' }

export type CalendarTextKey = keyof TranslationResources['features']['marketCalendar']
const normalizeCopy = (value: string) => value.normalize('NFC').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase()
const exactCopy = Object.fromEntries(Object.entries(publicationCopy.exact).map(([value, key]) => [normalizeCopy(value), key])) as Record<string, CalendarTextKey | null>
const prefixCopy = Object.entries(publicationCopy.prefix).map(([prefix, key]) => [normalizeCopy(prefix), key] as [string, CalendarTextKey | null])
const patternCopy = publicationCopy.patterns.map(({ pattern, key }) => [new RegExp(pattern, 'iu'), key] as [RegExp, CalendarTextKey | null])

// null is an explicit decision to hide a publisher-process record. undefined
// means it has not been reviewed; publication coverage must reject that case.
export function publicationTextKey(value: string): CalendarTextKey | null | undefined {
  const normalized = normalizeCopy(value)
  if (Object.hasOwn(exactCopy, normalized)) return exactCopy[normalized]
  const prefix = prefixCopy.find(([prefix]) => normalized.startsWith(prefix))
  if (prefix) return prefix[1]
  if (normalized.startsWith('특수일:')) return publicationTextKey(normalized.slice(4).trim())
  return patternCopy.find(([pattern]) => pattern.test(normalized))?.[1]
}
export const hasPublicationTextMapping = (value: string) => publicationTextKey(value) !== undefined

// Guidance-sentence keys are declared once in publicationCopy.json. A text's
// kind is decided only by this set, never by which slot it came from.
// Day-name keys (every mapped key not in this set) merge across slots like
// main; guidance keys render verbatim after the day-name lines.
const guidanceKeys = new Set<CalendarTextKey>(publicationCopy.guidance as CalendarTextKey[])
const isGuidanceKey = (key: CalendarTextKey) => guidanceKeys.has(key)

// Nasdaq annual-calendar legends carry no holiday name; the same-date NYSE row
// holds the translatable name. Display only, never written back to publication.
const nasdaqGenericLegends = new Set(['exchange holiday', 'market close at 1pm et'])
const nonHolidayKeys: ReadonlySet<CalendarTextKey> = new Set(['earlyClose', 'weekend', 'yearOpen', 'noPreMarket'])
export function nyseHolidayNameKey(nasdaqRow: CalendarRow | undefined, nyseRow: CalendarRow | undefined): CalendarTextKey | null {
  if (!nasdaqRow || !nyseRow) return null
  if (nasdaqRow.venue !== 'nasdaq' || nyseRow.venue !== 'nyse' || nasdaqRow.date !== nyseRow.date) return null
  if (!nasdaqRow.special || !nasdaqGenericLegends.has(normalizeCopy(nasdaqRow.special))) return null
  if (nyseRow.status !== 'closed' || !nyseRow.special) return null
  const key = publicationTextKey(nyseRow.special)
  return typeof key === 'string' && !nonHolidayKeys.has(key) ? key : null
}

type Translate = (key: CalendarTextKey, values?: Record<string, string | number>) => string
export const displayClock = (value: string) => value.replace(/^(\d{2}:\d{2}):00$/, '$1')

export function sessionClockRange(session: CalendarRow['sessions'][number], text: Translate): string {
  const start = displayClock(session.start)
  const startLabel = session.code === 'overnight' ? text('previousDayTime', { time: start }) : start
  return `${startLabel}–${displayClock(session.end)}`
}

// Weekend status comes from the UTC weekday, for every year. KRX traded on
// Saturdays until 1998-12-05, so earlier Saturday closures are holidays, not weekends.
export const isWeekend = (row: Pick<CalendarRow, 'date' | 'venue'>) => {
  const day = new Date(`${row.date.slice(0, 4)}-${row.date.slice(4, 6)}-${row.date.slice(6, 8)}T00:00:00Z`).getUTCDay()
  return day === 0 || (day === 6 && !(row.venue === 'krx' && row.date <= '19981205'))
}

export function dateReasonKeys(row: CalendarRow): CalendarTextKey[] {
  if (row.status === 'unknown') return []
  const keys = [row.special, row.reason, ...row.notes]
    .filter((v): v is string => Boolean(v))
    .map(publicationTextKey)
    .filter((v): v is CalendarTextKey => typeof v === 'string' && !isGuidanceKey(v))
  if (row.status === 'closed' && isWeekend(row)) keys.push('weekend')
  return [...new Set(keys)].filter(key => row.status === 'open' || !['earlyClose', 'noPreMarket', 'yearOpen'].includes(key))
}

// Undecided special/reason texts are shown in the day-name slot instead of
// being dropped. Undecided notes are handled by dateNoteLines.
function dateRawReasons(row: CalendarRow): string[] {
  if (row.status === 'unknown') return []
  return [...new Set([row.special, row.reason].filter((v): v is string => Boolean(v)).filter(v => publicationTextKey(v) === undefined))]
}

// Guidance sentences (any slot) plus undecided notes, in row order. Day-name
// keys never appear here; hidden (null) texts stay hidden.
export function dateNoteLines(row: CalendarRow, text: Translate): string[] {
  if (row.status === 'unknown') return []
  const slots = [
    ...[row.special, row.reason].filter((v): v is string => Boolean(v)).map(value => ({ value, guidanceSlot: false })),
    ...row.notes.filter((v): v is string => Boolean(v)).map(value => ({ value, guidanceSlot: true })),
  ]
  const lines = slots.flatMap(({ value, guidanceSlot }) => {
    const key = publicationTextKey(value)
    if (key === null) return []
    if (typeof key === 'string') return isGuidanceKey(key) ? [text(key)] : []
    return guidanceSlot ? [value] : []
  })
  return [...new Set(lines)]
}

// The calendar dot marks day-name days only: mapped day names, undecided
// special/reason texts, or a same-day NYSE holiday reference. Guidance-only
// days and hidden internal records are unmarked.
export function dateHasSpecialMark(row: CalendarRow, nyseRow?: CalendarRow): boolean {
  if (row.status === 'unknown') return false
  if (dateReasonKeys(row).length > 0 || dateRawReasons(row).length > 0) return true
  return nyseHolidayNameKey(row, nyseRow) !== null
}

export function dateDescriptions(row: CalendarRow | undefined, text: Translate, nyseRow?: CalendarRow): string[] {
  if (!row || row.status === 'unknown') return [text('unknown')]
  const result: string[] = []
  const reasons = dateReasonKeys(row)
  const rawReasons = dateRawReasons(row)
  // No day-name lines (mapped names or undecided special/reason): the day's
  // own status heads the description on both closed and open days, so the
  // bold first line is never a guidance sentence.
  if (reasons.length === 0 && rawReasons.length === 0) {
    result.push(text(row.status === 'closed' ? 'closedDetail' : 'openDetail'))
  } else {
    result.push(...reasons.flatMap(key => {
      if (key === 'earlyClose') {
        if (row.status !== 'open') return []
        const end = row.sessions.find(s => s.code === 'regular' || s.code === 'main')?.end
        const zone = text(row.venue === 'nyse' || row.venue === 'nasdaq' ? 'newYorkTime' : 'koreaTime')
        return [end ? text('earlyCloseAt', { time: displayClock(end), zone }) : text('earlyClose')]
      }
      if (key === 'noPreMarket' && row.status !== 'open') return []
      const reason = text(key)
      return [row.status === 'closed' && key !== 'yearOpen' ? text('closedFor', { reason }) : reason]
    }))
    result.push(...rawReasons.map(raw => row.status === 'closed' ? text('closedFor', { reason: raw }) : raw))
  }
  result.push(...dateNoteLines(row, text))
  if (result.length === 0) result.push(text(row.status === 'closed' ? 'closedDetail' : 'openDetail'))
  const nyseKey = nyseHolidayNameKey(row, nyseRow)
  if (nyseKey) {
    const reference = text('nyseHolidayReference', { reason: text(nyseKey) })
    if (!result.includes(reference)) result.push(reference)
  }
  return result
}

export function formatLastUpdated(value: string, language: string): string | null {
  const date = DateTime.fromISO(value, { setZone: true })
  if (!date.isValid) return null
  // Read only numeric Gregorian fields: small-ICU may return English day periods
  // for Korean, and textual month names/separators also vary by ICU version.
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Seoul', calendar: 'gregory', numberingSystem: 'latn',
    year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date.toJSDate())
  const number = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(part => part.type === type)?.value)
  const year = number('year'), month = number('month'), day = number('day')
  const hour = number('hour') % 24, minute = String(number('minute')).padStart(2, '0')
  const clock = `${hour % 12 || 12}:${minute}`
  if (language.startsWith('ko')) return `${year}년 ${month}월 ${day}일 ${hour < 12 ? '오전' : '오후'} ${clock} (한국 시간)`
  const monthName = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][month - 1]
  return `${monthName} ${day}, ${year}, ${clock} ${hour < 12 ? 'AM' : 'PM'} KST`
}

export function koreaSessionRange(date: string, session: CalendarRow['sessions'][number], language: string): string | null {
  if (session.tz === 'Asia/Seoul') return null
  const isoDate = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`
  let start = DateTime.fromISO(`${isoDate}T${session.start}`, { zone: session.tz })
  let end = DateTime.fromISO(`${isoDate}T${session.end}`, { zone: session.tz })
  if (!start.isValid || !end.isValid) return null
  if (session.code === 'overnight') start = start.minus({ days: 1 })
  else if (end < start) end = end.plus({ days: 1 })
  const precision = start.second || end.second ? 'HH:mm:ss' : 'HH:mm'
  const ko = language.startsWith('ko'), pattern = ko ? `M월 d일 ${precision}` : `MMM d, ${precision}`
  const from = start.setZone('Asia/Seoul').setLocale(ko ? 'ko' : 'en'), to = end.setZone('Asia/Seoul').setLocale(ko ? 'ko' : 'en')
  return `${from.toFormat(pattern)}–${to.toFormat(from.hasSame(to, 'day') ? precision : pattern)}`
}

const modifiedHoursReasonKeys = new Set<CalendarTextKey>(['earlyClose', 'yearOpen', 'csatDayLabel', 'noPreMarket'])
const sessionSignature = (row: CalendarRow) => sortSessions(row.sessions).map(s => `${s.code}:${s.start}-${s.end}`).join('|')
const normalSessionSignatures = new WeakMap<readonly CalendarRow[], Map<Venue, Set<string>>>()

function openSessionSignatures(venueRows: readonly CalendarRow[], venue: Venue): Set<string> {
  let byVenue = normalSessionSignatures.get(venueRows)
  if (!byVenue) {
    byVenue = new Map()
    normalSessionSignatures.set(venueRows, byVenue)
  }
  const cached = byVenue.get(venue)
  if (cached) return cached
  const openRows = venueRows
    .filter(item => item.venue === venue && item.status === 'open')
    .sort((a, b) => a.date.localeCompare(b.date))
  const normal = new Set<string>()
  let runSignature = ''
  let runLength = 0
  for (const item of openRows) {
    const signature = sessionSignature(item)
    if (signature === runSignature) runLength += 1
    else {
      runSignature = signature
      runLength = 1
    }
    if (runLength >= 5) normal.add(signature)
  }
  if (normal.size === 0 && openRows.length >= 2) {
    const counts = new Map<string, number>()
    for (const item of openRows) {
      const signature = sessionSignature(item)
      counts.set(signature, (counts.get(signature) ?? 0) + 1)
    }
    let topSignature: string | null = null
    let topCount = 0
    let tied = false
    for (const [signature, count] of counts) {
      if (count > topCount) {
        topSignature = signature
        topCount = count
        tied = false
      } else if (count === topCount) tied = true
    }
    if (topSignature !== null && !tied && topCount > openRows.length / 2) normal.add(topSignature)
  }
  byVenue.set(venue, normal)
  return normal
}

export function dateHasModifiedHours(row: CalendarRow, venueRows?: readonly CalendarRow[]): boolean {
  if (row.status !== 'open') return false
  if (dateReasonKeys(row).some(key => modifiedHoursReasonKeys.has(key))) return true
  if (!venueRows) return false
  const normal = openSessionSignatures(venueRows, row.venue)
  if (normal.size > 0) return !normal.has(sessionSignature(row))
  const openCount = venueRows.reduce((count, item) => count + (item.venue === row.venue && item.status === 'open' ? 1 : 0), 0)
  return openCount >= 2
}

// Display transformations only; keep the published rows unchanged.
export function sortSessions(sessions: CalendarRow['sessions']) {
  return [...sessions].sort((a, b) =>
    Number(b.code === 'overnight') - Number(a.code === 'overnight') || a.start.localeCompare(b.start))
}

type SessionNameKey = 'openingAuction' | 'regularSession' | 'closingAuction' | 'preMarket' | 'mainMarket' | 'afterMarket' | 'overnightSession'
const sessionNames: Partial<Record<string, SessionNameKey>> = {
  'krx:opening_auction': 'openingAuction',
  'krx:regular': 'regularSession',
  'krx:closing_auction': 'closingAuction',
  'nxt:pre': 'preMarket',
  'nxt:main': 'mainMarket',
  'nxt:after': 'afterMarket',
  'nyse:regular': 'regularSession',
  'nasdaq:regular': 'regularSession',
  'nasdaq:overnight': 'overnightSession',
}

export const sessionNameKey = (venue: Venue, code: string) => sessionNames[`${venue}:${code}`]

export function sessionDetails(row: CalendarRow, text: Translate, language: string) {
  const details: { code: string; label: string; clock: string; korea: string | null }[] = []
  for (const session of sortSessions(row.sessions)) {
    const clock = sessionClockRange(session, text)
    const previous = details.at(-1)
    if (row.venue === 'krx' && session.code === 'regular' && previous?.code === 'regular') {
      previous.clock += ` · ${clock}`
      continue
    }
    details.push({
      code: session.code,
      label: text(sessionNameKey(row.venue, session.code) ?? 'otherSession'),
      clock,
      korea: koreaSessionRange(row.date, session, language),
    })
  }
  return details
}
