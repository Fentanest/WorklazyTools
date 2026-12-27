export const LAUNCH_QUEUE_TTL_MS = 60_000;

interface FileSystemFileHandleLike {
  getFile?: () => Promise<File>;
}

interface LaunchParamsLike {
  files?: FileSystemFileHandleLike[] | ArrayLike<FileSystemFileHandleLike>;
}

interface LaunchQueueLike {
  setConsumer: (consumer: (params: LaunchParamsLike) => void) => void;
}

interface QueuedFile {
  file: File;
  addedAt: number;
}

let queue: QueuedFile[] = [];
const registeredQueues = new WeakSet<object>();
const listeners = new Set<() => void>();

function publish() {
  for (const listener of [...listeners]) listener();
}

function purgeExpired(now: number) {
  const before = queue.length;
  queue = queue.filter(entry => now - entry.addedAt < LAUNCH_QUEUE_TTL_MS);
  return before !== queue.length;
}

export function initLaunchQueueConsumer(): boolean {
  if (typeof window === "undefined") return false;
  const launchQueue = (window as unknown as { launchQueue?: LaunchQueueLike }).launchQueue;
  if (!launchQueue || typeof launchQueue.setConsumer !== "function") return false;
  if (registeredQueues.has(launchQueue)) return true;
  try {
    launchQueue.setConsumer((params) => {
      const handles = params && params.files && typeof params.files !== "string"
        ? Array.from(params.files as ArrayLike<FileSystemFileHandleLike>)
        : [];
      const loads = handles.map(async (handle) => {
        if (!handle || typeof handle.getFile !== "function") return null;
        try {
          return await handle.getFile();
        } catch {
          return null;
        }
      });
      void Promise.all(loads).then((files) => {
        const ready = files.filter((file): file is File => file !== null && file !== undefined);
        if (ready.length > 0) enqueueLaunchedFiles(ready);
      });
    });
    registeredQueues.add(launchQueue);
    return true;
  } catch {
    return false;
  }
}

export function enqueueLaunchedFiles(files: File[], now: number = Date.now()): void {
  if (!Array.isArray(files) || files.length === 0) return;
  purgeExpired(now);
  for (const file of files) {
    if (!file) continue;
    queue.push({ file, addedAt: now });
  }
  if (queue.length > 0) publish();
}

export function hasPendingLaunchedFiles(now: number = Date.now()): boolean {
  purgeExpired(now);
  return queue.length > 0;
}

export function consumeLaunchedFiles(now: number = Date.now()): File[] {
  purgeExpired(now);
  if (queue.length === 0) return [];
  const files = queue.map(entry => entry.file);
  queue = [];
  publish();
  return files;
}

export function clearLaunchedFiles(): void {
  if (queue.length === 0) return;
  queue = [];
  publish();
}

export function subscribeLaunchQueue(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
