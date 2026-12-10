import { useEffect, useRef } from "react";

import { useAppLanguage } from "../../i18n/routing";
import type { DocumentChangeTarget } from "../document-compare/documentChangeTargets";

export interface ChangeListProps {
  targets: DocumentChangeTarget[];
  currentIndex: number;
  onSelect: (index: number) => void;
}

const chipClasses: Record<string, string> = {
  added: "doc-cmp-chip-added",
  deleted: "doc-cmp-chip-deleted",
  changed: "doc-cmp-chip-changed",
  format: "doc-cmp-chip-format",
  comment: "doc-cmp-chip-comment",
  moved: "doc-cmp-chip-moved",
  unchanged: "doc-cmp-chip-unchanged",
};

/** The "바뀐 곳" list directly under the summary card: number, kind, location and
 *  column header, a before → after preview and the page. Every row is a button. */
export function ChangeList({ targets, currentIndex, onSelect }: ChangeListProps) {
  const language = useAppLanguage();
  const listRef = useRef<HTMLOListElement>(null);

  useEffect(() => {
    const list = listRef.current;
    if (!list || currentIndex < 0) return;
    const active = list.querySelector<HTMLElement>(`[data-doc-cmp-index="${currentIndex}"]`);
    if (!active) return;
    const top = active.offsetTop - (list.clientHeight - active.offsetHeight) / 2;
    list.scrollTop = Math.max(0, top);
  }, [currentIndex]);

  if (targets.length === 0) return null;
  const changedLabel = language === "en" ? "Changes" : "바뀐 곳";

  return (
    <section className="doc-cmp-changes" data-testid="document-change-list" aria-label={changedLabel}>
      <div className="doc-cmp-changes-head">
        <h2>{changedLabel} {targets.length}</h2>
        <small>{language === "en" ? "Select a row to jump to it" : "누르면 그 칸으로 이동"}</small>
      </div>
      <ol ref={listRef} className="doc-cmp-changes-list">
        {targets.map((target, index) => {
          const active = index === currentIndex;
          const page = target.pageNumber;
          return (
            <li key={target.key}>
              <button
                type="button"
                className="doc-cmp-change-row"
                data-doc-cmp-index={index}
                aria-current={active ? "true" : undefined}
                onClick={() => onSelect(index)}
              >
                <span className="doc-cmp-change-no">{index + 1}</span>
                <span className={`doc-cmp-chip ${chipClasses[target.changeKind] ?? ""}`}>{changeKindText(target.changeKind, language)}</span>
                <span className="doc-cmp-change-loc">
                  <strong>{target.label || (language === "en" ? "Document" : "문서")}</strong>
                  {target.columnHeader && <span>{target.columnHeader}</span>}
                </span>
                <span className="doc-cmp-change-delta">
                  {target.beforeText
                    ? <del>{target.beforeText}</del>
                    : <i>{language === "en" ? "(empty)" : "(빈 칸)"}</i>}
                  <span className="doc-cmp-change-arrow" aria-hidden="true">→</span>
                  {target.afterText
                    ? <ins>{target.afterText}</ins>
                    : <i>{language === "en" ? "(empty)" : "(빈 칸)"}</i>}
                </span>
                <span className="doc-cmp-change-page">{page !== undefined ? (language === "en" ? `p. ${page}` : `${page}쪽`) : ""}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function changeKindText(kind: string, language: "ko" | "en") {
  if (language === "en") {
    return kind === "added" ? "Added" : kind === "deleted" ? "Deleted" : kind === "format" ? "Formatting" : kind === "comment" ? "Comment" : kind === "changed" ? "Changed" : kind === "moved" ? "Moved" : "Unchanged";
  }
  return kind === "added" ? "추가" : kind === "deleted" ? "삭제" : kind === "format" ? "서식" : kind === "comment" ? "메모" : kind === "changed" ? "내용 변경" : kind === "moved" ? "이동" : "변경 없음";
}
