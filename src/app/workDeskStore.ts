import { useSyncExternalStore } from "react";
import { tools } from "./toolRegistry.ts";
import { fileAccepts, isolatedFileAccepts } from "./fileAccepts.ts";
import {
  WORK_DESK_LIMITS,
  WORK_DESK_STORAGE_KEYS,
} from "./workDeskTypes.ts";
import type {
  LeaveBasis,
  RoutineDefinition,
  RoutinePendingHandoff,
  RoutineOneShotClear,
  RoutineSessionBridgeEntry,
  RoutineStep,
  ToolPresetItem,
  ToolPresetOptionValue,
  UtilityStatsDelta,
  UtilityStatsState,
  WorkDeskBackupPayload,
  WorkDeskBackupPreview,
  WorkDeskBackupValidationResult,
  WorkDeskEnabledFlags,
  WorkDeskReceiverId,
  WorkDeskSnapshot,
  WorkDeskStorageKind,
  WorkProfile,
  WorkProfileInput,
} from "./workDeskTypes.ts";

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const BACKUP_MAX_BYTES = 128 * 1024;
const PROFILE_FIELD_MAX = WORK_DESK_LIMITS.profileFieldMaxLength;

const DEFAULT_TOOL_IDS: ReadonlySet<string> = new Set([
  ...tools.map(tool => tool.id),
  "pre-send-check",
  "video-studio",
]);

const PROFILE_STRING_KEYS = [
  "name",
  "englishName",
  "title",
  "department",
  "company",
  "phone",
  "extension",
  "email",
  "watermarkText",
  "hireDate",
] as const;

const PROFILE_ALLOWED_KEYS = new Set<string>([
  "v",
  "updatedAt",
  "leaveBasis",
  "fiscalStartMonth",
  "companyHolidays",
  "homeCityId",
  "frequentCityIds",
  ...PROFILE_STRING_KEYS,
]);

const BACKUP_ROOT_KEYS = [
  "v",
  "exportedAt",
  "profile",
  "presets",
  "routines",
  "retentionDismissed",
  "utilityStats",
] as const;

const UTILITY_STAT_KEYS = [
  "v",
  "completedRuns",
  "preflightChecks",
  "issuesCaught",
  "metadataScrubbed",
  "updatedAt",
] as const;

interface RoutinesData {
  items: RoutineDefinition[];
  sessionBridge: Record<string, RoutineSessionBridgeEntry>;
  pendingHandoff?: RoutinePendingHandoff;
  oneShotClear?: RoutineOneShotClear;
}

interface KindValues {
  profile: WorkProfile;
  presets: ToolPresetItem[];
  routines: RoutineDefinition[];
  retentionDismissed: string[];
  utilityStats: UtilityStatsState;
}

type ReadResult<K extends WorkDeskStorageKind> =
  | { status: "absent" }
  | { status: "corrupt" }
  | { status: "ok"; value: KindValues[K] };

type StorageAccess = () => Pick<Storage, "getItem" | "setItem" | "removeItem">;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function cleanText(value: string, maxLength: number = PROFILE_FIELD_MAX): string {
  return value.replace(CONTROL_CHARS, "").trim().slice(0, maxLength);
}

function cleanOptionString(value: string): string {
  return value.replace(CONTROL_CHARS, "").slice(0, PROFILE_FIELD_MAX);
}

function emptyProfile(): WorkProfile {
  return { v: 1, updatedAt: 0 };
}

function emptyStats(): UtilityStatsState {
  return {
    v: 1,
    completedRuns: 0,
    preflightChecks: 0,
    issuesCaught: 0,
    metadataScrubbed: 0,
    updatedAt: 0,
  };
}

function emptyKindValue<K extends WorkDeskStorageKind>(kind: K): KindValues[K] {
  switch (kind) {
    case "profile":
      return emptyProfile() as KindValues[K];
    case "presets":
      return [] as unknown as KindValues[K];
    case "routines":
      return [] as unknown as KindValues[K];
    case "retentionDismissed":
      return [] as unknown as KindValues[K];
    default:
      return emptyStats() as KindValues[K];
  }
}

function hasProfileData(profile: WorkProfile): boolean {
  for (const key of PROFILE_STRING_KEYS) {
    if (typeof profile[key] === "string" && profile[key] !== "") return true;
  }
  if (profile.leaveBasis !== undefined) return true;
  if (profile.fiscalStartMonth !== undefined) return true;
  if (profile.companyHolidays && profile.companyHolidays.length > 0) return true;
  if (profile.homeCityId !== undefined && profile.homeCityId !== "") return true;
  if (profile.frequentCityIds && profile.frequentCityIds.length > 0) return true;
  return false;
}

function computeHasAnyData(snapshot: Omit<WorkDeskSnapshot, "hasAnyData">): boolean {
  if (hasProfileData(snapshot.profile)) return true;
  if (snapshot.presets.length > 0) return true;
  if (snapshot.customRoutines.length > 0) return true;
  if (snapshot.retentionDismissed.length > 0) return true;
  const stats = snapshot.utilityStats;
  return stats.completedRuns > 0
    || stats.preflightChecks > 0
    || stats.issuesCaught > 0
    || stats.metadataScrubbed > 0;
}

function finalizeSnapshot(base: Omit<WorkDeskSnapshot, "hasAnyData">): WorkDeskSnapshot {
  return { ...base, hasAnyData: computeHasAnyData(base) };
}

export const EMPTY_WORK_DESK_SNAPSHOT: WorkDeskSnapshot = finalizeSnapshot({
  profile: emptyProfile(),
  presets: [],
  customRoutines: [],
  retentionDismissed: [],
  utilityStats: emptyStats(),
  enabled: {
    profile: true,
    presets: true,
    routines: true,
    retentionDismissed: true,
    utilityStats: true,
  },
});

function normalizeProfileFields(raw: Record<string, unknown>): {
  fields: Omit<WorkProfile, "v" | "updatedAt">;
  skipped: number;
} {
  const fields: Omit<WorkProfile, "v" | "updatedAt"> = {};
  let skipped = 0;
  for (const key of PROFILE_STRING_KEYS) {
    if (!Object.hasOwn(raw, key)) continue;
    const value = raw[key];
    if (typeof value !== "string") { skipped++; continue; }
    const cleaned = cleanText(value);
    if (cleaned === "") continue;
    if (key === "hireDate" && !DATE_PATTERN.test(cleaned)) { skipped++; continue; }
    fields[key] = cleaned;
  }
  if (Object.hasOwn(raw, "leaveBasis")) {
    const value = raw.leaveBasis;
    if (value === "hire" || value === "fiscal") fields.leaveBasis = value as LeaveBasis;
    else skipped++;
  }
  if (Object.hasOwn(raw, "fiscalStartMonth")) {
    const value = raw.fiscalStartMonth;
    if (Number.isInteger(value) && typeof value === "number" && value >= 1 && value <= 12) {
      fields.fiscalStartMonth = value;
    } else skipped++;
  }
  if (Object.hasOwn(raw, "companyHolidays")) {
    const value = raw.companyHolidays;
    if (Array.isArray(value)) {
      const holidays: string[] = [];
      for (const item of value) {
        if (typeof item !== "string") { skipped++; continue; }
        const cleaned = cleanText(item);
        if (!DATE_PATTERN.test(cleaned)) { skipped++; continue; }
        if (!holidays.includes(cleaned) && holidays.length < WORK_DESK_LIMITS.companyHolidaysMaxCount) {
          holidays.push(cleaned);
        } else skipped++;
      }
      if (holidays.length > 0) fields.companyHolidays = holidays;
    } else skipped++;
  }
  if (Object.hasOwn(raw, "homeCityId")) {
    const value = raw.homeCityId;
    if (typeof value === "string") {
      const cleaned = cleanText(value);
      if (cleaned !== "") fields.homeCityId = cleaned;
    } else skipped++;
  }
  if (Object.hasOwn(raw, "frequentCityIds")) {
    const value = raw.frequentCityIds;
    if (Array.isArray(value)) {
      const cities: string[] = [];
      for (const item of value) {
        if (typeof item !== "string") { skipped++; continue; }
        const cleaned = cleanText(item);
        if (cleaned === "") { skipped++; continue; }
        if (!cities.includes(cleaned) && cities.length < WORK_DESK_LIMITS.frequentCitiesMaxCount) {
          cities.push(cleaned);
        } else skipped++;
      }
      if (cities.length > 0) fields.frequentCityIds = cities;
    } else skipped++;
  }
  return { fields, skipped };
}

function normalizeProfileForSave(input: Record<string, unknown>): Omit<WorkProfile, "v" | "updatedAt"> {
  return normalizeProfileFields(input).fields;
}

function profileFromUnknown(raw: unknown): WorkProfile | null {
  if (!isPlainObject(raw) || raw.v !== 1) return null;
  const { fields } = normalizeProfileFields(raw);
  const updatedAt = isNonNegativeSafeInteger(raw.updatedAt) ? raw.updatedAt : 0;
  return { v: 1, ...fields, updatedAt };
}

function normalizePresetOptions(raw: unknown): Record<string, ToolPresetOptionValue> | null {
  if (!isPlainObject(raw)) return null;
  const entries: Array<[string, ToolPresetOptionValue]> = [];
  for (const key of Object.keys(raw)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    if (key === "") continue;
    const value = raw[key];
    if (typeof value === "boolean") entries.push([key, value]);
    else if (typeof value === "number" && Number.isFinite(value)) entries.push([key, value]);
    else if (typeof value === "string") entries.push([key, cleanOptionString(value)]);
  }
  return Object.fromEntries(entries);
}

function normalizePresetItem(raw: unknown, validToolIds: ReadonlySet<string>): ToolPresetItem | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.id !== "string") return null;
  const id = cleanText(raw.id, 100);
  if (id === "") return null;
  if (typeof raw.toolId !== "string" || !validToolIds.has(raw.toolId)) return null;
  if (typeof raw.name !== "string") return null;
  const name = cleanText(raw.name, WORK_DESK_LIMITS.presetNameMaxLength);
  if (name === "") return null;
  if (typeof raw.savedAt !== "number" || !Number.isFinite(raw.savedAt) || raw.savedAt < 0) return null;
  const options = normalizePresetOptions(raw.options);
  if (options === null) return null;
  return { id, toolId: raw.toolId, name, savedAt: raw.savedAt, options };
}

function isValidReceiverId(value: string): value is WorkDeskReceiverId {
  return value === "pre-send-check" || Object.hasOwn(fileAccepts, value);
}

function isValidIsolatedReceiverId(value: string): boolean {
  return Object.hasOwn(isolatedFileAccepts, value);
}

function normalizeRoutineStep(raw: unknown, validToolIds: ReadonlySet<string>): RoutineStep | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.toolId !== "string" || !validToolIds.has(raw.toolId)) return null;
  if (typeof raw.entryPath !== "string") return null;
  const entryPath = cleanText(raw.entryPath, 200);
  if (!entryPath.startsWith("/")) return null;
  if (typeof raw.autoHandoff !== "boolean") return null;
  const step: RoutineStep = { toolId: raw.toolId, entryPath, autoHandoff: raw.autoHandoff };
  if (Object.hasOwn(raw, "receiverId") && raw.receiverId !== undefined) {
    if (typeof raw.receiverId !== "string" || !isValidReceiverId(raw.receiverId)) return null;
    step.receiverId = raw.receiverId;
  }
  if (Object.hasOwn(raw, "isolatedReceiverId") && raw.isolatedReceiverId !== undefined) {
    if (typeof raw.isolatedReceiverId !== "string" || !isValidIsolatedReceiverId(raw.isolatedReceiverId)) return null;
    step.isolatedReceiverId = raw.isolatedReceiverId as RoutineStep["isolatedReceiverId"];
  }
  if (Object.hasOwn(raw, "presetId") && raw.presetId !== undefined) {
    if (typeof raw.presetId !== "string") return null;
    const presetId = cleanText(raw.presetId, 100);
    if (presetId !== "") step.presetId = presetId;
  }
  return step;
}

function normalizeRoutine(raw: unknown, validToolIds: ReadonlySet<string>): RoutineDefinition | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.id !== "string") return null;
  const id = cleanText(raw.id, 100);
  if (id === "") return null;
  if (typeof raw.name !== "string") return null;
  const name = cleanText(raw.name, WORK_DESK_LIMITS.routineNameMaxLength);
  if (name === "") return null;
  if (!Array.isArray(raw.steps)) return null;
  if (raw.steps.length < WORK_DESK_LIMITS.routineMinSteps || raw.steps.length > WORK_DESK_LIMITS.routineMaxSteps) return null;
  const steps: RoutineStep[] = [];
  for (const rawStep of raw.steps) {
    const step = normalizeRoutineStep(rawStep, validToolIds);
    if (step === null) return null;
    steps.push(step);
  }
  const routine: RoutineDefinition = { id, name, steps };
  if (typeof raw.nameKey === "string") {
    const nameKey = cleanText(raw.nameKey, 100);
    if (nameKey !== "") routine.nameKey = nameKey;
  }
  if (raw.builtIn === true) routine.builtIn = true;
  return routine;
}

function normalizeRoutineSessionBridge(raw: unknown, now: number): Record<string, RoutineSessionBridgeEntry> {
  if (!isPlainObject(raw)) return {};
  const entries: Array<[string, RoutineSessionBridgeEntry]> = [];
  for (const [rawTabId, rawEntry] of Object.entries(raw)) {
    const tabId = cleanText(rawTabId, 100);
    if (tabId === "" || !isPlainObject(rawEntry)) continue;
    if (!isNonNegativeSafeInteger(rawEntry.seq)) continue;
    if (typeof rawEntry.cleared !== "boolean") continue;
    if (!isNonNegativeSafeInteger(rawEntry.updatedAt)) continue;
    if (now - rawEntry.updatedAt > WORK_DESK_LIMITS.routineSessionBridgeTtlMs) continue;
    const entry: RoutineSessionBridgeEntry = {
      seq: rawEntry.seq,
      cleared: rawEntry.cleared,
      updatedAt: rawEntry.updatedAt,
    };
    if (typeof rawEntry.routineId === "string") {
      const routineId = cleanText(rawEntry.routineId, 100);
      if (routineId !== "") entry.routineId = routineId;
    }
    if (rawEntry.stepIndex !== undefined) {
      if (!isNonNegativeSafeInteger(rawEntry.stepIndex)) continue;
      entry.stepIndex = rawEntry.stepIndex;
    }
    if (!entry.cleared && (entry.routineId === undefined || entry.stepIndex === undefined)) continue;
    entries.push([tabId, entry]);
  }
  entries.sort((left, right) => right[1].updatedAt - left[1].updatedAt);
  return Object.fromEntries(entries.slice(0, WORK_DESK_LIMITS.routineSessionBridgeMaxTabs));
}

function normalizeRoutinePendingHandoff(raw: unknown, now: number): RoutinePendingHandoff | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.tabId !== "string" || typeof raw.routineId !== "string") return null;
  const tabId = cleanText(raw.tabId, 100);
  const routineId = cleanText(raw.routineId, 100);
  if (tabId === "" || routineId === "") return null;
  if (!isNonNegativeSafeInteger(raw.seq) || !isNonNegativeSafeInteger(raw.stepIndex) || !isNonNegativeSafeInteger(raw.expiresAt)) return null;
  if (raw.expiresAt <= now) return null;
  return { tabId, seq: raw.seq, routineId, stepIndex: raw.stepIndex, expiresAt: raw.expiresAt };
}

function normalizeRoutineOneShotClear(raw: unknown, now: number): RoutineOneShotClear | null {
  if (!isPlainObject(raw) || raw.oneShotClear !== true) return null;
  if (typeof raw.tabId !== "string") return null;
  const tabId = cleanText(raw.tabId, 100);
  if (tabId === "") return null;
  if (!isNonNegativeSafeInteger(raw.seq) || !isNonNegativeSafeInteger(raw.expiresAt)) return null;
  if (raw.expiresAt <= now) return null;
  return { oneShotClear: true, tabId, seq: raw.seq, expiresAt: raw.expiresAt };
}

function normalizeUtilityStatsStrict(raw: unknown): UtilityStatsState | null {
  if (!isPlainObject(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length !== UTILITY_STAT_KEYS.length) return null;
  for (const key of keys) {
    if (!(UTILITY_STAT_KEYS as readonly string[]).includes(key)) return null;
  }
  if (raw.v !== 1) return null;
  for (const key of ["completedRuns", "preflightChecks", "issuesCaught", "metadataScrubbed", "updatedAt"] as const) {
    if (!isNonNegativeSafeInteger(raw[key])) return null;
  }
  return {
    v: 1,
    completedRuns: raw.completedRuns as number,
    preflightChecks: raw.preflightChecks as number,
    issuesCaught: raw.issuesCaught as number,
    metadataScrubbed: raw.metadataScrubbed as number,
    updatedAt: raw.updatedAt as number,
  };
}

function createId(prefix: string): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") return `${prefix}-${cryptoApi.randomUUID()}`;
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createWorkDeskStore(
  storage: StorageAccess,
  validToolIds: ReadonlySet<string> = DEFAULT_TOOL_IDS,
) {
  let snapshot: WorkDeskSnapshot = EMPTY_WORK_DESK_SNAPSHOT;
  let initialized = false;
  const listeners = new Set<() => void>();

  function publish() {
    for (const listener of [...listeners]) listener();
  }

  function readRaw(key: string): { status: "absent" } | { status: "error" } | { status: "raw"; raw: string } {
    try {
      const raw = storage().getItem(key);
      if (raw === null || raw === undefined) return { status: "absent" };
      if (typeof raw !== "string") return { status: "error" };
      return { status: "raw", raw };
    } catch {
      return { status: "error" };
    }
  }

  function parseRoot(raw: string, maxBytes: number): { ok: true; value: Record<string, unknown> } | { ok: false } {
    if (byteLength(raw) > maxBytes) return { ok: false };
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { ok: false };
    }
    if (!isPlainObject(parsed) || parsed.v !== 1) return { ok: false };
    return { ok: true, value: parsed };
  }

  function readKind<K extends WorkDeskStorageKind>(kind: K): ReadResult<K> {
    const result = readRaw(WORK_DESK_STORAGE_KEYS[kind]);
    if (result.status === "absent") return { status: "absent" };
    if (result.status === "error") return { status: "corrupt" };
    const raw = result.raw;
    switch (kind) {
      case "profile": {
        const parsed = parseRoot(raw, WORK_DESK_LIMITS.profileMaxBytes);
        if (!parsed.ok) return { status: "corrupt" };
        const profile = profileFromUnknown(parsed.value);
        if (profile === null) return { status: "corrupt" };
        return { status: "ok", value: profile as KindValues[K] };
      }
      case "presets": {
        const parsed = parseRoot(raw, WORK_DESK_LIMITS.presetsMaxBytes);
        if (!parsed.ok) return { status: "corrupt" };
        const rawItems = Array.isArray(parsed.value.items) ? parsed.value.items : [];
        const items: ToolPresetItem[] = [];
        const seen = new Set<string>();
        for (const rawItem of rawItems) {
          if (items.length >= WORK_DESK_LIMITS.presetsMaxCount) break;
          const item = normalizePresetItem(rawItem, validToolIds);
          if (item === null || seen.has(item.id)) continue;
          seen.add(item.id);
          items.push(item);
        }
        return { status: "ok", value: items as KindValues[K] };
      }
      case "routines": {
        const state = readRoutinesState();
        if (state.status === "corrupt") return { status: "corrupt" };
        if (state.status === "absent") return { status: "absent" };
        return { status: "ok", value: state.items as KindValues[K] };
      }
      case "retentionDismissed": {
        const parsed = parseRoot(raw, WORK_DESK_LIMITS.retentionDismissedMaxBytes);
        if (!parsed.ok) return { status: "corrupt" };
        const rawIds = Array.isArray(parsed.value.toolIds) ? parsed.value.toolIds : [];
        const ids: string[] = [];
        for (const item of rawIds) {
          if (typeof item !== "string" || !validToolIds.has(item) || ids.includes(item)) continue;
          ids.push(item);
        }
        return { status: "ok", value: ids as KindValues[K] };
      }
      case "utilityStats": {
        if (byteLength(raw) > WORK_DESK_LIMITS.utilityStatsMaxBytes) return { status: "corrupt" };
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          return { status: "corrupt" };
        }
        const stats = normalizeUtilityStatsStrict(parsed);
        if (stats === null) return { status: "corrupt" };
        return { status: "ok", value: stats as KindValues[K] };
      }
      default:
        return { status: "corrupt" };
    }
  }

  function readRoutinesState(): {
    status: "absent" | "corrupt" | "ok";
    items: RoutineDefinition[];
    sessionBridge: Record<string, RoutineSessionBridgeEntry>;
    pendingHandoff?: RoutinePendingHandoff;
    oneShotClear?: RoutineOneShotClear;
  } {
    const rawResult = readRaw(WORK_DESK_STORAGE_KEYS.routines);
    if (rawResult.status === "absent") return { status: "absent", items: [], sessionBridge: {} };
    if (rawResult.status === "error") return { status: "corrupt", items: [], sessionBridge: {} };
    const parsed = parseRoot(rawResult.raw, WORK_DESK_LIMITS.routinesMaxBytes);
    if (!parsed.ok) return { status: "corrupt", items: [], sessionBridge: {} };
    const rawItems = Array.isArray(parsed.value.items) ? parsed.value.items : [];
    const items: RoutineDefinition[] = [];
    const seen = new Set<string>();
    for (const rawItem of rawItems) {
      if (items.length >= WORK_DESK_LIMITS.routinesMaxCustomCount) break;
      const routine = normalizeRoutine(rawItem, validToolIds);
      if (routine === null || seen.has(routine.id)) continue;
      seen.add(routine.id);
      items.push(routine);
    }
    const now = Date.now();
    const sessionBridge = normalizeRoutineSessionBridge(parsed.value.sessionBridge, now);
    const pendingHandoff = normalizeRoutinePendingHandoff(parsed.value.pendingHandoff, now);
    const oneShotClear = normalizeRoutineOneShotClear(parsed.value.oneShotClear, now);
    const state: RoutinesData = {
      items,
      sessionBridge,
      ...(pendingHandoff ? { pendingHandoff } : {}),
      ...(oneShotClear ? { oneShotClear } : {}),
    };
    const canonical = routinesStateIsEmpty(state) ? null : serializeRoutines(state);
    if (canonical === null) {
      try {
        storage().removeItem(WORK_DESK_STORAGE_KEYS.routines);
      } catch {
        return { status: "ok", ...state };
      }
    } else if (canonical !== rawResult.raw && byteLength(canonical) <= WORK_DESK_LIMITS.routinesMaxBytes) {
      try {
        storage().setItem(WORK_DESK_STORAGE_KEYS.routines, canonical);
      } catch {
        return { status: "ok", ...state };
      }
    }
    return { status: "ok", ...state };
  }

  function routinesStateIsEmpty(state: RoutinesData): boolean {
    return state.items.length === 0
      && Object.keys(state.sessionBridge).length === 0
      && !state.pendingHandoff
      && !state.oneShotClear;
  }

  function serializeRoutines(state: RoutinesData): string {
    return JSON.stringify({
      v: 1,
      items: state.items,
      ...(Object.keys(state.sessionBridge).length > 0 ? { sessionBridge: state.sessionBridge } : {}),
      ...(state.pendingHandoff ? { pendingHandoff: state.pendingHandoff } : {}),
      ...(state.oneShotClear ? { oneShotClear: state.oneShotClear } : {}),
    });
  }

  function persistRoutinesState(state: RoutinesData): boolean {
    if (routinesStateIsEmpty(state)) {
      try {
        storage().removeItem(WORK_DESK_STORAGE_KEYS.routines);
        return true;
      } catch {
        return false;
      }
    }
    const raw = serializeRoutines(state);
    if (byteLength(raw) > WORK_DESK_LIMITS.routinesMaxBytes) return false;
    try {
      storage().setItem(WORK_DESK_STORAGE_KEYS.routines, raw);
      return true;
    } catch {
      return false;
    }
  }

  function readRoutineSessionBridge(tabId: string): RoutineSessionBridgeEntry | null {
    if (typeof tabId !== "string" || tabId === "") return null;
    const state = readRoutinesState();
    if (state.status !== "ok") return null;
    return state.sessionBridge[tabId] ?? null;
  }

  function readRoutinePendingHandoff(): RoutinePendingHandoff | null {
    const state = readRoutinesState();
    return state.status === "ok" ? state.pendingHandoff ?? null : null;
  }

  function readRoutineOneShotClear(): RoutineOneShotClear | null {
    const state = readRoutinesState();
    return state.status === "ok" ? state.oneShotClear ?? null : null;
  }

  function consumeRoutinePendingHandoff(): boolean {
    const state = readRoutinesState();
    if (state.status !== "ok" || !state.pendingHandoff) return false;
    return persistRoutinesState({
      items: state.items,
      sessionBridge: state.sessionBridge,
      ...(state.oneShotClear ? { oneShotClear: state.oneShotClear } : {}),
    });
  }

  function consumeRoutineOneShotClear(): boolean {
    const state = readRoutinesState();
    if (state.status !== "ok" || !state.oneShotClear) return false;
    return persistRoutinesState({
      items: state.items,
      sessionBridge: state.sessionBridge,
      ...(state.pendingHandoff ? { pendingHandoff: state.pendingHandoff } : {}),
    });
  }

  function writeRoutineOneShotClear(tabId: string, seq: number, expiresAt: number): boolean {
    if (typeof tabId !== "string") return false;
    const cleanedTabId = cleanText(tabId, 100);
    if (cleanedTabId === "") return false;
    if (!isNonNegativeSafeInteger(seq) || !isNonNegativeSafeInteger(expiresAt)) return false;
    const oneShotClear: RoutineOneShotClear = { oneShotClear: true, tabId: cleanedTabId, seq, expiresAt };
    return persistRoutinesState({ items: [], sessionBridge: {}, oneShotClear });
  }

  function writeRoutineSessionBridge(
    tabId: string,
    entry: RoutineSessionBridgeEntry,
    options: { pendingHandoff?: RoutinePendingHandoff | null } = {},
  ): boolean {
    if (typeof tabId !== "string") return false;
    const cleanedTabId = cleanText(tabId, 100);
    if (cleanedTabId === "") return false;
    if (!isPlainObject(entry)) return false;
    if (!isNonNegativeSafeInteger(entry.seq) || typeof entry.cleared !== "boolean" || !isNonNegativeSafeInteger(entry.updatedAt)) return false;
    const state = readRoutinesState();
    if (state.status === "corrupt") return false;
    const items = state.status === "ok" ? state.items : [];
    const existing = state.status === "ok" ? state.sessionBridge : {};
    const incoming: RoutineSessionBridgeEntry = {
      seq: entry.seq,
      cleared: entry.cleared,
      updatedAt: entry.updatedAt,
    };
    if (typeof entry.routineId === "string") {
      const routineId = cleanText(entry.routineId, 100);
      if (routineId !== "") incoming.routineId = routineId;
    }
    if (entry.stepIndex !== undefined) {
      if (!isNonNegativeSafeInteger(entry.stepIndex)) return false;
      incoming.stepIndex = entry.stepIndex;
    }
    if (!incoming.cleared && (incoming.routineId === undefined || incoming.stepIndex === undefined)) return false;
    const bridge = normalizeRoutineSessionBridge({ ...existing, [cleanedTabId]: incoming }, Date.now());
    if (!bridge[cleanedTabId]) return false;
    let pendingHandoff = state.status === "ok" ? state.pendingHandoff : undefined;
    let oneShotClear = state.status === "ok" ? state.oneShotClear : undefined;
    if (Object.hasOwn(options, "pendingHandoff")) {
      if (options.pendingHandoff === null || options.pendingHandoff === undefined) {
        pendingHandoff = undefined;
      } else {
        const normalized = normalizeRoutinePendingHandoff(options.pendingHandoff, Date.now());
        if (normalized === null) return false;
        pendingHandoff = normalized;
        oneShotClear = undefined;
      }
    }
    return persistRoutinesState({
      items,
      sessionBridge: bridge,
      ...(pendingHandoff ? { pendingHandoff } : {}),
      ...(oneShotClear ? { oneShotClear } : {}),
    });
  }

  function load() {
    const profile = readKind("profile");
    const presets = readKind("presets");
    const routines = readKind("routines");
    const retention = readKind("retentionDismissed");
    const stats = readKind("utilityStats");
    const enabled: WorkDeskEnabledFlags = {
      profile: profile.status !== "corrupt",
      presets: presets.status !== "corrupt",
      routines: routines.status !== "corrupt",
      retentionDismissed: retention.status !== "corrupt",
      utilityStats: stats.status !== "corrupt",
    };
    snapshot = finalizeSnapshot({
      profile: profile.status === "ok" ? profile.value : emptyProfile(),
      presets: presets.status === "ok" ? presets.value : [],
      customRoutines: routines.status === "ok" ? routines.value : [],
      retentionDismissed: retention.status === "ok" ? retention.value : [],
      utilityStats: stats.status === "ok" ? stats.value : emptyStats(),
      enabled,
    });
    initialized = true;
  }

  function getSnapshot(): WorkDeskSnapshot {
    if (!initialized) load();
    return snapshot;
  }

  function updateSnapshot(
    patch: Partial<Omit<WorkDeskSnapshot, "hasAnyData">>,
    enabledPatch?: Partial<WorkDeskEnabledFlags>,
  ) {
    snapshot = finalizeSnapshot({
      profile: patch.profile ?? snapshot.profile,
      presets: patch.presets ?? snapshot.presets,
      customRoutines: patch.customRoutines ?? snapshot.customRoutines,
      retentionDismissed: patch.retentionDismissed ?? snapshot.retentionDismissed,
      utilityStats: patch.utilityStats ?? snapshot.utilityStats,
      enabled: { ...snapshot.enabled, ...enabledPatch },
    });
  }

  function disableKind(kind: WorkDeskStorageKind, notify = true) {
    const patch: Partial<Omit<WorkDeskSnapshot, "hasAnyData">> = {};
    switch (kind) {
      case "profile": patch.profile = emptyProfile(); break;
      case "presets": patch.presets = []; break;
      case "routines": patch.customRoutines = []; break;
      case "retentionDismissed": patch.retentionDismissed = []; break;
      case "utilityStats": patch.utilityStats = emptyStats(); break;
    }
    updateSnapshot(patch, { [kind]: false });
    if (notify) publish();
  }

  function readLatest<K extends WorkDeskStorageKind>(kind: K): { ok: true; value: KindValues[K] } | { ok: false } {
    if (!getSnapshot().enabled[kind]) return { ok: false };
    const result = readKind(kind);
    if (result.status === "corrupt") {
      disableKind(kind);
      return { ok: false };
    }
    return { ok: true, value: result.status === "ok" ? result.value : emptyKindValue(kind) };
  }

  function writeKind(kind: WorkDeskStorageKind, raw: string, maxBytes: number): "ok" | "rejected" | "disabled" {
    if (byteLength(raw) > maxBytes) return "rejected";
    try {
      storage().setItem(WORK_DESK_STORAGE_KEYS[kind], raw);
      return "ok";
    } catch {
      disableKind(kind);
      return "disabled";
    }
  }

  function removeKind(kind: WorkDeskStorageKind): "ok" | "disabled" {
    try {
      storage().removeItem(WORK_DESK_STORAGE_KEYS[kind]);
      return "ok";
    } catch {
      disableKind(kind);
      return "disabled";
    }
  }

  function applyKindAndPublish<K extends WorkDeskStorageKind>(kind: K, value: KindValues[K]) {
    const patch: Partial<Omit<WorkDeskSnapshot, "hasAnyData">> = {};
    switch (kind) {
      case "profile": patch.profile = value as WorkProfile; break;
      case "presets": patch.presets = value as ToolPresetItem[]; break;
      case "routines": patch.customRoutines = value as RoutineDefinition[]; break;
      case "retentionDismissed": patch.retentionDismissed = value as string[]; break;
      case "utilityStats": patch.utilityStats = value as UtilityStatsState; break;
    }
    updateSnapshot(patch, { [kind]: true });
    publish();
  }

  function saveProfile(input: WorkProfileInput): boolean {
    const latest = readLatest("profile");
    if (!latest.ok) return false;
    const fields = normalizeProfileForSave(input as unknown as Record<string, unknown>);
    const profile: WorkProfile = { v: 1, ...fields, updatedAt: Date.now() };
    const raw = JSON.stringify(profile);
    const result = writeKind("profile", raw, WORK_DESK_LIMITS.profileMaxBytes);
    if (result !== "ok") return false;
    applyKindAndPublish("profile", profile);
    return true;
  }

  function clearProfile(): boolean {
    const latest = readLatest("profile");
    if (!latest.ok) return false;
    const result = removeKind("profile");
    if (result !== "ok") return false;
    applyKindAndPublish("profile", emptyProfile());
    return true;
  }

  function savePreset(input: {
    id?: string;
    toolId: string;
    name: string;
    options: Record<string, ToolPresetOptionValue>;
  }): ToolPresetItem | null {
    const latest = readLatest("presets");
    if (!latest.ok) return null;
    if (typeof input.toolId !== "string" || !validToolIds.has(input.toolId)) return null;
    if (typeof input.name !== "string") return null;
    const name = cleanText(input.name, WORK_DESK_LIMITS.presetNameMaxLength);
    if (name === "") return null;
    const options = normalizePresetOptions(input.options);
    if (options === null) return null;
    const id = typeof input.id === "string" && cleanText(input.id, 100) !== ""
      ? cleanText(input.id, 100)
      : createId("preset");
    const item: ToolPresetItem = { id, toolId: input.toolId, name, savedAt: Date.now(), options };
    const items = [...latest.value];
    const index = items.findIndex(existing => existing.id === id);
    if (index >= 0) items[index] = item;
    else {
      if (items.length >= WORK_DESK_LIMITS.presetsMaxCount) return null;
      items.push(item);
    }
    const raw = JSON.stringify({ v: 1, items });
    const result = writeKind("presets", raw, WORK_DESK_LIMITS.presetsMaxBytes);
    if (result !== "ok") return null;
    applyKindAndPublish("presets", items);
    return item;
  }

  function deletePreset(id: string): boolean {
    if (typeof id !== "string") return false;
    const latest = readLatest("presets");
    if (!latest.ok) return false;
    const items = latest.value.filter(item => item.id !== id);
    if (items.length === latest.value.length) return false;
    const raw = JSON.stringify({ v: 1, items });
    const result = writeKind("presets", raw, WORK_DESK_LIMITS.presetsMaxBytes);
    if (result !== "ok") return false;
    applyKindAndPublish("presets", items);
    return true;
  }

  function normalizeRoutineInput(input: {
    id?: string;
    name: string;
    steps: RoutineStep[];
  }): RoutineDefinition | null {
    if (!isPlainObject(input)) return null;
    if (typeof input.name !== "string") return null;
    const name = cleanText(input.name, WORK_DESK_LIMITS.routineNameMaxLength);
    if (name === "") return null;
    if (!Array.isArray(input.steps)) return null;
    if (input.steps.length < WORK_DESK_LIMITS.routineMinSteps || input.steps.length > WORK_DESK_LIMITS.routineMaxSteps) return null;
    const steps: RoutineStep[] = [];
    for (const rawStep of input.steps) {
      const step = normalizeRoutineStep(rawStep, validToolIds);
      if (step === null) return null;
      steps.push(step);
    }
    const id = typeof input.id === "string" && cleanText(input.id, 100) !== ""
      ? cleanText(input.id, 100)
      : createId("routine");
    return { id, name, steps };
  }

  function saveCustomRoutine(input: {
    id?: string;
    name: string;
    steps: RoutineStep[];
  }): RoutineDefinition | null {
    const latest = readLatest("routines");
    if (!latest.ok) return null;
    const routine = normalizeRoutineInput(input);
    if (routine === null) return null;
    const items = [...latest.value];
    const index = items.findIndex(existing => existing.id === routine.id);
    if (index >= 0) items[index] = routine;
    else {
      if (items.length >= WORK_DESK_LIMITS.routinesMaxCustomCount) return null;
      items.push(routine);
    }
    const existingState = readRoutinesState();
    const raw = serializeRoutines({
      items,
      sessionBridge: existingState.status === "ok" ? existingState.sessionBridge : {},
      ...(existingState.status === "ok" && existingState.pendingHandoff ? { pendingHandoff: existingState.pendingHandoff } : {}),
      ...(existingState.status === "ok" && existingState.oneShotClear ? { oneShotClear: existingState.oneShotClear } : {}),
    });
    const result = writeKind("routines", raw, WORK_DESK_LIMITS.routinesMaxBytes);
    if (result !== "ok") return null;
    applyKindAndPublish("routines", items);
    return routine;
  }

  function deleteCustomRoutine(id: string): boolean {
    if (typeof id !== "string") return false;
    const latest = readLatest("routines");
    if (!latest.ok) return false;
    const items = latest.value.filter(item => item.id !== id);
    if (items.length === latest.value.length) return false;
    const existingState = readRoutinesState();
    const nextState: RoutinesData = {
      items,
      sessionBridge: existingState.status === "ok" ? existingState.sessionBridge : {},
      ...(existingState.status === "ok" && existingState.pendingHandoff ? { pendingHandoff: existingState.pendingHandoff } : {}),
      ...(existingState.status === "ok" && existingState.oneShotClear ? { oneShotClear: existingState.oneShotClear } : {}),
    };
    if (routinesStateIsEmpty(nextState)) {
      if (removeKind("routines") !== "ok") return false;
    } else {
      const raw = serializeRoutines(nextState);
      if (writeKind("routines", raw, WORK_DESK_LIMITS.routinesMaxBytes) !== "ok") return false;
    }
    applyKindAndPublish("routines", items);
    return true;
  }

  function dismissRetentionForTool(toolId: string): boolean {
    if (typeof toolId !== "string" || !validToolIds.has(toolId)) return false;
    const latest = readLatest("retentionDismissed");
    if (!latest.ok) return false;
    const ids = latest.value.includes(toolId) ? latest.value : [...latest.value, toolId];
    const raw = JSON.stringify({ v: 1, toolIds: ids });
    const result = writeKind("retentionDismissed", raw, WORK_DESK_LIMITS.retentionDismissedMaxBytes);
    if (result !== "ok") return false;
    applyKindAndPublish("retentionDismissed", ids);
    return true;
  }

  function restoreRetentionForTool(toolId: string): boolean {
    if (typeof toolId !== "string" || !validToolIds.has(toolId)) return false;
    const latest = readLatest("retentionDismissed");
    if (!latest.ok) return false;
    const ids = latest.value.filter(id => id !== toolId);
    const raw = JSON.stringify({ v: 1, toolIds: ids });
    const result = writeKind("retentionDismissed", raw, WORK_DESK_LIMITS.retentionDismissedMaxBytes);
    if (result !== "ok") return false;
    applyKindAndPublish("retentionDismissed", ids);
    return true;
  }

  function restoreAllRetention(): boolean {
    const latest = readLatest("retentionDismissed");
    if (!latest.ok) return false;
    const result = removeKind("retentionDismissed");
    if (result !== "ok") return false;
    applyKindAndPublish("retentionDismissed", []);
    return true;
  }

  function recordCompletedWork(delta?: UtilityStatsDelta): boolean {
    const latest = readLatest("utilityStats");
    if (!latest.ok) return false;
    const increments = delta ?? { completedRuns: 1 };
    if (!isPlainObject(increments)) return false;
    const completedRuns = increments.completedRuns ?? 1;
    const preflightChecks = increments.preflightChecks ?? 0;
    const issuesCaught = increments.issuesCaught ?? 0;
    const metadataScrubbed = increments.metadataScrubbed ?? 0;
    if (!isNonNegativeSafeInteger(completedRuns)
      || !isNonNegativeSafeInteger(preflightChecks)
      || !isNonNegativeSafeInteger(issuesCaught)
      || !isNonNegativeSafeInteger(metadataScrubbed)) return false;
    const current = latest.value;
    const nextCompleted = current.completedRuns + completedRuns;
    const nextPreflight = current.preflightChecks + preflightChecks;
    const nextIssues = current.issuesCaught + issuesCaught;
    const nextScrubbed = current.metadataScrubbed + metadataScrubbed;
    if (!Number.isSafeInteger(nextCompleted)
      || !Number.isSafeInteger(nextPreflight)
      || !Number.isSafeInteger(nextIssues)
      || !Number.isSafeInteger(nextScrubbed)) return false;
    const next: UtilityStatsState = {
      v: 1,
      completedRuns: nextCompleted,
      preflightChecks: nextPreflight,
      issuesCaught: nextIssues,
      metadataScrubbed: nextScrubbed,
      updatedAt: Date.now(),
    };
    const raw = JSON.stringify(next);
    const result = writeKind("utilityStats", raw, WORK_DESK_LIMITS.utilityStatsMaxBytes);
    if (result !== "ok") return false;
    applyKindAndPublish("utilityStats", next);
    return true;
  }

  function exportWorkDeskBackup(): string {
    const current = getSnapshot();
    const payload: WorkDeskBackupPayload = {
      v: 1,
      exportedAt: Date.now(),
      profile: current.profile,
      presets: [...current.presets],
      routines: [...current.customRoutines],
      retentionDismissed: [...current.retentionDismissed],
      utilityStats: current.utilityStats,
    };
    return JSON.stringify(payload);
  }

  function validateWorkDeskBackup(raw: string): WorkDeskBackupValidationResult {
    if (typeof raw !== "string") return { valid: false, errorCode: "invalid-json" };
    if (byteLength(raw) > BACKUP_MAX_BYTES) return { valid: false, errorCode: "size-limit" };
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { valid: false, errorCode: "invalid-json" };
    }
    if (!isPlainObject(parsed)) return { valid: false, errorCode: "invalid-schema" };
    if (parsed.v !== 1) {
      return { valid: false, errorCode: parsed.v === undefined ? "invalid-schema" : "unsupported-version" };
    }
    const rootKeys = Object.keys(parsed);
    if (rootKeys.some(key => !(BACKUP_ROOT_KEYS as readonly string[]).includes(key))) {
      return { valid: false, errorCode: "invalid-schema" };
    }
    for (const key of BACKUP_ROOT_KEYS) {
      if (!Object.hasOwn(parsed, key)) return { valid: false, errorCode: "invalid-schema" };
    }
    if (!isNonNegativeSafeInteger(parsed.exportedAt)) return { valid: false, errorCode: "invalid-schema" };

    const rawProfile = parsed.profile;
    if (!isPlainObject(rawProfile) || rawProfile.v !== 1) return { valid: false, errorCode: "invalid-schema" };
    let skippedItems = Object.keys(rawProfile).filter(key => !PROFILE_ALLOWED_KEYS.has(key)).length;
    const profileFields = normalizeProfileFields(rawProfile);
    skippedItems += profileFields.skipped;
    const profile: WorkProfile = {
      v: 1,
      ...profileFields.fields,
      updatedAt: isNonNegativeSafeInteger(rawProfile.updatedAt) ? rawProfile.updatedAt : 0,
    };
    if (Object.hasOwn(rawProfile, "updatedAt") && !isNonNegativeSafeInteger(rawProfile.updatedAt)) skippedItems++;

    if (!Array.isArray(parsed.presets)) return { valid: false, errorCode: "invalid-schema" };
    const presets: ToolPresetItem[] = [];
    const presetIds = new Set<string>();
    for (const rawPreset of parsed.presets) {
      if (presets.length >= WORK_DESK_LIMITS.presetsMaxCount) { skippedItems++; continue; }
      const item = normalizePresetItem(rawPreset, validToolIds);
      if (item === null || presetIds.has(item.id)) { skippedItems++; continue; }
      presetIds.add(item.id);
      presets.push(item);
    }

    if (!Array.isArray(parsed.routines)) return { valid: false, errorCode: "invalid-schema" };
    const routines: RoutineDefinition[] = [];
    const routineIds = new Set<string>();
    for (const rawRoutine of parsed.routines) {
      if (routines.length >= WORK_DESK_LIMITS.routinesMaxCustomCount) { skippedItems++; continue; }
      const routine = normalizeRoutine(rawRoutine, validToolIds);
      if (routine === null || routineIds.has(routine.id)) { skippedItems++; continue; }
      routineIds.add(routine.id);
      routines.push(routine);
    }

    if (!Array.isArray(parsed.retentionDismissed)) return { valid: false, errorCode: "invalid-schema" };
    const retentionDismissed: string[] = [];
    for (const rawId of parsed.retentionDismissed) {
      if (typeof rawId !== "string" || !validToolIds.has(rawId) || retentionDismissed.includes(rawId)) {
        skippedItems++;
        continue;
      }
      retentionDismissed.push(rawId);
    }

    const utilityStats = normalizeUtilityStatsStrict(parsed.utilityStats);
    if (utilityStats === null) return { valid: false, errorCode: "invalid-schema" };

    const payload: WorkDeskBackupPayload = {
      v: 1,
      exportedAt: parsed.exportedAt,
      profile,
      presets,
      routines,
      retentionDismissed,
      utilityStats,
    };
    const preview: WorkDeskBackupPreview = {
      profileFieldCount: countProfileFields(profile),
      presetCount: presets.length,
      customRoutineCount: routines.length,
      dismissedToolCount: retentionDismissed.length,
      completedRuns: utilityStats.completedRuns,
      skippedItems,
    };
    return { valid: true, payload, preview };
  }

  function countProfileFields(profile: WorkProfile): number {
    let count = 0;
    for (const key of PROFILE_STRING_KEYS) {
      if (profile[key] !== undefined && profile[key] !== "") count++;
    }
    if (profile.leaveBasis !== undefined) count++;
    if (profile.fiscalStartMonth !== undefined) count++;
    if (profile.companyHolidays && profile.companyHolidays.length > 0) count++;
    if (profile.homeCityId !== undefined) count++;
    if (profile.frequentCityIds && profile.frequentCityIds.length > 0) count++;
    return count;
  }

  function importWorkDeskBackup(raw: string): WorkDeskBackupValidationResult {
    const validation = validateWorkDeskBackup(raw);
    if (!validation.valid || !validation.payload) return validation;
    const payload = validation.payload;
    getSnapshot();

    const overwrite = (kind: WorkDeskStorageKind): boolean => {
      if (!snapshot.enabled[kind]) return false;
      const latest = readKind(kind);
      if (latest.status === "corrupt") {
        disableKind(kind, false);
        return false;
      }
      return true;
    };

    let changed = false;
    if (overwrite("profile")) {
      const rawProfile = JSON.stringify(payload.profile);
      if (byteLength(rawProfile) <= WORK_DESK_LIMITS.profileMaxBytes) {
        try {
          storage().setItem(WORK_DESK_STORAGE_KEYS.profile, rawProfile);
          updateSnapshot({ profile: payload.profile }, { profile: true });
          changed = true;
        } catch {
          disableKind("profile", false);
          changed = true;
        }
      }
    }
    if (overwrite("presets")) {
      const rawPresets = JSON.stringify({ v: 1, items: payload.presets });
      if (byteLength(rawPresets) <= WORK_DESK_LIMITS.presetsMaxBytes) {
        try {
          storage().setItem(WORK_DESK_STORAGE_KEYS.presets, rawPresets);
          updateSnapshot({ presets: [...payload.presets] }, { presets: true });
          changed = true;
        } catch {
          disableKind("presets", false);
          changed = true;
        }
      }
    }
    if (overwrite("routines")) {
      const existingState = readRoutinesState();
      const rawRoutines = serializeRoutines({
        items: payload.routines,
        sessionBridge: existingState.status === "ok" ? existingState.sessionBridge : {},
        ...(existingState.status === "ok" && existingState.pendingHandoff ? { pendingHandoff: existingState.pendingHandoff } : {}),
        ...(existingState.status === "ok" && existingState.oneShotClear ? { oneShotClear: existingState.oneShotClear } : {}),
      });
      if (byteLength(rawRoutines) <= WORK_DESK_LIMITS.routinesMaxBytes) {
        try {
          storage().setItem(WORK_DESK_STORAGE_KEYS.routines, rawRoutines);
          updateSnapshot({ customRoutines: [...payload.routines] }, { routines: true });
          changed = true;
        } catch {
          disableKind("routines", false);
          changed = true;
        }
      }
    }
    if (overwrite("retentionDismissed")) {
      const rawRetention = JSON.stringify({ v: 1, toolIds: payload.retentionDismissed });
      if (byteLength(rawRetention) <= WORK_DESK_LIMITS.retentionDismissedMaxBytes) {
        try {
          storage().setItem(WORK_DESK_STORAGE_KEYS.retentionDismissed, rawRetention);
          updateSnapshot({ retentionDismissed: [...payload.retentionDismissed] }, { retentionDismissed: true });
          changed = true;
        } catch {
          disableKind("retentionDismissed", false);
          changed = true;
        }
      }
    }
    if (overwrite("utilityStats")) {
      const rawStats = JSON.stringify(payload.utilityStats);
      if (byteLength(rawStats) <= WORK_DESK_LIMITS.utilityStatsMaxBytes) {
        try {
          storage().setItem(WORK_DESK_STORAGE_KEYS.utilityStats, rawStats);
          updateSnapshot({ utilityStats: payload.utilityStats }, { utilityStats: true });
          changed = true;
        } catch {
          disableKind("utilityStats", false);
          changed = true;
        }
      }
    }
    if (changed) publish();
    return validation;
  }

  function clearAllWorkDeskData(): boolean {
    getSnapshot();
    let allOk = true;
    const enabled: WorkDeskEnabledFlags = {
      profile: true,
      presets: true,
      routines: true,
      retentionDismissed: true,
      utilityStats: true,
    };
    for (const kind of Object.keys(WORK_DESK_STORAGE_KEYS) as WorkDeskStorageKind[]) {
      try {
        storage().removeItem(WORK_DESK_STORAGE_KEYS[kind]);
      } catch {
        enabled[kind] = false;
        allOk = false;
      }
    }
    snapshot = finalizeSnapshot({
      profile: emptyProfile(),
      presets: [],
      customRoutines: [],
      retentionDismissed: [],
      utilityStats: emptyStats(),
      enabled,
    });
    publish();
    return allOk;
  }

  function refresh() {
    load();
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
    saveProfile,
    clearProfile,
    savePreset,
    deletePreset,
    saveCustomRoutine,
    deleteCustomRoutine,
    dismissRetentionForTool,
    restoreRetentionForTool,
    restoreAllRetention,
    recordCompletedWork,
    exportWorkDeskBackup,
    validateWorkDeskBackup,
    importWorkDeskBackup,
    clearAllWorkDeskData,
    readRoutineSessionBridge,
    writeRoutineSessionBridge,
    readRoutinePendingHandoff,
    consumeRoutinePendingHandoff,
    readRoutineOneShotClear,
    consumeRoutineOneShotClear,
    writeRoutineOneShotClear,
  };
}

export const workDeskStore = createWorkDeskStore(() => window.localStorage);

export const exportWorkDeskBackup = () => workDeskStore.exportWorkDeskBackup();
export const validateWorkDeskBackup = (raw: string) => workDeskStore.validateWorkDeskBackup(raw);
export const importWorkDeskBackup = (raw: string) => workDeskStore.importWorkDeskBackup(raw);
export const clearAllWorkDeskData = () => workDeskStore.clearAllWorkDeskData();
export const recordCompletedWork = (delta?: UtilityStatsDelta) => workDeskStore.recordCompletedWork(delta);
export const dismissRetentionForTool = (toolId: string) => workDeskStore.dismissRetentionForTool(toolId);
export const restoreRetentionForTool = (toolId: string) => workDeskStore.restoreRetentionForTool(toolId);
export const restoreAllRetention = () => workDeskStore.restoreAllRetention();
export const readRoutineSessionBridge = (tabId: string) => workDeskStore.readRoutineSessionBridge(tabId);
export const writeRoutineSessionBridge = (tabId: string, entry: RoutineSessionBridgeEntry, options?: { pendingHandoff?: RoutinePendingHandoff | null }) => workDeskStore.writeRoutineSessionBridge(tabId, entry, options);
export const readRoutinePendingHandoff = () => workDeskStore.readRoutinePendingHandoff();
export const consumeRoutinePendingHandoff = () => workDeskStore.consumeRoutinePendingHandoff();
export const readRoutineOneShotClear = () => workDeskStore.readRoutineOneShotClear();
export const consumeRoutineOneShotClear = () => workDeskStore.consumeRoutineOneShotClear();
export const writeRoutineOneShotClear = (tabId: string, seq: number, expiresAt: number) => workDeskStore.writeRoutineOneShotClear(tabId, seq, expiresAt);

export function useWorkDesk(): WorkDeskSnapshot {
  return useSyncExternalStore(
    workDeskStore.subscribe,
    workDeskStore.getSnapshot,
    () => EMPTY_WORK_DESK_SNAPSHOT,
  );
}
