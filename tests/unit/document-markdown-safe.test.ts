import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileAccepts } from "../../src/app/fileAccepts.ts";
import { MAX_HANDOFF_TEXT_BYTES } from "../../src/app/memoryHandoff.ts";
import { buildMarkdownTextHandoffInput, getAvailableMarkdownTextTargets } from "../../src/features/document-markdown/handoff.ts";
import { countMarkdownLines, estimateMarkdownTokens } from "../../src/features/document-markdown/markdownMetrics.ts";
import { isSafeMarkdownHref, parseInlineMarkdown, parseSafeMarkdown } from "../../src/features/document-markdown/safeMarkdown.ts";

test("local Markdown renderer keeps raw HTML and dangerous link protocols as plain text", () => {
  const source = [
    "<script>alert('xss')</script>",
    "<img src=x onerror=alert(1)>",
    "<iframe src='https://evil.test'></iframe>",
    "[click](javascript:alert(1))",
    "[data](data:text/html,<script>alert(1)</script>)",
    "[safe](https://example.test/a)",
    "[mail](mailto:test@example.test)",
  ].join("\n\n");
  const blocks = parseSafeMarkdown(source);
  const flattened = JSON.stringify(blocks);
  assert.match(flattened, /<script>alert\('xss'\)<\/script>/);
  assert.match(flattened, /<img src=x onerror=alert\(1\)>/);
  assert.match(flattened, /<iframe/);
  assert.match(flattened, /\[click\]\(javascript:alert\(1\)\)/);
  assert.match(flattened, /\[data\]\(data:text\/html/);
  assert.equal(flattened.includes('href":"javascript:'), false);
  assert.equal(flattened.includes('href":"data:'), false);
  const links = blocks.flatMap(block => "children" in block ? block.children : []).flatMap(node => node.type === "link" ? [node.href] : []);
  assert.deepEqual(links, ["https://example.test/a", "mailto:test@example.test"]);
  assert.equal(isSafeMarkdownHref("http://example.test"), true);
  assert.equal(isSafeMarkdownHref("HTTPS://example.test"), true);
  assert.equal(isSafeMarkdownHref("mailto:a@b.c"), true);
  assert.equal(isSafeMarkdownHref("javascript:alert(1)"), false);
  assert.equal(isSafeMarkdownHref("data:text/plain,hi"), false);
});

test("local Markdown renderer parses headings, tables, lists, quotes, code and inline emphasis", () => {
  const source = [
    "# 제목",
    "",
    "**굵게**와 *기울임*以及 `code`",
    "",
    "| 이름 | 값 |",
    "| --- | --- |",
    "| 한글 | 42 |",
    "",
    "- 첫째",
    "- 둘째",
    "",
    "1. 순서",
    "2. 두 번째",
    "",
    "> 인용",
    "",
    "```ts",
    "const x = 1;",
    "```",
    "",
    "---",
  ].join("\n");
  const blocks = parseSafeMarkdown(source);
  assert.deepEqual(blocks.map(block => block.type), [
    "heading", "paragraph", "table", "list", "list", "blockquote", "codeBlock", "hr",
  ]);
  assert.equal(blocks[0].type === "heading" && blocks[0].level, 1);
  const inline = parseInlineMarkdown("**굵게**와 *기울임* `code`");
  assert.deepEqual(inline.map(node => node.type), ["strong", "text", "em", "text", "code"]);
  const table = blocks.find(block => block.type === "table");
  assert.equal(table?.type === "table" && table.rows.length, 1);
});

test("ordered lists render with decimal markers and unordered lists with disc markers", () => {
  const source = readFileSync("src/features/document-markdown/MarkdownPreview.tsx", "utf8");
  assert.match(source, /block\.ordered \? "list-decimal" : "list-disc"/);
  assert.equal(parseSafeMarkdown("1. first\n2. second")[0].type === "list" &&
    (parseSafeMarkdown("1. first\n2. second")[0] as { ordered: boolean }).ordered, true);
});

test("LLM context metrics count CJK characters and Latin word runs", () => {
  assert.equal(countMarkdownLines(""), 0);
  assert.equal(countMarkdownLines("a\nb\n"), 3);
  assert.equal(estimateMarkdownTokens(""), 0);
  assert.equal(estimateMarkdownTokens("한글"), 2);
  assert.equal(estimateMarkdownTokens("abcd"), 1);
  assert.equal(estimateMarkdownTokens("abcde"), 2);
  assert.equal(estimateMarkdownTokens("한글 abcdef"), 2 + 2);
});

test("text handoff helpers resolve registered Wave 1B text receivers and enforce size limits", () => {
  const targets = getAvailableMarkdownTextTargets();
  assert.deepEqual(targets, [
    { receiverId: "text-tools-text", entryPath: "/tools/text-tools" },
    { receiverId: "text-compare-text", entryPath: "/tools/text-compare" },
  ]);
  assert.equal(fileAccepts["text-tools-text"].payload, "text");
  assert.equal(fileAccepts["text-compare-text"].payload, "text");
  const builtTools = buildMarkdownTextHandoffInput(targets[0], "# 제목\n본문");
  assert.equal(builtTools.ok, true);
  if (builtTools.ok) assert.deepEqual(builtTools.input, {
    receiverId: "text-tools-text",
    entryPath: "/tools/text-tools",
    files: [],
    text: "# 제목\n본문",
    origin: "generated",
    source: "document-markdown",
  });
  const builtCompare = buildMarkdownTextHandoffInput(targets[1], "# 비교\n본문");
  assert.equal(builtCompare.ok, true);
  if (builtCompare.ok) assert.deepEqual(builtCompare.input, {
    receiverId: "text-compare-text",
    entryPath: "/tools/text-compare",
    files: [],
    text: "# 비교\n본문",
    origin: "generated",
    source: "document-markdown",
  });
  const exactLimit = "a".repeat(MAX_HANDOFF_TEXT_BYTES);
  assert.equal(buildMarkdownTextHandoffInput(targets[1], exactLimit).ok, true);
  const tooLarge = buildMarkdownTextHandoffInput(targets[1], exactLimit + "a");
  assert.deepEqual(tooLarge, { ok: false, reason: "text-size" });
  const multiByte = "가".repeat(Math.floor(MAX_HANDOFF_TEXT_BYTES / 3) + 1);
  assert.deepEqual(buildMarkdownTextHandoffInput(targets[0], multiByte), { ok: false, reason: "text-size" });
  assert.deepEqual(
    buildMarkdownTextHandoffInput({ receiverId: "text-tools", entryPath: "/tools/text-tools" }, "# 제목"),
    { ok: false, reason: "target-unavailable" },
  );
});
