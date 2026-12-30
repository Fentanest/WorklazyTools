import type { AppLanguage } from "../../i18n/languages";

const KO = {
  organize: {
    bookmarkToggle: "파일별 첫 쪽 책갈피 만들기",
    bookmarkDescription: "각 파일의 첫 쪽에 책갈피를 만들고 완성된 PDF 목차에 넣습니다.",
    bookmarkTitlesTitle: "파일별 책갈피 제목",
    bookmarkTitleLabel: "파일별 책갈피 제목 편집",
    pageModeToggle: "PDF를 열 때 목차 창 펼치기",
    pageModeDescription: "PDF를 열자마자 책갈피 목차 창을 표시합니다.",
    existingOutlinesNotice: "원본 파일의 세부 책갈피는 옮겨지지 않으며 파일별 새 목차로 만들어집니다",
    a4FitToggle: "비규격 페이지를 A4에 맞추기",
    a4FitDescription: "A4가 아닌 쪽만 비율을 유지해 A4 중앙에 배치합니다. A4 규격 쪽은 링크와 주석을 그대로 둡니다.",
    a4FitNotice: "비규격 쪽을 A4에 맞추면 해당 쪽의 링크·입력 양식이 일반 페이지로 평탄화됩니다",
    landscapeModeLabel: "가로 방향 비규격 페이지 처리",
    landscapeKeep: "가로 A4 유지(기본)",
    landscapeFitPortrait: "세로 A4 안에 맞춤",
    continuePageNumbers: "이어서 전체 쪽 번호 달기",
  },
  finish: {
    bottomMaskToggle: "아래 여백 흰색으로 덮기 (기존 쪽 번호 가리기)",
    bottomMaskDescription: "선택한 쪽의 시각적 하단 전체 폭을 흰색 사각형으로 덮은 뒤 새 쪽 번호를 그 위에 씁니다.",
    bottomMaskWarning: "인쇄·열람용 덮기입니다 — 흰 사각형 아래의 기존 글자 데이터는 파일 안에 남습니다. 민감 정보를 완전히 제거하려면 '개인정보 가리기' 도구를 쓰세요.",
    heightLabel: "덮기 높이",
    unitLabel: "단위",
    unitPercent: "%",
    unitPt: "pt",
    heightHint: "1~25% 또는 8~180 pt",
    percentRange: "% 단위는 1~25 사이여야 합니다.",
    ptRange: "pt 단위는 8~180 사이여야 합니다.",
    heightRequired: "덮기 높이를 입력해 주세요.",
    previewTitle: "필수 미리보기 — 덮기 영역 확인",
    previewDescription: "첫 쪽, 중간 쪽, 끝 쪽의 덮기 미리보기를 확인한 뒤 확인 상자를 선택해야 저장할 수 있습니다.",
    previewPageLabel: (page: number) => `${page}쪽 미리보기`,
    confirmLabel: "위 덮기 미리보기를 모두 확인했습니다",
    confirmRequired: "덮기 미리보기를 확인해야 저장할 수 있습니다.",
  },
};

const EN: typeof KO = {
  organize: {
    bookmarkToggle: "Create a bookmark for each file's first page",
    bookmarkDescription: "Adds a bookmark at each file's first page to the finished PDF table of contents.",
    bookmarkTitlesTitle: "Bookmark titles by file",
    bookmarkTitleLabel: "Edit bookmark title by file",
    pageModeToggle: "Open the bookmarks pane when the PDF opens",
    pageModeDescription: "Shows the bookmarks pane as soon as the PDF opens.",
    existingOutlinesNotice: "Detailed bookmarks from the source files are not carried over; a new file-by-file table of contents is created.",
    a4FitToggle: "Fit non-standard pages to A4",
    a4FitDescription: "Scales only non-A4 pages proportionally and centers them on A4. A4 pages keep their links and annotations.",
    a4FitNotice: "Fitting non-standard pages to A4 flattens links and form fields on those pages into ordinary pages.",
    landscapeModeLabel: "Landscape non-standard pages",
    landscapeKeep: "Keep landscape A4 (default)",
    landscapeFitPortrait: "Fit inside portrait A4",
    continuePageNumbers: "Continue to add page numbers",
  },
  finish: {
    bottomMaskToggle: "Cover the bottom margin in white (hide existing page numbers)",
    bottomMaskDescription: "Covers the full visual bottom edge of selected pages with a white rectangle, then draws the new page number over it.",
    bottomMaskWarning: "This cover is for printing and viewing — the original text data remains in the file beneath the white rectangle. To fully remove sensitive information, use the \"Redact personal information\" tool.",
    heightLabel: "Cover height",
    unitLabel: "Unit",
    unitPercent: "%",
    unitPt: "pt",
    heightHint: "1–25% or 8–180 pt",
    percentRange: "Percent must be between 1 and 25.",
    ptRange: "Points must be between 8 and 180.",
    heightRequired: "Enter a cover height.",
    previewTitle: "Required preview — check the covered area",
    previewDescription: "Review the covered previews of the first, middle, and last pages, then select the confirmation box to enable saving.",
    previewPageLabel: (page: number) => `Page ${page} preview`,
    confirmLabel: "I reviewed all the cover previews above",
    confirmRequired: "Review the cover previews before saving.",
  },
};

export type PdfBinderCopy = typeof KO;

export function pdfBinderCopy(language: AppLanguage): PdfBinderCopy {
  return language === "en" ? EN : KO;
}

export function bookmarkTitleFromFileName(fileName: string): string {
  return fileName.replace(/\.pdf$/iu, "").trim() || fileName;
}
