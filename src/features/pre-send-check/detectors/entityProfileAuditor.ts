import {
  type FindingInput,
  bi,
  buildContextSnippet,
  containsOldValue,
  createFinding,
  isPlausiblePersonName,
  makePatchSuggestion,
  ruleTogglesFor,
} from "./koreanTextUtils.ts";
import { extractDateMentions } from "./dateAuditor.ts";
import type {
  ExtractedInventory,
  PreflightDocument,
  PreflightFinding,
  PreflightOptions,
  PreflightSegment,
} from "../types.ts";

export const RESPONSIBLE_LABEL_RE = /(?:담당자|담당(?!\s*(?:부서|기관|(?:팀|과|실|국|처|본부|센터)(?!장)))|작성자|기안자|보고자|문의|Prepared\s*by|Contact|Author)\s*[:：]?\s*/giu;
export const CONTACT_LABEL_RE = /(?:연락처|전화|내선|Tel|Phone|Email|E-mail|문의)\s*[:：]?\s*/giu;
export const DEPARTMENT_LABEL_RE = /(?:발신자|발신|보낸이|From|담당부서|소속)\s*[:：]?\s*/giu;
const DOC_NUMBER_PREFIX_RE = /[가-힣A-Za-z]{1,12}-\d{4}-\d{2,8}/u;
const EMAIL_RE = /(?<![A-Za-z0-9._%+-])([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})(?![A-Za-z0-9-])/gu;
const PHONE_RE = /(?<!\d)((?:\+?\d{1,3}[-. ]?)?(?:0\d{1,2}|01[016789])[-. ]?\d{3,4}[-. ]?\d{4}|(?<!\d)\d{3,4})(?!\d)/gu;
const DEPARTMENT_RE = /([가-힣A-Za-z&. ]{1,24}?(?:팀|부|과|본부|실|센터|Group|Team|Dept(?:artment)?|Division))/giu;
const KOREAN_NAME_RE = /[가-힣]{2,4}(?=\s|$|[·/,;:)\]}]|(?:님|씨|선생|교수|과장|팀장|부장|차장|대리|사원|주임|이사|본부장|부사장|사장|회장|책임|수석|전무|상무|대표|실장|센터장|파트장))/gu;
const ENGLISH_NAME_RE = /(?<![A-Za-z])([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2})(?![A-Za-z])/gu;

function increment(map: Map<string, number>, key: string): void {
  const normalized = key.trim();
  if (!normalized) return;
  map.set(normalized, (map.get(normalized) ?? 0) + 1);
}

export function collectNames(text: string): Array<{ value: string; start: number; end: number }> {
  const names: Array<{ value: string; start: number; end: number }> = [];
  KOREAN_NAME_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = KOREAN_NAME_RE.exec(text)) !== null) {
    if (isPlausiblePersonName(match[0])) names.push({ value: match[0], start: match.index, end: match.index + match[0].length });
  }
  ENGLISH_NAME_RE.lastIndex = 0;
  while ((match = ENGLISH_NAME_RE.exec(text)) !== null) {
    if (!/^(?:Prepared|Contact|Author|Date|From|To|Cc|Tel|Phone|Email|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December)$/iu.test(match[1])) {
      names.push({ value: match[1], start: match.index, end: match.index + match[1].length });
    }
  }
  return names.sort((a, b) => a.start - b.start);
}

export function collectDepartments(text: string): Array<{ value: string; start: number; end: number }> {
  const results: Array<{ value: string; start: number; end: number }> = [];
  DEPARTMENT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = DEPARTMENT_RE.exec(text)) !== null) {
    const value = match[1].trim();
    if (value.length >= 2) results.push({ value, start: match.index + match[0].indexOf(value), end: match.index + match[0].indexOf(value) + value.length });
  }
  return results;
}

function clauses(segment: PreflightSegment): Array<{ text: string; offset: number }> {
  const parts = segment.text.split(/(?<=[;；|\n])/u);
  let offset = 0;
  return parts.map(part => {
    const entry = { text: part, offset };
    offset += part.length;
    return entry;
  });
}

export interface SlotOccurrence {
  segment: PreflightSegment;
  start: number;
  end: number;
  value: string;
  label: string;
}

export function labeledSlots(segment: PreflightSegment, labelRe: RegExp): SlotOccurrence[] {
  const slots: SlotOccurrence[] = [];
  labelRe.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = labelRe.exec(segment.text)) !== null) {
    const rest = segment.text.slice(match.index + match[0].length);
    const stop = rest.search(/[;；|\n]|(?=(?:수신|참조|경유|귀하|To|Cc|담당자|담당\s*부서|담당|부서|소속|작성자|연락처|전화|내선|Tel|Phone|Email)\s*[:：])/u);
    const value = (stop < 0 ? rest : rest.slice(0, stop)).trim().replace(/[,.]+$/u, "");
    if (!value) continue;
    const start = match.index + match[0].length;
    slots.push({ segment, start, end: start + value.length, value, label: match[0].trim() });
  }
  return slots;
}

function normalizeDigits(value: string): string {
  return value.replace(/\D/gu, "");
}

export function extractInventory(document: PreflightDocument): ExtractedInventory {
  const names = new Map<string, number>();
  const departments = new Map<string, number>();
  const contacts = new Map<string, { value: string; kind: "email" | "phone"; count: number }>();
  const dates = new Map<string, { value: string; iso?: string; count: number }>();
  const years = new Map<string, number>();
  const referenceDate = "2026-01-01";

  for (const segment of document.segments) {
    if (segment.zone === "preview-cache" || segment.zone === "field-instruction") continue;
    for (const slot of labeledSlots(segment, RESPONSIBLE_LABEL_RE)) {
      for (const name of collectNames(slot.value)) increment(names, name.value);
    }
    if (segment.table?.isApprovalBoxCandidate) {
      for (const name of collectNames(segment.text)) increment(names, name.value);
    }
    if (segment.zone === "header" || segment.zone === "footer" || segment.zone === "body") {
      for (const dept of collectDepartments(segment.text)) increment(departments, dept.value);
    }
    EMAIL_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = EMAIL_RE.exec(segment.text)) !== null) {
      const key = `email:${match[1]}`;
      const existing = contacts.get(key);
      if (existing) existing.count += 1;
      else contacts.set(key, { value: match[1], kind: "email", count: 1 });
    }
    PHONE_RE.lastIndex = 0;
    while ((match = PHONE_RE.exec(segment.text)) !== null) {
      const phone = match[1];
      if (normalizeDigits(phone).length < 8) continue;
      const key = `phone:${phone}`;
      const existing = contacts.get(key);
      if (existing) existing.count += 1;
      else contacts.set(key, { value: phone, kind: "phone", count: 1 });
    }
    for (const mention of extractDateMentions(segment.text, referenceDate)) {
      const value = mention.raw.trim();
      const existing = dates.get(value);
      if (existing) existing.count += 1;
      else dates.set(value, { value, iso: mention.iso, count: 1 });
    }
    for (const yearMatch of segment.text.matchAll(/\b(19\d{2}|20\d{2}|21\d{2}|22\d{2})\b/gu)) {
      increment(years, yearMatch[1]);
    }
  }
  for (const value of [document.metadata.creator, document.metadata.lastModifiedBy]) {
    if (value && isPlausiblePersonName(value)) increment(names, value);
  }

  const byCount = <T extends { count: number }>(items: Iterable<T>) => [...items].sort((a, b) => b.count - a.count);
  return {
    names: byCount([...names].map(([value, count]) => ({ value, count }))),
    departments: byCount([...departments].map(([value, count]) => ({ value, count }))),
    contacts: byCount(contacts.values()),
    dates: byCount(dates.values()),
    years: byCount([...years].map(([year, count]) => ({ year: Number(year), count }))),
  };
}

export function auditEntityProfile(
  document: PreflightDocument,
  options: PreflightOptions,
  hasPredecessor = false,
): PreflightFinding[] {
  const findings: PreflightFinding[] = [];
  let seq = 0;
  const toggles = ruleTogglesFor(options);
  const profile = options.profile;
  const oldValues = options.oldValues ?? [];
  const profileNames = [profile?.name, profile?.englishName].filter((value): value is string => Boolean(value?.trim()));
  const metadataNames = [document.metadata.creator, document.metadata.lastModifiedBy].filter((value): value is string => Boolean(value?.trim()));
  const profilePhones = [profile?.phone, profile?.extension].filter((value): value is string => Boolean(value)).map(normalizeDigits);
  const profileEmail = profile?.email?.trim().toLowerCase();

  const push = (input: FindingInput) => findings.push(createFinding(input, seq++));

  const oldValueSeen = new Set<string>();
  if (!toggles.isDisabled("checkProfile") || oldValues.length) {
    for (const segment of document.segments) {
      if (segment.zone === "preview-cache" || segment.zone === "field-instruction") continue;
      const old = containsOldValue(segment.text, oldValues);
      if (!old) continue;
      const index = segment.text.indexOf(old);
      const start = index >= 0 ? index : 0;
      const end = index >= 0 ? index + old.length : Math.min(segment.text.length, old.length);
      const carryOverKey = `OLD|${old}|${segment.zone}`;
      if (oldValueSeen.has(carryOverKey)) continue;
      oldValueSeen.add(carryOverKey);
      const replacement = options.replacements?.[old];
      push({
        ruleId: "P1",
        category: "profile",
        severity: "critical",
        title: bi("사용자 지정 옛 값 남음", "Configured old value remains"),
        message: bi(`찾을 옛 값 "${old}"이(가) 문서에 남아 있습니다`, `Configured old value "${old}" remains in the document`),
        recommendation: bi(`"${old}"을(를) 새 값으로 바꾸세요`, `Replace "${old}" with the updated value`),
        location: segment.location, zone: segment.zone, matchedValue: old,
        snippet: index >= 0 ? buildContextSnippet(segment.text, start, end) : undefined,
        carryOverKey,
        patch: replacement !== undefined
          ? makePatchSuggestion(segment, start, end, replacement, "FX1", true)
          : undefined,
      });
    }
  }

  if (toggles.isDisabled("checkProfile")) return findings;

  const responsibleSlots: SlotOccurrence[] = [];
  const contactSlots: SlotOccurrence[] = [];
  for (const segment of document.segments) {
    if (segment.zone === "preview-cache" || segment.zone === "field-instruction") continue;
    responsibleSlots.push(...labeledSlots(segment, RESPONSIBLE_LABEL_RE));
    contactSlots.push(...labeledSlots(segment, CONTACT_LABEL_RE));
  }

  const namedResponsible = new Set<string>();
  if (profileNames.length > 0) for (const slot of responsibleSlots) {
    for (const name of collectNames(slot.value)) {
      if (name.value === profile?.name || name.value === profile?.englishName) continue;
      if (oldValues.some(old => old.trim() === name.value)) continue;
      namedResponsible.add(name.value);
      const isOldPerson = metadataNames.includes(name.value) || oldValues.some(old => containsOldValue(name.value, [old]));
      const start = slot.start + name.start;
      push({
        ruleId: "P1",
        category: "profile",
        severity: isOldPerson ? "critical" : "warning",
        title: bi("담당자 이름 불일치", "Responsible name differs from profile"),
        message: bi(`담당자 자리의 "${name.value}"이(가) 내 프로필 이름과 다릅니다`,
          `Responsible slot shows "${name.value}", which differs from your profile name`),
        recommendation: bi("담당자 이름을 확인하세요", "Check the responsible name"),
        location: slot.segment.location, zone: slot.segment.zone, matchedValue: name.value,
        snippet: buildContextSnippet(slot.segment.text, start, start + name.value.length),
        carryOverKey: `P1|${name.value}|${slot.segment.zone}`,
      });
    }
  }

  if (profileNames.length && responsibleSlots.length && !profileNames.some(name =>
    document.segments.some(segment => segment.text.includes(name)))) {
    push({
      ruleId: "P2",
      category: "profile",
      severity: "warning",
      title: bi("담당자 자리에 내 이름 없음", "Profile name absent from responsible slots"),
      message: bi("담당자 자리가 있지만 문서 어디에도 내 이름이 없습니다",
        "A responsible slot exists, but your name does not appear anywhere in the document"),
      recommendation: bi("내 이름을 넣어야 하는지 확인하세요", "Check whether your name should be added"),
      location: responsibleSlots[0].segment.location,
      zone: responsibleSlots[0].segment.zone,
      matchedValue: profileNames[0],
    });
  }

  for (const slot of contactSlots) {
    const emails = [...slot.value.matchAll(EMAIL_RE)].map(match => match[1]);
    const phones = [...slot.value.matchAll(PHONE_RE)].map(match => match[1]).filter(phone => normalizeDigits(phone).length >= 8);
    const mismatched = [
      ...emails.filter(email => !profileEmail || email.toLowerCase() !== profileEmail),
      ...phones.filter(phone => !profilePhones.some(expected => expected && normalizeDigits(phone).includes(expected))),
    ];
    if (!profile?.email && !profilePhones.length) continue;
    for (const value of new Set(mismatched)) {
      push({
        ruleId: "P3",
        category: "profile",
        severity: "warning",
        title: bi("연락처 불일치", "Contact differs from profile"),
        message: bi(`연락처 "${value}"이(가) 내 프로필 정보와 다릅니다`,
          `Contact "${value}" differs from your profile`),
        recommendation: bi("연락처를 확인하세요", "Check the contact information"),
        location: slot.segment.location, zone: slot.segment.zone, matchedValue: value,
        snippet: buildContextSnippet(slot.segment.text, slot.start, slot.end),
      });
    }
  }

  if (profile?.department) {
    const seen = new Set<string>();
    for (const segment of document.segments) {
      if (segment.zone === "preview-cache" || segment.zone === "field-instruction") continue;
      const isPosition = segment.zone === "header" || segment.zone === "footer" || DOC_NUMBER_PREFIX_RE.test(segment.text);
      if (!isPosition) continue;
      for (const clause of clauses(segment)) {
        const hasLabel = DEPARTMENT_LABEL_RE.test(clause.text) || DOC_NUMBER_PREFIX_RE.test(clause.text) || segment.zone === "header" || segment.zone === "footer";
        if (!hasLabel) continue;
        for (const dept of collectDepartments(clause.text)) {
          if (dept.value === profile.department || seen.has(dept.value)) continue;
          seen.add(dept.value);
          push({
            ruleId: "P4",
            category: "profile",
            severity: "warning",
            title: bi("부서명 불일치", "Department differs from profile"),
            message: bi(`머리말·발신 자리의 "${dept.value}"이(가) 내 부서(${profile.department})와 다릅니다`,
              `Header or sender slot shows "${dept.value}" instead of your department (${profile.department})`),
            recommendation: bi("부서명을 확인하세요", "Check the department name"),
            location: segment.location, zone: segment.zone, matchedValue: dept.value,
          });
        }
      }
    }
  }

  for (const segment of document.segments) {
    if (!segment.table?.isApprovalBoxCandidate) continue;
    const old = containsOldValue(segment.text, oldValues);
    if (old) {
      const start = segment.text.indexOf(old);
      push({
        ruleId: "P5",
        category: "profile",
        severity: "critical",
        title: bi("결재란에 옛 값", "Approval box contains an old value"),
        message: bi(`결재란에 옛 값 "${old}"이(가) 있습니다`,
          `Approval box contains configured old value "${old}"`),
        recommendation: bi("결재란 이름을 확인하세요", "Check the approval box name"),
        location: segment.location, zone: segment.zone, matchedValue: old,
        snippet: buildContextSnippet(segment.text, Math.max(0, start), Math.max(0, start) + old.length),
      });
    } else if (!hasPredecessor) {
      const names = collectNames(segment.text);
      for (const name of names) {
        if (profileNames.includes(name.value)) continue;
        push({
          ruleId: "P5",
          category: "profile",
          severity: "info",
          title: bi("결재란 이름", "Name in approval box"),
          message: bi(`결재란에 "${name.value}"이(가) 적혀 있습니다`, `Approval box shows "${name.value}"`),
          recommendation: bi("원본이 없으므로 결재란 이름을 확인하세요", "Confirm the approval box name without an original"),
          location: segment.location, zone: segment.zone, matchedValue: name.value,
        });
      }
    }
  }

  return findings;
}
