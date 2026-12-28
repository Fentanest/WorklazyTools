import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { PNG } from "pngjs";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { BlobReader, BlobWriter, ZipReader, ZipWriter } from "@zip.js/zip.js";

import { startOwnedPreview, stopOwnedPreview } from "./helpers/owned-preview.mjs";

const repositoryRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const port = Number.parseInt(process.env.W2_UX_TEST_PORT || "4286", 10);
const baseUrl = `http://127.0.0.1:${port}`;
const koBase = `${baseUrl}/ko`;
const captureDir = process.env.W2_CAPTURE_DIR ? path.resolve(process.env.W2_CAPTURE_DIR) : null;
if (captureDir) fs.mkdirSync(captureDir, { recursive: true });

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "worklazy-w2-dc-ux-"));
let server;
let browser;
let context;

const errors = [];
const externalRequests = [];

async function makeZipBuffer(entries) {
  const writer = new ZipWriter(new BlobWriter("application/zip"), { useWebWorkers: false });
  for (const [name, content] of Object.entries(entries)) {
    const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
    await writer.add(name, new BlobReader(new Blob([bytes])));
  }
  return Buffer.from(await (await writer.close()).arrayBuffer());
}

async function makeXlsxBuffer(sheets) {
  const wb = new ExcelJS.Workbook();
  for (const [name, rows] of Object.entries(sheets)) {
    const ws = wb.addWorksheet(name);
    for (const row of rows) ws.addRow(row);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

function makePngBuffer(rgb) {
  const png = new PNG({ width: 8, height: 8 });
  for (let index = 0; index < png.data.length; index += 4) {
    png.data[index] = rgb[0];
    png.data[index + 1] = rgb[1];
    png.data[index + 2] = rgb[2];
    png.data[index + 3] = 255;
  }
  return PNG.sync.write(png);
}

async function makePdfBuffer(text) {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  const page = document.addPage([300, 200]);
  page.drawText(text, { x: 24, y: 100, size: 16, font });
  return Buffer.from(await document.save());
}

function makeDocxBuffer(text) {
  return makeZipBuffer({
    "[Content_Types].xml": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    "_rels/.rels": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
  });
}

async function makeHwpxBuffers() {
  const sample = fs.readFileSync(path.join(repositoryRoot, "public/vendor/rhwp-studio/0.9.2/samples/form-002.hwpx"));
  const zip = await JSZip.loadAsync(sample);
  zip.file("Preview/PrvText.txt", "old hwpx notice");
  const before = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  zip.file("Preview/PrvText.txt", "new hwpx notice");
  const after = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  return [before, after];
}

try {
  server = await startOwnedPreview({ repositoryRoot, port });
  browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  context = await browser.newContext({ viewport: { width: 1280, height: 960 }, acceptDownloads: true });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseUrl });
  await context.addInitScript(() => {
    localStorage.setItem("worklazy_privacy_consent_v2", "denied");
    localStorage.setItem("worklazy_lang", "ko");
  });
  const localOrigin = new URL(baseUrl).origin;
  await context.route("**/*", async (route) => {
    const url = route.request().url();
    let parsed;
    try { parsed = new URL(url); } catch { await route.abort("blockedbyclient"); return; }
    if (["blob:", "data:", "about:"].includes(parsed.protocol) || parsed.origin === localOrigin) {
      await route.continue();
      return;
    }
    externalRequests.push(url);
    await route.abort("blockedbyclient");
  });

  const newPage = async () => {
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);
    page.on("pageerror", (error) => errors.push(error.message));
    return page;
  };

  const saveDownload = async (page, trigger, expectedName) => {
    const [download] = await Promise.all([page.waitForEvent("download"), trigger()]);
    assert.equal(download.suggestedFilename(), expectedName);
    const target = path.join(tempDir, `${Date.now()}-${expectedName}`);
    await download.saveAs(target);
    const buffer = fs.readFileSync(target);
    assert.ok(buffer.length > 0, `${expectedName} is empty`);
    return buffer;
  };

  const waitForPath = (page, pathname) => page.waitForFunction((target) => {
    const normalized = location.pathname.replace(/\/+$/, "") || "/";
    return normalized === target;
  }, pathname);

  // 1. data-converter E2E: sample, grid preview, column filter/sort, TSV auto-detect, SQL/Markdown/HTML/XLSX, native Ctrl+Z, handoff.
  {
    const page = await newPage();
    await page.goto(`${koBase}/tools/data-converter`, { waitUntil: "networkidle" });
    await page.waitForSelector('[data-testid="data-converter-input"]');

    // Native Ctrl+Z on input textarea must work without being hijacked.
    const inputArea = page.locator('[data-testid="data-converter-input"]');
    await inputArea.click();
    await page.keyboard.insertText("name,val\n");
    await page.keyboard.insertText("oops");
    await page.keyboard.press("Control+z");
    assert.equal(await inputArea.inputValue(), "name,val\n");

    // TSV auto-detection on tab-delimited input.
    await inputArea.fill("item\tprice\nPen\t1500\nBook\t12000");
    await page.waitForSelector('[data-testid="tsv-detected"]');
    assert.equal(await page.locator('[data-testid="converter-route"] select').first().inputValue(), "tsv");

    // Sample button loads sample, renders grid preview, converts to JSON.
    await page.getByRole("button", { name: "샘플 데이터 체험" }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="data-converter-output"]')?.value.includes('"Notebook"'));
    if (captureDir) await page.screenshot({ path: path.join(captureDir, "data-converter-sample-ko.png"), fullPage: true });

    // Column toggle & sort update output.
    await page.getByLabel("quantity 열 포함").uncheck();
    await page.waitForFunction(() => !document.querySelector('[data-testid="data-converter-output"]')?.value.includes('"quantity"'));
    const productSortBtn = page.getByRole("button", { name: "product 열 정렬" });
    await productSortBtn.focus();
    await page.keyboard.press("Enter");
    assert.equal(await productSortBtn.locator("..").getAttribute("aria-sort"), "ascending");
    await page.waitForFunction(() => {
      const val = document.querySelector('[data-testid="data-converter-output"]')?.value || "";
      return val.indexOf("Keyboard") < val.indexOf("Notebook");
    });

    // Switch target to SQL INSERT (PostgreSQL) & Markdown (center) & XLSX download.
    const targetSelect = page.locator('[data-testid="converter-route"] select').nth(1);
    await targetSelect.selectOption("sql");
    await page.waitForFunction(() => document.querySelector('[data-testid="data-converter-output"]')?.value.includes('INSERT INTO "table_name"'));
    await targetSelect.selectOption("markdown");
    await page.waitForFunction(() => document.querySelector('[data-testid="data-converter-output"]')?.value.includes("| :--- |"));
    await targetSelect.selectOption("xlsx");
    await page.waitForFunction(() => document.querySelector('[data-testid="data-converter-output"]')?.value.includes("XLSX"));
    const xlsxOut = await saveDownload(page, () => page.getByRole("button", { name: "파일 저장" }).click(), "worklazy-table.xlsx");
    assert.equal(xlsxOut[0], 0x50);
    assert.equal(xlsxOut[1], 0x4b);

    // Import multi-sheet XLSX via FileDropZone & switch sheets.
    const multiXlsx = await makeXlsxBuffer({
      Orders: [["id", "item"], ["1", "Alpha"]],
      Summary: [["metric", "value"], ["total", "99"]],
    });
    await page.locator('[data-ui-component="file-drop-zone"] input[type="file"]').setInputFiles({
      name: "multi.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: multiXlsx,
    });
    await page.waitForFunction(() => document.querySelector('[data-testid="data-converter-input"]')?.value.includes("Alpha"));
    await page.getByRole("button", { name: "Summary", exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="data-converter-input"]')?.value.includes("total"));

    // Large CSV preview & conversion must run via worker without rendering >100 preview rows.
    const largeCsv = ["id,name,city,score,note"].concat(
      Array.from({ length: 20_000 }, (_, i) => `${i + 1},User${i},Seoul,${i % 100},row-${i}`),
    ).join("\n");
    await page.locator('[data-ui-component="file-drop-zone"] input[type="file"]').setInputFiles({
      name: "large-20k.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(largeCsv, "utf8"),
    });
    await page.waitForFunction(() => document.body.innerText.includes("100행 표시 / 전체 20,000행"));
    const previewRowCount = await page.locator('[data-tool-page="data-converter"] tbody tr').count();
    assert.equal(previewRowCount, 100);
    await page.getByRole("button", { name: "표 데이터 변환", exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="data-converter-output"]')?.value.includes('"User19999"'));

    // HTML colspan/rowspan + XSS script stripping.
    await page.locator('[data-testid="converter-route"] select').first().selectOption("html");
    await targetSelect.selectOption("json");
    await inputArea.fill('<table><tr><th colspan="2">Group</th></tr><tr><td rowspan="2">A<script>window.__xss=1</script></td><td>1</td></tr><tr><td>2</td></tr></table>');
    await page.getByRole("button", { name: "표 데이터 변환", exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="data-converter-output"]')?.value.includes('"Group"'));
    assert.equal(await page.evaluate(() => window.__xss || 0), 0);
    const parsedHtmlJson = JSON.parse(await page.locator('[data-testid="data-converter-output"]').inputValue());
    assert.equal(parsedHtmlJson.length, 2);
    assert.equal(parsedHtmlJson[0].Group, "1");
    assert.equal(parsedHtmlJson[1].Group, "2");

    // Handoff to text-formatter (JSON).
    await page.getByRole("button", { name: "코드 포맷터로 보내기" }).click();
    await waitForPath(page, "/ko/tools/text-formatter");
    await page.waitForFunction(() => document.querySelector('[data-testid="formatter-input"]')?.value.includes('"Group"'));
    await page.close();
  }

  // 2. text-formatter E2E: YAML, JSON key sort/escape/unescape, JsonTreeView keyboard + JSONPath copy, error jump, bidirectional handoff.
  {
    const page = await newPage();
    await page.goto(`${koBase}/tools/text-formatter`, { waitUntil: "networkidle" });
    await page.waitForSelector('[data-testid="formatter-input"]');

    // Native Ctrl+Z preserved.
    const fmtInput = page.locator('[data-testid="formatter-input"]');
    await fmtInput.click();
    await page.keyboard.insertText('{"b":1');
    await page.keyboard.insertText(',"a":2}');
    await page.keyboard.press("Control+z");
    assert.equal(await fmtInput.inputValue(), '{"b":1');

    // JSON sort keys + escape + unescape + JSON Tree keyboard + JSONPath copy.
    await fmtInput.fill('{"z":1,"a":{"nested":true},"m":[10,20]}');
    await page.getByRole("button", { name: "JSON 키 알파벳 정렬" }).click();
    await page.waitForFunction(() => {
      const val = document.querySelector('[data-testid="formatter-output"]')?.value || "";
      return val.indexOf('"a"') < val.indexOf('"m"') && val.indexOf('"m"') < val.indexOf('"z"');
    });
    if (captureDir) await page.screenshot({ path: path.join(captureDir, "text-formatter-json-tree-ko.png"), fullPage: true });

    const treeItems = page.locator('[role="tree"] [role="treeitem"]');
    await treeItems.first().focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    const copiedPath = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(copiedPath, "$.a.nested");

    await page.getByRole("button", { name: "문자열 이스케이프" }).click();
    assert.match(await fmtInput.inputValue(), /^"/);
    await page.getByRole("button", { name: "이스케이프 해제" }).click();
    assert.match(await fmtInput.inputValue(), /^\{/);

    // Syntax error line/col badge + jump to error.
    await fmtInput.fill('{\n  "ok": 1,\n  "bad": \n}');
    await page.getByRole("button", { name: "들여쓰기 정돈", exact: true }).click();
    await page.locator('[role="alert"]').getByText(/Line \d+, Column \d+/).waitFor();
    await page.getByRole("button", { name: "오류 위치로 이동" }).click();
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-testid")), "formatter-input");

    // Large 362KB (5,000 objects) JSON must keep initial treeitem count < 300 and allow lazy open + load more.
    const largeJson = JSON.stringify(
      Array.from({ length: 5_000 }, (_, i) => ({
        id: i,
        name: `item-${i}`,
        status: i % 2 === 0 ? "active" : "idle",
        amount: i * 10,
        note: "alpha-beta-gamma",
      })),
    );
    assert.ok(largeJson.length > 350_000, `expected >350KB JSON, got ${largeJson.length}`);
    await page.evaluate((text) => {
      const el = document.querySelector('[data-testid="formatter-input"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
      setter.call(el, text);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }, largeJson);
    await page.locator('[data-testid="json-tree-deferred"]').waitFor();
    const deferredTreeItems = await page.locator('[role="tree"] [role="treeitem"]').count();
    assert.ok(deferredTreeItems < 300, `expected <300 initial treeitems on 362KB JSON, got ${deferredTreeItems}`);
    await page.locator('[data-testid="open-json-tree"]').click();
    await page.locator('[role="tree"] [role="treeitem"]').first().waitFor();
    const openedTreeItems = await page.locator('[role="tree"] [role="treeitem"]').count();
    assert.ok(openedTreeItems > 0 && openedTreeItems < 300, `expected 1..299 treeitems after opening tree, got ${openedTreeItems}`);
    await page.locator('[data-testid="json-tree-load-more"]').click();
    const afterLoadMoreItems = await page.locator('[role="tree"] [role="treeitem"]').count();
    assert.equal(afterLoadMoreItems, openedTreeItems + 100);

    // YAML mode via button/keyboard + multi-doc + comment warning + sample + format + .yaml save.
    await page.getByRole("button", { name: "YAML", exact: true }).click();
    await fmtInput.fill("# k8s manifest\napiVersion: v1\nkind: Service\n---\napiVersion: apps/v1\nkind: Deployment\n");
    await page.getByRole("button", { name: "들여쓰기 정돈", exact: true }).click();
    await page.locator('[data-testid="formatter-warning"]').waitFor();
    const multiDocOut = await page.locator('[data-testid="formatter-output"]').inputValue();
    assert.match(multiDocOut, /kind: Service/);
    assert.match(multiDocOut, /\n---\n/);
    assert.match(multiDocOut, /kind: Deployment/);
    await page.getByRole("button", { name: "샘플 불러오기" }).click();
    await page.getByRole("button", { name: "들여쓰기 정돈", exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="formatter-output"]')?.value.includes("name: Worklazy"));
    const yamlBytes = await saveDownload(page, () => page.getByRole("button", { name: ".yaml 파일 저장" }).click(), "worklazy.yaml");
    assert.match(yamlBytes.toString("utf8"), /name: Worklazy/);

    // Handoff to text-compare (right slot!).
    await page.getByRole("button", { name: "텍스트 비교(우측)로 보내기" }).click();
    await waitForPath(page, "/ko/tools/text-compare");
    await page.waitForFunction(() => document.querySelector('[data-testid="text-compare-right"]')?.value.includes("name: Worklazy"));
    assert.equal(await page.locator('[data-testid="text-compare-left"]').inputValue(), "");
    await page.close();
  }

  // 3. text-compare E2E: CP949 fallback + badge, direct drop, sample compare, regex presets + invalid regex alert, native Ctrl+Z.
  {
    const page = await newPage();
    await page.goto(`${koBase}/tools/text-compare`, { waitUntil: "networkidle" });
    await page.waitForSelector('[data-testid="text-compare-left"]');

    // Native Ctrl+Z typing undo preserved!
    const leftArea = page.locator('[data-testid="text-compare-left"]');
    await leftArea.click();
    await page.keyboard.insertText("첫 줄 ");
    await page.keyboard.insertText("오타");
    assert.equal(await leftArea.inputValue(), "첫 줄 오타");
    await page.keyboard.press("Control+z");
    assert.equal(await leftArea.inputValue(), "첫 줄 ");

    // CP949 file upload via direct drop on left panel + actual CP949 save + unrepresentable emoji rejection!
    const cp949Bytes = [0xc7, 0xd1, 0xb1, 0xdb, 0x20, 0x94, 0xee]; // "한글 뷁"
    await page.evaluate((bytes) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(bytes)], "legacy-cp949.txt", { type: "text/plain" }));
      const zone = document.querySelector('[data-testid="text-compare-left"]').closest('[data-drag-over]');
      zone.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
    }, cp949Bytes);
    await page.waitForFunction(() => document.querySelector('[data-testid="text-compare-left"]')?.value === "한글 뷁");
    await page.locator('[data-drag-over] strong', { hasText: "CP949 / EUC-KR" }).waitFor();
    const savedCp949 = await saveDownload(page, () => page.getByRole("button", { name: "TXT 저장" }).first().click(), "comparison-left.txt");
    assert.deepEqual([...savedCp949], cp949Bytes);

    // Adding an emoji and saving in CP949 must show an alert advising UTF-8 instead of silently saving UTF-8.
    await leftArea.fill("한글 뷁 😀");
    await page.getByRole("button", { name: "TXT 저장" }).first().click();
    await page.locator('[role="alert"]', { hasText: "UTF-8" }).waitFor();

    // Reset -> Sample compare -> Presets (timestamps + UUID/hash) turn timestamp/UUID-only diffs into ignored!
    await page.locator('[data-testid="text-compare-reset"]').click();
    await page.getByRole("button", { name: "샘플 비교 체험하기" }).click();
    await page.waitForSelector('[data-testid="text-compare-summary"]');
    const beforeSummary = await page.locator('[data-testid="text-compare-summary"]').innerText();
    assert.match(beforeSummary, /수정 4/);
    await page.getByRole("button", { name: "타임스탬프 무시" }).click();
    await page.getByRole("button", { name: "UUID/해시 무시" }).click();
    await page.locator('[data-testid="text-compare-run"]').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="text-compare-summary"]')?.textContent?.includes("수정 2"));
    if (captureDir) await page.screenshot({ path: path.join(captureDir, "text-compare-presets-ko.png"), fullPage: true });

    // Invalid regex live alert.
    const ignoreBox = page.locator('[data-tool-page="text-compare"] textarea').nth(2);
    await ignoreBox.fill("(a+)+");
    await page.locator('[role="alert"]', { hasText: "무시 정규식" }).waitFor();
    await page.close();
  }

  // 4. folder-compare E2E: ZIP dropzone cards, summary dashboard filter + keyboard, size delta, SelectedPanel auto-detect, Manifest CSV/XLSX + Delta ZIP.
  {
    const page = await newPage();
    await page.goto(`${koBase}/tools/folder-compare`, { waitUntil: "networkidle" });
    await page.waitForSelector('[data-tool-page="folder-compare"]');

    const [hwpxBefore, hwpxAfter] = await makeHwpxBuffers();
    const leftZip = await makeZipBuffer({
      "same.txt": "unchanged",
      "changed.txt": "old content",
      "removed.txt": "only in left",
      "sheet.xlsx": await makeXlsxBuffer({ Sheet1: [["column", "value"], ["alpha", "old-cell"]] }),
      "photo.png": makePngBuffer([220, 40, 40]),
      "doc.pdf": await makePdfBuffer("Old PDF content"),
      "report.docx": makeDocxBuffer("Old report text"),
      "notice.hwpx": hwpxBefore,
    });
    const rightZip = await makeZipBuffer({
      "same.txt": "unchanged",
      "changed.txt": "new longer content",
      "added.txt": "only in right",
      "sheet.xlsx": await makeXlsxBuffer({ Sheet1: [["column", "value"], ["alpha", "new-cell"]] }),
      "photo.png": makePngBuffer([40, 40, 220]),
      "doc.pdf": await makePdfBuffer("New PDF content"),
      "report.docx": makeDocxBuffer("New report text"),
      "notice.hwpx": hwpxAfter,
    });

    // Direct ZIP drop onto left & right cards.
    for (const [index, name, buf] of [[0, "before.zip", leftZip], [1, "after.zip", rightZip]]) {
      await page.evaluate(({ index, name, bytes }) => {
        const dt = new DataTransfer();
        dt.items.add(new File([new Uint8Array(bytes)], name, { type: "application/zip" }));
        const zones = document.querySelectorAll('[data-tool-page="folder-compare"] [data-drag-over]');
        zones[index].dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
      }, { index, name, bytes: [...buf] });
    }
    await page.getByRole("button", { name: "비교", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "비교 완료" }).waitFor();
    if (captureDir) await page.screenshot({ path: path.join(captureDir, "folder-compare-dashboard-ko.png"), fullPage: true });

    // Summary dashboard filter cards & keyboard ArrowRight.
    const allCard = page.getByRole("button", { name: /전체/ });
    await allCard.focus();
    await page.keyboard.press("ArrowRight");
    const diffCard = page.getByRole("button", { name: /변경됨/ });
    assert.equal(await diffCard.getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator('[data-testid="folder-tree"] summary').filter({ hasText: "same.txt" }).count(), 0);
    assert.equal(await page.locator('[data-testid="folder-tree"] summary').filter({ hasText: "changed.txt" }).count(), 1);
    await allCard.click();

    // Auto-select DeepKind for extensions in SelectedPanel.
    for (const [fileName, expectedKind] of [
      ["sheet.xlsx", "excel"],
      ["photo.png", "image"],
      ["doc.pdf", "pdf"],
      ["report.docx", "word"],
      ["notice.hwpx", "hwp"],
    ]) {
      const summary = page.locator('[data-testid="folder-tree"] summary').filter({ hasText: fileName });
      await summary.click();
      await summary.locator("..").getByRole("button", { name: "이 쌍 자세히 보기" }).click();
      const select = page.getByRole("combobox", { name: "비교 도구" });
      assert.equal(await select.inputValue(), expectedKind, `${fileName} should auto-select ${expectedKind}`);
      if (fileName === "sheet.xlsx" || fileName === "photo.png") {
        if (fileName === "sheet.xlsx") {
          await page.getByRole("button", { name: "시트 조사", exact: true }).click();
          const sheetSelects = page.getByRole("combobox", { name: /시트$/ });
          await sheetSelects.first().selectOption("Sheet1");
          await sheetSelects.nth(1).selectOption("Sheet1");
        }
        await page.getByRole("button", { name: "선택한 쌍 비교", exact: true }).click();
        if (fileName === "sheet.xlsx") {
          const table = page.locator("table", { hasText: "old-cell" });
          await table.waitFor();
          assert.ok((await table.locator("td", { hasText: "new-cell" }).count()) > 0, "real XLSX cell diff must render");
        } else {
          await page.locator('[data-testid="folder-deep-image"]').waitFor();
          assert.match(await page.getByText(/변경 픽셀:/).innerText(), /변경 픽셀: [1-9][\d,]*/, "real PNG pixel diff must be non-zero");
        }
      }
    }

    // Exports: Manifest CSV, Manifest XLSX, Delta ZIP.
    const csvBuf = await saveDownload(page, () => page.getByRole("button", { name: "명세서 CSV" }).click(), "worklazy-folder-manifest.csv");
    assert.ok(csvBuf.toString("utf8").startsWith("\uFEFF"));
    assert.match(csvBuf.toString("utf8"), /changed\.txt/);

    const xlsxBuf = await saveDownload(page, () => page.getByRole("button", { name: "명세서 XLSX" }).click(), "worklazy-folder-manifest.xlsx");
    assert.equal(xlsxBuf[0], 0x50);
    assert.equal(xlsxBuf[1], 0x4b);

    const deltaBuf = await saveDownload(page, () => page.getByRole("button", { name: /변경·추가 파일 ZIP 다운로드/ }).click(), "worklazy-folder-delta.zip");
    const reader = new ZipReader(new BlobReader(new Blob([deltaBuf])), { useWebWorkers: false });
    const deltaNames = (await reader.getEntries()).map((e) => e.filename).sort();
    await reader.close();
    assert.ok(deltaNames.includes("changed.txt"));
    assert.ok(deltaNames.includes("added.txt"));
    assert.ok(!deltaNames.includes("same.txt"), "Delta ZIP must exclude equal files");
    assert.ok(!deltaNames.includes("removed.txt"), "Delta ZIP must exclude left-only files");
    await page.close();
  }

  // 5. Responsive overflow (320, 390, 1280) x (ko, en) x (light, dark) + zero Korean on /en/ routes.
  for (const tool of ["data-converter", "text-formatter", "text-compare", "folder-compare"]) {
    for (const [lang, width, dark] of [
      ["ko", 320, false],
      ["ko", 390, true],
      ["en", 320, true],
      ["en", 1280, false],
    ]) {
      const ctx = await browser.newContext({ viewport: { width, height: 900 } });
      await ctx.addInitScript(({ lang, dark }) => {
        localStorage.setItem("worklazy_privacy_consent_v2", "denied");
        localStorage.setItem("worklazy_lang", lang);
        localStorage.setItem("worklazy-theme", dark ? "dark-mint" : "light");
      }, { lang, dark });
      await ctx.route("**/*", async (route) => {
        const parsed = new URL(route.request().url());
        if (["blob:", "data:", "about:"].includes(parsed.protocol) || parsed.origin === localOrigin) await route.continue();
        else { externalRequests.push(route.request().url()); await route.abort("blockedbyclient"); }
      });
      const page = await ctx.newPage();
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(`${baseUrl}/${lang}/tools/${tool}`, { waitUntil: "networkidle" });
      await page.waitForSelector(`[data-tool-page="${tool}"]`);
      const metrics = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        korean: document.body.innerText.match(/[가-힣]+/g) || [],
      }));
      assert.ok(metrics.scrollWidth <= metrics.innerWidth + 1, `${tool} ${lang} ${width}px dark=${dark} overflow: ${metrics.scrollWidth} > ${metrics.innerWidth}`);
      if (lang === "en") assert.deepEqual(metrics.korean, [], `${tool} /en/ leaked Korean: ${metrics.korean.join(", ")}`);
      if (captureDir && ((lang === "ko" && width === 390 && dark) || (lang === "en" && width === 1280 && !dark))) {
        await page.screenshot({ path: path.join(captureDir, `${tool}-${lang}-${width}-${dark ? "dark" : "light"}.png`), fullPage: true });
      }
      await ctx.close();
    }
  }

  assert.deepEqual(errors, [], `page errors: ${errors.join(" | ")}`);
  assert.deepEqual(externalRequests, [], `external requests: ${externalRequests.join(", ")}`);
  console.log("W2 data-compare UX E2E passed: data-converter, text-formatter, text-compare, folder-compare (TSV/XLSX/HTML/YAML/JSONPath/CP949/regex/presets/dashboard/Delta ZIP/handoff/Ctrl+Z/320-1280px ko+en light+dark); pageerror=0, externalRequests=0.");
} finally {
  await browser?.close();
  if (server) await stopOwnedPreview(server);
  fs.rmSync(tempDir, { recursive: true, force: true });
}
