import assert from "node:assert/strict";
import test from "node:test";

import { decodeTextBuffer, hasAllowedExtension, MERGE_FILE_ACCEPT } from "../../src/features/text-tools/textDecode.ts";
import { applyAllFindings, applyFinding, inspectText, INSPECTION_RULES } from "../../src/features/text-tools/textInspection.ts";
import { computeTextMetrics, goalProgress } from "../../src/features/text-tools/textMetrics.ts";
import {
  applyLineAffix,
  findReplaceMatches,
  isValidRegex,
  replaceText,
  transformText,
} from "../../src/features/text-tools/textTransforms.ts";

test("text metrics match UTF-8 and EUC-KR byte bases, words, lines and 200-char sheets", () => {
  const utf8 = computeTextMetrics("가나다 hello\n두번째", "utf8");
  assert.equal(utf8.charsWithSpaces, "가나다 hello\n두번째".length);
  assert.equal(utf8.charsWithoutSpaces, "가나다hello두번째".length);
  assert.equal(utf8.bytes, new TextEncoder().encode("가나다 hello\n두번째").length);
  assert.equal(utf8.bytes, 3 * 3 + 1 + 5 + 1 + 3 * 3);
  assert.equal(utf8.words, 3);
  assert.equal(utf8.lines, 2);
  assert.equal(utf8.manuscriptSheets, 0.1);

  const euckr = computeTextMetrics("가나다 hello\n", "euckr");
  assert.equal(euckr.bytes, 3 * 2 + 1 + 5 + 1);
  assert.equal(computeTextMetrics("", "utf8").manuscriptSheets, 0);
  assert.equal(computeTextMetrics("가".repeat(500), "utf8").manuscriptSheets, 2.5);
  assert.deepEqual(goalProgress(700, 700), { percent: 100, remaining: 0, exceeded: false });
  assert.deepEqual(goalProgress(850, 700), { percent: 100, remaining: 0, exceeded: true });
});

test("line sorting, empty-line removal, affixes and find/replace share pure transforms", () => {
  assert.equal(transformText("바\n가\n10\n2", "sort-asc"), "2\n10\n가\n바");
  assert.equal(transformText("바\n가", "sort-desc"), "바\n가");
  assert.equal(transformText("첫째\n\n  \n둘째\n", "remove-empty-lines"), "첫째\n둘째");
  assert.equal(transformText("할수  있습니다\n할수  있습니다", "collapse-spaces"), "할수 있습니다\n할수 있습니다");

  assert.equal(
    applyLineAffix("가\n나", { prefix: "> ", suffix: "!", numbering: true, numberingFormat: "01." }),
    "> 01. 가!\n> 02. 나!",
  );
  assert.equal(
    applyLineAffix("가\n나", { prefix: "", suffix: "", numbering: true, numberingFormat: "1." }),
    "1. 가\n2. 나",
  );

  const options = { find: "할수", replacement: "할 수", caseSensitive: false, useRegex: false };
  assert.equal(findReplaceMatches("할수 있고 할수 있다", options), 2);
  assert.equal(replaceText("할수 있고 할수 있다", options), "할 수 있고 할 수 있다");
  assert.equal(replaceText("ABC abc", { find: "abc", replacement: "X", caseSensitive: true, useRegex: false }), "ABC X");
  assert.equal(replaceText("a1 b2", { find: "[0-9]", replacement: "#", caseSensitive: false, useRegex: true }), "a# b#");
  assert.equal(isValidRegex("[unclosed"), false);
  assert.equal(isValidRegex("[0-9]+"), true);
});

test("inspection uses high-confidence rules without Cartesian stem × noun false positives", () => {
  assert.ok(INSPECTION_RULES.length >= 18 && INSPECTION_RULES.length <= 25);
  const clean = inspectText("할리 데이비슨 바이크를 3일 동안 결재 금액 확인후 처리전에 준비했습니다.");
  assert.ok(!clean.findings.some((finding) => finding.id.startsWith("spacing-할-")), "no generated stem×noun matches");
  assert.equal(clean.ruleCount, INSPECTION_RULES.length);

  const text = "몇일 전 역활과 비률을 확인했고 할수 있습니다. 결재 금액 처리후 저장전에 되요.";
  const { findings } = inspectText(text, "ko");
  assert.deepEqual(findings.map((finding) => finding.id), [
    "typo-several-days",
    "typo-role",
    "typo-rate",
    "typo-payment",
    "spacing-can",
    "spacing-after",
    "spacing-before",
    "typo-doeoyo",
  ]);
  assert.equal(applyFinding(text, findings[0]), text.replace("몇일", "며칠"));
  const corrected = applyAllFindings(text, findings);
  assert.ok(!corrected.includes("몇일") && !corrected.includes("역활") && !corrected.includes("비률"));
  assert.ok(corrected.includes("할 수 있습니다") && corrected.includes("결제 금액") && corrected.includes("돼요"));
  assert.equal(inspectText(corrected).findings.length, 0);
});

test("decodeTextBuffer prefers UTF-8 and falls back to CP949/EUC-KR while stripping BOM", () => {
  const utf8Bom = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("안녕")]).buffer;
  assert.equal(decodeTextBuffer(utf8Bom), "안녕");

  const cp949 = new Uint8Array([0xc7, 0xd1, 0xb1, 0xdb, 0x2e, 0x74, 0x78, 0x74]); // "한글.txt" in CP949
  assert.equal(decodeTextBuffer(cp949.buffer), "한글.txt");

  assert.equal(hasAllowedExtension("notes.MD", MERGE_FILE_ACCEPT), true);
  assert.equal(hasAllowedExtension("data.json", MERGE_FILE_ACCEPT), true);
  assert.equal(hasAllowedExtension("query.SQL", MERGE_FILE_ACCEPT), true);
  assert.equal(hasAllowedExtension("picture.png", MERGE_FILE_ACCEPT), false);
});
