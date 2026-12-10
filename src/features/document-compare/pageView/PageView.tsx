import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";

import type {
  PageDimension,
  PageOverlayBox,
  PageOverlayTarget,
  PageViewDocumentData,
  PageViewKind,
  PageViewProgress,
  PageViewSide,
  RenderedPageAsset,
} from "./types";
import "./page-view.css";

const NEARBY_MARGIN = "600px 0px";

interface PageViewProps {
  beforeName: string;
  afterName: string;
  targets: PageOverlayTarget[];
  data: PageViewDocumentData | null;
  loading?: boolean;
  cancelled?: boolean;
  progress?: PageViewProgress | null;
  error?: string | null;
  onCancel?: () => void;
  onRetry?: () => void;
  onlyChanges: boolean;
  zoom?: number;
  mobileSide: "before" | "after";
  activeChangeIndex: number;
  onSelectChange: (index: number) => void;
  language: "ko" | "en";
}

interface PopoverState {
  targetId: string;
  side: PageViewSide;
  page: number;
  boxIndex: number;
}

function classNameForSide(side: PageViewSide, language: "ko" | "en") {
  if (side === "before") return language === "en" ? "Before" : "수정 전";
  return language === "en" ? "After" : "수정 후";
}

function kindFromName(name: string): PageViewKind | undefined {
  const lower = name.toLowerCase();
  if (lower.endsWith(".hwp") || lower.endsWith(".hwpx")) return "hwp";
  if (lower.endsWith(".docx")) return "docx";
  if (lower.endsWith(".doc")) return "doc";
  return undefined;
}

function pageKey(side: PageViewSide, page: number) {
  return `${side}:${page}`;
}

function overlayKey(targetId: string, side: PageViewSide, page: number, boxIndex: number) {
  return `${targetId}:${side}:${page}:${boxIndex}`;
}

function percent(value: number, total: number) {
  if (!Number.isFinite(value) || !Number.isFinite(total) || total <= 0) return "0%";
  return `${(value / total) * 100}%`;
}

function boxStyle(box: PageOverlayBox, page: PageDimension): CSSProperties {
  return {
    left: percent(box.x, page.width),
    top: percent(box.y, page.height),
    width: percent(box.w, page.width),
    height: percent(box.h, page.height),
  };
}

/**
 * Shared Original Page View for Hangul (rhwp worker) and Word (LibreOffice + pdf.js)
 * comparison results. Pages are rendered lazily near the viewport, changed areas are
 * keyboard-focusable overlays, and the selected change opens a clamped popover with the
 * before → after diff.
 */
export function PageView({
  beforeName,
  afterName,
  targets,
  data,
  loading = false,
  cancelled = false,
  progress = null,
  error = null,
  onCancel,
  onRetry,
  onlyChanges,
  zoom = 1,
  mobileSide,
  activeChangeIndex,
  onSelectChange,
  language,
}: PageViewProps) {
  const L = useCallback((korean: string, english: string) => (language === "en" ? english : korean), [language]);
  const [assets, setAssets] = useState<Record<string, RenderedPageAsset>>({});
  const [pageErrors, setPageErrors] = useState<Record<string, string>>({});
  const [popover, setPopover] = useState<PopoverState | null>(null);
  const requested = useRef(new Set<string>());
  const cardRefs = useRef(new Map<string, HTMLDivElement>());
  const overlayRefs = useRef(new Map<string, HTMLButtonElement>());
  const observerRef = useRef<IntersectionObserver | null>(null);
  const clickedTarget = useRef<string | null>(null);
  const retriedPages = useRef(new Set<string>());

  const kind = data?.kind ?? kindFromName(afterName) ?? kindFromName(beforeName);
  const beforePages = data?.beforePages ?? [];
  const afterPages = data?.afterPages ?? [];
  const pageCount = Math.max(beforePages.length, afterPages.length);

  const requestPage = useCallback((side: PageViewSide, page: number, force = false) => {
    if (!data) return;
    if (!(side === "before" ? beforePages[page] : afterPages[page])) return;
    const key = pageKey(side, page);
    if (!force && requested.current.has(key)) return;
    requested.current.add(key);
    setPageErrors((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
    void data.renderPage(side, page).then((asset) => {
      setAssets((current) => ({ ...current, [key]: asset }));
    }).catch((reason: unknown) => {
      requested.current.delete(key);
      if (reason instanceof DOMException && reason.name === "AbortError") return;
      const message = reason instanceof Error && reason.message
        ? reason.message
        : L("이 쪽을 그리지 못했습니다.", "Could not render this page.");
      setPageErrors((current) => ({ ...current, [key]: message }));
    });
  }, [data, L, beforePages, afterPages]);

  useEffect(() => {
    setAssets({});
    setPageErrors({});
    setPopover(null);
    requested.current.clear();
    overlayRefs.current.clear();
    retriedPages.current.clear();
  }, [data]);

  useEffect(() => {
    if (!data || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const element = entry.target as HTMLElement;
        const side = element.dataset.side as PageViewSide | undefined;
        const page = Number(element.dataset.page);
        if (!side || !Number.isInteger(page)) continue;
        requestPage(side, page);
      }
    }, { rootMargin: NEARBY_MARGIN });
    observerRef.current = observer;
    for (const element of cardRefs.current.values()) observer.observe(element);
    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, [data, requestPage]);

  const pageDimensions = useCallback((side: PageViewSide, page: number): PageDimension | undefined => (
    side === "before" ? beforePages[page] : afterPages[page]
  ), [beforePages, afterPages]);

  // Navigation from the change list: render the target page even when it is far from
  // the viewport, then scroll its first overlay into view and open the popover.
  useEffect(() => {
    if (!data || activeChangeIndex < 0) {
      setPopover(null);
      return;
    }
    const target = targets[activeChangeIndex];
    if (!target) {
      setPopover(null);
      return;
    }
    if (clickedTarget.current === target.id) {
      // The user opened this change by clicking its own overlay; keep that page.
      clickedTarget.current = null;
      return;
    }
    clickedTarget.current = null;
    const beforeBox = data.boxes.before[target.id]?.[0];
    const afterBox = data.boxes.after[target.id]?.[0];
    // Desktop shows both columns, so both pages must be drawn even when one column is
    // far from the viewport; the popover still follows the visible/primary side.
    if (beforeBox) requestPage("before", beforeBox.page, true);
    if (afterBox) requestPage("after", afterBox.page, true);
    const compact = typeof window !== "undefined"
      && typeof window.matchMedia === "function"
      && window.matchMedia("(max-width: 820px)").matches;
    const primary: PageViewSide | undefined = compact
      ? (mobileSide === "before" ? (beforeBox ? "before" : afterBox ? "after" : undefined) : (afterBox ? "after" : beforeBox ? "before" : undefined))
      : (afterBox ? "after" : beforeBox ? "before" : undefined);
    const box = primary === "before" ? beforeBox : primary === "after" ? afterBox : undefined;
    if (!primary || !box) {
      setPopover(null);
      return;
    }
    setPopover({ targetId: target.id, side: primary, page: box.page, boxIndex: 0 });
    const key = overlayKey(target.id, primary, box.page, 0);
    const frame = typeof requestAnimationFrame === "undefined" ? 0 : requestAnimationFrame(() => {
      overlayRefs.current.get(key)?.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
    });
    return () => {
      if (frame && typeof cancelAnimationFrame !== "undefined") cancelAnimationFrame(frame);
    };
  }, [activeChangeIndex, data, mobileSide, requestPage, targets]);

  useEffect(() => {
    if (!popover) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setPopover(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [popover]);

  const visiblePages = useMemo(() => {
    const pages = Array.from({ length: pageCount }, (_, index) => index);
    if (!onlyChanges || !data) return pages;
    return pages.filter((page) => targets.some((target) => (
      (data.boxes.before[target.id] ?? []).some((box) => box.page === page)
      || (data.boxes.after[target.id] ?? []).some((box) => box.page === page)
    )));
  }, [data, onlyChanges, pageCount, targets]);

  const closePopover = useCallback(() => setPopover(null), []);
  const activeTargetId = activeChangeIndex >= 0 ? targets[activeChangeIndex]?.id : undefined;

  const openPopover = useCallback((target: PageOverlayTarget, side: PageViewSide, page: number, boxIndex: number) => {
    setPopover({ targetId: target.id, side, page, boxIndex });
  }, []);

  const guide = kind === "hwp"
    ? L(
      "한글 원본 쪽은 rhwp(사이트의 한글 엔진)로 그린 모양입니다. 컴퓨터에 없는 글꼴은 비슷한 글꼴로 그려 줄 바꿈이 조금 다를 수 있습니다.",
      "Hangul pages are drawn by rhwp (this site's Hangul engine). Fonts missing on your computer are substituted, so line breaks may differ slightly.",
    )
    : L(
      "워드 원본 쪽은 사이트의 문서 변환기(LibreOffice)로 그린 모양입니다. Word와 글꼴·줄 바꿈이 조금 다를 수 있습니다. 바뀐 위치를 표시하기 위해 해당 칸에 연한 바탕색이 입혀집니다.",
      "Word pages are drawn by this site's document converter (LibreOffice). Fonts and line breaks may differ slightly from Word. Changed cells are lightly tinted to mark their positions.",
    );

  const diffContent = useCallback((target: PageOverlayTarget) => {
    const empty = L("(빈 칸)", "(empty)");
    const hasSegments = target.segments.length > 0;
    return (
      <>
        <span className="pv-diff-before">
          {target.beforeText
            ? (hasSegments
              ? target.segments.map((segment, index) => (segment.type === "added" ? null : (
                <span key={index} className={segment.type === "deleted" ? "pv-del" : undefined}>{segment.text}</span>
              )))
              : target.beforeText)
            : <em>{empty}</em>}
        </span>
        <span className="pv-diff-arrow" aria-hidden="true">→</span>
        <span className="pv-diff-after">
          {target.afterText
            ? (hasSegments
              ? target.segments.map((segment, index) => (segment.type === "deleted" ? null : (
                <span key={index} className={segment.type === "added" ? "pv-ins" : undefined}>{segment.text}</span>
              )))
              : target.afterText)
            : <em>{empty}</em>}
        </span>
      </>
    );
  }, [L]);

  const popoverTarget = popover ? targets.find((target) => target.id === popover.targetId) : undefined;
  const popoverBox = popover && popoverTarget ? data?.boxes[popover.side][popover.targetId]?.[popover.boxIndex] : undefined;
  const popoverPage = popover && popoverBox ? pageDimensions(popover.side, popoverBox.page) : undefined;
  const popoverStyle: CSSProperties = popoverBox && popoverPage
    ? (() => {
      const center = ((popoverBox.x + popoverBox.w / 2) / Math.max(1, popoverPage.width)) * 100;
      const below = ((popoverBox.y + popoverBox.h) / Math.max(1, popoverPage.height)) * 100;
      const above = (popoverBox.y / Math.max(1, popoverPage.height)) * 100;
      return below > 62
        ? { left: `clamp(8px, calc(${center}% - 160px), calc(100% - 328px))`, bottom: `calc(${100 - above}% + 8px)` }
        : { left: `clamp(8px, calc(${center}% - 160px), calc(100% - 328px))`, top: `calc(${below}% + 8px)` };
    })()
    : {};

  const renderCard = (side: PageViewSide, page: number) => {
    if (!data) return null;
    const dimensions = pageDimensions(side, page);
    const key = pageKey(side, page);
    const asset = assets[key];
    const pageError = pageErrors[key];
    const sideLabel = classNameForSide(side, language);
    return (
      <div
        className="pv-card"
        data-side={side}
        data-page={page}
        key={key}
        ref={(element) => {
          const reference = pageKey(side, page);
          if (element) {
            cardRefs.current.set(reference, element);
            observerRef.current?.observe(element);
            return;
          }
          const existing = cardRefs.current.get(reference);
          if (existing) observerRef.current?.unobserve(existing);
          cardRefs.current.delete(reference);
        }}
      >
        {!dimensions ? (
          <div className="pv-missing">{L("이 쪽 없음", "No matching page")}</div>
        ) : (
          <>
            <span className="pv-pno">{L(`${page + 1} / ${(side === "before" ? beforePages : afterPages).length}쪽`, `Page ${page + 1} / ${(side === "before" ? beforePages : afterPages).length}`)}</span>
            <div className="pv-sheet" style={{ aspectRatio: `${dimensions.width} / ${dimensions.height}` }}>
              {asset
                ? <img
                  src={asset.url}
                  alt={L(`${sideLabel} ${page + 1}쪽`, `${sideLabel} page ${page + 1}`)}
                  draggable={false}
                  onError={() => {
                    // The LRU cache may have revoked this object URL after many pages
                    // were viewed; drop it and draw the page again, once per page.
                    setAssets((current) => {
                      if (!(key in current)) return current;
                      const next = { ...current };
                      delete next[key];
                      return next;
                    });
                    if (retriedPages.current.has(key)) {
                      setPageErrors((current) => ({
                        ...current,
                        [key]: L("이 쪽을 다시 그리지 못했습니다.", "Could not redraw this page."),
                      }));
                      return;
                    }
                    retriedPages.current.add(key);
                    requested.current.delete(key);
                    requestPage(side, page);
                  }}
                />
                : <div className="pv-paper" role="img" aria-label={L(`${sideLabel} ${page + 1}쪽을 그리는 중`, `Rendering ${sideLabel.toLowerCase()} page ${page + 1}`)} />}
              {pageError && (
                <div className="pv-page-error" role="alert">
                  <span>{pageError}</span>
                  <button type="button" onClick={() => requestPage(side, page, true)}>{L("다시 시도", "Try again")}</button>
                </div>
              )}
              {targets.map((target, targetIndex) => {
                const allBoxes = data.boxes[side][target.id] ?? [];
                const pageBoxes = allBoxes.filter((box) => box.page === page);
                if (!pageBoxes.length) return null;
                return pageBoxes.map((box, pageBoxIndex) => {
                  const boxIndex = allBoxes.indexOf(box);
                  return (
                  <button
                    type="button"
                    className="pv-ov"
                    data-side={side}
                    key={`${target.id}:${pageBoxIndex}`}
                    style={boxStyle(box, dimensions)}
                    data-active={activeTargetId === target.id ? "true" : undefined}
                    aria-current={activeTargetId === target.id ? "true" : undefined}
                    title={`${target.number}. ${target.label}${target.header ? ` · ${target.header}` : ""}`}
                    aria-label={L(`${target.number}번 변경: ${target.label}${target.header ? ` · ${target.header}` : ""}`, `Change ${target.number}: ${target.label}${target.header ? ` · ${target.header}` : ""}`)}
                    aria-pressed={popover?.targetId === target.id && popover.side === side && popover.page === page && popover.boxIndex === boxIndex}
                    onClick={() => {
                      clickedTarget.current = target.id;
                      openPopover(target, side, page, boxIndex);
                      onSelectChange(targetIndex);
                    }}
                    ref={(element) => {
                      if (element) overlayRefs.current.set(overlayKey(target.id, side, page, boxIndex), element);
                      else overlayRefs.current.delete(overlayKey(target.id, side, page, boxIndex));
                    }}
                  >
                    {pageBoxIndex === 0 && <b>{target.number}</b>}
                  </button>
                  );
                });
              })}
              {popover && popoverTarget && popover.side === side && popover.page === page && popoverBox && (
                <div
                  className="pv-pop"
                  role="dialog"
                  aria-label={L(`${popoverTarget.number}번 변경 내용`, `Change ${popoverTarget.number} details`)}
                  style={popoverStyle}
                >
                  <div className="pv-pop-head">
                    <strong>{popoverTarget.number}. {popoverTarget.label}{popoverTarget.header ? ` · ${popoverTarget.header}` : ""}</strong>
                    <button type="button" className="pv-pop-close" onClick={closePopover} aria-label={L("닫기", "Close")}>×</button>
                  </div>
                  <div className="pv-diff">{diffContent(popoverTarget)}</div>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    );
  };

  const progressPercent = Math.max(0, Math.min(100, progress?.percent ?? 0));

  return (
    <section className="pv" aria-label={L("원본 쪽 보기", "Original page view")}>
      <p className="pv-note" role="note">{guide}</p>
      {data?.overlaysUnavailableReason && (
        <div className="pv-warn" role="status">{data.overlaysUnavailableReason}</div>
      )}

      {error && (
        <div className="pv-state pv-state-error" role="alert">
          <strong>{L("원본 쪽을 불러오지 못했습니다.", "Could not load the original pages.")}</strong>
          <p>{error}</p>
          {onRetry && <button type="button" className="pv-action" onClick={onRetry}>{L("다시 시도", "Try again")}</button>}
        </div>
      )}

      {!error && loading && (
        <div className="pv-state pv-state-loading" aria-live="polite">
          <div
            className="pv-progress"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progressPercent)}
          >
            <span style={{ width: `${progressPercent}%` }} />
          </div>
          <p>{progress?.message ?? L("원본 쪽을 준비하는 중…", "Preparing the original pages…")}</p>
          {onCancel && <button type="button" className="pv-action" onClick={onCancel}>{L("취소", "Cancel")}</button>}
        </div>
      )}

      {!error && data && (
        <div className="pv-scroll">
          <div
            className="pv-grid"
            data-mobile-side={mobileSide}
            style={{ width: `calc(100% * ${zoom})` }}
          >
            <div className="pv-side-head" data-side="before">
              <span className="pv-chip" data-side="before">{L("수정 전", "Before")}</span>
              <span className="pv-name" title={beforeName}>{beforeName}</span>
            </div>
            <div className="pv-side-head" data-side="after">
              <span className="pv-chip" data-side="after">{L("수정 후", "After")}</span>
              <span className="pv-name" title={afterName}>{afterName}</span>
            </div>
            {visiblePages.length === 0 && (
              <div className="pv-state pv-state-empty">
                <strong>{L("변경이 표시된 쪽이 없습니다.", "No page contains a highlighted change.")}</strong>
              </div>
            )}
            {visiblePages.map((page) => (
              <div className="pv-row" key={`row:${page}`}>
                {renderCard("before", page)}
                {renderCard("after", page)}
              </div>
            ))}
          </div>
        </div>
      )}

      {!error && !data && !loading && (
        <div className="pv-state" aria-live="polite">
          <p>
            {cancelled
              ? L("원본 쪽 불러오기를 취소했습니다.", "Original page loading was cancelled.")
              : L("원본 쪽을 아직 불러오지 않았습니다.", "The original pages have not been loaded yet.")}
          </p>
          {onRetry && <button type="button" className="pv-action" onClick={onRetry}>{L("다시 시도", "Try again")}</button>}
        </div>
      )}
    </section>
  );
}
