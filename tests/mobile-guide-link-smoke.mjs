import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { startRecoveryServer } from './recovery-server.mjs';

const output = path.resolve(process.env.GUIDE_MOBILE_SHOTS || 'scratch/mobile-guide-link');
const records = [];
let server, browser;
const widths = [390, 360, 320];
const payload = await fs.readFile(new URL('./fixtures/foliotrace/chart-snapshot-20261103.json', import.meta.url));
const snapshot = JSON.parse(payload);
const manifest = {
  schemaVersion: 1,
  datasetVersion: snapshot.datasetVersion,
  snapshotPath: `snapshots/${snapshot.datasetVersion}.json`,
  snapshotSha256: createHash('sha256').update(payload).digest('hex'),
};
const cases = [
  { tool: 'excel-cleaner', target: '#tool-guide-title' },
  { tool: 'folder-compare', target: '#tool-guide-title' },
  { tool: 'foliotrace', target: '#foliotrace-guide-h', state: 'ready' },
  { tool: 'foliotrace', target: '#foliotrace-guide-h', state: 'error' },
];

before(async () => {
  await fs.mkdir(output, { recursive: true });
  server = await startRecoveryServer({ root: process.env.GUIDE_DIST || 'dist', port: 0 });
  browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
});

after(async () => {
  await browser?.close();
  await server?.close();
  await fs.writeFile(path.join(output, 'results.json'), JSON.stringify(records, null, 2));
});

async function position(page, target) {
  return page.evaluate(target => {
    const rect = node => {
      const box = node?.getBoundingClientRect();
      return box && { top: box.top, bottom: box.bottom, left: box.left, right: box.right, width: box.width, height: box.height };
    };
    const intro = document.querySelector('[data-ui-component=tool-intro]');
    const summaryNode = intro?.querySelector(':scope > p');
    const link = [...document.querySelectorAll('[data-ui-component=tool-intro] a')].find(a => a.getAttribute('href') === target && a.getClientRects().length);
    const headers = [...document.querySelectorAll('.wl-topbar,.mobile-header,.app-topbar')].filter(e => e.getClientRects().length);
    return {
      link: rect(link),
      summary: rect(summaryNode),
      summaryVisible: Boolean(summaryNode?.getClientRects().length),
      heading: rect(document.querySelector(target)),
      headerBottom: Math.max(0, ...headers.map(e => e.getBoundingClientRect().bottom)),
      viewport: innerHeight,
      hash: location.hash,
      scrollY,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth,
    };
  }, target);
}

async function check(tool, target, state, width) {
  const context = await browser.newContext({ viewport: { width, height: 844 }, serviceWorkers: 'block' });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== server.url) return route.abort();
    if (url.pathname.endsWith('/data/foliotrace/v1/manifest.json')) {
      return state === 'error' ? route.abort() : route.fulfill({ json: manifest });
    }
    if (url.pathname.endsWith(`/data/foliotrace/v1/${manifest.snapshotPath}`)) return route.fulfill({ body: payload, contentType: 'application/json' });
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(45000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const id = `${tool}-${state || 'ready'}-${width}`;
  const record = { id, tool, state: state || 'ready', width };
  try {
    await page.goto(`${server.url}/ko/tools/${tool}/`, { waitUntil: 'domcontentloaded' });
    await page.locator('.ui-page-header').waitFor();
    if (tool === 'foliotrace') {
      await page.locator('#foliotrace-guide-h').waitFor();
      if (state === 'ready') await page.locator('[data-market=KOSPI] .foliotrace-result-count').waitFor();
      else await page.locator('[data-ui-component=foliotrace], [role=alert]').first().waitFor().catch(() => {});
    } else {
      await page.locator(target).waitFor({ state: 'attached' });
    }
    await page.evaluate(() => document.fonts.ready);
    const before = await position(page, target);
    record.before = before;
    assert.ok(before.link, 'the guide link is laid out');
    assert.ok(before.link.width > 0 && before.link.height > 0, 'the guide link is visible');
    assert.ok(before.link.top >= before.headerBottom - 1, 'the guide link is not under the fixed header');
    assert.equal(before.summaryVisible, false, 'the summary paragraph stays hidden on mobile');
    assert.equal(before.summary?.height || 0, 0, 'the hidden summary paragraph has no layout box');
    assert.ok(before.scrollWidth <= before.innerWidth + 1, 'no horizontal overflow');
    assert.ok(before.heading, 'the guide heading exists');
    if (width === 390) await page.screenshot({ path: path.join(output, `${id}-header.png`) });

    await page.locator('[data-ui-component=tool-intro] a').filter({ hasText: /사용 안내/ }).click();
    await page.waitForFunction(target => {
      const rect = document.querySelector(target)?.getBoundingClientRect();
      return rect !== undefined && rect.top >= 0 && rect.bottom <= innerHeight;
    }, target, { timeout: 6000 }).catch(() => {});
    await page.waitForFunction(() => {
      if (window.__guideLinkY === scrollY) window.__guideLinkStable = (window.__guideLinkStable || 0) + 1;
      else { window.__guideLinkY = scrollY; window.__guideLinkStable = 0; }
      return window.__guideLinkStable >= 5;
    }, null, { timeout: 6000 }).catch(() => {});
    const after = await position(page, target);
    record.after = after;
    assert.equal(after.hash, target);
    assert.ok(after.heading.top >= after.headerBottom - 1, `the guide heading is not hidden under the fixed header: ${after.heading.top} < ${after.headerBottom}`);
    assert.ok(after.heading.bottom <= after.viewport, `the guide heading is inside the viewport: ${after.heading.bottom} > ${after.viewport}`);
    await page.screenshot({ path: path.join(output, `${id}-guide.png`) });
    record.passed = true;
  } catch (error) {
    record.passed = false;
    record.error = error.message;
    throw error;
  } finally {
    record.errors = errors;
    records.push(record);
    await context.close();
  }
}

for (const { tool, target, state } of cases) {
  for (const width of widths) {
    test(`${tool} ${state || 'ready'} ${width}: guide link visible and scrolls to the guide`, { timeout: 120000 }, () => check(tool, target, state, width));
  }
}
