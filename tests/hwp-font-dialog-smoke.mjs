// Real built site + pinned rhwp Studio: user-input dialogs must scroll/focus the
// editor, show a waiting host state, and finish opening after the user responds.
// Uses only a synthetic HWPX generated from the public converter fixture.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';
import JSZip from 'jszip';
import { createTempOutputDir } from './helpers/temp-output.mjs';

const root = path.resolve('dist');
const outputDir = createTempOutputDir({ prefix: 'worklazy-hwp-font-dialog-' });
const output = outputDir.path;
let server;
let browser;
let base;
const results = [];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
};

async function syntheticHwpx() {
  const source = await fs.readFile(new URL('./fixtures/document-converters/sample.hwpx', import.meta.url));
  const archive = await JSZip.loadAsync(source);
  const headerFile = archive.file('Contents/header.xml');
  assert.ok(headerFile, 'sample.hwpx must contain Contents/header.xml');
  const header = await headerFile.async('string');
  const fontfaces = '<hh:fontfaces itemCnt="1"><hh:fontface lang="HANGUL" fontCnt="1"><hh:font id="0" face="WorklazyCustomFont" type="TTF" isEmbedded="0"/></hh:fontface></hh:fontfaces>';
  assert.ok(header.includes('<hh:refList></hh:refList>'), 'sample.hwpx must have an empty refList');
  archive.file('Contents/header.xml', header.replace('<hh:refList></hh:refList>', `<hh:refList>${fontfaces}</hh:refList>`));
  return archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function startServer() {
  const instance = http.createServer(async (request, response) => {
    try {
      const requestUrl = new URL(request.url || '/', 'http://127.0.0.1');
      let pathname = decodeURIComponent(requestUrl.pathname);
      if (pathname.endsWith('/')) pathname += 'index.html';
      const filePath = path.resolve(root, `.${pathname}`);
      if (!filePath.startsWith(root + path.sep) && filePath !== root) {
        response.writeHead(403).end();
        return;
      }
      const data = await fs.readFile(filePath);
      response.writeHead(200, { 'content-type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream' });
      response.end(data);
    } catch {
      response.writeHead(404).end('not found');
    }
  });
  return new Promise((resolve, reject) => {
    instance.once('error', reject);
    instance.listen(0, '127.0.0.1', () => resolve(instance));
  });
}

async function newContext(options = {}) {
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, serviceWorkers: 'block', ...options });
  await context.addInitScript(() => {
    window.__wlScrollCalls = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function scrollIntoView(options) {
      window.__wlScrollCalls.push(options ?? null);
      return original.apply(this, arguments);
    };
  });
  return context;
}

async function openEditor(page, language) {
  await page.goto(`${base}/${language}/tools/hwp-editor/`);
  await page.locator('[data-testid=hwp-editor-shell] iframe').waitFor();
  await page.locator('[data-tool-page=hwp-editor] input[type=file]').first().waitFor();
}

async function selectDocument(page, buffer, name) {
  await page.locator('[data-tool-page=hwp-editor] input[type=file]').first().setInputFiles({
    name, mimeType: 'application/vnd.hancom.hwpx', buffer,
  });
}

async function studioFrame(page) {
  const element = await page.$('[data-testid=hwp-editor-shell] iframe');
  assert.ok(element, 'editor iframe must exist');
  const frame = await element.contentFrame();
  assert.ok(frame, 'editor iframe must expose its content frame');
  return frame;
}

async function waitForFontDialog(page) {
  const frame = await studioFrame(page);
  await frame.locator('.modal-overlay .dialog-wrap').waitFor({ timeout: 60_000 });
  await page.locator('.ui-operation-progress.ui-status-waiting').waitFor({ timeout: 60_000 });
  return frame;
}

function assertWaitingProgress(page, language) {
  return (async () => {
    const progress = page.locator('[data-ui-component="operation-progress"]');
    const label = language === 'en' ? 'Waiting for input' : '입력 대기 중';
    assert.ok((await progress.textContent()).includes(label), 'host progress shows the waiting state label');
    const message = language === 'en'
      ? 'Waiting for font confirmation'
      : '글꼴 확인을 기다리는 중';
    assert.ok((await progress.textContent()).includes(message), 'host progress shows the font-wait message');
    assert.equal(await progress.locator('svg.animate-spin').count(), 0, 'waiting state must not spin');
  })();
}

async function assertDialogVisible(page, frame) {
  await page.waitForFunction(() => {
    const iframe = document.querySelector('[data-testid=hwp-editor-shell] iframe');
    if (!iframe) return false;
    const rect = iframe.getBoundingClientRect();
    if (!(rect.top < window.innerHeight && rect.bottom > 0)) return false;
    const dialog = iframe.contentDocument?.querySelector('.modal-overlay .dialog-wrap');
    if (!dialog) return false;
    const dialogRect = dialog.getBoundingClientRect();
    const center = rect.top + dialogRect.top + dialogRect.height / 2;
    return center > 0 && center < window.innerHeight;
  }, null, { timeout: 15_000 });
  const geometry = await page.evaluate(() => {
    const iframe = document.querySelector('[data-testid=hwp-editor-shell] iframe');
    const rect = iframe.getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom, height: window.innerHeight };
  });
  assert.ok(geometry.top < geometry.height && geometry.bottom > 0, 'editor frame must be inside the viewport');
  const dialog = await frame.locator('.modal-overlay .dialog-wrap').evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom, center: rect.top + rect.height / 2, viewport: window.innerHeight };
  });
  const centerOnPage = geometry.top + dialog.center;
  assert.ok(centerOnPage > 0 && centerOnPage < geometry.height, 'dialog center must be inside the viewport');
  assert.ok(dialog.top >= 0 && dialog.bottom <= dialog.viewport, 'dialog must fit inside the editor viewport');
}

async function assertFocusInsideDialog(page, frame) {
  await page.waitForFunction(() => {
    const iframe = document.querySelector('[data-testid=hwp-editor-shell] iframe');
    return document.activeElement === iframe;
  }, null, { timeout: 10_000 });
  const focused = await frame.evaluate(() => {
    const active = document.activeElement;
    return Boolean(active && active.closest('.modal-overlay .dialog-wrap'));
  });
  assert.ok(focused, 'keyboard focus must land on a control inside the open dialog');
}

async function clickSubstitute(page, frame, language) {
  await frame.getByRole('button', { name: language === 'en' ? 'View with substitute fonts' : '대체 글꼴로 보기' }).click();
  await page.getByTestId('hwp-focus-toolbar').waitFor({ timeout: 120_000 });
  await frame.locator('.document-page-canvas').first().waitFor({ timeout: 120_000 });
}

before(async () => {
  await fs.mkdir(output, { recursive: true });
  server = await startServer();
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
});

after(async () => {
  await browser?.close();
  await new Promise((resolve) => server?.close(resolve));
  await fs.writeFile(path.join(output, 'results.json'), JSON.stringify(results, null, 2));
  await outputDir.cleanup();
});

for (const language of ['ko', 'en']) {
  test(`${language} desktop: font dialog scrolls, focuses, and shows waiting progress`, async () => {
    const context = await newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(120_000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    try {
      await openEditor(page, language);
      assert.equal(await page.evaluate(() => window.scrollY), 0);
      const buffer = await syntheticHwpx();
      await selectDocument(page, buffer, `synthetic-font-${language}.hwpx`);
      const frame = await waitForFontDialog(page);
      await assertWaitingProgress(page, language);
      await assertDialogVisible(page, frame);
      await assertFocusInsideDialog(page, frame);
      const scrollCalls = await page.evaluate(() => window.__wlScrollCalls.filter(Boolean));
      assert.ok(scrollCalls.some((options) => options.behavior === 'smooth' && options.block === 'center'), 'default motion uses a smooth centered scroll');
      await clickSubstitute(page, frame, language);
      assert.deepEqual(errors, []);
      results.push({ scope: `${language}-desktop`, scrollY: await page.evaluate(() => window.scrollY), scrollCalls });
    } finally {
      await context.close();
    }
  });
}

test('desktop: already-visible editor is not scrolled again', async () => {
  const context = await newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  try {
    await openEditor(page, 'ko');
    const buffer = await syntheticHwpx();
    // Open once so the editor fills the screen (the real "already viewing" state),
    // then select another document from the editor toolbar without leaving it.
    await selectDocument(page, buffer, 'synthetic-visible.hwpx');
    const firstFrame = await waitForFontDialog(page);
    await clickSubstitute(page, firstFrame, 'ko');
    await page.waitForFunction(() => {
      const shell = document.querySelector('[data-testid=hwp-editor-shell]');
      return document.querySelector('.app-shell')?.classList.contains('editor-mode') && shell.getBoundingClientRect().top < 100;
    }, null, { timeout: 10_000 });
    const before = await page.evaluate(() => window.scrollY);
    const shellBefore = await page.evaluate(() => document.querySelector('[data-testid=hwp-editor-shell]').getBoundingClientRect().top);
    const callsBefore = await page.evaluate(() => window.__wlScrollCalls.length);
    await page.locator('[data-testid=hwp-focus-open]').setInputFiles({
      name: 'synthetic-visible-again.hwpx', mimeType: 'application/vnd.hancom.hwpx', buffer,
    });
    const frame = await studioFrame(page);
    await frame.locator('.modal-overlay .dialog-wrap').waitFor({ timeout: 60_000 });
    await page.waitForTimeout(500);
    const afterScroll = await page.evaluate(() => window.scrollY);
    const shellAfter = await page.evaluate(() => document.querySelector('[data-testid=hwp-editor-shell]').getBoundingClientRect().top);
    const newCalls = await page.evaluate((count) => window.__wlScrollCalls.filter(Boolean).slice(count), callsBefore);
    assert.ok(Math.abs(afterScroll - before) <= 2, `editor must not move when already visible (before=${before}, after=${afterScroll}, calls=${JSON.stringify(newCalls)})`);
    assert.ok(Math.abs(shellAfter - shellBefore) <= 2, 'editor frame stays at the same viewport position');
    assert.equal(newCalls.length, 0, 'no automatic scroll is requested when already comfortable');
    await clickSubstitute(page, frame, 'ko');
    results.push({ scope: 'already-visible', before, after: afterScroll, shellBefore, shellAfter });
  } finally {
    await context.close();
  }
});

test('desktop: reduced motion uses instant scrolling', async () => {
  const context = await newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  try {
    await openEditor(page, 'ko');
    const buffer = await syntheticHwpx();
    await selectDocument(page, buffer, 'synthetic-reduced.hwpx');
    const frame = await waitForFontDialog(page);
    const scrollCalls = await page.evaluate(() => window.__wlScrollCalls.filter(Boolean));
    assert.ok(scrollCalls.some((options) => options.behavior === 'instant'), 'reduced motion scroll is instant');
    assert.ok(await page.evaluate(() => window.scrollY) > 0, 'reduced motion still brings the editor into view');
    await frame.getByRole('button', { name: '대체 글꼴로 보기' }).click();
    await page.getByTestId('hwp-focus-toolbar').waitFor({ timeout: 120_000 });
    results.push({ scope: 'reduced-motion', scrollCalls });
  } finally {
    await context.close();
  }
});

test('ko desktop: choosing local-font detection keeps the document open', async () => {
  const context = await newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(180_000);
  try {
    await openEditor(page, 'ko');
    const buffer = await syntheticHwpx();
    await selectDocument(page, buffer, 'synthetic-detect.hwpx');
    const frame = await waitForFontDialog(page);
    await frame.getByRole('button', { name: '로컬 글꼴 감지 (권장)' }).click();
    await page.getByTestId('hwp-focus-toolbar').waitFor({ timeout: 180_000 });
    await frame.locator('.document-page-canvas').first().waitFor({ timeout: 180_000 });
    results.push({ scope: 'detect' });
  } finally {
    await context.close();
  }
});

test('ko mobile: font dialog scrolls into view and the document opens', async () => {
  const context = await newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  try {
    await openEditor(page, 'ko');
    assert.equal(await page.evaluate(() => window.scrollY), 0);
    const buffer = await syntheticHwpx();
    await selectDocument(page, buffer, 'synthetic-mobile.hwpx');
    const frame = await waitForFontDialog(page);
    await assertWaitingProgress(page, 'ko');
    await assertDialogVisible(page, frame);
    await clickSubstitute(page, frame, 'ko');
    results.push({ scope: 'mobile', scrollY: await page.evaluate(() => window.scrollY) });
  } finally {
    await context.close();
  }
});
