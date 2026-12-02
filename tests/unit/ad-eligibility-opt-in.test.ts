import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { readAdContent } from "../../src/app/adEligibility.ts";

const source = (path: string) => readFileSync(new URL(`../../src/${path}`, import.meta.url), "utf8");

test("ads require a positive content declaration, with loading, pause and terminal markers taking precedence", () => {
  const read = (...markers: string[]) => readAdContent({
    querySelector: (selector: string) => selector.split(", ").some((item) => markers.includes(item)) ? {} as Element : null,
  });
  const ready = '[data-ad-content-ready="true"]';
  assert.deepEqual(read(), { contentReady: true, terminalIneligible: false, adEligible: false });
  assert.deepEqual(read(ready), { contentReady: true, terminalIneligible: false, adEligible: true });
  assert.deepEqual(read(ready, "[data-ad-unavailable]"), { contentReady: true, terminalIneligible: true, adEligible: false });
  assert.deepEqual(read(ready, "[data-ad-paused]"), { contentReady: true, terminalIneligible: false, adEligible: false });
  assert.deepEqual(read(ready, ".tool-route-loading"), { contentReady: false, terminalIneligible: false, adEligible: false });
  assert.equal(read(ready, "[data-route-error]").adEligible, false);
  assert.equal(read(ready, '[data-testid="document-expired-result"]').terminalIneligible, true);
});

test("aliases resolve outside the shell and unknown paths render the noindex 404", () => {
  const app = source("app/App.tsx");
  const aliases = app.slice(app.indexOf("const localizedAliasRoutes"), app.indexOf("const aliasMatches"));
  assert.equal([...aliases.matchAll(/<Route path="[^"]+" element=\{<LocalizedNavigate /g)].length, 22);
  const languageRoutes = app.slice(app.indexOf('<Route path=":lang"'), app.indexOf('<Route element={<AppShell />}'));
  assert.match(languageRoutes, /\{localizedAliasRoutes\}/);
  assert.doesNotMatch(app.slice(app.indexOf('<Route element={<AppShell />}')), /<LocalizedNavigate /);
  assert.match(app, /<Route path="\*" element=\{<NotFoundPage \/>\}/);
  assert.match(source("i18n/routing.tsx"), /!isKnownPublicPath\(path\) && !isAliasPath\(path\).*<NotFoundPage/);
  assert.match(source("pages/NotFoundPage.tsx"), /data-ad-unavailable="true"/);
  assert.match(source("components/RouteSeo.tsx"), /!isKnownPublicPath\(routePath\)[\s\S]*?"noindex, nofollow"/);
});

test("the office introduction opens the workspace through user actions", () => {
  const office = source("features/office-editor/OfficeEditorPage.tsx");
  assert.doesNotMatch(office, /window\.location|useEffect|searchParams/);
  assert.match(office, /<Link to=\{appPath\}/);
  assert.match(office, /await openInOfficeEditor\(file, appDocumentPath\)/);
});

test("policies and workspaces declare ineligibility while active in-memory editors can stay open", () => {
  const app = source("app/App.tsx");
  assert.deepEqual(
    [...app.matchAll(/data-ad-unavailable="true"><(\w+)Page \/>/g)].map(match => match[1]),
    ["Privacy", "Terms", "Contact", "Licenses"],
  );
  assert.match(app, /data-ad-content-ready="true"><AboutPage/);
  assert.match(source("features/office-editor/OfficeEditorAppPage.tsx"), /data-tool-page="office-editor-app"\s+data-ad-unavailable="true"/);
  assert.match(source("features/excel-merger/ExcelMergerPage.tsx"), /adEligible=\{!preserveLegacyXls\}/);
  const result = source("features/word-compare/WordCompareResultPage.tsx");
  assert.equal([...result.matchAll(/toolId="document-compare-result" adEligible=\{false\}/g)].length, 2);
  assert.match(result, /adEligible=\{false\} adPauseOnly/);
  assert.match(source("features/hwp-editor/HwpEditorPage.tsx"), /adEligible=\{!documentOpen && editorReady && progress\.status !== "error"\}\s+adPauseOnly/);
});
