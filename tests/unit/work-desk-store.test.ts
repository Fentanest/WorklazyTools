import assert from "node:assert/strict";
import test from "node:test";
import { createWorkDeskStore, EMPTY_WORK_DESK_SNAPSHOT } from "../../src/app/workDeskStore.ts";
import { WORK_DESK_LIMITS, WORK_DESK_STORAGE_KEYS as keys } from "../../src/app/workDeskTypes.ts";
import { BUILT_IN_ROUTINES, createRoutineSessionStore, findRoutineById, getAllRoutines, normalizeRoutineTransferPath } from "../../src/app/routineSession.ts";
import { spawnSync } from "node:child_process";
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

function transferAccess(store: ReturnType<typeof fixture>["store"]) {
  return {
    read: () => store.readRoutinePendingTransfer(),
    write: (transfer: Parameters<typeof store.writeRoutinePendingTransfer>[0]) => store.writeRoutinePendingTransfer(transfer),
    clear: () => store.clearRoutinePendingTransfer(),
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

test("built-in routines and active routine session persist only routine id and step index", () => {
  assert.equal(BUILT_IN_ROUTINES.length, 6);
  const report = findRoutineById("report-send", []);
  assert.ok(report);
  assert.equal(report.steps.length, 3);
  assert.equal(report.steps[0].receiverId, "pre-send-check");
  assert.equal(report.steps[1].isolatedReceiverId, "document-to-pdf");
  assert.equal(report.steps[1].autoHandoff, true);
  assert.equal(report.steps[2].autoHandoff, false);
  assert.equal(findRoutineById("scan-bundle", [])?.steps.length, 3);
  assert.equal(findRoutineById("missing", []), undefined);

  const desk = fixture();
  const session = sessionMock();
  const sessionStore = createRoutineSessionStore(() => session.storage, transferAccess(desk.store));
  assert.equal(sessionStore.getSnapshot(), null);
  assert.equal(sessionStore.startRoutine("report-send", 0), true);
  assert.deepEqual(sessionStore.getSnapshot(), { routineId: "report-send", stepIndex: 0 });
  const stored = JSON.parse(session.values.get("worklazy:active-routine")!);
  assert.deepEqual(Object.keys(stored).sort(), ["routineId", "stepIndex"]);
  assert.equal(sessionStore.advanceRoutineStep(1), true);
  assert.deepEqual(sessionStore.getSnapshot(), { routineId: "report-send", stepIndex: 1 });
  assert.equal(sessionStore.advanceRoutineStep(3), false);
  assert.equal(sessionStore.startRoutine("missing", 0), false);
  assert.equal(sessionStore.clearRoutine(), true);
  assert.equal(sessionStore.getSnapshot(), null);
  assert.equal(session.values.has("worklazy:active-routine"), false);
  assert.equal(desk.values.size, 0);
  session.values.set("worklazy:active-routine", "{broken");
  assert.equal(createRoutineSessionStore(() => session.storage, transferAccess(desk.store)).getSnapshot(), null);
});

test("unpublished tools are filtered from getAllRoutines, findRoutineById and startRoutine", () => {
  const script = [
    'import assert from "node:assert/strict";',
    'const { getAllRoutines, findRoutineById, createRoutineSessionStore } = await import("./src/app/routineSession.ts");',
    'const hidden = { id: "hidden-video", name: "Hidden", steps: [{ toolId: "video-studio", entryPath: "/tools/video-studio", receiverId: "video-studio", autoHandoff: true }, { toolId: "excel-cleaner", entryPath: "/tools/excel-cleaner", receiverId: "excel-cleaner", autoHandoff: true }] };',
    'assert.equal(getAllRoutines([hidden]).some(routine => routine.id === "hidden-video"), false);',
    'assert.equal(findRoutineById("hidden-video", [hidden]), undefined);',
    'const values = new Map();',
    'const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };',
    'const store = createRoutineSessionStore(() => storage);',
    'assert.equal(store.startRoutine("hidden-video", 0), false);',
    'assert.equal(store.startRoutine("report-send", 0), true);',
  ].join(" ");
  const child = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", script], {
    env: { ...process.env, WORKLAZY_VIDEO_STUDIO: "off" },
    encoding: "utf8",
  });
  assert.equal(child.status, 0, child.stderr);
});

test("normalizeRoutineTransferPath strips query, hash, site base path and trailing slashes", () => {
  assert.equal(normalizeRoutineTransferPath("/ko/tools/pdf-editor/finish/"), "/ko/tools/pdf-editor/finish");
  assert.equal(normalizeRoutineTransferPath("/ko/tools/pdf-editor/finish/?x=1#top"), "/ko/tools/pdf-editor/finish");
  assert.equal(normalizeRoutineTransferPath("/ko/"), "/ko");
  assert.equal(normalizeRoutineTransferPath("/"), "/");
  assert.equal(normalizeRoutineTransferPath("https://example.test/app/ko/tools/text-tools/", "/app/"), "/ko/tools/text-tools");
});

test("prepareIsolationTransfer removes the leaving session routine and writes pendingTransfer only when active", () => {
  const desk = fixture();
  const session = sessionMock();
  const sessionStore = createRoutineSessionStore(() => session.storage, transferAccess(desk.store));
  assert.equal(sessionStore.startRoutine("report-send", 1), true);
  const before = Date.now();
  sessionStore.prepareIsolationTransfer("/ko/tools/pdf-converter/document-to-pdf/?x=1#y");
  assert.equal(session.values.has("worklazy:active-routine"), false);
  assert.equal(sessionStore.getSnapshot(), null);
  const pending = desk.store.readRoutinePendingTransfer();
  assert.ok(pending);
  assert.equal(pending.routineId, "report-send");
  assert.equal(pending.stepIndex, 1);
  assert.equal(pending.targetPath, "/ko/tools/pdf-converter/document-to-pdf");
  assert.ok(pending.createdAt >= before);
  assert.equal(JSON.parse(desk.values.get(keys.routines)!).pendingTransfer.targetPath, "/ko/tools/pdf-converter/document-to-pdf");

  const emptyDesk = fixture();
  const emptySession = sessionMock();
  const emptyStore = createRoutineSessionStore(() => emptySession.storage, transferAccess(emptyDesk.store));
  emptyStore.prepareIsolationTransfer("/ko/");
  assert.equal(emptyDesk.values.has(keys.routines), false);
  assert.equal(emptyDesk.store.readRoutinePendingTransfer(), null);
});

test("destination cold boot consumes a matching pendingTransfer once and removes empty routine storage", () => {
  const desk = fixture();
  const sourceSession = sessionMock();
  const source = createRoutineSessionStore(() => sourceSession.storage, transferAccess(desk.store));
  source.startRoutine("report-send", 1);
  source.prepareIsolationTransfer("/ko/tools/pdf-converter/document-to-pdf/");
  assert.ok(desk.store.readRoutinePendingTransfer());

  const destSession = sessionMock();
  const dest = createRoutineSessionStore(() => destSession.storage, transferAccess(desk.store), {
    getCurrentPathname: () => "/ko/tools/pdf-converter/document-to-pdf",
    isAwaitingIsolationReload: () => false,
  });
  assert.deepEqual(dest.getSnapshot(), { routineId: "report-send", stepIndex: 1 });
  assert.deepEqual(JSON.parse(destSession.values.get("worklazy:active-routine")!), { routineId: "report-send", stepIndex: 1 });
  assert.equal(desk.store.readRoutinePendingTransfer(), null);
  assert.equal(desk.values.has(keys.routines), false);

  const secondSession = sessionMock();
  const second = createRoutineSessionStore(() => secondSession.storage, transferAccess(desk.store), {
    getCurrentPathname: () => "/ko/tools/pdf-converter/document-to-pdf",
    isAwaitingIsolationReload: () => false,
  });
  assert.equal(second.getSnapshot(), null);
  assert.equal(secondSession.values.has("worklazy:active-routine"), false);
  assert.equal(desk.values.has(keys.routines), false);
});

test("mismatched target path, refresh and later reads do not consume pendingTransfer", () => {
  const desk = fixture();
  assert.equal(desk.store.writeRoutinePendingTransfer({
    routineId: "report-send",
    stepIndex: 1,
    targetPath: "/ko/tools/pdf-editor/finish",
    createdAt: Date.now(),
  }), true);
  const mismatchSession = sessionMock();
  const mismatch = createRoutineSessionStore(() => mismatchSession.storage, transferAccess(desk.store), {
    getCurrentPathname: () => "/ko/tools/pre-send-check",
    isAwaitingIsolationReload: () => false,
  });
  assert.equal(mismatch.getSnapshot(), null);
  assert.equal(desk.store.readRoutinePendingTransfer()?.targetPath, "/ko/tools/pdf-editor/finish");
  assert.equal(mismatchSession.values.has("worklazy:active-routine"), false);

  mismatch.refresh();
  assert.equal(mismatch.getSnapshot(), null);
  assert.ok(desk.store.readRoutinePendingTransfer());

  const refreshSession = sessionMock();
  const refreshing = createRoutineSessionStore(() => refreshSession.storage, transferAccess(desk.store), {
    getCurrentPathname: () => "/ko/tools/pdf-editor/finish",
    isAwaitingIsolationReload: () => false,
  });
  refreshing.refresh();
  assert.equal(refreshing.getSnapshot(), null);
  assert.equal(refreshSession.values.has("worklazy:active-routine"), false);
  assert.ok(desk.store.readRoutinePendingTransfer());

  const arrivalSession = sessionMock();
  const arrival = createRoutineSessionStore(() => arrivalSession.storage, transferAccess(desk.store), {
    getCurrentPathname: () => "/ko/tools/pdf-editor/finish/",
    isAwaitingIsolationReload: () => false,
  });
  assert.deepEqual(arrival.getSnapshot(), { routineId: "report-send", stepIndex: 1 });
  assert.equal(desk.store.readRoutinePendingTransfer(), null);
  assert.equal(desk.values.has(keys.routines), false);
});

test("awaiting isolation reload keeps pendingTransfer unconsumed and consumes it after reload", () => {
  const desk = fixture();
  assert.equal(desk.store.writeRoutinePendingTransfer({
    routineId: "report-send",
    stepIndex: 1,
    targetPath: "/ko/tools/pdf-converter/document-to-pdf",
    createdAt: Date.now(),
  }), true);
  let awaiting = true;
  const session = sessionMock();
  const store = createRoutineSessionStore(() => session.storage, transferAccess(desk.store), {
    getCurrentPathname: () => "/ko/tools/pdf-converter/document-to-pdf",
    isAwaitingIsolationReload: () => awaiting,
  });
  assert.equal(store.getSnapshot(), null);
  assert.equal(session.values.has("worklazy:active-routine"), false);
  assert.ok(desk.store.readRoutinePendingTransfer());
  assert.equal(store.consumeRoutineIsolationTransferOnBoot("/ko/tools/pdf-converter/document-to-pdf"), false);
  assert.ok(desk.store.readRoutinePendingTransfer());

  awaiting = false;
  assert.deepEqual(store.getSnapshot(), { routineId: "report-send", stepIndex: 1 });
  assert.equal(desk.store.readRoutinePendingTransfer(), null);
  assert.equal(desk.values.has(keys.routines), false);
});

test("expired or malformed pendingTransfer is removed on read while custom routines are preserved", () => {
  const expiredAt = Date.now() - WORK_DESK_LIMITS.routineTransferTtlMs - 1_000;
  const expired = fixture({
    [keys.routines]: JSON.stringify({
      v: 1,
      items: [],
      pendingTransfer: {
        routineId: "report-send",
        stepIndex: 0,
        targetPath: "/ko/",
        createdAt: expiredAt,
      },
    }),
  });
  expired.store.getSnapshot();
  assert.equal(expired.values.has(keys.routines), false);
  assert.equal(expired.store.readRoutinePendingTransfer(), null);

  const malformed = fixture({
    [keys.routines]: JSON.stringify({
      v: 1,
      items: [],
      pendingTransfer: { routineId: "report-send", stepIndex: 0, targetPath: "relative", createdAt: Date.now() },
    }),
  });
  malformed.store.getSnapshot();
  assert.equal(malformed.values.has(keys.routines), false);

  const withRoutine = fixture({
    [keys.routines]: JSON.stringify({
      v: 1,
      items: [{
        id: "r1",
        name: "보존 루틴",
        steps: [
          { toolId: "excel-merger", entryPath: "/tools/excel-merger", autoHandoff: true },
          { toolId: "excel-cleaner", entryPath: "/tools/excel-cleaner", autoHandoff: true },
        ],
      }],
      pendingTransfer: {
        routineId: "report-send",
        stepIndex: 0,
        targetPath: "/ko/",
        createdAt: expiredAt,
      },
    }),
  });
  withRoutine.store.getSnapshot();
  assert.equal(withRoutine.store.getSnapshot().customRoutines.length, 1);
  assert.equal("pendingTransfer" in JSON.parse(withRoutine.values.get(keys.routines)!), false);
});

test("pendingTransfer is preserved by routine save, delete and import and cleared with empty storage", () => {
  const desk = fixture();
  assert.equal(desk.store.writeRoutinePendingTransfer({
    routineId: "report-send",
    stepIndex: 1,
    targetPath: "/ko/tools/pdf-editor/finish",
    createdAt: Date.now(),
  }), true);
  const routine = desk.store.saveCustomRoutine({
    name: "보존 루틴",
    steps: [
      { toolId: "excel-merger", entryPath: "/tools/excel-merger", autoHandoff: true },
      { toolId: "excel-cleaner", entryPath: "/tools/excel-cleaner", autoHandoff: true },
    ],
  });
  assert.ok(routine);
  assert.equal(desk.store.readRoutinePendingTransfer()?.routineId, "report-send");

  const source = fixture();
  source.store.saveCustomRoutine({
    name: "가져올 루틴",
    steps: [
      { toolId: "excel-merger", entryPath: "/tools/excel-merger", autoHandoff: true },
      { toolId: "excel-cleaner", entryPath: "/tools/excel-cleaner", autoHandoff: true },
    ],
  });
  assert.equal(desk.store.importWorkDeskBackup(source.store.exportWorkDeskBackup()).valid, true);
  assert.equal(desk.store.readRoutinePendingTransfer()?.routineId, "report-send");

  assert.equal(desk.store.clearRoutinePendingTransfer(), true);
  assert.equal(desk.store.readRoutinePendingTransfer(), null);
  assert.ok(desk.values.has(keys.routines));
  assert.equal(desk.store.deleteCustomRoutine(desk.store.getSnapshot().customRoutines[0].id), true);
  assert.equal(desk.values.has(keys.routines), false);

  const deleting = fixture();
  assert.equal(deleting.store.writeRoutinePendingTransfer({
    routineId: "report-send",
    stepIndex: 0,
    targetPath: "/ko/",
    createdAt: Date.now(),
  }), true);
  const saved = deleting.store.saveCustomRoutine({
    name: "삭제 대상",
    steps: [
      { toolId: "excel-merger", entryPath: "/tools/excel-merger", autoHandoff: true },
      { toolId: "excel-cleaner", entryPath: "/tools/excel-cleaner", autoHandoff: true },
    ],
  });
  assert.ok(saved);
  assert.equal(deleting.store.deleteCustomRoutine(saved.id), true);
  assert.ok(deleting.store.readRoutinePendingTransfer());
  assert.equal(deleting.values.has(keys.routines), true);
  assert.equal(deleting.store.clearRoutinePendingTransfer(), true);
  assert.equal(deleting.values.has(keys.routines), false);
});

test("clearRoutine and clearAllWorkDeskData remove every localStorage key and the session routine", () => {
  const desk = fixture({
    [keys.profile]: JSON.stringify({ v: 1, name: "김철수", updatedAt: 1 }),
    [keys.presets]: JSON.stringify({ v: 1, items: [] }),
    [keys.retentionDismissed]: JSON.stringify({ v: 1, toolIds: [] }),
    [keys.utilityStats]: JSON.stringify({ v: 1, completedRuns: 1, preflightChecks: 0, issuesCaught: 0, metadataScrubbed: 0, updatedAt: 1 }),
  });
  const session = sessionMock();
  const store = createRoutineSessionStore(() => session.storage, transferAccess(desk.store));
  assert.equal(store.startRoutine("report-send", 0), true);
  assert.equal(store.clearRoutine(), true);
  assert.equal(desk.store.clearAllWorkDeskData(), true);
  for (const key of Object.values(keys)) assert.equal(desk.values.has(key), false, `${key} must be removed`);
  assert.equal(session.values.has("worklazy:active-routine"), false);
  assert.equal(desk.values.size, 0);
});
