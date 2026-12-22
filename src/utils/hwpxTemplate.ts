import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';

export const HWPX_MIMETYPE = 'application/hwp+zip';
export const HP_NS = 'http://www.hancom.co.kr/hwpml/2011/paragraph';
export const HWPX_SECTION = /^Contents\/section[^/]*\.xml$/;

const forbidden = new Set(['__proto__', 'constructor', 'prototype']);
const control = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u;
const placeholder = /\{\{([^{}]+)\}\}|\{([^{}]+)\}/g;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

export interface HwpxZipEntry {
  filename: string;
  bytes: Uint8Array;
}

export type HwpxDetection = 'hwpx' | 'docx' | 'encrypted' | 'damaged' | 'unsupported';

export function hasOleCompoundSignature(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
}

export async function readHwpxZip(bytes: Uint8Array): Promise<HwpxZipEntry[]> {
  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
  try {
    const entries = await reader.getEntries();
    const files: HwpxZipEntry[] = [];
    for (const entry of entries) {
      if (entry.directory) continue;
      files.push({ filename: entry.filename, bytes: await entry.getData(new Uint8ArrayWriter()) });
    }
    return files;
  } finally {
    await reader.close().catch(() => {});
  }
}

function textOf(entry: HwpxZipEntry | undefined): string | undefined {
  if (!entry) return undefined;
  try { return decoder.decode(entry.bytes); }
  catch { return undefined; }
}

export function detectHwpxEntries(entries: readonly HwpxZipEntry[]): HwpxDetection {
  const manifest = entries.find(entry => entry.filename === 'META-INF/manifest.xml');
  if (manifest && /encryption-data/i.test(textOf(manifest) ?? '')) return 'encrypted';
  if (entries.some(entry => HWPX_SECTION.test(entry.filename))) return 'hwpx';
  if (entries.some(entry => entry.filename === '[Content_Types].xml')
    && entries.some(entry => entry.filename === 'word/document.xml')) return 'docx';
  return 'unsupported';
}

export async function detectHwpxFormat(bytes: Uint8Array): Promise<HwpxDetection> {
  if (hasOleCompoundSignature(bytes)) return 'encrypted';
  try { return detectHwpxEntries(await readHwpxZip(bytes)); }
  catch { return 'damaged'; }
}

export async function writeHwpxZip(entries: readonly HwpxZipEntry[]): Promise<Uint8Array> {
  const ordered = [...entries].sort((left, right) => {
    if (left.filename === 'mimetype') return -1;
    if (right.filename === 'mimetype') return 1;
    return 0;
  });
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false, dataDescriptor: false });
  for (const entry of ordered) {
    await writer.add(entry.filename, new Uint8ArrayReader(entry.bytes), {
      level: entry.filename === 'mimetype' ? 0 : 6,
      dataDescriptor: false,
      useWebWorkers: false,
    });
  }
  return writer.close();
}

type XmldomDocument = ReturnType<DOMParser['parseFromString']>;
type XmldomElement = ReturnType<XmldomDocument['getElementsByTagNameNS']>[number];
type XmldomNode = NonNullable<XmldomElement['firstChild']>;
function parseXml(xml: string): XmldomDocument {
  return new DOMParser({ onError: () => { throw Error('XML_INVALID'); } }).parseFromString(xml, 'application/xml');
}

function validateKey(key: string): void {
  if (!key || forbidden.has(key) || /^[#\/@%^!:?=]/.test(key) || key === '.') throw Error('UNSUPPORTED_TAG');
}

function validateValue(value: unknown): string {
  if (typeof value !== 'string') throw Error('INVALID_VALUE');
  if (control.test(value) || /[\uD800-\uDFFF]/u.test(value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ''))) throw Error('INVALID_VALUE');
  return value;
}

interface ParagraphRun { node: XmldomNode; text: string; start: number; end: number }

/** Only direct <hp:t> text descendants, stopping at nested <hp:p> (table cell paragraphs). */
function directParagraphRuns(paragraph: XmldomElement): ParagraphRun[] {
  const runs: ParagraphRun[] = [];
  const walk = (element: XmldomElement) => {
    for (let child = element.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      const node = child as XmldomElement;
      if (node.namespaceURI === HP_NS && node.localName === 'p') continue;
      if (node.namespaceURI === HP_NS && node.localName === 't') {
        for (let text = node.firstChild; text; text = text.nextSibling) {
          if (text.nodeType === 3 || text.nodeType === 4) runs.push({ node: text, text: text.nodeValue ?? '', start: 0, end: 0 });
        }
        continue;
      }
      walk(node);
    }
  };
  walk(paragraph);
  let offset = 0;
  for (const run of runs) { run.start = offset; offset += run.text.length; run.end = offset; }
  return runs;
}

function paragraphKeys(paragraph: XmldomElement, keys: Set<string>): void {
  const runs = directParagraphRuns(paragraph);
  if (!runs.length) return;
  const text = runs.map(run => run.text).join('');
  for (const match of text.matchAll(placeholder)) {
    const key = match[1] ?? match[2];
    validateKey(key);
    keys.add(key);
  }
}

function collectKeys(dom: XmldomDocument): string[] {
  const keys = new Set<string>();
  for (const paragraph of Array.from(dom.getElementsByTagNameNS(HP_NS, 'p'))) paragraphKeys(paragraph, keys);
  return [...keys];
}

export function inspectHwpxSectionXml(xml: string): string[] {
  try { return collectKeys(parseXml(xml)); }
  catch (error) { throw Error(error instanceof Error && error.message === 'UNSUPPORTED_TAG' ? 'UNSUPPORTED_TAG' : 'XML_INVALID'); }
}

export function renderHwpxSectionXml(xml: string, values: Readonly<Record<string, string>>): { xml: string; keys: string[] } {
  let dom: XmldomDocument;
  try { dom = parseXml(xml); }
  catch { throw Error('XML_INVALID'); }
  const keys = new Set<string>();
  const editsFor = (paragraph: XmldomElement): Map<ParagraphRun, Array<{ start: number; end: number; value?: string }>> => {
    const runs = directParagraphRuns(paragraph);
    const edits = new Map<ParagraphRun, Array<{ start: number; end: number; value?: string }>>();
    const text = runs.map(run => run.text).join('');
    for (const match of text.matchAll(placeholder)) {
      const key = match[1] ?? match[2];
      validateKey(key);
      const descriptor = Object.getOwnPropertyDescriptor(values, key);
      if (!descriptor || !('value' in descriptor)) throw Error('MISSING_MAPPING');
      const value = validateValue(descriptor.value);
      keys.add(key);
      const start = match.index;
      const end = start + match[0].length;
      const first = runs.findIndex(run => run.end > start);
      for (let index = 0; index < runs.length; index++) {
        const run = runs[index];
        if (run.end <= start || run.start >= end) continue;
        const localStart = Math.max(start, run.start) - run.start;
        const localEnd = Math.min(end, run.end) - run.start;
        const list = edits.get(run) ?? [];
        list.push({ start: localStart, end: localEnd, value: index === first ? value : undefined });
        edits.set(run, list);
      }
    }
    return edits;
  };
  try {
    for (const paragraph of Array.from(dom.getElementsByTagNameNS(HP_NS, 'p'))) {
      const edits = editsFor(paragraph);
      for (const [run, list] of edits) {
        let next = run.text;
        for (const edit of [...list].sort((a, b) => b.start - a.start)) {
          next = next.slice(0, edit.start) + (edit.value ?? '') + next.slice(edit.end);
        }
        run.node.nodeValue = next;
      }
    }
  } catch (error) {
    throw Error(error instanceof Error && ['UNSUPPORTED_TAG', 'MISSING_MAPPING', 'INVALID_VALUE'].includes(error.message)
      ? error.message : 'XML_INVALID');
  }
  return { xml: new XMLSerializer().serializeToString(dom), keys: [...keys] };
}

export function inspectHwpxTemplateBytes(entries: readonly HwpxZipEntry[]): string[] {
  const keys = new Set<string>();
  for (const entry of entries.filter(item => HWPX_SECTION.test(item.filename))) {
    const xml = textOf(entry);
    if (xml === undefined) throw Error('XML_INVALID');
    for (const key of inspectHwpxSectionXml(xml)) keys.add(key);
  }
  return [...keys];
}

export async function renderHwpxTemplateBytes(entries: readonly HwpxZipEntry[], values: Readonly<Record<string, string>>): Promise<Uint8Array> {
  const next = entries.map(entry => {
    if (!HWPX_SECTION.test(entry.filename)) return entry;
    const xml = textOf(entry);
    if (xml === undefined) throw Error('XML_INVALID');
    return { filename: entry.filename, bytes: encoder.encode(renderHwpxSectionXml(xml, values).xml) };
  });
  return writeHwpxZip(next);
}
