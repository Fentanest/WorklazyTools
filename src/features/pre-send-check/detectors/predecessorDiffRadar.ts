import { type FindingInput, bi, createFinding, ruleTogglesFor } from "./koreanTextUtils.ts";
import { CONTACT_LABEL_RE, RESPONSIBLE_LABEL_RE, collectNames, labeledSlots } from "./entityProfileAuditor.ts";
import type {
  PreflightDocument,
  PreflightFinding,
  PredecessorComparisonSummary,
  PreflightOptions,
} from "../types.ts";

const DATE_SLOT_RE = /시행일|작성일|보고일|기준일/u;
const DOC_NUMBER_RE = /[가-힣A-Za-z]{1,12}-\d{4}-\d{2,8}/u;
const TOTAL_CELL_RE = /^(?:합계|총계|계|소계|Total|Subtotal|Grand\s*Total)$/iu;
const DATE_OR_NUMBER_OR_PHONE_RE = /\d{4}[.-]\d{1,2}[.-]\d{1,2}|[가-힣A-Za-z]{1,12}-\d{4}-\d{2,8}|0\d{1,2}[-. ]?\d{3,4}[-. ]?\d{4}/u;

function allText(document: PreflightDocument): string {
  return document.segments
    .filter(segment => segment.zone !== "preview-cache" && segment.zone !== "field-instruction")
    .map(segment => segment.text)
    .join("\n");
}

function zoneText(document: PreflightDocument, zones: readonly string[]): string {
  return document.segments
    .filter(segment => zones.includes(segment.zone))
    .map(segment => segment.text)
    .join("\n");
}

function tableCells(document: PreflightDocument): Map<string, Map<string, string>> {
  const tables = new Map<string, Map<string, string>>();
  for (const segment of document.segments) {
    if (!segment.table) continue;
    const key = String(segment.table.tableNumber);
    const cells = tables.get(key) ?? new Map<string, string>();
    cells.set(`${segment.table.row}:${segment.table.col}`, segment.text.trim());
    tables.set(key, cells);
  }
  return tables;
}

function slotValues(document: PreflightDocument, re: RegExp): Set<string> {
  const values = new Set<string>();
  for (const segment of document.segments) {
    if (segment.zone === "preview-cache" || segment.zone === "field-instruction") continue;
    for (const slot of labeledSlots(segment, re)) values.add(slot.value.trim());
    if (re === RESPONSIBLE_LABEL_RE && segment.table?.isApprovalBoxCandidate) values.add(segment.text.trim());
  }
  return values;
}

export function auditPredecessorDiff(
  current: PreflightDocument,
  predecessor: PreflightDocument,
  options: PreflightOptions,
): { findings: PreflightFinding[]; comparison: PredecessorComparisonSummary } {
  const findings: PreflightFinding[] = [];
  let seq = 0;
  const language = options.language;
  const push = (input: FindingInput) => findings.push(createFinding(input, seq++));
  const currentText = allText(current);
  const predecessorText = allText(predecessor);
  const identicalContent = currentText === predecessorText;
  const currentHeader = zoneText(current, ["header"]);
  const currentFooter = zoneText(current, ["footer"]);
  const previousHeader = zoneText(predecessor, ["header"]);
  const previousFooter = zoneText(predecessor, ["footer"]);
  const headerChanged = currentHeader !== previousHeader;
  const footerChanged = currentFooter !== previousFooter;
  const currentTables = tableCells(current);
  const previousTables = tableCells(predecessor);
  const tablesTotal = currentTables.size;
  let tablesChanged = 0;
  for (const [tableNumber, cells] of currentTables) {
    const old = previousTables.get(tableNumber);
    if (!old || old.size !== cells.size || [...cells].some(([key, value]) => old.get(key) !== value)) tablesChanged += 1;
  }
  const currentBody = current.segments.filter(segment => segment.zone === "body" || segment.zone === "table-cell").map(segment => segment.text.trim());
  const previousBodySet = new Set(predecessor.segments.filter(segment => segment.zone === "body" || segment.zone === "table-cell").map(segment => segment.text.trim()));
  const changedBody = currentBody.filter(text => !previousBodySet.has(text)).length;
  const bodyChangePercent = Math.min(100, Math.round(changedBody / Math.max(1, currentBody.length) * 100));
  const orderPossiblyReversed = Boolean(current.metadata.modifiedAt && predecessor.metadata.modifiedAt &&
    current.metadata.modifiedAt < predecessor.metadata.modifiedAt);

  const summaryText = language === "en"
    ? {
        ko: `본문 ${bodyChangePercent}% 변경 · 머리말 ${headerChanged ? "변경" : "변경 없음"} · 표 ${tablesTotal}개 중 ${tablesChanged}개 변경`,
        en: `Body ${bodyChangePercent}% changed · header ${headerChanged ? "changed" : "unchanged"} · ${tablesChanged} of ${tablesTotal} tables changed`,
      }
    : {
        ko: `본문 ${bodyChangePercent}% 변경 · 머리말 ${headerChanged ? "변경" : "변경 없음"} · 표 ${tablesTotal}개 중 ${tablesChanged}개 변경`,
        en: `Body ${bodyChangePercent}% changed · header ${headerChanged ? "changed" : "unchanged"} · ${tablesChanged} of ${tablesTotal} tables changed`,
      };

  const comparison: PredecessorComparisonSummary = {
    identicalContent,
    bodyChangePercent,
    headerChanged,
    footerChanged,
    tablesTotal,
    tablesChanged,
    orderPossiblyReversed,
    summaryText,
  };

  if (identicalContent) return { findings, comparison };

  if (ruleTogglesFor(options).isDisabled("checkPredecessor")) return { findings, comparison };

  const dateSlotTexts = (document: PreflightDocument) => document.segments
    .filter(segment => DATE_SLOT_RE.test(segment.text) || DOC_NUMBER_RE.test(segment.text))
    .map(segment => segment.text.trim());
  const sameDateSlot = dateSlotTexts(current).find(text => dateSlotTexts(predecessor).includes(text));
  if (sameDateSlot) {
    push({
      ruleId: "U1",
      category: "predecessor",
      severity: "warning",
      title: bi("날짜 자리·문서번호가 원본과 동일", "Date slot or document number unchanged"),
      message: bi(`원본과 같은 날짜 자리·문서번호가 남아 있습니다: ${sameDateSlot}`,
        `Date slot or document number remains identical to the original: ${sameDateSlot}`),
      recommendation: bi("갱신해야 할 날짜·번호인지 확인하세요", "Check whether the date or number needs updating"),
      location: bi("날짜 자리·문서번호", "Date slot and document number"),
      matchedValue: sameDateSlot,
    });
  }

  for (const [label, currentZone, previousZone] of [
    ["머리말", currentHeader, previousHeader],
    ["꼬리말", currentFooter, previousFooter],
  ] as const) {
    if (!currentZone || currentZone !== previousZone) continue;
    const hasDynamic = DATE_OR_NUMBER_OR_PHONE_RE.test(currentZone) || collectNames(currentZone).length > 0;
    if (!hasDynamic) continue;
    push({
      ruleId: "U2",
      category: "predecessor",
      severity: "warning",
      title: bi(`${label}이 원본과 동일`, `${label === "머리말" ? "Header" : "Footer"} unchanged from original`),
      message: bi(`${label}에 날짜·번호·이름·전화가 있는데 원본과 같습니다`,
        `${label === "머리말" ? "Header" : "Footer"} contains a date, number, name or phone and is unchanged`),
      recommendation: bi(`${label}의 바뀌어야 할 값을 확인하세요`, `Check values in the ${label === "머리말" ? "header" : "footer"}`),
      location: bi(label, label === "머리말" ? "Header" : "Footer"),
      matchedValue: currentZone.slice(0, 60),
    });
  }

  const responsibleSame = [...slotValues(current, RESPONSIBLE_LABEL_RE)]
    .filter(value => slotValues(predecessor, RESPONSIBLE_LABEL_RE).has(value));
  const contactSame = [...slotValues(current, CONTACT_LABEL_RE)]
    .filter(value => slotValues(predecessor, CONTACT_LABEL_RE).has(value));
  const unchangedPerson = responsibleSame[0] ?? contactSame[0];
  if (unchangedPerson) {
    push({
      ruleId: "U3",
      category: "predecessor",
      severity: "warning",
      title: bi("담당자·연락처·결재란이 원본과 동일", "Responsible, contact or approval box unchanged"),
      message: bi(`원본과 같은 자리가 남아 있습니다: ${unchangedPerson}`,
        `A field remains identical to the original: ${unchangedPerson}`),
      recommendation: bi("담당자·연락처·결재란을 확인하세요", "Check the responsible person, contact and approval box"),
      location: bi("담당자·연락처·결재란", "Responsible, contact and approval slots"),
      matchedValue: unchangedPerson,
    });
  }

  for (const [tableNumber, cells] of currentTables) {
    const old = previousTables.get(tableNumber);
    if (!old) continue;
    const totalRows = new Set([...cells]
      .filter(([, value]) => TOTAL_CELL_RE.test(value))
      .map(([key]) => key.split(":")[0]));
    const ordinaryChanged = [...cells].some(([key, value]) =>
      !totalRows.has(key.split(":")[0]) && old.get(key) !== value,
    );
    if (!ordinaryChanged) continue;
    const sameTotal = [...cells].some(([key, value]) =>
      totalRows.has(key.split(":")[0]) && !TOTAL_CELL_RE.test(value) &&
      /\d/u.test(value) && old.get(key) === value,
    );
    if (!sameTotal) continue;
    push({
      ruleId: "U4",
      category: "predecessor",
      severity: "warning",
      title: bi("표 데이터는 바뀌었는데 합계는 동일", "Table data changed but total is unchanged"),
      message: bi(`표 ${tableNumber}의 일반 셀이 바뀌었는데 합계 행은 원본과 같습니다`,
        `Table ${tableNumber} data cells changed while its total row is unchanged`),
      recommendation: bi("합계·소계를 다시 계산하세요", "Recalculate the table total"),
      location: bi(`표 ${tableNumber}`, `Table ${tableNumber}`),
      matchedValue: `table:${tableNumber}`,
    });
  }

  const approvalSha = (document: PreflightDocument) => new Set(document.media
    .filter(item => item.inApprovalBox && item.sha256)
    .map(item => item.sha256!));
  const sameSignature = [...approvalSha(current)].find(sha => approvalSha(predecessor).has(sha));
  if (sameSignature) {
    push({
      ruleId: "U5",
      category: "predecessor",
      severity: "warning",
      title: bi("결재란 그림이 원본과 동일", "Approval box image unchanged"),
      message: bi("결재란 안의 서명·도장 그림이 원본과 바이트가 같습니다",
        "An image in the approval box is byte-identical to the original"),
      recommendation: bi("결재란 그림을 갱신해야 하는지 확인하세요", "Check whether the approval image should be updated"),
      location: bi("결재란", "Approval box"),
      matchedValue: sameSignature.slice(0, 16),
    });
  }

  if (orderPossiblyReversed) {
    push({
      ruleId: "U6",
      category: "predecessor",
      severity: "info",
      title: bi("파일 순서 뒤바뀜 의심", "Possible reversed file order"),
      message: bi(`보낼 문서의 수정 시각(${current.metadata.modifiedAt})이 원본(${predecessor.metadata.modifiedAt})보다 이릅니다`,
        `Current file modified time (${current.metadata.modifiedAt}) is earlier than the original (${predecessor.metadata.modifiedAt})`),
      recommendation: bi("어느 파일이 최종본인지 확인하세요", "Confirm which file is the newer version"),
      location: bi("파일 속성", "File properties"),
      matchedValue: current.metadata.modifiedAt!,
    });
  }

  return { findings, comparison };
}
