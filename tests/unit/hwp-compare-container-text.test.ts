import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const TEXTBOX_TEXT_BEFORE_SHA256 = '3e44d6a67a1ea2b146c24d104c902ce79d0d194b133840fa77e41fd91b3aee09';
const TEXTBOX_TEXT_AFTER_SHA256 = 'fab783da4918de7fd7e5ec5040ab52a9b67f601982b5345281f287254566536d';
const CAPTION_BEFORE_SHA256 = '98e404df1f68231175f72edf576c235d2cafd7e9d3bc9fd10035c43834574636';
const CAPTION_AFTER_SHA256 = '6309a0f5b05d78fa3f265aaaef8468d8cec598673dabb36f8f5eef721a6d5605';
const NOTE_TAB_BEFORE_SHA256 = '1991665edf68f26d5fbdd31c17bf0d8b3714f5f36677557508739bbcc5949a40';
const NOTE_TAB_AFTER_SHA256 = 'b337425e04090939633faf145754367523a50563ffe9a9f47f274445f430099d';
const SPAN_BEFORE_SHA256 = '16d15c83583d0f930a45b4181f97d471b05ea7485e76db4b097fe8e4100a9a06';
const SPAN_AFTER_SHA256 = '602a0432ec091f6a1676cd2236a5cba9dd02639187552686d36424c7be3eab7e';

function pinnedFixture(relativePath: string, expectedSha256: string) {
  const encoded = fs.readFileSync(new URL(relativePath, import.meta.url), 'utf8');
  const bytes = Buffer.from(encoded.replace(/\s/g, ''), 'base64');
  assert.equal(createHash('sha256').update(bytes).digest('hex'), expectedSha256, `pinned fixture hash mismatch: ${relativePath}`);
  return bytes;
}

function arrayBufferOf(bytes: Uint8Array) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

const textboxBefore = pinnedFixture('../fixtures/document-compare/hwp-textbox-text-before.hwp.b64', TEXTBOX_TEXT_BEFORE_SHA256);
const textboxAfter = pinnedFixture('../fixtures/document-compare/hwp-textbox-text-after.hwp.b64', TEXTBOX_TEXT_AFTER_SHA256);
const captionBefore = pinnedFixture('../fixtures/document-compare/hwp-caption-before.hwp.b64', CAPTION_BEFORE_SHA256);
const captionAfter = pinnedFixture('../fixtures/document-compare/hwp-caption-after.hwp.b64', CAPTION_AFTER_SHA256);
const noteTabBefore = pinnedFixture('../fixtures/document-compare/hwp-note-tab-before.hwp.b64', NOTE_TAB_BEFORE_SHA256);
const noteTabAfter = pinnedFixture('../fixtures/document-compare/hwp-note-tab-after.hwp.b64', NOTE_TAB_AFTER_SHA256);
const spanBefore = pinnedFixture('../fixtures/document-compare/hwp-span-table-before.hwp.b64', SPAN_BEFORE_SHA256);
const spanAfter = pinnedFixture('../fixtures/document-compare/hwp-span-table-after.hwp.b64', SPAN_AFTER_SHA256);

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hwp-compare-container-text-'));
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

async function runPair(beforeBytes: Uint8Array, afterBytes: Uint8Array, names = { beforeName: 'container-before.hwp', afterName: 'container-after.hwp' }, options: any = { formatting: true, tables: true, metadata: true }) {
  messages.length = 0;
  await worker.onmessage({
    data: {
      pairs: [{
        beforeName: names.beforeName,
        afterName: names.afterName,
        beforeBuffer: arrayBufferOf(beforeBytes),
        afterBuffer: arrayBufferOf(afterBytes),
      }],
      options,
      language: 'ko',
    },
  });
  return messages.at(-1);
}

test('text inside a text box is compared and its location names the text box paragraph', async () => {
  const message = await runPair(textboxBefore, textboxAfter, { beforeName: 'textbox-text-before.hwp', afterName: 'textbox-text-after.hwp' });
  assert.equal(message.type, 'result', JSON.stringify(message));
  const result = message.result[0].result;

  const change = result.changes.find((item: any) => item.after.includes('ANCHOR'));
  assert.ok(change, JSON.stringify(result.changes));
  assert.equal(change.before, '');
  assert.equal(change.after, 'ANCHOR');
  assert.match(change.location, /글상자 1 \d+문단/, change.location);
  assert.match(change.location, /제1구역 1문단/, change.location);
});

test('text inside a table caption is compared and its location names the caption paragraph', async () => {
  const message = await runPair(captionBefore, captionAfter, { beforeName: 'caption-before.hwp', afterName: 'caption-after.hwp' });
  assert.equal(message.type, 'result', JSON.stringify(message));
  const result = message.result[0].result;

  const change = result.changes.find((item: any) => item.after.includes('B 캡션 바뀜'));
  assert.ok(change, JSON.stringify(result.changes));
  assert.equal(change.before, 'B 캡션');
  assert.equal(change.after, 'B 캡션 바뀜');
  assert.match(change.location, /표 \d+ 캡션 1문단/, change.location);
});

test('text-box text is compared even when the tables option is off', async () => {
  // Text-box text is body content, so it must still be compared without the table option.
  const message = await runPair(textboxBefore, textboxAfter, { beforeName: 'textbox-text-before.hwp', afterName: 'textbox-text-after.hwp' }, { formatting: false, tables: false, metadata: false });
  assert.equal(message.type, 'result', JSON.stringify(message));
  const result = message.result[0].result;
  const change = result.changes.find((item: any) => item.after.includes('ANCHOR'));
  assert.ok(change, JSON.stringify(result.changes));
});

test('a footnote text containing a tab is compared instead of failing the structure stage', async () => {
  const message = await runPair(noteTabBefore, noteTabAfter, { beforeName: 'note-tab-before.hwp', afterName: 'note-tab-after.hwp' });
  assert.equal(message.type, 'result', JSON.stringify(message));
  const result = message.result[0].result;

  const change = result.changes.find((item: any) => item.section === 'note' && item.after.includes('바뀜'));
  assert.ok(change, JSON.stringify(result.changes));
  assert.match(change.before, /\t/, 'the tab in the note text is kept');
  assert.match(change.after, /바뀜/);
});

test('a table that spans pages keeps model cell numbers and reports only the changed cell', async () => {
  const message = await runPair(spanBefore, spanAfter, { beforeName: 'span-before.hwp', afterName: 'span-after.hwp' });
  assert.equal(message.type, 'result', JSON.stringify(message));
  const result = message.result[0].result;

  assert.equal(result.changes.length, 1, JSON.stringify(result.changes));
  const change = result.changes[0];
  assert.equal(change.section, 'table');
  assert.equal(change.before, '55행 2열');
  assert.equal(change.after, '55행 2열 바뀜');
  assert.match(change.location, /표 1 55행 2열/, change.location);
});
