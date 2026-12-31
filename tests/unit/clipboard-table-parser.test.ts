import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

import {
  parseClipboardTable,
  parseDelimitedText,
  parseHtmlTableString,
} from "../../src/components/spreadsheet/clipboardTableParser.ts";

test("HTML tables expand rowspan and colspan into a rectangular grid with merge metadata", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const html = `
    <table>
      <tr><th>A</th><th>B</th><th>C</th></tr>
      <tr><td rowspan="2">R</td><td colspan="2">S</td></tr>
      <tr><td>X</td><td>Y</td></tr>
    </table>
  `;
  const parsed = parseHtmlTableString(html, new dom.window.DOMParser());
  assert.ok(parsed);
  assert.equal(parsed.source, "html-table");
  assert.equal(parsed.rowCount, 3);
  assert.equal(parsed.columnCount, 3);
  assert.deepEqual(parsed.rows, [
    ["A", "B", "C"],
    ["R", "S", "S"],
    ["R", "X", "Y"],
  ]);
  assert.deepEqual(parsed.mergedCells, [
    { row: 1, col: 2, originRow: 1, originCol: 1, rowSpan: 1, colSpan: 2 },
    { row: 2, col: 0, originRow: 1, originCol: 0, rowSpan: 2, colSpan: 1 },
  ]);
  dom.window.close();
});

test("HTML parsing never inserts into the live document and ignores script and style nodes", () => {
  const dom = new JSDOM("<!doctype html><html><body><p id=\"anchor\">live</p></body></html>", {
    url: "https://example.test/",
  });
  const liveBefore = dom.window.document.body.innerHTML;
  const html = `
    <table>
      <tr>
        <td><script>window.__xss = 1</script><style>.x { color: red; }</style>Safe<img src="https://example.invalid/x.png"></td>
      </tr>
    </table>
  `;
  const parsed = parseClipboardTable({ html, text: "Safe" }, { domParser: new dom.window.DOMParser() });
  assert.equal(parsed.source, "html-table");
  assert.deepEqual(parsed.rows, [["Safe"]]);
  assert.equal((dom.window as unknown as { __xss?: number }).__xss, undefined);
  assert.equal(dom.window.document.body.innerHTML, liveBefore);
  assert.equal(dom.window.document.querySelectorAll("table, img, script").length, 0);
  dom.window.close();
});

test("HTML cell text treats a single trailing br as empty and keeps inner br line breaks", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const html = `
    <table>
      <tr>
        <td><br></td>
        <td> <br> </td>
        <td>가<br></td>
        <td>서울시<br>강남구</td>
      </tr>
      <tr>
        <td><p>가<br></p><p>나</p></td>
        <td><p><br></p></td>
        <td>가<br><br>나</td>
        <td>가<br><br></td>
      </tr>
    </table>
  `;
  const parsed = parseHtmlTableString(html, new dom.window.DOMParser());
  assert.ok(parsed);
  assert.deepEqual(parsed.rows, [
    ["", "", "가", "서울시\n강남구"],
    ["가\n나", "", "가\n\n나", "가\n"],
  ]);
  dom.window.close();
});

test("HTML cell text preserves br and block line breaks and normalizes source whitespace", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const html = `
    <table>
      <tr>
        <td>서울시<br>강남구</td>
        <td>서울시 <br>  강남구</td>
        <td>긴\r\n  글자</td>
        <td><span>긴</span>\r\n  <span>글자</span></td>
      </tr>
      <tr>
        <td>
  <p>서울시</p>
  <p>강남구</p>
</td>
        <td>   </td>
        <td><div>첫줄</div><div>둘째줄</div></td>
        <td>첫줄<div>둘째줄</div></td>
      </tr>
    </table>
  `;
  const parsed = parseHtmlTableString(html, new dom.window.DOMParser());
  assert.ok(parsed);
  assert.deepEqual(parsed.rows, [
    ["서울시\n강남구", "서울시\n강남구", "긴 글자", "긴 글자"],
    ["서울시\n강남구", "", "첫줄\n둘째줄", "첫줄\n둘째줄"],
  ]);
  dom.window.close();
});

test("RFC 4180 TSV and CSV parsing handles quoted newlines, escaped quotes and empty cells", () => {
  const tsv = parseClipboardTable({
    text: 'name\tnote\tempty\n"line1\nline2"\t"say ""hi"""\t',
  });
  assert.equal(tsv.source, "tsv");
  assert.deepEqual(tsv.rows, [
    ["name", "note", "empty"],
    ["line1\nline2", 'say "hi"', ""],
  ]);
  assert.equal(tsv.rowCount, 2);
  assert.equal(tsv.columnCount, 3);

  const csv = parseClipboardTable({
    text: 'a,b\r\n"x,y","z""q"\r\n,',
  });
  assert.equal(csv.source, "csv");
  assert.deepEqual(csv.rows, [
    ["a", "b"],
    ["x,y", 'z"q'],
    ["", ""],
  ]);

  const crlfQuoted = parseClipboardTable({ text: 'a\t"x\r\ny"\r\nb\tc' });
  assert.equal(crlfQuoted.source, "tsv");
  assert.deepEqual(crlfQuoted.rows, [
    ["a", "x\r\ny"],
    ["b", "c"],
  ]);

  assert.deepEqual(parseDelimitedText("a,b\nc", ","), [["a", "b"], ["c", ""]]);
  assert.deepEqual(parseDelimitedText("", "\t"), []);
});
