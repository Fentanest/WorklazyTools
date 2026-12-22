import ExcelJS from 'exceljs';
import PizZip from 'pizzip';

import type { GeneratorLanguage } from './types.ts';

export interface SampleGeneratorSet {
  template: File;
  data: File;
  pattern: string;
  variables: string[];
}

function sampleDocumentXml(title: string, lines: string[]): string {
  const paragraphs = [title, ...lines].map((text) => `<w:p><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`).join('');
  return `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`;
}

function escapeXml(value: string) {
  return value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');
}

function buildTemplate(language: GeneratorLanguage): Uint8Array {
  const zip = new PizZip();
  const types = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>';
  const rootRels = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';
  const documentRels = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>';
  const styles = '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>';
  const document = language === 'ko'
    ? sampleDocumentXml('위촉장', ['연번: {연번}', '성명: {성명}', '소속: {소속}', '직위: {직위}', '발급일: {발급일}'])
    : sampleDocumentXml('Certificate of Appointment', ['No: {No}', 'Name: {Name}', 'Department: {Department}', 'Role: {Role}', 'Issue Date: {IssueDate}']);
  zip.file('[Content_Types].xml', types);
  zip.file('_rels/.rels', rootRels);
  zip.file('word/_rels/document.xml.rels', documentRels);
  zip.file('word/styles.xml', styles);
  zip.file('word/document.xml', document);
  return zip.generate({ type: 'uint8array', compression: 'DEFLATE' });
}

async function buildRoster(language: GeneratorLanguage): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Worklazy Tools';
  workbook.created = new Date();
  workbook.modified = new Date();
  const sheet = workbook.addWorksheet(language === 'ko' ? '명단' : 'Roster');
  const rows = language === 'ko'
    ? [
        ['연번', '성명', '소속', '직위', '발급일', '', '메모', '메모'],
        [1, '김민수', '운영팀', '팀장', '2026-03-05', 'stray', '첫 메모', '중복 메모 1'],
        [2, '이영희', '기획팀', '매니저', '2026-03-05', 'stray', '첫 메모', '중복 메모 2'],
        [3, '박지훈', '개발팀', '선임', '2026-03-06', 'stray', '첫 메모', '중복 메모 3'],
        [4, '최서연', '디자인팀', '책임', '2026-03-06', 'stray', '첫 메모', '중복 메모 4'],
        [5, '정도윤', '지원팀', '주임', '2026-03-07', 'stray', '첫 메모', '중복 메모 5'],
      ]
    : [
        ['No', 'Name', 'Department', 'Role', 'IssueDate', '', 'Memo', 'Memo'],
        [1, 'Min Kim', 'Operations', 'Lead', '2026-03-05', 'stray', 'First memo', 'Duplicate memo 1'],
        [2, 'Young Lee', 'Planning', 'Manager', '2026-03-05', 'stray', 'First memo', 'Duplicate memo 2'],
        [3, 'Jihoon Park', 'Engineering', 'Senior', '2026-03-06', 'stray', 'First memo', 'Duplicate memo 3'],
        [4, 'Seoyeon Choi', 'Design', 'Principal', '2026-03-06', 'stray', 'First memo', 'Duplicate memo 4'],
        [5, 'Doyun Jung', 'Support', 'Associate', '2026-03-07', 'stray', 'First memo', 'Duplicate memo 5'],
      ];
  rows.forEach((row) => sheet.addRow(row));
  rows[0].forEach((_, index) => { sheet.getColumn(index + 1).width = index === 5 ? 10 : 16; });
  return new Uint8Array(await workbook.xlsx.writeBuffer() as ArrayBuffer);
}

export async function createSampleGeneratorSet(language: GeneratorLanguage): Promise<SampleGeneratorSet> {
  const templateBytes = buildTemplate(language);
  const rosterBytes = await buildRoster(language);
  const variables = language === 'ko' ? ['연번', '성명', '소속', '직위', '발급일'] : ['No', 'Name', 'Department', 'Role', 'IssueDate'];
  const pattern = language === 'ko' ? '{연번}_{성명}_위촉장.docx' : '{No}_{Name}_certificate.docx';
  return {
    template: new File([templateBytes], language === 'ko' ? 'sample-certificate-template.docx' : 'sample-certificate-template-en.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }),
    data: new File([rosterBytes], language === 'ko' ? 'sample-roster.xlsx' : 'sample-roster-en.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    pattern,
    variables,
  };
}
