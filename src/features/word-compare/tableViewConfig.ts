/** Shared numbers for the table view (A2). Keep every threshold here so the
 *  half-width stacking rule and zoom limits can be tuned in one place. */
export const WIDE_TABLE_STACK_THRESHOLD = 0.7;

/** User-selectable wide-table placement. `auto` keeps the 70% half-width rule,
 *  while the explicit modes let the reader pin side-by-side or stacked layout. */
export type WideTableLayoutMode = "auto" | "side-by-side" | "stacked";
export const DEFAULT_WIDE_TABLE_LAYOUT_MODE: WideTableLayoutMode = "auto";
export const WIDE_TABLE_LAYOUT_STORAGE_KEY = "worklazy-doccompare-wide-table-layout";
const WIDE_TABLE_LAYOUT_MODES: readonly WideTableLayoutMode[] = ["auto", "side-by-side", "stacked"];

export function parseWideTableLayoutMode(value: unknown): WideTableLayoutMode {
  return WIDE_TABLE_LAYOUT_MODES.includes(value as WideTableLayoutMode)
    ? (value as WideTableLayoutMode)
    : DEFAULT_WIDE_TABLE_LAYOUT_MODE;
}

/** Reads the remembered choice without assuming a browser: Node, SSR, a data: URL
 *  or private mode all fall back to `auto` instead of throwing. */
export function readStoredWideTableLayoutMode(
  storage: Pick<Storage, "getItem"> | null = typeof localStorage === "undefined" ? null : localStorage,
): WideTableLayoutMode {
  if (!storage) return DEFAULT_WIDE_TABLE_LAYOUT_MODE;
  try {
    return parseWideTableLayoutMode(storage.getItem(WIDE_TABLE_LAYOUT_STORAGE_KEY));
  } catch {
    return DEFAULT_WIDE_TABLE_LAYOUT_MODE;
  }
}

/** Persists the choice when storage is available; a blocked or full store keeps
 *  the in-memory choice and never breaks the comparison. */
export function writeStoredWideTableLayoutMode(
  mode: WideTableLayoutMode,
  storage: Pick<Storage, "setItem"> | null = typeof localStorage === "undefined" ? null : localStorage,
): void {
  if (!storage) return;
  try {
    storage.setItem(WIDE_TABLE_LAYOUT_STORAGE_KEY, parseWideTableLayoutMode(mode));
  } catch {
    /* Per-browser convenience only; the current view keeps the chosen mode. */
  }
}
export const MOBILE_MIN_TABLE_SCALE = 0.72;
export const MOBILE_BREAKPOINT_PX = 820;
export const LARGE_TABLE_AUTO_FOLD_CELL_THRESHOLD = 20_000;
export const LAZY_TABLE_ROW_THRESHOLD = 120;
export const HWPUNIT_TO_PX = 96 / 7200;
export const TWIPS_TO_PX = 96 / 1440;
export const DEFAULT_UNMEASURED_COL_PX = 110;
export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 2;
export const ZOOM_STEP = 0.1;

/** Screen horizontal padding inside one side of the document desk (px-9 in the page). */
export const DOCUMENT_SIDE_PADDING_PX = 72;
/** Column gap between the before and after documents. */
export const DOCUMENT_COLUMN_GAP_PX = 22;
