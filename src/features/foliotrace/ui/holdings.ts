import type { Holding, Quote, RatioBasisKind } from "../contracts";
import {
  formatKrw,
  formatQty,
  groupInt,
  isNonZeroDecimal,
  parseDecimal,
  renderAmount,
  renderRoundedTwo,
  roundAbsToTwo,
} from "./holdingsDecimal.ts";
import { holdingStatus, isBelowFivePercent } from "./holdingsComparison.ts";

export { parseDecimal, groupInt, renderExact, renderAmount, formatKrw, sumPercentText, formatCount, isNonZeroDecimal, roundAbsToTwo, renderRoundedTwo, formatQty, compareParsed, reportedDelta } from "./holdingsDecimal.ts";
export type { ParsedDecimal } from "./holdingsDecimal.ts";
export { compareFilingOrder, holdingKeyOf, selectionKeyForEvent, figureBasisKind, sameRatioBasis, ratioBasisChanged, reportedIsCombinedBasis, filingChangesForEvents, filingBasisChangesForEvents, filingChangesForHoldings, filingBasisChangesForHoldings, hasReceiptNo, isBelowFivePercent, holdingStatus, sortHoldings, topHoldings, latestFilingsByStock, isLateFilingWithOlderBasis, eventRangeOf, assumptionSummary } from "./holdingsComparison.ts";
export type { FilingChangeDirection, FilingValueChanges, EventRange } from "./holdingsComparison.ts";

export type SortKey = "value" | "weight" | "ownership" | "receipt";
export type QualityFilter = "all" | "priced" | "unpriced" | "below-5" | "ratio-adjusted" | "assumed";
export type HoldingStatus = "included" | "excluded" | "exit" | "unresolved" | "assumed";
export type Lang = "ko" | "en";

export function formatKstTimestamp(value: string | null, lang: Lang): string | null {
  if (value === null) return null;
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return null;
  const formatted = new Intl.DateTimeFormat(lang === "ko" ? "ko-KR" : "en-US", {
    timeZone: "Asia/Seoul", year: "numeric", month: "short", day: "numeric",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(instant);
  return `${formatted} KST`;
}

/**
 * Exact decimal-string handling for all financial labels.
 *
 * Contract quantities/money arrive as decimal strings and may exceed 2^53
 * (e.g. "9007199254740993"), where JS Number silently rounds. Display and
 * ordering below therefore never pass through Number: grouping and
 * comparison operate on the digit strings directly.
 *
 * The single exception is `approxNumber`, reserved for sizing the CSS
 * weight bars. It must never feed financial text or ordering.
 */

/** Approximate Number for visual bar sizing ONLY. Never for text or ordering. */
export function approxNumber(value: string | null): number {
  if (value === null) return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Compact KRW text built from the exact integer digits (truncated, never via Number).
 * `mixed` renders Korean "99조 499억"; otherwise one unit with `decimals` digits ("350.0", "조").
 * The exact amount is always shown elsewhere (title / key-figure sub line).
 */
export function compactKrw(
  value: string | null, lang: Lang, options: { decimals?: number; mixed?: boolean } = {},
): { num: string; unit: string; text: string } | null {
  const parsed = parseDecimal(value);
  if (parsed === null || parsed.neg) return null;
  const int = parsed.int;
  const decimals = options.decimals ?? 1;
  const units: Array<[number, string]> = lang === "ko"
    ? [[12, "조"], [8, "억"], [4, "만"]]
    : [[12, "T"], [9, "B"], [6, "M"]];
  const hit = units.find(([zeros]) => int.length > zeros);
  if (!hit) return { num: groupInt(int), unit: "", text: `₩${groupInt(int)}` };
  const [zeros, unit] = hit;
  const head = int.slice(0, int.length - zeros);
  const tail = int.slice(int.length - zeros);
  if (lang === "ko" && options.mixed) {
    if (unit === "조") {
      const eok = tail.slice(0, 4).replace(/^0+(?=\d)/, "");
      if (eok !== "0") {
        const text = `${groupInt(head)}조 ${groupInt(eok)}억`;
        return { num: text, unit: "", text };
      }
    }
    return { num: groupInt(head), unit, text: `${groupInt(head)}${unit}` };
  }
  const frac = decimals > 0 ? `.${tail.slice(0, decimals).padEnd(decimals, "0")}` : "";
  const num = `${groupInt(head)}${frac}`;
  return { num, unit, text: lang === "ko" ? `${num}${unit}` : `₩${num}${unit}` };
}

/**
 * Percent with exactly 2 decimals, rounded half up on the decimal string.
 * Display only: the exact value belongs in a title/tooltip and the detail sheet.
 * A nonzero value that rounds to 0.00 reads as below-minimum ("0.01% 미만").
 */
export function formatPct(value: string | null, lang: Lang = "ko"): string {
  const parsed = parseDecimal(value);
  if (parsed === null) return "—";
  if (!isNonZeroDecimal(parsed)) return "0.00%";
  const scaled = roundAbsToTwo(parsed);
  if (scaled === "0") {
    return parsed.neg
      ? (lang === "ko" ? "−0.01% 미만" : "−<0.01%")
      : (lang === "ko" ? "0.01% 미만" : "<0.01%");
  }
  const text = `${renderRoundedTwo(scaled)}%`;
  return parsed.neg ? `−${text}` : text;
}

/** Unified with formatPct: every percent label shares the two-decimal rule. */
export function formatPctShort(value: string | null, lang: Lang = "ko"): string {
  return formatPct(value, lang);
}

/**
 * Percentage-point change (event.percentagePointChange) with 2 decimals.
 * Below-minimum nonzero values read "0.01 미만" (ko) / "<0.01" (en).
 */
export function formatPercentagePoint(value: string | null, lang: Lang): string {
  const parsed = parseDecimal(value);
  if (parsed === null) return "—";
  if (!isNonZeroDecimal(parsed)) return "0.00";
  const scaled = roundAbsToTwo(parsed);
  if (scaled === "0") {
    return parsed.neg
      ? (lang === "ko" ? "−0.01 미만" : "−<0.01")
      : (lang === "ko" ? "0.01 미만" : "<0.01");
  }
  const text = renderRoundedTwo(scaled);
  return parsed.neg ? `−${text}` : text;
}

export function formatFilingDelta(delta: string, metric: "quantity" | "ownership", lang: Lang): string {
  if (metric === "quantity") {
    const sign = delta.startsWith("-") ? "−" : delta === "0" ? "" : "+";
    const amount = formatQty(delta.replace(/^-/, ""));
    return `${sign}${amount}${lang === "ko" ? "주" : " shares"}`;
  }
  const parsed = parseDecimal(delta);
  if (parsed === null) return "—";
  if (!isNonZeroDecimal(parsed)) return "0%p";
  const scaled = roundAbsToTwo(parsed);
  if (scaled === "0") {
    return parsed.neg
      ? (lang === "ko" ? "−0.01%p 미만" : "−<0.01%p")
      : (lang === "ko" ? "+0.01%p 미만" : "+<0.01%p");
  }
  const text = `${renderRoundedTwo(scaled)}%p`;
  return parsed.neg ? `−${text}` : `+${text}`;
}

export function filingDeltaLabel(delta: string, metric: "quantity" | "ownership", lang: Lang): string {
  const label = metric === "quantity" ? (lang === "ko" ? "수량" : "Quantity") : (lang === "ko" ? "지분율" : "Ownership");
  return `${label} ${formatFilingDelta(delta, metric, lang)}`;
}

/**
 * User-facing labels for a reported figure's ratio basis (revision 3).
 * Raw basis codes never reach the screen.
 */
const RATIO_BASIS_LABELS: Record<RatioBasisKind, Record<Lang, string>> = {
  common_only: { ko: "보통주만의 비율", en: "Common shares only" },
  voting_rights: { ko: "의결권 있는 주식 기준", en: "Voting-rights basis" },
  preferred_only: { ko: "우선주 종류별 비율", en: "Preferred class basis" },
  preferred_combined: { ko: "우선주 합계 비율", en: "Combined preferred basis" },
  issued_total: { ko: "발행주식 총수 기준(원문 그대로)", en: "All issued shares (as filed)" },
  major_holder_report: { ko: "최대주주 변동신고 기준", en: "Major-shareholder report basis" },
  unverified: { ko: "기준 미확인", en: "Basis unverified" },
  year_end: { ko: "연말 목록 종류별 기준", en: "Year-end list class basis" },
};

export function ratioBasisLabel(kind: RatioBasisKind | null | undefined, lang: Lang): string | null {
  if (kind == null) return null;
  return RATIO_BASIS_LABELS[kind]?.[lang] ?? null;
}

/** DART quarterly report codes and filing forms used as denominator sources. */
const DENOMINATOR_REPORT_LABELS: Record<string, Record<Lang, string>> = {
  "11013": { ko: "1분기보고서", en: "Q1 report" },
  "11012": { ko: "반기보고서", en: "Half-year report" },
  "11014": { ko: "3분기보고서", en: "Q3 report" },
  "11011": { ko: "사업보고서", en: "Annual report" },
  A1: { ko: "대량보유보고", en: "Large-holding report" },
  A2: { ko: "임원·주요주주보고", en: "Insider report" },
};

export function denominatorReportLabel(report: string | null | undefined, lang: Lang): string | null {
  if (report == null || report === "") return null;
  return DENOMINATOR_REPORT_LABELS[report]?.[lang] ?? report;
}

export function denominatorCancellationLabel(receipts: readonly string[] | undefined, lang: Lang): string | null {
  if (!receipts?.length) return null;
  const numbers = receipts.join(", ");
  return lang === "ko"
    ? `소각 공시 반영(${numbers})`
    : `Adjusted for share cancellation ${receipts.length === 1 ? "filing" : "filings"} ${numbers}`;
}

/**
 * A1 cover (주식등, incl. warrants etc.) figures line, shown only when the cover
 * differs from the 주권 figures. The pipeline only emits the two fields together,
 * so a half-present pair never renders.
 */
const TITLE_FILING_FIGURES: Record<Lang, string> = {
  ko: "공시 표제(신주인수권 등 포함)",
  en: "Filing cover (incl. subscription warrants etc.)",
};

export function titleFiguresText(
  figure: Pick<Holding, "titleQuantity" | "titleCompanyOwnershipPercent">, lang: Lang,
): string | null {
  if (figure.titleQuantity == null || figure.titleCompanyOwnershipPercent == null) return null;
  const qty = parseDecimal(figure.titleQuantity);
  const ratio = parseDecimal(figure.titleCompanyOwnershipPercent);
  if (qty === null || ratio === null) return null;   // malformed strings never render
  return `${TITLE_FILING_FIGURES[lang]} ${renderAmount(qty)}${lang === "ko" ? "주" : " shares"}·${formatPct(figure.titleCompanyOwnershipPercent, lang)}`;
}

/**
 * User-facing labels for pipeline valuation exclusion reasons.
 * Raw reason codes (e.g. "security_mapping_unverified") are internal
 * identifiers and must never reach the screen: known codes map to
 * accurate ko/en text, anything else falls back to a generic message
 * that does not echo the unknown string.
 */
const EXCLUSION_REASON_LABELS: Record<string, Record<Lang, string>> = {
  tracking_exit: {
    ko: "5% 미만이라 평가에서 제외",
    en: "Excluded: below 5% ownership",
  },
  security_mapping_unverified: {
    ko: "공시된 주식이 어떤 상장 종목인지 확인되지 않아 평가에서 제외",
    en: "Excluded: the reported shares could not be linked to a listed security",
  },
  quantity_unverified: {
    ko: "수량이 확인되지 않아 평가에서 제외",
    en: "Excluded: quantity unverified",
  },
  scope_comparison_unverified: {
    ko: "다른 공시의 지분율은 확인했지만 평가에 쓸 주식 수와 연결할 수 없어 금액은 제외",
    en: "Value excluded: ownership was confirmed in another filing, but the share count needed for valuation could not be matched",
  },
  same_basis_observation_conflict: {
    ko: "같은 기준일의 공시 수치가 달라 평가에서 제외",
    en: "Excluded: filings for the same holding date disagree",
  },
  zero_quantity: {
    ko: "수량이 0이라 평가에서 제외",
    en: "Excluded: zero quantity",
  },
  quote_unverified: {
    ko: "검증된 종가가 없어 평가에서 제외",
    en: "Excluded: no verified closing price",
  },
  quote_date_or_session_mismatch: {
    ko: "가격 날짜나 정규장 마감 가격인지 확인되지 않아 평가에서 제외",
    en: "Excluded: the price date or regular-session closing price could not be confirmed",
  },
  quote_basis_unverified: {
    ko: "가격 기준이 확인되지 않아 평가에서 제외",
    en: "Excluded: price basis unverified",
  },
  latest_filing_unresolved: {
    ko: "최신 공시가 확인되지 않아 평가에서 제외 — 이전 확인 수량은 유지",
    en: "Excluded: latest filing unverified — previously confirmed quantity retained",
  },
  filing_after_quote_date: {
    ko: "공시 접수일이 종가 기준일보다 늦어 평가에서 제외",
    en: "Excluded: filing arrived after the closing-price date",
  },
  corporate_action_pending: {
    ko: "기업행위 시행 중(거래 정지 구간)이라 평가에서 잠시 제외",
    en: "Temporarily excluded: a corporate action is in progress (trading suspended)",
  },
  corporate_action_ratio_unverified: {
    ko: "기업행위 후 보유 수량·조정 근거 확인을 기다려 평가에서 제외",
    en: "Excluded pending verification of holdings and corporate-action adjustments",
  },
  delisting_pending: {
    ko: "상장폐지 진행 중이라 평가에서 제외",
    en: "Excluded while delisting is in progress",
  },
  corporate_action_unverified: {
    ko: "공시 후 주식 변동·실제 보유 수량 확인을 기다려 평가에서 제외",
    en: "Excluded pending verification of share changes and actual holdings since the filing",
  },
};

export function exclusionReasonLabel(reason: string | null, lang: Lang): string | null {
  if (reason === null) return null;
  return (
    EXCLUSION_REASON_LABELS[reason]?.[lang] ??
    (lang === "ko" ? "확인되지 않은 사유로 평가에서 제외" : "Excluded: reason unavailable")
  );
}

/**
 * User-facing labels for the latest-unresolved-filing sub-reasons
 * (FT-02). Unknown strings fall back generically without echoing.
 */
const LATEST_UNRESOLVED_REASON_LABELS: Record<string, Record<Lang, string>> = {
  correction_relation_unverified: {
    ko: "정정 관계 미확인",
    en: "Correction relation unverified",
  },
  withdrawal_unverified: {
    ko: "철회 여부 미확인",
    en: "Withdrawal unverified",
  },
  needs_filing_parse: {
    ko: "공시 내용 확인 중",
    en: "Filing details under review",
  },
  security_identity_missing: {
    ko: "주식 종류와 종목을 확인할 정보 부족",
    en: "Not enough information to identify the share class and security",
  },
};

export function latestUnresolvedReasonLabel(reason: string | null, lang: Lang): string | null {
  if (reason === null) return null;
  return (
    LATEST_UNRESOLVED_REASON_LABELS[reason]?.[lang] ??
    (lang === "ko" ? "미확인 사유" : "Unverified reason")
  );
}

/** Quote session in clear ko/en terms; unknown values retain their label. */
export function quoteSessionLabel(session: string, lang: Lang): string {
  if (session === "regular") return lang === "ko" ? "정규장" : "Regular session";
  return session;
}

export function quotePriceDetail(quote: Pick<Quote, "close" | "tradeDate" | "session">, lang: Lang): string {
  return `${formatKrw(quote.close, lang)} · ${quote.tradeDate} · ${quoteSessionLabel(quote.session, lang)}`;
}

const LETTER_NAMES: Record<string, string> = {
  a: "에이", b: "비", c: "씨", d: "디", e: "이", f: "에프", g: "지",
  h: "에이치", i: "아이", j: "제이", k: "케이", l: "엘", m: "엠", n: "엔",
  o: "오", p: "피", q: "큐", r: "알", s: "에스", t: "티", u: "유",
  v: "브이", w: "더블유", x: "엑스", y: "와이", z: "지",
};

function searchText(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
}

function spokenInitialism(value: string): string | null {
  const compact = value.toLowerCase().replace(/[\s.\-]/g, "");
  if (!/^[a-z&]+$/.test(compact) || (compact.match(/[a-z]/g)?.length ?? 0) < 2) return null;
  return [...compact].map((character) => character === "&" ? "앤" : LETTER_NAMES[character]).join("");
}

export function filterHoldings(holdings: Holding[], query: string, quality: QualityFilter): Holding[] {
  const q = query.trim().toLowerCase();
  const compactQuery = searchText(q);
  const spokenQuery = spokenInitialism(q);
  return holdings.filter((h) => {
    if (q && !(h.name.toLowerCase().includes(q) || h.stockCode.toLowerCase().includes(q) ||
      (compactQuery && searchText(h.name).includes(compactQuery)) ||
      (spokenQuery && searchText(h.name).includes(spokenQuery)))) return false;
    const s = holdingStatus(h);
    if (quality === "priced" && s !== "included" && s !== "assumed") return false;
    if (quality === "unpriced" && (s === "included" || s === "assumed")) return false;
    if (quality === "below-5" && s !== "exit" && !isBelowFivePercent(h)) return false;
    if (quality === "assumed" && s !== "assumed") return false;
    if (quality === "ratio-adjusted" && !h.quantityAdjustment) return false;
    return true;
  });
}

/** Never echo a producer's unknown assumption code. */
export function quantityAssumptionLabel(code: string, lang: Lang): string {
  if (code === 'rights_offering_not_subscribed') return lang === 'ko'
    ? '증자 뒤 수량 미확인 — 청약하지 않은 것으로 보고 기존 수량으로 평가(확정 비율 보정은 반영)'
    : 'Quantity after rights offering unconfirmed — assumed not subscribed; existing quantity valued (confirmed ratio adjustments applied)';
  return lang === 'ko' ? '수량 가정을 적용해 평가 — 상세 사유 미확인' : 'Valued using a quantity assumption — details unconfirmed';
}

export function quantityAssumptionTitle(code: string, lang: Lang): string {
  if (code === 'rights_offering_not_subscribed') return lang === 'ko' ? '증자 뒤 수량 미확인' : 'Post-offering quantity unconfirmed';
  return lang === 'ko' ? '수량 가정' : 'Quantity assumed';
}
