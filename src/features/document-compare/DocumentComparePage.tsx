import { ToolIntro } from "../../components/ToolIntro";
import { navigateWithDocumentHandoff, stageDocumentHandoff } from "../../app/documentHandoff";
import { navigateAcrossIsolation } from "../../app/redactorIsolation";
import { withSiteBasePath } from "../../app/siteBasePath";
import { hasAdScriptPresent } from "../../app/adEligibility";
import { comparisonPair, createDocumentCompareSnapshot, documentCompareOptions, trackedArtifact } from "./documentCompareHandoff";
import { acceptsFile } from "../../app/fileAccepts";
import { useHandoffReceiver } from "../../app/useHandoffReceiver";
import { setUnsavedWork, useUnsavedWorkGuard } from "../../app/toolState";
import { useTranslation } from "react-i18next";
import { hasNativeHeader } from "./nativeHeader";
import { formattingGroups, maskLabels } from "./formattingMask";
import { AlertCircle, Download, FileText, Info, LoaderCircle, LockKeyhole, TextSearch } from "lucide-react";
import type { WordCompareResult } from "../word-compare/types";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";


import { FileShareButton } from "../../components/FileShareButton";
import { OperationProgress } from "../../components/OperationProgress";
import { PrivacyBanner } from "../../components/PrivacyBanner";
import { RhwpVersionNotice } from "../../components/RhwpVersionNotice";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { PageHeader, PrimaryButton, SectionCard, SegmentedControl, ToggleRow } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { UtilityInput, UtilityNotice, UtilityPage, UtilitySectionCard } from "../../components/UtilitySurface";
import { useOperationProgress } from "../../hooks/useOperationProgress";
import { useAppLanguage, useLocalizedPath } from "../../i18n/routing";
import { createComparisonReportArtifact } from "./comparisonResults";
import { callExcelReportWithOptions } from "./excelReportOptions";
import { compareDocumentFilePairs, inspectPairs } from "./documentCompareClient";
import { fileKey, useDocumentCompareSession } from "./documentCompareSession";
import { DocumentFileColumn } from "./DocumentFileColumn";
import { DocumentPairingPreview } from "./DocumentPairingPreview";
import { isSupportedDocumentName } from "./filePairs";
import { familyByExtension, getDocumentFileFamily } from "./documentFormat";
import { useDocumentPairFiles } from "./useDocumentPairFiles";

export function DocumentComparePage() {
  const ht = useTranslation("common").t;
  const language = useAppLanguage();
  const L = (ko: string, en: string) => language === "en" ? en : ko;
  const resultBasePath = useLocalizedPath("/tools/document-compare/results");
  const session = useDocumentCompareSession();
  const latestSession = useRef(session);
  latestSession.current = session;
  const stagingResult = useRef(false);
  const [openingResult, setOpeningResult] = useState(false);
  const openResult = async (pairNumber: number) => {
    if (stagingResult.current) return;
    const path = `${resultBasePath}/${pairNumber}`;
    const source = window.location.href;
    const snapshot = createDocumentCompareSnapshot(session);
    const pair = session.results.find(item => item.pairNumber === pairNumber);
    if (!pair) return;
    stagingResult.current = true;
    setOpeningResult(true);
    setError(null);
    try {
      const destination = new URL(withSiteBasePath(path, import.meta.env.BASE_URL), source).href;
      const staged = await stageDocumentHandoff("document-compare", destination, snapshot, () =>
        window.location.href === source && latestSession.current.results.some(item => item.originalBeforeUrl === pair.originalBeforeUrl));
      if (!staged) throw new Error("Comparison changed during transfer");
      navigateWithDocumentHandoff("document-compare", () => navigateAcrossIsolation(destination, "assign", { skipBeforeUnload: true }));
    } catch {
      setError(L("비교 결과를 임시 보관하지 못했습니다. 브라우저 저장 공간을 확인한 뒤 결과를 다시 열어 주세요.",
        "The comparison could not be held in this browser. Check site storage and open the result again."));
    } finally {
      stagingResult.current = false;
      setOpeningResult(false);
    }
  };

  const [nativeOnly, setNativeOnly] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const operation = useOperationProgress();
  const comparisonControllerRef = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => comparisonControllerRef.current?.abort(), []);

  // Unsaved-work guard: selected files count as work until a report is
  // saved, everything is removed, or the tool unmounts. Results-page links
  // stay exempt via the tool scope in AppShell.
  const [saved, setSaved] = useState(false);
  const hasCompareFiles = session.beforeFiles.length > 0 || session.afterFiles.length > 0;
  useUnsavedWorkGuard("document-compare", hasCompareFiles && !saved, {
    kind: "files",
    scopePath: "/tools/document-compare",
  });
  useEffect(() => {
    setSaved(false);
  }, [session.beforeFiles, session.afterFiles, session.results]);

  const hasFiles = session.beforeFiles.length > 0 || session.afterFiles.length > 0;
  const countMismatch = hasFiles && session.beforeFiles.length !== session.afterFiles.length;
  const hasOutput = session.webOutput || session.excelOutput || session.trackedOutput;
  const ready = session.beforeFiles.length > 0 && !countMismatch && hasOutput && !loading;
  const pairingError = countMismatch
    ? L(`수정 전 ${session.beforeFiles.length}개와 수정 후 ${session.afterFiles.length}개의 파일 수가 다릅니다.`, `${session.beforeFiles.length} before files and ${session.afterFiles.length} after files do not match.`)
    : null;
  const resetOutput = () => {
    session.clearResults();
    setError(null);
    operation.reset();
  };
  const pairFiles = useDocumentPairFiles({
    beforeFiles: session.beforeFiles,
    afterFiles: session.afterFiles,
    setBeforeFiles: session.setBeforeFiles,
    setAfterFiles: session.setAfterFiles,
    accepts: isSupportedDocumentName,
    onReset: () => { handoffGeneration.current++; resetOutput(); },
  });

  const handoffGeneration = useRef(0), pendingHandoff = useRef<number | undefined>(undefined);
  const handoff = useHandoffReceiver("document-compare", {
    kind: "inspection",
    invalidate: () => {
      if (pendingHandoff.current !== handoffGeneration.current) return;
      handoffGeneration.current++;
      resetOutput(); session.setBeforeFiles([]); session.setAfterFiles([]);
    },
    receive: async (entry, context) => {
      const epoch = ++handoffGeneration.current; pendingHandoff.current = epoch;
      const current = () => !context.signal.aborted && epoch === handoffGeneration.current;
      const accepted: File[] = [];
      const validRoles = entry.files.length === 2 && entry.roles?.length === 2 && entry.roles.includes("before") && entry.roles.includes("after");
      if (!validRoles) return { status: "rejected", accepted, rejected: entry.files.map(file => ({ file, reasonCode: "roles" })) };
      const before = entry.files[entry.roles!.indexOf("before")], after = entry.files[entry.roles!.indexOf("after")];
      try {
        if (entry.files.every(file => acceptsFile("document-compare", file))) {
          await inspectPairs([{ beforeFile: before, afterFile: after }], language, context.signal);
          if (current()) accepted.push(...entry.files);
        }
      } catch { /* Reuse the comparison client's actual-format/family admission, without comparison. */ }
      if (!current()) return { status: "cancelled", accepted: [], rejected: [] };
      resetOutput(); session.setBeforeFiles(accepted.length ? [before] : []); session.setAfterFiles(accepted.length ? [after] : []); setSaved(false);
      if (accepted.length) setUnsavedWork("document-compare", { hasWork: true, kind: "files", scopePath: "/tools/document-compare" });
      return { status: accepted.length === 2 ? "accepted" : accepted.length ? "partial" : "rejected", accepted,
        rejected: entry.files.filter(file => !accepted.includes(file)).map(file => ({ file, reasonCode: "inspection" })) };
    },
  });

  const updateFiles = (files: File[], side: "before" | "after") => {
    handoffGeneration.current++;
    const rejected = pairFiles.updateFiles(files, side);
    setError(rejected.length
      ? L(`DOCX·DOC·HWP·HWPX가 아닌 파일을 제외했습니다: ${rejected.map((file) => file.name).join(", ")}`, `Files other than DOCX, DOC, HWP, and HWPX were excluded: ${rejected.map((file) => file.name).join(", ")}`)
      : null);
  };

  const [hasCrossPair, setHasCrossPair] = useState(() => session.beforeFiles.some((before, index) => {
    const after = session.afterFiles[index];
    const beforeFamily = familyByExtension(before.name);
    return Boolean(after && beforeFamily && beforeFamily !== familyByExtension(after.name));
  }));
  useEffect(() => {
    let active = true;
    const pairs = session.beforeFiles.map((before, index) => ({ before, after: session.afterFiles[index] }))
      .filter((pair): pair is { before: File; after: File } => Boolean(pair.after));
    void Promise.all(pairs.map(async ({ before, after }) => {
      const [beforeFamily, afterFamily] = await Promise.all([getDocumentFileFamily(before), getDocumentFileFamily(after)]);
      return Boolean(beforeFamily && afterFamily && beforeFamily !== afterFamily);
    })).then((flags) => { if (active) setHasCrossPair(flags.some(Boolean)); }).catch(() => {});
    return () => { active = false; };
  }, [session.beforeFiles, session.afterFiles]);

  useEffect(() => {
    let active=true;
    setNativeOnly(false);
    if (session.beforeFiles.length && session.beforeFiles.length===session.afterFiles.length) {
      void Promise.all([...session.beforeFiles,...session.afterFiles].map(hasNativeHeader))
        .then(native=>{if(active)setNativeOnly(native.every(Boolean));}).catch(()=>{});
    }
    return ()=>{active=false;};
  },[session.beforeFiles,session.afterFiles]);

  const runComparison = async () => {
    if (pairingError) { setError(pairingError); return; }
    if (!ready) return;
    session.clearResults();
    setError(null);
    setLoading(true);
    const controller = new AbortController();
    comparisonControllerRef.current = controller;
    operation.start(L(`${session.beforeFiles.length}개 문서 쌍의 실제 형식을 확인하고 있습니다.`, `Checking the actual formats of ${session.beforeFiles.length} document pairs.`));
    // Screen results are shown as soon as every pair has one; tracked DOCX files follow and fill in
    // their download buttons (the session keeps that work alive across the results pages).
    let shown = false;
    const pairCount = session.beforeFiles.length;
    let showing: Promise<void> | undefined;
    try {
      const pairs = session.beforeFiles.map((_, index) => comparisonPair(session, index));
      const tracking = session.trackedOutput;
      const screens = new Map<number, WordCompareResult>(), arrived = new Map<number, { buffer?: ArrayBuffer; warnings: string[]; format?: "docx" | "hwp" | "hwpx" }>();
      const applyTracked = (index: number, buffer: ArrayBuffer | undefined, format?: "docx" | "hwp" | "hwpx") => session.updateResult(index + 1, (current) => ({
        ...current,
        result: { ...current.result },
        ...trackedArtifact(buffer, index + 1, current.result.beforeName, current.result.afterName, language, format),
      }));
      const show = async () => {
        const results = pairs.map((_, index) => screens.get(index)!);
        controller.signal.throwIfAborted();
        let reports: ArrayBuffer[] = [];
        let reportUnavailable = false;
        if (session.excelOutput) {
          operation.update(80, L(`${results.length}개 Excel 보고서를 준비합니다.`, `Preparing ${results.length} Excel reports.`));
          try {
            reports = await callExcelReportWithOptions(results, (nextProgress, message) => {
              operation.update(80 + Math.round(nextProgress * 0.2), message);
            }, language, controller.signal, { tableSheetScope: session.excelTableSheetScope });
          } catch (reason) {
            if (controller.signal.aborted || (reason instanceof DOMException && reason.name === "AbortError")) throw reason;
            reportUnavailable = true; // Report serialization failed; completed comparisons stay usable.
          }
        }
        controller.signal.throwIfAborted();
        session.replaceResults(results.map((result, index) => ({
          pairNumber: index + 1,
          reportUnavailable,
          originalBeforeUrl: URL.createObjectURL(pairs[index].beforeFile),
          originalAfterUrl: URL.createObjectURL(pairs[index].afterFile),
          result,
          ...createComparisonReportArtifact(reports[index], index + 1, result.beforeName, result.afterName, language),
          trackedStatus: tracking ? "pending" : undefined,
        })));
        shown = true;
        for (const [index, item] of arrived) applyTracked(index, item.buffer, item.format);
        // The page may now be left: the tracked files keep coming into the session.
        session.adoptBackground(controller);
        if (comparisonControllerRef.current === controller) comparisonControllerRef.current = undefined;
        setLoading(false);
        operation.succeed(reportUnavailable
          ? L("비교를 완료했습니다. Excel 보고서는 만들지 못했지만 비교 결과와 생성된 파일은 유지됩니다.", "Comparison complete. Excel reports are unavailable; comparison results and generated files are preserved.")
          : tracking
            ? L(`${results.length}개 문서 쌍의 비교 결과를 만들었습니다. 변경 추적·변경 표시 파일은 이어서 만듭니다.`, `Created comparison results for ${results.length} document pairs. Tracked-change and redline files follow.`)
            : L(`${results.length}개 문서 쌍의 결과를 모두 만들었습니다.`, `Created results for all ${results.length} document pairs.`));
      };
      const workerResults = await compareDocumentFilePairs(pairs, documentCompareOptions(session), (nextProgress, message) => {
        if (!shown) operation.update(session.excelOutput ? Math.round(nextProgress * 0.8) : nextProgress, message);
      }, language, controller.signal, {
        onScreen: (index, result) => { screens.set(index, result); if (screens.size === pairs.length && !showing) showing = show(); },
        onTracked: (index, buffer, warnings, format) => { arrived.set(index, { buffer, warnings, format }); if (shown) applyTracked(index, buffer, format); },
      });
      workerResults.forEach((item, index) => { if (!screens.has(index)) screens.set(index, item.result); });
      showing ??= show();
      await showing;
      // Pairs that never had a tracked file (not DOCX on both sides) stop showing it as pending.
      pairs.forEach((_, index) => { if (!arrived.has(index)) session.updateResult(index + 1, (current) => current.trackedStatus === "pending" ? { ...current, trackedStatus: undefined } : current); });
    } catch (reason) {
      // Every screen result arrived and the results are being shown (the Excel report may still run):
      // a later worker failure keeps them and only the tracked files become unavailable.
      if (!shown && showing && !controller.signal.aborted) {
        try { await showing; } catch { /* not shown: reported below */ }
      }
      if (!shown) {
        // Nothing may be published after this run ended.
        controller.abort();
        await showing?.catch(() => undefined);
      }
      if (shown) {
        // Results are on screen: only the tracked files are missing (a newer comparison or leaving the tool aborts quietly).
        if (!controller.signal.aborted) for (let pairNumber = 1; pairNumber <= pairCount; pairNumber++) session.updateResult(pairNumber, (current) => current.trackedStatus === "pending" ? { ...current, trackedStatus: "unavailable" } : current);
      } else {
        const message = comparisonErrorMessage(reason, language);
        setError(message);
        operation.fail(message);
      }
    } finally {
      if (shown) session.releaseBackground(controller);
      else setLoading(false);
      if (comparisonControllerRef.current === controller) comparisonControllerRef.current = undefined;
    }
  };

  const passwordAccessory = (file: File) => isHwpName(file.name) ? (
    <label className="col-span-2 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-2 text-orange-700 dark:text-orange-300">
      <LockKeyhole className="shrink-0" size={13} />
      <UtilityInput
        className="h-[34px] rounded-lg text-[13px]"
        type="password"
        value={session.passwords[fileKey(file)] ?? ""}
        autoComplete="off"
        aria-label={L(`${file.name} 열기 암호`, `Opening password for ${file.name}`)}
        placeholder={L("암호 문서만 입력", "Encrypted documents only")}
        onChange={(event) => { session.setPassword(file, event.target.value); resetOutput(); }}
      />
    </label>
  ) : null;

  return (
    <UtilityPage toolId="document-compare">

    {(handoff.notReceived || (handoff.result && handoff.recoveryFiles.length > 0)) && <UtilityNotice kind="warning" role="status" className="mb-4 flex-col items-start gap-2" data-handoff-recovery>
      <p>{ht(handoff.recoveryFiles.length ? "handoff.partial" : "handoff.notReceived", { count: handoff.recoveryFiles.length })}</p>
      <ul className="max-w-full break-all">{handoff.recoveryFiles.map((file, index) => <li key={index}>{file.name}</li>)}</ul>
      <div className="flex flex-wrap gap-2">
        {!!handoff.recoveryFiles.length && <Button variant="outline" onClick={() => {
          for (const file of handoff.recoveryFiles) { const url = URL.createObjectURL(file); const a = document.createElement("a"); a.href = url; a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 30000); }
          handoff.dismiss();
        }}>{ht("handoff.downloadReceived")}</Button>}
        <Button variant="ghost" onClick={handoff.dismiss}>{ht("handoff.close")}</Button>
      </div>
    </UtilityNotice>}
    {hasFiles && <UtilityNotice kind="info" className="mb-3" data-handoff-order>{ht("u5CompareHandoff.order")}</UtilityNotice>}
      <PageHeader intro={<ToolIntro toolId="document-compare" guideSlug="documentCompare" />} eyebrow="DOCUMENT TOOL" title={L("문서 비교", "Document Compare")} description={L("DOCX·DOC·HWP·HWPX 문서 쌍은 물론 Word와 HWP/HWPX의 이종 조합도 같은 메뉴에서 비교하세요.", "Compare DOCX, DOC, HWP, HWPX pairs as well as Word ↔ HWP/HWPX combinations from one tool.")}>
        <PrivacyBanner compact />
      </PageHeader>

      <UtilitySectionCard step={1} title={L("비교할 문서", "Documents to compare")} description={L("같은 번호의 파일끼리 비교합니다. Word와 HWP/HWPX를 짝지으면 글자와 표 글자만 비교합니다.", "Files at the same position are paired. Word ↔ HWP/HWPX pairs compare body text and table text only.")}>
        <div className="grid grid-cols-2 gap-3.5 max-[720px]:grid-cols-1" data-testid="document-file-grid">
          <DocumentFileColumn disabled={loading}
            files={session.beforeFiles}
            side="before"
            sideLabel={L("수정 전", "Before")}
            hint={L("DOCX·DOC·HWP·HWPX", "DOCX, DOC, HWP, or HWPX")}
            accept=".docx,.doc,.hwp,.hwpx"
            accent="blue"
            onFiles={(files) => updateFiles(files, "before")}
            onRemove={(index) => pairFiles.removeFile("before", index)}
            onMove={(from, to) => pairFiles.moveFile("before", from, to)}
            onMoveAcross={(index) => pairFiles.moveAcross("before", index)}
            renderAccessory={passwordAccessory}
          />
          <DocumentFileColumn disabled={loading}
            files={session.afterFiles}
            side="after"
            sideLabel={L("수정 후", "After")}
            hint={L("Word ↔ HWP/HWPX 교차 짝도 가능", "Word ↔ HWP/HWPX cross pairs are supported")}
            accept=".docx,.doc,.hwp,.hwpx"
            accent="blue"
            onFiles={(files) => updateFiles(files, "after")}
            onRemove={(index) => pairFiles.removeFile("after", index)}
            onMove={(from, to) => pairFiles.moveFile("after", from, to)}
            onMoveAcross={(index) => pairFiles.moveAcross("after", index)}
            renderAccessory={passwordAccessory}
          />
        </div>
        {pairingError && <UtilityNotice className="mt-3.5" kind="error" role="alert"><span className="flex min-w-0 flex-col"><strong>{L("파일 수가 맞지 않습니다.", "File counts do not match.")}</strong><small className="mt-1 text-muted-foreground">{pairingError}</small></span></UtilityNotice>}
        {!pairingError && session.beforeFiles.length > 0 && <Button variant="outline" data-testid="document-pair-swap" disabled={loading} onClick={() => {
          handoffGeneration.current++; const before = session.beforeFiles; session.setBeforeFiles(session.afterFiles); session.setAfterFiles(before); resetOutput();
        }}>{ht("u5CompareHandoff.swap")}</Button>}
        {!pairingError && session.beforeFiles.length > 0 && <DocumentPairingPreview beforeFiles={session.beforeFiles} afterFiles={session.afterFiles} language={language} />}
      </UtilitySectionCard>

      {hasCrossPair && <UtilityNotice className="mt-4" kind="info" data-testid="cross-format-compare-notice">{L("Word ↔ HWP/HWPX 조합은 글자와 표 글자만 비교합니다. 서식·그림·변경 추적 문서·원본 쪽 보기는 제공하지 않습니다.", "Word ↔ HWP/HWPX pairs compare body text and table text only. Formatting, images, tracked-change files, and Original Page View are unavailable.")}</UtilityNotice>}
      <div className="mt-4 grid grid-cols-2 gap-4 max-[720px]:grid-cols-1" data-testid="document-options-grid">
        <SectionCard className="!m-0" step={2} title={L("결과 형식", "Output formats")}>
          <div className="divide-y divide-border [&_[data-ui-component=toggle-row]]:min-h-[45px]" data-testid="document-output-options">
            <ToggleRow label={L("웹 비교", "Web comparison")} description={L("좌우 화면에서 변경 내용을 확인합니다.", "Review changes in a side-by-side view.")} checked={session.webOutput} onChange={(checked) => { session.setWebOutput(checked); resetOutput(); }} />
            <ToggleRow label={L("Excel 보고서", "Excel report")} description={L("일반 변경과 표별 비교 시트를 만듭니다.", "Create worksheets for general changes and tables.")} checked={session.excelOutput} onChange={(checked) => { session.setExcelOutput(checked); resetOutput(); }} />
            <ToggleRow label={L("변경 추적·변경 표시 문서", "Tracked-change and redline files")} description={L("DOCX는 Word 변경 추적 파일로, HWP·HWPX는 입력과 같은 형식의 한글 변경 표시 문서로 만듭니다.", "DOCX pairs get a tracked Word file; HWP/HWPX pairs get a redline document in the same format as the input.")} checked={session.trackedOutput} onChange={(checked) => { session.setTrackedOutput(checked); resetOutput(); }} />
          </div>
          {session.webOutput && <div className="mt-2 border-t border-border pt-2" data-testid="document-wide-table-layout">
            <p className="mb-2 px-1 text-[13px] font-bold">{L("넓은 표 배치", "Wide table layout")}</p>
            <SegmentedControl label={L("넓은 표 배치", "Wide table layout")} value={session.wideTableLayoutMode} onChange={(mode) => session.setWideTableLayoutMode(mode)} options={[
              { value: "auto", label: L("자동 (70% 미만 위아래)", "Auto (stack <70%)") },
              { value: "side-by-side", label: L("항상 좌우", "Always side-by-side") },
              { value: "stacked", label: L("항상 위아래", "Always stacked") },
            ]} />
          </div>}
          {session.excelOutput && <div className="mt-2 border-t border-border pt-2" data-testid="document-excel-table-scope">
            <p className="mb-2 px-1 text-[13px] font-bold">{L("Excel 표 시트 범위", "Excel table-sheet scope")}</p>
            <SegmentedControl label={L("Excel 표 시트 범위", "Excel table-sheet scope")} value={session.excelTableSheetScope} onChange={(scope) => { session.setExcelTableSheetScope(scope); resetOutput(); }} options={[
              { value: "changed-only", label: L("바뀐 칸 있는 표만", "Tables with changes") },
              { value: "all", label: L("전체 표", "All tables") },
            ]} />
          </div>}
          {session.trackedOutput && <>
            <div className="mt-2 border-t border-border pt-2 [&_[data-ui-component=toggle-row]]:min-h-[45px]">
              <ToggleRow
                label={L("변경 내용 작성자 통일", "Use one revision author")}
                description={L("기존 변경 내용을 먼저 수락한 뒤, 새 변경 기록에 사용할 작성자 이름을 설정합니다.", "Accept existing revisions first, then set the author name for new tracked changes.")}
                checked={session.rewriteRevisionAuthor}
                onChange={(checked) => { session.setRewriteRevisionAuthor(checked); resetOutput(); }}
              />
            </div>
            <label className="mt-2.5 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-2 rounded-xl bg-muted p-2.5" data-testid="document-revision-author"><span className="whitespace-nowrap text-[13px] font-bold">{L("변경 내용 작성자", "Revision author")}</span><UtilityInput className="h-[34px] rounded-lg text-[13px]" type="text" value={session.revisionAuthor} maxLength={80} placeholder="Worklazy Tools" disabled={!session.rewriteRevisionAuthor} onChange={(event) => { session.setRevisionAuthor(event.target.value); resetOutput(); }} /></label>
          </>}
          <div className="mt-3 flex items-center gap-2.5 rounded-xl bg-primary/5 p-3 text-[var(--brand-strong)]"><FileText className="shrink-0" size={20} /><span className="flex min-w-0 flex-col"><strong className="text-sm">{hasOutput ? [session.webOutput && L("웹", "Web"), session.excelOutput && "Excel", session.trackedOutput && L("변경 추적·변경 표시", "Tracked / redline")].filter(Boolean).join(" · ") : L("결과 형식을 하나 이상 선택하세요.", "Select at least one output format.")}</strong><small className="mt-1 text-[13px] text-muted-foreground">{L("지원되는 결과만 문서 쌍별로 제공합니다.", "Supported outputs are provided separately for each pair.")}</small></span></div>
        </SectionCard>
        <SectionCard className="!m-0" step={3} title={L("비교 범위", "Comparison scope")}>
          <div className="divide-y divide-border [&_[data-ui-component=toggle-row]]:min-h-[45px]" data-testid="document-scope-options">
            <ToggleRow label={L("자동 번호·글머리 무시", "Ignore auto numbering and bullets")} description={L("Word와 HWP/HWPX 이종 비교에서 문단·셀 줄 머리의 자동 번호와 글머리 기호를 제외합니다.", "Exclude automatic numbering and bullet markers at line starts when comparing Word with HWP/HWPX.")} checked={session.ignoreAutoNumbering} onChange={(checked) => { session.setIgnoreAutoNumbering(checked); resetOutput(); }} />
            <ToggleRow label={L("서식 변경 포함", "Include formatting changes")} checked={session.formatting} onChange={(checked) => { session.setFormatting(checked); resetOutput(); }} />
            <fieldset className="grid grid-cols-2 gap-2 px-3 py-2" disabled={!session.formatting || nativeOnly}>
              <legend className="text-xs text-muted-foreground">{L("세부 서식 선택 (DOCX 쌍 전용)", "Formatting groups (DOCX pairs only)")}</legend>
              {formattingGroups.map(group => <label key={group} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={session.formattingMask[group]} onChange={event => { session.setFormattingMask(current => ({...current,[group]:event.target.checked})); resetOutput(); }} />{maskLabels[group][language === "en" ? 1 : 0]}</label>)}
            </fieldset>
            <p className="px-3 py-2 text-xs text-muted-foreground">{L("DOC·HWP·HWPX 쌍은 서식 비교를 켜면 기존의 전체 서식 범위를 사용합니다. 선택한 세부 설정은 DOCX 쌍에 사용할 수 있도록 유지됩니다.","DOC, HWP and HWPX pairs use the full native formatting scope when enabled. Your detailed selection is kept for DOCX pairs.")}</p>
            <ToggleRow label={L("표 비교", "Compare tables")} checked={session.tables} onChange={(checked) => { session.setTables(checked); resetOutput(); }} />
            <ToggleRow label={L("기타 문서 영역", "Other document areas")} description={L("머리말·꼬리말, 메모, 각주·미주", "Headers, footers, comments, footnotes, and endnotes")} checked={session.metadata} onChange={(checked) => { session.setMetadata(checked); resetOutput(); }} />
          </div>
        </SectionCard>
      </div>

      <UtilityNotice className="mt-4" kind="info"><span className="flex min-w-0 flex-col"><strong>{L("파일 형식에 맞는 비교 기능을 자동으로 준비합니다.", "The appropriate comparison support is prepared automatically.")}</strong><small className="mt-1 text-[13px] text-muted-foreground">{L("처음 필요한 파일을 받는 동안에도 진행률과 현재 단계를 표시하며, 문서는 브라우저 안에서 처리합니다.", "Progress and the current step remain visible during the first download, and documents are processed in your browser.")}</small></span></UtilityNotice>
      <Card className="mt-4 flex-row items-center justify-between gap-5 overflow-visible rounded-3xl border border-border p-4 shadow-md min-[821px]:sticky min-[821px]:bottom-3 min-[821px]:z-20 min-[821px]:bg-card/95 min-[821px]:backdrop-blur-md max-[620px]:flex-col max-[620px]:items-stretch" data-sticky-action-bar="true" data-testid="document-action-bar">
        <div className="flex min-w-0 flex-1 items-center gap-2.5"><TextSearch className="shrink-0 text-primary" size={20} /><span className="flex min-w-0 flex-1 flex-col [writing-mode:horizontal-tb]" data-testid="document-action-copy"><strong className="text-sm [writing-mode:horizontal-tb]">{ready ? L(`${session.beforeFiles.length}개 문서 쌍을 비교할 준비가 됐어요.`, `${session.beforeFiles.length} document pairs are ready.`) : pairingError ? L("양쪽 파일 개수를 맞춰 주세요.", "Use the same number of files on both sides.") : !hasOutput ? L("결과 형식을 하나 이상 선택해 주세요.", "Select at least one output format.") : L("수정 전·후 문서를 선택해 주세요.", "Choose before and after documents.")}</strong><small className="mt-1 text-[13px] text-muted-foreground [writing-mode:horizontal-tb]">{L("HWP 암호는 해당 파일 아래 입력란에서만 사용됩니다.", "HWP passwords are used only for their selected files.")}</small></span></div>
        <div className="flex w-[190px] shrink-0 flex-col gap-2 [&_[data-ui-component=primary-button]]:w-full max-[620px]:w-full"><PrimaryButton accent="blue" disabled={!ready || Boolean(pairingError)} loading={loading} onClick={() => void runComparison()}>{loading ? L(`${operation.progress}% 비교 중`, `Comparing ${operation.progress}%`) : session.beforeFiles.length ? L(`${session.beforeFiles.length}개 문서 쌍 비교`, `Compare ${session.beforeFiles.length} document pairs`) : L("문서 쌍 비교", "Compare document pairs")}</PrimaryButton>
          {loading && <Button type="button" variant="secondary" className="h-11 rounded-xl font-bold" onClick={() => comparisonControllerRef.current?.abort()}>{L("비교 취소", "Cancel comparison")}</Button>}
        </div>
      </Card>
      <OperationProgress status={operation.status} progress={operation.progress} message={operation.message} logs={operation.logs} accent="blue" title={L("문서 비교 진행 상황", "Document comparison progress")} />
      {error && !pairingError && <UtilityNotice className="mt-3" kind="error" role="alert"><span className="flex flex-col"><strong>{L("비교하지 못했습니다.", "Comparison failed.")}</strong><span>{error}</span></span></UtilityNotice>}

      {session.results.length > 0 && <section className="mt-6" data-testid="document-results" aria-live="polite">
        <div className="mb-3"><p className="text-xs font-extrabold tracking-[.08em] text-green-700 uppercase dark:text-green-300">{L("작업 완료", "Complete")}</p><h2 className="mt-1 font-heading text-2xl font-medium">{L(`${session.results.length}개 문서 쌍의 결과`, `Results for ${session.results.length} document pairs`)}</h2><p className="mt-2 text-sm text-muted-foreground">{L("지원되는 결과를 문서 쌍별로 열 수 있습니다.", "Open the supported outputs for each document pair.")}</p></div>
        <div className="flex flex-col gap-2.5">{session.results.map((item) => <Card as="article" className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 overflow-visible rounded-3xl border border-border p-4 shadow-sm max-[720px]:grid-cols-[auto_minmax(0,1fr)]" data-testid="document-result-card" data-tracked-status={item.trackedStatus ?? "none"} key={item.pairNumber}>
          <span className="grid size-9 place-items-center rounded-xl bg-primary text-sm font-extrabold text-primary-foreground">{item.pairNumber}</span>
          <div className="grid min-w-0 grid-cols-[minmax(0,auto)_auto_minmax(0,auto)] items-center justify-start gap-2 max-[720px]:grid-cols-1 max-[720px]:gap-1"><strong className="max-w-52 overflow-hidden text-ellipsis whitespace-nowrap text-sm">{item.result.beforeName}</strong><span className="text-muted-foreground max-[720px]:hidden">→</span><strong className="max-w-52 overflow-hidden text-ellipsis whitespace-nowrap text-sm">{item.result.afterName}</strong><small className="col-span-full text-xs text-muted-foreground max-[720px]:col-span-1">{item.result.changes.length ? L(`${item.result.changes.length}개 변경 발견`, `${item.result.changes.length} changes found`) : L("변경 없음", "No changes")}</small></div>
          <div className="flex flex-wrap items-center justify-end gap-2 max-[720px]:col-span-full max-[720px]:grid max-[720px]:grid-cols-2 [&>*]:min-h-9 [&>*]:justify-center">
            {session.webOutput && <Button render={<Link to={`${resultBasePath}/${item.pairNumber}`} data-testid="document-view-result" />}
              aria-disabled={openingResult} onClick={event => {
                if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !hasAdScriptPresent()) return;
                event.preventDefault();
                void openResult(item.pairNumber);
              }} variant="secondary" className="rounded-xl font-bold"><TextSearch size={15} /> {L("웹 비교 보기", "View web comparison")}</Button>}
            {item.reportUrl && <Button render={<a href={item.reportUrl} download={item.reportFileName} data-testid="document-excel-download" />} className="rounded-xl bg-primary font-bold text-primary-foreground hover:bg-primary/90" onClick={() => setSaved(true)}><Download size={15} /> {L("Excel 보고서", "Excel report")}</Button>}
            {item.reportUrl && <FileShareButton url={item.reportUrl} fileName={item.reportFileName || L("문서-비교보고서.xlsx", "document-comparison-report.xlsx")} />}
            {item.trackedStatus === "pending" && <Button type="button" variant="secondary" disabled className="rounded-xl font-bold" data-testid="document-tracked-pending"><LoaderCircle className="animate-spin" size={15} /> {L("변경 표시 파일 만드는 중", "Creating the tracked file")}</Button>}
            {item.trackedUrl && <Button render={<a href={item.trackedUrl} download={item.trackedFileName} data-testid="document-tracked-download" data-tracked-format={item.trackedFormat} />} className="rounded-xl bg-primary font-bold text-primary-foreground hover:bg-primary/90" onClick={() => setSaved(true)}><Download size={15} /> {item.trackedLabel ?? L("Word 변경 추적", "Tracked Word file")}</Button>}
          </div>
          {item.reportUnavailable && <UtilityNotice data-testid="document-excel-unavailable" className="col-span-full" kind="info">{L("Excel 보고서를 만들지 못했습니다. 비교 결과와 생성된 파일은 유지됩니다.", "The Excel report is unavailable. Comparison results and generated files are preserved.")}</UtilityNotice>}
        </Card>)}</div>
      </section>}

      <ToolGuideWrapper slug="documentCompare" />
      <RhwpVersionNotice mode="compare" />
    </UtilityPage>
  );
}

function isHwpName(name: string) {
  return /\.(hwp|hwpx)$/i.test(name);
}

function comparisonErrorMessage(reason: unknown, language: "ko" | "en") {
  const fallback = language === "en"
    ? "Could not compare the documents. Check the selected files and try again."
    : "문서를 비교하지 못했습니다. 선택한 파일을 확인한 뒤 다시 시도해 주세요.";
  if (!(reason instanceof Error)) return fallback;
  const message = reason.message.trim();
  if (reason.name === "AbortError") return language === "en" ? "Document comparison was cancelled." : "문서 비교를 취소했습니다.";
  const safe = /^(?:Document pair \d+:|\d+번 문서 쌍:|Password-protected Word files|암호로 보호된 Word 파일|The selected file|선택한 파일|Could not (?:read|analyze|start|download)|문서가 너무 커서|메모리가 부족해|Ran out of memory|HWP 문서를 읽지 못했습니다|Could not read the HWP document|문서는 열었지만|The document opened, but|두 문서를 비교하는 중 사이트 오류|A site error occurred while comparing the two documents|암호를 확인하거나|암호로 보호된 문서입니다|this document is password-protected|Word 문서 비교를 시작하지 못했습니다|HWP 문서 비교를 시작하지 못했습니다|This DOC file|이 DOC 파일)/i;
  // HWP stage errors carry the file name as a prefix; keep the stage wording, not the generic fallback.
  const withoutFileName = message.replace(/^[^:\n]{1,200}:\s*/, "");
  return safe.test(message) || safe.test(withoutFileName) ? message : fallback;
}
