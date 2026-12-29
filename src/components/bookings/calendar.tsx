import Form from "next/form";
import { PanelLink } from "@/components/management/panel-link";
import { z } from "zod";
import { CalendarDays } from "lucide-react";
import { getRuntimeDb } from "@/db";
import { utcToLocalParts } from "@/lib/time";
import { calendar, customers } from "@/modules/bookings/calendar";
import { manageBooking } from "@/modules/bookings/actions";
import { parseDay } from "@/modules/bookings/input";
import { profile } from "@/modules/bookings/repo";
import type { AccountIdentity } from "@/modules/identity/rbac";
import type { Workspace } from "@/modules/catalog/repo";
import { MutationForm, Submit } from "@/components/management/forms";
import { dateLabel, money, moveDay, Reservation, type Query } from "./reservation";

type Props={user:AccountIdentity;view:Workspace;query:Query};
const statuses:Record<string,string>={confirmed:"Confirmado",cancelled_by_professional:"Cancelado por el local",
  cancelled_by_client:"Cancelado por el cliente",completed:"Atendido",no_show:"Ausente",expired:"Vencido",pending_payment:"En espera"};

function Entry({entry:b,manage=false}:{entry:Awaited<ReturnType<typeof calendar>>["rows"][number];manage?:boolean}) {
  return <article className="bh-stack">
    <div className="bh-between"><h3>{b.time} h · {b.name}</h3><span className="bh-tag">{statuses[b.status]}</span></div>
    <div><strong>{b.service}{b.extras && " + "+b.extras} · {b.pricing==="starting_from" && "Desde "}{money(Number(b.total))}</strong>
      <p>{b.person} · {b.duration} min{b.buffer>0 && " + "+b.buffer+" min de margen"} · {b.source==="online"?"Web":"Manual"}</p>
      <p>{b.email} · {b.phone}</p></div>
    {manage && b.status==="confirmed" && !b.canCancel && !b.finished && <p>En curso. Al terminar podés registrar asistencia o ausencia.</p>}
    {manage && b.status==="confirmed" && (b.canCancel || b.finished) && <MutationForm action={manageBooking}>
      <input type="hidden" name="booking" value={b.ref}/>
      <div className="bh-row">
        {b.finished && <><Submit value="completed">Marcar atendido</Submit><Submit secondary value="no_show">Marcar ausente</Submit></>}
        {b.canCancel && <details><summary>Cancelar turno</summary>
          <p>El horario se liberará y se generará un aviso para el cliente.</p>
          <Submit secondary value="cancelled_by_professional">Confirmar cancelación</Submit>
        </details>}
      </div>
    </MutationForm>}
  </article>;
}

export async function Calendar({view,user,query}:Props) {
  const todayStr=utcToLocalParts(new Date(view.now),view.shop.timezone).date;
  const tomorrowStr=moveDay(todayStr,1);
  const date=parseDay(query.fecha)??todayStr;
  const week=query.periodo==="semana";
  const upcomingOnly=query.filtro==="proximos";
  const agenda=view.selected.publicId;
  const span=week?7:1;
  const link=(opts:{fecha?:string;periodo?:"dia"|"semana";filtro?:string})=>{
    const p=new URLSearchParams({vista:"calendario",agenda,periodo:opts.periodo??(week?"semana":"dia"),fecha:opts.fecha??date});
    const f=opts.filtro===undefined?(upcomingOnly?"proximos":""):opts.filtro;
    if(f)p.set("filtro",f);
    return "?"+p.toString();
  };
  const nav=(step:number)=>link({fecha:moveDay(date,span*step)});
  const [{rows,quota},shop]=await Promise.all([calendar(getRuntimeDb(),user,view,date,week),
    view.selected.isActive ? profile(getRuntimeDb(),view.shop.slug):null]);
  const visible=upcomingOnly?rows.filter(b=>b.status==="confirmed" && !b.finished):rows;
  return <>
    <section className="bh-card bh-stack tb-calendar">
      <div className="bh-between"><h2><CalendarDays aria-hidden="true" size={20}/>Calendario</h2>
        {quota && <span className="bh-tag">Este mes · {quota.used} / {quota.cap??"sin límite"}</span>}</div>
      <div className="bh-row" role="group" aria-label="Accesos rápidos de agenda">
        <PanelLink className={date===todayStr && !week?"bh-tag bh-pill-on":"bh-tag"} href={link({fecha:todayStr,periodo:"dia"})}>Hoy</PanelLink>
        <PanelLink className={date===tomorrowStr && !week?"bh-tag bh-pill-on":"bh-tag"} href={link({fecha:tomorrowStr,periodo:"dia"})}>Mañana</PanelLink>
        <PanelLink className={week?"bh-tag bh-pill-on":"bh-tag"} href={link({fecha:todayStr,periodo:"semana"})}>Esta semana</PanelLink>
        <PanelLink className={upcomingOnly?"bh-tag bh-pill-on":"bh-tag"} href={link({filtro:upcomingOnly?"":"proximos"})}>
          {upcomingOnly?"Mostrando solo próximos":"Solo próximos"}
        </PanelLink>
      </div>
      <Form action="" prefetch={false} className="bh-row">
        <input type="hidden" name="agenda" value={agenda}/><input type="hidden" name="vista" value="calendario"/>
        {upcomingOnly && <input type="hidden" name="filtro" value="proximos"/>}
        <label>Desde<input name="fecha" type="date" defaultValue={date} required/></label>
        <label>Vista<select name="periodo" defaultValue={week?"semana":"dia"}><option value="dia">Día</option><option value="semana">Semana</option></select></label>
        <button className="bh-button">Ver agenda</button>
      </Form>
      <nav className="bh-between" aria-label="Fechas">
        <PanelLink className="bh-back" href={nav(-1)}>Anterior</PanelLink>
        <PanelLink className="bh-back" href={link({fecha:todayStr,periodo:"dia",filtro:""})}>Hoy</PanelLink>
        <PanelLink className="bh-back" href={nav(1)}>Siguiente</PanelLink>
      </nav>
      {Array.from({length:span},(_,i)=>moveDay(date,i)).map(day=>{
        const entries=visible.filter(b=>b.day===day);
        return <section key={day}><h3>{dateLabel(day)}{week && entries.length>0 && <small> · {entries.length} {entries.length===1?"turno":"turnos"}</small>}</h3>
          {entries.length?entries.map(b=><Entry entry={b} key={b.ref} manage/>):<p>{upcomingOnly?"Sin próximos turnos confirmados para este día.":"Sin turnos para este día."}</p>}
        </section>;
      })}
    </section>
    <section className="bh-card bh-stack">
      <h2>Cargar turno manual</h2>
      {shop?<Reservation shop={shop} agenda={agenda} query={query}/>:<p>Para cargar turnos necesitás una agenda activa y un local publicado.</p>}
    </section>
  </>;
}

export async function Customers({view,user,query}:Props) {
  const client=z.uuid().safeParse(query.cliente).data;
  const page=typeof query.pagina==="string" && /^[1-9]\d{0,4}$/.test(query.pagina)?Number(query.pagina):1;
  const {list,history,more}=await customers(getRuntimeDb(),user,view,client,page);
  const current=client?list[0]:undefined;
  const base="?vista=clientes&agenda="+view.selected.publicId;
  const nav=base+(client?"&cliente="+client:"")+"&pagina=";
  return <section className="bh-card bh-stack tb-calendar">
    <h2>Clientes del local</h2>
    {client && <PanelLink href={base} className="bh-back">Volver al listado</PanelLink>}
    {!list.length && <p>No hay clientes para mostrar.</p>}
    {!client && list.map(c=><PanelLink className="tb-offer" href={base+"&cliente="+c.ref} key={c.ref}>
      {c.name}<span className="bh-tag">{c.blocked?"Bloqueado":"Ver ficha"}</span>
    </PanelLink>)}
    {current && <>
      <h3>{current.name}</h3>
      <MutationForm key={current.ref+current.version} action={manageBooking}>
        <input type="hidden" name="client" value={current.ref}/><input type="hidden" name="version" value={current.version}/>
        <label>Notas privadas<textarea name="notes" rows={3} maxLength={1000} defaultValue={current.notes}/></label>
        <small>Solo para la gestión de turnos. Evitá datos sensibles.</small>
        <label className="tb-extra"><input type="checkbox" name="blocked" value="yes" defaultChecked={current.blocked}/>Bloquear nuevas reservas en este local</label>
        <Submit>Guardar ficha</Submit>
      </MutationForm>
      <h2>Historial de turnos</h2>
      <small>Agrupados por DNI declarado. Los datos de contacto de cada turno pueden variar y no están verificados.</small>
      {history.map(b=><div key={b.ref}><h3>{dateLabel(b.day)} · {b.day.slice(0,4)}</h3><Entry entry={b}/></div>)}
    </>}
    <nav className="bh-between" aria-label="Páginas">
      {page>1 && <PanelLink className="bh-back" href={nav+(page-1)}>Anterior</PanelLink>}
      {more && <PanelLink className="bh-back" href={nav+(page+1)}>Siguiente</PanelLink>}
    </nav>
  </section>;
}
