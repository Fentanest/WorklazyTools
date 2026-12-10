import type { WordDiffSegment, WordViewKind } from "../../excel-merger/types";

export type PageViewKind = "hwp" | "docx" | "doc";
export type PageViewSide = "before" | "after";

/** Bounding box in the page's natural coordinate space (`PageDimension.width` × `height`). */
export interface PageOverlayBox {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PageDimension {
  page: number;
  width: number;
  height: number;
}

export interface ParagraphSourceRef {
  where: "paragraph";
  beforeLocation: string;
  afterLocation: string;
  /** Optional explicit 0-based section index (HWP). */
  beforeSection?: number;
  afterSection?: number;
  /** Optional explicit 0-based paragraph index within section/body. */
  beforeParagraphIndex?: number;
  afterParagraphIndex?: number;
}

export interface CellSourceRef {
  where: "cell";
  tableIndex: number;
  beforeTableIndex: number | null;
  afterTableIndex: number | null;
  beforeRow: number | null;
  beforeCol: number | null;
  afterRow: number | null;
  afterCol: number | null;
}

export type PageOverlaySourceRef = ParagraphSourceRef | CellSourceRef;

/** One navigable change item displayed as numbered overlays on Original Page View. */
export interface PageOverlayTarget {
  /** Stable identifier shared with change list / navigation. */
  id: string;
  /** 1-based display number shown in badges, list, and popovers. */
  number: number;
  kind: WordViewKind;
  where: "paragraph" | "cell";
  /** Human-readable location label (e.g. "표 2 · 5행 2열" or "1쪽 3문단"). */
  label: string;
  /** Optional column header label for table cells (e.g. "품명"). */
  header?: string;
  beforeText: string;
  afterText: string;
  segments: WordDiffSegment[];
  sourceRef: PageOverlaySourceRef;
}

export interface PageOverlayBoxes {
  before: Record<string, PageOverlayBox[]>;
  after: Record<string, PageOverlayBox[]>;
}

/** Discovered 0-based page numbers per change target id. */
export interface PageNumberMap {
  [targetId: string]: {
    before?: number;
    after?: number;
  };
}

export interface RenderedPageAsset {
  /** Object URL (SVG blob URL or PNG/WebP blob URL) rendered via <img>. */
  url: string;
  width: number;
  height: number;
  /** Optional release hook when the caller no longer owns the URL directly. */
  revoke?: () => void;
}

export interface PageViewProgress {
  phase: "preparing" | "loading-converter" | "converting-before" | "converting-after" | "scanning" | "opening";
  percent: number;
  message: string;
}

/** Unified data source produced by both C1 (HWP rhwp worker) and C2 (Word LibreOffice + pdf.js). */
export interface PageViewDocumentData {
  kind: PageViewKind;
  beforePages: PageDimension[];
  afterPages: PageDimension[];
  boxes: PageOverlayBoxes;
  pageNumbers: PageNumberMap;
  /** True when overlays are intentionally unavailable (e.g. legacy binary .doc without OOXML). */
  overlaysUnavailableReason?: string;
  /** Lazily renders a single page on demand. Implementations cache recent pages and revoke evicted URLs. */
  renderPage: (side: PageViewSide, pageIndex: number, signal?: AbortSignal) => Promise<RenderedPageAsset>;
  /** Frees worker / PDF handles and revokes all owned object URLs. */
  dispose: () => void;
}
