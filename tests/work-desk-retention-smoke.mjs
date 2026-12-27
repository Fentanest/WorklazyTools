import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { chromium } from "playwright";
import { PDFDocument } from "pdf-lib";

import { createTempOutputDir } from "./helpers/temp-output.mjs";
import { startRecoveryServer } from "./recovery-server.mjs";

const outputDir = createTempOutputDir({ envVar: "WORKDESK_E2E_OUTPUT", prefix: "worklazy-workdesk-e2e-" });
const output = outputDir.path;
const server = await startRecoveryServer({ root: process.env.WORKDESK_DIST || "dist", port: 0 });
const origin = new URL(server.url).origin;
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const storageKeys = [
  "worklazy:work-profile",
  "worklazy:tool-presets",
  "worklazy:routines",
  "worklazy:retention-dismissed",
  "worklazy:utility-stats",
];
const validPresetToken = "v1.pre-send-check.378D7Q";

async function setup({ seed = {}, cls = false, htmlDelayMs = 0 } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 940 }, reducedMotion: "reduce", acceptDownloads: true });
  await context.addInitScript(({ seedValues, originValue, clsEnabled }) => {
    if (location.origin !== originValue) return;
    if (!sessionStorage.getItem("workdesk-e2e-seeded")) {
      for (const [key, value] of Object.entries(seedValues)) localStorage.setItem(key, value);
      sessionStorage.setItem("workdesk-e2e-seeded", "1");
    }
    if (clsEnabled) {
      window.__clsShifts = [];
      window.__summaryGeometry = [];
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) window.__clsShifts.push({ value: entry.value, hadRecentInput: entry.hadRecentInput });
      }).observe({ type: "layout-shift", buffered: true });
      let sampling = false;
      new MutationObserver(() => {
        const panel = document.querySelector('[data-testid="home-workdesk-summary"]');
        if (!panel || sampling) return;
        sampling = true;
        const frame = () => {
          const rect = panel.getBoundingClientRect();
          const enter = panel.closest(".page-enter");
          const transform = enter ? getComputedStyle(enter).transform : "none";
          const translateY = transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m42;
          window.__summaryGeometry.push({ y: rect.y + scrollY - translateY, height: rect.height });
          if (window.__summaryGeometry.length < 12) requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      }).observe(document, { childList: true, subtree: true });
    }
  }, { seedValues: seed, originValue: origin, clsEnabled: cls });
  const external = [];
  const errors = [];
  await context.route("**/*", async route => {
    const request = route.request();
    if (new URL(request.url()).origin === origin) {
      if (htmlDelayMs > 0 && request.resourceType() === "document") {
        await new Promise(resolve => setTimeout(resolve, htmlDelayMs));
      }
      return route.continue().catch(() => undefined);
    }
    external.push(request.url());
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", error => errors.push(error.message));
  return { context, page, external, errors };
}

function assertClean({ external, errors }) {
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
}

async function openDrawer(page) {
  await page.getByTestId("topbar-workdesk-button").click();
  const drawer = page.locator('[data-slot="sheet-content"]');
  await drawer.waitFor({ state: "visible" });
  return drawer;
}

async function closeDrawer(page) {
  await page.locator('[data-slot="sheet-close"]').click();
  await page.locator('[data-slot="sheet-content"]').waitFor({ state: "hidden" });
}

async function selectDrawerTab(drawer, name) {
  await drawer.getByRole("tab", { name, exact: true }).click();
}

async function makePdfBuffer() {
  const pdf = await PDFDocument.create();
  pdf.addPage([300, 400]);
  return Buffer.from(await pdf.save());
}

async function installClockOffset(page) {
  await page.addInitScript(() => {
    const realNow = Date.now.bind(Date);
    const offsetKey = "__workdesk_e2e_clock_offset";
    const readOffset = () => {
      try {
        const raw = localStorage.getItem(offsetKey);
        const value = raw === null ? 0 : Number(raw);
        return Number.isFinite(value) ? value : 0;
      } catch {
        return 0;
      }
    };
    Date.now = () => realNow() + readOffset();
    window.__advanceWorkdeskClock = (milliseconds) => {
      try {
        localStorage.setItem(offsetKey, String(readOffset() + milliseconds));
      } catch {}
    };
  });
}

async function startReportSendToIsolation(page) {
  await page.goto(`${server.url}/ko/`, { waitUntil: "networkidle" });
  const drawer = await openDrawer(page);
  await selectDrawerTab(drawer, "루틴");
  await drawer.getByText("보고서 발송", { exact: true }).locator("..").locator("..").getByRole("button", { name: "시작", exact: true }).click();
  await page.waitForURL(/\/ko\/tools\/pre-send-check\/?$/);
  const stepper = page.getByTestId("routine-stepper-bar");
  await stepper.waitFor({ state: "visible" });
  await stepper.getByRole("button", { name: /^2\./ }).click();
  await page.waitForURL(/\/ko\/tools\/pdf-converter\/document-to-pdf\/?$/);
  await page.waitForFunction(() => Boolean(document.querySelector('meta[name="worklazy-office-isolation"]'))
    && window.crossOriginIsolated === true
    && document.querySelector('[data-testid="routine-stepper-bar"] button[aria-current="step"]')?.textContent?.trim().startsWith("2."));
  await page.waitForLoadState("networkidle");
  await stepper.waitFor({ state: "visible" });
  return stepper;
}

async function startReportSendViaConverterLinkToIsolation(page) {
  await page.goto(`${server.url}/ko/`, { waitUntil: "networkidle" });
  const drawer = await openDrawer(page);
  await selectDrawerTab(drawer, "루틴");
  await drawer.getByText("보고서 발송", { exact: true }).locator("..").locator("..").getByRole("button", { name: "시작", exact: true }).click();
  await page.waitForURL(/\/ko\/tools\/pre-send-check\/?$/);
  const stepper = page.getByTestId("routine-stepper-bar");
  await stepper.waitFor({ state: "visible" });
  await page.locator("a.brand-slot").first().click();
  await page.waitForURL(/\/ko\/$/);
  await page.locator(".wl-hero").waitFor();
  await page.goto(`${server.url}/ko/tools/pdf-converter/`, { waitUntil: "networkidle" });
  await page.locator(".pdf-tool-navigation").getByRole("link", { name: "문서 → PDF", exact: true }).click();
  await page.waitForURL(/\/ko\/tools\/pdf-converter\/document-to-pdf\/?$/);
  await page.waitForFunction(() => Boolean(document.querySelector('meta[name="worklazy-office-isolation"]'))
    && window.crossOriginIsolated === true
    && Boolean(document.querySelector('[data-testid="routine-stepper-bar"] button[aria-current="step"]')));
  await page.waitForLoadState("networkidle");
  await stepper.waitFor({ state: "visible" });
}

async function uploadPreSendSampleDocx(page) {
  const docx = await fs.readFile(new URL("./fixtures/document-converters/sample.docx", import.meta.url));
  await page.locator('[data-tool-page="pre-send-check"] input[type="file"][accept*=".hwpx"]').first().setInputFiles({
    name: "sample.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: docx,
  });
  await page.getByTestId("post-action-retention-bar").waitFor({ state: "visible" });
}

async function uploadIsolatedSampleDocx(page) {
  await page.waitForFunction(() => document.querySelector('[data-document-pdf-ready="true"]'));
  const docx = await fs.readFile(new URL("./fixtures/document-converters/sample.docx", import.meta.url));
  await page.locator('[data-document-pdf-ready="true"] input[type="file"]').first().setInputFiles({
    name: "sample.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: docx,
  });
  await page.waitForFunction(() => document.querySelector('[data-ui-component="file-list"] strong')?.textContent === "sample.docx");
}

async function clearAllFromWorkDesk(page) {
  const drawer = await openDrawer(page);
  await selectDrawerTab(drawer, "백업");
  await drawer.getByRole("button", { name: "이 브라우저에 저장한 내 정보 모두 지우기", exact: true }).click();
  const confirm = page.getByTestId("confirmation-dialog");
  await confirm.waitFor({ state: "visible" });
  await confirm.getByRole("button", { name: "모두 지우기", exact: true }).click();
  await closeDrawer(page);
}

try {
  await test("1. 내 업무 프로필 저장 → 4대 도구 비파괴 연동(미저장 기본값 불변 포함)", async () => {
    const { context, page, external, errors } = await setup();
    try {
      const pdfFixture = await makePdfBuffer();
      await page.goto(`${server.url}/ko/tools/work-calculator/`, { waitUntil: "networkidle" });
      assert.equal(await page.locator(".work-extra summary").innerText(), "추가 휴일 0개");
      await page.getByTestId("work-mode").getByRole("button", { name: "연차 계산", exact: true }).click();
      const defaultHire = await page.locator("#work-hire").inputValue();
      assert.match(defaultHire, /^\d{4}-\d{2}-\d{2}$/);
      assert.notEqual(defaultHire, "2022-03-02");

      await page.goto(`${server.url}/ko/tools/timezone-calculator/`, { waitUntil: "networkidle" });
      assert.equal(await page.getByTestId("timezone-base-city").inputValue(), "seoul");
      assert.deepEqual(await page.locator('[data-testid="timezone-world-clocks"] [data-city-id]').evaluateAll(nodes => nodes.map(node => node.dataset.cityId)), ["seoul", "new-york", "london", "tokyo"]);

      await page.goto(`${server.url}/ko/tools/pdf-editor/finish`, { waitUntil: "networkidle" });
      await page.locator('[data-testid="pdf-finish-ready"] input[type="file"]').setInputFiles({ name: "profile-before.pdf", mimeType: "application/pdf", buffer: pdfFixture });
      await page.locator('[data-finish-tab="header-footer"]').click();
      await page.getByTestId("pdf-finish-profile-chips").waitFor({ state: "hidden" });
      assert.equal(await page.getByTestId("pdf-finish-profile-chips").count(), 0);

      const drawer = await openDrawer(page);
      await drawer.getByLabel("이름", { exact: true }).fill("김철수");
      await drawer.getByLabel("부서", { exact: true }).fill("기획팀");
      await drawer.getByLabel("회사·기관", { exact: true }).fill("워즈레이지");
      await drawer.getByLabel("워터마크 문구", { exact: true }).fill("내부용 문서");
      await drawer.getByLabel("입사일", { exact: true }).fill("2022-03-02");
      const holidayInput = drawer.getByLabel("휴일 추가", { exact: true });
      await holidayInput.fill("2026-08-14");
      await holidayInput.locator("..").getByRole("button").click();
      await drawer.locator("label", { hasText: "기본 도시" }).locator("select").selectOption("seoul");
      const frequentCityInput = drawer.getByLabel("자주 쓰는 도시 추가", { exact: true });
      await frequentCityInput.selectOption("new-york");
      await frequentCityInput.locator("..").getByRole("button").click();
      await drawer.getByRole("button", { name: "저장", exact: true }).click();
      await drawer.getByText("프로필을 저장했습니다.", { exact: true }).waitFor();
      const savedProfile = JSON.parse(await page.evaluate(key => localStorage.getItem(key), "worklazy:work-profile"));
      assert.equal(savedProfile.hireDate, "2022-03-02");
      assert.deepEqual(savedProfile.companyHolidays, ["2026-08-14"]);
      assert.equal(savedProfile.homeCityId, "seoul");
      assert.deepEqual(savedProfile.frequentCityIds, ["new-york"]);
      await closeDrawer(page);

      await page.goto(`${server.url}/ko/tools/pre-send-check/`, { waitUntil: "networkidle" });
      await page.getByText("기준일", { exact: false }).first().waitFor();
      assert.match(await page.locator("body").innerText(), /내 프로필 사용/);

      await page.goto(`${server.url}/ko/tools/work-calculator/`, { waitUntil: "networkidle" });
      await page.getByTestId("work-mode").getByRole("button", { name: "연차 계산", exact: true }).click();
      assert.equal(await page.locator("#work-hire").inputValue(), "2022-03-02");
      await page.getByTestId("work-mode").getByRole("button", { name: "영업일 계산", exact: true }).click();
      await page.getByText("추가 휴일 1개", { exact: true }).waitFor();
      await page.locator(".work-extra summary").click();
      assert.equal(await page.locator(".work-holiday-chips time").first().innerText(), "2026-08-14");

      await page.goto(`${server.url}/ko/tools/timezone-calculator/`, { waitUntil: "networkidle" });
      assert.equal(await page.getByTestId("timezone-base-city").inputValue(), "seoul");
      assert.deepEqual(await page.locator('[data-testid="timezone-world-clocks"] [data-city-id]').evaluateAll(nodes => nodes.map(node => node.dataset.cityId)), ["seoul", "new-york"]);

      await page.goto(`${server.url}/ko/tools/pdf-editor/finish`, { waitUntil: "networkidle" });
      await page.locator('[data-testid="pdf-finish-ready"] input[type="file"]').setInputFiles({ name: "profile-after.pdf", mimeType: "application/pdf", buffer: pdfFixture });
      await page.locator('[data-finish-tab="header-footer"]').click();
      const chips = page.getByTestId("pdf-finish-profile-chips");
      await chips.waitFor({ state: "visible" });
      assert.equal(await chips.getByTestId("pdf-finish-profile-chip-name").innerText(), "김철수");
      assert.equal(await chips.getByTestId("pdf-finish-profile-chip-department").innerText(), "기획팀");
      assert.equal(await chips.getByTestId("pdf-finish-profile-chip-company").innerText(), "워즈레이지");
      assert.equal(await chips.getByTestId("pdf-finish-profile-chip-watermarkText").innerText(), "내부용 문서");
      await chips.getByTestId("pdf-finish-profile-chip-watermarkText").click();
      assert.ok((await page.getByTestId("pdf-finish-template").inputValue()).includes("내부용 문서"));
      assertClean({ external, errors });
    } finally {
      await context.close();
    }
  });

  await test("2. PostActionRetentionBar 조건부 노출·그만 보기/복원·즐겨찾기 고정", async () => {
    const { context, page, external, errors } = await setup();
    try {
      await page.goto(`${server.url}/ko/tools/excel-merger/`, { waitUntil: "networkidle" });
      await page.getByTestId("excel-merger-page").waitFor();
      assert.equal(await page.getByTestId("post-action-retention-bar").count(), 0);
      await page.locator('[data-testid="excel-merger-page"] input[type="file"]').setInputFiles([
        { name: "first.csv", mimeType: "text/csv", buffer: Buffer.from("name,value\nkim,1\n") },
        { name: "second.csv", mimeType: "text/csv", buffer: Buffer.from("name,value\nlee,2\n") },
      ]);
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="excel-file-item"]').length === 2);
      const mergeButton = page.locator('[data-testid="excel-merge-summary"] [data-ui-component="primary-button"]');
      await page.waitForFunction(() => {
        const button = document.querySelector('[data-testid="excel-merge-summary"] [data-ui-component="primary-button"]');
        return button instanceof HTMLButtonElement && !button.disabled;
      });
      await mergeButton.click();
      const bar = page.getByTestId("post-action-retention-bar");
      await bar.waitFor({ state: "visible" });
      assert.equal(await bar.count(), 1);
      assert.equal(await page.getByTestId("excel-cleaner-handoff").count(), 1);
      await bar.getByRole("button", { name: "이 도구에서 그만 보기", exact: true }).click();
      await bar.waitFor({ state: "hidden" });
      assert.deepEqual(JSON.parse(await page.evaluate(key => localStorage.getItem(key), "worklazy:retention-dismissed")).toolIds, ["excel-merger"]);

      const drawer = await openDrawer(page);
      await selectDrawerTab(drawer, "저장 항목");
      await drawer.getByRole("button", { name: "복원", exact: true }).click();
      await bar.waitFor({ state: "visible" });
      assert.deepEqual(JSON.parse(await page.evaluate(key => localStorage.getItem(key), "worklazy:retention-dismissed")).toolIds, []);
      await closeDrawer(page);

      await page.goto(`${server.url}/ko/tools/text-tools/`, { waitUntil: "networkidle" });
      await page.getByTestId("text-tools-output").fill("검증용 결과 텍스트");
      await page.getByRole("button", { name: "TXT 저장", exact: true }).click();
      const textBar = page.getByTestId("post-action-retention-bar");
      await textBar.waitFor({ state: "visible" });
      await textBar.getByRole("button", { name: "★ 이 도구 고정", exact: true }).click();
      assert.equal(await textBar.getByRole("button", { name: "★ 고정됨", exact: true }).getAttribute("aria-pressed"), "true");
      assert.deepEqual(JSON.parse(await page.evaluate(key => localStorage.getItem(key), "worklazy:favorite-tools")), ["text-tools"]);
      const stats = JSON.parse(await page.evaluate(key => localStorage.getItem(key), "worklazy:utility-stats"));
      assert.ok(stats.completedRuns >= 2);
      const toolDrawer = await openDrawer(page);
      await toolDrawer.getByTestId("workdesk-pin-current-tool").getByRole("button", { name: "★ 고정됨", exact: true }).waitFor();
      await closeDrawer(page);
      assertClean({ external, errors });
    } finally {
      await context.close();
    }
  });

  await test("3. 업무 루틴 스텝퍼 시작 · 단계 전환 · 끝내기", async () => {
    const { context, page, external, errors } = await setup();
    try {
      await page.goto(`${server.url}/ko/`, { waitUntil: "networkidle" });
      const drawer = await openDrawer(page);
      await selectDrawerTab(drawer, "루틴");
      await drawer.getByText("보고서 발송", { exact: true }).locator("..").locator("..").getByRole("button", { name: "시작", exact: true }).click();
      await page.waitForURL(/\/ko\/tools\/pre-send-check\/?$/);
      const stepper = page.getByTestId("routine-stepper-bar");
      await stepper.waitFor({ state: "visible" });
      assert.deepEqual(JSON.parse(await page.evaluate(() => sessionStorage.getItem("worklazy:active-routine"))), { routineId: "report-send", stepIndex: 0 });
      const firstStep = stepper.locator('button[aria-current="step"]');
      assert.match(await firstStep.innerText(), /^1\./);

      await stepper.getByRole("button", { name: /^2\./ }).click();
      await page.waitForURL(/\/ko\/tools\/pdf-converter\/document-to-pdf\/?$/);
      await page.waitForFunction(() => Boolean(document.querySelector('meta[name="worklazy-office-isolation"]'))
        && document.querySelector('[data-testid="routine-stepper-bar"] button[aria-current="step"]')?.textContent?.trim().startsWith("2."));
      await page.waitForLoadState("networkidle");
      await stepper.waitFor({ state: "visible" });
      assert.match(await stepper.locator('button[aria-current="step"]').innerText(), /^2\./);
      assert.deepEqual(JSON.parse(await page.evaluate(() => sessionStorage.getItem("worklazy:active-routine"))), { routineId: "report-send", stepIndex: 1 });

      await stepper.getByRole("button", { name: /^3\./ }).click();
      await page.waitForURL(/\/ko\/tools\/pdf-editor\/finish\/?$/);
      await page.waitForFunction(() => !document.querySelector('meta[name="worklazy-office-isolation"]')
        && document.querySelector('[data-testid="routine-stepper-bar"] button[aria-current="step"]')?.textContent?.trim().startsWith("3."));
      await page.waitForLoadState("networkidle");
      await stepper.waitFor({ state: "visible" });
      assert.match(await stepper.locator('button[aria-current="step"]').innerText(), /^3\./);
      assert.equal(await stepper.getByText("직접 여는 단계", { exact: true }).count(), 1);
      assert.deepEqual(JSON.parse(await page.evaluate(() => sessionStorage.getItem("worklazy:active-routine"))), { routineId: "report-send", stepIndex: 2 });

      await stepper.getByRole("button", { name: "루틴 끝내기", exact: true }).click();
      await stepper.waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => sessionStorage.getItem("worklazy:active-routine")), null);
      assertClean({ external, errors });
    } finally {
      await context.close();
    }
  });

  await test("3-1. COOP 격리 문서에서 루틴 끝내기 후 홈으로 돌아와도 루틴이 되살아나지 않음", async () => {
    const { context, page, external, errors } = await setup();
    try {
      await page.goto(`${server.url}/ko/`, { waitUntil: "networkidle" });
      const drawer = await openDrawer(page);
      await selectDrawerTab(drawer, "루틴");
      await drawer.getByText("보고서 발송", { exact: true }).locator("..").locator("..").getByRole("button", { name: "시작", exact: true }).click();
      await page.waitForURL(/\/ko\/tools\/pre-send-check\/?$/);
      const stepper = page.getByTestId("routine-stepper-bar");
      await stepper.waitFor({ state: "visible" });
      await stepper.getByRole("button", { name: /^2\./ }).click();
      await page.waitForURL(/\/ko\/tools\/pdf-converter\/document-to-pdf\/?$/);
      await page.waitForFunction(() => Boolean(document.querySelector('meta[name="worklazy-office-isolation"]'))
        && document.querySelector('[data-testid="routine-stepper-bar"] button[aria-current="step"]')?.textContent?.trim().startsWith("2."));
      await page.waitForLoadState("networkidle");
      await stepper.waitFor({ state: "visible" });
      await stepper.getByRole("button", { name: "루틴 끝내기", exact: true }).click();
      await stepper.waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => sessionStorage.getItem("worklazy:active-routine")), null);

      await page.locator("a.brand-slot").first().click();
      await page.waitForURL(/\/ko\/$/);
      await page.locator(".wl-hero").waitFor();
      await page.waitForLoadState("networkidle");
      assert.equal(await page.getByTestId("routine-stepper-bar").count(), 0);
      assert.equal(await page.getByText(/보고서 발송 이어 하기/u).count(), 0);
      assert.equal(await page.evaluate(() => sessionStorage.getItem("worklazy:active-routine")), null);
      assertClean({ external, errors });
    } finally {
      await context.close();
    }
  });

  await test("3-2. 같은 도구가 두 번 나오는 커스텀 루틴에서 3단계 클릭이 정확히 3단계로 유지됨", async () => {
    const { context, page, external, errors } = await setup();
    try {
      await page.goto(`${server.url}/ko/`, { waitUntil: "networkidle" });
      const drawer = await openDrawer(page);
      await selectDrawerTab(drawer, "루틴");
      await drawer.getByPlaceholder("루틴 이름", { exact: true }).fill("병합 정리 병합");
      const form = drawer.locator("section").filter({ hasText: "커스텀 루틴 만들기" });
      await form.locator("select").nth(0).selectOption("excel-merger");
      await form.locator("select").nth(1).selectOption("excel-cleaner");
      await form.getByRole("button", { name: "단계 추가", exact: true }).click();
      await form.locator("select").nth(2).selectOption("excel-merger");
      await form.getByRole("button", { name: "루틴 저장", exact: true }).click();
      await drawer.getByText("커스텀 루틴을 저장했습니다.", { exact: true }).waitFor();
      await drawer.getByText("병합 정리 병합", { exact: true }).locator("..").locator("..").getByRole("button", { name: "시작", exact: true }).click();
      await page.waitForURL(/\/ko\/tools\/excel-merger\/?$/);
      const stepper = page.getByTestId("routine-stepper-bar");
      await stepper.waitFor({ state: "visible" });
      assert.match(await stepper.locator('button[aria-current="step"]').innerText(), /^1\./);
      await stepper.getByRole("button", { name: /^3\./ }).click();
      await page.waitForFunction(() => {
        const active = JSON.parse(sessionStorage.getItem("worklazy:active-routine") || "null");
        const current = document.querySelector('[data-testid="routine-stepper-bar"] button[aria-current="step"]')?.textContent?.trim();
        return active?.stepIndex === 2 && current?.startsWith("3.");
      });
      const active = JSON.parse(await page.evaluate(() => sessionStorage.getItem("worklazy:active-routine")));
      assert.equal(active.stepIndex, 2);
      assert.match(await stepper.locator('button[aria-current="step"]').innerText(), /^3\./);
      assertClean({ external, errors });
    } finally {
      await context.close();
    }
  });

  await test("3-3. COOP 격리 화면에서 모두 지우기 후 홈에서 루틴과 저장소가 부활하지 않음", async () => {
    const { context, page, external, errors } = await setup();
    try {
      await page.goto(`${server.url}/ko/`, { waitUntil: "networkidle" });
      const drawer = await openDrawer(page);
      await selectDrawerTab(drawer, "루틴");
      await drawer.getByText("보고서 발송", { exact: true }).locator("..").locator("..").getByRole("button", { name: "시작", exact: true }).click();
      await page.waitForURL(/\/ko\/tools\/pre-send-check\/?$/);
      const stepper = page.getByTestId("routine-stepper-bar");
      await stepper.waitFor({ state: "visible" });
      await stepper.getByRole("button", { name: /^2\./ }).click();
      await page.waitForURL(/\/ko\/tools\/pdf-converter\/document-to-pdf\/?$/);
      await page.waitForFunction(() => Boolean(document.querySelector('meta[name="worklazy-office-isolation"]'))
        && window.crossOriginIsolated === true
        && document.querySelector('[data-testid="routine-stepper-bar"] button[aria-current="step"]')?.textContent?.trim().startsWith("2."));
      await page.waitForLoadState("networkidle");
      const isolatedDrawer = await openDrawer(page);
      await selectDrawerTab(isolatedDrawer, "백업");
      await isolatedDrawer.getByRole("button", { name: "이 브라우저에 저장한 내 정보 모두 지우기", exact: true }).click();
      const confirm = page.getByTestId("confirmation-dialog");
      await confirm.waitFor({ state: "visible" });
      await confirm.getByRole("button", { name: "모두 지우기", exact: true }).click();
      await closeDrawer(page);
      await page.locator("a.brand-slot").first().click();
      await page.waitForURL(/\/ko\/$/);
      await page.locator(".wl-hero").waitFor();
      await page.waitForLoadState("networkidle");
      assert.equal(await page.getByTestId("routine-stepper-bar").count(), 0);
      assert.equal(await page.getByText(/보고서 발송 이어 하기/u).count(), 0);
      assert.equal(await page.evaluate(() => sessionStorage.getItem("worklazy:active-routine")), null);
      assert.deepEqual(
        await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), storageKeys),
        storageKeys.map(() => null),
      );
      assertClean({ external, errors });
    } finally {
      await context.close();
    }
  });

  await test("3-4. COOP 격리 화면에서 시작한 루틴이 점검 화면에서 한 번만 인계됨", async () => {
    const { context, page, external, errors } = await setup();
    try {
      await page.goto(`${server.url}/ko/tools/pdf-converter/document-to-pdf/`, { waitUntil: "networkidle" });
      await page.waitForFunction(() => Boolean(document.querySelector('meta[name="worklazy-office-isolation"]'))
        && window.crossOriginIsolated === true);
      const drawer = await openDrawer(page);
      await selectDrawerTab(drawer, "루틴");
      await drawer.getByText("보고서 발송", { exact: true }).locator("..").locator("..").getByRole("button", { name: "시작", exact: true }).click();
      await page.waitForURL(/\/ko\/tools\/pre-send-check\/?$/);
      await page.waitForFunction(() => !document.querySelector('meta[name="worklazy-office-isolation"]')
        && !window.crossOriginIsolated
        && document.querySelector('[data-testid="routine-stepper-bar"] button[aria-current="step"]')?.textContent?.trim().startsWith("1."));
      const stepper = page.getByTestId("routine-stepper-bar");
      await stepper.waitFor({ state: "visible" });
      assert.match(await stepper.locator('button[aria-current="step"]').innerText(), /^1\./);
      assert.deepEqual(JSON.parse(await page.evaluate(() => sessionStorage.getItem("worklazy:active-routine"))), { routineId: "report-send", stepIndex: 0 });
      assert.equal(await page.evaluate(() => localStorage.getItem("worklazy:routines")), null);
      assertClean({ external, errors });
    } finally {
      await context.close();
    }
  });

  await test("3-5. 격리 화면 모두 지우기 후 65초 지나 홈으로 가도 루틴과 저장소가 남지 않음", async () => {
    const { context, page, external, errors } = await setup();
    try {
      await installClockOffset(page);
      await startReportSendToIsolation(page);
      await clearAllFromWorkDesk(page);
      const before = await page.evaluate(() => Date.now());
      await page.evaluate(() => window.__advanceWorkdeskClock(65_000));
      await page.locator("a.brand-slot").first().click();
      await page.waitForURL(/\/ko\/$/);
      await page.locator(".wl-hero").waitFor();
      await page.waitForLoadState("networkidle");
      assert.ok(await page.evaluate(start => Date.now() - start, before) >= 65_000);
      assert.equal(await page.getByTestId("routine-stepper-bar").count(), 0);
      assert.equal(await page.getByText(/보고서 발송 이어 하기/u).count(), 0);
      assert.equal(await page.evaluate(() => sessionStorage.getItem("worklazy:active-routine")), null);
      assert.deepEqual(await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), storageKeys), storageKeys.map(() => null));
      assertClean({ external, errors });
    } finally {
      await context.close();
    }
  });

  await test("3-6. 격리 화면 루틴 끝내기 후 16분 지나 홈으로 가도 루틴이 되살아나지 않음", async () => {
    const { context, page, external, errors } = await setup();
    try {
      await installClockOffset(page);
      const stepper = await startReportSendToIsolation(page);
      await stepper.getByRole("button", { name: "루틴 끝내기", exact: true }).click();
      await stepper.waitFor({ state: "hidden" });
      const before = await page.evaluate(() => Date.now());
      await page.evaluate(() => window.__advanceWorkdeskClock(960_000));
      await page.locator("a.brand-slot").first().click();
      await page.waitForURL(/\/ko\/$/);
      await page.locator(".wl-hero").waitFor();
      await page.waitForLoadState("networkidle");
      assert.ok(await page.evaluate(start => Date.now() - start, before) >= 960_000);
      assert.equal(await page.getByTestId("routine-stepper-bar").count(), 0);
      assert.equal(await page.getByText(/보고서 발송 이어 하기/u).count(), 0);
      assert.equal(await page.evaluate(() => sessionStorage.getItem("worklazy:active-routine")), null);
      assertClean({ external, errors });
    } finally {
      await context.close();
    }
  });

  await test("3-7. 같은 컨텍스트 두 번째 탭이 열린 채 격리 화면에서 모두 지우기 후 두 탭 모두 루틴 부활 없음", async () => {
    const { context, page, external, errors } = await setup();
    try {
      await startReportSendToIsolation(page);
      const second = await context.newPage();
      second.setDefaultTimeout(30_000);
      second.on("pageerror", error => errors.push(error.message));
      await second.goto(`${server.url}/ko/`, { waitUntil: "networkidle" });
      await clearAllFromWorkDesk(page);
      await page.locator("a.brand-slot").first().click();
      await page.waitForURL(/\/ko\/$/);
      await page.locator(".wl-hero").waitFor();
      await page.waitForLoadState("networkidle");
      assert.equal(await page.getByTestId("routine-stepper-bar").count(), 0);
      assert.equal(await page.getByText(/보고서 발송 이어 하기/u).count(), 0);
      assert.equal(await page.evaluate(() => sessionStorage.getItem("worklazy:active-routine")), null);
      await second.reload({ waitUntil: "networkidle" });
      assert.equal(await second.getByTestId("routine-stepper-bar").count(), 0);
      assert.equal(await second.getByText(/보고서 발송 이어 하기/u).count(), 0);
      assert.deepEqual(await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), storageKeys), storageKeys.map(() => null));
      assert.deepEqual(await second.evaluate(keys => keys.map(key => localStorage.getItem(key)), storageKeys), storageKeys.map(() => null));
      assertClean({ external, errors });
    } finally {
      await context.close();
    }
  });

  await test("3-8. 다른 도구 탭이 열린 상태에서 2단계에서 3단계로 이동해도 다른 탭에 루틴이 새지 않음", async () => {
    const { context, page, external, errors } = await setup();
    try {
      const other = await context.newPage();
      other.setDefaultTimeout(30_000);
      other.on("pageerror", error => errors.push(error.message));
      await other.goto(`${server.url}/ko/tools/text-tools/`, { waitUntil: "networkidle" });
      await other.getByTestId("text-tools-output").waitFor();
      const stepper = await startReportSendToIsolation(page);
      await stepper.getByRole("button", { name: /^3\./ }).click();
      await page.waitForURL(/\/ko\/tools\/pdf-editor\/finish\/?$/);
      await page.waitForFunction(() => !document.querySelector('meta[name="worklazy-office-isolation"]')
        && document.querySelector('[data-testid="routine-stepper-bar"] button[aria-current="step"]')?.textContent?.trim().startsWith("3."));
      await page.waitForLoadState("networkidle");
      await page.getByTestId("routine-stepper-bar").waitFor({ state: "visible" });
      assert.match(await page.getByTestId("routine-stepper-bar").locator('button[aria-current="step"]').innerText(), /^3\./);
      await other.waitForTimeout(300);
      assert.equal(await other.getByTestId("routine-stepper-bar").count(), 0);
      assert.equal(await page.evaluate(() => localStorage.getItem("worklazy:routines")), null);
      assert.equal(await other.evaluate(() => localStorage.getItem("worklazy:routines")), null);
      assertClean({ external, errors });
    } finally {
      await context.close();
    }
  });

  await test("3-9. 2단계에서 3단계 이동 직후 새 탭을 열어도 루틴이 나타나지 않고 임시 기록이 남지 않음", async () => {
    const { context, page, external, errors } = await setup();
    try {
      const stepper = await startReportSendToIsolation(page);
      await stepper.getByRole("button", { name: /^3\./ }).click();
      await page.waitForURL(/\/ko\/tools\/pdf-editor\/finish\/?$/);
      await page.waitForFunction(() => !document.querySelector('meta[name="worklazy-office-isolation"]')
        && document.querySelector('[data-testid="routine-stepper-bar"] button[aria-current="step"]')?.textContent?.trim().startsWith("3."));
      await page.waitForLoadState("networkidle");
      assert.equal(await page.evaluate(() => localStorage.getItem("worklazy:routines")), null);
      const third = await context.newPage();
      third.setDefaultTimeout(30_000);
      third.on("pageerror", error => errors.push(error.message));
      await third.goto(`${server.url}/ko/`, { waitUntil: "networkidle" });
      await third.locator(".wl-hero").waitFor();
      assert.equal(await third.getByTestId("routine-stepper-bar").count(), 0);
      assert.equal(await third.evaluate(() => localStorage.getItem("worklazy:routines")), null);
      await third.goto(`${server.url}/ko/tools/text-tools/`, { waitUntil: "networkidle" });
      await third.getByTestId("text-tools-output").waitFor();
      assert.equal(await third.getByTestId("routine-stepper-bar").count(), 0);
      assert.equal(await third.evaluate(() => localStorage.getItem("worklazy:routines")), null);
      assertClean({ external, errors });
    } finally {
      await context.close();
    }
  });

  await test("3-10. 2단계 격리 화면에서 루틴을 끝내지 않고 홈 로고로 이동해도 2단계 띠와 이어 하기가 유지됨", async () => {
    const { context, page, external, errors } = await setup();
    try {
      await startReportSendToIsolation(page);
      await page.locator("a.brand-slot").first().click();
      await page.waitForURL(/\/ko\/$/);
      await page.locator(".wl-hero").waitFor();
      await page.waitForLoadState("networkidle");
      const stepper = page.getByTestId("routine-stepper-bar");
      await stepper.waitFor({ state: "visible" });
      assert.match(await stepper.locator('button[aria-current="step"]').innerText(), /^2\./);
      assert.ok((await page.getByTestId("home-workdesk-summary").innerText()).includes("보고서 발송 이어 하기"));
      assert.equal(await page.evaluate(() => sessionStorage.getItem("worklazy:active-routine")), '{"routineId":"report-send","stepIndex":1}');
      assert.equal(await page.evaluate(() => localStorage.getItem("worklazy:routines")), null);
      assertClean({ external, errors });
    } finally {
      await context.close();
    }
  });

  await test("3-11. 일반 링크로 격리 화면에 들어가 루틴을 끝내고 홈으로 가면 루틴이 부활하지 않음", async () => {
    const { context, page, external, errors } = await setup();
    try {
      await startReportSendViaConverterLinkToIsolation(page);
      const stepper = page.getByTestId("routine-stepper-bar");
      await stepper.getByRole("button", { name: "루틴 끝내기", exact: true }).click();
      await stepper.waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => sessionStorage.getItem("worklazy:active-routine")), null);
      await page.locator("a.brand-slot").first().click();
      await page.waitForURL(/\/ko\/$/);
      await page.locator(".wl-hero").waitFor();
      await page.waitForLoadState("networkidle");
      assert.equal(await page.getByTestId("routine-stepper-bar").count(), 0);
      assert.equal(await page.getByText(/보고서 발송 이어 하기/u).count(), 0);
      assert.equal(await page.evaluate(() => sessionStorage.getItem("worklazy:active-routine")), null);
      assert.equal(await page.evaluate(() => localStorage.getItem("worklazy:routines")), null);
      assertClean({ external, errors });
    } finally {
      await context.close();
    }
  });

  await test("3-12. 일반 링크로 격리 화면에 들어가 모두 지우고 홈으로 가면 루틴과 저장소가 부활하지 않음", async () => {
    const { context, page, external, errors } = await setup();
    try {
      await startReportSendViaConverterLinkToIsolation(page);
      await clearAllFromWorkDesk(page);
      await page.locator("a.brand-slot").first().click();
      await page.waitForURL(/\/ko\/$/);
      await page.locator(".wl-hero").waitFor();
      await page.waitForLoadState("networkidle");
      assert.equal(await page.getByTestId("routine-stepper-bar").count(), 0);
      assert.equal(await page.getByText(/보고서 발송 이어 하기/u).count(), 0);
      assert.equal(await page.evaluate(() => sessionStorage.getItem("worklazy:active-routine")), null);
      assert.deepEqual(
        await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), storageKeys),
        storageKeys.map(() => null),
      );
      assertClean({ external, errors });
    } finally {
      await context.close();
    }
  });

  await test("3-13. 미저장 작업 확인 창에서 취소하면 이동하지 않고 루틴이 보존됨", async () => {
    const { context, page, external, errors } = await setup();
    try {
      await startReportSendToIsolation(page);
      await page.waitForFunction(() => document.querySelector('[data-document-pdf-ready="true"]'));
      const docx = await fs.readFile(new URL("./fixtures/document-converters/sample.docx", import.meta.url));
      await page.locator('[data-document-pdf-ready="true"] input[type="file"]').first().setInputFiles({
        name: "sample.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        buffer: docx,
      });
      await page.waitForFunction(() => document.querySelector('[data-ui-component="file-list"] strong')?.textContent === "sample.docx");
      await page.locator("a.brand-slot").first().click();
      const dialog = page.getByTestId("unsaved-work-dialog");
      await dialog.waitFor({ state: "visible" });
      await page.getByTestId("unsaved-stay").click();
      await dialog.waitFor({ state: "hidden" });
      assert.match(page.url(), /\/ko\/tools\/pdf-converter\/document-to-pdf\/?$/);
      const stepper = page.getByTestId("routine-stepper-bar");
      await stepper.waitFor({ state: "visible" });
      assert.match(await stepper.locator('button[aria-current="step"]').innerText(), /^2\./);
      assert.equal(await page.locator('[data-ui-component="file-list"] strong').innerText(), "sample.docx");
      assert.equal(await page.evaluate(() => sessionStorage.getItem("worklazy:active-routine")), '{"routineId":"report-send","stepIndex":1}');
      assert.equal(await page.evaluate(() => localStorage.getItem("worklazy:routines")), null);
      assertClean({ external, errors });
    } finally {
      await context.close();
    }
  });

  await test("3-14. 지연된 문서에서 점검 화면 파일 있음·루틴 없이 「개인정보 가리기」 링크를 승낙하면 격리 화면에 도착하고 뒤로가기가 정상 동작함", async () => {
    const { context, page, external, errors } = await setup({ htmlDelayMs: 250 });
    try {
      await page.goto(`${server.url}/ko/`, { waitUntil: "networkidle" });
      await page.goto(`${server.url}/ko/tools/pre-send-check/`, { waitUntil: "networkidle" });
      await uploadPreSendSampleDocx(page);
      await page.locator(".sidebar").getByRole("link", { name: "개인정보 가리기", exact: true }).click();
      const dialog = page.getByTestId("unsaved-work-dialog");
      await dialog.waitFor({ state: "visible" });
      await page.getByTestId("unsaved-leave").click();
      await page.waitForURL(/\/ko\/tools\/document-redactor\/?$/);
      await page.locator('[data-tool-page="document-redactor"] input[type="file"]').waitFor({ state: "attached" });
      assert.equal(await page.evaluate(() => Boolean(document.querySelector('meta[name="worklazy-redactor-isolation"]'))), true);
      assert.equal((await page.locator("body").innerText()).includes("안전한 문서 처리 환경을 준비하지 못했습니다"), false);
      assert.equal(await page.evaluate(() => localStorage.getItem("worklazy:routines")), null);
      await page.goBack();
      await page.waitForURL(/\/ko\/tools\/pre-send-check\/?$/);
      assertClean({ external, errors });
    } finally {
      await context.close();
    }
  });

  await test("3-15. 지연된 문서에서 2단계 격리 화면 파일 있음 상태로 홈 로고를 승낙하면 루틴 2단계와 이어 하기가 유지되고 뒤로가기가 정상 동작함", async () => {
    const { context, page, external, errors } = await setup({ htmlDelayMs: 250 });
    try {
      await startReportSendToIsolation(page);
      await uploadIsolatedSampleDocx(page);
      await page.locator("a.brand-slot").first().click();
      const dialog = page.getByTestId("unsaved-work-dialog");
      await dialog.waitFor({ state: "visible" });
      await page.getByTestId("unsaved-leave").click();
      await page.waitForURL(/\/ko\/$/);
      await page.locator(".wl-hero").waitFor();
      const stepper = page.getByTestId("routine-stepper-bar");
      await stepper.waitFor({ state: "visible" });
      assert.match(await stepper.locator('button[aria-current="step"]').innerText(), /^2\./);
      assert.ok((await page.getByTestId("home-workdesk-summary").innerText()).includes("보고서 발송 이어 하기"));
      assert.equal(await page.evaluate(() => sessionStorage.getItem("worklazy:active-routine")), '{"routineId":"report-send","stepIndex":1}');
      assert.equal(await page.evaluate(() => localStorage.getItem("worklazy:routines")), null);
      await page.goBack();
      await page.waitForURL(/\/ko\/tools\/pdf-converter\/document-to-pdf\/?$/);
      assertClean({ external, errors });
    } finally {
      await context.close();
    }
  });

  await test("3-16. 지연된 문서에서 점검 화면 파일 있음·루틴 1단계로 띠의 2단계 버튼을 승낙하면 격리 2단계에 도착하고 뒤로가기가 정상 동작함", async () => {
    const { context, page, external, errors } = await setup({ htmlDelayMs: 250 });
    try {
      await page.goto(`${server.url}/ko/`, { waitUntil: "networkidle" });
      const drawer = await openDrawer(page);
      await selectDrawerTab(drawer, "루틴");
      await drawer.getByText("보고서 발송", { exact: true }).locator("..").locator("..").getByRole("button", { name: "시작", exact: true }).click();
      await page.waitForURL(/\/ko\/tools\/pre-send-check\/?$/);
      const stepper = page.getByTestId("routine-stepper-bar");
      await stepper.waitFor({ state: "visible" });
      await uploadPreSendSampleDocx(page);
      await stepper.getByRole("button", { name: /^2\./ }).click();
      const dialog = page.getByTestId("unsaved-work-dialog");
      await dialog.waitFor({ state: "visible" });
      await page.getByTestId("unsaved-leave").click();
      await page.waitForURL(/\/ko\/tools\/pdf-converter\/document-to-pdf\/?$/);
      await page.waitForFunction(() => Boolean(document.querySelector('meta[name="worklazy-office-isolation"]'))
        && window.crossOriginIsolated === true);
      await page.getByTestId("routine-stepper-bar").waitFor({ state: "visible" });
      assert.match(await page.getByTestId("routine-stepper-bar").locator('button[aria-current="step"]').innerText(), /^2\./);
      assert.equal(await page.evaluate(() => sessionStorage.getItem("worklazy:active-routine")), '{"routineId":"report-send","stepIndex":1}');
      assert.equal(await page.evaluate(() => localStorage.getItem("worklazy:routines")), null);
      await page.goBack();
      await page.waitForURL(/\/ko\/tools\/pre-send-check\/?$/);
      assertClean({ external, errors });
    } finally {
      await context.close();
    }
  });

  await test("3-17. 개인정보 가리기 파일과 루틴 상태에서 언어 전환 보호", async () => {
    const { context, page, external, errors } = await setup();
    try {
      await page.goto(`${server.url}/ko/`, { waitUntil: "networkidle" });
      const drawer = await openDrawer(page);
      await selectDrawerTab(drawer, "루틴");
      await drawer.getByText("보고서 발송", { exact: true }).locator("..").locator("..").getByRole("button", { name: "시작", exact: true }).click();
      await page.waitForURL(/\/ko\/tools\/pre-send-check\/?$/);
      await page.getByTestId("routine-stepper-bar").waitFor({ state: "visible" });
      await page.locator(".sidebar").getByRole("link", { name: "개인정보 가리기", exact: true }).click();
      await page.waitForURL(/\/ko\/tools\/document-redactor\/?$/);
      const redactorInput = page.locator('[data-tool-page="document-redactor"] input[type="file"]');
      await redactorInput.waitFor({ state: "attached" });
      await redactorInput.setInputFiles({ name: "sensitive.pdf", mimeType: "application/pdf", buffer: await makePdfBuffer() });
      await page.locator(".redactor-document-list li").first().waitFor();
      await page.waitForFunction(() => document.querySelector('[data-testid="redactor-page-counter"]')?.textContent === "1 / 1");

      const languageSelect = page.locator('[data-ui-component="language-switcher"]:visible');
      await languageSelect.selectOption("en");
      const dialog = page.getByTestId("unsaved-work-dialog");
      await dialog.waitFor({ state: "visible" });
      await page.getByTestId("unsaved-stay").click();
      await dialog.waitFor({ state: "hidden" });
      assert.match(page.url(), /\/ko\/tools\/document-redactor\/?$/);
      assert.equal(await languageSelect.inputValue(), "ko");
      assert.equal(await page.locator(".redactor-document-list li").count(), 1);
      assert.equal(await page.evaluate(() => sessionStorage.getItem("worklazy:active-routine")), '{"routineId":"report-send","stepIndex":0}');
      assert.equal(await page.evaluate(() => localStorage.getItem("worklazy:routines")), null);

      await languageSelect.selectOption("en");
      await dialog.waitFor({ state: "visible" });
      await page.getByTestId("unsaved-leave").click();
      await page.waitForURL(/\/en\/tools\/document-redactor\/?$/);
      await page.waitForFunction(() => Boolean(document.querySelector('meta[name="worklazy-redactor-isolation"]')));
      assert.equal(await page.evaluate(() => sessionStorage.getItem("worklazy:active-routine")), '{"routineId":"report-send","stepIndex":0}');
      assert.equal(await page.evaluate(() => localStorage.getItem("worklazy:routines")), null);
      assertClean({ external, errors });
    } finally {
      await context.close();
    }
  });

  await test("3-18. bfcache 복원 후 미저장 작업 보호", async () => {
    const bfcacheBrowser = await chromium.launch({
      executablePath: "/usr/bin/google-chrome",
      ignoreDefaultArgs: ["--disable-back-forward-cache"],
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    try {
      const context = await bfcacheBrowser.newContext({ viewport: { width: 1280, height: 940 }, reducedMotion: "reduce" });
      await context.addInitScript(() => {
        window.__pageShowPersisted = [];
        window.addEventListener("pageshow", event => window.__pageShowPersisted.push(event.persisted));
      });
      const external = [];
      const errors = [];
      await context.route("**/*", async route => {
        const request = route.request();
        if (new URL(request.url()).origin === origin) return route.continue();
        external.push(request.url());
        return route.abort();
      });
      const page = await context.newPage();
      page.setDefaultTimeout(30_000);
      page.on("pageerror", error => errors.push(error.message));
      try {
        await page.goto(`${server.url}/ko/`, { waitUntil: "networkidle" });
        await page.locator(".sidebar").getByRole("link", { name: "개인정보 가리기", exact: true }).click();
        await page.waitForURL(/\/ko\/tools\/document-redactor\/?$/);
        await page.locator('[data-tool-page="document-redactor"] input[type="file"]').waitFor({ state: "attached" });
        await page.goBack({ waitUntil: "commit" });
        await page.waitForFunction(() => location.pathname.replace(/\/+$/, "") === "/ko");
        await page.locator(".wl-hero").waitFor();
        assert.equal(await page.evaluate(() => window.__pageShowPersisted.includes(true)), true);

        await page.locator(".sidebar").getByRole("link", { name: "엑셀 병합", exact: true }).click();
        await page.waitForFunction(() => location.pathname.replace(/\/+$/, "") === "/ko/tools/excel-merger");
        await page.getByTestId("excel-merger-page").waitFor();
        await page.locator('[data-testid="excel-merger-page"] input[type="file"]').setInputFiles([
          { name: "first.csv", mimeType: "text/csv", buffer: Buffer.from("name,value\nkim,1\n") },
          { name: "second.csv", mimeType: "text/csv", buffer: Buffer.from("name,value\nlee,2\n") },
        ]);
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="excel-file-item"]').length === 2);

        assert.equal(await page.evaluate(() => {
          const event = new Event("beforeunload", { cancelable: true });
          window.dispatchEvent(event);
          return event.defaultPrevented;
        }), true);

        await page.goBack({ waitUntil: "commit" });
        const dialog = page.getByTestId("unsaved-work-dialog");
        await dialog.waitFor({ state: "visible" });
        await page.getByTestId("unsaved-stay").click();
        await dialog.waitFor({ state: "hidden" });
        assert.match(page.url(), /\/ko\/tools\/excel-merger\/?$/);
        assertClean({ external, errors });
      } finally {
        await context.close();
      }
    } finally {
      await bfcacheBrowser.close();
    }
  });

  await test("3-19. 비-가리기 격리 화면(PDF 변환·xls 보존·문서 비교 원본 쪽 보기)에서 KO → EN 전환 시 확인 창 없이 파일과 결과가 유지됨", async () => {
    {
      const { context, page, external, errors } = await setup();
      try {
        await page.goto(`${server.url}/ko/tools/pdf-converter/document-to-pdf/`, { waitUntil: "networkidle" });
        await page.waitForFunction(() => Boolean(document.querySelector('meta[name="worklazy-office-isolation"]'))
          && window.crossOriginIsolated === true);
        await uploadIsolatedSampleDocx(page);
        await page.evaluate(() => { window.__sameDocToken = "pdf-doc"; });
        await page.locator('[data-ui-component="language-switcher"]:visible').selectOption("en");
        await page.waitForURL(/\/en\/tools\/pdf-converter\/document-to-pdf\/?$/);
        assert.equal(await page.locator('[data-testid="unsaved-work-dialog"][open]').count(), 0);
        assert.equal(await page.evaluate(() => window.__sameDocToken), "pdf-doc");
        assert.equal(await page.locator('[data-ui-component="file-list"] strong').count(), 1);
        assert.equal(await page.locator('[data-ui-component="file-list"] strong').innerText(), "sample.docx");
        assertClean({ external, errors });
      } finally {
        await context.close();
      }
    }

    {
      const { context, page, external, errors } = await setup();
      try {
        await page.goto(`${server.url}/ko/tools/excel-merger/xls-preserve/`, { waitUntil: "networkidle" });
        await page.waitForFunction(() => Boolean(document.querySelector('meta[name="worklazy-excel-preserve-isolation"]'))
          && window.crossOriginIsolated === true);
        const xls = await fs.readFile(new URL("./fixtures/document-converters/sample.xls", import.meta.url));
        await page.locator('[data-testid="excel-merger-page"] input[type="file"]').first().setInputFiles({
          name: "sample.xls",
          mimeType: "application/vnd.ms-excel",
          buffer: xls,
        });
        await page.locator('[data-testid="excel-file-status"][data-state="ready"], [data-testid="excel-file-status"][data-state="degradedLegacy"]').first().waitFor({ timeout: 240_000 });
        await page.evaluate(() => { window.__sameDocToken = "xls-doc"; });
        await page.locator('[data-ui-component="language-switcher"]:visible').selectOption("en");
        await page.waitForURL(/\/en\/tools\/excel-merger\/xls-preserve\/?$/);
        assert.equal(await page.locator('[data-testid="unsaved-work-dialog"][open]').count(), 0);
        assert.equal(await page.evaluate(() => window.__sameDocToken), "xls-doc");
        assert.equal(await page.locator('[data-testid="excel-file-item"]').count(), 1);
        assert.equal(await page.locator('[data-testid="excel-file-meta"] strong').innerText(), "sample.xls");
        assertClean({ external, errors });
      } finally {
        await context.close();
      }
    }

    {
      const { context, page, external, errors } = await setup();
      try {
        await page.goto(`${server.url}/ko/tools/document-compare/`, { waitUntil: "networkidle" });
        const sample = await fs.readFile(new URL("./fixtures/document-converters/sample.docx", import.meta.url));
        const rich = await fs.readFile(new URL("./fixtures/document-converters/rich.docx", import.meta.url));
        await page.locator("[data-document-file-column='before'] input[type='file']").setInputFiles({
          name: "sample.docx",
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          buffer: sample,
        });
        await page.locator("[data-document-file-column='after'] input[type='file']").setInputFiles({
          name: "rich.docx",
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          buffer: rich,
        });
        await page.locator('[data-testid="document-action-bar"] [data-ui-component="primary-button"]').click();
        const resultCard = page.getByTestId("document-result-card").first();
        await resultCard.waitFor({ state: "visible", timeout: 120_000 });
        await page.getByTestId("document-view-result").click();
        await page.waitForFunction(() => location.pathname.endsWith("/tools/document-compare/results/1")
          && document.querySelector('[data-testid="document-result-view"]'));
        await page.getByTestId("document-view-mode").getByRole("button", { name: "원본 쪽 보기", exact: true }).click();
        await page.waitForFunction(() => location.pathname === "/ko/tools/document-compare/page-view/"
          && location.search === "?pair=1"
          && window.crossOriginIsolated === true
          && Boolean(document.querySelector('[data-testid="document-result-view"]')));
        await page.evaluate(() => { window.__sameDocToken = "compare-doc"; });
        await page.locator('[data-ui-component="language-switcher"]:visible').selectOption("en");
        await page.waitForFunction(() => location.pathname.replace(/\/+$/, "") === "/en/tools/document-compare/page-view"
          && location.search === "?pair=1");
        assert.equal(await page.locator('[data-testid="unsaved-work-dialog"][open]').count(), 0);
        assert.equal(await page.evaluate(() => window.__sameDocToken), "compare-doc");
        assert.equal(await page.getByTestId("document-expired-result").count(), 0);
        assert.equal((await page.locator("body").innerText()).includes("This comparison result is no longer available"), false);
        assert.equal(await page.getByTestId("document-result-view").isVisible(), true);
        assertClean({ external, errors });
      } finally {
        await context.close();
      }
    }
  });

  await test("3-20. 승낙 이동 중 브라우저 중지로 문서 이동이 취소되면 미저장 작업 보호가 유지됨", async () => {
    const { context, page, external, errors } = await setup({ htmlDelayMs: 1000 });
    try {
      await page.goto(`${server.url}/ko/`, { waitUntil: "networkidle" });
      await page.goto(`${server.url}/ko/tools/pre-send-check/`, { waitUntil: "networkidle" });
      await uploadPreSendSampleDocx(page);
      await page.locator(".sidebar").getByRole("link", { name: "개인정보 가리기", exact: true }).click();
      const dialog = page.getByTestId("unsaved-work-dialog");
      await dialog.waitFor({ state: "visible" });
      // Runtime.evaluate is queued until navigation commits while a document request is intercepted,
      // so window.stop() is armed in-page to run on the navigation-start task before the delayed response arrives.
      const stopAfterNavigationStarts = page.evaluate(() => new Promise(resolve => {
        window.navigation.addEventListener("navigate", () => {
          setTimeout(() => {
            window.stop();
            resolve(true);
          }, 0);
        }, { once: true });
      }));
      const redactorRequest = page.waitForRequest(request =>
        request.isNavigationRequest() && /\/tools\/document-redactor\/?$/.test(new URL(request.url()).pathname));
      await page.getByTestId("unsaved-leave").click({ noWaitAfter: true });
      await redactorRequest;
      await stopAfterNavigationStarts;

      await page.waitForTimeout(1200);
      assert.match(page.url(), /\/ko\/tools\/pre-send-check\/?$/);
      await page.getByTestId("post-action-retention-bar").waitFor({ state: "visible" });
      assert.equal(await page.evaluate(() => {
        const event = new Event("beforeunload", { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
      }), true);

      await page.goBack({ waitUntil: "commit" });
      await dialog.waitFor({ state: "visible" });
      await page.getByTestId("unsaved-stay").click();
      await dialog.waitFor({ state: "hidden" });
      await page.waitForTimeout(1200);
      assert.match(page.url(), /\/ko\/tools\/pre-send-check\/?$/);
      assertClean({ external, errors });
    } finally {
      await context.close();
    }
  });

  await test("4. 규칙 공유 링크 쿼리 즉시 제거 · 깨진 코드 폴백 · 혼합 쿼리 보존", async () => {
    const { context, page, external, errors } = await setup();
    try {
      await page.goto(`${server.url}/ko/tools/pre-send-check/?preset=${validPresetToken}`, { waitUntil: "networkidle" });
      await page.waitForFunction(() => window.location.search === "");
      await page.getByText("공유한 규칙 설정을 적용했습니다.", { exact: true }).waitFor();
      assert.equal(await page.getByText("공유 규칙 링크가 올바르지 않아 기본 규칙을 적용했습니다.", { exact: true }).count(), 0);

      await page.goto(`${server.url}/ko/tools/pre-send-check/?preset=v1.pre-send-check.invalid!!`, { waitUntil: "networkidle" });
      await page.waitForFunction(() => window.location.search === "");
      await page.getByText("공유 규칙 링크가 올바르지 않아 기본 규칙을 적용했습니다.", { exact: true }).waitFor();
      assert.equal(await page.getByText("공유한 규칙 설정을 적용했습니다.", { exact: true }).count(), 0);

      const mixed = `?preset=${validPresetToken}&file=secret-test.hwpx`;
      await page.goto(`${server.url}/ko/tools/pre-send-check/${mixed}`, { waitUntil: "networkidle" });
      await page.getByText("기준일", { exact: false }).first().waitFor();
      assert.equal(await page.evaluate(() => window.location.search), mixed);
      assert.equal(await page.getByText("공유한 규칙 설정을 적용했습니다.", { exact: true }).count(), 0);
      assertClean({ external, errors });
    } finally {
      await context.close();
    }
  });

  await test("5. 홈 재방문자 「내 작업대」 요약(CLS 0 · 카운터 · 첫 방문자 미표시)", async () => {
    const { context, page, external, errors } = await setup({ cls: true });
    try {
      await page.goto(`${server.url}/ko/`, { waitUntil: "networkidle" });
      await page.locator(".wl-hero").waitFor();
      assert.equal(await page.getByTestId("home-personalization").count(), 0);
      assert.equal(await page.getByTestId("home-workdesk-summary").count(), 0);

      await page.evaluate(() => {
        localStorage.setItem("worklazy:utility-stats", JSON.stringify({ v: 1, completedRuns: 3, preflightChecks: 0, issuesCaught: 0, metadataScrubbed: 0, updatedAt: Date.now() }));
        localStorage.setItem("worklazy:work-profile", JSON.stringify({ v: 1, name: "김철수", department: "기획팀", updatedAt: Date.now() }));
      });
      await page.goto(`${server.url}/ko/`, { waitUntil: "networkidle" });
      const summary = page.getByTestId("home-workdesk-summary");
      await summary.waitFor({ state: "visible" });
      assert.ok((await summary.innerText()).includes("이 브라우저에서 마친 작업 3건"));
      assert.equal(await summary.locator("[data-favorite-tool]").count(), 0);
      await page.waitForFunction(() => window.__summaryGeometry.length >= 12);
      const geometry = await page.evaluate(() => ({ frames: window.__summaryGeometry, shifts: window.__clsShifts }));
      assert.equal(geometry.frames.length, 12);
      assert.equal(geometry.shifts.filter(shift => !shift.hadRecentInput).reduce((total, shift) => total + shift.value, 0), 0, JSON.stringify(geometry.shifts));
      assert.ok(geometry.frames.every(frame => Math.abs(frame.y - geometry.frames[0].y) < 1 && Math.abs(frame.height - geometry.frames[0].height) < 1), JSON.stringify(geometry.frames));
      assertClean({ external, errors });
    } finally {
      await context.close();
    }
  });

  await test("6. JSON 백업 내보내기 · 미리보기 후 복원 · 개인정보 화면 모두 지우기", async () => {
    const seedProfile = { v: 1, name: "김철수", department: "기획팀", watermarkText: "내부용 문서", hireDate: "2022-03-02", updatedAt: 1 };
    const seedStats = { v: 1, completedRuns: 4, preflightChecks: 0, issuesCaught: 0, metadataScrubbed: 0, updatedAt: 1 };
    const { context, page, external, errors } = await setup({ seed: { "worklazy:work-profile": JSON.stringify(seedProfile), "worklazy:utility-stats": JSON.stringify(seedStats) } });
    try {
      await page.goto(`${server.url}/ko/`, { waitUntil: "networkidle" });
      const drawer = await openDrawer(page);
      await selectDrawerTab(drawer, "백업");
      const downloadPromise = page.waitForEvent("download");
      await drawer.getByRole("button", { name: "JSON 내려받기", exact: true }).click();
      const download = await downloadPromise;
      const backupPath = `${output}/workdesk-backup.json`;
      await download.saveAs(backupPath);
      const backup = JSON.parse(await fs.readFile(backupPath, "utf8"));
      assert.equal(backup.v, 1);
      assert.equal(backup.profile.name, "김철수");
      assert.equal(backup.utilityStats.completedRuns, 4);

      await drawer.getByRole("button", { name: "이 브라우저에 저장한 내 정보 모두 지우기", exact: true }).click();
      const confirm = page.getByTestId("confirmation-dialog");
      await confirm.waitFor({ state: "visible" });
      await confirm.getByRole("button", { name: "모두 지우기", exact: true }).click();
      assert.deepEqual(await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), storageKeys), storageKeys.map(() => null));

      await drawer.locator('input[type="file"]').setInputFiles(backupPath);
      await drawer.getByText("백업 미리보기", { exact: true }).waitFor();
      assert.equal(await drawer.getByText("프로필 항목: 4개", { exact: true }).count(), 1);
      await drawer.getByRole("button", { name: "복원 적용", exact: true }).click();
      await drawer.getByText("백업을 복원했습니다.", { exact: true }).waitFor();
      assert.equal(JSON.parse(await page.evaluate(key => localStorage.getItem(key), "worklazy:work-profile")).name, "김철수");
      await closeDrawer(page);

      await page.goto(`${server.url}/ko/privacy/`, { waitUntil: "networkidle" });
      await page.getByTestId("privacy-work-desk").getByRole("button", { name: "내 작업대·프로필 저장 정보 모두 지우기", exact: true }).click();
      await page.getByTestId("privacy-work-desk").getByRole("status").waitFor();
      assert.deepEqual(await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), storageKeys), storageKeys.map(() => null));
      assertClean({ external, errors });
    } finally {
      await context.close();
    }
  });
} finally {
  await browser.close();
  await server.close();
  await outputDir.cleanup();
}
