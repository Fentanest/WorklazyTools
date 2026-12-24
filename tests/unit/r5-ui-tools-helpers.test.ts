import assert from "node:assert/strict";
import test from "node:test";

import {
  isGuardableAnchorHref,
  normalizeAppRoutePath,
  resolveGuardedDestination,
  resolveSameOriginRoute,
  shouldShowCoupangBanner,
} from "../../src/components/appShellPaths.ts";
import { QR_SINGLE_TYPES } from "../../src/features/qr-studio/qrSingle.ts";
import {
  cameraErrorMessage,
  computeScanCaptureDimensions,
  dataUrlToBlob,
  nextQrTypeIndex,
  safeHttpUrl,
} from "../../src/features/qr-studio/qrStudioHelpers.ts";
import {
  buildSelectionArgs,
  decodeText,
  defaultAlternateTarget,
  escapeTsvCell,
  fitsHandoffLimit,
  formatFromExtension,
  nextSortState,
  resolveDownloadSpec,
  selectedIndicesFrom,
  sheetToTsv,
} from "../../src/features/data-converter/dataConverterHelpers.ts";
import {
  classifyOfficeError,
  computeAssetDownloadPercent,
  formatOfficeBytes,
  isOfficeDropDisabled,
  isOfficeFocusMode,
  isSupportedOfficeFile,
} from "../../src/features/office-editor/officeEditorHelpers.ts";

test("appShellPaths keeps guarded route normalization and destination wiring", () => {
  assert.equal(normalizeAppRoutePath("/ko/tools/qr-studio/"), "/tools/qr-studio");
  assert.equal(normalizeAppRoutePath("/en/"), "/");
  const same = resolveSameOriginRoute("/ko/tools/data-converter?q=a#top", "https://example.com/wl/ko/tools/qr-studio", "/wl");
  assert.ok(same);
  assert.equal(same.targetRoute, "/ko/tools/data-converter");
  assert.equal(same.targetStripped, "/tools/data-converter");
  assert.equal(same.currentStripped, "/tools/qr-studio");
  assert.equal(resolveGuardedDestination(same.target, "/wl"), "/ko/tools/data-converter?q=a#top");
  assert.equal(resolveSameOriginRoute("https://other.example/tools", "https://example.com/tools", "/"), null);
  assert.equal(resolveSameOriginRoute("http://[::1", "https://example.com/tools", "/"), null);
  assert.equal(isGuardableAnchorHref({ getAttribute: () => "/tools", hasAttribute: () => false } as HTMLAnchorElement), "/tools");
  assert.equal(isGuardableAnchorHref({ getAttribute: () => "mailto:a@b.com", hasAttribute: () => false } as HTMLAnchorElement), null);
  assert.equal(isGuardableAnchorHref({ getAttribute: () => "#guide", hasAttribute: () => false } as HTMLAnchorElement), null);
  assert.equal(isGuardableAnchorHref({ getAttribute: () => "/file", hasAttribute: (name: string) => name === "download" } as HTMLAnchorElement), null);
  assert.equal(shouldShowCoupangBanner("/"), true);
  assert.equal(shouldShowCoupangBanner("/tools"), true);
  assert.equal(shouldShowCoupangBanner("/tools/qr-studio"), true);
  assert.equal(shouldShowCoupangBanner("/about"), false);
});

test("qrStudioHelpers keeps URL safety, tab navigation, camera sizing and data URL decoding", async () => {
  assert.equal(safeHttpUrl("https://example.com/qr"), "https://example.com/qr");
  assert.equal(safeHttpUrl("javascript:alert(1)"), "");
  assert.equal(safeHttpUrl("not-a-url"), "");
  const total = QR_SINGLE_TYPES.length;
  assert.equal(nextQrTypeIndex("ArrowRight", total - 1, total), 0);
  assert.equal(nextQrTypeIndex("ArrowLeft", 0, total), total - 1);
  assert.equal(nextQrTypeIndex("Home", 3, total), 0);
  assert.equal(nextQrTypeIndex("End", 3, total), total - 1);
  assert.equal(nextQrTypeIndex("Enter", 3, total), undefined);
  assert.deepEqual(computeScanCaptureDimensions(1920, 1080), { width: 1280, height: 720 });
  assert.deepEqual(computeScanCaptureDimensions(800, 600), { width: 800, height: 600 });
  const messages = { start: "start", permission: "permission", notFound: "notFound", busy: "busy" };
  assert.equal(cameraErrorMessage(new DOMException("denied", "NotAllowedError"), messages), "permission");
  assert.equal(cameraErrorMessage(new Error("broken"), messages), "broken");
  const blob = dataUrlToBlob("data:text/plain;base64,aGk=");
  assert.equal(blob.type, "text/plain");
  assert.equal(await blob.text(), "hi");
});

test("dataConverterHelpers keeps format mapping, TSV emission, selection and download contracts", async () => {
  assert.equal(formatFromExtension("table.ndjson"), "jsonl");
  assert.equal(formatFromExtension("page.HTM"), "html");
  assert.equal(formatFromExtension("notes.yml"), "yaml");
  assert.equal(formatFromExtension("unknown.bin"), "csv");
  assert.equal(defaultAlternateTarget("csv"), "json");
  assert.equal(defaultAlternateTarget("json"), "csv");
  assert.equal(escapeTsvCell('a"b\tc'), '"a""b\tc"');
  const tsv = sheetToTsv({
    name: "Sheet1",
    rowCount: 2,
    columnCount: 2,
    cells: [
      { row: 1, column: 1, value: "id" },
      { row: 1, column: 2, value: "note" },
      { row: 2, column: 1, value: 7 },
      { row: 2, column: 2, value: "a\tb" },
    ],
  } as never);
  assert.equal(tsv, 'id\tnote\n7\t"a\tb"');
  assert.deepEqual(selectedIndicesFrom(["a", "b", "c"], new Set([1])), [0, 2]);
  assert.equal(fitsHandoffLimit(""), false);
  assert.equal(fitsHandoffLimit("short"), true);
  assert.equal(fitsHandoffLimit("x".repeat(1024 * 1024 + 1)), false);
  assert.deepEqual(nextSortState({ column: null, direction: null }, 2), { column: 2, direction: "ascending" });
  assert.deepEqual(nextSortState({ column: 2, direction: "ascending" }, 2), { column: 2, direction: "descending" });
  assert.deepEqual(nextSortState({ column: 2, direction: "descending" }, 2), { column: null, direction: null });
  const preview = {
    headers: ["a", "b", "c"],
    previewHeaders: ["b"],
    previewRows: [["1"]],
    totalRows: 1,
    warnings: [],
  };
  assert.deepEqual(buildSelectionArgs(preview, new Set([0]), { column: 2, direction: "descending" }), {
    selectedColumns: [1, 2],
    sortPayload: { column: 1, direction: "descending" },
  });
  assert.deepEqual(buildSelectionArgs(null, new Set(), { column: null, direction: null }), {
    selectedColumns: undefined,
    sortPayload: undefined,
  });
  const csvSpec = resolveDownloadSpec("csv", "a,b", null);
  assert.equal(csvSpec.fileName, "worklazy-table.csv");
  assert.equal(csvSpec.blob.type, "text/csv;charset=utf-8");
  assert.deepEqual([...new Uint8Array(await csvSpec.blob.arrayBuffer()).slice(0, 3)], [0xef, 0xbb, 0xbf]);
  const xlsxSpec = resolveDownloadSpec("xlsx", "", new Uint8Array([1, 2]));
  assert.equal(xlsxSpec.fileName, "worklazy-table.xlsx");
  assert.equal(xlsxSpec.blob.type, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  const utf8 = new TextEncoder().encode("hello").buffer;
  assert.equal(decodeText(utf8, "auto"), "hello");
  assert.equal(decodeText(new TextEncoder().encode("hello").buffer, "utf-8"), "hello");
});

test("officeEditorHelpers keeps extension, progress, focus and error classification contracts", () => {
  assert.equal(isSupportedOfficeFile({ name: "REPORT.DOCX" } as File), true);
  assert.equal(isSupportedOfficeFile({ name: "notes.pdf" } as File), false);
  assert.equal(formatOfficeBytes(2.5 * 1024 * 1024), "2.5 MB");
  assert.equal(computeAssetDownloadPercent(40, 100), 32);
  assert.equal(computeAssetDownloadPercent(0, 0), 2);
  assert.equal(computeAssetDownloadPercent(1000, 100), 80);
  assert.equal(isOfficeDropDisabled("editing", false, true), false);
  assert.equal(isOfficeDropDisabled("opening", false, true), true);
  assert.equal(isOfficeDropDisabled("saving", false, true), true);
  assert.equal(isOfficeDropDisabled("error", true, false), true);
  assert.equal(isOfficeDropDisabled("error", true, true), false);
  assert.equal(isOfficeFocusMode("editing"), true);
  assert.equal(isOfficeFocusMode("saving"), true);
  assert.equal(isOfficeFocusMode("ready"), false);
  assert.equal(classifyOfficeError(new DOMException("cancelled", "AbortError")), "abort");
  assert.equal(classifyOfficeError(new Error("insecure-context")), "insecure-context");
  assert.equal(classifyOfficeError(new Error("save-failed")), "save-failed");
  assert.equal(classifyOfficeError(new Error("office-convert-verification-failed")), "pdf-failed");
  assert.equal(classifyOfficeError(new Error("other")), "unknown");
});
