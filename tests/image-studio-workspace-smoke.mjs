import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test, { after, before } from 'node:test';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { startRecoveryServer } from './recovery-server.mjs';

let browser;
let server;
let imageBuffer;
let sensitiveImageBuffer;
const metrics = [];

function greyImage() {
  const png = new PNG({ width: 1200, height: 800 });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = 200;
    png.data[i + 1] = 200;
    png.data[i + 2] = 200;
    png.data[i + 3] = 255;
  }
  return png;
}

before(async () => {
  server = await startRecoveryServer({ root: 'dist', port: 0 });
  browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  imageBuffer = PNG.sync.write(greyImage());
  const sensitive = greyImage();
  for (let y = 350; y < 450; y++) {
    for (let x = 540; x < 660; x++) {
      const index = (y * sensitive.width + x) * 4;
      sensitive.data[index] = 255;
      sensitive.data[index + 1] = 0;
      sensitive.data[index + 2] = 0;
    }
  }
  sensitiveImageBuffer = PNG.sync.write(sensitive);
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
  await page.goto(`${server.url}/${options.lang ?? 'en'}/tools/image-studio/`, { waitUntil: 'domcontentloaded' });
  await page.locator('.asp-image-editor .lower-canvas').waitFor();
  await settle(page);
  return { context, page };
}

async function loadImage(page, name = 'fixture.png', buffer = imageBuffer) {
  await page.locator('[data-testid=library-image-editor] input[type=file]').first().setInputFiles({ name, mimeType: 'image/png', buffer });
  await page.waitForFunction(() => !document.querySelector('[data-testid=image-editor-add-to-batch]')?.disabled);
  await page.waitForFunction(() => document.querySelector('[data-testid=image-editor-workspace] .lower-canvas'));
  await settle(page);
}

function pixelBounds(png, background = 200, tolerance = 12) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const index = (y * png.width + x) * 4;
      if (Math.abs(png.data[index] - background) > tolerance || Math.abs(png.data[index + 1] - background) > tolerance || Math.abs(png.data[index + 2] - background) > tolerance) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  assert.ok(maxX >= minX && maxY >= minY, 'exported image must contain edited pixels');
  return [minX, minY, maxX, maxY];
}

function countSensitivePixels(png) {
  let count = 0;
  for (let i = 0; i < png.data.length; i += 4) {
    if (png.data[i] > 180 && png.data[i + 1] < 80 && png.data[i + 2] < 80) count++;
  }
  return count;
}

function assertBoundsClose(actual, expected, label, tolerance = 2) {
  assert.equal(actual.length, expected.length, label);
  for (let i = 0; i < actual.length; i++) {
    assert.ok(Math.abs(actual[i] - expected[i]) <= tolerance, `${label}: [${actual}] vs [${expected}] at ${i}`);
  }
}

async function downloadPng(page, trigger) {
  const pending = page.waitForEvent('download');
  await trigger();
  const download = await pending;
  const png = PNG.sync.read(await fs.readFile(await download.path()));
  await page.waitForTimeout(50);
  return png;
}

async function downloadButtonPng(page) {
  return downloadPng(page, () => page.locator('[data-testid=image-editor-export-action] button').click());
}

async function ctrlSPng(page) {
  return downloadPng(page, () => page.keyboard.press('Control+s'));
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

  await t.test('wide view toggle preserves edited pixels and saves on first attempt', async () => {
    const { context, page } = await openPage({ width: 1440, height: 900 });
    try {
      await loadImage(page);
      await page.waitForFunction(() => document.querySelector('.app-shell')?.classList.contains('wl-collapsed'));
      await settle(page);
      const editor = page.locator('[data-testid=library-image-editor]');
      await editor.locator('.asp-rail__slot > button').filter({ hasText: /^Redact$/ }).first().click();
      await editor.getByRole('button', { name: 'Solid', exact: true }).click();
      for (const [label, value] of [['Left', '80'], ['Top', '80'], ['Width', '150'], ['Height', '100']]) {
        await editor.getByRole('spinbutton', { name: label, exact: true }).fill(value);
      }
      await editor.getByRole('button', { name: 'Apply redaction', exact: true }).click();
      await settle(page);
      const bboxRedact = pixelBounds(await downloadButtonPng(page));

      await editor.locator('.asp-rail__slot > button').filter({ hasText: /^Draw$/ }).first().click();
      const canvasBox = await page.locator('.asp-workspace__canvas .upper-canvas').boundingBox();
      assert.ok(canvasBox, 'drawing canvas is visible');
      await page.mouse.move(canvasBox.x + canvasBox.width * 0.2, canvasBox.y + canvasBox.height * 0.15);
      await page.mouse.down();
      await page.mouse.move(canvasBox.x + canvasBox.width * 0.3, canvasBox.y + canvasBox.height * 0.25, { steps: 12 });
      await page.mouse.up();
      await settle(page);
      const bboxDrawn = pixelBounds(await downloadButtonPng(page));
      assert.notDeepEqual(bboxDrawn, bboxRedact, 'draw stroke changes exported bounds');

      await editor.locator('.asp-rail__slot > button').filter({ hasText: /^Text$/ }).first().click();
      await editor.locator('#asp-text-input').fill('Wide view text');
      await editor.locator('.asp-text-add .asp-btn-accent').click();
      await settle(page);
      const bboxFull = pixelBounds(await downloadButtonPng(page));
      assert.notDeepEqual(bboxFull, bboxDrawn, 'text changes exported bounds');

      const toggle = page.locator('[data-testid=image-editor-wide-toggle]');
      assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
      await toggle.click();
      await page.waitForFunction(() => !document.querySelector('.app-shell')?.classList.contains('wl-collapsed'));
      await settle(page);
      await page.waitForTimeout(100);
      const bboxToggled = pixelBounds(await ctrlSPng(page));
      assertBoundsClose(bboxToggled, bboxFull, 'first Ctrl+S after wide toggle');

      await editor.locator('.asp-topbar button[aria-label="Undo"]').click();
      await page.waitForFunction(() => !document.querySelector('.asp-topbar button[aria-label="Redo"]')?.disabled);
      await settle(page);
      const bboxUndo = pixelBounds(await downloadButtonPng(page));
      assertBoundsClose(bboxUndo, bboxDrawn, 'undo keeps earlier edit coordinates');
      assert.notDeepEqual(bboxUndo, bboxFull, 'undo removes the last edit');

      await editor.locator('.asp-topbar button[aria-label="Redo"]').click();
      await page.waitForFunction(() => !document.querySelector('.asp-topbar button[aria-label="Undo"]')?.disabled);
      await settle(page);
      const bboxRedo = pixelBounds(await downloadButtonPng(page));
      assertBoundsClose(bboxRedo, bboxFull, 'redo restores edit coordinates');

      await page.setViewportSize({ width: 1280, height: 800 });
      await settle(page);
      await page.waitForTimeout(100);
      await page.setViewportSize({ width: 1440, height: 900 });
      await settle(page);
      await page.waitForTimeout(100);
      const bboxResize = pixelBounds(await downloadButtonPng(page));
      assertBoundsClose(bboxResize, bboxFull, 'window resize keeps edit coordinates');

      await toggle.click();
      await settle(page);
      await toggle.click();
      await settle(page);
      await page.waitForTimeout(100);
      const bboxToggleDownload = pixelBounds(await downloadButtonPng(page));
      assertBoundsClose(bboxToggleDownload, bboxFull, 'first download click after wide toggle');
    } finally {
      await context.close();
    }
  });

  await t.test('inner solid redaction survives wide view toggle, text edit and undo-redo-undo', async () => {
    const { context, page } = await openPage({ width: 1440, height: 900 });
    try {
      await loadImage(page, 'sensitive.png', sensitiveImageBuffer);
      await page.waitForFunction(() => document.querySelector('.app-shell')?.classList.contains('wl-collapsed'));
      await settle(page);
      const editor = page.locator('[data-testid=library-image-editor]');
      await editor.locator('.asp-rail__slot > button').filter({ hasText: /^Redact$/ }).first().click();
      await editor.getByRole('button', { name: 'Solid', exact: true }).click();
      const canvasSize = await page.locator('.asp-workspace__canvas .lower-canvas').evaluate(el => ({ width: el.width, height: el.height }));
      const region = {
        Left: Math.round(canvasSize.width / 2 - 90),
        Top: Math.round(canvasSize.height / 2 - 70),
        Width: 180,
        Height: 140,
      };
      for (const [label, value] of Object.entries(region)) {
        await editor.getByRole('spinbutton', { name: label, exact: true }).fill(String(value));
      }
      await editor.getByRole('button', { name: 'Apply redaction', exact: true }).click();
      await settle(page);
      const appliedPng = await downloadButtonPng(page);
      const bboxApplied = pixelBounds(appliedPng);
      assert.ok(bboxApplied[0] > 10 && bboxApplied[1] > 10 && bboxApplied[2] < 1189 && bboxApplied[3] < 789, `redaction sits inside the image: ${bboxApplied}`);
      assert.equal(countSensitivePixels(appliedPng), 0, 'applied solid redaction hides every sensitive pixel');

      const toggle = page.locator('[data-testid=image-editor-wide-toggle]');
      assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
      await toggle.click();
      await page.waitForFunction(() => !document.querySelector('.app-shell')?.classList.contains('wl-collapsed'));
      await settle(page);
      await page.waitForTimeout(100);

      await editor.locator('.asp-rail__slot > button').filter({ hasText: /^Text$/ }).first().click();
      await editor.locator('#asp-text-input').fill('Undo redo text');
      await editor.locator('.asp-text-add .asp-btn-accent').click();
      await settle(page);

      await editor.locator('.asp-topbar button[aria-label="Undo"]').click();
      await page.waitForFunction(() => !document.querySelector('.asp-topbar button[aria-label="Redo"]')?.disabled);
      await settle(page);
      await editor.locator('.asp-topbar button[aria-label="Redo"]').click();
      await page.waitForFunction(() => !document.querySelector('.asp-topbar button[aria-label="Undo"]')?.disabled);
      await settle(page);
      await editor.locator('.asp-topbar button[aria-label="Undo"]').click();
      await page.waitForFunction(() => !document.querySelector('.asp-topbar button[aria-label="Redo"]')?.disabled);
      await settle(page);

      const finalPng = await downloadButtonPng(page);
      const bboxFinal = pixelBounds(finalPng);
      assertBoundsClose(bboxFinal, bboxApplied, 'undo-redo-undo keeps redaction coordinates', 2);
      assert.equal(countSensitivePixels(finalPng), 0, 'undo-redo-undo exposes zero hidden sensitive pixels');
    } finally {
      await context.close();
    }
  });

  await t.test('wide view toggle keeps an active crop frame inside the source image', async () => {
    const { context, page } = await openPage({ width: 1440, height: 900 });
    try {
      await loadImage(page);
      await page.waitForFunction(() => document.querySelector('.app-shell')?.classList.contains('wl-collapsed'));
      await settle(page);
      const editor = page.locator('[data-testid=library-image-editor]');
      await editor.locator('.asp-rail__slot > button').filter({ hasText: /^Crop & rotate$/ }).first().click();
      await page.locator('[data-testid=image-editor-wide-toggle]').click();
      await page.waitForFunction(() => !document.querySelector('.app-shell')?.classList.contains('wl-collapsed'));
      await settle(page);
      await page.waitForTimeout(100);
      await editor.getByRole('button', { name: 'Apply crop', exact: true }).click();
      await settle(page);
      const png = await downloadButtonPng(page);
      assert.ok(png.width > 0 && png.height > 0 && png.width <= 1200 && png.height <= 800, `crop result ${png.width}x${png.height} must fit inside 1200x800`);
      let transparent = 0;
      for (let i = 3; i < png.data.length; i += 4) if (png.data[i] === 0) transparent++;
      assert.equal(transparent, 0, 'crop result has no transparent padding');
    } finally {
      await context.close();
    }
  });

  await t.test('persisted collapsed sidebar opens on the first toggle click', async () => {
    const { context, page } = await openPage({ width: 1440, height: 900 }, { collapsed: true });
    try {
      await loadImage(page);
      assert.equal(await page.evaluate(() => localStorage.getItem('worklazy:sidebar-collapsed')), '1');
      assert.equal(await page.evaluate(() => document.querySelector('.app-shell').classList.contains('wl-collapsed')), true);
      await page.locator('.wl-topbar button[aria-expanded]').first().click();
      await page.waitForFunction(() => localStorage.getItem('worklazy:sidebar-collapsed') === '0');
      await page.waitForFunction(() => !document.querySelector('.app-shell')?.classList.contains('wl-collapsed'));
      await settle(page);
      await loadImage(page, 'second.png');
      await settle(page);
      assert.equal(await page.evaluate(() => document.querySelector('.app-shell').classList.contains('wl-collapsed')), false, 'second file keeps the opened sidebar');
      assert.equal(await page.evaluate(() => localStorage.getItem('worklazy:sidebar-collapsed')), '0');
    } finally {
      await context.close();
    }
  });

  await t.test('redaction hint shows the full localized advice at every viewport', async () => {
    const expected = {
      en: 'Blur and pixelation do not guarantee irreversible concealment. Use solid redaction for sensitive information.',
      ko: '흐림·모자이크는 복원 불가를 보장하지 않습니다. 민감정보에는 단색 가리기를 권장합니다.',
    };
    for (const lang of ['ko', 'en']) {
      for (const [width, height] of [[1280, 720], [1366, 768], [1440, 900], [1920, 1080], [390, 844]]) {
        const mobile = width <= 820;
        const { context, page } = await openPage({ width, height }, { mobile, lang });
        try {
          await loadImage(page);
          if (!mobile) await page.waitForFunction(() => document.querySelector('.app-shell')?.classList.contains('wl-collapsed'));
          await settle(page);
          const metrics = await page.evaluate(() => {
            const hint = document.querySelector('[data-testid=image-editor-redaction-hint]');
            const text = hint?.querySelector('.leading-relaxed');
            if (!hint || !text) return null;
            const style = getComputedStyle(text);
            const rect = text.getBoundingClientRect();
            return {
              textOverflow: style.textOverflow,
              text: text.innerText,
              scrollWidth: text.scrollWidth,
              clientWidth: text.clientWidth,
              scrollHeight: text.scrollHeight,
              clientHeight: text.clientHeight,
              visible: style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) !== 0 && rect.width > 0 && rect.height > 0,
              rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
              innerWidth,
              innerHeight,
            };
          });
          const label = `${lang} ${width}x${height}`;
          assert.ok(metrics, `redaction hint exists at ${label}`);
          assert.equal(metrics.visible, true, `redaction hint visible at ${label}`);
          assert.notEqual(metrics.textOverflow, 'ellipsis', `no ellipsis at ${label}`);
          assert.ok(metrics.scrollWidth <= metrics.clientWidth + 1, `hint width fits at ${label}: ${metrics.scrollWidth}/${metrics.clientWidth}`);
          assert.ok(metrics.scrollHeight <= metrics.clientHeight + 1, `hint height fits at ${label}: ${metrics.scrollHeight}/${metrics.clientHeight}`);
          assert.ok(metrics.text.includes(expected[lang]), `full localized hint rendered at ${label}: ${metrics.text}`);
          assert.ok(metrics.rect.left >= -1 && metrics.rect.right <= metrics.innerWidth + 1 && metrics.rect.top >= -1 && metrics.rect.bottom <= metrics.innerHeight + 1, `hint stays within viewport at ${label}: ${JSON.stringify(metrics.rect)}`);
        } finally {
          await context.close();
        }
      }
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

      await page.keyboard.press('Control+k');
      await page.locator('.topbar-search-popup').waitFor();
      await page.keyboard.press('Control+s');
      await page.waitForTimeout(400);
      assert.equal(downloads.length, 0, 'Ctrl+S must not download while the tool search popup is open');
      await page.keyboard.press('Escape');
      await page.locator('.topbar-search-popup').waitFor({ state: 'hidden' });

      await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, repeat: true, bubbles: true })));
      await page.waitForTimeout(400);
      assert.equal(downloads.length, 0, 'repeated Ctrl+S keydown must not download');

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
