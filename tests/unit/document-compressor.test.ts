import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import * as XLSX from "xlsx";
import { createCanvas, loadImage } from "canvas";
import {
  EncryptedPDFError,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFString,
  decodePDFRawStream,
  type PDFObject,
} from "pdf-lib";

import { writeHwpxZip } from "../../src/utils/hwpxTemplate.ts";
import { analyzeDocumentSize } from "../../src/features/document-compressor/analyze.ts";
import { readArchiveEntries } from "../../src/features/document-compressor/archive.ts";
import { detectDocumentFormat } from "../../src/features/document-compressor/formatDetection.ts";
import { encodeBmpFromRgba } from "../../src/features/document-compressor/imageEncoding.ts";
import { exifMetadataByteLength, inspectImageMagic } from "../../src/features/document-compressor/imageFormat.ts";
import {
  analyzePdfDocument,
  compressPdfFirstStage,
  verifyCompressedPdfTextIntegrity,
} from "../../src/features/document-compressor/pdfCompression.ts";
import {
  DocumentCompressorError,
  legacyFormatGuidance,
  rasterMimeType,
  type PdfTextVerifier,
  type RasterTranscoder,
} from "../../src/features/document-compressor/types.ts";
import { compressZipDocument } from "../../src/features/document-compressor/zipCompression.ts";
import { verifyCompressedZip } from "../../src/features/document-compressor/zipVerify.ts";

interface EntryInput {
  filename: string;
  bytes: Uint8Array | string;
}

function toBytes(value: Uint8Array | string): Uint8Array {
  return typeof value === "string" ? new TextEncoder().encode(value) : value;
}

async function writeZip(entries: EntryInput[]): Promise<Uint8Array> {
  return writeHwpxZip(entries.map((entry) => ({ filename: entry.filename, bytes: toBytes(entry.bytes) })));
}

function asciiBytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) bytes[index] = text.charCodeAt(index) & 0xff;
  return bytes;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

const imageCache = new Map<string, Uint8Array>();

function noisyCanvas(width: number, height: number, transparent = false) {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");
  const image = context.createImageData(width, height);
  let seed = 0x12345678;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const offset = (y * width + x) * 4;
      image.data[offset] = seed & 0xff;
      image.data[offset + 1] = (seed >>> 8) & 0xff;
      image.data[offset + 2] = (seed >>> 16) & 0xff;
      image.data[offset + 3] = transparent ? (x < width / 2 ? 0 : (seed & 0x80 ? 255 : 128)) : 255;
    }
  }
  context.putImageData(image, 0, 0);
  return canvas;
}

function noisyJpeg(width: number, height: number): Uint8Array {
  const key = `jpeg:${width}x${height}`;
  const cached = imageCache.get(key);
  if (cached) return cached;
  const bytes = new Uint8Array(noisyCanvas(width, height).toBuffer("image/jpeg", { quality: 1 }));
  imageCache.set(key, bytes);
  return bytes;
}

function noisyPng(width: number, height: number, transparent = false): Uint8Array {
  const key = `png:${width}x${height}:${transparent}`;
  const cached = imageCache.get(key);
  if (cached) return cached;
  const bytes = new Uint8Array(noisyCanvas(width, height, transparent).toBuffer("image/png"));
  imageCache.set(key, bytes);
  return bytes;
}

function solidSmallPng(width: number, height: number): Uint8Array {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");
  context.fillStyle = "#224466";
  context.fillRect(0, 0, width, height);
  return new Uint8Array(canvas.toBuffer("image/png"));
}

function withExif(jpeg: Uint8Array): Uint8Array {
  const payload = new Uint8Array(6 + 16);
  const header = "Exif\0\0";
  for (let index = 0; index < header.length; index += 1) payload[index] = header.charCodeAt(index);
  payload.set(asciiBytes("MM\0*\0\0\0\x08"), 6);
  const segment = new Uint8Array(4 + payload.length);
  segment[0] = 0xff;
  segment[1] = 0xe1;
  const length = payload.length + 2;
  segment[2] = (length >>> 8) & 0xff;
  segment[3] = length & 0xff;
  segment.set(payload, 4);
  return concatBytes([jpeg.subarray(0, 2), segment, jpeg.subarray(2)]);
}

function createNodeRasterTranscoder(calls?: Array<{ inputFormat: string; outputFormat: string; maxLongEdge: number; quality: number; oldBytes: number }>): RasterTranscoder {
  return {
    async transcode(input) {
      calls?.push({
        inputFormat: input.inputFormat,
        outputFormat: input.outputFormat,
        maxLongEdge: input.maxLongEdge,
        quality: input.quality,
        oldBytes: input.bytes.length,
      });
      const image = await loadImage(Buffer.from(input.bytes));
      const longest = Math.max(image.width, image.height);
      const scale = longest > input.maxLongEdge ? input.maxLongEdge / longest : 1;
      const width = Math.max(1, Math.round(image.width * scale));
      const height = Math.max(1, Math.round(image.height * scale));
      const canvas = createCanvas(width, height);
      const context = canvas.getContext("2d");
      if (input.outputFormat === "jpeg") {
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, width, height);
      }
      context.drawImage(image, 0, 0, width, height);
      let bytes: Uint8Array;
      if (input.outputFormat === "jpeg") {
        bytes = new Uint8Array(canvas.toBuffer("image/jpeg", { quality: input.quality }));
      } else if (input.outputFormat === "png") {
        bytes = new Uint8Array(canvas.toBuffer("image/png"));
      } else if (input.outputFormat === "bmp") {
        bytes = encodeBmpFromRgba(width, height, context.getImageData(0, 0, width, height).data);
      } else {
        throw new Error("TEST_TRANSCODER_WEBP_UNSUPPORTED");
      }
      return { bytes, width, height, format: input.outputFormat, mimeType: rasterMimeType(input.outputFormat) };
    },
  };
}

const CONTENT_TYPES_DOCX = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="jpeg" ContentType="image/jpeg"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;

const CONTENT_TYPES_PPTX = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="jpeg" ContentType="image/jpeg"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/>
  <Override PartName="/docProps/thumbnail.jpeg" ContentType="image/jpeg"/>
</Types>`;

const CONTENT_TYPES_XLSX = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="jpeg" ContentType="image/jpeg"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/>
  <Override PartName="/docProps/thumbnail.jpeg" ContentType="image/jpeg"/>
</Types>`;

const CORE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:creator>Alice Author</dc:creator>
  <cp:lastModifiedBy>Bob Editor</cp:lastModifiedBy>
  <dc:title>Original Title</dc:title>
</cp:coreProperties>`;

const CUSTOM_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties">
  <property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="Department"><vt:lpwstr xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">Keep Custom</vt:lpwstr></property>
</Properties>`;

interface DocxOptions {
  media?: EntryInput[];
  extra?: EntryInput[];
  coreXml?: string;
  commentsXml?: string;
}

async function makeDocx(options: DocxOptions = {}): Promise<Uint8Array> {
  const media = options.media ?? [];
  const relTargets = media
    .filter((entry) => entry.filename.startsWith("word/media/"))
    .map((entry, index) => `<Relationship Id="rIdImg${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${entry.filename.split("/").pop()}"/>`)
    .join("");
  const embeds = media
    .filter((entry) => entry.filename.startsWith("word/media/"))
    .map((_, index) => `<a:blip xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" r:embed="rIdImg${index + 1}"/>`)
    .join("");
  const entries: EntryInput[] = [
    { filename: "[Content_Types].xml", bytes: CONTENT_TYPES_DOCX },
    {
      filename: "_rels/.rels",
      bytes: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    },
    {
      filename: "word/document.xml",
      bytes: `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Document text</w:t></w:r></w:p>${embeds ? `<w:p><w:r><w:drawing>${embeds}</w:drawing></w:r></w:p>` : ""}</w:body></w:document>`,
    },
    {
      filename: "word/_rels/document.xml.rels",
      bytes: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${relTargets}</Relationships>`,
    },
    { filename: "word/styles.xml", bytes: `<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Normal"/></w:styles>` },
    ...media,
    ...(options.coreXml ? [{ filename: "docProps/core.xml", bytes: options.coreXml }] : []),
    ...(options.commentsXml ? [{ filename: "word/comments.xml", bytes: options.commentsXml }] : []),
    ...(options.extra ?? []),
  ];
  return writeZip(entries);
}

async function makePptx(options: { includeThumbnail?: boolean; includeNotes?: boolean; stripBase?: boolean } = {}): Promise<Uint8Array> {
  const entries: EntryInput[] = [
    { filename: "[Content_Types].xml", bytes: CONTENT_TYPES_PPTX },
    {
      filename: "_rels/.rels",
      bytes: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties" Target="docProps/custom.xml"/>${options.includeThumbnail === false ? "" : `<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/metadata/thumbnail" Target="docProps/thumbnail.jpeg"/>`}</Relationships>`,
    },
    { filename: "ppt/presentation.xml", bytes: `<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>` },
    { filename: "docProps/core.xml", bytes: CORE_XML },
    { filename: "docProps/custom.xml", bytes: CUSTOM_XML },
    ...(options.includeThumbnail === false ? [] : [{ filename: "docProps/thumbnail.jpeg", bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]) }]),
    { filename: "ppt/notesSlides/notesSlide1.xml", bytes: `<?xml version="1.0" encoding="UTF-8"?><p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Note one</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>` },
    { filename: "ppt/notesSlides/notesSlide2.xml", bytes: `<?xml version="1.0" encoding="UTF-8"?><p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Note two</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>` },
    { filename: "ppt/comments/comment1.xml", bytes: `<?xml version="1.0" encoding="UTF-8"?><p:cmLst xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cm id="1"/></p:cmLst>` },
    ...(options.includeNotes === false ? [] : []),
  ];
  return writeZip(entries);
}

async function makeXlsx(options: { includeThumbnail?: boolean } = {}): Promise<Uint8Array> {
  const entries: EntryInput[] = [
    { filename: "[Content_Types].xml", bytes: CONTENT_TYPES_XLSX },
    {
      filename: "_rels/.rels",
      bytes: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties" Target="docProps/custom.xml"/>${options.includeThumbnail === false ? "" : `<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/metadata/thumbnail" Target="docProps/thumbnail.jpeg"/>`}</Relationships>`,
    },
    {
      filename: "xl/workbook.xml",
      bytes: `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="Visible" sheetId="1" r:id="rId1" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/><sheet name="Hidden" sheetId="2" state="hidden" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/><sheet name="VeryHidden" sheetId="3" state="veryHidden" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/></sheets></workbook>`,
    },
    { filename: "docProps/core.xml", bytes: CORE_XML },
    { filename: "docProps/custom.xml", bytes: CUSTOM_XML },
    ...(options.includeThumbnail === false ? [] : [{ filename: "docProps/thumbnail.jpeg", bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]) }]),
    { filename: "xl/comments1.xml", bytes: `<?xml version="1.0" encoding="UTF-8"?><comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><authors><author>Kim</author></authors><commentList><comment ref="A1" authorId="0"/></commentList></comments>` },
    { filename: "xl/threadedComments/threadedComment1.xml", bytes: `<?xml version="1.0" encoding="UTF-8"?><ThreadedComments xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments"><threadedComment ref="B1"/></ThreadedComments>` },
  ];
  return writeZip(entries);
}

async function makeHwpx(options: { media?: EntryInput[]; includePreview?: boolean; encrypted?: boolean } = {}): Promise<Uint8Array> {
  const entries: EntryInput[] = [
    { filename: "mimetype", bytes: "application/hwp+zip" },
    {
      filename: "META-INF/manifest.xml",
      bytes: options.encrypted
        ? `<?xml version="1.0" encoding="UTF-8"?><manifest xmlns="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><encryption-data/></manifest>`
        : `<?xml version="1.0" encoding="UTF-8"?><manifest xmlns="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>`,
    },
    {
      filename: "Contents/content.hpf",
      bytes: `<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf"><manifest>${(options.media ?? []).map((entry, index) => `<item id="image${index + 1}" href="${entry.filename}" media-type="image/*"/>`).join("")}</manifest></package>`,
    },
    { filename: "Contents/section0.xml", bytes: `<?xml version="1.0" encoding="UTF-8"?><hs:sec xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"><hp:p><hp:run><hp:t>HWPX text</hp:t></hp:run></hp:p></hs:sec>` },
    ...(options.media ?? []),
    ...(options.includePreview ? [{ filename: "Preview/PrvImage.png", bytes: noisyPng(300, 300) }] : []),
  ];
  return writeZip(entries);
}

async function makeMinimalPdf(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([300, 200]);
  page.drawText("Plain PDF", { x: 20, y: 150, size: 14 });
  return pdf.save();
}

function buildCfb(entries: Array<{ path: string; bytes: Uint8Array }>): Uint8Array {
  const cfb = XLSX.CFB.utils.cfb_new();
  for (const entry of entries) XLSX.CFB.utils.cfb_add(cfb, entry.path, Buffer.from(entry.bytes));
  return new Uint8Array(XLSX.CFB.write(cfb, { type: "buffer" }) as Buffer);
}

function legacyHwp(): Uint8Array {
  const header = new Uint8Array(64);
  const signature = "HWP Document File";
  for (let index = 0; index < signature.length; index += 1) header[index] = signature.charCodeAt(index);
  return buildCfb([{ path: "/FileHeader", bytes: header }]);
}

function legacyDoc(): Uint8Array {
  return buildCfb([{ path: "/WordDocument", bytes: new Uint8Array([1, 2, 3, 4]) }]);
}

function twoFrameGif(): Uint8Array {
  return Uint8Array.from([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
    0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00,
    0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0x02, 0x02, 0x44, 0x01, 0x00,
    0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0x02, 0x02, 0x44, 0x01, 0x00,
    0x3b,
  ]);
}

function cmykJpeg(): Uint8Array {
  const app14 = Uint8Array.from([
    0xff, 0xee, 0x00, 0x0e,
    0x41, 0x64, 0x6f, 0x62, 0x65,
    0x00, 0x64, 0x00, 0x00, 0x00, 0x00, 0x00,
  ]);
  const sof = Uint8Array.from([
    0xff, 0xc0, 0x00, 0x14,
    0x08, 0x00, 0x10, 0x00, 0x10, 0x04,
    0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0x04, 0x11, 0x01,
  ]);
  return concatBytes([Uint8Array.from([0xff, 0xd8]), app14, sof, Uint8Array.from([0xff, 0xd9])]);
}

async function entryMap(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const entries = await readArchiveEntries(bytes);
  return new Map(entries.map((entry) => [entry.filename, entry.bytes]));
}

function expectDocumentError(code: string, legacyFormat?: string) {
  return (error: unknown) => {
    assert.ok(error instanceof DocumentCompressorError, `expected DocumentCompressorError, got ${String(error)}`);
    assert.equal(error.code, code);
    if (legacyFormat) assert.equal(error.legacyFormat, legacyFormat);
    return true;
  };
}

function firstZipEntryHeader(bytes: Uint8Array): { name: string; method: number } {
  assert.equal(bytes[0]! | (bytes[1]! << 8) | (bytes[2]! << 16) | (bytes[3]! << 24), 0x04034b50);
  const method = bytes[8]! | (bytes[9]! << 8);
  const nameLength = bytes[26]! | (bytes[27]! << 8);
  let name = "";
  for (let index = 0; index < nameLength; index += 1) name += String.fromCharCode(bytes[30 + index]!);
  return { name, method };
}

test("format detection verifies DOCX, PPTX, XLSX, HWPX and PDF bytes and fails closed on encrypted and legacy inputs", async () => {
  assert.equal(await detectDocumentFormat(await makeDocx(), "sample.docx"), "docx");
  assert.equal(await detectDocumentFormat(await makePptx(), "sample.pptx"), "pptx");
  assert.equal(await detectDocumentFormat(await makeXlsx(), "sample.xlsx"), "xlsx");
  assert.equal(await detectDocumentFormat(await makeHwpx(), "sample.hwpx"), "hwpx");
  assert.equal(await detectDocumentFormat(await makeMinimalPdf(), "sample.pdf"), "pdf");
  assert.equal(await detectDocumentFormat(await makeDocx(), "renamed.pdf"), "docx");

  await assert.rejects(detectDocumentFormat(await makeHwpx({ encrypted: true }), "locked.hwpx"), expectDocumentError("encrypted"));
  const encryptedPdf = asciiBytes("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R /Encrypt 2 0 R >>\n%%EOF");
  await assert.rejects(detectDocumentFormat(encryptedPdf, "locked.pdf"), expectDocumentError("encrypted"));
  const encryptedOle = buildCfb([{ path: "/EncryptedPackage", bytes: new Uint8Array([1, 2, 3]) }]);
  await assert.rejects(detectDocumentFormat(encryptedOle, "locked.docx"), expectDocumentError("encrypted"));

  await assert.rejects(detectDocumentFormat(legacyHwp(), "old.hwp"), expectDocumentError("legacy-format", "hwp"));
  await assert.rejects(detectDocumentFormat(legacyDoc(), "old.doc"), expectDocumentError("legacy-format", "doc"));
  assert.deepEqual(legacyFormatGuidance("hwp").path, "/tools/hwp-editor");
  assert.deepEqual(legacyFormatGuidance("doc").path, "/tools/office-editor");
  await assert.rejects(detectDocumentFormat(Uint8Array.from([1, 2, 3, 4]), "unknown.bin"), expectDocumentError("unsupported-format"));
});

test("size analysis reports image share bytes, hidden counts and low-image-share warning", async () => {
  const withImage = await makeDocx({ media: [{ filename: "word/media/image1.jpeg", bytes: noisyJpeg(700, 500) }] });
  const analysis = await analyzeDocumentSize(withImage, "image.docx");
  assert.equal(analysis.format, "docx");
  assert.equal(analysis.totalBytes, withImage.length);
  assert.ok(analysis.imageBytes > 0);
  assert.ok(analysis.rasterImageBytes > 0);
  assert.ok(analysis.imagePercent > 15);
  assert.equal(analysis.lowImageShare, false);
  assert.equal(analysis.rasterImageCount, 1);

  let seed = 9;
  let randomText = "";
  for (let index = 0; index < 140000; index += 1) {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    randomText += String.fromCharCode(97 + (seed % 26));
  }
  const lowShare = await makeDocx({
    media: [{ filename: "word/media/logo.png", bytes: solidSmallPng(300, 300) }],
    extra: [{ filename: "word/large.xml", bytes: `<?xml version="1.0"?><root>${randomText}</root>` }],
  });
  const lowAnalysis = await analyzeDocumentSize(lowShare, "text.docx");
  assert.equal(lowAnalysis.lowImageShare, true);
  assert.ok(lowAnalysis.imagePercent < 15);

  const pptxAnalysis = await analyzeDocumentSize(await makePptx(), "deck.pptx");
  assert.deepEqual(pptxAnalysis.hiddenInfo, { notesSlides: 2, comments: 1, hiddenSheets: 0 });
  const xlsxAnalysis = await analyzeDocumentSize(await makeXlsx(), "sheet.xlsx");
  assert.deepEqual(xlsxAnalysis.hiddenInfo, { notesSlides: 0, comments: 2, hiddenSheets: 2 });
  const hwpxAnalysis = await analyzeDocumentSize(await makeHwpx(), "doc.hwpx");
  assert.deepEqual(hwpxAnalysis.hiddenInfo, { notesSlides: 0, comments: 0, hiddenSheets: 0 });
});

test("ZIP compression stops the ladder at the first stage that reaches the target", async () => {
  const docx = await makeDocx({ media: [{ filename: "word/media/image1.jpeg", bytes: noisyJpeg(700, 500) }] });
  const calls: Array<{ inputFormat: string; outputFormat: string; maxLongEdge: number; quality: number; oldBytes: number }> = [];
  const transcoder = createNodeRasterTranscoder(calls);
  const target = Math.floor(docx.length * 0.9);
  const result = await compressZipDocument(docx, {
    format: "docx",
    targetBytes: target,
    transcoder,
  });
  assert.equal(result.goalMet, true);
  assert.equal(result.stagesAttempted, 1);
  assert.equal(result.stageReached, 1);
  assert.ok(result.outputBytes <= target);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.maxLongEdge, 2400);
  assert.equal(calls[0]!.quality, 0.82);
  assert.equal(calls[0]!.inputFormat, "jpeg");
  assert.equal(calls[0]!.outputFormat, "jpeg");
  assert.ok(result.outputBytes < docx.length);
});

test("ZIP compression keeps original image bytes when recompression saves less than 3 percent", async () => {
  const originalImage = noisyJpeg(700, 500);
  const docx = await makeDocx({ media: [{ filename: "word/media/image1.jpeg", bytes: originalImage }] });
  const inner = createNodeRasterTranscoder();
  const transcoder: RasterTranscoder = {
    async transcode(input) {
      const output = await inner.transcode(input);
      const paddedLength = Math.ceil(input.bytes.length * 0.98);
      const bytes = new Uint8Array(Math.max(paddedLength, output.bytes.length));
      bytes.set(output.bytes);
      return { ...output, bytes };
    },
  };
  const result = await compressZipDocument(docx, {
    format: "docx",
    targetBytes: 1000,
    transcoder,
  });
  const outputEntries = await entryMap(result.bytes);
  assert.deepEqual(outputEntries.get("word/media/image1.jpeg"), originalImage);
  assert.equal(result.modifiedPaths.includes("word/media/image1.jpeg"), false);
  assert.equal(result.goalMet, false);
});

test("ZIP compression protects small logos, preserves transparent PNG alpha and skips non-raster media", async () => {
  const smallLogo = noisyJpeg(200, 200);
  const smallBySize = solidSmallPng(300, 300);
  assert.ok(smallBySize.length < 32 * 1024);
  assert.equal(Math.min(300, 300) > 256, true);
  const smallDocx = await makeDocx({
    media: [
      { filename: "word/media/stamp.jpeg", bytes: smallLogo },
      { filename: "word/media/icon.png", bytes: smallBySize },
    ],
  });
  const smallCalls: unknown[] = [];
  const smallResult = await compressZipDocument(smallDocx, {
    format: "docx",
    targetBytes: 1000,
    transcoder: createNodeRasterTranscoder(smallCalls as never),
  });
  assert.equal(smallResult.preservedSmallImages, 2);
  assert.equal(smallCalls.length, 0);
  const smallEntries = await entryMap(smallResult.bytes);
  assert.deepEqual(smallEntries.get("word/media/stamp.jpeg"), smallLogo);
  assert.deepEqual(smallEntries.get("word/media/icon.png"), smallBySize);

  const transparentPng = noisyPng(1400, 1000, true);
  const transparentDocx = await makeDocx({ media: [{ filename: "word/media/seal.png", bytes: transparentPng }] });
  const transparentResult = await compressZipDocument(transparentDocx, {
    format: "docx",
    targetBytes: 1,
    transcoder: createNodeRasterTranscoder(),
  });
  const transparentEntries = await entryMap(transparentResult.bytes);
  const outputSeal = transparentEntries.get("word/media/seal.png")!;
  assert.ok(outputSeal);
  assert.notDeepEqual(outputSeal, transparentPng);
  assert.deepEqual(Array.from(outputSeal.subarray(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const decoded = await loadImage(Buffer.from(outputSeal));
  const canvas = createCanvas(decoded.width, decoded.height);
  const context = canvas.getContext("2d");
  context.drawImage(decoded, 0, 0);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  let transparent = 0;
  let opaque = 0;
  for (let index = 3; index < pixels.length; index += 4) {
    if (pixels[index] === 0) transparent += 1;
    if (pixels[index] === 255) opaque += 1;
  }
  assert.ok(transparent > 0);
  assert.ok(opaque > 0);

  const vectorBytes = asciiBytes(`<svg xmlns="http://www.w3.org/2000/svg" width="2000" height="2000"><rect width="10" height="10"/></svg>`);
  const emfBytes = new Uint8Array(64);
  emfBytes.set([0x01, 0x00, 0x00, 0x00], 0);
  emfBytes.set(asciiBytes(" EMF"), 40);
  const chartBytes = asciiBytes(`<?xml version="1.0"?><c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"/>`);
  const embeddedBytes = new Uint8Array(4096).fill(7);
  const audioBytes = new Uint8Array(4096).fill(8);
  const skippedDocx = await makeDocx({
    media: [
      { filename: "word/media/image1.jpeg", bytes: noisyJpeg(700, 500) },
      { filename: "word/media/vector.svg", bytes: vectorBytes },
      { filename: "word/media/vector.emf", bytes: emfBytes },
      { filename: "word/media/anim.gif", bytes: twoFrameGif() },
      { filename: "word/media/cmyk.jpg", bytes: cmykJpeg() },
      { filename: "word/media/clip.mp3", bytes: audioBytes },
    ],
    extra: [
      { filename: "word/charts/chart1.xml", bytes: chartBytes },
      { filename: "word/embeddings/oleObject1.bin", bytes: embeddedBytes },
    ],
  });
  const skippedResult = await compressZipDocument(skippedDocx, {
    format: "docx",
    targetBytes: 1,
    transcoder: createNodeRasterTranscoder(),
  });
  assert.equal(skippedResult.goalMet, false);
  assert.ok(skippedResult.unmetReason && skippedResult.unmetReason.message.length > 0);
  const categories = new Set(skippedResult.skippedItems.map((item) => item.category));
  for (const expected of ["vector", "animated-gif", "cmyk-jpeg", "chart", "embedded-object", "audio-video"]) {
    assert.ok(categories.has(expected as never), `missing skipped category ${expected}`);
  }
  assert.ok(skippedResult.skippedItems.some((item) => item.path === "word/media/vector.svg" && item.category === "vector"));
  assert.ok(skippedResult.skippedItems.some((item) => item.path === "word/media/vector.emf" && item.category === "vector"));
  const skippedEntries = await entryMap(skippedResult.bytes);
  assert.deepEqual(skippedEntries.get("word/media/vector.svg"), vectorBytes);
  assert.deepEqual(skippedEntries.get("word/media/vector.emf"), emfBytes);
  assert.deepEqual(skippedEntries.get("word/media/anim.gif"), twoFrameGif());
  assert.deepEqual(skippedEntries.get("word/media/cmyk.jpg"), cmykJpeg());
  assert.deepEqual(skippedEntries.get("word/charts/chart1.xml"), chartBytes);
  assert.deepEqual(skippedEntries.get("word/embeddings/oleObject1.bin"), embeddedBytes);
  assert.equal(inspectImageMagic(skippedEntries.get("word/media/cmyk.jpg")!).kind, "raster");

  let seed = 31;
  let uncompressible = "";
  for (let index = 0; index < 90000; index += 1) {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    uncompressible += String.fromCharCode(97 + (seed % 26));
  }
  const lowShare = await makeDocx({
    media: [{ filename: "word/media/logo.png", bytes: solidSmallPng(300, 300) }],
    extra: [{ filename: "word/large.xml", bytes: asciiBytes(`<root>${uncompressible}</root>`) }],
  });
  const lowResult = await compressZipDocument(lowShare, {
    format: "docx",
    targetBytes: 1,
    transcoder: createNodeRasterTranscoder(),
  });
  assert.equal(lowResult.goalMet, false);
  assert.equal(lowResult.unmetReason?.code, "low-image-share");
  assert.match(lowResult.unmetReason?.message ?? "", /삽입 그림 비중이 작아/);
});

test("HWPX compression never recreates Preview/PrvImage.png and keeps mimetype first and uncompressed", async () => {
  const image = noisyJpeg(1400, 1000);
  const hwpx = await makeHwpx({ media: [{ filename: "BinData/image1.jpeg", bytes: image }] });
  const result = await compressZipDocument(hwpx, {
    format: "hwpx",
    targetBytes: Math.floor(hwpx.length * 0.5),
    stripProperties: true,
    transcoder: createNodeRasterTranscoder(),
  });
  const entries = await entryMap(result.bytes);
  assert.equal([...entries.keys()].some((name) => name.toLowerCase() === "preview/prvimage.png"), false);
  assert.equal([...entries.keys()].some((name) => name.toLowerCase().startsWith("preview/")), false);
  assert.equal(firstZipEntryHeader(result.bytes).name, "mimetype");
  assert.equal(firstZipEntryHeader(result.bytes).method, 0);
  assert.equal(result.requiresPreSendCheckHandoff, true);
  assert.equal(result.propertyClearingApplied, false);
  assert.ok(result.modifiedPaths.includes("BinData/image1.jpeg"));
  assert.notDeepEqual(entries.get("BinData/image1.jpeg"), image);
  await verifyCompressedZip({ format: "hwpx", outputBytes: result.bytes, modifiedMediaPaths: ["BinData/image1.jpeg"] });

  const previewPresent = await makeHwpx({ includePreview: true, media: [{ filename: "BinData/image1.jpeg", bytes: image }] });
  const previewEntries = await entryMap(previewPresent);
  assert.ok(previewEntries.has("Preview/PrvImage.png"));
});

test("DOCX compression preserves untouched entries, avoids thumbnails, strips EXIF and ignores property clearing", async () => {
  const sourceJpeg = withExif(noisyJpeg(700, 500));
  assert.ok(exifMetadataByteLength(sourceJpeg) > 0);
  const docx = await makeDocx({
    media: [{ filename: "word/media/image1.jpeg", bytes: sourceJpeg }],
    coreXml: CORE_XML,
    commentsXml: `<?xml version="1.0" encoding="UTF-8"?><w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="0" w:author="KeepMe"><w:p><w:r><w:t>Keep comment</w:t></w:r></w:p></w:comment></w:comments>`,
  });
  const before = await entryMap(docx);
  const result = await compressZipDocument(docx, {
    format: "docx",
    targetBytes: Math.floor(docx.length * 0.85),
    stripProperties: true,
    transcoder: createNodeRasterTranscoder(),
  });
  const after = await entryMap(result.bytes);
  assert.equal([...after.keys()].some((name) => name.startsWith("docProps/thumbnail.")), false);
  assert.deepEqual(after.get("word/styles.xml"), before.get("word/styles.xml"));
  assert.deepEqual(after.get("docProps/core.xml"), before.get("docProps/core.xml"));
  assert.deepEqual(after.get("word/comments.xml"), before.get("word/comments.xml"));
  assert.equal(result.requiresPreSendCheckHandoff, true);
  assert.equal(result.propertyClearingApplied, false);
  assert.equal(result.goalMet, true);
  const outputJpeg = after.get("word/media/image1.jpeg")!;
  assert.notDeepEqual(outputJpeg, sourceJpeg);
  assert.equal(exifMetadataByteLength(outputJpeg), 0);
  assert.equal(inspectImageMagic(outputJpeg).kind, "raster");
  assert.equal(inspectImageMagic(outputJpeg).format, "jpeg");
  await verifyCompressedZip({ format: "docx", outputBytes: result.bytes, modifiedMediaPaths: ["word/media/image1.jpeg"] });
});

test("PPTX and XLSX property clearing empties authors, removes thumbnails and reports hidden info counts without deleting notes", async () => {
  const pptx = await makePptx();
  const pptxBefore = await entryMap(pptx);
  const pptxResult = await compressZipDocument(pptx, {
    format: "pptx",
    targetBytes: 10 * 1024 * 1024,
    stripProperties: true,
    transcoder: createNodeRasterTranscoder(),
  });
  const pptxAfter = await entryMap(pptxResult.bytes);
  const pptxCore = new TextDecoder().decode(pptxAfter.get("docProps/core.xml")!);
  assert.match(pptxCore, /<dc:creator\/>|<dc:creator><\/dc:creator>/);
  assert.match(pptxCore, /<cp:lastModifiedBy\/>|<cp:lastModifiedBy><\/cp:lastModifiedBy>/);
  assert.equal(pptxCore.includes("Alice Author"), false);
  assert.equal(pptxCore.includes("Bob Editor"), false);
  assert.deepEqual(pptxAfter.get("docProps/custom.xml"), pptxBefore.get("docProps/custom.xml"));
  assert.equal([...pptxAfter.keys()].some((name) => name.startsWith("docProps/thumbnail.")), false);
  const pptxContentTypes = new TextDecoder().decode(pptxAfter.get("[Content_Types].xml")!);
  assert.equal(/thumbnail/iu.test(pptxContentTypes), false);
  const pptxRels = new TextDecoder().decode(pptxAfter.get("_rels/.rels")!);
  assert.equal(/thumbnail/iu.test(pptxRels), false);
  assert.ok(pptxAfter.has("ppt/notesSlides/notesSlide1.xml"));
  assert.ok(pptxAfter.has("ppt/notesSlides/notesSlide2.xml"));
  assert.ok(pptxAfter.has("ppt/comments/comment1.xml"));
  assert.deepEqual(pptxResult.hiddenInfo, { notesSlides: 2, comments: 1, hiddenSheets: 0 });
  assert.equal(pptxResult.propertyClearingApplied, true);
  assert.equal(pptxResult.requiresPreSendCheckHandoff, false);

  const pptxKept = await compressZipDocument(pptx, {
    format: "pptx",
    targetBytes: 10 * 1024 * 1024,
    stripProperties: false,
    transcoder: createNodeRasterTranscoder(),
  });
  const pptxKeptAfter = await entryMap(pptxKept.bytes);
  assert.deepEqual(pptxKeptAfter.get("docProps/core.xml"), pptxBefore.get("docProps/core.xml"));
  assert.ok(pptxKeptAfter.has("docProps/thumbnail.jpeg"));
  assert.deepEqual(pptxKept.hiddenInfo, { notesSlides: 2, comments: 1, hiddenSheets: 0 });
  assert.equal(pptxKept.propertyClearingApplied, false);

  const xlsx = await makeXlsx();
  const xlsxBefore = await entryMap(xlsx);
  const xlsxResult = await compressZipDocument(xlsx, {
    format: "xlsx",
    targetBytes: 10 * 1024 * 1024,
    stripProperties: true,
    transcoder: createNodeRasterTranscoder(),
  });
  const xlsxAfter = await entryMap(xlsxResult.bytes);
  const xlsxCore = new TextDecoder().decode(xlsxAfter.get("docProps/core.xml")!);
  assert.equal(xlsxCore.includes("Alice Author"), false);
  assert.equal(xlsxCore.includes("Bob Editor"), false);
  assert.deepEqual(xlsxAfter.get("docProps/custom.xml"), xlsxBefore.get("docProps/custom.xml"));
  assert.equal([...xlsxAfter.keys()].some((name) => name.startsWith("docProps/thumbnail.")), false);
  assert.deepEqual(xlsxAfter.get("xl/comments1.xml"), xlsxBefore.get("xl/comments1.xml"));
  assert.deepEqual(xlsxAfter.get("xl/threadedComments/threadedComment1.xml"), xlsxBefore.get("xl/threadedComments/threadedComment1.xml"));
  assert.deepEqual(xlsxAfter.get("xl/workbook.xml"), xlsxBefore.get("xl/workbook.xml"));
  assert.deepEqual(xlsxResult.hiddenInfo, { notesSlides: 0, comments: 2, hiddenSheets: 2 });
  assert.equal(xlsxResult.propertyClearingApplied, true);
});

async function realPdfTextVerifier(): Promise<PdfTextVerifier> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  return {
    async extract(bytes) {
      const task = pdfjs.getDocument({
        data: bytes.slice(),
        useSystemFonts: true,
        standardFontDataUrl: new URL("../../node_modules/pdfjs-dist/standard_fonts/", import.meta.url).href,
      });
      const document = await task.promise;
      try {
        const pageCount = document.numPages;
        const pageItemCounts: number[] = [];
        for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
          const page = await document.getPage(pageNumber);
          const content = await page.getTextContent();
          let count = 0;
          for (const item of content.items) {
            const text = (item as { str?: unknown }).str;
            if (typeof text === "string" && text.trim().length > 0) count += 1;
          }
          pageItemCounts.push(count);
          page.cleanup();
        }
        return { pageCount, pageItemCounts };
      } finally {
        await task.destroy();
      }
    },
  };
}

interface PdfFixture {
  bytes: Uint8Array;
  jpegBytes: Uint8Array;
  flateSamples: Uint8Array;
}

async function makeRichPdf(options: { withSignature?: boolean } = {}): Promise<PdfFixture> {
  const pdf = await PDFDocument.create();
  pdf.setTitle("Original Title");
  pdf.setAuthor("Alice");
  pdf.setSubject("Original Subject");
  pdf.setKeywords(["alpha", "beta"]);
  pdf.setCreator("CreatorApp");
  pdf.setProducer("ProducerApp");
  const page = pdf.addPage([500, 400]);
  page.drawText("Hello PDF text 123", { x: 20, y: 360, size: 14 });
  const jpegBytes = noisyJpeg(700, 500);
  const jpegImage = await pdf.embedJpg(jpegBytes);
  page.drawImage(jpegImage, { x: 20, y: 40, width: 230, height: 180 });

  const cmykDict = pdf.context.obj({
    Type: "XObject",
    Subtype: "Image",
    Width: 600,
    Height: 600,
    ColorSpace: "DeviceCMYK",
    BitsPerComponent: 8,
    Filter: "DCTDecode",
  }) as PDFDict;
  const cmykStream = PDFRawStream.of(cmykDict, new Uint8Array(40000).fill(0xff));
  const cmykRef = pdf.context.register(cmykStream);
  page.node.setXObject(PDFName.of("CmykImg"), cmykRef);

  const maskDict = pdf.context.obj({
    Width: 400,
    Height: 400,
    ColorSpace: "DeviceGray",
    BitsPerComponent: 8,
    Filter: "FlateDecode",
  }) as PDFDict;
  const maskRef = pdf.context.register(PDFRawStream.of(maskDict, new Uint8Array(100)));
  const maskedDict = pdf.context.obj({
    Type: "XObject",
    Subtype: "Image",
    Width: 400,
    Height: 400,
    ColorSpace: "DeviceRGB",
    BitsPerComponent: 8,
    Filter: "DCTDecode",
  }) as PDFDict;
  maskedDict.set(PDFName.of("SMask"), maskRef);
  const maskedRef = pdf.context.register(PDFRawStream.of(maskedDict, new Uint8Array(40000).fill(0xaa)));
  page.node.setXObject(PDFName.of("MaskedImg"), maskedRef);

  const flateWidth = 400;
  const flateHeight = 400;
  const flateSamples = new Uint8Array(flateWidth * flateHeight * 3);
  let seed = 0xabcdef01;
  for (let index = 0; index < flateSamples.length; index += 1) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    flateSamples[index] = (seed >>> 24) & 0xff;
  }
  const flateStream = pdf.context.flateStream(flateSamples, {
    Type: "XObject",
    Subtype: "Image",
    Width: flateWidth,
    Height: flateHeight,
    ColorSpace: "DeviceRGB",
    BitsPerComponent: 8,
  });
  const flateRef = pdf.context.register(flateStream);
  page.node.setXObject(PDFName.of("FlateImg"), flateRef);

  const action = pdf.context.obj({
    Type: PDFName.of("Action"),
    S: PDFName.of("URI"),
    URI: PDFString.of("https://example.com/"),
  });
  const annotation = pdf.context.obj({
    Type: PDFName.of("Annot"),
    Subtype: PDFName.of("Link"),
    Rect: [20, 20, 120, 40],
    Border: [0, 0, 0],
    A: action,
  }) as PDFDict;
  const annotationRef = pdf.context.register(annotation);
  page.node.addAnnot(annotationRef);

  if (options.withSignature) {
    const signature = pdf.context.obj({
      Type: PDFName.of("Sig"),
      ByteRange: [0, 10, 20, 30],
    });
    pdf.context.register(signature);
  }
  const bytes = await pdf.save({ useObjectStreams: true });
  return { bytes, jpegBytes, flateSamples };
}

test("PDF first-stage compression replaces only eligible image XObjects and preserves annotations and metadata boundaries", async () => {
  const fixture = await makeRichPdf({ withSignature: true });
  const analysis = await analyzePdfDocument(fixture.bytes);
  assert.equal(analysis.format, "pdf");
  assert.equal(analysis.pdfPageCount, 1);
  assert.equal(analysis.hasDigitalSignature, true);
  assert.equal(analysis.rasterImageCount, 4);
  const plainAnalysis = await analyzePdfDocument(await makeMinimalPdf());
  assert.equal(plainAnalysis.hasDigitalSignature, false);

  const calls: Array<{ inputFormat: string; outputFormat: string; maxLongEdge: number; quality: number; oldBytes: number }> = [];
  const target = Math.floor(fixture.bytes.length * 0.9);
  const result = await compressPdfFirstStage({
    bytes: fixture.bytes,
    targetBytes: target,
    stripProperties: false,
    transcoder: createNodeRasterTranscoder(calls),
  });
  assert.ok(result.stagesAttempted >= 1);
  assert.ok(calls.length >= 2, "eligible JPEG and FlateDecode images should be transcoded");
  assert.ok(calls.every((call) => call.outputFormat === "jpeg"));
  assert.equal(calls[0]!.maxLongEdge, 2400);
  assert.equal(calls[0]!.quality, 0.82);
  assert.equal(result.hasDigitalSignature, true);
  assert.equal(result.requiresPreSendCheckHandoff, false);
  assert.equal(result.propertyClearingApplied, false);
  const skippedCategories = new Set(result.skippedItems.map((item) => item.category));
  assert.ok(skippedCategories.has("pdf-ineligible-colorspace"));
  assert.ok(skippedCategories.has("pdf-masked-image"));
  assert.equal(skippedCategories.has("pdf-ineligible-filter"), false);

  const outputPdf = await PDFDocument.load(result.bytes, { updateMetadata: false });
  assert.equal(outputPdf.getTitle(), "Original Title");
  assert.equal(outputPdf.getAuthor(), "Alice");
  assert.equal(outputPdf.getSubject(), "Original Subject");
  assert.equal(outputPdf.getKeywords(), "alpha beta");
  assert.equal(outputPdf.getCreator(), "CreatorApp");
  assert.equal(outputPdf.getProducer(), "ProducerApp");
  const outputPage = outputPdf.getPages()[0]!;
  const annotations = outputPage.node.Annots();
  assert.ok(annotations && annotations.size() >= 1);
  const link = outputPdf.context.lookup(annotations.get(0));
  assert.ok(link instanceof PDFDict);
  assert.equal((link.get(PDFName.of("Subtype")) as PDFName).decodeText(), "Link");
  const replacedImages: Array<{ width: number; length: number }> = [];
  for (const [, object] of outputPdf.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    const subtype = object.dict.get(PDFName.of("Subtype"));
    if (!(subtype instanceof PDFName) || subtype.decodeText() !== "Image") continue;
    if (object.dict.get(PDFName.of("SMask")) !== undefined) continue;
    const colorSpace = object.dict.get(PDFName.of("ColorSpace"));
    if (!(colorSpace instanceof PDFName) || colorSpace.decodeText() !== "DeviceRGB") continue;
    const filter = object.dict.get(PDFName.of("Filter"));
    if (!(filter instanceof PDFName) || filter.decodeText() !== "DCTDecode") continue;
    const width = (object.dict.get(PDFName.of("Width")) as PDFNumber).asNumber();
    replacedImages.push({ width, length: object.contents.length });
  }
  assert.ok(replacedImages.some((item) => item.width === 700 && item.length < fixture.jpegBytes.length));
  assert.ok(replacedImages.some((item) => item.width === 400 && item.length < fixture.flateSamples.length));
  assert.deepEqual(replacedImages.map((item) => item.width).sort((a, b) => a - b), [400, 700]);

  const verifier = await realPdfTextVerifier();
  const integrity = await verifyCompressedPdfTextIntegrity(fixture.bytes, result.bytes, verifier);
  assert.equal(integrity.pageCount, 1);
  assert.deepEqual(integrity.pageItemCounts.length, 1);
  assert.ok(integrity.pageItemCounts[0]! > 0);

  const stripped = await compressPdfFirstStage({
    bytes: fixture.bytes,
    targetBytes: fixture.bytes.length,
    stripProperties: true,
    transcoder: createNodeRasterTranscoder(),
  });
  assert.equal(stripped.propertyClearingApplied, true);
  const strippedPdf = await PDFDocument.load(stripped.bytes, { updateMetadata: false });
  assert.equal(Boolean(strippedPdf.getAuthor()), false);
  assert.equal(Boolean(strippedPdf.getCreator()), false);
  assert.equal(Boolean(strippedPdf.getProducer()), false);
  assert.equal(Boolean(strippedPdf.getTitle()), false);
  assert.equal(Boolean(strippedPdf.getSubject()), false);
  assert.equal(Boolean(strippedPdf.getKeywords()), false);
  const strippedAnnotations = strippedPdf.getPages()[0]!.node.Annots();
  assert.ok(strippedAnnotations && strippedAnnotations.size() >= 1);

  const twoPagePdf = await PDFDocument.create();
  twoPagePdf.addPage([300, 200]);
  twoPagePdf.addPage([300, 200]);
  const twoPageBytes = await twoPagePdf.save();
  await assert.rejects(
    verifyCompressedPdfTextIntegrity(fixture.bytes, twoPageBytes, verifier),
    expectDocumentError("verification-failed"),
  );
  const samePageChangedText = await PDFDocument.create();
  const changedPage = samePageChangedText.addPage([500, 400]);
  changedPage.drawText("First item", { x: 20, y: 360, size: 14 });
  changedPage.drawText("Second item", { x: 20, y: 330, size: 14 });
  const changedBytes = await samePageChangedText.save();
  const originalCount = (await verifier.extract(fixture.bytes)).pageItemCounts[0]!;
  const changedCount = (await verifier.extract(changedBytes)).pageItemCounts[0]!;
  if (originalCount !== changedCount) {
    await assert.rejects(
      verifyCompressedPdfTextIntegrity(fixture.bytes, changedBytes, verifier),
      expectDocumentError("verification-failed"),
    );
  } else {
    const mismatchVerifier: PdfTextVerifier = {
      async extract(bytes) {
        const extracted = await verifier.extract(bytes);
        return bytes === fixture.bytes ? extracted : { ...extracted, pageItemCounts: extracted.pageItemCounts.map((count) => count + 1) };
      },
    };
    await assert.rejects(
      verifyCompressedPdfTextIntegrity(fixture.bytes, result.bytes, mismatchVerifier),
      expectDocumentError("verification-failed"),
    );
  }
});

async function makePredictorFlatePdf(): Promise<{ bytes: Uint8Array; predictorContents: Uint8Array }> {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([500, 400]);
  page.drawText("Text with predictor image", { x: 20, y: 360, size: 14 });
  const jpegImage = await pdf.embedJpg(noisyJpeg(700, 500));
  page.drawImage(jpegImage, { x: 20, y: 40, width: 230, height: 180 });
  const width = 360;
  const height = 300;
  const rowLength = width * 3;
  const predicted = new Uint8Array((rowLength + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (rowLength + 1);
    predicted[row] = 1;
    for (let x = 0; x < rowLength; x += 1) predicted[row + 1 + x] = (y * 7 + x * 13) & 0xff;
  }
  const predictorStream = pdf.context.flateStream(predicted, {
    Type: "XObject",
    Subtype: "Image",
    Width: width,
    Height: height,
    ColorSpace: "DeviceRGB",
    BitsPerComponent: 8,
    DecodeParms: { Predictor: 12, Colors: 3, BitsPerComponent: 8, Columns: width },
  });
  const predictorRef = pdf.context.register(predictorStream);
  page.node.setXObject(PDFName.of("PredictorImg"), predictorRef);
  const bytes = await pdf.save({ useObjectStreams: true });
  return { bytes, predictorContents: predictorStream.contents.slice() };
}

test("PDF first-stage compression preserves FlateDecode images with Predictor DecodeParms unchanged", async () => {
  const fixture = await makePredictorFlatePdf();
  const calls: Array<{ inputFormat: string; outputFormat: string; maxLongEdge: number; quality: number; oldBytes: number }> = [];
  const result = await compressPdfFirstStage({
    bytes: fixture.bytes,
    targetBytes: Math.floor(fixture.bytes.length * 0.9),
    stripProperties: false,
    transcoder: createNodeRasterTranscoder(calls),
  });
  assert.ok(calls.length >= 1, "the eligible JPEG XObject should still be transcoded");
  const skipped = result.skippedItems.filter((item) => item.category === "pdf-ineligible-filter");
  assert.ok(skipped.length >= 1);
  const outputPdf = await PDFDocument.load(result.bytes, { updateMetadata: false });
  let predictorFound = false;
  for (const [, object] of outputPdf.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    const subtype = object.dict.get(PDFName.of("Subtype"));
    if (!(subtype instanceof PDFName) || subtype.decodeText() !== "Image") continue;
    const width = object.dict.get(PDFName.of("Width"));
    if (!(width instanceof PDFNumber) || width.asNumber() !== 360) continue;
    predictorFound = true;
    const filter = object.dict.get(PDFName.of("Filter"));
    assert.ok(filter instanceof PDFName && filter.decodeText() === "FlateDecode");
    assert.ok(object.dict.get(PDFName.of("DecodeParms")) !== undefined);
    assert.deepEqual(object.contents, fixture.predictorContents);
  }
  assert.equal(predictorFound, true);
});

function noisyStampPng(): Uint8Array {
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

async function makeStampPdf(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const stamp = await pdf.embedPng(noisyStampPng());
  const page = pdf.addPage([500, 500]);
  page.drawImage(stamp, { x: 50, y: 50, width: 400, height: 400 });
  return pdf.save({ useObjectStreams: true });
}

async function findPdfSmask(bytes: Uint8Array): Promise<{ ref: string; stream: PDFRawStream; contents: Uint8Array }> {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  for (const [, object] of pdf.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    const subtype = object.dict.get(PDFName.of("Subtype"));
    if (!(subtype instanceof PDFName) || subtype.decodeText() !== "Image") continue;
    const smask = object.dict.get(PDFName.of("SMask"));
    if (!(smask instanceof PDFRef)) continue;
    const resolved = pdf.context.lookup(smask);
    if (!(resolved instanceof PDFRawStream)) continue;
    return { ref: smask.toString(), stream: resolved, contents: resolved.contents.slice() };
  }
  throw new Error("SMask stream not found");
}

test("PDF first-stage compression preserves referenced SMask streams", async () => {
  const bytes = await makeStampPdf();
  assert.ok(bytes.length > 100 * 1024, `stamp PDF should exceed the target: ${bytes.length}`);
  const originalMask = await findPdfSmask(bytes);
  const result = await compressPdfFirstStage({
    bytes,
    targetBytes: 100 * 1024,
    stripProperties: false,
    transcoder: createNodeRasterTranscoder(),
  });
  assert.ok(result.skippedItems.some((item) => item.path === `XObject ${originalMask.ref}` && item.category === "pdf-masked-image"));
  const outputMask = await findPdfSmask(result.bytes);
  const colorSpace = outputMask.stream.dict.get(PDFName.of("ColorSpace"));
  assert.ok(colorSpace instanceof PDFName);
  assert.equal(colorSpace.decodeText(), "DeviceGray");
  const filter = outputMask.stream.dict.get(PDFName.of("Filter"));
  assert.ok(filter instanceof PDFName);
  assert.equal(filter.decodeText(), "FlateDecode");
  assert.deepEqual(outputMask.contents, originalMask.contents);
});

const METADATA_XMP = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator><rdf:Seq><rdf:li>Hong Gildong</rdf:li></rdf:Seq></dc:creator></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`;

async function makeMetadataPdf(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setAuthor("Hong Gildong");
  const page = pdf.addPage([300, 200]);
  page.drawText("Metadata test", { x: 20, y: 150, size: 12 });
  const catalogMetadata = pdf.context.register(pdf.context.flateStream(METADATA_XMP, { Type: "Metadata", Subtype: "XML" }));
  pdf.catalog.set(PDFName.of("Metadata"), catalogMetadata);
  const pageMetadata = pdf.context.register(pdf.context.flateStream(METADATA_XMP, { Type: "Metadata", Subtype: "XML" }));
  page.node.set(PDFName.of("Metadata"), pageMetadata);
  return pdf.save({ useObjectStreams: true });
}

function streamContains(object: PDFObject, needle: string): boolean {
  if (!(object instanceof PDFRawStream)) return false;
  if (Buffer.from(object.contents).toString("latin1").includes(needle)) return true;
  try {
    const decoded = decodePDFRawStream(object).decode();
    return Buffer.from(decoded).toString("latin1").includes(needle);
  } catch {
    return false;
  }
}

test("PDF metadata clearing removes Info and catalog/page XMP metadata streams", async () => {
  const bytes = await makeMetadataPdf();
  const stripped = await compressPdfFirstStage({
    bytes,
    targetBytes: 10 * 1024 * 1024,
    stripProperties: true,
    clearAuthors: true,
    transcoder: createNodeRasterTranscoder(),
  });
  assert.equal(Buffer.from(stripped.bytes).toString("latin1").includes("Hong Gildong"), false);
  const strippedPdf = await PDFDocument.load(stripped.bytes, { updateMetadata: false });
  assert.equal(Boolean(strippedPdf.getAuthor()), false);
  assert.equal(strippedPdf.catalog.get(PDFName.of("Metadata")), undefined);
  for (const page of strippedPdf.getPages()) assert.equal(page.node.get(PDFName.of("Metadata")), undefined);
  for (const [, object] of strippedPdf.context.enumerateIndirectObjects()) {
    assert.equal(streamContains(object, "Hong Gildong"), false);
  }
  const strippedAfterSave = await compressPdfFirstStage({
    bytes,
    targetBytes: 100,
    stripProperties: true,
    clearAuthors: true,
    transcoder: createNodeRasterTranscoder(),
  });
  assert.equal(Buffer.from(strippedAfterSave.bytes).toString("latin1").includes("Hong Gildong"), false);

  const kept = await compressPdfFirstStage({
    bytes,
    targetBytes: 100,
    stripProperties: false,
    transcoder: createNodeRasterTranscoder(),
  });
  const keptPdf = await PDFDocument.load(kept.bytes, { updateMetadata: false });
  assert.equal(keptPdf.getAuthor(), "Hong Gildong");
  const keptCatalogMetadata = keptPdf.catalog.get(PDFName.of("Metadata"));
  assert.ok(keptCatalogMetadata instanceof PDFRef);
  const keptCatalogStream = keptPdf.context.lookup(keptCatalogMetadata);
  assert.ok(keptCatalogStream instanceof PDFRawStream);
  assert.ok(Buffer.from(decodePDFRawStream(keptCatalogStream).decode()).toString("latin1").includes("Hong Gildong"));
  const keptPageMetadata = keptPdf.getPages()[0]!.node.get(PDFName.of("Metadata"));
  assert.ok(keptPageMetadata instanceof PDFRef);
  const keptPageStream = keptPdf.context.lookup(keptPageMetadata);
  assert.ok(keptPageStream instanceof PDFRawStream);
  assert.ok(Buffer.from(decodePDFRawStream(keptPageStream).decode()).toString("latin1").includes("Hong Gildong"));
});

test("PDF first-stage compression skips lossy recompression when input already fits the target", async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([500, 400]);
  page.drawText("Already small enough", { x: 20, y: 360, size: 14 });
  const jpegBytes = noisyJpeg(700, 500);
  const image = await pdf.embedJpg(jpegBytes);
  page.drawImage(image, { x: 20, y: 40, width: 350, height: 250 });
  const bytes = await pdf.save({ useObjectStreams: true });
  assert.ok(bytes.length >= 200 * 1024 && bytes.length < 10 * 1024 * 1024, `unexpected fixture size: ${bytes.length}`);

  const calls: Array<{ inputFormat: string; outputFormat: string; maxLongEdge: number; quality: number; oldBytes: number }> = [];
  const result = await compressPdfFirstStage({
    bytes,
    targetBytes: 10 * 1024 * 1024,
    stripProperties: false,
    transcoder: createNodeRasterTranscoder(calls),
  });
  assert.equal(calls.length, 0);
  assert.equal(result.stagesAttempted, 0);
  assert.equal(result.stageReached, null);
  assert.equal(result.goalMet, true);
  assert.deepEqual(result.modifiedPaths, []);
  assert.deepEqual(result.bytes, bytes);

  const strippedResult = await compressPdfFirstStage({
    bytes,
    targetBytes: 10 * 1024 * 1024,
    stripProperties: true,
    clearAuthors: true,
    transcoder: createNodeRasterTranscoder(calls),
  });
  assert.equal(calls.length, 0);
  assert.equal(strippedResult.stagesAttempted, 0);
  assert.equal(strippedResult.stageReached, null);
  assert.deepEqual(strippedResult.modifiedPaths, []);
  const outputPdf = await PDFDocument.load(strippedResult.bytes, { updateMetadata: false });
  let outputImageBytes: Uint8Array | undefined;
  for (const [, object] of outputPdf.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    const subtype = object.dict.get(PDFName.of("Subtype"));
    if (subtype instanceof PDFName && subtype.decodeText() === "Image") outputImageBytes = object.contents.slice();
  }
  assert.ok(outputImageBytes);
  assert.deepEqual(outputImageBytes, jpegBytes);
});

function xlsxWithEntries(extra: EntryInput[]): Promise<Uint8Array> {
  return writeZip([
    { filename: "[Content_Types].xml", bytes: CONTENT_TYPES_XLSX },
    {
      filename: "_rels/.rels",
      bytes: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      filename: "xl/workbook.xml",
      bytes: `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/></sheets></workbook>`,
    },
    ...extra,
  ]);
}

function pptxWithEntries(extra: EntryInput[]): Promise<Uint8Array> {
  return writeZip([
    { filename: "[Content_Types].xml", bytes: CONTENT_TYPES_PPTX },
    {
      filename: "_rels/.rels",
      bytes: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
    },
    { filename: "ppt/presentation.xml", bytes: `<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>` },
    ...extra,
  ]);
}

test("hidden info counts comments and note slides by their XML elements", async () => {
  const commentsXml = (count: number) => `<?xml version="1.0" encoding="UTF-8"?><comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><authors><author>Kim</author></authors><commentList>${Array.from({ length: count }, (_, index) => `<comment ref="A${index + 1}" authorId="0"/>`).join("")}</commentList></comments>`;
  const openpyxl = await xlsxWithEntries([{ filename: "xl/comments/comment1.xml", bytes: commentsXml(12) }]);
  assert.equal((await analyzeDocumentSize(openpyxl, "openpyxl.xlsx")).hiddenInfo.comments, 12);
  const mixedComments = `<?xml version="1.0" encoding="UTF-8"?><comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><authors><author>Kim</author></authors><commentList>${Array.from({ length: 12 }, (_, index) => `<comment ref="B${index + 1}" authorId="0"/>`).join("")}<comment ref="A1" authorId="0"><text><r><t>[Threaded comment] compatibility copy</t></r></text></comment></commentList></comments>`;
  const threaded = await xlsxWithEntries([
    { filename: "xl/comments/comment1.xml", bytes: mixedComments },
    {
      filename: "xl/threadedComments/threadedComment1.xml",
      bytes: `<?xml version="1.0" encoding="UTF-8"?><ThreadedComments xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments"><threadedComment ref="A1" id="1"/><threadedComment ref="A1" id="2" parentId="1"/></ThreadedComments>`,
    },
  ]);
  assert.equal((await analyzeDocumentSize(threaded, "threaded.xlsx")).hiddenInfo.comments, 14);

  const pptx = await pptxWithEntries([
    {
      filename: "ppt/comments/comment1.xml",
      bytes: `<?xml version="1.0" encoding="UTF-8"?><p:cmLst xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cm id="1"/><p:cm id="2"/><p:cm id="3"/></p:cmLst>`,
    },
    {
      filename: "ppt/comments/commentAuthors.xml",
      bytes: `<?xml version="1.0" encoding="UTF-8"?><p:cmAuthorLst xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cmAuthor id="1"/></p:cmAuthorLst>`,
    },
    {
      filename: "ppt/notesSlides/notesSlide1.xml",
      bytes: `<?xml version="1.0" encoding="UTF-8"?><p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:fld type="slidenum"><a:t>1</a:t></a:fld></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`,
    },
    {
      filename: "ppt/notesSlides/notesSlide2.xml",
      bytes: `<?xml version="1.0" encoding="UTF-8"?><p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Speaker note text</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`,
    },
    {
      filename: "ppt/notesSlides/notesSlide3.xml",
      bytes: `<?xml version="1.0" encoding="UTF-8"?><p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:fld type="slidenum"><a:t>3</a:t></a:fld></a:p><a:p><a:r><a:t>Another note</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`,
    },
  ]);
  const hidden = (await analyzeDocumentSize(pptx, "deck.pptx")).hiddenInfo;
  assert.equal(hidden.comments, 3);
  assert.equal(hidden.notesSlides, 2);
});

test("hidden info does not double count Excel threaded comment compatibility copies", async () => {
  const commentsPart = (list: string) => `<?xml version="1.0" encoding="UTF-8"?><comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><authors><author>Kim</author></authors><commentList>${list}</commentList></comments>`;
  const comment = (ref: string, text: string) => `<comment ref="${ref}" authorId="0"><text><r><t>${text}</t></r></text></comment>`;
  const threadedPart = (list: string) => `<?xml version="1.0" encoding="UTF-8"?><ThreadedComments xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments">${list}</ThreadedComments>`;
  const thread = (ref: string, id: string, parentId?: string) => `<threadedComment ref="${ref}" id="${id}"${parentId ? ` parentId="${parentId}"` : ""}/>`;
  const worksheetRels = (...targets: string[]) => `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${targets.map((target, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="${target}"/>`).join("")}</Relationships>`;
  const threadedA1 = thread("A1", "1") + thread("A1", "2", "1");

  const actual = await xlsxWithEntries([
    { filename: "xl/worksheets/_rels/sheet1.xml.rels", bytes: worksheetRels("../comments1.xml", "../threadedComments/threadedComment1.xml") },
    { filename: "xl/comments1.xml", bytes: commentsPart(comment(" a1 ", "[Threaded comment] compatibility copy")) },
    { filename: "xl/threadedComments/threadedComment1.xml", bytes: threadedPart(threadedA1) },
  ]);
  assert.equal((await analyzeDocumentSize(actual, "threaded-actual.xlsx")).hiddenInfo.comments, 2);

  const mapped = await xlsxWithEntries([
    { filename: "xl/worksheets/_rels/sheet1.xml.rels", bytes: worksheetRels("../comments1.xml", "/xl/threadedComments/threadedComment1.xml") },
    { filename: "xl/comments1.xml", bytes: commentsPart(comment("A1", "plain compatibility copy")) },
    { filename: "xl/threadedComments/threadedComment1.xml", bytes: threadedPart(threadedA1) },
  ]);
  assert.equal((await analyzeDocumentSize(mapped, "threaded-mapped.xlsx")).hiddenInfo.comments, 2);

  const markerOnly = await xlsxWithEntries([
    { filename: "xl/comments1.xml", bytes: commentsPart(comment("A1", "[Threaded comment] compatibility copy")) },
    { filename: "xl/threadedComments/threadedComment1.xml", bytes: threadedPart(threadedA1) },
  ]);
  assert.equal((await analyzeDocumentSize(markerOnly, "threaded-marker.xlsx")).hiddenInfo.comments, 2);

  const otherSheet = await xlsxWithEntries([
    { filename: "xl/worksheets/_rels/sheet1.xml.rels", bytes: worksheetRels("../comments1.xml", "../threadedComments/threadedComment1.xml") },
    { filename: "xl/worksheets/_rels/sheet2.xml.rels", bytes: worksheetRels("../comments2.xml") },
    { filename: "xl/comments1.xml", bytes: commentsPart(comment("A1", "plain compatibility copy")) },
    { filename: "xl/comments2.xml", bytes: commentsPart(comment("A1", "independent legacy note")) },
    { filename: "xl/threadedComments/threadedComment1.xml", bytes: threadedPart(threadedA1) },
  ]);
  assert.equal((await analyzeDocumentSize(otherSheet, "threaded-sheets.xlsx")).hiddenInfo.comments, 3);
});

test("document-compressor sources never reference @rhwp/core", async () => {
  const root = path.resolve("src/features/document-compressor");
  const files: string[] = [];
  const visit = async (directory: string) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) await visit(full);
      else files.push(full);
    }
  };
  await visit(root);
  assert.ok(files.length > 0);
  for (const file of files) {
    const content = await readFile(file, "utf8");
    assert.equal(content.includes("@rhwp/core"), false, `${file} references @rhwp/core`);
  }
});
