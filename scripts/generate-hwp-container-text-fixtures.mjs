#!/usr/bin/env node
// Generates the pinned HWP fixtures for text inside containers (text box text and
// table captions), used by tests/unit/hwp-compare-container-text.test.ts.
//
// Sources are synthetic HWP5 regression reproductions contributed to rhwp, pinned
// at rhwp v0.9.2 (commit c5208776), MIT License:
//   samples/textbox_tb_table/textbox_tb_table_top_v0.hwp       (upstream cea98352)
//   samples/textbox_tb_table/textbox_tb_table_top_v0_text.hwp  (upstream 68fcb7e1)
//   samples/issue8149/captioned-host-2020.hwp                  (generator samples/issue8149/gen_captioned_host.py)
// The text-box pair differs by one line of text inside a text box ("ANCHOR").
// The caption source has four table captions ("A 캡션" … "D 캡션"); `after` changes
// the second one to "B 캡션 바뀜" through the public path API, then exports HWP.
// The same caption source also gets a footnote whose text contains a tab; `after`
// appends " 바뀜". That pair reproduces rhwp's raw-control-character footnote JSON.
//
// Run: node scripts/generate-hwp-container-text-fixtures.mjs <textbox-before.hwp> <textbox-after.hwp> <captioned-host.hwp>
//   or set RHWP_TEXTBOX_BEFORE, RHWP_TEXTBOX_AFTER and RHWP_CAPTION_SOURCE.
import fs from "node:fs";
import { createHash } from "node:crypto";
import initRhwp, { HwpDocument } from "@rhwp/core";

const [textboxBeforePath, textboxAfterPath, captionSourcePath] = process.argv.slice(2);
const beforePath = textboxBeforePath || process.env.RHWP_TEXTBOX_BEFORE;
const afterPath = textboxAfterPath || process.env.RHWP_TEXTBOX_AFTER;
const captionPath = captionSourcePath || process.env.RHWP_CAPTION_SOURCE;
if (!beforePath || !afterPath || !captionPath) {
  throw new Error("Pass the rhwp textbox_tb_table before/after samples and the captioned-host sample, or set RHWP_TEXTBOX_BEFORE, RHWP_TEXTBOX_AFTER and RHWP_CAPTION_SOURCE.");
}

const wasm = fs.readFileSync(new URL("../node_modules/@rhwp/core/rhwp_bg.wasm", import.meta.url));
globalThis.measureTextWidth = (_font, text) => Array.from(String(text)).length * 8;
await initRhwp({ module_or_path: wasm });

const OUT_DIR = new URL("../tests/fixtures/document-compare/", import.meta.url);

// Body paragraph 6 of captioned-host-2020.hwp holds a table whose caption is a
// single paragraph at table control 0 (caption cell 65534).
const captionParagraphPath = JSON.stringify([{ controlIndex: 0, cellIndex: 65534, cellParaIndex: 0 }]);

function captionText(document, section, paragraph) {
  const length = document.getCellParagraphLength(section, paragraph, 0, 65534, 0);
  return document.getTextInCell(section, paragraph, 0, 65534, 0, 0, length);
}

const captionBefore = fs.readFileSync(captionPath);
const document = new HwpDocument(new Uint8Array(captionBefore));
let captionAfter;
try {
  const original = captionText(document, 0, 6);
  if (original !== "B 캡션") throw new Error(`unexpected caption text: ${JSON.stringify(original)}`);
  const result = JSON.parse(document.insertTextInCellByPath(0, 6, captionParagraphPath, Array.from(original).length, " 바뀜"));
  if (!result.ok) throw new Error(`rhwp rejected the caption edit: ${JSON.stringify(result)}`);
  captionAfter = document.exportHwp();
} finally {
  document.free();
}

function verifyCaption(bytes, expected) {
  const reopened = new HwpDocument(new Uint8Array(bytes));
  try {
    const text = captionText(reopened, 0, 6);
    if (text !== expected) throw new Error(`caption text mismatch after export: ${JSON.stringify(text)}`);
  } finally {
    reopened.free();
  }
}

verifyCaption(captionBefore, "B 캡션");
verifyCaption(captionAfter, "B 캡션 바뀜");

// A footnote whose text contains a tab: rhwp v0.9.2's `note_info_json`
// (`src/document_core/commands/footnote_ops.rs:815-818`) leaves the raw U+0009
// inside the JSON string, so `getFootnoteInfo()` returns text that a plain
// JSON.parse rejects. The pair proves the comparison reads such notes without
// losing the tab. Body paragraph 1 of captioned-host-2020.hwp is "L 앞 글".
const NOTE_PARAGRAPH = 1;
const noteBefore = (() => {
  const document = new HwpDocument(new Uint8Array(captionBefore));
  try {
    const footnote = JSON.parse(document.insertFootnote(0, NOTE_PARAGRAPH, document.getParagraphLength(0, NOTE_PARAGRAPH)));
    if (!footnote.ok) throw new Error(`rhwp rejected the footnote insert: ${JSON.stringify(footnote)}`);
    const text = JSON.parse(document.insertTextInFootnote(0, NOTE_PARAGRAPH, footnote.controlIdx, 0, 0, "항목\t설명"));
    if (!text.ok) throw new Error(`rhwp rejected the footnote text: ${JSON.stringify(text)}`);
    return document.exportHwp();
  } finally {
    document.free();
  }
})();

function rawFootnote(bytes) {
  const reopened = new HwpDocument(new Uint8Array(bytes));
  try {
    return reopened.getFootnoteInfo(0, NOTE_PARAGRAPH, 0);
  } finally {
    reopened.free();
  }
}

if (!/\t/.test(rawFootnote(noteBefore))) {
  throw new Error("the exported HWP no longer keeps a raw tab in getFootnoteInfo; the fixture would not reproduce the rhwp defect.");
}

const noteAfter = (() => {
  const document = new HwpDocument(new Uint8Array(noteBefore));
  try {
    // rhwp clamps the offset to the footnote paragraph end.
    const text = JSON.parse(document.insertTextInFootnote(0, NOTE_PARAGRAPH, 0, 0, 999999, " 바뀜"));
    if (!text.ok) throw new Error(`rhwp rejected the footnote append: ${JSON.stringify(text)}`);
    return document.exportHwp();
  } finally {
    document.free();
  }
})();

if (!/바뀜/.test(rawFootnote(noteAfter)) || !/\t/.test(rawFootnote(noteAfter))) {
  throw new Error("the edited HWP lost the tab or the appended text in getFootnoteInfo.");
}

// A table that spans more than one page. rhwp's page bbox list restarts its
// `cellIdx` on every page fragment (cursor_rect.rs get_table_cell_bboxes_by_path_native),
// so the old page-based cell list had duplicates and missed the last rows. The
// model API (getTableDimensionsByPath + getCellInfoByPath) keeps the real rows.
const SPAN_ROWS = 60;
const SPAN_COLS = 2;
const SPAN_CHANGED_ROW = 54; // 0-based; location says "55행 2열"
const SPAN_CHANGED_COL = 1;

function accept(value) {
  const parsed = JSON.parse(value);
  if (!parsed.ok) throw new Error(`rhwp rejected a step: ${value}`);
  return parsed;
}

function buildSpanningDocument(changed) {
  const document = HwpDocument.createEmpty();
  try {
    JSON.parse(document.createBlankDocument());
    accept(document.insertText(0, 0, 0, "앞 문단"));
    const table = accept(document.createTable(0, 0, Array.from("앞 문단").length, SPAN_ROWS, SPAN_COLS));
    // Without this a floating table overflows the page as one block instead of
    // paginating, and the fragment defect would not reproduce.
    accept(document.setTableProperties(0, table.paraIdx, table.controlIdx, JSON.stringify({ restrictInPage: true, pageBreak: 2 })));
    for (let row = 0; row < SPAN_ROWS; row += 1) {
      for (let col = 0; col < SPAN_COLS; col += 1) {
        const cellPath = JSON.stringify([{ controlIndex: table.controlIdx, cellIndex: row * SPAN_COLS + col, cellParaIndex: 0 }]);
        const text = changed && row === SPAN_CHANGED_ROW && col === SPAN_CHANGED_COL
          ? `55행 2열 바뀜`
          : `${row + 1}행 ${col + 1}열`;
        accept(document.insertTextInCellByPath(0, table.paraIdx, cellPath, 0, text));
      }
    }
    return { bytes: document.exportHwp(), paraIdx: table.paraIdx };
  } finally {
    document.free();
  }
}

const spanBefore = buildSpanningDocument(false);
const spanAfter = buildSpanningDocument(true);

function verifySpan(bytes, paraIdx, expectedChangedCell) {
  const reopened = new HwpDocument(new Uint8Array(bytes));
  try {
    if (reopened.pageCount() < 2) throw new Error("the spanning table fixture fits on one page.");
    const tablePath = [{ controlIndex: 0 }];
    const dimensions = JSON.parse(reopened.getTableDimensionsByPath(0, paraIdx, JSON.stringify(tablePath)));
    if (dimensions.cellCount !== SPAN_ROWS * SPAN_COLS) throw new Error(`unexpected spanning table size: ${JSON.stringify(dimensions)}`);
    const bboxes = JSON.parse(reopened.getTableCellBboxesByPath(0, paraIdx, JSON.stringify(tablePath)));
    const uniqueCells = new Set(bboxes.map((cell) => cell.cellIdx)).size;
    if (uniqueCells >= dimensions.cellCount) throw new Error(`the page bbox list no longer loses cells (${uniqueCells}/${dimensions.cellCount}); the fixture would not reproduce the rhwp defect.`);
    const changedIdx = SPAN_CHANGED_ROW * SPAN_COLS + SPAN_CHANGED_COL;
    const info = JSON.parse(reopened.getCellInfoByPath(0, paraIdx, JSON.stringify([{ controlIndex: 0, cellIndex: changedIdx, cellParaIndex: 0 }])));
    if (info.row !== SPAN_CHANGED_ROW || info.col !== SPAN_CHANGED_COL) throw new Error(`unexpected changed cell position: ${JSON.stringify(info)}`);
    const text = reopened.getTextInCellByPath(0, paraIdx, JSON.stringify([{ controlIndex: 0, cellIndex: changedIdx, cellParaIndex: 0 }]), 0, 20);
    if (text !== expectedChangedCell) throw new Error(`spanning table changed cell text mismatch: ${JSON.stringify(text)}`);
  } finally {
    reopened.free();
  }
}

verifySpan(spanBefore.bytes, spanBefore.paraIdx, "55행 2열");
verifySpan(spanAfter.bytes, spanAfter.paraIdx, "55행 2열 바뀜");

function write(name, bytes) {
  fs.writeFileSync(new URL(name, OUT_DIR), `${Buffer.from(bytes).toString("base64")}\n`);
  console.log(`${name} sha256=${createHash("sha256").update(bytes).digest("hex")} bytes=${bytes.length}`);
}

write("hwp-textbox-text-before.hwp.b64", fs.readFileSync(beforePath));
write("hwp-textbox-text-after.hwp.b64", fs.readFileSync(afterPath));
write("hwp-caption-before.hwp.b64", captionBefore);
write("hwp-caption-after.hwp.b64", captionAfter);
write("hwp-note-tab-before.hwp.b64", noteBefore);
write("hwp-note-tab-after.hwp.b64", noteAfter);
write("hwp-span-table-before.hwp.b64", spanBefore.bytes);
write("hwp-span-table-after.hwp.b64", spanAfter.bytes);
