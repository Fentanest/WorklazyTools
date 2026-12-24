import type { FilingEvent, Holding } from "../contracts";
import { exclusionReasonLabel, formatPct, formatQty, sumPercentText } from "./holdings.ts";
import type { Lang, QualityFilter, SortKey } from "./holdings.ts";
import { LISTING_MARKETS } from "./markets.ts";
import type { ListingMarket } from "./markets.ts";

export type MarketFilters = { query: string; quality: QualityFilter; sortKey: SortKey };

export function initialMarketFilters(): Record<ListingMarket, MarketFilters> {
  return Object.fromEntries(LISTING_MARKETS.map(market =>
    [market, { query: "", quality: "all", sortKey: "value" }])) as Record<ListingMarket, MarketFilters>;
}

export function observedPercent(value: string | null, kind?: Holding["ownershipNumericKind"], lang: Lang = "ko"): string {
  if (value === null) return "—";
  const rendered = formatPct(value, lang);
  if (kind === "lower_bound") return `≥${rendered}`;
  if (kind === "upper_bound") return `≤${rendered}`;
  if (kind === "estimated") return `≈${rendered}`;
  return rendered;
}

export interface DelistedReferenceItem {
  nameKo: string;
  delistedDate: string | null;
}

export function sortDelistedItems<T extends DelistedReferenceItem>(items: readonly T[]): T[] {
  return [...items].sort((a, b) =>
    (a.delistedDate === null ? 1 : 0) - (b.delistedDate === null ? 1 : 0) ||
    (a.delistedDate ?? "").localeCompare(b.delistedDate ?? "") || a.nameKo.localeCompare(b.nameKo, "ko"));
}

export function ratioLineText(t: { ratioLine: string }, qa: NonNullable<Holding["quantityAdjustment"]>): string {
  return t.ratioLine.replace("{r}", formatQty(qa.reportedQuantity))
    .replace("{n}", qa.ratioNumerator).replace("{d}", qa.ratioDenominator);
}

export function eventShortDate(event: FilingEvent): string {
  return (event.basisDate ?? event.receiptDate).slice(5).replace("-", ".");
}

export function buildIndirectReentrySet(events: FilingEvent[]): Set<string> {
  return new Set(events.filter((event) => event.source === "indirect-observation" &&
    event.kind === "tracking-reentry").map((event) => `${event.corpCode}:${event.receiptNo}`));
}

export function findHoldingForEvent(holdings: Holding[], stockCode: string | null | undefined): Holding | undefined {
  if (!stockCode) return undefined;
  const rows = holdings.filter((h) => h.stockCode === stockCode);
  return rows.find((h) => h.securityKind === "common") ?? rows[0];
}

export function groupExcludedHoldings(holdings: Holding[], lang: Lang, fallbackLabel: string): { total: number; rows: Array<[string, number]> } {
  const groups = new Map<string, number>();
  let total = 0;
  for (const h of holdings) {
    if (h.estimatedValue !== null) continue;
    total += 1;
    const label = exclusionReasonLabel(h.valuationExclusionReason, lang) ?? fallbackLabel;
    groups.set(label, (groups.get(label) ?? 0) + 1);
  }
  return { total, rows: [...groups.entries()].sort((x, y) => y[1] - x[1]) };
}

export function computeConcentrationNote(
  top10: Holding[],
  copy: { concentration: string; concentrationTop: string },
  sumPercent: (values: Array<string | null>) => string | null = sumPercentText,
): string | null {
  const top2 = top10.length >= 2 ? sumPercent(top10.slice(0, 2).map((h) => h.portfolioWeightPercent)) : null;
  const all10 = top10.length >= 10 ? sumPercent(top10.map((h) => h.portfolioWeightPercent)) : null;
  if (top2 && all10) return copy.concentration.replace("{a}", "2").replace("{pa}", top2).replace("{b}", "10").replace("{pb}", all10);
  if (top2) return copy.concentrationTop.replace("{a}", "2").replace("{pa}", top2);
  return null;
}
