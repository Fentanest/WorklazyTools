import { ArrowLeft, Download, FileText, LoaderCircle, RefreshCw, Repeat2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { hasDocumentHandoff, takeDocumentHandoff } from "../../app/documentHandoff";
import { acceptsFile } from "../../app/fileAccepts";
import { stageHandoff } from "../../app/memoryHandoff";
import { useUnsavedWorkGuard } from "../../app/toolState";
import { useHandoffReceiver } from "../../app/useHandoffReceiver";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { UtilityNotice } from "../../components/UtilitySurface";
import { useAppLanguage, useLocalizedPath } from "../../i18n/routing";
import { cn } from "../../lib/utils";
import { photoEditorMessages, shouldShowPhotoCraftLanguageHint } from "./photoEditorMessages";
import {
  injectFileDropToPhotoCraft,
  installPhotoCraftFrameGuards,
  isPhotoCraftMobileOrTouchViewport,
  observePhotoCraftBoot,
  photocraftIframeUrl,
} from "./photocraftBridge";

type BootStatus = "loading" | "ready" | "error" | "cancelled";

export function PhotoEditorAppPage() {
  const language = useAppLanguage();
  const messages = useMemo(() => photoEditorMessages(language), [language]);
  const navigate = useNavigate();
  const landingPath = useLocalizedPath("/tools/photo-editor/");
  const quickEditorPath = useLocalizedPath("/tools/image-studio");
  const iframeUrl = useMemo(() => photocraftIframeUrl(import.meta.env.BASE_URL), []);
  const [mobileDevice] = useState(() => isPhotoCraftMobileOrTouchViewport());
  const [mobileProceed, setMobileProceed] = useState(false);
  const gateActive = mobileDevice && !mobileProceed;

  const [handoffFile, setHandoffFile] = useState<File>();
  const [status, setStatus] = useState<BootStatus>("loading");
  const [elapsed, setElapsed] = useState(0);
  const [bootDetail, setBootDetail] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [frameActive, setFrameActive] = useState(true);
  const [frameGeneration, setFrameGeneration] = useState(0);

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const escapeTargetRef = useRef<HTMLAnchorElement>(null);
  const guardCleanupRef = useRef<(() => void) | undefined>(undefined);
  const bootAbortRef = useRef<AbortController | undefined>(undefined);
  const startedAtRef = useRef(0);
  const injectedFileRef = useRef<File | undefined>(undefined);
  const statusRef = useRef<BootStatus>("loading");

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    let cancelled = false;
    if (hasDocumentHandoff("photo-editor")) {
      void takeDocumentHandoff<{ file: File }>("photo-editor")
        .then((payload) => {
          if (!cancelled && payload?.file) setHandoffFile(payload.file);
        })
        .catch(() => {
          if (!cancelled) setNotice(messages.handoffError);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [messages.handoffError]);

  useHandoffReceiver("photo-editor", {
    kind: "inspection",
    invalidate: () => {},
    receive: (entry, context) => {
      const file = entry.files[0];
      if (!file || context.signal.aborted) {
        return { status: "rejected", accepted: [], rejected: file ? [{ file, reasonCode: "closed" }] : [] };
      }
      setHandoffFile(file);
      return { status: "accepted", accepted: [file], rejected: [] };
    },
  });

  const editorReady = !gateActive && frameActive && status === "ready";
  useUnsavedWorkGuard("photo-editor", Boolean(handoffFile) || editorReady, { kind: "files", scopePath: "/tools/photo-editor/app" });

  useEffect(() => {
    if (status !== "loading") return;
    startedAtRef.current = Date.now();
    const timer = window.setInterval(
      () => setElapsed(Math.floor((Date.now() - startedAtRef.current) / 1000)),
      1000,
    );
    return () => window.clearInterval(timer);
  }, [status]);

  const startBootWatch = useCallback((iframe: HTMLIFrameElement) => {
    bootAbortRef.current?.abort();
    const controller = new AbortController();
    bootAbortRef.current = controller;
    startedAtRef.current = Date.now();
    setElapsed(0);
    setBootDetail(undefined);
    setStatus("loading");
    observePhotoCraftBoot(iframe, {
      signal: controller.signal,
      onReady: () => {
        if (controller.signal.aborted) return;
        setStatus("ready");
      },
      onError: (detail) => {
        if (controller.signal.aborted) return;
        setBootDetail(detail);
        setStatus("error");
      },
    });
  }, []);

  useEffect(() => {
    if (gateActive || !frameActive) return;
    const iframe = iframeRef.current;
    if (!iframe) return;
    const cleanup = installPhotoCraftFrameGuards(
      iframe,
      iframeUrl,
      () => escapeTargetRef.current?.focus(),
      () => setNotice(messages.navigationRecovered),
    );
    guardCleanupRef.current = cleanup;
    startBootWatch(iframe);
    return () => {
      cleanup();
      if (guardCleanupRef.current === cleanup) guardCleanupRef.current = undefined;
      bootAbortRef.current?.abort();
      bootAbortRef.current = undefined;
    };
  }, [gateActive, frameActive, frameGeneration, iframeUrl, messages.navigationRecovered, startBootWatch]);

  useEffect(() => {
    if (status !== "ready") {
      injectedFileRef.current = undefined;
      return;
    }
    if (!handoffFile || injectedFileRef.current === handoffFile) return;
    const iframe = iframeRef.current;
    if (!iframe) return;
    injectedFileRef.current = handoffFile;
    const injected = injectFileDropToPhotoCraft(iframe, handoffFile);
    setNotice(injected ? messages.fileInjected : messages.injectFailed);
  }, [handoffFile, messages.fileInjected, messages.injectFailed, status]);

  const restartFrame = () => {
    bootAbortRef.current?.abort();
    bootAbortRef.current = undefined;
    guardCleanupRef.current?.();
    guardCleanupRef.current = undefined;
    setBootDetail(undefined);
    setNotice(undefined);
    setElapsed(0);
    setStatus("loading");
    setFrameActive(true);
    setFrameGeneration((generation) => generation + 1);
  };

  const cancelBoot = () => {
    bootAbortRef.current?.abort();
    bootAbortRef.current = undefined;
    guardCleanupRef.current?.();
    guardCleanupRef.current = undefined;
    setFrameActive(false);
    setStatus("cancelled");
    setElapsed(0);
  };

  const downloadHandoff = () => {
    if (!handoffFile) return;
    const url = URL.createObjectURL(handoffFile);
    const link = document.createElement("a");
    link.href = url;
    link.download = handoffFile.name;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  };

  const openQuickEditor = () => {
    if (!handoffFile || !acceptsFile("image-edit", handoffFile)) {
      navigate(quickEditorPath);
      return;
    }
    const token = stageHandoff({
      receiverId: "image-edit",
      entryPath: "/tools/image-studio",
      files: [handoffFile],
      tab: "edit",
      origin: "user-input",
      source: "photo-editor-mobile-gate",
    });
    navigate(quickEditorPath, { state: { wlHandoff: token } });
  };

  const reinject = () => {
    const iframe = iframeRef.current;
    if (!iframe || !handoffFile || status !== "ready") {
      setNotice(messages.reinjectPending);
      return;
    }
    const injected = injectFileDropToPhotoCraft(iframe, handoffFile);
    setNotice(injected ? messages.fileInjected : messages.injectFailed);
  };

  const browserLanguage = typeof navigator !== "undefined" ? navigator.language : "";
  const showLanguageHint = shouldShowPhotoCraftLanguageHint(language, browserLanguage);
  const bootErrorMessage = /download/i.test(bootDetail ?? "")
    ? messages.bootDownloadError
    : messages.bootStoppedError;
  const statusText = status === "loading"
    ? messages.statusLoading
    : status === "ready"
      ? messages.statusReady
      : status === "error"
        ? messages.statusError
        : messages.statusCancelled;

  if (gateActive) {
    return (
      <div data-tool-page="photo-editor-app" data-ad-unavailable="true" className="mx-auto w-full max-w-none pt-[61px] pb-[52px] max-[820px]:pt-4 max-[820px]:pb-[calc(92px+env(safe-area-inset-bottom))]">
        <Card data-testid="photo-editor-mobile-gate" className="mx-auto max-w-2xl gap-4 rounded-3xl p-6">
          <h1 className="font-heading text-2xl font-medium">{messages.mobileGateTitle}</h1>
          <p className="text-sm leading-relaxed text-muted-foreground">{messages.mobileGateDescription}</p>
          <div className="flex flex-wrap gap-2">
            {handoffFile && acceptsFile("image-edit", handoffFile) ? (
              <Button type="button" className="min-h-11 rounded-xl font-bold" data-testid="photo-editor-mobile-quick" onClick={openQuickEditor}>
                {messages.mobileQuickLink}
              </Button>
            ) : (
              <Button render={<Link to={quickEditorPath} />} className="min-h-11 rounded-xl font-bold" data-testid="photo-editor-mobile-quick">
                {messages.mobileQuickLink}
              </Button>
            )}
            <Button type="button" variant="secondary" className="min-h-11 rounded-xl font-bold" data-testid="photo-editor-mobile-proceed" onClick={() => setMobileProceed(true)}>
              {messages.mobileProceed}
            </Button>
            {handoffFile && (
              <Button type="button" variant="outline" className="min-h-11 rounded-xl font-bold" data-testid="photo-editor-mobile-download" onClick={downloadHandoff}>
                <Download size={16} /> {messages.downloadHandoff}
              </Button>
            )}
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div
      data-tool-page="photo-editor-app"
      data-ad-unavailable="true"
      className="mx-auto w-full max-w-none pt-[61px] pb-[52px] motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-500 max-[820px]:pt-4 max-[820px]:pb-[calc(92px+env(safe-area-inset-bottom))]"
    >
      <div
        data-testid="photo-editor-app-toolbar"
        className="mb-3 flex flex-wrap items-center gap-2 rounded-2xl border border-border bg-card/95 p-[11px] shadow-lg backdrop-blur-lg"
      >
        <Link
          ref={escapeTargetRef}
          to={landingPath}
          data-testid="photo-editor-escape-target"
          className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-secondary px-3 text-sm font-bold text-secondary-foreground transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/40"
        >
          <ArrowLeft size={15} /> {messages.backToOverview}
        </Link>

        <span className="flex min-w-0 flex-1 items-center gap-2 text-primary" data-testid="photo-editor-file-status">
          <FileText className="shrink-0" size={17} />
          <span className="flex min-w-0 flex-col gap-0.5">
            <strong className="max-w-[420px] overflow-hidden text-ellipsis whitespace-nowrap text-sm text-foreground">
              {handoffFile ? handoffFile.name : messages.title}
            </strong>
            <small className="text-xs text-muted-foreground">{statusText}</small>
          </span>
        </span>

        <span
          data-testid="photo-editor-status-badge"
          data-status={status}
          className={cn(
            "inline-flex min-h-8 items-center gap-1.5 rounded-full px-3 text-xs font-bold",
            status === "ready" && "bg-[var(--brand-soft)] text-primary",
            status === "loading" && "bg-muted text-muted-foreground",
            status === "error" && "bg-destructive/10 text-destructive",
            status === "cancelled" && "bg-muted text-muted-foreground",
          )}
        >
          {status === "loading" && <LoaderCircle className="animate-spin" size={13} />}
          {statusText}
          {status === "loading" && <span>· {messages.elapsed(elapsed)}</span>}
        </span>

        {status === "loading" && (
          <Button type="button" variant="secondary" className="min-h-10 rounded-xl font-bold" data-testid="photo-editor-cancel" onClick={cancelBoot}>
            {messages.cancel}
          </Button>
        )}
        {status === "error" && (
          <Button type="button" className="min-h-10 rounded-xl font-bold" data-testid="photo-editor-retry" onClick={restartFrame}>
            <RefreshCw size={15} /> {messages.retry}
          </Button>
        )}
        {status === "cancelled" && (
          <Button type="button" className="min-h-10 rounded-xl font-bold" data-testid="photo-editor-reopen" onClick={restartFrame}>
            {messages.reopen}
          </Button>
        )}

        {handoffFile && (
          <>
            <Button type="button" variant="secondary" className="min-h-10 rounded-xl font-bold" data-testid="photo-editor-reinject" onClick={reinject}>
              <Repeat2 size={15} /> {messages.reinject}
            </Button>
            <Button type="button" variant="secondary" className="min-h-10 rounded-xl font-bold" data-testid="photo-editor-download-handoff" onClick={downloadHandoff}>
              <Download size={15} /> {messages.downloadHandoff}
            </Button>
          </>
        )}
      </div>

      {showLanguageHint && (
        <p data-testid="photo-editor-lang-hint" className="mb-2 text-xs text-muted-foreground">
          {messages.languageHint}
        </p>
      )}

      {notice && (
        <UtilityNotice className="mb-2" kind="info" data-testid="photo-editor-notice">
          {notice}
        </UtilityNotice>
      )}
      {status === "error" && (
        <UtilityNotice className="mb-2" kind="error" role="alert" data-testid="photo-editor-boot-error">
          <div className="flex flex-col">
            <strong>{messages.statusError}</strong>
            <span>{bootErrorMessage}</span>
          </div>
        </UtilityNotice>
      )}
      {status === "cancelled" && (
        <UtilityNotice className="mb-2" kind="info" data-testid="photo-editor-cancelled">
          <div className="flex flex-col">
            <strong>{messages.cancelledTitle}</strong>
            <span>{messages.cancelledDescription}</span>
          </div>
        </UtilityNotice>
      )}

      {frameActive ? (
        <div className="overflow-hidden rounded-2xl border border-border bg-[#262626] shadow-lg">
          <iframe
            key={frameGeneration}
            ref={iframeRef}
            src={iframeUrl}
            title={messages.iframeTitle}
            data-testid="photo-editor-iframe"
            allow="fullscreen; clipboard-read; clipboard-write"
            allowFullScreen
            className="block h-[max(680px,calc(100vh-170px))] w-full border-0 bg-[#262626]"
            onLoad={() => {
              const iframe = iframeRef.current;
              if (iframe && statusRef.current === "ready") startBootWatch(iframe);
            }}
          />
        </div>
      ) : (
        <Card className="grid min-h-64 place-items-center gap-3 rounded-2xl p-8 text-center" data-testid="photo-editor-frame-closed">
          <strong className="text-base">{messages.cancelledTitle}</strong>
          <p className="max-w-md text-sm text-muted-foreground">{messages.cancelledDescription}</p>
          <Button type="button" className="min-h-10 rounded-xl font-bold" data-testid="photo-editor-reopen-panel" onClick={restartFrame}>
            {messages.reopen}
          </Button>
        </Card>
      )}
    </div>
  );
}
