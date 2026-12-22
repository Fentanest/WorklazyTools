export const CLEAN_FILE_ACCEPT = ".txt,.md,.log";
export const MERGE_FILE_ACCEPT = ".txt,.md,.csv,.log,.json,.sql";

export function hasAllowedExtension(name: string, accept: string): boolean {
  const lower = name.toLowerCase();
  return accept.split(",").some((rule) => rule.trim().startsWith(".") && lower.endsWith(rule.trim().toLowerCase()));
}

/**
 * Strict UTF-8 (BOM-aware) first; CP949/EUC-KR files, which are invalid UTF-8,
 * fall back to the euc-kr decoder. The leading BOM is always removed.
 */
export function decodeTextBuffer(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let offset = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) offset = 3;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(offset)).replace(/^\uFEFF/, "");
  } catch {
    return new TextDecoder("euc-kr").decode(bytes).replace(/^\uFEFF/, "");
  }
}
