import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import JSZip from 'jszip';
import initRhwp, { HwpDocument } from '@rhwp/core';

import { sniffDocumentFormat } from '../../src/features/document-compare/documentFormat.ts';
import { trackedArtifact } from '../../src/features/document-compare/documentCompareHandoff.ts';

// The redline pass paints a copy of the revised document through the real worker bundle, so this
// suite drives `hwp-compare.worker.ts` (with `trackedDocument`) exactly as the page does and then
// reopens the produced HWP/HWPX to read back the marks. Pairs are made from real HWP/HWPX samples
// that ship with the repository; the 58x22 table pair from the design capture is checked too when
// that directory is present.
const samples = new URL('../../public/vendor/rhwp-studio/0.9.2/samples/', import.meta.url);
const shiftBefore = fs.readFileSync(new URL('shift-return.hwp', samples));
const formBefore = fs.readFileSync(new URL('form-002.hwpx', samples));

const wasm = fs.readFileSync(new URL('../../node_modules/@rhwp/core/rhwp_bg.wasm', import.meta.url));
(globalThis as unknown as { measureTextWidth: (font: string, text: string) => number }).measureTextWidth = (_font, text) => Array.from(String(text)).length * 8;
await initRhwp({ module_or_path: wasm });

function step(value: string) {
  const parsed = JSON.parse(value);
  if (!parsed.ok) throw new Error(`rhwp rejected an edit step: ${value}`);
  return parsed;
}

function arrayBufferOf(bytes: Uint8Array) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

interface BodyTable { para: number; controlIndex: number }

/** Body tables in document order. `getControls()` lists nested/header tables under another `list`. */
function bodyTables(doc: HwpDocument): BodyTable[] {
  return (JSON.parse(doc.getControls()) as Array<{ ctrlId: string; list: number; para: number; controlIndex: number }>)
    .filter((control) => control.ctrlId === 'tbl' && control.list === 0)
    .map((control) => ({ para: control.para, controlIndex: control.controlIndex }))
    .sort((left, right) => left.para - right.para || left.controlIndex - right.controlIndex);
}

function cellPath(controlIndex: number, cellIndex: number, cellParaIndex = 0) {
  return JSON.stringify([{ controlIndex, cellIndex, cellParaIndex }]);
}

function cellText(doc: HwpDocument, table: BodyTable, cellIndex: number) {
  const path = cellPath(table.controlIndex, cellIndex);
  return doc.getTextInCellByPath(0, table.para, path, 0, doc.getCellParagraphLengthByPath(0, table.para, path));
}

function cellFill(doc: HwpDocument, table: BodyTable, cellIndex: number) {
  const properties = JSON.parse(doc.getCellPropertiesByPath(0, table.para, cellPath(table.controlIndex, cellIndex), cellIndex)) as { fillType: string; fillColor: string };
  return `${properties.fillType}|${properties.fillColor}`;
}

function cellCharStyle(doc: HwpDocument, table: BodyTable, cellIndex: number, offset: number) {
  return JSON.parse(doc.getCellCharPropertiesAtByPath(0, table.para, cellPath(table.controlIndex, cellIndex), offset)) as CharacterStyle;
}

interface CharacterStyle {
  bold: boolean;
  textColor: string;
  strikethrough: boolean;
  strikeColor: string;
  shadeColor: string;
  underline: boolean;
  fontSize: number;
  fontFamily: string;
}

function characterStyle(doc: HwpDocument, section: number, paragraph: number, offset: number) {
  return JSON.parse(doc.getCharPropertiesAt(section, paragraph, offset)) as CharacterStyle;
}

function cellMarks(doc: HwpDocument, table: BodyTable, cellIndex: number) {
  const text = cellText(doc, table, cellIndex);
  const marks = { added: 0, deleted: 0, shaded: 0 };
  for (let offset = 0; offset < text.length; offset += 1) {
    const style = cellCharStyle(doc, table, cellIndex, offset);
    if (style.bold && style.textColor === '#dc2626') marks.added += 1;
    if (style.strikethrough && style.textColor === '#1d4ed8') marks.deleted += 1;
    if (style.shadeColor === '#ede9fe') marks.shaded += 1;
  }
  return { text, marks };
}

function paragraphFor(doc: HwpDocument, predicate: (text: string) => boolean) {
  for (let paragraph = 0; paragraph < doc.getParagraphCount(0); paragraph += 1) {
    const text = doc.getTextRange(0, paragraph, 0, doc.getParagraphLength(0, paragraph));
    if (predicate(text)) return { paragraph, text };
  }
  return undefined;
}

// --- Pairs built from the shipped samples -------------------------------------------------
// shift-return.hwp: replace one word (added + deleted text in a surviving paragraph), add a new
// paragraph and delete the original last paragraph.
const shiftAfter = (() => {
  const doc = new HwpDocument(new Uint8Array(shiftBefore));
  try {
    const first = doc.getTextRange(0, 0, 0, doc.getParagraphLength(0, 0));
    const at = first.indexOf('컴퓨터');
    assert.notEqual(at, -1, 'the sample still contains the text this pair edits');
    step(doc.deleteText(0, 0, at, '컴퓨터'.length));
    step(doc.insertText(0, 0, at, 'PC'));
    const count = doc.getParagraphCount(0);
    step(doc.insertParagraph(0, count - 1));
    step(doc.insertText(0, count - 1, 0, '새로 넣은 문단 (추가)'));
    step(doc.deleteParagraph(0, doc.getParagraphCount(0) - 1));
    return new Uint8Array(doc.exportHwp());
  } finally {
    doc.free();
  }
})();

// form-002.hwpx: change one table cell ("1차" -> "2차") and type into a cell that was empty.
const formAfter = (() => {
  const doc = new HwpDocument(new Uint8Array(formBefore));
  try {
    const table = bodyTables(doc)[0];
    const first = cellText(doc, table, 1);
    const at = first.indexOf('1차');
    assert.notEqual(at, -1, 'the sample table still contains the text this pair edits');
    step(doc.deleteTextInCellByPath(0, table.para, cellPath(table.controlIndex, 1), at, 2));
    step(doc.insertTextInCellByPath(0, table.para, cellPath(table.controlIndex, 1), at, '2차'));
    const dimensions = JSON.parse(doc.getTableDimensions(0, table.para, table.controlIndex)) as { cellCount: number };
    let filled = -1;
    for (let cellIndex = 0; cellIndex < dimensions.cellCount; cellIndex += 1) {
      if (cellText(doc, table, cellIndex).trim()) continue;
      step(doc.insertTextInCellByPath(0, table.para, cellPath(table.controlIndex, cellIndex), 0, '새로 적은 칸'));
      filled = cellIndex;
      break;
    }
    assert.notEqual(filled, -1, 'the sample still has an empty cell for the added-text case');
    return { bytes: new Uint8Array(doc.exportHwpx()), table: bodyTables(doc)[0], editedCell: 1, filledCell: filled };
  } finally {
    doc.free();
  }
})();

// --- Pair builders from one sample document -------------------------------------------------
// Set every body paragraph to a chosen text, adding paragraphs at the end when needed. Keeping a
// real sample as the base means the HWP package still carries DocInfo, so the redline pass runs.
function textPair(beforeTexts: string[], afterTexts: string[]) {
  const build = (texts: string[]) => {
    const doc = new HwpDocument(new Uint8Array(shiftBefore));
    try {
      while (doc.getParagraphCount(0) < texts.length) step(doc.insertParagraph(0, doc.getParagraphCount(0)));
      for (let paragraph = 0; paragraph < texts.length; paragraph += 1) {
        const length = doc.getParagraphLength(0, paragraph);
        if (length) step(doc.deleteText(0, paragraph, 0, length));
        if (texts[paragraph]) step(doc.insertText(0, paragraph, 0, texts[paragraph]));
      }
      return new Uint8Array(doc.exportHwp());
    } finally {
      doc.free();
    }
  };
  return { before: build(beforeTexts), after: build(afterTexts) };
}

const opus = '/home/better0101/projects/worklazytools/wt/_captures/opus-design-doccompare-20261210/samples';
const opusBeforePath = path.join(opus, 'hwp-wide-table-before.hwp');
const opusAfterPath = path.join(opus, 'hwp-wide-table-after.hwp');
const opusAvailable = fs.existsSync(opusBeforePath) && fs.existsSync(opusAfterPath);

// --- The worker bundle ----------------------------------------------------------------------
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hwp-redline-'));
const bundle = path.join(directory, 'worker.mjs');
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
  fs.rmSync(directory, { recursive: true, force: true });
});

async function runPair(
  beforeName: string,
  afterName: string,
  beforeBytes: Uint8Array,
  afterBytes: Uint8Array,
  language: 'ko' | 'en' = 'ko',
) {
  messages.length = 0;
  await worker.onmessage({
    data: {
      pairs: [{ beforeName, afterName, beforeBuffer: arrayBufferOf(beforeBytes), afterBuffer: arrayBufferOf(afterBytes) }],
      options: { formatting: true, tables: true, metadata: true, trackedDocument: true },
      language,
    },
  });
  const message = messages.at(-1);
  assert.equal(message.type, 'result', JSON.stringify(message).slice(0, 600));
  return message.result[0] as {
    result: { changes: Array<{ section: string; before: string; after: string }>; tables: unknown[]; warnings: string[] };
    trackedBuffer?: ArrayBuffer;
    trackedFormat?: 'hwp' | 'hwpx';
  };
}

function noteText(beforeName: string, afterName: string, changeCount: number) {
  return `[변경 표시본] ${beforeName} → ${afterName} · 바뀐 곳 ${changeCount}개 · 파란 취소선 = 삭제, 빨간 굵은 글자 = 추가, 노란 칸 = 바뀐 칸 (배치가 원본과 조금 다를 수 있음)`;
}

function assertNote(doc: HwpDocument, expected: string) {
  const text = doc.getTextRange(0, 0, 0, doc.getParagraphLength(0, 0));
  assert.equal(text, expected);
  const style = characterStyle(doc, 0, 0, 0);
  assert.equal(style.bold, true);
  assert.equal(style.textColor, '#7c2d12');
  assert.equal(style.shadeColor, '#fff3b0');
  assert.ok(style.fontSize > 0, `note font size ${style.fontSize}`);
}

// --- Tests ----------------------------------------------------------------------------------
test('an HWP pair produces a same-format HWP redline with the note, added/deleted text and original formatting kept', async () => {
  const entry = await runPair('shift-before.hwp', 'shift-after.hwp', shiftBefore, shiftAfter);
  assert.equal(entry.trackedFormat, 'hwp');
  assert.ok(entry.trackedBuffer && entry.trackedBuffer.byteLength > 0, 'the HWP redline is produced');
  assert.equal(sniffDocumentFormat(entry.trackedBuffer!), 'hwp');

  const tracked = new HwpDocument(new Uint8Array(entry.trackedBuffer!));
  const original = new HwpDocument(new Uint8Array(shiftBefore));
  try {
    assertNote(tracked, noteText('shift-before.hwp', 'shift-after.hwp', entry.result.changes.length));

    const deleted = paragraphFor(tracked, (text) => text === '이 있습니다.');
    assert.ok(deleted, 'the deleted body paragraph is inserted back');
    const deletedStyle = characterStyle(tracked, 0, deleted!.paragraph, 0);
    assert.equal(deletedStyle.strikethrough, true);
    assert.equal(deletedStyle.strikeColor, '#1d4ed8');
    assert.equal(deletedStyle.textColor, '#1d4ed8');
    assert.ok(deletedStyle.fontSize > 0);

    const added = paragraphFor(tracked, (text) => text === '새로 넣은 문단 (추가)');
    assert.ok(added, 'the added body paragraph is present');
    const addedStyle = characterStyle(tracked, 0, added!.paragraph, 0);
    assert.equal(addedStyle.bold, true);
    assert.equal(addedStyle.textColor, '#dc2626');
    assert.ok(addedStyle.fontSize > 0);

    const changed = paragraphFor(tracked, (text) => text.includes('PC에서는') && text.includes('컴퓨터에서는'));
    assert.ok(changed, 'the surviving paragraph carries both the inserted and the deleted word');
    let addedChars = 0;
    let deletedChars = 0;
    for (let offset = 0; offset < changed!.text.length; offset += 1) {
      const style = characterStyle(tracked, 0, changed!.paragraph, offset);
      if (style.bold && style.textColor === '#dc2626') addedChars += 1;
      if (style.strikethrough && style.textColor === '#1d4ed8') deletedChars += 1;
    }
    assert.ok(addedChars >= 'PC'.length, `added characters ${addedChars}`);
    assert.ok(deletedChars >= '컴퓨터'.length, `deleted characters ${deletedChars}`);
    // Characters that were not part of the change keep the original shape (no whole-body repaint).
    const untouched = characterStyle(tracked, 0, changed!.paragraph, 0);
    const originalStyle = characterStyle(original, 0, 0, 0);
    assert.equal(untouched.bold, originalStyle.bold);
    assert.equal(untouched.textColor, originalStyle.textColor);
    assert.equal(untouched.strikethrough, false);
    assert.equal(untouched.fontSize, originalStyle.fontSize);
    assert.equal(tracked.getParagraphCount(0), 4, 'note + changed paragraph + added paragraph + deleted paragraph');
    // Placement: the deleted paragraph that used to be last stays last, after the added paragraph.
    const paragraphText = (index: number) => tracked.getTextRange(0, index, 0, tracked.getParagraphLength(0, index));
    assert.ok(paragraphText(1).includes('PC에서는') && paragraphText(1).includes('컴퓨터에서는'), paragraphText(1));
    assert.equal(paragraphText(2), '새로 넣은 문단 (추가)');
    assert.equal(paragraphText(3), '이 있습니다.');
  } finally {
    tracked.free();
    original.free();
  }
});

test('an HWPX pair produces a valid HWPX redline whose changed cells are filled and marked while other cells stay untouched', async () => {
  const entry = await runPair('form-before.hwpx', 'form-after.hwpx', formBefore, formAfter.bytes);
  assert.equal(entry.trackedFormat, 'hwpx');
  assert.ok(entry.trackedBuffer && entry.trackedBuffer.byteLength > 0, 'the HWPX redline is produced');
  assert.equal(sniffDocumentFormat(entry.trackedBuffer!), 'hwpx');
  const zip = await JSZip.loadAsync(Buffer.from(entry.trackedBuffer!));
  assert.ok(zip.file('Contents/section0.xml'), 'the HWPX package keeps its section XML');

  const tracked = new HwpDocument(new Uint8Array(entry.trackedBuffer!));
  const after = new HwpDocument(new Uint8Array(formAfter.bytes));
  try {
    assertNote(tracked, noteText('form-before.hwpx', 'form-after.hwpx', entry.result.changes.length));
    const trackedTable = bodyTables(tracked)[0];
    const afterTable = bodyTables(after)[0];

    const changedCell = cellMarks(tracked, trackedTable, formAfter.editedCell);
    assert.ok(changedCell.text.includes('1차') && changedCell.text.includes('2차'), changedCell.text);
    assert.ok(changedCell.marks.deleted >= 2 && changedCell.marks.added >= 2, JSON.stringify(changedCell.marks));
    assert.equal(cellFill(tracked, trackedTable, formAfter.editedCell), 'solid|#fff3b0');
    assert.ok(cellCharStyle(tracked, trackedTable, formAfter.editedCell, 0).fontSize > 0);

    const filledCell = cellMarks(tracked, trackedTable, formAfter.filledCell);
    assert.equal(filledCell.text, '새로 적은 칸');
    assert.equal(filledCell.marks.added, '새로 적은 칸'.length);
    assert.equal(cellFill(tracked, trackedTable, formAfter.filledCell), 'solid|#fff3b0');

    // Untouched cells keep the revised file's text, fill and character shape exactly.
    const edited = new Set([formAfter.editedCell, formAfter.filledCell]);
    const dimensions = JSON.parse(tracked.getTableDimensions(0, trackedTable.para, trackedTable.controlIndex)) as { cellCount: number };
    let compared = 0;
    for (let cellIndex = 0; cellIndex < dimensions.cellCount; cellIndex += 1) {
      if (edited.has(cellIndex)) continue;
      const trackedText = cellText(tracked, trackedTable, cellIndex);
      assert.equal(trackedText, cellText(after, afterTable, cellIndex), `cell ${cellIndex} text`);
      assert.equal(cellFill(tracked, trackedTable, cellIndex), cellFill(after, afterTable, cellIndex), `cell ${cellIndex} fill`);
      if (trackedText.length) {
        const style = cellCharStyle(tracked, trackedTable, cellIndex, 0);
        const afterStyle = cellCharStyle(after, afterTable, cellIndex, 0);
        assert.deepEqual(
          [style.bold, style.textColor, style.strikethrough, style.shadeColor, style.fontSize],
          [afterStyle.bold, afterStyle.textColor, afterStyle.strikethrough, afterStyle.shadeColor, afterStyle.fontSize],
          `cell ${cellIndex} character shape`,
        );
      }
      compared += 1;
    }
    assert.ok(compared > 50, `unchanged cells compared: ${compared}`);
  } finally {
    tracked.free();
    after.free();
  }
});

test('an added paragraph inside a text box is marked through its container path without touching the other text-box paragraphs', async () => {
  const read = (name: string) => new Uint8Array(Buffer.from(
    fs.readFileSync(new URL(`../fixtures/document-compare/${name}`, import.meta.url), 'utf8').replace(/\s/g, ''),
    'base64',
  ));
  const entry = await runPair('textbox-before.hwp', 'textbox-after.hwp', read('hwp-textbox-text-before.hwp.b64'), read('hwp-textbox-text-after.hwp.b64'));
  assert.equal(entry.trackedFormat, 'hwp');
  assert.ok(entry.trackedBuffer, 'the text-box redline is produced');

  const tracked = new HwpDocument(new Uint8Array(entry.trackedBuffer!));
  try {
    const walk = JSON.parse(tracked.getControlCodes(JSON.stringify(['문단 시작']))) as Array<{
      section: number; para: number; path: Array<{ area?: string; controlIndex: number; cellIndex: number; cellParaIndex: number }>;
    }>;
    const paragraphs = walk.flatMap((item) => {
      const last = item.path[item.path.length - 1];
      if (last?.area !== 'textBox' && last?.area !== 'caption') return [];
      const path = JSON.stringify(item.path.map(({ controlIndex, cellIndex, cellParaIndex }) => ({ controlIndex, cellIndex, cellParaIndex })));
      const length = tracked.getCellParagraphLengthByPath(item.section, item.para, path);
      const text = tracked.getTextInCellByPath(item.section, item.para, path, 0, length);
      const style = length ? JSON.parse(tracked.getCellCharPropertiesAtByPath(item.section, item.para, path, 0)) as CharacterStyle : undefined;
      return [{ text, style }];
    });
    const added = paragraphs.find((paragraph) => paragraph.text === 'ANCHOR');
    assert.ok(added, JSON.stringify(paragraphs.map((paragraph) => paragraph.text)));
    assert.equal(added!.style!.bold, true);
    assert.equal(added!.style!.textColor, '#dc2626');
    assert.ok(added!.style!.fontSize > 0);
    for (const text of ['T1', 'T2', 'A1', 'A2']) {
      const paragraph = paragraphs.find((item) => item.text === text);
      assert.ok(paragraph, `text-box paragraph ${text} kept`);
      assert.equal(paragraph!.style!.bold, false, `${text} is not repainted`);
      assert.equal(paragraph!.style!.textColor, '#000000', `${text} keeps its color`);
      assert.ok(paragraph!.style!.fontSize > 0);
    }
  } finally {
    tracked.free();
  }
});

test('the 58x22 real table pair keeps every unchanged paragraph and cell while marking the changed ones', { skip: !opusAvailable }, async () => {
  const beforeBytes = new Uint8Array(fs.readFileSync(opusBeforePath));
  const afterBytes = new Uint8Array(fs.readFileSync(opusAfterPath));
  const entry = await runPair('wide-before.hwp', 'wide-after.hwp', beforeBytes, afterBytes);
  assert.equal(entry.trackedFormat, 'hwp');
  assert.ok(entry.trackedBuffer, 'the redline is produced for the 58x22 table document');
  assert.equal(sniffDocumentFormat(entry.trackedBuffer!), 'hwp');

  const tracked = new HwpDocument(new Uint8Array(entry.trackedBuffer!));
  const after = new HwpDocument(new Uint8Array(afterBytes));
  try {
    assertNote(tracked, noteText('wide-before.hwp', 'wide-after.hwp', entry.result.changes.length));

    // Body paragraphs: the note shifts them by one; the one changed paragraph keeps both versions.
    const changedParagraphs = new Set(entry.result.changes.filter((change) => change.section === 'body').map((change) => change.after));
    let unchangedParagraphs = 0;
    for (let paragraph = 0; paragraph < after.getParagraphCount(0); paragraph += 1) {
      const text = after.getTextRange(0, paragraph, 0, after.getParagraphLength(0, paragraph));
      if (!text.trim() || changedParagraphs.has(text)) continue;
      assert.equal(
        tracked.getTextRange(0, paragraph + 1, 0, tracked.getParagraphLength(0, paragraph + 1)),
        text,
        `paragraph ${paragraph} text`,
      );
      const style = characterStyle(tracked, 0, paragraph + 1, 0);
      const afterStyle = characterStyle(after, 0, paragraph, 0);
      assert.deepEqual(
        [style.bold, style.textColor, style.strikethrough, style.shadeColor, style.fontSize],
        [afterStyle.bold, afterStyle.textColor, afterStyle.strikethrough, afterStyle.shadeColor, afterStyle.fontSize],
        `paragraph ${paragraph} shape`,
      );
      unchangedParagraphs += 1;
    }
    assert.ok(unchangedParagraphs >= 3, `unchanged paragraphs compared: ${unchangedParagraphs}`);

    // Tables: the changed cells are yellow with red/blue text; all other cells keep text, fill,
    // and character shape exactly.
    const trackedTables = bodyTables(tracked);
    const afterTables = bodyTables(after);
    assert.equal(trackedTables.length, afterTables.length);
    const changedCells = new Set(['0:2:2', '0:2:3', '0:3:2', '0:3:3', '1:4:1', '1:21:4', '1:38:20', '1:51:15']);
    let comparedCells = 0;
    for (let tableIndex = 0; tableIndex < afterTables.length; tableIndex += 1) {
      const trackedTable = trackedTables[tableIndex];
      const afterTable = afterTables[tableIndex];
      const dimensions = JSON.parse(tracked.getTableDimensions(0, trackedTable.para, trackedTable.controlIndex)) as { cellCount: number };
      for (let cellIndex = 0; cellIndex < dimensions.cellCount; cellIndex += 1) {
        const info = JSON.parse(tracked.getCellInfoByPath(0, trackedTable.para, cellPath(trackedTable.controlIndex, cellIndex))) as { row: number; col: number };
        const key = `${tableIndex}:${info.row}:${info.col}`;
        if (changedCells.has(key)) {
          const changed = cellMarks(tracked, trackedTable, cellIndex);
          assert.equal(cellFill(tracked, trackedTable, cellIndex), 'solid|#fff3b0', `changed cell ${key} fill`);
          assert.ok(changed.marks.added > 0, `changed cell ${key} has red bold text`);
          continue;
        }
        const trackedText = cellText(tracked, trackedTable, cellIndex);
        assert.equal(trackedText, cellText(after, afterTable, cellIndex), `cell ${key} text`);
        assert.equal(cellFill(tracked, trackedTable, cellIndex), cellFill(after, afterTable, cellIndex), `cell ${key} fill`);
        if (trackedText.length) {
          const style = cellCharStyle(tracked, trackedTable, cellIndex, 0);
          const afterStyle = cellCharStyle(after, afterTable, cellIndex, 0);
          assert.deepEqual(
            [style.bold, style.textColor, style.strikethrough, style.shadeColor, style.fontSize],
            [afterStyle.bold, afterStyle.textColor, afterStyle.strikethrough, afterStyle.shadeColor, afterStyle.fontSize],
            `cell ${key} character shape`,
          );
        }
        comparedCells += 1;
      }
    }
    assert.ok(comparedCells > 1000, `unchanged cells compared: ${comparedCells}`);
  } finally {
    tracked.free();
    after.free();
  }
});

test('a document with empty style information fails closed instead of painting over every character', async () => {
  const before = Buffer.from(fs.readFileSync(new URL('../fixtures/document-compare/hwp-diff-before.hwp.b64', import.meta.url), 'utf8').replace(/\s/g, ''), 'base64');
  const after = Buffer.from(fs.readFileSync(new URL('../fixtures/document-compare/hwp-diff-after.hwp.b64', import.meta.url), 'utf8').replace(/\s/g, ''), 'base64');
  for (const language of ['ko', 'en'] as const) {
    const entry = await runPair('diff-before.hwp', 'diff-after.hwp', new Uint8Array(before), new Uint8Array(after), language);
    assert.equal(entry.trackedBuffer, undefined, 'no redline bytes for an empty DocInfo');
    assert.ok(entry.result.changes.length > 0, 'the on-screen comparison still works');
    const warning = entry.result.warnings.find((message) => language === 'ko'
      ? message.includes('한글 변경 표시 문서를 만들 수 없습니다')
      : message.includes('Could not create the HWP redline document'));
    assert.ok(warning, JSON.stringify(entry.result.warnings));
    assert.ok(!warning!.includes('HWP/HWPX'), warning);
    assert.match(warning!, language === 'ko' ? /글자 모양·스타일 정보가 없습니다/ : /no character-shape or style information/);
  }
});

test('a moved paragraph is struck green at its old place and underlined green at its new place', async () => {
  const pair = textPair(
    ['Movable unique clause', 'Anchor first clause', 'Anchor second clause'],
    ['Anchor first clause', 'Anchor second clause', 'Movable unique clause'],
  );
  const entry = await runPair('move-before.hwp', 'move-after.hwp', pair.before, pair.after);
  assert.ok(entry.trackedBuffer && entry.trackedBuffer.byteLength > 0, 'the moved-paragraph redline is produced');
  const tracked = new HwpDocument(new Uint8Array(entry.trackedBuffer!));
  try {
    const note = tracked.getTextRange(0, 0, 0, tracked.getParagraphLength(0, 0));
    assert.ok(note.includes('초록 취소선/밑줄 = 이동'), note);
    const moved: Array<{ paragraph: number; text: string }> = [];
    for (let paragraph = 0; paragraph < tracked.getParagraphCount(0); paragraph += 1) {
      const text = tracked.getTextRange(0, paragraph, 0, tracked.getParagraphLength(0, paragraph));
      if (text === 'Movable unique clause') moved.push({ paragraph, text });
    }
    assert.equal(moved.length, 2, 'the original struck copy and the revised copy are both present');
    const from = characterStyle(tracked, 0, moved[0].paragraph, 0);
    assert.equal(from.strikethrough, true, 'the original position carries a strikethrough');
    assert.equal(from.strikeColor, '#15803d');
    assert.equal(from.textColor, '#15803d');
    const to = characterStyle(tracked, 0, moved[1].paragraph, 0);
    assert.equal(to.strikethrough, false);
    assert.equal(to.underline, true, 'the destination carries an underline');
    assert.equal(to.textColor, '#15803d');
  } finally {
    tracked.free();
  }
});

test('decimal and comma-grouped amounts are marked as one deleted block, not split at punctuation', async () => {
  const pair = textPair(
    ['금액은 일억, ₩100,000,000 입니다', '끝'],
    ['금액은 이억, ₩200,500,000 입니다', '끝'],
  );
  const entry = await runPair('amount-before.hwp', 'amount-after.hwp', pair.before, pair.after);
  assert.ok(entry.trackedBuffer, 'the amount redline is produced');
  const tracked = new HwpDocument(new Uint8Array(entry.trackedBuffer!));
  try {
    const deleted = '일억, ₩100,000,000';
    const paragraph = paragraphFor(tracked, (text) => text.includes(deleted));
    assert.ok(paragraph, 'the deleted amount is inserted back into the revised paragraph');
    const start = paragraph!.text.indexOf(deleted);
    for (let offset = start; offset < start + deleted.length; offset += 1) {
      const style = characterStyle(tracked, 0, paragraph!.paragraph, offset);
      assert.equal(style.strikethrough, true, `deleted amount offset ${offset - start} stays struck`);
      assert.equal(style.textColor, '#1d4ed8', `deleted amount offset ${offset - start} stays blue`);
    }
  } finally {
    tracked.free();
  }
});

test('a short clause expanded into a long paragraph is edited inline, not deleted and re-added', async () => {
  const short = '제1조 회사는 투자자에게 매년 이익의 일부를 배당금으로 지급한다';
  const long = `${short} 다만, 지급 시기와 방법은 주주총회의 승인을 받아 정하고, 그 내역을 주주에게 문서로 통지한다. ${'회사는 매년 결산일 기준으로 지급 시기와 방법을 정하고 그 내역을 주주에게 문서로 통지한다. '.repeat(3)}`;
  const pair = textPair([short, '끝'], [long, '끝']);
  const entry = await runPair('expand-before.hwp', 'expand-after.hwp', pair.before, pair.after);
  assert.ok(entry.trackedBuffer, 'the expanded-clause redline is produced');
  const tracked = new HwpDocument(new Uint8Array(entry.trackedBuffer!));
  try {
    assert.equal(tracked.getParagraphCount(0), 3, 'note + the paired paragraph + the unchanged tail');
    const paragraph = paragraphFor(tracked, (text) => text.includes(short) && text.length > short.length + 40);
    assert.ok(paragraph, 'the long revised paragraph is present');
    const leading = characterStyle(tracked, 0, paragraph!.paragraph, 0);
    assert.equal(leading.bold, false, 'the retained clause keeps its original shape');
    assert.equal(leading.textColor, '#000000', 'the retained clause is not painted as an insertion');
  } finally {
    tracked.free();
  }
});

test('trackedArtifact names and types each tracked format', () => {
  const buffer = new Uint8Array([1, 2, 3]).buffer;
  const hwp = trackedArtifact(buffer, 2, 'before.hwp', 'after.hwp', 'ko', 'hwp');
  assert.equal(hwp.trackedStatus, 'ready');
  assert.equal(hwp.trackedFormat, 'hwp');
  assert.equal(hwp.trackedFileName, '2_before_vs_after_변경표시.hwp');
  assert.equal(hwp.trackedBlob.type, 'application/x-hwp');
  assert.equal(hwp.trackedLabel, '한글 변경 표시 문서');

  const hwpx = trackedArtifact(buffer, 1, 'a.hwpx', 'b.hwpx', 'en', 'hwpx');
  assert.equal(hwpx.trackedFileName, '1_a_vs_b_redline.hwpx');
  assert.equal(hwpx.trackedBlob.type, 'application/hwp+zip');
  assert.equal(hwpx.trackedLabel, 'HWPX redline document');

  const docx = trackedArtifact(buffer, 1, 'a.docx', 'b.docx', 'en');
  assert.equal(docx.trackedFileName, '1_a_vs_b_tracked-changes.docx');
  assert.equal(docx.trackedBlob.type, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  assert.equal(docx.trackedLabel, 'Tracked Word file');
  assert.equal(docx.trackedFormat, 'docx');

  const koreanDocx = trackedArtifact(buffer, 3, '가.docx', '나.docx', 'ko');
  assert.equal(koreanDocx.trackedFileName, '3_가_vs_나_변경추적.docx');
  assert.equal(koreanDocx.trackedLabel, 'Word 변경 추적');

  assert.deepEqual(trackedArtifact(undefined, 1, 'a.hwp', 'b.hwp', 'ko', 'hwp'), { trackedStatus: 'unavailable', trackedFormat: 'hwp' });
  assert.deepEqual(trackedArtifact(undefined, 1, 'a.hwpx', 'b.hwpx', 'ko', 'hwpx'), { trackedStatus: 'unavailable', trackedFormat: 'hwpx' });
});
