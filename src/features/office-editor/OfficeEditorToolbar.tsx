import { ArrowLeftRight, FileDown, FileText, FileUp, MonitorUp, Save } from "lucide-react";
import type { RefObject } from "react";
import { Link } from "react-router-dom";

import { FileInput } from "../../components/FileDropProvider";
import { Button } from "../../components/ui/button";
import { useAppLanguage } from "../../i18n/routing";
import { cn } from "../../lib/utils";
import { OFFICE_ACCEPT, type EditorState } from "./officeEditorHelpers.ts";

interface OfficeEditorToolbarProps {
  landingPath: string;
  escapeTargetRef?: RefObject<HTMLAnchorElement | null>;
  file: File | undefined;
  state: EditorState;
  operationMessage: string;
  dropDisabled: boolean;
  focusMode: boolean;
  exportingPdf: boolean;
  mode: "landing" | "track1" | "craft" | "mobile-legacy";
  track1Dirty: boolean;
  craftDirty?: boolean;
  craftBetaEnglishMenu?: boolean;
  showSwitchToCraft: boolean;
  switchToCraftLabel: string;
  onSwitchToCraft: () => void;
  showSwitchToTrack1: boolean;
  onSwitchToTrack1: () => void;
  showCancelLoading: boolean;
  onChooseFile: (file: File) => void;
  onRetry: () => void;
  onSave: () => void;
  onExportPdf: () => void;
  onCancelDownload: () => void;
}

export function OfficeEditorToolbar({
  landingPath,
  escapeTargetRef,
  file,
  state,
  operationMessage,
  dropDisabled,
  focusMode,
  exportingPdf,
  mode,
  track1Dirty,
  craftDirty = false,
  craftBetaEnglishMenu = false,
  showSwitchToCraft,
  switchToCraftLabel,
  onSwitchToCraft,
  showSwitchToTrack1,
  onSwitchToTrack1,
  showCancelLoading,
  onChooseFile,
  onRetry,
  onSave,
  onExportPdf,
  onCancelDownload,
}: OfficeEditorToolbarProps) {
  const language = useAppLanguage();
  const L = (ko: string, en: string) => (language === "en" ? en : ko);
  const isTrack1 = mode === "track1";
  const isCraft = mode === "craft";
  const betaSuffix = isCraft && craftBetaEnglishMenu && language === "ko"
    ? " · (베타 · 영문 메뉴 · 한글 본문 지원)"
    : "";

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
        render={<Link ref={escapeTargetRef} to={`${landingPath}?guide=1`} data-testid="office-escape-target" />}
        className="min-h-10 rounded-xl font-bold"
        variant="secondary"
      >
        {L("편집기 안내", "Editor guide")}
      </Button>
      {file && (
        <span
          className="flex min-w-0 flex-1 items-center gap-2 text-primary max-[620px]:col-span-full max-[620px]:justify-start"
          data-testid="office-toolbar-document"
        >
          <FileText className="shrink-0" size={17} />
          <span className="flex min-w-0 flex-col gap-0.5">
            <strong className="max-w-[420px] overflow-hidden text-ellipsis whitespace-nowrap text-sm text-foreground">
              {file.name}
            </strong>
            <small className="max-w-[560px] overflow-hidden text-ellipsis whitespace-nowrap text-xs text-muted-foreground">
              {state === "editing"
                ? isTrack1
                  ? track1Dirty
                    ? L("빠른 편집 중 · 저장하지 않은 변경 있음", "Quick editing · unsaved changes")
                    : L("빠른 편집 중", "Quick editing")
                  : craftDirty
                    ? `${L("PC 고급 편집 중 · 저장하지 않은 변경 있음", "Desktop advanced editing · unsaved changes")}${betaSuffix}`
                    : `${L("PC 고급 편집 중", "Desktop advanced editing")}${betaSuffix}`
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
        <FileInput
          dropEnabled={state === "editing" || state === "saving"}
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
          {L("다시 시도", "Try again")}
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
      {isCraft && (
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
      {showSwitchToCraft && (
        <Button
          className="min-h-10 rounded-xl font-bold focus-visible:ring-3 focus-visible:ring-ring/40"
          variant="secondary"
          data-testid="office-switch-legacy"
          type="button"
          disabled={state !== "editing"}
          onClick={() => void onSwitchToCraft()}
        >
          <MonitorUp size={15} /> {switchToCraftLabel}
        </Button>
      )}
      {showSwitchToTrack1 && (
        <Button
          className="min-h-10 rounded-xl font-bold focus-visible:ring-3 focus-visible:ring-ring/40"
          variant="secondary"
          data-testid="office-switch-track1"
          type="button"
          disabled={state !== "editing" || exportingPdf}
          onClick={() => void onSwitchToTrack1()}
        >
          <ArrowLeftRight size={15} /> {L("빠른 편집으로 전환", "Switch to quick editor")}
        </Button>
      )}
      {mode === "mobile-legacy" && (
        <span className="text-xs font-bold text-muted-foreground" data-testid="office-mobile-legacy-status">
          {L("모바일 안내", "Mobile guidance")}
        </span>
      )}
      {showCancelLoading && (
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
