import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectImage, ImageInputError } from '../../src/features/pdf-editor/imageInput.ts';
import { computeImagePdfPlacement, type ImagePdfLayoutOptions } from '../../src/features/pdf-editor/imagePdfLayout.ts';

function webpChunk(fourcc: string, payload: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(fourcc, 0, 4, 'ascii');
  head.writeUInt32LE(payload.length, 4);
  return Buffer.concat([head, payload, payload.length & 1 ? Buffer.from([0]) : Buffer.alloc(0)]);
}
function webpContainer(chunks: Buffer[]): ArrayBuffer {
  const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), ...chunks]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 4, 'ascii');
  head.writeUInt32LE(body.length, 4);
  const bytes = Buffer.concat([head, body]);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}
function vp8x(width: number, height: number): Buffer {
  const payload = Buffer.alloc(10);
  const w = width - 1, h = height - 1;
  payload[4] = w & 0xff; payload[5] = (w >> 8) & 0xff; payload[6] = (w >> 16) & 0xff;
  payload[7] = h & 0xff; payload[8] = (h >> 8) & 0xff; payload[9] = (h >> 16) & 0xff;
  return webpChunk('VP8X', payload);
}
function vp8Lossy(width: number, height: number): Buffer {
  const payload = Buffer.alloc(10);
  payload.set([0x10, 0x00, 0x00, 0x9d, 0x01, 0x2a], 0);
  payload.writeUInt16LE(width, 6); payload.writeUInt16LE(height, 8);
  return webpChunk('VP8 ', payload);
}
function vp8Lossless(width: number, height: number): Buffer {
  const payload = Buffer.alloc(5);
  payload[0] = 0x2f;
  payload.writeUInt32LE((width - 1) | ((height - 1) << 14), 1);
  return webpChunk('VP8L', payload);
}

test('WebP VP8X, VP8 and VP8L headers report dimensions, MIME and non-direct JPEG route', () => {
  for (const chunk of [vp8x(160, 100), vp8Lossy(160, 100), vp8Lossless(160, 100)]) {
    const meta = inspectImage(webpContainer([chunk]));
    assert.deepEqual(meta, { mime: 'image/webp', width: 160, height: 100, directJpeg: false });
  }
  assert.equal(inspectImage(webpContainer([vp8x(4000, 3000)])).width, 4000);
});

test('truncated or damaged WebP headers are rejected with metadata ImageInputError', () => {
  const complete = webpContainer([vp8x(160, 100)]);
  const truncated = new Uint8Array(complete).slice(0, complete.byteLength - 4);
  assert.throws(() => inspectImage(truncated.buffer), ImageInputError);
  assert.throws(() => inspectImage(webpContainer([webpChunk('VP8 ', Buffer.alloc(10))])), ImageInputError);
  assert.throws(() => inspectImage(webpContainer([webpChunk('VP8L', Buffer.from([0x2f, 0, 0, 0]))])), ImageInputError);
  assert.throws(() => inspectImage(webpContainer([webpChunk('VP8L', Buffer.from([0x00, 0, 0, 0, 0]))])), ImageInputError);
  assert.throws(() => inspectImage(webpContainer([vp8Lossy(0, 100)])), ImageInputError);
  assert.throws(() => inspectImage(webpContainer([webpChunk('VP8X', Buffer.alloc(6))])), ImageInputError);
  assert.throws(() => inspectImage(webpContainer([webpChunk('JUNK', Buffer.alloc(4))])), ImageInputError);
});

test('pageSize image preserves exact original point size with zero margin', () => {
  const placement = computeImagePdfPlacement(120, 75, {
    pageSize: 'image', orientation: 'landscape', margin: 'normal', fitMode: 'cover',
  });
  assert.deepEqual(placement, { pageWidth: 120, pageHeight: 75, drawX: 0, drawY: 0, drawWidth: 120, drawHeight: 75 });
});

test('A4 and Letter placement respects orientation, margin and contain/cover clipping', () => {
  const sizes = { a4: { short: 595.28, long: 841.89 }, letter: { short: 612, long: 792 } };
  const margins = { none: 0, narrow: 14, normal: 28 };
  for (const pageSize of ['a4', 'letter'] as const) {
    for (const orientation of ['auto', 'portrait', 'landscape'] as const) {
      for (const margin of ['none', 'narrow', 'normal'] as const) {
        for (const fitMode of ['contain', 'cover'] as const) {
          const layout: ImagePdfLayoutOptions = { pageSize, orientation, margin, fitMode };
          const p = computeImagePdfPlacement(120, 75, layout);
          const portrait = orientation === 'auto' ? false : orientation === 'portrait';
          assert.equal(p.pageWidth, portrait ? sizes[pageSize].short : sizes[pageSize].long);
          assert.equal(p.pageHeight, portrait ? sizes[pageSize].long : sizes[pageSize].short);
          const marginPt = margins[margin];
          const availW = p.pageWidth - marginPt * 2, availH = p.pageHeight - marginPt * 2;
          const scale = fitMode === 'cover' ? Math.max(availW / 120, availH / 75) : Math.min(availW / 120, availH / 75);
          assert.ok(Math.abs(p.drawWidth - 120 * scale) < 1e-9);
          assert.ok(Math.abs(p.drawHeight - 75 * scale) < 1e-9);
          assert.ok(Math.abs(p.drawX - (p.pageWidth - p.drawWidth) / 2) < 1e-9);
          assert.ok(Math.abs(p.drawY - (p.pageHeight - p.drawHeight) / 2) < 1e-9);
          assert.deepEqual(p.clipRect, fitMode === 'cover' ? { x: marginPt, y: marginPt, width: availW, height: availH } : undefined);
        }
      }
    }
  }
  const tall = computeImagePdfPlacement(75, 120, { pageSize: 'a4', orientation: 'auto', margin: 'normal', fitMode: 'contain' });
  assert.deepEqual([tall.pageWidth, tall.pageHeight], [595.28, 841.89]);
  const sample = computeImagePdfPlacement(120, 75, { pageSize: 'a4', orientation: 'portrait', margin: 'normal', fitMode: 'contain' });
  assert.ok(Math.abs(sample.drawWidth - 539.28) < 1e-9);
  assert.ok(Math.abs(sample.drawHeight - 337.05) < 1e-9);
  assert.ok(Math.abs(sample.drawX - 28) < 1e-9);
  assert.ok(Math.abs(sample.drawY - 252.42) < 1e-9);
});
