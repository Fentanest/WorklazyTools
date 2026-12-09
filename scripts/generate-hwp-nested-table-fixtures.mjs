#!/usr/bin/env node
// Generates the pinned HWP fixtures used by tests/unit/hwp-compare-nested-table.test.ts.
// - hwp-nested-table-*: a body table whose cell (row 0, column 1) contains a second table.
// - hwp-header-table-*: a header table. before/after differ only in one cell text.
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

function cellParagraphPath(tablePath, cellIndex, cellParagraph = 0) {
  return JSON.stringify([
    ...tablePath.slice(0, -1),
    { ...tablePath[tablePath.length - 1], cellIndex, cellParaIndex: cellParagraph },
  ]);
}

function buildNestedDocument(innerFirstCellText) {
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
    [innerFirstCellText, "안쪽 나", "안쪽 다", "안쪽 라"].forEach((text, cellIndex) => {
      const path = inner.cellPath.map((step, index) => index === inner.cellPath.length - 1 ? { ...step, cellIndex } : step);
      check(document.insertTextInCellByPath(0, outer.paraIdx, JSON.stringify(path), 0, text));
    });
    return document.exportHwp();
  } finally {
    document.free();
  }
}

function buildHeaderDocument(firstCellText) {
  const document = HwpDocument.createEmpty();
  try {
    check(document.insertText(0, 0, 0, "본문 첫 문단"));
    check(document.createHeaderFooter(0, true, 0));
    const header = JSON.parse(document.getControls()).find((control) => control.ctrlId === "head");
    if (!header) throw new Error("header control missing");
    const table = check(document.createTableInCellByPath(
      0,
      header.para,
      JSON.stringify([{ controlIndex: header.controlIndex, cellIndex: 0, cellParaIndex: 0 }]),
      0,
      JSON.stringify({ rowCount: 2, colCount: 2, treatAsChar: false }),
    ));
    [firstCellText, "머리 나", "머리 다", "머리 라"].forEach((text, cellIndex) => {
      const path = table.cellPath.map((step, index) => index === table.cellPath.length - 1 ? { ...step, cellIndex } : step);
      check(document.insertTextInCellByPath(0, header.para, JSON.stringify(path), 0, text));
    });
    return document.exportHwp();
  } finally {
    document.free();
  }
}

function layoutTables(document) {
  return JSON.parse(document.getPageControlLayout(0)).controls ?? [];
}

function verifyNested(bytes, expectedInnerFirstCell) {
  const document = new HwpDocument(new Uint8Array(bytes));
  try {
    const controls = layoutTables(document);
    const outer = controls.find((control) => control.type === "table" && !control.headerFooter && !control.cellPath);
    const inner = controls.find((control) => control.type === "table" && control.cellPath && !control.headerFooter);
    if (!outer || !inner) throw new Error("nested table structure missing from the generated fixture");
    const path = [...inner.cellPath, { controlIndex: inner.controlIdx }];
    const text = document.getTextInCellByPath(0, inner.parentParaIdx, cellParagraphPath(path, 0), 0, 20);
    if (text !== expectedInnerFirstCell) throw new Error(`inner cell text mismatch: ${JSON.stringify(text)}`);
  } finally {
    document.free();
  }
}

function verifyHeader(bytes, expectedFirstCell) {
  const document = new HwpDocument(new Uint8Array(bytes));
  try {
    const table = layoutTables(document).find((control) => control.type === "table" && control.headerFooter);
    if (!table) throw new Error("header table missing from the generated fixture");
    const prefix = { controlIndex: table.headerFooter.outerControlIdx, cellIndex: 0, cellParaIndex: table.paraIdx };
    const path = [prefix, { controlIndex: table.controlIdx }];
    const text = document.getTextInCellByPath(0, table.headerFooter.outerParaIdx, cellParagraphPath(path, 0), 0, 20);
    if (text !== expectedFirstCell) throw new Error(`header cell text mismatch: ${JSON.stringify(text)}`);
  } finally {
    document.free();
  }
}

function write(name, bytes) {
  const base64 = Buffer.from(bytes).toString("base64");
  fs.writeFileSync(new URL(name, OUT_DIR), `${base64}\n`);
  console.log(`${name} sha256=${createHash("sha256").update(bytes).digest("hex")} bytes=${bytes.length}`);
}

const nestedBefore = buildNestedDocument("안쪽 가");
const nestedAfter = buildNestedDocument("안쪽 가 바뀜");
verifyNested(nestedBefore, "안쪽 가");
verifyNested(nestedAfter, "안쪽 가 바뀜");
write("hwp-nested-table-before.hwp.b64", nestedBefore);
write("hwp-nested-table-after.hwp.b64", nestedAfter);

const headerBefore = buildHeaderDocument("머리 가");
const headerAfter = buildHeaderDocument("머리 가 바뀜");
verifyHeader(headerBefore, "머리 가");
verifyHeader(headerAfter, "머리 가 바뀜");
write("hwp-header-table-before.hwp.b64", headerBefore);
write("hwp-header-table-after.hwp.b64", headerAfter);
