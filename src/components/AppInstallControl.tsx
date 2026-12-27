import { Download, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { initPwaInstallStore, triggerPwaInstallPrompt, usePwaInstall } from "../pwa/pwaInstallStore.ts";
import { Button } from "./ui/button";

export interface AppInstallControlProps {
  variant?: "mobile" | "topbar" | "inline";
  className?: string;
}

export function AppInstallControl({ variant = "mobile", className }: AppInstallControlProps) {
  const { t } = useTranslation("common");
  const { canPromptInstall, installed, iosDevice } = usePwaInstall();
  const [mobile, setMobile] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 820px)").matches);
  const [instructionsOpen, setInstructionsOpen] = useState(false);

  useEffect(() => initPwaInstallStore(), []);
  useEffect(() => {
    const mobileQuery = window.matchMedia("(max-width: 820px)");
    const updateMobile = (event: MediaQueryList | MediaQueryListEvent) => setMobile(event.matches);
    updateMobile(mobileQuery);
    mobileQuery.addEventListener("change", updateMobile);
    return () => mobileQuery.removeEventListener("change", updateMobile);
  }, []);

  const requestInstall = async () => {
    const outcome = await triggerPwaInstallPrompt();
    if (outcome === "unavailable") setInstructionsOpen(true);
  };

  if (variant === "topbar" || variant === "inline") {
    if (!canPromptInstall || installed) return null;
    if (variant === "topbar") {
      return (
        <button
          type="button"
          className={className ? `wl-icon-button ${className}` : "wl-icon-button"}
          aria-label={t("install.action")}
          title={t("install.action")}
          onClick={() => void requestInstall()}
        >
          <Download size={19} />
        </button>
      );
    }
    return (
      <Button
        variant="outline"
        size="sm"
        className={className}
        aria-label={t("install.action")}
        onClick={() => void requestInstall()}
      >
        <Download size={15} />
        {t("install.action")}
      </Button>
    );
  }

  if (!mobile || installed) return null;

  return (
    <>
      <button
        className={className ? `icon-button app-install-button ${className}` : "icon-button app-install-button"}
        type="button"
        aria-label={t("install.action")}
        title={t("install.action")}
        onClick={() => void requestInstall()}
      >
        <Download size={20} />
      </button>
      {instructionsOpen && (
        <div className="sheet-backdrop install-sheet-backdrop" role="presentation" onMouseDown={() => setInstructionsOpen(false)}>
          <section className="mobile-sheet install-sheet" role="dialog" aria-modal="true" aria-labelledby="install-sheet-title" onMouseDown={(event) => event.stopPropagation()}>
            <div className="sheet-grabber" />
            <div className="sheet-header">
              <div><p className="mb-2 text-sm font-extrabold tracking-[.14em] text-muted-foreground">WORKLAZY TOOLS</p><h2 id="install-sheet-title">{t("install.title")}</h2></div>
              <button className="icon-button subtle" type="button" onClick={() => setInstructionsOpen(false)} aria-label={t("actions.close")}><X size={20} /></button>
            </div>
            <p>{iosDevice ? t("install.iosInstructions") : t("install.browserInstructions")}</p>
            <button className="secondary-button" type="button" onClick={() => setInstructionsOpen(false)}>{t("actions.close")}</button>
          </section>
        </div>
      )}
    </>
  );
}
