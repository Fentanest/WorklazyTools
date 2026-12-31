import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import * as React from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";

import * as toolStateModule from "../../src/app/toolState.ts";
const { clearUnsavedWork, setUnsavedWork } = toolStateModule;

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);

let cachedAppShell: React.ComponentType | null = null;

async function loadAppShell(): Promise<React.ComponentType> {
  if (cachedAppShell) return cachedAppShell;
  (globalThis as unknown as Record<string, unknown>).__wlRaceToolState = toolStateModule;

  const stubs: Record<string, string> = {
    "react-i18next": 'export const useTranslation = () => ({ t: (key) => String(key) });',
    "../app/toolState": `export const getUnsavedWorkKind = (...a) => globalThis.__wlRaceToolState.getUnsavedWorkKind(...a);
      export const getUnsavedWorkMessageKey = (...a) => globalThis.__wlRaceToolState.getUnsavedWorkMessageKey(...a);
      export const hasUnsavedWork = (...a) => globalThis.__wlRaceToolState.hasUnsavedWork(...a);
      export const isGuardedTarget = (...a) => globalThis.__wlRaceToolState.isGuardedTarget(...a);
      export const restoreLastOneShotSafeTarget = (...a) => globalThis.__wlRaceToolState.restoreLastOneShotSafeTarget(...a);
      export const subscribeUnsavedWork = (...a) => globalThis.__wlRaceToolState.subscribeUnsavedWork(...a);`,
    "../app/routePreload": "export const preloadReceiver = async () => {};",
    "../i18n/routing": 'export const useAppLanguage = () => "ko";',
    "../i18n/useToolCatalog": 'export const useToolCatalog = () => ({ toolCategories: [], tools: [] });',
    "../hooks/useWorklazyTheme":
      'export const useWorklazyTheme = () => ({ isDark: false, accent: "coral", toggleColorScheme() {}, toggleAccentFamily() {} });',
    "../app/adEligibility": `export const subscribeAdEligibility = () => () => {};
      export const isAdIneligible = () => false;
      export const readAdContent = () => ({ contentReady: true, terminalIneligible: false, adEligible: true });
      export const hasAdScriptPresent = () => false;`,
    "./RouteSeo": "export const RouteSeo = () => null;",
    "./FileDropProvider": "export const FileDropProvider = ({ children }) => children;",
    "./AppShellNavigation": `import * as React from "react";
      export const primaryNavigation = [];
      export const AppShellSidebarBody = () => React.createElement("div");
      export const AppShellFooter = () => React.createElement("footer");
      export const AppShellMobileSheetBody = () => React.createElement("div");`,
    "./AppShellTopBar": "export const TopBar = () => null;",
    "./UnsavedWorkDialog": "export const UnsavedWorkDialog = () => null;",
    "./WorkDeskDrawer": "export const WorkDeskDrawer = () => null;",
    "./RoutineStepperBar": "export const RoutineStepperBar = () => null;",
    "./CoupangBanner": "export const CoupangBanner = () => null;",
    "./AppInstallControl": "export const AppInstallControl = () => null;",
    "./LanguageSwitcher": "export const LanguageSwitcher = () => null;",
    "./BrandWordmark": "export const BrandWordmark = () => null;",
    "./HandoffRecoveryHost": "export const HandoffRecoveryHost = () => null;",
    "./RouteErrorBoundary": "export const RouteErrorBoundary = ({ children }) => children;",
    "../features/document-redactor/DocumentRedactorFallback": "export const DocumentRedactorFallback = () => null;",
  };

  const result = await build({
    entryPoints: [path.join(repositoryRoot, "src/components/AppShell.tsx")],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "node",
    jsx: "automatic",
    packages: "external",
    alias: { "@": path.join(repositoryRoot, "src") },
    define: {
      "import.meta.env.BASE_URL": '"/"',
      "import.meta.env.PROD": "false",
      "import.meta.env.DEV": "true",
      "import.meta.env.MODE": '"test"',
      "import.meta.env.VITE_SITE_URL": '"https://worklazy.net/"',
    },
    plugins: [
      {
        name: "unsaved-guard-shell-stubs",
        setup(builder) {
          builder.onResolve({ filter: /\?(?:url|worker&url)$/ }, () => ({
            path: "asset-url",
            namespace: "shell-url",
          }));
          builder.onLoad({ filter: /.*/, namespace: "shell-url" }, () => ({
            contents: 'export default "/asset";',
            loader: "js",
          }));
          builder.onResolve({ filter: /.*/ }, (args) => {
            if (!args.importer.endsWith("/AppShell.tsx")) return null;
            if (/^\.\/[A-Za-z]+Loader$/.test(args.path)) {
              return { path: args.path, namespace: "shell-loader-stub" };
            }
            if (Object.prototype.hasOwnProperty.call(stubs, args.path)) {
              return { path: args.path, namespace: "shell-stub" };
            }
            return null;
          });
          builder.onLoad({ filter: /.*/, namespace: "shell-loader-stub" }, (args) => {
            const exportName = args.path.slice(2);
            return { contents: `export const ${exportName} = () => null;`, loader: "js", resolveDir: repositoryRoot };
          });
          builder.onLoad({ filter: /.*/, namespace: "shell-stub" }, (args) => ({
            contents: stubs[args.path],
            loader: "js",
            resolveDir: repositoryRoot,
          }));
        },
      },
    ],
    logLevel: "silent",
  });

  const mod = { exports: {} as { AppShell: React.ComponentType } };
  new Function("require", "module", "exports", result.outputFiles[0].text)(require, mod, mod.exports);
  cachedAppShell = mod.exports.AppShell;
  return cachedAppShell;
}

async function mountHistoryHarness() {
  const AppShell = await loadAppShell();
  clearUnsavedWork("office-editor");

  const introPath = "/ko/tools/office-editor/";
  const editorPath = "/ko/tools/office-editor/app/";
  const dom = new JSDOM(
    '<!doctype html><html lang="ko"><head></head><body><div id="root"></div></body></html>',
    { url: `https://example.test${introPath}`, pretendToBeVisual: true },
  );

  const dialogPrototype = (dom.window as unknown as { HTMLDialogElement: { prototype: Record<string, unknown> } })
    .HTMLDialogElement.prototype;
  dialogPrototype.showModal = function (this: { open: boolean }) {
    this.open = true;
  };
  dialogPrototype.close = function (this: { open: boolean }) {
    this.open = false;
  };
  (dom.window as unknown as Record<string, unknown>).matchMedia = () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  });
  (dom.window as unknown as Record<string, unknown>).scrollTo = () => {};

  dom.window.history.pushState({ idx: 1 }, "", editorPath);

  let pushCalls = 0;
  let backCalls = 0;
  let popstateCount = 0;
  const origPushState = dom.window.history.pushState.bind(dom.window.history);
  const origBack = dom.window.history.back.bind(dom.window.history);
  dom.window.history.pushState = (data: unknown, unused: string, url?: string | URL | null) => {
    pushCalls += 1;
    origPushState(data, unused, url);
  };
  dom.window.history.back = () => {
    backCalls += 1;
    origBack();
  };
  dom.window.addEventListener("popstate", () => {
    popstateCount += 1;
  });

  const globalKeys = [
    "window",
    "document",
    "navigator",
    "history",
    "location",
    "IS_REACT_ACT_ENVIRONMENT",
    "Element",
    "HTMLElement",
    "HTMLDialogElement",
    "MutationObserver",
    "Event",
    "CustomEvent",
    "PopStateEvent",
    "KeyboardEvent",
    "requestAnimationFrame",
  ];
  const saved = new Map(globalKeys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));

  Object.defineProperty(globalThis, "window", { configurable: true, value: dom.window });
  Object.defineProperty(globalThis, "document", { configurable: true, value: dom.window.document });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: dom.window.navigator });
  Object.defineProperty(globalThis, "history", { configurable: true, value: dom.window.history });
  Object.defineProperty(globalThis, "location", { configurable: true, value: dom.window.location });
  Object.defineProperty(globalThis, "Element", { configurable: true, value: dom.window.Element });
  Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: dom.window.HTMLElement });
  Object.defineProperty(globalThis, "HTMLDialogElement", { configurable: true, value: dom.window.HTMLDialogElement });
  Object.defineProperty(globalThis, "MutationObserver", { configurable: true, value: dom.window.MutationObserver });
  Object.defineProperty(globalThis, "Event", { configurable: true, value: dom.window.Event });
  Object.defineProperty(globalThis, "CustomEvent", { configurable: true, value: dom.window.CustomEvent });
  Object.defineProperty(globalThis, "PopStateEvent", { configurable: true, value: dom.window.PopStateEvent });
  Object.defineProperty(globalThis, "KeyboardEvent", { configurable: true, value: dom.window.KeyboardEvent });
  Object.defineProperty(globalThis, "requestAnimationFrame", {
    configurable: true,
    value: dom.window.requestAnimationFrame.bind(dom.window),
  });
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

  const root = createRoot(dom.window.document.getElementById("root")!);
  await React.act(async () => {
    root.render(React.createElement(BrowserRouter, null, React.createElement(AppShell)));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });

  return {
    introPath,
    editorPath,
    window: dom.window,
    counts: () => ({ pushCalls, backCalls, popstateCount }),
    async waitForPopState() {
      await React.act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 35));
      });
    },
    async close() {
      await React.act(async () => {
        clearUnsavedWork("office-editor");
        root.unmount();
      });
      dom.window.close();
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}

test("AppShell re-pushes unsaved history guard after in-flight save popstate and does not leave editor on second save", async () => {
  const harness = await mountHistoryHarness();
  try {
    assert.equal(harness.window.location.pathname, harness.editorPath);
    assert.equal(Boolean(harness.window.history.state?.worklazyUnsavedGuard), false);

    React.act(() => {
      setUnsavedWork("office-editor", {
        hasWork: true,
        kind: "edits",
        scopePath: "/tools/office-editor/app",
      });
    });
    assert.equal(harness.counts().pushCalls, 1);
    assert.equal(harness.window.history.state?.worklazyUnsavedGuard, true);
    assert.equal(harness.window.location.pathname, harness.editorPath);

    React.act(() => {
      setUnsavedWork("office-editor", {
        hasWork: false,
        kind: "edits",
        scopePath: "/tools/office-editor/app",
      });
    });
    assert.equal(harness.counts().backCalls, 1);
    assert.equal(harness.counts().popstateCount, 0, "popstate must still be pending synchronously after history.back()");
    assert.equal(harness.window.history.state?.worklazyUnsavedGuard, true);

    React.act(() => {
      setUnsavedWork("office-editor", {
        hasWork: true,
        kind: "edits",
        scopePath: "/tools/office-editor/app",
      });
    });
    assert.equal(
      harness.counts().pushCalls,
      1,
      "must defer pushing a new guard entry while previous guard removal popstate is in flight",
    );

    await harness.waitForPopState();
    assert.equal(harness.counts().popstateCount, 1);
    assert.equal(harness.counts().pushCalls, 2, "fresh guard entry must be pushed immediately after popstate settles");
    assert.equal(harness.window.history.state?.worklazyUnsavedGuard, true);
    assert.equal(harness.window.location.pathname, harness.editorPath);

    React.act(() => {
      setUnsavedWork("office-editor", {
        hasWork: false,
        kind: "edits",
        scopePath: "/tools/office-editor/app",
      });
    });
    assert.equal(harness.counts().backCalls, 2);
    await harness.waitForPopState();
    assert.equal(harness.counts().popstateCount, 2);
    assert.equal(Boolean(harness.window.history.state?.worklazyUnsavedGuard), false);
    assert.equal(
      harness.window.location.pathname,
      harness.editorPath,
      "second save must remain on the editor page and never drop back to the previous page",
    );
  } finally {
    await harness.close();
  }
});

test("AppShell skips history.back() on guard release when top history entry lacks worklazyUnsavedGuard", async () => {
  const harness = await mountHistoryHarness();
  try {
    React.act(() => {
      setUnsavedWork("office-editor", {
        hasWork: true,
        kind: "edits",
        scopePath: "/tools/office-editor/app",
      });
    });
    assert.equal(harness.window.history.state?.worklazyUnsavedGuard, true);
    assert.equal(harness.counts().backCalls, 0);

    harness.window.history.replaceState({ idx: 1 }, "", harness.window.location.href);
    assert.equal(Boolean(harness.window.history.state?.worklazyUnsavedGuard), false);

    React.act(() => {
      setUnsavedWork("office-editor", {
        hasWork: false,
        kind: "edits",
        scopePath: "/tools/office-editor/app",
      });
    });
    await harness.waitForPopState();

    assert.equal(
      harness.counts().backCalls,
      0,
      "must not call history.back() when current history state is not an unsaved guard entry",
    );
    assert.equal(harness.window.location.pathname, harness.editorPath);
  } finally {
    await harness.close();
  }
});
