import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const NESTED_BEFORE_SHA256 = 'b49a231ef552632d93b288bd80a52e751ea281fdf1308521ebc963a81b20eaa5';
const NESTED_AFTER_SHA256 = '475f4b4549c428f988867d1971b71c676d72fbb081ecd337e4cf0fdcfd4a02e6';
const HEADER_BEFORE_SHA256 = 'a6a613e2ed2f8f4357a222bae8c9ca19746531654b49fa8dcf9252e62be70874';
const HEADER_AFTER_SHA256 = '5a86d2094aecc8b67ecac50346c45981d6fad9d91d3eb83b8f2aaa1c1657510d';
const TEXTBOX_BEFORE_SHA256 = 'fab783da4918de7fd7e5ec5040ab52a9b67f601982b5345281f287254566536d';
const TEXTBOX_AFTER_SHA256 = 'e37d84bf230020b9a96cbaa8e41969f31744b5f094bedb7545121a8bb14f6765';

function pinnedFixture(relativePath: string, expectedSha256: string) {
  const encoded = fs.readFileSync(new URL(relativePath, import.meta.url), 'utf8');
  const bytes = Buffer.from(encoded.replace(/\s/g, ''), 'base64');
  assert.equal(createHash('sha256').update(bytes).digest('hex'), expectedSha256, `pinned fixture hash mismatch: ${relativePath}`);
  return bytes;
}

function arrayBufferOf(bytes: Uint8Array) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

const before = pinnedFixture('../fixtures/document-compare/hwp-nested-table-before.hwp.b64', NESTED_BEFORE_SHA256);
const after = pinnedFixture('../fixtures/document-compare/hwp-nested-table-after.hwp.b64', NESTED_AFTER_SHA256);
const headerBefore = pinnedFixture('../fixtures/document-compare/hwp-header-table-before.hwp.b64', HEADER_BEFORE_SHA256);
const headerAfter = pinnedFixture('../fixtures/document-compare/hwp-header-table-after.hwp.b64', HEADER_AFTER_SHA256);
const textboxBefore = pinnedFixture('../fixtures/document-compare/hwp-textbox-table-before.hwp.b64', TEXTBOX_BEFORE_SHA256);
const textboxAfter = pinnedFixture('../fixtures/document-compare/hwp-textbox-table-after.hwp.b64', TEXTBOX_AFTER_SHA256);

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hwp-compare-nested-table-'));
const bundle = path.join(directory, 'worker.mjs');
const wasmPath = path.resolve('node_modules/@rhwp/core/rhwp_bg.wasm');
// The worker imports the wasm URL; in node the bytes are handed to initRhwp instead of fetched.
const wasmBytesPlugin = {
  name: 'rhwp-wasm-bytes',
  setup(build: any) {
    build.onResolve({ filter: /^@rhwp\/core\/rhwp_bg\.wasm\?url$/ }, () => ({ path: 'rhwp_bg.wasm', namespace: 'rhwp-wasm' }));
    build.onLoad({ filter: /.*/, namespace: 'rhwp-wasm' }, () => ({
      contents: `const b = Buffer.from(${JSON.stringify(fs.readFileSync(wasmPath).toString('base64'))}, 'base64'); export default new Uint8Array(b.buffer, b.byteOffset, b.byteLength);`,
      loader: 'js',
    }));
  },
};
await build({
  stdin: { contents: 'import "./src/features/hwp-compare/hwp-compare.worker.ts";', resolveDir: process.cwd(), loader: 'ts' },
  outfile: bundle,
  bundle: true,
  platform: 'node',
  format: 'esm',
  logLevel: 'silent',
  plugins: [wasmBytesPlugin],
});

const messages: any[] = [];
const previousSelf = (globalThis as any).self;
const worker = { postMessage: (message: any) => messages.push(message), onmessage: null as any };
(globalThis as any).self = worker;
await import(pathToFileURL(bundle).href);

test.after(() => {
  (globalThis as any).self = previousSelf;
  fs.rmSync(directory, { recursive: true, force: true });
});

async function runPair(beforeBytes: Uint8Array, afterBytes: Uint8Array, names = { beforeName: 'nested-before.hwp', afterName: 'nested-after.hwp' }) {
  messages.length = 0;
  await worker.onmessage({
    data: {
      pairs: [{
        beforeName: names.beforeName,
        afterName: names.afterName,
        beforeBuffer: arrayBufferOf(beforeBytes),
        afterBuffer: arrayBufferOf(afterBytes),
      }],
      options: { formatting: true, tables: true, metadata: true },
      language: 'ko',
    },
  });
  return messages.at(-1);
}

test('a table inside a body table cell is read by its cell path and its changed cell is compared', async () => {
  const message = await runPair(before, after);
  assert.equal(message.type, 'result', JSON.stringify(message));
  const result = message.result[0].result;

  assert.equal(result.tables.length, 2, 'the outer body table and the nested table are both compared');
  const nested = result.tables.find((table: any) => table.beforeIndex === 1 && table.afterIndex === 1);
  assert.ok(nested, 'the nested table is a separate comparison table');
  assert.equal(nested.kind, 'changed');

  const change = result.changes.find((item: any) => item.section === 'table' && item.after.includes('안쪽 가 바뀜'));
  assert.ok(change, JSON.stringify(result.changes));
  assert.equal(change.before, '안쪽 가');
  assert.equal(change.after, '안쪽 가 바뀜');

  const outer = result.views.document.find((item: any) => item.blockType === 'table' && item.before.startsWith('바깥 가'));
  assert.ok(outer, 'the outer table text is part of the comparison');
  assert.match(outer.before, /바깥 나/);
  assert.doesNotMatch(outer.before, /안쪽/, 'the outer cell text does not duplicate the nested table text');

  const innerView = result.views.document.find((item: any) => item.blockType === 'table' && item.before.includes('안쪽 가'));
  assert.ok(innerView, 'the nested table block is placed right after the outer table block');
  assert.match(innerView.beforeLocation, /표 2 \(바깥 표 1 안, 1행 2열 칸\)/);
});

test('a truncated HWP fails in the open stage with the file name and logs the original error', async () => {
  const logged: unknown[][] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => { logged.push(args); };
  try {
    const message = await runPair(before.subarray(0, 200), after);
    assert.equal(message.type, 'error', JSON.stringify(message));
    assert.equal(message.error.stage, 'open');
    assert.match(message.error.message, /nested-before\.hwp/);
    assert.match(message.error.message, /HWP 문서를 읽지 못했습니다/);
    assert.doesNotMatch(message.error.message, /Invalid CFB|FileHeader/);
    const entry = logged.find((args) => String(args[0]).includes('stage=open') && String(args[0]).includes('nested-before.hwp'));
    assert.ok(entry, 'the developer console keeps the open-stage error');
    assert.match(String(entry[1]), /Invalid CFB|FileHeader/);
  } finally {
    console.error = originalError;
  }
});

test('a header table is read from the header/footer address and its changed cell is compared', async () => {
  const message = await runPair(headerBefore, headerAfter, { beforeName: 'header-before.hwp', afterName: 'header-after.hwp' });
  assert.equal(message.type, 'result', JSON.stringify(message));
  const result = message.result[0].result;

  const change = result.changes.find((item: any) => item.section === 'headerFooter' && item.after.includes('머리 가 바뀜'));
  assert.ok(change, JSON.stringify(result.changes));
  assert.match(change.before, /머리 가/);
  assert.match(change.after, /머리 나/);

  const view = result.views.headerFooter.find((item: any) => item.after.includes('머리 가 바뀜'));
  assert.ok(view, 'the header table record is part of the header/footer comparison');
  assert.match(view.beforeLocation, /1구역 머리말 표 1/);
  assert.match(view.afterLocation, /1구역 머리말 표 1/);
});

test('a table inside a text box is read by its stable path and its changed cell is compared', async () => {
  const message = await runPair(textboxBefore, textboxAfter, { beforeName: 'textbox-before.hwp', afterName: 'textbox-after.hwp' });
  assert.equal(message.type, 'result', JSON.stringify(message));
  const result = message.result[0].result;

  const change = result.changes.find((item: any) => item.section === 'table' && item.after.includes('바뀜'));
  assert.ok(change, JSON.stringify(result.changes));
  assert.equal(change.before, 'BOX');
  assert.equal(change.after, 'BOX 바뀜');

  const view = result.views.document.find((item: any) => item.blockType === 'table');
  assert.ok(view, 'the text-box table is part of the body comparison');
  assert.match(view.beforeLocation, /글상자 안/);
  assert.match(view.afterLocation, /글상자 안/);
});
