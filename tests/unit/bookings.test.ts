import { describe, expect, it } from "vitest";
import { bookingInput, filters, availabilityInput, parseDay, normalizeDni } from "@/modules/bookings/input";
import { available, type Offer } from "@/modules/bookings/market";

const id = "81485cd3-a29b-467f-997a-fdcda6da2c3f";
const data = {
  slug:"estudio-norte", professional:id, service:id, date:"2026-12-23", extras:["1"],
  requestId:id, start:"2026-12-23T13:00:00.000Z", name:"  Ana Pérez ", dni:"35.124.456",
  email:"ANA@example.test", phone:"+54 291 555 4321", price:125000, duration:40, occupied:50,
};
describe("Reserva y directorio",()=>{
  it("normaliza sin crear identidades verificadas",()=>{
    expect(bookingInput.parse(data)).toMatchObject({dni:"35124456",name:"Ana Pérez",email:"ana@example.test"});
    expect(normalizeDni("1.234.567")).toBe("1234567");
  });
  it.each([{dni:"abcd12345678"},{dni:"123456"},{extras:["1","1"]},{extras:["-2"]},
    {source:"manual_walkin"},{slug:"admin"},{slug:"mi-turno"},{start:"ayer"},{requestId:"x"},
    {date:"2026-02-30"},{email:"a b"},{phone:"123"},{price:0.1},{duration:0}])("rechaza %j",patch=>{
      expect(bookingInput.safeParse({...data,...patch}).success).toBe(false);
    });
  it("acota búsquedas y fechas",()=>{
    expect(filters.parse({q:"  Corte "})).toMatchObject({q:"Corte",page:1});
    expect(filters.safeParse({page:"-3"}).success).toBe(false);
    expect(parseDay("2026-12-23")).toBe("2026-12-23");
    expect(parseDay("2026-13-23")).toBeUndefined();
    expect(availabilityInput.safeParse({...data,name:"personal"}).success).toBe(false);
  });
  it("reserva manual sin aviso previo, sin ofrecer horas pasadas, ocupadas o fuera de grilla",()=>{
    const offer:Offer={professional:id,service:id,person:"Eva",name:"Corte",description:null,
      price:"1000.00",pricing:"fixed",buffer:0,duration:30,extras:[],weekly:[{day:3,start:"10:00",end:"12:00"}]};
    const rules={timezone:"America/Argentina/Buenos_Aires",advance:30,notice:60,interval:30};
    const day={now:Date.parse("2026-12-23T13:05Z"),special:null,
      busy:[{start:Date.parse("2026-12-23T14:00Z"),end:Date.parse("2026-12-23T14:30Z")}]};
    expect(available(rules,offer,day,data.date,[],"manual_walkin").slots.map(s=>s.time)).toEqual(["10:30","11:30"]);
    expect(available(rules,offer,day,data.date,[]).slots.map(s=>s.time)).toEqual(["11:30"]);
  });
  it("descarta adicionales ajenos y respeta el margen y la ocupación real",()=>{
    const offer:Offer = {professional:id,service:id,person:"Ana",name:"Corte",pricing:"fixed",
      price:"1000.00",duration:30,buffer:10,description:null,extras:[{id:"1",name:"Lavado",price:"250.00",duration:10}],
      weekly:[{day:3,start:"10:00",end:"12:00"}]};
    const args = {timezone:"America/Argentina/Buenos_Aires",notice:0,advance:30,interval:30};
    const day = {now:Date.parse("2026-12-22T13:00Z"),busy:[{start:Date.parse("2026-12-23T13:50Z"),
      end:Date.parse("2026-12-23T14:00Z")}],special:null};
    const result=available(args,offer,day,data.date,["1"]);
    expect(result).toMatchObject({price:125000,duration:40,occupied:50,deposit:0});
    expect(result.slots.map(s=>s.time)).toEqual(["10:00","11:00"]);
    expect(()=>available(args,offer,day,data.date,["2"])).toThrow();
    expect(available(args,offer,{...day,special:[]},data.date,[]).slots).toHaveLength(0);
  });
});
