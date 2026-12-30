import { withSiteBasePath } from "../../app/siteBasePath.ts";
import type { ExcelThemePalette } from "./excelThemeColors.ts";
import type { ExcelMergeResult } from "./types.ts";

export type InspectionState = "checking" | "ready" | "degradedLegacy" | "error";

export interface ExcelFileEntry {
  id: string;
  file: File;
  processingFile?: File;
  preservedLegacy?: boolean;
  degradedLegacy?: boolean;
  themePalette?: ExcelThemePalette;
  inspection: InspectionState;
  encrypted: boolean;
  password: string;
  sheetNames: string[];
  selectedSheetNames: string[];
  headerRow: number;
  sheetHeaderRows?: Record<string, number>;
  sheetPreviews?: Record<string, string[][]>;
  error?: string;
}

export interface DownloadResult extends Omit<ExcelMergeResult, "buffer"> {
  file: File;
  url: string;
  fileName: string;
  size: number;
}

export function parseSheetPositions(value: string, sheetCount: number) {
  const positions: number[] = [];
  const add = (oneBasedIndex: number) => {
    const index = oneBasedIndex - 1;
    if (index >= 0 && index < sheetCount && !positions.includes(index)) positions.push(index);
  };

  value.split(",").map((token) => token.trim()).filter(Boolean).forEach((token) => {
    if (/^\d+$/.test(token)) {
      add(Number(token));
      return;
    }
    const until = token.match(/^-(\d+)$/);
    if (until) {
      for (let index = 1; index <= Math.min(sheetCount, Number(until[1])); index += 1) add(index);
      return;
    }
    const from = token.match(/^(\d+)-$/);
    if (from) {
      for (let index = Number(from[1]); index <= sheetCount; index += 1) add(index);
      return;
    }
    const range = token.match(/^(\d+)-(\d+)$/);
    if (range) {
      const start = Math.max(1, Math.min(sheetCount, Number(range[1])));
      const end = Math.max(1, Math.min(sheetCount, Number(range[2])));
      const direction = start <= end ? 1 : -1;
      for (let index = start; direction > 0 ? index <= end : index >= end; index += direction) add(index);
    }
  });
  return positions;
}

export function retentionForFile(fileName: string, retention: {
  xlsx: { formulas: boolean; formatting: boolean };
  xls: { formulas: boolean; formatting: boolean };
}) {
  const extension = fileName.split(".").pop()?.toLowerCase() ?? "";
  if (extension === "xlsx") return retention.xlsx;
  if (extension === "xls") return retention.xls;
  if (extension === "csv") return { formulas: false, formatting: false };
  return { formulas: true, formatting: true };
}

export function normalizeOutputName(name: string, fallback: string) {
  const sanitized = name.trim().replace(/[\\/:*?"<>|]/g, "_") || fallback;
  return sanitized.toLowerCase().endsWith(".xlsx") ? sanitized : `${sanitized}.xlsx`;
}

export function createPreserveUrl(path: string, retention: { formulas: boolean; formatting: boolean }) {
  const target = new URL(withSiteBasePath(path, import.meta.env.BASE_URL), window.location.origin);
  target.searchParams.set("formula", retention.formulas ? "1" : "0");
  target.searchParams.set("format", retention.formatting ? "1" : "0");
  return `${target.pathname}${target.search}`;
}
