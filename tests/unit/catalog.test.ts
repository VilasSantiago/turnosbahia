import { describe, expect, it } from "vitest";
import { commandSchema, parseCatalogForm } from "@/modules/catalog/commands";

const scope = { establishmentId:"1", professionalId:"2" };
const service = { ...scope, op:"service", name:"Corte", price:"18000,50",
  duration:"30", buffer:"10", pricing:"fixed", depositType:"none", active:"true" };
const check = (patch: object) => commandSchema.safeParse({...service,...patch}).success;
describe("Edición del catálogo", () => {
  it("normaliza precios en ARS y distingue cero de un valor no informado", () => {
    expect(commandSchema.parse(service)).toMatchObject({price:"18000.50",active:true,professionalId:2n});
    expect(commandSchema.parse({...scope,op:"assignment",serviceId:"4",price:"0",duration:"",active:"false"}))
      .toMatchObject({price:"0",duration:null,active:false});
  });
  it.each([{price:"-1"},{price:"25.558"},{price:"1e4"},{duration:"0"},{duration:"1440"},
    {buffer:"-5"},{actor:"owner"},{id:"2"},{active:"yes"},{establishmentId:"9223372036854775808"}])
    ("rechaza un comando inválido %j", (patch) => { expect(check(patch)).toBe(false); });
  it("respeta el mínimo de 5 y máximo de 120 minutos del perfil del local", () => {
    const settings = { ...scope, op:"settings", version:"8", notice:"0", advance:"365" };
    for (const interval of ["5","120"]) {
      expect(commandSchema.safeParse({...settings,interval}).success).toBe(true);
    }
    for (const interval of ["0","1","4","121"]) {
      expect(commandSchema.safeParse({...settings,interval}).success).toBe(false);
    }
  });
  it("exige aceptación, monto positivo, porcentaje válido y seña fija dentro del total", () => {
    const deposit = {depositType:"percentage",deposit:"30"};
    expect(check(deposit)).toBe(false);
    expect(check({...deposit,consent:"yes"})).toBe(true);
    expect(check({...deposit,consent:"yes",deposit:"100.01"})).toBe(false);
    expect(check({...deposit,consent:"yes",depositType:"fixed",deposit:"19000"})).toBe(false);
    expect(check({...deposit,consent:"yes",deposit:"0"})).toBe(false);
  });
  it("acepta franjas contiguas e impide solapamientos y cierres accidentales", () => {
    const form = new FormData();
    for (const [key,value] of Object.entries({...scope,op:"exception",date:"2027-02-01",mode:"special"}))
      form.append(key,value);
    expect(() => parseCatalogForm(form)).toThrow();
    form.append("start","09:00"); form.append("end","12:00");
    form.append("start","12:00"); form.append("end","24:00");
    expect(parseCatalogForm(form)).toMatchObject({ranges:[{start:"09:00",end:"12:00"},{start:"12:00",end:"24:00"}]});
    form.append("start","11:00");form.append("end","11:45");
    expect(() => parseCatalogForm(form)).toThrow();
    form.set("mode","closed");
    expect(() => parseCatalogForm(form)).toThrow();
  });
});
