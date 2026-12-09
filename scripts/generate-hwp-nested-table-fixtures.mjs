#!/usr/bin/env node
// Generates the pinned HWP fixtures used by tests/unit/hwp-compare-nested-table.test.ts.
// The documents hold a body table whose cell (row 0, column 1) contains a second table.
// before/after differ only in one inner-table cell text.
//
// Run: node scripts/generate-hwp-nested-table-fixtures.mjs
import fs from "node:fs";
import { createHash } from "node:crypto";
import initRhwp, { HwpDocument } from "@rhwp/core";

const wasm = fs.readFileSync(new URL("../node_modules/@rhwp/core/rhwp_bg.wasm", import.meta.url));
globalThis.measureTextWidth = (_font, text) => Array.from(String(text)).length * 8;
await initRhwp({ module_or_path: wasm });

const OUT_DIR = new URL("../tests/fixtures/document-compare/", import.meta.url);

function check(value) {
  const parsed = JSON.parse(value);
  if (!parsed.ok) throw new Error(`rhwp rejected a step: ${value}`);
  return parsed;
}

function buildDocument(innerFirstCellText) {
  const document = HwpDocument.createEmpty();
  try {
    check(document.insertText(0, 0, 0, "본문 첫 문단"));
    check(document.insertParagraph(0, 1));
    const outer = check(document.createTable(0, 1, 0, 2, 2));
    ["바깥 가", "바깥 나", "바깥 다", "바깥 라"].forEach((text, cellIndex) => {
      check(document.insertTextInCell(0, outer.paraIdx, outer.controlIdx, cellIndex, 0, 0, text));
    });
    const inner = check(document.createTableInCellByPath(
      0,
      outer.paraIdx,
      JSON.stringify([{ controlIndex: outer.controlIdx, cellIndex: 1, cellParaIndex: 0 }]),
      0,
      JSON.stringify({ rowCount: 2, colCount: 2, treatAsChar: false }),
    ));
    const innerTexts = [innerFirstCellText, "안쪽 나", "안쪽 다", "안쪽 라"];
    innerTexts.forEach((text, cellIndex) => {
      const path = inner.cellPath.map((step, index) => index === inner.cellPath.length - 1 ? { ...step, cellIndex } : step);
      check(document.insertTextInCellByPath(0, outer.paraIdx, JSON.stringify(path), 0, text));
    });
    return document.exportHwp();
  } finally {
    document.free();
  }
}

function verify(bytes, expectedInnerFirstCell) {
  const document = new HwpDocument(new Uint8Array(bytes));
  try {
    const tree = JSON.parse(document.getPageRenderTree(0));
    const body = (tree.children ?? []).find((node) => node.type === "Body");
    const column = (body?.children ?? []).find((node) => node.type === "Column");
    const outer = (column?.children ?? []).find((node) => node.type === "Table");
    const cell = (outer?.children ?? []).find((node) => node.type === "Cell" && node.row === 0 && node.col === 1);
    const inner = (cell?.children ?? []).find((node) => node.type === "Table");
    if (!outer || !inner) throw new Error("nested table structure missing from the generated fixture");
    const innerPath = JSON.stringify([
      { controlIndex: outer.ci, cellIndex: 1, cellParaIndex: inner.pi },
      { controlIndex: inner.ci, cellIndex: 0, cellParaIndex: 0 },
    ]);
    const text = document.getTextInCellByPath(0, outer.pi, innerPath, 0, 20);
    if (text !== expectedInnerFirstCell) throw new Error(`inner cell text mismatch: ${JSON.stringify(text)}`);
  } finally {
    document.free();
  }
}

function write(name, bytes) {
  const base64 = Buffer.from(bytes).toString("base64");
  fs.writeFileSync(new URL(name, OUT_DIR), `${base64}\n`);
  console.log(`${name} sha256=${createHash("sha256").update(bytes).digest("hex")} bytes=${bytes.length}`);
}

const before = buildDocument("안쪽 가");
const after = buildDocument("안쪽 가 바뀜");
verify(before, "안쪽 가");
verify(after, "안쪽 가 바뀜");
write("hwp-nested-table-before.hwp.b64", before);
write("hwp-nested-table-after.hwp.b64", after);
