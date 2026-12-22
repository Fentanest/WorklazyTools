import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js";

const HWPML_NS = [
  'xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app"',
  'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"',
  'xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section"',
  'xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"',
  'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head"',
  'xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf"',
].join(" ");

function versionXml() {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" tagetApplication="WORDPROCESSOR"'
    + ' major="5" minor="1" micro="0" buildNumber="1" os="1" xmlVersion="1.5"'
    + ' application="Hancom Office Hangul" appVersion="11, 0, 0, 3524 WIN32LEWindows_8"/>';
}

function containerXml() {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf">'
    + '<ocf:rootfiles>'
    + '<ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/>'
    + '</ocf:rootfiles></ocf:container>';
}

function contentHpfXml(language: "ko" | "en") {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + `<opf:package ${HWPML_NS} xmlns:opf="http://www.idpf.org/2007/opf/" xmlns:dc="http://purl.org/dc/elements/1.1/" version="" unique-identifier="" id="">`
    + `<opf:metadata><opf:title/><opf:language>${language}</opf:language><opf:meta name="creator" content="text">Worklazy Tools</opf:meta></opf:metadata>`
    + '<opf:manifest>'
    + '<opf:item id="header" href="Contents/header.xml" media-type="application/xml"/>'
    + '<opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/>'
    + '</opf:manifest>'
    + '<opf:spine><opf:itemref idref="header" linear="yes"/><opf:itemref idref="section0" linear="yes"/></opf:spine>'
    + '</opf:package>';
}

function headerXml() {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + `<hh:head ${HWPML_NS} version="1.2" secCnt="1">`
    + '<hh:beginNum page="1" footnote="1" endnote="1" pic="1" tbl="1" equation="1"/>'
    + '<hh:refList>'
    + '<hh:charProperties itemCnt="2">'
    + '<hh:charPr id="0" height="1000" textColor="#000000" shadeColor="#FFFFFF" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="0"/>'
    + '<hh:charPr id="1" height="2000" textColor="#102A43" shadeColor="#FFFFFF" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="0"/>'
    + '</hh:charProperties>'
    + '<hh:paraProperties itemCnt="5">'
    + '<hh:paraPr id="0"><hh:align horizontal="JUSTIFY" vertical="BASELINE"/></hh:paraPr>'
    + '<hh:paraPr id="1"><hh:align horizontal="LEFT" vertical="BASELINE"/><hh:heading type="OUTLINE" idRef="0" level="0"/></hh:paraPr>'
    + '<hh:paraPr id="2"><hh:align horizontal="LEFT" vertical="BASELINE"/><hh:heading type="OUTLINE" idRef="0" level="1"/></hh:paraPr>'
    + '<hh:paraPr id="3"><hh:align horizontal="LEFT" vertical="BASELINE"/><hh:heading type="BULLET" idRef="0" level="0"/></hh:paraPr>'
    + '<hh:paraPr id="4"><hh:align horizontal="LEFT" vertical="BASELINE"/><hh:heading type="NUMBER" idRef="0" level="0"/></hh:paraPr>'
    + '</hh:paraProperties>'
    + '<hh:styles itemCnt="3">'
    + '<hh:style id="0" type="PARA" name="바탕글" englishName="Normal" paraPrIDRef="0" charPrIDRef="0" nextStyleIDRef="0" langID="1042" lockForm="0"/>'
    + '<hh:style id="1" type="PARA" name="개요 1" englishName="Outline 1" paraPrIDRef="1" charPrIDRef="1" nextStyleIDRef="1" langID="1042" lockForm="0"/>'
    + '<hh:style id="2" type="PARA" name="개요 2" englishName="Outline 2" paraPrIDRef="2" charPrIDRef="1" nextStyleIDRef="2" langID="1042" lockForm="0"/>'
    + '</hh:styles>'
    + '</hh:refList>'
    + '<hh:compatibleDocument targetProgram="HWP201X"><hh:layoutCompatibility/></hh:compatibleDocument>'
    + '</hh:head>';
}

function escapeXml(text: string) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function paragraph(paraPrId: number, styleId: number, text: string, charPrId = 0) {
  return `<hp:p paraPrIDRef="${paraPrId}" styleIDRef="${styleId}" pageBreak="0" columnBreak="0" merged="0">`
    + `<hp:run charPrIDRef="${charPrId}"><hp:t>${escapeXml(text)}</hp:t></hp:run></hp:p>`;
}

function tableCell(row: number, col: number, contentXml: string) {
  return '<hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0">'
    + '<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">'
    + `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${contentXml}</hp:run></hp:p>`
    + '</hp:subList>'
    + '<hp:cellAddr colAddr="' + col + '" rowAddr="' + row + '"/>'
    + '<hp:cellSpan colSpan="1" rowSpan="1"/>'
    + '<hp:cellSz width="21260" height="1200"/>'
    + '<hp:cellMargin left="510" right="510" top="141" bottom="141"/>'
    + '</hp:tc>';
}

function sectionXml(language: "ko" | "en") {
  const copy = language === "en"
    ? {
        title: "HWPX to Markdown",
        subtitle: "Headings, lists and tables in one pass",
        intro: "Converted inside your browser without sending the file anywhere.",
        bullets: ["Local conversion", "Headings and lists preserved"],
        numbers: ["Choose a file", "Download Markdown"],
        headerCell: "Item | Detail",
        valueCell: "Value",
        firstLine: "First line",
        secondLine: "Second line",
        outro: "Check the result in Raw Markdown and Preview.",
      }
    : {
        title: "HWPX → Markdown 변환",
        subtitle: "제목·목록·표를 한 번에",
        intro: "브라우저 안에서만 변환하며 파일을 외부로 보내지 않습니다.",
        bullets: ["로컬 변환", "제목과 목록 유지"],
        numbers: ["파일 선택", "Markdown 다운로드"],
        headerCell: "항목 | 설명",
        valueCell: "값",
        firstLine: "첫째 줄",
        secondLine: "둘째 줄",
        outro: "원문과 미리보기 탭에서 결과를 확인하세요.",
      };
  const firstParagraph = '<hp:p paraPrIDRef="1" styleIDRef="1" pageBreak="0" columnBreak="0" merged="0">'
    + '<hp:run charPrIDRef="1"><hp:secPr id="" textDirection="HORIZONTAL" spaceColumns="0" tabStop="8000" tabStopVal="4000" tabStopUnit="HWPUNIT" outlineShapeIDRef="0" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0">'
    + '<hp:grid lineGrid="0" charGrid="0" wonggojiFormat="0"/>'
    + '<hp:startNum pageStartsOn="BOTH" page="0" pic="0" tbl="0" equation="0"/>'
    + '<hp:pagePr landscape="WIDELY" width="59528" height="84188" gutterType="LEFT_ONLY"><hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5669" bottom="4252"/></hp:pagePr>'
    + '</hp:secPr></hp:run>'
    + `<hp:run charPrIDRef="1"><hp:t>${escapeXml(copy.title)}</hp:t></hp:run></hp:p>`;
  const table = '<hp:p paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">'
    + '<hp:run charPrIDRef="0"><hp:tbl id="1" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="NONE" repeatHeader="0" rowCnt="2" colCnt="2" cellSpacing="0" borderFillIDRef="1" noAdjust="0">'
    + '<hp:tr>'
    + tableCell(0, 0, `<hp:t>${escapeXml(copy.headerCell)}</hp:t>`)
    + tableCell(0, 1, `<hp:t>${escapeXml(copy.valueCell)}</hp:t>`)
    + '</hp:tr>'
    + '<hp:tr>'
    + tableCell(1, 0, `<hp:t>${escapeXml(copy.firstLine)}</hp:t><hp:lineBreak/><hp:t>${escapeXml(copy.secondLine)}</hp:t>`)
    + tableCell(1, 1, '<hp:t>42</hp:t>')
    + '</hp:tr>'
    + '</hp:tbl></hp:run></hp:p>';
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + `<hs:sec ${HWPML_NS}>`
    + firstParagraph
    + paragraph(2, 2, copy.subtitle, 1)
    + paragraph(0, 0, copy.intro)
    + paragraph(3, 0, copy.bullets[0])
    + paragraph(3, 0, copy.bullets[1])
    + paragraph(4, 0, copy.numbers[0])
    + paragraph(4, 0, copy.numbers[1])
    + table
    + paragraph(0, 0, copy.outro)
    + '</hs:sec>';
}

/** Creates a valid local OWPML sample .hwpx File for the one-click demo. */
export async function createSampleHwpxFile(language: "ko" | "en" = "ko"): Promise<File> {
  const writer = new ZipWriter<Uint8Array>(new Uint8ArrayWriter(), { useWebWorkers: false });
  await writer.add("mimetype", new TextReader("application/hwp+zip"), {
    level: 0,
    compressionMethod: 0,
    useCompressionStream: false,
  });
  await writer.add("version.xml", new TextReader(versionXml()));
  await writer.add("META-INF/container.xml", new TextReader(containerXml()));
  await writer.add("Contents/content.hpf", new TextReader(contentHpfXml(language)));
  await writer.add("Contents/header.xml", new TextReader(headerXml()));
  await writer.add("Contents/section0.xml", new TextReader(sectionXml(language)));
  const bytes = await writer.close();
  return new File([bytes], `sample-${language}.hwpx`, { type: "application/hwp+zip" });
}
