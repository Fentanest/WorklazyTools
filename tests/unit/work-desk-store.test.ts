import assert from "node:assert/strict";
import test from "node:test";
import { createWorkDeskStore, EMPTY_WORK_DESK_SNAPSHOT } from "../../src/app/workDeskStore.ts";
import { WORK_DESK_LIMITS, WORK_DESK_STORAGE_KEYS as keys } from "../../src/app/workDeskTypes.ts";
import { BUILT_IN_ROUTINES, createRoutineSessionStore, findRoutineById } from "../../src/app/routineSession.ts";
import {
  getPwaInstallSnapshot,
  initPwaInstallStore,
  triggerPwaInstallPrompt,
} from "../../src/pwa/pwaInstallStore.ts";
import {
  LAUNCH_QUEUE_TTL_MS,
  clearLaunchedFiles,
  consumeLaunchedFiles,
  enqueueLaunchedFiles,
  hasPendingLaunchedFiles,
  initLaunchQueueConsumer,
  subscribeLaunchQueue,
} from "../../src/pwa/launchQueueConsumer.ts";

function fixture(seed: Record<string, string> = {}) {
  const values = new Map(Object.entries(seed));
  let mode: "ok" | "quota" | "denied" = "ok";
  const storage = {
    getItem(key: string) {
      if (mode === "denied") throw new DOMException("Denied", "SecurityError");
      return values.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      if (mode === "quota") throw new DOMException("Full", "QuotaExceededError");
      if (mode === "denied") throw new DOMException("Denied", "SecurityError");
      values.set(key, value);
    },
    removeItem(key: string) {
      if (mode === "denied") throw new DOMException("Blocked", "SecurityError");
      values.delete(key);
    },
  };
  return {
    store: createWorkDeskStore(() => storage),
    values,
    setMode: (next: "ok" | "quota" | "denied") => { mode = next; },
  };
}

test("profile saves normalized fields without predecessor or unknown keys and clears cleanly", () => {
  const { store, values } = fixture();
  assert.equal(store.getSnapshot().hasAnyData, false);
  assert.equal(store.saveProfile({
    name: "  홍길동\u0000 ",
    englishName: "Hong",
    title: "과장",
    department: "총무팀",
    company: "회사",
    phone: "010-1234-5678",
    extension: "123",
    email: "a@b.c",
    watermarkText: "대외비",
    hireDate: "2020-01-01",
    leaveBasis: "fiscal",
    fiscalStartMonth: 4,
    companyHolidays: ["2026-01-01", "bad", "2026-01-01", "2026-03-01"],
    homeCityId: "seoul",
    frequentCityIds: ["seoul", "busan", "seoul"],
    predecessorName: "전임자",
  } as never), true);
  const profile = store.getSnapshot().profile;
  assert.equal(profile.name, "홍길동");
  assert.equal(profile.leaveBasis, "fiscal");
  assert.equal(profile.fiscalStartMonth, 4);
  assert.deepEqual(profile.companyHolidays, ["2026-01-01", "2026-03-01"]);
  assert.deepEqual(profile.frequentCityIds, ["seoul", "busan"]);
  assert.equal("predecessorName" in profile, false);
  assert.equal(values.get(keys.profile)?.includes("predecessorName"), false);
  assert.equal(store.getSnapshot().hasAnyData, true);
  assert.deepEqual(fixture(Object.fromEntries(values)).store.getSnapshot().profile, profile);

  const longName = "가".repeat(80);
  store.saveProfile({ name: longName, fiscalStartMonth: 13 } as never);
  assert.equal(store.getSnapshot().profile.name?.length, WORK_DESK_LIMITS.profileFieldMaxLength);
  assert.equal(store.getSnapshot().profile.fiscalStartMonth, undefined);

  store.saveProfile({ name: "Kim", hireDate: "2020/01/01" } as never);
  assert.equal(store.getSnapshot().profile.hireDate, undefined);
  store.saveProfile({ name: "Kim", hireDate: "2020-01-02" });
  assert.equal(store.getSnapshot().profile.hireDate, "2020-01-02");

  assert.equal(store.clearProfile(), true);
  assert.equal(values.has(keys.profile), false);
  assert.deepEqual(store.getSnapshot().profile, { v: 1, updatedAt: 0 });
  assert.equal(store.getSnapshot().hasAnyData, false);
});

test("presets normalize flat primitive options, upsert by id and delete", () => {
  const { store, values } = fixture();
  const item = store.savePreset({
    toolId: "excel-merger",
    name: "  월간 병합  ",
    options: { flag: true, count: 3, label: "x\u0001y", nested: { a: 1 } as never },
  });
  assert.ok(item);
  assert.equal(item.name, "월간 병합");
  assert.deepEqual(item.options, { flag: true, count: 3, label: "xy" });
  assert.equal(store.getSnapshot().presets.length, 1);

  const updated = store.savePreset({ id: item.id, toolId: "excel-merger", name: "새 이름", options: { flag: false } });
  assert.ok(updated);
  assert.equal(store.getSnapshot().presets.length, 1);
  assert.equal(store.getSnapshot().presets[0].name, "새 이름");

  assert.equal(store.savePreset({ toolId: "private-tool", name: "x", options: {} }), null);
  assert.equal(store.deletePreset(item.id), true);
  assert.equal(store.deletePreset(item.id), false);
  assert.equal(store.getSnapshot().presets.length, 0);
  assert.ok(values.has(keys.presets));
});

test("custom routines validate 2 to 5 steps and reject invalid tool ids", () => {
  const { store } = fixture();
  const routine = store.saveCustomRoutine({
    name: "  정산 루틴 ",
    steps: [
      { toolId: "excel-merger", entryPath: "/tools/excel-merger", receiverId: "excel-merger", autoHandoff: true },
      { toolId: "excel-cleaner", entryPath: "/tools/excel-cleaner", receiverId: "excel-cleaner", autoHandoff: true },
    ],
  });
  assert.ok(routine);
  assert.equal(routine.name, "정산 루틴");
  assert.equal(store.getSnapshot().customRoutines.length, 1);
  assert.equal(store.saveCustomRoutine({
    name: "한 단계",
    steps: [{ toolId: "excel-merger", entryPath: "/tools/excel-merger", autoHandoff: true }],
  }), null);
  assert.equal(store.saveCustomRoutine({
    name: "잘못된 도구",
    steps: [
      { toolId: "unknown-tool", entryPath: "/tools/x", autoHandoff: true },
      { toolId: "excel-cleaner", entryPath: "/tools/excel-cleaner", autoHandoff: true },
    ],
  }), null);
  assert.equal(store.deleteCustomRoutine(routine.id), true);
  assert.equal(store.getSnapshot().customRoutines.length, 0);
});

test("retention dismissal and utility counters persist with exact integer schema", () => {
  const { store, values } = fixture();
  assert.equal(store.dismissRetentionForTool("excel-merger"), true);
  assert.deepEqual(store.getSnapshot().retentionDismissed, ["excel-merger"]);
  assert.equal(store.dismissRetentionForTool("unknown-tool"), false);
  assert.equal(store.restoreRetentionForTool("excel-merger"), true);
  assert.deepEqual(store.getSnapshot().retentionDismissed, []);
  store.dismissRetentionForTool("excel-merger");
  assert.equal(store.restoreAllRetention(), true);
  assert.equal(values.has(keys.retentionDismissed), false);

  assert.equal(store.recordCompletedWork(), true);
  assert.equal(store.getSnapshot().utilityStats.completedRuns, 1);
  assert.equal(store.recordCompletedWork({ completedRuns: 2, preflightChecks: 3, issuesCaught: 1, metadataScrubbed: 4 }), true);
  const stats = store.getSnapshot().utilityStats;
  assert.equal(stats.completedRuns, 3);
  assert.equal(stats.preflightChecks, 3);
  assert.equal(stats.issuesCaught, 1);
  assert.equal(stats.metadataScrubbed, 4);
  assert.equal(store.recordCompletedWork({ completedRuns: -1 }), false);
  assert.equal(store.recordCompletedWork({ preflightChecks: 1.5 }), false);
  assert.equal(JSON.parse(values.get(keys.utilityStats)!).completedRuns, 3);
});

test("corrupt bytes stay untouched and disable only the damaged key", () => {
  const corrupt = {
    [keys.profile]: "{broken",
    [keys.presets]: "[]",
    [keys.routines]: JSON.stringify({ v: 2, items: [] }),
    [keys.retentionDismissed]: JSON.stringify({ v: 1, toolIds: [], pad: "x".repeat(3000) }),
    [keys.utilityStats]: JSON.stringify({
      v: 1, completedRuns: "1", preflightChecks: 0, issuesCaught: 0, metadataScrubbed: 0, updatedAt: 1,
    }),
  };
  const { store, values } = fixture(corrupt);
  const snapshot = store.getSnapshot();
  assert.deepEqual(snapshot.enabled, {
    profile: false,
    presets: false,
    routines: false,
    retentionDismissed: false,
    utilityStats: false,
  });
  assert.equal(snapshot.hasAnyData, false);
  assert.equal(store.saveProfile({ name: "새 이름" }), false);
  assert.equal(store.savePreset({ toolId: "excel-merger", name: "P", options: {} }), null);
  assert.equal(store.saveCustomRoutine({
    name: "R",
    steps: [
      { toolId: "excel-merger", entryPath: "/tools/excel-merger", autoHandoff: true },
      { toolId: "excel-cleaner", entryPath: "/tools/excel-cleaner", autoHandoff: true },
    ],
  }), null);
  assert.equal(store.dismissRetentionForTool("excel-merger"), false);
  assert.equal(store.recordCompletedWork(), false);
  assert.equal(store.clearProfile(), false);
  assert.equal(store.restoreAllRetention(), false);
  for (const [key, raw] of Object.entries(corrupt)) assert.equal(values.get(key), raw);

  assert.equal(store.clearAllWorkDeskData(), true);
  assert.deepEqual(store.getSnapshot().enabled, {
    profile: true,
    presets: true,
    routines: true,
    retentionDismissed: true,
    utilityStats: true,
  });
  assert.equal(values.size, 0);
});

test("valid JSON ignores unknown fields and individual bad items without disabling the key", () => {
  const seed = {
    [keys.profile]: JSON.stringify({ v: 1, name: "Kim", unknownKey: "ignored", updatedAt: 5 }),
    [keys.presets]: JSON.stringify({
      v: 1,
      extra: "ignored",
      items: [
        { id: "p1", toolId: "excel-merger", name: "P", savedAt: 1, options: { flag: true, nested: { a: 1 } } },
        { id: "p2", toolId: "private-tool", name: "Bad", savedAt: 2, options: {} },
        "broken",
      ],
    }),
    [keys.routines]: JSON.stringify({
      v: 1,
      items: [
        {
          id: "r1",
          name: "R",
          steps: [
            { toolId: "excel-merger", entryPath: "/tools/excel-merger", autoHandoff: true },
            { toolId: "excel-cleaner", entryPath: "/tools/excel-cleaner", autoHandoff: true },
          ],
        },
        { id: "r2", name: "One step", steps: [{ toolId: "excel-merger", entryPath: "/tools/excel-merger", autoHandoff: true }] },
      ],
    }),
    [keys.retentionDismissed]: JSON.stringify({ v: 1, toolIds: ["excel-merger", "unknown-tool", 42] }),
  };
  const { store } = fixture(seed);
  const snapshot = store.getSnapshot();
  assert.equal(snapshot.enabled.profile, true);
  assert.equal(snapshot.enabled.presets, true);
  assert.equal(snapshot.enabled.routines, true);
  assert.equal(snapshot.enabled.retentionDismissed, true);
  assert.equal(snapshot.profile.name, "Kim");
  assert.equal(snapshot.presets.length, 1);
  assert.deepEqual(snapshot.presets[0].options, { flag: true });
  assert.equal(snapshot.customRoutines.length, 1);
  assert.deepEqual(snapshot.retentionDismissed, ["excel-merger"]);
  assert.equal(snapshot.hasAnyData, true);
});

test("blocked storage and quota failures fall back without throwing or clobbering bytes", () => {
  const denied = createWorkDeskStore(() => { throw new DOMException("Denied", "SecurityError"); });
  assert.equal(denied.getSnapshot().hasAnyData, false);
  assert.deepEqual(denied.getSnapshot().profile, EMPTY_WORK_DESK_SNAPSHOT.profile);
  assert.equal(denied.getSnapshot().enabled.profile, false);
  assert.equal(denied.saveProfile({ name: "x" }), false);

  const original = JSON.stringify({ v: 1, items: [{ id: "p1", toolId: "excel-merger", name: "P", savedAt: 1, options: {} }] });
  const { store, values, setMode } = fixture({ [keys.presets]: original });
  assert.equal(store.getSnapshot().enabled.presets, true);
  setMode("quota");
  assert.equal(store.savePreset({ toolId: "excel-merger", name: "Next", options: {} }), null);
  assert.equal(store.getSnapshot().enabled.presets, false);
  assert.equal(values.get(keys.presets), original);

  const deniedLater = fixture({ [keys.profile]: JSON.stringify({ v: 1, name: "Kim", updatedAt: 1 }) });
  assert.equal(deniedLater.store.getSnapshot().profile.name, "Kim");
  deniedLater.setMode("denied");
  assert.equal(deniedLater.store.saveProfile({ name: "Lee" }), false);
  assert.equal(deniedLater.store.getSnapshot().enabled.profile, false);
  assert.equal(JSON.parse(deniedLater.values.get(keys.profile)!).name, "Kim");
});

test("refresh loads cross-tab updates and notifies subscribers", () => {
  const { store, values } = fixture();
  let calls = 0;
  const unsubscribe = store.subscribe(() => { calls++; });
  store.getSnapshot();
  values.set(keys.retentionDismissed, JSON.stringify({ v: 1, toolIds: ["excel-merger"] }));
  store.refresh();
  assert.deepEqual(store.getSnapshot().retentionDismissed, ["excel-merger"]);
  assert.equal(calls, 1);
  unsubscribe();
  store.refresh();
  assert.equal(calls, 1);
});

test("backup validation normalizes items, counts skipped entries and import restores data", () => {
  const source = fixture();
  source.store.saveProfile({ name: "Kim", department: "총무팀" });
  source.store.savePreset({ toolId: "excel-merger", name: "병합", options: { flag: true } });
  source.store.saveCustomRoutine({
    name: "정산",
    steps: [
      { toolId: "excel-merger", entryPath: "/tools/excel-merger", receiverId: "excel-merger", autoHandoff: true },
      { toolId: "excel-cleaner", entryPath: "/tools/excel-cleaner", receiverId: "excel-cleaner", autoHandoff: true },
    ],
  });
  source.store.dismissRetentionForTool("excel-merger");
  source.store.recordCompletedWork({ completedRuns: 2, metadataScrubbed: 1 });
  const raw = source.store.exportWorkDeskBackup();
  const validated = source.store.validateWorkDeskBackup(raw);
  assert.equal(validated.valid, true);
  assert.equal(validated.preview?.profileFieldCount, 2);
  assert.equal(validated.preview?.presetCount, 1);
  assert.equal(validated.preview?.customRoutineCount, 1);
  assert.equal(validated.preview?.dismissedToolCount, 1);
  assert.equal(validated.preview?.completedRuns, 2);
  assert.equal(validated.preview?.skippedItems, 0);

  const target = fixture();
  const imported = target.store.importWorkDeskBackup(raw);
  assert.equal(imported.valid, true);
  assert.equal(target.store.getSnapshot().profile.name, "Kim");
  assert.equal(target.store.getSnapshot().presets.length, 1);
  assert.equal(target.store.getSnapshot().customRoutines.length, 1);
  assert.deepEqual(target.store.getSnapshot().retentionDismissed, ["excel-merger"]);
  assert.equal(target.store.getSnapshot().utilityStats.completedRuns, 2);

  const parsed = JSON.parse(raw);
  parsed.profile.unknownProfileKey = "ignored";
  parsed.profile.hireDate = "2026/01/01";
  parsed.presets.push({ id: "bad", toolId: "unknown", name: "Bad", savedAt: 1, options: {} });
  parsed.routines.push({ id: "bad-routine", name: "Bad" });
  parsed.retentionDismissed.push("unknown-tool");
  const withSkipped = target.store.validateWorkDeskBackup(JSON.stringify(parsed));
  assert.equal(withSkipped.valid, true);
  assert.equal(withSkipped.preview?.skippedItems, 5);
  assert.equal(withSkipped.preview?.presetCount, 1);
  assert.equal("unknownProfileKey" in withSkipped.payload!.profile, false);
  assert.equal(withSkipped.payload!.profile.hireDate, undefined);

  assert.equal(target.store.validateWorkDeskBackup("not json").errorCode, "invalid-json");
  assert.equal(target.store.validateWorkDeskBackup(JSON.stringify({ ...parsed, v: 2 })).errorCode, "unsupported-version");
  assert.equal(target.store.validateWorkDeskBackup(JSON.stringify({ ...parsed, extra: true })).errorCode, "invalid-schema");
  assert.equal(target.store.validateWorkDeskBackup("x".repeat(128 * 1024 + 1)).errorCode, "size-limit");
  parsed.utilityStats = { ...parsed.utilityStats, completedRuns: "3" };
  assert.equal(target.store.validateWorkDeskBackup(JSON.stringify(parsed)).errorCode, "invalid-schema");
});

test("built-in routines and active routine session persist routine id, step index and sequence", () => {
  assert.equal(BUILT_IN_ROUTINES.length, 4);
  const report = findRoutineById("report-send", []);
  assert.ok(report);
  assert.equal(report.steps.length, 3);
  assert.equal(report.steps[0].receiverId, "pre-send-check");
  assert.equal(report.steps[1].isolatedReceiverId, "document-to-pdf");
  assert.equal(report.steps[1].autoHandoff, true);
  assert.equal(report.steps[2].autoHandoff, false);
  assert.equal(findRoutineById("scan-bundle", [])?.steps.length, 3);
  assert.equal(findRoutineById("missing", []), undefined);

  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
  const sessionStore = createRoutineSessionStore(() => storage);
  assert.equal(sessionStore.getSnapshot(), null);
  assert.equal(sessionStore.startRoutine("report-send", 0), true);
  assert.deepEqual(sessionStore.getSnapshot(), { routineId: "report-send", stepIndex: 0, seq: 1 });
  const stored = JSON.parse(values.get("worklazy:active-routine")!);
  assert.deepEqual(Object.keys(stored).sort(), ["routineId", "seq", "stepIndex"]);
  assert.equal(sessionStore.advanceRoutineStep(1), true);
  assert.deepEqual(sessionStore.getSnapshot(), { routineId: "report-send", stepIndex: 1, seq: 2 });
  assert.equal(sessionStore.advanceRoutineStep(3), false);
  assert.equal(sessionStore.startRoutine("missing", 0), false);
  assert.equal(sessionStore.clearRoutine(), true);
  assert.equal(sessionStore.getSnapshot(), null);
  assert.equal(values.has("worklazy:active-routine"), false);
  values.set("worklazy:active-routine", "{broken");
  assert.equal(createRoutineSessionStore(() => storage).getSnapshot(), null);
});


function storeBridge(store: ReturnType<typeof fixture>["store"]) {
  return {
    read: (tabId: string) => store.readRoutineSessionBridge(tabId),
    write: (
      tabId: string,
      entry: Parameters<typeof store.writeRoutineSessionBridge>[1],
      options?: Parameters<typeof store.writeRoutineSessionBridge>[2],
    ) => store.writeRoutineSessionBridge(tabId, entry, options),
    readPendingHandoff: () => store.readRoutinePendingHandoff(),
    consumePendingHandoff: () => store.consumeRoutinePendingHandoff(),
    readOneShotClear: () => store.readRoutineOneShotClear(),
    consumeOneShotClear: () => store.consumeRoutineOneShotClear(),
    writeOneShotClear: (tabId: string, seq: number, expiresAt: number) => store.writeRoutineOneShotClear(tabId, seq, expiresAt),
  };
}

function sessionMock(seed: Record<string, string> = {}) {
  const values = new Map(Object.entries(seed));
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
  return { storage, values };
}

test("routine session bridge restores progression after COOP rollback and blocks cleared routine resurrection", () => {
  const { store } = fixture();
  const bridge = {
    read: (tabId: string) => store.readRoutineSessionBridge(tabId),
    write: (tabId: string, entry: Parameters<typeof store.writeRoutineSessionBridge>[1]) => store.writeRoutineSessionBridge(tabId, entry),
  };
  const firstSession = sessionMock();
  const pageOne = createRoutineSessionStore(() => firstSession.storage, bridge);
  assert.equal(pageOne.startRoutine("report-send", 0), true);
  assert.equal(pageOne.advanceRoutineStep(1), true);
  const tabId = firstSession.values.get("worklazy:routine-tab-id");
  assert.ok(tabId);
  const bridgeRaw = JSON.parse(store.exportWorkDeskBackup());
  assert.equal("sessionBridge" in bridgeRaw, false);
  const routineStorage = store.readRoutineSessionBridge(tabId);
  assert.equal(routineStorage?.seq, 2);
  assert.equal(routineStorage?.stepIndex, 1);

  const rolledBack = sessionMock({
    "worklazy:routine-tab-id": tabId,
    "worklazy:active-routine": JSON.stringify({ routineId: "report-send", stepIndex: 0, seq: 1 }),
  });
  const pageTwo = createRoutineSessionStore(() => rolledBack.storage, bridge);
  assert.deepEqual(pageTwo.getSnapshot(), { routineId: "report-send", stepIndex: 1, seq: 2 });
  assert.equal(JSON.parse(rolledBack.values.get("worklazy:active-routine")!).stepIndex, 1);
  assert.equal(pageTwo.clearRoutine(), true);
  const cleared = store.readRoutineSessionBridge(tabId);
  assert.equal(cleared?.cleared, true);
  assert.equal(cleared?.seq, 3);

  const resurrected = sessionMock({
    "worklazy:routine-tab-id": tabId,
    "worklazy:active-routine": JSON.stringify({ routineId: "report-send", stepIndex: 1, seq: 2 }),
  });
  const pageThree = createRoutineSessionStore(() => resurrected.storage, bridge);
  assert.equal(pageThree.getSnapshot(), null);
  assert.equal(resurrected.values.has("worklazy:active-routine"), false);
});

test("routine session bridge caps active tabs, expires entries after 15 minutes, preserves items, and does not mark work desk data", () => {
  const { store, values } = fixture();
  const now = Date.now();
  for (let index = 0; index < 8; index += 1) {
    assert.equal(store.writeRoutineSessionBridge(`tab-${index}`, {
      seq: 1, cleared: false, routineId: "report-send", stepIndex: 0, updatedAt: now - index * 100,
    }), true);
  }
  assert.equal(store.writeRoutineSessionBridge("tab-8", {
    seq: 1, cleared: false, routineId: "report-send", stepIndex: 0, updatedAt: now - 10_000,
  }), false);
  assert.equal(store.readRoutineSessionBridge("tab-8"), null);
  for (let index = 0; index < 8; index += 1) assert.ok(store.readRoutineSessionBridge(`tab-${index}`));

  const expiredAt = now - WORK_DESK_LIMITS.routineSessionBridgeTtlMs - 1_000;
  const rawRoutines = JSON.parse(values.get(keys.routines)!);
  rawRoutines.sessionBridge["tab-old"] = { seq: 1, cleared: false, routineId: "report-send", stepIndex: 0, updatedAt: expiredAt };
  values.set(keys.routines, JSON.stringify(rawRoutines));
  assert.equal(store.readRoutineSessionBridge("tab-old"), null);
  assert.equal(store.writeRoutineSessionBridge("tab-new", {
    seq: 2, cleared: true, updatedAt: now,
  }), true);
  const cleaned = JSON.parse(values.get(keys.routines)!);
  assert.equal("tab-old" in cleaned.sessionBridge, false);
  assert.equal("tab-new" in cleaned.sessionBridge, true);

  const routine = store.saveCustomRoutine({
    name: "보존 루틴",
    steps: [
      { toolId: "excel-merger", entryPath: "/tools/excel-merger", autoHandoff: true },
      { toolId: "excel-cleaner", entryPath: "/tools/excel-cleaner", autoHandoff: true },
    ],
  });
  assert.ok(routine);
  assert.ok(JSON.parse(values.get(keys.routines)!).sessionBridge["tab-new"]);
  assert.equal(store.deleteCustomRoutine(routine.id), true);
  assert.ok(JSON.parse(values.get(keys.routines)!).sessionBridge["tab-new"]);

  const source = fixture();
  source.store.saveCustomRoutine({
    name: "가져올 루틴",
    steps: [
      { toolId: "excel-merger", entryPath: "/tools/excel-merger", autoHandoff: true },
      { toolId: "excel-cleaner", entryPath: "/tools/excel-cleaner", autoHandoff: true },
    ],
  });
  const backup = source.store.exportWorkDeskBackup();
  assert.equal(store.importWorkDeskBackup(backup).valid, true);
  assert.ok(JSON.parse(values.get(keys.routines)!).sessionBridge["tab-new"]);

  const bridgeOnly = fixture({
    [keys.routines]: JSON.stringify({
      v: 1,
      items: [],
      sessionBridge: { "tab-only": { seq: 1, cleared: false, routineId: "report-send", stepIndex: 0, updatedAt: now } },
    }),
  });
  assert.equal(bridgeOnly.store.getSnapshot().hasAnyData, false);
  assert.equal(bridgeOnly.store.getSnapshot().customRoutines.length, 0);
  assert.equal("sessionBridge" in JSON.parse(bridgeOnly.store.exportWorkDeskBackup()), false);
  assert.equal(bridgeOnly.store.clearAllWorkDeskData(), true);
  assert.equal(bridgeOnly.store.readRoutineSessionBridge("tab-only"), null);

  const corrupt = fixture({ [keys.routines]: "{broken" });
  assert.equal(corrupt.store.writeRoutineSessionBridge("tab-corrupt", { seq: 1, cleared: true, updatedAt: now }), false);
  assert.equal(corrupt.values.get(keys.routines), "{broken");
});

test("PWA install store captures the prompt once and releases listeners after the last cleanup", async () => {
  const listeners = new Map<string, Set<(event: Event) => void>>();
  const mediaListeners = new Set<() => void>();
  const mockWindow = {
    navigator: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)", platform: "iPhone", maxTouchPoints: 5 },
    matchMedia: () => ({
      matches: false,
      addEventListener: (_type: string, listener: () => void) => { mediaListeners.add(listener); },
      removeEventListener: (_type: string, listener: () => void) => { mediaListeners.delete(listener); },
    }),
    addEventListener(type: string, listener: (event: Event) => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(listener);
    },
    removeEventListener(type: string, listener: (event: Event) => void) {
      listeners.get(type)?.delete(listener);
    },
  };
  const globalWithWindow = globalThis as { window?: unknown };
  const previousWindow = globalWithWindow.window;
  globalWithWindow.window = mockWindow;
  try {
    const releaseFirst = initPwaInstallStore();
    const releaseSecond = initPwaInstallStore();
    assert.equal(listeners.get("beforeinstallprompt")?.size, 1);
    assert.equal(getPwaInstallSnapshot().iosDevice, true);
    assert.equal(getPwaInstallSnapshot().installed, false);

    let prevented = false;
    const promptEvent = {
      preventDefault: () => { prevented = true; },
      prompt: async () => undefined,
      userChoice: Promise.resolve({ outcome: "accepted" as const }),
    };
    for (const listener of listeners.get("beforeinstallprompt") ?? []) listener(promptEvent as unknown as Event);
    assert.equal(prevented, true);
    assert.equal(getPwaInstallSnapshot().canPromptInstall, true);
    assert.equal(await triggerPwaInstallPrompt(), "accepted");
    assert.equal(getPwaInstallSnapshot().canPromptInstall, false);
    assert.equal(await triggerPwaInstallPrompt(), "unavailable");

    releaseFirst();
    assert.equal(listeners.get("beforeinstallprompt")?.size, 1);
    for (const listener of listeners.get("appinstalled") ?? []) listener(new Event("appinstalled"));
    assert.equal(getPwaInstallSnapshot().installed, true);
    releaseSecond();
    assert.equal(listeners.get("beforeinstallprompt")?.size, 0);
    assert.equal(listeners.get("appinstalled")?.size, 0);
    assert.equal(mediaListeners.size, 0);
  } finally {
    if (previousWindow === undefined) delete globalWithWindow.window;
    else globalWithWindow.window = previousWindow;
  }
});

test("launch queue consumes files in memory, expires after TTL and registers once", async () => {
  let consumer: ((params: { files?: Array<{ getFile?: () => Promise<File> }> }) => void) | null = null;
  let registrations = 0;
  const mockWindow = {
    launchQueue: {
      setConsumer(next: (params: { files?: Array<{ getFile?: () => Promise<File> }> }) => void) {
        registrations++;
        consumer = next;
      },
    },
  };
  const globalWithWindow = globalThis as { window?: unknown };
  const previousWindow = globalWithWindow.window;
  globalWithWindow.window = mockWindow;
  try {
    clearLaunchedFiles();
    assert.equal(initLaunchQueueConsumer(), true);
    assert.equal(initLaunchQueueConsumer(), true);
    assert.equal(registrations, 1);
    assert.ok(consumer);

    const file = new File(["data"], "draft.pdf", { type: "application/pdf" });
    consumer({ files: [
      { getFile: async () => file },
      { getFile: async () => { throw new Error("gone"); } },
    ] });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(hasPendingLaunchedFiles(), true);
    let notified = 0;
    const unsubscribe = subscribeLaunchQueue(() => { notified++; });
    const consumed = consumeLaunchedFiles();
    assert.equal(consumed.length, 1);
    assert.equal(consumed[0].name, "draft.pdf");
    assert.equal(notified, 1);
    unsubscribe();
    assert.deepEqual(consumeLaunchedFiles(), []);

    enqueueLaunchedFiles([file], 1000);
    assert.equal(hasPendingLaunchedFiles(1000 + LAUNCH_QUEUE_TTL_MS - 1), true);
    assert.equal(hasPendingLaunchedFiles(1000 + LAUNCH_QUEUE_TTL_MS), false);
    enqueueLaunchedFiles([file], 1000);
    clearLaunchedFiles();
    assert.equal(hasPendingLaunchedFiles(1000), false);
  } finally {
    if (previousWindow === undefined) delete globalWithWindow.window;
    else globalWithWindow.window = previousWindow;
  }
});

test("expired routine session bridge is removed from localStorage on read", () => {
  const expiredAt = Date.now() - WORK_DESK_LIMITS.routineSessionBridgeTtlMs - 1_000;
  const { store, values } = fixture({
    [keys.routines]: JSON.stringify({
      v: 1,
      items: [],
      sessionBridge: {
        "tab-old": { seq: 1, cleared: false, routineId: "report-send", stepIndex: 0, updatedAt: expiredAt },
      },
    }),
  });
  store.getSnapshot();
  assert.equal(values.has(keys.routines), false);
  assert.equal(store.readRoutineSessionBridge("tab-old"), null);
});

test("pendingHandoff is consumed once by the first non-isolated tab and expires after 60 seconds", () => {
  const desk = fixture();
  const bridge = storeBridge(desk.store);
  const isolatedStorage = sessionMock();
  const isolated = createRoutineSessionStore(() => isolatedStorage.storage, bridge, { isIsolated: () => true });
  assert.equal(isolated.startRoutine("report-send", 0), true);
  const pending = desk.store.readRoutinePendingHandoff();
  assert.ok(pending);
  assert.ok(pending.expiresAt > Date.now());
  assert.ok(pending.expiresAt <= Date.now() + WORK_DESK_LIMITS.routineSessionOneShotTtlMs + 1_000);

  const firstStorage = sessionMock();
  const first = createRoutineSessionStore(() => firstStorage.storage, bridge, { isIsolated: () => false });
  assert.deepEqual(first.getSnapshot(), { routineId: "report-send", stepIndex: 0, seq: 1 });
  assert.equal(firstStorage.values.get("worklazy:routine-tab-id"), pending.tabId);
  assert.equal(firstStorage.values.has("worklazy:active-routine"), true);
  assert.equal(desk.store.readRoutinePendingHandoff(), null);
  assert.equal("pendingHandoff" in JSON.parse(desk.values.get(keys.routines)!), false);

  const secondStorage = sessionMock();
  const second = createRoutineSessionStore(() => secondStorage.storage, bridge, { isIsolated: () => false });
  assert.equal(second.getSnapshot(), null);
  assert.equal(secondStorage.values.has("worklazy:active-routine"), false);

  const expired = fixture({
    [keys.routines]: JSON.stringify({
      v: 1,
      items: [],
      pendingHandoff: {
        tabId: "tab-expired",
        seq: 1,
        routineId: "report-send",
        stepIndex: 0,
        expiresAt: Date.now() - 1,
      },
    }),
  });
  expired.store.getSnapshot();
  assert.equal(expired.values.has(keys.routines), false);
});

test("isolated reset clear records oneShotClear and the next non-isolated page clears active routine and storage", () => {
  const desk = fixture();
  desk.store.saveProfile({ name: "김철수" });
  desk.store.recordCompletedWork();
  const bridge = storeBridge(desk.store);
  const isolatedStorage = sessionMock();
  const isolated = createRoutineSessionStore(() => isolatedStorage.storage, bridge, { isIsolated: () => true });
  assert.equal(isolated.startRoutine("report-send", 1), true);
  assert.equal(isolated.clearWorkDeskAndRoutine(() => desk.store.clearAllWorkDeskData()), true);
  assert.equal(isolatedStorage.values.has("worklazy:active-routine"), false);
  assert.equal(desk.store.getSnapshot().customRoutines.length, 0);
  assert.equal(desk.store.getSnapshot().hasAnyData, false);
  const stored = JSON.parse(desk.values.get(keys.routines)!);
  assert.deepEqual(Object.keys(stored).sort(), ["items", "oneShotClear", "v"]);
  assert.equal(stored.items.length, 0);
  assert.equal(stored.oneShotClear.oneShotClear, true);
  assert.equal(stored.oneShotClear.tabId, isolatedStorage.values.get("worklazy:routine-tab-id"));
  assert.equal(stored.oneShotClear.expiresAt > Date.now(), true);

  const staleStorage = sessionMock({
    "worklazy:active-routine": JSON.stringify({ routineId: "report-send", stepIndex: 1, seq: 2 }),
    "worklazy:routine-tab-id": "tab-stale",
  });
  const returning = createRoutineSessionStore(() => staleStorage.storage, bridge, { isIsolated: () => false });
  assert.equal(returning.getSnapshot(), null);
  assert.equal(staleStorage.values.has("worklazy:active-routine"), false);
  assert.equal(desk.values.has(keys.routines), false);
});

test("non-isolated reset clear removes all five localStorage keys and the active routine immediately", () => {
  const desk = fixture({
    [keys.profile]: JSON.stringify({ v: 1, name: "김철수", updatedAt: 1 }),
    [keys.presets]: JSON.stringify({ v: 1, items: [] }),
    [keys.retentionDismissed]: JSON.stringify({ v: 1, toolIds: [] }),
    [keys.utilityStats]: JSON.stringify({ v: 1, completedRuns: 1, preflightChecks: 0, issuesCaught: 0, metadataScrubbed: 0, updatedAt: 1 }),
  });
  const bridge = storeBridge(desk.store);
  const storage = sessionMock();
  const session = createRoutineSessionStore(() => storage.storage, bridge, { isIsolated: () => false });
  assert.equal(session.startRoutine("report-send", 0), true);
  assert.equal(session.clearWorkDeskAndRoutine(() => desk.store.clearAllWorkDeskData()), true);
  for (const key of Object.values(keys)) assert.equal(desk.values.has(key), false, `${key} must be removed`);
  assert.equal(storage.values.has("worklazy:active-routine"), false);
  assert.equal(desk.values.size, 0);
});
