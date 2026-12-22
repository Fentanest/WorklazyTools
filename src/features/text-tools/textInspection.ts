export interface InspectionRule {
  id: string;
  labelKo: string;
  labelEn: string;
  pattern: RegExp;
  replacement: string;
}

export interface Finding {
  id: string;
  ruleId: string;
  label: string;
  before: string;
  after: string;
  count: number;
}

/**
 * High-confidence business-copy checks only. Deliberately no stem × noun
 * Cartesian-product rules: those produced false positives such as "할리 데이비슨 → 할 리".
 */
export const INSPECTION_RULES: readonly InspectionRule[] = [
  { id: "typo-several-days", labelKo: "‘며칠’의 표기를 확인하세요.", labelEn: "Check the standard Korean spelling ‘며칠’.", pattern: /몇일/g, replacement: "며칠" },
  { id: "typo-role", labelKo: "명사 ‘역할’의 표기를 확인하세요.", labelEn: "Check the standard Korean spelling ‘역할’.", pattern: /역활/g, replacement: "역할" },
  { id: "typo-rate", labelKo: "명사 ‘비율’의 표기를 확인하세요.", labelEn: "Check the standard Korean spelling ‘비율’.", pattern: /비률/g, replacement: "비율" },
  { id: "typo-soon", labelKo: "‘금세’의 표기를 확인하세요.", labelEn: "Check the standard Korean spelling ‘금세’.", pattern: /금새/g, replacement: "금세" },
  { id: "typo-what-to-do", labelKo: "‘어떡해’의 표기를 확인하세요.", labelEn: "Check the standard Korean spelling ‘어떡해’.", pattern: /어떻해/g, replacement: "어떡해" },
  { id: "typo-payment", labelKo: "결제 관련 문맥에서는 ‘결제’를 씁니다.", labelEn: "Use ‘결제’ (payment) in payment contexts.", pattern: /결재(?=\s*(?:금액|수단|카드|내역|완료|취소))/g, replacement: "결제" },
  { id: "spacing-can", labelKo: "의존 명사 ‘수’는 앞말과 띄어 씁니다.", labelEn: "The Korean bound noun ‘수’ is spaced from the preceding word.", pattern: /할수(?=$|[\s,.!?])/g, replacement: "할 수" },
  { id: "spacing-thing", labelKo: "‘것’은 앞말과 띄어 쓰는 형태인지 확인하세요.", labelEn: "Check whether the Korean bound noun ‘것’ should be spaced.", pattern: /할것(?=$|[\s,.!?])/g, replacement: "할 것" },
  { id: "spacing-because", labelKo: "‘때문’은 앞말과 띄어 씁니다.", labelEn: "The Korean noun ‘때문’ is spaced from the preceding word.", pattern: /하기때문/g, replacement: "하기 때문" },
  { id: "spacing-several", labelKo: "횟수를 나타내는 ‘몇 번’은 띄어 씁니다.", labelEn: "Korean ‘몇 번’ is written with a space.", pattern: /몇번/g, replacement: "몇 번" },
  { id: "spacing-for", labelKo: "기간을 나타내는 ‘동안’은 앞말과 띄어 씁니다.", labelEn: "Korean ‘동안’ is spaced from the preceding word.", pattern: /(일|주|개월|년)동안/g, replacement: "$1 동안" },
  { id: "spacing-after", labelKo: "시간 순서를 나타내는 ‘후’는 앞말과 띄어 씁니다.", labelEn: "Korean ‘후’ is spaced from the preceding word.", pattern: /(완료|작업|처리|저장|확인)후/g, replacement: "$1 후" },
  { id: "spacing-before", labelKo: "시간 순서를 나타내는 ‘전’은 앞말과 띄어 씁니다.", labelEn: "Korean ‘전’ is spaced from the preceding word.", pattern: /(시작|작업|처리|저장|사용)전/g, replacement: "$1 전" },
  { id: "spacing-not", labelKo: "독립 부정 부사 ‘못’은 뒤 동사와 띄어 씁니다.", labelEn: "The independent Korean negative adverb ‘못’ is spaced from the following verb.", pattern: /(?<!지\s)못하(?=[는여였면지]|$)/g, replacement: "못 하" },
  { id: "typo-annoys-negated", labelKo: "‘안 돼요’로 띄어 씁니다.", labelEn: "Write ‘안 돼요’ with a space.", pattern: /안되요/g, replacement: "안 돼요" },
  { id: "typo-doeoyo", labelKo: "‘돼요’의 표기를 확인하세요.", labelEn: "Check the standard Korean spelling ‘돼요’.", pattern: /(?<!안)되요/g, replacement: "돼요" },
  { id: "typo-how-question", labelKo: "문장 끝 의문문에서는 ‘어떡해’를 씁니다.", labelEn: "Use ‘어떡해’ for a question asking what to do.", pattern: /어떻게(?=\s*[?!.]\s*$|\s*$)/g, replacement: "어떡해" },
  { id: "typo-somehow", labelKo: "‘왠지’의 표기를 확인하세요.", labelEn: "Check the standard Korean spelling ‘왠지’.", pattern: /웬지/g, replacement: "왠지" },
  { id: "typo-senseless", labelKo: "‘어이없’의 표기를 확인하세요.", labelEn: "Check the standard Korean spelling ‘어이없’.", pattern: /어의없/g, replacement: "어이없" },
  { id: "typo-excitement", labelKo: "‘설렘’의 표기를 확인하세요.", labelEn: "Check the standard Korean spelling ‘설렘’.", pattern: /설레임/g, replacement: "설렘" },
  { id: "typo-long-time", labelKo: "‘오랜만’의 표기를 확인하세요.", labelEn: "Check the standard Korean spelling ‘오랜만’.", pattern: /오랫만/g, replacement: "오랜만" },
  { id: "duplicate-particle", labelKo: "연속된 조사와 공백이 중복되었습니다.", labelEn: "A particle and space are duplicated in sequence.", pattern: /(을|를|이|가|은|는|의|에|와|과|로)\s+\1/g, replacement: "$1" },
];

export function inspectText(text: string, language = "ko"): { findings: Finding[]; ruleCount: number } {
  const findings = INSPECTION_RULES.flatMap((rule) => {
    const matches = Array.from(text.matchAll(rule.pattern));
    rule.pattern.lastIndex = 0;
    if (!matches.length) return [];
    const sample = matches[0]?.[0] ?? "";
    return [{
      id: rule.id,
      ruleId: rule.id,
      label: language === "en" ? rule.labelEn : rule.labelKo,
      before: sample,
      after: sample.replace(rule.pattern, rule.replacement),
      count: matches.length,
    } satisfies Finding];
  });
  return { findings, ruleCount: INSPECTION_RULES.length };
}

export function applyFinding(text: string, finding: Finding): string {
  const rule = INSPECTION_RULES.find((candidate) => candidate.id === finding.ruleId);
  if (!rule) return text;
  rule.pattern.lastIndex = 0;
  return text.replace(rule.pattern, rule.replacement);
}

export function applyAllFindings(text: string, findings: Finding[]): string {
  const ids = new Set(findings.map((finding) => finding.ruleId));
  return INSPECTION_RULES
    .filter((rule) => ids.has(rule.id))
    .reduce((current, rule) => {
      rule.pattern.lastIndex = 0;
      return current.replace(rule.pattern, rule.replacement);
    }, text);
}
