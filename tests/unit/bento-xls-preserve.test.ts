import assert from "node:assert/strict";
import fsSync from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const root = path.resolve(import.meta.dirname, "../..");

const sampleOleBytes = fsSync.readFileSync(path.join(root, "tests/fixtures/document-converters/sample.xls"));

function oleFile(name: string) {
  return new File([sampleOleBytes], name);
}

function transpile(filePath: string) {
  const source = fsSync.readFileSync(filePath, "utf8").replaceAll("import.meta.env", '({ BASE_URL: "/" })');
  return ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

function resolveRelative(fromDir: string, specifier: string) {
  const base = path.resolve(fromDir, specifier);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.mjs`, path.join(base, "index.ts")]) {
    if (fsSync.existsSync(candidate) && fsSync.statSync(candidate).isFile()) return candidate;
  }
  throw new Error(`Cannot resolve ${specifier} from ${fromDir}`);
}

interface LoadOptions {
  overrides?: Record<string, unknown>;
  globals?: Record<string, unknown>;
}

function loadTranspiled(entry: string, options: LoadOptions = {}) {
  const cache = new Map<string, unknown>();
  const overrides = options.overrides ?? {};
  const loadFile = (filePath: string): unknown => {
    if (cache.has(filePath)) return cache.get(filePath);
    const module = { exports: {} as Record<string, unknown> };
    cache.set(filePath, module.exports);
    const require = (specifier: string) => {
      if (specifier in overrides) return overrides[specifier];
      if (specifier.startsWith(".")) return loadFile(resolveRelative(path.dirname(filePath), specifier));
      throw new Error(`Unexpected module ${specifier}`);
    };
    const code = transpile(filePath);
    vm.runInNewContext(code, {
      module, exports: module.exports, require, console,
      setTimeout, clearTimeout, queueMicrotask,
      crypto: globalThis.crypto,
      URL, URLSearchParams, TextDecoder, TextEncoder, Response, Headers, Blob, File,
      AbortController, DOMException, SharedArrayBuffer, Error,
      ...options.globals,
    }, { filename: filePath });
    return module.exports;
  };
  return loadFile(resolveRelative(root, entry)) as Record<string, unknown>;
}

test("BentoOfficeLoader.convert xlsx requests xlsx output, verifies ZIP magic, and waits for worker cleanup", async () => {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const output = Uint8Array.of(0x50, 0x4b, 0x03, 0x04, 1, 2, 3);
  class FakeWorkerBrowserConverter {
    isReady() { return true; }
    async convert(...args: unknown[]) {
      calls.push({ method: "convert", args });
      return { data: output };
    }
  }
  const { BentoOfficeLoader } = loadTranspiled("src/features/pdf-converter/bentoOfficeLoader.ts", {
    overrides: {
      "@matbee/libreoffice-converter/browser": { WorkerBrowserConverter: FakeWorkerBrowserConverter },
      "../../lib/chunkedAssetLoader": { ChunkedAssetError: Error, fetchChunkedAssetBytes: async () => { throw new Error("unused"); }, sha256Hex: async () => "" },
    },
    globals: { window: { setTimeout, clearTimeout } },
  }) as any;
  const loader = new BentoOfficeLoader("https://test/vendor/libreoffice-converter/2.3.1/", () => {});
  const converter = new FakeWorkerBrowserConverter();
  const pings: string[] = [];
  (converter as any).sendMessage = async (type: string) => { pings.push(type); return { type: "ready" }; };
  loader.converter = converter;
  const file = oleFile("legacy.xls");
  const bytes = await loader.convert(file, "xlsx");
  assert.deepEqual([...bytes], [...output]);
  assert.equal(calls.length, 1);
  assert.equal((calls[0].args[1] as any).outputFormat, "xlsx");
  assert.equal((calls[0].args[1] as any).inputFormat, "xls");
  assert.equal(calls[0].args[2], "legacy.xls");
  assert.deepEqual(pings, ["worklazy-ping"]);

  (converter as any).convert = async () => ({ data: Uint8Array.of(0x11, 0x22, 0x33, 0x44) });
  await assert.rejects(() => loader.convert(file, "xlsx"), (error: any) => {
    assert.equal(error.message, "office-convert-verification-failed");
    assert.equal(error.recoverable, true);
    return true;
  });
});

test("BentoOfficeLoader marks file conversion failures recoverable only when the worker stays alive", async () => {
  const { BentoOfficeLoader } = loadTranspiled("src/features/pdf-converter/bentoOfficeLoader.ts", {
    overrides: {
      "@matbee/libreoffice-converter/browser": { WorkerBrowserConverter: class {} },
      "../../lib/chunkedAssetLoader": { ChunkedAssetError: Error, fetchChunkedAssetBytes: async () => { throw new Error("unused"); }, sha256Hex: async () => "" },
    },
    globals: { window: { setTimeout, clearTimeout } },
  }) as any;
  const file = oleFile("broken.xls");

  const aliveLoader = new BentoOfficeLoader("https://test/", () => {});
  const aliveConverter: any = {
    isReady: () => true,
    convert: async () => { throw Object.assign(new Error("load failed"), { code: "LOAD_FAILED" }); },
    sendMessage: async () => ({ type: "ready" }),
  };
  aliveLoader.converter = aliveConverter;
  await assert.rejects(() => aliveLoader.convert(file, "xlsx"), (error: any) => {
    assert.equal(error.message, "convert-failed");
    assert.equal(error.recoverable, true);
    return true;
  });

  const deadLoader = new BentoOfficeLoader("https://test/", () => {});
  const deadConverter: any = {
    isReady: () => true,
    convert: async () => { throw Object.assign(new Error("load failed"), { code: "LOAD_FAILED" }); },
    sendMessage: async () => { throw new Error("worker gone"); },
  };
  deadLoader.converter = deadConverter;
  await assert.rejects(() => deadLoader.convert(file, "xlsx"), (error: any) => {
    assert.equal(error.message, "convert-failed");
    assert.equal(error.recoverable, false);
    return true;
  });

  const cleanupLoader = new BentoOfficeLoader("https://test/", () => {});
  const cleanupConverter: any = {
    isReady: () => true,
    convert: async () => ({ data: Uint8Array.of(0x50, 0x4b, 0x03, 0x04) }),
    sendMessage: async () => { throw new Error("cleanup timeout"); },
  };
  cleanupLoader.converter = cleanupConverter;
  await assert.rejects(() => cleanupLoader.convert(file, "xlsx"), (error: any) => {
    assert.equal(error.message, "office-operation-timeout");
    assert.equal(error.recoverable, false);
    return true;
  });

  const abortLoader = new BentoOfficeLoader("https://test/", () => {});
  const abortConverter: any = {
    isReady: () => true,
    convert: async () => { throw new DOMException("Cancelled", "AbortError"); },
    sendMessage: async () => ({ type: "ready" }),
  };
  abortLoader.converter = abortConverter;
  await assert.rejects(() => abortLoader.convert(file, "xlsx"), (error: any) => {
    assert.equal(error.name, "AbortError");
    return true;
  });
});

function loadOfficeClient(
  onCreate?: (loader: any) => void,
  windowTimers: { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout } = { setTimeout, clearTimeout },
) {
  const instances: any[] = [];
  class FakeBentoOfficeLoader {
    convertError: unknown;
    initError: unknown;
    bytes = Uint8Array.of(0x50, 0x4b, 0x03, 0x04, 1);
    disposed = false;
    progress: ((value: number, detail?: any) => void) | undefined;
    convertFormats: string[] = [];
    constructor(_base: string, _report: (value: number, detail?: any) => void) {
      instances.push(this);
      onCreate?.(this);
    }
    setProgress(progress: (value: number, detail?: any) => void) { this.progress = progress; }
    async initialize() { if (this.initError) throw this.initError; }
    async convert(_file: File, outputFormat: string) {
      this.convertFormats.push(outputFormat);
      if (this.convertError) throw this.convertError;
      this.progress?.(93, { phase: "converting" });
      return this.bytes;
    }
    dispose() { this.disposed = true; }
  }
  class FakeBentoConvertError extends Error {
    readonly recoverable: boolean;
    constructor(message: string, recoverable: boolean) {
      super(message);
      this.name = "BentoConvertError";
      this.recoverable = recoverable;
    }
  }
  const client = loadTranspiled("src/features/pdf-converter/officePdfClient.ts", {
    overrides: { "./bentoOfficeLoader": { BentoOfficeLoader: FakeBentoOfficeLoader, BentoConvertError: FakeBentoConvertError } },
    globals: {
      crossOriginIsolated: true,
      location: { origin: "https://test" },
      window: windowTimers,
    },
  }) as any;
  return { client, instances };
}

function createVirtualWindowTimers() {
  let nowMs = 0;
  let nextId = 1;
  const scheduled = new Map<number, { dueMs: number; callback: () => void }>();
  return {
    timers: {
      setTimeout: ((callback: (...args: unknown[]) => void, delay = 0, ...args: unknown[]) => {
        const id = nextId++;
        scheduled.set(id, {
          dueMs: nowMs + Math.max(0, Number(delay) || 0),
          callback: () => callback(...args),
        });
        return id as unknown as ReturnType<typeof setTimeout>;
      }) as typeof setTimeout,
      clearTimeout: ((id?: ReturnType<typeof setTimeout>) => {
        if (id !== undefined) scheduled.delete(Number(id));
      }) as typeof clearTimeout,
    },
    async advanceBy(deltaMs: number) {
      const targetMs = nowMs + deltaMs;
      while (true) {
        let nextTimerId: number | undefined;
        let nextDueMs = Infinity;
        for (const [id, item] of scheduled) {
          if (item.dueMs <= targetMs && item.dueMs < nextDueMs) {
            nextDueMs = item.dueMs;
            nextTimerId = id;
          }
        }
        if (nextTimerId === undefined) break;
        const entry = scheduled.get(nextTimerId)!;
        scheduled.delete(nextTimerId);
        nowMs = entry.dueMs;
        entry.callback();
        await new Promise((resolve) => setImmediate(resolve));
      }
      nowMs = targetMs;
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

test("convertOfficeXlsx keeps a live worker after recoverable conversion failure and releases it on demand", async () => {
  const file = oleFile("report.xls");
  const progress: Array<{ value: number; detail?: any }> = [];
  const failure = Object.assign(new Error("convert-failed"), { recoverable: true });
  const { client, instances } = loadOfficeClient((loader) => { loader.convertError = failure; });
  assert.equal(client.hasActiveOfficeSession(), false);
  await assert.rejects(
    () => client.convertOfficeXlsx(file, new AbortController().signal, (value: number, detail: any) => progress.push({ value, detail })),
    (error: any) => error.message === "convert-failed" && error.recoverable === true,
  );
  assert.equal(instances.length, 1);
  assert.equal(instances[0].disposed, false);
  assert.equal(client.hasActiveOfficeSession(), true);
  assert.match(progress[0].detail.phase, /converting/);
  instances[0].convertError = undefined;
  const converted = await client.convertOfficeXlsx(file, new AbortController().signal, () => {});
  assert.equal(instances.length, 1);
  assert.deepEqual([...converted.bytes], [...instances[0].bytes]);
  assert.equal(converted.fileName, "report.xlsx");
  assert.equal(instances[0].convertFormats.at(-1), "xlsx");
  client.releaseOfficePdfSession();
  assert.equal(instances[0].disposed, true);
  assert.equal(client.hasActiveOfficeSession(), false);
});

test("convertOfficeXlsx resets the session on AbortError, timeout, and cleanup failure", async () => {
  const file = oleFile("broken.xls");
  for (const [label, failure, expectedName] of [
    ["AbortError", new DOMException("Cancelled", "AbortError"), "AbortError"],
    ["timeout", Object.assign(new Error("office-operation-timeout"), { recoverable: false }), "office-operation-timeout"],
    ["cleanup failure", Object.assign(new Error("office-convert-verification-failed"), { recoverable: false }), "office-convert-verification-failed"],
  ] as const) {
    const { client, instances } = loadOfficeClient((loader) => { loader.convertError = failure; });
    await assert.rejects(
      () => client.convertOfficeXlsx(file, new AbortController().signal, () => {}),
      (error: any) => {
        assert.equal(error.name === "Error" ? error.message : error.name, expectedName, label);
        return true;
      },
    );
    assert.equal(instances.length, 1, label);
    assert.equal(instances[0].disposed, true, `${label} must dispose the worker session`);
    assert.equal(client.hasActiveOfficeSession(), false, label);
  }
});

test("convertOfficeXlsx forwards download byte progress and phase details", async () => {
  const detailEvents: Array<{ value: number; detail?: any }> = [];
  const { client, instances } = loadOfficeClient((loader) => {
    loader.initialize = async () => {
      loader.progress?.(10, { phase: "downloading", loaded: 1000, total: 5000, fileNumber: 1, fileCount: 2 });
      loader.progress?.(60, { phase: "initializing" });
    };
  });
  const file = oleFile("legacy.xls");
  const result = await client.convertOfficeXlsx(file, new AbortController().signal, (value: number, detail: any) => detailEvents.push({ value, detail }));
  assert.equal(result.fileName, "legacy.xlsx");
  assert.equal(detailEvents[0].value, 10);
  assert.equal(detailEvents[0].detail.phase, "downloading");
  assert.equal(detailEvents[0].detail.loaded, 1000);
  assert.equal(detailEvents[0].detail.total, 5000);
  assert.equal(detailEvents[0].detail.fileNumber, 1);
  assert.equal(detailEvents[0].detail.fileCount, 2);
  assert.equal(detailEvents.some((event) => event.detail?.phase === "initializing"), true);
  assert.equal(detailEvents.some((event) => event.detail?.phase === "converting" && event.value === 93), true);
  assert.equal(instances[0].convertFormats.at(-1), "xlsx");
  client.releaseOfficePdfSession();
});

test("convertOfficePdf and convertOfficeXlsx succeed when loader.convert takes 35s and still enforce 180s session timeout", async () => {
  const pdfClock = createVirtualWindowTimers();
  const pdfBytes = Uint8Array.of(0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37);
  const { client: pdfClient, instances: pdfInstances } = loadOfficeClient((loader) => {
    loader.bytes = pdfBytes;
    loader.convert = async (_file: File, outputFormat: string) => {
      loader.convertFormats.push(outputFormat);
      return await new Promise<Uint8Array>((resolve) => {
        pdfClock.timers.setTimeout(() => resolve(loader.bytes), 35_000);
      });
    };
  }, pdfClock.timers);

  const pptxFile = new File([Uint8Array.of(0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4)], "deck-130-slides.pptx");
  let pdfSettled = false;
  const pdfPromise = pdfClient.convertOfficePdf(pptxFile, new AbortController().signal, () => {}).finally(() => {
    pdfSettled = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  await pdfClock.advanceBy(31_000);
  assert.equal(pdfSettled, false, "convertOfficePdf must not abort at 30s");
  await pdfClock.advanceBy(4_000);
  const pdfResult = await pdfPromise;
  assert.equal(pdfResult.fileName, "deck-130-slides.pdf");
  assert.deepEqual([...pdfResult.bytes], [...pdfBytes]);
  assert.equal(pdfInstances[0].disposed, false);
  pdfClient.releaseOfficePdfSession();

  const xlsxClock = createVirtualWindowTimers();
  const { client: xlsxClient, instances: xlsxInstances } = loadOfficeClient((loader) => {
    loader.convert = async (_file: File, outputFormat: string) => {
      loader.convertFormats.push(outputFormat);
      return await new Promise<Uint8Array>((resolve) => {
        xlsxClock.timers.setTimeout(() => resolve(loader.bytes), 35_000);
      });
    };
  }, xlsxClock.timers);

  let xlsxSettled = false;
  const xlsxPromise = xlsxClient.convertOfficeXlsx(oleFile("large.xls"), new AbortController().signal, () => {}).finally(() => {
    xlsxSettled = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  await xlsxClock.advanceBy(31_000);
  assert.equal(xlsxSettled, false, "convertOfficeXlsx must not abort at 30s");
  await xlsxClock.advanceBy(4_000);
  const xlsxResult = await xlsxPromise;
  assert.equal(xlsxResult.fileName, "large.xlsx");
  assert.deepEqual([...xlsxResult.bytes], [...xlsxInstances[0].bytes]);

  xlsxInstances[0].convert = () => new Promise<Uint8Array>(() => {});
  const hungPromise = xlsxClient.convertOfficeXlsx(oleFile("stalled.xls"), new AbortController().signal, () => {});
  const hungAssertion = assert.rejects(hungPromise, (error: any) => {
    assert.equal(error.message, "office-operation-timeout");
    return true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  await xlsxClock.advanceBy(180_000);
  await hungAssertion;
  assert.equal(xlsxInstances[0].disposed, true, "180s session timeout must dispose hung worker session");
});
