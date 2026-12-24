import assert from "node:assert/strict";
import test from "node:test";

import {
  addressablePath,
  buildWalkNumbering,
  cleanText,
  containerIdentity,
  includedByOptions,
  isTableCaption,
  isUnreadableTablePath,
  noteGroupKey,
  paragraphContextIndices,
  parseRhwpNoteInfo,
  representativeOffsets,
  stableStringify,
  stepWithDefinedAddress,
  storyOfPath,
  StructureReadError,
  tableIndexKey,
  type ControlWalkEntry,
} from "../../src/features/hwp-compare/hwpWorkerHelpers.ts";

const errorMessage = "bad container address";

test("cleanText normalizes newlines, drops control characters and trims", () => {
  assert.equal(cleanText("  first\r\nsecond\t\n\n\n\nthird\u0007  "), "first\nsecond\n\nthird");
  assert.equal(cleanText(null as unknown as string), "");
});

test("representativeOffsets samples long paragraphs without duplicates", () => {
  assert.deepEqual(representativeOffsets(0), []);
  assert.deepEqual(representativeOffsets(3), [0, 1, 2]);
  const offsets = representativeOffsets(100);
  assert.equal(offsets.length, 32);
  assert.equal(offsets[0], 0);
  assert.equal(offsets.at(-1), 99);
  assert.equal(new Set(offsets).size, 32);
  assert.deepEqual(offsets, [...offsets].sort((a, b) => a - b));
});

test("stableStringify sorts object keys recursively", () => {
  assert.equal(stableStringify({ b: 1, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":1}');
  assert.equal(stableStringify([{ y: 0, x: 1 }]), '[{"x":1,"y":0}]');
});

test("path helpers derive story, keys and addressable steps", () => {
  const path = [
    { controlIndex: 0, area: "header" },
    { controlIndex: 4, area: "cell", cellIndex: 2, cellParaIndex: 0 },
  ];
  assert.equal(storyOfPath(path), "header");
  assert.equal(storyOfPath([{ controlIndex: 1, area: "footer" }]), "footer");
  assert.equal(storyOfPath([{ controlIndex: 1 }]), "body");
  assert.deepEqual(paragraphContextIndices(path, 1), []);
  assert.deepEqual(paragraphContextIndices([
    { controlIndex: 0, area: "header" },
    { controlIndex: 1, area: "cell" },
    { controlIndex: 2, area: "textBox" },
  ], 2), [1]);
  assert.equal(tableIndexKey(0, 3, [{ controlIndex: 4, cellIndex: 2, cellParaIndex: 0 }], 7),
    '0|3|[{"controlIndex":4,"cellIndex":2,"cellParaIndex":0},{"controlIndex":7}]');
  assert.equal(tableIndexKey(0, 3, [], undefined), undefined);
  assert.deepEqual(stepWithDefinedAddress(path[1]), { controlIndex: 4, cellIndex: 2, cellParaIndex: 0 });
  assert.equal(containerIdentity(0, 3, path, 1), '0|3|[{"controlIndex":0}]|4|2');
  assert.deepEqual(addressablePath([
    { controlIndex: 0, area: "header", cellIndex: 0, cellParaIndex: 0 },
    { controlIndex: 4, area: "cell", cellIndex: 2, cellParaIndex: 0 },
  ], errorMessage), [
    { controlIndex: 0, cellIndex: 0, cellParaIndex: 0 },
    { controlIndex: 4, cellIndex: 2, cellParaIndex: 0 },
  ]);
  assert.throws(() => addressablePath([{ controlIndex: 1, area: "cell" }], errorMessage), (error: unknown) =>
    error instanceof StructureReadError && error.message === errorMessage);
  assert.equal(includedByOptions(path, { tables: false, metadata: true }), false);
  assert.equal(includedByOptions(path, { tables: true, metadata: false }), false);
  assert.equal(includedByOptions([{ controlIndex: 1 }], { tables: false, metadata: false }), true);
});

test("unreadable table paths and table captions follow the container walk", () => {
  const entry: ControlWalkEntry = { kind: "table", section: 0, para: 1, path: [{ controlIndex: 2, area: "caption", cellIndex: 65534 }], control: 3 };
  assert.equal(isUnreadableTablePath(entry, entry.path, new Set()), true);
  assert.equal(isUnreadableTablePath(entry, entry.path, new Set(["0|1|[{\"controlIndex\":2}]"])), false);
  assert.equal(isUnreadableTablePath({ ...entry, path: [{ controlIndex: 5, area: "footnote" }] }, [{ controlIndex: 5, area: "footnote" }], new Set()), true);
  assert.equal(isTableCaption(0, 1, entry.path, new Map([["0|1|[{\"controlIndex\":2}]", "body"]])), true);
  assert.equal(isTableCaption(0, 1, entry.path, new Map()), false);
  assert.equal(noteGroupKey(entry, entry.path), '0|1|[]|2|caption');
});

test("buildWalkNumbering counts text boxes and figure captions per story", () => {
  const walk: ControlWalkEntry[] = [
    { kind: "paragraph-start", section: 0, para: 0, path: [{ controlIndex: 1, area: "textBox", cellIndex: 0 }] },
    { kind: "paragraph-start", section: 0, para: 1, path: [{ controlIndex: 2, area: "textBox", cellIndex: 0 }] },
    { kind: "paragraph-start", section: 0, para: 2, path: [{ controlIndex: 3, area: "caption", cellIndex: 0 }] },
    { kind: "paragraph-start", section: 0, para: 3, path: [{ controlIndex: 4, area: "caption", cellIndex: 0 }] },
  ];
  const numbering = buildWalkNumbering(walk, new Map([["0|3|[{\"controlIndex\":4}]", "body"]]), "paragraph-start");
  assert.equal(numbering.textBox.get("0|0|[]|1|0"), 1);
  assert.equal(numbering.textBox.get("0|1|[]|2|0"), 2);
  assert.equal(numbering.figureCaption.get("0|2|[]|3|0"), 1);
  assert.equal(numbering.figureCaption.get("0|3|[]|4|0"), undefined);
});

test("parseRhwpNoteInfo repairs raw control characters inside JSON strings", () => {
  const info = parseRhwpNoteInfo('{"ok":true,"number":1,"texts":["line1\tline2"]}', "bad note info");
  assert.deepEqual(info, { ok: true, number: 1, texts: ["line1\tline2"] });
  assert.throws(() => parseRhwpNoteInfo("{not json", "bad note info"), (error: unknown) =>
    error instanceof StructureReadError && error.message === "bad note info");
});
