import { DateTime } from 'luxon'
import { dateDescriptions, dateReasonKeys, isWeekend, koreaSessionRange, sessionDetails, type CalendarTextKey } from './calendarDisplay.ts'
import type { CalendarManifest, CalendarRow, CalendarStatus, Venue } from './loadCalendar.ts'
import { formatExtraCopy, marketCalendarExtraCopy } from './marketCalendarExtraCopy.ts'
import { escapeIcsText, formatIcsAllDayProperty, formatIcsUtcTimestamp, joinIcsLines } from '../../utils/icsFormat.ts'

export type CalendarEventKind = 'closed' | 'early-close'
export type CalendarText = (key: CalendarTextKey, values?: Record<string, string | number>) => string

export interface MarketCalendarEvent {
  row: CalendarRow
  kind: CalendarEventKind
}

export interface AnnualCalendarEntry {
  row: CalendarRow
  date: string
  status: CalendarStatus
  descriptions: string[]
  sessions: { code: string; label: string; clock: string; korea: string | null }[]
}

export interface KstSessionStartChange {
  date: string
  previousDate: string
  from: string | null
  to: string | null
  previousOffset: number
  offset: number
}

export type CalendarIcsAvailability =
  | { enabled: true }
  | { enabled: false; reason: 'pending' | 'stale' | 'held' }

export function isoDateFromCompact(date: string): string {
  return `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`
}

export function calendarDayDiffCompact(fromDate: string, targetDate: string): number {
  const from = Date.UTC(Number(fromDate.slice(0, 4)), Number(fromDate.slice(4, 6)) - 1, Number(fromDate.slice(6, 8)))
  const target = Date.UTC(Number(targetDate.slice(0, 4)), Number(targetDate.slice(4, 6)) - 1, Number(targetDate.slice(6, 8)))
  return Math.round((target - from) / 86_400_000)
}

export function formatDdayBadge(days: number): string {
  if (days === 0) return 'D-Day'
  return days > 0 ? `D-${days}` : ''
}

function nextIsoDate(isoDate: string): string {
  const [year, month, day] = isoDate.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10)
}

export function kstDateStamp(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Seoul', calendar: 'gregory', numberingSystem: 'latn',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date)
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === type)?.value ?? ''
  return `${part('year')}${part('month')}${part('day')}`
}

export function calendarEventKind(row: CalendarRow): CalendarEventKind | null {
  if (isWeekend(row)) return null
  if (row.status === 'closed') return 'closed'
  if (row.status === 'open' && dateReasonKeys(row).includes('earlyClose')) return 'early-close'
  return null
}

export function isAnnualCalendarRow(row: CalendarRow): boolean {
  if (row.status === 'unknown') return true
  return calendarEventKind(row) !== null
}

function isExportableScope(manifest: CalendarManifest, venue: Venue, year: number): boolean {
  const scope = manifest.scopes.find(s => s.venue === venue && s.year === year)
  return scope?.included === true && scope.validity === 'valid'
}

export function upcomingMarketEvents(
  rows: readonly CalendarRow[],
  manifest: CalendarManifest,
  venue: Venue,
  fromDate: string,
  limit = 5,
): MarketCalendarEvent[] {
  return rows
    .filter(row => row.venue === venue && row.date >= fromDate &&
      isExportableScope(manifest, venue, Number(row.date.slice(0, 4))))
    .map(row => ({ row, kind: calendarEventKind(row) }))
    .filter((event): event is MarketCalendarEvent => event.kind !== null)
    .sort((left, right) => left.row.date.localeCompare(right.row.date))
    .slice(0, limit)
}

export function annualCalendarRows(rows: readonly CalendarRow[], venue: Venue, year: number): CalendarRow[] {
  const yearPrefix = String(year)
  return rows
    .filter(row => row.venue === venue && row.date.startsWith(yearPrefix) && isAnnualCalendarRow(row))
    .sort((left, right) => left.date.localeCompare(right.date))
}

export function annualCalendarEntries(
  rows: readonly CalendarRow[],
  venue: Venue,
  year: number,
  text: CalendarText,
  language: string,
): AnnualCalendarEntry[] {
  const nyseByDate = venue === 'nasdaq'
    ? new Map(rows.filter(row => row.venue === 'nyse').map(row => [row.date, row]))
    : null
  return annualCalendarRows(rows, venue, year).map(row => ({
    row,
    date: isoDateFromCompact(row.date),
    status: row.status,
    descriptions: dateDescriptions(row, text, nyseByDate?.get(row.date)),
    sessions: sessionDetails(row, text, language),
  }))
}

function regularSession(row: CalendarRow) {
  return row.sessions.find(session => session.code === 'regular' || session.code === 'main')
}

export function kstSessionStartChanges(
  rows: readonly CalendarRow[],
  venue: Venue,
  year: number,
  language: string,
): KstSessionStartChange[] {
  const yearPrefix = String(year)
  const entries = rows
    .filter(row => row.venue === venue && row.status === 'open' && row.date.startsWith(yearPrefix))
    .map(row => ({ row, session: regularSession(row) }))
    .filter((entry): entry is { row: CalendarRow; session: CalendarRow['sessions'][number] } => entry.session !== undefined)
    .sort((left, right) => left.row.date.localeCompare(right.row.date))
  const changes: KstSessionStartChange[] = []
  let previous: { row: CalendarRow; session: CalendarRow['sessions'][number]; offset: number } | null = null
  for (const { row, session } of entries) {
    const isoDate = isoDateFromCompact(row.date)
    const start = DateTime.fromISO(`${isoDate}T${session.start}`, { zone: session.tz })
    if (!start.isValid) continue
    if (previous && previous.offset !== start.offset) {
      changes.push({
        date: row.date,
        previousDate: previous.row.date,
        from: koreaSessionRange(previous.row.date, previous.session, language),
        to: koreaSessionRange(row.date, session, language),
        previousOffset: previous.offset,
        offset: start.offset,
      })
    }
    previous = { row, session, offset: start.offset }
  }
  return changes
}

export interface UpcomingKstChangePreview {
  date: string
  from: string | null
  to: string | null
  daysUntil: number
  text: string
}

export function upcomingKstSessionStartChanges(
  rows: readonly CalendarRow[],
  venue: Venue,
  fromDate: string,
  language: string,
  windowDays = 30,
): UpcomingKstChangePreview[] {
  const year = Number(fromDate.slice(0, 4))
  const changes = [
    ...kstSessionStartChanges(rows, venue, year, language),
    ...kstSessionStartChanges(rows, venue, year + 1, language),
  ]
  const template = marketCalendarExtraCopy(language).kstChange
  return changes
    .map(change => ({ change, daysUntil: calendarDayDiffCompact(fromDate, change.date) }))
    .filter(entry => entry.daysUntil >= 0 && entry.daysUntil <= windowDays)
    .sort((left, right) => left.change.date.localeCompare(right.change.date))
    .map(({ change, daysUntil }) => ({
      date: change.date,
      from: change.from,
      to: change.to,
      daysUntil,
      text: formatExtraCopy(template, {
        date: isoDateFromCompact(change.date), from: change.from ?? '', to: change.to ?? '',
      }),
    }))
}

export function calendarIcsAvailability(manifest: CalendarManifest, venue: Venue, year: number): CalendarIcsAvailability {
  const scope = manifest.scopes.find(s => s.venue === venue && s.year === year)
  if (!scope || !scope.included) return { enabled: false, reason: 'pending' }
  if (scope.validity === 'held') return { enabled: false, reason: 'held' }
  if (scope.validity === 'stale') return { enabled: false, reason: 'stale' }
  return { enabled: true }
}

export interface BuildCalendarIcsInput {
  manifest: CalendarManifest
  rows: readonly CalendarRow[]
  venue: Venue
  year: number
  language: string
  text: CalendarText
}

export function buildMarketCalendarIcs({ manifest, rows, venue, year, language, text }: BuildCalendarIcsInput): string {
  const availability = calendarIcsAvailability(manifest, venue, year)
  if (!availability.enabled) throw new Error(`Calendar export unavailable: ${availability.reason}`)
  const extra = marketCalendarExtraCopy(language)
  const yearPrefix = String(year)
  const nyseByDate = venue === 'nasdaq'
    ? new Map(rows.filter(row => row.venue === 'nyse').map(row => [row.date, row]))
    : null
  const events = rows
    .filter(row => row.venue === venue && row.date.startsWith(yearPrefix))
    .map(row => ({ row, kind: calendarEventKind(row) }))
    .filter((event): event is MarketCalendarEvent => event.kind !== null)
    .sort((left, right) => left.row.date.localeCompare(right.row.date))
  const stamp = formatIcsUtcTimestamp(new Date(manifest.created_at))
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Worklazy Tools//Market Calendar//EN',
    'CALSCALE:GREGORIAN',
  ]
  for (const { row, kind } of events) {
    const isoDate = isoDateFromCompact(row.date)
    const descriptions = dateDescriptions(row, text, nyseByDate?.get(row.date))
    const summary = `${venue.toUpperCase()} · ${descriptions.join(' / ')}`
    const description = [descriptions.join(' / '), extra.icsNotice, manifest.created_at].join('\n')
    lines.push(
      'BEGIN:VEVENT',
      `UID:worklazy-market-${venue}-${row.date}-${kind}@worklazy.net`,
      `DTSTAMP:${stamp}`,
      formatIcsAllDayProperty('DTSTART', isoDate),
      formatIcsAllDayProperty('DTEND', nextIsoDate(isoDate)),
      `SUMMARY:${escapeIcsText(summary)}`,
      `DESCRIPTION:${escapeIcsText(description)}`,
      'END:VEVENT',
    )
  }
  lines.push('END:VCALENDAR')
  return joinIcsLines(lines)
}

export function marketCalendarIcsFilename(venue: Venue, year: number): string {
  return `market-calendar-${venue}-${year}.ics`
}
