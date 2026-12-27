import {
  AlertOctagon,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Info,
  Pencil,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../../../components/ui/button";
import { Card } from "../../../components/ui/card";
import { UtilityInput, UtilityNotice } from "../../../components/UtilitySurface";
import {
  pickLocalized,
  type FindingCategory,
  type FindingResolution,
  type FindingSeverity,
  type PreflightDocument,
  type PreflightFinding,
  type PreflightLanguage,
  type StoryZone,
} from "../types.ts";

export interface PreSendPatchSelection {
  selected: boolean;
  replacementText: string;
}

export interface PreSendFindingListProps {
  language: PreflightLanguage;
  document: PreflightDocument;
  findings: PreflightFinding[];
  resolutions: Record<string, FindingResolution>;
  patchSelections: Record<string, PreSendPatchSelection>;
  profileName?: string;
  onResolutionChange: (findingId: string, resolution: FindingResolution) => void;
  onPatchSelectionChange: (findingId: string, selection: PreSendPatchSelection) => void;
  onIgnoreGroup: (findingIds: string[]) => void;
}

const SEVERITY_STYLE: Record<FindingSeverity, { Icon: typeof AlertOctagon; className: string; labelKey: string; defaultLabel: string }> = {
  critical: {
    Icon: AlertOctagon,
    className: "border-destructive/30 bg-destructive/10 text-destructive",
    labelKey: "severity.critical",
    defaultLabel: "Critical",
  },
  warning: {
    Icon: AlertTriangle,
    className: "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200",
    labelKey: "severity.warning",
    defaultLabel: "Needs review",
  },
  info: {
    Icon: Info,
    className: "border-border bg-secondary text-foreground",
    labelKey: "severity.info",
    defaultLabel: "Info",
  },
  manual: {
    Icon: ClipboardCheck,
    className: "border-border bg-secondary text-foreground",
    labelKey: "severity.manual",
    defaultLabel: "Manual check",
  },
};

const CATEGORY_DEFAULTS: Record<FindingCategory, string> = {
  profile: "Profile",
  predecessor: "Predecessor",
  date: "Date",
  outlier: "Outlier",
  hidden: "Hidden",
  draft: "Draft",
};
const CATEGORY_KEYS: FindingCategory[] = ["profile", "predecessor", "date", "outlier", "hidden", "draft"];

export function PreSendFindingList({
  language,
  document,
  findings,
  resolutions,
  patchSelections,
  profileName,
  onResolutionChange,
  onPatchSelectionChange,
  onIgnoreGroup,
}: PreSendFindingListProps) {
  const { t } = useTranslation("features");
  const tf = (key: string, defaultValue: string, options?: Record<string, unknown>) =>
    String(t(`preSendCheck.${key}` as never, { defaultValue, ...(options ?? {}) } as never));
  const [severityFilter, setSeverityFilter] = useState<"all" | "critical" | "warning" | "info">("all");
  const [categoryFilter, setCategoryFilter] = useState<"all" | FindingCategory>("all");
  const [zoneFilter, setZoneFilter] = useState<"all" | StoryZone>("all");
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());

  const mainFindings = useMemo(() => findings.filter((finding) => finding.severity !== "manual"), [findings]);
  const manualFindings = useMemo(() => findings.filter((finding) => finding.severity === "manual"), [findings]);
  const zones = useMemo(
    () => [...new Set(mainFindings.map((finding) => finding.zone).filter((zone): zone is StoryZone => Boolean(zone)))],
    [mainFindings],
  );

  const filtered = useMemo(
    () => mainFindings.filter((finding) => {
      if (severityFilter !== "all" && finding.severity !== severityFilter) return false;
      if (categoryFilter !== "all" && finding.category !== categoryFilter) return false;
      if (zoneFilter !== "all" && finding.zone !== zoneFilter) return false;
      return true;
    }),
    [mainFindings, severityFilter, categoryFilter, zoneFilter],
  );

  const grouped = useMemo(() => {
    const groups = new Map<string, PreflightFinding[]>();
    for (const finding of filtered) {
      const list = groups.get(finding.groupKey) ?? [];
      list.push(finding);
      groups.set(finding.groupKey, list);
    }
    return [...groups.entries()].map(([key, groupFindings]) => ({
      key,
      findings: groupFindings,
      allIds: mainFindings.filter((finding) => finding.groupKey === key).map((finding) => finding.id),
    }));
  }, [filtered, mainFindings]);

  const toggleGroup = (key: string) => {
    setCollapsedGroups((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const renderResolution = (finding: PreflightFinding) => {
    const resolution = resolutions[finding.id] ?? "unresolved";
    if (finding.severity === "manual") {
      return (
        <label className="inline-flex items-center gap-2 text-sm font-semibold">
          <input
            type="checkbox"
            checked={resolution === "confirmed"}
            onChange={(event) => onResolutionChange(finding.id, event.currentTarget.checked ? "confirmed" : "unresolved")}
          />
          {tf("findings.manualCheckbox", "Checked manually")}
        </label>
      );
    }
    if (finding.severity === "info") {
      return <p className="text-xs text-muted-foreground">{tf("findings.infoOnly", "Reference only — not counted in the send gate.")}</p>;
    }
    if (finding.severity === "critical") {
      return (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            {resolution === "ignored" ? (
              <span className="rounded-lg border border-border bg-secondary px-2 py-1 text-xs font-semibold text-foreground">
                {tf("findings.ignoredBadge", "Ignored as intended citation")}
              </span>
            ) : (
              <Button variant="outline" size="sm" onClick={() => onResolutionChange(finding.id, "ignored")}>
                {tf("findings.ignore", "Ignore as intended citation")}
              </Button>
            )}
            {resolution !== "unresolved" && resolution !== "ignored" && (
              <Button variant="ghost" size="sm" onClick={() => onResolutionChange(finding.id, "unresolved")}>
                <RotateCcw size={14} />
                {tf("findings.undo", "Undo")}
              </Button>
            )}
            {resolution === "ignored" && (
              <Button variant="ghost" size="sm" onClick={() => onResolutionChange(finding.id, "unresolved")}>
                <RotateCcw size={14} />
                {tf("findings.undo", "Undo")}
              </Button>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {tf(
              "findings.criticalReuploadHint",
              "Critical items cannot be closed by confirming. Fix the file and add it again to verify, or ignore it only when the citation is intended.",
            )}
          </p>
        </div>
      );
    }
    if (resolution === "confirmed") {
      return (
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-lg border border-border bg-secondary px-2 py-1 text-xs font-semibold text-foreground">
            {tf("findings.confirmedBadge", "Confirmed")}
          </span>
          <Button variant="ghost" size="sm" onClick={() => onResolutionChange(finding.id, "unresolved")}>
            <RotateCcw size={14} />
            {tf("findings.undo", "Undo")}
          </Button>
        </div>
      );
    }
    if (resolution === "ignored" || resolution === "fixed") {
      return (
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-lg border border-border bg-secondary px-2 py-1 text-xs font-semibold text-foreground">
            {resolution === "ignored"
              ? tf("findings.ignoredBadge", "Ignored as intended citation")
              : tf("findings.fixedBadge", "Fixed")}
          </span>
          <Button variant="ghost" size="sm" onClick={() => onResolutionChange(finding.id, "unresolved")}>
            <RotateCcw size={14} />
            {tf("findings.undo", "Undo")}
          </Button>
        </div>
      );
    }
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => onResolutionChange(finding.id, "confirmed")}>
          {tf("findings.confirm", "Confirm checked")}
        </Button>
        <Button variant="outline" size="sm" onClick={() => onResolutionChange(finding.id, "ignored")}>
          {tf("findings.ignore", "Ignore as intended citation")}
        </Button>
      </div>
    );
  };

  const renderPatchControls = (finding: PreflightFinding) => {
    if (!document.patchable || !finding.patch) return null;
    const patch = finding.patch;
    if (!patch.autoPatchable) {
      return (
        <div className="space-y-1 rounded-xl border border-border bg-secondary p-2.5">
          <span className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-0.5 text-xs font-bold">
            <Pencil size={12} aria-hidden="true" />
            {tf("findings.manualFixBadge", "Edit manually")}
          </span>
          {patch.manualFixReason && (
            <p className="text-xs text-muted-foreground">{pickLocalized(patch.manualFixReason, language)}</p>
          )}
        </div>
      );
    }
    const selection = patchSelections[finding.id] ?? {
      selected: patch.defaultSelected,
      replacementText: patch.replacementText ?? "",
    };
    const canApplyProfile = Boolean(profileName && profileName !== finding.matchedValue && (finding.ruleId === "P1" || finding.ruleId === "P3"));
    return (
      <div className="space-y-2 rounded-xl border border-border bg-secondary p-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-2 text-sm font-semibold">
            <input
              type="checkbox"
              checked={selection.selected}
              onChange={(event) => onPatchSelectionChange(finding.id, { ...selection, selected: event.currentTarget.checked })}
            />
            {tf("findings.includePatch", "Apply replacement")}
          </label>
          {patch.crossesStyleBoundary && (
            <span className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 text-xs font-bold text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
              <AlertTriangle size={12} aria-hidden="true" />
              {tf("findings.crossesStyleBoundary", "Crosses a style boundary")}
            </span>
          )}
        </div>
        <UtilityInput
          value={selection.replacementText}
          aria-label={tf("findings.replacementInput", "Replacement text")}
          placeholder={tf("findings.replacementPlaceholder", "Replacement text")}
          onChange={(event) => onPatchSelectionChange(finding.id, { ...selection, replacementText: event.currentTarget.value })}
        />
        <div className="flex flex-wrap gap-2">
          {patch.replacementText !== undefined && patch.action === "FX2" && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => onPatchSelectionChange(finding.id, { selected: true, replacementText: patch.replacementText ?? "" })}
            >
              <Sparkles size={14} />
              {tf("findings.applySuggestedWeekday", "Apply suggested weekday")}
            </Button>
          )}
          {canApplyProfile && profileName && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => onPatchSelectionChange(finding.id, { selected: true, replacementText: profileName })}
            >
              <Sparkles size={14} />
              {tf("findings.applyProfileName", "Apply my profile name")}
            </Button>
          )}
        </div>
      </div>
    );
  };

  const renderCard = (finding: PreflightFinding) => {
    const style = SEVERITY_STYLE[finding.severity];
    const Icon = style.Icon;
    return (
      <Card as="article" key={finding.id} className="gap-2.5 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs font-bold ${style.className}`}>
              <Icon size={14} aria-hidden="true" />
              {tf(style.labelKey, style.defaultLabel)}
            </span>
            <span className="rounded-md border border-border bg-secondary px-1.5 py-0.5 font-mono text-xs font-bold">{finding.ruleId}</span>
            <h3 data-user-content="true" lang="und" className="break-words text-sm font-bold">{pickLocalized(finding.title, language)}</h3>
          </div>
          <span data-user-content="true" lang="und" className="max-w-full break-words text-xs text-muted-foreground">
            {pickLocalized(finding.location, language)}
          </span>
        </div>

        <p data-user-content="true" lang="und" className="break-words text-sm">{pickLocalized(finding.message, language)}</p>
        <p data-user-content="true" lang="und" className="break-words text-sm text-muted-foreground">
          {pickLocalized(finding.recommendation, language)}
        </p>

        {finding.snippet && (
          <p
            data-user-content="true"
            lang="und"
            className="break-words rounded-xl border border-border bg-muted/50 px-3 py-2 font-mono text-xs leading-relaxed"
          >
            <span>{finding.snippet.before}</span>
            <mark className="rounded bg-amber-200 px-0.5 text-foreground dark:bg-amber-800/70 dark:text-amber-50">{finding.snippet.match}</mark>
            <span>{finding.snippet.after}</span>
          </p>
        )}
        {finding.matchedValue && (
          <p className="text-xs text-muted-foreground">
            <span className="font-semibold">{tf("findings.matchedValue", "Matched value")}: </span>
            <span data-user-content="true" lang="und" className="break-all font-mono text-foreground">{finding.matchedValue}</span>
          </p>
        )}

        {renderPatchControls(finding)}
        {renderResolution(finding)}
      </Card>
    );
  };

  const allLabel = tf("filters.all", "All");

  return (
    <div className="space-y-3">
      <Card as="section" className="gap-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold text-muted-foreground">{tf("filters.severity", "Priority")}</span>
          {(["all", "critical", "warning", "info"] as const).map((value) => {
            const label = value === "all" ? allLabel : tf(SEVERITY_STYLE[value].labelKey, SEVERITY_STYLE[value].defaultLabel);
            const active = severityFilter === value;
            return (
              <Button
                key={value}
                variant={active ? "default" : "outline"}
                size="sm"
                aria-pressed={active}
                onClick={() => setSeverityFilter(value)}
              >
                {label}
              </Button>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold text-muted-foreground">{tf("filters.category", "Rule group")}</span>
          <Button
            variant={categoryFilter === "all" ? "default" : "outline"}
            size="sm"
            aria-pressed={categoryFilter === "all"}
            onClick={() => setCategoryFilter("all")}
          >
            {tf("categories.all", "All groups")}
          </Button>
          {CATEGORY_KEYS.map((category) => {
            const active = categoryFilter === category;
            return (
              <Button
                key={category}
                variant={active ? "default" : "outline"}
                size="sm"
                aria-pressed={active}
                onClick={() => setCategoryFilter(category)}
              >
                {tf(`categories.${category}`, CATEGORY_DEFAULTS[category])}
              </Button>
            );
          })}
        </div>
        {zones.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold text-muted-foreground">{tf("filters.zone", "Location")}</span>
            <Button
              variant={zoneFilter === "all" ? "default" : "outline"}
              size="sm"
              aria-pressed={zoneFilter === "all"}
              onClick={() => setZoneFilter("all")}
            >
              {tf("filters.zoneAll", "All locations")}
            </Button>
            {zones.map((zone) => {
              const active = zoneFilter === zone;
              return (
                <Button
                  key={zone}
                  variant={active ? "default" : "outline"}
                  size="sm"
                  aria-pressed={active}
                  onClick={() => setZoneFilter(zone)}
                >
                  {tf(`zones.${zone}`, zone)}
                </Button>
              );
            })}
          </div>
        )}
      </Card>

      {grouped.length === 0 && (
        <UtilityNotice kind="info">
          <p>{tf("findings.empty", "No findings match the current filters.")}</p>
        </UtilityNotice>
      )}

      {grouped.map((group) => {
        if (group.findings.length === 1) return renderCard(group.findings[0]);
        const collapsed = collapsedGroups.has(group.key);
        const first = group.findings[0];
        return (
          <section key={group.key} className="space-y-2 rounded-3xl border border-border bg-muted/30 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="rounded-md border border-border bg-card px-2 py-1 text-xs font-bold">
                  {tf("findings.groupCount", "{{count}} occurrences", { count: group.findings.length })}
                </span>
                <span className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-1.5 py-0.5 font-mono text-xs font-bold">
                  {first.ruleId}
                </span>
                <span data-user-content="true" lang="und" className="break-all text-sm font-semibold">{first.matchedValue}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => toggleGroup(group.key)} aria-expanded={!collapsed}>
                  {collapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
                  {collapsed ? tf("findings.expandGroup", "Expand group") : tf("findings.collapseGroup", "Collapse group")}
                </Button>
                <Button variant="outline" size="sm" onClick={() => onIgnoreGroup(group.allIds)}>
                  {tf("findings.ignoreGroup", "Ignore group")}
                </Button>
              </div>
            </div>
            {!collapsed && <div className="space-y-2">{group.findings.map(renderCard)}</div>}
          </section>
        );
      })}

      {manualFindings.length > 0 && (
        <section className="space-y-2 pt-2">
          <div>
            <h3 className="font-heading text-base font-medium">{tf("findings.manualSection", "Manual check items")}</h3>
            <p className="text-sm text-muted-foreground">
              {tf("findings.manualSectionDesc", "These items are not counted in the send gate. Check them yourself.")}
            </p>
          </div>
          {manualFindings.map(renderCard)}
        </section>
      )}
    </div>
  );
}
