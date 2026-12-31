import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFNull, type PDFRef } from "pdf-lib";

export interface PdfOutlineEntry {
  title: string;
  pageRef: PDFRef;
}

export interface PdfOutlinesWriteOptions {
  openPane?: boolean;
}

export function hasPdfOutlines(document: PDFDocument): boolean {
  const raw = document.catalog.get(PDFName.of("Outlines"));
  if (!raw) return false;
  return document.context.lookup(raw) instanceof PDFDict;
}

export async function pdfBytesHaveOutlines(bytes: Uint8Array | ArrayBuffer): Promise<boolean> {
  const document = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: false });
  return hasPdfOutlines(document);
}

export function createOutlineEntriesForPlans(
  plans: readonly { sourceId: string }[],
  pageRefs: readonly PDFRef[],
  options: {
    titles?: Readonly<Record<string, string>>;
    fallbackNames?: Readonly<Record<string, string>>;
  } = {},
): PdfOutlineEntry[] {
  const seen = new Set<string>();
  const entries: PdfOutlineEntry[] = [];
  plans.forEach((plan, index) => {
    if (seen.has(plan.sourceId)) return;
    const pageRef = pageRefs[index];
    if (!pageRef) return;
    seen.add(plan.sourceId);
    const editedTitle = options.titles?.[plan.sourceId]?.trim();
    const fallbackName = options.fallbackNames?.[plan.sourceId]?.replace(/\.pdf$/iu, "").trim();
    entries.push({ title: editedTitle || fallbackName || plan.sourceId, pageRef });
  });
  return entries;
}

export function createPdfOutlines(
  document: PDFDocument,
  entries: readonly PdfOutlineEntry[],
  options: PdfOutlinesWriteOptions = {},
): void {
  const { context, catalog } = document;
  catalog.delete(PDFName.of("Outlines"));
  if (!entries.length) {
    if (options.openPane === false) catalog.delete(PDFName.of("PageMode"));
    return;
  }

  const outlinesRef = context.nextRef();
  const itemRefs = entries.map(() => context.nextRef());
  entries.forEach((entry, index) => {
    const item = context.obj({
      Title: PDFHexString.fromText(entry.title),
      Parent: outlinesRef,
      Dest: [entry.pageRef, PDFName.of("XYZ"), PDFNull, PDFNull, PDFNull],
    });
    if (index > 0) item.set(PDFName.of("Prev"), itemRefs[index - 1]);
    if (index < entries.length - 1) item.set(PDFName.of("Next"), itemRefs[index + 1]);
    context.assign(itemRefs[index], item);
  });
  const root = context.obj({
    Type: "Outlines",
    First: itemRefs[0],
    Last: itemRefs[itemRefs.length - 1],
    Count: entries.length,
  });
  context.assign(outlinesRef, root);
  catalog.set(PDFName.of("Outlines"), outlinesRef);

  if (options.openPane === false) catalog.delete(PDFName.of("PageMode"));
  else catalog.set(PDFName.of("PageMode"), PDFName.of("UseOutlines"));
}
