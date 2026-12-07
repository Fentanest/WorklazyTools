import test from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { citedArticles, fallbackRule, isKrxRule, loadSourceExcerpts, validCatalog } from '../../src/features/market-calendar/sourceExcerpts.ts'
import { renderQuoteText } from '../../src/features/market-calendar/quoteDisplay.ts'

const catalog = { schema_version: 1, generation_id: 'fixture', sources: [{
  id: 'krx-rule-210025251', bookid: '210025251', title: fallbackRule('krx-rule-210025251')!.title,
  fetched_at: '2026-11-03T01:00:00Z', raw_sha256: 'a'.repeat(64), text_sha256: 'b'.repeat(64),
  representation: 'session_redacted', excerpts: [{ article: '제4조(test)', text: '제4조(test)\nSynthetic saved citation.' }],
}] }
test('KRX identification uses the actual host and keeps article labels from citations', () => {
  assert.equal(isKrxRule('https://rule.krx.co.kr/out/regulation/regulationViewPop.do'), true)
  assert.equal(isKrxRule('https://kind.krx.co.kr/external/example.htm'), false)
  assert.equal(isKrxRule('https://rule.krx.co.kr.attacker.invalid/'), false)
  assert.deepEqual(citedArticles(['제4조(test) details', '제4조(test)', '[revision]']), ['제4조(test)'])
})
test('optional catalog rejects a different generation and wrong book identity', () => {
  assert.equal(validCatalog(catalog, 'fixture'), true)
  assert.equal(validCatalog(catalog, 'other'), false)
  assert.equal(validCatalog({ ...catalog, sources: [{ ...catalog.sources[0], bookid: '123' }] }, 'fixture'), false)
})
test('missing or corrupt optional provenance leaves the calendar reader independent', async () => {
  const original = globalThis.fetch
  try {
    globalThis.fetch = async () => new Response('', { status: 404 })
    assert.equal(await loadSourceExcerpts('/', 'fixture'), null)
    const raw = JSON.stringify(catalog)
    globalThis.fetch = async input => new Response(String(input).endsWith('.sha256') ? '0'.repeat(64) : raw)
    assert.equal(await loadSourceExcerpts('/', 'fixture'), null)
    const bytes = new TextEncoder().encode(raw)
    const digest = await webcrypto.subtle.digest('SHA-256', bytes)
    const checksum = Buffer.from(digest).toString('hex')
    globalThis.fetch = async input => new Response(String(input).endsWith('.sha256') ? checksum : raw)
    assert.deepEqual(await loadSourceExcerpts('/', 'fixture'), catalog)
  } finally { globalThis.fetch = original }
})

test('the checked-in shared schema rejects structural, date and count violations', () => {
  const clone = () => structuredClone(catalog)
  assert.equal(validCatalog({ schema_version: 1, generation_id: 'fixture', sources: [{}] }, 'fixture'), false)
  const variants: unknown[] = []
  variants.push({ ...clone(), extra: true })
  const sourceExtra = clone(); Object.assign(sourceExtra.sources[0], { extra: true }); variants.push(sourceExtra)
  const excerptExtra = clone(); Object.assign(excerptExtra.sources[0].excerpts[0], { extra: true }); variants.push(excerptExtra)
  const missing = clone(); delete (missing.sources[0].excerpts[0] as { text?: string }).text; variants.push(missing)
  const wrongType = clone(); Object.assign(wrongType.sources[0], { bookid: 123 }); variants.push(wrongType)
  const badDate = clone(); badDate.sources[0].fetched_at = '2026-02-30T00:00:00Z'; variants.push(badDate)
  const noTimezone = clone(); noTimezone.sources[0].fetched_at = '2026-11-03T01:00:00'; variants.push(noTimezone)
  const tooManySources = clone(); tooManySources.sources = Array.from({ length: 65 }, (_, i) => ({ ...clone().sources[0], id: `krx-rule-${i}`, bookid: String(i) })); variants.push(tooManySources)
  const tooManyArticles = clone(); tooManyArticles.sources[0].excerpts = Array.from({ length: 33 }, (_, i) => ({ article: `제${i + 1}조(test)`, text: `제${i + 1}조(test)\nBody` })); variants.push(tooManyArticles)
  for (const value of variants) assert.equal(validCatalog(value, 'fixture'), false)
  const boundary = clone(); boundary.sources = Array.from({ length: 64 }, (_, i) => ({ ...clone().sources[0], id: `krx-rule-${i}`, bookid: String(i), excerpts: Array.from({ length: 32 }, (_, n) => ({ article: `제${n + 1}조(test)`, text: `제${n + 1}조(test)\nBody` })) }))
  assert.equal(validCatalog(boundary, 'fixture'), true)
  const leap = clone(); leap.sources[0].fetched_at = '2024-02-29t01:00:00z'; assert.equal(validCatalog(leap, 'fixture'), true)
})
test('schema-invalid optional bytes with a correct SHA are hidden by the actual loader', async () => {
  const original = globalThis.fetch
  try {
    const raw = JSON.stringify({ ...catalog, sources: [{}] })
    const checksum = Buffer.from(await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(raw))).toString('hex')
    globalThis.fetch = async input => new Response(String(input).endsWith('.sha256') ? checksum : raw)
    assert.equal(await loadSourceExcerpts('/', 'fixture'), null)
  } finally { globalThis.fetch = original }
})

const quoteMarkup = (text: string) => renderToStaticMarkup(createElement('blockquote', null, renderQuoteText(text)))
const tabMarkup = '<span class="mcal-quote-tab">\t</span>'

test('NYSE v2 citation renders its footnote as a superscript and tabs as column separators', () => {
  const html = quoteMarkup('Good Friday\tFriday, April 3\tFriday, March 26^{3}')
  assert.equal(html.includes('<sup>3</sup>'), true)
  assert.equal(html.split(tabMarkup).length - 1, 2)
  assert.equal(html.includes('^{3}'), false)
  let cursor = 0
  for (const cell of ['Good Friday', 'Friday, April 3', 'Friday, March 26<sup>3</sup>']) {
    const at = html.indexOf(cell, cursor)
    assert.equal(at >= cursor, true, `${cell} must stay in the rendered quote`)
    cursor = at + cell.length
  }
})

test('NYSE footnote definition and header row keep leading superscripts and column separators', () => {
  const footnote = quoteMarkup('^{3} NYSE Arca Equities will resume trading with an Overnight Trading Session commencing at 9:00 p.m. on Sunday, March 28, 2027, and April 16, 2028, respectively.')
  assert.equal(footnote.includes('<blockquote><sup>3</sup> NYSE Arca Equities'), true)
  assert.equal(footnote.includes('^{3}'), false)
  const header = quoteMarkup('Holiday^{1}\t2026\t2027\t2028')
  assert.equal(header.includes('Holiday<sup>1</sup>'), true)
  assert.equal(header.split(tabMarkup).length - 1, 3)
})

test('Nasdaq v2 citation and NXT notice keep line breaks together with column separators', () => {
  const citation = quoteMarkup('Good Friday\tApril 3, 2026\tClosed')
  assert.equal(citation.split(tabMarkup).length - 1, 2)
  const notice = quoteMarkup('가. 변경 전\n구분\t호가접수시간\t매매거래시간')
  assert.equal(notice.includes('가. 변경 전\n구분'), true)
  assert.equal(notice.split(tabMarkup).length - 1, 2)
})

test('legacy citations without boundaries are returned unchanged and never interpreted as HTML', () => {
  for (const legacy of ['Synthetic KIND citation', '미완성 ^{3', '빈 ^{}', '공백 ^{ }']) {
    assert.equal(renderQuoteText(legacy), legacy)
  }
  const html = quoteMarkup('제4조(test)\nSynthetic calendar citation. <b>Literal source markup</b>')
  assert.equal(html.includes('&lt;b&gt;Literal source markup&lt;/b&gt;'), true)
  assert.equal(html.includes('<b>'), false)
})
