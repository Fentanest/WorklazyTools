import { useState } from "react";
import { AlertCircle, ArrowDown, ArrowUp, CheckCircle2, Eye, EyeOff, FileLock2, LoaderCircle, LockKeyhole, X } from "lucide-react";
import type { TFunction } from "i18next";

import { formatBytes } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import type { ExcelFileEntry } from "./excelMergerHelpers.ts";

export function ExcelFileList({ entries, onRemove, onMove, onPasswordChange, onPasswordInspect, t }: {
  entries: ExcelFileEntry[];
  onRemove: (id: string) => void;
  onMove: (index: number, direction: -1 | 1) => void;
  onPasswordChange: (id: string, password: string) => void;
  onPasswordInspect: (id: string, password: string) => void;
  t: TFunction<"features">;
}) {
  const [visiblePasswords, setVisiblePasswords] = useState<Set<string>>(new Set());
  if (!entries.length) return null;

  const togglePassword = (id: string) => setVisiblePasswords((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  return (
    <div className="mt-3 grid gap-2.5" data-testid="excel-file-list">
      {entries.map((entry, index) => (
        <Card className={`gap-0 overflow-visible rounded-2xl border p-3 shadow-sm ${entry.encrypted ? "border-amber-500/40" : "border-border"}`} data-testid="excel-file-item" data-inspection={entry.inspection} data-encrypted={entry.encrypted || undefined} key={entry.id}>
          <div className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto_auto] items-center gap-2 max-[620px]:grid-cols-[auto_minmax(0,1fr)_auto]">
            <span className="grid h-8 min-w-10 place-items-center rounded-lg bg-green-500/15 px-1.5 text-[10px] font-extrabold text-green-800 dark:text-green-300">{entry.file.name.split(".").pop()?.slice(0, 4).toUpperCase()}</span>
            <span className="min-w-0" data-testid="excel-file-meta"><strong className="block overflow-hidden text-ellipsis whitespace-nowrap text-sm">{entry.file.name}</strong><small className="block text-xs text-muted-foreground">{formatBytes(entry.file.size)}</small></span>
            <span className="flex items-center gap-1 text-xs font-bold text-muted-foreground max-[620px]:col-span-2 max-[620px]:col-start-1" data-testid="excel-file-status" data-state={entry.inspection}>
              {entry.inspection === "checking"
                ? <><LoaderCircle className="animate-spin" size={14} /> {t("excel.fileList.checking")}</>
                : entry.encrypted
                  ? <><FileLock2 size={14} /> {t("excel.fileList.encrypted")}</>
                  : entry.inspection === "error"
                    ? <><AlertCircle size={14} /> {t("excel.fileList.needsCheck")}</>
                    : entry.inspection === "degradedLegacy"
                      ? <><AlertCircle size={14} /> {t("excel.fileList.degradedLegacy")}</>
                    : <><CheckCircle2 size={14} /> {t("excel.fileList.available")}</>}
            </span>
            <span className="flex items-center gap-0.5 max-[620px]:col-start-3 max-[620px]:row-start-1">
              <Button variant="ghost" size="icon-sm" className="rounded-lg" type="button" onClick={() => onMove(index, -1)} disabled={index === 0} aria-label={t("excel.fileList.moveUp", { name: entry.file.name })}><ArrowUp size={15} /></Button>
              <Button variant="ghost" size="icon-sm" className="rounded-lg" type="button" onClick={() => onMove(index, 1)} disabled={index === entries.length - 1} aria-label={t("excel.fileList.moveDown", { name: entry.file.name })}><ArrowDown size={15} /></Button>
            </span>
            <Button className="rounded-lg text-destructive hover:bg-destructive/10 hover:text-destructive max-[620px]:col-start-3 max-[620px]:row-start-2" variant="ghost" size="icon-sm" type="button" onClick={() => onRemove(entry.id)} aria-label={t("excel.fileList.remove", { name: entry.file.name })}><X size={17} /></Button>
          </div>
          {entry.encrypted && (
            <div className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-2 rounded-xl bg-amber-500/10 p-2.5" data-testid="excel-input-password">
              <LockKeyhole className="text-amber-800 dark:text-amber-300" size={16} />
              <label className="text-xs font-bold text-muted-foreground" htmlFor={`password-${entry.id}`}>{t("excel.protect.password")}</label>
              <div className="col-span-full flex h-10 items-center rounded-xl border border-input bg-background pl-3 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/20">
                <input className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none max-[620px]:text-base"
                  id={`password-${entry.id}`}
                  type={visiblePasswords.has(entry.id) ? "text" : "password"}
                  value={entry.password}
                  onChange={(event) => onPasswordChange(entry.id, event.target.value)}
                  onBlur={(event) => onPasswordInspect(entry.id, event.target.value)}
                  onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
                  placeholder={t("excel.fileList.passwordPlaceholder")}
                  autoComplete="off"
                />
                <Button className="rounded-xl" variant="ghost" size="icon-sm" type="button" onClick={() => togglePassword(entry.id)} aria-label={t("excel.protect.toggle")}>
                  {visiblePasswords.has(entry.id) ? <EyeOff size={16} /> : <Eye size={16} />}
                </Button>
              </div>
              <small className="col-span-full text-xs text-muted-foreground">{t("excel.fileList.passwordHelp")}</small>
            </div>
          )}
          {entry.degradedLegacy && !entry.error && <p className="mt-2 flex items-start gap-1.5 text-xs text-amber-800 dark:text-amber-300" data-testid="excel-file-warning"><AlertCircle className="mt-0.5 shrink-0" size={13} /> {t("excel.fileList.degradedLegacyHelp")}</p>}
          {entry.error && <p className="mt-2 flex items-start gap-1.5 text-xs font-bold text-destructive" data-testid="excel-file-error"><AlertCircle className="mt-0.5 shrink-0" size={13} /> {entry.error}</p>}
        </Card>
      ))}
    </div>
  );
}
