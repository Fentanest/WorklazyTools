export const EXCEL_CLEANER_COMPANY_STYLE_VALUES = { short: "(주)", full: "주식회사" } as const;

export type ExcelCleanerExtraLanguage = "ko" | "en";

export interface ExcelCleanerExtraCopy {
  rules: Record<string, string>;
  presets: Record<string, string>;
  presetSkippedRules: string;
  defaults: {
    statusColumn: string;
    compareColumn: string;
    koreanAmountColumn: string;
  };
  fields: Record<string, string>;
  options: Record<string, string>;
  summary: {
    recoveredZeros: string;
  };
  results: {
    sendDocumentGenerator: string;
    handoffDescription: string;
  };
}

const KO: ExcelCleanerExtraCopy = {
  rules: {
    "pad-leading-zeros": "앞자리 0 채우기(우편번호·코드)",
    "normalize-company-name": "법인명 표기 통일",
    "add-korean-amount-column": "금액 한글 표기 열 추가",
  },
  presets: {
    "kr-tax-accounting": "경리·세무 명단 정리",
  },
  presetSkippedRules: "일치하는 열이 없어 건너뛴 규칙: {{rules}}",
  defaults: {
    statusColumn: "사업자번호 검증",
    compareColumn: "법인명 대조",
    koreanAmountColumn: "금액(한글)",
  },
  fields: {
    length: "자릿수",
    style: "표기 방식",
    compareMode: "적용 방식",
    outputName: "출력 열 이름",
    recoverDroppedZero: "탈락한 앞자리 0 복원",
    addStatusColumn: "체크섬 검증 열 추가",
    statusColumnName: "검증 열 이름",
    koreanAmountStyle: "한글 금액 형식",
  },
  options: {
    padPostal5: "5자리 우편번호",
    padCustom: "사용자 지정 자릿수",
    companyInPlace: "제자리 통일(앞/뒤 위치 유지)",
    companyCompare: "대조용 새 열 생성(원본 유지)",
    companyStyleShort: "(주)",
    companyStyleFull: "주식회사",
    amountFormal: "금 ○○원정",
    amountPlain: "○○",
    amountFormalHanja: "金 ○○圓整 (한자 갖은자)",
  },
  summary: {
    recoveredZeros: "0 복원",
  },
  results: {
    sendDocumentGenerator: "문서 일괄 생성으로 데이터 보내기 ({{count}}개)",
    handoffDescription: "정리된 XLSX/CSV 파일을 문서 일괄 생성의 데이터로 바로 전달합니다.",
  },
};

const EN: ExcelCleanerExtraCopy = {
  rules: {
    "pad-leading-zeros": "Pad leading zeros (postal codes and IDs)",
    "normalize-company-name": "Normalize company legal suffix",
    "add-korean-amount-column": "Add Korean amount words column",
  },
  presets: {
    "kr-tax-accounting": "Korean accounting and tax list cleanup",
  },
  presetSkippedRules: "Skipped rules with no matching column: {{rules}}",
  defaults: {
    statusColumn: "Business number check",
    compareColumn: "Company name (compare)",
    koreanAmountColumn: "Amount in Korean",
  },
  fields: {
    length: "Digit length",
    style: "Output style",
    compareMode: "Mode",
    outputName: "Output column name",
    recoverDroppedZero: "Restore dropped leading zero",
    addStatusColumn: "Add checksum status column",
    statusColumnName: "Status column name",
    koreanAmountStyle: "Korean amount style",
  },
  options: {
    padPostal5: "5-digit postal code",
    padCustom: "Custom digit length",
    companyInPlace: "Normalize in place (keep prefix/suffix position)",
    companyCompare: "Create comparison column (keep original)",
    companyStyleShort: "(Co.)",
    companyStyleFull: "Joint-stock company",
    amountFormal: "Geum ...wonjeong",
    amountPlain: "Amount words only",
    amountFormalHanja: "Formal Hanja (金 …圓整)",
  },
  summary: {
    recoveredZeros: "Zeros restored",
  },
  results: {
    sendDocumentGenerator: "Send data to Batch Document Generator ({{count}})",
    handoffDescription: "Send cleaned XLSX/CSV files directly as data to Batch Document Generator.",
  },
};

export function excelCleanerExtraCopy(language: ExcelCleanerExtraLanguage): ExcelCleanerExtraCopy {
  return language === "en" ? EN : KO;
}

export function formatExtraCount(template: string, count: number): string {
  return template.replace(/\{\{count\}\}/gu, String(count));
}
