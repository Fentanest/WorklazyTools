import ExcelJS from "exceljs";
import PizZip from "pizzip";
import PptxGenJS from "pptxgenjs";

export type BlankOfficeFormat = "docx" | "xlsx" | "pptx";

const BLANK_FILE_NAMES: Record<"ko" | "en", Record<BlankOfficeFormat, string>> = {
  ko: {
    docx: "새 워드 문서.docx",
    xlsx: "새 엑셀 시트.xlsx",
    pptx: "새 프레젠테이션.pptx",
  },
  en: {
    docx: "New Word document.docx",
    xlsx: "New Excel sheet.xlsx",
    pptx: "New presentation.pptx",
  },
};

const BLANK_MIME_TYPES: Record<BlankOfficeFormat, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

/** Minimal valid OOXML package; verified to open and save in the bundled LibreOffice. */
export function createBlankDocxBytes(): Uint8Array {
  const zip = new PizZip();
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`);
  zip.folder("_rels")!.file(".rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.folder("word")!.file("document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p/><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`);
  zip.folder("word")!.folder("_rels")!.file("document.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`);
  return zip.generate({ type: "uint8array", compression: "DEFLATE" });
}

export async function createBlankOfficeDocument(format: BlankOfficeFormat, language: "ko" | "en" = "ko"): Promise<File> {
  let bytes: Uint8Array;
  if (format === "docx") bytes = createBlankDocxBytes();
  else if (format === "xlsx") {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet("Sheet1");
    bytes = new Uint8Array(await workbook.xlsx.writeBuffer() as ArrayBuffer);
  } else {
    const presentation = new PptxGenJS();
    presentation.addSlide();
    bytes = new Uint8Array(await presentation.write({ outputType: "uint8array" }) as Uint8Array);
  }
  return new File([bytes], BLANK_FILE_NAMES[language][format], { type: BLANK_MIME_TYPES[format] });
}
