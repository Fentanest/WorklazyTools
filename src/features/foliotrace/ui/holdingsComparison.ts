import type { FilingEvent, Holding, RatioBasisKind } from "../contracts";
import type { HoldingStatus, SortKey } from "./holdings.ts";
import { compareParsed, parseDecimal, reportedDelta } from "./holdingsDecimal.ts";

export type FilingChangeDirection = "up" | "down" | null;
export interface FilingValueChanges {
  quantity: FilingChangeDirection;
  ownership: FilingChangeDirection;
  quantityDelta: string | null;
  ownershipDelta: string | null;
}

const DIRECT_EVENT_SOURCES = new Set<FilingEvent["source"]>([
  "legacy-import", "dart-structured", "dart-document",
]);
const DIRECT_HOLDING_EVIDENCE = new Set<Holding["evidence"]>([
  "legacy-import", "dart-structured", "dart-document",
]);

function deltaDirection(delta: string | null): FilingChangeDirection {
  return delta === null || delta === "0" ? null : delta.startsWith("-") ? "down" : "up";
}

/** Pipeline observation order: basis date -> receipt date -> receipt number.
 * Older snapshots without a basis date fall back to their receipt date. */
export function compareFilingOrder(a: FilingEvent, b: FilingEvent): number {
  return (a.basisDate ?? a.receiptDate).localeCompare(b.basisDate ?? b.receiptDate) ||
    a.receiptDate.localeCompare(b.receiptDate) || a.receiptNo.localeCompare(b.receiptNo);
}

/** Stable identity of one holding row: the combined-preferred aggregate reuses the
 * common code's company, so a bare stock code no longer identifies one row. */
export function holdingKeyOf(h: Pick<Holding, "stockCode" | "securityKind" | "receiptNo">): string {
  return `${h.stockCode}:${h.securityKind}:${h.receiptNo ?? "ye"}`;
}

/** Selection key for an event's name button: the common-share holding when one exists,
 * otherwise the event's own key (history-only sheet). */
export function selectionKeyForEvent(event: FilingEvent, holdings: Holding[]): string {
  const rows = holdings.filter((h) => event.stockCode != null && h.stockCode === event.stockCode);
  const common = rows.find((h) => h.securityKind === "common") ?? rows[0];
  return common ? holdingKeyOf(common) : (event.stockCode ?? `corp:${event.corpCode}`);
}

/** Ratio basis of one figure: null/undefined means an older snapshot without basis info. */
export function figureBasisKind(figure: Pick<FilingEvent, "ratioBasisKind"> | Pick<Holding, "ratioBasisKind">): RatioBasisKind | null {
  return figure.ratioBasisKind ?? null;
}

const COMMON_BASIS: ReadonlySet<RatioBasisKind> = new Set(["voting_rights", "common_only"]);

function basisGroup(kind: RatioBasisKind | null): string | null {
  if (kind === null) return null;
  return COMMON_BASIS.has(kind) ? "common" : kind;
}

/**
 * Whether two reported ownership figures may be subtracted. Only figures with
 * equal *known* bases compare; a basis change (or an unknown side against a known
 * one) never produces a numeric delta. Voting-rights and common-only figures share
 * the common-share group. Figures from snapshots without any basis info keep the
 * legacy behavior (they cannot be told apart).
 */
export function sameRatioBasis(
  current: Pick<FilingEvent, "ratioBasisKind"> | Pick<Holding, "ratioBasisKind">,
  previous: Pick<FilingEvent, "ratioBasisKind"> | Pick<Holding, "ratioBasisKind">,
): boolean {
  const left = figureBasisKind(current);
  const right = figureBasisKind(previous);
  if (left === null && right === null) return true;
  if (left === null || right === null) return false;
  return basisGroup(left) === basisGroup(right);
}

/** True when both figures carry a known basis and the basis groups differ: show "basis change", not a delta. */
export function ratioBasisChanged(
  current: Pick<FilingEvent, "ratioBasisKind"> | Pick<Holding, "ratioBasisKind">,
  previous: Pick<FilingEvent, "ratioBasisKind"> | Pick<Holding, "ratioBasisKind">,
): boolean {
  const left = figureBasisKind(current);
  const right = figureBasisKind(previous);
  return left !== null && right !== null && basisGroup(left) !== basisGroup(right);
}

/**
 * Whether a preserved filing percentage (`reportedCompanyOwnershipPercent`) uses the
 * combined (common + preferred total) basis. Unverified A2 figures and preferred-kind
 * rows always quote the combined filing ratio; a common-only figure does so only when
 * its denominator came from a quarterly report rather than the filing itself.
 */
export function reportedIsCombinedBasis(
  kind: RatioBasisKind | null | undefined,
  denReport: string | null | undefined,
  isPreferredRow: boolean,
): boolean {
  if (kind === "unverified") return true;
  if (isPreferredRow) return true;
  return kind === "common_only" && denReport != null && denReport !== "A2";
}

/** Raw reported events only; corrections, first reports and indirect estimates stay neutral. */
export function filingChangesForEvents(events: FilingEvent[]): Map<FilingEvent, FilingValueChanges> {
  const bySecurity = new Map<string, FilingEvent[]>();
  for (const event of events) {
    if (!event.stockCode || !DIRECT_EVENT_SOURCES.has(event.source)) continue;
    const key = `${event.corpCode}:${event.stockCode}`;
    const filings = bySecurity.get(key) ?? [];
    filings.push(event);
    bySecurity.set(key, filings);
  }
  const changes = new Map<FilingEvent, FilingValueChanges>();
  for (const filings of bySecurity.values()) {
    filings.sort(compareFilingOrder);
    for (let index = 1; index < filings.length; index++) {
      const current = filings[index], previous = filings[index - 1];
      if (current.isCorrectionOrWithdrawal !== false || previous.isCorrectionOrWithdrawal !== false ||
          current.correctionOf || previous.correctionOf ||
          current.kind === "new-report" || current.kind === "tracking-reentry") continue;
      const quantityDelta = reportedDelta(current.quantity, previous.quantity);
      const exactOwnership = (current.numericKind == null || current.numericKind === "exact") &&
        (previous.numericKind == null || previous.numericKind === "exact");
      // Ownership compares only within the same basis group. A cross-basis pair
      // shows a basis change instead.
      const ownershipDelta = exactOwnership && sameRatioBasis(current, previous)
        ? reportedDelta(current.companyOwnershipPercent, previous.companyOwnershipPercent) : null;
      changes.set(current, { quantity: deltaDirection(quantityDelta), ownership: deltaDirection(ownershipDelta), quantityDelta, ownershipDelta });
    }
  }
  return changes;
}

/**
 * Per-event basis-change flags for the same pairs `filingChangesForEvents` walks:
 * true when the current and previous figures carry different known bases.
 */
export function filingBasisChangesForEvents(events: FilingEvent[]): Map<FilingEvent, boolean> {
  const bySecurity = new Map<string, FilingEvent[]>();
  for (const event of events) {
    if (!event.stockCode || !DIRECT_EVENT_SOURCES.has(event.source)) continue;
    const key = `${event.corpCode}:${event.stockCode}`;
    const filings = bySecurity.get(key) ?? [];
    filings.push(event);
    bySecurity.set(key, filings);
  }
  const changed = new Map<FilingEvent, boolean>();
  for (const filings of bySecurity.values()) {
    filings.sort(compareFilingOrder);
    for (let index = 1; index < filings.length; index++) {
      const current = filings[index], previous = filings[index - 1];
      if (current.isCorrectionOrWithdrawal !== false || previous.isCorrectionOrWithdrawal !== false ||
          current.correctionOf || previous.correctionOf ||
          current.kind === "new-report" || current.kind === "tracking-reentry") continue;
      changed.set(current, ratioBasisChanged(current, previous));
    }
  }
  return changed;
}

function sameReportedValue(left: string | null, right: string | null): boolean {
  const leftValue = parseDecimal(left);
  const rightValue = parseDecimal(right);
  return leftValue !== null && rightValue !== null && compareParsed(leftValue, rightValue) === 0;
}

/**
 * Compare the table's two reported numbers with the immediately preceding
 * filing for the same security. This describes the reported numbers only;
 * it does not infer trades or compare third-party ownership observations.
 */
export function filingChangesForHoldings(
  holdings: Holding[], events: FilingEvent[],
): Map<Holding, FilingValueChanges> {
  const latestBySecurity = new Map<string, FilingEvent>();
  for (const event of events) {
    if (!event.stockCode || !DIRECT_EVENT_SOURCES.has(event.source)) continue;
    const key = `${event.corpCode}:${event.stockCode}`;
    const prior = latestBySecurity.get(key);
    if (!prior || compareFilingOrder(event, prior) > 0) latestBySecurity.set(key, event);
  }
  const eventChanges = filingChangesForEvents(events);
  const changes = new Map<Holding, FilingValueChanges>();
  for (const holding of holdings) {
    if (!DIRECT_HOLDING_EVIDENCE.has(holding.evidence)) continue;
    // The combined-preferred aggregate has no per-filing event series: never colour it.
    if (holding.preferredCombined) continue;
    const current = latestBySecurity.get(`${holding.corpCode}:${holding.stockCode}`);
    if (!current || current.receiptNo !== holding.receiptNo) continue;
    // Ratio-adjusted quantities are estimates, not reported figures: never colour them as a trade.
    if (holding.quantityAdjustment || holding.quantityAssumption) continue;
    const change = eventChanges.get(current);
    if (!change) continue;
    const quantityDelta = sameReportedValue(holding.quantity, current.quantity) ? change.quantityDelta : null;
    const exactOwnership = (holding.ownershipNumericKind == null || holding.ownershipNumericKind === "exact") &&
      sameReportedValue(holding.companyOwnershipPercent, current.companyOwnershipPercent);
    const ownershipDelta = exactOwnership && sameRatioBasis(holding, current) ? change.ownershipDelta : null;
    const quantity = deltaDirection(quantityDelta), ownership = deltaDirection(ownershipDelta);
    if (quantity || ownership) changes.set(holding, { quantity, ownership, quantityDelta, ownershipDelta });
  }
  return changes;
}

/** Holdings whose latest filing pair carries different known bases (show "basis change"). */
export function filingBasisChangesForHoldings(
  holdings: Holding[], events: FilingEvent[],
): Map<Holding, boolean> {
  const latestBySecurity = new Map<string, FilingEvent>();
  for (const event of events) {
    if (!event.stockCode || !DIRECT_EVENT_SOURCES.has(event.source)) continue;
    const key = `${event.corpCode}:${event.stockCode}`;
    const prior = latestBySecurity.get(key);
    if (!prior || compareFilingOrder(event, prior) > 0) latestBySecurity.set(key, event);
  }
  const eventBasisChanges = filingBasisChangesForEvents(events);
  const changed = new Map<Holding, boolean>();
  for (const holding of holdings) {
    if (!DIRECT_HOLDING_EVIDENCE.has(holding.evidence)) continue;
    if (holding.preferredCombined) continue;
    const current = latestBySecurity.get(`${holding.corpCode}:${holding.stockCode}`);
    if (!current || current.receiptNo !== holding.receiptNo) continue;
    if (eventBasisChanges.get(current) === true &&
        sameReportedValue(holding.companyOwnershipPercent, current.companyOwnershipPercent)) {
      changed.set(holding, true);
    }
  }
  return changed;
}

/** Year-end list rows carry no receipt (null; the all-zero placeholder of early dry-runs counts as none). */
export function hasReceiptNo(receiptNo: string | null): receiptNo is string {
  return receiptNo !== null && !/^0{14}$/.test(receiptNo);
}

/**
 * True when the reported ownership is a decimal below 5 (rows kept in the list but
 * outside the 5% filing threshold). The 5% tracking rule is company-level and runs on
 * the voting-rights/common basis, so per-class ratios (preferred_only, preferred_combined)
 * never read as "below 5%": the same company's common row carries the status separately,
 * and the combined aggregate is outside tracking by construction. All other rows — common
 * rows and year-end preferred rows without a recomputed basis — keep the previous behavior.
 */
export function isBelowFivePercent(h: Holding): boolean {
  if (h.ratioBasisKind === "preferred_only" || h.ratioBasisKind === "preferred_combined") return false;
  const ownership = parseDecimal(h.companyOwnershipPercent);
  const threshold = parseDecimal("5");
  return ownership !== null && threshold !== null && compareParsed(ownership, threshold) < 0;
}

export function holdingStatus(h: Holding): HoldingStatus {
  if (h.quantityAssumption && h.quote !== null && h.estimatedValue !== null) return "assumed";
  if (h.tracking === "below-5-percent") return "exit";
  if (h.evidence === "unresolved-latest") return "unresolved";
  if (h.quote === null || h.estimatedValue === null) return "excluded";
  return "included";
}

function sortField(h: Holding, sortKey: SortKey): string | null {
  if (sortKey === "value") return h.estimatedValue;
  if (sortKey === "weight") return h.portfolioWeightPercent;
  if (sortKey === "ownership") return h.companyOwnershipPercent;
  return null;
}

export function sortHoldings(holdings: Holding[], sortKey: SortKey): Holding[] {
  return [...holdings].sort((a, b) => {
    if (sortKey === "receipt") return b.receiptDate.localeCompare(a.receiptDate);
    // Exact decimal ordering; null/invalid strings sort last, never via Number.
    const pa = parseDecimal(sortField(a, sortKey));
    const pb = parseDecimal(sortField(b, sortKey));
    if (pa === null && pb === null) return 0;
    if (pa === null) return 1;
    if (pb === null) return -1;
    return -compareParsed(pa, pb);
  });
}

export function topHoldings(holdings: Holding[], limit = 8): Holding[] {
  return holdings
    .filter((h) => parseDecimal(h.portfolioWeightPercent) !== null)
    .sort((a, b) =>
      -compareParsed(
        parseDecimal(a.portfolioWeightPercent)!,
        parseDecimal(b.portfolioWeightPercent)!,
      ),
    )
    .slice(0, limit);
}

export interface EventRange {
  from: string;
  to: string;
  count: number;
}

/**
 * A display-only projection in pipeline observation order (basis date,
 * receipt date, receipt number), per security; company fallback for unknown codes.
 * Corrections and withdrawals participate normally in the same order.
 * Keep the original objects/array for the complete disclosure history.
 */
export function latestFilingsByStock(events: readonly FilingEvent[]): FilingEvent[] {
  const latest = new Map<string, FilingEvent>();
  for (const event of events) {
    const key = event.stockCode ? `stock:${event.stockCode}` : `corp:${event.corpCode}`;
    const prior = latest.get(key);
    if (!prior || compareFilingOrder(event, prior) > 0) {
      latest.set(key, event);
    }
  }
  return [...latest.values()].sort((a, b) => compareFilingOrder(b, a));
}

/** A later receipt can describe an earlier holding date; this does not change the selected filing. */
export function isLateFilingWithOlderBasis(event: FilingEvent, holding: Holding | undefined): boolean {
  return !!(holding?.holdingDate && event.basisDate && event.receiptDate > holding.receiptDate &&
    event.basisDate < holding.holdingDate);
}

export function eventRangeOf(events: FilingEvent[]): EventRange | null {
  if (!events.length) return null;
  const dates = events.map((e) => e.receiptDate).sort();
  return { from: dates[0], to: dates[dates.length - 1], count: events.length };
}

/** Exact decimal sum for the included assumption subset, never floating-point money. */
export function assumptionSummary(holdings: Holding[]): { count: number; value: string } {
  let count = 0, total = '0';
  for (const holding of holdings) {
    if (!holding.quantityAssumption || holding.estimatedValue === null) continue;
    count++;
    total = reportedDelta(total, reportedDelta('0', holding.estimatedValue))!;
  }
  return { count, value: total };
}
