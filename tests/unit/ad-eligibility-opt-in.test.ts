import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import * as React from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";

import { readAdContent } from "../../src/app/adEligibility.ts";

const source = (file: string) => readFileSync(new URL(`../../src/${file}`, import.meta.url), "utf8");
const repoRoot = process.cwd();
const require = createRequire(import.meta.url);

type StubCode = Record<string, string>;

function normalizeKey(importerDir: string, specifier: string) {
  if (specifier.startsWith(".") || specifier.startsWith("/")) {
    const absolute = specifier.startsWith("/") ? specifier : path.resolve(importerDir, specifier);
    return path.relative(repoRoot, absolute).split(path.sep).join("/").replace(/\.(tsx?|jsx?|mjs)$/, "");
  }
  return specifier;
}

async function loadTestBundle(entry: string, stubs: StubCode = {}) {
  const normalizedStubs = Object.fromEntries(
    Object.entries(stubs).map(([key, code]) => [key.replace(/\.(tsx?|jsx?|mjs)$/, ""), code]),
  );
  const result = await build({
    stdin: { contents: entry, resolveDir: repoRoot, loader: "tsx" },
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    jsx: "automatic",
    logLevel: "silent",
    packages: "external",
    loader: { ".css": "empty" },
    alias: { "@": path.resolve(repoRoot, "src") },
    define: {
      "import.meta.env": JSON.stringify({ BASE_URL: "/", PROD: false, VITE_LOCAL_QA: "" }),
      "import.meta.url": JSON.stringify(pathToFileURL(path.join(repoRoot, "src/i18n/localeRegistry.ts")).href),
      "__VIDEO_STUDIO_PUBLIC__": "false",
      "__COMPARISON_PORT_PUBLIC__": "true",
      "__IMAGE_EDITOR_ENGINE__": JSON.stringify("library"),
      "__ROUTE_LAST_MODIFIED__": "{}",
    },
    plugins: [{
      name: "test-local-stubs",
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, args => {
          if (args.kind === "entry-point") return null;
          const key = normalizeKey(args.resolveDir, args.path);
          if (Object.prototype.hasOwnProperty.call(normalizedStubs, key)) return { path: key, namespace: "test-stub" };
          return null;
        });
        builder.onLoad({ filter: /.*/, namespace: "test-stub" }, args => ({
          contents: normalizedStubs[args.path],
          loader: "tsx",
          resolveDir: repoRoot,
        }));
      },
    }],
  });
  const module = { exports: {} as Record<string, any> };
  new Function("require", "module", "exports", result.outputFiles[0].text)(require, module, module.exports);
  return module.exports;
}

const i18nStub = `
  export function useTranslation() {
    const language = globalThis.__WL_TEST_LANG__ || "ko";
    return {
      t: (key) => String(key),
      i18n: { resolvedLanguage: language, language, changeLanguage: async (next) => { globalThis.__WL_TEST_LANG__ = next; } },
    };
  }
`;

function markerComponent(name: string) {
  return `import * as React from "react";\nexport function ${name}(){ return React.createElement("div", { "data-testid": "stub-${name}" }); }`;
}

const pageStubExports: Record<string, string> = {
  "src/pages/AboutPage": "AboutPage",
  "src/pages/ChangelogPage": "ChangelogPage",
  "src/pages/ContactPage": "ContactPage",
  "src/pages/HomePage": "HomePage",
  "src/pages/LicensesPage": "LicensesPage",
  "src/pages/PrivacyPage": "PrivacyPage",
  "src/pages/TermsPage": "TermsPage",
  "src/pages/ToolsPage": "ToolsPage",
  "src/pages/LanguageLandingPage": "LanguageLandingPage",
  "src/pages/RouteErrorPage": "RouteErrorPage",
  "src/pages/UnavailableToolPage": "UnavailableToolPage",
  "src/features/excel-merger/ExcelMergerPage": "ExcelMergerPage",
  "src/features/document-compare/documentCompareSession": "DocumentCompareSessionProvider",
  "src/features/document-markdown/DocumentMarkdownPage": "DocumentMarkdownPage",
  "src/features/pdf-converter/PdfConverterPage": "PdfConverterPage",
  "src/features/pdf-editor/PdfEditorPage": "PdfEditorPage",
  "src/features/hwp-editor/HwpEditorPage": "HwpEditorPage",
  "src/features/document-compare/DocumentComparePage": "DocumentComparePage",
  "src/features/pre-send-check/PreSendCheckPage": "PreSendCheckPage",
  "src/features/document-compare/DocumentCompareResultPage": "DocumentCompareResultPage",
  "src/features/pdf-compare/PdfComparePage": "PdfComparePage",
  "src/features/excel-compare/ExcelComparePage": "ExcelComparePage",
  "src/features/excel-lookup/ExcelLookupPage": "ExcelLookupPage",
  "src/features/excel-cleaner/ExcelCleanerPage": "ExcelCleanerPage",
  "src/features/document-generator/DocumentGeneratorPage": "DocumentGeneratorPage",
  "src/features/product-banner/ProductBannerPage": "ProductBannerPage",
  "src/features/audio-studio/AudioStudioPage": "AudioStudioPage",
  "src/features/image-studio/ImageStudioPage": "ImageStudioPage",
  "src/features/text-tools/TextToolsPage": "TextToolsPage",
  "src/features/text-compare/TextComparePage": "TextComparePage",
  "src/features/image-compare/ImageComparePage": "ImageComparePage",
  "src/features/folder-compare/FolderComparePage": "FolderComparePage",
  "src/features/text-formatter/TextFormatterPage": "TextFormatterPage",
  "src/features/work-calculator/WorkCalculatorPage": "WorkCalculatorPage",
  "src/features/timezone-calculator/TimezoneCalculatorPage": "TimezoneCalculatorPage",
  "src/features/payroll-calculator/PayrollCalculatorPage": "PayrollCalculatorPage",
  "src/features/document-redactor/DocumentRedactorPage": "DocumentRedactorPage",
  "src/features/image-privacy/ImagePrivacyPage": "ImagePrivacyPage",
  "src/features/security-tools/SecurityToolsPage": "SecurityToolsPage",
  "src/features/qr-studio/QrStudioPage": "QrStudioPage",
  "src/features/data-converter/DataConverterPage": "DataConverterPage",
  "src/features/office-editor/OfficeEditorPage": "OfficeEditorPage",
  "src/features/office-editor/OfficeEditorAppPage": "OfficeEditorAppPage",
  "src/features/photo-editor/PhotoEditorLandingPage": "PhotoEditorLandingPage",
  "src/features/photo-editor/PhotoEditorAppPage": "PhotoEditorAppPage",
  "src/features/market-calendar/MarketCalendarPage": "MarketCalendarPage",
  "src/features/foliotrace/FolioTraceRoute": "FolioTraceRoute",
  "src/features/video-studio/VideoStudioPage": "VideoStudioPage",
};

let appBundle: Promise<any> | undefined;
function loadAppBundle() {
  appBundle ??= loadTestBundle(`
    export { App } from "./src/app/App";
    export { NotFoundPage } from "./src/pages/NotFoundPage";
    export { RouteSeo } from "./src/components/RouteSeo";
    export { UtilityPage } from "./src/components/UtilitySurface";
  `, {
    "react-i18next": i18nStub,
    "src/i18n/config": `
      export function isLanguageReady(){ return true; }
      export async function ensureLanguageLoaded(){}
      export default { resolvedLanguage: "ko", language: "ko", changeLanguage: async () => {} };
    `,
    "src/components/AdSenseLoader": `export function AdSenseLoader(){ return null; }`,
    "src/components/LanguageSwitcher": `export function LocaleSwitchErrorAlert(){ return null; }`,
    "src/components/RouteErrorBoundary": `
      export function ToolReady({ children }){ return children; }
      export function RouteErrorBoundary({ children }){ return children; }
    `,
    "src/components/ui/button": `
      import * as React from "react";
      export function Button({ render, children, ...props }) {
        if (render) return React.cloneElement(render, props, children);
        return React.createElement("button", props, children);
      }
    `,
    "src/components/AppShell": `
      import * as React from "react";
      import { Outlet } from "react-router-dom";
      export function AppShell(){ return React.createElement(Outlet); }
      export function useGuardedNavigate(){ return () => {}; }
      export function useMemoryHandoff(){ return { send(){}, reason: null }; }
    `,
    "src/app/chunkRecovery": `
      export function holdAutoReload(){}
      export function recoverChunkError(){ return false; }
      export function release(){}
    `,
    ...Object.fromEntries(Object.entries(pageStubExports).map(([key, name]) => [key, markerComponent(name)])),
  });
  return appBundle;
}

const DOM_GLOBAL_KEYS = [
  "window", "document", "navigator", "HTMLElement", "Element", "Node", "Event", "MouseEvent", "CustomEvent",
  "MutationObserver", "HTMLDialogElement", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame",
  "IS_REACT_ACT_ENVIRONMENT", "performance",
];

async function mountReact(element: React.ReactNode, options: { url?: string; head?: string } = {}) {
  const dom = new JSDOM(`<!doctype html><html><head>${options.head ?? ""}</head><body><div id="root"></div></body></html>`, {
    url: options.url ?? "https://worklazy.test/ko/",
    pretendToBeVisual: true,
  });
  dom.window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as typeof dom.window.matchMedia;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBAL_KEYS) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  const globals: Record<string, unknown> = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    Event: dom.window.Event,
    MouseEvent: dom.window.MouseEvent,
    CustomEvent: dom.window.CustomEvent,
    MutationObserver: dom.window.MutationObserver,
    HTMLDialogElement: dom.window.HTMLDialogElement,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    requestAnimationFrame: dom.window.requestAnimationFrame?.bind(dom.window) ?? ((callback: FrameRequestCallback) => setTimeout(() => callback(Date.now()), 0)),
    cancelAnimationFrame: dom.window.cancelAnimationFrame?.bind(dom.window) ?? ((id: number) => clearTimeout(id)),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  const container = dom.window.document.getElementById("root")!;
  const reactRoot = createRoot(container);
  try {
    await React.act(async () => { reactRoot.render(element); });
  } catch (error) {
    await cleanup();
    throw error;
  }
  async function cleanup() {
    await React.act(async () => { reactRoot.unmount(); });
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
  return { dom, window: dom.window, document: dom.window.document, container, unmount: cleanup };
}

function LocationProbe() {
  const location = useLocation();
  return React.createElement("div", { "data-testid": "location-probe" }, `${location.pathname}${location.search}`);
}

async function renderAppAt(entry: string) {
  const { App } = await loadAppBundle();
  const page = await mountReact(
    React.createElement(MemoryRouter, { initialEntries: [entry] }, React.createElement(App), React.createElement(LocationProbe)),
    { url: `https://worklazy.test${entry}` },
  );
  return page;
}

test("ads require a positive content declaration, with loading and terminal markers taking precedence", () => {
  const read = (...markers: string[]) => readAdContent({
    querySelector: (selector: string) => selector.split(", ").some((item) => markers.includes(item)) ? {} as Element : null,
  });
  const ready = '[data-ad-content-ready="true"]';
  assert.deepEqual(read(), { contentReady: true, terminalIneligible: false, adEligible: false });
  assert.deepEqual(read(ready), { contentReady: true, terminalIneligible: false, adEligible: true });
  assert.deepEqual(read(ready, "[data-ad-unavailable]"), { contentReady: true, terminalIneligible: true, adEligible: false });
  assert.deepEqual(read(ready, ".tool-route-loading"), { contentReady: false, terminalIneligible: false, adEligible: false });
  assert.equal(read(ready, "[data-route-error]").adEligible, false);
  assert.equal(read(ready, '[data-testid="document-expired-result"]').terminalIneligible, true);
});

test("ad eligibility code keeps no removed ad-free path or pause-only identifiers", () => {
  const code = source("components/UtilitySurface.tsx") + source("app/adEligibility.ts") + source("pages/ToolsPage.tsx");
  assert.doesNotMatch(code, /data-ad-paused|adPauseOnly|isAdFreePath/);
});

test("aliases resolve through the real router and unknown paths render the noindex 404", async () => {
  const aliases: Array<[string, string]> = [
    ["/ko/tools/text-merger", "/ko/tools/text-tools?tab=merge"],
    ["/ko/text-merger", "/ko/tools/text-tools?tab=merge"],
    ["/en/tools/pdf-editor/image-to-pdf", "/en/tools/pdf-converter/image-to-pdf"],
    ["/ko/tools/word-compare/anything", "/ko/tools/document-compare"],
    ["/text-merger", "/ko/tools/text-tools?tab=merge"],
  ];
  for (const [from, to] of aliases) {
    const page = await renderAppAt(from);
    try {
      const probe = page.document.querySelector('[data-testid="location-probe"]');
      assert.equal(probe?.textContent, to, `${from} redirects to ${to}`);
    } finally {
      await page.unmount();
    }
  }

  const unknown = await renderAppAt("/ko/no-such-route");
  try {
    const { document } = unknown;
    assert.ok(document.querySelector('[data-ad-unavailable="true"]'), "unknown path renders the ad-unavailable 404");
    assert.deepEqual(readAdContent(document.body), { contentReady: true, terminalIneligible: true, adEligible: false });
    assert.equal(document.querySelector('[data-testid="location-probe"]')?.textContent, "/ko/no-such-route");
  } finally {
    await unknown.unmount();
  }

  const legacyUnknown = await renderAppAt("/no-such-route");
  try {
    const { document } = legacyUnknown;
    assert.ok(document.querySelector('[data-ad-unavailable="true"]'), "root unknown path renders the fallback 404");
    assert.equal(document.querySelector('meta[name="robots"]')?.getAttribute("content"), "noindex, nofollow");
  } finally {
    await legacyUnknown.unmount();
  }
});

test("RouteSeo sets unknown paths to noindex, nofollow", async () => {
  const { RouteSeo } = await loadAppBundle();
  const page = await mountReact(
    React.createElement(MemoryRouter, { initialEntries: ["/ko/unknown-path"] }, React.createElement(RouteSeo, { fallbackLanguage: "ko" })),
    { url: "https://worklazy.test/ko/unknown-path" },
  );
  try {
    assert.equal(page.document.querySelector('meta[name="robots"]')?.getAttribute("content"), "noindex, nofollow");
  } finally {
    await page.unmount();
  }
});

test("policy and content routes render their ad eligibility wrappers and integrate with readAdContent", async () => {
  const routes: Array<[string, "ready" | "unavailable"]> = [
    ["/ko/about", "ready"],
    ["/ko/changelog", "ready"],
    ["/ko/privacy", "unavailable"],
    ["/ko/terms", "unavailable"],
    ["/ko/contact", "unavailable"],
    ["/ko/licenses", "unavailable"],
  ];
  for (const [route, expected] of routes) {
    const page = await renderAppAt(route);
    try {
      const { document } = page;
      const wrapper = document.querySelector(expected === "ready" ? '[data-ad-content-ready="true"]' : '[data-ad-unavailable="true"]');
      assert.ok(wrapper, `${route} renders its ${expected} wrapper`);
      const result = readAdContent(document.body);
      assert.equal(result.contentReady, true, `${route} content is ready`);
      assert.equal(result.terminalIneligible, expected === "unavailable", `${route} terminal marker`);
      assert.equal(result.adEligible, expected === "ready", `${route} ad eligibility`);
    } finally {
      await page.unmount();
    }
  }
});

test("UtilityPage maps ready, pending, and unavailable ad states into DOM markers", async () => {
  const { UtilityPage } = await loadAppBundle();
  for (const [adState, expected] of [
    ["ready", { ready: "true", unavailable: undefined }],
    ["pending", { ready: undefined, unavailable: undefined }],
    ["unavailable", { ready: undefined, unavailable: "true" }],
  ] as const) {
    const page = await mountReact(
      React.createElement(UtilityPage, { toolId: "sample-tool", adState }, React.createElement("div", { "data-testid": "child" }, "content")),
    );
    try {
      const root = page.document.querySelector('[data-tool-page="sample-tool"]');
      assert.ok(root, `${adState}: tool page renders`);
      assert.equal(root.getAttribute("data-ad-content-ready") ?? undefined, expected.ready, `${adState}: content-ready`);
      assert.equal(root.getAttribute("data-ad-unavailable") ?? undefined, expected.unavailable, `${adState}: unavailable`);
      const content = readAdContent(page.document.body);
      assert.equal(content.contentReady, true);
      assert.equal(content.terminalIneligible, adState === "unavailable");
      assert.equal(content.adEligible, adState === "ready");
    } finally {
      await page.unmount();
    }
  }
});

test("FolioTrace renders pending while loading, unavailable on load error, and ready with published data", async () => {
  const { FolioTracePage } = await loadTestBundle(`
    export { FolioTracePage } from "./src/features/foliotrace/ui/FolioTracePage";
  `, {
    "src/components/ToolIntro": `export function ToolIntro(){ return null; }`,
    "src/components/GuideBlockItems": `export function GuideBlockItems(){ return null; }`,
    "src/hooks/useToolGuideData": `export function useToolGuideData(){ return { title: "Guide", description: "", blocks: [] }; }`,
    "src/features/foliotrace/ui/faq": `export function getFaqsForPath(){ return []; }`,
    "src/features/foliotrace/ui/HistoryChart": `export function HistoryChart(){ return null; }`,
    "src/components/ui": `
      import * as React from "react";
      export function PageHeader({ children }) { return React.createElement("header", null, children); }
      export function SectionCard({ children }) { return React.createElement("div", null, children); }
    `,
    "src/components/ui/sheet": `
      export function Sheet(){ return null; }
      export function SheetClose(){ return null; }
      export function SheetContent(){ return null; }
      export function SheetDescription(){ return null; }
      export function SheetTitle(){ return null; }
    `,
  });
  const snapshot = {
    schemaVersion: 1,
    datasetVersion: "a".repeat(64),
    portfolio: {
      id: "nps-kr-disclosed",
      entityId: "nps",
      market: "KRX",
      currency: "KRW",
      scopeKo: "국민연금 국내주식 보유 추정",
      scopeEn: "NPS Korean equity holdings estimate",
      methodologyVersion: "2",
      legacyCoverage: "verified",
    },
    entity: { id: "nps", kind: "institution", nameKo: "국민연금공단", nameEn: "National Pension Service", officialId: null, source: "OpenDART" },
    valuationTradeDate: "2026-10-06",
    listingMarketDate: "2026-10-06",
    filingsCheckedAt: null,
    generatedAt: "2026-11-15T00:00:00Z",
    publishedAt: null,
    latestReceiptDate: null,
    trackedCount: 0,
    pricedCount: 0,
    unresolvedCount: 0,
    estimatedValue: "0",
    valuationCoverage: "partial",
    filingCoverage: "complete",
    holdings: [],
    events: [],
    history: [],
  };
  for (const [name, view, expected] of [
    ["loading", { status: "loading" }, "pending"],
    ["error", { status: "load-error", message: "failed" }, "unavailable"],
    ["ready", { status: "ready", snapshot, stale: false }, "ready"],
  ] as const) {
    const page = await mountReact(
      React.createElement(FolioTracePage, { lang: "ko", view, onRefresh() {} }),
    );
    try {
      const root = page.document.querySelector('[data-tool-page="foliotrace"]');
      assert.ok(root, `${name}: FolioTrace renders`);
      assert.equal(root.getAttribute("data-ad-content-ready"), expected === "ready" ? "true" : null, `${name}: content-ready`);
      assert.equal(root.getAttribute("data-ad-unavailable"), expected === "unavailable" ? "true" : null, `${name}: unavailable`);
      const content = readAdContent(page.document.body);
      assert.equal(content.contentReady, true);
      assert.equal(content.terminalIneligible, expected === "unavailable");
      assert.equal(content.adEligible, expected === "ready");
    } finally {
      await page.unmount();
    }
  }
});

test("Market calendar renders pending while loading, unavailable on error, and ready with a published scope", async () => {
  const { MarketCalendarPage } = await loadTestBundle(`
    export { MarketCalendarPage } from "./src/features/market-calendar/MarketCalendarPage";
  `, {
    "react-i18next": i18nStub,
    "src/components/ToolIntro": `export function ToolIntro(){ return null; }`,
    "src/components/ToolGuideWrapper": `export function ToolGuideWrapper(){ return null; }`,
    "src/components/ui": `
      import * as React from "react";
      export function PageHeader({ children }) { return React.createElement("header", null, children); }
      export function SectionCard({ children }) { return React.createElement("div", null, children); }
    `,
    "src/features/market-calendar/loadCalendar": `
      export const venues = ["krx", "nxt", "nyse", "nasdaq"];
      export async function loadCalendar(root, signal) {
        const mode = globalThis.__wlCalendarMode;
        if (mode === "loading") return new Promise(() => {});
        if (mode === "error") return { status: "error" };
        const manifest = {
          schema_version: 2,
          generation_id: "g",
          created_at: "2026-12-01T00:00:00Z",
          files: [{ path: "calendar-2026.json", year: 2026, sha256: "a".repeat(64) }],
          scopes: [{ venue: "krx", year: 2026, included: true, validity: "valid", last_checked_at: "2026-12-01T00:00:00Z", reason: null }],
        };
        return {
          status: "ready",
          manifest,
          rows: [{ date: "20261201", venue: "krx", status: "open", sessions: [{ code: "regular", start: "09:00", end: "15:30", tz: "Asia/Seoul" }], special: null, reason: null, notes: [] }],
        };
      }
      export function shouldWarnOld(){ return false; }
    `,
  });
  const modes: Array<["loading" | "error" | "ready", "pending" | "unavailable" | "ready"]> = [
    ["loading", "pending"],
    ["error", "unavailable"],
    ["ready", "ready"],
  ];
  for (const [mode, expected] of modes) {
    (globalThis as Record<string, unknown>).__wlCalendarMode = mode;
    const page = await mountReact(
      React.createElement(MemoryRouter, { initialEntries: ["/ko/tools/market-calendar?venue=krx&year=2026&month=12&day=1"] },
        React.createElement(MarketCalendarPage),
      ),
      { url: "https://worklazy.test/ko/tools/market-calendar?venue=krx&year=2026&month=12&day=1" },
    );
    try {
      if (mode !== "loading") {
        await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      }
      const root = page.document.querySelector('[data-tool-page="market-calendar"]');
      assert.ok(root, `${mode}: market calendar renders`);
      assert.equal(root.getAttribute("data-ad-content-ready"), expected === "ready" ? "true" : null, `${mode}: content-ready`);
      assert.equal(root.getAttribute("data-ad-unavailable"), expected === "unavailable" ? "true" : null, `${mode}: unavailable`);
      const content = readAdContent(page.document.body);
      assert.equal(content.contentReady, true);
      assert.equal(content.terminalIneligible, expected === "unavailable");
      assert.equal(content.adEligible, expected === "ready");
    } finally {
      await page.unmount();
    }
  }
  delete (globalThis as Record<string, unknown>).__wlCalendarMode;
});

test("document redactor renders pending while preparing, ready after preparation, and unavailable after isolation failure", async () => {
  const { DocumentRedactorPage, ActiveLanguageContext } = await loadTestBundle(`
    export { DocumentRedactorPage } from "./src/features/document-redactor/DocumentRedactorPage";
    export { ActiveLanguageContext } from "./src/i18n/routing";
  `, {
    "react-i18next": i18nStub,
    "src/i18n/config": `
      export function isLanguageReady(){ return true; }
      export async function ensureLanguageLoaded(){}
      export default { resolvedLanguage: "ko", language: "ko", changeLanguage: async () => {} };
    `,
    "src/components/ToolIntro": `export function ToolIntro(){ return null; }`,
    "src/components/ToolGuideLink": `export function ToolGuideLink(){ return null; }`,
    "src/components/ToolGuideWrapper": `export function ToolGuideWrapper(){ return null; }`,
    "src/components/OperationProgress": `export function OperationProgress(){ return null; }`,
    "src/components/PersistentHandoffNotice": `export function PersistentHandoffNotice(){ return null; }`,
    "src/components/FileDropProvider": `
      import * as React from "react";
      export function FileInput(){ return null; }
      export function FileDropProvider({ children }) { return children; }
      export function useFileDropTarget(){ return {}; }
      export function acceptsFile(){ return true; }
    `,
    "src/components/ui": `
      import * as React from "react";
      export function FileDropZone(){ return null; }
      export function PrimaryButton({ children }) { return React.createElement("button", null, children); }
      export function SectionCard({ children }) { return React.createElement("div", null, children); }
    `,
    "src/components/ui/button": `
      import * as React from "react";
      export function Button({ render, children, ...props }) {
        if (render) return React.cloneElement(render, props, children);
        return React.createElement("button", props, children);
      }
    `,
    "src/app/useHandoffReceiver": `
      export function usePersistentHandoffReceiver(){ return { notReceived: false, result: null, recoveryFiles: [], dismiss(){} }; }
    `,
    "src/app/toolState": `export function setUnsavedWork(){} export function useUnsavedWorkGuard(){}`,
    "src/hooks/useOperationProgress": `
      export function useOperationProgress(){
        return { status: "idle", progress: 0, message: "", logs: [], start(){}, update(){}, updateCurrent(){}, succeed(){}, fail(){}, wait(){}, resume(){}, reset(){} };
      }
    `,
    "src/features/document-redactor/redactorClient": `
      export async function prepareRedactorClient(){
        if (globalThis.__wlRedactorMode === "pending") return new Promise(() => {});
        return { capabilities: { image: false }, cancel(){}, dispose(){}, releaseResult(){}, renameResult(){} };
      }
    `,
    "src/features/document-redactor/MaskEditor": `export function MaskEditor(){ return null; }`,
    "src/features/document-redactor/PiiSuggestionPanel": `export function PiiSuggestionPanel(){ return null; }`,
    "src/features/document-redactor/piiDetector": `export function mergePiiMasks(history){ return { next: history, added: 0 }; }`,
  });
  const modes: Array<["pending" | "ready" | "fatal", "pending" | "ready" | "unavailable"]> = [
    ["pending", "pending"],
    ["ready", "ready"],
    ["fatal", "unavailable"],
  ];
  for (const [mode, expected] of modes) {
    (globalThis as Record<string, unknown>).__wlRedactorMode = mode === "ready" ? "ready" : "pending";
    const page = await mountReact(
      React.createElement(MemoryRouter, { initialEntries: ["/ko/tools/document-redactor"] },
        React.createElement(ActiveLanguageContext.Provider, { value: "ko" }, React.createElement(DocumentRedactorPage)),
      ),
      {
        url: "https://worklazy.test/ko/tools/document-redactor",
        head: mode === "fatal" ? "" : '<meta name="worklazy-redactor-isolation" content="document-scope">',
      },
    );
    try {
      if (mode === "ready") {
        await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      }
      const root = page.document.querySelector('[data-tool-page="document-redactor"]');
      assert.ok(root, `${mode}: redactor renders`);
      assert.equal(root.getAttribute("data-ad-content-ready"), expected === "ready" ? "true" : null, `${mode}: content-ready`);
      assert.equal(root.getAttribute("data-ad-unavailable"), expected === "unavailable" ? "true" : null, `${mode}: unavailable`);
      const content = readAdContent(page.document.body);
      assert.equal(content.contentReady, true);
      assert.equal(content.terminalIneligible, expected === "unavailable");
      assert.equal(content.adEligible, expected === "ready");
    } finally {
      await page.unmount();
    }
  }
  delete (globalThis as Record<string, unknown>).__wlRedactorMode;
});

test("HWP editor renders pending while initializing, ready after initialization, and unavailable during workspace handoff", async () => {
  const { HwpEditorPage, ActiveLanguageContext } = await loadTestBundle(`
    export { HwpEditorPage } from "./src/features/hwp-editor/HwpEditorPage";
    export { ActiveLanguageContext } from "./src/i18n/routing";
  `, {
    "react-i18next": `
      export function useTranslation() {
        const language = globalThis.__WL_TEST_LANG__ || "ko";
        const t = (key) => String(key);
        return { t, i18n: { resolvedLanguage: language, language, t, changeLanguage: async () => {} } };
      }
    `,
    "src/i18n/config": `
      export function isLanguageReady(){ return true; }
      export async function ensureLanguageLoaded(){}
      export default { resolvedLanguage: "ko", language: "ko", changeLanguage: async () => {} };
    `,
    "@rhwp/editor": `
      export async function createEditor() {
        if (globalThis.__wlHwpEditorMode === "ready") {
          return { element: document.createElement("iframe"), destroy(){}, loadFile: async () => ({ pageCount: 1 }) };
        }
        return new Promise(() => {});
      }
    `,
    "src/utils/blobDownload": `export function downloadBlob(){}`,
    "src/components/ToolIntro": `export function ToolIntro(){ return null; }`,
    "src/components/PrivacyBanner": `export function PrivacyBanner(){ return null; }`,
    "src/components/RhwpVersionNotice": `export function RhwpVersionNotice(){ return null; }`,
    "src/components/ToolGuideWrapper": `export function ToolGuideWrapper(){ return null; }`,
    "src/components/OperationProgress": `export function OperationProgress(){ return null; }`,
    "src/components/FileDropProvider": `export function FileInput(props){ return null; }`,
    "src/components/ui": `
      import * as React from "react";
      export function PageHeader(){ return null; }
      export function SectionCard({ children }) { return React.createElement("div", null, children); }
      export function FileDropZone(){ return null; }
      export function FileList(){ return null; }
      export function PrimaryButton({ children }) { return React.createElement("button", null, children); }
    `,
    "src/components/ui/button": `
      import * as React from "react";
      export function Button({ render, children, ...props }) {
        if (render) return React.cloneElement(render, props, children);
        return React.createElement("button", props, children);
      }
    `,
    "src/app/fileAccepts": `export function acceptsFile(){ return true; } export const fileAccepts = {};`,
    "src/app/useHandoffReceiver": `
      export function useHandoffReceiver(){ return { notReceived: false, result: null, recoveryFiles: [], dismiss(){} }; }
    `,
    "src/app/toolState": `export function setUnsavedWork(){} export function useUnsavedWorkGuard(){}`,
    "src/app/documentHandoff": `
      export function hasDocumentHandoff(){ return Boolean(globalThis.__wlHwpHandoff); }
      export function navigateWithDocumentHandoff(){}
      export async function stageDocumentHandoff(){ return ""; }
      export function takeDocumentHandoff(){ return new Promise(() => {}); }
      export async function purgeExpiredDocumentHandoffs(){}
      export async function takeTransferredDocumentOwner(){ return null; }
    `,
    "src/components/AppShell": `
      export function useFocusMode(){ return () => {}; }
      export function useMemoryHandoff(){ return { send(){}, reason: null }; }
      export function useGuardedNavigate(){ return () => {}; }
      export function AppShell(){ return null; }
    `,
    "src/config/rhwp": `export function getRhwpStudioUrl(lang){ return "/studio?lang=" + lang; }`,
    "src/features/hwp-editor/editorInputWait": `
      export function focusEditorDialog(){}
      export function parseRhwpUserInputWaitMessage(){ return null; }
      export function scrollEditorIntoViewIfNeeded(){ return false; }
      export function waitingMessageKeyForKind(){ return "hwpEditor.waitingEditorInput"; }
    `,
  });
  const modes: Array<[string, string, "pending" | "ready" | "unavailable"]> = [
    ["pending", "pending", "pending"],
    ["ready", "ready", "ready"],
    ["unavailable", "pending", "unavailable"],
  ];
  for (const [name, editorMode, expected] of modes) {
    (globalThis as Record<string, unknown>).__wlHwpEditorMode = editorMode;
    (globalThis as Record<string, unknown>).__wlHwpHandoff = expected === "unavailable";
    const page = await mountReact(
      React.createElement(MemoryRouter, { initialEntries: ["/ko/tools/hwp-editor"] },
        React.createElement(ActiveLanguageContext.Provider, { value: "ko" }, React.createElement(HwpEditorPage)),
      ),
      { url: "https://worklazy.test/ko/tools/hwp-editor" },
    );
    try {
      if (editorMode === "ready") {
        await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      }
      const root = page.document.querySelector('[data-tool-page="hwp-editor"]');
      assert.ok(root, `${name}: HWP editor renders`);
      assert.equal(root.getAttribute("data-ad-content-ready"), expected === "ready" ? "true" : null, `${name}: content-ready`);
      assert.equal(root.getAttribute("data-ad-unavailable"), expected === "unavailable" ? "true" : null, `${name}: unavailable`);
      const content = readAdContent(page.document.body);
      assert.equal(content.contentReady, true);
      assert.equal(content.terminalIneligible, expected === "unavailable");
      assert.equal(content.adEligible, expected === "ready");
    } finally {
      await page.unmount();
    }
  }
  delete (globalThis as Record<string, unknown>).__wlHwpEditorMode;
  delete (globalThis as Record<string, unknown>).__wlHwpHandoff;
});

test("Excel merger renders ad-ready normally and ad-unavailable on the legacy preserve route", async () => {
  const { ExcelMergerPage, ActiveLanguageContext } = await loadTestBundle(`
    export { ExcelMergerPage } from "./src/features/excel-merger/ExcelMergerPage";
    export { ActiveLanguageContext } from "./src/i18n/routing";
  `, {
    "react-i18next": i18nStub,
    "src/i18n/config": `
      export function isLanguageReady(){ return true; }
      export async function ensureLanguageLoaded(){}
      export default { resolvedLanguage: "ko", language: "ko", changeLanguage: async () => {} };
    `,
    "src/components/ToolIntro": `export function ToolIntro(){ return null; }`,
    "src/components/ToolGuideLink": `export function ToolGuideLink(){ return null; }`,
    "src/components/PrivacyBanner": `export function PrivacyBanner(){ return null; }`,
    "src/components/OperationProgress": `export function OperationProgress(){ return null; }`,
    "src/components/PostActionRetentionBar": `export function PostActionRetentionBar(){ return null; }`,
    "src/components/ToolGuideWrapper": `export function ToolGuideWrapper(){ return null; }`,
    "src/components/AppShell": `export function useMemoryHandoff(){ return { send(){}, reason: null }; }`,
    "src/components/ui": `
      import * as React from "react";
      export function PageHeader(){ return null; }
      export function FileDropZone(){ return null; }
      export function PrimaryButton({ children, loading, ...props }){ return React.createElement("button", props, children); }
      export function SegmentedControl(){ return null; }
      export function SectionCard({ children }) { return React.createElement("div", null, children); }
      export function formatBytes(){ return "1 B"; }
    `,
    "src/components/ui/button": `
      import * as React from "react";
      export function Button({ render, children, ...props }) {
        if (render) return React.cloneElement(render, props, children);
        return React.createElement("button", props, children);
      }
    `,
    "src/components/ui/card": `
      import * as React from "react";
      export function Card({ children, ...props }) { return React.createElement("div", props, children); }
    `,
    "src/app/fileAccepts": `export function acceptsFile(){ return true; } export const fileAccepts = {};`,
    "src/app/useHandoffReceiver": `
      export function useHandoffReceiver(){ return { notReceived: false, result: null, recoveryFiles: [], dismiss(){} }; }
      export function usePersistentHandoffReceiver(){ return { notReceived: false, result: null, recoveryFiles: [], dismiss(){} }; }
      export function useTextHandoffReceiver(){ return { notReceived: false, result: null, recoveryFiles: [], dismiss(){} }; }
    `,
    "src/app/toolState": `export function setUnsavedWork(){} export function useUnsavedWorkGuard(){}`,
    "src/app/redactorIsolation": `export function navigateAcrossIsolation(){}`,
    "src/app/workDeskStore": `
      export const workDeskStore = { savePreset(){ return { status: "ok" }; } };
      export function clearAllWorkDeskData(){ return true; }
    `,
    "src/features/excel-merger/excelWorkerClient": `
      export async function inspectExcelFiles(){ return []; }
      export async function mergeExcelFiles(){ return { status: "ok", bytes: new Uint8Array(), fileName: "out.xlsx" }; }
    `,
    "src/features/excel-merger/ExcelMergerFileList.tsx": `export function ExcelFileList(){ return null; }`,
    "src/features/excel-merger/ExcelMergerSheetSelector.tsx": `export function ExcelSheetSelector(){ return null; }`,
    "src/features/excel-merger/ExcelMergerSettingsSection.tsx": `export function ExcelOutputSettingsSection(){ return null; }`,
    "src/features/excel-merger/ExcelMergerProtectSection.tsx": `export function ExcelOutputProtectSection(){ return null; }`,
    "src/features/excel-merger/ExcelMergerResultSection.tsx": `export function ExcelResultSection(){ return null; }`,
    "src/features/excel-merger/xlsPreserve": `
      export async function requiresLegacySpreadsheetConversion(){ return false; }
      export function xlsPreserveError(){ return "error"; }
    `,
    "src/features/office-editor/officeAssetLoader": `export async function prepareOfficeAssets(){ return ""; }`,
    "src/features/office-editor/officeRuntime": `export async function launchOfficeRuntime(){ throw new Error("unused"); }`,
  });
  for (const [route, expected] of [
    ["/ko/tools/excel-merger", "ready"],
    ["/ko/tools/excel-merger/xls-preserve", "unavailable"],
  ] as const) {
    const page = await mountReact(
      React.createElement(MemoryRouter, { initialEntries: [route] },
        React.createElement(ActiveLanguageContext.Provider, { value: "ko" }, React.createElement(ExcelMergerPage)),
      ),
      { url: `https://worklazy.test${route}` },
    );
    try {
      const root = page.document.querySelector('[data-tool-page="excel-merger"]');
      assert.ok(root, `${route}: excel merger renders`);
      assert.equal(root.getAttribute("data-ad-content-ready"), expected === "ready" ? "true" : null, `${route}: content-ready`);
      assert.equal(root.getAttribute("data-ad-unavailable"), expected === "unavailable" ? "true" : null, `${route}: unavailable`);
      const content = readAdContent(page.document.body);
      assert.equal(content.contentReady, true);
      assert.equal(content.terminalIneligible, expected === "unavailable");
      assert.equal(content.adEligible, expected === "ready");
    } finally {
      await page.unmount();
    }
  }
});

test("document comparison result pages render as ad-unavailable for both expired and active pairs", async () => {
  const { DocumentCompareResultPage, ActiveLanguageContext } = await loadTestBundle(`
    export { DocumentCompareResultPage } from "./src/features/word-compare/WordCompareResultPage";
    export { ActiveLanguageContext } from "./src/i18n/routing";
  `, {
    "react-i18next": i18nStub,
    "src/i18n/config": `
      export function isLanguageReady(){ return true; }
      export async function ensureLanguageLoaded(){}
      export default { resolvedLanguage: "ko", language: "ko", changeLanguage: async () => {} };
    `,
    "src/components/ToolGuideWrapper": `export function ToolGuideWrapper(){ return null; }`,
    "src/components/ToolGuideLink": `export function ToolGuideLink(){ return null; }`,
    "src/components/PostActionRetentionBar": `export function PostActionRetentionBar(){ return null; }`,
    "src/components/PrivacyBanner": `export function PrivacyBanner(){ return null; }`,
    "src/components/FileShareButton": `export function FileShareButton(){ return null; }`,
    "src/components/ui": `
      import * as React from "react";
      export function PageHeader(){ return null; }
      export function SegmentedControl(){ return null; }
      export function SectionCard({ children }) { return React.createElement("div", null, children); }
    `,
    "src/components/ui/button": `
      import * as React from "react";
      export function Button({ render, children, ...props }) {
        if (render) return React.cloneElement(render, props, children);
        return React.createElement("button", props, children);
      }
    `,
    "src/components/ui/card": `
      import * as React from "react";
      export function Card({ as: Tag = "div", children, ...props }) { return React.createElement(Tag, props, children); }
    `,
    "src/features/document-compare/DocumentFieldNotes": `export function DocumentFieldNotes(){ return null; }`,
    "src/features/document-compare/documentChangeTargets": `export function collectDocumentChangeTargets(){ return []; }`,
    "src/features/document-compare/documentFormat": `export function familyByExtension(){ return null; } export async function getDocumentPairFamilies(){ return { beforeFamily: null, afterFamily: null }; } export async function isWordDocumentFile(){ return false; }`,
    "src/features/document-compare/filePairs": `export function documentFileKey(file){ return file.name; }`,
    "src/features/document-compare/pageView/changeTargets": `export function buildPageOverlayTargets(){ return []; }`,
    "src/features/document-compare/pageView/usePageViewSession": `export function usePageViewSession(){ return {}; }`,
    "src/features/word-compare/ChangeList": `export function ChangeList(){ return null; }`,
    "src/features/word-compare/useChangeNavigation": `
      export function useChangeNavigation(){ return { currentIndex: -1, activeTarget: undefined, goTo() {}, goPrev() {}, goNext() {} }; }
    `,
    "src/features/word-compare/WordCompareResultControls": `
      export function ExcelTableSheetScopeSelect(){ return null; }
      export function WideTableLayoutSelect(){ return null; }
      export function ComparisonSummary(){ return null; }
      export function DiffLegend(){ return null; }
      export function ContentToggle(){ return null; }
      export function ZoomControls(){ return null; }
    `,
    "src/features/word-compare/WordCompareDocumentView": `
      export function DocumentPageComparison(){ return null; }
      export function OriginalPageComparison(){ return null; }
    `,
    "src/features/word-compare/wordCompareResultHelpers": `export function buildDocumentRows(){ return []; }`,
  });
  const pair = {
    pairNumber: 1,
    result: {
      beforeName: "before.docx",
      afterName: "after.docx",
      tables: [],
      views: { document: [], headerFooter: [], note: [] },
      warnings: [],
      changes: [],
    },
  };
  for (const [name, results, expectedMarker] of [
    ["expired", [], "document-expired-result"],
    ["active", [pair], "document-result-view"],
  ] as const) {
    const page = await mountReact(
      React.createElement(MemoryRouter, { initialEntries: ["/ko/tools/document-compare/results/1"] },
        React.createElement(ActiveLanguageContext.Provider, { value: "ko" },
          React.createElement(DocumentCompareResultPage, {
            results: results as never[],
            basePath: "/tools/document-compare",
            toolLabel: "Word",
            eyebrow: "Word",
            accentClass: "",
            pairNumberOverride: 1,
          }),
        ),
      ),
      { url: "https://worklazy.test/ko/tools/document-compare/results/1" },
    );
    try {
      const root = page.document.querySelector('[data-tool-page="document-compare-result"]');
      assert.ok(root, `${name}: result page renders`);
      assert.equal(root.getAttribute("data-ad-unavailable"), "true", `${name}: unavailable marker`);
      assert.equal(root.getAttribute("data-ad-content-ready"), null, `${name}: no content-ready marker`);
      assert.ok(page.document.querySelector(`[data-testid="${expectedMarker}"]`), `${name}: expected state marker`);
      assert.deepEqual(readAdContent(page.document.body), { contentReady: true, terminalIneligible: true, adEligible: false }, `${name}: readAdContent`);
    } finally {
      await page.unmount();
    }
  }
});

test("the office workspace page always renders as ad-unavailable", async () => {
  const { OfficeEditorAppPage, ActiveLanguageContext } = await loadTestBundle(`
    export { OfficeEditorAppPage } from "./src/features/office-editor/OfficeEditorAppPage";
    export { ActiveLanguageContext } from "./src/i18n/routing";
  `, {
    "react-i18next": i18nStub,
    "src/i18n/config": `
      export function isLanguageReady(){ return true; }
      export async function ensureLanguageLoaded(){}
      export default { resolvedLanguage: "ko", language: "ko", changeLanguage: async () => {} };
    `,
    "src/app/persistentHandoff": `
      export class PersistentHandoffError extends Error { constructor(code){ super(code); this.code = code; } }
      export async function purgeExpired(){}
    `,
    "src/components/AppShell": `export function useFocusMode(){ return () => {}; }`,
    "src/components/OperationProgress": `export function OperationProgress(){ return null; }`,
    "src/components/ToolGuideWrapper": `export function ToolGuideWrapper(){ return null; }`,
    "src/components/ui": `
      import * as React from "react";
      export function FileDropZone(){ return null; }
      export function FileList(){ return null; }
    `,
    "src/components/UtilitySurface": `export function UtilityNotice(){ return null; }`,
    "src/features/office-editor/officeAssetLoader": `export async function prepareOfficeAssets(){ return ""; }`,
    "src/features/office-editor/officeAssets": `export const OFFICE_EDITOR_FONT_ASSETS = [];`,
    "src/features/office-editor/OfficeEditorCopy.tsx": `
      export function editorError(reason){ return String(reason); }
      export function officeDropzoneHint(){ return "drop"; }
    `,
    "src/features/office-editor/OfficeEditorToolbar.tsx": `export function OfficeEditorToolbar(){ return null; }`,
    "src/features/office-editor/officeRuntime": `export async function launchOfficeRuntime(){ throw new Error("unused"); }`,
    "src/features/office-editor/pendingOfficeFile": `export async function takePendingOfficeFile(){ return undefined; }`,
  });
  const page = await mountReact(
    React.createElement(MemoryRouter, { initialEntries: ["/ko/tools/office-editor/app"] },
      React.createElement(ActiveLanguageContext.Provider, { value: "ko" }, React.createElement(OfficeEditorAppPage)),
    ),
    { url: "https://worklazy.test/ko/tools/office-editor/app" },
  );
  try {
    const root = page.document.querySelector('[data-tool-page="office-editor-app"]');
    assert.ok(root, "office workspace renders");
    assert.equal(root.getAttribute("data-ad-unavailable"), "true");
    assert.equal(root.getAttribute("data-ad-content-ready"), null);
    assert.deepEqual(readAdContent(page.document.body), { contentReady: true, terminalIneligible: true, adEligible: false });
  } finally {
    await page.unmount();
  }
});

test("the office introduction opens the workspace through user actions", async () => {
  const calls: Array<{ kind: string; value: unknown }> = [];
  (globalThis as Record<string, unknown>).__wlOfficeCalls = calls;
  const { OfficeEditorPage, ActiveLanguageContext } = await loadTestBundle(`
    export { OfficeEditorPage } from "./src/features/office-editor/OfficeEditorPage";
    export { ActiveLanguageContext } from "./src/i18n/routing";
  `, {
    "react-i18next": i18nStub,
    "src/i18n/config": `
      export function isLanguageReady(){ return true; }
      export async function ensureLanguageLoaded(){}
      export default { resolvedLanguage: "ko", language: "ko", changeLanguage: async () => {} };
    `,
    "src/components/ToolIntro": `export function ToolIntro(){ return null; }`,
    "src/components/PrivacyBanner": `export function PrivacyBanner(){ return null; }`,
    "src/components/ToolGuideWrapper": `export function ToolGuideWrapper(){ return null; }`,
    "src/components/ui": `
      import * as React from "react";
      export function PageHeader(){ return null; }
      export function FileDropZone(){ return null; }
      export function formatBytes(bytes){ return bytes + "B"; }
      export function SectionCard({ children }){ return React.createElement("div", null, children); }
    `,
    "src/components/ui/button": `
      import * as React from "react";
      export function Button({ render, children, ...props }) {
        const rest = { ...props };
        if (typeof rest.onClick === "function") rest.onClick = rest.onClick;
        if (render) return React.cloneElement(render, rest, children);
        return React.createElement("button", rest, children);
      }
    `,
    "src/components/ui/card": `
      import * as React from "react";
      export function Card({ children, ...props }) { return React.createElement("div", props, children); }
    `,
    "src/features/office-editor/blankOfficeDocument": `
      export async function createBlankOfficeDocument(format, language) {
        globalThis.__wlOfficeCalls.push({ kind: "blank", value: { format, language } });
        return new File(["blank"], "blank.docx");
      }
    `,
    "src/features/office-editor/openInOfficeEditor": `
      export const OFFICE_EXTENSIONS = new Set(["docx", "doc", "odt", "xlsx", "xls", "ods", "pptx", "ppt", "odp"]);
      export async function openInOfficeEditor(file, appDocumentPath) {
        globalThis.__wlOfficeCalls.push({ kind: "open", value: { name: file.name, appDocumentPath } });
      }
    `,
    "src/app/persistentHandoff": `
      export class PersistentHandoffError extends Error { constructor(code){ super(code); this.code = code; } }
    `,
    "src/features/office-editor/officeAssets": `export const OFFICE_DOWNLOAD_BYTES = 1024;`,
  });

  const page = await mountReact(
    React.createElement(MemoryRouter, { initialEntries: ["/ko/tools/office-editor"] },
      React.createElement(ActiveLanguageContext.Provider, { value: "ko" }, React.createElement(OfficeEditorPage)),
    ),
    { url: "https://worklazy.test/ko/tools/office-editor" },
  );
  try {
    const { document } = page;
    assert.equal(calls.length, 0, "rendering the introduction does not start a handoff or redirect");
    assert.equal(page.window.location.pathname, "/ko/tools/office-editor");
    assert.ok(document.querySelector('[data-tool-page="office-editor"][data-ad-content-ready="true"]'), "introduction page is ad-ready");
    const link = document.querySelector('a[href="/ko/tools/office-editor/app/"]');
    assert.ok(link, "workspace link is an anchor to the localized app path");
    const newDocument = document.querySelector<HTMLButtonElement>('[data-testid="office-new-docx"]');
    assert.ok(newDocument, "user action button renders");
    await React.act(async () => {
      newDocument.click();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    assert.deepEqual(calls[0], { kind: "blank", value: { format: "docx", language: "ko" } });
    assert.deepEqual(calls[1], { kind: "open", value: { name: "blank.docx", appDocumentPath: "/ko/tools/office-editor/app/" } });
    assert.equal(page.window.location.pathname, "/ko/tools/office-editor");
  } finally {
    await page.unmount();
    delete (globalThis as Record<string, unknown>).__wlOfficeCalls;
  }
});
