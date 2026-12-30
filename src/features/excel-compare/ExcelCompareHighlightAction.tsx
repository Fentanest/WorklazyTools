import { Download } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "../../components/ui/button";
import { downloadBlob } from "../../utils/blobDownload";
import { createUniqueSafeFileName, SafeFileNameRegistry } from "../../utils/fileNameSafety.ts";
import { scanOoxmlLoss, type OoxmlLossScanResult } from "../spreadsheet-core/ooxmlLossScanner.ts";
import { highlightOriginalWorkbook } from "./highlightOriginalWorkbook.ts";
import type { ExcelCompareMode, ExcelComparePairResult } from "./types.ts";

type LooseT = (key: string, options?: Record<string, unknown>) => string;

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

interface ExcelCompareHighlightActionProps {
  mode: ExcelCompareMode;
  result: ExcelComparePairResult;
  rightFile: File;
  rightSheet: string;
  reportUrl: string;
  reportFileName: string;
  language: "ko" | "en";
  t: LooseT;
}

interface PendingLoss {
  buffer: ArrayBuffer;
  loss: OoxmlLossScanResult;
}

function fileStem(name: string) {
  return name.replace(/\.[^.]+$/u, "");
}

export function ExcelCompareHighlightAction({
  mode,
  result,
  rightFile,
  rightSheet,
  reportUrl,
  reportFileName,
  language,
  t,
}: ExcelCompareHighlightActionProps) {
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [pendingLoss, setPendingLoss] = useState<PendingLoss>();

  if (mode === "reconcile") {
    return (
      <p className="mt-2 text-xs text-muted-foreground" data-testid="excel-highlight-reconcile-notice">
        {t("features:excelCompare.highlight.reconcileNotice")}
      </p>
    );
  }

  const nativeWorkbook = result.rightFormat === "xlsx" || result.rightFormat === "xlsm";

  const generate = async (buffer: ArrayBuffer) => {
    const highlighted = await highlightOriginalWorkbook({
      rightBuffer: buffer,
      rightFormat: result.rightFormat,
      rightSheetName: rightSheet,
      records: result.records,
      rightPreview: result.originalSheets?.right,
      language,
    });
    const fileName = createUniqueSafeFileName(
      `${fileStem(rightFile.name)}-highlighted.xlsx`,
      new SafeFileNameRegistry(),
      "excel-highlight.xlsx",
    );
    downloadBlob(new Blob([highlighted], { type: XLSX_MIME }), fileName);
    setPendingLoss(undefined);
  };

  const start = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const buffer = await rightFile.arrayBuffer();
      if (nativeWorkbook) {
        const loss = await scanOoxmlLoss(buffer);
        if (loss.hasPotentialLoss) {
          setPendingLoss({ buffer, loss });
          return;
        }
      }
      await generate(buffer);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const confirmLoss = async () => {
    if (!pendingLoss || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await generate(pendingLoss.buffer);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-2 rounded-xl border border-border bg-muted/25 p-3" data-testid="excel-highlight-panel">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="rounded-xl"
          data-testid="excel-highlight-save"
          disabled={busy}
          onClick={() => void start()}
        >
          <Download size={15} />
          {t(busy ? "features:excelCompare.highlight.busy" : nativeWorkbook ? "features:excelCompare.highlight.saveOriginal" : "features:excelCompare.highlight.saveTable")}
        </Button>
      </div>
      <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{t("features:excelCompare.highlight.formulaMergeNote")}</p>
      {result.rightFormat === "xlsm" && (
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground" data-testid="excel-highlight-xlsm-note">{t("features:excelCompare.highlight.xlsmNote")}</p>
      )}
      {!nativeWorkbook && (
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground" data-testid="excel-highlight-fallback-note">{t("features:excelCompare.highlight.fallbackNote")}</p>
      )}
      {failed && (
        <p className="mt-2 text-sm text-destructive" role="alert" data-testid="excel-highlight-error">{t("features:excelCompare.highlight.error")}</p>
      )}

      {pendingLoss && (
        <div
          className="mt-3 grid gap-2 rounded-xl border border-amber-400 bg-background p-3 shadow-sm"
          role="dialog"
          aria-modal="false"
          aria-labelledby={titleId}
          data-testid="excel-highlight-loss-dialog"
        >
          <h4 id={titleId} className="font-heading text-base font-medium">{t("features:excelCompare.highlight.lossTitle")}</h4>
          <p className="text-sm text-muted-foreground">{t("features:excelCompare.highlight.lossDescription")}</p>
          <ul className="grid gap-1 text-sm">
            {pendingLoss.loss.items.map((item) => (
              <li key={item.category}>
                <strong>{t(`features:excelLookup.ooxmlLoss.${item.category}`)}</strong> ({item.count})
                <span className="ml-2 break-all text-xs text-muted-foreground">{item.entries.join(", ")}</span>
              </li>
            ))}
          </ul>
          {pendingLoss.loss.isMacroEnabled && (
            <p className="text-xs text-muted-foreground">{t("features:excelCompare.highlight.xlsmNote")}</p>
          )}
          <div className="mt-1 flex flex-wrap gap-2">
            <Button type="button" size="sm" className="rounded-xl" data-testid="excel-highlight-loss-confirm" disabled={busy} onClick={() => void confirmLoss()}>
              {t("features:excelCompare.highlight.lossConfirm")}
            </Button>
            {reportUrl ? (
              <Button
                render={<a href={reportUrl} download={reportFileName} onClick={() => setPendingLoss(undefined)} />}
                type="button"
                variant="secondary"
                size="sm"
                className="rounded-xl"
                data-testid="excel-highlight-loss-report"
              >
                {t("features:excelCompare.highlight.lossReportOnly")}
              </Button>
            ) : (
              <Button type="button" variant="secondary" size="sm" className="rounded-xl" disabled data-testid="excel-highlight-loss-report">
                {t("features:excelCompare.highlight.lossReportOnly")}
              </Button>
            )}
            <Button type="button" variant="outline" size="sm" className="rounded-xl" data-testid="excel-highlight-loss-cancel" disabled={busy} onClick={() => setPendingLoss(undefined)}>
              {t("features:excelCompare.highlight.lossCancel")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
