import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

import {
  clearPhotoCraftBrowserStorage,
  injectPhotoCraftMetaCsp,
  isAllowedPhotoCraftPath,
  isPhotoCraftMobileOrTouchViewport,
  observePhotoCraftBoot,
  PHOTOCRAFT_IFRAME_PATH,
  PHOTOCRAFT_META_CSP,
  withSafeOpenerFeatures,
} from "../../src/features/photo-editor/photocraftBridge.ts";
import {
  isForbiddenVendorArtifact,
  isSafeRelativePath,
  validatePhotoCraftDirectory,
  validatePhotocraftManifest,
} from "../../scripts/validate-photocraft-vendor.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function setGlobal(name: string, value: unknown): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  return () => {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  };
}

test("runtime meta CSP string and duplicate injection guard", () => {
  assert.equal(
    PHOTOCRAFT_META_CSP,
    "connect-src 'self' blob: data:; img-src 'self' blob: data:; media-src 'self' blob: data:; font-src 'self' blob: data:; frame-src 'none'; form-action 'none'",
  );
  const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>");
  const doc = dom.window.document;
  injectPhotoCraftMetaCsp(doc);
  injectPhotoCraftMetaCsp(doc);
  const metas = doc.querySelectorAll('meta[http-equiv="Content-Security-Policy"]');
  assert.equal(metas.length, 1);
  assert.equal(metas[0].getAttribute("content"), PHOTOCRAFT_META_CSP);
});

test("opener features always add noopener and noreferrer once", () => {
  assert.equal(withSafeOpenerFeatures(undefined), "noopener,noreferrer");
  assert.equal(withSafeOpenerFeatures("width=800, noopener, noreferrer"), "width=800,noopener,noreferrer");
});

test("iframe path validation accepts only the pinned folder and its index.html", () => {
  assert.equal(PHOTOCRAFT_IFRAME_PATH, "/vendor/photocraft/0.25.0/");
  assert.equal(isAllowedPhotoCraftPath("/vendor/photocraft/0.25.0/", PHOTOCRAFT_IFRAME_PATH), true);
  assert.equal(isAllowedPhotoCraftPath("/vendor/photocraft/0.25.0/index.html", PHOTOCRAFT_IFRAME_PATH), true);
  assert.equal(isAllowedPhotoCraftPath("/vendor/photocraft/0.25.0/other.html", PHOTOCRAFT_IFRAME_PATH), false);
  assert.equal(isAllowedPhotoCraftPath("/vendor/photocraft/0.26.0/", PHOTOCRAFT_IFRAME_PATH), false);
  assert.equal(isAllowedPhotoCraftPath("/tools/photo-editor/app", PHOTOCRAFT_IFRAME_PATH), false);
});

test("mobile or touch viewport gate matches width and coarse pointer queries", () => {
  const restoreWindow = setGlobal("window", {
    matchMedia: (query: string) => ({ matches: query === "(max-width: 820px)" }),
  });
  try {
    assert.equal(isPhotoCraftMobileOrTouchViewport(), true);
  } finally {
    restoreWindow();
  }
  const restoreCoarse = setGlobal("window", {
    matchMedia: (query: string) => ({ matches: query === "(pointer: coarse)" }),
  });
  try {
    assert.equal(isPhotoCraftMobileOrTouchViewport(), true);
  } finally {
    restoreCoarse();
  }
  const restoreDesktop = setGlobal("window", {
    matchMedia: () => ({ matches: false }),
  });
  try {
    assert.equal(isPhotoCraftMobileOrTouchViewport(), false);
  } finally {
    restoreDesktop();
  }
});

test("clearPhotoCraftBrowserStorage removes preferences and reports ok", async () => {
  const removed: string[] = [];
  const written: string[] = [];
  const restoreLocal = setGlobal("localStorage", {
    removeItem: (key: string) => removed.push(key),
    setItem: (key: string) => written.push(key),
  });
  let request: { onsuccess?: () => void; onblocked?: () => void; onerror?: () => void } = {};
  let database = "";
  const restoreIdb = setGlobal("indexedDB", {
    deleteDatabase: (name: string) => {
      database = name;
      request = {};
      return request;
    },
  });
  try {
    const pending = clearPhotoCraftBrowserStorage();
    request.onsuccess?.();
    assert.deepEqual(await pending, { status: "ok" });
    assert.equal(database, "photocraft.presets");
    assert.deepEqual(removed, ["photocraft.preferences"]);
    assert.deepEqual(written, []);
  } finally {
    restoreIdb();
    restoreLocal();
  }
});

test("clearPhotoCraftBrowserStorage returns blocked immediately on onblocked", async () => {
  const restoreLocal = setGlobal("localStorage", { removeItem: () => {}, setItem: () => {} });
  let request: { onsuccess?: () => void; onblocked?: () => void; onerror?: () => void } = {};
  const restoreIdb = setGlobal("indexedDB", {
    deleteDatabase: () => {
      request = {};
      return request;
    },
  });
  try {
    const pending = clearPhotoCraftBrowserStorage();
    request.onblocked?.();
    assert.deepEqual(await pending, { status: "blocked" });
    request.onsuccess?.();
    assert.deepEqual(await pending, { status: "blocked" });
  } finally {
    restoreIdb();
    restoreLocal();
  }
});

test("clearPhotoCraftBrowserStorage reports error when deletion fails", async () => {
  const restoreLocal = setGlobal("localStorage", { removeItem: () => {}, setItem: () => {} });
  let request: { onsuccess?: () => void; onblocked?: () => void; onerror?: () => void } = {};
  const restoreIdb = setGlobal("indexedDB", {
    deleteDatabase: () => {
      request = {};
      return request;
    },
  });
  try {
    const pending = clearPhotoCraftBrowserStorage();
    request.onerror?.();
    assert.deepEqual(await pending, { status: "error" });
  } finally {
    restoreIdb();
    restoreLocal();
  }
});

test("observePhotoCraftBoot detects ready and stopped documents", async () => {
  const dom = new JSDOM("<!doctype html><html><body><canvas id=\"photocraft_canvas\"></canvas><div id=\"photocraft_loading\">Loading</div><div id=\"photocraft_stopped\" hidden><span id=\"photocraft_stopped_detail\"></span></div></body></html>");
  const iframe = { contentDocument: dom.window.document } as unknown as HTMLIFrameElement;
  let ready = 0;
  const restoreObserver = setGlobal("MutationObserver", dom.window.MutationObserver);
  const cleanup = observePhotoCraftBoot(iframe, {
    onReady: () => { ready += 1; },
    onError: () => assert.fail("unexpected boot error"),
  });
  try {
    dom.window.document.getElementById("photocraft_loading")?.remove();
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(ready, 1);
  } finally {
    cleanup();
    restoreObserver();
  }

  const stoppedDom = new JSDOM("<!doctype html><html><body><canvas id=\"photocraft_canvas\"></canvas><div id=\"photocraft_stopped\"><span id=\"photocraft_stopped_detail\">panic detail</span></div></body></html>");
  const stoppedFrame = { contentDocument: stoppedDom.window.document } as unknown as HTMLIFrameElement;
  let errorDetail = "";
  observePhotoCraftBoot(stoppedFrame, {
    onReady: () => assert.fail("stopped editor must not become ready"),
    onError: (detail) => { errorDetail = detail; },
  });
  assert.equal(errorDetail, "panic detail");

  const downloadDom = new JSDOM("<!doctype html><html><body><canvas id=\"photocraft_canvas\"></canvas><div id=\"photocraft_loading\">The editor couldn't be downloaded</div><div id=\"photocraft_stopped\" hidden></div></body></html>");
  const downloadFrame = { contentDocument: downloadDom.window.document } as unknown as HTMLIFrameElement;
  let downloadDetail = "";
  observePhotoCraftBoot(downloadFrame, {
    onReady: () => assert.fail("failed download must not become ready"),
    onError: (detail) => { downloadDetail = detail; },
  });
  assert.match(downloadDetail, /couldn't be downloaded/i);
});

test("vendor path and service-worker artifact guards reject unsafe input", () => {
  assert.equal(isSafeRelativePath("app/parts.txt"), true);
  assert.equal(isSafeRelativePath(".htaccess"), true);
  assert.equal(isSafeRelativePath("fonts/manifest.txt"), true);
  for (const unsafe of ["", "../index.html", "/vendor/index.html", "app/../index.html", "app\\parts.txt", "./index.html", "app//parts.txt"]) {
    assert.equal(isSafeRelativePath(unsafe), false, unsafe);
  }
  for (const forbidden of ["sw.js", "app/registerSW.js", "workbox-abc123.js", "nested/manifest.webmanifest"]) {
    assert.equal(isForbiddenVendorArtifact(forbidden), true, forbidden);
  }
  assert.equal(isForbiddenVendorArtifact("app/photocraft-web.js"), false);
});

test("repository manifest passes validation and unsafe manifest paths fail", async () => {
  const manifest = JSON.parse(await fs.readFile(path.join(repositoryRoot, "scripts", "photocraft-manifest.json"), "utf8"));
  validatePhotocraftManifest(manifest);
  const tampered = structuredClone(manifest);
  tampered.files["../escape.txt"] = { bytes: 1, sha256: "0".repeat(64), source: "archive" };
  assert.throws(() => validatePhotocraftManifest(tampered), /unsafe/);
});

test("vendor directory validation checks hashes and rejects service worker artifacts", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "photocraft-validator-"));
  try {
    const content = Buffer.from("photo\n", "utf8");
    const manifest = {
      files: {
        "app.js": {
          bytes: content.byteLength,
          sha256: createHash("sha256").update(content).digest("hex"),
        },
      },
    };
    await fs.writeFile(path.join(root, "app.js"), content);
    const result = await validatePhotoCraftDirectory(root, manifest);
    assert.equal(result.fileCount, 1);
    assert.equal(result.totalBytes, content.byteLength);

    await fs.writeFile(path.join(root, "sw.js"), "self.addEventListener('fetch', () => {});");
    await assert.rejects(() => validatePhotoCraftDirectory(root, manifest), /service worker\/manifest/);
    await fs.rm(path.join(root, "sw.js"));

    await fs.writeFile(path.join(root, "app.js"), Buffer.from("photO\n", "utf8"));
    await assert.rejects(() => validatePhotoCraftDirectory(root, manifest), /hash mismatch/);
    await fs.rm(path.join(root, "app.js"));
    await assert.rejects(() => validatePhotoCraftDirectory(root, manifest), /file set differs/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
