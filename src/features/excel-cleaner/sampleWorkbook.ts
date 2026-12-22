import ExcelJS from "exceljs";

export const SAMPLE_ORDER_FILE_NAME = "worklazy-sample-orders.xlsx";
export const SAMPLE_ORDER_SHEET = "주문";

export async function createSampleOrderWorkbookFile(): Promise<File> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Worklazy Tools";
  workbook.created = new Date();
  workbook.modified = new Date();
  const sheet = workbook.addWorksheet(SAMPLE_ORDER_SHEET);
  sheet.addRow(["주문번호", "고객명", "연락처", "주문일", "사업자번호", "메모"]);
  sheet.addRow(["ORD-001", "  김민수  ", "01012345678", "2026.03.05", "1234567890", "  급행  "]);
  sheet.addRow([null, null, null, null, null, null]);
  sheet.addRow(["ORD-002", "이영희", "010.9876.5432", "2026/03/06", "2345678910", ""]);
  sheet.addRow(["ORD-001", "  김민수  ", "01012345678", "2026.03.05", "1234567890", "  급행  "]);
  sheet.addRow(["ORD-003", " 박지훈 ", "02-123-4567", "20260307", "1112233333", " 반품 "]);
  sheet.getColumn(1).width = 14;
  sheet.getColumn(2).width = 14;
  sheet.getColumn(3).width = 16;
  sheet.getColumn(4).width = 14;
  sheet.getColumn(5).width = 16;
  sheet.getColumn(6).width = 14;
  const buffer = await workbook.xlsx.writeBuffer();
  return new File([buffer as BlobPart], SAMPLE_ORDER_FILE_NAME, {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
}
