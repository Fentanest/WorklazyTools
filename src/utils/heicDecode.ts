export interface HeicFileLike {
  name?: string;
  type?: string;
}

export interface DecodeHeicOptions {
  targetMime?: "image/jpeg" | "image/png";
  quality?: number;
}

const HEIC_EXTENSIONS = /\.(?:heic|heif)$/i;
const HEIC_MIME_TYPES = new Set([
  "image/heic",
  "image/heif",
  "image/heic-sequence",
  "image/heif-sequence",
]);
const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "mif1", "msf1", "heif", "heim", "heis"]);

export class HeicUnsupportedError extends Error {
  readonly code = "HEIC_UNSUPPORTED";

  constructor(message = "HEIC_UNSUPPORTED") {
    super(message);
    this.name = "HeicUnsupportedError";
  }
}

export function isHeicFile(file: HeicFileLike): boolean {
  const name = typeof file.name === "string" ? file.name : "";
  const type = typeof file.type === "string" ? file.type.toLowerCase() : "";
  return HEIC_EXTENSIONS.test(name) || HEIC_MIME_TYPES.has(type);
}

export function isHeicBuffer(input: ArrayBuffer | Uint8Array): boolean {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 12) return false;
  if (readAscii(bytes, 4, 8) !== "ftyp") return false;
  const boxSize = readUint32BE(bytes, 0);
  const boxEnd = boxSize >= 12 ? Math.min(bytes.length, boxSize) : bytes.length;
  if (boxEnd < 12) return false;
  if (HEIC_BRANDS.has(readAscii(bytes, 8, 12))) return true;
  for (let offset = 16; offset + 4 <= boxEnd; offset += 4) {
    if (HEIC_BRANDS.has(readAscii(bytes, offset, offset + 4))) return true;
  }
  return false;
}

export async function decodeHeicToFile(file: File, options: DecodeHeicOptions = {}): Promise<File> {
  const targetMime = options.targetMime === "image/png" ? "image/png" : "image/jpeg";
  const quality = typeof options.quality === "number" && Number.isFinite(options.quality)
    ? Math.min(1, Math.max(0.1, options.quality))
    : 0.92;

  let decoded: ImageBitmap | HTMLImageElement | undefined;
  let width = 0;
  let height = 0;

  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      decoded = bitmap;
      width = bitmap.width;
      height = bitmap.height;
    } catch {
      decoded = undefined;
    }
  }

  if (!decoded) {
    try {
      const image = await decodeWithImageElement(file);
      decoded = image;
      width = image.naturalWidth || image.width;
      height = image.naturalHeight || image.height;
    } catch {
      decoded = undefined;
    }
  }

  if (!decoded || width < 1 || height < 1) {
    if (decoded && "close" in decoded && typeof decoded.close === "function") decoded.close();
    throw new HeicUnsupportedError();
  }

  try {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("canvas-unavailable");
    context.drawImage(decoded, 0, 0, width, height);
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (value) => value ? resolve(value) : reject(new Error("encode-failed")),
        targetMime,
        targetMime === "image/jpeg" ? quality : undefined,
      );
    });
    canvas.width = 1;
    canvas.height = 1;
    const extension = targetMime === "image/png" ? "png" : "jpg";
    const base = file.name.replace(/\.[^.]+$/, "") || "image";
    return new File([blob], `${base}.${extension}`, { type: blob.type || targetMime, lastModified: Date.now() });
  } finally {
    if ("close" in decoded && typeof decoded.close === "function") decoded.close();
  }
}

function decodeWithImageElement(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    if (typeof document === "undefined" || typeof Image === "undefined" || typeof URL === "undefined") {
      reject(new Error("image-decoder-unavailable"));
      return;
    }
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.decoding = "async";
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("image-decode-failed"));
    };
    image.src = url;
  });
}

function readAscii(bytes: Uint8Array, start: number, end: number): string {
  let value = "";
  for (let index = start; index < end && index < bytes.length; index += 1) value += String.fromCharCode(bytes[index]);
  return value;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}
