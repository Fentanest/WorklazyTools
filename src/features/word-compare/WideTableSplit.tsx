import { useRef } from "react";

import { useAppLanguage } from "../../i18n/routing";
import type { WordTableComparison } from "../excel-merger/types";
import type { DocumentChangeTarget } from "../document-compare/documentChangeTargets";
import { OriginalTable } from "./OriginalTable";
import { computeHalfFitScale, tableNaturalWidthPx } from "./tableFold";
import { WIDE_TABLE_STACK_THRESHOLD, type WideTableLayoutMode } from "./tableViewConfig";

export interface WideTableSplitProps {
  table: WordTableComparison;
  itemIndex: number;
  itemKind: string;
  beforeName: string;
  afterName: string;
  zoom: number;
  foldUnchanged: boolean;
  availableWidthPx: number;
  halfAvailablePx: number;
  targets: DocumentChangeTarget[];
  activeTarget?: DocumentChangeTarget;
  onSelectTargetIndex?: (index: number) => void;
  elementId?: string;
  activeBlock?: boolean;
  layoutMode?: WideTableLayoutMode;
}

/** Desktop-only layout for a table that cannot stay readable at half width: the before
 *  and after tables sit in two panes that share horizontal and vertical scrolling, with
 *  their header rows pinned inside each pane. */
export function WideTableSplit({
  table,
  itemIndex,
  itemKind,
  beforeName,
  afterName,
  zoom,
  foldUnchanged,
  availableWidthPx,
  halfAvailablePx,
  targets,
  activeTarget,
  onSelectTargetIndex,
  elementId,
  activeBlock = false,
  layoutMode = "auto",
}: WideTableSplitProps) {
  const language = useAppLanguage();
  const beforeRef = useRef<HTMLDivElement>(null);
  const afterRef = useRef<HTMLDivElement>(null);
  const lock = useRef(false);
  const layout = table.layout?.after ?? table.layout?.before;
  const columnCount = Math.max(table.after[0]?.length ?? 0, table.before[0]?.length ?? 0, layout?.colWidths.length ?? 0, 1);
  const naturalWidth = tableNaturalWidthPx(layout, columnCount);
  const fullAvailable = Math.max(240, availableWidthPx - 48);
  const fitScale = Math.min(1, fullAvailable / Math.max(1, naturalWidth));
  const scale = fitScale * zoom;
  const halfPercent = Math.round(computeHalfFitScale(naturalWidth, Math.max(1, halfAvailablePx)) * 100);
  const alwaysStacked = layoutMode === "stacked" && halfPercent >= Math.round(WIDE_TABLE_STACK_THRESHOLD * 100);
  const rowCount = table.after.length || table.before.length;
  const columnLabel = columnCount;

  const follow = (source: HTMLDivElement | null, partner: HTMLDivElement | null) => {
    if (!source || !partner || lock.current) return;
    lock.current = true;
    partner.scrollTop = source.scrollTop;
    partner.scrollLeft = source.scrollLeft;
    requestAnimationFrame(() => { lock.current = false; });
  };

  return (
    <div
      id={elementId}
      className={`doc-cmp-wide col-span-full${activeBlock ? " doc-cmp-focus-pulse" : ""}`}
      role="row"
      data-document-kind={itemKind}
      data-table-block="true"
      data-active-change={activeBlock ? "true" : undefined}
      data-testid="document-wide-table"
    >
      <div className="doc-cmp-wide-head">
        <strong>{language === "en" ? `Table ${table.index + 1}` : `표 ${table.index + 1}`} · {rowCount}{language === "en" ? " rows" : "행"} {columnLabel}{language === "en" ? " cols" : "열"}</strong>
        <span className="doc-cmp-wide-note">
          {language === "en"
            ? alwaysStacked
              ? "Always stacked layout selected · The two panes scroll together."
              : `At half width this table would shrink to ${halfPercent}%, so both versions are shown above and below. The two panes scroll together.`
            : alwaysStacked
              ? "항상 위아래 보기 선택됨 · 두 창은 함께 움직입니다"
              : `반쪽 폭에서는 ${halfPercent}%로 줄어 읽기 어려워 위아래로 나눠 보여 줍니다 · 두 창은 함께 움직입니다`}
        </span>
        <span className="doc-cmp-scale">{Math.round(scale * 100)}%</span>
      </div>
      <div className="doc-cmp-wide-pane" role="cell" data-document-side="before">
        <div className="doc-cmp-wide-bar" data-document-side="before">
          <strong>{language === "en" ? "Before" : "수정 전"}</strong><span>{beforeName}</span>
        </div>
        <div
          className="doc-cmp-wide-scroll"
          ref={beforeRef}
          role="region"
          tabIndex={0}
          aria-label={language === "en" ? `Before table ${table.index + 1} scroll area` : `수정 전 표 ${table.index + 1} 스크롤 영역`}
          onScroll={() => follow(beforeRef.current, afterRef.current)}
        >
          <OriginalTable
            table={table}
            side="before"
            itemIndex={itemIndex}
            scale={scale}
            foldUnchanged={foldUnchanged}
            targets={targets}
            activeTarget={activeTarget}
            onSelectTargetIndex={onSelectTargetIndex}
            caption={false}
          />
        </div>
      </div>
      <div className="doc-cmp-wide-pane" role="cell" data-document-side="after">
        <div className="doc-cmp-wide-bar" data-document-side="after">
          <strong>{language === "en" ? "After" : "수정 후"}</strong><span>{afterName}</span>
        </div>
        <div
          className="doc-cmp-wide-scroll"
          ref={afterRef}
          role="region"
          tabIndex={0}
          aria-label={language === "en" ? `After table ${table.index + 1} scroll area` : `수정 후 표 ${table.index + 1} 스크롤 영역`}
          onScroll={() => follow(afterRef.current, beforeRef.current)}
        >
          <OriginalTable
            table={table}
            side="after"
            itemIndex={itemIndex}
            scale={scale}
            foldUnchanged={foldUnchanged}
            targets={targets}
            activeTarget={activeTarget}
            onSelectTargetIndex={onSelectTargetIndex}
            caption={false}
          />
        </div>
      </div>
    </div>
  );
}
