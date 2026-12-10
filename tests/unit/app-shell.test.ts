import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (relativePath: string) => fs.readFileSync(path.join(repositoryRoot, relativePath), "utf8");
const appShellSource = read("src/components/AppShell.tsx");

test("AppShell keeps SEO, analytics, ad isolation, navigation, and redirect ownership", () => {
  assert.match(appShellSource, /<RouteSeo \/>[\s\S]*?<VideoIsolationBoundary[\s\S]*?<OfficeIsolationBoundary[\s\S]*?<ExcelPreserveIsolationBoundary[\s\S]*?<AnalyticsLoader ready=\{pageReady\} \/>[\s\S]*?<AdSenseLoader ready=\{adReady\} terminalIneligible=\{terminalAdState\} \/>/);
  assert.match(appShellSource, /documentReadiness\(location\.pathname/);
  assert.match(appShellSource, /readiness === "ready" && contentReadyIdentity === routeIdentity && routeMetadataSafe/);
  assert.doesNotMatch(appShellSource, /isAdFreePath|adFree/);
  assert.doesNotMatch(appShellSource, /PrivacyConsentBanner|resetPrivacyConsent|consentSettings/);
  assert.match(appShellSource, /readAdContent\(main\)/);
  assert.match(appShellSource, /attributeFilter: \["data-ad-content-ready", "data-ad-unavailable"\]/);
  assert.match(appShellSource, /adReady = pageReady && adEligibleIdentity === routeIdentity && !adIneligible/);
  assert.match(appShellSource, /terminalAdState = readiness === "unavailable" \|\| unavailableAdIdentity === routeIdentity/);
  assert.match(appShellSource, /isVideoDirectPath\(location\.pathname/);
  assert.match(appShellSource, /normalizedPath === "\/tools\/office-editor\/app"/);
  assert.match(appShellSource, /normalizedPath === "\/tools\/excel-merger\/xls-preserve"/);
  assert.match(appShellSource, /videoParentAssetUrl\(window\.location\.pathname/);
  assert.match(appShellSource, /function OfficeIsolationBoundary[\s\S]*?const target = new URL\(window\.location\.href\)[\s\S]*?target\.pathname = target\.pathname\.replace/);
  assert.match(appShellSource, /normalizedPath === "\/tools\/pdf-converter\/document-to-pdf"/);
  assert.match(appShellSource, /normalizedPath === "\/tools\/document-compare\/page-view"/);
  assert.match(appShellSource, /target\.pathname = withSiteBasePath\(localizedPath\(language, "\/tools\/excel-merger\/xls-preserve\/"\), import\.meta\.env\.BASE_URL\)/);
  assert.match(appShellSource, /<aside className="sidebar glass-panel"/);
  assert.match(appShellSource, /<nav className="bottom-tabs glass-bar" aria-label=/);
  const globalStyles = read("src/styles/global.css");
  // More specific than both light and dark glass rules; background stays opaque.
  assert.match(globalStyles, /:root\[data-theme\] \.bottom-tabs\.glass-bar\s*\{[^}]*background: var\(--bg-solid\);[^}]*backdrop-filter: none;[^}]*-webkit-backdrop-filter: none;/);
});

test("AppShell delegates the mobile modal and focus trap to the self-implemented sheet", () => {
  const sheetSource = read("src/components/ui/sheet.tsx");
  assert.match(sheetSource, /dialog\.showModal\(\)/);
  assert.match(sheetSource, /<SheetOverlay className=\{overlayClassName\} \/>/);
  assert.match(appShellSource, /<Sheet open=\{mobileMenuOpen\} onOpenChange=\{setMobileMenuOpen\}/);
  assert.match(appShellSource, /<SheetTrigger[\s\S]*?id="mobile-navigation-trigger"/);
  assert.match(appShellSource, /<SheetContent[\s\S]*?side="bottom"[\s\S]*?overlayClassName="sheet-backdrop z-\[80\]"/);
  assert.match(appShellSource, /<SheetClose[\s\S]*?navigation\.close/);
  assert.ok(!sheetSource.includes("@base-ui/react"), "sheet must not depend on Base UI");
  assert.doesNotMatch(appShellSource, /document\.addEventListener\("keydown"|event\.key === "Tab"/);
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
    "scripts/validate-static-output.mjs", // Owner: static isolation-page absence assertions.
    "src/components/AdSenseLoader.tsx", // Owner: the sole script creator.
    "src/components/AppShell.tsx", // Owner: the shared route-level render gate.
    "src/pages/NotFoundPage.tsx", // Owner: terminal 404 transition outside the language shell.
    "tests/ad-eligibility-smoke.mjs", // Owner: WU2 ad-eligibility smoke — exact-URL stub and fail-closed external blocking assertions.
    "tests/analytics-policy-smoke.mjs", // Owner: mocked provider lifecycle and page-view assertions; never sends live events.
    "tests/direct-entry-core-smoke.mjs", // Owner: unpublished video direct-entry and ad absence assertions.
    "tests/excel-cleaner-smoke.mjs", // Owner: standard-route presence assertion.
    "tests/excel-compare-smoke.mjs", // Owner: standard-route presence assertion.
    "tests/file-drop-result-smoke.mjs", // Owner: inert JSON ad marker for result-navigation/session regression; no provider request.
    "tests/helpers/ad-stub.mjs", // Owner: WU2 ad-eligibility smoke — exact-URL stub and fail-closed external blocking assertions.
    "tests/market-calendar-ads-smoke.mjs", // Owner: seven publication states; local provider stub and external-request firewall.
    "tests/market-calendar-held-smoke.mjs", // Owner: SDK-active held selection, residue removal and fixed public URL state; external-request firewall.
    "tests/new-tools-smoke.mjs", // Owner: video-isolation absence and request assertions.
    "tests/office-editor-smoke.mjs", // Owner: office-isolation absence assertion.
    "tests/product-banner/t5b.browser.test.ts", // Owner: banner generator mock-provider and exported tracking-absence assertions.
    "tests/control-geometry-smoke.mjs", // Owner: local QA control-geometry and tracking-absence assertions.
    "tests/ui-migration-layout-smoke.mjs", // Owner: local QA tracking-absence assertion.
    "tests/unit/app-shell.test.ts", // Owner: this explicit repository-wide allowlist audit.
    "tests/unit/local-qa-tracking.test.ts", // Owner: local QA build-gate source assertion.
    "tests/utility-tools-smoke.mjs", // Owner: video-isolation absence and standard-route restoration assertions.
    "tests/xls-preserve-smoke.mjs", // Owner: XLS-isolation absence assertion.
  ].sort();
  assert.deepEqual(matches, allowlist);
});
