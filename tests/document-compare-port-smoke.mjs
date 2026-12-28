import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import { chromium } from 'playwright';
import { startRecoveryServer } from './recovery-server.mjs';
import { createTempOutputDir } from './helpers/temp-output.mjs';

const stripLanguage = pathname => pathname.replace(/^\/(?:ko|en)(?=\/)/, '');

const output = createTempOutputDir({ envVar: 'WORD_BROWSER_EVIDENCE', prefix: 'worklazy-doccompare-port-' });
const out = output.path;
let server;
let base = process.env.TEST_BASE_URL;
if (!base) {
  server = await startRecoveryServer({ root: 'dist', port: Number(process.env.WORD_BROWSER_TEST_PORT || 0) });
  base = server.url;
}

async function source(text, size, alignment) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:jc w:val="${alignment}"/></w:pPr><w:r><w:rPr><w:sz w:val="${size}"/></w:rPr><w:t>${text}</w:t></w:r></w:p><w:p><w:r><w:t>Shared paragraph</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

const before = await source('Alpha old', 20, 'left');
const after = await source('Alpha new', 40, 'center');
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
let checks = 0;
try {
  for (const language of (process.env.WORD_UI_LANG ? [process.env.WORD_UI_LANG] : ['ko', 'en'])) {
    const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: true, viewport: { width: language === 'ko' ? 390 : 1360, height: 960 } });
    await context.addInitScript(lang => {
      if (window !== window.top) return;
      window.__WORKLAZY_MOCK_PROVIDERS__ = true;
      localStorage.setItem('worklazy-theme', lang === 'ko' ? 'dark-coral' : 'light-coral');
    }, language);
    const remoteAttempts = [];
    const siteProviders = new Set(['https://wcs.pstatic.net', 'https://www.googletagmanager.com', 'https://pagead2.googlesyndication.com', 'https://ads-partners.coupang.com']);
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      const remote = ['http:', 'https:'].includes(url.protocol) && url.origin !== new URL(base).origin;
      if (remote) remoteAttempts.push(url.href);
      return remote ? route.abort() : route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(180000);
    const errors = [];
    const failedAssets = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('response', r => {
      const responseUrl = new URL(r.url());
      // Static hosting serves the SPA shell from 404.html for the session-only result route.
      const spaResultDocument = r.request().resourceType() === 'document'
        && r.status() === 404
        && /^\/tools\/document-compare\/results\/\d+\/?$/.test(stripLanguage(responseUrl.pathname));
      if (responseUrl.origin === new URL(base).origin && r.status() >= 400 && !spaResultDocument) failedAssets.push([r.url(), r.status()]);
    });
    await page.goto(`${base}/${language}/tools/document-compare/`, { waitUntil: 'domcontentloaded' });
    const files = page.locator('[data-testid=document-file-grid] input[type=file]');
    await files.nth(0).setInputFiles({ name: 'before.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: before });
    await files.nth(1).setInputFiles({ name: 'after.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: after });
    await page.locator('[data-testid=document-action-bar] button').first().click();
    await page.locator('[data-testid=document-result-card]').waitFor().catch(async error => {
      console.error(JSON.stringify({ errors, failedAssets, url: page.url(), body: (await page.locator('main').innerText()).slice(-2500) }));
      throw error;
    });
    assert.equal(await page.locator('[data-testid=document-tracked-download]').count(), 1);
    assert.equal(await page.locator('[data-testid=document-excel-download]').count(), 1);
    checks += 2;

    const reportEvent = page.waitForEvent('download');
    await page.locator('[data-testid=document-excel-download]').click();
    const reportDownload = await reportEvent;
    const reportFile = path.join(out, `${language}-report.xlsx`);
    await reportDownload.saveAs(reportFile);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(reportFile);
    assert.equal(workbook.worksheets[0].getCell('B2').value, 'before.docx');
    assert.equal(workbook.worksheets[0].getCell('B3').value, 'after.docx');
    const plain = value => typeof value === 'string' ? value : value?.richText?.map(run => run.text).join('');
    assert.ok(workbook.worksheets[1].getColumn(6).values.some(value => plain(value) === 'Alpha old'));
    assert.ok(workbook.worksheets[1].getColumn(7).values.some(value => plain(value) === 'Alpha new'));
    checks += 4;

    const event = page.waitForEvent('download');
    await page.locator('[data-testid=document-tracked-download]').click();
    const downloaded = await event;
    const filename = path.join(out, `${language}-tracked.docx`);
    await downloaded.saveAs(filename);
    const packageData = await JSZip.loadAsync(await fs.readFile(filename));
    const xml = await packageData.file('word/document.xml').async('string');
    assert.match(xml, /(?:\w+:)?delText[^>]*>old/);
    assert.match(xml, /(?:\w+:)?t[^>]*>new/);
    assert.match(xml, /(?:\w+:)?rPrChange/);
    assert.match(xml, /(?:\w+:)?pPrChange/);
    checks += 4;

    const projection = await page.evaluate(xml => {
      const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
      const doc = new DOMParser().parseFromString(xml, 'application/xml');
      const ancestors = (element, name) => {
        for (let p = element.parentElement; p; p = p.parentElement) if (p.namespaceURI === W && p.localName === name) return true;
        return false;
      };
      const paragraphs = Array.from(doc.getElementsByTagNameNS(W, 'body')[0].children).filter(e => e.localName === 'p');
      const text = reject => paragraphs.map(p => Array.from(p.getElementsByTagNameNS(W, '*')).filter(e => ['t', 'delText'].includes(e.localName) && !ancestors(e, reject ? 'ins' : 'del')).map(e => e.textContent).join('')).join('\n');
      const priorRun = doc.getElementsByTagNameNS(W, 'rPrChange')[0];
      const priorParagraph = doc.getElementsByTagNameNS(W, 'pPrChange')[0];
      const direct = (p, name) => Array.from(p.children).find(e => e.localName === name)?.getAttributeNS(W, 'val');
      return {
        accept: text(false),
        reject: text(true),
        beforeSize: priorRun.getElementsByTagNameNS(W, 'sz')[0].getAttributeNS(W, 'val'),
        afterSize: direct(priorRun.parentElement, 'sz'),
        beforeAlignment: priorParagraph.getElementsByTagNameNS(W, 'jc')[0].getAttributeNS(W, 'val'),
        afterAlignment: direct(priorParagraph.parentElement, 'jc'),
      };
    }, xml);
    assert.deepEqual(projection, { accept: 'Alpha new\nShared paragraph', reject: 'Alpha old\nShared paragraph', beforeSize: '20', afterSize: '40', beforeAlignment: 'left', afterAlignment: 'center' });
    checks += 1;

    await page.locator('[data-testid=document-view-result]').click();
    await page.getByText('Alpha', { exact: false }).first().waitFor();
    assert.ok((await page.locator('main').innerText()).includes('Shared paragraph'));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    checks += 2;
    const view = page.getByTestId('document-page-view');
    const beforePane = view.locator('[data-document-side=before][role=cell]');
    const afterPane = view.locator('[data-document-side=after][role=cell]');
    if (language === 'ko') {
      for (const side of ['after', 'before', 'after']) {
        await page.getByTestId('document-mobile-side').getByRole('button', { name: side === 'after' ? '수정 후' : '수정 전', exact: true }).click();
        assert.equal(await view.getAttribute('data-mobile-side'), side);
        assert.equal(await beforePane.first().isVisible(), side === 'before');
        assert.equal(await afterPane.first().isVisible(), side === 'after');
        checks += 3;
      }
    } else {
      assert.equal(await beforePane.first().isVisible(), true);
      assert.equal(await afterPane.first().isVisible(), true);
      checks += 2;
    }
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({ path: path.join(out, `${language}-result.png`), animations: 'disabled' });

    if (process.env.WORD_VISUAL_MATRIX === '1') {
      for (const width of [390, 1360]) for (const theme of ['light-coral', 'dark-coral']) {
        await page.setViewportSize({ width, height: 960 });
        for (let turns = 0; turns < 4 && await page.locator('html').getAttribute('data-theme') !== theme; turns++) await page.locator('.wl-theme-button').click();
        assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        await page.evaluate(() => { scrollTo(0, 0); return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
        await page.screenshot({ path: path.join(out, `${language}-${theme}-${width}.png`), fullPage: true, animations: 'disabled' });
        checks += 2;
      }
      await page.setViewportSize({ width: 1360, height: 960 });
      await page.emulateMedia({ media: 'print' });
      await page.evaluate(() => { scrollTo(0, 0); return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
      assert.ok((await page.locator('main').innerText()).includes('Shared paragraph'));
      await page.screenshot({ path: path.join(out, `${language}-print.png`), fullPage: true, animations: 'disabled' });
      await page.emulateMedia({ media: 'screen' });
      checks++;
    }

    if (process.env.EXPECT_STATIC === '1') {
      assert.equal(await page.evaluate(() => crossOriginIsolated), false);
      checks++;
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(failedAssets, []);
    assert.deepEqual(remoteAttempts.filter(url => !siteProviders.has(new URL(url).origin)), []);
    await fs.writeFile(path.join(out, `${language}-blocked-remote.json`), JSON.stringify(remoteAttempts.map(url => ({ url, status: 'BLOCKED' })), null, 2));
    checks += 3;
    await context.close();
  }
  console.log(`${checks} passed actual browser Word worker/web/tracked-XLSX/scoped-format checks`);
} finally {
  await browser.close();
  if (server) await server.close();
  await output.cleanup();
}
