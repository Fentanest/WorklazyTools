export type ImageFormat = "jpeg" | "png" | "webp";

export interface StripImageOptions {
  /** Keep only a minimal EXIF Orientation tag (2-8) for rotated JPEGs. */
  keepOrientation?: boolean;
}

export interface FormatStripResult {
  bytes: Uint8Array;
  removedCount: number;
  orientation: number | null;
  keptIcc: boolean;
}

export interface StripImageResult extends FormatStripResult {
  mimeType: string;
  format: ImageFormat;
}

interface JpegSegment {
  marker: number;
  start: number;
  payloadStart: number;
  end: number;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_ALLOWED_CHUNKS = new Set([
  "IHDR", "PLTE", "IDAT", "IEND",
  "tRNS", "cHRM", "gAMA", "iCCP", "sBIT", "sRGB", "bKGD", "pHYs",
  "acTL", "fcTL", "fdAT", "cICP", "mDCv", "cLLi",
]);
const WEBP_ALLOWED_CHUNKS = new Set(["VP8 ", "VP8L", "VP8X", "ICCP", "ALPH", "ANIM", "ANMF"]);
const EXIF_HEADER = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00]; // "Exif\0\0"
const JFIF_HEADER = [0x4a, 0x46, 0x49, 0x46, 0x00]; // "JFIF\0"
const ICC_HEADER = [0x49, 0x43, 0x43, 0x5f, 0x50, 0x52, 0x4f, 0x46, 0x49, 0x4c, 0x45, 0x00]; // "ICC_PROFILE\0"
const ADOBE_HEADER = [0x41, 0x64, 0x6f, 0x62, 0x65]; // "Adobe"

export function stripImageMetadata(input: ArrayBuffer | Uint8Array, options: StripImageOptions = {}): StripImageResult {
  const bytes = toBytes(input);
  if (isJpeg(bytes)) {
    return { ...stripJpegMetadata(bytes, options), mimeType: "image/jpeg", format: "jpeg" };
  }
  if (isPng(bytes)) {
    return { ...stripPngMetadata(bytes), mimeType: "image/png", format: "png" };
  }
  if (isWebp(bytes)) {
    return { ...stripWebpMetadata(bytes), mimeType: "image/webp", format: "webp" };
  }
  throw new Error("UNSUPPORTED_IMAGE_FORMAT");
}

export function stripJpegMetadata(input: ArrayBuffer | Uint8Array, options: StripImageOptions = {}): FormatStripResult {
  const bytes = toBytes(input);
  if (!isJpeg(bytes)) throw new Error("INVALID_JPEG");
  const segments = parseJpegSegments(bytes);
  let orientation: number | null = null;
  for (const segment of segments) {
    if (segment.marker !== 0xe1) continue;
    const value = readExifOrientationInSegment(bytes, segment);
    if (value !== null) {
      orientation = value;
      break;
    }
  }
  const keepOrientation = options.keepOrientation === true && orientation !== null && orientation >= 2 && orientation <= 8;
  const parts: Uint8Array[] = [bytes.subarray(0, 2)];
  let removedCount = 0;
  let keptIcc = false;
  let insertedOrientation = false;
  for (const segment of segments) {
    if (segment.marker === 0xe0) {
      if (isJfifApp0Segment(bytes, segment)) {
        const jfif = stripJfifThumbnailIfPresent(bytes, segment);
        parts.push(jfif.bytes);
        if (jfif.strippedThumbnail) removedCount += 1;
      } else {
        removedCount += 1;
      }
      continue;
    }
    if (segment.marker === 0xe1) {
      removedCount += 1;
      if (keepOrientation && !insertedOrientation) {
        parts.push(minimalOrientationExifSegment(orientation as number));
        insertedOrientation = true;
      }
      continue;
    }
    if (segment.marker === 0xe2) {
      if (isIccApp2Segment(bytes, segment)) {
        keptIcc = true;
        parts.push(bytes.subarray(segment.start, segment.end));
      } else {
        removedCount += 1;
      }
      continue;
    }
    if (segment.marker === 0xee) {
      if (isAdobeApp14Segment(bytes, segment)) {
        parts.push(bytes.subarray(segment.start, segment.end));
      } else {
        removedCount += 1;
      }
      continue;
    }
    if (isAllowedCoreJpegMarker(segment.marker)) {
      parts.push(bytes.subarray(segment.start, segment.end));
      continue;
    }
    removedCount += 1;
  }
  const lastEnd = segments.length ? segments[segments.length - 1].end : 2;
  if (lastEnd < bytes.length) removedCount += 1;
  return { bytes: concatBytes(parts), removedCount, orientation, keptIcc };
}

export function stripPngMetadata(input: ArrayBuffer | Uint8Array): FormatStripResult {
  const bytes = toBytes(input);
  if (!isPng(bytes)) throw new Error("INVALID_PNG");
  const parts: Uint8Array[] = [bytes.subarray(0, 8)];
  let offset = 8;
  let removedCount = 0;
  let keptIcc = false;
  let orientation: number | null = null;
  let sawIend = false;
  while (offset + 12 <= bytes.length) {
    const length = readUint32BE(bytes, offset);
    const type = ascii(bytes, offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const chunkEnd = dataEnd + 4;
    if (chunkEnd > bytes.length) throw new Error("INVALID_PNG");
    if (type === "eXIf") {
      if (orientation === null) orientation = parseTiffOrientation(bytes, dataStart, dataEnd);
      removedCount += 1;
    } else if (PNG_ALLOWED_CHUNKS.has(type)) {
      if (type === "iCCP") keptIcc = true;
      parts.push(bytes.subarray(offset, chunkEnd));
    } else {
      removedCount += 1;
    }
    offset = chunkEnd;
    if (type === "IEND") {
      sawIend = true;
      break;
    }
  }
  if (!sawIend) throw new Error("INVALID_PNG");
  if (offset < bytes.length) removedCount += 1;
  return { bytes: concatBytes(parts), removedCount, orientation, keptIcc };
}

export function stripWebpMetadata(input: ArrayBuffer | Uint8Array): FormatStripResult {
  const bytes = toBytes(input);
  if (!isWebp(bytes)) throw new Error("INVALID_WEBP");
  const riffSize = readUint32LE(bytes, 4);
  if (riffSize < 4) throw new Error("INVALID_WEBP");
  const riffEnd = 8 + riffSize;
  if (riffEnd > bytes.length) throw new Error("INVALID_WEBP");
  const parts: Uint8Array[] = [];
  let offset = 12;
  let removedCount = 0;
  let keptIcc = false;
  let orientation: number | null = null;
  while (offset + 8 <= riffEnd) {
    const id = ascii(bytes, offset, offset + 4);
    const size = readUint32LE(bytes, offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + size;
    const paddedEnd = dataEnd + (size & 1);
    if (dataEnd > riffEnd || paddedEnd > riffEnd) throw new Error("INVALID_WEBP");
    if (id === "EXIF") {
      if (orientation === null) orientation = parseWebpExifOrientation(bytes, dataStart, dataEnd);
      removedCount += 1;
      offset = paddedEnd;
      continue;
    }
    if (!WEBP_ALLOWED_CHUNKS.has(id)) {
      removedCount += 1;
      offset = paddedEnd;
      continue;
    }
    if (id === "VP8X") {
      if (size < 10) throw new Error("INVALID_WEBP");
      const copy = bytes.slice(offset, paddedEnd);
      copy[8] = copy[8] & ~(0x08 | 0x04);
      parts.push(copy);
      offset = paddedEnd;
      continue;
    }
    if (id === "ICCP") keptIcc = true;
    parts.push(bytes.subarray(offset, paddedEnd));
    offset = paddedEnd;
  }
  if (offset !== riffEnd || parts.length === 0) throw new Error("INVALID_WEBP");
  if (riffEnd < bytes.length) removedCount += 1;
  const body = concatBytes(parts);
  const output = new Uint8Array(12 + body.length);
  output.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  writeUint32LE(output, 4, output.length - 8);
  output.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  output.set(body, 12);
  return { bytes: output, removedCount, orientation, keptIcc };
}

export function extractJpegExifSegment(input: ArrayBuffer | Uint8Array): Uint8Array | null {
  const bytes = toBytes(input);
  if (!isJpeg(bytes)) return null;
  try {
    const segments = parseJpegSegments(bytes);
    for (const segment of segments) {
      if (segment.marker === 0xe1 && isExifSegment(bytes, segment)) {
        return bytes.slice(segment.start, segment.end);
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function injectJpegExifSegment(
  jpegInput: ArrayBuffer | Uint8Array,
  exifSegment: Uint8Array,
  normalizeOrientationTo1 = false,
): Uint8Array {
  const bytes = toBytes(jpegInput);
  if (!isJpeg(bytes)) throw new Error("INVALID_JPEG");
  if (exifSegment.length < 8 || exifSegment[0] !== 0xff || exifSegment[1] !== 0xe1) {
    throw new Error("INVALID_EXIF_SEGMENT");
  }
  const segmentToInsert = normalizeOrientationTo1
    ? withExifOrientation(exifSegment, 1)
    : exifSegment.slice();
  const segments = parseJpegSegments(bytes);
  const parts: Uint8Array[] = [bytes.subarray(0, 2)];
  let inserted = false;
  for (const segment of segments) {
    if (segment.marker === 0xe1 && isExifSegment(bytes, segment)) continue;
    if (!inserted && segment.marker !== 0xe0) {
      parts.push(segmentToInsert);
      inserted = true;
    }
    parts.push(bytes.subarray(segment.start, segment.end));
  }
  if (!inserted) parts.push(segmentToInsert);
  return concatBytes(parts);
}

export function readJpegOrientation(input: ArrayBuffer | Uint8Array): number | null {
  const bytes = toBytes(input);
  if (!isJpeg(bytes)) return null;
  try {
    for (const segment of parseJpegSegments(bytes)) {
      if (segment.marker !== 0xe1) continue;
      const orientation = readExifOrientationInSegment(bytes, segment);
      if (orientation !== null) return orientation;
    }
  } catch {
    return null;
  }
  return null;
}

export function readImageOrientation(input: ArrayBuffer | Uint8Array): number {
  const bytes = toBytes(input);
  if (isJpeg(bytes)) {
    return readJpegOrientation(bytes) ?? 1;
  }
  if (isPng(bytes)) {
    let offset = 8;
    while (offset + 12 <= bytes.length) {
      const length = readUint32BE(bytes, offset);
      const type = ascii(bytes, offset + 4, offset + 8);
      const dataStart = offset + 8;
      const dataEnd = dataStart + length;
      const chunkEnd = dataEnd + 4;
      if (dataEnd < dataStart || chunkEnd > bytes.length) return 1;
      if (type === "eXIf") {
        return parseTiffOrientation(bytes, dataStart, dataEnd) ?? 1;
      }
      if (type === "IEND") break;
      offset = chunkEnd;
    }
    return 1;
  }
  if (isWebp(bytes)) {
    const riffSize = readUint32LE(bytes, 4);
    if (riffSize < 4) return 1;
    const riffEnd = Math.min(bytes.length, 8 + riffSize);
    let offset = 12;
    while (offset + 8 <= riffEnd) {
      const id = ascii(bytes, offset, offset + 4);
      const size = readUint32LE(bytes, offset + 4);
      const dataStart = offset + 8;
      const dataEnd = dataStart + size;
      const paddedEnd = dataEnd + (size & 1);
      if (dataEnd < dataStart || dataEnd > riffEnd) return 1;
      if (id === "EXIF") {
        return parseWebpExifOrientation(bytes, dataStart, dataEnd) ?? 1;
      }
      offset = paddedEnd;
    }
    return 1;
  }
  return 1;
}

function parseJpegSegments(bytes: Uint8Array): JpegSegment[] {
  const segments: JpegSegment[] = [];
  let offset = 2;
  let sawEoi = false;
  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) throw new Error("INVALID_JPEG");
    const start = offset;
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.length) throw new Error("INVALID_JPEG");
    const marker = bytes[offset];
    offset += 1;
    if (marker === 0xd9) {
      segments.push({ marker, start, payloadStart: offset, end: offset });
      sawEoi = true;
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      segments.push({ marker, start, payloadStart: offset, end: offset });
      continue;
    }
    if (marker === 0xd8 || marker === 0x00) throw new Error("INVALID_JPEG");
    if (offset + 2 > bytes.length) throw new Error("INVALID_JPEG");
    const length = readUint16BE(bytes, offset);
    if (length < 2 || offset + length > bytes.length) throw new Error("INVALID_JPEG");
    const payloadStart = offset + 2;
    const segmentEnd = offset + length;
    if (marker === 0xda) {
      let scan = segmentEnd;
      while (scan < bytes.length) {
        if (bytes[scan] !== 0xff) {
          scan += 1;
          continue;
        }
        let next = scan + 1;
        while (next < bytes.length && bytes[next] === 0xff) next += 1;
        if (next >= bytes.length) {
          scan = bytes.length;
          break;
        }
        const nextMarker = bytes[next];
        if (nextMarker === 0x00 || (nextMarker >= 0xd0 && nextMarker <= 0xd7)) {
          scan = next + 1;
          continue;
        }
        break;
      }
      segments.push({ marker, start, payloadStart, end: scan });
      offset = scan;
      continue;
    }
    segments.push({ marker, start, payloadStart, end: segmentEnd });
    offset = segmentEnd;
  }
  if (!sawEoi) throw new Error("INVALID_JPEG");
  return segments;
}

function isAllowedCoreJpegMarker(marker: number): boolean {
  if (marker === 0xdb || marker === 0xc4 || marker === 0xdd || marker === 0xcc || marker === 0xda || marker === 0xd9) {
    return true;
  }
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc8;
}

function isJfifApp0Segment(bytes: Uint8Array, segment: JpegSegment): boolean {
  return segment.marker === 0xe0
    && segment.end - segment.payloadStart >= 14
    && hasBytes(bytes, segment.payloadStart, JFIF_HEADER);
}

function stripJfifThumbnailIfPresent(bytes: Uint8Array, segment: JpegSegment): { bytes: Uint8Array; strippedThumbnail: boolean } {
  const payloadLength = segment.end - segment.payloadStart;
  const xThumb = bytes[segment.payloadStart + 12];
  const yThumb = bytes[segment.payloadStart + 13];
  if (payloadLength === 14 && xThumb === 0 && yThumb === 0) {
    return { bytes: bytes.subarray(segment.start, segment.end), strippedThumbnail: false };
  }
  const clean = new Uint8Array(18);
  clean.set([0xff, 0xe0, 0x00, 0x10], 0);
  clean.set(bytes.subarray(segment.payloadStart, segment.payloadStart + 12), 4);
  clean[16] = 0;
  clean[17] = 0;
  return { bytes: clean, strippedThumbnail: true };
}

function isExifSegment(bytes: Uint8Array, segment: JpegSegment): boolean {
  if (segment.marker !== 0xe1 || segment.payloadStart + EXIF_HEADER.length > segment.end) return false;
  return hasBytes(bytes, segment.payloadStart, EXIF_HEADER);
}

function readExifOrientationInSegment(bytes: Uint8Array, segment: JpegSegment): number | null {
  if (!isExifSegment(bytes, segment)) return null;
  return parseTiffOrientation(bytes, segment.payloadStart + EXIF_HEADER.length, segment.end);
}

function isIccApp2Segment(bytes: Uint8Array, segment: JpegSegment): boolean {
  return segment.marker === 0xe2
    && segment.payloadStart + ICC_HEADER.length <= segment.end
    && hasBytes(bytes, segment.payloadStart, ICC_HEADER);
}

function isAdobeApp14Segment(bytes: Uint8Array, segment: JpegSegment): boolean {
  return segment.marker === 0xee
    && segment.end - segment.payloadStart === 12
    && hasBytes(bytes, segment.payloadStart, ADOBE_HEADER);
}

function minimalOrientationExifSegment(orientation: number): Uint8Array {
  const segment = new Uint8Array(36);
  segment.set([0xff, 0xe1, 0x00, 0x22], 0);
  segment.set(EXIF_HEADER, 4);
  segment.set([0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08], 10);
  segment.set([0x00, 0x01], 18);
  segment.set([0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01], 20);
  segment[28] = 0;
  segment[29] = orientation & 0xff;
  segment[30] = 0;
  segment[31] = 0;
  segment.set([0x00, 0x00, 0x00, 0x00], 32);
  return segment;
}

function withExifOrientation(segment: Uint8Array, orientation: number): Uint8Array {
  const copy = segment.slice();
  if (!hasBytes(copy, 4, EXIF_HEADER)) return copy;
  const location = findOrientationEntry(copy, 10, copy.length);
  if (!location) return copy;
  if (location.type === 3) {
    if (location.littleEndian) writeUint16LE(copy, location.valueOffset, orientation);
    else writeUint16BE(copy, location.valueOffset, orientation);
  } else if (location.type === 4) {
    if (location.littleEndian) writeUint32LE(copy, location.valueOffset, orientation);
    else writeUint32BE(copy, location.valueOffset, orientation);
  }
  return copy;
}

function parseTiffOrientation(bytes: Uint8Array, tiffStart: number, end: number): number | null {
  const location = findOrientationEntry(bytes, tiffStart, end);
  if (!location) return null;
  const value = location.type === 3
    ? location.littleEndian ? readUint16LE(bytes, location.valueOffset) : readUint16BE(bytes, location.valueOffset)
    : location.type === 4
      ? location.littleEndian ? readUint32LE(bytes, location.valueOffset) : readUint32BE(bytes, location.valueOffset)
      : NaN;
  return Number.isInteger(value) && value >= 1 && value <= 8 ? value : null;
}

function findOrientationEntry(bytes: Uint8Array, tiffStart: number, end: number) {
  if (tiffStart + 8 > end) return null;
  const first = bytes[tiffStart];
  const second = bytes[tiffStart + 1];
  let littleEndian: boolean;
  if (first === 0x49 && second === 0x49) littleEndian = true;
  else if (first === 0x4d && second === 0x4d) littleEndian = false;
  else return null;
  const magic = littleEndian ? readUint16LE(bytes, tiffStart + 2) : readUint16BE(bytes, tiffStart + 2);
  if (magic !== 42) return null;
  const ifdOffset = littleEndian ? readUint32LE(bytes, tiffStart + 4) : readUint32BE(bytes, tiffStart + 4);
  const ifdStart = tiffStart + ifdOffset;
  if (ifdStart < tiffStart || ifdStart + 2 > end) return null;
  const count = littleEndian ? readUint16LE(bytes, ifdStart) : readUint16BE(bytes, ifdStart);
  for (let index = 0; index < count; index += 1) {
    const entryOffset = ifdStart + 2 + index * 12;
    if (entryOffset + 12 > end) return null;
    const tag = littleEndian ? readUint16LE(bytes, entryOffset) : readUint16BE(bytes, entryOffset);
    if (tag !== 0x0112) continue;
    const type = littleEndian ? readUint16LE(bytes, entryOffset + 2) : readUint16BE(bytes, entryOffset + 2);
    const valueOffset = entryOffset + 8;
    if (type === 3 && valueOffset + 2 > end) return null;
    if (type === 4 && valueOffset + 4 > end) return null;
    if (type !== 3 && type !== 4) return null;
    return { type, littleEndian, valueOffset };
  }
  return null;
}

function parseWebpExifOrientation(bytes: Uint8Array, dataStart: number, dataEnd: number): number | null {
  if (dataStart + 6 <= dataEnd && hasBytes(bytes, dataStart, EXIF_HEADER)) {
    return parseTiffOrientation(bytes, dataStart + 6, dataEnd);
  }
  return parseTiffOrientation(bytes, dataStart, dataEnd);
}

function toBytes(input: ArrayBuffer | Uint8Array): Uint8Array {
  if (input instanceof Uint8Array) return input;
  return new Uint8Array(input);
}

function isJpeg(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function isPng(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  for (let index = 0; index < PNG_SIGNATURE.length; index += 1) if (bytes[index] !== PNG_SIGNATURE[index]) return false;
  return true;
}

function isWebp(bytes: Uint8Array): boolean {
  return bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP";
}

function hasBytes(bytes: Uint8Array, offset: number, expected: readonly number[]): boolean {
  if (offset < 0 || offset + expected.length > bytes.length) return false;
  for (let index = 0; index < expected.length; index += 1) if (bytes[offset + index] !== expected[index]) return false;
  return true;
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  let value = "";
  for (let index = start; index < end; index += 1) value += String.fromCharCode(bytes[index]);
  return value;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let length = 0;
  for (const part of parts) length += part.length;
  const output = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function writeUint16BE(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = (value >>> 8) & 0xff;
  bytes[offset + 1] = value & 0xff;
}

function writeUint16LE(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
}

function writeUint32BE(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

function writeUint32LE(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}
