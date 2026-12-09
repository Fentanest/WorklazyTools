#!/usr/bin/env node
// Generates the pinned HWP fixture for a table inside a text box, used by
// tests/unit/hwp-compare-nested-table.test.ts.
//
// Source document: a synthetic HWP5 regression reproduction contributed to
// rhwp (upstream commits cea98352 / 68fcb7e1), pinned at rhwp commit c5208776
// (v0.9.2 tag), MIT License, as
//   samples/textbox_tb_table/textbox_tb_table_top_v0_text.hwp
// It contains a table directly inside a text box, which rhwp 0.9.2 reports with
// a `stableIndex` container path but without `cellPath`/`parentParaIdx`.
// The Hancom-authored rhwp sample table-in-tbox.hwp shows the same layout output
// and was checked locally, but is not vendored here because it has no stated
// license.
//
// `before` is the source document unchanged. `after` inserts one run of text
// into the cell of the text-box table through the public path API
// (`insertTextInCellByPath`), then exports HWP.
//
// Run: node scripts/generate-hwp-textbox-table-fixtures.mjs <source.hwp>
//   or set RHWP_TEXTBOX_SOURCE to the source path.
import fs from "node:fs";
import { createHash } from "node:crypto";
import initRhwp, { HwpDocument } from "@rhwp/core";

const sourcePath = process.argv[2] || process.env.RHWP_TEXTBOX_SOURCE;
if (!sourcePath) throw new Error("Pass the rhwp textbox_tb_table sample path or set RHWP_TEXTBOX_SOURCE.");

const wasm = fs.readFileSync(new URL("../node_modules/@rhwp/core/rhwp_bg.wasm", import.meta.url));
globalThis.measureTextWidth = (_font, text) => Array.from(String(text)).length * 8;
await initRhwp({ module_or_path: wasm });

const OUT_DIR = new URL("../tests/fixtures/document-compare/", import.meta.url);
const before = fs.readFileSync(sourcePath);

// Body paragraph 0 holds a text box at control 2. The table is inside the text
// box's cell (cell 0, cell paragraph 2) at control 0 — matching the rhwp
// sample's `stableIndex: [0,0,2,0,2,0]`.
const tablePath = [{ controlIndex: 2, cellIndex: 0, cellParaIndex: 2 }, { controlIndex: 0 }];
const cellParagraphPath = JSON.stringify([
  ...tablePath.slice(0, -1),
  { ...tablePath[tablePath.length - 1], cellIndex: 0, cellParaIndex: 0 },
]);

function check(value) {
  const parsed = JSON.parse(value);
  if (!parsed.ok) throw new Error(`rhwp rejected a step: ${value}`);
  return parsed;
}

const document = new HwpDocument(new Uint8Array(before));
let after;
try {
  const original = document.getTextInCellByPath(0, 0, cellParagraphPath, 0, 200);
  if (original !== "BOX") throw new Error(`unexpected text-box table cell text: ${JSON.stringify(original)}`);
  check(document.insertTextInCellByPath(0, 0, cellParagraphPath, Array.from(original).length, " 바뀜"));
  after = document.exportHwp();
} finally {
  document.free();
}

function verify(bytes, expected) {
  const reopened = new HwpDocument(new Uint8Array(bytes));
  try {
    const text = reopened.getTextInCellByPath(0, 0, cellParagraphPath, 0, 200);
    if (text !== expected) throw new Error(`text-box table cell text mismatch: ${JSON.stringify(text)}`);
  } finally {
    reopened.free();
  }
}

verify(before, "BOX");
verify(after, "BOX 바뀜");

function write(name, bytes) {
  fs.writeFileSync(new URL(name, OUT_DIR), `${Buffer.from(bytes).toString("base64")}\n`);
  console.log(`${name} sha256=${createHash("sha256").update(bytes).digest("hex")} bytes=${bytes.length}`);
}

write("hwp-textbox-table-before.hwp.b64", before);
write("hwp-textbox-table-after.hwp.b64", after);
