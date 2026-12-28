import { qaCaptureScenarios, qrBulkQaScenarios, visualRegressionScenarios } from "./visual-regression.scenarios.mjs";

export const visualRegressionConfig = Object.freeze({
  scenarios: visualRegressionScenarios,
  viewports: Object.freeze([
    Object.freeze({ id: "desktop", width: 1365, height: 900, deviceScaleFactor: 1 }),
    Object.freeze({ id: "desktop-1920", width: 1920, height: 1080, deviceScaleFactor: 1 }),
    Object.freeze({ id: "mobile", width: 390, height: 844, deviceScaleFactor: 1 }),
    Object.freeze({ id: "mobile-320", width: 320, height: 844, deviceScaleFactor: 1 }),
  ]),
  animation: Object.freeze({
    css: "none",
    prefersReducedMotion: "reduce",
  }),
  environment: Object.freeze({
    timezone: "UTC",
    clock: Object.freeze({
      isoTime: "2026-09-05T03:00:00.000Z",
      toolReasons: Object.freeze({
        "market-calendar": "The initial year/month and the 48-hour freshness warning use the current date and Date.now().",
        "timezone-calculator": "Initial date/time, world clocks and current-time action use DateTime.now().",
        "tenure-calculator": "Date inputs and comparisons use today-based validation and default date handling.",
        "work-calculator": "Business dates, annual-leave reference date and hire year default to today.",
        "pre-send-check": "Default referenceDate uses today's local date.",
        "payroll-calculator": "The retirement reference date defaults to today, including before its mode is selected.",
        "pdf-editor": "Finish header/footer `{date}` token captures the batch start date.",
      }),
    }),
    fontFamily: "Worklazy Visual Noto Sans KR",
    fontUrl: "/vendor/qr-label-font/noto-cjk-sans-2.004/NotoSansKR-Regular.otf",
    maxCapturesPerBrowser: 12,
    settleTimeMs: 200,
    locales: Object.freeze({
      ko: Object.freeze({ browserLocale: "ko-KR", acceptLanguage: "ko-KR,ko;q=0.9,en;q=0.8" }),
      en: Object.freeze({ browserLocale: "en-US", acceptLanguage: "en-US,en;q=0.9" }),
    }),
  }),
  diff: Object.freeze({
    perPixelThreshold: 0.1,
    maxDiffPixelRatio: 0.001,
    includeAntialiasing: false,
  }),
  allowedRegions: Object.freeze([
    Object.freeze({
      selector: ".global-footer > span:first-child",
      reason: "The copyright year is time-dependent and is not part of the UI migration contract.",
    }),
    Object.freeze({
      selector: ".ui-operation-log time",
      reason: "Elapsed wall-clock milliseconds in OperationProgress logs vary by run speed and are not part of the layout contract.",
    }),
  ]),
});

export { qaCaptureScenarios, qrBulkQaScenarios };
