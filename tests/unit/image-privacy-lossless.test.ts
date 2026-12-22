import assert from "node:assert/strict";
import test from "node:test";
import { deflateSync } from "node:zlib";

import ExifReader from "exifreader";
import JSZip from "jszip";
import { PNG } from "pngjs";

import {
  extractJpegExifSegment,
  injectJpegExifSegment,
  readJpegOrientation,
  stripImageMetadata,
} from "../../src/features/image-privacy/metadataStripper.ts";
import { isHeicBuffer, isHeicFile } from "../../src/utils/heicDecode.ts";

function writeU16LE(buffer: Buffer, offset: number, value: number) {
  buffer.writeUInt16LE(value, offset);
}

function writeU32LE(buffer: Buffer, offset: number, value: number) {
  buffer.writeUInt32LE(value, offset);
}

function u16be(value: number) {
  const buffer = Buffer.alloc(2);
  buffer.writeUInt16BE(value, 0);
  return buffer;
}

function u32be(value: number) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value, 0);
  return buffer;
}

function ascii(value: string) {
  return Buffer.from(value, "latin1");
}

function buildIccProfile() {
  const profile = Buffer.alloc(132);
  profile.writeUInt32BE(profile.length, 0);
  profile.write("acsp", 36, "latin1");
  profile.writeUInt32BE(0, 128);
  return profile;
}

function buildTiff(orientation: number) {
  const make = ascii("WorklazyCam\0");
  const model = ascii("WL-100\0");
  const software = ascii("WorklazyTest 1.0\0");
  const dateTime = ascii("2026:12:22 14:30:22\0");
  const dateTimeOriginal = ascii("2026:12:22 14:30:22\0");
  const lensModel = ascii("WL Lens 24mm\0");
  const latitude = Buffer.alloc(24);
  [37, 1, 33, 1, 0, 1].forEach((value, index) => writeU32LE(latitude, index * 4, value));
  const longitude = Buffer.alloc(24);
  [126, 1, 58, 1, 0, 1].forEach((value, index) => writeU32LE(longitude, index * 4, value));

  const ifd0Offset = 8;
  const ifd0Count = 7;
  const ifd0Size = 2 + ifd0Count * 12 + 4;
  const exifOffset = ifd0Offset + ifd0Size;
  const exifCount = 2;
  const exifSize = 2 + exifCount * 12 + 4;
  const gpsOffset = exifOffset + exifSize;
  const gpsCount = 5;
  const gpsSize = 2 + gpsCount * 12 + 4;
  let cursor = gpsOffset + gpsSize;
  const makeOffset = cursor; cursor += make.length;
  const modelOffset = cursor; cursor += model.length;
  const softwareOffset = cursor; cursor += software.length;
  const dateTimeOffset = cursor; cursor += dateTime.length;
  const dateTimeOriginalOffset = cursor; cursor += dateTimeOriginal.length;
  const lensModelOffset = cursor; cursor += lensModel.length;
  const latitudeOffset = cursor; cursor += latitude.length;
  const longitudeOffset = cursor; cursor += longitude.length;

  const tiff = Buffer.alloc(cursor);
  tiff.write("II", 0, "latin1");
  writeU16LE(tiff, 2, 42);
  writeU32LE(tiff, 4, ifd0Offset);

  const writeEntry = (offset: number, tag: number, type: number, count: number, value: number | Buffer) => {
    writeU16LE(tiff, offset, tag);
    writeU16LE(tiff, offset + 2, type);
    writeU32LE(tiff, offset + 4, count);
    if (typeof value === "number") writeU32LE(tiff, offset + 8, value);
    else value.copy(tiff, offset + 8);
  };

  writeU16LE(tiff, ifd0Offset, ifd0Count);
  let pos = ifd0Offset + 2;
  writeEntry(pos, 0x010f, 2, make.length, makeOffset); pos += 12;
  writeEntry(pos, 0x0110, 2, model.length, modelOffset); pos += 12;
  writeEntry(pos, 0x0112, 3, 1, Buffer.from([orientation & 0xff, 0, 0, 0])); pos += 12;
  writeEntry(pos, 0x0131, 2, software.length, softwareOffset); pos += 12;
  writeEntry(pos, 0x0132, 2, dateTime.length, dateTimeOffset); pos += 12;
  writeEntry(pos, 0x8769, 4, 1, exifOffset); pos += 12;
  writeEntry(pos, 0x8825, 4, 1, gpsOffset);
  writeU32LE(tiff, ifd0Offset + 2 + ifd0Count * 12, 0);

  writeU16LE(tiff, exifOffset, exifCount);
  pos = exifOffset + 2;
  writeEntry(pos, 0x9003, 2, dateTimeOriginal.length, dateTimeOriginalOffset); pos += 12;
  writeEntry(pos, 0xa434, 2, lensModel.length, lensModelOffset);
  writeU32LE(tiff, exifOffset + 2 + exifCount * 12, 0);

  writeU16LE(tiff, gpsOffset, gpsCount);
  pos = gpsOffset + 2;
  writeEntry(pos, 0x0000, 1, 4, Buffer.from([2, 3, 0, 0])); pos += 12;
  writeEntry(pos, 0x0001, 2, 2, Buffer.from("N\0\0\0", "latin1")); pos += 12;
  writeEntry(pos, 0x0002, 5, 3, latitudeOffset); pos += 12;
  writeEntry(pos, 0x0003, 2, 2, Buffer.from("E\0\0\0", "latin1")); pos += 12;
  writeEntry(pos, 0x0004, 5, 3, longitudeOffset);
  writeU32LE(tiff, gpsOffset + 2 + gpsCount * 12, 0);

  make.copy(tiff, makeOffset);
  model.copy(tiff, modelOffset);
  software.copy(tiff, softwareOffset);
  dateTime.copy(tiff, dateTimeOffset);
  dateTimeOriginal.copy(tiff, dateTimeOriginalOffset);
  lensModel.copy(tiff, lensModelOffset);
  latitude.copy(tiff, latitudeOffset);
  longitude.copy(tiff, longitudeOffset);
  return tiff;
}

function jpegSegment(marker: number, payload: Buffer) {
  return Buffer.concat([Buffer.from([0xff, marker]), u16be(payload.length + 2), payload]);
}

function buildXmp() {
  return `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:CreatorTool="WorklazyXmp"/></rdf:RDF></x:xmpmeta>`;
}

function buildIptcPayload() {
  const dataset = Buffer.concat([
    Buffer.from([0x1c, 0x02, 0x05, 0x00, 0x06]),
    ascii("Hidden"),
  ]);
  const name = Buffer.from([0, 0]);
  const resource = Buffer.concat([
    ascii("8BIM"),
    Buffer.from([0x04, 0x04]),
    name,
    u32be(dataset.length),
    dataset,
    dataset.length % 2 ? Buffer.from([0]) : Buffer.alloc(0),
  ]);
  return Buffer.concat([ascii("Photoshop 3.0\0"), resource]);
}

interface JpegFixtureOptions {
  orientation?: number;
}

function buildJpegFixture(options: JpegFixtureOptions = {}) {
  const orientation = options.orientation ?? 1;
  const tiff = buildTiff(orientation);
  const app0 = jpegSegment(0xe0, Buffer.from([0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]));
  const app1Exif = jpegSegment(0xe1, Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]));
  const app1Xmp = jpegSegment(0xe1, Buffer.concat([Buffer.from("http://ns.adobe.com/xap/1.0/\0", "latin1"), Buffer.from(buildXmp(), "utf8")]));
  const iccProfile = buildIccProfile();
  const app2Icc = jpegSegment(0xe2, Buffer.concat([Buffer.from("ICC_PROFILE\0", "latin1"), Buffer.from([1, 1]), iccProfile]));
  const app13Iptc = jpegSegment(0xed, buildIptcPayload());
  const dqt = jpegSegment(0xdb, Buffer.concat([Buffer.from([0]), Buffer.alloc(64, 1)]));
  const sof = jpegSegment(0xc0, Buffer.from([8, 0, 2, 0, 2, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]));
  const comment = jpegSegment(0xfe, ascii("Private comment"));
  const sosPayload = Buffer.from([3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0]);
  const sos = jpegSegment(0xda, sosPayload);
  const entropy = Buffer.from([0x12, 0x34, 0xff, 0x00, 0x7a, 0x55]);
  const bytes = Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    app0, app1Exif, app1Xmp, app2Icc, app13Iptc,
    dqt, sof, comment, sos, entropy, Buffer.from([0xff, 0xd9]),
  ]);
  return { bytes, app0, app1Exif, app2Icc, entropy, sosTail: Buffer.concat([sos, entropy, Buffer.from([0xff, 0xd9])]) };
}

function crc32(bytes: Buffer) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer) {
  const typeBytes = Buffer.from(type, "latin1");
  return Buffer.concat([u32be(data.length), typeBytes, data, u32be(crc32(Buffer.concat([typeBytes, data])) )]);
}

function parsePngChunks(bytes: Buffer) {
  assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  const chunks: Array<{ type: string; raw: Buffer; data: Buffer }> = [];
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.subarray(offset + 4, offset + 8).toString("latin1");
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    const raw = bytes.subarray(offset, offset + 12 + length);
    chunks.push({ type, raw, data });
    offset += 12 + length;
    if (type === "IEND") break;
  }
  return chunks;
}

function buildPngFixture() {
  const png = new PNG({ width: 8, height: 8 });
  for (let y = 0; y < png.height; y += 1) {
    for (let x = 0; x < png.width; x += 1) {
      const index = (y * png.width + x) * 4;
      png.data.set([x * 31, y * 29, (x + y) * 17, 255], index);
    }
  }
  const base = Buffer.from(PNG.sync.write(png));
  const baseChunks = parsePngChunks(base);
  const ihdr = baseChunks.find((chunk) => chunk.type === "IHDR")!.raw;
  const idat = baseChunks.filter((chunk) => chunk.type === "IDAT").map((chunk) => chunk.raw);
  const iend = baseChunks.find((chunk) => chunk.type === "IEND")!.raw;
  const iccProfile = buildIccProfile();
  const iccp = pngChunk("iCCP", Buffer.concat([ascii("ICC Profile\0"), Buffer.from([0]), deflateSync(iccProfile)]));
  const exif = pngChunk("eXIf", buildTiff(6));
  const text = pngChunk("tEXt", ascii("Author\0Private Author"));
  const ztxt = pngChunk("zTXt", Buffer.concat([ascii("Comment\0"), Buffer.from([0]), deflateSync(Buffer.from("Private zTXt"))]));
  const xmpText = Buffer.concat([
    ascii("XML:com.adobe.xmp\0"),
    Buffer.from([0, 0, 0, 0]),
    Buffer.from(buildXmp(), "utf8"),
  ]);
  const xmp = pngChunk("iTXt", xmpText);
  const itxt = pngChunk("iTXt", Buffer.concat([ascii("Note\0"), Buffer.from([0, 0, 0, 0]), Buffer.from("Private note", "utf8")]));
  const timeData = Buffer.alloc(7);
  timeData.writeUInt16BE(2026, 0);
  timeData.set([12, 22, 14, 30, 22], 2);
  const time = pngChunk("tIME", timeData);
  const bytes = Buffer.concat([base.subarray(0, 8), ihdr, iccp, exif, text, ztxt, xmp, itxt, time, ...idat, iend]);
  return { bytes, ihdr, idat, iend, iccp, pixels: Buffer.from(png.data) };
}

function riffChunk(id: string, data: Buffer) {
  const padded = data.length % 2 ? Buffer.concat([data, Buffer.from([0])]) : data;
  const chunk = Buffer.concat([ascii(id), Buffer.alloc(4), padded]);
  writeU32LE(chunk, 4, data.length);
  return chunk;
}

function buildWebpFixture() {
  const flags = 0x20 | 0x10 | 0x08 | 0x04; // ICC | ALPH | EXIF | XMP
  const vp8xData = Buffer.from([flags, 0, 0, 0, 7, 0, 0, 7, 0, 0]);
  const iccProfile = buildIccProfile();
  const iccp = riffChunk("ICCP", iccProfile);
  const alph = riffChunk("ALPH", Buffer.from([0x00, 0x01]));
  const vp8Data = Buffer.from([0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x80]);
  const vp8 = riffChunk("VP8 ", vp8Data);
  const tiff = buildTiff(6);
  const exif = riffChunk("EXIF", Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]));
  const xmp = riffChunk("XMP ", Buffer.from(buildXmp(), "utf8"));
  const body = Buffer.concat([riffChunk("VP8X", vp8xData), iccp, alph, vp8, exif, xmp]);
  const bytes = Buffer.concat([ascii("RIFF"), Buffer.alloc(4), ascii("WEBP"), body]);
  writeU32LE(bytes, 4, bytes.length - 8);
  return { bytes, iccp, alph, vp8, exifRaw: exif, xmpRaw: xmp };
}

function loadTags(bytes: Buffer | Uint8Array) {
  return ExifReader.load(bytes instanceof Buffer ? bytes : Buffer.from(bytes), { async: false, expanded: true }) as Record<string, any>;
}

function metadataCount(tags: Record<string, any>) {
  return ["exif", "gps", "xmp", "iptc"].reduce((sum, key) => {
    const group = tags[key];
    if (!group || typeof group !== "object") return sum;
    return sum + Object.keys(group).filter((name) => name !== "_raw").length;
  }, 0);
}

test("JPEG stripping removes EXIF/XMP/IPTC/COM while preserving ICC and entropy bytes exactly", () => {
  const { bytes, app2Icc, entropy, sosTail } = buildJpegFixture({ orientation: 1 });
  const before = loadTags(bytes);
  assert.ok(before.gps?.Latitude, "original GPS latitude should be readable");
  assert.ok(before.gps?.Longitude, "original GPS longitude should be readable");
  assert.ok(before.exif?.Make, "original Make should be readable");
  assert.ok(before.exif?.Model, "original Model should be readable");
  assert.ok(before.xmp && Object.keys(before.xmp).length > 0, "original XMP should be readable");
  assert.ok(before.iptc && Object.keys(before.iptc).length > 0, "original IPTC should be readable");

  const result = stripImageMetadata(bytes, { keepOrientation: true });
  assert.equal(result.format, "jpeg");
  assert.equal(result.mimeType, "image/jpeg");
  assert.equal(result.orientation, 1);
  assert.equal(result.removedCount, 4);
  assert.equal(result.keptIcc, true);
  const output = Buffer.from(result.bytes);
  const after = loadTags(output);
  assert.equal(metadataCount(after), 0, "metadata groups must be empty after stripping");
  assert.ok(output.includes(app2Icc), "APP2 ICC segment must be byte-identical");
  assert.ok(output.includes(entropy), "entropy bytes must be preserved");
  assert.ok(output.subarray(output.indexOf(Buffer.from([0xff, 0xda]))).equals(sosTail), "SOS through EOI must be byte-identical");
  assert.equal(readJpegOrientation(output), null);
});

test("PNG stripping removes eXIf/tEXt/zTXt/iTXt/tIME and preserves pixel/color chunks and pixels", () => {
  const { bytes, ihdr, idat, iend, iccp, pixels } = buildPngFixture();
  const before = loadTags(bytes);
  assert.ok(before.gps?.Latitude, "original PNG eXIf GPS should be readable");
  assert.ok(before.xmp && Object.keys(before.xmp).length > 0, "original PNG XMP should be readable");

  const result = stripImageMetadata(bytes);
  assert.equal(result.format, "png");
  assert.equal(result.mimeType, "image/png");
  assert.equal(result.orientation, 6);
  assert.equal(result.removedCount, 6);
  assert.equal(result.keptIcc, true);
  const output = Buffer.from(result.bytes);
  const after = loadTags(output);
  assert.equal(metadataCount(after), 0, "metadata groups must be empty after stripping");
  const chunks = parsePngChunks(output);
  const types = chunks.map((chunk) => chunk.type);
  for (const removed of ["eXIf", "tEXt", "zTXt", "iTXt", "tIME"]) assert.ok(!types.includes(removed), `${removed} chunk should be removed`);
  assert.ok(chunks.find((chunk) => chunk.type === "IHDR")!.raw.equals(ihdr), "IHDR must be byte-identical");
  assert.ok(chunks.find((chunk) => chunk.type === "IEND")!.raw.equals(iend), "IEND must be byte-identical");
  assert.ok(chunks.find((chunk) => chunk.type === "iCCP")!.raw.equals(iccp), "iCCP must be byte-identical");
  const outputIdat = chunks.filter((chunk) => chunk.type === "IDAT").map((chunk) => chunk.raw);
  assert.equal(outputIdat.length, idat.length);
  outputIdat.forEach((raw, index) => assert.ok(raw.equals(idat[index]), `IDAT ${index} must be byte-identical`));
  const decodedBefore = PNG.sync.read(bytes);
  const decodedAfter = PNG.sync.read(output);
  assert.deepEqual([decodedAfter.width, decodedAfter.height], [decodedBefore.width, decodedBefore.height]);
  assert.ok(Buffer.from(decodedAfter.data).equals(Buffer.from(decodedBefore.data)), "decoded pixels must match");
  assert.ok(Buffer.from(decodedAfter.data).equals(pixels), "decoded pixels must match source");
});

test("WebP stripping removes EXIF/XMP, clears only their VP8X bits, and preserves data chunks", () => {
  const { bytes, iccp, alph, vp8 } = buildWebpFixture();
  const before = loadTags(bytes);
  assert.ok(before.gps?.Latitude, "original WebP EXIF GPS should be readable");
  assert.ok(before.xmp && Object.keys(before.xmp).length > 0, "original WebP XMP should be readable");

  const result = stripImageMetadata(bytes);
  assert.equal(result.format, "webp");
  assert.equal(result.mimeType, "image/webp");
  assert.equal(result.orientation, 6);
  assert.equal(result.removedCount, 2);
  assert.equal(result.keptIcc, true);
  const output = Buffer.from(result.bytes);
  assert.equal(output.readUInt32LE(4), output.length - 8, "RIFF size header must match output length");
  const after = loadTags(output);
  assert.equal(metadataCount(after), 0, "metadata groups must be empty after stripping");
  const vp8xOffset = output.indexOf(ascii("VP8X"));
  assert.ok(vp8xOffset > 0, "VP8X chunk must remain");
  assert.equal(output[vp8xOffset + 8], 0x30, "ICC and ALPH flag bits must remain set while EXIF/XMP bits are cleared");
  assert.ok(output.includes(iccp), "ICCP chunk must be byte-identical");
  assert.ok(output.includes(alph), "ALPH chunk must be byte-identical");
  assert.ok(output.includes(vp8), "VP8 chunk must be byte-identical");
  assert.ok(!output.includes(ascii("EXIF")));
  assert.ok(!output.includes(ascii("XMP ")));
});

test("JPEG rotated photo keeps only Orientation when requested and removes it otherwise", () => {
  const { bytes, app2Icc, entropy, sosTail } = buildJpegFixture({ orientation: 6 });
  const keep = stripImageMetadata(bytes, { keepOrientation: true });
  assert.equal(keep.orientation, 6);
  assert.equal(keep.removedCount, 4);
  assert.equal(keep.keptIcc, true);
  const keptOutput = Buffer.from(keep.bytes);
  assert.equal(readJpegOrientation(keptOutput), 6);
  const keptTags = loadTags(keptOutput);
  assert.ok(keptTags.exif?.Orientation, "Orientation must remain readable");
  assert.equal(Number(keptTags.exif.Orientation.value), 6);
  for (const tag of ["Make", "Model", "Software", "DateTime", "DateTimeOriginal", "LensModel"]) {
    assert.ok(!keptTags.exif?.[tag], `${tag} must be removed`);
  }
  assert.ok(!keptTags.gps || Object.keys(keptTags.gps).filter((key) => key !== "_raw").length === 0);
  assert.ok(!keptTags.xmp || Object.keys(keptTags.xmp).length === 0);
  assert.ok(!keptTags.iptc || Object.keys(keptTags.iptc).length === 0);
  assert.ok(keptOutput.includes(app2Icc));
  assert.ok(keptOutput.includes(entropy));
  assert.ok(keptOutput.subarray(keptOutput.indexOf(Buffer.from([0xff, 0xda]))).equals(sosTail));

  const remove = stripImageMetadata(bytes, { keepOrientation: false });
  const removedOutput = Buffer.from(remove.bytes);
  assert.equal(readJpegOrientation(removedOutput), null);
  assert.equal(metadataCount(loadTags(removedOutput)), 0);
  assert.ok(removedOutput.includes(app2Icc));
  assert.ok(removedOutput.subarray(removedOutput.indexOf(Buffer.from([0xff, 0xda]))).equals(sosTail));
});

test("extract/inject JPEG EXIF roundtrip preserves EXIF and normalizes Orientation to 1", () => {
  const { bytes, entropy } = buildJpegFixture({ orientation: 6 });
  const exifSegment = extractJpegExifSegment(bytes);
  assert.ok(exifSegment, "original JPEG EXIF segment should be extractable");
  assert.equal(exifSegment![0], 0xff);
  assert.equal(exifSegment![1], 0xe1);
  const stripped = Buffer.from(stripImageMetadata(bytes, { keepOrientation: false }).bytes);
  assert.equal(readJpegOrientation(stripped), null);

  const injected = Buffer.from(injectJpegExifSegment(stripped, exifSegment!, true));
  assert.equal(readJpegOrientation(injected), 1);
  const tags = loadTags(injected);
  assert.equal(tags.exif?.Make?.description, "WorklazyCam");
  assert.equal(tags.exif?.Model?.description, "WL-100");
  assert.equal(Number(tags.exif.Orientation.value), 1);
  assert.ok(tags.gps?.Latitude, "GPS tags should be restored with the original segment");
  assert.ok(injected.includes(entropy), "injected output must retain original entropy bytes");
});

test("HEIC file and ISO BMFF ftyp brand detection", () => {
  assert.equal(isHeicFile({ name: "IMG_0001.HEIC", type: "" }), true);
  assert.equal(isHeicFile({ name: "photo.heif", type: "application/octet-stream" }), true);
  assert.equal(isHeicFile({ name: "photo.bin", type: "image/heic" }), true);
  assert.equal(isHeicFile({ name: "photo.bin", type: "image/heif-sequence" }), true);
  assert.equal(isHeicFile({ name: "photo.jpg", type: "image/jpeg" }), false);

  const heicBox = Buffer.concat([u32be(24), ascii("ftyp"), ascii("heic"), Buffer.alloc(4), ascii("mif1"), ascii("heic")]);
  assert.equal(isHeicBuffer(heicBox), true);
  const compatibleBox = Buffer.concat([u32be(20), ascii("ftyp"), ascii("isom"), Buffer.alloc(4), ascii("mif1")]);
  assert.equal(isHeicBuffer(compatibleBox), true);
  const mp4Box = Buffer.concat([u32be(20), ascii("ftyp"), ascii("isom"), Buffer.alloc(4), ascii("mp41")]);
  assert.equal(isHeicBuffer(mp4Box), false);
  assert.equal(isHeicBuffer(buildJpegFixture().bytes), false);
});

test("worker output names add the metadata suffix and deduplicate repeated names", async () => {
  const simple = new PNG({ width: 2, height: 2 });
  simple.data.fill(255);
  const pngBytes = PNG.sync.write(simple);
  const messages: any[] = [];
  const previousSelf = (globalThis as any).self;
  (globalThis as any).self = {
    postMessage: (value: any) => messages.push(value),
    onmessage: null,
  };
  try {
    await import("../../src/features/image-privacy/image-privacy.worker.ts?output-name-test");
    const workerSelf = (globalThis as any).self;
    const input = (name: string) => ({
      name,
      type: "image/png",
      buffer: pngBytes.buffer.slice(pngBytes.byteOffset, pngBytes.byteOffset + pngBytes.byteLength),
    });

    await workerSelf.onmessage({
      data: { type: "clean", files: [input("same.png"), input("same.png")], language: "ko", anonymizeNames: false, orientationMode: "keep-orientation" },
    });
    const korean = messages.at(-1);
    assert.equal(korean.type, "result");
    assert.deepEqual(korean.cleanedFiles.map((file: any) => file.fileName), ["same-메타데이터제거.png", "same-2-메타데이터제거.png"]);
    assert.deepEqual(korean.items.map((item: any) => item.outputName), ["same-메타데이터제거.png", "same-2-메타데이터제거.png"]);
    const archive = await JSZip.loadAsync(korean.buffer);
    assert.deepEqual(Object.keys(archive.files).sort(), ["same-2-메타데이터제거.png", "same-메타데이터제거.png"].sort());

    await workerSelf.onmessage({
      data: { type: "clean", files: [input("same.png"), input("same.png")], language: "en", anonymizeNames: true, orientationMode: "keep-orientation" },
    });
    const english = messages.at(-1);
    assert.equal(english.type, "result");
    assert.deepEqual(english.cleanedFiles.map((file: any) => file.fileName), ["photo-01.png", "photo-02.png"]);
    assert.deepEqual(english.items.map((item: any) => item.outputName), ["photo-01.png", "photo-02.png"]);
  } finally {
    if (previousSelf === undefined) delete (globalThis as any).self;
    else (globalThis as any).self = previousSelf;
  }
});

test("JPEG stripping drops post-EOI trailing auxiliary JPEG carrying GPS EXIF completely", () => {
  const primary = buildJpegFixture({ orientation: 1 });
  const secondary = buildJpegFixture({ orientation: 1 });
  const combined = Buffer.concat([primary.bytes, secondary.bytes]);

  const cleanPrimary = Buffer.from(stripImageMetadata(primary.bytes, { keepOrientation: false }).bytes);
  const result = stripImageMetadata(combined, { keepOrientation: false });
  const output = Buffer.from(result.bytes);

  assert.equal(output[output.length - 2], 0xff, "output must end with EOI marker (0xFF)");
  assert.equal(output[output.length - 1], 0xd9, "output must end with EOI marker (0xD9)");
  assert.ok(output.equals(cleanPrimary), "post-EOI auxiliary JPEG bytes must be completely discarded");
  assert.equal(output.indexOf(Buffer.from("Exif\0\0", "latin1")), -1, "no Exif header may remain anywhere in output");
  assert.equal(output.indexOf(Buffer.from("WorklazyCam", "latin1")), -1, "no device make may remain anywhere in output");
  assert.equal(output.indexOf(Buffer.from([0xff, 0xd8]), 2), -1, "no second SOI marker may remain anywhere in output");
  assert.equal(metadataCount(loadTags(output)), 0, "primary metadata must be empty");
});

test("JPEG allowlist keeps JFIF, ICC_PROFILE APP2, and Adobe APP14 while removing MPF APP2, JFXX APP0, and C2PA APP11", () => {
  const base = buildJpegFixture({ orientation: 1 });
  const app0Jfxx = jpegSegment(0xe0, Buffer.concat([ascii("JFXX\0"), Buffer.from([0x10, 0xaa, 0xbb, 0xcc])]));
  const app2Mpf = jpegSegment(0xe2, Buffer.concat([ascii("MPF\0"), Buffer.from([0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08])]));
  const app11C2pa = jpegSegment(0xeb, Buffer.concat([ascii("JP"), Buffer.from([0x00, 0x01]), ascii("jumbc2pa-manifest-secret")]));
  const app14Adobe = jpegSegment(0xee, Buffer.concat([ascii("Adobe"), Buffer.from([0x00, 0x64, 0x00, 0x00, 0x00, 0x00, 0x01])]));
  const dqtIndex = base.bytes.indexOf(Buffer.from([0xff, 0xdb]));
  assert.ok(dqtIndex > 2, "fixture should contain DQT");
  const withExtraApp = Buffer.concat([
    base.bytes.subarray(0, dqtIndex),
    app0Jfxx,
    app2Mpf,
    app11C2pa,
    app14Adobe,
    base.bytes.subarray(dqtIndex),
  ]);

  const result = stripImageMetadata(withExtraApp, { keepOrientation: false });
  const output = Buffer.from(result.bytes);

  assert.equal(result.keptIcc, true);
  assert.ok(output.includes(base.app0), "JFIF APP0 must be preserved");
  assert.ok(output.includes(base.app2Icc), "ICC_PROFILE APP2 must be preserved");
  assert.ok(output.includes(app14Adobe), "Adobe APP14 must be preserved");
  assert.equal(output.includes(ascii("JFXX\0")), false, "JFXX thumbnail APP0 must be removed");
  assert.equal(output.includes(ascii("MPF\0")), false, "MPF APP2 must be removed");
  assert.equal(output.includes(ascii("c2pa-manifest-secret")), false, "C2PA APP11 payload must be removed");
  assert.equal(output.includes(app11C2pa), false, "APP11 segment must be removed");
  assert.equal(metadataCount(loadTags(output)), 0);
});

test("PNG allowlist removes unknown private chunks and drops trailing bytes after IEND", () => {
  const fixture = buildPngFixture();
  const privateChunk = pngChunk("prIv", ascii("SecretPrivateChunkPayload"));
  const idatOffset = fixture.bytes.indexOf(fixture.idat[0]);
  assert.ok(idatOffset > 8);
  const trailer = Buffer.from("TRAILING_GPS_37.55_126.97_DEVICE_SECRET", "utf8");
  const input = Buffer.concat([
    fixture.bytes.subarray(0, idatOffset),
    privateChunk,
    fixture.bytes.subarray(idatOffset),
    trailer,
  ]);

  const result = stripImageMetadata(input);
  const output = Buffer.from(result.bytes);

  assert.equal(result.keptIcc, true);
  assert.ok(output.subarray(output.length - fixture.iend.length).equals(fixture.iend), "output must end immediately at IEND");
  assert.equal(output.includes(ascii("SecretPrivateChunkPayload")), false, "unknown private chunk must be removed");
  assert.equal(output.includes(trailer), false, "trailing bytes after IEND must be completely discarded");
  const decoded = PNG.sync.read(output);
  assert.ok(Buffer.from(decoded.data).equals(fixture.pixels), "PNG pixels must remain lossless");
});

test("WebP allowlist removes unknown metadata chunks and trailing bytes past RIFF size while recalculating RIFF length", () => {
  const fixture = buildWebpFixture();
  const unknownChunk = riffChunk("C2PA", Buffer.from("SensitiveC2paPayload", "utf8"));
  const bodyWithUnknown = Buffer.concat([fixture.bytes.subarray(12), unknownChunk]);
  const riffWithUnknown = Buffer.concat([ascii("RIFF"), Buffer.alloc(4), ascii("WEBP"), bodyWithUnknown]);
  writeU32LE(riffWithUnknown, 4, riffWithUnknown.length - 8);
  const trailer = Buffer.from("WEBP_TRAILING_GPS_37.55_SECRET", "utf8");
  const input = Buffer.concat([riffWithUnknown, trailer]);

  const result = stripImageMetadata(input);
  const output = Buffer.from(result.bytes);

  assert.equal(result.keptIcc, true);
  assert.equal(output.readUInt32LE(4), output.length - 8, "RIFF size header must match exact stripped output length");
  assert.equal(output.includes(ascii("C2PA")), false, "unknown C2PA chunk must be removed");
  assert.equal(output.includes(ascii("SensitiveC2paPayload")), false, "unknown chunk payload must be removed");
  assert.equal(output.includes(trailer), false, "trailing bytes beyond RIFF size must be completely discarded");
  assert.ok(output.includes(fixture.iccp), "ICCP chunk must be preserved");
  assert.ok(output.includes(fixture.alph), "ALPH chunk must be preserved");
  assert.ok(output.includes(fixture.vp8), "VP8 chunk must be preserved");
  const vp8xOffset = output.indexOf(ascii("VP8X"));
  assert.ok(vp8xOffset > 0);
  assert.equal(output[vp8xOffset + 8], 0x30, "VP8X must keep ICC/ALPH bits and clear EXIF/XMP bits");
  assert.equal(metadataCount(loadTags(output)), 0);
});
