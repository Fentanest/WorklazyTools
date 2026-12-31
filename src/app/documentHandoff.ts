const DATABASE = "worklazy-document-transition";
const STORE = "handoffs";
const TTL_MS = 30_000;
const DOCUMENT_HANDOFF_OWNERS = ["document-compare", "hwp-editor", "office-editor", "photo-editor"] as const;
export type DocumentHandoffOwner = (typeof DOCUMENT_HANDOFF_OWNERS)[number];

interface HandoffToken {
  id: string;
  destination: string;
  expiresAt: number;
}
interface HandoffRecord<T> extends HandoffToken {
  owner: DocumentHandoffOwner;
  payload: T;
}

const tokenKey = (owner: DocumentHandoffOwner) => `worklazy-document-transition:${owner}`;

async function transact<T>(action: (store: IDBObjectStore, result: (value: T) => void) => void): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    let blocked = false;
    request.onblocked = () => { blocked = true; reject(new Error("Storage is blocked")); };
    request.onerror = () => reject(request.error);
    request.onupgradeneeded = () => {
      if (blocked) { request.transaction?.abort(); return; }
      request.result.createObjectStore(STORE, { keyPath: "id" }).createIndex("expiresAt", "expiresAt");
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      if (blocked) request.result.close();
      else resolve(request.result);
    };
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, "readwrite");
      let value: T;
      transaction.oncomplete = () => resolve(value);
      transaction.onabort = () => reject(transaction.error ?? new Error("Storage transaction aborted"));
      try { action(transaction.objectStore(STORE), next => { value = next; }); }
      catch (error) { transaction.abort(); reject(error); }
    });
  } finally { db.close(); }
}

export function canonicalDestination(href: string): string {
  try {
    const url = new URL(href);
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    return `${url.origin}${pathname}${url.search}${url.hash}`;
  } catch {
    return href;
  }
}

function parseMatchingToken(raw: string | null): HandoffToken | undefined {
  if (!raw) return undefined;
  try {
    const token = JSON.parse(raw);
    return typeof token.id === "string"
      && typeof token.destination === "string"
      && canonicalDestination(token.destination) === canonicalDestination(location.href)
      && Number.isFinite(token.expiresAt)
      && Date.now() < token.expiresAt
      ? token
      : undefined;
  } catch {
    return undefined;
  }
}

function readTokenFrom(storage: Storage | undefined, key: string): HandoffToken | undefined {
  if (!storage) return undefined;
  try {
    return parseMatchingToken(storage.getItem(key));
  } catch {
    return undefined;
  }
}

function safeStorage(kind: "localStorage" | "sessionStorage"): Storage | undefined {
  try {
    return kind === "localStorage"
      ? (typeof localStorage !== "undefined" ? localStorage : undefined)
      : (typeof sessionStorage !== "undefined" ? sessionStorage : undefined);
  } catch {
    return undefined;
  }
}

function readToken(owner: DocumentHandoffOwner): HandoffToken | undefined {
  const key = tokenKey(owner);
  const fromSession = readTokenFrom(safeStorage("sessionStorage"), key);
  if (fromSession) return fromSession;
  return readTokenFrom(safeStorage("localStorage"), key);
}

// The synchronous boot check has no side effects, including in Strict Mode.
export function hasDocumentHandoff(owner: DocumentHandoffOwner): boolean {
  return Boolean(readToken(owner));
}

export async function stageDocumentHandoff<T>(
  owner: DocumentHandoffOwner,
  destination: string,
  payload: T,
  current: () => boolean,
): Promise<boolean> {
  const token = { id: crypto.randomUUID(), destination, expiresAt: Date.now() + TTL_MS };
  await transact<void>(store => { store.add({ ...token, owner, payload } satisfies HandoffRecord<T>); });
  try {
    if (!current() || Date.now() >= token.expiresAt) {
      await transact<void>(store => { store.delete(token.id); });
      return false;
    }
    // Only a random capability and the destination enter tab storage.
    const key = tokenKey(owner);
    const raw = JSON.stringify(token);
    sessionStorage.setItem(key, raw);
    // Leaving a COOP-isolated browsing context group in Chromium restores the
    // previous group's stale sessionStorage, so mirror the 30s one-shot
    // capability token in same-origin localStorage for the return handoff.
    if (typeof window !== "undefined" && window.crossOriginIsolated) {
      try {
        safeStorage("localStorage")?.setItem(key, raw);
      } catch {
        // Fall back to sessionStorage when localStorage is unavailable.
      }
    }
  } catch (error) {
    await transact<void>(store => { store.delete(token.id); });
    throw error;
  }
  window.setTimeout(() => { void purgeExpiredDocumentHandoffs().catch(() => {}); }, TTL_MS);
  return true;
}

export async function takeDocumentHandoff<T>(owner: DocumentHandoffOwner): Promise<T | undefined> {
  const token = readToken(owner);
  if (!token) return Promise.resolve(undefined);
  const key = tokenKey(owner);
  try {
    safeStorage("sessionStorage")?.removeItem(key);
  } catch {}
  try {
    safeStorage("localStorage")?.removeItem(key);
  } catch {}
  // Claim and delete in one read/write transaction so two documents cannot
  // consume the same payload. Return it only after the delete commits.
  return transact<T | undefined>((store, result) => {
    const request = store.get(token.id);
    request.onsuccess = () => {
      const record: HandoffRecord<T> | undefined = request.result;
      if (
        !record
        || record.owner !== owner
        || canonicalDestination(record.destination) !== canonicalDestination(location.href)
        || record.expiresAt !== token.expiresAt
      ) return;
      store.delete(token.id);
      if (Date.now() < record.expiresAt) result(record.payload);
    };
  });
}

function purgeExpiredLocalStorageTokens() {
  const storage = safeStorage("localStorage");
  if (!storage) return;
  const now = Date.now();
  for (const owner of DOCUMENT_HANDOFF_OWNERS) {
    const key = tokenKey(owner);
    try {
      const raw = storage.getItem(key);
      if (!raw) continue;
      const token = JSON.parse(raw);
      if (!Number.isFinite(token?.expiresAt) || now >= token.expiresAt) {
        storage.removeItem(key);
      }
    } catch {
      try { storage.removeItem(key); } catch {}
    }
  }
}

export function purgeExpiredDocumentHandoffs(): Promise<void> {
  purgeExpiredLocalStorageTokens();
  return transact<void>(store => {
    const request = store.index("expiresAt").openKeyCursor(IDBKeyRange.upperBound(Date.now()));
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      store.delete(cursor.primaryKey);
      cursor.continue();
    };
  });
}

let transferredOwner: DocumentHandoffOwner | undefined;
let transferResetTimer: number | undefined;

export function navigateWithDocumentHandoff(owner: DocumentHandoffOwner, navigate: () => void) {
  transferredOwner = owner;
  if (transferResetTimer !== undefined) window.clearTimeout(transferResetTimer);
  try {
    navigate();
  } finally {
    // Beforeunload may dispatch asynchronously after location.assign() or history.back().
    transferResetTimer = window.setTimeout(() => {
      transferredOwner = undefined;
      transferResetTimer = undefined;
    }, 1_500);
  }
}

export function takeTransferredDocumentOwner() {
  const owner = transferredOwner;
  transferredOwner = undefined;
  if (transferResetTimer !== undefined) {
    window.clearTimeout(transferResetTimer);
    transferResetTimer = undefined;
  }
  return owner;
}
