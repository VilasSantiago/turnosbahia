import { describe, expect, it } from "vitest";
import { dailyAvailability, resolveLocal, type DayInput } from "@/modules/availability/engine";

const instant = (hm: string) => Date.parse(`2026-12-17T${hm}:00-03:00`);
const base: DayInput = {
  date: "2026-12-17", timezone: "America/Argentina/Buenos_Aires", now: instant("07:00"),
  notice: 60, advance: 30, interval: 30,
  weekly: [{ day: 4, start: "09:00", end: "13:00" }, { day: 4, start: "16:00", end: "20:00" },
    { day: 5, start: "13:00", end: "16:00" }],
  busy: [], addons: [],
  service: { duration: 45, buffer: 0, price: "12000.54", pricing: "fixed", deposit: null },
};
function times(input: Partial<DayInput> = {}) {
  return dailyAvailability({ ...base, ...input }).slots.map(s => s.time);
}
const range = (a: string, b: string) => ({ start: instant(a), end: instant(b) });

describe("Disponibilidad diaria", () => {
  it("respeta el corte de mediodía, el día semanal y los extremos", () => {
    expect(times()).toEqual(["09:00","09:30","10:00","10:30","11:00","11:30","12:00",
      "16:00","16:30","17:00","17:30","18:00","18:30","19:00"]);
    expect(times({ date: "2026-12-19" })).toEqual([]);
  });
  it("una excepción reemplaza toda la jornada y un cierre no hereda horarios", () => {
    expect(times({ exception: [] })).toEqual([]);
    expect(times({ exception: [{ start:"11:15", end:"12:00" },{start:"14:20",end:"15:35"}] }))
      .toEqual(["11:15","14:20","14:50"]);
  });
  it("alinea al comienzo original tras unir ocupaciones contiguas o solapadas", () => {
    const busy = [range("10:05","10:37"), range("09:45","10:05"),range("10:15","10:40")];
    expect(times({ busy }).slice(0, 3)).toEqual(["09:00","11:00","11:30"]);
  });
  it("descarta solo retenciones vencidas, incluso sin cron", () => {
    const hold = { ...range("09:00","11:00"), holdExpiresAt: base.now };
    expect(times({busy:[hold]})[0]).toBe("09:00");
    expect(times({busy:[{...hold, holdExpiresAt: base.now + 1}]})[0]).toBe("11:00");
  });
  it("ocupa el margen aun si el servicio ya terminó y aplica precio y duración del profesional", () => {
    const day = dailyAvailability({ ...base, service: { ...base.service, buffer: 15, pricing: "starting_from",
      deposit: { type:"percentage", value:"12.50" } }, override: { duration: 30, price:"800.03" },
      addons: [{ duration:15, price:"0.01" }], busy:[range("09:45","10:00")] });
    expect(day).toMatchObject({ duration:45, occupied:60, price:80004, deposit:10001, pricing:"starting_from" });
    expect(day.slots[0]).toMatchObject({time:"10:00", start:instant("10:00"), end:instant("11:00")});
    expect(day.slots.map(s=>s.time)).not.toContain("12:30");
  });
  it("admite precio cero y nunca trata el override cero como ausente", () => {
    expect(dailyAvailability({...base,override:{price:"0.00"}}).price).toBe(0);
  });
  it("aplica el aviso mínimo al milisegundo, con grilla de 15 minutos", () => {
    expect(times({ now: instant("08:00"), interval:15 })[0]).toBe("09:00");
    expect(times({ now: instant("08:00")+1, interval:15 })[0]).toBe("09:15");
  });
  it("usa la fecha local y el último día inclusivo del horizonte", () => {
    const now = Date.parse("2026-12-17T01:30Z");
    expect(times({ now, advance:1 })).toHaveLength(14);
    expect(times({ now, advance:1, date:"2026-12-18" })).toEqual([]);
    expect(times({ now:instant("23:59"),date:"2026-12-16" })).toEqual([]);
  });
  it("termina exactamente a medianoche y respeta bloqueos de otro día", () => {
    const exception=[{start:"23:15",end:"24:00"}];
    expect(times({exception})).toEqual(["23:15"]);
    expect(times({exception,busy:[{start:instant("23:59"),end:instant("23:59")+3600000}]})).toEqual([]);
    expect(times({busy:[{start:instant("00:00")-60000,end:instant("09:01")}]})[0]).toBe("09:30");
  });
  it("maneja zonas de cuarto de hora y la fecha de fin de año", () => {
    expect(new Date(resolveLocal("2026-12-31","24:00","Asia/Kathmandu")).toISOString())
      .toBe("2026-12-31T18:15:00.000Z");
  });
  it("no inventa minutos al adelantar el reloj y no duplica instantes al atrasarlo", () => {
    const timezone = "America/New_York";
    const input = {...base, timezone, date:"2026-03-08", now:Date.parse("2026-03-07T18:00Z"),
      service:{...base.service,duration:30},exception:[{start:"01:00",end:"04:00"}]};
    expect(times(input)).toEqual(["01:00","01:30","03:00","03:30"]);
    expect(() => resolveLocal(input.date,"02:30",timezone)).toThrow();
    expect(() => resolveLocal("2026-11-01","01:00",timezone)).toThrow();
    const fall = dailyAvailability({...input,date:"2026-11-01",now:Date.parse("2026-10-31T18:00Z")}).slots;
    expect(fall.filter(s=>s.time==="01:30")).toHaveLength(2);
    expect(new Set(fall.map(s=>s.start)).size).toBe(fall.length);
  });
  it("rechaza entradas inconsistentes y evita bucles con intervalos inválidos", () => {
    for (const invalid of [{interval:0},{date:"2026-02-30"},{timezone:"Falsa/Zona"},
      {exception:[{start:"09:00",end:"11:00"},{start:"10:00",end:"12:00"}]},
      {busy:[range("10:00","09:00")]}, {service:{...base.service,price:"-1"}}]) {
      expect(() => times(invalid)).toThrow();
    }
  });
  it("coincide con un barrido minuto a minuto con cortes, bloqueos y retenciones", () => {
    const at = (minute: number) => instant("00:00") + minute * 60_000;
    const busy = Array.from({length:50}, (_,i) => ({
      start: at((i * 397) % 1440 - 5),
      end: at((i * 397) % 1440 + 2 + (i % 18)),
      holdExpiresAt: i % 3 === 0 ? base.now : undefined,
    }));
    for (const interval of [1,7,15,30,45,120]) {
      const expected: number[] = [];
      for (const [open,close] of [[540,780],[960,1200]] as const) {
        for (let minute=open; minute + 45 <= close; minute++) {
          if ((minute - open) % interval) continue;
          if (!busy.some(b => b.holdExpiresAt === undefined && b.start < at(minute+45) && at(minute) < b.end)) {
            expected.push(at(minute));
          }
        }
      }
      const result = dailyAvailability({...base,interval,busy});
      expect(result.slots.map(slot=>slot.start)).toEqual(expected);
    }
  });
  it("calcula seña fija en centavos y rechaza un monto superior al total", () => {
    const price = (value:string) => dailyAvailability({...base, service:{...base.service, deposit:{type:"fixed",value}}});
    expect(price("999.99").deposit).toBe(99999);
    expect(() => price("12001")).toThrow();
  });
});
