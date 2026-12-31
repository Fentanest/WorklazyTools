import { FileDown, FileText, FileUp, MonitorUp, Save } from "lucide-react";
import { Link } from "react-router-dom";

import { FileInput } from "../../components/FileDropProvider";
import { Button } from "../../components/ui/button";
import { useAppLanguage } from "../../i18n/routing";
import { cn } from "../../lib/utils";
import { OFFICE_ACCEPT, type EditorState } from "./officeEditorHelpers.ts";

interface OfficeEditorToolbarProps {
  landingPath: string;
  file: File | undefined;
  state: EditorState;
  operationMessage: string;
  dropDisabled: boolean;
  focusMode: boolean;
  exportingPdf: boolean;
  runtimeTainted: boolean;
  hasRuntime: boolean;
  mode: "landing" | "track1" | "legacy" | "mobile-legacy";
  track1Dirty: boolean;
  legacyDirty?: boolean;
  showSwitchLegacy: boolean;
  onSwitchLegacy: () => void;
  onChooseFile: (file: File) => void;
  onRetry: () => void;
  onSave: () => void;
  onExportPdf: () => void;
  onCancelDownload: () => void;
}

export function OfficeEditorToolbar({
  landingPath,
  file,
  state,
  operationMessage,
  dropDisabled,
  focusMode,
  exportingPdf,
  runtimeTainted,
  hasRuntime,
  mode,
  track1Dirty,
  legacyDirty = false,
  showSwitchLegacy,
  onSwitchLegacy,
  onChooseFile,
  onRetry,
  onSave,
  onExportPdf,
  onCancelDownload,
}: OfficeEditorToolbarProps) {
  const language = useAppLanguage();
  const L = (ko: string, en: string) => (language === "en" ? en : ko);
  const isTrack1 = mode === "track1";
  const isLegacy = mode === "legacy";
  return (
    <div
      className={cn(
        "sticky top-[var(--wl-sticky-top,80px)] z-[8] mb-[13px] flex flex-wrap items-center gap-2 rounded-2xl border border-border bg-card/95 p-[11px] shadow-lg backdrop-blur-lg max-[620px]:static max-[620px]:grid max-[620px]:grid-cols-2 max-[620px]:[&>*]:w-full max-[620px]:[&>*]:justify-center",
        focusMode &&
          "static mb-2 min-h-[54px] shrink-0 rounded-[14px] px-[9px] py-[7px] max-[820px]:rounded-none max-[820px]:border-x-0 max-[820px]:border-t-0",
      )}
      data-testid="office-app-toolbar"
    >
      <Button
        render={<Link to={`${landingPath}?guide=1`} />}
        className="min-h-10 rounded-xl font-bold"
        variant="secondary"
      >
        {L("편집기 안내", "Editor guide")}
      </Button>
      {file && (
        <span
          className="flex min-w-0 flex-1 items-center gap-2 text-primary max-[620px]:col-span-full max-[620px]:justify-start "
          data-testid="office-toolbar-document"
        >
          <FileText className="shrink-0" size={17} />
          <span className="flex min-w-0 flex-col gap-0.5">
            <strong className="max-w-[420px] overflow-hidden text-ellipsis whitespace-nowrap text-sm text-foreground">
              {file.name}
            </strong>
            <small className="max-w-[520px] overflow-hidden text-ellipsis whitespace-nowrap text-xs text-muted-foreground">
              {state === "editing"
                ? isTrack1
                  ? track1Dirty
                    ? L("빠른 편집 중 · 저장하지 않은 변경 있음", "Quick editing · unsaved changes")
                    : L("빠른 편집 중", "Quick editing")
                  : legacyDirty
                    ? L("브라우저에서 편집 중 · 저장하지 않은 변경 있음", "Editing in this browser · unsaved changes")
                    : L("브라우저에서 편집 중", "Editing in this browser")
                : operationMessage}
            </small>
          </span>
        </span>
      )}
      <label
        className={cn(
          "relative inline-flex min-h-10 cursor-pointer items-center justify-center gap-1.5 overflow-hidden rounded-xl bg-secondary px-3 text-sm font-bold whitespace-nowrap text-secondary-foreground transition-colors hover:bg-muted",
          dropDisabled && "cursor-not-allowed opacity-50",
        )}
      >
        <FileUp size={15} />{" "}
        {file
          ? L("다른 파일 열기", "Open another file")
          : L("파일 선택 / 다른 파일 열기", "Choose / open another file")}
        <FileInput dropEnabled={state === "editing" || state === "saving"}
          className="sr-only"
          data-testid="office-file-picker"
          type="file"
          accept={OFFICE_ACCEPT}
          disabled={dropDisabled}
          onChange={(event) => {
            const selected = event.target.files?.[0];
            event.currentTarget.value = "";
            if (selected) onChooseFile(selected);
          }}
        />
      </label>
      {state === "error" ? (
        <Button
          className="min-h-10 rounded-xl bg-primary font-bold text-white hover:bg-primary"
          disabled={dropDisabled}
          onClick={onRetry}
        >
          {runtimeTainted && !hasRuntime
            ? L("페이지 새로고침", "Reload Page")
            : L("다시 시도", "Try again")}
        </Button>
      ) : null}
      <Button
        className="min-h-10 rounded-xl bg-primary font-bold text-white hover:bg-primary"
        data-testid="office-save"
        type="button"
        disabled={state !== "editing" || exportingPdf}
        onClick={() => void onSave()}
      >
        <Save size={15} /> {L("저장 및 다운로드", "Save and download")}
      </Button>
      {isLegacy && (
        <Button
          className="min-h-10 rounded-xl font-bold focus-visible:ring-3 focus-visible:ring-ring/40"
          variant="secondary"
          data-testid="office-export-pdf"
          type="button"
          disabled={state !== "editing" || exportingPdf}
          onClick={() => void onExportPdf()}
        >
          <FileDown size={15} /> {L("PDF로 내보내기", "Export as PDF")}
        </Button>
      )}
      {showSwitchLegacy && (
        <Button
          className="min-h-10 rounded-xl font-bold focus-visible:ring-3 focus-visible:ring-ring/40"
          variant="secondary"
          data-testid="office-switch-legacy"
          type="button"
          disabled={state !== "editing"}
          onClick={() => void onSwitchLegacy()}
        >
          <MonitorUp size={15} /> {L("기존 정밀 편집으로 열기", "Open in legacy precision editor")}
        </Button>
      )}
      {mode === "mobile-legacy" && (
        <span className="text-xs font-bold text-muted-foreground" data-testid="office-mobile-legacy-status">
          {L("모바일 안내", "Mobile guidance")}
        </span>
      )}
      {state === "downloading" && (
        <Button
          className="min-h-10 rounded-xl font-bold"
          data-testid="office-cancel-download"
          type="button"
          variant="secondary"
          onClick={onCancelDownload}
        >
          {L("취소", "Cancel")}
        </Button>
      )}
    </div>
  );
}
