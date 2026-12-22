import { reserveSafeFileName, SafeFileNameRegistry, type SafeFileName } from '../../utils/fileNameSafety.ts';
import type { GeneratorAttempt, GeneratorDownload, GeneratorLanguage, GeneratorManifestRow, GeneratorOutputMode, GeneratorPlan, GeneratorResult, GeneratorSelection, GeneratorSnapshot, GeneratorSource, GeneratorTemplate } from './types.ts';
import { GeneratorError, checkAbort, generatorErrorCode } from './errors.ts';
import { mapGeneratorRows } from './mapping.ts';
import { assignGeneratorNames, defaultGeneratorName, nameVariables, switchGeneratorNameExtension, type GeneratorNameExtension } from './names.ts';
import { createGeneratorStorage, type GeneratorStorage } from './storage.ts';
import { createGeneratorWorkerBridge, type GeneratorWorkerBridge } from './workerClient.ts';
import type { createIncrementalZipArchiveWriter } from '../../utils/zipArchive.ts';
import { createGeneratorManifest } from './manifest.ts';

export interface GeneratorPdfConversion {
  bytes: Uint8Array;
  fileName: string;
}
export interface GeneratorGenerateOptions {
  outputMode?: GeneratorOutputMode;
  pdfConverter?: (file: File, signal: AbortSignal, progress: (value: number) => void) => Promise<GeneratorPdfConversion>;
  releasePdfSession?: () => void;
  onProgress?: (progress: { phase: 'template' | 'pdf'; done: number; total: number; percent?: number }) => void;
}
interface ResultSet {
  attemptId: number;
  version: number;
  storage: GeneratorStorage;
  results: GeneratorResult[];
  manifest: GeneratorManifestRow[];
  urls: Set<string>;
  zip?: Blob;
}
export interface GeneratorClientDependencies {
  storageFactory?: () => Promise<GeneratorStorage>;
  workerFactory?: () => GeneratorWorkerBridge;
  zipWriterFactory?: typeof createIncrementalZipArchiveWriter;
}
const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
function isPdfBytes(bytes: Uint8Array): boolean {
  return PDF_SIGNATURE.every((byte, index) => bytes[index] === byte);
}
function pdfFileName(input: string): SafeFileName {
  try { return reserveSafeFileName(switchGeneratorNameExtension(input, 'docx', 'pdf'), new SafeFileNameRegistry()); }
  catch { throw new GeneratorError('INVALID_NAME'); }
}
export function createDocumentGeneratorClient(dependencies: GeneratorClientDependencies = {}) {
  const storageFactory = dependencies.storageFactory ?? createGeneratorStorage;
  const bridge = (dependencies.workerFactory ?? createGeneratorWorkerBridge)();
  const listeners = new Set<(snapshot: GeneratorSnapshot) => void>();
  let state: GeneratorSnapshot['state'] = 'idle';
  let sequence = 0;
  let sourceSequence = 0;
  let version = 0;
  let disposed = false;
  let current: ResultSet | undefined;
  let attempt: GeneratorAttempt | undefined;
  let plans = new WeakSet<GeneratorPlan>();
  const retired = new Set<ResultSet>();
  const looseUrls = new Set<string>();
  let active: { controller: AbortController; settled: Promise<void> } | undefined;

  function snapshot(): GeneratorSnapshot {
    return {
      state, version, resultAttemptId: current?.attemptId,
      results: current?.results.map(row => ({...row})) ?? [],
      attempt: attempt ? {...attempt, rows: attempt.rows.map(row => ({...row}))} : undefined,
      zip: current?.zip,
    };
  }
  function emit() { const value = snapshot(); for (const listener of listeners) listener(value); }
  function available() {
    if (disposed) throw new GeneratorError('DISPOSED');
    if (active) throw new GeneratorError('BUSY');
  }
  async function operation<T>(next: GeneratorSnapshot['state'], action: (signal: AbortSignal) => Promise<T>): Promise<T> {
    available();
    const controller = new AbortController();
    let settled!: () => void;
    const job = {controller, settled: new Promise<void>(resolve => { settled = resolve; })};
    active = job; state = next; emit();
    try { return await action(controller.signal); }
    finally {
      bridge.terminate();
      if (active === job) { active = undefined; state = disposed ? 'disposed' : 'idle'; }
      settled(); emit();
    }
  }
  function cancel() {
    if (!active) return;
    state = 'canceling';
    active.controller.abort(); bridge.terminate(); emit();
  }
  async function clearSet(set: ResultSet) {
    for (const url of set.urls) URL.revokeObjectURL(url);
    set.urls.clear(); set.zip = undefined;
    await set.storage.clear();
  }
  async function reset() {
    if (disposed) throw new GeneratorError('DISPOSED');
    cancel(); await active?.settled;
    const sets = [...retired, ...(current ? [current] : [])];
    current = undefined; retired.clear(); attempt = undefined; plans = new WeakSet(); version++;
    for (const url of looseUrls) URL.revokeObjectURL(url);
    looseUrls.clear(); emit();
    await Promise.all(sets.map(clearSet));
  }
  function validatePlan(plan: GeneratorPlan) { if (!plans.has(plan)) throw new GeneratorError('INVALID_SELECTION'); }
  async function inspect(file: File, signal: AbortSignal): Promise<GeneratorTemplate> {
    const buffer = await file.arrayBuffer(); checkAbort(signal);
    const result = await bridge.request({type: 'inspect', buffer}, signal);
    if (result.type !== 'inspect') throw new GeneratorError('DAMAGED_TEMPLATE');
    return {file, format: result.format ?? 'docx', variables: Object.freeze([...result.variables])};
  }
  async function render(plan: GeneratorPlan, rowId: string, signal: AbortSignal): Promise<Blob> {
    const row = plan.rows.find(candidate => candidate.id === rowId);
    if (!row || row.error || !row.fileName) throw new GeneratorError(row?.error ?? 'INVALID_SELECTION');
    const buffer = await plan.template.file.arrayBuffer(); checkAbort(signal);
    const result = await bridge.request({type: 'render', buffer, values: row.values}, signal);
    if (result.type !== 'render') throw new GeneratorError('GENERATION_FAILED');
    checkAbort(signal);
    const type = plan.template.format === 'hwpx'
      ? 'application/hwp+zip'
      : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    return new Blob([result.buffer], {type});
  }
  function download(blob: Blob, urls = looseUrls): GeneratorDownload {
    const url = URL.createObjectURL(blob); urls.add(url);
    return {blob, url, release() { if (urls.delete(url)) URL.revokeObjectURL(url); }};
  }

  return {
    snapshot,
    subscribe(listener: (value: GeneratorSnapshot) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    cancel,
    /** Mandatory on file replacement/unmount. Cancels, awaits pending writes, then clears every owned result. */
    reset,
    async loadSources(files: readonly File[]): Promise<GeneratorSource[]> {
      return operation('preparing', async signal => {
        const sources: GeneratorSource[] = [];
        for (const file of files) {
          const buffer = await file.arrayBuffer(); checkAbort(signal);
          const result = await bridge.request({type: 'parse', buffer, fileName: file.name}, signal);
          if (result.type !== 'parse') throw new GeneratorError('DAMAGED_DATA');
          sources.push({id: `source-${++sourceSequence}`, fileName: file.name, book: result.book});
        }
        return sources;
      });
    },
    inspectTemplate(file: File) { return operation('preparing', signal => inspect(file, signal)); },
    async prepare(file: File, selections: readonly GeneratorSelection[], pattern = defaultGeneratorName, extension?: GeneratorNameExtension): Promise<GeneratorPlan> {
      return operation('preparing', async signal => {
        const template = await inspect(file, signal);
        const variables = [...new Set([...template.variables, ...nameVariables(pattern)])];
        const rows = assignGeneratorNames(mapGeneratorRows(selections, variables), pattern, extension ?? template.format);
        const plan: GeneratorPlan = Object.freeze({template: Object.freeze(template), rows: Object.freeze(rows.map(row => Object.freeze({...row, values: Object.freeze({...row.values})})))});
        plans.add(plan); return plan;
      });
    },
    sample(plan: GeneratorPlan, rowId = plan.rows.find(row => !row.error)?.id ?? '') {
      validatePlan(plan);
      return operation('preparing', async signal => download(await render(plan, rowId, signal)));
    },
    async generate(plan: GeneratorPlan, options: GeneratorGenerateOptions = {}): Promise<GeneratorAttempt> {
      validatePlan(plan);
      const outputMode = options.outputMode ?? 'template';
      if (plan.template.format === 'hwpx' && outputMode !== 'template') throw new GeneratorError('UNSUPPORTED_TEMPLATE');
      if (outputMode !== 'template' && (!options.pdfConverter || plan.template.format !== 'docx')) throw new GeneratorError('GENERATION_FAILED');
      return operation('generating', async signal => {
        const id = ++sequence;
        const rows: GeneratorManifestRow[] = plan.rows.map(row => ({id: row.id, sourceId: row.sourceId, sourceFile: row.sourceFile, sheet: row.sheet, row: row.row,
          fileName: row.fileName ?? '', status: row.error ? 'failed' : 'not-started', error: row.error, bytes: 0}));
        attempt = {id, rows}; emit();
        let next: ResultSet | undefined;
        let committed = false;
        try {
          const storage = await storageFactory();
          next = {attemptId: id, version: version + 1, storage, results: [], manifest: rows, urls: new Set()};
          checkAbort(signal);
          attempt = {id, rows, storageKind: storage.kind, fallback: storage.fallback}; emit();
          for (let index = 0; index < plan.rows.length; index++) {
            const row = plan.rows[index]; const item = rows[index];
            checkAbort(signal);
            if (row.error) continue;
            const writtenKeys: string[] = [];
            let writing = false;
            try {
              const sourceBlob = await render(plan, row.id, signal);
              checkAbort(signal);
              const outputs: Array<{ key: string; fileName: SafeFileName; blob: Blob }> = [];
              if (outputMode === 'template' || outputMode === 'both') {
                outputs.push({ key: outputMode === 'both' ? `${row.id}.docx` : row.id, fileName: row.fileName!, blob: sourceBlob });
              }
              if (outputMode === 'pdf' || outputMode === 'both') {
                options.onProgress?.({phase: 'pdf', done: index, total: plan.rows.length});
                const sourceFile = new File([sourceBlob], row.fileName!, {type: sourceBlob.type});
                const converted = await options.pdfConverter!(sourceFile, signal, percent => options.onProgress?.({phase: 'pdf', done: index, total: plan.rows.length, percent}));
                checkAbort(signal);
                if (!isPdfBytes(converted.bytes)) throw new GeneratorError('GENERATION_FAILED');
                outputs.push({ key: `${row.id}.pdf`, fileName: pdfFileName(row.fileName!), blob: new Blob([converted.bytes], {type: 'application/pdf'}) });
              }
              writing = true;
              for (const output of outputs) {
                await next.storage.write(output.key, output.blob);
                writtenKeys.push(output.key);
                checkAbort(signal);
                if (attempt.id !== id || disposed) throw new GeneratorError('CANCELED');
              }
              if (!committed) {
                if (current) retired.add(current);
                current = next; version++; current.version = version; committed = true;
              }
              for (const output of outputs) {
                const result: GeneratorResult = {id: `${id}:${output.key}`, sourceId: row.sourceId, sourceFile: row.sourceFile, sheet: row.sheet, row: row.row, fileName: output.fileName, bytes: output.blob.size};
                next.results.push(result);
              }
              item.status = 'success'; item.bytes = outputs.reduce((total, output) => total + output.blob.size, 0);
              emit();
              options.onProgress?.({phase: 'template', done: index + 1, total: plan.rows.length});
            } catch (error) {
              for (const key of writtenKeys) await next.storage.remove(key);
              const code = signal.aborted ? 'CANCELED' : generatorErrorCode(error, writing ? 'STORAGE_WRITE' : 'GENERATION_FAILED');
              item.error = code; item.status = code === 'CANCELED' ? 'canceled' : 'failed';
              if (code === 'CANCELED') throw new GeneratorError(code);
              if (writing || code === 'STORAGE_LIMIT' || code === 'STORAGE_WRITE') break;
            }
          }
        } catch (error) {
          const code = signal.aborted ? 'CANCELED' : generatorErrorCode(error, 'STORAGE_WRITE');
          for (const row of rows) if (row.status === 'not-started') { row.error = code; if (code === 'CANCELED') row.status = 'canceled'; }
        } finally {
          if (outputMode !== 'template') options.releasePdfSession?.();
          if (next && !committed) await next.storage.clear();
          emit();
        }
        return {...attempt, rows: rows.map(row => ({...row}))};
      });
    },
    /** Invoke from the UI's post-commit effect after links from the old snapshot were removed. */
    async acknowledgeResults(committedVersion: number) {
      if (committedVersion !== version) return;
      const old = [...retired].filter(set => set.version < committedVersion);
      old.forEach(set => retired.delete(set));
      await Promise.all(old.map(clearSet));
    },
    async readResult(id: string): Promise<GeneratorDownload> {
      if (disposed) throw new GeneratorError('DISPOSED');
      const set = current;
      const result = set?.results.find(row => row.id === id);
      if (!set || !result) throw new GeneratorError('NO_RESULTS');
      const blob = await set.storage.read(id.slice(id.indexOf(':') + 1));
      if (current !== set || disposed) throw new GeneratorError('CANCELED');
      return download(blob, set.urls);
    },
    async exportZip(): Promise<GeneratorDownload> {
      return operation('exporting', async signal => {
        const set = current;
        if (!set || set.results.length < 2) throw new GeneratorError('NO_RESULTS');
        const [{BlobWriter}, {createIncrementalZipArchiveWriter}] = await Promise.all([import('@zip.js/zip.js'), import('../../utils/zipArchive.ts')]);
        checkAbort(signal);
        const sink = new BlobWriter('application/zip');
        const writer = (dependencies.zipWriterFactory ?? createIncrementalZipArchiveWriter)(sink, signal, {useWebWorkers: false});
        try {
          for (const result of set.results) {
            checkAbort(signal);
            const blob = await set.storage.read(result.id.slice(result.id.indexOf(':') + 1));
            checkAbort(signal);
            await writer.add(result.fileName, blob);
          }
          const blob = await writer.close() as Blob;
          checkAbort(signal);
          if (disposed || current !== set) throw new GeneratorError('CANCELED');
          set.zip = blob; emit();
          return download(blob, set.urls);
        } catch (error) {
          await writer.discard();
          throw new GeneratorError(signal.aborted ? 'CANCELED' : generatorErrorCode(error, 'EXPORT_FAILED'));
        }
      });
    },
    exportManifest(language: GeneratorLanguage, which: 'attempt' | 'results' = 'attempt') {
      return operation('exporting', async signal => {
        const rows = which === 'results' ? current?.manifest : attempt?.rows;
        if (!rows) throw new GeneratorError('NO_RESULTS');
        const blob = await createGeneratorManifest(rows, language);
        checkAbort(signal); return download(blob);
      });
    },
    async dispose() {
      if (disposed) return;
      disposed = true; cancel(); await active?.settled;
      bridge.terminate();
      for (const url of looseUrls) URL.revokeObjectURL(url);
      looseUrls.clear();
      const sets = [...retired, ...(current ? [current] : [])];
      current = undefined; retired.clear(); attempt = undefined; plans = new WeakSet(); state = 'disposed';
      await Promise.all(sets.map(clearSet)); emit(); listeners.clear();
    },
  };
}
