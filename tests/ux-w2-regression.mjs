import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import ts from 'typescript';
import { startRecoveryServer } from './recovery-server.mjs';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distRoot = path.resolve(process.env.UX_W2_DIST || path.join(repositoryRoot, 'dist'));
const noticeFiles = [
  'src/features/video-studio/VideoStudioPage.tsx',
  'src/features/video-studio/VideoResultsSection.tsx',
  'src/features/audio-studio/AudioStudioPage.tsx',
  'src/features/document-markdown/DocumentMarkdownPage.tsx',
  'src/features/pdf-converter/DocumentPdfPanel.tsx',
  'src/features/pdf-editor/PdfConvertPanel.tsx',
];

let server;
let browser;

before(async () => {
  server = await startRecoveryServer({ root: distRoot, port: 0 });
  browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
});

after(async () => {
  await browser?.close();
  await server?.close();
});

async function openPage() {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    return /^https?:$/.test(url.protocol) && url.origin !== server.url ? route.abort() : route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(90_000);
  return { context, page };
}

async function waitForTool(page, toolId) {
  await page.waitForFunction((id) => document.querySelector(`#root [data-tool-page="${id}"]`) && !document.querySelector('.tool-route-loading'), toolId);
}

async function assertSingleNoticeIcon(page, pathName) {
  await page.goto(`${server.url}/ko/tools/${pathName}`, { waitUntil: 'domcontentloaded' });
  await waitForTool(page, pathName.split('/')[0]);
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="notice"]').length > 0);
  const notices = await page.evaluate(() => [...document.querySelectorAll('[data-slot="notice"]')].map((notice) => ({
    svg: notice.querySelectorAll('svg').length,
    text: notice.textContent?.trim().slice(0, 80),
  })));
  assert.ok(notices.length > 0, `${pathName} should render at least one UtilityNotice`);
  for (const notice of notices) {
    assert.equal(notice.svg, 1, `${pathName} notice should render one icon: ${JSON.stringify(notice)}`);
  }
}

function findDuplicateNoticeIcons(relativePath, source) {
  const sourceFile = ts.createSourceFile(relativePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const iconNames = new Set();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || statement.moduleSpecifier.text !== 'lucide-react') continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) iconNames.add(element.name.text);
    }
  }
  const duplicates = [];
  const visitIconChildren = (node, tagName) => {
    if (ts.isJsxSelfClosingElement(node) && iconNames.has(node.tagName.getText(sourceFile))) {
      duplicates.push(`${relativePath}: <${node.tagName.getText(sourceFile)}> inside UtilityNotice`);
      return;
    }
    if (ts.isJsxOpeningElement(node) && iconNames.has(node.tagName.getText(sourceFile))) {
      duplicates.push(`${relativePath}: <${node.tagName.getText(sourceFile)}> inside UtilityNotice`);
    }
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) {
      for (const child of node.children) visitIconChildren(child, tagName);
      return;
    }
    ts.forEachChild(node, (child) => visitIconChildren(child, tagName));
  };
  const visit = (node) => {
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText(sourceFile) === 'UtilityNotice') {
      for (const child of node.children) visitIconChildren(child, 'UtilityNotice');
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return duplicates;
}

test('owned UtilityNotice files keep icon prop as the single icon source', async () => {
  const duplicates = [];
  for (const relativePath of noticeFiles) {
    const source = await fs.readFile(path.join(repositoryRoot, relativePath), 'utf8');
    assert.match(source, /<UtilityNotice\b/, `${relativePath} should contain UtilityNotice blocks`);
    duplicates.push(...findDuplicateNoticeIcons(relativePath, source));
  }
  assert.deepEqual(duplicates, []);
});

test('UtilityNotice renders exactly one icon across real tool pages', async () => {
  const { context, page } = await openPage();
  try {
    for (const pathName of [
      'video-studio',
      'document-markdown',
      'pdf-converter/document-to-pdf',
      'audio-studio',
      'pdf-converter/pdf-to-document',
    ]) {
      await assertSingleNoticeIcon(page, pathName);
    }
  } finally {
    await context.close();
  }
});

test('hwp-editor idle ready startup progress collapses to a compact status strip', async () => {
  const { context, page } = await openPage();
  try {
    await page.goto(`${server.url}/ko/tools/hwp-editor/`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid="hwp-editor-shell"] iframe').waitFor();
    await page.waitForFunction(() => document.querySelector('.ui-operation-progress.ui-status-success')?.textContent?.includes('편집기를 사용할 수 있습니다'));
    await page.waitForFunction(() => document.querySelector('.ui-operation-progress.ui-status-success')?.getAttribute('data-quiet-success') === 'true');
    const initial = await page.evaluate(() => {
      const card = document.querySelector('.ui-operation-progress.ui-status-success');
      const track = card?.querySelector('.ui-operation-progress-track');
      const toggle = card?.querySelector('.ui-operation-log-toggle');
      const rect = card?.getBoundingClientRect();
      const trackRect = track?.getBoundingClientRect();
      return {
        text: card?.textContent || '',
        height: rect?.height ?? Infinity,
        trackWidth: trackRect?.width ?? Infinity,
        trackHeight: trackRect?.height ?? Infinity,
        expanded: toggle?.getAttribute('aria-expanded'),
        hasLog: Boolean(card?.querySelector('.ui-operation-log')),
      };
    });
    assert.ok(initial.text.includes('편집기를 사용할 수 있습니다'));
    assert.ok(initial.height <= 56, `quiet success card height ${initial.height}px must be <= 56px`);
    assert.ok(initial.trackWidth <= 1 && initial.trackHeight <= 1, `progress track must be visually hidden: ${initial.trackWidth}x${initial.trackHeight}`);
    assert.equal(initial.expanded, 'false');
    assert.equal(initial.hasLog, false);

    await page.locator('.ui-operation-progress.ui-status-success .ui-operation-log-toggle').click();
    await page.waitForFunction(() => {
      const card = document.querySelector('.ui-operation-progress.ui-status-success');
      const toggle = card?.querySelector('.ui-operation-log-toggle');
      const log = card?.querySelector('.ui-operation-log');
      return toggle?.getAttribute('aria-expanded') === 'true' && Boolean(log) && log.getBoundingClientRect().height > 0;
    });
  } finally {
    await context.close();
  }
});

test('payroll-calculator result card has no duplicate guide link', async () => {
  const { context, page } = await openPage();
  try {
    await page.goto(`${server.url}/ko/tools/payroll-calculator/`, { waitUntil: 'domcontentloaded' });
    await waitForTool(page, 'payroll-calculator');
    await page.locator('[data-testid="payroll-result"]').waitFor();
    const links = await page.evaluate(() => ({
      inResult: document.querySelectorAll('[data-testid="payroll-result"] a[href="#tool-guide-title"]').length,
      total: document.querySelectorAll('a[href="#tool-guide-title"]').length,
    }));
    assert.equal(links.inResult, 0, 'result card must not repeat the guide link');
    assert.equal(links.total, 1, 'page should keep only the canonical ToolIntro guide link');
  } finally {
    await context.close();
  }
});

test('office-editor and folder-compare keep a single privacy notice', async () => {
  const { context, page } = await openPage();
  try {
    await page.goto(`${server.url}/ko/tools/office-editor/`, { waitUntil: 'domcontentloaded' });
    await waitForTool(page, 'office-editor');
    const office = await page.evaluate(() => {
      const header = document.querySelector('[data-ui-component="page-header"]');
      return {
        privacy: document.querySelectorAll('.privacy-inline').length,
        headerPrivacy: header?.querySelectorAll('.privacy-inline').length ?? 0,
        pills: [...document.querySelectorAll('div')].filter((element) => element.textContent?.trim() === '파일 업로드 없이 편집').length,
      };
    });
    assert.equal(office.privacy, 1);
    assert.equal(office.headerPrivacy, 1);
    assert.equal(office.pills, 0);

    await page.goto(`${server.url}/ko/tools/folder-compare/`, { waitUntil: 'domcontentloaded' });
    await waitForTool(page, 'folder-compare');
    const folder = await page.evaluate(() => {
      const notices = [...document.querySelectorAll('[data-slot="notice"]')].map((notice) => notice.textContent || '');
      return {
        notices: notices.length,
        privacyNotices: notices.filter((text) => text.includes('읽기 전용') || text.includes('복사·변경·삭제')).length,
        privacyBanner: document.querySelectorAll('.privacy-inline').length,
      };
    });
    assert.equal(folder.notices, 0);
    assert.equal(folder.privacyNotices, 0);
    assert.equal(folder.privacyBanner, 1);
  } finally {
    await context.close();
  }
});

test('text-merger auxiliary sr-only file input is removed from tab order', async () => {
  const { context, page } = await openPage();
  try {
    await page.goto(`${server.url}/ko/tools/text-tools/`, { waitUntil: 'domcontentloaded' });
    await waitForTool(page, 'text-tools');
    await page.getByRole('button', { name: '파일·메모 병합' }).click();
    const input = page.locator('input[type="file"].sr-only[aria-label="텍스트 파일 불러오기"]');
    await input.waitFor();
    const tabIndex = await input.evaluate((element) => element.tabIndex);
    assert.equal(tabIndex, -1);
  } finally {
    await context.close();
  }
});
