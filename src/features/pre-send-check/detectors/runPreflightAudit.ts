import type {
  FindingResolution,
  PreflightDocument,
  PreflightFinding,
  PreflightOptions,
  PreflightResult,
  PreSendGateResult,
} from "../types.ts";

export function computePreSendGate(
  _findings: readonly PreflightFinding[],
  _resolutions: Readonly<Record<string, FindingResolution>>,
  _options?: { strictWarningGate?: boolean },
): PreSendGateResult {
  throw new Error("computePreSendGate not implemented");
}

export function carryOverResolutions(
  _previousFindings: readonly PreflightFinding[],
  _previousResolutions: Readonly<Record<string, FindingResolution>>,
  _nextFindings: readonly PreflightFinding[],
): Record<string, FindingResolution> {
  throw new Error("carryOverResolutions not implemented");
}

export function runPreflightAudit(
  _document: PreflightDocument,
  _options: PreflightOptions,
  _predecessorDocument?: PreflightDocument,
): PreflightResult {
  throw new Error("runPreflightAudit not implemented");
}
