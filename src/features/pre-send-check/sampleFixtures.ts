import JSZip from "jszip";

import { HWPX_MIMETYPE, writeHwpxZip, type HwpxZipEntry } from "../../utils/hwpxTemplate.ts";

export type SampleLanguage = "ko" | "en";

const HWPX_NS = [
  'xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app"',
  'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"',
  'xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section"',
  'xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"',
  'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head"',
  'xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf"',
].join(" ");

const PACKAGE_NS = [
  HWPX_NS,
  'xmlns:opf="http://www.idpf.org/2007/opf/"',
  'xmlns:dc="http://purl.org/dc/elements/1.1/"',
].join(" ");

function encode(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function escapeXml(value: string): string {
  return value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;");
}

function hexBytes(hex: string): Uint8Array {
  const clean = hex.replace(/\s+/gu, "");
  const bytes = new Uint8Array(clean.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(clean.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

const TINY_PNG = hexBytes(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
);

function writeUint16BE(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = (value >>> 8) & 0xff;
  bytes[offset + 1] = value & 0xff;
}

function writeUint32BE(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

function asciiBytes(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length);
  for (let index = 0; index < value.length; index += 1) bytes[index] = value.charCodeAt(index);
  return bytes;
}

function concatParts(parts: Uint8Array[]): Uint8Array {
  const output = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

/** Minimal JPEG carrying EXIF Make/Model/Artist and GPS coordinates for fixture tests. */
export function createSampleExifJpeg(language: SampleLanguage = "ko"): Uint8Array {
  const make = "SampleCam";
  const model = "SC-100";
  const artist = language === "en" ? "Alex Sample" : "Kim Gasang";
  const software = "Sample Editor 1.0";
  const tiff = new Uint8Array(640);
  tiff[0] = 0x4d; tiff[1] = 0x4d;
  writeUint16BE(tiff, 2, 42);
  writeUint32BE(tiff, 4, 8);
  writeUint16BE(tiff, 8, 6);
  let entry = 10;
  let dataOffset = 10 + 6 * 12 + 4;
  const writeAscii = (tag: number, value: string) => {
    const bytes = new Uint8Array(value.length + 1);
    for (let index = 0; index < value.length; index += 1) bytes[index] = value.charCodeAt(index);
    writeUint16BE(tiff, entry, tag);
    writeUint16BE(tiff, entry + 2, 2);
    writeUint32BE(tiff, entry + 4, bytes.length);
    writeUint32BE(tiff, entry + 8, dataOffset);
    tiff.set(bytes, dataOffset);
    dataOffset += bytes.length + (bytes.length % 2);
    entry += 12;
  };
  writeAscii(0x010f, make);
  writeAscii(0x0110, model);
  writeAscii(0x0131, software);
  writeAscii(0x013b, artist);
  writeAscii(0x0132, "2026:03:05 09:30:00");
  const gpsIfdOffset = dataOffset;
  writeUint16BE(tiff, entry, 0x8825);
  writeUint16BE(tiff, entry + 2, 4);
  writeUint32BE(tiff, entry + 4, 1);
  writeUint32BE(tiff, entry + 8, gpsIfdOffset);
  entry += 12;
  writeUint32BE(tiff, entry, 0);
  let gps = gpsIfdOffset;
  writeUint16BE(tiff, gps, 4);
  gps += 2;
  let gpsData = gps + 4 * 12 + 4;
  writeUint16BE(tiff, gps, 0x0001);
  writeUint16BE(tiff, gps + 2, 2);
  writeUint32BE(tiff, gps + 4, 2);
  tiff[gps + 8] = 0x4e; tiff[gps + 9] = 0;
  gps += 12;
  writeUint16BE(tiff, gps, 0x0002);
  writeUint16BE(tiff, gps + 2, 5);
  writeUint32BE(tiff, gps + 4, 3);
  writeUint32BE(tiff, gps + 8, gpsData);
  writeUint32BE(tiff, gpsData, 37); writeUint32BE(tiff, gpsData + 4, 1); writeUint32BE(tiff, gpsData + 8, 30);
  writeUint32BE(tiff, gpsData + 12, 1); writeUint32BE(tiff, gpsData + 16, 0); writeUint32BE(tiff, gpsData + 20, 1);
  gpsData += 24;
  gps += 12;
  writeUint16BE(tiff, gps, 0x0003);
  writeUint16BE(tiff, gps + 2, 2);
  writeUint32BE(tiff, gps + 4, 2);
  tiff[gps + 8] = 0x45; tiff[gps + 9] = 0;
  gps += 12;
  writeUint16BE(tiff, gps, 0x0004);
  writeUint16BE(tiff, gps + 2, 5);
  writeUint32BE(tiff, gps + 4, 3);
  writeUint32BE(tiff, gps + 8, gpsData);
  writeUint32BE(tiff, gpsData, 127); writeUint32BE(tiff, gpsData + 4, 1); writeUint32BE(tiff, gpsData + 8, 0);
  writeUint32BE(tiff, gpsData + 12, 1); writeUint32BE(tiff, gpsData + 16, 0); writeUint32BE(tiff, gpsData + 20, 1);
  gpsData += 24;
  gps += 12;
  writeUint32BE(tiff, gps, 0);
  const tiffBytes = tiff.subarray(0, gpsData);
  const exifPayload = concatParts([asciiBytes("Exif\0\0"), tiffBytes]);
  const app1 = new Uint8Array(4 + exifPayload.length);
  app1[0] = 0xff; app1[1] = 0xe1;
  writeUint16BE(app1, 2, exifPayload.length + 2);
  app1.set(exifPayload, 4);
  const app0 = new Uint8Array([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  const eoi = new Uint8Array([0xff, 0xd9]);
  return concatParts([new Uint8Array([0xff, 0xd8]), app0, app1, eoi]);
}

function hwpxParagraph(text: string, id: number): string {
  return `<hp:p id="${id}" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>${escapeXml(text)}</hp:t></hp:run></hp:p>`;
}

function hwpxTableCell(row: number, col: number, contentXml: string, rowSpan = 1, colSpan = 1): string {
  return '<hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0">'
    + '<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">'
    + `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${contentXml}</hp:run></hp:p>`
    + "</hp:subList>"
    + `<hp:cellAddr colAddr="${col}" rowAddr="${row}"/>`
    + `<hp:cellSpan colSpan="${colSpan}" rowSpan="${rowSpan}"/>`
    + '<hp:cellSz width="12000" height="1200"/><hp:cellMargin left="510" right="510" top="141" bottom="141"/></hp:tc>';
}

function hwpxTable(rows: string[][]): string {
  const cells = rows.map((row, rowIndex) => `<hp:tr>${row.map((cell, colIndex) => hwpxTableCell(rowIndex, colIndex, `<hp:t>${escapeXml(cell)}</hp:t>`)).join("")}</hp:tr>`).join("");
  return '<hp:p paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">'
    + `<hp:run charPrIDRef="0"><hp:tbl id="1" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="NONE" repeatHeader="0" rowCnt="${rows.length}" colCnt="${rows[0]?.length ?? 1}" cellSpacing="0" borderFillIDRef="1" noAdjust="0">${cells}</hp:tbl></hp:run></hp:p>`;
}

function hwpxContentHpf(language: SampleLanguage, predecessor: boolean): string {
  const ko = language === "ko";
  const creator = predecessor ? (ko ? "이예시" : "Alex Sample") : (ko ? "박이전" : "Jordan Former");
  const lastModifiedBy = ko ? "이예시" : "Alex Sample";
  const title = predecessor
    ? (ko ? "발송 전 점검 견본 (이전본)" : "Pre-send check sample (previous version)")
    : (ko ? "발송 전 점검 견본" : "Pre-send check sample");
  const subject = ko ? "문서 점검 연습용 가상 문서" : "Fictional document for pre-send check practice";
  const keywords = ko ? "견본,점검,가상" : "sample,check,fictional";
  const description = ko ? "실존 인물과 기관을 사용하지 않은 가상 견본입니다." : "Fictional sample that uses no real people or organizations.";
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + `<opf:package ${PACKAGE_NS} version="" unique-identifier="" id="">`
    + "<opf:metadata>"
    + `<dc:title>${escapeXml(title)}</dc:title>`
    + `<opf:subject>${escapeXml(subject)}</opf:subject>`
    + `<opf:meta name="creator" content="text">${escapeXml(creator)}</opf:meta>`
    + `<opf:meta name="lastModifiedBy" content="text">${escapeXml(lastModifiedBy)}</opf:meta>`
    + '<opf:meta name="CreatedDate" content="text">2026-03-05</opf:meta>'
    + '<opf:meta name="ModifiedDate" content="text">2026-03-05</opf:meta>'
    + `<opf:meta name="keyword" content="text">${escapeXml(keywords)}</opf:meta>`
    + `<opf:meta name="description" content="text">${escapeXml(description)}</opf:meta>`
    + "</opf:metadata>"
    + "<opf:manifest>"
    + '<opf:item id="header" href="Contents/header.xml" media-type="application/xml"/>'
    + '<opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/>'
    + '<opf:item id="previewText" href="Preview/PrvText.txt" media-type="text/plain"/>'
    + '<opf:item id="previewImage" href="Preview/PrvImage.png" media-type="image/png"/>'
    + '<opf:item id="image1" href="BinData/sample.jpg" media-type="image/jpeg"/>'
    + '<opf:item id="ole1" href="BinData/embedded.ole" media-type="application/octet-stream"/>'
    + "</opf:manifest>"
    + '<opf:spine><opf:itemref idref="header" linear="yes"/><opf:itemref idref="section0" linear="yes"/></opf:spine>'
    + "</opf:package>";
}

function hwpxHeaderXml(language: SampleLanguage): string {
  const author = language === "ko" ? "박이전" : "Jordan Former";
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + `<hh:head ${HWPX_NS} version="1.2" secCnt="1">`
    + '<hh:beginNum page="1" footnote="1" endnote="1" pic="1" tbl="1" equation="1"/>'
    + "<hh:refList>"
    + '<hh:charProperties itemCnt="2">'
    + '<hh:charPr id="0" height="1000" textColor="#000000" shadeColor="#FFFFFF" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="0"/>'
    + '<hh:charPr id="1" height="1000" textColor="#1D4ED8" shadeColor="#FFFFFF" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="0"/>'
    + "</hh:charProperties>"
    + '<hh:paraProperties itemCnt="1"><hh:paraPr id="0"><hh:align horizontal="JUSTIFY" vertical="BASELINE"/></hh:paraPr></hh:paraProperties>'
    + '<hh:styles itemCnt="1"><hh:style id="0" type="PARA" name="Normal" englishName="Normal" paraPrIDRef="0" charPrIDRef="0" nextStyleIDRef="0" langID="1042" lockForm="0"/></hh:styles>'
    + '<hh:trackChanges itemCnt="2">'
    + '<hh:trackChange type="Delete" date="2026-03-05T09:05:00Z" authorID="1" hide="1" id="1"/>'
    + '<hh:trackChange type="Insert" date="2026-03-05T09:00:00Z" authorID="1" hide="0" id="2"/>'
    + "</hh:trackChanges>"
    + '<hh:trackChangeAuthors itemCnt="1"><hh:trackChangeAuthor id="1" name="' + escapeXml(author) + '" mark="1"/></hh:trackChangeAuthors>'
    + "</hh:refList>"
    + '<hh:compatibleDocument targetProgram="HWP201X"><hh:layoutCompatibility/></hh:compatibleDocument>'
    + "</hh:head>";
}

function hwpxSectionXml(language: SampleLanguage, predecessor: boolean): string {
  const ko = language === "ko";
  const title = predecessor
    ? (ko ? "발송 전 점검 견본 (이전본)" : "Pre-send check sample (previous version)")
    : (ko ? "발송 전 점검 견본" : "Pre-send check sample");
  const bodyRuns = ko
    ? [
        '<hp:run charPrIDRef="0"><hp:t>본 문서는 </hp:t></hp:run>',
        '<hp:run charPrIDRef="1"><hp:t>김가상</hp:t></hp:run>',
        '<hp:run charPrIDRef="0"><hp:t> 담당자가 작성한 가상기획팀 견본입니다. </hp:t></hp:run>',
        `<hp:run charPrIDRef="0"><hp:t>${predecessor ? "이전 검토 문구 박이전" : "전임 담당자 박이전 흔적이 남아 있습니다."}</hp:t></hp:run>`,
      ]
    : [
        '<hp:run charPrIDRef="0"><hp:t>This fictional sample was prepared by </hp:t></hp:run>',
        '<hp:run charPrIDRef="1"><hp:t>Alex Sample</hp:t></hp:run>',
        '<hp:run charPrIDRef="0"><hp:t> for the Sample Planning Team. </hp:t></hp:run>',
        `<hp:run charPrIDRef="0"><hp:t>${predecessor ? "Previous review note by Jordan Former" : "A trace of former owner Jordan Former remains."}</hp:t></hp:run>`,
      ];
  const dateText = ko
    ? "점검일: 2026년 2월 30일 (화요일), 회신 기한: 2026년 3월 5일 화요일. 붙임 1 참고, 별첨 2 확인, 붙임 참조."
    : "Review date: February 30, 2026 (Tuesday), reply due: March 5, 2026 (Tuesday). See Attachment 1, Appendix 2, and attached reference.";
  const attachmentLine = ko ? "붙임 1. 가상 일정표" : "Attachment 1. Sample schedule";
  const highlightText = ko ? "강조 표시 문구" : "Highlighted draft text";
  const insertText = ko ? "추가 문구" : "Inserted draft text";
  const deleteText = ko ? "삭제 문구" : "Deleted draft text";
  const fieldDate = "2026-03-05";
  const dateFieldName = ko ? "작성일" : "Date";
  const clickGuide = ko ? "부서명을 입력하세요" : "Enter department name";
  const tabLine = ko ? "항목" : "Item";
  const tabValue = ko ? "값" : "Value";
  const lineTwo = ko ? "다음 줄" : "Next line";
  const hiddenText = ko ? "숨은 설명 문구" : "Hidden comment text";
  const memoText = ko ? "초안 메모는 발송 전에 지웁니다." : "Remove this draft memo before sending.";
  const memoAuthor = ko ? "이예시" : "Alex Sample";
  const pictureComment = "C:\\Users\\former\\sample.jpg";
  const approvalRows = ko
    ? [["담당", "기안", "결재"], ["김가상", "이예시", "가상팀장"]]
    : [["Prepared", "Reviewed", "Approved"], ["Alex Sample", "Jordan Former", "Sample Manager"]];
  const normalRows = ko
    ? [["항목", "내용"], ["가상 일정", "2026년 2월 30일"]]
    : [["Item", "Detail"], ["Sample schedule", "February 30, 2026"]];
  const previewText = ko
    ? "이전 미리보기 캐시: 본문과 다른 문구"
    : "Old preview cache: text that differs from the body";
  void previewText;
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + `<hs:sec ${HWPX_NS}>`
    + hwpxParagraph(title, 1)
    + `<hp:p id="2" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">${bodyRuns.join("")}</hp:p>`
    + hwpxParagraph(dateText, 3)
    + hwpxParagraph(attachmentLine, 4)
    + `<hp:p id="5" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">`
    + `<hp:run charPrIDRef="0"><hp:t><hp:markpenBegin Id=""/>${escapeXml(highlightText)}<hp:markpenEnd Id=""/></hp:t></hp:run>`
    + "</hp:p>"
    + `<hp:p id="6" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">`
    + `<hp:run charPrIDRef="0"><hp:t><hp:insertBegin Id="10" TcId="2"/>${escapeXml(insertText)}<hp:insertEnd Id="10" TcId="2" paraend="0"/><hp:deleteBegin Id="11" TcId="1"/>${escapeXml(deleteText)}<hp:deleteEnd Id="11" TcId="1" paraend="0"/></hp:t></hp:run>`
    + "</hp:p>"
    + `<hp:p id="7" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">`
    + `<hp:run charPrIDRef="0"><hp:ctrl><hp:fieldBegin id="date1" type="DATE" name="date"><hp:parameters cnt="2" name=""><hp:stringParam name="Command">DATE</hp:stringParam><hp:stringParam name="Direction">${escapeXml(dateFieldName)}</hp:stringParam></hp:parameters></hp:fieldBegin></hp:ctrl></hp:run>`
    + `<hp:run charPrIDRef="0"><hp:t>${fieldDate}</hp:t></hp:run>`
    + `<hp:run charPrIDRef="0"><hp:ctrl><hp:fieldEnd beginIDRef="date1"/></hp:ctrl><hp:t> </hp:t></hp:run>`
    + `<hp:run charPrIDRef="0"><hp:ctrl><hp:fieldBegin id="click1" type="CLICK_HERE" name="dept"><hp:parameters cnt="2" name=""><hp:stringParam name="Command">Clickhere:set:77:Direction:wstring:${clickGuide.length}:${escapeXml(clickGuide)} HelpState:wstring:4:dept</hp:stringParam><hp:stringParam name="Direction">${escapeXml(clickGuide)}</hp:stringParam></hp:parameters></hp:fieldBegin></hp:ctrl></hp:run>`
    + `<hp:run charPrIDRef="0"><hp:t>${escapeXml(clickGuide)}</hp:t></hp:run>`
    + `<hp:run charPrIDRef="0"><hp:ctrl><hp:fieldEnd beginIDRef="click1"/></hp:ctrl><hp:t> </hp:t></hp:run>`
    + `<hp:run charPrIDRef="0"><hp:ctrl><hp:fieldBegin id="link1" type="HYPERLINK" name=""><hp:parameters cnt="2" name=""><hp:stringParam name="Path">https://example.invalid/actual</hp:stringParam><hp:stringParam name="Command">https\://example.invalid/actual;1;0;0;</hp:stringParam></hp:parameters></hp:fieldBegin></hp:ctrl></hp:run>`
    + `<hp:run charPrIDRef="0"><hp:t>https://example.invalid/visible</hp:t></hp:run>`
    + `<hp:run charPrIDRef="0"><hp:ctrl><hp:fieldEnd beginIDRef="link1"/></hp:ctrl><hp:t/></hp:run>`
    + "</hp:p>"
    + `<hp:p id="8" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">`
    + `<hp:run charPrIDRef="0"><hp:t>${escapeXml(tabLine)}<hp:tab/>${escapeXml(tabValue)}<hp:lineBreak/>${escapeXml(lineTwo)}<hp:nbSpace/>end</hp:t></hp:run>`
    + "</hp:p>"
    + `<hp:hiddenComment><hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>${escapeXml(hiddenText)}</hp:t></hp:run></hp:p></hp:hiddenComment>`
    + `<hp:p id="9" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">`
    + `<hp:run charPrIDRef="0"><hp:ctrl><hp:fieldBegin id="memo1" type="MEMO" name=""><hp:parameters cnt="3" name=""><hp:stringParam name="Author">${escapeXml(memoAuthor)}</hp:stringParam><hp:stringParam name="CreateDateTime">2026-03-05T09:30:00Z</hp:stringParam><hp:stringParam name="ID">memo1</hp:stringParam></hp:parameters><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0"><hp:p id="10" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>${escapeXml(memoText)}</hp:t></hp:run></hp:p></hp:subList></hp:fieldBegin></hp:ctrl><hp:ctrl><hp:fieldEnd beginIDRef="memo1"/></hp:ctrl></hp:run>`
    + "</hp:p>"
    + hwpxTable(normalRows)
    + hwpxTable(approvalRows)
    + `<hp:p id="11" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:pic id="pic1"><hp:shapeComment>${escapeXml(pictureComment)}</hp:shapeComment><hp:img binaryItemIDRef="image1"/></hp:pic></hp:run></hp:p>`
    + `<hp:p id="12" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:ole id="ole1" binaryItemIDRef="ole1"/></hp:run></hp:p>`
    + "</hs:sec>";
}

async function buildSampleHwpxEntries(language: SampleLanguage, predecessor: boolean): Promise<HwpxZipEntry[]> {
  const ko = language === "ko";
  const jpeg = createSampleExifJpeg(language);
  const previewText = ko
    ? (predecessor ? "이전본 미리보기 캐시 문구" : "이전 미리보기 캐시: 본문과 다른 문구")
    : (predecessor ? "Previous version preview cache text" : "Old preview cache: text that differs from the body");
  const historyText = predecessor ? "version-1 predecessor" : "version-2 current";
  return [
    { filename: "mimetype", bytes: encode(HWPX_MIMETYPE) },
    { filename: "version.xml", bytes: encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="0" buildNumber="1" os="1" xmlVersion="1.5" application="Hancom Office Hangul" appVersion="11, 0, 0, 3524 WIN32LEWindows_8"/>') },
    { filename: "META-INF/container.xml", bytes: encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/></ocf:rootfiles></ocf:container>') },
    { filename: "META-INF/manifest.xml", bytes: encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>') },
    { filename: "Contents/content.hpf", bytes: encode(hwpxContentHpf(language, predecessor)) },
    { filename: "Contents/header.xml", bytes: encode(hwpxHeaderXml(language)) },
    { filename: "Contents/section0.xml", bytes: encode(hwpxSectionXml(language, predecessor)) },
    { filename: "Preview/PrvText.txt", bytes: encode(previewText) },
    { filename: "Preview/PrvImage.png", bytes: TINY_PNG },
    { filename: "BinData/sample.jpg", bytes: jpeg },
    { filename: "BinData/embedded.ole", bytes: encode("sample-embedded-ole-bytes") },
    { filename: "DocHistory/VersionLog0", bytes: encode(historyText) },
  ];
}

export async function createSampleHwpx(language: SampleLanguage = "ko"): Promise<Uint8Array> {
  return writeHwpxZip(await buildSampleHwpxEntries(language, false));
}

export async function createSamplePredecessorHwpx(language: SampleLanguage = "ko"): Promise<Uint8Array> {
  return writeHwpxZip(await buildSampleHwpxEntries(language, true));
}

function docxWordParagraph(text: string, runsXml?: string): string {
  if (runsXml) return `<w:p>${runsXml}</w:p>`;
  return `<w:p><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
}

function docxField(instr: string, result: string): string {
  return '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>'
    + `<w:r><w:instrText xml:space="preserve">${escapeXml(instr)}</w:instrText></w:r>`
    + '<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
    + `<w:r><w:t>${escapeXml(result)}</w:t></w:r>`
    + '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';
}

function docxTable(rows: string[][], colCount: number): string {
  const grid = `<w:tblGrid>${Array.from({ length: colCount }, () => '<w:gridCol w:w="2400"/>').join("")}</w:tblGrid>`;
  const body = rows.map((row) => `<w:tr>${row.map((cell) => `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>${escapeXml(cell)}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`).join("");
  return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>${grid}${body}</w:tbl>`;
}

function docxDocumentXml(language: SampleLanguage): string {
  const ko = language === "ko";
  const title = ko ? "발송 전 점검 견본" : "Pre-send check sample";
  const splitName = ko
    ? '<w:r><w:t>김가</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>상</w:t></w:r>'
    : '<w:r><w:t>Alex </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>Sample</w:t></w:r>';
  const body = ko
    ? `<w:p><w:r><w:t xml:space="preserve">담당자 </w:t></w:r>${splitName}<w:r><w:t xml:space="preserve"> 의견입니다. 가상기획팀 전임자 박이전 흔적이 남아 있습니다.</w:t></w:r></w:p>`
    : `<w:p><w:r><w:t xml:space="preserve">Prepared by </w:t></w:r>${splitName}<w:r><w:t xml:space="preserve"> for the Sample Planning Team. A trace of former owner Jordan Former remains.</w:t></w:r></w:p>`;
  const dates = ko
    ? "점검일: 2026년 2월 30일 (화요일), 회신 기한: 2026년 3월 5일 화요일. 붙임 1 참고, 별첨 참조."
    : "Review date: February 30, 2026 (Tuesday), reply due: March 5, 2026 (Tuesday). See Attachment 1 and attached reference.";
  const highlightParagraph = ko
    ? '<w:p><w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>강조 표시 문구</w:t></w:r><w:r><w:rPr><w:vanish/></w:rPr><w:t>숨은 문구</w:t></w:r></w:p>'
    : '<w:p><w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>Highlighted draft text</w:t></w:r><w:r><w:rPr><w:vanish/></w:rPr><w:t>Hidden draft text</w:t></w:r></w:p>';
  const commentParagraph = ko
    ? '<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>검토 의견을 남긴 문단입니다.</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>'
    : '<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>Paragraph with a review comment.</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>';
  const trackedParagraph = ko
    ? '<w:p><w:ins w:id="1" w:author="이예시" w:date="2026-03-05T09:00:00Z"><w:r><w:t>추가 문구</w:t></w:r></w:ins><w:del w:id="2" w:author="이예시" w:date="2026-03-05T09:05:00Z"><w:r><w:delText>삭제 문구</w:delText></w:r></w:del></w:p>'
    : '<w:p><w:ins w:id="1" w:author="Alex Sample" w:date="2026-03-05T09:00:00Z"><w:r><w:t>Inserted draft text</w:t></w:r></w:ins><w:del w:id="2" w:author="Alex Sample" w:date="2026-03-05T09:05:00Z"><w:r><w:delText>Deleted draft text</w:delText></w:r></w:del></w:p>';
  const sdtAlias = ko ? "담당부서" : "Department";
  const sdtValue = ko ? "부서명을 입력하세요" : "Enter department name";
  const sdtParagraph = `<w:p><w:sdt><w:sdtPr><w:alias w:val="${escapeXml(sdtAlias)}"/><w:tag w:val="dept"/><w:showingPlcHdr/></w:sdtPr><w:sdtContent><w:r><w:t>${escapeXml(sdtValue)}</w:t></w:r></w:sdtContent></w:sdt></w:p>`;
  const tabParagraph = ko
    ? '<w:p><w:r><w:t>항목</w:t><w:tab/><w:t>값</w:t><w:br/><w:t>다음 줄</w:t></w:r></w:p>'
    : '<w:p><w:r><w:t>Item</w:t><w:tab/><w:t>Value</w:t><w:br/><w:t>Next line</w:t></w:r></w:p>';
  const linkParagraph = ko
    ? '<w:p><w:hyperlink r:id="rIdLink"><w:r><w:t>견본 링크</w:t></w:r></w:hyperlink><w:r><w:tab/><w:t>끝</w:t></w:r></w:p>'
    : '<w:p><w:hyperlink r:id="rIdLink"><w:r><w:t>Sample link</w:t></w:r></w:hyperlink><w:r><w:tab/><w:t>End</w:t></w:r></w:p>';
  const altPath = "C:\\Users\\former\\sample.jpg";
  const drawingParagraph = `<w:p><w:r><w:drawing><wp:inline><wp:docPr id="1" name="sample.jpg" descr="${escapeXml(altPath)}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="sample.jpg" descr="${escapeXml(altPath)}"/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdImage"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  const approvalRows = ko
    ? [["담당", "기안", "결재"], ["김가상", "이예시", "가상팀장"]]
    : [["Prepared", "Reviewed", "Approved"], ["Alex Sample", "Jordan Former", "Sample Manager"]];
  const normalRows = ko
    ? [["항목", "내용"], ["가상 일정", "2026년 2월 30일"]]
    : [["Item", "Detail"], ["Sample schedule", "February 30, 2026"]];
  const footnoteRef = '<w:p><w:r><w:t>각주 참조 문단</w:t><w:footnoteReference w:id="1"/></w:r><w:r><w:endnoteReference w:id="1"/></w:r></w:p>';
  const enFootnoteRef = '<w:p><w:r><w:t>Note reference paragraph</w:t><w:footnoteReference w:id="1"/></w:r><w:r><w:endnoteReference w:id="1"/></w:r></w:p>';
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
    + ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
    + ' xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"'
    + ' xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
    + ' xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
    + `<w:body>${docxWordParagraph(title)}${body}${docxWordParagraph(dates)}${highlightParagraph}${commentParagraph}`
    + docxField(' DATE \\@ "yyyy-MM-dd" ', "2026-03-05")
    + docxField(' CREATEDATE \\@ "yyyy-MM-dd" ', "2026-03-05")
    + docxField(' AUTHOR \\@ "name" ', ko ? "이예시" : "Alex Sample")
    + docxField(' HYPERLINK "https://example.invalid/field" ', ko ? "필드 링크" : "Field link")
    + `${trackedParagraph}${sdtParagraph}${tabParagraph}${linkParagraph}${drawingParagraph}${docxTable(normalRows, 2)}${docxTable(approvalRows, 3)}${ko ? footnoteRef : enFootnoteRef}`
    + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>';
}

function docxCoreXml(language: SampleLanguage): string {
  const ko = language === "ko";
  const creator = ko ? "박이전" : "Jordan Former";
  const lastModifiedBy = ko ? "이예시" : "Alex Sample";
  const title = ko ? "발송 전 점검 견본" : "Pre-send check sample";
  const subject = ko ? "가상 점검 문서" : "Fictional pre-send sample";
  const keywords = ko ? "견본,점검,가상" : "sample,check,fictional";
  const description = ko ? "가상 인물과 가상 기관만 사용합니다." : "Uses only fictional people and fictional organizations.";
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"'
    + ' xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/"'
    + ' xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
    + `<dc:title>${escapeXml(title)}</dc:title><dc:subject>${escapeXml(subject)}</dc:subject>`
    + `<dc:creator>${escapeXml(creator)}</dc:creator><cp:lastModifiedBy>${escapeXml(lastModifiedBy)}</cp:lastModifiedBy>`
    + `<cp:keywords>${escapeXml(keywords)}</cp:keywords><dc:description>${escapeXml(description)}</dc:description>`
    + '<dcterms:created xsi:type="dcterms:W3CDTF">2026-03-05T09:00:00Z</dcterms:created>'
    + '<dcterms:modified xsi:type="dcterms:W3CDTF">2026-03-05T10:00:00Z</dcterms:modified>'
    + "<cp:revision>3</cp:revision><cp:lastPrinted>2026-03-04T08:00:00Z</cp:lastPrinted>"
    + "</cp:coreProperties>";
}

function docxAppXml(language: SampleLanguage): string {
  const ko = language === "ko";
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"'
    + ' xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">'
    + `<Application>Sample Editor</Application><AppVersion>1.0</AppVersion>`
    + `<Company>${ko ? "가상기획팀" : "Sample Planning Team"}</Company>`
    + `<Manager>${ko ? "가상관리자" : "Sample Manager"}</Manager>`
    + "<Template>SampleTemplate.dotx</Template><TotalTime>42</TotalTime><Revision>3</Revision>"
    + "</Properties>";
}

function docxCustomXml(language: SampleLanguage): string {
  const ko = language === "ko";
  const owner = ko ? "박이전" : "Jordan Former";
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties"'
    + ' xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">'
    + `<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="FormerOwner"><vt:lpwstr>${escapeXml(owner)}</vt:lpwstr></property>`
    + '<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="3" name="ReviewCycle"><vt:lpwstr>2</vt:lpwstr></property>'
    + "</Properties>";
}

function docxStylesXml(): string {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
    + "</w:styles>";
}

function docxCommentsXml(language: SampleLanguage): string {
  const ko = language === "ko";
  const author = ko ? "이예시" : "Alex Sample";
  const text = ko ? "초안 메모는 발송 전에 지웁니다." : "Remove this draft memo before sending.";
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + `<w:comment w:id="0" w:author="${escapeXml(author)}" w:date="2026-03-05T09:30:00Z" w:initials="AS"><w:p><w:r><w:t>${escapeXml(text)}</w:t></w:r></w:p></w:comment>`
    + "</w:comments>";
}

function docxFootnotesXml(language: SampleLanguage): string {
  const text = language === "ko" ? "가상 각주 문구" : "Sample footnote text";
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>'
    + '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>'
    + `<w:footnote w:id="1"><w:p><w:r><w:t>${escapeXml(text)}</w:t></w:r></w:p></w:footnote>`
    + "</w:footnotes>";
}

function docxEndnotesXml(language: SampleLanguage): string {
  const text = language === "ko" ? "가상 미주 문구" : "Sample endnote text";
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:endnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + '<w:endnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:endnote>'
    + '<w:endnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:endnote>'
    + `<w:endnote w:id="1"><w:p><w:r><w:t>${escapeXml(text)}</w:t></w:r></w:p></w:endnote>`
    + "</w:endnotes>";
}

function docxContentTypesXml(): string {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Default Extension="jpg" ContentType="image/jpeg"/>'
    + '<Default Extension="png" ContentType="image/png"/>'
    + '<Default Extension="xlsx" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"/>'
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
    + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
    + '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>'
    + '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>'
    + '<Override PartName="/word/endnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml"/>'
    + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
    + '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>'
    + '<Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/>'
    + "</Types>";
}

function docxRootRelsXml(): string {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
    + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
    + '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>'
    + '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties" Target="docProps/custom.xml"/>'
    + '<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate" Target="https://example.invalid/template.dotx" TargetMode="External"/>'
    + "</Relationships>";
}

function docxDocumentRelsXml(): string {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
    + '<Relationship Id="rIdComments" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>'
    + '<Relationship Id="rIdFootnotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/>'
    + '<Relationship Id="rIdEndnotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes" Target="endnotes.xml"/>'
    + '<Relationship Id="rIdLink" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.invalid/sample" TargetMode="External"/>'
    + '<Relationship Id="rIdImage" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/sample.jpg"/>'
    + '<Relationship Id="rIdOle" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject" Target="embeddings/sample.xlsx"/>'
    + "</Relationships>";
}

async function buildEmbeddedXlsx(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>');
  zip.file("_rels/.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  zip.file("xl/workbook.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="Sample" sheetId="1" r:id="rId1" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/></sheets></workbook>');
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

export async function createSampleDocx(language: SampleLanguage = "ko"): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", docxContentTypesXml());
  zip.file("_rels/.rels", docxRootRelsXml());
  zip.file("word/document.xml", docxDocumentXml(language));
  zip.file("word/_rels/document.xml.rels", docxDocumentRelsXml());
  zip.file("word/styles.xml", docxStylesXml());
  zip.file("word/comments.xml", docxCommentsXml(language));
  zip.file("word/footnotes.xml", docxFootnotesXml(language));
  zip.file("word/endnotes.xml", docxEndnotesXml(language));
  zip.file("docProps/core.xml", docxCoreXml(language));
  zip.file("docProps/app.xml", docxAppXml(language));
  zip.file("docProps/custom.xml", docxCustomXml(language));
  zip.file("word/media/sample.jpg", createSampleExifJpeg(language));
  zip.file("word/media/logo.png", TINY_PNG);
  zip.file("word/embeddings/sample.xlsx", await buildEmbeddedXlsx());
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 6 } });
}
