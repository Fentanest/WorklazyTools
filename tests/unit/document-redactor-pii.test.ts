import assert from 'node:assert/strict';
import test from 'node:test';
import {
  detectPiiFromPages, isValidRrnChecksum, luhnValid, maskPiiPreview, mergePiiMasks,
  multiplyTransform, textItemGeometry,
  type Matrix6, type PdfPageText, type PdfTextItem, type PdfViewportLike,
} from '../../src/features/document-redactor/piiDetector.ts';
import { commitMasks, emptyMaskHistory, maskExists, undoMasks } from '../../src/features/document-redactor/uiState.ts';

// PDF.js viewport transform for a 0-degree page: PDF Y-up -> canvas Y-down.
const viewport = (width = 400, height = 200, transform: Matrix6 = [1, 0, 0, -1, 0, height]): PdfViewportLike =>
  ({ transform, width, height });
const textItem = (str: string, x: number, baseline: number, size = 12, charWidth = 6): PdfTextItem => ({
  str,
  transform: [size, 0, 0, size, x, baseline],
  width: str.length * charWidth,
  height: size,
});
const page = (items: PdfTextItem[], view = viewport()): PdfPageText => ({ viewport: view, items });
const near = (actual: number, expected: number, tolerance = 0.005) =>
  assert.equal(Math.abs(actual - expected) <= tolerance, true, `${actual} is not within ${tolerance} of ${expected}`);

test('RRN detection validates birth date and supports strict legacy checksum', () => {
  assert.equal(isValidRrnChecksum('900101-1234568'), true);
  assert.equal(isValidRrnChecksum('900101-1234567'), false);
  const items = [textItem('900101-1234567 900101-1234568 901301-1234568', 20, 100)];
  const loose = detectPiiFromPages([page(items)], { strictRrn: false });
  const strict = detectPiiFromPages([page(items)], { strictRrn: true });
  assert.equal(loose.hasTextLayer, true);
  assert.equal(loose.suggestions.length, 2);
  assert.equal(strict.suggestions.length, 1);
  assert.equal(strict.suggestions[0].category, 'rrn');
  assert.equal(strict.suggestions[0].maskedPreview, '900101-1******');
});

test('phone, email and Luhn-checked card/account patterns are detected without plaintext storage', () => {
  assert.equal(luhnValid('4111-1111-1111-1111'), true);
  assert.equal(luhnValid('4111-1111-1111-1112'), false);
  const lines = [
    '010-1234-5678 02-123-4567',
    'abcd@example.com',
    '4111-1111-1111-1111 4111-1111-1111-1112',
    '110-123-456789',
  ];
  const result = detectPiiFromPages([page(lines.map((line, i) => textItem(line, 10, 40 + i * 20)))]);
  assert.deepEqual(result.suggestions.filter(item => item.category === 'phone').map(item => item.maskedPreview),
    ['010-****-5678', '02-***-4567']);
  assert.deepEqual(result.suggestions.filter(item => item.category === 'email').map(item => item.maskedPreview),
    ['ab***@example.com']);
  const financial = result.suggestions.filter(item => item.category === 'financial').map(item => item.maskedPreview).sort();
  assert.deepEqual(financial, ['110-***-******', '4111-****-****-1111'].sort());
  const serialized = JSON.stringify(result);
  for (const raw of ['010-1234-5678', '02-123-4567', 'abcd@example.com', '4111-1111-1111-1111', '110-123-456789'])
    assert.equal(serialized.includes(raw), false, `raw plaintext ${raw} leaked into suggestions`);
});

test('split PDF text items on one line join and produce a union bounding box', () => {
  const first = textItem('연락처 ', 10, 100);
  const parts = [first, textItem('010-', 70, 100), textItem('1234-5678', 94, 100)];
  const result = detectPiiFromPages([page(parts)]);
  assert.equal(result.suggestions.length, 1);
  const hit = result.suggestions[0];
  assert.equal(hit.category, 'phone');
  assert.equal(hit.maskedPreview, '010-****-5678');
  assert.equal(hit.rect.x < 70 / 400, true);
  assert.equal(hit.rect.x + hit.rect.w > 148 / 400, true);
  assert.equal(hit.rect.y > 0.40 && hit.rect.y < 0.46, true);
});

test('PDF viewport rotation and CropBox offset map text items into normalized coordinates', () => {
  // 90-degree clockwise page from a real 400x200 PDF (pdf-lib -> pdf.js transform).
  const item = textItem('010-1234-5678', 50, 150);
  const rotated = textItemGeometry(item, viewport(200, 400, [0, 1, 1, 0, 0, 0]));
  assert.ok(rotated);
  near(rotated.rect.x, 147.6 / 200);
  near(rotated.rect.w, 14.4 / 200);
  near(rotated.rect.y, 50 / 400);
  near(rotated.rect.h, 78 / 400);

  const cropped = textItemGeometry(textItem('abcd@example.com', 50, 100), viewport(350, 180, [1, 0, 0, -1, -50, 180]));
  assert.ok(cropped);
  near(cropped.rect.x, 0);
  near(cropped.rect.y, 68 / 180);
  near(cropped.rect.h, 14.4 / 180);
  near(cropped.rect.w, 96 / 350);
  assert.deepEqual(multiplyTransform([1, 0, 0, 1, 0, 0], [2, 0, 0, 2, 5, 6]), [2, 0, 0, 2, 5, 6]);
});

test('real PDF.js viewport and text content place the mask over the glyph body, not below the baseline', async () => {
  const { PDFDocument, StandardFonts } = await import('pdf-lib');
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const source = await PDFDocument.create();
  const font = await source.embedFont(StandardFonts.Helvetica);
  source.addPage([400, 200]).drawText('010-1234-5678', { x: 50, y: 150, size: 12, font });
  const doc = await pdfjs.getDocument({
    data: await source.save(),
    useWorkerFetch: false,
    isEvalSupported: false,
    verbosity: 0,
    standardFontDataUrl: new URL('../../node_modules/pdfjs-dist/standard_fonts/', import.meta.url).href,
  }).promise;
  try {
    const realPage = await doc.getPage(1);
    const vp = realPage.getViewport({ scale: 1 });
    assert.deepEqual(Array.from(vp.transform), [1, 0, 0, -1, 0, 200]);
    const content = await realPage.getTextContent();
    const items = content.items.filter((entry): entry is Extract<typeof entry, { str: string }> => 'str' in entry)
      .map(entry => ({
        str: entry.str,
        transform: entry.transform as Matrix6,
        width: entry.width,
        height: entry.height,
      }));
    const result = detectPiiFromPages([{ viewport: { transform: vp.transform as unknown as Matrix6, width: vp.width, height: vp.height }, items }]);
    assert.equal(result.suggestions.length, 1);
    assert.equal(result.suggestions[0].category, 'phone');
    const rect = result.suggestions[0].rect;
    const glyphTop = (200 - 150 - 12) / 200; // 0.19
    const baseline = (200 - 150) / 200; // 0.25
    assert.equal(rect.y < glyphTop, true, `top ${rect.y} must cover above glyph top ${glyphTop}`);
    near(rect.y, glyphTop, 0.01);
    assert.equal(rect.y + rect.h > baseline, true, `bottom ${rect.y + rect.h} must cover descenders past baseline ${baseline}`);
    await realPage.cleanup();
  }
  finally {
    await doc._transport.destroy();
  }
});

test('maskPiiPreview shows masked forms for every category', () => {
  assert.equal(maskPiiPreview('rrn', '900101-1234567'), '900101-1******');
  assert.equal(maskPiiPreview('phone', '010-1234-5678'), '010-****-5678');
  assert.equal(maskPiiPreview('email', 'abcd@example.com'), 'ab***@example.com');
  assert.equal(maskPiiPreview('financial', '4111-1111-1111-1111'), '4111-****-****-1111');
  assert.equal(maskPiiPreview('financial', '110-123-456789'), '110-***-******');
});

test('documents without a text layer report no text layer and no suggestions', () => {
  const empty = detectPiiFromPages([page([]), page([textItem('   ', 10, 50)])]);
  assert.deepEqual(empty, { hasTextLayer: false, suggestions: [] });
});

test('selected suggestions merge into one commit and never double-apply', () => {
  const scan = detectPiiFromPages([page([textItem('010-1234-5678 abcd@example.com', 20, 80)])]);
  assert.equal(scan.suggestions.length, 2);
  const all = new Set(scan.suggestions.map(item => item.id));
  const first = mergePiiMasks({}, scan.suggestions, all);
  assert.equal(first.added, 2);
  const history = commitMasks(emptyMaskHistory(), first.next);
  assert.equal(history.past.length, 1);
  const second = mergePiiMasks(history.present, scan.suggestions, all);
  assert.equal(second.added, 0);
  assert.deepEqual(second.next, history.present);
  // After undo or manual deletion, the same selection becomes applicable again.
  const afterUndo = undoMasks(history);
  assert.equal(mergePiiMasks(afterUndo.present, scan.suggestions, all).added, 2);
});

test('identical coordinates on different pages are tracked per page, not globally', () => {
  const item = textItem('010-1234-5678', 20, 80);
  const scan = detectPiiFromPages([page([item]), page([item])]);
  assert.equal(scan.suggestions.length, 2);
  const [first, second] = scan.suggestions;
  assert.deepEqual(first.rect, second.rect);
  const history = commitMasks(emptyMaskHistory(), mergePiiMasks({}, [first], new Set([first.id])).next);
  assert.equal(maskExists(history.present[first.pageIndex] ?? [], first.rect), true);
  assert.equal(maskExists(history.present[second.pageIndex] ?? [], second.rect), false);
});

test('real PDF label+PII substrings are 100% covered (0pt exposure) across 0/90/180/270-degree rotations', async () => {
  const { PDFDocument, StandardFonts, degrees } = await import('pdf-lib');
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const cases = [
    { text: 'RRN: 900101-1234567', pii: '900101-1234567', category: 'rrn', y: 500 },
    { text: 'Phone: 010-1234-5678', pii: '010-1234-5678', category: 'phone', y: 460 },
    { text: 'Email: user@example.com', pii: 'user@example.com', category: 'email', y: 420 },
    { text: 'Card: 4532-1234-5678-9014', pii: '4532-1234-5678-9014', category: 'financial', y: 380 },
  ] as const;
  const x = 60;
  const fontSize = 12;

  for (const rotation of [0, 90, 180, 270]) {
    const source = await PDFDocument.create();
    const font = await source.embedFont(StandardFonts.Helvetica);
    const pdfPage = source.addPage([595, 842]);
    if (rotation !== 0)
      pdfPage.setRotation(degrees(rotation));
    for (const entry of cases)
      pdfPage.drawText(entry.text, { x, y: entry.y, size: fontSize, font });

    const doc = await pdfjs.getDocument({
      data: await source.save(),
      useWorkerFetch: false,
      isEvalSupported: false,
      verbosity: 0,
      standardFontDataUrl: new URL('../../node_modules/pdfjs-dist/standard_fonts/', import.meta.url).href,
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
      const scan = detectPiiFromPages([
        { viewport: { transform: vp.transform as unknown as Matrix6, width: vp.width, height: vp.height }, items },
      ], { rrnMode: 'full' });
      assert.equal(scan.suggestions.length, cases.length, `rotation ${rotation}: expected ${cases.length} suggestions`);

      const [a, b, c, d, e, f] = vp.transform;
      for (const entry of cases) {
        const hit = scan.suggestions.find(suggestion => suggestion.category === entry.category);
        assert.equal(Boolean(hit), true, `rotation ${rotation}: missing ${entry.category}`);
        const rect = hit!.rect;
        const from = entry.text.indexOf(entry.pii);
        const startOffset = font.widthOfTextAtSize(entry.text.slice(0, from), fontSize);
        const subWidth = font.widthOfTextAtSize(entry.pii, fontSize);
        const corners = [
          [x + startOffset, entry.y - 0.2 * fontSize],
          [x + startOffset + subWidth, entry.y - 0.2 * fontSize],
          [x + startOffset, entry.y + fontSize],
          [x + startOffset + subWidth, entry.y + fontSize],
        ].map(([px, py]) => [(a * px + c * py + e) / vp.width, (b * px + d * py + f) / vp.height]);
        const targetX0 = Math.min(...corners.map(pt => pt[0]));
        const targetX1 = Math.max(...corners.map(pt => pt[0]));
        const targetY0 = Math.min(...corners.map(pt => pt[1]));
        const targetY1 = Math.max(...corners.map(pt => pt[1]));

        assert.equal(
          rect.x <= targetX0,
          true,
          `rot ${rotation} ${entry.category}: left exposed by ${((rect.x - targetX0) * vp.width).toFixed(2)}pt`,
        );
        assert.equal(
          rect.x + rect.w >= targetX1,
          true,
          `rot ${rotation} ${entry.category}: right exposed by ${((targetX1 - (rect.x + rect.w)) * vp.width).toFixed(2)}pt`,
        );
        assert.equal(
          rect.y <= targetY0,
          true,
          `rot ${rotation} ${entry.category}: top exposed by ${((rect.y - targetY0) * vp.height).toFixed(2)}pt`,
        );
        assert.equal(
          rect.y + rect.h >= targetY1,
          true,
          `rot ${rotation} ${entry.category}: bottom exposed by ${((targetY1 - (rect.y + rect.h)) * vp.height).toFixed(2)}pt`,
        );
      }
      await realPage.cleanup();
    }
    finally {
      await doc._transport.destroy();
    }
  }
});

test('split text items join along text advance direction on rotated 90/180/270-degree pages', async () => {
  const { PDFDocument, StandardFonts, degrees } = await import('pdf-lib');
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  for (const rotation of [90, 180, 270]) {
    const source = await PDFDocument.create();
    const regular = await source.embedFont(StandardFonts.Helvetica);
    const bold = await source.embedFont(StandardFonts.HelveticaBold);
    const pdfPage = source.addPage([400, 200]);
    pdfPage.setRotation(degrees(rotation));
    const part1 = '010-';
    const part2 = '1234-5678';
    const part1Width = regular.widthOfTextAtSize(part1, 12);
    pdfPage.drawText(part1, { x: 50, y: 120, size: 12, font: regular });
    pdfPage.drawText(part2, { x: 50 + part1Width, y: 120, size: 12, font: bold });

    const doc = await pdfjs.getDocument({
      data: await source.save(),
      useWorkerFetch: false,
      isEvalSupported: false,
      verbosity: 0,
      standardFontDataUrl: new URL('../../node_modules/pdfjs-dist/standard_fonts/', import.meta.url).href,
    }).promise;
    try {
      const realPage = await doc.getPage(1);
      const vp = realPage.getViewport({ scale: 1 });
      const content = await realPage.getTextContent();
      const items = content.items
        .filter((entry): entry is Extract<typeof entry, { str: string }> => 'str' in entry && entry.str.length > 0)
        .map(entry => ({
          str: entry.str,
          transform: entry.transform as Matrix6,
          width: entry.width,
          height: entry.height,
        }));
      assert.equal(items.length >= 2, true, `rotation ${rotation}: expected PDF.js to emit separate text items`);
      const scan = detectPiiFromPages([
        { viewport: { transform: vp.transform as unknown as Matrix6, width: vp.width, height: vp.height }, items },
      ]);
      assert.equal(scan.suggestions.length, 1, `rotation ${rotation}: split phone item must merge into 1 suggestion`);
      assert.equal(scan.suggestions[0].category, 'phone');
      assert.equal(scan.suggestions[0].maskedPreview, '010-****-5678');
      await realPage.cleanup();
    }
    finally {
      await doc._transport.destroy();
    }
  }
});
