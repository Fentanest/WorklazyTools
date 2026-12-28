import assert from "node:assert/strict";
import test from "node:test";

import { RELATED_TOOLS } from "../../src/app/relatedTools.ts";
import { canonicalSeoPath, getSeoDefinition, getSocialImageDefinition } from "../../src/app/seo.ts";
import { tools } from "../../src/app/toolRegistry.ts";

const toolRoutes = [
  "/tools/document-markdown", "/tools/pdf-converter/document-to-pdf", "/tools/pdf-converter/pdf-to-document",
  "/tools/pdf-converter", "/tools/pdf-converter/image-to-pdf", "/tools/pdf-converter/pdf-to-image",
  "/tools/excel-merger", "/tools/excel-compare", "/tools/excel-cleaner", "/tools/table-extractor", "/tools/document-generator", "/tools/document-compare", "/tools/pre-send-check", "/tools/document-compressor", "/tools/pdf-compare", "/tools/pdf-editor",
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
      "/tools/table-extractor": "표 엑셀 추출기 - HWPX·HWP·DOCX·DOC 표를 Excel로 | Worklazy Tools",
      "/tools/document-compressor": "문서 용량 줄이기 - DOCX·PPTX·XLSX·HWPX·PDF 압축 | Worklazy Tools",
      "/tools/pdf-compare": "PDF 파일 비교 - 화면·텍스트 변경사항 확인 | Worklazy Tools",
      "/tools/excel-compare": "엑셀 파일 비교 - 값·수식·기준 항목별 차이 | Worklazy Tools",
      "/tools/excel-cleaner": "엑셀 데이터 정리 - 중복 제거·앞뒤 공백 제거·빈 행 삭제 | Worklazy Tools",
      "/tools/document-generator": "워드·한글(HWPX) 문서 일괄 생성 - 엑셀 명단으로 메일머지 | Worklazy Tools",
      "/tools/office-editor": "워드·엑셀·PPT 온라인 편집 - 설치 없이 열기·저장 | Worklazy Tools",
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
      "/tools/table-extractor": "Table Extractor - Export HWPX, HWP, DOCX & DOC Tables to Excel | Worklazy Tools",
      "/tools/document-compressor": "Reduce Document Size - DOCX, PPTX, XLSX, HWPX & PDF | Worklazy Tools",
      "/tools/pdf-compare": "PDF Compare | Visual and Extracted Text Differences",
      "/tools/excel-compare": "Excel Compare | Compare XLSX, XLS, XLSB & CSV Files",
      "/tools/excel-cleaner": "Excel Data Cleaner - Remove Duplicates, Trim Spaces & Delete Blank Rows | Worklazy Tools",
      "/tools/document-generator": "Word & HWPX Document Batch Generator - Mail Merge | Worklazy Tools",
      "/tools/office-editor": "Online Office Editor - Word, Excel & PowerPoint | Worklazy Tools",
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
  for (const [route, expectedCount] of [["/tools/document-redactor", 6], ["/tools/document-generator", 6], ["/tools/document-compare", 5], ["/tools/pdf-compare", 5], ["/tools/office-editor", 5], ["/tools/table-extractor", 4], ["/tools/document-compressor", 4]] as const) {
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
    assert.equal(excelFaq?.length, 5);
    assert.ok(excelFaq?.every((item) => item.question && item.answer));
    const excelCompareFaq = getSeoDefinition(language, "/tools/excel-compare").faq;
    assert.equal(excelCompareFaq?.length, 5);
    assert.ok(excelCompareFaq?.every((item) => item.question && item.answer));
    assert.ok(excelCompareFaq?.some((item) => /중복 키|duplicate key/i.test(`${item.question} ${item.answer}`)));
    assert.ok(excelCompareFaq?.some((item) => /머리글|header/i.test(`${item.question} ${item.answer}`)));
    const excelCleanerFaq = getSeoDefinition(language, "/tools/excel-cleaner").faq;
    assert.equal(excelCleanerFaq?.length, 6);
    assert.ok(excelCleanerFaq?.every((item) => item.question && item.answer));
    const pdfFaq = getSeoDefinition(language, "/tools/pdf-editor").faq;
    assert.equal(pdfFaq?.length, 4);
    assert.ok(pdfFaq?.every((item) => item.question && item.answer));
    const videoFaq = getSeoDefinition(language, "/tools/video-studio").faq;
    assert.equal(videoFaq?.length, 8);
    assert.ok(videoFaq?.every((item) => item.question && item.answer));
    assert.ok(getSeoDefinition(language, "/tools/video-studio").application?.featureList.some((feature) => /구간 일괄|ranges across groups/i.test(feature)));
    const qrBulkFaq = getSeoDefinition(language, "/tools/qr-studio/bulk").faq;
    assert.equal(qrBulkFaq?.length, 3);
    assert.ok(qrBulkFaq?.every((item) => item.question && item.answer));
  }
  for (const route of ["/tools/text-tools", "/tools/excel-merger", "/tools/excel-compare", "/tools/excel-cleaner", "/tools/pdf-editor", "/tools/video-studio", "/tools/qr-studio/bulk"] as const) {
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

test("RELATED_TOOLS covers every public tool with balanced inbound links to the new tools", () => {
  const publishedPaths = new Set(tools.map((tool) => canonicalSeoPath(tool.path)));
  assert.equal(tools.length, 34);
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
  for (const route of ["/tools/tenure-calculator", "/tools/table-extractor", "/tools/document-compressor"]) {
    assert.ok((inbound.get(route) ?? 0) >= 2, `${route} has fewer than 2 inbound links`);
  }
});
