import { CalendarDays, Check, ChevronDown, ChevronUp, Copy, Lock, Pencil, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { buildPreSendPresetUrl } from "../../../app/presetShareCodec.ts";
import type { PreSendRuleBooleanKey, PreSendRulePreset, RulePresetQueryState, WorkProfile } from "../../../app/workDeskTypes.ts";
import { Button } from "../../../components/ui/button";
import { Card } from "../../../components/ui/card";
import { ToggleRow } from "../../../components/ui";
import { UtilityField, UtilityInput, UtilityNotice, UtilitySelect } from "../../../components/UtilitySurface";
import type { PreflightLanguage } from "../types.ts";
import { seoulToday } from "../../work-calculator/workDate.ts";

export interface PreSendOldValueEntry {
  oldValue: string;
  newValue: string;
}

export interface PreSendCriteriaBarProps {
  language: PreflightLanguage;
  profile: WorkProfile;
  referenceDate: string;
  onReferenceDateChange: (value: string) => void;
  useProfile: boolean;
  onUseProfileChange: (value: boolean) => void;
  oldValues: PreSendOldValueEntry[];
  onAddOldValue: (oldValue: string, newValue: string) => void;
  onRemoveOldValue: (oldValue: string) => void;
  rulePreset: PreSendRulePreset;
  onRulePresetChange: (next: PreSendRulePreset) => void;
  presetQuery: RulePresetQueryState;
}

const RULE_META: Array<{
  key: PreSendRuleBooleanKey;
  labelKey: string;
  defaultLabel: string;
  descKey: string;
  defaultDesc: string;
}> = [
  { key: "checkProfile", labelKey: "rules.checkProfile.label", defaultLabel: "Compare with my profile", descKey: "rules.checkProfile.desc", defaultDesc: "Flag names, departments and contacts that differ from your profile." },
  { key: "checkOriginalAndSum", labelKey: "rules.checkOriginalAndSum.label", defaultLabel: "Compare with original and table sums", descKey: "rules.checkOriginalAndSum.desc", defaultDesc: "Compare against the predecessor file and check table totals." },
  { key: "checkPastDateZones", labelKey: "rules.checkPastDateZones.label", defaultLabel: "Past dates and date slots", descKey: "rules.checkPastDateZones.desc", defaultDesc: "Flag past due dates, old years and date arithmetic mismatches." },
  { key: "checkHolidaySchedule", labelKey: "rules.checkHolidaySchedule.label", defaultLabel: "Korean weekends and holidays", descKey: "rules.checkHolidaySchedule.desc", defaultDesc: "Flag schedules that land on weekends or public holidays." },
  { key: "checkOutliers", labelKey: "rules.checkOutliers.label", defaultLabel: "Minority leftover years and values", descKey: "rules.checkOutliers.desc", defaultDesc: "Flag rare leftover years, departments, names or domains that differ from the majority." },
  { key: "checkComments", labelKey: "rules.checkComments.label", defaultLabel: "Comments and memos", descKey: "rules.checkComments.desc", defaultDesc: "Show comments and memos left in the document." },
  { key: "checkHiddenText", labelKey: "rules.checkHiddenText.label", defaultLabel: "Hidden text", descKey: "rules.checkHiddenText.desc", defaultDesc: "Show hidden text and hidden comment markers." },
  { key: "checkPreviewCache", labelKey: "rules.checkPreviewCache.label", defaultLabel: "Preview cache", descKey: "rules.checkPreviewCache.desc", defaultDesc: "Show preview text that no longer matches the body." },
  { key: "checkLocalPaths", labelKey: "rules.checkLocalPaths.label", defaultLabel: "Local paths in text and alt text", descKey: "rules.checkLocalPaths.desc", defaultDesc: "Show local or network paths in text, links and image descriptions." },
  { key: "checkExif", labelKey: "rules.checkExif.label", defaultLabel: "Embedded image EXIF and GPS", descKey: "rules.checkExif.desc", defaultDesc: "Show location and camera metadata inside embedded images." },
  { key: "checkPiiChecksum", labelKey: "rules.checkPiiChecksum.label", defaultLabel: "Checksum-valid personal numbers", descKey: "rules.checkPiiChecksum.desc", defaultDesc: "Show resident and card numbers that pass checksum validation." },
  { key: "checkDraftSoft", labelKey: "rules.checkDraftSoft.label", defaultLabel: "Draft and blank markers", descKey: "rules.checkDraftSoft.desc", defaultDesc: "Show blank markers, sample names, highlights and draft marks." },
  { key: "checkAttachments", labelKey: "rules.checkAttachments.label", defaultLabel: "Attachment list checks", descKey: "rules.checkAttachments.desc", defaultDesc: "Show attachment count, numbering and caption checks." },
  { key: "scrubMetadataDefault", labelKey: "rules.scrubMetadataDefault.label", defaultLabel: "Select author metadata cleanup by default", descKey: "rules.scrubMetadataDefault.desc", defaultDesc: "Pre-select creator and last-saved-by cleanup in the patch drawer." },
  { key: "scrubPreviewDefault", labelKey: "rules.scrubPreviewDefault.label", defaultLabel: "Remove preview cache when properties are cleaned", descKey: "rules.scrubPreviewDefault.desc", defaultDesc: "Pre-select preview cache cleanup when no text replacement is made." },
  { key: "strictWarningGate", labelKey: "rules.strictWarningGate.label", defaultLabel: "Require review items before sending", descKey: "rules.strictWarningGate.desc", defaultDesc: "Keep the gate closed while any warning item is unresolved." },
];

const OBJECTIVE_RULES: Array<{ id: string; labelKey: string; defaultLabel: string }> = [
  { id: "D1–D5", labelKey: "criteria.objective.dates", defaultLabel: "Impossible dates, weekday mismatches, reversed periods and relative year conflicts" },
  { id: "X1 / X2 / X8", labelKey: "criteria.objective.placeholders", defaultLabel: "Unfinished placeholders, unfilled content controls and amount mismatches" },
  { id: "H1 / H14", labelKey: "criteria.objective.hidden", defaultLabel: "Tracked deletion text and stored document history" },
  { id: "H7", labelKey: "criteria.objective.linkMismatch", defaultLabel: "Visible email or URL that differs from the actual link target" },
  { id: "P1 / H4", labelKey: "criteria.objective.oldValues", defaultLabel: "Configured old values that remain in the document" },
];

function profileSummary(profile: WorkProfile): string {
  return [
    profile.name,
    profile.englishName,
    profile.title,
    profile.department,
    profile.company,
    profile.email,
    profile.phone,
    profile.extension,
  ].filter((value): value is string => Boolean(value && value.trim())).join(" · ");
}

export function PreSendCriteriaBar({
  language,
  profile,
  referenceDate,
  onReferenceDateChange,
  useProfile,
  onUseProfileChange,
  oldValues,
  onAddOldValue,
  onRemoveOldValue,
  rulePreset,
  onRulePresetChange,
  presetQuery,
}: PreSendCriteriaBarProps) {
  const { t } = useTranslation("features");
  const tf = (key: string, defaultValue: string, options?: Record<string, unknown>) =>
    String(t(`preSendCheck.${key}` as never, { defaultValue, ...(options ?? {}) } as never));
  const [expanded, setExpanded] = useState(false);
  const [oldValueDraft, setOldValueDraft] = useState("");
  const [newValueDraft, setNewValueDraft] = useState("");
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  const labelForRule = (key: PreSendRuleBooleanKey) => {
    const meta = RULE_META.find((item) => item.key === key);
    return meta ? tf(meta.labelKey, meta.defaultLabel) : key;
  };

  const monthFormatter = new Intl.DateTimeFormat(language === "en" ? "en-US" : "ko-KR", { month: "long", timeZone: "UTC" });
  const summary = profileSummary(profile);
  const disabledNames = presetQuery.disabledRuleKeys.map((key) => labelForRule(key)).join(", ");

  const addOldValue = () => {
    const oldValue = oldValueDraft.trim();
    if (!oldValue) return;
    onAddOldValue(oldValue, newValueDraft.trim());
    setOldValueDraft("");
    setNewValueDraft("");
  };

  const copyRuleLink = async () => {
    try {
      const url = buildPreSendPresetUrl(window.location.href, rulePreset);
      await navigator.clipboard.writeText(url);
      setCopyFailed(false);
      setCopied(true);
      clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
      setCopyFailed(true);
    }
  };

  return (
    <Card as="section" className="mb-4 gap-3 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold">
          {tf(
            "criteria.summary",
            "Reference date {{date}} · Profile {{profile}} · Old values {{count}}",
            {
              date: referenceDate,
              profile: useProfile ? tf("criteria.profileOn", "in use") : tf("criteria.profileOff", "not used"),
              count: oldValues.length,
            },
          )}
        </p>
        <Button
          variant="outline"
          size="sm"
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          {expanded ? tf("criteria.collapse", "Hide check settings") : tf("criteria.expand", "Review check settings")}
        </Button>
      </div>

      {presetQuery.status === "applied" && (
        <UtilityNotice kind="info" density="compact" role="status">
          <p>{tf("criteria.presetApplied", "Shared rule settings were applied.")}</p>
          {presetQuery.disabledRuleKeys.length > 0 && (
            <p className="mt-1">
              {tf("criteria.presetDisabled", "{{count}} rule setting(s) are turned off: {{names}}", {
                count: presetQuery.disabledRuleKeys.length,
                names: disabledNames,
              })}
            </p>
          )}
        </UtilityNotice>
      )}
      {presetQuery.status === "invalid" && (
        <UtilityNotice kind="warning" density="compact">
          <p>{tf("criteria.presetInvalid", "The shared rule link was invalid, so the default rules were applied.")}</p>
        </UtilityNotice>
      )}

      {expanded && (
        <div className="space-y-4 border-t border-border pt-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <UtilityField>
                {tf("criteria.referenceDate", "Reference date")}
                <div className="flex gap-2">
                  <UtilityInput
                    type="date"
                    value={referenceDate}
                    onChange={(event) => onReferenceDateChange(event.currentTarget.value)}
                    aria-label={tf("criteria.referenceDate", "Reference date")}
                  />
                  <Button variant="outline" size="sm" type="button" onClick={() => onReferenceDateChange(seoulToday())}>
                    <CalendarDays size={15} />
                    {tf("criteria.today", "Today")}
                  </Button>
                </div>
              </UtilityField>
            </div>
            <div className="space-y-2">
              <UtilityField>
                {tf("criteria.fiscalStartMonth", "Fiscal year start month")}
                <UtilitySelect
                  value={rulePreset.fiscalStartMonth}
                  onChange={(event) => onRulePresetChange({ ...rulePreset, fiscalStartMonth: Number(event.currentTarget.value) })}
                  aria-label={tf("criteria.fiscalStartMonth", "Fiscal year start month")}
                >
                  <option value={0}>{tf("criteria.fiscalProfile", "Use profile default")}</option>
                  {Array.from({ length: 12 }, (_, index) => index + 1).map((month) => (
                    <option key={month} value={month}>
                      {monthFormatter.format(new Date(Date.UTC(2021, month - 1, 1)))}
                    </option>
                  ))}
                </UtilitySelect>
              </UtilityField>
            </div>
          </div>

          <div className="rounded-2xl border border-border bg-secondary p-3">
            <ToggleRow
              label={tf("criteria.useProfile", "Use my work profile")}
              description={tf("criteria.useProfileDesc", "Check the document against the profile saved in this browser.")}
              checked={useProfile}
              onChange={onUseProfileChange}
            />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 flex-1 text-sm text-muted-foreground">
                {summary ? (
                  <span data-user-content="true" lang="und">{summary}</span>
                ) : (
                  tf("criteria.profileEmpty", "No saved work profile yet.")
                )}
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => window.dispatchEvent(new CustomEvent("worklazy:open-workdesk"))}
              >
                <Pencil size={15} />
                {tf("criteria.editProfile", "Edit profile")}
              </Button>
            </div>
          </div>

          <div className="space-y-2 rounded-2xl border border-border bg-background p-3">
            <h3 className="text-sm font-bold">{tf("criteria.oldValuesTitle", "Old values to find")}</h3>
            <p className="text-xs text-muted-foreground">
              {tf(
                "criteria.oldValuesMemoryNote",
                "Old values stay only in this tab's memory and are cleared when the tab closes. They are never saved or put in a link.",
              )}
            </p>
            <div className="flex flex-wrap items-end gap-2">
              <UtilityField className="min-w-40 flex-1">
                {tf("criteria.oldValueLabel", "Old value (predecessor name, department, contact)")}
                <UtilityInput
                  value={oldValueDraft}
                  onChange={(event) => setOldValueDraft(event.currentTarget.value)}
                  aria-label={tf("criteria.oldValueLabel", "Old value (predecessor name, department, contact)")}
                />
              </UtilityField>
              <UtilityField className="min-w-40 flex-1">
                {tf("criteria.newValueLabel", "New value (optional)")}
                <UtilityInput
                  value={newValueDraft}
                  onChange={(event) => setNewValueDraft(event.currentTarget.value)}
                  aria-label={tf("criteria.newValueLabel", "New value (optional)")}
                />
              </UtilityField>
              <Button type="button" size="sm" onClick={addOldValue} disabled={oldValueDraft.trim().length === 0}>
                <Plus size={15} />
                {tf("criteria.addOldValue", "Add old value")}
              </Button>
            </div>
            {oldValues.length > 0 && (
              <ul className="flex flex-wrap gap-2">
                {oldValues.map((entry) => (
                  <li key={entry.oldValue} className="flex max-w-full items-center gap-1.5 rounded-xl border border-border bg-card px-2.5 py-1.5 text-sm">
                    <span data-user-content="true" lang="und" className="break-all">{entry.oldValue}</span>
                    {entry.newValue && (
                      <>
                        <span aria-hidden="true" className="text-muted-foreground">→</span>
                        <span data-user-content="true" lang="und" className="break-all">{entry.newValue}</span>
                      </>
                    )}
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={tf("criteria.removeOldValue", "Remove old value")}
                      onClick={() => onRemoveOldValue(entry.oldValue)}
                    >
                      <X size={13} />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Lock size={15} aria-hidden="true" className="text-muted-foreground" />
              <h3 className="text-sm font-bold">{tf("criteria.objectiveTitle", "Objective checks always on")}</h3>
              <span className="rounded-full border border-border bg-secondary px-2 py-0.5 text-xs font-semibold text-muted-foreground">
                {tf("criteria.lockedBadge", "Locked")}
              </span>
            </div>
            <ul className="space-y-1.5">
              {OBJECTIVE_RULES.map((item) => (
                <li key={item.id} className="flex items-start gap-2 text-sm text-muted-foreground">
                  <span className="shrink-0 rounded-md border border-border bg-secondary px-1.5 py-0.5 text-xs font-bold text-foreground">{item.id}</span>
                  <span>{tf(item.labelKey, item.defaultLabel)}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="space-y-1">
            <h3 className="text-sm font-bold">{tf("criteria.optionalTitle", "Optional judgment checks")}</h3>
            <div className="overflow-hidden rounded-2xl border border-border">
              {RULE_META.map((meta) => (
                <ToggleRow
                  key={meta.key}
                  label={tf(meta.labelKey, meta.defaultLabel)}
                  description={tf(meta.descKey, meta.defaultDesc)}
                  checked={rulePreset[meta.key]}
                  onChange={(checked) => onRulePresetChange({ ...rulePreset, [meta.key]: checked })}
                />
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant="outline" size="sm" onClick={() => void copyRuleLink()}>
              {copied ? <Check size={15} /> : <Copy size={15} />}
              {tf("criteria.copyRuleLink", "Copy team rule link")}
            </Button>
            <span role="status" className="text-sm text-muted-foreground">
              {copied
                ? tf("criteria.linkCopied", "Rule link copied.")
                : copyFailed
                  ? tf("criteria.linkCopyFailed", "Could not copy the rule link.")
                  : ""}
            </span>
          </div>
        </div>
      )}
    </Card>
  );
}
