import type { AppLanguage } from "./languages.ts";
import { getLocaleBundleSync } from "./localeRegistry.ts";

export interface ToolGuideLink {
  href: string;
  label: string;
}

export interface ToolGuideBlock {
  title: string;
  paragraphs?: string[];
  items?: string[];
  /** Table header cells. Rows stay in `items`, one row per entry, cells joined with " | ". */
  columns?: string[];
  /** Render the items as an ordered list instead of a bullet list. */
  ordered?: boolean;
  /** Deep layouts let a block occupy the full editorial width. */
  span?: "full";
  /** External primary source shown after the block content. */
  link?: ToolGuideLink;
}

export interface ToolGuideFaq {
  q: string;
  a: string;
}

export interface ToolGuideDefinition {
  title: string;
  description: string;
  intro: string;
  layout?: "deep";
  blocks: ToolGuideBlock[];
  faq: Record<string, ToolGuideFaq>;
  pathFaqs?: Record<string, string[]>;
  pathBlocks?: Record<string, ToolGuideBlock[]>;
}

/** Table rows stay in `items`; one cell per column, separated by " | ". */
export function splitGuideTableRow(row: string): string[] {
  return row.split(" | ").map((cell) => cell.trim());
}

const GUIDE_URL = /https:\/\/[^\s<>"']+/g;
// Sentence punctuation directly after a URL must stay outside the link.
const TRAILING_PUNCTUATION = /[.,;:!?'"”’)\]}>]+$/;

export interface GuideLinkPart {
  text: string;
  href?: string;
}

/** Split plain guide text into text parts and safe https link parts. */
export function guideLinkParts(text: string): GuideLinkPart[] {
  const parts: GuideLinkPart[] = [];
  let index = 0;
  for (const match of text.matchAll(GUIDE_URL)) {
    const start = match.index ?? 0;
    const href = match[0].replace(TRAILING_PUNCTUATION, "");
    if (!href || href === "https://") continue;
    if (start > index) parts.push({ text: text.slice(index, start) });
    parts.push({ text: href, href });
    index = start + href.length;
  }
  if (index < text.length) parts.push({ text: text.slice(index) });
  return parts;
}

export function validateGuideDefinition(guide: any, slug: string): void {
  if (typeof guide.title !== "string" || !guide.title.trim()) {
    throw new Error(`Invalid guide data for ${slug}: missing or empty 'title'`);
  }
  if (typeof guide.description !== "string" || !guide.description.trim()) {
    throw new Error(`Invalid guide data for ${slug}: missing or empty 'description'`);
  }
  if (typeof guide.intro !== "string" || !guide.intro.trim()) {
    throw new Error(`Invalid guide data for ${slug}: missing or empty 'intro'`);
  }

  const blocks = Array.isArray(guide.blocks) ? guide.blocks : [];
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (typeof block.title !== "string" || !block.title.trim()) {
      throw new Error(`Invalid guide data for ${slug}: blocks[${i}] missing 'title'`);
    }
    if (block.columns !== undefined) {
      if (!Array.isArray(block.columns) || block.columns.length === 0 || block.columns.some((cell: unknown) => typeof cell !== "string" || !cell.trim())) {
        throw new Error(`Invalid guide data for ${slug}: blocks[${i}] missing 'columns' cells`);
      }
      for (const row of Array.isArray(block.items) ? block.items : []) {
        if (typeof row !== "string" || splitGuideTableRow(row).length !== block.columns.length) {
          throw new Error(`Invalid guide data for ${slug}: blocks[${i}] table row does not match 'columns'`);
        }
      }
    }
    if (block.link !== undefined) {
      const href = typeof block.link.href === "string" ? block.link.href : "";
      if (!href.startsWith("https://") || typeof block.link.label !== "string" || !block.link.label.trim()) {
        throw new Error(`Invalid guide data for ${slug}: blocks[${i}] has an unsafe 'link'`);
      }
    }
  }

  if (guide.layout !== undefined && guide.layout !== "deep") {
    throw new Error(`Invalid guide data for ${slug}: unsupported 'layout'`);
  }

  const faq = guide.faq || {};
  for (const [key, item] of Object.entries(faq)) {
    if (typeof (item as any).q !== "string" || typeof (item as any).a !== "string") {
      throw new Error(`Invalid guide data for ${slug}: faq[${key}] missing 'q' or 'a'`);
    }
  }
}

export function getGuideData(language: AppLanguage, slug: string): ToolGuideDefinition {
  const guides = getLocaleBundleSync(language)?.guides as Record<string, any> | undefined;
  const guide = guides?.[slug];
  if (!guide) {
    throw new Error(`Guide data not found for slug: ${slug}`);
  }

  validateGuideDefinition(guide, slug);

  return {
    title: guide.title,
    description: guide.description,
    intro: guide.intro,
    layout: guide.layout,
    blocks: Array.isArray(guide.blocks) ? guide.blocks : [],
    faq: guide.faq || {},
    pathFaqs: guide.pathFaqs || {},
    pathBlocks: guide.pathBlocks || {}
  };
}


export const toolToGuideKey: Record<string, string> = {
  "text-compare": "textCompare",
  "image-compare": "imageCompare",
  "folder-compare": "folderCompare",
  "product-banner": "productBanner",
  "foliotrace": "foliotrace",
  "excel-merger": "excel",
  "excel-compare": "excelCompare",
  "excel-cleaner": "excelCleaner",
  "excel-lookup": "excelLookup",
  "document-compare": "documentCompare",
  "pre-send-check": "preSendCheck",
  "pdf-compare": "pdfCompare",
  "pdf-editor": "pdfEditor.standard",
  "pdf-converter": "pdfConverter",
  "document-markdown": "documentMarkdown",
  "hwp-editor": "hwpEditor",
  "office-editor": "officeEditor",
  "photo-editor": "photoEditor",
  "video-studio": "video.page",
  "audio-studio": "audio",
  "image-studio": "image",
  "text-tools": "textTools",
  "text-formatter": "formatter",
  "work-calculator": "work",
  "timezone-calculator": "timezone",
  "tenure-calculator": "tenure-calculator",
  "payroll-calculator": "payroll",
  "image-privacy": "imagePrivacy",
  "security-tools": "security",
  "qr-studio": "qr",
  "data-converter": "converter",
  "document-redactor": "documentRedactor",
  "document-generator": "documentGenerator",
  "table-extractor": "tableExtractor",
  "document-compressor": "documentCompressor"
};

export function getGuideKeyForPath(slug: string, path: string): string {
  if (path === "/tools/pdf-editor/convert" || path === "/tools/pdf-editor/ocr") return "pdfEditor.convert";
  if (path === "/tools/pdf-editor/image-to-pdf" || path === "/tools/pdf-editor/pdf-to-image") return "pdfConverter";
  return toolToGuideKey[slug] || slug;
}

export function getFaqsForPath(language: AppLanguage, slug: string, path: string): { question: string, answer: string }[] {
  const guideKey = getGuideKeyForPath(slug, path);
  const guide = getGuideData(language, guideKey);
  let faqIds = guide.pathFaqs?.[path];
  if (!faqIds && guide.pathFaqs) {
    for (const p of Object.keys(guide.pathFaqs)) {
      const regexStr = "^" + p.replace(/:[^/]+/g, "[^/]+") + "$";
      if (new RegExp(regexStr).test(path)) {
        faqIds = guide.pathFaqs[p];
        break;
      }
    }
  }
  
  // A configured route must render only its explicit, non-empty selection.
  // Routes without a pathFaqs entry intentionally fall back to every FAQ;
  // validate-guides rejects empty selections so they cannot trigger that fallback.
  if (faqIds && faqIds.length > 0) {
    return faqIds.map(id => {
      const f = guide.faq[id];
      if (!f) throw new Error(`Missing FAQ ID '${id}' for path '${path}' in guide '${guideKey}' (${language})`);
      return { question: f.q, answer: f.a };
    });
  }
  
  return Object.values(guide.faq).map(item => ({ question: item.q, answer: item.a }));
}
