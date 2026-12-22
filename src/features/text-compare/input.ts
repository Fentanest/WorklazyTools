export type TextEncoding = "utf-8" | "utf-16le" | "utf-16be" | "euc-kr";
export interface TextSource { name: string; text: string; encoding: TextEncoding; bom: boolean; sourceRevision?:string; bytes?:number; mime?:string }
export const MAX_TEXT_BYTES = 4 * 1024 * 1024;

const hasUtf16LeBom = (bytes: Uint8Array) => bytes[0] === 0xff && bytes[1] === 0xfe;
const hasUtf16BeBom = (bytes: Uint8Array) => bytes[0] === 0xfe && bytes[1] === 0xff;
const hasUtf8Bom = (bytes: Uint8Array) => bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
const decodeStrict = (bytes: Uint8Array, encoding: Exclude<TextEncoding, "euc-kr">) => new TextDecoder(encoding, { fatal: true }).decode(bytes);

let nativeCp949Supported: boolean | null = null;
let cp949ReverseTable: Map<number, Uint8Array> | null = null;
let cp949ForwardTable: Map<number, number> | null = null;

function hasNativeCp949Decoder(): boolean {
  if (nativeCp949Supported !== null) return nativeCp949Supported;
  try {
    nativeCp949Supported = new TextDecoder("euc-kr", { fatal: true }).decode(new Uint8Array([0x81, 0x41])) === "갂";
  } catch {
    nativeCp949Supported = false;
  }
  return nativeCp949Supported;
}

function buildCp949Tables(): { reverse: Map<number, Uint8Array>; forward: Map<number, number> } {
  if (cp949ReverseTable && cp949ForwardTable) {
    return { reverse: cp949ReverseTable, forward: cp949ForwardTable };
  }
  const decoder = new TextDecoder("euc-kr", { fatal: true });
  const reverse = new Map<number, Uint8Array>();
  const forward = new Map<number, number>();
  const pair = new Uint8Array(2);

  if (hasNativeCp949Decoder()) {
    // Browser WHATWG TextDecoder("euc-kr") covers full CP949 (KS X 1001 + UHC).
    for (let lead = 0x81; lead <= 0xfe; lead += 1) {
      pair[0] = lead;
      for (let trail = 0x41; trail <= 0xfe; trail += 1) {
        if ((trail > 0x5a && trail < 0x61) || (trail > 0x7a && trail < 0x81)) continue;
        pair[1] = trail;
        try {
          const decoded = decoder.decode(pair);
          if (decoded.length === 1) {
            const cp = decoded.charCodeAt(0);
            forward.set((lead << 8) | trail, cp);
            if (!reverse.has(cp)) reverse.set(cp, new Uint8Array([lead, trail]));
          }
        } catch { /* unassigned CP949 slot */ }
      }
    }
  } else {
    // Fallback for runtimes (e.g. Node ICU) whose TextDecoder("euc-kr") only covers
    // KS X 1001 (0xA1..0xFE) without Unified Hangul Code (UHC) extensions.
    const ksxCodePoints = new Set<number>();
    for (let lead = 0xa1; lead <= 0xfe; lead += 1) {
      pair[0] = lead;
      for (let trail = 0xa1; trail <= 0xfe; trail += 1) {
        pair[1] = trail;
        try {
          const decoded = decoder.decode(pair);
          if (decoded.length === 1) {
            const cp = decoded.charCodeAt(0);
            if (cp >= 0xe000 && cp <= 0xf8ff) continue;
            forward.set((lead << 8) | trail, cp);
            ksxCodePoints.add(cp);
            if (!reverse.has(cp)) reverse.set(cp, new Uint8Array([lead, trail]));
          }
        } catch { /* unassigned KS X 1001 slot */ }
      }
    }
    for (const [lead, trail, cp] of [[0xa2, 0xe6, 0x20ac], [0xa2, 0xe7, 0x00ae]] as const) {
      if (!forward.has((lead << 8) | trail)) {
        forward.set((lead << 8) | trail, cp);
        if (!reverse.has(cp)) reverse.set(cp, new Uint8Array([lead, trail]));
      }
    }
    // Remaining 8,822 Hangul syllables (U+AC00..U+D7A3 not in KS X 1001) map in exact
    // ascending code-point order across the UHC extension slots.
    const remainingHangul: number[] = [];
    for (let cp = 0xac00; cp <= 0xd7a3; cp += 1) {
      if (!ksxCodePoints.has(cp)) remainingHangul.push(cp);
    }
    let index = 0;
    for (let lead = 0x81; lead <= 0xc6 && index < remainingHangul.length; lead += 1) {
      const maxTrail = lead < 0xa1 ? 0xfe : 0xa0;
      for (let trail = 0x41; trail <= maxTrail && index < remainingHangul.length; trail += 1) {
        if ((trail > 0x5a && trail < 0x61) || (trail > 0x7a && trail < 0x81)) continue;
        const cp = remainingHangul[index++];
        forward.set((lead << 8) | trail, cp);
        if (!reverse.has(cp)) reverse.set(cp, new Uint8Array([lead, trail]));
      }
    }
  }

  cp949ReverseTable = reverse;
  cp949ForwardTable = forward;
  return { reverse, forward };
}

function decodeCp949Strict(bytes: Uint8Array): string {
  if (hasNativeCp949Decoder()) {
    return new TextDecoder("euc-kr", { fatal: true }).decode(bytes);
  }
  const { forward } = buildCp949Tables();
  let output = "";
  for (let i = 0; i < bytes.length; i += 1) {
    const byte = bytes[i];
    if (byte <= 0x7f) {
      output += String.fromCharCode(byte);
      continue;
    }
    if (byte < 0x81 || byte > 0xfe || i + 1 >= bytes.length) {
      throw new Error("TEXT_ENCODING_INVALID");
    }
    const trail = bytes[++i];
    const cp = forward.get((byte << 8) | trail);
    if (cp === undefined) throw new Error("TEXT_ENCODING_INVALID");
    output += String.fromCharCode(cp);
  }
  return output;
}

export function decodeText(bytes: Uint8Array, name: string, requested?: TextEncoding): TextSource {
  if (bytes.byteLength > MAX_TEXT_BYTES) throw new Error("TEXT_TOO_LARGE");
  if (requested) {
    if (requested === "euc-kr") {
      try { return { name, encoding: "euc-kr", bom: false, text: decodeCp949Strict(bytes) }; }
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
  try { return { name, encoding: "euc-kr", bom: false, text: decodeCp949Strict(bytes) }; }
  catch { throw new Error("TEXT_ENCODING_INVALID"); }
}

export async function readText(file: File, encoding?: TextEncoding): Promise<TextSource> {
  if (file.size > MAX_TEXT_BYTES) throw new Error("TEXT_TOO_LARGE");
  return decodeText(new Uint8Array(await file.arrayBuffer()), file.name, encoding);
}

export function encodeText(text: string, encoding: TextEncoding, bom: boolean): Uint8Array {
  if (encoding === "utf-8") {
    const bytes = new TextEncoder().encode(text);
    if (!bom) return bytes;
    const output = new Uint8Array(bytes.length + 3);
    output.set([0xef, 0xbb, 0xbf]);
    output.set(bytes, 3);
    return output;
  }
  if (encoding === "euc-kr") {
    const { reverse } = buildCp949Tables();
    const out: number[] = [];
    for (let i = 0; i < text.length; i += 1) {
      const cp = text.codePointAt(i)!;
      if (cp > 0xffff) i += 1;
      if (cp <= 0x7f) {
        out.push(cp);
        continue;
      }
      const pair = reverse.get(cp);
      if (!pair) throw new Error("TEXT_ENCODING_UNREPRESENTABLE");
      out.push(pair[0], pair[1]);
    }
    return new Uint8Array(out);
  }
  const output = new Uint8Array(text.length * 2 + (bom ? 2 : 0));
  const view = new DataView(output.buffer);
  const little = encoding === "utf-16le";
  if (bom) view.setUint16(0, 0xfeff, little);
  for (let i = 0; i < text.length; i += 1) view.setUint16(i * 2 + (bom ? 2 : 0), text.charCodeAt(i), little);
  return output;
}
