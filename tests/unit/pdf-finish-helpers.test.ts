import assert from "node:assert/strict";
import test from "node:test";

import { build } from "esbuild";

import {
  colorComponents,
  engineErrorForPreflight,
  normalizeRotation,
  policyFilename,
  templatePosition,
  validateOptions,
  type PdfFinishDecorationOptions,
} from "../../src/features/pdf-editor/finish/engineValidation.ts";
import { fontNeedsNoto } from "../../src/features/pdf-editor/finish/enginePlan.ts";

const baseOptions = (overrides: Partial<PdfFinishDecorationOptions> = {}): PdfFinishDecorationOptions => ({
  template: "Page {page}",
  region: "bottom-center",
  fontSize: 10,
  color: "#34343a",
  margin: 24,
  startNumber: 1,
  startPage: 1,
  excludeCover: false,
  ...overrides,
});

async function loadFinishHelpers() {
  const result = await build({
    entryPoints: ["src/features/pdf-editor/pdfFinishHelpers.ts"],
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    logLevel: "silent",
    define: { "import.meta.env": JSON.stringify({ BASE_URL: "/" }) },
    plugins: [{
      name: "url-asset",
      setup(builder) {
        builder.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: "url-asset" }));
        builder.onLoad({ filter: /.*/, namespace: "url-asset" }, () => ({ contents: 'export default "";', loader: "js" }));
      },
    }],
  });
  return await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`);
}

test("finish validation normalizes rotations and converts color channels", () => {
  assert.equal(normalizeRotation(89), 90);
  assert.equal(normalizeRotation(-90), 270);
  assert.equal(normalizeRotation(450), 90);
  assert.deepEqual(colorComponents("#ff8000").map((value) => Math.round(value * 255)), [255, 128, 0]);
});

test("finish options accept valid decoration settings and reject out-of-contract values", () => {
  const valid = baseOptions({
    textDecorations: [baseOptions({ filenamePolicy: { limit: 12 } })],
    watermark: {
      content: "text",
      layer: "foreground",
      pattern: "single",
      region: "center",
      rotation: -30,
      opacity: 0.2,
      sizePercent: 60,
      gap: 72,
      offsetX: 0,
      offsetY: 0,
    },
  });
  assert.doesNotThrow(() => validateOptions(valid));
  assert.throws(() => validateOptions(baseOptions({ margin: 145 })), /PDF_FINISH_INVALID_FIELD/);
  assert.throws(() => validateOptions(baseOptions({ textDecorations: [baseOptions({ filenamePolicy: { limit: 0 } })] })), /PDF_FINISH_INVALID_FIELD/);
  assert.throws(() => validateOptions(baseOptions({ watermark: { ...valid.watermark!, sizePercent: 0 } })), /PDF_FINISH_INVALID_FIELD/);
});

test("finish filename policy applies grapheme limits and keeps null limits intact", () => {
  const options = (limit: number | null) => baseOptions({
    template: "{filename}",
    filenamePolicy: { limit },
  }) as PdfFinishDecorationOptions & { filenamePolicy: { limit: number | null } };
  assert.equal(policyFilename("document.pdf", options(4)), "doc\u2026");
  assert.equal(policyFilename("document.pdf", options(null)), "document");
  assert.equal(policyFilename("document.pdf", baseOptions({ template: "{filename}" })), "document");
});

test("finish template positions and preflight errors keep their reported coordinates", () => {
  assert.deepEqual(templatePosition("ab\ncd", 4), { line: 2, column: 2 });
  const error = engineErrorForPreflight([
    { code: "missing-glyph", field: "template", fileKey: "main", physicalPage: 2, line: 1, column: 3, codePoint: 0x2603 },
    { code: "missing-glyph", field: "template", fileKey: "main", physicalPage: 4, line: 1, column: 1, codePoint: 0x2602 },
  ]);
  assert.equal(error.code, "missing-glyph");
  assert.deepEqual(error.details.missing, [
    { field: "main", physicalPage: 2, line: 1, column: 3, codePoint: 0x2603 },
    { field: "main", physicalPage: 4, line: 1, column: 1, codePoint: 0x2602 },
  ]);
});

test("finish font scanning distinguishes Helvetica-covered ASCII from missing Hangul", () => {
  const ascii = { physicalPage: 1, prepared: { lines: ["Page 1"] } };
  const hangul = { physicalPage: 1, prepared: { lines: [String.fromCodePoint(0xd55c)] } };
  assert.equal(fontNeedsNoto([ascii as never]), false);
  assert.equal(fontNeedsNoto([hangul as never]), true);
});

test("finish helpers format preflight/warning copy and parse numeric fields", async () => {
  const helpers = await loadFinishHelpers();
  assert.equal(helpers.numericInput("  12 "), 12);
  assert.ok(Number.isNaN(helpers.numericInput(" ")));
  assert.deepEqual(helpers.initialStamp(1.5), { cx: 0.75, cy: 0.78, rw: 0.28, aspect: 1.5 });
  assert.equal(helpers.implementedTab("watermark"), "watermark");
  assert.deepEqual(helpers.emptySelection(), { totalPages: 0, exactPages: [], parity: "all", rangeText: "", canExecute: false });
  const copy = {
    preflightErrors: { "narrow-region": "Page {{page}} line {{line}} column {{column}}" },
    warnings: { "embedded-font": "Embedded {{count}} of {{total}}" },
    errors: { "unreadable-document": "Unreadable PDF" },
  };
  assert.equal(helpers.formatPreflightError(copy, { code: "narrow-region", field: "fontSize", fileKey: "main", physicalPage: 3, line: 2, column: 4 }), "Page 3 line 2 column 4");
  assert.equal(helpers.formatFinishWarning(copy, "embedded-font", 2), "Embedded 2 of 7.6");
  assert.equal(helpers.inspectionErrorMessage(new Error("bad"), "en", copy), "Unreadable PDF");
});
