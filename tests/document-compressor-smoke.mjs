import { startOwnedPreview, stopOwnedPreview } from "./helpers/owned-preview.mjs";
import { createTempOutputDir } from "./helpers/temp-output.mjs";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createCanvas } from "canvas";
import { createCanvas as createRenderCanvas } from "@napi-rs/canvas";
import JSZip from "jszip";
import { chromium } from "playwright";
import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const artifacts = createTempOutputDir({ envVar: "DOCUMENT_COMPRESSOR_SMOKE_OUT", prefix: "worklazy-doc-compressor-smoke-" });

function concatBytes(parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolve);
  });
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

function stampPng() {
  const canvas = createCanvas(400, 400);
  const context = canvas.getContext("2d");
  const image = context.createImageData(400, 400);
  let seed = 0x9e3779b9;
  for (let y = 0; y < 400; y += 1) {
    for (let x = 0; x < 400; x += 1) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      const offset = (y * 400 + x) * 4;
      const dx = x - 199.5;
      const dy = y - 199.5;
      const inside = dx * dx + dy * dy <= 180 * 180;
      image.data[offset] = 224;
      image.data[offset + 1] = 32;
      image.data[offset + 2] = 32;
      image.data[offset + 3] = inside ? 128 + ((seed >>> 24) & 127) : 0;
    }
  }
  context.putImageData(image, 0, 0);
  return new Uint8Array(canvas.toBuffer("image/png"));
}

async function makeStampPdf() {
  const pdf = await PDFDocument.create();
  const stamp = await pdf.embedPng(stampPng());
  const page = pdf.addPage([500, 500]);
  page.drawImage(stamp, { x: 50, y: 50, width: 400, height: 400 });
  return new Uint8Array(await pdf.save({ useObjectStreams: true }));
}

function insertOrientation6(jpeg) {
  const tiff = Uint8Array.from([
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
    0x00, 0x01,
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ]);
  const payload = new Uint8Array(6 + tiff.length);
  payload.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 0);
  payload.set(tiff, 6);
  const segment = new Uint8Array(4 + payload.length);
  segment[0] = 0xff;
  segment[1] = 0xe1;
  const length = payload.length + 2;
  segment[2] = (length >>> 8) & 0xff;
  segment[3] = length & 0xff;
  segment.set(payload, 4);
  return concatBytes([jpeg.subarray(0, 2), segment, jpeg.subarray(2)]);
}

function orientation6PhotoJpeg() {
  const width = 1600;
  const height = 1200;
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");
  const image = context.createImageData(width, height);
  let seed = 0xabcdef01;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      const offset = (y * width + x) * 4;
      const jitter = ((seed >>> 24) % 33) - 16;
      const left = x < width / 2;
      image.data[offset] = Math.max(0, Math.min(255, (left ? 224 : 32) + jitter));
      image.data[offset + 1] = Math.max(0, Math.min(255, (left ? 32 : 64) + jitter));
      image.data[offset + 2] = Math.max(0, Math.min(255, (left ? 32 : 224) + jitter));
      image.data[offset + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
  return insertOrientation6(new Uint8Array(canvas.toBuffer("image/jpeg", { quality: 0.95 })));
}

async function makePhotoPdf(jpegBytes) {
  const pdf = await PDFDocument.create();
  const image = await pdf.embedJpg(jpegBytes);
  const page = pdf.addPage([800, 600]);
  page.drawImage(image, { x: 100, y: 75, width: 600, height: 450 });
  return new Uint8Array(await pdf.save({ useObjectStreams: true }));
}

async function makePhotoDocx(jpegBytes) {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="jpeg" ContentType="image/jpeg"/>
  <Default Extension="jpg" ContentType="image/jpeg"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`);
  zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:body><w:p><w:r><w:t>Photo document</w:t></w:r></w:p><w:p><w:r><w:drawing><a:blip r:embed="rIdImg1"/></w:drawing></w:r></w:p></w:body></w:document>`);
  zip.file("word/_rels/document.xml.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/photo.jpg"/></Relationships>`);
  zip.file("word/styles.xml", `<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Normal"/></w:styles>`);
  zip.file("word/media/photo.jpg", jpegBytes);
  return new Uint8Array(await zip.generateAsync({ type: "uint8array" }));
}

function parseJpegSize(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 3 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    let markerOffset = offset + 1;
    while (markerOffset < bytes.length && bytes[markerOffset] === 0xff) markerOffset += 1;
    const marker = bytes[markerOffset];
    offset = markerOffset + 1;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9 || marker === 0xda) break;
    if (offset + 1 >= bytes.length) break;
    const length = (bytes[offset] << 8) | bytes[offset + 1];
    if (length < 2 || offset + length > bytes.length) break;
    const payload = offset + 2;
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof && length >= 8) {
      return {
        height: (bytes[payload + 1] << 8) | bytes[payload + 2],
        width: (bytes[payload + 3] << 8) | bytes[payload + 4],
      };
    }
    offset += length;
  }
  return null;
}

function exifByteLength(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return 0;
  let total = 0;
  let offset = 2;
  while (offset + 3 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    let markerOffset = offset + 1;
    while (markerOffset < bytes.length && bytes[markerOffset] === 0xff) markerOffset += 1;
    const marker = bytes[markerOffset];
    offset = markerOffset + 1;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9 || marker === 0xda) break;
    if (offset + 1 >= bytes.length) break;
    const length = (bytes[offset] << 8) | bytes[offset + 1];
    if (length < 2 || offset + length > bytes.length) break;
    if (marker === 0xe1 && length >= 8) {
      const header = String.fromCharCode(...bytes.subarray(offset + 2, offset + 8));
      if (header === "Exif\0\0") total += 2 + length;
    }
    offset += length;
  }
  return total;
}

async function jpegImageStreams(pdfBytes) {
  const pdf = await PDFDocument.load(pdfBytes, { updateMetadata: false });
  const images = [];
  for (const [, object] of pdf.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    const subtype = object.dict.get(PDFName.of("Subtype"));
    if (!(subtype instanceof PDFName) || subtype.decodeText() !== "Image") continue;
    const filter = object.dict.get(PDFName.of("Filter"));
    if (!(filter instanceof PDFName) || filter.decodeText() !== "DCTDecode") continue;
    const width = object.dict.get(PDFName.of("Width"));
    const height = object.dict.get(PDFName.of("Height"));
    images.push({ width: width?.asNumber?.(), height: height?.asNumber?.(), bytes: object.contents.slice() });
  }
  return images;
}

async function renderPdfPage(pdfBytes) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({ data: pdfBytes.slice(), useSystemFonts: true });
  try {
    const document = await task.promise;
    const page = await document.getPage(1);
    const viewport = page.getViewport({ scale: 1 });
    const canvas = createRenderCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const context = canvas.getContext("2d");
    await page.render({ canvasContext: context, viewport }).promise;
    return context.getImageData(0, 0, canvas.width, canvas.height);
  } finally {
    await task.destroy();
  }
}

function pixelAt(image, x, y) {
  const offset = (Math.round(y) * image.width + Math.round(x)) * 4;
  return { r: image.data[offset], g: image.data[offset + 1], b: image.data[offset + 2] };
}

function averageColor(image, x0, y0, x1, y1) {
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  for (let y = Math.round(y0); y < Math.round(y1); y += 1) {
    for (let x = Math.round(x0); x < Math.round(x1); x += 1) {
      const pixel = pixelAt(image, x, y);
      r += pixel.r;
      g += pixel.g;
      b += pixel.b;
      count += 1;
    }
  }
  return { r: r / count, g: g / count, b: b / count };
}

async function compressThroughUi(page, baseUrl, input) {
  await page.goto(`${baseUrl}/ko/tools/document-compressor/`, { waitUntil: "networkidle" });
  await page.locator("input[type=file]").first().waitFor({ state: "attached" });
  await page.locator("input[type=file]").first().setInputFiles(input);
  await page.locator("[data-testid='target-preset-custom']").waitFor({ state: "visible", timeout: 60_000 });
  await page.locator("[data-testid='target-preset-custom']").click();
  await page.locator("[data-testid='target-custom-input']").fill("0.1");
  await page.getByRole("button", { name: /용량 줄이기 시작/ }).click();
  await page.locator("[data-testid='document-compressor-result']").waitFor({ state: "visible", timeout: 120_000 });
  const link = page.locator("[data-testid='document-compressor-download']");
  await link.waitFor({ state: "visible" });
  const result = await link.evaluate(async (element) => {
    const href = element.getAttribute("href");
    const response = await fetch(href);
    return Array.from(new Uint8Array(await response.arrayBuffer()));
  });
  return Uint8Array.from(result);
}

const stampPdf = await makeStampPdf();
assert.ok(stampPdf.length > 100 * 1024, `stamp PDF should exceed the 0.1 MB target: ${stampPdf.length}`);
const photoJpeg = orientation6PhotoJpeg();
assert.ok(photoJpeg.length > 200 * 1024, `photo JPEG should be a realistic phone photo: ${photoJpeg.length}`);
const photoPdf = await makePhotoPdf(photoJpeg);
const photoDocx = await makePhotoDocx(photoJpeg);

const port = await freePort();
const baseUrl = process.env.TEST_BASE_URL || `http://127.0.0.1:${port}`;
let server;
let browser;
try {
  if (!process.env.TEST_BASE_URL) server = await startOwnedPreview({ repositoryRoot, port, outDir: path.join(repositoryRoot, "dist") });
  browser = await chromium.launch({
    executablePath: process.env.CHROME_EXECUTABLE || "/usr/bin/google-chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const context = await browser.newContext({ viewport: { width: 1365, height: 900 }, locale: "ko-KR", serviceWorkers: "block" });
  await context.addInitScript(() => localStorage.setItem("worklazy_privacy_consent_v2", "denied"));
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  console.log("[1/3] transparent stamp PDF");
  const compressedStamp = await compressThroughUi(page, baseUrl, { name: "stamp.pdf", mimeType: "application/pdf", buffer: Buffer.from(stampPdf) });
  await fs.writeFile(path.join(artifacts.path, "stamp-compressed.pdf"), compressedStamp);
  const stampRender = await renderPdfPage(compressedStamp);
  let redStampPixels = 0;
  for (let y = 100; y < 400; y += 1) {
    for (let x = 100; x < 400; x += 1) {
      const pixel = pixelAt(stampRender, x, y);
      if (pixel.r > 150 && pixel.r - pixel.g > 40 && pixel.r - pixel.b > 40) redStampPixels += 1;
    }
  }
  assert.ok(redStampPixels > 20_000, `red stamp pixels were not rendered: ${redStampPixels}`);

  console.log("[2/3] EXIF orientation PDF");
  const compressedPhotoPdf = await compressThroughUi(page, baseUrl, { name: "photo.pdf", mimeType: "application/pdf", buffer: Buffer.from(photoPdf) });
  await fs.writeFile(path.join(artifacts.path, "photo-compressed.pdf"), compressedPhotoPdf);
  const sourcePdfImages = await jpegImageStreams(photoPdf);
  assert.ok(sourcePdfImages.length >= 1 && exifByteLength(sourcePdfImages[0].bytes) > 0);
  const outputPdfImages = await jpegImageStreams(compressedPhotoPdf);
  assert.equal(outputPdfImages.length, 1);
  const outputImage = outputPdfImages[0];
  assert.ok(outputImage.width > outputImage.height, `PDF image orientation flipped: ${outputImage.width}x${outputImage.height}`);
  assert.ok(Math.abs(outputImage.width / outputImage.height - 4 / 3) < 0.02, `PDF image aspect changed: ${outputImage.width}x${outputImage.height}`);
  assert.equal(exifByteLength(outputImage.bytes), 0);
  const photoPdfRender = await renderPdfPage(compressedPhotoPdf);
  const leftPdfColor = averageColor(photoPdfRender, 180, 260, 280, 340);
  const rightPdfColor = averageColor(photoPdfRender, 520, 260, 620, 340);
  assert.ok(leftPdfColor.r > leftPdfColor.g + 60 && leftPdfColor.r > leftPdfColor.b + 60, `PDF left half is not red: ${JSON.stringify(leftPdfColor)}`);
  assert.ok(rightPdfColor.b > rightPdfColor.r + 60 && rightPdfColor.b > rightPdfColor.g + 40, `PDF right half is not blue: ${JSON.stringify(rightPdfColor)}`);

  console.log("[3/3] EXIF orientation DOCX");
  const compressedPhotoDocx = await compressThroughUi(page, baseUrl, {
    name: "photo.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: Buffer.from(photoDocx),
  });
  await fs.writeFile(path.join(artifacts.path, "photo-compressed.docx"), compressedPhotoDocx);
  const zip = await JSZip.loadAsync(Buffer.from(compressedPhotoDocx));
  const mediaFile = zip.file("word/media/photo.jpg");
  assert.ok(mediaFile, "compressed DOCX lost word/media/photo.jpg");
  const outputJpeg = await mediaFile.async("uint8array");
  const size = parseJpegSize(outputJpeg);
  assert.ok(size, "compressed DOCX image is not a valid JPEG");
  assert.ok(size.width > size.height, `DOCX image orientation flipped: ${size.width}x${size.height}`);
  assert.ok(Math.abs(size.width / size.height - 4 / 3) < 0.02, `DOCX image aspect changed: ${size.width}x${size.height}`);
  assert.equal(exifByteLength(outputJpeg), 0, "DOCX image still contains EXIF metadata");

  assert.deepEqual(pageErrors, []);
  console.log(`Document compressor smoke passed: stamp ${redStampPixels} red pixels, PDF ${outputImage.width}x${outputImage.height}, DOCX ${size.width}x${size.height}.`);
} finally {
  await browser?.close();
  if (server) await stopOwnedPreview(server);
  await artifacts.cleanup();
}
