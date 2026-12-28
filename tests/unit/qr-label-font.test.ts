import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import * as React from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { PDFDocument } from "pdf-lib";

import coverageInput from "../../scripts/assets/qr-label-font/noto-cjk-sans-2.004-ksx1001-v1/coverage.json" with { type: "json" };
import {
  createQrLabelFontLoader,
  qrCoverageSet,
  qrLabelFontAssets,
  selectQrLabelFont,
} from "../../src/features/qr-studio/qrLabelFont.ts";
import { createQrLabelPdf } from "../../src/features/qr-studio/qrLabelPdf.ts";
import { QrLabelFontInitError } from "../../src/features/qr-studio/qrLabelFont.ts";

const coverage = qrCoverageSet(coverageInput);
const repositoryRoot = path.resolve(import.meta.dirname, "../..");

test("QR font coverage schema is exact, sorted and includes the ellipsis", () => {
  assert.ok(coverage);
  assert.equal(coverage.size, 3_394);
  assert.ok(coverage.has(0x2026));
  const valid = structuredClone(coverageInput) as typeof coverageInput;
  const malformed: unknown[] = [
    null,
    [],
    { ...valid, extra: true },
    { ...valid, schema: 2 },
    { ...valid, snapshot: "other" },
    { ...valid, codepoints: valid.codepoints.slice(1) },
    { ...valid, codepoints: [...valid.codepoints.slice(0, -1), valid.codepoints.at(-2)] },
    { ...valid, codepoints: [...valid.codepoints.slice(0, 20), 0xd800, ...valid.codepoints.slice(21)] },
    { ...valid, codepoints: valid.codepoints.filter((value) => value !== 0x2026).concat(0x10ffff).sort((a, b) => a - b) },
  ];
  malformed.forEach((value) => assert.equal(qrCoverageSet(value), undefined));
});

test("QR labels require coverage for both original and NFC text", async () => {
  assert.equal(await selectQrLabelFont([], undefined, coverage), "subset");
  assert.equal(await selectQrLabelFont([{ title: "한글 라벨 … café", description: "₩12,000" }], undefined, coverage), "subset");
  assert.equal(await selectQrLabelFont([{ title: "똠", description: "" }], undefined, coverage), "full");
  assert.equal(await selectQrLabelFont([{ title: "똠", description: "" }], undefined, coverage), "full", "NFC must reject a composed syllable outside the subset");
  assert.equal(await selectQrLabelFont([{ title: "e\u0301", description: "" }], undefined, coverage), "full", "original combining marks must not be hidden by NFC");
  assert.equal(await selectQrLabelFont([{ title: "😀", description: "" }], undefined, coverage), "full");
  assert.equal(await selectQrLabelFont([{ title: "漢", description: "" }], undefined, coverage), "full");
});

test("all 11,172 modern Hangul syllables select subset exactly when their NFD and NFC forms are covered", async () => {
  assert.ok(coverage);
  let expectedSubset = 0;
  for (let codepoint = 0xac00; codepoint <= 0xd7a3; codepoint += 1) {
    const syllable = String.fromCodePoint(codepoint);
    const expected = coverage.has(codepoint) ? "subset" : "full";
    if (expected === "subset") expectedSubset += 1;
    assert.equal(
      await selectQrLabelFont([{ title: syllable.normalize("NFD"), description: "" }], undefined, coverage),
      expected,
      `U+${codepoint.toString(16).toUpperCase()}`,
    );
  }
  assert.equal(expectedSubset, 2_350);
});

test("coverage scanning yields at the 8,192-codepoint boundary and observes abort", async () => {
  const controller = new AbortController();
  const originalNow = performance.now;
  let clock = 0;
  Object.defineProperty(performance, "now", { configurable: true, value: () => (clock += 9) });
  const pending = selectQrLabelFont([{ title: "가".repeat(8_192), description: "" }], controller.signal, coverage);
  controller.abort();
  await assert.rejects(pending, (error) => error instanceof Error && error.name === "AbortError");
  Object.defineProperty(performance, "now", { configurable: true, value: originalNow });
});

test("font loader validates size and SHA, caches at most the two named assets, and supports an omitted signal", async () => {
  await withAssetMocks(async ({ requests }) => {
    const loader = createQrLabelFontLoader("/base/", "https://example.test");
    const subset = await loader.load("subset");
    const full = await loader.load("full");
    assert.equal(subset.bytes.byteLength, qrLabelFontAssets.subset.size);
    assert.equal(full.bytes.byteLength, qrLabelFontAssets.full.size);
    assert.equal((await loader.load("subset")).bytes, subset.bytes);
    assert.equal((await loader.load("full")).bytes, full.bytes);
    assert.deepEqual(requests, [
      `https://example.test/base/${qrLabelFontAssets.subset.path}`,
      `https://example.test/base/${qrLabelFontAssets.full.path}`,
    ]);
  });
});

test("every subset asset failure falls back once to full and failed subset bytes are never cached", async () => {
  for (const failure of ["http", "network", "body", "empty", "truncated", "html", "sha"] as const) {
    await withAssetMocks(async ({ requests, setFailure }) => {
      setFailure("subset", failure);
      const loader = createQrLabelFontLoader("/", "https://example.test");
      assert.equal((await loader.acquire("subset")).kind, "full", failure);
      assert.equal((await loader.acquire("subset")).kind, "full", failure);
      assert.deepEqual(requests.map((url) => new URL(url).pathname), [
        `/${qrLabelFontAssets.subset.path}`,
        `/${qrLabelFontAssets.full.path}`,
        `/${qrLabelFontAssets.subset.path}`,
      ], failure);
    });
  }
});

test("full asset failure and failure of both assets do not retry", async () => {
  await withAssetMocks(async ({ requests, setFailure }) => {
    setFailure("full", "http");
    const loader = createQrLabelFontLoader("/", "https://example.test");
    await assert.rejects(loader.load("full"));
    assert.equal(requests.length, 1);
  });
  await withAssetMocks(async ({ requests, setFailure }) => {
    setFailure("subset", "sha");
    setFailure("full", "network");
    const loader = createQrLabelFontLoader("/", "https://example.test");
    await assert.rejects(loader.acquire("subset"));
    assert.equal(requests.length, 2);
  });
});

test("abort and dispose prevent stale fetch or digest completion from reviving cache", async () => {
  const controller = new AbortController();
  await withAssetMocks(async ({ requests, deferBody, releaseBody }) => {
    deferBody();
    const loader = createQrLabelFontLoader("/", "https://example.test");
    const pending = loader.load("subset", controller.signal);
    await new Promise((resolve) => setImmediate(resolve));
    controller.abort();
    releaseBody();
    await assert.rejects(pending, (error) => error instanceof Error && error.name === "AbortError");
    assert.equal(requests.length, 1);
  });

  await withAssetMocks(async ({ requests, deferDigest, releaseDigest }) => {
    deferDigest();
    const loader = createQrLabelFontLoader("/", "https://example.test");
    const pending = loader.load("subset");
    await new Promise((resolve) => setImmediate(resolve));
    loader.dispose();
    releaseDigest();
    await assert.rejects(pending, (error) => error instanceof Error && error.name === "AbortError");
    assert.equal(requests.length, 1);
  });
});

test("only font registration or embedding failures cross the typed font-init boundary", async () => {
  await assert.rejects(
    createQrLabelPdf([], "a4", new ArrayBuffer(0)),
    (error) => error instanceof QrLabelFontInitError,
  );
  const compressed = fs.readFileSync(new URL(
    "../../scripts/assets/qr-label-font/noto-cjk-sans-2.004-ksx1001-v1/NotoSansKR-Regular.ksx1001.otf.gz",
    import.meta.url,
  ));
  const font = gunzipSync(compressed);
  const exactFont = font.buffer.slice(font.byteOffset, font.byteOffset + font.byteLength);
  const metadataPdf = await createQrLabelPdf([], "a4", exactFont);
  const metadataDocument = await PDFDocument.load(await metadataPdf.arrayBuffer(), { updateMetadata: false });
  assert.match(metadataDocument.getProducer() ?? "", /pdf-lib/u);
  assert.match(metadataDocument.getCreator() ?? "", /pdf-lib/u);
  assert.ok(metadataDocument.getCreationDate() instanceof Date);
  assert.ok(metadataDocument.getModificationDate() instanceof Date);
  await assert.rejects(
    createQrLabelPdf([{ png: new Blob(["not a png"]), title: "한글", description: "" }], "a4", exactFont),
    (error) => !(error instanceof QrLabelFontInitError),
  );
});

const PDF_BUTTON = "features:qr.bulk.results.pdf";
const PREPARING_BUTTON = "features:qr.bulk.results.preparing";
const ZIP_BUTTON = "features:qr.bulk.results.zip";
const GENERATE_BUTTON = "primary";
const CANCEL_BUTTON = "features:qr.bulk.run.cancel";

test("QrBulkPanel disables PDF export while generation is busy and enables it after completion", async () => {
  const panel = await mountQrPanel();
  const rasterGate = deferred<void>();
  panel.control.raster.generate = async (payload: string) => {
    if (payload === "2") await rasterGate.promise;
    return new Blob(["png"], { type: "image/png" });
  };
  try {
    await panel.upload(new File(["synthetic"], "labels.csv", { type: "text/csv" }));
    await panel.click(GENERATE_BUTTON);
    await waitForCondition(() => panel.button(GENERATE_BUTTON)?.disabled === true && Boolean(panel.button(CANCEL_BUTTON)));
    assert.equal(panel.query('[data-testid="operation-progress"]')?.getAttribute("data-status"), "running");
    assert.ok(panel.query('[data-testid="qr-bulk-results"]'), "results appear as rows finish while generation is busy");
    assert.equal(panel.button(PDF_BUTTON)?.disabled, true, "PDF export must stay disabled while generation is busy");

    rasterGate.resolve();
    await waitForCondition(() => panel.query('[data-testid="operation-progress"]')?.getAttribute("data-status") === "success");
    assert.equal(panel.button(PDF_BUTTON)?.disabled, false);
  } finally {
    rasterGate.resolve();
    await panel.close();
  }
});

test("QrBulkPanel keeps a new PDF export lease when an older ZIP export finally fails", async () => {
  const panel = await mountQrPanel();
  const oldZipGate = deferred<void>();
  const pdfGate = deferred<Blob>();
  panel.control.zip.add = async () => { await oldZipGate.promise; throw new Error("delayed old ZIP failure"); };
  panel.control.pdf = async () => pdfGate.promise;
  try {
    await panel.upload(new File(["synthetic"], "labels.csv", { type: "text/csv" }));
    await panel.click(GENERATE_BUTTON);
    await waitForCondition(() => panel.button(PDF_BUTTON)?.disabled === false);

    await panel.click(ZIP_BUTTON);
    assert.equal(pdfButton(panel)?.disabled, true, "PDF export is disabled while ZIP owns the lease");
    await panel.upload(new File(["synthetic"], "replacement.csv", { type: "text/csv" }));
    await panel.click(GENERATE_BUTTON);
    await waitForCondition(() => pdfButton(panel)?.disabled === false);

    await panel.click(PDF_BUTTON);
    assert.equal(pdfButton(panel)?.disabled, true, "new PDF export owns the lease");
    oldZipGate.resolve();
    await waitForCondition(() => panel.control.zip.finished);
    assert.equal(pdfButton(panel)?.disabled, true, "older ZIP finally must not release the newer PDF lease");
    assert.equal(panel.query('[role="alert"]'), null);

    pdfGate.resolve(new Blob(["pdf"]));
    await waitForCondition(() => panel.control.downloads.some(([name]) => name === "worklazy-qr-labels-a4.pdf") && pdfButton(panel)?.disabled === false);
    assert.equal(panel.query('[role="alert"]'), null);
  } finally {
    oldZipGate.resolve();
    pdfGate.resolve(new Blob(["pdf"]));
    await panel.close();
  }
});

for (const branch of ["abort", "error"] as const) {
  test(`QrBulkPanel ${branch} invalidates export and clears result storage`, async () => {
    const panel = await mountQrPanel();
    const pdfGate = deferred<Blob>();
    const nextGate = deferred<Blob>();
    panel.control.pdf = async () => pdfGate.promise;
    try {
      await panel.upload(new File(["synthetic"], "labels.csv", { type: "text/csv" }));
      await panel.click(GENERATE_BUTTON);
      await waitForCondition(() => pdfButton(panel)?.disabled === false);
      await panel.click(PDF_BUTTON);
      await waitForCondition(() => panel.control.pdfCalls === 1);
      assert.equal(panel.control.fontDisposals, 0);

      panel.control.raster.generate = async (payload: string) => payload === "2"
        ? nextGate.promise
        : new Blob(["png"], { type: "image/png" });
      if (branch === "error") panel.control.manifest = async () => { throw new Error("manifest-failed"); };
      await panel.upload(new File(["synthetic"], "next.csv", { type: "text/csv" }));
      const clearsBeforeRun = panel.control.storageClears;
      await panel.click(GENERATE_BUTTON);
      await waitForCondition(() => Boolean(panel.button(CANCEL_BUTTON)));
      if (branch === "abort") {
        panel.control.raster.stop = () => nextGate.reject(new DOMException("Aborted", "AbortError"));
        await panel.click(CANCEL_BUTTON);
      } else {
        await React.act(async () => {
          nextGate.resolve(new Blob(["png"], { type: "image/png" }));
          await nextGate.promise;
          await new Promise(resolve => setTimeout(resolve, 0));
        });
      }
      await waitForCondition(() => panel.query('[role="listitem"]') === null && pdfButton(panel) === undefined);
      assert.ok(panel.control.fontDisposals > 0, "active export must be invalidated on run abort/error");
      assert.ok(panel.control.storageClears > clearsBeforeRun, "result storage must be cleared on run abort/error");
      assert.equal(panel.control.downloads.length, 0, "a stale PDF must not be downloaded");
      await React.act(async () => {
        pdfGate.resolve(new Blob(["late pdf"]));
        await new Promise(resolve => setTimeout(resolve, 0));
      });
      assert.equal(panel.control.downloads.length, 0);
    } finally {
      nextGate.resolve(new Blob(["png"], { type: "image/png" }));
      pdfGate.resolve(new Blob(["pdf"]));
      await panel.close();
    }
  });
}

test("QrBulkPanel final task yield lets queued UI cleanup block a completed PDF Blob", async () => {
  const panel = await mountQrPanel();
  try {
    await panel.upload(new File(["synthetic"], "labels.csv", { type: "text/csv" }));
    await panel.click(GENERATE_BUTTON);
    await waitForCondition(() => pdfButton(panel)?.disabled === false);
    panel.control.pdf = async () => {
      setTimeout(() => {
        void panel.control.zone.onFiles!([new File(["synthetic"], "replacement.csv", { type: "text/csv" })]);
      }, 0);
      return new Blob(["completed pdf"]);
    };
    await panel.click(PDF_BUTTON);
    await waitForCondition(() => panel.control.fontDisposals >= 1 && panel.button(GENERATE_BUTTON)?.disabled === false);
    assert.equal(panel.control.pdfCalls, 1);
    assert.equal(panel.control.downloads.length, 0, "completed PDF must not download after queued cleanup");
    assert.equal(panel.query('[role="alert"]'), null);
    assert.equal(panel.button(CANCEL_BUTTON), undefined);
    await panel.click(GENERATE_BUTTON);
    await waitForCondition(() => pdfButton(panel)?.disabled === false);
    assert.equal(panel.control.pdfCalls, 1);
    assert.equal(panel.query('[role="alert"]'), null);
  } finally {
    await panel.close();
  }
});

test("QrBulkPanel cleanup preserves replacement storage while old clear and PDF finish late", async () => {
  const panel = await mountQrPanel();
  const oldClear = deferred<void>();
  const oldPdf = deferred<Blob>();
  let clearRequests = 0;
  panel.control.clearStorage = index => {
    clearRequests += 1;
    return index === 0 && clearRequests === 1 ? oldClear.promise : undefined;
  };
  try {
    await panel.upload(new File(["synthetic"], "labels.csv", { type: "text/csv" }));
    await panel.click(GENERATE_BUTTON);
    await waitForCondition(() => pdfButton(panel)?.disabled === false);
    assert.equal(panel.control.storages.length, 1);
    panel.control.pdf = async () => oldPdf.promise;
    await panel.click(PDF_BUTTON);
    await waitForCondition(() => panel.control.pdfCalls === 1);

    let pendingUpload!: Promise<void>;
    await React.act(async () => {
      pendingUpload = panel.control.zone.onFiles!([new File(["synthetic"], "pending.csv", { type: "text/csv" })]);
      await Promise.resolve();
    });
    await waitForCondition(() => panel.control.storageClears === 1);
    assert.equal(panel.control.storages[0].clears, 1);
    assert.equal(panel.control.storages.length, 1);

    await panel.upload(new File(["synthetic"], "replacement.csv", { type: "text/csv" }));
    await panel.click(GENERATE_BUTTON);
    await waitForCondition(() => pdfButton(panel)?.disabled === false);
    assert.equal(panel.control.storages.length, 2);
    assert.equal(panel.control.storageClears, 1);
    assert.equal(panel.control.storages[1].clears, 0);

    await React.act(async () => {
      oldClear.resolve();
      await pendingUpload;
    });
    assert.equal(panel.control.storages.length, 2);
    assert.equal(panel.control.storageClears, 1);
    assert.equal(panel.control.storages[1].clears, 0);

    await React.act(async () => {
      oldPdf.resolve(new Blob(["late pdf"]));
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    assert.equal(panel.control.downloads.length, 0, "late old PDF must not download");
    assert.equal(panel.query('[role="alert"]'), null);
    assert.equal(panel.control.storages[1].clears, 0);

    panel.control.pdf = async () => new Blob(["new pdf"]);
    await panel.click(PDF_BUTTON);
    await waitForCondition(() => panel.control.downloads.some(([name]) => name === "worklazy-qr-labels-a4.pdf"));
    assert.equal(panel.control.downloads.length, 1);
    assert.equal(await panel.control.downloads[0][1].text(), "new pdf");
    assert.ok(panel.control.storages[1].reads > 0, "replacement storage serves the new export");
    assert.equal(panel.control.storages[1].clears, 0);
    assert.equal(panel.control.storageClears, 1);
    assert.equal(panel.query('[role="alert"]'), null);
  } finally {
    oldClear.resolve();
    oldPdf.resolve(new Blob(["old pdf"]));
    await panel.close();
  }
});

function pdfButton(panel: Awaited<ReturnType<typeof mountQrPanel>>) {
  return panel.button(PDF_BUTTON) ?? panel.button(PREPARING_BUTTON);
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function waitForCondition(condition: () => boolean) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (condition()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error("Timed out waiting for QrBulkPanel state.");
}

interface QrPanelControl {
  zone: { onFiles?: (files: File[]) => void | Promise<void> };
  buttons: Array<{ label: string; disabled: boolean; onClick?: () => void }>;
  downloads: Array<[string, Blob]>;
  storages: Array<{ writes: Array<[string, Blob]>; reads: number; clears: number }>;
  clearStorage: (index: number) => void | Promise<void>;
  fontDisposals: number;
  storageClears: number;
  pdfCalls: number;
  zip: { finished: boolean; add: (...args: any[]) => Promise<void>; close: () => Promise<void>; discard: () => Promise<void>; getData: () => Promise<Blob> };
  pdf: (...args: any[]) => Promise<Blob>;
  manifest: (...args: any[]) => Promise<Uint8Array>;
  raster: { generate: (payload: string) => Promise<Blob>; stop: () => void };
}

async function mountQrPanel() {
  fs.mkdirSync(path.join(repositoryRoot, "node_modules/.cache"), { recursive: true });
  const directory = fs.mkdtempSync(path.join(repositoryRoot, "node_modules/.cache/worklazy-qr-panel-"));
  const outfile = path.join(directory, "qr-panel.mjs");
  const control: QrPanelControl = {
    zone: {}, buttons: [], downloads: [], storages: [], clearStorage: async () => undefined, fontDisposals: 0, storageClears: 0, pdfCalls: 0,
    zip: {
      finished: false,
      add: async () => undefined,
      close: async () => undefined,
      discard: async () => undefined,
      getData: async () => new Blob(["zip"], { type: "application/zip" }),
    },
    pdf: async () => new Blob(["pdf"]),
    manifest: async () => new Uint8Array([80, 75]),
    raster: {
      generate: async (payload: string) => { void payload; return new Blob(["png"], { type: "image/png" }); },
      stop: () => {},
    },
  };
  const stubs: Record<string, string> = {
    "qr:../spreadsheet-core/inputAdapter.ts": `export const parseSpreadsheetInput = async () => ({
      sheets: [{ name: "Sheet1", rowCount: 3, columnCount: 2, cells: [
        { sourceRow: 1, sourceColumn: 1, value: "ID" }, { sourceRow: 1, sourceColumn: 2, value: "Label" },
        { sourceRow: 2, sourceColumn: 1, value: "1" }, { sourceRow: 2, sourceColumn: 2, value: "First" },
        { sourceRow: 3, sourceColumn: 1, value: "2" }, { sourceRow: 3, sourceColumn: 2, value: "Second" },
      ] }],
    });`,
    "qr:./qrBulkStorage.ts": `export const inspectQrBulkStorage = async () => ({ kind: "opfs", availableBytes: 1000000000 });
      export const createQrBulkResultStorage = async () => {
        const storage = { writes: [], reads: 0, clears: 0,
          write: async (key, blob) => { storage.writes.push([key, blob]); },
          read: async (key) => {
            storage.reads += 1;
            const found = storage.writes.find(([name]) => name === key);
            if (!found) throw new Error("missing stored result");
            return found[1];
          },
          clear: async () => {
            storage.clears += 1;
            globalThis.__qrPanel.storageClears += 1;
            await globalThis.__qrPanel.clearStorage(globalThis.__qrPanel.storages.indexOf(storage));
          },
        };
        globalThis.__qrPanel.storages.push(storage);
        return storage;
      };`,
    "qr:./qrBulkClient.ts": `export class QrBulkRasterError extends Error {}
      export const createQrBulkRasterClient = async () => ({
        generate: payload => globalThis.__qrPanel.raster.generate(payload),
        stop: () => globalThis.__qrPanel.raster.stop(),
      });`,
    "qr:./qrLabelFont.ts": `export class QrLabelFontInitError extends Error {}
      export const selectQrLabelFont = async () => "subset";
      export const createQrLabelFontLoader = () => ({
        acquire: async () => ({ kind: "subset", bytes: new ArrayBuffer(1) }),
        load: async () => ({ kind: "full", bytes: new ArrayBuffer(1) }),
        evict() {}, dispose() { globalThis.__qrPanel.fontDisposals += 1; },
      });`,
    "qr:./qrLabelPdf.ts": `export const createQrLabelPdf = async (...args) => {
      globalThis.__qrPanel.pdfCalls += 1;
      return globalThis.__qrPanel.pdf(...args);
    };`,
    "qr:@zip.js/zip.js": `export class BlobWriter { constructor(type) { this.type = type; } async getData() { return globalThis.__qrPanel.zip.getData(); } }`,
    "qr:../../utils/zipArchive.ts": `export const createIncrementalZipArchiveWriter = () => ({
      add: (...args) => globalThis.__qrPanel.zip.add(...args),
      close: () => globalThis.__qrPanel.zip.close(),
      discard: () => { globalThis.__qrPanel.zip.finished = true; return globalThis.__qrPanel.zip.discard(); },
    });`,
    "qr:../../utils/blobDownload.ts": 'export const downloadBlob = (blob, name) => globalThis.__qrPanel.downloads.push([name, blob]);',
    "qr:../../utils/xlsxReport.ts": 'export const writeXlsxReport = (...args) => globalThis.__qrPanel.manifest(...args);',
    "qr:react-i18next": 'export const useTranslation = () => { globalThis.__qrPanel.buttons = []; return { t: key => key, i18n: { language: "ko" } }; };',
    "qr:../../components/FileDropProvider": 'import * as React from "react"; export const FileInput = props => React.createElement("input", props);',
    "qr:../../components/OperationProgress": 'import * as React from "react"; export const OperationProgress = ({ status, message }) => React.createElement("div", { "data-testid": "operation-progress", "data-status": status, "data-message": message });',
    "qr:../../components/ui": `import * as React from "react";
      export const FileDropZone = props => { globalThis.__qrPanel.zone.onFiles = props.onFiles; return React.createElement("div", { "data-testid": "drop-zone" }); };
      export const SectionCard = ({ children }) => React.createElement("div", null, children);
      export const ToggleRow = () => null;
      export const formatBytes = value => String(value);
      export const PrimaryButton = ({ children, onClick, disabled }) => {
        globalThis.__qrPanel.buttons = globalThis.__qrPanel.buttons.filter(button => button.label !== "primary");
        globalThis.__qrPanel.buttons.push({ label: "primary", disabled, onClick });
        return React.createElement("button", { "data-testid": "qr-primary", disabled, onClick }, children);
      };`,
    "qr:../../components/ui/button": `import * as React from "react";
      const labelOf = node => typeof node === "string" ? node : Array.isArray(node) ? node.map(labelOf).find(Boolean) || "" : "";
      export const Button = ({ children, onClick, disabled }) => {
        const label = labelOf(children);
        globalThis.__qrPanel.buttons = globalThis.__qrPanel.buttons.filter(button => button.label !== label);
        globalThis.__qrPanel.buttons.push({ label, disabled, onClick });
        return React.createElement("button", { disabled, onClick }, children);
      };`,
  };
  (globalThis as any).__qrPanel = control;
  let dom: JSDOM | undefined;
  let reactRoot: ReturnType<typeof createRoot> | undefined;
  let saved: Map<string, PropertyDescriptor | undefined> | undefined;
  try {
    await build({
      entryPoints: [path.join(repositoryRoot, "src/features/qr-studio/QrBulkPanel.tsx")],
      outfile,
      bundle: true,
      format: "esm",
      platform: "node",
      jsx: "automatic",
      alias: { "@": path.join(repositoryRoot, "src") },
      external: ["react", "react/jsx-runtime", "lucide-react", "clsx", "tailwind-merge", "class-variance-authority", "crypto", "buffer", "process", "stream"],
      define: { "import.meta.env.BASE_URL": '"/"' },
      banner: { js: 'import { createRequire as __wlCreateRequire } from "node:module"; const require = __wlCreateRequire(import.meta.url);' },
      plugins: [{
        name: "qr-panel-stubs",
        setup(b) {
          b.onResolve({ filter: /.*/ }, args => stubs[`qr:${args.path}`] ? { path: `qr:${args.path}`, namespace: "qr-stub" } : null);
          b.onLoad({ filter: /.*/, namespace: "qr-stub" }, args => ({ contents: stubs[args.path], loader: "js" }));
        },
      }],
      logLevel: "silent",
    });
    const { QrBulkPanel } = await import(pathToFileURL(outfile).href);
    dom = new JSDOM('<div id="root"></div>', { url: "https://example.test/ko/tools/qr-studio/bulk" });
    saved = new Map(["window", "document", "navigator", "IS_REACT_ACT_ENVIRONMENT"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    Object.defineProperty(globalThis, "window", { configurable: true, value: dom.window });
    Object.defineProperty(globalThis, "document", { configurable: true, value: dom.window.document });
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: dom.window.navigator });
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
    reactRoot = createRoot(dom.window.document.getElementById("root")!);
    await React.act(async () => reactRoot!.render(React.createElement(QrBulkPanel)));
    const query = (selector: string) => dom!.window.document.querySelector(selector) as HTMLElement | null;
    return {
      control,
      query,
      button: (label: string) => control.buttons.find(button => button.label === label),
      async upload(file: File) {
        assert.ok(control.zone.onFiles);
        await React.act(async () => { await control.zone.onFiles!([file]); });
      },
      async click(label: string) {
        const button = control.buttons.find(item => item.label === label);
        assert.ok(button && !button.disabled, `${label} button must be enabled`);
        await React.act(async () => { button.onClick?.(); await new Promise(resolve => setTimeout(resolve, 0)); });
      },
      async close() {
        await React.act(async () => reactRoot!.unmount());
        dom!.window.close();
        delete (globalThis as any).__qrPanel;
        for (const [key, descriptor] of saved!) {
          if (descriptor) Object.defineProperty(globalThis, key, descriptor);
          else Reflect.deleteProperty(globalThis, key);
        }
        fs.rmSync(directory, { recursive: true, force: true });
      },
    };
  } catch (error) {
    if (reactRoot) await React.act(async () => reactRoot!.unmount()).catch(() => {});
    dom?.window.close();
    delete (globalThis as any).__qrPanel;
    if (saved) for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    fs.rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

type Failure = "http" | "network" | "body" | "empty" | "truncated" | "html" | "sha";

async function withAssetMocks(
  run: (control: {
    requests: string[];
    setFailure: (kind: "subset" | "full", failure: Failure) => void;
    deferBody: () => void;
    releaseBody: () => void;
    deferDigest: () => void;
    releaseDigest: () => void;
  }) => Promise<void>,
) {
  const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  const cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  const requests: string[] = [];
  const failures = new Map<"subset" | "full", Failure>();
  let bodyDeferred: Promise<void> | undefined;
  let releaseBody = () => {};
  let digestDeferred: Promise<void> | undefined;
  let releaseDigest = () => {};
  const bytesByKind = {
    subset: new ArrayBuffer(qrLabelFontAssets.subset.size),
    full: new ArrayBuffer(qrLabelFontAssets.full.size),
  };

  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    value: async (input: URL | RequestInfo) => {
      const url = String(input);
      requests.push(url);
      const kind = url.endsWith(qrLabelFontAssets.subset.path) ? "subset" : "full";
      const failure = failures.get(kind);
      if (failure === "network") throw new TypeError("network");
      return {
        ok: failure !== "http",
        async arrayBuffer() {
          if (bodyDeferred) await bodyDeferred;
          if (failure === "body") throw new TypeError("body");
          if (failure === "empty") return new ArrayBuffer(0);
          if (failure === "truncated" || failure === "html") return new ArrayBuffer(13);
          return bytesByKind[kind];
        },
      };
    },
  });
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: {
      subtle: {
        async digest(_algorithm: string, data: BufferSource) {
          if (digestDeferred) await digestDeferred;
          const kind = data.byteLength === qrLabelFontAssets.subset.size ? "subset" : "full";
          const hash = failures.get(kind) === "sha" ? "00".repeat(32) : qrLabelFontAssets[kind].sha256;
          return Uint8Array.from(hash.match(/../g)!, (byte) => Number.parseInt(byte, 16)).buffer;
        },
      },
    },
  });

  try {
    await run({
      requests,
      setFailure(kind, failure) {
        failures.set(kind, failure);
      },
      deferBody() {
        bodyDeferred = new Promise<void>((resolve) => {
          releaseBody = resolve;
        });
      },
      releaseBody() {
        releaseBody();
      },
      deferDigest() {
        digestDeferred = new Promise<void>((resolve) => {
          releaseDigest = resolve;
        });
      },
      releaseDigest() {
        releaseDigest();
      },
    });
  } finally {
    if (fetchDescriptor) Object.defineProperty(globalThis, "fetch", fetchDescriptor);
    else Reflect.deleteProperty(globalThis, "fetch");
    if (cryptoDescriptor) Object.defineProperty(globalThis, "crypto", cryptoDescriptor);
    else Reflect.deleteProperty(globalThis, "crypto");
  }
}
