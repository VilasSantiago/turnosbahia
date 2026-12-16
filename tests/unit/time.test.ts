import { describe, expect, it } from "vitest";
import {
  DEFAULT_TIMEZONE,
  getLocalMonthBoundsUtc,
  isValidIanaTimeZone,
  localDateTimeToUtc,
  utcToLocalParts,
} from "@/lib/time";

describe("utilidades de zona horaria IANA ↔ UTC", () => {
  it("usa America/Argentina/Buenos_Aires como zona por defecto y valida IANA", () => {
    expect(DEFAULT_TIMEZONE).toBe("America/Argentina/Buenos_Aires");
    expect(isValidIanaTimeZone("America/Argentina/Buenos_Aires")).toBe(true);
    expect(isValidIanaTimeZone("America/New_York")).toBe(true);
    expect(isValidIanaTimeZone("Not/A_Zone")).toBe(false);
    expect(isValidIanaTimeZone("")).toBe(false);
  });

  it("convierte fecha y hora local de Bahía Blanca (UTC-3) a instante UTC exacto", () => {
    const utc = localDateTimeToUtc("2026-12-15", "09:00", DEFAULT_TIMEZONE);
    expect(utc.toISOString()).toBe("2026-12-15T12:00:00.000Z");
  });

  it("maneja correctamente el cruce de medianoche UTC", () => {
    const utc = localDateTimeToUtc("2026-12-15", "22:30", DEFAULT_TIMEZONE);
    expect(utc.toISOString()).toBe("2026-12-16T01:30:00.000Z");

    const local = utcToLocalParts(utc, DEFAULT_TIMEZONE);
    expect(local).toEqual({
      date: "2026-12-15",
      time: "22:30",
      dayOfWeek: 2, // Martes 2026-12-15
    });
  });

  it("calcula límites de mes calendario local en UTC para cómputo de cupos", () => {
    const bounds = getLocalMonthBoundsUtc(2026, 12, DEFAULT_TIMEZONE);
    expect(bounds.startUtc.toISOString()).toBe("2026-12-01T03:00:00.000Z");
    expect(bounds.endUtc.toISOString()).toBe("2027-01-01T03:00:00.000Z");
  });

  it("respeta zonas horarias con DST para expansión geográfica futura", () => {
    const winter = localDateTimeToUtc("2026-01-15", "09:00", "America/New_York");
    const summer = localDateTimeToUtc("2026-07-15", "09:00", "America/New_York");
    expect(winter.toISOString()).toBe("2026-01-15T14:00:00.000Z"); // EST UTC-5
    expect(summer.toISOString()).toBe("2026-07-15T13:00:00.000Z"); // EDT UTC-4
  });

  it("rechaza fechas u horas malformadas", () => {
    expect(() =>
      localDateTimeToUtc("2026-13-45", "09:00", DEFAULT_TIMEZONE),
    ).toThrow();
    expect(() =>
      localDateTimeToUtc("2026-12-15", "25:99", DEFAULT_TIMEZONE),
    ).toThrow();
  });
});
