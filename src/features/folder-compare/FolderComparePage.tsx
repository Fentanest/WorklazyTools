import { ToolIntro } from "../../components/ToolIntro";
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { File as FileIcon, FileImage, FileSpreadsheet, FileText, Folder as FolderIcon } from 'lucide-react';
import { PrivacyBanner } from '../../components/PrivacyBanner';
import { PostActionRetentionBar } from '../../components/PostActionRetentionBar';
import { ToolGuideWrapper } from '../../components/ToolGuideWrapper';
import { PageHeader } from '../../components/ui';
import { Button } from '../../components/ui/button';
import { UtilityField, UtilityInput, UtilityNotice, UtilityPage, UtilitySectionCard, UtilitySelect } from '../../components/UtilitySurface';
import { acceptsFile } from '../../app/fileAccepts';
import { useHandoffReceiver } from '../../app/useHandoffReceiver';
import { isFileDrag, useFileDropTarget } from '../../components/FileDropProvider';
import { RenameGroups } from './RenameGroups.tsx';
import { DeepSession } from './deep.ts';
import { DEEP_COPY } from './deepCopy.ts';
import { detectDeepKind, SelectedPanel, type SelectedPair } from './SelectedPanel.tsx';
import type { RenameResult } from './selected.ts';
import { FOLDER_COPY } from './copy.ts';
import { buildFolderManifestCsv, buildFolderManifestXlsx, deltaEntries, downloadBlob, rowStatus } from './export.ts';
import type { MatchOptions } from './core.ts';
import type { EntryView, FolderView, RowView, SourceInput } from './owner.ts';
import type { ReadonlyDirectory } from './directory.ts';
interface PathNode { name: string; children: Map<string, PathNode>; row?: RowView }
function pathTree(rows: RowView[]) {
  const root: PathNode = { name: '', children: new Map() };
  for (const row of rows) {
    let node = root;
    const parts = row.key.split('/');
    // Bound render recursion while keeping complete original paths in entry details.
    const displayParts = parts.length > 24 ? [...parts.slice(0, 23), parts.slice(23).join('/')] : parts;
    for (const name of displayParts) {
      if (!node.children.has(name)) node.children.set(name, { name, children: new Map() });
      node = node.children.get(name)!;
    }
    node.row = row;
  }
  return root;
}
const FILTER_KEYS = ['all', 'different', 'left-only', 'right-only', 'equal'] as const;
const FILTER_LABELS = { all: 'summaryAll', different: 'summaryDifferent', 'left-only': 'summaryLeftOnly', 'right-only': 'summaryRightOnly', equal: 'summaryEqual' } as const;
const STATUS_CLASS: Record<string, string> = {
  equal: 'text-emerald-700 dark:text-emerald-300',
  different: 'text-amber-700 dark:text-amber-300',
  'left-only': 'text-rose-700 dark:text-rose-300',
  'right-only': 'text-sky-700 dark:text-sky-300',
};
const sizeOf = (entries: readonly EntryView[]): number | undefined => entries.length
  ? entries.filter(entry => !entry.directory).reduce((sum, entry) => sum + entry.size, 0) : undefined;
const formatSize = (bytes: number) => `${bytes.toLocaleString()} B`;
function EntryTypeIcon({ name }: { name: string }) {
  const kind = detectDeepKind(name);
  const Icon = kind === 'excel' ? FileSpreadsheet : kind === 'image' ? FileImage : kind === 'text' ? FileText : FileIcon;
  return <Icon className="inline size-4 shrink-0 text-muted-foreground" aria-hidden="true" />;
}
export function FolderComparePage() {
  const { t, i18n } = useTranslation('features');
  const language = i18n.resolvedLanguage?.startsWith('ko') ? 'ko' : 'en';
  const tr = (key: keyof typeof FOLDER_COPY.en, values?: Record<string, unknown>) => t(`folderCompare.${key}`, { defaultValue: FOLDER_COPY[language][key], ...values });
  const [sources, setSources] = useState<Partial<Record<'left' | 'right', SourceInput>>>({});
  const [labels, setLabels] = useState<Partial<Record<'left' | 'right', string>>>({});
  const [options, setOptions] = useState<MatchOptions>({});
  const [dragOver, setDragOver] = useState<Partial<Record<'left' | 'right', boolean>>>({});
  const dragDepth = useRef({ left: 0, right: 0 });
  const dropZones = useRef<Partial<Record<'left' | 'right', HTMLDivElement | null>>>({});
  const folderInputs = useRef<Partial<Record<'left' | 'right', HTMLInputElement | null>>>({});
  const zipInputs = useRef<Partial<Record<'left' | 'right', HTMLInputElement | null>>>({});
  const filterButtons = useRef<(HTMLButtonElement | null)[]>([]);
  const session = useRef(new DeepSession());
  const [pair, setPair] = useState<SelectedPair>(), [renames, setRenames] = useState<RenameResult>(), [extraBusy, setExtraBusy] = useState(false);
  const operation = useRef(0), pending = useRef(new Map<number, (packet?: { type: string; value: unknown }) => void>());
  const label = (key: string) => key in DEEP_COPY[language] ? t(`folderCompare.deepCopy.${key}`, { defaultValue: DEEP_COPY[language][key] }) : key in FOLDER_COPY.en ? tr(key as keyof typeof FOLDER_COPY.en) : DEEP_COPY[language].partial;
  const [view, setView] = useState<FolderView>();
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [search, setSearch] = useState(''), [filter, setFilter] = useState('all'), [page, setPage] = useState(0);
  const worker = useRef<Worker | undefined>(undefined), revision = useRef(0), selections = useRef({ left: 0, right: 0 });
  const invalidate = () => { session.current.cancel(); setPair(undefined); setRenames(undefined); setExtraBusy(false); revision.current++; worker.current?.postMessage({ type: 'clear', revision: revision.current }); setView(undefined); setBusy(false); setError(''); setPage(0); };
  useEffect(() => () => { selections.current.left++; selections.current.right++; revision.current++; session.current.cancel(); for (const finish of pending.current.values()) finish(); pending.current.clear(); worker.current?.terminate(); worker.current = undefined; }, []);
  const select = (side: 'left' | 'right', source: SourceInput, labelText: string) => {
    selections.current[side]++; invalidate(); setSources(previous => ({ ...previous, [side]: source })); setLabels(previous => ({ ...previous, [side]: labelText }));
  };
  const clearSource = (side: 'left' | 'right') => {
    selections.current[side]++; invalidate(); setSources(previous => ({ ...previous, [side]: undefined })); setLabels(previous => ({ ...previous, [side]: undefined }));
  };
  const handleDroppedFiles = (side: 'left' | 'right', files: File[]) => {
    if (!files.length) return;
    if (files.length === 1 && /\.zip$/i.test(files[0].name)) select(side, { kind: 'zip', file: files[0] }, files[0].name);
    else select(side, { kind: 'files', files }, `${files.length} ${tr('entries')}`);
  };
  const dropHandlers = (side: 'left' | 'right') => ({
    onDragEnter: (event: DragEvent) => { event.preventDefault(); dragDepth.current[side]++; setDragOver(previous => ({ ...previous, [side]: true })); },
    onDragOver: (event: DragEvent) => { event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'; },
    onDragLeave: (event: DragEvent) => { event.preventDefault(); dragDepth.current[side] = Math.max(0, dragDepth.current[side] - 1); if (!dragDepth.current[side]) setDragOver(previous => ({ ...previous, [side]: false })); },
    onDrop: (event: DragEvent) => {
      event.preventDefault(); dragDepth.current[side] = 0; setDragOver(previous => ({ ...previous, [side]: false }));
      handleDroppedFiles(side, Array.from(event.dataTransfer?.files ?? []));
    },
  });
  useFileDropTarget({ element: () => dropZones.current.left ?? null, label: () => tr('left'), accept: '', disabled: busy, receive: files => handleDroppedFiles('left', files) });
  useFileDropTarget({ element: () => dropZones.current.right ?? null, label: () => tr('right'), accept: '', disabled: busy, receive: files => handleDroppedFiles('right', files) });
  useEffect(() => {
    const updateOver = (event: globalThis.DragEvent) => {
      if (!isFileDrag(event)) return;
      const targetNode = event.target instanceof Node ? event.target : null;
      setDragOver({ left: !!targetNode && !!dropZones.current.left?.contains(targetNode), right: !!targetNode && !!dropZones.current.right?.contains(targetNode) });
    };
    const clearOver = () => { dragDepth.current = { left: 0, right: 0 }; setDragOver({}); };
    const handleLeave = (event: globalThis.DragEvent) => { if (!event.relatedTarget) clearOver(); };
    window.addEventListener('dragover', updateOver, true);
    window.addEventListener('drop', clearOver, true);
    window.addEventListener('dragend', clearOver);
    window.addEventListener('dragleave', handleLeave, true);
    return () => {
      window.removeEventListener('dragover', updateOver, true);
      window.removeEventListener('drop', clearOver, true);
      window.removeEventListener('dragend', clearOver);
      window.removeEventListener('dragleave', handleLeave, true);
    };
  }, []);
  const handoffGeneration = useRef(0);
  useHandoffReceiver("folder-compare", {
    kind: "inspection",
    invalidate: () => { handoffGeneration.current++; invalidate(); },
    receive: async (entry, context) => {
      const epoch = ++handoffGeneration.current;
      const current = () => !context.signal.aborted && epoch === handoffGeneration.current;
      const validRoles = entry.files.length === 2 && entry.roles?.length === 2 && entry.roles.includes("before") && entry.roles.includes("after");
      if (!validRoles) return { status: "rejected", accepted: [], rejected: entry.files.map(file => ({ file, reasonCode: "roles" })) };
      const before = entry.files[entry.roles!.indexOf("before")];
      const after = entry.files[entry.roles!.indexOf("after")];
      if (!current()) return { status: "cancelled", accepted: [], rejected: [] };
      const acceptedBefore = acceptsFile("folder-compare", before);
      const acceptedAfter = acceptsFile("folder-compare", after);
      const accepted = [before, after].filter((file, index) => index === 0 ? acceptedBefore : acceptedAfter);
      if (accepted.length) {
        invalidate(); setSources({}); setLabels({});
        if (acceptedBefore) select("left", { kind: "zip", file: before }, before.name);
        if (acceptedAfter) select("right", { kind: "zip", file: after }, after.name);
      }
      return { status: accepted.length === 2 ? "accepted" : accepted.length ? "partial" : "rejected", accepted,
        rejected: entry.files.filter(file => !accepted.includes(file)).map(file => ({ file, reasonCode: "inspection" })) };
    },
  });
  const openDirectory = async (side: 'left' | 'right') => {
    const token = ++selections.current[side];
    try {
      const picker = (window as unknown as { showDirectoryPicker?: (options: { mode: 'read' }) => Promise<ReadonlyDirectory> }).showDirectoryPicker;
      if (!picker) throw new Error('unavailable');
      const handle = await picker.call(window, { mode: 'read' });
      if (selections.current[side] === token) select(side, { kind: 'directory', handle }, handle.name);
    } catch (reason) { if (selections.current[side] === token && !(reason instanceof DOMException && reason.name === 'AbortError')) setError(tr('pickerError')); }
  };
  const compare = async () => {
    if (!sources.left || !sources.right) return;
    const run = ++revision.current; setBusy(true); setError(''); setView(undefined); setPage(0); setPair(undefined); setRenames(undefined);
    try {
      await session.current.clear(); if (run !== revision.current) return;
      if (!worker.current) {
        const created = new Worker(new URL('./folderCompare.worker.ts', import.meta.url), { type: 'module' }); worker.current = created;
        created.onmessage = (event: MessageEvent<FolderView & { type?: string; requestId?: number; value: unknown }>) => {
          if (event.data.requestId !== undefined) { pending.current.get(event.data.requestId)?.({ type: event.data.type!, value: event.data.value }); return; }
          if (created !== worker.current || event.data.revision !== revision.current) return;
          setView(event.data); setBusy(['loading', 'comparing'].includes(event.data.phase));
        };
        const failed = () => { if (worker.current !== created) return; created.terminate(); worker.current = undefined; for (const finish of pending.current.values()) finish(); pending.current.clear(); session.current.cancel(); revision.current++; setBusy(false); setError(tr('workerError')); };
        created.onerror = failed; created.onmessageerror = failed;
      }
      worker.current.postMessage({ type: 'compare', revision: run, left: sources.left, right: sources.right, options });
    } catch { setBusy(false); setError(tr('workerError')); }
  };
  const request = <T,>(type: 'selected' | 'renames' | 'delta', payload: object, signal: AbortSignal): Promise<T> => new Promise((resolve, reject) => {
    if (!worker.current || signal.aborted) { reject(new DOMException('Canceled', 'AbortError')); return; }
    const requestId = ++operation.current, run = revision.current;
    const abort = () => { if (revision.current === run) worker.current?.postMessage({ type: 'cancel', revision: run }); };
    pending.current.set(requestId, packet => {
      pending.current.delete(requestId); signal.removeEventListener('abort', abort);
      if (signal.aborted && (type !== 'renames' || !packet || packet.type === 'operation-error')) reject(new DOMException('Canceled', 'AbortError'));
      else if (!packet || packet.type === 'operation-error' || run !== revision.current) reject(new Error('selected-operation-failed'));
      else resolve(packet.value as T);
    });
    signal.addEventListener('abort', abort, { once: true });
    try { worker.current.postMessage({ type, requestId, revision: run, ...payload }); }
    catch { pending.current.get(requestId)?.(); }
  });
  const findRenames = () => {
    setPair(undefined); setRenames(undefined); setExtraBusy(true); const run = revision.current;
    void session.current.run(signal => request<RenameResult>('renames', {}, signal)).then(value => { if (run === revision.current) setRenames(value); }, () => { if (run === revision.current) setError(label('deepError')); }).finally(() => { if (run === revision.current) setExtraBusy(false); });
  };
  const exportManifest = async (kind: 'csv' | 'xlsx') => {
    if (!view) return;
    setExtraBusy(true);
    try {
      const blob = kind === 'csv' ? new Blob([buildFolderManifestCsv(view.rows, language)], { type: 'text/csv;charset=utf-8' }) : await buildFolderManifestXlsx(view.rows, language);
      downloadBlob(blob, kind === 'csv' ? 'worklazy-folder-manifest.csv' : 'worklazy-folder-manifest.xlsx');
    } catch { setError(tr('exportError')); }
    finally { setExtraBusy(false); }
  };
  const exportDelta = async () => {
    if (!view || !deltaEntries(view.rows).length) return;
    setExtraBusy(true);
    const run = revision.current;
    try {
      const blob = await session.current.run(signal => request<Blob>('delta', {}, signal));
      if (run === revision.current) downloadBlob(blob, 'worklazy-folder-delta.zip');
    } catch (reason) {
      if (run === revision.current && !(reason instanceof DOMException && reason.name === 'AbortError')) setError(tr('deltaError'));
    } finally {
      if (run === revision.current) setExtraBusy(false);
    }
  };
  const choosePair = (selected: SelectedPair) => { session.current.cancel(); setPair(selected); };
  const filtered = (view?.rows ?? []).filter(row => (filter === 'all' || rowStatus(row) === filter) && [...row.left, ...row.right].some(e => e.path.toLowerCase().includes(search.toLowerCase())));
  const pageCount = Math.max(1, Math.ceil(filtered.length / 300)); const currentPage = Math.min(page, pageCount - 1);
  const tree = pathTree(filtered.slice(currentPage * 300, (currentPage + 1) * 300));
  const counts = { all: view?.rows.length ?? 0, different: 0, 'left-only': 0, 'right-only': 0, equal: 0 };
  for (const row of view?.rows ?? []) {
    const statusKey = rowStatus(row);
    if (statusKey in counts) counts[statusKey as keyof typeof counts]++;
  }
  const deltaCount = view ? deltaEntries(view.rows).length : 0;
  const renderEntries = (row: RowView) => <div className="ml-4 text-sm"><p>{tr('details')}</p>{row.pairing === 'matched' && row.left.length === 1 && row.right.length === 1 && ![...row.left, ...row.right].some(e => e.issue || e.directory) && <Button variant="outline" disabled={busy || extraBusy} onClick={() => choosePair({ leftId: row.left[0].id, rightId: row.right[0].id, name: row.key })}>{label('selectPair')}</Button>}{(['left', 'right'] as const).map(side => <div key={side}>{tr(side)}{row[side].map(e => <p key={e.id}>{e.path} · {e.size.toLocaleString()} B{e.issue && ` · ${tr('unreadable')}`}</p>)}</div>)}</div>;
  const onSummaryKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const summaries = [...(event.currentTarget.closest('[data-testid="folder-tree"]')?.querySelectorAll('summary') ?? [])];
    const index = summaries.indexOf(event.currentTarget);
    const target = summaries[index + (event.key === 'ArrowDown' ? 1 : -1)];
    if (target) { event.preventDefault(); target.focus(); }
  };
  const renderNode = (node: PathNode, key: string): ReactNode => {
    const row = node.row, statusKey = row ? rowStatus(row) : '', sizeText = (() => {
      if (!row) return '';
      const left = sizeOf(row.left), right = sizeOf(row.right);
      if (left === undefined && right === undefined) return '';
      const diff = (right ?? 0) - (left ?? 0);
      return tr('sizeChange', { from: formatSize(left ?? 0), to: formatSize(right ?? 0), delta: `${diff > 0 ? '+' : ''}${diff.toLocaleString()} B` });
    })();
    return <li key={key} className="ml-4 py-1 break-all">
      {node.children.size ? <details><summary tabIndex={0} onKeyDown={onSummaryKeyDown} className="flex cursor-pointer flex-wrap items-center gap-2 rounded-lg px-1.5 py-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"><FolderIcon className="inline size-4 shrink-0 text-muted-foreground" aria-hidden="true" /><span>{node.name}/ {row && <span className={`rounded-md px-1.5 py-0.5 ${STATUS_CLASS[statusKey] ?? ''}`}>— {tr(statusKey as keyof typeof FOLDER_COPY.en)}</span>}</span>{sizeText && <span className="text-xs text-muted-foreground">{sizeText}</span>}</summary>{row && renderEntries(row)}<ul>{[...node.children].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([name, child]) => renderNode(child, key + '/' + name))}</ul></details>
        : row && <details><summary tabIndex={0} onKeyDown={onSummaryKeyDown} className="flex cursor-pointer flex-wrap items-center gap-2 rounded-lg px-1.5 py-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"><EntryTypeIcon name={node.name} /><span className={`rounded-md px-1.5 py-0.5 ${STATUS_CLASS[statusKey] ?? ''}`}>{node.name} — {tr(statusKey as keyof typeof FOLDER_COPY.en)}</span><span className="text-xs text-muted-foreground">· {tr(row.integrity as keyof typeof FOLDER_COPY.en)}</span>{sizeText && <span className="text-xs text-muted-foreground">{sizeText}</span>}</summary>{renderEntries(row)}</details>}
    </li>;
  };
  const setFilterAndPage = (value: string) => { setFilter(value); setPage(0); };
  const onFilterKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const next = (index + (event.key === 'ArrowRight' ? 1 : -1) + FILTER_KEYS.length) % FILTER_KEYS.length;
    setFilterAndPage(FILTER_KEYS[next]); filterButtons.current[next]?.focus();
  };
  return <UtilityPage toolId="folder-compare">
    <PageHeader intro={<ToolIntro toolId="folder-compare" guideSlug="folderCompare" />} eyebrow={tr('eyebrow')} title={tr('title')} description={tr('description')}><PrivacyBanner compact /></PageHeader>
    <p className="my-2 text-sm">{tr('limits')}</p><p className="my-2 text-sm">{tr('snapshot')}</p>
    {error && <UtilityNotice kind="error" role="alert">{error}</UtilityNotice>}
    <div className="grid gap-4 md:grid-cols-2">{(['left', 'right'] as const).map(side => {
      const sideCount = view?.rows.reduce((sum, row) => sum + row[side].filter(entry => !entry.directory).length, 0);
      return <UtilitySectionCard key={side} title={tr(side)} description={labels[side] ?? tr('none')} className="min-w-0">
        <div ref={node => { dropZones.current[side] = node; }} data-drag-over={dragOver[side] ? 'true' : 'false'} className={`min-w-0 rounded-2xl border-2 border-dashed p-4 transition-colors ${dragOver[side] ? 'border-primary bg-primary/10' : 'border-border/60 bg-muted/20'}`} {...dropHandlers(side)}>
          {dragOver[side] && <p className="mb-2 text-sm font-semibold text-primary">{tr('dropHint')}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="secondary" onClick={() => folderInputs.current[side]?.click()}>{tr('files')}</Button>
            <Button type="button" variant="secondary" onClick={() => zipInputs.current[side]?.click()}>{tr('zip')}</Button>
            {'showDirectoryPicker' in window && <Button type="button" variant="outline" className="h-auto max-w-full whitespace-normal py-2 text-left" onClick={() => void openDirectory(side)}>{tr('directory')}</Button>}
            {sources[side] && <Button type="button" variant="ghost" onClick={() => clearSource(side)}>{tr('clear')}</Button>}
          </div>
          <input ref={node => { folderInputs.current[side] = node; }} className="sr-only" type="file" multiple {...{ webkitdirectory: '' }} aria-label={`${tr(side)} ${tr('files')}`} onChange={event => { const files = Array.from(event.target.files ?? []); if (files.length) select(side, { kind: 'files', files }, `${files.length} ${tr('entries')}`); event.target.value = ''; }} />
          <input ref={node => { zipInputs.current[side] = node; }} className="sr-only" type="file" accept=".zip,application/zip" aria-label={`${tr(side)} ${tr('zip')}`} onChange={event => { const file = event.target.files?.[0]; if (file) select(side, { kind: 'zip', file }, file.name); event.target.value = ''; }} />
          {labels[side] && sources[side]?.kind !== 'files' && sideCount !== undefined && <p className="mt-2 text-sm text-muted-foreground">{sideCount} {tr('entries')}</p>}
        </div>
      </UtilitySectionCard>;
    })}</div>
    <UtilitySectionCard title={tr('options')} className="mt-4">
      {(['nfc', 'ignoreCase', 'stripRoot'] as const).map(key => <label key={key} className="flex gap-2 py-2"><input type="checkbox" checked={!!options[key]} onChange={event => { invalidate(); setOptions(previous => ({ ...previous, [key]: event.target.checked })); }} />{tr(key)}</label>)}
      <div className="mt-3 flex gap-2"><Button disabled={!sources.left || !sources.right || busy} onClick={() => void compare()}>{tr('compare')}</Button><Button variant="secondary" disabled={!busy} onClick={() => worker.current?.postMessage({ type: 'cancel', revision: revision.current })}>{tr('cancel')}</Button></div>
    </UtilitySectionCard>
    {view && <UtilitySectionCard title={tr('result')} className="mt-4">
      <p role="status" aria-live="polite">{tr(view.phase)} {view.completed.toLocaleString()} / {view.total.toLocaleString()} {tr('completed')}</p>
      {view.total > 0 && <progress className="my-2 w-full" max={view.total} value={view.completed} aria-label={tr('result')} />}
      <p className="my-3 text-sm">{tr('distinction')}</p>
      <div className="my-3 grid grid-cols-2 gap-2 sm:grid-cols-5" aria-label={tr('filterStatus')}>{FILTER_KEYS.map((key, index) => <button key={key} ref={node => { filterButtons.current[index] = node; }} type="button" aria-pressed={filter === key} onClick={() => setFilterAndPage(key)} onKeyDown={event => onFilterKeyDown(event, index)} className={`flex min-h-9 flex-col items-center justify-center rounded-2xl border px-3 py-2 text-sm transition-colors focus-visible:ring-3 focus-visible:ring-ring/30 ${filter === key ? 'border-primary bg-primary/10 font-semibold text-foreground' : 'border-border bg-background hover:bg-muted'}`}><span>{tr(FILTER_LABELS[key])}</span><span className="text-xs text-muted-foreground">{counts[key].toLocaleString()}</span></button>)}</div>
      <div className="flex flex-wrap gap-3"><UtilityInput value={search} placeholder={tr('search')} aria-label={tr('search')} onChange={event => { setSearch(event.target.value); setPage(0); }} /><UtilitySelect value={filter} aria-label={tr('all')} onChange={event => setFilterAndPage(event.target.value)}><option value="all">{tr('all')}</option>{['equal', 'different', 'pending', 'unreadable', 'canceled', 'unknown', 'ambiguous', 'left-only', 'right-only'].map(key => <option key={key} value={key}>{tr(key as keyof typeof FOLDER_COPY.en)}</option>)}</UtilitySelect></div>
      <p className="my-2 text-sm">{label('renameHint')}</p><div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy || extraBusy || view.phase !== 'done'} onClick={findRenames}>{label('renames')}</Button><Button variant="outline" disabled={busy || extraBusy || view.phase !== 'done'} onClick={() => void exportManifest('csv')}>{tr('manifestCsv')}</Button><Button variant="outline" disabled={busy || extraBusy || view.phase !== 'done'} onClick={() => void exportManifest('xlsx')}>{tr('manifestXlsx')}</Button><Button variant="outline" disabled={busy || extraBusy || view.phase !== 'done' || deltaCount === 0} onClick={() => void exportDelta()}>{tr('deltaZip')} <span className="rounded-full bg-muted px-2 py-0.5 text-xs">{tr('deltaBadge', { count: deltaCount.toLocaleString() })}</span></Button>{extraBusy && <Button variant="outline" onClick={() => session.current.cancel()}>{tr('cancel')}</Button>}</div>
      {renames && <RenameGroups result={renames} paths={new Map(view.rows.flatMap(row => [...row.left, ...row.right]).map(entry => [entry.id, entry.path]))} label={label} choose={choosePair} />}
      <ul className="my-3" data-testid="folder-tree">{[...tree.children].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([name, node]) => renderNode(node, name))}</ul>
      <div className="flex items-center gap-3"><Button variant="outline" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>{tr('previous')}</Button><span>{tr('page')} {currentPage + 1} / {pageCount}</span><Button variant="outline" disabled={currentPage + 1 >= pageCount} onClick={() => setPage(currentPage + 1)}>{tr('next')}</Button></div>
      {view.phase === 'done' && <PostActionRetentionBar toolId="folder-compare" completedKey={`${view.revision}:${view.completed}`} />}
    </UtilitySectionCard>}
    {pair && <SelectedPanel key={pair.leftId + ':' + pair.rightId} pair={pair} session={session.current} language={language} label={label} request={(leftId, rightId, limit, signal) => request('selected', { leftId, rightId, limit }, signal)} />}
    <ToolGuideWrapper slug="folderCompare" />
  </UtilityPage>;
}
