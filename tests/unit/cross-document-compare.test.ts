import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { compareDocumentModels, type ComparisonModel } from "../../src/features/document-compare/documentComparison.ts";
import { crossComparisonOptions, formattingScopeForPair, type DocumentCompareOptions } from "../../src/features/document-compare/documentCompareClient.ts";
import { normalizeCrossComparisonModel } from "../../src/features/document-compare/crossDocumentNormalize.ts";
import { defaultFormattingMask } from "../../src/features/document-compare/formattingMask.ts";
import {
  getDocumentFileFamily,
  isSameDocumentFamilyPair,
  validateDocumentPairFormats,
} from "../../src/features/document-compare/documentFormat.ts";

const ENCODER = new TextEncoder();

function zipBuffer(entry: string) {
  const name = ENCODER.encode(entry);
  const bytes = new Uint8Array(4 + name.length);
  bytes.set([0x50, 0x4b, 0x03, 0x04]);
  bytes.set(name, 4);
  return bytes.buffer;
}

function compoundBuffer(stream: string) {
  const encoded = new Uint8Array(stream.length * 2);
  for (let index = 0; index < stream.length; index += 1) encoded[index * 2] = stream.charCodeAt(index);
  const bytes = new Uint8Array(8 + encoded.length);
  bytes.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  bytes.set(encoded, 8);
  return bytes.buffer;
}

function documentFile(name: string, buffer: ArrayBuffer) {
  return new File([buffer], name);
}

function model(text: string, cellText = ""): ComparisonModel {
  return {
    warnings: [],
    blocks: [
      { type: "paragraph", text, format: "bold", formatRuns: [{ text, style: "b" }], location: "문단 1" },
      ...(cellText ? [{
        type: "table" as const,
        text: cellText,
        format: "",
        location: "표 1",
        table: {
          location: "표 1",
          grid: [[{ text: cellText, format: "italic", location: "표 1 1행 1열", segments: [], comments: [] }]],
        },
      }] : []),
    ],
    headerFooter: [],
    notes: [],
  };
}

test("교차 포맷 쌍은 cross로 허용되고 암호화·미확인 형식은 거부된다", () => {
  const crossPairs: Array<["docx" | "doc", "hwp" | "hwpx"]> = [
    ["docx", "hwp"], ["docx", "hwpx"], ["doc", "hwp"], ["doc", "hwpx"],
  ];
  for (const [before, after] of crossPairs) {
    for (const [left, right] of [[before, after], [after, before]] as const) {
      const pair = validateDocumentPairFormats(left, right, "ko");
      assert.deepEqual(pair, { before: left, after: right, family: "cross", trackedDocxEligible: false });
    }
  }
  assert.throws(() => validateDocumentPairFormats("encrypted-office", "docx", "ko"), /암호로 보호된 Word 파일/);
  assert.throws(() => validateDocumentPairFormats("docx", "unknown", "en"), /actual file format/);
});

test("교차 정규화는 특수 공백과 줄 끝 공백을 정리한다", () => {
  const normalized = normalizeCrossComparisonModel(model("개요\u00A0내용\u3000  \n두 번째 줄\t "), { ignoreAutoNumbering: true });
  assert.equal(normalized.blocks[0].text, "개요 내용\n두 번째 줄");
  assert.equal(normalized.blocks[0].format, "");
  assert.equal(normalized.blocks[0].formatRuns, undefined);
});

test("자동 번호·글머리 무시는 번호 표기 차이로 생기는 변경을 없앤다", () => {
  const before = normalizeCrossComparisonModel(model("1. 개요\n- 항목"), { ignoreAutoNumbering: true });
  const after = normalizeCrossComparisonModel(model("① 개요\n• 항목"), { ignoreAutoNumbering: true });
  const compared = compareDocumentModels("before.docx", "after.hwp", before, after,
    { formatting: false, tables: true, metadata: true }, "ko");
  assert.equal(compared.changes.length, 0);

  const strictBefore = normalizeCrossComparisonModel(model("1. 개요"), { ignoreAutoNumbering: false });
  const strictAfter = normalizeCrossComparisonModel(model("① 개요"), { ignoreAutoNumbering: false });
  const strictCompared = compareDocumentModels("before.docx", "after.hwp", strictBefore, strictAfter,
    { formatting: false, tables: true, metadata: true }, "ko");
  assert.equal(strictCompared.changes.length, 1);
});

test("교차 비교에서 표 셀 글자 변경을 정확히 검출한다", () => {
  const before = normalizeCrossComparisonModel(model("개요", "기존 값"), { ignoreAutoNumbering: true });
  const after = normalizeCrossComparisonModel(model("개요", "수정 값"), { ignoreAutoNumbering: true });
  const compared = compareDocumentModels("before.docx", "after.hwp", before, after,
    { formatting: false, tables: true, metadata: true }, "ko");
  assert.equal(compared.changes.filter((change) => change.kind === "changed").length, 1);
  assert.equal(compared.tables[0].before[0][0].text, "기존 값");
  assert.equal(compared.tables[0].after[0][0].text, "수정 값");
});

test("세부 서식 마스크가 꺼져 있어도 교차 비교 옵션은 HWP 모델에서 크래시하지 않는다", () => {
  const options: DocumentCompareOptions = {
    formatting: true,
    formattingMask: { ...defaultFormattingMask, numbering: false, color: false },
    tables: true,
    metadata: true,
    trackedDocument: true,
    rewriteRevisionAuthor: false,
    revisionAuthor: "Worklazy Tools",
    ignoreAutoNumbering: true,
  };
  const applied = formattingScopeForPair(false, options);
  assert.deepEqual(applied.formattingMask, defaultFormattingMask);

  const crossOptions = crossComparisonOptions(options);
  assert.equal(crossOptions.formatting, false);
  assert.equal(crossOptions.metadata, false);
  assert.equal(crossOptions.tables, true);
  assert.equal(crossOptions.requestedFormattingMask, undefined);
  assert.deepEqual(crossOptions.formattingMask, defaultFormattingMask);

  const wordModel = model("1. 개요");
  wordModel.sourceInventory = [{ part: "/word/document.xml", path: [0], kind: "paragraph", rawText: "1. 개요" }];
  const hwpModel = model("① 개요");
  const compared = compareDocumentModels("before.docx", "after.hwp",
    normalizeCrossComparisonModel(wordModel, { ignoreAutoNumbering: true }),
    normalizeCrossComparisonModel(hwpModel, { ignoreAutoNumbering: true }),
    crossOptions, "ko");
  assert.equal(compared.changes.length, 0);

  const withoutTables = crossComparisonOptions({ ...options, tables: false });
  assert.equal(withoutTables.tables, false);
  const tableCompared = compareDocumentModels("before.docx", "after.hwp",
    normalizeCrossComparisonModel(wordModel, { ignoreAutoNumbering: true }),
    normalizeCrossComparisonModel(hwpModel, { ignoreAutoNumbering: true }),
    withoutTables, "ko");
  assert.equal(tableCompared.tables.length, 0);
});

test("실제 매직바이트 기준으로 동종·이종 문서 쌍을 판별한다", async () => {
  const docx = documentFile("a.docx", zipBuffer("word/document.xml"));
  const doc = documentFile("b.doc", compoundBuffer("WordDocument"));
  const hwp = documentFile("c.hwp", compoundBuffer("FileHeader"));
  const hwpx = documentFile("d.hwpx", zipBuffer("Contents/content.hpf"));

  assert.equal(await getDocumentFileFamily(docx), "word");
  assert.equal(await getDocumentFileFamily(doc), "word");
  assert.equal(await getDocumentFileFamily(hwp), "hwp");
  assert.equal(await getDocumentFileFamily(hwpx), "hwp");
  assert.equal(await isSameDocumentFamilyPair(docx, doc), true);
  assert.equal(await isSameDocumentFamilyPair(hwp, hwpx), true);
  assert.equal(await isSameDocumentFamilyPair(docx, hwp), false);
  assert.equal(await isSameDocumentFamilyPair(doc, hwpx), false);
});

test("WASM 3개 워커는 실패 후 재초기화 가능한 createRhwpInitializer를 사용한다", () => {
  const workers = [
    "src/features/hwp-compare/hwp-compare.worker.ts",
    "src/features/hwp-compare/hwp-pageview.worker.ts",
    "src/features/pdf-editor/stirlingDocument.worker.ts",
  ];
  for (const file of workers) {
    const source = readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
    assert.match(source, /createRhwpInitializer/, file);
    assert.doesNotMatch(source, /let initialization\b|let rhwpReady\b/, file);
  }
});
