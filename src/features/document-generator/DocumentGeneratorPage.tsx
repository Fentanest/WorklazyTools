import { ToolIntro } from "../../components/ToolIntro";
import { acceptsFile } from "../../app/fileAccepts";
import { openInIsolatedTool } from "../../app/openInIsolatedTool";
import { withSiteBasePath } from "../../app/siteBasePath";
import { useHandoffReceiver } from "../../app/useHandoffReceiver";
import { clearUnsavedWork, setUnsavedWork, useUnsavedWorkGuard } from "../../app/toolState";
import type { DeliveryResult, IntakeContext } from "../../app/memoryHandoff";
import { localizedPath } from "../../i18n/languages";
import { Download, FileOutput, FileText, Package, Play, RotateCcw, Sparkles, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useMemoryHandoff } from "../../components/AppShell";
import { OperationProgress } from '../../components/OperationProgress';
import { PostActionRetentionBar } from '../../components/PostActionRetentionBar';
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { FileDropZone, PageHeader, PrimaryButton, formatBytes } from '../../components/ui';
import { Button } from '../../components/ui/button';
import { UtilityField, UtilityInput, UtilityNotice, UtilityPage, UtilitySectionCard, UtilitySelect } from '../../components/UtilitySurface';
import { useOperationProgress } from '../../hooks/useOperationProgress';
import { createDocumentGeneratorClient } from './client';
import { GeneratorError, generatorMessage } from './errors';
import { generatorExtraCopyFor } from './extraCopy';
import { buildLivePreview, previewVariables, type LivePreviewResult, type LivePreviewSelection } from './livePreview';
import { switchGeneratorNameExtension } from './names';
import { createSampleGeneratorSet, createSampleHwpxGeneratorSet, createSampleHwpxTemplate } from './sampleSet';
import type { GeneratorDownload, GeneratorFormatOptions, GeneratorPlan, GeneratorResult, GeneratorSelection, GeneratorSnapshot, GeneratorSource, GeneratorTemplateFormat } from './types';

const DATA_ACCEPT = '.xlsx,.xlsm,.xls,.xlsb,.csv,.ods,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,application/vnd.ms-excel.sheet.macroEnabled.12,application/vnd.ms-excel.sheet.binary.macroEnabled.12,text/csv,application/vnd.oasis.opendocument.spreadsheet';
const TEMPLATE_ACCEPT = '.docx,.hwpx,.hwp,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/hwp+zip,application/x-hwp';
const PDF_HANDOFF_MAX = 20;
const PDF_HANDOFF_PATH = '/tools/pdf-converter/document-to-pdf/';
type SelectionDraft = { sheetName: string; headerRow: number; variableColumns: Record<string, number>; explicitUnmapped: string[] };
type LooseT = (key: string, options?: Record<string, unknown>) => string;

export function DocumentGeneratorPage() {
  const { t: ht } = useTranslation("common");
  const intakeRoot = useRef<HTMLDivElement>(null);
  const intakeGeneration = useRef(0);
  const intakeMount = useRef(0);
  useEffect(() => { const mount = ++intakeMount.current; return () => { queueMicrotask(() => { if (mount === intakeMount.current) intakeGeneration.current++; }); }; }, []);
  const { t, i18n } = useTranslation(['features', 'common']);
  const tr = t as unknown as LooseT;
  const language = i18n.language.startsWith('en') ? 'en' : 'ko';
  const copy = generatorExtraCopyFor(language);
  const handoffSender = useMemoryHandoff();
  const clientRef = useRef<ReturnType<typeof createDocumentGeneratorClient> | null>(null);
  if (!clientRef.current) clientRef.current = createDocumentGeneratorClient();
  const client = clientRef.current;
  const pendingHandoff = useRef<{ client: typeof client; signal: AbortSignal } | null>(null);
  const clientMount = useRef(0);
  const patternInputRef = useRef<HTMLInputElement>(null);
  const patternSelection = useRef<{ start: number; end: number } | null>(null);
  const pendingCaret = useRef<number | undefined>(undefined);
  const pastedTableCount = useRef(0);
  const [snapshot, setSnapshot] = useState<GeneratorSnapshot>(() => client.snapshot());
  const [dataFiles, setDataFiles] = useState<File[]>([]);
  const [templateFile, setTemplateFile] = useState<File>();
  const [templateFormat, setTemplateFormat] = useState<GeneratorTemplateFormat>('docx');
  const [templateVariables, setTemplateVariables] = useState<readonly string[]>([]);
  const [legacyHwpFile, setLegacyHwpFile] = useState<File>();
  const [tsvText, setTsvText] = useState('');
  const [skipEmptyRows, setSkipEmptyRows] = useState(true);
  const [thousandsSeparator, setThousandsSeparator] = useState(false);
  const [excelDate, setExcelDate] = useState(false);
  const [sources, setSources] = useState<GeneratorSource[]>([]);
  const [sourceFailures, setSourceFailures] = useState<Array<{ index: number; code: string }>>([]);
  const [drafts, setDrafts] = useState<Record<string, SelectionDraft>>({});
  const [namePattern, setNamePattern] = useState('document-{file}-{row}.docx');
  const [plan, setPlan] = useState<GeneratorPlan>();
  const [sampleRow, setSampleRow] = useState('');
  const [sample, setSample] = useState<GeneratorDownload>();
  const [zip, setZip] = useState<GeneratorDownload>();
  const [zipAttemptId, setZipAttemptId] = useState<number>();
  const [message, setMessage] = useState('');
  const [liveMessage, setLiveMessage] = useState('');
  const [pending, setPending] = useState(false);
  const operation = useOperationProgress();

  const mappedVariables = useMemo(() => safePreviewVariables(previewVariables, templateVariables, namePattern), [namePattern, templateVariables]);
  const formatOptions = useMemo<GeneratorFormatOptions>(() => ({ skipEmptyRows, thousandsSeparator, excelDate }), [skipEmptyRows, thousandsSeparator, excelDate]);

  const releaseDownload = useCallback((value?: GeneratorDownload) => value?.release(), []);
  useEffect(() => client.subscribe(value => {
    if (clientRef.current === client) setSnapshot(value);
  }), [client]);
  useEffect(() => () => { releaseDownload(sample); }, [releaseDownload, sample]);
  useEffect(() => () => { releaseDownload(zip); }, [releaseDownload, zip]);
  useEffect(() => {
    const mount = ++clientMount.current;
    return () => { queueMicrotask(() => { if (clientMount.current === mount) void client.dispose(); }); };
  }, [client]);
  useEffect(() => { if (snapshot.results.length) void client.acknowledgeResults(snapshot.version); }, [client, snapshot.results.length, snapshot.version]);
  useEffect(() => {
    if (!zip || zipAttemptId === snapshot.resultAttemptId) return;
    releaseDownload(zip); setZip(undefined); setZipAttemptId(undefined);
  }, [releaseDownload, snapshot.resultAttemptId, zip, zipAttemptId]);
  useEffect(() => {
    if (operation.status !== 'running' || !snapshot.attempt?.rows.length) return;
    const done = snapshot.attempt.rows.filter(row => row.status !== 'not-started').length;
    operation.update(Math.max(1, Math.round(done / snapshot.attempt.rows.length * 99)), tr('features:documentGenerator.progress.rows', {done, total:snapshot.attempt.rows.length}));
  }, [operation.status, operation.update, snapshot.attempt, tr]);
  useEffect(() => {
    if (pendingCaret.current === undefined) return;
    const input = patternInputRef.current;
    if (input) {
      input.focus();
      input.setSelectionRange(pendingCaret.current, pendingCaret.current);
      patternSelection.current = { start: pendingCaret.current, end: pendingCaret.current };
    }
    pendingCaret.current = undefined;
  }, [namePattern]);

  const busy = pending || snapshot.state !== 'idle';
  const errorText = (error: unknown) => generatorMessage(error instanceof GeneratorError ? error.code : 'GENERATION_FAILED', language);
  const clearPrepared = () => { setPlan(undefined); setSampleRow(''); releaseDownload(sample); setSample(undefined); };

  const columnsFor = useCallback((source: GeneratorSource, draft: Pick<SelectionDraft, 'sheetName' | 'headerRow'>) => {
    const sheet = source.book.sheets.find(item => item.name === draft.sheetName);
    if (!sheet) return [];
    const cells = new Map(sheet.cells.filter(cell => cell.row === draft.headerRow).map(cell => [cell.column, cell]));
    return Array.from({length: sheet.columnCount}, (_, index) => {
      const column = index + 1; const cell = cells.get(column);
      const display = cell?.displayValue ?? (cell?.value == null ? '' : String(cell.value));
      return {column, display};
    });
  }, []);

  const makeDraft = useCallback((source: GeneratorSource, sheetName = source.book.sheets[0]?.name ?? '', headerRow = 1, variables: readonly string[] = mappedVariables): SelectionDraft => {
    const base = {sheetName, headerRow, variableColumns: {} as Record<string, number>, explicitUnmapped: [] as string[]};
    const columns = columnsFor(source, base);
    return {...base, variableColumns: autoColumns(columns, variables, base.explicitUnmapped)};
  }, [columnsFor, mappedVariables]);

  const remapDrafts = useCallback((current: Record<string, SelectionDraft>, sourceList: readonly GeneratorSource[], variables: readonly string[]) => {
    let changed = false;
    const next = {...current};
    for (const source of sourceList) {
      const draft = current[source.id];
      if (!draft) continue;
      const columns = columnsFor(source, draft);
      const validColumn = (column: number | undefined) => Number.isInteger(column) && (column as number) >= 1 && (column as number) <= columns.length;
      const explicitUnmapped = draft.explicitUnmapped.filter(variable => variables.includes(variable));
      const variableColumns: Record<string, number> = {};
      const auto = autoColumns(columns, variables, explicitUnmapped);
      for (const variable of variables) {
        const existing = draft.variableColumns[variable];
        if (validColumn(existing)) variableColumns[variable] = existing;
        else if (Object.prototype.hasOwnProperty.call(auto, variable)) variableColumns[variable] = auto[variable];
      }
      const previousKeys = Object.keys(draft.variableColumns);
      const nextKeys = Object.keys(variableColumns);
      const mappingChanged = previousKeys.length !== nextKeys.length || nextKeys.some(key => variableColumns[key] !== draft.variableColumns[key]);
      const unmappedChanged = explicitUnmapped.length !== draft.explicitUnmapped.length || explicitUnmapped.some((value, index) => value !== draft.explicitUnmapped[index]);
      if (mappingChanged || unmappedChanged) {
        next[source.id] = {...draft, variableColumns, explicitUnmapped};
        changed = true;
      }
    }
    return changed ? next : current;
  }, [columnsFor]);

  const updateNamePattern = (next: string) => {
    setNamePattern(next);
    clearPrepared();
    const variables = safePreviewVariables(previewVariables, templateVariables, next);
    setDrafts(current => remapDrafts(current, sources, variables));
  };

  const rememberPatternSelection = () => {
    const input = patternInputRef.current;
    if (input) patternSelection.current = { start: input.selectionStart ?? input.value.length, end: input.selectionEnd ?? input.value.length };
  };

  const insertPatternToken = (token: string) => {
    const current = namePattern;
    const selection = patternSelection.current ?? { start: current.length, end: current.length };
    const start = Math.max(0, Math.min(selection.start, current.length));
    const end = Math.max(start, Math.min(selection.end, current.length));
    const next = current.slice(0, start) + token + current.slice(end);
    const caret = start + token.length;
    pendingCaret.current = caret;
    patternSelection.current = { start: caret, end: caret };
    updateNamePattern(next);
  };

  const replaceData = async (files: File[], context?: IntakeContext): Promise<File[]> => {
    const generation = ++intakeGeneration.current;
    const currentIntake = () => generation === intakeGeneration.current && !context?.signal.aborted;
    if (busy) return []; setPending(true); setMessage(''); setLiveMessage(''); clearPrepared(); releaseDownload(zip); setZip(undefined); setZipAttemptId(undefined);
    try {
      await client.reset();
      if (!currentIntake()) return [];
      const retained = new Map(dataFiles.map((file, index) => [file, sources[index]]));
      const accepted: File[] = []; const loaded: GeneratorSource[] = []; const failures: Array<{index:number;code:string}> = [];
      for (let index = 0; index < files.length; index++) {
        if (!currentIntake()) return [];
        try { const source = retained.get(files[index]) ?? (await client.loadSources([files[index]]))[0]; accepted.push(files[index]); loaded.push(source); }
        catch (error) { failures.push({index, code: error instanceof GeneratorError ? error.code : 'DAMAGED_DATA'}); }
      }
      if (!currentIntake()) return [];
      setDataFiles(accepted); setSources(loaded); setSourceFailures(failures);
      const variables = safePreviewVariables(previewVariables, templateVariables, namePattern);
      setDrafts(old => Object.fromEntries(loaded.map(source => [source.id, old[source.id] ?? makeDraft(source, source.book.sheets[0]?.name ?? '', 1, variables)])));
      if (accepted.length && !context && handoff.notReceived) handoff.dismiss();
      return accepted;
    } catch (error) { if (currentIntake()) setMessage(errorText(error)); return []; }
    finally { if (currentIntake()) setPending(false); }
  };

  const replaceTemplate = async (files: File[], context?: IntakeContext): Promise<boolean> => {
    const file = files.at(-1); if (!file || busy) return false;
    const generation = ++intakeGeneration.current;
    const currentIntake = () => generation === intakeGeneration.current && !context?.signal.aborted;
    setPending(true); setMessage(''); setLiveMessage(''); clearPrepared(); releaseDownload(zip); setZip(undefined); setZipAttemptId(undefined);
    try {
      await client.reset(); if (!currentIntake()) return false;
      const inspected = await client.inspectTemplate(file); if (!currentIntake()) return false;
      const otherFormat: GeneratorTemplateFormat = inspected.format === 'hwpx' ? 'docx' : 'hwpx';
      const nextPattern = switchGeneratorNameExtension(namePattern, otherFormat, inspected.format);
      setTemplateFile(file); setTemplateFormat(inspected.format); setTemplateVariables(inspected.variables); setLegacyHwpFile(undefined);
      if (nextPattern !== namePattern) setNamePattern(nextPattern);
      const variables = safePreviewVariables(previewVariables, inspected.variables, nextPattern);
      setDrafts(current => remapDrafts(current, sources, variables));
      if (!context && handoff.notReceived) handoff.dismiss();
      return true;
    } catch (error) {
      if (currentIntake()) {
        setTemplateFile(undefined); setTemplateFormat('docx'); setTemplateVariables([]); setMessage(errorText(error));
        setLegacyHwpFile(error instanceof GeneratorError && error.code === 'LEGACY_HWP_TEMPLATE' ? file : undefined);
      }
      return false;
    }
    finally { if (currentIntake()) setPending(false); }
  };

  const loadSampleSet = async () => {
    if (busy) return;
    setPending(true); setMessage(''); setLiveMessage(''); clearPrepared(); releaseDownload(zip); setZip(undefined); setZipAttemptId(undefined);
    try {
      const sampleSet = await createSampleGeneratorSet(language);
      await client.reset();
      const inspected = await client.inspectTemplate(sampleSet.template);
      const loaded = await client.loadSources([sampleSet.data]);
      const variables = safePreviewVariables(previewVariables, inspected.variables, sampleSet.pattern);
      setTemplateFile(sampleSet.template); setTemplateFormat('docx'); setTemplateVariables(inspected.variables); setLegacyHwpFile(undefined);
      setDataFiles([sampleSet.data]); setSources(loaded); setSourceFailures([]);
      setDrafts(Object.fromEntries(loaded.map(source => [source.id, makeDraft(source, source.book.sheets[0]?.name ?? '', 1, variables)])));
      setNamePattern(sampleSet.pattern);
      setMessage('');
      setLiveMessage(tr('features:documentGenerator.sample.loaded'));
    } catch (error) { setMessage(errorText(error)); }
    finally { setPending(false); }
  };

  const loadSampleHwpxSet = async () => {
    if (busy) return;
    setPending(true); setMessage(''); setLiveMessage(''); clearPrepared(); releaseDownload(zip); setZip(undefined); setZipAttemptId(undefined);
    try {
      const sampleSet = await createSampleHwpxGeneratorSet(language);
      await client.reset();
      const inspected = await client.inspectTemplate(sampleSet.template);
      const loaded = await client.loadSources([sampleSet.data]);
      const variables = safePreviewVariables(previewVariables, inspected.variables, sampleSet.pattern);
      setTemplateFile(sampleSet.template); setTemplateFormat('hwpx'); setTemplateVariables(inspected.variables); setLegacyHwpFile(undefined);
      setDataFiles([sampleSet.data]); setSources(loaded); setSourceFailures([]);
      setDrafts(Object.fromEntries(loaded.map(source => [source.id, makeDraft(source, source.book.sheets[0]?.name ?? '', 1, variables)])));
      setNamePattern(sampleSet.pattern);
      setMessage('');
      setLiveMessage(tr('features:documentGenerator.sample.hwpxLoaded'));
    } catch (error) { setMessage(errorText(error)); }
    finally { setPending(false); }
  };

  const downloadSampleHwpx = async () => {
    if (busy) return;
    setMessage('');
    try {
      const file = await createSampleHwpxTemplate(language);
      const url = URL.createObjectURL(file);
      const anchor = document.createElement('a');
      anchor.href = url; anchor.download = file.name; anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (error) { setMessage(errorText(error)); }
  };

  const updateDraft = (source: GeneratorSource, next: Partial<SelectionDraft>) => {
    setDrafts(current => {
      const previous = current[source.id] ?? makeDraft(source); const merged = {...previous, ...next};
      if (next.sheetName !== undefined || next.headerRow !== undefined) return {...current, [source.id]: makeDraft(source, merged.sheetName, merged.headerRow, mappedVariables)};
      return {...current, [source.id]: merged};
    }); clearPrepared();
  };

  const updateVariableColumn = (source: GeneratorSource, variable: string, value: string) => {
    setDrafts(current => {
      const previous = current[source.id] ?? makeDraft(source);
      const variableColumns = {...previous.variableColumns};
      let explicitUnmapped = previous.explicitUnmapped;
      if (value === '') {
        delete variableColumns[variable];
        if (!explicitUnmapped.includes(variable)) explicitUnmapped = [...explicitUnmapped, variable];
      } else {
        const column = Number(value);
        if (Number.isInteger(column) && column >= 1) {
          variableColumns[variable] = column;
          explicitUnmapped = explicitUnmapped.filter(item => item !== variable);
        }
      }
      return {...current, [source.id]: {...previous, variableColumns, explicitUnmapped}};
    });
    clearPrepared();
  };

  const prepare = async () => {
    if (!templateFile || busy) return; setPending(true); setMessage(''); clearPrepared();
    try {
      const selections: GeneratorSelection[] = sources.map(source => ({source, sheetName: drafts[source.id].sheetName, headerRow: drafts[source.id].headerRow, variableColumns: drafts[source.id].variableColumns}));
      const next = await client.prepare(templateFile, selections, namePattern, templateFormat, formatOptions); setPlan(next);
      setSampleRow(next.rows.find(row => !row.error)?.id ?? next.rows[0]?.id ?? '');
    } catch (error) { setMessage(errorText(error)); }
    finally { setPending(false); }
  };

  const createSample = async () => {
    if (!plan || !sampleRow || busy) return; setPending(true); setMessage(''); releaseDownload(sample); setSample(undefined);
    try { setSample(await client.sample(plan, sampleRow)); } catch (error) { setMessage(errorText(error)); } finally { setPending(false); }
  };
  const selectSampleRow = (rowId: string) => {
    releaseDownload(sample); setSample(undefined); setSampleRow(rowId);
  };
  const generate = async () => {
    if (!plan || busy) return; setMessage('');
    operation.start(tr('features:documentGenerator.progress.start'));
    try {
      const attempt = await client.generate(plan);
      const done = attempt.rows.filter(row => row.status !== 'not-started').length;
      operation.update(Math.max(1, Math.round(done / Math.max(1, attempt.rows.length) * 99)), tr('features:documentGenerator.progress.rows', {done, total: attempt.rows.length}));
      if (attempt.rows.some(row => row.status === 'canceled')) operation.fail(tr('features:documentGenerator.progress.canceled'));
      else operation.succeed(tr('features:documentGenerator.progress.done'));
    } catch (error) { const text = errorText(error); setMessage(text); operation.fail(text); }
  };
  const downloadResult = async (id: string) => {
    if (busy) return; setPending(true); try { const value = await client.readResult(id); activateDownload(value, snapshot.results.find(result=>result.id===id)?.fileName); } catch(error) { setMessage(errorText(error)); } finally { setPending(false); }
  };
  const createZip = async () => {
    if (busy) return; setMessage('');
    try { const next=await client.exportZip(); setZip(current=>{releaseDownload(current);return next;}); setZipAttemptId(snapshot.resultAttemptId); } catch(error) { setMessage(errorText(error)); }
  };
  const exportManifest = async (which: 'attempt'|'results') => {
    if (busy) return; try { activateDownload(await client.exportManifest(language, which), which === 'attempt' ? 'document-generation-latest.xlsx' : 'document-generation-results.xlsx'); } catch(error) { setMessage(errorText(error)); }
  };
  const resetAll = async () => { if (busy) return; setPending(true); try { await client.reset(); setDataFiles([]); setSources([]); setDrafts({}); setTemplateFile(undefined); setTemplateFormat('docx'); setTemplateVariables([]); setLegacyHwpFile(undefined); setTsvText(''); setSourceFailures([]); clearPrepared(); releaseDownload(zip); setZip(undefined); setZipAttemptId(undefined); setMessage(''); setLiveMessage(''); operation.reset(); } finally { setPending(false); } };

  const updateFormatOption = (key: keyof GeneratorFormatOptions, value: boolean) => {
    if (key === 'skipEmptyRows') setSkipEmptyRows(value);
    else if (key === 'thousandsSeparator') setThousandsSeparator(value);
    else setExcelDate(value);
    clearPrepared();
  };

  const addPastedTable = async () => {
    if (busy) return;
    if (!tsvText.trim()) { setMessage(copy.tsvEmpty); return; }
    setPending(true); setMessage(''); setLiveMessage(''); clearPrepared(); releaseDownload(zip); setZip(undefined); setZipAttemptId(undefined);
    try {
      const fileName = `pasted-table-${++pastedTableCount.current}.tsv`;
      await client.reset();
      const source = await client.loadTsvSource(tsvText, fileName);
      const file = new File([tsvText], fileName, { type: 'text/tab-separated-values' });
      const variables = safePreviewVariables(previewVariables, templateVariables, namePattern);
      setDataFiles(current => [...current, file]);
      setSources(current => [...current, source]);
      setDrafts(current => ({ ...current, [source.id]: makeDraft(source, source.book.sheets[0]?.name ?? '', 1, variables) }));
      setTsvText('');
      setLiveMessage(copy.tsvAdded);
    } catch (error) { setMessage(error instanceof GeneratorError ? errorText(error) : copy.tsvFailed); }
    finally { setPending(false); }
  };

  const openLegacyHwpEditor = () => {
    if (!legacyHwpFile || busy) return;
    try {
      handoffSender.send({ receiverId: 'hwp-editor', entryPath: '/tools/hwp-editor', files: [legacyHwpFile], origin: 'user-input', source: 'document-generator' });
    } catch (error) { setMessage(errorText(error)); }
  };

  useUnsavedWorkGuard("document-generator", dataFiles.length > 0 || !!templateFile || snapshot.results.length > 0, { kind: "files", scopePath: "/tools/document-generator" });
  const handoff = useHandoffReceiver("document-generator", {
    kind: "inspection",
    invalidate: () => {
      const intake = pendingHandoff.current;
      if (!intake?.signal.aborted) return;
      pendingHandoff.current = null;
      intakeGeneration.current++;
      intake.client.cancel();
      void intake.client.dispose().catch(() => {});
      setPending(false);
    },
    receive: async (entry, context) => {
      const template = entry.files.filter((file, index) => entry.roles?.[index] === "template" && /\.(docx|hwpx)$/i.test(file.name));
      const data = entry.files.filter((file, index) => entry.roles?.[index] === "data" && /\.(xlsx|csv)$/i.test(file.name));
      const rejected = (): DeliveryResult => ({ status: "rejected", accepted: [], rejected: entry.files.map(file => ({ file, reasonCode: "inspection" })) });
      if (entry.roles?.length !== entry.files.length || !entry.files.every(file => acceptsFile("document-generator", file))) return rejected();
      const dataOnly = template.length === 0 && data.length === entry.files.length && data.length > 0 && data.length <= 50;
      if (!dataOnly && (template.length !== 1 || !data.length || data.length > 49 || data.length + 1 !== entry.files.length)) return rejected();
      if (busy || context.signal.aborted) return rejected();
      if (dataOnly) {
        const acceptedData = await replaceData(data, context);
        if (context.signal.aborted) return { status: "cancelled", accepted: [], rejected: [] };
        const acceptedSet = new Set(acceptedData);
        return {
          status: acceptedData.length === entry.files.length ? "accepted" : acceptedData.length ? "partial" : "rejected",
          accepted: acceptedData,
          rejected: entry.files.filter(file => !acceptedSet.has(file)).map(file => ({ file, reasonCode: "inspection" })),
        };
      }
      const incoming = createDocumentGeneratorClient();
      const intake = { client: incoming, signal: context.signal };
      pendingHandoff.current = intake;
      const generation = ++intakeGeneration.current;
      const currentIntake = () => generation === intakeGeneration.current && !context.signal.aborted;
      setPending(true);
      let adopted = false;
      try {
        const inspected = await incoming.inspectTemplate(template[0]);
        if (!currentIntake()) return rejected();
        const loaded: GeneratorSource[] = [], acceptedData: File[] = [];
        const failures: Array<{ index: number; code: string }> = [];
        for (let index = 0; index < data.length; index++) {
          try {
            const source = (await incoming.loadSources([data[index]]))[0];
            if (!currentIntake()) return rejected();
            loaded.push(source); acceptedData.push(data[index]);
          } catch (error) {
            if (!currentIntake()) return rejected();
            failures.push({ index, code: error instanceof GeneratorError ? error.code : "DAMAGED_DATA" });
          }
        }
        clearPrepared(); releaseDownload(zip); setZip(undefined); setZipAttemptId(undefined);
        clientRef.current = incoming; adopted = true;
        setSnapshot(incoming.snapshot());
        void client.dispose().catch(() => {});
        setTemplateFile(template[0]); setTemplateFormat(inspected.format); setTemplateVariables(inspected.variables);
        setDataFiles(acceptedData); setSources(loaded); setSourceFailures(failures);
        const variables = safePreviewVariables(previewVariables, inspected.variables, namePattern);
        setDrafts(Object.fromEntries(loaded.map(source => [source.id, makeDraft(source, source.book.sheets[0]?.name ?? '', 1, variables)])));
        setMessage(""); setLiveMessage("");
        const accepted = [template[0], ...acceptedData];
        setUnsavedWork("document-generator", { hasWork: true, kind: "files", scopePath: "/tools/document-generator" });
        return { status: accepted.length === entry.files.length ? "accepted" : "partial", accepted, rejected: entry.files.filter(file => !accepted.includes(file)).map(file => ({ file, reasonCode: "inspection" })) };
      } catch (error) {
        if (currentIntake()) setMessage(errorText(error));
        return rejected();
      } finally {
        if (!adopted) void incoming.dispose().catch(() => {});
        if (pendingHandoff.current === intake) { pendingHandoff.current = null; setPending(false); }
      }
    },
  });
  const openHwpEditor = async (result: GeneratorResult) => {
    if (busy) return;
    setPending(true); setMessage('');
    try {
      const owned = await client.readResult(result.id);
      const file = new File([owned.blob], result.fileName, { type: 'application/hwp+zip' });
      owned.release();
      handoffSender.send({ receiverId: 'hwp-editor', entryPath: '/tools/hwp-editor', files: [file], origin: 'generated', source: 'document-generator' });
    } catch (error) { setMessage(errorText(error)); }
    finally { setPending(false); }
  };
  const pdfEligibleResults = useMemo(
    () => snapshot.results.filter(result => /\.(?:docx|hwpx)$/i.test(result.fileName)),
    [snapshot.results],
  );
  const pdfSendCount = Math.min(pdfEligibleResults.length, PDF_HANDOFF_MAX);
  const exceedsPdfLimit = pdfEligibleResults.length > PDF_HANDOFF_MAX;
  const sendToPdfConverter = async () => {
    if (busy || !pdfEligibleResults.length) return;
    setPending(true); setMessage('');
    const targetResults = pdfEligibleResults.slice(0, PDF_HANDOFF_MAX);
    const files: File[] = [];
    try {
      for (const result of targetResults) {
        const owned = await client.readResult(result.id);
        try {
          const mime = result.fileName.toLowerCase().endsWith('.hwpx')
            ? 'application/hwp+zip'
            : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
          files.push(new File([owned.blob], result.fileName, { type: mime }));
        } finally {
          owned.release();
        }
      }
      clearUnsavedWork('document-generator');
      const destination = withSiteBasePath(localizedPath(language, PDF_HANDOFF_PATH), import.meta.env.BASE_URL);
      await openInIsolatedTool('document-to-pdf', files, destination);
    } catch (error) {
      if (dataFiles.length > 0 || !!templateFile || snapshot.results.length > 0) {
        setUnsavedWork('document-generator', { hasWork: true, kind: 'files', scopePath: '/tools/document-generator' });
      }
      setMessage(error instanceof GeneratorError ? errorText(error) : tr('features:documentGenerator.results.pdfHandoffFailed'));
    } finally { setPending(false); }
  };
  const templateOnlyHandoff = handoff.result?.status === "partial" && !!templateFile && !dataFiles.length;
  const successfulRows = snapshot.results.length;
  const attemptIsPublished = snapshot.attempt?.id === snapshot.resultAttemptId;
  const progressRows = snapshot.attempt?.rows ?? [];
  const selectedRow = plan?.rows.find(row=>row.id===sampleRow);
  const guide = tr('features:documentGenerator.guide', {returnObjects:true}) as any;
  const livePreview = useMemo<LivePreviewResult | undefined>(() => {
    if (!templateFile || !sources.length) return undefined;
    const selections: LivePreviewSelection[] = [];
    for (const source of sources) {
      const draft = drafts[source.id];
      if (!draft) return undefined;
      selections.push({ source, draft: { sheetName: draft.sheetName, headerRow: draft.headerRow, variableColumns: draft.variableColumns } });
    }
    const result = buildLivePreview(selections, mappedVariables, namePattern, 3, templateFormat, formatOptions);
    return result && typeof result === 'object' && Array.isArray(result.rows) ? result : undefined;
  }, [drafts, formatOptions, mappedVariables, namePattern, sources, templateFile, templateFormat]);
  const patternTokens = useMemo(() => {
    const tokens = ['{file}', '{row}', ...templateVariables.map(variable => `{${variable}}`), ...mappedVariables.map(variable => `{${variable}}`)];
    return [...new Set(tokens)];
  }, [mappedVariables, templateVariables]);

  return <UtilityPage toolId="document-generator"><div ref={intakeRoot} className="contents [--generator-action:color-mix(in_srgb,var(--brand-strong)_85%,black)] dark:[--generator-action:var(--brand-strong)] [&_button.bg-primary]:[--primary:var(--generator-action)] [&_a[download]]:[--primary:var(--generator-action)] [&_button.bg-primary:hover]:bg-[color-mix(in_srgb,var(--primary)_92%,var(--primary-foreground))]" data-testid="document-generator-page">
      {(handoff.notReceived || (handoff.result && handoff.recoveryFiles.length > 0)) && <UtilityNotice kind="warning" role="status" className="mb-4 flex-col items-start gap-2" data-handoff-recovery>
        <p>{templateOnlyHandoff
          ? tr("features:documentGenerator.handoffTemplateOnly")
          : ht(handoff.recoveryFiles.length ? "handoff.partial" : "handoff.notReceived", { count: handoff.recoveryFiles.length })}</p>
        <ul className="max-w-full break-all">{handoff.recoveryFiles.map((file, index) => <li key={index}>{file.name}</li>)}</ul>
        <div className="flex flex-wrap gap-2">
          {!!handoff.recoveryFiles.length && <Button type="button" variant="outline" onClick={() => {
            for (const file of handoff.recoveryFiles) { const url = URL.createObjectURL(file); const a = document.createElement("a"); a.href = url; a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 30000); }
            setTimeout(() => handoff.dismiss(), 0);
          }}>{ht("handoff.downloadReceived")}</Button>}
          <Button type="button" variant="outline" disabled={busy} onClick={() => intakeRoot.current?.querySelector<HTMLInputElement>(`[data-generator-input="${templateOnlyHandoff ? "data" : "template"}"] input[type="file"]`)?.click()}>{ht("handoff.selectAgain")}</Button>
          <Button type="button" variant="ghost" onClick={() => handoff.dismiss()}>{ht("handoff.close")}</Button>
        </div>
      </UtilityNotice>}
      {liveMessage && <UtilityNotice kind="success" role="status" announce="polite" className="mb-4" data-testid="document-generator-live"><span>{liveMessage}</span></UtilityNotice>}

    <PageHeader intro={<ToolIntro toolId="document-generator" guideSlug="documentGenerator" />} eyebrow={tr('features:documentGenerator.eyebrow')} title={tr('features:documentGenerator.title')} description={tr('features:documentGenerator.description')} />
    <UtilitySectionCard title={tr('features:documentGenerator.files.title')} description={tr('features:documentGenerator.files.description')}>
      <div data-generator-input="template"><FileDropZone label={tr('features:documentGenerator.files.template')} hint={tr('features:documentGenerator.files.templateHint')} accept={TEMPLATE_ACCEPT} files={templateFile?[templateFile]:[]} onFiles={async files => { await replaceTemplate(files); }} disabled={busy}/></div>
      <div className="mt-4" data-generator-input="data"><FileDropZone label={tr('features:documentGenerator.files.data')} hint={tr('features:documentGenerator.files.dataHint')} accept={DATA_ACCEPT} multiple files={dataFiles} onFiles={async files => { await replaceData(files); }} disabled={busy}/></div>
      <div className="mt-4 rounded-2xl border border-border bg-muted/20 p-3" data-testid="document-generator-tsv-panel">
        <h3 className="text-sm font-bold">{copy.tsvTitle}</h3>
        <p className="mt-1 text-xs text-muted-foreground">{copy.tsvDescription}</p>
        <textarea data-testid="document-generator-tsv-input" className="mt-2 min-h-24 w-full min-w-0 rounded-xl border border-input bg-background px-3 py-2 text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20 disabled:cursor-not-allowed disabled:opacity-50" value={tsvText} onChange={e=>setTsvText(e.target.value)} placeholder={copy.tsvPlaceholder} disabled={busy}/>
        <div className="mt-2 flex flex-wrap items-center gap-2"><Button type="button" variant="secondary" disabled={busy || !tsvText.trim()} data-testid="document-generator-tsv-add" onClick={()=>void addPastedTable()}>{copy.tsvAdd}</Button></div>
      </div>
      <div className="mt-4 rounded-2xl border border-border bg-muted/20 p-3" data-testid="document-generator-format-options">
        <h3 className="text-sm font-bold">{copy.formatTitle}</h3>
        <div className="mt-2 flex flex-wrap gap-4 text-sm">
          <label className="inline-flex items-center gap-2"><input type="checkbox" data-testid="document-generator-skip-empty-rows" checked={skipEmptyRows} disabled={busy} onChange={e=>updateFormatOption('skipEmptyRows', e.target.checked)}/>{copy.skipEmptyRows}</label>
          <label className="inline-flex items-center gap-2"><input type="checkbox" data-testid="document-generator-thousands-separator" checked={thousandsSeparator} disabled={busy} onChange={e=>updateFormatOption('thousandsSeparator', e.target.checked)}/>{copy.thousandsSeparator}</label>
          <label className="inline-flex items-center gap-2"><input type="checkbox" data-testid="document-generator-excel-date" checked={excelDate} disabled={busy} onChange={e=>updateFormatOption('excelDate', e.target.checked)}/>{copy.excelDate}</label>
        </div>
      </div>
      <div className="mt-4 flex flex-col items-stretch gap-2.5 rounded-2xl border border-dashed border-border bg-muted/30 p-3" data-testid="document-generator-sample-section">
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" className="h-auto min-h-11 max-w-full shrink-0 whitespace-normal rounded-xl py-2 text-left font-bold" data-testid="document-generator-sample" disabled={busy} onClick={() => void loadSampleSet()}><Sparkles size={17} />{tr('features:documentGenerator.sample.button')}</Button>
          <Button type="button" variant="secondary" className="h-auto min-h-11 max-w-full shrink-0 whitespace-normal rounded-xl py-2 text-left font-bold" data-testid="document-generator-sample-hwpx" disabled={busy} onClick={() => void loadSampleHwpxSet()}><Sparkles size={17} />{tr('features:documentGenerator.sample.hwpxButton')}</Button>
          <Button type="button" variant="outline" className="h-auto min-h-11 max-w-full shrink-0 whitespace-normal rounded-xl py-2 text-left font-bold" data-testid="document-generator-download-sample-hwpx" disabled={busy} onClick={() => void downloadSampleHwpx()}><Download size={17} />{tr('features:documentGenerator.sample.downloadHwpx')}</Button>
        </div>
        <p className="min-w-0 text-sm text-muted-foreground">{tr('features:documentGenerator.sample.description')}</p>
        <p className="min-w-0 text-sm text-muted-foreground">{tr('features:documentGenerator.sample.hwpxDescription')}</p>
      </div>
      <UtilityNotice className="mt-3">{tr('features:documentGenerator.files.limits')}</UtilityNotice>
      {sourceFailures.length>0&&<UtilityNotice className="mt-3" kind="error" role="alert"><ul>{sourceFailures.map(item=><li key={item.index}>{tr('features:documentGenerator.document', {number:item.index+1})}: {generatorMessage(item.code as never,language)}</li>)}</ul></UtilityNotice>}
      {templateVariables.length>0&&<p className="mt-3 text-sm"><strong>{tr('features:documentGenerator.variables')}:</strong> {templateVariables.join(', ')}</p>}
    </UtilitySectionCard>

    {sources.map((source, index) => {
      const draft=drafts[source.id]; if(!draft)return null;
      const sheet=source.book.sheets.find(item=>item.name===draft.sheetName);
      const columns=columnsFor(source,draft);
      const missing = mappedVariables.filter(variable => {
        const column = draft.variableColumns[variable];
        return !Number.isInteger(column) || column < 1 || column > columns.length;
      });
      const mappedCount = mappedVariables.length - missing.length;
      return <UtilitySectionCard key={source.id} title={tr('features:documentGenerator.mapping.title',{number:index+1})} description={tr('features:documentGenerator.mapping.description')}>
        <div className="grid grid-cols-2 gap-3 max-[620px]:grid-cols-1">
          <UtilityField>{tr('features:documentGenerator.mapping.sheet')}<UtilitySelect disabled={busy} value={draft.sheetName} onChange={e=>updateDraft(source,{sheetName:e.target.value})}>{source.book.sheets.map(item=><option key={item.name}>{item.name}</option>)}</UtilitySelect></UtilityField>
          <UtilityField>{tr('features:documentGenerator.mapping.header')}<UtilityInput disabled={busy} type="number" min="1" max={Math.max(1,sheet?.rowCount??1)} value={draft.headerRow} onChange={e=>updateDraft(source,{headerRow:Math.max(1,Number(e.target.value)||1)})}/></UtilityField>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="document-generator-mapping-badge" data-missing-count={missing.length}>
          <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${missing.length ? 'bg-red-50 text-red-700 dark:bg-red-950/70 dark:text-red-300' : 'bg-muted text-foreground'}`}>{tr('features:documentGenerator.mapping.badge',{mapped:mappedCount,total:mappedVariables.length,missing:missing.length})}</span>
          {missing.length>0&&<span className="text-xs font-bold text-red-700 dark:text-red-300">{tr('features:documentGenerator.mapping.missingNames',{names:missing.join(', ')})}</span>}
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 max-[620px]:grid-cols-1">
          {mappedVariables.map(variable => {
            const isMissing = missing.includes(variable);
            const column = draft.variableColumns[variable];
            return <div key={variable} data-variable={variable} data-missing={isMissing ? 'true' : undefined} className={`min-w-0 rounded-xl ${isMissing ? 'border border-red-300 bg-red-50/60 p-2 dark:border-red-900 dark:bg-red-950/30' : ''}`}>
              <UtilityField>
                <span className="flex flex-wrap items-center gap-1.5"><span>{tr('features:documentGenerator.mapping.variableLabel',{variable})}</span>{isMissing&&<span className="rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-bold text-red-700 dark:bg-red-950/70 dark:text-red-300" data-testid="document-generator-missing-badge">{tr('features:documentGenerator.mapping.missing')}</span>}</span>
                <UtilitySelect disabled={busy} aria-label={tr('features:documentGenerator.mapping.variableSelect',{variable})} value={column ? String(column) : ''} onChange={e=>updateVariableColumn(source,variable,e.target.value)}>
                  <option value="">{tr('features:documentGenerator.mapping.notSelected')}</option>
                  {columns.map(({column: columnNumber, display}) => <option key={columnNumber} value={String(columnNumber)}>{tr('features:documentGenerator.mapping.columnOption',{letter:columnLetterName(columnNumber),header:display||tr('features:documentGenerator.mapping.blank')})}</option>)}
                </UtilitySelect>
              </UtilityField>
            </div>;
          })}
        </div>
      </UtilitySectionCard>; })}

    {sources.length>0&&templateFile&&<UtilitySectionCard title={tr('features:documentGenerator.preview.title')} description={tr('features:documentGenerator.preview.description')}>
      <UtilityField>{tr('features:documentGenerator.preview.pattern')}<input ref={patternInputRef} disabled={busy} className="h-10 w-full min-w-0 rounded-xl border border-input bg-background px-3 text-sm text-foreground outline-none transition-[border-color,box-shadow] placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20 disabled:cursor-not-allowed disabled:opacity-50 max-[620px]:text-base" value={namePattern} onChange={e=>updateNamePattern(e.target.value)} onSelect={rememberPatternSelection} onKeyUp={rememberPatternSelection} onClick={rememberPatternSelection} onBlur={rememberPatternSelection} /></UtilityField>
      <div className="mt-2 flex flex-wrap items-center gap-2" data-testid="document-generator-pattern-chips" role="group" aria-label={tr('features:documentGenerator.preview.chipsLabel')}>
        <span className="text-xs font-bold text-muted-foreground">{tr('features:documentGenerator.preview.chipsLabel')}</span>
        {patternTokens.map(token => <button key={token} type="button" disabled={busy} onMouseDown={event => event.preventDefault()} onClick={() => insertPatternToken(token)} data-testid={`document-generator-chip-${token.replace(/[{}]/g,'')}`} className="inline-flex min-h-9 items-center rounded-full border border-border bg-background px-3 font-mono text-sm font-bold transition-colors outline-none hover:bg-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50">{token}</button>)}
      </div>
      <div className="mt-4" data-testid="document-generator-live-preview">
        <h3 className="text-sm font-bold">{tr('features:documentGenerator.preview.liveTitle')}</h3>
        <p className="text-xs text-muted-foreground">{tr('features:documentGenerator.preview.liveDescription')}</p>
        {livePreview?.error && <UtilityNotice className="mt-2" kind="warning" role="status"><span>{generatorMessage(livePreview.error, language)}{livePreview.missing?.length ? ` ${tr('features:documentGenerator.preview.missingList',{names:livePreview.missing.join(', ')})}` : ''}</span></UtilityNotice>}
        {livePreview && livePreview.rows.length>0 && !livePreview.error && <div className="mt-2 overflow-x-auto rounded-xl border border-border">
          <table className="w-full min-w-max border-collapse text-sm [&_td]:border-t [&_td]:border-border [&_td]:px-3 [&_td]:py-2 [&_td]:whitespace-nowrap [&_th]:bg-muted [&_th]:px-3 [&_th]:py-2 [&_th]:text-left [&_th]:whitespace-nowrap">
            <thead><tr><th>{tr('features:documentGenerator.preview.fileNameColumn')}</th>{mappedVariables.map(variable=><th key={variable}>{variable}</th>)}</tr></thead>
            <tbody>{livePreview.rows.map(row => <tr key={row.id} data-testid="document-generator-live-row">
              <td className="min-w-44"><div className="font-bold">{row.fileName ?? (row.error ? generatorMessage(row.error, language) : tr('features:documentGenerator.preview.fileNamePending'))}</div>{row.error&&<span className="mt-1 inline-flex rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-bold text-red-700 dark:bg-red-950/70 dark:text-red-300" data-cell-warning="error">{tr('features:documentGenerator.preview.cellError')}</span>}</td>
              {mappedVariables.map(variable => { const cell=row.cells[variable] ?? {value:''}; return <td key={variable} data-cell-warning={cell.warning}>
                <span>{cell.value}</span>
                {cell.warning==='empty'&&<span className="ml-1.5 inline-flex rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-bold text-amber-900 dark:text-amber-200" data-testid="document-generator-empty-badge">{tr('features:documentGenerator.preview.empty')}</span>}
                {cell.warning==='error'&&<span className="ml-1.5 inline-flex rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-bold text-red-700 dark:bg-red-950/70 dark:text-red-300" data-testid="document-generator-error-badge">{tr('features:documentGenerator.preview.cellError')}</span>}
              </td>; })}
            </tr>)}</tbody>
          </table>
        </div>}
        {livePreview && livePreview.rows.length===0 && !livePreview.error && <p className="mt-2 text-sm text-muted-foreground">{tr('features:documentGenerator.preview.liveNoRows')}</p>}
        {livePreview && livePreview.totalRows>livePreview.rows.length && livePreview.rows.length>0 && <p className="mt-1 text-xs text-muted-foreground">{tr('features:documentGenerator.preview.liveFirstRows',{shown:livePreview.rows.length,total:livePreview.totalRows})}</p>}
      </div>
      <div className="mt-3 flex flex-wrap gap-2"><PrimaryButton accent="blue" disabled={busy||!sources.length} loading={pending} onClick={()=>void prepare()}>{tr('features:documentGenerator.preview.prepare')}</PrimaryButton>{plan&&<><UtilitySelect className="max-w-sm" aria-label={tr('features:documentGenerator.preview.row')} disabled={busy} value={sampleRow} onChange={e=>selectSampleRow(e.target.value)}>{plan.rows.map(row=><option key={row.id} value={row.id}>{tr('features:documentGenerator.row',{file:row.sourceFile,row:row.row,name:row.fileName??'—'})}</option>)}</UtilitySelect><Button type="button" disabled={busy||!sampleRow} onClick={()=>void createSample()}>{tr('features:documentGenerator.preview.sample')}</Button></>}</div>
      {selectedRow&&<div className="mt-3 rounded-xl border p-3" data-testid="document-generator-selected-row"><p className="font-bold break-all">{selectedRow.fileName??generatorMessage(selectedRow.error??'INVALID_NAME',language)}</p><dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 max-[620px]:grid-cols-1">{Object.entries(selectedRow.values).map(([name,value])=><div className="min-w-0" key={name}><dt className="font-semibold">{name}</dt><dd className="break-all text-muted-foreground">{value||tr('features:documentGenerator.preview.empty')}</dd></div>)}</dl></div>}
      {plan&&<div className="mt-3" data-testid="document-generator-plan"><strong>{tr('features:documentGenerator.preview.rows',{count:plan.rows.length})}</strong><ul className="mt-2 max-h-48 overflow-auto rounded-xl border p-3" tabIndex={0}>{plan.rows.map(row=><li key={row.id}>{tr('features:documentGenerator.row',{file:row.sourceFile,row:row.row,name:row.fileName??generatorMessage(row.error??'INVALID_NAME',language)})}</li>)}</ul></div>}
      {sample&&<a className="mt-3 inline-flex items-center gap-2 font-bold text-primary underline dark:text-primary" href={sample.url} download={templateFormat === 'hwpx' ? 'document-sample.hwpx' : 'document-sample.docx'}><Download size={16}/>{tr(templateFormat === 'hwpx' ? 'features:documentGenerator.preview.downloadHwpx' : 'features:documentGenerator.preview.download')}</a>}
    </UtilitySectionCard>}

    {plan&&<UtilitySectionCard title={tr('features:documentGenerator.run.title')} description={tr('features:documentGenerator.run.description')}>
      <div className="flex flex-wrap gap-2"><PrimaryButton accent="blue" disabled={busy} onClick={()=>void generate()}><Play size={17}/>{tr('features:documentGenerator.run.start')}</PrimaryButton>{snapshot.state!=='idle'&&<Button type="button" variant="destructive" onClick={()=>client.cancel()}><X size={17}/>{tr('features:documentGenerator.run.cancel')}</Button>}<Button type="button" variant="secondary" disabled={busy} onClick={()=>void resetAll()}><RotateCcw size={17}/>{tr('features:documentGenerator.run.reset')}</Button></div>
      <OperationProgress {...operation} accent="blue" title={tr('features:documentGenerator.progress.title')}/>
      {snapshot.attempt?.fallback&&<UtilityNotice className="mt-3">{tr('features:documentGenerator.progress.memoryFallback')}</UtilityNotice>}
    </UtilitySectionCard>}

    {(successfulRows>0||progressRows.length>0)&&<UtilitySectionCard title={tr('features:documentGenerator.results.title')} description={attemptIsPublished?tr('features:documentGenerator.results.latest'):tr('features:documentGenerator.results.preserved')}>
      {successfulRows>0&&<ul className="space-y-2" data-testid="document-generator-results">{snapshot.results.map(result=><li className="flex flex-wrap items-center gap-2 rounded-xl border p-3" key={result.id}><FileText size={17}/><span className="min-w-0 flex-1 break-all"><strong>{result.fileName}</strong><small className="ml-2 text-muted-foreground">{formatBytes(result.bytes)}</small></span><Button type="button" variant="secondary" disabled={busy} onClick={()=>void downloadResult(result.id)}><Download size={16}/>{tr('features:documentGenerator.results.download')}</Button>{result.fileName.toLowerCase().endsWith('.hwpx')&&<Button type="button" variant="outline" disabled={busy} data-testid="document-generator-open-hwp-editor" onClick={()=>void openHwpEditor(result)}>{tr('features:documentGenerator.results.openHwpEditor')}</Button>}</li>)}</ul>}
      {progressRows.length>0&&<div className="mt-4"><strong>{tr('features:documentGenerator.results.attempt')}</strong><ul className="mt-2 max-h-56 overflow-auto rounded-xl border p-3" tabIndex={0}>{progressRows.map(row=><li key={row.id}>{tr('features:documentGenerator.statusRow',{row:row.row,status:tr(`features:documentGenerator.status.${row.status}`),reason:row.error?generatorMessage(row.error,language):''})}</li>)}</ul></div>}
      <div className="mt-4 flex flex-wrap gap-2"><Button type="button" variant="secondary" disabled={busy||!snapshot.attempt} onClick={()=>void exportManifest('attempt')}><Download size={16}/>{tr('features:documentGenerator.results.latestManifest')}</Button><Button type="button" variant="secondary" disabled={busy||!successfulRows} onClick={()=>void exportManifest('results')}><Download size={16}/>{tr('features:documentGenerator.results.resultManifest')}</Button>{successfulRows>=2&&<Button type="button" disabled={busy} onClick={()=>void createZip()}><Package size={16}/>{tr('features:documentGenerator.results.zip')}</Button>}{pdfSendCount>0&&<Button type="button" variant="outline" disabled={busy} data-testid="document-generator-send-pdf" onClick={()=>void sendToPdfConverter()}><FileOutput size={16}/>{exceedsPdfLimit?tr('features:documentGenerator.results.sendToPdfFirst',{limit:PDF_HANDOFF_MAX}):tr('features:documentGenerator.results.sendToPdf',{count:pdfSendCount})}</Button>}</div>
      {exceedsPdfLimit&&<UtilityNotice className="mt-3" data-testid="document-generator-pdf-limit-notice">{tr('features:documentGenerator.results.pdfLimitNotice',{limit:PDF_HANDOFF_MAX,total:pdfEligibleResults.length})}</UtilityNotice>}
      {zip&&zipAttemptId===snapshot.resultAttemptId&&<a className="mt-3 inline-flex items-center gap-2 font-bold text-primary underline dark:text-primary" href={zip.url} download="generated-documents.zip"><Download size={16}/>{tr('features:documentGenerator.results.downloadZip')}</a>}
      {successfulRows>0&&<PostActionRetentionBar toolId="document-generator" completedKey={`${snapshot.resultAttemptId ?? 0}:${successfulRows}`} omitReceivers={["document-to-pdf"]} />}
    </UtilitySectionCard>}
    {message&&<UtilityNotice kind="error" role="alert" data-testid={legacyHwpFile ? 'document-generator-legacy-hwp-notice' : undefined}><div className="flex flex-col items-start gap-2"><span>{message}</span>{legacyHwpFile&&<Button type="button" variant="secondary" disabled={busy} data-testid="document-generator-legacy-hwp-open" onClick={openLegacyHwpEditor}>{copy.legacyHwpAction}</Button>}</div></UtilityNotice>}
    <ToolGuideWrapper slug="documentGenerator" />
  </div></UtilityPage>;
}

function activateDownload(value: GeneratorDownload, name?: string) {
  const anchor=document.createElement('a'); anchor.href=value.url; if(name)anchor.download=name; else anchor.download=''; anchor.click(); setTimeout(()=>value.release(),0);
}

function safePreviewVariables(previewer: (templateVariables: readonly string[], pattern: string) => string[], templateVariables: readonly string[], pattern: string): string[] {
  const value = previewer(templateVariables, pattern);
  return Array.isArray(value) ? value : [...templateVariables];
}

function autoColumns(columns: Array<{ column: number; display: string }>, variables: readonly string[], explicitUnmapped: readonly string[]): Record<string, number> {
  const counts = new Map<string, number>();
  columns.forEach(({ display }) => { const key = display.trim(); counts.set(key, (counts.get(key) ?? 0) + 1); });
  const mapped: Record<string, number> = {};
  for (const variable of variables) {
    if (explicitUnmapped.includes(variable)) continue;
    const matches = columns.filter(({ display }) => display.trim() === variable && counts.get(display.trim()) === 1);
    if (matches.length === 1) mapped[variable] = matches[0].column;
  }
  return mapped;
}

function columnLetterName(column: number): string {
  let value = column;
  let result = '';
  while (value > 0) { value -= 1; result = String.fromCharCode(65 + (value % 26)) + result; value = Math.floor(value / 26); }
  return result;
}
