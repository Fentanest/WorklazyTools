import { encodeBmpFromRgba } from "./imageEncoding.ts";
import { DocumentCompressorError, rasterMimeType, type RasterTranscoder } from "./types.ts";

async function encodeCanvas(canvas: OffscreenCanvas, format: "jpeg" | "png" | "webp", quality: number): Promise<Uint8Array> {
  const blob = await canvas.convertToBlob({
    type: rasterMimeType(format),
    ...(format === "png" ? {} : { quality }),
  });
  return new Uint8Array(await blob.arrayBuffer());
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

function isExifHeader(bytes: Uint8Array, offset: number): boolean {
  if (offset + 6 > bytes.length) return false;
  const header = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00];
  for (let index = 0; index < header.length; index += 1) {
    if (bytes[offset + index] !== header[index]) return false;
  }
  return true;
}

// Chromium applies EXIF orientation during createImageBitmap even with
// imageOrientation "none", so strip JPEG Exif segments before decoding.
function stripJpegExif(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return bytes;
  const parts: Uint8Array[] = [bytes.subarray(0, 2)];
  let segmentStart = 2;
  let offset = 2;
  while (offset + 1 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    let markerOffset = offset + 1;
    while (markerOffset < bytes.length && bytes[markerOffset] === 0xff) markerOffset += 1;
    if (markerOffset >= bytes.length) break;
    const marker = bytes[markerOffset]!;
    if (marker === 0xd9) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset = markerOffset + 1;
      continue;
    }
    if (marker === 0xda) {
      parts.push(bytes.subarray(segmentStart));
      return concatBytes(parts);
    }
    if (markerOffset + 2 >= bytes.length) break;
    const length = ((bytes[markerOffset + 1] ?? 0) << 8) | (bytes[markerOffset + 2] ?? 0);
    if (length < 2) break;
    const segmentEnd = markerOffset + 1 + length;
    if (segmentEnd > bytes.length) break;
    if (marker === 0xe1 && isExifHeader(bytes, markerOffset + 3)) {
      parts.push(bytes.subarray(segmentStart, offset));
      segmentStart = segmentEnd;
    }
    offset = segmentEnd;
  }
  if (segmentStart < bytes.length) parts.push(bytes.subarray(segmentStart));
  return concatBytes(parts);
}

export function createBrowserRasterTranscoder(): RasterTranscoder {
  return {
    async transcode(input) {
      if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas === "undefined") {
        throw new DocumentCompressorError("processing-failed", "This browser cannot resize images in the background.");
      }
      const sourceBytes = input.inputFormat === "jpeg" ? stripJpegExif(input.bytes) : input.bytes.slice();
      const bitmap = await createImageBitmap(new Blob([sourceBytes], { type: rasterMimeType(input.inputFormat) }), { imageOrientation: "none" });
      try {
        const longest = Math.max(bitmap.width, bitmap.height);
        const scale = longest > input.maxLongEdge ? input.maxLongEdge / longest : 1;
        const width = Math.max(1, Math.round(bitmap.width * scale));
        const height = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = new OffscreenCanvas(width, height);
        const context = canvas.getContext("2d");
        if (!context) throw new DocumentCompressorError("processing-failed", "An image canvas could not be created.");
        if (input.outputFormat === "jpeg") {
          context.fillStyle = "#ffffff";
          context.fillRect(0, 0, width, height);
        }
        context.drawImage(bitmap, 0, 0, width, height);
        let bytes: Uint8Array;
        if (input.outputFormat === "bmp") {
          const imageData = context.getImageData(0, 0, width, height);
          bytes = encodeBmpFromRgba(width, height, imageData.data);
        } else {
          bytes = await encodeCanvas(canvas, input.outputFormat, input.quality);
        }
        canvas.width = 1;
        canvas.height = 1;
        return {
          bytes,
          width,
          height,
          format: input.outputFormat,
          mimeType: rasterMimeType(input.outputFormat),
        };
      } finally {
        bitmap.close();
      }
    },
  };
}
