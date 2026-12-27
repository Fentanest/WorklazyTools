import { ToolIntro } from "../../components/ToolIntro";
import { BatchConversionPanel } from "../conversion-batch/BatchConversionPanel";
import { Check, Copy, Download, FileText, Send, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { setUnsavedWork, useUnsavedWorkGuard } from "../../app/toolState";
import { useHandoffReceiver } from "../../app/useHandoffReceiver";
import { useMemoryHandoff } from "../../components/AppShell";
import { PrivacyBanner } from "../../components/PrivacyBanner";
import { OperationProgress } from "../../components/OperationProgress";
import { PostActionRetentionBar } from "../../components/PostActionRetentionBar";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { UtilityInput, UtilityNotice, UtilityPage } from "../../components/UtilitySurface";
import { FileDropZone, FileList, PageHeader, PrimaryButton, SectionCard } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { useOperationProgress } from "../../hooks/useOperationProgress";
import { useAppLanguage } from "../../i18n/routing";
import { createSafeFileName } from "../../utils/fileNameSafety";
import { buildMarkdownTextHandoffInput, getAvailableMarkdownTextTargets, isSupportedMarkdownFile, selectMarkdownHandoffFiles } from "./handoff";
import { createSampleHwpxFile } from "./hwpxSample";
import { countMarkdownLines, estimateMarkdownTokens } from "./markdownMetrics";
import { convertToMarkdown, disposeMarkdownWorker, MARKDOWN_ACCEPT, MARKDOWN_EXTENSIONS, MARKDOWN_MAX_BYTES } from "./markdownClient";
import { MarkdownViewTabs } from "./MarkdownPreview";

export function DocumentMarkdownPage() {
  const language = useAppLanguage();
  const L = (ko: string, en: string) => language === "en" ? en : ko;
  const { t: ht } = useTranslation("common");
  const [batchFiles, setBatchFiles] = useState<File[]>();
  const [file, setFile] = useState<File>();
  const [markdown, setMarkdown] = useState("");
  const [outputName, setOutputName] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [copyStatus, setCopyStatus] = useState<"" | "copied" | "failed">("");
  const [handoffNotice, setHandoffNotice] = useState("");
  const [loading, setLoading] = useState(false);
  const [saved, setSaved] = useState(false);
  const intakeRoot = useRef<HTMLDivElement>(null);
  const active = useRef<AbortController | undefined>(undefined);
  const operation = useOperationProgress();
  const sender = useMemoryHandoff();
  const textTargets = useMemo(() => getAvailableMarkdownTextTargets(), []);
  function resetIntake() {
    active.current?.abort();
    active.current = undefined;
    setLoading(false); setMarkdown(""); setSaved(false); setError(""); setCopyStatus(""); setHandoffNotice("");
    setBatchFiles(undefined);
    operation.reset();
  }
  const handoff = useHandoffReceiver("document-markdown", { kind: "selection", receive: entry => {
    const { accepted, rejected } = selectMarkdownHandoffFiles(entry.files);
    if (accepted.length) {
      resetIntake();
      if (accepted.length === 1) {
        setFile(accepted[0]);
        setOutputName(accepted[0].name.replace(/\.[^.]+$/, ""));
      } else {
        setFile(undefined);
        setOutputName("");
        setBatchFiles(accepted);
      }
      setUnsavedWork("document-markdown", { hasWork: true, kind: "files", scopePath: "/tools/document-markdown" });
    }
    return { status: accepted.length === entry.files.length ? "accepted" : accepted.length ? "partial" : "rejected", accepted, rejected };
  } });
  useUnsavedWorkGuard("document-markdown", (!batchFiles && Boolean(file) && !saved) || handoff.recoveryFiles.length > 0, { kind: "files", scopePath: "/tools/document-markdown" });
  useEffect(() => () => {
    active.current?.abort();
    disposeMarkdownWorker();
  }, []);
  useEffect(() => {
    if (!markdown) { setUrl(""); return; }
    const next = URL.createObjectURL(new Blob([markdown], { type: "text/markdown;charset=utf-8" }));
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [markdown]);
  const copyMarkdown = useCallback(async () => {
    if (!markdown) return;
    try {
      await navigator.clipboard.writeText(markdown);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
    }
  }, [markdown]);
  useEffect(() => {
    if (!markdown) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.key.toLowerCase() !== "c") return;
      if (window.getSelection()?.toString()) return;
      event.preventDefault();
      void copyMarkdown();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [markdown, copyMarkdown]);
  const choose = (files: File[]) => {
    if (handoff.notReceived && files.some(isSupportedMarkdownFile)) handoff.dismiss();
    active.current?.abort();
    active.current = undefined;
    setLoading(false); setMarkdown(""); setSaved(false); setError(""); setCopyStatus(""); setHandoffNotice("");
    operation.reset();
    if (files.length > 1) { setFile(undefined); setOutputName(""); setBatchFiles(files); return; }
    setBatchFiles(undefined);
    const next = files.at(-1);
    if (next && !MARKDOWN_EXTENSIONS.has(next.name.split(".").at(-1)?.toLowerCase() ?? "")) {
      setFile(undefined);
      setError(L("DOCX·XLSX·XLS·PPTX·PDF·HWP·HWPX 파일을 선택해 주세요.", "Choose a DOCX, XLSX, XLS, PPTX, PDF, HWP, or HWPX file."));
      return;
    }
    if (next && next.size > MARKDOWN_MAX_BYTES) {
      setFile(undefined); setError(L("50 MiB 이하의 파일을 선택해 주세요.", "Choose a file no larger than 50 MiB.")); return;
    }
    setFile(next);
    setOutputName(next?.name.replace(/\.[^.]+$/, "") ?? "");
  };
  const convertFile = async (target: File) => {
    active.current?.abort();
    const controller = new AbortController(); active.current = controller;
    setLoading(true); setError(""); setMarkdown(""); setSaved(false); setCopyStatus(""); setHandoffNotice("");
    operation.start(L("Markdown 변환 기능을 준비합니다.", "Preparing Markdown conversion."));
    try {
      const result = await convertToMarkdown(target, controller.signal, ({ progress, phase }) => {
        if (active.current !== controller) return;
        operation.updateCurrent(progress, phase === "converting"
          ? L("문서의 텍스트와 구조를 읽고 있습니다.", "Reading document text and structure.")
          : L("변환에 필요한 파일을 이 브라우저에 불러옵니다. 첫 실행은 시간이 걸릴 수 있습니다.", "Loading conversion files into this browser. The first run may take a while."));
      });
      if (active.current !== controller || controller.signal.aborted) return;
      setMarkdown(result);
      operation.succeed(L("Markdown 파일을 만들었습니다.", "Markdown file created."));
    } catch (reason) {
      if (active.current !== controller || controller.signal.aborted) return;
      const code = (reason as Error & { code?: string }).code ?? (reason as Error).message;
      const message = code === "NO_TEXT"
        ? L("추출할 텍스트가 없습니다. 빈 문서이거나 스캔 PDF일 수 있으며, 스캔 PDF의 OCR은 이 도구에서 지원하지 않습니다.", "No text was extracted. The document may be empty or a scanned PDF; OCR is not supported for scanned PDFs.")
        : code === "ENCRYPTED"
          ? L("암호로 보호된 파일은 열 수 없습니다. 암호를 해제한 사본을 선택해 주세요.", "Password-protected files cannot be opened. Choose an unlocked copy.")
          : code === "RUNTIME_UNAVAILABLE"
            ? L("변환 파일을 불러오지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.", "Conversion files could not be loaded. Check your connection and retry.")
            : code === "WORKER_TIMEOUT" || code === "CONVERSION_TIMEOUT"
              ? L("변환 대기 시간이 초과됐습니다. 더 작은 파일로 다시 시도해 주세요.", "Conversion timed out. Try a smaller file.")
              : L("문서를 변환하지 못했습니다. 파일 형식과 손상 여부를 확인해 주세요.", "The document could not be converted. Check its format and whether it is damaged.");
      setError(message); operation.fail(message);
    } finally {
      if (active.current === controller) { active.current = undefined; setLoading(false); }
    }
  };
  const run = async () => {
    if (!file) return;
    await convertFile(file);
  };
  const runSample = async () => {
    resetIntake();
    try {
      const sample = await createSampleHwpxFile(language === "en" ? "en" : "ko");
      if (handoff.notReceived) handoff.dismiss();
      setFile(sample);
      setOutputName("sample");
      await convertFile(sample);
    } catch {
      const message = L("샘플 문서를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.", "Could not create the sample document. Please try again.");
      setError(message); operation.fail(message);
    }
  };
  const cancel = () => {
    active.current?.abort(); active.current = undefined; setLoading(false);
    operation.reset();
  };
  const sendText = (target: ReturnType<typeof getAvailableMarkdownTextTargets>[number]) => {
    const result = buildMarkdownTextHandoffInput(target, markdown);
    if (!result.ok) {
      setHandoffNotice(result.reason === "text-size"
        ? L("텍스트 결과가 1 MiB를 넘어 보낼 수 없습니다.", "The text result exceeds 1 MiB and cannot be sent.")
        : L("텍스트 수신 도구를 사용할 수 없습니다.", "The text receiver is not available."));
      return;
    }
    setHandoffNotice("");
    sender.send(result.input);
  };
  const copyFeedback = copyStatus === "copied"
    ? L("Markdown을 클립보드에 복사했습니다.", "Copied Markdown to clipboard.")
    : copyStatus === "failed"
      ? L("Markdown을 복사하지 못했습니다. 브라우저의 클립보드 권한을 확인해 주세요.", "Could not copy Markdown. Check clipboard permission in your browser.")
      : "";
  return <UtilityPage toolId="document-markdown" className="[--primary:var(--brand-strong)] [&_.bg-primary:hover]:bg-[var(--brand-strong)] [&_[data-ui-component=file-list]>li>span:first-child]:text-foreground [&_[data-testid=pdf-download]_small]:text-primary-foreground [&_.privacy-inline]:text-foreground [&_.ui-step-number]:bg-[var(--brand-strong)] [&_.ui-step-number]:text-primary-foreground [&_[data-slot=notice]]:text-foreground">
    <div ref={intakeRoot} className="contents">
    {(handoff.notReceived || (handoff.result && handoff.recoveryFiles.length > 0)) && <UtilityNotice kind="warning" role="status" className="mb-4 flex-col items-start gap-2" data-handoff-recovery>
      <p>{ht(handoff.recoveryFiles.length ? "handoff.partial" : "handoff.notReceived", { count: handoff.recoveryFiles.length })}</p>
      <ul className="max-w-full break-all">{handoff.recoveryFiles.map((item, index) => <li key={index}>{item.name}</li>)}</ul>
      <div className="flex flex-wrap gap-2">
        {!!handoff.recoveryFiles.length && <Button type="button" variant="outline" onClick={() => {
          for (const item of handoff.recoveryFiles) {
            const objectUrl = URL.createObjectURL(item);
            const anchor = document.createElement("a");
            anchor.href = objectUrl;
            anchor.download = item.name;
            anchor.click();
            setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
          }
          setTimeout(() => handoff.dismiss(), 0);
        }}>{ht("handoff.downloadReceived")}</Button>}
        <Button type="button" variant="outline" disabled={loading} onClick={() => intakeRoot.current?.querySelector<HTMLInputElement>('input[type="file"]')?.click()}>{ht("handoff.selectAgain")}</Button>
        <Button type="button" variant="ghost" onClick={() => handoff.dismiss()}>{ht("handoff.close")}</Button>
      </div>
    </UtilityNotice>}
    <PageHeader intro={<ToolIntro toolId="document-markdown" guideSlug="documentMarkdown" />} eyebrow="MARKDOWN" title={L("문서 → Markdown", "Document to Markdown")}
      description={L("워드·엑셀·PPTX·PDF와 한글(HWP·HWPX) 문서의 글자와 표를 Markdown으로 저장하세요.", "Save text and tables from Word, Excel, PPTX, PDF and Hangul (HWP·HWPX) documents as Markdown.")}>
      <PrivacyBanner compact />
    </PageHeader>
    {batchFiles ? <BatchConversionPanel mode="markdown" files={batchFiles} onClose={() => setBatchFiles(undefined)} /> : <>
    <SectionCard step={1} title={L("문서 선택", "Choose a document")} description="DOCX · XLSX · XLS · PPTX · PDF · HWP · HWPX">
      {/* onNewFiles receives only the newly chosen files so replacing a single file does not merge into a batch. */}
      <FileDropZone disabled={loading} accept={MARKDOWN_ACCEPT} multiple files={file ? [file] : []} onFiles={choose} onNewFiles={choose} accent="blue"
        hint={L("여러 파일을 놓거나 선택하세요. 파일당 최대 50 MiB.", "Drop or choose files, up to 50 MiB each.")} />
      {file && <FileList files={[file]} accent="blue" onRemove={() => choose([])} />}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="button" variant="outline" data-testid="markdown-sample-hwpx" disabled={loading} onClick={() => void runSample()}>
          <FileText size={16} /> {L("샘플 HWPX 체험", "Try sample HWPX")}
        </Button>
      </div>
    </SectionCard>
    <UtilityNotice className="my-4" kind="info" icon={<FileText size={18} />}>
      <span>{L(
        "문서의 글자와 표를 Markdown으로 옮깁니다. HWP·HWPX는 브라우저 안에서 바로 변환합니다. 원본의 화면 모양·수식은 남지 않습니다. 스캔 PDF의 글자를 읽으려면 PDF → 문서에서 OCR을 사용하세요.",
        "Move text and tables into Markdown. HWP and HWPX convert locally inside your browser. The original layout and formulas are not kept. To read text in scanned PDFs, use OCR in PDF → Document.")}</span>
    </UtilityNotice>
    <div className="my-4 flex flex-wrap gap-2">
      <PrimaryButton accent="blue" disabled={!file || loading} loading={loading} onClick={() => void run()}>
        {L("Markdown 만들기", "Create Markdown")}
      </PrimaryButton>
      {loading && <Button variant="outline" onClick={cancel}><X size={16} />{L("취소", "Cancel")}</Button>}
    </div>
    {error && <UtilityNotice kind="error" role="alert">{error}</UtilityNotice>}
    <OperationProgress status={operation.status} progress={operation.progress} message={operation.message} logs={operation.logs} accent="blue" />
    {markdown && <SectionCard step={2} title={L("Markdown 결과", "Markdown result")} description={L("내용을 확인하고 파일로 저장하세요.", "Review the content and save the file.")}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Button className="min-h-10 rounded-xl px-4 text-sm font-bold focus-visible:ring-3 focus-visible:ring-ring/40" data-testid="markdown-copy" type="button" onClick={() => void copyMarkdown()}>
          {copyStatus === "copied" ? <Check size={16} /> : <Copy size={16} />}
          {L("Markdown 복사", "Copy Markdown")}
        </Button>
        <kbd className="rounded-md border border-border bg-muted px-2 py-1 text-xs text-muted-foreground">Ctrl+Shift+C / Cmd+Shift+C</kbd>
        <span aria-live="polite" className={`text-xs ${copyStatus === "failed" ? "text-destructive" : "text-muted-foreground"}`}>{copyFeedback}</span>
      </div>
      <div data-testid="markdown-metrics" className="mb-3 flex flex-wrap gap-x-4 gap-y-1 rounded-xl bg-muted px-3 py-2 text-xs text-muted-foreground">
        <span>{L("글자수", "Characters")}: <strong className="tabular-nums text-foreground">{markdown.length.toLocaleString()}</strong></span>
        <span>{L("줄수", "Lines")}: <strong className="tabular-nums text-foreground">{countMarkdownLines(markdown).toLocaleString()}</strong></span>
        <span>{L("예상 LLM 토큰", "Est. LLM tokens")}: <strong className="tabular-nums text-foreground">~{estimateMarkdownTokens(markdown).toLocaleString()}</strong></span>
      </div>
      <MarkdownViewTabs markdown={markdown} rawLabel={L("원문", "Raw Markdown")} previewLabel={L("미리보기", "Preview")}
        rawAriaLabel={L("Markdown 원문", "Raw Markdown")} previewAriaLabel={L("Markdown 미리보기", "Markdown preview")} />
      {textTargets.length > 0 && <div className="mt-3 flex flex-wrap items-center gap-2">
        {textTargets.map(target => <Button key={target.receiverId} className="min-h-10 rounded-xl px-4 text-sm font-bold" variant="outline" type="button"
          data-testid={`markdown-handoff-${target.receiverId}`} onClick={() => sendText(target)}>
          <Send size={16} /> {target.receiverId === "text-compare-text" ? L("텍스트 비교로 보내기", "Send to text compare") : L("텍스트 도구로 보내기", "Send to text tools")}
        </Button>)}
        {handoffNotice && <span role="alert" className="text-xs text-destructive">{handoffNotice}</span>}
      </div>}
      <label className="my-3 flex items-center gap-2 text-sm">
        <span className="shrink-0 whitespace-nowrap font-medium">{L("파일명", "File name")}</span>
        <UtilityInput value={outputName} onChange={event => { setOutputName(event.target.value); setSaved(false); }} /><span className="shrink-0 whitespace-nowrap">.md</span>
      </label>
      {url && <Button render={<a data-testid="markdown-download" href={url} download={createSafeFileName(outputName || "document") + ".md"} onClick={() => setSaved(true)} />}><Download size={16} />{L("Markdown 다운로드", "Download Markdown")}</Button>}
    </SectionCard>}
    {markdown && url && <PostActionRetentionBar toolId="document-markdown" completedKey={url} omitReceivers={["text-tools-text", "text-compare-text"]} />}
    </>}
    </div>
    <ToolGuideWrapper slug="documentMarkdown" />
  </UtilityPage>;
}
