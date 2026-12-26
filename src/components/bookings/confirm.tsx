"use client";

import Link from "next/link";
import Form from "next/form";
import { useState, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, CalendarCheck2, CalendarPlus, Check, Copy } from "lucide-react";
import { buildBookingIcs } from "@/lib/ics";
import type { BookingInput } from "@/modules/bookings/input";

// Una cotización solo vale para la fecha y los adicionales con los que se consultó.
export function QuoteForm({action,controls,children}:{action:string;controls:ReactNode;children:ReactNode}) {
  const [dirty,setDirty]=useState(false);
  return <>
    <Form className="bh-stack" prefetch={false} action={action} onChange={()=>setDirty(true)}>
      {controls}
    </Form>
    {dirty?<p role="status" className="bh-note">Consultá los horarios para actualizar la selección.</p>:children}
  </>;
}

type Selection=Omit<BookingInput,"name"|"email"|"phone"|"dni"|"start">;

export function Confirm({selection,slots,at,manual,summary,checkout=false,deposit=0,cancellation,calendarEvent}:{
  selection:Selection; slots:{start:string;label:string}[]; at?:string; manual:boolean; summary:string;checkout?:boolean;deposit?:number;cancellation?:number;
  calendarEvent?:{title:string;location?:string;durationMinutes:number};
}) {
  const [pending,setPending]=useState(false);
  const [error,setError]=useState("");
  const [replayed,setReplayed]=useState(false);
  const [done,setDone]=useState("");
  const [copied,setCopied]=useState(false);
  const [redeem,setRedeem]=useState(false);
  const [start,setStart]=useState(at ?? "");
  const router=useRouter();
  async function copyCode() {
    if (!done) return;
    try {
      await navigator.clipboard.writeText(done);
      setCopied(true);
      window.setTimeout(()=>setCopied(false),2500);
    } catch {
      setCopied(false);
    }
  }
  function downloadIcs() {
    if (!done || !start || !calendarEvent) return;
    const ics=buildBookingIcs({
      uid:done,
      summary:calendarEvent.title,
      startsAtIso:start,
      durationMinutes:calendarEvent.durationMinutes,
      location:calendarEvent.location,
      description:`Código de reserva: ${done}\nGestioná tu turno en /mi-turno`,
    });
    const blob=new Blob([ics],{type:"text/calendar;charset=utf-8"});
    const href=URL.createObjectURL(blob);
    const a=document.createElement("a");
    a.href=href;
    a.download=`turno-${done.slice(0,8)}.ics`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(href);
  }
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setError("");setPending(true);
    const data=Object.fromEntries(new FormData(event.currentTarget));
    try {
      const response=await fetch(deposit?"/api/portal":"/api/bookings",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify(deposit?{action:"deposit",booking:{...selection,...data,deposit,...(checkout && !redeem?{mode:"checkout"}:{})}}:{...selection,...data,manual})});
      const result=await response.json();
      if(response.ok && result.checkout){
        window.location.assign(result.checkout);
        return;
      }
      if (response.ok && result.reference) {setReplayed(result.replayed===true);setDone(result.reference);}
      else setError(result.message || result.error || "No pudimos confirmar el turno.");
    } catch {
      setError("Se perdió la conexión. Volvé a confirmar con los mismos datos para consultar el resultado.");
    } finally {setPending(false);}
  }
  const time=slots.find(s=>s.start===start)?.label;
  if (done) return <section className="bh-stack" role="status">
    <h2><CheckCircle2 aria-hidden="true"/>{replayed?"Solicitud ya registrada":"Turno registrado"}</h2>
    {replayed && <p>Recuperamos el código original. Si el turno cambió, consultá su estado con el local.</p>}
    <p>{summary} · {time} h</p><p>Guardá el código de la reserva</p><strong translate="no">{done}</strong>
    <div className="bh-row">
      <button type="button" className="bh-button bh-secondary" onClick={()=>void copyCode()}>
        {copied?<Check size={17} aria-hidden="true"/>:<Copy size={17} aria-hidden="true"/>}
        {copied?"Código copiado":"Copiar código"}
      </button>
      {calendarEvent && start && <button type="button" className="bh-button bh-secondary" onClick={downloadIcs}>
        <CalendarPlus size={17} aria-hidden="true"/>Agregar al calendario (.ics)
      </button>}
    </div>
    {!manual && <Link href={deposit?"/mi-turno":"/mi-turno?turno="+encodeURIComponent(done)} className="bh-button">{deposit?"Ver mis turnos":"Vincular a mis turnos"}</Link>}
    {manual && <button type="button" className="bh-button" onClick={()=>router.refresh()}>Actualizar calendario</button>}
  </section>;
  // El método POST impide que los datos personales lleguen a la URL incluso antes de la hidratación.
  return <form className="bh-stack" method="post" action={deposit?"/api/portal":"/api/bookings"} onSubmit={submit}>
    <fieldset disabled={pending} className="bh-stack">
      <legend className="tb-legend">2. Elegí el horario</legend>
      <div className="tb-slots">{slots.map(s=><label key={s.start}>
        <input type="radio" required name="start" value={s.start} checked={start===s.start} onChange={()=>setStart(s.start)}/>
        <span>{s.label}</span>
      </label>)}</div>
    </fieldset>
    {time && <fieldset disabled={pending} className="bh-stack">
      <legend className="tb-legend">3. {manual?"Datos del cliente":"Completá tus datos"}</legend>
      <div className="tb-pair">
        <label>Nombre y apellido<input name="name" autoComplete={manual?"off":"name"} minLength={2} maxLength={100} required/></label>
        <label>DNI<input name="dni" inputMode="numeric" autoComplete="off" placeholder="Sin puntos" pattern="[0-9]{7,8}" maxLength={8} required/></label>
        <label>Correo electrónico<input type="email" spellCheck={false} autoComplete={manual?"off":"email"} name="email" maxLength={254} required/></label>
        <label>Teléfono<input type="tel" autoComplete={manual?"off":"tel"} name="phone" maxLength={32} required/></label>
      </div>
      <div className="bh-note"><strong>{summary} · {time} h</strong><br/>
        {deposit?<>Seña de prueba de {new Intl.NumberFormat("es-AR",{style:"currency",currency:"ARS"}).format(deposit/100)} · Sin cobro real</>:
          "Sin seña. El pago se acuerda con el local."}</div>
      {deposit>0 && <>
        <p>Usá datos ficticios y el correo @example.com verificado en <Link href="/mi-turno">Mis turnos</Link>.</p>
        <label>Cómo cubrir la seña
          <select value={redeem?"credit":"simulate"} onChange={e=>setRedeem(e.target.value==="credit")}>
            <option value="simulate">{checkout?"Mercado Pago de prueba · 15 minutos":"Simular un pago"}</option>
            <option value="credit">Usar un crédito del local</option>
          </select>
        </label>
        {redeem && <label>Código de crédito<input name="code" placeholder="TB-XXXX-XXXX" required autoComplete="off"
          autoCapitalize="characters" minLength={12} maxLength={16} spellCheck={false}/></label>}
        <label className="bh-check"><input key={redeem?"redeem":"pay"} type="checkbox" required name="consent" value="p3-local-v1"/>
          Acepto que no hay reembolso en dinero. Si cancelo con al menos {cancellation} h de anticipación o cancela el local,
          recibo un crédito por 30 días que cubre toda la próxima seña en este local, incluso si aumenta.
          Si usé un crédito, recupero el mismo con su vencimiento original. Fuera de plazo pierdo la seña.
        </label>
      </>}
      <small>Usamos el DNI para identificar al cliente en este establecimiento. La reserva queda sujeta a disponibilidad hasta la confirmación.</small>
      <button type="submit" disabled={pending} className="bh-button"><CalendarCheck2 size={20} aria-hidden="true"/>
        {pending?"Confirmando…":manual?"Registrar turno":checkout && deposit && !redeem?"Ir al pago de prueba":"Confirmar turno"}</button>
    </fieldset>}
    {error && <div role="alert" className="bh-stack"><p className="bh-error">{error}</p>
      <button className="bh-button bh-secondary" type="button" onClick={()=>router.refresh()}>Volver a consultar horarios</button></div>}
  </form>;
}
