import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { PDFDocument } from "pdf-lib";

import { startOwnedPreview, stopOwnedPreview } from "./helpers/owned-preview.mjs";

const repositoryRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const port = Number.parseInt(process.env.W1_UX_TEST_PORT || "4282", 10);
const baseUrl = `http://127.0.0.1:${port}`;
const koBase = `${baseUrl}/ko`;
const downloadDir = fs.mkdtempSync(path.join(os.tmpdir(), "worklazy-w1-ux-"));
let server;
let browser;
let context;

const errors = [];
const externalRequests = [];

try {
  server = await startOwnedPreview({ repositoryRoot, port });
  browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  context = await browser.newContext({ viewport: { width: 1365, height: 1000 }, acceptDownloads: true });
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
    const target = path.join(downloadDir, `${Date.now()}-${expectedName}`);
    await download.saveAs(target);
    const buffer = fs.readFileSync(target);
    assert.ok(buffer.length > 0, `${expectedName} is empty`);
    return buffer;
  };

  const waitForPath = (page, pathname, search = undefined) => page.waitForFunction(({ pathname, search }) => {
    const normalized = location.pathname.replace(/\/+$/, "") || "/";
    return normalized === pathname && (search === undefined || location.search === search);
  }, { pathname, search });

  // 1. QR Studio — tabs, keyboard, structured inputs, contrast warning, transparent PNG, downloads.
  {
    const page = await newPage();
    await page.goto(`${koBase}/tools/qr-studio`, { waitUntil: "networkidle0" });
    await page.waitForSelector('[data-testid="qr-preview"][data-ready="true"]');
    const badgeStatus = () => page.$eval('[data-testid="qr-verify-badge"]', (el) => el.getAttribute("data-status"));
    assert.equal(await badgeStatus(), "verified");

    const types = ["url", "wifi", "vcard", "tel", "sms", "email", "text"];
    for (const type of types) {
      await page.click(`[data-testid="qr-type-${type}"]`);
      await page.waitForFunction((id) => document.querySelector(`[data-testid="qr-type-${id}"]`)?.getAttribute("aria-selected") === "true", type);
      assert.equal(await page.getAttribute(`[data-testid="qr-type-${type}"]`, "aria-selected"), "true");
    }
    await page.click('[data-testid="qr-type-url"]');
    await page.focus('[data-testid="qr-type-url"]');
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(() => document.querySelector('[data-testid="qr-type-wifi"]')?.getAttribute("aria-selected") === "true");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "qr-type-tab-wifi");
    await page.keyboard.press("ArrowLeft");
    await page.waitForFunction(() => document.querySelector('[data-testid="qr-type-url"]')?.getAttribute("aria-selected") === "true");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "qr-type-tab-url");
    await page.keyboard.press("End");
    await page.waitForFunction(() => document.querySelector('[data-testid="qr-type-text"]')?.getAttribute("aria-selected") === "true");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "qr-type-tab-text");
    await page.keyboard.press("Home");
    await page.waitForFunction(() => document.querySelector('[data-testid="qr-type-url"]')?.getAttribute("aria-selected") === "true");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "qr-type-tab-url");

    await page.click('[data-testid="qr-type-wifi"]');
    await page.locator("#qr-type-panel label").filter({ hasText: "Wi-Fi 이름(SSID)" }).locator("input").fill("Shop_WiFi");
    await page.locator("#qr-type-panel label").filter({ hasText: "비밀번호" }).locator("input").fill("secret123");
    await page.locator("#qr-type-panel label").filter({ hasText: "숨김 네트워크" }).locator('input[type="checkbox"]').check();
    await page.waitForFunction(() => document.querySelector('[data-testid="qr-preview"]')?.getAttribute("data-ready") === "true");
    assert.equal(await badgeStatus(), "verified");

    await page.click('[data-testid="qr-type-vcard"]');
    await page.locator("#qr-type-panel label").filter({ hasText: "표시 이름 (필수)" }).locator("input").fill("김한글");
    await page.locator("#qr-type-panel label").filter({ hasText: "직함" }).locator("input").fill("매니저");
    await page.locator("#qr-type-panel label").filter({ hasText: "회사" }).locator("input").fill("워크레이지");
    await page.waitForFunction(() => document.querySelector('[data-testid="qr-preview"]')?.getAttribute("data-ready") === "true");
    assert.equal(await badgeStatus(), "verified");

    await page.click('[data-testid="qr-type-url"]');
    await page.locator('[data-testid="qr-content"]').fill("https://worklazy.net/ko/ux");
    await page.waitForFunction(() => document.querySelector('[data-testid="qr-preview"]')?.getAttribute("data-ready") === "true");
    const urlBefore = page.url();
    await page.evaluate(() => { window.__w1EnterMarker = 1; });
    await page.focus('[data-testid="qr-content"]');
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__w1EnterMarker === 1);
    assert.equal(page.url(), urlBefore);

    const setColor = async (index, value) => {
      await page.locator('[data-testid="qr-create-layout"] input[type="color"]').nth(index).evaluate((element, next) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(element, next);
        element.dispatchEvent(new Event("input", { bubbles: true }));
        element.dispatchEvent(new Event("change", { bubbles: true }));
      }, value);
    };
    await setColor(0, "#cccccc");
    await page.waitForFunction(() => document.querySelector('[data-testid="qr-verify-badge"]')?.getAttribute("data-status") === "warning");
    await setColor(0, "#111118");
    await page.waitForFunction(() => document.querySelector('[data-testid="qr-verify-badge"]')?.getAttribute("data-status") === "verified");

    const transparent = page.locator("label").filter({ hasText: "투명 배경 PNG" }).locator('input[type="checkbox"]');
    await transparent.check();
    assert.equal(await transparent.isChecked(), true);
    await page.waitForFunction(() => document.querySelector('[data-testid="qr-preview"]')?.getAttribute("data-ready") === "true");
    const previewBackground = await page.$eval('[data-testid="qr-preview"]', (el) => el.style.backgroundImage);
    assert.match(previewBackground, /linear-gradient/u);

    const pngButton = page.getByRole("button", { name: /PNG 다운로드/ });
    await pngButton.focus();
    const pngViaEnter = await saveDownload(page, () => page.keyboard.press("Enter"), "worklazy-qr.png");
    assert.deepEqual([...pngViaEnter.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    const svgButton = page.getByRole("button", { name: /SVG 다운로드/ });
    await svgButton.focus();
    const svg = await saveDownload(page, () => page.keyboard.press("Enter"), "worklazy-qr.svg");
    assert.match(svg.toString("utf8"), /<svg/u);
    const cardPng = await saveDownload(page, () => page.getByRole("button", { name: /안내 카드 PNG/ }).click(), "worklazy-qr-card.png");
    assert.deepEqual([...cardPng.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await page.waitForFunction(() => Array.from(document.querySelectorAll("button")).some((el) => el.textContent?.includes("인쇄용 A4 PDF") && !el.disabled));
    const cardPdf = await saveDownload(page, () => page.getByRole("button", { name: /인쇄용 A4 PDF/ }).click(), "worklazy-qr-card.pdf");
    assert.equal(cardPdf.subarray(0, 5).toString("latin1"), "%PDF-");
    await page.close();
  }

  // Metric helper for text-tools live metrics.
  const metricValues = (page) => page.$eval('[data-testid="text-metrics-bar"]', (root) => {
    const result = {};
    for (const card of root.querySelectorAll("div.rounded-xl")) {
      const label = card.querySelector("span")?.textContent?.trim();
      const value = card.querySelector("strong")?.textContent?.trim();
      if (label && value !== undefined) result[label] = value;
    }
    return result;
  });
  const fieldInput = (page, label) => page.locator("label").filter({ has: page.locator("span", { hasText: label }) }).locator("input, textarea, select").first();

  // 2. Text tools — clean flow.
  {
    const page = await newPage();
    await page.goto(`${koBase}/tools/text-tools`, { waitUntil: "networkidle0" });
    await page.waitForSelector('[data-testid="text-tools-input"]');
    assert.equal(await page.locator('[data-testid="text-tools-send-compare"]').isDisabled(), true);

    // Regression: typing in textarea must keep native Ctrl+Z / Ctrl+Shift+Z undo/redo instead of
    // wiping all typed text.
    const textInput = page.locator('[data-testid="text-tools-input"]');
    await textInput.click();
    await page.keyboard.insertText("첫 문단을 길게 작성했습니다. ");
    await page.keyboard.press("End");
    await page.keyboard.insertText("오타");
    assert.equal(await textInput.inputValue(), "첫 문단을 길게 작성했습니다. 오타");
    await page.keyboard.press("Control+z");
    assert.equal(await textInput.inputValue(), "첫 문단을 길게 작성했습니다. ");
    await page.keyboard.press("Control+Shift+z");
    assert.equal(await textInput.inputValue(), "첫 문단을 길게 작성했습니다. 오타");

    const metricText = "가나다 abc 한글".repeat(10);
    assert.equal(metricText.length, 100);
    await page.locator('[data-testid="text-tools-input"]').fill(metricText);
    await page.waitForFunction(() => document.querySelector('[data-testid="text-metrics-bar"]')?.textContent?.includes("200"));
    let metrics = await metricValues(page);
    assert.equal(metrics["공백 포함 글자"], "100");
    assert.equal(metrics["공백 제외 글자"], "80");
    assert.equal(metrics["바이트"], "200");
    assert.equal(metrics["200자 원고지"], "0.5매");
    await page.getByRole("button", { name: /EUC-KR/ }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="text-metrics-bar"]')?.textContent?.includes("150"));
    metrics = await metricValues(page);
    assert.equal(metrics["바이트"], "150");
    await page.getByRole("button", { name: /UTF-8 \(한글 3B\)/ }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="text-metrics-bar"]')?.textContent?.includes("200"));

    await page.getByRole("button", { name: "500", exact: true }).click();
    await page.waitForSelector('[data-testid="text-goal-panel"] [role="progressbar"]');
    let goalText = await page.locator('[data-testid="text-goal-panel"]').textContent();
    assert.match(goalText || "", /100 \/ 500자 \(20%\)/u);
    assert.match(goalText || "", /400자 남음/u);
    assert.equal(await page.locator('[data-testid="text-goal-panel"] [role="progressbar"]').getAttribute("aria-valuenow"), "100");
    await page.locator('[data-testid="text-tools-input"]').fill("가".repeat(510));
    await page.waitForFunction(() => document.querySelector('[data-testid="text-goal-panel"]')?.textContent?.includes("목표 초과 10자"));
    goalText = await page.locator('[data-testid="text-goal-panel"]').textContent();
    assert.match(goalText || "", /510 \/ 500자 \(100%\)/u);
    assert.equal(await page.locator('[data-testid="text-goal-panel"] [role="progressbar"]').getAttribute("aria-valuenow"), "510");

    await page.locator('[data-testid="text-tools-input"]').fill("a  b\nc   d");
    await page.getByRole("button", { name: "다중 공백 제거" }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="text-tools-output"]')?.value === "a b\nc d");
    await page.click('[data-testid="text-tools-apply-to-input"]');
    await page.waitForFunction(() => document.querySelector('[data-testid="text-tools-input"]')?.value === "a b\nc d" && document.querySelector('[data-testid="text-tools-output"]')?.value === "");
    await page.waitForFunction(() => !document.querySelector('[data-testid="text-tools-send-compare"]')?.disabled);
    // Pipeline action Ctrl+Z / Ctrl+Shift+Z restores and reapplies the programmatic transform.
    await page.focus('[data-testid="text-tools-input"]');
    await page.keyboard.press("Control+z");
    await page.waitForFunction(() => document.querySelector('[data-testid="text-tools-input"]')?.value === "a  b\nc   d");
    await page.keyboard.press("Control+Shift+z");
    await page.waitForFunction(() => document.querySelector('[data-testid="text-tools-input"]')?.value === "a b\nc d");
    await page.getByRole("button", { name: /실행 취소/ }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="text-tools-input"]')?.value === "a  b\nc   d");
    await page.locator('[data-testid="text-tools-input"]').fill("x  y");
    await page.focus('[data-testid="text-tools-input"]');
    await page.keyboard.press("Control+Enter");
    await page.waitForFunction(() => document.querySelector('[data-testid="text-tools-output"]')?.value === "x y");

    await page.locator('[data-testid="text-tools-input"]').fill("가\n나");
    await fieldInput(page, "접두사").fill("> ");
    await fieldInput(page, "접미사").fill("!");
    await page.getByRole("switch", { name: "줄 번호 붙이기" }).click();
    await page.getByRole("button", { name: "적용", exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="text-tools-output"]')?.value === "> 1. 가!\n> 2. 나!");

    await page.locator('[data-testid="text-tools-input"]').fill("바\n가\n10\n2");
    await page.getByRole("button", { name: "줄 오름차순 정렬" }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="text-tools-output"]')?.value === "2\n10\n가\n바");
    await page.locator('[data-testid="text-tools-input"]').fill("첫째\n\n  \n둘째\n");
    await page.getByRole("button", { name: "빈 줄 제거" }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="text-tools-output"]')?.value === "첫째\n둘째");

    await page.locator('[data-testid="text-tools-input"]').fill("a1 b2");
    await fieldInput(page, "찾을 내용").fill("[unclosed");
    await fieldInput(page, "바꿀 내용").fill("#");
    await page.getByRole("switch", { name: "정규식 사용" }).click();
    await page.getByRole("button", { name: "모두 바꾸기" }).click();
    await page.waitForFunction(() => document.querySelector('[role="alert"]')?.textContent?.includes("정규식 문법이 올바르지 않습니다."));
    await fieldInput(page, "찾을 내용").fill("[0-9]");
    await page.getByRole("button", { name: "모두 바꾸기" }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="text-tools-output"]')?.value === "a# b#");
    assert.equal(await page.locator('[data-testid="text-tools-input"]').inputValue(), "a# b#");

    await page.locator('[data-testid="text-tools-input"]').fill("할리 데이비슨 바이크를 확인했습니다.");
    await page.getByRole("button", { name: /브라우저 내장 규칙 검사/ }).click();
    await page.waitForSelector('[data-testid="text-inspection-summary"]');
    assert.match((await page.locator('[data-testid="text-inspection-summary"]').textContent()) || "", /표기 점검 항목 0종/u);
    assert.equal(await page.locator('[data-testid="text-findings"] article').count(), 0);
    await page.locator('[data-testid="text-tools-input"]').fill("몇일 전 역활을 확인했습니다.");
    await page.getByRole("button", { name: /브라우저 내장 규칙 검사/ }).click();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="text-findings"] article').length === 2);
    const findingTexts = await page.locator('[data-testid="text-findings"] article').allTextContents();
    assert.ok(findingTexts.some((text) => text.includes("몇일")));
    assert.ok(findingTexts.some((text) => text.includes("역활")));
    await page.locator('[data-testid="text-findings"] article').first().getByRole("button", { name: /교정 적용/ }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="text-tools-input"]')?.value === "며칠 전 역활을 확인했습니다.");
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="text-findings"] article').length === 1);
    assert.match((await page.locator('[data-testid="text-findings"] article').first().textContent()) || "", /역활/u);
    await page.getByRole("button", { name: "모두 적용" }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="text-tools-input"]')?.value === "며칠 전 역할을 확인했습니다.");
    assert.equal(await page.locator('[data-testid="text-findings"] article').count(), 0);

    await page.locator('[data-testid="text-tools-input"]').fill("보낼   텍스트");
    await page.getByRole("button", { name: "다중 공백 제거" }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="text-tools-output"]')?.value === "보낼 텍스트");
    await page.click('[data-testid="text-tools-send-compare"]');
    await waitForPath(page, "/ko/tools/text-compare");
    await page.waitForFunction(() => document.querySelector('[data-testid="text-compare-left"]')?.value === "보낼 텍스트");
    assert.equal(await page.locator('[data-testid="text-compare-right"]').inputValue(), "");
    await page.close();
  }

  // 3. Text tools — merge flow with CP949 .txt/.md, headers, Alt+ArrowUp reorder.
  {
    const page = await newPage();
    await page.goto(`${koBase}/tools/text-tools?tab=merge`, { waitUntil: "networkidle0" });
    await page.waitForSelector('[data-testid="text-merger-editor"]');
    const cp949 = Buffer.from([0xc7, 0xd1, 0xb1, 0xdb, 0x20, 0xc6, 0xc4, 0xc0, 0xcf]);
    await page.locator('input[type="file"][multiple]').setInputFiles([
      { name: "cp949.txt", mimeType: "text/plain", buffer: cp949 },
      { name: "notes.md", mimeType: "text/markdown", buffer: Buffer.from("# 마크다운\n본문", "utf8") },
    ]);
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="text-merger-item"]').length === 3);
    const items = page.locator('[data-testid="text-merger-item"]');
    assert.equal(await items.nth(1).locator("header input").inputValue(), "cp949.txt");
    assert.equal(await items.nth(2).locator("header input").inputValue(), "notes.md");
    await items.nth(1).locator('[data-testid="text-merger-preview"]').click();
    await items.nth(2).locator('[data-testid="text-merger-preview"]').click();
    await page.waitForFunction(() => {
      const texts = Array.from(document.querySelectorAll('[data-testid="text-merger-item"] textarea'), (textarea) => textarea.value);
      return texts.includes("한글 파일") && texts.includes("# 마크다운\n본문");
    });
    const handle = items.nth(2).locator('button[draggable="true"]');
    await handle.focus();
    await page.keyboard.press("Alt+ArrowUp");
    await page.waitForFunction(() => {
      const names = Array.from(document.querySelectorAll('[data-testid="text-merger-item"] header input'), (input) => input.value);
      return names[1] === "notes.md" && names[2] === "cp949.txt";
    });
    await page.getByRole("switch", { name: "파일명 구분 제목 자동 삽입" }).click();
    await page.getByRole("button", { name: "텍스트 병합" }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="text-merger-result"]')?.value
      === "=== notes.md ===\n# 마크다운\n본문\n=== cp949.txt ===\n한글 파일");
    await page.close();
  }

  // 4. Security tools — auto regeneration, ambiguous toggle, passphrase labels, bulk copy/save.
  {
    const page = await newPage();
    await page.goto(`${koBase}/tools/security-tools`, { waitUntil: "networkidle0" });
    const passwordInput = page.locator('[data-testid="password-output"] input');
    await page.waitForFunction(() => document.querySelector('[data-testid="password-output"] input')?.value.length === 20);
    const setRange = async (value) => {
      await page.locator('input[type="range"]').evaluate((element, next) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(element, String(next));
        element.dispatchEvent(new Event("input", { bubbles: true }));
        element.dispatchEvent(new Event("change", { bubbles: true }));
      }, value);
    };
    const first20 = await passwordInput.inputValue();
    await setRange(32);
    await page.waitForFunction(() => document.querySelector('[data-testid="password-output"] input')?.value.length === 32);
    const first32 = await passwordInput.inputValue();
    assert.notEqual(first32, first20);
    assert.match((await page.locator('[data-tool-page="security-tools"]').textContent()) || "", /길이 32자/u);

    const ambiguous = page.getByRole("switch", { name: /헷갈리는 문자 제외/ });
    assert.equal(await ambiguous.getAttribute("aria-checked"), "true");
    await page.evaluate((value) => { window.__w1PrevPassword = value; }, first32);
    await ambiguous.click();
    await page.waitForFunction(() => document.querySelector('[data-testid="password-output"] input')?.value.length === 32
      && document.querySelector('[data-testid="password-output"] input')?.value !== window.__w1PrevPassword);
    assert.equal(await ambiguous.getAttribute("aria-checked"), "false");
    const afterOff = await passwordInput.inputValue();
    await ambiguous.click();
    await page.waitForFunction((previous) => document.querySelector('[data-testid="password-output"] input')?.value !== previous, afterOff);
    assert.equal(await ambiguous.getAttribute("aria-checked"), "true");
    await setRange(64);
    await page.waitForFunction(() => document.querySelector('[data-testid="password-output"] input')?.value.length === 64);
    const excludedPassword = await passwordInput.inputValue();
    assert.ok(![...excludedPassword].some((character) => "0O1lI".includes(character)), `ambiguous character in ${excludedPassword}`);
    assert.notEqual(excludedPassword, afterOff);

    await page.getByRole("button", { name: "단어 조합형(Passphrase)" }).click();
    await page.waitForSelector('[data-testid="passphrase-options"]');
    const passphrase = await passwordInput.inputValue();
    assert.equal(passphrase.split("-").length, 4);
    const separatorSelect = page.locator('[data-testid="passphrase-options"] label').filter({ hasText: "구분자" }).locator("select");
    assert.deepEqual(await separatorSelect.locator("option").allTextContents(), ["-", "_", ".", "공백"]);
    assert.ok(!(await page.locator("body").textContent()).includes("separators."));
    await separatorSelect.selectOption(" ");
    await page.waitForFunction(() => document.querySelector('[data-testid="password-output"] input')?.value.split(" ").length === 4);

    await page.getByRole("button", { name: "10개", exact: true }).click();
    await page.waitForSelector('[data-testid="security-bulk-list"]');
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="security-bulk-list"] li').length === 10);
    const entries = await page.locator('[data-testid="security-bulk-list"] li').allTextContents();
    assert.equal(entries.length, 10);
    const passwords = entries.map((entry) => entry.replace(/^\d+\.\s*/u, ""));
    assert.ok(passwords.every((entry) => entry.length > 0));
    assert.equal(await passwordInput.inputValue(), passwords[0]);

    await page.getByRole("button", { name: "전체 복사" }).click();
    await page.waitForFunction(() => document.body.textContent?.includes("10개 비밀번호를 복사했습니다."));
    const clipboard = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(clipboard, passwords.join("\n"));

    const txt = await saveDownload(page, () => page.getByRole("button", { name: "TXT 저장" }).click(), "worklazy-passwords.txt");
    assert.equal(txt.toString("utf8"), `${passwords.join("\n")}\n`);
    assert.match((await page.locator('[data-tool-page="security-tools"]').textContent()) || "", /10개 비밀번호를 TXT로 저장했습니다\./u);
    await page.close();
  }

  // 5. HomeDropzone routing to the new receivers.
  const homeWithFiles = async (files) => {
    const page = await newPage();
    await page.goto(`${koBase}/`, { waitUntil: "networkidle0" });
    await page.waitForSelector('[data-testid="home-dropzone"]');
    await page.locator('[data-testid="home-dropzone"] input[type="file"]').setInputFiles(files);
    await page.waitForSelector('[data-testid="home-dropzone"] .home-drop-group');
    return page;
  };
  {
    const page = await homeWithFiles([{ name: "single.txt", mimeType: "text/plain", buffer: Buffer.from("단건 텍스트 로드", "utf8") }]);
    await page.waitForSelector('[data-intake-kind="text"] [data-receiver="text-tools"]');
    assert.equal(await page.locator('[data-intake-kind="text"] [data-receiver="text-tools"]').isDisabled(), false);
    await page.click('[data-intake-kind="text"] [data-receiver="text-tools"]');
    await waitForPath(page, "/ko/tools/text-tools");
    await page.waitForFunction(() => document.querySelector('[data-testid="text-tools-input"]')?.value === "단건 텍스트 로드");
    await page.close();
  }
  {
    const txtFiles = [
      { name: "first.txt", mimeType: "text/plain", buffer: Buffer.from("첫 파일 내용", "utf8") },
      { name: "second.txt", mimeType: "text/plain", buffer: Buffer.from("둘째 파일 내용", "utf8") },
    ];
    const mergerPage = await homeWithFiles(txtFiles);
    await mergerPage.waitForSelector('[data-intake-kind="text"] [data-receiver="text-merger"]');
    await mergerPage.waitForSelector('[data-intake-kind="text"] [data-receiver="text-compare"]');
    await mergerPage.click('[data-intake-kind="text"] [data-receiver="text-merger"]');
    await waitForPath(mergerPage, "/ko/tools/text-tools", "?tab=merge");
    await mergerPage.waitForFunction(() => document.querySelectorAll('[data-testid="text-merger-item"]').length === 3);
    await mergerPage.locator('[data-testid="text-merger-item"]').nth(1).locator('[data-testid="text-merger-preview"]').click();
    await mergerPage.locator('[data-testid="text-merger-item"]').nth(2).locator('[data-testid="text-merger-preview"]').click();
    await mergerPage.waitForFunction(() => {
      const names = Array.from(document.querySelectorAll('[data-testid="text-merger-item"] header input'), (input) => input.value);
      const contents = Array.from(document.querySelectorAll('[data-testid="text-merger-item"] textarea'), (textarea) => textarea.value);
      return names.includes("first.txt") && names.includes("second.txt") && contents.includes("첫 파일 내용") && contents.includes("둘째 파일 내용");
    });
    await mergerPage.close();

    const comparePage = await homeWithFiles(txtFiles);
    await comparePage.click('[data-intake-kind="text"] [data-receiver="text-compare"]');
    await waitForPath(comparePage, "/ko/tools/text-compare");
    await comparePage.waitForFunction(() => document.querySelector('[data-testid="text-compare-left"]')?.value === "첫 파일 내용"
      && document.querySelector('[data-testid="text-compare-right"]')?.value === "둘째 파일 내용");
    await comparePage.close();
  }
  {
    const page = await homeWithFiles([{ name: "data.json", mimeType: "application/json", buffer: Buffer.from('{"hello":"world"}', "utf8") }]);
    await page.waitForSelector('[data-intake-kind="code"] [data-receiver="text-formatter"]');
    await page.click('[data-intake-kind="code"] [data-receiver="text-formatter"]');
    await waitForPath(page, "/ko/tools/text-formatter");
    await page.waitForFunction(() => document.querySelector('[data-testid="formatter-input"]')?.value === '{"hello":"world"}');
    assert.equal(await page.getByRole("button", { name: "JSON", exact: true }).getAttribute("aria-pressed"), "true");
    await page.close();
  }
  {
    const page = await homeWithFiles([
      { name: "left.zip", mimeType: "application/zip", buffer: Buffer.from([0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]) },
      { name: "right.zip", mimeType: "application/zip", buffer: Buffer.from([0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]) },
    ]);
    await page.waitForSelector('[data-intake-kind="archive"] [data-receiver="folder-compare"]');
    await page.click('[data-intake-kind="archive"] [data-receiver="folder-compare"]');
    await waitForPath(page, "/ko/tools/folder-compare");
    await page.waitForFunction(() => {
      const text = document.querySelector('[data-tool-page="folder-compare"]')?.textContent || "";
      return text.includes("left.zip") && text.includes("right.zip");
    });
    await page.close();
  }
  {
    const page = await homeWithFiles([{ name: "voice.mp3", mimeType: "audio/mpeg", buffer: Buffer.from("ID3fake") }]);
    await page.waitForSelector('[data-intake-kind="audio"] [data-receiver="audio-studio"]');
    assert.equal(await page.locator('[data-intake-kind="audio"] [data-receiver="audio-studio"]').isDisabled(), false);
    await page.close();
  }
  // YAML single drop routes to text-formatter (YAML mode); 2 YAML files route to text-compare.
  {
    for (const fileName of ["config.yaml", "config.yml"]) {
      const page = await homeWithFiles([{ name: fileName, mimeType: "text/yaml", buffer: Buffer.from("name: worklazy\nversion: 1\n", "utf8") }]);
      await page.waitForSelector('[data-intake-kind="code"] [data-receiver="text-formatter"]');
      await page.click('[data-intake-kind="code"] [data-receiver="text-formatter"]');
      await waitForPath(page, "/ko/tools/text-formatter");
      await page.waitForFunction(() => document.querySelector('[data-testid="formatter-input"]')?.value === "name: worklazy\nversion: 1\n");
      assert.equal(await page.getByRole("button", { name: "YAML", exact: true }).getAttribute("aria-pressed"), "true");
      await page.click("[data-testid='formatter-actions'] [data-ui-component='primary-button']");
      await page.waitForFunction(() => document.querySelector('[data-testid="formatter-output"]')?.value.includes("name: worklazy"));
      await page.close();
    }
    const compareYamlPage = await homeWithFiles([
      { name: "left.yaml", mimeType: "text/yaml", buffer: Buffer.from("name: before\n", "utf8") },
      { name: "right.yaml", mimeType: "text/yaml", buffer: Buffer.from("name: after\n", "utf8") },
    ]);
    await compareYamlPage.waitForSelector('[data-intake-kind="code"] [data-receiver="text-compare"]');
    await compareYamlPage.click('[data-intake-kind="code"] [data-receiver="text-compare"]');
    await waitForPath(compareYamlPage, "/ko/tools/text-compare");
    await compareYamlPage.waitForFunction(() => document.querySelector('[data-testid="text-compare-left"]')?.value === "name: before\n"
      && document.querySelector('[data-testid="text-compare-right"]')?.value === "name: after\n");
    await compareYamlPage.close();
  }
  // Single PDF and HWPX drops route to document-markdown (and PDF still routes to pdf-to-image/pdf-to-document).
  {
    const pdfDoc = await PDFDocument.create();
    pdfDoc.addPage();
    const pdfBytes = Buffer.from(await pdfDoc.save());
    const pdfToImagePage = await homeWithFiles([{ name: "sample.pdf", mimeType: "application/pdf", buffer: pdfBytes }]);
    for (const receiver of ["pdf-to-image", "pdf-to-document", "document-markdown"]) {
      await pdfToImagePage.waitForSelector(`[data-intake-kind="pdf"] [data-receiver="${receiver}"]`);
      assert.equal(await pdfToImagePage.locator(`[data-intake-kind="pdf"] [data-receiver="${receiver}"]`).isDisabled(), false, receiver);
    }
    await pdfToImagePage.click('[data-intake-kind="pdf"] [data-receiver="pdf-to-image"]');
    await waitForPath(pdfToImagePage, "/ko/tools/pdf-converter/pdf-to-image");
    await pdfToImagePage.waitForFunction(() => document.body.textContent?.includes("sample.pdf"));
    assert.equal(await pdfToImagePage.locator('[data-handoff-recovery], [data-pdf-handoff-recovery]').count(), 0);
    await pdfToImagePage.close();

    const pdfToMdPage = await homeWithFiles([{ name: "sample.pdf", mimeType: "application/pdf", buffer: pdfBytes }]);
    await pdfToMdPage.waitForSelector('[data-intake-kind="pdf"] [data-receiver="document-markdown"]');
    await pdfToMdPage.click('[data-intake-kind="pdf"] [data-receiver="document-markdown"]');
    await waitForPath(pdfToMdPage, "/ko/tools/document-markdown");
    await pdfToMdPage.waitForFunction(() => document.querySelector('[data-tool-page="document-markdown"] [data-ui-component="file-list"]')?.textContent?.includes("sample.pdf"));
    assert.equal(await pdfToMdPage.locator('[data-handoff-recovery], [data-pdf-handoff-recovery]').count(), 0);
    await pdfToMdPage.close();

    const hwpxBytes = fs.readFileSync(path.join(repositoryRoot, "tests/fixtures/document-converters/sample.hwpx"));
    const hwpxToMdPage = await homeWithFiles([{ name: "sample.hwpx", mimeType: "application/hwp+zip", buffer: hwpxBytes }]);
    await hwpxToMdPage.waitForSelector('[data-intake-kind="office"] [data-receiver="document-markdown"]');
    await hwpxToMdPage.click('[data-intake-kind="office"] [data-receiver="document-markdown"]');
    await waitForPath(hwpxToMdPage, "/ko/tools/document-markdown");
    await hwpxToMdPage.waitForFunction(() => document.querySelector('[data-tool-page="document-markdown"] [data-ui-component="file-list"]')?.textContent?.includes("sample.hwpx"));
    assert.equal(await hwpxToMdPage.locator('[data-handoff-recovery], [data-pdf-handoff-recovery]').count(), 0);
    await hwpxToMdPage.close();
  }

  assert.equal(errors.length, 0, `page errors: ${errors.join(" | ")}`);
  assert.equal(externalRequests.length, 0, `external requests blocked: ${externalRequests.join(", ")}`);
  console.log("W1 QR/text/security/HomeDropzone UX regression passed: QR tabs/keyboard/contrast/transparent/SVG/card PNG+PDF, text-tools metrics/goal/undo/transforms/inspection/merge/send, security auto-regeneration/passphrase/bulk, HomeDropzone intake routes; pageerror=0, externalRequests=0.");
} finally {
  await browser?.close();
  if (server) await stopOwnedPreview(server);
  fs.rmSync(downloadDir, { recursive: true, force: true });
}
