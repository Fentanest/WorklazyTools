import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import * as React from 'react'
import { createRoot } from 'react-dom/client'

import reference from '../../src/features/foliotrace/data/delistedReference.json' with { type: 'json' }

const root = process.cwd()
const require = createRequire(import.meta.url)

let pageModulePromise: Promise<any> | undefined
function loadFolioTracePage() {
  pageModulePromise ??= (async () => {
    const result = await build({
      stdin: {
        contents: `
          export { FolioTracePage } from "./src/features/foliotrace/ui/FolioTracePage";
        `,
        resolveDir: root,
        loader: 'tsx',
      },
      bundle: true,
      write: false,
      platform: 'node',
      format: 'cjs',
      jsx: 'automatic',
      logLevel: 'silent',
      external: ['react', 'react-dom', 'react-dom/*', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
      loader: { '.css': 'empty' },
      alias: { '@': path.resolve(root, 'src') },
      define: { 'import.meta.env': JSON.stringify({ BASE_URL: '/', PROD: false }) },
      plugins: [{
        name: 'folio-test-stubs',
        setup(builder) {
          builder.onResolve({ filter: /\/(ToolIntro|GuideBlockItems|HistoryChart|useToolGuideData)$|^\.\/faq$/ }, args => ({
            path: args.path,
            namespace: 'folio-stub',
          }))
          builder.onLoad({ filter: /.*/, namespace: 'folio-stub' }, () => ({
            contents: `
              export function ToolIntro() { return null; }
              export function GuideBlockItems() { return null; }
              export function HistoryChart() { return null; }
              export function useToolGuideData() { return { title: "Guide", description: "", blocks: [] }; }
              export function getFaqsForPath(lang) {
                return [{ question: lang === "ko" ? "자주 묻는 질문" : "Frequently asked questions", answer: lang === "ko" ? "답변" : "Answer" }];
              }
            `,
            loader: 'js',
          }))
        },
      }],
    })
    const module = { exports: {} as Record<string, unknown> }
    new Function('require', 'module', 'exports', result.outputFiles[0].text)(require, module, module.exports)
    return module.exports
  })()
  return pageModulePromise
}

const HOLDING = {
  corpCode: '00795135',
  stockCode: '120110',
  name: '코오롱인더',
  securityKind: 'common',
  quantity: '3876947',
  companyOwnershipPercent: '12.94644646075313',
  ratioBasisKind: 'common_only',
  reportedCompanyOwnershipPercent: '11.91',
  ratioDenominatorValue: '29946032',
  ratioDenominatorDate: '2026-06-30',
  ratioDenominatorReport: '11012',
  ratioDenominatorReceipt: '20260814003133',
  receiptNo: '20261006000227',
  receiptDate: '2026-10-06',
  holdingDate: '2026-09-30',
  evidence: 'dart-structured',
  sourceKind: 'nps-filing',
  latestUnresolvedReceiptNo: null,
  latestUnresolvedReason: null,
  tracking: 'active',
  listingMarket: 'KOSPI',
  quote: null,
  estimatedValue: '1000',
  portfolioWeightPercent: '100.00',
  valuationExclusionReason: null,
  filingUrl: 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20261006000227',
}

function snapshot(holdings: unknown[] = [HOLDING], events: unknown[] = []) {
  return {
    schemaVersion: 1,
    datasetVersion: 'a'.repeat(64),
    portfolio: {
      id: 'nps-kr-disclosed',
      entityId: 'nps',
      market: 'KRX',
      currency: 'KRW',
      scopeKo: '국민연금 국내주식 보유 추정',
      scopeEn: 'NPS Korean equity holdings estimate',
      methodologyVersion: '2',
      legacyCoverage: 'verified',
    },
    entity: { id: 'nps', kind: 'institution', nameKo: '국민연금공단', nameEn: 'National Pension Service', officialId: null, source: 'OpenDART' },
    valuationTradeDate: '2026-10-06',
    listingMarketDate: '2026-10-06',
    filingsCheckedAt: null,
    generatedAt: '2026-11-15T00:00:00Z',
    publishedAt: null,
    latestReceiptDate: '2026-10-06',
    trackedCount: holdings.length,
    pricedCount: holdings.length,
    unresolvedCount: 0,
    estimatedValue: '1000',
    valuationCoverage: 'partial',
    filingCoverage: 'complete',
    holdings,
    events,
    history: [],
  }
}

const GLOBAL_KEYS = [
  'window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent', 'CustomEvent',
  'MutationObserver', 'HTMLDialogElement', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame',
  'IS_REACT_ACT_ENVIRONMENT',
]

async function mountPage(lang: 'ko' | 'en') {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: `https://worklazy.test/${lang}/tools/foliotrace`,
    pretendToBeVisual: true,
  })
  dom.window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as typeof dom.window.matchMedia
  const saved = new Map<string, PropertyDescriptor | undefined>()
  for (const key of GLOBAL_KEYS) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
  const values: Record<string, unknown> = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    Event: dom.window.Event,
    MouseEvent: dom.window.MouseEvent,
    CustomEvent: dom.window.CustomEvent,
    MutationObserver: dom.window.MutationObserver,
    HTMLDialogElement: dom.window.HTMLDialogElement,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    requestAnimationFrame: dom.window.requestAnimationFrame?.bind(dom.window) ?? ((callback: FrameRequestCallback) => setTimeout(() => callback(Date.now()), 0)),
    cancelAnimationFrame: dom.window.cancelAnimationFrame?.bind(dom.window) ?? ((id: number) => clearTimeout(id)),
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, value })

  const { FolioTracePage } = await loadFolioTracePage()
  const rootContainer = dom.window.document.getElementById('root')!
  const reactRoot = createRoot(rootContainer)
  try {
    await React.act(async () => {
      reactRoot.render(React.createElement(FolioTracePage, {
        lang,
        view: { status: 'ready', snapshot: snapshot(), stale: false },
        onRefresh() {},
      }))
    })
  } catch (error) {
    dom.window.close()
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete (globalThis as Record<string, unknown>)[key]
    }
    throw error
  }
  return {
    dom,
    document: dom.window.document,
    async unmount() {
      await React.act(async () => { reactRoot.unmount() })
      dom.window.close()
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor)
        else delete (globalThis as Record<string, unknown>)[key]
      }
    },
  }
}

test('delisted reference lists only displayable rows with DART links, sorted by date then name', () => {
  assert.equal(reference.schemaVersion, 1)
  assert.equal(reference.items.length, 15)
  assert.ok(!reference.items.some((item) => item.nameKo === 'MTRON'))
  for (const item of reference.items) {
    assert.match(item.stockCode, /^[0-9A-Z]{6}$/)
    assert.match(item.holdingShares2025ye, /^\d+$/)
    assert.ok(item.nameEn.length > 0 && item.reasonKo.length > 0 && item.reasonEn.length > 0)
    assert.match(item.sourceUrl, /^https:\/\/dart\.fss\.or\.kr\/dsaf001\/main\.do\?rcpNo=\d{14}$/)
    assert.ok(item.delistedDate === null || /^\d{4}-\d{2}-\d{2}$/.test(item.delistedDate))
  }
  const dated = reference.items.filter((item) => item.delistedDate !== null)
  const keys = dated.map((item) => `${item.delistedDate}|${item.nameKo}`)
  assert.deepEqual(keys, [...keys].sort())
  const pending = reference.items.filter((item) => item.delistedDate === null)
  assert.deepEqual(pending.map((item) => item.status), ['DELISTING_DECIDED_PENDING', 'DELISTING_DECIDED_PENDING', 'DELISTING_DECIDED_PENDING'])
  assert.equal(reference.items.at(-1)?.delistedDate, null)
  assert.equal(reference.items.find((item) => item.nameKo === '푸른소나무')?.nameEn, '푸른소나무')
})

test('FolioTrace page renders the delisted reference after the FAQ, outside the detail sheet, with both languages', async () => {
  for (const lang of ['ko', 'en'] as const) {
    const page = await mountPage(lang)
    try {
      const { document } = page
      const faq = document.querySelector('[aria-labelledby="foliotrace-faq-h"]')
      const section = document.querySelector('[aria-labelledby="foliotrace-delisted-h"]')
      assert.ok(faq, `${lang}: FAQ section renders`)
      assert.ok(section, `${lang}: delisted reference section renders`)
      const heading = section.querySelector('#foliotrace-delisted-h')
      assert.ok(heading, `${lang}: delisted heading renders`)
      assert.match(
        heading.textContent ?? '',
        lang === 'ko'
          ? /참고: 2025년 말 보유 후 상장폐지\(결정\)된 종목 \(15종목\)/
          : /Reference: stocks held at end-2025 and later delisted or set for delisting \(15\)/,
      )
      assert.ok(
        faq.compareDocumentPosition(section) & page.dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
        `${lang}: delisted reference follows the FAQ`,
      )

      const rows = [...section.querySelectorAll('.foliotrace-delisted > li')]
      assert.equal(rows.length, 15, `${lang}: 15 delisted stocks render`)
      const links = rows.map((row) => row.querySelector('a')?.getAttribute('href'))
      for (const item of reference.items) {
        const expectedName = lang === 'ko' ? item.nameKo : item.nameEn
        const row = rows.find((candidate) => candidate.textContent?.includes(expectedName))
        assert.ok(row, `${lang}: row for ${expectedName}`)
        assert.equal(row.querySelector('a')?.getAttribute('href'), item.sourceUrl, `${lang}: DART link for ${expectedName}`)
        assert.ok(links.includes(item.sourceUrl))
      }

      const nameButton = document.querySelector<HTMLButtonElement>('.foliotrace-table .foliotrace-name-btn')
      assert.ok(nameButton, `${lang}: holding name button renders`)
      await React.act(async () => { nameButton.click() })
      const sheet = document.querySelector('[data-slot="sheet-content"]')
      assert.ok(sheet, `${lang}: detail sheet opens`)
      assert.equal(sheet.contains(section), false, `${lang}: delisted reference stays outside the detail sheet`)
      assert.ok(
        section.compareDocumentPosition(sheet) & page.dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
        `${lang}: delisted reference precedes the detail sheet in DOM order`,
      )
    } finally {
      await page.unmount()
    }
  }
})
