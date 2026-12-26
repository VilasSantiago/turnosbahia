import { randomUUID } from "node:crypto";
import Link from "next/link";
import { ChevronRight, Clock3 } from "lucide-react";
import { getRuntimeDb } from "@/db";
import { utcToLocalParts } from "@/lib/time";
import { parseDay, availabilityInput } from "@/modules/bookings/input";
import { available, type Profile, type Offer } from "@/modules/bookings/market";
import {Month} from "./month";
import {calendarMonth, monthSlots, moveDay} from "@/modules/bookings/month";
import { agendaDay,agendaMonth } from "@/modules/bookings/repo";
import {sandboxDeposit} from "@/modules/credits/repo";
import {connected} from "@/modules/payments/accounts";
import {paymentConfig} from "@/modules/payments/provider";
import { Confirm, QuoteForm } from "./confirm";
import "./public.css";

export type Query=Record<string,string|string[]|undefined>;
export const pair=(o:Offer)=>o.service+"."+o.professional;
export const money=(price:number)=>new Intl.NumberFormat("es-AR",{style:"currency",currency:"ARS",minimumFractionDigits:Number.isInteger(price)?0:2}).format(price);
export const amount=(offer:Offer)=>(offer.pricing==="starting_from"?"Desde ":"")+money(Number(offer.price));
export {moveDay};
export const dateLabel=(date:string)=>new Intl.DateTimeFormat("es-AR",{timeZone:"UTC",weekday:"long",day:"numeric",month:"long"}).format(new Date(date));
export const today=(shop:Profile)=>utcToLocalParts(new Date(),shop.timezone).date;

export async function Reservation({shop,query,agenda}: {shop:Profile;query:Query;agenda?:string}) {
  const offers=shop.offers.filter(s=>!agenda || s.professional===agenda);
  const selected=offers.find(s=>pair(s)===query.oferta);
  const min=today(shop);
  const max=moveDay(min,shop.advance);
  const requested=parseDay(query.fecha) ?? min;
  const date=agenda?requested:requested<min?min:requested>max?max:requested;
  const month=calendarMonth(date,min,max);
  const context:Record<string,string>=agenda?{agenda,vista:"calendario"}:{};
  const base=agenda?"":"/"+shop.slug;
  const back=base+"?"+new URLSearchParams({...context,fecha:date})+"#reservar";
  if (!offers.length) return <p className="bh-note">Todavía no hay servicios disponibles para reservar.</p>;
  if (!selected) return <section className="bh-stack" id="reservar">
    <h2>1. Elegí servicio y profesional</h2>
    {offers.map(o=><Link key={pair(o)} className="tb-offer"
      href={base+"?"+new URLSearchParams({...context,fecha:date,oferta:pair(o)})+"#reservar"}>
      <span><strong>{o.name}</strong> · {o.person}<br/><small>{o.duration} min · {amount(o)}</small>
        {o.description && <p>{o.description}</p>}</span><ChevronRight aria-hidden="true"/>
    </Link>)}
  </section>;
  const extras=query.extra?[query.extra].flat():[];
  const input=availabilityInput.safeParse({slug:shop.slug,professional:selected.professional,service:selected.service,extras,date});
  const [rows,deposit,checkout]=await Promise.all([
    !input.success?[]:agenda
      ?agendaDay(getRuntimeDb(),shop.slug,selected.professional,date).then(day=>[{date,day}])
      :agendaMonth(getRuntimeDb(),shop.slug,selected.professional,month.start,month.end),
    !agenda && input.success?sandboxDeposit(getRuntimeDb(),shop.slug,selected.service):null,
    !agenda && input.success && paymentConfig()?connected(getRuntimeDb(),shop.slug):false,
  ]);
  const day=rows.find(row=>row.date===date)?.day;
  const hours=day?.special??selected.weekly.filter(w=>w.day===new Date(date).getUTCDay());
  let result;
  try { if (day) result=available(shop,selected,day,date,extras,agenda?"manual_walkin":"online",deposit); }
  catch {result=undefined;}
  const minutes=new Set<string>(),repeated=new Set<string>();
  for (const slot of result?.slots ?? []) {
    if (minutes.has(slot.time)) repeated.add(slot.time);
    minutes.add(slot.time);
  }
  const slots=result?.slots.map(s=>({start:new Date(s.start).toISOString(),label:repeated.has(s.time)
    ?s.time+" UTC"+(s.offsetMinutes>=0?"+":"")+s.offsetMinutes/60:s.time}));
  const price=result?(result.pricing==="starting_from"?"Desde ":"")+money(result.price/100):"";
  const summary=selected.name+" con "+selected.person+" · "+price+" · "+dateLabel(date);
  const requestId=randomUUID();
  return <section id="reservar" className="bh-stack">
    <div className="bh-between"><h2>{selected.name} · {selected.person}</h2><Link href={back} className="bh-back">Cambiar servicio</Link></div>
    <QuoteForm key={requestId} action={base+"#reservar"} controls={<>
      {agenda && <><input type="hidden" name="vista" value="calendario"/><input type="hidden" name="agenda" value={agenda}/></>}
      <input type="hidden" name="oferta" value={pair(selected)}/>
      {selected.extras.length>0 && <fieldset><legend>Adicionales opcionales</legend>
        {selected.extras.map(a=><label className="tb-extra" key={a.id}>
          <input type="checkbox" name="extra" value={a.id} defaultChecked={extras.includes(a.id)}/>
          {a.name} · +{money(Number(a.price))} · +{a.duration} min</label>)}</fieldset>}
      {agenda?<div className="bh-row">
        <label>Fecha del turno<input name="fecha" type="date" required min={min} max={max} defaultValue={date}/></label>
        <button type="submit" className="bh-button">Consultar horarios</button>
      </div>:<>
        <input type="hidden" name="fecha" value={date}/>
        {selected.extras.length>0 && <button type="submit" className="bh-button bh-secondary">Actualizar horarios</button>}
      </>}
    </>}>
    {result && day && input.success && slots ? <>
      {!agenda && <Month month={month} date={date} counts={monthSlots(shop,selected,rows,extras)}
        base={base} service={pair(selected)} extras={extras} hours={hours}/>}
      <div className="tb-detail"><Clock3 aria-hidden="true" size={18}/>{agenda?dateLabel(date)+" · ":""}{result.duration} min · {price}</div>
      {result.deposit>0 && <p className="bh-note">Seña de prueba de {money(result.deposit/100)}. Para reservar, ingresá a Mis turnos con tu cuenta de prueba.</p>}
      {extras.length>0 && <p>Incluye {selected.extras.filter(a=>extras.includes(a.id)).map(a=>a.name).join(", ")}.</p>}
      {slots.length>0 ? <Confirm key={requestId} selection={{...input.data,requestId,price:result.price,
        duration:result.duration,occupied:result.occupied}} manual={!!agenda} checkout={checkout} summary={summary} deposit={result.deposit} cancellation={shop.cancellation}
        calendarEvent={{title:`${selected.name} · ${shop.name}`,location:[shop.address,shop.area,shop.city].filter(Boolean).join(", "),durationMinutes:result.duration}}
        at={slots.find(s=>s.start===query.hora)?.start} slots={slots}/> :
        <p role="status" className="bh-note">No hay horarios disponibles para esa fecha. Probá con otro día.</p>}
    </>:<p role="alert">Revisá la fecha y los adicionales seleccionados.</p>}
    </QuoteForm>
  </section>;
}
