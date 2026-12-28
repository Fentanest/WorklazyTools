import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeHeicToFile, HeicUnsupportedError, isHeicBuffer, isHeicFile } from '../../src/utils/heicDecode.ts';

function ftyp(major: string, compatible: string[], boxSize?: number, total = 32): Uint8Array {
  const bytes = new Uint8Array(Math.max(total, 16 + compatible.length * 4));
  const declared = boxSize ?? bytes.length;
  bytes[0] = (declared >>> 24) & 0xff; bytes[1] = (declared >>> 16) & 0xff;
  bytes[2] = (declared >>> 8) & 0xff; bytes[3] = declared & 0xff;
  bytes.set([0x66, 0x74, 0x79, 0x70], 4);
  bytes.set(Array.from(major, char => char.charCodeAt(0)), 8);
  bytes[12] = 0; bytes[13] = 0; bytes[14] = 0; bytes[15] = 0;
  compatible.forEach((brand, index) => {
    bytes.set(Array.from(brand, char => char.charCodeAt(0)), 16 + index * 4);
  });
  return bytes;
}

test('isHeicBuffer accepts major and compatible HEIF brands', () => {
  for (const brand of ['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1', 'heif', 'heim', 'heis']) {
    assert.equal(isHeicBuffer(ftyp(brand, [])), true, brand);
    assert.equal(isHeicBuffer(ftyp('isom', [brand])), true, `compatible ${brand}`);
  }
  assert.equal(isHeicBuffer(ftyp('heic', []).buffer), true);
});

test('isHeicBuffer rejects short, non-ftyp, non-HEIF and out-of-box brands', () => {
  assert.equal(isHeicBuffer(new Uint8Array(11)), false);
  assert.equal(isHeicBuffer(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0])), false);
  assert.equal(isHeicBuffer(ftyp('isom', ['iso2', 'mp41'])), false);
  assert.equal(isHeicBuffer(ftyp('isom', ['heic'], 16, 32)), false, 'compatible brand beyond ftyp boxSize');
  assert.equal(isHeicBuffer(ftyp('isom', ['heic'], 8, 32)), true, 'invalid boxSize scans whole buffer');
});

test('isHeicFile matches HEIC/HEIF extensions and MIME types', () => {
  for (const file of [
    { name: 'photo.heic', type: '' },
    { name: 'photo.HEIF', type: '' },
    { name: 'photo.bin', type: 'image/heic' },
    { name: 'photo.bin', type: 'IMAGE/HEIF' },
    { name: 'burst.bin', type: 'image/heic-sequence' },
    { name: 'burst.bin', type: 'image/heif-sequence' },
  ]) assert.equal(isHeicFile(file), true, JSON.stringify(file));
  for (const file of [
    { name: 'photo.jpg', type: 'image/jpeg' },
    { name: 'photo.png', type: 'image/png' },
    { name: 'photo.heic.txt', type: 'text/plain' },
    {},
  ]) assert.equal(isHeicFile(file), false, JSON.stringify(file));
});

interface DecodeStubs {
  file: File;
  closures: string[];
  canvasResets: number;
  imageFallback: boolean;
}

async function withDecodeEnvironment(
  options: { bitmap?: () => Promise<any>; imageWidth?: number; imageHeight?: number; failImage?: boolean },
  run: (stubs: DecodeStubs) => Promise<void>,
) {
  const saved = new Map<string, PropertyDescriptor | undefined>(
    ['createImageBitmap', 'document', 'Image', 'URL'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
  );
  const closures: string[] = [];
  const canvasResets: number[] = [];
  const bitmap = {
    width: options.imageWidth ?? 120,
    height: options.imageHeight ?? 80,
    close: () => closures.push('bitmap'),
  };
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      drawImage: (drawn: any) => {
        if (drawn === bitmap) closures.push('drawn-bitmap');
        else closures.push('drawn-image');
      },
    }),
    toBlob: (callback: (blob: Blob | null) => void, type?: string) => callback(new Blob(['encoded'], { type: type || 'image/jpeg' })),
    set width(value: number) { this._width = value; if (value === 1) canvasResets.push(1); },
    get width() { return this._width; },
    set height(value: number) { this._height = value; },
    get height() { return this._height; },
    _width: 0,
    _height: 0,
  };
  class StubImage {
    decoding = 'async';
    naturalWidth = options.imageWidth ?? 120;
    naturalHeight = options.imageHeight ?? 80;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(_value: string) {
      queueMicrotask(() => {
        if (options.failImage) this.onerror?.();
        else { closures.push('image-loaded'); this.onload?.(); }
      });
    }
  }
  const urls = { createObjectURL: () => 'blob:heic-test', revokeObjectURL: (url: string) => closures.push(`revoke:${url}`) };
  Object.defineProperty(globalThis, 'createImageBitmap', { configurable: true, value: options.bitmap ?? (async () => bitmap) });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => canvas } });
  Object.defineProperty(globalThis, 'Image', { configurable: true, value: StubImage });
  Object.defineProperty(globalThis, 'URL', { configurable: true, value: urls });
  try {
    await run({ file: new File([new Uint8Array([1, 2, 3])], 'IMG_0001.heic', { type: 'image/heic' }), closures, canvasResets, imageFallback: false });
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test('decodeHeicToFile converts a createImageBitmap result into the target format and closes the bitmap', async () => {
  await withDecodeEnvironment({}, async ({ file, closures }) => {
    const jpeg = await decodeHeicToFile(file);
    assert.equal(jpeg.name, 'IMG_0001.jpg');
    assert.equal(jpeg.type, 'image/jpeg');
    assert.equal(await jpeg.text(), 'encoded');
    assert.ok(closures.includes('drawn-bitmap'));
    assert.equal(closures.filter(item => item === 'bitmap').length, 1, 'bitmap.close called once');

    const png = await decodeHeicToFile(file, { targetMime: 'image/png', quality: 0.5 });
    assert.equal(png.name, 'IMG_0001.png');
    assert.equal(png.type, 'image/png');
  });
});

test('decodeHeicToFile falls back to the Image element when createImageBitmap fails', async () => {
  await withDecodeEnvironment({ bitmap: async () => { throw new Error('no bitmap decoder'); } }, async ({ file, closures }) => {
    const converted = await decodeHeicToFile(file);
    assert.equal(converted.name, 'IMG_0001.jpg');
    assert.equal(await converted.text(), 'encoded');
    assert.ok(closures.includes('image-loaded'));
    assert.ok(closures.includes('drawn-image'));
    assert.ok(closures.includes('revoke:blob:heic-test'));
  });
});

test('decodeHeicToFile throws HeicUnsupportedError when both decoders fail', async () => {
  await withDecodeEnvironment({ bitmap: async () => { throw new Error('no bitmap decoder'); }, failImage: true }, async ({ file }) => {
    await assert.rejects(() => decodeHeicToFile(file), (error: unknown) => {
      assert.ok(error instanceof HeicUnsupportedError);
      assert.equal((error as HeicUnsupportedError).code, 'HEIC_UNSUPPORTED');
      return true;
    });
  });
});

test('decodeHeicToFile releases zero-sized decodes before raising HeicUnsupportedError', async () => {
  await withDecodeEnvironment({ imageWidth: 0, imageHeight: 0 }, async ({ file, closures }) => {
    await assert.rejects(() => decodeHeicToFile(file), (error: unknown) => error instanceof HeicUnsupportedError);
    assert.equal(closures.filter(item => item === 'bitmap').length, 1, 'zero-sized bitmap closed');
    assert.equal(closures.filter(item => item === 'drawn-bitmap').length, 0);
  });
});
