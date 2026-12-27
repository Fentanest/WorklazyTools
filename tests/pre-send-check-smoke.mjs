import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { DOMParser } from "@xmldom/xmldom";
import JSZip from "jszip";
import { chromium } from "playwright";
import * as XLSX from "xlsx";
import { startRecoveryServer } from "./recovery-server.mjs";
import { createTempOutputDir } from "./helpers/temp-output.mjs";

const outputDir = createTempOutputDir({ envVar: "PRE_SEND_OUTPUT", prefix: "worklazy-pre-send-check-" });
const output = outputDir.path;
const fixturesDir = fileURLToPath(new URL("./fixtures/document-converters/", import.meta.url));
const server = await startRecoveryServer({ root: process.env.PRE_SEND_DIST || "dist", port: 0 });
const browser = await chromium.launch({
  executablePath: process.env.CHROME_EXECUTABLE || "/usr/bin/google-chrome",
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
const sessions = [];

const HANGUL_RE = /[\uAC00-\uD7A3\u3131-\u314E]/gu;
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

function cardByRule(page, ruleId) {
  return page.locator("article").filter({ has: page.locator("span", { hasText: new RegExp(`^${ruleId}$`, "u") }) }).first();
}

function cardBySeverity(page, severityText) {
  return page.locator("article").filter({ has: page.locator("span", { hasText: new RegExp(`^${severityText}$`, "u") }) }).first();
}

function assertClean(session) {
  assert.deepEqual(session.external, []);
  assert.deepEqual(session.errors, []);
  assert.deepEqual(session.consoleErrors, []);
}

async function openTool(language) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 940 },
    serviceWorkers: "block",
    reducedMotion: "reduce",
    acceptDownloads: true,
  });
  try {
    const external = [];
    const errors = [];
    const consoleErrors = [];
    const origin = new URL(server.url).origin;
    await context.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.protocol === "blob:" || url.protocol === "data:" || url.origin === origin) return route.continue();
      external.push({ url: route.request().url(), method: route.request().method() });
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    await page.goto(`${server.url}/${language}/tools/pre-send-check/`, { waitUntil: "networkidle" });
    await page.locator('[data-tool-page="pre-send-check"]').waitFor();
    const session = { context, page, external, errors, consoleErrors };
    sessions.push(session);
    return session;
  } catch (error) {
    await context.close();
    throw error;
  }
}

async function withTool(language, run) {
  const session = await openTool(language);
  try {
    await run(session);
  } catch (error) {
    await session.page.screenshot({ path: path.join(output, `failure-${Date.now()}.png`), fullPage: true }).catch(() => {});
    throw error;
  } finally {
    await session.context.close();
  }
}

async function uploadMain(page, file) {
  await page.locator('input[type="file"][accept*=".hwpx"]').first().setInputFiles(file);
}

async function loadSampleAndWait(page, buttonName) {
  await page.getByRole("button", { name: buttonName, exact: true }).click();
  await page.getByTestId("post-action-retention-bar").waitFor();
}

async function buildSyntheticDocx() {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
    + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
    + '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>'
    + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
    + "</Types>",
  );
  zip.file(
    "_rels/.rels",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
    + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
    + "</Relationships>",
  );
  zip.file(
    "word/document.xml",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
    + ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
    + "<w:body>"
    + "<w:p><w:r><w:t>일정: 2026년 3월 5일 (화요일)</w:t></w:r></w:p>"
    + '<w:p><w:del w:id="1" w:author="작성자이예시" w:date="2026-03-05T09:05:00Z"><w:r><w:delText>지난 초안 삭제 원문</w:delText></w:r></w:del></w:p>'
    + '<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>검토 의견 문단입니다.</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>'
    + "<w:sectPr/>"
    + "</w:body>"
    + "</w:document>",
  );
  zip.file(
    "word/_rels/document.xml.rels",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
    + '<Relationship Id="rIdComments" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>'
    + "</Relationships>",
  );
  zip.file(
    "word/styles.xml",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
    + "</w:styles>",
  );
  zip.file(
    "word/comments.xml",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + '<w:comment w:id="0" w:author="작성자이예시" w:date="2026-03-05T09:30:00Z" w:initials="AS">'
    + "<w:p><w:r><w:t>남아 있는 검토 메모</w:t></w:r></w:p>"
    + "</w:comment>"
    + "</w:comments>",
  );
  zip.file(
    "docProps/core.xml",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"'
    + ' xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/">'
    + "<cp:lastModifiedBy>작성자이예시</cp:lastModifiedBy>"
    + "<dc:creator>작성자이예시</dc:creator>"
    + "</cp:coreProperties>",
  );
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 6 } });
}

try {
  await test("HWPX sample: gate rules, resolution controls, patch download and automatic recheck", () => withTool("ko", async ({ page, ...session }) => {
    await loadSampleAndWait(page, "견본 문서로 해 보기");

    const gateProgress = page.getByRole("progressbar", { name: /처리한 항목/u });
    assert.ok(await page.getByText(/수정 필수 [1-9]\d*\/\d+/u).count() > 0);
    assert.equal(await page.getByText("점검한 항목 기준으로 발송 준비가 끝났습니다.", { exact: true }).count(), 0);
    assert.notEqual(await gateProgress.getAttribute("aria-valuenow"), "100");

    const criticalCard = cardBySeverity(page, "수정 필수");
    await criticalCard.waitFor();
    assert.equal(await criticalCard.getByRole("button", { name: "확인 완료", exact: true }).count(), 0);
    assert.ok(await criticalCard.getByRole("button", { name: "의도된 인용(무시)", exact: true }).count() > 0);

    const warningCard = cardBySeverity(page, "확인 필요");
    await warningCard.waitFor();
    assert.ok(await warningCard.getByRole("button", { name: "확인 완료", exact: true }).count() > 0);
    await warningCard.getByRole("button", { name: "확인 완료", exact: true }).click();
    await warningCard.locator("span", { hasText: /^확인 완료$/u }).waitFor();
    assert.equal(await warningCard.getByRole("button", { name: "확인 완료", exact: true }).count(), 0);
    assert.ok(await warningCard.getByRole("button", { name: "되돌리기", exact: true }).count() > 0);

    await page.getByRole("button", { name: /선택한 항목 고치기/u }).click();
    await page.locator('[data-slot="sheet-title"]').filter({ hasText: "패치·파일 속성 정리" }).waitFor();
    const applyButton = page.getByRole("button", { name: "패치 적용 및 검증", exact: true });
    await applyButton.waitFor();
    assert.equal(await applyButton.isDisabled(), false);

    const downloadPromise = page.waitForEvent("download");
    await applyButton.click();
    const download = await downloadPromise;
    assert.match(download.suggestedFilename(), /_점검본\.hwpx$/u);
    const downloaded = await fs.readFile(await download.path());
    const zip = await JSZip.loadAsync(downloaded);
    const mimetype = zip.file("mimetype");
    assert.ok(mimetype);
    assert.ok((await mimetype.async("string")).length > 0);

    await page.getByText("발송전점검-견본_점검본.hwpx", { exact: true }).waitFor();
    await page.getByText("한글·워드에서 한 번 열어 쪽 배치를 확인하세요", { exact: true }).waitFor();
    await gateProgress.waitFor();
    assert.ok(await page.locator("article").count() > 0);
    assert.ok(await page.getByText(/수정 필수 \d+\/\d+/u).count() > 0);

    assertClean(session);
  }));

  await test("DOCX synthetic: tracked deletion, comment, weekday mismatch findings and patched download", () => withTool("ko", async ({ page, ...session }) => {
    const docx = await buildSyntheticDocx();
    await uploadMain(page, {
      name: "합성-점검.docx",
      mimeType: DOCX_MIME,
      buffer: Buffer.from(docx),
    });
    await page.getByTestId("post-action-retention-bar").waitFor();

    const h1 = cardByRule(page, "H1");
    await h1.waitFor();
    assert.ok((await h1.innerText()).includes("지난 초안 삭제 원문"));
    const h2 = cardByRule(page, "H2");
    await h2.waitFor();
    assert.ok((await h2.innerText()).includes("남아 있는 검토 메모"));
    const d2 = cardByRule(page, "D2");
    await d2.waitFor();
    assert.ok((await d2.innerText()).includes("2026년 3월 5일"));
    await d2.getByRole("button", { name: "제안 요일 적용", exact: true }).click();
    assert.equal(await d2.getByLabel("치환할 문구", { exact: true }).inputValue(), "목요일");

    await page.getByRole("button", { name: /선택한 항목 고치기/u }).click();
    await page.locator('[data-slot="sheet-title"]').filter({ hasText: "패치·파일 속성 정리" }).waitFor();
    const applyButton = page.getByRole("button", { name: "패치 적용 및 검증", exact: true });
    await applyButton.waitFor();
    assert.equal(await applyButton.isDisabled(), false);

    const downloadPromise = page.waitForEvent("download");
    await applyButton.click();
    const download = await downloadPromise;
    assert.match(download.suggestedFilename(), /_점검본\.docx$/u);
    const patched = await fs.readFile(await download.path());
    const zip = await JSZip.loadAsync(patched);
    const documentXmlFile = zip.file("word/document.xml");
    assert.ok(documentXmlFile);
    const documentXml = await documentXmlFile.async("string");
    const xmlErrors = [];
    const parsed = new DOMParser({
      onError: (level, message) => { xmlErrors.push(`${level}: ${message}`); },
    }).parseFromString(documentXml, "application/xml");
    assert.deepEqual(xmlErrors, []);
    assert.equal(parsed.documentElement?.nodeName, "w:document");
    assert.ok(documentXml.includes("목요일"));
    assert.ok(!documentXml.includes("화요일"));

    await page.getByText("합성-점검_점검본.docx", { exact: true }).waitFor();
    await page.getByText("한글·워드에서 한 번 열어 쪽 배치를 확인하세요", { exact: true }).waitFor();
    await d2.waitFor({ state: "detached" });
    assert.ok(await cardByRule(page, "H1").count() > 0);
    assert.ok(await cardByRule(page, "H2").count() > 0);

    assertClean(session);
  }));

  await test("HWP and DOC fixtures: inspection, uninspected items and editor handoff", () => withTool("ko", async ({ page, ...session }) => {
    await uploadMain(page, path.join(fixturesDir, "sample.hwp"));
    await page.getByTestId("post-action-retention-bar").waitFor();
    await page.getByText("sample.hwp", { exact: true }).waitFor();
    assert.equal(await page.getByRole("alert").count(), 0);
    assert.ok(await page.getByText("이 형식은 자동으로 고칠 수 없습니다", { exact: true }).count() > 0);
    assert.ok(await page.getByRole("button", { name: "한글 편집기에서 열기", exact: true }).count() > 0);
    assert.equal(await page.getByRole("button", { name: /선택한 항목 고치기/u }).count(), 0);
    await page.getByRole("button", { name: "이 형식에서 점검하지 못한 항목", exact: true }).click();
    await page.getByText("점검하지 못한 항목", { exact: true }).waitFor();
    assert.ok(await page.getByText("변경 추적의 삭제 원문은 HWP 형식에서 읽지 않습니다.", { exact: true }).count() > 0);

    await page.goto(`${server.url}/ko/tools/pre-send-check/`, { waitUntil: "networkidle" });
    await page.locator('[data-tool-page="pre-send-check"]').waitFor();
    await uploadMain(page, path.join(fixturesDir, "sample.doc"));
    await page.getByTestId("post-action-retention-bar").waitFor();
    await page.getByText("sample.doc", { exact: true }).waitFor();
    assert.equal(await page.getByRole("alert").count(), 0);
    assert.ok(await page.getByText("이 형식은 자동으로 고칠 수 없습니다", { exact: true }).count() > 0);
    assert.ok(await page.getByRole("button", { name: "오피스 편집기에서 열기", exact: true }).count() > 0);
    assert.equal(await page.getByRole("button", { name: /선택한 항목 고치기/u }).count(), 0);
    await page.getByRole("button", { name: "이 형식에서 점검하지 못한 항목", exact: true }).click();
    await page.getByText("점검하지 못한 항목", { exact: true }).waitFor();
    assert.ok(await page.getByText("변경 추적 정보는 DOC 형식에서 점검하지 않습니다.", { exact: true }).count() > 0);
    assert.ok(await page.getByText("내장 이미지의 EXIF 정보는 DOC 형식에서 점검하지 않습니다.", { exact: true }).count() > 0);

    assertClean(session);
  }));

  await test("Excel report masking and .ics reminder export", () => withTool("ko", async ({ page, ...session }) => {
    await loadSampleAndWait(page, "견본 문서로 해 보기");

    const maskSwitch = page.getByRole("switch", { name: "내용 가리기", exact: true });
    assert.equal(await maskSwitch.getAttribute("aria-checked"), "false");
    await maskSwitch.click();
    assert.equal(await maskSwitch.getAttribute("aria-checked"), "true");

    const xlsxDownloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Excel로 저장", exact: true }).click();
    const xlsxDownload = await xlsxDownloadPromise;
    assert.match(xlsxDownload.suggestedFilename(), /\.xlsx$/u);
    const workbook = XLSX.read(await fs.readFile(await xlsxDownload.path()));
    assert.equal(workbook.SheetNames.length, 2);
    assert.deepEqual(workbook.SheetNames, ["요약", "상세"]);
    const detailRows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[1]], { header: 1 });
    assert.ok(detailRows.some(row => row.includes("[가려짐]")));
    const allText = workbook.SheetNames
      .flatMap(name => XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1 }))
      .flat()
      .map(value => String(value ?? ""))
      .join("\n");
    for (const sensitive of ["삭제 문구", "박이전", "김가상", "초안 메모"]) {
      assert.ok(!allText.includes(sensitive), `masked report exposed ${sensitive}`);
    }

    const retentionBar = page.getByTestId("post-action-retention-bar");
    await retentionBar.getByRole("button", { name: "정기 점검 알림 (.ics)", exact: true }).click();
    const icsDownloadPromise = page.waitForEvent("download");
    await retentionBar.getByRole("button", { name: ".ics 내려받기", exact: true }).click();
    const icsDownload = await icsDownloadPromise;
    assert.equal(icsDownload.suggestedFilename(), "worklazy-reminder.ics");
    const ics = await fs.readFile(await icsDownload.path(), "utf8");
    assert.ok(ics.includes("BEGIN:VCALENDAR"));
    assert.match(ics, /^RRULE:/mu);
    assert.ok(ics.includes("https://worklazy.net/ko/tools/pre-send-check/"));
    assert.ok(!ics.includes("발송전점검-견본"));
    assert.ok(!ics.includes("?"));

    assertClean(session);
  }));

  await test("English screen: sample loads with zero Hangul text", () => withTool("en", async ({ page, ...session }) => {
    await loadSampleAndWait(page, "Try a sample document");
    await page.locator("article").first().waitFor();
    const bodyText = await page.locator("body").innerText();
    assert.deepEqual(bodyText.match(HANGUL_RE) ?? [], []);
    assert.ok(bodyText.includes("Critical"));
    assertClean(session);
  }));

  await test("external requests and runtime errors stay at zero across flows", () => withTool("ko", async ({ page, ...session }) => {
    await loadSampleAndWait(page, "견본 문서로 해 보기");
    assertClean(session);
    assert.ok(sessions.length >= 6);
    for (const recorded of sessions) assertClean(recorded);
  }));
} finally {
  await browser.close();
  await server.close();
  await outputDir.cleanup();
}
