import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import JSZip from "jszip";

import type { PageOverlayTarget } from "../../src/features/document-compare/pageView/types.ts";
import {
  collectUsedHexColors,
  createMarkedDocxCopy,
  pickDistinctMarkerColors,
  resolveWordParagraphOneBased,
} from "../../src/features/document-compare/pageView/wordMarkedDocx.ts";
import {
  parseHexRgb,
  scanImageDataForColorBoxes,
} from "../../src/features/document-compare/pageView/pdfColorScan.ts";

const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

async function buildSampleDocx(documentXml: string): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  zip.file("word/document.xml", documentXml);
  return zip.generateAsync({ type: "uint8array" });
}

test("pickDistinctMarkerColors avoids existing document colors and keeps palette separated", () => {
  const used = collectUsedHexColors([
    `<w:shd w:val="clear" w:fill="E7ECF3"/><w:shd w:val="clear" w:fill="DCF0FC"/><w:shd w:val="clear" w:fill="FCDEFA"/>`,
  ]);
  assert.equal(used.has("E7ECF3"), true);

  const beforeColors = pickDistinctMarkerColors(used, 24, "before");
  const afterColors = pickDistinctMarkerColors(used, 24, "after");
  assert.equal(beforeColors.length, 24);
  assert.equal(afterColors.length, 24);
  assert.equal(new Set(beforeColors).size, 24);
  assert.equal(new Set(afterColors).size, 24);

  for (const hex of [...beforeColors, ...afterColors]) {
    assert.equal(used.has(hex), false, `marker color ${hex} collided with existing doc color`);
  }

  // Verify L-infinity separation >= 4 within each side's first-pass palette
  for (const list of [beforeColors, afterColors]) {
    for (let i = 0; i < list.length; i += 1) {
      const a = parseHexRgb(list[i]);
      for (let j = i + 1; j < list.length; j += 1) {
        const b = parseHexRgb(list[j]);
        const dist = Math.max(
          Math.abs(((a >> 16) & 0xff) - ((b >> 16) & 0xff)),
          Math.abs(((a >> 8) & 0xff) - ((b >> 8) & 0xff)),
          Math.abs((a & 0xff) - (b & 0xff)),
        );
        assert.ok(dist >= 4, `marker colors ${list[i]} and ${list[j]} too close (${dist})`);
      }
    }
  }
});

test("resolveWordParagraphOneBased parses Korean, English, and explicit 0-based indices", () => {
  assert.equal(resolveWordParagraphOneBased("본문 3번째 문단"), 3);
  assert.equal(resolveWordParagraphOneBased("Body paragraph 12"), 12);
  assert.equal(resolveWordParagraphOneBased("1쪽 4문단"), 4);
  assert.equal(resolveWordParagraphOneBased("표 2 · 5행 2열"), null);
  assert.equal(resolveWordParagraphOneBased("", 2), 3);
});

test("createMarkedDocxCopy marks paragraphs, merged gridSpan/vMerge cells, and preserves original bytes", async () => {
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${W_NS}">
  <w:body>
    <w:p><w:r><w:t>제목</w:t></w:r></w:p>
    <w:p><w:pPr><w:jc w:val="left"/></w:pPr><w:r><w:rPr><w:shd w:val="clear" w:fill="FFFFFF"/></w:rPr><w:t>20일까지 제출</w:t></w:r></w:p>
    <w:tbl>
      <w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>
      <w:tr>
        <w:tc><w:tcPr><w:vMerge w:val="restart"/><w:shd w:val="clear" w:fill="E7ECF3"/><w:vAlign w:val="center"/></w:tcPr><w:p><w:r><w:t>구분</w:t></w:r></w:p></w:tc>
        <w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>합계</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc>
        <w:tc><w:p><w:r><w:t>100</w:t></w:r></w:p></w:tc>
        <w:tc><w:tcPr><w:vAlign w:val="center"/></w:tcPr><w:p><w:r><w:t>200</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`;

  const originalBytes = await buildSampleDocx(xml);
  const originalSnapshot = Buffer.from(originalBytes);

  const targets: PageOverlayTarget[] = [
    {
      id: "p2",
      number: 1,
      kind: "changed",
      where: "paragraph",
      label: "본문 2번째 문단",
      beforeText: "20일까지 제출",
      afterText: "24일까지 제출",
      segments: [],
      sourceRef: { where: "paragraph", beforeLocation: "본문 2번째 문단", afterLocation: "본문 2번째 문단" },
    },
    {
      id: "t0r0c0",
      number: 2,
      kind: "changed",
      where: "cell",
      label: "표 1 · 1행 1열",
      beforeText: "구분",
      afterText: "분류",
      segments: [],
      sourceRef: {
        where: "cell",
        tableIndex: 0,
        beforeTableIndex: 0,
        afterTableIndex: 0,
        beforeRow: 0,
        beforeCol: 0,
        afterRow: 0,
        afterCol: 0,
      },
    },
    {
      id: "t0r1c2",
      number: 3,
      kind: "changed",
      where: "cell",
      label: "표 1 · 2행 3열",
      beforeText: "200",
      afterText: "250",
      segments: [],
      sourceRef: {
        where: "cell",
        tableIndex: 0,
        beforeTableIndex: 0,
        afterTableIndex: 0,
        beforeRow: 1,
        beforeCol: 2,
        afterRow: 1,
        afterCol: 2,
      },
    },
  ];

  const marked = await createMarkedDocxCopy(originalBytes, "after", targets);
  // Original bytes untouched
  assert.deepEqual(Buffer.from(originalBytes), originalSnapshot);
  assert.equal(marked.markedCount, 3);
  assert.equal(Object.keys(marked.colorMap).length, 3);
  assert.ok(marked.colorMap.p2);
  assert.ok(marked.colorMap.t0r0c0);
  assert.ok(marked.colorMap.t0r1c2);

  const outZip = await JSZip.loadAsync(marked.markedBytes);
  const outXml = await outZip.file("word/document.xml")!.async("string");

  // Paragraph shd must appear before <w:jc>, and run-level white shd stripped
  assert.ok(outXml.includes(`w:fill="${marked.colorMap.p2}"`));
  assert.ok(outXml.indexOf(`w:fill="${marked.colorMap.p2}"`) < outXml.indexOf("<w:jc"));
  assert.ok(!outXml.includes('w:fill="FFFFFF"'));

  // Vertically merged cell (0,0) AND its continuation (1,0) must both have the marker color
  const vMergeMatches = outXml.match(new RegExp(`w:fill="${marked.colorMap.t0r0c0}"`, "g")) ?? [];
  assert.equal(vMergeMatches.length, 2, "both vMerge restart and continuation cells must be shaded");

  // Cell (1,2) shd must appear before <w:vAlign>
  const c2Idx = outXml.indexOf(`w:fill="${marked.colorMap.t0r1c2}"`);
  assert.ok(c2Idx > 0);
  assert.ok(c2Idx < outXml.lastIndexOf("<w:vAlign"));
});

test("scanImageDataForColorBoxes finds exact boxes, handles ±1 rounding, and ignores tiny noise", () => {
  const width = 40;
  const height = 30;
  const rgba = new Uint8ClampedArray(width * height * 4).fill(255);

  const paintRect = (x0: number, y0: number, w: number, h: number, r: number, g: number, b: number) => {
    for (let y = y0; y < y0 + h; y += 1) {
      for (let x = x0; x < x0 + w; x += 1) {
        const idx = (y * width + x) * 4;
        rgba[idx] = r;
        rgba[idx + 1] = g;
        rgba[idx + 2] = b;
        rgba[idx + 3] = 255;
      }
    }
  };

  // Exact match box for idA (#FCDEFA)
  paintRect(5, 4, 10, 6, 0xfc, 0xde, 0xfa);
  // Off-by-1 rounded box for idB (#F8D6F2 -> rendered as #F7D6F2)
  paintRect(20, 12, 8, 5, 0xf7, 0xd6, 0xf2);
  // 2px noise for idC (#F4CEEA) -> must be ignored (< minPixels 4)
  paintRect(0, 0, 2, 1, 0xf4, 0xce, 0xea);

  const boxes = scanImageDataForColorBoxes(rgba, width, height, {
    idA: "FCDEFA",
    idB: "F8D6F2",
    idC: "F4CEEA",
  });

  assert.deepEqual(boxes.idA, { x: 5, y: 4, w: 10, h: 6, pixelCount: 60 });
  assert.deepEqual(boxes.idB, { x: 20, y: 12, w: 8, h: 5, pixelCount: 40 });
  assert.equal(boxes.idC, undefined);
});

const SAMPLES_DIR = new URL("../fixtures/document-compare/wide-table/", import.meta.url);
const BEFORE_SAMPLE = new URL("docx-wide-table-before.docx", SAMPLES_DIR);
const AFTER_SAMPLE = new URL("docx-wide-table-after.docx", SAMPLES_DIR);

test("real 58x22 DOCX sample: createMarkedDocxCopy marks all 9 targets into valid OOXML and distinct scan colors", async () => {
  assert.ok(fs.existsSync(BEFORE_SAMPLE), "repository fixture docx-wide-table-before.docx must exist");
  assert.ok(fs.existsSync(AFTER_SAMPLE), "repository fixture docx-wide-table-after.docx must exist");

  const targets: PageOverlayTarget[] = [
    {
      id: "p3",
      number: 1,
      kind: "changed",
      where: "paragraph",
      label: "본문 3번째 문단",
      beforeText: "20일",
      afterText: "24일",
      segments: [],
      sourceRef: { where: "paragraph", beforeLocation: "본문 3번째 문단", afterLocation: "본문 3번째 문단" },
    },
    ...([
      ["t0r2c2", 0, 2, 2],
      ["t0r2c3", 0, 2, 3],
      ["t0r3c2", 0, 3, 2],
      ["t0r3c3", 0, 3, 3],
      ["t1r4c1", 1, 4, 1],
      ["t1r21c4", 1, 21, 4],
      ["t1r38c20", 1, 38, 20],
      ["t1r51c15", 1, 51, 15],
    ] as const).map(([id, ti, r, c], idx): PageOverlayTarget => ({
      id,
      number: idx + 2,
      kind: "changed",
      where: "cell",
      label: `표 ${ti + 1} · ${r + 1}행 ${c + 1}열`,
      beforeText: "",
      afterText: "",
      segments: [],
      sourceRef: {
        where: "cell",
        tableIndex: ti,
        beforeTableIndex: ti,
        afterTableIndex: ti,
        beforeRow: r,
        beforeCol: c,
        afterRow: r,
        afterCol: c,
      },
    })),
  ];

  for (const [side, samplePath] of [["before", BEFORE_SAMPLE], ["after", AFTER_SAMPLE]] as const) {
    const srcBytes = fs.readFileSync(samplePath);
    const snapshot = Buffer.from(srcBytes);
    const marked = await createMarkedDocxCopy(srcBytes, side, targets);
    assert.deepEqual(Buffer.from(srcBytes), snapshot, `${side}: source bytes must remain immutable`);
    assert.equal(marked.markedCount, 9, `${side}: all 9 targets should be marked`);
    assert.equal(Object.keys(marked.colorMap).length, 9, `${side}: 9 distinct target colors expected`);
    assert.equal(new Set(Object.values(marked.colorMap)).size, 9, `${side}: marker colors must be unique`);

    const zip = await JSZip.loadAsync(marked.markedBytes);
    const xml = await zip.file("word/document.xml")!.async("string");
    for (const target of targets) {
      const hex = marked.colorMap[target.id];
      assert.ok(hex, `${side}: missing marker hex for ${target.id}`);
      assert.ok(xml.includes(`w:fill="${hex}"`), `${side}: word/document.xml missing w:fill="${hex}" for ${target.id}`);
    }

    const width = 200;
    const height = 200;
    const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
    targets.forEach((target, idx) => {
      const rgb = parseHexRgb(marked.colorMap[target.id]);
      const r = (rgb >> 16) & 0xff;
      const g = (rgb >> 8) & 0xff;
      const b = rgb & 0xff;
      const x0 = 10 + (idx % 3) * 60;
      const y0 = 10 + Math.floor(idx / 3) * 60;
      for (let y = y0; y < y0 + 20; y += 1) {
        for (let x = x0; x < x0 + 30; x += 1) {
          const offset = (y * width + x) * 4;
          rgba[offset] = r;
          rgba[offset + 1] = g;
          rgba[offset + 2] = b;
          rgba[offset + 3] = 255;
        }
      }
    });
    const detected = scanImageDataForColorBoxes(rgba, width, height, marked.colorMap);
    assert.equal(Object.keys(detected).length, 9, `${side}: all 9 color markers must be recoverable`);
    assert.ok(detected.t1r38c20, `${side}: empty cell t1r38c20 marker must be recoverable`);
  }
});
