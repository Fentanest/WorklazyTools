import type { GeneratorLanguage } from './types.ts';

export interface GeneratorExtraCopy {
  legacyHwpAction: string;
  tsvTitle: string;
  tsvDescription: string;
  tsvPlaceholder: string;
  tsvAdd: string;
  tsvEmpty: string;
  tsvAdded: string;
  tsvFailed: string;
  formatTitle: string;
  skipEmptyRows: string;
  thousandsSeparator: string;
  excelDate: string;
}

const copy: Record<GeneratorLanguage, GeneratorExtraCopy> = {
  ko: {
    legacyHwpAction: '한글 편집기에서 열어 HWPX로 저장하기',
    tsvTitle: '웹 표 붙여넣기',
    tsvDescription: '엑셀, 구글 시트, 웹 표에서 복사한 탭 구분 텍스트를 붙여넣어 데이터 소스로 추가합니다.',
    tsvPlaceholder: '탭으로 구분된 표 데이터를 붙여넣으세요.',
    tsvAdd: '붙여넣은 표 추가',
    tsvEmpty: '붙여넣은 표가 비어 있습니다.',
    tsvAdded: '붙여넣은 표를 데이터 소스로 추가했습니다.',
    tsvFailed: '붙여넣은 표를 읽지 못했습니다.',
    formatTitle: '데이터 서식',
    skipEmptyRows: '빈 행 건너뛰기',
    thousandsSeparator: '천 단위 콤마',
    excelDate: '엑셀 날짜 서식',
  },
  en: {
    legacyHwpAction: 'Open in HWP Editor and save as HWPX',
    tsvTitle: 'Paste a web table',
    tsvDescription: 'Paste tab-separated text copied from Excel, Google Sheets, or a web table to add it as a data source.',
    tsvPlaceholder: 'Paste tab-separated table data here.',
    tsvAdd: 'Add pasted table',
    tsvEmpty: 'The pasted table is empty.',
    tsvAdded: 'Added the pasted table as a data source.',
    tsvFailed: 'Could not read the pasted table.',
    formatTitle: 'Data formatting',
    skipEmptyRows: 'Skip empty rows',
    thousandsSeparator: 'Thousands separators',
    excelDate: 'Excel date format',
  },
};

export function generatorExtraCopyFor(language: GeneratorLanguage): GeneratorExtraCopy {
  return copy[language];
}
