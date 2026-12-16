import { TZDate } from "@date-fns/tz";
import { format } from "date-fns";

export const DEFAULT_TIMEZONE = "America/Argentina/Buenos_Aires";

const DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_REGEX = /^(\d{2}):(\d{2})$/;

export function isValidIanaTimeZone(timeZone: string): boolean {
  if (!timeZone || typeof timeZone !== "string") {
    return false;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

function assertValidTimeZone(timeZone: string): void {
  if (!isValidIanaTimeZone(timeZone)) {
    throw new Error(`Zona horaria IANA inválida: ${timeZone}`);
  }
}

export function localDateTimeToUtc(
  dateStr: string,
  timeStr: string,
  timeZone: string = DEFAULT_TIMEZONE,
): Date {
  assertValidTimeZone(timeZone);

  const dateMatch = DATE_REGEX.exec(dateStr);
  const timeMatch = TIME_REGEX.exec(timeStr);
  if (!dateMatch || !timeMatch) {
    throw new Error(`Fecha u hora inválida: ${dateStr} ${timeStr}`);
  }

  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    throw new Error(`Componentes fuera de rango: ${dateStr} ${timeStr}`);
  }

  // Verificar que el día existe realmente en el calendario (evita 2026-02-31 → marzo)
  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    throw new Error(`Fecha de calendario inexistente: ${dateStr}`);
  }

  const zoned = new TZDate(year, month - 1, day, hour, minute, 0, 0, timeZone);
  return new Date(zoned.getTime());
}

export interface LocalDateTimeParts {
  date: string;
  time: string;
  dayOfWeek: number; // 0 = domingo .. 6 = sábado
}

export function utcToLocalParts(
  utcDate: Date,
  timeZone: string = DEFAULT_TIMEZONE,
): LocalDateTimeParts {
  assertValidTimeZone(timeZone);
  if (Number.isNaN(utcDate.getTime())) {
    throw new Error("Instante UTC inválido");
  }

  const zoned = new TZDate(utcDate.getTime(), timeZone);
  return {
    date: format(zoned, "yyyy-MM-dd"),
    time: format(zoned, "HH:mm"),
    dayOfWeek: zoned.getDay(),
  };
}

export function getLocalMonthBoundsUtc(
  year: number,
  month: number,
  timeZone: string = DEFAULT_TIMEZONE,
): { startUtc: Date; endUtc: Date } {
  assertValidTimeZone(timeZone);
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error(`Mes inválido: ${year}-${month}`);
  }

  const startStr = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-01`;
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const endStr = `${String(nextYear).padStart(4, "0")}-${String(nextMonth).padStart(2, "0")}-01`;

  return {
    startUtc: localDateTimeToUtc(startStr, "00:00", timeZone),
    endUtc: localDateTimeToUtc(endStr, "00:00", timeZone),
  };
}
