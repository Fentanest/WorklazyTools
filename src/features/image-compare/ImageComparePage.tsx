import { ToolIntro } from "../../components/ToolIntro";
import { acceptsFile } from "../../app/fileAccepts";
import { useHandoffReceiver } from "../../app/useHandoffReceiver";
import { setUnsavedWork, useUnsavedWorkGuard } from "../../app/toolState";
import {ImageWorkingHistory,ImageFileCatalog,type ImageWorkingState} from "./history.ts";
import {pixelOptionMeaning} from "./optionMeaning.ts";
import {ImageReportPanel} from "../comparison-report/ToolReportPanels.tsx";
import {sharedImageReportOwner} from "../comparison-report/ImageReportOwner.ts";
import {AlignmentRoiEditor} from "./AlignmentRoiEditor.tsx";
import {ManualAlignEditor} from "./ManualAlignEditor.tsx";
import {alignPreviewErrorKey,loadAlignPreview,releaseAlignPreview,type AlignPreview,type AlignPreviews} from "./alignPreview.ts";
import {tidyTransform} from "./manualAlign.ts";
import type { AlignmentCandidate, Matrix3, AlignmentFeatureRois } from "./alignmentTypes.ts";
import { MAX_REGION_PASSES, disposeImageResult } from "./memory.ts";
import { RegionPresetBar } from "./RegionPresetBar.tsx";
import { defaultPresetOptions, readCustomPresets, readDefaultPreset, sameRegionOptions } from "./regionPresets.ts";
import type { RegionOptions } from "./types.ts";
import { PostActionRetentionBar } from "../../components/PostActionRetentionBar";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { UtilityField, UtilityInput, UtilityNotice, UtilityPage, UtilitySectionCard, UtilitySelect } from "../../components/UtilitySurface";
import { FileDropZone, PageHeader, ToggleRow } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { compareImages, scanRegions, proposeAlignment } from "./client.ts";
import { ImageViews, type ImageT } from "./ImageViews.tsx";
import { applyMatrix, inverseMatrix } from "./geometry.ts";
import { DEFAULT_PIXEL_OPTIONS, DEFAULT_REGION_OPTIONS, IDENTITY_TRANSFORM, type ImageCompareResult, type RegionPass, type Transform } from "./types.ts";
import { extractClipboardImage, readClipboardImageFromNavigator, resolvePasteTarget, type PasteSide } from "./clipboard.ts";
export function ImageComparePage() {
  const ht = useTranslation("common").t;
  const { t: translate,i18n } = useTranslation(); const i18nT = translate as unknown as ImageT; const t: ImageT = (key, values) => i18nT(`features:imageCompare.${key === "working" ? "processing" : key}`, values);
  const [left, setLeft] = useState<File>(), [right, setRight] = useState<File>();
  const [pasteTarget, setPasteTarget] = useState<PasteSide>("left"), [pasteStatus, setPasteStatus] = useState("");
  const [options, setOptions] = useState({ ...DEFAULT_PIXEL_OPTIONS }), [transform, setTransform] = useState({ ...IDENTITY_TRANSFORM });
  const catalog=useRef(new ImageFileCatalog()),history=useRef(new ImageWorkingHistory({options:{...DEFAULT_PIXEL_OPTIONS},transform:{...IDENTITY_TRANSFORM},regionOptions:{...DEFAULT_REGION_OPTIONS},alignmentMode:"affine"}));
  const [,refreshHistory]=useState(0);const ko=i18n.resolvedLanguage?.startsWith("ko");
  const [featureRois,setFeatureRois]=useState<AlignmentFeatureRois>();
  const [autoMatrix,setAutoMatrix]=useState<Matrix3>(),[alignmentMode,setAlignmentMode]=useState<AlignmentCandidate['mode']>('affine');
  const [candidate,setCandidate]=useState<AlignmentCandidate>(),[preview,setPreview]=useState<ImageCompareResult>(),[revertState,setRevertState]=useState<{transform:Transform;matrix?:Matrix3}>();
  const previewRef=useRef<ImageCompareResult|undefined>(undefined);
  const [result, setResult] = useState<ImageCompareResult>(), [passes, setPasses] = useState<RegionPass[]>([]), [activePass, setActivePass] = useState("");
  const [regionOptions, setRegionOptions] = useState({ ...DEFAULT_REGION_OPTIONS }), [focusId, setFocusId] = useState<string>(), [boxes, setBoxes] = useState(true), [darken, setDarken] = useState(false);
  const [ocrBusy,setOcrBusy]=useState(false),[ocrRetainedBytes,setOcrRetainedBytes]=useState(0);
  // The on-screen alignment editor is opened on request; its reduced previews are reserved like other kept views.
  const [alignOpen,setAlignOpen]=useState(false),[alignPreviewBytes,setAlignPreviewBytes]=useState(0),[alignPreviews,setAlignPreviews]=useState<AlignPreviews>(),[alignLoading,setAlignLoading]=useState(false),[alignError,setAlignError]=useState<string>();
  const alignBytes=useRef(0);const reportAlignBytes=(bytes:number)=>{alignBytes.current=bytes;setAlignPreviewBytes(bytes);};
  const [busy, setBusy] = useState(false), [progress, setProgress] = useState(0), [error, setError] = useState("");
  const [exportBusy,setExportBusy]=useState(()=>sharedImageReportOwner.busy);const reportOwner=useRef(sharedImageReportOwner),mounted=useRef(true),operations=useRef({busy:false,ocrBusy:false});operations.current={busy,ocrBusy};
  const onOcrBusy=useCallback((value:boolean)=>{operations.current.ocrBusy=value;setOcrBusy(value);},[]);
  const pendingViewBytes=useRef(0),workTail=useRef(Promise.resolve());
  const claimWork=()=>{const previous=workTail.current;let release!:()=>void;workTail.current=new Promise<void>(resolve=>{release=resolve;});return{previous,release};};
  const controller = useRef<AbortController | undefined>(undefined), generation = useRef(0), resultRef = useRef<ImageCompareResult | undefined>(undefined);
  useEffect(() => {mounted.current=true;const unsubscribe=reportOwner.current.subscribe(value=>{if(mounted.current)setExportBusy(value);});return () => {mounted.current=false;unsubscribe();void reportOwner.current.drain();generation.current++; controller.current?.abort(); disposeImageResult(resultRef.current); disposeImageResult(previewRef.current); previewRef.current=undefined; resultRef.current = undefined; };}, []);
  const invalidate = () => { reportOwner.current.cancel();generation.current++; controller.current?.abort(); controller.current = undefined; disposeImageResult(previewRef.current); previewRef.current=undefined; setPreview(undefined); setCandidate(undefined); disposeImageResult(resultRef.current); resultRef.current = undefined; operations.current.busy=false;setBusy(false); setResult(undefined); setPasses([]); setFocusId(undefined); setError(""); };
  const run = async (override?:Readonly<ImageWorkingState>) => {
    const a=override?catalog.current.get(override.left):left,b=override?catalog.current.get(override.right):right;
    if (!a || !b || (!override&&busy) || ocrBusy || reportOwner.current.busy) return;
    const previousViewBytes = pendingViewBytes.current + (resultRef.current ? resultRef.current.width * resultRef.current.height * 16 : 0) + (previewRef.current ? previewRef.current.width * previewRef.current.height * 16 : 0) + ocrRetainedBytes;
    pendingViewBytes.current=0;invalidate(); const token = generation.current, abort = new AbortController(); controller.current = abort; operations.current.busy=true;setBusy(true); setProgress(0);
    const lease=claimWork();
    try { await lease.previous;abort.signal.throwIfAborted();const compared = await compareImages(a, b, override?.options??options, override?.transform ?? transform, abort.signal, setProgress, previousViewBytes + alignBytes.current, override ? override.matrix : autoMatrix); if (token === generation.current && !abort.signal.aborted) { resultRef.current = compared; setResult(compared); setProgress(100); } else disposeImageResult(compared); }
    catch (caught) { if (token === generation.current) setError(failureKey(caught, "failed")); }
    finally {lease.release(); if (token === generation.current) { operations.current.busy=false;setBusy(false); controller.current = undefined; } }
  };
  const restore=(state:Readonly<ImageWorkingState>)=>{pendingViewBytes.current=Math.max(pendingViewBytes.current,(resultRef.current?resultRef.current.width*resultRef.current.height*16:0)+(previewRef.current?previewRef.current.width*previewRef.current.height*16:0));invalidate();setLeft(catalog.current.get(state.left));setRight(catalog.current.get(state.right));setOptions({...state.options});setTransform({...state.transform});setAutoMatrix(state.matrix?.slice() as Matrix3|undefined);setFeatureRois(state.featureRois?structuredClone(state.featureRois):undefined);setRegionOptions({...state.regionOptions??DEFAULT_REGION_OPTIONS});setAlignmentMode(state.alignmentMode??"affine");setRevertState(undefined);refreshHistory(v=>v+1);};
  const transact=(patch:Partial<ImageWorkingState>,gesture?:string)=>{handoffGeneration.current++;const state=history.current.commit({...history.current.current,...patch},gesture);restore(state);return state;};
  const selectFile=(side:'left'|'right',file?:File)=>{if(!file)return;handoffGeneration.current++;const id=catalog.current.add(file),state=history.current.reset({...history.current.current,[side]:id,transform:{...IDENTITY_TRANSFORM},matrix:undefined,featureRois:undefined});catalog.current.retain([state.left,state.right]);restore(state);};
  useEffect(()=>{
    const onPaste=(event:ClipboardEvent)=>{
      const focused=document.activeElement;
      if(focused?.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]'))return;
      if(busy||ocrBusy||exportBusy||alignLoading)return;
      const target=resolvePasteTarget({hasLeft:Boolean(left),hasRight:Boolean(right),activeTarget:pasteTarget});
      const file=extractClipboardImage(event.clipboardData,target,"compare");
      if(!file)return;
      event.preventDefault();
      selectFile(target,file);setPasteTarget(target);
      const missingOther=target==='left'?!right:!left;
      setPasteStatus(t(missingOther?(target==='left'?'pasteStatusNeedRight':'pasteStatusNeedLeft'):(target==='left'?'pasteStatusLeft':'pasteStatusRight')));
    };
    document.addEventListener('paste',onPaste);
    return ()=>document.removeEventListener('paste',onPaste);
  },[busy,ocrBusy,exportBusy,alignLoading,left,right,pasteTarget,selectFile,t]);
  const pasteFromNavigator=async(side:PasteSide)=>{
    if(busy||ocrBusy||exportBusy||alignLoading)return;
    const outcome=await readClipboardImageFromNavigator(side,"compare");
    if(!outcome.ok){setPasteStatus(t(outcome.reason==='unsupported'?'pasteUnsupported':outcome.reason==='denied'?'pasteDenied':'pasteEmpty'));return;}
    selectFile(side,outcome.file);setPasteTarget(side);
    setPasteStatus(t(side==='left'?'pasteStatusLeft':'pasteStatusRight'));
  };

  const handoffGeneration = useRef(0), pendingHandoff = useRef<number | undefined>(undefined);
  const handoff = useHandoffReceiver("image-compare", {
    kind: "inspection",
    invalidate: () => {
      if (pendingHandoff.current !== handoffGeneration.current) return;
      handoffGeneration.current++;
      const state = history.current.reset({ ...history.current.current, left: undefined, right: undefined });
      catalog.current.retain([]); restore(state);
    },
    receive: async (entry, context) => {
      const epoch = ++handoffGeneration.current; pendingHandoff.current = epoch;
      const current = () => !context.signal.aborted && epoch === handoffGeneration.current;
      const accepted: File[] = [];
      const validRoles = entry.files.length === 2 && entry.roles?.length === 2 && entry.roles.includes("before") && entry.roles.includes("after");
      if (!validRoles) return { status: "rejected", accepted, rejected: entry.files.map(file => ({ file, reasonCode: "roles" })) };
      let before: File | undefined, after: File | undefined;
      for (const [index, file] of entry.files.entries()) {
        if (!current()) break;
        if (!acceptsFile("image-compare", file)) continue;
        try {
          const preview = await loadAlignPreview(file, alignRetained.current + alignBytes.current);
          releaseAlignPreview(preview);
          if (!current()) break;
          if (entry.roles![index] === "before") before = file; else after = file;
          accepted.push(file);
        } catch { /* Header, memory and actual decode admission use the existing loader. */ }
      }
      if (!current()) return { status: "cancelled", accepted: [], rejected: [] };
      const state = history.current.reset({ ...history.current.current,
        left: before ? catalog.current.add(before) : undefined, right: after ? catalog.current.add(after) : undefined,
        transform: { ...IDENTITY_TRANSFORM }, matrix: undefined, featureRois: undefined });
      catalog.current.retain([state.left, state.right]); restore(state);
      if (accepted.length) setUnsavedWork("image-compare", { hasWork: true, kind: "files", scopePath: "/tools/image-compare" });
      return { status: accepted.length === 2 ? "accepted" : accepted.length ? "partial" : "rejected", accepted,
        rejected: entry.files.filter(file => !accepted.includes(file)).map(file => ({ file, reasonCode: "inspection" })) };
    },
  });

  useUnsavedWorkGuard("image-compare", Boolean(left || right), { kind: "files", scopePath: "/tools/image-compare" });
  const changeOption=<K extends keyof typeof options>(key:K,value:typeof options[K],gesture?:string)=>transact({options:{...history.current.current.options,[key]:value}},gesture);
  const moveHistory=(direction:'undo'|'redo')=>{if(reportOwner.current.busy||ocrBusy||alignLoading)return;const state=history.current[direction]();restore(state);void run(state);};
  const suggest = async () => {
    if(!left||!right||!result||busy||ocrBusy||reportOwner.current.busy)return;
    const previousPreviewBytes=previewRef.current?previewRef.current.width*previewRef.current.height*16:0;
    disposeImageResult(previewRef.current);previewRef.current=undefined;setPreview(undefined);setCandidate(undefined);
    const token=generation.current,abort=new AbortController();controller.current=abort;operations.current.busy=true;setBusy(true);setError('');setProgress(0);
    const retained=result.width*result.height*44+passes.length*8*1024*1024+previousPreviewBytes+ocrRetainedBytes;
    const lease=claimWork();
    try{await lease.previous;abort.signal.throwIfAborted();const proposed=await proposeAlignment(left,right,alignmentMode,String(token),retained+alignBytes.current,abort.signal,setProgress,featureRois);
      if(token!==generation.current||abort.signal.aborted)return;
      const next=await compareImages(left,right,options,IDENTITY_TRANSFORM,abort.signal,setProgress,retained+alignBytes.current,proposed.matrix);
      if(token!==generation.current||abort.signal.aborted){disposeImageResult(next);return;}
      previewRef.current=next;setPreview(next);setCandidate(proposed);setProgress(100);
    }catch(caught){if(token===generation.current)setError(failureKey(caught,'alignment.failed'));}
    finally{lease.release();if(token===generation.current){operations.current.busy=false;setBusy(false);controller.current=undefined;}}
  };
  const rejectCandidate=()=>{disposeImageResult(previewRef.current);previewRef.current=undefined;setPreview(undefined);setCandidate(undefined);};
  const applyCandidate=()=>{
    if(!candidate||!previewRef.current||busy||reportOwner.current.busy||candidate.sourceRevision!==String(generation.current))return;
    const next=previewRef.current;previewRef.current=undefined;setRevertState({transform:{...transform},matrix:autoMatrix?.slice() as Matrix3|undefined});
    history.current.commit({...history.current.current,transform:{...IDENTITY_TRANSFORM},matrix:candidate.matrix});refreshHistory(v=>v+1);generation.current++;disposeImageResult(resultRef.current);resultRef.current=next;setResult(next);setAutoMatrix(candidate.matrix);setTransform({...IDENTITY_TRANSFORM});setPasses([]);setFocusId(undefined);setPreview(undefined);setCandidate(undefined);
  };
  const scan = async () => {
    if (!result || busy || ocrBusy || reportOwner.current.busy || preview || passes.length >= MAX_REGION_PASSES) return; const token = generation.current, abort = new AbortController(); controller.current = abort; operations.current.busy=true;setBusy(true); setProgress(0); setError("");
    const lease=claimWork();
    try { await lease.previous;abort.signal.throwIfAborted();const pass = await scanRegions(result, regionOptions, abort.signal, setProgress, ocrRetainedBytes + alignBytes.current); if (token === generation.current && !abort.signal.aborted) { setProgress(100); setPasses((current) => [...current, pass]); setActivePass(pass.id); setFocusId(undefined); } }
    catch (caught) { if (token === generation.current) setError(failureKey(caught, "scanFailed")); }
    finally {lease.release(); if (token === generation.current) { operations.current.busy=false;setBusy(false); controller.current = undefined; } }
  };
  // Horizontal and vertical scale are separate fields: editing one keeps the other axis.
  const alignGeneration=useRef(0),alignActive=useRef(0),alignKept=useRef<AlignPreviews|undefined>(undefined),alignRetained=useRef(0);
  alignRetained.current=(result?result.width*result.height*44:0)+(preview?preview.width*preview.height*44:0)+passes.length*8*1024*1024+ocrRetainedBytes;
  useEffect(()=>{
    if(!alignOpen||!left||!right)return;
    const token=++alignGeneration.current,lease=claimWork(),partial:AlignPreview[]=[];
    alignActive.current++;setAlignLoading(true);setAlignError(undefined);
    void (async()=>{
      try{
        await lease.previous;if(token!==alignGeneration.current)return;
        const first=await loadAlignPreview(left,alignRetained.current);partial.push(first);if(token!==alignGeneration.current)return;
        reportAlignBytes(first.bytes);
        const second=await loadAlignPreview(right,alignRetained.current+first.bytes);partial.push(second);if(token!==alignGeneration.current)return;
        alignKept.current={left:first,right:second};partial.length=0;setAlignPreviews(alignKept.current);reportAlignBytes(first.bytes+second.bytes);
      }catch(error){if(token===alignGeneration.current){setAlignError(alignPreviewErrorKey(error));reportAlignBytes(0);}}
      finally{for(const item of partial)releaseAlignPreview(item);lease.release();if(--alignActive.current===0&&mounted.current)setAlignLoading(false);}
    })();
    return()=>{alignGeneration.current++;const kept=alignKept.current;alignKept.current=undefined;releaseAlignPreview(kept?.left);releaseAlignPreview(kept?.right);setAlignPreviews(undefined);reportAlignBytes(0);};
  },[alignOpen,left,right]);
  const applyRegionOptions=(next:RegionOptions,gesture:string)=>{history.current.commit({...history.current.current,regionOptions:next},gesture);history.current.endGesture();refreshHistory(v=>v+1);setRegionOptions(next);};
  // A saved default preset (Diffchecker's) applies once per new file pair (only a new result triggers it); without one the values stay as they are.
  const defaultPair=useRef<{left?:File;right?:File}>({});
  useEffect(()=>{if(!result||(defaultPair.current.left===left&&defaultPair.current.right===right))return;defaultPair.current={left,right};const presets=readCustomPresets(),next=defaultPresetOptions(readDefaultPreset(presets),presets,result.quality.originalWidth,result.quality.originalHeight);if(next&&!sameRegionOptions(next,history.current.current.regionOptions??regionOptions))applyRegionOptions(next,'region-preset-default');
  },[result]);
  const updateTransform = <K extends keyof Transform>(key: K, value: Transform[K],gesture?:string) => {const current=history.current.current.transform;transact({matrix:undefined,transform:tidyTransform({...current,...(key==='scale'?{scaleY:current.scaleY??current.scale}:{}),[key]:value})},gesture);};
  const selectedPass = passes.find((pass) => pass.id === activePass), regions = selectedPass?.regions ?? [], focus = regions.find((region) => region.id === focusId);
  const reportRevision=generation.current;
  return <UtilityPage toolId="image-compare">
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
    {Boolean(left || right) && <UtilityNotice kind="info" className="mb-3 flex-col items-start gap-2" data-handoff-order>
      <p>{ht("u5CompareHandoff.order")}</p>
      <p className="max-w-full break-all">{ht("u5CompareHandoff.before")}: {left?.name ?? "—"} · {ht("u5CompareHandoff.after")}: {right?.name ?? "—"}</p>
    </UtilityNotice>}
    <PageHeader intro={<ToolIntro toolId="image-compare" guideSlug="imageCompare" />} eyebrow={t("eyebrow")} title={t("title")} description={t("description")} />
    <UtilitySectionCard title={t("files")} description={t("filesDescription")} step={1}>
      <div className="mb-3 flex flex-wrap items-center gap-2"><span className="text-xs text-muted-foreground">{t("pasteHint")}</span><span role="group" aria-label={t("pasteTargetLabel")} className="flex items-center gap-2">{(["left", "right"] as const).map((side) => <Button key={side} type="button" variant={pasteTarget === side ? "secondary" : "outline"} className="min-h-10 whitespace-normal focus-visible:ring-2 focus-visible:ring-ring" aria-pressed={pasteTarget === side} onClick={() => setPasteTarget(side)}>{t(side === "left" ? "pasteTargetLeft" : "pasteTargetRight")}</Button>)}</span></div>
      <p role="status" aria-live="polite" data-testid="image-compare-paste-status" className="mb-3 min-h-5 text-sm text-muted-foreground">{pasteStatus}</p>
      <div className="grid grid-cols-2 gap-4 max-[720px]:grid-cols-1">{(["left", "right"] as const).map((side) => <div key={side} onFocusCapture={() => setPasteTarget(side)} onClickCapture={() => setPasteTarget(side)} className="flex min-w-0 flex-col">
        <div className="mb-2 flex items-center justify-end gap-2"><Button type="button" variant="outline" className="min-h-10 focus-visible:ring-2 focus-visible:ring-ring" data-testid={`image-compare-paste-${side}`} disabled={busy||ocrBusy||exportBusy||alignLoading} onClick={() => void pasteFromNavigator(side)}>{t("pasteButton")}</Button></div>
        <FileDropZone label={t(side)} hint={t("formats")} accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp" files={(side === "left" ? left : right) ? [side === "left" ? left! : right!] : []} onFiles={(files) => selectFile(side,files[0])} disabled={busy||ocrBusy||exportBusy||alignLoading} />
      </div>)}</div>
    </UtilitySectionCard>
    <div className="my-3 flex flex-wrap gap-2" data-testid="image-history"><Button variant="secondary" data-testid="image-undo" disabled={!history.current.canUndo||ocrBusy||exportBusy||alignLoading} onClick={()=>moveHistory('undo')}>{ko?'실행 취소':'Undo'}</Button><Button variant="secondary" data-testid="image-redo" disabled={!history.current.canRedo||ocrBusy||exportBusy||alignLoading} onClick={()=>moveHistory('redo')}>{ko?'다시 실행':'Redo'}</Button><Button variant="secondary" data-testid="image-swap" disabled={!left||!right||busy||ocrBusy||exportBusy||alignLoading} onClick={()=>transact({left:history.current.current.right,right:history.current.current.left,transform:{...IDENTITY_TRANSFORM},matrix:undefined,featureRois:undefined})}>{ko?'원본·비교 바꾸기':'Swap images'}</Button><Button variant="secondary" data-testid="image-settings-reset" disabled={ocrBusy||exportBusy} onClick={()=>transact({options:{...DEFAULT_PIXEL_OPTIONS},transform:{...IDENTITY_TRANSFORM},matrix:undefined,featureRois:undefined,regionOptions:{...DEFAULT_REGION_OPTIONS},alignmentMode:"affine"})}>{ko?'설정 초기화':'Reset settings'}</Button><p className="text-xs text-muted-foreground">{ko?'최근 20단계까지 되돌립니다. 파일을 새로 선택하면 기록을 새로 시작합니다.':'Undo up to 20 recent steps. Choosing a new file starts a new history.'}</p></div>
    <UtilitySectionCard title={t("settings")} description={t("settingsDescription")} step={2}><div className="grid grid-cols-3 gap-3 max-[620px]:grid-cols-1">
      <UtilityField><span>{t("threshold")}</span><UtilityInput type="number" min={0} max={1} step={0.01} value={options.threshold} onBlur={()=>history.current.endGesture()} onChange={(event) => changeOption("threshold",Number(event.target.value),"threshold")} /></UtilityField>
      <UtilityField><span>{t("alphaThreshold")}</span><UtilityInput type="number" min={0} max={255} disabled={options.background !== "transparent"} value={options.alphaThreshold} onBlur={()=>history.current.endGesture()} onChange={(event) => changeOption("alphaThreshold",Number(event.target.value),"alphaThreshold")} /></UtilityField>
      <UtilityField><span>{t("background")}</span><UtilitySelect value={options.background} onChange={(event) => changeOption("background",event.target.value as typeof options.background)}>{["transparent", "white", "black"].map((value) => <option key={value} value={value}>{t(`backgrounds.${value}`)}</option>)}</UtilitySelect></UtilityField>
    </div>{options.background!=='transparent'&&<p data-testid="image-alpha-inactive" className="text-xs text-muted-foreground">{ko?'흰색·검은색 배경에서는 알파 임계값을 사용하지 않습니다. 투명 배경으로 바꾸면 저장된 값이 다시 적용됩니다.':'Alpha threshold is inactive on white or black backgrounds. Its saved value applies again with a transparent background.'}</p>}<ToggleRow label={t("includeAA")} checked={options.includeAA} onChange={(includeAA) => changeOption("includeAA",includeAA)} />
    <fieldset className="mt-3 rounded-xl border border-border p-3"><legend>{t("transform")}</legend><p className="text-xs text-muted-foreground">{t("transformDescription")}</p><div className="grid grid-cols-5 gap-3 max-[820px]:grid-cols-3 max-[620px]:grid-cols-2">{(["x", "y", "degrees", "scale", "scaleY"] as const).map((key) => <UtilityField key={key}><span>{t(`transforms.${key}`)}</span><UtilityInput data-image-transform={key} type="number" step={key === "scale" || key === "scaleY" ? 0.05 : 1} value={key === "scaleY" ? transform.scaleY ?? transform.scale : transform[key]} onBlur={()=>history.current.endGesture()} onChange={(event) => updateTransform(key, Number(event.target.value),`transform-${key}`)} /></UtilityField>)}</div>{(["flipX", "flipY"] as const).map((key) => <ToggleRow key={key} label={t(`transforms.${key}`)} checked={transform[key]} onChange={(checked) => updateTransform(key, checked)} />)}<Button data-testid="image-transform-reset" variant="secondary" type="button" onClick={() => transact({matrix:undefined,transform:{...IDENTITY_TRANSFORM}})}>{t("reset")}</Button>
      {left&&right&&<Button type="button" variant="outline" className="mt-3 ml-2" aria-expanded={alignOpen} data-testid="image-manual-open" disabled={!alignOpen&&(busy||ocrBusy||exportBusy)} onClick={()=>setAlignOpen(value=>!value)}>{t(alignOpen?"manual.close":"manual.open")}</Button>}
      {left&&right&&alignOpen&&<ManualAlignEditor previews={alignPreviews} loading={alignLoading} error={alignError} transform={transform} t={t} disabled={busy||ocrBusy||exportBusy||alignLoading} onApply={next=>{const state=transact({matrix:undefined,transform:tidyTransform(next)});void run(state);}}/>}</fieldset>
    <fieldset className="mt-3 rounded-xl border border-border p-3" data-testid="image-alignment"><legend>{t('alignment.title')}</legend><p className="text-xs text-muted-foreground">{t('alignment.description')}</p><UtilitySelect aria-label={t('alignment.mode')} value={alignmentMode} disabled={busy||ocrBusy||exportBusy||alignLoading} onChange={event=>{const mode=event.target.value as AlignmentCandidate['mode'];history.current.commit({...history.current.current,alignmentMode:mode});refreshHistory(v=>v+1);rejectCandidate();setAlignmentMode(mode);}}><option value="affine">{t('alignment.affine')}</option><option value="homography">{t('alignment.homography')}</option></UtilitySelect><>{result&&<AlignmentRoiEditor result={result} rois={featureRois} disabled={busy||ocrBusy||exportBusy||alignLoading} t={t} onChange={value=>{history.current.commit({...history.current.current,featureRois:value});refreshHistory(v=>v+1);reportOwner.current.cancel();generation.current++;controller.current?.abort();rejectCandidate();setFeatureRois(value);setError('');}}/>}</><Button className="mt-2" disabled={!result||busy||ocrBusy||exportBusy||alignLoading} data-testid="image-alignment-propose" onClick={()=>void suggest()}>{t('alignment.propose')}</Button>{autoMatrix&&<p>{t('alignment.applied')}</p>}{revertState&&<Button variant="secondary" disabled={busy||ocrBusy||exportBusy||alignLoading} data-testid="image-alignment-revert" onClick={()=>{const previous=revertState;const state=transact({matrix:previous.matrix,transform:previous.transform});void run(state);}}>{t('alignment.revert')}</Button>}
    {candidate&&preview&&<section className="mt-3" data-testid="image-alignment-preview" data-source-revision={candidate.sourceRevision}><p>{t('alignment.metrics',{matches:candidate.matches,training:candidate.trainingMatches,inliers:candidate.inliers,error:candidate.holdoutMedianError.toFixed(2),holdout:candidate.holdoutCount})}</p><p data-testid="image-alignment-roi-snapshot">{t(candidate.coverageReference==='feature-roi'?'alignment.roi.used':'alignment.roi.fullFrame')} {candidate.featureRois&&(['left','right'] as const).map(side=>`${t(side)}: (${candidate.featureRois![side].x},${candidate.featureRois![side].y}) ${candidate.featureRois![side].width}×${candidate.featureRois![side].height}`).join(' · ')}</p><p className="text-xs">{t('alignment.warning')}</p><p data-testid="image-preview-quality">{t('working.preview',{baseline:result?`${result.width}×${result.height}`:t('working.notCompared'),preview:`${preview.width}×${preview.height}`})}</p><ImageViews key={preview.runId} result={preview} t={t} regions={[]} boxes={false} darken={false} initialView="fade"/><div className="flex flex-wrap gap-2"><Button disabled={busy||ocrBusy||exportBusy||alignLoading} data-testid="image-alignment-apply" onClick={applyCandidate}>{t('alignment.apply')}</Button><Button variant="secondary" disabled={busy||ocrBusy||exportBusy||alignLoading} data-testid="image-alignment-reject" onClick={rejectCandidate}>{t('alignment.reject')}</Button></div></section>}</fieldset>
    <div className="mt-3 flex gap-2"><Button disabled={!left || !right || busy||ocrBusy||exportBusy||alignLoading} onClick={() => void run()} data-testid="image-compare-run">{t("run")}</Button>{busy && <Button variant="secondary" onClick={() => controller.current?.abort()} data-testid="image-compare-cancel">{t("cancel")}</Button>}</div>{busy && <p role="status">{t("working")} {progress}%</p>}{error && <UtilityNotice data-testid="image-compare-error" kind="error" role="alert">{t(error)}</UtilityNotice>}</UtilitySectionCard>
    {result && <UtilitySectionCard title={t("results")} step={3}><div data-testid="image-result" data-run-id={result.runId} data-reserved-bytes={result.quality.resources.estimatedPeakBytes} data-budget-bytes={result.quality.resources.budgetBytes} data-changed-pixels={result.changedPixelCount} data-comparable-pixels={result.comparablePixelCount} data-added-boundary={result.addedBoundaryPixelCount} data-removed-boundary={result.removedBoundaryPixelCount}><p data-testid="image-applied-options" data-inactive={(result.optionMeaning??pixelOptionMeaning(result.options)).inactive.join(",")}>{(result.optionMeaning??pixelOptionMeaning(result.options)).inactive.length>0&&t("resultAlphaInactive")}</p><p data-testid="image-working-quality" data-scale={result.quality.scale} data-working-width={result.width} data-working-height={result.height}>{t("working.quality",{scale:(result.quality.scale*100).toFixed(2),width:result.width,height:result.height,originalWidth:result.quality.originalWidth,originalHeight:result.quality.originalHeight,passes:result.quality.resizePasses})}</p>{result.quality.scale<1&&<p>{t("working.caution")}</p>}<p>{t("counts", { changed: result.changedPixelCount, comparable: result.comparablePixelCount, ratio: (result.differenceRatio * 100).toFixed(3) })}</p><p className="text-sm text-muted-foreground">{t("boundaries", { added: result.addedBoundaryPixelCount, removed: result.removedBoundaryPixelCount })}</p><ImageViews featureRois={featureRois} retainedRegionPasses={passes.length} retainedCallerBytes={alignPreviewBytes} ocrEnabled={!busy&&!preview&&!exportBusy&&!alignLoading} onOcrBusyChange={onOcrBusy} onOcrRetainedChange={setOcrRetainedBytes} result={result} t={t} regions={regions} focus={focus} boxes={boxes} darken={darken} />
    <fieldset className="mt-4 rounded-xl border border-border p-3"><legend>{t("regions.title")}</legend><p className="text-sm text-muted-foreground">{t("regions.description")}</p><p className="text-xs">{t("working.regionUnits")}</p>{result&&<RegionPresetBar width={result.quality.originalWidth} height={result.quality.originalHeight} options={regionOptions} disabled={busy||ocrBusy||exportBusy||alignLoading} t={t} onApply={applyRegionOptions}/>}<div className="grid grid-cols-4 gap-3 max-[620px]:grid-cols-2">{(["diffThreshold", "groupingRadius", "minArea", "maxAreaFraction"] as const).map((key) => <UtilityField key={key}><span>{t(`regions.${key}`)}</span><UtilityInput data-region-option={key} type="number" step={key === "maxAreaFraction" ? 0.01 : 1} min={key === "maxAreaFraction" ? 0.001 : 0} max={key === "diffThreshold" ? 255 : key === "groupingRadius" ? 32 : key === "maxAreaFraction" ? 1 : undefined} value={regionOptions[key]} onBlur={()=>history.current.endGesture()} onChange={(event) => {const next={...regionOptions,[key]:Number(event.target.value)};history.current.commit({...history.current.current,regionOptions:next},`region-${key}`);refreshHistory(v=>v+1);setRegionOptions(next);}} /></UtilityField>)}</div><Button className="mt-3" disabled={busy || ocrBusy || exportBusy || alignLoading || !!preview || passes.length >= MAX_REGION_PASSES} onClick={() => void scan()} data-testid="image-region-scan">{t("regions.add")}</Button><p className="mt-1 text-xs text-muted-foreground">{t("regions.passLimit", { count: MAX_REGION_PASSES })}</p>
    <div className="my-3 flex flex-wrap gap-2">{passes.map((pass, index) => <span key={pass.id}><Button data-region-pass={pass.id} type="button" variant="outline" className="rounded-xl" aria-pressed={activePass === pass.id} onClick={() => { setActivePass(pass.id); setFocusId(undefined); }}>{t("regions.pass", { number: index + 1, count: pass.regions.length })}</Button><Button data-region-delete={pass.id} type="button" variant="ghost" className="p-2" aria-label={t("regions.delete")} onClick={() => { setPasses((current) => current.filter((item) => item.id !== pass.id)); if (activePass === pass.id) { setActivePass(""); setFocusId(undefined); } }}>×</Button></span>)}</div>
    <ToggleRow label={t("regions.boxes")} checked={boxes} onChange={setBoxes} /><ToggleRow label={t("regions.darken")} checked={darken} onChange={setDarken} /><Button variant="secondary" onClick={() => setFocusId(undefined)}>{t("regions.clearFocus")}</Button>
    {selectedPass && <p className="my-2 text-sm">{t("regions.scanCount", { count: selectedPass.rawChangedPixelCount })} · {t("regions.applied", selectedPass.options as unknown as Record<string, unknown>)}</p>}<p data-testid="image-effective-region-options">{selectedPass&&t("working.effective",{radius:selectedPass.options.groupingRadius,area:selectedPass.options.minArea,scale:(100*(selectedPass.workingScale??1)).toFixed(2)})}</p><ol className="max-h-80 overflow-auto">{regions.map((region, index) => { const b = region.bounds, leftSource = region.sourcePolygons?.left[0] ?? applyMatrix(inverseMatrix(result.geometry.leftMatrix), b.x, b.y), rightSource = region.sourcePolygons?.right[0] ?? applyMatrix(inverseMatrix(result.geometry.rightMatrix), b.x, b.y); return <li key={region.id} className="my-2 rounded border border-border p-2"><Button type="button" variant="ghost" className="h-auto w-full flex-col items-start whitespace-normal text-left" onClick={() => setFocusId(region.id)}>{t("regions.region", { number: index + 1, area: region.bboxArea, count: region.changedPixelCount })} · ({b.x},{b.y}) {b.width}×{b.height} · {t(region.satisfiedMaxArea ? "regions.satisfied" : "regions.oversize")}<span className="block text-xs">{t("left")}: ({leftSource.x.toFixed(1)}, {leftSource.y.toFixed(1)}) · {t("right")}: ({rightSource.x.toFixed(1)}, {rightSource.y.toFixed(1)})</span></Button>{region.sourcePolygons && <details><summary>{t("regions.sourceCorners")}</summary>{(["left", "right"] as const).map((side) => <p className="text-xs" key={side}>{t(side)}: {region.sourcePolygons![side].map((point) => `(${point.x.toFixed(1)}, ${point.y.toFixed(1)})`).join(" · ")}</p>)}</details>}</li>; })}</ol></fieldset></div></UtilitySectionCard>}
    {result&&!busy&&!ocrBusy&&!alignLoading&&!preview&&<ImageReportPanel result={result} regions={passes.flatMap(pass=>pass.regions)} revision={reportRevision} owner={reportOwner.current} language={i18n.resolvedLanguage?.startsWith("ko")?"ko":"en"} retainedBytes={passes.length*8*1024*1024+ocrRetainedBytes+alignPreviewBytes} isCurrent={()=>mounted.current&&generation.current===reportRevision&&resultRef.current===result&&!previewRef.current&&!operations.current.busy&&!operations.current.ocrBusy} onBusyChange={value=>{if(mounted.current)setExportBusy(value);}}/>}
    {result&&<PostActionRetentionBar toolId="image-compare" completedKey={result.runId} />}
    <ToolGuideWrapper slug="imageCompare" />
  </UtilityPage>;
}

function failureKey(error: unknown, fallback: string) {
  if (error instanceof DOMException && error.name === "AbortError") return "canceled";
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : error instanceof Error ? error.message : "";
  return code === "ALIGNMENT_ROI" ? "alignment.roi.invalid" : code === "WORKER_TIMEOUT" || code === "WORKER_DEADLINE" ? "timedOut" : code === "IMAGE_FILE_LIMIT" ? "fileLimit" : code === "IMAGE_MEMORY_LIMIT" || code === "REGION_MEMORY_LIMIT" ? "memoryLimit" : code === "IMAGE_SIZE_LIMIT" ? "dimensionLimit" : fallback;
}
