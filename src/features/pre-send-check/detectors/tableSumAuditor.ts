import { bi, createFinding } from "./koreanTextUtils.ts";
import { ruleTogglesFor } from "./koreanTextUtils.ts";
import type { PreflightDocument, PreflightFinding, PreflightOptions, PreflightSegment } from "../types.ts";

const TOTAL_LABEL_RE = /^(?:합계|총계|계|소계|합\s*계|총\s*계|Total|Subtotal|Grand\s*Total)$/iu;
const SUBTOTAL_LABEL_RE = /^(?:소계|Subtotal)$/iu;
const RATIO_RE = /%|율|비중|평균|증감|rate|ratio|avg/iu;
const AMOUNT_RE = /^(-?\d{1,3}(?:,\d{3})*(?:\.\d+)?|-?\d+(?:\.\d+)?)\s*(원|천원|백만원|억원|명|건|개|USD|KRW|\$)?$/iu;

interface NumericCell {
  value: number;
  unit: string;
  decimals: number;
  raw: string;
  segment: PreflightSegment;
}

interface TableGrid {
  tableNumber: number;
  cells: Map<string, PreflightSegment>;
  mergedRows: Set<number>;
  mergedCols: Set<number>;
  rows: Set<number>;
  cols: Set<number>;
  rowLabels: Map<number, string>;
  colLabels: Map<number, string>;
}

function parseNumeric(text: string, segment: PreflightSegment): NumericCell | undefined {
  const trimmed = text.trim().replace(/^[₩$]\s*/u, "");
  const match = AMOUNT_RE.exec(trimmed);
  if (!match) return undefined;
  const numberText = match[1];
  const decimals = numberText.includes(".") ? numberText.split(".")[1].length : 0;
  return {
    value: Number(numberText.replaceAll(",", "")),
    unit: (match[2] ?? "").toLowerCase(),
    decimals,
    raw: text.trim(),
    segment,
  };
}

function toleranceFor(cells: NumericCell[]): number {
  const decimals = Math.max(0, ...cells.map(cell => cell.decimals));
  return 10 ** -decimals + 1e-9;
}

function uniformUnit(cells: NumericCell[]): boolean {
  return new Set(cells.map(cell => cell.unit)).size <= 1;
}

function buildGrids(document: PreflightDocument): TableGrid[] {
  const byTable = new Map<number, PreflightSegment[]>();
  for (const segment of document.segments) {
    if (!segment.table) continue;
    const list = byTable.get(segment.table.tableNumber) ?? [];
    list.push(segment);
    byTable.set(segment.table.tableNumber, list);
  }
  const grids: TableGrid[] = [];
  for (const [tableNumber, segments] of byTable) {
    const grid: TableGrid = {
      tableNumber,
      cells: new Map(),
      mergedRows: new Set(),
      mergedCols: new Set(),
      rows: new Set(),
      cols: new Set(),
      rowLabels: new Map(),
      colLabels: new Map(),
    };
    for (const segment of segments) {
      const { row, col, rowSpan, colSpan } = segment.table!;
      grid.rows.add(row);
      grid.cols.add(col);
      grid.cells.set(`${row}:${col}`, segment);
      if (rowSpan > 1 || colSpan > 1) {
        grid.mergedRows.add(row);
        grid.mergedCols.add(col);
        for (let r = 0; r < rowSpan; r++) {
          for (let c = 0; c < colSpan; c++) {
            grid.rows.add(row + r);
            grid.cols.add(col + c);
            grid.mergedRows.add(row + r);
            grid.mergedCols.add(col + c);
          }
        }
      }
    }
    const sortedRows = [...grid.rows].sort((a, b) => a - b);
    const sortedCols = [...grid.cols].sort((a, b) => a - b);
    for (const row of sortedRows) {
      grid.rowLabels.set(row, sortedCols.map(col => grid.cells.get(`${row}:${col}`)?.text.trim() ?? "").join(" "));
    }
    for (const col of sortedCols) {
      grid.colLabels.set(col, sortedRows.map(row => grid.cells.get(`${row}:${col}`)?.text.trim() ?? "").join(" "));
    }
    grids.push(grid);
  }
  return grids;
}

export function auditTableSums(document: PreflightDocument, options: PreflightOptions): PreflightFinding[] {
  const findings: PreflightFinding[] = [];
  if (ruleTogglesFor(options).isDisabled("checkTableSum")) return findings;
  let seq = 0;
  const language = options.language;
  const reported = new Set<string>();

  for (const grid of buildGrids(document)) {
    const rows = [...grid.rows].sort((a, b) => a - b);
    const cols = [...grid.cols].sort((a, b) => a - b);
    const numericAt = (row: number, col: number) => {
      const segment = grid.cells.get(`${row}:${col}`);
      if (!segment || grid.mergedRows.has(row) || grid.mergedCols.has(col)) return undefined;
      if (RATIO_RE.test(grid.rowLabels.get(row) ?? "") || RATIO_RE.test(grid.colLabels.get(col) ?? "")) return undefined;
      return parseNumeric(segment.text, segment);
    };
    const rowIsSubtotal = (row: number) =>
      cols.some(col => SUBTOTAL_LABEL_RE.test(grid.cells.get(`${row}:${col}`)?.text.trim() ?? ""));
    const rowIsTotal = (row: number) =>
      cols.some(col => TOTAL_LABEL_RE.test(grid.cells.get(`${row}:${col}`)?.text.trim() ?? ""));

    for (const row of rows) {
      if (!rowIsTotal(row) || grid.mergedRows.has(row) || RATIO_RE.test(grid.rowLabels.get(row) ?? "")) continue;
      const previousTotal = Math.max(-Infinity, ...rows.filter(other => other < row && rowIsTotal(other)));
      for (const col of cols) {
        const declared = numericAt(row, col);
        if (!declared) continue;
        const addends = rows.filter(other => other > previousTotal && other < row)
          .map(other => numericAt(other, col)).filter((item): item is NumericCell => Boolean(item));
        if (addends.length < 2 || !uniformUnit(addends) || addends[0].unit !== declared.unit) continue;
        const sum = addends.reduce((total, item) => total + item.value, 0);
        const tolerance = toleranceFor([...addends, declared]);
        let expected = sum;
        const subtotalRows = rows.filter(other => other !== row && rowIsSubtotal(other));
        const subtotals = subtotalRows.map(other => numericAt(other, col)).filter((item): item is NumericCell => Boolean(item));
        if (subtotals.length >= 1) {
          const subtotalSum = subtotals.reduce((total, item) => total + item.value, 0);
          const regularRows = rows.filter(other => other !== row && !rowIsSubtotal(other) && !rowIsTotal(other));
          const regularSum = regularRows.map(other => numericAt(other, col))
            .filter((item): item is NumericCell => Boolean(item))
            .reduce((total, item) => total + item.value, 0);
          if (Math.abs(subtotalSum - declared.value) <= tolerance || Math.abs(regularSum - declared.value) <= tolerance) continue;
          expected = subtotalSum;
        }
        if (Math.abs(expected - declared.value) <= tolerance) continue;
        const diff = declared.value - expected;
        const key = `U7|${grid.tableNumber}|${row}:${col}`;
        if (reported.has(key)) continue;
        reported.add(key);
        findings.push(createFinding({
          ruleId: "U7",
          category: "predecessor",
          severity: "warning",
          title: bi("표 합계 불일치", "Table total does not match"),
          message: bi(
            `표 ${grid.tableNumber}의 합계 ${declared.raw}은(는) 계산값 ${expected}와 다릅니다 (차이 ${diff > 0 ? "+" : ""}${diff})`,
            `Table ${grid.tableNumber} total ${declared.raw} differs from calculated ${expected} (difference ${diff > 0 ? "+" : ""}${diff})`,
          ),
          recommendation: bi("표의 합계·소계를 확인하세요", "Check the table totals and subtotals"),
          location: declared.segment.location,
          zone: declared.segment.zone,
          matchedValue: declared.raw,
        }, seq++));
      }
    }

    for (const col of cols) {
      const isTotalCol = rows.some(row => TOTAL_LABEL_RE.test(grid.cells.get(`${row}:${col}`)?.text.trim() ?? ""));
      if (!isTotalCol || grid.mergedCols.has(col) || RATIO_RE.test(grid.colLabels.get(col) ?? "")) continue;
      for (const row of rows) {
        const declared = numericAt(row, col);
        if (!declared) continue;
        const addends = cols.filter(other => other !== col && !rows.some(r =>
          TOTAL_LABEL_RE.test(grid.cells.get(`${r}:${other}`)?.text.trim() ?? ""),
        )).map(other => numericAt(row, other)).filter((item): item is NumericCell => Boolean(item));
        if (addends.length < 2 || !uniformUnit(addends) || addends[0].unit !== declared.unit) continue;
        const sum = addends.reduce((total, item) => total + item.value, 0);
        if (Math.abs(sum - declared.value) <= toleranceFor([...addends, declared])) continue;
        const key = `U7|${grid.tableNumber}|col:${row}:${col}`;
        if (reported.has(key)) continue;
        reported.add(key);
        findings.push(createFinding({
          ruleId: "U7",
          category: "predecessor",
          severity: "warning",
          title: bi("표 합계 불일치", "Table total does not match"),
          message: bi(
            `표 ${grid.tableNumber}의 합계 ${declared.raw}은(는) 계산값 ${sum}와 다릅니다`,
            `Table ${grid.tableNumber} total ${declared.raw} differs from calculated ${sum}`,
          ),
          recommendation: bi("표의 합계를 확인하세요", "Check the table totals"),
          location: declared.segment.location,
          zone: declared.segment.zone,
          matchedValue: declared.raw,
        }, seq++));
      }
    }
  }

  return findings;
}
