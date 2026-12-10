import type {ComparisonDecision,DocumentComparisonManifest,DocumentSourceReference} from './comparisonManifest.ts';
import { findSource, subtreeSources } from './manifestIndex.ts';
const W='{http://schemas.openxmlformats.org/wordprocessingml/2006/main}';
const empty=JSON.stringify([W+'gridCol',[],'',[]]);
function serializedAttributes(values:string[]|undefined):Array<[string,string]>|undefined{
 const element=values?.[0];if(element===undefined)return undefined;
 try{const parsed=JSON.parse(element) as unknown;if(!Array.isArray(parsed)||!Array.isArray(parsed[1]))return undefined;return parsed[1] as Array<[string,string]>;}catch{return undefined;}
}
function serializedInteger(values:string[]|undefined,minimum:number):number|undefined{
 const attributes=serializedAttributes(values);if(!attributes)return undefined;
 const value=attributes.find(([name])=>name===W+'val')?.[1];const number=Number(value);
 return value!==undefined&&Number.isInteger(number)&&number>=minimum?number:undefined;
}
/** Each row's real table-grid position (`gridBefore`, `gridSpan`, `vMerge`, `gridAfter`):
 *  `Map<gridColumn, tc>` per row, the same layout `compare.py` writes into the model. */
export function tableRowCellsByGridColumn(table:DocumentSourceReference|undefined,rows:DocumentSourceReference[],cellsOfRow:(row:DocumentSourceReference)=>DocumentSourceReference[]):Array<Map<number,DocumentSourceReference>>{
 const tblGridCount=table?.propertySnapshots?.tblGrid?.children.filter(child=>child.name===W+'gridCol').length??table?.normalizedProperties?.tblGrid?.supported?.[W+'gridCol']?.length??0;
 const activeMergeSpans=new Map<number,number>();
 const layout=rows.map(row=>{
  const gridBefore=serializedInteger(row.normalizedProperties?.trPr?.unsupported?.[W+'gridBefore'],0)??0;
  const gridAfter=serializedInteger(row.normalizedProperties?.trPr?.unsupported?.[W+'gridAfter'],0)??0;
  const cells=new Map<number,DocumentSourceReference>();let gridColumn=gridBefore;
  for(const cell of cellsOfRow(row)){
   const properties=cell.normalizedProperties?.tcPr;
   const explicitSpan=serializedInteger(properties?.supported?.[W+'gridSpan'],1);
   const merge=serializedAttributes(properties?.supported?.[W+'vMerge']);
   let span:number;
   if(!merge){span=explicitSpan??1;for(let covered=gridColumn;covered<gridColumn+span;covered++)activeMergeSpans.delete(covered);}
   else if(merge.some(([name,value])=>name===W+'val'&&value==='restart')){span=explicitSpan??1;for(let covered=gridColumn;covered<gridColumn+span;covered++)activeMergeSpans.delete(covered);activeMergeSpans.set(gridColumn,span);}
   else{span=explicitSpan??activeMergeSpans.get(gridColumn)??1;activeMergeSpans.set(gridColumn,span);}
   cells.set(gridColumn,cell);gridColumn+=span;
  }
  return {cells,width:gridColumn+gridAfter};
 });
 // A row wider than the explicit `<w:tblGrid>` cannot be laid on real columns: fail closed to
 // raw `<w:tc>` order, so no column beyond `tblGrid` is invented (as `compare.py` also does).
 if(tblGridCount>0&&layout.some(({width})=>width>tblGridCount))return rows.map(row=>new Map(cellsOfRow(row).map((cell,index)=>[index,cell] as [number,DocumentSourceReference])));
 return layout.map(({cells})=>cells);
}
export interface TableGridProjection {policy:'worklazy-table-grid-1';mode:'paired'|'before-unpaired'|'after-unpaired'|'after-history';beforeCount:number;afterCount:number;restore:Array<{side:'before'|'after';index:number;implicit:boolean}>;changed:boolean;supported:boolean;reason?:string}
const key=(ref:DocumentSourceReference)=>JSON.stringify([ref.part,ref.path]);
export function buildTableGridProjections(manifest:DocumentComparisonManifest){
 const visit=(items:ComparisonDecision[])=>{for(const decision of items){visit(decision.children??[]);if(decision.type!=='table'||decision.trackedRepresentation!=='revision'||!decision.before.length&&!decision.after.length)continue;
  const refs={before:findSource(manifest,'before',decision.before[0]??{part:'',path:[]}),after:findSource(manifest,'after',decision.after[0]??{part:'',path:[]})};
  const values=(side:'before'|'after')=>refs[side]?.normalizedProperties?.tblGrid?.supported[W+'gridCol']??[];
  const columns=(side:'before'|'after')=>refs[side]?.propertySnapshots?.tblGrid?.children.filter(child=>child.name===W+'gridCol')??[];
  const count=(side:'before'|'after')=>Math.max(columns(side).length,...(decision.columns??[]).map(pair=>(side==='before'?pair.beforeIndex:pair.afterIndex)===null?0:(side==='before'?pair.beforeIndex:pair.afterIndex)!+1),0);
  const beforeCount=count('before'),afterCount=count('after'),layout=manifest.formattingMask.effective.paragraph;
  const mode=!refs.before?'after-unpaired':!refs.after?'before-unpaired':'paired';
  const restore=Array.from({length:beforeCount},(_,index)=>{const pair=decision.columns?.find(pair=>pair.beforeIndex===index);const side:'before'|'after'=mode==='paired'&&!layout&&pair?.afterIndex!==null&&pair?.afterIndex!==undefined?'after':'before';const sourceIndex=side==='after'?pair!.afterIndex!:index;return {side,index:sourceIndex,implicit:sourceIndex>=columns(side).length};});
  let target=restore.map(entry=>values(entry.side)[entry.index]??empty),current=Array.from({length:afterCount},(_,index)=>values('after')[index]??empty);
  const footprint=(side:'before'|'after')=>(refs[side]?subtreeSources(manifest,side,refs[side]!):[]).flatMap(ref=>[...Object.entries(ref.normalizedProperties?.tcPr?.supported??{}).filter(([name])=>[W+'gridSpan',W+'vMerge'].includes(name)),...Object.entries(ref.normalizedProperties?.trPr?.unsupported??{}).filter(([name])=>[W+'gridBefore',W+'gridAfter'].includes(name))]);
  const structural=JSON.stringify(footprint('before'))!==JSON.stringify(footprint('after'))||decision.moved||beforeCount!==afterCount||(decision.columns??[]).some(pair=>pair.beforeIndex===null||pair.afterIndex===null||pair.beforeIndex!==pair.afterIndex);
  const history=!!refs.after?.normalizedProperties?.tblGrid?.history;
  const projection:TableGridProjection={policy:'worklazy-table-grid-1',mode,beforeCount,afterCount,restore,changed:mode==='paired'&&JSON.stringify(target)!==JSON.stringify(current),supported:true};
  if(mode==='paired'&&history&&!structural){projection.mode='after-history';projection.restore=Array.from({length:afterCount},(_,index)=>({side:'after' as const,index,implicit:index>=columns('after').length}));projection.changed=false;}
  if(mode==='paired'&&(projection.changed||structural)){
   const unsafe=history||!layout&&restore.some(entry=>entry.side==='before'&&!decision.columns?.some(pair=>pair.beforeIndex===entry.index&&pair.afterIndex===null))||(['before','after'] as const).some(side=>{
    const root=refs[side];if(root?.normalizedProperties?.tblGrid&&Object.keys(root.normalizedProperties.tblGrid.unsupported).length)return true;
    if((root?subtreeSources(manifest,side,root):[]).some(ref=>Object.entries(ref.normalizedProperties?.trPr?.unsupported??{}).some(([name,values])=>[W+'gridBefore',W+'gridAfter'].includes(name)&&values.some(value=>!JSON.parse(value)[1].some(([attribute,value]:[string,string])=>attribute===W+'val'&&value==='0')))))return true;
    return (root?subtreeSources(manifest,side,root):[]).some(ref=>Object.entries(ref.normalizedProperties?.tcPr?.supported??{}).some(([name,values])=>name===W+'vMerge'||name===W+'gridSpan'&&values.some(value=>!JSON.parse(value)[1].some(([attribute,value]:[string,string])=>attribute===W+'val'&&value==='1'))));
   });
   if(unsafe){projection.supported=false;projection.reason='unsupported-grid-geometry-or-history';}
  }
  decision.gridProjection=projection;
 }};visit(manifest.decisions);
}
