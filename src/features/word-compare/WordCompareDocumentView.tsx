import { ArrowLeft, ArrowRight, MessageSquare, TextSearch } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useAppLanguage } from "../../i18n/routing";
import { cn } from "../../lib/utils";
import { Button } from "../../components/ui/button";
import { buildPageOverlayTargets } from "../document-compare/pageView/changeTargets";
import { PageView } from "../document-compare/pageView/PageView";
import { usePageViewSession } from "../document-compare/pageView/usePageViewSession";
import type { DocumentChangeTarget } from "../document-compare/documentChangeTargets";
import { OriginalTable, SideDiffText } from "./OriginalTable";
import { WideTableSplit } from "./WideTableSplit";
import { computeHalfFitScale, shouldStackWideTable, tableNaturalWidthPx } from "./tableFold";
import {
  DOCUMENT_COLUMN_GAP_PX,
  DOCUMENT_SIDE_PADDING_PX,
  MOBILE_BREAKPOINT_PX,
  MOBILE_MIN_TABLE_SCALE,
  type WideTableLayoutMode,
} from "./tableViewConfig";
import type { WordCommentViewItem, WordDocumentViewItem, WordTableComparison } from "./types";
import {
  documentBlockClasses,
  documentMetadataClasses,
  documentParagraphClasses,
  inlineCommentClasses,
  type DocumentRenderRow,
} from "./wordCompareResultHelpers";

export function OriginalPageComparison({
  beforeName,
  afterName,
  mobileSide,
  targets,
  overlayTargets,
  activeTarget,
  currentIndex,
  onPrev,
  onNext,
  onSelectTargetIndex,
  onlyChanges,
  zoom,
  language,
  session,
}: {
  beforeName: string;
  afterName: string;
  mobileSide: "before" | "after";
  targets: DocumentChangeTarget[];
  overlayTargets: ReturnType<typeof buildPageOverlayTargets>;
  activeTarget?: DocumentChangeTarget;
  currentIndex: number;
  onPrev: () => void;
  onNext: () => void;
  onSelectTargetIndex: (index: number) => void;
  onlyChanges: boolean;
  zoom: number;
  language: "ko" | "en";
  session: ReturnType<typeof usePageViewSession>;
}) {
  const activeLabel = activeTarget
    ? `${activeTarget.label}${activeTarget.columnHeader ? ` · ${activeTarget.columnHeader}` : ""}`
    : "";
  return (
    <>
      <div className="mt-2.5 grid grid-cols-[minmax(0,1fr)_156px] items-start gap-x-3 max-[1599px]:grid-cols-[minmax(0,1fr)_52px] max-[1599px]:gap-x-2 max-[820px]:grid-cols-1" data-testid="document-original-page-scroll">
        {!!targets.length && <nav className="sticky top-[80px] col-start-2 row-start-1 flex flex-col items-stretch gap-2 self-start max-[820px]:hidden" data-testid="document-change-rail" aria-label={language === "en" ? "Navigate changes" : "변경 내용 이동"}>
          <Button variant="secondary" className="min-w-0 justify-center rounded-xl max-[1599px]:whitespace-normal max-[1599px]:leading-[1.3]" type="button" onClick={onPrev} disabled={currentIndex === 0} aria-label={language === "en" ? "Previous change" : "이전 변경"} title={language === "en" ? "Previous change" : "이전 변경"}><ArrowLeft size={14} aria-hidden="true" /> <span className="min-[1600px]:inline max-[1599px]:hidden">{language === "en" ? "Previous" : "이전"}</span></Button>
          <span className="min-w-0 text-center text-[13px] font-extrabold text-muted-foreground">{currentIndex < 0 ? `– / ${targets.length}` : `${currentIndex + 1} / ${targets.length}`}</span>
          <Button variant="secondary" className="min-w-0 justify-center rounded-xl max-[1599px]:whitespace-normal max-[1599px]:leading-[1.3]" type="button" onClick={onNext} disabled={currentIndex === targets.length - 1} aria-label={language === "en" ? "Next change" : "다음 변경"} title={language === "en" ? "Next change" : "다음 변경"}><span className="min-[1600px]:inline max-[1599px]:hidden">{language === "en" ? "Next" : "다음"}</span> <ArrowRight size={14} aria-hidden="true" /></Button>
        </nav>}
        <div className="col-start-1 row-start-1 min-w-0 rounded-2xl border border-border bg-slate-200 p-4 max-[820px]:col-start-1 max-[820px]:row-start-2 max-[820px]:p-2.5 dark:bg-slate-800" data-testid="document-original-page-view">
          <PageView
            beforeName={beforeName}
            afterName={afterName}
            targets={overlayTargets}
            data={session.data}
            loading={session.loading}
            cancelled={session.cancelled}
            progress={session.progress}
            error={session.error}
            onCancel={session.cancel}
            onRetry={session.retry}
            onlyChanges={onlyChanges}
            zoom={zoom}
            mobileSide={mobileSide}
            activeChangeIndex={currentIndex}
            onSelectChange={onSelectTargetIndex}
            language={language}
          />
        </div>
      </div>
      {!!targets.length && <div className="doc-cmp-mobile-nav" data-testid="document-mobile-nav">
        <Button variant="secondary" type="button" className="justify-center rounded-xl" onClick={onPrev} disabled={currentIndex === 0} aria-label={language === "en" ? "Previous change" : "이전 변경"}><ArrowLeft size={14} aria-hidden="true" /> {language === "en" ? "Previous" : "이전"}</Button>
        <span className="text-center text-[13px] font-extrabold text-muted-foreground">{currentIndex < 0 ? `– / ${targets.length}` : `${currentIndex + 1} / ${targets.length}`}</span>
        <Button variant="secondary" type="button" className="justify-center rounded-xl" onClick={onNext} disabled={currentIndex === targets.length - 1} aria-label={language === "en" ? "Next change" : "다음 변경"}>{language === "en" ? "Next" : "다음"} <ArrowRight size={14} aria-hidden="true" /></Button>
        <span className="doc-cmp-mobile-current">{activeLabel || (language === "en" ? "Press next to jump to a change" : "다음 변경을 누르면 그 위치로 이동합니다")}</span>
      </div>}
    </>
  );
}

export function DocumentPageComparison({
  beforeName,
  afterName,
  mobileSide,
  rows,
  tables,
  targets,
  activeTarget,
  currentIndex,
  onPrev,
  onNext,
  onExpandItems,
  onSelectTargetIndex,
  showOnlyChanges,
  zoom,
  wideTableLayoutMode,
}: {
  mobileSide: "before" | "after";
  beforeName: string;
  afterName: string;
  rows: DocumentRenderRow[];
  tables: WordTableComparison[];
  targets: DocumentChangeTarget[];
  activeTarget?: DocumentChangeTarget;
  currentIndex: number;
  onPrev: () => void;
  onNext: () => void;
  onExpandItems: (from: number, to: number) => void;
  onSelectTargetIndex: (index: number) => void;
  showOnlyChanges: boolean;
  zoom: number;
  wideTableLayoutMode: WideTableLayoutMode;
}) {
  const language = useAppLanguage();
  const [deskRef, deskWidth] = useElementWidth<HTMLDivElement>();
  const measuredWidth = deskWidth || 1024;
  const isMobile = measuredWidth <= MOBILE_BREAKPOINT_PX;
  const halfAvailable = Math.max(0, (measuredWidth - DOCUMENT_COLUMN_GAP_PX) / 2 - DOCUMENT_SIDE_PADDING_PX);
  const activeLabel = activeTarget
    ? `${activeTarget.label}${activeTarget.columnHeader ? ` · ${activeTarget.columnHeader}` : ""}`
    : "";
  const lastItemIndex = rows.reduce((last, row) => row.type === "item" ? Math.max(last, row.index) : last, 0);
  if (!rows.length) return <div className="mt-3 grid min-h-32 place-items-center content-center gap-2 rounded-2xl border border-dashed border-border text-muted-foreground" data-testid="document-empty-result"><TextSearch size={22} /><strong className="text-sm">{language === "en" ? "There is no content to compare in this area." : "이 영역에는 비교할 내용이 없습니다."}</strong></div>;

  return (
    <>
      <div className="mt-2.5 grid grid-cols-[minmax(0,1fr)_156px] items-start gap-x-3 max-[1599px]:grid-cols-[minmax(0,1fr)_52px] max-[1599px]:gap-x-2 max-[820px]:grid-cols-1" data-testid="document-page-scroll">
        {!!targets.length && <nav className="sticky top-[80px] col-start-2 row-start-1 flex flex-col items-stretch gap-2 self-start max-[820px]:hidden" data-testid="document-change-rail" aria-label={language === "en" ? "Navigate changes" : "변경 내용 이동"}>
          <Button variant="secondary" className="min-w-0 justify-center rounded-xl max-[1599px]:whitespace-normal max-[1599px]:leading-[1.3]" type="button" onClick={onPrev} disabled={currentIndex === 0} aria-label={language === "en" ? "Previous change" : "이전 변경"} title={language === "en" ? "Previous change" : "이전 변경"}><ArrowLeft size={14} aria-hidden="true" /> <span className="min-[1600px]:inline max-[1599px]:hidden">{language === "en" ? "Previous" : "이전"}</span></Button>
          <span className="min-w-0 text-center text-[13px] font-extrabold text-muted-foreground">{currentIndex < 0 ? `– / ${targets.length}` : `${currentIndex + 1} / ${targets.length}`}</span>
          <Button variant="secondary" className="min-w-0 justify-center rounded-xl max-[1599px]:whitespace-normal max-[1599px]:leading-[1.3]" type="button" onClick={onNext} disabled={currentIndex === targets.length - 1} aria-label={language === "en" ? "Next change" : "다음 변경"} title={language === "en" ? "Next change" : "다음 변경"}><span className="min-[1600px]:inline max-[1599px]:hidden">{language === "en" ? "Next" : "다음"}</span> <ArrowRight size={14} aria-hidden="true" /></Button>
        </nav>}
        <div ref={deskRef} className="doc-cmp-desk col-start-1 row-start-1 min-w-0 overflow-x-auto overscroll-x-contain rounded-2xl border border-border bg-slate-200 focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-[var(--wl-focus)] max-[820px]:col-start-1 max-[820px]:row-start-2 dark:bg-slate-800" role="region" aria-label={language === "en" ? "Side-by-side document scroll area" : "수정 전후 문서 가로 스크롤 영역"} tabIndex={0}>
        <div className="grid min-w-0 grid-cols-2 gap-x-[22px] p-5 text-[#1d1d1f] max-[820px]:min-w-0" role="table" data-testid="document-page-view" data-mobile-side={mobileSide} aria-label={language === "en" ? "Full before-and-after document comparison" : "수정 전후 문서 전체 비교"}>
          <div role="row" className="col-span-full grid grid-cols-2 gap-x-[22px] max-[820px]:grid-cols-1">
          <div className="sticky top-0 z-[3] flex min-w-0 items-center gap-2 rounded-t-lg border border-b-0 border-[#d5d5da] bg-white/[.97] px-9 py-3 shadow-[0_-3px_14px_rgba(35,38,45,.08)]" role="columnheader" data-document-side="before"><span className="shrink-0 rounded-md bg-[#efeff2] px-1.5 py-1 text-xs font-extrabold text-[#606066]">{language === "en" ? "Before" : "수정 전"}</span><strong className="overflow-hidden text-ellipsis whitespace-nowrap text-sm">{beforeName}</strong></div>
          <div className="sticky top-0 z-[3] flex min-w-0 items-center gap-2 rounded-t-lg border border-b-0 border-[#d5d5da] bg-white/[.97] px-9 py-3 shadow-[0_-3px_14px_rgba(35,38,45,.08)]" role="columnheader" data-document-side="after"><span className="shrink-0 rounded-md bg-[#efeff2] px-1.5 py-1 text-xs font-extrabold text-[#606066]">{language === "en" ? "After" : "수정 후"}</span><strong className="overflow-hidden text-ellipsis whitespace-nowrap text-sm">{afterName}</strong></div>
          </div>
          {rows.map((row) => {
            if (row.type === "fold") {
              const parts = [
                row.paragraphs ? (language === "en" ? `${row.paragraphs} paragraphs` : `문단 ${row.paragraphs}개`) : "",
                row.tables ? (language === "en" ? `${row.tables} tables` : `표 ${row.tables}개`) : "",
              ].filter(Boolean).join(" · ");
              return (
                <div className="col-span-full" role="row" data-document-kind="fold" key={`fold-${row.from}-${row.to}`}>
                  <div role="cell" className="col-span-full">
                    <button type="button" className="doc-cmp-parafold" onClick={() => onExpandItems(row.from, row.to)}>
                      {language === "en" ? `⋯ ${parts} unchanged folded · press to expand` : `⋯ 바뀌지 않은 ${parts} 접힘 · 눌러서 펼치기`}
                    </button>
                  </div>
                </div>
              );
            }
            const { item, index } = row;
            const table = item.blockType === "table" && item.tableIndex !== undefined
              ? tables.find((candidate) => candidate.index === item.tableIndex)
              : undefined;
            if (table) {
              const layout = table.layout?.after ?? table.layout?.before;
              const columnCount = Math.max(table.after[0]?.length ?? 0, table.before[0]?.length ?? 0, layout?.colWidths.length ?? 0, 1);
              const naturalWidth = tableNaturalWidthPx(layout, columnCount);
              const wide = shouldStackWideTable(computeHalfFitScale(naturalWidth, halfAvailable), isMobile, wideTableLayoutMode);
              if (wide) {
                return (
                  <WideTableSplit
                    key={`wide-${index}`}
                    table={table}
                    itemIndex={index}
                    itemKind={item.kind}
                    beforeName={beforeName}
                    afterName={afterName}
                    zoom={zoom}
                    foldUnchanged={showOnlyChanges}
                    availableWidthPx={measuredWidth}
                    halfAvailablePx={halfAvailable}
                    targets={targets}
                    activeTarget={activeTarget}
                    onSelectTargetIndex={onSelectTargetIndex}
                    elementId={item.kind === "unchanged" ? undefined : `comparison-change-${index}`}
                    activeBlock={activeTarget?.kind === "block" && activeTarget.itemIndex === index}
                    layoutMode={wideTableLayoutMode}
                  />
                );
              }
              const fit = isMobile
                ? Math.max(MOBILE_MIN_TABLE_SCALE, Math.min(1, (measuredWidth - 60) / Math.max(1, naturalWidth)))
                : computeHalfFitScale(naturalWidth, halfAvailable);
              return (
                <div id={item.kind === "unchanged" ? undefined : `comparison-change-${index}`} data-active-change={activeTarget?.kind === "block" && activeTarget.itemIndex === index ? "true" : undefined} className={cn("col-span-full grid grid-cols-2 gap-x-[22px] max-[820px]:grid-cols-1", activeTarget?.kind === "block" && activeTarget.itemIndex === index && "doc-cmp-focus-pulse")} data-document-kind={item.kind} data-table-block="true" role="row" key={`${item.section}-${item.beforeLocation}-${item.afterLocation}-${index}`}>
                  <DocumentBlock item={item} itemIndex={index} side="before" table={table} scale={fit * zoom} foldUnchanged={showOnlyChanges} targets={targets} activeTarget={activeTarget} onSelectTargetIndex={onSelectTargetIndex} first={index === 0} last={index === lastItemIndex} />
                  <DocumentBlock item={item} itemIndex={index} side="after" table={table} scale={fit * zoom} foldUnchanged={showOnlyChanges} targets={targets} activeTarget={activeTarget} onSelectTargetIndex={onSelectTargetIndex} first={index === 0} last={index === lastItemIndex} />
                </div>
              );
            }
            return (
              <div id={item.kind === "unchanged" ? undefined : `comparison-change-${index}`} data-active-change={activeTarget?.kind === "block" && activeTarget.itemIndex === index ? "true" : undefined} className={cn("col-span-full grid grid-cols-2 gap-x-[22px] max-[820px]:grid-cols-1", activeTarget?.kind === "block" && activeTarget.itemIndex === index && "doc-cmp-focus-pulse")} data-document-kind={item.kind} role="row" key={`${item.section}-${item.beforeLocation}-${item.afterLocation}-${index}`}>
                <DocumentBlock item={item} itemIndex={index} side="before" scale={1} foldUnchanged={showOnlyChanges} targets={targets} activeTarget={activeTarget} onSelectTargetIndex={onSelectTargetIndex} first={index === 0} last={index === lastItemIndex} />
                <DocumentBlock item={item} itemIndex={index} side="after" scale={1} foldUnchanged={showOnlyChanges} targets={targets} activeTarget={activeTarget} onSelectTargetIndex={onSelectTargetIndex} first={index === 0} last={index === lastItemIndex} />
              </div>
            );
          })}
        </div>
        </div>
      </div>
      {!!targets.length && <div className="doc-cmp-mobile-nav" data-testid="document-mobile-nav">
        <Button variant="secondary" type="button" className="justify-center rounded-xl" onClick={onPrev} disabled={currentIndex === 0} aria-label={language === "en" ? "Previous change" : "이전 변경"}><ArrowLeft size={14} aria-hidden="true" /> {language === "en" ? "Previous" : "이전"}</Button>
        <span className="text-center text-[13px] font-extrabold text-muted-foreground">{currentIndex < 0 ? `– / ${targets.length}` : `${currentIndex + 1} / ${targets.length}`}</span>
        <Button variant="secondary" type="button" className="justify-center rounded-xl" onClick={onNext} disabled={currentIndex === targets.length - 1} aria-label={language === "en" ? "Next change" : "다음 변경"}>{language === "en" ? "Next" : "다음"} <ArrowRight size={14} aria-hidden="true" /></Button>
        <span className="doc-cmp-mobile-current">{activeLabel || (language === "en" ? "Press next to jump to a change" : "다음 변경을 누르면 그 위치로 이동합니다")}</span>
      </div>}
    </>
  );
}

function DocumentBlock({ item, itemIndex, side, table, scale, foldUnchanged, targets, activeTarget, onSelectTargetIndex, first, last }: {
  item: WordDocumentViewItem;
  itemIndex: number;
  side: "before" | "after";
  table?: WordTableComparison;
  scale: number;
  foldUnchanged: boolean;
  targets: DocumentChangeTarget[];
  activeTarget?: DocumentChangeTarget;
  onSelectTargetIndex?: (index: number) => void;
  first: boolean;
  last: boolean;
}) {
  const language = useAppLanguage();
  const { t } = useTranslation("features");
  const location = side === "before" ? item.beforeLocation : item.afterLocation;
  const text = side === "before" ? item.before : item.after;
  const objectLabels = (item as WordDocumentViewItem & {objectLabels?:string[]}).objectLabels ?? [];
  const formattingLabels = (item as WordDocumentViewItem & { formattingLabels?: string[] }).formattingLabels ?? [];
  if (table) {
    const tableMissing = side === "before" ? table.beforeIndex === null : table.afterIndex === null;
    return (
      <div className={documentBlockClasses(item, side, tableMissing, first, last, true)} data-document-side={side} data-document-kind={item.kind} data-missing={tableMissing || undefined} role="cell">
        <div className={documentMetadataClasses(item, true)} data-testid="document-block-meta">
          <small className="sr-only">{location || (side === "before" ? (language === "en" ? "Not in before" : "수정 전에는 없음") : (language === "en" ? "Not in after" : "수정 후에는 없음"))}</small>
          {(item.kind !== "unchanged" || item.moved) && <span className="rounded-md bg-[#f0f0f3]/90 px-1.5 py-1 text-xs font-extrabold text-[#57575e]">{t(`documentCompare.changeKindBadge.${item.kind}`)}{item.moved && item.kind !== "moved" ? ` · ${t("documentCompare.changeKind.moved")}` : ""}</span>}
        </div>
        {objectLabels.length > 0 && <p className="my-1 text-xs text-blue-700">{objectLabels.join(" · ")}</p>}
        {formattingLabels.length > 0 && <p className="my-1 text-xs text-violet-700" data-testid="document-formatting-labels">{formattingLabels.join(" · ")}</p>}
        {tableMissing
          ? <p className="m-0 text-center font-sans text-[13px] text-[#99999f]">{side === "before" ? (language === "en" ? "Table added" : "추가된 표") : (language === "en" ? "Table deleted" : "삭제된 표")}</p>
          : <OriginalTable
              table={table}
              side={side}
              itemIndex={itemIndex}
              scale={scale}
              foldUnchanged={foldUnchanged}
              targets={targets}
              activeTarget={activeTarget}
              onSelectTargetIndex={onSelectTargetIndex}
            />}
      </div>
    );
  }
  const isMissing = !location && !text;
  const isChangedSide = (side === "before" && (item.kind === "deleted" || item.kind === "changed"))
    || (side === "after" && (item.kind === "added" || item.kind === "changed"));

  return (
    <div className={documentBlockClasses(item, side, isMissing, first, last, false)} data-document-side={side} data-document-kind={item.kind} data-document-section={item.section} data-missing={isMissing || undefined} role="cell">
      <div className={documentMetadataClasses(item, false)} data-testid="document-block-meta">
        <small className="sr-only">{location || (side === "before" ? (language === "en" ? "Not in before" : "수정 전에는 없음") : (language === "en" ? "Not in after" : "수정 후에는 없음"))}</small>
        {(item.kind !== "unchanged" || item.moved) && <span className="rounded-md bg-[#f0f0f3]/90 px-1.5 py-1 text-xs font-extrabold text-[#57575e]">{t(`documentCompare.changeKindBadge.${item.kind}`)}{item.moved && item.kind !== "moved" ? ` · ${t("documentCompare.changeKind.moved")}` : ""}</span>}
      </div>
      {isMissing
        ? <p className="m-0 text-center font-sans text-[13px] text-[#99999f]">{item.kind === "added" ? (language === "en" ? "Added item" : "추가된 항목") : (language === "en" ? "Deleted item" : "삭제된 항목")}</p>
        : <p className={documentParagraphClasses(item.kind)}>
          {isChangedSide || item.kind === "added" || item.kind === "deleted"
            ? <SideDiffText segments={item.segments} side={side} fallback={text} />
            : text || "\u00a0"}
        </p>}
      {objectLabels.length > 0 && <p className="my-1 text-xs text-blue-700">{objectLabels.join(" · ")}</p>}
        {formattingLabels.length > 0 && <p className="my-1 text-xs text-violet-700" data-testid="document-formatting-labels">{formattingLabels.join(" · ")}</p>}
      <InlineComments comments={item.comments ?? []} side={side} />
    </div>
  );
}

function InlineComments({ comments, side }: { comments: WordCommentViewItem[]; side: "before" | "after" }) {
  const language = useAppLanguage();
  const visibleComments = comments.filter((comment) => side === "before" ? comment.before : comment.after);
  if (!visibleComments.length) return null;

  return (
    <div className="mt-3 flex flex-col gap-1.5 border-t border-dashed border-amber-300 pt-2.5">
      {visibleComments.map((comment, index) => {
        const author = side === "before" ? comment.beforeAuthor : comment.afterAuthor;
        const commentId = side === "before" ? comment.beforeId : comment.afterId;
        const text = side === "before" ? comment.before : comment.after;
        return (
          <aside className={inlineCommentClasses(comment.kind)} data-comment-kind={comment.kind} key={`${commentId}-${index}`}>
            <div className="flex items-center gap-1.5 text-amber-800 [&_svg]:shrink-0"><MessageSquare size={11} /><strong className="text-xs">{language === "en" ? "Comment" : "메모"}{author ? ` · ${author}` : ""}</strong></div>
            <p className="mt-1.5 font-sans text-[13px] leading-relaxed text-amber-950"><SideDiffText segments={comment.segments} side={side} fallback={text} /></p>
          </aside>
        );
      })}
    </div>
  );
}

function useElementWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => setWidth(element.clientWidth);
    update();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", update);
      return () => window.removeEventListener("resize", update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}
