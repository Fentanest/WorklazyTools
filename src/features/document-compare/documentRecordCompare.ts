import type {
  WordCellComment,
  WordDiffItem,
  WordDocumentViewItem,
  WordRecordKind,
  WordViewKind,
} from "../word-compare/types";
import { alignDocumentSequence, alignSequence, type SequenceGroup } from "./documentAlignment.ts";
import type { ComparisonBlock, ComparisonModel, ComparisonOptions, ComparisonRecord } from "./documentComparison.ts";
import type { ComparisonDecision, DocumentComparisonManifest, ManifestRecord } from "./comparisonManifest.ts";
import { maskedSourceFormatting, normalizeFormattingMask } from "./formattingMask.ts";
import { findSource } from "./manifestIndex.ts";
import { diffCharacters, diffText } from "./documentTextDiff.ts";
import type { ManifestFormattingView } from "./wordFormatting.ts";

export function scopedMetadata(model: ComparisonModel, records: ComparisonRecord[], options: ComparisonOptions) {
  if (!options.metadata) return [];
  if (options.tables) return records;
  const tables = (model.sourceInventory ?? []).filter((source) => source.kind === "tbl");
  const included = (record: ManifestRecord) => !record.source || !tables.some((table) =>
    table.part === record.source!.part && table.path.every((index, depth) => record.source!.path[depth] === index));
  return records.filter(included).flatMap((record) => {
    if (!record.paragraphs?.length) return [record];
    const paragraphs = record.paragraphs.filter(included);
    if (paragraphs.length === record.paragraphs.length) return [record];
    if (!paragraphs.length) return [];
    const projected = combineRecords(paragraphs.map((item) => ({ ...item, format: (item as Partial<ComparisonRecord>).format ?? "", formatRuns: (item as Partial<ComparisonRecord>).formatRuns, location: record.location })))!;
    return [{ ...record, ...projected, paragraphs, rawText: paragraphs.map((item) => item.rawText ?? item.text).join("\n") }];
  });
}

export function scopedComparisonModel(model: ComparisonModel, options: ComparisonOptions): ComparisonModel {
  const masked = Boolean(model.sourceInventory) && Object.values(normalizeFormattingMask(options.formattingMask)).some(enabled => !enabled);
  const comments = scopedMetadata(model, model.comments ?? [], options).map(record => masked ? {...record,format:maskedSourceFormatting(model.sourceInventory!,record.source,normalizeFormattingMask(options.formattingMask)),formatRuns:undefined} : record);
  const byId = new Map(comments.filter((record) => record.commentId !== undefined).map((record) => [record.commentId!, record]));
  const knownIds = new Set((model.comments ?? []).flatMap((record) => record.commentId === undefined ? [] : [record.commentId]));
  const attached = (items: WordCellComment[] = []) => !options.metadata ? [] : items.flatMap((comment) => {
    const projected = byId.get(comment.id);
    return projected ? [{ ...comment, text: projected.text }] : knownIds.has(comment.id) ? [] : [{ ...comment }];
  });
  const record = <T extends { comments?: WordCellComment[] }>(item: T): T => {
    const source=item as T & {rawText?:string;paragraphs?:ManifestRecord[]};
    const unnumbered = model.sourceInventory && !normalizeFormattingMask(options.formattingMask).numbering
      ? source.rawText ?? source.paragraphs?.map(paragraph=>paragraph.rawText ?? paragraph.text).join("\n") : undefined;
    return {...item,...(unnumbered !== undefined ? {text:unnumbered} : {}),...(masked ? {format:"",formatRuns:undefined} : {}),comments:attached(item.comments)};
  };
  return { ...model, comments,
    headerFooter: scopedMetadata(model, model.headerFooter, options).map(record),
    notes: scopedMetadata(model, model.notes, options).map(record),
    blocks: model.blocks.map((block) => ({ ...record(block), ...(block.table ? { table: { ...block.table, grid: block.table.grid.map((row) => row.map(record)) } } : {}) })),
  };
}

/** Paragraph groups the tracked DOCX records as the whole original deleted and the whole
 * revision inserted, decided before any run-level projection so none is attached to them.
 * Run-level revisions exist only for 1:1, 1:2 (split) and 2:1 (merge) groups, and only for
 * paragraphs without opaque content (fields, text boxes, unsupported objects) that changed.
 * Paragraphs nested under a moved or regrouped container keep the container's own path. */
export function markReplacedParagraphShapes(manifest: DocumentComparisonManifest, decisions: ComparisonDecision[], unsafe = false) {
  for (const decision of decisions) {
    // A wholly inserted or deleted block copies its content verbatim; a moved or reshaped one cannot carry replacements.
    markReplacedParagraphShapes(manifest, decision.children ?? [], unsafe || decision.moved || (decision.before.length > 0 && decision.after.length > 0 && (decision.before.length !== 1 || decision.after.length !== 1)));
    if (unsafe || decision.type !== "paragraph" || decision.trackedRepresentation !== "revision" || (!decision.before.length && !decision.after.length)) continue;
    const shape = `${decision.before.length}:${decision.after.length}`;
    if (decision.before.length && decision.after.length && shape !== "1:1" && shape !== "1:2" && shape !== "2:1") {
      decision.trackedRepresentation = "replace";
      decision.trackedReason = "paragraph-shape";
      continue;
    }
    const sources = [...decision.before.map((ref) => findSource(manifest, "before", ref)), ...decision.after.map((ref) => findSource(manifest, "after", ref))];
    if (!sources.some((source) => source?.opaqueSignature && !source.objectEventsSupported)) continue;
    const before = decision.before.length === 1 ? findSource(manifest, "before", decision.before[0]) : undefined;
    const after = decision.after.length === 1 ? findSource(manifest, "after", decision.after[0]) : undefined;
    if (before && after && !decision.moved && before.rawText === after.rawText && before.copySignature === after.copySignature && before.opaqueSignature === after.opaqueSignature) continue;
    decision.trackedRepresentation = "replace";
    decision.trackedReason = "opaque-content";
  }
}

export function decisionOf(before: ManifestRecord[], after: ManifestRecord[], moved = false, type: ComparisonDecision["type"] = "paragraph", context = "paragraph"): ComparisonDecision {
  const beforeText = before.map((record) => record.rawText ?? record.text).join("\n");
  const afterText = after.map((record) => record.rawText ?? record.text).join("\n");
  let splitSlices: Array<[number, number]> | undefined;
  const comparisons = [{ before: beforeText, after: afterText, segments: diffText(beforeText, afterText) }];
  // Paragraph-break revisions use synthetic text slices. Their text decisions
  // are fixed here too, so the XML emitter never chooses a second alignment.
  if (before.length === 1 && after.length === 2) {
    const a = Array.from(beforeText);
    const tail = Array.from(after[1].rawText ?? after[1].text);
    let suffix = 0;
    while (suffix < a.length && suffix < tail.length && a[a.length - 1 - suffix] === tail[tail.length - 1 - suffix]) suffix++;
    const boundary = a.length - suffix;
    splitSlices = [[0, boundary], [boundary, a.length]];
    for (const [old, next] of [[a.slice(0, boundary).join(""), after[0].rawText ?? after[0].text], [a.slice(boundary).join(""), tail.join("")]]) {
      comparisons.push({ before: old, after: next, segments: diffText(old, next) });
    }
  } else if (before.length === 2 && after.length === 1) {
    const old = before.map((record) => record.rawText ?? record.text).join("");
    comparisons.push({ before: old, after: afterText, segments: diffText(old, afterText) });
  }
  return {
    comparisons,
    splitSlices,
    trackedRepresentation: "revision",
    id: [...before, ...after].some((record) => record.source)
      // XML position identifies a source within its side; property facts would only bloat every derived id.
      ? JSON.stringify([type, before.map((record) => record.source ? [record.source.part, record.source.path, record.source.kind] : null), after.map((record) => record.source ? [record.source.part, record.source.path, record.source.kind] : null)])
      : `source-less:${type}:${context}`,
    type, before: before.flatMap((record) => record.source ? [record.source] : []),
    after: after.flatMap((record) => record.source ? [record.source] : []), moved,
    segments: diffText(before.map((record) => record.text).join("\n"), after.map((record) => record.text).join("\n")),
    textSegments: diffText(beforeText, afterText), beforeText, afterText,
  };
}

export function paragraphDecisions(before: ManifestRecord[], after: ManifestRecord[], context: string): ComparisonDecision[] {
  return alignDocumentSequence(before, after, { textOf: (record) => record.text, include:record=>Boolean(record.text.trim()) || Boolean(record.source?.opaqueSignature) }).map((group, index) => decisionOf(
    group.beforeIndexes.map((index) => before[index]), group.afterIndexes.map((index) => after[index]), group.moved, "paragraph", `${context}:${index}`,
  ));
}

export function combineRecords(records: Array<Pick<ComparisonRecord, "text" | "format" | "formatRuns" | "location" | "comments" | "pageNumber"> | ComparisonBlock>) {
  if (!records.length) return undefined;
  const first = records[0];
  const last = records[records.length - 1];
  const formatRuns = records.every((record) => record.formatRuns)
    ? records.flatMap((record, index) => [
      ...(index ? [{ text: "\n", style: "__paragraph-break__" }] : []),
      ...record.formatRuns!,
    ])
    : undefined;
  return {
    text: records.map((record) => record.text).join("\n"),
    format: records.map((record) => record.format).join("||paragraph-break||"),
    formatRuns,
    location: first.location === last.location ? first.location : `${first.location}~${last.location}`,
    comments: records.flatMap((record) => record.comments ?? []),
    pageNumber: first.pageNumber,
  };
}

export function compareRecord(
  before: ComparisonRecord | undefined,
  after: ComparisonRecord | undefined,
  section: Exclude<WordRecordKind, "table">,
  changes: WordDiffItem[],
  formatting: boolean,
  group?: SequenceGroup,
  decision?: ComparisonDecision,
): ManifestFormattingView {
  const beforeText = before?.text ?? "";
  const afterText = after?.text ?? "";
  const comments = compareComments(before?.comments ?? [], after?.comments ?? []);
  const moved = group?.moved === true;
  const baseKind: WordViewKind = !before
    ? "added"
    : !after
      ? "deleted"
      : beforeText !== afterText
        ? "changed"
        : !comments.every((comment) => comment.kind === "unchanged")
          ? "comment"
          : formatting && before.format !== after.format
            ? "format"
            : "unchanged";
  const kind: WordViewKind = moved && baseKind === "unchanged" ? "moved" : baseKind;
  const segments = decision?.segments ?? diffText(beforeText, afterText);
  const beforePage = before?.pageNumber;
  const afterPage = after?.pageNumber;
  const pageNumber = afterPage ?? beforePage;
  const pageFields = {
    ...(beforePage !== undefined ? { beforePage } : {}),
    ...(afterPage !== undefined ? { afterPage } : {}),
    ...(pageNumber !== undefined ? { pageNumber } : {}),
  };
  if (kind !== "unchanged" && kind !== "comment") {
    changes.push({
      kind,
      section,
      location: after?.location || before?.location || "",
      beforeLocation: before?.location ?? "",
      afterLocation: after?.location ?? "",
      before: beforeText,
      after: afterText,
      segments,
      moved,
      ...pageFields,
    });
    if (baseKind === "changed" && formatting) {
      changes.push(...inlineFormattingChanges(before, after, section));
    }
  }
  return {
    comparisonDecisionId: decision?.id,
    kind,
    section,
    blockType: "paragraph",
    beforeLocation: before?.location ?? "",
    afterLocation: after?.location ?? "",
    before: beforeText,
    after: afterText,
    segments,
    comments,
    moved,
    ...pageFields,
  };
}

export function inlineFormattingChanges(
  before: ComparisonRecord | undefined,
  after: ComparisonRecord | undefined,
  section: Exclude<WordRecordKind, "table">,
): WordDiffItem[] {
  if (!before?.formatRuns || !after?.formatRuns) return [];
  const beforeStyles = expandedStyles(before.text, before.formatRuns);
  const afterStyles = expandedStyles(after.text, after.formatRuns);
  if (!beforeStyles || !afterStyles) return [];

  const result: WordDiffItem[] = [];
  let beforeIndex = 0;
  let afterIndex = 0;
  for (const segment of diffCharacters(before.text, after.text)) {
    const characters = Array.from(segment.text);
    if (segment.type === "equal") {
      let start = -1;
      for (let index = 0; index <= characters.length; index += 1) {
        const changed = index < characters.length
          && beforeStyles[beforeIndex + index] !== afterStyles[afterIndex + index];
        if (changed && start < 0) start = index;
        if ((!changed || index === characters.length) && start >= 0) {
          const text = characters.slice(start, index).join("");
          result.push({
            kind: "format",
            section,
            location: after.location || before.location,
            beforeLocation: before.location,
            afterLocation: after.location,
            before: text,
            after: text,
            segments: [{ type: "equal", text }],
          });
          start = -1;
        }
      }
      beforeIndex += characters.length;
      afterIndex += characters.length;
    } else if (segment.type === "deleted") {
      beforeIndex += characters.length;
    } else {
      afterIndex += characters.length;
    }
  }
  return result;
}

export function expandedStyles(text: string, runs: Array<{ text: string; style: string }>) {
  if (runs.map((run) => run.text).join("") !== text) return undefined;
  return runs.flatMap((run) => Array.from(run.text, () => run.style));
}

export function compareComments(before: WordCellComment[], after: WordCellComment[]): WordDocumentViewItem["comments"] {
  return alignSequence(before, after, (comment) => `${comment.author}\0${comment.text}`).map((pair) => {
    const left = pair.beforeIndex === null ? undefined : before[pair.beforeIndex];
    const right = pair.afterIndex === null ? undefined : after[pair.afterIndex];
    const kind: "added" | "deleted" | "changed" | "unchanged" = !left ? "added" : !right ? "deleted" : left.author !== right.author || left.text !== right.text ? "changed" : "unchanged";
    return {
      kind,
      beforeId: left?.id ?? "",
      afterId: right?.id ?? "",
      beforeAuthor: left?.author ?? "",
      afterAuthor: right?.author ?? "",
      before: left?.text ?? "",
      after: right?.text ?? "",
      segments: diffText(left?.text ?? "", right?.text ?? ""),
    };
  });
}
