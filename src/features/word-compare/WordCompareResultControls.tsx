import { LoaderCircle, Minus, Plus } from "lucide-react";
import { useState } from "react";

import { useAppLanguage } from "../../i18n/routing";
import { cn } from "../../lib/utils";
import { Switch } from "../../components/ui/switch";
import { ZOOM_MAX, ZOOM_MIN, ZOOM_STEP, type WideTableLayoutMode } from "./tableViewConfig";
import type { WordCompareResult, WordExcelTableSheetScope } from "./types";

export function ExcelTableSheetScopeSelect({ visible, value, language, onSelect }: {
  visible: boolean;
  value: WordExcelTableSheetScope;
  language: "ko" | "en";
  onSelect: (scope: WordExcelTableSheetScope) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!visible) return null;
  return (
    <label className="inline-flex items-center gap-2 rounded-xl bg-muted px-2.5 py-1 text-[13px] font-bold" data-testid="document-result-excel-scope">
      <span className="whitespace-nowrap">{language === "en" ? "Excel tables" : "Excel 표"}</span>
      <select
        className="h-8 rounded-lg border border-border bg-card px-1.5 text-[13px] font-bold"
        value={value}
        disabled={busy}
        aria-label={language === "en" ? "Excel table-sheet scope" : "Excel 표 시트 범위"}
        onChange={(event) => {
          const scope = event.target.value as WordExcelTableSheetScope;
          setBusy(true);
          setFailed(false);
          void onSelect(scope).catch(() => setFailed(true)).finally(() => setBusy(false));
        }}
      >
        <option value="changed-only">{language === "en" ? "Tables with changes" : "바뀐 칸 있는 표만"}</option>
        <option value="all">{language === "en" ? "All tables" : "전체 표"}</option>
      </select>
      {busy && <LoaderCircle className="animate-spin" size={14} aria-hidden="true" />}
      {failed && <span className="text-red-700 dark:text-red-300" role="status">{language === "en" ? "Report update failed" : "보고서 갱신 실패"}</span>}
    </label>
  );
}

export function WideTableLayoutSelect({ visible, value, language, onSelect }: {
  visible: boolean;
  value: WideTableLayoutMode;
  language: "ko" | "en";
  onSelect: (mode: WideTableLayoutMode) => void;
}) {
  if (!visible) return null;
  return (
    <label className="inline-flex items-center gap-2 rounded-xl bg-muted px-2.5 py-1 text-[13px] font-bold" data-testid="document-result-wide-table-layout">
      <span className="whitespace-nowrap">{language === "en" ? "Wide tables" : "넓은 표 배치"}</span>
      <select
        className="h-8 rounded-lg border border-border bg-card px-1.5 text-[13px] font-bold"
        value={value}
        aria-label={language === "en" ? "Wide table layout" : "넓은 표 배치"}
        onChange={(event) => onSelect(event.target.value as WideTableLayoutMode)}
      >
        <option value="auto">{language === "en" ? "Auto (<70% stacked)" : "자동 (70% 미만 위아래)"}</option>
        <option value="side-by-side">{language === "en" ? "Always side-by-side" : "항상 좌우"}</option>
        <option value="stacked">{language === "en" ? "Always stacked" : "항상 위아래"}</option>
      </select>
    </label>
  );
}

export function ComparisonSummary({ result }: { result: WordCompareResult }) {
  const language = useAppLanguage();
  const items = [
    { id: "added", label: language === "en" ? "Added" : "추가", value: result.summary.added, tone: "text-green-700 dark:text-green-300" },
    { id: "deleted", label: language === "en" ? "Deleted" : "삭제", value: result.summary.deleted, tone: "text-red-700 dark:text-red-300" },
    { id: "changed", label: language === "en" ? "Content changed" : "내용 변경", value: result.summary.changed, tone: "text-blue-700 dark:text-blue-300" },
    { id: "format", label: language === "en" ? "Formatting changed" : "서식 변경", value: result.summary.format, tone: "text-violet-700 dark:text-violet-300" },
    ...(result.summary.moved ? [{ id: "moved", label: language === "en" ? "Moved" : "이동", value: result.summary.moved, tone: "text-teal-700 dark:text-teal-300" }] : []),
  ];
  return <div className="mb-4 grid grid-cols-5 gap-2 max-[720px]:grid-cols-2" data-testid="document-result-summary">{items.map((item) => <div className="flex min-h-[72px] flex-col items-center justify-center rounded-xl bg-muted" data-summary-kind={item.id} key={item.label}><strong className={cn("text-[22px] tracking-[-.04em]", item.tone)}>{item.value}</strong><span className="mt-1 text-[13px] font-bold text-muted-foreground">{item.label}</span></div>)}</div>;
}

export function DiffLegend({ showComments }: { showComments: boolean }) {
  const language = useAppLanguage();
  return (
      <div className="mt-3 flex items-center justify-end gap-3.5 overflow-x-auto text-xs text-muted-foreground max-[720px]:justify-start" role="region" aria-label={language === "en" ? "Change legend" : "변경 표시 안내"} tabIndex={0}>
      <span className="inline-flex items-center"><i className="rounded-md bg-blue-500/10 px-1.5 py-1 text-blue-800 line-through not-italic dark:text-blue-300">{language === "en" ? "Deleted content" : "삭제된 내용"}</i></span>
      <span className="inline-flex items-center"><i className="rounded-md bg-red-500/10 px-1.5 py-1 font-extrabold text-red-700 not-italic dark:text-red-300">{language === "en" ? "Added content" : "추가된 내용"}</i></span>
      <span className="inline-flex items-center"><i className="rounded-md bg-violet-500/10 px-1.5 py-1 text-violet-700 not-italic dark:text-violet-300">{language === "en" ? "Formatting changed" : "서식 변경"}</i></span>
      {showComments && <span className="inline-flex items-center"><i className="rounded-md bg-amber-500/10 px-1.5 py-1 font-bold text-amber-800 not-italic dark:text-amber-300">{language === "en" ? "Comment changed" : "메모 변경"}</i></span>}
    </div>
  );
}

export function ContentToggle({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  const language = useAppLanguage();
  return (
    <div className="flex items-center gap-2 rounded-xl bg-muted py-1 pr-1.5 pl-2.5">
      <strong className="whitespace-nowrap text-[13px]">{language === "en" ? "Show changes only" : "바뀐 곳만 보기"}</strong>
      <Switch
        size="sm"
        checked={checked}
        onCheckedChange={onChange}
        aria-label={language === "en" ? "Show changes only" : "바뀐 곳만 보기"}
        nativeButton
        render={<button type="button" />}
      />
    </div>
  );
}

export function ZoomControls({ zoom, onChange }: { zoom: number; onChange: (zoom: number) => void }) {
  const language = useAppLanguage();
  const round = (value: number) => Math.round(Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, value)) * 100) / 100;
  return (
    <div className="flex items-center gap-1 rounded-xl bg-muted p-1" data-testid="document-zoom-controls" role="group" aria-label={language === "en" ? "Table zoom" : "표 확대·축소"}>
      <button type="button" className="doc-cmp-zoom-btn" aria-label={language === "en" ? "Zoom out" : "축소"} onClick={() => onChange(round(zoom - ZOOM_STEP))}><Minus size={14} /></button>
      <output className="min-w-12 text-center text-[13px] font-extrabold" aria-live="polite">{Math.round(zoom * 100)}%</output>
      <button type="button" className="doc-cmp-zoom-btn" aria-label={language === "en" ? "Zoom in" : "확대"} onClick={() => onChange(round(zoom + ZOOM_STEP))}><Plus size={14} /></button>
      <button type="button" className="doc-cmp-zoom-btn doc-cmp-zoom-fit" onClick={() => onChange(1)}>{language === "en" ? "Fit" : "맞춤"}</button>
    </div>
  );
}
