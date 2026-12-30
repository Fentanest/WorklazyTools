/// <reference lib="webworker" />

import { Buffer } from "buffer";
import ExcelJS from "exceljs";
import officeCrypto from "officecrypto-tool";
import process from "process";
import * as XLSX from "xlsx";

import { bakeThemeColorsInStyle, type ExcelThemePalette } from "./excelThemeColors";
import { buildIncomingSheetReferenceIndex, hasIncomingSheetReference, type IncomingSheetReferenceIndex } from "./sheetReferences";
import { hasSpreadsheetMlSignature } from "./xlsPreserve";
import { buildWordReport } from "./wordReport";
import type {
  ExcelInputPayload,
  ExcelInspectionResult,
  ExcelMergeOptions,
  ExcelMergeResult,
  ExcelRetentionOptions,
} from "./types";
import type {
  WordCompareResult,
  WordExcelReportOptions,
} from "../word-compare/types";
import {
  buildSheetTrimBlocks,
  cloneCellValue,
  cloneData,
  createSheetName,
  getExtension,
  getSheetBounds,
  hasCellMetadata,
  hasCellStyle,
  isEncryptedFile,
  isSheetTrimValueEmpty,
  parsedSheetOptions,
  planKey,
  readConvertedWorkbook,
  readCsv,
  readSpreadsheetMlWorkbook,
  readThemePalette,
  toArrayBuffer,
  type SheetPlan,
} from "./excelWorkerHelpers.ts";
import { translateFormula } from "./excelSheetCopy.ts";
import { mergeVerticalHeaderSheets, sheetPreviewRows, suggestHeaderRow } from "./smartVerticalMerge.ts";
import { buildSummaryWorksheet, hasValidSummarySelection } from "./summarySheetBuilder.ts";

// Some stream-based ExcelJS CSV paths expect the complete browser process shim.
Object.assign(globalThis, { Buffer, process });

interface ParsedInput {
  id: string;
  fileName: string;
  workbook: ExcelJS.Workbook;
  retention: ExcelRetentionOptions;
  themePalette?: ExcelThemePalette;
  styleCache: WeakMap<object, Partial<ExcelJS.Style>>;
  selectedWorksheets?: ExcelJS.Worksheet[];
  incomingSheetReferences?: IncomingSheetReferenceIndex;
}

interface SheetTrimStats {
  rows: number;
  columns: number;
}

class ExcelWorkerError extends Error {
  code?: string;
  fileName?: string;

  constructor(message: string, code?: string, fileName?: string) {
    super(message);
    this.code = code;
    this.fileName = fileName;
  }
}

const worker = self as unknown as DedicatedWorkerGlobalScope;
let currentLanguage: "ko" | "en" = "ko";

function local(ko: string, en: string) {
  return currentLanguage === "en" ? en : ko;
}

worker.onmessage = async (event: MessageEvent) => {
  try {
    currentLanguage = event.data.language === "en" ? "en" : "ko";
    if (event.data.type === "inspect") {
      const result = await inspectFiles(event.data.files as ExcelInputPayload[]);
      worker.postMessage({ type: "result", result });
      return;
    }

    if (event.data.type === "merge") {
      const result = await mergeFiles(
        event.data.files as ExcelInputPayload[],
        event.data.options as ExcelMergeOptions,
        event.data.themePalettes as Record<string, ExcelThemePalette> | undefined,
      );
      worker.postMessage({ type: "result", result }, [result.buffer]);
      return;
    }

    if (event.data.type === "word-report") {
      const buffer = await buildWordReport(
        event.data.result as WordCompareResult,
        currentLanguage,
        progress,
        event.data.options as WordExcelReportOptions | undefined,
      );
      worker.postMessage({ type: "result", result: buffer }, [buffer]);
      return;
    }

    if (event.data.type === "word-reports") {
      const results = event.data.results as WordCompareResult[];
      const options = event.data.options as WordExcelReportOptions | undefined;
      const buffers: ArrayBuffer[] = [];
      for (let index = 0; index < results.length; index += 1) {
        const result = results[index];
        const segmentStart = (index / Math.max(1, results.length)) * 100;
        const segmentSize = 100 / Math.max(1, results.length);
        buffers.push(await buildWordReport(result, currentLanguage, (value, message) => {
          progress(
            Math.round(segmentStart + (value / 100) * segmentSize),
            `[${index + 1}/${results.length}] ${result.beforeName} ↔ ${result.afterName} · ${message}`,
          );
        }, options));
      }
      worker.postMessage({ type: "result", result: buffers }, buffers);
      return;
    }

    throw new ExcelWorkerError(local("지원하지 않는 작업 요청입니다.", "Unsupported operation request."), "UNSUPPORTED_REQUEST");
  } catch (error) {
    const normalized = normalizeError(error);
    worker.postMessage({ type: "error", error: normalized });
  }
};

function progress(value: number, message: string) {
  worker.postMessage({ type: "progress", progress: value, message });
}

async function inspectFiles(files: ExcelInputPayload[]): Promise<ExcelInspectionResult[]> {
  return Promise.all(files.map(async (file) => {
    const displayName = file.displayName ?? file.name;
    const encrypted = isEncryptedFile(file.name, new Uint8Array(file.buffer));
    if (encrypted && !file.password) return { id: file.id, encrypted: true, sheetNames: [] };
    try {
      const parsed = await parseInput(file);
      const sheetPreviews: Record<string, string[][]> = {};
      const sheetHeaderRows: Record<string, number> = {};
      for (const sheet of parsed.workbook.worksheets) {
        const preview = sheetPreviewRows(sheet, 10);
        sheetPreviews[sheet.name] = preview;
        sheetHeaderRows[sheet.name] = suggestHeaderRow(preview);
      }
      const sheetNames = parsed.workbook.worksheets.map((sheet) => sheet.name);
      return {
        id: file.id,
        encrypted,
        sheetNames,
        themePalette: parsed.themePalette,
        suggestedHeaderRow: sheetNames.length ? sheetHeaderRows[sheetNames[0]] : 1,
        sheetHeaderRows,
        sheetPreviews,
      };
    } catch (error) {
      return {
        id: file.id,
        encrypted,
        sheetNames: [],
        error: error instanceof Error ? error.message : local(`${displayName}의 시트 목록을 읽지 못했습니다.`, `Could not read the sheet list from ${displayName}.`),
      };
    }
  }));
}

async function mergeFiles(
  files: ExcelInputPayload[],
  options: ExcelMergeOptions,
  themePalettes: Record<string, ExcelThemePalette> = {},
): Promise<ExcelMergeResult> {
  if (!files.length) throw new ExcelWorkerError(local("병합할 파일이 없습니다.", "There are no files to merge."), "NO_FILES");

  const warnings = new Set<string>();
  if (files.some((file) => file.preservedLegacy)) {
    warnings.add(local("XLS 입력을 호환 XLSX 구조로 먼저 변환한 뒤 선택한 수식·서식 보존 설정을 적용했습니다. 차트·외부 연결·일부 고급 개체는 결과에서 확인해 주세요.", "Legacy XLS input was first converted to a compatible XLSX structure, then the selected formula and formatting settings were applied. Verify charts, external links and advanced objects in the result."));
  }
  if (files.some((file) => file.degradedLegacy)) {
    warnings.add(local(
      "보존 변환에 실패한 XLS 입력은 서식 없이 병합했습니다. 이 입력의 수식은 보존되지 않고 저장된 값만 복사되었습니다.",
      "XLS input that could not be converted for preservation was merged without formatting. Its formulas were not preserved; only stored values were copied.",
    ));
  }
  if (files.some((file) => !file.preservedLegacy && !file.degradedLegacy && ["xls", "xlsb", "xlsm"].includes(getExtension(file.name)))) {
    warnings.add(local("일반 처리의 XLS·XLSB·XLSM 입력은 값과 기본 시트 구조를 XLSX로 변환합니다. XLS 수식 또는 서식을 정밀하게 유지하려면 해당 보존 옵션을 켜세요.", "XLS, XLSB and XLSM inputs in standard processing are converted to XLSX with values and basic sheet structure. Enable the corresponding XLS preservation option for higher-fidelity formulas or formatting."));
  }
  if (files.some((file) => getExtension(file.name) === "xlsm")) {
    warnings.add(local("XLSM의 매크로는 XLSX 출력 파일에 보존되지 않습니다.", "XLSM macros are not preserved in the XLSX output."));
  }
  const inputs: ParsedInput[] = [];
  progress(2, local(`${files.length}개 입력 파일을 안전한 작업 공간으로 전달했습니다.`, `Moved ${files.length} input files into the processing workspace.`));

  for (let index = 0; index < files.length; index += 1) {
    const file = files[index];
    const displayName = file.displayName ?? file.name;
    progress(5 + Math.round((index / files.length) * 35), local(`[${index + 1}/${files.length}] ${displayName} 읽는 중…`, `[${index + 1}/${files.length}] Reading ${displayName}…`));
    const parsed = await parseInput(file, themePalettes[file.id]);
    const selectedSheetNames = file.selectedSheetNames ?? parsed.workbook.worksheets.map((sheet) => sheet.name);
    parsed.selectedWorksheets = selectedSheetNames
      .map((sheetName) => parsed.workbook.getWorksheet(sheetName))
      .filter((sheet): sheet is ExcelJS.Worksheet => Boolean(sheet));
    if (options.trimEmptyEdges && parsed.retention.formulas) parsed.incomingSheetReferences = buildIncomingSheetReferenceIndex(parsed.workbook);
    if (!parsed.selectedWorksheets.length) {
      throw new ExcelWorkerError(local(`${displayName}에서 병합할 시트를 선택해 주세요.`, `Select at least one sheet from ${displayName}.`), "NO_SHEETS", displayName);
    }
    inputs.push(parsed);
    progress(5 + Math.round(((index + 1) / files.length) * 35), local(`[${index + 1}/${files.length}] ${displayName} · ${parsed.selectedWorksheets.length}개 시트 선택`, `[${index + 1}/${files.length}] ${displayName} · ${parsed.selectedWorksheets.length} sheets selected`));
  }

  progress(43, local("입력 분석 완료 · 출력 시트 구성을 시작합니다.", "Input analysis complete · Building the output sheets."));
  const output = new ExcelJS.Workbook();
  output.creator = "Worklazy Tools";
  output.created = new Date();
  output.modified = new Date();
  output.calcProperties.fullCalcOnLoad = true;

  const usedNames = new Set<string>();
  const plans: SheetPlan[] = [];
  let inputSheetCount = 0;
  let verticalDataSheet: ExcelJS.Worksheet | undefined;
  const headerStrategy = options.mergeMode === "vertical" && options.verticalStrategy === "header";
  const includeSourceFile = options.mergeMode === "vertical" && Boolean(options.includeSourceFile);
  const includeSourceSheet = options.mergeMode === "vertical" && Boolean(options.includeSourceSheet);
  const sourceColumnCount = (includeSourceFile ? 1 : 0) + (includeSourceSheet ? 1 : 0);

  if (options.mergeMode === "sheets") {
    inputs.forEach((input, fileIndex) => {
      (input.selectedWorksheets ?? []).forEach((source) => {
        inputSheetCount += 1;
        const referencedByAnotherSheet = options.trimEmptyEdges && input.retention.formulas && hasIncomingSheetReference(input.workbook, source, input.incomingSheetReferences);
        if (referencedByAnotherSheet) warnings.add(local(`'${source.name}' 시트는 다른 시트 수식에서 참조하므로 끝의 빈 영역 정리를 건너뛰었습니다.`, `Skipped ending-empty-area trim in '${source.name}' because another sheet formula references it.`));
        const targetName = createSheetName(input.fileName, source.name, options.sheetNameRule, usedNames);
        const target = output.addWorksheet(targetName, parsedSheetOptions(source, input.retention));
        if (input.retention.formatting) target.state = source.state;
        plans.push({
          fileIndex,
          source,
          target,
          rowOffset: 0,
          columnOffset: 0,
          bounds: getSheetBounds(source, options.trimEmptyEdges && !referencedByAnotherSheet, input.retention.formatting),
          skipRows: 0,
          retention: input.retention,
          themePalette: input.themePalette,
          styleCache: input.styleCache,
        });
      });
    });
  } else if (headerStrategy) {
    const sheets = inputs.flatMap((input, fileIndex) => (input.selectedWorksheets ?? []).map((source) => {
      inputSheetCount += 1;
      return {
        fileIndex,
        fileName: input.fileName,
        sheetName: source.name,
        worksheet: source,
        headerRow: options.headerRows?.[input.id] ?? 1,
        retention: input.retention,
        themePalette: input.themePalette,
        styleCache: input.styleCache,
      };
    }));
    const smart = mergeVerticalHeaderSheets(output, sheets, {
      trimEmptyEdges: options.trimEmptyEdges,
      includeSourceFile,
      includeSourceSheet,
      selectedColumns: options.selectedColumns,
      sourceFileHeader: local("출처_파일명", "Source_File"),
      sourceSheetHeader: local("출처_시트명", "Source_Sheet"),
      dataSheetName: local("병합 결과", "Merged Result"),
      warnings,
      localize: local,
    });
    verticalDataSheet = smart.worksheet;
  } else {
    const target = output.addWorksheet(local("병합 결과", "Merged Result"));
    verticalDataSheet = options.mergeMode === "vertical" ? target : undefined;
    if (options.mergeMode === "vertical" && sourceColumnCount > 0) {
      let headerColumn = 1;
      if (includeSourceFile) target.getCell(1, headerColumn++).value = local("출처_파일명", "Source_File");
      if (includeSourceSheet) target.getCell(1, headerColumn++).value = local("출처_시트명", "Source_Sheet");
    }
    let rowOffset = 0;
    let columnOffset = options.mergeMode === "vertical" ? sourceColumnCount : 0;

    inputs.forEach((input, fileIndex) => {
      (input.selectedWorksheets ?? []).forEach((source) => {
        inputSheetCount += 1;
        const sourceBounds = getSheetBounds(source, options.trimEmptyEdges, input.retention.formatting);
        const skipRows = options.mergeMode === "vertical" && plans.length > 0 ? Math.min(sourceBounds.rows, Math.max(0, Math.floor(options.skipHeaderRows || 0))) : 0;
        const bounds = { rows: Math.max(0, sourceBounds.rows - skipRows), columns: sourceBounds.columns };
        plans.push({
          fileIndex,
          source,
          target,
          rowOffset,
          columnOffset,
          bounds,
          skipRows,
          retention: input.retention,
          themePalette: input.themePalette,
          styleCache: input.styleCache,
          sourceFileName: input.fileName,
          sourceSheetName: source.name,
        });
        if (options.mergeMode === "vertical") rowOffset += bounds.rows;
        if (options.mergeMode === "horizontal") columnOffset += bounds.columns;
      });
    });
  }

  const planLookup = new Map<string, SheetPlan>();
  plans.forEach((plan) => planLookup.set(planKey(plan.fileIndex, plan.source.name), plan));
  progress(45, local(`${plans.length || inputSheetCount}개 시트의 복사 위치를 계산했습니다.`, `Calculated output positions for ${plans.length || inputSheetCount} sheets.`));

  for (let index = 0; index < plans.length; index += 1) {
    const plan = plans[index];
    progress(47 + Math.round((index / Math.max(1, plans.length)) * 37), local(`[${index + 1}/${plans.length}] ${plan.source.name}에서 선택한 내용을 복사하는 중…`, `[${index + 1}/${plans.length}] Copying selected content from ${plan.source.name}…`));
    copyWorksheet(plan, planLookup, options, warnings);
  }

  if (options.sheetTrimRows || options.sheetTrimColumns) {
    progress(86, local(`${plans.length}개 시트 복사 완료 · 연속 빈 행·열을 검사합니다.`, `Copied ${plans.length} sheets · Checking consecutive empty rows and columns.`));
    const trimStats = performSheetTrim(output, options, warnings);
    progress(89, local(`연속 빈 행·열 정리 완료 · 빈 행 ${trimStats.rows}개, 빈 열 ${trimStats.columns}개를 정리했습니다.`, `Empty-area cleanup complete · Removed ${trimStats.rows} rows and ${trimStats.columns} columns.`));
  } else {
    progress(86, local(`${plans.length}개 시트 복사 완료`, `Copied ${plans.length} sheets`));
  }

  let summaryExcludedCount = 0;
  if (options.summary?.enabled && options.mergeMode === "vertical" && verticalDataSheet) {
    if (!hasValidSummarySelection(options.summary)) {
      warnings.add(local(
        "기준 열·집계 열·집계 지표가 선택되지 않아 요약 시트를 생성하지 않았습니다.",
        "Summary sheet was skipped because group column, value column, or metric selection is empty.",
      ));
    } else {
      const summary = buildSummaryWorksheet(output, verticalDataSheet, {
        enabled: true,
        groupColumns: options.summary.groupColumns,
        valueColumns: options.summary.valueColumns,
        metrics: options.summary.metrics,
        useFormulas: options.xlsxFormulas !== false,
        dataSheetName: verticalDataSheet.name,
        summarySheetName: local("요약", "Summary"),
        localize: local,
      });
      summaryExcludedCount = summary.textNumericExcludedCount;
      if (summary.mergedGroupCellDetected) {
        warnings.add(local(
          "기준 열의 병합된 셀은 Excel SUMIFS 규칙에 따라 첫 행에만 값이 있고 아래 병합 칸은 빈칸으로 집계됩니다",
          "In merged cells of a group column, only the first row holds the value and lower merged cells are grouped as blank, matching Excel SUMIFS rules.",
        ));
      }
      if (summary.errorGroupRowExcludedCount > 0) {
        warnings.add(local(
          `기준 열에 수식 오류(#N/A 등)가 있는 ${summary.errorGroupRowExcludedCount}행은 요약 집계에서 제외되었습니다`,
          `${summary.errorGroupRowExcludedCount} row(s) with formula errors (such as #N/A) in a group column were excluded from the summary.`,
        ));
      }
    }
  }

  progress(90, local("XLSX 구조를 저장합니다.", "Writing the XLSX structure."));
  const plainBuffer = toArrayBuffer(await output.xlsx.writeBuffer());
  let finalBuffer = plainBuffer;

  if (options.outputPassword) {
    progress(93, local("XLSX 저장 완료 · 출력 파일 암호화 중…", "XLSX written · Encrypting the output file…"));
    const encrypted = officeCrypto.encrypt(Buffer.from(plainBuffer), { password: options.outputPassword });
    finalBuffer = toArrayBuffer(encrypted);
  }

  progress(100, local("병합 파일 생성 완료", "Merged file created"));
  return {
    buffer: finalBuffer,
    fileCount: files.length,
    sheetCount: inputSheetCount,
    outputSheetCount: output.worksheets.length,
    encrypted: Boolean(options.outputPassword),
    warnings: Array.from(warnings),
    summaryTextNumericExcludedCount: summaryExcludedCount,
  };
}

async function parseInput(file: ExcelInputPayload, suppliedThemePalette?: ExcelThemePalette): Promise<ParsedInput> {
  const extension = getExtension(file.name);
  const displayName = file.displayName ?? file.name;
  let data = new Uint8Array(file.buffer);
  const encrypted = isEncryptedFile(file.name, data);

  if (encrypted) {
    if (!file.password) {
      throw new ExcelWorkerError(local(`${displayName}의 비밀번호를 입력해 주세요.`, `Enter the password for ${displayName}.`), "PASSWORD_REQUIRED", displayName);
    }
    try {
      data = new Uint8Array(await officeCrypto.decrypt(Buffer.from(data), { password: file.password }));
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (/password|incorrect|verify/i.test(message)) {
        throw new ExcelWorkerError(local(`${displayName}의 비밀번호가 올바르지 않습니다.`, `The password for ${displayName} is incorrect.`), "WRONG_PASSWORD", displayName);
      }
      throw new ExcelWorkerError(local(`${displayName}의 암호 방식을 지원하지 않거나 파일을 해제하지 못했습니다.`, `The encryption method for ${displayName} is unsupported or the file could not be decrypted.`), "DECRYPT_FAILED", displayName);
    }
  }

  try {
    const retention = file.degradedLegacy ? { formulas: false, formatting: false } : file.retention ?? { formulas: true, formatting: true };
    const base = { id: file.id, fileName: displayName, retention, styleCache: new WeakMap<object, Partial<ExcelJS.Style>>() };
    if (extension === "csv") return { ...base, workbook: await readCsv(displayName, data, file.csvEncoding), retention: { formulas: false, formatting: false } };
    if (["xls", "xlsb", "xlsm"].includes(extension)) {
      const workbook = extension === "xls" && hasSpreadsheetMlSignature(data)
        ? readSpreadsheetMlWorkbook(data)
        : readConvertedWorkbook(data);
      return { ...base, workbook };
    }
    if (extension === "xlsx") {
      const themePalette = suppliedThemePalette ?? await readThemePalette(data);
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(Buffer.from(data));
      return { ...base, workbook, themePalette };
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (/password|encrypted|EncryptionInfo/i.test(detail)) {
      throw new ExcelWorkerError(local(`${displayName}은 암호로 보호되어 있습니다. 비밀번호를 입력해 주세요.`, `${displayName} is password-protected. Enter its password.`), "PASSWORD_REQUIRED", displayName);
    }
    if (extension === "xls" && hasSpreadsheetMlSignature(data)) {
      throw new ExcelWorkerError(
        local(
          `'${displayName}' 파일의 XML 스프레드시트 구조를 읽지 못했습니다. Excel에서 XLSX로 다시 저장한 뒤 시도해 주세요.`,
          `Could not read the XML spreadsheet structure in '${displayName}'. Save it as XLSX in Excel, then try again.`,
        ),
        "READ_XML_SPREADSHEET_FAILED",
        displayName,
      );
    }
    if (file.degradedLegacy) {
      throw new ExcelWorkerError(
        local(
          `'${displayName}' 파일에 저장된 값을 읽지 못했습니다. Excel에서 XLSX로 다시 저장한 뒤 시도해 주세요.`,
          `Could not read the stored values in '${displayName}'. Save it as XLSX in Excel, then try again.`,
        ),
        "READ_LEGACY_FALLBACK_FAILED",
        displayName,
      );
    }
    throw new ExcelWorkerError(local(`${displayName}을 읽지 못했습니다. 파일 형식과 손상 여부를 확인해 주세요.`, `Could not read ${displayName}. Check the file format and whether the file is damaged.`), "READ_FAILED", displayName);
  }

  throw new ExcelWorkerError(local(`${extension || "알 수 없는"} 형식은 지원하지 않습니다.`, `${extension || "Unknown"} format is not supported.`), "UNSUPPORTED_FORMAT", displayName);
}







function copyWorksheet(
  plan: SheetPlan,
  planLookup: Map<string, SheetPlan>,
  options: ExcelMergeOptions,
  warnings: Set<string>,
) {
  const { source, target, rowOffset, columnOffset, bounds, skipRows, retention } = plan;
  if (!bounds.rows || !bounds.columns) return;

  if (options.mergeMode === "vertical") {
    const includeSourceFile = Boolean(options.includeSourceFile);
    const includeSourceSheet = Boolean(options.includeSourceSheet);
    if (includeSourceFile || includeSourceSheet) {
      for (let outputRowIndex = 1; outputRowIndex <= bounds.rows; outputRowIndex += 1) {
        const targetRowNumber = outputRowIndex + rowOffset;
        if (targetRowNumber === 1) continue;
        let sourceColumn = 1;
        if (includeSourceFile) target.getCell(targetRowNumber, sourceColumn++).value = plan.sourceFileName ?? "";
        if (includeSourceSheet) target.getCell(targetRowNumber, sourceColumn++).value = plan.sourceSheetName ?? "";
      }
    }
  }

  for (let columnIndex = 1; retention.formatting && columnIndex <= bounds.columns; columnIndex += 1) {
    const sourceColumn = source.getColumn(columnIndex);
    const targetColumn = target.getColumn(columnIndex + columnOffset);
    if (sourceColumn.width && (!targetColumn.width || sourceColumn.width > targetColumn.width)) targetColumn.width = sourceColumn.width;
    if (sourceColumn.hidden && options.mergeMode !== "vertical") targetColumn.hidden = true;
    if (sourceColumn.outlineLevel) targetColumn.outlineLevel = sourceColumn.outlineLevel;
  }

  for (let outputRowIndex = 1; outputRowIndex <= bounds.rows; outputRowIndex += 1) {
    const rowIndex = outputRowIndex + skipRows;
    const sourceRow = source.getRow(rowIndex);
    const targetRow = target.getRow(outputRowIndex + rowOffset);
    if (retention.formatting) {
      if (sourceRow.height && (!targetRow.height || sourceRow.height > targetRow.height)) targetRow.height = sourceRow.height;
      if (sourceRow.hidden && options.mergeMode !== "horizontal") targetRow.hidden = true;
      if (sourceRow.outlineLevel) targetRow.outlineLevel = sourceRow.outlineLevel;
    }

    for (let columnIndex = 1; columnIndex <= bounds.columns; columnIndex += 1) {
      const sourceCell = source.getCell(rowIndex, columnIndex);
      if (sourceCell.type === ExcelJS.ValueType.Merge) continue;
      if (sourceCell.value === null && (!retention.formatting || !hasCellStyle(sourceCell)) && !hasCellMetadata(sourceCell)) continue;

      const targetCell = target.getCell(outputRowIndex + rowOffset, columnIndex + columnOffset);
      copyCell(sourceCell, targetCell, plan, planLookup, options, warnings);
    }
  }

  for (const mergeRange of retention.formatting ? source.model.merges || [] : []) {
    const merge = XLSX.utils.decode_range(mergeRange);
    if (merge.e.r < skipRows || merge.s.r < skipRows || merge.s.r - skipRows >= bounds.rows || merge.s.c >= bounds.columns) continue;
    target.mergeCells(
      merge.s.r + 1 - skipRows + rowOffset,
      merge.s.c + 1 + columnOffset,
      Math.min(merge.e.r + 1 - skipRows, bounds.rows) + rowOffset,
      Math.min(merge.e.c + 1, bounds.columns) + columnOffset,
    );
  }

  if (source.getImages().length) warnings.add(local("셀 위에 배치된 이미지는 현재 브라우저 병합 결과에서 제외됩니다.", "Images placed over cells are excluded from the current browser-generated result."));
  if (source.getTables().length) warnings.add(local("Excel 표 개체는 일반 셀과 서식으로 복사되며 표 기능 자체는 유지되지 않을 수 있습니다.", "Excel table objects are copied as regular cells and formatting; table behavior may not be retained."));
}

function copyCell(
  source: ExcelJS.Cell,
  target: ExcelJS.Cell,
  plan: SheetPlan,
  planLookup: Map<string, SheetPlan>,
  options: ExcelMergeOptions,
  warnings: Set<string>,
) {
  if (source.type === ExcelJS.ValueType.Formula) {
    if (!plan.retention.formulas) {
      target.value = cloneCellValue(source.result ?? source.text ?? null);
      if (source.result === undefined || source.result === null) {
        warnings.add(local("저장된 계산 결과가 없는 수식은 빈 값으로 복사될 수 있습니다.", "Formulas without a stored calculation result may be copied as blank values."));
      }
    } else {
      target.value = {
        formula: translateFormula(source.formula, plan, planLookup, options.mergeMode, (sheetName) => warnings.add(local(`병합에서 제외된 '${sheetName}' 시트를 참조하는 수식은 원래 참조를 유지했습니다.`, `A formula referencing excluded sheet '${sheetName}' kept its original reference.`))),
        result: cloneCellValue(source.result),
      } as ExcelJS.CellFormulaValue;
    }
  } else {
    target.value = cloneCellValue(source.value);
  }

  if (plan.retention.formatting && source.style && Object.keys(source.style).length) {
    const cached = plan.styleCache.get(source.style);
    if (cached) target.style = cached;
    else {
      const style = bakeThemeColorsInStyle(cloneData(source.style), plan.themePalette);
      plan.styleCache.set(source.style, style);
      target.style = style;
    }
  }
  if (source.dataValidation && Object.keys(source.dataValidation).length) target.dataValidation = cloneData(source.dataValidation);
  if (source.note) target.note = cloneData(source.note);
  if (source.protection) target.protection = cloneData(source.protection);
}





function performSheetTrim(workbook: ExcelJS.Workbook, options: ExcelMergeOptions, warnings: Set<string>): SheetTrimStats {
  const threshold = Math.max(1, Math.floor(Number(options.sheetTrimThreshold) || 1));
  const stats: SheetTrimStats = { rows: 0, columns: 0 };
  const incomingSheetReferences = buildIncomingSheetReferenceIndex(workbook);

  workbook.worksheets.forEach((worksheet) => {
    let hasFormula = false;
    const nonEmptyRows = new Set<number>();
    const nonEmptyColumns = new Set<number>();
    worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => row.eachCell({ includeEmpty: false }, (cell, columnNumber) => {
      if (!isSheetTrimValueEmpty(cell.value)) { nonEmptyRows.add(rowNumber); nonEmptyColumns.add(columnNumber); }
      if (cell.type === ExcelJS.ValueType.Formula) hasFormula = true;
    }));
    const referencedByAnotherSheet = hasIncomingSheetReference(workbook, worksheet, incomingSheetReferences);
    if (hasFormula || (worksheet.model.merges?.length ?? 0) > 0 || referencedByAnotherSheet) {
      warnings.add(referencedByAnotherSheet
        ? local(`'${worksheet.name}' 시트는 다른 시트 수식에서 참조하므로 중간 빈 행·열 정리를 건너뛰었습니다.`, `Skipped middle empty-row/column cleanup in '${worksheet.name}' because another sheet formula references it.`)
        : local(`'${worksheet.name}' 시트에는 수식 또는 병합 셀이 있어 중간 빈 행·열 정리를 건너뛰었습니다.`, `Skipped middle empty-row/column cleanup in '${worksheet.name}' because it contains formulas or merged cells.`));
      return;
    }
    if (options.sheetTrimRows) {
      const lastRow = worksheet.rowCount;
      const emptyRows = Array.from({ length: lastRow }, (_, index) => index + 1).filter((row) => !nonEmptyRows.has(row));
      const blocks = buildSheetTrimBlocks(emptyRows, threshold);
      for (let index = blocks.length - 1; index >= 0; index -= 1) {
        const [start, count] = blocks[index];
        worksheet.spliceRows(start, count);
        stats.rows += count;
      }
    }

    if (options.sheetTrimColumns) {
      const lastColumn = worksheet.columnCount;
      const emptyColumns = Array.from({ length: lastColumn }, (_, index) => index + 1).filter((column) => !nonEmptyColumns.has(column));
      const blocks = buildSheetTrimBlocks(emptyColumns, threshold);
      for (let index = blocks.length - 1; index >= 0; index -= 1) {
        const [start, count] = blocks[index];
        worksheet.spliceColumns(start, count);
        stats.columns += count;
      }
    }
  });

  return stats;
}




















function normalizeError(error: unknown) {
  if (error instanceof ExcelWorkerError) {
    return { message: error.message, code: error.code, fileName: error.fileName };
  }
  return { message: error instanceof Error ? error.message : local("파일 처리 중 오류가 발생했습니다.", "An error occurred while processing the file.") };
}

export {};
