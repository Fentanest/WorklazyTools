import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import * as React from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (relativePath: string) => fs.readFileSync(path.join(repositoryRoot, relativePath), "utf8");
const appShellSource = read("src/components/AppShell.tsx");

const probes = {
  routeSeo: 0,
  analyticsReady: undefined as boolean | undefined,
  adReady: undefined as boolean | undefined,
  terminalIneligible: undefined as boolean | undefined,
  outlet: 0,
};

async function mountAppShell(pathname = "/ko/tools/image-studio") {
  fs.mkdirSync(path.join(repositoryRoot, "node_modules/.cache"), { recursive: true });
  const directory = fs.mkdtempSync(path.join(repositoryRoot, "node_modules/.cache/worklazy-app-shell-"));
  const outfile = path.join(directory, "app-shell.mjs");
  const stubs: Record<string, string> = {
    "shell:react-router-dom": `import * as React from "react";
      export const useLocation = () => ({ pathname: ${JSON.stringify(pathname)}, search: "", hash: "", key: "render-test", state: null });
      export const useNavigate = () => () => {};
      export const Outlet = () => { globalThis.__appShellProbes.outlet += 1; return React.createElement("article", { "data-testid": "shell-outlet" }); };
      export const NavLink = ({ to, className, children, end, ...props }) => React.createElement("a", { href: to, className: typeof className === "function" ? className({ isActive: false }) : className, ...props }, children);`,
    "shell:react-i18next": 'export const useTranslation = () => ({ t: key => key });',
    "shell:../i18n/routing": 'export const useAppLanguage = () => "ko";',
    "shell:../i18n/useToolCatalog": 'export const useToolCatalog = () => ({ toolCategories: [], tools: [] });',
    "shell:../hooks/useWorklazyTheme": 'export const useWorklazyTheme = () => ({ isDark: false, accent: "coral", toggleColorScheme() {}, toggleAccentFamily() {} });',
    "shell:../app/adEligibility": `export const subscribeAdEligibility = () => () => {};
      export const isAdIneligible = () => false;
      export const readAdContent = () => ({ contentReady: true, terminalIneligible: false, adEligible: true });
      export const hasAdScriptPresent = () => false;`,
    "shell:./RouteSeo": 'export const RouteSeo = () => { globalThis.__appShellProbes.routeSeo += 1; return null; };',
    "shell:./AnalyticsLoader": 'export const AnalyticsLoader = ({ ready }) => { globalThis.__appShellProbes.analyticsReady = ready; return null; };',
    "shell:./AdSenseLoader": 'export const AdSenseLoader = ({ ready, terminalIneligible }) => { globalThis.__appShellProbes.adReady = ready; globalThis.__appShellProbes.terminalIneligible = terminalIneligible; return null; };',
    "shell:./FileDropProvider": 'export const FileDropProvider = ({ children }) => children;',
    "shell:./AppShellNavigation": `import * as React from "react";
      export const primaryNavigation = [
        { to: "/", labelKey: "navigation.home", end: true, icon: () => null },
        { to: "/tools/image-studio", labelKey: "navigation.imageEditor", icon: () => null },
      ];
      export const AppShellSidebarBody = ({ language }) => React.createElement("div", { "data-testid": "sidebar-body", "data-language": language });
      export const AppShellFooter = ({ language }) => React.createElement("footer", { "data-testid": "shell-footer", "data-language": language });
      export const AppShellMobileSheetBody = ({ language }) => React.createElement("div", { "data-testid": "sheet-body", "data-language": language },
        React.createElement("a", { className: "sheet-tool-item", href: "/ko/tools/image-studio" }, "이미지 편집"));`,
    "shell:./AppShellTopBar": 'export const TopBar = () => null;',
    "shell:./UnsavedWorkDialog": 'export const UnsavedWorkDialog = () => null;',
    "shell:./WorkDeskDrawer": 'export const WorkDeskDrawer = () => null;',
    "shell:./RoutineStepperBar": 'export const RoutineStepperBar = () => null;',
    "shell:./CoupangBanner": 'export const CoupangBanner = () => null;',
    "shell:./AppInstallControl": 'export const AppInstallControl = () => null;',
    "shell:./LanguageSwitcher": 'export const LanguageSwitcher = () => null;',
    "shell:./BrandWordmark": 'export const BrandWordmark = () => null;',
    "shell:./HandoffRecoveryHost": 'export const HandoffRecoveryHost = () => null;',
    "shell:./RouteErrorBoundary": 'export const RouteErrorBoundary = ({ children }) => children;',
    "shell:../features/document-redactor/DocumentRedactorFallback": 'export const DocumentRedactorFallback = () => null;',
  };
  (globalThis as any).__appShellProbes = probes;
  let dom: JSDOM | undefined;
  let reactRoot: ReturnType<typeof createRoot> | undefined;
  let saved: Map<string, PropertyDescriptor | undefined> | undefined;
  try {
    await build({
      entryPoints: [path.join(repositoryRoot, "src/components/AppShell.tsx")],
      outfile,
      bundle: true,
      format: "esm",
      platform: "node",
      jsx: "automatic",
      alias: { "@": path.join(repositoryRoot, "src") },
      external: ["react", "react-dom", "react/jsx-runtime", "lucide-react", "clsx", "tailwind-merge", "class-variance-authority"],
      define: { "import.meta.env.BASE_URL": '"/"', "import.meta.env.PROD": "true", "import.meta.env.VITE_SITE_URL": '"https://worklazy.net/"' },
      plugins: [{
        name: "app-shell-stubs",
        setup(b) {
          b.onResolve({ filter: /\?(?:url|worker&url)$/ }, () => ({ path: "asset-url", namespace: "shell-url" }));
          b.onLoad({ filter: /.*/, namespace: "shell-url" }, () => ({ contents: 'export default "/asset";', loader: "js" }));
          b.onResolve({ filter: /.*/ }, args => args.importer.endsWith("/AppShell.tsx") && stubs[`shell:${args.path}`]
            ? { path: `shell:${args.path}`, namespace: "shell-stub" }
            : null);
          b.onLoad({ filter: /.*/, namespace: "shell-stub" }, args => ({ contents: stubs[args.path], loader: "js" }));
        },
      }],
      logLevel: "silent",
    });
    const { AppShell } = await import(pathToFileURL(outfile).href);
    dom = new JSDOM('<!doctype html><html lang="ko"><head></head><body><div id="root"></div></body></html>', { url: `https://example.test${pathname}`, pretendToBeVisual: true });
    const dialogPrototype = (dom.window as any).HTMLDialogElement.prototype;
    dialogPrototype.showModal = function () { this.open = true; };
    dialogPrototype.close = function () { this.open = false; };
    (dom.window as any).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    (dom.window as any).scrollTo = () => {};
    saved = new Map(["window", "document", "navigator", "IS_REACT_ACT_ENVIRONMENT", "Element", "HTMLElement", "HTMLDialogElement", "MutationObserver", "Event", "KeyboardEvent", "requestAnimationFrame"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    Object.defineProperty(globalThis, "window", { configurable: true, value: dom.window });
    Object.defineProperty(globalThis, "document", { configurable: true, value: dom.window.document });
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: dom.window.navigator });
    Object.defineProperty(globalThis, "Element", { configurable: true, value: dom.window.Element });
    Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: dom.window.HTMLElement });
    Object.defineProperty(globalThis, "HTMLDialogElement", { configurable: true, value: dom.window.HTMLDialogElement });
    Object.defineProperty(globalThis, "MutationObserver", { configurable: true, value: dom.window.MutationObserver });
    Object.defineProperty(globalThis, "Event", { configurable: true, value: dom.window.Event });
    Object.defineProperty(globalThis, "KeyboardEvent", { configurable: true, value: dom.window.KeyboardEvent });
    Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: dom.window.requestAnimationFrame.bind(dom.window) });
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
    reactRoot = createRoot(dom.window.document.getElementById("root")!);
    await React.act(async () => reactRoot!.render(React.createElement(AppShell)));
    return {
      document: dom.window.document,
      async close() {
        await React.act(async () => reactRoot!.unmount());
        dom!.window.close();
        delete (globalThis as any).__appShellProbes;
        for (const [key, descriptor] of saved!) {
          if (descriptor) Object.defineProperty(globalThis, key, descriptor);
          else Reflect.deleteProperty(globalThis, key);
        }
        fs.rmSync(directory, { recursive: true, force: true });
      },
    };
  } catch (error) {
    if (reactRoot) { try { await React.act(async () => reactRoot!.unmount()); } catch {} }
    dom?.window.close();
    delete (globalThis as any).__appShellProbes;
    if (saved) for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    fs.rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

test("AppShell mounts SEO, analytics, ad isolation and navigation with real readiness", async () => {
  const shell = await mountAppShell();
  try {
    assert.ok(probes.routeSeo > 0);
    assert.ok(probes.outlet > 0);
    assert.equal(probes.analyticsReady, true);
    assert.equal(probes.adReady, true);
    assert.equal(probes.terminalIneligible, false);
    assert.ok(shell.document.querySelector('a.wl-skip-link[href="#main-content"]'));
    assert.ok(shell.document.querySelector('aside.sidebar.glass-panel'));
    assert.ok(shell.document.querySelector('main#main-content'));
    const bottomTabs = shell.document.querySelector('nav.bottom-tabs.glass-bar');
    assert.ok(bottomTabs);
    assert.equal(bottomTabs!.querySelectorAll("a").length, 2);
    assert.equal(shell.document.querySelector('[data-testid="shell-outlet"]')?.parentElement?.id, "main-content");

    assert.doesNotMatch(appShellSource, /VideoIsolationBoundary|videoParentAssetUrl|videoStudioActive/);
    assert.doesNotMatch(appShellSource, /isAdFreePath|adFree/);
    assert.doesNotMatch(appShellSource, /PrivacyConsentBanner|resetPrivacyConsent|consentSettings/);
    const globalStyles = read("src/styles/global.css");
    assert.match(globalStyles, /:root\[data-theme\] \.bottom-tabs\.glass-bar\s*\{[^}]*background: var\(--bg-solid\);[^}]*backdrop-filter: none;[^}]*-webkit-backdrop-filter: none;/);
  } finally {
    await shell.close();
  }
});

test("AppShell delegates the mobile modal and focus trap to the self-implemented sheet", async () => {
  const sheetSource = read("src/components/ui/sheet.tsx");
  assert.ok(!sheetSource.includes("@base-ui/react"), "sheet must not depend on Base UI");
  assert.doesNotMatch(appShellSource, /document\.addEventListener\("keydown"|event\.key === "Tab"/);
  const shell = await mountAppShell();
  try {
    const trigger = shell.document.getElementById("mobile-navigation-trigger");
    assert.ok(trigger, "mobile navigation trigger must render inside the shell");
    await React.act(async () => (trigger as HTMLButtonElement).click());
    const dialog = shell.document.querySelector("dialog[open]");
    assert.ok(dialog, "trigger must open the native dialog through Sheet");
    assert.ok(dialog!.matches('[data-slot="sheet-content"][data-side="bottom"]'));
    assert.ok(dialog!.querySelector('.sheet-backdrop.z-\\[80\\]'));
    assert.ok(dialog!.querySelector('.sheet-tool-item[href="/ko/tools/image-studio"]'));

    await React.act(async () => {
      dialog!.dispatchEvent(new shell.document.defaultView!.KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    });
    assert.ok(dialog!.contains(shell.document.activeElement), "Tab focus trap must stay inside the open sheet");

    const closeButton = dialog!.querySelector('[data-slot="sheet-close"]') as HTMLButtonElement;
    assert.ok(closeButton);
    await React.act(async () => closeButton.click());
    assert.equal(shell.document.querySelector("dialog[open]"), null, "SheetClose must close the dialog");
  } finally {
    await shell.close();
  }
});

test("repo-wide executable ad references stay inside the explicit runtime and verification allowlist", () => {
  const trackedAndNew = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  }).split("\0").filter(Boolean);
  const executableExtensions = new Set([".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx"]);
  const vendorPrefix = "public/vendor/"; // Generated third-party runtimes are owned by the pinned vendor scripts.
  const needles = [
    ["AdSense", "Loader"].join(""),
    ["data-worklazy", "-adsense"].join(""),
    ["pagead2.googlesyndication.com", "/pagead/js/adsbygoogle"].join(""),
  ];
  const matches = trackedAndNew
    .filter((relativePath) => executableExtensions.has(path.extname(relativePath)) && !relativePath.startsWith(vendorPrefix) && fs.existsSync(path.join(repositoryRoot, relativePath)))
    .filter((relativePath) => needles.some((needle) => read(relativePath).includes(needle)))
    .sort();
  const resultDropTest = read("tests/file-drop-result-smoke.mjs");
  assert.match(resultDropTest, /script\.type='application\/json'/);
  assert.doesNotMatch(resultDropTest, /script\.src\s*=/);
  const allowlist = [
    "scripts/validate-static-output.mjs",
    "src/components/AdSenseLoader.tsx",
    "src/components/AppShell.tsx",
    "src/pages/NotFoundPage.tsx",
    "tests/ad-eligibility-smoke.mjs",
    "tests/analytics-policy-smoke.mjs",
    "tests/direct-entry-core-smoke.mjs",
    "tests/excel-cleaner-smoke.mjs",
    "tests/excel-compare-smoke.mjs",
    "tests/file-drop-result-smoke.mjs",
    "tests/helpers/ad-stub.mjs",
    "tests/market-calendar-ads-smoke.mjs",
    "tests/market-calendar-held-smoke.mjs",
    "tests/office-editor-smoke.mjs",
    "tests/office-two-track-smoke.mjs",
    "tests/photocraft-smoke.mjs",
    "tests/product-banner/t5b.browser.test.ts",
    "tests/control-geometry-smoke.mjs",
    "tests/ui-migration-layout-smoke.mjs",
    "tests/unit/ad-eligibility-opt-in.test.ts",
    "tests/unit/app-shell.test.ts",
    "tests/unit/canonical-host-guard.test.ts",
    "tests/unit/local-qa-tracking.test.ts",
    "tests/utility-tools-smoke.mjs",
    "tests/xls-preserve-smoke.mjs",
  ].sort();
  assert.deepEqual(matches, allowlist);
});