import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_PHONE_MASK_MODE,
  DEFAULT_RRN_MASK_MODE,
  MAX_CUSTOM_WORDS,
  detectPiiFromPages,
  foldAsciiLower,
  isValidBiznoChecksum,
  isValidRrnChecksum,
  luhnValid,
  maskPiiPreview,
  parseCustomWords,
  type Matrix6,
  type PdfPageText,
  type PdfTextItem,
  type PdfViewportLike,
} from '../../src/features/document-redactor/piiDetector.ts';

const viewport = (width = 400, height = 200, transform: Matrix6 = [1, 0, 0, -1, 0, height]): PdfViewportLike =>
  ({ transform, width, height });
const textItem = (str: string, x: number, baseline: number, size = 12, charWidth = 6): PdfTextItem => ({
  str,
  transform: [size, 0, 0, size, x, baseline],
  width: str.length * charWidth,
  height: size,
});
const page = (items: PdfTextItem[], view = viewport()): PdfPageText => ({ viewport: view, items });
const near = (actual: number, expected: number, tolerance = 0.001) =>
  assert.equal(Math.abs(actual - expected) <= tolerance, true, `${actual} is not within ${tolerance} of ${expected}`);
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

function testGlyphWeight(ch: string): number {
  if (ch === '-' || ch === '.' || ch === ' ') return 0.55;
  if (ch >= 'A' && ch <= 'Z') return 1.15;
  return 1.0;
}

function expectedHorizontalMask(
  str: string,
  from: number,
  to: number,
  options: { x: number; size: number; charWidth: number; viewportWidth: number },
): { x0: number; x1: number } {
  let total = 0;
  let beforeStart = 0;
  let beforeEnd = 0;
  for (let i = 0; i < str.length; i++) {
    const weight = testGlyphWeight(str[i]);
    if (i < from) beforeStart += weight;
    if (i < to) beforeEnd += weight;
    total += weight;
  }
  const itemWidth = str.length * options.charWidth;
  const rawStartFrac = from / str.length;
  const rawEndFrac = to / str.length;
  const weightedStartFrac = beforeStart / total;
  const weightedEndFrac = beforeEnd / total;
  const interiorMargin = options.size * 0.35 / itemWidth;
  const startFrac = clamp01(Math.min(rawStartFrac, weightedStartFrac) - (from > 0 ? interiorMargin : 0));
  const endFrac = clamp01(Math.max(rawEndFrac, weightedEndFrac) + (to < str.length ? interiorMargin : 0));
  const padAlong = Math.max(1.5, options.size * 0.12);
  return {
    x0: (options.x + startFrac * itemWidth - padAlong) / options.viewportWidth,
    x1: (options.x + endFrac * itemWidth + padAlong) / options.viewportWidth,
  };
}

function assertCoversCharBox(rect: { x: number; y: number; w: number; h: number }, x0: number, x1: number, view: PdfViewportLike) {
  assert.equal(rect.x * view.width <= x0 + 1e-6, true, `mask left ${rect.x * view.width} exposes glyph start ${x0}`);
  assert.equal((rect.x + rect.w) * view.width >= x1 - 1e-6, true, `mask right ${(rect.x + rect.w) * view.width} exposes glyph end ${x1}`);
}

test('RRN partial masking covers full, rear7 default and rear6 ranges with unchanged boundary formula', () => {
  const raw = '900101-1234567';
  const view = viewport();
  const item = textItem(raw, 50, 100, 20, 10);
  const options = { x: 50, size: 20, charWidth: 10, viewportWidth: view.width };

  assert.equal(DEFAULT_RRN_MASK_MODE, 'rear7');
  const byDefault = detectPiiFromPages([page([item], view)]);
  const explicit = detectPiiFromPages([page([item], view)], { rrnMode: 'rear7' });
  assert.equal(byDefault.suggestions.length, 1);
  assert.equal(byDefault.suggestions[0].category, 'rrn');
  assert.deepEqual(byDefault.suggestions[0].rect, explicit.suggestions[0].rect);
  assert.equal(byDefault.suggestions[0].maskedPreview, '900101-1******');
  assert.equal(JSON.stringify(byDefault).includes(raw), false);

  const ranges = { full: [0, 14], rear7: [7, 14], rear6: [8, 14] } as const;
  const rects = {} as Record<keyof typeof ranges, { x: number; y: number; w: number; h: number }>;
  for (const mode of ['full', 'rear7', 'rear6'] as const) {
    const scan = detectPiiFromPages([page([item], view)], { rrnMode: mode });
    assert.equal(scan.suggestions.length, 1);
    const rect = scan.suggestions[0].rect;
    rects[mode] = rect;
    const [from, to] = ranges[mode];
    const targetX0 = 50 + from * 10;
    const targetX1 = 50 + to * 10;
    assertCoversCharBox(rect, targetX0, targetX1, view);
    const expected = expectedHorizontalMask(raw, from, to, options);
    near(rect.x, expected.x0, 0.0005);
    near(rect.x + rect.w, expected.x1, 0.0005);
    near(rect.y, 78 / 200, 0.0005);
    near(rect.h, 28 / 200, 0.0005);
    assert.equal(JSON.stringify(scan).includes(raw), false);
  }
  assert.equal(rects.full.x < rects.rear7.x, true);
  assert.equal(rects.rear7.x < rects.rear6.x, true);
  assert.equal(rects.rear6.x + rects.rear6.w > rects.rear7.x, true);
  assert.equal(Math.abs(rects.rear7.y - rects.rear6.y) < 1e-12, true);
});

test('split RRN text items mask only the trailing range and keep padding', () => {
  const view = viewport();
  const items = [
    textItem('900101', 20, 100, 12, 6),
    textItem('-', 56, 100, 12, 6),
    textItem('1234567', 62, 100, 12, 6),
  ];
  const rear7 = detectPiiFromPages([page(items, view)], { rrnMode: 'rear7' });
  assert.equal(rear7.suggestions.length, 1);
  const rect7 = rear7.suggestions[0].rect;
  assertCoversCharBox(rect7, 62, 62 + 42, view);
  near(rect7.x, (62 - 1.5) / 400, 0.0005);
  near(rect7.x + rect7.w, (104 + 1.5) / 400, 0.0005);
  assert.equal(JSON.stringify(rear7).includes('900101-1234567'), false);

  const rear6 = detectPiiFromPages([page(items, view)], { rrnMode: 'rear6' });
  assert.equal(rear6.suggestions.length, 1);
  const rect6 = rear6.suggestions[0].rect;
  assertCoversCharBox(rect6, 68, 104, view);
  near(rect6.x, (62 + (1 / 7 - 0.1) * 42 - 1.5) / 400, 0.0005);
  near(rect6.x + rect6.w, (104 + 1.5) / 400, 0.0005);
  assert.equal(rect7.x < rect6.x, true);

  const full = detectPiiFromPages([page(items, view)], { rrnMode: 'full' });
  assert.equal(full.suggestions.length, 1);
  assert.equal(full.suggestions[0].rect.x < rect7.x, true);
  assertCoversCharBox(full.suggestions[0].rect, 20, 104, view);
});

test('phone partial masking covers middle digits for every separator form and split items', () => {
  assert.equal(DEFAULT_PHONE_MASK_MODE, 'full');
  const cases = [
    { raw: '010-1234-5678', from: 4, to: 8 },
    { raw: '02-123-4567', from: 3, to: 6 },
    { raw: '010.1234.5678', from: 4, to: 8 },
    { raw: '010 1234 5678', from: 4, to: 8 },
    { raw: '01012345678', from: 3, to: 7 },
    { raw: '0212345678', from: 2, to: 6 },
    { raw: '021234567', from: 2, to: 5 },
    { raw: '070-9876-5432', from: 4, to: 8 },
  ] as const;
  const view = viewport();
  for (const entry of cases) {
    const item = textItem(entry.raw, 30, 100, 20, 10);
    const byDefault = detectPiiFromPages([page([item], view)]);
    const explicitFull = detectPiiFromPages([page([item], view)], { phoneMode: 'full' });
    assert.equal(byDefault.suggestions.length, 1, entry.raw);
    assert.equal(byDefault.suggestions.length, explicitFull.suggestions.length);
    assert.deepEqual(byDefault.suggestions[0].rect, explicitFull.suggestions[0].rect);

    const middle = detectPiiFromPages([page([item], view)], { phoneMode: 'middle' });
    assert.equal(middle.suggestions.length, 1, entry.raw);
    assert.equal(middle.suggestions[0].category, 'phone');
    const rect = middle.suggestions[0].rect;
    assertCoversCharBox(rect, 30 + entry.from * 10, 30 + entry.to * 10, view);
    const expected = expectedHorizontalMask(entry.raw, entry.from, entry.to, { x: 30, size: 20, charWidth: 10, viewportWidth: view.width });
    near(rect.x, expected.x0, 0.0005);
    near(rect.x + rect.w, expected.x1, 0.0005);
    near(rect.y, 78 / 200, 0.0005);
    near(rect.h, 28 / 200, 0.0005);
    const fullRect = explicitFull.suggestions[0].rect;
    assert.equal(rect.x >= fullRect.x - 1e-9, true, entry.raw);
    assert.equal(rect.x + rect.w <= fullRect.x + fullRect.w + 1e-9, true, entry.raw);
    assert.equal(rect.w < fullRect.w, true, entry.raw);
  }

  const splitItems = [
    textItem('010', 20, 100, 12, 6),
    textItem('-1234-', 38, 100, 12, 6),
    textItem('5678', 74, 100, 12, 6),
  ];
  const split = detectPiiFromPages([page(splitItems, view)], { phoneMode: 'middle' });
  assert.equal(split.suggestions.length, 1);
  assertCoversCharBox(split.suggestions[0].rect, 44, 68, view);
  const splitExpected = expectedHorizontalMask('-1234-', 1, 5, { x: 38, size: 12, charWidth: 6, viewportWidth: 400 });
  near(split.suggestions[0].rect.x, splitExpected.x0, 0.0005);
  near(split.suggestions[0].rect.x + split.suggestions[0].rect.w, splitExpected.x1, 0.0005);
  const splitFull = detectPiiFromPages([page(splitItems, view)], { phoneMode: 'full' });
  assert.equal(split.suggestions[0].rect.w < splitFull.suggestions[0].rect.w, true);
});

test('custom words parse with limits, match literal case-folded ASCII safely, and hide raw text', () => {
  assert.equal(MAX_CUSTOM_WORDS, 50);
  assert.deepEqual(parseCustomWords('   '), { words: [], ignoredShortCount: 0, ignoredLongCount: 0, truncatedCount: 0 });
  const long = 'a'.repeat(81);
  const parsed = parseCustomWords(`  Acme , acme, , x, 이름, ${long}\nBeta`);
  assert.deepEqual(parsed.words, ['Acme', '이름', 'Beta']);
  assert.equal(parsed.ignoredShortCount, 1);
  assert.equal(parsed.ignoredLongCount, 1);
  assert.equal(parsed.truncatedCount, 0);
  assert.deepEqual(parseCustomWords('홍길동\n김철수\n'), {
    words: ['홍길동', '김철수'],
    ignoredShortCount: 0,
    ignoredLongCount: 0,
    truncatedCount: 0,
  });
  assert.deepEqual(parseCustomWords('홍길동, '), {
    words: ['홍길동'],
    ignoredShortCount: 0,
    ignoredLongCount: 0,
    truncatedCount: 0,
  });
  assert.deepEqual(parseCustomWords('홍길동,,,김철수'), {
    words: ['홍길동', '김철수'],
    ignoredShortCount: 0,
    ignoredLongCount: 0,
    truncatedCount: 0,
  });
  assert.deepEqual(parseCustomWords('홍길동\nx\n'), {
    words: ['홍길동'],
    ignoredShortCount: 1,
    ignoredLongCount: 0,
    truncatedCount: 0,
  });
  assert.deepEqual(parseCustomWords([' Alpha ', 'alpha', '베타', 'z', '']), {
    words: ['Alpha', '베타'],
    ignoredShortCount: 1,
    ignoredLongCount: 0,
    truncatedCount: 0,
  });
  const many = Array.from({ length: 55 }, (_, index) => `w${String(index).padStart(2, '0')}`);
  const truncated = parseCustomWords(many);
  assert.equal(truncated.words.length, 50);
  assert.equal(truncated.truncatedCount, 5);
  assert.equal(truncated.words[49], 'w49');

  assert.equal(foldAsciiLower('İA[Z'), 'İa[z');
  assert.equal(foldAsciiLower('İA[Z').length, 4);
  assert.equal(foldAsciiLower('ß'), 'ß');

  const view = viewport();
  const specialWords = ['(주)테스트 [1.0]+', 'a.b*c?'];
  const specialText = '(주)테스트 [1.0]+ axbxc? a.b*c?';
  const special = detectPiiFromPages([page([textItem(specialText, 10, 100)], view)], { customWords: specialWords });
  assert.equal(special.suggestions.length, 2);
  assert.deepEqual(special.suggestions.map(item => item.category), ['custom', 'custom']);
  assert.deepEqual(special.suggestions.map(item => item.maskedPreview), [
    maskPiiPreview('custom', specialWords[0]),
    maskPiiPreview('custom', specialWords[1]),
  ]);
  for (const item of special.suggestions) {
    assert.equal(item.maskedPreview.includes('테스트'), false);
    assert.equal(item.maskedPreview.includes('a.b*c?'), false);
  }

  const indexedText = 'İ ACME acme';
  const indexed = detectPiiFromPages([page([textItem(indexedText, 20, 100, 12, 6)], view)], { customWords: ['Acme'] });
  assert.equal(indexed.suggestions.length, 2);
  assert.deepEqual(indexed.suggestions.map(item => item.maskedPreview), ['A***', 'a***']);
  assertCoversCharBox(indexed.suggestions[0].rect, 20 + 2 * 6, 20 + 6 * 6, view);

  assert.equal(maskPiiPreview('custom', '(주)테스트 [1.0]+'), '(' + '*'.repeat(Array.from('(주)테스트 [1.0]+').length - 1));
  assert.equal(maskPiiPreview('custom', '😀abc'), '😀***');
  assert.equal(maskPiiPreview('custom', 'a'), '*');
  assert.equal(maskPiiPreview('custom', ''), '*');

  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  for (const relative of ['src/features/document-redactor/DocumentRedactorPage.tsx', 'src/features/document-redactor/PiiSuggestionPanel.tsx']) {
    const source = fs.readFileSync(path.join(root, relative), 'utf8');
    assert.equal(/localStorage|sessionStorage/.test(source), false, `${relative} must not use browser storage`);
  }
  const storageKeys = ['localStorage', 'sessionStorage'] as const;
  const saved = storageKeys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  const trap = new Proxy({}, {
    get() { throw new Error('unexpected storage access'); },
    set() { throw new Error('unexpected storage access'); },
  });
  for (const key of storageKeys) Object.defineProperty(globalThis, key, { value: trap, configurable: true, writable: true });
  try {
    const scan = detectPiiFromPages([page([textItem('ACME', 10, 100)], view)], { customWords: ['acme'] });
    assert.equal(scan.suggestions.length, 1);
  }
  finally {
    storageKeys.forEach((key, index) => {
      const descriptor = saved[index];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    });
  }
});

test('custom words overlap built-in matches without dropping either side unless fully contained', () => {
  const view = viewport();

  const prefix = detectPiiFromPages(
    [page([textItem('900101-1234567', 50, 100, 20, 10)], view)],
    { customWords: ['900101'] },
  );
  assert.deepEqual(prefix.suggestions.map(item => item.category), ['rrn', 'custom']);
  assert.deepEqual(prefix.suggestions.map(item => item.maskedPreview), ['900101-1******', '9*****']);
  assertCoversCharBox(prefix.suggestions[0].rect, 120, 190, view);
  assertCoversCharBox(prefix.suggestions[1].rect, 50, 110, view);
  assert.equal(JSON.stringify(prefix).includes('900101-1234567'), false);

  const words = detectPiiFromPages(
    [page([textItem('주소 서울시 강남구 역삼동', 10, 100, 12, 6)], view)],
    { customWords: ['서울시 강남구', '강남구 역삼동'] },
  );
  assert.equal(words.suggestions.length, 2);
  assert.deepEqual(words.suggestions.map(item => item.category), ['custom', 'custom']);
  assert.deepEqual(words.suggestions.map(item => item.maskedPreview), ['서******', '강******']);

  const phone = detectPiiFromPages(
    [page([textItem('010-1234-5678', 30, 100, 20, 10)], view)],
    { phoneMode: 'middle', customWords: ['010-1234-5678'] },
  );
  assert.deepEqual(phone.suggestions.map(item => item.category), ['phone', 'custom']);
  assert.deepEqual(phone.suggestions.map(item => item.maskedPreview), ['010-****-5678', '0************']);
  assertCoversCharBox(phone.suggestions[0].rect, 70, 110, view);
  assertCoversCharBox(phone.suggestions[1].rect, 30, 160, view);

  const rrnLead = detectPiiFromPages(
    [page([textItem('주민번호 900101-1234567', 10, 100, 12, 6)], view)],
    { rrnMode: 'rear7', customWords: ['주민번호 900101'] },
  );
  assert.deepEqual(rrnLead.suggestions.map(item => item.category), ['custom', 'rrn']);
  assert.deepEqual(rrnLead.suggestions.map(item => item.maskedPreview), ['주**********', '900101-1******']);

  const phoneLead = detectPiiFromPages(
    [page([textItem('홍길동 010-1234-5678', 10, 100, 12, 6)], view)],
    { customWords: ['홍길동 010'] },
  );
  assert.deepEqual(phoneLead.suggestions.map(item => item.category), ['custom', 'phone']);
  assert.deepEqual(phoneLead.suggestions.map(item => item.maskedPreview), ['홍******', '010-****-5678']);

  const contained = detectPiiFromPages(
    [page([textItem('900101-1234567', 50, 100, 20, 10)], view)],
    { rrnMode: 'rear7', customWords: ['1234567'] },
  );
  assert.equal(contained.suggestions.length, 1);
  assert.equal(contained.suggestions[0].category, 'rrn');
  assertCoversCharBox(contained.suggestions[0].rect, 120, 190, view);
});

test('business registration numbers are opt-in and require the national tax checksum', () => {
  assert.equal(isValidBiznoChecksum('220-81-62517'), true);
  assert.equal(isValidBiznoChecksum('124-81-00998'), true);
  assert.equal(isValidBiznoChecksum('120-81-47521'), true);
  assert.equal(isValidBiznoChecksum('220-81-62518'), false);
  assert.equal(isValidBiznoChecksum('2208162517'), true);

  const view = viewport();
  for (const options of [{}, { includeBizno: false }]) {
    const off = detectPiiFromPages([page([textItem('220-81-62517', 10, 60)], view)], options);
    assert.equal(off.suggestions.filter(item => item.category === 'bizno').length, 0);
    assert.equal(off.suggestions.length, 1);
    assert.equal(off.suggestions[0].category, 'financial');
  }

  const valid = ['220-81-62517', '124-81-00998', '120-81-47521'];
  const on = detectPiiFromPages([
    page(valid.map((value, index) => textItem(value, 10, 40 + index * 20)), view),
  ], { includeBizno: true });
  assert.equal(on.suggestions.length, valid.length);
  assert.deepEqual(on.suggestions.map(item => item.category), ['bizno', 'bizno', 'bizno']);
  assert.deepEqual(on.suggestions.map(item => item.maskedPreview).sort(), ['120-**-*****', '124-**-*****', '220-**-*****']);

  const wrong = detectPiiFromPages([page([textItem('220-81-62518', 10, 60)], view)], { includeBizno: true });
  assert.equal(wrong.suggestions.filter(item => item.category === 'bizno').length, 0);
  assert.equal(maskPiiPreview('bizno', '123-45-67890'), '123-**-*****');
});

test('existing piiDetector exports keep H15 four-category behavior', () => {
  assert.equal(isValidRrnChecksum('900101-1234568'), true);
  assert.equal(isValidRrnChecksum('900101-1234567'), false);
  assert.equal(luhnValid('4111-1111-1111-1111'), true);
  assert.equal(luhnValid('4111-1111-1111-1112'), false);
  assert.equal(maskPiiPreview('rrn', '900101-1234567'), '900101-1******');
  assert.equal(maskPiiPreview('phone', '010-1234-5678'), '010-****-5678');
  assert.equal(maskPiiPreview('email', 'abcd@example.com'), 'ab***@example.com');
  assert.equal(maskPiiPreview('financial', '4111-1111-1111-1111'), '4111-****-****-1111');
  assert.equal(maskPiiPreview('financial', '110-123-456789'), '110-***-******');
});

test('real PDF rotated pages cover partial RRN and phone targets with zero exposure', async () => {
  const { PDFDocument, StandardFonts, degrees } = await import('pdf-lib');
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const standardFontDataUrl = new URL('../../node_modules/pdfjs-dist/standard_fonts/', import.meta.url).href;

  for (const rotation of [0, 90, 180, 270]) {
    const source = await PDFDocument.create();
    const regular = await source.embedFont(StandardFonts.Helvetica);
    const bold = await source.embedFont(StandardFonts.HelveticaBold);
    const pdfPage = source.addPage([595, 842]);
    if (rotation !== 0)
      pdfPage.setRotation(degrees(rotation));
    const size = 12;
    const x = 60;
    const rrnY = 500;
    const phoneY = 450;
    const rrnPrefix = 'RRN: 900101-';
    const rrnTail = '1234567';
    const rrnTailX = x + regular.widthOfTextAtSize(rrnPrefix, size);
    pdfPage.drawText(rrnPrefix, { x, y: rrnY, size, font: regular });
    pdfPage.drawText(rrnTail, { x: rrnTailX, y: rrnY, size, font: bold });
    const phonePrefix = 'Phone: 010-';
    const phoneTail = '1234-5678';
    const phoneTailX = x + regular.widthOfTextAtSize(phonePrefix, size);
    pdfPage.drawText(phonePrefix, { x, y: phoneY, size, font: regular });
    pdfPage.drawText(phoneTail, { x: phoneTailX, y: phoneY, size, font: bold });

    const doc = await pdfjs.getDocument({
      data: await source.save(),
      useWorkerFetch: false,
      isEvalSupported: false,
      verbosity: 0,
      standardFontDataUrl,
    }).promise;
    try {
      const realPage = await doc.getPage(1);
      const vp = realPage.getViewport({ scale: 1 });
      const content = await realPage.getTextContent();
      const items = content.items
        .filter((entry): entry is Extract<typeof entry, { str: string }> => 'str' in entry)
        .map(entry => ({
          str: entry.str,
          transform: entry.transform as Matrix6,
          width: entry.width,
          height: entry.height,
        }));
      const pages = [{ viewport: { transform: vp.transform as unknown as Matrix6, width: vp.width, height: vp.height }, items }];
      const [a, b, c, d, e, f] = vp.transform;
      const project = (px: number, py: number) => [
        (a * px + c * py + e) / vp.width,
        (b * px + d * py + f) / vp.height,
      ] as const;
      const assertTargetCovered = (rect: { x: number; y: number; w: number; h: number }, x0: number, x1: number, y: number, label: string) => {
        const corners = [
          [x0, y - 0.2 * size],
          [x1, y - 0.2 * size],
          [x0, y + size],
          [x1, y + size],
        ].map(([px, py]) => project(px, py));
        const tx0 = Math.min(...corners.map(point => point[0]));
        const tx1 = Math.max(...corners.map(point => point[0]));
        const ty0 = Math.min(...corners.map(point => point[1]));
        const ty1 = Math.max(...corners.map(point => point[1]));
        assert.equal(rect.x <= tx0, true, `rotation ${rotation} ${label}: left exposed by ${((rect.x - tx0) * vp.width).toFixed(2)}pt`);
        assert.equal(rect.x + rect.w >= tx1, true, `rotation ${rotation} ${label}: right exposed by ${((tx1 - (rect.x + rect.w)) * vp.width).toFixed(2)}pt`);
        assert.equal(rect.y <= ty0, true, `rotation ${rotation} ${label}: top exposed by ${((rect.y - ty0) * vp.height).toFixed(2)}pt`);
        assert.equal(rect.y + rect.h >= ty1, true, `rotation ${rotation} ${label}: bottom exposed by ${((ty1 - (rect.y + rect.h)) * vp.height).toFixed(2)}pt`);
      };

      const fullScan = detectPiiFromPages(pages, { rrnMode: 'full', phoneMode: 'full' });
      assert.equal(fullScan.suggestions.length, 2, `rotation ${rotation}: full scan`);
      const rrnFull = fullScan.suggestions.find(item => item.category === 'rrn');
      const phoneFull = fullScan.suggestions.find(item => item.category === 'phone');
      assert.ok(rrnFull && phoneFull);
      const rrnRawX = rrnTailX - regular.widthOfTextAtSize('900101-', size);
      const rrnEndX = rrnTailX + bold.widthOfTextAtSize(rrnTail, size);
      const phoneRawX = phoneTailX - regular.widthOfTextAtSize('010-', size);
      const phoneEndX = phoneTailX + bold.widthOfTextAtSize(phoneTail, size);
      assertTargetCovered(rrnFull.rect, rrnRawX, rrnEndX, rrnY, 'rrn full');
      assertTargetCovered(phoneFull.rect, phoneRawX, phoneEndX, phoneY, 'phone full');

      const partialScan = detectPiiFromPages(pages, { rrnMode: 'rear7', phoneMode: 'middle' });
      assert.equal(partialScan.suggestions.length, 2, `rotation ${rotation}: partial scan`);
      const rrnRear7 = partialScan.suggestions.find(item => item.category === 'rrn');
      const phoneMiddle = partialScan.suggestions.find(item => item.category === 'phone');
      assert.ok(rrnRear7 && phoneMiddle);
      assertTargetCovered(rrnRear7.rect, rrnTailX, rrnEndX, rrnY, 'rrn rear7');
      assertTargetCovered(phoneMiddle.rect, phoneTailX, phoneTailX + bold.widthOfTextAtSize('1234', size), phoneY, 'phone middle');
      const area = (rect: { w: number; h: number }) => rect.w * rect.h;
      assert.equal(area(rrnRear7.rect) < area(rrnFull.rect), true, `rotation ${rotation}: rrn partial must be smaller`);
      assert.equal(area(phoneMiddle.rect) < area(phoneFull.rect), true, `rotation ${rotation}: phone partial must be smaller`);

      const rear6Scan = detectPiiFromPages(pages, { rrnMode: 'rear6' });
      assert.equal(rear6Scan.suggestions.length, 2, `rotation ${rotation}: rear6 scan`);
      const rrnRear6 = rear6Scan.suggestions.find(item => item.category === 'rrn');
      assert.ok(rrnRear6);
      const rear6StartX = rrnTailX + bold.widthOfTextAtSize('1', size);
      assertTargetCovered(rrnRear6.rect, rear6StartX, rrnEndX, rrnY, 'rrn rear6');
      assert.equal(area(rrnRear6.rect) < area(rrnRear7.rect), true, `rotation ${rotation}: rear6 smaller than rear7`);

      const serialized = JSON.stringify(partialScan);
      assert.equal(serialized.includes('900101-1234567'), false, `rotation ${rotation}: raw RRN leaked`);
      assert.equal(serialized.includes('010-1234-5678'), false, `rotation ${rotation}: raw phone leaked`);
      await realPage.cleanup();
    }
    finally {
      await doc._transport.destroy();
    }
  }
});
