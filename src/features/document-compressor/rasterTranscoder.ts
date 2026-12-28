import { encodeBmpFromRgba } from "./imageEncoding.ts";
import { DocumentCompressorError, rasterMimeType, type RasterTranscoder } from "./types.ts";

async function encodeCanvas(canvas: OffscreenCanvas, format: "jpeg" | "png" | "webp", quality: number): Promise<Uint8Array> {
  const blob = await canvas.convertToBlob({
    type: rasterMimeType(format),
    ...(format === "png" ? {} : { quality }),
  });
  return new Uint8Array(await blob.arrayBuffer());
}

export function createBrowserRasterTranscoder(): RasterTranscoder {
  return {
    async transcode(input) {
      if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas === "undefined") {
        throw new DocumentCompressorError("processing-failed", "This browser cannot resize images in the background.");
      }
      const bitmap = await createImageBitmap(new Blob([input.bytes.slice()], { type: rasterMimeType(input.inputFormat) }), { imageOrientation: "from-image" });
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
