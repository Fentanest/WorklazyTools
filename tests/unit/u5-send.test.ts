import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import * as React from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { fileAccepts, acceptsFile } from "../../src/app/fileAccepts.ts";
import { validateHandoff, stageHandoff, claimHandoff, cancelStagedHandoff } from "../../src/app/memoryHandoff.ts";
import { relatedToolsFor } from "../../src/app/relatedTools.ts";

const cases = ["image-to-pdf", "pdf-to-image", "pdf-to-document"] as const;
test("Send-to receivers bind the canonical converter path and exact count limits", () => {
  for (const receiverId of cases) {
    const definition = fileAccepts[receiverId];
    assert.deepEqual(definition.paths, [`/tools/pdf-converter/${receiverId}`]); assert.equal(definition.kind, "inspection");
    const file = new File([], receiverId === "image-to-pdf" ? "generated.PNG" : "generated.PDF");
    for (const count of [0, 1, 2, 50, 51]) {
      const value = { receiverId, entryPath: definition.paths[0], files: Array(count).fill(file), origin: "generated" as const, source: "unit" };
      assert.equal(validateHandoff(value), count > 0 && count <= definition.max ? null : "count");
    }
    assert.equal(validateHandoff({ receiverId, entryPath: "/tools/pdf-converter", files: [file], origin: "user-input", source: "unit" }), "destination");
  }
});
test("image-to-pdf and image receivers accept JPG, PNG, and WebP inputs", () => {
  for (const extension of ["jpg", "jpeg", "png", "webp"]) assert.equal(acceptsFile("image-to-pdf", new File([], `result.${extension.toUpperCase()}`)), true);
  const webp = new File([], "result.webp", { type: "image/webp" });
  assert.equal(validateHandoff({ receiverId: "image-to-pdf", entryPath: "/tools/pdf-converter/image-to-pdf", files: [webp], origin: "generated", source: "image-studio" }), null);
  for (const id of ["image-edit", "image-batch", "image-privacy"] as const) assert.equal(acceptsFile(id, webp), true);
  for (const sourcePath of ["src/features/image-studio/editor/LibraryImageEditor.tsx", "src/features/image-studio/ImageStudioPage.tsx"]) {
    const source = fs.readFileSync(sourcePath, "utf8");
    assert.equal(source.includes("image-send-webp-reason"), false, sourcePath);
    assert.equal(/destination\s*===\s*['"]pdf['"]\s*&&\s*(?:actualFormat|outputFormat|intent\.outputFormat)\s*===\s*['"]webp['"]/.test(source), false, sourcePath);
  }
});
test("converter tokens carry identity only and cannot be claimed by another receiver", () => {
  for (const receiverId of cases) {
    const entryPath = fileAccepts[receiverId].paths[0], text = "synthetic private bytes";
    const token = stageHandoff({ receiverId, entryPath, files: [new File([text], receiverId === "image-to-pdf" ? "input.png" : "input.pdf")], origin: "user-input", source: "unit" });
    assert.deepEqual(Object.keys(token).sort(), ["id", "nonce"]); assert.ok(!JSON.stringify(token).includes(text));
    assert.equal(claimHandoff(token, "pdf-organize", entryPath), null); cancelStagedHandoff(token);
    assert.equal(claimHandoff(token, receiverId, entryPath), null);
  }
});
test("related canonical links include the implemented follow-on image workflows", () => {
  assert.ok(relatedToolsFor("/tools/image-studio").includes("/tools/pdf-converter/image-to-pdf"));
  assert.ok(relatedToolsFor("/tools/image-privacy").includes("/tools/image-studio"));
  assert.ok(relatedToolsFor("/tools/pdf-converter").includes("/tools/image-studio"));
});

const repositoryRoot = path.resolve(import.meta.dirname, "../..");
type HandoffConfig = { id: string; options: { kind: string; invalidate: () => void; receive: (...args: any[]) => any } };

async function loadPanel(receiverId: (typeof cases)[number], configs: HandoffConfig[], zone: { onFiles?: (files: File[]) => void | Promise<void> }) {
  const componentFile = receiverId === "pdf-to-document" ? "PdfConvertPanel" : "PdfImagePanel";
  fs.mkdirSync(path.join(repositoryRoot, "node_modules/.cache"), { recursive: true });
  const directory = fs.mkdtempSync(path.join(repositoryRoot, "node_modules/.cache/worklazy-u5-send-"));
  const outfile = path.join(directory, "panel.mjs");
  const stubs: Record<string, string> = {
    "u5:../../app/useHandoffReceiver": `export function useHandoffReceiver(id, options) {
      globalThis.__u5HandoffConfigs.push({ id, options });
      return { notReceived: false, result: undefined, recoveryFiles: [], dismiss() {} };
    }`,
    "u5:../../components/AppShell": 'export const useMemoryHandoff = () => ({ reason: undefined, send() {} });',
    "u5:../../i18n/routing": 'export const useAppLanguage = () => "ko";',
    "u5:../../i18n/featureMessages": 'export const featureMessage = (_language, key) => key;',
    "u5:react-i18next": 'export const useTranslation = () => ({ t: (key) => key, i18n: { language: "ko" } });',
    "u5:../../components/ui": `import * as React from "react";
      const data = (props) => Object.fromEntries(Object.entries(props).filter(([key]) => key.startsWith("data-")));
      export const FileDropZone = (props) => { globalThis.__u5Zone.onFiles = props.onFiles; return React.createElement("div", { "data-testid": "drop-zone" }); };
      export const FileList = ({ files, onRemove }) => React.createElement("div", { "data-testid": "input-list" }, files.map(file => React.createElement("button", { key: file.name, "data-testid": "remove-input", onClick: onRemove }, file.name)));
      export const SectionCard = ({ children, ...props }) => React.createElement("div", data(props), children);
      export const SegmentedControl = () => null;
      export const PrimaryButton = ({ children, onClick, disabled, ...props }) => {
        globalThis.__u5Zone.primary = { onClick, disabled };
        return React.createElement("button", { ...data(props), onClick, disabled }, children);
      };`,
    "u5:../../components/UtilitySurface": `import * as React from "react";
      export const UtilityField = ({ children }) => React.createElement("div", null, children);
      export const UtilityInput = (props) => React.createElement("input", props);
      export const UtilityNotice = ({ children }) => React.createElement("div", null, children);
      export const UtilitySelect = (props) => React.createElement("select", props);`,
    "u5:../../components/ui/button": `import * as React from "react";
      export const Button = ({ children, onClick, disabled, ...props }) => React.createElement("button", { ...Object.fromEntries(Object.entries(props).filter(([key]) => key.startsWith("data-"))), onClick, disabled }, children);`,
    "u5:../../components/ui/card": `import * as React from "react";
      export const Card = ({ children }) => React.createElement("div", null, children);`,
    "u5:../../components/OperationProgress": 'export const OperationProgress = () => null;',
    "u5:../../components/PostActionRetentionBar": 'export const PostActionRetentionBar = () => null;',
    "u5:../../components/DirectEntryNotice": 'export const DirectEntryConfirmation = () => null; export const DirectEntryNotice = () => null;',
    "u5:../../utils/heicDecode.ts": `export class HeicUnsupportedError extends Error { constructor() { super("HEIC_UNSUPPORTED"); } }
      export const isHeicFile = () => false;
      export const decodeHeicToFile = async (file) => file;`,
    "u5:./imageInput.ts": `export class ImageInputError extends Error { constructor(stage) { super("image-input-error"); this.stage = stage; } }
      export const ownImage = async (file) => ({ file, metadata: { width: 10, height: 10, format: "png" } });`,
    "u5:./imageRaster.ts": 'export const rasterImage = async () => new Blob(["png"], { type: "image/png" });',
    "u5:sortablejs": 'export default class Sortable { static create() { return { destroy() {}, option() {} }; } constructor() {} destroy() {} option() {} }',
    "u5:jszip": 'export default { loadAsync: async () => ({ files: { "page-1.png": { dir: false, async async() { return new Uint8Array([1]); } } } }) };',
    "u5:./PdfThumbnail": 'export const PdfThumbnail = () => null;',
    "u5:./pdfPreview": `export const inspectPdf = async () => ({ pageCount: 2 });
      export const releasePdf = async () => {};
      export const parsePageRange = () => undefined;
      export const pdfToImageArchive = async () => ({ blob: new Blob(["zip"], { type: "application/zip" }), fileName: "pages.zip" });`,
    "u5:./pdfUi": `import * as React from "react";
      export const PdfError = () => null;
      export const PdfDownloadCard = ({ result }) => React.createElement("div", { "data-testid": "pdf-download" }, result.fileName);
      export const normalizeOutputName = (name) => name;
      export function useDownloadResult() {
        const [result, setResult] = React.useState(undefined);
        return { result, clearResult: () => setResult(undefined), makeResult: setResult,
          makeBlobResult: (blob, fileName, warnings) => setResult({ blob, fileName, warnings, url: "blob:synthetic" }) };
      }`,
    "u5:./pdfConversionCore": 'export const convertPdfDocument = async () => ({ blob: new Blob(["docx"]), fileName: "converted.docx", warnings: [] });',
    "u5:./pdfWorkerClient": 'export const imagesToPdf = async () => ({ buffer: new Uint8Array([37, 80, 68, 70]), fileName: "images.pdf", mimeType: "application/pdf" });',
    "u5:../conversion-batch/BatchConversionPanel": 'export const BatchConversionPanel = () => null;',
    "u5:./pdfConvertDirect": `import * as React from "react";
      export const pdfConvertDirty = () => false;
      export const usePdfConvert = () => ({ state: "idle" });`,
    "u5:./pdfConvertDirectLifecycle": 'export const usePdfConvert = () => ({});',
  };
  (globalThis as any).__u5HandoffConfigs = configs;
  (globalThis as any).__u5Zone = zone;
  try {
    await build({
      entryPoints: [path.join(repositoryRoot, `src/features/pdf-editor/${componentFile}.tsx`)],
      outfile,
      bundle: true,
      format: "esm",
      platform: "node",
      jsx: "automatic",
      alias: { "@": path.join(repositoryRoot, "src") },
      external: ["react", "react/jsx-runtime", "react-dom", "react-dom/client", "lucide-react", "clsx", "tailwind-merge", "class-variance-authority", "crypto", "buffer", "process", "stream"],
      define: {
        "import.meta.env.BASE_URL": '"/"',
        "import.meta.env.VITE_SITE_URL": '"https://worklazy.net/"',
        "import.meta.env.VITE_LOCAL_QA": "false",
        "import.meta.env.DEV": "false",
        "import.meta.env.PROD": "true",
      },
      banner: { js: 'import { createRequire as __wlCreateRequire } from "node:module"; const require = __wlCreateRequire(import.meta.url);' },
      plugins: [{
        name: "u5-panel-stubs",
        setup(b) {
          b.onResolve({ filter: /.*/ }, args => stubs[`u5:${args.path}`] ? { path: `u5:${args.path}`, namespace: "u5-stub" } : null);
          b.onLoad({ filter: /.*/, namespace: "u5-stub" }, args => ({ contents: stubs[args.path], loader: "js" }));
        },
      }],
      logLevel: "silent",
    });
    return await import(pathToFileURL(outfile).href);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function withPanel(receiverId: (typeof cases)[number], run: (context: {
  configs: HandoffConfig[];
  query: (selector: string) => HTMLElement | null;
  input: (files: File[]) => Promise<void>;
  convert: () => Promise<void>;
}) => Promise<void>) {
  const configs: HandoffConfig[] = [];
  const zone: { onFiles?: (files: File[]) => void | Promise<void> } = {};
  const module = await loadPanel(receiverId, configs, zone);
  const component = receiverId === "pdf-to-document" ? module.PdfConvertPanel : module.PdfImagePanel;
  const dom = new JSDOM('<div id="root"></div>', { url: `https://example.test/ko/tools/pdf-converter/${receiverId}` });
  (dom.window as any).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  (dom.window.URL as any).createObjectURL = () => "blob:synthetic";
  (dom.window.URL as any).revokeObjectURL = () => {};
  const saved = new Map(["window", "document", "navigator", "IS_REACT_ACT_ENVIRONMENT"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.defineProperty(globalThis, "window", { configurable: true, value: dom.window });
  Object.defineProperty(globalThis, "document", { configurable: true, value: dom.window.document });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: dom.window.navigator });
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
  const reactRoot = createRoot(dom.window.document.getElementById("root")!);
  const query = (selector: string) => dom.window.document.querySelector(selector) as HTMLElement | null;
  try {
    await React.act(async () => reactRoot.render(React.createElement(component, receiverId === "pdf-to-document" ? {} : { direction: receiverId })));
    await run({
      configs,
      query,
      async input(files: File[]) {
        await React.act(async () => { await zone.onFiles?.(files); });
      },
      async convert() {
        const primary = zone.primary;
        assert.ok(primary && !primary.disabled, `convert action missing for ${receiverId}`);
        await React.act(async () => { primary.onClick(); await new Promise(resolve => setTimeout(resolve, 0)); });
      },
    });
  } finally {
    await React.act(async () => reactRoot.unmount());
    delete (globalThis as any).__u5HandoffConfigs;
    delete (globalThis as any).__u5Zone;
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

for (const receiverId of cases) test(`${receiverId}: registered useHandoffReceiver invalidate preserves existing inputs and outputs`, async () => {
  await withPanel(receiverId, async ({ configs, query, input, convert }) => {
    const config = configs.find(item => item.id === receiverId);
    assert.ok(config, `${receiverId} must register its own handoff receiver`);
    assert.equal(config.options.kind, "inspection");
    const source = receiverId === "image-to-pdf" ? new File(["png"], "input.png", { type: "image/png" }) : new File(["%PDF-1.4"], "input.pdf", { type: "application/pdf" });
    await input([source]);
    await convert();
    assert.ok(query('[data-testid="input-list"]') || query('[data-testid="pdf-image-result-grid"]') || query('[data-testid="pdf-download"]'));
    assert.ok(query('[data-testid="pdf-download"]'), `${receiverId} must show its generated download result`);
    const beforeInput = query('[data-testid="input-list"]')?.textContent;
    const beforeDownload = query('[data-testid="pdf-download"]')?.textContent;
    await React.act(async () => { config.options.invalidate(); });
    assert.equal(query('[data-testid="pdf-download"]')?.textContent, beforeDownload, `${receiverId} download must survive an unrelated invalidate`);
    assert.equal(query('[data-testid="input-list"]')?.textContent, beforeInput, `${receiverId} input must survive an unrelated invalidate`);
  });
});
