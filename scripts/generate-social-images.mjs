import fs from "node:fs/promises";
import path from "node:path";
import puppeteer from "puppeteer-core";

const outputDirectory = path.resolve("public/social/tools");

const tools = [
  tool("market-calendar", "#0879d9", "주식시장(증시) 휴장일", "주식시장(증시) 휴장일·거래시간", "휴장·조기폐장 · D-n 배지 · 30일 내 한국 시간 예고", "Market holidays", "Stock Market Calendar", "Holidays · D-n badge · 30-day KST shift notice"),
  tool("image-compare", "#d9548c", "이미지 비교", "그림과 글자의 차이 확인", "픽셀 · 정렬 후보 · 변경 영역 · 글자 인식", "Image comparison", "Compare Images and Text", "Pixels · alignment · regions · local OCR"),
  tool("folder-compare", "#0879d9", "읽기 전용 파일 비교", "폴더·ZIP 내용 비교", "파일 내용 · 이름 변경 후보 · 선택한 쌍 상세 비교", "Read-only file comparison", "Compare Folders and ZIPs", "File contents · rename candidates · pair details"),
  tool("text-compare", "#0879d9", "텍스트 비교", "두 글의 차이 확인", "줄·단어·글자 · 무시 규칙 · 선택 변경 적용", "Text comparison", "Compare Two Texts", "Lines · words · characters · copy changes"),
  tool("document-markdown", "#d53228", "문서 → 마크다운", "문서 → 마크다운(Markdown)", "워드 · 엑셀 · PPTX · 텍스트 PDF", "Document to Markdown", "Document to Markdown", "Word · Excel · PPTX · text PDF"),
  tool("document-to-pdf", "#d53228", "PDF 변환", "워드·엑셀·PPT PDF 변환", "워드·엑셀·PPT 변환 · 한글(HWP) 인쇄 저장", "PDF conversion", "Document to PDF", "Word, Excel & PPT · HWP via print"),
  tool("pdf-to-document", "#d53228", "PDF 변환", "PDF를 문서로 변환", "DOCX · XLSX · PPTX · HWPX · OCR", "PDF conversion", "PDF to Document", "DOCX · XLSX · PPTX · HWPX · OCR"),
  tool("pdf-converter", "#d53228", "PDF 변환", "PDF 변환", "문서↔PDF · 이미지 변환 · OCR", "PDF conversion", "PDF Converter", "Documents & PDF · images · OCR"),
  tool("product-banner", "#d9548c", "알리익스프레스 제휴 광고", "알리익스프레스 광고 배너 만들기", "Excel·CSV · 5종 디자인 · HTML·iframe", "AliExpress affiliate ads", "AliExpress Ad Banner Builder", "Excel & CSV · 5 designs · HTML & iframe"),
  tool("foliotrace", "#0879d9", "투자·공시", "FolioTrace", "국민연금 공개 공시 추적", "Investment research", "FolioTrace", "NPS public filing research"),
  tool("document-redactor", "#7554d8", "문서 개인정보", "개인정보 마스킹", "직접 영역 선택 · PDF · 이미지", "Document privacy", "Document Redaction", "Manual masks · PDF · images"),
  tool("excel-merger", "#22a65a", "문서·스프레드시트", "엑셀 여러 파일·시트 합치기", "머리글 맞춤 · 열 선택 · 출처 열 · SUMIFS 요약", "Documents & spreadsheets", "Merge Excel Files & Sheets", "Match headers · pick columns · SUMIFS summary"),
  tool("excel-compare", "#22a65a", "스프레드시트 비교", "엑셀 비교·대조", "두 목록 붙여넣기 · 바뀐 셀 색칠 · 9개 시트 보고서", "Spreadsheet comparison", "Excel Compare", "Paste two lists · highlight changed cells · reports"),
  tool("excel-cleaner", "#22a65a", "스프레드시트 정리", "엑셀 데이터 정리", "중복 제거 · 공백 정리 · 한글·한자 금액 · 31종", "Spreadsheet cleanup", "Excel Data Cleaner", "Duplicates · spaces · Hanja amounts · 31 rules"),
  tool("excel-lookup", "#22a65a", "스프레드시트 매칭", "엑셀 값 찾아 채우기", "VLOOKUP 없이 기준 열 매칭 · 중복 경고 · 수식 생성", "Spreadsheet lookup", "Excel Lookup & Fill", "Key matching · duplicates · XLSX & formulas"),
  tool("table-extractor", "#22a65a", "스프레드시트", "한글·PDF·워드 표 엑셀 추출기", "HWP·HWPX·워드·PDF · 원하는 표 선택 · XLSX", "Spreadsheets", "Extract Tables to Excel", "HWP, HWPX, Word & PDF · pick tables to XLSX"),
  tool("document-compressor", "#0879d9", "문서·PDF", "문서 용량 줄이기", "형식 유지 압축 · 감지 속성명 요약 · 선택 속성 비우기", "Documents & PDF", "Reduce Document Size", "Keep format · property names · opt-in clear"),
  tool("document-generator", "#0879d9", "문서 자동 작성", "DOCX 문서 일괄 생성", "DOCX 양식 · Excel·CSV · 행별 문서", "Document automation", "Bulk DOCX Generator", "DOCX template · Excel & CSV · row documents"),
  tool("document-compare", "#0879d9", "문서 비교", "Word·HWP 문서 비교", "DOCX·DOC · HWP·HWPX · 이동·분할 판정", "Document comparison", "Document Compare", "DOCX & DOC · HWP & HWPX · move detection"),
  tool("pre-send-check", "#0879d9", "문서 점검", "발송 전 문서 점검", "옛 이름·날짜·숨은 정보, 보내기 전에 찾기", "Document check", "Pre-Send Document Check", "Flag old names, dates & hidden info"),
  tool("pdf-compare", "#7554d8", "PDF 비교", "PDF 파일 비교", "페이지 화면 · 추출 텍스트 · 쌍별 보고서", "PDF comparison", "PDF Compare", "Rendered pages · extracted text · reports"),
  tool("pdf-tools", "#7554d8", "PDF 편집", "PDF 페이지 편집·합치기", "파일별 책갈피 · 비규격 A4 맞춤 · 하단 덮고 쪽 번호", "PDF editing", "PDF Page Editor & Binder", "File bookmarks · A4 fit · cover & page numbers"),
  tool("image-to-pdf", "#7554d8", "PDF 편집·변환", "이미지를 PDF로 변환", "JPG·PNG · 순서 변경 · A4 맞춤", "PDF editing & conversion", "Image to PDF", "JPG & PNG · reorder · A4 fit"),
  tool("pdf-to-image", "#7554d8", "PDF 편집·변환", "PDF를 이미지로 변환", "PNG·JPG · 해상도 선택 · ZIP 저장", "PDF editing & conversion", "PDF to Image", "PNG & JPG · resolution · ZIP download"),
  tool("pdf-convert", "#7554d8", "PDF 편집·변환", "PDF 문서 변환·OCR", "DOCX · XLSX · PPTX · HWPX", "PDF editing & conversion", "PDF Conversion & OCR", "DOCX · XLSX · PPTX · HWPX"),
  tool("pdf-finish", "#7554d8", "PDF 마무리", "PDF 마무리 한 번에", "페이지 번호·워터마크·도장 일괄 적용", "PDF finishing", "Finish PDFs in One Pass", "Page numbers · watermarks · stamps"),
  tool("pdf-page-numbers", "#7554d8", "PDF 마무리", "PDF 페이지 번호", "쪽 번호 · 시작 번호 · 표지 제외 · 범위 선택", "PDF finishing", "PDF Page Numbers", "Starting number · cover exclusion · exact pages"),
  tool("pdf-header-footer", "#7554d8", "PDF 마무리", "PDF 머리글·바닥글", "파일명·날짜 토큰 · 6개 위치 · 미리보기", "PDF finishing", "PDF Headers & Footers", "Filename & date tokens · six positions · preview"),
  tool("pdf-watermark", "#7554d8", "PDF 마무리", "PDF 워터마크", "텍스트·이미지 · 앞·뒤 배치 · 반복 타일", "PDF finishing", "PDF Watermark", "Text & images · front or back · repeated tiles"),
  tool("pdf-stamp", "#7554d8", "PDF 마무리", "PDF 도장·서명 이미지", "도장·직인·서명 · 선택 페이지 같은 위치", "PDF finishing", "PDF Stamp & Signature Image", "Move & resize · same position on selected pages"),
  tool("pdf-editor-merge", "#7554d8", "PDF 편집·변환", "PDF 합치기", "여러 PDF · 순서대로 · 하나로 합치기", "PDF editing & conversion", "Merge PDFs", "Multiple PDFs · in order · one file"),
  tool("pdf-editor-split", "#7554d8", "PDF 편집·변환", "PDF 나누기", "페이지 범위별 분할 · 필요한 페이지만 추출", "PDF editing & conversion", "Split PDF", "Split positions · save by range"),
  tool("pdf-editor-delete", "#7554d8", "PDF 편집·변환", "PDF 페이지 삭제", "선택 페이지 삭제 · 나머지 저장", "PDF editing & conversion", "Delete PDF Pages", "Selected pages · save the rest"),
  tool("pdf-editor-rotate", "#7554d8", "PDF 편집·변환", "PDF 페이지 회전", "선택 페이지 · 방향 바로잡기", "PDF editing & conversion", "Rotate PDF Pages", "Selected pages · correct orientation"),
  tool("pdf-editor-ocr", "#7554d8", "PDF 편집·변환", "PDF OCR", "스캔 페이지 · 검색 가능한 PDF", "PDF editing & conversion", "PDF OCR", "Scanned pages · searchable PDF"),
  tool("image-studio-resize", "#0b91c9", "미디어", "이미지 크기 줄이기", "픽셀·비율 변경 · 저장", "Media", "Resize Image", "Exact pixels · save"),
  tool("image-studio-mosaic", "#0b91c9", "미디어", "이미지 모자이크", "직접 선택 · 모자이크·블러", "Media", "Image Mosaic", "Selected area · mosaic & blur"),
  tool("image-studio-watermark", "#0b91c9", "미디어", "이미지 워터마크 넣기", "글자 넣기 · 저장", "Media", "Image Watermark", "Text · save"),
  tool("video-studio-trim", "#d8468f", "미디어", "비디오 자르기", "구간 선택 · MP4 저장", "Media", "Trim Video", "Section · MP4"),
  tool("video-studio-merge", "#d8468f", "미디어", "비디오 합치기", "여러 영상 · 하나로 합치기", "Media", "Join Videos", "Multiple videos · one MP4"),
  tool("video-studio-extract-audio", "#d8468f", "미디어", "비디오 음원 추출", "소리만 · MP3 저장", "Media", "Extract Audio from Video", "Sound only · MP3"),
  tool("audio-studio-trim", "#7554d8", "미디어", "오디오 자르기", "음악·녹음 구간 선택 · 저장", "Media", "Trim Audio", "Section · save"),
  tool("hwp-editor", "#db7a16", "한글 문서", "한글(HWP·HWPX·HML) 열기·편집·변환", "HML 빠른 변환 · 설치 없이 · 인쇄 창 PDF", "Hangul documents", "Open, Edit & Convert HWP, HWPX & HML", "Quick HML actions · no install · print PDF"),
  tool("office-editor", "#7554d8", "브라우저 오피스", "워드·엑셀·PPT 온라인 편집", ".docx·.xlsx·.pptx 빠른 편집 · PC 고급 편집", "Browser office", "Office Editor", ".docx, .xlsx & .pptx quick edit · desktop advanced"),
  tool("video-studio", "#d8468f", "미디어", "비디오 스튜디오", "영상 자르기 · 이어붙이기 · 음원 추출", "Media", "Video Studio", "Trim · join · extract audio"),
  tool("audio-studio", "#7554d8", "미디어", "오디오 스튜디오", "파형 편집 · 구간 자르기 · 피치 조절", "Media", "Audio Studio", "Waveform editing · trimming · pitch"),
  tool("image-studio", "#0b91c9", "미디어", "이미지 편집", "이미지 편집 · 모자이크 · 콜라주 · GIF · 분할", "Media", "Image Editor", "Image editing · mosaic · collage · GIF · split"),
  tool("photo-editor", "#d8468f", "미디어", "레이어 사진 편집기 (베타)", "레이어 · 마스크 · 문자 · PSD · 브라우저 로컬 처리", "Media", "Layered Photo Editor (Beta)", "Layers · masks · text · PSD · local in browser"),
  tool("text-merger", "#0879d9", "텍스트·데이터", "텍스트 병합", "직접 입력 · TXT 파일 · 통합 순서 변경", "Text & data", "Text Merger", "Pasted text · TXT files · unified ordering"),
  tool("text-tools", "#0879d9", "텍스트·데이터", "텍스트 정돈", "공백 · 줄바꿈 · 중복 줄 · 케이스 변환", "Text & data", "Text Cleanup", "Whitespace · lines · duplicates · letter case"),
  tool("code-formatter", "#7554d8", "텍스트·데이터", "코드 포맷터", "JSON · SQL · XML · 문법 검사", "Text & data", "Code Formatter", "JSON · SQL · XML · syntax validation"),
  tool("workday-calculator", "#22a65a", "업무 계산", "영업일·연차 계산기", "대한민국 공휴일 · 입사일 · 회계연도", "Work planning", "Korean Workday Calculator", "Business days · holidays · annual leave"),
  tool("world-time-planner", "#0b91c9", "글로벌 협업", "시차 계산기", "도시별 시간 · 격주 교대 추천 · 영문 한 줄 복사", "Global collaboration", "Time Zone Calculator & Meeting Planner", "City times · biweekly rotation · one-line copy"),
  tool("tenure-calculator", "#db7a16", "업무 계산", "재직 기간 계산기", "경력 합산 · 미니 타임라인 · 행별 이력서 단축 복사", "Work planning", "Tenure Calculator", "Combine tenure · timeline · short resume copy"),
  tool("payroll-calculator", "#db7a16", "급여·노무", "급여 계산기", "주휴수당 · 실수령액 · 퇴직금", "Korean payroll", "Korean Payroll Calculator", "Weekly holiday · take-home · severance pay"),
  tool("photo-metadata-remover", "#d8468f", "사진 메타데이터", "사진 위치정보·메타데이터 삭제", "EXIF · GPS · 촬영 기기 · 촬영 시각", "Photo metadata", "Photo Metadata Remover", "EXIF · GPS · camera · capture time"),
  tool("password-generator", "#7554d8", "보안", "비밀번호 생성기", "보안 난수 · 강도 분석 · 해독 시간", "Security", "Password Generator", "Secure randomness · strength · crack time"),
  tool("qr-studio", "#0879d9", "보안·공유", "QR 스튜디오", "QR코드 만들기 · 카메라·사진 스캔", "Privacy & sharing", "QR Studio", "Create QR codes · scan camera & images"),
  tool("qr-bulk", "#0879d9", "보안·공유", "QR 일괄 생성", "대량 Excel·CSV 행별 QR코드 · PNG·ZIP", "Privacy & sharing", "Bulk QR Generator", "Excel & CSV rows · PNG · ZIP · label PDF"),
  tool("table-data-converter", "#22a65a", "텍스트·데이터", "표 데이터 변환기", "CSV · JSON · HTML 상호 변환", "Text & data", "Table Data Converter", "Convert CSV · JSON · HTML tables"),
];

await fs.mkdir(outputDirectory, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: await findBrowser(),
  headless: true,
  args: ["--no-sandbox", "--disable-setuid-sandbox"],
});
let generatedCount = 0;
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 630, deviceScaleFactor: 1 });
  const requestedSlug = process.env.WORKLAZY_SOCIAL_SLUG;
  const selected = requestedSlug ? tools.filter(item => item.slug === requestedSlug) : tools;
  if (!selected.length) throw new Error("Unknown social image slug");
  for (const item of selected) {
    for (const language of ["ko", "en"]) {
      const copy = item[language];
      const outputPath = path.join(outputDirectory, `${item.slug}-${language}.png`);
      await page.setContent(renderSvg({ ...copy, accent: item.accent, language }), { waitUntil: "load" });
      await page.screenshot({ path: outputPath, type: "png", clip: { x: 0, y: 0, width: 1200, height: 630 } });
      generatedCount++;
    }
  }
} finally {
  await browser.close();
}

console.log(`Generated ${generatedCount} localized social images in ${outputDirectory}`);

function tool(slug, accent, koCategory, koTitle, koSubtitle, enCategory, enTitle, enSubtitle) {
  return {
    slug,
    accent,
    ko: { category: koCategory, title: koTitle, subtitle: koSubtitle },
    en: { category: enCategory, title: enTitle, subtitle: enSubtitle },
  };
}

function renderSvg({ accent, category, title, subtitle, language }) {
  const font = language === "ko" ? "Noto Sans CJK KR, Noto Sans, Arial, sans-serif" : "Noto Sans, Arial, sans-serif";
  const titleSize = fittedSize(title, language === "ko" ? 64 : 62, language === "ko" ? 24 : 28, 42);
  const subtitleSize = fittedSize(subtitle, language === "ko" ? 31 : 29, language === "ko" ? 39 : 49, 20);
  const browserLabel = language === "ko" ? "무료 브라우저 도구" : "Free browser tool";
  const accessLabel = language === "ko" ? "설치·로그인 없이" : "No install or sign-in";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="background" x1="60" y1="20" x2="1140" y2="610" gradientUnits="userSpaceOnUse"><stop stop-color="#fbfcff"/><stop offset=".58" stop-color="#f4f5f9"/><stop offset="1" stop-color="${accent}" stop-opacity=".18"/></linearGradient>
    <radialGradient id="glow"><stop stop-color="${accent}" stop-opacity=".24"/><stop offset="1" stop-color="${accent}" stop-opacity="0"/></radialGradient>
    <filter id="shadow" x="-20%" y="-30%" width="140%" height="170%"><feDropShadow dy="18" stdDeviation="26" flood-color="#363648" flood-opacity=".14"/></filter>
  </defs>
  <rect width="1200" height="630" fill="url(#background)"/><circle cx="1080" cy="60" r="380" fill="url(#glow)"/>
  <g filter="url(#shadow)"><rect x="82" y="68" width="1036" height="494" rx="58" fill="#fff" fill-opacity=".9"/><rect x="83" y="69" width="1034" height="492" rx="57" fill="none" stroke="#fff" stroke-width="2"/></g>
  <g transform="translate(138 122)"><rect width="84" height="84" rx="24" fill="#111116"/><text x="42" y="59" text-anchor="middle" fill="#fff" font-family="${font}" font-size="48" font-weight="800">W</text></g>
  <text x="246" y="153" fill="#18181b" font-family="${font}" font-size="29" font-weight="800">Worklazy Tools</text>
  <text x="246" y="190" fill="${accent}" font-family="${font}" font-size="20" font-weight="700" letter-spacing="1">${xml(category)}</text>
  <text x="138" y="315" fill="#18181b" font-family="${font}" font-size="${titleSize}" font-weight="800">${xml(title)}</text>
  <text x="141" y="377" fill="#65656c" font-family="${font}" font-size="${subtitleSize}" font-weight="500">${xml(subtitle)}</text>
  <g transform="translate(138 435)"><rect width="250" height="50" rx="25" fill="${accent}" fill-opacity=".11"/><circle cx="26" cy="25" r="7" fill="${accent}"/><path d="m22 25 3 3 6-7" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/><text x="47" y="33" fill="${accent}" font-family="${font}" font-size="18" font-weight="700">${xml(browserLabel)}</text></g>
  <g transform="translate(406 435)"><rect width="260" height="50" rx="25" fill="#eef1f7"/><path d="M20 25h14M27 18v14" stroke="#4a4a52" stroke-width="2.5" stroke-linecap="round"/><text x="46" y="33" fill="#4a4a52" font-family="${font}" font-size="18" font-weight="700">${xml(accessLabel)}</text></g>
  <text x="1054" y="489" text-anchor="end" fill="#8a8a91" font-family="${font}" font-size="19" font-weight="700">worklazy.net</text>
</svg>`;
}

function fittedSize(value, preferred, threshold, minSize = 42) {
  const weightedLength = Array.from(value).reduce((sum, character) => sum + (/[^\u0000-\u00ff]/.test(character) ? 1.65 : 1), 0);
  if (weightedLength <= threshold) return preferred;
  return Math.max(Math.min(minSize, preferred), Math.floor(preferred * threshold / weightedLength));
}

function xml(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

async function findBrowser() {
  const candidates = [
    process.env.WORKLAZY_CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/snap/bin/chromium",
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Try the next common browser path.
    }
  }
  throw new Error("A Chromium or Chrome executable is required. Set WORKLAZY_CHROME_PATH and try again.");
}
