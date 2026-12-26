import Link from "next/link";
import {cookies} from "next/headers";
import {z} from "zod";
import {CalendarClock,ShieldCheck} from "lucide-react";
import {Shell,BackLink} from "@/components/management/bahia";
import {QuoteForm} from "@/components/bookings/confirm";
import {listCredits} from "@/modules/credits/repo";
import {Access,PortalAction,ShowCredit} from "@/components/portal/forms";
import {getRuntimeEnv} from "@/lib/env";
import {getRuntimeDb} from "@/db";
import {getAuthenticatedActor} from "@/modules/identity/session";
import {parseDay} from "@/modules/bookings/input";
import {history,rescheduleOptions,type Visit} from "@/modules/portal/repo";
import {portalCookie} from "@/modules/portal/security";
import {money} from "@/components/bookings/reservation";
import {utcToLocalParts} from "@/lib/time";
import "./portal.css";

export const dynamic="force-dynamic";
export const metadata={title:"Mis turnos · Turnos Bahía",robots:{index:false,follow:false}};
const labels:Record<string,string>={pending_payment:"En espera de pago",confirmed:"Confirmado",cancelled_by_professional:"Cancelado por el local",
  cancelled_by_client:"Cancelado por vos",no_show:"Ausente",completed:"Atendido",expired:"Vencido"};

function Summary({visit:v}:{visit:Visit}){
  const date=new Intl.DateTimeFormat("es-AR",{timeZone:v.zone,weekday:"long",day:"numeric",month:"long",
    year:"numeric",hour:"2-digit",minute:"2-digit"}).format(new Date(v.start));
  return <>
    <div className="bh-between"><h2>{v.shop}</h2><span className="bh-tag">{labels[v.status]??"Pendiente"}</span></div>
    <div><strong>{date} h</strong>
      <p>{v.service}{v.extras && " + "+v.extras} · {v.person}</p>
      <p>{v.duration} min · {v.pricing==="starting_from" && "Desde "}{money(Number(v.amount))}</p>
      {v.payment!=="none" && <p>Seña de prueba de {money(Number(v.deposit))} · {v.payment==="pending"?(v.status==="expired"?"Espera vencida":"Pendiente de acreditación"):v.payment==="paid"?"Pago simulado":"Cubierta con crédito"}</p>}</div>
  </>;
}

async function Move({visit,token,day}:{visit:Visit;token:string;day?:string}){
  const date=parseDay(day)??utcToLocalParts(new Date(visit.start),visit.zone).date;
  const slots=visit.canMove?await rescheduleOptions(getRuntimeDb(),token,visit.ref,date):[];
  return <div className="bh-stack portal-narrow">
    <BackLink href="/mi-turno">Mis turnos</BackLink>
    <h1>Reprogramar turno</h1>
    <section className="bh-card bh-stack">
      <Summary visit={visit}/>
      {visit.canMove?<><p>Conservás el servicio y el precio. El horario actual queda reservado hasta que confirmes el cambio.</p>
        <QuoteForm key={date} action="/mi-turno" controls={<div className="bh-row">
          <input type="hidden" name="turno" value={visit.ref}/>
          <label>Nueva fecha<input type="date" name="fecha" required defaultValue={date}/></label>
          <button type="submit" className="bh-button bh-secondary">Ver horarios</button>
        </div>}>
        {slots.length?<PortalAction key={date} refId={visit.ref} version={visit.version} options={slots.map(s=>({
          value:new Date(s.start).toISOString(),label:s.time+" h"}))}/>:<p>No hay otros horarios disponibles ese día. Probá con otra fecha.</p>}
        </QuoteForm>
      </>:<p>Este turno ya no admite cambios de horario.</p>}
    </section>
  </div>;
}

type Query=Record<string,string|string[]|undefined>;
export default async function Portal({searchParams}:{searchParams:Promise<Query>}){
  const [jar,query]=await Promise.all([cookies(),searchParams]);
  const param=(key:string)=>typeof query[key]==="string"?query[key]:undefined;
  if(jar.getAll().some(c=>c.name.startsWith("sb-")) && (await getAuthenticatedActor())?.platformRole==="platform_admin")
    return <Shell publicNav><h1>Mis turnos</h1><p>Cerrá la sesión administrativa para usar el portal de clientes.</p></Shell>;
  const token=jar.get(portalCookie)?.value??"";
  const page=z.coerce.number().int().min(1).max(10000).safeParse(param("pagina")).data??1;
  const ref=z.uuid().safeParse(param("turno")).data;
  const [rows,credits]=await Promise.all([
    token?history(getRuntimeDb(),token,ref,ref?1:page):null,
    token && !ref?listCredits(getRuntimeDb(),token):null,
  ]);
  if(!rows)return <Shell publicNav><BackLink href="/">Buscar un turno</BackLink>
    <div className="portal-layout">
      <section className="portal-intro bh-stack">
        <h1>Mis turnos</h1>
        <p className="bh-lead">Consultá tus reservas, cambiá el horario o cancelá sin crear una cuenta.</p>
        <div className="bh-card bh-stack">
          <h2><CalendarClock aria-hidden="true"/>¿Es tu primera visita?</h2>
          <p>Ingresá el DNI y el correo que usaste al reservar. Agregá el código de reserva del comprobante para vincular ese turno.</p>
          <p>Si ya lo vinculaste, dejá el código de reserva vacío.</p>
          <details><summary>¿Perdiste el acceso?</summary>
            <p>Si conservás el correo, pedí un nuevo código para ingresar. Para cambiarlo necesitás acceso a ambos buzones. Si perdiste el anterior, solicitá asistencia al establecimiento para verificar tu identidad. No se transfieren turnos automáticamente.</p>
          </details>
        </div>
      </section>
      <section className="bh-card bh-stack">
        <h2><ShieldCheck aria-hidden="true"/>Acceso por correo</h2>
        {getRuntimeEnv().EMAIL_TRANSPORT_MODE==="disabled" &&
          <p className="bh-note">El envío de correos está desactivado. En este entorno de prueba el código no llegará a tu casilla.</p>}
        <Access initialReference={ref}/>
        <small>Tu sesión dura 30 minutos. No compartas el código de verificación.</small>
      </section>
    </div></Shell>;
  if(ref)return <Shell publicNav>{rows[0]?<Move visit={rows[0]} token={token} day={param("fecha")}/>:
    <><BackLink href="/mi-turno">Mis turnos</BackLink><h1>No encontramos ese turno</h1><p>Volvé al listado para consultar tus reservas.</p></>}</Shell>;
  return <Shell publicNav>
    <div className="bh-between"><h1>Mis turnos</h1><PortalAction/></div>
    <div className="portal-layout">
      <section className="bh-stack">
        {param("estado")==="movido" && <p role="status">Turno reprogramado.</p>}
        {param("estado")==="cancelado" && <p role="status">Turno cancelado.</p>}
        {!rows.length && <p>No hay turnos en esta página.</p>}
        {rows.slice(0,20).map(v=><article className="bh-card bh-stack" key={v.ref}>
          <Summary visit={v}/>
          {v.canMove && <Link className="bh-button" prefetch={false} href={"/mi-turno?turno="+v.ref}>Reprogramar</Link>}
          {v.canCancel && <details><summary>Cancelar turno</summary>
            <div className="bh-stack"><p>Se liberará tu horario. La cancelación es definitiva.</p>
              {v.payment!=="none" && <p>Plazo para recuperar {v.payment==="paid"?"la seña como crédito por 30 días":"el crédito con su vencimiento original"} hasta el{" "}
                {new Intl.DateTimeFormat("es-AR",{timeZone:v.zone,dateStyle:"medium",timeStyle:"short"}).format(new Date(v.cutoff))} h.</p>}
              <PortalAction refId={v.ref} version={v.version} late={v.payment!=="none" && v.late}/></div></details>}
        </article>)}
        <nav className="bh-row" aria-label="Historial">{page>1 && <Link href={"/mi-turno?pagina="+(page-1)}>Anterior</Link>}
          {rows.length>20 && <Link href={"/mi-turno?pagina="+(page+1)}>Siguiente</Link>}</nav>
      </section>
      <aside className="bh-card bh-stack">
        {credits && <>
          <h2>Créditos de prueba</h2>
          {!credits.length && <p>No tenés créditos disponibles.</p>}
          {credits.map(c=><section key={c.credit} className="bh-stack">
            <h3>{c.shop}{c.suffix && " · •••• "+c.suffix}</h3>
            {c.review?<p>Saldo en revisión. El canje está suspendido. Contactá al establecimiento.</p>:<>
              <p>Cubre la próxima seña completa. Vence el{" "}
                <time dateTime={c.expires}>{new Intl.DateTimeFormat("es-AR",{timeZone:c.zone,dateStyle:"medium",timeStyle:"medium"}).format(new Date(c.expires))} h</time>.</p>
              <ShowCredit credit={c.credit}/>
              <Link href={"/"+c.slug+"#reservar"} className="bh-back">Reservar en este local</Link>
            </>}
          </section>)}
        </>}
        <h2>Tu acceso</h2><p>Solo ves los turnos que vinculaste a este correo.</p>
        <details name="portal"><summary>Vincular otro turno</summary><Access mode="link"/></details>
        <details name="portal"><summary>Cambiar correo</summary>
          <p>Verificá ambos correos. Al confirmar, se cerrarán las sesiones anteriores.</p>
          <Access mode="change"/></details>
        <Link href="/" className="bh-back">Buscar otro turno</Link>
      </aside>
    </div>
  </Shell>;
}
