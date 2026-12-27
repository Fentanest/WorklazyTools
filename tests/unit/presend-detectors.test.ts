import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { bi, buildContextSnippet, inspectSpanPatchability, isPlausiblePersonName, makeCarryOverKey, scanLongText, stripKoreanParticle } from "../../src/features/pre-send-check/detectors/koreanTextUtils.ts";
import { auditDates, buildHolidayNotice } from "../../src/features/pre-send-check/detectors/dateAuditor.ts";
import { auditEntityProfile, extractInventory } from "../../src/features/pre-send-check/detectors/entityProfileAuditor.ts";
import { auditOutliers } from "../../src/features/pre-send-check/detectors/outlierRadar.ts";
import { auditTableSums } from "../../src/features/pre-send-check/detectors/tableSumAuditor.ts";
import { auditHiddenMines } from "../../src/features/pre-send-check/detectors/hiddenMineScanner.ts";
import { auditDraftDebris, parseKoreanAmount } from "../../src/features/pre-send-check/detectors/draftDebrisAuditor.ts";
import { auditPredecessorDiff } from "../../src/features/pre-send-check/detectors/predecessorDiffRadar.ts";
import { carryOverResolutions, computePreSendGate, runPreflightAudit } from "../../src/features/pre-send-check/detectors/runPreflightAudit.ts";
import { buildPreflightReportXlsx } from "../../src/features/pre-send-check/export/preflightReportXlsx.ts";
import { buildPreflightChecklistText } from "../../src/features/pre-send-check/export/preflightChecklistText.ts";
import { buildPreflightReminderIcs } from "../../src/features/pre-send-check/export/preflightIcs.ts";
import { HOLIDAY_CHECKED_AT } from "../../src/features/work-calculator/holidayData.ts";
import type {
  AuditProfileInput,
  FindingResolution,
  PreflightDocument,
  PreflightFinding,
  PreflightOptions,
  PreflightSegment,
  StoryZone,
  TableCoordinate,
  TextRunSpan,
} from "../../src/features/pre-send-check/types.ts";

const HANGUL_RE = /[\uAC00-\uD7A3\u3131-\u314E]/u;
const REF = "2026-12-27";
let seq = 0;

interface SegmentOptions {
  zone?: StoryZone;
  location?: PreflightSegment["location"];
  table?: TableCoordinate;
  runs?: TextRunSpan[];
  id?: string;
}

function seg(text: string, options: SegmentOptions = {}): PreflightSegment {
  const id = options.id ?? `seg-${++seq}`;
  const runs = options.runs ?? [{
    start: 0, end: text.length, rawText: text,
    patchTarget: { format: "hwpx", zipPath: "Contents/section0.xml", elementPath: [0], textNodeIndex: 0 },
  }];
  return {
    id,
    zone: options.zone ?? "body",
    sectionIndex: 0,
    paragraphIndex: 0,
    location: options.location ?? (options.zone === "header" ? bi("머리말", "Header")
      : options.zone === "footer" ? bi("꼬리말", "Footer")
      : options.zone === "comment" ? bi("메모", "Comment")
      : bi("본문", "Body")),
    text,
    runs,
    ...(options.table ? { table: options.table } : {}),
  };
}

function doc(segments: PreflightSegment[], overrides: Partial<PreflightDocument> = {}): PreflightDocument {
  return {
    fileName: "report.hwpx",
    fileSize: 1024,
    declaredExtension: "hwpx",
    actualFormat: "hwpx",
    extensionMismatch: false,
    patchable: true,
    sha256: "a".repeat(64),
    segments,
    metadata: {
      status: "ok",
      customProperties: [],
      hasPreviewImage: false,
    },
    links: [],
    media: [],
    dynamicFields: [],
    embeddedObjects: [],
    documentHistory: { present: false, versionCount: 0, entries: [] },
    hiddenCommentMarkers: [],
    trackedChangeSummary: {
      hasTrackedChanges: false, hasDeletions: false, hasInsertions: false,
      hasFormattingOnly: false, hasComplexStructureChanges: false,
      complexReasons: [], canAutoAcceptAll: true,
    },
    attachmentMentions: { referencedNumbers: [], hasUnnumberedMention: false, listedNumbers: [] },
    capabilities: {
      canInspectTrackedChanges: true, canInspectComments: true, canInspectHiddenText: true,
      canInspectEmbeddedExif: true, canInspectPreviewCache: true, canInspectDocumentHistory: true,
      canInspectDynamicFields: true, unreadableLocations: [], uninspectedItems: [],
    },
    ...overrides,
  };
}

function options(overrides: Partial<PreflightOptions> = {}): PreflightOptions {
  return { language: "ko", referenceDate: REF, ...overrides };
}

function has(findings: PreflightFinding[], ruleId: string, severity?: PreflightFinding["severity"]): PreflightFinding[] {
  return findings.filter(item => item.ruleId === ruleId && (!severity || item.severity === severity));
}

function makeValidRrn(twelveDigits: string): string {
  const weights = [2, 3, 4, 5, 6, 7, 8, 9, 2, 3, 4, 5];
  const sum = [...twelveDigits].reduce((total, char, index) => total + Number(char) * weights[index], 0);
  return `${twelveDigits.slice(0, 6)}-${twelveDigits.slice(6)}${(11 - (sum % 11)) % 10}`;
}

test("koreanTextUtils handles long text, surrogate snippets, particles, patchability and carry-over keys", () => {
  const chunks: Array<[number, number]> = [];
  scanLongText("가".repeat(40_000), (_part, start, end) => chunks.push([start, end]), 32_768, 16_384, 128);
  assert.ok(chunks.length > 2);
  assert.equal(chunks[0][0], 0);
  assert.ok(chunks.every(([start, end]) => end > start));
  const emoji = "A😀B";
  const snippet = buildContextSnippet(emoji, 1, 3, 2);
  assert.equal(snippet.match, "😀");
  assert.equal(stripKoreanParticle("김철수는"), "김철수");
  assert.equal(stripKoreanParticle("가"), "가");
  assert.equal(makeCarryOverKey("D2", " 2026.12.27 ", "body"), "D2|2026.12.27|body");
  const text = "금년(2025)";
  const patchable = inspectSpanPatchability(seg(text), 3, 7);
  assert.equal(patchable.autoPatchable, true);
  const blocked = inspectSpanPatchability(seg(text, {
    runs: [{ start: 0, end: text.length, rawText: text, nonPatchableKind: "field" }],
  }), 3, 7);
  assert.equal(blocked.autoPatchable, false);
});

test("dateAuditor detects D1-D5 with prior-year diagnostic and excludes non-date numbers", () => {
  const findings = auditDates(doc([
    seg("2026. 2. 29."),
    seg("2026. 12. 27.(토)"),
    seg("12. 27.(토)"),
    seg("2026. 3. 5. ~ 2026. 3. 2."),
    seg("12. 20. ~ 1. 15."),
    seg("금년(2025)"),
    seg("금년 계획은 2025년 실적 대비"),
    seg("v2.13.4 / 1.2.3 / 24.11% / 192.168.0.1"),
  ]), options());
  assert.equal(has(findings, "D1", "critical").length, 1);
  const d2 = has(findings, "D2", "critical");
  assert.equal(d2.length, 1);
  assert.match(d2[0].message.ko, /작년\(2025년\) 달력의 요일입니다/);
  assert.equal(d2[0].patch?.action, "FX2");
  const d3 = has(findings, "D3", "critical");
  assert.equal(d3.length, 1);
  assert.match(d3[0].message.ko, /작년\(2025년\)/);
  assert.equal(has(findings, "D4", "critical").length, 1);
  assert.equal(has(findings, "D5", "critical").length, 1);
  assert.ok(findings.every(item => !item.matchedValue.includes("v2.13.4") && !item.matchedValue.includes("24.11%")));
});

test("dateAuditor prioritizes D6 due markers over citation and checks D8, D9, D10", () => {
  const pastSchedule = auditDates(doc([seg("2025. 3. 5.까지 제출 예정")]), options());
  assert.equal(has(pastSchedule, "D6", "warning").length, 1);
  assert.equal(has(pastSchedule, "D11", "info").length, 0);

  const docNo = auditDates(doc([
    seg("기획팀-2025-041", { zone: "header" }),
    seg("시행일: 2026. 3. 2."),
  ]), options());
  assert.equal(has(docNo, "D8", "warning").length, 1);

  const koreanHoliday = auditDates(doc([seg("회의 일시: 2026. 3. 8.(일) 14:00")]), options());
  const d9 = has(koreanHoliday, "D9", "warning");
  assert.equal(d9.length, 1);
  assert.ok(d9[0].message.ko.includes(HOLIDAY_CHECKED_AT));
  assert.ok(buildHolidayNotice("ko").ko.includes(HOLIDAY_CHECKED_AT));

  const englishHoliday = auditDates(doc([seg("Meeting on Sunday, March 8, 2026 at 14:00")]), options({ language: "en" }));
  assert.equal(has(englishHoliday, "D9").length, 0);

  const fiveBusinessDays = auditDates(doc([seg("3. 2. ~ 3. 6.(5일간)")]), options({ referenceDate: "2026-03-01" }));
  assert.equal(has(fiveBusinessDays, "D10").length, 0);
  const wrongDays = auditDates(doc([seg("3. 2. ~ 3. 6.(3일간)")]), options({ referenceDate: "2026-03-01" }));
  assert.equal(has(wrongDays, "D10", "warning").length, 1);
  const wrongQuarter = auditDates(doc([seg("1분기(4~6월)")]), options());
  assert.equal(has(wrongQuarter, "D10", "warning").length, 1);
});

test("entityProfileAuditor detects P1-P5, excludes recipients, elevates old values and preserves name boundaries", () => {
  const profile: AuditProfileInput = {
    name: "김가상", englishName: "Gasang Kim", department: "기획팀",
    email: "gasang@example.com", phone: "02-555-1234",
  };
  const findings = auditEntityProfile(doc([
    seg("담당자: 이전담 / 수신: 홍길동"),
    seg("연락처: 010-9999-8888"),
    seg("기획팀", { zone: "header" }),
    seg("결재: 이결재", { table: { tableNumber: 1, row: 0, col: 0, rowSpan: 1, colSpan: 1, isApprovalBoxCandidate: true } }),
  ]), options({ profile }), false);
  assert.equal(has(findings, "P1", "warning").length, 1);
  assert.equal(has(findings, "P3", "warning").length, 1);
  assert.equal(has(findings, "P2", "warning").length, 1);
  assert.equal(has(findings, "P5", "info").length, 1);

  const wrongDept = auditEntityProfile(doc([seg("운영팀", { zone: "footer" })]), options({ profile }), false);
  assert.equal(has(wrongDept, "P4", "warning").length, 1);

  const oldValues = auditEntityProfile(doc([
    seg("담당자: 김철수"),
    seg("김철수산 자료"),
  ]), options({ oldValues: ["김철수"], replacements: { 김철수: "김가상" } }), false);
  assert.equal(has(oldValues, "P1", "critical").length, 1);
  assert.equal(has(oldValues, "P1", "critical")[0].patch?.replacementText, "김가상");
  assert.ok(!oldValues.some(item => item.matchedValue === "김철수산"));

  const inventory = extractInventory(doc([seg("담당자: 김가상 연락처: gasang@example.com")]));
  assert.ok(inventory.names.some(item => item.value === "김가상"));
  assert.ok(inventory.contacts.some(item => item.value === "gasang@example.com"));
});

test("outlierRadar applies O1 thresholds and excludes time-series years", () => {
  const texts = Array.from({ length: 41 }, () => "2026년 보고")
    .concat(Array.from({ length: 2 }, () => "2025년 검토"));
  const tableSeries = [2023, 2024, 2025, 2026, 2027, 2028].map((year, col) =>
    seg(String(year), { table: { tableNumber: 2, row: 0, col, rowSpan: 1, colSpan: 1 } }));
  const findings = auditOutliers(doc([...texts.map(text => seg(text)), ...tableSeries]), options());
  assert.equal(has(findings, "O1", "warning").length, 1);
  assert.match(has(findings, "O1")[0].message.ko, /2026년 41회/);

  const mixed = auditOutliers(doc([
    seg("발신: 기획팀 / 담당부서: 운영팀", { zone: "header" }),
    seg("담당자: 김가상 / 작성자: 이전담"),
    seg("김가상 과장 김가상 팀장"),
  ]), options());
  assert.equal(has(mixed, "O2", "warning").length, 1);
  assert.equal(has(mixed, "O3", "warning").length, 1);
  assert.equal(has(mixed, "O4", "warning").length, 1);
});

test("tableSumAuditor checks U7 totals and skips subtotal, merged, ratio and mixed-unit cuts", () => {
  const cell = (text: string, row: number, col: number, tableNumber = 1) =>
    seg(text, { table: { tableNumber, row, col, rowSpan: 1, colSpan: 1 } });
  const wrong = auditTableSums(doc([
    cell("항목", 0, 0), cell("금액", 0, 1),
    cell("A", 1, 0), cell("100", 1, 1),
    cell("B", 2, 0), cell("200", 2, 1),
    cell("합계", 3, 0), cell("350", 3, 1),
  ]), options());
  assert.equal(has(wrong, "U7", "warning").length, 1);

  const withSubtotal = auditTableSums(doc([
    cell("항목", 0, 0), cell("금액", 0, 1),
    cell("A", 1, 0), cell("100", 1, 1),
    cell("B", 2, 0), cell("200", 2, 1),
    cell("소계", 3, 0), cell("300", 3, 1),
    cell("C", 4, 0), cell("50", 4, 1),
    cell("합계", 5, 0), cell("350", 5, 1),
  ]), options());
  assert.equal(has(withSubtotal, "U7").length, 0);

  const merged = auditTableSums(doc([
    cell("항목", 0, 0), cell("금액", 0, 1),
    seg("합병", { table: { tableNumber: 1, row: 1, col: 0, rowSpan: 2, colSpan: 1 } }),
    cell("100", 1, 1),
    cell("200", 2, 1),
    cell("합계", 3, 0), cell("999", 3, 1),
  ]), options());
  assert.equal(has(merged, "U7").length, 0);

  const ratio = auditTableSums(doc([
    cell("항목", 0, 0), cell("비율(%)", 0, 1),
    cell("A", 1, 0), cell("10", 1, 1),
    cell("B", 2, 0), cell("20", 2, 1),
    cell("합계", 3, 0), cell("99", 3, 1),
  ]), options());
  assert.equal(has(ratio, "U7").length, 0);

  const mixedUnit = auditTableSums(doc([
    cell("항목", 0, 0), cell("금액", 0, 1),
    cell("A", 1, 0), cell("100원", 1, 1),
    cell("B", 2, 0), cell("2건", 2, 1),
    cell("합계", 3, 0), cell("999원", 3, 1),
  ]), options());
  assert.equal(has(mixedUnit, "U7").length, 0);
});

test("hiddenMineScanner reports H1-H16 and masks checksum-verified PII only", () => {
  const validRrn = makeValidRrn("900101123456");
  const invalidRrn = validRrn.slice(0, 12) + (validRrn[12] === "9" ? "0" : "9");
  const findings = auditHiddenMines(doc([
    seg("삭제된 옛 문구", { zone: "tracked-delete" }),
    seg("검토 요청", { zone: "comment" }),
    seg("숨은 글", { zone: "hidden-text" }),
    seg("경로 C:\\Users\\old\\report.hwpx"),
    seg(`주민등록번호 ${validRrn} 전화 02-1234-5678 카드 4111-1111-1111-1111 잘못된주민 ${invalidRrn}`),
  ], {
    metadata: {
      status: "partial-corrupt",
      creator: "김철수",
      title: "2025년 보고서",
      previewText: "김철수 2025년",
      hasPreviewImage: true,
      customProperties: [],
    },
    links: [{ kind: "url", target: "https://evil.example/login", visibleText: "https://safe.example.com", zone: "body", location: bi("링크", "Link") }],
    dynamicFields: [{ kind: "date", fieldCode: "DATE", zone: "body", location: bi("날짜 필드", "Date field") }],
    embeddedObjects: [{ internalPath: "embeddings/book1.xlsx", kind: "excel" }],
    documentHistory: { present: true, versionCount: 3, entries: ["v1", "v2", "v3"] },
  }), options({ oldValues: ["김철수"] }));
  assert.equal(has(findings, "H1", "critical").length, 1);
  assert.equal(has(findings, "H2", "warning").length, 1);
  assert.equal(has(findings, "H3", "warning").length, 1);
  assert.equal(has(findings, "H4", "critical").length, 1);
  assert.ok(has(findings, "H5", "warning")[0].message.ko.includes("미리보기 그림"));
  assert.ok(has(findings, "H6", "warning").length >= 1);
  const mismatch = has(findings, "H7", "critical");
  assert.equal(mismatch.length, 1);
  assert.equal(mismatch[0].meta?.mismatch, true);
  assert.equal(has(findings, "H12", "warning").length, 1);
  assert.equal(has(findings, "H13", "warning").length, 1);
  assert.equal(has(findings, "H14", "critical").length, 1);
  const pii = has(findings, "H15", "warning");
  assert.equal(pii.length, 2);
  assert.ok(pii.every(item => item.maskedValue === item.matchedValue && !item.matchedValue.includes(validRrn) && !item.matchedValue.includes("4111-1111-1111-1111")));
});

test("draftDebrisAuditor checks X1-X10 including BigInt amount comparison and draft cuts", () => {
  assert.equal(parseKoreanAmount("금일백오만원정"), 1_050_000n);
  assert.equal(parseKoreanAmount("일백오십만원"), 1_500_000n);
  const findings = auditDraftDebris(doc([
    seg("TBD 20XX 0000. 00. 00. 10,000원"),
    seg("금 1,500,000원(금일백오만원정)"),
    seg("초안 (안)"),
    seg("○○○"),
    seg("[붙임 3] 참조"),
  ], {
    dynamicFields: [{ kind: "content-control", fieldCode: "FIELD", guideText: "내용을 입력", isUnfilledPlaceholder: true, zone: "body", location: bi("누름틀", "Control") }],
    attachmentMentions: { referencedNumbers: [], hasUnnumberedMention: false, listedNumbers: [1, 2] },
  }), options());
  assert.ok(has(findings, "X1", "critical").length >= 3);
  assert.ok(!findings.some(item => item.matchedValue.includes("10,000")));
  assert.equal(has(findings, "X2", "critical").length, 1);
  assert.equal(has(findings, "X3", "warning").length, 1);
  assert.equal(has(findings, "X5", "manual").length, 1);
  assert.equal(has(findings, "X6", "warning").length, 1);
  assert.equal(has(findings, "X8", "critical").length, 1);
  assert.match(has(findings, "X8", "critical")[0].message.ko, /450000/);
  assert.equal(has(findings, "X10", "warning").length, 1);

  const matching = auditDraftDebris(doc([seg("1,050,000원(금일백오만원정) 1,500,000원 (일백오십만원)")]), options());
  assert.equal(has(matching, "X8").length, 0);
  assert.equal(has(auditDraftDebris(doc([seg("(안)")]), options()), "X10").length, 0);

  const manyBlanks = auditDraftDebris(doc(Array.from({ length: 12 }, () => seg("○○○"))), options());
  assert.equal(has(manyBlanks, "X3", "info").length, 1);
  assert.equal(has(manyBlanks, "X3")[0].occurrenceCount, 12);
});

test("predecessorDiffRadar detects U1-U6, cuts org-only headers and reports identical content", () => {
  const predecessor = doc([
    seg("시행일: 2026. 3. 2.", { zone: "body" }),
    seg("주식회사 가상", { zone: "header" }),
    seg("담당자: 김가상", { zone: "body" }),
    seg("100", { table: { tableNumber: 1, row: 1, col: 1, rowSpan: 1, colSpan: 1 } }),
    seg("합계", { table: { tableNumber: 1, row: 2, col: 0, rowSpan: 1, colSpan: 1 } }),
    seg("100", { table: { tableNumber: 1, row: 2, col: 1, rowSpan: 1, colSpan: 1 } }),
  ], {
    metadata: { status: "ok", customProperties: [], hasPreviewImage: false, modifiedAt: "2026-12-20T10:00:00Z" },
    media: [{ internalPath: "media/stamp.png", byteSize: 100, mimeType: "image/png", sha256: "stamp-hash", inApprovalBox: true }],
  });
  const current = doc([
    seg("시행일: 2026. 3. 2.", { zone: "body" }),
    seg("주식회사 가상", { zone: "header" }),
    seg("담당자: 김가상", { zone: "body" }),
    seg("150", { table: { tableNumber: 1, row: 1, col: 1, rowSpan: 1, colSpan: 1 } }),
    seg("합계", { table: { tableNumber: 1, row: 2, col: 0, rowSpan: 1, colSpan: 1 } }),
    seg("100", { table: { tableNumber: 1, row: 2, col: 1, rowSpan: 1, colSpan: 1 } }),
  ], {
    metadata: { status: "ok", customProperties: [], hasPreviewImage: false, modifiedAt: "2026-12-10T10:00:00Z" },
    media: [{ internalPath: "media/stamp.png", byteSize: 100, mimeType: "image/png", sha256: "stamp-hash", inApprovalBox: true }],
  });
  const diff = auditPredecessorDiff(current, predecessor, options());
  assert.equal(has(diff.findings, "U1", "warning").length, 1);
  assert.equal(has(diff.findings, "U2").length, 0);
  assert.equal(has(diff.findings, "U3", "warning").length, 1);
  assert.equal(has(diff.findings, "U4", "warning").length, 1);
  assert.equal(has(diff.findings, "U5", "warning").length, 1);
  assert.equal(has(diff.findings, "U6", "info").length, 1);
  assert.equal(diff.comparison.orderPossiblyReversed, true);

  const same = auditPredecessorDiff(predecessor, predecessor, options());
  assert.equal(same.comparison.identicalContent, true);
  assert.equal(same.findings.length, 0);
});

test("computePreSendGate closes critical only with fixed or ignored and carryOverResolutions preserves state", () => {
  const findings = runPreflightAudit(doc([seg("2026. 2. 29."), seg("2025. 3. 5.까지 제출 예정")]), options()).findings;
  const critical = findings.find(item => item.severity === "critical")!;
  const warning = findings.find(item => item.severity === "warning")!;
  const confirmedOnly = computePreSendGate(findings, { [critical.id]: "confirmed", [warning.id]: "confirmed" });
  assert.equal(confirmedOnly.unresolvedCritical, 1);
  assert.equal(confirmedOnly.ready, false);
  const fixed = computePreSendGate(findings, { [critical.id]: "fixed", [warning.id]: "confirmed" });
  assert.equal(fixed.ready, true);
  const relaxed = computePreSendGate(findings, { [critical.id]: "ignored" }, { strictWarningGate: false });
  assert.equal(relaxed.ready, true);
  assert.equal(relaxed.unreviewedWarningNotice?.en, "1 review items unconfirmed");

  const next = runPreflightAudit(doc([seg("2026. 2. 29."), seg("2025. 3. 5.까지 제출 예정")]), options()).findings;
  const carried = carryOverResolutions(findings, {
    [critical.id]: "confirmed",
    [warning.id]: "ignored",
  }, next);
  assert.equal(Object.keys(carried).length, 1);
  assert.equal(carried[next.find(item => item.ruleId === "D6")!.id], "ignored");
});

test("runPreflightAudit keeps objective rules and old values on when every optional toggle is off", () => {
  const document = doc([
    seg("2026. 2. 29. 금년(2025) TBD 금 1,500,000원(금일백오만원정) 김철수"),
    seg("삭제 원문", { zone: "tracked-delete" }),
    seg("버전 이력", { zone: "hidden-text" }),
  ], {
    links: [{ kind: "url", target: "https://evil.example", visibleText: "https://safe.example.com", zone: "body", location: bi("링크", "Link") }],
    documentHistory: { present: true, versionCount: 2, entries: ["v1", "v2"] },
  });
  const result = runPreflightAudit(document, options({
    oldValues: ["김철수"],
    rules: {
      checkProfile: false, checkPredecessor: false, checkTableSum: false, checkPastDates: false,
      checkKoreanHolidays: false, checkOutliers: false, checkHiddenMetadata: false,
      checkSensitivePii: false, checkDraftDebris: false,
    },
  }));
  for (const ruleId of ["D1", "D5", "X1", "X8", "H1", "H7", "H14"]) {
    assert.ok(result.findings.some(item => item.ruleId === ruleId), `${ruleId} must stay on`);
  }
  assert.ok(result.findings.some(item => item.ruleId === "P1" && item.severity === "critical"));
  assert.ok(result.disabledRules.includes("D6"));
  assert.ok(result.disabledRules.includes("H2"));
  assert.equal(result.disabledRules.includes("D1"), false);
  assert.equal(result.holidayNotice, undefined);
});

test("runPreflightAudit and all exports emit zero Hangul in English and respect maskContent", async () => {
  const englishDoc = doc([
    seg("Effective date: 2026-12-27. Meeting on March 8, 2026 at 14:00."),
    seg("Prepared by: Old Name", { zone: "header" }),
    seg("Contact: old@example.com"),
    seg("TBD 20XX"),
  ], {
    fileName: "quarterly-report.docx",
    metadata: { status: "ok", creator: "Old Name", customProperties: [], hasPreviewImage: false },
  });
  const result = runPreflightAudit(englishDoc, options({
    language: "en",
    oldValues: ["Old Name"],
    profile: { name: "New Name", email: "new@example.com" },
  }));
  const englishSurface = JSON.stringify(result.findings.map(item => ({
    title: item.title.en, message: item.message.en, recommendation: item.recommendation.en,
    location: item.location.en, snippet: item.snippet, matchedValue: item.matchedValue,
  }))) + JSON.stringify(result.holidayNotice?.en) + JSON.stringify(result.disabledRules);
  assert.equal(HANGUL_RE.test(englishSurface), false);

  const resolutions: Record<string, FindingResolution> = {};
  const xlsx = await buildPreflightReportXlsx(result, resolutions, { language: "en", maskContent: true });
  assert.ok(xlsx instanceof Uint8Array && xlsx.length > 100 && xlsx[0] === 0x50 && xlsx[1] === 0x4b);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(xlsx);
  const xlsxCells: string[] = [];
  for (const sheet of workbook.worksheets) {
    xlsxCells.push(sheet.name);
    sheet.eachRow(row => {
      for (const value of row.values ?? []) xlsxCells.push(String(value ?? ""));
    });
  }
  const xlsxSurface = xlsxCells.join("\n");
  assert.equal(xlsxSurface.includes("TBD 20XX"), false);
  assert.equal(xlsxSurface.includes("Prepared by: Old Name"), false);
  assert.equal(HANGUL_RE.test(xlsxSurface), false);

  const checklist = buildPreflightChecklistText(result, resolutions, { language: "en", maskContent: true });
  assert.equal(HANGUL_RE.test(checklist), false);
  assert.equal(checklist.includes("TBD 20XX"), false);
  assert.match(checklist, /\[Masked\]/);

  const ics = buildPreflightReminderIcs({
    language: "en",
    toolName: "Pre-Send Document Check",
    canonicalUrl: "https://worklazy.example/tools/pre-send-check?preset=v1",
    frequency: "quarterly",
    startDate: "2026-12-27",
    time: "09:30",
    now: new Date("2026-12-27T00:00:00Z"),
  });
  assert.match(ics, /DTSTART:20261227T093000\r\n/);
  assert.match(ics, /RRULE:FREQ=MONTHLY;INTERVAL=3\r\n/);
  assert.ok(ics.includes("https://worklazy.example/tools/pre-send-check"));
  assert.equal(ics.includes("?preset"), false);
  assert.equal(HANGUL_RE.test(ics), false);
});

test("review regression 1: FX2 weekday patch preserves the original token shape without adding parentheses", () => {
  const shortKo = seg("2026. 12. 27.(토)");
  const d2 = auditDates(doc([shortKo]), options()).find(item => item.ruleId === "D2")!;
  assert.equal(d2.patch?.action, "FX2");
  assert.equal(shortKo.text.slice(d2.patch!.start!, d2.patch!.end!), "토");
  assert.equal(d2.patch?.replacementText, "일");
  assert.equal(shortKo.text.slice(0, d2.patch!.start!) + d2.patch!.replacementText + shortKo.text.slice(d2.patch!.end!), "2026. 12. 27.(일)");

  const fullKo = seg("2026. 12. 27.(토요일)");
  const fullFinding = auditDates(doc([fullKo]), options()).find(item => item.ruleId === "D2")!;
  assert.equal(fullFinding.patch?.originalText, "토요일");
  assert.equal(fullFinding.patch?.replacementText, "일요일");
  assert.equal(fullKo.text.slice(0, fullFinding.patch!.start!) + fullFinding.patch!.replacementText + fullKo.text.slice(fullFinding.patch!.end!), "2026. 12. 27.(일요일)");

  const shortEn = seg("Mon, Dec 27, 2026");
  const shortEnFinding = auditDates(doc([shortEn]), options({ language: "en" })).find(item => item.ruleId === "D2")!;
  assert.equal(shortEnFinding.patch?.originalText, "Mon");
  assert.equal(shortEnFinding.patch?.replacementText, "Sun");
  const fullEn = seg("Monday, Dec 27, 2026");
  const fullEnFinding = auditDates(doc([fullEn]), options({ language: "en" })).find(item => item.ruleId === "D2")!;
  assert.equal(fullEnFinding.patch?.originalText, "Monday");
  assert.equal(fullEnFinding.patch?.replacementText, "Sunday");
});

test("review regression 2: D9 follows checkKoreanHolidays only and never emits a holiday notice warning without a schedule", () => {
  const weekendSchedule = doc([seg("회의 일시: 2026. 3. 8.(일) 14:00")]);
  const withHoliday = runPreflightAudit(weekendSchedule, options({ rules: { checkPastDates: false, checkKoreanHolidays: true } }));
  assert.equal(has(withHoliday.findings, "D9", "warning").length, 1);
  assert.ok(withHoliday.holidayNotice?.en.includes(HOLIDAY_CHECKED_AT));

  const withoutHoliday = runPreflightAudit(weekendSchedule, options({ rules: { checkKoreanHolidays: false } }));
  assert.equal(has(withoutHoliday.findings, "D9").length, 0);
  assert.equal(withoutHoliday.holidayNotice, undefined);

  const ordinary = runPreflightAudit(doc([seg("2026. 3. 2. 업무 보고")]),
    options({ rules: { checkPastDates: false, checkKoreanHolidays: true } }));
  assert.equal(has(ordinary.findings, "D9").length, 0);

  const englishD2 = auditDates(doc([seg("2026. 12. 27.(토)")]), options({ language: "en" }))
    .find(item => item.ruleId === "D2")!;
  assert.ok(englishD2.message.ko.length > 0 && englishD2.message.en.length > 0);
  const predecessor = doc([seg("본문 A")]);
  const comparison = auditPredecessorDiff(doc([seg("본문 B")]), predecessor, options({ language: "en" })).comparison;
  assert.ok(comparison.summaryText.ko.length > 0 && comparison.summaryText.en.length > 0);
});

test("review regression 3: X2 stays on as an objective error when checkDraftDebris is off", () => {
  const document = doc([seg("TBD")], {
    dynamicFields: [{ kind: "content-control", fieldCode: "FIELD", guideText: "입력", isUnfilledPlaceholder: true, zone: "body", location: bi("누름틀", "Control") }],
  });
  const result = runPreflightAudit(document, options({ rules: { checkDraftDebris: false } }));
  assert.equal(has(result.findings, "X2", "critical").length, 1);
  assert.equal(has(result.findings, "X1", "critical").length, 1);
  assert.ok(result.disabledRules.includes("X3"));
  assert.equal(result.disabledRules.includes("X2"), false);
});

test("review regression 4: O1 requires an actual minority year and records it in matchedValue", () => {
  const singleYear = auditOutliers(doc(Array.from({ length: 6 }, () => seg("2026년 보고"))), options());
  assert.equal(has(singleYear, "O1").length, 0);
  const minority = auditOutliers(doc([
    ...Array.from({ length: 41 }, () => seg("2026년 보고")),
    ...Array.from({ length: 2 }, () => seg("2025년 검토")),
  ]), options());
  const o1 = has(minority, "O1", "warning");
  assert.equal(o1.length, 1);
  assert.equal(o1[0].matchedValue, "2025");
});

test("review regression 5: U4 compares numeric total cells and skips tables whose total value changed", () => {
  const tableCell = (text: string, row: number, col: number) =>
    seg(text, { table: { tableNumber: 1, row, col, rowSpan: 1, colSpan: 1 } });
  const build = (dataValue: string, totalValue: string) => doc([
    tableCell("항목", 0, 0), tableCell("금액", 0, 1),
    tableCell("A", 1, 0), tableCell(dataValue, 1, 1),
    tableCell("합계", 2, 0), tableCell(totalValue, 2, 1),
  ]);
  const predecessor = build("100", "100");
  assert.equal(has(auditPredecessorDiff(build("150", "150"), predecessor, options()).findings, "U4").length, 0);
  assert.equal(has(auditPredecessorDiff(build("150", "100"), predecessor, options()).findings, "U4", "warning").length, 1);
});

test("profile auditor skips P1 responsible mismatch without a profile and excludes department labels from person names", () => {
  const noProfileDoc = doc([seg("담당자: 김민수")], {
    metadata: { status: "ok", creator: "김민수", customProperties: [], hasPreviewImage: false },
  });
  assert.equal(has(auditEntityProfile(noProfileDoc, options(), false), "P1").length, 0);

  const departmentDoc = doc([seg("담당 부서: 기획팀")]);
  assert.equal(has(auditEntityProfile(departmentDoc, options(), false), "P1").length, 0);
  assert.equal(has(auditEntityProfile(departmentDoc, options({ profile: { name: "김민수" } }), false), "P1").length, 0);
  for (const word of ["부서", "담당", "연락", "문의", "전화", "팩스", "소속", "직급", "직위", "성명", "이름", "기관"]) {
    assert.equal(isPlausiblePersonName(word), false, `${word} must not be a person name`);
  }
});

test("draft debris X2 flags only unfilled CLICK_HERE controls and ignores filled ones", () => {
  const location = bi("누름틀", "Control");
  const filled = auditDraftDebris(doc([], {
    dynamicFields: [{
      kind: "click-here", fieldCode: "CLICK_HERE", guideText: "부서명을 입력하세요",
      currentValue: "기획팀", isUnfilledPlaceholder: false, zone: "body", location,
    }],
  }), options());
  assert.equal(has(filled, "X2").length, 0);
  const empty = auditDraftDebris(doc([], {
    dynamicFields: [{
      kind: "click-here", fieldCode: "CLICK_HERE", guideText: "부서명을 입력하세요",
      isUnfilledPlaceholder: true, zone: "body", location,
    }],
  }), options());
  assert.equal(has(empty, "X2", "critical").length, 1);
});

test("profile auditor does not flag a department label after a responsible slot as a person mismatch", () => {
  const findings = auditEntityProfile(doc([seg("담당자: 이영희 / 담당 부서: 기획팀")]), options({
    profile: { name: "이영희", department: "기획팀" },
  }), false);
  assert.equal(has(findings, "P1").length, 0);
  for (const organization of ["기획팀", "홍보과", "인사부"]) {
    assert.equal(isPlausiblePersonName(organization), false, `${organization} must not be a person name`);
  }
});

test("profile auditor detects names ending in org syllables and titles after 담당 while excluding department labels", () => {
  const withProfile = options({ profile: { name: "이영희" } });
  const cases: Array<[string, string]> = [
    ["담당자: 박정국 주무관", "박정국"],
    ["담당자: 김병국", "김병국"],
    ["담당자: 이영실", "이영실"],
    ["담당자: 박영실", "박영실"],
    ["담당자: 전정국", "전정국"],
    ["담당 과장 강민재", "강민재"],
    ["담당 팀장: 강민재", "강민재"],
    ["담당팀장 강민재", "강민재"],
    ["담당 실장 강민재", "강민재"],
    ["담당 국장: 강민재", "강민재"],
  ];
  for (const [text, expected] of cases) {
    const findings = has(auditEntityProfile(doc([seg(text)]), withProfile, false), "P1");
    assert.ok(
      findings.some((finding) => finding.matchedValue === expected),
      `${text} must report ${expected}: ${JSON.stringify(findings.map((finding) => finding.matchedValue))}`,
    );
  }
  assert.equal(has(auditEntityProfile(doc([seg("담당 부서: 기획팀")]), withProfile, false), "P1").length, 0);
  for (const department of [
    "인사부", "총무부", "기획부", "재무부", "영업부", "개발부", "관리부",
    "홍보과", "총무과", "인사과", "기획과", "재무과", "행정과", "민원과",
    "기획실", "비서실", "홍보실", "감사실", "운영실",
    "재무국", "기획국", "행정국", "사무국",
    "총무처", "기획처", "인사처", "사무처",
  ]) {
    assert.equal(isPlausiblePersonName(department), false, `${department} must not be a person name`);
  }
});

test("profile auditor extracts only person names from job titles and label-title-name slots", () => {
  const withProfile = options({ profile: { name: "이영희" } });
  assert.equal(isPlausiblePersonName("국장"), false);
  assert.equal(isPlausiblePersonName("주무관"), false);

  const titleBefore = doc([seg("담당 국장: 강민재")]);
  const titleBeforeFindings = has(auditEntityProfile(titleBefore, withProfile, false), "P1");
  assert.deepEqual(titleBeforeFindings.map(item => item.matchedValue), ["강민재"]);
  assert.deepEqual(extractInventory(titleBefore).names.map(item => item.value), ["강민재"]);

  const titleAfter = doc([seg("담당자: 박정국 주무관")]);
  const titleAfterFindings = has(auditEntityProfile(titleAfter, withProfile, false), "P1");
  assert.deepEqual(titleAfterFindings.map(item => item.matchedValue), ["박정국"]);
  assert.deepEqual(extractInventory(titleAfter).names.map(item => item.value), ["박정국"]);
});

test("hiddenMineScanner H7 accepts same-host root URL shortening and keeps host or path mismatches", () => {
  const findingsFor = (visible: string, target: string) => auditHiddenMines(doc([], {
    links: [{ kind: "url", target, visibleText: visible, zone: "body", location: bi("링크", "Link") }],
  }), options());
  assert.equal(has(findingsFor("https://apply.lh.or.kr)", "https://apply.lh.or.kr/lhapply/main.do"), "H7", "critical").length, 0);
  assert.equal(has(findingsFor("https://apply.lh.or.kr>", "https://apply.lh.or.kr/lhapply/main.do"), "H7", "critical").length, 0);
  const otherHost = has(findingsFor("https://apply.lh.or.kr)", "https://other.or.kr/lhapply/main.do"), "H7", "critical");
  assert.equal(otherHost.length, 1);
  assert.equal(otherHost[0].meta?.mismatch, true);
  const otherPath = has(findingsFor("https://apply.lh.or.kr/2026", "https://apply.lh.or.kr/2025"), "H7", "critical");
  assert.equal(otherPath.length, 1);
  assert.equal(otherPath[0].meta?.mismatch, true);
});

test("hiddenMineScanner H7 normalizes trailing brackets, punctuation and particles without hiding mismatches", () => {
  const findingsFor = (visible: string, target: string) => auditHiddenMines(doc([], {
    links: [{ kind: "url", target, visibleText: visible, zone: "body", location: bi("링크", "Link") }],
  }), options());
  for (const visible of [
    "https://apply.lh.or.kr)",
    "https://apply.lh.or.kr]",
    "https://apply.lh.or.kr}",
    "https://apply.lh.or.kr.",
    "https://apply.lh.or.kr,",
    "https://apply.lh.or.kr;",
    "https://apply.lh.or.kr:",
    "https://apply.lh.or.kr에서",
    "https://apply.lh.or.kr으로",
    "https://apply.lh.or.kr로",
    "https://apply.lh.or.kr에",
    "https://apply.lh.or.kr의",
    "https://apply.lh.or.kr은",
    "https://apply.lh.or.kr는",
    "https://apply.lh.or.kr이",
    "https://apply.lh.or.kr가",
    "https://apply.lh.or.kr을",
    "https://apply.lh.or.kr를",
    "https://apply.lh.or.kr와",
    "https://apply.lh.or.kr과",
    "https://apply.lh.or.kr도",
    "https://apply.lh.or.kr만",
  ]) {
    const findings = findingsFor(visible, "https://apply.lh.or.kr");
    assert.equal(has(findings, "H7", "critical").length, 0, `${visible} must match the same site`);
  }
  assert.equal(has(findingsFor("https://en.wikipedia.org/wiki/Foo_(bar)", "https://en.wikipedia.org/wiki/Foo_(bar)"), "H7", "critical").length, 0);
  assert.equal(has(findingsFor("https://en.wikipedia.org/wiki/Foo_(bar))", "https://en.wikipedia.org/wiki/Foo_(bar)"), "H7", "critical").length, 0);
  const mismatch = has(findingsFor("https://safe.example.com", "https://other.example.com"), "H7", "critical");
  assert.equal(mismatch.length, 1);
  assert.equal(mismatch[0].meta?.mismatch, true);
});

test("profile auditor excludes department compounds and compound titles while keeping real names", () => {
  const withOtherProfile = options({ profile: { name: "이영희" } });
  for (const [text, expected] of [
    ["담당: 기획감사실 박정국", "박정국"],
    ["담당: 정기감사팀 박정국", "박정국"],
    ["담당: 전산프로그램팀 박정국", "박정국"],
    ["담당 국장님: 강민재", "강민재"],
    ["담당자: 사무국장 강민재", "강민재"],
    ["담당자: 부국장 강민재", "강민재"],
    ["담당자: 주무관님 강민재", "강민재"],
    ["담당자: 책임연구원 강민재", "강민재"],
    ["담당자: 선임연구원 강민재", "강민재"],
    ["담당자: 수석연구원 강민재", "강민재"],
    ["담당자: 전임연구원 강민재", "강민재"],
  ] as const) {
    const input = doc([seg(text)]);
    assert.deepEqual(
      has(auditEntityProfile(input, withOtherProfile, false), "P1").map(item => item.matchedValue),
      [expected],
      text,
    );
    assert.deepEqual(extractInventory(input).names.map(item => item.value), [expected], text);
  }
  for (const text of ["담당: 기획감사실 박정국", "담당: 정기감사팀 박정국", "담당: 전산프로그램팀 박정국"]) {
    assert.equal(
      has(auditEntityProfile(doc([seg(text)]), options({ profile: { name: "박정국" } }), false), "P1").length,
      0,
      text,
    );
  }
});

test("profile auditor extracts names before suffix and particle chains while still excluding department compounds", () => {
  const withOtherProfile = options({ profile: { name: "이영희" } });
  for (const text of [
    "문의: 박정국님께 연락 바랍니다",
    "문의: 박정국씨에게 연락 바랍니다",
    "문의: 박정국과장에게 연락 바랍니다",
    "문의: 박정국대리에게 연락 바랍니다",
  ]) {
    const input = doc([seg(text)]);
    assert.deepEqual(
      has(auditEntityProfile(input, withOtherProfile, false), "P1").map(item => item.matchedValue),
      ["박정국"],
      text,
    );
    assert.deepEqual(extractInventory(input).names.map(item => item.value), ["박정국"], text);
  }
  for (const text of ["담당: 기획감사실 박정국", "담당: 정기감사팀 박정국", "담당: 전산프로그램팀 박정국"]) {
    assert.equal(
      has(auditEntityProfile(doc([seg(text)]), options({ profile: { name: "박정국" } }), false), "P1").length,
      0,
      text,
    );
  }
});

test("hiddenMineScanner H7 rejects non-web shortcut targets such as mailto", () => {
  const findings = auditHiddenMines(doc([], {
    links: [{
      kind: "url",
      target: "mailto:old@apply.lh.or.kr",
      visibleText: "https://apply.lh.or.kr",
      zone: "body",
      location: bi("링크", "Link"),
    }],
  }), options());
  const mismatch = has(findings, "H7", "critical");
  assert.equal(mismatch.length, 1);
  assert.equal(mismatch[0].meta?.mismatch, true);
});
