import {
  PDFArray,
  PDFBool,
  PDFButton,
  PDFCheckBox,
  PDFDict,
  PDFDocument,
  PDFDropdown,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFOptionList,
  PDFRadioGroup,
  PDFRawStream,
  PDFRef,
  PDFSignature,
  PDFStream,
  PDFString,
  PDFTextField,
  StandardFonts,
  concatTransformationMatrix,
  decodePDFRawStream,
  degrees,
  drawObject,
  popGraphicsState,
  pushGraphicsState,
  type PDFField,
  type PDFFont,
  type PDFForm,
  type PDFObject,
  type PDFPage,
} from "pdf-lib";
import { embedCustomPdfFont, getPdfFontCharacterSet } from "../../utils/pdfFontEmbed.ts";
import { QR_LABEL_FONT_PATH } from "../qr-studio/qrBulk.ts";

export const A4_PORTRAIT_WIDTH = 595.28;
export const A4_PORTRAIT_HEIGHT = 841.89;
export const A4_LANDSCAPE_WIDTH = 841.89;
export const A4_LANDSCAPE_HEIGHT = 595.28;
export const A4_SIZE_TOLERANCE = 2;

export type A4LandscapeMode = "keep-landscape" | "fit-portrait";
export type PdfFallbackFontLoader = () => Promise<Uint8Array>;

export interface PdfA4FitOptions {
  enabled?: boolean;
  landscapeMode?: A4LandscapeMode;
  loadFallbackFont?: PdfFallbackFontLoader;
}

function formatAppearanceErrorMessage(pages: readonly number[], language: "ko" | "en"): string {
  const label = pages.join(", ");
  if (language === "en") {
    return `Stopped A4 fitting to prevent losing text in form fields whose appearance could not be rendered (page ${label})`;
  }
  return `A4 맞춤 중 일부 양식 필드의 글자 외형을 그릴 수 없어 값 손실 방지를 위해 중단했습니다 (${label}쪽)`;
}

export class PdfA4FitAppearanceError extends Error {
  readonly code = "PDF_A4_FIT_APPEARANCE_FAILED";
  readonly pages: readonly number[];

  constructor(pages: readonly number[], options?: { cause?: unknown; language?: "ko" | "en" }) {
    const normalized = [...new Set(pages)]
      .filter((page) => Number.isInteger(page) && page > 0)
      .sort((left, right) => left - right);
    const effectivePages = normalized.length > 0 ? normalized : [1];
    super(
      formatAppearanceErrorMessage(effectivePages, options?.language ?? "ko"),
      options?.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = "PdfA4FitAppearanceError";
    this.pages = effectivePages;
  }

  formatMessage(language: "ko" | "en"): string {
    return formatAppearanceErrorMessage(this.pages, language);
  }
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
const fontCharacterSetCache = new WeakMap<Uint8Array, Set<number>>();
const preparedDocumentCache = new WeakMap<
  PDFDocument,
  Map<PdfFallbackFontLoader, Promise<PreparedDocumentState>>
>();
let cachedFallbackFontPromise: Promise<Uint8Array> | undefined;

function defaultLoadFallbackFont(): Promise<Uint8Array> {
  if (cachedFallbackFontPromise) return cachedFallbackFontPromise;
  cachedFallbackFontPromise = (async () => {
    if (
      typeof self !== "undefined"
      && typeof self.location?.origin === "string"
      && self.location.origin !== "null"
    ) {
      const baseUrl = import.meta.env ? import.meta.env.BASE_URL : "/";
      const response = await fetch(new URL(`${baseUrl}${QR_LABEL_FONT_PATH}`, self.location.origin));
      if (!response.ok) {
        throw new Error(`CJK_FONT_LOAD_HTTP_${response.status}`);
      }
      return new Uint8Array(await response.arrayBuffer());
    }
    const fsModuleName = "node:fs/promises";
    const { readFile } = await import(/* @vite-ignore */ fsModuleName) as {
      readFile: (path: URL) => Promise<Uint8Array>;
    };
    // Avoid literal new URL(..., import.meta.url) so Vite does not glob public/ into dist/assets/.
    const relativeFontPath = `../../../public/${QR_LABEL_FONT_PATH}`;
    const moduleUrl = import.meta.url;
    const bytes = await readFile(new URL(relativeFontPath, moduleUrl));
    return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  })().catch((error) => {
    cachedFallbackFontPromise = undefined;
    throw error;
  });
  return cachedFallbackFontPromise;
}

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

function isHiddenOrNoView(document: PDFDocument, annotation: PDFDict): boolean {
  const flagsObj = inheritedValue(document, annotation, "F");
  const flags = flagsObj instanceof PDFNumber && Number.isFinite(flagsObj.asNumber())
    ? flagsObj.asNumber()
    : 0;
  return (flags & (ANNOT_FLAG_HIDDEN | ANNOT_FLAG_NO_VIEW)) !== 0;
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
    const stateEntry = state instanceof PDFName ? selected.get(state) : undefined;
    selectedRaw = stateEntry ?? selected.get(PDFName.of("Off"));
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

function propagatePageAcroFormDefaultFonts(
  document: PDFDocument,
  acroForm: PDFDict,
  pageAnnotations: readonly PDFDict[],
) {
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

  for (const annot of pageAnnotations) {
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
    // pdf-lib's in-memory PDFContentStream stores Flate-compressed bytes in getContents().
    const unencodedStream = stream as { getUnencodedContents?: () => Uint8Array };
    let bytes: Uint8Array;
    if (stream instanceof PDFRawStream) {
      bytes = decodePDFRawStream(stream).decode();
    } else if (typeof unencodedStream.getUnencodedContents === "function") {
      bytes = unencodedStream.getUnencodedContents();
    } else {
      bytes = stream.getContents();
    }
    let out = "";
    for (let index = 0; index < bytes.length; index += 1) {
      out += String.fromCharCode(bytes[index]);
    }
    return out;
  } catch {
    return "";
  }
}

interface ChoiceOptionEntry {
  exportValue: string;
  displayName: string;
}

interface ChoiceFieldResolution {
  options: ChoiceOptionEntry[];
  resolvedSelected: string[];
}

interface PreparedDocumentState {
  document: PDFDocument;
  acroForm: PDFDict | undefined;
  dirtyFieldNames: ReadonlySet<string>;
  needAppearances: boolean;
  form: PDFForm | undefined;
  fields: PDFField[];
  fontLoader: PdfFallbackFontLoader;
  bakedPages: Set<number>;
  bakingPages: Map<number, Promise<void>>;
  bakeQueue: Promise<void>;
  choiceResolutions: Map<PDFField, ChoiceFieldResolution>;
  updatedFields: Set<PDFField>;
  defaultFont: PDFFont | undefined;
  defaultCharSet: Set<number> | undefined;
  fontBytesPromise: Promise<Uint8Array> | undefined;
  cjkFontPromise: Promise<PDFFont> | undefined;
}

function getCachedFontCharSet(fontBytes: Uint8Array): Set<number> {
  let cached = fontCharacterSetCache.get(fontBytes);
  if (!cached) {
    cached = new Set(getPdfFontCharacterSet(fontBytes));
    fontCharacterSetCache.set(fontBytes, cached);
  }
  return cached;
}

function fontSupportsText(charSet: ReadonlySet<number>, text: string): boolean {
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp === undefined || cp === 0x09 || cp === 0x0a || cp === 0x0d) continue;
    if (!charSet.has(cp)) return false;
  }
  return true;
}

function parseChoiceOptions(document: PDFDocument, rawOpt: PDFObject | undefined): ChoiceOptionEntry[] {
  if (rawOpt instanceof PDFString || rawOpt instanceof PDFHexString) {
    const text = rawOpt.decodeText();
    return [{ exportValue: text, displayName: text }];
  }
  if (!(rawOpt instanceof PDFArray)) return [];
  const options: ChoiceOptionEntry[] = [];
  for (let index = 0; index < rawOpt.size(); index += 1) {
    const item = lookupObject(document, rawOpt.get(index));
    if (item instanceof PDFString || item instanceof PDFHexString) {
      const text = item.decodeText();
      options.push({ exportValue: text, displayName: text });
    } else if (item instanceof PDFArray && item.size() >= 1) {
      const first = lookupObject(document, item.get(0));
      const second = item.size() >= 2 ? lookupObject(document, item.get(1)) : undefined;
      if (first instanceof PDFString || first instanceof PDFHexString) {
        const exportValue = first.decodeText();
        const displayName = second instanceof PDFString || second instanceof PDFHexString
          ? second.decodeText()
          : exportValue;
        options.push({ exportValue, displayName });
      }
    }
  }
  return options;
}

function extractChoiceRawValues(document: PDFDocument, rawValue: PDFObject | undefined): string[] {
  if (rawValue instanceof PDFString || rawValue instanceof PDFHexString) {
    return [rawValue.decodeText()];
  }
  if (rawValue instanceof PDFArray) {
    const values: string[] = [];
    for (let index = 0; index < rawValue.size(); index += 1) {
      const entry = lookupObject(document, rawValue.get(index));
      if (entry instanceof PDFString || entry instanceof PDFHexString) {
        values.push(entry.decodeText());
      }
    }
    return values;
  }
  return [];
}

function extractChoiceIndices(
  document: PDFDocument,
  rawIndices: PDFObject | undefined,
  optionCount: number,
): number[] {
  if (!(rawIndices instanceof PDFArray)) return [];
  const indices: number[] = [];
  for (let index = 0; index < rawIndices.size(); index += 1) {
    const entry = lookupObject(document, rawIndices.get(index));
    if (entry instanceof PDFNumber) {
      const value = entry.asNumber();
      if (Number.isInteger(value) && value >= 0 && value < optionCount) {
        indices.push(value);
      }
    }
  }
  return indices;
}

function resolveChoiceSelection(
  options: readonly ChoiceOptionEntry[],
  rawValues: readonly string[],
  indices: readonly number[],
): string[] {
  if (rawValues.length > 0) {
    const indicesMatchValues = indices.length === rawValues.length
      && rawValues.every((rawVal, k) => {
        const option = options[indices[k]];
        return option !== undefined && (rawVal === option.exportValue || rawVal === option.displayName);
      });
    if (indicesMatchValues) {
      return indices.map((idx) => options[idx].displayName);
    }
    return rawValues.map((rawVal) => (
      options.find((option) => option.exportValue === rawVal)?.displayName
      ?? options.find((option) => option.displayName === rawVal)?.displayName
      ?? rawVal
    ));
  }
  if (indices.length > 0) {
    return indices.map((idx) => options[idx].displayName);
  }
  return [];
}

function resolveAndNormalizeChoiceField(
  state: PreparedDocumentState,
  field: PDFDropdown | PDFOptionList,
  widgetDicts: readonly PDFDict[],
): ChoiceFieldResolution {
  const existing = state.choiceResolutions.get(field);
  if (existing) return existing;

  const { document } = state;
  const fieldDict = (field as unknown as { acroField: { dict: PDFDict } }).acroField.dict;
  const options = parseChoiceOptions(document, inheritedValue(document, fieldDict, "Opt"));
  const rawValues = extractChoiceRawValues(document, inheritedValue(document, fieldDict, "V"));
  const indices = extractChoiceIndices(document, inheritedValue(document, fieldDict, "I"), options.length);
  const resolvedSelected = resolveChoiceSelection(options, rawValues, indices);

  let normalizedValue: PDFObject | undefined;
  if (resolvedSelected.length === 1) {
    normalizedValue = PDFHexString.fromText(resolvedSelected[0]);
  } else if (resolvedSelected.length >= 2) {
    normalizedValue = document.context.obj(resolvedSelected.map((value) => PDFHexString.fromText(value)));
  }
  if (normalizedValue) {
    fieldDict.set(PDFName.of("V"), normalizedValue);
    for (const widget of widgetDicts) {
      if (widget !== fieldDict && widget.has(PDFName.of("V"))) {
        widget.set(PDFName.of("V"), normalizedValue);
      }
    }
  }
  if (options.length > 0) {
    fieldDict.set(
      PDFName.of("Opt"),
      document.context.obj(options.map((option) => PDFHexString.fromText(option.displayName))),
    );
  }

  const resolution: ChoiceFieldResolution = { options, resolvedSelected };
  state.choiceResolutions.set(field, resolution);
  return resolution;
}

function collectWidgetButtonCaptions(document: PDFDocument, widgets: readonly PDFDict[]): string[] {
  const captions: string[] = [];
  for (const widget of widgets) {
    const mk = lookupObject(document, widget.get(PDFName.of("MK")));
    if (!(mk instanceof PDFDict)) continue;
    for (const key of ["CA", "AC"] as const) {
      const entry = lookupObject(document, mk.get(PDFName.of(key)));
      if (entry instanceof PDFString || entry instanceof PDFHexString) {
        captions.push(entry.decodeText());
      }
    }
  }
  return captions;
}

function hasNonEmptyTextOrChoiceValue(document: PDFDocument, dictionary: PDFDict): boolean {
  const rawValue = inheritedValue(document, dictionary, "V");
  if (rawValue instanceof PDFString || rawValue instanceof PDFHexString) {
    return rawValue.decodeText().trim().length > 0;
  }
  if (rawValue instanceof PDFArray) {
    for (let index = 0; index < rawValue.size(); index += 1) {
      const entry = lookupObject(document, rawValue.get(index));
      if ((entry instanceof PDFString || entry instanceof PDFHexString) && entry.decodeText().trim().length > 0) {
        return true;
      }
    }
  }
  if (inheritedValue(document, dictionary, "FT")?.toString() === "/Ch") {
    const options = parseChoiceOptions(document, inheritedValue(document, dictionary, "Opt"));
    const indices = extractChoiceIndices(document, inheritedValue(document, dictionary, "I"), options.length);
    if (indices.some((idx) => options[idx].displayName.trim().length > 0)) {
      return true;
    }
  }
  return false;
}

function widgetHasFlattenableNormalAppearance(document: PDFDocument, widget: PDFDict): boolean {
  const appearance = selectedNormalAppearance(document, widget);
  if (!appearance) return false;
  return appearanceTransform(document, widget, appearance.stream) !== undefined;
}

function widgetHasRenderedTextAppearance(document: PDFDocument, widget: PDFDict): boolean {
  const appearance = selectedNormalAppearance(document, widget);
  if (!appearance) return false;
  if (!appearanceTransform(document, widget, appearance.stream)) return false;
  return NON_EMPTY_TEXT_SHOW_PATTERN.test(decodeStreamLatin1(appearance.stream));
}

function widgetHasNormalAppearanceForState(document: PDFDocument, widget: PDFDict): boolean {
  const appearance = lookupObject(document, widget.get(PDFName.of("AP")));
  if (!(appearance instanceof PDFDict)) return false;
  const normal = lookupObject(document, appearance.get(PDFName.of("N")));
  if (normal instanceof PDFStream) return true;
  if (normal instanceof PDFDict) {
    const state = inheritedValue(document, widget, "AS") ?? inheritedValue(document, widget, "V");
    if (state instanceof PDFName && state !== PDFName.of("Off")) {
      if (lookupObject(document, normal.get(state)) instanceof PDFStream) return true;
      const hasExplicitAs = lookupObject(document, widget.get(PDFName.of("AS"))) instanceof PDFName;
      const hasOtherOnKeys = normal.keys().some((key) => key !== PDFName.of("Off"));
      if (hasExplicitAs || !hasOtherOnKeys) return false;
    }
    return lookupObject(document, normal.get(PDFName.of("Off"))) instanceof PDFStream;
  }
  return false;
}

function pageHasAnnotations(document: PDFDocument, page: PDFPage): boolean {
  const annots = lookupObject(document, page.node.get(PDFName.of("Annots")));
  return annots instanceof PDFArray && annots.size() > 0;
}

async function bakePageAppearancesInternal(
  state: PreparedDocumentState,
  pageIndex: number,
): Promise<void> {
  const { document, acroForm, form, fields } = state;
  const page = document.getPages()[pageIndex];
  if (!page) return;

  const pageAnnotList: PDFDict[] = [];
  const pageAnnotSet = new Set<PDFDict>();
  const rawAnnots = lookupObject(document, page.node.get(PDFName.of("Annots")));
  if (rawAnnots instanceof PDFArray) {
    for (const rawAnnot of rawAnnots.asArray()) {
      const annot = lookupObject(document, rawAnnot);
      if (annot instanceof PDFDict) {
        pageAnnotList.push(annot);
        pageAnnotSet.add(annot);
      }
    }
  }
  if (pageAnnotList.length === 0) {
    page.node.delete(PDFName.of("Annots"));
    return;
  }

  if (acroForm) {
    propagatePageAcroFormDefaultFonts(document, acroForm, pageAnnotList);
  }

  if (form && fields.length > 0) {
    const getDefaultFont = (): PDFFont => {
      if (!state.defaultFont) {
        const internalForm = form as unknown as { getDefaultFont?: () => PDFFont };
        state.defaultFont = internalForm.getDefaultFont
          ? internalForm.getDefaultFont()
          : document.embedStandardFont(StandardFonts.Helvetica);
      }
      return state.defaultFont;
    };

    const getDefaultCharSet = (): Set<number> => {
      if (!state.defaultCharSet) {
        state.defaultCharSet = new Set(getDefaultFont().getCharacterSet());
      }
      return state.defaultCharSet;
    };

    const getFallbackFontBytes = (): Promise<Uint8Array> => {
      if (!state.fontBytesPromise) {
        state.fontBytesPromise = (async () => {
          const loaded = await state.fontLoader();
          return loaded instanceof Uint8Array ? loaded : new Uint8Array(loaded);
        })().catch((error) => {
          state.fontBytesPromise = undefined;
          throw error;
        });
      }
      return state.fontBytesPromise;
    };

    const getCjkFont = (): Promise<PDFFont> => {
      if (!state.cjkFontPromise) {
        state.cjkFontPromise = (async () => {
          const fontBytes = await getFallbackFontBytes();
          return embedCustomPdfFont(document, fontBytes, { subset: true });
        })().catch((error) => {
          state.cjkFontPromise = undefined;
          throw error;
        });
      }
      return state.cjkFontPromise;
    };

    for (const field of fields) {
      if (field instanceof PDFSignature) continue;
      const internalField = field as unknown as {
        acroField?: {
          getWidgets?: () => Array<{ dict: PDFDict }>;
        };
        defaultUpdateAppearances?: (font: PDFFont) => void;
      };
      const widgetDicts = internalField.acroField?.getWidgets?.().map((widget) => widget.dict) ?? [];
      const pageWidgets = widgetDicts.filter((widget) => pageAnnotSet.has(widget));
      if (pageWidgets.length === 0) continue;
      const pageVisibleWidgets = pageWidgets.filter((widget) => !isHiddenOrNoView(document, widget));
      if (pageVisibleWidgets.length === 0) continue;

      const choiceResolution = (field instanceof PDFDropdown || field instanceof PDFOptionList)
        ? resolveAndNormalizeChoiceField(state, field, widgetDicts)
        : undefined;

      if (state.updatedFields.has(field)) continue;

      const hasUnrenderedVisibleText = pageVisibleWidgets.some(
        (widget) => hasNonEmptyTextOrChoiceValue(document, widget) && !widgetHasRenderedTextAppearance(document, widget),
      );
      const missingVisibleAppearance = pageVisibleWidgets.some(
        (widget) => (field instanceof PDFButton
          ? !widgetHasFlattenableNormalAppearance(document, widget)
          : !widgetHasNormalAppearanceForState(document, widget)),
      );
      if (
        !state.needAppearances
        && !state.dirtyFieldNames.has(field.getName())
        && !hasUnrenderedVisibleText
        && !missingVisibleAppearance
      ) {
        continue;
      }

      if (field instanceof PDFCheckBox || field instanceof PDFRadioGroup) {
        form.markFieldAsDirty(field.ref);
        try {
          internalField.defaultUpdateAppearances?.(getDefaultFont());
          state.updatedFields.add(field);
        } catch (error) {
          throw new PdfA4FitAppearanceError([pageIndex + 1], { cause: error });
        }
        continue;
      }

      let textsToRender: string[];
      if (field instanceof PDFTextField) {
        try {
          textsToRender = [field.getText() ?? ""];
        } catch (error) {
          throw new PdfA4FitAppearanceError([pageIndex + 1], { cause: error });
        }
      } else if (field instanceof PDFDropdown) {
        textsToRender = [choiceResolution?.resolvedSelected[0] ?? ""];
      } else if (field instanceof PDFOptionList) {
        textsToRender = [
          ...(choiceResolution?.options.map((option) => option.displayName) ?? []),
          ...(choiceResolution?.resolvedSelected ?? []),
        ];
      } else if (field instanceof PDFButton) {
        if (
          !state.dirtyFieldNames.has(field.getName())
          && pageVisibleWidgets.every((widget) => widgetHasFlattenableNormalAppearance(document, widget))
        ) {
          continue;
        }
        textsToRender = collectWidgetButtonCaptions(document, pageVisibleWidgets);
      } else {
        textsToRender = collectWidgetButtonCaptions(document, pageVisibleWidgets);
      }

      const defaultCharSet = getDefaultCharSet();
      if (textsToRender.every((text) => fontSupportsText(defaultCharSet, text))) {
        form.markFieldAsDirty(field.ref);
        try {
          internalField.defaultUpdateAppearances?.(getDefaultFont());
          state.updatedFields.add(field);
        } catch (error) {
          throw new PdfA4FitAppearanceError([pageIndex + 1], { cause: error });
        }
        continue;
      }

      let cjkCharSet: Set<number>;
      try {
        const fontBytes = await getFallbackFontBytes();
        cjkCharSet = getCachedFontCharSet(fontBytes);
      } catch (error) {
        throw new PdfA4FitAppearanceError([pageIndex + 1], { cause: error });
      }

      if (textsToRender.every((text) => fontSupportsText(cjkCharSet, text))) {
        try {
          const cjkFont = await getCjkFont();
          form.markFieldAsDirty(field.ref);
          internalField.defaultUpdateAppearances?.(cjkFont);
          state.updatedFields.add(field);
        } catch (error) {
          throw new PdfA4FitAppearanceError([pageIndex + 1], { cause: error });
        }
        continue;
      }

      const canPreserveExistingAppearance = !state.dirtyFieldNames.has(field.getName())
        && pageVisibleWidgets.every((widget) => widgetHasRenderedTextAppearance(document, widget));
      if (canPreserveExistingAppearance) {
        continue;
      }
      throw new PdfA4FitAppearanceError([pageIndex + 1]);
    }
  }

  for (const annot of pageAnnotList) {
    const subtype = lookupObject(document, annot.get(PDFName.of("Subtype")))?.toString();
    if (subtype !== "/Widget") continue;
    if (isHiddenOrNoView(document, annot)) continue;
    const fieldType = inheritedValue(document, annot, "FT")?.toString();
    if (fieldType !== "/Tx" && fieldType !== "/Ch") continue;
    if (!hasNonEmptyTextOrChoiceValue(document, annot)) continue;
    if (!widgetHasRenderedTextAppearance(document, annot)) {
      throw new PdfA4FitAppearanceError([pageIndex + 1]);
    }
  }

  for (const annot of pageAnnotList) {
    const subtype = lookupObject(document, annot.get(PDFName.of("Subtype")))?.toString();
    if (subtype === "/Link" || subtype === "/Popup") continue;
    if (isHiddenOrNoView(document, annot)) continue;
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

  await document.flush();
}

function bakePageAppearances(state: PreparedDocumentState, pageIndex: number): Promise<void> {
  if (state.bakedPages.has(pageIndex)) return Promise.resolve();
  const inFlight = state.bakingPages.get(pageIndex);
  if (inFlight) return inFlight;

  const run = async () => {
    if (state.bakedPages.has(pageIndex)) return;
    await bakePageAppearancesInternal(state, pageIndex);
    state.bakedPages.add(pageIndex);
  };
  const queued = state.bakeQueue.then(run, run);
  state.bakeQueue = queued.then(
    () => undefined,
    () => undefined,
  );
  const tracked = queued.finally(() => {
    state.bakingPages.delete(pageIndex);
  });
  state.bakingPages.set(pageIndex, tracked);
  return tracked;
}

function getPreparedDocument(
  source: PDFDocument,
  fontLoader: PdfFallbackFontLoader,
): Promise<PreparedDocumentState> {
  let byLoader = preparedDocumentCache.get(source);
  if (!byLoader) {
    byLoader = new Map();
    preparedDocumentCache.set(source, byLoader);
  }
  const cached = byLoader.get(fontLoader);
  if (cached) return cached;
  const dirtyFieldNames = collectInMemoryDirtyFields(source);
  const promise = (async (): Promise<PreparedDocumentState> => {
    const bytes = await source.save({ updateFieldAppearances: false, addDefaultPage: false });
    const cloned = await PDFDocument.load(bytes, { updateMetadata: false });
    const rawAcroForm = lookupObject(cloned, cloned.catalog.get(PDFName.of("AcroForm")));
    const acroForm = rawAcroForm instanceof PDFDict ? rawAcroForm : undefined;
    const needAppearances = acroForm
      ? lookupObject(cloned, acroForm.get(PDFName.of("NeedAppearances"))) === PDFBool.True
      : false;
    let form: PDFForm | undefined;
    let fields: PDFField[] = [];
    if (acroForm) {
      try {
        form = cloned.getForm();
        fields = form.getFields();
      } catch {
        form = undefined;
        fields = [];
      }
    }
    return {
      document: cloned,
      acroForm,
      dirtyFieldNames,
      needAppearances,
      form,
      fields,
      fontLoader,
      bakedPages: new Set(),
      bakingPages: new Map(),
      bakeQueue: Promise.resolve(),
      choiceResolutions: new Map(),
      updatedFields: new Set(),
      defaultFont: undefined,
      defaultCharSet: undefined,
      fontBytesPromise: undefined,
      cjkFontPromise: undefined,
    };
  })().catch((error) => {
    byLoader.delete(fontLoader);
    throw error;
  });
  byLoader.set(fontLoader, promise);
  return promise;
}

async function prepareSourcePageForEmbedding(
  sourcePage: PDFPage,
  fontLoader: PdfFallbackFontLoader,
): Promise<PDFPage> {
  const source = sourcePage.doc;
  const sourcePages = source.getPages();
  let pageIndex = sourcePages.indexOf(sourcePage);
  if (pageIndex < 0) pageIndex = sourcePages.findIndex((candidate) => candidate.ref === sourcePage.ref);
  if (pageIndex < 0 || !pageHasAnnotations(source, sourcePage)) return sourcePage;
  const state = await getPreparedDocument(source, fontLoader);
  await bakePageAppearances(state, pageIndex);
  return state.document.getPages()[pageIndex] ?? sourcePage;
}

export async function addA4FittedPage(
  output: PDFDocument,
  sourcePage: PDFPage,
  pageRotationDelta: number,
  landscapeMode: A4LandscapeMode,
  options?: Pick<PdfA4FitOptions, "loadFallbackFont">,
): Promise<PDFPage> {
  const fit = computeA4FitTransform(sourcePage, pageRotationDelta, landscapeMode);
  const preparedPage = await prepareSourcePageForEmbedding(
    sourcePage,
    options?.loadFallbackFont ?? defaultLoadFallbackFont,
  );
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
    return addA4FittedPage(output, sourcePage, plan.rotation, options.landscapeMode ?? "keep-landscape", options);
  }
  const [copied] = await output.copyPages(source, [plan.pageIndex]);
  copied.setRotation(degrees(normalizeRotation(copied.getRotation().angle + plan.rotation)));
  output.addPage(copied);
  return copied;
}
