export type TableStory = "body" | "header" | "footer";

/** One step of the rhwp cell path. Table-addressing steps carry only `controlIndex`; cell steps add the cell and paragraph. */
export interface TablePathStep {
  controlIndex: number;
  cellIndex?: number;
  cellParaIndex?: number;
}

export interface CellPathStep {
  controlIndex: number;
  cellIndex: number;
  cellParaIndex: number;
}

/** One step of the rhwp container walk (`getControlCodes`), which also names the
 * container kind (`area`) that the step addresses. */
export interface ControlPathStep {
  controlIndex: number;
  cellIndex?: number;
  cellParaIndex?: number;
  area?: string;
  applyTo?: number;
}

export interface ControlWalkEntry {
  kind: string;
  section: number;
  para: number;
  path: ControlPathStep[];
  control?: number;
}

export interface ContainerNumbering {
  textBox: Map<string, number>;
  figureCaption: Map<string, number>;
}

export type CompareStage = "open" | "structure" | "compare";

export class StructureReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StructureReadError";
  }
}

export class CompareStageError extends Error {
  readonly stage: CompareStage;
  readonly file?: string;
  readonly original: unknown;
  constructor(stage: CompareStage, file: string | undefined, original: unknown) {
    super(original instanceof Error ? original.message : String(original ?? ""));
    this.name = "CompareStageError";
    this.stage = stage;
    this.file = file;
    this.original = original;
  }
}

export function asStageError(stage: CompareStage, file: string | undefined, error: unknown) {
  return error instanceof CompareStageError ? error : new CompareStageError(stage, file, error);
}

export function cleanText(value: string) {
  return String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffc]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function representativeOffsets(length: number) {
  if (length <= 0) return [];
  if (length <= 64) return Array.from({ length }, (_, index) => index);
  return Array.from(new Set(Array.from({ length: 32 }, (_, index) => Math.min(length - 1, Math.round((index / 31) * (length - 1))))));
}

export function stableStringify(value: unknown) {
  return JSON.stringify(sortValue(value));
}

export function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => [key, sortValue(item)]));
  return value;
}

export function safeJson<T>(value: string, fallback: T): T {
  try { return JSON.parse(value) as T; } catch { return fallback; }
}

export function storyStepIndex(path: ControlPathStep[]) {
  return path.findIndex((step) => step.area === "header" || step.area === "footer");
}

/** The story a path belongs to: the first header/footer step anywhere in it,
 * because a header/footer can also sit inside a table cell (`cell>header`). */
export function storyOfPath(path: ControlPathStep[]): TableStory {
  const index = storyStepIndex(path);
  if (index < 0) return "body";
  return path[index].area === "footer" ? "footer" : "header";
}

export function includedByOptions(path: ControlPathStep[], options: { tables: boolean; metadata: boolean }) {
  if (!options.tables && path.some((step) => step.area === "cell")) return false;
  if (!options.metadata && path.some((step) => step.area === "header" || step.area === "footer" || step.area === "footnote" || step.area === "endnote")) return false;
  return true;
}

export function stepWithDefinedAddress(step: ControlPathStep): TablePathStep {
  const value: TablePathStep = { controlIndex: step.controlIndex };
  if (step.cellIndex !== undefined) value.cellIndex = step.cellIndex;
  if (step.cellParaIndex !== undefined) value.cellParaIndex = step.cellParaIndex;
  return value;
}

/** The table address the container walk implies, using only the three address
 * values rhwp's path API keeps (controlIndex, cellIndex, cellParaIndex). */
export function tableIndexKey(section: number, para: number, path: ControlPathStep[], control: number | undefined) {
  if (typeof control !== "number" || !Number.isFinite(control)) return undefined;
  const steps: TablePathStep[] = path.map((step) => stepWithDefinedAddress(step));
  return `${section}|${para}|${JSON.stringify([...steps, { controlIndex: control }])}`;
}

export function addressableStep(step: ControlPathStep, errorMessage: string): CellPathStep {
  if (![step.controlIndex, step.cellIndex, step.cellParaIndex].every((value) => typeof value === "number" && Number.isFinite(value))) {
    throw new StructureReadError(errorMessage);
  }
  return { controlIndex: step.controlIndex, cellIndex: step.cellIndex!, cellParaIndex: step.cellParaIndex! };
}

export function addressablePath(path: ControlPathStep[], errorMessage: string): CellPathStep[] {
  return path.map((step) => addressableStep(step, errorMessage));
}

export function containerIdentity(section: number, para: number, path: ControlPathStep[], index: number) {
  const prefix = path.slice(0, index).map((step) => stepWithDefinedAddress(step));
  return `${section}|${para}|${JSON.stringify(prefix)}|${path[index].controlIndex}|${path[index].cellIndex ?? 0}`;
}

/** Every container step except the paragraph's own container (`exclude`) and the
 * story step, which the location already names. */
export function paragraphContextIndices(path: ControlPathStep[], exclude: number) {
  const storyIndex = storyStepIndex(path);
  const indices: number[] = [];
  for (let index = 0; index < path.length; index += 1) {
    if (index === exclude || index === storyIndex) continue;
    indices.push(index);
  }
  return indices;
}

export function noteGroupKey(entry: ControlWalkEntry, path: ControlPathStep[]) {
  const last = path[path.length - 1];
  return `${entry.section}|${entry.para}|${JSON.stringify(path.slice(0, -1).map((step) => stepWithDefinedAddress(step)))}|${last.controlIndex}|${last.area}`;
}

/** A table below a footnote/endnote step, or below a shape caption, has no
 * public path address; it is skipped with a visible warning instead of reading
 * some other table. */
export function isUnreadableTablePath(entry: ControlWalkEntry, path: ControlPathStep[], tableKeys: Set<string>) {
  if (path.some((step) => step.area === "footnote" || step.area === "endnote")) return true;
  return path.some((step, index) => {
    if (step.area !== "caption" || step.cellIndex !== 65534) return false;
    const owner = tableIndexKey(entry.section, entry.para, path.slice(0, index), step.controlIndex);
    return !owner || !tableKeys.has(owner);
  });
}

export function isTableCaption(section: number, para: number, path: ControlPathStep[], walkTableStories: Map<string, TableStory>) {
  const ownerKey = tableIndexKey(section, para, path.slice(0, -1), path[path.length - 1].controlIndex);
  return Boolean(ownerKey && walkTableStories.has(ownerKey));
}

export function buildWalkNumbering(walk: ControlWalkEntry[], walkTableStories: Map<string, TableStory>, paragraphStartKind: string): ContainerNumbering {
  const textBox = new Map<string, number>();
  const figureCaption = new Map<string, number>();
  const textBoxCounters: Record<TableStory, number> = { body: 0, header: 0, footer: 0 };
  const captionCounters: Record<TableStory, number> = { body: 0, header: 0, footer: 0 };
  for (const entry of walk) {
    if (entry.kind !== paragraphStartKind) continue;
    const story = storyOfPath(entry.path);
    entry.path.forEach((step, index) => {
      if (step.area !== "textBox" && step.area !== "caption") return;
      const identity = containerIdentity(entry.section, entry.para, entry.path, index);
      if (step.area === "textBox") {
        if (textBox.has(identity)) return;
        textBoxCounters[story] += 1;
        textBox.set(identity, textBoxCounters[story]);
        return;
      }
      if (figureCaption.has(identity)) return;
      const ownerKey = tableIndexKey(entry.section, entry.para, entry.path.slice(0, index), step.controlIndex);
      if (ownerKey && walkTableStories.has(ownerKey)) return;
      captionCounters[story] += 1;
      figureCaption.set(identity, captionCounters[story]);
    });
  }
  return { textBox, figureCaption };
}

/** rhwp v0.9.2 (and main) `src/document_core/commands/footnote_ops.rs:815-818`
 * `note_info_json` escapes only `\` and `"` in this response and leaves raw
 * control characters (tab U+0009 and friends) inside the JSON strings, so a
 * plain `JSON.parse` fails with "Bad control character in string literal".
 * Repair exactly that known defect, losslessly: only raw U+0000–U+001F inside
 * string literals become \uXXXX; characters outside strings and existing
 * escapes are untouched. Once upstream escapes control characters, remove this
 * and go back to `parseJson`. Do not use it for other rhwp responses. */
export function parseRhwpNoteInfo(response: string, errorMessage: string) {
  let repaired = "";
  let inString = false;
  for (let index = 0; index < response.length; index += 1) {
    const char = response[index];
    if (!inString) {
      if (char === "\"") inString = true;
      repaired += char;
      continue;
    }
    if (char === "\\") {
      repaired += char;
      if (index + 1 < response.length) {
        index += 1;
        repaired += response[index];
      }
      continue;
    }
    if (char === "\"") {
      inString = false;
      repaired += char;
      continue;
    }
    const code = char.charCodeAt(0);
    if (code <= 0x1f) {
      repaired += `\\u${code.toString(16).padStart(4, "0")}`;
      continue;
    }
    repaired += char;
  }
  try {
    return JSON.parse(repaired) as { ok?: boolean; number?: number; texts?: string[]; paraCount?: number };
  } catch {
    throw new StructureReadError(errorMessage);
  }
}
