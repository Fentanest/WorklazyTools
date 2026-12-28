import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import JSZip from "jszip";
import * as React from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { DOMParser } from "@xmldom/xmldom";
import { createBlankOfficeDocument, type BlankOfficeFormat } from "../../src/features/office-editor/blankOfficeDocument.ts";
import { OFFICE_CORE_ASSETS } from "../../src/features/office-editor/officeAssets.ts";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const EXPECTED_PARTS: Record<BlankOfficeFormat, string[]> = {
  docx: ["[Content_Types].xml", "_rels/.rels", "word/document.xml", "word/_rels/document.xml.rels"],
  xlsx: ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/worksheets/sheet1.xml"],
  pptx: ["[Content_Types].xml", "_rels/.rels", "ppt/presentation.xml", "ppt/slides/slide1.xml"],
};

async function loadBundled(entryRelative: string, plugins: NonNullable<Parameters<typeof build>[0]["plugins"]> = []) {
  mkdirSync(path.join(repositoryRoot, "node_modules/.cache"), { recursive: true });
  const directory = mkdtempSync(path.join(repositoryRoot, "node_modules/.cache/worklazy-office-blank-"));
  const outfile = path.join(directory, "module.mjs");
  try {
    await build({
      entryPoints: [path.join(repositoryRoot, entryRelative)],
      outfile,
      bundle: true,
      format: "esm",
      platform: "node",
      jsx: "automatic",
      alias: { "@": path.join(repositoryRoot, "src") },
      external: ["react", "react/jsx-runtime", "react-i18next", "i18next", "lucide-react", "class-variance-authority", "clsx", "tailwind-merge", "crypto", "buffer", "process", "stream"],
      define: {
        "import.meta.env.BASE_URL": '"/"',
        "import.meta.env.VITE_LOCAL_QA": "false",
        "import.meta.env.VITE_SITE_URL": '"https://worklazy.net/"',
        "import.meta.env.DEV": "false",
        "import.meta.env.PROD": "true",
      },
      banner: { js: 'import { createRequire as __wlCreateRequire } from "node:module"; const require = __wlCreateRequire(import.meta.url);' },
      plugins,
      logLevel: "silent",
    });
    return await import(pathToFileURL(outfile).href);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

for (const format of ["docx", "xlsx", "pptx"] as const) {
  test(`blank ${format} is a valid OOXML ZIP File`, async () => {
    const file = await createBlankOfficeDocument(format, "ko");
    assert.ok(file instanceof File);
    assert.match(file.name, new RegExp(`\\.${format}$`));
    const bytes = new Uint8Array(await file.arrayBuffer());
    assert.ok(bytes.byteLength > 256);
    assert.equal(bytes[0], 0x50);
    assert.equal(bytes[1], 0x4b);
    const zip = await JSZip.loadAsync(bytes);
    for (const part of EXPECTED_PARTS[format]) assert.ok(zip.file(part), `missing ${part}`);
    const contentTypes = await zip.file("[Content_Types].xml")!.async("string");
    const parsed = new DOMParser({ onError: error => { throw new Error(error); } }).parseFromString(contentTypes, "application/xml");
    assert.equal(parsed.documentElement.localName, "Types");
    const mainParts: Record<BlankOfficeFormat, { part: string; namespace: string; root: string }> = {
      docx: { part: "word/document.xml", namespace: "http://schemas.openxmlformats.org/wordprocessingml/2006/main", root: "document" },
      xlsx: { part: "xl/workbook.xml", namespace: "http://schemas.openxmlformats.org/spreadsheetml/2006/main", root: "workbook" },
      pptx: { part: "ppt/presentation.xml", namespace: "http://schemas.openxmlformats.org/presentationml/2006/main", root: "presentation" },
    };
    const expected = mainParts[format];
    const mainXml = await zip.file(expected.part)!.async("string");
    const mainRoot = new DOMParser({ onError: error => { throw new Error(error); } }).parseFromString(mainXml, "application/xml").documentElement;
    assert.equal(mainRoot.namespaceURI, expected.namespace);
    assert.equal(mainRoot.localName, expected.root);
  });
}

test("blank office document names follow the KO/EN page language and the page buttons create them", async () => {
  const expected: Record<"ko" | "en", Record<BlankOfficeFormat, string>> = {
    ko: { docx: "새 워드 문서.docx", xlsx: "새 엑셀 시트.xlsx", pptx: "새 프레젠테이션.pptx" },
    en: { docx: "New Word document.docx", xlsx: "New Excel sheet.xlsx", pptx: "New presentation.pptx" },
  };
  for (const language of ["ko", "en"] as const) {
    for (const format of ["docx", "xlsx", "pptx"] as const) {
      const file = await createBlankOfficeDocument(format, language);
      assert.equal(file.name, expected[language][format]);
      assert.ok(new Uint8Array(await file.arrayBuffer()).byteLength > 256);
    }

    const calls: Array<[BlankOfficeFormat, string]> = [];
    const opened: File[] = [];
    const blankReal = path.join(repositoryRoot, "src/features/office-editor/blankOfficeDocument.ts");
    const { OfficeEditorPage } = await loadBundled("src/features/office-editor/OfficeEditorPage.tsx", [{
      name: "office-blank-spy",
      setup(b) {
        b.onResolve({ filter: /^\.\/blankOfficeDocument$/ }, () => ({ path: "blank-spy", namespace: "office-blank-spy" }));
        b.onResolve({ filter: /^\.\/openInOfficeEditor$/ }, () => ({ path: "office-open-stub", namespace: "office-blank-spy" }));
        b.onResolve({ filter: /^\.\.\/\.\.\/i18n\/routing$/ }, () => ({ path: "routing-stub", namespace: "office-blank-spy" }));
        b.onResolve({ filter: /^react-router-dom$/ }, () => ({ path: "router-stub", namespace: "office-blank-spy" }));
        b.onResolve({ filter: /^office-real-blank$/ }, () => ({ path: blankReal }));
        b.onLoad({ filter: /.*/, namespace: "office-blank-spy" }, args => ({
          contents: args.path === "blank-spy"
            ? `import { createBlankOfficeDocument as create } from "office-real-blank";
              export async function createBlankOfficeDocument(format, language) {
                globalThis.__blankOfficeCalls.push([format, language]);
                return create(format, language);
              }`
            : args.path === "office-open-stub"
              ? `export const OFFICE_EXTENSIONS = new Set(["docx","doc","odt","xlsx","xls","ods","pptx","ppt","odp"]);
                export async function openInOfficeEditor(file) { globalThis.__openedOfficeFiles.push(file); }`
              : args.path === "routing-stub"
                ? `export const useAppLanguage = () => ${JSON.stringify(language)};
                  export const useLocalizedPath = (value) => value;`
                : `import * as React from "react";
                  export const Link = ({ to, children }) => React.createElement("a", { href: to }, children);
                  export const Navigate = () => null;
                  export const useLocation = () => ({ pathname: "/ko/tools/office-editor", search: "", hash: "", key: "test", state: null });
                  export const useParams = () => ({});`,
          loader: "js",
        }));
      },
    }]);

    const dom = new JSDOM('<div id="root"></div>', { url: `https://example.test/${language}/tools/office-editor` });
    const saved = new Map(["window", "document", "navigator", "IS_REACT_ACT_ENVIRONMENT"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    Object.defineProperty(globalThis, "window", { configurable: true, value: dom.window });
    Object.defineProperty(globalThis, "document", { configurable: true, value: dom.window.document });
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: dom.window.navigator });
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
    (globalThis as any).__blankOfficeCalls = calls;
    (globalThis as any).__openedOfficeFiles = opened;
    let reactRoot: ReturnType<typeof createRoot> | undefined;
    try {
      for (const format of ["docx", "xlsx", "pptx"] as const) {
        reactRoot = createRoot(dom.window.document.getElementById("root")!);
        await React.act(async () => reactRoot!.render(React.createElement(OfficeEditorPage)));
        await React.act(async () => {
          (dom.window.document.querySelector(`[data-testid="office-new-${format}"]`) as HTMLButtonElement).click();
          for (let attempt = 0; attempt < 100 && opened.length < calls.length; attempt += 1) {
            await new Promise(resolve => setTimeout(resolve, 0));
          }
        });
        assert.deepEqual(calls.at(-1), [format, language]);
        assert.equal(opened.at(-1)?.name, expected[language][format]);
        await React.act(async () => reactRoot!.unmount());
        reactRoot = undefined;
      }
      assert.deepEqual(calls, [["docx", language], ["xlsx", language], ["pptx", language]]);
    } finally {
      if (reactRoot) await React.act(async () => reactRoot!.unmount());
      dom.window.close();
      delete (globalThis as any).__blankOfficeCalls;
      delete (globalThis as any).__openedOfficeFiles;
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  }
});

test("officeRuntime.convertToPdf and office_thread.js exchange the real UNO conversion protocol", async () => {
  const threadPath = "src/features/office-editor/office_thread.js";
  const actualSize = statSync(threadPath).size;
  const registered = OFFICE_CORE_ASSETS.find(asset => asset.name === "office_thread.js");
  assert.ok(registered, "office_thread.js must be registered in OFFICE_CORE_ASSETS");
  assert.equal(registered.size, actualSize, "officeAssets.ts office_thread.js size must equal real file byte length");
  assert.notEqual(registered.size, 4397, "office_thread.js size must differ from legacy 4397B pin so existing browser caches re-fetch it");

  const { launchOfficeRuntime } = await loadBundled("src/features/office-editor/officeRuntime.ts");
  const expectedFilters: Array<[string, string]> = [
    ["doc", "writer_pdf_Export"],
    ["docx", "writer_pdf_Export"],
    ["odt", "writer_pdf_Export"],
    ["xls", "calc_pdf_Export"],
    ["xlsx", "calc_pdf_Export"],
    ["ods", "calc_pdf_Export"],
    ["ppt", "impress_pdf_Export"],
    ["pptx", "impress_pdf_Export"],
    ["odp", "impress_pdf_Export"],
  ];

  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: "https://example.test/" });
  const saved = new Map(["window", "document", "Module", "FS"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.defineProperty(globalThis, "window", { configurable: true, value: dom.window });
  Object.defineProperty(globalThis, "document", { configurable: true, value: dom.window.document });
  const files = new Map<string, Uint8Array>();
  const fileSystem = {
    mkdir() {},
    writeFile(filePath: string, bytes: Uint8Array) { files.set(filePath, bytes); },
    readFile(filePath: string) { return files.get(filePath)!; },
    unlink(filePath: string) { files.delete(filePath); },
  };
  (globalThis as any).FS = fileSystem;

  const stored: Array<{ url: string; filter: string }> = [];
  const makePort = () => {
    let handler: undefined | ((event: { data: any }) => void);
    const pending: any[] = [];
    return {
      get onmessage() { return handler; },
      set onmessage(next: undefined | ((event: { data: any }) => void)) {
        handler = next;
        while (pending.length) next?.({ data: pending.shift() });
      },
      deliver(data: any) { if (handler) handler({ data }); else pending.push(data); },
      postMessage(_data: any) {},
    };
  };
  const runtimePort = makePort();
  const threadPort = makePort();
  runtimePort.postMessage = (data: any) => queueMicrotask(() => threadPort.deliver(data));
  threadPort.postMessage = (data: any) => queueMicrotask(() => runtimePort.deliver(data));

  const loadedZetajs = {
    mainPort: threadPort,
    getUnoComponentContext() { return {}; },
    uno: {
      com: {
        sun: {
          star: {
            frame: {
              Desktop: {
                create() {
                  return {
                    loadComponentFromURL() {
                      return {
                        storeToURL(url: string, props: Array<{ Name: string; Value: unknown }>) {
                          const filter = props.find(prop => prop.Name === "FilterName")?.Value;
                          stored.push({ url, filter: String(filter) });
                          fileSystem.writeFile(url.replace("file://", ""), new TextEncoder().encode("%PDF-1.4\nsynthetic conversion output"));
                        },
                        dispose() {},
                      };
                    },
                  };
                },
              },
            },
            beans: {
              PropertyValue: class PropertyValue {
                Name: string;
                Value: unknown;
                constructor(init: { Name: string; Value: unknown }) {
                  this.Name = init.Name;
                  this.Value = init.Value;
                }
              },
            },
          },
        },
      },
    },
  };

  try {
    vm.runInNewContext(readFileSync(threadPath, "utf8"), { Module: { zetajs: Promise.resolve(loadedZetajs) } });
    await Promise.resolve();
    const createElement = dom.window.document.createElement.bind(dom.window.document);
    dom.window.document.createElement = ((tag: string) => {
      const element = createElement(tag);
      if (tag === "script") queueMicrotask(() => {
        (globalThis as any).Module.uno_main = Promise.resolve(runtimePort);
        (element as HTMLScriptElement).onload?.(new Event("load"));
      });
      return element;
    }) as typeof dom.window.document.createElement;

    const runtime = await launchOfficeRuntime(dom.window.document.createElement("canvas"), "https://example.test/office/");
    for (const [extension, expectedFilter] of expectedFilters) {
      const converted = await runtime.convertToPdf(new File(["synthetic"], `sample.${extension}`));
      assert.match(converted.fileName, /^sample\.pdf$/);
      assert.equal(new TextDecoder().decode(converted.bytes.subarray(0, 5)), "%PDF-");
      assert.equal(stored.pop()?.filter, expectedFilter, `convert-pdf must use ${expectedFilter} for .${extension}`);
    }
    await assert.rejects(runtime.convertToPdf(new File(["synthetic"], "sample.unknown")), /unsupported-office-format/);
  } finally {
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
