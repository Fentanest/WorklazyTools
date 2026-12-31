import JSZip from "jszip";

import { validateOleSpreadsheetIntegrity } from "../pdf-converter/bentoOfficeLoader.ts";
import { hasOleCompoundSignatureBytes, hasSpreadsheetMlSignature } from "../spreadsheet-core/signatures.ts";

export type CraftAppFamily = "wordcraft" | "gridcraft" | "deckcraft";

const OLE_CFB_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const;
const CFB_MAX_REG_SECT = 0xfffffffa;
const CFB_END_OF_CHAIN = 0xfffffffe;
const CFB_FREE_SECT = 0xffffffff;
const PPT_ENCRYPTED_USER_ATOM_TOKEN = 0xf3d1c4df;
const BIFF_EOF_RECORD = 0x000a;
const BIFF_FILEPASS_RECORD = 0x002f;

const EXTENSION_TO_FAMILY: Readonly<Record<string, CraftAppFamily>> = {
  docx: "wordcraft",
  doc: "wordcraft",
  odt: "wordcraft",
  rtf: "wordcraft",
  xlsx: "gridcraft",
  xls: "gridcraft",
  xlsb: "gridcraft",
  ods: "gridcraft",
  csv: "gridcraft",
  pptx: "deckcraft",
  ppt: "deckcraft",
  potx: "deckcraft",
  ppsx: "deckcraft",
};

const EXPECTED_SAVE_EXTENSION: Readonly<Record<CraftAppFamily, string>> = {
  wordcraft: "docx",
  gridcraft: "xlsx",
  deckcraft: "pptx",
};

const DISALLOWED_TEXT_CONTROL_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

interface OleStreamEntry {
  readonly startSecId: number;
  readonly streamSize: number;
}

interface ParsedOleContainer {
  readonly streams: ReadonlyMap<string, OleStreamEntry>;
  readStream(entry: OleStreamEntry): Uint8Array | null;
}

interface DecodedOfficeText {
  readonly text: string;
  readonly trimmed: string;
  readonly encoding: "utf-16le" | "utf-16be" | "utf-8" | "euc-kr";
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

function hasEmptyOrSpannedZipMagicBytes(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4
    && bytes[0] === 0x50
    && bytes[1] === 0x4b
    && ((bytes[2] === 0x05 && bytes[3] === 0x06) || (bytes[2] === 0x07 && bytes[3] === 0x08));
}

function isBiffBofRecord(recordId: number): boolean {
  return recordId === 0x0809 || recordId === 0x0409 || recordId === 0x0209 || recordId === 0x0009;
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

function hasEncryptedBiffWorkbookStream(ole: ParsedOleContainer): boolean {
  const targetEntry = ole.streams.get("workbook") ?? ole.streams.get("book");
  if (!targetEntry || targetEntry.streamSize < 8) return false;
  const biffStream = ole.readStream(targetEntry);
  if (!biffStream || biffStream.byteLength < 8) return false;

  const view = new DataView(biffStream.buffer, biffStream.byteOffset, biffStream.byteLength);
  const firstRecordId = view.getUint16(0, true);
  const firstRecordLength = view.getUint16(2, true);
  if (!isBiffBofRecord(firstRecordId) || 4 + firstRecordLength > biffStream.byteLength) {
    return false;
  }

  let offset = 4 + firstRecordLength;
  let depth = 1;
  while (depth > 0 && offset + 4 <= biffStream.byteLength) {
    const recordId = view.getUint16(offset, true);
    const recordLength = view.getUint16(offset + 2, true);
    if (offset + 4 + recordLength > biffStream.byteLength) break;
    if (depth === 1 && recordId === BIFF_FILEPASS_RECORD) {
      return true;
    }
    if (isBiffBofRecord(recordId)) {
      depth += 1;
    } else if (recordId === BIFF_EOF_RECORD) {
      depth -= 1;
    }
    offset += 4 + recordLength;
  }
  return false;
}

function isEncryptedOleContainer(ole: ParsedOleContainer): boolean {
  const encryptedPackage = ole.streams.get("encryptedpackage");
  if (encryptedPackage && encryptedPackage.streamSize > 0) return true;
  const encryptionInfo = ole.streams.get("encryptioninfo");
  if (encryptionInfo && encryptionInfo.streamSize > 0) return true;

  const wordDocEntry = ole.streams.get("worddocument");
  if (wordDocEntry && wordDocEntry.streamSize >= 12) {
    const wordDocBytes = ole.readStream(wordDocEntry);
    if (wordDocBytes && wordDocBytes.byteLength >= 12) {
      const fibFlags = wordDocBytes[0x0a] | (wordDocBytes[0x0b] << 8);
      if ((fibFlags & 0x0100) !== 0) return true;
    }
  }

  if (hasEncryptedBiffWorkbookStream(ole)) return true;

  const currentUserEntry = ole.streams.get("current user");
  if (currentUserEntry && currentUserEntry.streamSize >= 12) {
    const currentUserBytes = ole.readStream(currentUserEntry);
    if (currentUserBytes && currentUserBytes.byteLength >= 12) {
      const token = new DataView(
        currentUserBytes.buffer,
        currentUserBytes.byteOffset,
        currentUserBytes.byteLength,
      ).getUint32(8, true);
      if (token === PPT_ENCRYPTED_USER_ATOM_TOKEN) return true;
    }
  }

  return false;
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

function localNameOf(element: Element): string {
  return (element.localName || element.tagName.split(":").pop() || "").trim();
}

function hasElementWithLocalName(doc: Document, localName: string): boolean {
  const elements = doc.getElementsByTagName("*");
  for (let i = 0; i < elements.length; i += 1) {
    if (localNameOf(elements[i]) === localName) return true;
  }
  return false;
}

function findZipEntry(zip: JSZip, targetPath: string): JSZip.JSZipObject | null {
  const normalized = targetPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized) return null;
  const direct = zip.file(normalized);
  if (direct && !direct.dir) return direct;
  const lower = normalized.toLowerCase();
  for (const item of Object.values(zip.files)) {
    if (item.dir) continue;
    const itemNormalized = item.name.replace(/\\/g, "/").replace(/^\/+/, "");
    if (itemNormalized.toLowerCase() === lower) return item;
  }
  return null;
}

function normalizeOpcRootTarget(rawTarget: string): string | null {
  let cleaned = rawTarget.trim().replace(/\\/g, "/");
  if (!cleaned || /^[a-z][a-z0-9+.-]*:/i.test(cleaned) || cleaned.startsWith("//")) return null;
  const queryOrHashIndex = cleaned.search(/[?#]/);
  if (queryOrHashIndex !== -1) {
    cleaned = cleaned.slice(0, queryOrHashIndex);
  }
  try {
    cleaned = decodeURIComponent(cleaned);
  } catch {
    // Keep raw target if percent-decoding fails on literal % in file name.
  }
  const stack: string[] = [];
  for (const segment of cleaned.replace(/^\/+/, "").split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (stack.length === 0) return null;
      stack.pop();
    } else {
      stack.push(segment);
    }
  }
  return stack.length > 0 ? stack.join("/") : null;
}

function readElementAttrCaseInsensitive(el: Element, attrName: string): string | null {
  const direct = el.getAttribute(attrName);
  if (direct !== null) return direct;
  const lower = attrName.toLowerCase();
  const attrs = el.attributes;
  for (let i = 0; i < attrs.length; i += 1) {
    const attr = attrs.item(i);
    if (attr && attr.name.toLowerCase() === lower) return attr.value;
  }
  return null;
}

async function resolveOoxmlMainTargetFromRels(
  zip: JSZip,
): Promise<{ hasRels: boolean; target: string | null }> {
  const relsEntry = findZipEntry(zip, "_rels/.rels");
  if (!relsEntry) {
    return { hasRels: false, target: null };
  }
  let relsBytes: Uint8Array;
  try {
    relsBytes = await relsEntry.async("uint8array");
  } catch {
    return { hasRels: true, target: null };
  }
  if (relsBytes.byteLength === 0) {
    return { hasRels: true, target: null };
  }
  let relsText: string;
  try {
    relsText = new TextDecoder("utf-8", { fatal: true }).decode(relsBytes);
  } catch {
    return { hasRels: true, target: null };
  }
  const relsDoc = await parseXmlWellFormed(relsText);
  if (!relsDoc) {
    return { hasRels: true, target: null };
  }

  const elements = relsDoc.getElementsByTagName("*");
  for (let i = 0; i < elements.length; i += 1) {
    const el = elements[i];
    if (localNameOf(el).toLowerCase() !== "relationship") continue;
    const targetMode = readElementAttrCaseInsensitive(el, "TargetMode");
    if (targetMode && targetMode.trim().toLowerCase() === "external") continue;
    const relType = readElementAttrCaseInsensitive(el, "Type");
    if (!relType || !relType.trim().toLowerCase().endsWith("/officedocument")) continue;
    const rawTarget = readElementAttrCaseInsensitive(el, "Target");
    if (!rawTarget) continue;
    const normalized = normalizeOpcRootTarget(rawTarget);
    if (normalized) {
      return { hasRels: true, target: normalized };
    }
  }
  return { hasRels: true, target: null };
}

function matchesOoxmlRootElement(root: Element, app: CraftAppFamily, strictSave: boolean): boolean {
  const local = localNameOf(root);
  const ns = (root.namespaceURI || readElementAttrCaseInsensitive(root, "xmlns") || "").trim().toLowerCase();
  const isWordNs = ns.includes("wordprocessingml") || ns.includes("office/word");
  const isSheetNs = ns.includes("spreadsheetml");
  const isPresNs = ns.includes("presentationml");

  if (app === "wordcraft") {
    if (isSheetNs || isPresNs) return false;
    if (strictSave) return local === "document" && (!ns || isWordNs);
    return local === "document" || local === "wordDocument" || isWordNs;
  }
  if (app === "gridcraft") {
    if (isWordNs || isPresNs) return false;
    if (strictSave) return local === "workbook" && (!ns || isSheetNs);
    return local === "workbook" || local === "Workbook" || isSheetNs;
  }
  if (isWordNs || isSheetNs) return false;
  if (strictSave) return local === "presentation" && (!ns || isPresNs);
  return local === "presentation" || isPresNs;
}

async function verifyOoxmlZipForApp(
  zip: JSZip,
  app: CraftAppFamily,
  options: { allowBinaryWorkbook: boolean; strictSave: boolean },
): Promise<boolean> {
  const mimetypeEntry = findZipEntry(zip, "mimetype");
  if (mimetypeEntry) {
    const mimeText = (await mimetypeEntry.async("string").catch(() => "__invalid__")).trim();
    if (mimeText.length > 0) return false;
  }

  const rels = await resolveOoxmlMainTargetFromRels(zip);
  let candidates: string[];
  if (rels.hasRels) {
    if (!rels.target) return false;
    candidates = [rels.target];
  } else {
    if (findZipEntry(zip, "presentation.json") || findZipEntry(zip, "content.xml")) {
      return false;
    }
    if (app === "wordcraft") {
      candidates = ["word/document.xml"];
    } else if (app === "gridcraft") {
      candidates = options.allowBinaryWorkbook ? ["xl/workbook.xml", "xl/workbook.bin"] : ["xl/workbook.xml"];
    } else {
      candidates = ["ppt/presentation.xml"];
    }
  }

  let matchedEntry: JSZip.JSZipObject | null = null;
  let matchedPath = "";
  for (const candidate of candidates) {
    const found = findZipEntry(zip, candidate);
    if (found) {
      matchedEntry = found;
      matchedPath = candidate;
      break;
    }
  }
  if (!matchedEntry) return false;

  let entryBytes: Uint8Array;
  try {
    entryBytes = await matchedEntry.async("uint8array");
  } catch {
    return false;
  }
  if (entryBytes.byteLength === 0) return false;

  if (matchedPath.toLowerCase().endsWith(".bin")) {
    return options.allowBinaryWorkbook && app === "gridcraft" && entryBytes.byteLength >= 4;
  }

  let xmlText: string;
  try {
    xmlText = new TextDecoder("utf-8", { fatal: true }).decode(entryBytes);
  } catch {
    return false;
  }
  const xmlDoc = await parseXmlWellFormed(xmlText);
  if (!xmlDoc || !xmlDoc.documentElement) return false;
  return matchesOoxmlRootElement(xmlDoc.documentElement, app, options.strictSave);
}

async function verifyOdfZipForApp(
  zip: JSZip,
  contentEntry: JSZip.JSZipObject,
  app: CraftAppFamily,
): Promise<boolean> {
  if (app === "deckcraft") return false;

  let contentBytes: Uint8Array;
  try {
    contentBytes = await contentEntry.async("uint8array");
  } catch {
    return false;
  }
  if (contentBytes.byteLength === 0) return false;

  let contentXml: string;
  try {
    contentXml = new TextDecoder("utf-8", { fatal: true }).decode(contentBytes);
  } catch {
    return false;
  }
  const contentDoc = await parseXmlWellFormed(contentXml);
  if (!contentDoc) return false;

  let mimeApp: CraftAppFamily | undefined;
  const mimetypeEntry = findZipEntry(zip, "mimetype");
  if (mimetypeEntry) {
    let mime = "";
    try {
      mime = (await mimetypeEntry.async("string")).trim().toLowerCase();
    } catch {
      return false;
    }
    if (mime) {
      if (
        mime === "application/vnd.oasis.opendocument.text"
        || mime === "application/vnd.oasis.opendocument.text-template"
      ) {
        mimeApp = "wordcraft";
      } else if (
        mime === "application/vnd.oasis.opendocument.spreadsheet"
        || mime === "application/vnd.oasis.opendocument.spreadsheet-template"
      ) {
        mimeApp = "gridcraft";
      } else {
        return false;
      }
    }
  }

  let bodyApp: CraftAppFamily | undefined;
  const allElements = contentDoc.getElementsByTagName("*");
  for (let i = 0; i < allElements.length; i += 1) {
    const el = allElements[i];
    if (localNameOf(el) !== "body") continue;
    for (let c = 0; c < el.childNodes.length; c += 1) {
      const child = el.childNodes[c];
      if (!child || child.nodeType !== 1) continue;
      const childLocal = localNameOf(child as Element);
      if (childLocal === "text") {
        bodyApp = "wordcraft";
      } else if (childLocal === "spreadsheet") {
        bodyApp = "gridcraft";
      } else {
        return false;
      }
    }
  }

  if (mimeApp && bodyApp && mimeApp !== bodyApp) return false;
  const resolved = bodyApp ?? mimeApp;
  return resolved === app;
}

function findRtfHeaderOffset(bytes: Uint8Array): number {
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
  if (bytes.byteLength - offset < 5) return -1;
  const rtfHeader = [0x7b, 0x5c, 0x72, 0x74, 0x66];
  for (let i = 0; i < rtfHeader.length; i += 1) {
    if (bytes[offset + i] !== rtfHeader[i]) return -1;
  }
  return offset;
}

function hasRtfHeaderBytes(bytes: Uint8Array): boolean {
  return findRtfHeaderOffset(bytes) !== -1;
}

function isValidRtfBytes(bytes: Uint8Array): boolean {
  const offset = findRtfHeaderOffset(bytes);
  if (offset === -1 || bytes.byteLength - offset < 6) return false;
  for (let i = bytes.byteLength - 1; i > offset + 4; i -= 1) {
    if (bytes[i] === 0x7d) return true;
  }
  return false;
}

function startsWithBytes(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.byteLength < prefix.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (bytes[i] !== prefix[i]) return false;
  }
  return true;
}

function hasKnownNonOfficeBinarySignature(bytes: Uint8Array): boolean {
  if (startsWithBytes(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return true; // %PDF-
  if (startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47])) return true; // PNG
  if (startsWithBytes(bytes, [0xff, 0xd8, 0xff])) return true; // JPEG
  if (startsWithBytes(bytes, [0x47, 0x49, 0x46, 0x38])) return true; // GIF8
  if (startsWithBytes(bytes, [0x1f, 0x8b])) return true; // GZIP
  if (startsWithBytes(bytes, [0x7f, 0x45, 0x4c, 0x46])) return true; // ELF
  if (startsWithBytes(bytes, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07])) return true; // RAR
  if (startsWithBytes(bytes, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return true; // 7z
  if (startsWithBytes(bytes, [0x00, 0x61, 0x73, 0x6d])) return true; // WASM
  if (
    startsWithBytes(bytes, [
      0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66,
      0x6f, 0x72, 0x6d, 0x61, 0x74, 0x20, 0x33, 0x00,
    ])
  ) {
    return true; // SQLite
  }
  if (
    bytes.byteLength >= 12
    && startsWithBytes(bytes, [0x52, 0x49, 0x46, 0x46])
    && (
      (bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50)
      || (bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45)
      || (bytes[8] === 0x41 && bytes[9] === 0x56 && bytes[10] === 0x49 && bytes[11] === 0x20)
    )
  ) {
    return true; // RIFF WebP / WAV / AVI
  }
  return false;
}

function decodeStrictOfficeText(bytes: Uint8Array): DecodedOfficeText | null {
  let text: string;
  let encoding: DecodedOfficeText["encoding"];

  if (bytes.byteLength >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    if (bytes.byteLength % 2 !== 0) return null;
    try {
      text = new TextDecoder("utf-16le", { fatal: true }).decode(bytes);
      encoding = "utf-16le";
    } catch {
      return null;
    }
  } else if (bytes.byteLength >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    if (bytes.byteLength % 2 !== 0) return null;
    try {
      text = new TextDecoder("utf-16be", { fatal: true }).decode(bytes);
      encoding = "utf-16be";
    } catch {
      return null;
    }
  } else {
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      encoding = "utf-8";
    } catch {
      try {
        text = new TextDecoder("euc-kr", { fatal: true }).decode(bytes);
        encoding = "euc-kr";
      } catch {
        return null;
      }
    }
  }

  const withoutBom = text.replace(/^\uFEFF/, "");
  if (DISALLOWED_TEXT_CONTROL_PATTERN.test(withoutBom)) {
    return null;
  }
  const trimmed = withoutBom.trim();
  if (!trimmed) return null;
  return { text: withoutBom, trimmed, encoding };
}

function hasSpreadsheetMlTextSignature(sample: string): boolean {
  const lower = sample.toLowerCase();
  return lower.startsWith("<?xml")
    && (lower.includes("<?mso-application") || lower.includes("urn:schemas-microsoft-com:office:spreadsheet"));
}

/** Transcodes validated EUC-KR/CP949 text, HTML, or XML inputs to UTF-8 so WASM Craft editors preserve Korean characters. */
export function normalizeCraftTextBytesForEngine(
  rawBytes: ArrayBuffer,
  targetApp: CraftAppFamily,
): ArrayBuffer {
  if (targetApp === "deckcraft" || rawBytes.byteLength === 0) return rawBytes;
  const bytes = new Uint8Array(rawBytes);
  if (
    hasOleCompoundSignatureBytes(bytes)
    || hasZipMagicBytes(bytes)
    || hasEmptyOrSpannedZipMagicBytes(bytes)
    || hasRtfHeaderBytes(bytes)
    || hasKnownNonOfficeBinarySignature(bytes)
  ) {
    return rawBytes;
  }
  const decoded = decodeStrictOfficeText(bytes);
  if (!decoded || decoded.encoding !== "euc-kr") {
    return rawBytes;
  }
  const normalizedText = decoded.text.replace(
    /\b(charset|encoding)\s*=\s*(["']?)(?:euc-kr|cp949|ks_c_5601-1987|x-windows-949)\2/gi,
    (_m, attr: string, quote: string) => `${attr}=${quote}utf-8${quote}`,
  );
  const encoded = new TextEncoder().encode(normalizedText);
  return encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength) as ArrayBuffer;
}

/** Validates an Office document by actual content signature and dynamic OPC/ODF/OLE/text rules for the target Craft app. */
export async function validateCraftDocumentBytes(
  fileName: string,
  rawBytes: ArrayBuffer | Uint8Array,
  targetApp?: CraftAppFamily,
): Promise<void> {
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
  if (bytes.byteLength === 0) {
    throw new Error("office-open-failed");
  }

  const ext = normalizeExtension(fileName);
  const app = targetApp ?? EXTENSION_TO_FAMILY[ext];
  if (!app) {
    throw new Error("office-open-failed");
  }

  if (hasOleCompoundSignatureBytes(bytes)) {
    const ole = parseOleCompoundContainer(bytes);
    if (!ole) throw new Error("office-open-failed");
    if (isEncryptedOleContainer(ole)) throw new Error("office-encrypted");

    if (app === "wordcraft") {
      const wordDocEntry = ole.streams.get("worddocument");
      if (!wordDocEntry || wordDocEntry.streamSize < 68) throw new Error("office-open-failed");
      const wordDocBytes = ole.readStream(wordDocEntry);
      if (!wordDocBytes || wordDocBytes.byteLength < 68) throw new Error("office-open-failed");
      return;
    }

    if (app === "gridcraft") {
      if (!validateOleSpreadsheetIntegrity(bytes)) throw new Error("office-open-failed");
      return;
    }

    const pptEntry = ole.streams.get("powerpoint document");
    if (!pptEntry || pptEntry.streamSize < 8) throw new Error("office-open-failed");
    const pptBytes = ole.readStream(pptEntry);
    if (!pptBytes || pptBytes.byteLength < 8) throw new Error("office-open-failed");
    return;
  }

  if (hasEmptyOrSpannedZipMagicBytes(bytes)) {
    throw new Error("office-open-failed");
  }

  if (hasZipMagicBytes(bytes)) {
    let zip: JSZip;
    try {
      zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
    } catch {
      throw new Error("office-open-failed");
    }

    const contentEntry = findZipEntry(zip, "content.xml");
    if (contentEntry) {
      const ok = await verifyOdfZipForApp(zip, contentEntry, app);
      if (!ok) throw new Error("office-open-failed");
      return;
    }

    const ok = await verifyOoxmlZipForApp(zip, app, {
      allowBinaryWorkbook: true,
      strictSave: false,
    });
    if (!ok) throw new Error("office-open-failed");
    return;
  }

  if (hasRtfHeaderBytes(bytes)) {
    if (app === "wordcraft" && isValidRtfBytes(bytes)) {
      return;
    }
    throw new Error("office-open-failed");
  }

  if (hasKnownNonOfficeBinarySignature(bytes)) {
    throw new Error("office-open-failed");
  }

  const decoded = decodeStrictOfficeText(bytes);
  if (!decoded) {
    throw new Error("office-open-failed");
  }

  if (app === "deckcraft") {
    throw new Error("office-open-failed");
  }

  const { trimmed } = decoded;
  const headSample = trimmed.slice(0, 4096);
  const isXhtml = /^<\?xml\b/i.test(headSample)
    && (/(?:<!doctype\s+html\b|<html[\s>])/i.test(headSample));
  const looksLikeXml = !isXhtml
    && (
      /^<\?xml\b/i.test(headSample)
      || /^<(?:[a-z0-9_]+:)?wordDocument[\s>]/i.test(headSample)
      || /^<(?:[a-z0-9_]+:)?package[\s>]/i.test(headSample)
      || /^<(?:[a-z0-9_]+:)?Workbook[\s>]/i.test(headSample)
      || hasSpreadsheetMlSignature(bytes)
      || hasSpreadsheetMlTextSignature(headSample)
    );

  if (looksLikeXml) {
    const xmlDoc = await parseXmlWellFormed(trimmed);
    if (!xmlDoc) throw new Error("office-open-failed");
    if (app === "gridcraft") {
      if (!hasElementWithLocalName(xmlDoc, "Workbook") || !hasElementWithLocalName(xmlDoc, "Worksheet")) {
        throw new Error("office-open-failed");
      }
      return;
    }
    if (
      !hasElementWithLocalName(xmlDoc, "wordDocument")
      && !hasElementWithLocalName(xmlDoc, "document")
      && !hasElementWithLocalName(xmlDoc, "html")
    ) {
      throw new Error("office-open-failed");
    }
    return;
  }

  if (app === "wordcraft") {
    if (/(?:<!doctype\s+html\b|<html[\s>]|<body[\s>]|<table[\s>]|<p[\s>]|<div[\s>]|<h[1-6][\s>])/i.test(trimmed)) {
      return;
    }
    throw new Error("office-open-failed");
  }

  const looksLikeHtmlMarkup = /^</.test(trimmed)
    || /(?:<!doctype\s+html\b|<html[\s>]|<head[\s>]|<body[\s>]|<table[\s>])/i.test(headSample);
  if (looksLikeHtmlMarkup) {
    if (/<table\b[\s>]/i.test(trimmed) || (/<table\b/i.test(trimmed) && /<tr\b/i.test(trimmed))) {
      if (/<table\b[^>]*>/i.test(trimmed) && /<tr\b[^>]*>/i.test(trimmed)) {
        return;
      }
    }
    throw new Error("office-open-failed");
  }

  if (ext === "csv") {
    return;
  }

  if (/[,\t;]/.test(trimmed)) {
    return;
  }
  const nonEmptyLines = trimmed.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (nonEmptyLines.length >= 2) {
    return;
  }
  throw new Error("office-open-failed");
}

/** Validates an Office document File before opening in Craft editors. */
export async function validateCraftDocumentFile(
  file: File,
  targetApp?: CraftAppFamily,
): Promise<void> {
  if (file.size === 0) {
    throw new Error("office-open-failed");
  }
  const bytes = await file.arrayBuffer();
  await validateCraftDocumentBytes(file.name, bytes, targetApp);
}

/** Verifies that saved bytes from a Craft editor form a valid target OOXML container before download or dirty reset. */
export async function verifySavedCraftOoxmlBytes(
  app: CraftAppFamily,
  fileName: string,
  rawBytes: ArrayBuffer | Uint8Array,
): Promise<void> {
  if (normalizeExtension(fileName) !== EXPECTED_SAVE_EXTENSION[app]) {
    throw new Error("office-save-verification-failed");
  }
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
  if (!hasZipMagicBytes(bytes)) {
    throw new Error("office-save-verification-failed");
  }
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  } catch {
    throw new Error("office-save-verification-failed");
  }
  const ok = await verifyOoxmlZipForApp(zip, app, {
    allowBinaryWorkbook: false,
    strictSave: true,
  });
  if (!ok) {
    throw new Error("office-save-verification-failed");
  }
}
