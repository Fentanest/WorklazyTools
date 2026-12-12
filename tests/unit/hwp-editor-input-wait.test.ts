import assert from "node:assert/strict";
import test from "node:test";
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import i18next from "i18next";
import { I18nextProvider } from "react-i18next";

import {
  isEditorDialogComfortableInView,
  measureViewportSafeInsets,
  parseRhwpUserInputWaitMessage,
  scrollEditorIntoViewIfNeeded,
  waitingMessageKeyForKind,
} from "../../src/features/hwp-editor/editorInputWait.ts";
import { useOperationProgress, type OperationLogEntry, type OperationStatus } from "../../src/hooks/useOperationProgress.ts";

test("parses only well-formed rhwp user-input-wait messages", () => {
  const valid = {
    type: "rhwp-user-input-wait",
    version: 1,
    sessionId: "session-1",
    payload: { schemaVersion: 1, waiting: true, kind: "local-fonts" },
  };
  assert.deepEqual(parseRhwpUserInputWaitMessage(valid), valid);
  assert.deepEqual(
    parseRhwpUserInputWaitMessage({ ...valid, payload: { schemaVersion: 1, waiting: false, kind: null } })?.payload,
    { schemaVersion: 1, waiting: false, kind: null },
  );
  for (const invalid of [
    null,
    "rhwp-user-input-wait",
    { ...valid, type: "rhwp-event" },
    { ...valid, version: 2 },
    { ...valid, sessionId: "" },
    { ...valid, payload: null },
    { ...valid, payload: { schemaVersion: 2, waiting: true, kind: "local-fonts" } },
    { ...valid, payload: { schemaVersion: 1, waiting: "true", kind: "local-fonts" } },
    { ...valid, payload: { schemaVersion: 1, waiting: true, kind: null } },
    { ...valid, payload: { schemaVersion: 1, waiting: true, kind: "unknown-kind" } },
  ]) {
    assert.equal(parseRhwpUserInputWaitMessage(invalid), null);
  }
});

test("maps wait kinds to host messages", () => {
  assert.equal(waitingMessageKeyForKind("local-fonts"), "hwpEditor.waitingLocalFonts");
  assert.equal(waitingMessageKeyForKind("password"), "hwpEditor.waitingPassword");
  assert.equal(waitingMessageKeyForKind("unsaved-changes"), "hwpEditor.waitingUnsavedChanges");
  assert.equal(waitingMessageKeyForKind("pdf-import"), "hwpEditor.waitingPdfImport");
  assert.equal(waitingMessageKeyForKind("autosave-recovery"), "hwpEditor.waitingEditorInput");
  assert.equal(waitingMessageKeyForKind(null), "hwpEditor.waitingEditorInput");
});

test("decides whether the editor and its dialog are already comfortably in view", () => {
  const viewport = 1000;
  // Centered editor: no movement.
  assert.equal(isEditorDialogComfortableInView({ top: 250, bottom: 750, height: 500 }, viewport), true);
  // Editor entirely below the screen: move.
  assert.equal(isEditorDialogComfortableInView({ top: 1400, bottom: 1900, height: 500 }, viewport), false);
  // Centered on the window but pushed out of the usable band by a tall fixed bottom tab: not comfortable.
  assert.equal(
    isEditorDialogComfortableInView({ top: 250, bottom: 750, height: 500 }, viewport, { top: 0, bottom: 500 }),
    false,
  );
  // Only a thin sliver visible: move.
  assert.equal(isEditorDialogComfortableInView({ top: 700, bottom: 1200, height: 500 }, viewport), false);
});

test("scrolls the editor to center only when it is not already comfortable", () => {
  const calls: ScrollIntoViewOptions[] = [];
  let rect = { top: 1500, bottom: 2200, height: 700 };
  let reducedMotion = false;
  const view = {
    innerHeight: 900,
    matchMedia: (query: string) => ({ matches: reducedMotion && query.includes("reduced-motion") }),
  } as unknown as Window & typeof globalThis;
  const documentLike = { defaultView: view, querySelectorAll: () => [] } as unknown as Document;
  const container = {
    ownerDocument: documentLike,
    getBoundingClientRect: () => rect,
    scrollIntoView: (options: ScrollIntoViewOptions) => calls.push(options),
  } as unknown as HTMLElement;

  assert.equal(scrollEditorIntoViewIfNeeded(container), true);
  assert.deepEqual(calls.at(-1), { behavior: "smooth", block: "center", inline: "nearest" });

  reducedMotion = true;
  rect = { top: 2500, bottom: 3200, height: 700 };
  assert.equal(scrollEditorIntoViewIfNeeded(container, view), true);
  assert.deepEqual(calls.at(-1), { behavior: "instant", block: "center", inline: "nearest" });

  rect = { top: 150, bottom: 850, height: 700 };
  const before = calls.length;
  assert.equal(scrollEditorIntoViewIfNeeded(container), false);
  assert.equal(calls.length, before);
});

test("measures no safe insets when fixed bars are absent", () => {
  const documentLike = { defaultView: { innerHeight: 800 }, querySelectorAll: () => [] } as unknown as Document;
  assert.deepEqual(measureViewportSafeInsets(documentLike), { top: 0, bottom: 0 });
  assert.deepEqual(measureViewportSafeInsets({ defaultView: null, querySelectorAll: () => [] } as unknown as Document), { top: 0, bottom: 0 });
});

test("useOperationProgress moves through waiting and back without losing progress", async () => {
  await i18next.init({
    lng: "ko",
    resources: { ko: { common: { progress: { waiting: "입력 대기 중" } } } },
    interpolation: { escapeValue: false },
  });
  const dom = new JSDOM("<div id='root'></div>", { url: "https://example.test/" });
  const saved = new Map(["window", "document", "IS_REACT_ACT_ENVIRONMENT"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })) {
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  let result!: {
    status: OperationStatus;
    progress: number;
    message: string;
    logs: OperationLogEntry[];
    start: (message: string) => void;
    wait: (message: string, stageKey?: string) => void;
    resume: (message: string, stageKey?: string) => void;
    succeed: (message?: string) => void;
    fail: (message: string) => void;
  };
  function Probe() {
    result = useOperationProgress();
    return null;
  }
  const root = createRoot(dom.window.document.getElementById("root")!);
  try {
    await act(async () => {
      root.render(React.createElement(I18nextProvider, { i18n: i18next }, React.createElement(Probe)));
    });
    assert.equal(result.status, "idle");

    await act(async () => result.start("opening"));
    assert.equal(result.status, "running");
    assert.equal(result.progress, 1);

    await act(async () => result.wait("waiting for fonts", "input-wait"));
    assert.equal(result.status, "waiting");
    assert.equal(result.progress, 1, "waiting keeps the current progress");
    assert.equal(result.message, "waiting for fonts");
    assert.equal(result.logs.at(-1)?.status, "waiting");
    assert.equal(result.logs.at(-1)?.stageKey, "input-wait");

    await act(async () => result.resume("opening again"));
    assert.equal(result.status, "running");
    assert.equal(result.progress, 1);
    assert.equal(result.message, "opening again");

    await act(async () => result.succeed("done"));
    assert.equal(result.status, "success");
    assert.equal(result.progress, 100);
    assert.equal(result.message, "done");

    await act(async () => result.start("opening again"));
    await act(async () => result.wait("waiting for password"));
    await act(async () => result.fail("failed"));
    assert.equal(result.status, "error");
    assert.equal(result.message, "failed");
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
