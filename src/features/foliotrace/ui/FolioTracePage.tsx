import { ToolIntro } from "../../../components/ToolIntro";
import { GuideBlockItems } from "../../../components/GuideBlockItems";
import { useToolGuideData } from "../../../hooks/useToolGuideData";
import { useMemo, useState, useSyncExternalStore } from "react";
import type { ReactNode, KeyboardEvent } from "react";

import { PageHeader, SectionCard } from "../../../components/ui";
import { UtilityPage } from "../../../components/UtilitySurface";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "../../../components/ui/sheet";
import type {
  FilingEvent,
  FolioTraceView,
  Holding,
} from "../contracts";
import type { FolioTracePageProps } from "../contracts";

export type { FolioTracePageProps } from "../contracts";

import "./foliotrace.css";
import { dartFilingUrl } from "../data/dartLink";
import {
  approxNumber,
  assumptionSummary,
  quantityAssumptionTitle,
  compactKrw,
  denominatorCancellationLabel,
  denominatorReportLabel,
  eventRangeOf,
  exclusionReasonLabel,
  filingBasisChangesForEvents,
  filingBasisChangesForHoldings,
  filingChangesForHoldings,
  filingChangesForEvents,
  compareFilingOrder,
  filterHoldings,
  formatKstTimestamp,
  formatCount,
  formatKrw,
  formatPct,
  formatPercentagePoint,
  formatQty,
  hasReceiptNo,
  holdingKeyOf,
  holdingStatus,
  isBelowFivePercent,
  latestUnresolvedReasonLabel,
  latestFilingsByStock,
  isLateFilingWithOlderBasis,
  quotePriceDetail,
  ratioBasisLabel,
  reportedIsCombinedBasis,
  selectionKeyForEvent,
  sortHoldings,
  sumPercentText,
  topHoldings,
  titleFiguresText as titleFiguresLine,
} from "./holdings";
import type { Lang, QualityFilter, SortKey } from "./holdings";
import { XIcon } from "lucide-react";
import { getFaqsForPath } from "./faq";
import delistedReference from "../data/delistedReference.json";
import { HistoryChart } from "./HistoryChart";
import { LISTING_MARKETS, groupHoldingsByMarket, marketAllocation, marketSegments, marketReferenceDate, marketReferenceAgeDays } from "./markets";
import type { ListingMarket } from "./markets";
import { STR as BASE_STR, EVENT_KIND } from "./folioTraceCopy";
import {
  FolioTraceFilingChangeValue as FilingChangeValue,
  FolioTraceHeaderSide,
  FolioTraceMarketAllocation,
  FolioTraceRecentSummary,
  FolioTraceTopHoldings,
} from "./FolioTraceTopSections";
import {
  FolioTraceIndirectSourceDetail,
  FolioTraceIssuerScopeDetail,
  FolioTraceQuantityAssumptionDetail,
  FolioTraceRatioAdjustmentDetail,
  FolioTraceSourceObservations,
} from "./FolioTraceDetailSections";
import {
  buildIndirectReentrySet,
  computeConcentrationNote,
  findHoldingForEvent,
  groupExcludedHoldings,
  initialMarketFilters,
  observedPercent,
  ratioLineText,
  sortDelistedItems,
} from "./folioTraceHelpers";
import type { MarketFilters } from "./folioTraceHelpers";

const delistedItems = sortDelistedItems(delistedReference.items);

const LATEST_FILINGS_PREVIEW = 30;
// The live portfolio has over a thousand rows; rendering all of them by default pushes
// the guide and FAQ ~50,000px down the page. Show the first rows per market and expand on request.
const HOLDINGS_PREVIEW = 30;
const MARKET_TAB_KEY = "worklazy.foliotrace.market-tab.v1";
function readMarketTab(): "KOSPI" | "KOSDAQ" {
  try { return window.sessionStorage.getItem(MARKET_TAB_KEY) === "KOSDAQ" ? "KOSDAQ" : "KOSPI"; }
  catch { return "KOSPI"; }
}

const PAGE_SOURCE_COPY = {
  ko: {
    sourceTextRead: "공시 원문 판독",
    rowYearEnd: "연말 기준 보유 목록",
    delistedTitle: "참고: 2025년 말 보유 후 상장폐지(결정)된 종목 ({count}종목)",
  },
  en: {
    sourceTextRead: "Disclosure text reading",
    rowYearEnd: "Year-end holdings list",
    delistedTitle: "Reference: stocks held at end-2025 and later delisted or set for delisting ({count})",
  },
};
const STR = {
  ko: { ...BASE_STR.ko, ...PAGE_SOURCE_COPY.ko },
  en: { ...BASE_STR.en, ...PAGE_SOURCE_COPY.en },
} satisfies Record<Lang, Record<string, string>>;



/** Tooltip for an ownership figure: value, its basis, and the filed percentage when they differ. */
function ownershipTitle(h: Holding, lang: Lang): string {
  const parts = [observedPercent(h.companyOwnershipPercent, h.ownershipNumericKind, lang)];
  const basis = ratioBasisLabel(h.ratioBasisKind ?? null, lang);
  if (basis) parts.push(basis);
  if (h.reportedCompanyOwnershipPercent != null) {
    parts.push(`${STR[lang].reportedOriginal} ${formatPct(h.reportedCompanyOwnershipPercent, lang)}` +
      (reportedIsCombinedBasis(h.ratioBasisKind, h.ratioDenominatorReport, h.securityKind === "preferred") ? ` ${STR[lang].reportedCombinedBasis}` : ""));
  }
  const cancellation = denominatorCancellationLabel(h.ratioDenominatorCancellationReceipts, lang);
  if (cancellation) parts.push(cancellation);
  const title = titleFiguresLine(h, lang);
  if (title) parts.push(title);
  return parts.join(" · ");
}

function eventOwnershipTitle(event: FilingEvent, lang: Lang): string {
  const parts = [observedPercent(event.companyOwnershipPercent, event.numericKind, lang)];
  const basis = ratioBasisLabel(event.ratioBasisKind ?? null, lang);
  if (basis) parts.push(basis);
  if (event.reportedCompanyOwnershipPercent != null) {
    parts.push(`${STR[lang].reportedOriginal} ${formatPct(event.reportedCompanyOwnershipPercent, lang)}` +
      (reportedIsCombinedBasis(event.ratioBasisKind, event.ratioDenominatorReport, false) ? ` ${STR[lang].reportedCombinedBasis}` : ""));
  }
  const cancellation = denominatorCancellationLabel(event.ratioDenominatorCancellationReceipts, lang);
  if (cancellation) parts.push(cancellation);
  const title = titleFiguresLine(event, lang);
  if (title) parts.push(title);
  return parts.join(" · ");
}

/**
 * Renders an exact formatted financial string with break opportunities
 * after each thousands separator. The commas stay in the text (so
 * textContent, copy, and AT read the exact formatted string) and each
 * is followed by a <wbr/>, letting long amounts wrap at group boundaries
 * instead of stranding a lone digit on the next line.
 */
function breakableValue(text: string): ReactNode {
  const parts = text.split(",");
  if (parts.length === 1) return text;
  return parts.flatMap((part, index): ReactNode[] =>
    index === 0 ? [part] : [",", <wbr key={index} />, part],
  );
}

function subscribePhone(callback: () => void): () => void {
  const query = window.matchMedia("(max-width: 1023px)");
  query.addEventListener("change", callback);
  return () => query.removeEventListener("change", callback);
}

/** Preserve cards on mobile and intermediate widths. At 1024px the two market
 * tables can retain readable names and figures by omitting secondary columns. */
function useIsPhone(): boolean {
  return useSyncExternalStore(subscribePhone, () => window.matchMedia("(max-width: 1023px)").matches, () => false);
}

function subscribeMarketWidth(callback: () => void): () => void {
  const query = window.matchMedia("(max-width: 900px)");
  query.addEventListener("change", callback);
  return () => query.removeEventListener("change", callback);
}

function useMarketTabs(): boolean {
  return useSyncExternalStore(subscribeMarketWidth, () => window.matchMedia("(max-width: 900px)").matches, () => false);
}

function FilingHistory({ events, lang }: { events: FilingEvent[]; lang: Lang }) {
  const t = STR[lang];
  return <>
    <h3 className="foliotrace-detail-h3">{t.detailHistory}</h3>
    {events.length === 0 ? <p className="foliotrace-state-text">{t.eventsEmpty}</p> : (
      <ul className="foliotrace-events">
        {events.map((e) => {
          const cancellation = denominatorCancellationLabel(e.ratioDenominatorCancellationReceipts, lang);
          return (
            <li key={e.observationKey ?? `${e.receiptNo}:${e.corpCode}:${e.stockCode ?? ""}:${e.kind}:${e.basisDate ?? ""}`}>
              <strong>{e.kind === "tracking-reentry" && e.source === "indirect-observation" ?
                t.eventIndirectReentry : EVENT_KIND[lang][e.kind]}</strong>
              {" · "}<span>{e.basisDate ? `${t.eventBasis}: ${e.basisDate}` : `${t.eventReceipt}: ${e.receiptDate}`}</span>{" "}
              <code className="foliotrace-code">{e.receiptNo}</code>
              {(e.correctionOf || e.isCorrectionOrWithdrawal) && <small> · {t.eventCorrection}</small>}
              {e.correctionOf && <small> ← {e.correctionOf}</small>}
              {titleFiguresLine(e, lang) && <small className="foliotrace-row-reason"> · {titleFiguresLine(e, lang)}</small>}
              {cancellation && <small className="foliotrace-row-reason"> · {cancellation}</small>}
              {e.filingUrl && <> <a href={e.filingUrl} target="_blank" rel="noreferrer">{t.openFiling}</a></>}
            </li>
          );
        })}
      </ul>
    )}
  </>;
}

export function FolioTracePage({ lang, view, onRefresh }: FolioTracePageProps) {
  const t = STR[lang];
  if (view.status !== "ready") {
    const title =
      view.status === "missing-import"
        ? t.missingTitle
        : view.status === "load-error"
          ? t.loadErrorTitle
          : view.status === "schema-error"
            ? t.schemaErrorTitle
            : t.title;
    const desc =
      view.status === "missing-import"
        ? t.missingDesc
        : view.status === "load-error"
          ? t.loadErrorDesc
          : view.status === "schema-error"
            ? t.schemaErrorDesc
            : t.loading;
    return (
      <UtilityPage toolId="foliotrace" className="foliotrace-page" adState={view.status === "loading" ? "pending" : "unavailable"}>
        <PageHeader intro={<ToolIntro toolId="foliotrace" guideSlug="foliotrace" guideHref="#foliotrace-guide-h" />} eyebrow={t.eyebrow} title={title} description={desc} />
        <SectionCard title={title} description={view.message ?? desc}>
          {view.status === "loading" ? (
            <p role="status" className="foliotrace-state-text">
              {t.loading}
            </p>
          ) : (
            <div className="foliotrace-state-actions">
              <p role={view.status === "missing-import" ? "status" : "alert"} className="foliotrace-state-text">
                {view.message ?? desc}
              </p>
              {view.status === "load-error" && (
                <button type="button" className="foliotrace-retry" onClick={onRefresh}>
                  {t.retry}
                </button>
              )}
            </div>
          )}
        </SectionCard>
        <FolioTraceExplanation lang={lang} />
      </UtilityPage>
    );
  }

  return <ReadyView lang={lang} view={view} onRefresh={onRefresh} />;
}

/** Guide and FAQ. Shown under the data screen and under the loading/error screens,
 * so the explanation stays readable even when the published data cannot be loaded. */
function FolioTraceExplanation({ lang }: { lang: Lang }) {
  const t = STR[lang];
  const guide = useToolGuideData("foliotrace");
  return (
    <>
      <section className="foliotrace-block foliotrace-guide" aria-labelledby="foliotrace-guide-h">
        <div className="foliotrace-block-head">
          <h2 id="foliotrace-guide-h" className="foliotrace-h2">{guide.title}</h2>
          <span className="foliotrace-block-hint">{guide.description}</span>
        </div>
        <div className="foliotrace-guide-blocks">
          {guide.blocks.map((block) => (
            <article className="foliotrace-guide-block" key={block.title}>
              <h3 className="foliotrace-h3">{block.title}</h3>
              <GuideBlockItems
                paragraphs={block.paragraphs}
                items={block.items}
                columns={block.columns}
                ordered={block.ordered}
                link={block.link}
              />
            </article>
          ))}
        </div>
      </section>

      <section className="foliotrace-block" aria-labelledby="foliotrace-faq-h">
        <div className="foliotrace-block-head">
          <h2 id="foliotrace-faq-h" className="foliotrace-h2">{t.faqTitle}</h2>
          <span className="foliotrace-block-hint">{t.faqDesc}</span>
        </div>
        <div className="foliotrace-faq">
          {getFaqsForPath(lang, "foliotrace", "/tools/foliotrace").map((entry) => (
            <details open key={entry.question}>
              <summary>{entry.question}</summary>
              <p>{entry.answer}</p>
            </details>
          ))}
        </div>
      </section>
    </>
  );
}

function ReadyView({
  lang,
  view,
  onRefresh,
}: {
  lang: Lang;
  view: Extract<FolioTraceView, { status: "ready" }>;
  onRefresh: () => void;
}) {
  const t = STR[lang];
  const { snapshot, stale } = view;
  const [marketFilters, setMarketFilters] = useState(initialMarketFilters);
  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  const [showAllFilings, setShowAllFilings] = useState(false);
  const [expandedMarkets, setExpandedMarkets] = useState<Partial<Record<ListingMarket, boolean>>>({});
  const [activeMarket, setActiveMarket] = useState(readMarketTab);
  const marketTabs = useMarketTabs();
  const effectiveReferenceDate = snapshot.listingMarketDate ?? marketReferenceDate;
  const referenceAge = marketReferenceAgeDays(snapshot.valuationTradeDate, effectiveReferenceDate);
  const activateMarket = (market: "KOSPI" | "KOSDAQ") => {
    setActiveMarket(market);
    try { window.sessionStorage.setItem(MARKET_TAB_KEY, market); } catch { /* UI still works without storage. */ }
    requestAnimationFrame(() => {
      if (window.matchMedia("(max-width: 900px)").matches) {
        document.getElementById(`foliotrace-market-${market}-panel`)?.scrollIntoView({ block: "start", behavior: "instant" });
      }
    });
  };
  const marketTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const next = event.key === "Home" ? "KOSPI" : event.key === "End" ? "KOSDAQ" :
      event.key === "ArrowLeft" || event.key === "ArrowRight" ? (activeMarket === "KOSPI" ? "KOSDAQ" : "KOSPI") : null;
    if (!next) return;
    event.preventDefault(); activateMarket(next);
    event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`[data-market-tab="${next}"]`)?.focus();
  };

  const marketGroups = useMemo(() => groupHoldingsByMarket(snapshot.holdings, snapshot.listingMarketDate), [snapshot.holdings, snapshot.listingMarketDate]);
  const allocation = useMemo(() => marketAllocation(snapshot.holdings, snapshot.listingMarketDate), [snapshot.holdings, snapshot.listingMarketDate]);
  const allocationSegments = useMemo(() => marketSegments(allocation), [allocation]);
  const allocationCenter = compactKrw(allocation.total, lang);
  const filteredMarkets = useMemo(() => Object.fromEntries(LISTING_MARKETS.map(market => {
    const { query, quality, sortKey } = marketFilters[market];
    return [market, sortHoldings(filterHoldings(marketGroups[market], query, quality), sortKey)];
  })) as Record<ListingMarket, Holding[]>, [marketGroups, marketFilters]);
  const updateMarketFilter = (market: ListingMarket, patch: Partial<MarketFilters>) =>
    setMarketFilters(current => ({ ...current, [market]: { ...current[market], ...patch } }));
  const marketLabels: Record<ListingMarket, string> = {
    KOSPI: t.marketKospi, KOSDAQ: t.marketKosdaq, KONEX: t.marketKonex, UNKNOWN: t.marketUnknown,
  };
  const filingChanges = useMemo(
    () => filingChangesForHoldings(snapshot.holdings, snapshot.events),
    [snapshot.holdings, snapshot.events],
  );
  const filingBasisChanges = useMemo(
    () => filingBasisChangesForHoldings(snapshot.holdings, snapshot.events),
    [snapshot.holdings, snapshot.events],
  );
  const eventChanges = useMemo(() => filingChangesForEvents(snapshot.events), [snapshot.events]);
  const eventBasisChanges = useMemo(() => filingBasisChangesForEvents(snapshot.events), [snapshot.events]);

  const topWeights = useMemo(() => topHoldings(snapshot.holdings), [snapshot.holdings]);
  const top10 = useMemo(() => topHoldings(snapshot.holdings, 10), [snapshot.holdings]);
  const isPhone = useIsPhone();

  // Bar widths only: approximate visual sizing, never financial text or ordering.
  const maxWeight = Math.max(0, ...topWeights.map((h) => approxNumber(h.portfolioWeightPercent)));
  const concentrationNote = useMemo(() => computeConcentrationNote(top10, t, sumPercentText), [top10, t]);
  const excludedGroups = useMemo(() => groupExcludedHoldings(snapshot.holdings, lang, t.statusExcluded), [snapshot.holdings, lang, t]);
  const assumed = useMemo(() => assumptionSummary(snapshot.holdings), [snapshot.holdings]);
  const hasAssumption = assumed.count > 0;
  const scopeNoteText = hasAssumption ? t.scopeNote : t.scopeNoteNoAssumption;
  const excludedFootText = hasAssumption ? t.excludedFoot : t.excludedFootNoAssumption;
  const ratioAdjustedPriced = useMemo(
    () => snapshot.holdings.filter((h) => h.quantityAdjustment && h.estimatedValue !== null).length,
    [snapshot.holdings],
  );

  const eventRange = useMemo(() => eventRangeOf(snapshot.events), [snapshot.events]);
  const latestEvents = useMemo(() => latestFilingsByStock(snapshot.events), [snapshot.events]);
  const visibleLatestEvents = showAllFilings ? latestEvents : latestEvents.slice(0, LATEST_FILINGS_PREVIEW);
  const recentEvents = useMemo(
    () => [...snapshot.events]
      .sort((a, b) => compareFilingOrder(b, a))
      .slice(0, 30),
    [snapshot.events],
  );
  const indirectReentries = useMemo(
    () => buildIndirectReentrySet(snapshot.events),
    [snapshot.events],
  );
  /** Holdings are keyed by code + class + receipt: the combined-preferred aggregate
   * uses the company code, so a bare stock code no longer identifies one row. */
  const holdingKey = holdingKeyOf;
  const currentNameByCorpCode = useMemo(
    () => new Map(snapshot.holdings.map((holding) => [holding.corpCode, holding.name])),
    [snapshot.holdings],
  );
  const holdingByKey = useMemo(
    () => new Map(snapshot.holdings.map((holding) => [holdingKey(holding), holding])),
    [snapshot.holdings],
  );
  /** The common-share row for an event's stock code (events are common-class observations). */
  const holdingForEvent = (stockCode: string | null | undefined): Holding | undefined =>
    findHoldingForEvent(snapshot.holdings, stockCode);
  const eventsDescription = t.eventsDesc
    .replace("{shown}", formatCount(latestEvents.length))
    .replace("{total}", formatCount(snapshot.events.length));

  const selected: Holding | null =
    selectedCode === null ? null : (holdingByKey.get(selectedCode) ?? null);
  const selectedEvent = selectedCode === null || selected ? null : latestEvents.find((event) =>
    (event.stockCode ?? `corp:${event.corpCode}`) === selectedCode) ?? null;
  const selectedCorpCode = selected?.corpCode ?? selectedEvent?.corpCode;
  const selectedEvents = useMemo(
    () => (selectedCorpCode ? snapshot.events.filter((e) => e.corpCode === selectedCorpCode)
      .sort((a, b) => compareFilingOrder(b, a)) : []),
    [selectedCorpCode, snapshot.events],
  );
  const recentObservations = useMemo(
    () => [...(snapshot.verifiedIndirectObservations ?? [])]
      .sort((a, b) => b.basisDate.localeCompare(a.basisDate) || b.filingDate.localeCompare(a.filingDate)),
    [snapshot.verifiedIndirectObservations],
  );
  const selectedObservations = selected
    ? recentObservations.filter((observation) => observation.corpCode === selected.corpCode) : [];

  const entityName = lang === "ko" ? snapshot.entity.nameKo : snapshot.entity.nameEn;
  const scope = lang === "ko" ? snapshot.portfolio.scopeKo : snapshot.portfolio.scopeEn;
  const trackingStatusLabel = (holding: Holding): string | null =>
    // 새 종류별 비율이 붙은 우선주 줄·합계 줄에는 5% 상태를 붙이지 않는다: 같은 회사의 보통주 행이
    // 상태를 별도로 가진다. 그 외의 행(연말 목록 우선주 줄 포함)은 추적 상태를 그대로 표시한다.
    (holding.ratioBasisKind === "preferred_only" || holding.ratioBasisKind === "preferred_combined") ? null :
    (indirectReentries.has(`${holding.corpCode}:${holding.receiptNo}`) ||
      (holding.observationStatus === "verified_scoped" && holding.tracking === "active")) ? t.eventIndirectReentry :
      holding.tracking === "active" ? (isBelowFivePercent(holding) ? (holding.quantityAssumption ? t.statusBelow5 : t.statusActiveBelow5) : t.statusActiveRecord) :
        holding.tracking === "below-5-percent" ? t.statusExit : t.statusUnknownTracking;
  const statusLabel = (s: ReturnType<typeof holdingStatus>) =>
    s === "assumed" ? t.statusAssumed : s === "included" ? t.statusIncluded : s === "excluded" ? t.statusExcluded : s === "exit" ? t.statusExit : t.statusUnresolved;

  const recentSummary = recentEvents.slice(0, 6);
  const eventName = (event: FilingEvent) => holdingForEvent(event.stockCode)?.name ?? currentNameByCorpCode.get(event.corpCode) ?? (event.stockCode
    ? `${t.eventStockCode} ${event.stockCode}`
    : `${t.eventCorpCode} ${event.corpCode}`);
  const valueCompact = snapshot.estimatedValue === null ? null : compactKrw(snapshot.estimatedValue, lang, { decimals: 1 });
  const unconfirmedCount = Math.max(0, snapshot.trackedCount - snapshot.pricedCount);
  const qualityOptions: Array<[QualityFilter, string]> = [
    ["all", t.qualityAll],
    ["priced", t.qualityPriced],
    ["unpriced", t.qualityUnpriced],
    ["below-5", t.qualityBelow5],
    ["ratio-adjusted", t.qualityRatio],
    ["assumed", t.qualityAssumed],
  ];
  const rowReasons = (h: Holding) => {
    const reasons: string[] = [];
    if (h.preferredCombined) reasons.push(t.preferredCombinedNote);
    if (h.quantityAssumption) reasons.push(quantityAssumptionTitle(h.quantityAssumption.code, lang));
    if (h.observationStatus) {
      reasons.push(h.observationStatus === "same_basis_conflict" ? t.verifiedObservationConflict :
        h.observationStatus === "verified_scoped" ? t.rowScopedValue : t.rowVerifiedValue);
    }
    if (h.issuerScopeConflict) reasons.push(t.verifiedObservationConflict);
    if (h.issuerScopeSource?.laterChangeDate) {
      reasons.push(`${h.issuerScopeSource.laterChangeDate}: ${t.issuerScopeLaterChange}`);
    }
    const tracking = trackingStatusLabel(h);
    if (tracking !== null && tracking !== t.statusActiveRecord) reasons.push(tracking);
    if (h.estimatedValue === null) reasons.push(exclusionReasonLabel(h.valuationExclusionReason, lang) ?? t.statusExcluded);
    else if (holdingStatus(h) === "unresolved") reasons.push(statusLabel("unresolved"));
    return [...new Set(reasons)];
  };
  const amountText = (h: Holding) => {
    if (h.estimatedValue === null) return "—";
    return compactKrw(h.estimatedValue, lang, { decimals: 2, mixed: true })?.text ?? formatKrw(h.estimatedValue, lang);
  };

  const renderMarketPanel = (market: ListingMarket) => {
    const holdings = marketGroups[market], filtered = filteredMarkets[market];
    const { query, quality, sortKey } = marketFilters[market];
    const setQuery = (query: string) => updateMarketFilter(market, { query });
    const setQuality = (quality: QualityFilter) => updateMarketFilter(market, { quality });
    const setSortKey = (sortKey: SortKey) => updateMarketFilter(market, { sortKey });
    const expanded = expandedMarkets[market] === true;
    const visible = expanded ? filtered : filtered.slice(0, HOLDINGS_PREVIEW);
    const listId = `foliotrace-market-${market}-list`;
    const toggleExpanded = () => {
      setExpandedMarkets(current => ({ ...current, [market]: !expanded }));
      // Collapsing from deep in the list would otherwise leave the reader far below the shortened panel.
      if (expanded) requestAnimationFrame(() => document.getElementById(`foliotrace-market-${market}-h`)?.scrollIntoView({ block: "start", behavior: "instant" }));
    };
    return (
      <section data-market={market} id={`foliotrace-market-${market}-panel`} className="foliotrace-market-panel"
        hidden={marketTabs && (market === "KOSPI" || market === "KOSDAQ") && activeMarket !== market}
        role={marketTabs && (market === "KOSPI" || market === "KOSDAQ") ? "tabpanel" : undefined}
        aria-labelledby={marketTabs && (market === "KOSPI" || market === "KOSDAQ") ? `foliotrace-market-tab-${market}` : `foliotrace-market-${market}-h`}>
        <div className="foliotrace-block-head foliotrace-holdings-head">
          <h3 id={`foliotrace-market-${market}-h`} className="foliotrace-h2">
            {marketLabels[market]} <span className="foliotrace-count foliotrace-num">{formatCount(holdings.length)}</span>
          </h3>
          {holdings.length > 0 && (
            <div className="foliotrace-controls">
              <div className="foliotrace-pills" role="group" aria-label={t.qualityLabel}>
                {qualityOptions.map(([key, label]) => (
                  <button key={key} type="button" className="foliotrace-pill" aria-pressed={quality === key}
                    onClick={() => setQuality(key)}>
                    {label}
                  </button>
                ))}
              </div>
              <label className="foliotrace-search">
                <span className="sr-only">{t.searchLabel}</span>
                <input
                  type="search"
                  value={query}
                  placeholder={t.searchPlaceholderShort}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label={t.searchLabel}
                />
              </label>
              <label className="foliotrace-sort">
                <span className="sr-only">{t.sortLabel}</span>
                <select value={sortKey} onChange={(e) => setSortKey(e.target.value as SortKey)} aria-label={t.sortLabel}>
                  <option value="value">{t.sortValue}</option>
                  <option value="weight">{t.sortWeight}</option>
                  <option value="ownership">{t.sortOwnership}</option>
                  <option value="receipt">{t.sortReceipt}</option>
                </select>
              </label>
              <button
                type="button"
                className="foliotrace-retry foliotrace-reset"
                onClick={() => {
                  setQuery("");
                  setQuality("all");
                  setSortKey("value");
                }}
              >
                {t.resetFilters}
              </button>
            </div>
          )}
        </div>
        {holdings.length === 0 ? (
          <>
            <p className="foliotrace-state-text" role="status">
              {t.noHoldings}
            </p>
            <p className="foliotrace-state-text">{t.noHoldingsDesc}</p>
          </>
        ) : (
          <>
            <p className="foliotrace-result-count" role="status" aria-live="polite">
              {t.resultCount}: <span className="foliotrace-num">{formatCount(filtered.length)}</span> {t.unitCount}
            </p>
            {filtered.length === 0 ? (
              <p className="foliotrace-state-text" role="status">
                <strong>{t.searchNoResults}</strong> {t.searchNoResultsDesc}
              </p>
            ) : isPhone ? (
              <ul className="foliotrace-mlist" id={listId}>
                {visible.map((h) => {
                  const change = filingChanges.get(h);
                  const reasons = rowReasons(h);
                  return (
                    <li key={holdingKey(h)}>
                      <button type="button" className="foliotrace-mrow" onClick={() => setSelectedCode(holdingKey(h))}
                        title={`${ownershipTitle(h, lang)} · ${formatPct(h.portfolioWeightPercent, lang)}`}>
                        <span className="foliotrace-mrow-name">{h.name} <span className="foliotrace-code-plain foliotrace-num">{h.stockCode}</span></span>
                        <span className="foliotrace-mrow-value foliotrace-num">{amountText(h)}</span>
                        <span className="foliotrace-mrow-sub foliotrace-num">
                          <FilingChangeValue value={`${formatQty(h.quantity)}${lang === "ko" ? t.mQty : ` ${t.mQty}`}`}
                            direction={change?.quantity ?? null} delta={change?.quantityDelta ?? null} metric="quantity" lang={lang} />
                          {" · "}{t.mOwn}{" "}
                          <FilingChangeValue value={observedPercent(h.companyOwnershipPercent, h.ownershipNumericKind, lang)}
                            direction={change?.ownership ?? null} delta={change?.ownershipDelta ?? null}
                            basisChanged={filingBasisChanges.get(h) === true} metric="ownership" lang={lang} />
                        </span>
                        <span className="foliotrace-mrow-weight foliotrace-num">{t.mWeight} {formatPct(h.portfolioWeightPercent, lang)}</span>
                        <span className="foliotrace-mrow-note">{t.colClose}: {h.quote ? `${formatKrw(h.quote.close, lang)} · ${h.quote.tradeDate}` : "—"}</span>
                        <span className="foliotrace-mrow-note">{t.colHoldingDate}: {h.holdingDate ?? t.unknownDate} · {t.eventReceipt}: {h.receiptDate}</span>
                        {h.quantityAdjustment && (
                          <span className="foliotrace-mrow-note foliotrace-marker">{ratioLineText(t, h.quantityAdjustment)}</span>
                        )}
                        {reasons.map((reason) => <span key={reason} className="foliotrace-mrow-note">{reason}</span>)}
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="foliotrace-table-wrap" id={listId}>
                <table className="foliotrace-table" aria-label={`${marketLabels[market]} ${t.tableAll}`}>
                  <thead>
                    <tr>
                      <th scope="col">{t.colName}</th>
                      <th scope="col" className="foliotrace-num foliotrace-col-quantity">{t.colQuantity}</th>
                      <th scope="col" className="foliotrace-num foliotrace-col-ownership" title={t.colOwnership}>{t.colOwnershipShort}</th>
                      <th scope="col" className="foliotrace-num foliotrace-col-close">{t.colCloseShort}</th>
                      <th scope="col" className="foliotrace-num foliotrace-col-value">{t.colValue}</th>
                      <th scope="col" className="foliotrace-num foliotrace-col-weight" title={t.colWeight}>{t.mWeight}</th>
                      <th scope="col" className="foliotrace-col-date">{t.colHoldingDate}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((h) => {
                      const reasons = rowReasons(h);
                      return (
                        <tr key={holdingKey(h)} onClick={() => setSelectedCode(holdingKey(h))}>
                          <th scope="row">
                            <button type="button" className="foliotrace-name-btn" title={`${h.name} · ${h.stockCode}`} onClick={() => setSelectedCode(holdingKey(h))}
                              aria-label={`${h.name} ${h.stockCode} ${t.detailButton}`}>
                              {h.name}
                            </button>
                            <span className="foliotrace-code-plain foliotrace-num foliotrace-table-code">{h.stockCode}</span>
                            {h.quantityAdjustment && (
                              <small className="foliotrace-row-reason foliotrace-marker" title={`${t.ratioMarkerTitle} · ${ratioLineText(t, h.quantityAdjustment)}`}>
                                {ratioLineText(t, h.quantityAdjustment)}
                              </small>
                            )}
                            {reasons.map((reason) => <small key={reason} className="foliotrace-row-reason" title={reason}>{reason}</small>)}
                          </th>
                          <td className="foliotrace-num">
                            <FilingChangeValue value={formatQty(h.quantity)} direction={filingChanges.get(h)?.quantity ?? null}
                              delta={filingChanges.get(h)?.quantityDelta ?? null} metric="quantity" lang={lang} />
                          </td>
                          <td className="foliotrace-num" title={ownershipTitle(h, lang)}>
                            <FilingChangeValue value={observedPercent(h.companyOwnershipPercent, h.ownershipNumericKind, lang)}
                              direction={filingChanges.get(h)?.ownership ?? null} delta={filingChanges.get(h)?.ownershipDelta ?? null}
                              basisChanged={filingBasisChanges.get(h) === true} metric="ownership" lang={lang} />
                          </td>
                          <td className="foliotrace-num foliotrace-col-close" title={h.quote ? `${t.detailPrice}: ${h.quote.tradeDate}` : undefined}>
                            {h.quote ? formatKrw(h.quote.close, lang) : "—"}
                          </td>
                          <td className="foliotrace-num foliotrace-strong foliotrace-col-value" title={h.estimatedValue === null ? undefined : formatKrw(h.estimatedValue, lang)}>
                            {amountText(h)}
                          </td>
                          <td className="foliotrace-num foliotrace-col-weight" title={formatPct(h.portfolioWeightPercent, lang)}>{formatPct(h.portfolioWeightPercent, lang)}</td>
                          <td className="foliotrace-receipt-date foliotrace-col-date" title={`${t.eventReceipt}: ${h.receiptDate}`}>{h.holdingDate ?? t.unknownDate}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {filtered.length > HOLDINGS_PREVIEW && (
              <div className="foliotrace-log-pagination foliotrace-holdings-more">
                <p className="foliotrace-block-hint" role="status" aria-live="polite">
                  {expanded ? `${t.resultCount}: ${formatCount(filtered.length)} ${t.unitCount}` :
                    t.holdingsVisible.replace("{total}", formatCount(filtered.length)).replace("{shown}", formatCount(visible.length))}
                </p>
                <button type="button" className="foliotrace-retry" aria-controls={listId} aria-expanded={expanded} onClick={toggleExpanded}>
                  {expanded ? t.holdingsCollapse.replace("{limit}", String(HOLDINGS_PREVIEW)) :
                    t.holdingsMore.replace("{remaining}", formatCount(filtered.length - visible.length))}
                </button>
              </div>
            )}
            <p className="foliotrace-note">{t.tableUnavailable}</p>
            <p className="foliotrace-note">{t.tableChangeNote} {t.tableDetailNote}</p>
          </>
        )}
      </section>
    );
  };

  return (
    <UtilityPage toolId="foliotrace" className="foliotrace-page">
      <PageHeader intro={<ToolIntro toolId="foliotrace" guideSlug="foliotrace" guideHref="#foliotrace-guide-h" />} eyebrow={t.eyebrow} title={t.title} description={t.description}>
        <FolioTraceHeaderSide lang={lang} snapshot={snapshot} onRefresh={onRefresh} />
      </PageHeader>

      <section className="foliotrace-figures" aria-label={t.figuresLabel}>
        <div className="foliotrace-figure foliotrace-figure-main">
          <span className="foliotrace-figure-label">{t.summaryValue}</span>
          <strong className="foliotrace-figure-value foliotrace-figure-value-xl foliotrace-num">
            {valueCompact === null ? t.unavailable : (
              <>{valueCompact.num}{valueCompact.unit && <span className="foliotrace-figure-unit">{lang === "ko" ? `${valueCompact.unit} 원` : valueCompact.unit}</span>}</>
            )}
          </strong>
          <span className="foliotrace-figure-sub foliotrace-num">
            {snapshot.estimatedValue !== null && <>{breakableValue(formatKrw(snapshot.estimatedValue, lang))}</>}
            {snapshot.valuationCoverage === "unavailable"
              ? ` ${t.unavailableReasonComplete}`
              : unconfirmedCount > 0 ? ` · ${t.figExcluded.replace("{n}", formatCount(unconfirmedCount))}` : ""}
          </span>
        </div>
        <div className="foliotrace-figure">
          <span className="foliotrace-figure-label">{t.figPriced}</span>
          <strong className="foliotrace-figure-value foliotrace-num">
            {formatCount(snapshot.pricedCount)}<span className="foliotrace-figure-unit"> / {formatCount(snapshot.trackedCount)}</span>
          </strong>
          <span className="foliotrace-figure-sub">
            {ratioAdjustedPriced > 0 ? t.figRatio.replace("{n}", formatCount(ratioAdjustedPriced)) : snapshot.valuationTradeDate ?? ""}
          </span>
        </div>
        <div className="foliotrace-figure">
          <span className="foliotrace-figure-label">{t.figEvents}</span>
          <strong className="foliotrace-figure-value foliotrace-num">
            {formatCount(eventRange?.count ?? 0)}{t.figEventsUnit && <span className="foliotrace-figure-unit">{t.figEventsUnit}</span>}
          </strong>
          <span className="foliotrace-figure-sub foliotrace-num">
            {eventRange ? `${eventRange.from} ~ ${eventRange.to}` : `${t.lastChange}: ${snapshot.latestReceiptDate ?? "—"}`}
          </span>
        </div>
      </section>

      {assumed.count > 0 && <p className="foliotrace-note" data-testid="foliotrace-assumption-summary">
        {t.assumptionCount.replace("{n}", formatCount(snapshot.pricedCount)).replace("{m}", formatCount(assumed.count))}
        {" · "}{t.assumptionValue.replace("{value}", formatKrw(assumed.value, lang))}
      </p>}
      <HistoryChart snapshot={snapshot} lang={lang} unavailable={view.chartUnavailable} />

      <div className="foliotrace-status-line" role="status" aria-live="polite">
        <span className={stale ? "foliotrace-badge-warn" : "foliotrace-badge-ok"}>{stale ? t.staleBadge : t.freshBadge}</span>
        <span>{entityName} · {scope}</span>
        <span>
          {snapshot.portfolio.legacyCoverage === "verified"
            ? t.legacyVerified
            : snapshot.portfolio.legacyCoverage === "partial"
              ? t.legacyPartial
              : t.legacyUnverified}
          {" · "}
          {snapshot.filingCoverage === "complete"
            ? t.filingComplete
            : snapshot.filingCoverage === "partial"
              ? t.filingPartial
              : t.filingUnverified}
        </span>
      </div>

      {snapshot.historicalCoverage && (
        <div className="foliotrace-history-coverage" role="status">
          <strong>{t.historicalCoverageTitle}</strong>
          <span>
            {(snapshot.historicalCoverage.listingComplete
              ? t.historicalCoverageComplete
              : t.historicalCoveragePending
            )
              .replace("{from}", snapshot.historicalCoverage.searchStartDate)
              .replace("{to}", snapshot.historicalCoverage.listingCompleteThrough)}
            {" · "}
            {t.historicalFirstFound}: {snapshot.historicalCoverage.firstObservedNpsReceiptDate ?? "—"}
            {!snapshot.historicalCoverage.listingComplete &&
              snapshot.historicalCoverage.firstObservedNpsReceiptDate && ` ${t.historicalFirstTentative}`}
          </span>
          <details>
            <summary>{t.historicalCoverageDetails}</summary>
            <div className="foliotrace-coverage-details">
              {!snapshot.historicalCoverage.listingComplete && (
                <span>{t.historicalCoverageTarget}: {snapshot.historicalCoverage.searchTargetDate}</span>
              )}
              <span>
                {t.historicalParsePending}: {snapshot.historicalCoverage.parsingPendingCount}
              </span>
              <span>
                {t.historicalLegacyRecheck}: {snapshot.historicalCoverage.legacySourceRecheckCount}
              </span>
              <small>{t.historicalCoverageScope}</small>
            </div>
          </details>
        </div>
      )}

      <div className="foliotrace-columns">
        <FolioTraceTopHoldings lang={lang} topWeights={topWeights} maxWeight={maxWeight}
          concentrationNote={concentrationNote} amountText={amountText} />

        <FolioTraceRecentSummary lang={lang} recentSummary={recentSummary} latestEventCount={latestEvents.length}
          eventChanges={eventChanges} eventBasisChanges={eventBasisChanges}
          eventName={eventName} eventOwnershipTitle={eventOwnershipTitle} />
      </div>

      <div className="foliotrace-summary-pair">
        <FolioTraceMarketAllocation lang={lang} allocation={allocation} allocationSegments={allocationSegments}
          allocationCenter={allocationCenter} marketLabels={marketLabels}
          effectiveReferenceDate={effectiveReferenceDate} referenceAge={referenceAge}
          valuationTradeDate={snapshot.valuationTradeDate} />
        {excludedGroups.total > 0 && (
          <section className="foliotrace-panel foliotrace-excluded" aria-labelledby="foliotrace-excluded-h">
            <h2 id="foliotrace-excluded-h" className="foliotrace-h3">{t.excludedTitle.replace("{n}", formatCount(excludedGroups.total))}</h2>
            <dl className="foliotrace-excluded-list">
              {excludedGroups.rows.map(([label, count]) => (
                <div key={label}><dt>{label}</dt><dd className="foliotrace-num">{formatCount(count)}</dd></div>
              ))}
            </dl>
            <p className="foliotrace-note">{excludedFootText}</p>
            <a className="foliotrace-more-link foliotrace-excluded-view" href="#foliotrace-holdings" onClick={() => setMarketFilters(current => Object.fromEntries(LISTING_MARKETS.map(market =>
                [market, { ...current[market], query: "", quality: "unpriced" }])) as Record<ListingMarket, MarketFilters>)}>
              {t.excludedView}
            </a>
          </section>
        )}
      </div>

      <section id="foliotrace-holdings" className="foliotrace-block" aria-labelledby="foliotrace-holdings-h">
        <h2 id="foliotrace-holdings-h" className="foliotrace-h2">
          {t.tableAll} <span className="foliotrace-count foliotrace-num">{formatCount(snapshot.holdings.length)}</span>
        </h2>
        {marketTabs && <div className="foliotrace-market-tabs" role="tablist" aria-label={t.marketTabs}>
          {(["KOSPI", "KOSDAQ"] as const).map(market => <button key={market} type="button" role="tab"
            id={`foliotrace-market-tab-${market}`} data-market-tab={market}
            aria-selected={activeMarket === market} aria-controls={`foliotrace-market-${market}-panel`}
            tabIndex={activeMarket === market ? 0 : -1} onClick={() => activateMarket(market)} onKeyDown={marketTabKeyDown}>
            {marketLabels[market]} <span className="foliotrace-count">{formatCount(marketGroups[market].length)}</span>
          </button>)}
        </div>}
        <div className="foliotrace-market-columns">
          {renderMarketPanel("KOSPI")}
          {renderMarketPanel("KOSDAQ")}
        </div>
        {marketGroups.KONEX.length > 0 && renderMarketPanel("KONEX")}
        {marketGroups.UNKNOWN.length > 0 && renderMarketPanel("UNKNOWN")}
      </section>

      <section id="foliotrace-events" className="foliotrace-block" aria-labelledby="foliotrace-events-h">
        <div className="foliotrace-block-head">
          <h2 id="foliotrace-events-h" className="foliotrace-h2">{t.eventsFullTitle}</h2>
          <span className="foliotrace-block-hint">{eventsDescription}</span>
        </div>
        {latestEvents.length > LATEST_FILINGS_PREVIEW && (
          <div className="foliotrace-log-pagination">
            <p className="foliotrace-block-hint" role="status" aria-live="polite">
              {t.eventsVisible.replace("{total}", formatCount(latestEvents.length))
                .replace("{shown}", formatCount(visibleLatestEvents.length))}
            </p>
            <button type="button" className="foliotrace-retry" aria-controls="foliotrace-latest-list"
              aria-expanded={showAllFilings} onClick={() => setShowAllFilings((expanded) => !expanded)}>
              {showAllFilings ? t.eventsCollapse.replace("{limit}", String(LATEST_FILINGS_PREVIEW)) :
                t.eventsMore.replace("{remaining}", formatCount(latestEvents.length - visibleLatestEvents.length))}
            </button>
          </div>
        )}
        {latestEvents.length === 0 ? (
          <p className="foliotrace-state-text" role="status">
            {t.eventsEmpty} {t.lastChange}: {snapshot.latestReceiptDate ?? "—"}
          </p>
        ) : (
          <ul className="foliotrace-events" id="foliotrace-latest-list">
            {visibleLatestEvents.map((event) => {
              const currentName = currentNameByCorpCode.get(event.corpCode);
              const change = eventChanges.get(event);
              return (
                <li key={event.observationKey ?? `${event.receiptNo}:${event.corpCode}:${event.stockCode ?? ""}:${event.kind}:${event.basisDate ?? ""}`}>
                  <div className="foliotrace-event-heading">
                    <strong><button type="button" className="foliotrace-name-btn"
                      onClick={() => setSelectedCode(selectionKeyForEvent(event, snapshot.holdings))}>{eventName(event)}</button></strong>
                    {currentName && event.stockCode && <code className="foliotrace-code">{event.stockCode}</code>}
                    <span>{t.eventReceipt}: {event.receiptDate}</span>
                    {event.basisDate && <span>{t.eventBasis}: {event.basisDate}</span>}
                    {isLateFilingWithOlderBasis(event, holdingForEvent(event.stockCode)) && <small>{t.eventOlderBasis}</small>}
                    {(event.correctionOf || event.isCorrectionOrWithdrawal) && <small>{t.eventCorrection}</small>}
                    <span>{event.kind === "tracking-reentry" && event.source === "indirect-observation" ?
                      t.eventIndirectReentry : EVENT_KIND[lang][event.kind]}</span>
                  </div>
                  <div className="foliotrace-event-values">
                    <span>{t.eventQuantity}: <span className="foliotrace-num"><FilingChangeValue value={event.quantity === null ? t.eventUnknown : formatQty(event.quantity)}
                      direction={change?.quantity ?? null} delta={change?.quantityDelta ?? null} metric="quantity" lang={lang} /></span></span>
                    <span>{t.eventOwnership}: <span className="foliotrace-num" title={eventOwnershipTitle(event, lang)}><FilingChangeValue value={event.companyOwnershipPercent === null ? t.eventUnknown : observedPercent(event.companyOwnershipPercent, event.numericKind, lang)}
                      direction={change?.ownership ?? null} delta={change?.ownershipDelta ?? null}
                      basisChanged={eventBasisChanges.get(event) === true} metric="ownership" lang={lang} /></span></span>
                    {event.percentagePointChange != null && <span>{t.eventPointChange.replace("{amount}", formatPercentagePoint(event.percentagePointChange, lang))}</span>}
                  </div>
                  {event.ratioDenominatorCancellationReceipts && (
                    <small className="foliotrace-row-reason">{denominatorCancellationLabel(event.ratioDenominatorCancellationReceipts, lang)}</small>
                  )}
                  <div className="foliotrace-event-source">
                    <span>{event.source === "legacy-import" ? t.eventLegacySource :
                      event.source === "indirect-observation" ? t.eventIndirectSource :
                      event.source === "issuer-scope-observation" ? t.issuerScopeSource : t.eventDartSource}</span>
                    <code className="foliotrace-code">{event.receiptNo}</code>
                    {event.correctionOf && <small> ← {event.correctionOf}</small>}
                    {event.filingUrl && (
                      <a href={event.filingUrl} target="_blank" rel="noreferrer">
                        {t.openFiling}
                      </a>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="foliotrace-method" aria-labelledby="foliotrace-method-h">
        <h2 id="foliotrace-method-h" className="foliotrace-h3">{t.guideTitle}</h2>
        <div className="foliotrace-method-cols">
          <div><h3>{t.methodQuantity}</h3><p>{scopeNoteText}</p></div>
          <div><h3>{t.methodRatio}</h3><p>{t.ratioGuide}</p></div>
          {hasAssumption && <div><h3>{t.assumptionMarker}</h3><p>{t.assumptionGuide}</p></div>}
          <div>
            <h3>{t.methodPrice}</h3>
            <p>{t.formula}</p>
            <p>
              {t.priceBasis}
              {snapshot.valuationTradeDate ? ` · ${snapshot.valuationTradeDate}` : ""}
              {snapshot.publishedAt && ` · ${t.publishedAt}: ${formatKstTimestamp(snapshot.publishedAt, lang)}`}
            </p>
          </div>
        </div>
      </section>

      <FolioTraceExplanation lang={lang} />

      <section className="foliotrace-block" aria-labelledby="foliotrace-delisted-h">
        <div className="foliotrace-block-head">
          <h2 id="foliotrace-delisted-h" className="foliotrace-h2 foliotrace-h2-sm">{t.delistedTitle.replace("{count}", String(delistedItems.length))}</h2>
          <span className="foliotrace-block-hint">{t.delistedNote}</span>
        </div>
        <ul className="foliotrace-delisted">
          {delistedItems.map((item) => (
            <li key={item.stockCode}>
              <strong>{lang === "ko" ? item.nameKo : item.nameEn}</strong>
              <span>{t.delistedShares} <span className="foliotrace-num">{formatQty(item.holdingShares2025ye)}</span>{t.delistedUnit}</span>
              <span>
                {item.delistedDate === null ? t.delistedPending :
                  `${t.delistedDate}: ${item.delistedDate}${item.dateEstimated ? ` ${t.delistedEstimated}` : ""}`}
              </span>
              <small>
                {lang === "ko" ? item.reasonKo : item.reasonEn}
                {" "}<a href={item.sourceUrl} target="_blank" rel="noopener noreferrer">{t.delistedSource}</a>
              </small>
            </li>
          ))}
        </ul>
      </section>

      <Sheet open={selected !== null || selectedEvent !== null} onOpenChange={(open) => { if (!open) setSelectedCode(null); }}>
        {selected && (
          <SheetContent side="center" className="foliotrace-detail-panel" showCloseButton={false} style={{ maxHeight: "100dvh" }} aria-label={`${selected.name} ${t.colDetail}`}>
            <SheetClose className="foliotrace-detail-close" aria-label={t.closeDetail}>
              <XIcon aria-hidden="true" size={18} />
            </SheetClose>
            <SheetTitle>
              {selected.name} <code className="foliotrace-code">{selected.stockCode}</code>
            </SheetTitle>
            <SheetDescription>
              {entityName} · {scope}
            </SheetDescription>
            <dl className="foliotrace-detail-list">
              <div>
                <dt>{selected.quantityAssumption ? t.assumptionQuantity : selected.quantityAdjustment ? t.adjustedQuantity : t.colQuantity}</dt>
                <dd className="foliotrace-num"><FilingChangeValue value={formatQty(selected.quantity)}
                  direction={filingChanges.get(selected)?.quantity ?? null} delta={filingChanges.get(selected)?.quantityDelta ?? null} metric="quantity" lang={lang} /></dd>
              </div>
              <FolioTraceQuantityAssumptionDetail holding={selected} lang={lang} />
              <FolioTraceRatioAdjustmentDetail holding={selected} lang={lang} />
              <div>
                <dt>{t.detailValue}</dt>
                <dd className="foliotrace-num">{selected.estimatedValue === null ? "—" : breakableValue(formatKrw(selected.estimatedValue, lang))}</dd>
              </div>
              <div>
                <dt>{t.colWeight}</dt>
                <dd className="foliotrace-num">{formatPct(selected.portfolioWeightPercent, lang)}</dd>
              </div>
              <div>
                <dt>{t.colOwnership}</dt>
                <dd className="foliotrace-num" title={ownershipTitle(selected, lang)}><FilingChangeValue value={observedPercent(selected.companyOwnershipPercent, selected.ownershipNumericKind, lang)}
                  direction={filingChanges.get(selected)?.ownership ?? null} delta={filingChanges.get(selected)?.ownershipDelta ?? null}
                  basisChanged={filingBasisChanges.get(selected) === true} metric="ownership" lang={lang} /></dd>
              </div>
              {(selected.ratioBasisKind || selected.reportedCompanyOwnershipPercent != null || selected.preferredCombined ||
                (selected.titleQuantity != null && selected.titleCompanyOwnershipPercent != null)) && (
                <div>
                  <dt>{t.detailRatioBasis}</dt>
                  <dd>
                    {ratioBasisLabel(selected.ratioBasisKind ?? null, lang) ?? t.denominatorUnverified}
                    {selected.ratioDenominatorValue != null && (
                      <> · <span className="foliotrace-num">{formatQty(selected.ratioDenominatorValue)}</span></>
                    )}
                    {selected.ratioDenominatorDate && <> · {selected.ratioDenominatorDate}</>}
                    {denominatorReportLabel(selected.ratioDenominatorReport ?? null, lang) &&
                      <> · {denominatorReportLabel(selected.ratioDenominatorReport ?? null, lang)}</>}
                    {selected.ratioDenominatorReceipt && (
                      <> · <a href={dartFilingUrl(selected.ratioDenominatorReceipt)} target="_blank" rel="noreferrer">
                        <code className="foliotrace-code">{selected.ratioDenominatorReceipt}</code>
                      </a></>)}
                    {selected.ratioDenominatorCancellationReceipts && (
                      <small className="foliotrace-row-reason">{denominatorCancellationLabel(selected.ratioDenominatorCancellationReceipts, lang)}</small>
                    )}
                    {selected.reportedCompanyOwnershipPercent != null && (
                      <small className="foliotrace-row-reason">
                        {t.reportedOriginal} {formatPct(selected.reportedCompanyOwnershipPercent, lang)}
                        {reportedIsCombinedBasis(selected.ratioBasisKind, selected.ratioDenominatorReport, selected.securityKind === "preferred") ? ` ${t.reportedCombinedBasis}` : ""}
                      </small>
                    )}
                    {selected.preferredCombined && (
                      <small className="foliotrace-row-reason">{t.preferredCombinedNote}</small>
                    )}
                    {titleFiguresLine(selected, lang) && (
                      <small className="foliotrace-row-reason">{titleFiguresLine(selected, lang)}</small>
                    )}
                  </dd>
                </div>
              )}
              <div>
                <dt>{t.detailHoldingDate}</dt>
                <dd>{selected.holdingDate ?? t.unknownDate}</dd>
              </div>
              <div>
                <dt>{t.detailReceipt}</dt>
                <dd>
                  {selected.receiptDate} · {hasReceiptNo(selected.receiptNo)
                    ? <code className="foliotrace-code">{selected.receiptNo}</code> : t.noReceiptNo}
                </dd>
              </div>
              {selected.sourceKind && (
                <div>
                  <dt>{t.detailOrigin}</dt>
                  <dd>{selected.sourceKind === "year-end-list" ? t.sourceYearEnd :
                    selected.sourceKind === "nps-filing" ? t.sourceNps :
                      selected.sourceKind === "issuer-report" ? t.sourceIssuer : t.sourceTextRead}</dd>
                </div>
              )}
              <FolioTraceIndirectSourceDetail holding={selected} lang={lang} />
              <FolioTraceIssuerScopeDetail holding={selected} lang={lang} />
              <div>
                <dt>{t.detailPrice}</dt>
                <dd>
                  {selected.quote
                    ? quotePriceDetail(selected.quote, lang)
                    : "—"}
                </dd>
              </div>
              <div>
                <dt>{t.detailInclusion}</dt>
                <dd>
                  {[trackingStatusLabel(selected), statusLabel(holdingStatus(selected))].filter((part) => part !== null).join(" · ")}
                  {(() => {
                    const reason = exclusionReasonLabel(selected.valuationExclusionReason, lang);
                    return reason ? ` — ${reason}` : "";
                  })()}
                </dd>
              </div>
              {selected.evidence === "unresolved-latest" && selected.latestUnresolvedReceiptNo && (
                <>
                  <div>
                    <dt>{t.prevVerifiedReceipt}</dt>
                    <dd>
                      {selected.receiptDate} · {hasReceiptNo(selected.receiptNo)
                        ? <code className="foliotrace-code">{selected.receiptNo}</code> : t.noReceiptNo}
                    </dd>
                  </div>
                  <div>
                    <dt>{t.latestUnresolvedReceipt}</dt>
                    <dd>
                      <code className="foliotrace-code">{selected.latestUnresolvedReceiptNo}</code>
                      {(() => {
                        const sub = latestUnresolvedReasonLabel(selected.latestUnresolvedReason, lang);
                        return sub ? ` — ${sub}` : "";
                      })()}
                    </dd>
                  </div>
                </>
              )}
              <div>
                <dt>{t.detailSource}</dt>
                <dd>
                  {selected.filingUrl ? (
                    <a href={selected.filingUrl} target="_blank" rel="noreferrer">
                      {t.openFiling}
                    </a>
                  ) : (
                    t.noFilingUrl
                  )}
                </dd>
              </div>
            </dl>
            <FolioTraceSourceObservations lang={lang} observations={selectedObservations} />
            <FilingHistory events={selectedEvents} lang={lang} />
          </SheetContent>
        )}
        {selectedEvent && (
          <SheetContent side="center" className="foliotrace-detail-panel" showCloseButton={false}
            style={{ maxHeight: "100dvh" }} aria-label={`${eventName(selectedEvent)} ${t.colDetail}`}>
            <SheetClose className="foliotrace-detail-close" aria-label={t.closeDetail}>
              <XIcon aria-hidden="true" size={18} />
            </SheetClose>
            <SheetTitle>{eventName(selectedEvent)}</SheetTitle>
            <SheetDescription>{t.historyOnly}</SheetDescription>
            <FilingHistory events={selectedEvents} lang={lang} />
          </SheetContent>
        )}
      </Sheet>
    </UtilityPage>
  );
}
