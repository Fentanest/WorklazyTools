import { featureMessage } from "../../i18n/featureMessages";
import type { AppLanguage } from "../../i18n/languages";
import { normalizeOutputName } from "./pdfUi";
import { parsePageRange } from "./pdfPreview";
import { compactPdfPageRange, pdfPageIndexesById } from "./pdfShared";
import { createLocalId, type PdfPageItem } from "./types";

export const UNASSIGNED_SECTION_ID = "__unassigned__";

export interface RangeRow {
  id: string;
  name: string;
  range: string;
  pageIds?: string[];
  orderIds?: string[];
}

export interface EvaluatedRangeRow extends RangeRow {
  indexes: number[];
  error: string;
}

export function rangeSummaryText(row: EvaluatedRangeRow, language: AppLanguage) {
  if (!row.indexes.length) return featureMessage(language, "pdf.messages.PdfOrganizePanel.rangeEmpty");
  const rangeLabel = row.range.trim() || compactPdfPageRange(row.indexes, true);
  return featureMessage(language, "pdf.messages.PdfOrganizePanel.rangeSectionSummary", { p0: rangeLabel, p1: row.indexes.length });
}

export function uniqueRangeName(rows: readonly RangeRow[], language: AppLanguage) {
  const used = new Set(rows.map((row) => normalizeOutputName(row.name, "").replace(/\.pdf$/i, "").toLocaleLowerCase()));
  const prefix = featureMessage(language, "pdf.messages.PdfOrganizePanel.split");
  for (let index = 1; index <= rows.length + 2; index += 1) {
    const name = `${prefix}-${String(index).padStart(2, "0")}`;
    if (!used.has(name.toLocaleLowerCase())) return name;
  }
  return `${prefix}-${rows.length + 1}`;
}

export function collectRangeRowPageIds(row: RangeRow, evaluated: EvaluatedRangeRow | undefined, currentPages: readonly PdfPageItem[]) {
  if (row.pageIds !== undefined) {
    const known = new Set(currentPages.map((page) => page.id));
    return row.pageIds.filter((id) => known.has(id));
  }
  return (evaluated?.indexes ?? []).map((index) => currentPages[index]?.id).filter((id): id is string => Boolean(id));
}

export function collectRangeRowPageIndexes(row: RangeRow, evaluated: EvaluatedRangeRow | undefined, currentPages: readonly PdfPageItem[]) {
  if (row.pageIds !== undefined) {
    const positions = new Map(currentPages.map((page, index) => [page.id, index]));
    return row.pageIds.map((id) => positions.get(id)).filter((index): index is number => index !== undefined);
  }
  return evaluated?.indexes ?? [];
}

export function reassignRowsAfterCrossSectionDrag(
  rows: RangeRow[],
  evaluated: EvaluatedRangeRow[],
  currentPages: readonly PdfPageItem[],
  nextPages: readonly PdfPageItem[],
  moving: ReadonlySet<string>,
  toSectionId: string,
) {
  const targetIndex = rows.findIndex((row) => row.id === toSectionId);
  const movingInOrder = nextPages.filter((page) => moving.has(page.id)).map((page) => page.id);
  const nextOrderIds = nextPages.map((page) => page.id);
  return rows.map((row, index) => {
    let pageIds = collectRangeRowPageIds(row, evaluated[index], currentPages).filter((id) => !moving.has(id));
    if (index === targetIndex) pageIds = [...pageIds, ...movingInOrder];
    return { ...row, range: compactPdfPageRange(pdfPageIndexesById(nextPages, pageIds)), pageIds, orderIds: nextOrderIds };
  });
}

export function createRangeRow(index: number, language: AppLanguage): RangeRow {
  return { id: createLocalId("pdf-range"), name: `${featureMessage(language, "pdf.messages.PdfOrganizePanel.split")}-${String(index).padStart(2, "0")}`, range: "", pageIds: [] };
}

export function rangeRowWithPages(row: RangeRow, range: string, pages: PdfPageItem[], language: AppLanguage): RangeRow {
  try { return { ...row, range, pageIds: parsePageRange(range, pages.length, language).map(index => pages[index].id), orderIds: pages.map(page => page.id) }; }
  catch { return { ...row, range, pageIds: undefined }; }
}

export function evaluateRangeRows(rows: RangeRow[], pageCount: number, language: AppLanguage): EvaluatedRangeRow[] {
  const normalizedNames = rows.map((row) => normalizeOutputName(row.name, "").replace(/\.pdf$/i, "").toLocaleLowerCase());
  return rows.map((row, index) => {
    let indexes: number[] = [];
    let error = "";
    try { indexes = parsePageRange(row.range, pageCount, language); }
    catch (reason) { error = reason instanceof Error ? reason.message : featureMessage(language, "pdf.messages.PdfOrganizePanel.checkThePageRange"); }
    if (rows.length > 1 && !row.name.trim()) error = featureMessage(language, "pdf.messages.PdfOrganizePanel.enterAnOutputFileName");
    else if (normalizedNames.filter((name) => name === normalizedNames[index]).length > 1) error = featureMessage(language, "pdf.messages.PdfOrganizePanel.thisFileNameDuplicatesAnotherRange");
    return { ...row, indexes, error };
  });
}

export function toPagePlan(page: PdfPageItem) {
  return { sourceId: page.sourceId, pageIndex: page.sourcePageIndex, rotation: page.rotation };
}

export function toggleSetItem(current: Set<string>, id: string) {
  const next = new Set(current);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

export function setItemsSelected(current: Set<string>, ids: readonly string[], selected: boolean) {
  const next = new Set(current);
  ids.forEach((id) => { if (selected) next.add(id); else next.delete(id); });
  return next;
}

export function pageIdsBetweenAnchor(pages: readonly PdfPageItem[], anchorId: string | undefined, targetId: string) {
  const targetIndex = pages.findIndex((page) => page.id === targetId);
  const anchorIndex = anchorId ? pages.findIndex((page) => page.id === anchorId) : -1;
  if (targetIndex < 0 || anchorIndex < 0) return [targetId];
  const start = Math.min(anchorIndex, targetIndex);
  const end = Math.max(anchorIndex, targetIndex);
  return pages.slice(start, end + 1).map((page) => page.id);
}

export function restoreSortableDom(item: HTMLElement, container: HTMLElement, oldIndex: number) {
  item.remove();
  const reference = container.children.item(oldIndex);
  if (reference) container.insertBefore(item, reference);
  else container.appendChild(item);
}
