import { useTranslation } from "react-i18next";

import { Card } from "../../../components/ui/card";
import { formatBytes } from "../../../components/ui";
import { UtilityNotice } from "../../../components/UtilitySurface";
import {
  pickLocalized,
  type ExtractedInventory,
  type PreflightDocument,
  type PreflightLanguage,
} from "../types.ts";

export interface PreSendInventoryPanelProps {
  language: PreflightLanguage;
  document: PreflightDocument;
  inventory: ExtractedInventory;
}

export function PreSendInventoryPanel({ language, document, inventory }: PreSendInventoryPanelProps) {
  const { t } = useTranslation("features");
  const tf = (key: string, defaultValue: string, options?: Record<string, unknown>) =>
    String(t(`preSendCheck.${key}` as never, { defaultValue, ...(options ?? {}) } as never));

  const isEmpty = inventory.names.length === 0
    && inventory.departments.length === 0
    && inventory.contacts.length === 0
    && inventory.dates.length === 0
    && inventory.years.length === 0
    && document.links.length === 0
    && document.media.length === 0;

  const renderCount = (count: number) => (
    <span className="rounded-md border border-border bg-secondary px-1.5 py-0.5 text-xs font-semibold text-muted-foreground">
      {tf("inventory.times", "{{count}}×", { count })}
    </span>
  );

  return (
    <div className="space-y-3">
      <Card as="section" className="gap-2 p-4">
        <h2 className="font-heading text-base font-medium">{tf("inventory.title", "Found values overview")}</h2>
        <p className="text-sm text-muted-foreground">
          {tf("inventory.description", "A neutral list of values extracted from the document without priority ratings.")}
        </p>
      </Card>

      {isEmpty && (
        <UtilityNotice kind="info">
          <p>{tf("inventory.empty", "No names, contacts, dates, links or embedded images were found.")}</p>
        </UtilityNotice>
      )}

      {inventory.names.length > 0 && (
        <Card as="section" className="gap-2 p-4">
          <h3 className="text-sm font-bold">{tf("inventory.names", "Names")}</h3>
          <ul className="flex flex-wrap gap-2">
            {inventory.names.map((item) => (
              <li key={item.value} className="flex items-center gap-2 rounded-xl border border-border bg-secondary px-2.5 py-1.5">
                <span data-user-content="true" lang="und" className="break-all text-sm">{item.value}</span>
                {renderCount(item.count)}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {inventory.departments.length > 0 && (
        <Card as="section" className="gap-2 p-4">
          <h3 className="text-sm font-bold">{tf("inventory.departments", "Departments")}</h3>
          <ul className="flex flex-wrap gap-2">
            {inventory.departments.map((item) => (
              <li key={item.value} className="flex items-center gap-2 rounded-xl border border-border bg-secondary px-2.5 py-1.5">
                <span data-user-content="true" lang="und" className="break-all text-sm">{item.value}</span>
                {renderCount(item.count)}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {inventory.contacts.length > 0 && (
        <Card as="section" className="gap-2 p-4">
          <h3 className="text-sm font-bold">{tf("inventory.contacts", "Contacts")}</h3>
          <ul className="space-y-1.5">
            {inventory.contacts.map((item) => (
              <li key={`${item.kind}-${item.value}`} className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-secondary px-2.5 py-1.5">
                <span className="rounded-md border border-border bg-card px-1.5 py-0.5 text-xs font-semibold">
                  {item.kind === "email" ? tf("inventory.contactEmail", "Email") : tf("inventory.contactPhone", "Phone")}
                </span>
                <span data-user-content="true" lang="und" className="break-all font-mono text-sm">{item.value}</span>
                {renderCount(item.count)}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {inventory.dates.length > 0 && (
        <Card as="section" className="gap-2 p-4">
          <h3 className="text-sm font-bold">{tf("inventory.dates", "Dates")}</h3>
          <ul className="flex flex-wrap gap-2">
            {inventory.dates.map((item) => (
              <li key={item.value} className="flex items-center gap-2 rounded-xl border border-border bg-secondary px-2.5 py-1.5">
                <span data-user-content="true" lang="und" className="break-all text-sm">{item.value}</span>
                {item.iso && item.iso !== item.value && (
                  <span className="font-mono text-xs text-muted-foreground">{item.iso}</span>
                )}
                {renderCount(item.count)}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {inventory.years.length > 0 && (
        <Card as="section" className="gap-2 p-4">
          <h3 className="text-sm font-bold">{tf("inventory.years", "Years")}</h3>
          <ul className="flex flex-wrap gap-2">
            {inventory.years.map((item) => (
              <li key={item.year} className="flex items-center gap-2 rounded-xl border border-border bg-secondary px-2.5 py-1.5">
                <span data-user-content="true" lang="und" className="font-mono text-sm">{item.year}</span>
                {renderCount(item.count)}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {document.links.length > 0 && (
        <Card as="section" className="gap-2 p-4">
          <h3 className="text-sm font-bold">{tf("inventory.links", "Links")}</h3>
          <ul className="space-y-2">
            {document.links.map((link, index) => (
              <li key={`${index}-${link.target}`} className="space-y-1 rounded-xl border border-border bg-secondary p-2.5 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-md border border-border bg-card px-1.5 py-0.5 text-xs font-semibold">
                    {tf(`inventory.linkKind.${link.kind}`, link.kind)}
                  </span>
                  <span data-user-content="true" lang="und" className="text-xs text-muted-foreground">
                    {pickLocalized(link.location, language)}
                  </span>
                </div>
                {link.visibleText && (
                  <p className="break-all"><span data-user-content="true" lang="und">{link.visibleText}</span></p>
                )}
                <p data-user-content="true" lang="und" className="break-all font-mono text-xs text-muted-foreground">{link.target}</p>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {document.media.length > 0 && (
        <Card as="section" className="gap-2 p-4">
          <h3 className="text-sm font-bold">{tf("inventory.media", "Embedded images")}</h3>
          <ul className="space-y-2">
            {document.media.map((item, index) => (
              <li key={`${index}-${item.internalPath}`} className="space-y-1 rounded-xl border border-border bg-secondary p-2.5 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-md border border-border bg-card px-1.5 py-0.5 text-xs font-semibold">
                    {formatBytes(item.byteSize)}
                  </span>
                  <span
                    className={`rounded-md border px-1.5 py-0.5 text-xs font-semibold ${item.exif?.hasGps ? "border-destructive/30 bg-destructive/10 text-destructive" : "border-border bg-card text-muted-foreground"}`}
                  >
                    {item.exif?.hasGps
                      ? tf("inventory.mediaGpsYes", "GPS present")
                      : tf("inventory.mediaGpsNo", "No GPS detected")}
                  </span>
                  <span className="text-xs text-muted-foreground">{item.mimeType}</span>
                </div>
                <p data-user-content="true" lang="und" className="break-all font-mono text-xs">{item.internalPath}</p>
                {item.originalName && (
                  <p className="text-xs">
                    <span className="font-semibold">{tf("inventory.mediaOriginalName", "Original name")}: </span>
                    <span data-user-content="true" lang="und" className="break-all">{item.originalName}</span>
                  </p>
                )}
                <p className="text-xs">
                  <span className="font-semibold">{tf("inventory.mediaAltText", "Alt text")}: </span>
                  {item.altText
                    ? <span data-user-content="true" lang="und" className="break-all">{item.altText}</span>
                    : <span className="text-muted-foreground">{tf("inventory.mediaAltTextNone", "None")}</span>}
                </p>
                {item.exif && (item.exif.make || item.exif.model || item.exif.software || item.exif.artist || item.exif.dateTimeOriginal) && (
                  <p className="text-xs text-muted-foreground">
                    {[item.exif.make, item.exif.model, item.exif.software, item.exif.artist, item.exif.dateTimeOriginal]
                      .filter((value): value is string => Boolean(value))
                      .map((value, valueIndex) => (
                        <span key={`${valueIndex}-${value}`} data-user-content="true" lang="und">{value} </span>
                      ))}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
