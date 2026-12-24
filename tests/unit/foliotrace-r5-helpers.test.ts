import assert from "node:assert/strict";
import test from "node:test";

import type { FilingEvent, Holding } from "../../src/features/foliotrace/contracts.ts";
import {
  compareParsed,
  formatCount,
  formatKrw,
  formatQty,
  groupInt,
  isNonZeroDecimal,
  parseDecimal,
  renderAmount,
  renderExact,
  renderRoundedTwo,
  reportedDelta,
  roundAbsToTwo,
  sumPercentText,
} from "../../src/features/foliotrace/ui/holdingsDecimal.ts";
import {
  assumptionSummary,
  compareFilingOrder,
  eventRangeOf,
  figureBasisKind,
  filingChangesForEvents,
  filingChangesForHoldings,
  hasReceiptNo,
  holdingKeyOf,
  holdingStatus,
  isBelowFivePercent,
  isLateFilingWithOlderBasis,
  latestFilingsByStock,
  ratioBasisChanged,
  reportedIsCombinedBasis,
  sameRatioBasis,
  selectionKeyForEvent,
  sortHoldings,
  topHoldings,
} from "../../src/features/foliotrace/ui/holdingsComparison.ts";
import {
  buildIndirectReentrySet,
  computeConcentrationNote,
  eventShortDate,
  findHoldingForEvent,
  groupExcludedHoldings,
  initialMarketFilters,
  observedPercent,
  ratioLineText,
  sortDelistedItems,
} from "../../src/features/foliotrace/ui/folioTraceHelpers.ts";

function holding(overrides: Partial<Holding> & { stockCode: string }): Holding {
  return {
    corpCode: "00100000",
    name: "Fixture Corp",
    securityKind: "common",
    quantity: "1000",
    companyOwnershipPercent: "6.10",
    receiptNo: "20260101000001",
    receiptDate: "2026-01-05",
    holdingDate: "2025-12-31",
    evidence: "dart-structured",
    tracking: "active",
    quote: {
      close: "70000",
      currency: "KRW",
      market: "KRX",
      session: "regular",
      tradeDate: "2026-01-05",
      adjusted: false,
      provider: "naver",
      observedAt: "2026-01-05T16:30:00+09:00",
      verified: true,
    },
    estimatedValue: "70000000",
    portfolioWeightPercent: "10.00",
    valuationExclusionReason: null,
    filingUrl: null,
    latestUnresolvedReceiptNo: null,
    latestUnresolvedReason: null,
    ...overrides,
  };
}

function event(overrides: Partial<FilingEvent> & { receiptNo: string; receiptDate: string }): FilingEvent {
  return {
    corpCode: "00100000",
    stockCode: "005930",
    kind: "increase",
    correctionOf: null,
    isCorrectionOrWithdrawal: false,
    quantity: "1000",
    companyOwnershipPercent: "6.00",
    source: "dart-structured",
    filingUrl: null,
    ...overrides,
  };
}

test("decimal helpers preserve exact large values and fixed-precision rounding", () => {
  assert.deepEqual(parseDecimal("  -0012.30 "), { neg: true, int: "12", frac: "30" });
  assert.equal(parseDecimal("not-a-number"), null);
  assert.equal(parseDecimal(null), null);
  assert.equal(groupInt("1234567"), "1,234,567");
  assert.equal(renderExact(parseDecimal("-1234.50")!), "-1,234.50");
  assert.equal(renderAmount(parseDecimal("1234.00")!), "1,234");
  assert.equal(formatKrw("9007199254740993", "en"), "₩9,007,199,254,740,993");
  assert.equal(formatKrw(null, "ko"), "—");
  assert.equal(formatQty("2120278.0"), "2,120,278");
  assert.equal(formatCount(1234567), "1,234,567");
  assert.equal(sumPercentText(["1.2345", "2.3456"]), "3.6%");
  assert.equal(sumPercentText(["1", null]), null);
  assert.equal(sumPercentText(["-1", "2"]), null);
  assert.equal(isNonZeroDecimal(parseDecimal("0.000")!), false);
  assert.equal(isNonZeroDecimal(parseDecimal("0.001")!), true);
  assert.equal(roundAbsToTwo(parseDecimal("12.345")!), "1235");
  assert.equal(renderRoundedTwo("1235"), "12.35");
  assert.equal(roundAbsToTwo(parseDecimal("0.004")!), "0");
  assert.equal(renderRoundedTwo("0"), "0.00");
  assert.equal(compareParsed(parseDecimal("10.5")!, parseDecimal("10.50")!), 0);
  assert.equal(compareParsed(parseDecimal("5.01")!, parseDecimal("5")!), 1);
  assert.equal(compareParsed(parseDecimal("-5")!, parseDecimal("-4")!), -1);
  assert.equal(reportedDelta("9007199254740993", "9007199254740990"), "3");
  assert.equal(reportedDelta("10.25", "10.5"), "-0.25");
  assert.equal(reportedDelta(null, "1"), null);
});

test("comparison helpers match filing order, basis and reported deltas", () => {
  const older = event({ receiptNo: "20260101000001", receiptDate: "2026-01-01", basisDate: "2026-01-01" });
  const newer = event({
    receiptNo: "20260201000001", receiptDate: "2026-02-01", basisDate: "2026-02-01",
    quantity: "1500", companyOwnershipPercent: "6.50", ratioBasisKind: "common_only",
  });
  older.ratioBasisKind = "common_only";
  assert.ok(compareFilingOrder(newer, older) > 0);
  assert.equal(compareFilingOrder({ ...older }, { ...older }), 0);
  assert.equal(figureBasisKind({}), null);
  assert.equal(figureBasisKind({ ratioBasisKind: "common_only" }), "common_only");
  assert.equal(sameRatioBasis({ ratioBasisKind: "voting_rights" }, { ratioBasisKind: "common_only" }), true);
  assert.equal(sameRatioBasis({ ratioBasisKind: "common_only" }, { ratioBasisKind: "issued_total" }), false);
  assert.equal(sameRatioBasis({}, {}), true);
  assert.equal(ratioBasisChanged({ ratioBasisKind: "common_only" }, { ratioBasisKind: "issued_total" }), true);
  assert.equal(ratioBasisChanged({ ratioBasisKind: "voting_rights" }, { ratioBasisKind: "common_only" }), false);
  assert.equal(ratioBasisChanged({}, { ratioBasisKind: "issued_total" }), false);
  assert.equal(reportedIsCombinedBasis("unverified", null, false), true);
  assert.equal(reportedIsCombinedBasis("common_only", "11012", false), true);
  assert.equal(reportedIsCombinedBasis("common_only", "A2", false), false);
  assert.equal(reportedIsCombinedBasis("voting_rights", "A1", false), false);

  const changes = filingChangesForEvents([newer, older]);
  assert.deepEqual(changes.get(newer), {
    quantity: "up", ownership: "up", quantityDelta: "500", ownershipDelta: "0.5",
  });
  const holdingRow = holding({
    stockCode: "005930", quantity: "1500", companyOwnershipPercent: "6.50",
    receiptNo: "20260201000001", receiptDate: "2026-02-01", ratioBasisKind: "common_only",
  });
  const holdingChanges = filingChangesForHoldings([holdingRow], [older, newer]);
  assert.deepEqual(holdingChanges.get(holdingRow), {
    quantity: "up", ownership: "up", quantityDelta: "500", ownershipDelta: "0.5",
  });
});

test("holding identity, status, filtering order and summaries", () => {
  assert.equal(holdingKeyOf({ stockCode: "005930", securityKind: "common", receiptNo: null }), "005930:common:ye");
  assert.equal(holdingKeyOf({ stockCode: "005930", securityKind: "common", receiptNo: "20260101000001" }), "005930:common:20260101000001");
  const preferred = holding({ stockCode: "005930", securityKind: "preferred", receiptNo: "20260101000002" });
  const common = holding({ stockCode: "005930", securityKind: "common", receiptNo: "20260101000003" });
  const sampleEvent = event({ receiptNo: "20260101000004", receiptDate: "2026-01-05" });
  assert.equal(selectionKeyForEvent(sampleEvent, [preferred, common]), holdingKeyOf(common));
  assert.equal(selectionKeyForEvent(sampleEvent, []), "005930");
  assert.equal(hasReceiptNo("20260101000001"), true);
  assert.equal(hasReceiptNo(null), false);
  assert.equal(hasReceiptNo("00000000000000"), false);
  assert.equal(isBelowFivePercent(holding({ stockCode: "005930", companyOwnershipPercent: "4.99" })), true);
  assert.equal(isBelowFivePercent(holding({ stockCode: "005930", companyOwnershipPercent: "5" })), false);
  assert.equal(isBelowFivePercent(holding({ stockCode: "005930", companyOwnershipPercent: "1.23", ratioBasisKind: "preferred_only" })), false);
  assert.equal(holdingStatus(holding({ stockCode: "005930" })), "included");
  assert.equal(holdingStatus(holding({ stockCode: "005930", quote: null })), "excluded");
  assert.equal(holdingStatus(holding({ stockCode: "005930", tracking: "below-5-percent" })), "exit");
  assert.equal(holdingStatus(holding({ stockCode: "005930", evidence: "unresolved-latest" })), "unresolved");

  const rows = [
    holding({ stockCode: "000001", estimatedValue: "300", receiptDate: "2026-01-01", portfolioWeightPercent: "30.00" }),
    holding({ stockCode: "000002", estimatedValue: null, receiptDate: "2026-03-01", portfolioWeightPercent: "10.00" }),
    holding({ stockCode: "000003", estimatedValue: "100", receiptDate: "2026-02-01", portfolioWeightPercent: "20.00" }),
  ];
  assert.deepEqual(sortHoldings(rows, "value").map((row) => row.stockCode), ["000001", "000003", "000002"]);
  assert.deepEqual(sortHoldings(rows, "receipt").map((row) => row.stockCode), ["000002", "000003", "000001"]);
  assert.deepEqual(topHoldings(rows, 2).map((row) => row.stockCode), ["000001", "000003"]);

  const older = event({ receiptNo: "20260101000001", receiptDate: "2026-01-01", basisDate: "2026-01-01" });
  const newer = event({ receiptNo: "20260201000001", receiptDate: "2026-02-01", basisDate: "2026-02-01" });
  const latest = latestFilingsByStock([older, newer, event({ stockCode: "000660", receiptNo: "20260115000001", receiptDate: "2026-01-15" })]);
  assert.deepEqual(latest.map((row) => row.receiptNo), ["20260201000001", "20260115000001"]);
  assert.deepEqual(eventRangeOf([older, newer]), { from: "2026-01-01", to: "2026-02-01", count: 2 });
  assert.equal(eventRangeOf([]), null);
  assert.equal(isLateFilingWithOlderBasis(
    event({ receiptNo: "20260210000001", receiptDate: "2026-02-10", basisDate: "2025-12-15" }),
    holding({ stockCode: "005930", holdingDate: "2025-12-31", receiptDate: "2026-01-05" }),
  ), true);
  assert.equal(isLateFilingWithOlderBasis(
    event({ receiptNo: "20260210000001", receiptDate: "2026-02-10", basisDate: "2026-01-31" }),
    holding({ stockCode: "005930", holdingDate: "2025-12-31", receiptDate: "2026-01-05" }),
  ), false);

  const assumed = assumptionSummary([
    holding({ stockCode: "000001", estimatedValue: "100", quantityAssumption: { code: "rights_offering_not_subscribed", offerings: [] } }),
    holding({ stockCode: "000002", estimatedValue: "250.5" }),
    holding({ stockCode: "000003", estimatedValue: null, quantityAssumption: { code: "rights_offering_not_subscribed", offerings: [] } }),
  ]);
  assert.deepEqual(assumed, { count: 1, value: "100" });
});

test("page helpers keep market filters, labels, sorting and aggregates", () => {
  const filters = initialMarketFilters();
  assert.deepEqual(Object.keys(filters), ["KOSPI", "KOSDAQ", "KONEX", "UNKNOWN"]);
  assert.deepEqual(filters.KOSPI, { query: "", quality: "all", sortKey: "value" });
  assert.equal(observedPercent("5.0"), "5.00%");
  assert.equal(observedPercent("5.0", "lower_bound"), "≥5.00%");
  assert.equal(observedPercent("5.0", "upper_bound"), "≤5.00%");
  assert.equal(observedPercent("5.0", "estimated"), "≈5.00%");
  assert.equal(observedPercent(null), "—");
  assert.equal(observedPercent("5.0", "exact", "en"), "5.00%");

  const sorted = sortDelistedItems([
    { nameKo: "B", delistedDate: "2026-02-01" },
    { nameKo: "A", delistedDate: null },
    { nameKo: "A", delistedDate: "2026-01-01" },
    { nameKo: "A", delistedDate: "2026-02-01" },
  ]);
  assert.deepEqual(sorted.map((item) => `${item.nameKo}:${item.delistedDate ?? "none"}`), [
    "A:2026-01-01", "A:2026-02-01", "B:2026-02-01", "A:none",
  ]);
  assert.equal(ratioLineText({ ratioLine: "Ratio {r} x {n}/{d}" }, {
    reportedQuantity: "1234", ratioNumerator: "2", ratioDenominator: "1", events: [],
  }), "Ratio 1,234 x 2/1");
  assert.equal(eventShortDate(event({ receiptNo: "20260101000001", receiptDate: "2026-04-06", basisDate: "2026-03-05" })), "03.05");
  assert.equal(eventShortDate(event({ receiptNo: "20260101000001", receiptDate: "2026-04-06" })), "04.06");

  const reentries = buildIndirectReentrySet([
    event({ receiptNo: "20260101000001", receiptDate: "2026-01-01", source: "indirect-observation", kind: "tracking-reentry", corpCode: "C1" }),
    event({ receiptNo: "20260102000001", receiptDate: "2026-01-02", source: "indirect-observation", kind: "increase", corpCode: "C2" }),
  ]);
  assert.deepEqual([...reentries], ["C1:20260101000001"]);

  const preferred = holding({ stockCode: "005930", securityKind: "preferred" });
  const common = holding({ stockCode: "005930", securityKind: "common" });
  assert.equal(findHoldingForEvent([preferred, common], "005930"), common);
  assert.equal(findHoldingForEvent([preferred], "005930"), preferred);
  assert.equal(findHoldingForEvent([preferred], null), undefined);

  const excluded = groupExcludedHoldings([
    holding({ stockCode: "000001", estimatedValue: null, valuationExclusionReason: "zero_quantity" }),
    holding({ stockCode: "000002", estimatedValue: null, valuationExclusionReason: "zero_quantity" }),
    holding({ stockCode: "000003", estimatedValue: null, valuationExclusionReason: null }),
    holding({ stockCode: "000004", estimatedValue: "100" }),
  ], "en", "Excluded");
  assert.deepEqual(excluded, {
    total: 3,
    rows: [["Excluded: zero quantity", 2], ["Excluded", 1]],
  });

  const copy = { concentration: "top {a} {pa} / {b} {pb}", concentrationTop: "top {a} {pa}" };
  const ten = Array.from({ length: 10 }, (_, index) => holding({ stockCode: `00000${index}`, portfolioWeightPercent: "10.00" }));
  assert.equal(computeConcentrationNote(ten, copy), "top 2 20.0% / 10 100.0%");
  assert.equal(computeConcentrationNote(ten.slice(0, 2), copy), "top 2 20.0%");
  assert.equal(computeConcentrationNote(ten.slice(0, 1), copy), null);
});
