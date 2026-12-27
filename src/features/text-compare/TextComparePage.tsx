import { ToolIntro } from "../../components/ToolIntro";
import {createLocalId} from "../../lib/utils";
import { TextReportPanel } from "../comparison-report/ToolReportPanels.tsx";
import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { useTranslation } from "react-i18next";
import { PrivacyBanner } from "../../components/PrivacyBanner";
import { PostActionRetentionBar } from "../../components/PostActionRetentionBar";
import { PageHeader } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { UtilityField, UtilityInput, UtilityNotice, UtilityPage, UtilitySectionCard, UtilitySelect, UtilityTextarea } from "../../components/UtilitySurface";
import { runModuleWorker } from "../../utils/workerLifecycle.ts";
import { encodeText, readText, type TextEncoding } from "./input.ts";
import { compileRegexRules } from "./ignore.ts";
import { DEFAULT_TEXT_OPTIONS, type TextOptions, type TextResult } from "./resultTypes.ts";
import { TextHistory, mergeRow, type TextSnapshot } from "./session.ts";
import { transformText, type TextTransform } from "./transforms.ts";
import { TextDiffView } from "./TextDiffView";
import { editorText, applyEditorChange, preferredLineEnding, rawEditorOffset, type EditorIntent } from "./editor.ts";
import type { TextDisplayStyle } from "./viewProjection.ts";
import { loadHighlighter, SYNTAX_LANGUAGES } from "./syntaxHighlight.ts";
import { acceptsFile } from "../../app/fileAccepts";
import { useHandoffReceiver } from "../../app/useHandoffReceiver";
import { isFileDrag, useFileDropTarget } from "../../components/FileDropProvider";

const ENCODINGS: readonly TextEncoding[] = ["utf-8", "utf-16le", "utf-16be", "euc-kr"];
const PRESET_RULES = {
  timestamps: ["\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?(?:Z|[+-]\\d{2}:?\\d{2})?", "\\b\\d{4}[-/.]\\d{1,2}[-/.]\\d{1,2}(?:\\s+\\d{1,2}:\\d{2}(?::\\d{2})?)?\\b"],
  ids: ["\\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\b", "\\b[0-9a-fA-F]{32,64}\\b"],
  blank: ["^\\s*$"],
} as const;
const SAMPLE_LEFT = "2026-12-23T09:12:00Z INFO  request 550e8400-e29b-41d4-a716-446655440000\n2026-12-23T09:12:01Z INFO  beta=120\n\n2026-12-23T09:12:03Z WARN  retry 2\n2026-12-23T09:12:04Z INFO  done\n";
const SAMPLE_RIGHT = "2026-12-23T10:45:12Z INFO  request 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08\n2026-12-23T10:45:13Z INFO  beta=240\n\n2026-12-23T10:45:15Z WARN  retry 3\n2026-12-23T10:45:16Z INFO  done\n";

export function TextComparePage() {
  const {t,i18n}=useTranslation(["features","common"]);const tr=useCallback((key:string,values?:Record<string,unknown>)=>t(`features:textCompare.${key}` as never,values??{}),[t]);
  const [state,setState]=useState<TextSnapshot>({left:"",right:"",options:structuredClone(DEFAULT_TEXT_OPTIONS),revision:0});
  const current=useRef(state);current.current=state;
  const sources=state.sources??{};
  const [inputEncoding,setInputEncoding]=useState<TextEncoding|"auto">("auto"),[focusId,setFocusId]=useState<string>(),[focusRequest,setFocusRequest]=useState(0),[display,setDisplay]=useState<TextDisplayStyle>({palette:"standard",bold:false,underline:true,syntax:"plain"});
  const [encoding,setEncoding]=useState<TextEncoding|"original">("original"),[bom,setBom]=useState(false),[result,setResult]=useState<TextResult>(),[busy,setBusy]=useState(false),[error,setError]=useState(""),[completedKey,setCompletedKey]=useState<string|null>(null);
  const [live,setLive]=useState(false),[composing,setComposing]=useState(false),[unified,setUnified]=useState(false),[wrap,setWrap]=useState(true),[fold,setFold]=useState(true),[search,setSearch]=useState(""),[rules,setRules]=useState("");
  const [action,setAction]=useState<TextTransform>("trim"),[target,setTarget]=useState<"left"|"right"|"both">("both");
  const [dragOver,setDragOver]=useState<Partial<Record<"left"|"right",boolean>>>({});
  const dragDepth=useRef<{left:number;right:number}>({left:0,right:0});
  const dropZones=useRef<Partial<Record<"left"|"right",HTMLDivElement|null>>>({});
  const lastEditKind=useRef<"typing"|"action">("action");
  const originalFiles=useRef(new Map<string,File>());
  const history=useRef(new TextHistory()),abort=useRef<AbortController|undefined>(undefined),generation=useRef(0),reads=useRef({left:0,right:0});
  const resultRef=useRef<TextResult|undefined>(undefined),resultRun=useRef(0),compareActive=useRef(false);
  const displayedRef=useRef<{result:TextResult;ids:readonly string[]}|undefined>(undefined),[,setProjectionVersion]=useState(0);
  const onDisplayedRows=useCallback((from:TextResult,ids:readonly string[])=>{if(resultRef.current!==from)return;const prior=displayedRef.current;if(prior?.result===from&&prior.ids.length===ids.length&&prior.ids.every((id,index)=>id===ids[index]))return;displayedRef.current={result:from,ids};setProjectionVersion(value=>value+1);},[]);
  const intents=useRef<Partial<Record<"left"|"right",EditorIntent&{revision:number}>>>({});
  const editors=useRef<Partial<Record<"left"|"right",HTMLTextAreaElement|null>>>({});
  const cancel=useCallback(()=>{generation.current++;compareActive.current=false;abort.current?.abort();setBusy(false);},[]);
  const change=(update:Partial<TextSnapshot>,record=true,editKind:"typing"|"action"="action")=>{lastEditKind.current=editKind;cancel();if("left" in update)reads.current.left++;if("right" in update)reads.current.right++;if(record)history.current.record(current.current);const next={...current.current,...update,revision:current.current.revision+1};current.current=next;setState(next);};
  useEffect(()=>()=>{generation.current++;compareActive.current=false;resultRef.current=undefined;abort.current?.abort();reads.current.left++;reads.current.right++;originalFiles.current.clear();},[]);
  const compare=useCallback(async()=>{
    const snapshot=current.current;abort.current?.abort();const control=new AbortController();abort.current=control;const run=++generation.current;compareActive.current=true;setBusy(true);setError("");
    try {
      const compared=await runModuleWorker<typeof snapshot,TextResult>(()=>new Worker(new URL("./textCompare.worker.ts",import.meta.url),{type:"module"}),{left:snapshot.left,right:snapshot.right,options:snapshot.options,revision:snapshot.revision},{signal:control.signal,hardTimeoutMs:10000,canceledMessage:tr("canceled"),startErrorMessage:tr("error"),resultErrorMessage:tr("error"),timeoutMessage:tr("timeout"),validateResult:(value:unknown):value is TextResult=>!!value&&typeof value==="object"&&Array.isArray((value as TextResult).rows)&&(value as TextResult).revision===snapshot.revision});
      if(run===generation.current&&snapshot.revision===current.current.revision){resultRef.current=compared;resultRun.current=run;setResult(compared);}
    }catch(reason){if(run===generation.current&&!(reason instanceof DOMException&&reason.name==="AbortError")){const code=(reason as {code?:string}).code;setError(tr(code==="TEXT_TIMEOUT"||code==="WORKER_DEADLINE"?"timeout":code==="TEXT_LINE_LIMIT"?"lineLimit":code==="TEXT_TOO_LARGE"?"tooLarge":code==="GRAPHEME_UNAVAILABLE"?"graphemeUnavailable":code?.startsWith("IGNORE_")?"rulesError":"error"));}}
    finally{if(run===generation.current){compareActive.current=false;setBusy(false);}}
  },[tr]);
  useEffect(()=>{if(!live||composing)return;const timer=setTimeout(()=>void compare(),250);return()=>clearTimeout(timer);},[state.revision,live,composing,compare]);
  const load=async(side:"left"|"right",file?:File)=>{if(!file)return false;const version=++reads.current[side];try{const decoded=await readText(file,inputEncoding==="auto"?undefined:inputEncoding);if(version!==reads.current[side])return false;
      const source={...decoded,sourceRevision:createLocalId(),bytes:file.size,mime:file.type},nextSources={...current.current.sources,[side]:source};
      originalFiles.current.set(source.sourceRevision,file);const activeIds=new Set(Object.values(nextSources).map(value=>value?.sourceRevision));for(const id of originalFiles.current.keys())if(!activeIds.has(id))originalFiles.current.delete(id);
      history.current.clear();change({[side]:source.text,sources:nextSources},false);setError("");return true;}catch(reason){if(version===reads.current[side])setError(tr(reason instanceof Error&&reason.message==="TEXT_TOO_LARGE"?"tooLarge":"encodingError"));return false;}};
  const download=(side:"left"|"right")=>{
    const targetEncoding=encoding==="original"?(sources[side]?.encoding??"utf-8"):encoding;
    const targetBom=encoding==="original"?(sources[side]?.bom??false):(targetEncoding==="euc-kr"?false:bom);
    let bytes:Uint8Array;
    try{bytes=encodeText(state[side],targetEncoding,targetBom);}
    catch(reason){
      if(reason instanceof Error&&reason.message==="TEXT_ENCODING_UNREPRESENTABLE"){setError(tr("encodingUnrepresentable"));return;}
      throw reason;
    }
    setError("");
    const url=URL.createObjectURL(new Blob([Uint8Array.from(bytes)],{type:"text/plain"}));const a=document.createElement("a");a.href=url;a.download=`comparison-${side}.txt`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);setCompletedKey(`${side}:${state.revision}`);
  };
  const navigate=(direction:number)=>{if(!result)return;const changes=result.rows.filter(row=>!["equal","ignored"].includes(row.kind));if(!changes.length)return;const index=changes.findIndex(row=>row.id===focusId);setSearch("");setFocusId(changes[index<0?(direction>0?0:changes.length-1):(index+direction+changes.length)%changes.length].id);setFocusRequest(value=>value+1);};
  const setOption=(key:keyof TextOptions,value:unknown)=>change({options:{...current.current.options,[key]:value}});
  const encodingLabel=(value:TextEncoding)=>value==="euc-kr"?tr("cp949Label"):value.toUpperCase();
  let regexError="";
  if(state.options.ignoreRegex){
    try{compileRegexRules(state.options.ignoreRules);}
    catch(reason){regexError=tr(reason instanceof Error&&reason.message.startsWith("IGNORE_REGEX_")?"regexError":"rulesError");}
  }
  const togglePreset=(key:keyof typeof PRESET_RULES)=>{
    const base=current.current.options;
    const patterns:readonly string[]=PRESET_RULES[key];
    const remaining=base.ignoreRules.filter(rule=>!patterns.includes(rule));
    const adding=remaining.length===base.ignoreRules.length;
    const ignoreRules=adding?[...base.ignoreRules,...patterns.filter(pattern=>!base.ignoreRules.includes(pattern))]:remaining;
    const options:TextOptions={...base,ignoreRegex:adding?true:base.ignoreRegex,ignoreRules};
    if(key==="blank")options.ignoreWhitespace=adding;
    setRules(ignoreRules.join("\n"));
    change({options});
  };
  const dropOn=(side:"left"|"right")=>({
    onDragEnter:(event:DragEvent)=>{event.preventDefault();dragDepth.current[side]++;setDragOver(previous=>({...previous,[side]:true}));},
    onDragOver:(event:DragEvent)=>{event.preventDefault();if(event.dataTransfer)event.dataTransfer.dropEffect="copy";},
    onDragLeave:(event:DragEvent)=>{event.preventDefault();dragDepth.current[side]=Math.max(0,dragDepth.current[side]-1);if(!dragDepth.current[side])setDragOver(previous=>({...previous,[side]:false}));},
    onDrop:(event:DragEvent)=>{event.preventDefault();dragDepth.current[side]=0;setDragOver(previous=>({...previous,[side]:false}));const file=event.dataTransfer?.files?.[0];if(file)void load(side,file);},
  });
  useFileDropTarget({ element: () => dropZones.current.left ?? null, label: () => tr("left"), accept: "", disabled: false, receive: files => { if (files[0]) void load("left", files[0]); } });
  useFileDropTarget({ element: () => dropZones.current.right ?? null, label: () => tr("right"), accept: "", disabled: false, receive: files => { if (files[0]) void load("right", files[0]); } });
  useEffect(() => {
    const updateOver = (event: globalThis.DragEvent) => {
      if (!isFileDrag(event)) return;
      const targetNode = event.target instanceof Node ? event.target : null;
      setDragOver({ left: !!targetNode && !!dropZones.current.left?.contains(targetNode), right: !!targetNode && !!dropZones.current.right?.contains(targetNode) });
    };
    const clearOver = () => { dragDepth.current = { left: 0, right: 0 }; setDragOver({}); };
    const handleLeave = (event: globalThis.DragEvent) => { if (!event.relatedTarget) clearOver(); };
    window.addEventListener("dragover", updateOver, true);
    window.addEventListener("drop", clearOver, true);
    window.addEventListener("dragend", clearOver);
    window.addEventListener("dragleave", handleLeave, true);
    return () => {
      window.removeEventListener("dragover", updateOver, true);
      window.removeEventListener("drop", clearOver, true);
      window.removeEventListener("dragend", clearOver);
      window.removeEventListener("dragleave", handleLeave, true);
    };
  }, []);
  const loadSample=()=>{
    history.current.clear();originalFiles.current.clear();intents.current={};resultRef.current=undefined;displayedRef.current=undefined;
    const next:TextSnapshot={left:SAMPLE_LEFT,right:SAMPLE_RIGHT,sources:{},options:structuredClone(DEFAULT_TEXT_OPTIONS),revision:current.current.revision+1};
    current.current=next;setState(next);setRules("");setError("");void compare();
  };
  const transform=()=>{const update:Partial<TextSnapshot>={};for(const side of target==="both"?["left","right"] as const:[target]){const editor=editors.current[side],selected=editor&&editor.selectionStart!==editor.selectionEnd;update[side]=transformText(state[side],action,selected?rawEditorOffset(state[side],editor.selectionStart):0,selected?rawEditorOffset(state[side],editor.selectionEnd):state[side].length);}change(update);};
  const travel=(direction:"undo"|"redo")=>{const next=history.current[direction](state);if(next){setRules(next.options.ignoreRules.join("\n"));change(next,false);}};
  const reset=()=>{
    history.current.clear();originalFiles.current.clear();intents.current={};resultRef.current=undefined;displayedRef.current=undefined;setResult(undefined);
    setLive(false);setComposing(false);setRules("");setSearch("");setFocusId(undefined);setInputEncoding("auto");setEncoding("original");setBom(false);setAction("trim");setTarget("both");setUnified(false);setWrap(true);setFold(true);setDisplay({palette:"standard",bold:false,underline:true,syntax:"plain"});setError("");setCompletedKey(null);
    change({left:"",right:"",sources:{},options:structuredClone(DEFAULT_TEXT_OPTIONS)},false);
  };
  const handoffEpoch=useRef(0);
  useHandoffReceiver("text-compare", {
    kind: "inspection",
    invalidate: () => { handoffEpoch.current++; reads.current.left++; reads.current.right++; reset(); },
    receive: async (entry, context) => {
      const epoch = ++handoffEpoch.current;
      const currentHandoff = () => !context.signal.aborted && epoch === handoffEpoch.current;
      const validRoles = entry.files.length === 2 && entry.roles?.length === 2 && entry.roles.includes("before") && entry.roles.includes("after");
      if (!validRoles) return { status: "rejected", accepted: [], rejected: entry.files.map(file => ({ file, reasonCode: "roles" })) };
      const before = entry.files[entry.roles!.indexOf("before")];
      const after = entry.files[entry.roles!.indexOf("after")];
      reset();
      const accepted: File[] = [];
      if (currentHandoff() && acceptsFile("text-compare", before) && await load("left", before)) {
        if (!currentHandoff()) return { status: "cancelled", accepted: [], rejected: [] };
        accepted.push(before);
      }
      if (currentHandoff() && acceptsFile("text-compare", after) && await load("right", after)) {
        if (!currentHandoff()) return { status: "cancelled", accepted: [], rejected: [] };
        accepted.push(after);
      }
      if (!currentHandoff()) return { status: "cancelled", accepted: [], rejected: [] };
      return { status: accepted.length === 2 ? "accepted" : accepted.length ? "partial" : "rejected", accepted,
        rejected: entry.files.filter(file => !accepted.includes(file)).map(file => ({ file, reasonCode: "inspection" })) };
    },
  });
  useHandoffReceiver("text-compare-text", {
    kind: "selection",
    payload: "text",
    receive: async (entry) => {
      if (entry.text === undefined) return { status: "rejected", accepted: [], rejected: [], textAccepted: false };
      handoffEpoch.current++;
      const side = entry.source.endsWith(":right") ? "right" : "left";
      const nextSources = { ...current.current.sources }; delete nextSources[side];
      history.current.clear(); resultRef.current = undefined; displayedRef.current = undefined;
      change({ [side]: entry.text, sources: nextSources }, false);
      setError(""); setResult(undefined);
      return { status: "accepted", accepted: [], rejected: [], textAccepted: true };
    },
  });
  return <UtilityPage toolId="text-compare">
    <PageHeader intro={<ToolIntro toolId="text-compare" guideSlug="textCompare" />} eyebrow={tr("eyebrow")} title={tr("title")} description={tr("description")}><PrivacyBanner compact/></PageHeader>
    {error&&<UtilityNotice kind="error" role="alert">{error}</UtilityNotice>}
    <UtilityField className="mb-3 max-w-xs">{tr("inputEncoding")}<UtilitySelect value={inputEncoding} onChange={e=>setInputEncoding(e.target.value as typeof inputEncoding)}><option value="auto">{tr("autoEncoding")}</option>{ENCODINGS.map(value=><option key={value} value={value}>{encodingLabel(value)}</option>)}</UtilitySelect></UtilityField>
    {!state.left&&!state.right&&<div className="mb-3"><Button variant="secondary" onClick={loadSample}>{tr("sampleCompare")}</Button></div>}
    <div className="grid grid-cols-2 gap-4 max-[620px]:grid-cols-1">
      {(["left","right"] as const).map(side=><UtilitySectionCard key={side} title={tr(side)} description={sources[side]?.name??tr("pasteHint")}>
        <div ref={node=>{dropZones.current[side]=node;}} data-drag-over={dragOver[side]?"true":"false"} className={`rounded-2xl border-2 border-dashed p-3 transition-colors ${dragOver[side]?"border-primary bg-primary/10":"border-border/60 bg-muted/20"}`} {...dropOn(side)}>
          {dragOver[side]&&<p className="mb-2 text-sm font-semibold text-primary">{tr("dropFiles")}</p>}
          {sources[side]&&<p className="mb-2 text-xs text-muted-foreground">{tr("detectedEncoding")}: <strong className="text-foreground">{encodingLabel(sources[side].encoding)}</strong></p>}
          <Button type="button" variant="secondary" onClick={()=>document.getElementById(`text-file-${side}`)?.click()}>{tr("openFile")}</Button><input hidden id={`text-file-${side}`} type="file" accept="text/*,.txt,.csv,.json,.xml,.yaml,.yml,.sql,.md,.js,.ts,.css,.html,.log" aria-label={tr(`${side}File`)} onChange={event=>{const file=event.target.files?.[0];event.target.value="";void load(side,file);}}/>
          <UtilityTextarea className="mt-3 min-h-60" value={editorText(state[side])} aria-label={tr(side)} data-testid={`text-compare-${side}`} onFocus={event=>{const node=event.currentTarget;editors.current[side]=node;node.onbeforeinput=(inputEvent)=>{intents.current[side]={start:node.selectionStart,end:node.selectionEnd,inputType:(inputEvent as InputEvent).inputType??"",revision:current.current.revision};};}} onChange={event=>{reads.current[side]++;const prior=current.current,intent=intents.current[side];intents.current[side]=undefined;const next=applyEditorChange(prior[side],event.target.value,preferredLineEnding(prior.sources?.[side]?.text??prior[side]),intent?.revision===prior.revision?intent:undefined);if(next!==prior[side])change({[side]:next},true,"typing");}} onKeyDown={event=>{if(lastEditKind.current==="action"&&(event.ctrlKey||event.metaKey)&&!composing&&["z","y"].includes(event.key.toLowerCase())){const direction=event.key.toLowerCase()==="y"||event.shiftKey?"redo":"undo";if(direction==="redo"?history.current.canRedo:history.current.canUndo){event.preventDefault();travel(direction);}}}} onCompositionStart={()=>setComposing(true)} onCompositionEnd={()=>setComposing(false)}/>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button type="button" variant="ghost" disabled={!sources[side]} onClick={()=>{reads.current[side]++;change({[side]:sources[side]?.text??""});}}>{tr("restore")}</Button>
            <Button type="button" variant="secondary" onClick={()=>download(side)}>{tr("download")}</Button>
          </div>
        </div>
      </UtilitySectionCard>)}
    </div>
    <UtilitySectionCard title={tr("options")}>
      <div className="flex flex-wrap items-end gap-3"><UtilityField>{tr("mode")}<UtilitySelect data-testid="text-compare-mode" value={state.options.mode} onChange={e=>setOption("mode",e.target.value)}>{["smart","word","character"].map(mode=><option key={mode} value={mode}>{tr(`modes.${mode}`)}</option>)}</UtilitySelect></UtilityField>
        {(["ignoreCase","ignoreWhitespace","ignoreQuotes","ignoreDashes","normalizeLineEndings","ignoreRegex"] as const).map(key=><label key={key} className="flex gap-2 py-2 text-sm"><input type="checkbox" checked={!!state.options[key]} onChange={e=>setOption(key,e.target.checked)}/>{tr(key)}</label>)}
      </div>
      <UtilityField className="mt-3">{tr("ignoreRules")}<UtilityTextarea className="min-h-24" value={rules} aria-invalid={!!regexError} onChange={event=>{const value=event.target.value;setRules(value);setOption("ignoreRules",value.split("\n").filter(Boolean));}} aria-label={tr("ignoreRules")}/></UtilityField>
      <p className="text-xs text-muted-foreground">{tr(state.options.ignoreRegex?"ignoreRegexHint":"ignoreHint")}</p>
      {regexError&&<UtilityNotice kind="error" role="alert">{regexError}</UtilityNotice>}
      <div className="mt-2 flex flex-wrap gap-2">{(["timestamps","ids","blank"] as const).map(key=><Button key={key} variant="outline" aria-pressed={key==="blank"?(!!state.options.ignoreWhitespace&&state.options.ignoreRules.includes(PRESET_RULES.blank[0])):PRESET_RULES[key].every(rule=>state.options.ignoreRules.includes(rule))} onClick={()=>togglePreset(key)}>{tr(key==="blank"?"presetWhitespace":key==="ids"?"presetIds":"presetTimestamps")}</Button>)}</div>
      <div className="mt-3 flex flex-wrap items-center gap-2"><Button data-testid="text-compare-run" onClick={()=>void compare()} disabled={busy}>{tr("compare")}</Button><Button variant="secondary" onClick={cancel} disabled={!busy}>{tr("cancel")}</Button><label className="flex gap-2"><input type="checkbox" checked={live} onChange={e=>setLive(e.target.checked)}/>{tr("live")}</label><Button variant="outline" onClick={()=>{reads.current.left++;reads.current.right++;change({left:state.right,right:state.left,sources:{left:sources.right,right:sources.left}});}}>{tr("swap")}</Button><Button variant="outline" disabled={!history.current.canUndo} onClick={()=>travel("undo")}>{tr("undo")}</Button><Button variant="outline" disabled={!history.current.canRedo} onClick={()=>travel("redo")}>{tr("redo")}</Button></div>
      <div className="mt-3 flex flex-wrap items-center gap-3"><Button variant="outline" data-testid="text-compare-reset" onClick={reset}>{tr("reset")}</Button><p className="text-xs text-muted-foreground">{tr("resetHelp")}</p></div><p className="mt-2 text-xs text-muted-foreground">{tr("historyHelp")}</p><details className="mt-4"><summary className="cursor-pointer">{tr("transforms")}</summary><div className="mt-2 flex flex-wrap items-end gap-3"><UtilityField>{tr("target")}<UtilitySelect value={target} onChange={e=>setTarget(e.target.value as typeof target)}>{["left","right","both"].map(side=><option key={side} value={side}>{tr(side)}</option>)}</UtilitySelect></UtilityField><UtilityField>{tr("transform")}<UtilitySelect value={action} onChange={e=>setAction(e.target.value as TextTransform)}>{["lowercase","sort","trim","removeEmpty","trimRemoveEmpty","lineSpaces"].map(item=><option key={item} value={item}>{tr(`actions.${item}`)}</option>)}</UtilitySelect></UtilityField><Button variant="secondary" onClick={transform}>{tr("apply")}</Button></div><p className="text-xs text-muted-foreground">{tr("transformHint")}</p></details>
      <div className="mt-4 flex flex-wrap items-center gap-3"><UtilityField>{tr("encoding")}<UtilitySelect value={encoding} onChange={e=>setEncoding(e.target.value as typeof encoding)}><option value="original">{tr("originalEncoding")}</option>{ENCODINGS.map(value=><option key={value} value={value}>{encodingLabel(value)}</option>)}</UtilitySelect></UtilityField>{encoding!=="original"&&encoding!=="euc-kr"&&<label className="flex gap-2"><input type="checkbox" checked={bom} onChange={e=>setBom(e.target.checked)}/>{tr("bom")}</label>}</div>
    </UtilitySectionCard>
    {busy&&<UtilityNotice kind="progress" role="status">{tr("comparing")}</UtilityNotice>}
    {result&&<UtilitySectionCard title={tr("result")}>
      <p aria-live="polite" data-testid="text-compare-summary">{tr("summary",result.counts)}{result.moves?` · ${tr("movesSummary",{count:result.moves})}`:""}</p>
      {result.revision!==state.revision&&<UtilityNotice kind="warning">{tr("stale")}</UtilityNotice>}
      {result.quality!=="full"&&<UtilityNotice kind="warning">{tr("coarse")}</UtilityNotice>}
      <div className="mb-3 flex flex-wrap gap-3">{[["unified",unified,setUnified],["wrap",wrap,setWrap],["fold",fold,setFold]].map(([key,value,setter])=><label key={key as string} className="flex items-center gap-2"><input type="checkbox" checked={value as boolean} onChange={e=>(setter as (value:boolean)=>void)(e.target.checked)}/>{tr(key as string)}</label>)}<UtilityInput data-testid="text-compare-search" className="max-w-xs" value={search} onChange={e=>setSearch(e.target.value)} aria-label={tr("search")} placeholder={tr("search")}/></div>
      <div className="mb-3 flex flex-wrap items-center gap-2"><Button variant="outline" onClick={()=>navigate(-1)}>{tr("previousChange")}</Button><Button variant="outline" onClick={()=>navigate(1)}>{tr("nextChange")}</Button><UtilitySelect className="max-w-[220px]" aria-label={tr("palette")} value={display.palette} onChange={e=>setDisplay({...display,palette:e.target.value as TextDisplayStyle["palette"]})}><option value="standard">{tr("standardColors")}</option><option value="contrast">{tr("contrastColors")}</option></UtilitySelect><label className="flex gap-2"><input type="checkbox" checked={display.bold} onChange={e=>setDisplay({...display,bold:e.target.checked})}/>{tr("bold")}</label><label className="flex gap-2"><input type="checkbox" checked={display.underline} onChange={e=>setDisplay({...display,underline:e.target.checked})}/>{tr("underline")}</label><UtilitySelect className="max-w-[220px]" aria-label={tr("syntax")} data-testid="text-syntax" value={display.syntax} onChange={e=>{const syntax=e.target.value as TextDisplayStyle["syntax"];setDisplay({...display,syntax});if(syntax!=="plain")void loadHighlighter().then(()=>setDisplay(current=>({...current}))).catch(()=>{});}}><option value="plain">{tr("plain")}</option>{SYNTAX_LANGUAGES.map(language=><option key={language.value} value={language.value}>{language.label}</option>)}</UtilitySelect></div>
      <TextDiffView onDisplayedRows={onDisplayedRows} focusRequest={focusRequest} focusId={focusId} display={display} result={result} unified={unified} wrap={wrap} fold={fold} search={search} stale={result.revision!==state.revision} t={tr} onMerge={(id,side)=>{try{change(mergeRow(state,result,id,side));void compare();}catch{setError(tr("stale"));}}}/>
    </UtilitySectionCard>}
    {result&&<TextReportPanel result={result} source={state} language={i18n.resolvedLanguage?.startsWith("ko")?"ko":"en"} getDisplayedIds={()=>displayedRef.current?.result===result?displayedRef.current.ids:undefined} isCurrent={()=>resultRef.current===result&&resultRun.current===generation.current&&!compareActive.current&&current.current.revision===result.revision}/>}
    {completedKey&&<PostActionRetentionBar toolId="text-compare" completedKey={completedKey} />}
    <ToolGuideWrapper slug="textCompare"/>
  </UtilityPage>;
}
