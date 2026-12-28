const encoder = new TextEncoder();

export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");
}

export function foldIcsLine(line: string, maxOctets = 75): string {
  const parts: string[] = [];
  let current = "";
  let currentOctets = 0;
  let limit = maxOctets;
  for (const ch of line) {
    const octets = encoder.encode(ch).byteLength;
    if (currentOctets + octets > limit && current.length > 0) {
      parts.push(current);
      current = "";
      currentOctets = 0;
      limit = maxOctets - 1;
    }
    current += ch;
    currentOctets += octets;
  }
  parts.push(current);
  return parts.join("\r\n ");
}

export function formatIcsUtcTimestamp(date: Date): string {
  if (!Number.isFinite(date.getTime())) throw new RangeError("Invalid ICS timestamp");
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function assertIcsDate(isoDate: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) throw new RangeError(`Invalid ICS date: ${isoDate}`);
  const [year, month, day] = isoDate.split("-").map(Number);
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month - 1, day);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new RangeError(`Invalid ICS date: ${isoDate}`);
  }
}

export function formatIcsAllDayDate(isoDate: string): string {
  assertIcsDate(isoDate);
  return isoDate.replaceAll("-", "");
}

export function formatIcsAllDayProperty(name: "DTSTART" | "DTEND", isoDate: string): string {
  return `${name};VALUE=DATE:${formatIcsAllDayDate(isoDate)}`;
}

export function joinIcsLines(lines: readonly string[]): string {
  return `${lines.map((line) => foldIcsLine(line)).join("\r\n")}\r\n`;
}
