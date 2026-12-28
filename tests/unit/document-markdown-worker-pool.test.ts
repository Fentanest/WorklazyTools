import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import type { MarkdownWorkerMessage } from "../../src/features/document-markdown/markdownWorkerPool.ts";
import { MarkdownWorkerPool } from "../../src/features/document-markdown/markdownWorkerPool.ts";

async function buildMarkdownWorker(baseUrl: string) {
  return await build({
    entryPoints: ["src/features/document-markdown/markdown.worker.ts"],
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    logLevel: "silent",
    define: { "import.meta.env": JSON.stringify({ BASE_URL: baseUrl }) },
    plugins: [{
      name: "raw-python",
      setup(builder) {
        builder.onResolve({ filter: /convert\.py\?raw$/ }, () => ({ path: "convert.py", namespace: "raw" }));
        builder.onLoad({ filter: /.*/, namespace: "raw" }, () => ({ contents: "def convert_document(extension): return ''", loader: "text" }));
      },
    }],
  });
}

class FakeWorker {
  onmessage: ((event: MessageEvent<MarkdownWorkerMessage>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminated = false;
  messages: MarkdownWorkerMessage[] = [];
  transfers: Transferable[][] = [];
  terminate() { this.terminated = true; }
  postMessage(message: MarkdownWorkerMessage, transfer: Transferable[]) {
    this.messages.push(message);
    this.transfers.push(transfer);
  }
  emit(message: MarkdownWorkerMessage) { this.onmessage?.({ data: message } as MessageEvent<MarkdownWorkerMessage>); }
}

function harness() {
  const created: FakeWorker[] = [];
  const pool = new MarkdownWorkerPool(() => {
    const worker = new FakeWorker();
    created.push(worker);
    return worker as unknown as Worker;
  });
  return { pool, created };
}

test("successful conversions reuse one initialized worker with distinct request ids", async () => {
  const { pool, created } = harness();
  const first = pool.run(new ArrayBuffer(4), "docx");
  assert.equal(created.length, 1);
  assert.equal(created[0].messages[0].extension, "docx");
  created[0].emit({ id: created[0].messages[0].id, type: "progress", progress: 80, phase: "converting" });
  created[0].emit({ id: created[0].messages[0].id, type: "result", result: "# first" });
  assert.equal(await first, "# first");
  assert.equal(created[0].terminated, false);

  const second = pool.run(new ArrayBuffer(8), "xlsx");
  assert.equal(created.length, 1, "second conversion must reuse the initialized worker");
  assert.notEqual(created[0].messages[1].id, created[0].messages[0].id);
  assert.equal(created[0].messages[1].extension, "xlsx");
  assert.equal(created[0].transfers[1].length, 1);
  created[0].emit({ id: created[0].messages[1].id, type: "result", result: "| a |" });
  assert.equal(await second, "| a |");
  assert.equal(created[0].terminated, false);
});

test("a conversion error response terminates the worker and the next call creates a fresh one", async () => {
  const { pool, created } = harness();
  const first = pool.run(new ArrayBuffer(4), "pdf");
  created[0].emit({ id: created[0].messages[0].id, type: "error", code: "NO_TEXT" });
  await assert.rejects(first, (error: Error & { code?: string }) => error.code === "NO_TEXT");
  assert.equal(created[0].terminated, true);

  const second = pool.run(new ArrayBuffer(4), "docx");
  assert.equal(created.length, 2);
  created[1].emit({ id: created[1].messages[0].id, type: "result", result: "ok" });
  assert.equal(await second, "ok");
});

test("progress messages with the active id are delivered and stale ids are ignored", async () => {
  const { pool, created } = harness();
  const progress: Array<{ progress: number; phase?: string }> = [];
  const current = pool.run(new ArrayBuffer(4), "docx", { onProgress: entry => progress.push(entry) });
  const id = created[0].messages[0].id!;
  created[0].emit({ id: id + 1, type: "progress", progress: 99, phase: "stale" });
  created[0].emit({ id, type: "progress", progress: 5, phase: "runtime" });
  created[0].emit({ id, type: "progress", progress: 80, phase: "converting" });
  created[0].emit({ id, type: "result", result: "done" });
  assert.equal(await current, "done");
  assert.deepEqual(progress, [
    { progress: 5, phase: "runtime" },
    { progress: 80, phase: "converting" },
  ]);
});

test("markdown worker tags every progress step and result with the request id", async () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "wl-md-worker-"));
  const tempBaseUrl = pathToFileURL(`${tempRoot}${path.sep}`).href;
  const pyodideVersion = JSON.parse(readFileSync("node_modules/pyodide/package.json", "utf8")).version as string;
  const pyodideDir = path.join(tempRoot, "vendor", "pyodide", pyodideVersion);
  mkdirSync(pyodideDir, { recursive: true });
  writeFileSync(path.join(pyodideDir, "pyodide.mjs"), `
    export async function loadPyodide() {
      return {
        async loadPackage(names, options) {
          if (options && typeof options.messageCallback === "function") options.messageCallback("fake-package");
        },
        unpackArchive() {},
        runPython() {},
        FS: { writeFile() {}, unlink() {} },
        globals: {
          get() {
            const convert = (extension) => "# converted " + extension;
            convert.destroy = () => {};
            return convert;
          },
        },
      };
    }
  `);
  const bundle = await buildMarkdownWorker(tempBaseUrl);
  const bundlePath = path.join(tempRoot, "worker-bundle.mjs");
  writeFileSync(bundlePath, bundle.outputFiles[0].text);
  const archiveBytes = new TextEncoder().encode("fake converters archive");
  const archiveSha = createHash("sha256").update(archiveBytes).digest("hex");
  const manifest = {
    version: "0.1.8",
    pyodideVersion,
    pyodidePackages: ["fake-package"],
    bundle: { file: "converters.zip", sha256: archiveSha, bytes: archiveBytes.byteLength },
  };

  const globals = globalThis as Record<string, unknown>;
  const savedSelf = globals.self;
  const savedFetch = globals.fetch;
  const messages: MarkdownWorkerMessage[] = [];
  const worker = {
    location: { origin: tempBaseUrl, href: `${tempBaseUrl}worker.js` },
    postMessage: (value: MarkdownWorkerMessage) => messages.push(structuredClone(value)),
    onmessage: null as null | ((event: MessageEvent<MarkdownWorkerMessage>) => Promise<void>),
  };
  globals.self = worker;
  globals.fetch = async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/vendor/markitdown/0.1.8/manifest.json")) return Response.json(manifest);
    if (url.endsWith("/vendor/markitdown/0.1.8/converters.zip")) return new Response(archiveBytes);
    throw new Error(`unexpected fetch: ${url}`);
  };
  try {
    await import(pathToFileURL(bundlePath).href);
    assert.equal(typeof worker.onmessage, "function");
    worker.location.origin = "null";

    messages.length = 0;
    await worker.onmessage!({ data: { id: 42, buffer: new ArrayBuffer(4), extension: "docx" } } as MessageEvent<MarkdownWorkerMessage>);
    assert.deepEqual(messages, [
      { id: 42, type: "progress", progress: 5, phase: "runtime" },
      { id: 42, type: "progress", progress: 20, phase: "packages" },
      { id: 42, type: "progress", progress: 35, phase: "packages" },
      { id: 42, type: "progress", progress: 60, phase: "packages" },
      { id: 42, type: "progress", progress: 80, phase: "converting" },
      { id: 42, type: "result", result: "# converted docx" },
    ]);

    messages.length = 0;
    await worker.onmessage!({ data: { id: 43, buffer: new ArrayBuffer(4), extension: "docx" } } as MessageEvent<MarkdownWorkerMessage>);
    assert.deepEqual(messages, [
      { id: 43, type: "progress", progress: 80, phase: "converting" },
      { id: 43, type: "result", result: "# converted docx" },
    ]);
  } finally {
    globals.self = savedSelf;
    globals.fetch = savedFetch;
    rmSync(tempRoot, { recursive: true, force: true });
  }
  assert.equal(existsSync(tempRoot), false, "temporary worker bundle directory is removed");
});

test("markdown worker tags the runtime failure response with the request id", async () => {
  const bundle = await buildMarkdownWorker("/");
  const globals = globalThis as Record<string, unknown>;
  const savedSelf = globals.self;
  const savedFetch = globals.fetch;
  const messages: MarkdownWorkerMessage[] = [];
  const worker = {
    location: { origin: "https://worker.test", href: "https://worker.test/assets/markdown.worker.js" },
    postMessage: (value: MarkdownWorkerMessage) => messages.push(structuredClone(value)),
    onmessage: null as null | ((event: MessageEvent<MarkdownWorkerMessage>) => Promise<void>),
  };
  globals.self = worker;
  globals.fetch = async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/manifest.json")) return new Response("missing", { status: 404 });
    throw new Error(`unexpected fetch: ${url}`);
  };
  try {
    await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);
    assert.equal(typeof worker.onmessage, "function");
    for (const id of [42, 43]) {
      messages.length = 0;
      await worker.onmessage!({ data: { id, buffer: new ArrayBuffer(4), extension: "docx" } } as MessageEvent<MarkdownWorkerMessage>);
      assert.deepEqual(messages, [
        { id, type: "progress", progress: 5, phase: "runtime" },
        { id, type: "error", code: "RUNTIME_UNAVAILABLE" },
      ]);
    }
  } finally {
    globals.self = savedSelf;
    globals.fetch = savedFetch;
  }
});

test("abort and worker runtime errors terminate the pooled worker", async () => {
  const { pool, created } = harness();
  const controller = new AbortController();
  const aborted = pool.run(new ArrayBuffer(4), "docx", { signal: controller.signal });
  controller.abort();
  await assert.rejects(aborted, (error: Error) => error.name === "AbortError");
  assert.equal(created[0].terminated, true);

  const failed = pool.run(new ArrayBuffer(4), "docx");
  created[1].onerror?.({ preventDefault() {} } as ErrorEvent);
  await assert.rejects(failed, (error: Error & { code?: string }) => error.code === "RUNTIME_UNAVAILABLE");
  assert.equal(created[1].terminated, true);

  const beforeDispose = created.length;
  pool.dispose();
  assert.equal(created.length, beforeDispose);
  const afterDispose = pool.run(new ArrayBuffer(4), "docx");
  assert.equal(created.length, beforeDispose + 1);
  created[beforeDispose].emit({ id: created[beforeDispose].messages[0].id, type: "result", result: "recovered" });
  assert.equal(await afterDispose, "recovered");
});
