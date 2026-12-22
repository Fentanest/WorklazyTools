import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import PizZip from 'pizzip';
import ExcelJS from 'exceljs';
import AxeBuilder from '@axe-core/playwright';
import { chromium } from 'playwright';
import { generatorTemplate, generatorWorkbook } from './helpers/document-generator-fixtures.mjs';
import { createTempOutputDir } from './helpers/temp-output.mjs';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.woff2': 'font/woff2',
};

/** Headerless static server matching GitHub Pages (no COOP/COEP headers on non-isolated routes). */
async function startHeaderlessDistServer() {
  const distRoot = path.resolve(import.meta.dirname, '..', 'dist');
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      let pathname = decodeURIComponent(url.pathname);
      let filePath = path.join(distRoot, pathname);
      let stat = await fs.stat(filePath).catch(() => null);
      if (stat?.isDirectory()) {
        if (!pathname.endsWith('/')) {
          res.writeHead(301, { Location: `${pathname}/${url.search}` });
          res.end();
          return;
        }
        filePath = path.join(filePath, 'index.html');
        stat = await fs.stat(filePath).catch(() => null);
      }
      if (!stat?.isFile()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream' });
      res.end(await fs.readFile(filePath));
    } catch (error) {
      res.writeHead(500);
      res.end(String(error));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise(resolve => server.close(resolve)),
  };
}

const base = process.env.TEST_BASE_URL ?? 'http://127.0.0.1:4389';
const outputDir = createTempOutputDir({ envVar: 'GENERATOR_UI_EVIDENCE_DIR', prefix: 'worklazy-generator-ui-smoke-' });
const output = outputDir.path;
const template = path.join(output, 'synthetic-template.docx');
const dataA = path.join(output, 'synthetic-a.xlsx');
const dataB = path.join(output, 'synthetic-b.xlsx');
const damaged = path.join(output, 'synthetic-damaged.xlsx');
await fs.writeFile(template, generatorTemplate());
await fs.writeFile(dataA, await generatorWorkbook('A'));
await fs.writeFile(dataB, await generatorWorkbook('B'));
await fs.writeFile(damaged, 'synthetic invalid workbook');

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const external = [], errors = [], consoleErrors = [], screenshots = [], downloads = [];
const observations = [];
const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block', acceptDownloads: true });
await context.addInitScript(() => {
  window.__layoutShifts = [];
  window.__revokedUrls = [];
  const revoke = URL.revokeObjectURL.bind(URL);
  URL.revokeObjectURL = url => { window.__revokedUrls.push(url); revoke(url); };
  new PerformanceObserver(list => { for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.__layoutShifts.push(entry.value); }).observe({ type: 'layout-shift', buffered: true });
});
await context.route('**/*', route => {
  const url = route.request().url();
  if (!url.startsWith(base + '/')) { external.push(url); return route.abort(); }
  return route.continue();
});

async function open(language = 'en', width = 1280, height = 900) {
  const page = await context.newPage();
  await page.setViewportSize({ width, height });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  await page.goto(`${base}/${language}/tools/document-generator/`, { waitUntil: 'networkidle' });
  const essential = page.getByRole('button', { name: language === 'ko' ? '필수 기능만 사용' : 'Use essential features only' });
  if (await essential.count()) await essential.click();
  await page.locator('[data-generator-input="template"] input[type=file]').waitFor({ state: 'attached' });
  await page.evaluate(() => document.fonts.ready);
  const initialCls = await page.evaluate(() => window.__layoutShifts.reduce((sum, value) => sum + value, 0));
  assert.ok(initialCls <= .1, `initial CLS ${initialCls}`);
  observations.push({ language, width, height, initialCls });
  return page;
}

async function upload(page, files = [dataA, dataB]) {
  const inputs = page.locator('input[type=file]');
  await inputs.nth(0).setInputFiles(template);
  await page.getByText(/Template variables:|양식 변수:/).waitFor();
  await page.locator('input[type=file]').nth(1).setInputFiles(files);
  await page.waitForFunction(() => document.querySelectorAll('input[type=number]').length > 0);
}

async function prepare(page, language = 'en') {
  const headers = page.locator('input[type=number]');
  for (let index = 0; index < await headers.count(); index++) await headers.nth(index).fill('2');
  await headers.first().focus(); await page.keyboard.press('ArrowUp');
  assert.equal(await headers.first().inputValue(), '3', 'native keyboard increment');
  await page.keyboard.press('ArrowDown');
  const button = page.getByRole('button', { name: language === 'ko' ? '전체 행 검사' : 'Check all rows' });
  await button.focus(); assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), language === 'ko' ? '전체 행 검사' : 'Check all rows');
  await page.keyboard.press('Enter');
  await page.locator('[data-testid=document-generator-plan]').waitFor();
}

async function shot(page, name, fullPage = true) {
  const file = path.join(output, `${name}.png`);
  await page.screenshot({ path: file, fullPage }); screenshots.push(file); return file;
}

async function saveDownload(page, action, name, expectedName) {
  const event = page.waitForEvent('download'); await action(); const download = await event;
  if (expectedName) assert.equal(download.suggestedFilename(), expectedName, 'C2 result filename reaches browser download');
  const file = path.join(output, name); await download.saveAs(file); downloads.push({ file, suggestedFilename: download.suggestedFilename() }); return file;
}

async function applySettledTheme(page, theme) {
  await page.evaluate(async theme => {
    document.documentElement.setAttribute('data-theme', theme);
    await Promise.all(document.getAnimations()
      .filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity)
      .map(animation => animation.finished.catch(() => {})));
  }, theme);
}

async function auditGeneratorThemes(page, phase, fullPage = false) {
  const original = await page.locator('html').getAttribute('data-theme');
  for (const theme of ['light-coral', 'dark-coral', 'light-mint', 'dark-mint']) {
    await applySettledTheme(page, theme);
    const audit = fullPage
      ? await new AxeBuilder({ page }).analyze()
      : await new AxeBuilder({ page }).include('[data-testid=document-generator-page] a[download]').withRules(['color-contrast']).analyze();
    await fs.writeFile(path.join(output, `${phase}-${theme}-axe.json`), JSON.stringify(audit, null, 2));
    assert.deepEqual(audit.violations.map(item => item.id), [], `${phase} ${theme} has no axe violations`);
    const colors = await page.locator('[data-testid=document-generator-page]').evaluate(root => ({
      brand: getComputedStyle(document.documentElement).getPropertyValue('--brand').trim(),
      actionColor: getComputedStyle(root).getPropertyValue('--generator-action').trim(),
      controls: [...root.querySelectorAll('button.bg-primary:not(:disabled), a[download]')].map(element => ({
        text: element.textContent.trim(), color: getComputedStyle(element).color, background: getComputedStyle(element).backgroundColor,
      })),
    }));
    assert.ok(colors.actionColor, `${phase} ${theme} has a defined local action color`);
    assert.ok(colors.controls.length > 0, `${phase} ${theme} audits visible controls`);
    observations.push({ name: `${phase}-${theme}-contrast`, ...colors });
    if (fullPage) {
      const buttons = page.locator('[data-testid=document-generator-page] button.bg-primary:not(:disabled)');
      for (let index = 0; index < await buttons.count(); index++) {
        const button = buttons.nth(index);
        await button.hover();
        await button.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished.catch(() => {}))));
        const hoverAudit = await new AxeBuilder({ page }).include('[data-testid=document-generator-page]').withRules(['color-contrast']).analyze();
        await fs.writeFile(path.join(output, `${phase}-${theme}-hover-${index}-axe.json`), JSON.stringify(hoverAudit, null, 2));
        assert.deepEqual(hoverAudit.violations.map(item => item.id), [], `${phase} ${theme} button ${index} hover contrast`);
      }
      await page.mouse.move(0, 0);
      await shot(page, `${phase}-${theme}`);
    }
  }
  await applySettledTheme(page, original);
}

try {
  const page = await open('en');
  assert.equal(await page.locator('input[type=file]').count(), 2, 'two native file inputs');
  await upload(page);
  assert.match(await page.locator('body').innerText(), /Template variables: name, value, empty, code/);
  assert.equal(await page.getByText(/Map columns for data file/).count(), 2);
  const firstMapping = page.getByRole('heading', { name: 'Map columns for data file 1' }).locator('xpath=ancestor::section');
  const firstHeader = firstMapping.getByRole('spinbutton', { name: 'Header row' });
  const firstVariable = firstMapping.getByRole('combobox', { name: 'Column for name' });
  assert.match(await firstMapping.getByTestId('document-generator-mapping-badge').textContent(), /^0 of 4 mapped · 4 missing/, 'header row 1 does not match template variables');
  assert.equal(await firstMapping.locator('[data-variable="name"]').getAttribute('data-missing'), 'true', 'missing variable is highlighted');
  assert.ok((await firstVariable.locator('option').allTextContents()).some(text => text.includes('Col A: Intro')), 'dropdown lists physical column letter and header');
  await firstHeader.fill('2');
  await firstMapping.getByTestId('document-generator-mapping-badge').waitFor();
  await page.waitForFunction(() => document.querySelector('[data-testid="document-generator-mapping-badge"]')?.textContent?.includes('4 of 4 mapped'));
  assert.equal(await firstHeader.inputValue(), '2', 'header selection keeps its value');
  assert.equal(await firstVariable.inputValue(), '1', 'unique matching header auto-maps');
  assert.ok((await firstVariable.locator('option').allTextContents()).some(text => text.includes('Col A: name')), 'dropdown uses column letters and headers');
  assert.ok((await firstVariable.locator('option').allTextContents()).some(text => text.includes('Col C: code')), 'all physical columns remain selectable');
  await firstVariable.selectOption('');
  await page.waitForFunction(() => document.querySelector('[data-testid="document-generator-mapping-badge"]')?.textContent?.includes('3 of 4 mapped · 1 missing'));
  assert.equal(await firstMapping.locator('[data-variable="name"]').getAttribute('data-missing'), 'true');
  await page.getByRole('button', { name: 'Check all rows' }).click();
  await page.getByRole('alert').filter({ hasText: 'Map each template variable to a column.' }).waitFor();
  assert.equal(await firstHeader.inputValue(), '2', 'mapping negative does not alter the header row');
  await firstVariable.selectOption('1');
  await page.waitForFunction(() => document.querySelector('[data-testid="document-generator-mapping-badge"]')?.textContent?.includes('4 of 4 mapped'));
  const allHeaders = page.getByRole('spinbutton', { name: 'Header row' });
  for (let index = 0; index < await allHeaders.count(); index++) await allHeaders.nth(index).fill('2');
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="document-generator-mapping-badge"]')].every(node => node.textContent?.includes('4 of 4 mapped')));
  await page.locator('[data-testid=document-generator-live-preview]').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="document-generator-live-row"]').length === 3);
  const livePreview = await page.evaluate(() => {
    const root = document.querySelector('[data-testid="document-generator-live-preview"]');
    return {
      rows: [...root.querySelectorAll('[data-testid="document-generator-live-row"]')].map(row => row.textContent || ''),
      emptyBadges: root.querySelectorAll('[data-testid="document-generator-empty-badge"]').length,
      errorBadges: root.querySelectorAll('[data-testid="document-generator-error-badge"]').length,
      verticalScroll: [...root.querySelectorAll('.overflow-x-auto')].some(table => table.scrollHeight > table.clientHeight + 1),
    };
  });
  assert.equal(livePreview.rows.length, 3);
  assert.match(livePreview.rows[0], /A-First-1/);
  assert.ok(livePreview.emptyBadges > 0, 'empty cells show a warning badge');
  assert.ok(livePreview.errorBadges > 0, 'error cells show a warning badge');
  assert.equal(livePreview.verticalScroll, false, 'live preview uses horizontal overflow only');

  const pattern = page.getByRole('textbox', { name: 'Filename pattern' });
  const chips = page.getByTestId('document-generator-pattern-chips').getByRole('button');
  assert.ok(await chips.count() >= 6, 'filename pattern has {file}, {row}, and template variable chips');
  const chipMetrics = await page.getByTestId('document-generator-pattern-chips').evaluate(group => ({
    heights: [...group.querySelectorAll('button')].map(button => button.getBoundingClientRect().height),
    labels: [...group.querySelectorAll('button')].map(button => button.textContent || ''),
  }));
  assert.ok(chipMetrics.heights.every(height => height >= 36), 'variable chips meet 36px minimum height');
  assert.ok(chipMetrics.labels.includes('{file}') && chipMetrics.labels.includes('{row}') && chipMetrics.labels.includes('{name}'));
  await pattern.fill('');
  await page.getByTestId('document-generator-chip-name').click();
  assert.equal(await pattern.inputValue(), '{name}');
  await page.getByTestId('document-generator-chip-file').focus();
  await page.keyboard.press('Enter');
  assert.equal(await pattern.inputValue(), '{name}{file}');
  await page.getByTestId('document-generator-chip-row').focus();
  await page.keyboard.press('Space');
  assert.equal(await pattern.inputValue(), '{name}{file}{row}');
  await pattern.fill('{name}-{row}.docx');
  await page.waitForFunction(() => document.querySelector('[data-testid="document-generator-live-preview"]')?.textContent?.includes('A-First-1-3.docx'));
  await pattern.fill('document-{file}-{row}.docx');
  await page.waitForFunction(() => document.querySelector('[data-testid="document-generator-live-preview"]')?.textContent?.includes('document-synthetic-a-3.docx'));

  await prepare(page);
  assert.equal(await page.locator('[data-testid=document-generator-plan] li').count(), 10);
  const rowPicker = page.getByRole('combobox', { name: 'Sample row' });
  await rowPicker.selectOption({ index: 1 });
  const chosenRow = await rowPicker.inputValue();
  assert.match(await page.locator('[data-testid=document-generator-selected-row]').innerText(), /A-First-2|A-First-1/);
  const sample = await saveDownload(page, async () => {
    await page.getByRole('button', { name: 'Create sample' }).click();
    await page.getByRole('link', { name: 'Download sample DOCX' }).waitFor();
    await page.getByRole('link', { name: 'Download sample DOCX' }).click();
  }, 'sample.docx');
  assert.ok(new PizZip(await fs.readFile(sample)).file('word/document.xml'), 'sample reopens');
  assert.ok(chosenRow, 'explicit selected sample row');
  await auditGeneratorThemes(page, 'sample');
  const sampleUrl = await page.getByRole('link', { name: 'Download sample DOCX' }).getAttribute('href');
  await rowPicker.selectOption({ index: 0 });
  await page.getByRole('link', { name: 'Download sample DOCX' }).waitFor({ state: 'detached' });
  await page.waitForFunction(url => window.__revokedUrls.includes(url), sampleUrl);
  const replacementSample = await saveDownload(page, async () => {
    await page.getByRole('button', { name: 'Create sample' }).click();
    await page.getByRole('link', { name: 'Download sample DOCX' }).waitFor();
    await page.getByRole('link', { name: 'Download sample DOCX' }).click();
  }, 'sample-after-row-change.docx');
  const replacementXml = new PizZip(await fs.readFile(replacementSample)).file('word/document.xml')?.asText() ?? '';
  assert.match(replacementXml, /A-First-1/, 'replacement sample uses newly selected row');
  assert.doesNotMatch(replacementXml, /A-First-2/, 'replacement sample is not stale');
  const replacementSampleUrl = await page.getByRole('link', { name: 'Download sample DOCX' }).getAttribute('href');
  await pattern.fill('same.docx');
  await page.waitForFunction(url => window.__revokedUrls.includes(url), replacementSampleUrl);
  await page.getByRole('button', { name: 'Check all rows' }).click();
  await page.getByRole('alert').filter({ hasText: 'Result names collide' }).waitFor();
  await shot(page, 'en-desktop-name-collision');
  await pattern.fill('document-{file}-{row}.docx');
  await page.getByRole('button', { name: 'Check all rows' }).click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="document-generator-plan"] li').length === 10);
  await page.getByRole('button', { name: 'Generate documents' }).click();
  const cancelDuring = page.getByRole('button', { name: 'Cancel' });
  if (await cancelDuring.isVisible().catch(() => false)) await shot(page, 'en-desktop-processing', false);
  await page.locator('[data-testid=document-generator-results] li').nth(5).waitFor({ timeout: 30000 });
  assert.equal(await page.locator('[data-testid=document-generator-results] li').count(), 6, 'six successful outputs');
  assert.match(await page.locator('body').innerText(), /Failed/);
  await shot(page, 'en-desktop-results');
  const resultNames = await page.locator('[data-testid=document-generator-results] strong').allTextContents();
  const one = await saveDownload(page, () => page.locator('[data-testid=document-generator-results] li').first().getByRole('button', { name: 'Download' }).click(), 'result-one.docx', resultNames[0]);
  assert.ok(new PizZip(await fs.readFile(one)).file('word/document.xml'), 'individual result reopens');
  await page.getByRole('button', { name: 'Create results ZIP' }).click();
  const zipFile = await saveDownload(page, () => page.getByRole('link', { name: 'Download completed ZIP' }).click(), 'results.zip');
  assert.equal(Object.values(new PizZip(await fs.readFile(zipFile)).files).filter(item => !item.dir).length, 6, 'ZIP has six complete entries');
  const oldZipUrl = await page.getByRole('link', { name: 'Download completed ZIP' }).getAttribute('href');
  const latestManifest = await saveDownload(page, () => page.getByRole('button', { name: 'Latest attempt report' }).click(), 'latest-attempt.xlsx');
  const resultsManifest = await saveDownload(page, () => page.getByRole('button', { name: 'Published results report' }).click(), 'published-results.xlsx');
  for (const file of [latestManifest, resultsManifest]) { const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(await fs.readFile(file)); assert.ok(workbook.worksheets[0].rowCount >= 7, `${path.basename(file)} reopens`); }
  await page.evaluate(() => new Promise((resolve, reject) => {
    const generate = [...document.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Generate documents');
    if (!generate) { reject(new Error('generate button missing')); return; }
    const clickCancel = () => { const cancel = [...document.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Cancel'); if (cancel) { cancel.click(); return true; } return false; };
    const observer = new MutationObserver(() => { if (clickCancel()) { observer.disconnect(); resolve(); } });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true }); generate.click();
    if (clickCancel()) { observer.disconnect(); resolve(); }
  }));
  await page.getByRole('button', { name: 'Cancel' }).waitFor({ state: 'detached', timeout: 30000 });
  assert.deepEqual(await page.locator('[data-testid=document-generator-results] strong').allTextContents(), resultNames, 'cancel preserves published results');
  assert.match(await page.locator('body').innerText(), /Previously completed results remain/);
  assert.equal(await page.getByRole('link', { name: 'Download completed ZIP' }).getAttribute('href'), oldZipUrl, 'cancel before first commit preserves prior ZIP');
  await shot(page, 'en-desktop-canceled');
  const publishedHref = await page.locator('[data-testid=document-generator-results] li').first().getByRole('button', { name: 'Download' }).count();
  assert.equal(publishedHref, 1, 'old result remains actionable after canceled retry');
  await auditGeneratorThemes(page, 'stable-results', true);
  const flowCls = await page.evaluate(() => window.__layoutShifts.reduce((sum, value) => sum + value, 0));
  observations.push({ name: 'full-interactive-flow-not-web-vital-navigation-window', flowCls });
  await page.getByRole('button', { name: 'Generate documents' }).click();
  await page.getByRole('link', { name: 'Download completed ZIP' }).waitFor({ state: 'detached', timeout: 30000 });
  await page.waitForFunction(url => window.__revokedUrls.includes(url), oldZipUrl);
  await page.locator('[data-testid=document-generator-results] li').nth(5).waitFor({ timeout: 30000 });
  await page.locator('input[type=file]').nth(0).setInputFiles(template);
  assert.equal(await page.locator('[data-testid=document-generator-results]').count(), 0, 'file replacement removes old links');
  await page.close();

  const samplePage = await open('ko', 1280, 900);
  await samplePage.getByTestId('document-generator-sample').click();
  const sampleLive = samplePage.getByTestId('document-generator-live');
  await sampleLive.waitFor();
  assert.match(await sampleLive.innerText(), /샘플 위촉장과 명단 5명을 불러왔습니다/);
  assert.equal(await sampleLive.getAttribute('aria-live'), 'polite');
  assert.equal(await samplePage.getByRole('textbox', { name: '파일 이름 규칙' }).inputValue(), '{연번}_{성명}_위촉장.docx');
  await samplePage.waitForFunction(() => document.querySelectorAll('[data-testid="document-generator-live-row"]').length === 3);
  assert.match(await samplePage.getByTestId('document-generator-live-preview').innerText(), /1_김민수_위촉장\.docx/);
  const sampleMapping = samplePage.locator('section').filter({ has: samplePage.getByRole('heading', { name: '데이터 파일 1 열 연결' }) });
  assert.match(await sampleMapping.getByTestId('document-generator-mapping-badge').innerText(), /5개 중 5개 매핑 · 누락 0개/);
  assert.ok((await sampleMapping.getByRole('combobox', { name: '연번 열 선택' }).locator('option').allTextContents()).includes('F열: (빈 헤더)'));
  await samplePage.getByRole('button', { name: '전체 행 검사' }).click();
  await samplePage.locator('[data-testid=document-generator-plan]').waitFor();
  assert.equal(await samplePage.locator('[data-testid=document-generator-plan] li').count(), 5);
  assert.match(await samplePage.locator('[data-testid=document-generator-plan]').innerText(), /1_김민수_위촉장\.docx/);
  await shot(samplePage, 'ko-desktop-sample-set');
  await auditGeneratorThemes(samplePage, 'sample-set', true);
  await samplePage.close();

  const hwpxPage = await open('ko', 1280, 900);
  const blankHwpx = await saveDownload(hwpxPage, () => hwpxPage.getByTestId('document-generator-download-sample-hwpx').click(), 'blank-sample.hwpx');
  assert.equal(new PizZip(await fs.readFile(blankHwpx)).file('mimetype')?.asText(), 'application/hwp+zip');
  await hwpxPage.getByTestId('document-generator-sample-hwpx').click();
  const hwpxLive = hwpxPage.getByTestId('document-generator-live');
  await hwpxLive.waitFor();
  assert.match(await hwpxLive.innerText(), /샘플 HWPX 수료증과 명단 5명을 불러왔습니다/);
  assert.equal(await hwpxPage.getByRole('textbox', { name: '파일 이름 규칙' }).inputValue(), '{연번}_{성명}_수료증.hwpx');
  await hwpxPage.waitForFunction(() => document.querySelectorAll('[data-testid="document-generator-live-row"]').length === 3);
  assert.match(await hwpxPage.getByTestId('document-generator-live-preview').innerText(), /1_김민수_수료증\.hwpx/);
  const hwpxMapping = hwpxPage.locator('section').filter({ has: hwpxPage.getByRole('heading', { name: '데이터 파일 1 열 연결' }) });
  assert.match(await hwpxMapping.getByTestId('document-generator-mapping-badge').innerText(), /4개 중 4개 매핑 · 누락 0개/);
  await hwpxPage.getByRole('button', { name: '전체 행 검사' }).click();
  await hwpxPage.locator('[data-testid=document-generator-plan]').waitFor();
  assert.equal(await hwpxPage.locator('[data-testid=document-generator-plan] li').count(), 5);
  assert.equal(await hwpxPage.locator('[data-testid=document-generator-output-mode]').count(), 0, 'no in-page PDF output mode fieldset');
  await hwpxPage.getByRole('button', { name: '문서 만들기' }).click();
  await hwpxPage.locator('[data-testid=document-generator-results] li').nth(4).waitFor({ timeout: 60000 });
  assert.equal(await hwpxPage.locator('[data-testid=document-generator-results] li').count(), 5);
  assert.equal(await hwpxPage.getByTestId('document-generator-open-hwp-editor').count(), 5);
  assert.equal(await hwpxPage.getByTestId('document-generator-open-hwp-editor').first().innerText(), '한글 편집기에서 열기 (PDF 인쇄)');
  assert.equal(await hwpxPage.getByTestId('document-generator-send-pdf').innerText(), 'PDF 일괄 변환기로 보내기 (5건)');
  const oneHwpx = await saveDownload(hwpxPage, () => hwpxPage.locator('[data-testid=document-generator-results] li').first().getByRole('button', { name: '다운로드' }).click(), 'hwpx-result-one.hwpx', '1_김민수_수료증.hwpx');
  const oneHwpxZip = new PizZip(await fs.readFile(oneHwpx));
  assert.equal(oneHwpxZip.file('mimetype')?.asText(), 'application/hwp+zip');
  assert.match(oneHwpxZip.file('Contents/section0.xml')?.asText() ?? '', /김민수/);
  await hwpxPage.getByRole('button', { name: '결과 ZIP 만들기' }).click();
  const hwpxZipFile = await saveDownload(hwpxPage, () => hwpxPage.getByRole('link', { name: '완료된 ZIP 다운로드' }).click(), 'hwpx-results.zip');
  const hwpxZip = new PizZip(await fs.readFile(hwpxZipFile));
  const hwpxEntries = Object.values(hwpxZip.files).filter(item => !item.dir);
  assert.equal(hwpxEntries.length, 5);
  assert.ok(hwpxEntries.every(item => item.name.endsWith('.hwpx')));
  const reopenedHwpx = new PizZip(hwpxZip.file(hwpxEntries[0].name).asUint8Array());
  assert.equal(reopenedHwpx.file('mimetype')?.asText(), 'application/hwp+zip');
  assert.match(reopenedHwpx.file('Contents/section0.xml')?.asText() ?? '', /김민수/);
  await auditGeneratorThemes(hwpxPage, 'hwpx-results', false);
  await hwpxPage.setViewportSize({ width: 320, height: 720 });
  const hwpxOverflow = await hwpxPage.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth }));
  assert.ok(hwpxOverflow.scrollWidth <= hwpxOverflow.clientWidth, 'hwpx mobile 320px horizontal overflow');
  await hwpxPage.close();

  const damagedPage = await open('ko', 390, 844);
  await upload(damagedPage, [dataA, damaged]);
  assert.equal(await damagedPage.getByText(/데이터 파일 2:/).count(), 1, 'numbered damaged input');
  await prepare(damagedPage, 'ko');
  await shot(damagedPage, 'ko-mobile-damaged-selected');
  await damagedPage.close();

  for (const profile of [
    { language: 'en', width: 320, height: 720, theme: 'light-coral' },
    { language: 'ko', width: 820, height: 900, theme: 'dark-coral' },
    { language: 'en', width: 821, height: 900, theme: 'dark-mint' },
    { language: 'ko', width: 1440, height: 1000, theme: 'light-mint' },
  ]) {
    const candidate = await open(profile.language, profile.width, profile.height);
    await applySettledTheme(candidate, profile.theme);
    await upload(candidate, [dataA]); await prepare(candidate, profile.language);
    const suffix = `${profile.language}-${profile.width}-${profile.theme}-selected`;
    await shot(candidate, suffix);
    const metrics = await candidate.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth, activeTag: document.activeElement?.tagName }));
    assert.ok(metrics.scrollWidth <= metrics.clientWidth, `${suffix} horizontal overflow`);
    await candidate.keyboard.press('Tab');
    const focus = await candidate.evaluate(() => ({ tag: document.activeElement?.tagName, name: document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent?.trim().slice(0, 80), interactive: document.activeElement instanceof HTMLElement && document.activeElement.matches('a,button,input,select,textarea,[tabindex]') }));
    assert.equal(focus.interactive, true, `${suffix} keyboard focus reaches an interactive control`);
    observations.push({ name: `${suffix}-keyboard`, focus });
    await candidate.close();
  }
  // Headerless static server test (exact GitHub Pages condition: crossOriginIsolated === false on document-generator).
  const staticServer = await startHeaderlessDistServer();
  const staticContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  await staticContext.route('**/*', route => {
    const url = route.request().url();
    if (url.startsWith(staticServer.baseUrl + '/') || url.startsWith('blob:') || url.startsWith('data:')) return route.continue();
    external.push(url);
    return route.abort();
  });
  try {
    const staticDocxPage = await staticContext.newPage();
    staticDocxPage.setDefaultTimeout(60000);
    staticDocxPage.on('pageerror', error => errors.push(error.message));
    staticDocxPage.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
    await staticDocxPage.goto(`${staticServer.baseUrl}/en/tools/document-generator/`, { waitUntil: 'networkidle' });
    assert.equal(await staticDocxPage.evaluate(() => window.crossOriginIsolated), false, 'GitHub Pages simulation must be non-isolated on document-generator');
    await upload(staticDocxPage, [dataA, dataB]);
    const staticHeaders = staticDocxPage.locator('input[type=number]');
    for (let index = 0; index < await staticHeaders.count(); index++) await staticHeaders.nth(index).fill('2');
    await staticDocxPage.getByRole('button', { name: 'Check all rows' }).click();
    await staticDocxPage.locator('[data-testid=document-generator-plan]').waitFor();
    assert.equal(await staticDocxPage.locator('[data-testid=document-generator-output-mode]').count(), 0, 'no disabled PDF mode fieldset');
    assert.equal(await staticDocxPage.locator('input[type=radio]:disabled').count(), 0, 'no disabled radio controls');
    const planText = await staticDocxPage.locator('body').innerText();
    assert.equal(/browser environment|cross-origin isolation|브라우저 환경|교차 출처 격리/i.test(planText), false, 'no misleading browser-environment warning');
    await staticDocxPage.getByRole('button', { name: 'Generate documents' }).click();
    await staticDocxPage.locator('[data-testid=document-generator-results] li').nth(5).waitFor({ timeout: 30000 });
    const sendButton = staticDocxPage.getByTestId('document-generator-send-pdf');
    assert.equal(await sendButton.innerText(), 'Send to PDF batch converter (6)');
    assert.equal(await staticDocxPage.locator('[data-testid=document-generator-pdf-limit-notice]').count(), 0);
    await sendButton.click();
    await staticDocxPage.waitForURL(url => url.pathname.includes('/en/tools/pdf-converter/document-to-pdf'), { timeout: 30000 });
    await staticDocxPage.waitForFunction(() => window.crossOriginIsolated === true, undefined, { timeout: 30000 });
    await staticDocxPage.getByTestId('conversion-batch').waitFor({ timeout: 30000 });
    assert.equal(await staticDocxPage.getByTestId('batch-row').count(), 6, 'all 6 generated DOCX files arrived in isolated document-to-pdf batch converter');
    assert.equal(await staticDocxPage.locator('[data-handoff-recovery]').count(), 0, 'no handoff recovery errors');
    const handoffCleanup = await staticDocxPage.evaluate(() => new Promise((resolve, reject) => {
      const tokens = Object.keys(sessionStorage).filter(key => key.startsWith('worklazy-handoff-token:'));
      const openReq = indexedDB.open('worklazy-office-handoff');
      openReq.onerror = () => reject(openReq.error);
      openReq.onsuccess = () => {
        const db = openReq.result;
        if (!db.objectStoreNames.contains('records')) { db.close(); resolve({ tokens, records: 0 }); return; }
        const tx = db.transaction('records');
        const all = tx.objectStore('records').getAll();
        tx.oncomplete = () => { db.close(); resolve({ tokens, records: all.result.length }); };
      };
    }));
    assert.deepEqual(handoffCleanup.tokens, [], 'handoff token consumed');
    assert.equal(handoffCleanup.records, 0, 'IndexedDB handoff record consumed');
    await staticDocxPage.close();

    // Non-isolated HWPX batch + >20 files honest limit notice and first-20 handoff.
    const staticHwpxPage = await staticContext.newPage();
    staticHwpxPage.setDefaultTimeout(60000);
    staticHwpxPage.on('pageerror', error => errors.push(error.message));
    staticHwpxPage.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
    await staticHwpxPage.goto(`${staticServer.baseUrl}/ko/tools/document-generator/`, { waitUntil: 'networkidle' });
    assert.equal(await staticHwpxPage.evaluate(() => window.crossOriginIsolated), false, 'ko document-generator stays non-isolated');
    await staticHwpxPage.getByTestId('document-generator-sample-hwpx').click();
    await staticHwpxPage.getByTestId('document-generator-live').waitFor();
    await staticHwpxPage.getByRole('button', { name: '전체 행 검사' }).click();
    await staticHwpxPage.locator('[data-testid=document-generator-plan]').waitFor();
    assert.equal(await staticHwpxPage.locator('input[type=radio]:disabled').count(), 0);
    assert.equal(/브라우저 환경|교차 출처 격리/.test(await staticHwpxPage.locator('body').innerText()), false);
    await staticHwpxPage.getByRole('button', { name: '문서 만들기' }).click();
    await staticHwpxPage.locator('[data-testid=document-generator-results] li').nth(4).waitFor({ timeout: 30000 });
    assert.equal(await staticHwpxPage.getByTestId('document-generator-open-hwp-editor').count(), 5);
    assert.equal(await staticHwpxPage.getByTestId('document-generator-send-pdf').innerText(), 'PDF 일괄 변환기로 보내기 (5건)');
    await staticHwpxPage.close();

    // 22-row DOCX batch checks >20 honest limit notice and sends exactly first 20 to document-to-pdf.
    const twentyTwoCsv = path.join(output, 'twenty-two.csv');
    const csvLines = ['name,value,code,empty', ...Array.from({ length: 22 }, (_, i) => `User${i + 1},${i + 1},C${String(i + 1).padStart(3, '0')},`)];
    await fs.writeFile(twentyTwoCsv, csvLines.join('\n') + '\n');
    const limitPage = await staticContext.newPage();
    limitPage.setDefaultTimeout(60000);
    limitPage.on('pageerror', error => errors.push(error.message));
    limitPage.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
    await limitPage.goto(`${staticServer.baseUrl}/ko/tools/document-generator/`, { waitUntil: 'networkidle' });
    assert.equal(await limitPage.evaluate(() => window.crossOriginIsolated), false);
    await limitPage.locator('input[type=file]').nth(0).setInputFiles(template);
    await limitPage.getByText(/양식 변수:/).waitFor();
    await limitPage.locator('input[type=file]').nth(1).setInputFiles(twentyTwoCsv);
    await limitPage.waitForFunction(() => document.querySelectorAll('input[type=number]').length > 0);
    await limitPage.getByRole('button', { name: '전체 행 검사' }).click();
    await limitPage.locator('[data-testid=document-generator-plan]').waitFor();
    await limitPage.getByRole('button', { name: '문서 만들기' }).click();
    await limitPage.locator('[data-testid=document-generator-results] li').nth(21).waitFor({ timeout: 60000 });
    assert.equal(await limitPage.getByTestId('document-generator-send-pdf').innerText(), '처음 20건 PDF 변환기로 보내기');
    assert.match(await limitPage.getByTestId('document-generator-pdf-limit-notice').innerText(), /한 번에 최대 20건 전송 가능/);
    await limitPage.getByTestId('document-generator-send-pdf').click();
    await limitPage.waitForURL(url => url.pathname.includes('/ko/tools/pdf-converter/document-to-pdf'), { timeout: 30000 });
    await limitPage.waitForFunction(() => window.crossOriginIsolated === true, undefined, { timeout: 30000 });
    await limitPage.getByTestId('conversion-batch').waitFor({ timeout: 30000 });
    assert.equal(await limitPage.getByTestId('batch-row').count(), 20, 'first 20 of 22 generated DOCX files arrive in isolated document-to-pdf');
    await limitPage.close();
  } finally {
    await staticContext.close();
    await staticServer.close();
  }

  assert.equal(external.length, 0, 'no external transport attempts');
  assert.equal(errors.length, 0, 'no page exceptions');
  const appConsoleErrors = consoleErrors.filter(text => !/^(?:warn:|\[LOK C\+\+\])/.test(text));
  assert.equal(appConsoleErrors.length, 0, 'no application console errors');
  const cases = ['upload-order', 'two-input-mapping', 'variable-dropdown-auto-match', 'missing-variable-highlight', 'live-preview-first-three-and-warnings', 'filename-variable-chips', 'keyboard-header-and-prepare', 'preflight', 'selected-value-and-name-preview', 'selected-sample-reopen', 'name-collision', 'processing', 'six-results', 'individual-c2-name-reopen', 'zip-six', 'two-manifests-reopen', 'cancel-preserves', 'replacement-url-cleanup', 'sample-set-load-and-preview', 'sample-set-unused-headers', 'numbered-damaged', 'responsive-selected', 'axe', 'initial-cls', 'hwpx-sample-download', 'hwpx-sample-batch-and-editor-handoff', 'hwpx-zip-reopen', 'hwpx-mobile-320', 'non-isolated-docx-pdf-handoff', 'non-isolated-hwpx-batch', 'non-isolated-pdf-handoff-20-limit'];
  await fs.writeFile(path.join(output, 'summary.json'), JSON.stringify({ cases, livePreview, external, errors, consoleErrors, appConsoleErrors, libreOfficeDiagnostics: consoleErrors.length - appConsoleErrors.length, screenshots, downloads, observations, browser: await browser.version() }, null, 2));
  console.log(JSON.stringify({ cases: cases.length, screenshots: screenshots.length, downloads: downloads.length, external: external.length, errors: errors.length }));
} finally {
  await context.close(); await browser.close();
}
