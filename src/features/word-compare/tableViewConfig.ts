/** Shared numbers for the table view (A2). Keep every threshold here so the
 *  half-width stacking rule and zoom limits can be tuned in one place. */
export const WIDE_TABLE_STACK_THRESHOLD = 0.7;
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
