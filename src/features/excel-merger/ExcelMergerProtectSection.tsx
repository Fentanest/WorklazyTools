import { Eye, EyeOff, LockKeyhole, LockOpen, ShieldCheck } from "lucide-react";
import type { TFunction } from "i18next";

import { ToolGuideLink } from "../../components/ToolGuideLink";
import { UtilitySectionCard } from "../../components/UtilitySurface";
import { ToggleRow } from "../../components/ui";
import { Button } from "../../components/ui/button";

export function ExcelOutputProtectSection({
  t,
  protectOutput,
  setProtectOutput,
  setOutputPassword,
  setOutputPasswordConfirm,
  clearResult,
  outputPassword,
  outputPasswordConfirm,
  showOutputPassword,
  setShowOutputPassword,
  outputPasswordMismatch,
}: {
  t: TFunction<"features">;
  protectOutput: boolean;
  setProtectOutput: (value: boolean) => void;
  setOutputPassword: (value: string) => void;
  setOutputPasswordConfirm: (value: string) => void;
  clearResult: () => void;
  outputPassword: string;
  outputPasswordConfirm: string;
  showOutputPassword: boolean;
  setShowOutputPassword: (value: boolean) => void;
  outputPasswordMismatch: boolean;
}) {
  return (
    <UtilitySectionCard step={5} title={t("excel.steps.protect.title")} description={t("excel.steps.protect.description")}>
      <div>
        <ToggleRow
          label={t("excel.protect.label")}
          description={t("excel.protect.help")}
          checked={protectOutput}
          onChange={(checked) => {
            setProtectOutput(checked);
            if (!checked) {
              setOutputPassword("");
              setOutputPasswordConfirm("");
            }
            clearResult();
          }}
        />
      </div>
      {protectOutput && (
        <div className="mt-3 grid grid-cols-2 gap-3 max-[620px]:grid-cols-1" data-testid="excel-output-password-form">
          <PasswordField label={t("excel.protect.password")} value={outputPassword} onChange={setOutputPassword} visible={showOutputPassword} onVisibilityChange={setShowOutputPassword} toggleLabel={t("excel.protect.toggle")} />
          <PasswordField label={t("excel.protect.confirm")} value={outputPasswordConfirm} onChange={setOutputPasswordConfirm} visible={showOutputPassword} toggleLabel={t("excel.protect.toggle")} />
          {outputPasswordConfirm && outputPasswordMismatch && <p className="col-span-full text-sm font-bold text-destructive">{t("excel.protect.mismatch")}</p>}
          <p className="col-span-full flex items-start gap-1.5 text-xs text-muted-foreground"><LockKeyhole className="mt-0.5 shrink-0" size={13} /> {t("excel.protect.warning")} <ToolGuideLink /></p>
        </div>
      )}
    </UtilitySectionCard>
  );
}

function PasswordField({ label, value, onChange, visible, onVisibilityChange, toggleLabel }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  visible: boolean;
  onVisibilityChange?: (visible: boolean) => void;
  toggleLabel: string;
}) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5 text-xs font-bold text-muted-foreground">
      <span>{label}</span>
      <div className="flex h-10 items-center rounded-xl border border-input bg-background pl-3 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/20">
        {value ? <ShieldCheck className="shrink-0 text-green-700 dark:text-green-300" size={17} /> : <LockOpen className="shrink-0" size={17} />}
        <input className="min-w-0 flex-1 bg-transparent px-2 text-sm text-foreground outline-none max-[620px]:text-base" type={visible ? "text" : "password"} value={value} onChange={(event) => onChange(event.target.value)} autoComplete="new-password" />
        {onVisibilityChange && <Button className="rounded-xl" variant="ghost" size="icon-sm" type="button" onClick={() => onVisibilityChange(!visible)} aria-label={toggleLabel}>{visible ? <EyeOff size={17} /> : <Eye size={17} />}</Button>}
      </div>
    </label>
  );
}
