import assert from "node:assert/strict";
import test from "node:test";

import {
  escapeIcsText,
  foldIcsLine,
  formatIcsAllDayDate,
  formatIcsAllDayProperty,
  formatIcsUtcTimestamp,
  joinIcsLines,
} from "../../src/utils/icsFormat.ts";

const encoder = new TextEncoder();

test("escapes backslash, comma, semicolon, and line breaks", () => {
  assert.equal(escapeIcsText("a\\b,c;d\r\ne\nf\rg"), "a\\\\b\\,c\\;d\\ne\\nf\\ng");
  assert.equal(escapeIcsText("plain text"), "plain text");
});

test("folds ASCII lines at 75 octets", () => {
  const exact = "A".repeat(75);
  assert.equal(foldIcsLine(exact), exact);
  const long = "A".repeat(76);
  const folded = foldIcsLine(long);
  assert.equal(folded, `${"A".repeat(75)}\r\n A`);
  for (const line of folded.split("\r\n")) assert.ok(encoder.encode(line).byteLength <= 75);
  assert.equal(folded.replaceAll("\r\n ", ""), long);
});

test("folds Hangul and emoji without breaking UTF-8 or surrogate pairs", () => {
  const original = `SUMMARY:${"가나다라마바사아자차카타파하".repeat(4)}🎉`;
  const folded = foldIcsLine(original);
  const physical = folded.split("\r\n");
  assert.ok(physical.length > 1);
  for (const line of physical) {
    assert.ok(encoder.encode(line).byteLength <= 75, `line exceeds 75 octets: ${encoder.encode(line).byteLength}`);
    assert.doesNotThrow(() => new TextDecoder("utf-8", { fatal: true }).decode(encoder.encode(line)));
  }
  const unfolded = folded.replaceAll("\r\n ", "");
  assert.equal(unfolded, original);
  assert.equal(unfolded.includes("\uFFFD"), false);
  assert.equal(folded.includes("\uFFFD"), false);
});

test("formats UTC timestamps and rejects invalid dates", () => {
  assert.equal(formatIcsUtcTimestamp(new Date("2026-01-02T03:04:05.678Z")), "20260102T030405Z");
  assert.throws(() => formatIcsUtcTimestamp(new Date(Number.NaN)), RangeError);
});

test("formats all-day dates and properties with calendar validation", () => {
  assert.equal(formatIcsAllDayDate("2024-02-29"), "20240229");
  assert.equal(formatIcsAllDayProperty("DTSTART", "2026-05-01"), "DTSTART;VALUE=DATE:20260501");
  assert.equal(formatIcsAllDayProperty("DTEND", "2026-05-02"), "DTEND;VALUE=DATE:20260502");
  assert.throws(() => formatIcsAllDayDate("2026-02-30"), RangeError);
  assert.throws(() => formatIcsAllDayDate("2026-02-29"), RangeError);
  assert.throws(() => formatIcsAllDayDate("2026-1-01"), RangeError);
  assert.throws(() => formatIcsAllDayProperty("DTSTART", "2026-13-01"), RangeError);
});

test("joins folded lines with CRLF and trailing CRLF", () => {
  const longSummary = `SUMMARY:${"회의 일정 ".repeat(15)}`;
  const joined = joinIcsLines(["BEGIN:VCALENDAR", longSummary, "END:VCALENDAR"]);
  assert.ok(joined.endsWith("\r\n"));
  assert.equal(joined.includes("\n\n"), false);
  const physical = joined.slice(0, -2).split("\r\n");
  assert.equal(physical[0], "BEGIN:VCALENDAR");
  assert.equal(physical.at(-1), "END:VCALENDAR");
  for (const line of physical) assert.ok(encoder.encode(line).byteLength <= 75);
  const unfolded = joined.slice(0, -2).replaceAll("\r\n ", "").split("\r\n");
  assert.equal(unfolded[1], longSummary);
});
