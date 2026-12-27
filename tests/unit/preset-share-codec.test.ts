import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_PRE_SEND_RULE_PRESET,
  PRE_SEND_RULE_BIT_ORDER,
  buildPreSendPresetUrl,
  decodePreSendRulePreset,
  encodePreSendRulePreset,
  parseRulePresetSearch,
} from "../../src/app/presetShareCodec.ts";

test("default preset keeps judgment rules on and encodes a canonical v1 token", () => {
  assert.equal(Object.keys(DEFAULT_PRE_SEND_RULE_PRESET).filter(key => key.startsWith("check")).length, 13);
  assert.equal(DEFAULT_PRE_SEND_RULE_PRESET.scrubPreviewDefault, false);
  assert.equal(DEFAULT_PRE_SEND_RULE_PRESET.strictWarningGate, true);
  assert.equal(DEFAULT_PRE_SEND_RULE_PRESET.fiscalStartMonth, 0);
  assert.equal(PRE_SEND_RULE_BIT_ORDER.length, 16);
  assert.equal(new Set(PRE_SEND_RULE_BIT_ORDER).size, 16);

  const token = encodePreSendRulePreset();
  assert.match(token, /^v1\.pre-send-check\.[A-Za-z0-9_-]{6}$/);
  assert.equal(token.includes("="), false);
  const decoded = decodePreSendRulePreset(token);
  assert.ok(decoded);
  assert.equal(decoded.toolSlug, "pre-send-check");
  assert.deepEqual(decoded.preset, DEFAULT_PRE_SEND_RULE_PRESET);
  assert.deepEqual(decoded.disabledRuleKeys, ["scrubPreviewDefault"]);
});

test("preset round trip preserves disabled rules, month and bit order", () => {
  const token = encodePreSendRulePreset({
    checkProfile: false,
    checkExif: false,
    strictWarningGate: false,
    scrubMetadataDefault: false,
    scrubPreviewDefault: true,
    fiscalStartMonth: 12,
  });
  const decoded = decodePreSendRulePreset(token);
  assert.ok(decoded);
  assert.equal(decoded.preset.fiscalStartMonth, 12);
  assert.equal(decoded.preset.checkProfile, false);
  assert.equal(decoded.preset.checkExif, false);
  assert.equal(decoded.preset.strictWarningGate, false);
  assert.equal(decoded.preset.scrubMetadataDefault, false);
  assert.equal(decoded.preset.scrubPreviewDefault, true);
  assert.deepEqual(decoded.disabledRuleKeys, [
    "checkProfile",
    "checkExif",
    "scrubMetadataDefault",
    "strictWarningGate",
  ]);
  assert.equal(decodePreSendRulePreset(encodePreSendRulePreset({ fiscalStartMonth: 1 }))?.preset.fiscalStartMonth, 1);
  assert.throws(() => encodePreSendRulePreset({ fiscalStartMonth: 13 }), RangeError);
});

test("tampered, malformed or free-text tokens decode to null", () => {
  const token = encodePreSendRulePreset();
  const segments = token.split(".");
  const last = segments[2];
  const swapped = `${last.slice(0, -1)}${last.endsWith("A") ? "B" : "A"}`;
  assert.equal(decodePreSendRulePreset(`${segments[0]}.${segments[1]}.${swapped}`), null);
  assert.equal(decodePreSendRulePreset(segments[0] + "." + segments[1] + "." + last.slice(0, -1)), null);
  assert.equal(decodePreSendRulePreset(`v1.other-tool.${last}`), null);
  assert.equal(decodePreSendRulePreset("v1.pre-send-check.hello world"), null);
  assert.equal(decodePreSendRulePreset("free text with department"), null);
  assert.equal(decodePreSendRulePreset(""), null);
  assert.equal(decodePreSendRulePreset("v1.pre-send-check." + "A".repeat(17)), null);
});

test("preset URL strips existing query and hash", () => {
  const url = buildPreSendPresetUrl("/ko/tools/pre-send-check?q=secret#section", { fiscalStartMonth: 3 });
  assert.match(url, /^\/ko\/tools\/pre-send-check\?preset=v1\.pre-send-check\.[A-Za-z0-9_-]+$/);
  assert.equal(url.includes("secret"), false);
  assert.equal(url.includes("#"), false);
  const token = url.split("?preset=")[1];
  assert.equal(decodePreSendRulePreset(token)?.preset.fiscalStartMonth, 3);
});

test("search parsing applies only a sole valid preset and never clears mixed queries", () => {
  const token = encodePreSendRulePreset({ checkComments: false, fiscalStartMonth: 4 });
  assert.deepEqual(parseRulePresetSearch("", "pre-send-check"), {
    status: "none",
    preset: null,
    disabledRuleKeys: [],
  });
  assert.deepEqual(parseRulePresetSearch("?q=report&page=2", "pre-send-check"), {
    status: "none",
    preset: null,
    disabledRuleKeys: [],
  });
  const applied = parseRulePresetSearch(`?preset=${token}`, "pre-send-check");
  assert.equal(applied.status, "applied");
  assert.equal(applied.preset?.checkComments, false);
  assert.equal(applied.preset?.fiscalStartMonth, 4);
  assert.deepEqual(applied.disabledRuleKeys, ["checkComments", "scrubPreviewDefault"]);

  assert.equal(parseRulePresetSearch(`?preset=${token}&q=report`, "pre-send-check").status, "ignored-mixed-query");
  assert.equal(parseRulePresetSearch(`?q=report&preset=${token}`, "pre-send-check").status, "ignored-mixed-query");
  assert.equal(parseRulePresetSearch(`?preset=${token}&preset=${token}`, "pre-send-check").status, "ignored-mixed-query");
  assert.equal(parseRulePresetSearch("?preset=v1.pre-send-check.broken", "pre-send-check").status, "invalid");
  assert.equal(parseRulePresetSearch(`?preset=${token}`, "excel-merger").status, "invalid");
});
