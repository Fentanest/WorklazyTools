import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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

const SAMPLES_DIR = "/home/better0101/projects/worklazytools/wt/_captures/opus-design-doccompare-20261210/samples";
const BEFORE_SAMPLE = path.join(SAMPLES_DIR, "docx-wide-table-before.docx");
const AFTER_SAMPLE = path.join(SAMPLES_DIR, "docx-wide-table-after.docx");

function hasCommand(cmd: string): boolean {
  try {
    execFileSync("which", [cmd], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function ppmToRgba(ppmFile: string): { width: number; height: number; rgba: Uint8ClampedArray } {
  const buf = fs.readFileSync(ppmFile);
  let pos = 0;
  const readToken = () => {
    while (pos < buf.length) {
      if (buf[pos] === 35) {
        while (pos < buf.length && buf[pos] !== 10) pos += 1;
      } else if (buf[pos] <= 32) {
        pos += 1;
      } else {
        break;
      }
    }
    let token = "";
    while (pos < buf.length && buf[pos] > 32) {
      token += String.fromCharCode(buf[pos]);
      pos += 1;
    }
    return token;
  };
  const magic = readToken();
  assert.equal(magic, "P6");
  const width = Number.parseInt(readToken(), 10);
  const height = Number.parseInt(readToken(), 10);
  readToken(); // maxval 255
  pos += 1; // single whitespace byte after maxval
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, p = pos; i < width * height; i += 1, p += 3) {
    rgba[i * 4] = buf[p];
    rgba[i * 4 + 1] = buf[p + 1];
    rgba[i * 4 + 2] = buf[p + 2];
    rgba[i * 4 + 3] = 255;
  }
  return { width, height, rgba };
}

test("real 58x22 DOCX sample: marked copies render through LibreOffice and recover all 9 change boxes", async (t) => {
  if (!fs.existsSync(BEFORE_SAMPLE) || !fs.existsSync(AFTER_SAMPLE) || !hasCommand("soffice") || !hasCommand("pdftoppm")) {
    t.skip("Host LibreOffice or opus-design-doccompare 58x22 DOCX sample not present");
    return;
  }

  // Exact 9 changes in the 58x22 DOCX design sample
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

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wl-doccompare-c2-"));
  try {
    for (const [side, samplePath] of [["before", BEFORE_SAMPLE], ["after", AFTER_SAMPLE]] as const) {
      const srcBytes = fs.readFileSync(samplePath);
      const marked = await createMarkedDocxCopy(srcBytes, side, targets);
      assert.equal(marked.markedCount, 9, `${side}: all 9 targets should be marked`);

      const markedPath = path.join(tmpDir, `marked-${side}.docx`);
      fs.writeFileSync(markedPath, marked.markedBytes);
      execFileSync("soffice", ["--headless", "--convert-to", "pdf", markedPath, "--outdir", tmpDir], {
        stdio: "ignore",
        timeout: 120_000,
      });

      const pdfPath = path.join(tmpDir, `marked-${side}.pdf`);
      const prefix = path.join(tmpDir, `page-${side}`);
      execFileSync("pdftoppm", ["-r", "96", pdfPath, prefix], { stdio: "ignore", timeout: 60_000 });

      const ppmFiles = fs
        .readdirSync(tmpDir)
        .filter((name) => name.startsWith(`page-${side}-`) && name.endsWith(".ppm"))
        .sort();
      assert.ok(ppmFiles.length >= 4, `${side}: expected at least 4 rendered pages, got ${ppmFiles.length}`);

      const foundIds = new Map<string, { page: number; w: number; h: number }>();
      for (let p = 0; p < ppmFiles.length; p += 1) {
        const { width, height, rgba } = ppmToRgba(path.join(tmpDir, ppmFiles[p]));
        const detected = scanImageDataForColorBoxes(rgba, width, height, marked.colorMap);
        for (const [id, box] of Object.entries(detected)) {
          foundIds.set(id, { page: p, w: box.w, h: box.h });
        }
      }

      assert.equal(
        foundIds.size,
        9,
        `${side}: expected 9 detected boxes, found ${foundIds.size} (${[...foundIds.keys()].join(",")})`,
      );
      // Verify 1st paragraph is on page 1 (0-based 0) and Table 2 row 52 col 16 is on last page
      assert.equal(foundIds.get("p3")?.page, 0);
      assert.ok((foundIds.get("t1r51c15")?.page ?? -1) >= 2);
      // Empty cell t1r38c20 (before was empty!) must still be detected accurately
      assert.ok(foundIds.has("t1r38c20"), `${side}: empty cell t1r38c20 must be detected`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
