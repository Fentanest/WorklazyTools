import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { chromium } from "playwright";

import { startOwnedPreview, stopOwnedPreview } from "./helpers/owned-preview.mjs";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, "..");
const port = Number.parseInt(process.env.W3_SMOKE_PORT || "4377", 10);
const baseUrl = `http://127.0.0.1:${port}`;
const captureDir = process.env.W3_CAPTURE_DIR ? path.resolve(process.env.W3_CAPTURE_DIR) : undefined;
const chromeExecutable = process.env.CHROME_EXECUTABLE || "/usr/bin/google-chrome";

function createWavBuffer({ durationSeconds, sampleRate, channels, frequency }) {
  const sampleCount = Math.round(durationSeconds * sampleRate);
  const dataBytes = sampleCount * channels * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const writeAscii = (offset, str) => {
    for (let i = 0; i < str.length; i += 1) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataBytes, true);
  let offset = 44;
  for (let i = 0; i < sampleCount; i += 1) {
    const val = Math.sin((2 * Math.PI * frequency * i) / sampleRate) * 0.4;
    const int16 = Math.round(val * 0x7fff);
    for (let c = 0; c < channels; c += 1) {
      view.setInt16(offset, int16, true);
      offset += 2;
    }
  }
  return Buffer.from(buffer);
}

async function createPiiTextPdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.drawText("Confidential Client Record", { x: 60, y: 760, size: 16, font });
  page.drawText("RRN: 900101-1234567", { x: 60, y: 710, size: 12, font });
  page.drawText("Phone: 010-1234-5678", { x: 60, y: 680, size: 12, font });
  page.drawText("Email: tester@example.com", { x: 60, y: 650, size: 12, font });
  page.drawText("Card: 4111-1111-1111-1111", { x: 60, y: 620, size: 12, font });
  return Buffer.from(await doc.save());
}

async function createScannedPdfNoText() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 300]);
  page.drawRectangle({ x: 40, y: 120, width: 320, height: 60, color: rgb(0.9, 0.9, 0.9) });
  return Buffer.from(await doc.save());
}

async function extractPdfText(pdfBytes) {
  const task = pdfjs.getDocument({
    data: new Uint8Array(pdfBytes),
    useWorkerFetch: false,
    isEvalSupported: false,
    verbosity: 0,
    standardFontDataUrl: new URL("../node_modules/pdfjs-dist/standard_fonts/", import.meta.url).href,
  });
  const doc = await task.promise;
  try {
    let text = "";
    for (let i = 1; i <= doc.numPages; i += 1) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      text += content.items.map((item) => ("str" in item ? item.str : "")).join("");
      await page.cleanup();
    }
    return { numPages: doc.numPages, text };
  } finally {
    await task.destroy();
  }
}

function parseTimecodeSeconds(text) {
  const match = text.match(/(\d{2}):(\d{2}):(\d{2})\.(\d{3})/);
  if (!match) return Number.NaN;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 1000;
}

const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "worklazy-w3-audio-redact-"));
if (captureDir) await fs.mkdir(captureDir, { recursive: true });

let server;
let browser;
try {
  const clipA = path.join(tempDir, "clip-a.wav");
  const clipB = path.join(tempDir, "clip-b.wav");
  const piiPdf = path.join(tempDir, "pii-sample.pdf");
  const scanPdf = path.join(tempDir, "scan-no-text.pdf");
  await fs.writeFile(clipA, createWavBuffer({ durationSeconds: 1.0, sampleRate: 8000, channels: 1, frequency: 440 }));
  await fs.writeFile(clipB, createWavBuffer({ durationSeconds: 1.0, sampleRate: 16000, channels: 2, frequency: 660 }));
  await fs.writeFile(piiPdf, await createPiiTextPdf());
  await fs.writeFile(scanPdf, await createScannedPdfNoText());

  server = await startOwnedPreview({ repositoryRoot: repoRoot, port, readinessPath: "/ko/tools/audio-studio/" });
  browser = await chromium.launch({ executablePath: chromeExecutable, headless: true, args: ["--no-sandbox"] });

  const externalRequests = [];
  const pageErrors = [];
  const consoleErrors = [];

  const createIsolatedContext = async () => {
    const context = await browser.newContext({ viewport: { width: 1365, height: 900 }, acceptDownloads: true, serviceWorkers: "block" });
    await context.route("**/*", (route) => {
      const url = route.request().url();
      if (url.startsWith(`${baseUrl}/`) || url.startsWith("data:") || url.startsWith("blob:")) return route.continue();
      externalRequests.push(url);
      return route.abort();
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => pageErrors.push(String(error)));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    return { context, page };
  };

  // =========================================================================
  // 1. AUDIO STUDIO E2E
  // =========================================================================
  {
    const { context, page } = await createIsolatedContext();
    try {
      await page.addInitScript(() => {
        const origCreate = URL.createObjectURL.bind(URL);
        window.__audioBlobCreations = [];
        URL.createObjectURL = (obj) => {
          window.__audioBlobCreations.push(obj instanceof Blob ? obj.type : typeof obj);
          return origCreate(obj);
        };
      });
      await page.goto(`${baseUrl}/ko/tools/audio-studio/`, { waitUntil: "domcontentloaded" });
      await page.locator('[data-testid="audio-generate-sample"]').waitFor({ state: "visible", timeout: 30_000 });

      // Generate sample audio (zero WAV blob preview creation!)
      await page.locator('[data-testid="audio-generate-sample"]').click();
      await page.locator(".audio-waveform").waitFor({ state: "visible", timeout: 15_000 });
      await page.waitForFunction(() => {
        const host = document.querySelector(".audio-waveform");
        const shadow = host?.firstElementChild?.shadowRoot;
        return Boolean(shadow?.querySelector("canvas"));
      }, { timeout: 15_000 });

      const initialDuration = parseTimecodeSeconds(await page.locator(".audio-timecode small").innerText());
      assert.equal(Math.abs(initialDuration - 3.2) < 0.02, true, `Expected ~3.2s sample duration, got ${initialDuration}`);

      const blobsOnSample = await page.evaluate(() => window.__audioBlobCreations.slice());
      assert.equal(blobsOnSample.filter((type) => type === "audio/wav").length, 0, "WaveSurfer PCM load must not create audio/wav preview blobs");

      // Keyboard navigation shortcuts & editable input guard
      await page.locator("h1").click();
      await page.keyboard.press("End");
      assert.equal(Math.abs(parseTimecodeSeconds(await page.locator(".audio-timecode strong").innerText()) - 3.2) < 0.02, true);
      await page.keyboard.press("Home");
      assert.equal(parseTimecodeSeconds(await page.locator(".audio-timecode strong").innerText()), 0);
      await page.keyboard.press("ArrowRight");
      assert.equal(Math.abs(parseTimecodeSeconds(await page.locator(".audio-timecode strong").innerText()) - 1.0) < 0.05, true);

      const startInput = page.locator(".audio-selection-panel input[type='number']").first();
      await startInput.focus();
      await page.keyboard.press("Home");
      assert.equal(Math.abs(parseTimecodeSeconds(await page.locator(".audio-timecode strong").innerText()) - 1.0) < 0.05, true, "Home inside number input must not move playhead");
      await page.locator("h1").click();

      // Silence removal + Undo
      const silenceSummary = await page.locator('[data-testid="audio-silence-summary"]').innerText();
      assert.match(silenceSummary, /1/);
      await page.locator('[data-testid="audio-remove-silence"]').click();
      await page.waitForFunction(() => {
        const text = document.querySelector(".audio-timecode small")?.textContent || "";
        const m = text.match(/(\d{2}):(\d{2}):(\d{2})\.(\d{3})/);
        if (!m) return false;
        const sec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
        return sec > 1.5 && sec < 2.6;
      }, { timeout: 15_000 });
      const afterSilence = parseTimecodeSeconds(await page.locator(".audio-timecode small").innerText());
      assert.equal(afterSilence < 2.6, true, `Expected silence removal to shorten audio, got ${afterSilence}`);

      const blobsAfterEdit = await page.evaluate(() => window.__audioBlobCreations.filter((type) => type === "audio/wav").length);
      assert.equal(blobsAfterEdit, 0, "Editing PCM must not create audio/wav preview blobs");

      // Undo via Ctrl+Z restores 3.2s
      await page.keyboard.press("Control+z");
      await page.waitForFunction(() => {
        const text = document.querySelector(".audio-timecode small")?.textContent || "";
        return text.includes("00:00:03.200");
      }, { timeout: 10_000 });

      // Pitch-preserving speed (1.5x via FFmpeg atempo) + Undo
      await page.locator('[data-testid="audio-speed-preset-1.5"]').click();
      await page.locator('[data-testid="audio-apply-speed"]').click();
      await page.waitForFunction(() => {
        const text = document.querySelector(".audio-timecode small")?.textContent || "";
        const m = text.match(/(\d{2}):(\d{2}):(\d{2})\.(\d{3})/);
        if (!m) return false;
        const sec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
        return sec > 1.9 && sec < 2.35;
      }, { timeout: 60_000 });
      const afterSpeed = parseTimecodeSeconds(await page.locator(".audio-timecode small").innerText());
      assert.equal(afterSpeed > 1.9 && afterSpeed < 2.35, true, `Expected ~2.13s after 1.5x speed, got ${afterSpeed}`);

      if (captureDir) {
        await page.screenshot({ path: path.join(captureDir, "audio-studio-editor.png"), fullPage: true });
      }

      // Multi-clip upload, reorder, crossfade merge
      await page.locator('[data-tool-page="audio-studio"] input[type="file"]').first().setInputFiles([clipA, clipB]);
      await page.locator('[data-testid="audio-clip-item"]').nth(1).waitFor({ state: "visible", timeout: 15_000 });
      const namesBefore = await page.locator('[data-testid="audio-clip-item"] strong').allInnerTexts();
      assert.deepEqual(namesBefore, ["clip-a.wav", "clip-b.wav"]);
      // Move clip-a down using keyboard-accessible button
      await page.locator('[data-testid="audio-clip-item"]').first().locator("button").nth(1).click();
      const namesAfter = await page.locator('[data-testid="audio-clip-item"] strong').allInnerTexts();
      assert.deepEqual(namesAfter, ["clip-b.wav", "clip-a.wav"]);
      await page.locator('[data-testid="audio-merge-clips"]').click();
      await page.waitForFunction(() => {
        const text = document.querySelector(".audio-timecode small")?.textContent || "";
        const m = text.match(/(\d{2}):(\d{2}):(\d{2})\.(\d{3})/);
        if (!m) return false;
        const sec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
        return sec > 1.4 && sec < 1.65;
      }, { timeout: 15_000 });

      // Export WAV, M4A, FLAC and verify actual magic bytes
      const exportFormatAndVerify = async (labelPattern, expectedExt, verifyMagic) => {
        const formatBtn = page.locator(".audio-export-settings button", { hasText: labelPattern }).first();
        await formatBtn.click();
        const [download] = await Promise.all([
          page.waitForEvent("download", { timeout: 60_000 }),
          page.locator('[data-testid="audio-export-actions"] button').click(),
        ]);
        assert.equal(download.suggestedFilename().endsWith(expectedExt), true, `Expected ${expectedExt}, got ${download.suggestedFilename()}`);
        const savedPath = path.join(tempDir, download.suggestedFilename());
        await download.saveAs(savedPath);
        const bytes = await fs.readFile(savedPath);
        assert.equal(bytes.length > 100, true, `${expectedExt} export must be non-empty (${bytes.length})`);
        verifyMagic(bytes);
      };

      await exportFormatAndVerify(/WAV/i, ".wav", (bytes) => {
        assert.equal(bytes.subarray(0, 4).toString("ascii"), "RIFF");
        assert.equal(bytes.subarray(8, 12).toString("ascii"), "WAVE");
      });
      await exportFormatAndVerify(/M4A/i, ".m4a", (bytes) => {
        assert.equal(bytes.subarray(4, 8).toString("ascii"), "ftyp");
      });
      await exportFormatAndVerify(/FLAC/i, ".flac", (bytes) => {
        assert.equal(bytes.subarray(0, 4).toString("ascii"), "fLaC");
      });

      // Mic permission denied error notice
      await page.evaluate(() => {
        Object.defineProperty(navigator, "mediaDevices", {
          configurable: true,
          value: {
            getUserMedia: () => Promise.reject(new DOMException("Permission denied", "NotAllowedError")),
          },
        });
      });
      await page.locator('[data-testid="audio-record-toggle"]').click();
      const alertText = await page.locator('[role="alert"]').first().innerText();
      assert.match(alertText, /마이크 권한|권한/);

      console.log("PASS audio-studio E2E (sample, PCM zero-wav-blob, keyboard, silence+undo, 1.5x atempo, multi-clip reorder+merge, WAV/M4A/FLAC export, mic denied notice)");
    } finally {
      await context.close();
    }
  }

  // =========================================================================
  // 2. DOCUMENT REDACTOR E2E
  // =========================================================================
  {
    const { context, page } = await createIsolatedContext();
    try {
      await page.goto(`${baseUrl}/ko/tools/document-redactor/`, { waitUntil: "domcontentloaded" });
      const fileInput = page.locator('[data-tool-page="document-redactor"] input[type="file"]');
      await fileInput.waitFor({ state: "attached", timeout: 60_000 });
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-tool-page="document-redactor"] input[type="file"]');
        return Boolean(el && !el.disabled);
      }, { timeout: 60_000 });

      // Upload text PDF with 4 PII items
      await fileInput.setInputFiles(piiPdf);
      await page.locator(".redactor-preview-canvas").waitFor({ state: "visible", timeout: 30_000 });

      // Run PII scan
      await page.locator('[data-testid="redactor-scan-pii"]').click();
      await page.locator('[data-testid="redactor-pii-list"]').waitFor({ state: "visible", timeout: 30_000 });

      // CRITICAL: NO auto-burn / NO auto-applied masks!
      assert.equal(await page.locator(".redactor-mask").count(), 0, "PII scan must never auto-apply masks");
      assert.equal(await page.locator('[data-testid="redactor-run"] button').isDisabled(), true, "Export must remain disabled before manual confirmation");

      // Check 4 suggestions & masked previews (zero plaintext leakage in DOM!)
      const piiItems = page.locator('[data-testid="redactor-pii-list"] li');
      assert.equal(await piiItems.count(), 4);
      const listText = await page.locator('[data-testid="redactor-pii-list"]').innerText();
      assert.equal(listText.includes("900101-1******"), true);
      assert.equal(listText.includes("010-****-5678"), true);
      assert.equal(listText.includes("te***@example.com"), true);
      assert.equal(listText.includes("4111-****-****-1111"), true);

      const fullBodyText = await page.evaluate(() => document.body.innerText);
      for (const raw of ["900101-1234567", "010-1234-5678", "tester@example.com", "4111-1111-1111-1111"]) {
        assert.equal(fullBodyText.includes(raw), false, `Raw PII leaked in DOM: ${raw}`);
      }

      // Keyboard navigation in listbox -> highlight appears on canvas
      await page.locator('[data-testid="redactor-pii-list"]').focus();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await page.locator(".redactor-pii-highlight").waitFor({ state: "visible", timeout: 5_000 });

      if (captureDir) {
        await page.screenshot({ path: path.join(captureDir, "document-redactor-pii-review.png"), fullPage: true });
      }

      // Explicit user select-all + explicit apply button
      await page.locator(".redactor-pii-select-all input[type='checkbox']").check();
      await page.locator('[data-testid="redactor-apply-pii"]').click();
      assert.equal(await page.locator(".redactor-mask").count(), 4, "Explicit apply must add 4 masks");
      assert.equal(await page.locator('[data-testid="redactor-apply-pii"]').isDisabled(), true, "Re-applying same suggestions must be disabled");

      // Check confirm & run pixel-burn export
      await page.locator('[data-testid="redactor-confirm"]').check();
      await page.locator('[data-testid="redactor-run"] button').click();
      const downloadLink = page.locator(".redactor-download").first();
      await downloadLink.waitFor({ state: "visible", timeout: 60_000 });

      // Download burned PDF via real user click and verify 0 text / 0 PII survival
      const [download] = await Promise.all([
        page.waitForEvent("download", { timeout: 30_000 }),
        downloadLink.click(),
      ]);
      const burnedPath = path.join(tempDir, download.suggestedFilename());
      await download.saveAs(burnedPath);
      const burnedBuffer = await fs.readFile(burnedPath);
      const extracted = await extractPdfText(burnedBuffer);
      assert.equal(extracted.numPages, 1);
      assert.equal(extracted.text.trim(), "", `Burned PDF must have 0 extractable text, got: ${extracted.text}`);
      const rawLatin = burnedBuffer.toString("latin1");
      for (const raw of ["900101-1234567", "010-1234-5678", "tester@example.com", "4111-1111-1111-1111"]) {
        assert.equal(rawLatin.includes(raw), false, `Raw PII bytes leaked in output PDF: ${raw}`);
      }

      if (captureDir) {
        await page.screenshot({ path: path.join(captureDir, "document-redactor-applied.png"), fullPage: true });
      }

      // Scanned PDF (no text layer) -> append as doc 2, select doc 2, then scan -> honest notice
      await fileInput.setInputFiles(scanPdf);
      const doc2Btn = page.locator(".redactor-document-list li").nth(1).locator("button").first();
      await doc2Btn.waitFor({ state: "visible", timeout: 30_000 });
      await doc2Btn.click();
      await page.locator(".redactor-preview-canvas").waitFor({ state: "visible", timeout: 30_000 });
      await page.locator('[data-testid="redactor-scan-pii"]').click();
      await page.waitForFunction(() => document.body.innerText.includes("텍스트 레이어가 없는 문서"), { timeout: 30_000 });
      assert.equal(await page.locator('[data-testid="redactor-pii-list"]').count(), 0);

      console.log("PASS document-redactor E2E (review-only PII scan, zero plaintext DOM, keyboard highlight, explicit apply, pixel-burn 0 text survival, scanned PDF notice)");
    } finally {
      await context.close();
    }
  }

  assert.deepEqual(externalRequests, [], `Unexpected external requests: ${externalRequests.join(", ")}`);
  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("\n")}`);
  assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join("\n")}`);
  console.log("ALL W3 AUDIO + REDACTOR BROWSER UX SMOKE CHECKS PASSED");
} finally {
  if (browser) await browser.close();
  if (server) await stopOwnedPreview(server);
  await fs.rm(tempDir, { recursive: true, force: true });
}
