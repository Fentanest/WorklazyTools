import type {
  ContextSnippet,
  FindingCategory,
  FindingPatchSuggestion,
  FindingResolution,
  FindingRuleId,
  FindingSeverity,
  LocalizedText,
  PatchTarget,
  PreflightDocument,
  PreflightFinding,
  PreflightOptions,
  PreflightRuleToggles,
  PreflightSegment,
  StoryZone,
  TextRunSpan,
} from "../types.ts";

export const HANGUL_RE = /[\uAC00-\uD7A3\u3131-\u314E]/u;

export const NON_ORG_WORDS = new Set([
  "일부", "전부", "내부", "외부", "세부", "여부", "첨부", "납부", "교부", "배부", "분부",
  "결과", "효과", "성과", "경과", "초과", "부과", "통과", "사과", "현실", "사실", "손실",
  "확실", "성실", "회의실", "사무실", "자료실", "화장실", "지원", "차원", "일원", "구성원",
  "민원", "재원", "출처", "대처", "기한", "기간", "시점", "시각", "장소", "방법", "방향",
  "내용", "사항", "사유", "근거", "목적", "대상", "범위", "조건", "기준", "절차", "순서",
  "상태", "현황", "추이", "수준", "규모", "비율", "증감", "변동", "차이", "오차", "합계",
  "총계", "소계", "계획", "실적", "예정", "마감", "완료", "진행", "시작", "종료", "개시",
  "발송", "수신", "접수", "송부", "회신", "보고", "결재", "승인", "검토", "확인", "조치",
  "문서", "서류", "자료", "정보", "데이터", "기록", "이력", "내역", "명단", "목록", "표시",
  "명칭", "제목", "번호", "코드", "서식", "양식", "형식", "구성", "구조", "분류", "구분",
  "항목", "필드", "열번", "행번", "단위", "금액", "수량", "인원", "건수", "일수", "횟수",
  "업무", "작업", "공정", "절차", "규정", "지침", "기준선", "정책", "법령", "계약", "약정",
  "협의", "회의", "행사", "일정", "모임", "교육", "연수", "점검", "검사", "검수", "감사",
  "조사", "분석", "평가", "산출", "계산", "집계", "정리", "보관", "보존", "폐기", "삭제",
  "수정", "변경", "갱신", "반영", "적용", "제출", "납품", "수령", "인수", "인계", "이관",
  "공유", "개방", "비공개", "공개", "대외", "대내", "내부망", "외부망", "시스템", "서버",
  "클라이언트", "단말", "기기", "장비", "설비", "네트워크", "주소", "경로", "파일", "폴더",
  "첨부파일", "붙임", "별첨", "별표", "참고", "인용", "출처", "비고", "특기사항", "유의사항",
  "주의사항", "안내", "안내문", "공지", "공고", "통지", "통보", "요청", "신청", "문의",
  "답변", "회답", "의견", "판단", "결정", "선택", "승낙", "거절", "보류", "대기", "예외",
  "정상", "비정상", "이상", "정확", "부정확", "유효", "무효", "최종", "초안", "수정본",
  "원본", "사본", "복사본", "이전", "이후", "이전판", "다음", "직전", "당일", "익일",
  "금일", "금월", "금년", "올해", "작년", "전년", "내년", "명년", "상반기", "하반기",
  "분기", "반기", "월말", "연말", "연초", "평일", "주말", "휴일", "공휴일", "대체공휴일",
  "오전", "오후", "정오", "자정", "시작일", "종료일", "시행일", "작성일", "보고일",
  "기준일", "마감일", "제출일", "납기일", "발송일", "접수일", "개최일", "예정일",
  "총괄", "담당", "담당자", "작성자", "기안자", "보고자", "수신자", "참조자", "결재자",
  "승인자", "검토자", "발신자", "관리자", "운영자", "사용자", "고객", "거래처", "협력사",
  "관계자", "대표자", "담당부서", "협조부서", "주관부서", "발신부서", "수신부서",
  "부서", "담당", "연락", "문의", "전화", "팩스", "소속", "직급", "직위", "성명", "이름", "기관",
]);

const EXCLUDED_JOB_TITLES = [
  "국장", "주무관", "팀장", "과장", "실장", "처장", "부장", "차장", "본부장", "센터장",
  "사무관", "서기관", "이사관", "대리", "사원", "선임", "책임", "수석", "매니저", "프로",
  "원장", "소장", "청장", "차관", "장관", "위원장", "감사", "이사", "상무", "전무",
  "대표", "사장", "부사장", "주임", "파트장", "회장", "선생", "교수",
  "사무국장", "부국장", "연구관", "연구사", "연구원", "선임연구원", "책임연구원",
  "수석연구원", "전임연구원",
];
const EXCLUDED_JOB_TITLE_SET = new Set(EXCLUDED_JOB_TITLES);

const NAME_SUFFIX_TITLES = [
  "선생", "교수", "과장", "팀장", "부장", "차장", "대리", "사원", "주임", "이사",
  "본부장", "부사장", "사장", "회장", "책임", "수석", "전무", "상무", "대표", "실장",
  "센터장", "파트장", "국장", "주무관", "처장", "사무관", "서기관", "이사관", "선임",
  "매니저", "원장", "소장",
];

export const NON_PERSON_WORDS = new Set([
  ...NON_ORG_WORDS,
  ...EXCLUDED_JOB_TITLES,
  "가나다", "홍길동", "김철수", "이영희", "박민수", "최지훈", "정하늘", "강민지",
  "대한민국", "서울특별시", "경기도", "부산광역시", "인천광역시", "세종특별자치시",
  "한국", "국내", "해외", "세계", "아시아", "유럽", "미국", "일본", "중국",
  "월요일", "화요일", "수요일", "목요일", "금요일", "토요일", "일요일",
  "정부", "지자체", "공공기관", "금융기관", "은행", "증권", "보험", "카드사",
  "통신사", "병원", "학교", "대학", "연구소", "연구원", "법원", "검찰", "경찰",
  "국회", "행정부", "사법부", "입법부", "연합", "협회", "조합", "재단",
  "인사부", "총무부", "기획부", "재무부", "영업부", "개발부", "관리부",
  "홍보과", "총무과", "인사과", "기획과", "재무과", "행정과", "민원과",
  "기획실", "비서실", "홍보실", "감사실", "운영실",
  "재무국", "기획국", "행정국", "사무국",
  "총무처", "기획처", "인사처", "사무처",
]);

export const KOREAN_SURNAMES = new Set([
  "김", "이", "박", "최", "정", "강", "조", "윤", "장", "임", "한", "오", "서", "신", "권", "황",
  "안", "송", "류", "전", "홍", "고", "문", "양", "손", "배", "백", "허", "남", "심", "노", "하",
  "곽", "성", "차", "주", "우", "구", "나", "민", "유", "진", "지", "엄", "채", "원", "천",
  "방", "공", "현", "함", "변", "염", "여", "추", "도", "소", "석", "선", "설", "마", "길", "연",
  "위", "표", "명", "기", "반", "로", "두", "종", "경", "계", "춘", "범", "훤", "익", "람",
  "인", "궁", "단", "탁", "국", "은", "편", "용", "태", "음", "봉", "영", "난", "라",
  "갈", "거", "건", "겸", "곶", "관", "광", "군", "귀", "독", "돈", "미", "부", "사", "산",
  "삼", "상", "수", "숙", "순", "술", "애", "어", "예", "온", "옹", "왕", "입", "제", "준",
  "철", "청", "충", "탄", "평", "풍", "항", "해", "혜", "호", "화", "휘", "흥", "모", "장",
]);

const PARTICLES = [
  "로부터", "에서", "으로", "에게", "에는", "은", "는", "이", "가", "을", "를",
  "의", "에", "로", "과", "와", "도", "만",
];

const NAME_SUFFIXES = `님|씨|(?:${NAME_SUFFIX_TITLES.join("|")})(?:님)?`;

export function stripKoreanParticle(value: string): string {
  for (const particle of PARTICLES) {
    if (value.endsWith(particle) && value.length - particle.length >= 2) {
      return value.slice(0, -particle.length);
    }
  }
  return value;
}

function isLowSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xdc00 && codeUnit <= 0xdfff;
}

export function buildContextSnippet(text: string, start: number, end: number, radius = 22): ContextSnippet {
  const safeStart = Math.max(0, Math.min(text.length, start));
  const safeEnd = Math.max(safeStart, Math.min(text.length, end));
  let from = safeStart;
  let to = safeEnd;
  let beforeStart = Math.max(0, from - radius);
  let afterEnd = Math.min(text.length, to + radius);
  if (from > 0 && from < text.length && isLowSurrogate(text.charCodeAt(from))) from -= 1;
  if (to > 0 && to < text.length && isLowSurrogate(text.charCodeAt(to))) to += 1;
  if (beforeStart > 0 && beforeStart < text.length && isLowSurrogate(text.charCodeAt(beforeStart))) beforeStart -= 1;
  if (afterEnd > 0 && afterEnd < text.length && isLowSurrogate(text.charCodeAt(afterEnd))) afterEnd += 1;
  return {
    before: text.slice(beforeStart, from),
    match: text.slice(from, to),
    after: text.slice(to, afterEnd),
  };
}

export function scanLongText(
  text: string,
  visitor: (chunk: string, start: number, end: number) => void,
  maxSegment = 32_768,
  chunkSize = 16_384,
  overlap = 128,
): void {
  if (!text) return;
  if (text.length <= maxSegment) {
    visitor(text, 0, text.length);
    return;
  }
  const seen = new Set<string>();
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + chunkSize);
    if (end < text.length) {
      const boundary = text.lastIndexOf(" ", end);
      if (boundary >= start + Math.floor(chunkSize / 2)) end = boundary;
    }
    if (end <= start) end = Math.min(text.length, start + chunkSize);
    const key = `${start}:${end}`;
    if (!seen.has(key)) {
      seen.add(key);
      visitor(text.slice(start, end), start, end);
    }
    if (end >= text.length) break;
    let next = Math.max(start + 1, end - overlap);
    const space = text.indexOf(" ", next);
    if (space >= 0 && space < end) next = space + 1;
    start = next;
  }
}

export function makeCarryOverKey(ruleId: FindingRuleId, matchedValue: string, zone?: StoryZone | "meta"): string {
  return `${ruleId}|${matchedValue.trim()}|${zone ?? "meta"}`;
}

export function bi(ko: string, en: string): LocalizedText {
  return { ko, en };
}

export interface SpanPatchability {
  patchTarget?: PatchTarget;
  start?: number;
  end?: number;
  originalText?: string;
  autoPatchable: boolean;
  crossesStyleBoundary: boolean;
  manualFixReason?: LocalizedText;
}

export function inspectSpanPatchability(segment: PreflightSegment, start: number, end: number): SpanPatchability {
  const overlapping = segment.runs
    .filter(run => run.start < end && run.end > start)
    .sort((a, b) => a.start - b.start);
  if (!overlapping.length) {
    return {
      autoPatchable: false,
      crossesStyleBoundary: false,
      manualFixReason: bi("문단 조각 대상이 없어 직접 고쳐야 합니다", "No text run target; edit manually"),
    };
  }
  const styleKeys = new Set<string>();
  let target: PatchTarget | undefined;
  let sameTarget = true;
  let patchable = true;
  let cursor = start;
  for (const run of overlapping) {
    const runTarget = run.patchTarget;
    if (run.start > cursor) patchable = false;
    if (run.nonPatchableKind || !runTarget || run.syntheticBreak) patchable = false;
    if (run.styleKey) styleKeys.add(run.styleKey);
    if (!target) target = runTarget;
    else if (target && runTarget && target !== runTarget && (
      target.format !== runTarget.format ||
      target.zipPath !== runTarget.zipPath ||
      target.textNodeIndex !== runTarget.textNodeIndex ||
      target.elementPath.join(".") !== runTarget.elementPath.join(".")
    )) sameTarget = false;
    cursor = Math.max(cursor, run.end);
  }
  if (cursor < end) patchable = false;
  const autoPatchable = patchable && sameTarget;
  return {
    patchTarget: target,
    start,
    end,
    originalText: segment.text.slice(start, end),
    autoPatchable,
    crossesStyleBoundary: styleKeys.size > 1,
    manualFixReason: autoPatchable ? undefined : bi("서식·필드 경계를 넘어 직접 고쳐야 합니다", "Spans a boundary; edit manually"),
  };
}

export function makePatchSuggestion(
  segment: PreflightSegment,
  start: number,
  end: number,
  replacementText: string,
  action: FindingPatchSuggestion["action"],
  defaultSelected = false,
): FindingPatchSuggestion {
  const span = inspectSpanPatchability(segment, start, end);
  return {
    action,
    segmentId: segment.id,
    start,
    end,
    originalText: segment.text.slice(start, end),
    replacementText,
    autoPatchable: span.autoPatchable,
    manualFixReason: span.manualFixReason,
    crossesStyleBoundary: span.crossesStyleBoundary,
    defaultSelected,
  };
}

export interface FindingInput {
  ruleId: FindingRuleId;
  category: FindingCategory;
  severity: FindingSeverity;
  title: LocalizedText;
  message: LocalizedText;
  recommendation: LocalizedText;
  location: LocalizedText;
  zone?: StoryZone;
  matchedValue: string;
  maskedValue?: string;
  snippet?: ContextSnippet;
  groupKey?: string;
  carryOverKey?: string;
  occurrenceCount?: number;
  patch?: FindingPatchSuggestion;
  meta?: Record<string, string | number | boolean>;
}

export function createFinding(input: FindingInput, sequence: number): PreflightFinding {
  const carryOverKey = input.carryOverKey ?? makeCarryOverKey(input.ruleId, input.matchedValue, input.zone);
  return {
    id: `${input.ruleId}-${sequence}`,
    ruleId: input.ruleId,
    category: input.category,
    severity: input.severity,
    title: input.title,
    message: input.message,
    recommendation: input.recommendation,
    zone: input.zone,
    location: input.location,
    matchedValue: input.matchedValue,
    maskedValue: input.maskedValue,
    snippet: input.snippet,
    groupKey: input.groupKey ?? carryOverKey,
    carryOverKey,
    occurrenceCount: input.occurrenceCount,
    patch: input.patch,
    meta: input.meta,
  };
}

export function isKoreanDocument(doc: PreflightDocument): boolean {
  let hangul = 0;
  let latin = 0;
  for (const segment of doc.segments) {
    if (segment.zone === "preview-cache") continue;
    for (const char of segment.text) {
      if (HANGUL_RE.test(char)) hangul += 1;
      else if (/[A-Za-z]/.test(char)) latin += 1;
    }
  }
  return hangul >= 3 && hangul / Math.max(1, hangul + latin) >= 0.3;
}

export function sentenceAround(text: string, index: number): { start: number; end: number; text: string } {
  const delimiters = /(?<![0-9])\.(?![0-9])|[!?。！？\n;；|]/gu;
  let start = 0;
  let end = text.length;
  delimiters.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = delimiters.exec(text)) !== null) {
    if (match.index < index) start = match.index + 1;
    else { end = match.index; break; }
  }
  return { start, end, text: text.slice(start, end) };
}

export function namePattern(): string {
  return `(?<![가-힣])[가-힣]{2,4}(?=\\s|$|[·/,;:)\\]\\}]|(?:${NAME_SUFFIXES})(?:께서|에게|한테|로부터|에서|으로|께|은|는|이|가|을|를|의|에|로|과|와|도|만)?(?![가-힣]))`;
}

export function isPlausiblePersonName(value: string): boolean {
  if (value.length < 2 || value.length > 4) return false;
  if (!/^[가-힣]+$/.test(value)) return false;
  if (NON_PERSON_WORDS.has(value)) return false;
  if (value.endsWith("님") && EXCLUDED_JOB_TITLE_SET.has(value.slice(0, -1))) return false;
  if (/(?:회사|기관|법인|협회|재단|학교|병원|은행|정부|부처|위원회|연구소|센터|대학|시청|구청|사무소|본사|지사)$/u.test(value)) return false;
  if (value.length >= 3 && /(?:팀|본부|센터|위원회|담당관|부서)$/u.test(value)) return false;
  if (value.length >= 3 && /(?:국장|팀장|과장|실장|처장|부장|차장|본부장|센터장|파트장|위원장|주무관|사무관|서기관|이사관|연구원|연구관|연구사)$/u.test(value)) return false;
  return KOREAN_SURNAMES.has(value[0]);
}

export function containsOldValue(text: string, oldValues: readonly string[]): string | undefined {
  for (const raw of oldValues) {
    const value = raw.trim();
    if (!value) continue;
    const hasHangul = HANGUL_RE.test(value);
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    const tail = hasHangul
      ? `(?=$|[\\s,.;:!?()\\[\\]{}"'/~·|]|(?:${NAME_SUFFIXES}|로부터|에서|으로|에게|에는|은|는|이|가|을|를|의|에|로|과|와|도|만)(?=$|[\\s,.;:!?()\\[\\]{}"'/~·|]))`
      : `(?![A-Za-z0-9])`;
    const head = hasHangul ? `(?<![가-힣])` : `(?<![A-Za-z0-9])`;
    const re = new RegExp(`${head}${escaped}${tail}`, "u");
    if (re.test(text)) return value;
  }
  return undefined;
}

export function normalizeRun(text: string): TextRunSpan[] {
  return [{ start: 0, end: text.length, rawText: text }];
}

export function ruleTogglesFor(options: PreflightOptions): {
  disabled: string[];
  isDisabled: (key: keyof PreflightRuleToggles) => boolean;
} {
  const rules = options.rules ?? {};
  const disabled = (Object.keys(rules) as Array<keyof PreflightRuleToggles>)
    .filter(key => rules[key] === false);
  return {
    disabled,
    isDisabled: key => rules[key] === false,
  };
}

export function resolutionClosed(severity: FindingSeverity, resolution: FindingResolution): boolean {
  if (severity === "critical") return resolution === "fixed" || resolution === "ignored";
  if (severity === "warning") return resolution === "fixed" || resolution === "confirmed" || resolution === "ignored";
  return true;
}
