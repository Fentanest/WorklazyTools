import { AlertTriangle, Download, Image as ImageIcon, Info, MonitorUp, ShieldCheck } from "lucide-react";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";

import { useHandoffReceiver } from "../../app/useHandoffReceiver";
import { PrivacyBanner } from "../../components/PrivacyBanner";
import { ToolIntro } from "../../components/ToolIntro";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { FileDropZone, PageHeader } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { UtilityNotice, UtilityPage, UtilitySectionCard } from "../../components/UtilitySurface";
import { withSiteBasePath } from "../../app/siteBasePath";
import { useAppLanguage, useLocalizedPath } from "../../i18n/routing";
import { openInPhotoEditor, PHOTO_EDITOR_IMAGE_ACCEPT, isPhotoEditorImageFile } from "./photoEditorHandoff";
import { photoEditorMessages, type PhotoEditorNoticeId } from "./photoEditorMessages";

const noticeIcons: Record<PhotoEditorNoticeId, ReactNode> = {
  beta: <Info size={16} />,
  download: <Download size={16} />,
  "no-autosave": <AlertTriangle size={16} />,
  "local-only": <ShieldCheck size={16} />,
  desktop: <MonitorUp size={16} />,
  "screen-reader": <ImageIcon size={16} />,
};

export function PhotoEditorLandingPage() {
  const language = useAppLanguage();
  const messages = useMemo(() => photoEditorMessages(language), [language]);
  const appPath = useLocalizedPath("/tools/photo-editor/app/");
  const quickEditorPath = useLocalizedPath("/tools/image-studio");
  const appDocumentPath = withSiteBasePath(appPath, import.meta.env.BASE_URL);
  const navigate = useNavigate();
  const [handoffBusy, setHandoffBusy] = useState(false);
  const [handoffError, setHandoffError] = useState<string>();

  const forwardFile = useCallback(async (file: File) => {
    setHandoffBusy(true);
    setHandoffError(undefined);
    try {
      await openInPhotoEditor(file, appPath, appDocumentPath, { navigate, source: "photo-editor-landing" });
      return true;
    } catch {
      setHandoffBusy(false);
      setHandoffError(messages.handoffError);
      return false;
    }
  }, [appDocumentPath, appPath, messages.handoffError, navigate]);

  const openFiles = async (files: File[]) => {
    const file = files.at(-1);
    if (!file || handoffBusy) return;
    if (!isPhotoEditorImageFile(file)) {
      setHandoffError(messages.unsupportedFile);
      return;
    }
    await forwardFile(file);
  };

  useHandoffReceiver("photo-editor", {
    kind: "inspection",
    invalidate: () => { setHandoffBusy(false); },
    receive: async (entry, context) => {
      const file = entry.files[0];
      if (!file || context.signal.aborted) {
        return { status: "rejected", accepted: [], rejected: file ? [{ file, reasonCode: "closed" }] : [] };
      }
      const forwarded = await forwardFile(file);
      return forwarded
        ? { status: "accepted", accepted: [file], rejected: [] }
        : { status: "rejected", accepted: [], rejected: [{ file, reasonCode: "unavailable" }] };
    },
  });

  return <UtilityPage toolId="photo-editor">
    <PageHeader
      intro={<ToolIntro toolId="photo-editor" guideSlug="photoEditor" />}
      eyebrow={messages.eyebrow}
      title={messages.title}
      description={messages.description}
    >
      <PrivacyBanner compact />
    </PageHeader>

    <Card className="mb-[15px] gap-0 rounded-3xl p-5 shadow-none">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-heading text-lg font-medium">{messages.noticesTitle}</h2>
        <span className="text-sm font-bold text-primary">{messages.provider}</span>
      </div>
      <ul className="grid list-none gap-2.5 p-0 max-[820px]:grid-cols-1 min-[821px]:grid-cols-2" data-testid="photo-editor-notices">
        {messages.notices.map((notice) => (
          <li
            key={notice.id}
            data-testid={`photo-editor-notice-${notice.id}`}
            className="flex items-start gap-2.5 rounded-2xl border border-border bg-muted/40 p-3 text-sm leading-relaxed"
          >
            <span className="mt-0.5 shrink-0 text-primary" aria-hidden="true">{noticeIcons[notice.id]}</span>
            <span>
              {notice.text}
              {notice.id === "screen-reader" && (
                <>{" "}<Link to={quickEditorPath} data-testid="photo-editor-quick-editor-link" className="font-bold text-primary underline">{messages.quickEditorLink}</Link></>
              )}
            </span>
          </li>
        ))}
      </ul>
    </Card>

    <UtilitySectionCard title={messages.startTitle} description={messages.startDescription}>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Button
          render={<Link to={appPath} />}
          size="lg"
          className="min-w-44 rounded-xl bg-primary font-bold text-primary-foreground hover:bg-primary/90"
          data-testid="photo-editor-open-app"
        >
          {messages.openApp}
        </Button>
        <span className="text-sm text-muted-foreground">{messages.provider}</span>
      </div>
      <div className="grid gap-2" data-testid="photo-editor-landing-drop">
        <FileDropZone
          files={[]}
          onFiles={openFiles}
          accept={PHOTO_EDITOR_IMAGE_ACCEPT}
          hint={messages.dropHint}
          accent="pink"
          disabled={handoffBusy}
        />
        <small className="text-center text-xs text-muted-foreground">
          {handoffBusy ? messages.statusLoading : messages.fileTypeHint}
        </small>
        {handoffError && <UtilityNotice className="justify-center text-center" kind="error" role="alert">{handoffError}</UtilityNotice>}
      </div>
    </UtilitySectionCard>

    <ToolGuideWrapper slug="photoEditor" />
  </UtilityPage>;
}
