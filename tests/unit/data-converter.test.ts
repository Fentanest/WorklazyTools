import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";

import {
  applyColumnSelection,
  detectTabDelimited,
  flattenObject,
  parseTable,
  quoteColumnIdentifier,
  quoteTableIdentifier,
  serializeSql,
  serializeTable,
  serializeXlsx,
  sortTableRows,
} from "../../src/features/data-converter/dataConverterCore.ts";
import { parseSpreadsheetInput } from "../../src/features/spreadsheet-core/inputAdapter.ts";

test("CSV/TSV parsing and tab-delimited detection", async () => {
  const csv = await parseTable("csv", "name,count\nalpha,2\nbeta,3", { korean: false });
  assert.deepEqual(csv.headers, ["name", "count"]);
  assert.deepEqual(csv.rows, [["alpha", "2"], ["beta", "3"]]);
  const tsv = await parseTable("tsv", "name\tcount\nalpha\t2\nbeta\t3", { korean: false });
  assert.deepEqual(tsv.rows, [["alpha", "2"], ["beta", "3"]]);
  assert.equal(detectTabDelimited("name\tcount\nalpha\t2"), true);
  assert.equal(detectTabDelimited("name,count\nalpha,2"), false);
});

test("JSON top-level object is accepted, nested objects flatten, invalid/primitive fail clearly", async () => {
  const table = await parseTable("json", '{"user":{"name":"Kim"},"meta":{"count":2},"tags":["a","b"]}', { korean: false, flatten: true });
  assert.deepEqual(table.headers, ["user.name", "meta.count", "tags"]);
  assert.deepEqual(table.rows, [["Kim", "2", '["a","b"]']]);
  assert.deepEqual(flattenObject({ a: { b: { c: 1 } }, d: [1] }), { "a.b.c": 1, d: [1] });

  const objects = await parseTable("json", '[{"a":1,"b":{"c":"x"}},{"a":2,"b":{"c":"y"}}]', { korean: false, flatten: true });
  assert.deepEqual(objects.headers, ["a", "b.c"]);
  assert.deepEqual(objects.rows, [["1", "x"], ["2", "y"]]);

  await assert.rejects(parseTable("json", '"primitive"', { korean: false }), /top-level/);
  await assert.rejects(parseTable("json", '{"broken": }', { korean: false }), /JSON syntax error/);
});

test("JSONL parses each non-empty line and reports the failing line", async () => {
  const table = await parseTable("jsonl", '{"a":1}\n\n{"a":2,"b":"x"}\n', { korean: false });
  assert.deepEqual(table.headers, ["a", "b"]);
  assert.deepEqual(table.rows, [["1", ""], ["2", "x"]]);
  await assert.rejects(parseTable("jsonl", '{"a":1}\nnot json', { korean: false }), /line 2/);
});

test("HTML table parser removes scripts/styles, decodes entities, handles br, colspan and rowspan positions", async () => {
  const html = `<div><script>const x = "<tr><td>bad</td></tr>";</script><style>.a{color:red}</style>
    <table><thead><tr><th colspan="2">Name &amp; note</th><th>Qty</th></tr></thead>
    <tbody><tr><td rowspan="2">A</td><td>line1<br>line2 &#x41;</td><td>2</td></tr>
    <tr><td>B</td><td>3</td></tr></tbody></table></div>`;
  const table = await parseTable("html", html, { korean: false });
  assert.deepEqual(table.headers, ["Name & note", "Name & note", "Qty"]);
  assert.deepEqual(table.rows, [["A", "line1\nline2 A", "2"], ["A", "B", "3"]]);
  assert.ok(!table.rows.flat().some((cell) => cell.includes("bad")));
});

test("Markdown GFM table parses escaped pipes and rejects missing separator", async () => {
  const table = await parseTable("markdown", "| name | note |\n| :--- | ---: |\n| a\\|b | x |\n| c | y |", { korean: false });
  assert.deepEqual(table.headers, ["name", "note"]);
  assert.deepEqual(table.rows, [["a|b", "x"], ["c", "y"]]);
  await assert.rejects(parseTable("markdown", "| name | note |\n| a | b |", { korean: false }), /Markdown table/);
});

test("YAML input and output roundtrip through the shared local YAML parser", async () => {
  const yaml = "- id: 1\n  customer:\n    name: Kim\n- id: 2\n  customer:\n    name: Lee\n";
  const table = await parseTable("yaml", yaml, { korean: false, flatten: true });
  assert.deepEqual(table.headers, ["id", "customer.name"]);
  assert.deepEqual(table.rows, [["1", "Kim"], ["2", "Lee"]]);
  const nested = await parseTable("yaml", "meta:\n  count: 2\nname: table\n", { korean: false, flatten: true });
  assert.deepEqual(nested.headers, ["meta.count", "name"]);
  assert.deepEqual(nested.rows, [["2", "table"]]);
  const serialized = serializeTable("yaml", ["name", "count"], [["alpha", "2"], ["beta", "3"]]);
  const reparsed = await parseTable("yaml", serialized, { korean: false });
  assert.deepEqual(reparsed.headers, ["name", "count"]);
  assert.deepEqual(reparsed.rows, [["alpha", "2"], ["beta", "3"]]);

  // Multi-document YAML must be rejected with line/column instead of silently merged.
  await assert.rejects(
    parseTable("yaml", "kind: Service\nmetadata:\n  name: a\n---\nkind: Deployment\n", { korean: false }),
    /line 4, column 1/i,
  );
});

test("column selection, sorting and serialization formats respect the grid state", async () => {
  const table = await parseTable("csv", "name,count,note\nalpha,10,x\nbeta,2,y\ngamma,7,z", { korean: false });
  const selected = applyColumnSelection(table, [2, 0]);
  assert.deepEqual(selected.headers, ["note", "name"]);
  const sorted = sortTableRows(selected, 1, "descending");
  assert.deepEqual(sorted.rows.map((row) => row[1]), ["gamma", "beta", "alpha"]);
  assert.equal(serializeTable("json", sorted.headers, sorted.rows), JSON.stringify(sorted.rows.map((row) => ({ note: row[0], name: row[1] })), null, 2));
  assert.equal(serializeTable("jsonl", ["a"], [["1"], ["2"]]), '{"a":"1"}\n{"a":"2"}');
  assert.equal(serializeTable("tsv", ["a", "b"], [["1", "2"]]), "a\tb\n1\t2");
  assert.equal(serializeTable("markdown", ["a", "b"], [["1", "x|y"]], { align: "center" }), "| a | b |\n| :---: | :---: |\n| 1 | x\\|y |");
  assert.match(serializeTable("html", ["a"], [["<b>"]]), /&lt;b&gt;/);
});

test("SQL INSERT dialects quote identifiers, strings, numbers, NULL and booleans", () => {
  const headers = ["id", "name", "score", "active", "note"];
  const rows = [["1", "O'Reilly", "3.5", "true", ""], ["2", "back\\slash", "0", "false", "line"]];
  assert.equal(serializeSql(headers, rows, { sqlTable: "users", sqlDialect: "postgresql" }),
    'INSERT INTO "users" ("id", "name", "score", "active", "note") VALUES (1, \'O\'\'Reilly\', 3.5, TRUE, NULL);\n'
    + 'INSERT INTO "users" ("id", "name", "score", "active", "note") VALUES (2, \'back\\slash\', 0, FALSE, \'line\');');
  assert.equal(serializeSql(["a"], [["it's"]], { sqlTable: "my table", sqlDialect: "mysql" }),
    "INSERT INTO `my table` (`a`) VALUES ('it\\'s');");
  assert.match(serializeSql(["a"], [["00123"]], { sqlTable: "t", sqlDialect: "sqlite" }), /'00123'/);
  assert.equal(serializeSql(["a"], [["true"]], { sqlTable: "t", sqlDialect: "sqlite" }), 'INSERT INTO "t" ("a") VALUES (1);');
});

test("SQL INSERT keeps dotted column names intact, validates schema.table, and preserves newlines in PG/SQLite", () => {
  assert.equal(quoteColumnIdentifier("No.", "postgresql"), '"No."');
  assert.equal(quoteColumnIdentifier("user.name", "postgresql"), '"user.name"');
  assert.equal(quoteColumnIdentifier("No.", "mysql"), "`No.`");
  assert.equal(quoteTableIdentifier("public.users", "postgresql"), '"public"."users"');
  assert.equal(quoteTableIdentifier("app.users", "mysql"), "`app`.`users`");
  for (const invalid of ["", "public.", ".users", "a..b"]) {
    assert.throws(() => quoteTableIdentifier(invalid, "postgresql"), /SQL table name/i, invalid);
  }

  const pg = serializeSql(
    ["No.", "user.name", "이름"],
    [["1", "kim", "a'b\nc\r\nd"]],
    { sqlTable: "public.orders", sqlDialect: "postgresql" },
  );
  assert.equal(
    pg,
    'INSERT INTO "public"."orders" ("No.", "user.name", "이름") VALUES (1, \'kim\', \'a\'\'b\nc\r\nd\');',
  );

  const sqlite = serializeSql(
    ["No.", "user.name", "memo"],
    [["2", "lee", "line1\nline2"]],
    { sqlTable: "orders", sqlDialect: "sqlite" },
  );
  assert.equal(
    sqlite,
    'INSERT INTO "orders" ("No.", "user.name", "memo") VALUES (2, \'lee\', \'line1\nline2\');',
  );
});

test("XLSX export produces a readable workbook via ExcelJS and spreadsheet-core input parser", async () => {
  const bytes = await serializeXlsx(["name", "count"], [["alpha", "2"], ["beta", "3"]]);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes as unknown as ArrayBuffer);
  const sheet = workbook.getWorksheet("Sheet1");
  assert.equal(sheet?.getCell("A1").value, "name");
  assert.equal(sheet?.getCell("B3").value, "3");
  const parsed = await parseSpreadsheetInput("export.xlsx", bytes.slice().buffer as ArrayBuffer);
  assert.equal(parsed.sheets[0].cells.find((cell) => cell.row === 2 && cell.column === 1)?.value, "alpha");
});
