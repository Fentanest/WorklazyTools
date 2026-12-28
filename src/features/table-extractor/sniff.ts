import type { TableSourceFormat } from "./types.ts";

const CFB_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const ZIP_SIGNATURES = [
  [0x50, 0x4b, 0x03, 0x04],
  [0x50, 0x4b, 0x05, 0x06],
  [0x50, 0x4b, 0x07, 0x08],
];
const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d];

export function isOleCompoundBytes(bytes: Uint8Array): boolean {
  return startsWith(bytes, CFB_SIGNATURE);
}

export function isZipBytes(bytes: Uint8Array): boolean {
  return ZIP_SIGNATURES.some((signature) => startsWith(bytes, signature));
}

export function isPdfBytes(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 1024);
  for (let offset = 0; offset + PDF_SIGNATURE.length <= limit; offset += 1) {
    if (PDF_SIGNATURE.every((value, index) => bytes[offset + index] === value)) return true;
  }
  return false;
}

export function sniffTableSourceFormat(input: Uint8Array | ArrayBuffer, fileName = ""): TableSourceFormat {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (isZipBytes(bytes)) {
    if (containsAscii(bytes, "word/document.xml")) return "docx";
    if (containsAscii(bytes, "Contents/section0.xml") || containsAscii(bytes, "Contents/content.hpf")) return "hwpx";
    return "unknown";
  }
  if (startsWith(bytes, CFB_SIGNATURE)) {
    if (containsUtf16Le(bytes, "EncryptedPackage") || containsUtf16Le(bytes, "EncryptionInfo")) return "encrypted-office";
    if (containsUtf16Le(bytes, "WordDocument")) return "doc";
    if (containsUtf16Le(bytes, "FileHeader")) return "hwp";
    return "unknown";
  }
  if (isPdfBytes(bytes)) return "pdf";
  const extension = fileName.split(".").pop()?.toLowerCase() ?? "";
  if (extension === "pdf") return "pdf";
  if (extension === "hwpx" || extension === "docx" || extension === "doc" || extension === "hwp") return "unknown";
  return "unknown";
}

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return bytes.length >= signature.length && signature.every((value, index) => bytes[index] === value);
}

function containsAscii(bytes: Uint8Array, value: string): boolean {
  return containsBytes(bytes, new TextEncoder().encode(value));
}

function containsUtf16Le(bytes: Uint8Array, value: string): boolean {
  const needle = new Uint8Array(value.length * 2);
  for (let index = 0; index < value.length; index += 1) {
    needle[index * 2] = value.charCodeAt(index) & 0xff;
    needle[index * 2 + 1] = value.charCodeAt(index) >>> 8;
  }
  return containsBytes(bytes, needle);
}

function containsBytes(bytes: Uint8Array, needle: Uint8Array): boolean {
  if (!needle.length || bytes.length < needle.length) return false;
  outer: for (let index = 0; index <= bytes.length - needle.length; index += 1) {
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (bytes[index + offset] !== needle[offset]) continue outer;
    }
    return true;
  }
  return false;
}
