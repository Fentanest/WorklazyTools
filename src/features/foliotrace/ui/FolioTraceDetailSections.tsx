import type { Holding, Snapshot } from "../contracts";
import { dartFilingUrl } from "../data/dartLink";
import {
  formatPct,
  formatQty,
  quantityAssumptionLabel,
  quantityAssumptionTitle,
} from "./holdings";
import type { Lang } from "./holdings";
import { STR } from "./folioTraceCopy";
import { observedPercent } from "./folioTraceHelpers";

type IndirectObservation = NonNullable<Snapshot["verifiedIndirectObservations"]>[number];

export function FolioTraceQuantityAssumptionDetail({ holding, lang }: { holding: Holding; lang: Lang }) {
  const t = STR[lang];
  const assumption = holding.quantityAssumption;
  if (!assumption) return null;
  return (
    <div className="foliotrace-assumption-evidence" data-testid="foliotrace-assumption-detail">
      <dt>{quantityAssumptionTitle(assumption.code, lang)}</dt>
      <dd>{quantityAssumptionLabel(assumption.code, lang)}
        <ul className="foliotrace-detail-events">
          {assumption.offerings.map((offering, index) => <li key={`${offering.receiptNo}-${index}`}>
            <a href={dartFilingUrl(offering.receiptNo)} target="_blank" rel="noreferrer">{t.openFiling} · {offering.receiptNo}</a>
            <small className="foliotrace-row-reason">{t.assumptionListing}: {offering.listingDate} · {t.assumptionShares}: {formatQty(offering.shares)}</small>
          </li>)}
        </ul>
      </dd>
    </div>
  );
}

export function FolioTraceRatioAdjustmentDetail({ holding, lang }: { holding: Holding; lang: Lang }) {
  const t = STR[lang];
  const adjustment = holding.quantityAdjustment;
  if (!adjustment) return null;
  return (
    <>
      <div>
        <dt>{t.detailReportedQuantity}</dt>
        <dd className="foliotrace-num">{formatQty(adjustment.reportedQuantity)}</dd>
      </div>
      <div>
        <dt>{t.detailRatio}</dt>
        <dd className="foliotrace-num" title={t.ratioMarkerTitle}>
          {lang === "ko"
            ? `${adjustment.ratioDenominator}주 → ${adjustment.ratioNumerator}주`
            : `${adjustment.ratioDenominator} → ${adjustment.ratioNumerator} shares`}
          <small className="foliotrace-row-reason">
            {t.detailRatioNote.replace("{n}", adjustment.ratioNumerator).replace("{d}", adjustment.ratioDenominator)}
          </small>
        </dd>
      </div>
      <div>
        <dt>{t.detailRatioEvents}</dt>
        <dd>
          {adjustment.events.map((event) => (
            <div key={event.receiptNo}>
              <a href={dartFilingUrl(event.receiptNo)} target="_blank" rel="noreferrer">
                {t[`ratioKind_${event.kind.replace(/-/g, "_")}` as keyof typeof t]} · <code className="foliotrace-code">{event.receiptNo}</code>
              </a>
              <small className="foliotrace-row-reason">
                {t.ratioEventPrice}: {event.priceChangeDate} · {t.ratioEventQuantity}: {event.quantityChangeDate ?? t.ratioEventPending}
              </small>
            </div>
          ))}
        </dd>
      </div>
    </>
  );
}

export function FolioTraceIndirectSourceDetail({ holding, lang }: { holding: Holding; lang: Lang }) {
  const t = STR[lang];
  const source = holding.indirectSource;
  if (!source) return null;
  return (
    <div>
      <dt>{t.rowIndirectSource}</dt>
      <dd>
        {t.eventBasis}: {source.basisDate}
        {source.documentNo && ` · ${t.documentNumber} ${source.documentNo}`}
        {source.directReceiptNo &&
          <> · {t.directBaseline}: <code className="foliotrace-code">{source.directReceiptNo}</code></>}
      </dd>
    </div>
  );
}

export function FolioTraceIssuerScopeDetail({ holding, lang }: { holding: Holding; lang: Lang }) {
  const t = STR[lang];
  const baseline = holding.directBaseline;
  const issuerScope = holding.issuerScopeSource;
  return (
    <>
      {((holding.observationStatus === "verified_scoped" || holding.observationStatus === "same_basis_conflict") && baseline) && (
        <div><dt>{t.directBaseline}</dt><dd>
          {baseline.ownershipPercent === null ? "—" : formatPct(baseline.ownershipPercent, lang)}
          {` · ${t.detailHoldingDate}: ${baseline.holdingDate ?? t.unknownDate}`}
          {baseline.receiptDate && ` · ${t.eventReceipt}: ${baseline.receiptDate}`}
          <small className="foliotrace-row-reason">{holding.observationStatus === "same_basis_conflict" ? t.verifiedObservationConflict : t.issuerScopeComparison}</small>
        </dd></div>
      )}
      {issuerScope && (
        <>
          <div><dt>{t.issuerScopeSource}</dt><dd>
            {t.eventBasis}: {holding.holdingDate} · {t.issuerScopeDetail}: {formatQty(issuerScope.sourceQuantity)}
            {" / "}{formatQty(issuerScope.denominatorQuantity)} · {issuerScope.denominatorDate}
            {issuerScope.referenceCount > 1 && ` · ${issuerScope.referenceCount} ${t.unitCount}`}
            {issuerScope.laterChangeDate &&
              <small className="foliotrace-row-reason">
                {issuerScope.laterChangeDate}: {t.issuerScopeLaterChange}
              </small>}
          </dd></div>
          <div><dt>{t.directBaseline}</dt><dd>
            {baseline?.ownershipPercent == null ? "—" : formatPct(baseline.ownershipPercent, lang)}
            {` · ${t.detailHoldingDate}: ${baseline?.holdingDate ?? t.unknownDate}`}
            {baseline?.receiptDate && ` · ${t.eventReceipt}: ${baseline.receiptDate}`}
            <small className="foliotrace-row-reason">{t.issuerScopeComparison}</small>
          </dd></div>
        </>
      )}
    </>
  );
}

export function FolioTraceSourceObservations({ lang, observations }: { lang: Lang; observations: IndirectObservation[] }) {
  const t = STR[lang];
  if (observations.length === 0) return null;
  return (
    <section className="foliotrace-source-observations" aria-label={t.verifiedObservationTitle}>
      <h3 className="foliotrace-detail-h3">{t.verifiedObservationTitle}</h3>
      {observations.map((observation) => (
        <p key={observation.observationKey}>
          {observation.basisDate} · {observedPercent(observation.ownershipPercent, observation.numericKind, lang)}
          {" · "}{observation.reason === "same_basis_conflict" ? t.verifiedObservationConflict :
            observation.reason === "direct_basis_unverified" ? t.directBasisPending :
            observation.appliedToHolding ? t.verifiedObservationApplied : t.verifiedObservationPending}
          {" "}<a href={observation.filingUrl} target="_blank" rel="noopener noreferrer">{t.indirectSource}</a>
        </p>
      ))}
    </section>
  );
}
