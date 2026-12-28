import { useSyncExternalStore } from "react";
import { isToolPublished } from "./publicService.ts";
import { stripSiteBasePath } from "./siteBasePath.ts";
import { WORK_DESK_LIMITS, WORK_DESK_SESSION_KEYS } from "./workDeskTypes.ts";
import type {
  ActiveRoutineSession,
  RoutineDefinition,
  RoutinePendingTransfer,
} from "./workDeskTypes.ts";
import {
  clearRoutinePendingTransfer,
  readRoutinePendingTransfer,
  workDeskStore,
  writeRoutinePendingTransfer,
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
  {
    id: "document-table-cleanup",
    name: "Document table cleanup",
    nameKey: "workdesk.routines.builtIn.documentTableCleanup",
    builtIn: true,
    steps: [
      { toolId: "table-extractor", entryPath: "/tools/table-extractor", receiverId: "table-extractor", autoHandoff: true },
      { toolId: "excel-cleaner", entryPath: "/tools/excel-cleaner", receiverId: "excel-cleaner", autoHandoff: true },
    ],
  },
  {
    id: "submission-size-fit",
    name: "Submission size fit",
    nameKey: "workdesk.routines.builtIn.submissionSizeFit",
    builtIn: true,
    steps: [
      { toolId: "pre-send-check", entryPath: "/tools/pre-send-check", receiverId: "pre-send-check", autoHandoff: true },
      { toolId: "document-compressor", entryPath: "/tools/document-compressor", receiverId: "document-compressor", autoHandoff: true },
    ],
  },
];

export function isRoutinePublished(routine: RoutineDefinition): boolean {
  return routine.steps.every(step => isToolPublished(step.toolId));
}

export function getAllRoutines(
  customRoutines: readonly RoutineDefinition[] = workDeskStore.getSnapshot().customRoutines,
): RoutineDefinition[] {
  return [...BUILT_IN_ROUTINES, ...customRoutines].filter(isRoutinePublished);
}

export function findRoutineById(
  id: string,
  customRoutines?: readonly RoutineDefinition[],
): RoutineDefinition | undefined {
  return getAllRoutines(customRoutines).find(routine => routine.id === id);
}

type StorageAccess = () => Pick<Storage, "getItem" | "setItem" | "removeItem">;

interface RoutineTransferAccess {
  read: () => RoutinePendingTransfer | null;
  write: (transfer: RoutinePendingTransfer) => boolean;
  clear: () => boolean;
}

const defaultRoutineTransferAccess: RoutineTransferAccess = {
  read: () => readRoutinePendingTransfer(),
  write: (transfer) => writeRoutinePendingTransfer(transfer),
  clear: () => clearRoutinePendingTransfer(),
};

function isValidIndex(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function normalizeRoutineTransferPath(
  pathname: string,
  baseUrl: string = import.meta.env?.BASE_URL ?? "/",
): string {
  let path = pathname;
  try {
    path = new URL(pathname, "https://worklazy.invalid").pathname;
  } catch {
    path = pathname.split(/[?#]/, 1)[0] ?? "/";
  }
  const stripped = stripSiteBasePath(path, baseUrl) ?? path;
  const trimmed = stripped.replace(/\/+$/, "");
  return trimmed === "" ? "/" : trimmed;
}

function isAwaitingIsolationReloadDefault(): boolean {
  if (typeof document === "undefined" || typeof window === "undefined") return false;
  if (!document.querySelector('meta[name="worklazy-office-isolation"], meta[name="worklazy-excel-preserve-isolation"], meta[name="worklazy-video-isolation"]')) return false;
  if (window.crossOriginIsolated !== false) return false;
  return Boolean(window.isSecureContext && "serviceWorker" in navigator);
}

export function createRoutineSessionStore(
  storage: StorageAccess,
  transferAccess: RoutineTransferAccess = defaultRoutineTransferAccess,
  options: {
    isAwaitingIsolationReload?: () => boolean;
    getCurrentPathname?: () => string;
  } = {},
) {
  const isAwaitingIsolationReload = options.isAwaitingIsolationReload ?? isAwaitingIsolationReloadDefault;
  const getCurrentPathname = options.getCurrentPathname
    ?? (() => (typeof window === "undefined" ? "/" : window.location.pathname));
  let snapshot: ActiveRoutineSession | null = null;
  let initialized = false;
  let bootConsumed = false;
  const listeners = new Set<() => void>();

  function publish() {
    for (const listener of [...listeners]) listener();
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
      return { routineId: record.routineId, stepIndex: record.stepIndex };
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

  function readPendingTransfer(): RoutinePendingTransfer | null {
    try {
      const pending = transferAccess.read();
      if (!pending) return null;
      if (typeof pending.routineId !== "string" || !isValidIndex(pending.stepIndex)) return null;
      if (typeof pending.targetPath !== "string" || !isValidIndex(pending.createdAt)) return null;
      return pending;
    } catch {
      return null;
    }
  }

  function writePendingTransfer(transfer: RoutinePendingTransfer): boolean {
    try {
      return transferAccess.write(transfer);
    } catch {
      return false;
    }
  }

  function clearPendingTransfer(): boolean {
    try {
      return transferAccess.clear();
    } catch {
      return false;
    }
  }

  function consumeRoutineIsolationTransferOnBoot(currentPathname: string): boolean {
    if (bootConsumed) return false;
    if (isAwaitingIsolationReload()) return false;
    bootConsumed = true;
    const pending = readPendingTransfer();
    if (!pending) return false;
    if (Date.now() - pending.createdAt > WORK_DESK_LIMITS.routineTransferTtlMs) {
      clearPendingTransfer();
      return false;
    }
    if (normalizeRoutineTransferPath(currentPathname) !== pending.targetPath) return false;
    const routine = findRoutineById(pending.routineId);
    let adopted: ActiveRoutineSession | null = null;
    if (routine && pending.stepIndex < routine.steps.length) {
      adopted = { routineId: pending.routineId, stepIndex: pending.stepIndex };
      writeLocal(adopted);
      snapshot = adopted;
    }
    clearPendingTransfer();
    return adopted !== null;
  }

  function prepareIsolationTransfer(targetPathname: string): void {
    const active = readLocal();
    writeLocal(null);
    snapshot = null;
    initialized = true;
    if (active) {
      writePendingTransfer({
        routineId: active.routineId,
        stepIndex: active.stepIndex,
        targetPath: normalizeRoutineTransferPath(targetPathname),
        createdAt: Date.now(),
      });
    }
    publish();
  }

  function getSnapshot(): ActiveRoutineSession | null {
    if (!initialized) {
      if (isAwaitingIsolationReload()) return null;
      consumeRoutineIsolationTransferOnBoot(getCurrentPathname());
      snapshot = readLocal();
      initialized = true;
    }
    return snapshot;
  }

  function startRoutine(routineId: string, stepIndex = 0): boolean {
    if (typeof routineId !== "string" || !isValidIndex(stepIndex)) return false;
    const routine = findRoutineById(routineId);
    if (!routine || stepIndex >= routine.steps.length) return false;
    const next: ActiveRoutineSession = { routineId, stepIndex };
    if (!writeLocal(next)) return false;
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
    const next: ActiveRoutineSession = { routineId: current.routineId, stepIndex };
    if (!writeLocal(next)) return false;
    snapshot = next;
    publish();
    return true;
  }

  function clearRoutine(): boolean {
    try {
      storage().removeItem(WORK_DESK_SESSION_KEYS.activeRoutine);
    } catch {
      return false;
    }
    snapshot = null;
    initialized = true;
    publish();
    return true;
  }

  function refresh() {
    snapshot = readLocal();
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
    prepareIsolationTransfer,
    consumeRoutineIsolationTransferOnBoot,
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
