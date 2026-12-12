import type { TranslationResources } from "../../i18n/resources";

export type RhwpUserInputWaitKind =
  | "local-fonts"
  | "password"
  | "unsaved-changes"
  | "pdf-import"
  | "autosave-recovery";

export interface RhwpUserInputWaitMessage {
  type: "rhwp-user-input-wait";
  version: number;
  sessionId: string;
  payload: {
    schemaVersion: 1;
    waiting: boolean;
    kind: RhwpUserInputWaitKind | null;
  };
}

type ProgressMessageKey = `hwpEditor.${keyof TranslationResources["features"]["hwpEditor"]}`;

const USER_INPUT_WAIT_KINDS: ReadonlySet<string> = new Set<RhwpUserInputWaitKind>([
  "local-fonts",
  "password",
  "unsaved-changes",
  "pdf-import",
  "autosave-recovery",
]);

const FOCUSABLE_SELECTOR =
  'input:not([disabled]), textarea:not([disabled]), button.dialog-btn-primary:not([disabled]), button.dialog-btn:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * 편집기(rhwp Studio)가 보낸 사용자 입력 대기 메시지를 엄격하게 해석한다.
 * 형식이 어긋나면 null을 돌려 호스트가 다른 출처의 메시지에 반응하지 않게 한다.
 */
export function parseRhwpUserInputWaitMessage(data: unknown): RhwpUserInputWaitMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const record = data as Record<string, unknown>;
  if (record.type !== "rhwp-user-input-wait") return null;
  if (record.version !== 1) return null;
  if (typeof record.sessionId !== "string" || !record.sessionId) return null;
  const payload = record.payload;
  if (typeof payload !== "object" || payload === null) return null;
  const body = payload as Record<string, unknown>;
  if (body.schemaVersion !== 1) return null;
  if (typeof body.waiting !== "boolean") return null;
  if (body.kind !== null && (typeof body.kind !== "string" || !USER_INPUT_WAIT_KINDS.has(body.kind))) return null;
  if (body.waiting && body.kind === null) return null;
  return {
    type: "rhwp-user-input-wait",
    version: 1,
    sessionId: record.sessionId,
    payload: {
      schemaVersion: 1,
      waiting: body.waiting,
      kind: body.kind as RhwpUserInputWaitKind | null,
    },
  };
}

export interface ViewportSafeInsets {
  top: number;
  bottom: number;
}

export interface RectLike {
  top: number;
  bottom: number;
  height: number;
}

/**
 * 사용자가 이미 편집기와 그 안의 창을 함께 보고 있는지 판단한다.
 * - 편집기 틀 가운데가 고정 상단바/하단 탭을 뺀 화면 가운데 대역 안에 있어야 한다.
 * - 편집기 틀이 가용 화면에 충분히(최소 70%) 보여야 한다.
 * 둘 중 하나라도 어긋나면 화면을 움직여야 한다.
 */
export function isEditorDialogComfortableInView(
  rect: RectLike,
  viewportHeight: number,
  safeInsets: ViewportSafeInsets = { top: 0, bottom: 0 },
): boolean {
  const usableTop = Math.max(0, safeInsets.top);
  const usableBottom = Math.max(usableTop, viewportHeight - Math.max(0, safeInsets.bottom));
  const usableHeight = usableBottom - usableTop;
  if (usableHeight <= 0 || rect.height <= 0) return false;
  const center = rect.top + rect.height / 2;
  const bandTop = usableTop + usableHeight * 0.25;
  const bandBottom = usableBottom - usableHeight * 0.25;
  if (center < bandTop || center > bandBottom) return false;
  const visibleTop = Math.max(rect.top, usableTop);
  const visibleBottom = Math.min(rect.bottom, usableBottom);
  const visibleHeight = Math.max(0, visibleBottom - visibleTop);
  return visibleHeight >= Math.min(rect.height, usableHeight) * 0.7;
}

function isFixedOrSticky(element: Element, view: Window): boolean {
  try {
    const style = view.getComputedStyle(element);
    return style.position === "fixed" || style.position === "sticky";
  } catch {
    return false;
  }
}

/** 화면에 실제로 붙어 있는 상단바·모바일 헤더·하단 탭의 높이를 잰다. */
export function measureViewportSafeInsets(doc: Document): ViewportSafeInsets {
  const view = doc.defaultView;
  if (!view) return { top: 0, bottom: 0 };
  let top = 0;
  for (const element of Array.from(doc.querySelectorAll(".top-bar, .mobile-header"))) {
    if (!isFixedOrSticky(element, view)) continue;
    const rect = element.getBoundingClientRect();
    if (rect.height <= 0 || rect.bottom <= 0) continue;
    top = Math.max(top, Math.min(rect.bottom, view.innerHeight));
  }
  let bottom = 0;
  for (const element of Array.from(doc.querySelectorAll(".bottom-tabs"))) {
    if (!isFixedOrSticky(element, view)) continue;
    const rect = element.getBoundingClientRect();
    if (rect.height <= 0 || rect.top >= view.innerHeight) continue;
    bottom = Math.max(bottom, Math.max(0, view.innerHeight - rect.top));
  }
  return { top, bottom };
}

/**
 * 편집기 틀이 사용자에게 편하게 보이지 않으면 화면 가운데로 스크롤한다.
 * 이미 보고 있으면 화면을 움직이지 않고 false를 돌려준다.
 */
export function scrollEditorIntoViewIfNeeded(container: HTMLElement, win?: Window | null): boolean {
  const view = win ?? container.ownerDocument.defaultView;
  if (!view) return false;
  const rect = container.getBoundingClientRect();
  const insets = measureViewportSafeInsets(container.ownerDocument);
  if (isEditorDialogComfortableInView(rect, view.innerHeight, insets)) return false;
  const prefersReducedMotion = typeof view.matchMedia === "function"
    && view.matchMedia("(prefers-reduced-motion: reduce)").matches;
  container.scrollIntoView({
    behavior: (prefersReducedMotion ? "instant" : "smooth") as ScrollBehavior,
    block: "center",
    inline: "nearest",
  });
  return true;
}

function focusElement(element: HTMLElement | null | undefined) {
  try {
    element?.focus({ preventScroll: true });
  } catch {
    // 포커스할 수 없는 요소(비활성·숨김)는 편집기 초점을 유지한다.
  }
}

/**
 * 호스트 iframe에 키보드 초점을 넣고, 열려 있는 Studio 창의 실제 활성
 * 입력/버튼으로 초점을 옮긴다. 같은 출처가 아니면 iframe 초점까지만 한다.
 */
export function focusEditorDialog(iframe: HTMLIFrameElement): void {
  focusElement(iframe);
  let doc: Document | null = null;
  try {
    doc = iframe.contentDocument;
  } catch {
    return;
  }
  if (!doc) return;
  const dialogs = Array.from(doc.querySelectorAll<HTMLElement>(".modal-overlay .dialog-wrap"));
  const dialog = dialogs.at(-1);
  if (!dialog) return;
  const active = doc.activeElement;
  // The iframe owns a separate realm, so host `instanceof HTMLElement` would be
  // false; a node/contains check keeps focus on the dialog control the user used.
  if (active && active !== doc.body && dialog.contains(active)) {
    focusElement(active as HTMLElement);
    return;
  }
  focusElement(dialog.querySelector<HTMLElement>(FOCUSABLE_SELECTOR));
}

/** 대기 원인에 맞는 호스트 안내 문구 키. 알 수 없는 원인은 편집기 공통 문구. */
export function waitingMessageKeyForKind(kind: RhwpUserInputWaitKind | null): ProgressMessageKey {
  switch (kind) {
    case "local-fonts": return "hwpEditor.waitingLocalFonts";
    case "password": return "hwpEditor.waitingPassword";
    case "unsaved-changes": return "hwpEditor.waitingUnsavedChanges";
    case "pdf-import": return "hwpEditor.waitingPdfImport";
    default: return "hwpEditor.waitingEditorInput";
  }
}
