import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from "@zip.js/zip.js";

import { writeHwpxZip } from "../../utils/hwpxTemplate.ts";
import { DocumentCompressorError } from "./types.ts";

export interface ArchiveEntry {
  filename: string;
  bytes: Uint8Array;
}

const MAX_ZIP_ENTRIES = 20_000;

export async function readArchiveEntries(bytes: Uint8Array): Promise<ArchiveEntry[]> {
  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
  try {
    const entries = await reader.getEntries();
    if (entries.length > MAX_ZIP_ENTRIES) {
      throw new DocumentCompressorError("damaged", "The archive contains too many entries.");
    }
    const files: ArchiveEntry[] = [];
    for (const entry of entries) {
      if (entry.directory) continue;
      if (entry.encrypted) {
        throw new DocumentCompressorError("encrypted", "Encrypted documents are not supported.");
      }
      const data = await entry.getData(new Uint8ArrayWriter());
      files.push({ filename: entry.filename, bytes: data });
    }
    return files;
  } catch (error) {
    if (error instanceof DocumentCompressorError) throw error;
    throw new DocumentCompressorError("damaged", "The ZIP container could not be read.", {
      details: error instanceof Error ? error.message : String(error),
    });
  } finally {
    await reader.close().catch(() => {});
  }
}

export function writeArchiveEntries(entries: readonly ArchiveEntry[]): Promise<Uint8Array> {
  return writeHwpxZip(entries.map((entry) => ({ filename: entry.filename, bytes: entry.bytes })));
}

export function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new DocumentCompressorError("damaged", "A document XML part is not valid UTF-8.");
  }
}

export function encodeUtf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export function findEntry(entries: readonly ArchiveEntry[], filename: string): ArchiveEntry | undefined {
  return entries.find((entry) => entry.filename === filename);
}
