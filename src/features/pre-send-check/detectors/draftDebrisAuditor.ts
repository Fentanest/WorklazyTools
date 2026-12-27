import {
  type FindingInput,
  bi,
  buildContextSnippet,
  createFinding,
  makePatchSuggestion,
  ruleTogglesFor,
  scanLongText,
} from "./koreanTextUtils.ts";
import type { PreflightDocument, PreflightFinding, PreflightOptions } from "../types.ts";

const KOREAN_DIGITS: Record<string, bigint> = {
  영: 0n, 일: 1n, 이: 2n, 삼: 3n, 사: 4n, 오: 5n, 육: 6n, 칠: 7n, 팔: 8n, 구: 9n,
};
const SMALL_UNITS: Record<string, bigint> = { 십: 10n, 백: 100n, 천: 1000n };
const LARGE_UNITS: Record<string, bigint> = { 만: 10_000n, 억: 100_000_000n, 조: 1_000_000_000_000n };

const X1_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /(?<![A-Za-z0-9])(?:TBD|TBA|TODO|XXX)(?![A-Za-z0-9])/gu, label: "TBD/TBA/TODO/XXX" },
  { re: /20XX|20○○|0000\.\s*00\.\s*00\.|YYYY-MM-DD/giu, label: "placeholder date" },
  { re: /확인\s*필요|확인\s*요망|추후\s*기재|작성\s*중|내용을\s*입력하세요/gu, label: "placeholder note" },
  { re: /Lorem\s+ipsum/giu, label: "Lorem ipsum" },
  { re: /\{\{[^{}]+\}\}|\[(?:날짜|작성자|이름|부서)\]/gu, label: "template variable" },
  { re: /(?<![,\d])00+(?:월|일|명|원|개)/gu, label: "zeroed value" },
];
const X3_RE = /(?:OOO|○○○|△△△|□□□)/gu;
const X4_RE = /홍길동|000-0000-0000/gu;
const X10_RE = /초안|(?<![A-Za-z])Draft(?![A-Za-z])/giu;
const ATTACHMENT_RE = /(?:붙임|별첨|별표)\s*(\d+)/gu;
const CAPTION_RE = /(표|그림|Table|Figure)\s*(\d+)/giu;
const NUMERIC_FIRST_PAIR_RE = /(?<![A-Za-z0-9])([₩$]?\s*금?\s*(\d{1,3}(?:,\d{3})+|\d+)\s*(?:원|KRW|USD)?)\s*\(\s*(금?\s*[일이삼사오육칠팔구영십백천만억조\s]+(?:원|정){0,2})\s*\)/gu;
const KOREAN_FIRST_PAIR_RE = /(?<![가-힣])([일이삼사오육칠팔구영십백천만억조]{2,}(?:원|정){0,2})\s*\(\s*([₩$]?\s*(\d{1,3}(?:,\d{3})+|\d+)\s*(?:원)?)\s*\)/gu;

export function parseKoreanAmount(raw: string): bigint | undefined {
  const body = raw.trim().replace(/^금/u, "").replace(/(?:원|정)+$/u, "").replace(/\s+/gu, "");
  if (!body) return undefined;
  let total = 0n;
  let section = 0n;
  let digit = 0n;
  let used = false;
  for (const char of body) {
    if (char in KOREAN_DIGITS) {
      digit = KOREAN_DIGITS[char];
      used = true;
    } else if (char in SMALL_UNITS) {
      section += (digit || 1n) * SMALL_UNITS[char];
      digit = 0n;
      used = true;
    } else if (char in LARGE_UNITS) {
      section += digit;
      total += section * LARGE_UNITS[char];
      section = 0n;
      digit = 0n;
      used = true;
    } else return undefined;
  }
  if (!used) return undefined;
  return total + section + digit;
}

function parseNumericAmount(raw: string): bigint | undefined {
  const cleaned = raw.replace(/[₩$,\s원]/gu, "").replace(/^금/u, "");
  if (!/^\d+(?:\.\d+)?$/u.test(cleaned)) return undefined;
  const [integer, fraction = ""] = cleaned.split(".");
  return BigInt(integer) * 10n ** BigInt(fraction.length) +
    (fraction ? BigInt(fraction) : 0n);
}

function scaledKoreanAmount(raw: string, scale: number): bigint | undefined {
  const amount = parseKoreanAmount(raw);
  return amount === undefined ? undefined : amount * 10n ** BigInt(scale);
}

export function auditDraftDebris(document: PreflightDocument, options: PreflightOptions): PreflightFinding[] {
  const findings: PreflightFinding[] = [];
  let seq = 0;
  const language = options.language;
  const toggles = ruleTogglesFor(options);
  const debrisEnabled = !toggles.isDisabled("checkDraftDebris");
  const push = (input: FindingInput) => findings.push(createFinding(input, seq++));
  const x3Hits: Array<{ segment: PreflightDocument["segments"][number]; start: number; end: number; value: string }> = [];
  const highlightSegments = new Set<string>();
  const captionGroups = new Map<string, number[]>();

  for (const segment of document.segments) {
    if (segment.zone === "preview-cache" || segment.zone === "field-instruction") continue;
    const text = segment.text;
    for (const run of segment.runs) {
      if (run.highlight) highlightSegments.add(segment.id);
    }
    scanLongText(text, (part, offset) => {
      for (const pattern of X1_PATTERNS) {
        pattern.re.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = pattern.re.exec(part)) !== null) {
          const start = offset + match.index;
          const end = start + match[0].length;
          push({
            ruleId: "X1",
            category: "draft",
            severity: "critical",
            title: bi("미완성 표기", "Unfinished placeholder"),
            message: bi(`미완성 표기 "${match[0]}"가 남아 있습니다`, `Unfinished placeholder "${match[0]}" remains`),
            recommendation: bi("실제 값으로 채우거나 표기를 지우세요", "Fill in the real value or remove the placeholder"),
            location: segment.location, zone: segment.zone, matchedValue: match[0],
            snippet: buildContextSnippet(text, start, end),
            patch: makePatchSuggestion(segment, start, end, "", "FX1", false),
            meta: { pattern: pattern.label },
          });
        }
      }
      X3_RE.lastIndex = 0;
      let m3: RegExpExecArray | null;
      while ((m3 = X3_RE.exec(part)) !== null) {
        x3Hits.push({ segment, start: offset + m3.index, end: offset + m3.index + m3[0].length, value: m3[0] });
      }
      if (debrisEnabled) {
        X4_RE.lastIndex = 0;
        let m4: RegExpExecArray | null;
        while ((m4 = X4_RE.exec(part)) !== null) {
          const start = offset + m4.index;
          push({
            ruleId: "X4",
            category: "draft",
            severity: "warning",
            title: bi("가상 인물·예시 번호", "Sample name or dummy number"),
            message: bi(`예시 표기 "${m4[0]}"가 남아 있습니다`, `Sample placeholder "${m4[0]}" remains`),
            recommendation: bi("실제 값으로 바꾸세요", "Replace with the real value"),
            location: segment.location, zone: segment.zone, matchedValue: m4[0],
            snippet: buildContextSnippet(text, start, start + m4[0].length),
          });
        }
        X10_RE.lastIndex = 0;
        let m10: RegExpExecArray | null;
        while ((m10 = X10_RE.exec(part)) !== null) {
          if (/^\(안\)$/u.test(m10[0])) continue;
          const start = offset + m10.index;
          push({
            ruleId: "X10",
            category: "draft",
            severity: "warning",
            title: bi("초안 표기", "Draft marking"),
            message: bi(`문서에 "${m10[0]}" 표시가 남아 있습니다`, `Document still shows "${m10[0]}"`),
            recommendation: bi("발송 전 표기를 지우세요", "Remove the draft marking before sending"),
            location: segment.location, zone: segment.zone, matchedValue: m10[0],
            snippet: buildContextSnippet(text, start, start + m10[0].length),
          });
        }
      }
      CAPTION_RE.lastIndex = 0;
      let mc: RegExpExecArray | null;
      while ((mc = CAPTION_RE.exec(part)) !== null) {
        const group = mc[1].toLowerCase();
        const list = captionGroups.get(group) ?? [];
        list.push(Number(mc[2]));
        captionGroups.set(group, list);
      }
      NUMERIC_FIRST_PAIR_RE.lastIndex = 0;
      let mp: RegExpExecArray | null;
      while ((mp = NUMERIC_FIRST_PAIR_RE.exec(part)) !== null) {
        const scale = mp[2].includes(".") ? mp[2].split(".")[1].length : 0;
        const numeric = parseNumericAmount(mp[2]);
        const korean = scaledKoreanAmount(mp[3], scale);
        if (numeric === undefined || korean === undefined || numeric === korean) continue;
        const start = offset + mp.index;
        const diff = numeric > korean ? numeric - korean : korean - numeric;
        const divisor = 10n ** BigInt(scale);
        const diffText = scale ? `${diff / divisor}.${String(diff % divisor).padStart(scale, "0")}` : String(diff);
        push({
          ruleId: "X8",
          category: "draft",
          severity: "critical",
          title: bi("숫자-한글 금액 불일치", "Numeric and Korean amounts disagree"),
          message: bi(`"${mp[0]}"의 숫자 금액과 한글 금액이 다릅니다 (차액 ${diffText}원)`,
            `"${mp[0]}" has mismatched numeric and Korean amounts (difference ${diffText} won)`),
          recommendation: bi("두 금액을 대조해 고치세요", "Compare and correct the amounts"),
          location: segment.location, zone: segment.zone, matchedValue: mp[0],
          snippet: buildContextSnippet(text, start, start + mp[0].length),
        });
      }
      KOREAN_FIRST_PAIR_RE.lastIndex = 0;
      while ((mp = KOREAN_FIRST_PAIR_RE.exec(part)) !== null) {
        const scale = mp[3].includes(".") ? mp[3].split(".")[1].length : 0;
        const numeric = parseNumericAmount(mp[3]);
        const korean = scaledKoreanAmount(mp[1], scale);
        if (numeric === undefined || korean === undefined || numeric === korean) continue;
        const start = offset + mp.index;
        const diff = numeric > korean ? numeric - korean : korean - numeric;
        const divisor = 10n ** BigInt(scale);
        const diffText = scale ? `${diff / divisor}.${String(diff % divisor).padStart(scale, "0")}` : String(diff);
        push({
          ruleId: "X8",
          category: "draft",
          severity: "critical",
          title: bi("숫자-한글 금액 불일치", "Numeric and Korean amounts disagree"),
          message: bi(`"${mp[0]}"의 한글 금액과 숫자 금액이 다릅니다 (차액 ${diffText}원)`,
            `"${mp[0]}" has mismatched Korean and numeric amounts (difference ${diffText} won)`),
          recommendation: bi("두 금액을 대조해 고치세요", "Compare and correct the amounts"),
          location: segment.location, zone: segment.zone, matchedValue: mp[0],
          snippet: buildContextSnippet(text, start, start + mp[0].length),
        });
      }
    });
  }

  if (debrisEnabled) {
    for (const field of document.dynamicFields) {
      if (!field.isUnfilledPlaceholder) continue;
      push({
        ruleId: "X2",
        category: "draft",
        severity: "critical",
        title: bi("미입력 누름틀", "Unfilled content control"),
        message: bi(`입력 칸이 비어 있거나 안내문이 그대로입니다: ${field.guideText ?? field.fieldCode}`,
          `An input control is empty or still shows guide text: ${field.guideText ?? field.fieldCode}`),
        recommendation: bi("누름틀에 실제 내용을 입력하세요", "Fill in the content control"),
        location: field.location,
        matchedValue: field.guideText ?? field.fieldCode,
      });
    }

    if (x3Hits.length >= 10) {
      push({
        ruleId: "X3",
        category: "draft",
        severity: "info",
        title: bi("빈칸 표기 묶음", "Blank markers bundled"),
        message: bi(`빈칸 표기 ${x3Hits.length}곳 — 양식이면 무시`,
          `${x3Hits.length} blank markers — ignore if this is a form`),
        recommendation: bi("양식이 아니면 빈칸을 채우세요", "Fill the blanks unless this is a form"),
        location: x3Hits[0].segment.location,
        zone: x3Hits[0].segment.zone,
        matchedValue: x3Hits[0].value,
        occurrenceCount: x3Hits.length,
      });
    } else {
      for (const hit of x3Hits) {
        push({
          ruleId: "X3",
          category: "draft",
          severity: "warning",
          title: bi("빈칸 표기", "Blank marker"),
          message: bi(`빈칸 표기 "${hit.value}"가 있습니다`, `Blank marker "${hit.value}" appears`),
          recommendation: bi("빈칸을 채우거나 양식임을 확인하세요", "Fill the blank or confirm this is a form"),
          location: hit.segment.location, zone: hit.segment.zone, matchedValue: hit.value,
          snippet: buildContextSnippet(hit.segment.text, hit.start, hit.end),
        });
      }
    }

    if (document.attachmentMentions.listedNumbers.length > 0) {
      push({
        ruleId: "X5",
        category: "draft",
        severity: "manual",
        title: bi("첨부 개수 수동 확인", "Manual attachment check"),
        message: bi(`첨부 ${document.attachmentMentions.listedNumbers.length}개를 확인하세요`,
          `Check ${document.attachmentMentions.listedNumbers.length} attachments`),
        recommendation: bi("본문과 실제 붙임 파일이 같은지 직접 확인하세요", "Verify the listed attachments against the actual files"),
        location: bi("붙임", "Attachments"),
        matchedValue: `attachments:${document.attachmentMentions.listedNumbers.length}`,
      });
    }

    const listed = document.attachmentMentions.listedNumbers;
    const bodyRefs = [...document.attachmentMentions.referencedNumbers];
    for (const segment of document.segments) {
      if (segment.zone === "preview-cache") continue;
      for (const match of segment.text.matchAll(ATTACHMENT_RE)) bodyRefs.push(Number(match[1]));
    }
    const listedSet = new Set(listed);
    const missingInList = [...new Set(bodyRefs.filter(number => listed.length > 0 && !listedSet.has(number)))];
    const skipped = listed.length > 0 && Array.from({ length: Math.max(...listed) }, (_, i) => i + 1)
      .some(number => !listedSet.has(number));
    const duplicated = listedSet.size !== listed.length;
    if (missingInList.length || skipped || duplicated) {
      push({
        ruleId: "X6",
        category: "draft",
        severity: "warning",
        title: bi("붙임 번호 불일치", "Attachment numbering mismatch"),
        message: bi(`붙임 목록(${listed.join(", ")})과 본문 참조(${bodyRefs.join(", ")})가 맞지 않습니다`,
          `Attachment list (${listed.join(", ")}) does not match body references (${bodyRefs.join(", ")})`),
        recommendation: bi("붙임 번호와 목록을 맞추세요", "Align attachment numbers with the list"),
        location: bi("붙임", "Attachments"),
        matchedValue: [...new Set([...listed, ...bodyRefs])].join(","),
      });
    }

    for (const [label, numbers] of captionGroups) {
      if (numbers.length < 3) continue;
      const unique = new Set(numbers);
      const duplicated = unique.size !== numbers.length;
      const max = Math.max(...unique);
      const gap = Array.from({ length: max }, (_, i) => i + 1).some(number => !unique.has(number));
      if (!duplicated && !gap) continue;
      push({
        ruleId: "X7",
        category: "draft",
        severity: "info",
        title: bi("표·그림 번호 불일치", "Table or figure numbering mismatch"),
        message: bi(`"${label}" 번호에 건너뜀·겹침이 있습니다: ${numbers.join(", ")}`,
          `"${label}" numbering skips or repeats: ${numbers.join(", ")}`),
        recommendation: bi("번호를 순서대로 맞추세요", "Renumber in order"),
        location: bi("문서 전체", "Whole document"),
        matchedValue: numbers.join(","),
      });
    }

    if (highlightSegments.size) {
      push({
        ruleId: "X9",
        category: "draft",
        severity: "info",
        title: bi("형광펜 표시", "Highlighted text"),
        message: bi(`형광펜으로 표시된 문단이 ${highlightSegments.size}곳 있습니다`,
          `${highlightSegments.size} paragraphs contain highlighting`),
        recommendation: bi("발송 전 표시를 지워야 하는지 확인하세요", "Check whether highlights should be removed"),
        location: bi("문서 전체", "Whole document"),
        matchedValue: "highlight",
        occurrenceCount: highlightSegments.size,
      });
    }
  }

  return findings;
}
