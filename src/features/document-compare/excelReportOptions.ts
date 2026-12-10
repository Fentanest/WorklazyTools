import type { AppLanguage } from "../../i18n/languages";
import type { WordCompareResult, WordExcelReportOptions } from "../excel-merger/types";
import { createComparisonExcelReports } from "./comparisonResults";

type ExcelReportsWithOptions = (
  results: WordCompareResult[],
  onProgress?: (progress: number, message: string) => void,
  language?: AppLanguage,
  signal?: AbortSignal,
  options?: WordExcelReportOptions,
) => Promise<ArrayBuffer[]>;

/** One place to pass the Excel table-sheet scope to the report client. The current
 *  client accepts four arguments; the integration bundle widens it to five. Keeping the
 *  cast here lets this branch type-check on its own and leaves one obvious wiring point. */
export function callExcelReportWithOptions(
  results: WordCompareResult[],
  onProgress?: (progress: number, message: string) => void,
  language: AppLanguage = "ko",
  signal?: AbortSignal,
  options?: WordExcelReportOptions,
) {
  return (createComparisonExcelReports as unknown as ExcelReportsWithOptions)(results, onProgress, language, signal, options);
}
