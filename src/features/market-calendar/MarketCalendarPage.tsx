import { ToolIntro } from "../../components/ToolIntro";
import { useEffect, useLayoutEffect, useState } from 'react'
import { setAdIneligible } from '../../app/adEligibility'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router-dom'
import { PageHeader, SectionCard } from '../../components/ui'
import { UtilityPage } from '../../components/UtilitySurface'
import { ToolGuideWrapper } from '../../components/ToolGuideWrapper'
import type { TranslationResources } from '../../i18n/resources'
import { loadCalendar, shouldWarnOld, venues, type Venue, type CalendarRow, type CalendarView } from './loadCalendar'
import { dateDescriptions, dateHasModifiedHours, dateHasSpecialMark, formatLastUpdated, sessionDetails } from './calendarDisplay'
import { calendarSelectionSearch, moveCalendarSelection, parseCalendarSelection, readCalendarSelection, resolveAvailableCalendarYear, type CalendarSelection, type CalendarViewMode } from './calendarSelection'
import { annualCalendarEntries, buildMarketCalendarIcs, calendarDayDiffCompact, calendarIcsAvailability, formatDdayBadge, isoDateFromCompact, kstDateStamp, kstSessionStartChanges, marketCalendarIcsFilename, upcomingKstSessionStartChanges, upcomingMarketEvents } from './marketCalendarAnnual'
import { formatExtraCopy, marketCalendarExtraCopy, marketCalendarSummaryEmptyCopy } from './marketCalendarExtraCopy'
import './market-calendar.css'

export function MarketCalendarPage() {
  const { t, i18n } = useTranslation('features')
  const text = (key: keyof TranslationResources['features']['marketCalendar'], values?: Record<string, string | number>) => t(`marketCalendar.${key}`, values)
  const extra = marketCalendarExtraCopy(i18n.language)
  const [view, setView] = useState<CalendarView>({ status: 'loading' })
  const [defaultDate] = useState(() => new Date())
  const [parameters, setParameters] = useSearchParams()
  const selection = readCalendarSelection(parameters, defaultDate)
  const explicitSelection = parseCalendarSelection(parameters)
  const { venue, year: yearChoice, month, day } = selection
  const viewMode: CalendarViewMode = selection.view ?? 'monthly'
  const [reload, setReload] = useState(0)
  // Refresh the elapsed-time warning even when this page stays open.
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    setView({ status: 'loading' })
    void loadCalendar(`${import.meta.env.BASE_URL}data/market-calendar/v2/`, controller.signal)
      .then(result => { if (!controller.signal.aborted) setView(result) })
      .catch(() => { if (!controller.signal.aborted) setView({ status: 'error' }) })
    return () => controller.abort()
  }, [reload])

  const manifest = view.status === 'ready' ? view.manifest : null
  const years = manifest?.files.map(file => file.year) ?? []
  const year = resolveAvailableCalendarYear(yearChoice, years)
  // Commit the public selection to the URL in the same navigation that renders
  // its unavailable marker. The common ad document replacement retains this URL.
  const select = (next: Partial<CalendarSelection>) => setParameters(calendarSelectionSearch({ ...selection, year, ...next }), { replace: true })
  const scope = manifest?.scopes.find(s => s.venue === venue && s.year === year)
  const rows = view.status === 'ready' ? view.rows.filter(r => r.venue === venue && r.date.startsWith(`${year}${String(month).padStart(2, '0')}`)) : []
  const adIneligible = view.status !== 'ready' || !scope?.included || scope.validity === 'held' || rows.length === 0
  useLayoutEffect(() => {
    setAdIneligible('marketCalendarUnpublished', adIneligible)
    return () => setAdIneligible('marketCalendarUnpublished', false)
  }, [adIneligible])
  const byDay = new Map(rows.map(row => [Number(row.date.slice(6)), row]))
  const nyseByDay = view.status === 'ready' && venue === 'nasdaq'
    ? new Map(view.rows.filter(r => r.venue === 'nyse' && r.date.startsWith(`${year}${String(month).padStart(2, '0')}`)).map(row => [Number(row.date.slice(6)), row]))
    : new Map<number, CalendarRow>()
  const selected = byDay.get(day)
  const nyseSameDay = view.status === 'ready' && venue === 'nasdaq'
    ? view.rows.find(row => row.venue === 'nyse' && row.date === selected?.date)
    : undefined
  const descriptions = dateDescriptions(selected, text, nyseSameDay)
  const updated = manifest ? formatLastUpdated(manifest.created_at, i18n.language) : null
  const warnings = [...new Set([
    explicitSelection !== null && years.length > 0 && year !== explicitSelection.year
      ? formatExtraCopy(extra.yearFallbackNotice, { requested: String(explicitSelection.year), resolved: String(year) })
      : null,
    (!scope || !scope.included || scope.validity === 'held') ? text('pendingScope') : scope.validity === 'stale' ? text('stale') : null,
    scope && shouldWarnOld(scope, now) ? text('old') : null,
  ].filter((value): value is string => Boolean(value)))]
  const date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  const count = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const offset = new Date(Date.UTC(year, month - 1, 1)).getUTCDay()
  const weekdays = Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(i18n.language, { weekday: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 0, 4 + i))))
  const monthTitle = new Intl.DateTimeFormat(i18n.language, { year: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, 1)))
  const todayStamp = kstDateStamp(new Date(now))
  const summaryEvents = view.status === 'ready' && manifest
    ? upcomingMarketEvents(view.rows, manifest, venue, todayStamp, 5)
    : []
  const upcomingKstPreview = view.status === 'ready'
    ? upcomingKstSessionStartChanges(view.rows, venue, todayStamp, i18n.language)[0] ?? null
    : null
  const nyseByDate = view.status === 'ready' && venue === 'nasdaq'
    ? new Map(view.rows.filter(row => row.venue === 'nyse').map(row => [row.date, row]))
    : null
  const describeRow = (row: CalendarRow) => dateDescriptions(row, text, nyseByDate?.get(row.date))
  const eventLine = (row: CalendarRow) => `${venue.toUpperCase()} · ${isoDateFromCompact(row.date)} · ${describeRow(row).join(' / ')}`
  const annualEntries = view.status === 'ready' ? annualCalendarEntries(view.rows, venue, year, text, i18n.language) : []
  const kstChanges = view.status === 'ready' ? kstSessionStartChanges(view.rows, venue, year, i18n.language) : []
  const icsAvailability = manifest ? calendarIcsAvailability(manifest, venue, year) : null
  const icsDisabledText = icsAvailability && !icsAvailability.enabled
    ? icsAvailability.reason === 'stale' ? extra.icsDisabledStale
      : icsAvailability.reason === 'held' ? extra.icsDisabledHeld : extra.icsDisabledPending
    : null
  const previousYear = viewMode === 'annual' ? moveCalendarSelection({ ...selection, year }, -12, years) : null
  const nextYear = viewMode === 'annual' ? moveCalendarSelection({ ...selection, year }, 12, years) : null
  const downloadIcs = () => {
    if (!manifest || !icsAvailability?.enabled || view.status !== 'ready') return
    const content = buildMarketCalendarIcs({ manifest, rows: view.rows, venue, year, language: i18n.language, text })
    const url = URL.createObjectURL(new Blob([content], { type: 'text/calendar;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = marketCalendarIcsFilename(venue, year)
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  }

  return <UtilityPage toolId="market-calendar" adState={adIneligible ? view.status === "loading" ? "pending" : "unavailable" : "ready"}><div className="market-calendar space-y-6">
    <PageHeader intro={<ToolIntro toolId="market-calendar" guideSlug="market-calendar" />} eyebrow={text('eyebrow')} title={text('title')} description={text('description')}>
      <button className="mcal-control" onClick={() => {
        setAdIneligible('marketCalendarUnpublished', true)
        setView({ status: 'loading' })
        setReload(n => n + 1)
      }}>{text('reload')}</button>
    </PageHeader>
    {view.status !== 'ready' ? <SectionCard title={text(view.status === 'loading' ? 'loading' : 'missing')}>
      {view.status !== 'loading' && <p>{text(view.status === 'error' ? 'error' : 'empty')}</p>}
    </SectionCard> : <>
      <SectionCard title={text('calendar')}>
        <div className="mcal-controls">
          <label>{text('venue')}<select className="mcal-control" value={venue} onChange={e => select({ venue: e.target.value as Venue })}>
            {venues.map(v => <option key={v} value={v}>{v.toUpperCase()}</option>)}
          </select></label>
          <div className="mcal-view-toggle" role="group" aria-label={extra.viewToggleLabel}>
            <button type="button" className="mcal-control mcal-view-button" aria-pressed={viewMode === 'monthly'} onClick={() => select({ view: 'monthly' })}>{extra.monthlyView}</button>
            <button type="button" className="mcal-control mcal-view-button" aria-pressed={viewMode === 'annual'} onClick={() => select({ view: 'annual' })}>{extra.annualView}</button>
          </div>
        </div>
        {warnings.map(warning => <p key={warning} role="status" className="mcal-warning">{warning}</p>)}
        {upcomingKstPreview && <p className="mcal-kst-preview" role="note" data-testid="mcal-kst-change-preview">{upcomingKstPreview.text}</p>}
        <div className="mcal-summary">
          {summaryEvents.length > 0 ? <>
            <p className="mcal-next-event"><span className="mcal-dday" data-testid="mcal-dday">{formatDdayBadge(calendarDayDiffCompact(todayStamp, summaryEvents[0].row.date))}</span> <strong>{extra.summaryNext}</strong> · {eventLine(summaryEvents[0].row)}</p>
            <h3>{extra.summaryUpcoming}</h3>
            <ul>{summaryEvents.map(({ row, kind }) => <li key={`${row.date}-${kind}`}>
              <button type="button" className="mcal-event-button" onClick={() => select({
                year: Number(row.date.slice(0, 4)), month: Number(row.date.slice(4, 6)), day: Number(row.date.slice(6, 8)), view: 'monthly',
              })}>{eventLine(row)}</button>
            </li>)}</ul>
          </> : <p className="mcal-summary-empty">{marketCalendarSummaryEmptyCopy(i18n.language, scope)}</p>}
        </div>
        {kstChanges.length > 0 && <div className="mcal-kst-changes" role="note">
          {kstChanges.map(change => <p key={change.date}>{formatExtraCopy(extra.kstChange, {
            date: isoDateFromCompact(change.date), from: change.from ?? '', to: change.to ?? '',
          })}</p>)}
        </div>}
        <p className="mb-3 text-sm text-muted-foreground">{text('localDates')}</p>
        {viewMode === 'annual' ? <>
          <div className="mcal-year-nav" role="group" aria-label={extra.yearNavLabel}>
            <button type="button" className="mcal-control" disabled={!previousYear} onClick={() => { if (previousYear) select({ year: previousYear.year, month: 1, day: 1 }) }}>
              ‹ {text('previousYear')}
            </button>
            <strong>{year}</strong>
            <button type="button" className="mcal-control" disabled={!nextYear} onClick={() => { if (nextYear) select({ year: nextYear.year, month: 1, day: 1 }) }}>
              {text('nextYear')} ›
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="mcal-annual">
              <caption>{venue.toUpperCase()} · {year}</caption>
              <thead><tr>
                <th scope="col">{extra.dateColumn}</th>
                <th scope="col">{extra.statusColumn}</th>
                <th scope="col">{extra.detailColumn}</th>
                <th scope="col">{extra.koreaSessionColumn}</th>
              </tr></thead>
              <tbody>{annualEntries.map(entry => {
                const modifiedHours = entry.status === 'open' && view.status === 'ready' && dateHasModifiedHours(entry.row, view.rows)
                return <tr key={entry.row.date} className={`mcal-annual-${entry.status}${modifiedHours ? ' mcal-annual-hours-changed' : ''}`}>
                <td><button type="button" className="mcal-event-button" onClick={() => select({
                  year: Number(entry.row.date.slice(0, 4)), month: Number(entry.row.date.slice(4, 6)), day: Number(entry.row.date.slice(6, 8)), view: 'monthly',
                })}>{entry.date}</button></td>
                <td>{text(entry.status)}</td>
                <td>{entry.descriptions.map((description, i) => <p key={description} className={i === 0 ? 'font-bold' : undefined}>{description}</p>)}</td>
                <td>{entry.sessions.length === 0 ? extra.noSessions : entry.sessions.map((session, i) =>
                  <span key={i} className="block"><strong>{session.label}</strong> · {session.korea ?? session.clock}</span>)}</td>
              </tr>
              })}</tbody>
            </table>
          </div>
        </> : <>
          <div className="mcal-nav" role="group" aria-label={text('calendar')}>
            {([-12, -1, 0, 1, 12] as const).map(months => {
              if (months === 0) return <strong key={months} className="mcal-month-title" aria-live="polite" aria-atomic="true">{monthTitle}</strong>
              const next = moveCalendarSelection({ ...selection, year }, months, years)
              const label = text(months === -12 ? 'previousYear' : months === -1 ? 'previousMonth' : months === 1 ? 'nextMonth' : 'nextYear')
              return <button key={months} type="button" className="mcal-control mcal-nav-button" aria-label={label} title={label} disabled={!next} onClick={() => { if (next) select(next) }}>
                <span aria-hidden="true">{months === -12 ? '«' : months === -1 ? '‹' : months === 1 ? '›' : '»'}</span>
              </button>
            })}
          </div>
          <ul className="mcal-legend" aria-label={extra.legendLabel}>
            <li className="mcal-legend-item"><span className="mcal-legend-swatch mcal-open" aria-hidden="true" />{extra.legendOpen}</li>
            <li className="mcal-legend-item"><span className="mcal-legend-swatch mcal-open mcal-hours-changed" aria-hidden="true" />{extra.legendHoursChanged}</li>
            <li className="mcal-legend-item"><span className="mcal-legend-swatch mcal-closed" aria-hidden="true" />{extra.legendClosed}</li>
            <li className="mcal-legend-item"><span className="mcal-legend-swatch mcal-unknown" aria-hidden="true" />{extra.legendUnknown}</li>
          </ul>
          <table className="mcal-grid">
            <caption>{venue.toUpperCase()} · {year}-{String(month).padStart(2, '0')}</caption>
            <thead><tr>{weekdays.map((label, i) => <th scope="col" key={i}>{label}</th>)}</tr></thead>
            <tbody>{Array.from({ length: Math.ceil((offset + count) / 7) }, (_, week) => <tr key={week}>
              {Array.from({ length: 7 }, (_, column) => {
                const d = week * 7 + column - offset + 1
                const row = byDay.get(d)
                const modifiedHours = Boolean(row && view.status === 'ready' && dateHasModifiedHours(row, view.rows))
                return <td key={column}>{d > 0 && d <= count && <button
                  className={`mcal-day mcal-${row?.status ?? 'missing'}${modifiedHours ? ' mcal-hours-changed' : ''}`} aria-pressed={d === day}
                  aria-label={`${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')} ${modifiedHours ? extra.hoursChangedAria : text(row?.status ?? 'missing')}`}
                  onClick={() => select({ day: d })}><strong>{d}</strong><span>{modifiedHours ? extra.hoursChangedShort : text(!row ? 'missingShort' : row.status === 'unknown' ? 'unknownShort' : row.status)}</span>{row && dateHasSpecialMark(row, nyseByDay.get(d)) && <span className="mcal-special">•</span>}</button>}</td>
              })}
            </tr>)}</tbody>
          </table>
        </>}
        <div className="mcal-export">
          <button type="button" className="mcal-control" disabled={!icsAvailability?.enabled} onClick={downloadIcs}>{extra.icsDownload}</button>
          <p className="text-sm text-muted-foreground">{extra.icsDescription}</p>
          {icsDisabledText && <p role="status" className="mcal-warning">{icsDisabledText}</p>}
        </div>
      </SectionCard>
      <SectionCard title={`${date} · ${venue.toUpperCase()}`}>
        <div aria-live="polite" className="space-y-4 mcal-detail">
          {descriptions.map((description, i) => <p key={description} className={i === 0 ? 'font-bold' : undefined}>{description}</p>)}
          {selected && <>
            {selected.status === 'open' && selected.sessions.length > 0 && <><h3>{text('sessions')} · {text(venue === 'nyse' || venue === 'nasdaq' ? 'newYorkTime' : 'koreaTime')}</h3>
            <ul className="space-y-2">{sessionDetails(selected, text, i18n.language).map(({ label, clock, korea }, i) =>
              <li key={i}>
                <strong>{label}</strong> · {clock}
                {korea && <span className="block text-sm text-muted-foreground">{text('koreaTime')} · {korea}</span>}
              </li>
            )}</ul></>}
          </>}
        </div>
      </SectionCard>
      {updated && <p className="mcal-metadata text-sm text-muted-foreground"><time dateTime={manifest!.created_at}>{text('updated', { time: updated })}</time></p>}
    </>}
    <ToolGuideWrapper slug="market-calendar" />
  </div></UtilityPage>
}
