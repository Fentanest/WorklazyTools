import { clearPhotoCraftBrowserStorage } from "../features/photo-editor/photocraftBridge.ts";

export type AdvancedEditorStorageClearStatus = "ok" | "blocked" | "error";

export interface AdvancedEditorStorageClearResult {
  status: AdvancedEditorStorageClearStatus;
}

export const OFFICE_FAST_FONT_CACHE_NAME = "docx-editor-fonts";
export const LEGACY_OFFICE_CACHE_PREFIX = "worklazy-office-";
export const WORDCRAFT_DATABASE_NAME = "wordcraft";

export const CRAFT_OFFICE_LOCAL_STORAGE_KEYS = [
  "wordcraft/config.toml",
  "wordcraft/config.toml.bak",
  "gridcraft.prefs",
  "gridcraft.ui",
] as const;

function clearCraftLocalStorageKeys(): "ok" | "error" {
  let storage: Storage | undefined;
  try {
    storage = typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return "error";
  }
  if (!storage || typeof storage.removeItem !== "function") {
    return "error";
  }
  let hadError = false;
  for (const key of CRAFT_OFFICE_LOCAL_STORAGE_KEYS) {
    try {
      storage.removeItem(key);
    } catch {
      hadError = true;
    }
  }
  return hadError ? "error" : "ok";
}

async function clearOfficeCaches(): Promise<"ok" | "error"> {
  let cacheStorage: CacheStorage | undefined;
  try {
    cacheStorage = typeof caches === "undefined" ? undefined : caches;
  } catch {
    return "error";
  }
  if (!cacheStorage || typeof cacheStorage.delete !== "function") {
    return "error";
  }
  let hadError = false;
  try {
    await cacheStorage.delete(OFFICE_FAST_FONT_CACHE_NAME);
  } catch {
    hadError = true;
  }
  if (typeof cacheStorage.keys === "function") {
    try {
      const keys = await cacheStorage.keys();
      for (const key of keys) {
        if (key.startsWith(LEGACY_OFFICE_CACHE_PREFIX)) {
          try {
            await cacheStorage.delete(key);
          } catch {
            hadError = true;
          }
        }
      }
    } catch {
      hadError = true;
    }
  } else {
    hadError = true;
  }
  return hadError ? "error" : "ok";
}

function deleteIndexedDatabase(databaseName: string): Promise<AdvancedEditorStorageClearStatus> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (status: AdvancedEditorStorageClearStatus) => {
      if (settled) return;
      settled = true;
      resolve(status);
    };
    let idb: IDBFactory | undefined;
    try {
      idb = typeof indexedDB === "undefined" ? undefined : indexedDB;
    } catch {
      finish("error");
      return;
    }
    if (!idb || typeof idb.deleteDatabase !== "function") {
      finish("error");
      return;
    }
    try {
      const request = idb.deleteDatabase(databaseName);
      request.onsuccess = () => finish("ok");
      request.onblocked = () => finish("blocked");
      request.onerror = () => finish("error");
    } catch {
      finish("error");
    }
  });
}

export async function clearAdvancedEditorBrowserStorage(): Promise<AdvancedEditorStorageClearResult> {
  const [photoCraftResult, cacheStatus, localStorageStatus, wordCraftDbStatus] = await Promise.all([
    clearPhotoCraftBrowserStorage().catch((): AdvancedEditorStorageClearResult => ({ status: "error" })),
    clearOfficeCaches(),
    Promise.resolve(clearCraftLocalStorageKeys()),
    deleteIndexedDatabase(WORDCRAFT_DATABASE_NAME),
  ]);
  const statuses: AdvancedEditorStorageClearStatus[] = [
    photoCraftResult.status,
    cacheStatus,
    localStorageStatus,
    wordCraftDbStatus,
  ];
  if (statuses.includes("blocked")) {
    return { status: "blocked" };
  }
  if (statuses.includes("error")) {
    return { status: "error" };
  }
  return { status: "ok" };
}
