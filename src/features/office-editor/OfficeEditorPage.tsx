import { FileEdit, FileSpreadsheet, MonitorUp, Presentation, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { PersistentHandoffError } from "../../app/persistentHandoff";
import { withSiteBasePath } from "../../app/siteBasePath";
import { PrivacyBanner } from "../../components/PrivacyBanner";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { ToolIntro } from "../../components/ToolIntro";
import { FileDropZone, PageHeader } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { UtilityNotice, UtilityPage, UtilitySectionCard } from "../../components/UtilitySurface";
import { useAppLanguage, useLocalizedPath } from "../../i18n/routing";
import { createBlankOfficeDocument, type BlankOfficeFormat } from "./blankOfficeDocument";
import { OFFICE_ACCEPT, unsupportedOfficeFileMessage } from "./officeEditorHelpers";
import { OFFICE_EXTENSIONS, openInOfficeEditor } from "./openInOfficeEditor";

export function OfficeEditorPage() {
  const language = useAppLanguage();
  const L = (ko: string, en: string) => (language === "en" ? en : ko);
  const navigate = useNavigate();

  const appPath = useLocalizedPath("/tools/office-editor/app/");
  const markdownPath = useLocalizedPath("/tools/document-markdown");
  const appDocumentPath = withSiteBasePath(appPath, import.meta.env.BASE_URL);
  const [handoffBusy, setHandoffBusy] = useState(false);
  const [handoffError, setHandoffError] = useState<string>();

  const createBlank = async (format: BlankOfficeFormat) => {
    if (handoffBusy) return;
    setHandoffBusy(true);
    setHandoffError(undefined);
    try {
      const blank = await createBlankOfficeDocument(format, language);
      await openInOfficeEditor(blank, appDocumentPath, {
        navigate,
        routePath: appPath,
        source: "office-editor",
      });
    } catch {
      setHandoffBusy(false);
      setHandoffError(
        L(
          "새 빈 문서를 만들지 못했습니다. 다시 시도해 주세요.",
          "Could not create a blank document. Please try again.",
        ),
      );
    }
  };

  const openDroppedFile = async (files: File[]) => {
    const file = files.at(-1);
    if (!file || handoffBusy) return;
    if (!OFFICE_EXTENSIONS.has(file.name.split(".").pop()?.toLowerCase() ?? "")) {
      setHandoffError(unsupportedOfficeFileMessage(file, language));
      return;
    }
    setHandoffBusy(true);
    setHandoffError(undefined);
    try {
      await openInOfficeEditor(file, appDocumentPath, {
        navigate,
        routePath: appPath,
        source: "office-editor",
      });
    } catch (error) {
      setHandoffBusy(false);
      setHandoffError(
        error instanceof PersistentHandoffError && error.code === "blocked"
          ? L(
              "다른 탭의 오피스 편집 화면을 닫은 뒤 다시 시도하세요.",
              "Close the Office editor in other tabs, then try again.",
            )
          : L(
              "브라우저에 파일을 임시 보관하지 못했습니다. 저장 공간을 허용한 뒤 다시 시도해 주세요.",
              "The file could not be held temporarily in this browser. Allow site storage and try again.",
            ),
      );
    }
  };

  return (
    <UtilityPage toolId="office-editor">
      <PageHeader
        intro={<ToolIntro toolId="office-editor" guideSlug="officeEditor" />}
        eyebrow="OFFICE TOOL"
        title={L("브라우저 오피스 편집기", "Browser Office Editor")}
        description={L(
          "워드·엑셀·프레젠테이션 문서를 브라우저에서 열어 수정하고 사본으로 저장하세요. 빠른 편집 형식은 대용량 내려받기 없이 바로 열리고, 복합 개체 보존이 필요하면 PC 고급 편집으로 전환할 수 있습니다.",
          "Open, edit, and save copies of Word, Excel, and presentation documents in your browser. Quick-edit formats open immediately without a large download, and you can switch to desktop advanced editing when complex objects must be preserved.",
        )}
      >
        <PrivacyBanner compact />
      </PageHeader>

      <UtilityNotice className="my-3" kind="info" data-testid="office-size-notice">
        <span>
          {L(
            "빠른 편집 형식(DOCX · XLSX · CSV · PPTX)은 대용량 내려받기 없이 바로 열립니다. 레거시·고급 편집 형식(DOC · ODT · RTF · XLS · XLSB · ODS · PPT · POTX · PPSX)은 PC에서 열 수 있으며 형식에 따라 첫 실행 시 약 14~46MB의 편집기 파일을 내려받습니다(.odp 형식은 미지원).",
            "Quick-edit formats (DOCX, XLSX, CSV, PPTX) open immediately without a large download. Legacy and advanced formats (DOC, ODT, RTF, XLS, XLSB, ODS, PPT, POTX, PPSX) open on desktop and download about 14–46 MB of editor files on first use depending on format (.odp is not supported).",
          )}
        </span>
      </UtilityNotice>

      <UtilitySectionCard
        title={L("파일 형식별 지원 수준", "Support by file format")}
        description={L(
          "형식에 따라 바로 열리는 빠른 편집과 PC 전용 고급 편집으로 나뉩니다.",
          "Formats are split between quick editing that opens immediately and desktop-only advanced editing.",
        )}
      >
        <div className="mt-4 grid gap-3 lg:grid-cols-2" data-testid="office-format-grid">
          <Card
            className="flex flex-col items-start gap-2 rounded-[15px] bg-muted p-[17px] text-primary shadow-none dark:text-primary"
            data-testid="office-format-fast"
          >
            <div className="flex items-center gap-2">
              <FileEdit size={20} />
              <strong className="text-base text-foreground">
                {L("빠른 편집 (PC·모바일 바로 열기)", "Quick editing (desktop and mobile)")}
              </strong>
            </div>
            <ul className="grid gap-1.5 text-[13px] leading-relaxed text-foreground">
              <li>
                {L(
                  "워드(.docx): 본문·표·머리글/바닥글·메모·변경 추적 보존",
                  "Word (.docx): preserves body text, tables, headers/footers, comments, and tracked changes",
                )}
              </li>
              <li>
                {L(
                  "엑셀(.xlsx · .csv): 값·수식·기본 셀 서식 편집 (그림·메모·유효성 검사·자동 필터·인쇄 설정·차트 보존은 PC 고급 편집 이용, CSV는 UTF-8·CP949 자동 판별 후 XLSX 저장)",
                  "Excel (.xlsx · .csv): edits values, formulas, and basic cell styles (use desktop advanced editing to preserve images, comments, data validation, auto-filters, print setup, and charts; CSV auto-detects UTF-8/CP949 and saves as XLSX)",
                )}
              </li>
              <li>
                {L(
                  "프레젠테이션(.pptx): 텍스트·도형·표·이미지·기본 차트 편집 (복합 차트 서식·SmartArt·애니메이션 보존은 PC 고급 편집 이용)",
                  "Presentation (.pptx): edits text, shapes, tables, images, and basic charts (use desktop advanced editing to preserve complex chart formatting, SmartArt, and animations)",
                )}
              </li>
            </ul>
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {L(
                "별도 대용량 내려받기 없이 바로 열리며, 제외·단순화될 수 있는 개체가 포함된 파일을 열면 화면 상단에 먼저 안내합니다.",
                "Opens immediately without a separate large download, and warns at the top of the workspace when a file contains objects that may be omitted or simplified.",
              )}
            </p>
          </Card>

          <Card
            className="flex flex-col items-start gap-2 rounded-[15px] bg-muted p-[17px] text-primary shadow-none dark:text-primary"
            data-testid="office-format-legacy"
          >
            <div className="flex items-center gap-2">
              <FileSpreadsheet size={20} />
              <strong className="text-base text-foreground">
                {L("레거시·PC 고급 편집 (PC 전용)", "Legacy and desktop advanced editing (desktop only)")}
              </strong>
            </div>
            <ul className="grid gap-1 text-[13px] text-foreground">
              <li>{L(".doc · .odt · .rtf (워드 고급 편집 · 약 46 MB)", ".doc · .odt · .rtf (Word advanced editor · ~46 MB)")}</li>
              <li>{L(".xls · .xlsb · .ods (엑셀 고급 편집 · 약 14 MB)", ".xls · .xlsb · .ods (Excel advanced editor · ~14 MB)")}</li>
              <li>
                {L(
                  ".ppt · .potx · .ppsx (프레젠테이션 고급 편집 · 약 26 MB · 베타 · 영문 메뉴 · 한글 본문 지원)",
                  ".ppt · .potx · .ppsx (Presentation advanced editor · ~26 MB · Beta · English menus)",
                )}
              </li>
            </ul>
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {L(
                "PC 브라우저에서 차트·피벗·정밀 레이아웃과 PDF 내보내기를 지원하는 고급 편집 화면으로 열립니다(첫 실행 시 약 14~46MB 내려받기). 모바일에서는 해당 형식을 지원하는 전용 도구로 안내하며, .odp 형식은 지원하지 않습니다.",
                "Opens in the desktop advanced editor supporting charts, pivots, exact layout, and PDF export (about 14–46 MB download on first use). On mobile, this page guides you to dedicated tools that support the format; .odp files are not supported.",
              )}
            </p>
          </Card>
        </div>

        <div
          className="mt-4 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-[13px] rounded-2xl border border-primary/20 bg-primary/10 px-4 py-[15px] max-[820px]:grid-cols-[auto_minmax(0,1fr)]"
          data-testid="office-start-panel"
        >
          <MonitorUp className="text-primary" size={25} />
          <div className="flex min-w-0 flex-col">
            <strong className="text-sm">
              {L(
                "집중 편집용 별도 작업 화면에서 열립니다.",
                "The editor opens in a dedicated workspace for focused editing.",
              )}
            </strong>
            <small className="mt-[3px] text-[13px] leading-[1.45] text-muted-foreground">
              {L(
                "아래 버튼으로 새 문서를 만들거나 파일을 놓으면 형식에 맞는 편집 화면이 열립니다.",
                "Create a blank document below or drop a file to open it in the right editor.",
              )}
            </small>
          </div>
          <Button
            render={<Link to={appPath} />}
            size="lg"
            className="min-w-44 rounded-xl bg-primary font-bold text-primary-foreground hover:bg-primary/90 max-[820px]:col-span-full max-[820px]:w-full"
          >
            {L("편집 화면 열기", "Open editor workspace")}
          </Button>
        </div>

        <div className="mt-4 flex flex-wrap gap-2" data-testid="office-new-doc-actions">
          <Button
            className="min-h-10 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/40"
            type="button"
            disabled={handoffBusy}
            data-testid="office-new-docx"
            onClick={() => void createBlank("docx")}
          >
            <FileEdit size={16} /> {L("새 워드 문서 (DOCX)", "New Word document (DOCX)")}
          </Button>
          <Button
            className="min-h-10 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/40"
            type="button"
            disabled={handoffBusy}
            data-testid="office-new-xlsx"
            onClick={() => void createBlank("xlsx")}
          >
            <FileSpreadsheet size={16} /> {L("새 엑셀 시트 (XLSX)", "New Excel sheet (XLSX)")}
          </Button>
          <Button
            className="min-h-10 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/40"
            type="button"
            disabled={handoffBusy}
            data-testid="office-new-pptx"
            onClick={() => void createBlank("pptx")}
          >
            <Presentation size={16} /> {L("새 프레젠테이션 (PPTX)", "New presentation (PPTX)")}
          </Button>
        </div>

        <div className="mt-3.5 grid gap-2" data-testid="office-landing-drop">
          <FileDropZone
            files={[]}
            onFiles={openDroppedFile}
            accept={OFFICE_ACCEPT}
            hint={L(
              "파일을 놓으면 형식에 맞는 편집 화면으로 바로 열립니다.",
              "Drop a file to open it in the right editor automatically.",
            )}
            accent="coral"
            disabled={handoffBusy}
          />
          <small className="break-words text-center text-xs text-muted-foreground">
            {handoffBusy
              ? L("집중 편집 화면으로 이동하는 중…", "Opening the focused editor workspace…")
              : L(
                  "DOCX · DOC · ODT · RTF · XLSX · CSV · XLS · XLSB · ODS · PPTX · PPT · POTX · PPSX (한 파일)",
                  "DOCX, DOC, ODT, RTF, XLSX, CSV, XLS, XLSB, ODS, PPTX, PPT, POTX, PPSX · one file",
                )}
          </small>
          {handoffError && (
            <UtilityNotice className="justify-center text-center" kind="error" role="alert">
              {handoffError}
            </UtilityNotice>
          )}
        </div>

        <div className="mt-2 text-center">
          <Link to={markdownPath} data-testid="office-to-markdown-link" className="text-sm font-bold text-primary underline">
            {L(
              "편집 없이 내용만 빠르게 보기 → 문서 → Markdown",
              "View content quickly without editing → Document to Markdown",
            )}
          </Link>
        </div>
      </UtilitySectionCard>

      <Card className="flex items-start gap-2.5 rounded-2xl border-primary/20 bg-primary/10 p-3.5 text-primary shadow-none dark:text-primary">
        <ShieldCheck className="mt-0.5 shrink-0" size={16} />
        <span className="flex flex-col gap-0.5">
          <strong className="text-[13px] text-foreground">
            {L("문서는 현재 브라우저 안에서만 열고 저장합니다.", "Documents are opened and saved only in your current browser.")}
          </strong>
          <small className="text-xs leading-relaxed text-muted-foreground">
            {L("파일은 브라우저 안에서만 처리되며 서버로 업로드되지 않습니다.", "Files are processed only inside your browser with no server upload.")}
          </small>
          <small className="text-xs leading-relaxed text-muted-foreground">
            {L(
              "매크로 실행과 외부 문서 갱신은 열 때 차단합니다. 중요한 문서는 저장한 파일을 원래 프로그램에서도 확인하세요.",
              "Macro execution and external document updates are blocked on open. Verify important saved files in their original application.",
            )}
          </small>
        </span>
      </Card>

      <ToolGuideWrapper slug="officeEditor" />
    </UtilityPage>
  );
}
