import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test, { after, before } from 'node:test';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { startRecoveryServer } from './recovery-server.mjs';

let browser;
let server;
let imageBuffer;
const metrics = [];

before(async () => {
  server = await startRecoveryServer({ root: 'dist', port: 0 });
  browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const png = new PNG({ width: 960, height: 640 });
  png.data.fill(210);
  imageBuffer = PNG.sync.write(png);
});

after(async () => {
  await browser?.close();
  await server?.close();
  console.log(JSON.stringify(metrics, null, 2));
});

async function settle(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

async function openPage(viewport, options = {}) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: options.mobile ? 2 : 1,
    isMobile: Boolean(options.mobile),
    hasTouch: Boolean(options.mobile),
    serviceWorkers: 'block',
    colorScheme: 'light',
    reducedMotion: 'reduce',
  });
  if (options.collapsed) {
    await context.addInitScript(() => { localStorage.setItem('worklazy:sidebar-collapsed', '1'); });
  }
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== server.url && !/^(data:|blob:)/.test(url.protocol)) return route.abort();
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  await page.goto(`${server.url}/en/tools/image-studio/`, { waitUntil: 'domcontentloaded' });
  await page.locator('.asp-image-editor .lower-canvas').waitFor();
  await settle(page);
  return { context, page };
}

async function loadImage(page, name = 'fixture.png') {
  await page.locator('[data-testid=library-image-editor] input[type=file]').first().setInputFiles({ name, mimeType: 'image/png', buffer: imageBuffer });
  await page.waitForFunction(() => !document.querySelector('[data-testid=image-editor-add-to-batch]')?.disabled);
  await page.waitForFunction(() => document.querySelector('[data-testid=image-editor-workspace] .lower-canvas'));
  await settle(page);
}

async function measure(page) {
  await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
  await settle(page);
  return page.evaluate(() => {
    const rect = selector => {
      const node = document.querySelector(selector);
      if (!node) return null;
      const r = node.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const canvas = rect('.asp-workspace__canvas .lower-canvas');
    const panel = rect('.asp-workspace__panel');
    const exportButton = rect('[data-testid="image-editor-export-action"] button');
    const layerList = document.querySelector('.asp-layer-list');
    const sendActions = document.querySelector('[data-testid="image-editor-send-actions"]');
    const exportAction = document.querySelector('[data-testid="image-editor-export-action"]');
    return {
      scrollY,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth,
      canvas,
      canvasArea: canvas ? Math.round(canvas.width * canvas.height) : 0,
      panelWidth: panel ? Math.round(panel.width * 10) / 10 : null,
      exportButton,
      layerListDisplay: layerList ? getComputedStyle(layerList).display : null,
      sendPosition: sendActions ? getComputedStyle(sendActions).position : null,
      exportPosition: exportAction ? getComputedStyle(exportAction).position : null,
      collapsed: document.querySelector('.app-shell')?.classList.contains('wl-collapsed') ?? false,
      persisted: document.querySelector('.app-shell')?.getAttribute('data-sidebar-persisted-collapsed'),
      transient: document.querySelector('.app-shell')?.getAttribute('data-sidebar-transient'),
      sidebarStored: localStorage.getItem('worklazy:sidebar-collapsed'),
    };
  });
}

test('image studio workspace expansion', async t => {
  await t.test('four viewport canvas measurements and layout contract', async () => {
    const baselines = {
      1440: { minArea: 543312, factor: 1.5 },
      1920: { minArea: 1003968, factor: 1.5 },
      1280: { minArea: 317364, factor: 1.15 },
    };
    for (const [width, height] of [[1440, 900], [1920, 1080], [1280, 720], [390, 844]]) {
      const mobile = width <= 820;
      const { context, page } = await openPage({ width, height }, { mobile });
      try {
        assert.equal(await page.evaluate(() => localStorage.getItem('worklazy:sidebar-collapsed')), null);
        await loadImage(page);
        if (!mobile) {
          await page.waitForFunction(() => document.querySelector('.app-shell')?.classList.contains('wl-collapsed'));
          await settle(page);
        }
        const m = await measure(page);
        const row = {
          viewport: `${width}x${height}`,
          canvasSize: m.canvas ? `${Math.round(m.canvas.width)}x${Math.round(m.canvas.height)}` : null,
          canvasArea: m.canvasArea,
          canvasRect: m.canvas,
          exportButton: m.exportButton,
          panelWidth: m.panelWidth,
          scrollY: m.scrollY,
          scrollWidth: m.scrollWidth,
          innerWidth: m.innerWidth,
        };
        if (!mobile) {
          const baseline = baselines[width];
          assert.ok(m.canvasArea >= baseline.minArea, `${width}x${height} canvas area ${m.canvasArea} >= ${baseline.minArea}`);
          row.baselineRatio = Math.round(m.canvasArea / (baseline.minArea / baseline.factor) * 1000) / 1000;
          assert.ok(m.canvas.top >= 70 && m.canvas.bottom <= height, `${width}x${height} canvas fully visible: ${JSON.stringify(m.canvas)}`);
          assert.ok(m.panelWidth >= 248 && m.panelWidth <= 264, `${width}x${height} panel width ${m.panelWidth}`);
          assert.equal(m.layerListDisplay !== 'none' && m.layerListDisplay !== null, true);
          assert.notEqual(m.sendPosition, 'fixed');
          assert.notEqual(m.exportPosition, 'fixed');
          if (width !== 1280) {
            assert.ok(m.exportButton.bottom <= height, `${width}x${height} download button visible: ${JSON.stringify(m.exportButton)}`);
          }
        } else {
          assert.ok(m.canvas.top >= 0 && m.canvas.bottom <= height, `mobile canvas visible at scrollY 0: ${JSON.stringify(m.canvas)}`);
          assert.ok(m.scrollWidth <= m.innerWidth, `mobile horizontal overflow: ${m.scrollWidth} <= ${m.innerWidth}`);
          const overlap = await page.evaluate(() => {
            const r = document.querySelector('.asp-workspace__rail')?.getBoundingClientRect();
            const tabs = document.querySelector('.bottom-tabs')?.getBoundingClientRect();
            const actions = document.querySelector('.image-editor-action-row')?.getBoundingClientRect();
            const overlapArea = (a, b) => !a || !b ? 0 : Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
            return { tabs: overlapArea(r, tabs), actions: overlapArea(r, actions) };
          });
          row.overlap = overlap;
          assert.equal(overlap.tabs, 0, 'rail must not overlap bottom tabs');
          assert.equal(overlap.actions, 0, 'rail must not overlap the bottom action bar');
        }
        metrics.push(row);
      } finally {
        await context.close();
      }
    }
  });

  await t.test('compact image controls expose redaction hint and background controls without popovers', async () => {
    const { context, page } = await openPage({ width: 1440, height: 900 });
    try {
      await loadImage(page);
      const hint = page.locator('[data-testid=image-editor-redaction-hint]');
      assert.equal(await hint.isVisible(), true);
      assert.ok((await hint.innerText()).length > 0);
      const controls = page.locator('[data-testid=image-background-controls]');
      assert.equal(await controls.isVisible(), true);
      assert.equal(await controls.locator('select').isVisible(), true);
      assert.equal(await page.locator('dialog[open]').count(), 0);
      assert.equal(await page.locator('.asp-workspace__panel').isVisible(), true);
      assert.equal(await page.locator('.asp-layer-list').isVisible(), true);
      const widths = await page.evaluate(() => ({
        panel: document.querySelector('.asp-workspace__panel').getBoundingClientRect().width,
        rail: document.querySelector('.asp-workspace__rail').getBoundingClientRect().width,
      }));
      assert.ok(widths.panel >= 248 && widths.panel <= 264, `panel width ${widths.panel}`);
      assert.ok(widths.rail >= 76 && widths.rail <= 92, `rail width ${widths.rail}`);
    } finally {
      await context.close();
    }
  });

  await t.test('session transient wide view follows file lifecycle without touching localStorage', async () => {
    const { context, page } = await openPage({ width: 1440, height: 900 });
    try {
      const stored = () => page.evaluate(() => localStorage.getItem('worklazy:sidebar-collapsed'));
      const collapsed = () => page.evaluate(() => document.querySelector('.app-shell').classList.contains('wl-collapsed'));
      assert.equal(await stored(), null);
      await loadImage(page);
      await page.waitForFunction(() => document.querySelector('.app-shell')?.classList.contains('wl-collapsed'));
      assert.equal(await stored(), null);
      const toggle = page.locator('[data-testid=image-editor-wide-toggle]');
      assert.equal(await toggle.isVisible(), true);
      assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
      await toggle.click();
      await page.waitForFunction(() => !document.querySelector('.app-shell')?.classList.contains('wl-collapsed'));
      assert.equal(await stored(), null);
      assert.equal(await toggle.getAttribute('aria-pressed'), 'false');

      await loadImage(page, 'second.png');
      await settle(page);
      assert.equal(await collapsed(), false, 'second file load must not auto-collapse after manual off');
      assert.equal(await stored(), null);

      await toggle.click();
      await page.waitForFunction(() => document.querySelector('.app-shell')?.classList.contains('wl-collapsed'));
      await page.locator('.wl-topbar button[aria-expanded]').first().click();
      await page.waitForFunction(() => !document.querySelector('.app-shell')?.classList.contains('wl-collapsed'));
      assert.equal(await stored(), null);
      await loadImage(page, 'third.png');
      await settle(page);
      assert.equal(await collapsed(), false, 'topbar dismissal keeps manual off for this session');
      assert.equal(await stored(), null);

      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.locator('.asp-image-editor .lower-canvas').waitFor();
      await settle(page);
      await loadImage(page, 'close.png');
      await page.waitForFunction(() => document.querySelector('.app-shell')?.classList.contains('wl-collapsed'));
      await page.locator('[data-testid=image-editor-close-file]').click();
      await page.waitForFunction(() => !document.querySelector('.app-shell')?.classList.contains('wl-collapsed'));
      assert.equal(await stored(), null);
      assert.equal(await page.evaluate(() => document.querySelector('[data-tool-page="image-studio"]')?.getAttribute('data-editor-loaded')), null);

      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.locator('.asp-image-editor .lower-canvas').waitFor();
      await settle(page);
      await loadImage(page, 'tab.png');
      await page.waitForFunction(() => document.querySelector('.app-shell')?.classList.contains('wl-collapsed'));
      await page.locator('[data-testid=image-studio-tabs] button').nth(1).click();
      await page.waitForFunction(() => !document.querySelector('.app-shell')?.classList.contains('wl-collapsed'));
      assert.equal(await stored(), null);

      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.locator('.asp-image-editor .lower-canvas').waitFor();
      await settle(page);
      await loadImage(page, 'route.png');
      await page.waitForFunction(() => document.querySelector('.app-shell')?.classList.contains('wl-collapsed'));
      const navigated = await page.evaluate(() => {
        const link = document.querySelector('a[href="/en/tools/"], a[href="/en/"]');
        if (!link) return false;
        link.click();
        return true;
      });
      assert.equal(navigated, true);
      const leave = page.locator('[data-testid=unsaved-leave]');
      if (await leave.count()) await leave.click();
      await page.waitForFunction(() => location.pathname !== '/en/tools/image-studio/');
      await page.waitForFunction(() => !document.querySelector('.app-shell')?.classList.contains('wl-collapsed'));
      assert.equal(await stored(), null);
    } finally {
      await context.close();
    }
  });

  await t.test('persisted collapsed sidebar hides wide toggle and is preserved', async () => {
    const { context, page } = await openPage({ width: 1440, height: 900 }, { collapsed: true });
    try {
      await loadImage(page);
      await page.waitForFunction(() => document.querySelector('.app-shell')?.getAttribute('data-sidebar-persisted-collapsed') === 'true');
      assert.equal(await page.locator('[data-testid=image-editor-wide-toggle]').count(), 0);
      assert.equal(await page.evaluate(() => localStorage.getItem('worklazy:sidebar-collapsed')), '1');
      await page.locator('[data-testid=image-studio-tabs] button').nth(1).click();
      await settle(page);
      assert.equal(await page.locator('[data-testid=image-editor-wide-toggle]').count(), 0);
      assert.equal(await page.evaluate(() => localStorage.getItem('worklazy:sidebar-collapsed')), '1');
      const navigated = await page.evaluate(() => {
        const link = document.querySelector('a[href="/en/tools/"], a[href="/en/"]');
        if (!link) return false;
        link.click();
        return true;
      });
      assert.equal(navigated, true);
      const leave = page.locator('[data-testid=unsaved-leave]');
      if (await leave.count()) await leave.click();
      await page.waitForFunction(() => location.pathname !== '/en/tools/image-studio/');
      assert.equal(await page.evaluate(() => localStorage.getItem('worklazy:sidebar-collapsed')), '1');
      assert.equal(await page.evaluate(() => document.querySelector('.app-shell')?.classList.contains('wl-collapsed')), true);
    } finally {
      await context.close();
    }
  });

  await t.test('Ctrl+S downloads only from an active loaded editor', async () => {
    const { context, page } = await openPage({ width: 1280, height: 900 });
    try {
      let downloads = [];
      page.on('download', download => downloads.push(download));
      await page.keyboard.press('Control+s');
      await page.waitForTimeout(400);
      assert.equal(downloads.length, 0, 'unloaded editor must not download');

      await loadImage(page);
      const pending = page.waitForEvent('download');
      await page.keyboard.press('Control+s');
      const download = await pending;
      const stat = await fs.stat(await download.path());
      assert.ok(stat.size > 0, 'Ctrl+S download has bytes');
      assert.match(download.suggestedFilename(), /-edited\.png$/);
      downloads = [];

      await page.locator('[data-testid=image-studio-tabs] button').nth(1).click();
      await settle(page);
      await page.keyboard.press('Control+s');
      await page.waitForTimeout(400);
      assert.equal(downloads.length, 0, 'batch tab must not trigger editor download');
    } finally {
      await context.close();
    }
  });
});
