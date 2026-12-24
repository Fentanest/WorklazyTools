import { FileSpreadsheet } from "lucide-react";
import type { TFunction } from "i18next";

import { UtilityField, UtilityInput, UtilityNotice, UtilitySectionCard, UtilitySelect } from "../../components/UtilitySurface";
import { ToggleRow } from "../../components/ui";
import { Card } from "../../components/ui/card";
import type { MergeMode, SheetNameRule } from "./types";

export function ExcelOutputSettingsSection({
  t,
  mergeMode,
  sheetNameRule,
  setSheetNameRule,
  xlsxFormulas,
  setXlsxFormulas,
  xlsxFormatting,
  setXlsxFormatting,
  xlsFormulas,
  xlsFormatting,
  changeXlsRetention,
  precisionPreparing,
  loading,
  csvEncoding,
  setCsvEncoding,
  clearResult,
  trimEmptyEdges,
  setTrimEmptyEdges,
  sheetTrimRows,
  setSheetTrimRows,
  sheetTrimColumns,
  setSheetTrimColumns,
  sheetTrimThreshold,
  setSheetTrimThreshold,
  skipHeaderRows,
  setSkipHeaderRows,
  outputName,
  setOutputName,
}: {
  t: TFunction<"features">;
  mergeMode: MergeMode;
  sheetNameRule: SheetNameRule;
  setSheetNameRule: (value: SheetNameRule) => void;
  xlsxFormulas: boolean;
  setXlsxFormulas: (value: boolean) => void;
  xlsxFormatting: boolean;
  setXlsxFormatting: (value: boolean) => void;
  xlsFormulas: boolean;
  xlsFormatting: boolean;
  changeXlsRetention: (kind: "formulas" | "formatting", checked: boolean) => void;
  precisionPreparing: boolean;
  loading: boolean;
  csvEncoding: "auto" | "utf-8" | "euc-kr";
  setCsvEncoding: (value: "auto" | "utf-8" | "euc-kr") => void;
  clearResult: () => void;
  trimEmptyEdges: boolean;
  setTrimEmptyEdges: (value: boolean) => void;
  sheetTrimRows: boolean;
  setSheetTrimRows: (value: boolean) => void;
  sheetTrimColumns: boolean;
  setSheetTrimColumns: (value: boolean) => void;
  sheetTrimThreshold: number;
  setSheetTrimThreshold: (value: number) => void;
  skipHeaderRows: number;
  setSkipHeaderRows: (value: number) => void;
  outputName: string;
  setOutputName: (value: string) => void;
}) {
  return (
    <UtilitySectionCard step={4} title={t("excel.steps.output.title")} description={t("excel.steps.output.description")}>
      <div className="grid grid-cols-2 gap-3 max-[720px]:grid-cols-1" data-testid="excel-settings-categories">
        <Card as="section" className="gap-0 overflow-visible rounded-2xl border border-border p-3 shadow-sm" data-testid="excel-settings-category">
          <h3 className="mb-1 font-heading text-base font-medium">{t("excel.output.categories.xlsxInput")}</h3>
          <div className="divide-y divide-border">
            <ToggleRow
              label={t("excel.output.xlsxFormulas")}
              description={t(xlsxFormulas ? "excel.output.xlsxFormulasOn" : "excel.output.xlsxFormulasOff")}
              checked={xlsxFormulas}
              onChange={(checked) => { setXlsxFormulas(checked); clearResult(); }}
            />
            <ToggleRow
              label={t("excel.output.xlsxFormatting")}
              description={t(xlsxFormatting ? "excel.output.xlsxFormattingOn" : "excel.output.xlsxFormattingOff")}
              checked={xlsxFormatting}
              onChange={(checked) => { setXlsxFormatting(checked); clearResult(); }}
            />
          </div>
        </Card>

        <Card as="section" className="gap-0 overflow-visible rounded-2xl border border-border p-3 shadow-sm" data-testid="excel-settings-category">
          <h3 className="mb-1 font-heading text-base font-medium">{t("excel.output.categories.xlsInput")}</h3>
          <div className="divide-y divide-border">
            <ToggleRow
              label={t("excel.xlsPreserve.formulasLabel")}
              description={t(xlsFormulas ? "excel.xlsPreserve.formulasOn" : "excel.xlsPreserve.formulasOff")}
              checked={xlsFormulas}
              onChange={(checked) => changeXlsRetention("formulas", checked)}
              disabled={precisionPreparing || loading}
            />
            <ToggleRow
              label={t("excel.xlsPreserve.formattingLabel")}
              description={t(xlsFormatting ? "excel.xlsPreserve.formattingOn" : "excel.xlsPreserve.formattingOff")}
              checked={xlsFormatting}
              onChange={(checked) => changeXlsRetention("formatting", checked)}
              disabled={precisionPreparing || loading}
            />
          </div>
          <UtilityNotice className="mt-2" kind="warning">{t("excel.xlsPreserve.reloadNotice")}</UtilityNotice>
        </Card>

        <Card as="section" className="gap-0 overflow-visible rounded-2xl border border-border p-3 shadow-sm" data-testid="excel-settings-category">
          <h3 className="mb-3 font-heading text-base font-medium">{t("excel.output.categories.csvInput")}</h3>
          <UtilityField><span>{t("excel.output.csvEncoding")}</span><small className="font-normal text-muted-foreground">{t("excel.output.csvEncodingHelp")}</small><UtilitySelect value={csvEncoding} onChange={(event) => { setCsvEncoding(event.target.value as "auto" | "utf-8" | "euc-kr"); clearResult(); }}><option value="auto">{t("excel.output.csvAuto")}</option><option value="utf-8">UTF-8</option><option value="euc-kr">CP949 / EUC-KR</option></UtilitySelect></UtilityField>
        </Card>

        <Card as="section" className="gap-0 overflow-visible rounded-2xl border border-border p-3 shadow-sm" data-testid="excel-settings-category">
          <h3 className="mb-1 font-heading text-base font-medium">{t("excel.output.categories.emptyAreas")}</h3>
          <div className="divide-y divide-border">
            <ToggleRow
              label={t("excel.output.trimEdges")}
              description={t("excel.output.trimEdgesHelp")}
              checked={trimEmptyEdges}
              onChange={(checked) => { setTrimEmptyEdges(checked); clearResult(); }}
            />
            <ToggleRow
              label={t("excel.output.trimRows")}
              description={t("excel.output.trimRowsHelp")}
              checked={sheetTrimRows}
              onChange={(checked) => { setSheetTrimRows(checked); clearResult(); }}
            />
            <ToggleRow
              label={t("excel.output.trimColumns")}
              description={t("excel.output.trimColumnsHelp")}
              checked={sheetTrimColumns}
              onChange={(checked) => { setSheetTrimColumns(checked); clearResult(); }}
            />
            <UtilityField className="border-t border-border pt-2.5" data-testid="excel-sheet-trim-threshold">
              <span>{t("excel.output.trimThreshold")}</span><small className="font-normal text-muted-foreground">{t("excel.output.trimThresholdHelp")}</small>
              <span className="flex items-center gap-2">
                <UtilityInput
                  type="number"
                  min={1}
                  step={1}
                  inputMode="numeric"
                  value={sheetTrimThreshold}
                  disabled={!sheetTrimRows && !sheetTrimColumns}
                  onChange={(event) => {
                    const next = Number(event.target.value);
                    if (Number.isFinite(next)) setSheetTrimThreshold(Math.max(1, Math.floor(next)));
                    clearResult();
                  }}
                  aria-label={t("excel.output.trimThresholdAria")}
                />
                <small className="shrink-0 font-normal text-muted-foreground">{t("excel.output.orMore")}</small>
              </span>
            </UtilityField>
          </div>
        </Card>

        <Card as="section" className="gap-0 overflow-visible rounded-2xl border border-border p-3 shadow-sm" data-testid="excel-settings-category">
          <h3 className="mb-3 font-heading text-base font-medium">{t("excel.output.categories.mergeDetails")}</h3>
          <div className="grid gap-3">
            <UtilityField>
              <span>{t("excel.output.skipHeaders")}</span><small className="font-normal text-muted-foreground">{t("excel.output.skipHeadersHelp")}</small>
              <span className="flex items-center gap-2"><UtilityInput type="number" min={0} step={1} inputMode="numeric" value={skipHeaderRows} disabled={mergeMode !== "vertical"} onChange={(event) => { setSkipHeaderRows(Math.max(0, Math.floor(Number(event.target.value) || 0))); clearResult(); }} /><small className="shrink-0 font-normal text-muted-foreground">{t("excel.output.rows")}</small></span>
            </UtilityField>
            <UtilityField>
              <span>{t("excel.output.sheetNameRule")}</span><small className="font-normal text-muted-foreground">{t("excel.output.sheetNameRuleHelp")}</small>
              <UtilitySelect value={sheetNameRule} disabled={mergeMode !== "sheets"} onChange={(event) => setSheetNameRule(event.target.value as SheetNameRule)}>
                <option value="file-sheet">{t("excel.output.fileSheet")}</option>
                <option value="sheet-file">{t("excel.output.sheetFile")}</option>
                <option value="sheet">{t("excel.output.originalSheet")}</option>
              </UtilitySelect>
            </UtilityField>
          </div>
        </Card>
      </div>

      <UtilityField className="mt-3"><span>{t("excel.output.fileName")}</span><span className="flex h-10 items-center gap-2 rounded-xl border border-input bg-background px-3 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/20"><FileSpreadsheet className="shrink-0 text-green-700 dark:text-green-300" size={17} /><input className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none max-[620px]:text-base" id="output-file-name" value={outputName} onChange={(event) => setOutputName(event.target.value)} /></span></UtilityField>
    </UtilitySectionCard>
  );
}
