import enSeo from "../locales/en/seo.json" with { type: "json" };
import koSeo from "../locales/ko/seo.json" with { type: "json" };
import { stripLanguagePrefix, type AppLanguage } from "../i18n/languages.ts";
import { getLocaleBundleSync } from "../i18n/localeRegistry.ts";

type ToolSlug = keyof (typeof import("../locales/en/tools.json"))["items"];

export interface SeoDefinition {
  title: string;
  description: string;
  noIndex?: boolean;
  faq?: Array<{
    question: string;
    answer: string;
  }>;
  application?: {
    name: string;
    featureList: string[];
  };
}

import { getFaqsForPath } from "../i18n/guideData.ts";

export interface SocialImageDefinition {
  path: string;
  width: 1200;
  height: 630;
  type: "image/png";
  alt: string;
}

export const socialImages = {
  ko: {
    path: "social/worklazy-tools-share-ko.png",
    width: 1200,
    height: 630,
    type: "image/png",
    alt: koSeo.socialImageAlt,
  },
  en: {
    path: "social/worklazy-tools-share.png",
    width: 1200,
    height: 630,
    type: "image/png",
    alt: enSeo.socialImageAlt,
  },
} as const;

const socialImageSlugByPath: Record<string, string> = {
  "/tools/market-calendar": "market-calendar",
  "/tools/image-compare": "image-compare",
  "/tools/folder-compare": "folder-compare",
  "/tools/text-compare": "text-compare",
  "/tools/product-banner": "product-banner",
  "/tools/foliotrace": "foliotrace",
  "/tools/document-redactor": "document-redactor",
  "/tools/excel-merger": "excel-merger",
  "/tools/excel-compare": "excel-compare",
  "/tools/excel-cleaner": "excel-cleaner",
  "/tools/excel-lookup": "excel-lookup",
  "/tools/document-generator": "document-generator",
  "/tools/table-extractor": "table-extractor",
  "/tools/document-compressor": "document-compressor",
  "/tools/pre-send-check": "pre-send-check",
  "/tools/document-compare": "document-compare",
  "/tools/pdf-compare": "pdf-compare",
  "/tools/pdf-editor": "pdf-tools",
  "/tools/document-markdown": "document-markdown",
  "/tools/pdf-converter": "pdf-converter",
  "/tools/pdf-converter/image-to-pdf": "image-to-pdf",
  "/tools/pdf-converter/pdf-to-image": "pdf-to-image",
  "/tools/pdf-converter/document-to-pdf": "document-to-pdf",
  "/tools/pdf-converter/pdf-to-document": "pdf-to-document",
  "/tools/pdf-converter/pdf-to-document/ocr": "pdf-editor-ocr",
  "/tools/pdf-editor/image-to-pdf": "image-to-pdf",
  "/tools/pdf-editor/pdf-to-image": "pdf-to-image",
  "/tools/pdf-editor/convert": "pdf-convert",
  "/tools/pdf-editor/finish": "pdf-finish",
  "/tools/pdf-editor/page-numbers": "pdf-page-numbers",
  "/tools/pdf-editor/header-footer": "pdf-header-footer",
  "/tools/pdf-editor/watermark": "pdf-watermark",
  "/tools/pdf-editor/stamp": "pdf-stamp",
  "/tools/pdf-editor/merge": "pdf-editor-merge",
  "/tools/pdf-editor/split": "pdf-editor-split",
  "/tools/pdf-editor/delete": "pdf-editor-delete",
  "/tools/pdf-editor/rotate": "pdf-editor-rotate",
  "/tools/pdf-editor/ocr": "pdf-editor-ocr",
  "/tools/image-studio/resize": "image-studio-resize",
  "/tools/image-studio/mosaic": "image-studio-mosaic",
  "/tools/image-studio/watermark": "image-studio-watermark",
  "/tools/video-studio/trim": "video-studio-trim",
  "/tools/video-studio/merge": "video-studio-merge",
  "/tools/video-studio/extract-audio": "video-studio-extract-audio",
  "/tools/audio-studio/trim": "audio-studio-trim",
  "/tools/hwp-editor": "hwp-editor",
  "/tools/office-editor": "office-editor",
  "/tools/photo-editor": "photo-editor",
  "/tools/video-studio": "video-studio",
  "/tools/audio-studio": "audio-studio",
  "/tools/image-studio": "image-studio",
  "/tools/text-tools": "text-tools",
  "/tools/text-formatter": "code-formatter",
  "/tools/work-calculator": "workday-calculator",
  "/tools/timezone-calculator": "world-time-planner",
  "/tools/tenure-calculator": "tenure-calculator",
  "/tools/payroll-calculator": "payroll-calculator",
  "/tools/image-privacy": "photo-metadata-remover",
  "/tools/security-tools": "password-generator",
  "/tools/qr-studio": "qr-studio",
  "/tools/qr-studio/bulk": "qr-bulk",
  "/tools/data-converter": "table-data-converter",
};

export const seoByPath: Record<string, SeoDefinition> = {
  "/tools/market-calendar": { title: "주식시장(증시) 휴장일·거래시간 | KRX·NYSE·Nasdaq 달력 | Worklazy Tools", description: "KRX·NXT·NYSE·Nasdaq 휴장일과 조기폐장, 개장·마감 시간을 확인하세요. 다가오는 요약 첫 줄 D-n(D-Day) 배지와 향후 30일 내 한국 시간(KST) 정규장 시작 시각 변경 예고를 보여 주며, 월 달력·연간 표 조회와 .ics 일정 내려받기를 지원합니다.", application: { name: "주식시장 거래 달력", featureList: ["월 달력·연간 휴장·조기폐장 표", "KRX·NXT·NYSE·Nasdaq 거래 시간", "미국 장 한국 시간(KST) 표시", "다가오는 요약 첫 줄 D-n(D-Day) 배지", "30일 내 한국 시간 정규장 시작 변경 예고", ".ics 일정 내려받기"] } },
  "/tools/product-banner": { title: "알리익스프레스 광고 배너 만들기 - Excel·CSV로 HTML·iframe 생성 | Worklazy Tools", description: "알리익스프레스 제휴 상품의 엑셀·CSV 목록으로 5종 HTML·iframe 광고 배너를 만들거나, 배너 주소를 iframe 코드로 변환하세요. 파일과 주소는 브라우저에서 처리합니다.", application: { name: "알리익스프레스 광고 배너 만들기", featureList: ["Excel·CSV 입력", "5종 디자인", "HTML·iframe 코드", "편집용 JSON"] } },
  "/tools/foliotrace": { title: "FolioTrace | 국민연금 공개 공시 추적", description: "국민연금의 국내주식 연말 보유 목록과 이후 DART 공시를 근거로 공개 추적 범위를 살펴봅니다. 실제 계좌 잔고나 전체 자산을 뜻하지 않습니다." },
  "/tools/image-compare": { title: "이미지 비교 - 픽셀·정렬·인식 글자 차이 | Worklazy Tools", description: "PNG·JPEG·WebP의 픽셀과 투명도 차이를 브라우저에서 비교하세요. 정렬 후보, 변경 영역, 인식 글자와 정정 비교를 지원합니다.", application: { name: "이미지 비교", featureList: ["아홉 가지 보기", "정렬 후보의 미리보기와 적용", "변경 영역 검사", "원본을 보존하는 작업 해상도", "로컬 글자 인식과 정정 비교"] } },
  "/tools/folder-compare": { title: "폴더·ZIP 비교 - 파일 내용과 이름 변경 후보 | Worklazy Tools", description: "두 폴더나 ZIP을 읽기 전용으로 비교하세요. 파일 내용 확인, 검증된 이름 변경 후보와 문서·Excel·PDF·이미지·텍스트 상세 비교를 제공합니다.", application: { name: "폴더·ZIP 비교", featureList: ["파일 내용 분할 읽기 비교", "중복 경로 보존", "읽기 전용 폴더·ZIP 입력", "검증된 이름 변경 후보", "선택한 파일 쌍의 상세 비교"] } },
  "/tools/text-compare": { title: "텍스트 비교 - 줄·단어·글자 차이 확인 | Worklazy Tools", description: "두 글과 TXT 파일의 차이를 브라우저에서 비교하세요. 무시 규칙, 변경 줄 복사, 되돌리기와 UTF-8·UTF-16 저장을 지원합니다.", application: { name: "텍스트 비교", featureList: ["줄·단어·글자 비교", "원문을 보존하는 무시 규칙", "선택 변경 적용과 되돌리기", "UTF-8·UTF-16 저장"] } },
  "/tools/document-redactor": {title: "PDF·이미지 개인정보 가리기 - 자동 추천·전 페이지 비식별 | Worklazy Tools", description: "글자를 선택할 수 있는 PDF에서 주민등록번호 뒤 7자리(기본)·성별 자리 다음 6자리와 전화번호 전체 가리기(기본)·전화번호 가운데 자리를 선택해 추천받고, 쉼표·줄바꿈으로 구분한 리터럴 단어 최대 50개와 국세청 체크섬으로 검증한 사업자등록번호(기본 꺼짐)까지 골라 가리세요. 주민·외국인등록번호와 사업자등록번호는 공백·엔대시(–) 구분자도 체크섬 검증 시 인식하며(물결표 ~ 제외), 모든 PDF 페이지를 이미지로 다시 그려 원문 글자와 메타데이터가 남지 않는 새 사본으로 저장합니다.", application: {name: "개인정보 가리기", featureList: ["부분 가리기: 주민등록번호 뒤 7자리(기본)·성별 다음 6자리, 전화번호 전체(기본)·가운데 자리", "주민·외국인등록번호·사업자등록번호 공백·엔대시(–) 구분자 체크섬 인식(물결표 ~ 제외)", "직접 단어 지정 최대 50개(메모리 전용·새로고침 시 초기화)", "사업자등록번호 국세청 체크섬 검증(기본 꺼짐)", "PDF 개인정보 후보 자동 추천", "직접 영역 선택·검정 픽셀 마스킹", "모든 PDF 페이지 재생성·원문 글자·메타데이터 재검증", "PNG 이미지 저장", "결과 확인"]}},
  "/": {
    title: "Worklazy",
    description: "설치와 로그인 없이 문서·미디어 편집, 텍스트·데이터 변환, 일정·급여 계산과 보안 도구를 실행하세요. 입력은 브라우저에서 처리합니다.",
  },
  "/tools": {
    title: "무료 업무 파일 도구 모음 | Worklazy Tools",
    description: "문서·미디어 편집부터 텍스트, 데이터, 일정, 급여, 보안, QR 도구까지 브라우저에서 무료로 실행하세요.",
  },
  "/tools/excel-merger": {
    title: "엑셀 여러 파일·시트 합치기 - 머리글 맞춤·출처 열·합계 | Worklazy Tools",
    description: "여러 엑셀·CSV 파일의 시트별·세로·가로 병합과 수식·서식 보존, 암호 입출력을 지원합니다. 세로 병합에서 파일별 머리글 행을 지정해 머리글 이름으로 열을 맞추고(누락·추가 열 안내, 유사어 자동 치환 없음) 내보낼 열을 고를 수 있습니다. 출처 파일명·시트명 열 추가(선택, 기본 꺼짐)와 항목별 SUMIFS 합계·평균·건수 요약 시트(문자형 숫자는 합계에서 제외)도 만들 수 있습니다.",
    application: {
      name: "엑셀 병합",
      featureList: ["XLSX·XLS·XLSB·XLSM·CSV 병합", "시트별·세로·가로 병합", "머리글 이름으로 열 맞춰 합치기", "머리글 차이 안내·내보낼 열 선택", "출처 파일명·시트명 열 추가(기본 꺼짐)", "항목별 SUMIFS 합계·평균·건수 요약 시트", "끝 여백 정리·중간 빈 행·열 삭제", "XLSX·XLS 수식·서식 개별 보존", "암호화 파일 입출력"],
    },
  },
  "/tools/excel-compare": {
    title: "엑셀 비교·대조 - 두 목록 붙여넣기·바뀐 셀 색칠 | Worklazy Tools",
    description: "두 엑셀(Excel)·CSV 파일을 위치·키·회계 대사 기준으로 비교하고 값·수식·서식 차이를 9개 시트 XLSX 보고서로 확인하세요. 두 목록 붙여넣기 대조는 1열은 등장 횟수, 2열 이상은 첫 열 키로 자동 판별해 4개 탭 결과, 값 차이·증감률, TSV 복사와 4시트 XLSX를 제공합니다. 바뀐 셀만 연노랑으로 색칠한 오른쪽 엑셀(.xlsx) 저장도 지원하며 변경 메모와 삭제 행 별도 시트를 포함합니다. 차트·피벗·매크로 등 미보존 요소를 저장 전에 안내하고, 대사 모드는 집계 비교라 색칠 저장을 제공하지 않습니다.",
    application: {
      name: "엑셀 비교",
      featureList: ["XLSX·XLSM·XLS·XLSB·SpreadsheetML·CSV", "머리글 후보 선택·직접 변경", "위치·키·회계 대사 비교", "중복 키 좌우 원본 행 묶음", "수식·캐시값 비교", "XLSX·XLSM 서식 비교", "쌍별 9개 시트 보고서", "두 목록 붙여넣기 4탭 대조", "1열 등장 횟수·첫 열 키 자동 판별", "값 차이·증감률·TSV 복사·4시트 XLSX", "바뀐 셀만 색칠한 오른쪽 .xlsx 저장", "연노랑 표시·변경 메모·삭제 행 별도 시트", "미보존 요소 사전 안내·대사 모드 미지원", "다중 쌍 ZIP"],
    },
  },
  "/tools/excel-cleaner": {
    title: "엑셀 데이터 정리 - 중복 제거·앞뒤 공백 제거·빈 행 삭제 | Worklazy Tools",
    description: "엑셀(Excel)·CSV 파일에 공백 제거, 빈 행 삭제, 중복 정리부터 전화번호·사업자번호 정리, 날짜 통일, 정식 한글 금액(금 ○원정)과 한자 갖은자 금액 표기(金 壹佰貳拾伍萬圓整), 법인명 정리까지 31종 규칙을 순서대로 적용하여 데이터를 깔끔하게 정리하세요.",
    application: {
      name: "엑셀 정리",
      featureList: ["Excel·CSV 다중 파일", "구조 규칙 13종", "텍스트 규칙 9종", "행 필터 3종", "값 변환 6종", "정식 한글 금액·한자 갖은자 금액 표기", "수식 참조 갱신·안전 강등", "XLSX·CSV·ZIP 결과"],
    },
  },
  "/tools/excel-lookup": {
    title: "엑셀 값 찾아 채우기 - 수식 없는 VLOOKUP·기준 열 매칭 | Worklazy Tools",
    description: "두 엑셀·CSV 표를 기준 열과 복합 키로 매칭해 다른 표의 값을 채우고 중복 키 경고와 미일치 행을 검토한 뒤 선행 0을 보존해 XLSX로 저장하세요. XLOOKUP·VLOOKUP 수식 예시도 만들며 파일은 브라우저에서 처리합니다.",
    application: {
      name: "엑셀 값 찾아 채우기",
      featureList: ["기준 열·복합 키 매칭", "중복 키 경고·대안 정책", "미일치 행 검토·필터", "선행 0 보존 XLSX 저장", "XLOOKUP·VLOOKUP 수식 생성", "브라우저 로컬 처리"],
    },
  },
  "/tools/document-generator": {
    title: "워드·한글(HWPX) 문서 일괄 생성 - 엑셀 명단으로 메일머지 | Worklazy Tools",
    description: "워드(DOCX)와 한글(HWPX) 템플릿의 변수를 엑셀·CSV·TSV 데이터로 치환하여 한 번에 수많은 개별 문서를 자동으로 완성하세요.",
    application: { name: "문서 일괄 생성", featureList: ["워드·한글(HWPX) 일괄 생성", "DOCX·HWPX 템플릿 변수 매핑", "Excel·CSV·TSV 여러 파일", "시트·머리글 행 선택", "행별 순차 생성", "개별·ZIP·XLSX 보고서"] },
  },
  "/tools/document-compare": {
    title: "워드·한글 문서 비교 - Word ↔ HWP 교차 비교·수정 전후 차이 | Worklazy Tools",
    description: "DOCX·DOC 또는 HWP·HWPX 문서의 문단·표·서식 차이를 비교하고 Word ↔ HWP/HWPX 교차 짝은 글자와 표 글자만 비교합니다.",
    application: {
      name: "문서 비교",
      featureList: ["DOCX·DOC Word 문서 비교", "HWP·HWPX 한글 문서 비교", "Word ↔ HWP/HWPX 교차 비교", "문단 이동·분할·병합 판정", "표 구조 변경 비교", "머리말·꼬리말·메모 비교", "Excel 비교 보고서", "DOCX 전용 Word 변경 추적"],
    },
  },
  "/tools/pre-send-check": {
    title: "발송 전 문서 점검 - 한글·워드의 옛 이름·날짜 찾기 | Worklazy Tools",
    description: "전임자 파일로 만든 보고서를 보내기 전에 점검하세요. HWPX·HWP·DOCX·DOC에 남은 옛 이름·부서·날짜, 요일 오류, 변경 추적·메모·작성자 정보를 찾아 줍니다. 파일은 브라우저에서만 처리합니다.",
    application: {
      name: "발송 전 문서 점검",
      featureList: ["HWPX·HWP·DOCX·DOC 점검", "옛 이름·부서·연락처 찾기", "없는 날짜·요일 불일치", "변경 추적·메모·숨김 글", "작성자 등 파일 속성", "전임자 원본과 견주기", "HWPX·DOCX 서식 유지 고치기", "체크리스트 복사·Excel 저장"],
    },
  },
  "/tools/pdf-compare": {
    title: "PDF 파일 비교 - 화면·텍스트 변경사항 확인 | Worklazy Tools",
    description: "여러 수정 전후 PDF 쌍을 비교하여 페이지별 렌더 픽셀 및 추출 텍스트 차이를 파악하세요.",
    application: { name: "PDF 비교", featureList: ["여러 PDF 쌍", "쪽 번호·수동 페이지 대응", "페이지 렌더 픽셀 비교", "추출 텍스트 비교", "추가·삭제 페이지", "쌍별 XLSX·다중 ZIP"] },
  },
  "/tools/pdf-editor": {
    title: "PDF 페이지 편집·합치기 - 파일명 책갈피·전체 쪽 번호 | Worklazy Tools",
    description: "여러 PDF 병합 시 파일별 첫 쪽 자동 책갈피(목차)·목차 창 펼치기·제목 인라인 편집(원본 세부 책갈피 미이전 안내)과 비규격 페이지 비율 중앙 A4 맞춤(A4 쪽 링크·주석 보존, 비규격 맞춤 쪽 평탄화 고지, 가로 A4 유지·세로 맞춤)을 지원합니다. 병합 후 1클릭 전체 쪽 번호 달기로 이어가 기존 번호를 하단 흰색으로 덮을 수 있습니다(%·pt, 첫·중간·끝 3장 미리보기 확인 필수, 인쇄용 덮기이며 아래 글자는 남으므로 민감 정보는 개인정보 가리기 사용).",
    application: {
      name: "PDF 편집",
      featureList: ["PDF 페이지 순서 변경·병합·분할·추출·회전", "2개 이상 병합 시 파일별 첫 쪽 책갈피·목차 창 펼치기·제목 편집", "원본 세부 책갈피 미이전 안내", "비규격 페이지 중앙 A4 맞춤(가로 A4 유지·세로 맞춤, 평탄화 고지)", "병합 후 1클릭 전체 쪽 번호 달기 연결", "기존 쪽 번호 하단 흰색 덮기(%·pt, 3장 미리보기 확인 필수)", "워터마크·머리글·도장 이미지"],
    },
  },
  "/tools/pdf-editor/image-to-pdf": {
    title: "사진 PDF 변환 - JPG·PNG를 한 파일로 | Worklazy Tools",
    description: "여러 장의 JPG, PNG 이미지를 나열하고 하나의 깔끔한 PDF 파일로 묶어 변환하세요.",
    application: { name: "사진을 PDF로", featureList: ["JPG PDF 변환", "PNG PDF 변환", "이미지 순서 변경", "A4 자동 맞춤"] },
  },
  "/tools/pdf-editor/pdf-to-image": {
    title: "PDF JPG·PNG 변환 - 페이지별 이미지 저장 | Worklazy Tools",
    description: "PDF 페이지를 고해상도 PNG 또는 JPG로 변환하세요. 한 장은 이미지로, 여러 장은 ZIP 하나로 다운로드합니다.",
    application: { name: "PDF를 이미지로", featureList: ["PDF PNG 변환", "PDF JPG 변환", "해상도 선택", "여러 장은 ZIP으로 다운로드"] },
  },
  "/tools/pdf-editor/convert": {
    title: "PDF 워드·엑셀·PPT·HWPX 변환 | Worklazy Tools",
    description: "PDF를 DOCX·PPTX·HWPX 문서로 바꾸고 보이는 표를 XLSX로 추출하세요. 스캔 PDF는 OCR을 사용하거나 페이지 모양을 그림으로 보존할 수 있습니다.",
    application: { name: "PDF 문서 변환", featureList: ["페이지 선택", "PDF를 DOCX·XLSX로", "PDF를 PPTX·HWPX로", "스캔 PDF OCR", "페이지 모양 유지"] },
  },
  "/tools/pdf-editor/finish": {
    title: "PDF 마무리 한 번에 - 페이지 번호·워터마크·도장 일괄 적용 | Worklazy Tools",
    description: "여러 PDF에 페이지 번호·머리글·바닥글·워터마크·도장을 한 번에 일괄 적용하세요.",
    application: { name: "PDF 워터마크·번호", featureList: ["페이지 번호", "머리글·바닥글", "텍스트·이미지 워터마크", "도장·서명 이미지", "여러 PDF 일괄 처리", "ZIP 다운로드"] },
  },
  "/tools/pdf-editor/page-numbers": {
    title: "PDF 페이지 번호 넣기 - 표지 제외·시작 번호 | Worklazy Tools",
    description: "표지를 제외하거나 시작 번호를 지정하여 PDF에 원하는 형식의 페이지 번호(쪽 번호)를 삽입하세요.",
    application: { name: "PDF 번호 매기기", featureList: ["시작 번호", "시작 페이지", "표지 제외", "페이지 범위", "홀짝 필터", "썸네일 선택"] },
  },
  "/tools/pdf-editor/header-footer": {
    title: "PDF 머리글·바닥글 넣기 - 파일명·날짜 | Worklazy Tools",
    description: "PDF 파일명, 날짜, 페이지 번호 등의 문구를 원하는 위치에 머리글이나 바닥글로 추가하세요.",
    application: { name: "PDF 머리글/바닥글", featureList: ["파일명 토큰", "작업 시작 날짜", "페이지 번호", "6개 표시 위치", "글자 크기·색상", "오버레이 미리보기"] },
  },
  "/tools/pdf-editor/watermark": {
    title: "PDF 워터마크 넣기 - 글자·이미지 표시 | Worklazy Tools",
    description: "PDF 문서의 배경이나 전면에 텍스트 또는 이미지 워터마크를 반복 배치하고 투명도를 조절하세요.",
    application: { name: "PDF 워터마크", featureList: ["벡터 텍스트", "PNG·JPEG 이미지", "앞·뒤 레이어", "단일·반복 배치", "회전·불투명도", "오버레이 미리보기"] },
  },
  "/tools/pdf-editor/stamp": {
    title: "PDF 도장·서명 이미지 넣기 | Worklazy Tools",
    description: "도장·직인·서명 이미지를 PDF에 배치하고 여러 페이지에 한 번에 적용하세요.",
    application: { name: "PDF 도장 삽입", featureList: ["PNG·JPEG 이미지", "직접 이동·크기 조절", "고정 비율", "선택 페이지 적용", "같은 상대 위치", "실행 취소·다시 실행"] },
  },
  "/tools/pdf-editor/merge": {
    title: "PDF 합치기 - 여러 파일을 순서대로 병합 | Worklazy Tools",
    description: "여러 개의 PDF 문서를 원하는 순서대로 합쳐 하나의 PDF 파일로 간편하게 저장하세요.",
    application: { name: "PDF 합치기", featureList: ["여러 PDF 합치기", "페이지 순서 확인", "병합 출력", "브라우저 처리"] },
  },
  "/tools/pdf-editor/split": {
    title: "PDF 분할·페이지 추출 - 필요한 구간 저장 | Worklazy Tools",
    description: "PDF를 페이지 범위별로 나누거나 필요한 페이지만 추출해 저장하세요.",
    application: { name: "PDF 분할", featureList: ["나누기 위치 선택", "범위별 저장", "최초 전체 범위", "브라우저 처리"] },
  },
  "/tools/pdf-editor/delete": {
    title: "PDF 페이지 삭제 - 불필요한 쪽 제거 | Worklazy Tools",
    description: "PDF에서 불필요한 페이지를 직접 선택해 삭제한 뒤, 나머지 페이지를 하나의 문서로 저장하세요.",
    application: { name: "PDF 페이지 삭제", featureList: ["페이지 선택 삭제", "나머지 병합 저장", "첫 작업 안내", "자동 삭제 없음"] },
  },
  "/tools/pdf-editor/rotate": {
    title: "PDF 회전 저장 - 페이지 방향 바꾸기 | Worklazy Tools",
    description: "방향이 잘못된 PDF 페이지를 선택하여 올바른 방향으로 회전시키고 저장하세요.",
    application: { name: "PDF 회전", featureList: ["페이지 선택 회전", "방향 바로잡기", "첫 작업 안내", "자동 회전 없음"] },
  },
  "/tools/pdf-editor/ocr": {
    title: "스캔 PDF OCR - 검색 가능한 PDF 만들기 | Worklazy Tools",
    description: "스캔 PDF의 한국어·영어 글자를 인식해 검색·복사할 수 있는 PDF로 저장하세요. 기존 글자는 그대로 사용합니다.",
    application: { name: "스캔 PDF OCR", featureList: ["필요한 스캔 페이지 인식", "한국어·영어", "검색 가능한 PDF", "브라우저에서 처리"] },
  },
  "/tools/image-studio/resize": {
    title: "이미지 크기 줄이기 - 픽셀·비율 조절 | Worklazy Tools",
    description: "이미지 비율을 유지하면서 원하는 픽셀 크기로 줄이거나 조절한 뒤 저장하세요.",
    application: { name: "이미지 크기 줄이기", featureList: ["픽셀 크기 지정", "비율 유지", "크기 패널 바로 열기", "브라우저 처리"] },
  },
  "/tools/image-studio/mosaic": {
    title: "이미지 모자이크 - 원하는 영역 직접 가리기 | Worklazy Tools",
    description: "이미지에서 얼굴·차량 번호판처럼 가리고 싶은 영역을 직접 골라 모자이크나 블러를 적용하세요.",
    application: { name: "이미지 모자이크", featureList: ["선택 영역 모자이크", "효과 패널 바로 열기", "브라우저 처리"] },
  },
  "/tools/image-studio/watermark": {
    title: "이미지 워터마크 넣기 - 글자·출처 표시 | Worklazy Tools",
    description: "이미지에 텍스트 워터마크를 넣어 저작권 표시나 출처 문구를 추가하세요.",
    application: { name: "이미지 워터마크 넣기", featureList: ["글자 워터마크", "텍스트 패널 바로 열기", "자동 삽입 없음", "브라우저 처리"] },
  },
  "/tools/video-studio/trim": {
    title: "동영상 자르기 - 필요한 구간을 MP4로 | Worklazy Tools",
    description: "영상에서 여러 구간을 한 번에 남기거나 선택 구간만 지워 이어붙이고, 편집 결과 미리보기와 음성 무음·화면 가리기를 적용해 저장하세요. 원본은 바뀌지 않습니다.",
    application: { name: "동영상 자르기", featureList: ["다중 구간 추출·삭제·이어붙이기", "편집 결과 미리보기", "음성 무음·1kHz 삐소리", "화면 검은 가리기·정지 프레임", "MP4 저장", "브라우저 처리"] },
  },
  "/tools/video-studio/merge": {
    title: "동영상 합치기 - 여러 영상을 하나로 | Worklazy Tools",
    description: "여러 영상을 그룹 순서대로 합치세요. 샘플레이트가 다르거나 무음 파일이 섞여도 소리를 자동 정규화·변환하고, 코덱·인코딩 설정이 다르면 H.264 재인코딩을 안내합니다.",
    application: { name: "동영상 합치기", featureList: ["여러 영상 합치기", "그룹·카드 순서 연결", "다른 샘플레이트·무음 구간 소리 정규화", "음향 변환·제외 선택", "다른 설정은 H.264 재인코딩 안내", "MP4·MKV 저장", "브라우저 처리"] },
  },
  "/tools/video-studio/extract-audio": {
    title: "동영상 음원 추출 - MP4를 MP3로 | Worklazy Tools",
    description: "영상에서 여러 구간의 소리만 추출해 MP3·AAC·무손실 WAV로 저장하고, 완성된 결과를 오디오 스튜디오 새 탭으로 바로 보내세요. 영상 화면은 저장되지 않습니다.",
    application: { name: "음원 추출", featureList: ["다중 구간 음성 추출", "MP3·AAC·무손실 WAV 저장", "음성 무음·1kHz 삐소리", "오디오 스튜디오 새 탭 바로 열기", "브라우저 처리"] },
  },
  "/tools/audio-studio/trim": {
    title: "MP3·오디오 자르기 - 필요한 구간 저장 | Worklazy Tools",
    description: "음악·녹음 등 오디오 파일에서 필요한 구간을 선택하여 원하는 부분만 잘라 저장하세요.",
    application: { name: "오디오 자르기", featureList: ["구간 선택", "선택 구간 저장", "자동 처리 없음", "브라우저 처리"] },
  },
  "/tools/hwp-editor": {
    title: "한글(HWP·HWPX·HML) 파일 열기·편집·변환 - 설치 없이 | Worklazy Tools",
    description: "메모장 XML 코드로 열리는 HML 파일과 HWP·HWPX 문서를 설치·서버 업로드 없이 브라우저에서 열어 편집하고, 구버전 한글(2010·2014)에서도 열리는 HWP(.hwp)로 저장하거나 HWPX·HML 형식으로도 저장합니다. PDF는 인쇄 창에서 저장합니다.",
    application: { name: "한글 편집", featureList: ["HWP·HWPX·HML 문서 열기·편집", "HML 빠른 변환: HWP 검증 저장·HWPX 저장", "구버전 한글(2010·2014) 호환 HWP 저장", "인쇄 창으로 PDF 저장", "본문과 글자 서식 편집", "표·그림·도형·수식 편집", "HWP 재열기 검증"] },
  },
  "/tools/office-editor": {
    title: "워드·엑셀·PPT 온라인 편집 - DOCX·XLSX·PPTX 바로 열기 | Worklazy Tools",
    description: "DOCX, XLSX·CSV, PPTX 문서를 PC·모바일 브라우저에서 대용량 내려받기 없이 바로 열어 편집·저장하세요(CSV는 XLSX로 저장). PC 브라우저에서는 차트·피벗·정밀 레이아웃과 DOC·ODT·RTF·XLS·XLSB·ODS·PPT·POTX·PPSX 고급 편집(약 14~46MB, 프레젠테이션 고급 편집 베타·영문 메뉴·한글 본문 지원, ODP 미지원)으로 양방향 전환할 수 있으며, 모든 파일은 서버 업로드 없이 브라우저 안에서 처리합니다.",
    application: {
      name: "오피스 편집",
      featureList: [
        "DOCX·XLSX·CSV·PPTX PC·모바일 빠른 편집(대용량 내려받기 없음)",
        "원본 형식 저장 및 CSV 편집 후 XLSX 저장",
        "새 빈 워드·엑셀·프레젠테이션 문서 생성",
        "PC 고급 편집 전환 및 DOC·ODT·RTF·XLS·XLSB·ODS·PPT·POTX·PPSX 지원(약 14~46MB, ODP 미지원)",
        "프레젠테이션 고급 편집(베타 · 영문 메뉴 · 한글 본문 지원) 및 PDF 내보내기",
        "모바일 레거시 형식 지원 전용 도구 안내",
        "NanumGothic 한글 대체 글꼴",
        "매크로 실행·외부 문서 갱신 차단",
        "서버 업로드 없는 브라우저 로컬 처리",
      ],
    },
  },
  "/tools/video-studio": {
    title: "온라인 동영상 편집 - 자르기·합치기·변환 | Worklazy Tools",
    description: "다중 구간 타임라인에서 영상·음성을 추출·삭제하거나, 음성만 무음·삐소리 처리하고 영상 화면만 가릴 수 있습니다. 파일은 서버로 업로드하지 않고 브라우저에서 처리합니다.",
    application: { name: "동영상 편집", featureList: ["다중 구간 타임라인 편집", "영상+음성 선택 구간 추출·삭제·이어붙이기", "음성만 추출·무음·1kHz 삐소리", "영상만 무음 추출·검은 화면·정지 프레임 가리기", "키프레임 안내와 재생 전 결과 미리보기", "그룹 간 구간 일괄 적용", "그룹별 개별 출력·이어붙이기", "개별·폴더·ZIP 저장", "서버 업로드 없는 브라우저 처리"] },
  },
  "/tools/audio-studio": {
    title: "온라인 오디오 편집 - 음소거·피치 조절 | Worklazy Tools",
    description: "오디오 파형에서 구간을 자르고 음소거, 복사, 붙여넣기를 하거나 피치 조절 효과를 적용하세요.",
    application: { name: "오디오 편집", featureList: ["고해상도 오디오 파형", "구간 자르기·음소거", "복사·붙여넣기", "피치·음색 효과", "선택 구간 미리 듣기", "실행 취소·다시 실행", "WAV·MP3 저장"] },
  },
  "/tools/image-studio": {
    title: "온라인 이미지 편집 - 자르기·그리기·콜라주 | Worklazy Tools",
    description: "이미지 자르기·크기 조절·모자이크·그리기와 일괄 편집, 콜라주, GIF에 더해 5번째 분할 탭에서 여백 자동 감지·균등 격자·상세페이지 세로 높이 분할(기본 겹침 0px, A4 세로 비율 프리셋, 조각 제외, 1개 단일·2개 이상 ZIP 저장, 이미지→PDF 연결)을 제공합니다.",
    application: { name: "이미지 편집", featureList: ["이미지·레이어 통합 편집", "선택 영역 모자이크·블러", "블러 강도 조절", "연필·붓·지우개", "실행 취소·다시 실행", "자르기·이미지·캔버스 크기 조절", "내보내기 크기 지정", "텍스트·도형·스티커 레이어", "인물·사물 배경 제거", "SVG·JSON·템플릿 병합 내보내기", "일괄 리사이즈·워터마크", "콜라주·GIF 애니메이션", "분할 탭: 여백 자동 감지·균등 격자·세로 높이 분할(겹침 0px·A4 세로 비율)", "조각 제외·단일 또는 ZIP 저장·이미지→PDF 연결"] },
  },
  "/tools/photo-editor": {
    title: "레이어 사진 편집기 (베타) - 무료 브라우저 레이어·마스크·PSD 편집 | Worklazy Tools",
    description: "레이어와 마스크, 문자, 필터로 이미지를 편집하고 PNG·JPG·WebP·PSD 파일을 열고 저장하세요. 모든 처리는 브라우저 안에서만 이루어지며 서버로 업로드하지 않습니다.",
    application: { name: "레이어 사진 편집기 (베타)", featureList: ["레이어·마스크 편집", "문자·필터", "PNG·JPG·WebP·PSD 열기", "PSD·PNG 저장", "100% 브라우저 로컬 처리", "약 45 MB 첫 다운로드 안내"] },
  },
  "/tools/text-tools": {
    title: "텍스트 정돈·한국어 검사·TXT 병합 | Worklazy Tools",
    description: "공백·줄바꿈·중복 줄을 정리하고 한국어 문장을 검사하거나 TXT 파일과 메모를 원하는 순서와 구분자로 합치세요.",
    application: { name: "텍스트 정돈·병합", featureList: ["공백·줄바꿈 정돈", "중복 줄 제거", "Camel Case·Snake Case·Kebab Case", "한국어 문장 검사", "TXT와 메모 병합", "순서·구분자 지정", "복사와 TXT 다운로드"] },
  },
  "/tools/text-formatter": {
    title: "JSON·SQL·XML 포맷터 - 정렬·들여쓰기 | Worklazy Tools",
    description: "JSON, SQL, XML 텍스트의 문법 오류를 확인하고 읽기 좋게 들여쓰기하여 깔끔하게 정돈하세요.",
    application: { name: "코드 포맷터", featureList: ["JSON 포맷", "SQL 정렬", "XML 포맷", "한 줄 축소", "문법 오류 탐지"] },
  },
  "/tools/work-calculator": {
    title: "영업일·연차 계산기 - 휴일·산정 기준 확인 | Worklazy Tools",
    description: "주말과 대한민국 법정 공휴일을 제외한 정확한 영업일과 입사일 기준 예상 연차를 계산하세요.",
    application: { name: "영업일 계산", featureList: ["대한민국 공휴일", "음력 공휴일", "대체공휴일", "직접 휴일 추가", "입사일 기준 연차", "회계연도 기준 연차"] },
  },
  "/tools/timezone-calculator": {
    title: "시차 계산기 - 도시별 시간·회의 시간 조율·서머타임 | Worklazy Tools",
    description: "지도 핀 44개와 검색 108개 도시(+UTC)에서 도시를 골라 국제 표준 시간대와 서머타임을 반영한 현지 시각, 겹치는 근무 시간과 차선 시간 후보를 비교하세요. 정규 근무시간 겹침이 없을 때 균형 잡힌 격주 교대(A주/B주) 시간을 추천하며, 회의 길이(30~120분)·한 줄 복사와 영문 한 줄 복사·.ics 일정 파일까지 지원합니다.",
    application: { name: "시차 계산", featureList: ["인터랙티브 세계지도", "지도 핀 44개·검색 108개 도시(+UTC)", "국제 표준 도시 시간대(IANA)·서머타임 자동 반영", "최대 6개 도시 비교", "30분 단위 회의 추천·차선 시간 후보", "겹침 없을 때 격주 교대(A주/B주) 시간 추천", "회의 길이 30~120분", "한 줄 복사·영문 한 줄 복사·.ics 다운로드"] },
  },
  "/tools/tenure-calculator": {
    title: "재직 기간 계산기 - 경력 합산·인정 비율·제외 기간 | Worklazy Tools",
    description: "여러 경력의 재직 기간을 겹침 없이 합산하고 인정 비율과 제외 기간을 반영해 년·월·일과 인정 일수를 계산하세요. 재직·공백·겹침·제외 구간을 보여 주는 읽기 전용 수평 미니 타임라인, 행별 이력서 단축 복사(국문 YYYY.MM ~ YYYY.MM (X년 Y개월), 영문 Mar 2021 – Aug 2023 (2 yrs 6 mos)), 전체 이력서·TSV 복사와 퇴직금·연차 계산기 인계를 지원합니다.",
    application: { name: "재직 기간 계산", featureList: ["최대 20개 경력 행 합산", "겹침 기간 한 번만 반영", "인정 비율 100·80·50%·직접 입력 및 제외 기간 0% 처리", "읽기 전용 수평 미니 타임라인(재직·공백·겹침·제외 구간)", "초일·말일 포함 또는 종료일 미포함", "구간별 역력 합산·30일 고정 환산", "행별 이력서 단축 복사(국문 YYYY.MM ~ YYYY.MM, 영문 Mar 2021 – Aug 2023)", "전체 국문 이력서·Resume·TSV 복사 및 퇴직금·연차 계산기 인계"] },
  },
  "/tools/payroll-calculator": {
    title: "월급 실수령액·주휴수당·퇴직금 간이 계산기 | Worklazy Tools",
    description: "최신 사회보험 기준으로 주휴수당, 월급 실수령액과 법정 퇴직금을 간편하게 계산하세요.",
    application: { name: "급여 계산", featureList: ["주휴수당", "국민연금", "건강보험", "장기요양보험", "고용보험", "근로소득세 추정", "퇴직금"] },
  },
  "/tools/image-privacy": {
    title: "사진 위치정보·메타데이터(EXIF) 삭제 | Worklazy Tools",
    description: "사진에 숨겨진 GPS 위치 및 촬영 기기 정보(EXIF)를 확인하고 완전히 삭제하세요.",
    application: { name: "위치정보 삭제", featureList: ["JPG·PNG·WebP 지원", "숨은 촬영 정보(EXIF) 확인", "GPS 위치 확인", "촬영 기기·시각 확인", "사진 내용만 새 파일로 저장", "메타데이터 제거"] },
  },
  "/tools/security-tools": {
    title: "비밀번호 생성기 - 무작위 생성·강도 확인 | Worklazy Tools",
    description: "보안 난수를 기반으로 무작위 비밀번호를 생성하고, 예상 해독 시간과 패턴으로 안전성을 측정하세요.",
    application: { name: "비밀번호 생성", featureList: ["보안 난수 비밀번호 생성", "8~64자 길이", "문자 종류 선택", "패턴 강도 분석", "추측 난이도", "초당 100억 회 기준 예상 해독 시간"] },
  },
  "/tools/qr-studio": {
    title: "QR 코드 만들기·읽기 - 로고 삽입·사진 스캔 | Worklazy Tools",
    description: "URL, 텍스트 등으로 QR코드를 만들거나 카메라 및 사진 업로드로 기존 QR 코드를 스캔하세요.",
    application: { name: "QR 스튜디오", featureList: ["URL QR 생성", "텍스트 QR 생성", "중앙 로고", "실시간 카메라 스캔", "사진 QR 스캔", "모바일 공유·저장"] },
  },
  "/tools/qr-studio/bulk": {
    title: "QR 코드 일괄 생성 - 엑셀·CSV로 대량 생성 | Worklazy Tools",
    description: "엑셀(Excel)이나 CSV 데이터 목록으로 대량 QR코드를 한 번에 일괄 생성하세요.",
    application: { name: "QR 일괄 생성", featureList: ["Excel·CSV 행별 QR", "7종 표준 페이로드", "열 번호 매핑·머리글 템플릿", "로고·투명 PNG", "생성 후 재판독", "증분 ZIP", "A4·Letter 라벨 PDF", "XLSX 생성·실패 보고서"] },
  },
  "/tools/data-converter": {
    title: "CSV·JSON·HTML 표 변환기 | Worklazy Tools",
    description: "CSV 파일, JSON 배열, HTML 표 데이터를 브라우저 환경에서 자유롭게 변환하고 저장하세요.",
    application: { name: "데이터 변환", featureList: ["CSV JSON 변환", "JSON CSV 변환", "HTML 표 변환", "CSV 파일 불러오기", "브라우저 내 파싱", "파일 다운로드"] },
  },
  "/about": {
    title: "서비스 소개 | Worklazy Tools",
    description: "Worklazy Tools가 파일을 서버에 올리지 않고 브라우저에서 문서, PDF, 이미지와 오디오 작업을 처리하는 방법과 지원 범위를 안내합니다.",
  },
  "/changelog": {
    title: "업데이트 기록 | Worklazy Tools",
    description: "새 도구 출시와 기능 개선, 오류 수정 소식을 날짜별로 확인하세요. Worklazy Tools의 실제 변경 기록을 안내합니다.",
  },
  "/privacy": {
    title: "개인정보처리방침 | Worklazy Tools",
    description: "Worklazy Tools의 로컬 파일 처리, Google·Naver 방문 분석, 광고와 쿠키에 관한 개인정보 처리 방침을 확인하세요.",
  },
  "/terms": {
    title: "이용약관 | Worklazy Tools",
    description: "Worklazy Tools의 무료 브라우저 도구 이용 조건, 지원 범위, 사용자 책임과 면책 사항을 안내합니다.",
  },
  "/contact": {
    title: "문의·건의·버그 제보 | Worklazy Tools",
    description: "Worklazy Tools의 버그·오류 제보, 기능 제안, 개인정보 관련 문의 방법을 안내합니다.",
  },
  "/licenses": {
    title: "라이선스 및 제3자 고지 | Worklazy Tools",
    description: "Worklazy Tools 자체 저작물의 이용 조건과 rhwp, ffmpeg.wasm 등 주요 오픈소스 구성요소의 라이선스를 안내합니다.",
  },
};

const englishToolTitles: Record<ToolSlug, string> = {
  "market-calendar": "Stock Market Calendar | Worklazy Tools",
  "image-compare": "Image Compare - Pixels, Alignment and Recognized Text | Worklazy Tools",
  "folder-compare": "Folder and ZIP Compare - Verify File Contents and Rename Candidates | Worklazy Tools",
  "text-compare": "Text Compare - Find Line, Word and Character Differences | Worklazy Tools",
  "product-banner": "AliExpress Ad Banner Builder - Excel to HTML & Iframe | Worklazy Tools",
  "foliotrace": "FolioTrace | NPS Disclosed Holdings",
  "document-redactor": "Redact PDF & Images - Blackout Private Info | Worklazy Tools",
  "excel-merger": "Merge Excel Files & Sheets - Match Headers & Summary | Worklazy Tools",
  "excel-compare": "Excel Compare - Paste Two Lists & Highlight Changed Cells | Worklazy Tools",
  "excel-cleaner": "Excel Data Cleaner - Remove Duplicates, Trim Spaces & Delete Blank Rows | Worklazy Tools",
  "excel-lookup": "Excel Lookup & Fill - Match & Join Two Spreadsheets Without VLOOKUP | Worklazy Tools",
  "document-generator": "Batch Word & HWPX Document Generator - Mail Merge | Worklazy Tools",
  "pdf-editor": "PDF Page Editor & Binder - Bookmarks & Page Numbers | Worklazy Tools",
  "document-markdown": "Document to Markdown - MarkItDown | Worklazy Tools",
  "pdf-converter": "PDF Converter - Images and Documents | Worklazy Tools",
  "document-compare": "Compare Word & HWP Documents - Cross-Format Text & Table Check | Worklazy Tools",
  "table-extractor": "Extract Tables from HWP, HWPX, PDF & Word to Excel | Worklazy Tools",
  "document-compressor": "Reduce Document Size - DOCX, PPTX, XLSX, HWPX & PDF | Worklazy Tools",
  "pre-send-check": "Pre-Send Document Check - Flag Old Names & Dates in HWPX & Word | Worklazy Tools",
  "pdf-compare": "Compare PDF Files - Check Visual & Text Differences | Worklazy Tools",
  "hwp-editor": "Open, Edit & Convert HWP, HWPX & HML Files Online | Worklazy Tools",
  "office-editor": "Online Office Editor - Quick DOCX, XLSX & PPTX Editing | Worklazy Tools",
  "photo-editor": "Layered Photo Editor (Beta) - Free Browser Layers, Masks & PSD | Worklazy Tools",
  "video-studio": "Online Video Editor - Trim, Merge & Convert | Worklazy Tools",
  "audio-studio": "Online Audio Editor - Mute, Trim & Pitch Shift | Worklazy Tools",
  "image-studio": "Online Image Editor - Crop, Draw & Collage | Worklazy Tools",
  "text-tools": "Text Cleanup, Korean Writing Check & TXT Merge | Worklazy Tools",
  "text-formatter": "JSON, SQL & XML Formatter - Align & Indent | Worklazy Tools",
  "work-calculator": "Business Day & PTO Calculator - Working Days | Worklazy Tools",
  "timezone-calculator": "Time Zone Calculator & Meeting Planner with DST | Worklazy Tools",
  "tenure-calculator": "Tenure Calculator - Combine Career Periods & Recognition | Worklazy Tools",
  "payroll-calculator": "Salary, Holiday Pay & Severance Calculator | Worklazy Tools",
  "image-privacy": "Remove Photo Location - Delete EXIF & GPS Data | Worklazy Tools",
  "security-tools": "Password Generator - Secure Random Passwords | Worklazy Tools",
  "qr-studio": "QR Code Generator & Scanner - Add Logo | Worklazy Tools",
  "data-converter": "CSV, JSON & HTML Table Converter | Worklazy Tools",
};

const englishPageSeo: Record<string, SeoDefinition> = {
  "/tools/market-calendar": { title: "Stock Market Holidays & Trading Hours | NYSE, Nasdaq & KRX | Worklazy Tools", description: "Check market holidays, early closes and trading hours for KRX, NXT, NYSE and Nasdaq. See a D-n (D-Day) badge on the next upcoming event and a 30-day advance notice when Korea-time (KST) regular-session start times change, browse monthly and annual tables, and download an .ics calendar.", application: { name: "Stock Market Calendar", featureList: ["Monthly calendar and annual closure table", "KRX, NXT, NYSE and Nasdaq trading hours", "U.S. sessions in New York and Korea time (KST)", "D-n (D-Day) badge on the next upcoming event", "30-day notice for Korea-time regular-session start changes", ".ics calendar download"] } },
  "/tools/foliotrace": { title: "FolioTrace | NPS Disclosed Holdings", description: "Explore an estimate based on the Korea National Pension Service year-end domestic equity holdings list and later DART filings. It does not represent actual account balances or total assets." },
  "/tools/document-redactor": {title: "Redact PDF & Images - Auto-Recommend PII & Rasterize Every Page | Worklazy Tools", description: "Cover Korean resident registration numbers (last 7 digits by default, or 6 digits after the gender digit) and phone numbers (full masking by default, or middle digits), list up to 50 literal words separated by commas or line breaks (memory only, cleared on reload), and optionally validate business registration numbers with the National Tax Service checksum (Korea-specific standard, off by default). Resident, foreigner and business registration numbers also accept single-space and en-dash (–) separators when valid by checksum (tilde ~ excluded), and every page is rasterized into a new copy with metadata stripped, so no original text remains.", application: {name: "Document Redaction", featureList: ["Partial redaction: resident ID last 7 digits (default) or 6 after the gender digit, phone full (default) or middle digits", "Single-space and en-dash (–) separators recognized with checksum validation (tilde ~ excluded)", "Literal word list up to 50 (memory only, cleared on reload)", "Business registration number checksum (Korea-specific standard, off by default)", "Auto-recommend PDF PII candidates", "Manual area selection and solid black masks", "Rasterize every PDF page and recheck residual text and metadata", "PNG image output", "Review results"]}},
  "/": { title: "Worklazy", description: "Edit documents and media, convert text and data, plan work across time zones, and use practical privacy tools without installing software." },
  "/tools": { title: "All Free Browser Tools | Worklazy Tools", description: "Browse free tools for documents, media, text, data, work planning, Korean payroll, privacy and sharing." },
  "/tools/timezone-calculator": { title: "Time Zone Calculator & Meeting Planner with DST | Worklazy Tools", description: "Pick from 44 map pins or search 108 cities (+UTC) to compare local times with automatic daylight saving, working-hour overlap and second-best meeting slots, get balanced biweekly rotation (Week A/Week B) recommendations when regular hours do not overlap, set meeting length from 30 to 120 minutes, copy one-line or English one-line summaries, and download an .ics calendar file.", application: { name: "Time Zone Calculator", featureList: ["44 map pins and 108 searchable cities (+UTC)", "IANA time zones and automatic daylight saving", "Up to 6 cities compared", "Working-hour overlap and second-best meeting slots", "Balanced biweekly rotation (Week A/Week B) when regular hours do not overlap", "Meeting length 30-120 minutes", "One-line copy, English one-line copy and .ics calendar file"] } },
  "/tools/tenure-calculator": { title: "Tenure Calculator - Combine Career Periods & Recognition | Worklazy Tools", description: "Combine overlapping career periods once, apply recognition rates and excluded periods, and get total tenure in years, months and days plus recognized days. Inspect employed, gap, overlap and excluded segments on a read-only horizontal mini timeline, copy per-row short resume lines (Korean YYYY.MM ~ YYYY.MM or English Mar 2021 – Aug 2023 (2 yrs 6 mos)) or full resume and TSV formats, and hand off to severance or leave calculators.", application: { name: "Tenure Calculator", featureList: ["Combine up to 20 career rows", "Count overlaps once", "Recognition 100/80/50% or custom and exclusions at 0%", "Read-only horizontal mini timeline (employed, gap, overlap, excluded)", "Include end date or exclude it", "Calendar-interval or fixed 30-day conversion", "Per-row short resume copy (YYYY.MM ~ YYYY.MM and Mar 2021 – Aug 2023 (2 yrs 6 mos))", "Full Korean resume, English resume and TSV copy plus severance and leave handoff"] } },
  "/tools/excel-merger": { title: "Merge Excel Files & Sheets - Match Headers & Summary | Worklazy Tools", description: "Combine multiple Excel and CSV files by sheet, vertical or horizontal layout, with formula and formatting preservation plus encrypted input and output. In vertical merge, set each file's header row to match columns by header name (missing and extra columns are reported; no automatic synonym substitution), pick which columns to export, optionally add source filename and sheet name columns (off by default), and create an item-by-item SUMIFS sum, average and count summary sheet (text-formatted numbers are excluded from sums).", application: { name: "Excel Merger", featureList: ["XLSX, XLS, XLSB, XLSM and CSV merging", "Separate-sheet, vertical and horizontal layouts", "Match columns by header name", "Header differences and column selection", "Optional source filename and sheet name columns", "Item-by-item SUMIFS sum, average and count summary sheet", "Empty-area cleanup", "Independent XLSX formula and formatting preservation", "Independent XLS formula and formatting preservation", "Encrypted input and output"] } },
  "/tools/excel-compare": { title: "Excel Compare - Paste Two Lists & Highlight Changed Cells | Worklazy Tools", description: "Compare two Excel or CSV files by position, key or reconciliation rules and review differences in values, formulas and formatting in a nine-sheet XLSX report. Paste two lists to compare one-column occurrence counts or two-or-more-column key-based matches automatically across four result tabs, with value differences, change rates, TSV copy and a four-sheet XLSX. You can also save the right-hand Excel (.xlsx) with only changed cells highlighted in light yellow, including change notes and a separate removed-rows sheet; potential loss of charts, pivot tables, macros and other elements is disclosed before saving, and reconciliation mode compares aggregates so highlight export is unavailable.", application: { name: "Excel Compare", featureList: ["XLSX, XLSM, XLS, XLSB, SpreadsheetML and CSV", "Suggested header selection and manual changes", "Position, key and reconciliation matching", "Grouped left and right rows for duplicate keys", "Formula and cached-value comparison", "XLSX and XLSM formatting comparison", "Nine-sheet report per pair", "Paste two lists in four comparison tabs", "One-column counts or first-column key detection", "Value differences, change rates, TSV and four-sheet XLSX", "Save right-hand .xlsx with changed cells highlighted", "Light-yellow marks, change notes and separate removed-rows sheet", "Pre-save notice on unsupported elements; unavailable in reconciliation", "ZIP for multiple successful pairs"] } },
  "/tools/excel-cleaner": { title: "Excel Data Cleaner - Remove Duplicates, Trim Spaces & Delete Blank Rows | Worklazy Tools", description: "Apply 31 ordered rules to Excel and CSV files, from spaces, blank rows and duplicates to phone and business numbers, date formats, Korean amount words and formal Hanja amount format (金 壹佰貳拾伍萬圓整) and company names, then download cleaned XLSX, CSV, reports, and ZIP results.", application: { name: "Excel Data Cleaner", featureList: ["Multiple Excel and CSV files", "13 structure rules", "9 text rules", "3 row-filter rules", "6 value-conversion rules", "Formal Korean and Hanja amount formats", "Formula-reference updates and safe fallback", "XLSX, CSV, and ZIP results"] } },
  "/tools/excel-lookup": { title: "Excel Lookup & Fill - Match & Join Two Spreadsheets Without VLOOKUP | Worklazy Tools", description: "Match two Excel or CSV tables by key or composite key columns, fill values from a reference table, review duplicate keys and unmatched rows, and save the result as XLSX with leading zeros preserved. Generate XLOOKUP, INDEX/MATCH and VLOOKUP formula examples, all processed in your browser.", application: { name: "Excel Lookup & Fill", featureList: ["Single and composite key matching", "Duplicate key warning and alternatives", "Review and filter unmatched rows", "Leading-zero-safe XLSX export", "XLOOKUP, INDEX/MATCH and VLOOKUP formulas", "Local browser processing"] } },
  "/tools/document-generator": { title: "Word & HWPX Document Batch Generator - Mail Merge | Worklazy Tools", description: "Replace variables in Word (DOCX) or Hangul (HWPX) templates with Excel, CSV or TSV data to generate individual documents for every row at once.", application: { name: "Document Batch Generator", featureList: ["Word and Hangul (HWPX) batch generation", "DOCX and HWPX template variables", "Multiple Excel, CSV and TSV sources", "Sheet and header-row selection", "One document per row", "Individual files, ZIP and XLSX reports"] } },
  "/tools/pre-send-check": { title: "Pre-Send Document Check - Flag Old Names & Dates in HWPX & Word | Worklazy Tools", description: "Run a pre-send check on a report drafted from a predecessor's file. Flag old names, outdated dates, weekday mismatches, tracked changes, comments and author metadata in HWPX, HWP, DOCX and DOC. Files stay in your browser.", application: { name: "Pre-Send Document Check", featureList: ["HWPX, HWP, DOCX and DOC checks", "Old names, departments and contacts", "Impossible dates and weekday mismatches", "Tracked changes, comments and hidden text", "Author and other file properties", "Compare with the predecessor's original", "Format-preserving fixes for HWPX and DOCX", "Checklist copy and Excel export"] } },
  "/tools/pdf-compare": { title: "PDF Compare | Visual and Extracted Text Differences", description: "Compare before-and-after PDF pairs by page, inspect rendered pixel and extracted-text differences, and download XLSX or ZIP reports in your browser.", application: { name: "PDF Compare", featureList: ["Multiple PDF pairs", "Page-number and manual mapping", "Rendered pixel comparison", "Extracted text comparison", "Added and deleted pages", "XLSX and ZIP reports"] } },
  "/tools/qr-studio/bulk": { title: "Bulk QR Code Generator - Excel & CSV | Worklazy Tools", description: "Create a massive number of QR codes all at once using data lists from Excel or CSV files.", application: { name: "Bulk QR Generator", featureList: ["Excel and CSV row mapping", "Seven standard payload types", "Header templates", "Logo and transparent PNG", "Read-back verification", "Incremental ZIP", "A4 and Letter label PDF", "XLSX manifest and failures"] } },
  "/tools/pdf-editor/image-to-pdf": { title: "Image to PDF - Convert JPG & PNG to PDF | Worklazy Tools", description: "Arrange multiple JPG or PNG images and combine them into a single, clean PDF file.", application: { name: "Image to PDF", featureList: ["JPG to PDF", "PNG to PDF", "Image ordering", "Automatic A4 fitting"] } },
  "/tools/pdf-editor/pdf-to-image": { title: "PDF to JPG & PNG - Save Pages as Images | Worklazy Tools", description: "Convert PDF pages into high-resolution PNG or JPG images. Download one image directly or multiple images in one ZIP.", application: { name: "PDF to Image", featureList: ["PDF to PNG", "PDF to JPG", "Resolution selection", "Multiple images in one ZIP"] } },
  "/tools/pdf-editor/convert": { title: "PDF to Word, Excel, PowerPoint & HWPX | Worklazy Tools", description: "Convert PDF to DOCX, PPTX or HWPX, and extract visible tables to XLSX. Use OCR for scans or preserve each page's appearance as an image.", application: { name: "PDF to documents", featureList: ["Choose pages", "PDF to DOCX and XLSX", "PDF to PPTX and HWPX", "Scanned PDF OCR", "Preserve page appearance"] } },
  "/tools/pdf-editor/finish": { title: "Finish PDFs in One Pass - Page Numbers, Watermarks & Stamps | Worklazy Tools", description: "Batch apply page numbers, headers, footers, watermarks, and stamp images across multiple PDFs in one pass.", application: { name: "PDF Finish", featureList: ["Page numbers", "Headers and footers", "Text and image watermarks", "Stamp and signature images", "Multiple PDF processing", "ZIP download"] } },
  "/tools/pdf-editor/page-numbers": { title: "Add PDF Page Numbers - Skip Cover & Set Start | Worklazy Tools", description: "Insert page numbers in your preferred format, with options to skip the cover page or set a custom starting number.", application: { name: "PDF Page Numbers", featureList: ["Starting number", "Starting page", "Cover exclusion", "Page ranges", "Parity filter", "Thumbnail selection"] } },
  "/tools/pdf-editor/header-footer": { title: "Add PDF Header & Footer - Filename & Date | Worklazy Tools", description: "Add text such as filenames, dates, or page numbers to desired header or footer positions in your PDF.", application: { name: "PDF Header & Footer", featureList: ["Filename token", "Batch-start date", "Page-number tokens", "Six positions", "Size and color", "Overlay preview"] } },
  "/tools/pdf-editor/watermark": { title: "Add PDF Watermark - Text & Image Marks | Worklazy Tools", description: "Place repeating text or image watermarks in the background or foreground of your PDF, and adjust the transparency.", application: { name: "PDF Watermark", featureList: ["Vector text", "PNG and JPEG images", "Background and foreground layers", "Single and repeated placement", "Rotation and opacity", "Overlay preview"] } },
  "/tools/pdf-editor/stamp": { title: "Add PDF Stamps & Signatures | Worklazy Tools", description: "Freely position and resize signature or stamp images, and apply them across multiple PDF pages at once.", application: { name: "PDF Stamp", featureList: ["PNG and JPEG images", "Direct move and resize", "Fixed aspect ratio", "Selected-page placement", "Same relative position", "Undo and redo"] } },
  "/tools/pdf-editor/merge": { title: "Merge PDF - Combine Multiple Files in Order | Worklazy Tools", description: "Combine several PDF documents in your preferred order and easily save them as a single PDF file.", application: { name: "Merge PDF", featureList: ["Combine multiple PDFs", "Check page order", "Merged output", "Browser processing"] } },
  "/tools/pdf-editor/split": { title: "Split PDF & Extract Pages - Save Needed Sections | Worklazy Tools", description: "Select specific page ranges to extract from your PDF, and save only the sections you need.", application: { name: "Split PDF", featureList: ["Split positions", "Save by range", "Initial full range", "Browser processing"] } },
  "/tools/pdf-editor/delete": { title: "Delete PDF Pages - Remove Unwanted Pages | Worklazy Tools", description: "Select and remove unwanted pages from a PDF, then save the remaining pages as a single document.", application: { name: "Delete PDF Pages", featureList: ["Select pages to delete", "Save the rest merged", "First-task guidance", "No automatic deletion"] } },
  "/tools/pdf-editor/rotate": { title: "Rotate PDF - Change Page Orientation | Worklazy Tools", description: "Select PDF pages that are facing the wrong way, rotate them to the correct orientation, and save the file.", application: { name: "Rotate PDF", featureList: ["Select pages to rotate", "Correct orientation", "First-task guidance", "No automatic rotation"] } },
  "/tools/pdf-editor/ocr": { title: "Scanned PDF OCR - Make PDFs Searchable | Worklazy Tools", description: "Recognize Korean and English text in scanned PDFs and save a PDF you can search and copy from. Existing text is kept.", application: { name: "Scanned PDF OCR", featureList: ["Recognize scanned pages as needed", "Korean and English", "Searchable PDF", "Browser processing"] } },
  "/tools/image-studio/resize": { title: "Resize Image - Change Image Pixels & Ratio | Worklazy Tools", description: "Adjust your images to exact pixel dimensions while maintaining the original aspect ratio.", application: { name: "Resize Image", featureList: ["Exact pixel size", "Keep aspect ratio", "Size panel opens directly", "Browser processing"] } },
  "/tools/image-studio/mosaic": { title: "Image Mosaic - Blur Specific Areas | Worklazy Tools", description: "Pick areas such as faces or license plates and apply a mosaic or blur.", application: { name: "Image Mosaic", featureList: ["Selected-area mosaic", "Effect panel opens directly", "Browser processing"] } },
  "/tools/image-studio/watermark": { title: "Add Image Watermark - Text & Copyright | Worklazy Tools", description: "Easily insert text watermarks into your images to indicate copyright or source information.", application: { name: "Image Watermark", featureList: ["Text watermark", "Text panel opens directly", "No automatic insertion", "Browser processing"] } },
  "/tools/video-studio/trim": { title: "Trim Video - Save Specific Sections as MP4 | Worklazy Tools", description: "Keep several ranges at once or remove selected ranges and join the remaining parts, with result preview, audio mute or bleep and picture masking before saving.", application: { name: "Trim Video", featureList: ["Multi-range keep, remove and join", "Edited result preview", "Audio mute and 1kHz bleep", "Blackout and frozen-frame picture masking", "MP4 output", "Browser processing"] } },
  "/tools/video-studio/merge": { title: "Merge Video - Combine Multiple Videos | Worklazy Tools", description: "Merge videos in group order. Different sample rates or silent clips are normalized automatically, and different codec or encoding settings are guided to H.264 re-encoding.", application: { name: "Merge Video", featureList: ["Combine multiple videos", "Group and card order joining", "Sample-rate and silent-segment audio normalization", "Audio conversion or removal choices", "H.264 re-encoding guidance for different settings", "MP4 and MKV output", "Browser processing"] } },
  "/tools/video-studio/extract-audio": { title: "Extract Audio from Video - MP4 to MP3 | Worklazy Tools", description: "Extract audio from multiple ranges as MP3, AAC or lossless WAV and send the finished result directly to Audio Studio in a new tab. The video picture is not saved.", application: { name: "Extract Audio", featureList: ["Multi-range audio extraction", "MP3, AAC and lossless WAV output", "Audio mute and 1kHz bleep", "Send directly to Audio Studio in a new tab", "Browser processing"] } },
  "/tools/audio-studio/trim": { title: "Trim Audio & MP3 - Save Needed Sections | Worklazy Tools", description: "Select the specific sections you need from an audio or recording file, cut out the rest, and save the result.", application: { name: "Trim Audio", featureList: ["Section selection", "Save selection", "No automatic processing", "Browser processing"] } },
  "/about": { title: "About | Worklazy Tools", description: "Learn how Worklazy Tools processes documents and media in the browser and where each tool's compatibility boundaries apply." },
  "/changelog": { title: "Changelog | Worklazy Tools", description: "Review new tools, improvements and fixes by release date across Worklazy Tools." },
  "/privacy": { title: "Privacy Policy | Worklazy Tools", description: "Read how local file processing, Google and Naver Analytics, advertising and cookies are handled by Worklazy Tools." },
  "/terms": { title: "Terms of Use | Worklazy Tools", description: "Review the conditions, supported scope, user responsibilities and limitations for Worklazy Tools browser utilities." },
  "/contact": { title: "Contact, Suggestions & Bug Reports | Worklazy Tools", description: "Report a bug, suggest a feature or contact Worklazy Tools about privacy without attaching sensitive work files." },
  "/licenses": { title: "Licenses & Third-Party Notices | Worklazy Tools", description: "Review Worklazy Tools copyright terms and licenses for rhwp, ffmpeg.wasm and other open-source components." },
};

seoByPath["/tools/table-extractor"] = {
  title: "한글(HWP·HWPX)·PDF·워드 표 엑셀 추출기 | Worklazy Tools",
  description: "한글(HWP·HWPX)·워드(DOCX·DOC)·디지털 PDF에서 원하는 표를 골라 미리보고 정제해 엑셀(.xlsx)·CSV·TSV로 추출하세요. PDF 전체 문서를 문서·엑셀로 변환하는 PDF 변환기(/tools/pdf-converter)와 달리 문서 안의 원하는 표만 골라 추출하는 도구입니다. HWPX·HWP·DOCX·DOC는 병합 셀 구조를 유지하지만 디지털 PDF에서 추출한 표는 병합 정보가 펼쳐져 저장됩니다. 표가 없거나 스캔 이미지로 된 PDF는 OCR 지원 PDF 문서 변환 도구로 이어서 넘길 수 있으며, 모든 처리는 브라우저에서 이루어집니다.",
  application: { name: "한글·PDF·워드 표 엑셀 추출기", featureList: ["HWPX·HWP·DOCX·DOC·디지털 PDF 표 추출", "원하는 표 선택·미리보기·정제", "HWPX·HWP·DOCX·DOC 병합 셀 구조 유지", "디지털 PDF 표는 병합 정보 펼침 저장", "PDF 전체 변환기(/tools/pdf-converter)와 역할 구분", "표가 없거나 스캔 PDF는 OCR PDF 문서 변환으로 인계", "표별 시트·시트 이어붙이기", "XLSX·CSV·TSV 내보내기", "문서 암호 입력"] },
};
seoByPath["/tools/document-compressor"] = {
  title: "문서 용량 줄이기 - DOCX·PPTX·XLSX·HWPX·PDF 압축 | Worklazy Tools",
  description: "DOCX·PPTX·XLSX·HWPX·PDF의 삽입 그림을 형식 그대로 다시 압축해 목표 용량에 맞추세요. PPTX·XLSX·PDF는 발견된 문서 속성 항목 이름만 1줄로 요약해 보여 주며(실제 값 비노출) 파일 속성 비우기를 선택할 수 있고, PPTX·XLSX에서는 회사·관리자·총 편집 시간(docProps/app.xml) 비우기도 추가로 고를 수 있습니다(기본 꺼짐).",
  application: { name: "문서 용량 줄이기", featureList: ["형식 유지 압축·삽입 그림 재압축", "목표 용량 프리셋·직접 입력", "PPTX·XLSX·PDF 감지된 문서 속성 이름 1줄 요약(실제 값 비노출)", "PPTX·XLSX 회사·관리자·총 편집 시간(docProps/app.xml) 선택 비우기(기본 꺼짐)", "압축 전후 자가검증", "브라우저 내 처리"] },
};
englishPageSeo["/tools/image-studio"] = {
  title: "Online Image Editor - Crop, Draw & Collage | Worklazy Tools",
  description: "Crop, resize, mosaic, filter and draw on images, batch-resize, build collages and GIFs, or open the fifth Split tab for auto-detected margins, even grids and vertical detail-page slicing (0px default overlap, A4 portrait ratio preset, piece exclusion, single file for 1 piece or ZIP for 2+, and direct Image to PDF handoff).",
  application: { name: "Image Editor", featureList: ["Unified image and layer editing", "Region mosaic and blur", "Pencil, brush and eraser", "Crop, image and canvas resize", "Exact export dimensions", "Text, shape and sticker layers", "Portrait and object background removal", "Batch resize and watermarks", "Collage and animated GIFs", "Split tab: auto margin detection, even grid and vertical height slicing (0px overlap, A4 portrait preset)", "Exclude pieces, single or ZIP download, and Image to PDF handoff"] },
};
englishPageSeo["/tools/hwp-editor"] = {
  title: "Open, Edit & Convert HWP, HWPX & HML Files Online | Worklazy Tools",
  description: "Open HML files that appear as XML code in Notepad and HWP/HWPX documents in your browser without installing software or uploading to a server, edit them, save HWP (.hwp) files that open in older Hangul (2010/2014), and also save as HWPX or HML. PDFs are saved through the browser print dialog.",
  application: { name: "Hangul Editor", featureList: ["Open and edit HWP, HWPX and HML documents", "Quick HML actions: verified HWP save and HWPX save", "Older Hangul (2010/2014) compatible HWP saving", "Save PDF through the print dialog", "Body, formatting, table and object editing", "HWP reopen verification"] },
};
englishPageSeo["/tools/office-editor"] = {
  title: "Online Office Editor - Quick DOCX, XLSX & PPTX Editing | Worklazy Tools",
  description: "Open, edit and save DOCX, XLSX, CSV and PPTX files right in desktop and mobile browsers without a large download (CSV saves as XLSX). On desktop, switch both ways into advanced editing (about 14 to 46 MB per format) for charts, pivots, precise layout and DOC, ODT, RTF, XLS, XLSB, ODS, PPT, POTX and PPSX files (presentation advanced mode is beta with English menus and Korean document text; ODP is not supported), with local browser processing and no server upload.",
  application: {
    name: "Office Editor",
    featureList: [
      "Quick DOCX, XLSX, CSV and PPTX editing on desktop and mobile (no large download)",
      "Save in original format and export edited CSV as XLSX",
      "Create blank Word, Excel and presentation files",
      "Desktop advanced editing for DOC, ODT, RTF, XLS, XLSB, ODS, PPT, POTX and PPSX (about 14 to 46 MB; ODP not supported)",
      "Presentation advanced editing (beta, English menus, Korean body text) and PDF export",
      "Mobile guidance to dedicated tools for legacy formats",
      "NanumGothic Korean fallback font",
      "Macro execution and external update blocking",
      "Local browser processing with no server upload",
    ],
  },
};
englishPageSeo["/tools/pdf-editor"] = {
  title: "PDF Page Editor & Binder - Bookmarks & Page Numbers | Worklazy Tools",
  description: "Merge, split, reorder and rotate PDF pages with automatic first-page file bookmarks when combining two or more PDFs, open-bookmarks-pane view, inline title editing (source detailed bookmarks are not carried over), and proportional centered A4 fitting for non-standard pages only (A4 pages keep links and annotations; fitted pages disclose flattening, with landscape A4 kept or fitted to portrait). Continue in one click to add page numbers across the merged file and cover old bottom numbers in white (% or pt, mandatory first/middle/last 3-page preview check; print cover only, so use personal data redaction to remove underlying sensitive text).",
  application: {
    name: "PDF Editor",
    featureList: ["PDF page reordering, merging, splitting, extraction and rotation", "First-page file bookmarks on 2+ PDF merge, open bookmarks pane and inline title editing", "Notice that detailed source bookmarks are not carried over", "Proportional centered A4 fit for non-standard pages (keep landscape or fit portrait, flattening notice)", "One-click continuation to full page numbering after merge", "White bottom cover for existing page numbers (% or pt, mandatory 3-page preview confirmation)", "Watermarks, headers and stamp images"],
  },
};
englishPageSeo["/tools/photo-editor"] = {
  title: "Layered Photo Editor (Beta) - Free Browser Layers, Masks & PSD | Worklazy Tools",
  description: "Edit images with layers, masks, text, and filters and open or save PNG, JPG, WebP, and PSD files. Everything runs only inside your browser and is never uploaded to a server.",
  application: { name: "Layered Photo Editor (Beta)", featureList: ["Layer and mask editing", "Text and filters", "Open PNG, JPG, WebP and PSD", "Save PSD and PNG", "100% local browser processing", "About 45 MB first download notice"] },
};
englishPageSeo["/tools/document-compare"] = {
  title: "Compare Word & HWP Documents - Cross-Format Text & Table Check | Worklazy Tools",
  description: "Compare DOCX, DOC, HWP and HWPX documents before and after a revision. Word ↔ HWP/HWPX cross pairs compare body text and table text.",
  application: { name: "Document Compare", featureList: ["DOCX and DOC Word comparison", "HWP and HWPX Hangul comparison", "Word ↔ HWP/HWPX cross comparison", "Moves, paragraph splits and merges", "Table structure changes", "Headers, footers and comments", "Excel comparison report", "Word tracked changes for DOCX pairs"] },
};
englishPageSeo["/tools/table-extractor"] = {
  title: "Extract Tables from HWP, HWPX, PDF & Word to Excel | Worklazy Tools",
  description: "Pick the tables you want from Hangul (HWP, HWPX), Word (DOCX, DOC) and digital PDF files, preview and clean them, and export to Excel (.xlsx), CSV or TSV. Unlike the PDF Converter (/tools/pdf-converter), which converts whole documents between document and Excel formats, this tool selects individual tables inside a document. HWPX, HWP, DOCX and DOC keep merged-cell structure, while tables extracted from digital PDFs are saved with merged cells flattened. When a PDF has no tables or is a scanned image, you can continue with the OCR-capable PDF document converter. All processing stays in your browser.",
  application: { name: "Table Extractor", featureList: ["HWPX, HWP, DOCX, DOC and digital PDF tables", "Pick tables with preview and cleanup", "Merged-cell structure kept for HWPX, HWP, DOCX and DOC", "Digital PDF tables saved with merged cells flattened", "Distinct from whole-document PDF Converter (/tools/pdf-converter)", "OCR PDF document converter handoff for scanned or table-less PDFs", "Sheet per table or combined sheet", "XLSX, CSV and TSV export", "Document password input"] },
};
englishPageSeo["/tools/document-compressor"] = {
  title: "Reduce Document Size - DOCX, PPTX, XLSX, HWPX & PDF | Worklazy Tools",
  description: "Recompress images inside DOCX, PPTX, XLSX, HWPX and PDF files while keeping their formats to reach a target size. For PPTX, XLSX and PDF, review a one-line summary of detected document property names only (actual values are never shown) and optionally clear file properties, including an opt-in check for Company, Manager and total editing time (docProps/app.xml) in PPTX and XLSX (off by default).",
  application: { name: "Reduce Document Size", featureList: ["Format-preserving image recompression", "Target size presets and custom input", "One-line detected property-name summary for PPTX, XLSX and PDF (values hidden)", "Opt-in clearing of Company, Manager and total editing time (docProps/app.xml) in PPTX and XLSX", "Pre-download verification", "Local browser processing"] },
};
seoByPath["/tools/document-markdown"] = {
  title: "워드·엑셀·PPT·PDF를 마크다운(Markdown)으로 변환 | Worklazy Tools",
  description: "DOCX·XLS·XLSX·PPTX와 글자를 선택할 수 있는 PDF에서 제목·문단·표를 Markdown으로 저장하세요. 스캔 PDF OCR과 HWP 입력은 지원하지 않습니다.",
  application: { name: "문서 → Markdown", featureList: ["워드·엑셀·PPTX·PDF 입력", "제목·문단·표 추출", "Markdown 저장"] },
};
englishPageSeo["/tools/document-markdown"] = {
  title: "Word, Excel, PPTX & PDF to Markdown | Worklazy Tools",
  description: "Save headings, paragraphs and tables from DOCX, XLS, XLSX, PPTX and text PDFs as Markdown. Scanned PDF OCR and HWP input are not supported.",
  application: { name: "Document to Markdown", featureList: ["Word, Excel, PPTX and text PDF input", "Headings, paragraphs and tables", "Markdown download"] },
};
seoByPath["/tools/pdf-converter"] = {
  title: "PDF·문서 변환 - 워드·엑셀·PPT·이미지 | Worklazy Tools",
  description: "워드·엑셀·PPT를 PDF로 변환하고, PDF를 DOCX·XLSX·PPTX·HWPX 또는 이미지로 저장하세요. HWP·HWPX 원본은 브라우저 인쇄로 PDF를 저장합니다.",
  application: { name: "PDF 변환", featureList: ["워드·엑셀·PPT를 PDF로", "HWP·HWPX 인쇄 저장", "PDF를 DOCX·XLSX·PPTX·HWPX로", "이미지와 PDF 변환", "스캔 페이지 OCR"] },
};
englishPageSeo["/tools/pdf-converter"] = {
  title: "PDF Converter - Word, Excel, PowerPoint & Images | Worklazy Tools",
  description: "Convert Word, Excel and PowerPoint to PDF, or save PDFs as DOCX, XLSX, PPTX, HWPX and images. HWP and HWPX input uses the browser's Save as PDF print option.",
  application: { name: "PDF Converter", featureList: ["Word, Excel and PowerPoint to PDF", "HWP and HWPX via print", "PDF to DOCX, XLSX, PPTX and HWPX", "Images and PDF", "Scanned-page OCR"] },
};
for (const [mode, koTitle, enTitle, koDescription, enDescription] of [
  ["document-to-pdf", "워드·엑셀·PPT PDF 변환 - 한글(HWP)은 인쇄로 PDF 저장", "Word, Excel, PowerPoint & HWP to PDF", "워드·엑셀·PPT 파일은 PDF로 바로 변환하세요. HWP·HWPX는 브라우저 인쇄에서 PDF로 저장해야 합니다.", "Convert Word, Excel and PowerPoint files to PDF. HWP and HWPX require Save as PDF in the browser print dialog."],
  ["pdf-to-document", "PDF 워드·엑셀·PPT·HWPX 변환", "PDF to Word, Excel, PowerPoint & HWPX", "PDF를 DOCX·PPTX·HWPX로 바꾸고 보이는 표를 XLSX로 추출하세요. 스캔 페이지는 OCR하거나 모양을 그림으로 보존할 수 있습니다.", "Convert PDF to DOCX, PPTX or HWPX and extract visible tables to XLSX. Use OCR for scans or preserve page appearance as an image."],
]) {
  seoByPath[`/tools/pdf-converter/${mode}`] = { title: `${koTitle} | Worklazy Tools`, description: koDescription, application: { name: koTitle, featureList: [koDescription] } };
  englishPageSeo[`/tools/pdf-converter/${mode}`] = { title: `${enTitle} | Worklazy Tools`, description: enDescription, application: { name: enTitle, featureList: [enDescription] } };
}
seoByPath["/tools/pdf-converter/pdf-to-document/ocr"] = seoByPath["/tools/pdf-editor/ocr"];
englishPageSeo["/tools/pdf-converter/pdf-to-document/ocr"] = englishPageSeo["/tools/pdf-editor/ocr"];
for (const mode of ["image-to-pdf", "pdf-to-image"]) {
  seoByPath[`/tools/pdf-converter/${mode}`] = seoByPath[`/tools/pdf-editor/${mode}`];
  englishPageSeo[`/tools/pdf-converter/${mode}`] = englishPageSeo[`/tools/pdf-editor/${mode}`];
}

export const toolSlugByPath: Record<string, ToolSlug> = {
  "/tools/market-calendar": "market-calendar",
  "/tools/image-compare": "image-compare",
  "/tools/folder-compare": "folder-compare",
  "/tools/text-compare": "text-compare",
  "/tools/document-markdown": "document-markdown",
  "/tools/pdf-converter": "pdf-converter",
  "/tools/product-banner": "product-banner",
  "/tools/foliotrace": "foliotrace",
  "/tools/excel-merger": "excel-merger", "/tools/excel-compare": "excel-compare", "/tools/excel-cleaner": "excel-cleaner", "/tools/excel-lookup": "excel-lookup", "/tools/document-compare": "document-compare", "/tools/pdf-compare": "pdf-compare", "/tools/pdf-editor": "pdf-editor",
  "/tools/hwp-editor": "hwp-editor", "/tools/office-editor": "office-editor", "/tools/photo-editor": "photo-editor", "/tools/video-studio": "video-studio",
  "/tools/audio-studio": "audio-studio", "/tools/image-studio": "image-studio", "/tools/text-tools": "text-tools",
  "/tools/text-formatter": "text-formatter", "/tools/work-calculator": "work-calculator", "/tools/timezone-calculator": "timezone-calculator", "/tools/tenure-calculator": "tenure-calculator",
  "/tools/payroll-calculator": "payroll-calculator", "/tools/image-privacy": "image-privacy", "/tools/security-tools": "security-tools",
  "/tools/qr-studio": "qr-studio", "/tools/data-converter": "data-converter", "/tools/document-generator": "document-generator", "/tools/document-redactor": "document-redactor",
  "/tools/pre-send-check": "pre-send-check",
  "/tools/table-extractor": "table-extractor",
  "/tools/document-compressor": "document-compressor",
};

export function getSeoDefinition(language: AppLanguage, pathname: string): SeoDefinition {
  const path = normalizeSeoPath(stripLanguagePrefix(pathname));
  if (language === "ko") return withFaq(language, path, seoByPath[path] ?? seoByPath["/"]);
  if (englishPageSeo[path]) return withFaq(language, path, englishPageSeo[path]);
  const slug = toolSlugByPath[path];
  if (!slug) return withFaq(language, path, englishPageSeo["/"]);
  const tools = getLocaleBundleSync("en")?.tools;
  if (!tools) throw new Error("English locale bundle is not loaded.");
  const tool = tools.items[slug];
  return withFaq(language, path, {
    title: englishToolTitles[slug],
    description: tool.description,
    application: { name: tool.title, featureList: tool.highlights },
  });
}

function withFaq(language: AppLanguage, path: string, definition: SeoDefinition): SeoDefinition {
  let slug = toolSlugByPath[path];
  if (!slug) {
    for (const p of Object.keys(toolSlugByPath)) {
      if (path.startsWith(p + "/")) {
        slug = toolSlugByPath[p];
        break;
      }
    }
  }
  const faq = slug ? getFaqsForPath(language, slug, path) : [];
  return faq.length > 0 ? { ...definition, faq } : definition;
}
export function normalizeSeoPath(pathname: string) {
  if (pathname === "/") return pathname;
  return pathname.replace(/\/+$/, "") || "/";
}

const presetCanonicalParents = {
  "pdf-converter": ["image-to-pdf", "pdf-to-image", "document-to-pdf", "pdf-to-document", "pdf-to-document/ocr"],
  "pdf-editor": ["merge", "split", "delete", "rotate", "finish", "page-numbers", "header-footer", "watermark", "stamp"],
  "image-studio": ["resize", "mosaic", "watermark"],
  "audio-studio": ["trim"],
  "qr-studio": ["bulk"],
};
const presetCanonicals = new Map<string, string>([["/tools/text-merger", "/tools/text-tools"]]);
for (const [tool, presets] of Object.entries(presetCanonicalParents)) {
  for (const preset of presets) presetCanonicals.set(`/tools/${tool}/${preset}`, `/tools/${tool}`);
}
for (const alias of ["convert", "ocr", "image-to-pdf", "pdf-to-image"]) {
  presetCanonicals.set(`/tools/pdf-editor/${alias}`, "/tools/pdf-converter");
}

export function canonicalSeoPath(pathname: string) {
  const path = normalizeSeoPath(pathname);
  return presetCanonicals.get(path) ?? path;
}

export function getSiteBaseUrl() {
  const configured = import.meta.env.VITE_SITE_URL as string | undefined;
  if (configured) return ensureTrailingSlash(configured);
  return new URL(import.meta.env.BASE_URL, window.location.origin).href;
}

export function getCanonicalUrl(language: AppLanguage, pathname: string) {
  const path = canonicalSeoPath(stripLanguagePrefix(pathname));
  const localized = path === "/" ? `${language}/` : `${language}${path}/`;
  return new URL(localized, getSiteBaseUrl()).href;
}

export function getSocialImageDefinition(language: AppLanguage, pathname = "/"): SocialImageDefinition {
  const path = normalizeSeoPath(stripLanguagePrefix(pathname));
  const slug = socialImageSlugByPath[path];
  if (!slug) return socialImages[language];
  return {
    path: `social/tools/${slug}-${language}.png`,
    width: 1200,
    height: 630,
    type: "image/png",
    alt: getSeoDefinition(language, path).title,
  };
}

export function getSocialImageUrl(language: AppLanguage, pathname = "/") {
  return new URL(getSocialImageDefinition(language, pathname).path, getSiteBaseUrl()).href;
}

function ensureTrailingSlash(value: string) {
  return value.endsWith("/") ? value : `${value}/`;
}
