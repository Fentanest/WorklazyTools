import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import initRhwp, { HwpDocument } from '@rhwp/core';

import {
  buildPageOverlayTargets,
  extractTableColumnHeader,
  parseHwpParagraphLocation,
} from '../../src/features/document-compare/pageView/changeTargets.ts';
import { extractHwpPageViewData, renderHwpPageSvg } from '../../src/features/hwp-compare/hwpPageViewCore.ts';
import type { WordCompareResult } from '../../src/features/excel-merger/types.ts';

const SAMPLE_DIRECTORY = new URL('../../../_captures/opus-design-doccompare-20261210/samples/', import.meta.url);
const BEFORE_FILE = new URL('hwp-wide-table-before.hwp', SAMPLE_DIRECTORY);
const AFTER_FILE = new URL('hwp-wide-table-after.hwp', SAMPLE_DIRECTORY);
const samplesAvailable = fs.existsSync(BEFORE_FILE) && fs.existsSync(AFTER_FILE);

const wasm = fs.readFileSync(new URL('../../node_modules/@rhwp/core/rhwp_bg.wasm', import.meta.url));
(globalThis as unknown as { measureTextWidth: (font: string, text: string) => number }).measureTextWidth = (_font, text) => Array.from(String(text)).length * 8;
await initRhwp({ module_or_path: wasm });

// The comparison result comes from the real HWP worker bundle, the same path the
// result page uses, so the targets under test are the ones the product builds.
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'doccompare-pageview-hwp-'));
const bundle = path.join(temporary, 'hwp-compare-worker.mjs');
const wasmPlugin = {
  name: 'rhwp-wasm-bytes',
  setup(input: any) {
    input.onResolve({ filter: /^@rhwp\/core\/rhwp_bg\.wasm\?url$/ }, () => ({ path: 'rhwp_bg.wasm', namespace: 'rhwp-wasm' }));
    input.onLoad({ filter: /.*/, namespace: 'rhwp-wasm' }, () => ({
      contents: `const b = Buffer.from(${JSON.stringify(fs.readFileSync('node_modules/@rhwp/core/rhwp_bg.wasm').toString('base64'))}, 'base64'); export default new Uint8Array(b.buffer, b.byteOffset, b.byteLength);`,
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
  plugins: [wasmPlugin],
});
const messages: any[] = [];
const previousSelf = (globalThis as any).self;
const worker = { postMessage: (message: any) => messages.push(message), onmessage: null as any };
(globalThis as any).self = worker;
await import(pathToFileURL(bundle).href);

test.after(() => {
  (globalThis as any).self = previousSelf;
  fs.rmSync(temporary, { recursive: true, force: true });
});

function arrayBufferOf(bytes: Uint8Array) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function compareSample(): Promise<WordCompareResult> {
  messages.length = 0;
  const before = fs.readFileSync(BEFORE_FILE);
  const after = fs.readFileSync(AFTER_FILE);
  await worker.onmessage({
    data: {
      pairs: [{ beforeName: 'hwp-wide-table-before.hwp', afterName: 'hwp-wide-table-after.hwp', beforeBuffer: arrayBufferOf(before), afterBuffer: arrayBufferOf(after) }],
      options: { formatting: false, tables: true, metadata: false },
      language: 'ko',
    },
  });
  const message = messages.at(-1);
  assert.equal(message.type, 'result', JSON.stringify(message));
  return message.result[0].result as WordCompareResult;
}

function openSample(file: URL) {
  return new HwpDocument(new Uint8Array(fs.readFileSync(file)));
}

function assertBoxes(actual: Array<{ page: number; x: number; y: number; w: number; h: number }> | undefined, expected: Array<{ page: number; x: number; y: number; w: number; h: number }>) {
  assert.ok(actual, 'boxes are missing');
  assert.equal(actual.length, expected.length);
  actual.forEach((box, index) => {
    assert.equal(box.page, expected[index].page);
    for (const key of ['x', 'y', 'w', 'h'] as const) {
      assert.ok(Math.abs(box[key] - expected[index][key]) < 1e-6, `${key}: ${box[key]} != ${expected[index][key]}`);
    }
  });
}

test('Original Page View C1: HWP targets and rhwp page boxes', async (t) => {
  if (!samplesAvailable) {
    t.skip('시안 표본(_captures/opus-design-doccompare-20261210/samples)이 없는 환경이라 건너뜁니다.');
    return;
  }
  const result = await compareSample();
  assert.equal(result.summary.changed, 9);
  const targets = buildPageOverlayTargets(result.views.document, result.tables);
  assert.equal(targets.length, 9);

  await t.test('location labels and column headers come from the real document', () => {
    assert.deepEqual(parseHwpParagraphLocation('제1구역 3문단'), { section: 0, paragraphIndex: 2 });
    assert.deepEqual(parseHwpParagraphLocation('Section 1, paragraph 3'), { section: 0, paragraphIndex: 2 });
    // A container label only names its parent paragraph at the end; that must not
    // be mistaken for the container paragraph itself.
    assert.equal(parseHwpParagraphLocation('글상자 1 2문단 (제1구역 5문단 안)'), undefined);
    assert.equal(extractTableColumnHeader(result.tables[0].before, 2), '변경 금액');
    assert.equal(extractTableColumnHeader(result.tables[1].before, 1), '품명');
    assert.equal(extractTableColumnHeader(result.tables[1].before, 15), '분기별 집행(%) · 3분기');
  });

  await t.test('one target per changed paragraph and per changed table cell', () => {
    assert.deepEqual(targets.map((target) => target.number), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const paragraph = targets[0];
    assert.equal(paragraph.id, 'block:2');
    assert.equal(paragraph.where, 'paragraph');
    assert.equal(paragraph.label, '제1구역 3문단');
    assert.deepEqual(paragraph.sourceRef, {
      where: 'paragraph',
      beforeLocation: '제1구역 3문단',
      afterLocation: '제1구역 3문단',
      beforeSection: 0,
      beforeParagraphIndex: 2,
      afterSection: 0,
      afterParagraphIndex: 2,
    });
    assert.equal(paragraph.beforeText, '2. 변경 내역은 12월 20일까지 공무팀에 제출한다.');
    assert.equal(paragraph.afterText, '2. 변경 내역은 12월 24일까지 공무팀에 제출하고, 협력사 확인을 받는다.');

    const cells = targets.slice(1);
    assert.deepEqual(
      cells.map((target) => {
        const ref = target.sourceRef;
        assert.equal(ref.where, 'cell');
        return [ref.where === 'cell' ? ref.tableIndex : -1, ref.where === 'cell' ? ref.beforeRow : -1, ref.where === 'cell' ? ref.beforeCol : -1];
      }),
      [[0, 2, 2], [0, 2, 3], [0, 3, 2], [0, 3, 3], [1, 4, 1], [1, 21, 4], [1, 38, 20], [1, 51, 15]],
    );
    assert.equal(cells[0].label, '표 1 3행 3열');
    assert.equal(cells[0].header, '변경 금액');
    assert.equal(cells[4].label, '표 2 5행 2열');
    assert.equal(cells[4].header, '품명');
    assert.equal(cells[7].header, '분기별 집행(%) · 3분기');
  });

  const beforeDoc = openSample(BEFORE_FILE);
  const afterDoc = openSample(AFTER_FILE);
  try {
    const data = extractHwpPageViewData(beforeDoc, afterDoc, targets, 'ko');

    await t.test('page sizes are read from both documents', () => {
      assert.equal(data.beforePages.length, 8);
      assert.equal(data.afterPages.length, 8);
      for (const page of [...data.beforePages, ...data.afterPages]) {
        assert.equal(page.width, 1122.5);
        assert.equal(page.height, 793.7);
      }
      assert.deepEqual(data.beforePages.map((page) => page.page), [0, 1, 2, 3, 4, 5, 6, 7]);
    });

    await t.test('the changed paragraph is boxed on page 1 of each side', () => {
      assertBoxes(data.boxes.before['block:2'], [{ page: 0, x: 56.7, y: 156.1, w: 305.7, h: 13.3 }]);
      assertBoxes(data.boxes.after['block:2'], [{ page: 0, x: 56.7, y: 156.1, w: 446.6, h: 13.3 }]);
      assert.deepEqual(data.pageNumbers['block:2'], { before: 0, after: 0 });
    });

    await t.test('changed cells are matched by row and column on their real pages', () => {
      assertBoxes(data.boxes.before['cell:4:0:2:2'], [{ page: 0, x: 307.1, y: 236.7, w: 126.7, h: 17.1 }]);
      assertBoxes(data.boxes.after['cell:4:0:2:2'], [{ page: 0, x: 307.1, y: 236.7, w: 126.7, h: 17.1 }]);
      assertBoxes(data.boxes.before['cell:6:1:4:1'], [{ page: 1, x: 95.1, y: 236.7, w: 94.6, h: 59.8 }]);
      assertBoxes(data.boxes.before['cell:6:1:21:4'], [{ page: 3, x: 291.1, y: 296.4, w: 32.3, h: 59.8 }]);
      assertBoxes(data.boxes.before['cell:6:1:38:20'], [{ page: 5, x: 958.9, y: 356.2, w: 71.5, h: 59.8 }]);
      // 표 2 · 52행 16열 is on the 8th page (0-based page 7); cellIdx restarts per
      // page fragment, so matching by row/column is what finds it.
      assertBoxes(data.boxes.before['cell:6:1:51:15'], [{ page: 7, x: 767.5, y: 176.9, w: 34.6, h: 59.8 }]);
      assert.deepEqual(data.pageNumbers['cell:6:1:51:15'], { before: 7, after: 7 });
    });

    await t.test('every change finds a page on both sides', () => {
      assert.deepEqual(
        targets.map((target) => data.pageNumbers[target.id]),
        [
          { before: 0, after: 0 },
          { before: 0, after: 0 },
          { before: 0, after: 0 },
          { before: 0, after: 0 },
          { before: 0, after: 0 },
          { before: 1, after: 1 },
          { before: 3, after: 3 },
          { before: 5, after: 5 },
          { before: 7, after: 7 },
        ],
      );
      for (const target of targets) {
        assert.equal(data.boxes.before[target.id].length, 1, target.id);
        assert.equal(data.boxes.after[target.id].length, 1, target.id);
      }
    });

    await t.test('only the requested page is rendered', () => {
      const page = renderHwpPageSvg(beforeDoc, 7, 'ko');
      assert.equal(page.width, 1122.5);
      assert.equal(page.height, 793.7);
      assert.ok(page.svg.trimStart().startsWith('<svg'), 'renderPageSvg must return an SVG document');
      assert.ok(page.svg.includes('</svg>'));
      const first = renderHwpPageSvg(afterDoc, 0, 'ko');
      assert.ok(first.svg.trimStart().startsWith('<svg'));
    });
  } finally {
    beforeDoc.free();
    afterDoc.free();
  }
});
