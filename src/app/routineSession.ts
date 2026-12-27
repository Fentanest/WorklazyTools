import { useSyncExternalStore } from "react";
import { WORK_DESK_SESSION_KEYS } from "./workDeskTypes.ts";
import type { ActiveRoutineSession, RoutineDefinition } from "./workDeskTypes.ts";
import { workDeskStore } from "./workDeskStore.ts";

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

function isValidIndex(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function createRoutineSessionStore(storage: StorageAccess) {
  let snapshot: ActiveRoutineSession | null = null;
  let initialized = false;
  const listeners = new Set<() => void>();

  function publish() {
    for (const listener of [...listeners]) listener();
  }

  function load(): ActiveRoutineSession | null {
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

  function getSnapshot(): ActiveRoutineSession | null {
    if (!initialized) {
      snapshot = load();
      initialized = true;
    }
    return snapshot;
  }

  function write(session: ActiveRoutineSession | null): boolean {
    try {
      if (session === null) storage().removeItem(WORK_DESK_SESSION_KEYS.activeRoutine);
      else storage().setItem(WORK_DESK_SESSION_KEYS.activeRoutine, JSON.stringify(session));
      return true;
    } catch {
      return false;
    }
  }

  function startRoutine(routineId: string, stepIndex = 0): boolean {
    if (typeof routineId !== "string" || !isValidIndex(stepIndex)) return false;
    const routine = findRoutineById(routineId);
    if (!routine || stepIndex >= routine.steps.length) return false;
    const next: ActiveRoutineSession = { routineId, stepIndex };
    if (!write(next)) return false;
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
    if (!write(next)) return false;
    snapshot = next;
    publish();
    return true;
  }

  function clearRoutine(): boolean {
    const ok = write(null);
    if (!ok) return false;
    snapshot = null;
    initialized = true;
    publish();
    return true;
  }

  function refresh() {
    snapshot = load();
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
