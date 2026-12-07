import type { FolioTraceView, QuantityAdjustmentKind, Snapshot, SourceKind } from '../contracts'
import { compatibleValuationMethodology, validPublishedHistory, validTradeDate, validValuationSeries } from './valuationSeries.ts'

const DATA_ROOT = '/data/foliotrace/v1/'
const VERSION = /^[a-f0-9]{64}$/

/** The only accepted source wording; keep in step with the SourceKind type. */
export const SOURCE_KINDS: readonly SourceKind[] = ['year-end-list', 'nps-filing', 'issuer-report', 'disclosure-text-read']

/**
 * Public size limits (docs/foliotrace-public-snapshot-contract.md). Basis, measured 2026-10-25:
 * live revision-1 data = 2.13 MB, 451 holdings, 5,108 events (back to 2009, about 500 per year recently), 8 history rows;
 * producer dry-run = 0.89 MB, 1,192 holdings, 727 events. Each limit leaves at least ~3x room over the larger live value.
 * The producing side's publication gate is stricter (6 MB, 2,000 events by default).
 */
export const SNAPSHOT_LIMITS = {
  maxSnapshotBytes: 16 * 1024 * 1024,
  maxManifestBytes: 4096,
  maxHoldings: 10000,
  maxEvents: 20000,
  maxHistory: 1000,
} as const

interface Manifest {
  schemaVersion: 1
  datasetVersion: string
  snapshotPath: string
  snapshotSha256: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const DECIMAL = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const RECEIPT = /^\d{14}$/
const STOCK = /^[0-9A-Z]{6}$/
const FILING_URL = /^https:\/\/dart\.fss\.or\.kr\/dsaf001\/main\.do\?rcpNo=\d{14}$/
const OBSERVATION_KEY = /^\d{14}:(?:\d+|-):\d{8}:[0-9A-Z]{6}:\d{4}-\d{2}-\d{2}:[a-f0-9]{64}$/
function str(value: unknown): value is string { return typeof value === 'string' }
function nullable(value: unknown, check: (value: unknown) => boolean): boolean { return value === null || check(value) }
function decimal(value: unknown): boolean { return str(value) && DECIMAL.test(value) }
function isoDate(value: unknown): boolean { return str(value) && ISO_DATE.test(value) }
function timestamp(value: unknown): boolean { return str(value) && Number.isFinite(Date.parse(value)) }
function filingUrl(value: unknown): boolean { return str(value) && FILING_URL.test(value) }
function numericKind(value: unknown): boolean {
  return value === 'exact' || value === 'lower_bound' || value === 'upper_bound' || value === 'estimated'
}
function ratioBasisKind(value: unknown): boolean {
  return value === 'common_only' || value === 'voting_rights' || value === 'preferred_only' ||
    value === 'preferred_combined' || value === 'issued_total' || value === 'major_holder_report' ||
    value === 'unverified' || value === 'year_end'
}
function validIndirectSource(value: unknown): boolean {
  return isRecord(value) && nullable(value.documentNo, item => str(item) && /^\d+$/.test(item)) &&
    str(value.sourceSha256) && VERSION.test(value.sourceSha256) && isoDate(value.basisDate) &&
    nullable(value.directReceiptNo, item => str(item) && RECEIPT.test(item)) &&
    str(value.ratioDenominator) && ['shares_etc_total', 'issued_shares', 'voting_rights'].includes(value.ratioDenominator)
}
function validIssuerScopeSource(value: unknown): boolean {
  return isRecord(value) && str(value.observationKey) && VERSION.test(value.observationKey) &&
    decimal(value.sourceQuantity) && decimal(value.denominatorQuantity) &&
    isoDate(value.denominatorDate) && Number.isSafeInteger(value.referenceCount) &&
    Number(value.referenceCount) >= 1 && nullable(value.laterChangeDate, isoDate) &&
    str(value.receiptNo) && RECEIPT.test(value.receiptNo) &&
    nullable(value.documentNo, item => str(item) && /^\d+$/.test(item))
}
function validDirectBaseline(value: unknown): boolean {
  return isRecord(value) && str(value.receiptNo) && RECEIPT.test(value.receiptNo) &&
    isoDate(value.receiptDate) && nullable(value.holdingDate, isoDate) &&
    nullable(value.ownershipPercent, decimal) && nullable(value.quantity, decimal)
}
function validIssuerScopeObservation(value: unknown): boolean {
  return isRecord(value) && str(value.observationKey) && VERSION.test(value.observationKey) &&
    str(value.corpCode) && /^\d{8}$/.test(value.corpCode) && str(value.stockCode) && STOCK.test(value.stockCode) &&
    str(value.issuerName) && isoDate(value.basisDate) && decimal(value.ownershipPercent) &&
    decimal(value.sourceQuantity) && decimal(value.denominatorQuantity) &&
    value.denominatorDate === value.basisDate && value.securityKind === 'unclassified' &&
    value.ratioDenominator === 'issued_shares' && value.holderScope === 'nps_only' &&
    ['comparison_pending', 'same_basis_conflict', 'direct_basis_unverified'].includes(String(value.status)) && Array.isArray(value.references) &&
    value.references.length >= 1 && value.references.every((ref: unknown) => isRecord(ref) &&
      str(ref.receiptNo) && RECEIPT.test(ref.receiptNo) &&
      nullable(ref.documentNo, item => str(item) && /^\d+$/.test(item)) &&
      isoDate(ref.filingDate) && str(ref.archiveSha256) && VERSION.test(ref.archiveSha256) &&
      str(ref.fileSha256) && VERSION.test(ref.fileSha256) &&
      str(ref.rowSha256) && VERSION.test(ref.rowSha256) &&
      str(ref.parserVersion) && filingUrl(ref.filingUrl))
}
function validIssuerScopeLaterChange(value: unknown): boolean {
  return isRecord(value) && str(value.corpCode) && /^\d{8}$/.test(value.corpCode) &&
    isoDate(value.basisDate) && value.kind === 'nps_share_decrease_amount_unreported' &&
    Array.isArray(value.references) && value.references.length >= 1 &&
    value.references.every((ref: unknown) => isRecord(ref) && str(ref.receiptNo) &&
      RECEIPT.test(ref.receiptNo) && filingUrl(ref.filingUrl))
}
function validIndirectObservation(value: unknown): boolean {
  return isRecord(value) && str(value.observationKey) && OBSERVATION_KEY.test(value.observationKey) &&
    str(value.corpCode) && /^\d{8}$/.test(value.corpCode) && str(value.stockCode) && STOCK.test(value.stockCode) &&
    nullable(value.ownershipPercent, decimal) && isoDate(value.basisDate) && isoDate(value.filingDate) &&
    numericKind(value.numericKind) &&
    str(value.receiptNo) && RECEIPT.test(value.receiptNo) && nullable(value.documentNo, item => str(item) && /^\d+$/.test(item)) &&
    str(value.sourceSha256) && VERSION.test(value.sourceSha256) && filingUrl(value.filingUrl) &&
    typeof value.appliedToHolding === 'boolean' && nullable(value.reason, str) &&
    (value.percentagePointChange === undefined || nullable(value.percentagePointChange, decimal)) &&
    (value.trackingChange === undefined || nullable(value.trackingChange,
      item => item === 'tracking-exit' || item === 'tracking-reentry'))
}
function validHistoricalObservation(value: unknown): boolean {
  return isRecord(value) && str(value.corpCode) && /^\d{8}$/.test(value.corpCode) &&
    str(value.stockCode) && STOCK.test(value.stockCode) && str(value.issuerName) &&
    decimal(value.quantity) && decimal(value.ownershipPercent) &&
    isoDate(value.basisDate) && isoDate(value.filingDate) &&
    str(value.receiptNo) && RECEIPT.test(value.receiptNo) &&
    nullable(value.documentNo, item => str(item) && /^\d+$/.test(item)) &&
    str(value.sourceRowSha256) && VERSION.test(value.sourceRowSha256) &&
    ((value.ratioDenominator === 'unverified' && value.status === 'historical_only_ratio_basis_unverified') ||
      (value.ratioDenominator === 'issued_shares' && value.status === 'historical_only_denominator_date_unverified')) &&
    (value.denominatorQuantity === undefined || nullable(value.denominatorQuantity, decimal)) &&
    (value.denominatorDate === undefined || nullable(value.denominatorDate, isoDate)) && filingUrl(value.filingUrl)
}
/** Keep in step with QuantityAdjustmentKind. */
export const QUANTITY_ADJUSTMENT_KINDS: readonly QuantityAdjustmentKind[] =
  ['bonus-issue', 'stock-split', 'reverse-split', 'capital-reduction', 'spin-off', 'stock-dividend']
const POSITIVE_INTEGER = /^[1-9]\d*$/
const NONNEGATIVE_INTEGER = /^(?:0|[1-9]\d*)$/
function validQuantityAdjustment(value: unknown): boolean {
  return isRecord(value) && str(value.reportedQuantity) && NONNEGATIVE_INTEGER.test(value.reportedQuantity) &&
    str(value.ratioNumerator) && POSITIVE_INTEGER.test(value.ratioNumerator) &&
    str(value.ratioDenominator) && POSITIVE_INTEGER.test(value.ratioDenominator) &&
    Array.isArray(value.events) && value.events.length >= 1 && value.events.length <= 20 &&
    value.events.every((event: unknown) => isRecord(event) && str(event.receiptNo) && RECEIPT.test(event.receiptNo) &&
      str(event.kind) && (QUANTITY_ADJUSTMENT_KINDS as readonly string[]).includes(event.kind) &&
      isoDate(event.priceChangeDate) && nullable(event.quantityChangeDate, isoDate))
}
function validQuantityAssumption(value: unknown): boolean {
  return isRecord(value) && str(value.code) && /^[a-z][a-z0-9_]{0,79}$/.test(value.code) &&
    Array.isArray(value.offerings) && value.offerings.length >= 1 && value.offerings.length <= 20 &&
    value.offerings.every((offering: unknown) => isRecord(offering) &&
      str(offering.receiptNo) && RECEIPT.test(offering.receiptNo) && validTradeDate(offering.listingDate) &&
      str(offering.shares) && POSITIVE_INTEGER.test(offering.shares))
}
function validQuote(value: unknown): boolean {
  return isRecord(value) && decimal(value.close) && value.currency === 'KRW' && value.market === 'KRX' &&
    value.session === 'regular' && isoDate(value.tradeDate) && value.adjusted === false &&
    value.provider === 'naver' && timestamp(value.observedAt) && value.verified === true
}
function validCancellationReceipts(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0 && value.every(item => str(item) && RECEIPT.test(item))
}
function validHolding(value: unknown): boolean {
  return isRecord(value) && str(value.corpCode) && /^\d{8}$/.test(value.corpCode) &&
    str(value.stockCode) && (STOCK.test(value.stockCode) ||
      // Combined-preferred aggregate: company-code identifier, never a listed code.
      (value.preferredCombined === true && /^\d{8}$/.test(value.stockCode) && value.stockCode === value.corpCode)) &&
    str(value.name) &&
    ['common', 'preferred', 'other', 'unknown'].includes(String(value.securityKind)) &&
    nullable(value.quantity, decimal) && nullable(value.companyOwnershipPercent, decimal) &&
    (value.ownershipNumericKind === undefined || nullable(value.ownershipNumericKind, numericKind)) &&
    (value.observationStatus === undefined || nullable(value.observationStatus,
      item => item === 'verified' || item === 'verified_scoped' || item === 'same_basis_conflict')) &&
    nullable(value.receiptNo, item => str(item) && RECEIPT.test(item)) && isoDate(value.receiptDate) &&
    nullable(value.holdingDate, isoDate) &&
    (value.sourceKind === undefined || (str(value.sourceKind) && (SOURCE_KINDS as readonly string[]).includes(value.sourceKind))) &&
    ['legacy-import', 'dart-structured', 'dart-document', 'unresolved-latest', 'indirect-observation', 'issuer-scope-observation'].includes(String(value.evidence)) &&
    (value.quantityAdjustment === undefined || nullable(value.quantityAdjustment, validQuantityAdjustment)) &&
    (value.quantityAssumption === undefined || value.quantityAssumption === null ||
      (validQuantityAssumption(value.quantityAssumption) && value.quantity !== null &&
        value.quote !== null && value.estimatedValue !== null && value.valuationExclusionReason === null)) &&
    (value.indirectSource === undefined || nullable(value.indirectSource, validIndirectSource)) &&
    (value.issuerScopeSource === undefined || nullable(value.issuerScopeSource, validIssuerScopeSource)) &&
    (value.directBaseline === undefined || nullable(value.directBaseline, validDirectBaseline)) &&
    (value.issuerScopeConflict === undefined || typeof value.issuerScopeConflict === 'boolean') &&
    nullable(value.latestUnresolvedReceiptNo, (item) => str(item) && RECEIPT.test(item)) &&
    nullable(value.latestUnresolvedReason, str) &&
    ['active', 'below-5-percent', 'unknown'].includes(String(value.tracking)) &&
    (value.ratioBasisKind === undefined || nullable(value.ratioBasisKind, ratioBasisKind)) &&
    (value.reportedCompanyOwnershipPercent === undefined || nullable(value.reportedCompanyOwnershipPercent, decimal)) &&
    (value.ratioDenominatorValue === undefined || nullable(value.ratioDenominatorValue, decimal)) &&
    (value.ratioDenominatorDate === undefined || nullable(value.ratioDenominatorDate, isoDate)) &&
    (value.ratioDenominatorReport === undefined || nullable(value.ratioDenominatorReport, str)) &&
    (value.ratioDenominatorCancellationReceipts === undefined || validCancellationReceipts(value.ratioDenominatorCancellationReceipts)) &&
    (value.ratioDenominatorReceipt === undefined || nullable(value.ratioDenominatorReceipt,
      item => str(item) && RECEIPT.test(item))) &&
    (value.titleQuantity === undefined || nullable(value.titleQuantity, decimal)) &&
    (value.titleCompanyOwnershipPercent === undefined || nullable(value.titleCompanyOwnershipPercent, decimal)) &&
    (value.preferredCombined === undefined || nullable(value.preferredCombined, item => typeof item === 'boolean')) &&
    (value.listingMarket === undefined || value.listingMarket === null ||
      ['KOSPI', 'KOSDAQ', 'KONEX'].includes(String(value.listingMarket))) &&
    nullable(value.quote, validQuote) && nullable(value.estimatedValue, decimal) &&
    nullable(value.portfolioWeightPercent, decimal) && nullable(value.valuationExclusionReason, str) &&
    nullable(value.filingUrl, filingUrl)
}
function validEvent(value: unknown): boolean {
  return isRecord(value) && str(value.receiptNo) && RECEIPT.test(value.receiptNo) && isoDate(value.receiptDate) &&
    (value.basisDate === undefined || nullable(value.basisDate, isoDate)) &&
    (value.observationKey === undefined || (str(value.observationKey) &&
      OBSERVATION_KEY.test(value.observationKey))) &&
    str(value.corpCode) && /^\d{8}$/.test(value.corpCode) && nullable(value.stockCode, x => str(x) && STOCK.test(x)) &&
    ['increase', 'decrease', 'new-report', 'purpose-change', 'tracking-exit', 'tracking-reentry', 'unquantified-change', 'other'].includes(String(value.kind)) &&
    nullable(value.correctionOf, x => str(x) && RECEIPT.test(x)) &&
    (value.isCorrectionOrWithdrawal === undefined || nullable(value.isCorrectionOrWithdrawal, x => typeof x === 'boolean')) &&
    nullable(value.quantity, decimal) &&
    nullable(value.companyOwnershipPercent, decimal) && ['legacy-import', 'dart-structured', 'dart-document', 'indirect-observation', 'issuer-scope-observation'].includes(String(value.source)) &&
    (value.numericKind === undefined || numericKind(value.numericKind)) &&
    (value.ratioBasisKind === undefined || nullable(value.ratioBasisKind, ratioBasisKind)) &&
    (value.reportedCompanyOwnershipPercent === undefined || nullable(value.reportedCompanyOwnershipPercent, decimal)) &&
    (value.ratioDenominatorReport === undefined || nullable(value.ratioDenominatorReport, str)) &&
    (value.ratioDenominatorCancellationReceipts === undefined || validCancellationReceipts(value.ratioDenominatorCancellationReceipts)) &&
    (value.titleQuantity === undefined || nullable(value.titleQuantity, decimal)) &&
    (value.titleCompanyOwnershipPercent === undefined || nullable(value.titleCompanyOwnershipPercent, decimal)) &&
    (value.percentagePointChange === undefined || nullable(value.percentagePointChange, decimal)) &&
    nullable(value.filingUrl, filingUrl)
}

function validHistoricalCoverage(value: unknown): boolean {
  if (!isRecord(value) || typeof value.searchStartDate !== 'string' ||
    typeof value.searchTargetDate !== 'string' || typeof value.listingCompleteThrough !== 'string' ||
    (value.firstObservedNpsReceiptDate !== null && typeof value.firstObservedNpsReceiptDate !== 'string')) return false
  return isoDate(value.searchStartDate) && isoDate(value.searchTargetDate) &&
    isoDate(value.listingCompleteThrough) && typeof value.listingComplete === 'boolean' &&
    nullable(value.firstObservedNpsReceiptDate, isoDate) &&
    Number.isSafeInteger(value.parsingPendingCount) && Number(value.parsingPendingCount) >= 0 &&
    Number.isSafeInteger(value.legacySourceRecheckCount) && Number(value.legacySourceRecheckCount) >= 0 &&
    value.searchStartDate <= value.listingCompleteThrough &&
    value.listingCompleteThrough <= value.searchTargetDate &&
    (value.firstObservedNpsReceiptDate === null ||
      (value.searchStartDate <= value.firstObservedNpsReceiptDate && value.firstObservedNpsReceiptDate <= value.listingCompleteThrough)) &&
    value.listingComplete === (value.listingCompleteThrough === value.searchTargetDate)
}

function validSecondaryCoverage(value: unknown): boolean {
  if (!isRecord(value) || !str(value.searchStartDate) || !str(value.searchTargetDate) ||
      !isoDate(value.searchStartDate) || !isoDate(value.searchTargetDate)) return false
  const target = value.searchTargetDate
  const checked = [value.priorContentCheckedThrough, value.priorQ1CheckedThrough, value.priorEquityCheckedThrough,
    value.allContentCheckedThrough, value.equityContentCheckedThrough,
    value.earlyDirectCheckedThrough]
  return checked.every((date) => date === undefined || date === null || (str(date) && isoDate(date) && date <= target)) &&
    nullable(value.priorContentCheckedThrough, isoDate) &&
    (value.priorQ1CheckedThrough === undefined || nullable(value.priorQ1CheckedThrough, isoDate)) &&
    nullable(value.priorEquityCheckedThrough, isoDate) &&
    nullable(value.allContentCheckedThrough, isoDate) &&
    nullable(value.equityContentCheckedThrough, isoDate) &&
    nullable(value.earlyDirectCheckedThrough, isoDate) &&
    Number.isSafeInteger(value.candidateDocumentCount) && Number(value.candidateDocumentCount) >= 0 &&
    Number.isSafeInteger(value.noncandidateUnreviewedCount) && Number(value.noncandidateUnreviewedCount) >= 0 &&
    Number.isSafeInteger(value.sourceContextReviewCount) && Number(value.sourceContextReviewCount) >= 0 &&
    Number.isSafeInteger(value.sourceReviewPendingCount) && Number(value.sourceReviewPendingCount) >= 0 &&
    value.searchStartDate <= value.searchTargetDate
}

function validManifest(value: unknown): value is Manifest {
  return isRecord(value) && value.schemaVersion === 1 &&
    typeof value.datasetVersion === 'string' && VERSION.test(value.datasetVersion) &&
    typeof value.snapshotPath === 'string' &&
    value.snapshotPath === `snapshots/${value.datasetVersion}.json` &&
    typeof value.snapshotSha256 === 'string' && VERSION.test(value.snapshotSha256)
}

type CoreSnapshot = Omit<Snapshot, 'history' | 'valuationSeries'> & { history?: unknown; valuationSeries?: unknown }

/** Chart-only data must not prevent the holdings and filings from loading. */
function validCoreSnapshot(value: unknown, version: string): value is CoreSnapshot {
  if (!isRecord(value) || value.schemaVersion !== 1 || value.datasetVersion !== version) return false
  if (!isRecord(value.portfolio) || !isRecord(value.entity)) return false
  if (!str(value.portfolio.id) || !str(value.portfolio.entityId) || value.portfolio.market !== 'KRX' ||
    value.portfolio.currency !== 'KRW' || !str(value.portfolio.scopeKo) || !str(value.portfolio.scopeEn) ||
    !str(value.portfolio.methodologyVersion) || !['verified', 'partial', 'unverified'].includes(String(value.portfolio.legacyCoverage))) return false
  if (!str(value.entity.id) || !['institution', 'manager', 'person'].includes(String(value.entity.kind)) ||
    !str(value.entity.nameKo) || !str(value.entity.nameEn) || !nullable(value.entity.officialId, str) || !str(value.entity.source)) return false
  if (!nullable(value.valuationTradeDate, isoDate) || !nullable(value.filingsCheckedAt, timestamp) ||
    !timestamp(value.generatedAt) || !nullable(value.publishedAt, timestamp) || !nullable(value.latestReceiptDate, isoDate) ||
    !Array.isArray(value.holdings) || !Array.isArray(value.events) ||
    !nullable(value.estimatedValue, decimal)) return false
  if (value.listingMarketDate !== undefined && !nullable(value.listingMarketDate, isoDate)) return false
  if (!Number.isSafeInteger(value.trackedCount) || !Number.isSafeInteger(value.pricedCount) || !Number.isSafeInteger(value.unresolvedCount)) return false
  if (!['complete', 'partial', 'unavailable'].includes(String(value.valuationCoverage))) return false
  if (!['complete', 'partial', 'unverified'].includes(String(value.filingCoverage))) return false
  if (value.historicalCoverage !== undefined && !validHistoricalCoverage(value.historicalCoverage)) return false
  if (value.secondaryCoverage !== undefined && !validSecondaryCoverage(value.secondaryCoverage)) return false
  if (value.verifiedIndirectObservations !== undefined &&
      (!Array.isArray(value.verifiedIndirectObservations) || !value.verifiedIndirectObservations.every(validIndirectObservation))) return false
  if (value.historicalObservations !== undefined &&
      (!Array.isArray(value.historicalObservations) || !value.historicalObservations.every(validHistoricalObservation))) return false
  if (value.issuerScopeObservations !== undefined &&
      (!Array.isArray(value.issuerScopeObservations) || !value.issuerScopeObservations.every(validIssuerScopeObservation))) return false
  if (value.issuerScopeLaterChanges !== undefined &&
      (!Array.isArray(value.issuerScopeLaterChanges) || !value.issuerScopeLaterChanges.every(validIssuerScopeLaterChange))) return false
  if (value.holdings.length > SNAPSHOT_LIMITS.maxHoldings || value.events.length > SNAPSHOT_LIMITS.maxEvents) return false
  return value.holdings.every(validHolding) && value.events.every(validEvent)
}

function validChartData(value: CoreSnapshot): value is Snapshot {
  if (!validPublishedHistory(value.history)) return false
  const history = value.history as Snapshot['history']
  if (history.some(point => point.methodologyVersion !== undefined &&
    ((['1', '2', '3'].includes(value.portfolio.methodologyVersion) && point.methodologyVersion > value.portfolio.methodologyVersion) ||
      (point.datasetVersion === value.datasetVersion && point.methodologyVersion !== value.portfolio.methodologyVersion)))) return false
  if (value.valuationSeries !== undefined) {
    const valuationDay = typeof value.valuationTradeDate === 'string' ? value.valuationTradeDate : null
    if (!validValuationSeries(value.valuationSeries) || value.valuationSeries.portfolioId !== value.portfolio.id ||
      !compatibleValuationMethodology(value.valuationSeries, value.portfolio.methodologyVersion) ||
      (valuationDay !== null && value.valuationSeries.points.some(point => point.tradeDate > valuationDay))) return false
  }
  return true
}

/** Publication/file gate remains strict; the browser isolates chart failures below. */
export function validSnapshot(value: unknown, version: string): value is Snapshot {
  return validCoreSnapshot(value, version) && validChartData(value)
}

async function digestHex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data)
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function loadFolioTraceSnapshot(signal?: AbortSignal): Promise<FolioTraceView> {
  try {
    const manifestResponse = await fetch(`${DATA_ROOT}manifest.json`, { cache: 'no-store', signal })
    if (manifestResponse.status === 404) return { status: 'missing-import' }
    if (!manifestResponse.ok) return { status: 'load-error' }
    const manifest: unknown = await manifestResponse.json()
    if (!validManifest(manifest)) return { status: 'schema-error' }

    const response = await fetch(`${DATA_ROOT}${manifest.snapshotPath}`, { cache: 'no-store', signal })
    if (!response.ok) return { status: 'load-error' }
    const payload = await response.arrayBuffer()
    if (payload.byteLength > SNAPSHOT_LIMITS.maxSnapshotBytes) return { status: 'schema-error' }
    if (await digestHex(payload) !== manifest.snapshotSha256) return { status: 'schema-error' }
    const snapshot: unknown = JSON.parse(new TextDecoder().decode(payload))
    if (!validCoreSnapshot(snapshot, manifest.datasetVersion)) return { status: 'schema-error' }
    let displaySnapshot: Snapshot
    let chartUnavailable = false
    if (validChartData(snapshot)) displaySnapshot = snapshot
    else {
      const { history: _history, valuationSeries: _series, ...core } = snapshot
      displaySnapshot = { ...core, history: [] }
      chartUnavailable = true
    }
    const freshnessAt = Date.parse(snapshot.publishedAt ?? snapshot.generatedAt)
    const stale = !Number.isFinite(freshnessAt) || Date.now() - freshnessAt > 3 * 24 * 60 * 60 * 1000
    return { status: 'ready', snapshot: displaySnapshot, stale, ...(chartUnavailable ? { chartUnavailable: true } : {}) }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    return { status: 'load-error' }
  }
}
