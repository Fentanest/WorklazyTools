import assert from "node:assert/strict";
import test from "node:test";

import {
  escapeJsonString,
  formatJsonText,
  formatYamlText,
  jsonErrorPosition,
  sortJsonKeysDeep,
  unescapeJsonString,
} from "../../src/features/text-formatter/formatterCore.ts";
import {
  containsYamlComments,
  formatYaml,
  parseYaml,
  parseYamlDocuments,
  stringifyYaml,
  YamlError,
} from "../../src/features/text-formatter/yamlCore.ts";

test("YAML parses nested mappings, block/flow sequences, quoted and block scalars, comments", () => {
  const source = `# config
name: worklazy
version: 2
enabled: true
missing: null
tags:
  - fast
  - local
nested:
  count: 3
  ratio: 1.5
  items: [a, b, {x: 1, y: "q: v"}]
  quoted: 'it''s fine'
  escaped: "line\\nnext"
  literal: |
    first
    second
  folded: >-
    one
    two
flow: {a: 1, b: [x, y]}
`;
  const value = parseYaml(source) as Record<string, unknown>;
  assert.equal(value.name, "worklazy");
  assert.equal(value.version, 2);
  assert.equal(value.enabled, true);
  assert.equal(value.missing, null);
  assert.deepEqual(value.tags, ["fast", "local"]);
  const nested = value.nested as Record<string, unknown>;
  assert.equal(nested.count, 3);
  assert.equal(nested.ratio, 1.5);
  assert.deepEqual(nested.items, ["a", "b", { x: 1, y: "q: v" }]);
  assert.equal(nested.quoted, "it's fine");
  assert.equal(nested.escaped, "line\nnext");
  assert.equal(nested.literal, "first\nsecond\n");
  assert.equal(nested.folded, "one two");
  assert.deepEqual(value.flow, { a: 1, b: ["x", "y"] });
});

test("YAML format supports pretty indentation 2/4 and single-line flow minify", () => {
  const source = "name: worklazy\nnested:\n  list:\n    - one\n    - two\n";
  const pretty2 = formatYaml(source, "pretty", 2);
  assert.match(pretty2, /\n  list:/);
  assert.match(pretty2, /\n    - one/);
  const pretty4 = formatYaml(source, "pretty", 4);
  assert.match(pretty4, /\n    list:/);
  assert.match(pretty4, /\n        - one/);
  const minified = formatYaml(source, "minify", 2);
  assert.equal(minified.trim(), "{name: worklazy, nested: {list: [one, two]}}");
  assert.deepEqual(parseYaml(minified), parseYaml(source));
  assert.deepEqual(parseYaml(stringifyYaml({ a: "yes", b: "1", c: "plain", d: ["x", "y"] })), { a: "yes", b: "1", c: "plain", d: ["x", "y"] });
});

test("YAML reports 1-based line and column for tab indentation, bad indentation and syntax errors", () => {
  assert.throws(() => parseYaml("name: ok\n\tvalue: 1\n"), (error: unknown) => error instanceof YamlError && error.line === 2 && error.column === 1);
  assert.throws(() => parseYaml("root:\n  child: 1\n   bad: 2\n"), (error: unknown) => error instanceof YamlError && error.line === 3 && error.column >= 1);
  assert.throws(() => parseYaml("name: ok\n  unexpected: 1\n"), (error: unknown) => error instanceof YamlError && error.line === 2);
  assert.throws(() => parseYaml("list: [a, b\nnext: c"), (error: unknown) => error instanceof YamlError && error.line === 1);
  assert.throws(() => parseYaml("name: \"unterminated\n"), (error: unknown) => error instanceof YamlError && error.line === 1);
});

test("YAML formatter error keeps line and column for the worker", () => {
  assert.throws(() => formatYamlText("name: ok\n\tvalue: 1\n", "pretty", 2, false), (error: unknown) =>
    error instanceof Error && /line 2, column 1/.test(error.message) && (error as { line?: number }).line === 2 && (error as { column?: number }).column === 1);
});

test("YAML multi-document manifests stay separate on format and fail clearly in single-doc parseYaml", () => {
  const manifest = [
    "apiVersion: v1",
    "kind: Service",
    "metadata:",
    "  name: a",
    "---",
    "apiVersion: apps/v1",
    "kind: Deployment",
    "",
  ].join("\n");

  const docs = parseYamlDocuments(manifest) as Array<Record<string, unknown>>;
  assert.equal(docs.length, 2);
  assert.deepEqual(docs[0], { apiVersion: "v1", kind: "Service", metadata: { name: "a" } });
  assert.deepEqual(docs[1], { apiVersion: "apps/v1", kind: "Deployment" });

  assert.throws(
    () => parseYaml(manifest),
    (error: unknown) => error instanceof YamlError && error.line === 5 && error.column === 1,
  );

  const formatted = formatYaml(manifest, "pretty", 2);
  assert.match(formatted, /kind: Service/);
  assert.match(formatted, /\n---\n/);
  assert.match(formatted, /kind: Deployment/);
  assert.deepEqual(parseYamlDocuments(formatted), docs);
});

test("YAML rejects duplicate mapping keys with line/column and preserves __proto__ keys safely", () => {
  assert.throws(
    () => parseYaml("a: 1\nb: 2\na: 3\n"),
    (error: unknown) => error instanceof YamlError && error.line === 3 && error.column === 1 && /Duplicate mapping key "a"/.test(error.message),
  );
  assert.throws(
    () => parseYaml("flow: {x: 1, x: 2}\n"),
    (error: unknown) => error instanceof YamlError && error.line === 1 && /Duplicate mapping key "x"/.test(error.message),
  );
  assert.throws(
    () => parseYaml("items:\n  - id: 1\n    id: 2\n"),
    (error: unknown) => error instanceof YamlError && error.line === 3 && /Duplicate mapping key "id"/.test(error.message),
  );

  const protoParsed = parseYaml("__proto__: custom\nname: ok\n") as Record<string, unknown>;
  assert.equal(Object.prototype.hasOwnProperty.call(protoParsed, "__proto__"), true);
  assert.equal(protoParsed["__proto__"], "custom");
  assert.match(formatYaml("__proto__: custom\nname: ok\n", "pretty", 2), /__proto__: custom/);

  const sortedProto = sortJsonKeysDeep(JSON.parse('{"z":1,"__proto__":2}')) as Record<string, unknown>;
  assert.equal(Object.prototype.hasOwnProperty.call(sortedProto, "__proto__"), true);
  assert.equal(sortedProto["__proto__"], 2);
});

test("YAML comment detection warns on dropped comments and safe scalar quoting avoids type coercion", () => {
  assert.equal(containsYamlComments("# header\na: 1\n"), true);
  assert.equal(containsYamlComments("a: 1 # inline\n"), true);
  assert.equal(containsYamlComments('a: "not # a comment"\nb: |\n  # literal line\n'), false);

  const withComments = formatYamlText("# top comment\na: 1 # inline\n", "pretty", 2, false);
  assert.equal(withComments.result, "a: 1\n");
  assert.match(withComments.warning, /comment/i);

  const withCommentsKo = formatYamlText("# 상단 주석\na: 1\n", "pretty", 2, true);
  assert.match(withCommentsKo.warning, /주석/);

  const withoutComments = formatYamlText('a: "safe # text"\n', "pretty", 2, false);
  assert.equal(withoutComments.warning, "");

  const tricky = {
    hex: "0x1F",
    yes: "yes",
    no: "no",
    on: "on",
    off: "off",
    t: "true",
    f: "false",
    zip: "01234",
  };
  const serialized = stringifyYaml(tricky, 2);
  for (const expected of ['"0x1F"', '"yes"', '"no"', '"on"', '"off"', '"true"', '"false"', '"01234"']) {
    assert.ok(serialized.includes(expected), `expected ${expected} to be quoted in:\n${serialized}`);
  }
  assert.deepEqual(parseYaml(serialized), tricky);
  assert.equal(formatYaml("zip: 01234\n", "pretty", 2), 'zip: "01234"\n');
});

test("JSON syntax errors report accurate 1-based line and column", () => {
  assert.throws(() => formatJsonText('{\n  "a": 1,\n  "b": }\n', "pretty", 2, false), (error: unknown) =>
    error instanceof Error && (error as { line?: number }).line === 3 && (error as { column?: number }).column === 8);
  const position = jsonErrorPosition("line one\nbad", new SyntaxError("Unexpected token 'b'"));
  assert.equal(position.line, 2);
  assert.equal(position.column, 1);
});

test("JSON key sorting, string escape/unescape and large integer warning are lossless", () => {
  const sorted = sortJsonKeysDeep({ z: 1, a: { d: 4, b: [3, { y: 2, x: 1 }] } }) as Record<string, unknown>;
  assert.deepEqual(Object.keys(sorted), ["a", "z"]);
  assert.deepEqual(Object.keys(sorted.a as object), ["b", "d"]);
  assert.equal(escapeJsonString('a"b'), '"a\\"b"');
  assert.equal(unescapeJsonString('"a\\"b"'), 'a"b');
  assert.equal(unescapeJsonString('log: \\"quoted\\" and \\n newline'), 'log: "quoted" and \n newline');
  assert.match(formatJsonText('{"big":9007199254740993}', "pretty", 2, false).warning, /MAX_SAFE_INTEGER|larger|integer/i);
});
