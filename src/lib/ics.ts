function escapeIcsText(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replace(/\r\n?|\n/g, "\\n")
    .replaceAll(";", "\\;")
    .replaceAll(",", "\\,");
}

function formatUtcTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    date.getUTCFullYear() +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    "T" +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    "Z"
  );
}

export interface BookingIcsInput {
  readonly uid: string;
  readonly summary: string;
  readonly startsAtIso: string;
  readonly durationMinutes: number;
  readonly location?: string;
  readonly description?: string;
}

/**
 * Genera un archivo iCalendar (RFC 5545) 100 % local para Google Calendar / Apple Calendar.
 */
export function buildBookingIcs(input: BookingIcsInput, now = new Date()): string {
  const start = new Date(input.startsAtIso);
  if (Number.isNaN(start.getTime())) {
    throw new RangeError("Fecha de inicio inválida para archivo .ics");
  }
  if (!Number.isSafeInteger(input.durationMinutes) || input.durationMinutes < 1 || input.durationMinutes > 1440) {
    throw new RangeError("Duración inválida para archivo .ics");
  }
  const durationMs = input.durationMinutes * 60_000;
  const end = new Date(start.getTime() + durationMs);
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Turnos Bahia//Reserva//ES",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${escapeIcsText(input.uid)}@turnosbahia`,
    `DTSTAMP:${formatUtcTimestamp(now)}`,
    `DTSTART:${formatUtcTimestamp(start)}`,
    `DTEND:${formatUtcTimestamp(end)}`,
    `SUMMARY:${escapeIcsText(input.summary)}`,
  ];
  if (input.location) {
    lines.push(`LOCATION:${escapeIcsText(input.location)}`);
  }
  if (input.description) {
    lines.push(`DESCRIPTION:${escapeIcsText(input.description)}`);
  }
  lines.push("END:VEVENT", "END:VCALENDAR", "");
  return lines.join("\r\n");
}
