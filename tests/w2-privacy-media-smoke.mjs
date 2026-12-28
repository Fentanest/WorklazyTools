import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { PDFDocument } from "pdf-lib";
import ExifReader from "exifreader";
import { startRecoveryServer } from "./recovery-server.mjs";

const server = process.env.TEST_BASE_URL ? null : await startRecoveryServer({ root: "dist" });
const base = process.env.TEST_BASE_URL || server.url;
const capDir = process.env.QA_CAPTURE_DIR || "";
if (capDir) await fs.mkdir(capDir, { recursive: true });

function makeExifJpeg(rawJpegBytes, orientation = 1) {
  const b = Buffer.from(rawJpegBytes);
  const parts = [b.subarray(0, 2)];
  let at = 2;
  while (at < b.length) {
    const marker = b[at + 1];
    if (marker === 0xda) { parts.push(b.subarray(at)); break; }
    const len = b.readUInt16BE(at + 2);
    if (marker !== 0xe1 && marker !== 0xe2) parts.push(b.subarray(at, at + 2 + len));
    at += 2 + len;
  }
  const tiff = Buffer.alloc(320);
  tiff.write("MM", 0);
  tiff.writeUInt16BE(42, 2);
  tiff.writeUInt32BE(8, 4);
  tiff.writeUInt16BE(5, 8);
  let e = 10;
  let dataOff = 10 + 5 * 12 + 4;
  const writeAscii = (tag, str) => {
    const buf = Buffer.from(str + "\0", "ascii");
    tiff.writeUInt16BE(tag, e); tiff.writeUInt16BE(2, e + 2); tiff.writeUInt32BE(buf.length, e + 4); tiff.writeUInt32BE(dataOff, e + 8);
    buf.copy(tiff, dataOff); dataOff += buf.length + (buf.length & 1); e += 12;
  };
  writeAscii(0x010f, "Canon");
  writeAscii(0x0110, "EOS R5");
  tiff.writeUInt16BE(0x0112, e); tiff.writeUInt16BE(3, e + 2); tiff.writeUInt32BE(1, e + 4); tiff.writeUInt16BE(orientation, e + 8); e += 12;
  writeAscii(0x0132, "2026:12:22 10:00:00");
  const gpsIfdOff = dataOff;
  tiff.writeUInt16BE(0x8825, e); tiff.writeUInt16BE(4, e + 2); tiff.writeUInt32BE(1, e + 4); tiff.writeUInt32BE(gpsIfdOff, e + 8); e += 12;
  tiff.writeUInt32BE(0, e);
  let g = gpsIfdOff;
  tiff.writeUInt16BE(4, g); g += 2;
  let gData = g + 4 * 12 + 4;
  tiff.writeUInt16BE(0x0001, g); tiff.writeUInt16BE(2, g + 2); tiff.writeUInt32BE(2, g + 4); tiff.write("N\0", g + 8); g += 12;
  tiff.writeUInt16BE(0x0002, g); tiff.writeUInt16BE(5, g + 2); tiff.writeUInt32BE(3, g + 4); tiff.writeUInt32BE(gData, g + 8);
  tiff.writeUInt32BE(37, gData); tiff.writeUInt32BE(1, gData + 4); tiff.writeUInt32BE(30, gData + 8); tiff.writeUInt32BE(1, gData + 12); tiff.writeUInt32BE(0, gData + 16); tiff.writeUInt32BE(1, gData + 20);
  gData += 24; g += 12;
  tiff.writeUInt16BE(0x0003, g); tiff.writeUInt16BE(2, g + 2); tiff.writeUInt32BE(2, g + 4); tiff.write("E\0", g + 8); g += 12;
  tiff.writeUInt16BE(0x0004, g); tiff.writeUInt16BE(5, g + 2); tiff.writeUInt32BE(3, g + 4); tiff.writeUInt32BE(gData, g + 8);
  tiff.writeUInt32BE(127, gData); tiff.writeUInt32BE(1, gData + 4); tiff.writeUInt32BE(0, gData + 8); tiff.writeUInt32BE(1, gData + 12); tiff.writeUInt32BE(0, gData + 16); tiff.writeUInt32BE(1, gData + 20);
  gData += 24; g += 12;
  tiff.writeUInt32BE(0, g);
  const tiffTrim = tiff.subarray(0, gData);
  const app1Payload = Buffer.concat([Buffer.from("Exif\0\0", "ascii"), tiffTrim]);
  const app1 = Buffer.alloc(4 + app1Payload.length);
  app1[0] = 0xff; app1[1] = 0xe1; app1.writeUInt16BE(app1Payload.length + 2, 2); app1Payload.copy(app1, 4);
  const iccPayload = Buffer.concat([Buffer.from("ICC_PROFILE\0", "ascii"), Buffer.from([1, 1, 0xaa, 0xbb, 0xcc, 0xdd])]);
  const app2 = Buffer.alloc(4 + iccPayload.length);
  app2[0] = 0xff; app2[1] = 0xe2; app2.writeUInt16BE(iccPayload.length + 2, 2); iccPayload.copy(app2, 4);
  return Buffer.concat([parts[0], app1, app2, ...parts.slice(1)]);
}

const truncatedHeicHeaderOnly = Buffer.from([0,0,0,24, 0x66,0x74,0x79,0x70, 0x68,0x65,0x69,0x63, 0,0,0,0, 0x6d,0x69,0x66,0x31, 0x68,0x65,0x69,0x63]);

const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await context.route("**/*", (route) => {
  const u = new URL(route.request().url());
  return /^https?:$/.test(u.protocol) && u.origin !== base ? route.abort() : route.continue();
});
await context.addInitScript(() => { window.__WORKLAZY_MOCK_PROVIDERS__ = true; });
const page = await context.newPage();
page.setDefaultTimeout(30000);
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e)));

async function snap(name) {
  if (!capDir) return;
  await page.screenshot({ path: path.join(capDir, name), fullPage: true });
}
async function checkNoOverflow(label) {
  const ov = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  assert.equal(ov, false, `horizontal overflow detected on ${label}`);
}

try {
  await page.goto(`${base}/ko/tools/image-privacy/`, { waitUntil: "networkidle" });
  const fixtures = await page.evaluate(async () => {
    const mk = async (mime, colorA, colorB, w = 200, h = 120) => {
      const c = document.createElement("canvas"); c.width = w; c.height = h;
      const x = c.getContext("2d"); x.fillStyle = colorA; x.fillRect(0, 0, w / 2, h); x.fillStyle = colorB; x.fillRect(w / 2, 0, w / 2, h);
      const blob = await new Promise((r) => c.toBlob(r, mime, 0.92));
      return Array.from(new Uint8Array(await blob.arrayBuffer()));
    };
    return {
      jpeg: await mk("image/jpeg", "#e11d48", "#2563eb"),
      webp: await mk("image/webp", "#16a34a", "#eab308"),
      pngA: await mk("image/png", "#0ea5e9", "#f97316", 160, 100),
      pngB: await mk("image/png", "#0ea5e9", "#9333ea", 160, 100),
      pngC: await mk("image/png", "#14b8a6", "#ef4444", 160, 100),
    };
  });
  const exifJpeg = makeExifJpeg(fixtures.jpeg, 1);
  const rotatedExifJpeg = makeExifJpeg(fixtures.jpeg, 6);
  const webpBuf = Buffer.from(fixtures.webp);
  const pngABuf = Buffer.from(fixtures.pngA);
  const pngBBuf = Buffer.from(fixtures.pngB);
  const pngCBuf = Buffer.from(fixtures.pngC);

  const beforeTags = ExifReader.load(exifJpeg, { expanded: true });
  assert.ok(beforeTags.gps?.Latitude, "fixture must have GPS");
  assert.equal(beforeTags.exif?.Make?.description, "Canon");

  // 1. IMAGE PRIVACY E2E
  {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${base}/ko/tools/image-privacy/`, { waitUntil: "networkidle" });
    await page.locator("input[type='file']").setInputFiles([
      { name: "IMG_20261222_143022.jpg", mimeType: "image/jpeg", buffer: exifJpeg },
      { name: "rotated.jpg", mimeType: "image/jpeg", buffer: rotatedExifJpeg },
    ]);
    await page.getByTestId("image-privacy-diagnostic").waitFor();
    await page.waitForFunction(() => document.querySelector("[data-testid='image-privacy-diagnostic']")?.textContent?.includes("Canon"));
    const diagText = await page.getByTestId("image-privacy-diagnostic").innerText();
    assert.match(diagText, /37\.5/);
    assert.match(diagText, /Canon/);
    assert.equal(await page.getByTestId("image-privacy-orientation").isVisible(), true);
    await page.getByTestId("privacy-diagnostic-toggle-0").click();
    assert.equal(await page.getByTestId("privacy-diagnostic-toggle-0").getAttribute("aria-expanded"), "true");
    await page.getByTestId("privacy-diagnostic-details-0").waitFor();
    await checkNoOverflow("image-privacy-diagnostic-desktop");
    await snap("01-image-privacy-diagnostic-desktop.png");

    await page.getByTestId("privacy-remove-1").click();
    await page.getByTestId("image-privacy-anonymize").check();
    await page.locator("[data-tool-page='image-privacy'] [data-ui-component='primary-button']").click();
    await page.getByTestId("image-privacy-result").waitFor();
    assert.equal(await page.getByTestId("privacy-send-to-image").isEnabled(), true);
    assert.equal(await page.getByTestId("privacy-send-to-redactor").isEnabled(), true);
    const downloadEl = page.locator("a[download]");
    assert.equal(await downloadEl.getAttribute("download"), "photo-01.jpg");
    const cleanedB64 = await downloadEl.evaluate(async (a) => {
      const blob = await (await fetch(a.href)).blob();
      return new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result.split(",")[1]); r.readAsDataURL(blob); });
    });
    const cleanedBuf = Buffer.from(cleanedB64, "base64");
    const afterTags = ExifReader.load(cleanedBuf, { expanded: true });
    assert.equal(afterTags.gps, undefined);
    assert.equal(afterTags.exif, undefined);
    assert.ok(cleanedBuf.includes(Buffer.from("ICC_PROFILE\0")));
    await checkNoOverflow("image-privacy-result-desktop");
    await snap("02-image-privacy-result-desktop.png");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => { document.documentElement.dataset.theme = "dark-coral"; document.documentElement.classList.add("dark"); });
    await checkNoOverflow("image-privacy-result-mobile-390-dark");
    await snap("03-image-privacy-result-mobile-dark.png");
    await page.setViewportSize({ width: 320, height: 700 });
    await checkNoOverflow("image-privacy-result-mobile-320");
    await page.evaluate(() => { document.documentElement.dataset.theme = "light-coral"; document.documentElement.classList.remove("dark"); });

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByTestId("image-privacy-clear-all").click();
    await page.locator("input[type='file']").setInputFiles({ name: "truncated-iphone.heic", mimeType: "image/heic", buffer: truncatedHeicHeaderOnly });
    await page.getByTestId("image-privacy-diagnostic").waitFor();
    await page.locator("[data-tool-page='image-privacy'] [data-ui-component='primary-button']").click();
    const privacyHeicAlert = page.locator("[role='alert']").filter({ hasText: /HEIC/ });
    await privacyHeicAlert.waitFor();
    assert.match(await privacyHeicAlert.innerText(), /HEIC|변환하지 못했습니다|could not convert/i);
    console.log("PASS 1. image-privacy E2E");
  }

  // 2. IMAGE COMPARE Ctrl+V E2E
  {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${base}/ko/tools/image-compare/`, { waitUntil: "networkidle" });
    const dispatchPaste = async (bytes, name) => {
      await page.evaluate(({ arr, name }) => {
        const dt = new DataTransfer();
        dt.items.add(new File([new Uint8Array(arr)], name, { type: "image/png" }));
        const evt = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(evt, "clipboardData", { value: dt });
        document.dispatchEvent(evt);
      }, { arr: [...bytes], name });
    };
    await dispatchPaste(pngABuf, "shot1.png");
    await page.waitForFunction(() => (document.querySelector("[data-testid='image-compare-paste-status']")?.textContent || "").length > 0);
    await dispatchPaste(pngBBuf, "shot2.png");
    await page.waitForFunction(() => !document.querySelector("[data-testid='image-compare-run']")?.disabled);
    const pasteBtnBox = await page.getByTestId("image-compare-paste-left").boundingBox();
    assert.ok(pasteBtnBox && pasteBtnBox.height >= 40);
    await page.getByTestId("image-compare-run").click();
    await page.getByTestId("image-result").waitFor();
    await page.getByRole("button", { name: /변경본|우측|Right/ }).first().click();
    await dispatchPaste(pngCBuf, "shot3.png");
    await page.waitForFunction(() => (document.querySelector("[data-handoff-order]")?.textContent || "").includes("compare-right-"));
    await checkNoOverflow("image-compare-desktop");
    await snap("04-image-compare-paste-desktop.png");
    await page.setViewportSize({ width: 390, height: 844 });
    await checkNoOverflow("image-compare-mobile-390");
    await snap("05-image-compare-paste-mobile.png");
    console.log("PASS 2. image-compare Ctrl+V E2E");
  }

  // 3. PDF IMAGE PANEL E2E
  {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${base}/ko/tools/pdf-converter/image-to-pdf/`, { waitUntil: "networkidle" });
    await page.locator("input[type='file']").setInputFiles({ name: "sample.webp", mimeType: "image/webp", buffer: webpBuf });
    await page.waitForFunction(() => document.querySelectorAll("[data-image-status='ready']").length === 1);
    await page.getByRole("button", { name: "Letter", exact: true }).click();
    await page.getByTestId("image-pdf-orientation").selectOption("landscape");
    await page.getByTestId("image-pdf-margin").selectOption("narrow");
    await page.getByTestId("image-pdf-fit").selectOption("cover");
    await page.getByRole("button", { name: "PDF 만들기", exact: true }).click();
    await page.getByTestId("pdf-download").waitFor();
    const pdfB64 = await page.getByTestId("pdf-download").evaluate(async (a) => {
      const blob = await (await fetch(a.href)).blob();
      return new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result.split(",")[1]); r.readAsDataURL(blob); });
    });
    const doc = await PDFDocument.load(Buffer.from(pdfB64, "base64"));
    assert.equal(doc.getPageCount(), 1);
    const size = doc.getPages()[0].getSize();
    assert.ok(Math.abs(size.width - 792) < 0.5 && Math.abs(size.height - 612) < 0.5);
    await checkNoOverflow("pdf-image-desktop");
    await snap("06-pdf-image-webp-options-desktop.png");
    await page.setViewportSize({ width: 390, height: 844 });
    await checkNoOverflow("pdf-image-mobile-390");
    await snap("07-pdf-image-webp-options-mobile.png");

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByTestId("image-pdf-send-to-organize").click();
    const leaveBtn = page.getByTestId("unsaved-leave");
    try { await leaveBtn.waitFor({ state: "visible", timeout: 2000 }); await leaveBtn.click(); } catch {}
    await page.waitForURL("**/tools/pdf-editor*");
    await page.locator(".pdf-page-card").first().waitFor({ timeout: 20000 });
    assert.equal(await page.locator(".pdf-page-card").count(), 1);

    await page.goto(`${base}/ko/tools/pdf-converter/image-to-pdf/`, { waitUntil: "networkidle" });
    await page.locator("input[type='file']").setInputFiles({ name: "truncated-photo.heic", mimeType: "image/heic", buffer: truncatedHeicHeaderOnly });
    await page.getByTestId("pdf-error").waitFor();
    assert.match(await page.getByTestId("pdf-error").innerText(), /HEIC/);
    console.log("PASS 3. PdfImagePanel WebP/layout/handoff/HEIC E2E");
  }

  // 4. IMAGE STUDIO E2E
  {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${base}/ko/tools/image-studio/`, { waitUntil: "networkidle" });
    const toggle = page.getByTestId("image-export-strip-metadata");
    await toggle.waitFor();
    assert.equal(await toggle.isChecked(), true);
    await page.locator("[data-tool-page='image-studio'] input[type='file']").first().setInputFiles({ name: "exif-src.jpg", mimeType: "image/jpeg", buffer: exifJpeg });
    await page.waitForFunction(() => !document.querySelector("[data-testid='image-send-to-privacy']")?.disabled);
    await checkNoOverflow("image-studio-desktop");
    await snap("08-image-studio-exif-toggle-desktop.png");
    await page.locator("[data-testid='image-studio-tabs'] button").nth(1).click();
    const batchToggle = page.getByTestId("image-batch-strip-metadata");
    await batchToggle.waitFor();
    assert.equal(await batchToggle.isChecked(), true);
    console.log("PASS 4. image-studio EXIF toggle E2E");
  }

  assert.deepEqual(pageErrors, [], `Page errors occurred: ${pageErrors.join("; ")}`);
  console.log("ALL_E2E_PASSED");
} finally {
  await context.close();
  await browser.close();
  await server?.close();
}
