import { useMemoryHandoff } from "../../components/AppShell";
import { useTranslation } from "react-i18next";
import { useHandoffReceiver } from "../../app/useHandoffReceiver";
import { acceptsFile } from "../../app/fileAccepts";
import type { DeliveryResult, IntakeContext } from "../../app/memoryHandoff";
import { Download, FileArchive, FileCheck2, GripVertical, Info, Layers3, Plus, Save, Scissors, Settings2, Trash2, X } from "lucide-react";
import Sortable from "sortablejs";
import { type FormEvent, type MouseEvent as ReactMouseEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { OperationProgress } from "../../components/OperationProgress";
import { PostActionRetentionBar } from "../../components/PostActionRetentionBar";
import { UtilityInput, UtilityNotice } from "../../components/UtilitySurface";
import { FileDropZone, FileList, PrimaryButton, SectionCard, ToggleRow } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { useOperationProgress } from "../../hooks/useOperationProgress";
import { useAppLanguage } from "../../i18n/routing";
import { PdfThumbnail, pdfRangeTone, type PdfRangeHighlight, type PdfRangeTone } from "./PdfThumbnail";
import { inspectPdf, parsePageRange, releasePdf, renderPdfPageAsJpeg } from "./pdfPreview";
import { PdfDownloadCard, PdfError, normalizeOutputName, useDownloadResult } from "./pdfUi";
import { detectPdfOutlines, exportPdfGroups, finalizeCompressedPdf, imagesToPdf, mergePdfPages } from "./pdfWorkerClient";
import { bookmarkTitleFromFileName, pdfBinderCopy } from "./pdfBinderCopy";
import { downloadRetainedPdf } from "./retainedPdfDownload";
import { createLocalId, type PdfPageItem, type PdfSourceFile, type PdfWorkerResult } from "./types";
import { compactPdfPageRange, extractContinuousSplitBoundaries, groupPdfPagesBySource, hasOverlappingPdfRanges, mapWithConcurrency, mergePdfRangeIndexes, movePdfItemsById, pdfPageIndexesById, normalizePdfRotation as normalizeRotation, splitBoundariesBySource, splitBoundariesEveryNPages, splitBoundariesIntoEqualParts, splitPdfPageRanges } from "./pdfShared";
import { featureMessage } from "../../i18n/featureMessages";
import { cn } from "../../lib/utils";

type OutputMode = "merged" | "ranges" | "separate";

import { DirectEntryConfirmation, DirectEntryNotice } from "../../components/DirectEntryNotice";
import { pdfOrganizeDirty, type PdfOrganizePreset } from "./pdfOrganizeDirect";
import { usePdfOrganize } from "./pdfOrganizeDirectLifecycle";
import { setUnsavedWork, useUnsavedWorkGuard } from "../../app/toolState";
import { PDF_ORGANIZE_SAFE_PATHS } from "./pdfUi";
import {
  UNASSIGNED_SECTION_ID,
  collectRangeRowPageIndexes,
  createRangeRow,
  decideInlineRangeBlurAction,
  evaluateRangeRows,
  pageIdsBetweenAnchor,
  rangeIndexSnapshotsEqual,
  rangeRowWithPages,
  rangeSummaryText,
  reassignRowsAfterCrossSectionDrag,
  resolveRangeSectionDisplay,
  restoreSortableDom,
  setItemsSelected,
  shouldFocusInlineRangeOnSectionClick,
  snapshotRangeIndexes,
  toPagePlan,
  toggleSetItem,
  uniqueRangeName,
  type EvaluatedRangeRow,
  type RangeRow,
} from "./pdfOrganizeHelpers.ts";
import { SummaryRow } from "./PdfOrganizeSummary.tsx";

const INLINE_RANGE_INPUT_SELECTOR = '[data-testid="pdf-range-section-range-input"]';

function isInlineRangeInput(target: EventTarget | null): target is HTMLInputElement {
  return target instanceof HTMLInputElement && target.matches(INLINE_RANGE_INPUT_SELECTOR);
}

export type PdfOrganizeOutputMode = OutputMode;

export interface PdfOrganizeProducedResult {
  blob: Blob;
  name: string;
  outputMode: OutputMode;
}

export function PdfOrganizePanel({ preset, initialFiles, onInitialFilesConsumed, onResultProduced, onResultInvalidated, onResultSaved, onHandoffRequest }: {
  preset?: PdfOrganizePreset;
  /**
   * Result ownership: the parent keeps the produced Blob for
   * the finish handoff and clears it on any invalidation.
   */
  onResultProduced: (result: PdfOrganizeProducedResult) => void;
  onResultInvalidated: () => void;
  /** Download anchor click or completed share (best-effort saved signal). */
  onResultSaved: () => void;
  /** [② 마무리로 넘기기] (single PDF + current result only; parent checks). */
  onHandoffRequest: (intent?: "page-numbers") => void;
  /** Files handed back from finish via [① 정리로 돌아가기]; consumed once. */
  initialFiles?: File[] | null;
  onInitialFilesConsumed?: () => void;
}) {
  const sender = useMemoryHandoff();
  const sendGeneration = useRef(0);
  useEffect(() => () => { sendGeneration.current++; }, []);
  const [sendError, setSendError] = useState(false);
  const language = useAppLanguage();
  const { t } = useTranslation("common");
  const intakeElementRef = useRef<HTMLDivElement>(null);
  const [sources, setSources] = useState<PdfSourceFile[]>([]);
  const [pages, setPages] = useState<PdfPageItem[]>([]);
  const [selectedPageIds, setSelectedPageIds] = useState<Set<string>>(new Set());
  const [movePageIds, setMovePageIds] = useState<Set<string>>(new Set());
  const [groupByFile, setGroupByFile] = useState(false);
  const [groupByRange, setGroupByRange] = useState(true);
  const [quickEveryN, setQuickEveryN] = useState("2");
  const [quickEqualParts, setQuickEqualParts] = useState("2");
  const [dragPageCount, setDragPageCount] = useState(0);
  const dragIdsRef = useRef<Set<string>>(new Set());
  const sortableInstancesRef = useRef<Sortable[]>([]);
  const [selectionRange, setSelectionRange] = useState("");
  const [selectionError, setSelectionError] = useState("");
  const [outputMode, setOutputMode] = useState<OutputMode>("merged");
  const [rangeRowState, setRangeRows] = useState<RangeRow[]>(() => [createRangeRow(1, language)]);
  // Keep text editable (including an unfinished comma/range); only remap positions after the page order changes.
  const rangeRows = useMemo(() => rangeRowState.map(row => row.pageIds === undefined || row.orderIds?.length === pages.length && row.orderIds.every((id, index) => id === pages[index].id) ? row : {
    ...row, range: compactPdfPageRange(pdfPageIndexesById(pages, row.pageIds)),
  }), [rangeRowState, pages]);
  const [activeRangeId, setActiveRangeId] = useState(() => rangeRowState[0].id);
  const [inlineEditingRangeId, setInlineEditingRangeId] = useState<string | null>(null);
  const pointerBlurWindowRef = useRef(false);
  const pendingInlineBlurRef = useRef(false);
  const pendingBlurFrameRef = useRef<number | null>(null);
  const cancelPendingBlurFrame = useCallback(() => {
    if (pendingBlurFrameRef.current === null) return;
    cancelAnimationFrame(pendingBlurFrameRef.current);
    pendingBlurFrameRef.current = null;
  }, []);
  const flushDeferredInlineBlur = useCallback(() => {
    cancelPendingBlurFrame();
    pointerBlurWindowRef.current = false;
    if (!pendingInlineBlurRef.current) return;
    pendingInlineBlurRef.current = false;
    if (isInlineRangeInput(document.activeElement)) return;
    setInlineEditingRangeId(null);
  }, [cancelPendingBlurFrame]);
  const [committedIndexesByRange, setCommittedIndexesByRange] = useState<Record<string, number[]>>({});
  const sourceGroups = useMemo(() => groupPdfPagesBySource(pages), [pages]);
  const firstPageIdBySource = useMemo(() => {
    const first = new Map<string, string>();
    for (const page of pages) if (!first.has(page.sourceId)) first.set(page.sourceId, page.id);
    return first;
  }, [pages]);
  const dragStateRef = useRef({ movePageIds, sourceGroups, outputMode });
  dragStateRef.current = { movePageIds, sourceGroups, outputMode };
  const [quickSplitOpen, setQuickSplitOpen] = useState(false);
  const [splitAfterPageIds, setSplitAfterPageIds] = useState<Set<string>>(new Set());
  const [outputName, setOutputName] = useState(featureMessage(language, "pdf.messages.PdfOrganizePanel.worklazyPdfEdited"));
  const [watermarkText, setWatermarkText] = useState("");
  const [pageNumbers, setPageNumbers] = useState(false);
  const [imageCompression, setImageCompression] = useState(false);
  const [bookmarkChoice, setBookmarkChoice] = useState<boolean | null>(null);
  const [bookmarkPageMode, setBookmarkPageMode] = useState(true);
  const [bookmarkTitles, setBookmarkTitles] = useState<Record<string, string>>({});
  const [sourceHasOutlines, setSourceHasOutlines] = useState<Record<string, boolean>>({});
  const [a4FitEnabled, setA4FitEnabled] = useState(false);
  const [a4LandscapeMode, setA4LandscapeMode] = useState<"keep-landscape" | "fit-portrait">("keep-landscape");
  const binder = pdfBinderCopy(language);
  const bookmarksEnabled = bookmarkChoice ?? sources.length >= 2;
  const hasExistingOutlines = sources.some((source) => sourceHasOutlines[source.id]);
  const checkedOutlinesRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const activeIds = new Set(sources.map((source) => source.id));
    for (const id of [...checkedOutlinesRef.current]) {
      if (!activeIds.has(id)) checkedOutlinesRef.current.delete(id);
    }
    if (sources.length) {
      setBookmarkTitles((current) => {
        let changed = false;
        const next = { ...current };
        for (const source of sources) {
          if (!(source.id in next)) {
            next[source.id] = bookmarkTitleFromFileName(source.file.name);
            changed = true;
          }
        }
        return changed ? next : current;
      });
    }
    const pending = sources.filter((source) => !checkedOutlinesRef.current.has(source.id));
    if (!pending.length) return;
    const controller = new AbortController();
    void detectPdfOutlines(pending.map((source) => ({ id: source.id, file: source.file })), language, controller.signal)
      .then((detected) => {
        if (controller.signal.aborted) return;
        for (const source of pending) checkedOutlinesRef.current.add(source.id);
        setSourceHasOutlines((current) => ({ ...current, ...detected }));
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted || (reason instanceof DOMException && reason.name === "AbortError")) return;
        console.warn("Outline inspection failed:", reason);
      });
    return () => controller.abort();
  }, [sources, language]);
  const [error, setError] = useState("");
  const [inspecting, setInspecting] = useState(false);
  const [mobileWorkspace, setMobileWorkspace] = useState(() => window.matchMedia("(max-width: 820px)").matches);
  const [mobileWorkspaceOpen, setMobileWorkspaceOpen] = useState(false);
  const gridRef = useRef<HTMLDivElement>(null);
  const downloadResultRef = useRef<HTMLDivElement>(null);
  const mobileWorkspaceRef = useRef<HTMLDivElement>(null);
  const mobileWorkspaceTriggerRef = useRef<HTMLButtonElement>(null);
  const mobileWorkspaceCloseRef = useRef<HTMLButtonElement>(null);
  const sourcesRef = useRef<PdfSourceFile[]>([]);
  const hadDownloadResultRef = useRef(false);
  const selectionAnchorsRef = useRef(new Map<string, string>());
  const operation = useOperationProgress();
  const download = useDownloadResult();
  const [resultFile, setResultFile] = useState<File>();
  const locked = inspecting || operation.status === "running";

  // Invalidation: any input/page/output edit discards the
  // panel result AND always notifies the parent — even when the panel holds
  // no local result (e.g. after a remount that adopted the parent slot).
  // The direct-entry apply below is mount-only and stays silent on purpose:
  // a fresh mount never has a panel result, and notifying there would kill
  // an adopted parent slot (stale-Blob guard).
  const invalidateResult = useCallback(() => {
    download.clearResult();
    setResultFile(undefined);
    onResultInvalidated();
  }, [download, onResultInvalidated]);

  const evaluatedRanges = useMemo(() => evaluateRangeRows(rangeRows, pages.length, language), [rangeRows, pages.length, language]);
  const groupMembership = useMemo(() => {
    const membership = new Map<string, number[]>();
    evaluatedRanges.forEach((row, groupIndex) => {
      row.indexes.forEach((pageIndex) => {
        const pageId = pages[pageIndex]?.id;
        if (pageId) membership.set(pageId, [...(membership.get(pageId) ?? []), groupIndex + 1]);
      });
    });
    return membership;
  }, [evaluatedRanges, pages]);
  const rangeHighlightsByPage = useMemo(() => {
    const membership = new Map<string, PdfRangeHighlight[]>();
    evaluatedRanges.forEach((row, groupIndex) => {
      const tone = pdfRangeTone(groupIndex);
      const fileName = row.name || featureMessage(language, "pdf.messages.PdfOrganizePanel.unnamedRange");
      row.indexes.forEach((pageIndex) => {
        const pageId = pages[pageIndex]?.id;
        if (!pageId) return;
        membership.set(pageId, [...(membership.get(pageId) ?? []), { number: groupIndex + 1, fileName, tone }]);
      });
    });
    return membership;
  }, [evaluatedRanges, pages, language]);
  const overlappingRanges = useMemo(() => hasOverlappingPdfRanges(evaluatedRanges.map((row) => row.indexes)), [evaluatedRanges]);
  const unassignedPageIndexes = useMemo(() => pages.flatMap((page, index) => groupMembership.has(page.id) ? [] : [index]), [pages, groupMembership]);
  const isInlineEditing = inlineEditingRangeId !== null && outputMode === "ranges" && groupByRange && !groupByFile && !quickSplitOpen;
  const editingRow = isInlineEditing ? evaluatedRanges.find((row) => row.id === inlineEditingRangeId) : undefined;
  const holdingOverlap = isInlineEditing && overlappingRanges;
  const holdingRangeError = Boolean(isInlineEditing && editingRow?.rangeError);
  const holdingInlineLayout = holdingOverlap || holdingRangeError;
  const rangeSectionsEnabled = outputMode === "ranges" && groupByRange && !groupByFile && !quickSplitOpen && (!overlappingRanges || holdingOverlap);
  const displayedEvaluatedRanges = useMemo(
    () => resolveRangeSectionDisplay(evaluatedRanges, committedIndexesByRange, holdingInlineLayout, pages.length),
    [evaluatedRanges, committedIndexesByRange, holdingInlineLayout, pages.length],
  );
  const displayedRangeHighlightsByPage = useMemo(() => {
    const membership = new Map<string, PdfRangeHighlight[]>();
    displayedEvaluatedRanges.forEach((row, groupIndex) => {
      const tone = pdfRangeTone(groupIndex);
      const fileName = row.name || featureMessage(language, "pdf.messages.PdfOrganizePanel.unnamedRange");
      row.indexes.forEach((pageIndex) => {
        const pageId = pages[pageIndex]?.id;
        if (!pageId) return;
        membership.set(pageId, [...(membership.get(pageId) ?? []), { number: groupIndex + 1, fileName, tone }]);
      });
    });
    return membership;
  }, [displayedEvaluatedRanges, pages, language]);
  const displayedUnassignedPageIndexes = useMemo(() => {
    const assigned = new Set<number>();
    displayedEvaluatedRanges.forEach((row) => row.indexes.forEach((pageIndex) => assigned.add(pageIndex)));
    return pages.flatMap((_, index) => assigned.has(index) ? [] : [index]);
  }, [displayedEvaluatedRanges, pages]);
  const rangeSectionKey = rangeSectionsEnabled ? `${displayedEvaluatedRanges.map((row) => row.id).join("|")}${displayedUnassignedPageIndexes.length ? "|u" : ""}` : "";
  const quickSplitBoundaryIndexes = useMemo(() => pages.flatMap((page, index) => quickSplitOpen && splitAfterPageIds.has(page.id) ? [index] : []), [pages, quickSplitOpen, splitAfterPageIds]);
  const quickSplitPreviewByPage = useMemo(() => {
    const previews = new Map<string, { number: number; fileName: string; tone: PdfRangeTone }>();
    if (!quickSplitOpen) return previews;
    const trim = featureMessage(language, "pdf.messages.PdfOrganizePanel.split");
    splitPdfPageRanges(pages.length, quickSplitBoundaryIndexes).forEach((group, groupIndex) => {
      const number = groupIndex + 1;
      const fileName = `${trim}-${String(number).padStart(2, "0")}`;
      const tone = pdfRangeTone(groupIndex);
      group.forEach((pageIndex) => {
        const pageId = pages[pageIndex]?.id;
        if (pageId) previews.set(pageId, { number, fileName, tone });
      });
    });
    return previews;
  }, [quickSplitOpen, pages, quickSplitBoundaryIndexes, language]);
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  const evaluatedRangesRef = useRef(evaluatedRanges);
  evaluatedRangesRef.current = evaluatedRanges;
  const rangeRowsRef = useRef(rangeRows);
  rangeRowsRef.current = rangeRows;
  const selectedPages = pages.filter((page) => selectedPageIds.has(page.id));
  const activeRange = evaluatedRanges.find((row) => row.id === activeRangeId) ?? evaluatedRanges[0];
  const activeRangeIndex = Math.max(0, evaluatedRanges.findIndex((row) => row.id === activeRange?.id));
  const activeRangeTone = pdfRangeTone(activeRangeIndex);
  let activeIndexes: number[] = [];
  try { if (activeRange) activeIndexes = parsePageRange(activeRange.range, pages.length, language); } catch { /* 입력 중인 범위는 아직 선택으로 표시하지 않습니다. */ }
  const activeRangeIndexes = new Set(activeIndexes);
  const rangesValid = evaluatedRanges.length > 0 && evaluatedRanges.every((row) => !row.error);
  const rangePageCount = groupMembership.size;
  const resultFileCount = outputMode === "merged" ? (selectedPages.length ? 1 : 0) : outputMode === "ranges" ? (rangesValid ? rangeRows.length : 0) : selectedPages.length;
  const singleFileOutput = outputMode === "merged" || resultFileCount === 1;

  // Organize protection: sources present. Safe only
  // on the five organize paths (exact set, no scope-prefix OR). The wording
  // is format-aware and true for every guarded destination: a single PDF result
  // survives only via the finish handoff, a ZIP result never does.
  useUnsavedWorkGuard("pdf-organize", sources.length > 0 || inspecting, {
    kind: "files",
    scopePath: "/tools/pdf-editor",
    safePaths: [...PDF_ORGANIZE_SAFE_PATHS],
    messageKey: download.result
      ? singleFileOutput
        ? "pdf.messages.PdfEditorPage.unsavedOrganizeWithResult"
        : "pdf.messages.PdfEditorPage.unsavedOrganizeWithZipResult"
      : "pdf.messages.PdfEditorPage.unsavedOrganize",
  });

  const handoffRollback = useRef<{ generation: number; signal: AbortSignal; controller: AbortController; files: File[] } | null>(null);
  const pendingInputs = useRef<File[]>([]);
  const inputTask = useRef<Promise<void>>(Promise.resolve());
  const inputHandler = useRef<((files: File[]) => Promise<void>) | undefined>(undefined);
  const resumeGeneration = useRef(0);
  const activeController = useRef<AbortController | undefined>(undefined);
  const focusAfterLoad = useRef<"delete" | "rotate" | undefined>(undefined);
  const direct = usePdfOrganize(preset, pdfOrganizeDirty({ sources, pages, inspecting, status: operation.status, result: download.result }), next => {
    const resume = pendingInputs.current;
    const generation = ++resumeGeneration.current;
    activeController.current?.abort();
    if (resume.length) void inputTask.current.then(() => { if (generation === resumeGeneration.current) void inputHandler.current?.(resume); });
    setInspecting(false);
    operation.reset();
    // Mount-time only (a fresh mount never holds a panel result, and
    // post-mount applies go through the dirty-confirm path instead), so no
    // parent notification here — an adopted slot must survive the mount.
    download.clearResult();
    setResultFile(undefined);
    setError("");
    setOutputMode(next?.outputMode ?? "merged");
    if (next?.outputMode === "ranges") setMovePageIds(new Set());
    setQuickSplitOpen(next?.quickSplit ?? false);
    if (next?.purpose === "split" && pages.length) setRangeRows(current => current.some(row => row.range.trim()) ? current : [{ ...current[0], range: compactPdfPageRange(pages.map((_, index) => index)), pageIds: pages.map(page => page.id), orderIds: undefined }]);
    focusAfterLoad.current = next?.postLoadFocus;
  });
  useEffect(() => () => { resumeGeneration.current += 1; activeController.current?.abort(); }, []);
  useEffect(() => {
    if (locked || !pages.length || !focusAfterLoad.current) return;
    const target = gridRef.current?.querySelector<HTMLButtonElement>(`[data-page-action="${focusAfterLoad.current}"]`);
    if (target) { target.focus(); focusAfterLoad.current = undefined; }
  }, [locked, pages.length, direct.acceptedPreset]);
  useEffect(() => { sourcesRef.current = sources; }, [sources]);
  useEffect(() => () => { sourcesRef.current.forEach((source) => { void releasePdf(source.file); }); }, []);

  useEffect(() => {
    if (outputMode === "ranges") return;
    const indexes = pages.flatMap((page, index) => selectedPageIds.has(page.id) ? [index] : []);
    setSelectionRange(compactPdfPageRange(indexes, true));
  }, [outputMode, pages, selectedPageIds]);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 820px)");
    const update = () => {
      setMobileWorkspace(query.matches);
      if (!query.matches) setMobileWorkspaceOpen(false);
    };
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (!mobileWorkspaceOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const frame = requestAnimationFrame(() => mobileWorkspaceCloseRef.current?.focus());
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeMobileOutputWorkspace();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = Array.from(mobileWorkspaceRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])') ?? []);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable.at(-1)!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      cancelAnimationFrame(frame);
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [mobileWorkspaceOpen]);

  useEffect(() => {
    if (rangeRows.some((row) => row.id === activeRangeId)) return;
    if (rangeRows[0]) setActiveRangeId(rangeRows[0].id);
  }, [activeRangeId, rangeRows]);

  useEffect(() => {
    if (inlineEditingRangeId === null) return;
    const beginPointerGesture = () => {
      cancelPendingBlurFrame();
      pointerBlurWindowRef.current = true;
    };
    const clearPointerGesture = () => {
      pointerBlurWindowRef.current = false;
    };
    const finishPointerGesture = () => {
      cancelPendingBlurFrame();
      pendingBlurFrameRef.current = requestAnimationFrame(() => {
        pendingBlurFrameRef.current = null;
        flushDeferredInlineBlur();
      });
    };
    const flushNow = () => flushDeferredInlineBlur();
    window.addEventListener("pointerdown", beginPointerGesture, true);
    window.addEventListener("mousedown", beginPointerGesture, true);
    window.addEventListener("keydown", clearPointerGesture, true);
    window.addEventListener("mouseup", finishPointerGesture, true);
    window.addEventListener("click", flushNow);
    window.addEventListener("pointercancel", flushNow, true);
    window.addEventListener("blur", flushNow);
    return () => {
      window.removeEventListener("pointerdown", beginPointerGesture, true);
      window.removeEventListener("mousedown", beginPointerGesture, true);
      window.removeEventListener("keydown", clearPointerGesture, true);
      window.removeEventListener("mouseup", finishPointerGesture, true);
      window.removeEventListener("click", flushNow);
      window.removeEventListener("pointercancel", flushNow, true);
      window.removeEventListener("blur", flushNow);
      cancelPendingBlurFrame();
    };
  }, [cancelPendingBlurFrame, flushDeferredInlineBlur, inlineEditingRangeId]);

  useEffect(() => {
    if (holdingInlineLayout) return;
    const next = snapshotRangeIndexes(evaluatedRanges, pages.length);
    setCommittedIndexesByRange((current) => rangeIndexSnapshotsEqual(current, next) ? current : next);
  }, [evaluatedRanges, holdingInlineLayout, pages.length]);

  useEffect(() => {
    if (!download.result) return;
    const frame = requestAnimationFrame(() => downloadResultRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [download.result]);

  useEffect(() => {
    if (download.result) {
      hadDownloadResultRef.current = true;
      return;
    }
    if (!hadDownloadResultRef.current) return;
    hadDownloadResultRef.current = false;
    operation.reset();
  }, [download.result, operation.reset]);

  useEffect(() => {
    const grid = gridRef.current;
    if (!grid || locked || quickSplitOpen) return;
    const instances: Sortable[] = [];
    const createPageSortable = (container: HTMLElement, options: { group?: string; fileGroups?: boolean }) => Sortable.create(container, {
      ...(options.group ? { group: options.group } : {}),
      animation: 170,
      handle: options.fileGroups ? ".pdf-file-drag-handle" : ".pdf-drag-handle",
      draggable: options.fileGroups ? ".pdf-file-group" : ".pdf-page-card",
      ghostClass: "pdf-insertion-marker",
      delay: 120,
      delayOnTouchOnly: true,
      fallbackTolerance: 4,
      onStart: ({ item }) => {
        const state = dragStateRef.current;
        const id = item.dataset.pageId ?? item.dataset.sourceId;
        if (!id) return;
        const moving = options.fileGroups || state.outputMode === "ranges" || !state.movePageIds.has(id) ? new Set([id]) : new Set(state.movePageIds);
        dragIdsRef.current = moving;
        const count = options.fileGroups ? state.sourceGroups.find(group => group.id === id)?.pages.length ?? 0 : moving.size;
        setDragPageCount(count);
        // The browser drag image may be a single card; mark all members and the insertion placeholder.
        grid.querySelectorAll<HTMLElement>(".pdf-page-card, .pdf-file-group").forEach((element) => {
          if (moving.has(element.dataset.pageId ?? element.dataset.sourceId ?? "")) element.classList.add("pdf-moving-member");
        });
      },
      onEnd: ({ item, from, to, oldIndex, newIndex }) => {
        setDragPageCount(0);
        grid.querySelectorAll(".pdf-moving-member").forEach((element) => element.classList.remove("pdf-moving-member"));
        if (oldIndex === undefined || newIndex === undefined || (from === to && oldIndex === newIndex)) return;
        const moving = dragIdsRef.current;
        const targetContainer = to as HTMLElement;
        let next = item.nextElementSibling as HTMLElement | null;
        while (next && moving.has(next.dataset.pageId ?? next.dataset.sourceId ?? "")) next = next.nextElementSibling as HTMLElement | null;
        let beforeId = next?.dataset.pageId ?? next?.dataset.sourceId;
        if (!beforeId) {
          let previous: Element | null = item.previousElementSibling;
          while (previous && moving.has((previous as HTMLElement).dataset.pageId ?? (previous as HTMLElement).dataset.sourceId ?? "")) previous = previous.previousElementSibling;
          const previousId = previous ? (previous as HTMLElement).dataset.pageId ?? (previous as HTMLElement).dataset.sourceId : undefined;
          if (previousId) {
            const currentPages = pagesRef.current;
            const remainingIndex = currentPages.findIndex(page => page.id === previousId);
            if (remainingIndex >= 0) {
              let nextAfter = remainingIndex + 1;
              while (nextAfter < currentPages.length && moving.has(currentPages[nextAfter].id)) nextAfter += 1;
              beforeId = currentPages[nextAfter]?.id;
            }
          }
        }
        const fromSection = (from as HTMLElement).closest<HTMLElement>("[data-range-section-id]")?.dataset.rangeSectionId;
        const toSection = targetContainer.closest<HTMLElement>("[data-range-section-id]")?.dataset.rangeSectionId;
        restoreSortableDom(item as HTMLElement, from as HTMLElement, oldIndex);
        const currentPages = pagesRef.current;
        const nextPages = options.fileGroups || groupByFile
          ? movePdfItemsById(groupPdfPagesBySource(currentPages), moving, beforeId).flatMap(group => group.pages)
          : movePdfItemsById(currentPages, moving, beforeId);
        setPages(nextPages);
        if (rangeSectionsEnabled && fromSection !== toSection && toSection) {
          const rows = rangeRowsRef.current;
          const evaluated = evaluatedRangesRef.current;
          const targetRowExists = rows.some(row => row.id === toSection);
          setRangeRows(current => reassignRowsAfterCrossSectionDrag(current, evaluated, currentPages, nextPages, moving, toSection));
          if (targetRowExists) setActiveRangeId(toSection);
        }
        invalidateResult();
      },
    });
    if (groupByFile) {
      instances.push(createPageSortable(grid, { fileGroups: true }));
    } else if (rangeSectionsEnabled) {
      grid.querySelectorAll<HTMLElement>(".pdf-range-section-grid").forEach((sectionGrid) => {
        instances.push(createPageSortable(sectionGrid, { group: "pdf-range-sections" }));
      });
    } else {
      instances.push(createPageSortable(grid, {}));
    }
    sortableInstancesRef.current = instances;
    return () => {
      instances.forEach((instance) => instance.destroy());
      if (sortableInstancesRef.current === instances) sortableInstancesRef.current = [];
    };
  }, [invalidateResult, locked, pages.length, quickSplitOpen, groupByFile, rangeSectionsEnabled, rangeSectionKey]);

  useEffect(() => {
    sortableInstancesRef.current.forEach((instance) => instance.option("disabled", holdingInlineLayout));
  }, [holdingInlineLayout, invalidateResult, locked, pages.length, quickSplitOpen, groupByFile, rangeSectionsEnabled, rangeSectionKey]);

  const acquireInput = async (nextFiles: File[], context?: IntakeContext): Promise<DeliveryResult | undefined> => {
    const incoming = nextFiles.filter((file) => !sources.some((source) => source.file === file));
    if (!incoming.length || context?.signal.aborted) return;
    const generation = ++resumeGeneration.current;
    if (!context) setError("");
    activeController.current?.abort();
    if (!context) pendingInputs.current = incoming;
    const controller = new AbortController();
    activeController.current = controller;
    handoffRollback.current = context ? { generation, signal: context.signal, controller, files: incoming } : null;
    const isCurrent = () => !controller.signal.aborted && !context?.signal.aborted && generation === resumeGeneration.current;
    const abort = () => controller.abort();
    context?.signal.addEventListener("abort", abort, { once: true });
    setInspecting(true);
    if (!context) invalidateResult();
    operation.start(featureMessage(language, "pdf.messages.PdfOrganizePanel.checkingPagesInPdfs", { p0: incoming.length }));
    const addedSources: PdfSourceFile[] = [];
    const addedPages: PdfPageItem[] = [];
    const rejected: DeliveryResult["rejected"] = [];
    try {
      for (let index = 0; index < incoming.length; index += 1) {
        const file = incoming[index];
        if (!isCurrent()) return;
        try {
          if (context ? !acceptsFile("pdf-organize", file) : !file.name.toLowerCase().endsWith(".pdf")) throw new Error(featureMessage(language, "pdf.messages.PdfOrganizePanel.onlyPdfFilesCanBeAdded", { p0: file.name }));
          operation.update(8 + (index / incoming.length) * 82, featureMessage(language, "pdf.messages.PdfOrganizePanel.checkingPagesIn", { p0: index + 1, p1: incoming.length, p2: file.name }));
          const inspected = await inspectPdf(file, language, { requirePdfLibCompatibility: true, signal: controller.signal });
          if (!isCurrent()) { void releasePdf(file); return; }
          const sourceId = createLocalId("pdf");
          addedSources.push({ id: sourceId, file, pageCount: inspected.pageCount });
          for (let pageIndex = 0; pageIndex < inspected.pageCount; pageIndex += 1) {
            addedPages.push({ id: createLocalId("page"), sourceId, sourceName: file.name, sourcePageIndex: pageIndex, rotation: 0 });
          }
        } catch (reason) {
          void releasePdf(file);
          if (!isCurrent()) return;
          if (!context) throw reason;
          rejected.push({ file, reasonCode: "unreadable-document" });
        }
      }
      if (!isCurrent()) return;
      if (!addedSources.length) {
        operation.reset();
        return { status: "rejected", accepted: [], rejected };
      }
      if (context) { setError(""); invalidateResult(); }
      focusAfterLoad.current = direct.acceptedPreset?.postLoadFocus;
      setSources((current) => [...current, ...addedSources]);
      setPages((current) => [...current, ...addedPages]);
      if (direct.acceptedPreset?.purpose === "split") setRangeRows(current => current.some(row => row.range.trim()) ? current : [{ ...current[0], range: compactPdfPageRange([...pages, ...addedPages].map((_, index) => index)), pageIds: [...pages, ...addedPages].map(page => page.id), orderIds: undefined }]);
      setSelectedPageIds((current) => new Set([...current, ...addedPages.map((page) => page.id)]));
      operation.succeed(featureMessage(language, "pdf.messages.PdfOrganizePanel.addedAndSelectedAllPages", { p0: addedPages.length }));
      if (!context && handoff.notReceived) handoff.dismiss();
      if (context) {
        if (addedSources.length) setUnsavedWork("pdf-organize", {
          hasWork: true, kind: "files", scopePath: "/tools/pdf-editor",
          safePaths: [...PDF_ORGANIZE_SAFE_PATHS], messageKey: "pdf.messages.PdfEditorPage.unsavedOrganize",
        });
        return { status: rejected.length ? (addedSources.length ? "partial" : "rejected") : "accepted", accepted: addedSources.map(source => source.file), rejected };
      }
    } catch (reason) {
      addedSources.forEach((source) => { void releasePdf(source.file); });
      if (!isCurrent()) return;
      const message = reason instanceof Error ? reason.message : featureMessage(language, "pdf.messages.PdfOrganizePanel.unableToReadThePdfFiles");
      setError(message);
      operation.fail(message);
    } finally {
      context?.signal.removeEventListener("abort", abort);
      if (handoffRollback.current?.generation === generation) handoffRollback.current = null;
      if (!isCurrent()) addedSources.forEach(source => { void releasePdf(source.file); });
      if (isCurrent() && activeController.current === controller) { setInspecting(false); if (!context) pendingInputs.current = []; }
    }
  };

  const handleFiles = (files: File[]) => {
    const task = acquireInput(files).then(() => {});
    inputTask.current = task;
    return task;
  };
  inputHandler.current = handleFiles;

  const handoff = useHandoffReceiver("pdf-organize", {
    kind: "inspection",
    receive: async (entry, context) => await acquireInput(entry.files, context)
      ?? { status: "cancelled", accepted: [], rejected: [] },
    invalidate: () => {
      const rollback = handoffRollback.current;
      if (!rollback?.signal.aborted) return;
      handoffRollback.current = null;
      if (rollback.generation !== resumeGeneration.current) return;
      resumeGeneration.current++;
      rollback.controller.abort();
      rollback.files.forEach(file => { void releasePdf(file); });
      if (activeController.current === rollback.controller) {
        activeController.current = undefined; setInspecting(false); operation.reset();
      }
      // Sources/pages/selection and pre-existing pending input were never
      // committed by this handoff. Keep them and the old generated result.

    },
  });
  const downloadReceived = () => {
    for (const file of handoff.recoveryFiles) {
      const url = URL.createObjectURL(file);
      const anchor = document.createElement("a"); anchor.href = url; anchor.download = file.name;
      document.body.append(anchor); anchor.click(); anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    }
    setTimeout(() => handoff.dismiss(), 0);
  };

  // [① 정리로 돌아가기]: files handed back from finish are acquired once
  // through the normal input path.
  const initialFilesConsumedRef = useRef(false);
  useEffect(() => {
    if (!initialFiles?.length || initialFilesConsumedRef.current) return;
    initialFilesConsumedRef.current = true;
    onInitialFilesConsumed?.();
    void handleFiles(initialFiles);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFiles]);

  const removeSource = (index: number) => {
    if (locked) return;
    const source = sources[index];
    if (!source) return;
    const removedIds = new Set(pages.filter((page) => page.sourceId === source.id).map((page) => page.id));
    setSources((current) => current.filter((_, currentIndex) => currentIndex !== index));
    setPages((current) => current.filter((page) => page.sourceId !== source.id));
    setSelectedPageIds((current) => new Set([...current].filter((id) => !removedIds.has(id))));
    setMovePageIds((current) => new Set([...current].filter((id) => !removedIds.has(id))));
    setSplitAfterPageIds((current) => new Set([...current].filter((id) => !removedIds.has(id))));
    void releasePdf(source.file);
    invalidateResult();
  };

  const outputOptions = () => ({
    watermarkText,
    pageNumbers,
    outlines: { enabled: bookmarksEnabled, pageMode: bookmarkPageMode, titles: bookmarkTitles },
    a4Fit: { enabled: a4FitEnabled, landscapeMode: a4LandscapeMode },
  });

  const exportPdf = async () => {
    activeController.current?.abort();
    const controller = new AbortController();
    activeController.current = controller;
    const update = (...args: Parameters<typeof operation.update>) => { if (!controller.signal.aborted) operation.update(...args); };
    setError("");
    invalidateResult();
    operation.start(featureMessage(language, "pdf.messages.PdfOrganizePanel.checkingSelectedPagesOrderAndRotations"));
    try {
      const sourceFiles = sources.map((source) => ({ id: source.id, file: source.file }));
      const archiveName = normalizeOutputName(outputName, featureMessage(language, "pdf.messages.PdfOrganizePanel.worklazyPdfEdited"));
      if (outputMode === "merged") {
        if (!selectedPages.length) throw new Error(featureMessage(language, "pdf.messages.PdfOrganizePanel.selectPagesToSaveInOnePdf"));
        let output: PdfWorkerResult;
        if (imageCompression) {
          const compressedImages = await mapWithConcurrency(selectedPages, 4, async (page, index) => {
            const source = sources.find((candidate) => candidate.id === page.sourceId);
            if (!source) throw new Error(featureMessage(language, "pdf.messages.PdfOrganizePanel.theSourcePageCouldNotBeFound"));
            update(5 + (index / selectedPages.length) * 55, featureMessage(language, "pdf.messages.PdfOrganizePanel.renderingCompressedPage", { p0: index + 1, p1: selectedPages.length }));
            return renderPdfPageAsJpeg(source.file, page.sourcePageIndex, page.rotation, language, controller.signal);
          });
          if (bookmarksEnabled || a4FitEnabled) {
            const rawCompressed = await imagesToPdf(
              compressedImages,
              "image",
              archiveName,
              (value, message) => update(60 + value * 0.2, message),
              language,
              { imagesAlreadyNormalized: true },
              controller.signal,
            );
            output = await finalizeCompressedPdf(
              rawCompressed.buffer,
              selectedPages.map((page, index) => ({ sourceId: page.sourceId, pageIndex: index, rotation: 0 })),
              sources.map((source) => ({ id: source.id, name: source.file.name })),
              archiveName,
              (value, message) => update(80 + value * 0.2, message),
              language,
              outputOptions(),
              controller.signal,
            );
          } else {
            output = await imagesToPdf(
              compressedImages,
              "image",
              archiveName,
              update,
              language,
              { watermarkText, pageNumbers, imagesAlreadyNormalized: true },
              controller.signal,
            );
          }
        } else {
          output = await mergePdfPages(sourceFiles, selectedPages.map(toPagePlan), archiveName, update, language, outputOptions(), controller.signal);
        }
        if (controller.signal.aborted) return;
        download.makeResult(output);
        const resultBlob = new Blob([output.buffer], { type: output.mimeType });
        setResultFile(singleFileOutput ? new File([resultBlob], output.fileName, { type: output.mimeType }) : undefined);
        // The parent keeps the original PDF Blob for the finish handoff.
        onResultProduced({ blob: resultBlob, name: output.fileName, outputMode });
        operation.succeed(featureMessage(language, "pdf.messages.PdfOrganizePanel.createdOnePdfFromSelectedPages", { p0: selectedPages.length }));
        return;
      }

      let groups: Array<{ fileName: string; pages: ReturnType<typeof toPagePlan>[] }>;
      if (outputMode === "ranges") {
        if (!rangesValid) throw new Error(featureMessage(language, "pdf.messages.PdfOrganizePanel.checkTheFileNamesAndPageRanges"));
        groups = evaluatedRanges.map((row) => ({ fileName: row.name, pages: row.indexes.map((index) => toPagePlan(pages[index])) }));
      } else {
        if (!selectedPages.length) throw new Error(featureMessage(language, "pdf.messages.PdfOrganizePanel.selectPagesToSaveAsSeparatePdfs"));
        groups = selectedPages.map((page) => {
          const position = pages.findIndex((candidate) => candidate.id === page.id) + 1;
          return { fileName: `${archiveName}-${String(position).padStart(3, "0")}`, pages: [toPagePlan(page)] };
        });
      }
      if (groups.length === 1) groups[0].fileName = archiveName;
      const output = await exportPdfGroups(sourceFiles, groups, archiveName, update, language, outputOptions(), controller.signal);
      if (controller.signal.aborted) return;
      download.makeResult(output);
      const resultBlob = new Blob([output.buffer], { type: output.mimeType });
      setResultFile(singleFileOutput ? new File([resultBlob], output.fileName, { type: output.mimeType }) : undefined);
      onResultProduced({ blob: resultBlob, name: output.fileName, outputMode });
      operation.succeed(featureMessage(language, "pdf.messages.PdfOrganizePanel.createdPdfsAndPackedThemIntoAZip", { p0: groups.length }));
    } catch (reason) {
      if (controller.signal.aborted) return;
      const message = reason instanceof Error ? reason.message : featureMessage(language, "pdf.messages.PdfOrganizePanel.unableToCreateThePdfOutput");
      setError(message);
      operation.fail(message);
      if (mobileWorkspace) setMobileWorkspaceOpen(true);
    }
  };

  const applySelectionRange = (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (locked) return;
    try {
      const indexes = parsePageRange(selectionRange, pages.length, language);
      setSelectedPageIds(new Set(indexes.map((index) => pages[index].id)));
      setMovePageIds(new Set(indexes.map((index) => pages[index].id)));
      setSelectionError("");
      setError("");
      invalidateResult();
    } catch (reason) {
      setSelectionError(reason instanceof Error ? reason.message : featureMessage(language, "pdf.messages.PdfOrganizePanel.checkThePageRangeToSelect"));
    }
  };

  const updateRangeRow = (id: string, field: "name" | "range", value: string) => {
    setRangeRows((current) => current.map((row) => row.id === id ? field === "range" ? rangeRowWithPages(row, value, pages, language) : { ...row, name: value } : row));
    setActiveRangeId(id);
    invalidateResult();
  };

  const removePage = (id: string) => {
    if (locked) return;
    setPages((current) => current.filter((page) => page.id !== id));
    setSelectedPageIds((current) => { const next = new Set(current); next.delete(id); return next; });
    setMovePageIds((current) => { const next = new Set(current); next.delete(id); return next; });
    setSplitAfterPageIds((current) => { const next = new Set(current); next.delete(id); return next; });
    invalidateResult();
  };

  const rotatePage = (id: string) => {
    if (locked) return;
    setPages((current) => current.map((page) => page.id === id ? { ...page, rotation: normalizeRotation(page.rotation + 90) } : page));
    invalidateResult();
  };

  const movePage = (index: number, direction: -1 | 1) => {
    if (locked || groupByFile) return;
    const nextIndex = index + direction;
    if (nextIndex < 0 || nextIndex >= pages.length) return;
    setPages((current) => movePdfItemsById(current, new Set([current[index].id]), current[direction < 0 ? nextIndex : nextIndex + 1]?.id));
    invalidateResult();
  };

  const setMode = (mode: OutputMode) => {
    if (mode === "ranges") {
      const selectedIndexes = pages.flatMap((page, index) => selectedPageIds.has(page.id) ? [index] : []);
      const selectedRange = compactPdfPageRange(selectedIndexes, true);
      setRangeRows((current) => current.some((row) => row.range.trim())
        ? current
        : [{ ...(current[0] ?? createRangeRow(1, language)), range: selectedRange, pageIds: pages.filter(page => selectedPageIds.has(page.id)).map(page => page.id), orderIds: undefined }]);
      setMovePageIds(new Set());
    }
    setQuickSplitOpen(false);
    setSplitAfterPageIds(new Set());
    setOutputMode(mode);
    setSelectionError("");
    setError("");
    invalidateResult();
  };

  const selectAllPages = () => {
    setSelectedPageIds(new Set(pages.map((page) => page.id)));
    setMovePageIds(new Set(pages.map((page) => page.id)));
    setSelectionError("");
    invalidateResult();
  };

  const clearPageSelection = () => {
    setSelectedPageIds(new Set());
    setMovePageIds(new Set());
    setSelectionError("");
    invalidateResult();
  };

  const togglePageSelection = (id: string, selected: boolean, extend: boolean) => {
    const affectedIds = extend ? pageIdsBetweenAnchor(pages, selectionAnchorsRef.current.get("single"), id) : [id];
    setSelectedPageIds((current) => setItemsSelected(current, affectedIds, selected));
    setMovePageIds((current) => setItemsSelected(current, affectedIds, selected));
    selectionAnchorsRef.current.set("single", id);
    setSelectionError("");
    invalidateResult();
  };

  const addRange = () => {
    const row = createRangeRow(rangeRows.length + 1, language);
    row.name = uniqueRangeName(rangeRowsRef.current, language);
    setRangeRows((current) => [...current, row]);
    setActiveRangeId(row.id);
    invalidateResult();
  };

  const addUnassignedRange = () => {
    if (locked) return;
    const indexes = unassignedPageIndexes;
    if (!indexes.length) return;
    const row = createRangeRow(rangeRows.length + 1, language);
    row.name = uniqueRangeName(rangeRowsRef.current, language);
    row.range = compactPdfPageRange(indexes);
    row.pageIds = indexes.map((index) => pagesRef.current[index]?.id).filter((id): id is string => Boolean(id));
    row.orderIds = undefined;
    setRangeRows((current) => [...current, row]);
    setActiveRangeId(row.id);
    invalidateResult();
  };

  const mergeRangeWithPrevious = (id: string) => {
    if (locked) return;
    const rows = rangeRowsRef.current;
    const index = rows.findIndex((row) => row.id === id);
    if (index <= 0) return;
    const previous = rows[index - 1];
    const current = rows[index];
    const evaluated = evaluatedRangesRef.current;
    const mergedIndexes = mergePdfRangeIndexes(collectRangeRowPageIndexes(previous, evaluated[index - 1], pagesRef.current), collectRangeRowPageIndexes(current, evaluated[index], pagesRef.current));
    const mergedRow: RangeRow = {
      ...previous,
      range: compactPdfPageRange(mergedIndexes),
      pageIds: mergedIndexes.map((pageIndex) => pagesRef.current[pageIndex]?.id).filter((pageId): pageId is string => Boolean(pageId)),
      orderIds: pagesRef.current.map((page) => page.id),
    };
    setRangeRows(rows.filter((row) => row.id !== id).map((row) => row.id === previous.id ? mergedRow : row));
    if (inlineEditingRangeId === id) setInlineEditingRangeId(null);
    setActiveRangeId(previous.id);
    setError("");
    invalidateResult();
  };

  const removeRange = (id: string) => {
    if (rangeRows.length === 1) return;
    const removedIndex = rangeRows.findIndex((row) => row.id === id);
    const nextRows = rangeRows.filter((row) => row.id !== id);
    setRangeRows(nextRows);
    if (inlineEditingRangeId === id) setInlineEditingRangeId(null);
    if (activeRangeId === id) setActiveRangeId(nextRows[Math.min(Math.max(removedIndex, 0), nextRows.length - 1)]?.id ?? "");
    selectionAnchorsRef.current.delete(id);
    invalidateResult();
  };

  const toggleRangePage = (id: string, selected: boolean, extend: boolean, sectionRowId?: string) => {
    const targetRowId = sectionRowId ?? activeRangeId;
    const row = rangeRows.find((candidate) => candidate.id === targetRowId) ?? rangeRows[0];
    if (!row) return;
    let indexes: number[] = [];
    try { indexes = parsePageRange(row.range, pages.length, language); } catch { /* 빈 범위는 체크한 페이지부터 구성합니다. */ }
    const pageIndex = pages.findIndex((page) => page.id === id);
    if (pageIndex < 0) return;
    const affectedIds = extend ? pageIdsBetweenAnchor(pages, selectionAnchorsRef.current.get(row.id), id) : [id];
    const affectedIndexes = affectedIds.map((pageId) => pages.findIndex((page) => page.id === pageId)).filter((index) => index >= 0);
    const nextIndexes = [...indexes];
    for (const index of affectedIndexes) {
      const position = nextIndexes.indexOf(index);
      if (selected && position < 0) nextIndexes.push(index);
      if (!selected && position >= 0) nextIndexes.splice(position, 1);
    }
    setInlineEditingRangeId(null);
    setRangeRows((current) => current.map((candidate) => candidate.id === row.id ? { ...candidate, range: compactPdfPageRange(nextIndexes), pageIds: nextIndexes.map(index => pages[index].id), orderIds: undefined } : candidate));
    selectionAnchorsRef.current.set(row.id, id);
    setActiveRangeId(row.id);
    setError("");
    invalidateResult();
  };

  const setActiveRangePages = (selected: boolean) => {
    const row = rangeRows.find((candidate) => candidate.id === activeRangeId) ?? rangeRows[0];
    if (!row) return;
    setRangeRows((current) => current.map((candidate) => candidate.id === row.id ? { ...candidate, range: selected ? compactPdfPageRange(pages.map((_, index) => index)) : "", pageIds: selected ? pages.map(page => page.id) : [], orderIds: undefined } : candidate));
    selectionAnchorsRef.current.delete(row.id);
    invalidateResult();
  };

  const toggleSplitAfter = (id: string) => {
    setSplitAfterPageIds((current) => toggleSetItem(current, id));
  };

  const applyQuickBoundaries = (boundaryIndexes: readonly number[]) => {
    setSplitAfterPageIds(new Set(boundaryIndexes.map((index) => pagesRef.current[index]?.id).filter((id): id is string => Boolean(id))));
  };

  const startQuickSplit = () => {
    const boundaries = extractContinuousSplitBoundaries(pagesRef.current.length, evaluatedRangesRef.current.map((row) => row.error ? [] : row.indexes));
    applyQuickBoundaries(boundaries ?? []);
    setQuickSplitOpen(true);
  };

  const cancelQuickSplit = () => {
    setQuickSplitOpen(false);
    setSplitAfterPageIds(new Set());
  };

  const applyQuickSplit = () => {
    const boundaryIndexes = pages.flatMap((page, index) => splitAfterPageIds.has(page.id) ? [index] : []);
    const groups = splitPdfPageRanges(pages.length, boundaryIndexes);
    const nextRows = groups.map((indexes, index) => ({
      id: rangeRows[index]?.id ?? createLocalId("pdf-range"),
      name: `${featureMessage(language, "pdf.messages.PdfOrganizePanel.split")}-${String(index + 1).padStart(2, "0")}`,
      range: compactPdfPageRange(indexes),
      pageIds: indexes.map(index => pages[index].id),
    }));
    setRangeRows(nextRows);
    setActiveRangeId(nextRows[0]?.id ?? "");
    cancelQuickSplit();
    setError("");
    invalidateResult();
  };

  const focusRange = (row: EvaluatedRangeRow | undefined, rowId: string) => {
    if (locked) return;
    setActiveRangeId(rowId);
    requestAnimationFrame(() => {
      const section = gridRef.current?.querySelector<HTMLElement>(`[data-range-section-id="${rowId}"]`);
      if (section) { section.scrollIntoView({ behavior: "smooth", block: "start" }); return; }
      const firstIndex = row?.indexes[0];
      const firstId = firstIndex !== undefined ? pagesRef.current[firstIndex]?.id : undefined;
      const card = firstId ? gridRef.current?.querySelector<HTMLElement>(`[data-page-id="${firstId}"]`) : null;
      card?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  };

  const focusUnassigned = () => {
    requestAnimationFrame(() => {
      const section = gridRef.current?.querySelector<HTMLElement>('[data-testid="pdf-unassigned-section"]');
      if (section) { section.scrollIntoView({ behavior: "smooth", block: "start" }); return; }
      const firstIndex = unassignedPageIndexes[0];
      const firstId = pagesRef.current[firstIndex]?.id;
      const card = firstId ? gridRef.current?.querySelector<HTMLElement>(`[data-page-id="${firstId}"]`) : null;
      card?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  };

  const saveSingleRange = async (row: EvaluatedRangeRow) => {
    if (locked || row.error || !row.indexes.length || quickSplitOpen) return;
    activeController.current?.abort();
    const controller = new AbortController();
    activeController.current = controller;
    const update = (...args: Parameters<typeof operation.update>) => { if (!controller.signal.aborted) operation.update(...args); };
    setError("");
    const rangeLabel = row.name || featureMessage(language, "pdf.messages.PdfOrganizePanel.unnamedRange");
    const rawName = rangeRowsRef.current.length === 1 ? outputName : row.name;
    const fileName = normalizeOutputName(rawName, featureMessage(language, "pdf.messages.PdfOrganizePanel.worklazyPdfEdited"));
    operation.start(featureMessage(language, "pdf.messages.PdfOrganizePanel.creatingRangePdf", { p0: rangeLabel }));
    try {
      const sourceFiles = sources.map((source) => ({ id: source.id, file: source.file }));
      const output = await mergePdfPages(sourceFiles, row.indexes.map((index) => toPagePlan(pages[index])), fileName, update, language, outputOptions(), controller.signal);
      if (controller.signal.aborted) return;
      downloadRetainedPdf(new Blob([output.buffer], { type: output.mimeType }), output.fileName);
      operation.succeed(featureMessage(language, "pdf.messages.PdfOrganizePanel.savedRangePdf", { p0: output.fileName }));
    } catch (reason) {
      if (controller.signal.aborted) return;
      const message = reason instanceof Error ? reason.message : featureMessage(language, "pdf.messages.PdfOrganizePanel.unableToCreateThePdfOutput");
      setError(message);
      operation.fail(message);
    }
  };

  function openMobileOutputWorkspace() {
    setMobileWorkspaceOpen(true);
  }

  function closeMobileOutputWorkspace() {
    setMobileWorkspaceOpen(false);
    requestAnimationFrame(() => mobileWorkspaceTriggerRef.current?.focus());
  }

  const latestResult = useRef(download.result); latestResult.current = download.result;
  const sendResult = async (receiverId: "pdf-to-document" | "pdf-to-image") => {
    const result = download.result;
    if (!result || !singleFileOutput) return;
    const generation = ++sendGeneration.current;
    setSendError(false);
    try {
      const blob = await (await fetch(result.url)).blob();
      if (blob.type !== "application/pdf" || latestResult.current !== result || generation !== sendGeneration.current) return;
      sender.send({ receiverId, entryPath: `/tools/pdf-converter/${receiverId}`, files: [new File([blob], result.fileName, { type: "application/pdf" })], origin: "generated", source: "pdf-organize" });
    } catch { if (generation === sendGeneration.current) setSendError(true); }
  };
  const exportDisabled = !pages.length || !resultFileCount || inspecting || operation.status === "running" || quickSplitOpen;
  const includedPageCount = outputMode === "ranges" ? rangePageCount : selectedPages.length;
  const createLabel = singleFileOutput
    ? featureMessage(language, "pdf.messages.PdfOrganizePanel.createPdf")
    : featureMessage(language, "pdf.messages.PdfOrganizePanel.createPdfZip");
  const creatingLabel = featureMessage(language, singleFileOutput
    ? "pdf.messages.PdfOrganizePanel.creatingPdf"
    : "pdf.messages.PdfOrganizePanel.creatingPdfZip", { p0: operation.progress });

  const activateRangeSection = (row: EvaluatedRangeRow, event: ReactMouseEvent<HTMLElement>) => {
    if (locked || quickSplitOpen) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("button, a, input, select, textarea, label, [role='button'], [role='dialog']")) return;
    setActiveRangeId(row.id);
    const pointerType = (event.nativeEvent as PointerEvent).pointerType;
    const coarsePointer = window.matchMedia("(pointer: coarse)").matches;
    if (!shouldFocusInlineRangeOnSectionClick({ pointerType, coarsePointer, empty: row.indexes.length === 0, error: Boolean(row.error) })) return;
    event.currentTarget.querySelector<HTMLInputElement>('[data-testid="pdf-range-section-range-input"]')?.focus({ preventScroll: true });
  };

  const renderPage = (page: PdfPageItem, index: number, toneOverride: PdfRangeTone | null = null, sectionRowId?: string) => {
    const source = sources.find((candidate) => candidate.id === page.sourceId);
    if (!source) return null;
    const pageEditingLocked = locked || quickSplitOpen;
    const inRanges = outputMode === "ranges";
    const sectionView = rangeSectionsEnabled && !quickSplitOpen;
    const highlightMap = rangeSectionsEnabled ? displayedRangeHighlightsByPage : rangeHighlightsByPage;
    const highlights = inRanges && !quickSplitOpen ? highlightMap.get(page.id) ?? [] : [];
    const previewRange = inRanges && quickSplitOpen ? quickSplitPreviewByPage.get(page.id) ?? null : null;
    const excluded = inRanges && !quickSplitOpen && highlights.length === 0;
    const editingTarget = inRanges && !quickSplitOpen && (sectionRowId !== undefined ? sectionRowId === activeRange?.id : activeRangeIndexes.has(index));
    const rangeTone = inRanges && !quickSplitOpen ? toneOverride ?? highlights[0]?.tone ?? null : null;
    const selected = inRanges
      ? !quickSplitOpen && (sectionView ? sectionRowId !== undefined : activeRangeIndexes.has(index))
      : selectedPageIds.has(page.id);
    const fileDividerName = sources.length > 1 && !groupByFile && firstPageIdBySource.get(page.sourceId) === page.id ? page.sourceName : undefined;
    return <PdfThumbnail key={page.id} item={page} file={source.file} outputIndex={index} totalItems={pages.length} selected={selected} groupNumbers={[]} rangeTone={rangeTone} rangeHighlights={highlights} excluded={excluded} editingTarget={editingTarget} previewRange={previewRange} fileDividerName={fileDividerName} draggable={!pageEditingLocked && !groupByFile} moveSelected={!inRanges && !groupByFile && movePageIds.has(page.id)} onSelect={locked || quickSplitOpen ? undefined : inRanges ? (selectedState, extend) => toggleRangePage(page.id, selectedState, extend, sectionRowId) : (selectedState, extend) => togglePageSelection(page.id, selectedState, extend)} onSplitAfter={inRanges && quickSplitOpen && index < pages.length - 1 ? () => toggleSplitAfter(page.id) : undefined} splitAfter={splitAfterPageIds.has(page.id)} onRotate={pageEditingLocked ? undefined : () => rotatePage(page.id)} onRemove={pageEditingLocked ? undefined : () => removePage(page.id)} onMove={pageEditingLocked || groupByFile ? undefined : (direction) => movePage(index, direction)} />;
  };

  return (
    <>
      {(handoff.notReceived || (handoff.result && handoff.recoveryFiles.length > 0)) && <UtilityNotice kind="warning" className="mb-4 flex-col items-start gap-2" role="status" data-pdf-handoff-recovery>
        <p>{handoff.recoveryFiles.length ? t("handoff.partial", { count: handoff.recoveryFiles.length }) : t("handoff.notReceived")}</p>
        {handoff.recoveryFiles.length > 0 && <ul className="max-w-full break-all text-sm">{handoff.recoveryFiles.map((file, index) => <li key={index}>{file.name}</li>)}</ul>}
        <div className="flex flex-wrap gap-2">
          {handoff.recoveryFiles.length > 0 && <Button type="button" variant="outline" onClick={downloadReceived}>{t("handoff.downloadReceived")}</Button>}
          <Button type="button" variant="outline" disabled={locked} onClick={() => intakeElementRef.current?.querySelector<HTMLInputElement>('input[type="file"]')?.click()}>{t("handoff.selectAgain")}</Button>
          <Button type="button" variant="ghost" onClick={() => handoff.dismiss()}>{t("handoff.close")}</Button>
        </div>
      </UtilityNotice>}
      <DirectEntryConfirmation open={direct.pending} onAccept={direct.accept} onReject={direct.reject} />
      {direct.acceptedPreset && <DirectEntryNotice purpose={direct.acceptedPreset.purpose} title={language === "ko" ? ({ merge: "PDF 합치기", split: "PDF 나누기", delete: "PDF 페이지 삭제", rotate: "PDF 페이지 회전" })[direct.acceptedPreset.purpose] : ({ merge: "Merge PDFs", split: "Split a PDF", delete: "Delete PDF pages", rotate: "Rotate PDF pages" })[direct.acceptedPreset.purpose]} description={language === "ko" ? ({ merge: "출력 설정에서 선택한 페이지를 하나의 PDF로 저장하세요.", split: "페이지 사이의 나누기 위치를 선택하세요. 선택 전에는 모든 페이지가 하나의 범위로 유지됩니다.", delete: "PDF를 넣고 첫 페이지의 삭제 버튼에서 지울 페이지를 선택하세요. 자동으로 삭제하지 않습니다.", rotate: "PDF를 넣고 첫 페이지의 회전 버튼에서 방향을 조정하세요. 자동으로 회전하지 않습니다." })[direct.acceptedPreset.purpose] : ({ merge: "Save the selected pages as one PDF using the output settings.", split: "Choose boundaries between pages. All pages stay in one range until you choose a boundary.", delete: "Add a PDF, then use the first page’s delete button. No pages are deleted automatically.", rotate: "Add a PDF, then use the first page’s rotate button. No pages are rotated automatically." })[direct.acceptedPreset.purpose]} />}
      <div className="pdf-workflow-grid grid grid-cols-[minmax(0,1fr)_290px] items-start gap-4 max-[820px]:grid-cols-1">
        <div>
          <SectionCard step={1} title={featureMessage(language, "pdf.messages.PdfOrganizePanel.addPdfs")} description={featureMessage(language, "pdf.messages.PdfOrganizePanel.loadEveryPageFromMultiplePdfsIntoOne")} className="">
            <div ref={intakeElementRef}><FileDropZone accept=".pdf,application/pdf" multiple files={sources.map((source) => source.file)} onFiles={handleFiles} disabled={locked} accent="violet" hint={featureMessage(language, "pdf.messages.PdfOrganizePanel.chooseMultiplePdfsAtOnceOrAddMore")} /></div>
            <FileList files={sources.map((source) => source.file)} onRemove={removeSource} accent="violet" />
          </SectionCard>

          {!!pages.length && (
            <SectionCard step={2} title={featureMessage(language, "pdf.messages.PdfOrganizePanel.editAndSelectPages")} description={outputMode === "ranges" ? featureMessage(language, "pdf.messages.PdfOrganizePanel.defineEachOutputRangeThenDragRotateOr") : featureMessage(language, "pdf.messages.PdfOrganizePanel.chooseOutputPagesInTheCurrentOrderThen")} className="overflow-visible ">
              <UtilityNotice className="mb-4 bg-primary/10 text-muted-foreground">{outputMode === "ranges" ? featureMessage(language, "pdf.messages.PdfOrganizePanel.numberBadgesShowWhichOutputRangesIncludeA") : featureMessage(language, "pdf.messages.PdfOrganizePanel.deselectingExcludesAPageFromThisOutputDeleting")}</UtilityNotice>
              <div className="pdf-binder-options mb-4 grid gap-3 rounded-2xl border border-border bg-card p-3" data-testid="pdf-organize-binder-options">
                <div className="grid gap-2">
                  <label className="flex cursor-pointer items-start gap-2 text-sm font-bold text-foreground">
                    <input type="checkbox" className="mt-0.5" data-testid="pdf-organize-bookmarks-toggle" checked={bookmarksEnabled} disabled={locked} onChange={(event) => { setBookmarkChoice(event.target.checked); invalidateResult(); }} />
                    <span className="min-w-0">{binder.organize.bookmarkToggle}</span>
                  </label>
                  <p className="text-xs leading-relaxed text-muted-foreground">{binder.organize.bookmarkDescription}</p>
                  {bookmarksEnabled && (
                    <>
                      <label className="flex cursor-pointer items-start gap-2 text-xs font-semibold text-foreground">
                        <input type="checkbox" className="mt-0.5" data-testid="pdf-organize-bookmark-pagemode" checked={bookmarkPageMode} disabled={locked} onChange={(event) => { setBookmarkPageMode(event.target.checked); invalidateResult(); }} />
                        <span className="min-w-0">{binder.organize.pageModeToggle}</span>
                      </label>
                      <p className="text-xs leading-relaxed text-muted-foreground">{binder.organize.pageModeDescription}</p>
                      <div className="grid gap-1.5" data-testid="pdf-organize-bookmark-titles">
                        <strong className="text-xs font-bold text-muted-foreground">{binder.organize.bookmarkTitlesTitle}</strong>
                        {sources.map((source) => (
                          <label key={source.id} className="grid gap-1 rounded-xl border border-border bg-muted/40 px-2 py-1.5">
                            <span className="min-w-0 truncate text-[11px] font-semibold text-muted-foreground" title={source.file.name}>{source.file.name}</span>
                            <UtilityInput
                              className="h-8 text-xs"
                              data-testid="pdf-organize-bookmark-title"
                              data-source-id={source.id}
                              aria-label={`${binder.organize.bookmarkTitleLabel}: ${source.file.name}`}
                              value={bookmarkTitles[source.id] ?? bookmarkTitleFromFileName(source.file.name)}
                              disabled={locked}
                              maxLength={160}
                              onChange={(event) => { const value = event.target.value; setBookmarkTitles((current) => ({ ...current, [source.id]: value })); invalidateResult(); }}
                            />
                          </label>
                        ))}
                      </div>
                    </>
                  )}
                  {hasExistingOutlines && <p className="text-xs leading-relaxed text-amber-800 dark:text-amber-200" data-testid="pdf-organize-existing-outlines-notice" role="note">{binder.organize.existingOutlinesNotice}</p>}
                </div>
                <div className="grid gap-2 border-t border-border pt-3">
                  <label className="flex cursor-pointer items-start gap-2 text-sm font-bold text-foreground">
                    <input type="checkbox" className="mt-0.5" data-testid="pdf-organize-a4-toggle" checked={a4FitEnabled} disabled={locked} onChange={(event) => { setA4FitEnabled(event.target.checked); invalidateResult(); }} />
                    <span className="min-w-0">{binder.organize.a4FitToggle}</span>
                  </label>
                  <p className="text-xs leading-relaxed text-muted-foreground">{binder.organize.a4FitDescription}</p>
                  {a4FitEnabled && (
                    <>
                      <fieldset className="grid gap-1.5" data-testid="pdf-organize-a4-landscape" disabled={locked}>
                        <legend className="text-xs font-bold text-muted-foreground">{binder.organize.landscapeModeLabel}</legend>
                        <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-foreground">
                          <input type="radio" name="pdf-a4-landscape-mode" value="keep-landscape" checked={a4LandscapeMode === "keep-landscape"} disabled={locked} onChange={() => { setA4LandscapeMode("keep-landscape"); invalidateResult(); }} />
                          <span>{binder.organize.landscapeKeep}</span>
                        </label>
                        <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-foreground">
                          <input type="radio" name="pdf-a4-landscape-mode" value="fit-portrait" checked={a4LandscapeMode === "fit-portrait"} disabled={locked} onChange={() => { setA4LandscapeMode("fit-portrait"); invalidateResult(); }} />
                          <span>{binder.organize.landscapeFitPortrait}</span>
                        </label>
                      </fieldset>
                      <p className="text-xs leading-relaxed text-amber-800 dark:text-amber-200" data-testid="pdf-organize-a4-notice" role="note">{binder.organize.a4FitNotice}</p>
                    </>
                  )}
                </div>
              </div>
              {outputMode !== "ranges" && (
                <div className="pdf-selection-toolbar mb-3 flex items-center justify-between gap-2.5 rounded-xl bg-muted p-2 max-[620px]:flex-col max-[620px]:items-stretch">
                  <div className="flex items-center gap-1 max-[620px]:justify-between">
                    <Button className="min-h-[29px] rounded-lg px-2 text-xs font-bold text-primary " variant="ghost" size="sm" type="button" onClick={selectAllPages}>{featureMessage(language, "pdf.messages.PdfOrganizePanel.selectAll")}</Button>
                    <Button className="min-h-[29px] rounded-lg px-2 text-xs font-bold text-primary " variant="ghost" size="sm" type="button" onClick={clearPageSelection}>{featureMessage(language, "pdf.messages.PdfOrganizePanel.clearSelection")}</Button>
                    <strong className="ml-1 whitespace-nowrap text-xs text-muted-foreground">{selectedPages.length}/{pages.length} {featureMessage(language, "pdf.messages.PdfOrganizePanel.selected")}</strong>
                  </div>
                  <form className="pdf-selection-range-form grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1 max-[620px]:w-full" onSubmit={applySelectionRange} noValidate>
                    <label htmlFor="pdf-selection-range" className="sr-only">{featureMessage(language, "pdf.messages.PdfOrganizePanel.pageRangeToSelect")}</label>
                    <UtilityInput className="h-[31px] w-[120px] rounded-lg px-2 text-xs max-[620px]:w-full" id="pdf-selection-range" value={selectionRange} onChange={(event) => { setSelectionRange(event.target.value); setSelectionError(""); }} placeholder={featureMessage(language, "pdf.messages.PdfOrganizePanel.eG135")} aria-invalid={!!selectionError} aria-describedby={selectionError ? "pdf-selection-range-error" : undefined} />
                    <Button className="min-h-[29px] rounded-lg px-2 text-xs font-bold text-primary " variant="ghost" size="sm" type="submit">{featureMessage(language, "pdf.messages.PdfOrganizePanel.selectRange")}</Button>
                    {selectionError && <em className="col-span-2 text-xs leading-relaxed text-destructive not-italic" id="pdf-selection-range-error" role="alert">{selectionError}</em>}
                  </form>
                </div>
              )}
              {outputMode === "ranges" && !quickSplitOpen && (
                <div data-testid="pdf-range-chip-bar" className="pdf-range-chip-bar mb-3 grid gap-2 rounded-xl border border-border bg-muted/50 p-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {evaluatedRanges.map((row, index) => {
                      const active = row.id === activeRange?.id;
                      const tone = pdfRangeTone(index);
                      const label = row.name || featureMessage(language, "pdf.messages.PdfOrganizePanel.unnamedRange");
                      return <button key={row.id} type="button" data-testid="pdf-range-chip" className={cn("inline-flex min-h-[30px] max-w-full min-w-0 items-center gap-1 rounded-full border px-2 py-1 text-xs font-semibold transition-colors", tone.soft, active && tone.active)} onClick={() => focusRange(row, row.id)} aria-pressed={active} disabled={locked}>
                        <span className={cn("size-2.5 shrink-0 rounded-full", tone.bar)} aria-hidden="true" />
                        <span className="shrink-0">{index + 1}.</span>
                        <span className="max-w-[9.5rem] truncate" title={label}>{label}</span>
                        <span className="shrink-0 text-[11px] font-medium text-muted-foreground">({rangeSummaryText(row, language)})</span>
                      </button>;
                    })}
                    <Button type="button" size="xs" variant="outline" className="min-h-[30px] rounded-full" onClick={addRange} disabled={quickSplitOpen || locked}><Plus size={14} /><span>{featureMessage(language, "pdf.messages.PdfOrganizePanel.addRange")}</span></Button>
                    <Button type="button" size="xs" variant="secondary" className="min-h-[30px] rounded-full" data-testid="pdf-range-save-single" data-range-id={activeRange?.id} onClick={() => { if (activeRange) void saveSingleRange(activeRange); }} disabled={!activeRange || locked || !!activeRange.error || activeRange.indexes.length === 0} aria-label={featureMessage(language, "pdf.messages.PdfOrganizePanel.saveRangeAria", { p0: activeRangeIndex + 1 })}><Save size={14} /><span>{featureMessage(language, "pdf.messages.PdfOrganizePanel.saveThisRangeOnly")}</span></Button>
                  </div>
                  {unassignedPageIndexes.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span data-testid="pdf-unassigned-badge" className="inline-flex items-center gap-1 rounded-full border border-amber-500/50 bg-amber-400/15 px-2 py-1 text-xs font-bold text-amber-900 dark:border-amber-400/50 dark:bg-amber-400/15 dark:text-amber-100"><Info size={13} aria-hidden="true" />{featureMessage(language, "pdf.messages.PdfOrganizePanel.unassignedBadge", { p0: unassignedPageIndexes.length })}</span>
                      <Button type="button" size="xs" variant="ghost" onClick={focusUnassigned}>{featureMessage(language, "pdf.messages.PdfOrganizePanel.viewUnassigned")}</Button>
                      <Button type="button" size="xs" variant="outline" onClick={addUnassignedRange} disabled={locked}><Plus size={14} /><span>{featureMessage(language, "pdf.messages.PdfOrganizePanel.addUnassignedAsRange")}</span></Button>
                    </div>
                  )}
                </div>
              )}
              {outputMode === "ranges" && quickSplitOpen && (
                <div data-testid="pdf-quick-split-bar" className="pdf-quick-split-bar mb-3 grid gap-2 rounded-xl border border-primary/25 bg-card p-2.5 text-xs">
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="font-bold text-foreground">{featureMessage(language, "pdf.messages.PdfOrganizePanel.splitEveryNPages")}</span>
                      <UtilityInput className="h-7 w-16 rounded-lg px-2 text-xs" type="number" min={1} value={quickEveryN} disabled={locked} onChange={(event) => setQuickEveryN(event.target.value)} />
                      <Button type="button" size="xs" variant="secondary" disabled={locked || pages.length <= 1} onClick={() => { const value = Math.max(1, Math.floor(Number(quickEveryN) || 1)); setQuickEveryN(String(value)); applyQuickBoundaries(splitBoundariesEveryNPages(pages.length, value)); }}>{featureMessage(language, "pdf.messages.PdfOrganizePanel.apply")}</Button>
                    </label>
                    <div className="flex items-center gap-1">
                      {[2, 5].map((step) => <Button key={step} type="button" size="xs" variant="outline" disabled={locked || splitBoundariesEveryNPages(pages.length, step).length === 0} onClick={() => { setQuickEveryN(String(step)); applyQuickBoundaries(splitBoundariesEveryNPages(pages.length, step)); }}>{step}</Button>)}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="font-bold text-foreground">{featureMessage(language, "pdf.messages.PdfOrganizePanel.splitIntoEqualFiles")}</span>
                      <UtilityInput className="h-7 w-16 rounded-lg px-2 text-xs" type="number" min={2} max={Math.max(2, pages.length)} value={quickEqualParts} disabled={locked} onChange={(event) => setQuickEqualParts(event.target.value)} />
                      <Button type="button" size="xs" variant="secondary" disabled={locked || pages.length <= 1} onClick={() => { const requested = Math.min(pages.length, Math.max(2, Math.floor(Number(quickEqualParts) || 2))); setQuickEqualParts(String(requested)); applyQuickBoundaries(splitBoundariesIntoEqualParts(pages.length, requested)); }}>{featureMessage(language, "pdf.messages.PdfOrganizePanel.apply")}</Button>
                    </label>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button type="button" size="xs" variant="outline" disabled={locked || sources.length < 2 || splitBoundariesBySource(pages).length === 0} onClick={() => applyQuickBoundaries(splitBoundariesBySource(pages))}>{featureMessage(language, "pdf.messages.PdfOrganizePanel.splitBySourceFile")}</Button>
                    <Button type="button" size="xs" variant="ghost" disabled={locked || splitAfterPageIds.size === 0} onClick={() => setSplitAfterPageIds(new Set())}>{featureMessage(language, "pdf.messages.PdfOrganizePanel.resetBoundaries")}</Button>
                    <div className="ml-auto flex flex-wrap items-center gap-1">
                      <Button type="button" size="xs" variant="ghost" onClick={cancelQuickSplit} disabled={locked}>{featureMessage(language, "pdf.messages.PdfOrganizePanel.cancel")}</Button>
                      <Button type="button" size="xs" className="bg-primary text-primary-foreground hover:bg-primary/90" onClick={applyQuickSplit} disabled={locked}>{featureMessage(language, "pdf.messages.PdfOrganizePanel.applyContinuousSplit")}</Button>
                    </div>
                  </div>
                </div>
              )}
              {outputMode === "ranges" && !quickSplitOpen && activeRange && (
                <div data-testid="pdf-editing-banner" className="pdf-editing-banner mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-primary/45 bg-primary/5 px-2.5 py-2 text-xs">
                  <span className={cn("size-2.5 shrink-0 rounded-full", activeRangeTone.bar)} aria-hidden="true" />
                  <strong className="min-w-0 flex-1 truncate text-foreground" title={activeRange.name || featureMessage(language, "pdf.messages.PdfOrganizePanel.unnamedRange")}>{featureMessage(language, "pdf.messages.PdfOrganizePanel.rangeEditingBanner", { p0: activeRangeIndex + 1, p1: activeRange.name || featureMessage(language, "pdf.messages.PdfOrganizePanel.unnamedRange") })}</strong>
                  <div className="flex flex-wrap items-center gap-1">
                    <Button type="button" size="xs" variant="ghost" onClick={() => setActiveRangePages(true)} disabled={locked}>{featureMessage(language, "pdf.messages.PdfOrganizePanel.selectAll")}</Button>
                    <Button type="button" size="xs" variant="ghost" onClick={() => setActiveRangePages(false)} disabled={locked}>{featureMessage(language, "pdf.messages.PdfOrganizePanel.clearSelection")}</Button>
                  </div>
                </div>
              )}
              <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
                <label className="flex cursor-pointer items-center gap-2 font-semibold">
                  <input type="checkbox" checked={groupByFile} disabled={locked || quickSplitOpen} onChange={event => {
                    const enabled = event.target.checked;
                    setGroupByFile(enabled);
                    if (enabled) { setPages(current => groupPdfPagesBySource(current).flatMap(group => group.pages)); invalidateResult(); }
                  }} />{featureMessage(language, "pdf.messages.PdfOrganizePanel.groupByFile")}
                </label>
                {outputMode === "ranges" && (
                  <label className="flex cursor-pointer items-center gap-2 font-semibold">
                    <input type="checkbox" checked={groupByRange} disabled={locked || quickSplitOpen || groupByFile || overlappingRanges} onChange={event => setGroupByRange(event.target.checked)} />{featureMessage(language, "pdf.messages.PdfOrganizePanel.groupByRange")}
                  </label>
                )}
                {outputMode === "ranges" && overlappingRanges && <span className="text-muted-foreground">{featureMessage(language, "pdf.messages.PdfOrganizePanel.overlappingRangeGridNotice")}</span>}
                {groupByFile ? <span className="text-muted-foreground">{featureMessage(language, "pdf.messages.PdfOrganizePanel.ungroupToMovePages")}</span> : outputMode !== "ranges" && movePageIds.size > 0 && <>
                  <span className="font-semibold text-primary">{featureMessage(language, "pdf.messages.PdfOrganizePanel.moveSelectionCount", { p0: movePageIds.size })}</span>
                  <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => setMovePageIds(new Set())}>{featureMessage(language, "pdf.messages.PdfOrganizePanel.clearMoveSelection")}</Button>
                </>}
              </div>
              {dragPageCount > 0 && <div className="pointer-events-none fixed bottom-24 left-1/2 z-90 -translate-x-1/2 rounded-full bg-primary px-4 py-2 text-sm font-bold text-primary-foreground shadow-lg" role="status">{featureMessage(language, "pdf.messages.PdfOrganizePanel.draggingPages", { p0: dragPageCount })}</div>}
              <div ref={gridRef} className={cn("pdf-page-grid grid gap-3", rangeSectionsEnabled ? "grid-cols-1" : !groupByFile && "grid-cols-[repeat(auto-fill,minmax(166px,1fr))] max-[620px]:grid-cols-2")}>
                {groupByFile ? sourceGroups.map(group => (
                  <section key={group.id} data-source-id={group.id} className="pdf-file-group min-w-0 rounded-xl border border-border bg-muted/30 p-3 [&.pdf-insertion-marker]:border-dashed [&.pdf-insertion-marker]:border-primary [&.pdf-insertion-marker]:bg-primary/10 [&.pdf-moving-member]:ring-2 [&.pdf-moving-member]:ring-primary/50">
                    <div className="mb-3 flex min-w-0 items-center gap-2">
                      <Button type="button" variant="ghost" size="sm" disabled={locked || quickSplitOpen} className="pdf-file-drag-handle min-w-0 flex-1 cursor-grab justify-start touch-none active:cursor-grabbing" aria-label={featureMessage(language, "pdf.messages.PdfOrganizePanel.moveFileGroup", { p0: group.pages[0].sourceName })}>
                        <GripVertical size={18} className="shrink-0" /><span className="truncate">{group.pages[0].sourceName}</span>
                      </Button>
                      <span className="shrink-0 text-xs text-muted-foreground">{featureMessage(language, "pdf.messages.PdfOrganizePanel.filePageCount", { p0: group.pages.length })}</span>
                    </div>
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(166px,1fr))] gap-3 max-[620px]:grid-cols-2">{group.pages.map(page => renderPage(page, pages.indexOf(page)))}</div>
                  </section>
                )) : rangeSectionsEnabled ? (
                  <>
                    {displayedEvaluatedRanges.map((row, index) => {
                      const liveRow = evaluatedRanges[index] ?? row;
                      const tone = pdfRangeTone(index);
                      const active = row.id === activeRange?.id;
                      return <section key={row.id} className={cn("pdf-range-section min-w-0 rounded-xl border p-3", tone.border, tone.surface, active && tone.active)} data-range-section-id={row.id} data-active={active || undefined} data-invalid={row.error ? "true" : undefined} onClick={(event) => activateRangeSection(liveRow, event)}>
                        <div className="mb-3 flex min-w-0 flex-wrap items-center gap-2">
                          <button type="button" className="pdf-range-section-activate flex min-w-0 shrink-0 items-center gap-1.5 rounded-lg px-1 py-0.5 text-left text-xs font-bold text-foreground" onClick={() => { if (!locked) setActiveRangeId(row.id); }} aria-pressed={active} disabled={locked}>
                            <b className={cn("grid size-6 shrink-0 place-items-center rounded-lg border text-xs", tone.badge)}>{index + 1}</b>
                          </button>
                          {rangeRows.length > 1 ? (
                            <label className="flex min-w-0 flex-1 basis-40 items-center gap-1 rounded-lg border border-border bg-card px-2 py-1">
                              <span className="sr-only">{featureMessage(language, "pdf.messages.PdfOrganizePanel.outputFileName")}</span>
                              <UtilityInput className="h-6 min-w-0 flex-1 border-0 bg-transparent px-0 text-xs font-semibold focus-visible:ring-0" value={row.name} disabled={locked || quickSplitOpen} onFocus={() => setActiveRangeId(row.id)} onChange={(event) => updateRangeRow(row.id, "name", event.target.value)} placeholder={`${featureMessage(language, "pdf.messages.PdfOrganizePanel.split")}-${String(index + 1).padStart(2, "0")}`} />
                              <small className="shrink-0 text-[10px] text-muted-foreground">.pdf</small>
                            </label>
                          ) : (
                            <span className="min-w-0 flex-1 basis-40 truncate text-xs font-bold text-foreground" title={outputName}>{outputName}</span>
                          )}
                          <label className="flex min-w-0 flex-1 basis-28 items-center rounded-lg border border-border bg-card px-2 py-1">
                            <UtilityInput data-testid="pdf-range-section-range-input" className="h-6 min-w-0 flex-1 border-0 bg-transparent px-0 text-xs focus-visible:ring-0" value={row.range} disabled={locked || quickSplitOpen} aria-label={featureMessage(language, "pdf.messages.PdfOrganizePanel.inlineRangeAria", { p0: index + 1 })} aria-invalid={row.rangeError ? true : undefined} placeholder={featureMessage(language, "pdf.messages.PdfOrganizePanel.eG135")} onFocus={() => { cancelPendingBlurFrame(); pendingInlineBlurRef.current = false; setActiveRangeId(row.id); setInlineEditingRangeId(row.id); setCommittedIndexesByRange(snapshotRangeIndexes(displayedEvaluatedRanges, pages.length)); }} onBlur={(event) => { const action = decideInlineRangeBlurAction({ relatedTargetIsInlineRangeInput: isInlineRangeInput(event.relatedTarget), pointerGestureActive: pointerBlurWindowRef.current }); if (action === "keep") return; if (action === "defer") { pendingInlineBlurRef.current = true; return; } cancelPendingBlurFrame(); pendingInlineBlurRef.current = false; pointerBlurWindowRef.current = false; setInlineEditingRangeId((current) => current === row.id ? null : current); }} onKeyDown={(event) => { if (event.key !== "Enter") return; event.preventDefault(); pointerBlurWindowRef.current = false; pendingInlineBlurRef.current = false; event.currentTarget.blur(); }} onChange={(event) => updateRangeRow(row.id, "range", event.target.value)} />
                          </label>
                          {liveRow.indexes.length > 0 && <span className="min-w-0 text-[11px] font-semibold text-muted-foreground">{rangeSummaryText(liveRow, language)}</span>}
                          {holdingOverlap && inlineEditingRangeId === row.id && <em role="status" className="basis-full text-xs text-amber-700 not-italic dark:text-amber-300">{featureMessage(language, "pdf.messages.PdfOrganizePanel.inlineOverlapPendingNotice")}</em>}
                          {row.error && <em className="basis-full text-xs text-destructive not-italic">{row.error}</em>}
                        </div>
                        <div className="mb-3 flex flex-wrap items-center gap-1.5">
                          {index > 0 && <Button type="button" size="xs" variant="outline" className="min-h-[30px]" onClick={() => mergeRangeWithPrevious(row.id)} disabled={locked}>{featureMessage(language, "pdf.messages.PdfOrganizePanel.mergeWithPrevious")}</Button>}
                          <Button type="button" size="xs" variant="secondary" className="min-h-[30px]" data-testid="pdf-range-save-single" data-range-id={row.id} onClick={() => void saveSingleRange(liveRow)} disabled={locked || !!liveRow.error || liveRow.indexes.length === 0} aria-label={featureMessage(language, "pdf.messages.PdfOrganizePanel.saveRangeAria", { p0: index + 1 })}><Save size={14} /><span>{featureMessage(language, "pdf.messages.PdfOrganizePanel.saveThisRangeOnly")}</span></Button>
                          <Button type="button" size="xs" variant="destructive" className="min-h-[30px]" onClick={() => removeRange(row.id)} disabled={locked || rangeRows.length === 1} aria-label={featureMessage(language, "pdf.messages.PdfOrganizePanel.deleteRange", { p0: index + 1 })}><Trash2 size={14} /><span>{featureMessage(language, "pdf.messages.PdfOrganizePanel.deleteRangeShort")}</span></Button>
                        </div>
                        <div className="pdf-range-section-grid grid grid-cols-[repeat(auto-fill,minmax(166px,1fr))] gap-3 max-[620px]:grid-cols-2">
                          {row.indexes.length
                            ? row.indexes.map(pageIndex => renderPage(pages[pageIndex], pageIndex, tone, row.id))
                            : <p className="col-span-full rounded-lg border border-dashed border-border bg-card/60 px-3 py-4 text-center text-xs text-muted-foreground">{featureMessage(language, "pdf.messages.PdfOrganizePanel.rangeEmpty")}</p>}
                        </div>
                      </section>;
                    })}
                    {displayedUnassignedPageIndexes.length > 0 && (
                      <section className="pdf-range-section min-w-0 rounded-xl border border-dashed border-border bg-muted/30 p-3" data-testid="pdf-unassigned-section" data-range-section-id={UNASSIGNED_SECTION_ID}>
                        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                          <strong className="shrink-0 whitespace-nowrap text-xs font-bold text-muted-foreground">{featureMessage(language, "pdf.messages.PdfOrganizePanel.unassignedSectionTitle", { p0: displayedUnassignedPageIndexes.length })}</strong>
                          <Button type="button" size="xs" variant="outline" className="min-h-[30px]" onClick={addUnassignedRange} disabled={locked}><Plus size={14} /><span>{featureMessage(language, "pdf.messages.PdfOrganizePanel.addUnassignedAsRange")}</span></Button>
                        </div>
                        <div className="pdf-range-section-grid grid grid-cols-[repeat(auto-fill,minmax(166px,1fr))] gap-3 max-[620px]:grid-cols-2">
                          {displayedUnassignedPageIndexes.map(pageIndex => renderPage(pages[pageIndex], pageIndex))}
                        </div>
                      </section>
                    )}
                  </>
                ) : pages.map(page => renderPage(page, pages.indexOf(page)))}
              </div>
            </SectionCard>
          )}
        </div>

        <div className={cn("pdf-output-sidebar-shell contents max-[820px]:fixed max-[820px]:inset-0 max-[820px]:z-80 max-[820px]:hidden max-[820px]:items-end max-[820px]:justify-center max-[820px]:bg-black/25 max-[820px]:p-2.5 max-[820px]:backdrop-blur-sm", mobileWorkspaceOpen && "max-[820px]:flex")} data-open={mobileWorkspaceOpen || undefined} onMouseDown={() => mobileWorkspace && closeMobileOutputWorkspace()}>
          <div ref={mobileWorkspaceRef} className="pdf-output-workspace sticky top-6 min-w-0 max-[820px]:static max-[820px]:max-h-[calc(100dvh-20px)] max-[820px]:w-[min(560px,100%)]" role={mobileWorkspace ? "dialog" : "complementary"} aria-modal={mobileWorkspace && mobileWorkspaceOpen || undefined} aria-labelledby="pdf-output-workspace-title" onMouseDown={(event) => event.stopPropagation()}>
            <Card as="section" data-testid="pdf-output-card" className="pdf-output-card max-h-[calc(100dvh-48px)] gap-0 overflow-hidden rounded-3xl border border-border py-0 shadow-sm ring-0 max-[820px]:max-h-[calc(100dvh-20px)] max-[820px]:rounded-[28px] max-[820px]:bg-card max-[820px]:shadow-2xl">
              <div className="pdf-output-mobile-header relative hidden min-h-[45px] shrink-0 items-center justify-center px-3.5 pt-2 max-[820px]:flex">
                <span className="h-[5px] w-9 rounded-full bg-muted-foreground/25" />
                <Button ref={mobileWorkspaceCloseRef} className="absolute top-2 right-3 size-9 rounded-full" variant="ghost" size="icon" type="button" onClick={closeMobileOutputWorkspace} aria-label={featureMessage(language, "pdf.messages.PdfOrganizePanel.closeOutputWorkspace")}><X size={20} /></Button>
              </div>
              <div className="pdf-output-scroll min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-[18px] pt-5 pb-3 [overscroll-behavior:contain] [scrollbar-color:rgba(118,118,128,.38)_transparent] [scrollbar-gutter:stable] [scrollbar-width:thin] max-[820px]:pt-2">
                <div className="flex items-center gap-2 text-primary "><Layers3 size={18} /><h2 className="font-heading text-[15px] font-medium text-foreground" id="pdf-output-workspace-title">{featureMessage(language, "pdf.messages.PdfOrganizePanel.editOutputSummary")}</h2></div>
                <div className="pdf-output-mode-list mt-4 grid gap-1.5" role="radiogroup" aria-label={featureMessage(language, "pdf.messages.PdfOrganizePanel.pdfOutputMode")}>
                  {([
                    ["merged", FileCheck2, featureMessage(language, "pdf.messages.PdfOrganizePanel.onePdf"), featureMessage(language, "pdf.messages.PdfOrganizePanel.saveSelectedPagesInCurrentOrder")],
                    ["ranges", FileArchive, featureMessage(language, "pdf.messages.PdfOrganizePanel.onePdfPerRange"), featureMessage(language, "pdf.messages.PdfOrganizePanel.createEachRowAsAPdfInA")],
                    ["separate", Layers3, featureMessage(language, "pdf.messages.PdfOrganizePanel.onePdfPerPage"), featureMessage(language, "pdf.messages.PdfOrganizePanel.splitSelectedPagesIntoAZip")],
                  ] as const).map(([value, Icon, label, hint]) => { const selected = outputMode === value; return <Button key={value} type="button" role="radio" aria-checked={selected} data-selected={selected || undefined} variant="outline" className={cn("min-h-[54px] w-full grid-cols-[auto_minmax(0,1fr)] justify-start gap-2 rounded-xl border-transparent bg-muted px-2.5 py-2 text-left text-muted-foreground", selected && "border-primary bg-primary/10 text-primary hover:bg-primary/15 ")} disabled={locked} onClick={() => setMode(value)}><Icon size={16} /><span className="flex min-w-0 flex-col"><strong className="text-[13px] text-foreground">{label}</strong><small className="mt-1 whitespace-normal text-xs leading-snug text-muted-foreground">{hint}</small></span></Button>; })}
                </div>

                {outputMode === "ranges" && (
                  <section className="pdf-multi-range-panel mx-[-7px] mt-4 mb-1 rounded-2xl border border-primary/20 bg-primary/10 p-2.5" aria-label={featureMessage(language, "pdf.messages.PdfOrganizePanel.outputRanges")}>
                    <div className="pdf-multi-range-heading mb-2.5 flex flex-col items-stretch gap-2">
                      <div className="flex min-w-0 flex-col"><strong className="text-sm text-foreground">{featureMessage(language, "pdf.messages.PdfOrganizePanel.outputRanges")}</strong><span className="mt-1 text-xs leading-relaxed text-muted-foreground">{featureMessage(language, "pdf.messages.PdfOrganizePanel.eachRowCreatesOnePdfAndAPage")}</span></div>
                      <div className="pdf-multi-range-actions grid grid-cols-2 gap-1.5">
                        <Button type="button" className="min-w-0 rounded-xl px-1.5 text-xs" variant="secondary" onClick={startQuickSplit} disabled={locked || quickSplitOpen}><Scissors size={15} /> {featureMessage(language, "pdf.messages.PdfOrganizePanel.quickContinuousSplit")}</Button>
                        <Button type="button" className="min-w-0 rounded-xl px-1.5 text-xs" variant="secondary" onClick={addRange} disabled={locked || quickSplitOpen}><Plus size={15} /> {featureMessage(language, "pdf.messages.PdfOrganizePanel.addRange")}</Button>
                      </div>
                    </div>

                    {quickSplitOpen ? (
                      <div className="pdf-range-selection-toolbar flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/20 bg-card p-2 text-xs text-muted-foreground" data-mode="quick-split" role="region" aria-label={featureMessage(language, "pdf.messages.PdfOrganizePanel.quickContinuousSplit")}>
                        <div className="flex w-full flex-col"><strong className="text-foreground">{featureMessage(language, "pdf.messages.PdfOrganizePanel.chooseWhereToSplit")}</strong><span className="mt-0.5 leading-snug">{featureMessage(language, "pdf.messages.PdfOrganizePanel.quickSplitReplacesCurrentRanges")}</span></div>
                        <b className="whitespace-nowrap text-primary">{featureMessage(language, "pdf.messages.PdfOrganizePanel.outputCount", { p0: splitAfterPageIds.size + 1 })}</b>
                        <div className="pdf-range-toolbar-actions ml-auto flex flex-wrap justify-end gap-1"><Button type="button" size="xs" variant="ghost" onClick={cancelQuickSplit}>{featureMessage(language, "pdf.messages.PdfOrganizePanel.cancel")}</Button><Button type="button" size="xs" className="bg-primary text-primary-foreground hover:bg-primary/90" onClick={applyQuickSplit}>{featureMessage(language, "pdf.messages.PdfOrganizePanel.applyContinuousSplit")}</Button></div>
                      </div>
                    ) : (
                      <div className="pdf-range-selection-toolbar grid gap-1.5 rounded-xl border border-primary/20 bg-card p-2 text-xs text-muted-foreground" role="region" aria-label={featureMessage(language, "pdf.messages.PdfOrganizePanel.visualRangeSelection")}>
                        <div className="flex flex-wrap items-center justify-between gap-1">
                          <strong className="whitespace-nowrap text-primary">{featureMessage(language, "pdf.messages.PdfOrganizePanel.pagesChecked", { p0: activeRangeIndexes.size, p1: pages.length })}</strong>
                          <div className="pdf-range-toolbar-actions flex flex-wrap justify-end gap-1"><Button type="button" size="xs" variant="ghost" onClick={() => setActiveRangePages(true)}>{featureMessage(language, "pdf.messages.PdfOrganizePanel.selectAll")}</Button><Button type="button" size="xs" variant="ghost" onClick={() => setActiveRangePages(false)}>{featureMessage(language, "pdf.messages.PdfOrganizePanel.clearSelection")}</Button></div>
                        </div>
                        <span className="leading-snug">{featureMessage(language, "pdf.messages.PdfOrganizePanel.shiftClickSelectsBetween")}</span>
                      </div>
                    )}

                    <div className="pdf-range-groups grid gap-2">
                      {evaluatedRanges.map((row, index) => {
                        const active = row.id === activeRange?.id;
                        const tone = pdfRangeTone(index);
                        const label = row.name || featureMessage(language, "pdf.messages.PdfOrganizePanel.unnamedRange");
                        const expanded = active || Boolean(row.error);
                        return <div className={cn("pdf-range-group rounded-xl border border-transparent bg-card", active && "border-primary ring-2 ring-primary/20", row.error && "border-destructive/30")} data-active={active || undefined} data-invalid={row.error ? "true" : undefined} key={row.id}>
                          <div className="flex min-w-0 items-center gap-1 p-1.5">
                            <Button type="button" className="pdf-range-activate min-w-0 flex-1 justify-start gap-1.5 rounded-lg px-1 py-1 text-left text-xs font-bold text-muted-foreground" variant="ghost" size="sm" onClick={() => setActiveRangeId(row.id)} aria-pressed={active} aria-expanded={expanded} disabled={locked || quickSplitOpen}>
                              <b className={cn("grid size-5 shrink-0 place-items-center rounded-lg border text-xs", tone.badge)}>{index + 1}</b>
                              <span className="min-w-0 flex-1 truncate text-foreground" title={label}>{label}</span>
                              <span className="shrink-0 text-[10px] font-medium text-muted-foreground">{rangeSummaryText(row, language)}</span>
                            </Button>
                            <Button type="button" className="size-7 shrink-0 rounded-lg bg-primary/10 text-primary hover:bg-primary/20" variant="ghost" size="icon-sm" data-testid="pdf-range-save-single" data-range-id={row.id} onClick={() => void saveSingleRange(row)} disabled={locked || !!row.error || row.indexes.length === 0 || quickSplitOpen} aria-label={featureMessage(language, "pdf.messages.PdfOrganizePanel.saveRangeAria", { p0: index + 1 })}><Save size={14} /></Button>
                            <Button type="button" className="size-7 shrink-0 rounded-lg bg-destructive/10 text-destructive hover:bg-destructive/20" variant="ghost" size="icon-sm" onClick={() => removeRange(row.id)} disabled={locked || rangeRows.length === 1 || quickSplitOpen} aria-label={featureMessage(language, "pdf.messages.PdfOrganizePanel.deleteRange", { p0: index + 1 })}><Trash2 size={14} /></Button>
                          </div>
                          {expanded && (
                            <div className="grid gap-1.5 border-t border-border p-2">
                              {rangeRows.length > 1 && <label className="grid grid-cols-[minmax(0,1fr)_auto] items-center rounded-xl border border-border bg-card px-2 py-1.5"><span className="col-span-2 text-xs font-bold text-muted-foreground">{featureMessage(language, "pdf.messages.PdfOrganizePanel.outputFileName")}</span><UtilityInput className="h-7 border-0 bg-transparent px-0 text-[13px] focus-visible:ring-0" value={row.name} disabled={locked || quickSplitOpen} onFocus={() => setActiveRangeId(row.id)} onChange={(event) => updateRangeRow(row.id, "name", event.target.value)} placeholder={`${featureMessage(language, "pdf.messages.PdfOrganizePanel.split")}-${String(index + 1).padStart(2, "0")}`} /><small className="text-xs text-muted-foreground">.pdf</small></label>}
                              <label className="grid grid-cols-[minmax(0,1fr)_auto] items-center rounded-xl border border-border bg-card px-2 py-1.5"><span className="col-span-2 text-xs font-bold text-muted-foreground">{featureMessage(language, "pdf.messages.PdfOrganizePanel.pageRangeInCurrentOrder")}</span><UtilityInput className="h-7 border-0 bg-transparent px-0 text-[13px] focus-visible:ring-0" value={row.range} disabled={locked || quickSplitOpen} onFocus={() => setActiveRangeId(row.id)} onChange={(event) => updateRangeRow(row.id, "range", event.target.value)} placeholder={featureMessage(language, "pdf.messages.PdfOrganizePanel.eG135")} /></label>
                              {row.error && <em className="text-xs text-destructive not-italic">{row.error}</em>}
                            </div>
                          )}
                        </div>;
                      })}
                    </div>
                    <p className="mt-2.5 text-xs leading-relaxed text-muted-foreground">{featureMessage(language, "pdf.messages.PdfOrganizePanel.pageNumbersFollowTheCurrentEditorOrderFor")} <code className="rounded bg-primary/10 px-1 py-0.5 text-primary ">5, 1-3</code>{featureMessage(language, "pdf.messages.PdfOrganizePanel.createsAPdfOrdered5123")}</p>
                  </section>
                )}

                <dl className="my-5">
                  <SummaryRow label={featureMessage(language, "pdf.messages.PdfOrganizePanel.sourceFiles")} value={sources.length} />
                  <SummaryRow label={outputMode === "ranges" ? featureMessage(language, "pdf.messages.PdfOrganizePanel.pagesInRanges") : featureMessage(language, "pdf.messages.PdfOrganizePanel.selectedPages")} value={includedPageCount} />
                  <SummaryRow label={featureMessage(language, "pdf.messages.PdfOrganizePanel.outputPdfs")} value={resultFileCount} />
                  <SummaryRow label={featureMessage(language, "pdf.messages.PdfOrganizePanel.rotatedPages")} value={pages.filter((page) => page.rotation).length} />
                </dl>
                <label className="pdf-output-field mb-3 grid min-h-[43px] grid-cols-[minmax(0,1fr)_auto] items-center rounded-xl border border-border bg-muted px-2.5 py-1.5 text-primary "><span className="col-span-2 text-xs font-bold text-muted-foreground">{singleFileOutput ? featureMessage(language, "pdf.messages.PdfOrganizePanel.outputFileName2") : featureMessage(language, "pdf.messages.PdfOrganizePanel.zipFileName")}</span><UtilityInput className="h-8 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0" value={outputName} disabled={locked} onChange={(event) => { setOutputName(event.target.value); invalidateResult(); }} /><small className="text-xs text-muted-foreground">.{singleFileOutput ? "pdf" : "zip"}</small></label>
                <label className="pdf-output-field mb-3 grid min-h-[43px] grid-cols-[minmax(0,1fr)_auto] items-center rounded-xl border border-border bg-muted px-2.5 py-1.5 text-primary "><span className="col-span-2 text-xs font-bold text-muted-foreground">{featureMessage(language, "pdf.messages.PdfOrganizePanel.watermarkTextOptional")}</span><UtilityInput className="col-span-2 h-8 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0" value={watermarkText} disabled={locked} maxLength={120} onChange={(event) => { setWatermarkText(event.target.value); invalidateResult(); }} placeholder={featureMessage(language, "pdf.messages.PdfOrganizePanel.eGInternalReview")} /></label>
                <ToggleRow label={featureMessage(language, "pdf.messages.PdfOrganizePanel.addPageNumbers")} description={featureMessage(language, "pdf.messages.PdfOrganizePanel.numberEachOutputPdfFrom1AtThe")} checked={pageNumbers} onChange={(checked) => { setPageNumbers(checked); invalidateResult(); }} disabled={locked} />
                <ToggleRow label={featureMessage(language, "pdf.messages.PdfOrganizePanel.imageBasedCompression")} description={outputMode === "merged" ? featureMessage(language, "pdf.messages.PdfOrganizePanel.redrawPagesAs144DpiJpegToReduce") : featureMessage(language, "pdf.messages.PdfOrganizePanel.availableOnlyWhenCreatingOnePdf")} checked={imageCompression && outputMode === "merged"} onChange={(checked) => { setImageCompression(checked); invalidateResult(); }} disabled={locked || outputMode !== "merged"} />
              </div>

              <div className="pdf-output-action-zone max-h-[min(58dvh,540px)] shrink-0 overflow-y-auto border-t border-border bg-primary/5 px-[18px] pt-3.5 pb-[18px] [scrollbar-gutter:stable] max-[820px]:pb-[calc(18px+env(safe-area-inset-bottom))]">
                <PrimaryButton accent="violet" disabled={exportDisabled} loading={operation.status === "running"} onClick={exportPdf}>
                  {operation.status !== "running" && (singleFileOutput ? <FileCheck2 size={18} /> : <FileArchive size={18} />)}
                  {operation.status === "running" ? creatingLabel : operation.status === "error" ? featureMessage(language, "pdf.messages.PdfOrganizePanel.retryOutput") : createLabel}
                </PrimaryButton>
                <p className="mx-0.5 mt-3 text-center text-sm leading-relaxed text-muted-foreground">{featureMessage(language, "pdf.messages.PdfOrganizePanel.passwordProtectedPdfsRequireAnUnlockedCopy")}</p>
                <OperationProgress {...operation} compact accent="coral" title={featureMessage(language, "pdf.messages.PdfOrganizePanel.pdfEditExtractLog")} />
                <PdfError message={error} />
                {download.result && <div ref={downloadResultRef}>
                  <PdfDownloadCard result={download.result} compact onSaved={onResultSaved} />
                  {singleFileOutput && <div className="mt-2 grid gap-2" data-testid="pdf-organize-send-actions"><Button type="button" variant="outline" className="h-auto min-h-11 whitespace-normal" disabled={locked} data-testid="pdf-send-to-document" onClick={() => void sendResult("pdf-to-document")}>{sender.reason || sendError ? `${t("sendTo.retry")} · ` : ""}{t("sendTo.pdfDocument")}</Button><Button type="button" variant="outline" className="h-auto min-h-11 whitespace-normal" disabled={locked} data-testid="pdf-send-to-images" onClick={() => void sendResult("pdf-to-image")}>{sender.reason || sendError ? `${t("sendTo.retry")} · ` : ""}{t("sendTo.pdfImages")}</Button>{(sender.reason || sendError) && <p role="alert">{t("sendTo.failed")}</p>}</div>}
                  {/* [② 마무리로 넘기기]: single PDF + current result only. */}
                  <Button type="button" className="mt-2 min-h-11 w-full rounded-xl" variant="secondary" data-testid="pdf-organize-send-to-finish" disabled={locked || !singleFileOutput} onClick={() => onHandoffRequest()}>
                    {featureMessage(language, "pdf.messages.PdfEditorPage.sendToFinish")}
                  </Button>
                  <Button type="button" className="mt-2 min-h-11 w-full rounded-xl" variant="outline" data-testid="pdf-organize-continue-page-numbers" disabled={locked || !singleFileOutput} onClick={() => onHandoffRequest("page-numbers")}>
                    {binder.organize.continuePageNumbers}
                  </Button>
                  {singleFileOutput ? (
                    <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{featureMessage(language, "pdf.messages.PdfEditorPage.handoffHint")}</p>
                  ) : (
                    <p className="mt-2 text-xs leading-relaxed text-muted-foreground" role="note">{featureMessage(language, "pdf.messages.PdfOrganizePanel.multiFileHandoffBlocked")}</p>
                  )}
                  <PostActionRetentionBar
                    toolId="pdf-editor"
                    completedKey={download.result.url}
                    outputFiles={resultFile ? [resultFile] : undefined}
                    omitReceivers={["pdf-to-document", "pdf-to-image", "pdf-finish"]}
                  />
                </div>}
              </div>
            </Card>
          </div>
        </div>
      </div>
      {mobileWorkspace && (pages.length > 0 || operation.status === "running" || !!download.result) && (
        <div className="pdf-mobile-output-dock fixed right-3 bottom-[calc(82px+env(safe-area-inset-bottom))] left-3 z-50 grid min-h-[62px] grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-[19px] border border-border bg-card/95 p-2 shadow-xl backdrop-blur-xl" role="region" aria-label={featureMessage(language, "pdf.messages.PdfOrganizePanel.outputWorkspace")}>
          <Button ref={mobileWorkspaceTriggerRef} className="pdf-mobile-output-summary min-h-[47px] min-w-0 justify-start gap-2 rounded-xl px-2 text-left text-primary " variant="ghost" type="button" aria-haspopup="dialog" aria-expanded={mobileWorkspaceOpen} onClick={openMobileOutputWorkspace}>
            <Settings2 size={18} />
            <span className="flex min-w-0 flex-col"><strong className="text-[13px] text-foreground">{featureMessage(language, "pdf.messages.PdfOrganizePanel.outputWorkspace")}</strong><small className="mt-1 overflow-hidden text-ellipsis whitespace-nowrap text-xs text-muted-foreground" aria-live="polite">{operation.status === "running" ? creatingLabel : featureMessage(language, "pdf.messages.PdfOrganizePanel.outputWorkspaceSummary", { p0: resultFileCount, p1: includedPageCount })}</small></span>
          </Button>
          {download.result && operation.status === "success" ? (
            <a className="pdf-mobile-download inline-flex min-h-[46px] min-w-24 items-center justify-center gap-1 rounded-xl bg-primary px-3 text-center text-xs font-bold leading-tight text-primary-foreground shadow-md shadow-primary/20" href={download.result.url} download={download.result.fileName} onClick={() => onResultSaved()}><Download size={17} /> {featureMessage(language, "pdf.messages.PdfOrganizePanel.downloadResult")}</a>
          ) : (
            <Button className="pdf-mobile-create min-h-[46px] min-w-24 rounded-xl bg-primary px-3 text-center text-xs font-bold leading-tight text-primary-foreground shadow-md shadow-primary/20 hover:bg-primary/90" type="button" disabled={exportDisabled} onClick={() => void exportPdf()}>{operation.status === "running" ? `${operation.progress}%` : operation.status === "error" ? featureMessage(language, "pdf.messages.PdfOrganizePanel.retry") : createLabel}</Button>
          )}
        </div>
      )}
    </>
  );
}

