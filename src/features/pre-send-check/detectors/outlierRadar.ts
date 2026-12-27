import {
  type FindingInput,
  bi,
  buildContextSnippet,
  createFinding,
  ruleTogglesFor,
  sentenceAround,
} from "./koreanTextUtils.ts";
import {
  CONTACT_LABEL_RE,
  DEPARTMENT_LABEL_RE,
  RESPONSIBLE_LABEL_RE,
  collectDepartments,
  collectNames,
  labeledSlots,
} from "./entityProfileAuditor.ts";
import type { PreflightDocument, PreflightFinding, PreflightOptions, PreflightSegment } from "../types.ts";

const YEAR_RE = /(?<!\d)(19\d{2}|20\d{2}|21\d{2}|22\d{2})(?!\d)/gu;
const CITATION_RE = /인용|출처|참고|예시|예:|실적|연혁|역대|지난\s*해|전년\s*대비/iu;
const DOMAIN_RE = /@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/gu;
const TITLE_RE = /([가-힣]{2,4})\s+(과장|팀장|부장|차장|대리|사원|주임|이사|본부장|실장|센터장|파트장|수석|책임)/gu;
const DOC_NUMBER_PREFIX_RE = /[가-힣A-Za-z]{1,12}-\d{4}-\d{2,8}/u;

interface YearHit {
  segment: PreflightSegment;
  start: number;
  end: number;
  year: number;
  citation: boolean;
  series: boolean;
}

function markTimeSeries(hits: YearHit[]): void {
  const groups = new Map<string, YearHit[]>();
  for (const hit of hits) {
    const table = hit.segment.table;
    if (!table) continue;
    for (const axis of ["row", "col"] as const) {
      const key = `${table.tableNumber}:${axis}:${axis === "row" ? table.row : table.col}`;
      const list = groups.get(key) ?? [];
      list.push(hit);
      groups.set(key, list);
    }
  }
  for (const list of groups.values()) {
    const sorted = [...list].sort((a, b) => {
      const ax = a.segment.table!;
      const bx = b.segment.table!;
      return (ax.col - bx.col) || (ax.row - bx.row) || a.start - b.start;
    });
    let run: YearHit[] = [];
    const flush = () => {
      if (run.length >= 3) {
        const years = run.map(item => item.year);
        const consecutive = years.every((year, index) => index === 0 || year === years[index - 1] + 1);
        if (consecutive) for (const item of run) item.series = true;
      }
      run = [];
    };
    for (const item of sorted) {
      if (run.length && item.year !== run[run.length - 1].year + 1) flush();
      run.push(item);
    }
    flush();
  }
}

export function auditOutliers(document: PreflightDocument, options: PreflightOptions): PreflightFinding[] {
  const findings: PreflightFinding[] = [];
  let seq = 0;
  const language = options.language;
  const toggles = ruleTogglesFor(options);
  if (toggles.isDisabled("checkOutliers")) return findings;
  const push = (input: FindingInput) => findings.push(createFinding(input, seq++));

  const hits: YearHit[] = [];
  for (const segment of document.segments) {
    if (segment.zone === "preview-cache" || segment.zone === "field-instruction") continue;
    YEAR_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = YEAR_RE.exec(segment.text)) !== null) {
      const sentence = sentenceAround(segment.text, match.index).text;
      hits.push({
        segment,
        start: match.index,
        end: match.index + match[0].length,
        year: Number(match[1]),
        citation: CITATION_RE.test(sentence),
        series: false,
      });
    }
  }
  markTimeSeries(hits);
  const counted = hits.filter(hit => !hit.citation && !hit.series);
  const counts = new Map<number, number>();
  for (const hit of counted) counts.set(hit.year, (counts.get(hit.year) ?? 0) + 1);
  const sortedYears = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  if (sortedYears.length) {
    const [topYear, topCount] = sortedYears[0];
    const total = counted.length;
    const others = sortedYears.slice(1);
    if (total >= 5 && topCount / total >= 0.75 && others.length > 0 &&
      others.every(([, count]) => count <= 2 && count / total <= 0.2)) {
      const evidence = sortedYears.slice(0, 5)
        .map(([year, count]) => language === "en" ? `${year}: ${count}` : `${year}년 ${count}회`)
        .join(language === "en" ? " · " : " · ");
      push({
        ruleId: "O1",
        category: "outlier",
        severity: "warning",
        title: bi("한 해 연도가 압도적으로 많음", "Single year dominates mentions"),
        message: bi(`연도 언급 ${total}회 중 ${topYear}년 ${topCount}회 — ${evidence}`,
          `${topCount} of ${total} year mentions are ${topYear} — ${evidence}`),
        recommendation: bi("옛 연도가 남아 있는지 확인하세요", "Check for leftover old-year mentions"),
        location: hits.find(hit => hit.year === topYear && !hit.citation && !hit.series)?.segment.location ?? bi("문서 전체", "Whole document"),
        matchedValue: others.map(([year]) => String(year)).join(", "),
        occurrenceCount: total,
        meta: { topYear, topCount, otherCount: total - topCount, otherYears: others.map(([year]) => String(year)).join(",") },
      });
    }
  }

  const ownDepartments = new Set<string>();
  for (const segment of document.segments) {
    if (segment.zone === "preview-cache" || segment.zone === "field-instruction") continue;
    const isPosition = segment.zone === "header" || segment.zone === "footer" || DOC_NUMBER_PREFIX_RE.test(segment.text);
    if (!isPosition) continue;
    for (const slot of labeledSlots(segment, DEPARTMENT_LABEL_RE)) {
      for (const dept of collectDepartments(slot.value)) ownDepartments.add(dept.value);
    }
    if (!DOC_NUMBER_PREFIX_RE.test(segment.text)) continue;
    const prefix = DOC_NUMBER_PREFIX_RE.exec(segment.text)?.[0] ?? "";
    const before = segment.text.slice(0, segment.text.indexOf(prefix));
    for (const dept of collectDepartments(before)) ownDepartments.add(dept.value);
  }
  if (ownDepartments.size >= 2) {
    push({
      ruleId: "O2",
      category: "outlier",
      severity: "warning",
      title: bi("자기 부서 자리에 여러 부서명", "Multiple departments in own-department slots"),
      message: bi(`머리말·발신 자리에 ${[...ownDepartments].join(", ")} 부서명이 섞여 있습니다`,
        `Own-department slots mix ${[...ownDepartments].join(", ")}`),
      recommendation: bi("옛 부서명이 남았는지 확인하세요", "Check for a leftover department name"),
      location: bi("머리말·발신 자리", "Header and sender slots"),
      matchedValue: [...ownDepartments].join(", "),
    });
  }

  const responsibleNames = new Set<string>();
  for (const segment of document.segments) {
    if (segment.zone === "preview-cache" || segment.zone === "field-instruction") continue;
    for (const slot of labeledSlots(segment, RESPONSIBLE_LABEL_RE)) {
      for (const name of collectNames(slot.value)) responsibleNames.add(name.value);
    }
  }
  if (responsibleNames.size >= 2) {
    push({
      ruleId: "O3",
      category: "outlier",
      severity: "warning",
      title: bi("담당자 자리에 여러 이름", "Multiple names in responsible slots"),
      message: bi(`담당자 자리에 ${[...responsibleNames].join(", ")} 이름이 섞여 있습니다`,
        `Responsible slots mix ${[...responsibleNames].join(", ")}`),
      recommendation: bi("옛 담당자 이름이 남았는지 확인하세요", "Check for a leftover responsible name"),
      location: bi("담당자 자리", "Responsible slots"),
      matchedValue: [...responsibleNames].join(", "),
    });
  }

  const titlesByName = new Map<string, Set<string>>();
  for (const segment of document.segments) {
    if (segment.zone === "preview-cache" || segment.zone === "field-instruction") continue;
    TITLE_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = TITLE_RE.exec(segment.text)) !== null) {
      if (!collectNames(match[1]).length) continue;
      const set = titlesByName.get(match[1]) ?? new Set<string>();
      set.add(match[2]);
      titlesByName.set(match[1], set);
    }
  }
  for (const [name, titles] of titlesByName) {
    if (titles.size < 2) continue;
    push({
      ruleId: "O4",
      category: "outlier",
      severity: "warning",
      title: bi("같은 사람의 직급 불일치", "Conflicting titles for one person"),
      message: bi(`${name}에게 ${[...titles].join("·")} 직급이 함께 적혀 있습니다`,
        `${name} appears with multiple titles: ${[...titles].join(" / ")}`),
      recommendation: bi("현재 직급을 확인하세요", "Check the current title"),
      location: bi("문서 전체", "Whole document"),
      matchedValue: name,
    });
  }

  const domainCounts = new Map<string, number>();
  for (const segment of document.segments) {
    for (const slot of labeledSlots(segment, CONTACT_LABEL_RE)) {
      DOMAIN_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = DOMAIN_RE.exec(slot.value)) !== null) {
        const domain = match[1].toLowerCase();
        domainCounts.set(domain, (domainCounts.get(domain) ?? 0) + 1);
      }
    }
  }
  const totalDomains = [...domainCounts.values()].reduce((sum, count) => sum + count, 0);
  if (totalDomains >= 3 && domainCounts.size === 2) {
    const sorted = [...domainCounts.entries()].sort((a, b) => b[1] - a[1]);
    push({
      ruleId: "O5",
      category: "outlier",
      severity: "info",
      title: bi("이메일 도메인 소수", "Minor email domain differs"),
      message: bi(`연락처 도메인 ${totalDomains}회 중 ${sorted[1][0]} ${sorted[1][1]}회가 다릅니다`,
        `${sorted[1][1]} of ${totalDomains} contact domains use ${sorted[1][0]}`),
      recommendation: bi("도메인 오타나 옛 주소를 확인하세요", "Check for a typo or old domain"),
      location: bi("연락처 자리", "Contact slots"),
      matchedValue: sorted[1][0],
      snippet: undefined,
    });
  }

  return findings;
}
