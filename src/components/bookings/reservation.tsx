import { randomUUID } from "node:crypto";
import Link from "next/link";
import { ChevronRight, Clock3 } from "lucide-react";
import { getRuntimeDb } from "@/db";
import { utcToLocalParts } from "@/lib/time";
import { parseDay, availabilityInput } from "@/modules/bookings/input";
import { available, type Profile, type Offer } from "@/modules/bookings/market";
import { agendaDay } from "@/modules/bookings/repo";
import {sandboxDeposit} from "@/modules/credits/repo";
import {connected} from "@/modules/payments/accounts";
import {paymentConfig} from "@/modules/payments/provider";
import { Confirm, QuoteForm } from "./confirm";
import "./public.css";

export type Query=Record<string,string|string[]|undefined>;
export const pair=(o:Offer)=>o.service+"."+o.professional;
export const money=(price:number)=>new Intl.NumberFormat("es-AR",{style:"currency",currency:"ARS",minimumFractionDigits:Number.isInteger(price)?0:2}).format(price);
export const amount=(offer:Offer)=>(offer.pricing==="starting_from"?"Desde ":"")+money(Number(offer.price));
export const moveDay=(date:string,days:number)=>new Date(Date.parse(date)+days*86400000).toISOString().slice(0,10);
export const dateLabel=(date:string)=>new Intl.DateTimeFormat("es-AR",{timeZone:"UTC",weekday:"long",day:"numeric",month:"long"}).format(new Date(date));
export const today=(shop:Profile)=>utcToLocalParts(new Date(),shop.timezone).date;

export async function Reservation({shop,query,agenda}: {shop:Profile;query:Query;agenda?:string}) {
  const offers=shop.offers.filter(s=>!agenda || s.professional===agenda);
  const selected=offers.find(s=>pair(s)===query.oferta);
  const min=today(shop);
  const date=parseDay(query.fecha) ?? min;
  const max=moveDay(min,shop.advance);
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
  const [day,deposit,checkout]=await Promise.all([
    input.success?agendaDay(getRuntimeDb(),shop.slug,selected.professional,date):null,
    !agenda && input.success?sandboxDeposit(getRuntimeDb(),shop.slug,selected.service):null,
    !agenda && input.success && paymentConfig()?connected(getRuntimeDb(),shop.slug):false,
  ]);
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
      <div className="bh-row">
        <label>Fecha del turno<input name="fecha" type="date" required min={min} max={max} defaultValue={date}/></label>
        <button type="submit" className="bh-button">Consultar horarios</button>
      </div>
    </>}>
    {result && day && input.success && slots ? <>
      <div className="tb-detail"><Clock3 aria-hidden="true" size={18}/>{dateLabel(date)} · {result.duration} min · {price}</div>
      {result.deposit>0 && <p className="bh-note">Seña de prueba de {money(result.deposit/100)}. Para reservar, ingresá a Mis turnos con tu cuenta de prueba.</p>}
      {extras.length>0 && <p>Incluye {selected.extras.filter(a=>extras.includes(a.id)).map(a=>a.name).join(", ")}.</p>}
      {slots.length>0 ? <Confirm key={requestId} selection={{...input.data,requestId,price:result.price,
        duration:result.duration,occupied:result.occupied}} manual={!!agenda} checkout={checkout} summary={summary} deposit={result.deposit} cancellation={shop.cancellation}
        at={slots.find(s=>s.start===query.hora)?.start} slots={slots}/> :
        <p role="status" className="bh-note">No hay horarios disponibles para esa fecha. Probá con otro día.</p>}
    </>:<p role="alert">Revisá la fecha y los adicionales seleccionados.</p>}
    </QuoteForm>
  </section>;
}
