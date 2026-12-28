import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createMarkedDocxCopy } from "../src/features/document-compare/pageView/wordMarkedDocx.ts";
import { scanImageDataForColorBoxes } from "../src/features/document-compare/pageView/pdfColorScan.ts";

const SAMPLES_DIR = new URL("./fixtures/document-compare/wide-table/", import.meta.url);
const BEFORE_SAMPLE = new URL("docx-wide-table-before.docx", SAMPLES_DIR);
const AFTER_SAMPLE = new URL("docx-wide-table-after.docx", SAMPLES_DIR);

function ppmToRgba(ppmFile) {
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
  readToken();
  pos += 1;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, p = pos; i < width * height; i += 1, p += 3) {
    rgba[i * 4] = buf[p];
    rgba[i * 4 + 1] = buf[p + 1];
    rgba[i * 4 + 2] = buf[p + 2];
    rgba[i * 4 + 3] = 255;
  }
  return { width, height, rgba };
}

test("real 58x22 DOCX sample: marked copies render through LibreOffice and recover all 9 change boxes", async () => {
  assert.ok(fs.existsSync(BEFORE_SAMPLE), "repository fixture docx-wide-table-before.docx must exist");
  assert.ok(fs.existsSync(AFTER_SAMPLE), "repository fixture docx-wide-table-after.docx must exist");

  const targets = [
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
    ...[
      ["t0r2c2", 0, 2, 2],
      ["t0r2c3", 0, 2, 3],
      ["t0r3c2", 0, 3, 2],
      ["t0r3c3", 0, 3, 3],
      ["t1r4c1", 1, 4, 1],
      ["t1r21c4", 1, 21, 4],
      ["t1r38c20", 1, 38, 20],
      ["t1r51c15", 1, 51, 15],
    ].map(([id, ti, r, c], idx) => ({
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
    for (const [side, samplePath] of [["before", BEFORE_SAMPLE], ["after", AFTER_SAMPLE]]) {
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

      const foundIds = new Map();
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
      assert.equal(foundIds.get("p3")?.page, 0);
      assert.ok((foundIds.get("t1r51c15")?.page ?? -1) >= 2);
      assert.ok(foundIds.has("t1r38c20"), `${side}: empty cell t1r38c20 must be detected`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
