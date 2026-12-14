import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  getGuideData,
  guideLinkParts,
  splitGuideTableRow,
  validateGuideDefinition,
} from "../../src/i18n/guideData.ts";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (relativePath: string) => fs.readFileSync(path.join(repositoryRoot, relativePath), "utf8");

const deepKeys = ["documentCompare", "hwpEditor", "documentRedactor", "foliotrace", "market-calendar"] as const;

test("the five strong tools load as deep guides with parsed tables and source links", () => {
  for (const language of ["ko", "en"] as const) {
    for (const key of deepKeys) {
      const guide = getGuideData(language, key);
      assert.equal(guide.layout, "deep", `${language} ${key} layout`);
      assert.ok(guide.blocks.length >= 5, `${language} ${key} block count`);
      assert.ok(guide.blocks.some((block) => block.span === "full"), `${language} ${key} full-width block`);
      const tables = guide.blocks.filter((block) => block.columns);
      assert.ok(tables.length >= 1, `${language} ${key} table block`);
      for (const table of tables) {
        for (const row of table.items ?? []) {
          assert.equal(splitGuideTableRow(row).length, table.columns?.length, `${language} ${key} table row cells: ${row}`);
        }
      }
      assert.ok(guide.blocks.some((block) => block.ordered), `${language} ${key} checklist block`);
      const sources = JSON.stringify(guide).match(/https:\/\/[^"\\ ]+/g) ?? [];
      assert.ok(sources.length >= 2, `${language} ${key} primary sources`);
      if (language === "en") assert.doesNotMatch(JSON.stringify(guide), /[가-힣ㄱ-ㅎ]/, `${key} English guide has Hangul`);
    }
  }
});

test("table rows split on the generator separator and keep URLs out of sentence punctuation", () => {
  assert.deepEqual(splitGuideTableRow("DOCX ↔ DOCX | 본문·표 | 암호화된 파일은 지원하지 않습니다."), [
    "DOCX ↔ DOCX",
    "본문·표",
    "암호화된 파일은 지원하지 않습니다.",
  ]);
  assert.deepEqual(guideLinkParts("표준 문서 (https://example.org/spec)."), [
    { text: "표준 문서 (" },
    { text: "https://example.org/spec", href: "https://example.org/spec" },
    { text: ")." },
  ]);
  assert.deepEqual(guideLinkParts("링크 없는 문장"), [{ text: "링크 없는 문장" }]);
});

test("required FAQ questions and deep routes survive the rewrite", () => {
  assert.equal(getGuideData("ko", "documentCompare").faq.faq_1.q, "DOC와 DOCX를 서로 비교할 수 있나요?");
  assert.equal(getGuideData("en", "documentCompare").faq.faq_1.q, "Can I compare DOC with DOCX?");
  assert.equal(getGuideData("ko", "foliotrace").faq.scope.q, "실제 국민연금 보유잔고인가요?");
  assert.equal(getGuideData("en", "foliotrace").faq.scope.q, "Is this the NPS actual account balance?");
  const results = getGuideData("ko", "documentCompare").pathBlocks?.["/tools/document-compare/results/:pairNumber"];
  assert.ok(Array.isArray(results) && results.length > 0, "document compare result path blocks");
  for (const language of ["ko", "en"] as const) {
    const selected = getGuideData(language, "documentCompare").pathFaqs?.["/tools/document-compare"] ?? [];
    assert.ok(selected.includes("faq_1"), `${language} document compare selected FAQ`);
    const redactorSelection = getGuideData(language, "documentRedactor").pathFaqs?.["/tools/document-redactor"] ?? [];
    assert.ok(redactorSelection.length > 0, `${language} redactor selected FAQ`);
  }
});

test("FolioTrace deep copy keeps the blocked valuation wording out", () => {
  const blocked = /createSeriesMarkers|tooltipMethod|foliotrace-method-changes|평가 방법|방법 3|방법 2|Valuation method|Method 3|method-3|네이버|Naver/i;
  for (const language of ["ko", "en"] as const) {
    assert.doesNotMatch(JSON.stringify(getGuideData(language, "foliotrace")), blocked, `${language} foliotrace`);
  }
});

test("the guide loader rejects unsafe links, broken tables, and unknown layouts", () => {
  const valid = { title: "t", description: "d", intro: "i", blocks: [{ title: "b" }] };
  assert.doesNotThrow(() => validateGuideDefinition(valid, "ok"));
  assert.throws(() => validateGuideDefinition({ ...valid, layout: "cards" }, "bad-layout"), /unsupported 'layout'/);
  assert.throws(() => validateGuideDefinition({
    ...valid,
    blocks: [{ title: "b", link: { href: "http://example.org", label: "x" } }],
  }, "bad-link"), /unsafe 'link'/);
  assert.throws(() => validateGuideDefinition({
    ...valid,
    blocks: [{ title: "b", columns: ["a", "b"], items: ["only one cell"] }],
  }, "bad-table"), /does not match 'columns'/);
  assert.throws(() => validateGuideDefinition({ ...valid, blocks: [{ columns: ["a"] }] }, "bad-title"), /missing 'title'/);
});

test("ToolGuide and FolioTrace render the deep layout through the shared block renderer", () => {
  const toolGuide = read("src/components/ToolGuide.tsx");
  const wrapper = read("src/components/ToolGuideWrapper.tsx");
  const folio = read("src/features/foliotrace/ui/FolioTracePage.tsx");
  const renderer = read("src/components/GuideBlockItems.tsx");

  assert.match(toolGuide, /data-guide-layout=\{layout\}/);
  assert.match(toolGuide, /<GuideBlockItems[\s\S]*?paragraphs=\{block\.paragraphs\}[\s\S]*?items=\{block\.items\}/);
  assert.match(toolGuide, /data-guide-span=\{block\.span\}/);
  assert.match(wrapper, /layout=\{data\.layout\}/);

  assert.match(renderer, /guideLinkParts/);
  assert.match(renderer, /splitGuideTableRow/);
  assert.match(renderer, /className="ui-tool-guide-table-wrap"/);
  assert.match(renderer, /className="ui-tool-guide-table"/);
  assert.match(renderer, /target="_blank" rel="noopener noreferrer"/);
  assert.match(renderer, /ordered[\s\S]*?<ol>[\s\S]*?<ul>/);
  assert.match(renderer, /className="ui-tool-guide-link"/);
  assert.doesNotMatch(renderer, /style=/, "deep guide renderer must not use inline styles");

  assert.match(folio, /useToolGuideData\("foliotrace"\)/);
  assert.match(folio, /className="foliotrace-block foliotrace-guide" aria-labelledby="foliotrace-guide-h"/);
  assert.match(folio, /<GuideBlockItems/);
  assert.doesNotMatch(folio, /<ToolGuide(?:Wrapper)?(?=[\s/>])/);
  assert.match(folio, /guideHref="#foliotrace-guide-h"/);
});
