import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import { createRoot } from "react-dom/client";
import ts from "typescript";

import { canonicalDestination } from "../../src/app/documentHandoff.ts";

function loadTranspiledModule(relativePath: string, globals: Record<string, unknown>, dependencies: Record<string, unknown> = {}) {
  const source = readFileSync(relativePath, "utf8")
    .replaceAll("import.meta.env?.BASE_URL", JSON.stringify("/"))
    .replaceAll("import.meta.env.BASE_URL", JSON.stringify("/"));
  const transpiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports: Record<string, unknown> = {};
  vm.runInNewContext(transpiled, {
    exports,
    require: (id: string) => {
      if (id in dependencies) return dependencies[id];
      throw new Error(`Unexpected require: ${id}`);
    },
    URL,
    crypto,
    ...globals,
  });
  return exports as any;
}

function createDocumentHandoffHarness(initialHref: string, options: { crossOriginIsolated?: boolean } = {}) {
  const storage = new Map<string, string>();
  const localMap = new Map<string, string>();
  const records = new Map<string, any>();
  const locationState = { href: initialHref };
  const windowState = {
    crossOriginIsolated: Boolean(options.crossOriginIsolated),
    setTimeout: () => 1,
    clearTimeout: () => {},
  };
  const sessionStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  };
  const localStorage = {
    getItem: (key: string) => localMap.get(key) ?? null,
    setItem: (key: string, value: string) => { localMap.set(key, value); },
    removeItem: (key: string) => { localMap.delete(key); },
  };
  const indexedDB = {
    open: () => {
      const request: any = {};
      const db = {
        onversionchange: null as (() => void) | null,
        close() {},
        transaction: () => {
          const tx: any = {
            oncomplete: null as (() => void) | null,
            onabort: null as (() => void) | null,
            abort() { queueMicrotask(() => tx.onabort?.()); },
            objectStore: () => ({
              add: (value: any) => {
                records.set(value.id, value);
                queueMicrotask(() => tx.oncomplete?.());
                return {};
              },
              get: (id: string) => {
                const req: any = {};
                queueMicrotask(() => {
                  req.result = records.get(id);
                  req.onsuccess?.();
                  queueMicrotask(() => tx.oncomplete?.());
                });
                return req;
              },
              delete: (id: string) => {
                records.delete(id);
                return {};
              },
              index: () => ({
                openKeyCursor: () => {
                  const req: any = {};
                  queueMicrotask(() => {
                    req.result = null;
                    req.onsuccess?.();
                    queueMicrotask(() => tx.oncomplete?.());
                  });
                  return req;
                },
              }),
            }),
          };
          return tx;
        },
      };
      queueMicrotask(() => {
        request.result = db;
        request.onsuccess?.();
      });
      return request;
    },
  };
  const mod = loadTranspiledModule("src/app/documentHandoff.ts", {
    location: locationState,
    sessionStorage,
    localStorage,
    indexedDB,
    IDBKeyRange: { upperBound: (value: number) => value },
    window: windowState,
  });
  return { mod, locationState, windowState, storage, localMap, records };
}

test("canonicalDestination normalizes only trailing slashes while keeping origin, query, and hash strict", () => {
  assert.equal(
    canonicalDestination("https://worklazy.net/ko/tools/document-compare"),
    canonicalDestination("https://worklazy.net/ko/tools/document-compare/"),
  );
  assert.equal(
    canonicalDestination("https://worklazy.net/ko/tools/document-compare/?pair=1#top"),
    canonicalDestination("https://worklazy.net/ko/tools/document-compare?pair=1#top"),
  );
  assert.notEqual(
    canonicalDestination("https://worklazy.net/ko/tools/document-compare/?pair=1"),
    canonicalDestination("https://worklazy.net/ko/tools/document-compare/?pair=2"),
  );
  assert.notEqual(
    canonicalDestination("https://worklazy.net/ko/tools/document-compare/#a"),
    canonicalDestination("https://worklazy.net/ko/tools/document-compare/#b"),
  );
  assert.notEqual(
    canonicalDestination("https://worklazy.net/ko/tools/document-compare/"),
    canonicalDestination("https://other.example/ko/tools/document-compare/"),
  );
  assert.notEqual(
    canonicalDestination("https://worklazy.net/ko/tools/document-compare/results/1"),
    canonicalDestination("https://worklazy.net/ko/tools/document-compare/results/2"),
  );
});

test("documentHandoff restores staged payload across a trailing-slash redirect and deletes record atomically", async () => {
  const h = createDocumentHandoffHarness("https://worklazy.net/ko/tools/document-compare/page-view/?pair=1");
  const destinationWithoutSlash = "https://worklazy.net/ko/tools/document-compare";
  const payload = { results: [{ pairNumber: 1 }] };

  const staged = await h.mod.stageDocumentHandoff("document-compare", destinationWithoutSlash, payload, () => true);
  assert.equal(staged, true);
  assert.equal(h.records.size, 1);

  // Mismatched route must not match or consume the staged handoff
  h.locationState.href = "https://worklazy.net/ko/tools/pdf-editor/";
  assert.equal(h.mod.hasDocumentHandoff("document-compare"), false);
  assert.equal(await h.mod.takeDocumentHandoff("document-compare"), undefined);
  assert.equal(h.records.size, 1);

  // Static-host 301 redirect adds a trailing slash to the destination
  h.locationState.href = "https://worklazy.net/ko/tools/document-compare/";
  assert.equal(h.mod.hasDocumentHandoff("document-compare"), true);
  const restored = await h.mod.takeDocumentHandoff("document-compare");
  assert.deepEqual(restored, payload);
  assert.equal(h.records.size, 0);
  assert.equal(h.storage.size, 0);
  assert.equal(h.localMap.size, 0);
});

test("documentHandoff bridges COOP isolated return via localStorage even when BCG #1 holds a stale sessionStorage token", async () => {
  const h = createDocumentHandoffHarness("https://worklazy.net/ko/tools/document-compare/page-view/?pair=1", {
    crossOriginIsolated: true,
  });
  const payload = { results: [{ pairNumber: 1 }], beforeFiles: ["before.docx"] };
  const staged = await h.mod.stageDocumentHandoff(
    "document-compare",
    "https://worklazy.net/ko/tools/document-compare",
    payload,
    () => true,
  );
  assert.equal(staged, true);
  assert.equal(h.records.size, 1);
  assert.equal(h.localMap.size, 1);

  // Simulate Chromium returning to non-isolated BCG #1:
  // crossOriginIsolated becomes false and sessionStorage reverts to the stale
  // pre-isolation token pointing at /page-view/?pair=1, while localStorage is shared.
  h.windowState.crossOriginIsolated = false;
  h.storage.set(
    "worklazy-document-transition:document-compare",
    JSON.stringify({
      id: "stale-bcg1-token",
      destination: "https://worklazy.net/ko/tools/document-compare/page-view/?pair=1",
      expiresAt: Date.now() + 30_000,
    }),
  );
  h.locationState.href = "https://worklazy.net/ko/tools/document-compare/";

  assert.equal(h.mod.hasDocumentHandoff("document-compare"), true);
  const restored = await h.mod.takeDocumentHandoff("document-compare");
  assert.deepEqual(restored, payload);
  assert.equal(h.records.size, 0);
  assert.equal(h.storage.get("worklazy-document-transition:document-compare"), undefined);
  assert.equal(h.localMap.get("worklazy-document-transition:document-compare"), undefined);

  // Expired localStorage token is cleaned up by purgeExpiredDocumentHandoffs
  h.localMap.set(
    "worklazy-document-transition:document-compare",
    JSON.stringify({
      id: "expired-token",
      destination: "https://worklazy.net/ko/tools/document-compare/",
      expiresAt: Date.now() - 1_000,
    }),
  );
  assert.equal(h.mod.hasDocumentHandoff("document-compare"), false);
  await h.mod.purgeExpiredDocumentHandoffs();
  assert.equal(h.localMap.size, 0);
});

test("PageView renders cancel guidance with retry button after cancellation and notes Word cell tinting", async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: "https://worklazy.net/ko/tools/document-compare/page-view/?pair=1" });
  const saved = new Map(
    ["window", "document", "navigator", "HTMLElement", "IS_REACT_ACT_ENVIRONMENT"].map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );
  Object.defineProperty(globalThis, "window", { configurable: true, value: dom.window });
  Object.defineProperty(globalThis, "document", { configurable: true, value: dom.window.document });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: dom.window.navigator });
  Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: dom.window.HTMLElement });
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

  const { PageView } = loadTranspiledModule(
    "src/features/document-compare/pageView/PageView.tsx",
    { window: dom.window, document: dom.window.document, navigator: dom.window.navigator },
    { react: React, "react/jsx-runtime": jsx, "./page-view.css": {} },
  );

  const root = createRoot(dom.window.document.getElementById("root")!);
  let retried = 0;
  try {
    await React.act(async () => {
      root.render(React.createElement(PageView, {
        beforeName: "before.docx",
        afterName: "after.docx",
        targets: [],
        data: null,
        loading: false,
        cancelled: true,
        error: null,
        onRetry: () => { retried += 1; },
        onlyChanges: false,
        mobileSide: "after",
        activeChangeIndex: -1,
        onSelectChange: () => {},
        language: "ko",
      }));
    });

    const note = dom.window.document.querySelector(".pv-note")?.textContent ?? "";
    assert.ok(note.includes("연한 바탕색"), `expected Word tinting note, got: ${note}`);

    const stateText = dom.window.document.querySelector(".pv-state p")?.textContent ?? "";
    assert.equal(stateText, "원본 쪽 불러오기를 취소했습니다.");

    const retryButton = dom.window.document.querySelector<HTMLButtonElement>(".pv-state button.pv-action");
    assert.ok(retryButton, "retry button must render after cancellation");
    assert.equal(retryButton.textContent, "다시 시도");

    await React.act(async () => {
      retryButton.click();
    });
    assert.equal(retried, 1);

    await React.act(async () => {
      root.render(React.createElement(PageView, {
        beforeName: "before.docx",
        afterName: "after.docx",
        targets: [],
        data: null,
        loading: false,
        cancelled: true,
        error: null,
        onRetry: () => { retried += 1; },
        onlyChanges: false,
        mobileSide: "after",
        activeChangeIndex: -1,
        onSelectChange: () => {},
        language: "en",
      }));
    });
    assert.ok((dom.window.document.querySelector(".pv-note")?.textContent ?? "").includes("lightly tinted"));
    assert.equal(dom.window.document.querySelector(".pv-state p")?.textContent, "Original page loading was cancelled.");
    assert.equal(dom.window.document.querySelector(".pv-state button.pv-action")?.textContent, "Try again");
  } finally {
    await React.act(async () => { root.unmount(); });
    dom.window.close();
    for (const [key, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});

test("redactorIsolation notifies back-handler subscribers and delegates isolated return targets before location.assign", () => {
  const dom = new JSDOM(
    '<!doctype html><html><head><meta name="worklazy-office-isolation" content="document-scope"></head><body><a id="back" href="/ko/tools/document-compare">Back</a><a id="other" href="/ko/tools/pdf-editor">Other</a></body></html>',
    { url: "https://worklazy.net/ko/tools/document-compare/page-view/?pair=1" },
  );
  try {
    const events: string[] = [];
    const transfers: string[] = [];
    const intercepted: string[] = [];
    let unsaved = false;
    const fakeLocation = {
      href: "https://worklazy.net/ko/tools/document-compare/page-view/?pair=1",
      origin: "https://worklazy.net",
      pathname: "/ko/tools/document-compare/page-view/",
      assign: (href: string) => events.push(`assign:${href}`),
      reload: () => {},
    };
    const mod = loadTranspiledModule(
      "src/app/redactorIsolation.ts",
      {
        window: dom.window,
        document: dom.window.document,
        Element: dom.window.Element,
        location: fakeLocation,
      },
      {
        "./siteBasePath": {
          stripSiteBasePath: (pathname: string) => pathname,
        },
        "./routineSession": {
          routineSessionStore: {
            prepareIsolationTransfer: (pathname: string) => {
              transfers.push(pathname);
              events.push(`transfer:${pathname}`);
            },
          },
        },
        "./toolState": {
          hasUnsavedWork: () => unsaved,
        },
      },
    );

    mod.installRedactorNavigation();
    mod.setIsolatedReturnHandler((target: URL) => {
      if (target.pathname === "/ko/tools/document-compare") {
        intercepted.push(target.href);
        return true;
      }
      return false;
    });

    const backEvent = new dom.window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    dom.window.document.getElementById("back")!.dispatchEvent(backEvent);
    assert.equal(backEvent.defaultPrevented, true);
    assert.deepEqual(intercepted, ["https://worklazy.net/ko/tools/document-compare"]);
    assert.deepEqual(transfers, []);
    assert.deepEqual(events, []);

    const otherEvent = new dom.window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    dom.window.document.getElementById("other")!.dispatchEvent(otherEvent);
    assert.equal(otherEvent.defaultPrevented, true);
    assert.deepEqual(transfers, ["/ko/tools/pdf-editor"]);
    assert.deepEqual(events, [
      "transfer:/ko/tools/pdf-editor",
      "assign:https://worklazy.net/ko/tools/pdf-editor",
    ]);

    unsaved = true;
    const unsavedEvent = new dom.window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    dom.window.document.getElementById("other")!.dispatchEvent(unsavedEvent);
    assert.equal(unsavedEvent.defaultPrevented, false);
    assert.deepEqual(transfers, ["/ko/tools/pdf-editor"]);
    assert.deepEqual(events, [
      "transfer:/ko/tools/pdf-editor",
      "assign:https://worklazy.net/ko/tools/pdf-editor",
    ]);

    let notifications = 0;
    let backCalled = 0;
    const unsubscribe = mod.subscribeIsolatedBackHandler(() => { notifications += 1; });
    assert.equal(mod.hasIsolatedBackHandler(), false);
    mod.setIsolatedBackHandler(() => { backCalled += 1; return true; });
    assert.equal(mod.hasIsolatedBackHandler(), true);
    assert.equal(notifications, 1);
    assert.equal(mod.invokeIsolatedBackHandler(), true);
    assert.equal(backCalled, 1);
    mod.setIsolatedBackHandler(undefined);
    assert.equal(mod.hasIsolatedBackHandler(), false);
    assert.equal(notifications, 2);
    unsubscribe();
  } finally {
    dom.window.close();
  }
});

test("redactorIsolation tracks pending isolation navigation and classifies isolation boundary crossings", () => {
  const events: string[] = [];
  const transfers: string[] = [];
  const fakeLocation = {
    href: "https://worklazy.net/ko/tools/pre-send-check/",
    assign: (href: string) => events.push(`assign:${href}`),
    replace: (href: string) => events.push(`replace:${href}`),
  };
  const mod = loadTranspiledModule(
    "src/app/redactorIsolation.ts",
    { location: fakeLocation },
    {
      "./siteBasePath": {
        stripSiteBasePath: (pathname: string, baseUrl: string) => {
          const base = baseUrl.replace(/\/+$/, "");
          if (!base) return pathname;
          return pathname.startsWith(`${base}/`) ? pathname.slice(base.length) : null;
        },
      },
      "./routineSession": {
        routineSessionStore: {
          prepareIsolationTransfer: (pathname: string) => transfers.push(pathname),
        },
      },
      "./toolState": { hasUnsavedWork: () => false },
    },
  );

  assert.equal(mod.isIsolationNavigationPending(), false);
  mod.navigateAcrossIsolation("https://worklazy.net/ko/tools/document-redactor", "replace");
  assert.equal(mod.isIsolationNavigationPending(), true);
  assert.deepEqual(transfers, ["/ko/tools/document-redactor"]);
  assert.deepEqual(events, ["replace:https://worklazy.net/ko/tools/document-redactor"]);

  assert.equal(mod.crossesIsolationBoundary("/ko/", "/ko/tools/document-redactor/"), true);
  assert.equal(mod.crossesIsolationBoundary("/ko/tools/pre-send-check/", "/ko/tools/text-tools/"), false);
  assert.equal(mod.crossesIsolationBoundary("/ko/tools/document-redactor/", "/ko/tools/document-redactor"), false);
  assert.equal(mod.crossesIsolationBoundary("/ko/tools/document-redactor/", "/ko/tools/pdf-converter/document-to-pdf/"), true);
});

test("isolation navigation separates pending from confirmed and clears state on pageshow", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://worklazy.net/ko/tools/pre-send-check/" });
  try {
    const events: string[] = [];
    const transfers: string[] = [];
    const fakeLocation = {
      href: "https://worklazy.net/ko/tools/pre-send-check/",
      assign: (href: string) => events.push(`assign:${href}`),
      replace: (href: string) => events.push(`replace:${href}`),
    };
    const mod = loadTranspiledModule(
      "src/app/redactorIsolation.ts",
      { window: dom.window, location: fakeLocation },
      {
        "./siteBasePath": { stripSiteBasePath: (pathname: string) => pathname },
        "./routineSession": {
          routineSessionStore: {
            prepareIsolationTransfer: (pathname: string) => transfers.push(pathname),
          },
        },
        "./toolState": { hasUnsavedWork: () => false },
      },
    );

    mod.navigateAcrossIsolation("https://worklazy.net/ko/tools/document-redactor", "assign", { skipBeforeUnload: false });
    assert.equal(mod.isIsolationNavigationPending(), true);
    assert.equal(mod.isIsolationNavigationConfirmed(), false);
    assert.deepEqual(transfers, []);
    assert.deepEqual(events, ["assign:https://worklazy.net/ko/tools/document-redactor"]);
    dom.window.dispatchEvent(new dom.window.Event("pagehide"));
    assert.deepEqual(transfers, ["/ko/tools/document-redactor"]);
    dom.window.dispatchEvent(new dom.window.Event("pagehide"));
    assert.deepEqual(transfers, ["/ko/tools/document-redactor"]);
    dom.window.dispatchEvent(new dom.window.Event("pageshow"));
    assert.equal(mod.isIsolationNavigationPending(), false);
    assert.equal(mod.isIsolationNavigationConfirmed(), false);

    mod.navigateAcrossIsolation("https://worklazy.net/ko/tools/document-redactor", "replace", { skipBeforeUnload: true });
    assert.equal(mod.isIsolationNavigationPending(), true);
    assert.equal(mod.isIsolationNavigationConfirmed(), true);
    assert.deepEqual(transfers, ["/ko/tools/document-redactor", "/ko/tools/document-redactor"]);
    assert.deepEqual(events, [
      "assign:https://worklazy.net/ko/tools/document-redactor",
      "replace:https://worklazy.net/ko/tools/document-redactor",
    ]);
    mod.clearIsolationNavigationState();
    assert.equal(mod.isIsolationNavigationPending(), false);
    assert.equal(mod.isIsolationNavigationConfirmed(), false);

    mod.navigateAcrossIsolation("https://worklazy.net/ko/tools/document-redactor", "assign", { skipBeforeUnload: false });
    mod.clearIsolationNavigationState();
    dom.window.dispatchEvent(new dom.window.Event("pagehide"));
    assert.deepEqual(transfers, ["/ko/tools/document-redactor", "/ko/tools/document-redactor"]);
    assert.equal(mod.isIsolationNavigationPending(), false);
    assert.equal(mod.isIsolationNavigationConfirmed(), false);
  } finally {
    dom.window.close();
  }
});

test("isolation navigation clears and notifies subscribers on navigateerror without notifying on new navigation", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://worklazy.net/ko/tools/pre-send-check/" });
  Object.defineProperty(dom.window, "navigation", { configurable: true, value: new EventTarget() });
  try {
    const transfers: string[] = [];
    const events: string[] = [];
    const fakeLocation = {
      href: "https://worklazy.net/ko/tools/pre-send-check/",
      assign: (href: string) => events.push(`assign:${href}`),
      replace: (href: string) => events.push(`replace:${href}`),
    };
    const mod = loadTranspiledModule(
      "src/app/redactorIsolation.ts",
      { window: dom.window, location: fakeLocation },
      {
        "./siteBasePath": { stripSiteBasePath: (pathname: string) => pathname },
        "./routineSession": {
          routineSessionStore: {
            prepareIsolationTransfer: (pathname: string) => transfers.push(pathname),
          },
        },
        "./toolState": { hasUnsavedWork: () => false },
      },
    );
    let notifications = 0;
    const unsubscribe = mod.subscribeIsolationNavigationClear(() => { notifications += 1; });

    mod.navigateAcrossIsolation("https://worklazy.net/ko/tools/document-redactor", "replace", { skipBeforeUnload: true });
    assert.equal(mod.isIsolationNavigationPending(), true);
    assert.equal(mod.isIsolationNavigationConfirmed(), true);
    assert.equal(notifications, 0);

    dom.window.navigation.dispatchEvent(new Event("navigateerror"));
    assert.equal(mod.isIsolationNavigationPending(), false);
    assert.equal(mod.isIsolationNavigationConfirmed(), false);
    assert.equal(notifications, 1);
    dom.window.dispatchEvent(new dom.window.Event("pagehide"));
    assert.deepEqual(transfers, ["/ko/tools/document-redactor"]);
    assert.deepEqual(events, ["replace:https://worklazy.net/ko/tools/document-redactor"]);

    mod.navigateAcrossIsolation("https://worklazy.net/ko/tools/document-redactor", "assign", { skipBeforeUnload: true });
    assert.equal(notifications, 1);
    assert.equal(mod.isIsolationNavigationPending(), true);
    unsubscribe();
  } finally {
    dom.window.close();
  }
});
