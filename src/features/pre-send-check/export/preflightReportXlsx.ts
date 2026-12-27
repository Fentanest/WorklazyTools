import { writeXlsxReport } from "../../../utils/xlsxReport.ts";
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

function safeCell(text: string, matchedValue: string, language: PreflightLanguage): string {
  const marker = language === "en" ? "[Masked]" : "[가려짐]";
  if (!matchedValue) return marker;
  return text.split(matchedValue).join(marker);
}

export async function buildPreflightReportXlsx(
  result: PreflightResult,
  resolutions: Readonly<Record<string, FindingResolution>>,
  options: { language: PreflightLanguage; maskContent?: boolean },
): Promise<Uint8Array> {
  const { language, maskContent = false } = options;
  const summaryName = language === "en" ? "Summary" : "요약";
  const detailName = language === "en" ? "Details" : "상세";
  const summaryRows: Array<[string, string | number]> = language === "en"
    ? [
        ["File name", result.document.fileName],
        ["Audited at", result.auditedAt],
        ["Reference date", result.referenceDate],
        ["Critical", result.gate.totalCritical],
        ["Warning", result.gate.totalWarning],
        ["Info", result.gate.totalInfo],
        ["Manual", result.gate.totalManual],
        ["Unresolved critical", result.gate.unresolvedCritical],
        ["Unresolved warning", result.gate.unresolvedWarning],
        ["Ready to send", result.gate.ready ? "Yes" : "No"],
        ["Strict warning gate", result.gate.strictWarningGate ? "On" : "Off"],
      ]
    : [
        ["파일명", result.document.fileName],
        ["점검 시각", result.auditedAt],
        ["기준일", result.referenceDate],
        ["수정 필수", result.gate.totalCritical],
        ["확인 필요", result.gate.totalWarning],
        ["참고", result.gate.totalInfo],
        ["수동 확인", result.gate.totalManual],
        ["미해결 수정 필수", result.gate.unresolvedCritical],
        ["미해결 확인 필요", result.gate.unresolvedWarning],
        ["완료 상태", result.gate.ready ? "발송 가능" : "발송 불가"],
        ["엄격 경고 게이트", result.gate.strictWarningGate ? "켜짐" : "꺼짐"],
      ];
  if (result.holidayNotice) summaryRows.push([language === "en" ? "Holiday data" : "공휴일 자료", pickLocalized(result.holidayNotice, language)]);
  if (result.gate.unreviewedWarningNotice) {
    summaryRows.push([language === "en" ? "Review notice" : "확인 안내", pickLocalized(result.gate.unreviewedWarningNotice, language)]);
  }

  const detailRows = result.findings.map(finding => {
    const status = statusText(resolutions[finding.id] ?? "unresolved", language);
    const marker = language === "en" ? "[Masked]" : "[가려짐]";
    const content = maskContent
      ? (finding.maskedValue ?? marker)
      : `${pickLocalized(finding.message, language)}${finding.matchedValue ? ` (${finding.matchedValue})` : ""}`;
    const recommendation = maskContent
      ? safeCell(pickLocalized(finding.recommendation, language), finding.matchedValue, language)
      : pickLocalized(finding.recommendation, language);
    return [
      severityText(finding.severity, language),
      finding.ruleId,
      pickLocalized(finding.location, language),
      content,
      recommendation,
      status,
    ];
  });

  const buffer = await writeXlsxReport({
    creator: "Worklazy Tools",
    sheets: [
      {
        name: summaryName,
        headers: language === "en" ? ["Item", "Value"] : ["항목", "값"],
        rows: summaryRows,
      },
      {
        name: detailName,
        headers: language === "en"
          ? ["Severity", "Rule", "Location", "Finding", "Recommendation", "Status"]
          : ["등급", "규칙", "위치", "발견 내용", "권고", "처리 상태"],
        rows: detailRows,
      },
    ],
  });
  return new Uint8Array(buffer);
}
