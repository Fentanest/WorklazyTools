import { Copy, Download, KeyRound, RefreshCw, Shield, ShieldCheck } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { PostActionRetentionBar } from "../../components/PostActionRetentionBar";
import { ToolIntro } from "../../components/ToolIntro";
import { PageHeader, PrimaryButton, SegmentedControl, ToggleRow } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { UtilityField, UtilityInput, UtilityPage, UtilitySectionCard, UtilitySelect } from "../../components/UtilitySurface";
import {
  generateEntries,
  PASSPHRASE_SEPARATOR_LOCALE_KEYS,
  PASSPHRASE_SEPARATORS,
  type GeneratorConfig,
} from "./securityConfig.ts";
import { getCharsets, type PassphraseSeparator } from "./securityPassword.ts";
import { strengthChecker } from "./securityStrength.ts";

type SecurityMode = GeneratorConfig["mode"];
type BulkCount = GeneratorConfig["bulkCount"];

const DEFAULT_CONFIG: GeneratorConfig = {
  mode: "random",
  length: 20,
  upper: true,
  lower: true,
  number: true,
  symbol: true,
  excludeAmbiguous: true,
  wordCount: 4,
  separator: "-",
  capitalize: false,
  includeNumber: false,
  bulkCount: 1,
};

const BULK_COUNTS: BulkCount[] = [1, 10, 20, 50];

export function SecurityToolsPage() {
  const { t } = useTranslation("features");
  const [config, setConfig] = useState<GeneratorConfig>(DEFAULT_CONFIG);
  const [password, setPassword] = useState(() => generateEntries(DEFAULT_CONFIG, 1)[0] ?? "");
  const [passwords, setPasswords] = useState<string[]>([]);
  const [feedback, setFeedback] = useState("");
  const [copied, setCopied] = useState(false);
  const [completedKey, setCompletedKey] = useState<number | null>(null);
  const copyTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => { if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current); }, []);

  // Every option change regenerates inside its user event handler; there is
  // deliberately no mount effect that would overwrite an injected password.
  const update = (patch: Partial<GeneratorConfig>) => {
    const next = { ...config, ...patch };
    setConfig(next);
    const entries = generateEntries(next, next.bulkCount);
    setPassword(entries[0] ?? "");
    setPasswords(next.bulkCount > 1 ? entries : []);
    setCopied(false);
    setFeedback(next.bulkCount > 1 ? t("security.bulkGenerated", { count: next.bulkCount }) : "");
  };

  const charsets = getCharsets(config.excludeAmbiguous);
  const charsetSize = (config.upper ? charsets.upper.length : 0) + (config.lower ? charsets.lower.length : 0) + (config.number ? charsets.number.length : 0) + (config.symbol ? charsets.symbol.length : 0);
  const strength = useMemo(() => strengthChecker.check(password), [password]);
  const guessBits = password ? Math.log2(Math.max(1, strength.guesses)) : 0;
  const strengthAdvice = password && strength.score <= 2
    ? strength.score <= 1
      ? t("security.adviceWeak")
      : t("security.adviceMedium")
    : "";
  const strengthLevels = t("security.levels", { returnObjects: true }) as string[];
  const formatCrackTime = (seconds: number) => {
    if (!Number.isFinite(seconds) || seconds >= 100 * 365 * 24 * 60 * 60) return t("security.time.century");
    if (seconds < 1) return t("security.time.underSecond");
    if (seconds < 60) return t("security.time.seconds", { count: Math.max(1, Math.round(seconds)) });
    if (seconds < 60 * 60) return t("security.time.minutes", { count: Math.round(seconds / 60) });
    if (seconds < 24 * 60 * 60) return t("security.time.hours", { count: Math.round(seconds / (60 * 60)) });
    if (seconds < 365 * 24 * 60 * 60) return t("security.time.days", { count: Math.round(seconds / (24 * 60 * 60)) });
    return t("security.time.years", { count: Math.round(seconds / (365 * 24 * 60 * 60)) });
  };

  const markCompleted = () => setCompletedKey(value => (value ?? 0) + 1);

  const copyPassword = async () => {
    try {
      await navigator.clipboard.writeText(password);
      setCopied(true);
      markCompleted();
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1_500);
    } catch {
      setFeedback(t("security.copyFailed"));
    }
  };

  const copyAll = async () => {
    try {
      await navigator.clipboard.writeText(passwords.join("\n"));
      setFeedback(t("security.bulkCopied", { count: passwords.length }));
      markCompleted();
    } catch {
      setFeedback(t("security.copyFailed"));
    }
  };

  const saveTxt = () => {
    const blob = new Blob([`${passwords.join("\n")}\n`], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = t("security.bulkFileName");
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
    setFeedback(t("security.bulkSaved", { count: passwords.length }));
    markCompleted();
  };

  const meterColors = ["bg-red-500", "bg-red-500", "bg-amber-500", "bg-green-600", "bg-blue-600"];
  return <UtilityPage toolId="security-tools">
    <PageHeader intro={<ToolIntro toolId="security-tools" guideSlug="security" />} eyebrow="PASSWORD GENERATOR" title={t("security.title")} description={t("security.description")} />
    <UtilitySectionCard title={t("security.generateTitle")}>
      <div className="mb-[15px]">
        <SegmentedControl<SecurityMode>
          label={t("security.modeLabel")}
          value={config.mode}
          options={[
            { value: "random", label: t("security.modeRandom") },
            { value: "passphrase", label: t("security.modePassphrase") },
          ]}
          onChange={(mode) => update({ mode })}
        />
      </div>
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5 rounded-2xl border border-input bg-muted p-2.5 text-primary" data-testid="password-output"><KeyRound size={22} /><UtilityInput className="border-0 bg-transparent px-2 font-mono text-base ring-0 focus-visible:ring-0" value={password} onChange={(event) => { setPassword(event.target.value); setPasswords([]); setFeedback(""); }} aria-label={t("security.passwordLabel")} /><Button variant="secondary" size="icon" className="rounded-xl text-primary" type="button" aria-label={t("security.copyLabel")} onClick={() => void copyPassword()}><Copy size={18} /></Button></div>
      <span className="sr-only" aria-live="polite">{copied ? t("security.copied") : ""}</span>
      {config.mode === "random" ? (
        <>
          <label className="my-[15px] flex flex-col gap-2 text-[13px] text-muted-foreground"><span>{t("security.length", { count: config.length })}</span><input className="[accent-color:var(--brand)]" type="range" min={8} max={64} value={config.length} onChange={(event) => update({ length: Number(event.target.value) })} /></label>
          <div className="mb-3.5 grid grid-cols-2 gap-px overflow-hidden rounded-2xl bg-border p-px max-[620px]:grid-cols-1" data-testid="password-options">
            <ToggleRow label={t("security.upper")} checked={config.upper} onChange={(upper) => update({ upper })} />
            <ToggleRow label={t("security.lower")} checked={config.lower} onChange={(lower) => update({ lower })} />
            <ToggleRow label={t("security.number")} checked={config.number} onChange={(number) => update({ number })} />
            <ToggleRow label={t("security.symbol")} checked={config.symbol} onChange={(symbol) => update({ symbol })} />
            <div className="col-span-2 max-[620px]:col-span-1">
              <ToggleRow label={t("security.ambiguous")} description={t("security.ambiguousDescription")} checked={config.excludeAmbiguous} onChange={(excludeAmbiguous) => update({ excludeAmbiguous })} />
            </div>
          </div>
        </>
      ) : (
        <>
          <p className="mt-3.5 text-[13px] leading-relaxed text-muted-foreground">{t("security.wordListNote")}</p>
          <div className="my-[15px] grid grid-cols-2 gap-2.5 max-[620px]:grid-cols-1" data-testid="passphrase-options">
            <UtilityField><span>{t("security.wordCount", { count: config.wordCount })}</span><UtilitySelect value={config.wordCount} onChange={(event) => update({ wordCount: Number(event.target.value) })}>{[3, 4, 5, 6, 7, 8].map((count) => <option key={count} value={count}>{t("security.bulkCount", { count })}</option>)}</UtilitySelect></UtilityField>
            <UtilityField><span>{t("security.separator")}</span><UtilitySelect value={config.separator} onChange={(event) => update({ separator: event.target.value as PassphraseSeparator })}>{PASSPHRASE_SEPARATORS.map((separator) => <option key={separator} value={separator}>{t(`security.separators.${PASSPHRASE_SEPARATOR_LOCALE_KEYS[separator]}` as never)}</option>)}</UtilitySelect></UtilityField>
            <div className="col-span-2 overflow-hidden rounded-xl border border-border bg-background max-[620px]:col-span-1">
              <ToggleRow label={t("security.capitalize")} checked={config.capitalize} onChange={(capitalize) => update({ capitalize })} />
              <ToggleRow label={t("security.trailingNumber")} checked={config.includeNumber} onChange={(includeNumber) => update({ includeNumber })} />
            </div>
          </div>
        </>
      )}
      <PrimaryButton accent="blue" disabled={config.mode === "random" && !charsetSize} onClick={() => update({})}><RefreshCw size={18} /> {t("security.regenerate")}</PrimaryButton>
      <div className="mt-[15px]" data-testid="security-bulk-counts">
        <p className="mb-2 text-[13px] font-bold text-muted-foreground">{t("security.bulkLabel")}</p>
        <div className="grid grid-cols-4 gap-2">{BULK_COUNTS.map((count) => <Button key={count} variant={config.bulkCount === count ? "default" : "secondary"} size="lg" className="min-h-[44px] rounded-xl font-bold" type="button" aria-pressed={config.bulkCount === count} onClick={() => update({ bulkCount: count })}>{t("security.bulkCount", { count })}</Button>)}</div>
      </div>
      {passwords.length > 1 && <div className="mt-[15px] rounded-2xl border border-border bg-muted/40 p-3" data-testid="security-bulk-list">
        <p className="mb-2 text-[13px] font-bold text-muted-foreground">{t("security.bulkPreviewTitle")}</p>
        <ol className="max-h-48 overflow-auto font-mono text-xs leading-relaxed">{passwords.map((value, index) => <li key={`${index}-${value}`}>{index + 1}. {value}</li>)}</ol>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" onClick={() => void copyAll()}><Copy size={16} /> {t("security.bulkCopyAll")}</Button>
          <Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" onClick={saveTxt}><Download size={16} /> {t("security.bulkSaveTxt")}</Button>
        </div>
      </div>}
      <p className="mt-2 min-h-[20px] text-[13px] font-bold text-green-700 dark:text-green-300" role="status" aria-live="polite">{feedback}</p>
      {completedKey !== null && <PostActionRetentionBar toolId="security-tools" completedKey={completedKey} />}
    </UtilitySectionCard>
    <UtilitySectionCard title={t("security.analysisTitle")} description={t("security.analysisDescription")}>
      <div className="flex items-center justify-between gap-3" role="meter" aria-valuemin={0} aria-valuemax={4} aria-valuenow={strength.score} aria-valuetext={strengthLevels[strength.score]} data-testid="password-strength"><div className="grid flex-1 grid-cols-5 gap-1.5">{[0, 1, 2, 3, 4].map((score) => <i className={`h-[7px] rounded-full ${score <= strength.score ? meterColors[strength.score] : "bg-muted"}`} key={score} />)}</div><strong className="min-w-[70px] text-right text-sm">{strengthLevels[strength.score]}</strong></div>
      <div className="mt-3.5 grid grid-cols-2 gap-2.5 max-[620px]:grid-cols-1"><Metric icon={<Shield />} label={t("security.guessDifficulty")} value={`${guessBits.toFixed(1)} bit`} help={t("security.guessHelp")} /><Metric icon={<ShieldCheck />} label={t("security.crackTime")} value={formatCrackTime(strength.crackTimes.offlineFastHashingXPerSecond.seconds)} help={t("security.crackHelp")} /></div>
      {strengthAdvice && <p className="mt-3 rounded-xl bg-amber-500/10 px-3.5 py-3 text-[13px] leading-relaxed text-amber-800 dark:text-amber-300">{strengthAdvice}</p>}
    </UtilitySectionCard>
    <ToolGuideWrapper slug="security" />
  </UtilityPage>;
}

function Metric({ icon, label, value, help }: { icon: React.ReactNode; label: string; value: string; help: string }) {
  return <article className="min-w-0 rounded-2xl bg-primary/10 p-[15px] text-primary">{icon}<span className="mt-3 block text-[13px] font-bold text-muted-foreground">{label}</span><strong className="mt-1 block [overflow-wrap:anywhere] text-xl tracking-[-.04em] text-foreground">{value}</strong><small className="mt-2 block text-xs font-medium leading-relaxed text-muted-foreground">{help}</small></article>;
}
