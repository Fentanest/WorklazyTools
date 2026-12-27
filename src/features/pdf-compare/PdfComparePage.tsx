import { ToolIntro } from "../../components/ToolIntro";
import { acceptsFile } from "../../app/fileAccepts";
import { useHandoffReceiver } from "../../app/useHandoffReceiver";
import { setUnsavedWork, useUnsavedWorkGuard } from "../../app/toolState";
import { useTranslation } from "react-i18next";
import { openComparisonPdf } from "./runtime";
import {MappingEditor} from "./MappingEditor";
import { createLocalId } from "../../lib/utils";
import { ArrowLeftRight, Download, FilePlus2, Play, Square } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { PostActionRetentionBar } from "../../components/PostActionRetentionBar";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { UtilityField, UtilityNotice, UtilityPage, UtilitySectionCard, UtilitySelect } from "../../components/UtilitySurface";
import { FileDropZone, PageHeader, SegmentedControl } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { useAppLanguage } from "../../i18n/routing";
import { PdfOcrPanel } from "./PdfOcrPanel";
import { pdfResultReservation } from "./ocrRaster";
import { PdfCompareSession } from "./session";
import { writeComparisonReports } from "./report";
import { ComparisonViewport, type PdfComparisonView } from "./ComparisonViewport";
import { PageCandidatesPanel, candidateCopy, type CandidateSnapshot } from "./PageCandidatesPanel";
import type { ComparisonResult, PageComparison, PageMapping, PdfCompareErrorCode, PixelThreshold, SelectedPreview } from "./types";

type DraftPair = { id: string; before: File | null; after: File | null; mapping?: PageMapping[] };
type ViewMode = PdfComparisonView;
type PdfCopy={ [K in keyof (typeof copy)["ko"]]:string } & { [K in keyof (typeof candidateCopy)["ko"]]:string };

const copy = {
  ko: { eyebrow:"PDF 비교", title:"PDF 파일 비교", description:"수정 전후 PDF를 쌍으로 놓고 페이지별 화면과 추출 텍스트 차이를 확인합니다.", files:"PDF 쌍 선택", filesDesc:"각 쌍의 수정 전·후 파일을 선택하세요. 파일은 브라우저 안에서만 처리됩니다.", before:"수정 전 PDF", after:"수정 후 PDF", hint:"PDF 파일 1개", add:"비교 쌍 추가", remove:"쌍 삭제", swap:"좌우 교체", settings:"비교 설정", threshold:"픽셀 민감도", mapping:"쪽 번호로 대응", run:"비교 시작", rerun:"다시 비교", cancel:"비교 취소", running:"페이지를 비교하고 있습니다.", results:"비교 결과", changedOnly:"변경 페이지만 보기", all:"모든 페이지", side:"좌우 보기", overlay:"차이 겹쳐 보기", fade:"서서히 겹치기", flicker:"번갈아 보기", fadeAmount:"수정 후 비율", flickerSpeed:"번갈아 보기 속도", faster:"빠르게", slower:"느리게", holdBefore:"수정 전 고정", holdAfter:"수정 후 고정", play:"번갈아 보기 시작", pause:"정지", reducedMotion:"동작 줄이기 설정으로 정지됨", opacity:"겹침 불투명도", report:"보고서 다운로드", select:"페이지 선택", page:"{{n}}번째 대응", added:"추가", deleted:"삭제", changed:"변경", sameVisual:"렌더 픽셀 차이 없음", sameText:"추출된 텍스트에서 차이 없음", noText:"비교할 텍스트 없음", unknown:"확인되지 않음", canceled:"취소됨", failed:"비교 실패", partial:"완료된 페이지를 포함한 부분 결과입니다.", limit:"추출 텍스트의 읽기 순서와 글자는 PDF 내부 정보에 따라 실제 화면과 다를 수 있습니다. 화면 비교와 텍스트 비교 결과를 각각 확인하세요.", renderLimit:"화면 비교는 같은 렌더 설정의 픽셀 차이이며 문서 내용의 동일성을 뜻하지 않습니다.", reduced:"큰 페이지를 낮은 해상도로 비교했습니다.", size:"페이지 크기 변경", dpi:"실제 {{dpi}} DPI · 배율 {{scale}}", manual:"수동 대응", none:"없음", apply:"대응 적용 후 재실행", needFiles:"각 쌍에 수정 전·후 PDF를 선택하세요.", password:"암호가 없는 PDF 사본을 선택하세요.", invalid:"PDF 파일을 읽을 수 없습니다. 파일이 손상되지 않았는지 확인하세요.", renderError:"페이지 화면을 비교하지 못했습니다.", mappingError:"페이지 대응을 확인하세요. 각 페이지는 한 번만 사용할 수 있습니다.", exportError:"보고서를 만들지 못했습니다. 다시 시도하세요.", exportTextLimit:"보고서 셀에 넣기에는 글이 너무 길거나 보존할 수 없는 글자가 있습니다. 글자를 바꾸거나 자르지 않았으며 비교 결과는 남아 있습니다. 필요한 페이지만 담은 PDF 사본으로 다시 비교하세요.", empty:"조건에 맞는 페이지가 없습니다." },
  en: { eyebrow:"PDF comparison", title:"Compare PDF files", description:"Place before and after PDFs in pairs, then inspect visual and extracted-text differences page by page.", files:"Choose PDF pairs", filesDesc:"Choose one before and one after file for each pair. Files stay in your browser.", before:"Before PDF", after:"After PDF", hint:"One PDF file", add:"Add comparison pair", remove:"Remove pair", swap:"Swap sides", settings:"Comparison settings", threshold:"Pixel sensitivity", mapping:"Match by page number", run:"Start comparison", rerun:"Compare again", cancel:"Cancel comparison", running:"Comparing pages.", results:"Comparison results", changedOnly:"Changed pages only", all:"All pages", side:"Side by side", overlay:"Difference overlay", fade:"Fade", flicker:"Flicker", fadeAmount:"After page share", flickerSpeed:"Flicker speed", faster:"Faster", slower:"Slower", holdBefore:"Hold before", holdAfter:"Hold after", play:"Start flicker", pause:"Pause", reducedMotion:"Stopped by the reduced motion setting", opacity:"Overlay opacity", report:"Download report", select:"Select page", page:"Pair {{n}}", added:"Added", deleted:"Deleted", changed:"Changed", sameVisual:"No rendered pixel difference", sameText:"No difference in extracted text", noText:"No text to compare", unknown:"Unknown", canceled:"Canceled", failed:"Comparison failed", partial:"This is a partial result containing completed pages.", limit:"Extracted text order and characters can differ from the visible PDF because they follow the PDF's internal data. Check visual and text results separately.", renderLimit:"Visual comparison reports pixel differences under the same render settings and does not establish document equivalence.", reduced:"A large page was compared at reduced resolution.", size:"Page size changed", dpi:"Actual {{dpi}} DPI · scale {{scale}}", manual:"Manual matching", none:"None", apply:"Apply mapping and compare again", needFiles:"Choose a before and after PDF for every pair.", password:"Choose an unlocked copy of the PDF.", invalid:"The PDF could not be read. Check that the file is not damaged.", renderError:"The page could not be rendered for comparison.", mappingError:"Check the page mapping. Each page can be used only once.", exportError:"The report could not be created. Try again.", exportTextLimit:"Some text is too long for a report cell or cannot be preserved in this export. Nothing was replaced or truncated; comparison results remain available. Compare PDF copies containing only the pages you need.", empty:"No pages match this filter." }
} as const;

export function PdfComparePage() {
  const ht = useTranslation("common").t;
  const language = useAppLanguage(); const c:PdfCopy = {...copy[language],...candidateCopy[language]};
  const sessionRef = useRef<PdfCompareSession | null>(null);
  useEffect(() => {
    const session = new PdfCompareSession();
    sessionRef.current = session;
    return () => {
      void session.dispose();
      if (sessionRef.current === session) sessionRef.current = null;
    };
  }, []);
  const [pairs,setPairs]=useState<DraftPair[]>(()=>[{id:createLocalId(),before:null,after:null}]);
  const [threshold,setThreshold]=useState<PixelThreshold>(16); const [result,setResult]=useState<ComparisonResult|null>(null);
  const [busy,setBusy]=useState(false); const [progress,setProgress]=useState(0); const [error,setError]=useState<string>();
  const [changedOnly,setChangedOnly]=useState(false); const [selected,setSelected]=useState<{pair:number;page:number}|null>(null);
  const [preview,setPreview]=useState<SelectedPreview|null>(null); const [previewStatus,setPreviewStatus]=useState<"idle"|"loading"|"error">("idle"); const [view,setView]=useState<ViewMode>("side"); const [opacity,setOpacity]=useState(.55);
  // Fade starts at 50% (Diffchecker's default); flicker speed 1 s; keys 1/2 hold the before/after page.
  const [fade,setFade]=useState(.5),[flickerSpeed,setFlickerSpeed]=useState(1),[held,setHeld]=useState<"before"|"after"|null>(null),[flickerPlaying,setFlickerPlaying]=useState(true);
  const [reducedMotion,setReducedMotion]=useState(()=>typeof matchMedia==="function"&&matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(()=>{if(typeof matchMedia!=="function")return;const media=matchMedia("(prefers-reduced-motion: reduce)"),change=()=>setReducedMotion(media.matches);media.addEventListener("change",change);return()=>media.removeEventListener("change",change);},[]);
  useEffect(()=>{if(view!=="flicker")return;const key=(event:KeyboardEvent)=>{const target=event.target as HTMLElement|null;if(event.repeat||event.altKey||event.ctrlKey||event.metaKey||target?.closest("input,textarea,select,[contenteditable=true]")||(event.key!=="1"&&event.key!=="2"))return;const side=event.key==="1"?"before":"after";setHeld(current=>current===side?null:side);event.preventDefault();};window.addEventListener("keydown",key);return()=>window.removeEventListener("keydown",key);},[view]);
  const [exportBusy,setExportBusy]=useState(false);
  const exportController=useRef<AbortController | null>(null);
  const generation=useRef(0),previewGeneration=useRef(0),suggestionGeneration=useRef(0);
  const [candidateBusy,setCandidateBusy]=useState<string|null>(null),[candidateProgress,setCandidateProgress]=useState(0);
  const exportUrls=useRef(new Map<string,ReturnType<typeof setTimeout>>());
  const cancelExport=()=>{
    exportController.current?.abort(); exportController.current=null;setExportBusy(false);
    for(const [url,timer] of exportUrls.current){clearTimeout(timer);URL.revokeObjectURL(url);}
    exportUrls.current.clear();
  };
  useEffect(()=>()=>{ generation.current++; cancelExport(); void sessionRef.current?.dispose(); },[]);
  const invalidate=()=>{ generation.current++;previewGeneration.current++;suggestionGeneration.current++;setCandidateBusy(null); cancelExport(); sessionRef.current?.invalidate(); setResult(null); setSelected(null); setPreview(null); setPreviewStatus("idle"); setError(undefined); setBusy(false); };

  const handoffGeneration = useRef(0), pendingHandoff = useRef<number | undefined>(undefined);
  const handoff = useHandoffReceiver("pdf-compare", {
    kind: "inspection",
    invalidate: () => {
      if (pendingHandoff.current !== handoffGeneration.current) return;
      handoffGeneration.current++;
      invalidate(); setPairs([{ id: createLocalId(), before: null, after: null }]);
    },
    receive: async (entry, context) => {
      const epoch = ++handoffGeneration.current; pendingHandoff.current = epoch;
      const current = () => !context.signal.aborted && epoch === handoffGeneration.current;
      const accepted: File[] = [];
      const validRoles = entry.files.length === 2 && entry.roles?.length === 2 && entry.roles.includes("before") && entry.roles.includes("after");
      if (!validRoles) return { status: "rejected", accepted, rejected: entry.files.map(file => ({ file, reasonCode: "roles" })) };
      const pair: DraftPair = { id: createLocalId(), before: null, after: null };
      for (const [index, file] of entry.files.entries()) {
        if (!current()) break;
        if (!acceptsFile("pdf-compare", file)) continue;
        try {
          const owner = await openComparisonPdf(file, context.signal);
          try { if (owner.document.numPages < 1) continue; } finally { await owner.close(); }
          if (!current()) break;
          pair[entry.roles![index] === "before" ? "before" : "after"] = file; accepted.push(file);
        } catch { /* Parser failure is a rejected original, not a comparison. */ }
      }
      if (!current()) return { status: "cancelled", accepted: [], rejected: [] };
      invalidate(); setPairs([pair]);
      if (accepted.length) setUnsavedWork("pdf-compare", { hasWork: true, kind: "files", scopePath: "/tools/pdf-compare" });
      return { status: accepted.length === 2 ? "accepted" : accepted.length ? "partial" : "rejected", accepted,
        rejected: entry.files.filter(file => !accepted.includes(file)).map(file => ({ file, reasonCode: "inspection" })) };
    },
  });

  useUnsavedWorkGuard("pdf-compare", pairs.some(pair => pair.before || pair.after), { kind: "files", scopePath: "/tools/pdf-compare" });
  const updatePair=(index:number,patch:Partial<DraftPair>)=>{ handoffGeneration.current++; invalidate(); setPairs(current=>current.map((pair,i)=>i===index?{...pair,...patch}:pair)); };
  const addPair=()=>{ handoffGeneration.current++; invalidate(); setPairs(current=>[...current,{id:createLocalId(),before:null,after:null}]); };
  const inputs=useMemo(()=>pairs.flatMap(pair=>pair.before&&pair.after?[{id:pair.id,before:pair.before,after:pair.after,mapping:pair.mapping}]:[]),[pairs]);
  const run=async()=>{
    if(inputs.length!==pairs.length){setError(c.needFiles);return;}
    invalidate(); const current=generation.current; setBusy(true);setProgress(1);
    try {
      const next=await sessionRef.current!.run(inputs,threshold,p=>{
        if(current===generation.current)setProgress(Math.max(1,Math.round(((p.pairIndex+(p.totalPages?p.completedPages/p.totalPages:0))/p.pairCount)*100)));
      });
      if(next&&current===generation.current){setResult(next);setProgress(100);}
    } catch(e){ if(current===generation.current&&!(e instanceof DOMException&&e.name==="AbortError"))setError(c.invalid); }
    finally {if(current===generation.current)setBusy(false);}
  };
  const cancel=()=>sessionRef.current?.cancel();
  const choose=async(pairIndex:number,pageIndex:number)=>{
    const token=++previewGeneration.current,epoch=generation.current;setSelected({pair:pairIndex,page:pageIndex});setPreview(null);setPreviewStatus("loading");const page=result?.pairs[pairIndex]?.pages[pageIndex];if(!page)return;
    try{const next=await sessionRef.current!.select(inputs[pairIndex],page.mapping,threshold);if(token===previewGeneration.current&&epoch===generation.current){setPreview(next);setPreviewStatus("idle");}}
    catch(e){if(token===previewGeneration.current&&epoch===generation.current&&!(e instanceof DOMException&&e.name==="AbortError"))setPreviewStatus("error");}
  };
  const suggest=async(pair:DraftPair):Promise<CandidateSnapshot|null>=>{
    if(!pair.before||!pair.after)return null;const current=generation.current,token=++suggestionGeneration.current;
    previewGeneration.current++;setSelected(null);setPreview(null);setPreviewStatus("idle");setError(undefined);setCandidateBusy(pair.id);setCandidateProgress(0);
    const valid=()=>current===generation.current&&token===suggestionGeneration.current;
    try{const next=await sessionRef.current!.suggest({id:pair.id,before:pair.before,after:pair.after},(done,total)=>{if(valid())setCandidateProgress(Math.round(done/Math.max(1,total)*100));});return next&&valid()?{result:next,revision:current,before:pair.before,after:pair.after}:null;}
    catch(e){if(valid()&&!(e instanceof DOMException&&e.name==="AbortError"))setError(e instanceof Error&&e.message==="PAGE_CANDIDATE_LIMIT"?c.suggestLimit:c.suggestFailed);return null;}
    finally{if(valid())setCandidateBusy(null);}
  };
  const download=async()=>{
    if(!result||busy||sessionRef.current?.result!==result)return;
    cancelExport();setExportBusy(true); const controller=new AbortController();exportController.current=controller;const current=generation.current;
    const isCurrent=()=>!controller.signal.aborted&&exportController.current===controller&&current===generation.current;
    try{
      const out=await sessionRef.current!.runAuxiliary(signal=>writeComparisonReports(result.pairs,language,signal),controller.signal);
      if(!isCurrent())return;
      const url=URL.createObjectURL(out.blob);
      const timer=setTimeout(()=>{URL.revokeObjectURL(url);exportUrls.current.delete(url);},15000);exportUrls.current.set(url,timer);
      const a=document.createElement("a");a.href=url;a.download=out.fileName;a.click();
    }catch(e){if(isCurrent()&&!(e instanceof DOMException&&e.name==="AbortError"))setError(e instanceof Error&&e.message==="COMPARISON_XLSX_TEXT_UNSUPPORTED"?c.exportTextLimit:c.exportError);}
    finally{if(exportController.current===controller){exportController.current=null;setExportBusy(false);}}
  };
  const resultBytes=useMemo(()=>result?pdfResultReservation(result):0,[result]);
  const encodedBytes=pairs.reduce((sum,pair)=>sum+(pair.before?.size??0)+(pair.after?.size??0),0);
  const selectedPage=selected?result?.pairs[selected.pair]?.pages[selected.page]:undefined;
  return <UtilityPage toolId="pdf-compare">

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
    {pairs.some(pair => pair.before || pair.after) && <UtilityNotice kind="info" className="mb-3 flex-col items-start gap-2" data-handoff-order>
      <p>{ht("u5CompareHandoff.order")}</p>
      <ul className="max-w-full break-all">{pairs.map(pair => <li key={pair.id}>{ht("u5CompareHandoff.before")}: {pair.before?.name ?? "—"} · {ht("u5CompareHandoff.after")}: {pair.after?.name ?? "—"}</li>)}</ul>
    </UtilityNotice>}
    <PageHeader intro={<ToolIntro toolId="pdf-compare" guideSlug="pdfCompare" />} eyebrow={c.eyebrow} title={c.title} description={c.description}/>
    <UtilityNotice className="mb-4" kind="warning">{c.limit}</UtilityNotice>
    <UtilitySectionCard title={c.files} description={c.filesDesc} step={1}>
      <div className="space-y-4">{pairs.map((pair,index)=><div className="rounded-3xl border border-border p-4" key={pair.id} data-testid="pdf-pair">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><strong>{c.page.replace("{{n}}",String(index+1))}</strong><div className="flex gap-2"><Button type="button" variant="outline" className="min-h-11" onClick={()=>updatePair(index,{before:pair.after,after:pair.before,mapping:undefined})}><ArrowLeftRight size={16}/>{c.swap}</Button>{pairs.length>1?<Button type="button" variant="ghost" className="min-h-11" onClick={()=>{handoffGeneration.current++;invalidate();setPairs(current=>current.filter((_,i)=>i!==index));}}>{c.remove}</Button>:null}</div></div>
        <div className="grid gap-4 min-[1000px]:grid-cols-2"><FileDropZone label={c.before} hint={c.hint} accept="application/pdf,.pdf" files={pair.before?[pair.before]:[]} onFiles={files=>updatePair(index,{before:files[0]??null,mapping:undefined})} accent="violet" disabled={busy}/><FileDropZone label={c.after} hint={c.hint} accept="application/pdf,.pdf" files={pair.after?[pair.after]:[]} onFiles={files=>updatePair(index,{after:files[0]??null,mapping:undefined})} accent="violet" disabled={busy}/></div>
        <PageCandidatesPanel before={pair.before} after={pair.after} language={language} revision={generation.current} busy={candidateBusy===pair.id} disabled={busy||!!(candidateBusy&&candidateBusy!==pair.id)} progress={candidateProgress} hasMapping={!!pair.mapping} onFind={()=>suggest(pair)} onCancel={()=>sessionRef.current?.cancel()} onReset={()=>updatePair(index,{mapping:undefined})} onApply={(snapshot,rows)=>{if(snapshot.revision!==generation.current||snapshot.before!==pair.before||snapshot.after!==pair.after)return false;updatePair(index,{mapping:rows.map(row=>({...row}))});return true;}}/>
      </div>)}</div>
      <Button type="button" variant="outline" className="mt-4 min-h-11" disabled={busy} onClick={addPair}><FilePlus2 size={17}/>{c.add}</Button>
    </UtilitySectionCard>
    <UtilitySectionCard title={c.settings} step={2}><div className="grid gap-4 min-[621px]:grid-cols-2"><UtilityField>{c.threshold}<UtilitySelect value={threshold} disabled={busy} onChange={e=>{invalidate();setThreshold(Number(e.target.value) as PixelThreshold)}}><option value="0">0</option><option value="16">16</option><option value="32">32</option></UtilitySelect></UtilityField><UtilityField>{c.mapping}<div className="flex h-10 items-center rounded-xl border border-input px-3 text-sm">{c.mapping}</div></UtilityField></div><div className="mt-5 flex gap-3">{busy?<Button className="min-h-12 flex-1" variant="destructive" onClick={cancel}><Square size={17}/>{c.cancel}</Button>:<Button className="min-h-12 flex-1" disabled={candidateBusy!==null} onClick={()=>void run()}><Play size={17}/>{result?c.rerun:c.run}</Button>}</div>{busy?<div className="mt-4" role="status" aria-live="polite"><div className="mb-1 flex justify-between text-sm"><span>{c.running}</span><b>{progress}%</b></div><div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full bg-primary" style={{width:`${progress}%`}}/></div></div>:null}{error?<UtilityNotice className="mt-4" kind="error" role="alert">{error}</UtilityNotice>:null}</UtilitySectionCard>
    {result?<UtilitySectionCard title={c.results} step={3}><div className="mb-4 flex flex-wrap gap-3"><SegmentedControl value={changedOnly?"changed":"all"} label={c.changedOnly} options={[{value:"all",label:c.all},{value:"changed",label:c.changedOnly}]} onChange={v=>setChangedOnly(v==="changed")}/><Button type="button" className="min-h-11" disabled={exportBusy} aria-busy={exportBusy} onClick={()=>void download()}><Download size={17}/>{c.report}</Button></div>{result.canceled?<UtilityNotice kind="warning">{c.partial}</UtilityNotice>:null}<div className="mb-5 space-y-3">{result.pairs.map((pair,pi)=>pair.status==="failed"?null:<MappingEditor key={pair.id} pair={pair} c={c} onApply={mapping=>updatePair(pi,{mapping})}/>)}</div><div className="mt-4 grid gap-5 min-[821px]:grid-cols-[280px_minmax(0,1fr)]"><nav className="max-h-[620px] space-y-3 overflow-auto" aria-label={c.select}>{result.pairs.map((pair,pi)=><div key={pair.id}><strong className="mb-2 block truncate">{pair.beforeName} ↔ {pair.afterName}</strong>{pair.status==="failed"?<UtilityNotice kind="error">{errorText(pair.error,c)}</UtilityNotice>:pair.pages.map((page,pg)=>{const changed=isChanged(page);if(changedOnly&&!changed)return null;return <Button key={pg} type="button" disabled={candidateBusy!==null} variant={selected?.pair===pi&&selected.page===pg?"default":"outline"} className="mb-2 h-auto min-h-11 w-full justify-start whitespace-normal text-left" onClick={()=>void choose(pi,pg)}>{mappingLabel(page.mapping)} · {statusText(page,c)}</Button>})}</div>)}</nav><div className="min-w-0">{selectedPage?<><div className="mb-3 flex flex-wrap gap-3"><div className="w-full min-w-0 max-[620px]:[&_.ui-segmented-control]:grid-flow-row max-[620px]:[&_.ui-segmented-control]:grid-cols-2 max-[620px]:[&_.ui-segmented-control]:auto-cols-auto max-[620px]:[&_button]:whitespace-normal"><SegmentedControl value={view} label={c.select} options={[{value:"side",label:c.side},{value:"overlay",label:c.overlay},{value:"fade",label:c.fade},{value:"flicker",label:c.flicker},{value:"slider",label:c.slider},{value:"subtract",label:c.subtract}]} onChange={setView}/></div>{view==="overlay"||view==="slider"||view==="fade"?<UtilityField className="min-w-48">{view==="slider"?c.sliderPosition:view==="fade"?c.fadeAmount:c.opacity}<input type="range" min="0" max="1" step=".05" value={view==="fade"?fade:opacity} onChange={e=>view==="fade"?setFade(Number(e.target.value)):setOpacity(Number(e.target.value))}/></UtilityField>:null}
      {view==="flicker"?<div className="flex flex-wrap items-center gap-2" data-testid="pdf-flicker-controls"><Button type="button" variant="secondary" className="min-h-11" disabled={reducedMotion} onClick={()=>setFlickerPlaying(value=>!value)}>{reducedMotion?c.reducedMotion:flickerPlaying?c.pause:c.play}</Button><label className="flex items-center gap-2 text-sm">{c.faster}<input aria-label={c.flickerSpeed} type="range" min={0.1} max={1} step={0.05} value={flickerSpeed} onChange={e=>setFlickerSpeed(Number(e.target.value))}/>{c.slower}</label>{(["before","after"] as const).map((side,index)=><Button key={side} type="button" variant={held===side?"secondary":"outline"} className="min-h-11" aria-pressed={held===side} data-testid={`pdf-flicker-hold-${side}`} onClick={()=>setHeld(current=>current===side?null:side)}>{side==="before"?c.holdBefore:c.holdAfter} <kbd className="ml-1 text-xs opacity-70">{index+1}</kbd></Button>)}</div>:null}</div><Preview preview={preview} view={view} opacity={view==="fade"?fade:opacity} flicker={{speed:flickerSpeed,held,playing:flickerPlaying&&!reducedMotion}} status={previewStatus} onRetry={()=>selected&&choose(selected.pair,selected.page)} c={c}/><PageDetails page={selectedPage} c={c}/>{preview&&sessionRef.current&&selected&&result?<PdfOcrPanel key={`${result.runId}:${selected.pair}:${selected.page}`} preview={preview} session={sessionRef.current} runId={`${result.runId}:${selected.pair}:${selected.page}`} encodedBytes={encodedBytes} resultBytes={resultBytes} language={language}/>:null}</>:<p className="rounded-3xl border border-dashed p-8 text-center text-muted-foreground">{c.select} </p>}</div></div><PostActionRetentionBar toolId="pdf-compare" completedKey={result.runId} /></UtilitySectionCard>:null}
    <UtilityNotice kind="warning">{c.renderLimit} {language === "ko" ? "시각 비교는 현재 브라우저의 표시 결과를 비교합니다. 화면 배율, 기기와 글꼴 환경에 따라 차이율이 달라질 수 있습니다." : "Visual comparison uses the rendering in your current browser. Pixel differences can vary with display scaling, devices and available fonts."}</UtilityNotice>
    <ToolGuideWrapper slug="pdfCompare" />
   </UtilityPage>;
}

function Preview({preview,view,opacity,flicker,status,onRetry,c}:{preview:SelectedPreview|null;view:ViewMode;opacity:number;flicker:{speed:number;held:"before"|"after"|null;playing:boolean};status:"idle"|"loading"|"error";onRetry:()=>void;c:PdfCopy}){
  if(status==="error")return <div className="flex min-h-48 flex-col items-center justify-center gap-4 rounded-3xl border border-destructive/20 bg-destructive/5 p-6 text-center text-destructive"><p>{c.renderError}</p><Button type="button" variant="outline" onClick={onRetry}>{c.retry}</Button></div>;
  if(!preview)return <div className="min-h-48 animate-pulse rounded-3xl bg-muted" role="status"/>;
  return <>{view==="subtract"&&<p className="mb-2 text-xs text-muted-foreground">{c.subtractHint}</p>}<ComparisonViewport preview={preview} view={view} amount={opacity} labels={c} speed={flicker.speed} held={flicker.held} playing={flicker.playing}/></>;
}
function PageDetails({page,c}:{page:PageComparison;c:PdfCopy}){return <div className="mt-4 space-y-3"><div className="flex flex-wrap gap-2 text-sm"><span className="rounded-full bg-muted px-3 py-1">{statusText(page,c)}</span>{page.pixelCount!==null&&page.pixelRatio!==null?<span className="rounded-full bg-muted px-3 py-1" data-testid="pdf-page-metrics" data-pixels={page.pixelCount} data-ratio={page.pixelRatio}>{c.pixels.replace("{{count}}",String(page.pixelCount)).replace("{{ratio}}",(page.pixelRatio*100).toFixed(3))}</span>:null}{page.geometry?.pageSizeChanged?<span className="rounded-full bg-amber-500/10 px-3 py-1 text-amber-800 dark:text-amber-300">{c.size}</span>:null}{page.geometry?<span className="rounded-full bg-muted px-3 py-1">{c.dpi.replace("{{dpi}}",String(Math.round(page.geometry.dpi))).replace("{{scale}}",page.geometry.scaleFactor.toFixed(2))}</span>:null}</div>{page.geometry?.reducedResolution?<UtilityNotice kind="warning">{c.reduced}</UtilityNotice>:null}<div className="grid gap-3 sm:grid-cols-2"><TextPanel title={c.before} text={page.beforeText} available={page.beforeTextAvailable} c={c}/><TextPanel title={c.after} text={page.afterText} available={page.afterTextAvailable} c={c}/></div>{page.textComparison==="different-extracted-text"?<div className="rounded-2xl border p-4 whitespace-pre-wrap">{page.segments.map((s,i)=><span key={i} className={s.type==="added"?"bg-green-200 text-green-950 dark:bg-green-900 dark:text-green-100":s.type==="deleted"?"bg-red-200 text-red-950 line-through dark:bg-red-900 dark:text-red-100":""}>{s.text}</span>)}</div>:null}</div>}
function TextPanel({title,text,available,c}:{title:string;text:string;available:boolean;c:PdfCopy}){return <section className="min-w-0 rounded-2xl border p-4"><strong>{title}</strong><pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words text-sm">{available?text:c.noText}</pre></section>}
function isChanged(page:PageComparison){return page.status!=="complete"||page.visualComparison!=="equal-pixels"||page.textComparison!=="equal-extracted-text"||Boolean(page.geometry?.pageSizeChanged)}
function mappingLabel(m:PageMapping){return `${m.before===null?"—":m.before+1} ↔ ${m.after===null?"—":m.after+1}`}
function statusText(page:PageComparison,c:PdfCopy){if(page.status==="canceled")return c.canceled;if(page.status!=="complete")return c.unknown;if(page.visualComparison==="added")return c.added;if(page.visualComparison==="deleted")return c.deleted;if(page.textComparison==="unavailable")return page.visualComparison==="equal-pixels"?`${c.sameVisual} · ${c.noText}`:c.changed;if(isChanged(page))return c.changed;return `${c.sameVisual} · ${c.sameText}`}
function errorText(code:PdfCompareErrorCode|undefined,c:PdfCopy){return code==="password"?c.password:code==="invalid-mapping"?c.mappingError:code==="render-failed"?c.renderError:c.invalid}
