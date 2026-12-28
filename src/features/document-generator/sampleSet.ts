import ExcelJS from 'exceljs';
import PizZip from 'pizzip';

import { HWPX_MIMETYPE, writeHwpxZip, type HwpxZipEntry } from '../../utils/hwpxTemplate.ts';
import type { GeneratorLanguage } from './types.ts';

export interface SampleGeneratorSet {
  template: File;
  data: File;
  pattern: string;
  variables: string[];
}
export interface SampleHwpxGeneratorSet extends SampleGeneratorSet {
  templateFile: File;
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

const HWPX_NS = [
  'xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app"',
  'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"',
  'xmlns:hp10="http://www.hancom.co.kr/hwpml/2016/paragraph"',
  'xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section"',
  'xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"',
  'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head"',
  'xmlns:hhs="http://www.hancom.co.kr/hwpml/2011/history"',
  'xmlns:hm="http://www.hancom.co.kr/hwpml/2011/master-page"',
  'xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf"',
  'xmlns:dc="http://purl.org/dc/elements/1.1/"',
  'xmlns:opf="http://www.idpf.org/2007/opf/"',
  'xmlns:epub="http://www.idpf.org/2007/ops"',
  'xmlns:ooxmlchart="http://www.hancom.co.kr/hwpml/2016/ooxmlchart"',
  'xmlns:hwpunitchar="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar"',
  'xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"',
].join(' ');

const HWPX_SECTION_HEAD = `<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:secPr id="" textDirection="HORIZONTAL" spaceColumns="0" tabStop="8000" tabStopVal="4000" tabStopUnit="HWPUNIT" outlineShapeIDRef="0" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0"><hp:grid lineGrid="0" charGrid="0" wonggojiFormat="0"/><hp:startNum pageStartsOn="BOTH" page="0" pic="0" tbl="0" equation="0"/><hp:visibility hideFirstHeader="0" hideFirstFooter="0" hideFirstMasterPage="0" border="SHOW_ALL" fill="SHOW_ALL" hideFirstPageNum="0" hideFirstEmptyLine="0" showLineNumber="0"/><hp:lineNumberShape restartType="0" countBy="0" distance="0" startNumber="0"/><hp:pagePr landscape="WIDELY" width="59528" height="84188" gutterType="LEFT_ONLY"><hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5669" bottom="4252"/></hp:pagePr><hp:footNotePr><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/><hp:noteLine length="0" type="NONE" width="0.1 mm" color="#000000"/><hp:noteSpacing betweenNotes="0" belowLine="0" aboveLine="0"/><hp:numbering type="CONTINUOUS" newNum="0"/><hp:placement place="EACH_COLUMN" beneathText="0"/></hp:footNotePr><hp:endNotePr><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/><hp:noteLine length="0" type="NONE" width="0.1 mm" color="#000000"/><hp:noteSpacing betweenNotes="0" belowLine="0" aboveLine="0"/><hp:numbering type="CONTINUOUS" newNum="0"/><hp:placement place="END_OF_DOCUMENT" beneathText="0"/></hp:endNotePr><hp:pageBorderFill type="BOTH" borderFillIDRef="0" textBorder="CONTENT" headerInside="0" footerInside="0" fillArea="PAPER"><hp:offset left="0" right="0" top="0" bottom="0"/></hp:pageBorderFill></hp:secPr><hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl></hp:run></hp:p>`;

function hpParagraph(id: number, runs: readonly string[]): string {
  return `<hp:p id="${id}" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">${runs.map(text => `<hp:run charPrIDRef="0"><hp:t>${escapeXml(text)}</hp:t></hp:run>`).join('')}</hp:p>`;
}

function buildHwpxSampleXml(language: GeneratorLanguage): string {
  const paragraphs = language === 'ko'
    ? [
        ['수료증'],
        ['연번: {연번}'],
        ['{', '성명', '}'],
        ['위 사람은'],
        ['{과정명}'],
        ['과정을 성실히 수료하였음을 증명합니다.'],
        ['수료일: {수료일}'],
      ]
    : [
        ['Certificate of Completion'],
        ['No: {No}'],
        ['{', 'Name', '}'],
        ['has successfully completed the'],
        ['{Course}'],
        ['course.'],
        ['Date: {Date}'],
      ];
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><hs:sec ${HWPX_NS}>${HWPX_SECTION_HEAD}${paragraphs.map((runs, index) => hpParagraph(index + 1, runs)).join('')}</hs:sec>`;
}

function buildHwpxSampleEntries(language: GeneratorLanguage): HwpxZipEntry[] {
  const encode = (value: string) => new TextEncoder().encode(value);
  return [
    { filename: 'mimetype', bytes: encode(HWPX_MIMETYPE) },
    { filename: 'version.xml', bytes: encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="0" buildNumber="1" os="1" xmlVersion="1.5" application="Hancom Office Hangul" appVersion="11, 0, 0, 3524 WIN32LEWindows_8"/>`) },
    { filename: 'META-INF/container.xml', bytes: encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/><ocf:rootfile full-path="META-INF/container.rdf" media-type="application/rdf+xml"/></ocf:rootfiles></ocf:container>`) },
    { filename: 'META-INF/manifest.xml', bytes: encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>`) },
    { filename: 'Contents/content.hpf', bytes: encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><opf:package ${HWPX_NS} version="" unique-identifier="" id=""><opf:metadata><opf:title/><opf:language>${language}</opf:language><opf:meta name="creator" content="text">worklazytools</opf:meta><opf:meta name="CreatedDate" content="text"/><opf:meta name="ModifiedDate" content="text"/></opf:metadata><opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/><opf:item id="settings" href="settings.xml" media-type="application/xml"/></opf:manifest><opf:spine><opf:itemref idref="header" linear="yes"/><opf:itemref idref="section0" linear="yes"/></opf:spine></opf:package>`) },
    { filename: 'Contents/header.xml', bytes: encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><hh:head ${HWPX_NS} version="1.2" secCnt="1"><hh:beginNum page="1" footnote="1" endnote="1" pic="1" tbl="1" equation="1"/><hh:refList></hh:refList><hh:compatibleDocument targetProgram="HWP201X"><hh:layoutCompatibility/></hh:compatibleDocument><hh:docOption><hh:linkinfo path="" pageInherit="0" footnoteInherit="0"/></hh:docOption><hh:trackchageConfig flags="56"/></hh:head>`) },
    { filename: 'Contents/section0.xml', bytes: encode(buildHwpxSampleXml(language)) },
    { filename: 'Preview/PrvText.txt', bytes: encode(language === 'ko' ? '수료증' : 'Certificate of Completion') },
    { filename: 'settings.xml', bytes: encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><ha:HWPApplicationSetting xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"><ha:CaretPosition listIDRef="0" paraIDRef="0" pos="0"/></ha:HWPApplicationSetting>`) },
  ];
}

export async function createSampleHwpxTemplate(language: GeneratorLanguage): Promise<File> {
  const bytes = await writeHwpxZip(buildHwpxSampleEntries(language));
  return new File([bytes], language === 'ko' ? 'sample-completion-certificate.hwpx' : 'sample-completion-certificate-en.hwpx', { type: 'application/hwp+zip' });
}

async function buildHwpxRoster(language: GeneratorLanguage): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Worklazy Tools';
  workbook.created = new Date();
  workbook.modified = new Date();
  const sheet = workbook.addWorksheet(language === 'ko' ? '수료자 명단' : 'Completion Roster');
  const rows = language === 'ko'
    ? [
        ['연번', '성명', '과정명', '수료일', '', '메모', '메모'],
        [1, '김민수', '문서 자동화 실무', '2026-03-05', 'stray', '첫 메모', '중복 메모 1'],
        [2, '이영희', '문서 자동화 실무', '2026-03-05', 'stray', '첫 메모', '중복 메모 2'],
        [3, '박지훈', '한글 양식 설계', '2026-03-06', 'stray', '첫 메모', '중복 메모 3'],
        [4, '최서연', '한글 양식 설계', '2026-03-06', 'stray', '첫 메모', '중복 메모 4'],
        [5, '정도윤', '데이터 편집 입문', '2026-03-07', 'stray', '첫 메모', '중복 메모 5'],
      ]
    : [
        ['No', 'Name', 'Course', 'Date', '', 'Memo', 'Memo'],
        [1, 'Min Kim', 'Document Automation', '2026-03-05', 'stray', 'First memo', 'Duplicate memo 1'],
        [2, 'Young Lee', 'Document Automation', '2026-03-05', 'stray', 'First memo', 'Duplicate memo 2'],
        [3, 'Jihoon Park', 'HWPX Template Design', '2026-03-06', 'stray', 'First memo', 'Duplicate memo 3'],
        [4, 'Seoyeon Choi', 'HWPX Template Design', '2026-03-06', 'stray', 'First memo', 'Duplicate memo 4'],
        [5, 'Doyun Jung', 'Data Editing Basics', '2026-03-07', 'stray', 'First memo', 'Duplicate memo 5'],
      ];
  rows.forEach(row => sheet.addRow(row));
  rows[0].forEach((_, index) => { sheet.getColumn(index + 1).width = index === 4 ? 10 : 20; });
  return new Uint8Array(await workbook.xlsx.writeBuffer() as ArrayBuffer);
}

export async function createSampleHwpxGeneratorSet(language: GeneratorLanguage): Promise<SampleHwpxGeneratorSet> {
  const template = await createSampleHwpxTemplate(language);
  const rosterBytes = await buildHwpxRoster(language);
  const variables = language === 'ko' ? ['연번', '성명', '과정명', '수료일'] : ['No', 'Name', 'Course', 'Date'];
  const pattern = language === 'ko' ? '{연번}_{성명}_수료증.hwpx' : '{No}_{Name}_certificate.hwpx';
  return {
    template,
    templateFile: template,
    data: new File([rosterBytes], language === 'ko' ? 'sample-completion-roster.xlsx' : 'sample-completion-roster-en.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    pattern,
    variables,
  };
}
