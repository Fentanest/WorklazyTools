import type {
  FindingResolution,
  FindingSeverity,
  PreflightDocument,
  PreflightFinding,
  PreflightOptions,
  PreflightResult,
  PreSendGateResult,
  PreflightRuleToggles,
} from "../types.ts";
import { bi, makeCarryOverKey, resolutionClosed, ruleTogglesFor } from "./koreanTextUtils.ts";
import { auditDates, buildHolidayNotice } from "./dateAuditor.ts";
import { auditEntityProfile, extractInventory } from "./entityProfileAuditor.ts";
import { auditOutliers } from "./outlierRadar.ts";
import { auditHiddenMines } from "./hiddenMineScanner.ts";
import { auditDraftDebris } from "./draftDebrisAuditor.ts";
import { auditTableSums } from "./tableSumAuditor.ts";
import { auditPredecessorDiff } from "./predecessorDiffRadar.ts";
import { seoulToday } from "../../work-calculator/workDate.ts";

const OPTIONAL_RULE_IDS: Record<keyof PreflightRuleToggles, readonly string[]> = {
  checkProfile: ["P1", "P2", "P3", "P4", "P5"],
  checkPredecessor: ["U1", "U2", "U3", "U4", "U5", "U6"],
  checkTableSum: ["U7"],
  checkPastDates: ["D6", "D7", "D8", "D9", "D10", "D11", "D12", "D13"],
  checkKoreanHolidays: ["D9"],
  checkOutliers: ["O1", "O2", "O3", "O4", "O5"],
  checkHiddenMetadata: ["H2", "H3", "H4", "H5", "H6", "H8", "H9", "H10", "H11", "H12", "H13", "H15", "H16"],
  checkSensitivePii: ["H15"],
  checkDraftDebris: ["X3", "X4", "X5", "X6", "X7", "X9", "X10"],
};

const SEVERITY_ORDER: Record<FindingSeverity, number> = {
  critical: 0,
  warning: 1,
  info: 2,
  manual: 3,
};

export function computePreSendGate(
  findings: readonly PreflightFinding[],
  resolutions: Readonly<Record<string, FindingResolution>>,
  options?: { strictWarningGate?: boolean },
): PreSendGateResult {
  const strictWarningGate = options?.strictWarningGate ?? true;
  let totalCritical = 0;
  let unresolvedCritical = 0;
  let totalWarning = 0;
  let unresolvedWarning = 0;
  let totalInfo = 0;
  let totalManual = 0;
  let fixedCount = 0;
  let confirmedCount = 0;
  let ignoredCount = 0;

  for (const finding of findings) {
    const resolution = resolutions[finding.id] ?? "unresolved";
    if (resolution === "fixed") fixedCount += 1;
    else if (resolution === "confirmed") confirmedCount += 1;
    else if (resolution === "ignored") ignoredCount += 1;
    if (finding.severity === "critical") {
      totalCritical += 1;
      if (!resolutionClosed("critical", resolution)) unresolvedCritical += 1;
    } else if (finding.severity === "warning") {
      totalWarning += 1;
      if (!resolutionClosed("warning", resolution)) unresolvedWarning += 1;
    } else if (finding.severity === "info") totalInfo += 1;
    else totalManual += 1;
  }

  const ready = strictWarningGate
    ? unresolvedCritical === 0 && unresolvedWarning === 0
    : unresolvedCritical === 0;
  const unreviewedWarningNotice = !strictWarningGate && unresolvedWarning > 0
    ? bi(`확인 필요 ${unresolvedWarning}건 미확인`, `${unresolvedWarning} review items unconfirmed`)
    : undefined;

  return {
    ready,
    strictWarningGate,
    totalCritical,
    unresolvedCritical,
    totalWarning,
    unresolvedWarning,
    totalInfo,
    totalManual,
    fixedCount,
    confirmedCount,
    ignoredCount,
    unreviewedWarningNotice,
  };
}

export function carryOverResolutions(
  previousFindings: readonly PreflightFinding[],
  previousResolutions: Readonly<Record<string, FindingResolution>>,
  nextFindings: readonly PreflightFinding[],
): Record<string, FindingResolution> {
  const previousByKey = new Map<string, FindingResolution>();
  for (const finding of previousFindings) {
    const resolution = previousResolutions[finding.id];
    if (resolution !== "confirmed" && resolution !== "ignored") continue;
    previousByKey.set(finding.carryOverKey, resolution);
  }
  const carried: Record<string, FindingResolution> = {};
  for (const finding of nextFindings) {
    const resolution = previousByKey.get(finding.carryOverKey);
    if (!resolution) continue;
    if (finding.severity === "critical" && resolution === "confirmed") continue;
    carried[finding.id] = resolution;
  }
  return carried;
}

function disabledRuleList(options: PreflightOptions): string[] {
  const toggles = ruleTogglesFor(options);
  const disabled = new Set<string>(toggles.disabled);
  for (const key of toggles.disabled) {
    for (const ruleId of OPTIONAL_RULE_IDS[key as keyof PreflightRuleToggles]) disabled.add(ruleId);
  }
  disabled.delete("H7");
  for (const mandatory of ["D1", "D2", "D3", "D4", "D5", "X1", "X2", "X8", "H1", "H14"]) disabled.delete(mandatory);
  return [...disabled].sort();
}

function deduplicate(findings: PreflightFinding[]): PreflightFinding[] {
  const seen = new Set<string>();
  return findings.filter(finding => {
    const signature = [
      finding.ruleId,
      finding.matchedValue,
      finding.location.ko,
      finding.location.en,
      finding.message.ko,
      finding.patch?.start ?? "",
      finding.patch?.end ?? "",
    ].join("|");
    if (seen.has(signature)) return false;
    seen.add(signature);
    return true;
  });
}

export function runPreflightAudit(
  document: PreflightDocument,
  options: PreflightOptions,
  predecessorDocument?: PreflightDocument,
): PreflightResult {
  const referenceDate = options.referenceDate ?? seoulToday();
  const effectiveOptions: PreflightOptions = { ...options, referenceDate };
  const disabledRules = disabledRuleList(effectiveOptions);
  const findings: PreflightFinding[] = [
    ...auditDates(document, effectiveOptions),
    ...auditEntityProfile(document, effectiveOptions, Boolean(predecessorDocument)),
    ...auditOutliers(document, effectiveOptions),
    ...auditTableSums(document, effectiveOptions),
    ...auditHiddenMines(document, effectiveOptions),
    ...auditDraftDebris(document, effectiveOptions),
  ];
  let comparison;
  if (predecessorDocument) {
    const diff = auditPredecessorDiff(document, predecessorDocument, effectiveOptions);
    findings.push(...diff.findings);
    comparison = diff.comparison;
  }
  const ordered = deduplicate(findings)
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
    .map((finding, index) => ({
      ...finding,
      id: `${finding.ruleId}-${index + 1}`,
      carryOverKey: finding.carryOverKey || makeCarryOverKey(finding.ruleId, finding.matchedValue, finding.zone),
    }));

  const holidayEnabled = !ruleTogglesFor(effectiveOptions).isDisabled("checkKoreanHolidays") &&
    !ruleTogglesFor(effectiveOptions).isDisabled("checkPastDates");

  return {
    document,
    predecessorDocument,
    referenceDate,
    auditedAt: new Date().toISOString(),
    holidayNotice: holidayEnabled ? buildHolidayNotice(effectiveOptions.language) : undefined,
    findings: ordered,
    inventory: extractInventory(document),
    comparison,
    gate: computePreSendGate(ordered, {}, { strictWarningGate: effectiveOptions.strictWarningGate }),
    disabledRules,
  };
}
