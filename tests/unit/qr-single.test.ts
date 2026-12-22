import assert from "node:assert/strict";
import test from "node:test";

import {
  buildQrSvg,
  buildSingleQrPayload,
  contrastRatio,
  DEFAULT_QR_SINGLE_FIELDS,
  effectiveSingleDesign,
  embedLogoSvg,
  qrCardSuggestion,
  qrDecodedMatches,
  qrSingleErrorKey,
  qrVerificationStatus,
  QR_SINGLE_TYPES,
  verifyQrImageData,
  type QrCardCopy,
  type QrSingleDesign,
  type QrSingleFields,
} from "../../src/features/qr-studio/qrSingle.ts";
import { QrBulkError } from "../../src/features/qr-studio/qrBulk.ts";

const fields = (overrides: Partial<QrSingleFields> = {}): QrSingleFields => ({ ...DEFAULT_QR_SINGLE_FIELDS, ...overrides });

const design: QrSingleDesign = {
  size: 320,
  dark: "#111118",
  light: "#ffffff",
  transparent: false,
  margin: 3,
  errorCorrection: "H",
};

test("single QR payloads cover all seven types and escape vCard values including TITLE", () => {
  assert.equal(QR_SINGLE_TYPES.length, 7);
  assert.equal(buildSingleQrPayload("url", fields({ url: "https://worklazy.net/ko" })), "https://worklazy.net/ko");
  assert.equal(buildSingleQrPayload("text", fields({ text: "한글\n둘째 줄" })), "한글\n둘째 줄");
  assert.equal(buildSingleQrPayload("wifi", fields({ wifiSsid: "회사;망", wifiSecurity: "WPA", wifiPassword: "비밀:암호", wifiHidden: true })), "WIFI:T:WPA;S:회사\\;망;P:비밀\\:암호;H:true;;");
  assert.equal(buildSingleQrPayload("wifi", fields({ wifiSsid: "open", wifiSecurity: "nopass" })), "WIFI:T:nopass;S:open;P:;H:false;;");
  assert.equal(buildSingleQrPayload("tel", fields({ telNumber: "+82-10-1234-5678" })), "tel:+82-10-1234-5678");
  assert.equal(buildSingleQrPayload("sms", fields({ smsNumber: "01012345678", smsMessage: "안녕" })), "SMSTO:01012345678:안녕");
  assert.equal(buildSingleQrPayload("email", fields({ emailAddress: "team@example.com", emailSubject: "회의 & 점검", emailBody: "본문" })),
    "mailto:team@example.com?subject=%ED%9A%8C%EC%9D%98%20%26%20%EC%A0%90%EA%B2%80&body=%EB%B3%B8%EB%AC%B8");
  assert.equal(buildSingleQrPayload("vcard", fields({
    vcardFormattedName: "김한글; 담당",
    vcardFamilyName: "김",
    vcardGivenName: "한글",
    vcardTitle: "개발, 리드",
    vcardOrganization: "워크레이지",
    vcardPhone: "+82-10-1234-5678",
    vcardEmail: "qr@example.com",
    vcardUrl: "https://worklazy.net/",
  })), [
    "BEGIN:VCARD",
    "VERSION:3.0",
    "N:김;한글;;;",
    "FN:김한글\\; 담당",
    "ORG:워크레이지",
    "TITLE:개발\\, 리드",
    "TEL:+82-10-1234-5678",
    "EMAIL:qr@example.com",
    "URL:https://worklazy.net/",
    "END:VCARD",
  ].join("\r\n"));
});

test("QR bulk error codes map to friendly locale keys instead of raw codes", () => {
  assert.equal(qrSingleErrorKey(new QrBulkError("EMPTY_VALUE")), "empty");
  assert.equal(qrSingleErrorKey(new QrBulkError("INVALID_URL")), "invalidUrl");
  assert.equal(qrSingleErrorKey(new QrBulkError("INVALID_EMAIL")), "invalidEmail");
  assert.equal(qrSingleErrorKey(new QrBulkError("INVALID_WIFI_SECURITY")), "invalidWifiSecurity");
  assert.equal(qrSingleErrorKey(new Error("The amount of data is too big")), "tooLong");
  assert.equal(qrSingleErrorKey(new Error("other")), "generic");
  assert.throws(() => buildSingleQrPayload("url", fields({ url: "not-a-url" })), (error: unknown) => error instanceof QrBulkError && error.code === "INVALID_URL");
  assert.throws(() => buildSingleQrPayload("email", fields({ emailAddress: "missing-at" })), (error: unknown) => error instanceof QrBulkError && error.code === "INVALID_EMAIL");
  assert.throws(() => buildSingleQrPayload("sms", fields({ smsNumber: "" })), (error: unknown) => error instanceof QrBulkError && error.code === "EMPTY_VALUE");
});

test("effective design enforces error correction H and minimum two modules with a logo", () => {
  const withLogo = effectiveSingleDesign({ ...design, margin: 0, errorCorrection: "L" }, true);
  assert.equal(withLogo.errorCorrection, "H");
  assert.equal(withLogo.margin, 2);
  const withoutLogo = effectiveSingleDesign({ ...design, margin: 0, errorCorrection: "Q" }, false);
  assert.equal(withoutLogo.errorCorrection, "Q");
  assert.equal(withoutLogo.margin, 0);
});

test("contrast helper computes WCAG relative luminance ratios", () => {
  assert.ok(Math.abs(contrastRatio("#000000", "#ffffff") - 21) < 0.001);
  assert.ok(Math.abs(contrastRatio("#ffffff", "#ffffff") - 1) < 0.001);
  assert.ok(Math.abs(contrastRatio("#111118", "#ffffff") - 18.7) < 0.5);
});

test("low contrast QR read-back is warned even when decoding succeeds", () => {
  assert.ok(contrastRatio("#cccccc", "#ffffff") < 3);
  assert.equal(qrVerificationStatus(true, "#cccccc", "#ffffff"), "warning");
  assert.equal(qrVerificationStatus(false, "#111118", "#ffffff"), "warning");
  assert.equal(qrVerificationStatus(true, "#111118", "#ffffff"), "verified");
});

test("verification helper rejects blank data and requires an exact payload match", () => {
  const width = 48;
  const height = 48;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const result = verifyQrImageData({ data, width, height }, "https://worklazy.net/");
  assert.equal(result.matches, false);
  assert.equal(result.decoded, "");
  assert.equal(qrDecodedMatches("abc", "abc"), true);
  assert.equal(qrDecodedMatches("abc", "abd"), false);
  assert.equal(qrDecodedMatches("", ""), false);
});

test("SVG output supports opaque, transparent and embedded logo overlays", async () => {
  const opaque = await buildQrSvg("https://worklazy.net/", design, false);
  assert.match(opaque, /<svg[^>]+viewBox="0 0 \d+ \d+"/u);
  assert.match(opaque, /fill="#ffffff"/u);
  const transparent = await buildQrSvg("https://worklazy.net/", { ...design, transparent: true }, false);
  assert.match(transparent, /<svg /u);
  assert.doesNotMatch(transparent, /fill="#ffffff"/u);
  const logoData = "data:image/png;base64,AAAA";
  const withLogo = embedLogoSvg(opaque, logoData, "#ffffff");
  assert.match(withLogo, /<rect [^>]+rx=/u);
  assert.match(withLogo, new RegExp(`<image href="${logoData}"`, "u"));
});

test("card defaults compose Wi-Fi, contact and URL copy from the structured fields", () => {
  const copy: QrCardCopy = {
    wifiTitle: "Free Wi-Fi",
    wifiFooter: "Scan to connect",
    vcardFooter: "Scan to save",
    urlTitle: "Visit our site",
    urlFooter: "Scan to visit",
    telTitle: "Call us",
    smsTitle: "Text us",
    emailTitle: "Email us",
    textTitle: "Scan",
    genericFooter: "Scan to view",
    genericTitle: "Info card",
    ssidLabel: "Wi-Fi",
    passwordLabel: "Password",
  };
  const wifi = qrCardSuggestion("wifi", fields({ wifiSsid: "Shop_WiFi", wifiPassword: "secret123" }), copy);
  assert.deepEqual(wifi, { title: "Free Wi-Fi", subtitle: "Wi-Fi Shop_WiFi · Password secret123", footer: "Scan to connect" });
  const vcard = qrCardSuggestion("vcard", fields({
    vcardFormattedName: "김한글", vcardTitle: "매니저", vcardOrganization: "워크레이지", vcardPhone: "010-1234-5678", vcardEmail: "qr@example.com",
  }), copy);
  assert.equal(vcard.title, "김한글 · 매니저");
  assert.equal(vcard.subtitle, "워크레이지 · 010-1234-5678 · qr@example.com");
  const url = qrCardSuggestion("url", fields({ url: "https://worklazy.net/ko/tools" }), copy);
  assert.equal(url.title, "Visit our site");
  assert.equal(url.subtitle, "worklazy.net");
  assert.equal(qrCardSuggestion("tel", fields({ telNumber: "02-000-0000" }), copy).subtitle, "02-000-0000");
  assert.equal(qrCardSuggestion("text", fields({ text: "안내" }), copy).footer, "Scan to view");
});
