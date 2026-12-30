import JSZip from "jszip";

export type OoxmlLossCategory =
  | "macros"
  | "charts"
  | "pivotTables"
  | "slicers"
  | "drawings"
  | "externalLinks"
  | "sparklinesOrExtensions"
  | "threadedComments"
  | "controls";

export interface OoxmlLossItem {
  category: OoxmlLossCategory;
  count: number;
  entries: string[];
}

export interface OoxmlLossScanResult {
  hasPotentialLoss: boolean;
  isMacroEnabled: boolean;
  categories: OoxmlLossCategory[];
  items: OoxmlLossItem[];
}

const CATEGORY_RULES: ReadonlyArray<{ category: OoxmlLossCategory; pattern: RegExp }> = [
  { category: "macros", pattern: /^xl\/vbaProject\.bin$/iu },
  { category: "charts", pattern: /^xl\/charts\/.+\.xml$/iu },
  { category: "pivotTables", pattern: /^xl\/pivotTables\/.+\.xml$/iu },
  { category: "slicers", pattern: /^xl\/(?:slicers|timelines)\/.+\.xml$/iu },
  { category: "drawings", pattern: /^xl\/drawings\/.+\.xml$/iu },
  { category: "externalLinks", pattern: /^xl\/externalLinks\/.+\.xml$/iu },
  { category: "threadedComments", pattern: /^xl\/threadedComments\/.+\.xml$/iu },
  { category: "controls", pattern: /^xl\/ctrlProps\/.+\.xml$/iu },
];

const WORKSHEET_PATTERN = /^xl\/worksheets\/sheet.*\.xml$/iu;

function hasZipSignature(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false;
  return (bytes[2] === 0x03 && bytes[3] === 0x04)
    || (bytes[2] === 0x05 && bytes[3] === 0x06)
    || (bytes[2] === 0x07 && bytes[3] === 0x08);
}

function emptyResult(): OoxmlLossScanResult {
  return { hasPotentialLoss: false, isMacroEnabled: false, categories: [], items: [] };
}

export async function scanOoxmlLoss(data: Uint8Array | ArrayBuffer): Promise<OoxmlLossScanResult> {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (!hasZipSignature(bytes)) return emptyResult();

  const archive = await JSZip.loadAsync(bytes);
  const entries = Object.values(archive.files).filter((entry) => !entry.dir);
  const collected = new Map<OoxmlLossCategory, string[]>();
  let isMacroEnabled = false;

  const contentTypes = archive.file("[Content_Types].xml");
  if (contentTypes) {
    const contentTypesText = await contentTypes.async("string");
    if (/macroEnabled/iu.test(contentTypesText)) isMacroEnabled = true;
  }

  for (const entry of entries) {
    const name = entry.name;
    for (const rule of CATEGORY_RULES) {
      if (!rule.pattern.test(name)) continue;
      const list = collected.get(rule.category) ?? [];
      list.push(name);
      collected.set(rule.category, list);
      break;
    }
    if (WORKSHEET_PATTERN.test(name)) {
      const worksheetText = await entry.async("string");
      if (/<extLst\b/u.test(worksheetText)) {
        const list = collected.get("sparklinesOrExtensions") ?? [];
        list.push(name);
        collected.set("sparklinesOrExtensions", list);
      }
    }
  }

  const categoryOrder: OoxmlLossCategory[] = [
    "macros",
    "charts",
    "pivotTables",
    "slicers",
    "drawings",
    "externalLinks",
    "sparklinesOrExtensions",
    "threadedComments",
    "controls",
  ];
  const items: OoxmlLossItem[] = [];
  for (const category of categoryOrder) {
    const entriesForCategory = collected.get(category);
    if (entriesForCategory?.length) {
      items.push({ category, count: entriesForCategory.length, entries: entriesForCategory.sort() });
    }
  }

  return {
    hasPotentialLoss: items.length > 0 || isMacroEnabled,
    isMacroEnabled,
    categories: items.map((item) => item.category),
    items,
  };
}
