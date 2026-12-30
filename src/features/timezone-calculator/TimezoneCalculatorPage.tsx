import { ToolIntro } from "../../components/ToolIntro";
import { Check, Clock3, Copy, Globe2, Link2, LocateFixed, Moon, Search, Sun, X } from "lucide-react";
import { DateTime } from "luxon";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";

import { PageHeader } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { PostActionRetentionBar } from "../../components/PostActionRetentionBar";
import { workDeskStore } from "../../app/workDeskStore";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import {
  UtilityField,
  UtilityInput,
  UtilityNotice,
  UtilityPage,
  UtilitySectionCard,
  UtilitySelect,
} from "../../components/UtilitySurface";
import { cn } from "../../lib/utils";
import {
  ALL_CITIES,
  CITY_BY_ID,
  WORLD_CITIES,
  cityName,
  countryName,
  resolveTimezoneEntry,
  searchTimezones,
  type TimezoneEntry,
  type WorldCity,
} from "./cities";
import {
  TIMELINE_STEP_MINUTES,
  buildBaseDaySteps,
  buildBookmarkQuery,
  buildTimelineRows,
  classifyLocalHour,
  formatDayShift,
  formatMeetingSummary,
  formatOneLineCopy,
  formatTimeDifference,
  hourStepFromTime,
  parseBookmarkQuery,
  recommendBiweeklyRotationPair,
  recommendMeetingSlots,
  type HourClass,
  type SummaryLabels,
} from "./timezonePlanner";
import { TIMEZONE_EXTRA_COPY, cityDateBadges, localDateLabel, timeRangeLabel } from "./timezoneExtraCopy";
import { buildMeetingIcs, downloadMeetingIcs } from "./meetingIcs";
import { WorldTimeMap } from "./WorldTimeMap";

const SELECTION_LIMIT = 6;
const INITIAL_CITY_IDS = ["seoul", "new-york", "london", "tokyo"];
const MEETING_DURATIONS = [30, 60, 90, 120] as const;
const DEFAULT_DURATION_MINUTES = 60;
const TIMELINE_GRID_COLUMNS: Record<number, string> = {
  23: "grid-cols-[repeat(23,minmax(26px,1fr))] max-[620px]:grid-cols-[repeat(23,minmax(44px,1fr))]",
  24: "grid-cols-[repeat(24,minmax(26px,1fr))] max-[620px]:grid-cols-[repeat(24,minmax(44px,1fr))]",
  25: "grid-cols-[repeat(25,minmax(26px,1fr))] max-[620px]:grid-cols-[repeat(25,minmax(44px,1fr))]",
};

const CLASS_BAR_COLORS: Record<HourClass, string> = {
  comfortable: "bg-emerald-600 text-white hover:bg-emerald-700",
  flexible: "bg-amber-400 text-slate-950 hover:bg-amber-300",
  night: "bg-slate-700 text-white hover:bg-slate-800 dark:bg-indigo-400 dark:text-slate-950 dark:hover:bg-indigo-300",
};

const CLASS_SWATCH_COLORS: Record<HourClass, string> = {
  comfortable: "bg-emerald-600",
  flexible: "bg-amber-400",
  night: "bg-slate-700 dark:bg-indigo-400",
};

const CLASS_BADGE_COLORS: Record<HourClass, string> = {
  comfortable: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  flexible: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  night: "bg-slate-500/15 text-slate-700 dark:bg-indigo-400/15 dark:text-indigo-300",
};

const STATUS_SHORT_KEYS = {
  comfortable: "timezone.statusShort.comfortable",
  flexible: "timezone.statusShort.flexible",
  night: "timezone.statusShort.night",
} as const;

const STATUS_KEYS = {
  comfortable: "timezone.status.comfortable",
  flexible: "timezone.status.flexible",
  night: "timezone.status.night",
} as const;

export function TimezoneCalculatorPage() {
  const { t, i18n } = useTranslation("features");
  const language = i18n.language === "en" ? "en" : "ko";

  const initial = useMemo(() => {
    const now = DateTime.now().setZone("Asia/Seoul");
    const bookmark = typeof window === "undefined" ? {} : parseBookmarkQuery(window.location.search);
    let base = bookmark.base ?? "seoul";
    let cities: string[] = bookmark.cities?.length ? bookmark.cities : INITIAL_CITY_IDS;
    if (!bookmark.base && !bookmark.cities?.length && typeof window !== "undefined") {
      const profile = workDeskStore.getSnapshot().profile;
      const validHome = profile.homeCityId ? resolveTimezoneEntry(profile.homeCityId)?.id : undefined;
      const validFrequent = [...new Set((profile.frequentCityIds ?? []).flatMap((id) => {
        const entry = resolveTimezoneEntry(id);
        return entry ? [entry.id] : [];
      }))];
      if (validFrequent.length > 0) {
        base = validHome ?? "seoul";
        cities = [...new Set([...(validHome ? [validHome] : []), ...validFrequent])].slice(0, SELECTION_LIMIT);
      } else if (validHome) {
        base = validHome;
      }
    }
    const withBase = cities.includes(base) ? cities : [base, ...cities].slice(0, SELECTION_LIMIT);
    const date = bookmark.date ?? now.toISODate() ?? "";
    const time = bookmark.time ?? now.toFormat("HH:mm");
    return {
      base,
      date,
      time,
      cities: withBase,
      queryString: buildBookmarkQuery({ cityIds: withBase, baseCityId: base, date, time }),
    };
  }, []);

  const [baseCityId, setBaseCityId] = useState(initial.base);
  const [date, setDate] = useState(initial.date);
  const [time, setTime] = useState(initial.time);
  const [instantOverride, setInstantOverride] = useState<number | null>(null);
  const [durationMinutes, setDurationMinutes] = useState<number>(DEFAULT_DURATION_MINUTES);
  const [selectedIds, setSelectedIds] = useState<string[]>(initial.cities);
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [activeResult, setActiveResult] = useState(-1);
  const [notice, setNotice] = useState("");
  const [copyFeedback, setCopyFeedback] = useState("");
  const [completedKey, setCompletedKey] = useState(0);
  const initialQueryRef = useRef(initial.queryString);

  const baseEntry = resolveTimezoneEntry(baseCityId) ?? WORLD_CITIES[0];
  const baseFromFields = DateTime.fromISO(`${date}T${time}`, { zone: baseEntry.zone }).setLocale(language);
  const baseOverride = instantOverride === null ? null : DateTime.fromMillis(instantOverride, { zone: baseEntry.zone }).setLocale(language);
  const base = baseOverride && baseOverride.isValid && baseOverride.toFormat("yyyy-MM-dd HH:mm") === `${date} ${time}`
    ? baseOverride
    : baseFromFields;
  const baseDayAnchor = base.isValid ? base : DateTime.fromISO(date, { zone: baseEntry.zone }).setLocale(language);
  const daylightSavingAdjusted = base.isValid && base.toFormat("yyyy-MM-dd HH:mm") !== `${date} ${time}`;

  const selectedEntries = useMemo(() => selectedIds.flatMap((id) => {
    const entry = resolveTimezoneEntry(id);
    return entry ? [entry] : [];
  }), [selectedIds]);

  const baseOptions = useMemo(() => [
    ...WORLD_CITIES,
    ...selectedEntries.filter((entry) => !CITY_BY_ID.has(entry.id)),
  ], [selectedEntries]);

  // The map keeps its 44 default pins at initial load; a selected extended city
  // with coordinates adds its own pin immediately.
  const mapCities = useMemo<WorldCity[]>(() => [
    ...WORLD_CITIES,
    ...selectedEntries.flatMap((entry) => entry.coordinates && !CITY_BY_ID.has(entry.id)
      ? [{ ...entry, coordinates: entry.coordinates }]
      : []),
  ], [selectedEntries]);

  const searchResults = useMemo(() => searchTimezones(query, language), [query, language]);
  const recommendation = useMemo(() => recommendMeetingSlots(date, baseEntry, selectedEntries, language), [date, baseEntry, selectedEntries, language]);
  const biweeklyPair = useMemo(() => recommendation.exactSlots.length === 0
    ? recommendBiweeklyRotationPair(date, baseEntry, selectedEntries, language)
    : null, [recommendation.exactSlots.length, date, baseEntry, selectedEntries, language]);
  const sliderSteps = useMemo(() => buildBaseDaySteps(baseDayAnchor, TIMELINE_STEP_MINUTES), [baseDayAnchor]);
  const sliderStep = useMemo(() => {
    if (!sliderSteps.length) return 0;
    const exact = sliderSteps.findIndex((step) => step.instantMillis === base.toMillis());
    if (exact >= 0) return exact;
    const byTime = sliderSteps.findIndex((step) => step.baseTime === time);
    return byTime >= 0 ? byTime : Math.min(sliderSteps.length - 1, hourStepFromTime(time));
  }, [sliderSteps, base, time]);
  const extraCopy = TIMEZONE_EXTRA_COPY[language];

  const summaryLabels: SummaryLabels = {
    title: t("timezone.summaryTitle"),
    reference: t("timezone.reference"),
    day: {
      same: t("timezone.day.same"),
      next: t("timezone.day.next"),
      previous: t("timezone.day.previous"),
      after: (count: number) => t("timezone.day.after", { count }),
      before: (count: number) => t("timezone.day.before", { count }),
    },
    difference: {
      same: t("timezone.difference.same"),
      ahead: (hours: string) => t("timezone.difference.ahead", { hours }),
      behind: (hours: string) => t("timezone.difference.behind", { hours }),
    },
    status: {
      comfortable: t("timezone.statusShort.comfortable"),
      flexible: t("timezone.statusShort.flexible"),
      night: t("timezone.statusShort.night"),
    },
  };

  const timelineRows = useMemo(() => buildTimelineRows(baseDayAnchor, selectedEntries, language), [baseDayAnchor, selectedEntries, language]);
  const timelineColumnClasses = TIMELINE_GRID_COLUMNS[timelineRows[0]?.hours.length ?? 24] ?? TIMELINE_GRID_COLUMNS[24];
  const isCurrentHour = (instantMillis: number) => base.isValid && base.toMillis() >= instantMillis && base.toMillis() < instantMillis + 3_600_000;

  useEffect(() => {
    if (typeof window === "undefined") return;
    const queryString = buildBookmarkQuery({ cityIds: selectedIds, baseCityId, date, time });
    if (queryString === initialQueryRef.current) return;
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${queryString}`);
  }, [selectedIds, baseCityId, date, time]);

  const toggleCity = (cityId: string) => {
    setSelectedIds((current) => {
      if (current.includes(cityId)) {
        if (cityId === baseCityId) {
          setNotice(t("timezone.keepBase"));
          return current;
        }
        setNotice("");
        return current.filter((id) => id !== cityId);
      }
      if (current.length >= SELECTION_LIMIT) {
        setNotice(t("timezone.limit", { limit: SELECTION_LIMIT }));
        return current;
      }
      setNotice("");
      return [...current, cityId];
    });
  };

  const applyInstant = (instantMillis: number, baseTime: string) => {
    const instant = DateTime.fromMillis(instantMillis, { zone: baseEntry.zone });
    setDate(instant.toISODate() ?? date);
    setTime(baseTime);
    setInstantOverride(instantMillis);
  };

  const changeBaseCity = (cityId: string) => {
    const previousBaseId = baseCityId;
    setInstantOverride(null);
    setBaseCityId(cityId);
    setSelectedIds((current) => {
      if (current.includes(cityId)) return current;
      if (current.length < SELECTION_LIMIT) return [cityId, ...current];
      const replaceIndex = current.indexOf(previousBaseId);
      if (replaceIndex < 0) return [cityId, ...current.slice(0, SELECTION_LIMIT - 1)];
      return current.map((id, index) => index === replaceIndex ? cityId : id);
    });
    setNotice("");
  };

  const useCurrentTime = () => {
    const now = DateTime.now().setZone(baseEntry.zone).set({ second: 0, millisecond: 0 });
    setInstantOverride(now.toMillis());
    setDate(now.toISODate() ?? "");
    setTime(now.toFormat("HH:mm"));
  };

  const chooseSearchResult = (entry: TimezoneEntry) => {
    toggleCity(entry.id);
    setQuery("");
    setSearchOpen(false);
    setActiveResult(-1);
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      setQuery("");
      setSearchOpen(false);
      setActiveResult(-1);
      return;
    }
    if (!query || !searchResults.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setSearchOpen(true);
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setActiveResult((current) => (current + delta + searchResults.length) % searchResults.length);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      chooseSearchResult(searchResults[activeResult >= 0 ? activeResult : 0]);
    }
  };

  const handleSliderKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const move = (delta: number) => {
      const nextStep = sliderSteps[Math.min(sliderSteps.length - 1, Math.max(0, sliderStep + delta))];
      if (nextStep) applyInstant(nextStep.instantMillis, nextStep.baseTime);
    };
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      if (!event.shiftKey) return;
      event.preventDefault();
      move(event.key === "ArrowRight" ? 4 : -4);
      return;
    }
    if (event.key === "PageUp" || event.key === "PageDown") {
      event.preventDefault();
      move(event.key === "PageUp" ? 4 : -4);
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const target = event.key === "Home" ? sliderSteps[0] : sliderSteps.at(-1);
      if (target) applyInstant(target.instantMillis, target.baseTime);
    }
  };

  const copyText = async (value: string, successMessage: string) => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard API unavailable");
      await navigator.clipboard.writeText(value);
      setCopyFeedback(successMessage);
      setCompletedKey((key) => key + 1);
    } catch {
      setCopyFeedback(t("timezone.copyFailed"));
    }
  };

  const handleIcsDownload = () => {
    try {
      downloadMeetingIcs(buildMeetingIcs(base, baseEntry, selectedEntries, language, durationMinutes));
      setCopyFeedback(extraCopy.downloadedIcs);
      setCompletedKey((key) => key + 1);
    } catch {
      setCopyFeedback(extraCopy.icsFailed);
    }
  };
  const shareUrl = typeof window === "undefined" ? "" : `${window.location.origin}${window.location.pathname}${buildBookmarkQuery({ cityIds: selectedIds, baseCityId, date, time })}`;

  return (
    <UtilityPage toolId="timezone-calculator">
      <PageHeader intro={<ToolIntro toolId="timezone-calculator" guideSlug="timezone" />} eyebrow="WORLD TIME" title={t("timezone.title")} description={t("timezone.description")} />

      <UtilitySectionCard title={t("timezone.baseTime")} description={t("timezone.baseHelp")}>
        <div className="grid grid-cols-3 gap-[11px] max-[620px]:grid-cols-1" data-testid="timezone-base-form">
          <UtilityField><span>{t("timezone.baseCity")}</span><UtilitySelect data-testid="timezone-base-city" value={baseCityId} onChange={(event) => changeBaseCity(event.target.value)}>{baseOptions.map((entry) => <option value={entry.id} key={entry.id}>{cityName(entry, language)} · {countryName(entry, language)}</option>)}</UtilitySelect></UtilityField>
          <UtilityField><span>{t("timezone.date")}</span><UtilityInput type="date" value={date} onChange={(event) => { setInstantOverride(null); setDate(event.target.value); }} /></UtilityField>
          <UtilityField><span>{t("timezone.time")}</span><UtilityInput type="time" value={time} onChange={(event) => { setInstantOverride(null); setTime(event.target.value); }} /></UtilityField>
        </div>
        <div className="mt-2.5 flex justify-end"><Button type="button" variant="secondary" size="lg" className="rounded-xl font-bold max-[620px]:min-h-11" onClick={useCurrentTime}><LocateFixed size={16} /> {t("timezone.current")}</Button></div>
        {!base.isValid && <UtilityNotice className="mt-3" kind="error" role="alert">{t("timezone.invalid")}</UtilityNotice>}
        {daylightSavingAdjusted && <UtilityNotice className="mt-[9px]" role="status">{t("timezone.adjusted", { time: base.toFormat("HH:mm") })}</UtilityNotice>}
      </UtilitySectionCard>

      <UtilitySectionCard title={t("timezone.selectTitle")} description={t("timezone.selectHelp", { total: ALL_CITIES.length, limit: SELECTION_LIMIT })}>
        <div className="mb-3 flex items-center justify-between gap-3.5 max-[620px]:flex-col max-[620px]:items-stretch">
          <label className="flex min-h-[42px] flex-1 items-center gap-2 rounded-xl border border-input bg-background px-2.5 text-sky-700 outline-none transition-[border-color,box-shadow] focus-within:border-sky-600 focus-within:ring-3 focus-within:ring-sky-600/20 dark:text-sky-400" data-testid="timezone-city-search">
            <Search size={17} />
            <input
              className="min-w-0 flex-1 border-0 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground max-[620px]:text-base"
              type="search"
              value={query}
              onChange={(event) => { setQuery(event.target.value); setSearchOpen(true); setActiveResult(-1); }}
              onKeyDown={handleSearchKeyDown}
              onFocus={() => { if (query) setSearchOpen(true); }}
              placeholder={t("timezone.search")}
              aria-label={t("timezone.searchLabel")}
              aria-autocomplete="list"
              aria-expanded={Boolean(query && searchOpen)}
              aria-controls="timezone-search-results"
              aria-activedescendant={activeResult >= 0 && searchOpen ? `timezone-search-option-${activeResult}` : undefined}
            />
            {query && <Button className="size-7 rounded-lg text-muted-foreground max-[620px]:size-9" size="icon-xs" variant="ghost" type="button" onClick={() => { setQuery(""); setSearchOpen(false); setActiveResult(-1); }} aria-label={t("timezone.clear")}><X size={15} /></Button>}
          </label>
          <strong className="shrink-0 text-base tracking-[-.03em] text-sky-700 max-[620px]:self-end dark:text-sky-400">{t("timezone.selectedCount", { count: selectedIds.length, limit: SELECTION_LIMIT })}</strong>
        </div>

        {query && searchOpen && (
          <div id="timezone-search-results" className="relative z-[3] mb-3 mt-[-3px] grid grid-cols-2 gap-1.5 rounded-2xl border border-border bg-card p-2 shadow-md max-[620px]:grid-cols-1" data-testid="timezone-search-results" role="listbox" aria-label={t("timezone.results")}>
            {searchResults.length ? searchResults.map((entry, index) => {
              const isSelected = selectedIds.includes(entry.id);
              return <Button
                id={`timezone-search-option-${index}`}
                className={cn("h-auto min-h-9 min-w-0 justify-start rounded-xl border px-2.5 py-[9px] text-left text-sky-700 max-[620px]:min-h-11 dark:text-sky-400", index === activeResult ? "border-sky-600 bg-sky-500/10" : "border-transparent hover:border-sky-600/30")}
                variant="secondary" type="button" role="option" aria-selected={isSelected} key={entry.id}
                onClick={() => chooseSearchResult(entry)}
              ><Globe2 size={16} /><span className="min-w-0 flex-1"><strong className="block min-w-0 text-sm text-foreground">{cityName(entry, language)}</strong><small className="mt-0.5 block min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-xs text-muted-foreground">{countryName(entry, language)} · {entry.zone}</small></span>{isSelected && <Check size={16} />}</Button>;
            }) : <p className="col-span-full m-0 p-3.5 text-center text-[13px] text-muted-foreground">{t("timezone.none")}</p>}
          </div>
        )}

        <WorldTimeMap cities={mapCities} selectedIds={selectedIds} baseCityId={baseCityId} instant={base} selectionLimit={SELECTION_LIMIT} onToggle={toggleCity} language={language} />

        <div className="mt-[11px] flex flex-wrap gap-[7px]" aria-label={t("timezone.selectedCities")}>
          {selectedEntries.map((entry) => <Button type="button" size="sm" variant="outline" key={entry.id} className={cn("min-h-9 rounded-full border-sky-600/20 bg-sky-500/10 px-[9px] text-[13px] font-bold text-sky-700 hover:bg-sky-500/15 max-[620px]:min-h-11 dark:text-sky-300", entry.id === baseCityId && "cursor-default border-orange-500/20 bg-orange-500/10 text-orange-700 hover:bg-orange-500/10 dark:text-orange-300")} onClick={() => toggleCity(entry.id)} aria-label={t("timezone.remove", { city: cityName(entry, language) })}><span>{cityName(entry, language)}</span>{entry.id === baseCityId ? <small className="text-xs">{t("timezone.base")}</small> : <X size={14} />}</Button>)}
        </div>
        {notice && <UtilityNotice className="mt-[9px]" role="status">{notice}</UtilityNotice>}
      </UtilitySectionCard>

      <UtilitySectionCard title={t("timezone.timelineTitle")} description={t("timezone.timelineHelp")}>
        <div className="mb-3 flex flex-wrap items-center gap-3 text-xs font-bold text-muted-foreground" role="group" aria-label={t("timezone.timelineLegend")}>
          {(["comfortable", "flexible", "night"] as const).map((classification) => <span className="inline-flex items-center gap-1.5" key={classification}><i className={cn("block size-3 rounded-[3px]", CLASS_SWATCH_COLORS[classification])} /> {t(STATUS_KEYS[classification])}</span>)}
        </div>
        <div className="overflow-x-auto rounded-xl border border-border" data-testid="timezone-timeline-scroll">
          <div className="min-w-[780px] p-3 max-[620px]:min-w-[1180px]" data-testid="timezone-timeline">
            <div className="mb-3 flex items-center gap-3">
              <label className="w-[110px] shrink-0 text-xs font-bold text-muted-foreground" htmlFor="timezone-timeline-slider">{t("timezone.time")}</label>
              <input
                id="timezone-timeline-slider"
                className="h-9 min-w-0 flex-1 cursor-pointer outline-none focus-visible:ring-3 focus-visible:ring-sky-600/30"
                style={{ accentColor: "var(--sky)" }}
                type="range"
                min={0}
                max={Math.max(0, sliderSteps.length - 1)}
                step={1}
                value={sliderStep}
                onChange={(event) => {
                  const nextStep = sliderSteps[Number(event.target.value)];
                  if (nextStep) applyInstant(nextStep.instantMillis, nextStep.baseTime);
                }}
                onKeyDown={handleSliderKeyDown}
                aria-label={t("timezone.timelineSlider")}
                aria-valuetext={t("timezone.timelineValue", { city: cityName(baseEntry, language), time: sliderSteps[sliderStep]?.baseTime ?? time })}
              />
              <output className="w-14 shrink-0 text-right text-sm font-bold text-sky-700 dark:text-sky-300">{sliderSteps[sliderStep]?.baseTime ?? time}</output>
            </div>
            <div className="mb-2 flex items-center gap-2">
              <span className="w-[110px] shrink-0 truncate text-[11px] font-bold text-muted-foreground" title={t("timezone.timelineAxis", { city: cityName(baseEntry, language) })}>{t("timezone.timelineAxis", { city: cityName(baseEntry, language) })}</span>
              <div className={cn("grid flex-1 gap-[2px]", timelineColumnClasses)} aria-hidden="true">
                {timelineRows[0]?.hours.map((column) => <span className={cn("text-center text-[11px] font-bold tabular-nums", isCurrentHour(column.instantMillis) ? "text-sky-700 dark:text-sky-300" : "text-muted-foreground")} key={column.instantMillis}>{column.baseTime.slice(0, 2)}{column.duplicateBaseHour ? ` ${column.offsetNameShort}` : ""}</span>)}
              </div>
            </div>
            {timelineRows.map(({ entry, hours }) => (
              <div className="mb-1.5 flex items-center gap-2 last:mb-0" key={entry.id}>
                <span className="w-[110px] shrink-0 truncate text-xs font-bold text-foreground" title={cityName(entry, language)} aria-label={t("timezone.timelineRow", { city: cityName(entry, language) })}>{cityName(entry, language)}</span>
                <div className={cn("grid flex-1 gap-[2px]", timelineColumnClasses)}>
                  {hours.map((cell) => {
                    const isCurrent = isCurrentHour(cell.instantMillis);
                    return <button
                      type="button"
                      key={cell.instantMillis}
                      className={cn("flex h-9 min-w-0 items-center justify-center rounded-[3px] text-[11px] font-bold tabular-nums outline-none transition-[filter] focus-visible:ring-2 focus-visible:ring-sky-600 max-[620px]:h-11 max-[620px]:text-xs", CLASS_BAR_COLORS[cell.classification], isCurrent && "ring-2 ring-sky-600 ring-offset-1 ring-offset-background")}
                      onClick={() => applyInstant(cell.instantMillis, cell.baseTime)}
                      aria-label={t("timezone.timelineCell", { time: `${cell.baseTime}${cell.duplicateBaseHour ? ` ${cell.offsetNameShort}` : ""}`, status: t(STATUS_SHORT_KEYS[cell.classification]), city: cityName(entry, language), localTime: cell.localTime })}
                      aria-current={isCurrent ? "true" : undefined}
                    >{cell.localHour}{cell.duplicateLocalHour ? ` ${cell.localOffsetNameShort}` : ""}</button>;
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      </UtilitySectionCard>

      <div className="mb-[15px] grid grid-cols-3 gap-2.5 max-[620px]:grid-cols-1" data-testid="timezone-world-clocks">
        {selectedEntries.map((entry) => {
          const local = base.setZone(entry.zone).setLocale(language);
          const classification = local.isValid ? classifyLocalHour(local.hour + local.minute / 60) : undefined;
          const badges = local.isValid ? cityDateBadges(entry, local, language) : { weekend: false, holidayName: null, holidayUnverified: false };
          return (
            <Card as="article" className={cn("min-w-0 gap-0 rounded-2xl border border-transparent p-[15px] py-[15px] shadow-md ring-1 ring-foreground/5", entry.id === baseCityId && "border-orange-500/25 shadow-orange-500/10")} key={entry.id} data-city-id={entry.id}>
              <div className="flex items-center justify-between gap-2">
                <span className={cn("flex min-w-0 items-center gap-[7px] text-sm text-sky-700 dark:text-sky-400", entry.id === baseCityId && "text-orange-700 dark:text-orange-300")}>{classification === "night" ? <Moon size={18} /> : <Sun size={18} />}<b className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-foreground">{cityName(entry, language)}</b></span>
                <Button className="size-[27px] shrink-0 rounded-lg text-muted-foreground max-[620px]:size-9" size="icon-xs" variant="ghost" type="button" disabled={entry.id === baseCityId} onClick={() => toggleCity(entry.id)} aria-label={t("timezone.remove", { city: cityName(entry, language) })}><X size={14} /></Button>
              </div>
              <strong className="mt-[13px] block text-[28px] tracking-[-.05em]">{local.isValid ? timeRangeLabel(local, local.plus({ minutes: durationMinutes }), language) : "--:--"}</strong>
              <p className="mt-[5px] text-[13px] leading-6 text-muted-foreground">{local.isValid ? localDateLabel(local, language) : t("timezone.invalidTime")}</p>
              <small className="mt-[7px] block text-[13px] leading-5 text-muted-foreground">{local.isValid ? `${formatDayShift(base, local, summaryLabels.day)} · UTC${local.toFormat("ZZ")} · ${formatTimeDifference(base, local, summaryLabels.difference)}` : t("timezone.checkDate")}</small>
              <div className="mt-2 flex flex-wrap items-center gap-1.5" data-testid="timezone-city-badges">
                {classification && <span className={cn("inline-flex rounded-full px-2 py-0.5 text-xs font-bold", CLASS_BADGE_COLORS[classification])}>{t(STATUS_SHORT_KEYS[classification])}</span>}
                {badges.weekend && <span className="inline-flex rounded-full bg-sky-500/15 px-2 py-0.5 text-xs font-bold text-sky-700 dark:text-sky-300" data-badge="weekend">{extraCopy.weekend}</span>}
                {badges.holidayName && <span className="inline-flex rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-bold text-amber-700 dark:text-amber-300" data-badge="holiday">{badges.holidayName}</span>}
                {badges.holidayUnverified && <span className="inline-flex rounded-full bg-slate-500/15 px-2 py-0.5 text-xs font-bold text-slate-700 dark:text-slate-300" data-badge="holiday-unverified">{extraCopy.holidayUnverified}</span>}
              </div>
            </Card>
          );
        })}
      </div>

      <UtilitySectionCard title={t("timezone.meetingTitle")} description={t("timezone.meetingHelp")}>
        <div className="mb-3 flex flex-wrap items-center gap-2.5" data-testid="timezone-duration-form">
          <label className="text-xs font-bold text-muted-foreground" htmlFor="timezone-duration">{extraCopy.durationLabel}</label>
          <UtilitySelect id="timezone-duration" data-testid="timezone-duration" className="w-auto min-h-9" value={String(durationMinutes)} onChange={(event) => setDurationMinutes(Number(event.target.value))}>
            {MEETING_DURATIONS.map((minutes) => <option value={minutes} key={minutes}>{extraCopy.durationOption(minutes)}</option>)}
          </UtilitySelect>
        </div>
        {recommendation.exactSlots.length ? <div className="grid gap-1.5">{recommendation.exactSlots.map((slot) => <div className="grid grid-cols-[auto_160px_minmax(0,1fr)] items-center gap-[9px] rounded-xl bg-sky-500/10 p-2.5 text-sky-700 max-[620px]:grid-cols-[auto_minmax(0,1fr)] dark:text-sky-300" key={slot.key}><Clock3 size={18} /><strong className="text-sm text-foreground">{slot.base}</strong><span className="min-w-0 text-xs leading-5 text-muted-foreground max-[620px]:col-span-full">{slot.cities.map((city) => `${city.name} ${city.localTime}`).join(" · ")}</span></div>)}</div>
          : recommendation.compromiseSlots.length ? (
            <div className="grid gap-2.5">
              <div>
                <h4 className="m-0 text-sm font-bold text-sky-700 dark:text-sky-300">{t("timezone.compromiseTitle")}</h4>
                <p className="mt-1 mb-0 text-xs leading-5 text-muted-foreground">{t("timezone.compromiseHelp")}</p>
              </div>
              {recommendation.compromiseSlots.map((slot) => (
                <div className="rounded-xl border border-sky-600/15 bg-sky-500/5 p-2.5" key={slot.key}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Clock3 size={17} className="text-sky-700 dark:text-sky-300" />
                      <strong className="text-sm text-foreground">{slot.base}</strong>
                      <small className="text-xs text-muted-foreground">{t("timezone.compromiseMeta", { night: slot.score.nightCount, deviation: slot.score.deviationMinutes, comfortable: slot.score.comfortableCount })}</small>
                    </div>
                    <Button type="button" size="sm" variant="secondary" className="min-h-9 rounded-xl font-bold max-[620px]:min-h-11" onClick={() => applyInstant(slot.instantMillis, slot.baseTime)}>{t("timezone.applyTime")}</Button>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {slot.cities.map((city) => <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-bold", CLASS_BADGE_COLORS[city.classification])} key={city.id}>{city.name} {city.localTime} · {t(STATUS_SHORT_KEYS[city.classification])}</span>)}
                  </div>
                </div>
              ))}
            </div>
          ) : <p className="m-0 rounded-xl bg-muted p-[22px] text-center text-sm text-muted-foreground">{t("timezone.meetingNeedMore")}</p>}
      </UtilitySectionCard>

      {biweeklyPair && <UtilitySectionCard title={extraCopy.biweeklyTitle} description={extraCopy.biweeklyHelp}>
        <div className="grid gap-2.5 sm:grid-cols-2" data-testid="timezone-biweekly-rotation">
          {[biweeklyPair.weekA, biweeklyPair.weekB].map((week) => (
            <div className="rounded-xl border border-sky-600/15 bg-sky-500/5 p-2.5" key={week.label} data-week={week.label}>
              <div className="flex flex-wrap items-center gap-2">
                <strong className="text-sm text-sky-700 dark:text-sky-300">{week.label === "A" ? extraCopy.weekA : extraCopy.weekB}</strong>
                <Clock3 size={16} className="text-sky-700 dark:text-sky-300" />
                <strong className="text-sm text-foreground">{week.slot.base}</strong>
                <Button type="button" size="sm" variant="secondary" className="min-h-9 rounded-xl font-bold max-[620px]:min-h-11" onClick={() => applyInstant(week.slot.instantMillis, week.slot.baseTime)}>{t("timezone.applyTime")}</Button>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {week.cityBurdens.map((city) => <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-bold", CLASS_BADGE_COLORS[city.classification])} key={city.id}>{city.name} {city.localTime} · {t(STATUS_SHORT_KEYS[city.classification])}</span>)}
              </div>
            </div>
          ))}
        </div>
      </UtilitySectionCard>}

      <UtilitySectionCard title={t("timezone.copyTitle")} description={t("timezone.copyHelp")}>
        <div className="flex flex-wrap gap-2.5">
          <Button type="button" variant="secondary" size="lg" className="min-h-9 rounded-xl font-bold max-[620px]:min-h-11" data-testid="timezone-copy-summary" onClick={() => void copyText(formatMeetingSummary(base, baseEntry, selectedEntries, language, summaryLabels, durationMinutes), t("timezone.copiedSummary"))}><Copy size={16} /> {t("timezone.copySummary")}</Button>
          <Button type="button" variant="secondary" size="lg" className="min-h-9 rounded-xl font-bold max-[620px]:min-h-11" data-testid="timezone-copy-oneline" onClick={() => void copyText(formatOneLineCopy(base, baseEntry, selectedEntries, language, durationMinutes), extraCopy.copiedOneLine)}><Copy size={16} /> {extraCopy.copyOneLine}</Button>
          {language === "ko" && <Button type="button" variant="secondary" size="lg" className="min-h-9 rounded-xl font-bold max-[620px]:min-h-11" data-testid="timezone-copy-oneline-en" onClick={() => void copyText(formatOneLineCopy(base, baseEntry, selectedEntries, "en", durationMinutes), extraCopy.copiedOneLineEn)}><Copy size={16} /> {extraCopy.copyOneLineEn}</Button>}
          <Button type="button" variant="secondary" size="lg" className="min-h-9 rounded-xl font-bold max-[620px]:min-h-11" data-testid="timezone-copy-link" onClick={() => void copyText(shareUrl, t("timezone.copiedLink"))}><Link2 size={16} /> {t("timezone.copyLink")}</Button>
          <Button type="button" variant="secondary" size="lg" className="min-h-9 rounded-xl font-bold max-[620px]:min-h-11" data-testid="timezone-download-ics" onClick={handleIcsDownload}><Clock3 size={16} /> {extraCopy.downloadIcs}</Button>
        </div>
        <p className="mt-2 mb-0 min-h-5 text-xs font-bold text-emerald-700 dark:text-emerald-300" role="status" aria-live="polite">{copyFeedback}</p>
        {completedKey > 0 && <PostActionRetentionBar toolId="timezone-calculator" completedKey={completedKey} />}
      </UtilitySectionCard>

      <ToolGuideWrapper slug="timezone" />
    </UtilityPage>
  );
}
