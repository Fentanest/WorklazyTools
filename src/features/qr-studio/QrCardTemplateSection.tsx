import { Download } from "lucide-react";
import { useTranslation } from "react-i18next";

import { UtilityField, UtilityInput, UtilitySectionCard } from "../../components/UtilitySurface";
import { Button } from "../../components/ui/button";
import { SegmentedControl } from "../../components/ui";
import type { QrCardContent, QrCardPreset } from "./qrSingle.ts";

interface QrCardTemplateSectionProps {
  cardPreset: QrCardPreset;
  cardContent: QrCardContent;
  qrReady: boolean;
  cardBusy: "" | "png" | "pdf";
  cardError: string;
  onCardPresetChange: (preset: QrCardPreset) => void;
  onCardEditsChange: (edits: Partial<QrCardContent>) => void;
  onDownloadPng: () => void;
  onDownloadPdf: () => void;
}

export function QrCardTemplateSection({
  cardPreset,
  cardContent,
  qrReady,
  cardBusy,
  cardError,
  onCardPresetChange,
  onCardEditsChange,
  onDownloadPng,
  onDownloadPdf,
}: QrCardTemplateSectionProps) {
  const { t } = useTranslation("features");
  return (
    <UtilitySectionCard className="mt-4" title={t("qr.card.title")} description={t("qr.card.description")} data-testid="qr-card-template">
      <details open>
        <summary className="min-h-11 cursor-pointer select-none py-2 text-sm font-bold text-foreground">{t("qr.card.toggle")}</summary>
        <div className="mt-2 grid gap-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <span className="text-[13px] font-bold text-muted-foreground">{t("qr.card.styleLabel")}</span>
            <div className="w-full max-w-xs"><SegmentedControl value={cardPreset} onChange={onCardPresetChange} label={t("qr.card.styleLabel")} options={[{ value: "light", label: t("qr.card.styleLight") }, { value: "dark", label: t("qr.card.styleDark") }]} /></div>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <UtilityField><span>{t("qr.card.titleLabel")}</span><UtilityInput className="min-h-11" value={cardContent.title} onChange={(event) => onCardEditsChange({ title: event.target.value })} /></UtilityField>
            <UtilityField><span>{t("qr.card.subtitleLabel")}</span><UtilityInput className="min-h-11" value={cardContent.subtitle} onChange={(event) => onCardEditsChange({ subtitle: event.target.value })} /></UtilityField>
            <UtilityField><span>{t("qr.card.footerLabel")}</span><UtilityInput className="min-h-11" value={cardContent.footer} onChange={(event) => onCardEditsChange({ footer: event.target.value })} /></UtilityField>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" className="min-h-11 rounded-xl" disabled={!qrReady || Boolean(cardBusy)} busy={cardBusy === "png"} onClick={onDownloadPng}><Download size={17} /> {cardBusy === "png" ? t("qr.card.busyPng") : t("qr.card.downloadPng")}</Button>
            <Button type="button" className="min-h-11 rounded-xl" variant="secondary" disabled={!qrReady || Boolean(cardBusy)} busy={cardBusy === "pdf"} onClick={onDownloadPdf}><Download size={17} /> {cardBusy === "pdf" ? t("qr.card.busyPdf") : t("qr.card.downloadPdf")}</Button>
          </div>
          {cardError && <p className="text-sm font-bold text-destructive" data-testid="qr-card-error" role="alert">{cardError}</p>}
        </div>
      </details>
    </UtilitySectionCard>
  );
}
