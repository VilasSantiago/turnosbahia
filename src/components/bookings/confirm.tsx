"use client";

import Link from "next/link";
import { useState, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, CalendarCheck2 } from "lucide-react";
import type { BookingInput } from "@/modules/bookings/input";

// Una cotización solo vale para la fecha y los adicionales con los que se consultó.
export function QuoteForm({action,controls,children}:{action:string;controls:ReactNode;children:ReactNode}) {
  const [dirty,setDirty]=useState(false);
  return <>
    <form className="bh-stack" method="get" action={action} onChange={()=>setDirty(true)}>
      {controls}
    </form>
    {dirty?<p role="status" className="bh-note">Consultá los horarios para actualizar la selección.</p>:children}
  </>;
}

type Selection=Omit<BookingInput,"name"|"email"|"phone"|"dni"|"start">;

export function Confirm({selection,slots,at,manual,summary}:{
  selection:Selection; slots:{start:string;label:string}[]; at?:string; manual:boolean; summary:string;
}) {
  const [pending,setPending]=useState(false);
  const [error,setError]=useState("");
  const [replayed,setReplayed]=useState(false);
  const [done,setDone]=useState("");
  const [start,setStart]=useState(at ?? "");
  const router=useRouter();
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setError("");setPending(true);
    const data=Object.fromEntries(new FormData(event.currentTarget));
    try {
      const response=await fetch("/api/bookings",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({...selection,...data,manual})});
      const result=await response.json();
      if (response.ok && result.reference) {setReplayed(result.replayed===true);setDone(result.reference);}
      else setError(result.error || "No pudimos confirmar el turno.");
    } catch {
      setError("Se perdió la conexión. Volvé a confirmar con los mismos datos para consultar el resultado.");
    } finally {setPending(false);}
  }
  const time=slots.find(s=>s.start===start)?.label;
  if (done) return <section className="bh-stack" role="status">
    <h2><CheckCircle2 aria-hidden="true"/>{replayed?"Solicitud ya registrada":"Turno registrado"}</h2>
    {replayed && <p>Recuperamos el código original. Si el turno cambió, consultá su estado con el local.</p>}
    <p>{summary} · {time} h</p><p>Guardá el código de la reserva</p><strong>{done}</strong>
    {!manual && <Link href="/mi-turno" className="bh-button">Vincular a mis turnos</Link>}
    {manual && <button type="button" className="bh-button" onClick={()=>router.refresh()}>Actualizar calendario</button>}
  </section>;
  // El método POST impide que los datos personales lleguen a la URL incluso antes de la hidratación.
  return <form className="bh-stack" method="post" action="/api/bookings" onSubmit={submit}>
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
        <label>Correo electrónico<input type="email" autoComplete={manual?"off":"email"} name="email" maxLength={254} required/></label>
        <label>Teléfono<input type="tel" autoComplete={manual?"off":"tel"} name="phone" maxLength={32} required/></label>
      </div>
      <div className="bh-note"><strong>{summary} · {time} h</strong><br/>Sin seña. El pago se acuerda con el local.</div>
      <small>Usamos el DNI para identificar al cliente en este establecimiento. La reserva queda sujeta a disponibilidad hasta la confirmación.</small>
      <button type="submit" disabled={pending} className="bh-button"><CalendarCheck2 size={20} aria-hidden="true"/>
        {pending?"Confirmando…":manual?"Registrar turno":"Confirmar turno"}</button>
    </fieldset>}
    {error && <div role="alert" className="bh-stack"><p className="bh-error">{error}</p>
      <button className="bh-button bh-secondary" type="button" onClick={()=>router.refresh()}>Volver a consultar horarios</button></div>}
  </form>;
}
