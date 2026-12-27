import { AlertTriangle, ExternalLink, Lock } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../../../components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "../../../components/ui/sheet";
import { UtilityInput, UtilityNotice } from "../../../components/UtilitySurface";
import {
  pickLocalized,
  type MetadataScrubPlan,
  type PatchPlan,
  type PreflightDocument,
  type PreflightFinding,
  type PreflightLanguage,
  type TextPatchOperation,
} from "../types.ts";
import type { PreSendPatchSelection } from "./PreSendFindingList";

export interface PreSendPatchDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  language: PreflightLanguage;
  document?: PreflightDocument;
  findings: PreflightFinding[];
  patchSelections: Record<string, PreSendPatchSelection>;
  applying: boolean;
  error: string | null;
  profileName?: string;
  scrubMetadataDefault: boolean;
  scrubPreviewDefault: boolean;
  onOpenOfficeEditor: () => void;
  onApplyPatch: (plan: PatchPlan) => Promise<void> | void;
}

type FieldAction = "keep" | "clear" | "replace";

function CheckboxRow({
  checked,
  onChange,
  disabled,
  label,
  description,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  label: ReactNode;
  description?: string;
}) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input
        type="checkbox"
        className="mt-1"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      <span className="min-w-0">
        <span className="block font-medium">{label}</span>
        {description && <span className="mt-0.5 block text-xs text-muted-foreground">{description}</span>}
      </span>
    </label>
  );
}

export function PreSendPatchDrawer({
  open,
  onOpenChange,
  language,
  document,
  findings,
  patchSelections,
  applying,
  error,
  profileName,
  scrubMetadataDefault,
  scrubPreviewDefault,
  onOpenOfficeEditor,
  onApplyPatch,
}: PreSendPatchDrawerProps) {
  const { t } = useTranslation("features");
  const tf = (key: string, defaultValue: string, options?: Record<string, unknown>) =>
    String(t(`preSendCheck.${key}` as never, { defaultValue, ...(options ?? {}) } as never));

  const [creatorAction, setCreatorAction] = useState<FieldAction>("keep");
  const [creatorReplacement, setCreatorReplacement] = useState("");
  const [lastModifiedAction, setLastModifiedAction] = useState<FieldAction>("keep");
  const [lastModifiedReplacement, setLastModifiedReplacement] = useState("");
  const [clearTitle, setClearTitle] = useState(false);
  const [clearSubject, setClearSubject] = useState(false);
  const [clearKeywords, setClearKeywords] = useState(false);
  const [clearDescription, setClearDescription] = useState(false);
  const [clearCompany, setClearCompany] = useState(false);
  const [clearManager, setClearManager] = useState(false);
  const [resetRevision, setResetRevision] = useState(false);
  const [resetTotalEditingTime, setResetTotalEditingTime] = useState(false);
  const [clearLastPrinted, setClearLastPrinted] = useState(false);
  const [clearCustomNames, setClearCustomNames] = useState<string[]>([]);
  const [removeComments, setRemoveComments] = useState(false);
  const [acceptAllTrackedChanges, setAcceptAllTrackedChanges] = useState(false);
  const [previewScrubOn, setPreviewScrubOn] = useState(false);
  const [stripMediaExif, setStripMediaExif] = useState(false);
  const [stripMediaAltTextPaths, setStripMediaAltTextPaths] = useState(false);
  const [fallbackError, setFallbackError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setCreatorAction(scrubMetadataDefault ? "clear" : "keep");
    setLastModifiedAction(scrubMetadataDefault ? "clear" : "keep");
    setCreatorReplacement(profileName ?? "");
    setLastModifiedReplacement(profileName ?? "");
    setClearTitle(false);
    setClearSubject(false);
    setClearKeywords(false);
    setClearDescription(false);
    setClearCompany(false);
    setClearManager(false);
    setResetRevision(false);
    setResetTotalEditingTime(false);
    setClearLastPrinted(false);
    setClearCustomNames([]);
    setRemoveComments(false);
    setAcceptAllTrackedChanges(false);
    setPreviewScrubOn(scrubPreviewDefault);
    setStripMediaExif(false);
    setStripMediaAltTextPaths(false);
    setFallbackError(null);
  }, [open, document?.sha256, profileName, scrubMetadataDefault, scrubPreviewDefault]);

  const isHwpx = document?.actualFormat === "hwpx";
  const isDocx = document?.actualFormat === "docx";
  const metadata = document?.metadata;
  const customProperties = metadata?.customProperties ?? [];
  const commentsCount = document ? document.segments.filter((segment) => segment.zone === "comment").length : 0;
  const tracked = document?.trackedChangeSummary;
  const canAcceptAll = isDocx && tracked?.canAutoAcceptAll === true;
  const exifTargetCount = document?.media.filter((item) => item.exif).length ?? 0;
  const altTextTargetCount = document?.media.filter((item) => item.altText).length ?? 0;

  const { operations, previews, manualFixItems } = useMemo(() => {
    const ops: TextPatchOperation[] = [];
    const previewItems: Array<{
      id: string;
      action: "FX1" | "FX2";
      ruleId: string;
      originalText: string;
      replacementText: string;
      crossesStyleBoundary: boolean;
    }> = [];
    const manualItems: PreflightFinding[] = [];
    if (!document?.patchable) return { operations: ops, previews: previewItems, manualFixItems: manualItems };
    for (const finding of findings) {
      const patch = finding.patch;
      if (!patch) continue;
      if (!patch.autoPatchable) {
        manualItems.push(finding);
        continue;
      }
      if (patch.action !== "FX1" && patch.action !== "FX2") continue;
      const selection = patchSelections[finding.id];
      if (!selection?.selected) continue;
      if (!patch.segmentId || patch.start === undefined || patch.end === undefined || patch.originalText === undefined) continue;
      ops.push({
        id: finding.id,
        action: patch.action,
        segmentId: patch.segmentId,
        start: patch.start,
        end: patch.end,
        originalText: patch.originalText,
        replacementText: selection.replacementText,
      });
      previewItems.push({
        id: finding.id,
        action: patch.action,
        ruleId: finding.ruleId,
        originalText: patch.originalText,
        replacementText: selection.replacementText,
        crossesStyleBoundary: Boolean(patch.crossesStyleBoundary),
      });
    }
    return { operations: ops, previews: previewItems, manualFixItems: manualItems };
  }, [document, findings, patchSelections]);

  const buildPlan = (): PatchPlan => {
    const metadataScrub: MetadataScrubPlan = {};
    let hasMetadata = false;
    if (creatorAction === "clear") {
      metadataScrub.clearCreator = true;
      hasMetadata = true;
    } else if (creatorAction === "replace" && creatorReplacement.trim()) {
      metadataScrub.replaceCreator = creatorReplacement.trim();
      hasMetadata = true;
    }
    if (lastModifiedAction === "clear") {
      metadataScrub.clearLastModifiedBy = true;
      hasMetadata = true;
    } else if (lastModifiedAction === "replace" && lastModifiedReplacement.trim()) {
      metadataScrub.replaceLastModifiedBy = lastModifiedReplacement.trim();
      hasMetadata = true;
    }
    if (clearTitle) { metadataScrub.clearTitle = true; hasMetadata = true; }
    if (clearSubject) { metadataScrub.clearSubject = true; hasMetadata = true; }
    if (clearKeywords) { metadataScrub.clearKeywords = true; hasMetadata = true; }
    if (clearDescription) { metadataScrub.clearDescription = true; hasMetadata = true; }
    if (clearCompany) { metadataScrub.clearCompany = true; hasMetadata = true; }
    if (clearManager) { metadataScrub.clearManager = true; hasMetadata = true; }
    if (resetRevision) { metadataScrub.resetRevision = true; hasMetadata = true; }
    if (resetTotalEditingTime) { metadataScrub.resetTotalEditingTime = true; hasMetadata = true; }
    if (clearLastPrinted) { metadataScrub.clearLastPrinted = true; hasMetadata = true; }
    if (clearCustomNames.length > 0) {
      metadataScrub.removeCustomPropertyNames = [...clearCustomNames];
      hasMetadata = true;
    }
    const hasTextPatches = operations.length > 0;
    const previewScrub = isHwpx && (hasTextPatches || previewScrubOn);
    return {
      textPatches: operations,
      ...(hasMetadata ? { metadataScrub } : {}),
      ...(removeComments ? { removeComments: true } : {}),
      ...(canAcceptAll && acceptAllTrackedChanges ? { acceptAllTrackedChanges: true } : {}),
      ...(isHwpx ? { scrubPreviewDefault: previewScrub } : {}),
      ...(stripMediaExif && exifTargetCount > 0 ? { stripMediaExif: true } : {}),
      ...(stripMediaAltTextPaths && altTextTargetCount > 0 ? { stripMediaAltTextPaths: true } : {}),
    };
  };

  const hasCreatorChange = creatorAction === "clear" || (creatorAction === "replace" && creatorReplacement.trim() !== "");
  const hasLastModifiedChange = lastModifiedAction === "clear" || (lastModifiedAction === "replace" && lastModifiedReplacement.trim() !== "");
  const hasChanges = operations.length > 0
    || hasCreatorChange
    || hasLastModifiedChange
    || clearTitle
    || clearSubject
    || clearKeywords
    || clearDescription
    || clearCompany
    || clearManager
    || resetRevision
    || resetTotalEditingTime
    || clearLastPrinted
    || clearCustomNames.length > 0
    || removeComments
    || (canAcceptAll && acceptAllTrackedChanges)
    || (isHwpx && previewScrubOn && operations.length === 0)
    || (stripMediaExif && exifTargetCount > 0)
    || (stripMediaAltTextPaths && altTextTargetCount > 0);

  const handleApply = async () => {
    setFallbackError(null);
    try {
      await onApplyPatch(buildPlan());
    } catch {
      setFallbackError(tf("patch.applyFailed", "Could not apply the patch. Check the file and try again."));
    }
  };

  const renderFieldAction = (
    label: string,
    currentValue: string | undefined,
    action: FieldAction,
    onActionChange: (action: FieldAction) => void,
    replacement: string,
    onReplacementChange: (value: string) => void,
  ) => (
    <div className="space-y-1.5 rounded-xl border border-border bg-background p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-semibold">{label}</span>
        {currentValue && (
          <span data-user-content="true" lang="und" className="max-w-full break-all text-xs text-muted-foreground">
            {currentValue}
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={action !== "keep"}
            onChange={(event) => onActionChange(event.currentTarget.checked ? "clear" : "keep")}
          />
          {tf("patch.cleanField", "Clean this property")}
        </label>
        {action !== "keep" && (
          <select
            className="h-9 rounded-xl border border-input bg-background px-2 text-sm"
            aria-label={tf("patch.metadataAction", "Cleanup action")}
            value={action}
            onChange={(event) => onActionChange(event.currentTarget.value as FieldAction)}
          >
            <option value="clear">{tf("patch.actionClear", "Clear value")}</option>
            <option value="replace">{tf("patch.actionReplace", "Replace with my name")}</option>
          </select>
        )}
      </div>
      {action === "replace" && (
        <UtilityInput
          value={replacement}
          aria-label={tf("patch.replacementName", "Replacement name")}
          placeholder={tf("patch.replacementName", "Replacement name")}
          onChange={(event) => onReplacementChange(event.currentTarget.value)}
        />
      )}
    </div>
  );

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right">
        <SheetHeader>
          <SheetTitle>{tf("patch.title", "Patch and clean file properties")}</SheetTitle>
          <SheetDescription>
            {tf("patch.description", "Review text replacements and optional cleanup. A new checked copy is saved only after verification passes.")}
          </SheetDescription>
        </SheetHeader>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 pb-4 text-sm">
          <section className="space-y-2">
            <h3 className="font-heading text-sm font-bold">{tf("patch.textTitle", "Text replacements (FX1/FX2)")}</h3>
            {previews.length === 0 && (
              <p className="text-muted-foreground">{tf("patch.noTextPatches", "No text replacements are selected.")}</p>
            )}
            {previews.length > 0 && (
              <ul className="space-y-2">
                {previews.map((item) => (
                  <li key={item.id} className="space-y-1 rounded-xl border border-border bg-background p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-md border border-border bg-secondary px-1.5 py-0.5 font-mono text-xs font-bold">{item.ruleId}</span>
                      <span className="rounded-md border border-border bg-secondary px-1.5 py-0.5 text-xs font-bold">{item.action}</span>
                      {item.crossesStyleBoundary && (
                        <span className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 text-xs font-bold text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
                          <AlertTriangle size={12} aria-hidden="true" />
                          {tf("findings.crossesStyleBoundary", "Crosses a style boundary")}
                        </span>
                      )}
                    </div>
                    <p className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span data-user-content="true" lang="und" className="break-all rounded bg-muted px-1.5 py-0.5 font-mono">{item.originalText}</span>
                      <span aria-hidden="true">→</span>
                      <span data-user-content="true" lang="und" className="break-all rounded bg-muted px-1.5 py-0.5 font-mono">{item.replacementText}</span>
                    </p>
                  </li>
                ))}
              </ul>
            )}
            {manualFixItems.length > 0 && (
              <div className="space-y-1.5">
                <h4 className="text-xs font-bold text-muted-foreground">{tf("patch.manualFixTitle", "Items that must be edited manually")}</h4>
                <ul className="space-y-1.5">
                  {manualFixItems.map((finding) => (
                    <li key={finding.id} className="rounded-xl border border-border bg-secondary p-2.5 text-xs">
                      <span className="mr-2 rounded-md border border-border bg-card px-1.5 py-0.5 font-mono font-bold">{finding.ruleId}</span>
                      <span data-user-content="true" lang="und" className="break-all">{finding.matchedValue}</span>
                      {finding.patch?.manualFixReason && (
                        <p className="mt-1 text-muted-foreground">{pickLocalized(finding.patch.manualFixReason, language)}</p>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          <section className="space-y-2">
            <h3 className="font-heading text-sm font-bold">{tf("patch.metadataTitle", "File properties (FX3)")}</h3>
            <p className="text-xs text-muted-foreground">
              {tf("patch.metadataHint", "Only creator and last-saved-by are selected by default. Other properties stay unless you choose to clean them.")}
            </p>
            {renderFieldAction(
              tf("patch.creator", "Creator"),
              metadata?.creator,
              creatorAction,
              setCreatorAction,
              creatorReplacement,
              setCreatorReplacement,
            )}
            {renderFieldAction(
              tf("patch.lastModifiedBy", "Last saved by"),
              metadata?.lastModifiedBy,
              lastModifiedAction,
              setLastModifiedAction,
              lastModifiedReplacement,
              setLastModifiedReplacement,
            )}
            <div className="space-y-2 rounded-xl border border-border bg-background p-3">
              <CheckboxRow checked={clearTitle} onChange={setClearTitle} label={tf("patch.clearTitle", "Clear title")} />
              <CheckboxRow checked={clearSubject} onChange={setClearSubject} label={tf("patch.clearSubject", "Clear subject")} />
              <CheckboxRow checked={clearKeywords} onChange={setClearKeywords} label={tf("patch.clearKeywords", "Clear keywords")} />
              <CheckboxRow checked={clearDescription} onChange={setClearDescription} label={tf("patch.clearDescription", "Clear description")} />
              <CheckboxRow checked={clearCompany} onChange={setClearCompany} label={tf("patch.clearCompany", "Clear company")} />
              <CheckboxRow checked={clearManager} onChange={setClearManager} label={tf("patch.clearManager", "Clear manager")} />
              <CheckboxRow checked={resetRevision} onChange={setResetRevision} label={tf("patch.resetRevision", "Reset revision count")} />
              <CheckboxRow checked={resetTotalEditingTime} onChange={setResetTotalEditingTime} label={tf("patch.resetEditingTime", "Reset total editing time")} />
              <CheckboxRow checked={clearLastPrinted} onChange={setClearLastPrinted} label={tf("patch.clearLastPrinted", "Clear last printed date")} />
            </div>
            {customProperties.length > 0 && (
              <div className="space-y-2 rounded-xl border border-border bg-background p-3">
                <h4 className="text-sm font-semibold">{tf("patch.customPropsTitle", "Custom properties (kept by default)")}</h4>
                <p className="text-xs text-muted-foreground">
                  {tf("patch.customPropsWarning", "Custom properties can contain company security tags. Remove only the properties you know are safe to remove.")}
                </p>
                {customProperties.map((property) => {
                  const checked = clearCustomNames.includes(property.name);
                  return (
                    <CheckboxRow
                      key={property.name}
                      checked={checked}
                      onChange={(next) => {
                        setClearCustomNames((current) => next
                          ? [...current, property.name]
                          : current.filter((name) => name !== property.name));
                      }}
                      label={(
                        <>
                          <span data-user-content="true" lang="und" className="font-mono">{property.name}</span>
                          <span aria-hidden="true"> = </span>
                          <span data-user-content="true" lang="und" className="font-mono">{property.value}</span>
                        </>
                      )}
                    />
                  );
                })}
              </div>
            )}
          </section>

          <section className="space-y-2">
            <h3 className="font-heading text-sm font-bold">{tf("patch.commentsTitle", "Comments and memos (FX4)")}</h3>
            <p className="text-xs text-muted-foreground">
              {tf("patch.commentsCount", "Current comments or memos: {{count}}", { count: commentsCount })}
            </p>
            <CheckboxRow
              checked={removeComments}
              onChange={setRemoveComments}
              label={tf("patch.removeComments", "Remove comments and memos")}
            />
          </section>

          <section className="space-y-2">
            <h3 className="font-heading text-sm font-bold">{tf("patch.trackedTitle", "Tracked changes (FX5)")}</h3>
            {isDocx && tracked?.hasTrackedChanges && canAcceptAll && (
              <CheckboxRow
                checked={acceptAllTrackedChanges}
                onChange={setAcceptAllTrackedChanges}
                label={tf("patch.acceptTracked", "Accept all tracked changes")}
                description={tf("patch.acceptTrackedDesc", "Inserted text becomes final and deleted text is removed. Check the layout after applying.")}
              />
            )}
            {isDocx && tracked?.hasTrackedChanges && !canAcceptAll && (
              <div className="space-y-2 rounded-xl border border-border bg-secondary p-3">
                <CheckboxRow
                  checked={false}
                  onChange={() => undefined}
                  disabled
                  label={tf("patch.acceptTracked", "Accept all tracked changes")}
                />
                <p className="text-xs">
                  {tf("patch.trackedComplex", "Tracked changes include structural edits, so they cannot be accepted automatically. Accept all changes in Word, save, and add the file again.")}
                </p>
                <Button variant="outline" size="sm" onClick={onOpenOfficeEditor}>
                  <ExternalLink size={14} />
                  {tf("patch.openOfficeEditor", "Open in Office editor")}
                </Button>
                <p className="text-xs text-muted-foreground">
                  {tf("patch.officeFontsHint", "Fonts and layout may look slightly different.")}
                </p>
              </div>
            )}
            {isHwpx && tracked?.hasTrackedChanges && (
              <p className="rounded-xl border border-border bg-secondary p-3 text-xs">
                {tf("patch.trackedHwpx", "Accept all tracked changes in Hangul and save, then add the file again.")}
              </p>
            )}
            {!(tracked?.hasTrackedChanges) && (
              <p className="text-muted-foreground">{tf("patch.noTracked", "No tracked changes were detected.")}</p>
            )}
          </section>

          {isHwpx && (
            <section className="space-y-2">
              <h3 className="font-heading text-sm font-bold">{tf("patch.previewTitle", "Preview cache (FX6)")}</h3>
              {operations.length > 0 ? (
                <p className="flex items-start gap-2 rounded-xl border border-border bg-secondary p-3 text-xs">
                  <Lock size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
                  <span>{tf("patch.previewMandatory", "Because text replacements are included, the preview text is regenerated and the preview image is removed automatically.")}</span>
                </p>
              ) : (
                <CheckboxRow
                  checked={previewScrubOn}
                  onChange={setPreviewScrubOn}
                  label={tf("patch.previewRemove", "Remove preview cache (preview text and preview image)")}
                />
              )}
            </section>
          )}

          <section className="space-y-2">
            <h3 className="font-heading text-sm font-bold">{tf("patch.mediaTitle", "Embedded image metadata (FX7)")}</h3>
            <CheckboxRow
              checked={stripMediaExif}
              onChange={setStripMediaExif}
              disabled={exifTargetCount === 0}
              label={tf("patch.stripExif", "Remove EXIF and GPS from embedded images ({{count}} targets)", { count: exifTargetCount })}
            />
            <CheckboxRow
              checked={stripMediaAltTextPaths}
              onChange={setStripMediaAltTextPaths}
              disabled={altTextTargetCount === 0}
              label={tf("patch.stripAltPaths", "Remove local paths from image alt text ({{count}} targets)", { count: altTextTargetCount })}
            />
          </section>
        </div>

        <SheetFooter>
          {(error || fallbackError) && (
            <UtilityNotice kind="error" role="alert">
              <p>{error ?? fallbackError}</p>
            </UtilityNotice>
          )}
          {!hasChanges && (
            <p className="text-xs text-muted-foreground">
              {tf("patch.noChanges", "Select at least one change before applying.")}
            </p>
          )}
          <Button onClick={() => void handleApply()} disabled={applying || !hasChanges} busy={applying}>
            {applying
              ? tf("patch.applying", "Applying and verifying…")
              : tf("patch.applyButton", "Apply patches and verify")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
