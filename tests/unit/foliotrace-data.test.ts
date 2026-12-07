import assert from 'node:assert/strict'
import test from 'node:test'
import { validSnapshot } from '../../src/features/foliotrace/data/loadSnapshot.ts'

const version = 'a'.repeat(64)
const base = {
  schemaVersion: 1, datasetVersion: version,
  portfolio: { id: 'nps', entityId: 'nps', market: 'KRX', currency: 'KRW', scopeKo: '범위', scopeEn: 'Scope', methodologyVersion: '1', legacyCoverage: 'unverified' },
  entity: { id: 'nps', kind: 'institution', nameKo: '국민연금', nameEn: 'NPS', officialId: null, source: 'OpenDART' },
  valuationTradeDate: '2026-09-23', filingsCheckedAt: '2026-09-26T00:00:00Z', generatedAt: '2026-09-26T00:00:00Z',
  publishedAt: '2026-09-26T00:00:00Z', latestReceiptDate: '2026-09-23', trackedCount: 1, pricedCount: 1, unresolvedCount: 0,
  estimatedValue: '123.45', valuationCoverage: 'complete', filingCoverage: 'complete',
  holdings: [{ corpCode: '00101488', stockCode: '009450', name: '종목', securityKind: 'common', quantity: '1',
    companyOwnershipPercent: '5.0', receiptNo: '20260923000001', receiptDate: '2026-09-23', holdingDate: null,
    evidence: 'dart-document', latestUnresolvedReceiptNo: null, latestUnresolvedReason: null, tracking: 'active', quote: { close: '123.45', currency: 'KRW', market: 'KRX',
      session: 'regular', tradeDate: '2026-09-23', adjusted: false, provider: 'naver', observedAt: '2026-09-26T00:00:00Z', verified: true },
    estimatedValue: '123.45', portfolioWeightPercent: '100', valuationExclusionReason: null,
    filingUrl: 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20260923000001' }],
  events: [{ receiptNo: '20260923000001', receiptDate: '2026-09-23', corpCode: '00101488', stockCode: '009450', kind: 'new-report',
    correctionOf: null, quantity: '1', companyOwnershipPercent: '5.0', source: 'dart-document', filingUrl: null }],
  history: [{ tradeDate: '2026-09-22', estimatedValue: '100', datasetVersion: 'b'.repeat(64) }],
}

test('FolioTrace validates nested quote, event, history, and filing links', () => {
  assert.equal(validSnapshot(base, version), true)
  const historicalCoverage = { searchStartDate: '1999-01-01', searchTargetDate: '2026-09-08',
    listingCompleteThrough: '2000-01-01', listingComplete: false,
    firstObservedNpsReceiptDate: '1999-10-01', parsingPendingCount: 2, legacySourceRecheckCount: 3 }
  assert.equal(validSnapshot({ ...base, historicalCoverage }, version), true)
  assert.equal(validSnapshot({ ...base, historicalCoverage: { ...historicalCoverage, parsingPendingCount: -1 } }, version), false)
  assert.equal(validSnapshot({ ...base, historicalCoverage: { ...historicalCoverage, listingComplete: true } }, version), false)
  assert.equal(validSnapshot({ ...base, historicalCoverage: { ...historicalCoverage, firstObservedNpsReceiptDate: '2026-09-23' } }, version), false)
  assert.equal(validSnapshot({ ...base, holdings: [{ ...base.holdings[0], quote: { ...base.holdings[0].quote, close: {} } }] }, version), false)
  assert.equal(validSnapshot({ ...base, holdings: [{ ...base.holdings[0], filingUrl: 'javascript:alert(1)' }] }, version), false)
  assert.equal(validSnapshot({ ...base, events: [{ ...base.events[0], receiptDate: null }] }, version), false)
  assert.equal(validSnapshot({ ...base, history: [{ ...base.history[0], estimatedValue: null }] }, version), false)
})

test('secondary coverage loads before and after the optional early 1999 lane', () => {
  const coverage = { searchStartDate: '1999-04-01', searchTargetDate: '2026-09-26',
    priorContentCheckedThrough: '2000-03-30', priorEquityCheckedThrough: null,
    allContentCheckedThrough: '2006-03-31', equityContentCheckedThrough: null,
    earlyDirectCheckedThrough: null, candidateDocumentCount: 1,
    noncandidateUnreviewedCount: 0, sourceContextReviewCount: 0,
    sourceReviewPendingCount: 1 }
  assert.equal(validSnapshot({ ...base, secondaryCoverage: coverage }, version), true)
  assert.equal(validSnapshot({ ...base, secondaryCoverage: {
    ...coverage, priorQ1CheckedThrough: '1999-01-04' } }, version), true)
  assert.equal(validSnapshot({ ...base, secondaryCoverage: {
    ...coverage, priorQ1CheckedThrough: 'bad-date' } }, version), false)
})

test('receipt-only indirect observation and its event load together', () => {
  const receiptNo = '20260602000001'
  const observationKey = `${receiptNo}:-:00101488:009450:2026-06-01:${'c'.repeat(64)}`
  const filingUrl = `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${receiptNo}`
  const observation = {
    observationKey, corpCode: '00101488', stockCode: '009450', ownershipPercent: '5.05',
    numericKind: 'exact', basisDate: '2026-06-01', filingDate: '2026-06-02', receiptNo,
    documentNo: null, sourceSha256: 'd'.repeat(64), filingUrl, appliedToHolding: true,
    reason: null, percentagePointChange: '0.25', trackingChange: 'tracking-reentry',
  }
  const event = {
    receiptNo, receiptDate: '2026-06-02', basisDate: '2026-06-01', observationKey,
    corpCode: '00101488', stockCode: '009450', kind: 'tracking-reentry', correctionOf: null,
    quantity: null, companyOwnershipPercent: '5.05', numericKind: 'exact',
    percentagePointChange: '0.25', source: 'indirect-observation', filingUrl,
  }
  assert.equal(validSnapshot({ ...base, events: [event], verifiedIndirectObservations: [observation] }, version), true)
  assert.equal(validSnapshot({ ...base, events: [{ ...event, observationKey: observationKey.replace(':-:', ':bad:') }],
    verifiedIndirectObservations: [observation] }, version), false)
})

test('issuer-level dated observation keeps the direct baseline separate', () => {
  const receiptNo = '20251114002334'
  const reference = { receiptNo, documentNo: null, filingDate: '2025-11-14',
    archiveSha256: 'b'.repeat(64), fileSha256: 'c'.repeat(64), rowSha256: 'd'.repeat(64),
    parserVersion: 'source-issued-shares-v5',
    filingUrl: `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${receiptNo}` }
  const scoped = { observationKey: 'e'.repeat(64), corpCode: '00244455', stockCode: '033780',
    issuerName: '케이티앤지', basisDate: '2025-08-22', ownershipPercent: '8.16',
    sourceQuantity: '9954722', denominatorQuantity: '122062497', denominatorDate: '2025-08-22',
    securityKind: 'unclassified', ratioDenominator: 'issued_shares', holderScope: 'nps_only',
    status: 'comparison_pending', references: [reference] }
  const holding = { ...base.holdings[0], corpCode: '00244455', stockCode: '033780',
    securityKind: 'unknown', quantity: null, companyOwnershipPercent: '8.16',
    receiptNo, receiptDate: '2025-11-14', holdingDate: '2025-08-22',
    evidence: 'issuer-scope-observation', quote: null, estimatedValue: null,
    portfolioWeightPercent: null, valuationExclusionReason: 'security_mapping_unverified',
    issuerScopeSource: { observationKey: scoped.observationKey, sourceQuantity: scoped.sourceQuantity,
      denominatorQuantity: scoped.denominatorQuantity, denominatorDate: scoped.denominatorDate,
      referenceCount: 1, laterChangeDate: '2025-12-31', receiptNo, documentNo: null },
    directBaseline: { receiptNo: '20250401003742', receiptDate: '2025-04-01',
      holdingDate: null, ownershipPercent: '7.5', quantity: '9157340' } }
  const later = { corpCode: '00244455', basisDate: '2025-12-31',
    kind: 'nps_share_decrease_amount_unreported',
    references: [{ receiptNo: '20260515002914',
      filingUrl: 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20260515002914' }] }
  const laterEvent = { receiptNo: '20260515002914', receiptDate: '2026-05-15',
    basisDate: '2025-12-31', corpCode: '00244455', stockCode: null,
    kind: 'unquantified-change', correctionOf: null, quantity: null,
    companyOwnershipPercent: null, source: 'issuer-scope-observation',
    filingUrl: 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20260515002914' }
  assert.equal(validSnapshot({ ...base, holdings: [holding], issuerScopeObservations: [scoped],
    issuerScopeLaterChanges: [later], events: [laterEvent] }, version), true)
  assert.equal(validSnapshot({ ...base, holdings: [holding], issuerScopeObservations: [
    { ...scoped, references: [{ ...reference, filingUrl: 'javascript:bad()' }] }] }, version), false)
})

test('contract revision 2: year-end rows carry a null receipt number and a general source kind', async () => {
  const { SNAPSHOT_LIMITS } = await import('../../src/features/foliotrace/data/loadSnapshot.ts')
  const yearEnd = { ...base.holdings[0], receiptNo: null, filingUrl: null, evidence: 'legacy-import',
    receiptDate: '2025-12-31', holdingDate: '2025-12-31', sourceKind: 'year-end-list' }
  assert.equal(validSnapshot({ ...base, holdings: [yearEnd] }, version), true)
  assert.equal(validSnapshot({ ...base, holdings: [{ ...yearEnd, receiptNo: '00000000000000' }] }, version), true)
  assert.equal(validSnapshot({ ...base, holdings: [{ ...yearEnd, receiptNo: '123' }] }, version), false)
  for (const kind of ['year-end-list', 'nps-filing', 'issuer-report', 'disclosure-text-read']) {
    assert.equal(validSnapshot({ ...base, holdings: [{ ...yearEnd, sourceKind: kind }] }, version), true, kind)
  }
  for (const kind of ['LLM_READ', 'claude', '', null, 5]) {
    assert.equal(validSnapshot({ ...base, holdings: [{ ...yearEnd, sourceKind: kind }] }, version), false, String(kind))
  }
  // Revision-1 snapshots (no sourceKind, receipt always present) still load.
  assert.equal(validSnapshot(base, version), true)
  const many = Array.from({ length: SNAPSHOT_LIMITS.maxHistory + 1 }, () => base.history[0])
  assert.equal(validSnapshot({ ...base, history: many }, version), false)
})

// R0 (ca-ratio plan 2026-10-26): optional holding.quantityAdjustment.
const adjustment = {
  reportedQuantity: '1000', ratioNumerator: '5', ratioDenominator: '1',
  events: [{ receiptNo: '20260915000123', kind: 'stock-split', priceChangeDate: '2026-10-12', quantityChangeDate: '2026-10-14' }],
}
const withAdjustment = (value: unknown) => ({ ...base, holdings: [{ ...base.holdings[0], quantityAdjustment: value }] })

test('quantityAdjustment is optional and strict when present', () => {
  assert.equal(validSnapshot(base, version), true) // absent
  assert.equal(validSnapshot(withAdjustment(undefined), version), true)
  assert.equal(validSnapshot(withAdjustment(null), version), true)
  assert.equal(validSnapshot(withAdjustment(adjustment), version), true)
  const nullDate = { ...adjustment, events: [{ ...adjustment.events[0], quantityChangeDate: null }] }
  assert.equal(validSnapshot(withAdjustment(nullDate), version), true)
  for (const kind of ['bonus-issue', 'stock-split', 'reverse-split', 'capital-reduction', 'spin-off', 'stock-dividend']) {
    assert.equal(validSnapshot(withAdjustment({ ...adjustment, events: [{ ...adjustment.events[0], kind }] }), version), true, kind)
  }
  const bad: unknown[] = [
    'x', [], {},
    { ...adjustment, reportedQuantity: '1.5' }, { ...adjustment, reportedQuantity: 1000 },
    { ...adjustment, ratioNumerator: '0' }, { ...adjustment, ratioDenominator: '0' },
    { ...adjustment, ratioNumerator: '2.5' }, { ...adjustment, ratioDenominator: '' },
    { ...adjustment, events: [] }, { ...adjustment, events: 'x' },
    { ...adjustment, events: [{ ...adjustment.events[0], receiptNo: '123' }] },
    { ...adjustment, events: [{ ...adjustment.events[0], kind: 'merger' }] },
    { ...adjustment, events: [{ ...adjustment.events[0], priceChangeDate: '2026/10/12' }] },
    { ...adjustment, events: [{ ...adjustment.events[0], quantityChangeDate: undefined }] },
    { ...adjustment, events: [{ ...adjustment.events[0], quantityChangeDate: 'soon' }] },
  ]
  for (const value of bad) assert.equal(validSnapshot(withAdjustment(value), version), false, JSON.stringify(value))
})

test('the committed adjusted-holding fixture validates', async () => {
  const fs = await import('node:fs')
  const snapshot = JSON.parse(fs.readFileSync(new URL('../fixtures/foliotrace/quantity-adjustment-sample.json', import.meta.url), 'utf8'))
  assert.equal(validSnapshot(snapshot, snapshot.datasetVersion), true)
  assert.ok(snapshot.holdings.some((row: { quantityAdjustment?: unknown }) => row.quantityAdjustment))
})

test('revision 3.4 listing fields are optional and strict when present', () => {
  const withFields = (listingMarket: unknown, listingMarketDate: unknown) => ({
    ...base,
    listingMarketDate,
    holdings: [{ ...base.holdings[0], listingMarket }],
  })
  for (const market of ['KOSPI', 'KOSDAQ', 'KONEX', null, undefined]) {
    assert.equal(validSnapshot(withFields(market, '2026-12-04'), version), true, String(market))
  }
  for (const market of ['UNKNOWN', 'KRX', 5, true]) {
    assert.equal(validSnapshot(withFields(market, '2026-12-04'), version), false, String(market))
  }
  for (const date of ['2026-12-04', null, undefined]) {
    assert.equal(validSnapshot(withFields('KOSPI', date), version), true, String(date))
  }
  for (const date of ['2026/12/04', 5, 'soon']) {
    assert.equal(validSnapshot(withFields('KOSPI', date), version), false, String(date))
  }
})
