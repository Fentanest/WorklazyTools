import { Check, Copy, Download, FileText, Send, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { acceptsFile } from "../../app/fileAccepts";
import { useHandoffReceiver } from "../../app/useHandoffReceiver";
import { useUnsavedWorkGuard } from "../../app/toolState";
import { workDeskStore } from "../../app/workDeskStore";
import { useMemoryHandoff } from "../../components/AppShell";
import { OperationProgress } from "../../components/OperationProgress";
import { PostActionRetentionBar } from "../../components/PostActionRetentionBar";
import { PrivacyBanner } from "../../components/PrivacyBanner";
import { RhwpVersionNotice } from "../../components/RhwpVersionNotice";
import { SheetPreviewGrid } from "../../components/spreadsheet/SheetPreviewGrid";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { ToolIntro } from "../../components/ToolIntro";
import { UtilityInput, UtilityNotice, UtilityPage } from "../../components/UtilitySurface";
import { FileDropZone, FileList, PageHeader, PrimaryButton, SectionCard, SegmentedControl, ToggleRow } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { useOperationProgress } from "../../hooks/useOperationProgress";
import { useTranslation } from "react-i18next";
import { useAppLanguage } from "../../i18n/routing";
import { downloadBlob } from "../../utils/blobDownload";
import { createSafeFileName } from "../../utils/fileNameSafety";
import { isPdfBytes } from "./sniff.ts";
import { convertPdfTableMatricesToExtractionResult } from "./pdfTableExtractor.ts";
import { buildSheetPreviewAdapter, sheetPreviewGridLabels } from "./tablePreviewGrid.ts";
import { buildCsv, buildSelectedTsv, buildTsv } from "./tableTransform.ts";
import { buildXlsxBuffer } from "./tableExport.ts";
import { extractTablesFromFile, TABLE_ACCEPT, TABLE_EXTENSIONS, TABLE_MAX_FILE_BYTES } from "./tableExtractorClient.ts";
import {
  TABLE_MAX_CELLS,
  TABLE_MAX_COUNT,
  type ExtractedTable,
  type ExtractionResult,
  type NestedTableMode,
  type SkippedTableReason,
  type TableExportLayout,
  type TableMergeMode,
} from "./types.ts";

function skippedReasonText(reason: SkippedTableReason, language: "ko" | "en"): string {
  const L = (ko: string, en: string) => (language === "en" ? en : ko);
  switch (reason) {
    case "encrypted":
      return L("암호로 보호된 문서 또는 암호화된 항목입니다.", "Encrypted document or encrypted entry.");
    case "picture-table":
      return L("그림으로 들어간 표입니다.", "Table embedded as a picture.");
    case "picture-only-document":
      return L("본문 표가 없고 그림만 있는 문서입니다. 그림으로 들어간 표일 수 있습니다.", "No body tables were found and the document contains images. Tables may be embedded as pictures.");
    case "textbox-table":
      return L("글상자 안의 표입니다.", "Table inside a text box.");
    case "empty-table":
      return L("내용이 없는 빈 표입니다.", "Empty table.");
    case "table-limit":
      return L(`표가 ${TABLE_MAX_COUNT}개를 넘어 나머지는 추출하지 않았습니다.`, `More than ${TABLE_MAX_COUNT} tables were found; the rest were not extracted.`);
    case "cell-limit":
      return L(`셀 합계가 ${TABLE_MAX_CELLS.toLocaleString()}개를 넘어 나머지는 추출하지 않았습니다.`, `The total cell count exceeded ${TABLE_MAX_CELLS.toLocaleString()}; the rest were not extracted.`);
    case "corrupt":
      return L("손상된 구조라 읽지 못했습니다.", "Could not read a damaged structure.");
    default:
      return String(reason);
  }
}

export function TableExtractorPage() {
  const language = useAppLanguage();
  const { t: ht } = useTranslation("common");
  const L = (ko: string, en: string) => (language === "en" ? en : ko);
  const [file, setFile] = useState<File>();
  const [pdfFile, setPdfFile] = useState<File>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [errorCode, setErrorCode] = useState<ExtractionResult["errorCode"]>();
  const [password, setPassword] = useState("");
  const [result, setResult] = useState<ExtractionResult>();
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [mergeMode, setMergeMode] = useState<TableMergeMode>("preserve");
  const [convertNumbers, setConvertNumbers] = useState(false);
  const [nestedTables, setNestedTables] = useState<NestedTableMode>("inline");
  const [exportLayout, setExportLayout] = useState<TableExportLayout>("multi-sheet");
  const [flattenNewlines, setFlattenNewlines] = useState(false);
  const [flattenNewlinesInXlsx, setFlattenNewlinesInXlsx] = useState(false);
  const [copyState, setCopyState] = useState("");
  const [exportNotice, setExportNotice] = useState("");
  const [outputFiles, setOutputFiles] = useState<File[]>([]);
  const [completedKey, setCompletedKey] = useState(0);
  const [presetSaved, setPresetSaved] = useState(false);
  const active = useRef<AbortController | undefined>(undefined);
  const operation = useOperationProgress();
  const sender = useMemoryHandoff();

  useUnsavedWorkGuard(
    "table-extractor",
    Boolean(file || result) && completedKey === 0,
    { kind: "files", scopePath: "/tools/table-extractor" },
  );

  useEffect(() => () => {
    active.current?.abort();
  }, []);

  const resetOutput = () => {
    setResult(undefined);
    setSelected(new Set());
    setOutputFiles([]);
    setCompletedKey(0);
    setExportNotice("");
    setCopyState("");
    setPresetSaved(false);
    setError("");
    setErrorCode(undefined);
    setPassword("");
  };

  const loadIncomingFile = async (incoming: File) => {
    active.current?.abort();
    active.current = undefined;
    setLoading(false);
    operation.reset();
    resetOutput();
    const extension = incoming.name.split(".").pop()?.toLowerCase() ?? "";
    let pdf = extension === "pdf";
    if (!pdf) {
      const header = new Uint8Array(await incoming.slice(0, 1024).arrayBuffer());
      pdf = isPdfBytes(header);
    }
    if (incoming.size > TABLE_MAX_FILE_BYTES) {
      setFile(undefined);
      setPdfFile(undefined);
      setError(L("50 MiB 이하의 파일을 선택해 주세요.", "Choose a file no larger than 50 MiB."));
      return;
    }
    if (pdf) {
      setFile(undefined);
      setPdfFile(incoming);
      return;
    }
    setPdfFile(undefined);
    if (!TABLE_EXTENSIONS.has(extension)) {
      setFile(undefined);
      setError(L("HWPX·HWP·DOCX·DOC·PDF 파일을 선택해 주세요.", "Choose an HWPX, HWP, DOCX, DOC, or PDF file."));
      return;
    }
    setFile(incoming);
  };

  const clearFile = () => {
    active.current?.abort();
    active.current = undefined;
    setLoading(false);
    operation.reset();
    setFile(undefined);
    setPdfFile(undefined);
    resetOutput();
  };

  const handoffEpoch = useRef(0);
  const handoff = useHandoffReceiver("table-extractor", {
    kind: "inspection",
    invalidate: () => {
      handoffEpoch.current++;
      clearFile();
    },
    receive: async (entry, context) => {
      const epoch = ++handoffEpoch.current;
      const incoming = entry.files[0];
      if (entry.files.length !== 1 || !acceptsFile("table-extractor", incoming)) {
        return { status: "rejected", accepted: [], rejected: entry.files.map(file => ({ file, reasonCode: "inspection" })) };
      }
      try {
        await loadIncomingFile(incoming);
        if (context.signal.aborted || epoch !== handoffEpoch.current) return { status: "cancelled", accepted: [], rejected: [] };
        return { status: "accepted", accepted: [incoming], rejected: [] };
      } catch {
        if (context.signal.aborted || epoch !== handoffEpoch.current) return { status: "cancelled", accepted: [], rejected: [] };
        return { status: "rejected", accepted: [], rejected: [{ file: incoming, reasonCode: "read" }] };
      }
    },
  });

  const sendPdfToConverter = () => {
    if (!pdfFile) return;
    sender.send({
      receiverId: "pdf-to-document",
      entryPath: "/tools/pdf-converter/pdf-to-document",
      files: [pdfFile],
      origin: "user-input",
      source: "table-extractor-pdf-notice",
    });
  };

  const unreadableMessage = (code: ExtractionResult["errorCode"]): string => {
    if (code === "ENCRYPTED") {
      if (file && file.name.toLowerCase().endsWith(".hwp")) {
        return L("암호로 보호된 HWP 문서입니다. 암호를 입력한 뒤 다시 시도해 주세요.", "This HWP document is password-protected. Enter its password and try again.");
      }
      return L("암호로 보호된 문서라 표를 추출하지 않았습니다. 암호를 해제한 사본을 선택해 주세요.", "The document is password-protected, so no tables were extracted. Choose an unlocked copy.");
    }
    if (code === "WRONG_PASSWORD") return L("문서 비밀번호가 올바르지 않습니다.", "The document password is incorrect.");
    if (code === "ENCRYPTED_OFFICE") return L("암호로 보호된 Office 문서는 열 수 없습니다. 암호를 해제한 사본을 선택해 주세요.", "Password-protected Office documents cannot be opened. Choose an unlocked copy.");
    return L("문서 또는 표를 읽지 못했습니다. 파일 형식과 손상 여부를 확인해 주세요.", "The document or its tables could not be read. Check the file format and whether it is damaged.");
  };

  const run = async (passwordOverride?: string) => {
    const target = file ?? pdfFile;
    if (!target) return;
    const isPdf = target === pdfFile;
    const controller = new AbortController();
    active.current = controller;
    setLoading(true);
    setResult(undefined);
    setSelected(new Set());
    setOutputFiles([]);
    setCompletedKey(0);
    setExportNotice("");
    setCopyState("");
    setPresetSaved(false);
    setError("");
    setErrorCode(undefined);
    operation.start(isPdf
      ? L("PDF 표 추출 도구를 준비합니다.", "Preparing the PDF table extraction engine.")
      : L("표 추출 기능을 준비합니다.", "Preparing table extraction."));
    try {
      let nextResult: ExtractionResult;
      if (isPdf) {
        const { extractPdfTableMatrices } = await import("./pdfTableExtractorClient.ts");
        const payload = await extractPdfTableMatrices(target, controller.signal, ({ progress, phase }) => {
          if (active.current !== controller) return;
          const message = phase === "runtime"
            ? L("PDF 표 추출 도구(첫 실행 시 약 15~20MB)를 내려받는 중입니다.", "Downloading the PDF table extraction engine (about 15–20 MB on first run).")
            : L("PDF 각 페이지의 표를 찾고 있습니다.", "Scanning each PDF page for tables.");
          operation.updateCurrent(Math.max(5, Math.min(95, progress)), message);
        });
        nextResult = convertPdfTableMatricesToExtractionResult(payload, language === "en" ? "en" : "ko");
      } else {
        nextResult = await extractTablesFromFile(
          target,
          { nestedTables, language: language === "en" ? "en" : "ko" },
          controller.signal,
          ({ progress, phase }) => {
            if (active.current !== controller) return;
            const message = phase === "runtime"
              ? L("한글(HWP) 읽기 도구를 불러오는 중입니다. 첫 실행은 잠시 시간이 걸릴 수 있습니다.", "Loading the Hangul (HWP) reader. The first run may take a moment.")
              : phase === "reading"
                ? L("문서 파일을 읽고 있습니다.", "Reading the document file.")
                : L("문서의 표 구조를 추출하고 있습니다.", "Extracting table structures.");
            operation.updateCurrent(Math.max(5, Math.min(95, progress)), message);
          },
          passwordOverride ?? (password.trim() ? password.trim() : undefined),
        );
      }
      if (active.current !== controller || controller.signal.aborted) return;
      setResult(nextResult);
      setSelected(new Set(nextResult.tables.map((_, index) => index)));
      if (nextResult.status === "ok") {
        operation.succeed(L(`표 ${nextResult.tables.length}개를 추출했습니다.`, `Extracted ${nextResult.tables.length} table(s).`));
      } else if (nextResult.status === "empty") {
        operation.succeed(isPdf && nextResult.pdfScanFallback
          ? L("PDF에서 추출할 표를 찾지 못했습니다. 스캔본이면 OCR 변환으로 이어갈 수 있습니다.", "No extractable tables were found in the PDF. For scanned PDFs, continue with OCR conversion.")
          : L("문서에 표가 없습니다.", "The document has no tables."));
        setErrorCode(undefined);
      } else {
        const message = unreadableMessage(nextResult.errorCode);
        setErrorCode(nextResult.errorCode);
        setError(message);
        operation.fail(message);
      }
    } catch (reason) {
      if (active.current !== controller || controller.signal.aborted) return;
      const code = (reason as Error & { code?: string }).code;
      const message = code === "WORKER_TIMEOUT"
        ? L("표 추출 대기 시간이 초과됐습니다. 더 작은 파일로 다시 시도해 주세요.", "Table extraction timed out. Try a smaller file.")
        : code === "RUNTIME_UNAVAILABLE"
          ? isPdf
            ? L("PDF 표 추출 도구를 불러오지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.", "PDF table extraction engine could not be loaded. Check your connection and retry.")
            : L("문서 해석 파일을 불러오지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.", "Document reading files could not be loaded. Check your connection and retry.")
          : isPdf
            ? L("PDF에서 표를 읽지 못했습니다. 파일 형식과 손상 여부를 확인해 주세요.", "The PDF tables could not be read. Check the file format and whether it is damaged.")
            : L("문서를 읽지 못했습니다. 파일 형식과 손상 여부를 확인해 주세요.", "The document could not be read. Check its format and whether it is damaged.");
      setError(message);
      operation.fail(message);
    } finally {
      if (active.current === controller) {
        active.current = undefined;
        setLoading(false);
      }
    }
  };

  const cancel = () => {
    active.current?.abort();
    active.current = undefined;
    setLoading(false);
    operation.reset();
  };

  const selectedTables = useMemo(
    () => (result?.tables ?? []).filter((_, index) => selected.has(index)),
    [result, selected],
  );

  const toggleSelected = (index: number) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const textOptions = {
    mergeMode,
    convertNumbers,
    flattenNewlinesInTextExport: flattenNewlines,
  };

  const baseName = () => createSafeFileName((file ?? pdfFile)?.name.replace(/\.[^.]+$/, "") || "tables", "tables");

  const savePreset = () => {
    const saved = workDeskStore.savePreset({
      toolId: "table-extractor",
      name: L("내 표 추출 설정", "My table extraction settings"),
      options: {
        mergeMode,
        convertNumbers,
        nestedTables,
        exportLayout,
        flattenNewlinesInTextExport: flattenNewlines,
        flattenNewlinesInXlsx,
      },
    });
    setPresetSaved(saved !== null);
  };

  const exportXlsx = async () => {
    if (!selectedTables.length) return;
    try {
      const buffer = await buildXlsxBuffer(selectedTables, {
        layout: exportLayout,
        mergeMode,
        convertNumbers,
        flattenNewlines: flattenNewlines && flattenNewlinesInXlsx,
      });
      const name = createSafeFileName(`${baseName()}.xlsx`, "tables.xlsx");
      const output = new File([buffer], name, { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      downloadBlob(output, output.name);
      setOutputFiles([output]);
      setCompletedKey((current) => current + 1);
      setExportNotice(L("XLSX 파일을 만들었습니다.", "The XLSX file is ready."));
    } catch {
      setExportNotice(L("XLSX 파일을 만들지 못했습니다.", "Could not create the XLSX file."));
    }
  };

  const makeCsvFiles = (tables: readonly ExtractedTable[]): File[] => {
    const base = baseName();
    return tables.map((table, index) => {
      const suffix = tables.length > 1 ? `-${index + 1}` : "";
      const name = createSafeFileName(`${base}${suffix}.csv`, `tables${suffix}.csv`);
      return new File([buildCsv(table, textOptions)], name, { type: "text/csv;charset=utf-8" });
    });
  };

  const exportCsv = () => {
    if (!selectedTables.length) return;
    const files = makeCsvFiles(selectedTables);
    for (const output of files) downloadBlob(output, output.name);
    setOutputFiles(files);
    setCompletedKey((current) => current + 1);
    setExportNotice(L("CSV 파일을 만들었습니다.", "The CSV file is ready."));
  };

  const copyText = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopyState(key);
      return true;
    } catch {
      setCopyState("");
      setExportNotice(L("클립보드에 복사하지 못했습니다. 브라우저의 클립보드 권한을 확인해 주세요.", "Could not copy to the clipboard. Check clipboard permission in your browser."));
      return false;
    }
  };

  const copyTable = async (table: ExtractedTable, index: number, format: "csv" | "tsv") => {
    const text = format === "csv" ? buildCsv(table, textOptions) : buildTsv(table, textOptions);
    const copied = await copyText(text, `${format}-${index}`);
    if (!copied) return;
    const base = baseName();
    const suffix = (result?.tables.length ?? 1) > 1 ? `-${index + 1}` : "";
    const csvFile = new File([buildCsv(table, textOptions)], createSafeFileName(`${base}${suffix}.csv`, "table.csv"), { type: "text/csv;charset=utf-8" });
    setOutputFiles([csvFile]);
    setCompletedKey((current) => current + 1);
  };

  const copySelectedTsv = async () => {
    if (!selectedTables.length) return;
    const copied = await copyText(buildSelectedTsv(selectedTables, textOptions), "selected-tsv");
    if (!copied) return;
    const files = makeCsvFiles(selectedTables);
    setOutputFiles(files);
    setCompletedKey((current) => current + 1);
  };

  const wantsPassword = Boolean(
    file && file.name.toLowerCase().endsWith(".hwp") && (errorCode === "ENCRYPTED" || errorCode === "WRONG_PASSWORD"),
  );
  const pdfFlattened = Boolean(result?.tables.some((table) => table.isPdfFlattened));
  const previewLabels = useMemo(() => sheetPreviewGridLabels(language === "en" ? "en" : "ko"), [language]);

  return (
    <UtilityPage toolId="table-extractor">
      {(handoff.notReceived || (handoff.result && handoff.recoveryFiles.length > 0)) && <UtilityNotice kind="warning" role="status" className="mb-4 flex-col items-start gap-2" data-handoff-recovery>
        <p>{ht(handoff.recoveryFiles.length ? "handoff.partial" : "handoff.notReceived", { count: handoff.recoveryFiles.length })}</p>
        <ul className="max-w-full break-all">{handoff.recoveryFiles.map((incoming, index) => <li key={index}>{incoming.name}</li>)}</ul>
        <div className="flex flex-wrap gap-2">
          {!!handoff.recoveryFiles.length && <Button variant="outline" onClick={() => {
            for (const incoming of handoff.recoveryFiles) { const url = URL.createObjectURL(incoming); const a = document.createElement("a"); a.href = url; a.download = incoming.name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 30000); }
            handoff.dismiss();
          }}>{ht("handoff.downloadReceived")}</Button>}
          <Button variant="ghost" onClick={handoff.dismiss}>{ht("handoff.close")}</Button>
        </div>
      </UtilityNotice>}
      <PageHeader
        intro={<ToolIntro toolId="table-extractor" guideSlug="tableExtractor" />}
        eyebrow="TABLE EXTRACTOR"
        title={L("표 엑셀 추출기", "Table to Excel")}
        description={L(
          "HWPX·HWP·DOCX·DOC 문서의 표는 병합 구조까지 살리고, 디지털 PDF 표도 바로 추출해 엑셀(.xlsx)·CSV·TSV로 저장하세요.",
          "Extract tables with merged cells preserved from HWPX, HWP, DOCX and DOC documents, and extract tables from digital PDFs directly into Excel (.xlsx), CSV or TSV.",
        )}
      >
        <PrivacyBanner compact />
      </PageHeader>

      <SectionCard step={1} title={L("문서 선택", "Choose a document")} description="HWPX · HWP · DOCX · DOC · PDF">
        <FileDropZone
          disabled={loading}
          accept={TABLE_ACCEPT}
          files={file ? [file] : pdfFile ? [pdfFile] : []}
          onFiles={(files) => {
            const nextFile = files.at(-1);
            if (nextFile) return loadIncomingFile(nextFile);
          }}
          accent="blue"
          hint={L("문서 하나를 놓거나 선택하세요. 파일당 최대 50 MiB.", "Drop or choose one document, up to 50 MiB.")}
        />
        {(file || pdfFile) && <FileList files={file ? [file] : pdfFile ? [pdfFile] : []} accent="blue" onRemove={clearFile} />}
      </SectionCard>

      {pdfFile && !result?.pdfScanFallback && (
        <UtilityNotice
          className="my-4"
          kind="info"
          icon={<FileText size={18} />}
          title={L("PDF 표 추출을 바로 실행할 수 있습니다", "You can extract PDF tables directly")}
          actions={(
            <Button type="button" variant="outline" onClick={sendPdfToConverter}>
              <Send size={16} />
              {L("PDF 표·OCR 엑셀 변환기로 넘기기 →", "Send to PDF Table/OCR Excel Converter →")}
            </Button>
          )}
        >
          <span>{L(
            "[표 추출하기]를 누르면 PDF에서 표를 읽습니다. 첫 실행 시 PDF 표 추출 도구 약 15~20MB를 내려받습니다.",
            "Click Extract tables to read tables from the PDF. The first run downloads the PDF table extraction engine (about 15–20 MB).",
          )}</span>
          {sender.reason && <p role="alert" className="mt-2 text-destructive">{L("PDF를 변환기로 넘기지 못했습니다.", "Could not send the PDF to the converter.")}</p>}
        </UtilityNotice>
      )}

      <div className="my-4 flex flex-wrap gap-2">
        <PrimaryButton accent="blue" disabled={(!file && !pdfFile) || loading} loading={loading} onClick={() => void run()}>
          {L("표 추출하기", "Extract tables")}
        </PrimaryButton>
        {loading && <Button variant="outline" onClick={cancel}><X size={16} />{L("취소", "Cancel")}</Button>}
      </div>

      {error && (
        <UtilityNotice kind="error" role="alert" className="mb-4">
          <p>{error}</p>
          {wantsPassword && (
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <label className="flex min-w-[220px] flex-1 flex-col gap-1 text-sm font-medium">
                <span>{L("문서 암호", "Document password")}</span>
                <UtilityInput
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  disabled={loading}
                  autoComplete="off"
                />
              </label>
              <Button type="button" variant="outline" disabled={loading || !password.trim()} onClick={() => void run(password.trim())}>
                {L("암호로 다시 열기", "Open with password")}
              </Button>
            </div>
          )}
        </UtilityNotice>
      )}

      <OperationProgress status={operation.status} progress={operation.progress} message={operation.message} logs={operation.logs} accent="blue" />

      {result?.status === "empty" && !result.pdfScanFallback && (
        <UtilityNotice
          className="my-4"
          kind="info"
          title={result.skippedTables.length > 0
            ? L("추출할 수 있는 본문 표가 없고 가져오지 못한 표가 있습니다", "No extractable body tables were found; see the skipped tables below.")
            : L("문서에 표가 없음", "No tables in the document")}
        >
          <span>{result.skippedTables.length > 0
            ? L("본문 표를 찾지 못했으며 가져오지 못한 표가 아래에 있습니다.", "No body tables could be extracted; see the skipped tables below.")
            : L("문서는 정상적으로 열렸지만 추출할 표가 없습니다.", "The document opened correctly but contains no tables to extract.")}</span>
        </UtilityNotice>
      )}

      {result?.pdfScanFallback && pdfFile && (
        <UtilityNotice
          className="my-4"
          kind="warning"
          icon={<FileText size={18} />}
          data-testid="pdf-ocr-handoff-card"
          title={L("PDF에서 표를 찾지 못했거나 스캔본으로 판단됩니다", "No tables were found, or this PDF appears to be scanned")}
          actions={(
            <Button type="button" variant="default" onClick={sendPdfToConverter}>
              <Send size={16} />
              {L("PDF 표·OCR 엑셀 변환기로 1클릭 인계 →", "Hand off to PDF Table/OCR Excel Converter →")}
            </Button>
          )}
        >
          <span>{L(
            "현재 PDF를 그대로 넘기면 OCR로 표와 문서를 변환할 수 있습니다.",
            "Send the current PDF as-is to continue with OCR table and document conversion.",
          )}</span>
          {sender.reason && <p role="alert" className="mt-2 text-destructive">{L("PDF를 변환기로 넘기지 못했습니다.", "Could not send the PDF to the converter.")}</p>}
        </UtilityNotice>
      )}

      {result?.status === "ok" && (result.pdfImageOnlyPagesWithoutTables ?? 0) > 0 && (
        <UtilityNotice className="my-4" kind="info" data-testid="pdf-image-pages-notice">
          <span>{L(
            `이미지 위주인 ${result.pdfImageOnlyPagesWithoutTables}개 쪽에서는 표가 감지되지 않았습니다(스캔된 표는 PDF OCR 변환을 이용하세요)`,
            `No tables were detected on ${result.pdfImageOnlyPagesWithoutTables} image-heavy page(s) (use PDF OCR conversion for scanned tables).`,
          )}</span>
        </UtilityNotice>
      )}

      {pdfFlattened && (
        <UtilityNotice className="my-4" kind="info" data-testid="pdf-table-merge-notice">
          <span>{L(
            "PDF 표 추출은 셀 병합 정보를 포함하지 않아 칸 단위로 펼쳐집니다",
            "PDF table extraction does not include cell merge information, so merged cells are flattened",
          )}</span>
        </UtilityNotice>
      )}

      {result && result.skippedTables.length > 0 && (
        <UtilityNotice className="my-4" kind="warning" title={L("가져오지 못한 표", "Tables that could not be imported")}>
          <ul className="list-disc space-y-1 pl-5">
            {result.skippedTables.map((skipped, index) => (
              <li key={`${skipped.reason}-${index}`}>
                {skippedReasonText(skipped.reason, language === "en" ? "en" : "ko")}
                {skipped.detail ? ` (${skipped.detail})` : ""}
              </li>
            ))}
          </ul>
        </UtilityNotice>
      )}

      {result?.truncated && (
        <UtilityNotice className="my-4" kind="warning">
          {result.truncatedReason === "cells"
            ? L(`셀 상한(${TABLE_MAX_CELLS.toLocaleString()}개)에 도달해 이후 표는 추출하지 않았습니다.`, `The cell limit (${TABLE_MAX_CELLS.toLocaleString()}) was reached; later tables were not extracted.`)
            : L(`표 상한(${TABLE_MAX_COUNT}개)에 도달해 이후 표는 추출하지 않았습니다.`, `The table limit (${TABLE_MAX_COUNT}) was reached; later tables were not extracted.`)}
        </UtilityNotice>
      )}

      {result?.status === "ok" && result.tables.length > 0 && (
        <>
          <SectionCard step={2} title={L("정제 및 내보내기 설정", "Cleanup and export settings")}>
            <div className="space-y-4">
              <div>
                <p className="mb-2 text-sm font-bold">{L("병합 셀 처리", "Merged cells")}</p>
                <fieldset disabled={pdfFlattened} aria-disabled={pdfFlattened} className={pdfFlattened ? "opacity-50" : undefined}>
                  <SegmentedControl<TableMergeMode>
                    label={L("병합 셀 처리", "Merged cells")}
                    value={mergeMode}
                    onChange={setMergeMode}
                    options={[
                      { value: "preserve", label: L("원본 병합 유지", "Keep original merges") },
                      { value: "unmerge-fill", label: L("병합 풀고 값 채우기", "Unmerge and fill values") },
                    ]}
                  />
                </fieldset>
              </div>
              <ToggleRow
                label={L("숫자로 변환", "Convert to numbers")}
                description={L(
                  "기본 꺼짐. 켜도 0으로 시작하는 번호, 날짜, 하이픈 번호, 수식 문자열은 문자열로 유지합니다. 괄호 음수와 백분율은 열의 과반이 숫자일 때만 변환합니다.",
                  "Off by default. Leading-zero numbers, dates, hyphenated numbers and formula-like text stay text. Parenthesized negatives and percentages convert only when most of the column is numeric.",
                )}
                checked={convertNumbers}
                onChange={setConvertNumbers}
              />
              <div>
                <p className="mb-2 text-sm font-bold">{L("중첩 표 처리", "Nested tables")}</p>
                <SegmentedControl<NestedTableMode>
                  label={L("중첩 표 처리", "Nested tables")}
                  value={nestedTables}
                  onChange={setNestedTables}
                  options={[
                    { value: "inline", label: L("바깥 셀에 포함", "Inline in outer cell") },
                    { value: "separate", label: L("별도 표로 분리", "Separate table") },
                  ]}
                />
                <p className="mt-1 text-xs text-muted-foreground">{L("중첩 표 설정은 다시 추출할 때 적용됩니다.", "The nested table setting applies when you extract again.")}</p>
              </div>
              <div>
                <p className="mb-2 text-sm font-bold">{L("시트 구성", "Sheet layout")}</p>
                <SegmentedControl<TableExportLayout>
                  label={L("시트 구성", "Sheet layout")}
                  value={exportLayout}
                  onChange={setExportLayout}
                  options={[
                    { value: "multi-sheet", label: L("표마다 시트 하나", "One sheet per table") },
                    { value: "single-sheet", label: L("한 시트에 이어 붙이기", "Append into one sheet") },
                  ]}
                />
              </div>
              <ToggleRow
                label={L("줄바꿈을 공백으로 치환", "Replace line breaks with spaces")}
                description={L("CSV·TSV 내보내기와 복사에 적용됩니다. 아래 옵션을 켜면 XLSX에도 적용됩니다.", "Applies to CSV/TSV export and copy. Enable the option below to apply it to XLSX as well.")}
                checked={flattenNewlines}
                onChange={setFlattenNewlines}
              />
              <label className="flex items-center gap-2 pl-[13px] text-sm">
                <input
                  type="checkbox"
                  checked={flattenNewlines && flattenNewlinesInXlsx}
                  disabled={!flattenNewlines}
                  onChange={(event) => setFlattenNewlinesInXlsx(event.target.checked)}
                />
                {L("XLSX 내보내기에도 적용 (줄바꿈 셀의 자동 줄바꿈 서식 해제)", "Also apply to XLSX export (turns off wrap text on multiline cells)")}
              </label>
            </div>
          </SectionCard>

          <SectionCard step={3} title={L("표 미리보기", "Table preview")} description={L(`${selectedTables.length}개 선택됨 · 전체 ${result.tables.length}개`, `${selectedTables.length} selected · ${result.tables.length} total`)}>
            <div className="mb-3 flex flex-wrap gap-2">
              <Button type="button" variant="default" disabled={!selectedTables.length} onClick={() => void exportXlsx()}>
                <Download size={16} /> {L("XLSX 내보내기", "Export XLSX")}
              </Button>
              <Button type="button" variant="outline" disabled={!selectedTables.length} onClick={exportCsv}>
                <Download size={16} /> {L("CSV 내보내기", "Export CSV")}
              </Button>
              <Button type="button" variant="outline" disabled={!selectedTables.length} onClick={() => void copySelectedTsv()}>
                {copyState === "selected-tsv" ? <Check size={16} /> : <Copy size={16} />}
                {copyState === "selected-tsv" ? L("TSV 복사됨", "TSV copied") : L("선택 표 TSV 복사", "Copy selected TSV")}
              </Button>
            </div>
            {exportNotice && <p role="status" className="mb-3 text-sm text-muted-foreground">{exportNotice}</p>}
            <div className="space-y-4">
              {result.tables.map((table, index) => {
                const adapter = buildSheetPreviewAdapter(table, { mergeMode, convertNumbers });
                return (
                  <section key={index} className="rounded-2xl border border-border p-3" data-testid={`table-card-${index}`}>
                    <div className="mb-2 flex flex-wrap items-center gap-2">
                      <label className="flex items-center gap-2 text-sm font-bold">
                        <input type="checkbox" checked={selected.has(index)} onChange={() => toggleSelected(index)} />
                        {L(`표 ${index + 1}`, `Table ${index + 1}`)}
                      </label>
                      <span className="text-sm">{table.title}</span>
                      <span className="text-xs text-muted-foreground">{L(`${table.rowCount}행 × ${table.colCount}열`, `${table.rowCount} rows × ${table.colCount} columns`)}</span>
                      {table.isLegacyDocFlattened && (
                        <span className="rounded-md bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-300" data-testid="legacy-doc-badge">
                          {L("구형 .doc 표는 병합 셀이 펼쳐져 추출됩니다", "Merged cells in legacy .doc tables are flattened on extraction")}
                        </span>
                      )}
                      <Button type="button" variant="outline" size="xs" onClick={() => void copyTable(table, index, "csv")}>
                        {copyState === `csv-${index}` ? <Check size={13} /> : <Copy size={13} />}
                        {copyState === `csv-${index}` ? L("CSV 복사됨", "CSV copied") : L("CSV 복사", "Copy CSV")}
                      </Button>
                      <Button type="button" variant="outline" size="xs" onClick={() => void copyTable(table, index, "tsv")}>
                        {copyState === `tsv-${index}` ? <Check size={13} /> : <Copy size={13} />}
                        {copyState === `tsv-${index}` ? L("TSV 복사됨", "TSV copied") : L("TSV 복사", "Copy TSV")}
                      </Button>
                    </div>
                    <SheetPreviewGrid
                      columns={adapter.columns}
                      rowCount={adapter.rowCount}
                      getCellValue={adapter.getCellValue}
                      getCellMeta={adapter.getCellMeta}
                      labels={previewLabels}
                      ariaLabel={table.title}
                      dataTestId={`table-grid-${index}`}
                      height={320}
                    />
                  </section>
                );
              })}
            </div>
          </SectionCard>
        </>
      )}

      {completedKey > 0 && (
        <PostActionRetentionBar
          toolId="table-extractor"
          completedKey={completedKey}
          outputFiles={outputFiles}
          nextTargets={[{
            label: L("엑셀 클리너로 정리하기", "Clean in Excel Cleaner"),
            entryPath: "/tools/excel-cleaner",
            receiverId: "excel-cleaner",
          }]}
          onSavePreset={savePreset}
          presetSaved={presetSaved}
        />
      )}

      <RhwpVersionNotice mode="compare" />
      <ToolGuideWrapper slug="tableExtractor" />
    </UtilityPage>
  );
}
