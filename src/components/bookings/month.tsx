import Link from "next/link";
import {ChevronLeft,ChevronRight} from "lucide-react";
import type {calendarMonth} from "@/modules/bookings/month";

const monthLabel=new Intl.DateTimeFormat("es-AR",{month:"long",year:"numeric",timeZone:"UTC"});
const fullDate=new Intl.DateTimeFormat("es-AR",{dateStyle:"full",timeZone:"UTC"});

export function Month({month,date,counts,base,service,extras,hours}:{
  month:ReturnType<typeof calendarMonth>;date:string;counts:Record<string,number>;base:string;
  service:string;extras:string[];hours:{start:string;end:string}[];
}){
  function href(day:string){
    const params=new URLSearchParams({oferta:service,fecha:day});
    for(const id of extras)params.append("extra",id);
    return base+"?"+params+"#fechas";
  }
  const total=month.days.filter(d=>counts[d]).length;
  return <section id="fechas" className="tb-month" aria-label="Calendario de turnos">
    <div className="tb-month-nav">
      {month.previous?<Link href={href(month.previous)} prefetch={false} aria-label="Mes anterior"><ChevronLeft/></Link>:<span/>}
      <h3>{monthLabel.format(new Date(date))}</h3>
      {month.next?<Link href={href(month.next)} prefetch={false} aria-label="Mes siguiente"><ChevronRight/></Link>:<span/>}
    </div>
    <div className="tb-days">
      {["Lu","Ma","Mi","Ju","Vi","Sá","Do"].map(d=><small key={d} aria-hidden="true">{d}</small>)}
      {month.days.map((d,i)=>{
        const count=counts[d];
        const selected=d===date;
        const style=i===0?{gridColumnStart:month.padding+1}:undefined;
        const label=fullDate.format(new Date(d))+", "+(count?count+(count===1?" horario disponible":" horarios disponibles"):
          count===undefined?"fuera del plazo de reserva":"sin horarios disponibles");
        const n=Number(d.slice(-2));
        return count!==undefined?<Link data-open={count>0} key={d} href={href(d)} aria-label={label} prefetch={false} style={style}
          aria-current={selected?"date":undefined}>{n}</Link>:
          <span key={d} style={style} aria-current={selected?"date":undefined}>
            <span aria-hidden="true">{n}</span><span className="sr-only">{label}</span></span>;
      })}
    </div>
    <div className="tb-month-key"><span aria-hidden="true"/> {total? "Días con turnos disponibles":"Sin turnos libres este mes"}</div>
    <p><strong>{fullDate.format(new Date(date))}</strong><br/>
      {hours.length?"Atención de "+hours.map(h=>h.start+" a "+h.end).join(" y de ")+" h":"Sin atención este día"}</p>
  </section>;
}
