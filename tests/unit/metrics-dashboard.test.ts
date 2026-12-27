import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Dashboard } from "@/components/metrics/dashboard";
import { reportRange } from "@/modules/metrics/summary";

it("el panel distingue operaciones simuladas, planes y eventos, sin datos personales",()=>{
  const period=reportRange("7","2026-02-07",new Date("2026-02-08T12:00:00Z"));
  const data={metrics:null,page:1,
    network:{approved:100,pending:1,rejected:1,suspended:0,unpaid:0,due:0,free:60,pro:30,unlimited:10},
    categories:[{name:"Consultorios",count:20}],
    registrations:[{day:period.end,count:4}],
    events:[{day:period.end,online:10,manual:4,completed:6,clientCancelled:1,shopCancelled:1,
      absent:1,rescheduled:0,testPayments:1,testRevenue:15000}],
  };
  const html=renderToStaticMarkup(createElement(Dashboard,{data,period}));
  for(const text of ["60 %","30 %","10 %","Consultorios","Recaudación real","Importe simulado",
    "ARS 15.000","Sin cobros","Reservas creadas","14 en el período"])expect(html).toContain(text);
  expect(html).toContain("<title>07/02 · 14</title>");
  expect(html).not.toMatch(/Infinity|NaN/);
});

it("sin datos evita porcentajes ficticios y divisiones por cero",()=>{
  const data={metrics:null,page:1,network:{approved:0,pending:0,rejected:0,suspended:0,unpaid:0,due:0,free:0,pro:0,unlimited:0},
    categories:[],registrations:[],events:[]};
  const html=renderToStaticMarkup(createElement(Dashboard,{data,period:reportRange("1")}));
  expect(html).toContain("Todavía no hay planes vigentes.");
  expect(html).toContain("Sin registros para esta serie.");
  expect(html).not.toMatch(/Infinity|NaN/);
});
