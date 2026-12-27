import { escapeIcsText } from "../../work-calculator/workIcs.ts";
import type { PreflightLanguage } from "../types.ts";

export interface PreflightReminderIcsOptions {
  language: PreflightLanguage;
  toolName: string;
  canonicalUrl: string;
  frequency: "weekly" | "monthly" | "quarterly";
  startDate: string;
  time?: string;
  byDay?: string;
  byMonthDay?: number;
  now?: Date;
}

function icsUtcStamp(date: Date): string {
  const valid = Number.isFinite(date.getTime()) ? date : new Date(0);
  return valid.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

export function buildPreflightReminderIcs(options: PreflightReminderIcsOptions): string {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(options.startDate)) throw new RangeError("Invalid ICS start date");
  const time = options.time ?? "09:00";
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(time)) throw new RangeError("Invalid ICS start time");
  const cleanUrl = options.canonicalUrl.split(/[?#]/u)[0];
  if (!/^https?:\/\/[^\s]+$/iu.test(cleanUrl)) throw new RangeError("Invalid canonical URL");
  const toolName = options.toolName.trim();
  if (!toolName) throw new RangeError("Missing tool name");

  const rrule = options.frequency === "weekly"
    ? `FREQ=WEEKLY${options.byDay ? `;BYDAY=${options.byDay.replace(/[^A-Za-z0-9,]/gu, "")}` : ""}`
    : options.frequency === "monthly"
      ? `FREQ=MONTHLY${options.byMonthDay !== undefined ? `;BYMONTHDAY=${Math.max(1, Math.min(31, Math.trunc(options.byMonthDay)))}` : ""}`
      : "FREQ=MONTHLY;INTERVAL=3";

  const summary = options.language === "en"
    ? `${toolName} periodic check`
    : `${toolName} 정기 점검`;
  const description = options.language === "en"
    ? `${toolName}: ${cleanUrl}`
    : `${toolName} — ${cleanUrl}`;
  const uid = `worklazy-preflight-${options.frequency}-${cleanUrl.replace(/^https?:\/\//iu, "").replace(/[^A-Za-z0-9.-]/gu, "")}@worklazytools.local`;
  const dtstart = `${options.startDate.replaceAll("-", "")}T${time.replace(":", "")}00`;

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//WorklazyTools//PreSendCheck//EN",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${icsUtcStamp(options.now ?? new Date())}`,
    `DTSTART:${dtstart}`,
    `RRULE:${rrule}`,
    `SUMMARY:${escapeIcsText(summary)}`,
    `DESCRIPTION:${escapeIcsText(description)}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return `${lines.join("\r\n")}\r\n`;
}
