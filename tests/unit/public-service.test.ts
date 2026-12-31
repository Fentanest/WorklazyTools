import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { documentReadiness, isKnownPublicPath, isVideoUnavailablePath, safeAnalyticsPage, VIDEO_STUDIO_PUBLIC } from "../../src/app/publicService.ts";
import { stripSiteBasePath, withSiteBasePath } from "../../src/app/siteBasePath.ts";

const noMarkers = { redactor: false, office: false, excel: false };

test("public tools are eligible by readiness, not an old tool-type ad or analytics blacklist", () => {
  for (const route of [
    "/ko/tools/text-compare/", "/en/tools/text-compare/",
    "/ko/tools/image-compare/", "/en/tools/image-compare/", "/ko/tools/folder-compare/", "/en/tools/folder-compare/",
    "/ko/tools/pdf-editor/", "/ko/tools/pdf-compare/", "/ko/tools/document-compare/",
    "/ko/tools/hwp-editor/", "/en/tools/hwp-editor/", "/ko/tools/excel-merger/", "/ko/tools/audio-studio/",
    "/ko/changelog/", "/en/changelog/",
  ]) {
    assert.equal(documentReadiness(route, noMarkers, false), "ready", route);
    assert.ok(safeAnalyticsPage(route), route);
  }
  assert.equal(documentReadiness("/ko/tools/document-redactor/", noMarkers, false), "navigation");
  assert.equal(documentReadiness("/ko/tools/document-redactor/", { ...noMarkers, redactor: true }, false), "ready");
  assert.equal(documentReadiness("/ko/tools/office-editor/app/", noMarkers, false), "ready");
  assert.equal(documentReadiness("/ko/tools/pdf-converter/document-to-pdf/", noMarkers, false), "navigation");
  assert.equal(documentReadiness("/ko/tools/pdf-converter/document-to-pdf/", { ...noMarkers, office: true }, false), "isolation-pending");
  assert.equal(documentReadiness("/ko/tools/pdf-converter/document-to-pdf/", { ...noMarkers, office: true }, true), "isolation-pending");
  assert.equal(documentReadiness("/ko/tools/pdf-converter/document-to-pdf/", { ...noMarkers, office: true }, true, "", "https://worklazy.net/ko/tools/pdf-converter/document-to-pdf/coi-serviceworker.js"), "ready");
  assert.equal(documentReadiness("/ko/tools/pdf-converter/document-to-pdf/", { ...noMarkers, office: true }, true, "", "https://worklazy.net/service-worker.js"), "ready");
  assert.equal(documentReadiness("/ko/tools/document-compare/page-view/", { ...noMarkers, office: true }, true, "", "https://worklazy.net/ko/tools/document-compare/page-view/coi-serviceworker.js"), "ready");
  assert.equal(documentReadiness("/ko/tools/excel-merger/xls-preserve/", { ...noMarkers, excel: true }, true, "", "https://worklazy.net/ko/tools/excel-merger/xls-preserve/coi-serviceworker.js"), "ready");
  assert.equal(documentReadiness("/ko/tools/excel-merger/xls-preserve/", { ...noMarkers, excel: true }, true, "", "https://worklazy.net/service-worker.js"), "ready");
  assert.equal(documentReadiness("/ko/tools/pdf-converter/document-to-pdf/", { ...noMarkers, office: true }, true, "", "https://worklazy.net/worklazytools/ko/tools/pdf-converter/document-to-pdf/coi-serviceworker.js", "/worklazytools/"), "ready");
  assert.equal(documentReadiness("/ko/tools/excel-merger/xls-preserve/", { ...noMarkers, excel: true }, true, "", "https://worklazy.net/worklazytools/service-worker.js", "/worklazytools/"), "ready");
  assert.equal(documentReadiness("/ko/tools/office-editor/", noMarkers, false), "ready");
  assert.equal(documentReadiness("/ko/tools/office-editor/", noMarkers, false, "?guide=1"), "ready");
});

test("browser URL and router path use the same deployment-base coordinates", () => {
  assert.equal(withSiteBasePath("/ko/tools/text-tools/", "/"), "/ko/tools/text-tools/");
  assert.equal(withSiteBasePath("/ko/tools/text-tools/", "/worklazytools/"), "/worklazytools/ko/tools/text-tools/");
  assert.equal(stripSiteBasePath("/worklazytools/ko/tools/text-tools/", "/worklazytools/"), "/ko/tools/text-tools/");
  assert.equal(stripSiteBasePath("/ko/tools/text-tools/", "/worklazytools/"), null);
});

test("analytics metadata accepts only known routes and fixed parameters", () => {
  assert.deepEqual(safeAnalyticsPage("/en/tools/pdf-editor/merge/"), {
    path: "/en/tools/pdf-editor/merge/", title: "Worklazy Tools · tools · pdf-editor · merge",
  });
  assert.equal(safeAnalyticsPage("/ko/tools/pdf-editor/", "?file=secret.pdf"), null);
  assert.equal(safeAnalyticsPage("/ko/tools/text-tools/", "?tab=merge")?.path, "/ko/tools/text-tools/");
  assert.equal(safeAnalyticsPage("/en/tools/text-tools/", "?tab=merge&file=secret.txt"), null);
  assert.equal(safeAnalyticsPage("/en/tools/text-tools/", "?tab=unexpected"), null);
  assert.equal(safeAnalyticsPage("/en/tools/text-merger/"), null);
  assert.equal(safeAnalyticsPage("/ko/tools/", "?category=media")?.path, "/ko/tools/");
  assert.equal(safeAnalyticsPage("/en/tools/", "?category=documents")?.path, "/en/tools/");
  assert.equal(safeAnalyticsPage("/ko/tools/", "?category=media&q=secret.pdf"), null);
  assert.equal(safeAnalyticsPage("/ko/tools/", "?category=secret.pdf"), null);
  assert.deepEqual(safeAnalyticsPage("/en/tools/hwp-editor/"), {
    path: "/en/tools/hwp-editor/", title: "Worklazy Tools · tools · hwp-editor",
  });
  assert.equal(safeAnalyticsPage("/en/tools/hwp-editor/", "?file=secret.hwp"), null);
  assert.equal(safeAnalyticsPage("/ko/tools/pdf-editor/", "", "#secret"), null);
  assert.equal(safeAnalyticsPage("/ko/tools/office-editor/", "?guide=1")?.path, "/ko/tools/office-editor/");
  assert.equal(safeAnalyticsPage("/ko/tools/excel-merger/xls-preserve/", "?formula=1&format=0")?.path, "/ko/tools/excel-merger/xls-preserve/");
  assert.equal(safeAnalyticsPage("/ko/tools/excel-merger/xls-preserve/", "?formula=secret"), null);
  assert.equal(safeAnalyticsPage("/ko/tools/document-compare/results/my-file"), null);
  assert.equal(safeAnalyticsPage("/ko/tools/document-compare/results/1/")?.path, "/ko/tools/document-compare/results/");
  assert.equal(safeAnalyticsPage("/ko/error/")?.path, "/ko/error/");
  assert.deepEqual(safeAnalyticsPage("/en/changelog/"), { path: "/en/changelog/", title: "Worklazy Tools · changelog" });
  assert.equal(safeAnalyticsPage("/ko/changelog/", "?file=secret.txt"), null);
  assert.equal(isKnownPublicPath("/changelog"), true);
  assert.equal(isKnownPublicPath("/tools/unknown-tool"), false);
});

test("Video Studio follows its publication flag for routes, readiness and analytics", () => {
  for (const route of [
    "/ko/tools/video-studio/", "/en/tools/video-studio/",
    "/ko/tools/video-studio/trim/", "/en/tools/video-studio/merge/",
    "/ko/tools/video-studio/extract-audio/",
  ]) {
    assert.equal(isVideoUnavailablePath(route), !VIDEO_STUDIO_PUBLIC, route);
    assert.equal(documentReadiness(route, noMarkers, false), VIDEO_STUDIO_PUBLIC ? "ready" : "unavailable", route);
    assert.equal(safeAnalyticsPage(route) !== null, VIDEO_STUDIO_PUBLIC, route);
  }
  assert.equal(documentReadiness("/ko/tools/video-studio/unknown/", noMarkers, false), "unavailable");
  assert.equal(safeAnalyticsPage("/ko/video-studio/other/"), null);
});

test("WORKLAZY_VIDEO_STUDIO=off restores the unpublished rollback behavior", () => {
  const publicServiceUrl = new URL("../../src/app/publicService.ts", import.meta.url).href;
  const script = [
    `const s = await import(${JSON.stringify(publicServiceUrl)});`,
    "console.log(JSON.stringify({ flag: s.VIDEO_STUDIO_PUBLIC, unavailable: s.isVideoUnavailablePath('/ko/tools/video-studio/'), readiness: s.documentReadiness('/ko/tools/video-studio/', { redactor: false, office: false, excel: false }, false), analytics: s.safeAnalyticsPage('/ko/tools/video-studio/') }));",
  ].join(" ");
  for (const [value, expected] of [["off", false], ["on", true], [undefined, true]] as const) {
    const env = { ...process.env };
    if (value === undefined) delete env.WORKLAZY_VIDEO_STUDIO;
    else env.WORKLAZY_VIDEO_STUDIO = value;
    const child = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", script], {
      env,
      encoding: "utf8",
    });
    assert.equal(child.status, 0, child.stderr);
    const result = JSON.parse(child.stdout.trim());
    assert.equal(result.flag, expected, `WORKLAZY_VIDEO_STUDIO=${value}`);
    if (expected) {
      assert.equal(result.unavailable, false);
      assert.equal(result.readiness, "ready");
      assert.notEqual(result.analytics, null);
    } else {
      assert.equal(result.unavailable, true);
      assert.equal(result.readiness, "unavailable");
      assert.equal(result.analytics, null);
    }
  }
});


test("document to PDF waits for its own isolated document while other conversion tabs are ordinary pages", () => {
  const route = "/ko/tools/pdf-converter/document-to-pdf/";
  assert.equal(documentReadiness(route, noMarkers, true), "navigation");
  assert.equal(documentReadiness(route, { ...noMarkers, office: true }, false), "isolation-pending");
  assert.equal(documentReadiness(route, { ...noMarkers, office: true }, true, "", "https://worklazy.net/ko/tools/pdf-converter/document-to-pdf/coi-serviceworker.js"), "ready");
  assert.equal(documentReadiness(route, { ...noMarkers, office: true }, true, "", "https://worklazy.net/en/tools/office-editor/app/coi-serviceworker.js"), "isolation-pending");
  for (const mode of ["image-to-pdf", "pdf-to-image", "pdf-to-document"]) {
    assert.equal(documentReadiness(`/en/tools/pdf-converter/${mode}/`, noMarkers, false), "ready");
  }
});

test("document compare original page view requires its isolated document and allows only numeric pair query", () => {
  const route = "/ko/tools/document-compare/page-view/";
  assert.equal(documentReadiness(route, noMarkers, false), "navigation");
  assert.equal(documentReadiness(route, noMarkers, true), "navigation");
  assert.equal(documentReadiness(route, { ...noMarkers, office: true }, false), "isolation-pending");
  assert.equal(documentReadiness(route, { ...noMarkers, office: true }, true), "isolation-pending");
  assert.equal(documentReadiness(route, { ...noMarkers, office: true }, true, "", "https://worklazy.net/ko/tools/document-compare/page-view/coi-serviceworker.js"), "ready");
  assert.equal(documentReadiness(route, { ...noMarkers, office: true }, true, "", "https://worklazy.net/service-worker.js"), "ready");
  assert.equal(documentReadiness(route, { ...noMarkers, office: true }, true, "", "https://worklazy.net/worklazytools/ko/tools/document-compare/page-view/coi-serviceworker.js", "/worklazytools/"), "ready");
  assert.equal(documentReadiness(route, { ...noMarkers, office: true }, true, "", "https://worklazy.net/worklazytools/service-worker.js", "/worklazytools/"), "ready");
  assert.equal(documentReadiness(route, { ...noMarkers, office: true }, true, "", "https://worklazy.net/en/tools/office-editor/app/coi-serviceworker.js"), "isolation-pending");
  assert.equal(safeAnalyticsPage(route)?.path, "/ko/tools/document-compare/page-view/");
  assert.equal(safeAnalyticsPage(route, "?pair=1")?.path, "/ko/tools/document-compare/page-view/");
  assert.equal(safeAnalyticsPage("/en/tools/document-compare/page-view/", "?pair=12")?.path, "/en/tools/document-compare/page-view/");
  assert.equal(safeAnalyticsPage(route, "?pair=bad"), null);
  assert.equal(safeAnalyticsPage(route, "?pair=1&file=secret.docx"), null);
  assert.equal(safeAnalyticsPage(route, "?file=secret.docx"), null);
});
