export type TextEncoding = "utf-8" | "utf-16le" | "utf-16be" | "euc-kr";
export interface TextSource { name: string; text: string; encoding: TextEncoding; bom: boolean; sourceRevision?:string; bytes?:number; mime?:string }
export const MAX_TEXT_BYTES = 4 * 1024 * 1024;

const hasUtf16LeBom = (bytes: Uint8Array) => bytes[0] === 0xff && bytes[1] === 0xfe;
const hasUtf16BeBom = (bytes: Uint8Array) => bytes[0] === 0xfe && bytes[1] === 0xff;
const hasUtf8Bom = (bytes: Uint8Array) => bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
const decodeStrict = (bytes: Uint8Array, encoding: Exclude<TextEncoding, "euc-kr">) => new TextDecoder(encoding, { fatal: true }).decode(bytes);

export function decodeText(bytes: Uint8Array, name: string, requested?: TextEncoding): TextSource {
  if (bytes.byteLength > MAX_TEXT_BYTES) throw new Error("TEXT_TOO_LARGE");
  if (requested) {
    if (requested === "euc-kr") {
      try { return { name, encoding: "euc-kr", bom: false, text: new TextDecoder("euc-kr", { fatal: true }).decode(bytes) }; }
      catch { throw new Error("TEXT_ENCODING_INVALID"); }
    }
    const bom = requested === "utf-8" ? hasUtf8Bom(bytes) : requested === "utf-16le" ? hasUtf16LeBom(bytes) : hasUtf16BeBom(bytes);
    try { return { name, encoding: requested, bom, text: decodeStrict(bytes, requested) }; }
    catch { throw new Error("TEXT_ENCODING_INVALID"); }
  }
  // Auto detection: explicit UTF-16 BOM first, then strict UTF-8, then legacy
  // Korean code pages (WHATWG euc-kr covers CP949 / Unified Hangul Code).
  if (hasUtf16LeBom(bytes)) {
    try { return { name, encoding: "utf-16le", bom: true, text: decodeStrict(bytes, "utf-16le") }; }
    catch { throw new Error("TEXT_ENCODING_INVALID"); }
  }
  if (hasUtf16BeBom(bytes)) {
    try { return { name, encoding: "utf-16be", bom: true, text: decodeStrict(bytes, "utf-16be") }; }
    catch { throw new Error("TEXT_ENCODING_INVALID"); }
  }
  try { return { name, encoding: "utf-8", bom: hasUtf8Bom(bytes), text: decodeStrict(bytes, "utf-8") }; }
  catch {}
  try { return { name, encoding: "euc-kr", bom: false, text: new TextDecoder("euc-kr", { fatal: true }).decode(bytes) }; }
  catch { throw new Error("TEXT_ENCODING_INVALID"); }
}
export async function readText(file: File, encoding?: TextEncoding): Promise<TextSource> {
  if (file.size > MAX_TEXT_BYTES) throw new Error("TEXT_TOO_LARGE");
  return decodeText(new Uint8Array(await file.arrayBuffer()), file.name, encoding);
}
export function encodeText(text: string, encoding: TextEncoding, bom: boolean): Uint8Array {
  // Browser TextEncoder only supports UTF-8; a CP949/EUC-KR original is saved
  // as UTF-8 rather than corrupting characters or throwing at download time.
  if (encoding === "utf-8" || encoding === "euc-kr") {
    const bytes = new TextEncoder().encode(text);
    if (!bom) return bytes;
    const output = new Uint8Array(bytes.length + 3); output.set([0xef, 0xbb, 0xbf]); output.set(bytes, 3); return output;
  }
  const output = new Uint8Array(text.length * 2 + (bom ? 2 : 0));
  const view = new DataView(output.buffer); const little = encoding === "utf-16le";
  if (bom) view.setUint16(0, 0xfeff, little);
  for (let i = 0; i < text.length; i++) view.setUint16(i * 2 + (bom ? 2 : 0), text.charCodeAt(i), little);
  return output;
}
