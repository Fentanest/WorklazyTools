import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { TextReader, TextWriter, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from "@zip.js/zip.js";
import { parseHwpxToMarkdown } from "../../src/features/document-markdown/hwpMarkdown.ts";
import { createSampleHwpxFile } from "../../src/features/document-markdown/hwpxSample.ts";

const NS = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section"';

async function makeHwpx(files: Record<string, string | Uint8Array>, includeMimetype = true): Promise<Uint8Array> {
  const writer = new ZipWriter<Uint8Array>(new Uint8ArrayWriter(), { useWebWorkers: false });
  if (includeMimetype) {
    await writer.add("mimetype", new TextReader("application/hwp+zip"), { level: 0, compressionMethod: 0, useCompressionStream: false });
  }
  for (const [name, content] of Object.entries(files)) {
    await writer.add(name, new TextReader(typeof content === "string" ? content : content.buffer.slice(content.byteOffset, content.byteOffset + content.byteLength) as ArrayBuffer));
  }
  return writer.close();
}

const testHeader = `<?xml version="1.0" encoding="UTF-8"?>
<hh:head ${NS}>
  <hh:refList>
    <hh:charProperties>
      <hh:charPr id="0" height="1000"/>
      <hh:charPr id="1" height="2400"/>
    </hh:charProperties>
    <hh:paraProperties>
      <hh:paraPr id="0"><hh:align horizontal="JUSTIFY"/></hh:paraPr>
      <hh:paraPr id="1"><hh:heading type="OUTLINE" idRef="0" level="0"/></hh:paraPr>
      <hh:paraPr id="2"><hh:heading type="OUTLINE" idRef="0" level="1"/></hh:paraPr>
      <hh:paraPr id="3"><hh:heading type="BULLET" idRef="0" level="0"/></hh:paraPr>
      <hh:paraPr id="4"><hh:heading type="NUMBER" idRef="0" level="0"/></hh:paraPr>
      <hh:paraPr id="5"><hh:heading type="BULLET" idRef="0" level="1"/></hh:paraPr>
    </hh:paraProperties>
    <hh:styles>
      <hh:style id="0" type="PARA" name="바탕글" englishName="Normal" paraPrIDRef="0" charPrIDRef="0"/>
      <hh:style id="1" type="PARA" name="개요 1" englishName="Outline 1" paraPrIDRef="1" charPrIDRef="0"/>
      <hh:style id="2" type="PARA" name="Heading 2" englishName="Heading 2" paraPrIDRef="2" charPrIDRef="0"/>
      <hh:style id="3" type="PARA" name="제목" englishName="Title" paraPrIDRef="0" charPrIDRef="0"/>
    </hh:styles>
  </hh:refList>
</hh:head>`;

function paragraph(paraPrId: string, styleId: string, contentOrText: string, charPrId = "0") {
  const content = contentOrText.startsWith("<") ? contentOrText : `<hp:t>${contentOrText}</hp:t>`;
  return `<hp:p paraPrIDRef="${paraPrId}" styleIDRef="${styleId}"><hp:run charPrIDRef="${charPrId}">${content}</hp:run></hp:p>`;
}

function tableFixture() {
  const cell = (row: number, col: number, spans: { rowSpan?: number; colSpan?: number }, content: string) =>
    `<hp:tc><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">`
    + `<hp:p><hp:run charPrIDRef="0">${content}</hp:run></hp:p></hp:subList>`
    + `<hp:cellAddr colAddr="${col}" rowAddr="${row}"/>`
    + `<hp:cellSpan colSpan="${spans.colSpan ?? 1}" rowSpan="${spans.rowSpan ?? 1}"/></hp:tc>`;
  return `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:tbl rowCnt="3" colCnt="3">`
    + "<hp:tr>"
    + cell(0, 0, { colSpan: 2 }, "<hp:t>항목 | 구분</hp:t>")
    + cell(0, 2, {}, "<hp:t>값</hp:t>")
    + "</hp:tr><hp:tr>"
    + cell(1, 0, { rowSpan: 2 }, "<hp:t>첫줄</hp:t><hp:lineBreak/><hp:t>둘째줄</hp:t>")
    + cell(1, 1, {}, "<hp:t>가운데</hp:t>")
    + cell(1, 2, {}, "<hp:t>42</hp:t>")
    + "</hp:tr><hp:tr>"
    + cell(2, 2, {}, "<hp:t>끝</hp:t>")
    + "</hp:tr></hp:tbl></hp:run></hp:p>";
}

test("HWPX parser converts headings, paragraphs, lists and rectangular GFM tables in document order", async () => {
  const section0 = `<?xml version="1.0" encoding="UTF-8"?><hs:sec ${NS}>`
    + paragraph("1", "1", "제목 하나")
    + paragraph("2", "2", "제목 둘")
    + paragraph("0", "3", "제목 스타일")
    + paragraph("0", "0", "본문 문단입니다.")
    + paragraph("3", "0", "첫 항목")
    + paragraph("3", "0", "둘째 항목")
    + paragraph("5", "0", "하위 항목")
    + paragraph("4", "0", "번호 하나")
    + paragraph("4", "0", "번호 둘")
    + paragraph("0", "0", "큰 글자 제목", "1")
    + tableFixture()
    + "</hs:sec>";
  const section1 = `<?xml version="1.0" encoding="UTF-8"?><hs:sec ${NS}>`
    + paragraph("0", "0", "둘째 섹션 문단")
    + "</hs:sec>";
  const bytes = await makeHwpx({
    "META-INF/manifest.xml": '<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>',
    "Contents/header.xml": testHeader,
    "Contents/section0.xml": section0,
    "Contents/section1.xml": section1,
  });
  const markdown = await parseHwpxToMarkdown(bytes);
  assert.match(markdown, /^# 제목 하나\n\n## 제목 둘\n\n# 제목 스타일\n\n본문 문단입니다\./);
  assert.match(markdown, /- 첫 항목\n- 둘째 항목\n  - 하위 항목/);
  assert.match(markdown, /\n\n1\. 번호 하나\n2\. 번호 둘\n\n# 큰 글자 제목/);
  assert.match(markdown, /\| 항목 \\\| 구분 \|  \| 값 \|/);
  assert.match(markdown, /\| --- \| --- \| --- \|/);
  assert.match(markdown, /\| 첫줄<br>둘째줄 \| 가운데 \| 42 \|/);
  assert.match(markdown, /\|  \|  \| 끝 \|/);
  const tableLines = markdown.split("\n").filter(line => line.startsWith("|"));
  assert.ok(tableLines.length >= 4);
  for (const line of tableLines) {
    assert.equal(line.split(/(?<!\\)\|/).length - 2, 3, `rectangular 3-column row: ${line}`);
    assert.equal(/[\r\n]/.test(line.slice(1, -1).replace(/<br>/g, "")), false);
  }
  assert.ok(markdown.indexOf("둘째 섹션 문단") > markdown.indexOf("끝"));
});

test("HWPX parser ignores OWPML metadata and indentation whitespace outside hp:t", async () => {
  const section = `<?xml version="1.0" encoding="UTF-8"?>
<hs:sec ${NS}>
  <hp:p paraPrIDRef="0" styleIDRef="0">
    <hp:run charPrIDRef="0"><hp:t>본문 텍스트</hp:t></hp:run>
    <hp:linesegarray><hp:lineseg textpos="0" vertpos="0"/></hp:linesegarray>
    <hp:shapeComment>그림 설명 SHAPE_COMMENT_LEAK</hp:shapeComment>
    <hp:secPr><hp:pagePr><hp:margin header="4252"/></hp:pagePr></hp:secPr>
    <hp:header><hp:p><hp:run><hp:t>HEADER_LEAK</hp:t></hp:run></hp:p></hp:header>
    <hp:footer><hp:p><hp:run><hp:t>FOOTER_LEAK</hp:t></hp:run></hp:p></hp:footer>
    <hp:masterPage><hp:p><hp:run><hp:t>MASTER_LEAK</hp:t></hp:run></hp:p></hp:masterPage>
    <hp:footNote><hp:p><hp:run><hp:t>FOOTNOTE_LEAK</hp:t></hp:run></hp:p></hp:footNote>
    <hp:endNote><hp:p><hp:run><hp:t>ENDNOTE_LEAK</hp:t></hp:run></hp:p></hp:endNote>
  </hp:p>
  <hp:p paraPrIDRef="0" styleIDRef="0">
    <hp:run charPrIDRef="0"><hp:t>탭</hp:t><hp:tab/><hp:t>구분</hp:t><hp:lineBreak/><hp:t>둘째 줄</hp:t></hp:run>
  </hp:p>
</hs:sec>`;
  const bytes = await makeHwpx({ "Contents/header.xml": testHeader, "Contents/section0.xml": section });
  const markdown = await parseHwpxToMarkdown(bytes);
  assert.equal(markdown, "본문 텍스트\n\n탭 구분\n둘째 줄");
  for (const leaked of ["SHAPE_COMMENT_LEAK", "HEADER_LEAK", "FOOTER_LEAK", "MASTER_LEAK", "FOOTNOTE_LEAK", "ENDNOTE_LEAK"]) {
    assert.equal(markdown.includes(leaked), false, leaked);
  }
});

test("HWPX parser reads both tc/subList and direct tc paragraphs without cell metadata leakage", async () => {
  const section = `<?xml version="1.0" encoding="UTF-8"?><hs:sec ${NS}>`
    + '<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:tbl rowCnt="1" colCnt="2"><hp:tr>'
    + '<hp:tc><hp:p><hp:run><hp:t>직계</hp:t></hp:run><hp:shapeComment>CELL_COMMENT_LEAK</hp:shapeComment></hp:p></hp:tc>'
    + '<hp:tc><hp:subList><hp:p><hp:run><hp:t>하위목록</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="1" rowAddr="0"/></hp:tc>'
    + '</hp:tr></hp:tbl></hp:run></hp:p></hs:sec>';
  const markdown = await parseHwpxToMarkdown(await makeHwpx({
    "Contents/header.xml": testHeader,
    "Contents/section0.xml": section,
  }));
  assert.equal(markdown, "| 직계 | 하위목록 |\n| --- | --- |");
});

test("rhwp-exported HWPX table (subList cells) converts without data loss", async () => {
  const [{ default: initRhwp, HwpDocument }, wasm] = await Promise.all([
    import("@rhwp/core"),
    readFile(new URL("../../node_modules/@rhwp/core/rhwp_bg.wasm", import.meta.url)),
  ]);
  await initRhwp({ module_or_path: wasm });
  const doc = HwpDocument.createEmpty();
  try {
    doc.insertText(0, 0, 0, "표 문서");
    doc.applyCharFormat(0, 0, 0, doc.getParagraphLength(0, 0), JSON.stringify({ fontSize: 1100 }));
    doc.applyParaFormat(0, 0, JSON.stringify({ alignment: "left", lineSpacing: 160, lineSpacingType: "Percent" }));
    const next = doc.getParagraphCount(0);
    JSON.parse(doc.insertParagraph(0, next));
    const table = JSON.parse(doc.createTable(0, next, 0, 2, 2));
    const cells = ["항목 | 값", "수량", "테스트", "42"];
    cells.forEach((text, index) => doc.insertTextInCell(0, table.paraIdx, table.controlIdx, index, 0, 0, text));
    const bytes = doc.exportHwpx();
    const markdown = await parseHwpxToMarkdown(bytes);
    assert.match(markdown, /표 문서/);
    assert.match(markdown, /\| 항목 \\\| 값 \| 수량 \|/);
    assert.match(markdown, /\| 테스트 \| 42 \|/);
  } finally {
    doc.free();
  }
});

test("HWPX parser rejects encrypted manifests and OLE containers as ENCRYPTED", async () => {
  const encryptedManifest = await makeHwpx({
    "META-INF/manifest.xml": '<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><odf:file-entry odf:full-path="Contents/section0.xml"><odf:encryption-data odf:checksum-type="SHA1/1K" odf:checksum="abc"/></odf:file-entry></odf:manifest>',
    "Contents/header.xml": testHeader,
    "Contents/section0.xml": `<hs:sec ${NS}>${paragraph("0", "0", "암호")}</hs:sec>`,
  });
  await assert.rejects(() => parseHwpxToMarkdown(encryptedManifest), (error: Error & { code?: string }) => error.code === "ENCRYPTED");
  const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  await assert.rejects(() => parseHwpxToMarkdown(ole), (error: Error & { code?: string }) => error.code === "ENCRYPTED");
});

test("HWPX parser reports damaged archives and missing sections as CONVERSION_FAILED and empty documents as NO_TEXT", async () => {
  await assert.rejects(() => parseHwpxToMarkdown(new TextEncoder().encode("not a ZIP archive")), (error: Error & { code?: string }) => error.code === "CONVERSION_FAILED");
  const missingSection = await makeHwpx({ "Contents/header.xml": testHeader });
  await assert.rejects(() => parseHwpxToMarkdown(missingSection), (error: Error & { code?: string }) => error.code === "CONVERSION_FAILED");
  const brokenXml = await makeHwpx({
    "Contents/header.xml": testHeader,
    "Contents/section0.xml": `<hs:sec ${NS}><hp:p></hs:sec>`,
  });
  await assert.rejects(() => parseHwpxToMarkdown(brokenXml), (error: Error & { code?: string }) => error.code === "CONVERSION_FAILED");
  const emptySection = await makeHwpx({
    "Contents/header.xml": testHeader,
    "Contents/section0.xml": `<?xml version="1.0" encoding="UTF-8"?><hs:sec ${NS}><hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>   </hp:t></hp:run></hp:p></hs:sec>`,
  });
  await assert.rejects(() => parseHwpxToMarkdown(emptySection), (error: Error & { code?: string }) => error.code === "NO_TEXT");
  const emptyTable = await makeHwpx({
    "Contents/header.xml": testHeader,
    "Contents/section0.xml": `<?xml version="1.0" encoding="UTF-8"?><hs:sec ${NS}><hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:ctrl><hp:tbl rowCnt="1" colCnt="1"><hp:tr><hp:tc><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:p><hp:run><hp:t></hp:t></hp:run></hp:p></hp:tc></hp:tr></hp:tbl></hp:ctrl></hp:run></hp:p></hs:sec>`,
  });
  await assert.rejects(() => parseHwpxToMarkdown(emptyTable), (error: Error & { code?: string }) => error.code === "NO_TEXT");
});

for (const language of ["ko", "en"] as const) {
  test(`sample HWPX (${language}) is a valid OWPML ZIP with stored mimetype and converts to headings, lists and tables`, async () => {
    const file = await createSampleHwpxFile(language);
    assert.match(file.name, /\.hwpx$/);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
    try {
      const entries = await reader.getEntries();
      const names = entries.map(entry => entry.filename);
      for (const required of ["mimetype", "version.xml", "META-INF/container.xml", "Contents/content.hpf", "Contents/header.xml", "Contents/section0.xml"]) {
        assert.ok(names.includes(required), `missing ${required}`);
      }
      const mimetype = entries.find(entry => entry.filename === "mimetype");
      assert.equal(mimetype?.compressionMethod, 0);
      assert.equal(await mimetype?.getData?.(new TextWriter()), "application/hwp+zip");
    } finally {
      await reader.close();
    }
    const markdown = await parseHwpxToMarkdown(bytes);
    if (language === "ko") {
      assert.match(markdown, /^# HWPX → Markdown 변환/);
      assert.match(markdown, /## 제목·목록·표를 한 번에/);
      assert.match(markdown, /- 로컬 변환\n- 제목과 목록 유지/);
      assert.match(markdown, /1\. 파일 선택\n2\. Markdown 다운로드/);
      assert.match(markdown, /\| 항목 \\\| 설명 \| 값 \|/);
      assert.match(markdown, /\| 첫째 줄<br>둘째 줄 \| 42 \|/);
    } else {
      assert.match(markdown, /^# HWPX to Markdown/);
      assert.match(markdown, /## Headings, lists and tables in one pass/);
      assert.match(markdown, /- Local conversion\n- Headings and lists preserved/);
      assert.match(markdown, /1\. Choose a file\n2\. Download Markdown/);
      assert.match(markdown, /\| Item \\\| Detail \| Value \|/);
      assert.match(markdown, /\| First line<br>Second line \| 42 \|/);
    }
  });
}
