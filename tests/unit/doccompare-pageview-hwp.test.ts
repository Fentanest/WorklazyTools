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
import {
  extractHwpPageViewData,
  readHwpPageDimensions,
  renderHwpPageSvg,
} from '../../src/features/hwp-compare/hwpPageViewCore.ts';
import type {
  WordCompareResult,
  WordDocumentViewItem,
  WordTableCell,
  WordTableComparison,
} from '../../src/features/excel-merger/types.ts';

const FIXTURE_FILE = new URL('../fixtures/document-converters/rich.hwp', import.meta.url);
const SAMPLE_DIRECTORY = new URL('../../../_captures/opus-design-doccompare-20261210/samples/', import.meta.url);
const BEFORE_FILE = new URL('hwp-wide-table-before.hwp', SAMPLE_DIRECTORY);
const AFTER_FILE = new URL('hwp-wide-table-after.hwp', SAMPLE_DIRECTORY);
const samplesAvailable = fs.existsSync(BEFORE_FILE) && fs.existsSync(AFTER_FILE);

const wasm = fs.readFileSync(new URL('../../node_modules/@rhwp/core/rhwp_bg.wasm', import.meta.url));
(globalThis as unknown as { measureTextWidth: (font: string, text: string) => number }).measureTextWidth = (_font, text) => Array.from(String(text)).length * 8;
await initRhwp({ module_or_path: wasm });

function arrayBufferOf(bytes: Uint8Array) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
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

function cell(text: string, location: string): WordTableCell {
  return { text, format: '', location, segments: [], comments: [] };
}

const COLUMN_HEADERS: WordTableCell[][] = [
  ['구분', '품명', '분기별 집행(%)', '', ''].map((text, index) => cell(text, `머리글 1행 ${index + 1}열`)),
  ['', '', '1분기', '2분기', '3분기'].map((text, index) => cell(text, `머리글 2행 ${index + 1}열`)),
];

const TABLE_ITEMS: WordDocumentViewItem[] = [
  {
    kind: 'changed',
    section: 'body',
    blockType: 'paragraph',
    beforeLocation: '제1구역 1문단',
    afterLocation: '제1구역 1문단',
    before: '가',
    after: '나',
    segments: [{ type: 'deleted', text: '가' }, { type: 'added', text: '나' }],
    comments: [],
  },
  {
    kind: 'changed',
    section: 'body',
    blockType: 'table',
    tableIndex: 0,
    beforeLocation: '표 1',
    afterLocation: '표 1',
    before: '',
    after: '',
    segments: [],
    comments: [],
  },
];

const TABLE: WordTableComparison = {
  index: 0,
  kind: 'changed',
  beforeIndex: 0,
  afterIndex: 0,
  before: [[cell('가', '표 1 1행 1열'), cell('나', '표 1 1행 2열')], [cell('다', '표 1 2행 1열'), cell('라', '표 1 2행 2열')]],
  after: [[cell('가', '표 1 1행 1열'), cell('마', '표 1 1행 2열')], [cell('다', '표 1 2행 1열'), cell('라', '표 1 2행 2열')]],
  rowPairs: [{ beforeIndex: 0, afterIndex: 0 }, { beforeIndex: 1, afterIndex: 1 }],
  columnPairs: [{ beforeIndex: 0, afterIndex: 0 }, { beforeIndex: 1, afterIndex: 1 }],
  beforeKinds: [['unchanged', 'changed'], ['unchanged', 'unchanged']],
  afterKinds: [['unchanged', 'changed'], ['unchanged', 'unchanged']],
};

// --- Always-run core tests: repository fixture, no external sample needed ---
test('Original Page View C1 core: fixture pages, labels, headers and cell targets', async (t) => {
  assert.ok(fs.existsSync(FIXTURE_FILE), 'repository fixture rich.hwp must exist');
  const document = new HwpDocument(new Uint8Array(fs.readFileSync(FIXTURE_FILE)));
  try {
    const pages = readHwpPageDimensions(document);
    assert.equal(pages.length, 2);
    assert.deepEqual(pages[0], { page: 0, width: 793.7, height: 1122.5 });
    assert.deepEqual(pages[1], { page: 1, width: 793.7, height: 1122.5 });

    const rendered = renderHwpPageSvg(document, 1, 'ko');
    assert.ok(rendered.svg.trimStart().startsWith('<svg'), 'renderPageSvg must return an SVG document');
    assert.ok(rendered.svg.includes('</svg>'));
    assert.equal(rendered.width, 793.7);
    assert.equal(rendered.height, 1122.5);

    await t.test('HWP location labels parse only real body paragraph labels', () => {
      assert.deepEqual(parseHwpParagraphLocation('제1구역 3문단'), { section: 0, paragraphIndex: 2 });
      assert.deepEqual(parseHwpParagraphLocation('Section 1, paragraph 3'), { section: 0, paragraphIndex: 2 });
      assert.equal(parseHwpParagraphLocation('글상자 1 2문단 (제1구역 5문단 안)'), undefined);
      assert.equal(parseHwpParagraphLocation('표 2 5행 2열'), undefined);
      assert.equal(parseHwpParagraphLocation(''), undefined);
    });

    await t.test('column headers follow merged group header rows', () => {
      assert.equal(extractTableColumnHeader(COLUMN_HEADERS, 1), '품명');
      assert.equal(extractTableColumnHeader(COLUMN_HEADERS, 3), '분기별 집행(%) · 2분기');
      assert.equal(extractTableColumnHeader(COLUMN_HEADERS, 4), '분기별 집행(%) · 3분기');
      assert.equal(extractTableColumnHeader([], 0), undefined);
    });

    await t.test('targets carry one paragraph and one changed cell with real addresses', () => {
      const targets = buildPageOverlayTargets(TABLE_ITEMS, [TABLE]);
      assert.deepEqual(targets.map((target) => target.number), [1, 2]);
      assert.equal(targets[0].id, 'block:0');
      assert.equal(targets[0].where, 'paragraph');
      assert.deepEqual(
        [targets[0].sourceRef.where === 'paragraph' ? targets[0].sourceRef.beforeSection : -1, targets[0].sourceRef.where === 'paragraph' ? targets[0].sourceRef.beforeParagraphIndex : -1],
        [0, 0],
      );
      assert.equal(targets[1].id, 'cell:1:0:0:1');
      assert.equal(targets[1].where, 'cell');
      assert.equal(targets[1].label, '표 1 1행 2열');
      assert.equal(targets[1].beforeText, '나');
      assert.equal(targets[1].afterText, '마');
      const ref = targets[1].sourceRef;
      assert.equal(ref.where, 'cell');
      if (ref.where === 'cell') {
        assert.deepEqual([ref.tableIndex, ref.beforeTableIndex, ref.afterTableIndex, ref.beforeRow, ref.beforeCol, ref.afterRow, ref.afterCol], [0, 0, 0, 0, 1, 0, 1]);
      }
    });

    await t.test('boxes come from the repository fixture (paragraph and cell)', () => {
      const targets = buildPageOverlayTargets(TABLE_ITEMS, [TABLE]);
      const data = extractHwpPageViewData(document, document, targets, 'ko');
      assertBoxes(data.boxes.before['block:0'], [{ page: 0, x: 113.4, y: 132.3, w: 168.3, h: 12 }]);
      assertBoxes(data.boxes.before['cell:1:0:0:1'], [{ page: 0, x: 396.9, y: 155.3, w: 279.7, h: 17.1 }]);
      assert.deepEqual(data.pageNumbers['block:0'], { before: 0, after: 0 });
      assert.deepEqual(data.pageNumbers['cell:1:0:0:1'], { before: 0, after: 0 });
    });
  } finally {
    document.free();
  }
});

// --- Optional sample tests: only when the design capture samples are present ---
let sampleTemporary: string | undefined;
let previousSelf: unknown;
let sampleWorker: { postMessage: (message: any) => void; onmessage: (event: { data: any }) => Promise<void> } | undefined;
const messages: any[] = [];

test.after(() => {
  if (previousSelf !== undefined) (globalThis as any).self = previousSelf;
  if (sampleTemporary) fs.rmSync(sampleTemporary, { recursive: true, force: true });
});

async function startSampleWorker() {
  sampleTemporary = fs.mkdtempSync(path.join(os.tmpdir(), 'doccompare-pageview-hwp-'));
  const bundle = path.join(sampleTemporary, 'hwp-compare-worker.mjs');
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
  previousSelf = (globalThis as any).self;
  sampleWorker = { postMessage: (message: any) => messages.push(message), onmessage: null as any };
  (globalThis as any).self = sampleWorker;
  await import(pathToFileURL(bundle).href);
  return sampleWorker;
}

async function compareSample() {
  const before = fs.readFileSync(BEFORE_FILE);
  const after = fs.readFileSync(AFTER_FILE);
  messages.length = 0;
  await sampleWorker!.onmessage({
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

test('Original Page View C1 sample: HWP targets, page boxes and single table scan', async (t) => {
  if (!samplesAvailable) {
    t.skip('시안 표본(_captures/opus-design-doccompare-20261210/samples)이 없는 환경이라 건너뜁니다.');
    return;
  }
  await startSampleWorker();
  const result = await compareSample();
  assert.equal(result.summary.changed, 9);
  const targets = buildPageOverlayTargets(result.views.document, result.tables);
  assert.equal(targets.length, 9);

  await t.test('location labels and column headers come from the real document', () => {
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
    const cells = targets.slice(1);
    assert.deepEqual(
      cells.map((target) => {
        const ref = target.sourceRef;
        assert.equal(ref.where, 'cell');
        return [ref.where === 'cell' ? ref.tableIndex : -1, ref.where === 'cell' ? ref.beforeRow : -1, ref.where === 'cell' ? ref.beforeCol : -1];
      }),
      [[0, 2, 2], [0, 2, 3], [0, 3, 2], [0, 3, 3], [1, 4, 1], [1, 21, 4], [1, 38, 20], [1, 51, 15]],
    );
    assert.equal(cells[4].header, '품명');
    assert.equal(cells[7].header, '분기별 집행(%) · 3분기');
  });

  const beforeDoc = new HwpDocument(new Uint8Array(fs.readFileSync(BEFORE_FILE)));
  const afterDoc = new HwpDocument(new Uint8Array(fs.readFileSync(AFTER_FILE)));
  const documentTags = new WeakMap<object, string>();
  documentTags.set(beforeDoc, 'before');
  documentTags.set(afterDoc, 'after');
  const scannedTables: string[] = [];
  const originalTableCellBboxes = HwpDocument.prototype.getTableCellBboxes;
  const originalTableCellBboxesByPath = HwpDocument.prototype.getTableCellBboxesByPath;
  HwpDocument.prototype.getTableCellBboxes = function (section: number, paragraph: number, control: number, pageHint?: number | null) {
    scannedTables.push(`${documentTags.get(this) ?? 'other'}:${paragraph}`);
    return originalTableCellBboxes.call(this, section, paragraph, control, pageHint);
  };
  HwpDocument.prototype.getTableCellBboxesByPath = function (section: number, paragraph: number, pathJson: string) {
    scannedTables.push(`${documentTags.get(this) ?? 'other'}:${paragraph}`);
    return originalTableCellBboxesByPath.call(this, section, paragraph, pathJson);
  };
  try {
    const data = extractHwpPageViewData(beforeDoc, afterDoc, targets, 'ko');

    await t.test('each changed table is scanned once per side', () => {
      // Two changed body tables × two documents; repeating the scan per changed cell
      // would make this 8 or more on the wide sample.
      assert.equal(scannedTables.length, 4);
      assert.deepEqual([...scannedTables].sort(), ['after:4', 'after:7', 'before:4', 'before:7']);
    });

    await t.test('page sizes are read from both documents', () => {
      assert.equal(data.beforePages.length, 8);
      assert.equal(data.afterPages.length, 8);
      for (const page of [...data.beforePages, ...data.afterPages]) {
        assert.equal(page.width, 1122.5);
        assert.equal(page.height, 793.7);
      }
    });

    await t.test('the changed paragraph is boxed on page 1 of each side', () => {
      assertBoxes(data.boxes.before['block:2'], [{ page: 0, x: 56.7, y: 156.1, w: 305.7, h: 13.3 }]);
      assertBoxes(data.boxes.after['block:2'], [{ page: 0, x: 56.7, y: 156.1, w: 446.6, h: 13.3 }]);
    });

    await t.test('changed cells are matched by row and column on their real pages', () => {
      assertBoxes(data.boxes.before['cell:4:0:2:2'], [{ page: 0, x: 307.1, y: 236.7, w: 126.7, h: 17.1 }]);
      assertBoxes(data.boxes.before['cell:6:1:4:1'], [{ page: 1, x: 95.1, y: 236.7, w: 94.6, h: 59.8 }]);
      assertBoxes(data.boxes.before['cell:6:1:21:4'], [{ page: 3, x: 291.1, y: 296.4, w: 32.3, h: 59.8 }]);
      assertBoxes(data.boxes.before['cell:6:1:38:20'], [{ page: 5, x: 958.9, y: 356.2, w: 71.5, h: 59.8 }]);
      // 표 2 · 52행 16열 is on the 8th page (0-based page 7).
      assertBoxes(data.boxes.before['cell:6:1:51:15'], [{ page: 7, x: 767.5, y: 176.9, w: 34.6, h: 59.8 }]);
      assert.deepEqual(data.pageNumbers['cell:6:1:51:15'], { before: 7, after: 7 });
    });

    await t.test('every change finds a page on both sides', () => {
      for (const target of targets) {
        assert.ok(data.pageNumbers[target.id], target.id);
        assert.equal(data.boxes.before[target.id].length, 1, target.id);
        assert.equal(data.boxes.after[target.id].length, 1, target.id);
      }
    });
  } finally {
    HwpDocument.prototype.getTableCellBboxes = originalTableCellBboxes;
    HwpDocument.prototype.getTableCellBboxesByPath = originalTableCellBboxesByPath;
    beforeDoc.free();
    afterDoc.free();
  }
});
