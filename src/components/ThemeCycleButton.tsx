import { Moon, Sun } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useWorklazyTheme } from "../hooks/useWorklazyTheme";

export function ThemeCycleButton({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation("common");
  const { theme, isDark, toggleColorScheme } = useWorklazyTheme();
  const Icon = isDark ? Sun : Moon;
  return (
    <button
      type="button"
      className={`icon-button theme-cycle${compact ? " theme-cycle-compact" : ""}`}
      aria-label={t(isDark ? "theme.toggleLight" : "theme.toggleDark")}
      title={t(`theme.names.${theme}` as never)}
      onClick={toggleColorScheme}
    >
      <Icon size={compact ? 18 : 20} aria-hidden="true" />
      {!compact && <span className="theme-cycle-label">{t(`theme.names.${theme}` as never)}</span>}
    </button>
  );
}
