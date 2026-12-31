import JSZip from "jszip";

import { validateOleSpreadsheetIntegrity } from "../pdf-converter/bentoOfficeLoader.ts";
import { hasOleCompoundSignatureBytes, hasSpreadsheetMlSignature } from "../spreadsheet-core/signatures.ts";

const OLE_CFB_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const;
const CFB_MAX_REG_SECT = 0xfffffffa;
const CFB_END_OF_CHAIN = 0xfffffffe;
const CFB_FREE_SECT = 0xffffffff;
const PPT_ENCRYPTED_USER_ATOM_TOKEN = 0xf3d1c4df;

const ZIP_REQUIRED_ROOT_ENTRIES: Readonly<Record<string, { path: string; xml: boolean }>> = {
  docx: { path: "word/document.xml", xml: true },
  xlsx: { path: "xl/workbook.xml", xml: true },
  xlsb: { path: "xl/workbook.bin", xml: false },
  pptx: { path: "ppt/presentation.xml", xml: true },
  potx: { path: "ppt/presentation.xml", xml: true },
  ppsx: { path: "ppt/presentation.xml", xml: true },
  odt: { path: "content.xml", xml: true },
  ods: { path: "content.xml", xml: true },
};

interface OleStreamEntry {
  readonly startSecId: number;
  readonly streamSize: number;
}

interface ParsedOleContainer {
  readonly streams: ReadonlyMap<string, OleStreamEntry>;
  readStream(entry: OleStreamEntry): Uint8Array | null;
}

function normalizeExtension(fileName: string): string {
  const trimmed = fileName.trim().toLowerCase();
  const dotIdx = trimmed.lastIndexOf(".");
  return dotIdx === -1 ? "" : trimmed.slice(dotIdx + 1);
}

function hasZipMagicBytes(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4
    && bytes[0] === 0x50
    && bytes[1] === 0x4b
    && bytes[2] === 0x03
    && bytes[3] === 0x04;
}

function parseOleCompoundContainer(bytes: Uint8Array): ParsedOleContainer | null {
  if (bytes.byteLength < 512) return null;
  for (let i = 0; i < OLE_CFB_SIGNATURE.length; i += 1) {
    if (bytes[i] !== OLE_CFB_SIGNATURE[i]) return null;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sectorShift = view.getUint16(0x1e, true);
  if (sectorShift !== 9 && sectorShift !== 12) return null;
  const miniSectorShift = view.getUint16(0x20, true);
  if (miniSectorShift !== 6) return null;

  const sectorSize = 1 << sectorShift;
  const miniSectorSize = 1 << miniSectorShift;
  const headerSize = sectorSize;
  if (bytes.byteLength - headerSize < sectorSize) return null;

  const totalFullSectors = Math.floor((bytes.byteLength - headerSize) / sectorSize);
  const isValidPhysicalSector = (secId: number): boolean =>
    secId >= 0
    && secId <= CFB_MAX_REG_SECT
    && secId < totalFullSectors
    && headerSize + (secId + 1) * sectorSize <= bytes.byteLength;

  const numFatSectors = view.getUint32(0x2c, true);
  const firstDirSecId = view.getUint32(0x30, true);
  const miniStreamCutoffSize = view.getUint32(0x38, true);
  const firstMiniFatSecId = view.getUint32(0x3c, true);
  const numMiniFatSectors = view.getUint32(0x40, true);
  const firstDifatSecId = view.getUint32(0x44, true);
  const numDifatSectors = view.getUint32(0x48, true);

  if (numFatSectors === 0 || numFatSectors > totalFullSectors || miniStreamCutoffSize === 0) return null;
  if (!isValidPhysicalSector(firstDirSecId)) return null;

  const fatSectorIds: number[] = [];
  for (let i = 0; i < 109; i += 1) {
    const secId = view.getUint32(0x4c + i * 4, true);
    if (secId === CFB_FREE_SECT || secId === CFB_END_OF_CHAIN) continue;
    if (!isValidPhysicalSector(secId)) return null;
    fatSectorIds.push(secId);
  }

  if (numDifatSectors > 0 || (firstDifatSecId !== CFB_END_OF_CHAIN && firstDifatSecId !== CFB_FREE_SECT)) {
    let difatSec = firstDifatSecId;
    const visitedDifat = new Set<number>();
    const pointersPerDifatSector = (sectorSize >>> 2) - 1;
    while (difatSec !== CFB_END_OF_CHAIN && difatSec !== CFB_FREE_SECT) {
      if (!isValidPhysicalSector(difatSec) || visitedDifat.has(difatSec)) return null;
      visitedDifat.add(difatSec);
      const sectorOffset = headerSize + difatSec * sectorSize;
      for (let slot = 0; slot < pointersPerDifatSector; slot += 1) {
        const secId = view.getUint32(sectorOffset + slot * 4, true);
        if (secId === CFB_FREE_SECT || secId === CFB_END_OF_CHAIN) continue;
        if (!isValidPhysicalSector(secId)) return null;
        fatSectorIds.push(secId);
      }
      difatSec = view.getUint32(sectorOffset + sectorSize - 4, true);
    }
    if (numDifatSectors > 0 && visitedDifat.size !== numDifatSectors) return null;
  }

  if (fatSectorIds.length !== numFatSectors) return null;

  const entriesPerSector = sectorSize >>> 2;
  const fat = new Uint32Array(fatSectorIds.length * entriesPerSector);
  for (let i = 0; i < fatSectorIds.length; i += 1) {
    const sectorOffset = headerSize + fatSectorIds[i] * sectorSize;
    const baseIndex = i * entriesPerSector;
    for (let slot = 0; slot < entriesPerSector; slot += 1) {
      fat[baseIndex + slot] = view.getUint32(sectorOffset + slot * 4, true);
    }
  }

  for (let secId = 0; secId < totalFullSectors && secId < fat.length; secId += 1) {
    const next = fat[secId];
    if (next === CFB_FREE_SECT) continue;
    if (next <= CFB_MAX_REG_SECT && !isValidPhysicalSector(next)) return null;
  }

  const readFatChain = (startSecId: number): number[] | null => {
    if (startSecId === CFB_END_OF_CHAIN) return [];
    const chain: number[] = [];
    const visited = new Set<number>();
    let current = startSecId;
    while (current !== CFB_END_OF_CHAIN) {
      if (!isValidPhysicalSector(current) || current >= fat.length || visited.has(current)) return null;
      visited.add(current);
      chain.push(current);
      current = fat[current];
    }
    return chain;
  };

  const dirChain = readFatChain(firstDirSecId);
  if (!dirChain || dirChain.length === 0) return null;

  let rootEntry: OleStreamEntry | undefined;
  const streams = new Map<string, OleStreamEntry>();
  const dirEntriesPerSector = sectorSize >>> 7;

  for (const dirSecId of dirChain) {
    const sectorOffset = headerSize + dirSecId * sectorSize;
    for (let slot = 0; slot < dirEntriesPerSector; slot += 1) {
      const entryOffset = sectorOffset + slot * 128;
      const objectType = bytes[entryOffset + 0x42];
      if (objectType === 0) continue;
      if (objectType !== 1 && objectType !== 2 && objectType !== 5) return null;
      const nameByteLength = view.getUint16(entryOffset + 0x40, true);
      if (nameByteLength < 2 || nameByteLength > 64 || (nameByteLength & 1) !== 0) return null;
      const startSecId = view.getUint32(entryOffset + 0x74, true);
      const streamSize = sectorShift === 9
        ? view.getUint32(entryOffset + 0x78, true)
        : view.getUint32(entryOffset + 0x7c, true) * 0x100000000 + view.getUint32(entryOffset + 0x78, true);
      if (!Number.isSafeInteger(streamSize) || streamSize < 0) return null;

      if (objectType === 5) {
        if (!rootEntry) rootEntry = { startSecId, streamSize };
        continue;
      }
      if (objectType !== 2) continue;

      let name = "";
      for (let pos = 0; pos + 2 < nameByteLength; pos += 2) {
        const code = view.getUint16(entryOffset + pos, true);
        if (code === 0) break;
        name += String.fromCharCode(code);
      }
      const lowerName = name.toLowerCase();
      if (!streams.has(lowerName)) {
        streams.set(lowerName, { startSecId, streamSize });
      }
    }
  }

  let cachedMiniStream: Uint8Array | null | undefined;
  let cachedMiniFat: Uint32Array | null | undefined;

  const loadMiniStructures = (): { miniStream: Uint8Array; miniFat: Uint32Array } | null => {
    if (cachedMiniStream !== undefined && cachedMiniFat !== undefined) {
      if (!cachedMiniStream || !cachedMiniFat) return null;
      return { miniStream: cachedMiniStream, miniFat: cachedMiniFat };
    }
    if (!rootEntry || rootEntry.streamSize <= 0) {
      cachedMiniStream = null;
      cachedMiniFat = null;
      return null;
    }
    const rootChain = readFatChain(rootEntry.startSecId);
    if (!rootChain || rootChain.length * sectorSize < rootEntry.streamSize) {
      cachedMiniStream = null;
      cachedMiniFat = null;
      return null;
    }
    const miniStream = new Uint8Array(rootEntry.streamSize);
    let rootWritten = 0;
    for (const secId of rootChain) {
      if (rootWritten >= rootEntry.streamSize) break;
      const chunkLength = Math.min(sectorSize, rootEntry.streamSize - rootWritten);
      const sourceStart = headerSize + secId * sectorSize;
      miniStream.set(bytes.subarray(sourceStart, sourceStart + chunkLength), rootWritten);
      rootWritten += chunkLength;
    }
    if (rootWritten < rootEntry.streamSize) {
      cachedMiniStream = null;
      cachedMiniFat = null;
      return null;
    }
    if (firstMiniFatSecId === CFB_END_OF_CHAIN || firstMiniFatSecId === CFB_FREE_SECT) {
      cachedMiniStream = null;
      cachedMiniFat = null;
      return null;
    }
    const miniFatChain = readFatChain(firstMiniFatSecId);
    if (!miniFatChain || miniFatChain.length === 0) {
      cachedMiniStream = null;
      cachedMiniFat = null;
      return null;
    }
    if (numMiniFatSectors > 0 && miniFatChain.length !== numMiniFatSectors) {
      cachedMiniStream = null;
      cachedMiniFat = null;
      return null;
    }
    const miniFat = new Uint32Array(miniFatChain.length * entriesPerSector);
    for (let i = 0; i < miniFatChain.length; i += 1) {
      const sectorOffset = headerSize + miniFatChain[i] * sectorSize;
      const baseIndex = i * entriesPerSector;
      for (let slot = 0; slot < entriesPerSector; slot += 1) {
        miniFat[baseIndex + slot] = view.getUint32(sectorOffset + slot * 4, true);
      }
    }
    cachedMiniStream = miniStream;
    cachedMiniFat = miniFat;
    return { miniStream, miniFat };
  };

  const readStream = (entry: OleStreamEntry): Uint8Array | null => {
    if (entry.streamSize === 0) return new Uint8Array(0);
    const out = new Uint8Array(entry.streamSize);
    if (entry.streamSize >= miniStreamCutoffSize) {
      const chain = readFatChain(entry.startSecId);
      if (!chain || chain.length * sectorSize < entry.streamSize) return null;
      let written = 0;
      for (const secId of chain) {
        if (written >= entry.streamSize) break;
        const chunkLength = Math.min(sectorSize, entry.streamSize - written);
        const sourceStart = headerSize + secId * sectorSize;
        out.set(bytes.subarray(sourceStart, sourceStart + chunkLength), written);
        written += chunkLength;
      }
      return written === entry.streamSize ? out : null;
    }

    const mini = loadMiniStructures();
    if (!mini || mini.miniStream.byteLength < entry.streamSize) return null;
    const miniChain: number[] = [];
    const visitedMini = new Set<number>();
    let currentMini = entry.startSecId;
    while (currentMini !== CFB_END_OF_CHAIN) {
      if (
        currentMini < 0
        || currentMini > CFB_MAX_REG_SECT
        || currentMini >= mini.miniFat.length
        || (currentMini + 1) * miniSectorSize > mini.miniStream.byteLength
        || visitedMini.has(currentMini)
      ) {
        return null;
      }
      visitedMini.add(currentMini);
      miniChain.push(currentMini);
      currentMini = mini.miniFat[currentMini];
    }
    if (miniChain.length * miniSectorSize < entry.streamSize) return null;
    let written = 0;
    for (const miniSecId of miniChain) {
      if (written >= entry.streamSize) break;
      const chunkLength = Math.min(miniSectorSize, entry.streamSize - written);
      const sourceStart = miniSecId * miniSectorSize;
      out.set(mini.miniStream.subarray(sourceStart, sourceStart + chunkLength), written);
      written += chunkLength;
    }
    return written === entry.streamSize ? out : null;
  };

  return { streams, readStream };
}

function hasEncryptedOlePackage(ole: ParsedOleContainer): boolean {
  const encryptedEntry = ole.streams.get("encryptedpackage");
  return Boolean(encryptedEntry && encryptedEntry.streamSize > 0);
}

async function parseXmlWellFormed(xmlSource: string): Promise<Document | null> {
  const trimmed = xmlSource.replace(/^\uFEFF/, "").trim();
  if (!trimmed) return null;
  try {
    if (typeof globalThis.DOMParser !== "undefined") {
      const doc = new globalThis.DOMParser().parseFromString(trimmed, "application/xml");
      if (!doc || !doc.documentElement) return null;
      if (doc.getElementsByTagName("parsererror").length > 0) return null;
      if (doc.documentElement.localName === "parsererror") return null;
      return doc;
    }
    const { DOMParser: NodeDomParser, onErrorStopParsing } = await import("@xmldom/xmldom");
    const doc = new NodeDomParser({ onError: onErrorStopParsing }).parseFromString(
      trimmed,
      "application/xml",
    ) as unknown as Document;
    if (!doc || !doc.documentElement) return null;
    if (doc.getElementsByTagName("parsererror").length > 0) return null;
    return doc;
  } catch {
    return null;
  }
}

function hasElementWithLocalName(doc: Document, localName: string): boolean {
  const elements = doc.getElementsByTagName("*");
  for (let i = 0; i < elements.length; i += 1) {
    const el = elements[i];
    const current = el.localName || el.tagName.split(":").pop() || "";
    if (current === localName) return true;
  }
  return false;
}

function isValidRtfBytes(bytes: Uint8Array): boolean {
  let offset = 0;
  if (bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    offset = 3;
  }
  while (
    offset < bytes.byteLength
    && (bytes[offset] === 0x20 || bytes[offset] === 0x09 || bytes[offset] === 0x0a || bytes[offset] === 0x0d)
  ) {
    offset += 1;
  }
  if (bytes.byteLength - offset < 6) return false;
  const rtfHeader = [0x7b, 0x5c, 0x72, 0x74, 0x66];
  for (let i = 0; i < rtfHeader.length; i += 1) {
    if (bytes[offset + i] !== rtfHeader[i]) return false;
  }
  for (let i = bytes.byteLength - 1; i > offset + 4; i -= 1) {
    if (bytes[i] === 0x7d) return true;
  }
  return false;
}

async function isValidWordXmlBytes(bytes: Uint8Array): Promise<boolean> {
  const text = new TextDecoder("utf-8").decode(bytes).replace(/^\uFEFF/, "").trimStart();
  if (!text.startsWith("<?xml") && !text.startsWith("<w:wordDocument") && !text.startsWith("<pkg:package")) {
    return false;
  }
  const doc = await parseXmlWellFormed(text);
  if (!doc) return false;
  return hasElementWithLocalName(doc, "wordDocument") || hasElementWithLocalName(doc, "document");
}

/** Validates container and root-entry integrity of an Office document before opening in Craft editors. */
export async function validateCraftDocumentBytes(
  fileName: string,
  rawBytes: ArrayBuffer | Uint8Array,
): Promise<void> {
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
  if (bytes.byteLength === 0) {
    throw new Error("office-open-failed");
  }

  const ext = normalizeExtension(fileName);

  if (ext === "rtf") {
    if (!isValidRtfBytes(bytes)) {
      throw new Error("office-open-failed");
    }
    return;
  }

  if (ext === "xls") {
    if (hasOleCompoundSignatureBytes(bytes)) {
      const ole = parseOleCompoundContainer(bytes);
      if (!ole) throw new Error("office-open-failed");
      if (hasEncryptedOlePackage(ole)) throw new Error("office-encrypted");
      if (!validateOleSpreadsheetIntegrity(bytes)) throw new Error("office-open-failed");
      return;
    }
    if (hasSpreadsheetMlSignature(bytes)) {
      const xmlText = new TextDecoder("utf-8").decode(bytes);
      const doc = await parseXmlWellFormed(xmlText);
      if (!doc || !hasElementWithLocalName(doc, "Workbook") || !hasElementWithLocalName(doc, "Worksheet")) {
        throw new Error("office-open-failed");
      }
      return;
    }
    throw new Error("office-open-failed");
  }

  if (ext === "doc") {
    if (hasOleCompoundSignatureBytes(bytes)) {
      const ole = parseOleCompoundContainer(bytes);
      if (!ole) throw new Error("office-open-failed");
      if (hasEncryptedOlePackage(ole)) throw new Error("office-encrypted");
      const wordDocEntry = ole.streams.get("worddocument");
      if (!wordDocEntry || wordDocEntry.streamSize < 68) throw new Error("office-open-failed");
      const wordDocBytes = ole.readStream(wordDocEntry);
      if (!wordDocBytes || wordDocBytes.byteLength < 68) throw new Error("office-open-failed");
      const fibFlags = wordDocBytes[0x0a] | (wordDocBytes[0x0b] << 8);
      if ((fibFlags & 0x0100) !== 0) {
        throw new Error("office-encrypted");
      }
      return;
    }
    if (isValidRtfBytes(bytes)) return;
    if (await isValidWordXmlBytes(bytes)) return;
    throw new Error("office-open-failed");
  }

  if (ext === "ppt") {
    if (!hasOleCompoundSignatureBytes(bytes)) {
      throw new Error("office-open-failed");
    }
    const ole = parseOleCompoundContainer(bytes);
    if (!ole) throw new Error("office-open-failed");
    if (hasEncryptedOlePackage(ole)) throw new Error("office-encrypted");
    const currentUserEntry = ole.streams.get("current user");
    if (currentUserEntry && currentUserEntry.streamSize >= 12) {
      const currentUserBytes = ole.readStream(currentUserEntry);
      if (currentUserBytes && currentUserBytes.byteLength >= 12) {
        const token = new DataView(
          currentUserBytes.buffer,
          currentUserBytes.byteOffset,
          currentUserBytes.byteLength,
        ).getUint32(8, true);
        if (token === PPT_ENCRYPTED_USER_ATOM_TOKEN) {
          throw new Error("office-encrypted");
        }
      }
    }
    const pptEntry = ole.streams.get("powerpoint document");
    if (!pptEntry || pptEntry.streamSize < 8) throw new Error("office-open-failed");
    const pptBytes = ole.readStream(pptEntry);
    if (!pptBytes || pptBytes.byteLength < 8) throw new Error("office-open-failed");
    return;
  }

  const zipSpec = ZIP_REQUIRED_ROOT_ENTRIES[ext];
  if (zipSpec) {
    if (hasOleCompoundSignatureBytes(bytes)) {
      const ole = parseOleCompoundContainer(bytes);
      if (ole && hasEncryptedOlePackage(ole)) {
        throw new Error("office-encrypted");
      }
      throw new Error("office-open-failed");
    }
    if (!hasZipMagicBytes(bytes)) {
      throw new Error("office-open-failed");
    }
    let zip: JSZip;
    try {
      zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
    } catch {
      throw new Error("office-open-failed");
    }
    const requiredLower = zipSpec.path.toLowerCase();
    const entry =
      zip.file(zipSpec.path)
      ?? Object.values(zip.files).find((item) => !item.dir && item.name.toLowerCase() === requiredLower)
      ?? null;
    if (!entry) {
      throw new Error("office-open-failed");
    }
    let entryBytes: Uint8Array;
    try {
      entryBytes = await entry.async("uint8array");
    } catch {
      throw new Error("office-open-failed");
    }
    if (entryBytes.byteLength === 0) {
      throw new Error("office-open-failed");
    }
    if (zipSpec.xml) {
      const xmlText = new TextDecoder("utf-8").decode(entryBytes);
      const xmlDoc = await parseXmlWellFormed(xmlText);
      if (!xmlDoc) {
        throw new Error("office-open-failed");
      }
    }
  }
}

/** Validates an Office document File before opening in Craft editors. */
export async function validateCraftDocumentFile(file: File): Promise<void> {
  if (file.size === 0) {
    throw new Error("office-open-failed");
  }
  const bytes = await file.arrayBuffer();
  await validateCraftDocumentBytes(file.name, bytes);
}
