import QRCode from "qrcode";

import { compositeQrImageDataOnWhite, decodeQrImageData, type QrImageData } from "./qrDecoder.ts";
import {
  buildQrPayload,
  effectiveQrErrorCorrection,
  effectiveQrQuietZone,
  QrBulkError,
  type QrErrorCorrectionLevel,
  type QrPayloadFields,
  type QrWifiSecurity,
} from "./qrBulk.ts";

export const QR_SINGLE_TYPES = ["url", "wifi", "vcard", "tel", "sms", "email", "text"] as const;
export type QrSingleType = (typeof QR_SINGLE_TYPES)[number];

export interface QrSingleFields {
  url: string;
  text: string;
  wifiSsid: string;
  wifiSecurity: QrWifiSecurity;
  wifiPassword: string;
  wifiHidden: boolean;
  vcardFormattedName: string;
  vcardFamilyName: string;
  vcardGivenName: string;
  vcardTitle: string;
  vcardOrganization: string;
  vcardPhone: string;
  vcardEmail: string;
  vcardUrl: string;
  telNumber: string;
  smsNumber: string;
  smsMessage: string;
  emailAddress: string;
  emailSubject: string;
  emailBody: string;
}

export const DEFAULT_QR_SINGLE_FIELDS: Readonly<QrSingleFields> = Object.freeze({
  url: "https://worklazy.net/",
  text: "",
  wifiSsid: "",
  wifiSecurity: "WPA",
  wifiPassword: "",
  wifiHidden: false,
  vcardFormattedName: "",
  vcardFamilyName: "",
  vcardGivenName: "",
  vcardTitle: "",
  vcardOrganization: "",
  vcardPhone: "",
  vcardEmail: "",
  vcardUrl: "",
  telNumber: "",
  smsNumber: "",
  smsMessage: "",
  emailAddress: "",
  emailSubject: "",
  emailBody: "",
});

export interface QrSingleDesign {
  size: number;
  dark: string;
  light: string;
  transparent: boolean;
  margin: number;
  errorCorrection: QrErrorCorrectionLevel;
}

export type QrCardPreset = "light" | "dark";

export interface QrCardContent {
  title: string;
  subtitle: string;
  footer: string;
}

export interface QrCardCopy {
  wifiTitle: string;
  wifiFooter: string;
  vcardFooter: string;
  urlTitle: string;
  urlFooter: string;
  telTitle: string;
  smsTitle: string;
  emailTitle: string;
  textTitle: string;
  genericFooter: string;
  genericTitle: string;
  ssidLabel: string;
  passwordLabel: string;
}

export function buildSingleQrPayload(type: QrSingleType, fields: QrSingleFields): string {
  const mapped: QrPayloadFields = type === "url" ? { value: fields.url }
    : type === "text" ? { value: fields.text }
    : type === "wifi" ? { ssid: fields.wifiSsid, security: fields.wifiSecurity, password: fields.wifiPassword, hidden: fields.wifiHidden }
    : type === "vcard" ? {
      formattedName: fields.vcardFormattedName,
      familyName: fields.vcardFamilyName,
      givenName: fields.vcardGivenName,
      title: fields.vcardTitle,
      organization: fields.vcardOrganization,
      phone: fields.vcardPhone,
      email: fields.vcardEmail,
      url: fields.vcardUrl,
    }
    : type === "tel" ? { number: fields.telNumber }
    : type === "sms" ? { number: fields.smsNumber, message: fields.smsMessage }
    : { address: fields.emailAddress, subject: fields.emailSubject, body: fields.emailBody };
  return buildQrPayload(type, mapped);
}

export type QrSingleErrorKey = "empty" | "invalidUrl" | "invalidEmail" | "invalidWifiSecurity" | "tooLong" | "generic";

export function qrSingleErrorKey(error: unknown): QrSingleErrorKey {
  if (error instanceof QrBulkError) {
    if (error.code === "EMPTY_VALUE") return "empty";
    if (error.code === "INVALID_URL") return "invalidUrl";
    if (error.code === "INVALID_EMAIL") return "invalidEmail";
    if (error.code === "INVALID_WIFI_SECURITY") return "invalidWifiSecurity";
    return "generic";
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/too big|amount of data|code length|overflow/i.test(message)) return "tooLong";
  return "generic";
}

export function effectiveSingleDesign(design: QrSingleDesign, hasLogo: boolean): QrSingleDesign {
  return {
    ...design,
    margin: effectiveQrQuietZone(design.margin, hasLogo),
    errorCorrection: effectiveQrErrorCorrection(design.errorCorrection, hasLogo),
  };
}

function hexToRgb(hex: string): [number, number, number] | undefined {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/iu.exec(hex.trim());
  if (!match) return undefined;
  let value = match[1];
  if (value.length === 3) value = [...value].map((character) => character + character).join("");
  return [Number.parseInt(value.slice(0, 2), 16), Number.parseInt(value.slice(2, 4), 16), Number.parseInt(value.slice(4, 6), 16)];
}

function linearChannel(value: number) {
  const srgb = value / 255;
  return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(hex: string) {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  return 0.2126 * linearChannel(rgb[0]) + 0.7152 * linearChannel(rgb[1]) + 0.0722 * linearChannel(rgb[2]);
}

export function contrastRatio(foreground: string, background: string) {
  const first = relativeLuminance(foreground);
  const second = relativeLuminance(background);
  const lighter = Math.max(first, second);
  const darker = Math.min(first, second);
  return (lighter + 0.05) / (darker + 0.05);
}

export const QR_VERIFY_MIN_CONTRAST = 3;

export function qrVerificationStatus(matches: boolean, foreground: string, background: string): "verified" | "warning" {
  return matches && contrastRatio(foreground, background) >= QR_VERIFY_MIN_CONTRAST ? "verified" : "warning";
}

export function qrDecodedMatches(payload: string, decoded: string) {
  return payload.length > 0 && decoded === payload;
}

export function verifyQrImageData(image: QrImageData, payload: string) {
  const decoded = decodeQrImageData(compositeQrImageDataOnWhite(image));
  return { decoded, matches: qrDecodedMatches(payload, decoded) };
}

export async function buildQrSvg(payload: string, design: QrSingleDesign, hasLogo: boolean, logoDataUrl?: string) {
  const effective = effectiveSingleDesign(design, hasLogo);
  const svg = await QRCode.toString(payload, {
    type: "svg",
    width: effective.size,
    margin: effective.margin,
    errorCorrectionLevel: effective.errorCorrection,
    color: { dark: effective.dark, light: effective.transparent ? "#0000" : effective.light },
  });
  if (!logoDataUrl) return svg;
  return embedLogoSvg(svg, logoDataUrl, effective.transparent ? "#ffffff" : effective.light);
}

function escapeXmlAttribute(value: string) {
  return value.replace(/&/gu, "&amp;").replace(/"/gu, "&quot;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
}

export function embedLogoSvg(svg: string, logoDataUrl: string, backdropColor: string) {
  const viewBox = /viewBox="([^"]+)"/u.exec(svg)?.[1]?.trim().split(/\s+/u).map(Number);
  if (!viewBox || viewBox.length !== 4 || !(viewBox[2] > 0) || !(viewBox[3] > 0)) return svg;
  const dimension = Math.min(viewBox[2], viewBox[3]);
  const box = dimension * 0.22;
  const x = viewBox[0] + (viewBox[2] - box) / 2;
  const y = viewBox[1] + (viewBox[3] - box) / 2;
  const padding = dimension * 0.025;
  const radius = dimension * 0.025;
  const overlay = `<rect x="${(x - padding).toFixed(3)}" y="${(y - padding).toFixed(3)}" width="${(box + padding * 2).toFixed(3)}" height="${(box + padding * 2).toFixed(3)}" rx="${radius.toFixed(3)}" fill="${escapeXmlAttribute(backdropColor)}"/>`
    + `<image href="${escapeXmlAttribute(logoDataUrl)}" x="${x.toFixed(3)}" y="${y.toFixed(3)}" width="${box.toFixed(3)}" height="${box.toFixed(3)}" preserveAspectRatio="xMidYMid slice"/>`;
  return svg.replace(/<\/svg>\s*$/u, `${overlay}</svg>\n`);
}

export function qrCardSuggestion(type: QrSingleType, fields: QrSingleFields, copy: QrCardCopy): QrCardContent {
  if (type === "wifi") {
    const lines = fields.wifiSsid.trim() ? [`${copy.ssidLabel} ${fields.wifiSsid.trim()}`] : [];
    if (fields.wifiPassword) lines.push(`${copy.passwordLabel} ${fields.wifiPassword}`);
    return { title: copy.wifiTitle, subtitle: lines.join(" · "), footer: copy.wifiFooter };
  }
  if (type === "vcard") {
    const name = fields.vcardFormattedName.trim() || [fields.vcardGivenName, fields.vcardFamilyName].map((value) => value.trim()).filter(Boolean).join(" ");
    const title = [name, fields.vcardTitle.trim()].filter(Boolean).join(" · ") || copy.genericTitle;
    const subtitle = [fields.vcardOrganization, fields.vcardPhone, fields.vcardEmail].map((value) => value.trim()).filter(Boolean).join(" · ");
    return { title, subtitle, footer: copy.vcardFooter };
  }
  if (type === "url") {
    let host = fields.url.trim();
    try { host = new URL(fields.url).host || host; } catch { /* Keep the raw text as the subtitle. */ }
    return { title: copy.urlTitle, subtitle: host, footer: copy.urlFooter };
  }
  if (type === "tel") return { title: copy.telTitle, subtitle: fields.telNumber.trim(), footer: copy.genericFooter };
  if (type === "sms") {
    return { title: copy.smsTitle, subtitle: [fields.smsNumber.trim(), fields.smsMessage.trim()].filter(Boolean).join(" · "), footer: copy.genericFooter };
  }
  if (type === "email") {
    return { title: copy.emailTitle, subtitle: [fields.emailAddress.trim(), fields.emailSubject.trim()].filter(Boolean).join(" · "), footer: copy.genericFooter };
  }
  return { title: copy.textTitle, subtitle: fields.text.trim().slice(0, 120), footer: copy.genericFooter };
}
