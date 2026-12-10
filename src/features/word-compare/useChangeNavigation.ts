import { useCallback, useEffect, useMemo, useState } from "react";

import type { DocumentChangeTarget } from "../document-compare/documentChangeTargets";

export interface ChangeNavigation {
  currentIndex: number;
  activeTarget: DocumentChangeTarget | undefined;
  goTo: (index: number) => void;
  goPrev: () => void;
  goNext: () => void;
}

/** Cell- and paragraph-level navigation over `collectDocumentChangeTargets`.
 *  A wide-table cell centres both panes on it before the page moves to the table. */
export function useChangeNavigation(
  targets: DocumentChangeTarget[],
  mobileSide: "before" | "after",
  resetKey: string,
): ChangeNavigation {
  const [currentIndex, setCurrentIndex] = useState(-1);
  useEffect(() => setCurrentIndex(-1), [resetKey]);
  useEffect(() => {
    if (currentIndex >= targets.length) setCurrentIndex(targets.length - 1);
  }, [currentIndex, targets.length]);

  const goTo = useCallback((index: number) => {
    if (!Number.isInteger(index) || index < 0 || index >= targets.length) return;
    setCurrentIndex(index);
    revealChangeTarget(targets[index], mobileSide);
  }, [mobileSide, targets]);

  const goPrev = useCallback(() => {
    if (!targets.length) return;
    const next = currentIndex < 0 ? targets.length - 1 : Math.max(0, currentIndex - 1);
    goTo(next);
  }, [currentIndex, goTo, targets.length]);

  const goNext = useCallback(() => {
    if (!targets.length) return;
    const next = currentIndex < 0 ? 0 : Math.min(targets.length - 1, currentIndex + 1);
    goTo(next);
  }, [currentIndex, goTo, targets.length]);

  const activeTarget = useMemo(
    () => currentIndex >= 0 ? targets[currentIndex] : undefined,
    [currentIndex, targets],
  );

  return { currentIndex, activeTarget, goTo, goPrev, goNext };
}

/** Scroll a target into view and start the two-pulse highlight. */
export function revealChangeTarget(target: DocumentChangeTarget, mobileSide: "before" | "after") {
  const elements = targetElements(target);
  if (target.kind === "block") {
    elements[0]?.scrollIntoView({ behavior: "smooth", block: "center" });
    pulse(elements);
    return;
  }

  const preferred = mobileSide === "before" ? target.beforeElementId : target.afterElementId;
  const visible = elements.filter((element) => element.getClientRects().length > 0);
  const inWide = visible.filter((element) => element.closest(".doc-cmp-wide-pane"));
  if (inWide.length > 0) {
    for (const element of inWide) centerInPane(element);
    const wide = inWide[0].closest(".doc-cmp-wide");
    if (wide) wide.scrollIntoView({ behavior: "smooth", block: "start" });
    pulse(elements);
    return;
  }

  for (const element of visible) centerInHorizontalScroller(element);
  const preferredElement = visible.find((element) => element.id === preferred);
  const representative = preferredElement ?? visible[0];
  representative?.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
  pulse(elements);
}

function targetElements(target: DocumentChangeTarget) {
  const ids = target.kind === "block"
    ? [target.elementId]
    : [target.beforeElementId, target.afterElementId];
  return ids
    .map((id) => document.getElementById(id))
    .filter((element): element is HTMLElement => Boolean(element));
}

function pulse(elements: HTMLElement[]) {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    for (const element of elements) {
      element.classList.remove("doc-cmp-focus-pulse");
      void element.offsetWidth;
      element.classList.add("doc-cmp-focus-pulse");
    }
  }));
}

function centerInPane(element: HTMLElement) {
  const pane = element.closest<HTMLElement>(".doc-cmp-wide-scroll");
  if (!pane) return;
  const rect = element.getBoundingClientRect();
  const paneRect = pane.getBoundingClientRect();
  pane.scrollTop += rect.top - paneRect.top - (pane.clientHeight - rect.height) / 2;
  pane.scrollLeft += rect.left - paneRect.left - (pane.clientWidth - rect.width) / 2;
  pane.dispatchEvent(new Event("scroll"));
}

function centerInHorizontalScroller(element: HTMLElement) {
  let container = element.parentElement;
  while (container && container !== document.body) {
    const overflowX = window.getComputedStyle(container).overflowX;
    if (/(auto|scroll)/u.test(overflowX) && container.scrollWidth > container.clientWidth) {
      const rect = element.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();
      container.scrollLeft += rect.left - containerRect.left - (container.clientWidth - rect.width) / 2;
      return;
    }
    container = container.parentElement;
  }
}
