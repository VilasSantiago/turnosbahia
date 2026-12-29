"use client";

import { useState } from "react";
import type { Day } from "@/modules/metrics/summary";

const series={visits:"Entradas",booked:"En firme",created:"Reservas",signups:"Altas",completed:"Atenciones"} as const;
const label=(d:string)=>d.slice(5).split("-").reverse().join("/");
const fmt=(n:number)=>n.toLocaleString("es-AR");

export function Trend({rows,measured,booked}:{measured:boolean;booked:boolean;
  rows:(Pick<Day,"day"|"created"|"signups"|"completed">&{visits:number|null;booked:number})[]}){
  const [metric,setMetric]=useState<keyof typeof series>(measured?"visits":"created");
  const peak=Math.max(...rows.map(r=>r[metric]??0),1);
  const step=840/rows.length;
  const width=Math.min(step*.76,65);
  return <section className="bh-card mt-trend" aria-labelledby="trend-title">
    <div className="bh-between">
      <h2 id="trend-title">Actividad diaria</h2>
      <div className="mt-seg" role="group" aria-label="Serie del gráfico">
        {Object.entries(series).filter(([key])=>(key!=="visits" || measured) && (key!=="booked" || booked)).map(([key,name])=><button key={key} type="button" aria-pressed={metric===key}
          onClick={()=>setMetric(key as keyof typeof series)}>{name}</button>)}
      </div>
    </div>
    <p aria-live="polite">{series[metric]} · {fmt(rows.reduce((sum,r)=>sum+(r[metric]??0),0))} en el período</p>
    {metric==="booked" && <p>Confirmados y atendidos por fecha de creación.</p>}
    {metric==="visits" && rows.some(r=>r.visits===null) &&
      <p>Las fechas sin medición figuran como «Sin datos» en la tabla. El total incluye solo entradas registradas.</p>}
    {rows.some(r=>(r[metric]??0)>0)?<>
      <div className="mt-plot">
        <div className="mt-axis"><span>{fmt(peak)}</span><span>0</span></div>
        <svg viewBox="0 0 840 165" preserveAspectRatio="none" aria-hidden="true">
          {[1,55,110,164].map(y=><line key={y} x1="0" x2="840" y1={y} y2={y}/>)}
          {rows.map((r,i)=>{
            const value=r[metric];
            if(value===null)return null;
            const height=value*160/peak;
            return <rect key={r.day} x={step*i+(step-width)/2} y={164-height} width={width}
              height={height} rx={Math.min(width/4,5)}>
              <title>{label(r.day)+" · "+fmt(value)}</title>
            </rect>;
          })}
        </svg>
      </div>
      <div className="mt-dates">{rows.filter((_,i)=>i===0 || i===rows.length-1 ||
        (rows.length>6 && i===Math.floor(rows.length/2))).map(r=><span key={r.day}>{label(r.day)}</span>)}</div>
    </>:<p className="mt-blank">Sin registros para esta serie. Probá con un período más amplio.</p>}
    <details>
      <summary>Ver datos por día</summary>
      <div className="mt-scroll" tabIndex={0} role="region" aria-label="Actividad por día">
        <table>
          <thead><tr><th>Día</th>{measured && <th>Entradas</th>}{booked && <th>En firme</th>}<th>Reservas</th><th>Altas</th><th>Atenciones</th></tr></thead>
          <tbody>{[...rows].reverse().map(r=><tr key={r.day}><th scope="row">{label(r.day)}</th>
            {measured && <td>{r.visits===null?"Sin datos":fmt(r.visits)}</td>}{booked && <td>{fmt(r.booked)}</td>}<td>{fmt(r.created)}</td><td>{fmt(r.signups)}</td><td>{fmt(r.completed)}</td></tr>)}</tbody>
        </table>
      </div>
    </details>
  </section>;
}
