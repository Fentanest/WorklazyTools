import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import * as XLSX from 'xlsx';

export const HWPX_MIMETYPE = 'application/hwp+zip';
export const HP_NS = 'http://www.hancom.co.kr/hwpml/2011/paragraph';
export const HWPX_SECTION = /^Contents\/(?:section|masterpage)\d+\.xml$/i;
export const HWPX_BODY_SECTION = /^Contents\/section[^/]*\.xml$/i;

const forbidden = new Set(['__proto__', 'constructor', 'prototype']);
const control = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u;
const placeholder = /\{\{([^{}]+)\}\}|\{([^{}]+)\}/g;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const PREVIEW_TEXT_LIMIT = 2000;

export interface HwpxZipEntry {
  filename: string;
  bytes: Uint8Array;
}

export type HwpxDetection = 'hwpx' | 'docx' | 'legacy_hwp' | 'encrypted' | 'damaged' | 'unsupported';

export function hasOleCompoundSignature(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
}

export type OleCompoundKind = 'encrypted' | 'legacy_hwp' | 'unsupported';

export function detectOleCompoundKind(bytes: Uint8Array): OleCompoundKind {
  let compound: { FullPaths: string[]; FileIndex: Array<{ content?: unknown }> };
  try {
    compound = XLSX.CFB.read(bytes, { type: 'array' });
  } catch {
    return 'encrypted';
  }
  const entries = compound.FileIndex.map((entry, index) => ({ path: compound.FullPaths[index] ?? '', entry }));
  if (entries.some(({ path }) => /(?:^|\/)(?:EncryptedPackage|EncryptionInfo)$/iu.test(path))) return 'encrypted';
  const header = entries.find(({ path }) => /(?:^|\/)FileHeader$/iu.test(path));
  if (header?.entry.content) {
    const raw = header.entry.content;
    const data = raw instanceof Uint8Array
      ? raw
      : raw instanceof ArrayBuffer
        ? new Uint8Array(raw)
        : raw && typeof raw === 'object' && 'length' in raw
          ? new Uint8Array(Array.from(raw as ArrayLike<number>))
          : new Uint8Array();
    if (data.length >= 40) {
      let signature = '';
      for (let index = 0; index < 17; index++) signature += String.fromCharCode(data[index]);
      if (signature === 'HWP Document File') {
        const flags = (data[36] | (data[37] << 8) | (data[38] << 16) | (data[39] << 24)) >>> 0;
        return (flags & 0x02) !== 0 ? 'encrypted' : 'legacy_hwp';
      }
    }
  }
  return 'unsupported';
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
  if (entries.some(entry => HWPX_BODY_SECTION.test(entry.filename))) return 'hwpx';
  if (entries.some(entry => entry.filename === '[Content_Types].xml')
    && entries.some(entry => entry.filename === 'word/document.xml')) return 'docx';
  return 'unsupported';
}

export async function detectHwpxFormat(bytes: Uint8Array): Promise<HwpxDetection> {
  if (hasOleCompoundSignature(bytes)) return detectOleCompoundKind(bytes);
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

interface ParagraphRun { node: XmldomNode; textElement: XmldomElement; text: string; start: number; end: number }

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
          if (text.nodeType === 3 || text.nodeType === 4) {
            runs.push({ node: text, textElement: node, text: text.nodeValue ?? '', start: 0, end: 0 });
          }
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

function nodeNameOf(node: XmldomNode): string {
  const element = node as XmldomElement;
  return element.localName ?? element.nodeName.split(':').pop() ?? element.nodeName;
}

function splitTextElement(textElement: XmldomElement): void {
  const parent = textElement.parentNode;
  if (!parent) return;
  const document = textElement.ownerDocument;
  if (!document) return;
  const prefix = textElement.prefix || 'hp';
  const groups: Array<Array<XmldomNode | string>> = [[]];
  let hasNewline = false;
  const pushText = (value: string) => {
    const normalized = value.replace(/\r\n?/g, '\n');
    if (!normalized.includes('\n')) {
      if (normalized) groups[groups.length - 1].push(normalized);
      return;
    }
    hasNewline = true;
    const parts = normalized.split('\n');
    parts.forEach((part, index) => {
      if (index > 0) groups.push([]);
      if (part) groups[groups.length - 1].push(part);
    });
  };
  for (let child = textElement.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 3 || child.nodeType === 4) pushText(child.nodeValue ?? '');
    else if (child.nodeType === 1) groups[groups.length - 1].push(child);
  }
  if (!hasNewline) return;
  const replacements: XmldomElement[] = [];
  groups.forEach((group, index) => {
    if (index > 0) {
      const breakElement = document.createElementNS(HP_NS, `${prefix}:lineBreak`);
      replacements.push(breakElement);
    }
    const text = document.createElementNS(HP_NS, `${prefix}:t`);
    if (textElement.attributes) {
      for (let indexAttr = 0; indexAttr < textElement.attributes.length; indexAttr++) {
        const attribute = textElement.attributes.item(indexAttr);
        if (!attribute) continue;
        text.setAttributeNS(attribute.namespaceURI, attribute.name, attribute.value);
      }
    }
    for (const part of group) {
      if (typeof part === 'string') text.appendChild(document.createTextNode(part));
      else text.appendChild(part);
    }
    replacements.push(text);
  });
  for (const replacement of replacements) parent.insertBefore(replacement, textElement);
  parent.removeChild(textElement);
}

function removeDirectLineSegments(paragraph: XmldomElement): void {
  const children: XmldomNode[] = [];
  for (let child = paragraph.firstChild; child; child = child.nextSibling) children.push(child);
  for (const child of children) {
    if (child.nodeType !== 1) continue;
    const element = child as XmldomElement;
    if (element.namespaceURI === HP_NS && element.localName === 'linesegarray') paragraph.removeChild(child);
  }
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
      if (!edits.size) continue;
      const editedElements = new Set<XmldomElement>();
      for (const [run, list] of edits) {
        let next = run.text;
        for (const edit of [...list].sort((a, b) => b.start - a.start)) {
          next = next.slice(0, edit.start) + (edit.value ?? '') + next.slice(edit.end);
        }
        run.node.nodeValue = next;
        editedElements.add(run.textElement);
      }
      for (const element of editedElements) {
        let hasNewline = false;
        for (let child = element.firstChild; child; child = child.nextSibling) {
          if ((child.nodeType === 3 || child.nodeType === 4) && /[\r\n]/.test(child.nodeValue ?? '')) { hasNewline = true; break; }
        }
        if (hasNewline) splitTextElement(element);
      }
      removeDirectLineSegments(paragraph);
    }
  } catch (error) {
    throw Error(error instanceof Error && ['UNSUPPORTED_TAG', 'MISSING_MAPPING', 'INVALID_VALUE'].includes(error.message)
      ? error.message : 'XML_INVALID');
  }
  return { xml: new XMLSerializer().serializeToString(dom), keys: [...keys] };
}

function isInsideHiddenOrMemo(node: XmldomNode): boolean {
  let current: XmldomNode | null = node.parentNode;
  while (current) {
    if (current.nodeType === 1) {
      const element = current as XmldomElement;
      const name = (element.localName ?? element.nodeName).toLowerCase();
      if (name === 'hiddencomment' || name === 'memo') return true;
      if (name === 'fieldbegin' && (element.getAttribute('type') ?? '').toUpperCase() === 'MEMO') return true;
    }
    current = current.parentNode;
  }
  return false;
}

function extractSectionBodyText(dom: XmldomDocument): string {
  const root = dom.documentElement;
  if (!root) return '';
  const lines: string[] = [];
  for (const paragraph of Array.from(dom.getElementsByTagNameNS(HP_NS, 'p'))) {
    if (isInsideHiddenOrMemo(paragraph)) continue;
    let deleteDepth = 0;
    let text = '';
    const visitText = (element: XmldomElement) => {
      for (let child = element.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === 3 || child.nodeType === 4) {
          if (deleteDepth === 0) text += child.nodeValue ?? '';
          continue;
        }
        if (child.nodeType !== 1) continue;
        const elementChild = child as XmldomElement;
        const name = nodeNameOf(elementChild).toLowerCase();
        if (name === 'deletebegin') deleteDepth += 1;
        else if (name === 'deleteend') deleteDepth = Math.max(0, deleteDepth - 1);
        else if (name === 'linebreak') { if (deleteDepth === 0) text += '\n'; }
        else if (name === 'tab') { if (deleteDepth === 0) text += '\t'; }
        else if (name === 'nbspace' || name === 'fwspace') { if (deleteDepth === 0) text += ' '; }
        else visitText(elementChild);
      }
    };
    const visit = (node: XmldomNode) => {
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.nodeType !== 1) continue;
        const element = child as XmldomElement;
        const name = nodeNameOf(element).toLowerCase();
        if (name === 'p' || name === 'tbl') continue;
        if (name === 'memo' || name === 'hiddencomment') continue;
        if (name === 'fieldbegin' && (element.getAttribute('type') ?? '').toUpperCase() === 'MEMO') continue;
        if (name === 'deletebegin') { deleteDepth += 1; continue; }
        if (name === 'deleteend') { deleteDepth = Math.max(0, deleteDepth - 1); continue; }
        if (name === 't') { visitText(element); continue; }
        visit(element);
      }
    };
    visit(paragraph);
    if (text) lines.push(text);
  }
  return lines.join('\n');
}

function extractPreviewText(entries: readonly HwpxZipEntry[]): string {
  const parts: string[] = [];
  for (const entry of entries) {
    if (!HWPX_BODY_SECTION.test(entry.filename)) continue;
    const xml = textOf(entry);
    if (xml === undefined) throw Error('XML_INVALID');
    parts.push(extractSectionBodyText(parseXml(xml)));
  }
  return parts.join('\n').trim().slice(0, PREVIEW_TEXT_LIMIT);
}

function stripPreviewImageItem(contentHpf: HwpxZipEntry): HwpxZipEntry {
  const xml = textOf(contentHpf);
  if (xml === undefined) throw Error('XML_INVALID');
  let dom: XmldomDocument;
  try { dom = parseXml(xml); }
  catch { throw Error('XML_INVALID'); }
  let changed = false;
  for (const element of Array.from(dom.getElementsByTagName('*'))) {
    if ((element.localName ?? element.nodeName).toLowerCase() !== 'item') continue;
    const href = element.getAttribute('href');
    if (!href || !href.endsWith('Preview/PrvImage.png')) continue;
    if (element.parentNode) {
      element.parentNode.removeChild(element);
      changed = true;
    }
  }
  if (!changed) return contentHpf;
  return { filename: contentHpf.filename, bytes: encoder.encode(new XMLSerializer().serializeToString(dom)) };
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
  const rendered: HwpxZipEntry[] = entries.map(entry => {
    if (!HWPX_SECTION.test(entry.filename)) return entry;
    const xml = textOf(entry);
    if (xml === undefined) throw Error('XML_INVALID');
    return { filename: entry.filename, bytes: encoder.encode(renderHwpxSectionXml(xml, values).xml) };
  });
  const previewBytes = encoder.encode(extractPreviewText(rendered));
  const next: HwpxZipEntry[] = [];
  let previewReplaced = false;
  for (const entry of rendered) {
    const lower = entry.filename.toLowerCase();
    if (lower === 'preview/prvimage.png') continue;
    let current = entry;
    if (lower === 'contents/content.hpf') current = stripPreviewImageItem(entry);
    if (lower === 'preview/prvtext.txt') {
      next.push({ filename: entry.filename, bytes: previewBytes });
      previewReplaced = true;
      continue;
    }
    next.push(current);
  }
  if (!previewReplaced) next.push({ filename: 'Preview/PrvText.txt', bytes: previewBytes });
  return writeHwpxZip(next);
}
