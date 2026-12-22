import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  generateEntries,
  PASSPHRASE_SEPARATOR_LOCALE_KEYS,
  PASSPHRASE_SEPARATORS,
  type GeneratorConfig,
} from "../../src/features/security-tools/securityConfig.ts";
import {
  AMBIGUOUS_CHARS,
  FULL_CHARSETS,
  generatePassphrase,
  generatePassword,
  getCharsets,
  PASSPHRASE_WORDS,
} from "../../src/features/security-tools/securityPassword.ts";

const baseConfig: GeneratorConfig = {
  mode: "random",
  length: 20,
  upper: true,
  lower: true,
  number: true,
  symbol: true,
  excludeAmbiguous: true,
  wordCount: 4,
  separator: "-",
  capitalize: false,
  includeNumber: false,
  bulkCount: 1,
};

test("ambiguous characters are excluded from full charsets by default", () => {
  const filtered = getCharsets(true);
  for (const [group, chars] of Object.entries(filtered)) {
    assert.equal(FULL_CHARSETS[group as keyof typeof FULL_CHARSETS].length > chars.length, group === "symbol" ? false : true);
    for (const ambiguous of AMBIGUOUS_CHARS) assert.ok(!chars.includes(ambiguous), `${group} still contains ${ambiguous}`);
  }
  assert.equal(getCharsets(false).upper, FULL_CHARSETS.upper);
  const password = generatePassword(20, Object.values(filtered));
  assert.equal(password.length, 20);
  assert.ok(![...password].some((char) => AMBIGUOUS_CHARS.includes(char)));
  assert.equal(generateEntries(baseConfig, 1)[0].length, 20);
});

test("passphrase mode uses a safe built-in word list with option-aware output", () => {
  assert.ok(PASSPHRASE_WORDS.length >= 128 && PASSPHRASE_WORDS.length <= 256);
  assert.equal(new Set(PASSPHRASE_WORDS).size, PASSPHRASE_WORDS.length);
  assert.ok(PASSPHRASE_WORDS.every((word) => /^[a-z]{3,9}$/.test(word)));

  const passphrase = generatePassphrase({ wordCount: 4, separator: "-", capitalize: false, includeNumber: false });
  assert.equal(passphrase.split("-").length, 4);
  assert.ok(passphrase.split("-").every((word) => PASSPHRASE_WORDS.includes(word)));

  const decorated = generateEntries({ ...baseConfig, mode: "passphrase", wordCount: 3, separator: "_", capitalize: true, includeNumber: true }, 1)[0];
  assert.equal(decorated.split("_").length, 4);
  assert.ok(decorated.split("_").slice(0, 3).every((word) => /^[A-Z][a-z]+$/.test(word)));
  assert.match(decorated.split("_")[3], /^[0-9]{2}$/);

  const spaced = generatePassphrase({ wordCount: 8, separator: " ", capitalize: false, includeNumber: false });
  assert.equal(spaced.split(" ").length, 8);
});

test("every passphrase separator maps to explicit ko/en locale keys", async () => {
  const resources = await Promise.all(["ko", "en"].map(async (language) =>
    JSON.parse(await readFile(new URL(`../../src/locales/${language}/features.json`, import.meta.url), "utf8")),
  ));
  for (const separator of PASSPHRASE_SEPARATORS) {
    const key = PASSPHRASE_SEPARATOR_LOCALE_KEYS[separator];
    assert.ok(key, `separator ${JSON.stringify(separator)} has no locale key`);
    for (const resource of resources) {
      assert.equal(typeof resource.security.separators[key], "string");
      assert.ok(resource.security.separators[key].trim().length > 0);
    }
  }
  assert.deepEqual(Object.keys(PASSPHRASE_SEPARATOR_LOCALE_KEYS).sort(), [...PASSPHRASE_SEPARATORS].sort());
});

test("bulk generation returns the requested 10/20/50 entries", () => {
  for (const count of [10, 20, 50] as const) {
    const entries = generateEntries({ ...baseConfig, bulkCount: count }, count);
    assert.equal(entries.length, count);
    assert.ok(entries.every((entry) => entry.length === 20));
    assert.ok(new Set(entries).size > count / 2, "cryptographic randomness should produce distinct passwords");
  }
  const bulkPassphrases = generateEntries({ ...baseConfig, mode: "passphrase", bulkCount: 10 }, 10);
  assert.equal(bulkPassphrases.length, 10);
  assert.ok(bulkPassphrases.every((entry) => entry.split("-").length === 4));
});
