import {buildTableGridProjections} from "./tableGridProjection.ts";
import {buildNoteProjection,bindNoteDecisions,bindNoteOutputCapabilities,type NoteFacts} from "./noteProjection.ts";
import {buildStoryProjection,bindStoryDecisions,emptyStoryBindingChanges,type StoryFacts} from "./storyProjection.ts";
import type { DocumentCapabilities, DocumentProvenance } from "./documentCapabilities.ts";
import { normalizeFormattingMask, formattingGroup, maskPolicyVersion, type FormattingMask } from "./formattingMask.ts";
import type {
  WordCellComment,
  WordCompareResult,
  WordDiffItem,
  WordTableComparison,
  WordTableCell,
  WordTableLayout,
} from "../word-compare/types";
import { alignDocumentSequence } from "./documentAlignment.ts";

import { buildMergeProjections } from "./mergeProjection.ts";
import { buildObjectEventContexts, eventPosition, pairedEventIndex } from "./objectEventContext.ts";
import { buildDrawingRestoreProjections } from "./drawingRestoreProjection.ts";
import { buildRestoreStyleProjections } from "./restoreStyleProjection.ts";
import { buildWordFormatting, projectWordFormatting, type ManifestFormattingView } from "./wordFormatting.ts";
import { completeManifestCoverage, freezeComparisonManifest } from "./comparisonManifest.ts";
import type { ComparisonDecision, DocumentComparisonManifest, DocumentSourceReference, ManifestRecord } from "./comparisonManifest.ts";
import { eventSources, findSource } from "./manifestIndex.ts";
import { diffCharacters } from "./documentTextDiff.ts";
import { compareTable, tableViewKind, type ComparisonLanguage } from "./documentTableCompare.ts";
import {
  compareRecord,
  combineRecords,
  decisionOf,
  markReplacedParagraphShapes,
  paragraphDecisions,
  scopedComparisonModel,
} from "./documentRecordCompare.ts";

export { diffText } from "./documentTextDiff.ts";

export interface ComparisonRecord {
  nativeSource?: {format:"doc"|"hwp";story:string;paragraph:number;section?:number;control?:number;cellPath?:Array<{controlIndex:number;cellIndex:number;cellParaIndex:number}>};
  commentId?: string;
  source?: DocumentSourceReference;
  rawText?: string;
  paragraphs?: ManifestRecord[];
  text: string;
  format: string;
  formatRuns?: Array<{ text: string; style: string }>;
  location: string;
  comments?: WordCellComment[];
  pageNumber?: number;
}

export interface ComparisonTable {
  location: string;
  grid: WordTableCell[][];
  sourceIndex?: number;
  layout?: WordTableLayout;
}

export interface ComparisonBlock {
  nativeSource?: ComparisonRecord["nativeSource"];
  source?: DocumentSourceReference;
  rawText?: string;
  type: "paragraph" | "table";
  text: string;
  format: string;
  formatRuns?: Array<{ text: string; style: string }>;
  location: string;
  comments?: WordCellComment[];
  table?: ComparisonTable;
  pageNumber?: number;
}

export interface ComparisonModel {
  storyFacts?:StoryFacts;
  noteFacts?:NoteFacts;
  capabilities?: DocumentCapabilities;
  provenance?: DocumentProvenance;
  fields?: Array<{kind:string; instruction:string; cachedText:string; sources:DocumentSourceReference[]}>;
  sourceRevision?: string;
  sourceInventory?: DocumentSourceReference[];
  blocks: ComparisonBlock[];
  headerFooter: ComparisonRecord[];
  notes: ComparisonRecord[];
  comments?: ComparisonRecord[];
  warnings: string[];
}

export interface ComparisonOptions {
  requestedFormattingMask?: Partial<FormattingMask>;
  formattingMask?: Partial<FormattingMask>;
  formatting: boolean;
  tables: boolean;
  metadata: boolean;
}

export function compareDocumentModels(
  beforeName: string,
  afterName: string,
  before: ComparisonModel,
  after: ComparisonModel,
  options: ComparisonOptions,
  language: "ko" | "en",
): WordCompareResult & { manifest: DocumentComparisonManifest } {
  const requested = normalizeFormattingMask(options.formattingMask);
  if ((!before.sourceInventory || !after.sourceInventory) && Object.values(requested).some(enabled => !enabled)) throw new Error(language === "en" ? "Detailed formatting groups require two DOCX files." : "세부 서식 선택은 두 파일 모두 DOCX일 때 사용할 수 있습니다.");
  const effective = Object.fromEntries(Object.entries(requested).map(([group, enabled]) => [group, options.formatting && enabled])) as FormattingMask;
  const rawBefore = before, rawAfter = after;
  before = scopedComparisonModel(before, options);
  after = scopedComparisonModel(after, options);
  const labels: ComparisonLanguage = language === "en"
    ? { emptyCell: (row, column) => `Empty cell ${row}:${column}`, table: (index) => `Table ${index}` }
    : { emptyCell: (row, column) => `빈 셀 ${row}:${column}`, table: (index) => `표 ${index}` };
  const manifest: DocumentComparisonManifest = {
    noteFacts:{before:before.noteFacts,after:after.noteFacts},noteProjection:{policy:"worklazy-note-projection-1",supported:true,reasons:[],pairs:[],references:[]},
    storyFacts:{before:before.storyFacts,after:after.storyFacts},storyProjection:{policy:"worklazy-story-projection-2",supported:true,reasons:[],sections:[],routes:[],pairs:[],bindings:[]},
    nativeSources: {before:before.blocks.flatMap(block=>block.nativeSource?[block.nativeSource]:[]),after:after.blocks.flatMap(block=>block.nativeSource?[block.nativeSource]:[])},
    capabilities: {before:before.capabilities,after:after.capabilities}, provenance: {before:before.provenance,after:after.provenance}, fields:{before:before.fields ?? [],after:after.fields ?? []},
    version: 1, decisions: [], policyVersion: "worklazy-document-1",
    inputRevision: { before: before.sourceRevision, after: after.sourceRevision },
    options: { formatting: options.formatting, tables: options.tables, metadata: options.metadata },
    preservation: { comments: "preserve-after-existing-contract", existingRevisions: "preserve-after-history" },
    formattingMask: {version: maskPolicyVersion, requested, effective, inactiveRequested: options.requestedFormattingMask ? normalizeFormattingMask(options.requestedFormattingMask) : undefined},
    formattingPolicyVersion: "worklazy-formatting-2", formattingScopes: [], restoreStylePolicyVersion: "worklazy-restore-style-1", restorePropertyPairs: [], propertyExclusions: [], propertyActions: [], formattingExcluded: [],
    coverage: { before: [], after: [] },
    sources: { before: before.sourceInventory ?? [], after: after.sourceInventory ?? [] },
    exclusions: {
      formatting: options.formatting ? "compare" : "preserve-after",
      tables: options.tables ? [] : [...before.sourceInventory ?? [], ...after.sourceInventory ?? []].filter((source) => source.kind === "tbl"),
      metadata: options.metadata ? [] : [...rawBefore.headerFooter, ...rawAfter.headerFooter, ...rawBefore.notes, ...rawAfter.notes, ...rawBefore.comments ?? [], ...rawAfter.comments ?? []].flatMap((record) => record.source ? [record.source] : []),
    },
  };
  const changes: WordDiffItem[] = [];
  const tables: WordTableComparison[] = [];
  const documentViews: ManifestFormattingView[] = [];
  const blockGroups = alignDocumentSequence(before.blocks, after.blocks, {
    textOf: (item) => item.text,
    compatible: (left, right) => left.type === right.type,
    canGroup: (item) => item.type === "paragraph",
    include: (item) => item.type === "table" ? options.tables : Boolean(item.text.trim()) || Boolean(item.comments?.length) || Boolean(item.source?.opaqueSignature),
  });

  for (const [groupIndex, group] of blockGroups.entries()) {
    const leftBlocks = group.beforeIndexes.map((index) => before.blocks[index]);
    const rightBlocks = group.afterIndexes.map((index) => after.blocks[index]);
    const left = leftBlocks[0];
    const right = rightBlocks[0];
    if (left?.type === "table" || right?.type === "table") {
      const table = compareTable(left?.table, right?.table, tables.length, changes, options.formatting, labels);
      tables.push(table);
      const decision = decisionOf(leftBlocks, rightBlocks, group.moved, "table", `body:${groupIndex}`);
      decision.rows = table.rowPairs;
      decision.columns = table.columnPairs;
      decision.children = [];
      for (const row of table.rowPairs) for (const column of table.columnPairs) {
        const a = row.beforeIndex === null || column.beforeIndex === null ? undefined : left?.table?.grid[row.beforeIndex]?.[column.beforeIndex] as (WordTableCell & ManifestRecord) | undefined;
        const b = row.afterIndex === null || column.afterIndex === null ? undefined : right?.table?.grid[row.afterIndex]?.[column.afterIndex] as (WordTableCell & ManifestRecord) | undefined;
        decision.children.push(...paragraphDecisions(a?.paragraphs ?? [], b?.paragraphs ?? [], `${decision.id}:cell:${row.beforeIndex}:${row.afterIndex}:${column.beforeIndex}:${column.afterIndex}`));
      }
      manifest.decisions.push(decision);
      const baseTableKind = tableViewKind(table);
      documentViews.push({
        comparisonDecisionId: decision.id,
        kind: group.moved && baseTableKind === "unchanged" ? "moved" : baseTableKind,
        section: "table",
        blockType: "table",
        tableIndex: table.index,
        beforeLocation: left?.location ?? "",
        afterLocation: right?.location ?? "",
        before: left?.text ?? "",
        after: right?.text ?? "",
        segments: decision.segments,
        comments: [],
        moved: group.moved,
      });
      continue;
    }
    const decision = decisionOf(leftBlocks, rightBlocks, group.moved, "paragraph", `body:${groupIndex}`);
    manifest.decisions.push(decision);
    documentViews.push(compareRecord(
      combineRecords(leftBlocks),
      combineRecords(rightBlocks),
      "body",
      changes,
      options.formatting,
      group,
      decision,
    ));
  }

  manifest.storyProjection=buildStoryProjection(manifest);
  const headerFooter:ManifestFormattingView[]=[];
  if(before.storyFacts&&after.storyFacts){
    for(const pair of manifest.storyProjection.pairs){const start=manifest.decisions.length;
      headerFooter.push(...compareRecordList(before.headerFooter.filter(record=>record.source?.part===pair.beforePart),after.headerFooter.filter(record=>record.source?.part===pair.afterPart),"headerFooter",changes,options.formatting,manifest));
      bindStoryDecisions(manifest,pair,manifest.decisions.slice(start));
    }
  }else headerFooter.push(...compareRecordList(before.headerFooter,after.headerFooter,"headerFooter",changes,options.formatting,manifest));
  for(const view of emptyStoryBindingChanges(manifest,language)){headerFooter.push(view);changes.push({kind:view.kind,section:'headerFooter',location:view.afterLocation||view.beforeLocation,beforeLocation:view.beforeLocation,afterLocation:view.afterLocation,before:view.before,after:view.after,segments:view.segments});}
  manifest.noteProjection=buildNoteProjection(manifest);
  const note:ManifestFormattingView[]=[];
  if(before.noteFacts&&after.noteFacts){for(const pair of manifest.noteProjection.pairs){const start=manifest.decisions.length;
    const records=(side:'before'|'after')=>(side==='before'?before:after).notes.filter(record=>pair[side]&&record.source?.part===pair[side]!.source.part&&pair[side]!.source.path.every((value,index)=>record.source!.path[index]===value));
    note.push(...compareRecordList(records('before'),records('after'),'note',changes,options.formatting,manifest));bindNoteDecisions(manifest,pair,manifest.decisions.slice(start));
  }}else note.push(...compareRecordList(before.notes,after.notes,'note',changes,options.formatting,manifest));
  const commentChanges: WordDiffItem[] = [];
  const commentViews = compareRecordList(before.comments ?? [], after.comments ?? [], "comment", commentChanges, options.formatting, manifest);
  changes.push(...commentChanges);
  const objectDecisions = (items:ComparisonDecision[]) => { for(const decision of items) {
    objectDecisions(decision.children ?? []);
    if(decision.type!=="paragraph" || (decision.trackedRepresentation!=="revision" && decision.trackedRepresentation!=="replace"))continue;
    const events=(side:"before"|"after")=>decision[side].flatMap(parent=>eventSources(manifest,side,parent.part,parent.path));
    const before=events("before"),after=events("after");
    // A paragraph without object events gets no objectEvents entry.
    if(!before.length && !after.length)continue;
    const runFact=(side:"before"|"after",event:DocumentSourceReference)=>findSource(manifest,side,{part:event.part,path:event.objectEvent!.runPath})?.normalizedProperties?.rPr??{supported:{},unsupported:{},history:false};
    const contexts=buildObjectEventContexts(manifest,decision,before,after);
    const positions={before:new Map(before.map(ref=>[ref,[eventPosition(decision,contexts,"before",ref),eventPosition(decision,contexts,"before",ref,true)]])),after:new Map(after.map(ref=>[ref,[eventPosition(decision,contexts,"after",ref),eventPosition(decision,contexts,"after",ref,true)]]))};
    const position=(side:"before"|"after",ref:DocumentSourceReference,end=false)=>positions[side].get(ref)![end?1:0];
    // Pair drawing events only at the TS text mapping's same boundary, in source
    // order. Identity is the actual source reference, never a volatile rId.
    const available=after.filter(source=>(source.objectEvent!.kind==="drawing"||options.metadata&&source.objectEvent!.kind==="note"));
    const drawingProperties=before.filter(source=>(source.objectEvent!.kind==="drawing"||options.metadata&&source.objectEvent!.kind==="note")).flatMap(a=>{
      const index=pairedEventIndex(decision,contexts,a,available,b=>a.objectEvent!.kind===b.objectEvent!.kind && (a.objectEvent!.kind!=="note"||a.objectEvent!.signature===b.objectEvent!.signature));
      if(index<0)return [];
      const b=available.splice(index,1)[0],old=runFact("before",a),next=runFact("after",b);
      const names=[...new Set([...Object.keys(old.supported),...Object.keys(next.supported)])].filter(name=>JSON.stringify(old.supported[name]??[])!==JSON.stringify(next.supported[name]??[]));
      return [{representation:next.history?"preserve-after-history" as const:"revision" as const,before:a,after:b,beforeFact:old,afterFact:next,families:names.filter(name=>manifest.formattingMask.effective[formattingGroup("rPr",name)]),excludedFamilies:[...new Set([...Object.keys(old.unsupported),...Object.keys(next.unsupported)])].filter(name=>JSON.stringify(old.unsupported[name]??[])!==JSON.stringify(next.unsupported[name]??[])).concat(names.filter(name=>!manifest.formattingMask.effective[formattingGroup("rPr",name)]))}];
    });
    const propertiesSupported=true;
    const unchangedLinks=before.filter(a=>a.objectEvent!.kind==="hyperlink").flatMap(a=>after.filter(b=>b.objectEvent!.kind==="hyperlink" && a.objectEvent!.signature===b.objectEvent!.signature && position("before",a)===position("after",b) && position("before",a,true)===position("after",b,true)).map(b=>({before:a,after:b})));
    if(before.length || after.length)decision.objectEvents={unchangedDrawings:drawingProperties.filter(pair=>pair.before.objectEvent!.signature===pair.after.objectEvent!.signature && (!pair.families.length || pair.representation==="preserve-after-history")).map(pair=>({before:pair.before,after:pair.after})),contexts,deletedDrawingStyles:[],drawingProperties,unchangedLinks,propertiesSupported,policy:"worklazy-source-events-5",before,after,changed:JSON.stringify(before.filter(source=>options.metadata||source.objectEvent!.kind!=="note").map(source=>[source.objectEvent!.kind,position("before",source),position("before",source,true),source.objectEvent!.signature]))!==JSON.stringify(after.filter(source=>options.metadata||source.objectEvent!.kind!=="note").map(source=>[source.objectEvent!.kind,position("after",source),position("after",source,true),source.objectEvent!.signature]))};
  }};
  markReplacedParagraphShapes(manifest, manifest.decisions);
  objectDecisions(manifest.decisions);
  bindNoteOutputCapabilities(manifest);
  buildDrawingRestoreProjections(manifest);
  buildMergeProjections(manifest);
  buildRestoreStyleProjections(manifest);
  buildWordFormatting(manifest, diffCharacters);
  buildTableGridProjections(manifest);
  projectWordFormatting(manifest, documentViews, headerFooter, note, changes, tables, language);
  const objectViews=(items:ComparisonDecision[],parentView?:ManifestFormattingView)=>{for(const decision of items){
    const view=[...documentViews,...headerFooter,...note].find(view=>view.comparisonDecisionId===decision.id)??parentView;
    objectViews(decision.children??[],view);
    if(!decision.objectEvents?.changed || !view)continue;
    if(view.kind==="unchanged")view.kind="changed";
    const allEvents=[...decision.objectEvents.before,...decision.objectEvents.after];
    (view as ManifestFormattingView & {objectLabels?:string[]}).objectLabels=[...(allEvents.some(ref=>ref.objectEvent!.kind!=="note")?[language==="en"?"Image or hyperlink change":"이미지·하이퍼링크 변경"]:[]),...(options.metadata&&allEvents.some(ref=>ref.objectEvent!.kind==="note")?[language==="en"?"Footnote or endnote reference change":"각주·미주 참조 변경"]:[])];
    if(view.tableIndex!==undefined){
      const table=tables[view.tableIndex];table.kind="changed";
      for(const side of ["before","after"] as const)for(const [r,row] of table[side].entries())for(const [c,cell]of row.entries()){
        const source=(cell as unknown as {source?:DocumentSourceReference}).source;
        if(source && decision[side].some(ref=>ref.part===source.part && source.path.every((value,index)=>ref.path[index]===value)))table[side+"Kinds" as "beforeKinds"|"afterKinds"][r][c]="changed";
      }
    }
    if(!changes.some(change=>change.beforeLocation===view.beforeLocation && change.afterLocation===view.afterLocation && change.kind!=="format"))changes.push({kind:"changed",section:view.section,location:view.afterLocation||view.beforeLocation,beforeLocation:view.beforeLocation,afterLocation:view.afterLocation,before:view.before,after:view.after,segments:view.segments});
  }};
  objectViews(manifest.decisions);
  const objectFormattingHistory=(items:ComparisonDecision[]):boolean=>items.some(decision=>decision.objectEvents?.drawingProperties.some(pair=>pair.families.length && pair.representation==="preserve-after-history") || objectFormattingHistory(decision.children??[]));
  const unsupportedObjectFormatting=(items:ComparisonDecision[]):boolean=>items.some(decision=>decision.objectEvents?.propertiesSupported===false || unsupportedObjectFormatting(decision.children??[]));
  const summary: WordCompareResult["summary"] = { added: 0, deleted: 0, changed: 0, format: 0, unchanged: 0, moved: 0 };
  for (const change of changes) {
    if (change.kind === "moved") continue;
    summary[change.kind] += 1;
  }
  const visibleViews = [...documentViews, ...headerFooter, ...note];
  summary.unchanged = visibleViews.filter((view) => view.kind === "unchanged" || view.kind === "comment").length
    + commentViews.filter((view) => view.kind === "unchanged").length;
  summary.moved = visibleViews.filter((view) => view.moved || view.kind === "moved").length;

  completeManifestCoverage(manifest);
  return {
    beforeName,
    afterName,
    manifest: freezeComparisonManifest(manifest),
    summary,
    changes,
    tables,
    views: { document: documentViews, headerFooter, note },
    warnings: [...new Set([...before.warnings, ...after.warnings, ...(unsupportedObjectFormatting(manifest.decisions)?[language==="en"?"Some formatting attached to images could not be compared. Review the original files alongside the result.":"이미지에 연결된 서식 일부는 비교하지 못했습니다. 원본 파일을 함께 확인해 주세요."]:[]), ...(options.formatting && Object.values(requested).some(enabled=>!enabled) ? [language === "en" ? "Excluded formatting groups are kept from the revised file." : "비교에서 제외한 서식 항목은 수정본 기준으로 유지됩니다."] : []), ...(before.fields?.length || after.fields?.length ? [language === "en" ? "Word fields use their stored values. Page numbers, dates and tables of contents are not recalculated." : "Word 필드는 저장된 값을 비교하며 쪽 번호·날짜·목차를 다시 계산하지 않습니다."] : []), ...(manifest.formattingExcluded.length ? [language === "en" ? "Some advanced formatting is kept from the revised file and is not included in tracked formatting changes." : "일부 고급 서식은 수정본 기준으로 유지되며 변경 추적 서식 비교에 포함되지 않습니다."] : []), ...((manifest.formattingScopes.some((scope) => scope.families.length && scope.afterFact.history) || objectFormattingHistory(manifest.decisions)) ? [language === "en" ? "Some formatting keeps the revised file’s existing revision history." : "일부 서식은 수정본에 있는 기존 변경 기록을 유지합니다."] : [])])],
  };
}

function compareRecordList(
  before: ComparisonRecord[],
  after: ComparisonRecord[],
  section: "headerFooter" | "note" | "comment",
  changes: WordDiffItem[],
  formatting: boolean,
  manifest: DocumentComparisonManifest,
) {
  const groups = alignDocumentSequence(before, after, { textOf: (item) => item.text, include:item=>Boolean(item.text.trim()) || Boolean(item.source?.opaqueSignature) || Boolean(item.paragraphs?.some(paragraph=>paragraph.source?.opaqueSignature)) });
  const decisions = groups.map((group, groupIndex) => {
    const left = group.beforeIndexes.map((index) => before[index]);
    const right = group.afterIndexes.map((index) => after[index]);
    const decision = decisionOf(left, right, group.moved, "paragraph", `${section}:${groupIndex}`);
    if (section === "comment") {
      decision.trackedRepresentation = "preserve-after";
      decision.trackedReason = "existing-comment-contract";
      decision.children = paragraphDecisions(left.flatMap((record) => record.paragraphs ?? []), right.flatMap((record) => record.paragraphs ?? []), `${decision.id}:comment`);
      for (const child of decision.children) {
        child.trackedRepresentation = "preserve-after";
        child.trackedReason = "existing-comment-contract";
      }
    }
    manifest.decisions.push(decision);
    return decision;
  });
  return groups.map((group, groupIndex) => compareRecord(
    combineRecords(group.beforeIndexes.map((index) => before[index])),
    combineRecords(group.afterIndexes.map((index) => after[index])),
    section,
    changes,
    formatting,
    group,
    decisions[groupIndex],
  ));
}
