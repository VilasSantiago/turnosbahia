import { expect, it } from "vitest";
import { classifyEntry } from "@/modules/metrics/source";
import { comparison, percentage, planMix, reportRange } from "@/modules/metrics/summary";

const site="https://turnos.test";
it("atribuye la primera entrada por plataforma sin transmitir URL, búsquedas ni etiquetas libres",()=>{
  const source=(ref:string,params="")=>classifyEntry(site,ref,new URLSearchParams(params));
  expect(source("https://www.google.com.ar/search?q=nombre")).toBe("google");
  expect(source("https://l.instagram.com/redirect?to=local")).toBe("instagram");
  expect(source("https://instagram.com.example.test")).toBe("referral");
  expect(source("https://www.bing.com/")).toBe("bing");
  expect(source("https://wa.me/1234")).toBe("whatsapp");
  expect(source("https://t.co/ejemplo")).toBe("x");
  expect(source("https://l.facebook.com","utm_source=link")).toBe("facebook");
  expect(source("","utm_source=whatsapp")).toBe("whatsapp");
  expect(source("","utm_source=google&utm_medium=cpc")).toBe("ads");
  expect(source("","utm_source=qr")).toBe("qr");
  expect(source("","utm_source=persona@example.test")).toBe("campaign");
  expect(source("","utm_source=__proto__")).toBe("campaign");
  expect(source("")).toBe("direct");
  expect(source("invalido")).toBe("direct");
  expect(source(site+"/local","utm_source=instagram")).toBeNull();
});
it("respeta la fecha argentina, los últimos siete días y el período anterior",()=>{
  const now=new Date("2027-01-01T02:20:00.000Z");
  expect(reportRange("7",undefined,now)).toMatchObject({start:"2026-12-25",end:"2026-12-31",previous:"2026-12-18",days:7});
  expect(reportRange("1","2024-02-29",now)).toMatchObject({start:"2024-02-29",end:"2024-02-29",previous:"2024-02-28"});
  for(const end of ["2025-02-29","2028-01-01","invalid"])
    expect(reportRange("300",end,now)).toMatchObject({days:30,end:"2026-12-31"});
});
it("separa planes vigentes de locales sin plan y contempla denominadores vacíos",()=>{
  expect(planMix({free:5,pro:4,unlimited:1})).toEqual([
    {code:"free",count:5,share:50},{code:"pro",count:4,share:40},{code:"unlimited",count:1,share:10}]);
  expect(percentage(1,3)).toBe(33.3);
  expect(percentage(0,0)).toBeNull();
  expect(comparison(10,0)).toBeNull();
  expect(comparison(3,4)).toBe(-25);
});

it("completa días sin actividad y separa dos períodos sin contar dos veces el límite",async()=>{
  const {dailySeries,totals}=await import("@/modules/metrics/summary");
  const period=reportRange("7","2026-03-01",new Date("2026-03-01T15:00Z"));
  const {recent,prior}=dailySeries(period,[{day:"2026-02-23",count:2},{day:"2026-02-22",count:3}],[]);
  expect(recent).toHaveLength(7);
  expect(prior).toHaveLength(7);
  expect(recent.at(-1)?.day).toBe("2026-03-01");
  expect(totals(recent).signups).toBe(2);
  expect(totals(prior).signups).toBe(3);
  expect(totals(recent).online).toBe(0);
});

it("exige administrador con segundo factor al consultar las métricas",async()=>{
  const {authorizeMetrics}=await import("@/modules/metrics/businesses.repo");
  const admin={userId:"1",aal:"aal2" as const,platformRole:"platform_admin" as const,
    hasVerifiedTotpFactor:true,mfaState:"confirmed_enrolled" as const,mfaVerifiedAtUnixSec:Math.floor(Date.now()/1000)};
  expect(()=>authorizeMetrics({...admin,platformRole:"user"})).toThrow();
  expect(()=>authorizeMetrics({...admin,aal:"aal1"})).toThrow();
  expect(()=>authorizeMetrics({...admin,hasVerifiedTotpFactor:false})).toThrow();
  expect(authorizeMetrics(admin)).toEqual({userId:"1",aal:"aal2"});
});

it("arma enlaces para las campañas sin incorporar otras consultas o fragmentos",async()=>{
  const {campaignLink}=await import("@/modules/metrics/source");
  const url=campaignLink("https://turnos.test/local?token=secreto#section","instagram");
  expect(url).toBe("https://turnos.test/local?utm_source=instagram");
  expect(classifyEntry(site,"",new URL(url).searchParams)).toBe("instagram");
});

it("separa gastos en pesos y dólares y exige cotización para combinar importes",async()=>{
  const {expenseEstimate}=await import("@/modules/metrics/expenses");
  expect(expenseEstimate([{currency:"ARS",amount:"123,45"},{currency:"USD",amount:"2.50"}],"")).toEqual({
    ars:12345,usd:250,total:null});
  expect(expenseEstimate([{currency:"ARS",amount:"100"},{currency:"USD",amount:"2,25"}],"1250,50")?.total).toBe(291363);
  expect(expenseEstimate([{currency:"ARS",amount:"1.000,00"}],"")).toBeNull();
  expect(expenseEstimate([{currency:"USD",amount:"-3"}],"")).toBeNull();
  expect(expenseEstimate([{currency:"USD",amount:"1e5"}],"")).toBeNull();
  expect(expenseEstimate([{currency:"ARS",amount:"0"}],"")?.total).toBe(0);
});

it("separa reservas confirmadas y atendidas, y compara entradas por día y plataforma",async()=>{
  const {aggregate}=await import("@/modules/metrics/aggregate");
  const period=reportRange("7","2026-02-07",new Date("2026-02-08T12:00Z"));
  const report=aggregate({traffic:[
    {day:period.previous,channel:"qr",landing:"profile",hits:7},
    {day:period.start,channel:"direct",landing:"profile",hits:2},
    {day:period.end,channel:"instagram",landing:"directory",hits:8}],
    volume:[{day:period.start,confirmed:3,completed:1,gross:12000,completedValue:4000,confirmedValue:8000,
      minimum:2,booked:4,cancelled:1,absent:1,online:3}],
    activeShops:1,firstEntry:period.previous,expenses:[],expenseCount:0,ars:0,usd:0,converted:0},period);
  expect(report.visits).toBe(10);
  expect(report.priorVisits).toBe(7);
  expect(report.sources).toEqual([["instagram",8],["direct",2]]);
  expect(report.now.gross).toBe(12000);
  expect(report.days[0]?.booked).toBe(4);
  expect(report.days[1]?.visits).toBe(0);
  expect(report.days.at(-1)?.visits).toBe(8);
});

it("sincroniza los canales, destinos y gastos permitidos con las restricciones de PostgreSQL",async()=>{
  const {readFileSync}=await import("node:fs");
  const {channels,landings}=await import("@/modules/metrics/source");
  const {expenseCategories}=await import("@/modules/metrics/expenses");
  const migration=readFileSync("src/db/migrations/0024_platform_metrics.sql","utf8");
  for(const [field,keys] of [["channel",channels],["landing",landings],["category",expenseCategories]] as const){
    const values=migration.split(field+" IN (")[1]?.split(")")[0]?.match(/[a-z]+/g);
    expect(values?.sort()).toEqual(Object.keys(keys).sort());
  }
  expect(migration).not.toMatch(/client_name|client_email|client_phone|client_dni|GRANT SELECT/i);
});

it("distingue días sin cobertura, días medidos sin visitas y captura apagada",async()=>{
  const {aggregate}=await import("@/modules/metrics/aggregate");
  const period=reportRange("7","2026-12-27",new Date("2026-12-27T12:00Z"));
  const data={volume:[],activeShops:0,expenses:[],expenseCount:0,ars:0,usd:0,converted:0,
    firstEntry:period.end,traffic:[{day:period.end,channel:"qr" as const,landing:"profile" as const,hits:4}]};
  expect(aggregate(data,period,true).days.map(d=>d.visits)).toEqual([null,null,null,null,null,null,4]);
  const full={...data,firstEntry:period.start};
  expect(aggregate(full,period,true).days[1]?.visits).toBe(0);
  expect(aggregate(full,period,false).days[1]?.visits).toBeNull();
  expect(aggregate(full,period,false).days.at(-1)?.visits).toBe(4);
  expect(aggregate({...full,firstEntry:null,traffic:[]},period,true).days.every(d=>d.visits===null)).toBe(true);
});
