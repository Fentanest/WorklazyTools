import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type {
  DecodedPreSendPreset,
  PreSendRuleBooleanKey,
  PreSendRulePreset,
  RulePresetQueryState,
} from "./workDeskTypes.ts";

export const DEFAULT_PRE_SEND_RULE_PRESET: Readonly<PreSendRulePreset> = {
  checkProfile: true,
  checkOriginalAndSum: true,
  checkPastDateZones: true,
  checkHolidaySchedule: true,
  checkOutliers: true,
  checkComments: true,
  checkHiddenText: true,
  checkPreviewCache: true,
  checkLocalPaths: true,
  checkExif: true,
  checkPiiChecksum: true,
  checkDraftSoft: true,
  checkAttachments: true,
  scrubMetadataDefault: true,
  scrubPreviewDefault: false,
  strictWarningGate: true,
  fiscalStartMonth: 0,
};

export const PRE_SEND_RULE_BIT_ORDER: readonly PreSendRuleBooleanKey[] = [
  "checkProfile",
  "checkOriginalAndSum",
  "checkPastDateZones",
  "checkHolidaySchedule",
  "checkOutliers",
  "checkComments",
  "checkHiddenText",
  "checkPreviewCache",
  "checkLocalPaths",
  "checkExif",
  "checkPiiChecksum",
  "checkDraftSoft",
  "checkAttachments",
  "scrubMetadataDefault",
  "scrubPreviewDefault",
  "strictWarningGate",
];

const PRESET_TOKEN_PATTERN = /^v1\.([a-z0-9-]{2,24})\.([A-Za-z0-9_-]{2,16})$/;
const TOOL_SLUG = "pre-send-check";

function crc8(bytes: readonly number[]): number {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 0x80) !== 0 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
    }
  }
  return crc;
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeBase64Url(segment: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(segment) || segment.length % 4 === 1) return null;
  const padded = segment.replace(/-/g, "+").replace(/_/g, "/")
    + "=".repeat((4 - (segment.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    if (encodeBase64Url(bytes) !== segment) return null;
    return bytes;
  } catch {
    return null;
  }
}

export function encodePreSendRulePreset(preset?: Partial<PreSendRulePreset>): string {
  const fiscalStartMonth = preset?.fiscalStartMonth ?? DEFAULT_PRE_SEND_RULE_PRESET.fiscalStartMonth;
  if (!Number.isInteger(fiscalStartMonth) || fiscalStartMonth < 0 || fiscalStartMonth > 12) {
    throw new RangeError("fiscalStartMonth must be an integer between 0 and 12");
  }
  let flags = 0;
  PRE_SEND_RULE_BIT_ORDER.forEach((key, index) => {
    const enabled = preset?.[key] ?? DEFAULT_PRE_SEND_RULE_PRESET[key];
    if (enabled) flags |= (1 << index);
  });
  const flagsLo = flags & 0xff;
  const flagsHi = (flags >> 8) & 0xff;
  const payload = [flagsLo, flagsHi, fiscalStartMonth];
  const bytes = new Uint8Array([...payload, crc8(payload)]);
  return `v1.${TOOL_SLUG}.${encodeBase64Url(bytes)}`;
}

export function decodePreSendRulePreset(token: string): DecodedPreSendPreset | null {
  if (typeof token !== "string") return null;
  const match = PRESET_TOKEN_PATTERN.exec(token);
  if (!match || match[1] !== TOOL_SLUG) return null;
  const bytes = decodeBase64Url(match[2]);
  if (!bytes || bytes.length !== 4) return null;
  const flagsLo = bytes[0];
  const flagsHi = bytes[1];
  const monthByte = bytes[2];
  if ((monthByte & 0xf0) !== 0 || monthByte > 12) return null;
  if (bytes[3] !== crc8([flagsLo, flagsHi, monthByte])) return null;
  const flags = flagsLo | (flagsHi << 8);
  const preset: PreSendRulePreset = {
    ...DEFAULT_PRE_SEND_RULE_PRESET,
    fiscalStartMonth: monthByte,
  };
  const disabledRuleKeys: PreSendRuleBooleanKey[] = [];
  PRE_SEND_RULE_BIT_ORDER.forEach((key, index) => {
    const enabled = (flags & (1 << index)) !== 0;
    (preset as unknown as Record<PreSendRuleBooleanKey, boolean>)[key] = enabled;
    if (!enabled && (key.startsWith("check") || key === "strictWarningGate")) {
      disabledRuleKeys.push(key);
    }
  });
  return { toolSlug: "pre-send-check", preset, disabledRuleKeys };
}

export function buildPreSendPresetUrl(baseUrl: string, preset?: Partial<PreSendRulePreset>): string {
  const cleanBase = baseUrl.split(/[?#]/)[0];
  return `${cleanBase}?preset=${encodePreSendRulePreset(preset)}`;
}

function decodeQueryKey(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, " "));
  } catch {
    return raw;
  }
}

export function parseRulePresetSearch(search: string, toolId: string): RulePresetQueryState {
  const query = typeof search === "string" ? search.replace(/^\?/, "") : "";
  const parts = query === "" ? [] : query.split("&").filter(part => part !== "");
  const presetValues: string[] = [];
  let otherParameterCount = 0;
  for (const part of parts) {
    const equalIndex = part.indexOf("=");
    const rawKey = equalIndex < 0 ? part : part.slice(0, equalIndex);
    const rawValue = equalIndex < 0 ? "" : part.slice(equalIndex + 1);
    const key = decodeQueryKey(rawKey);
    if (key === "preset") presetValues.push(decodeQueryKey(rawValue));
    else otherParameterCount++;
  }
  if (presetValues.length === 0) {
    return { status: "none", preset: null, disabledRuleKeys: [] };
  }
  if (presetValues.length > 1 || otherParameterCount > 0) {
    return { status: "ignored-mixed-query", preset: null, disabledRuleKeys: [] };
  }
  if (toolId !== "pre-send-check") {
    return { status: "invalid", preset: null, disabledRuleKeys: [] };
  }
  const decoded = decodePreSendRulePreset(presetValues[0]);
  if (!decoded) {
    return { status: "invalid", preset: null, disabledRuleKeys: [] };
  }
  return { status: "applied", preset: decoded.preset, disabledRuleKeys: decoded.disabledRuleKeys };
}

function emptyRulePresetState(): RulePresetQueryState {
  return { status: "none", preset: null, disabledRuleKeys: [] };
}

export function useRulePresetQuery(
  toolId: string,
  onApply?: (decoded: DecodedPreSendPreset) => void,
): RulePresetQueryState {
  const location = useLocation();
  const navigate = useNavigate();
  const lastHandled = useRef<string | null>(null);
  const lastPathname = useRef(location.pathname);
  const parsed = parseRulePresetSearch(location.search, toolId);
  const [retained, setRetained] = useState<RulePresetQueryState>(() => parsed);
  const pathnameChanged = location.pathname !== lastPathname.current;
  const state = pathnameChanged
    ? parsed
    : parsed.status === "none"
      ? retained
      : parsed;

  useEffect(() => {
    const current = parseRulePresetSearch(location.search, toolId);
    const moved = location.pathname !== lastPathname.current;
    if (moved) lastPathname.current = location.pathname;
    if (current.status === "applied" || current.status === "invalid") {
      const signature = `${location.pathname}\u0000${location.search}`;
      if (lastHandled.current === signature) return;
      lastHandled.current = signature;
      setRetained(current);
      if (current.status === "applied" && current.preset && onApply) {
        onApply({
          toolSlug: "pre-send-check",
          preset: current.preset,
          disabledRuleKeys: current.disabledRuleKeys,
        });
      }
      navigate({ pathname: location.pathname, search: "" }, { replace: true, state: location.state });
      return;
    }
    lastHandled.current = null;
    if (current.status === "ignored-mixed-query" || moved) {
      setRetained(previous => previous.status === "none" ? previous : emptyRulePresetState());
    }
  }, [location.pathname, location.search, location.state, toolId, onApply, navigate]);

  return state;
}
