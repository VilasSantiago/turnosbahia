import { tzOffset } from "@date-fns/tz";
import { isValidIanaTimeZone } from "@/lib/time";

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
export type Shift = { start: string; end: string };
export type Busy = { start: number; end: number; holdExpiresAt?: number };
export type DayInput = {
  date: string; timezone: string; now: number; notice: number; advance: number; interval: number;
  weekly: Array<Shift & { day: number }>;
  /** Ausente usa la semana, [] cierra el día, cualquier otro valor reemplaza la jornada. */
  exception?: Shift[];
  busy: Busy[];
  service: {
    duration: number; buffer: number; price: string; pricing: "fixed" | "starting_from";
    deposit: { type: "fixed" | "percentage"; value: string } | null;
  };
  override?: { duration?: number | null; price?: string | null };
  addons: Array<{ duration: number; price: string }>;
};

function check(value: boolean): asserts value {
  if (!value) throw new RangeError("Configuración de agenda inválida.");
}

function integer(n: number, min = 0) {
  check(Number.isSafeInteger(n) && n >= min);
  return n;
}

export function cents(input: string) {
  check(/^\d{1,10}(?:\.\d{1,2})?$/.test(input));
  const [units, fraction = ""] = input.split(".");
  return Number(units) * 100 + Number(fraction.padEnd(2, "0"));
}

function quote({ service, override, addons }: DayInput) {
  const price = integer(addons.reduce((sum, extra) => sum + cents(extra.price), cents(override?.price ?? service.price)));
  const duration = integer(addons.reduce((sum, extra) => sum + integer(extra.duration),
    integer(override?.duration ?? service.duration, 1)), 1);
  const occupied = integer(duration + integer(service.buffer), 1);
  let deposit = 0;
  if (service.deposit) {
    const amount = cents(service.deposit.value);
    check(amount > 0);
    if (service.deposit.type === "percentage") {
      check(amount <= 10_000);
      // Porcentaje en puntos base. Redondear una sola vez, al centavo más cercano.
      deposit = Number((BigInt(price) * BigInt(amount) + 5000n) / 10000n);
    } else deposit = amount;
    check(deposit > 0 && deposit <= price);
  }
  return { price, deposit, duration, occupied, pricing: service.pricing };
}

function dayNumber(date: string) {
  const ms = Date.parse(date + "T00:00:00Z");
  check(Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === date);
  return ms;
}

function minuteOfDay(time: string) {
  check(/^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/.test(time));
  return Number(time.slice(0,2)) * 60 + Number(time.slice(3));
}

function clock(zone: string, date: string) {
  check(isValidIanaTimeZone(zone));
  const midnight = dayNumber(date);
  const offset = (ms: number) => tzOffset(zone, new Date(ms)) * MINUTE;
  const offsets = [...new Set([offset(midnight - DAY), offset(midnight), offset(midnight + 2 * DAY)])];
  function instants(minute: number) {
    const wall = midnight + minute * MINUTE;
    return offsets.map(delta => wall - delta).filter(ms => ms + offset(ms) === wall);
  }
  return { midnight, offsets, offset, instants };
}

/** Para bloqueos manuales se exige un instante inequívoco. Nunca normalizar una hora inexistente. */
export function resolveLocal(date: string, time: string, zone: string) {
  const matches = clock(zone, date).instants(minuteOfDay(time));
  if (matches.length !== 1) throw new RangeError("La hora no existe o se repite en esta zona horaria.");
  return matches[0]!;
}

function mergeIntervals(intervals: Busy[]) {
  const merged: Busy[] = [];
  for (const {start, end} of intervals.sort((a,b) => a.start - b.start)) {
    const tail = merged.at(-1);
    if (tail && tail.end >= start) tail.end = Math.max(tail.end, end);
    else merged.push({ start, end });
  }
  return merged;
}

export function dailyAvailability(input: DayInput) {
  const { now, interval, notice, advance, date, timezone } = input;
  integer(interval, 1);
  integer(advance);
  integer(notice);
  check(Number.isFinite(now));
  const { midnight, offsets, offset, instants } = clock(timezone, date);
  const details = quote(input);
  const slots: { start: number; end: number; time: string; offsetMinutes: number }[] = [];
  const today = Math.floor((now + offset(now)) / DAY) * DAY;
  if (midnight < today || midnight > today + advance * DAY) return { ...details, slots };

  const weekday = new Date(midnight).getUTCDay();
  const shifts = (input.exception ?? input.weekly.filter(s => s.day === weekday))
    .map(s => ({ start: minuteOfDay(s.start), end: minuteOfDay(s.end) }))
    .sort((a,b) => a.start - b.start);
  const busy = mergeIntervals(input.busy.filter(b => {
    check(Number.isFinite(b.start) && Number.isFinite(b.end) && b.start < b.end);
    check(b.holdExpiresAt === undefined || Number.isFinite(b.holdExpiresAt));
    return b.holdExpiresAt === undefined || b.holdExpiresAt > now;
  }));
  const earliest = now + notice * MINUTE;
  let previousEnd = 0;
  for (const shift of shifts) {
    check(shift.start >= previousEnd && shift.end > shift.start);
    previousEnd = shift.end;
    // En días con cambio de huso una misma hora puede tener cero o dos instantes.
    // Reconstruir las franjas reales solo en esos días, respetando los cortes locales.
    const ranges = offsets.length === 1
      ? [{ start: midnight + shift.start * MINUTE - offsets[0]!, end: midnight + shift.end * MINUTE - offsets[0]! }]
      : mergeIntervals(Array.from({ length: shift.end - shift.start }, (_, i) =>
          instants(shift.start + i).map(start => ({ start, end: start + MINUTE }))).flat());
    for (const range of ranges) {
      let cursor = 0;
      const step = offsets.length===1 ? interval * MINUTE : MINUTE;
      for (let start = range.start; start + details.occupied * MINUTE <= range.end; start += step) {
        const delta = offsets.length === 1 ? offsets[0]! : offset(start);
        const minute = (start + delta - midnight) / MINUTE;
        if (start < earliest || (minute - shift.start) % interval !== 0) continue;
        const end = start + details.occupied * MINUTE;
        while (cursor < busy.length && busy[cursor]!.end <= start) cursor++;
        if (cursor < busy.length && busy[cursor]!.start < end) continue;
        slots.push({ start, end, time: new Date(start + delta).toISOString().slice(11,16), offsetMinutes: delta / MINUTE });
      }
    }
  }
  return { ...details, slots: slots.sort((a,b) => a.start - b.start) };
}
