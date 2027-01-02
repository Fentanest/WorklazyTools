import { selectCalendarValue, selectCalendarDay } from './helpers/market-calendar-selection.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
const origin = process.env.MCAL_ORIGIN || 'http://127.0.0.1:4427';
const output = process.env.MCAL_OUTPUT_DIR || '.review-tmp/mcal-copy';
await fs.mkdir(output, { recursive: true });
const krxRegular = [{ code: 'regular', start: '09:00:00', end: '15:30:00', tz: 'Asia/Seoul' }];
const usRegular = [{ code: 'regular', start: '09:30:00', end: '13:00:00', tz: 'America/New_York' }];
const usFullRegular = [{ code: 'regular', start: '09:30:00', end: '16:00:00', tz: 'America/New_York' }];
// Deterministic v2 publication states; rows never carry `sources`.
const scenarios = [
  { name: 'new-year', venue: 'krx', month: 1, day: 1,
    rows: [{ date: '20260101', venue: 'krx', status: 'closed', sessions: [], special: '신정', reason: null, notes: [] }],
    ko: /신정 휴장/, en: /Closed for New Year/, dot: true },
  { name: 'weekend', venue: 'krx', month: 1, day: 3,
    rows: [{ date: '20260103', venue: 'krx', status: 'closed', sessions: [], special: null, reason: null, notes: [] }],
    ko: /주말 휴장/, en: /Closed for Weekend/, dot: true },
  { name: 'csat', venue: 'krx', month: 11, day: 19,
    rows: [
      { date: '20261119', venue: 'krx', status: 'open', sessions: krxRegular, special: '대학수학능력시험', reason: null, notes: [] },
      { date: '20261117', venue: 'krx', status: 'open', sessions: krxRegular, special: null, reason: null, notes: [] },
      { date: '20261118', venue: 'krx', status: 'open', sessions: krxRegular, special: null, reason: null, notes: [] },
    ],
    ko: /대학수학능력시험일/, en: /College Scholastic Ability Test day/, dot: true },
  { name: 'year-end-closed', venue: 'krx', month: 12, day: 31,
    rows: [{ date: '20261231', venue: 'krx', status: 'closed', sessions: [], special: '연말휴장일', reason: null, notes: [] }],
    ko: /연말 휴장/, en: /Closed for the year-end holiday/, dot: true },
  { name: 'early-close', venue: 'nyse', month: 11, day: 27,
    rows: [
      { date: '20261127', venue: 'nyse', status: 'open', sessions: usRegular, special: 'Early Close', reason: null, notes: [] },
      { date: '20261124', venue: 'nyse', status: 'open', sessions: usFullRegular, special: null, reason: null, notes: [] },
      { date: '20261125', venue: 'nyse', status: 'open', sessions: usFullRegular, special: null, reason: null, notes: [] },
    ],
    ko: /조기폐장.*13:00.*마감/, en: /Early close at 13:00/, dot: true },
  { name: 'nasdaq-overnight', venue: 'nasdaq', month: 12, day: 7,
    rows: [{ date: '20261207', venue: 'nasdaq', status: 'open', special: null, reason: null,
      notes: ['nasdaq_overnight_provisional'],
      sessions: [{ code: 'regular', start: '09:30:00', end: '16:00:00', tz: 'America/New_York' }, { code: 'overnight', start: '21:00:00', end: '03:55:00', tz: 'America/New_York' }] }],
    ko: /야간 거래 시간과 시행 일정은 거래소 후속 공지에 따라 바뀔 수 있어요/, en: /Overnight session hours and launch timing may change per follow-up exchange notices/, dot: false },
  { name: 'duplicate-notes', venue: 'nyse', month: 11, day: 27,
    rows: [{ date: '20261127', venue: 'nyse', status: 'open', sessions: usRegular, special: 'Early Close', reason: null,
      notes: ['조기폐장: 13:00 종료', '조기폐장: 13:00 종료', 'krx_csat_unregistered_guard', 'cross_check_mismatch: xkrx=open vs holidays_kr=closed', '특수일: Early Close'] }],
    ko: /조기폐장.*13:00.*마감/, en: /Early close at 13:00/, dot: true },
];
const browser = await chromium.launch({ executablePath: process.env.WORKLAZY_CHROME_PATH || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const checks = [], errors = [], external = [];
const fallbackYears = [1985, 2025, 2027];
const fallbackRows = year => [
  { date: `${year}1119`, venue: 'krx', status: 'open', sessions: krxRegular, special: null, reason: null, notes: [] },
  { date: `${year}1117`, venue: 'krx', status: 'open', sessions: krxRegular, special: null, reason: null, notes: [] },
  { date: `${year}1118`, venue: 'krx', status: 'open', sessions: krxRegular, special: null, reason: null, notes: [] },
];
const fallbackPayloads = new Map(fallbackYears.map(year => [year, JSON.stringify(fallbackRows(year))]));
const fallbackManifest = {
  schema_version: 2,
  generation_id: 'year-fallback-fixture',
  created_at: '2026-10-18T21:32:33Z',
  files: fallbackYears.map(year => ({
    year,
    path: `calendar-${year}.json`,
    sha256: createHash('sha256').update(fallbackPayloads.get(year)).digest('hex'),
  })),
  scopes: fallbackYears.map(year => ({
    venue: 'krx', year, included: true, validity: 'valid', last_checked_at: '2026-10-18T21:32:33Z', reason: null, basis: 'library_rules',
  })),
};
const openFallbackContext = async (viewport) => {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport });
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : (external.push(route.request().url()), route.abort()));
  await context.route('**/data/market-calendar/v2/**', r => {
    const name = new URL(r.request().url()).pathname.split('/').pop();
    const yearMatch = name.match(/^calendar-(\d+)\.json$/);
    const body = name === 'manifest.json' ? JSON.stringify(fallbackManifest) : yearMatch ? fallbackPayloads.get(Number(yearMatch[1])) : null;
    return body === null ? r.fulfill({ status: 404, body: 'Not Found' }) : r.fulfill({ status: 200, contentType: 'application/json', body });
  });
  return context;
};
try {
  for (const lang of ['ko', 'en']) {
    for (const scenario of scenarios) {
      const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1920, height: 1030 } });
      await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : (external.push(route.request().url()), route.abort()));
      const createdAt = '2026-10-18T21:32:33Z';
      const year = Number(scenario.rows[0].date.slice(0, 4));
      const payload = JSON.stringify(scenario.rows);
      const manifest = { schema_version: 2, generation_id: `${scenario.name}-fixture`, created_at: createdAt,
        files: [{ year, path: `calendar-${year}.json`, sha256: createHash('sha256').update(payload).digest('hex') }],
        scopes: [{ venue: scenario.venue, year, included: true, validity: 'valid', last_checked_at: createdAt, reason: null, basis: 'library_rules' }] };
      await context.route('**/data/market-calendar/v2/**', r => r.fulfill({ status: 200, contentType: 'application/json',
        body: r.request().url().endsWith('manifest.json') ? JSON.stringify(manifest) : payload }));
      const page = await context.newPage(); page.on('pageerror', e => errors.push(String(e)));
      await page.goto(`${origin}/${lang}/tools/market-calendar/`); await page.locator('.mcal-grid').waitFor();
      await selectCalendarValue(page, 0, scenario.venue); await selectCalendarValue(page, 1, String(year)); await selectCalendarValue(page, 2, String(scenario.month)); await selectCalendarDay(page, scenario.day);
      // v2 rows no longer render a source-excerpt area at all.
      assert.equal(await page.locator('.mcal-sources').count(), 0, '.mcal-sources must never render');
      assert.equal(await page.locator('.mcal-day[aria-pressed="true"] .mcal-special').count(), scenario.dot ? 1 : 0, 'special dot follows the v2 day-name rule');
      if (scenario.name === 'csat' || scenario.name === 'early-close') {
        assert.equal(await page.locator('.mcal-day[aria-pressed="true"]').evaluate(el => el.classList.contains('mcal-hours-changed')), true, 'selected modified-hours day is highlighted');
        const normalDay = page.locator('.mcal-day.mcal-open:not(.mcal-hours-changed)').first();
        assert.equal(await normalDay.count(), 1, 'a normal open weekday is shown in the same month');
        const [selectedColor, normalColor] = await Promise.all([
          page.locator('.mcal-day[aria-pressed="true"]').evaluate(el => getComputedStyle(el).backgroundColor),
          normalDay.evaluate(el => getComputedStyle(el).backgroundColor),
        ]);
        assert.notEqual(selectedColor, normalColor, 'modified-hours color differs from normal open color');
      }
      if (scenario.name === 'nasdaq-overnight') {
        assert.equal(await page.locator('.mcal-day[aria-pressed="true"]').evaluate(el => el.classList.contains('mcal-hours-changed')), false, 'overnight provisional day stays in the normal open style');
      }
      assert.equal(await page.locator('.mcal-legend').count(), 1);
      assert.equal(await page.locator('.mcal-legend').isVisible(), true);
      if (lang === 'en') {
        assert.doesNotMatch(await page.locator('.mcal-legend').innerText(), /[가-힣]/);
        assert.doesNotMatch(await page.locator('.mcal-grid').innerText(), /[가-힣]/);
      }
      // Calendar explanations remain free of internal notes. Official names and
      // excerpts are source data; every other visible EN UI string stays checked.
      const { detail, visibleUI } = await page.locator('.mcal-detail').evaluate(element => {
        const detail = [...element.children].filter(child => !child.classList.contains('mcal-sources')).map(child => child.innerText).join('\n');
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        const visible = []; let node;
        while ((node = walker.nextNode())) {
          const parent = node.parentElement;
          if (parent?.getClientRects().length && !parent.closest('[data-mcal-original]')) visible.push(node.textContent);
        }
        return { detail, visibleUI: visible.join(' ') };
      });
      assert.match(detail, lang === 'ko' ? scenario.ko : scenario.en);
      assert.doesNotMatch(detail, /krx_csat_unregistered_guard|cross_check_mismatch|online_cross_check_failure|special_expected|forced_unknown|registry|continuity|Publication notes|translation.*not.*available/i);
      if (lang === 'en') assert.doesNotMatch(visibleUI, /[가-힣]/);
      const paragraphs = await page.locator('.mcal-detail > p').allTextContents(); assert.equal(paragraphs.length, new Set(paragraphs).size, 'no repeated date explanations');
      const metadata = await page.locator('.mcal-metadata').innerText();
      assert.equal(await page.locator('.mcal-metadata time').count(), 1); assert.match(metadata, lang === 'ko' ? /마지막 업데이트:.*한국 시간/ : /Last updated.*KST/);
      assert.doesNotMatch(metadata, /\d{4}-\d\d-\d\dT|발행|세대|generation|checked/i);
      assert.equal(errors.length, 0, JSON.stringify(errors)); assert.equal(external.length, 0, JSON.stringify(external));
      await page.locator('.mcal-detail').scrollIntoViewIfNeeded(); await page.screenshot({ path: `${output}/${lang}-${scenario.name}.png` });
      checks.push({ lang, scenario: scenario.name, detail, metadata, pass: true }); console.log(`ok ${checks.length} - ${lang} ${scenario.name}`);
      await context.close();
    }
  }
  for (const lang of ['ko', 'en']) {
    const fallbackPhrase = lang === 'ko' ? /요청한 \d{4}년 일정은 공개 범위에 없어/ : /outside the published range/;
    {
      const context = await openFallbackContext({ width: 1920, height: 1030 });
      try {
        const page = await context.newPage(); page.on('pageerror', e => errors.push(String(e)));
        await page.goto(`${origin}/${lang}/tools/market-calendar/?venue=krx&year=2030&month=11&day=19`);
        await page.locator('.mcal-grid').waitFor();
        assert.equal((await page.locator('.mcal-grid caption').innerText()).trim(), 'KRX · 2027-11');
        const warnings = await page.locator('.mcal-warning[role="status"]').allTextContents();
        const notice = warnings.find(text => text.includes('2030') && text.includes('2027'));
        assert.ok(notice, `year=2030 fallback notice must mention 2030 and 2027: ${JSON.stringify(warnings)}`);
        if (lang === 'en') {
          assert.doesNotMatch(notice, /[가-힣]/);
          assert.doesNotMatch(await page.locator('.mcal-grid').innerText(), /[가-힣]/);
        }
        checks.push({ lang, scenario: 'fallback-2030', notice, pass: true }); console.log(`ok ${checks.length} - ${lang} fallback-2030`);

        await page.goto(`${origin}/${lang}/tools/market-calendar/?venue=krx&year=2026&month=11&day=19`);
        await page.locator('.mcal-grid').waitFor();
        assert.equal((await page.locator('.mcal-grid caption').innerText()).trim(), 'KRX · 2027-11');
        const tieWarnings = await page.locator('.mcal-warning[role="status"]').allTextContents();
        assert.ok(tieWarnings.some(text => text.includes('2026') && text.includes('2027')), `year=2026 tie fallback notice must mention 2026 and 2027: ${JSON.stringify(tieWarnings)}`);
        checks.push({ lang, scenario: 'fallback-2026-tie', pass: true }); console.log(`ok ${checks.length} - ${lang} fallback-2026-tie`);

        await page.goto(`${origin}/${lang}/tools/market-calendar/`);
        await page.locator('.mcal-grid').waitFor();
        const defaultWarnings = await page.locator('.mcal-warning[role="status"]').allTextContents();
        assert.equal(defaultWarnings.some(text => fallbackPhrase.test(text)), false, `default entry must not show fallback notice: ${JSON.stringify(defaultWarnings)}`);
        checks.push({ lang, scenario: 'fallback-default-none', pass: true }); console.log(`ok ${checks.length} - ${lang} fallback-default-none`);
        assert.equal(errors.length, 0, JSON.stringify(errors)); assert.equal(external.length, 0, JSON.stringify(external));
      } finally {
        await context.close();
      }
    }
    for (const { width, min, max } of [
      { width: 390, min: 8.8, max: 9.2 },
      { width: 360, min: 7.9, max: 8.1 },
      { width: 320, min: 7.9, max: 8.1 },
    ]) {
      const context = await openFallbackContext({ width, height: 900 });
      try {
        const page = await context.newPage(); page.on('pageerror', e => errors.push(String(e)));
        await page.goto(`${origin}/${lang}/tools/market-calendar/?venue=krx&year=2027&month=11&day=19`);
        await page.locator('.mcal-grid').waitFor();
        const metrics = await page.evaluate(() => {
          const spans = [...document.querySelectorAll('.mcal-day span')];
          const fontSize = parseFloat(getComputedStyle(spans[0]).fontSize);
          const horizontalOverflow = Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth);
          const labelOverflow = spans.reduce((max, span) => {
            const day = span.closest('.mcal-day');
            if (!day) return max;
            const spanRect = span.getBoundingClientRect();
            const dayRect = day.getBoundingClientRect();
            return Math.max(max, dayRect.left - spanRect.left, spanRect.right - dayRect.right);
          }, 0);
          return { fontSize, horizontalOverflow, labelOverflow };
        });
        assert.ok(metrics.fontSize >= min && metrics.fontSize <= max, `${lang} ${width}px label font-size ${metrics.fontSize} outside ${min}-${max}`);
        assert.equal(metrics.horizontalOverflow, 0, `${lang} ${width}px horizontal overflow`);
        assert.equal(metrics.labelOverflow, 0, `${lang} ${width}px label overflow outside cell`);
        checks.push({ lang, scenario: `mobile-${width}`, ...metrics, pass: true }); console.log(`ok ${checks.length} - ${lang} mobile-${width}`);
        assert.equal(errors.length, 0, JSON.stringify(errors)); assert.equal(external.length, 0, JSON.stringify(external));
      } finally {
        await context.close();
      }
    }
  }
} finally {
  await browser.close();
  await fs.writeFile(`${output}/publication-detail.json`, JSON.stringify({ checks, errors, external }, null, 2));
}
console.log(`1..${checks.length}\n# tests ${checks.length}\n# pass ${checks.length}\n# fail 0`);
