import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildStirlingLines,
  buildStirlingSlide,
  dedupeGlyphs,
  dropShadowText,
  type FontInfo,
  type Glyph,
  type PageData,
} from "../../src/features/pdf-editor/stirlingLayout.ts";

const REGULAR: FontInfo = { family: "Helvetica", bold: false, italic: false, serif: false, mono: false };
const BOLD: FontInfo = { family: "Helvetica", bold: true, italic: false, serif: false, mono: false };

function makeGlyph(overrides: Partial<Glyph> & Pick<Glyph, "text" | "x">): Glyph {
  const size = overrides.size ?? 20;
  return {
    width: size * 0.6,
    baseline: 100,
    size,
    ascent: size * 0.8,
    descent: size * 0.2,
    font: REGULAR,
    rgb: 0x000000,
    seq: 0,
    spaceWidth: size * 0.28,
    invisible: false,
    rotation: 0,
    ...overrides,
  };
}

function makeTrackedGlyphs(words: string[], size: number, glyphWidth: number, letterGap: number, wordGap: number): Glyph[] {
  const glyphs: Glyph[] = [];
  let x = 72;
  for (let wi = 0; wi < words.length; wi++) {
    for (const ch of words[wi]) {
      glyphs.push(makeGlyph({ text: ch, x, width: glyphWidth, size, seq: glyphs.length, spaceWidth: size * 0.28 }));
      x += glyphWidth + letterGap;
    }
    x += wordGap - letterGap;
  }
  return glyphs;
}

test("buildStirlingLines keeps wide-tracked title on one line and splits cells wider than 1.5em", () => {
  // 1.05em gap (21pt at 20pt size) exceeds the old 0.9em (18pt) break threshold,
  // but stays below MAX_TRACKING_EM (1.5em = 30pt).
  const titleGlyphs = makeTrackedGlyphs(["ANNUAL", "REPORT"], 20, 12, 21, 34);
  const titleLines = buildStirlingLines(titleGlyphs);
  assert.equal(titleLines.length, 1);
  assert.equal(titleLines[0].text, "ANNUAL REPORT");

  // Single-character cells spaced 2.0em (40pt) apart exceed 1.5em and must split.
  const cellGlyphs: Glyph[] = [];
  let x = 72;
  for (const ch of ["A", "B", "C", "D", "E", "F", "G", "H"]) {
    cellGlyphs.push(makeGlyph({ text: ch, x, width: 12, size: 20, seq: cellGlyphs.length }));
    x += 12 + 40;
  }
  const cellLines = buildStirlingLines(cellGlyphs);
  assert.equal(cellLines.length, 8);
  assert.deepEqual(cellLines.map(line => line.text), ["A", "B", "C", "D", "E", "F", "G", "H"]);
});

test("buildStirlingLines and buildStirlingSlide compute RunStyle.spacing for tracked runs", () => {
  const pageOf = (glyphs: Glyph[]): PageData => ({
    index: 0,
    width: 612,
    height: 792,
    direction: 0,
    glyphs,
    hidden: [],
    rotated: [],
    pictures: [],
    annotations: 0,
  });

  // Condensed by 0.5pt per glyph (RunBuilder 9797ef71 TrackedTextTest case).
  const condensed = makeTrackedGlyphs(["Annual", "Operations", "Report"], 28, 14, -0.5, 6.3);
  const condensedSlide = buildStirlingSlide(pageOf(condensed));
  assert.equal(condensedSlide.shapes.length, 1);
  assert.equal(condensedSlide.shapes[0].kind, "text");
  assert.equal(condensedSlide.shapes[0].style.spacing, -0.5);

  // Expanded by 3.5pt per glyph.
  const expanded = makeTrackedGlyphs(["ANNUAL", "REPORT"], 20, 13, 3.5, 16);
  const expandedLines = buildStirlingLines(expanded);
  assert.equal(expandedLines.length, 1);
  assert.equal(expandedLines[0].text, "ANNUAL REPORT");
  assert.equal(expandedLines[0].spacing, 3.5);

  // Normal width and slight pair kerning (< 0.3pt) do not emit spacing.
  const normal = makeTrackedGlyphs(["Annual", "Operations", "Report"], 28, 14, 0, 6.3);
  assert.equal(buildStirlingLines(normal)[0].spacing, undefined);
  const slight = makeTrackedGlyphs(["Annual", "Operations", "Report"], 28, 14, -0.1, 6.3);
  assert.equal(buildStirlingLines(slight)[0].spacing, undefined);
});

test("dropShadowText removes differently-colored shadow runs and collapses same-color fake bold", () => {
  // Multi-character PDF.js item: gray shadow drawn first at (73.5, 101.5), black text on top at (72, 100).
  const shadow = makeGlyph({ text: "Shadowed Heading", x: 73.5, width: 150, baseline: 101.5, size: 18, rgb: 0xb2b2b2, seq: 0 });
  const foreground = makeGlyph({ text: "Shadowed Heading", x: 72, width: 150, baseline: 100, size: 18, rgb: 0x000000, seq: 1 });
  const cleaned = dropShadowText([shadow, foreground]);
  assert.equal(cleaned.length, 1);
  assert.equal(cleaned[0].rgb, 0x000000);
  assert.equal(cleaned[0].x, 72);

  // Same-color fake bold: keeps first copy once and marks a fresh FontInfo bold without mutating REGULAR.
  const first = makeGlyph({ text: "Fake Bold Title", x: 72, width: 140, baseline: 140, size: 18, rgb: 0x111111, seq: 0, font: REGULAR });
  const second = makeGlyph({ text: "Fake Bold Title", x: 72.3, width: 140, baseline: 140, size: 18, rgb: 0x111111, seq: 1, font: REGULAR });
  const bolded = dropShadowText([first, second]);
  assert.equal(bolded.length, 1);
  assert.equal(bolded[0].font.bold, true);
  assert.equal(REGULAR.bold, false);
});

test("dropShadowText and dedupeGlyphs preserve normal bold, overlapping paragraphs, and doubled letters", () => {
  const normalBold = makeGlyph({ text: "Normal Bold Text", x: 72, width: 140, baseline: 100, size: 16, font: BOLD, seq: 0 });
  const line1 = makeGlyph({ text: "First overlap line", x: 72, width: 120, baseline: 130, size: 14, seq: 1 });
  const line2 = makeGlyph({ text: "Second overlap line", x: 72, width: 130, baseline: 138, size: 14, seq: 2 });
  const doubled = makeGlyph({ text: "Balloons fill all small rooms.", x: 72, width: 180, baseline: 170, size: 12, seq: 3 });

  // Tiny 2pt consecutive doubled letters ("l", "l") must survive dedupe via seq - 1 guard.
  const tinyL1 = makeGlyph({ text: "l", x: 72.0, width: 0.5, baseline: 200, size: 2, seq: 4 });
  const tinyL2 = makeGlyph({ text: "l", x: 72.5, width: 0.5, baseline: 200, size: 2, seq: 5 });

  // Tiny 2pt fake-bold overprint of the same glyph at +0.25pt offset must be deduped and marked bold.
  const tinyOver1 = makeGlyph({ text: "i", x: 80.0, width: 0.5, baseline: 200, size: 2, seq: 6 });
  const tinyOver2 = makeGlyph({ text: "i", x: 80.25, width: 0.5, baseline: 200, size: 2, seq: 7 });

  const input = [normalBold, line1, line2, doubled, tinyL1, tinyL2, tinyOver1, tinyOver2];
  const result = dedupeGlyphs(dropShadowText(input));
  assert.deepEqual(
    result.map(g => g.text),
    ["Normal Bold Text", "First overlap line", "Second overlap line", "Balloons fill all small rooms.", "l", "l", "i"],
  );
  assert.equal(result[0].font.bold, true);
  assert.equal(result[6].font.bold, true);
  assert.equal(REGULAR.bold, false);
});
