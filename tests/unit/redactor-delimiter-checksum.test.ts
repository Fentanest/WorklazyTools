import assert from 'node:assert/strict';
import test from 'node:test';
import {
  detectPiiFromPages,
  isValidRrnChecksum,
  maskPiiPreview,
  type Matrix6,
  type PdfPageText,
  type PdfTextItem,
  type PdfViewportLike,
} from '../../src/features/document-redactor/piiDetector.ts';

const viewport = (width = 400, height = 200): PdfViewportLike =>
  ({ transform: [1, 0, 0, -1, 0, height] as Matrix6, width, height });
const textItem = (str: string, x: number, baseline: number, size = 20, charWidth = 10): PdfTextItem => ({
  str,
  transform: [size, 0, 0, size, x, baseline] as Matrix6,
  width: str.length * charWidth,
  height: size,
});
const page = (items: PdfTextItem[], view = viewport()): PdfPageText => ({ viewport: view, items });
const near = (actual: number, expected: number, tolerance = 0.0005) =>
  assert.equal(Math.abs(actual - expected) <= tolerance, true, `${actual} is not within ${tolerance} of ${expected}`);
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

function expectedHorizontalMask(str: string, from: number, to: number, x: number, charWidth: number, size: number, viewportWidth: number): { x0: number; x1: number } {
  const widthOf = (ch: string) => (ch === '-' || ch === ' ' || ch === '–' ? 0.55 : 1.0);
  let total = 0;
  let beforeStart = 0;
  let beforeEnd = 0;
  for (let i = 0; i < str.length; i++) {
    const weight = widthOf(str[i]);
    if (i < from) beforeStart += weight;
    if (i < to) beforeEnd += weight;
    total += weight;
  }
  const itemWidth = str.length * charWidth;
  const rawStartFrac = from / str.length;
  const rawEndFrac = to / str.length;
  const weightedStartFrac = beforeStart / total;
  const weightedEndFrac = beforeEnd / total;
  const interiorMargin = size * 0.35 / itemWidth;
  const startFrac = clamp01(Math.min(rawStartFrac, weightedStartFrac) - (from > 0 ? interiorMargin : 0));
  const endFrac = clamp01(Math.max(rawEndFrac, weightedEndFrac) + (to < str.length ? interiorMargin : 0));
  const padAlong = Math.max(1.5, size * 0.12);
  return {
    x0: (x + startFrac * itemWidth - padAlong) / viewportWidth,
    x1: (x + endFrac * itemWidth + padAlong) / viewportWidth,
  };
}

function assertRrnMasks(raw: string, separator: string) {
  const view = viewport();
  const item = textItem(raw, 50, 100, 20, 10);
  for (const mode of ['rear7', 'rear6'] as const) {
    const scan = detectPiiFromPages([page([item], view)], { rrnMode: mode, strictRrn: false });
    assert.equal(scan.suggestions.length, 1, `${separator} ${mode}`);
    assert.equal(scan.suggestions[0].category, 'rrn', `${separator} ${mode}`);
    const from = mode === 'rear7' ? 7 : 8;
    const expected = expectedHorizontalMask(raw, from, raw.length, 50, 10, 20, view.width);
    near(scan.suggestions[0].rect.x, expected.x0);
    near(scan.suggestions[0].rect.x + scan.suggestions[0].rect.w, expected.x1);
    near(scan.suggestions[0].rect.y, 78 / 200);
    near(scan.suggestions[0].rect.h, 28 / 200);
    assert.equal(scan.suggestions[0].maskedPreview.includes(raw.slice(from + 1)), false);
    assert.equal(JSON.stringify(scan).includes(raw), false);
  }
}

test('hyphen, single space and en-dash RRNs with valid checksum are detected with exact partial mask boxes', () => {
  assert.equal(isValidRrnChecksum('900101-1234568'), true);
  assert.equal(isValidRrnChecksum('900101 1234568'), true);
  assert.equal(isValidRrnChecksum('900101–1234568'), true);
  assert.equal(isValidRrnChecksum('900101 5123450'), true);

  for (const separator of ['-', ' ', '–']) {
    assertRrnMasks(`900101${separator}1234568`, separator);
    const foreigner = `900101${separator}5123450`;
    const scan = detectPiiFromPages([page([textItem(foreigner, 30, 100)], viewport())], { strictRrn: false });
    assert.equal(scan.suggestions.length, 1, `foreigner ${separator}`);
    assert.equal(scan.suggestions[0].category, 'rrn');
    assert.equal(maskPiiPreview('rrn', foreigner), `900101${separator}5******`);
  }
  assert.equal(maskPiiPreview('rrn', '900101 1234568'), '900101 1******');
  assert.equal(maskPiiPreview('rrn', '900101–1234568'), '900101–1******');
});

test('tilde separator and failed checksum with space or en-dash are never detected as RRN', () => {
  const view = viewport();
  const candidates = ['900101~1234568', '900101 1234567', '900101–1234567', '900101 5123451', '900101–5123451'];
  for (const raw of candidates) {
    const scan = detectPiiFromPages([page([textItem(raw, 20, 100)], view)], { strictRrn: false });
    assert.equal(scan.suggestions.length, 0, `${raw} must not match`);
  }
});

test('business registration numbers require a consistent allowed separator and valid checksum', () => {
  const view = viewport();
  const valid = ['220-81-62517', '220 81 62517', '220–81–62517', '124 81 00998', '120–81–47521'];
  for (const raw of valid) {
    const scan = detectPiiFromPages([page([textItem(raw, 10, 60)], view)], { includeBizno: true });
    const bizno = scan.suggestions.filter(item => item.category === 'bizno');
    assert.equal(bizno.length, 1, raw);
    assert.equal(bizno[0].maskedPreview, raw.replace(/\d/g, (digit, index) => (index < 3 ? digit : '*')));
  }
  assert.equal(maskPiiPreview('bizno', '220 81 62517'), '220 ** *****');
  assert.equal(maskPiiPreview('bizno', '220–81–62517'), '220–**–*****');

  const blocked = ['220~81~62517', '220 81 62518', '220–81–62518', '220-81 62517', '220–81-62517'];
  for (const raw of blocked) {
    const scan = detectPiiFromPages([page([textItem(raw, 10, 60)], view)], { includeBizno: true });
    assert.equal(scan.suggestions.filter(item => item.category === 'bizno').length, 0, raw);
  }
});
