import type { ModuleWorkerProgress } from "../../utils/workerLifecycle";
import { MarkdownWorkerPool } from "./markdownWorkerPool.ts";
import { hwpMarkdownError, isOleCompoundFile, isZipContainer, parseHwpxToMarkdown } from "./hwpMarkdown.ts";

export const MARKDOWN_EXTENSIONS = new Set(["docx", "xlsx", "xls", "pptx", "pdf", "hwp", "hwpx"]);
export const MARKDOWN_MAX_BYTES = 50 * 1024 * 1024;
export const MARKDOWN_ACCEPT = ".docx,.xlsx,.xls,.pptx,.pdf,.hwp,.hwpx";

const pool = new MarkdownWorkerPool(() => new Worker(new URL("./markdown.worker.ts", import.meta.url), { type: "module" }));
const hwpPool = new MarkdownWorkerPool(() => new Worker(new URL("./hwpMarkdown.worker.ts", import.meta.url), { type: "module" }));
export const disposeMarkdownWorker = () => {
  pool.dispose();
  hwpPool.dispose();
};

export async function convertToMarkdown(
  file: File,
  signal: AbortSignal,
  onProgress: (progress: ModuleWorkerProgress) => void,
) {
  const extension = file.name.split(".").at(-1)?.toLowerCase() ?? "";
  if (!MARKDOWN_EXTENSIONS.has(extension)) throw new Error("UNSUPPORTED_FORMAT");
  if (file.size > MARKDOWN_MAX_BYTES) throw new Error("FILE_TOO_LARGE");
  const buffer = await file.arrayBuffer();
  const header = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 4));
  if (["docx", "xlsx", "pptx"].includes(extension) && isOleCompoundFile(header)) throw new Error("ENCRYPTED");
  if (extension === "hwp" || extension === "hwpx") {
    if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
    if (isZipContainer(header)) {
      // A .hwp or .hwpx file whose bytes are a ZIP package is parsed as OWPML HWPX locally.
      onProgress({ progress: 10, phase: "converting" });
      const markdown = await parseHwpxToMarkdown(new Uint8Array(buffer));
      if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
      onProgress({ progress: 100, phase: "converting" });
      return markdown;
    }
    if (isOleCompoundFile(header)) {
      if (extension === "hwpx") throw hwpMarkdownError("ENCRYPTED", "encrypted HWPX container");
      // Binary HWP 5.0 uses a dedicated lightweight rhwp worker, never the Pyodide worker.
      return hwpPool.run(buffer, "hwp", { signal, onProgress });
    }
    throw hwpMarkdownError("CONVERSION_FAILED", "unrecognized HWP container");
  }
  if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
  return pool.run(buffer, extension, { signal, onProgress });
}
