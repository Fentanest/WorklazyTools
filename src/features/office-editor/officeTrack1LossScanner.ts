import JSZip from "jszip";

export type XlsxTrack1LossItemId =
  | "drawings"
  | "comments"
  | "dataValidations"
  | "autoFilter"
  | "pageSetup"
  | "chartsOrPivots"
  | "macros";

export type PptxTrack1LossItemId =
  | "charts"
  | "smartArt"
  | "animationsOrTransitions"
  | "embeddedMediaOrMacros";

export type Track1LossItemId = XlsxTrack1LossItemId | PptxTrack1LossItemId;

const XLSX_ITEM_ORDER: readonly XlsxTrack1LossItemId[] = [
  "drawings",
  "comments",
  "dataValidations",
  "autoFilter",
  "pageSetup",
  "chartsOrPivots",
  "macros",
];

const PPTX_ITEM_ORDER: readonly PptxTrack1LossItemId[] = [
  "charts",
  "smartArt",
  "animationsOrTransitions",
  "embeddedMediaOrMacros",
];

const LOSS_ITEM_LABELS: Record<Track1LossItemId, { ko: string; en: string }> = {
  drawings: { ko: "그림·도형", en: "images/shapes" },
  comments: { ko: "메모", en: "comments" },
  dataValidations: { ko: "데이터 유효성 검사", en: "data validation" },
  autoFilter: { ko: "자동 필터", en: "auto-filter" },
  pageSetup: { ko: "인쇄 설정", en: "print/page setup" },
  chartsOrPivots: { ko: "차트·피벗 테이블", en: "charts/pivot tables" },
  macros: { ko: "매크로", en: "macros" },
  charts: { ko: "복합 차트 서식", en: "complex chart formatting" },
  smartArt: { ko: "SmartArt 다이어그램", en: "SmartArt diagrams" },
  animationsOrTransitions: { ko: "애니메이션·화면 전환", en: "animations/transitions" },
  embeddedMediaOrMacros: { ko: "내장 개체·매크로", en: "embedded objects/macros" },
};

function readAttr(tagAttributes: string, attrName: string): string | undefined {
  const match = tagAttributes.match(new RegExp(`\\b${attrName}=["']([^"']*)["']`, "i"));
  return match?.[1];
}

function isTruthyXmlAttr(value: string | undefined): boolean {
  return value === "1" || value?.toLowerCase() === "true";
}

function hasActiveWorksheetPageSetup(xml: string): boolean {
  if (/<(?:[a-z0-9_]+:)?pageSetUpPr\b[^>]*\bfitToPage=["'](?:1|true)["']/i.test(xml)) {
    return true;
  }

  for (const match of xml.matchAll(/<(?:[a-z0-9_]+:)?printOptions\b([^>]*)>/gi)) {
    const attrs = match[1] ?? "";
    if (
      isTruthyXmlAttr(readAttr(attrs, "headings")) ||
      isTruthyXmlAttr(readAttr(attrs, "gridLines")) ||
      isTruthyXmlAttr(readAttr(attrs, "horizontalCentered")) ||
      isTruthyXmlAttr(readAttr(attrs, "verticalCentered"))
    ) {
      return true;
    }
  }

  for (const match of xml.matchAll(/<(?:[a-z0-9_]+:)?headerFooter\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9_]+:)?headerFooter>/gi)) {
    const inner = match[1] ?? "";
    if (/<(?:[a-z0-9_]+:)?(?:odd|even|first)(?:Header|Footer)\b[^>]*>\s*[^<\s][\s\S]*?<\/(?:[a-z0-9_]+:)?(?:odd|even|first)(?:Header|Footer)>/i.test(inner)) {
      return true;
    }
  }

  for (const match of xml.matchAll(/<(?:[a-z0-9_]+:)?pageSetup\b([^>]*)>/gi)) {
    const attrs = match[1] ?? "";
    const orientation = readAttr(attrs, "orientation")?.toLowerCase();
    if (orientation && orientation !== "portrait" && orientation !== "default") {
      return true;
    }
    const scale = readAttr(attrs, "scale");
    if (scale !== undefined && scale !== "" && Number(scale) !== 100) {
      return true;
    }
    const paperSize = readAttr(attrs, "paperSize");
    if (paperSize !== undefined && paperSize !== "" && paperSize !== "1") {
      return true;
    }
    const fitToWidth = readAttr(attrs, "fitToWidth");
    if (fitToWidth !== undefined && fitToWidth !== "" && fitToWidth !== "1") {
      return true;
    }
    const fitToHeight = readAttr(attrs, "fitToHeight");
    if (fitToHeight !== undefined && fitToHeight !== "" && fitToHeight !== "1") {
      return true;
    }
    if (isTruthyXmlAttr(readAttr(attrs, "blackAndWhite")) || isTruthyXmlAttr(readAttr(attrs, "draft"))) {
      return true;
    }
  }

  return false;
}

function hasActiveWorksheetDataValidation(xml: string): boolean {
  for (const match of xml.matchAll(/<(?:[a-z0-9_]+:)?dataValidations\b([^>]*)>/gi)) {
    const count = readAttr(match[1] ?? "", "count");
    if (count === "0") continue;
    return true;
  }
  return false;
}

function isNonNoteVmlDrawing(vml: string): boolean {
  if (/<v:imagedata\b/i.test(vml)) return true;
  const types = [...vml.matchAll(/\bObjectType=["']([^"']+)["']/gi)].map((match) => match[1].toLowerCase());
  if (types.length === 0) return false;
  return types.some((type) => type !== "note");
}

function isDrawingXmlWithShapesOrPictures(xml: string): boolean {
  const hasChart = /<(?:[a-z0-9_]+:)?chart\b/i.test(xml);
  if (!hasChart) return true;
  return /<(?:xdr:)?(?:pic|sp|cxnSp|grpSp)\b/i.test(xml);
}

async function toBytes(input: File | Blob | ArrayBuffer | Uint8Array): Promise<ArrayBuffer | Uint8Array> {
  if (input instanceof Uint8Array || input instanceof ArrayBuffer) return input;
  return input.arrayBuffer();
}

export async function scanOfficeTrack1Loss(
  input: File | Blob | ArrayBuffer | Uint8Array,
  explicitFileName?: string,
): Promise<Track1LossItemId[]> {
  const resolvedName = explicitFileName ?? (typeof File !== "undefined" && input instanceof File ? input.name : "");
  const extension = resolvedName.split(".").pop()?.toLowerCase() ?? "";
  if (extension !== "xlsx" && extension !== "pptx") return [];

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(await toBytes(input));
  } catch {
    return [];
  }

  const fileEntries = Object.entries(zip.files)
    .filter(([, entry]) => !entry.dir)
    .map(([rawPath, entry]) => [rawPath.replace(/^\/+/, ""), entry] as const);

  if (extension === "xlsx") {
    const found = new Set<XlsxTrack1LossItemId>();
    const worksheetEntries: Array<JSZip.JSZipObject> = [];
    const drawingXmlEntries: Array<JSZip.JSZipObject> = [];
    const vmlDrawingEntries: Array<JSZip.JSZipObject> = [];
    let workbookEntry: JSZip.JSZipObject | undefined;

    for (const [entryPath, entry] of fileEntries) {
      if (/^xl\/media\/.+/i.test(entryPath)) {
        found.add("drawings");
      } else if (/^xl\/drawings\/(?!_rels\/)[^/]+\.xml$/i.test(entryPath)) {
        drawingXmlEntries.push(entry);
      } else if (/^xl\/drawings\/(?!_rels\/)[^/]+\.vml$/i.test(entryPath)) {
        vmlDrawingEntries.push(entry);
      }

      if (/^xl\/comments[^/]*\.xml$/i.test(entryPath) || /^xl\/threadedComments\/(?!_rels\/).+/i.test(entryPath)) {
        found.add("comments");
      }
      if (/^xl\/(?:charts|pivotTables|slicers)\/(?!_rels\/).+/i.test(entryPath)) {
        found.add("chartsOrPivots");
      }
      if (/^xl\/vbaProject\.bin$/i.test(entryPath)) {
        found.add("macros");
      }
      if (/^xl\/worksheets\/(?!_rels\/)[^/]+\.xml$/i.test(entryPath)) {
        worksheetEntries.push(entry);
      }
      if (/^xl\/workbook\.xml$/i.test(entryPath)) {
        workbookEntry = entry;
      }
    }

    if (!found.has("drawings")) {
      for (const entry of drawingXmlEntries) {
        const xml = await entry.async("string");
        if (isDrawingXmlWithShapesOrPictures(xml)) {
          found.add("drawings");
          break;
        }
      }
    }

    if (!found.has("drawings")) {
      for (const entry of vmlDrawingEntries) {
        const vml = await entry.async("string");
        if (isNonNoteVmlDrawing(vml)) {
          found.add("drawings");
          break;
        }
      }
    }

    for (const entry of worksheetEntries) {
      if (found.has("dataValidations") && found.has("autoFilter") && found.has("pageSetup")) break;
      const xml = await entry.async("string");
      if (!found.has("dataValidations") && hasActiveWorksheetDataValidation(xml)) {
        found.add("dataValidations");
      }
      if (!found.has("autoFilter") && /<(?:[a-z0-9_]+:)?autoFilter\b/i.test(xml)) {
        found.add("autoFilter");
      }
      if (!found.has("pageSetup") && hasActiveWorksheetPageSetup(xml)) {
        found.add("pageSetup");
      }
    }

    if (!found.has("pageSetup") && workbookEntry) {
      const workbookXml = await workbookEntry.async("string");
      if (/\b_xlnm\.Print_(?:Area|Titles)\b/i.test(workbookXml)) {
        found.add("pageSetup");
      }
    }

    return XLSX_ITEM_ORDER.filter((id) => found.has(id));
  }

  const found = new Set<PptxTrack1LossItemId>();
  const slideEntries: Array<JSZip.JSZipObject> = [];

  for (const [entryPath, entry] of fileEntries) {
    if (/^ppt\/charts\/(?!_rels\/).+/i.test(entryPath)) {
      found.add("charts");
    }
    if (/^ppt\/diagrams\/(?!_rels\/).+/i.test(entryPath)) {
      found.add("smartArt");
    }
    if (/^ppt\/embeddings\/(?!_rels\/).+/i.test(entryPath) || /^ppt\/vbaProject\.bin$/i.test(entryPath)) {
      found.add("embeddedMediaOrMacros");
    }
    if (/^ppt\/slides\/(?!_rels\/)slide\d+\.xml$/i.test(entryPath)) {
      slideEntries.push(entry);
    }
  }

  for (const entry of slideEntries) {
    const xml = await entry.async("string");
    if (/<(?:[a-z0-9_]+:)?(?:timing|transition)\b/i.test(xml)) {
      found.add("animationsOrTransitions");
      break;
    }
  }

  return PPTX_ITEM_ORDER.filter((id) => found.has(id));
}

export function formatTrack1LossItems(
  items: readonly Track1LossItemId[],
  language: "ko" | "en",
): string {
  const seen = new Set<Track1LossItemId>();
  const labels: string[] = [];
  for (const item of items) {
    if (seen.has(item)) continue;
    const entry = LOSS_ITEM_LABELS[item];
    if (!entry) continue;
    seen.add(item);
    labels.push(entry[language]);
  }
  return labels.join(", ");
}
