import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { getSeoDefinition } from "../../src/app/seo.ts";
import i18n, { ensureLanguageLoaded, isLanguageReady } from "../../src/i18n/config.ts";
import { featureMessage, featureResource, resolveFeatureMessage } from "../../src/i18n/featureMessages.ts";
import { getFaqsForPath } from "../../src/i18n/guideData.ts";
import { resolveInitialLanguages } from "../../src/i18n/initialLanguages.ts";
import { getLocaleBundleSync, isLanguageLoaded } from "../../src/i18n/localeRegistry.ts";
import { resources } from "../../src/i18n/resources.ts";
import { FEATURE_MESSAGE_TOKEN_PREFIX } from "../../src/i18n/workerMessages.ts";

test("ensureLanguageLoaded registers only the requested language and keeps the ko fallback label", async () => {
  assert.equal(isLanguageReady("en"), false);
  assert.equal(isLanguageReady("ko"), false);
  assert.equal(isLanguageLoaded("en"), false);
  assert.equal(isLanguageLoaded("ko"), false);

  await ensureLanguageLoaded("en");
  assert.equal(isLanguageReady("en"), true);
  assert.equal(isLanguageReady("ko"), false);
  assert.equal(isLanguageLoaded("en"), true);
  assert.equal(isLanguageLoaded("ko"), false);
  assert.equal(i18n.t("features:hwpEditor.documentInputLabel"), "Document editing input");
  assert.equal(i18n.t("features:hwpEditor.documentInputLabel", { lng: "ko" }), "문서 편집 입력");
});

test("getLocaleBundleSync loads and caches bundles in Node while readiness needs ensureLanguageLoaded", async () => {
  const ko = getLocaleBundleSync("ko");
  assert.ok(ko);
  assert.equal(ko.features.hwpEditor.documentInputLabel, "문서 편집 입력");
  assert.equal(typeof ko.guides.documentRedactor.title, "string");
  assert.equal(isLanguageLoaded("ko"), true);
  assert.equal(isLanguageReady("ko"), false);

  await ensureLanguageLoaded("ko");
  assert.equal(isLanguageReady("ko"), true);
  const en = getLocaleBundleSync("en");
  assert.ok(en);
  assert.equal(en.features.hwpEditor.documentInputLabel, "Document editing input");
});

test("feature messages, guides and SEO keep their synchronous bilingual behavior", () => {
  assert.equal(featureMessage("ko", "hwpEditor.documentInputLabel"), "문서 편집 입력");
  assert.equal(featureMessage("en", "hwpEditor.documentInputLabel"), "Document editing input");
  assert.equal(featureResource<{ documentInputLabel: string }>("en", "hwpEditor").documentInputLabel, "Document editing input");
  assert.equal(featureMessage("en", "missing.key"), "missing.key");
  assert.equal(
    resolveFeatureMessage("en", `${FEATURE_MESSAGE_TOKEN_PREFIX}${JSON.stringify({ key: "hwpEditor.documentInputLabel" })}`),
    "Document editing input",
  );
  assert.equal(getSeoDefinition("ko", "/tools/document-redactor").title, "PDF·이미지 개인정보 가리기 - 자동 추천·전 페이지 비식별 | Worklazy Tools");
  assert.equal(getSeoDefinition("en", "/tools/document-redactor").title, "Redact PDF & Images - Auto-Recommend PII & Rasterize Every Page | Worklazy Tools");
  assert.equal(getSeoDefinition("en", "/tools/hwp-editor").title, "HWP Viewer & Editor - Open and Edit HWP/HWPX Online | Worklazy Tools");
  const koFaqs = getFaqsForPath("ko", "document-redactor", "/tools/document-redactor");
  const enFaqs = getFaqsForPath("en", "document-redactor", "/tools/document-redactor");
  assert.ok(koFaqs.length > 0);
  assert.ok(enFaqs.length > 0);
  assert.ok(enFaqs.every((faq) => faq.question && faq.answer && !/[가-힣ㄱ-ㅎ]/u.test(`${faq.question}${faq.answer}`)));
});

test("English licenses libraries mirror the Korean metadata without Korean fields", () => {
  const koPages = JSON.parse(readFileSync(new URL("../../src/locales/ko/pages.json", import.meta.url), "utf8"));
  const enPages = JSON.parse(readFileSync(new URL("../../src/locales/en/pages.json", import.meta.url), "utf8"));
  const koLibraries = koPages.licenses.libraries;
  const enLibraries = enPages.licenses.libraries;
  assert.equal(koLibraries.length, 29);
  assert.equal(enLibraries.length, 29);
  for (const [index, koLibrary] of koLibraries.entries()) {
    const enLibrary = enLibraries[index];
    assert.deepEqual(
      { name: enLibrary.name, license: enLibrary.license, url: enLibrary.url },
      { name: koLibrary.name, license: koLibrary.license, url: koLibrary.url },
      `library ${index} metadata differs`,
    );
    assert.equal("purpose" in enLibrary, false, `library ${index} must omit the Korean purpose field`);
  }
  assert.doesNotMatch(JSON.stringify(enLibraries), /[가-힣ㄱ-ㅎ]/u);
});

test("resources getters expose both loaded feature bundles", () => {
  assert.equal(resources["ko"].features.documentRedactor.title, "문서 개인정보 가리기");
  assert.equal(resources["en"].features.documentRedactor.title, "Redact private information");
});

function withStoredLanguage(value: string | null, run: () => void) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { localStorage: { getItem: (key: string) => (key === "worklazy_lang" ? value : null) } },
  });
  try {
    run();
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  }
}

test("resolveInitialLanguages selects the active language for each entry path", () => {
  assert.deepEqual(resolveInitialLanguages("/ko/tools/video-studio/"), ["ko"]);
  assert.deepEqual(resolveInitialLanguages("/en/tools/video-studio/"), ["en"]);
  assert.deepEqual(resolveInitialLanguages("/repo/ko/tools", "/repo/"), ["ko"]);
  assert.deepEqual(resolveInitialLanguages("/tools/video-studio/"), ["ko"]);
  assert.deepEqual(resolveInitialLanguages("/fr/tools/video-studio/"), ["en"]);
  assert.deepEqual(resolveInitialLanguages("/"), ["en", "ko"]);
  withStoredLanguage("ko", () => assert.deepEqual(resolveInitialLanguages("/"), ["ko"]));
  withStoredLanguage("en", () => assert.deepEqual(resolveInitialLanguages("/"), ["en"]));
  withStoredLanguage(null, () => assert.deepEqual(resolveInitialLanguages("/"), ["en", "ko"]));
});
