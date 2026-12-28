import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { startRecoveryServer } from '../recovery-server.mjs';
import { createTempOutputDir } from '../helpers/temp-output.mjs';

export const REAL_BG_FIXTURE = 'tests/fixtures/bg-removal/images/hair_person-06.png';

export async function loadLocale(lang) {
  const features = JSON.parse(await fs.readFile(`src/locales/${lang}/features.json`, 'utf8'));
  return features.image.library;
}

export async function uploadFixture(page, fixturePath = REAL_BG_FIXTURE) {
  const buffer = await fs.readFile(fixturePath);
  await page.locator('[data-image-owner=editor] input[type=file]').first().setInputFiles({
    name: fixturePath.split('/').pop(),
    mimeType: 'image/png',
    buffer,
  });
  await page.waitForFunction(() => !document.querySelector('[data-testid=image-editor-add-to-batch]').disabled);
  return PNG.sync.read(buffer);
}

export async function openRemoveBackgroundPanel(page, lang = 'en') {
  const lib = await loadLocale(lang);
  const label = key => lib.labels[key] || key;
  const editor = page.getByTestId('library-image-editor');
  await editor.getByRole('button', { name: label('Magic — more tools'), exact: true }).click();
  await editor.getByRole('menuitem', { name: label('Remove background'), exact: true }).click();
  await editor.locator('.asp-options-panel').getByRole('button', { name: label('Remove background'), exact: true }).waitFor();
  return { editor, lib, label, run: () => editor.locator('.asp-options-panel').getByRole('button', { name: label('Remove background'), exact: true }).click() };
}

export async function exportPng(page, filePath) {
  await page.getByRole('button', { name: 'PNG', exact: true }).click();
  const pending = page.waitForEvent('download');
  await page.getByTestId('image-editor-export-action').locator('button').click();
  const download = await pending;
  await download.saveAs(filePath);
  return PNG.sync.read(await fs.readFile(filePath));
}

export function assertTransparentBackground(exported, source, { maxCornerAlpha = 16, minOpaque = 1000, minTransparent = 1000 } = {}) {
  assert.equal(exported.width, source.width);
  assert.equal(exported.height, source.height);
  const alphaAt = (x, y) => exported.data[(y * exported.width + x) * 4 + 3];
  for (const [x, y] of [[0, 0], [source.width - 1, 0], [0, source.height - 1], [source.width - 1, source.height - 1]]) {
    assert.ok(alphaAt(x, y) <= maxCornerAlpha, `corner (${x},${y}) alpha ${alphaAt(x, y)} should be transparent`);
  }
  let opaque = 0, transparent = 0;
  for (let i = 3; i < exported.data.length; i += 4) {
    if (exported.data[i] === 255) opaque++;
    else if (exported.data[i] === 0) transparent++;
  }
  assert.ok(transparent >= minTransparent, `background should have fully transparent pixels (got ${transparent})`);
  assert.ok(opaque >= minOpaque, `foreground should retain opaque pixels (got ${opaque})`);
  return opaque;
}

export async function runRealPersonRemoval({ page, lang = 'en', fixturePath = REAL_BG_FIXTURE, out = '', fileName = 'cutout.png', timeout = 180000 }) {
  const source = await uploadFixture(page, fixturePath);
  const controls = page.getByTestId('image-background-controls').locator('select');
  await controls.selectOption('person');
  const { lib, label, run } = await openRemoveBackgroundPanel(page, lang);
  page.setDefaultTimeout(timeout);
  await run();
  const consent = page.getByRole('dialog', { name: lib.downloadTitle, exact: true });
  await consent.waitFor();
  await consent.getByRole('button', { name: lib.download, exact: true }).click();
  await page.waitForFunction(() => {
    const select = document.querySelector('[data-testid=image-background-controls] select');
    return select && !select.disabled && !document.querySelector('[data-testid=image-editor-operation-error]');
  }, null, { timeout });
  await page.locator('.asp-options-panel').getByRole('button', { name: label('Remove background'), exact: true }).waitFor({ timeout });
  const exported = await exportPng(page, out ? `${out}/${fileName}` : undefined);
  const opaque = assertTransparentBackground(exported, source);
  return { source, exported, opaque, path: out ? `${out}/${fileName}` : undefined };
}

async function main() {
  const outDir = createTempOutputDir({ envVar: 'IE1_OUTPUT', prefix: 'worklazy-ie1-bg-browser-e2e-' });
  const server = process.env.TEST_BASE_URL ? null : await startRecoveryServer({ root: 'dist' });
  const base = process.env.TEST_BASE_URL || server.url;
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
    await context.route('**/*', route => {
      const url = route.request().url();
      return url.startsWith(base + '/') || /^(blob:|data:)/.test(url) ? route.continue() : route.abort();
    });
    await context.addInitScript(() => { window.__WORKLAZY_MOCK_PROVIDERS__ = true; });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${base}/en/tools/image-studio/`);
    await page.getByTestId('library-image-editor').locator('.lower-canvas').waitFor();
    const result = await runRealPersonRemoval({ page, out: outDir.path, fileName: 'en-real-person-cutout.png' });
    assert.deepEqual(errors, []);
    await fs.writeFile(`${outDir.path}/results.json`, JSON.stringify({
      mode: 'person', fixture: REAL_BG_FIXTURE, width: result.exported.width, height: result.exported.height,
      opaquePixels: result.opaque, cornerAlpha: result.exported.data[3], pageErrors: errors,
    }, null, 2) + '\n');
    console.log(`PASS real bgRemoval.worker ONNX inference: ${result.exported.width}x${result.exported.height}, opaque=${result.opaque}, cornerAlpha=${result.exported.data[3]}`);
    await context.close();
  } finally {
    await browser.close();
    await server?.close();
    await outDir.cleanup();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
