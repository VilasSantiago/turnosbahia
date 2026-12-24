import {describe,expect,it} from "vitest";
import {calendarMonth,monthSlots} from "@/modules/bookings/month";
import type {Offer} from "@/modules/bookings/market";

const rules={timezone:"America/Argentina/Buenos_Aires",advance:45,interval:30,notice:0};
const offer:Offer={service:"s",professional:"p",person:"Ana",name:"Corte",description:null,
  pricing:"fixed",price:"1200",duration:30,buffer:0,extras:[{id:"1",name:"Extra",duration:30,price:"10"}],
  weekly:[{day:1,start:"09:00",end:"10:00"}]};
const now=Date.parse("2026-12-01T03:00Z");
const row={now,special:null,busy:[]};

describe("calendario público",()=>{
  it("respeta año bisiesto, lunes inicial, ventana y cambio de año",()=>{
    const feb=calendarMonth("2028-02-15","2028-02-10","2028-02-29");
    expect(feb.days).toHaveLength(29);
    expect(feb.padding).toBe(1);
    expect([feb.start,feb.end,feb.previous,feb.next]).toEqual(["2028-02-10","2028-02-29",null,null]);
    expect(calendarMonth("2026-12-22","2026-12-22","2027-01-07").next).toBe("2027-01-01");
    expect(calendarMonth("2027-01-02","2026-12-22","2027-01-07").previous).toBe("2026-12-31");
  });
  it("distingue excepciones, cierres, ocupación y la duración de adicionales",()=>{
    const days=[
      {date:"2026-12-07",day:row},
      {date:"2026-12-14",day:{...row,special:[]}},
      {date:"2026-12-15",day:{...row,special:[{start:"08:00",end:"08:30"}]}},
      {date:"2026-12-21",day:{...row,busy:[{start:Date.parse("2026-12-21T12:00Z"),end:Date.parse("2026-12-21T13:00Z")}]}}
    ];
    expect(monthSlots(rules,offer,days,[])).toEqual({"2026-12-07":2,"2026-12-14":0,"2026-12-15":1,"2026-12-21":0});
    expect(monthSlots(rules,offer,days,["1"])["2026-12-15"]).toBe(0);
  });
});
