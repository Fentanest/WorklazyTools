import type { AppLanguage } from "../../i18n/languages";
import type { WordCompareResult, WordExcelReportOptions } from "../excel-merger/types";
import { createComparisonExcelReports } from "./comparisonResults";

/** One place to pass the Excel table-sheet scope to the report client. The report
 *  client accepts the options as its fifth argument, so this simply forwards them. */
export function callExcelReportWithOptions(
  results: WordCompareResult[],
  onProgress?: (progress: number, message: string) => void,
  language: AppLanguage = "ko",
  signal?: AbortSignal,
  options?: WordExcelReportOptions,
) {
  return createComparisonExcelReports(results, onProgress, language, signal, options);
}
