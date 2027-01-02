import { venues, type Venue } from './loadCalendar.ts'

export type CalendarViewMode = 'monthly' | 'annual'

export interface CalendarSelection { venue: Venue; year: number; month: number; day: number; view?: CalendarViewMode }

export function moveCalendarSelection(selection: CalendarSelection, months: number, years: readonly number[]): CalendarSelection | null {
  const date = new Date(Date.UTC(selection.year, selection.month - 1 + months, 1))
  const year = date.getUTCFullYear()
  return years.includes(year) ? { ...selection, year, month: date.getUTCMonth() + 1, day: 1 } : null
}

export function resolveAvailableCalendarYear(yearChoice: number, years: readonly number[]): number {
  if (years.length === 0 || years.includes(yearChoice)) return yearChoice
  let best = years[0]
  for (const candidate of years) {
    const distance = Math.abs(candidate - yearChoice)
    const bestDistance = Math.abs(best - yearChoice)
    if (distance < bestDistance || (distance === bestDistance && candidate > best)) best = candidate
  }
  return best
}

// Public schedule selectors only. Reject unknown/duplicate keys rather than
// allowing arbitrary URL content through the shared readiness/analytics gate.
export function parseCalendarSelection(parameters: URLSearchParams): CalendarSelection | null {
  const keys = ['venue', 'year', 'month', 'day', 'view']
  if (![3, 4, 5].includes(parameters.size) || [...parameters.keys()].some(key => !keys.includes(key)) ||
    keys.some(key => parameters.getAll(key).length > 1)) return null
  const venue = parameters.get('venue')
  const year = parameters.get('year') ?? ''
  const month = parameters.get('month') ?? ''
  const day = parameters.get('day') ?? '1'
  const view = parameters.get('view')
  if (!venues.includes(venue as Venue) || !/^[1-9]\d{3}$/.test(year) ||
    !/^(?:[1-9]|1[0-2])$/.test(month) || !/^(?:[1-9]|[12]\d|3[01])$/.test(day) ||
    Number(day) > new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate() ||
    (view !== null && view !== 'monthly' && view !== 'annual')) return null
  return { venue: venue as Venue, year: Number(year), month: Number(month), day: Number(day), ...(view ? { view } : {}) }
}

export function parseCalendarViewOnly(parameters: URLSearchParams): CalendarViewMode | null {
  if (parameters.size !== 1 || parameters.getAll('view').length !== 1) return null
  const view = parameters.get('view')
  return view === 'annual' || view === 'monthly' ? view : null
}

export function isAllowedCalendarSearch(parameters: URLSearchParams): boolean {
  return parseCalendarSelection(parameters) !== null || parseCalendarViewOnly(parameters) !== null
}

export function readCalendarSelection(parameters: URLSearchParams, date: Date): CalendarSelection {
  const parsed = parseCalendarSelection(parameters)
  if (parsed) return parsed
  const view = parseCalendarViewOnly(parameters)
  return { venue: 'krx', year: date.getFullYear(), month: date.getMonth() + 1, day: 1, ...(view ? { view } : {}) }
}

export function calendarSelectionSearch(selection: CalendarSelection): URLSearchParams {
  const parameters = new URLSearchParams({ venue: selection.venue, year: String(selection.year), month: String(selection.month), day: String(selection.day) })
  if (selection.view === 'annual') parameters.set('view', 'annual')
  return parameters
}
