import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import vm from "node:vm";
import { MARKDOWN_ACCEPT, MARKDOWN_EXTENSIONS, MARKDOWN_MAX_BYTES } from "../../src/features/document-markdown/markdownClient.ts";
import { isSupportedMarkdownFile, selectMarkdownHandoffFiles } from "../../src/features/document-markdown/handoff.ts";

function fileOfSize(name: string, size: number) {
  const file = new File(["x"], name);
  Object.defineProperty(file, "size", { value: size });
  return file;
}

test("markdown client accepts HWP and HWPX alongside the existing document formats", () => {
  for (const extension of ["docx", "xlsx", "xls", "pptx", "pdf", "hwp", "hwpx"]) {
    assert.equal(MARKDOWN_EXTENSIONS.has(extension), true, extension);
  }
  for (const extension of ["hwp", "hwpx"]) assert.ok(MARKDOWN_ACCEPT.includes(`.${extension}`));
});

test("handoff selection accepts HWP/HWPX and filters unsupported, oversized and over-count files", () => {
  const oversized = fileOfSize("large.hwpx", MARKDOWN_MAX_BYTES + 1);
  const unsupported = new File(["x"], "legacy.doc");
  const acceptedNames = ["sample.hwp", "sample.hwpx", "sample.docx", "sample.pdf"];
  const acceptedFiles = acceptedNames.map(name => new File(["x"], name));
  const selected = selectMarkdownHandoffFiles([...acceptedFiles, oversized, unsupported]);
  assert.deepEqual(selected.accepted.map(file => file.name), acceptedNames);
  assert.deepEqual(selected.rejected.map(item => [item.file.name, item.reasonCode]), [["large.hwpx", "size"], ["legacy.doc", "format"]]);
  assert.equal(isSupportedMarkdownFile(acceptedFiles[0]), true);
  assert.equal(isSupportedMarkdownFile(oversized), false);
  assert.equal(isSupportedMarkdownFile(unsupported), false);
  const many = Array.from({ length: 21 }, (_, index) => new File(["x"], `doc-${index}.hwpx`));
  const capped = selectMarkdownHandoffFiles(many);
  assert.equal(capped.accepted.length, 20);
  assert.deepEqual(capped.rejected.map(item => item.reasonCode), ["count"]);
});

function pageHarness() {
  const values: any[] = [];
  let cursor = 0;
  let adapter: any;
  let notReceived = false;
  let dismissed = 0;
  const unsaved: Array<{ id: string; registration: any }> = [];
  const guards: Array<{ id: string; hasWork: boolean; options: any }> = [];
  const state = (initial: any) => {
    const index = cursor++;
    if (!(index in values)) values[index] = typeof initial === "function" ? initial() : initial;
    return [values[index], (next: any) => { values[index] = typeof next === "function" ? next(values[index]) : next; }];
  };
  const operation = { reset() {}, start() {}, fail() {}, succeed() {}, updateCurrent() {} };
  const component = (name: string) => name;
  const exports: any = {};
  const require = (id: string): any => {
    if (id === "react") return {
      useState: state,
      useRef: (initial: any) => state({ current: initial })[0],
      useEffect() {},
      useMemo: (factory: () => any) => factory(),
      useCallback: (callback: any) => callback,
    };
    if (id === "react/jsx-runtime") return {
      jsx: (type: any, props: any) => ({ type, props }),
      jsxs: (type: any, props: any) => ({ type, props }),
      Fragment: "Fragment",
    };
    if (id === "react-i18next") return { useTranslation: () => ({ t: (key: string) => key }) };
    if (id.endsWith("/useHandoffReceiver")) return {
      useHandoffReceiver: (_id: string, next: any) => {
        adapter = next;
        return { notReceived, result: undefined, recoveryFiles: [], dismiss() { dismissed++; notReceived = false; } };
      },
    };
    if (id.endsWith("/AppShell")) return { useMemoryHandoff: () => ({ send() {} }) };
    if (id.endsWith("/toolState")) return {
      useUnsavedWorkGuard: (id: string, hasWork: boolean, options: any) => { guards.push({ id, hasWork, options }); },
      setUnsavedWork: (id: string, registration: any) => { unsaved.push({ id, registration }); },
    };
    if (id.endsWith("/routing")) return { useAppLanguage: () => "en" };
    if (id.endsWith("/useOperationProgress")) return { useOperationProgress: () => operation };
    if (id.endsWith("/fileNameSafety")) return { createSafeFileName: (name: string) => name };
    if (id === "./markdownMetrics") return { countMarkdownLines: () => 1, estimateMarkdownTokens: () => 1 };
    if (id === "./markdownClient") return {
      MARKDOWN_EXTENSIONS, MARKDOWN_ACCEPT, MARKDOWN_MAX_BYTES,
      convertToMarkdown: async () => "# converted",
      disposeMarkdownWorker() {},
    };
    if (id === "./hwpxSample") return { createSampleHwpxFile: async () => new File(["sample"], "sample.hwpx") };
    if (id === "./handoff") return {
      buildMarkdownTextHandoffInput: () => ({ ok: false, reason: "target-unavailable" }),
      getAvailableMarkdownTextTargets: () => [],
      isSupportedMarkdownFile,
      selectMarkdownHandoffFiles,
    };
    if (id.endsWith("/MarkdownPreview")) return { MarkdownViewTabs: component("MarkdownViewTabs") };
    return new Proxy({}, { get: (_target, key) => component(String(key)) });
  };
  const environment = { exports, require, AbortController, URL, Blob, setTimeout, clearTimeout };
  vm.runInNewContext(ts.transpileModule(readFileSync("src/features/document-markdown/DocumentMarkdownPage.tsx", "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, environment);
  function render() { cursor = 0; return exports.DocumentMarkdownPage(); }
  function find(tree: any, type: string): any {
    if (!tree || typeof tree !== "object") return undefined;
    if (Array.isArray(tree)) {
      for (const child of tree) { const found = find(child, type); if (found) return found; }
      return undefined;
    }
    if (tree.type === type) return tree.props;
    const children = tree.props?.children;
    if (Array.isArray(children)) {
      for (const child of children) { const found = find(child, type); if (found) return found; }
    } else if (children && typeof children === "object") return find(children, type);
    return undefined;
  }
  return {
    render, find, adapter: () => adapter,
    setNotReceived(value: boolean) { notReceived = value; },
    unsaved: () => unsaved, guards: () => guards, dismissed: () => dismissed,
  };
}

test("DocumentMarkdownPage receives handoff files into single and batch state without auto-converting", async () => {
  const page = pageHarness();
  page.render();
  const single = new File(["hwp"], "incoming.hwp");
  const singleResult = await page.adapter().receive({ files: [single] }, { signal: new AbortController().signal });
  assert.equal(singleResult.status, "accepted");
  assert.equal(singleResult.accepted[0], single);
  let tree = page.render();
  const drop = page.find(tree, "FileDropZone");
  assert.equal(drop.files[0], single);
  assert.ok(drop.accept.includes(".hwp"));
  assert.ok(page.unsaved().some(entry => entry.id === "document-markdown" && entry.registration.hasWork === true));
  assert.equal(page.find(tree, "MarkdownViewTabs") === undefined, true);
  assert.equal(page.guards().at(-1)?.hasWork, true);

  const batchFiles = [new File(["a"], "a.hwpx"), new File(["b"], "b.pdf")];
  const batchResult = await page.adapter().receive({ files: batchFiles }, { signal: new AbortController().signal });
  assert.equal(batchResult.status, "accepted");
  tree = page.render();
  const panel = page.find(tree, "BatchConversionPanel");
  assert.equal(panel.mode, "markdown");
  assert.equal(panel.files.length, 2);
  assert.equal(panel.files[0], batchFiles[0]);
  assert.equal(page.guards().at(-1)?.hasWork, false, "batch panel owns queue protection while mounted");

  const rejectedFile = new File(["legacy"], "legacy.doc");
  const rejectedResult = await page.adapter().receive({ files: [rejectedFile] }, { signal: new AbortController().signal });
  assert.equal(rejectedResult.status, "rejected");
  assert.equal(rejectedResult.rejected[0].reasonCode, "format");

  page.setNotReceived(true);
  tree = page.render();
  const banner = page.find(tree, "UtilityNotice");
  assert.equal(Boolean(banner?.["data-handoff-recovery"]), true);

  const fresh = pageHarness();
  fresh.setNotReceived(true);
  const freshTree = fresh.render();
  assert.equal(Boolean(fresh.find(freshTree, "UtilityNotice")?.["data-handoff-recovery"]), true);
  const choose = fresh.find(freshTree, "FileDropZone").onFiles;
  choose([new File(["new"], "new.hwpx")]);
  assert.equal(fresh.dismissed(), 1);
});
