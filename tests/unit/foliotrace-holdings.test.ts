import assert from "node:assert/strict";
import test from "node:test";

import type { FilingEvent, Holding } from "../../src/features/foliotrace/contracts.ts";
import {
  approxNumber,
  compactKrw,
  eventRangeOf,
  exclusionReasonLabel,
  filingChangesForHoldings,
  filterHoldings,
  formatKrw,
  formatCount,
  formatKstTimestamp,
  formatPctShort,
  formatPct,
  formatPercentagePoint,
  formatQty,
  hasReceiptNo,
  holdingStatus,
  isBelowFivePercent,
  latestUnresolvedReasonLabel,
  quotePriceDetail,
  quoteSessionLabel,
  sortHoldings,
  sumPercentText,
  topHoldings,
} from "../../src/features/foliotrace/ui/holdings.ts";
import { dartFilingUrl } from "../../src/features/foliotrace/data/dartLink.ts";
import { getFaqsForPath } from "../../src/i18n/guideData.ts";

test("publication timestamps use the same Seoul instant in both languages", () => {
  const instant = "2026-09-26T15:30:00Z";
  assert.match(formatKstTimestamp(instant, "ko") ?? "", /2026.*9.*27.*00:30.*KST/);
  assert.match(formatKstTimestamp(instant, "en") ?? "", /Sep.*27.*2026.*00:30.*KST/);
  assert.equal(formatKstTimestamp(null, "ko"), null);
  assert.equal(formatKstTimestamp("invalid", "en"), null);
});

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
    filingUrl: "https://dart.fss.or.kr/example",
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
    companyOwnershipPercent: "6.10",
    source: "dart-structured",
    filingUrl: null,
    ...overrides,
  };
}

test("financial display preserves >2^53 decimal strings exactly", () => {
  // Number("9007199254740993") === 9007199254740992: must not round.
  assert.equal(formatKrw("9007199254740993", "ko"), "₩9,007,199,254,740,993");
  assert.equal(formatKrw("9007199254740993", "en"), "₩9,007,199,254,740,993");
  assert.equal(formatQty("9007199254740993"), "9,007,199,254,740,993");
  assert.equal(formatPct("9007199254740993"), "9,007,199,254,740,993.00%");
});

test("screen percents round to two decimals (real public values 9.949702, 0.000264)", () => {
  assert.equal(formatPct("12.3456"), "12.35%");
  assert.equal(formatPct("6.10"), "6.10%");
  assert.equal(formatPct("9.949702"), "9.95%");
  assert.equal(formatPct("28.298641"), "28.30%");
  assert.equal(formatPct("9.2"), "9.20%");
  assert.equal(formatPct("0.005"), "0.01%");
  assert.equal(formatPct("9.995"), "10.00%");
  assert.equal(formatPct("0"), "0.00%");
  assert.equal(formatPct("-0.00"), "0.00%");
  assert.equal(formatPct("0.004"), "0.01% 미만");
  assert.equal(formatPct("0.000264"), "0.01% 미만");
  assert.equal(formatPct("0.004", "en"), "<0.01%");
  assert.equal(formatPct("0.000264", "en"), "<0.01%");
  assert.equal(formatPct("-0.004"), "−0.01% 미만");
  assert.equal(formatPct("-0.004", "en"), "−<0.01%");
  assert.equal(formatPctShort("9.949702"), "9.95%");
  assert.equal(formatPctShort("0.000264"), "0.01% 미만");
  assert.equal(formatPercentagePoint("0.25", "ko"), "0.25");
  assert.equal(formatPercentagePoint("0", "ko"), "0.00");
  assert.equal(formatPercentagePoint("0.001", "ko"), "0.01 미만");
  assert.equal(formatPercentagePoint("-0.001", "ko"), "−0.01 미만");
  assert.equal(formatPercentagePoint("0.001", "en"), "<0.01");
  assert.equal(formatPercentagePoint("-0.001", "en"), "−<0.01");
});

test("quantity and won labels omit only all-zero fractional digits", () => {
  assert.equal(formatQty("2120278.0"), "2,120,278");
  assert.equal(formatKrw("114196460716685.0", "ko"), "₩114,196,460,716,685");
  assert.equal(formatKrw("114196460716685.000", "en"), "₩114,196,460,716,685");
  assert.equal(formatQty("2120278.010"), "2,120,278.010");
  assert.equal(formatPct("5.0"), "5.00%");
});

test("financial display renders null and non-decimal input as em-dash, never NaN", () => {
  assert.equal(formatKrw(null, "ko"), "—");
  assert.equal(formatPct(null), "—");
  assert.equal(formatQty(null), "—");
  for (const bad of ["not-a-number", "Infinity", "NaN", "1e5", "", "12,000"]) {
    assert.equal(formatKrw(bad, "ko"), "—", bad);
    assert.equal(formatQty(bad), "—", bad);
    assert.equal(formatPct(bad), "—", bad);
  }
  const ko = formatKrw("70000000", "ko");
  assert.ok(ko.includes("70,000,000"), `unexpected ko value: ${ko}`);
  assert.ok(!ko.includes("NaN"), `NaN leaked: ${ko}`);
});

test("table filing colors compare quantity and ownership independently with exact decimals", () => {
  const currentHolding = holding({ stockCode: "005930", receiptNo: "20260103000001",
    quantity: "9007199254740993", companyOwnershipPercent: "6.10" });
  const previous = event({ receiptNo: "20260102000001", receiptDate: "2026-01-02",
    quantity: "9007199254740992", companyOwnershipPercent: "6.20" });
  const current = event({ receiptNo: currentHolding.receiptNo, receiptDate: "2026-01-03", kind: "other",
    quantity: currentHolding.quantity, companyOwnershipPercent: currentHolding.companyOwnershipPercent,
    source: "legacy-import" });
  assert.deepEqual(filingChangesForHoldings([currentHolding], [current, previous]).get(currentHolding),
    { quantity: "up", ownership: "down", quantityDelta: "1", ownershipDelta: "-0.1" });

  const sameQuantity = holding({ ...currentHolding, quantity: "1000.0", companyOwnershipPercent: "6.30" });
  assert.deepEqual(filingChangesForHoldings([sameQuantity], [
    { ...current, quantity: "1000", companyOwnershipPercent: "6.30" },
    { ...previous, quantity: "1000.00", companyOwnershipPercent: "6.20" },
  ]).get(sameQuantity), { quantity: null, ownership: "up", quantityDelta: "0", ownershipDelta: "0.1" });
});

test("first reports, corrections, and indirect holdings keep their normal text color", () => {
  const currentHolding = holding({ stockCode: "005930", receiptNo: "20260103000001" });
  const previous = event({ receiptNo: "20260102000001", receiptDate: "2026-01-02",
    quantity: "900", companyOwnershipPercent: "5.10" });
  const current = event({ receiptNo: currentHolding.receiptNo, receiptDate: "2026-01-03" });
  assert.equal(filingChangesForHoldings([currentHolding], [current]).has(currentHolding), false);
  assert.equal(filingChangesForHoldings([currentHolding], [{ ...current, kind: "new-report" }, previous]).has(currentHolding), false);
  assert.equal(filingChangesForHoldings([currentHolding], [{ ...current, kind: "tracking-reentry" }, previous]).has(currentHolding), false);
  assert.equal(filingChangesForHoldings([currentHolding], [{ ...current, correctionOf: previous.receiptNo }, previous]).has(currentHolding), false);
  assert.equal(filingChangesForHoldings([currentHolding], [current, { ...previous, correctionOf: "20260101000001" }]).has(currentHolding), false);
  assert.equal(filingChangesForHoldings([currentHolding], [{ ...current, isCorrectionOrWithdrawal: true }, previous]).has(currentHolding), false);
  assert.equal(filingChangesForHoldings([currentHolding], [current, { ...previous, kind: "other", correctionOf: null, isCorrectionOrWithdrawal: true }]).has(currentHolding), false);
  assert.equal(filingChangesForHoldings([currentHolding], [current, { ...previous, isCorrectionOrWithdrawal: null }]).has(currentHolding), false);
  assert.equal(filingChangesForHoldings([currentHolding], [{ ...current, isCorrectionOrWithdrawal: undefined }, previous]).has(currentHolding), false);
  const indirect = holding({ ...currentHolding, evidence: "issuer-scope-observation" });
  assert.equal(filingChangesForHoldings([indirect], [current, previous]).has(indirect), false);
  const lowerBound = holding({ ...currentHolding, ownershipNumericKind: "lower_bound" });
  assert.deepEqual(filingChangesForHoldings([lowerBound], [current, previous]).get(lowerBound),
    { quantity: "up", ownership: null, quantityDelta: "100", ownershipDelta: null });
});

test("a missing value in the immediately preceding filing stays neutral for that field", () => {
  const currentHolding = holding({ stockCode: "005930", receiptNo: "20260103000001",
    quantity: "1000", companyOwnershipPercent: "6.10" });
  const older = event({ receiptNo: "20260101000001", receiptDate: "2026-01-01",
    quantity: "500", companyOwnershipPercent: "5.00" });
  const previous = event({ receiptNo: "20260102000001", receiptDate: "2026-01-02",
    quantity: null, companyOwnershipPercent: "6.20" });
  const current = event({ receiptNo: currentHolding.receiptNo, receiptDate: "2026-01-03" });
  assert.deepEqual(filingChangesForHoldings([currentHolding], [older, current, previous]).get(currentHolding),
    { quantity: null, ownership: "down", quantityDelta: null, ownershipDelta: "-0.1" });
  const otherSecurity = { ...older, stockCode: "000660" };
  assert.equal(filingChangesForHoldings([currentHolding], [current, otherSecurity]).has(currentHolding), false);
});

test("approxNumber exists only for bar sizing and never throws", () => {
  assert.equal(approxNumber(null), 0);
  assert.equal(approxNumber("not-a-number"), 0);
  assert.ok(approxNumber("10.00") > 0);
});

test("decimal ordering distinguishes adjacent values above 2^53", () => {
  const rows = [
    holding({ stockCode: "lower", estimatedValue: "9007199254740992" }),
    holding({ stockCode: "upper", estimatedValue: "9007199254740993" }),
    holding({ stockCode: "top", estimatedValue: "9007199254740993.5" }),
  ];
  // A Number-based sort ties the first two; exact decimal sort must not.
  assert.deepEqual(
    sortHoldings(rows, "value").map((h) => h.stockCode),
    ["top", "upper", "lower"],
  );
});

test("decimal ordering handles fractions, signs, and leading zeros", () => {
  const rows = [
    holding({ stockCode: "frac-short", companyOwnershipPercent: "6.1" }),
    holding({ stockCode: "frac-long", companyOwnershipPercent: "6.10" }),
    holding({ stockCode: "frac-more", companyOwnershipPercent: "6.101" }),
    holding({ stockCode: "padded", companyOwnershipPercent: "006.100" }),
  ];
  const sorted = sortHoldings(rows, "ownership").map((h) => h.stockCode);
  assert.equal(sorted[0], "frac-more");
  // 6.1 == 6.10 == 006.100: equal keys keep their relative input order.
  assert.deepEqual(sorted.slice(1), ["frac-short", "frac-long", "padded"]);
});

test("sortHoldings puts null and non-decimal values last without dropping rows", () => {
  const rows = [
    holding({ stockCode: "bad", estimatedValue: "garbage" }),
    holding({ stockCode: "none", estimatedValue: null }),
    holding({ stockCode: "big", estimatedValue: "9007199254740993" }),
    holding({ stockCode: "small", estimatedValue: "1000" }),
  ];
  const sorted = sortHoldings(rows, "value").map((h) => h.stockCode);
  assert.deepEqual(sorted.slice(0, 2), ["big", "small"]);
  assert.equal(sorted.length, 4);
  assert.ok(sorted.slice(2).includes("bad") && sorted.slice(2).includes("none"));
});

test("sortHoldings defaults to value desc and supports receipt desc", () => {
  const rows = [
    holding({ stockCode: "small", estimatedValue: "1000", receiptDate: "2026-01-03" }),
    holding({ stockCode: "none", estimatedValue: null, receiptDate: "2026-01-04" }),
    holding({ stockCode: "big", estimatedValue: "9000", receiptDate: "2026-01-02" }),
  ];
  assert.deepEqual(
    sortHoldings(rows, "value").map((h) => h.stockCode),
    ["big", "small", "none"],
  );
  assert.deepEqual(
    sortHoldings(rows, "receipt").map((h) => h.stockCode),
    ["none", "small", "big"],
  );
});

test("holdingStatus prioritizes tracking-exit, then unresolved, then exclusion", () => {
  assert.equal(holdingStatus(holding({ stockCode: "005930" })), "included");
  assert.equal(
    holdingStatus(holding({ stockCode: "000660", tracking: "below-5-percent" })),
    "exit",
  );
  assert.equal(
    holdingStatus(holding({ stockCode: "000660", evidence: "unresolved-latest" })),
    "unresolved",
  );
  assert.equal(holdingStatus(holding({ stockCode: "000660", quote: null })), "excluded");
  assert.equal(holdingStatus(holding({ stockCode: "000660", estimatedValue: null })), "excluded");
  // Exit wins even over unresolved evidence: a 5% exit is not "latest unverified".
  assert.equal(
    holdingStatus(
      holding({ stockCode: "000660", tracking: "below-5-percent", evidence: "unresolved-latest" }),
    ),
    "exit",
  );
});

test("filterHoldings searches names and string codes, preserves leading zeros", () => {
  const rows = [
    holding({ stockCode: "005930", name: "삼성전자" }),
    holding({ stockCode: "000660", name: "SK하이닉스" }),
    holding({ stockCode: "033780", name: "케이티앤지" }),
  ];
  assert.deepEqual(
    filterHoldings(rows, "0059", "all").map((h) => h.stockCode),
    ["005930"],
  );
  assert.deepEqual(
    filterHoldings(rows, "005930", "all").map((h) => h.stockCode),
    ["005930"],
  );
  assert.equal(filterHoldings(rows, "삼성", "all").length, 1);
  assert.deepEqual(filterHoldings(rows, "KT&G", "all").map((h) => h.stockCode), ["033780"]);
  assert.deepEqual(filterHoldings(rows, "k-t&g", "all").map((h) => h.stockCode), ["033780"]);
  assert.deepEqual(filterHoldings(rows, "케이티앤지", "all").map((h) => h.stockCode), ["033780"]);
  assert.equal(filterHoldings(rows, "  ", "all").length, 3);
  assert.equal(filterHoldings(rows, "no-such-security", "all").length, 0);
});

test("filterHoldings quality filters separate priced, unpriced, and exits", () => {
  const rows = [
    holding({ stockCode: "005930" }),
    holding({ stockCode: "000660", quote: null, estimatedValue: null }),
    holding({ stockCode: "035420", tracking: "below-5-percent" }),
  ];
  assert.deepEqual(
    filterHoldings(rows, "", "priced").map((h) => h.stockCode),
    ["005930"],
  );
  assert.deepEqual(
    filterHoldings(rows, "", "unpriced").map((h) => h.stockCode).sort(),
    ["000660", "035420"],
  );
  assert.deepEqual(
    filterHoldings(rows, "", "below-5").map((h) => h.stockCode),
    ["035420"],
  );
});

test("topHoldings takes the top 8 priced weights in exact desc order", () => {
  const rows = Array.from({ length: 10 }, (_, i) =>
    holding({ stockCode: `code-${i}`, portfolioWeightPercent: `${i + 1}.00` }),
  );
  rows.push(holding({ stockCode: "unpriced", portfolioWeightPercent: null }));
  const top = topHoldings(rows);
  assert.equal(top.length, 8);
  assert.deepEqual(
    top.map((h) => h.stockCode),
    ["code-9", "code-8", "code-7", "code-6", "code-5", "code-4", "code-3", "code-2"],
  );
});

test("every known exclusion reason maps to ko/en text, never the raw code", () => {
  const known = [
    "tracking_exit",
    "security_mapping_unverified",
    "quantity_unverified",
    "zero_quantity",
    "quote_unverified",
    "quote_date_or_session_mismatch",
    "quote_basis_unverified",
    "latest_filing_unresolved",
    "filing_after_quote_date",
    "corporate_action_unverified",
  ];
  for (const reason of known) {
    for (const lang of ["ko", "en"] as const) {
      const label = exclusionReasonLabel(reason, lang);
      assert.ok(label, `${reason}/${lang} must map`);
      assert.ok(!label!.includes(reason), `${reason}/${lang} leaks raw code: ${label}`);
      assert.ok(!label!.includes("_"), `${reason}/${lang} looks unmapped: ${label}`);
    }
  }
  assert.equal(exclusionReasonLabel("tracking_exit", "ko"), "5% 미만이라 평가에서 제외");
  assert.equal(
    exclusionReasonLabel("security_mapping_unverified", "ko"),
    "공시된 주식이 어떤 상장 종목인지 확인되지 않아 평가에서 제외",
  );
  assert.equal(
    exclusionReasonLabel("quote_date_or_session_mismatch", "en"),
    "Excluded: the price date or regular-session closing price could not be confirmed",
  );
  assert.equal(
    exclusionReasonLabel("latest_filing_unresolved", "ko"),
    "최신 공시가 확인되지 않아 평가에서 제외 — 이전 확인 수량은 유지",
  );
  assert.ok(
    (exclusionReasonLabel("latest_filing_unresolved", "en") ?? "").includes("retained"),
  );
});

test("latest-unresolved sub-reasons map, unknowns fall back without echo", () => {
  assert.equal(latestUnresolvedReasonLabel(null, "ko"), null);
  assert.equal(latestUnresolvedReasonLabel("needs_filing_parse", "ko"), "공시 내용 확인 중");
  assert.equal(latestUnresolvedReasonLabel("correction_relation_unverified", "en"), "Correction relation unverified");
  assert.equal(latestUnresolvedReasonLabel("withdrawal_unverified", "ko"), "철회 여부 미확인");
  assert.equal(latestUnresolvedReasonLabel("security_identity_missing", "en"), "Not enough information to identify the share class and security");
  assert.equal(latestUnresolvedReasonLabel("future_code", "ko"), "미확인 사유");
  assert.equal(latestUnresolvedReasonLabel("future_code", "en"), "Unverified reason");
});

test("visible FAQ carries approved ko/en questions and answers", () => {
  // FT-10 regression: the React page rendered no FAQ at all.
  const korean = getFaqsForPath("ko", "foliotrace", "/tools/foliotrace");
  const english = getFaqsForPath("en", "foliotrace", "/tools/foliotrace");
  assert.equal(korean.length, 6);
  assert.equal(english.length, korean.length);
  const questions = new Set<string>();
  for (let i = 0; i < korean.length; i++) {
    assert.ok(korean[i].question.trim() && english[i].question.trim(), "each FAQ needs both questions");
    assert.ok(korean[i].answer.trim() && english[i].answer.trim(), "each FAQ needs both answers");
    questions.add(korean[i].question);
  }
  assert.equal(questions.size, korean.length, "FAQ questions must be distinct");
  const allKo = korean.map((e) => `${e.question} ${e.answer}`).join("\n");
  assert.ok(allKo.includes("전체 자산"), "FAQ must state the not-total-assets scope");
  assert.ok(allKo.includes("정규장 종가"), "FAQ must state the price basis");
});

test("unknown exclusion reasons fall back generically without echoing", () => {
  assert.equal(exclusionReasonLabel(null, "ko"), null);
  assert.equal(exclusionReasonLabel(null, "en"), null);
  for (const unknown of ["some_future_reason", "SECURITY_MAPPING_UNVERIFIED", "tracking_exit ", ""]) {
    for (const lang of ["ko", "en"] as const) {
      const label = exclusionReasonLabel(unknown, lang);
      assert.ok(label, `unknown reason must still explain: ${JSON.stringify(unknown)}`);
      assert.ok(!label!.includes(unknown) || unknown === "", `echoes unknown code: ${label}`);
    }
  }
  assert.equal(exclusionReasonLabel("some_future_reason", "ko"), "확인되지 않은 사유로 평가에서 제외");
  assert.equal(exclusionReasonLabel("some_future_reason", "en"), "Excluded: reason unavailable");
});

test("quote price detail shows session without an internal provider name", () => {
  assert.equal(quoteSessionLabel("regular", "ko"), "정규장");
  assert.equal(quoteSessionLabel("regular", "en"), "Regular session");
  assert.equal(quoteSessionLabel("auction", "ko"), "auction");
  const quote = { close: "12345", tradeDate: "2026-09-23", session: "regular" as const, provider: "naver" };
  assert.equal(quotePriceDetail(quote, "ko"), "₩12,345 · 2026-09-23 · 정규장");
  assert.equal(quotePriceDetail(quote, "en"), "₩12,345 · 2026-09-23 · Regular session");
});

test("eventRangeOf reports the real receipt-date span, never fabricated", () => {
  assert.equal(eventRangeOf([]), null);
  assert.deepEqual(eventRangeOf([event({ receiptNo: "a", receiptDate: "2026-01-05" })]), {
    from: "2026-01-05",
    to: "2026-01-05",
    count: 1,
  });
  assert.deepEqual(
    eventRangeOf([
      event({ receiptNo: "a", receiptDate: "2026-01-07" }),
      event({ receiptNo: "b", receiptDate: "2026-01-05" }),
    ]),
    { from: "2026-01-05", to: "2026-01-07", count: 2 },
  );
});

test("receipt-less year-end rows and the below-5% filter", () => {
  assert.equal(hasReceiptNo(null), false);
  assert.equal(hasReceiptNo("00000000000000"), false);
  assert.equal(hasReceiptNo("20260303002485"), true);
  const row = (percent: string | null, tracking: Holding["tracking"] = "active") => ({
    corpCode: "00101488", stockCode: "009450", name: "종목", securityKind: "common", quantity: "1",
    companyOwnershipPercent: percent, receiptNo: null, receiptDate: "2025-12-31", holdingDate: "2025-12-31",
    evidence: "legacy-import", sourceKind: "year-end-list", latestUnresolvedReceiptNo: null, latestUnresolvedReason: null,
    tracking, quote: null, estimatedValue: null, portfolioWeightPercent: null, valuationExclusionReason: null, filingUrl: null,
  }) as Holding;
  assert.equal(isBelowFivePercent(row("0.61")), true);
  assert.equal(isBelowFivePercent(row("5")), false);
  assert.equal(isBelowFivePercent(row("7.25")), false);
  assert.equal(isBelowFivePercent(row(null)), false);
  const rows = [row("0.61"), row("7.25"), row("3", "below-5-percent")];
  assert.equal(filterHoldings(rows, "", "below-5").length, 2);
});

test("ratio-adjusted holdings get the new exclusion labels and stay neutral in filing changes", () => {
  assert.match(exclusionReasonLabel("corporate_action_pending", "ko") ?? "", /거래 정지/);
  assert.match(exclusionReasonLabel("corporate_action_pending", "en") ?? "", /corporate action/);
  assert.match(exclusionReasonLabel("corporate_action_ratio_unverified", "ko") ?? "", /보유 수량·조정 근거 확인/);
  assert.match(exclusionReasonLabel("corporate_action_ratio_unverified", "en") ?? "", /verification of holdings and corporate-action adjustments/);
  assert.doesNotMatch(exclusionReasonLabel("corporate_action_pending", "ko") ?? "", /corporate_action/);

  const previous = event({ receiptNo: "20260101000001", receiptDate: "2026-01-05", quantity: "1000" });
  const current = event({ receiptNo: "20260201000001", receiptDate: "2026-02-05", quantity: "2000" });
  const plain = holding({ stockCode: "005930", quantity: "2000", receiptNo: current.receiptNo });
  assert.deepEqual(filingChangesForHoldings([plain], [previous, current]).get(plain),
    { quantity: "up", ownership: null, quantityDelta: "1000", ownershipDelta: "0" });
  // Same stored quantity as the filing would colour; with an adjustment it must not.
  const adjusted = holding({
    stockCode: "005930", quantity: "2000", receiptNo: current.receiptNo,
    quantityAdjustment: {
      reportedQuantity: "400", ratioNumerator: "5", ratioDenominator: "1",
      events: [{ receiptNo: "20260115000001", kind: "bonus-issue", priceChangeDate: "2026-01-20", quantityChangeDate: null }],
    },
  });
  assert.equal(filingChangesForHoldings([adjusted], [previous, current]).has(adjusted), false);
  const differs = { ...adjusted, quantity: "2000", receiptNo: current.receiptNo };
  assert.equal(filingChangesForHoldings([differs], [previous, { ...current, quantity: "400" }]).has(differs), false);
});

test("DART filing links use the public viewer shape the snapshot validator accepts", () => {
  assert.equal(dartFilingUrl("20260915000123"), "https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20260915000123");
});

test("compact KRW text and exact percent sums (redesign helpers)", () => {
  assert.equal(compactKrw("350016593930338", "ko", { decimals: 1 })?.text, "350.0조");
  assert.equal(compactKrw("99049900000000", "ko", { mixed: true })?.text, "99조 499억");
  assert.equal(compactKrw("946500000000", "ko", { mixed: true })?.text, "9,465억");
  assert.equal(compactKrw("350016593930338", "en", { decimals: 1 })?.text, "₩350.0T");
  assert.equal(compactKrw(null, "ko"), null);
  assert.equal(sumPercentText(["28.39", "21.04"]), "49.4%");
  assert.equal(sumPercentText(["1", null]), null);
});

test("short percent rounds half up on the string and counts get separators", () => {
  assert.equal(formatPctShort("28.298641"), "28.30%");
  assert.equal(formatPctShort("9.2"), "9.20%");
  assert.equal(formatPctShort("7.76447"), "7.76%");
  assert.equal(formatPctShort("7.765"), "7.77%");
  assert.equal(formatPctShort("9.995"), "10.00%");
  assert.equal(formatPctShort("0.004"), "0.01% 미만");
  assert.equal(formatPctShort("0.004", "en"), "<0.01%");
  assert.equal(formatPctShort("9"), "9.00%");
  assert.equal(formatPctShort(null), "—");
  assert.equal(formatCount(1175), "1,175");
  assert.equal(formatCount(12), "12");
  assert.match(exclusionReasonLabel("delisting_pending", "ko") ?? "", /상장폐지 진행 중/);
  assert.match(exclusionReasonLabel("delisting_pending", "en") ?? "", /delisting/);
});
