import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import ExcelJS from "exceljs";
import { JSDOM } from "jsdom";
import JSZip from "jszip";
import PptxGenJS from "pptxgenjs";
import * as React from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";

import { createBlankOfficeDocument } from "../../src/features/office-editor/blankOfficeDocument.ts";
import {
  formatTrack1LossItems,
  scanOfficeTrack1Loss,
} from "../../src/features/office-editor/officeTrack1LossScanner.ts";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);

async function loadTrack1Bridge(coiHook?: (baseUrl: string, probeUrl?: string) => Promise<void>) {
  const result = await build({
    entryPoints: [path.join(repositoryRoot, "src/features/office-editor/officeTrack1Bridge.ts")],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    logLevel: "silent",
    define: {
      "import.meta.env.BASE_URL": '"/"',
    },
    plugins: coiHook
      ? [
          {
            name: "coi-spy",
            setup(builder) {
              builder.onResolve({ filter: /vendorCoiServiceWorker$/ }, () => ({
                path: "coi-spy",
                namespace: "coi-spy",
              }));
              builder.onLoad({ filter: /.*/, namespace: "coi-spy" }, () => ({
                contents: "export async function ensureVendorCoiServiceWorker(b, p) { return globalThis.__wlCoiSpy(b, p); }",
                loader: "ts",
              }));
            },
          },
        ]
      : [],
  });
  (globalThis as Record<string, unknown>).__wlCoiSpy = coiHook;
  const mod = { exports: {} as Record<string, any> };
  new Function("require", "module", "exports", result.outputFiles[0].text)(require, mod, mod.exports);
  return mod.exports as typeof import("../../src/features/office-editor/officeTrack1Bridge.ts");
}

const ONE_PIXEL_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

test("plain lossless xlsx and pptx workbooks produce zero false positives", async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("요약");
  sheet.addRow(["항목", "수량", "금액"]);
  sheet.addRow(["기본 품목", 3, 45000]);
  sheet.getCell("C3").value = { formula: "SUM(C2:C2)", result: 45000 };
  sheet.getRow(1).font = { bold: true };
  const xlsxBytes = new Uint8Array(await workbook.xlsx.writeBuffer());
  const xlsxFile = new File([xlsxBytes], "plain.xlsx", {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  assert.deepEqual(await scanOfficeTrack1Loss(xlsxFile), []);

  const blankXlsx = await createBlankOfficeDocument("xlsx", "ko");
  assert.deepEqual(await scanOfficeTrack1Loss(blankXlsx), []);

  const presentation = new PptxGenJS();
  const slide = presentation.addSlide();
  slide.addText("분기 실적 요약", { x: 0.6, y: 0.5, w: 8, h: 1, fontSize: 24, bold: true });
  slide.addTable([["항목", "값"], ["매출", "100"]], { x: 0.6, y: 1.8, w: 6, h: 2 });
  slide.addShape(presentation.ShapeType.rect, { x: 0.6, y: 4.2, w: 3, h: 0.8 });
  const pptxBytes = new Uint8Array((await presentation.write({ outputType: "uint8array" })) as Uint8Array);
  const pptxFile = new File([pptxBytes], "plain.pptx", {
    type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  });
  assert.deepEqual(await scanOfficeTrack1Loss(pptxFile), []);

  const blankPptx = await createBlankOfficeDocument("pptx", "ko");
  assert.deepEqual(await scanOfficeTrack1Loss(blankPptx), []);

  const blankDocx = await createBlankOfficeDocument("docx", "ko");
  assert.deepEqual(await scanOfficeTrack1Loss(blankDocx), []);
});

test("xlsx loss scanner detects drawings, comments, data validations, auto-filter, landscape pageSetup, charts, and macros", async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("보고서");
  sheet.pageSetup.orientation = "landscape";
  sheet.autoFilter = "A1:B2";
  sheet.addRow(["구분", "상태"]);
  sheet.addRow(["A-100", "승인"]);
  sheet.getCell("A1").note = "검토 메모";
  sheet.getCell("B2").dataValidation = {
    type: "list",
    allowBlank: true,
    formulae: ['"승인,보류"'],
  };
  const imageId = workbook.addImage({ base64: ONE_PIXEL_PNG_BASE64, extension: "png" });
  sheet.addImage(imageId, "C1:D2");

  const zip = await JSZip.loadAsync(await workbook.xlsx.writeBuffer());
  zip.file("xl/charts/chart1.xml", '<?xml version="1.0" encoding="UTF-8"?><c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"/>');
  zip.file("xl/vbaProject.bin", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]));
  const richXlsx = new File([await zip.generateAsync({ type: "uint8array" })], "rich.xlsx");

  const detected = await scanOfficeTrack1Loss(richXlsx);
  assert.deepEqual(detected, [
    "drawings",
    "comments",
    "dataValidations",
    "autoFilter",
    "pageSetup",
    "chartsOrPivots",
    "macros",
  ]);

  assert.equal(
    formatTrack1LossItems(detected, "ko"),
    "그림·도형, 메모, 데이터 유효성 검사, 자동 필터, 인쇄 설정, 차트·피벗 테이블, 매크로",
  );
  assert.equal(
    formatTrack1LossItems(detected, "en"),
    "images/shapes, comments, data validation, auto-filter, print/page setup, charts/pivot tables, macros",
  );
});

test("xlsx comment VML anchors and chart-only drawing frames do not falsely trigger drawings", async () => {
  const noteWorkbook = new ExcelJS.Workbook();
  const noteSheet = noteWorkbook.addWorksheet("메모전용");
  noteSheet.getCell("A1").value = "항목";
  noteSheet.getCell("A1").note = "단독 메모";
  const noteFile = new File([new Uint8Array(await noteWorkbook.xlsx.writeBuffer())], "note-only.xlsx");
  assert.deepEqual(await scanOfficeTrack1Loss(noteFile), ["comments"]);

  const landscapeWorkbook = new ExcelJS.Workbook();
  const landscapeSheet = landscapeWorkbook.addWorksheet("가로인쇄");
  landscapeSheet.pageSetup.orientation = "landscape";
  landscapeSheet.addRow(["A", "B"]);
  const landscapeFile = new File([new Uint8Array(await landscapeWorkbook.xlsx.writeBuffer())], "landscape.xlsx");
  assert.deepEqual(await scanOfficeTrack1Loss(landscapeFile), ["pageSetup"]);

  const chartBase = new ExcelJS.Workbook();
  chartBase.addWorksheet("차트전용").addRow(["분기", 100]);
  const chartZip = await JSZip.loadAsync(await chartBase.xlsx.writeBuffer());
  chartZip.file("xl/charts/chart1.xml", '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"/>');
  chartZip.file(
    "xl/drawings/drawing1.xml",
    '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><xdr:twoCellAnchor><xdr:graphicFrame><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData><c:chart/></a:graphicData></a:graphic></xdr:graphicFrame></xdr:twoCellAnchor></xdr:wsDr>',
  );
  const chartOnlyFile = new File([await chartZip.generateAsync({ type: "uint8array" })], "chart-only.xlsx");
  assert.deepEqual(await scanOfficeTrack1Loss(chartOnlyFile), ["chartsOrPivots"]);
});

test("pptx loss scanner separates chart-backed workbooks, standalone embedded objects, and VBA macros", async () => {
  const chartPres = new PptxGenJS();
  const chartSlide = chartPres.addSlide();
  chartSlide.addChart(
    chartPres.ChartType.bar,
    [{ name: "매출액", labels: ["1분기", "2분기"], values: [120, 180] }],
    { x: 0.8, y: 0.8, w: 7, h: 4 },
  );
  const chartOnlyBytes = (await chartPres.write({ outputType: "uint8array" })) as Uint8Array;
  const chartOnlyZip = await JSZip.loadAsync(chartOnlyBytes);
  assert.ok(
    chartOnlyZip.file("ppt/embeddings/Microsoft_Excel_Worksheet1.xlsx"),
    "fixture must include chart-owned embedded worksheet",
  );
  assert.ok(chartOnlyZip.file("ppt/charts/_rels/chart1.xml.rels"), "fixture must include chart rels");
  const chartOnlyFile = new File([chartOnlyBytes], "chart-only.pptx");
  const chartOnlyDetected = await scanOfficeTrack1Loss(chartOnlyFile);
  assert.deepEqual(chartOnlyDetected, ["charts"]);
  assert.equal(formatTrack1LossItems(chartOnlyDetected, "ko"), "복합 차트 서식");
  assert.equal(formatTrack1LossItems(chartOnlyDetected, "en"), "complex chart formatting");

  const olePres = new PptxGenJS();
  olePres.addSlide().addText("첨부 포함 슬라이드", { x: 0.5, y: 0.5, w: 6, h: 1 });
  const oleZip = await JSZip.loadAsync((await olePres.write({ outputType: "uint8array" })) as Uint8Array);
  oleZip.file("ppt/embeddings/oleObject1.bin", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]));
  const oleOnlyFile = new File([await oleZip.generateAsync({ type: "uint8array" })], "ole-only.pptx");
  const oleDetected = await scanOfficeTrack1Loss(oleOnlyFile);
  assert.deepEqual(oleDetected, ["embeddedObjects"]);
  assert.equal(formatTrack1LossItems(oleDetected, "ko"), "내장 개체");
  assert.equal(formatTrack1LossItems(oleDetected, "en"), "embedded objects");

  const macroPres = new PptxGenJS();
  macroPres.addSlide().addText("매크로 슬라이드", { x: 0.5, y: 0.5, w: 6, h: 1 });
  const macroZip = await JSZip.loadAsync((await macroPres.write({ outputType: "uint8array" })) as Uint8Array);
  macroZip.file("ppt/vbaProject.bin", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]));
  const macroOnlyFile = new File([await macroZip.generateAsync({ type: "uint8array" })], "macro-only.ppam.pptx");
  const macroDetected = await scanOfficeTrack1Loss(macroOnlyFile);
  assert.deepEqual(macroDetected, ["pptxMacros"]);
  assert.equal(formatTrack1LossItems(macroDetected, "ko"), "매크로");
  assert.equal(formatTrack1LossItems(macroDetected, "en"), "macros");

  const zip = await JSZip.loadAsync(chartOnlyBytes);
  zip.file("ppt/diagrams/data1.xml", '<?xml version="1.0" encoding="UTF-8"?><dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram"/>');
  zip.file("ppt/embeddings/oleObject1.bin", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]));
  zip.file("ppt/vbaProject.bin", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]));
  const slideXml = await zip.file("ppt/slides/slide1.xml")!.async("string");
  zip.file(
    "ppt/slides/slide1.xml",
    slideXml.replace("</p:sld>", '<p:transition spd="med"/><p:timing><p:tnLst/></p:timing></p:sld>'),
  );

  const richPptx = new File([await zip.generateAsync({ type: "uint8array" })], "rich.pptx");
  const detected = await scanOfficeTrack1Loss(richPptx);
  assert.deepEqual(detected, [
    "charts",
    "smartArt",
    "animationsOrTransitions",
    "embeddedObjects",
    "pptxMacros",
  ]);

  assert.equal(
    formatTrack1LossItems(detected, "ko"),
    "복합 차트 서식, SmartArt 다이어그램, 애니메이션·화면 전환, 내장 개체, 매크로",
  );
  assert.equal(
    formatTrack1LossItems(detected, "en"),
    "complex chart formatting, SmartArt diagrams, animations/transitions, embedded objects, macros",
  );
});

test("track1PathFor and isLegacyOfficeExtension align with .odp removal and Craft formats", async () => {
  const { track1PathFor, isLegacyOfficeExtension } = await loadTrack1Bridge();
  assert.equal(track1PathFor("docx", "/", "ko"), "/vendor/office-fast/1.0.0/docx/?lang=ko");
  assert.equal(track1PathFor("docx", "/", "en"), "/vendor/office-fast/1.0.0/docx/?lang=en");
  assert.equal(track1PathFor("sheet", "/", "ko"), "/vendor/office-fast/1.0.0/sheet/?lang=ko");
  assert.equal(track1PathFor("sheet", "/", "en"), "/vendor/office-fast/1.0.0/sheet/?lang=en");
  assert.equal(track1PathFor("pptist", "/sub/", "ko"), "/sub/vendor/pptist/2.0.0/?lang=ko");
  assert.equal(track1PathFor("pptist", "/sub/", "en"), "/sub/vendor/pptist/2.0.0/?lang=en");
  for (const ext of ["doc", "odt", "rtf", "xls", "xlsb", "ods", "ppt", "potx", "ppsx"]) {
    assert.equal(isLegacyOfficeExtension(ext), true, ext);
  }
  assert.equal(isLegacyOfficeExtension("odp"), false);
});

test("connectOfficeTrack1Frame awaits vendor COI check, deduplicates host requests, and forwards markSaved and csvMeta", async () => {
  const coiCalls: Array<[string, string | undefined]> = [];
  const { connectOfficeTrack1Frame } = await loadTrack1Bridge(async (baseUrl, probeUrl) => {
    coiCalls.push([baseUrl, probeUrl]);
  });

  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://worklazy.test/ko/tools/office-editor/app/",
  });
  const savedWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: dom.window });

  try {
    let saveCalls = 0;
    let openCalls = 0;
    let framePort: MessagePort | undefined;
    const receivedByFrame: Array<Record<string, unknown>> = [];
    let currentSrc = "";

    const frameContentWindow = {
      postMessage(data: Record<string, unknown>, _origin: string, transfer?: Transferable[]) {
        if (data?.type === "worklazy:connect" && transfer?.[0]) {
          framePort = transfer[0] as MessagePort;
          framePort.onmessage = (portEvent) => {
            const msg = portEvent.data as Record<string, unknown>;
            receivedByFrame.push(msg);
            if (msg.type === "worklazy:load-file") {
              framePort!.postMessage({
                type: "worklazy:loaded",
                requestId: msg.requestId,
                ok: true,
                csvMeta: { encoding: "CP949", rowCount: 3, colCount: 2, leadingZeroCount: 2 },
              });
            } else if (msg.type === "worklazy:flush-state") {
              framePort!.postMessage({
                type: "worklazy:state-flushed",
                requestId: msg.requestId,
                ok: true,
                dirty: true,
              });
            }
          };
          framePort.start?.();
          framePort.postMessage({ type: "worklazy:office-ready", engine: "sheet" });
        }
      },
    };

    const frame = {
      get src() {
        return currentSrc;
      },
      set src(value: string) {
        currentSrc = value;
      },
      contentWindow: frameContentWindow,
    } as unknown as HTMLIFrameElement;

    const sessionPromise = connectOfficeTrack1Frame(frame, {
      engine: "sheet",
      src: "/vendor/office-fast/1.0.0/sheet/?lang=ko",
      language: "ko",
      readyTimeoutMs: 2_000,
      requestTimeoutMs: 2_000,
      onDirty: () => {},
      onRequestSave: () => {
        saveCalls += 1;
      },
      onRequestOpen: () => {
        openCalls += 1;
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(coiCalls, [["/", "/vendor/office-fast/1.0.0/sheet/?lang=ko"]]);
    assert.equal(frame.src, "/vendor/office-fast/1.0.0/sheet/?lang=ko");

    dom.window.dispatchEvent(
      new dom.window.MessageEvent("message", {
        data: { type: "worklazy:office-ready", engine: "sheet" },
        source: frameContentWindow as unknown as Window,
      }),
    );

    const session = await sessionPromise;
    const loaded = await session.loadFile(new File(["a,b\n1,2"], "sample.csv", { type: "text/csv" }));
    assert.deepEqual(loaded.csvMeta, { encoding: "CP949", rowCount: 3, colCount: 2, leadingZeroCount: 2 });

    const flushed = await session.flushState();
    assert.deepEqual(flushed, { dirty: true });
    assert.ok(receivedByFrame.some((msg) => msg.type === "worklazy:flush-state"));

    session.markSaved();
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.ok(receivedByFrame.some((msg) => msg.type === "worklazy:mark-saved"));

    dom.window.dispatchEvent(
      new dom.window.MessageEvent("message", {
        data: { type: "worklazy:request-host-save" },
        source: frameContentWindow as unknown as Window,
      }),
    );
    framePort!.postMessage({ type: "worklazy:request-host-save" });
    dom.window.dispatchEvent(
      new dom.window.MessageEvent("message", {
        data: { type: "worklazy:request-host-open" },
        source: frameContentWindow as unknown as Window,
      }),
    );
    framePort!.postMessage({ type: "worklazy:request-host-open" });
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(saveCalls, 1);
    assert.equal(openCalls, 1);
    framePort?.close();
    session.close();
  } finally {
    delete (globalThis as Record<string, unknown>).__wlCoiSpy;
    dom.window.close();
    if (savedWindow) Object.defineProperty(globalThis, "window", savedWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("OfficeEditorAppPage supports bidirectional Track 1 <-> Track 2 Craft switching, cancel/error recovery, save/PDF export, DeckCraft beta badge, and .odp rejection", async () => {
  const stubs: Record<string, string> = {
    "react-i18next": `export function useTranslation() { return { t: (k) => String(k), i18n: { language: "ko" } }; }`,
    "src/i18n/routing": `
      export const useAppLanguage = () => "ko";
      export const useLocalizedPath = (p) => "/ko" + p;
    `,
    "src/app/persistentHandoff": `
      export class PersistentHandoffError extends Error { constructor(code){ super(code); this.code = code; } }
      export async function purgeExpired() {}
    `,
    "src/app/documentHandoff": `
      export function hasDocumentHandoff() { return false; }
      export async function takeDocumentHandoff() { return undefined; }
      export async function purgeExpiredDocumentHandoffs() {}
    `,
    "src/features/office-editor/useOfficeHandoffReceiver": `
      export function useOfficeHandoffReceiver() {
        return { notReceived: false, result: undefined, recoveryFiles: [], dismiss: () => {} };
      }
    `,
    "src/app/toolState": `
      export function useUnsavedWorkGuard(_id, hasWork) {
        globalThis.__wlHostTest.unsavedGuard = Boolean(hasWork);
      }
    `,
    "src/components/OperationProgress": `export function OperationProgress(){ return null; }`,
    "src/components/ToolGuideWrapper": `export function ToolGuideWrapper(){ return null; }`,
    "src/components/FileDropProvider": `
      import * as React from "react";
      export function FileInput({ dropEnabled: _d, ...props }) { return React.createElement("input", props); }
    `,
    "src/components/ui": `
      import * as React from "react";
      export function FileDropZone() { return null; }
      export function FileList() { return null; }
    `,
    "src/components/UtilitySurface": `
      import * as React from "react";
      export function UtilityNotice({ children, kind: _k, ...props }) {
        return React.createElement("div", props, children);
      }
    `,
    "src/features/office-editor/pendingOfficeFile": `
      export async function takePendingOfficeFile() {
        return globalThis.__wlHostTest.initialPendingFile;
      }
    `,
    "src/features/office-editor/craftOfficeBridge": `
      export const CRAFT_OFFICE_APPS = {
        wordcraft: { app: "wordcraft", version: "0.22.0", extensions: ["docx", "doc", "odt", "rtf"], approxDownloadMb: 46, approxDownloadBytes: 45911168, track1Format: "docx", betaEnglishMenu: false },
        gridcraft: { app: "gridcraft", version: "0.20.0", extensions: ["xlsx", "xls", "xlsb", "ods", "csv"], approxDownloadMb: 14, approxDownloadBytes: 14452431, track1Format: "xlsx", betaEnglishMenu: false },
        deckcraft: { app: "deckcraft", version: "0.21.0", extensions: ["pptx", "ppt", "potx", "ppsx"], approxDownloadMb: 26, approxDownloadBytes: 26288979, track1Format: "pptx", betaEnglishMenu: true },
      };
      export function craftAppForExtension(name) {
        const ext = name.split(".").pop()?.toLowerCase() ?? "";
        if (["docx", "doc", "odt", "rtf"].includes(ext)) return "wordcraft";
        if (["xlsx", "xls", "xlsb", "ods", "csv"].includes(ext)) return "gridcraft";
        if (["pptx", "ppt", "potx", "ppsx"].includes(ext)) return "deckcraft";
        return undefined;
      }
      export function craftIframeUrl(app, _base, lang) {
        const ver = CRAFT_OFFICE_APPS[app].version;
        return "/vendor/" + app + "/" + ver + "/?host=parent&lang=" + lang + (app === "deckcraft" ? "&presenter=false" : "");
      }
      export function isCraftDesktopSupported() { return true; }
      export function syncWordCraftLanguagePreference() { return true; }
      export async function purgeLegacyOfficeCaches() {
        globalThis.__wlHostTest.purgedLegacyCaches += 1;
        return [];
      }
      export async function connectCraftOfficeFrame(frame, options) {
        return globalThis.__wlHostTest.connectCraft(frame, options);
      }
    `,
    "src/features/office-editor/officeTrack1Bridge": `
      export function isTrack1Extension(ext) { return ["docx", "xlsx", "csv", "pptx"].includes(ext); }
      export function isLegacyOfficeExtension(ext) { return ["doc", "odt", "rtf", "xls", "xlsb", "ods", "ppt", "potx", "ppsx"].includes(ext); }
      export function fileExtension(name) { return name.split(".").pop()?.toLowerCase() ?? ""; }
      export function track1EngineFor(ext) { return ext === "docx" ? "docx" : ext === "pptx" ? "pptist" : "sheet"; }
      export function track1PathFor(engine, _base, lang) {
        if (engine === "docx") return "/vendor/office-fast/1.0.0/docx/?lang=" + lang;
        if (engine === "sheet") return "/vendor/office-fast/1.0.0/sheet/?lang=" + lang;
        return "/vendor/pptist/2.0.0/?lang=" + lang;
      }
      export function outputFileNameFor(name, ext) {
        return ext === "csv" ? name.replace(/\\.[^.]+$/, "") + ".xlsx" : name;
      }
      export function mimeTypeForExtension(ext) {
        if (ext === "docx") return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
        if (ext === "xlsx") return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
        return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
      }
      export function isMobileOrTouchViewport() { return false; }
      export async function connectOfficeTrack1Frame(_frame, options) {
        return globalThis.__wlHostTest.connectTrack1(options);
      }
    `,
  };

  const result = await build({
    entryPoints: [path.join(repositoryRoot, "src/features/office-editor/OfficeEditorAppPage.tsx")],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    jsx: "automatic",
    packages: "external",
    logLevel: "silent",
    alias: { "@": path.join(repositoryRoot, "src") },
    define: {
      "import.meta.env.BASE_URL": '"/"',
    },
    plugins: [
      {
        name: "host-stubs",
        setup(builder) {
          builder.onResolve({ filter: /.*/ }, (args) => {
            if (args.kind === "entry-point") return null;
            if (!args.path.startsWith(".") && !args.path.startsWith("/")) {
              if (Object.prototype.hasOwnProperty.call(stubs, args.path)) {
                return { path: args.path, namespace: "host-stubs" };
              }
              return null;
            }
            const resolved = path
              .relative(repositoryRoot, path.resolve(args.resolveDir, args.path))
              .split(path.sep)
              .join("/")
              .replace(/\.(tsx?|jsx?|mjs)$/, "");
            if (Object.prototype.hasOwnProperty.call(stubs, resolved)) {
              return { path: resolved, namespace: "host-stubs" };
            }
            return null;
          });
          builder.onLoad({ filter: /.*/, namespace: "host-stubs" }, (args) => ({
            contents: stubs[args.path],
            loader: "tsx",
            resolveDir: repositoryRoot,
          }));
        },
      },
    ],
  });

  const mod = { exports: {} as Record<string, any> };
  new Function("require", "module", "exports", result.outputFiles[0].text)(require, mod, mod.exports);
  const { OfficeEditorAppPage } = mod.exports;

  const lossWb = new ExcelJS.Workbook();
  const lossWs = lossWb.addWorksheet("보고서");
  lossWs.pageSetup.orientation = "landscape";
  lossWs.getCell("A1").value = "원본값";
  lossWs.getCell("A1").note = "원본 메모";
  const lossXlsxBytes = new Uint8Array(await lossWb.xlsx.writeBuffer());
  const initialFile = new File([lossXlsxBytes], "report.xlsx", {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });

  let latestBridgeOptions: any;
  let latestCraftOptions: any;
  let currentExportPayload = "EDITED_V1";
  let currentCraftSavePayload = "CRAFT_SAVED_XLSX_V2";
  let nextFlushDirty = false;
  let flushStateCount = 0;
  let exportBytesCount = 0;
  let markSavedCount = 0;
  let craftExportPdfCount = 0;
  const loadedFilesInTrack1: File[] = [];
  const openedFilesInCraft: Array<{ app: string; file: File; frame: HTMLIFrameElement }> = [];
  const downloadedFiles: string[] = [];
  let craftBootBehavior: "hold" | "fail" | "ok" = "hold";

  (globalThis as any).__wlHostTest = {
    unsavedGuard: false,
    purgedLegacyCaches: 0,
    initialPendingFile: initialFile,
    async connectTrack1(options: any) {
      latestBridgeOptions = options;
      return {
        async loadFile(f: File) {
          loadedFilesInTrack1.push(f);
          if (f.name.endsWith(".csv")) {
            return { csvMeta: { encoding: "CP949", rowCount: 3, colCount: 2, leadingZeroCount: 2 } };
          }
          return {};
        },
        async createBlank() {},
        async exportBytes() {
          exportBytesCount += 1;
          return new TextEncoder().encode(currentExportPayload).buffer;
        },
        async flushState() {
          flushStateCount += 1;
          return { dirty: nextFlushDirty };
        },
        setLanguage() {},
        markSaved() {
          markSavedCount += 1;
        },
        close() {},
      };
    },
    connectCraft(frame: HTMLIFrameElement, options: any) {
      latestCraftOptions = options;
      if (craftBootBehavior === "fail") {
        return Promise.reject(new Error("asset-download-failed"));
      }
      if (craftBootBehavior === "hold") {
        return new Promise((_resolve, reject) => {
          options.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
            once: true,
          });
        });
      }
      return Promise.resolve({
        app: options.app,
        src: options.src,
        async openFile(f: File) {
          openedFilesInCraft.push({ app: options.app, file: f, frame });
        },
        async saveBytes(saveOptions?: { format?: string; fileName?: string }) {
          const ext = saveOptions?.format || (options.app === "wordcraft" ? "docx" : options.app === "deckcraft" ? "pptx" : "xlsx");
          const base = (saveOptions?.fileName || "document").replace(/\.[^.]+$/, "");
          return {
            name: `${base}.${ext}`,
            bytes: new TextEncoder().encode(currentCraftSavePayload).buffer,
            saveAs: false,
          };
        },
        async exportPdf(pdfName?: string) {
          craftExportPdfCount += 1;
          return {
            name: pdfName || "document.pdf",
            bytes: new TextEncoder().encode("%PDF-1.7").buffer,
            saveAs: false,
          };
        },
        setLanguage() {
          return { appliedLive: true, requiresReload: false };
        },
        close() {},
      });
    },
  };

  const dom = new JSDOM('<div id="root"></div>', { url: "https://worklazy.test/ko/tools/office-editor/app/" });
  Object.defineProperty(dom.window, "isSecureContext", { configurable: true, value: true });
  Object.defineProperty(dom.window, "crossOriginIsolated", { configurable: true, value: true });
  dom.window.URL.createObjectURL = () => "blob:test";
  dom.window.URL.revokeObjectURL = () => {};
  dom.window.HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
    downloadedFiles.push(this.download);
  };
  let confirmCalls = 0;
  dom.window.confirm = () => {
    confirmCalls += 1;
    return true;
  };

  const savedGlobals = new Map(
    ["window", "document", "navigator", "Event", "CustomEvent", "SharedArrayBuffer", "IS_REACT_ACT_ENVIRONMENT"].map(
      (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)],
    ),
  );
  Object.defineProperty(globalThis, "window", { configurable: true, value: dom.window });
  Object.defineProperty(globalThis, "document", { configurable: true, value: dom.window.document });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: dom.window.navigator });
  Object.defineProperty(globalThis, "Event", { configurable: true, value: dom.window.Event });
  Object.defineProperty(globalThis, "CustomEvent", { configurable: true, value: dom.window.CustomEvent });
  Object.defineProperty(globalThis, "SharedArrayBuffer", { configurable: true, value: ArrayBuffer });
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

  const flush = async (ms = 25) => {
    await React.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, ms));
    });
  };

  const root = createRoot(dom.window.document.getElementById("root")!);
  try {
    await React.act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          { initialEntries: ["/ko/tools/office-editor/app/"] },
          React.createElement(OfficeEditorAppPage),
        ),
      );
    });
    await flush(50);

    assert.equal((globalThis as any).__wlHostTest.purgedLegacyCaches, 1, "purgeLegacyOfficeCaches must run once on mount");

    const lossNotice = dom.window.document.querySelector('[data-testid="office-track1-loss-notice"]');
    assert.ok(lossNotice, "loss notice must render for landscape + comment xlsx");
    assert.ok(lossNotice.textContent?.includes("메모, 인쇄 설정"));

    const switchBtn = dom.window.document.querySelector('[data-testid="office-switch-legacy"]') as HTMLButtonElement;
    assert.ok(switchBtn);
    assert.match(switchBtn.textContent ?? "", /PC 고급 편집으로 전환.*약 14 MB/);

    await React.act(async () => {
      latestBridgeOptions.onDirty(true);
    });
    assert.equal((globalThis as any).__wlHostTest.unsavedGuard, true);

    currentExportPayload = "SAVED_EDITS_PAYLOAD";
    await React.act(async () => {
      (dom.window.document.querySelector('[data-testid="office-save"]') as HTMLButtonElement).click();
    });
    await flush();
    assert.equal(markSavedCount, 1);
    assert.equal((globalThis as any).__wlHostTest.unsavedGuard, false);

    craftBootBehavior = "hold";
    await React.act(async () => {
      (dom.window.document.querySelector('[data-testid="office-switch-legacy"]') as HTMLButtonElement).click();
    });
    await flush();
    const cancelBtn = dom.window.document.querySelector('[data-testid="office-cancel-download"]') as HTMLButtonElement;
    assert.ok(cancelBtn, "cancel button must appear during Track 2 download");

    await React.act(async () => {
      cancelBtn.click();
    });
    await flush();
    assert.equal(dom.window.document.querySelector('[role="alert"]'), null);
    assert.equal(new TextDecoder().decode(await loadedFilesInTrack1.at(-1)!.arrayBuffer()), "SAVED_EDITS_PAYLOAD");

    await React.act(async () => {
      latestBridgeOptions.onDirty(true);
    });
    currentExportPayload = "UNSAVED_RECOVERY_PAYLOAD";
    craftBootBehavior = "fail";
    await React.act(async () => {
      (dom.window.document.querySelector('[data-testid="office-switch-legacy"]') as HTMLButtonElement).click();
    });
    await flush();
    assert.equal((globalThis as any).__wlHostTest.unsavedGuard, true);
    const returnBtn = dom.window.document.querySelector('[data-testid="office-return-track1"]') as HTMLButtonElement;
    const dlRecoveryBtn = dom.window.document.querySelector('[data-testid="office-download-recovery"]') as HTMLButtonElement;
    assert.ok(returnBtn && dlRecoveryBtn);

    await React.act(async () => {
      returnBtn.click();
    });
    await flush();
    assert.equal(
      dom.window.document.querySelector('[data-testid="office-toolbar-document"]')?.textContent?.includes("저장하지 않은 변경 있음"),
      true,
    );

    // Track 1 -> Track 2 -> edit/save/exportPdf -> Track 2 -> Track 1 -> Track 2 round-trip
    craftBootBehavior = "ok";
    await React.act(async () => {
      (dom.window.document.querySelector('[data-testid="office-switch-legacy"]') as HTMLButtonElement).click();
    });
    await flush();
    assert.equal(openedFilesInCraft.length, 1);
    assert.equal(openedFilesInCraft[0].app, "gridcraft");
    const firstCraftFrame = openedFilesInCraft[0].frame;

    await React.act(async () => {
      latestCraftOptions.onDirty(true);
    });
    assert.equal((globalThis as any).__wlHostTest.unsavedGuard, true);

    await React.act(async () => {
      (dom.window.document.querySelector('[data-testid="office-export-pdf"]') as HTMLButtonElement).click();
    });
    await flush();
    assert.equal(craftExportPdfCount, 1);
    assert.equal(downloadedFiles.at(-1), "report.pdf");

    currentCraftSavePayload = "CRAFT_TO_TRACK1_XLSX_BYTES";
    const confirmBefore = confirmCalls;
    await React.act(async () => {
      (dom.window.document.querySelector('[data-testid="office-switch-track1"]') as HTMLButtonElement).click();
    });
    await flush();
    assert.equal(confirmCalls, confirmBefore + 1, "Track 2 -> Track 1 must ask confirmation");
    assert.equal(new TextDecoder().decode(await loadedFilesInTrack1.at(-1)!.arrayBuffer()), "CRAFT_TO_TRACK1_XLSX_BYTES");

    currentExportPayload = "RESWITCH_TO_CRAFT_BYTES";
    await React.act(async () => {
      (dom.window.document.querySelector('[data-testid="office-switch-legacy"]') as HTMLButtonElement).click();
    });
    await flush();
    assert.equal(openedFilesInCraft.length, 2);
    assert.notEqual(openedFilesInCraft[1].frame, firstCraftFrame, "Track 2 -> Track 1 -> Track 2 must recreate a fresh iframe");
    assert.equal(new TextDecoder().decode(await openedFilesInCraft[1].file.arrayBuffer()), "RESWITCH_TO_CRAFT_BYTES");

    // Legacy .ppt automatic Track 2 entry shows DeckCraft Korean beta badge without confirmation modal
    const picker = dom.window.document.querySelector('[data-testid="office-file-picker"]') as HTMLInputElement;
    await React.act(async () => {
      latestCraftOptions.onDirty(false);
    });
    const confirmBeforeLegacy = confirmCalls;
    const pptFile = new File(["legacy-ppt"], "slides.ppt");
    await React.act(async () => {
      Object.defineProperty(picker, "files", { configurable: true, value: [pptFile] });
      picker.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    });
    await flush();
    assert.equal(confirmCalls, confirmBeforeLegacy, "desktop legacy .ppt must enter Track 2 automatically with 0 modals");
    assert.equal(openedFilesInCraft.at(-1)?.app, "deckcraft");
    const betaNotice = dom.window.document.querySelector('[data-testid="office-craft-beta-notice"]');
    assert.ok(betaNotice?.textContent?.includes("베타 · 영문 메뉴 · 한글 본문 지원"));

    // CSV in Track 1 -> uncommitted typing -> switch to Track 2 flushes and converts to .xlsx
    const csvFile = new File(["사번,이름\n00123,홍길동"], "staff.csv", { type: "text/csv" });
    nextFlushDirty = false;
    await React.act(async () => {
      Object.defineProperty(picker, "files", { configurable: true, value: [csvFile] });
      picker.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    });
    await flush();
    const csvNotice = dom.window.document.querySelector('[data-testid="office-track1-csv-notice"]');
    assert.ok(csvNotice?.textContent?.includes("CP949"));

    const flushBefore = flushStateCount;
    const exportBefore = exportBytesCount;
    nextFlushDirty = true;
    currentExportPayload = "FLUSHED_CSV_XLSX_BYTES";
    await React.act(async () => {
      (dom.window.document.querySelector('[data-testid="office-switch-legacy"]') as HTMLButtonElement).click();
    });
    await flush();
    assert.equal(flushStateCount, flushBefore + 1);
    assert.equal(exportBytesCount, exportBefore + 1);
    assert.equal(openedFilesInCraft.at(-1)?.file.name, "staff.xlsx");
    assert.equal(new TextDecoder().decode(await openedFilesInCraft.at(-1)!.file.arrayBuffer()), "FLUSHED_CSV_XLSX_BYTES");
    assert.equal((globalThis as any).__wlHostTest.unsavedGuard, true);

    // Unsupported .odp file shows explicit rejection alert
    const odpFile = new File(["unsupported"], "deck.odp");
    await React.act(async () => {
      Object.defineProperty(picker, "files", { configurable: true, value: [odpFile] });
      picker.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    });
    await flush();
    const alert = dom.window.document.querySelector('[role="alert"]');
    assert.ok(alert?.textContent?.includes(".odp(OpenDocument 프레젠테이션) 형식은 지원하지 않습니다"));
  } finally {
    await React.act(async () => {
      root.unmount();
    });
    delete (globalThis as any).__wlHostTest;
    dom.window.close();
    for (const [key, descriptor] of savedGlobals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
