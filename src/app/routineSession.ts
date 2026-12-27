import { useSyncExternalStore } from "react";
import { WORK_DESK_LIMITS, WORK_DESK_SESSION_KEYS } from "./workDeskTypes.ts";
import type {
  ActiveRoutineSession,
  RoutineDefinition,
  RoutineOneShotClear,
  RoutinePendingHandoff,
  RoutineSessionBridgeEntry,
} from "./workDeskTypes.ts";
import {
  consumeRoutineOneShotClear,
  consumeRoutinePendingHandoff,
  readRoutineOneShotClear,
  readRoutinePendingHandoff,
  readRoutineSessionBridge,
  workDeskStore,
  writeRoutineOneShotClear,
  writeRoutineSessionBridge,
} from "./workDeskStore.ts";

export const BUILT_IN_ROUTINES: readonly RoutineDefinition[] = [
  {
    id: "report-send",
    name: "Report send",
    nameKey: "workdesk.routines.builtIn.reportSend",
    builtIn: true,
    steps: [
      { toolId: "pre-send-check", entryPath: "/tools/pre-send-check", receiverId: "pre-send-check", autoHandoff: true },
      {
        toolId: "pdf-converter",
        entryPath: "/tools/pdf-converter/document-to-pdf",
        isolatedReceiverId: "document-to-pdf",
        autoHandoff: true,
      },
      { toolId: "pdf-editor", entryPath: "/tools/pdf-editor/finish", autoHandoff: false },
    ],
  },
  {
    id: "revision-reply",
    name: "Revision reply",
    nameKey: "workdesk.routines.builtIn.revisionReply",
    builtIn: true,
    steps: [
      { toolId: "document-compare", entryPath: "/tools/document-compare", receiverId: "document-compare", autoHandoff: true },
      { toolId: "pre-send-check", entryPath: "/tools/pre-send-check", receiverId: "pre-send-check", autoHandoff: true },
    ],
  },
  {
    id: "monthly-rollup",
    name: "Monthly rollup",
    nameKey: "workdesk.routines.builtIn.monthlyRollup",
    builtIn: true,
    steps: [
      { toolId: "excel-merger", entryPath: "/tools/excel-merger", receiverId: "excel-merger", autoHandoff: true },
      { toolId: "excel-cleaner", entryPath: "/tools/excel-cleaner", receiverId: "excel-cleaner", autoHandoff: true },
      { toolId: "excel-compare", entryPath: "/tools/excel-compare", receiverId: "excel-compare", autoHandoff: true },
    ],
  },
  {
    id: "scan-bundle",
    name: "Scan bundle",
    nameKey: "workdesk.routines.builtIn.scanBundle",
    builtIn: true,
    steps: [
      { toolId: "pdf-converter", entryPath: "/tools/pdf-converter/image-to-pdf", receiverId: "image-to-pdf", autoHandoff: true },
      { toolId: "pdf-editor", entryPath: "/tools/pdf-editor", receiverId: "pdf-organize", autoHandoff: true },
      { toolId: "pdf-editor", entryPath: "/tools/pdf-editor/watermark", receiverId: "pdf-finish", autoHandoff: true },
    ],
  },
];

export function getAllRoutines(
  customRoutines: readonly RoutineDefinition[] = workDeskStore.getSnapshot().customRoutines,
): RoutineDefinition[] {
  return [...BUILT_IN_ROUTINES, ...customRoutines];
}

export function findRoutineById(
  id: string,
  customRoutines?: readonly RoutineDefinition[],
): RoutineDefinition | undefined {
  return getAllRoutines(customRoutines).find(routine => routine.id === id);
}

type StorageAccess = () => Pick<Storage, "getItem" | "setItem" | "removeItem">;

interface RoutineSessionBridgeAccess {
  read: (tabId: string) => RoutineSessionBridgeEntry | null;
  write: (tabId: string, entry: RoutineSessionBridgeEntry, options?: { pendingHandoff?: RoutinePendingHandoff | null }) => boolean;
  readPendingHandoff?: () => RoutinePendingHandoff | null;
  consumePendingHandoff?: () => boolean;
  readOneShotClear?: () => RoutineOneShotClear | null;
  consumeOneShotClear?: () => boolean;
  writeOneShotClear?: (tabId: string, seq: number, expiresAt: number) => boolean;
}

const defaultRoutineSessionBridge: RoutineSessionBridgeAccess = {
  read: (tabId) => readRoutineSessionBridge(tabId),
  write: (tabId, entry, options) => writeRoutineSessionBridge(tabId, entry, options),
  readPendingHandoff: () => readRoutinePendingHandoff(),
  consumePendingHandoff: () => consumeRoutinePendingHandoff(),
  readOneShotClear: () => readRoutineOneShotClear(),
  consumeOneShotClear: () => consumeRoutineOneShotClear(),
  writeOneShotClear: (tabId, seq, expiresAt) => writeRoutineOneShotClear(tabId, seq, expiresAt),
};

function isValidIndex(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isValidSeq(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function createTabId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") return `tab-${cryptoApi.randomUUID()}`;
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createRoutineSessionStore(
  storage: StorageAccess,
  bridgeAccess: RoutineSessionBridgeAccess = defaultRoutineSessionBridge,
  options: { isIsolated?: () => boolean } = {},
) {
  const isIsolated = options.isIsolated
    ?? (() => typeof globalThis.crossOriginIsolated === "boolean" && globalThis.crossOriginIsolated);
  let snapshot: ActiveRoutineSession | null = null;
  let initialized = false;
  let fallbackTabId: string | null = null;
  const listeners = new Set<() => void>();

  function publish() {
    for (const listener of [...listeners]) listener();
  }

  function ensureTabId(): string {
    try {
      const existing = storage().getItem(WORK_DESK_SESSION_KEYS.routineTabId);
      if (typeof existing === "string" && existing.length > 0) return existing;
    } catch {
      if (fallbackTabId) return fallbackTabId;
      fallbackTabId = createTabId();
      return fallbackTabId;
    }
    const created = createTabId();
    try {
      storage().setItem(WORK_DESK_SESSION_KEYS.routineTabId, created);
    } catch {
      if (fallbackTabId) return fallbackTabId;
      fallbackTabId = created;
    }
    return created;
  }

  function readStoredTabId(): string | null {
    try {
      const existing = storage().getItem(WORK_DESK_SESSION_KEYS.routineTabId);
      return typeof existing === "string" && existing.length > 0 ? existing : null;
    } catch {
      return null;
    }
  }

  function writeTabId(tabId: string): boolean {
    try {
      storage().setItem(WORK_DESK_SESSION_KEYS.routineTabId, tabId);
      return true;
    } catch {
      return false;
    }
  }

  function readLocal(): ActiveRoutineSession | null {
    try {
      const raw = storage().getItem(WORK_DESK_SESSION_KEYS.activeRoutine);
      if (raw === null || raw === undefined) return null;
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
      const record = parsed as Record<string, unknown>;
      if (typeof record.routineId !== "string" || !isValidIndex(record.stepIndex)) return null;
      const routine = findRoutineById(record.routineId);
      if (!routine || record.stepIndex >= routine.steps.length) return null;
      const seq = isValidSeq(record.seq) ? record.seq : 0;
      return { routineId: record.routineId, stepIndex: record.stepIndex, seq };
    } catch {
      return null;
    }
  }

  function readBridge(tabId: string): RoutineSessionBridgeEntry | null {
    try {
      const entry = bridgeAccess.read(tabId);
      if (!entry || !isValidSeq(entry.seq) || typeof entry.cleared !== "boolean") return null;
      return entry;
    } catch {
      return null;
    }
  }

  function writeLocal(session: ActiveRoutineSession | null): boolean {
    try {
      if (session === null) storage().removeItem(WORK_DESK_SESSION_KEYS.activeRoutine);
      else storage().setItem(WORK_DESK_SESSION_KEYS.activeRoutine, JSON.stringify(session));
      return true;
    } catch {
      return false;
    }
  }

  function writeBridge(
    tabId: string,
    entry: RoutineSessionBridgeEntry,
    options?: { pendingHandoff?: RoutinePendingHandoff | null },
  ): boolean {
    try {
      return bridgeAccess.write(tabId, entry, options);
    } catch {
      return false;
    }
  }

  function readPendingHandoff(): RoutinePendingHandoff | null {
    if (!bridgeAccess.readPendingHandoff) return null;
    try {
      return bridgeAccess.readPendingHandoff();
    } catch {
      return null;
    }
  }

  function consumePendingHandoff(): boolean {
    if (!bridgeAccess.consumePendingHandoff) return false;
    try {
      return bridgeAccess.consumePendingHandoff();
    } catch {
      return false;
    }
  }

  function readOneShotClear(): RoutineOneShotClear | null {
    if (!bridgeAccess.readOneShotClear) return null;
    try {
      return bridgeAccess.readOneShotClear();
    } catch {
      return null;
    }
  }

  function consumeOneShotClear(): boolean {
    if (!bridgeAccess.consumeOneShotClear) return false;
    try {
      return bridgeAccess.consumeOneShotClear();
    } catch {
      return false;
    }
  }

  function recordOneShotClear(tabId: string, seq: number, expiresAt: number): boolean {
    if (!bridgeAccess.writeOneShotClear) return false;
    try {
      return bridgeAccess.writeOneShotClear(tabId, seq, expiresAt);
    } catch {
      return false;
    }
  }

  function validateBridgeSession(entry: RoutineSessionBridgeEntry): ActiveRoutineSession | null {
    if (entry.cleared) return null;
    if (typeof entry.routineId !== "string" || !isValidIndex(entry.stepIndex)) return null;
    const routine = findRoutineById(entry.routineId);
    if (!routine || entry.stepIndex >= routine.steps.length) return null;
    return { routineId: entry.routineId, stepIndex: entry.stepIndex, seq: entry.seq };
  }

  function reconcile(): ActiveRoutineSession | null {
    if (!isIsolated()) {
      if (readOneShotClear()) {
        writeLocal(null);
        consumeOneShotClear();
        return null;
      }
      const pending = readPendingHandoff();
      if (pending && pending.expiresAt > Date.now()) {
        const existingTabId = readStoredTabId();
        const local = readLocal();
        const existingBridge = existingTabId ? readBridge(existingTabId) : null;
        if (!existingTabId || (!local && !existingBridge)) {
          consumePendingHandoff();
          writeTabId(pending.tabId);
          const routine = findRoutineById(pending.routineId);
          if (routine && isValidIndex(pending.stepIndex) && pending.stepIndex < routine.steps.length && isValidSeq(pending.seq)) {
            const adopted: ActiveRoutineSession = {
              routineId: pending.routineId,
              stepIndex: pending.stepIndex,
              seq: pending.seq,
            };
            writeLocal(adopted);
            return adopted;
          }
          writeLocal(null);
          return null;
        }
      }
    }
    const tabId = ensureTabId();
    const local = readLocal();
    const bridgeEntry = readBridge(tabId);
    const localSeq = local?.seq ?? 0;
    if (bridgeEntry && bridgeEntry.seq > localSeq) {
      if (bridgeEntry.cleared) {
        writeLocal(null);
        return null;
      }
      const adopted = validateBridgeSession(bridgeEntry);
      if (adopted) {
        writeLocal(adopted);
        return adopted;
      }
    }
    if (bridgeEntry && bridgeEntry.seq === localSeq) {
      if (bridgeEntry.cleared) {
        writeLocal(null);
        return null;
      }
      if (!local) {
        const adopted = validateBridgeSession(bridgeEntry);
        if (adopted) {
          writeLocal(adopted);
          return adopted;
        }
      }
    }
    return local;
  }

  function getSnapshot(): ActiveRoutineSession | null {
    if (!initialized) {
      snapshot = reconcile();
      initialized = true;
    }
    return snapshot;
  }

  function nextSequence(tabId: string, localOverride?: ActiveRoutineSession | null): number {
    const local = localOverride !== undefined ? localOverride : readLocal();
    const bridgeEntry = readBridge(tabId);
    return Math.max(local?.seq ?? 0, bridgeEntry?.seq ?? 0, snapshot?.seq ?? 0) + 1;
  }

  function startRoutine(routineId: string, stepIndex = 0): boolean {
    if (typeof routineId !== "string" || !isValidIndex(stepIndex)) return false;
    const routine = findRoutineById(routineId);
    if (!routine || stepIndex >= routine.steps.length) return false;
    const tabId = ensureTabId();
    const seq = nextSequence(tabId);
    const next: ActiveRoutineSession = { routineId, stepIndex, seq };
    if (!writeLocal(next)) return false;
    const now = Date.now();
    const bridgeOptions = isIsolated()
      ? {
          pendingHandoff: {
            tabId,
            seq,
            routineId,
            stepIndex,
            expiresAt: now + WORK_DESK_LIMITS.routineSessionOneShotTtlMs,
          },
        }
      : undefined;
    writeBridge(tabId, { seq, cleared: false, routineId, stepIndex, updatedAt: now }, bridgeOptions);
    snapshot = next;
    initialized = true;
    publish();
    return true;
  }

  function advanceRoutineStep(stepIndex: number): boolean {
    const current = getSnapshot();
    if (!current || !isValidIndex(stepIndex)) return false;
    const routine = findRoutineById(current.routineId);
    if (!routine || stepIndex >= routine.steps.length) return false;
    const tabId = ensureTabId();
    const seq = nextSequence(tabId);
    const next: ActiveRoutineSession = { routineId: current.routineId, stepIndex, seq };
    if (!writeLocal(next)) return false;
    const now = Date.now();
    const bridgeOptions = isIsolated()
      ? {
          pendingHandoff: {
            tabId,
            seq,
            routineId: current.routineId,
            stepIndex,
            expiresAt: now + WORK_DESK_LIMITS.routineSessionOneShotTtlMs,
          },
        }
      : undefined;
    writeBridge(tabId, { seq, cleared: false, routineId: current.routineId, stepIndex, updatedAt: now }, bridgeOptions);
    snapshot = next;
    publish();
    return true;
  }

  function clearRoutine(): boolean {
    const tabId = ensureTabId();
    const seq = nextSequence(tabId);
    if (!writeLocal(null)) return false;
    writeBridge(tabId, { seq, cleared: true, updatedAt: Date.now() }, { pendingHandoff: null });
    snapshot = null;
    initialized = true;
    publish();
    return true;
  }

  function clearWorkDeskAndRoutine(clearDesk: () => boolean): boolean {
    if (!isIsolated()) {
      clearRoutine();
      return clearDesk();
    }
    if (!readStoredTabId() && !readLocal() && !snapshot) return clearDesk();
    const tabId = ensureTabId();
    const seq = nextSequence(tabId);
    writeLocal(null);
    snapshot = null;
    initialized = true;
    const cleared = clearDesk();
    recordOneShotClear(tabId, seq, Date.now() + WORK_DESK_LIMITS.routineSessionOneShotTtlMs);
    publish();
    return cleared;
  }

  function refresh() {
    snapshot = reconcile();
    initialized = true;
    publish();
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }

  return {
    getSnapshot,
    subscribe,
    refresh,
    startRoutine,
    advanceRoutineStep,
    clearRoutine,
    clearWorkDeskAndRoutine,
  };
}

export const routineSessionStore = createRoutineSessionStore(() => window.sessionStorage);

export function useActiveRoutine(): ActiveRoutineSession | null {
  return useSyncExternalStore(
    routineSessionStore.subscribe,
    routineSessionStore.getSnapshot,
    () => null,
  );
}
