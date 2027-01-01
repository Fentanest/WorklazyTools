import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import ExcelJS from "exceljs";

const run = promisify(execFile);

async function createBiffSampleWorkbooks(directory) {
  const samples = [
    {
      name: "sample-style",
      build(workbook) {
        const sheet = workbook.addWorksheet("보존 확인");
        sheet.getCell("A1").value = 2;
        sheet.getCell("A2").value = 3;
        sheet.getCell("A3").value = { formula: "SUM(A1:A2)", result: 5 };
        sheet.getCell("A1").font = { bold: true, name: "NanumGothic", color: { argb: "FF1F4E78" } };
        sheet.getCell("A1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFE699" } };
        sheet.getCell("A1").border = { top: { style: "thin", color: { argb: "FF000000" } } };
        sheet.getCell("A1").alignment = { horizontal: "center", vertical: "middle" };
        sheet.getCell("A1").numFmt = "0.00";
        sheet.mergeCells("B1:C1");
        sheet.getCell("B1").value = "병합 셀";
      },
    },
    {
      name: "sample-sheets",
      build(workbook) {
        const sales = workbook.addWorksheet("매출 2026");
        sales.getCell("A1").value = "매출 합계";
        sales.getCell("B2").value = 1234.5;
        sales.getCell("B2").numFmt = "#,##0.00";
        const costs = workbook.addWorksheet("비용 내역");
        costs.getCell("A1").value = "비용 합계";
        costs.getCell("B2").value = 987.65;
        costs.getCell("B2").numFmt = "#,##0.00";
      },
    },
    {
      name: "sample-formula",
      build(workbook) {
        const sheet = workbook.addWorksheet("수식 참조");
        sheet.getCell("A1").value = -100;
        sheet.getCell("A1").numFmt = "#,##0;[Red]-#,##0";
        sheet.getCell("A2").value = 200;
        sheet.getCell("A2").numFmt = "₩#,##0";
        sheet.getCell("A3").value = { formula: "A1+A2", result: 100 };
        sheet.getCell("B1").value = new Date("2026-03-15T00:00:00.000Z");
        sheet.getCell("B1").numFmt = "yyyy-mm-dd";
        for (const address of ["A1", "A2", "A3", "B1"]) {
          sheet.getCell(address).border = {
            top: { style: "thin" },
            bottom: { style: "thin" },
            left: { style: "thin" },
            right: { style: "thin" },
          };
        }
      },
    },
  ];
  const xlsFiles = [];
  const profile = path.join(directory, "lo-profile");
  await fs.mkdir(profile, { recursive: true });
  for (const sample of samples) {
    const workbook = new ExcelJS.Workbook();
    sample.build(workbook);
    const xlsxPath = path.join(directory, `${sample.name}.xlsx`);
    await workbook.xlsx.writeFile(xlsxPath);
    await run("/usr/bin/libreoffice", [
      "--headless",
      `-env:UserInstallation=${pathToFileURL(profile).href}`,
      "--convert-to", "xls:MS Excel 97",
      "--outdir", directory,
      xlsxPath,
    ], { timeout: 60_000 });
    const xlsPath = path.join(directory, `${sample.name}.xls`);
    const header = await fs.readFile(xlsPath).then((bytes) => bytes.subarray(0, 8));
    assert.deepEqual([...header], [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], `${sample.name} must be a BIFF8 OLE workbook`);
    xlsFiles.push(xlsPath);
  }
  return xlsFiles;
}

test("three BIFF8 XLS samples retain styling, formulas, sheets, number formats, dates, and borders through LibreOffice conversion", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "worklazy-bento-xls-unit-"));
  try {
    const xlsFiles = await createBiffSampleWorkbooks(directory);
    const convertedDirectory = path.join(directory, "converted");
    const profile = path.join(directory, "lo-convert-profile");
    await fs.mkdir(convertedDirectory, { recursive: true });
    await fs.mkdir(profile, { recursive: true });
    for (const xlsFile of xlsFiles) {
      await run("/usr/bin/libreoffice", [
        "--headless",
        `-env:UserInstallation=${pathToFileURL(profile).href}`,
        "--convert-to", "xlsx",
        "--outdir", convertedDirectory,
        xlsFile,
      ], { timeout: 60_000 });
    }
    const first = new ExcelJS.Workbook();
    await first.xlsx.readFile(path.join(convertedDirectory, "sample-style.xlsx"));
    const firstSheet = first.getWorksheet("보존 확인");
    assert.ok(firstSheet);
    assert.equal(firstSheet.getCell("A1").font?.bold, true);
    assert.equal(firstSheet.getCell("A1").fill?.fgColor?.argb, "FFFFE699");
    assert.equal(firstSheet.getCell("A1").border?.top?.style, "thin");
    assert.equal(firstSheet.getCell("A1").alignment?.horizontal, "center");
    assert.equal(firstSheet.getCell("A1").numFmt, "0.00");
    assert.equal(firstSheet.getCell("A3").formula, "SUM(A1:A2)");
    assert.equal(firstSheet.getCell("B1").value, "병합 셀");
    assert.equal(firstSheet.getCell("B1").isMerged, true);
    assert.equal(firstSheet.getCell("C1").isMerged, true);

    const second = new ExcelJS.Workbook();
    await second.xlsx.readFile(path.join(convertedDirectory, "sample-sheets.xlsx"));
    assert.deepEqual(second.worksheets.map((sheet) => sheet.name), ["매출 2026", "비용 내역"]);
    assert.equal(second.getWorksheet("매출 2026").getCell("B2").value, 1234.5);
    assert.equal(second.getWorksheet("매출 2026").getCell("B2").numFmt, "#,##0.00");
    assert.equal(second.getWorksheet("비용 내역").getCell("A1").value, "비용 합계");

    const third = new ExcelJS.Workbook();
    await third.xlsx.readFile(path.join(convertedDirectory, "sample-formula.xlsx"));
    const thirdSheet = third.getWorksheet("수식 참조");
    assert.ok(thirdSheet);
    assert.equal(thirdSheet.getCell("A1").value, -100);
    assert.equal(thirdSheet.getCell("A2").value, 200);
    assert.equal(thirdSheet.getCell("A3").formula, "A1+A2");
    assert.equal(thirdSheet.getCell("A1").numFmt.toLowerCase(), "#,##0;[red]-#,##0");
    assert.equal(thirdSheet.getCell("A2").numFmt, "₩#,##0");
    assert.equal(thirdSheet.getCell("B1").numFmt, "yyyy-mm-dd");
    assert.equal(thirdSheet.getCell("A1").border?.top?.style, "thin");
    assert.equal(thirdSheet.getCell("B1").border?.bottom?.style, "thin");
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
