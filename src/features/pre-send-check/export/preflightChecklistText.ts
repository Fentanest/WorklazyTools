import { pickLocalized } from "../types.ts";
import type {
  FindingResolution,
  FindingSeverity,
  PreflightLanguage,
  PreflightResult,
} from "../types.ts";

function severityText(severity: FindingSeverity, language: PreflightLanguage): string {
  const table: Record<FindingSeverity, [string, string]> = {
    critical: ["수정 필수", "Critical"],
    warning: ["확인 필요", "Warning"],
    info: ["참고", "Info"],
    manual: ["수동 확인", "Manual"],
  };
  return language === "en" ? table[severity][1] : table[severity][0];
}

function statusText(resolution: FindingResolution, language: PreflightLanguage): string {
  const table: Record<FindingResolution, [string, string]> = {
    unresolved: ["미처리", "Unresolved"],
    fixed: ["고침", "Fixed"],
    confirmed: ["확인 완료", "Confirmed"],
    ignored: ["의도된 인용", "Ignored"],
  };
  return language === "en" ? table[resolution][1] : table[resolution][0];
}

export function buildPreflightChecklistText(
  result: PreflightResult,
  resolutions: Readonly<Record<string, FindingResolution>>,
  options: { language: PreflightLanguage; maskContent?: boolean },
): string {
  const { language, maskContent = false } = options;
  const gate = result.gate;
  const lines: string[] = language === "en"
    ? [
        `Pre-send check: ${result.document.fileName}`,
        `Status: ${gate.ready ? "Ready to send" : "Not ready"} · Critical ${gate.unresolvedCritical}/${gate.totalCritical} · Review ${gate.unresolvedWarning}/${gate.totalWarning}`,
      ]
    : [
        `발송 전 점검: ${result.document.fileName}`,
        `완료 상태: ${gate.ready ? "발송 가능" : "발송 불가"} · 수정 필수 ${gate.unresolvedCritical}/${gate.totalCritical} · 확인 필요 ${gate.unresolvedWarning}/${gate.totalWarning}`,
      ];
  if (gate.unreviewedWarningNotice) lines.push(pickLocalized(gate.unreviewedWarningNotice, language));
  if (result.holidayNotice) lines.push(pickLocalized(result.holidayNotice, language));
  if (result.comparison) lines.push(pickLocalized(result.comparison.summaryText, language));
  const marker = language === "en" ? "[Masked]" : "[가려짐]";

  for (const finding of result.findings) {
    const status = statusText(resolutions[finding.id] ?? "unresolved", language);
    const body = maskContent
      ? (finding.maskedValue ?? marker)
      : pickLocalized(finding.message, language);
    lines.push(`- [${severityText(finding.severity, language)}] ${finding.ruleId} · ${pickLocalized(finding.location, language)}: ${body} (${status})`);
  }
  return lines.join("\n");
}
