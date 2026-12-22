import { addIsoDays } from "./workDate.ts";

export interface VacationIcsEntry {
  date: string;
  units: 1 | 0.5;
}

export interface VacationIcsOptions {
  now?: Date;
  summaryFull?: string;
  summaryHalf?: string;
  description?: string;
}

export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");
}

function icsDate(date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new RangeError("Invalid ICS date");
  return date.replaceAll("-", "");
}

function icsTimestamp(date: Date): string {
  const valid = Number.isFinite(date.getTime()) ? date : new Date(0);
  return valid.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

export function buildVacationIcs(entries: VacationIcsEntry[], options: VacationIcsOptions = {}): string {
  const stamp = icsTimestamp(options.now ?? new Date());
  const summaryFull = options.summaryFull ?? "Annual leave (full day)";
  const summaryHalf = options.summaryHalf ?? "Annual leave (half day)";
  const description = options.description ?? "Vacation leave plan generated locally in WorklazyTools";
  const sorted = [...entries].sort((a, b) => a.date.localeCompare(b.date) || a.units - b.units);
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//WorklazyTools//WorkCalculator//EN",
    "CALSCALE:GREGORIAN",
  ];
  sorted.forEach((entry, index) => {
    const start = icsDate(entry.date);
    const end = icsDate(addIsoDays(entry.date, 1));
    const summary = entry.units === 0.5 ? summaryHalf : summaryFull;
    lines.push(
      "BEGIN:VEVENT",
      `UID:worklazytools-vacation-${start}-${index}@worklazytools.local`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${start}`,
      `DTEND;VALUE=DATE:${end}`,
      `SUMMARY:${escapeIcsText(summary)}`,
      `DESCRIPTION:${escapeIcsText(description)}`,
      "END:VEVENT",
    );
  });
  lines.push("END:VCALENDAR");
  return `${lines.join("\r\n")}\r\n`;
}
