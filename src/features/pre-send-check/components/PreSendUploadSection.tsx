import { ChevronDown, ChevronUp, FileText, KeyRound, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { FileDropZone, formatBytes } from "../../../components/ui";
import { Button } from "../../../components/ui/button";
import { Card } from "../../../components/ui/card";
import { UtilityInput } from "../../../components/UtilitySurface";
import type { PreflightDocument, PreflightFormat } from "../types.ts";

export interface PreSendPasswordPrompt {
  target: "main" | "predecessor";
  fileName: string;
  message: string;
  wrong: boolean;
}

export interface PreSendUploadSectionProps {
  mainFile?: File;
  mainDocument?: PreflightDocument;
  predecessorFile?: File;
  predecessorDocument?: PreflightDocument;
  orderPossiblyReversed: boolean;
  passwordPrompt: PreSendPasswordPrompt | null;
  busy: boolean;
  onSelectMain: (file: File) => void;
  onSelectPredecessor: (file: File) => void;
  onRemoveMain: () => void;
  onRemovePredecessor: () => void;
  onSwapOrder: () => void;
  onLoadSample: () => void;
  onSubmitPassword: (password: string) => void;
  onCancelPassword: () => void;
}

function extensionLabel(file: File): string {
  const dot = file.name.lastIndexOf(".");
  return dot > 0 && dot < file.name.length - 1 ? file.name.slice(dot + 1).toUpperCase() : "FILE";
}

function FileChip({
  file,
  document,
  removeLabel,
  onRemove,
}: {
  file: File;
  document?: PreflightDocument;
  removeLabel: string;
  onRemove: () => void;
}) {
  const formatLabel: PreflightFormat | string = document?.actualFormat ?? extensionLabel(file);
  return (
    <div className="flex min-w-0 items-center gap-2.5 rounded-2xl border border-border bg-secondary p-2.5">
      <span className="grid h-9 w-12 shrink-0 place-items-center rounded-xl bg-primary/10 text-xs font-extrabold text-primary">
        {String(formatLabel).toUpperCase()}
      </span>
      <span className="min-w-0 flex-1">
        <strong data-user-content="true" lang="und" className="block truncate text-sm">{file.name}</strong>
        <small className="mt-0.5 block text-xs text-muted-foreground">{formatBytes(file.size)}</small>
      </span>
      <Button variant="ghost" size="icon-sm" aria-label={removeLabel} onClick={onRemove}>
        <Trash2 size={16} />
      </Button>
    </div>
  );
}

export function PreSendUploadSection({
  mainFile,
  mainDocument,
  predecessorFile,
  predecessorDocument,
  orderPossiblyReversed,
  passwordPrompt,
  busy,
  onSelectMain,
  onSelectPredecessor,
  onRemoveMain,
  onRemovePredecessor,
  onSwapOrder,
  onLoadSample,
  onSubmitPassword,
  onCancelPassword,
}: PreSendUploadSectionProps) {
  const { t } = useTranslation("features");
  const tf = (key: string, defaultValue: string, options?: Record<string, unknown>) =>
    String(t(`preSendCheck.${key}` as never, { defaultValue, ...(options ?? {}) } as never));
  const [predecessorExpanded, setPredecessorExpanded] = useState(false);
  const [password, setPassword] = useState("");

  useEffect(() => {
    setPassword("");
  }, [passwordPrompt?.fileName, passwordPrompt?.target, passwordPrompt?.wrong]);

  useEffect(() => {
    if (predecessorFile) setPredecessorExpanded(true);
  }, [predecessorFile]);

  return (
    <Card as="section" className="mb-4 gap-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-heading text-base font-medium">{tf("upload.title", "Choose the document to check")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {tf("upload.description", "The file stays in this browser tab and is never uploaded.")}
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={onLoadSample} disabled={busy}>
          {tf("upload.loadSample", "Try a sample document")}
        </Button>
      </div>

      <FileDropZone
        label={tf("upload.mainLabel", "Main document")}
        hint={tf("upload.mainHint", "HWPX, HWP, DOCX or DOC · up to 50 MiB")}
        accept=".hwpx,.hwp,.docx,.doc"
        files={mainFile ? [mainFile] : []}
        onFiles={(files) => {
          const next = files[0];
          if (next) onSelectMain(next);
        }}
        accent="blue"
        disabled={busy}
      />
      {mainFile && (
        <FileChip
          file={mainFile}
          document={mainDocument}
          removeLabel={tf("upload.removeMain", "Remove main document")}
          onRemove={onRemoveMain}
        />
      )}

      <div className="rounded-2xl border border-border bg-background p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            variant="outline"
            size="sm"
            aria-expanded={predecessorExpanded}
            onClick={() => setPredecessorExpanded((current) => !current)}
          >
            {predecessorExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            {tf("upload.predecessorToggle", "Compare with predecessor original")}
          </Button>
          {predecessorExpanded && mainFile && predecessorFile && (
            <Button
              variant={orderPossiblyReversed ? "default" : "outline"}
              size="sm"
              onClick={onSwapOrder}
              disabled={busy}
            >
              <RefreshCw size={15} />
              {tf("upload.swapOrder", "Swap documents")}
            </Button>
          )}
        </div>
        {!predecessorExpanded && predecessorFile && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <div className="min-w-0 flex-1">
              <FileChip
                file={predecessorFile}
                document={predecessorDocument}
                removeLabel={tf("upload.removePredecessor", "Remove predecessor document")}
                onRemove={onRemovePredecessor}
              />
            </div>
            {mainFile && (
              <Button
                variant={orderPossiblyReversed ? "default" : "outline"}
                size="sm"
                onClick={onSwapOrder}
                disabled={busy}
              >
                <RefreshCw size={15} />
                {tf("upload.swapOrder", "Swap documents")}
              </Button>
            )}
          </div>
        )}
        {predecessorExpanded && (
          <div className="mt-3 space-y-3">
            <p className="text-sm text-muted-foreground">
              {tf("upload.predecessorFamilyHint", "Use the same format family as the main document: Word with Word, Hangul with Hangul.")}
            </p>
            {orderPossiblyReversed && mainFile && predecessorFile && (
              <p className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
                {tf("upload.orderPossiblyReversed", "The modification dates suggest the main and predecessor documents may be swapped.")}
              </p>
            )}
            <FileDropZone
              label={tf("upload.predecessorLabel", "Predecessor original")}
              hint={tf("upload.predecessorHint", "Same format family · up to 50 MiB")}
              accept=".hwpx,.hwp,.docx,.doc"
              files={predecessorFile ? [predecessorFile] : []}
              onFiles={(files) => {
                const next = files[0];
                if (next) onSelectPredecessor(next);
              }}
              accent="blue"
              disabled={busy}
            />
            {predecessorFile && (
              <FileChip
                file={predecessorFile}
                document={predecessorDocument}
                removeLabel={tf("upload.removePredecessor", "Remove predecessor document")}
                onRemove={onRemovePredecessor}
              />
            )}
          </div>
        )}
      </div>

      {passwordPrompt && (
        <form
          className="space-y-3 rounded-2xl border border-border bg-secondary p-4"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmitPassword(password);
          }}
        >
          <div className="flex items-start gap-2">
            <KeyRound size={18} className="mt-0.5 shrink-0 text-primary" aria-hidden="true" />
            <div className="min-w-0">
              <h3 className="text-sm font-bold">
                {passwordPrompt.target === "main"
                  ? tf("password.mainTitle", "The main document is password-protected")
                  : tf("password.predecessorTitle", "The predecessor document is password-protected")}
              </h3>
              <p data-user-content="true" lang="und" className="mt-1 break-all text-sm text-muted-foreground">
                {passwordPrompt.fileName}
              </p>
              <p className="mt-1 text-sm text-muted-foreground">{passwordPrompt.message}</p>
            </div>
          </div>
          <label className="block text-sm font-bold text-muted-foreground">
            {tf("password.label", "Document password")}
            <UtilityInput
              className="mt-1.5"
              type="password"
              autoComplete="off"
              value={password}
              placeholder={tf("password.placeholder", "Enter the document password")}
              onChange={(event) => setPassword(event.currentTarget.value)}
              aria-invalid={passwordPrompt.wrong ? true : undefined}
              disabled={busy}
            />
          </label>
          {passwordPrompt.wrong && (
            <p role="alert" className="text-sm font-semibold text-destructive">
              {tf("password.wrong", "The password was not accepted. Check it and try again.")}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={busy || password.length === 0}>
              {tf("password.submit", "Unlock and inspect")}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={onCancelPassword}>
              {tf("password.cancel", "Cancel")}
            </Button>
          </div>
        </form>
      )}

      {!mainFile && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <FileText size={16} aria-hidden="true" />
          <span>{tf("upload.emptyHint", "Add a document to start the automatic check.")}</span>
        </div>
      )}
    </Card>
  );
}
