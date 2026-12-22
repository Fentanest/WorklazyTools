export type HwpMarkdownErrorCode = "ENCRYPTED" | "CONVERSION_FAILED" | "NO_TEXT";

export type HwpMarkdownError = Error & { code: HwpMarkdownErrorCode };

export function hwpMarkdownError(code: HwpMarkdownErrorCode, detail?: string): HwpMarkdownError {
  const error = new Error(detail ? `${code}: ${detail}` : code) as HwpMarkdownError;
  error.code = code;
  return error;
}

export function isHwpMarkdownError(error: unknown): error is HwpMarkdownError {
  return Boolean(error && typeof error === "object" && "code" in error
    && ["ENCRYPTED", "CONVERSION_FAILED", "NO_TEXT"].includes(String((error as { code?: unknown }).code)));
}

export function isOleCompoundFile(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
}

export function isZipContainer(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

export type MarkdownBlock =
  | { type: "heading"; level: number; text: string }
  | { type: "paragraph"; text: string }
  | { type: "list"; ordered: boolean; level: number; text: string }
  | { type: "table"; rows: string[][] };

export function normalizeInlineText(value: string): string {
  return String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffc]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function normalizeBlockText(value: string): string {
  return normalizeInlineText(value).replace(/\s*\n+\s*/g, " ").trim();
}

export function escapeTableCell(value: string): string {
  const lines = String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffc]/g, "")
    .replace(/\t/g, " ")
    .split("\n")
    .map(line => line.trim())
    .filter(Boolean);
  return lines.join("<br>").replace(/\|/g, "\\|");
}

/** Flattens a nested table into plain cell lines so the outer GFM formatter escapes pipes and joins lines with <br>. */
export function formatNestedTableText(rows: string[][]): string {
  const lines: string[] = [];
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const cells = row.map(cell => normalizeInlineText(cell)).filter(Boolean);
    if (!cells.length) continue;
    if (cells.length === 1) lines.push(cells[0]);
    else lines.push(cells.map(cell => cell.replace(/\s*\n+\s*/g, " ").trim()).join(" | "));
  }
  return lines.join("\n");
}

export function normalizeTableRows(rows: string[][]): string[][] {
  const kept = rows.filter(row => Array.isArray(row) && row.some(cell => escapeTableCell(cell).length > 0));
  if (!kept.length) return [];
  const columns = Math.max(1, ...kept.map(row => row.length));
  return kept.map(row => Array.from({ length: columns }, (_, index) => escapeTableCell(row[index] ?? "")));
}

function clampLevel(level: number, max: number): number {
  if (!Number.isFinite(level)) return 0;
  return Math.max(0, Math.min(max, Math.trunc(level)));
}

/** Shared GFM formatter used by both the HWPX (ZIP/XML) and binary HWP readers. */
export function formatBlocksToMarkdown(blocks: MarkdownBlock[]): string {
  const parts: Array<{ kind: "list" | "block"; text: string; ordered?: boolean }> = [];
  const orderedCounters: number[] = [];
  let previousWasList = false;
  for (const block of blocks) {
    if (block.type === "heading") {
      const text = normalizeBlockText(block.text);
      if (!text) continue;
      const level = Math.max(1, Math.min(6, Math.trunc(block.level) || 1));
      parts.push({ kind: "block", text: `${"#".repeat(level)} ${text}` });
      previousWasList = false;
      orderedCounters.length = 0;
      continue;
    }
    if (block.type === "paragraph") {
      const text = normalizeInlineText(block.text);
      if (!text) continue;
      parts.push({ kind: "block", text });
      previousWasList = false;
      orderedCounters.length = 0;
      continue;
    }
    if (block.type === "list") {
      const text = normalizeBlockText(block.text);
      if (!text) continue;
      const level = clampLevel(block.level, 5);
      if (!previousWasList || parts[parts.length - 1]?.ordered !== block.ordered) orderedCounters.length = 0;
      if (block.ordered) {
        orderedCounters.length = level + 1;
        const next = (orderedCounters[level] ?? 0) + 1;
        orderedCounters[level] = next;
        parts.push({ kind: "list", text: `${"  ".repeat(level)}${next}. ${text}`, ordered: true });
      } else {
        orderedCounters.length = Math.min(orderedCounters.length, level);
        parts.push({ kind: "list", text: `${"  ".repeat(level)}- ${text}`, ordered: false });
      }
      previousWasList = true;
      continue;
    }
    const rows = normalizeTableRows(block.rows);
    if (!rows.length) continue;
    const header = rows[0];
    const lines = [
      `| ${header.join(" | ")} |`,
      `| ${header.map(() => "---").join(" | ")} |`,
      ...rows.slice(1).map(row => `| ${row.join(" | ")} |`),
    ];
    parts.push({ kind: "block", text: lines.join("\n") });
    previousWasList = false;
    orderedCounters.length = 0;
  }
  let output = "";
  for (let index = 0; index < parts.length; index += 1) {
    if (index === 0) output = parts[index].text;
    else if (parts[index].kind === "list" && parts[index - 1].kind === "list" && parts[index].ordered === parts[index - 1].ordered) output += `\n${parts[index].text}`;
    else output += `\n\n${parts[index].text}`;
  }
  return output.trim();
}
