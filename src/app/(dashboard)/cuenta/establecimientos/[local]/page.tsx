import Link from "next/link";
import { notFound } from "next/navigation";
import { CalendarDays, List, ScanEye, CalendarRange, UsersRound } from "lucide-react";
import { BackLink, planNames, Shell, statuses } from "@/components/management/bahia";
import { AddProfessional, Agenda, Availability, Catalog } from "@/components/management/catalog";
import { Calendar, Customers } from "@/components/bookings/calendar";
import {accountSummary} from "@/modules/payments/accounts";
import {paymentConfig} from "@/modules/payments/provider";
import {PaymentLink} from "@/components/management/payment-link";
import {ShareCard} from "@/components/management/share-card";
import { getRuntimeDb } from "@/db";
import { getRuntimeEnv } from "@/lib/env";
import { campaignLink } from "@/modules/metrics/source";
import { buildQrSvg } from "@/lib/qr";
import { utcToLocalParts } from "@/lib/time";
import { offeredServices } from "@/modules/catalog/preview";
import { loadWorkspace } from "@/modules/catalog/repo";
import { TenantAccessError } from "@/modules/establishments/tenant-context";
import { requireAuthenticatedActor } from "@/modules/identity/session";

export const dynamic = "force-dynamic";
export const metadata = { title:"Servicios y agenda — Turnos Bahía" };

export default async function WorkspacePage({params,searchParams}:{
  params:Promise<{local:string}>;
  searchParams:Promise<Record<string,string | string[] | undefined>>;
}) {
  const {local}=await params;
  const base="/cuenta/establecimientos";
  const user=await requireAuthenticatedActor(base);
  const query=await searchParams;
  const param=(key:string)=>typeof query[key]==="string"?query[key]:undefined;
  const view=await loadWorkspace(getRuntimeDb(),user,local,param("agenda"),param("vista")==="calendario").catch(error=>{
    if (error instanceof TenantAccessError) notFound();
    throw error;
  });
  const {selected,shop,people,owner}=view;
  const payments=owner && paymentConfig()?await accountSummary(getRuntimeDb(),user,String(shop.id)):null;
  const tabs=[
    ...(owner ? [{value:"servicios",label:"Servicios",Icon:List}] : []),
    {value:"horarios",label:"Horarios",Icon:CalendarDays},
    {value:"disponibilidad",label:"Disponibilidad",Icon:ScanEye},
    {value:"calendario",label:"Calendario",Icon:CalendarRange},
    ...(owner ? [{value:"clientes",label:"Clientes",Icon:UsersRound}] : []),
  ];
  const tab=tabs.find(t=>t.value===param("vista")) ?? tabs[0]!;
  const url=(agenda:string,vista:string)=>`${base}/${local}?agenda=${agenda}&vista=${vista}`;
  const now=view.now;
  const today=utcToLocalParts(new Date(now),shop.timezone).date;
  const date=param("fecha") ?? today;
  const hasOffer=offeredServices(view).length>0;
  const hasHours=view.weekly.length>0 || view.exceptions.some(e=>e.date>=today && !e.isClosed && e.ranges.length>0);
  const extra=query.extra ? [query.extra].flat() : [];
  const publicUrl=new URL("/"+shop.slug,getRuntimeEnv().APP_URL).toString();
  let qrSvg="";
  if(owner){
    const tagged=campaignLink(publicUrl,"qr");
    try{qrSvg=buildQrSvg(new TextEncoder().encode(tagged).length<=106?tagged:publicUrl,`Código QR de ${shop.name}`);}catch{qrSvg="";}}
  const quota=view.quota;
  const quotaPct=quota && quota.cap?Math.min(100,Math.round((quota.used/quota.cap)*100)):0;
  const quotaNearLimit=!!(quota && quota.cap && quotaPct>=80);
  return <Shell>
    <BackLink href={base}>Mis establecimientos</BackLink>
    <div className="bh-between bh-title">
      <h1>{shop.name}</h1><span className="bh-tag">Plan {planNames[view.plan]} · {statuses[shop.moderationStatus]}</span>
    </div>
    <div className="bh-work">
      <aside className="bh-stack">
        {owner && selected.isActive && (!hasOffer || !hasHours) && <section className="bh-card bh-stack">
          <h2>Prepará tu agenda</h2>
          <p>Para recibir reservas con {selected.displayName}, completá estos pasos.</p>
          {!hasOffer && <Link className="bh-back" href={url(selected.publicId,"servicios")}>
            Asignar un servicio activo
          </Link>}
          {!hasHours && <Link className="bh-back" href={url(selected.publicId,"horarios")}>
            Definir días y horarios
          </Link>}
          <small>Después, revisá la disponibilidad antes de compartir tu enlace.</small>
        </section>}
        {owner && quota && <section className="bh-card bh-stack">
          <div className="bh-between">
            <h2>Consumo del mes</h2>
            <strong className="bh-quota-num">{quota.used}{quota.cap!==null?` / ${quota.cap}`:" turnos"}</strong>
          </div>
          {quota.cap!==null ? <>
            <div className="bh-meter" role="progressbar" aria-label="Consumo mensual de turnos"
              aria-valuenow={quota.used} aria-valuemin={0} aria-valuemax={quota.cap}>
              <span data-warn={quotaNearLimit||undefined} style={{width:`${quotaPct}%`}}/>
            </div>
            {quotaNearLimit
              ? <p className="bh-error">Alcanzaste el {quotaPct}% del cupo mensual. <Link href="/#aranceles">Ver planes</Link> para ampliar tu límite.</p>
              : <small>Quedan {Math.max(0,quota.cap-quota.used)} turnos disponibles este mes.</small>}
          </> : <small>Tu plan incluye turnos ilimitados.</small>}
        </section>}
        {payments && <section className="bh-card bh-stack">
          <h2>Mercado Pago · Pruebas</h2>
          {payments.conflicts>0 && <p role="status">Pagos tardíos con horario ocupado y crédito emitido: {payments.conflicts}.</p>}
          {payments.review>0 && <p role="alert">Pagos que requieren revisión: {payments.review}.</p>}
          {payments.connected || view.canDeposit
            ?<PaymentLink shop={String(shop.id)} connected={payments.connected}/>
            :<p>La vinculación requiere un local aprobado con plan Pro o Ilimitado.</p>}
        </section>}
        <nav aria-label="Agendas" className="bh-card bh-stack">
          <h2>Agendas</h2>
          <div className="bh-people">{people.map(person=>
            <Link key={person.publicId} href={url(person.publicId,tab.value)}
              aria-current={selected.id===person.id?"page":undefined}>
              <span aria-hidden="true">{person.displayName.charAt(0).toUpperCase()}</span>{person.displayName}{!person.isActive && " · Inactiva"}
            </Link>)}</div>
          <small>Zona horaria · <span title={shop.timezone}>{shop.timezone.split("/").at(-1)?.replaceAll("_"," ")}</span></small>
        </nav>
        {owner && view.plan==="unlimited" && <AddProfessional view={view}/>}
        {owner && <ShareCard publicUrl={publicUrl} slug={shop.slug} qrSvg={qrSvg} approved={shop.moderationStatus==="approved"}/>}
      </aside>
      <div className="bh-stack" key={selected.publicId}>
        <nav className="bh-tabs" aria-label="Herramientas">
          {tabs.map(({label,Icon,value})=><Link key={value} href={url(selected.isActive ? selected.publicId : people.find(p=>p.isActive)?.publicId??selected.publicId,value)}
            aria-current={value===tab.value?"page":undefined}><Icon size={18} aria-hidden="true"/>{label}</Link>)}
        </nav>
        {tab.value==="calendario" && <Calendar view={view} query={query} user={user}/>}
        {tab.value==="clientes" && owner && <Customers view={view} query={query} user={user}/>}
        {tab.value==="servicios" && owner && <Catalog view={view}/>}
        {tab.value==="horarios" && <Agenda view={view}/>}
        {tab.value==="disponibilidad" && <Availability view={view} service={param("servicio")} date={date} extra={extra} now={now}/>}
      </div>
    </div>
  </Shell>;
}
