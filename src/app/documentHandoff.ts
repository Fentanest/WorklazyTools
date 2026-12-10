const DATABASE = "worklazy-document-transition";
const STORE = "handoffs";
const TTL_MS = 30_000;
export type DocumentHandoffOwner = "document-compare" | "hwp-editor";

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

function readToken(owner: DocumentHandoffOwner): HandoffToken | undefined {
  try {
    const raw = sessionStorage.getItem(tokenKey(owner));
    if (!raw) return undefined;
    const token = JSON.parse(raw);
    return typeof token.id === "string"
      && typeof token.destination === "string"
      && canonicalDestination(token.destination) === canonicalDestination(location.href)
      && Number.isFinite(token.expiresAt) ? token : undefined;
  } catch { return undefined; }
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
    sessionStorage.setItem(tokenKey(owner), JSON.stringify(token));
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
  sessionStorage.removeItem(tokenKey(owner));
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

export function purgeExpiredDocumentHandoffs(): Promise<void> {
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
