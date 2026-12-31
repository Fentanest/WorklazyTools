import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import ExcelJS from "exceljs";
import JSZip from "jszip";

import { readThemePalette } from "../../src/features/excel-merger/excelWorkerHelpers.ts";
import {
  normalizeSpreadsheetMl,
  validateOleSpreadsheetIntegrity,
} from "../../src/features/pdf-converter/bentoOfficeLoader.ts";
import { bakeThemeColorsInStyle } from "../../src/features/spreadsheet-core/themeColors.ts";
import { ensureVendorCoiServiceWorker } from "../../src/lib/vendorCoiServiceWorker.ts";

const run = promisify(execFile);

test("normalizeSpreadsheetMl preserves black default font color without white theme fallback and maps named number formats", async () => {
  const xml = `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="Default" ss:Name="Normal">
   <Font ss:FontName="맑은 고딕" ss:Size="11"/>
  </Style>
  <Style ss:ID="Header">
   <Font ss:Bold="1"/>
   <Interior ss:Color="#FFE699" ss:Pattern="Solid"/>
  </Style>
  <Style ss:ID="ShortDateStyle" ss:Parent="Default">
   <NumberFormat ss:Format="Short Date"/>
  </Style>
  <Style ss:ID="PercentStyle">
   <NumberFormat ss:Format="percent"/>
  </Style>
  <Style ss:ID="FixedStyle">
   <NumberFormat ss:Format="Fixed"/>
  </Style>
  <Style ss:ID="StandardStyle">
   <NumberFormat ss:Format="STANDARD"/>
  </Style>
  <Style ss:ID="CurrencyStyle">
   <NumberFormat ss:Format="Currency"/>
  </Style>
  <Style ss:ID="GeneralOverride" ss:Parent="FixedStyle">
   <NumberFormat ss:Format="General"/>
  </Style>
  <Style ss:ID="CustomMask">
   <Font ss:Color="#1F4E78"/>
   <NumberFormat ss:Format="yyyy-mm-dd"/>
  </Style>
 </Styles>
 <Worksheet ss:Name="서식 검증">
  <Table>
   <Row>
    <Cell ss:StyleID="Header"><Data ss:Type="String">제목</Data></Cell>
    <Cell><Data ss:Type="String">기본 셀</Data></Cell>
   </Row>
   <Row>
    <Cell ss:StyleID="ShortDateStyle"><Data ss:Type="DateTime">2026-03-15T00:00:00.000</Data></Cell>
    <Cell ss:StyleID="PercentStyle"><Data ss:Type="Number">0.25</Data></Cell>
    <Cell ss:StyleID="FixedStyle"><Data ss:Type="Number">12.3</Data></Cell>
    <Cell ss:StyleID="StandardStyle"><Data ss:Type="Number">1234.5</Data></Cell>
    <Cell ss:StyleID="CurrencyStyle"><Data ss:Type="Number">99.95</Data></Cell>
    <Cell ss:StyleID="GeneralOverride"><Data ss:Type="Number">42</Data></Cell>
    <Cell ss:StyleID="CustomMask"><Data ss:Type="DateTime">2026-03-15T00:00:00.000</Data></Cell>
   </Row>
  </Table>
 </Worksheet>
</Workbook>`;

  const normalized = await normalizeSpreadsheetMl(new TextEncoder().encode(xml));
  const zip = await JSZip.loadAsync(normalized);
  const stylesXml = await zip.file("xl/styles.xml")!.async("string");
  assert.match(stylesXml, /<color rgb="FF000000"\/>/);
  assert.doesNotMatch(stylesXml, /\btheme="1"/i);
  assert.doesNotMatch(stylesXml, /FFFFFFFF/i);

  const palette = await readThemePalette(normalized);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(normalized));
  const sheet = workbook.getWorksheet("서식 검증")!;

  assert.equal(sheet.getCell("A2").numFmt, "m/d/yyyy");
  assert.equal(sheet.getCell("B2").numFmt, "0.00%");
  assert.equal(sheet.getCell("C2").numFmt, "0.00");
  assert.equal(sheet.getCell("D2").numFmt, "#,##0.00");
  assert.equal(sheet.getCell("E2").numFmt, "$#,##0.00;($#,##0.00)");
  assert.notEqual(sheet.getCell("F2").numFmt, "0.00");
  assert.equal(sheet.getCell("G2").numFmt, "yyyy-mm-dd");

  for (const address of ["A1", "A2", "B2", "C2", "D2", "E2"]) {
    const rawColor = sheet.getCell(address).font?.color?.argb;
    const baked = bakeThemeColorsInStyle(structuredClone(sheet.getCell(address).style), palette);
    const bakedColor = baked.font?.color?.argb;
    assert.equal(rawColor, "FF000000", `${address} normalized font color must be black`);
    assert.equal(bakedColor, "FF000000", `${address} merged font color must stay black`);
  }
  for (const address of ["B1", "F2"]) {
    const rawColor = sheet.getCell(address).font?.color?.argb;
    const baked = bakeThemeColorsInStyle(structuredClone(sheet.getCell(address).style), palette);
    assert.notEqual(rawColor, "FFFFFFFF", `${address} unstyled cell must not turn white`);
    assert.notEqual(baked.font?.color?.argb, "FFFFFFFF", `${address} merged cell must not turn white`);
  }
  assert.equal(sheet.getCell("G2").font?.color?.argb, "FF1F4E78");
});

test("validateOleSpreadsheetIntegrity accepts intact BIFF8 XLS workbooks and rejects 50%, 60%, 90%, and 99% truncated files under 50ms", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "worklazy-xls-bento-unit-"));
  try {
    const profileDir = path.join(tempDir, "lo-profile");
    await fs.mkdir(profileDir, { recursive: true });

    const smallWb = new ExcelJS.Workbook();
    const smallSheet = smallWb.addWorksheet("MiniStream");
    smallSheet.getCell("A1").value = "소형 시트";
    smallSheet.getCell("B1").value = 100;
    const smallXlsx = path.join(tempDir, "small.xlsx");
    await smallWb.xlsx.writeFile(smallXlsx);

    const largeWb = new ExcelJS.Workbook();
    const largeSheet1 = largeWb.addWorksheet("매출");
    const largeSheet2 = largeWb.addWorksheet("비용");
    for (let row = 1; row <= 320; row += 1) {
      largeSheet1.getCell(row, 1).value = `항목 ${row} 상세 내역`;
      largeSheet1.getCell(row, 2).value = row * 125.5;
      largeSheet1.getCell(row, 3).value = { formula: `B${row}*1.1`, result: row * 138.05 };
      largeSheet2.getCell(row, 1).value = `비용 ${row}`;
      largeSheet2.getCell(row, 2).value = row * 40;
    }
    const largeXlsx = path.join(tempDir, "large.xlsx");
    await largeWb.xlsx.writeFile(largeXlsx);

    for (const xlsxPath of [smallXlsx, largeXlsx]) {
      await run("/usr/bin/libreoffice", [
        "--headless",
        `-env:UserInstallation=${pathToFileURL(profileDir).href}`,
        "--convert-to",
        "xls:MS Excel 97",
        "--outdir",
        tempDir,
        xlsxPath,
      ], { timeout: 60_000 });
    }

    const smallBytes = new Uint8Array(await fs.readFile(path.join(tempDir, "small.xls")));
    const largeBytes = new Uint8Array(await fs.readFile(path.join(tempDir, "large.xls")));
    const fixtureBytes = new Uint8Array(await fs.readFile(path.resolve("tests/fixtures/document-converters/sample.xls")));

    for (const [label, validBytes] of [
      ["small MiniStream BIFF8", smallBytes],
      ["large regular-FAT BIFF8", largeBytes],
      ["repository sample BIFF8", fixtureBytes],
    ] as const) {
      const startValid = performance.now();
      assert.equal(validateOleSpreadsheetIntegrity(validBytes), true, `${label} must pass integrity check`);
      assert.ok(performance.now() - startValid < 50, `${label} validation exceeded 50ms`);

      for (const ratio of [0.5, 0.6, 0.9, 0.99]) {
        const cutLength = Math.floor(validBytes.length * ratio);
        const truncated = validBytes.subarray(0, cutLength);
        const start = performance.now();
        const valid = validateOleSpreadsheetIntegrity(truncated);
        const elapsed = performance.now() - start;
        assert.equal(valid, false, `${label} truncated at ${ratio * 100}% (${cutLength}/${validBytes.length}B) must be rejected`);
        assert.ok(elapsed < 50, `${label} ${ratio * 100}% rejection took ${elapsed.toFixed(2)}ms (>= 50ms)`);
      }
    }
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("ensureVendorCoiServiceWorker skips registration when server probe returns COEP and registers /vendor/ worker otherwise", async () => {
  const globals = globalThis as Record<string, unknown>;
  const previous = {
    window: globals.window,
    navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
    fetch: globals.fetch,
  };
  const registerCalls: Array<{ scriptUrl: string; options: { scope: string } }> = [];
  const probeCalls: Array<{ url: string; init: RequestInit | undefined }> = [];
  let serverHasCoep = true;

  try {
    globals.window = {
      crossOriginIsolated: true,
      location: { origin: "https://worklazy.net" },
      setTimeout,
      clearTimeout,
    };
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        serviceWorker: {
          register: async (scriptUrl: string, options: { scope: string }) => {
            registerCalls.push({ scriptUrl, options });
            return { active: { state: "activated" }, addEventListener: () => {}, removeEventListener: () => {} };
          },
        },
      },
    });
    globals.fetch = async (url: string, init?: RequestInit) => {
      probeCalls.push({ url, init });
      return new Response(null, {
        status: 200,
        headers: serverHasCoep ? { "Cross-Origin-Embedder-Policy": "require-corp" } : {},
      });
    };

    await ensureVendorCoiServiceWorker("/", "https://worklazy.net/vendor/libreoffice-converter/2.3.1/browser.worker.global.js");
    assert.equal(probeCalls.length, 1);
    assert.equal(probeCalls[0].init?.method, "HEAD");
    assert.equal((probeCalls[0].init?.headers as Record<string, string>)["x-worklazy-coi-probe"], "1");
    assert.equal(registerCalls.length, 0);

    serverHasCoep = false;
    await ensureVendorCoiServiceWorker("/", "https://worklazy.net/vendor/libreoffice-converter/2.3.1/browser.worker.global.js");
    assert.equal(registerCalls.length, 1);
    assert.equal(registerCalls[0].scriptUrl, "https://worklazy.net/vendor/coi-serviceworker.js");
    assert.equal(registerCalls[0].options.scope, "/vendor/");
  } finally {
    if (previous.window === undefined) delete globals.window;
    else globals.window = previous.window;
    if (previous.navigator) Object.defineProperty(globalThis, "navigator", previous.navigator);
    else delete globals.navigator;
    globals.fetch = previous.fetch;
  }
});
