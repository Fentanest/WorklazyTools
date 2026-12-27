import {
  type FindingInput,
  HANGUL_RE,
  bi,
  buildContextSnippet,
  containsOldValue,
  createFinding,
  isPlausiblePersonName,
  makeCarryOverKey,
  namePattern,
  ruleTogglesFor,
  scanLongText,
} from "./koreanTextUtils.ts";
import { isValidRrnChecksum, luhnValid, maskPiiPreview } from "../../document-redactor/piiDetector.ts";
import type {
  PreflightDocument,
  PreflightFinding,
  PreflightOptions,
} from "../types.ts";

const LOCAL_PATH_RE = /(?:[A-Za-z]:\\|\\\\[A-Za-z0-9._-]+\\|file:\/\/\/|\/Users\/|\/home\/)/iu;
const EMAIL_ONLY_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/u;
const URL_ONLY_RE = /^(?:https?:\/\/|www\.)[^\s]+$/iu;
const INTERNAL_URL_RE = /(?:\d{1,3}\.){3}\d{1,3}|\.(?:local|internal)\b/iu;
const RRN_RE = /(?<!\d)(\d{6}-[1-8]\d{6})(?!\d)/gu;
const CARD_RE = /(?<![\d-])(\d{4}[-\s]?\d{4}[-\s]?\d{4}[-\s]?\d{4})(?![\d-])/gu;
const CONFIDENTIAL_RE = /대외비|Confidential|비밀|대외유출\s*금지/iu;
const DRAFT_FILE_RE = /최종|수정|복사본|\(1\)|Copy\s*of|draft|초안/iu;
const NAME_TOKEN_RE = new RegExp(namePattern(), "gu");
const YEAR_TOKEN_RE = /(?<!\d)(19\d{2}|20\d{2})(?!\d)/gu;

const ADDRESS_TRAILING_PARTICLES = ["으로", "에서", "에게", "에는", "로부터", "에", "의", "은", "는", "이", "가", "을", "를", "와", "과", "도", "만", "로"];

function hasUnmatchedClosingBracket(value: string, bracket: string): boolean {
  const pairs: Record<string, [string, string]> = { ")": ["(", ")"], "]": ["[", "]"], "}": ["{", "}"], ">": ["<", ">"] };
  const [open, close] = pairs[bracket];
  let balance = 0;
  for (const char of value) {
    if (char === open) balance += 1;
    else if (char === close) balance -= 1;
  }
  return balance < 0;
}

function cleanAddress(value: string): string {
  let address = value.trim();
  let changed = true;
  while (changed) {
    changed = false;
    const previous = address;
    address = address.replace(/[.,;:)\]}>]+$/u, match => {
      let kept = match;
      while (kept.length > 0) {
        const tail = kept[kept.length - 1];
        if (tail === ")" || tail === "]" || tail === "}" || tail === ">") {
          const candidate = address.slice(0, address.length - match.length) + kept;
          if (hasUnmatchedClosingBracket(candidate, tail)) {
            kept = kept.slice(0, -1);
            continue;
          }
          break;
        }
        kept = kept.slice(0, -1);
      }
      return kept;
    });
    for (const particle of ADDRESS_TRAILING_PARTICLES) {
      if (!address.endsWith(particle) || address.length <= particle.length) continue;
      const before = address[address.length - particle.length - 1];
      if (!/[A-Za-z0-9/._~%-]/u.test(before)) continue;
      address = address.slice(0, -particle.length);
      break;
    }
    address = address.replace(/\/+$/u, "");
    if (address !== previous) changed = true;
  }
  return address;
}

function normalizeAddress(value: string): string {
  const stripped = value.trim().toLowerCase()
    .replace(/^mailto:/u, "")
    .replace(/^https?:\/\//u, "")
    .replace(/^www\./u, "");
  return cleanAddress(stripped);
}

function parseAddressUrl(value: string): URL | null {
  const cleaned = cleanAddress(value);
  if (!cleaned) return null;
  if (!/^(?:https?:\/\/|www\.)/iu.test(cleaned)) return null;
  const withScheme = /^www\./iu.test(cleaned) ? `https://${cleaned}` : cleaned;
  try {
    const url = new URL(withScheme);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

function isRootHostShortcut(visible: string, target: string): boolean {
  const visibleUrl = parseAddressUrl(visible);
  const targetUrl = parseAddressUrl(target);
  if (!visibleUrl || !targetUrl) return false;
  if (visibleUrl.pathname !== "/" || visibleUrl.search !== "" || visibleUrl.hash !== "") return false;
  return visibleUrl.hostname.toLowerCase() === targetUrl.hostname.toLowerCase()
    && visibleUrl.port === targetUrl.port;
}

function textOfBody(document: PreflightDocument): string {
  return document.segments
    .filter(segment => segment.zone !== "preview-cache" && segment.zone !== "field-instruction")
    .map(segment => segment.text)
    .join("\n");
}

export function auditHiddenMines(document: PreflightDocument, options: PreflightOptions): PreflightFinding[] {
  const findings: PreflightFinding[] = [];
  let seq = 0;
  const language = options.language;
  const toggles = ruleTogglesFor(options);
  const referenceDate = options.referenceDate ?? "2026-01-01";
  const refYear = Number(referenceDate.slice(0, 4));
  const oldValues = options.oldValues ?? [];
  const profile = options.profile;
  const push = (input: FindingInput) => findings.push(createFinding(input, seq++));
  const seenCriticalOld = new Set<string>();
  const metaDisabled = toggles.isDisabled("checkHiddenMetadata");
  const piiDisabled = toggles.isDisabled("checkSensitivePii");

  for (const segment of document.segments) {
    if (segment.zone === "tracked-delete") {
      push({
        ruleId: "H1",
        category: "hidden",
        severity: "critical",
        title: bi("변경추적 삭제 원문", "Tracked deletion text remains"),
        message: bi("변경 추적에 삭제된 원문이 남아 있습니다", "Deleted original text remains in tracked changes"),
        recommendation: bi("변경 추적을 반영하거나 삭제하세요", "Accept or remove the tracked deletion"),
        location: segment.location, zone: segment.zone, matchedValue: segment.text.trim(),
        snippet: buildContextSnippet(segment.text, 0, Math.min(segment.text.length, 40)),
      });
    }
    if (!metaDisabled && segment.zone === "comment") {
      push({
        ruleId: "H2",
        category: "hidden",
        severity: "warning",
        title: bi("메모·댓글", "Comment remains"),
        message: bi("문서에 메모·댓글이 남아 있습니다", "A comment remains in the document"),
        recommendation: bi("발송 전 메모를 지워야 하는지 확인하세요", "Check whether comments should be removed"),
        location: segment.location, zone: segment.zone, matchedValue: segment.text.trim(),
        snippet: buildContextSnippet(segment.text, 0, Math.min(segment.text.length, 40)),
      });
    }
    if (!metaDisabled && (segment.zone === "hidden-text" || LOCAL_PATH_RE.test(segment.text))) {
      if (segment.zone === "hidden-text") {
        push({
          ruleId: "H3",
          category: "hidden",
          severity: "warning",
          title: bi("숨김 글", "Hidden text"),
          message: bi("보이지 않는 숨김 글이 있습니다", "Hidden text exists in the document"),
          recommendation: bi("숨김 글이 의도된 것인지 확인하세요", "Check whether hidden text is intentional"),
          location: segment.location, zone: segment.zone, matchedValue: segment.text.trim(),
        });
      } else {
        const match = LOCAL_PATH_RE.exec(segment.text);
        if (match) {
          push({
            ruleId: "H6",
            category: "hidden",
            severity: "warning",
            title: bi("로컬·UNC 경로", "Local or UNC path"),
            message: bi(`본문에 내 컴퓨터 경로가 남아 있습니다: ${match[0]}`,
              `A local or UNC path remains in text: ${match[0]}`),
            recommendation: bi("경로를 제거하거나 확인하세요", "Remove or review the path"),
            location: segment.location, zone: segment.zone, matchedValue: match[0],
            snippet: buildContextSnippet(segment.text, match.index, match.index + match[0].length),
          });
        }
      }
    }
  }

  const tracked = document.trackedChangeSummary;
  if (tracked.hasFormattingOnly && !tracked.hasDeletions && !tracked.hasInsertions) {
    push({
      ruleId: "H1",
      category: "hidden",
      severity: "info",
      title: bi("서식만 변경된 추적", "Formatting-only tracked change"),
      message: bi("변경 추적은 있으나 서식 변경만 있습니다", "Tracked changes contain formatting only"),
      recommendation: bi("필요하면 변경 추적을 정리하세요", "Clear tracked changes if appropriate"),
      location: bi("문서 전체", "Whole document"),
      matchedValue: "formatting-only",
    });
  }

  if (!metaDisabled) {
    for (const marker of document.hiddenCommentMarkers) {
      push({
        ruleId: "H3",
        category: "hidden",
        severity: "warning",
        title: bi("숨은 설명", "Hidden comment marker"),
        message: bi("숨은 설명 표식이 남아 있습니다", "A hidden comment marker remains"),
        recommendation: bi("숨은 설명을 확인하세요", "Review the hidden comment marker"),
        location: marker.location,
        matchedValue: marker.text?.trim() ?? "hidden-marker",
      });
    }

    const meta = document.metadata;
    const fields: Array<{ name: string; value?: string; label: string }> = [
      { name: "creator", value: meta.creator, label: "작성자" },
      { name: "lastModifiedBy", value: meta.lastModifiedBy, label: "최종 저장자" },
      { name: "title", value: meta.title, label: "제목" },
      { name: "subject", value: meta.subject, label: "주제" },
      { name: "keywords", value: meta.keywords, label: "키워드" },
      { name: "description", value: meta.description, label: "설명" },
      { name: "company", value: meta.company, label: "회사" },
      { name: "manager", value: meta.manager, label: "관리자" },
      { name: "template", value: meta.template, label: "서식 파일" },
      { name: "previewText", value: meta.previewText, label: "미리보기 글" },
      ...meta.customProperties.map(item => ({ name: item.name, value: item.value, label: item.name })),
    ];
    for (const field of fields) {
      const value = field.value?.trim();
      if (!value) continue;
      const old = containsOldValue(value, oldValues);
      if (old) {
        if (seenCriticalOld.has(old)) continue;
        seenCriticalOld.add(old);
        push({
          ruleId: "H4",
          category: "hidden",
          severity: "critical",
          title: bi("파일 속성에 옛 값", "Old value in file properties"),
          message: bi(`파일 속성 "${field.name}"에 옛 값 "${old}"이(가) 남아 있습니다`,
            `File property "${field.name}" still contains old value "${old}"`),
          recommendation: bi("파일 속성을 정리하세요", "Clean the file properties"),
          location: bi("파일 속성", "File properties"),
          matchedValue: old,
          carryOverKey: makeCarryOverKey("H4", old, "meta"),
        });
        continue;
      }
      if ((field.name === "creator" || field.name === "lastModifiedBy") && profile?.name && value !== profile.name) {
        push({
          ruleId: "H4",
          category: "hidden",
          severity: "warning",
          title: bi("파일 속성 작성자 불일치", "File property author differs from profile"),
          message: bi(`속성 ${field.name}의 "${value}"이(가) 내 이름과 다릅니다`,
            `Property ${field.name} shows "${value}" instead of your profile name`),
          recommendation: bi("속성의 작성자·최종 저장자를 정리하세요", "Review the author properties"),
          location: bi("파일 속성", "File properties"),
          matchedValue: value,
        });
      } else if (field.name === "title" && /(?<!\d)(19\d{2}|20\d{2})(?!\d)/u.test(value) &&
        [...value.matchAll(/(?<!\d)(19\d{2}|20\d{2})(?!\d)/gu)].some(item => Number(item[1]) < refYear)) {
        push({
          ruleId: "H4",
          category: "hidden",
          severity: "warning",
          title: bi("속성 제목의 과거 연도", "Past year in property title"),
          message: bi(`속성 제목에 과거 연도가 있습니다: ${value}`,
            `Property title includes a past year: ${value}`),
          recommendation: bi("제목을 확인하세요", "Check the document title"),
          location: bi("파일 속성", "File properties"),
          matchedValue: value,
        });
      } else if (field.name === "company" || field.name === "template") {
        push({
          ruleId: "H4",
          category: "hidden",
          severity: "info",
          title: bi("회사명·기본 서식 속성", "Company or template property"),
          message: bi(`속성 ${field.name} 값이 "${value}"입니다`,
            `Property ${field.name} has "${value}"`),
          recommendation: bi("필요하면 속성을 정리하세요", "Clean the property if needed"),
          location: bi("파일 속성", "File properties"),
          matchedValue: value,
        });
      }
    }
    if (meta.status === "partial-corrupt") {
      push({
        ruleId: "H4",
        category: "hidden",
        severity: "warning",
        title: bi("일부 손상된 파일 속성", "Partially corrupt file properties"),
        message: bi(`일부 파일 속성을 읽지 못했습니다: ${meta.corruptDetail ?? meta.corruptFields?.join(", ") ?? "알 수 없음"}`,
          `Some file properties could not be read: ${meta.corruptDetail ?? meta.corruptFields?.join(", ") ?? "unknown"}`),
        recommendation: bi("원본에서 속성을 다시 확인하세요", "Check properties from the original file"),
        location: bi("파일 속성", "File properties"),
        matchedValue: "partial-corrupt",
      });
    }

    if (meta.previewText) {
      const body = textOfBody(document);
      const tokens = new Set<string>();
      for (const yearMatch of meta.previewText.matchAll(YEAR_TOKEN_RE)) {
        if (Number(yearMatch[1]) < refYear) tokens.add(yearMatch[1]);
      }
      NAME_TOKEN_RE.lastIndex = 0;
      let nameMatch: RegExpExecArray | null;
      while ((nameMatch = NAME_TOKEN_RE.exec(meta.previewText)) !== null) {
        if (isPlausiblePersonName(nameMatch[0])) tokens.add(nameMatch[0]);
      }
      const unseen = [...tokens].filter(token => !body.includes(token));
      if (unseen.length) {
        const previewWarning = meta.hasPreviewImage
          ? (language === "en" ? " The preview image may also be outdated." : " 미리보기 그림도 옛 것일 수 있습니다.")
          : "";
        push({
          ruleId: "H5",
          category: "hidden",
          severity: "warning",
          title: bi("미리보기 캐시 불일치", "Preview cache differs from body"),
          message: bi(`미리보기 글에 본문에 없는 값이 남아 있습니다: ${unseen.join(", ")}.${previewWarning}`,
            `Preview text contains values absent from the body: ${unseen.join(", ")}.${previewWarning}`),
          recommendation: bi("미리보기 캐시를 다시 생성하거나 정리하세요", "Regenerate or clear the preview cache"),
          location: bi("미리보기 캐시", "Preview cache"),
          matchedValue: unseen.join(", "),
        });
      }
    }

  }

  const otherLinks: PreflightDocument["links"] = [];
  for (const link of document.links) {
      if (!metaDisabled && (link.kind === "local-path" || link.kind === "unc-path" || LOCAL_PATH_RE.test(link.target))) {
        push({
          ruleId: "H6",
          category: "hidden",
          severity: "warning",
          title: bi("링크의 로컬·UNC 경로", "Local or UNC path in link"),
          message: bi(`링크에 로컬 경로가 남아 있습니다: ${link.target}`,
            `A link contains a local path: ${link.target}`),
          recommendation: bi("경로를 제거하거나 공개 주소로 바꾸세요", "Remove the path or replace it with a public address"),
          location: link.location,
          matchedValue: link.target,
        });
        continue;
      }
      const visible = link.visibleText?.trim();
      if (visible && (EMAIL_ONLY_RE.test(visible) || URL_ONLY_RE.test(visible))) {
        const normalizedVisible = normalizeAddress(visible);
        const normalizedTarget = normalizeAddress(link.target);
        const matches = EMAIL_ONLY_RE.test(visible)
          ? normalizedTarget === normalizedVisible || normalizedTarget.endsWith(`/${normalizedVisible}`)
          : normalizedTarget === normalizedVisible ||
            normalizedTarget.endsWith(`/${normalizedVisible}`) ||
            normalizedVisible.includes(normalizedTarget) ||
            isRootHostShortcut(visible, link.target);
        if (!matches) {
          push({
            ruleId: "H7",
            category: "hidden",
            severity: "critical",
            title: bi("보이는 주소와 링크 목적지 불일치", "Visible address differs from link target"),
            message: bi(`보이는 "${visible}"과(와) 실제 목적지 "${link.target}"가 다릅니다`,
              `Visible address "${visible}" differs from actual target "${link.target}"`),
            recommendation: bi("링크 목적지를 확인하세요", "Check the link target"),
            location: link.location,
            matchedValue: visible,
            meta: { mismatch: true },
          });
          continue;
        }
      }
      if (!metaDisabled && (/(?<!\d)(19\d{2}|20\d{2})(?!\d)/u.test(link.target) ||
        INTERNAL_URL_RE.test(link.target) || INTERNAL_URL_RE.test(visible ?? ""))) {
        const past = [...link.target.matchAll(/(?<!\d)(19\d{2}|20\d{2})(?!\d)/gu)].some(item => Number(item[1]) < refYear);
        if (past || INTERNAL_URL_RE.test(link.target) || INTERNAL_URL_RE.test(visible ?? "")) otherLinks.push(link);
      }
    }
  if (otherLinks.length) {
    push({
      ruleId: "H7",
      category: "hidden",
      severity: "info",
      title: bi("과거 연도·내부망 링크", "Links with past year or internal address"),
      message: bi(`링크 ${otherLinks.length}개에 과거 연도나 내부 주소가 있습니다`,
        `${otherLinks.length} links contain a past year or internal address`),
      recommendation: bi("외부 발송 시 링크를 확인하세요", "Check the links before sending externally"),
      location: otherLinks[0].location,
      matchedValue: otherLinks[0].target,
      occurrenceCount: otherLinks.length,
    });
  }

  if (!metaDisabled) {
    for (const field of document.dynamicFields) {
      const text = [field.fieldCode, field.guideText, field.currentValue].filter(Boolean).join(" ");
      const path = LOCAL_PATH_RE.exec(text);
      if (path) {
        push({
          ruleId: "H6",
          category: "hidden",
          severity: "warning",
          title: bi("자동 필드의 로컬 경로", "Local path in dynamic field"),
          message: bi(`자동 갱신 필드에 로컬 경로가 남아 있습니다: ${path[0]}`,
            `A dynamic field contains a local path: ${path[0]}`),
          recommendation: bi("필드 코드를 확인하세요", "Check the field code"),
          location: field.location,
          matchedValue: path[0],
        });
      }
    }

    for (const media of document.media) {
      if (media.altText) {
        const path = LOCAL_PATH_RE.exec(media.altText);
        const old = containsOldValue(media.altText, oldValues);
        if (path) {
          push({
            ruleId: "H9",
            category: "hidden",
            severity: "warning",
            title: bi("그림 설명의 파일 경로", "File path in image alt text"),
            message: bi(`그림 설명에 경로가 남아 있습니다: ${path[0]}`,
              `Image alt text contains a path: ${path[0]}`),
            recommendation: bi("그림 설명의 경로를 지우세요", "Remove the path from alt text"),
            location: bi("그림 설명", "Image alt text"),
            matchedValue: path[0],
          });
        } else if (old) {
          push({
            ruleId: "H9",
            category: "hidden",
            severity: "critical",
            title: bi("그림 설명의 옛 값", "Old value in image alt text"),
            message: bi(`그림 설명에 옛 값 "${old}"이(가) 남아 있습니다`,
              `Image alt text contains old value "${old}"`),
            recommendation: bi("그림 설명을 확인하세요", "Check the image alt text"),
            location: bi("그림 설명", "Image alt text"),
            matchedValue: old,
          });
        } else if (/(?<!\d)(19\d{2}|20\d{2})(?!\d)/u.test(media.altText)) {
          push({
            ruleId: "H9",
            category: "hidden",
            severity: "info",
            title: bi("그림 설명의 연도", "Year in image alt text"),
            message: bi(`그림 설명에 연도가 적혀 있습니다: ${media.altText}`,
              `Image alt text mentions a year: ${media.altText}`),
            recommendation: bi("설명이 현재 문서와 맞는지 확인하세요", "Check whether the description still fits"),
            location: bi("그림 설명", "Image alt text"),
            matchedValue: media.altText,
          });
        }
      }
      if (media.exif?.hasGps) {
        push({
          ruleId: "H8",
          category: "hidden",
          severity: "warning",
          title: bi("내장 그림의 위치 정보", "GPS in embedded image"),
          message: bi("내장 그림에 GPS 위치 정보가 있습니다", "An embedded image contains GPS coordinates"),
          recommendation: bi("발송 전 사진 정보를 제거하세요", "Strip EXIF before sending"),
          location: bi("내장 그림", "Embedded image"),
          matchedValue: "GPS",
        });
      }
    }

    const nonGpsExif = document.media.filter(item => item.exif && !item.exif.hasGps);
    if (nonGpsExif.length) {
      push({
        ruleId: "H8",
        category: "hidden",
        severity: "info",
        title: bi("그림의 촬영 정보", "Non-GPS image metadata"),
        message: bi(`그림 ${nonGpsExif.length}개에 기기·시각 등의 사진 정보가 있습니다`,
          `${nonGpsExif.length} images contain device or timestamp metadata`),
        recommendation: bi("필요하면 사진 정보를 제거하세요", "Strip metadata if needed"),
        location: bi("내장 그림", "Embedded image"),
        matchedValue: "exif",
        occurrenceCount: nonGpsExif.length,
      });
    }

    const approvalImages = document.media.filter(item => item.inApprovalBox);
    if (approvalImages.length) {
      push({
        ruleId: "H10",
        category: "hidden",
        severity: "info",
        title: bi("결재란 안 그림", "Image inside approval box"),
        message: bi(`결재란 안에 그림 ${approvalImages.length}개가 있습니다`,
          `${approvalImages.length} images appear inside the approval box`),
        recommendation: bi("서명·도장이 의도된 것인지 확인하세요", "Check whether the signature or stamp is intended"),
        location: bi("결재란", "Approval box"),
        matchedValue: "approval-box-image",
        occurrenceCount: approvalImages.length,
      });
    }

    const fileNameOld = containsOldValue(document.fileName, oldValues);
    if (fileNameOld) {
      push({
        ruleId: "H11",
        category: "hidden",
        severity: "critical",
        title: bi("파일명의 옛 값", "Old value in file name"),
        message: bi(`파일명에 옛 값 "${fileNameOld}"이(가) 있습니다`,
          `File name contains configured old value "${fileNameOld}"`),
        recommendation: bi("파일명을 바꾸세요", "Rename the file"),
        location: bi("파일명", "File name"),
        matchedValue: fileNameOld,
      });
    } else if (DRAFT_FILE_RE.test(document.fileName) ||
      [...document.fileName.matchAll(/(?<!\d)(19\d{2}|20\d{2})(?!\d)/gu)].some(item => Number(item[1]) < refYear)) {
      push({
        ruleId: "H11",
        category: "hidden",
        severity: "info",
        title: bi("파일명의 임시 표기·과거 연도", "Draft or past year in file name"),
        message: bi(`파일명 "${document.fileName}"에 수정본 표기나 과거 연도가 있습니다`,
          `File name "${document.fileName}" includes a revision marker or past year`),
        recommendation: bi("발송용 파일명을 확인하세요", "Check the outgoing file name"),
        location: bi("파일명", "File name"),
        matchedValue: document.fileName,
      });
    }

    const dynamicKinds = new Set(["date", "time", "author", "last-saved-by", "username", "filename", "docproperty"]);
    for (const field of document.dynamicFields) {
      if (!dynamicKinds.has(field.kind)) continue;
      push({
        ruleId: "H12",
        category: "hidden",
        severity: "warning",
        title: bi("자동 갱신 필드", "Auto-updating field"),
        message: bi(`"${field.fieldCode}" 필드가 열 때마다 바뀔 수 있습니다`,
          `Field "${field.fieldCode}" may update when opened`),
        recommendation: bi("필드 값이 발송 시점에 맞는지 확인하세요", "Check the field value at sending time"),
        location: field.location,
        matchedValue: field.fieldCode,
      });
    }

    for (const embedded of document.embeddedObjects) {
      push({
        ruleId: "H13",
        category: "hidden",
        severity: "warning",
        title: bi("내장 엑셀·OLE 개체", "Embedded Excel or OLE object"),
        message: bi(`문서에 내장 개체가 있습니다: ${embedded.internalPath}`,
          `Document contains an embedded object: ${embedded.internalPath}`),
        recommendation: bi("내장 개체에 옛 데이터가 없는지 확인하세요", "Check the embedded object for stale data"),
        location: embedded.location ?? bi("내장 개체", "Embedded object"),
        matchedValue: embedded.internalPath,
      });
    }
  }

  if (metaDisabled && oldValues.length) {
    const meta = document.metadata;
    const values = [
      ...[meta.creator, meta.lastModifiedBy, meta.title, meta.subject, meta.keywords,
        meta.description, meta.company, meta.manager, meta.template, meta.previewText],
      ...meta.customProperties.map(item => item.value),
      document.fileName,
    ].filter((value): value is string => Boolean(value));
    for (const value of values) {
      const old = containsOldValue(value, oldValues);
      if (!old || seenCriticalOld.has(old)) continue;
      seenCriticalOld.add(old);
      push({
        ruleId: "H4",
        category: "hidden",
        severity: "critical",
        title: bi("파일 속성에 옛 값", "Old value in file properties"),
        message: bi(`옛 값 "${old}"이(가) 파일 정보에 남아 있습니다`,
          `Configured old value "${old}" remains in file information`),
        recommendation: bi("파일 정보와 파일명을 정리하세요", "Clean file properties and file name"),
        location: bi("파일 정보", "File information"),
        matchedValue: old,
        carryOverKey: makeCarryOverKey("H4", old, "meta"),
      });
    }
  }

  if (document.documentHistory.present) {
    push({
      ruleId: "H14",
      category: "hidden",
      severity: "critical",
      title: bi("한글 문서 이력", "Document version history"),
      message: bi(`파일에 저장된 이전 판이 ${document.documentHistory.versionCount}건 있습니다`,
        `File stores ${document.documentHistory.versionCount} previous versions`),
      recommendation: bi("문서 이력을 제거하거나 발송용으로 저장하세요", "Remove version history or save a clean copy"),
      location: bi("문서 이력", "Document history"),
      matchedValue: `versions:${document.documentHistory.versionCount}`,
    });
  }

  if (!piiDisabled) {
    const seenPii = new Set<string>();
    const scan = (text: string, location: FindingInput["location"], zone?: FindingInput["zone"]) => {
      scanLongText(text, part => {
        RRN_RE.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = RRN_RE.exec(part)) !== null) {
          const raw = match[1];
          if (!isValidRrnChecksum(raw)) continue;
          const masked = maskPiiPreview("rrn", raw);
          if (seenPii.has(masked)) continue;
          seenPii.add(masked);
          push({
            ruleId: "H15",
            category: "hidden",
            severity: "warning",
            title: bi("체크섬 통과 주민등록번호", "Valid checksum RRN"),
            message: bi(`체크섬을 통과한 주민등록번호가 있습니다: ${masked}`,
              `A checksum-valid resident registration number was found: ${masked}`),
            recommendation: bi("발송 전 개인정보를 가리세요", "Mask personal information before sending"),
            location, zone, matchedValue: masked, maskedValue: masked,
          });
        }
        CARD_RE.lastIndex = 0;
        while ((match = CARD_RE.exec(part)) !== null) {
          const raw = match[1];
          if (!luhnValid(raw)) continue;
          const masked = maskPiiPreview("financial", raw);
          if (seenPii.has(masked)) continue;
          seenPii.add(masked);
          push({
            ruleId: "H15",
            category: "hidden",
            severity: "warning",
            title: bi("체크섬 통과 카드번호", "Luhn-valid card number"),
            message: bi(`Luhn 검증을 통과한 카드번호가 있습니다: ${masked}`,
              `A Luhn-valid card number was found: ${masked}`),
            recommendation: bi("발송 전 개인정보를 가리세요", "Mask personal information before sending"),
            location, zone, matchedValue: masked, maskedValue: masked,
          });
        }
      });
    };
    for (const segment of document.segments) {
      if (segment.zone === "preview-cache" || segment.zone === "field-instruction") continue;
      scan(segment.text, segment.location, segment.zone);
    }
    if (document.metadata.previewText) scan(document.metadata.previewText, bi("미리보기 캐시", "Preview cache"), "preview-cache");
  }

  if (!metaDisabled) {
    const confidential: string[] = [];
    for (const segment of document.segments) {
      const match = CONFIDENTIAL_RE.exec(segment.text);
      if (match) confidential.push(match[0]);
    }
    if (confidential.length) {
      push({
        ruleId: "H16",
        category: "hidden",
        severity: "info",
        title: bi("대외비·비밀 표시", "Confidential marking"),
        message: bi(`문서에 "${[...new Set(confidential)].join(", ")}" 표시가 있습니다`,
          `Document carries "${[...new Set(confidential)].join(", ")}" marking`),
        recommendation: bi("외부 발송이 허용된 문서인지 확인하세요", "Confirm whether external sharing is allowed"),
        location: bi("문서 전체", "Whole document"),
        matchedValue: [...new Set(confidential)].join(", "),
        occurrenceCount: confidential.length,
      });
    }
  }

  return findings;
}
