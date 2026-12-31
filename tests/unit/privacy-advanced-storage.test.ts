import assert from "node:assert/strict";
import test from "node:test";

import { clearAdvancedEditorBrowserStorage } from "../../src/app/advancedEditorStorage.ts";

interface MockIdbRequest {
  onsuccess?: () => void;
  onblocked?: () => void;
  onerror?: () => void;
}

function setGlobal(name: string, value: unknown): () => void {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, {
    configurable: true,
    writable: true,
    value,
  });
  return () => {
    if (previous) {
      Object.defineProperty(globalThis, name, previous);
    } else {
      Reflect.deleteProperty(globalThis, name);
    }
  };
}

function installThrowingGetter(name: string, error: Error): () => void {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, {
    configurable: true,
    get() {
      throw error;
    },
  });
  return () => {
    if (previous) {
      Object.defineProperty(globalThis, name, previous);
    } else {
      Reflect.deleteProperty(globalThis, name);
    }
  };
}

test("clearAdvancedEditorBrowserStorage removes PhotoCraft, Track 1 font cache, legacy office caches, WordCraft and GridCraft data while preserving unrelated keys and caches", async () => {
  const store = new Map<string, string>([
    ["photocraft.preferences", "{\"theme\":\"dark\"}"],
    ["wordcraft/config.toml", "language = \"ko\""],
    ["wordcraft/config.toml.bak", "language = \"en\""],
    ["gridcraft.prefs", "{\"zoom\":100}"],
    ["gridcraft.ui", "{\"ribbon\":true}"],
    ["worklazy:recent-tools", "[\"office-editor\"]"],
    ["worklazy:work-profile", "{\"department\":\"ops\"}"],
  ]);

  const cacheNames = new Set<string>([
    "docx-editor-fonts",
    "worklazy-office-runtime-v1",
    "worklazy-office-assets-2026",
    "worklazy-models-v1",
  ]);

  const existingDatabases = new Set<string>([
    "photocraft.presets",
    "wordcraft",
    "unrelated-db",
  ]);
  const deletedDatabases: string[] = [];

  const restoreLocal = setGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
  });

  const restoreCaches = setGlobal("caches", {
    keys: async () => [...cacheNames],
    delete: async (name: string) => cacheNames.delete(name),
  });

  const restoreIdb = setGlobal("indexedDB", {
    deleteDatabase: (name: string) => {
      deletedDatabases.push(name);
      existingDatabases.delete(name);
      const request: MockIdbRequest = {};
      queueMicrotask(() => request.onsuccess?.());
      return request;
    },
  });

  try {
    const result = await clearAdvancedEditorBrowserStorage();
    assert.deepEqual(result, { status: "ok" });

    assert.equal(store.has("photocraft.preferences"), false);
    assert.equal(store.has("wordcraft/config.toml"), false);
    assert.equal(store.has("wordcraft/config.toml.bak"), false);
    assert.equal(store.has("gridcraft.prefs"), false);
    assert.equal(store.has("gridcraft.ui"), false);

    assert.equal(store.get("worklazy:recent-tools"), "[\"office-editor\"]");
    assert.equal(store.get("worklazy:work-profile"), "{\"department\":\"ops\"}");

    assert.deepEqual([...cacheNames], ["worklazy-models-v1"]);
    assert.deepEqual([...existingDatabases], ["unrelated-db"]);
    assert.deepEqual(deletedDatabases.sort(), ["photocraft.presets", "wordcraft"]);

    const repeatResult = await clearAdvancedEditorBrowserStorage();
    assert.deepEqual(repeatResult, { status: "ok" });
  } finally {
    restoreIdb();
    restoreCaches();
    restoreLocal();
  }
});

test("clearAdvancedEditorBrowserStorage returns blocked when wordcraft IndexedDB deletion fires onblocked and still clears remaining stores", async () => {
  const removedKeys: string[] = [];
  const deletedCaches: string[] = [];
  const deletedDatabases: string[] = [];

  const restoreLocal = setGlobal("localStorage", {
    removeItem: (key: string) => removedKeys.push(key),
  });
  const restoreCaches = setGlobal("caches", {
    keys: async () => ["worklazy-office-old", "worklazy-models-v1"],
    delete: async (name: string) => {
      deletedCaches.push(name);
      return true;
    },
  });
  const restoreIdb = setGlobal("indexedDB", {
    deleteDatabase: (name: string) => {
      deletedDatabases.push(name);
      const request: MockIdbRequest = {};
      queueMicrotask(() => {
        if (name === "wordcraft") {
          request.onblocked?.();
        } else {
          request.onsuccess?.();
        }
      });
      return request;
    },
  });

  try {
    const result = await clearAdvancedEditorBrowserStorage();
    assert.deepEqual(result, { status: "blocked" });
    assert.ok(removedKeys.includes("photocraft.preferences"));
    assert.ok(removedKeys.includes("wordcraft/config.toml"));
    assert.ok(removedKeys.includes("wordcraft/config.toml.bak"));
    assert.ok(removedKeys.includes("gridcraft.prefs"));
    assert.ok(removedKeys.includes("gridcraft.ui"));
    assert.deepEqual(deletedCaches, ["docx-editor-fonts", "worklazy-office-old"]);
    assert.deepEqual(deletedDatabases.sort(), ["photocraft.presets", "wordcraft"]);
  } finally {
    restoreIdb();
    restoreCaches();
    restoreLocal();
  }
});

test("clearAdvancedEditorBrowserStorage returns blocked when photocraft.presets IndexedDB deletion fires onblocked", async () => {
  const restoreLocal = setGlobal("localStorage", {
    removeItem: () => {},
  });
  const restoreCaches = setGlobal("caches", {
    keys: async () => [],
    delete: async () => false,
  });
  const restoreIdb = setGlobal("indexedDB", {
    deleteDatabase: (name: string) => {
      const request: MockIdbRequest = {};
      queueMicrotask(() => {
        if (name === "photocraft.presets") {
          request.onblocked?.();
        } else {
          request.onsuccess?.();
        }
      });
      return request;
    },
  });

  try {
    const result = await clearAdvancedEditorBrowserStorage();
    assert.deepEqual(result, { status: "blocked" });
  } finally {
    restoreIdb();
    restoreCaches();
    restoreLocal();
  }
});

test("clearAdvancedEditorBrowserStorage returns error on storage exceptions while continuing remaining cleanups", async () => {
  const deletedCaches: string[] = [];
  const deletedDatabases: string[] = [];

  const restoreLocal = installThrowingGetter("localStorage", new Error("SecurityError: storage disabled"));
  const restoreCaches = setGlobal("caches", {
    keys: async () => ["worklazy-office-legacy"],
    delete: async (name: string) => {
      deletedCaches.push(name);
      if (name === "docx-editor-fonts") {
        throw new Error("Cache delete rejected");
      }
      return true;
    },
  });
  const restoreIdb = setGlobal("indexedDB", {
    deleteDatabase: (name: string) => {
      deletedDatabases.push(name);
      const request: MockIdbRequest = {};
      queueMicrotask(() => {
        if (name === "wordcraft") {
          request.onerror?.();
        } else {
          request.onsuccess?.();
        }
      });
      return request;
    },
  });

  try {
    const result = await clearAdvancedEditorBrowserStorage();
    assert.deepEqual(result, { status: "error" });
    assert.deepEqual(deletedCaches, ["docx-editor-fonts", "worklazy-office-legacy"]);
    assert.deepEqual(deletedDatabases.sort(), ["photocraft.presets", "wordcraft"]);
  } finally {
    restoreIdb();
    restoreCaches();
    restoreLocal();
  }
});
