import { IMAGE_EDITOR_ENGINE } from "../src/app/publicServiceConfig.mjs";
import { availableToolRoutes } from "./tool-registry-routes.mjs";

const profile = (locale, theme, viewport) => Object.freeze({ locale, theme, viewport });

const koLightDesktop = profile("ko", "light", "desktop");
const koLightMobile = profile("ko", "light", "mobile");
const koDarkDesktop = profile("ko", "dark", "desktop");
const koDarkMobile = profile("ko", "dark", "mobile");
const enLightDesktop = profile("en", "light", "desktop");
const enLightMobile = profile("en", "light", "mobile");
const enDarkDesktop = profile("en", "dark", "desktop");
const enDarkMobile = profile("en", "dark", "mobile");
const koLightMobile320 = profile("ko", "light", "mobile-320");
const enLightMobile320 = profile("en", "light", "mobile-320");
// desktop-1920 is scoped, not multiplied across the suite: one KO/light
// profile (Korean wrapping is the vertical-drop risk; light is the stable
// reference) on four layout-distinct surfaces — landing hero, tool index
// grid, document comparison rail, finish preview rail.
const koLightDesktop1920 = profile("ko", "light", "desktop-1920");
// Mint coverage is scoped the same way: one profile per scheme on the two
// shared index surfaces, which carry the most theme-token surface (hero,
// sidebar, cards). A full mint product would double the suite.
const koLightMintDesktop = profile("ko", "light-mint", "desktop");
const enDarkMintDesktop = profile("en", "dark-mint", "desktop");

const fullProfiles = Object.freeze([
  koLightDesktop,
  koLightMobile,
  koDarkDesktop,
  koDarkMobile,
  enLightDesktop,
  enLightMobile,
  enDarkDesktop,
  enDarkMobile,
]);
const stampProfiles = Object.freeze([...fullProfiles, enLightMobile320]);
const structureProfiles = Object.freeze([...fullProfiles, enLightMobile320]);
const rasterProfiles = Object.freeze([...fullProfiles, enLightMobile320]);

const representativeProfiles = Object.freeze([
  koLightDesktop,
  koDarkMobile,
  enLightMobile,
  enDarkDesktop,
]);

const mobileBottomProfiles = Object.freeze([koDarkMobile, enLightMobile]);
const interactionProfiles = Object.freeze([enDarkDesktop]);
const finishNavigationProfiles = Object.freeze([koLightMobile, enLightMobile, koLightMobile320, enLightMobile320]);
const migratedToolIds = new Set([
  "image-compare", "folder-compare",
  "text-compare",
  "product-banner",
  "market-calendar",
  "document-redactor",
  "document-generator",
  "text-formatter",
  "work-calculator",
  "tenure-calculator",
  "payroll-calculator",
  "security-tools",
  "table-extractor",
  "image-privacy",
  "text-tools",
  "data-converter",
  "timezone-calculator",
  "hwp-editor",
  "office-editor",
  "document-compare",
  "document-compressor",
  "pre-send-check",
  "pdf-compare",
  "excel-cleaner",
  "excel-lookup",
  "excel-merger",
  "excel-compare",
  "qr-studio",
  "audio-studio",
  "pdf-editor",
  "pdf-converter",
  "document-markdown",
  "video-studio",
  "image-studio",
  "photo-editor",
]);

const DEFAULT_READY_SELECTOR = ".page:not(.tool-route-loading)";
const DEFAULT_BOTTOM_TARGET_SELECTOR = ".tool-page > :last-child";
const readySelectorFor = (route, contentSelector) => contentSelector
  ?? (route.toolId === "foliotrace" ? ".foliotrace-page" : null)
  ?? (route.toolId === "image-studio" && IMAGE_EDITOR_ENGINE === "library" ? ".library-image-editor .lower-canvas" : null)
  ?? (migratedToolIds.has(route.toolId) ? `[data-tool-page='${route.toolId}']` : DEFAULT_READY_SELECTOR);

const scenario = (definition) => Object.freeze({
  fixture: null,
  actions: Object.freeze([]),
  readySelector: DEFAULT_READY_SELECTOR,
  assertSelector: DEFAULT_READY_SELECTOR,
  bottomTargetSelector: null,
  localeNotApplicableReason: null,
  navigationWaitUntil: "networkidle0",
  bypassCsp: false,
  ...definition,
  profiles: Object.freeze([...definition.profiles]),
  actions: Object.freeze([...(definition.actions ?? [])].map((action) => Object.freeze(action))),
});

// The redactor serves a strict document CSP (verified by test:static) and
// preloads its fixed runtime on mount, so networkidle0 never settles and the
// stability stylesheet is CSP-blocked. These scenarios navigate on "load"
// (readySelector, fonts, and settle still gate) and bypass CSP in the TEST
// browser only; production artifacts are unchanged.

const indexScenarios = [
  scenario({
    scenarioId: "home-default--initial",
    routeId: "home-default",
    stateId: "initial",
    stateType: "initial",
    path: "/",
    kind: "index",
    profiles: [...fullProfiles, koLightDesktop1920, koLightMintDesktop, enDarkMintDesktop],
    profileReductionReason: "No reduction: the shared landing surface keeps the full locale, theme, and viewport product, plus one KO/light 1920 profile for the full-width hero rail and one mint profile per scheme for the theme family.",
    readySelector: ".home-page .wl-hero",
    assertSelector: ".home-page .wl-hero",
  }),
  scenario({
    scenarioId: "tools-media-filter--initial",
    routeId: "tools-media-filter",
    stateId: "initial",
    stateType: "initial",
    path: "/tools?category=media",
    kind: "index",
    profiles: [...fullProfiles, koLightDesktop1920, koLightMintDesktop, enDarkMintDesktop],
    profileReductionReason: "No reduction: the shared tool index keeps the full locale, theme, and viewport product, plus one KO/light 1920 profile for the wide card grid and one mint profile per scheme for the theme family.",
    readySelector: ".tools-index-page .tool-category-section [data-ui-component='tool-card']",
    assertSelector: ".tools-index-page .tool-category-section [data-ui-component='tool-card']",
  }),
];

const defaultFixtureFor = (toolId) => toolId === "security-tools"
  ? Object.freeze({ kind: "deterministic-password", value: "Worklazy2!Safe#Tool9" })
  : null;

const initialScenarioFor = (route) => {
  const redactor = route.toolId === "document-redactor";
  // The redactor shell mounts before its content paints; gating on the shell
  // alone screenshots an empty container. The file input proves content paint.
  const contentSelector = redactor ? `[data-tool-page='${route.toolId}'] input[type='file']` : null;
  return scenario({
    scenarioId: `${route.id}--initial`,
    routeId: route.id,
    toolId: route.toolId,
    stateId: "initial",
    stateType: "initial",
    path: route.path,
    kind: "tool",
    profiles: representativeProfiles,
    profileReductionReason: "Representative pairwise coverage retains both locales, themes, and viewports without the eight-way full product.",
    fixture: defaultFixtureFor(route.toolId),
    readySelector: readySelectorFor(route, contentSelector),
    assertSelector: readySelectorFor(route, contentSelector),
    ...(redactor ? { navigationWaitUntil: "load", bypassCsp: true } : {}),
  });
};

const bottomScenarioFor = (route) => {
  const migrated = migratedToolIds.has(route.toolId);
  const redactor = route.toolId === "document-redactor";
  const contentSelector = redactor ? `[data-tool-page='${route.toolId}'] input[type='file']` : null;
  return scenario({
    scenarioId: `${route.id}--bottom`,
    routeId: route.id,
    toolId: route.toolId,
    stateId: "bottom",
    stateType: "bottom",
    path: route.path,
    kind: "tool",
    profiles: mobileBottomProfiles,
    profileReductionReason: "The clearance contract is mobile-only; KO/dark and EN/light retain both locales and themes while avoiding redundant desktop captures.",
    fixture: defaultFixtureFor(route.toolId),
    actions: [{ type: "scroll-bottom" }],
    readySelector: readySelectorFor(route, contentSelector),
    assertSelector: readySelectorFor(route, contentSelector),
    bottomTargetSelector: route.toolId === "foliotrace"
      ? ".foliotrace-page > :last-child"
      : (migrated ? `[data-tool-page='${route.toolId}'] > :last-child` : DEFAULT_BOTTOM_TARGET_SELECTOR),
    ...(redactor ? { navigationWaitUntil: "load", bypassCsp: true } : {}),
  });
};

const interactionDefinitions = Object.freeze({
  "image-compare": Object.freeze({
    stateId: "interaction-pixel-result",
    fixture: {kind: "generated-png", fileName: "comparison-image.png", width: 240, height: 160},
    actions: [
      {type: "upload", selector: "[data-tool-page='image-compare'] input[type='file']", elementIndex: 0},
      {type: "upload", selector: "[data-tool-page='image-compare'] input[type='file']", elementIndex: 1, fixture: {kind:"generated-png",fileName:"comparison-changed.png",width:240,height:160,changed:true}},
      {type: "click", selector: "[data-testid='image-compare-run']"},
      {type: "wait", selector: "[data-testid='image-result']:not([data-changed-pixels='0'])"},
      {type: "scroll-into-view", selector: "[data-testid='image-result']", offset: -128},
    ],
    assertSelector: "[data-testid='image-views']",
  }),
  "folder-compare": Object.freeze({
    stateId: "interaction-path-options",
    actions: [{type: "click", selector: "[data-tool-page='folder-compare'] input[type='checkbox']", elementIndex: 0}],
    assertSelector: "[data-tool-page='folder-compare'] input[type='checkbox']:checked",
  }),
  "text-compare": Object.freeze({
    stateId: "interaction-comparison-result",
    actions: [
      { type: "replace-text", selector: "[data-testid='text-compare-left']", value: "Deadline: Monday\nKeep this line." },
      { type: "replace-text", selector: "[data-testid='text-compare-right']", value: "Deadline: Friday\nKeep this line." },
      { type: "click", selector: "[data-testid='text-compare-run']" },
      { type: "wait", selector: "[data-testid='text-compare-summary']" },
      { type: "scroll-into-view", selector: "[data-testid='text-diff-view']", offset: -128 },
    ],
    assertSelector: "[data-testid='text-diff-view']",
  }),
  "product-banner": Object.freeze({
    stateId: "interaction-iframe-preview",
    actions: [{ type: "select", selector: "[data-tool-page='product-banner'] select:is([aria-label='Preview'], [aria-label='미리보기'])", value: "iframe" }],
    assertSelector: "[data-tool-page='product-banner'] select:is([aria-label='Preview'], [aria-label='미리보기'])",
  }),
  "document-redactor": Object.freeze({
    stateId: "interaction-manual-mask",
    fixture: {kind: "generated-png", fileName: "visual-redactor.png", width: 320, height: 220},
    actions: [
      // wait-enabled asserts HTMLButtonElement; the file target is an <input>,
      // so visibility is the correct gate here.
      {type: "wait", selector: "[data-tool-page='document-redactor'] input[type='file']"},
      {type: "upload", selector: "[data-tool-page='document-redactor'] input[type='file']"},
      {type: "wait-canvas", selector: ".redactor-preview-canvas"},
      {type: "click", selector: ".redactor-toolbar button", elementIndex: 2},
      {type: "wait", selector: ".redactor-mask"},
    ],
    assertSelector: ".redactor-mask",
  }),
  "excel-merger": Object.freeze({
    stateId: "interaction-sheet-selection",
    profiles: Object.freeze([enDarkDesktop, enDarkMobile, koDarkMobile]),
    profileReductionReason: "P-QA merge-label collision requires English mobile and desktop plus the Korean mobile layout control; initial and bottom retain light coverage.",
    fixture: { kind: "inline-file", fileName: "visual-merger.csv", mimeType: "text/csv", contents: "Name,Amount\nWorklazy,10\nTools,20" },
    actions: [
      { type: "upload", selector: "[data-tool-page='excel-merger'] input[type='file']" },
      { type: "wait", selector: "[data-testid='excel-sheet-name-list']" },
      { type: "click-option", selector: "[data-testid='excel-sheet-selection-mode'] [data-ui-component='segmented-control']", optionIndex: 2 },
      { type: "click", selector: "[data-testid='excel-sheet-name-chip']" },
      { type: "click", selector: "[data-testid='excel-sheet-name-chip']" },
      { type: "scroll-into-view", selector: "[data-testid='excel-sheet-selector']", offset: -88 },
    ],
    assertSelector: "[data-testid='excel-sheet-name-chip'][aria-pressed='true']",
  }),
  "excel-compare": Object.freeze([
    Object.freeze({
      stateId: "interaction-key-mode",
      actions: [
        { type: "click", selector: "[data-testid='excel-compare-mode-grid'] button:nth-child(2)" },
        { type: "scroll-into-view", selector: "[data-testid='excel-compare-mode-grid']", offset: -88 },
      ],
      assertSelector: "[data-testid='excel-compare-mode-grid'] button:nth-child(2)[aria-checked='true']",
    }),
    Object.freeze({
      stateId: "interaction-pair",
      actions: [
        { type: "upload", selector: "[data-testid='excel-compare-page'] input[type='file']", fixture: { kind: "inline-file", fileName: "visual-left.csv", mimeType: "text/csv", contents: "ID,Value\n1,Left" } },
        { type: "wait", selector: "[data-testid='excel-pair-files'] > div:first-child [data-testid='excel-sheet-fields']" },
        { type: "upload", selector: "[data-testid='excel-compare-page'] input[type='file']", fixture: { kind: "inline-file", fileName: "visual-right.csv", mimeType: "text/csv", contents: "ID,Value\n1,Right" } },
        { type: "wait", selector: "[data-testid='excel-pair-files'] > div:nth-child(2) [data-testid='excel-sheet-fields']" },
        { type: "wait-enabled", selector: "[data-testid='excel-pair-swap']" },
      ],
      assertSelector: "[data-testid='excel-pair-files']",
    }),
    Object.freeze({
      stateId: "interaction-duplicate-result",
      profiles: fullProfiles,
      profileReductionReason: "No reduction: the grouped duplicate result is new user-facing output and keeps the full locale, theme, and viewport product.",
      actions: [
        { type: "upload", selector: "[data-testid='excel-compare-page'] input[type='file']", fixture: { kind: "inline-file", fileName: "visual-duplicate-left.csv", mimeType: "text/csv", contents: `Key,Value\nA,${"left-value-".repeat(24)}\nA,left-tail` } },
        { type: "wait", selector: "[data-testid='excel-pair-files'] > div:first-child [data-testid='excel-sheet-fields']" },
        { type: "upload", selector: "[data-testid='excel-compare-page'] input[type='file']", fixture: { kind: "inline-file", fileName: "visual-duplicate-right.csv", mimeType: "text/csv", contents: "Key,Value\nA,right-only" } },
        { type: "wait", selector: "[data-testid='excel-pair-files'] > div:nth-child(2) [data-testid='excel-sheet-fields']" },
        { type: "click", selector: "[data-testid='excel-compare-mode-grid'] button:nth-child(2)" },
        { type: "wait-enabled", selector: "[data-testid='excel-compare-actions'] [data-ui-component='primary-button']" },
        { type: "click", selector: "[data-testid='excel-compare-actions'] [data-ui-component='primary-button']" },
        { type: "wait", selector: "[data-testid='excel-duplicate-row']", timeoutMs: 240_000 },
        { type: "click", selector: "[data-testid='excel-duplicate-toggle'][data-side='left']" },
        { type: "scroll-into-view", selector: "[data-testid='excel-duplicate-list'][data-side='left']", offset: -88 },
      ],
      assertSelector: "[data-testid='excel-duplicate-list'][data-side='left']",
    }),
  ]),
  "excel-cleaner": Object.freeze([
    Object.freeze({
      stateId: "interaction-rule",
      fixture: { kind: "inline-file", fileName: "visual-cleaner.csv", mimeType: "text/csv", contents: "Name,Amount\n Worklazy ,10\n Tools ,20" },
      actions: [
        { type: "upload", selector: "[data-tool-page='excel-cleaner'] input[type='file']" },
        { type: "wait", selector: "[data-testid='excel-cleaner-sheets']" },
        { type: "click", selector: "[data-testid='excel-cleaner-add-rule'] button" },
        { type: "wait", selector: "[data-testid='excel-cleaner-rule']" },
      ],
      assertSelector: "[data-testid='excel-cleaner-rule']",
    }),
    Object.freeze({
      stateId: "interaction-result",
      fixture: { kind: "inline-file", fileName: "visual-cleaner.csv", mimeType: "text/csv", contents: "Name,Amount\n Worklazy ,10\n Tools ,20" },
      actions: [
        { type: "upload", selector: "[data-tool-page='excel-cleaner'] input[type='file']" },
        { type: "wait", selector: "[data-testid='excel-cleaner-sheets']" },
        { type: "click", selector: "[data-testid='excel-cleaner-add-rule'] button" },
        { type: "wait-enabled", selector: "[data-testid='excel-cleaner-actions'] [data-ui-component='primary-button']" },
        { type: "click", selector: "[data-testid='excel-cleaner-actions'] [data-ui-component='primary-button']" },
        { type: "wait", selector: "[data-testid='excel-cleaner-results']", timeoutMs: 240_000 },
        { type: "scroll-into-view", selector: "[data-testid='excel-cleaner-results']", offset: -88 },
      ],
      assertSelector: "[data-testid='excel-cleaner-results']",
    }),
  ]),
  "document-markdown": Object.freeze([
    { stateId: "interaction-file", fixture: { kind: "generated-pdf", fileName: "markdown-input.pdf", pageCount: 2 }, actions: [
      { type: "upload", selector: "[data-tool-page='document-markdown'] input[type='file']" },
    ], assertSelector: "[data-tool-page='document-markdown'] [data-ui-component='file-list']" },
  ]),
  "pdf-converter": Object.freeze([
    Object.freeze({
      stateId: "interaction-convert-thumbnails",
      fixture: { kind: "generated-pdf", fileName: "visual-convert.pdf", pageCount: 2 },
      actions: [
        { type: "click", selector: ".pdf-tool-navigation a[href$='/pdf-to-document']" },
        { type: "wait", selector: ".pdf-tool-page[data-pdf-mode='pdf-to-document']" },
        { type: "upload", selector: "[data-tool-page='pdf-converter'] input[type='file']" },
        { type: "wait", selector: ".pdf-page-card", timeoutMs: 60_000 },
        { type: "scroll-into-view", selector: ".pdf-page-grid", offset: -88 },
        { type: "wait", selector: ".pdf-page-card .pdf-thumbnail-frame img", timeoutMs: 60_000 },
      ],
      assertSelector: ".pdf-tool-page[data-pdf-mode='pdf-to-document'] .pdf-page-card",
    }),
    Object.freeze({ stateId: "interaction-document-to-pdf", fixture: null, actions: [
      { type: "click", selector: ".pdf-tool-navigation a[href$='/document-to-pdf']", navigation: true, readySelector: "[data-document-pdf-ready='true']" },
      { type: "wait", selector: "[data-document-pdf-ready='true']" },
    ], assertSelector: "[data-pdf-mode='document-to-pdf']" }),
    Object.freeze({ stateId: "interaction-pdf-to-document", fixture: null, actions: [
      { type: "click", selector: ".pdf-tool-navigation a[href$='/pdf-to-document']" },
      { type: "wait", selector: "[data-pdf-mode='pdf-to-document'] input[type='file']" },
    ], assertSelector: "[data-pdf-mode='pdf-to-document']" }),
    Object.freeze({
      stateId: "interaction-image-to-pdf-thumbnails",
      fixture: { kind: "generated-png", fileName: "visual-page.png", width: 320, height: 220 },
      actions: [
        { type: "click", selector: ".pdf-tool-navigation a[href$='/image-to-pdf']" },
        { type: "wait", selector: ".pdf-tool-page[data-pdf-mode='image-to-pdf']" },
        { type: "upload", selector: "[data-tool-page='pdf-converter'] input[type='file']" },
        { type: "wait", selector: ".pdf-image-card" },
        { type: "wait-image", selector: ".pdf-image-card img" },
        { type: "scroll-into-view", selector: ".pdf-image-grid", offset: -88 },
      ],
      assertSelector: ".pdf-tool-page[data-pdf-mode='image-to-pdf'] .pdf-image-card",
    }),
    Object.freeze({
      stateId: "interaction-pdf-to-image-thumbnails",
      fixture: { kind: "generated-pdf", fileName: "visual-images.pdf", pageCount: 2 },
      actions: [
        { type: "click", selector: ".pdf-tool-navigation a[href$='/pdf-to-image']" },
        { type: "wait", selector: ".pdf-tool-page[data-pdf-mode='pdf-to-image']" },
        { type: "upload", selector: "[data-tool-page='pdf-converter'] input[type='file']" },
        { type: "wait", selector: ".pdf-page-card", timeoutMs: 60_000 },
        { type: "scroll-into-view", selector: ".pdf-page-grid", offset: -88 },
        { type: "wait", selector: ".pdf-page-card .pdf-thumbnail-frame img", timeoutMs: 60_000 },
      ],
      assertSelector: ".pdf-tool-page[data-pdf-mode='pdf-to-image'] .pdf-page-card",
    }),
  ]),
  "pdf-editor": Object.freeze([
    Object.freeze({
      stateId: "interaction-organize-thumbnails",
      fixture: { kind: "generated-pdf", fileName: "visual-pages.pdf", pageCount: 2 },
      actions: [
        { type: "upload", selector: "[data-tool-page='pdf-editor'] input[type='file']" },
        { type: "wait", selector: ".pdf-page-card", timeoutMs: 60_000 },
        { type: "scroll-into-view", selector: ".pdf-page-grid", offset: -88 },
        { type: "wait", selector: ".pdf-page-card .pdf-thumbnail-frame img", timeoutMs: 60_000 },
      ],
      assertSelector: ".pdf-page-card .pdf-thumbnail-frame img",
    }),

  ]),
  "document-compare": Object.freeze([
    Object.freeze({
      stateId: "interaction-toggle-on",
      actions: [
        { type: "click", selector: "[data-testid='document-output-options'] [role='switch']", elementIndex: 0 },
        { type: "click", selector: "[data-testid='document-output-options'] [role='switch']", elementIndex: 0 },
      ],
      assertSelector: "[data-testid='document-output-options'] [role='switch'][aria-checked='true']",
    }),
    Object.freeze({
      stateId: "interaction-toggle-off",
      actions: [{ type: "click", selector: "[data-testid='document-output-options'] [role='switch']", elementIndex: 0 }],
      assertSelector: "[data-testid='document-output-options'] [role='switch'][aria-checked='false']",
    }),
    Object.freeze({
      stateId: "interaction-docx-result",
      actions: [
        { type: "upload", selector: "[data-tool-page='document-compare'] input[type='file']", elementIndex: 0, fixture: { kind: "generated-docx", fileName: "visual-before.docx", text: "Worklazy document before." } },
        { type: "upload", selector: "[data-tool-page='document-compare'] input[type='file']", elementIndex: 1, fixture: { kind: "generated-docx", fileName: "visual-after.docx", text: "Worklazy document after with a change." } },
        { type: "click", selector: "[data-testid='document-output-options'] [role='switch']", elementIndex: 1 },
        { type: "click", selector: "[data-testid='document-output-options'] [role='switch']", elementIndex: 2 },
        { type: "wait-enabled", selector: "[data-testid='document-action-bar'] [data-ui-component='primary-button']" },
        { type: "click", selector: "[data-testid='document-action-bar'] [data-ui-component='primary-button']" },
        { type: "wait", selector: "[data-testid='document-result-card']", timeoutMs: 240_000 },
        { type: "click", selector: "[data-testid='document-view-result']" },
        { type: "wait", selector: "[data-testid='document-result-view']", timeoutMs: 240_000 },
      ],
      assertSelector: "[data-testid='document-result-view']",
    }),
    Object.freeze({
      stateId: "interaction-docx-long-result",
      actions: [
        { type: "upload", selector: "[data-tool-page='document-compare'] input[type='file']", elementIndex: 0, fixture: { kind: "base64-file", path: "fixtures/document-result-long-before.docx.b64", fileName: "visual-long-before.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" } },
        { type: "upload", selector: "[data-tool-page='document-compare'] input[type='file']", elementIndex: 1, fixture: { kind: "base64-file", path: "fixtures/document-result-long-after.docx.b64", fileName: "visual-long-after.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" } },
        { type: "click", selector: "[data-testid='document-output-options'] [role='switch']", elementIndex: 1 },
        { type: "click", selector: "[data-testid='document-output-options'] [role='switch']", elementIndex: 2 },
        { type: "wait-enabled", selector: "[data-testid='document-action-bar'] [data-ui-component='primary-button']" },
        { type: "click", selector: "[data-testid='document-action-bar'] [data-ui-component='primary-button']" },
        { type: "wait", selector: "[data-testid='document-result-card']", timeoutMs: 240_000 },
        { type: "click", selector: "[data-testid='document-view-result']" },
        { type: "wait", selector: "[data-testid='document-result-view']", timeoutMs: 240_000 },
      ],
      assertSelector: "[data-testid='document-result-view']",
    }),
    Object.freeze({
      stateId: "interaction-hwp-result",
      profiles: Object.freeze([enDarkDesktop, koLightDesktop1920]),
      profileReductionReason: "EN/dark/desktop retains the established result coverage; one KO/light 1920 profile checks the document rail at wide viewport.",
      actions: [
        { type: "upload", selector: "[data-tool-page='document-compare'] input[type='file']", elementIndex: 0, fixture: { kind: "base64-file", path: "fixtures/rhwp-roundtrip-empty.hwp.b64", fileName: "visual-before.hwp", mimeType: "application/x-hwp" } },
        { type: "upload", selector: "[data-tool-page='document-compare'] input[type='file']", elementIndex: 1, fixture: { kind: "base64-file", path: "fixtures/rhwp-roundtrip-empty.hwp.b64", fileName: "visual-after.hwp", mimeType: "application/x-hwp" } },
        { type: "click", selector: "[data-testid='document-output-options'] [role='switch']", elementIndex: 1 },
        { type: "click", selector: "[data-testid='document-output-options'] [role='switch']", elementIndex: 2 },
        { type: "wait-enabled", selector: "[data-testid='document-action-bar'] [data-ui-component='primary-button']" },
        { type: "click", selector: "[data-testid='document-action-bar'] [data-ui-component='primary-button']" },
        { type: "wait", selector: "[data-testid='document-result-card']", timeoutMs: 240_000 },
        { type: "click", selector: "[data-testid='document-view-result']" },
        { type: "wait", selector: "[data-testid='document-result-view']", timeoutMs: 240_000 },
      ],
      assertSelector: "[data-testid='document-result-view']",
    }),
  ]),
  "video-studio": Object.freeze([
    Object.freeze({
      stateId: "interaction-group-editing",
      actions: [
        { type: "upload", selector: "[data-tool-page='video-studio'] input[type='file']", fixture: { kind: "file", path: "fixtures/video-vp9-benchmark.mp4", fileName: "visual-group-a.mp4", mimeType: "video/mp4" } },
        { type: "upload", selector: "[data-tool-page='video-studio'] input[type='file']", fixture: { kind: "file", path: "fixtures/video-vp9-benchmark.mp4", fileName: "visual-group-b.mp4", mimeType: "video/mp4" } },
        { type: "wait", selector: ".video-trim-lane + .video-trim-lane", timeoutMs: 60_000 },
        { type: "click", selector: ".video-card-actions > button:nth-of-type(2)", elementIndex: 1 },
        { type: "wait", selector: "[data-video-group='2']" },
        { type: "click", selector: "[data-video-group='1'] [data-testid='video-copy-group-ranges']" },
        { type: "wait", selector: "[data-video-group='1'] .video-group-range-copy" },
        { type: "scroll-into-view", selector: "[data-video-group='1']", offset: -88 },
      ],
      assertSelector: "[data-video-group='1'] .video-group-range-copy",
    }),
    Object.freeze({
      stateId: "interaction-trim-range",
      fixture: { kind: "file", path: "fixtures/video-vp9-benchmark.mp4" },
      actions: [
        { type: "upload", selector: "[data-tool-page='video-studio'] input[type='file']" },
        { type: "wait", selector: "[data-testid='video-timeline-segment']", timeoutMs: 60_000 },
        { type: "click", selector: "[data-testid='video-timeline-segment']" },
        { type: "wait", selector: ".video-timeline input[type='number']", timeoutMs: 30_000 },
        { type: "click", selector: ".video-timeline input[type='number']" },
        { type: "replace-text", selector: ".video-timeline input[type='number']", value: "0.50" },
        { type: "wait-value-includes", selector: ".video-timeline input[type='number']", value: "0.50" },
        { type: "click", selector: "[data-testid='video-timeline-zoom-2']" },
        { type: "wait", selector: "[data-testid='video-timeline-segment'][data-active='true']", timeoutMs: 30_000 },
        { type: "scroll-into-view", selector: ".video-timeline", offset: -88 },
      ],
      assertSelector: "[data-testid='video-timeline-segment'][data-active='true']",
    }),
  ]),
  "audio-studio": Object.freeze([
    Object.freeze({
      stateId: "interaction-waveform",
      fixture: { kind: "generated-wav", fileName: "visual-tone.wav", durationSeconds: 0.25, sampleRate: 8_000 },
      actions: [
        { type: "upload", selector: "[data-tool-page='audio-studio'] input[type='file']" },
        { type: "wait-shadow-canvas", selector: ".audio-waveform" },
        { type: "wait", selector: ".ui-operation-progress.ui-status-success" },
        { type: "scroll-into-view", selector: ".audio-waveform-shell", offset: -88 },
      ],
      assertSelector: ".audio-waveform",
    }),
    Object.freeze({
      stateId: "interaction-effect-robot",
      fixture: { kind: "generated-wav", fileName: "visual-effect.wav", durationSeconds: 0.25, sampleRate: 8_000 },
      actions: [
        { type: "upload", selector: "[data-tool-page='audio-studio'] input[type='file']" },
        { type: "wait-shadow-canvas", selector: ".audio-waveform" },
        { type: "wait", selector: ".ui-operation-progress.ui-status-success" },
        { type: "click", selector: "[data-testid='audio-voice-presets'] button:nth-child(4)" },
        { type: "scroll-into-view", selector: ".audio-voice-effect-panel", offset: -88 },
      ],
      assertSelector: "[data-testid='audio-voice-presets'] button:nth-child(4)[aria-checked='true']",
    }),
  ]),
  "image-studio": Object.freeze([
    ...(IMAGE_EDITOR_ENGINE === "library" ? [
      Object.freeze({
        stateId: "interaction-canvas-loaded",
        fixture: { kind: "generated-png", fileName: "visual-editor.png", width: 640, height: 420 },
        actions: [
          { type: "upload", selector: "[data-image-owner='editor'] input[type='file']" },
          { type: "wait-canvas", selector: ".library-image-editor .lower-canvas" },
          { type: "scroll-into-view", selector: ".library-image-editor", offset: -72 },
        ],
        assertSelector: ".library-image-editor .lower-canvas",
      }),
      Object.freeze({
        stateId: "interaction-size-panel",
        fixture: { kind: "generated-png", fileName: "visual-panel.png", width: 640, height: 420 },
        actions: [
          { type: "upload", selector: "[data-image-owner='editor'] input[type='file']" },
          { type: "wait-canvas", selector: ".library-image-editor .lower-canvas" },
          { type: "click", selector: ".asp-tool-rail button", elementIndex: 1 },
          { type: "scroll-into-view", selector: ".asp-options-panel", offset: -72 },
        ],
        assertSelector: ".asp-options-panel",
      }),
      Object.freeze({
        stateId: "interaction-layers-panel",
        fixture: { kind: "generated-png", fileName: "visual-layer.png", width: 900, height: 160 },
        actions: [
          { type: "upload", selector: "[data-image-owner='editor'] input[type='file']" },
          { type: "wait-canvas", selector: ".library-image-editor .lower-canvas" },
          { type: "click", selector: ".asp-tool-rail button", elementIndex: 7 },
          { type: "replace-text", selector: "#asp-text-input", value: "Layer name long enough to verify ellipsis in the image editor layer list" },
          { type: "click", selector: ".asp-text-add .asp-btn-accent" },
          { type: "click", selector: ".asp-tool-rail button", elementIndex: 6 },
          { type: "click", selector: ".asp-shape-grid button", elementIndex: 4 },
          { type: "click", selector: ".asp-shape-grid button", elementIndex: 4 },
          { type: "click", selector: ".asp-shape-grid button", elementIndex: 4 },
          { type: "click", selector: ".asp-shape-grid button", elementIndex: 4 },
          { type: "click", selector: ".asp-shape-grid button", elementIndex: 4 },
          { type: "click", selector: ".asp-shape-grid button", elementIndex: 4 },
          { type: "click", selector: ".asp-shape-grid button", elementIndex: 4 },
          { type: "click", selector: ".asp-shape-grid button", elementIndex: 4 },
          { type: "click", selector: ".asp-shape-grid button", elementIndex: 4 },
          { type: "wait", selector: ".asp-layers__row:nth-child(11)" },
          { type: "assert-scroll-overflow", selector: ".asp-layers__scroll", axis: "y" },
          { type: "scroll-into-view", selector: ".asp-layer-list", offset: -72 },
        ],
        assertSelector: ".asp-layer-list",
      }),
    ] : [

    Object.freeze({
      stateId: "interaction-canvas-loaded",
      fixture: { kind: "generated-png", fileName: "visual-editor.png", width: 640, height: 420 },
      actions: [
        { type: "upload", selector: "[data-tool-page='image-studio'] input[type='file']" },
        { type: "wait-canvas", selector: "[data-testid='image-editor-canvas-stage'] .lower-canvas" },
        { type: "scroll-into-view", selector: "[data-testid='image-editor-toolbar']", offset: -72 },
      ],
      assertSelector: "[data-testid='image-editor-canvas-stage'] .lower-canvas",
    }),
    Object.freeze({
      stateId: "interaction-size-panel",
      fixture: { kind: "generated-png", fileName: "visual-panel.png", width: 640, height: 420 },
      actions: [
        { type: "upload", selector: "[data-tool-page='image-studio'] input[type='file']" },
        { type: "wait-canvas", selector: "[data-testid='image-editor-canvas-stage'] .lower-canvas" },
        { type: "click", selector: "[data-testid='image-editor-panel-size']" },
        { type: "scroll-into-view", selector: "[data-testid='image-editor-options-panel']", offset: -72 },
      ],
      assertSelector: "[data-testid='image-editor-options-panel'][data-panel='size']",
    }),
    Object.freeze({
      stateId: "interaction-layers-panel",
      fixture: {
        kind: "generated-png",
        fileName: `visual-layer-panel-${"extremely-long-original-file-name-for-ellipsis-verification-".repeat(6)}.png`,
        width: 900,
        height: 160,
      },
      actions: [
        { type: "upload", selector: "[data-tool-page='image-studio'] input[type='file']" },
        { type: "wait-canvas", selector: "[data-testid='image-editor-canvas-stage'] .lower-canvas" },
        { type: "assert-truncated", selector: ".editor-source-actions > span" },
        { type: "click", selector: "[data-testid='image-editor-panel-text']" },
        { type: "replace-text", selector: "[data-testid='image-editor-text-input']", value: "Layer name long enough to require visible ellipsis in the layers panel" },
        { type: "click", selector: "[data-testid='image-editor-add-text']" },
        { type: "click", selector: "[data-testid='image-editor-panel-shapes']" },
        { type: "wait", selector: "[data-testid='image-editor-options-panel'][data-panel='shapes']" },
        { type: "click", selector: "[data-testid='image-editor-shape-star']" },
        { type: "click", selector: "[data-testid='image-editor-shape-star']" },
        { type: "click", selector: "[data-testid='image-editor-shape-star']" },
        { type: "click", selector: "[data-testid='image-editor-shape-star']" },
        { type: "click", selector: "[data-testid='image-editor-shape-star']" },
        { type: "click", selector: "[data-testid='image-editor-shape-star']" },
        { type: "click", selector: "[data-testid='image-editor-shape-star']" },
        { type: "click", selector: "[data-testid='image-editor-shape-star']" },
        { type: "click", selector: "[data-testid='image-editor-shape-star']" },
        { type: "click", selector: "[data-testid='image-editor-panel-layers']" },
        { type: "wait", selector: "[data-testid='image-editor-options-panel'][data-panel='layers'] .image-editor-layer-row:nth-child(11)" },
        { type: "assert-truncated", selector: ".image-editor-layer-row[data-layer-kind='text'] .image-editor-layer-select > span:last-child" },
        { type: "assert-scroll-overflow", selector: ".image-editor-layer-list", axis: "y" },
        { type: "scroll-into-view", selector: ".editor-source-actions", offset: -72 },
      ],
      assertSelector: "[data-testid='image-editor-options-panel'][data-panel='layers']",
    }),
    ]),
    Object.freeze({
      stateId: "interaction-batch-mode",
      actions: [
        { type: "click", selector: "[data-testid='image-studio-tabs'] button:nth-child(2)" },
        { type: "upload", selector: "[data-tool-page='image-studio'] input[type='file']", elementIndex: 1, fixture: { kind: "generated-png", fileName: "visual-batch-a.png", width: 320, height: 220 } },
        { type: "upload", selector: "[data-tool-page='image-studio'] input[type='file']", elementIndex: 1, fixture: { kind: "generated-png", fileName: "visual-batch-b.png", width: 280, height: 240 } },
        { type: "wait", selector: "[data-ui-component='file-list'] li:nth-child(2)" },
        { type: "scroll-into-view", selector: ".image-settings-grid", offset: -88 },
      ],
      assertSelector: "[data-testid='image-studio-tabs'] button:nth-child(2).active",
    }),
    Object.freeze({
      stateId: "interaction-collage-mode",
      actions: [
        { type: "click", selector: "[data-testid='image-studio-tabs'] button:nth-child(3)" },
        { type: "upload", selector: "[data-tool-page='image-studio'] input[type='file']", elementIndex: 1, fixture: { kind: "generated-png", fileName: "visual-collage-a.png", width: 320, height: 220 } },
        { type: "upload", selector: "[data-tool-page='image-studio'] input[type='file']", elementIndex: 1, fixture: { kind: "generated-png", fileName: "visual-collage-b.png", width: 280, height: 240 } },
        { type: "wait-canvas", selector: ".collage-preview-stage canvas" },
        { type: "scroll-into-view", selector: ".collage-preview-panel", offset: -88 },
      ],
      assertSelector: "[data-testid='image-studio-tabs'] button:nth-child(3).active",
    }),
    Object.freeze({
      stateId: "interaction-gif-mode",
      actions: [
        { type: "click", selector: "[data-testid='image-studio-tabs'] button:nth-child(4)" },
        { type: "upload", selector: "[data-tool-page='image-studio'] input[type='file']", elementIndex: 1, fixture: { kind: "generated-png", fileName: "visual-gif-a.png", width: 320, height: 220 } },
        { type: "upload", selector: "[data-tool-page='image-studio'] input[type='file']", elementIndex: 1, fixture: { kind: "generated-png", fileName: "visual-gif-b.png", width: 280, height: 240 } },
        { type: "wait", selector: ".gif-frame-row:nth-child(2)" },
        { type: "scroll-into-view", selector: ".gif-frame-list", offset: -88 },
      ],
      assertSelector: "[data-testid='image-studio-tabs'] button:nth-child(4).active",
    }),
  ]),
  "text-formatter": Object.freeze({
    stateId: "interaction-format-result",
    actions: [
      { type: "replace-text", selector: "[data-testid='formatter-input']", value: '{"name":"Worklazy","ok":true}' },
      { type: "click", selector: "[data-testid='formatter-actions'] [data-ui-component='primary-button']", elementIndex: 0 },
      { type: "wait-value-includes", selector: "[data-testid='formatter-output']", value: '  "name"' },
    ],
    assertSelector: "[data-testid='formatter-editors']",
  }),
  "excel-lookup": Object.freeze({
    stateId: "interaction-lookup-result",
    actions: [
      { type: "upload", selector: "[data-tool-page='excel-lookup'] input[type='file']", elementIndex: 0, fixture: { kind: "inline-file", fileName: "visual-lookup-reference.csv", mimeType: "text/csv", contents: "Key,Value\nA,10\nB,20" } },
      { type: "wait", selector: "[data-testid='excel-lookup-reference-panel'] [data-testid='excel-lookup-reference-key-btn-0']" },
      { type: "upload", selector: "[data-tool-page='excel-lookup'] input[type='file']", elementIndex: 1, fixture: { kind: "inline-file", fileName: "visual-lookup-target.csv", mimeType: "text/csv", contents: "Key,Note\nA,keep\nC,miss" } },
      { type: "wait", selector: "[data-testid='excel-lookup-target-panel'] [data-testid='excel-lookup-target-key-btn-0']" },
      { type: "click", selector: "[data-testid='excel-lookup-reference-key-btn-0']" },
      { type: "click", selector: "[data-testid='excel-lookup-target-key-btn-0']" },
      { type: "click", selector: "[data-testid='excel-lookup-return-btn-1']" },
      { type: "wait", selector: "[data-testid='excel-lookup-result-panel'] [role='grid']" },
      { type: "scroll-into-view", selector: "[data-testid='excel-lookup-result-panel']", offset: -88 },
    ],
    assertSelector: "[data-testid='excel-lookup-result-panel'] [role='grid']",
  }),
  "work-calculator": Object.freeze({
    stateId: "interaction-leave-result",
    actions: [{ type: "click-option", selector: "[data-testid='work-mode'] [data-ui-component='segmented-control']", optionIndex: 1 }],
    assertSelector: "[data-testid='leave-result']",
  }),
  "timezone-calculator": Object.freeze({
    stateId: "interaction-base-city",
    actions: [{ type: "select-index", selector: "[data-testid='timezone-base-city']", optionIndex: 1 }],
    assertSelector: "[data-testid='timezone-base-city']",
  }),
  "payroll-calculator": Object.freeze({
    stateId: "interaction-net-mode",
    actions: [{ type: "click-option", selector: "[data-testid='payroll-mode'] [data-ui-component='segmented-control']", optionIndex: 1 }],
    assertSelector: "[data-testid='payroll-breakdown']",
  }),
  "security-tools": Object.freeze({
    stateId: "interaction-password-strength",
    fixture: { kind: "deterministic-password", value: "Worklazy2!Safe#Tool9" },
    actions: [{ type: "wait", selector: "[data-testid='password-strength'][aria-valuenow='4']" }],
    assertSelector: "[data-testid='password-strength'][aria-valuenow='4']",
  }),
  "qr-studio": Object.freeze([
    Object.freeze({
      stateId: "interaction-bulk-mode",
      actions: [{ type: "click-option", selector: "[data-testid='qr-mode'] [data-ui-component='segmented-control']", optionIndex: 1 }],
      assertSelector: "[data-testid='qr-bulk-page']",
    }),
    Object.freeze({
      stateId: "interaction-create",
      actions: [
        { type: "replace-text", selector: "[data-testid='qr-content']", value: "https://worklazy.net/visual-b4" },
        { type: "wait", selector: "[data-testid='qr-preview'][data-ready='true']" },
        { type: "scroll-into-view", selector: "[data-testid='qr-preview']", offset: -88 },
      ],
      assertSelector: "[data-testid='qr-preview'][data-ready='true']",
    }),
    Object.freeze({
      stateId: "interaction-scan",
      actions: [
        { type: "wait", selector: "[data-testid='qr-preview'][data-ready='true']" },
        { type: "scan-canvas-qr", sourceSelector: "[data-testid='qr-preview'] canvas", modeSelector: "[data-testid='qr-mode'] [data-ui-component='segmented-control']", optionIndex: 2, inputSelector: "[data-testid='qr-photo-picker'] input[type='file']", fileName: "visual-generated-qr.png" },
        { type: "wait", selector: "[data-testid='qr-scan-result']", timeoutMs: 60_000 },
        { type: "scroll-into-view", selector: "[data-testid='qr-scan-result-slot']", offset: -88 },
      ],
      assertSelector: "[data-testid='qr-scan-result']",
    }),
  ]),
  "data-converter": Object.freeze({
    stateId: "interaction-json-source",
    actions: [{ type: "select", selector: "[data-testid='converter-route'] select:first-of-type", value: "json" }],
    assertSelector: "[data-testid='converter-route'] select:first-of-type",
  }),
  "hwp-editor": Object.freeze({
    stateId: "interaction-document-loaded",
    profiles: representativeProfiles,
    profileReductionReason: "The loaded workspace retains both locales, themes, and desktop/mobile action-bar coverage.",
    fixture: { kind: "base64-file", path: "fixtures/rhwp-roundtrip-empty.hwp.b64", fileName: "visual-hwp-document.hwp", mimeType: "application/x-hwp" },
    actions: [
      { type: "upload", selector: "[data-tool-page='hwp-editor'] input[type='file']" },
      { type: "wait", selector: "[data-testid='hwp-focus-toolbar']" },
    ],
    assertSelector: "[data-testid='hwp-editor-shell'] iframe",
  }),
  "office-editor": Object.freeze({
    stateId: "interaction-workspace",
    path: "/tools/office-editor/app/",
    isolatedCapture: true,
    actions: [
      { type: "wait", selector: "[data-tool-page='office-editor-app']" },
      { type: "wait", selector: "[data-testid='office-progress-region'] .ui-status-success", timeoutMs: 180_000 },
      { type: "wait-stable-canvas", selector: "[data-testid='office-canvas']", quietMs: 750, timeoutMs: 60_000 },
    ],
    readySelector: "[data-tool-page='office-editor-app']",
    assertSelector: "[data-testid='office-canvas-shell']",
  }),
  "image-privacy": Object.freeze({
    stateId: "interaction-clean-result",
    fixture: { kind: "generated-png", fileName: "visual-privacy.png", width: 48, height: 32 },
    actions: [
      { type: "upload", selector: "[data-tool-page='image-privacy'] input[type='file']" },
      { type: "wait-enabled", selector: "[data-tool-page='image-privacy'] [data-ui-component='primary-button']" },
      { type: "click", selector: "[data-tool-page='image-privacy'] [data-ui-component='primary-button']", elementIndex: 0 },
      { type: "wait", selector: "[data-testid='image-privacy-result']" },
    ],
    assertSelector: "[data-testid='image-privacy-result']",
  }),
  "text-tools": Object.freeze([
    Object.freeze({
      stateId: "interaction-text-cleanup",
      actions: [
        { type: "replace-text", selector: "[data-testid='text-tools-input']", value: "할수  있습니다\n할수  있습니다" },
        { type: "click", selector: "[data-testid='text-actions'] button:nth-child(2)", elementIndex: 0 },
        { type: "wait-value-includes", selector: "[data-testid='text-tools-output']", value: "할수 있습니다" },
      ],
      assertSelector: "[data-testid='text-tools-editors']",
    }),
    Object.freeze({
      path: "/tools/text-tools/?tab=merge",
      stateId: "interaction-comma-separator",
      actions: [{ type: "select", selector: "[data-testid='text-merger-separator']", value: "comma" }],
      assertSelector: "[data-testid='text-merger-separator']",
    }),
  ]),
});

const interactionScenariosFor = (route) => {
  const configured = interactionDefinitions[route.toolId];
  if (!configured) return [];
  const definitions = Array.isArray(configured) ? configured : [configured];
  const migrated = migratedToolIds.has(route.toolId);
  return definitions.map((definition) => scenario({
    scenarioId: `${route.id}--${definition.stateId}`,
    routeId: route.id,
    toolId: route.toolId,
    stateId: definition.stateId,
    stateType: "interaction",
    path: definition.path ?? route.path,
    kind: "tool",
    profiles: definition.profiles ?? interactionProfiles,
    profileReductionReason: definition.profileReductionReason ?? "Minimum interaction coverage uses one EN/dark/desktop profile; initial and bottom scenarios retain the remaining locale, theme, and viewport axes.",
    fixture: definition.fixture ?? defaultFixtureFor(route.toolId),
    actions: definition.actions,
    readySelector: definition.readySelector ?? (migrated ? `[data-tool-page='${route.toolId}']` : DEFAULT_READY_SELECTOR),
    assertSelector: definition.assertSelector,
    ...(route.toolId === "document-redactor" ? { navigationWaitUntil: "load", bypassCsp: true } : {}),
  }));
};

const toolScenarios = availableToolRoutes.flatMap((route) => {
  const interactions = interactionScenariosFor(route);
  const scenarios = [initialScenarioFor(route), bottomScenarioFor(route), ...interactions];
  if (route.toolId === "text-tools") {
    const mergeTab = { ...route, id: "text-tools-merge", path: "/tools/text-tools/?tab=merge" };
    scenarios.push(initialScenarioFor(mergeTab), bottomScenarioFor(mergeTab));
  }
  return scenarios;
});

const pdfFinishScenarios = [
  scenario({
    scenarioId: "pdf-finish-page-numbers--interaction",
    routeId: "pdf-finish-page-numbers",
    toolId: "pdf-editor",
    stateId: "interaction",
    stateType: "finish",
    path: "/tools/pdf-editor/page-numbers",
    kind: "tool",
    profiles: fullProfiles,
    profileReductionReason: "No reduction: the first finish tab retains the complete locale, theme, and desktop/mobile product.",
    fixture: { kind: "generated-pdf", fileName: "visual-finish-pages.pdf", pageCount: 3 },
    actions: [
      { type: "upload", selector: "[data-testid='pdf-finish-ready'] input[type='file']" },
      { type: "wait", selector: "[data-testid='pdf-finish-overlay']", timeoutMs: 60_000 },
      { type: "wait", selector: "[data-testid='pdf-finish-preflight-ready']", timeoutMs: 60_000 },
      { type: "scroll-into-view", selector: "[data-testid='pdf-finish-preview']", offset: -88 },
    ],
    readySelector: "[data-testid='pdf-finish-ready'][data-pdf-finish-tab='page-numbers']",
    assertSelector: "[data-testid='pdf-finish-overlay']",
  }),
  scenario({
    scenarioId: "pdf-finish-header-footer--interaction",
    routeId: "pdf-finish-header-footer",
    toolId: "pdf-editor",
    stateId: "interaction",
    stateType: "finish",
    path: "/tools/pdf-editor/header-footer",
    kind: "tool",
    profiles: fullProfiles,
    profileReductionReason: "No reduction: the second finish tab retains the complete locale, theme, and desktop/mobile product.",
    fixture: { kind: "generated-pdf", fileName: "visual-finish-header.pdf", pageCount: 3 },
    actions: [
      { type: "upload", selector: "[data-testid='pdf-finish-ready'] input[type='file']" },
      { type: "wait", selector: "[data-testid='pdf-finish-overlay']", timeoutMs: 60_000 },
      { type: "wait", selector: "[data-testid='pdf-finish-preflight-ready']", timeoutMs: 60_000 },
      { type: "scroll-into-view", selector: "[data-testid='pdf-finish-preview']", offset: -88 },
    ],
    readySelector: "[data-testid='pdf-finish-ready'][data-pdf-finish-tab='header-footer']",
    assertSelector: "[data-testid='pdf-finish-overlay']",
  }),
  scenario({
    scenarioId: "pdf-finish-watermark--interaction",
    routeId: "pdf-finish-watermark",
    toolId: "pdf-editor",
    stateId: "interaction",
    stateType: "finish",
    path: "/tools/pdf-editor/watermark",
    kind: "tool",
    profiles: [...fullProfiles, koLightDesktop1920],
    profileReductionReason: "No reduction: watermark controls and preview retain the complete locale, theme, and desktop/mobile product, plus one KO/light 1920 profile for the preview rail.",
    fixture: { kind: "generated-pdf", fileName: "visual-finish-watermark.pdf", pageCount: 3 },
    actions: [
      { type: "upload", selector: "[data-testid='pdf-finish-ready'] input[type='file']" },
      { type: "wait", selector: "[data-testid='pdf-finish-overlay']", timeoutMs: 60_000 },
      { type: "wait", selector: "[data-testid='pdf-finish-preflight-ready']", timeoutMs: 60_000 },
      { type: "scroll-into-view", selector: "[data-testid='pdf-finish-preview']", offset: -88 },
    ],
    readySelector: "[data-testid='pdf-finish-ready'][data-pdf-finish-tab='watermark']",
    assertSelector: "[data-testid='pdf-finish-overlay']",
  }),
  scenario({
    scenarioId: "pdf-finish-stamp--interaction",
    routeId: "pdf-finish-stamp",
    toolId: "pdf-editor",
    stateId: "interaction",
    stateType: "finish",
    path: "/tools/pdf-editor/stamp",
    kind: "tool",
    profiles: stampProfiles,
    profileReductionReason: "No reduction: stamp controls and the draggable preview retain the complete locale, theme, and desktop/mobile product, plus the required 320px English mobile check.",
    fixture: { kind: "generated-pdf", fileName: "visual-finish-stamp.pdf", pageCount: 3 },
    actions: [
      { type: "upload", selector: "[data-testid='pdf-finish-ready'] input[accept*='application/pdf']" },
      { type: "wait", selector: "[data-testid='pdf-stamp-image']", timeoutMs: 60_000 },
      { type: "upload", selector: "[data-testid='pdf-stamp-image']", fixture: { kind: "generated-png", fileName: "visual-stamp.png", width: 160, height: 80 } },
      { type: "wait", selector: "[data-testid='pdf-stamp-overlay']", timeoutMs: 60_000 },
      { type: "wait", selector: "[data-testid='pdf-finish-preflight-ready']", timeoutMs: 60_000 },
      { type: "scroll-into-view", selector: "[data-testid='pdf-finish-preview']", offset: -88 },
    ],
    readySelector: "[data-testid='pdf-finish-ready'][data-pdf-finish-tab='stamp']",
    assertSelector: "[data-testid='pdf-stamp-overlay']",
  }),
  scenario({
    scenarioId: "pdf-finish-structure--interaction",
    routeId: "pdf-finish-structure",
    toolId: "pdf-editor",
    stateId: "interaction",
    stateType: "finish",
    path: "/tools/pdf-editor/finish",
    kind: "tool",
    profiles: structureProfiles,
    profileReductionReason: "No reduction: the structure-specific preservation table retains the complete locale, theme, and desktop/mobile product, plus the required 320px English mobile check.",
    fixture: { kind: "generated-pdf", fileName: "visual-finish-structure.pdf", pageCount: 2 },
    actions: [
      { type: "upload", selector: "[data-testid='pdf-finish-ready'] input[accept*='application/pdf']" },
      { type: "wait", selector: "[data-testid='pdf-finish-preflight-ready']", timeoutMs: 60_000 },
      { type: "click", selector: "[data-testid='pdf-finish-structure-summary']" },
      { type: "click", selector: "[data-pdf-structure-owned] [role='switch']", elementIndex: 0 },
      { type: "click", selector: "[data-pdf-structure-owned] [role='switch']", elementIndex: 1 },
      { type: "click", selector: "[data-pdf-structure-owned] [role='switch']", elementIndex: 2 },
      { type: "select", selector: "[data-testid='pdf-finish-form-mode']", value: "flatten" },
      { type: "scroll-into-view", selector: "[data-testid='pdf-finish-structure']", offset: -88 },
    ],
    readySelector: "[data-testid='pdf-finish-ready']",
    assertSelector: "[data-pdf-structure-owned] [data-structure-row='unsupported']",
  }),
  scenario({
    scenarioId: "pdf-finish-raster--interaction",
    routeId: "pdf-finish-raster",
    toolId: "pdf-editor",
    stateId: "interaction",
    stateType: "finish",
    path: "/tools/pdf-editor/finish",
    kind: "tool",
    profiles: rasterProfiles,
    profileReductionReason: "No reduction: raster controls and disclosures retain the complete locale, theme, and desktop/mobile product, plus the required 320px English mobile check.",
    fixture: { kind: "generated-pdf", fileName: "visual-finish-raster.pdf", pageCount: 2 },
    actions: [
      { type: "upload", selector: "[data-testid='pdf-finish-ready'] input[accept*='application/pdf']" },
      { type: "wait", selector: "[data-testid='pdf-finish-preflight-ready']", timeoutMs: 60_000 },
      { type: "click", selector: "[data-testid='pdf-finish-structure-summary']" },
      { type: "click", selector: "[data-testid='pdf-finish-raster'] [role='switch']" },
      { type: "wait", selector: "[data-testid='pdf-finish-raster-settings']", timeoutMs: 60_000 },
      { type: "scroll-into-view", selector: "[data-testid='pdf-finish-raster']", offset: -88 },
    ],
    readySelector: "[data-testid='pdf-finish-ready']",
    assertSelector: "[data-testid='pdf-finish-raster-settings']",
  }),
  ...[
    ["start", "/tools/pdf-editor", "organize"],
    ["active", "/tools/pdf-editor/finish", "finish"],
  ].map(([stateId, path, mode]) => scenario({
    scenarioId: `pdf-finish-navigation--${stateId}`,
    routeId: "pdf-finish-navigation",
    toolId: "pdf-editor",
    stateId,
    stateType: "finish-navigation",
    path,
    kind: "tool",
    profiles: finishNavigationProfiles,
    profileReductionReason: "The navigation contract is mobile-only; Korean and English are captured at both 320px and 390px in the stable light theme.",
    fixture: null,
    actions: [],
    readySelector: `.pdf-tool-navigation [data-pdf-nav-mode='${mode}'][data-active='true']`,
    assertSelector: `.pdf-tool-navigation [data-pdf-nav-mode='${mode}'][data-active='true']`,
  })),
];

export const visualRegressionScenarios = Object.freeze([
  ...indexScenarios,
  ...toolScenarios,
  ...pdfFinishScenarios,
]);

export const interactionCoveredToolIds = Object.freeze(Object.keys(interactionDefinitions)
  .filter((id) => availableToolRoutes.some((route) => route.toolId === id)).sort());

export const interactionNotApplicableReasons = Object.freeze({
  "foliotrace": "Its published-data search, sorting, and detail states require a synthetic static dataset; they are reviewed in the isolated FolioTrace preview rather than the generic empty-route visual harness.",
  "market-calendar": "Venue, year, month, and day interactions require a published manifest and SHA-256-matched calendar files. The generic empty-route fixture DSL cannot supply this dataset; loaded-calendar interactions remain in the dedicated MCAL-7 fixture review.",
  "tenure-calculator": "Its career-row form and handoff actions use no file fixtures; the tenure calculator unit tests and the W2 utility smoke cover the interactions.",
  "document-generator": "Its multi-file DOCX/XLSX generation states use the dedicated synthetic U7 UI harness because the generic visual fixture DSL cannot express the paired template and data inputs.",
  "pdf-compare": "Its paired PDF run, mapping, preview, cancellation, rerun, replacement, and report states use the dedicated synthetic U8 UI harness because the generic visual fixture DSL cannot express two related file inputs and output reopening.",
  "pre-send-check": "Its document inspection, finding, gate, and patch states require generated HWPX/DOCX fixtures and worker runs; they are covered by the dedicated pre-send-check smoke harness rather than the generic empty-route visual fixture.",
  "table-extractor": "Its extraction and export states require generated HWPX/HWP/DOCX/DOC fixtures and worker runs; the initial and mobile-bottom surfaces cover its static layout here.",
  "document-compressor": "Its analysis and compression states require generated document archives and worker runs; the initial and mobile-bottom surfaces cover its static layout here.",
  "photo-editor": "Its landing page is captured in initial and mobile-bottom states; the workspace boots the 45 MB WebGL2 PhotoCraft iframe and is verified by tests/photocraft-smoke.mjs instead of the generic visual harness.",
});

const QA_STATE_TYPES = new Set(["initial", "bottom", "interaction"]);

export const qaCaptureScenarios = Object.freeze(visualRegressionScenarios
  .filter(({ stateType }) => QA_STATE_TYPES.has(stateType))
  .map((definition) => scenario({
    ...definition,
    profiles: definition.localeNotApplicableReason
      ? fullProfiles.filter(({ locale }) => definition.profiles.some((profileDefinition) => profileDefinition.locale === locale))
      : fullProfiles,
    profileReductionReason: definition.localeNotApplicableReason
      ? "QA capture keeps the full theme and viewport product for every product-applicable locale; the documented N/A locale remains excluded."
      : "No reduction: bundle QA keeps the full locale, theme, and viewport product for initial, bottom, and interaction states.",
  })));

const qrBulkBase = {
  routeId: "qr-bulk-qa",
  toolId: "qr-studio",
  path: "/tools/qr-studio/bulk",
  kind: "tool",
  profiles: fullProfiles,
  profileReductionReason: "No reduction: the dedicated U3 evidence set retains the full locale, theme, and viewport product.",
  readySelector: "[data-testid='qr-bulk-page']",
  bottomTargetSelector: null,
  localeNotApplicableReason: null,
};

export const qrBulkQaScenarios = Object.freeze([
  scenario({
    ...qrBulkBase,
    scenarioId: "qr-bulk-qa--initial",
    stateId: "initial",
    stateType: "initial",
    assertSelector: "[data-testid='qr-bulk-page']",
  }),
  scenario({
    ...qrBulkBase,
    scenarioId: "qr-bulk-qa--result",
    stateId: "result",
    stateType: "interaction",
    fixture: {
      kind: "inline-file",
      fileName: "qr-visual.csv",
      mimeType: "text/csv",
      contents: "Text,Name,Description\nhttps://worklazy.net/,샘플 QR,브라우저에서 생성한 결과",
    },
    actions: [
      { type: "upload", selector: "[data-testid='qr-bulk-page'] input[type='file']" },
      { type: "wait", selector: "[data-testid='qr-payload-type']" },
      { type: "wait-enabled", selector: "[data-testid='qr-bulk-generate'] button" },
      { type: "click", selector: "[data-testid='qr-bulk-generate'] button" },
      { type: "wait", selector: "[data-testid='qr-bulk-results']" },
      { type: "scroll-into-view", selector: "[data-testid='qr-bulk-results']", offset: -88 },
    ],
    assertSelector: "[data-testid='qr-bulk-results']",
  }),
]);
