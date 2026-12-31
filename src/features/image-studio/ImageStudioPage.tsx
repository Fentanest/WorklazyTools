import { ToolIntro } from "../../components/ToolIntro";
import { useConfirmation } from "../../hooks/useConfirmation";
import { getSeoDefinition } from "../../app/seo";
import { ToolGuideLink } from "../../components/ToolGuideLink";
import type { DeliveryResult, IntakeContext } from "../../app/memoryHandoff";
import { ImageIcon, Images, LayoutGrid, Scissors, Sparkles } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import { OperationProgress } from "../../components/OperationProgress";
import { PostActionRetentionBar } from "../../components/PostActionRetentionBar";
import { PrivacyBanner } from "../../components/PrivacyBanner";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { UtilityNotice, UtilityPage } from "../../components/UtilitySurface";
import { PageHeader } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { cn } from "../../lib/utils";
import { useOperationProgress } from "../../hooks/useOperationProgress";
import { useLocalizedPath } from "../../i18n/routing";
import { BatchImagePanel, CollagePanel, GifPanel } from "./ImageProcessingPanels";
import { filterRasterImages } from "./imageStudioShared";
import { IMAGE_EDITOR_ENGINE } from "../../app/publicServiceConfig.mjs";
import { setUnsavedWork, useUnsavedWorkGuard } from "../../app/toolState";
import { DirectEntryConfirmation, DirectEntryNotice } from "../../components/DirectEntryNotice";
import type { ImageDirectPreset } from "./imageDirect";
import { useImageDirect } from "./imageDirectLifecycle";
import { acceptsFile } from "../../app/fileAccepts";
import { useHandoffReceiver } from "../../app/useHandoffReceiver";
import { ImageEditor } from "./ImageEditorLegacy";
import { ImageSplitPanel } from "./split/ImageSplitPanel";
import { imageSplitTabs } from "./split/imageSplitCopy";

const LibraryImageEditor = lazy(() => import("./editor/LibraryImageEditor"));

type StudioTab = "editor" | "batch" | "collage" | "gif" | "split";

export interface ImageEditorDirectHandle {
  apply: (preset?: ImageDirectPreset) => void;
  cancel: () => void;
  receive: (file: File, context: IntakeContext, preserveOutputFormat?: boolean) => Promise<boolean>;
  invalidate: () => void;
}
function imageIntakeResult(files: File[], accepted: File[]): DeliveryResult {
  const rejected = files.filter(file => !accepted.includes(file)).map(file => ({ file, reasonCode: "rejected" }));
  return { status: rejected.length ? (accepted.length ? "partial" : "rejected") : "accepted", accepted, rejected };
}
function protectImageInput() {
  setUnsavedWork("image-studio", { hasWork: true, kind: "files", scopePath: "/tools/image-studio" });
}
export function ImageStudioPage({ preset }: { preset?: ImageDirectPreset }) {
  const { t, i18n } = useTranslation("features");
  const { t: commonT } = useTranslation("common");
  const { confirm, confirmation } = useConfirmation();
  const pageElement = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<StudioTab>("editor");
  const progress = useOperationProgress();
  const activeController = useRef<AbortController | undefined>(undefined);

  const language = i18n.language === "en" ? "en" : "ko";
  const tabsCopy = imageSplitTabs[language];
  const photoEditorPath = useLocalizedPath("/tools/photo-editor");
  const [visited, setVisited] = useState<Set<StudioTab>>(() => new Set(["editor"]));
  const [editorDirty, setEditorDirty] = useState(false);
  const [editorFileLoaded, setEditorFileLoaded] = useState(false);
  const [otherDirty, setOtherDirty] = useState<Record<string, boolean>>({});
  const [resultReset, setResultReset] = useState(0);
  const [completedKey, setCompletedKey] = useState<string | null>(null);
  const exportCountRef = useRef(0);
  useEffect(() => { setCompletedKey(null); }, [tab, resultReset]);
  useEffect(() => {
    if (tab !== "editor" && progress.status === "success") {
      exportCountRef.current += 1;
      setCompletedKey(`${tab}:${resultReset}:${exportCountRef.current}`);
    }
  }, [tab, progress.status, resultReset]);
  const [batchQueue, setBatchQueue] = useState<{ inputFiles: File[]; handoffFiles: File[] }>({ inputFiles: [], handoffFiles: [] });
  const batchQueueRef = useRef(batchQueue);
  const [batchNotice, setBatchNotice] = useState<"added" | "limit" | undefined>();
  const batchCount = batchQueue.inputFiles.length + batchQueue.handoffFiles.length;
  const updateBatchQueue = (next: typeof batchQueue) => {
    batchQueueRef.current = next;
    setBatchQueue(next);
  };
  const appendBatchFiles = (incoming: File[]) => {
    const current = batchQueueRef.current;
    const available = 50 - current.inputFiles.length - current.handoffFiles.length;
    const accepted = filterRasterImages(incoming);
    setBatchNotice(accepted.length > available ? "limit" : undefined);
    const added = accepted.slice(0, Math.max(0, available));
    updateBatchQueue({ ...current, inputFiles: [...current.inputFiles, ...added] });
    return added;
  };
  const onEditedResult = (file: File) => {
    const current = batchQueueRef.current;
    if (current.inputFiles.length + current.handoffFiles.length >= 50) {
      setBatchNotice("limit");
      return;
    }
    updateBatchQueue({ ...current, handoffFiles: [...current.handoffFiles, file] });
    setBatchNotice("added");
  };
  const removeBatchFile = (index: number) => {
    const current = batchQueueRef.current;
    updateBatchQueue(index < current.inputFiles.length
      ? { ...current, inputFiles: current.inputFiles.filter((_, i) => i !== index) }
      : { ...current, handoffFiles: current.handoffFiles.filter((_, i) => i !== index - current.inputFiles.length) });
    setBatchNotice(undefined);
  };
  const editorHandle = useRef<ImageEditorDirectHandle | undefined>(undefined);
  const batchEditorIntake = useRef<AbortController | undefined>(undefined);
  const openBatchResult = async (file: File) => {
    if (batchEditorIntake.current) return;
    const controller = new AbortController();
    batchEditorIntake.current = controller;
    try {
      if (editorDirty && !await confirm(t("image.editor.confirm"), commonT("actions.reset"))) return;
      if (controller.signal.aborted) return;
      setTab("editor");
      progress.reset();
      // Commit the visible editor before its intake checks the active flag.
      do { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); }
      while (!editorHandle.current && !controller.signal.aborted);
      if (!controller.signal.aborted) {
        const accepted = await editorHandle.current?.receive(file, { signal: controller.signal }, true);
        if (accepted && !controller.signal.aborted) pageElement.current?.querySelector<HTMLElement>('[data-image-owner="editor"]')?.focus();
      }
    } finally {
      if (batchEditorIntake.current === controller) batchEditorIntake.current = undefined;
    }
  };
  useEffect(() => () => batchEditorIntake.current?.abort(), []);
  const editHandoff = useHandoffReceiver("image-edit", {
    kind: "inspection",
    invalidate: () => editorHandle.current?.invalidate(),
    receive: async (entry, context) => {
      setTab("editor");
      const file = entry.files[0];
      // The library chunk can still be loading when the first handoff delivers its token.
      while (!editorHandle.current && !context.signal.aborted) {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      }
      const accepted = file && acceptsFile("image-edit", file) && filterRasterImages([file]).length
        && !context.signal.aborted && await editorHandle.current?.receive(file, context) ? [file] : [];
      return imageIntakeResult(entry.files, accepted);
    },
  });
  const batchHandoff = useHandoffReceiver("image-batch", {
    kind: "selection",
    receive: (entry, { signal }) => {
      if (signal.aborted) return imageIntakeResult(entry.files, []);
      setVisited(current => new Set([...current, "batch"]));
      setTab("batch");
      const accepted = appendBatchFiles(entry.files.filter(file => acceptsFile("image-batch", file)));
      if (accepted.length) protectImageInput();
      return imageIntakeResult(entry.files, accepted);
    },
  });
  // Both receivers share a route. A token rejected by one can belong to the other.
  const notReceived = editHandoff.notReceived && batchHandoff.notReceived;
  const recoveryFiles = [editHandoff, batchHandoff].flatMap(receiver => receiver.result ? receiver.recoveryFiles : []);
  const dismissHandoff = () => { editHandoff.dismiss(); batchHandoff.dismiss(); };
  const downloadReceived = () => {
    for (const file of recoveryFiles) {
      const url = URL.createObjectURL(file);
      const anchor = document.createElement("a"); anchor.href = url; anchor.download = file.name;
      document.body.append(anchor); anchor.click(); anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    }
    setTimeout(dismissHandoff, 0);
  };
  const pageDirty = editorDirty || batchCount > 0 || recoveryFiles.length > 0 || Object.values(otherDirty).some(Boolean) || progress.status === "running";
  useUnsavedWorkGuard("image-studio", pageDirty, { kind: "files", scopePath: "/tools/image-studio" });
  const reportOtherDirty = useCallback((tab: string, value: boolean) => setOtherDirty(current => current[tab] === value ? current : { ...current, [tab]: value }), []);
  const direct = useImageDirect(preset, pageDirty, next => {
    activeController.current?.abort();
    activeController.current = undefined;
    progress.reset();
    setResultReset(value => value + 1);
    editorHandle.current?.apply(next);
    setTab("editor");
  });
  useEffect(() => () => activeController.current?.abort(), []);

  const compactEditor = tab === "editor" && editorFileLoaded;
  useLayoutEffect(() => {
    const page = pageElement.current?.closest<HTMLElement>('[data-tool-page="image-studio"]');
    if (!page) return;
    if (compactEditor) page.dataset.editorLoaded = "true";
    else delete page.dataset.editorLoaded;
  }, [compactEditor]);

  return (
    <UtilityPage toolId="image-studio" className="image-studio-page">
      {confirmation}
      <DirectEntryConfirmation open={direct.pending} onAccept={direct.accept} onReject={direct.reject} />
      {direct.acceptedPreset && <DirectEntryNotice purpose={direct.acceptedPreset.purpose} title={language === "ko" ? ({ resize: "이미지 크기 조정", mosaic: "이미지 모자이크", watermark: "이미지 워터마크" })[direct.acceptedPreset.purpose] : ({ resize: "Resize an image", mosaic: "Mosaic an image", watermark: "Watermark an image" })[direct.acceptedPreset.purpose]} description={language === "ko" ? ({ resize: "이미지를 넣고 크기 패널에서 치수를 조정하세요.", mosaic: "이미지를 넣고 효과를 적용할 영역을 지정하세요.", watermark: "이미지를 넣고 텍스트를 입력한 뒤 직접 추가하세요. 자동으로 삽입하지 않습니다." })[direct.acceptedPreset.purpose] : ({ resize: "Add an image and adjust its dimensions in the size panel.", mosaic: "Add an image and select the area for the mosaic effect.", watermark: "Add an image, enter text, and add it when ready. Text is not inserted automatically." })[direct.acceptedPreset.purpose]} />}
      <div className="image-studio-header-row">
        <PageHeader intro={<ToolIntro toolId="image-studio" guideSlug="image" />} eyebrow="IMAGE EDITOR" title={direct.acceptedPreset ? getSeoDefinition(language, `/tools/image-studio/${direct.acceptedPreset.purpose}`).title.split(/\s(?:\||—|-)\s/)[0] : t("image.title")} description={t("image.description")}>
          <PrivacyBanner compact />
        </PageHeader>
        <Card as="nav" className="studio-tabs mb-3 grid grid-cols-5 gap-1 rounded-2xl border border-border bg-muted p-1.5 py-1.5 shadow-none ring-0" aria-label={t("image.tabs.label")} data-testid="image-studio-tabs">
          {([
            ["editor", tabsCopy.editor, ImageIcon], ["batch", tabsCopy.batch, Images], ["collage", tabsCopy.collage, LayoutGrid], ["gif", tabsCopy.gif, Sparkles], ["split", tabsCopy.split, Scissors],
          ] as const).map(([value, label, Icon]) => <Button type="button" variant="ghost" className={cn("min-h-11 flex-col gap-0.5 rounded-xl px-1 py-1.5 text-xs text-muted-foreground hover:bg-card hover:text-foreground", tab === value && "active bg-card text-sky-700 shadow-sm hover:bg-card dark:text-sky-300")} aria-pressed={tab === value} data-state={tab === value ? "active" : "inactive"} onClick={() => { batchEditorIntake.current?.abort(); activeController.current?.abort(); activeController.current = undefined; editorHandle.current?.cancel(); setVisited(current => new Set([...current, value])); setTab(value); progress.reset(); }} key={value}><Icon size={17} /><span>{label}</span></Button>)}
        </Card>
      </div>
      {direct.acceptedPreset && <p className="mb-3 text-sm"><ToolGuideLink /></p>}

      <UtilityNotice className="image-format-notice mb-2">{t("image.heic")}</UtilityNotice>
      {(tab === "batch" || tab === "collage" || tab === "gif" || tab === "split") && <UtilityNotice className="image-worker-notice mb-2">{t("image.offscreen")}</UtilityNotice>}
      {!(tab === "editor" && editorFileLoaded) && <p className="mb-2 text-xs text-muted-foreground" data-testid="image-studio-layer-editor-link">
        {language === "ko" ? "레이어·마스크·PSD 편집이 필요하면 " : "Need layers, masks, or PSD editing? "}
        <Link to={photoEditorPath} className="font-bold text-primary underline">{language === "ko" ? "레이어 편집기 (베타)" : "Layered Editor (Beta)"}</Link>
      </p>}

      {(notReceived || recoveryFiles.length > 0) && <UtilityNotice role="status" className="mb-3" data-testid="image-handoff-recovery">
        <p>{recoveryFiles.length ? commonT("handoff.partial", { count: recoveryFiles.length }) : commonT("handoff.notReceived")}</p>
        {recoveryFiles.map((file, index) => <p className="break-all" key={index}>{file.name}</p>)}
        <div className="mt-2 flex flex-wrap gap-2">
          {recoveryFiles.length > 0 && <Button type="button" variant="outline" onClick={downloadReceived}>{commonT("handoff.downloadReceived")}</Button>}
          <Button type="button" variant="outline" onClick={() => pageElement.current?.querySelector<HTMLInputElement>(`[data-image-owner="${tab === "batch" ? "batch" : "editor"}"] input[type="file"]`)?.click()}>{commonT("handoff.selectAgain")}</Button>
          <Button type="button" variant="outline" onClick={dismissHandoff}>{commonT("handoff.close")}</Button>
        </div>
      </UtilityNotice>}
      <div ref={pageElement}>
      <div hidden={tab !== "editor"} data-image-owner="editor" role="region" aria-label={t("image.tabs.editor")} tabIndex={-1}>{IMAGE_EDITOR_ENGINE === "library" ? <Suspense fallback={<p role="status">{t("image.library.loading")}</p>}><LibraryImageEditor active={tab === "editor"} preset={direct.acceptedPreset} handleRef={editorHandle} onDirty={setEditorDirty} onEditedResult={onEditedResult} onFileLoaded={setEditorFileLoaded} batchCount={batchCount} batchNotice={batchNotice} /></Suspense> : <ImageEditor active={tab === "editor"} preset={direct.acceptedPreset} handleRef={editorHandle} onDirty={setEditorDirty} onEditedResult={onEditedResult} batchCount={batchCount} batchNotice={batchNotice} />}</div>
      {visited.has("batch") && <div hidden={tab !== "batch"} data-image-owner="batch"><BatchImagePanel onOpenResult={file => void openBatchResult(file)} inputFiles={batchQueue.inputFiles} handoffFiles={batchQueue.handoffFiles} onFiles={appendBatchFiles} onRemove={removeBatchFile} limitReached={batchNotice === "limit"} progress={progress} controllerRef={activeController} active={tab === "batch"} onDirty={reportOtherDirty} resetResults={resultReset} /></div>}
      {visited.has("collage") && <div hidden={tab !== "collage"} data-image-owner="collage"><CollagePanel progress={progress} controllerRef={activeController} active={tab === "collage"} onDirty={reportOtherDirty} resetResults={resultReset} /></div>}
      {visited.has("gif") && <div hidden={tab !== "gif"} data-image-owner="gif"><GifPanel progress={progress} controllerRef={activeController} active={tab === "gif"} onDirty={reportOtherDirty} resetResults={resultReset} /></div>}
      {visited.has("split") && <div hidden={tab !== "split"} data-image-owner="split"><ImageSplitPanel progress={progress} controllerRef={activeController} active={tab === "split"} onDirty={reportOtherDirty} resetResults={resultReset} /></div>}

      </div>
      <OperationProgress {...progress} accent="sky" title={t("image.log")} />
      {progress.status === "running" && <div className="mt-2 flex justify-end"><Button className="rounded-xl" variant="secondary" type="button" onClick={() => activeController.current?.abort()}>{t("image.cancel")}</Button></div>}
      {tab !== "editor" && completedKey && <PostActionRetentionBar toolId="image-studio" completedKey={completedKey} />}

      <ToolGuideWrapper slug="image" />
    </UtilityPage>
  );
}
