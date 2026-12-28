import { ToolIntro } from "../../components/ToolIntro";
import { FileEdit, FileSpreadsheet, MonitorUp, Presentation, ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";
import { useState } from "react";
import { Link } from "react-router-dom";

import { PrivacyBanner } from "../../components/PrivacyBanner";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { FileDropZone, formatBytes, PageHeader } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { UtilityNotice, UtilityPage, UtilitySectionCard } from "../../components/UtilitySurface";
import { useAppLanguage, useLocalizedPath } from "../../i18n/routing";
import { createBlankOfficeDocument, type BlankOfficeFormat } from "./blankOfficeDocument";
import { openInOfficeEditor, OFFICE_EXTENSIONS } from "./openInOfficeEditor";
import { PersistentHandoffError } from "../../app/persistentHandoff";
import { OFFICE_DOWNLOAD_BYTES } from "./officeAssets";
import { withSiteBasePath } from "../../app/siteBasePath";

const OFFICE_ACCEPT = ".docx,.doc,.odt,.xlsx,.xls,.ods,.pptx,.ppt,.odp";

export function OfficeEditorPage() {
 const language = useAppLanguage();
 const L = (ko: string, en: string) => language === "en" ? en : ko;



 const appPath = useLocalizedPath("/tools/office-editor/app/");
 const markdownPath = useLocalizedPath("/tools/document-markdown");
 const appDocumentPath = withSiteBasePath(appPath, import.meta.env.BASE_URL);
 const downloadSize = formatBytes(OFFICE_DOWNLOAD_BYTES);
 const [handoffBusy, setHandoffBusy] = useState(false);
 const [handoffError, setHandoffError] = useState<string>();
 const createBlank = async (format: BlankOfficeFormat) => {
  if (handoffBusy) return;
  setHandoffBusy(true);
  setHandoffError(undefined);
  try {
   const blank = await createBlankOfficeDocument(format, language);
   await openInOfficeEditor(blank, appDocumentPath);
  } catch {
   setHandoffBusy(false);
   setHandoffError(L("새 빈 문서를 만들지 못했습니다. 다시 시도해 주세요.", "Could not create a blank document. Please try again."));
  }
 };
 const openDroppedFile = async (files: File[]) => {
  const file = files.at(-1);
  if (!file || handoffBusy) return;
  if (!OFFICE_EXTENSIONS.has(file.name.split(".").pop()?.toLowerCase() ?? "")) {
   setHandoffError(L("DOCX, DOC, ODT, XLSX, XLS, ODS, PPTX, PPT 또는 ODP 파일 한 개를 선택해 주세요.", "Choose one DOCX, DOC, ODT, XLSX, XLS, ODS, PPTX, PPT or ODP file."));
   return;
  }
  setHandoffBusy(true);
  setHandoffError(undefined);
  try {
   await openInOfficeEditor(file, appDocumentPath);
  } catch (error) {
   setHandoffBusy(false);
   setHandoffError(error instanceof PersistentHandoffError && error.code === "blocked"
    ? L("다른 탭의 오피스 편집 화면을 닫은 뒤 다시 시도하세요.", "Close the Office editor in other tabs, then try again.")
    : L("브라우저에 파일을 임시 보관하지 못했습니다. 저장 공간을 허용한 뒤 다시 시도해 주세요.", "The file could not be held temporarily in this browser. Allow site storage and try again."));
  }
 };
 return <UtilityPage toolId="office-editor">
  <PageHeader intro={<ToolIntro toolId="office-editor" guideSlug="officeEditor" />} eyebrow="OFFICE TOOL" title={L("브라우저 오피스 편집기", "Browser Office Editor")} description={L("LibreOffice 기반 편집 화면에서 문서·스프레드시트·프레젠테이션을 열고 저장하세요.", "Open and save documents, spreadsheets, and presentations in a LibreOffice-based editor.")}>
   <PrivacyBanner compact />
  </PageHeader>

  <UtilityNotice className="my-3" kind="info" data-testid="office-size-notice">
   <span>{L(`첫 실행 시 약 264MB(${downloadSize})의 편집 자산을 내려받습니다. 안정적인 인터넷과 충분한 저장 공간이 필요하며, 데스크톱(1280px 이상 권장) 브라우저 사용을 권장합니다.`, `Initial setup downloads about 264 MB (${downloadSize}) of editor assets. A stable connection and enough storage are required; desktop browsers (1280px or wider) are recommended.`)}</span>
  </UtilityNotice>

  <UtilitySectionCard title={L("데스크톱형 오피스 화면", "Desktop-style office workspace")} description={L(`편집 화면에 진입하면 편집에 필요한 대용량 자산을 먼저 내려받습니다. 첫 준비에는 약 ${downloadSize}의 저장 공간과 안정적인 인터넷 연결이 필요합니다.`, `Large assets download automatically when you enter the workspace. Initial setup needs about ${downloadSize} of storage and a stable connection.`)}>
   <div className="mt-4 grid grid-cols-3 gap-2.5 max-[620px]:grid-cols-1" data-testid="office-format-grid">
    <FormatCard icon={<FileEdit size={23} />} name="Writer" extensions="DOCX · DOC · ODT" />
    <FormatCard icon={<FileSpreadsheet size={23} />} name="Calc" extensions="XLSX · XLS · ODS" />
    <FormatCard icon={<Presentation size={23} />} name="Impress" extensions="PPTX · PPT · ODP" />
   </div>
   <div className="mt-4 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-[13px] rounded-2xl border border-primary/20 bg-primary/10 px-4 py-[15px] max-[820px]:grid-cols-[auto_minmax(0,1fr)]" data-testid="office-start-panel">
    <MonitorUp className="text-primary" size={25} />
    <div className="flex min-w-0 flex-col"><strong className="text-sm">{L("집중 편집용 별도 작업 화면에서 열립니다.", "The editor opens in a dedicated workspace for focused editing.")}</strong><small className="mt-[3px] text-[13px] leading-[1.45] text-muted-foreground">{L("아래 버튼으로 편집 화면을 열거나 파일을 놓으면 준비를 시작합니다.", "Open the workspace below or drop a file to start preparation.")}</small></div>
    <Button render={<Link to={appPath} />} size="lg" className="min-w-44 rounded-xl bg-primary font-bold text-primary-foreground hover:bg-primary/90 max-[820px]:col-span-full max-[820px]:w-full">{L("편집 화면 열기", "Open editor workspace")}</Button>
   </div>
   <div className="mt-4 flex flex-wrap gap-2" data-testid="office-new-doc-actions">
    <Button className="min-h-10 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/40" type="button" disabled={handoffBusy} data-testid="office-new-docx" onClick={() => void createBlank("docx")}><FileEdit size={16} /> {L("새 워드 문서 (DOCX)", "New Word document (DOCX)")}</Button>
    <Button className="min-h-10 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/40" type="button" disabled={handoffBusy} data-testid="office-new-xlsx" onClick={() => void createBlank("xlsx")}><FileSpreadsheet size={16} /> {L("새 엑셀 시트 (XLSX)", "New Excel sheet (XLSX)")}</Button>
    <Button className="min-h-10 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/40" type="button" disabled={handoffBusy} data-testid="office-new-pptx" onClick={() => void createBlank("pptx")}><Presentation size={16} /> {L("새 프레젠테이션 (PPTX)", "New presentation (PPTX)")}</Button>
   </div>
   <div className="mt-3.5 grid gap-2" data-testid="office-landing-drop">
    <FileDropZone files={[]} onFiles={openDroppedFile} accept={OFFICE_ACCEPT} hint={L("파일을 놓으면 준비부터 문서 열기까지 자동으로 진행합니다.", "Drop a file to prepare the editor and open it automatically.")} accent="coral" disabled={handoffBusy} />
    <small className="text-center text-xs text-muted-foreground">{handoffBusy ? L("집중 편집 화면으로 이동하는 중…", "Opening the focused editor workspace…") : L("DOCX·DOC·ODT·XLSX·XLS·ODS·PPTX·PPT·ODP · 한 파일", "DOCX, DOC, ODT, XLSX, ODS, PPTX, PPT or ODP · one file")}</small>
    {handoffError && <UtilityNotice className="justify-center text-center" kind="error" role="alert">{handoffError}</UtilityNotice>}
   </div>
   <div className="mt-2 text-center">
    <Link to={markdownPath} data-testid="office-to-markdown-link" className="text-sm font-bold text-primary underline">{L("편집 없이 내용만 빠르게 보기 → 문서 → Markdown", "View content quickly without editing → Document to Markdown")}</Link>
   </div>
  </UtilitySectionCard>

  <Card className="flex items-start gap-2.5 rounded-2xl border-primary/20 bg-primary/10 p-3.5 text-primary shadow-none dark:text-primary"><ShieldCheck className="mt-0.5 shrink-0" size={16} /><span className="flex flex-col gap-0.5"><strong className="text-[13px] text-foreground">{L("문서는 현재 브라우저 안에서만 열고 저장합니다.", "Documents are opened and saved only in your current browser.")}</strong><small className="text-xs leading-relaxed text-muted-foreground">{L("파일은 브라우저 안에서만 처리되며 서버로 업로드되지 않습니다.", "Files are processed only inside your browser with no server upload.")}</small><small className="text-xs leading-relaxed text-muted-foreground">{L("매크로 실행과 외부 문서 갱신은 열 때 차단합니다. 중요한 문서는 저장한 파일을 원래 프로그램에서도 확인하세요.", "Macro execution and external document updates are blocked on open. Verify important saved files in their original application.")}</small></span></Card>

  <ToolGuideWrapper slug="officeEditor" />
 </UtilityPage>;
}

function FormatCard({ icon, name, extensions }: { icon: ReactNode; name: string; extensions: string }) {
 return <Card className="flex min-h-28 flex-col items-start justify-center gap-1 rounded-[15px] bg-muted p-[17px] text-primary shadow-none max-[620px]:min-h-21 dark:text-primary">{icon}<strong className="text-base text-foreground">{name}</strong><span className="text-[13px] text-muted-foreground">{extensions}</span></Card>;
}
