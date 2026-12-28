import { ToolIntro } from "../../components/ToolIntro";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { PageHeader, SegmentedControl } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { PostActionRetentionBar } from "../../components/PostActionRetentionBar";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { UtilityInput, UtilityPage } from "../../components/UtilitySurface";
import { consumeFormHandoff, validateWorkFormHandoffData, type FormHandoffSource } from "../../app/formHandoff";
import { useWorkDesk, workDeskStore } from "../../app/workDeskStore";
import type { WorkProfile } from "../../app/workDeskTypes";
import { calculateAnnualLeave, calculateBusinessDays, parseCustomHolidays, seoulToday, validateWorkDate } from "./workCalculator";
import type { AnnualLeaveResult, BusinessResult, LeaveEvent, WorkDateErrorCode, WorkDateField } from "./workCalculatorTypes";
import "./WorkCalculatorPage.css";
import { WorkMonthCalendar, WorkPlanningPanels } from "./WorkPlanningPanels";
import { WorkLeaveBalance, WorkLeavePromotion } from "./WorkLeavePanels";

type CalculationState = {
  business?: BusinessResult;
  leave?: AnnualLeaveResult;
  errors: Partial<Record<WorkDateField, string>>;
  error: string;
};

function defaultHireDate() {
  return `${Number(seoulToday().slice(0, 4)) - 1}-01-01`;
}

function validProfileHireDate(profile: WorkProfile | undefined, language: "ko" | "en"): string | undefined {
  if (!profile?.hireDate) return undefined;
  try {
    validateWorkDate(profile.hireDate, "hire", language, "leave");
    return profile.hireDate;
  } catch {
    return undefined;
  }
}

function profileLeaveBasis(profile: WorkProfile | undefined): "hire" | "fiscal" {
  return profile?.leaveBasis === "fiscal" ? "fiscal" : "hire";
}

function validProfileCompanyHolidays(profile: WorkProfile | undefined, language: "ko" | "en"): string[] {
  if (!profile?.companyHolidays?.length) return [];
  const valid = profile.companyHolidays.filter((date) => {
    try {
      validateWorkDate(date, "custom", language, "business");
      return true;
    } catch {
      return false;
    }
  });
  return [...new Set(valid)].sort();
}

function handoffStatusCopy(language: "ko" | "en", sourceTool: FormHandoffSource) {
  if (language === "ko") {
    return {
      message: sourceTool === "tenure-calculator"
        ? "재직 기간 계산기에서 보낸 값을 적용했습니다."
        : "연차 계산기에서 보낸 값을 적용했습니다.",
      undo: "되돌리기",
      close: "닫기",
    };
  }
  return {
    message: sourceTool === "tenure-calculator"
      ? "Applied the values sent from the tenure calculator."
      : "Applied the values sent from the leave calculator.",
    undo: "Undo",
    close: "Close",
  };
}

interface WorkHandoffNotice {
  sourceTool: FormHandoffSource;
  applied: { mode: boolean; hire: boolean; asOf: boolean };
}

export function WorkCalculatorPage() {
  const { t, i18n } = useTranslation("features");
  const { t: tc } = useTranslation("common");
  const language = i18n.resolvedLanguage?.startsWith("en") ? "en" : "ko";
  const profile = useWorkDesk().profile;
  const initialProfile = typeof window === "undefined" ? undefined : workDeskStore.getSnapshot().profile;
  const hireTouched = useRef(false);
  const methodTouched = useRef(false);
  const customTouched = useRef(false);
  const handoffInitialized = useRef(false);
  const [defaults] = useState(() => ({
    mode: "business" as "business" | "leave",
    hire: validProfileHireDate(initialProfile, language) ?? defaultHireDate(),
    asOf: seoulToday(),
  }));
  const [mode, setMode] = useState<"business" | "leave">(defaults.mode);
  const [start, setStart] = useState(seoulToday);
  const [end, setEnd] = useState(seoulToday);
  const [hire, setHire] = useState(defaults.hire);
  const [asOf, setAsOf] = useState(defaults.asOf);
  const [handoffNotice, setHandoffNotice] = useState<WorkHandoffNotice | null>(null);
  const [method, setMethod] = useState<"hire" | "fiscal">(() => profileLeaveBasis(initialProfile));
  const [custom, setCustom] = useState<string[]>(() => validProfileCompanyHolidays(initialProfile, language));
  const [completedKey, setCompletedKey] = useState(0);
  const [customDate, setCustomDate] = useState("");
  const [customText, setCustomText] = useState("");
  const [customError, setCustomError] = useState<{ source: "date" | "text"; reason: unknown }>();
  const [addedCount, setAddedCount] = useState<number>();
  const [excludedOpen, setExcludedOpen] = useState(false);
  const [excludedPage, setExcludedPage] = useState(0);
  const [eventsOpen, setEventsOpen] = useState(true);

  useEffect(() => {
    if (handoffInitialized.current) return;
    handoffInitialized.current = true;
    const handoff = consumeFormHandoff("work-calculator", validateWorkFormHandoffData);
    if (!handoff) return;
    const applied = { mode: false, hire: false, asOf: false };
    const nextMode = handoff.data.mode;
    if (nextMode === "business" || nextMode === "leave") {
      setMode(nextMode);
      applied.mode = true;
    }
    const nextHire = handoff.data.hireDate;
    if (typeof nextHire === "string") {
      hireTouched.current = true;
      setHire(nextHire);
      applied.hire = true;
    }
    const nextAsOf = handoff.data.asOfDate;
    if (typeof nextAsOf === "string") {
      setAsOf(nextAsOf);
      applied.asOf = true;
    }
    setHandoffNotice({ sourceTool: handoff.sourceTool, applied });
  }, []);

  useEffect(() => {
    if (!hireTouched.current) {
      const next = validProfileHireDate(profile, language) ?? defaultHireDate();
      setHire((current) => current === next ? current : next);
    }
    if (!methodTouched.current) {
      const next = profileLeaveBasis(profile);
      setMethod((current) => current === next ? current : next);
    }
    if (!customTouched.current) {
      const next = validProfileCompanyHolidays(profile, language);
      setCustom((current) => current.length === next.length && current.every((value, index) => value === next[index]) ? current : next);
    }
  }, [profile, language]);

  useEffect(() => {
    const handleClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest('[data-testid="work-export-ics"], .work-golden-actions .work-preset-button')) {
        setCompletedKey((key) => key + 1);
      }
    };
    document.addEventListener("click", handleClick);
    return () => document.removeEventListener("click", handleClick);
  }, []);

  const undoHandoff = () => {
    if (!handoffNotice) return;
    if (handoffNotice.applied.mode) setMode(defaults.mode);
    if (handoffNotice.applied.hire) {
      hireTouched.current = false;
      setHire(defaults.hire);
    }
    if (handoffNotice.applied.asOf) setAsOf(defaults.asOf);
    setHandoffNotice(null);
  };

  const messageForError = useCallback((reason: unknown) => {
    const error = reason as { code?: WorkDateErrorCode; field?: WorkDateField; value?: string };
    if (!error?.code || !error.field) return t("work.periodError");
    const field = t(`work.${error.field === "custom" ? "extraDate" : error.field}`);
    const min = error.field === "custom" || mode === "business" ? "2000-01-01" : error.field === "hire" ? "1900-01-01" : "2018-05-29";
    return t(`work.inputErrors.${error.code}`, { field, value: error.value ?? "", min, max: "2050-12-31" });
  }, [mode, t]);

  // Only the visible calculator runs. Draft holidays never enter the calculation.
  const state = useMemo<CalculationState>(() => {
    const errors: CalculationState["errors"] = {};
    const fields: [WorkDateField, string][] = mode === "business" ? [["start", start], ["end", end]] : [["hire", hire], ["asOf", asOf]];
    for (const [field, value] of fields) {
      try { validateWorkDate(value, field, language, mode); }
      catch (error) { errors[field] = messageForError(error); }
    }
    if (Object.keys(errors).length) return { errors, error: Object.values(errors)[0] || t("work.periodError") };
    try {
      return mode === "business"
        ? { business: calculateBusinessDays(start, end, custom, language), errors, error: "" }
        : { leave: calculateAnnualLeave(hire, asOf, method, language), errors, error: "" };
    } catch (error) {
      const message = messageForError(error);
      const field = error && typeof error === "object" && "field" in error ? error.field : undefined;
      if (field === "start" || field === "end" || field === "hire" || field === "asOf") errors[field] = message;
      return { errors, error: message };
    }
  }, [mode, start, end, hire, asOf, method, custom, language, t, messageForError]);
  const resultRef = useRef<HTMLElement>(null);
  const readyHeight = useRef({ business: 0, leave: 0 });
  useLayoutEffect(() => {
    const element = resultRef.current;
    if (state.error || !element) return;
    const remember = () => { readyHeight.current[mode] = element.getBoundingClientRect().height; };
    remember();
    // Viewport, font and translated-content changes can resize a valid result
    // without changing calculator inputs. Keep the last actually displayed size.
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(remember);
    observer?.observe(element);
    if (!observer) window.addEventListener("resize", remember);
    return () => { observer?.disconnect(); window.removeEventListener("resize", remember); };
  }, [state, mode]);
  const business = state.business;
  const leave = state.leave;
  const excluded = useMemo(() => business && excludedOpen ? business.excludedPage(excludedPage, 40) : undefined, [business, excludedOpen, excludedPage]);
  const events = useMemo(() => leave && eventsOpen ? [...leave.monthly.events, ...(leave.annual ? [leave.annual] : [])].sort((a, b) => a.date.localeCompare(b.date)) : [], [leave, eventsOpen]);
  const number = (value: number) => value > 0 && value < 0.01 ? "<0.01" : value.toLocaleString(language, { maximumFractionDigits: 2 });
  const days = (value: number) => t("work.dayValue", { count: value, value: number(value) });

  const addHolidays = (source: "date" | "text") => {
    try {
      const text = source === "date" ? customDate : customText;
      if (!text.trim()) validateWorkDate("", "custom", language, "business");
      const incoming = parseCustomHolidays(text, language);
      const next = [...new Set([...custom, ...incoming])].sort();
      customTouched.current = true;
      setAddedCount(next.length - custom.length);
      setCustom(next);
      setCustomError(undefined);
      if (source === "date") setCustomDate(""); else setCustomText("");
      setExcludedPage(0);
    } catch (error) {
      setCustomError({ source, reason: error });
      setAddedCount(undefined);
    }
  };
  const updateRange = (kind: "month" | "year") => {
    const today = seoulToday();
    const year = Number(today.slice(0, 4));
    const month = Number(today.slice(5, 7));
    setStart(kind === "year" ? `${year}-01-01` : `${today.slice(0, 7)}-01`);
    setEnd(kind === "year" ? `${year}-12-31` : `${today.slice(0, 7)}-${new Date(Date.UTC(year, month, 0)).getUTCDate()}`);
    setExcludedPage(0);
  };
  const dateField = (field: "start" | "end" | "hire" | "asOf", value: string, onChange: (value: string) => void) => <div className="work-date-field">
    <label htmlFor={`work-${field}`}>{t(`work.${field}`)}</label>
    <UtilityInput id={`work-${field}`} type="date" value={value}
      min={mode === "business" ? "2000-01-01" : field === "hire" ? "1900-01-01" : "2018-05-29"} max="2050-12-31"
      aria-invalid={Boolean(state.errors[field])} aria-describedby={state.errors[field] ? `work-${field}-error` : "work-date-help"}
      onChange={event => { onChange(event.target.value); setExcludedPage(0); }} />
    <p className="work-field-error work-date-error" id={`work-${field}-error`}>{state.errors[field] || ""}</p>
  </div>;
  const annualLabel = leave?.annual?.kind === "prorated" ? t("work.fiscalProrated") : method === "fiscal" ? t("work.fiscalGrant") : t("work.cycleGrant");
  const eventKind = (event: LeaveEvent) => t(`work.eventKinds.${event.kind}`);

  const statusCopy = handoffNotice ? handoffStatusCopy(language, handoffNotice.sourceTool) : null;
  return <UtilityPage toolId="work-calculator" className="work-calculator-page">
    <PageHeader intro={<ToolIntro toolId="work-calculator" guideSlug="work" />} eyebrow="WORK CALCULATOR" title={t("work.title")} description={t("work.description")} />
    {handoffNotice && statusCopy && <div role="status" data-testid="work-handoff-status" className="mb-3 flex flex-wrap items-center gap-2 rounded-2xl border border-border bg-muted/40 px-3 py-2 text-sm">
      <span>{statusCopy.message}</span>
      <Button variant="secondary" size="sm" onClick={undoHandoff} data-testid="work-handoff-undo">{statusCopy.undo}</Button>
      <Button variant="ghost" size="sm" onClick={() => setHandoffNotice(null)} data-testid="work-handoff-close">{statusCopy.close}</Button>
    </div>}
    <section className="work-core" aria-label={t("work.title")} data-testid="work-core">
      <div className="work-mode" data-testid="work-mode"><SegmentedControl value={mode} onChange={(value) => { setMode(value); if (handoffNotice?.applied.mode) setHandoffNotice(null); }} label={t("work.modeLabel")} options={[{ value: "business", label: t("work.businessMode") }, { value: "leave", label: t("work.leaveMode") }]} /></div>
      <div className="work-core-grid">
        <div className="work-inputs">
          <div className="work-date-row">
            {mode === "business" ? <>{dateField("start", start, setStart)}{dateField("end", end, setEnd)}</> : <>{dateField("hire", hire, value => { hireTouched.current = true; setHire(value); if (handoffNotice?.applied.hire) setHandoffNotice(null); })}{dateField("asOf", asOf, value => { setAsOf(value); if (handoffNotice?.applied.asOf) setHandoffNotice(null); })}</>}
          </div>
          <div className="work-shortcuts">
            {mode === "business" ? <>
              <button type="button" onClick={() => updateRange("month")}>{t("work.thisMonth")}</button>
              <button type="button" onClick={() => updateRange("year")}>{t("work.thisYear")}</button>
              <button type="button" onClick={() => { const today = seoulToday(); setStart(today); setEnd(today); setExcludedPage(0); }}>{t("work.today")}</button>
            </> : <button type="button" onClick={() => { setAsOf(seoulToday()); if (handoffNotice?.applied.asOf) setHandoffNotice(null); }}>{t("work.asOfToday")}</button>}
            <span id="work-date-help">{t("work.seoulDates")}</span>
          </div>
          {mode === "business" ? <details className="work-extra">
            <summary>{t("work.extraCount", { count: custom.length })}</summary>
            <div className="work-extra-content">
              <div className="work-add-row">
                <div className="work-date-field">
                  <label htmlFor="work-custom-date">{t("work.extraDate")}</label>
                  <UtilityInput id="work-custom-date" type="date" min="2000-01-01" max="2050-12-31" value={customDate}
                    aria-invalid={customError?.source === "date"} aria-describedby={customError?.source === "date" ? "work-custom-error" : "work-custom-help"}
                    onChange={event => { setCustomDate(event.target.value); setCustomError(undefined); setAddedCount(undefined); }}
                    onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); addHolidays("date"); } }} />
                </div>
                <button type="button" className="work-add-button" onClick={() => addHolidays("date")}>{t("work.add")}</button>
              </div>
              <label className="work-paste-label" htmlFor="work-custom-text">{t("work.pasteDates")}</label>
              <div className="work-paste-row">
                <textarea id="work-custom-text" rows={2} value={customText} placeholder="2026-08-17, 2026-12-31"
                  aria-invalid={customError?.source === "text"} aria-describedby={customError?.source === "text" ? "work-custom-help work-custom-error" : "work-custom-help"}
                  onChange={event => { setCustomText(event.target.value); setCustomError(undefined); setAddedCount(undefined); }} />
                <button type="button" className="work-add-button" onClick={() => addHolidays("text")}>{t("work.add")}</button>
              </div>
              <p className="work-help" id="work-custom-help">{t("work.extraHelp")}</p>
              {customError && <p className="work-field-error" id="work-custom-error" role="alert">{messageForError(customError.reason)}</p>}
              <p className="work-action-status" role="status">{addedCount !== undefined ? t("work.addedCount", { count: addedCount }) : ""}</p>
              {custom.length > 0 && <ul className="work-holiday-chips">{custom.map(date => <li key={date}>
                <span><time>{date}</time>{business && (date < start || date > end) && <small>{t("work.outsidePeriod")}</small>}</span>
                <button type="button" aria-label={t("work.removeDate", { date })} onClick={() => { customTouched.current = true; setCustom(custom.filter(item => item !== date)); setAddedCount(undefined); setExcludedPage(0); }}>×</button>
              </li>)}</ul>}
            </div>
          </details> : <div className="work-method" data-testid="leave-method">
            <p className="work-control-label">{t("work.basisLabel")}</p>
            <SegmentedControl value={method} onChange={value => { methodTouched.current = true; setMethod(value); }} label={t("work.basisLabel")} options={[{ value: "hire", label: t("work.hireBasis") }, { value: "fiscal", label: t("work.fiscalBasis") }]} />
          </div>}
        </div>
        <section ref={resultRef} style={state.error && readyHeight.current[mode] ? { minHeight: readyHeight.current[mode] } : undefined} className="work-result" aria-label={t("work.result")} data-testid="work-result-region" onCopy={() => setCompletedKey((key) => key + 1)}>
          {state.error ? <div className="work-result-message"><h2>{t("work.inputNeeded")}</h2><p>{state.error}</p></div> : business ? <div className="work-business-summary" data-testid="business-day-results"><div>
            <h2>{t("work.business")}</h2>
            <strong className="work-primary-value">{days(business.business)}</strong>
            <p className="work-secondary-value">{t("work.businessSummary", { total: number(business.total), excluded: number(business.excludedCount) })}</p>
            </div><dl className="work-summary-counts">{([['total',business.total],['weekendBucket',business.breakdown.weekend],['publicBucket',business.breakdown.publicHoliday],['customBucket',business.breakdown.customHoliday]] as const).map(([label,value]) => <div key={label}><dt>{t(`work.${label}`)}</dt><dd>{days(Number(value))}</dd></div>)}</dl>
          </div> : leave && <div className="work-leave-summary" data-testid="leave-result">
            <div><h2>{leave.annual ? annualLabel : t("work.monthlyHistory")}</h2>
            {leave.annual ? <><strong className="work-primary-value">{days(leave.annual.days)}</strong><p className="work-period">{t("work.grantDate", { date: leave.annual.date })}</p></> : leave.monthly.total !== null ? <strong className="work-primary-value">{days(leave.monthly.total)}</strong> : <p>{t("work.historyUnsupported")}</p>}</div>
            {leave.annual && <div className="work-monthly-summary"><strong>{t("work.monthlyHistory")}</strong><p>{leave.monthly.total === null ? t("work.historyUnsupported") : days(leave.monthly.total)}</p><small>{t("work.historyNote")}</small></div>}
            {leave.nextEvent && <div className="work-next-summary"><h2>{t("work.nextAward")}</h2><strong>{leave.nextEvent.date}</strong><p>{eventKind(leave.nextEvent)} · {days(leave.nextEvent.days)}</p></div>}
          </div>}
          <p className="work-assumptions">{t(mode === "business" ? "work.businessAssumptions" : "work.leaveAssumptions")}</p>
          {business && <p className="work-data-caption">{t(`work.dataStatuses.${business.holidayInfo.status}`)}</p>}
        </section>
      </div>
    </section>
    {mode === "leave" && method === "fiscal" && profile.fiscalStartMonth !== undefined && profile.fiscalStartMonth >= 2 && profile.fiscalStartMonth <= 12 && (
      <p className="work-help" data-testid="work-profile-fiscal-note">{tc("workdesk.work.fiscalStartMonthNote" as never, { defaultValue: "Your saved profile uses a fiscal year starting in month {{month}}.", month: profile.fiscalStartMonth })}</p>
    )}
    {mode === "leave" && leave && <div className="work-hr-grid" data-testid="work-hr-grid">
      <WorkLeaveBalance grantedDays={leave.annual ? leave.annual.days : (leave.monthly.total ?? 0)} hire={hire} language={language} />
      <WorkLeavePromotion hire={hire} asOf={asOf} method={method} />
    </div>}
    <div className="work-evidence-grid" data-testid="work-evidence-grid" onCopy={() => setCompletedKey((key) => key + 1)}>
    <div className="work-evidence-history">
    {business && <WorkMonthCalendar key={start.slice(0,7)} start={start} end={end} custom={custom} language={language} />}
    {mode === "business" && <details className="work-details" open={excludedOpen} onToggle={event => setExcludedOpen(event.currentTarget.open)}>
      <summary>{t("work.excludedDates")}{business ? ` (${number(business.excludedCount)})` : ""}</summary>
      {excludedOpen && <div className="work-detail-content">{excluded ? <>
        {excluded.items.length ? <div className="work-table-scroll"><table><thead><tr><th>{t("work.date")}</th><th>{t("work.weekday")}</th><th>{t("work.reason")}</th></tr></thead><tbody>
          {excluded.items.map(item => <tr key={item.date}><td><time>{item.date}</time></td><td>{new Intl.DateTimeFormat(language, { weekday: "short", timeZone: "UTC" }).format(new Date(`${item.date}T00:00:00Z`))}</td><td>{item.reasons.join(" · ")}</td></tr>)}
        </tbody></table></div> : <p>{t("work.noExcluded")}</p>}
        {excluded.pageCount > 1 && <nav className="work-pagination" aria-label={t("work.excludedDates")}><button type="button" disabled={excluded.page <= 0} onClick={() => setExcludedPage(excluded.page - 1)}>{t("work.previous")}</button><span>{t("work.pageCount", { page: excluded.page + 1, count: excluded.pageCount })}</span><button type="button" disabled={excluded.page >= excluded.pageCount - 1} onClick={() => setExcludedPage(excluded.page + 1)}>{t("work.next")}</button></nav>}
      </> : <p>{state.error}</p>}</div>}
    </details>}
    {mode === "leave" && <details className="work-details" open={eventsOpen} onToggle={event => setEventsOpen(event.currentTarget.open)}>
      <summary>{t("work.leaveEvents")}</summary>
      {eventsOpen && <div className="work-detail-content">{leave ? <>
        {!leave.monthly.historySupported && <p>{t("work.historyUnsupported")}</p>}
        {events.length ? <div className="work-table-scroll"><table><thead><tr><th>{t("work.date")}</th><th>{t("work.kind")}</th><th>{t("work.dayCount")}</th><th>{t("work.eventPeriod")}</th></tr></thead><tbody>{events.map(event => <tr key={`${event.date}-${event.kind}`}><td><time>{event.date}</time></td><td>{eventKind(event)}</td><td>{days(event.days)}</td><td>{event.periodStart} – {event.periodEnd}{event.kind === "prorated" && event.numerator !== undefined && event.denominator !== undefined && <small>{t("work.proratedFormula", { numerator: event.numerator, denominator: event.denominator })}</small>}</td></tr>)}</tbody></table></div> : <p>{t("work.noEvents")}</p>}
        <p className="work-help">{t("work.historyNote")}</p>
      </> : <p>{state.error}</p>}</div>}
    </details>}
    </div>
    <section className="work-panel work-evidence" data-testid="work-evidence"><h2>{t("work.evidence")}</h2>
      {business ? <><p className="work-evidence-formula">{number(business.total)} − {number(business.breakdown.weekend)} − {number(business.breakdown.publicHoliday)} − {number(business.breakdown.customHoliday)} = <strong>{days(business.business)}</strong></p>
        <p className="work-help">{t("work.bucketHelp")}</p><dl className="work-evidence-values"><div><dt>{t("work.eventPeriod")}</dt><dd>{start} – {end}</dd></div><div><dt>{t("work.total")}</dt><dd>{days(business.total)}</dd></div><div><dt>{t("work.excludedDates")}</dt><dd>{days(business.excludedCount)}</dd></div></dl>
        <div className="work-data-status"><p>{t("work.checkedAt", { date: business.holidayInfo.checkedAt })}</p><p>{t("work.supportedYears", { start: business.holidayInfo.minYear, end: business.holidayInfo.maxYear })}</p></div>
      </> : leave ? <><dl className="work-evidence-values"><div><dt>{t("work.basisLabel")}</dt><dd>{t(method === "hire" ? "work.hireBasis" : "work.fiscalBasis")}</dd></div>
        {leave.annual ? <><div><dt>{t("work.awardDate")}</dt><dd>{leave.annual.date}</dd></div><div><dt>{t("work.assessmentPeriod")}</dt><dd>{leave.annual.periodStart} – {leave.annual.periodEnd}</dd></div>
          <div><dt>{t("work.baseGrant")}</dt><dd>{days(15)}</dd></div><div><dt>{t("work.tenureExtra")}</dt><dd>{days(leave.annual.kind === "prorated" ? 0 : Math.max(0,leave.annual.days - 15))}</dd></div>
          {leave.annual.kind === "prorated" && <><div><dt>{t("work.fiscalFraction")}</dt><dd>15 × {leave.annual.numerator} / {leave.annual.denominator}</dd></div><div><dt>{t("work.unrounded")}</dt><dd>{leave.annual.days.toPrecision(15)}</dd></div></>}
          <div><dt>{t("work.displayedGrant")}</dt><dd>{days(leave.annual.days)}</dd></div></> : <div><dt>{t("work.cycleGrant")}</dt><dd>{t("work.noAnnualGrant")}</dd></div>}
        {leave.nextEvent && <div><dt>{t("work.nextAward")}</dt><dd>{leave.nextEvent.date} · {eventKind(leave.nextEvent)} · {days(leave.nextEvent.days)}</dd></div>}
        <div><dt>{t("work.monthlyHistory")}</dt><dd>{leave.monthly.total === null ? t("work.historyUnsupported") : days(leave.monthly.total)}</dd></div></dl>
        {leave.monthly.total !== null && <p className="work-help">{t("work.monthlyPeriod", { start: leave.monthly.periodStart, end: leave.monthly.periodEnd, date: asOf })}</p>}<p className="work-help">{t("work.roundingHelp")}</p><p className="work-help">{t("work.historyNote")}</p>
      </> : <p className="work-help">{state.error}</p>}
    </section></div>
    {completedKey > 0 && <PostActionRetentionBar toolId="work-calculator" completedKey={completedKey} icsReminder={{ toolPath: "/tools/work-calculator", defaultFrequency: "monthly" }} />}
    <WorkPlanningPanels custom={custom} language={language} />
    <ToolGuideWrapper slug="work"><div className="work-sources"><h3>{t("work.sources")}</h3><ul>
      <li><a href="https://www.law.go.kr/법령/근로기준법" target="_blank" rel="noreferrer">{t("work.sourceLaw")}</a></li>
      <li><a href="https://www.moel.go.kr/policy/policydata/view.do?bbs_seq=20180600335" target="_blank" rel="noreferrer">{t("work.sourceLeaveGuide")}</a></li>
      <li><a href="https://www.moel.go.kr/news/enews/report/enewsView.do?bbs_id=12&news_seq=13052&pageIndex=1&searchField=3" target="_blank" rel="noreferrer">{t("work.sourceAccrual")}</a></li>
      <li><a href="https://www.mpm.go.kr/mpm/info/infoService/BizService02/" target="_blank" rel="noreferrer">{t("work.sourceHolidays")}</a></li>
    </ul></div></ToolGuideWrapper>
  </UtilityPage>;
}
