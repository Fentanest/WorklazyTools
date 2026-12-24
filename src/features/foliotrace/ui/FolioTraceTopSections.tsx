import type { ReactNode } from "react";
import type { FilingEvent, Holding, Snapshot } from "../contracts";
import { MarketDonut } from "./MarketDonut";
import { LISTING_MARKETS, MARKET_REFERENCE_MAX_AGE_DAYS, marketSourceUrl } from "./markets";
import type { ListingMarket, MarketSegment } from "./markets";
import {
  approxNumber,
  filingDeltaLabel,
  formatCount,
  formatFilingDelta,
  formatKrw,
  formatKstTimestamp,
  formatPct,
  formatQty,
  quantityAssumptionTitle,
} from "./holdings";
import type { FilingChangeDirection, FilingValueChanges, Lang } from "./holdings";
import { EVENT_KIND, STR } from "./folioTraceCopy";
import { eventShortDate, observedPercent } from "./folioTraceHelpers";

export interface FolioTraceMarketAllocationData {
  total: string;
  available: boolean;
  markets: Record<ListingMarket, {
    count: number;
    pricedCount: number;
    amount: string;
    percent: string | null;
    belowMinPercent: boolean;
  }>;
}

function breakableValue(text: string): ReactNode {
  const parts = text.split(",");
  if (parts.length === 1) return text;
  return parts.flatMap((part, index): ReactNode[] =>
    index === 0 ? [part] : [",", <wbr key={index} />, part],
  );
}

export function FolioTraceFilingChangeValue({ value, direction, delta, basisChanged, metric, lang }: {
  value: string;
  direction: FilingChangeDirection;
  delta: string | null;
  basisChanged?: boolean;
  metric: "quantity" | "ownership";
  lang: Lang;
}) {
  if (basisChanged) {
    const label = STR[lang].basisChangeNote;
    return (
      <span title={label}>
        {value}{" "}<small className="foliotrace-change-delta" aria-hidden="true">({STR[lang].basisChange})</small>
        <span className="sr-only"> · {label}</span>
      </span>
    );
  }
  if (delta === null) return value;
  const label = filingDeltaLabel(delta, metric, lang);
  return (
    <span className={direction ? `foliotrace-change-${direction}` : undefined} title={label}>
      {value}{" "}<small className="foliotrace-change-delta" aria-hidden="true">({formatFilingDelta(delta, metric, lang)})</small>
      <span className="sr-only"> · {label}</span>
    </span>
  );
}

export function FolioTraceHeaderSide({ lang, snapshot, onRefresh }: {
  lang: Lang;
  snapshot: Snapshot;
  onRefresh: () => void;
}) {
  const t = STR[lang];
  return (
    <div className="foliotrace-header-side">
      <dl className="foliotrace-header-dates">
        <dt>{t.detailPrice}</dt>
        <dd className="foliotrace-num">
          {snapshot.valuationTradeDate ? t.priceBasisShort.replace("{date}", snapshot.valuationTradeDate) : t.priceBasis}
        </dd>
        <dt>{t.checkedAt}</dt>
        <dd className="foliotrace-num">{formatKstTimestamp(snapshot.filingsCheckedAt, lang) ?? "—"}</dd>
        <dt>{t.generatedAt}</dt>
        <dd className="foliotrace-num">{formatKstTimestamp(snapshot.generatedAt, lang)}</dd>
      </dl>
      <button type="button" className="foliotrace-retry" onClick={onRefresh}>
        {t.retry}
      </button>
    </div>
  );
}

export function FolioTraceTopHoldings({ lang, topWeights, maxWeight, concentrationNote, amountText }: {
  lang: Lang;
  topWeights: Holding[];
  maxWeight: number;
  concentrationNote: string | null;
  amountText: (holding: Holding) => string;
}) {
  const t = STR[lang];
  return (
    <section className="foliotrace-block foliotrace-col-main" aria-labelledby="foliotrace-top-h">
      <div className="foliotrace-block-head">
        <h2 id="foliotrace-top-h" className="foliotrace-h2">{t.topTitle}</h2>
        <span className="foliotrace-block-hint">{t.topWeightsDesc}</span>
      </div>
      {topWeights.length === 0 ? (
        <p className="foliotrace-state-text">{t.noHoldings}</p>
      ) : (
        <ol className="foliotrace-bars">
          {topWeights.map((h, index) => {
            // Approximate ratio for bar sizing only; labels use exact strings.
            const w = approxNumber(h.portfolioWeightPercent);
            return (
              <li key={h.stockCode} className="foliotrace-bar-row">
                <span className="foliotrace-bar-rank foliotrace-num">{index + 1}</span>
                <span className="foliotrace-bar-name">
                  {h.name} <span className="foliotrace-code-plain foliotrace-num">{h.stockCode}</span>
                  {h.quantityAssumption && <small className="foliotrace-row-reason">{quantityAssumptionTitle(h.quantityAssumption.code, lang)}</small>}
                </span>
                <span className="foliotrace-bar-track" role="img" aria-label={`${h.name} ${formatPct(h.portfolioWeightPercent, lang)}`}>
                  <span className="foliotrace-bar-fill" style={{ width: `${maxWeight > 0 ? (w / maxWeight) * 100 : 0}%` }} />
                </span>
                <span className="foliotrace-num foliotrace-bar-value" title={formatPct(h.portfolioWeightPercent, lang)}>{formatPct(h.portfolioWeightPercent, lang)}</span>
                <span className="foliotrace-num foliotrace-bar-amount">{amountText(h)}</span>
              </li>
            );
          })}
        </ol>
      )}
      {concentrationNote && <p className="foliotrace-note">{concentrationNote}</p>}
      <a className="foliotrace-more-link foliotrace-more-phone" href="#foliotrace-holdings">{t.topMore}</a>
    </section>
  );
}

export function FolioTraceRecentSummary({ lang, recentSummary, latestEventCount, eventChanges, eventBasisChanges, eventName, eventOwnershipTitle }: {
  lang: Lang;
  recentSummary: FilingEvent[];
  latestEventCount: number;
  eventChanges: Map<FilingEvent, FilingValueChanges>;
  eventBasisChanges: Map<FilingEvent, boolean>;
  eventName: (event: FilingEvent) => string;
  eventOwnershipTitle: (event: FilingEvent, lang: Lang) => string;
}) {
  const t = STR[lang];
  return (
    <aside className="foliotrace-col-side">
      <section className="foliotrace-block" aria-labelledby="foliotrace-recent-h">
        <div className="foliotrace-block-head">
          <h2 id="foliotrace-recent-h" className="foliotrace-h2">{t.eventsTitle}</h2>
          <a className="foliotrace-more-link" href="#foliotrace-events">
            {t.eventsAll.replace("{total}", formatCount(latestEventCount))}
          </a>
        </div>
        {recentSummary.length === 0 ? (
          <p className="foliotrace-state-text">{t.eventsEmpty}</p>
        ) : (
          <ul className="foliotrace-recent">
            {recentSummary.map((event) => {
              const change = eventChanges.get(event);
              return (
                <li key={event.observationKey ?? `${event.receiptNo}:${event.corpCode}:${event.kind}`}>
                  <span className="foliotrace-recent-date foliotrace-num">{eventShortDate(event)}</span>
                  <span className="foliotrace-recent-name">
                    {eventName(event)}
                    {!change?.quantity && !change?.ownership && <small>{event.kind === "tracking-reentry" && event.source === "indirect-observation" ?
                      t.eventIndirectReentry : EVENT_KIND[lang][event.kind]}</small>}
                  </span>
                  <span className="foliotrace-recent-value foliotrace-num">
                    <span><FolioTraceFilingChangeValue value={`${formatQty(event.quantity)}${lang === "ko" ? "주" : " shares"}`}
                      direction={change?.quantity ?? null} delta={change?.quantityDelta ?? null} metric="quantity" lang={lang} /></span>
                    <span title={eventOwnershipTitle(event, lang)}><FolioTraceFilingChangeValue value={observedPercent(event.companyOwnershipPercent, event.numericKind, lang)}
                      direction={change?.ownership ?? null} delta={change?.ownershipDelta ?? null}
                      basisChanged={eventBasisChanges.get(event) === true} metric="ownership" lang={lang} /></span>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </aside>
  );
}

export function FolioTraceMarketAllocation({ lang, allocation, allocationSegments, allocationCenter, marketLabels, effectiveReferenceDate, referenceAge, valuationTradeDate }: {
  lang: Lang;
  allocation: FolioTraceMarketAllocationData;
  allocationSegments: MarketSegment[];
  allocationCenter: { text: string } | null;
  marketLabels: Record<ListingMarket, string>;
  effectiveReferenceDate: string;
  referenceAge: number | null;
  valuationTradeDate: string | null;
}) {
  const t = STR[lang];
  return (
    <figure className="foliotrace-panel foliotrace-market-allocation" aria-labelledby="foliotrace-market-chart-h">
      <h2 id="foliotrace-market-chart-h" className="foliotrace-h3">{t.marketChart}</h2>
      <figcaption className="foliotrace-note">{t.marketChartNote}</figcaption>
      <p className="foliotrace-market-total">{t.marketTotal}: <strong className="foliotrace-num">{breakableValue(formatKrw(allocation.total, lang))}</strong></p>
      {!allocation.available && <p role="status">{t.marketUnavailable}</p>}
      <div className="foliotrace-market-body">
        <MarketDonut segments={allocationSegments}
          center={allocationCenter && { label: t.marketCenter, value: allocationCenter.text }} />
        <ul className="foliotrace-market-legend">
          {LISTING_MARKETS.filter(market => market === "KOSPI" || market === "KOSDAQ" || allocation.markets[market].count > 0).map(market => {
            const value = allocation.markets[market];
            return <li key={market} data-allocation-market={market}>
              {allocationSegments.length > 0 && <span className="foliotrace-market-swatch" data-market-swatch={market} aria-hidden="true" />}
              <strong className="foliotrace-market-name">{marketLabels[market]}</strong>
              <span className="foliotrace-market-pct foliotrace-num">{value.percent === null ? "—" : value.belowMinPercent ? formatPct("0.001", lang) : formatPct(value.percent, lang)}</span>
              <span className="foliotrace-market-value foliotrace-num">{breakableValue(formatKrw(value.amount, lang))}</span>
              <small className="foliotrace-market-priced">{t.marketPriced.replace("{priced}", formatCount(value.pricedCount)).replace("{total}", formatCount(value.count))}</small>
            </li>;
          })}
        </ul>
      </div>
      <p className="foliotrace-block-hint foliotrace-market-source"><a href={marketSourceUrl} target="_blank" rel="noreferrer">{t.marketReference.replace("{date}", effectiveReferenceDate)}</a></p>
      {referenceAge !== null && referenceAge > MARKET_REFERENCE_MAX_AGE_DAYS && (
        <p className="foliotrace-reference-notice" role="note">{t.marketReferenceOld
          .replace("{days}", formatCount(referenceAge)).replace("{reference}", effectiveReferenceDate)
          .replace("{valuation}", valuationTradeDate ?? "—")}</p>
      )}
    </figure>
  );
}
