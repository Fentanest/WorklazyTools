import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";

type CommandMockResult = { ok: true } | { ok: false; reason: string; message?: string } | Error;

function loadHwpPage(
  language: "ko" | "en",
  printResult: CommandMockResult,
  newDocResult: CommandMockResult = { ok: true },
) {
  const dom = new JSDOM("<div id='root'></div>", { url: `https://example.test/${language}/tools/hwp-editor` });
  const saved = new Map(["window", "document", "IS_REACT_ACT_ENVIRONMENT"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })) {
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const locale = JSON.parse(readFileSync(`src/locales/${language}/features.json`, "utf8")).hwpEditor;
  const t = (key: string) => locale[key.replace(/^hwpEditor\./, "")] ?? key;
  const i18n = { t, resolvedLanguage: language };
  const progressEvents: Array<{ kind: "start" | "succeed" | "fail"; message: string }> = [];
  const progress = {
    status: "idle",
    message: "",
    logs: [],
    start(message: string) { this.status = "running"; this.message = message; progressEvents.push({ kind: "start", message }); },
    succeed(message: string) { this.status = "success"; this.message = message; progressEvents.push({ kind: "succeed", message }); },
    fail(message: string) { this.status = "error"; this.message = message; progressEvents.push({ kind: "fail", message }); },
    reset() { this.status = "idle"; this.message = ""; },
  };
  const commands: Array<{ id: string; options?: Record<string, unknown> }> = [];
  const forwarded = new Set(["role", "aria-live", "className", "id", "tabIndex"]);
  const box = ({ children, ...props }: any) => React.createElement("div", Object.fromEntries(Object.entries(props).filter(([key]) => key.startsWith("data-") || forwarded.has(key))), children);
  const stub = new Proxy({}, { get: () => () => null });
  const context = vm.createContext({ exports: {}, DOMException, window: dom.window, require: (id: string) => {
    if (id === "react") return React;
    if (id === "react/jsx-runtime") return jsx;
    if (id === "lucide-react") return stub;
    if (id === "./editorInputWait") return { parseRhwpUserInputWaitMessage: () => null, focusEditorDialog() {}, scrollEditorIntoViewIfNeeded: () => false, waitingMessageKeyForKind: () => "hwpEditor.waitingEditorInput" };
    if (id === "react-i18next") return { useTranslation: () => ({ t, i18n }) };
    if (id === "../../app/fileAccepts") return { acceptsFile: () => false };
    if (id === "../../app/useHandoffReceiver") return { useHandoffReceiver: () => ({ recoveryFiles: [], dismiss() {} }) };
    if (id === "../../app/toolState") return { setUnsavedWork() {}, useUnsavedWorkGuard() {} };
    if (id === "../../hooks/useOperationProgress") return { useOperationProgress: () => progress };
    if (id === "../../i18n/routing") return { useAppLanguage: () => language };
    if (id === "../../config/rhwp") return { getRhwpStudioUrl: () => "/studio" };
    if (id === "../../lib/utils") return { cn: () => "" };
    if (id === "../../components/AppShell") return { useFocusMode: () => () => {} };
    if (id === "@rhwp/editor") return { createEditor: async () => ({
      element: dom.window.document.createElement("iframe"),
      commands: { execute: async (cmd: string, _params: unknown, options?: Record<string, unknown>) => {
        commands.push({ id: cmd, options });
        const outcome = cmd === "file:print-to-pdf" ? printResult : cmd === "file:new-doc" ? newDocResult : { ok: true as const };
        if (outcome instanceof Error) throw outcome;
        return outcome;
      } },
      async pageCount() { return 1; },
      async getHmlSaveState() { return { hmlSavable: true, blockers: [] }; },
      destroy() {},
    }) };
    if (id === "../../components/ui") return { SectionCard: box, PageHeader: box, PrimaryButton: box, FileList: () => null, FileDropZone: () => null };
    if (id === "../../components/ui/button") return { Button: ({ children, ...props }: any) => React.createElement("button", Object.fromEntries(Object.entries(props).filter(([key]) => key.startsWith("data-") || ["disabled", "type", "onClick"].includes(key))), children) };
    if (id === "../../components/UtilitySurface") return { UtilityPage: box, UtilityNotice: box };
    return stub;
  }});
  const source = readFileSync("src/features/hwp-editor/HwpEditorPage.tsx", "utf8");
  vm.runInContext(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText, context);
  const root = createRoot(dom.window.document.getElementById("root")!);
  const tick = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
  const restore = async () => {
    await React.act(async () => { root.unmount(); await tick(); });
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  };
  return { dom, commands, tick, root, restore, Component: context.exports.HwpEditorPage as React.ComponentType, locale, progress, progressEvents };
}

for (const language of ["ko", "en"] as const) {
  test(`${language} HWP landing creates a blank document and focus toolbar prints PDF`, async () => {
    const harness = loadHwpPage(language, { ok: true });
    try {
      await React.act(async () => { harness.root.render(React.createElement(harness.Component)); await harness.tick(); });
      const newDoc = harness.dom.window.document.querySelector("[data-testid=hwp-new-doc]") as HTMLButtonElement | null;
      assert.ok(newDoc, "blank document entry must be visible on landing");
      assert.match(newDoc.textContent ?? "", new RegExp(harness.locale.newDocument));
      await React.act(async () => { newDoc.click(); await harness.tick(); });
      assert.deepEqual(JSON.parse(JSON.stringify(harness.commands[0])), { id: "file:new-doc", options: { allowDialog: false } });
      const focusActions = harness.dom.window.document.querySelector("[data-testid=hwp-focus-actions]");
      assert.ok(focusActions, "blank document enters focused editing");
      assert.match(harness.dom.window.document.body.textContent ?? "", new RegExp(harness.locale.newDocumentName));
      const pdf = harness.dom.window.document.querySelector("[data-testid=hwp-save-pdf]") as HTMLButtonElement | null;
      assert.ok(pdf, "PDF print button must appear in focused actions");
      assert.match(pdf.textContent ?? "", new RegExp(harness.locale.printPdf));
      await React.act(async () => { pdf.click(); await harness.tick(); });
      assert.deepEqual(JSON.parse(JSON.stringify(harness.commands[1])), { id: "file:print-to-pdf", options: { allowDialog: true } });
      assert.equal(harness.dom.window.document.querySelector("[role=alert]") === null, true);
    } finally {
      await harness.restore();
    }
  });
}

test("HWP PDF print failure reports an alert without swallowing the error", async () => {
  const harness = loadHwpPage("ko", { ok: false, reason: "print-unavailable" });
  try {
    await React.act(async () => { harness.root.render(React.createElement(harness.Component)); await harness.tick(); });
    await React.act(async () => {
      (harness.dom.window.document.querySelector("[data-testid=hwp-new-doc]") as HTMLButtonElement).click();
      await harness.tick();
    });
    await React.act(async () => {
      (harness.dom.window.document.querySelector("[data-testid=hwp-save-pdf]") as HTMLButtonElement).click();
      await harness.tick();
    });
    assert.match(harness.dom.window.document.querySelector("[role=alert]")?.textContent ?? "", /PDF 인쇄를 시작하지 못했습니다/);
  } finally {
    await harness.restore();
  }
});

test("HWP blank document creation fails and stays on landing when file:new-doc returns { ok: false }", async () => {
  const harness = loadHwpPage("ko", { ok: true }, { ok: false, reason: "unsaved-changes" });
  try {
    await React.act(async () => { harness.root.render(React.createElement(harness.Component)); await harness.tick(); });
    const newDoc = harness.dom.window.document.querySelector("[data-testid=hwp-new-doc]") as HTMLButtonElement;
    harness.progressEvents.length = 0;
    await React.act(async () => { newDoc.click(); await harness.tick(); });
    assert.equal(harness.dom.window.document.querySelector("[data-testid=hwp-focus-actions]") === null, true, "must not enter focus editor on command failure");
    assert.ok(harness.dom.window.document.querySelector("[data-testid=hwp-new-doc]"), "landing entry must remain visible");
    assert.equal((harness.dom.window.document.querySelector("[data-testid=hwp-new-doc]") as HTMLButtonElement).disabled, false);
    assert.equal(harness.progressEvents.some(event => event.kind === "succeed"), false, "must not report success on { ok: false }");
    const failure = harness.progressEvents.find(event => event.kind === "fail");
    assert.ok(failure, "must call progress.fail when file:new-doc returns { ok: false }");
    assert.equal(failure.message, harness.locale.unsavedError);
  } finally {
    await harness.restore();
  }
});

test("HWP blank document creation fails and stays on landing when file:new-doc rejects", async () => {
  const harness = loadHwpPage("en", { ok: true }, new Error("studio connection timeout"));
  try {
    await React.act(async () => { harness.root.render(React.createElement(harness.Component)); await harness.tick(); });
    const newDoc = harness.dom.window.document.querySelector("[data-testid=hwp-new-doc]") as HTMLButtonElement;
    harness.progressEvents.length = 0;
    await React.act(async () => { newDoc.click(); await harness.tick(); });
    assert.equal(harness.dom.window.document.querySelector("[data-testid=hwp-focus-actions]") === null, true, "must not enter focus editor on command rejection");
    assert.ok(harness.dom.window.document.querySelector("[data-testid=hwp-new-doc]"), "landing entry must remain visible");
    assert.equal((harness.dom.window.document.querySelector("[data-testid=hwp-new-doc]") as HTMLButtonElement).disabled, false);
    assert.equal(harness.progressEvents.some(event => event.kind === "succeed"), false, "must not report success on rejection");
    const failure = harness.progressEvents.find(event => event.kind === "fail");
    assert.ok(failure, "must call progress.fail when file:new-doc rejects");
    assert.equal(failure.message, harness.locale.connectionError);
  } finally {
    await harness.restore();
  }
});
