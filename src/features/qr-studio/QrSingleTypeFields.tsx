import { X } from "lucide-react";
import { useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useTranslation } from "react-i18next";

import { UtilityField, UtilityInput, UtilitySectionCard, UtilitySelect, UtilityTextarea } from "../../components/UtilitySurface";
import { Button } from "../../components/ui/button";
import { QR_SINGLE_TYPES, type QrSingleDesign, type QrSingleFields, type QrSingleType } from "./qrSingle.ts";
import { nextQrTypeIndex } from "./qrStudioHelpers.ts";

interface QrSingleTypeFieldsProps {
  selectedType: QrSingleType;
  fields: QrSingleFields;
  size: number;
  dark: string;
  light: string;
  transparent: boolean;
  margin: number;
  errorCorrection: "L" | "M" | "Q" | "H";
  logo: File | undefined;
  logoDesign: QrSingleDesign;
  onFieldChange: <K extends keyof QrSingleFields>(key: K, value: QrSingleFields[K]) => void;
  onChooseType: (next: QrSingleType) => void;
  onSizeChange: (value: number) => void;
  onDarkChange: (value: string) => void;
  onLightChange: (value: string) => void;
  onTransparentChange: (value: boolean) => void;
  onMarginChange: (value: number) => void;
  onErrorCorrectionChange: (value: "L" | "M" | "Q" | "H") => void;
  onLogoChange: (value: File | undefined) => void;
}

export function QrSingleTypeFields({
  selectedType,
  fields,
  size,
  dark,
  light,
  transparent,
  margin,
  errorCorrection,
  logo,
  logoDesign,
  onFieldChange,
  onChooseType,
  onSizeChange,
  onDarkChange,
  onLightChange,
  onTransparentChange,
  onMarginChange,
  onErrorCorrectionChange,
  onLogoChange,
}: QrSingleTypeFieldsProps) {
  const { t } = useTranslation("features");
  const typeTabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleTypeTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    const nextIndex = nextQrTypeIndex(event.key, index, QR_SINGLE_TYPES.length);
    if (nextIndex === undefined) return;
    event.preventDefault();
    onChooseType(QR_SINGLE_TYPES[nextIndex]);
    typeTabRefs.current[nextIndex]?.focus();
  };

  return (
    <UtilitySectionCard title={t("qr.contentStyle")}>
      <div role="tablist" aria-label={t("qr.single.typesLabel")} className="grid grid-cols-4 gap-2 min-[620px]:grid-cols-7">
        {QR_SINGLE_TYPES.map((item, index) => (
          <button
            key={item}
            ref={(node) => { typeTabRefs.current[index] = node; }}
            id={`qr-type-tab-${item}`}
            type="button"
            role="tab"
            aria-selected={selectedType === item}
            aria-controls="qr-type-panel"
            tabIndex={selectedType === item ? 0 : -1}
            data-testid={`qr-type-${item}`}
            onClick={() => onChooseType(item)}
            onKeyDown={(event) => handleTypeTabKeyDown(event, index)}
            className={`min-h-11 rounded-xl border px-2 text-sm font-bold outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 ${selectedType === item ? "border-primary bg-primary text-primary-foreground shadow-sm" : "border-border bg-background text-muted-foreground hover:bg-muted"}`}
          >
            {t(`qr.single.types.${item}`)}
          </button>
        ))}
      </div>
      <div id="qr-type-panel" role="tabpanel" aria-labelledby={`qr-type-tab-${selectedType}`} className="mt-4 grid gap-3">
        {selectedType === "url" && (
          <UtilityField>
            <span>{t("qr.single.fields.url")}</span>
            <UtilityInput className="min-h-11" data-testid="qr-content" type="text" inputMode="url" value={fields.url} onChange={(event) => onFieldChange("url", event.target.value)} />
          </UtilityField>
        )}
        {selectedType === "text" && (
          <UtilityField>
            <span>{t("qr.single.fields.text")}</span>
            <UtilityTextarea className="min-h-32 rounded-xl" data-testid="qr-content" value={fields.text} onChange={(event) => onFieldChange("text", event.target.value)} />
          </UtilityField>
        )}
        {selectedType === "wifi" && (
          <>
            <UtilityField>
              <span>{t("qr.single.fields.wifiSsid")}</span>
              <UtilityInput className="min-h-11" value={fields.wifiSsid} onChange={(event) => onFieldChange("wifiSsid", event.target.value)} />
            </UtilityField>
            <div className="grid grid-cols-2 gap-3 max-[620px]:grid-cols-1">
              <UtilityField>
                <span>{t("qr.single.fields.wifiSecurity")}</span>
                <UtilitySelect value={fields.wifiSecurity} onChange={(event) => onFieldChange("wifiSecurity", event.target.value as QrSingleFields["wifiSecurity"])}>
                  <option value="WPA">{t("qr.single.fields.wifiSecurityWpa")}</option>
                  <option value="WEP">{t("qr.single.fields.wifiSecurityWep")}</option>
                  <option value="nopass">{t("qr.single.fields.wifiSecurityNone")}</option>
                </UtilitySelect>
              </UtilityField>
              <UtilityField>
                <span>{t("qr.single.fields.wifiPassword")}</span>
                <UtilityInput className="min-h-11" type="text" autoComplete="off" value={fields.wifiPassword} onChange={(event) => onFieldChange("wifiPassword", event.target.value)} />
              </UtilityField>
            </div>
            <label className="flex min-h-11 items-center gap-2 text-sm font-medium text-foreground">
              <input type="checkbox" checked={fields.wifiHidden} onChange={(event) => onFieldChange("wifiHidden", event.target.checked)} />
              <span>{t("qr.single.fields.wifiHidden")}</span>
            </label>
          </>
        )}
        {selectedType === "vcard" && (
          <div className="grid grid-cols-2 gap-3 max-[620px]:grid-cols-1">
            <UtilityField>
              <span>{t("qr.single.fields.vcardFormattedName")}</span>
              <UtilityInput className="min-h-11" value={fields.vcardFormattedName} onChange={(event) => onFieldChange("vcardFormattedName", event.target.value)} />
            </UtilityField>
            <UtilityField>
              <span>{t("qr.single.fields.vcardTitle")}</span>
              <UtilityInput className="min-h-11" value={fields.vcardTitle} onChange={(event) => onFieldChange("vcardTitle", event.target.value)} />
            </UtilityField>
            <UtilityField>
              <span>{t("qr.single.fields.vcardFamilyName")}</span>
              <UtilityInput className="min-h-11" value={fields.vcardFamilyName} onChange={(event) => onFieldChange("vcardFamilyName", event.target.value)} />
            </UtilityField>
            <UtilityField>
              <span>{t("qr.single.fields.vcardGivenName")}</span>
              <UtilityInput className="min-h-11" value={fields.vcardGivenName} onChange={(event) => onFieldChange("vcardGivenName", event.target.value)} />
            </UtilityField>
            <UtilityField>
              <span>{t("qr.single.fields.vcardOrganization")}</span>
              <UtilityInput className="min-h-11" value={fields.vcardOrganization} onChange={(event) => onFieldChange("vcardOrganization", event.target.value)} />
            </UtilityField>
            <UtilityField>
              <span>{t("qr.single.fields.vcardPhone")}</span>
              <UtilityInput className="min-h-11" type="tel" value={fields.vcardPhone} onChange={(event) => onFieldChange("vcardPhone", event.target.value)} />
            </UtilityField>
            <UtilityField>
              <span>{t("qr.single.fields.vcardEmail")}</span>
              <UtilityInput className="min-h-11" type="email" value={fields.vcardEmail} onChange={(event) => onFieldChange("vcardEmail", event.target.value)} />
            </UtilityField>
            <UtilityField>
              <span>{t("qr.single.fields.vcardUrl")}</span>
              <UtilityInput className="min-h-11" inputMode="url" value={fields.vcardUrl} onChange={(event) => onFieldChange("vcardUrl", event.target.value)} />
            </UtilityField>
          </div>
        )}
        {selectedType === "tel" && (
          <UtilityField>
            <span>{t("qr.single.fields.telNumber")}</span>
            <UtilityInput className="min-h-11" type="tel" value={fields.telNumber} onChange={(event) => onFieldChange("telNumber", event.target.value)} />
          </UtilityField>
        )}
        {selectedType === "sms" && (
          <>
            <UtilityField>
              <span>{t("qr.single.fields.smsNumber")}</span>
              <UtilityInput className="min-h-11" type="tel" value={fields.smsNumber} onChange={(event) => onFieldChange("smsNumber", event.target.value)} />
            </UtilityField>
            <UtilityField>
              <span>{t("qr.single.fields.smsMessage")}</span>
              <UtilityTextarea className="min-h-24 rounded-xl" value={fields.smsMessage} onChange={(event) => onFieldChange("smsMessage", event.target.value)} />
            </UtilityField>
          </>
        )}
        {selectedType === "email" && (
          <>
            <div className="grid grid-cols-2 gap-3 max-[620px]:grid-cols-1">
              <UtilityField>
                <span>{t("qr.single.fields.emailAddress")}</span>
                <UtilityInput className="min-h-11" type="email" value={fields.emailAddress} onChange={(event) => onFieldChange("emailAddress", event.target.value)} />
              </UtilityField>
              <UtilityField>
                <span>{t("qr.single.fields.emailSubject")}</span>
                <UtilityInput className="min-h-11" value={fields.emailSubject} onChange={(event) => onFieldChange("emailSubject", event.target.value)} />
              </UtilityField>
            </div>
            <UtilityField>
              <span>{t("qr.single.fields.emailBody")}</span>
              <UtilityTextarea className="min-h-24 rounded-xl" value={fields.emailBody} onChange={(event) => onFieldChange("emailBody", event.target.value)} />
            </UtilityField>
          </>
        )}
      </div>
      <div className="mt-4 grid grid-cols-2 gap-3 border-t border-border pt-4 max-[620px]:grid-cols-1">
        <UtilityField><span>{t("qr.size")}</span><UtilitySelect value={size} onChange={(event) => onSizeChange(Number(event.target.value))}><option value={320}>320px</option><option value={640}>640px</option><option value={1024}>1024px</option></UtilitySelect></UtilityField>
        <UtilityField><span>{t("qr.single.design.errorCorrection")}</span><UtilitySelect value={errorCorrection} onChange={(event) => onErrorCorrectionChange(event.target.value as "L" | "M" | "Q" | "H")}><option value="L">L</option><option value="M">M</option><option value="Q">Q</option><option value="H">H</option></UtilitySelect></UtilityField>
        <UtilityField><span>{t("qr.color")}</span><UtilityInput className="cursor-pointer p-1" type="color" value={dark} onChange={(event) => onDarkChange(event.target.value)} /></UtilityField>
        <UtilityField><span>{t("qr.single.design.background")}</span><UtilityInput className="cursor-pointer p-1" type="color" value={light} onChange={(event) => onLightChange(event.target.value)} /></UtilityField>
        <UtilityField><span>{t("qr.single.design.quietZone")}</span><UtilitySelect value={margin} onChange={(event) => onMarginChange(Number(event.target.value))}>{Array.from({ length: 9 }, (_, value) => <option key={value} value={value}>{value}</option>)}</UtilitySelect></UtilityField>
        <label className="flex min-h-11 items-center gap-2 self-end rounded-xl border border-border px-3 py-2 text-sm font-medium text-foreground">
          <input type="checkbox" checked={transparent} onChange={(event) => onTransparentChange(event.target.checked)} />
          <span>{t("qr.single.design.transparent")}</span>
        </label>
        <UtilityField className="col-span-full">
          <span>{t("qr.logo")}</span>
          <UtilityInput key={logo ? "logo-set" : "logo-clear"} className="h-auto min-h-10 py-1.5 file:mr-3 file:rounded-lg file:border-0 file:bg-muted file:px-3 file:py-1.5 file:text-xs file:font-bold" type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => onLogoChange(event.target.files?.[0])} />
          {logo && (
            <span className="flex items-center justify-between gap-2 text-xs font-medium text-muted-foreground">
              <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{logo.name}</span>
              <Button type="button" variant="ghost" size="icon-sm" className="rounded-lg" aria-label={t("qr.single.design.logoRemove")} onClick={() => onLogoChange(undefined)}><X size={16} /></Button>
            </span>
          )}
        </UtilityField>
        {transparent && <p className="col-span-full text-xs text-muted-foreground">{t("qr.single.design.transparentHint")}</p>}
        {logo && <p className="col-span-full text-xs text-muted-foreground" data-testid="qr-logo-rules">{t("qr.single.design.logoRules", { level: logoDesign.errorCorrection, margin: logoDesign.margin })}</p>}
      </div>
    </UtilitySectionCard>
  );
}
