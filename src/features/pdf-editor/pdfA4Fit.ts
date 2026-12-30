import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
  concatTransformationMatrix,
  decodePDFRawStream,
  degrees,
  drawObject,
  popGraphicsState,
  pushGraphicsState,
  type PDFFont,
  type PDFObject,
  type PDFPage,
} from "pdf-lib";

export const A4_PORTRAIT_WIDTH = 595.28;
export const A4_PORTRAIT_HEIGHT = 841.89;
export const A4_LANDSCAPE_WIDTH = 841.89;
export const A4_LANDSCAPE_HEIGHT = 595.28;
export const A4_SIZE_TOLERANCE = 2;

export type A4LandscapeMode = "keep-landscape" | "fit-portrait";

export interface PdfA4FitOptions {
  enabled?: boolean;
  landscapeMode?: A4LandscapeMode;
}

export interface VisiblePageBox {
  left: number;
  bottom: number;
  right: number;
  top: number;
  width: number;
  height: number;
}

export interface A4FitTransform {
  targetWidth: number;
  targetHeight: number;
  sourceVisualWidth: number;
  sourceVisualHeight: number;
  scale: number;
  offsetX: number;
  offsetY: number;
  boundingBox: { left: number; bottom: number; right: number; top: number };
  matrix: [number, number, number, number, number, number];
}

function normalizeRotation(value: number): 0 | 90 | 180 | 270 {
  const normalized = ((Math.round(value / 90) * 90) % 360 + 360) % 360;
  return normalized === 0 || normalized === 90 || normalized === 180 || normalized === 270 ? normalized : 0;
}

function pageUserUnit(page: PDFPage) {
  const raw = page.node.get(PDFName.of("UserUnit"));
  const resolved = raw ? page.doc.context.lookup(raw) : undefined;
  return resolved instanceof PDFNumber && resolved.asNumber() > 0 ? resolved.asNumber() : 1;
}

export function visiblePageBox(page: PDFPage): VisiblePageBox {
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  const mediaLeft = Math.min(media.x, media.x + media.width);
  const mediaRight = Math.max(media.x, media.x + media.width);
  const mediaBottom = Math.min(media.y, media.y + media.height);
  const mediaTop = Math.max(media.y, media.y + media.height);
  const cropLeft = Math.min(crop.x, crop.x + crop.width);
  const cropRight = Math.max(crop.x, crop.x + crop.width);
  const cropBottom = Math.min(crop.y, crop.y + crop.height);
  const cropTop = Math.max(crop.y, crop.y + crop.height);
  const left = Math.max(mediaLeft, cropLeft);
  const right = Math.min(mediaRight, cropRight);
  const bottom = Math.max(mediaBottom, cropBottom);
  const top = Math.min(mediaTop, cropTop);
  if (right > left && top > bottom) return { left, bottom, right, top, width: right - left, height: top - bottom };
  const width = mediaRight - mediaLeft;
  const height = mediaTop - mediaBottom;
  return { left: mediaLeft, bottom: mediaBottom, right: mediaRight, top: mediaTop, width, height };
}

export function isStandardA4Size(width: number, height: number): boolean {
  const near = (left: number, right: number) => Math.abs(left - right) <= A4_SIZE_TOLERANCE;
  return (near(width, A4_PORTRAIT_WIDTH) && near(height, A4_PORTRAIT_HEIGHT))
    || (near(width, A4_LANDSCAPE_WIDTH) && near(height, A4_LANDSCAPE_HEIGHT));
}

export function isStandardA4Page(page: PDFPage): boolean {
  const box = visiblePageBox(page);
  const unit = pageUserUnit(page);
  return isStandardA4Size(box.width * unit, box.height * unit);
}

function viewportTransform(box: VisiblePageBox, rotation: 0 | 90 | 180 | 270, unit: number): [number, number, number, number, number, number] {
  const negativeX = -box.left * unit || 0;
  const negativeY = -box.bottom * unit || 0;
  if (rotation === 90) return [0, unit, unit, 0, negativeY, negativeX];
  if (rotation === 180) return [-unit, 0, 0, unit, box.right * unit, negativeY];
  if (rotation === 270) return [0, -unit, -unit, 0, box.top * unit, box.right * unit];
  return [unit, 0, 0, -unit, negativeX, box.top * unit];
}

export function computeA4FitTransform(
  page: PDFPage,
  pageRotationDelta: number,
  landscapeMode: A4LandscapeMode,
): A4FitTransform {
  const box = visiblePageBox(page);
  const unit = pageUserUnit(page);
  const rotation = normalizeRotation(normalizeRotation(page.getRotation().angle) + pageRotationDelta);
  const swapped = rotation === 90 || rotation === 270;
  const sourceVisualWidth = (swapped ? box.height : box.width) * unit;
  const sourceVisualHeight = (swapped ? box.width : box.height) * unit;
  const landscape = sourceVisualWidth > sourceVisualHeight;
  let targetWidth = A4_PORTRAIT_WIDTH;
  let targetHeight = A4_PORTRAIT_HEIGHT;
  if (landscape) {
    if (landscapeMode === "fit-portrait") {
      targetWidth = A4_PORTRAIT_WIDTH;
      targetHeight = A4_PORTRAIT_HEIGHT;
    } else {
      targetWidth = A4_LANDSCAPE_WIDTH;
      targetHeight = A4_LANDSCAPE_HEIGHT;
    }
  }
  const scale = Math.min(targetWidth / sourceVisualWidth, targetHeight / sourceVisualHeight);
  const offsetX = (targetWidth - sourceVisualWidth * scale) / 2;
  const offsetY = (targetHeight - sourceVisualHeight * scale) / 2;
  const [a, b, c, d, e, f] = viewportTransform(box, rotation, unit);
  return {
    targetWidth,
    targetHeight,
    sourceVisualWidth,
    sourceVisualHeight,
    scale,
    offsetX,
    offsetY,
    boundingBox: { left: box.left, bottom: box.bottom, right: box.right, top: box.top },
    matrix: [
      scale * a,
      -scale * b,
      scale * c,
      -scale * d,
      scale * e + offsetX,
      targetHeight - offsetY - scale * f,
    ],
  };
}

const ANNOT_FLAG_HIDDEN = 2;
const ANNOT_FLAG_NO_VIEW = 32;
const preparedDocumentCache = new WeakMap<PDFDocument, Promise<PDFDocument>>();

function lookupObject(document: PDFDocument, value: PDFObject | undefined): PDFObject | undefined {
  return value ? document.context.lookup(value) : undefined;
}

function numericArray(document: PDFDocument, value: PDFObject | undefined, size: number): number[] | undefined {
  const array = lookupObject(document, value);
  if (!(array instanceof PDFArray) || array.size() !== size) return undefined;
  const numbers = array.asArray().map((entry) => lookupObject(document, entry));
  if (numbers.some((entry) => !(entry instanceof PDFNumber) || !Number.isFinite(entry.asNumber()))) return undefined;
  return numbers.map((entry) => (entry as PDFNumber).asNumber());
}

function normalizedRectangle(values: readonly number[]): readonly [number, number, number, number] | undefined {
  if (values.length !== 4) return undefined;
  const x0 = Math.min(values[0], values[2]);
  const y0 = Math.min(values[1], values[3]);
  const x1 = Math.max(values[0], values[2]);
  const y1 = Math.max(values[1], values[3]);
  return x1 > x0 && y1 > y0 ? [x0, y0, x1, y1] : undefined;
}

function transformedBounds(
  bbox: readonly [number, number, number, number],
  matrix: readonly number[],
): readonly [number, number, number, number] | undefined {
  const points = [
    [bbox[0], bbox[1]],
    [bbox[0], bbox[3]],
    [bbox[2], bbox[1]],
    [bbox[2], bbox[3]],
  ].map(([x, y]) => [
    matrix[0] * x + matrix[2] * y + matrix[4],
    matrix[1] * x + matrix[3] * y + matrix[5],
  ]);
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const bounds = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as const;
  return bounds.every(Number.isFinite) && bounds[2] > bounds[0] && bounds[3] > bounds[1] ? bounds : undefined;
}

function inheritedValue(document: PDFDocument, dictionary: PDFDict, fieldName: string): PDFObject | undefined {
  const seen = new Set<PDFDict>();
  let current: PDFObject | undefined = dictionary;
  while (current instanceof PDFDict && !seen.has(current)) {
    seen.add(current);
    const raw = current.get(PDFName.of(fieldName));
    if (raw) return lookupObject(document, raw);
    current = lookupObject(document, current.get(PDFName.of("Parent")));
  }
  return undefined;
}

function selectedNormalAppearance(
  document: PDFDocument,
  annotation: PDFDict,
): { reference: PDFRef; stream: PDFStream } | undefined {
  const appearance = lookupObject(document, annotation.get(PDFName.of("AP")));
  if (!(appearance instanceof PDFDict)) return undefined;
  let selectedRaw = appearance.get(PDFName.of("N"));
  let selected = lookupObject(document, selectedRaw);
  if (selected instanceof PDFDict && !(selected instanceof PDFStream)) {
    const state = inheritedValue(document, annotation, "AS") ?? inheritedValue(document, annotation, "V");
    if (!(state instanceof PDFName)) return undefined;
    selectedRaw = selected.get(state);
    selected = lookupObject(document, selectedRaw);
  }
  if (!(selected instanceof PDFStream)) return undefined;
  if (!selected.dict.has(PDFName.of("Subtype"))) {
    selected.dict.set(PDFName.of("Subtype"), PDFName.of("Form"));
  }
  const reference = selectedRaw instanceof PDFRef
    ? selectedRaw
    : (document.context.getObjectRef(selected) ?? document.context.register(selected));
  return { reference, stream: selected };
}

function appearanceTransform(
  document: PDFDocument,
  annotation: PDFDict,
  stream: PDFStream,
): readonly [number, number, number, number, number, number] | undefined {
  const rect = normalizedRectangle(numericArray(document, annotation.get(PDFName.of("Rect")), 4) ?? []);
  const bbox = normalizedRectangle(numericArray(document, stream.dict.get(PDFName.of("BBox")), 4) ?? []);
  const matrix = stream.dict.has(PDFName.of("Matrix"))
    ? numericArray(document, stream.dict.get(PDFName.of("Matrix")), 6)
    : [1, 0, 0, 1, 0, 0];
  if (!rect || !bbox || !matrix) return undefined;
  const determinant = matrix[0] * matrix[3] - matrix[1] * matrix[2];
  if (!Number.isFinite(determinant) || determinant === 0) return undefined;
  const bounds = transformedBounds(bbox, matrix);
  if (!bounds) return undefined;
  const xScale = (rect[2] - rect[0]) / (bounds[2] - bounds[0]);
  const yScale = (rect[3] - rect[1]) / (bounds[3] - bounds[1]);
  const transform = [
    xScale,
    0,
    0,
    yScale,
    rect[0] - bounds[0] * xScale,
    rect[1] - bounds[1] * yScale,
  ] as const;
  return transform.every(Number.isFinite) ? transform : undefined;
}

function propagateAcroFormDefaultFonts(document: PDFDocument, acroForm: PDFDict) {
  const dr = lookupObject(document, acroForm.get(PDFName.of("DR")));
  const drFonts = dr instanceof PDFDict ? lookupObject(document, dr.get(PDFName.of("Font"))) : undefined;
  if (!(drFonts instanceof PDFDict) || drFonts.entries().length === 0) return;

  const mergeIntoStream = (stream: PDFStream) => {
    const rawResources = lookupObject(document, stream.dict.get(PDFName.of("Resources")));
    let resourcesDict: PDFDict;
    if (rawResources instanceof PDFDict) {
      resourcesDict = rawResources;
    } else {
      resourcesDict = document.context.obj({});
      stream.dict.set(PDFName.of("Resources"), resourcesDict);
    }
    const rawFonts = lookupObject(document, resourcesDict.get(PDFName.of("Font")));
    let fontsDict: PDFDict;
    if (rawFonts instanceof PDFDict) {
      fontsDict = rawFonts;
    } else {
      fontsDict = document.context.obj({});
      resourcesDict.set(PDFName.of("Font"), fontsDict);
    }
    for (const [fontKey, fontValue] of drFonts.entries()) {
      if (!fontsDict.has(fontKey)) fontsDict.set(fontKey, fontValue);
    }
  };

  for (const page of document.getPages()) {
    const annots = lookupObject(document, page.node.get(PDFName.of("Annots")));
    if (!(annots instanceof PDFArray)) continue;
    for (const rawAnnot of annots.asArray()) {
      const annot = lookupObject(document, rawAnnot);
      if (!(annot instanceof PDFDict)) continue;
      const ap = lookupObject(document, annot.get(PDFName.of("AP")));
      if (!(ap instanceof PDFDict)) continue;
      const normal = lookupObject(document, ap.get(PDFName.of("N")));
      if (normal instanceof PDFStream) {
        mergeIntoStream(normal);
      } else if (normal instanceof PDFDict) {
        for (const [, subEntry] of normal.entries()) {
          const resolved = lookupObject(document, subEntry);
          if (resolved instanceof PDFStream) mergeIntoStream(resolved);
        }
      }
    }
  }
}

function collectInMemoryDirtyFields(source: PDFDocument): Set<string> {
  const dirty = new Set<string>();
  const cachedForm = (source as unknown as {
    formCache?: {
      getValue?: () => { getFields(): Array<{ getName(): string; isDirty(): boolean }> } | undefined;
    };
  }).formCache?.getValue?.();
  if (!cachedForm) return dirty;
  for (const field of cachedForm.getFields()) {
    if (field.isDirty()) dirty.add(field.getName());
  }
  return dirty;
}

const NON_EMPTY_TEXT_SHOW_PATTERN =
  /(?:\((?:[^)\\]+|\\.)(?:[^)\\]*|\\.)*\)|<[0-9A-Fa-f\s]*[0-9A-Fa-f][0-9A-Fa-f\s]*>)\s*Tj\b|\[[^\]]*(?:\((?:[^)\\]+|\\.)(?:[^)\\]*|\\.)*\)|<[0-9A-Fa-f\s]*[0-9A-Fa-f][0-9A-Fa-f\s]*>)[^\]]*\]\s*TJ\b/;

function decodeStreamLatin1(stream: PDFStream): string {
  try {
    const bytes = stream instanceof PDFRawStream
      ? decodePDFRawStream(stream).decode()
      : stream.getContents();
    let out = "";
    for (let index = 0; index < bytes.length; index += 1) {
      out += String.fromCharCode(bytes[index]);
    }
    return out;
  } catch {
    return "";
  }
}

function fieldHasUnrenderedTextValue(document: PDFDocument, fieldDict: PDFDict): boolean {
  const rawValue = inheritedValue(document, fieldDict, "V");
  let textValue = "";
  if (rawValue instanceof PDFString || rawValue instanceof PDFHexString) {
    textValue = rawValue.decodeText();
  } else if (rawValue instanceof PDFArray && rawValue.size() > 0) {
    const first = lookupObject(document, rawValue.get(0));
    if (first instanceof PDFString || first instanceof PDFHexString) textValue = first.decodeText();
  }
  if (!textValue.trim()) return false;

  const kids = lookupObject(document, fieldDict.get(PDFName.of("Kids")));
  const widgets = kids instanceof PDFArray
    ? kids.asArray().map((entry) => lookupObject(document, entry)).filter((entry): entry is PDFDict => entry instanceof PDFDict)
    : [fieldDict];

  for (const widget of widgets) {
    const ap = lookupObject(document, widget.get(PDFName.of("AP")));
    const normal = ap instanceof PDFDict ? lookupObject(document, ap.get(PDFName.of("N"))) : undefined;
    if (!(normal instanceof PDFStream)) return true;
    const content = decodeStreamLatin1(normal);
    if (!NON_EMPTY_TEXT_SHOW_PATTERN.test(content)) return true;
  }
  return false;
}

function hasBakeableContent(source: PDFDocument): boolean {
  if (lookupObject(source, source.catalog.get(PDFName.of("AcroForm"))) instanceof PDFDict) return true;
  for (const page of source.getPages()) {
    const annots = lookupObject(source, page.node.get(PDFName.of("Annots")));
    if (annots instanceof PDFArray && annots.size() > 0) return true;
  }
  return false;
}

async function bakeDocumentAppearances(document: PDFDocument, dirtyFieldNames: ReadonlySet<string>): Promise<void> {
  const acroForm = lookupObject(document, document.catalog.get(PDFName.of("AcroForm")));
  if (acroForm instanceof PDFDict) {
    propagateAcroFormDefaultFonts(document, acroForm);
    const needAppearances = lookupObject(document, acroForm.get(PDFName.of("NeedAppearances"))) === PDFBool.True;
    try {
      const form = document.getForm();
      for (const field of form.getFields()) {
        const fieldDict = (field as unknown as { acroField?: { dict?: PDFDict } }).acroField?.dict;
        if (
          needAppearances
          || dirtyFieldNames.has(field.getName())
          || (fieldDict instanceof PDFDict && fieldHasUnrenderedTextValue(document, fieldDict))
        ) {
          form.markFieldAsDirty(field.ref);
        }
      }
      try {
        form.updateFieldAppearances();
      } catch {
        const defaultFont = (form as unknown as { getDefaultFont?: () => PDFFont }).getDefaultFont?.();
        if (defaultFont) {
          for (const field of form.getFields()) {
            try {
              const internalField = field as unknown as {
                needsAppearancesUpdate?: () => boolean;
                defaultUpdateAppearances?: (font: PDFFont) => void;
              };
              if (internalField.needsAppearancesUpdate?.()) {
                internalField.defaultUpdateAppearances?.(defaultFont);
              }
            } catch {
              // Non-WinAnsi text without an embedded custom font retains its pre-existing appearance stream.
            }
          }
        }
      }
      try {
        form.flatten({ updateFieldAppearances: false });
      } catch {
        // Any remaining widget annotations are composited directly in the annotation pass below.
      }
    } catch {
      // Malformed AcroForm structures fall through to direct annotation appearance baking.
    }
  }

  for (const page of document.getPages()) {
    const annots = lookupObject(document, page.node.get(PDFName.of("Annots")));
    if (!(annots instanceof PDFArray)) continue;
    for (const rawAnnot of annots.asArray()) {
      const annot = lookupObject(document, rawAnnot);
      if (!(annot instanceof PDFDict)) continue;
      const subtype = lookupObject(document, annot.get(PDFName.of("Subtype")))?.toString();
      if (subtype === "/Link" || subtype === "/Popup") continue;
      const flagsObj = lookupObject(document, annot.get(PDFName.of("F")));
      const flags = flagsObj instanceof PDFNumber && Number.isFinite(flagsObj.asNumber()) ? flagsObj.asNumber() : 0;
      if ((flags & (ANNOT_FLAG_HIDDEN | ANNOT_FLAG_NO_VIEW)) !== 0) continue;
      const appearance = selectedNormalAppearance(document, annot);
      if (!appearance) continue;
      const transform = appearanceTransform(document, annot, appearance.stream);
      if (!transform) continue;
      const xObject = page.node.newXObject("FlatAnnot", appearance.reference);
      page.pushOperators(
        pushGraphicsState(),
        concatTransformationMatrix(...transform),
        drawObject(xObject),
        popGraphicsState(),
      );
    }
    page.node.delete(PDFName.of("Annots"));
  }

  await document.flush();
}

function getPreparedDocument(source: PDFDocument): Promise<PDFDocument> {
  const cached = preparedDocumentCache.get(source);
  if (cached) return cached;
  const dirtyFieldNames = collectInMemoryDirtyFields(source);
  const promise = (async () => {
    const bytes = await source.save({ updateFieldAppearances: false, addDefaultPage: false });
    const cloned = await PDFDocument.load(bytes, { updateMetadata: false });
    await bakeDocumentAppearances(cloned, dirtyFieldNames);
    return cloned;
  })().catch((error) => {
    preparedDocumentCache.delete(source);
    throw error;
  });
  preparedDocumentCache.set(source, promise);
  return promise;
}

async function prepareSourcePageForEmbedding(sourcePage: PDFPage): Promise<PDFPage> {
  const source = sourcePage.doc;
  const sourcePages = source.getPages();
  let pageIndex = sourcePages.indexOf(sourcePage);
  if (pageIndex < 0) pageIndex = sourcePages.findIndex((candidate) => candidate.ref === sourcePage.ref);
  if (pageIndex < 0 || !hasBakeableContent(source)) return sourcePage;
  const preparedDoc = await getPreparedDocument(source);
  return preparedDoc.getPages()[pageIndex] ?? sourcePage;
}

export async function addA4FittedPage(
  output: PDFDocument,
  sourcePage: PDFPage,
  pageRotationDelta: number,
  landscapeMode: A4LandscapeMode,
): Promise<PDFPage> {
  const fit = computeA4FitTransform(sourcePage, pageRotationDelta, landscapeMode);
  const preparedPage = await prepareSourcePageForEmbedding(sourcePage);
  if (!preparedPage.node.normalizedEntries().Contents) {
    return output.addPage([fit.targetWidth, fit.targetHeight]);
  }
  const embedded = await output.embedPage(preparedPage, fit.boundingBox, fit.matrix);
  const page = output.addPage([fit.targetWidth, fit.targetHeight]);
  page.drawPage(embedded, { x: 0, y: 0, width: embedded.width, height: embedded.height });
  return page;
}

export async function copyOrFitPage(
  output: PDFDocument,
  source: PDFDocument,
  plan: { sourceId: string; pageIndex: number; rotation: number },
  options?: PdfA4FitOptions,
): Promise<PDFPage> {
  const sourcePage = source.getPages()[plan.pageIndex];
  if (!sourcePage) throw new Error("SOURCE_PAGE_NOT_FOUND");
  if (options?.enabled && !isStandardA4Page(sourcePage)) {
    return addA4FittedPage(output, sourcePage, plan.rotation, options.landscapeMode ?? "keep-landscape");
  }
  const [copied] = await output.copyPages(source, [plan.pageIndex]);
  copied.setRotation(degrees(normalizeRotation(copied.getRotation().angle + plan.rotation)));
  output.addPage(copied);
  return copied;
}
