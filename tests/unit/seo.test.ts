import assert from "node:assert/strict";
import test from "node:test";

import { RELATED_TOOLS } from "../../src/app/relatedTools.ts";
import { canonicalSeoPath, getSeoDefinition, getSocialImageDefinition } from "../../src/app/seo.ts";
import { tools } from "../../src/app/toolRegistry.ts";

const toolRoutes = [
  "/tools/document-markdown", "/tools/pdf-converter/document-to-pdf", "/tools/pdf-converter/pdf-to-document",
  "/tools/pdf-converter", "/tools/pdf-converter/image-to-pdf", "/tools/pdf-converter/pdf-to-image",
  "/tools/excel-merger", "/tools/excel-compare", "/tools/excel-cleaner", "/tools/excel-lookup", "/tools/table-extractor", "/tools/document-generator", "/tools/document-compare", "/tools/pre-send-check", "/tools/document-compressor", "/tools/pdf-compare", "/tools/pdf-editor",
  "/tools/pdf-editor/convert", "/tools/hwp-editor", "/tools/office-editor",
  "/tools/pdf-editor/finish", "/tools/pdf-editor/page-numbers", "/tools/pdf-editor/header-footer", "/tools/pdf-editor/watermark", "/tools/pdf-editor/stamp",
  "/tools/video-studio", "/tools/audio-studio", "/tools/image-studio", "/tools/text-tools",
  "/tools/text-formatter", "/tools/work-calculator", "/tools/timezone-calculator", "/tools/tenure-calculator", "/tools/payroll-calculator",
  "/tools/document-redactor", "/tools/image-privacy", "/tools/security-tools", "/tools/qr-studio", "/tools/qr-studio/bulk", "/tools/data-converter",
];

test("tool metadata keeps a distinct identity in Korean and English", () => {
  const expected = {
    ko: {
      "/tools/video-studio": "온라인 동영상 편집 - 자르기·합치기·변환 | Worklazy Tools",
      "/tools/audio-studio": "온라인 오디오 편집 - 음소거·피치 조절 | Worklazy Tools",
      "/tools/image-studio": "온라인 이미지 편집 - 자르기·그리기·콜라주 | Worklazy Tools",
      "/tools/image-privacy": "사진 위치정보·메타데이터(EXIF) 삭제 | Worklazy Tools",
      "/tools/qr-studio": "QR 코드 만들기·읽기 - 로고 삽입·사진 스캔 | Worklazy Tools",
      "/tools/qr-studio/bulk": "QR 코드 일괄 생성 - 엑셀·CSV로 대량 생성 | Worklazy Tools",
      "/tools/data-converter": "CSV·JSON·HTML 표 변환기 | Worklazy Tools",
      "/tools/document-compare": "워드·한글 문서 비교 - Word ↔ HWP 교차 비교·수정 전후 차이 | Worklazy Tools",
      "/tools/table-extractor": "한글(HWP·HWPX)·PDF·워드 표 엑셀 추출기 | Worklazy Tools",
      "/tools/document-compressor": "문서 용량 줄이기 - DOCX·PPTX·XLSX·HWPX·PDF 압축 | Worklazy Tools",
      "/tools/pdf-compare": "PDF 파일 비교 - 화면·텍스트 변경사항 확인 | Worklazy Tools",
      "/tools/hwp-editor": "한글(HWP·HWPX·HML) 파일 열기·편집·변환 - 설치 없이 | Worklazy Tools",
      "/tools/timezone-calculator": "시차 계산기 - 도시별 시간·회의 시간 조율·서머타임 | Worklazy Tools",
      "/tools/excel-compare": "엑셀 비교·대조 - 두 목록 붙여넣기·바뀐 셀 색칠 | Worklazy Tools",
      "/tools/excel-merger": "엑셀 여러 파일·시트 합치기 - 머리글 맞춤·출처 열·합계 | Worklazy Tools",
      "/tools/pdf-editor": "PDF 페이지 편집·합치기 - 파일명 책갈피·전체 쪽 번호 | Worklazy Tools",
      "/tools/excel-cleaner": "엑셀 데이터 정리 - 중복 제거·앞뒤 공백 제거·빈 행 삭제 | Worklazy Tools",
      "/tools/excel-lookup": "엑셀 값 찾아 채우기 - 수식 없는 VLOOKUP·기준 열 매칭 | Worklazy Tools",
      "/tools/document-generator": "워드·한글(HWPX) 문서 일괄 생성 - 엑셀 명단으로 메일머지 | Worklazy Tools",
      "/tools/office-editor": "워드·엑셀·PPT 온라인 편집 - DOCX·XLSX·PPTX 바로 열기 | Worklazy Tools",
      "/tools/text-tools": "텍스트 정돈·한국어 검사·TXT 병합 | Worklazy Tools",
    },
    en: {
      "/tools/video-studio": "Online Video Editor - Trim, Merge & Convert | Worklazy Tools",
      "/tools/audio-studio": "Online Audio Editor - Mute, Trim & Pitch Shift | Worklazy Tools",
      "/tools/image-studio": "Online Image Editor - Crop, Draw & Collage | Worklazy Tools",
      "/tools/image-privacy": "Remove Photo Location - Delete EXIF & GPS Data | Worklazy Tools",
      "/tools/qr-studio": "QR Code Generator & Scanner - Add Logo | Worklazy Tools",
      "/tools/qr-studio/bulk": "Bulk QR Code Generator - Excel & CSV | Worklazy Tools",
      "/tools/data-converter": "CSV, JSON & HTML Table Converter | Worklazy Tools",
      "/tools/document-compare": "Compare Word & HWP Documents - Cross-Format Text & Table Check | Worklazy Tools",
      "/tools/table-extractor": "Extract Tables from HWP, HWPX, PDF & Word to Excel | Worklazy Tools",
      "/tools/document-compressor": "Reduce Document Size - DOCX, PPTX, XLSX, HWPX & PDF | Worklazy Tools",
      "/tools/pdf-compare": "PDF Compare | Visual and Extracted Text Differences",
      "/tools/hwp-editor": "Open, Edit & Convert HWP, HWPX & HML Files Online | Worklazy Tools",
      "/tools/timezone-calculator": "Time Zone Calculator & Meeting Planner with DST | Worklazy Tools",
      "/tools/excel-compare": "Excel Compare - Paste Two Lists & Highlight Changed Cells | Worklazy Tools",
      "/tools/excel-merger": "Merge Excel Files & Sheets - Match Headers & Summary | Worklazy Tools",
      "/tools/pdf-editor": "PDF Page Editor & Binder - Bookmarks & Page Numbers | Worklazy Tools",
      "/tools/excel-cleaner": "Excel Data Cleaner - Remove Duplicates, Trim Spaces & Delete Blank Rows | Worklazy Tools",
      "/tools/excel-lookup": "Excel Lookup & Fill - Match & Join Two Spreadsheets Without VLOOKUP | Worklazy Tools",
      "/tools/document-generator": "Word & HWPX Document Batch Generator - Mail Merge | Worklazy Tools",
      "/tools/office-editor": "Online Office Editor - Quick DOCX, XLSX & PPTX Editing | Worklazy Tools",
      "/tools/text-tools": "Text Cleanup, Korean Writing Check & TXT Merge | Worklazy Tools",
    },
  } as const;

  for (const language of ["ko", "en"] as const) {
    for (const [route, title] of Object.entries(expected[language])) {
      assert.equal(getSeoDefinition(language, route).title, title);
    }
  }
});

test("every tool route uses a localized tool-specific social image", () => {
  for (const language of ["ko", "en"] as const) {
    const paths = toolRoutes.map((route) => getSocialImageDefinition(language, route).path);
    assert.equal(new Set(paths).size, toolRoutes.length);
    for (const path of paths) {
      assert.match(path, new RegExp(`^social/tools/.+-${language}\\.png$`));
    }
  }
});

test("English tool titles do not fall back to a generic browser-tool label", () => {
  for (const route of toolRoutes) {
    assert.doesNotMatch(getSeoDefinition("en", route).title, /Free Browser Tool/);
  }
});

test("PDF finish subpaths preserve distinct metadata and per-path FAQs with the editor canonical", () => {
  for (const language of ["ko", "en"] as const) {
    const routes = ["/tools/pdf-editor/finish", "/tools/pdf-editor/page-numbers", "/tools/pdf-editor/header-footer", "/tools/pdf-editor/watermark", "/tools/pdf-editor/stamp"];
    assert.equal(new Set(routes.map((route) => getSeoDefinition(language, route).title)).size, 5);
    const expectedCounts: Record<string, number> = {
      "/tools/pdf-editor/finish": 4,
      "/tools/pdf-editor/page-numbers": 3,
      "/tools/pdf-editor/header-footer": 3,
      "/tools/pdf-editor/watermark": 3,
      "/tools/pdf-editor/stamp": 3,
    };
    for (const route of routes) assert.equal(getSeoDefinition(language, route).faq?.length, expectedCounts[route]);
  }
  assert.equal(canonicalSeoPath("/tools/pdf-editor/finish"), "/tools/pdf-editor");
  assert.equal(canonicalSeoPath("/tools/pdf-editor/page-numbers"), "/tools/pdf-editor");
  assert.equal(canonicalSeoPath("/tools/pdf-editor/header-footer/"), "/tools/pdf-editor");
  assert.equal(canonicalSeoPath("/tools/pdf-editor/watermark/"), "/tools/pdf-editor");
  assert.equal(canonicalSeoPath("/tools/pdf-editor/stamp"), "/tools/pdf-editor");
});

test("new document tools expose matching Korean and English static FAQs", () => {
  for (const [route, expectedCount] of [["/tools/document-redactor", 6], ["/tools/document-generator", 6], ["/tools/document-compare", 5], ["/tools/pdf-compare", 5], ["/tools/office-editor", 5], ["/tools/table-extractor", 6], ["/tools/document-compressor", 4]] as const) {
    const koreanFaq = getSeoDefinition("ko", route).faq;
    const englishFaq = getSeoDefinition("en", route).faq;
    assert.equal(koreanFaq?.length, expectedCount);
    assert.equal(englishFaq?.length, expectedCount);
    assert.equal(koreanFaq?.length, englishFaq?.length);
    assert.ok(koreanFaq?.every((item) => item.question && item.answer));
    assert.ok(englishFaq?.every((item) => item.question && item.answer));
  }
  for (const language of ["ko", "en"] as const) {
    const textToolsFaq = getSeoDefinition(language, "/tools/text-tools").faq;
    assert.equal(textToolsFaq?.length, 9);
    assert.ok(textToolsFaq?.every((item) => item.question && item.answer));
    const mergeQuestions = language === "ko"
      ? ["직접 입력을 TXT 파일 사이에 놓을 수 있나요?", "붙여넣은 글이나 TXT 파일이 서버로 전송되나요?", "불러온 TXT 내용을 수정하면 원본 파일도 바뀌나요?"]
      : ["Can pasted text be placed between TXT files?", "Are pasted text or TXT files sent to a server?", "Does editing loaded TXT content change the original file?"];
    assert.deepEqual(textToolsFaq?.filter((item) => mergeQuestions.includes(item.question)).map((item) => item.question), mergeQuestions);
    assert.equal(canonicalSeoPath("/tools/text-merger/"), "/tools/text-tools");
    const excelFaq = getSeoDefinition(language, "/tools/excel-merger").faq;
    assert.equal(excelFaq?.length, 8);
    assert.ok(excelFaq?.every((item) => item.question && item.answer));
    const excelCompareFaq = getSeoDefinition(language, "/tools/excel-compare").faq;
    assert.equal(excelCompareFaq?.length, 7);
    assert.ok(excelCompareFaq?.every((item) => item.question && item.answer));
    assert.ok(excelCompareFaq?.some((item) => /중복 키|duplicate key/i.test(`${item.question} ${item.answer}`)));
    assert.ok(excelCompareFaq?.some((item) => /머리글|header/i.test(`${item.question} ${item.answer}`)));
    const excelCleanerFaq = getSeoDefinition(language, "/tools/excel-cleaner").faq;
    assert.equal(excelCleanerFaq?.length, 7);
    assert.ok(excelCleanerFaq?.every((item) => item.question && item.answer));
    const pdfFaq = getSeoDefinition(language, "/tools/pdf-editor").faq;
    assert.equal(pdfFaq?.length, 6);
    assert.ok(pdfFaq?.every((item) => item.question && item.answer));
    const videoFaq = getSeoDefinition(language, "/tools/video-studio").faq;
    assert.equal(videoFaq?.length, 8);
    assert.ok(videoFaq?.every((item) => item.question && item.answer));
    assert.ok(getSeoDefinition(language, "/tools/video-studio").application?.featureList.some((feature) => /구간 일괄|ranges across groups/i.test(feature)));
    const qrBulkFaq = getSeoDefinition(language, "/tools/qr-studio/bulk").faq;
    assert.equal(qrBulkFaq?.length, 3);
    assert.ok(qrBulkFaq?.every((item) => item.question && item.answer));
  }
  for (const route of ["/tools/text-tools", "/tools/excel-merger", "/tools/excel-compare", "/tools/excel-cleaner", "/tools/excel-lookup", "/tools/pdf-editor", "/tools/image-studio", "/tools/timezone-calculator", "/tools/tenure-calculator", "/tools/market-calendar", "/tools/document-redactor", "/tools/document-compressor", "/tools/video-studio", "/tools/qr-studio/bulk"] as const) {
    assert.equal(getSeoDefinition("ko", route).faq?.length, getSeoDefinition("en", route).faq?.length, `${route} FAQ counts differ between ko and en`);
  }
});


test("moved image conversion URLs canonicalize to the converter and expose local image conversion metadata", () => {
  for (const mode of ["image-to-pdf", "pdf-to-image"]) {
    assert.equal(canonicalSeoPath(`/tools/pdf-editor/${mode}/`), "/tools/pdf-converter");
    for (const language of ["ko", "en"] as const) {
      const definition = getSeoDefinition(language, `/tools/pdf-converter/${mode}`);
      assert.ok(definition.application);
      assert.ok(definition.faq?.length);
      assert.equal(definition.application.name, getSeoDefinition(language, `/tools/pdf-editor/${mode}`).application?.name);
    }
  }
});

test("changelog and policy pages keep distinct localized metadata", () => {
  assert.equal(getSeoDefinition("ko", "/changelog").title, "업데이트 기록 | Worklazy Tools");
  assert.equal(getSeoDefinition("en", "/changelog").title, "Changelog | Worklazy Tools");
  assert.equal(canonicalSeoPath("/changelog"), "/changelog");
  assert.equal(getSeoDefinition("en", "/changelog").title, getSeoDefinition("en", "/changelog/").title);
});

test("alias image-conversion FAQs equal the representative Q/A content (S5 regression)", () => {
  for (const mode of ["image-to-pdf", "pdf-to-image"] as const) {
    for (const language of ["ko", "en"] as const) {
      const representative = getSeoDefinition(language, `/tools/pdf-converter/${mode}`).faq ?? [];
      const alias = getSeoDefinition(language, `/tools/pdf-editor/${mode}`).faq ?? [];
      assert.ok(representative.length >= 3, `${language} ${mode} needs 3+ FAQs`);
      assert.deepEqual(alias.map((item) => [item.question, item.answer]), representative.map((item) => [item.question, item.answer]));
    }
  }
});

test("document-redactor SEO and FAQs describe partial masking, literal words and checksum verification", () => {
  const ko = getSeoDefinition("ko", "/tools/document-redactor");
  const en = getSeoDefinition("en", "/tools/document-redactor");
  const collect = (definition: typeof ko) => [definition.description, ...(definition.application?.featureList ?? []), ...(definition.faq ?? []).flatMap((item) => [item.question, item.answer])].join("\n");
  const koText = collect(ko);
  const enText = collect(en);

  for (const phrase of ["뒤 7자리", "성별 자리 다음 6자리", "전화번호 전체 가리기(기본)", "전화번호 가운데 자리", "최대 50개", "새로고침", "체크섬", "모든 페이지를 이미지로", "확대 미리보기", "메타데이터"]) {
    assert.ok(koText.includes(phrase), `Korean document-redactor copy lacks ${phrase}`);
  }
  assert.match(en.description, /so no original text remains\./);
  assert.match(enText, /Korea-specific standard/);
  for (const phrase of ["last 7 digits", "6 digits after the gender digit", "full masking", "middle digits", "up to 50", "cleared on reload", "checksum", "every page", "metadata", "Zoom"]) {
    assert.ok(enText.includes(phrase), `English document-redactor copy lacks ${phrase}`);
  }
  assert.doesNotMatch(`${en.title}\n${enText}`, /[\uAC00-\uD7A3]/);
  for (const text of [koText, enText]) {
    assert.doesNotMatch(text, /only masked pages|마스킹한 페이지만 이미지화/i);
  }
});

test("hwp-editor SEO and FAQs cover HML conversion and exclude unshipped promises", () => {
  const collect = (language: "ko" | "en") => {
    const definition = getSeoDefinition(language, "/tools/hwp-editor");
    return [definition.title, definition.description, ...(definition.application?.featureList ?? []), ...(definition.faq ?? []).flatMap((item) => [item.question, item.answer])].join("\n");
  };
  const koText = collect("ko");
  const enText = collect("en");
  assert.match(koText, /HML/);
  assert.match(enText, /HML/);
  assert.match(koText, /2010·2014/);
  assert.match(enText, /2010\/2014/);
  for (const phrase of ["Word로 저장", "즉시", "1초", "300ms", "배포용 문서 해제", "편집 제한 해제", "암호 해제", "Rust WASM", "Worker"]) {
    assert.doesNotMatch(koText, new RegExp(phrase, "i"), `Korean hwp-editor copy contains ${phrase}`);
  }
  for (const phrase of ["Save as Word", "Rust WASM", "Worker"]) {
    assert.doesNotMatch(enText, new RegExp(phrase, "i"), `English hwp-editor copy contains ${phrase}`);
  }
  assert.equal(getSeoDefinition("ko", "/tools/hwp-editor").faq?.length, getSeoDefinition("en", "/tools/hwp-editor").faq?.length);
  assert.ok(getSeoDefinition("ko", "/tools/hwp-editor").faq?.some((item) => /HML/.test(`${item.question}${item.answer}`)));
  assert.ok(getSeoDefinition("en", "/tools/hwp-editor").faq?.some((item) => /HML/.test(`${item.question}${item.answer}`)));
  assert.doesNotMatch((getSeoDefinition("en", "/tools/hwp-editor").faq ?? []).map((item) => `${item.question}${item.answer}`).join("\n"), /[\uAC00-\uD7A3]/);
});

test("updated routes describe only shipped features in Korean and English SEO metadata", () => {
  const routes = [
    "/tools/hwp-editor",
    "/tools/office-editor",
    "/tools/timezone-calculator",
    "/tools/tenure-calculator",
    "/tools/market-calendar",
    "/tools/excel-compare",
    "/tools/excel-merger",
    "/tools/pdf-editor",
    "/tools/image-studio",
    "/tools/document-redactor",
    "/tools/document-compressor",
    "/tools/table-extractor",
    "/tools/excel-cleaner",
  ] as const;
  const forbidden = [
    "`",
    "법원 호증", "호증 스탬프", "court exhibit",
    "미국 휴일 배지", "US holiday badge", "U.S. holiday badge",
    "프리장", "미국 프리마켓", "미국 애프터마켓", "US pre-market", "U.S. pre-market", "US after-market", "US after-hours", "U.S. after-hours",
    "Word로 저장", "Save as Word", "즉시", "1초대", "1초", "300ms", "배포용 문서 해제", "편집 제한 해제", "암호 해제",
    "PyMuPDF", "Rust WASM", "WASM", "Worker", "ExcelJS", "DOMParser",
    "WordCraft", "GridCraft", "DeckCraft", "IronCalc", "docx-editor", "PPTist", "LibreOffice",
  ];
  const escapePattern = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const route of routes) {
    for (const language of ["ko", "en"] as const) {
      const definition = getSeoDefinition(language, route);
      const fullCopy = [
        definition.title,
        definition.description,
        definition.application?.name ?? "",
        ...(definition.application?.featureList ?? []),
        ...(definition.faq ?? []).flatMap((item) => [item.question, item.answer]),
      ].join("\n");
      for (const phrase of forbidden) {
        assert.doesNotMatch(fullCopy, new RegExp(escapePattern(phrase), "i"), `${language} ${route} copy contains ${phrase}`);
      }
      if (route === "/tools/image-studio") {
        for (const bannedName of ["사진 편집", "Photo Editor", "Image Studio", "이미지 스튜디오"]) {
          assert.doesNotMatch(fullCopy, new RegExp(escapePattern(bannedName), "i"), `${language} ${route} copy contains ${bannedName}`);
        }
      }
      if (route === "/tools/market-calendar") {
        const metadata = `${definition.title}\n${definition.description}\n${(definition.application?.featureList ?? []).join("\n")}`;
        for (const sessionTerm of ["프리장", "프리마켓", "애프터마켓", "pre-market", "after-market", "after-hours"]) {
          assert.doesNotMatch(metadata, new RegExp(escapePattern(sessionTerm), "i"), `${language} ${route} metadata contains ${sessionTerm}`);
        }
      }
    }
  }
});

test("binder, image split, planner, calendar, redactor and compressor routes keep honest bilingual parity with zero Hangul in English", () => {
  const collect = (language: "ko" | "en", route: string) => {
    const definition = getSeoDefinition(language, route);
    return [
      definition.title,
      definition.description,
      definition.application?.name ?? "",
      ...(definition.application?.featureList ?? []),
      ...(definition.faq ?? []).flatMap((item) => [item.question, item.answer]),
    ].join("\n");
  };
  const requirements: Record<string, { ko: string[]; en: string[] }> = {
    "/tools/pdf-editor": {
      ko: ["파일별 첫 쪽", "책갈피", "목차 창 펼치기", "세부 책갈피", "비규격 페이지", "A4", "평탄화", "가로 A4 유지", "전체 쪽 번호 달기", "흰색", "%", "pt", "3장 미리보기", "개인정보 가리기"],
      en: ["first-page", "bookmarks", "bookmarks pane", "detailed source bookmarks", "non-standard pages", "A4", "flatten", "landscape A4", "page numbers", "white", "%", "pt", "first, middle", "redaction"],
    },
    "/tools/image-studio": {
      ko: ["분할 탭", "여백 자동 감지", "균등 격자", "세로 높이", "0px", "A4 세로 비율", "제외", "단일", "ZIP", "이미지→PDF"],
      en: ["Split tab", "margin", "even grid", "vertical", "0px", "A4 portrait", "Exclude", "single", "ZIP", "Image to PDF"],
    },
    "/tools/timezone-calculator": {
      ko: ["격주 교대", "A주", "B주", "영문 한 줄 복사"],
      en: ["biweekly rotation", "Week A", "Week B", "English one-line"],
    },
    "/tools/tenure-calculator": {
      ko: ["수평 미니 타임라인", "재직", "공백", "겹침", "제외", "YYYY.MM ~ YYYY.MM", "Mar 2021 – Aug 2023 (2 yrs 6 mos)"],
      en: ["horizontal mini timeline", "employed", "gap", "overlap", "excluded", "YYYY.MM ~ YYYY.MM", "Mar 2021 – Aug 2023 (2 yrs 6 mos)"],
    },
    "/tools/market-calendar": {
      ko: ["D-n", "D-Day", "30일", "한국 시간(KST)", "정규장 시작 시각 변경"],
      en: ["D-n", "D-Day", "30-day", "Korea-time (KST)", "regular-session start"],
    },
    "/tools/document-redactor": {
      ko: ["외국인등록번호", "사업자등록번호", "공백", "엔대시(–)", "물결표 ~ 제외"],
      en: ["foreigner", "business registration", "single-space", "en-dash (–)", "tilde ~ excluded"],
    },
    "/tools/document-compressor": {
      ko: ["PPTX·XLSX·PDF", "문서 속성", "실제 값", "회사·관리자·총 편집 시간", "docProps/app.xml", "기본 꺼짐"],
      en: ["PPTX, XLSX and PDF", "property names", "actual values", "Company, Manager", "docProps/app.xml", "off by default"],
    },
    "/tools/office-editor": {
      ko: ["DOCX", "XLSX", "CSV", "PPTX", "PC", "모바일", "대용량 내려받기 없이", "14~46MB", "ODP 미지원", "NanumGothic", "매크로"],
      en: ["DOCX", "XLSX", "CSV", "PPTX", "desktop", "mobile", "without a large download", "14 to 46 MB", "ODP", "NanumGothic", "Macro"],
    },
  };

  for (const [route, phrases] of Object.entries(requirements)) {
    const koDef = getSeoDefinition("ko", route);
    const enDef = getSeoDefinition("en", route);
    assert.ok(koDef.title.trim() && enDef.title.trim(), `${route} missing localized title`);
    assert.ok(koDef.description.trim() && enDef.description.trim(), `${route} missing localized description`);
    assert.ok((koDef.application?.featureList.length ?? 0) > 0 && (enDef.application?.featureList.length ?? 0) > 0, `${route} missing featureList`);
    assert.equal(koDef.faq?.length, enDef.faq?.length, `${route} FAQ counts differ`);
    assert.ok((koDef.faq?.length ?? 0) > 0, `${route} missing FAQs`);

    const koText = collect("ko", route);
    const enText = collect("en", route);
    for (const phrase of phrases.ko) assert.ok(koText.includes(phrase), `Korean ${route} copy lacks ${phrase}`);
    for (const phrase of phrases.en) assert.ok(enText.includes(phrase), `English ${route} copy lacks ${phrase}`);
    assert.doesNotMatch(enText, /[\uAC00-\uD7A3ㄱ-ㅎㅏ-ㅣ]/u, `English ${route} copy contains Hangul`);
  }

  assert.equal(getSeoDefinition("ko", "/tools/image-studio").title, "온라인 이미지 편집 - 자르기·그리기·콜라주 | Worklazy Tools");
  assert.equal(getSeoDefinition("en", "/tools/image-studio").title, "Online Image Editor - Crop, Draw & Collage | Worklazy Tools");
});

test("released Excel and table routes reflect shipped features, PDF role distinction, 31-rule invariance and English-only copy", () => {
  const collect = (language: "ko" | "en", route: string) => {
    const definition = getSeoDefinition(language, route);
    return [definition.title, definition.description, ...(definition.application?.featureList ?? []), ...(definition.faq ?? []).flatMap((item) => [item.question, item.answer])].join("\n");
  };
  const requirements: Record<string, { ko: string[]; en: string[] }> = {
    "/tools/excel-compare": {
      ko: ["두 목록 붙여넣기", "등장 횟수", "첫 열", "값 차이", "증감률", "TSV", "4시트", "바뀐 셀만", "연노랑", "변경 메모", "삭제 행", "차트", "피벗", "매크로", "대사 모드"],
      en: ["Paste two lists", "occurrence counts", "first column", "value differences", "change rates", "TSV", "four-sheet", "changed cells", "light yellow", "change notes", "removed-rows", "charts", "pivot", "macros", "reconciliation"],
    },
    "/tools/excel-merger": {
      ko: ["머리글 이름으로", "머리글 행", "누락", "추가", "유사어", "내보낼 열", "출처 파일명", "출처 시트명", "기본 꺼짐", "SUMIFS", "합계", "평균", "건수", "문자 형식"],
      en: ["header name", "header row", "missing", "extra", "synonym", "Column selection", "source filename", "sheet name", "off by default", "SUMIFS", "sum", "average", "count", "stored as text"],
    },
    "/tools/table-extractor": {
      ko: ["한글(HWP·HWPX)", "워드(DOCX·DOC)", "디지털 PDF", "원하는 표", "미리보고 정제", "/tools/pdf-converter", "병합 셀 구조를 유지", "병합 정보가 펼쳐져", "OCR 지원 PDF 문서 변환"],
      en: ["HWP, HWPX", "DOCX, DOC", "digital PDF", "individual tables", "preview and clean", "/tools/pdf-converter", "merged-cell structure", "merged cells flattened", "OCR-capable PDF document converter"],
    },
    "/tools/excel-cleaner": {
      ko: ["31종", "금 ○원정", "金 壹佰貳拾伍萬圓整"],
      en: ["31 ordered rules", "formal Hanja amount format", "金 壹佰貳拾伍萬圓整"],
    },
  };
  for (const [route, phrases] of Object.entries(requirements)) {
    const koText = collect("ko", route);
    const enText = collect("en", route);
    for (const phrase of phrases.ko) assert.ok(koText.includes(phrase), `Korean ${route} copy lacks ${phrase}`);
    for (const phrase of phrases.en) assert.ok(enText.includes(phrase), `English ${route} copy lacks ${phrase}`);
    assert.doesNotMatch(enText, /[\uAC00-\uD7A3ㄱ-ㅎ]/, `English ${route} copy contains Hangul`);
  }
  assert.equal(getSeoDefinition("ko", "/tools/excel-cleaner").title, "엑셀 데이터 정리 - 중복 제거·앞뒤 공백 제거·빈 행 삭제 | Worklazy Tools");
  assert.equal(getSeoDefinition("en", "/tools/excel-cleaner").title, "Excel Data Cleaner - Remove Duplicates, Trim Spaces & Delete Blank Rows | Worklazy Tools");
  assert.match(getSeoDefinition("ko", "/tools/table-extractor").description, /PDF 변환기\(/);
  assert.match(getSeoDefinition("en", "/tools/table-extractor").description, /PDF Converter \(/);
});

test("excel-lookup SEO and FAQs describe matching, duplicate keys, leading zeros and local processing", () => {
  for (const language of ["ko", "en"] as const) {
    const definition = getSeoDefinition(language, "/tools/excel-lookup");
    const text = [definition.title, definition.description, ...(definition.application?.featureList ?? []), ...(definition.faq ?? []).flatMap((item) => [item.question, item.answer])].join("\n");
    assert.equal(definition.faq?.length, 5);
    assert.ok(definition.faq?.every((item) => item.question && item.answer));
    for (const term of ["Worker", "WASM", "ExcelJS", "DOMParser", "Hash-Join"]) {
      assert.doesNotMatch(text, new RegExp(term, "i"), `${language} excel-lookup copy exposes ${term}`);
    }
  }
  assert.doesNotMatch(getSeoDefinition("en", "/tools/excel-lookup").description, /[가-힣]/);
  assert.doesNotMatch(getSeoDefinition("en", "/tools/excel-lookup").title, /[가-힣]/);
});

test("RELATED_TOOLS covers every public tool with balanced inbound links to the new tools", () => {
  const publishedPaths = new Set(tools.map((tool) => canonicalSeoPath(tool.path)));
  assert.equal(tools.length, 36);
  for (const tool of tools) {
    const key = canonicalSeoPath(tool.path);
    const targets = RELATED_TOOLS[key] ?? [];
    assert.ok(targets.length >= 2 && targets.length <= 4, `${key} has ${targets.length} related tools`);
    assert.ok(targets.every((target) => publishedPaths.has(canonicalSeoPath(target))), `${key} links to an unpublished route`);
    assert.ok(!targets.some((target) => canonicalSeoPath(target) === key), `${key} links to itself canonically`);
    assert.equal(new Set(targets.map(canonicalSeoPath)).size, targets.length, `${key} has canonical duplicates`);
  }
  const inbound = new Map<string, number>();
  for (const targets of Object.values(RELATED_TOOLS)) {
    for (const target of targets) {
      const canonical = canonicalSeoPath(target);
      inbound.set(canonical, (inbound.get(canonical) ?? 0) + 1);
    }
  }
  for (const route of ["/tools/tenure-calculator", "/tools/table-extractor", "/tools/document-compressor", "/tools/excel-lookup"]) {
    assert.ok((inbound.get(route) ?? 0) >= 2, `${route} has fewer than 2 inbound links`);
  }
});
