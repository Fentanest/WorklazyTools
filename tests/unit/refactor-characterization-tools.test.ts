import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  applyColumnSelection, detectTabDelimited, flattenObject, parseTable, serializeSql, serializeTable, sortTableRows,
} from "../../src/features/data-converter/dataConverterCore.ts";
import { chartHistory } from "../../src/features/foliotrace/ui/history.ts";
import {
  compactKrw, filingChangesForEvents, filingChangesForHoldings, filterHoldings, formatKrw, formatPct,
  holdingStatus, isBelowFivePercent, latestFilingsByStock, ratioBasisChanged, reportedDelta, sameRatioBasis,
  sortHoldings, topHoldings,
} from "../../src/features/foliotrace/ui/holdings.ts";
import { groupHoldingsByMarket, marketAllocation, marketOf, marketSegments } from "../../src/features/foliotrace/ui/markets.ts";
import { compatibleValuationMethodology, validValuationSeries } from "../../src/features/foliotrace/data/valuationSeries.ts";
import {
  buildQrPayload, compileQrTemplate, effectiveQrErrorCorrection, escapeVCard, escapeWifi, qrLabelCell,
  QrBulkError, renderQrTemplate, validateQrBulkBudget,
} from "../../src/features/qr-studio/qrBulk.ts";
import {
  buildQrSvg, buildSingleQrPayload, contrastRatio, DEFAULT_QR_SINGLE_FIELDS, effectiveSingleDesign,
  qrSingleErrorKey, qrVerificationStatus, QR_SINGLE_TYPES,
} from "../../src/features/qr-studio/qrSingle.ts";

const fixtures = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../fixtures/foliotrace");
const fixture = (name: string) => JSON.parse(fs.readFileSync(path.join(fixtures, name), "utf8"));

test("foliotrace exact decimal formatting and ratio basis comparisons", () => {
  assert.equal(reportedDelta("9007199254740993", "9007199254740990"), "3");
  assert.equal(reportedDelta("10.25", "10.5"), "-0.25");
  assert.equal(reportedDelta(null, "1"), null);
  assert.equal(formatKrw("9007199254740993", "en"), "₩9,007,199,254,740,993");
  assert.deepEqual(compactKrw("99049900000000", "ko", { mixed: true }), {
    num: "99조 499억", unit: "", text: "99조 499억",
  });
  assert.deepEqual(compactKrw("350000000000000", "ko"), { num: "350.0", unit: "조", text: "350.0조" });
  assert.deepEqual(compactKrw("350000000000000", "en"), { num: "350.0", unit: "T", text: "₩350.0T" });
  assert.equal(compactKrw("-100", "ko"), null);
  assert.equal(formatPct("0.0004", "ko"), "0.01% 미만");
  assert.equal(formatPct("3.14159", "en"), "3.14%");
  assert.equal(sameRatioBasis({ ratioBasisKind: "voting_rights" }, { ratioBasisKind: "common_only" }), true);
  assert.equal(sameRatioBasis({ ratioBasisKind: "common_only" }, { ratioBasisKind: "issued_total" }), false);
  assert.equal(sameRatioBasis({}, {}), true);
  assert.equal(ratioBasisChanged({ ratioBasisKind: "common_only" }, { ratioBasisKind: "issued_total" }), true);
  assert.equal(ratioBasisChanged({ ratioBasisKind: "voting_rights" }, { ratioBasisKind: "common_only" }), false);
  assert.equal(ratioBasisChanged({}, { ratioBasisKind: "issued_total" }), false);
});

test("foliotrace holdings filter, sort, status and top holdings on the real market fixture", () => {
  const holdings = fixture("market-holdings.json").holdings;
  assert.deepEqual(holdings.map(holdingStatus), ["included", "excluded", "included", "excluded", "included", "included"]);
  assert.deepEqual(holdings.map(isBelowFivePercent), [false, true, true, false, false, false]);
  assert.deepEqual(filterHoldings(holdings, "", "priced").map((h: any) => h.stockCode), ["005930", "086520", "102950", "999999"]);
  assert.deepEqual(filterHoldings(holdings, "", "below-5").map((h: any) => h.stockCode), ["005935", "086520"]);
  assert.deepEqual(filterHoldings(holdings, "kospi", "all").map((h: any) => h.stockCode), ["005930", "005935"]);
  assert.deepEqual(sortHoldings(holdings, "value").map((h: any) => h.stockCode), [
    "005930", "086520", "102950", "999999", "005935", "247540",
  ]);
  assert.deepEqual(topHoldings(holdings, 3).map((h: any) => [h.stockCode, h.portfolioWeightPercent]), [
    ["005930", "69.56521739130434782608695652"],
    ["086520", "17.39130434782608695652173913"],
    ["102950", "8.695652173913043478260869565"],
  ]);
});

test("foliotrace filing changes and latest filings on the real filing-change-order fixture", () => {
  const { holdings, events } = fixture("filing-change-order.json");
  const eventChanges = filingChangesForEvents(events);
  assert.equal(eventChanges.size, 10);
  const sample = [...eventChanges.entries()].find(([event]) => event.receiptNo === "20260601001472")!;
  assert.deepEqual(sample[1], { quantity: "up", ownership: "up", quantityDelta: "85671", ownershipDelta: "0.39" });
  const holdingChanges = filingChangesForHoldings(holdings, events);
  assert.equal(holdingChanges.size, 2);
  assert.deepEqual([...holdingChanges.entries()].map(([holding, change]) => [holding.stockCode, change]), [
    ["009150", { quantity: "up", ownership: "down", quantityDelta: "59757", ownershipDelta: "-0.13" }],
    ["079550", { quantity: "down", ownership: "down", quantityDelta: "-18774", ownershipDelta: "-0.08" }],
  ]);
  assert.deepEqual(latestFilingsByStock(events).map((event: any) => [event.stockCode, event.receiptNo]), [
    ["079550", "20260930000466"],
    ["005490", "20260624800258"],
    ["009150", "20260605000224"],
    ["122870", "20260701000541"],
  ]);
});

test("foliotrace markets classify, allocate and close the donut geometry on the real fixture", () => {
  const holdings = fixture("market-holdings.json").holdings;
  assert.deepEqual(["005930", "086520", "102950", "999999"].map(marketOf), ["KOSPI", "KOSDAQ", "KONEX", "UNKNOWN"]);
  assert.deepEqual(Object.fromEntries(
    Object.entries(groupHoldingsByMarket(holdings)).map(([key, rows]) => [key, (rows as any[]).map((row) => row.stockCode)]),
  ), {
    KOSPI: ["005930", "005935"],
    KOSDAQ: ["086520", "247540"],
    KONEX: ["102950"],
    UNKNOWN: ["999999"],
  });
  const allocation = marketAllocation(holdings);
  assert.equal(allocation.total, "115000000");
  assert.equal(allocation.available, true);
  assert.deepEqual(allocation.markets.KOSPI, { count: 2, pricedCount: 1, amount: "80000000", percent: "69.57", belowMinPercent: false });
  assert.deepEqual(allocation.markets.KONEX, { count: 1, pricedCount: 1, amount: "10000000", percent: "8.70", belowMinPercent: false });
  assert.deepEqual(marketSegments(allocation), [
    { market: "KOSPI", start: 0, end: 0.695652 },
    { market: "KOSDAQ", start: 0.695652, end: 0.869565 },
    { market: "KONEX", start: 0.869565, end: 0.956522 },
    { market: "UNKNOWN", start: 0.956522, end: 1 },
  ]);
});

test("foliotrace chart history merges the real published counts and reconstructed valuation series", () => {
  const published = fixture("published-history-counts-20261104.json");
  const series = fixture("valuation-series-20261103.json");
  assert.equal(validValuationSeries(series), true);
  assert.equal(compatibleValuationMethodology(series, "3"), true);
  assert.equal(compatibleValuationMethodology(series, "2"), true);
  const history = chartHistory(published, series);
  assert.equal(history.points.length, 19);
  assert.equal(history.published.length, 7);
  assert.equal(history.reconstructed.length, 12);
  assert.equal(history.available, true);
  assert.deepEqual(history.points[0], {
    tradeDate: "2026-10-06", estimatedValue: "440605701324954", origin: "reconstructed",
    plotValue: 440.605701324954, trackedCount: 1192, pricedCount: 1173, unvaluedCount: 19,
  });
  assert.deepEqual(history.lineData[0], { time: "2026-10-06", value: 440.605701324954 });
});

test("qr single payloads cover all seven supported types", () => {
  assert.deepEqual([...QR_SINGLE_TYPES], ["url", "wifi", "vcard", "tel", "sms", "email", "text"]);
  const fields = {
    ...DEFAULT_QR_SINGLE_FIELDS,
    url: "https://worklazy.net/tools",
    text: "hello",
    wifiSsid: "Cafe;Guest",
    wifiSecurity: "WPA" as const,
    wifiPassword: 'p:a"ss',
    wifiHidden: true,
    vcardFormattedName: "Kim, Min;su",
    vcardFamilyName: "Kim",
    vcardGivenName: "Minsu",
    vcardOrganization: "Worklazy",
    telNumber: "010-1234-5678",
    smsNumber: "010-1234-5678",
    smsMessage: "Hi there",
    emailAddress: "a@b.com",
    emailSubject: "Hello",
    emailBody: "Body",
  };
  assert.equal(buildSingleQrPayload("url", fields), "https://worklazy.net/tools");
  assert.equal(buildSingleQrPayload("text", fields), "hello");
  assert.equal(buildSingleQrPayload("wifi", fields), 'WIFI:T:WPA;S:Cafe\\;Guest;P:p\\:a\\"ss;H:true;;');
  assert.equal(buildSingleQrPayload("vcard", fields), "BEGIN:VCARD\r\nVERSION:3.0\r\nN:Kim;Minsu;;;\r\nFN:Kim\\, Min\\;su\r\nORG:Worklazy\r\nEND:VCARD");
  assert.equal(buildSingleQrPayload("tel", fields), "tel:010-1234-5678");
  assert.equal(buildSingleQrPayload("sms", fields), "SMSTO:010-1234-5678:Hi there");
  assert.equal(buildSingleQrPayload("email", fields), "mailto:a@b.com?subject=Hello&body=Body");
});

test("qr single error keys, effective design, contrast status and SVG rendering", async () => {
  assert.equal(qrSingleErrorKey(new QrBulkError("EMPTY_VALUE")), "empty");
  assert.equal(qrSingleErrorKey(new QrBulkError("INVALID_URL")), "invalidUrl");
  assert.equal(qrSingleErrorKey(new QrBulkError("INVALID_EMAIL")), "invalidEmail");
  assert.equal(qrSingleErrorKey(new QrBulkError("INVALID_WIFI_SECURITY")), "invalidWifiSecurity");
  assert.equal(qrSingleErrorKey(new Error("Data too big")), "tooLong");
  assert.equal(qrSingleErrorKey(new Error("other")), "generic");
  const design = { size: 320, dark: "#000000", light: "#ffffff", transparent: false, margin: 4, errorCorrection: "L" as const };
  assert.deepEqual(effectiveSingleDesign(design, false), design);
  assert.deepEqual(effectiveSingleDesign(design, true), { ...design, errorCorrection: "H" });
  assert.equal(contrastRatio("#000000", "#ffffff"), 21);
  assert.equal(Math.round(contrastRatio("#777777", "#ffffff") * 10 ** 6) / 10 ** 6, 4.478089);
  assert.equal(qrVerificationStatus(true, "#000000", "#ffffff"), "verified");
  assert.equal(qrVerificationStatus(true, "#777777", "#ffffff"), "verified");
  assert.equal(qrVerificationStatus(true, "#999999", "#ffffff"), "warning");
  assert.equal(qrVerificationStatus(false, "#000000", "#ffffff"), "warning");
  const svg = await buildQrSvg("https://worklazy.net/", design, false);
  assert.equal(svg.startsWith("<svg "), true);
  assert.equal(svg.includes('viewBox="0 0 33 33"'), true);
  assert.equal(svg.includes("<path "), true);
  assert.equal((svg.match(/<path /gu) ?? []).length, 2);
  const withLogo = await buildQrSvg("https://worklazy.net/", design, true, "data:image/png;base64,AAAA");
  assert.equal(withLogo.includes("<rect "), true);
  assert.equal(withLogo.includes('<image href="data:image/png;base64,AAAA"'), true);
});

test("qr bulk templates, payloads, escaping, error correction, budget and label cells", () => {
  const headers = [{ column: 1, name: "Name" }, { column: 2, name: "Code" }];
  const compiled = compileQrTemplate("{{Name}}:{{Code}}", headers);
  assert.deepEqual(compiled, [{ column: 1 }, { text: ":" }, { column: 2 }]);
  assert.equal(renderQrTemplate(compiled, (column) => (column === 1 ? "Alice" : "A-001")), "Alice:A-001");
  assert.throws(() => compileQrTemplate("{{Missing}}", headers), /MISSING_HEADER/);
  assert.throws(() => compileQrTemplate("{{Name}}", [...headers, { column: 3, name: "Name" }]), /DUPLICATE_HEADER/);
  assert.equal(buildQrPayload("url", { value: "https://worklazy.net/" }), "https://worklazy.net/");
  assert.throws(() => buildQrPayload("url", { value: "javascript:alert(1)" }), /INVALID_URL/);
  assert.equal(buildQrPayload("email", { address: "a@b.com", subject: "Hi", body: "Body" }), "mailto:a@b.com?subject=Hi&body=Body");
  assert.equal(buildQrPayload("tel", { number: "01012345678" }), "tel:01012345678");
  assert.equal(buildQrPayload("sms", { number: "01012345678", message: "Hello" }), "SMSTO:01012345678:Hello");
  assert.equal(buildQrPayload("text", { value: "plain" }), "plain");
  assert.equal(buildQrPayload("wifi", { ssid: "Cafe", security: "WPA", password: "secret", hidden: true }), "WIFI:T:WPA;S:Cafe;P:secret;H:true;;");
  assert.equal(buildQrPayload("vcard", { formattedName: "Kim", phone: "010" }), "BEGIN:VCARD\r\nVERSION:3.0\r\nN:;;;;\r\nFN:Kim\r\nTEL:010\r\nEND:VCARD");
  assert.equal(escapeWifi('a;b,c:d"e\\f'), 'a\\;b\\,c\\:d\\"e\\\\f');
  assert.equal(escapeVCard("a\\b\nc,d;e"), "a\\\\b\\nc\\,d\\;e");
  assert.equal(effectiveQrErrorCorrection("L", false), "L");
  assert.equal(effectiveQrErrorCorrection("L", true), "H");
  const budget = { inputBytes: 1024, selectedCells: 100, rows: 50, estimatedOutputBytes: 10_000_000 };
  assert.doesNotThrow(() => validateQrBulkBudget(budget));
  assert.throws(() => validateQrBulkBudget({ ...budget, rows: 1001, memoryFallback: true }), /ROW_LIMIT/);
  assert.throws(() => validateQrBulkBudget({ ...budget, rows: 2401, includePdf: true }), /PDF_ROW_LIMIT/);
  assert.throws(() => validateQrBulkBudget({ ...budget, estimatedOutputBytes: 501 * 1024 * 1024 }), /OUTPUT_LIMIT/);
  assert.deepEqual(qrLabelCell(0, "a4"), {
    page: 0, row: 0, column: 0, x: 36, y: 714.90375, width: 170.42666666666665, height: 90.98625,
  });
  assert.deepEqual(qrLabelCell(24, "letter"), {
    page: 1, row: 0, column: 0, x: 36, y: 671.25, width: 176, height: 84.75,
  });
});

test("data converter parses CSV, TSV, JSON, YAML and Markdown into the same table", async () => {
  assert.equal(detectTabDelimited("\nname\tage\nAlice\t30\n"), true);
  assert.equal(detectTabDelimited("\nname,age\nAlice,30\n"), false);
  const expected = { headers: ["name", "age"], rows: [["Alice", "30"], ["Bob", "7"]], warnings: [] };
  assert.deepEqual(await parseTable("csv", "name,age\nAlice,30\nBob,7\n"), expected);
  assert.deepEqual(await parseTable("tsv", "name\tage\nAlice\t30\nBob\t7\n"), expected);
  assert.deepEqual(await parseTable("json", JSON.stringify([
    { name: "Alice", meta: { age: 30 } }, { name: "Bob", meta: { age: 7 } },
  ]), { flatten: true }), { headers: ["name", "meta.age"], rows: [["Alice", "30"], ["Bob", "7"]], warnings: [] });
  assert.deepEqual(await parseTable("yaml", "- name: Alice\n  age: 30\n- name: Bob\n  age: 7\n"), expected);
  assert.deepEqual(await parseTable("markdown", "| name | age |\n| :--- | ---: |\n| Alice | 30 |\n| Bob | 7 |\n"), expected);
});

test("data converter serializes all supported text formats and SQL dialects", async () => {
  const headers = ["name", "age"];
  const rows = [["Alice", "30"], ["Bob", "7"]];
  const options = { align: "right" as const, sqlTable: "people", sqlDialect: "postgresql" as const };
  assert.equal(serializeTable("csv", headers, rows), "name,age\nAlice,30\nBob,7");
  assert.equal(serializeTable("tsv", headers, rows), "name\tage\nAlice\t30\nBob\t7");
  assert.equal(serializeTable("json", headers, rows), '[\n  {\n    "name": "Alice",\n    "age": "30"\n  },\n  {\n    "name": "Bob",\n    "age": "7"\n  }\n]');
  assert.equal(serializeTable("jsonl", headers, rows), '{"name":"Alice","age":"30"}\n{"name":"Bob","age":"7"}');
  assert.equal(serializeTable("markdown", headers, rows, options), "| name | age |\n| ---: | ---: |\n| Alice | 30 |\n| Bob | 7 |");
  assert.equal(serializeTable("yaml", headers, rows), '-\n  name: Alice\n  age: "30"\n-\n  name: Bob\n  age: "7"\n');
  assert.equal(serializeTable("html", headers, rows), "<table>\n  <thead>\n    <tr><th>name</th><th>age</th></tr>\n  </thead>\n  <tbody>\n    <tr><td>Alice</td><td>30</td></tr>\n    <tr><td>Bob</td><td>7</td></tr>\n  </tbody>\n</table>");
  assert.equal(serializeTable("sql", headers, rows, options), 'INSERT INTO "people" ("name", "age") VALUES (\'Alice\', 30);\nINSERT INTO "people" ("name", "age") VALUES (\'Bob\', 7);');
  assert.equal(serializeSql(["name", "age", "active"], [["O'Brien", "30", "true"], ["", "7", "false"]], {
    sqlTable: "db.people", sqlDialect: "mysql",
  }), "INSERT INTO `db`.`people` (`name`, `age`, `active`) VALUES ('O\\'Brien', 30, 1);\nINSERT INTO `db`.`people` (`name`, `age`, `active`) VALUES (NULL, 7, 0);");
  assert.deepEqual(await parseTable("csv", serializeTable("csv", headers, rows)), { headers, rows, warnings: [] });
});

test("data converter flattens objects, selects columns and sorts rows", async () => {
  assert.deepEqual(flattenObject({ a: { b: 1, c: { d: 2 } }, e: [1, 2], f: {} }), {
    "a.b": 1, "a.c.d": 2, e: [1, 2], f: "",
  });
  const table = await parseTable("csv", "name,age\nAlice,30\nBob,7\n");
  assert.deepEqual(applyColumnSelection(table, [1, 0, 99]), {
    headers: ["age", "name"], rows: [["30", "Alice"], ["7", "Bob"]], warnings: [],
  });
  assert.deepEqual(sortTableRows(table, 1, "ascending").rows, [["Bob", "7"], ["Alice", "30"]]);
  assert.deepEqual(sortTableRows(table, 1, "descending").rows, [["Alice", "30"], ["Bob", "7"]]);
});
