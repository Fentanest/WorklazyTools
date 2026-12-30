import { Download, Info } from "lucide-react";
import type { TFunction } from "i18next";

import type { HandoffInput } from "../../app/memoryHandoff";
import { FileShareButton } from "../../components/FileShareButton";
import { grantOneShotSafeTarget } from "../../app/toolState";
import { formatBytes, ResultCard } from "../../components/ui";
import { Button } from "../../components/ui/button";
import type { DownloadResult } from "./excelMergerHelpers.ts";

export function ExcelResultSection({ result, preserveLegacyXls, sender, t }: {
  result: DownloadResult;
  preserveLegacyXls: boolean;
  sender: { reason: string | null; send: (input: HandoffInput) => void };
  t: TFunction<"features">;
}) {
  const translate = t as unknown as (key: string, opts?: Record<string, unknown>) => string;
  return (
    <ResultCard
      title={t("excel.result.title")}
      message={t("excel.result.message", { fileCount: result.fileCount, sheetCount: result.sheetCount, outputCount: result.outputSheetCount, encrypted: result.encrypted ? t("excel.result.encrypted") : "" })}
    >
      <div className="flex flex-wrap items-center gap-2" data-testid="excel-result-actions"><Button render={<a href={result.url} download={result.fileName} data-testid="excel-result-download" />} className="h-auto min-h-11 rounded-xl" variant="secondary"><Download size={17} /><span className="min-w-0 overflow-hidden text-ellipsis">{result.fileName}</span><small className="text-xs text-muted-foreground">{formatBytes(result.size)}</small></Button><FileShareButton url={result.url} fileName={result.fileName} mimeType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" /></div>
      {preserveLegacyXls ? <p className="mt-2 text-sm text-muted-foreground">{t("excel.result.cleanerIsolated")}</p> : <div className="mt-3 grid justify-items-start gap-2" data-testid="excel-cleaner-handoff">
        <Button type="button" variant="outline" onClick={() => {
          grantOneShotSafeTarget("excel-merger", "/tools/excel-cleaner");
          sender.send({ receiverId: "excel-cleaner", entryPath: "/tools/excel-cleaner", files: [result.file], origin: "generated", source: "excel-merger" });
        }}>{t(sender.reason ? "excel.result.cleanerRetry" : "excel.result.sendToCleaner")}</Button>
        <p className="text-sm text-muted-foreground">{t("excel.result.cleanerInputNotice")}</p>
        {sender.reason && <p role="alert" className="text-sm text-destructive">{t("excel.result.cleanerFailed")}</p>}
      </div>}
      {result.summaryTextNumericExcludedCount > 0 && (
        <p className="mt-2 text-sm text-amber-800 dark:text-amber-300" data-testid="excel-summary-excluded-notice">
          {translate("excel.smart.summaryExcludedNotice", { count: result.summaryTextNumericExcludedCount })}
        </p>
      )}
      {result.warnings.length > 0 && (
        <div className="mt-2 grid gap-1" data-testid="excel-result-warnings">{result.warnings.map((warning) => <p className="flex items-start gap-1.5 text-xs text-amber-800 dark:text-amber-300" key={warning}><Info className="mt-0.5 shrink-0" size={13} /> {warning}</p>)}</div>
      )}
    </ResultCard>
  );
}
