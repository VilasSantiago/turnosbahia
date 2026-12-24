import Link from "next/link";
import Form from "next/form";
import { ArrowRight, CalendarCheck, CalendarDays, MapPin, Search, SlidersHorizontal, Store } from "lucide-react";
import "./directory.css";
import {Nearby} from "@/components/bookings/nearby";
import {Information} from "@/components/bookings/information";
import { Shell, Skyline } from "@/components/management/bahia";
import { amount, dateLabel, pair, today, type Query } from "@/components/bookings/reservation";
import { getRuntimeDb } from "@/db";
import { listActiveCategories } from "@/modules/establishments/categories.repo";
import { filters, parseDay } from "@/modules/bookings/input";
import { available, type Profile } from "@/modules/bookings/market";
import { agendaDay, directory } from "@/modules/bookings/repo";

export const dynamic="force-dynamic";

async function Shop({shop,date,showTimes}:{shop:Profile;date:string;showTimes:boolean}) {
  const first=shop.offers[0];
  const link="/"+shop.slug;
  const params=new URLSearchParams({fecha:date});
  let times:{time:string;start:number}[]=[];
  if (showTimes && first) {
    params.set("oferta",pair(first));
    const day=await agendaDay(getRuntimeDb(),shop.slug,first.professional,date);
    if (day) times=available(shop,first,day,date,[]).slots.slice(0,4);
  }
  return <article className="bh-card tb-shop">
    <div className="tb-shop-head">
      <span className="bh-avatar" aria-hidden="true">{shop.name.charAt(0).toUpperCase()}</span>
      <div><small>{shop.category}</small><h2><Link href={link+"?"+params}>{shop.name}</Link></h2></div>
    </div>
    <p className="tb-detail"><MapPin size={16} aria-hidden="true"/>{[shop.area,shop.city].filter(Boolean).join(", ")}</p>
    {first && <div><h3>{first.name} · {amount(first)}</h3><small>{first.person} · {first.duration} min</small></div>}
    {showTimes && first && <div>
      <small>{times.length?dateLabel(date):"Sin horarios para esta opción en la fecha elegida"}</small>
      <div className="tb-slots">{times.map(t=><Link key={t.start}
        href={link+"?"+params+"&hora="+encodeURIComponent(new Date(t.start).toISOString())+"#reservar"}>{t.time}</Link>)}</div>
    </div>}
    <Link className="bh-back" href={link+"?"+params+(first?"#reservar":"")} aria-label={`${first?"Ver turnos":"Ver perfil"} de ${shop.name}`}>{first?"Ver turnos":"Ver perfil"}<ArrowRight size={17} aria-hidden="true"/></Link>
  </article>;
}

export default async function HomePage({searchParams}:{searchParams:Promise<Query>}) {
  const query=await searchParams;
  const parsed=filters.safeParse(query);
  const {page,...f}=parsed.success?parsed.data:filters.parse({});
  const db=getRuntimeDb();
  const [categories,{shops,more}]=await Promise.all([listActiveCategories(db),directory(db,{...f,page})]);
  const date=parseDay(query.fecha);
  const searched=!!(Object.values(f).some(Boolean)||date);
  const url=(n:number)=>"/?"+new URLSearchParams({...f,fecha:date??"",page:String(n)})+"#resultados";
  return <Shell publicNav>
    <section className="bh-hero tb-home">
      <div><h1><span className="sr-only">Turnos Bahía · </span>Reservá tu turno<br/><strong>en Bahía Blanca.</strong></h1>
        <p>Buscá un servicio cerca tuyo y elegí el horario que te quede cómodo. Sin crear una cuenta.</p>
        <Link className="tb-visits" href="/mi-turno"><CalendarCheck size={19} aria-hidden="true"/>Mis turnos<ArrowRight size={16} aria-hidden="true"/></Link>
      </div>
      <Skyline/>
    </section>
    <Form id="directorio" key={JSON.stringify([f,date])} role="search" aria-label="Buscar turnos"
      className="bh-card tb-finder" action="/#resultados" prefetch={false}>
      <div className="tb-search-row">
        <label><span><Store size={17} aria-hidden="true"/>¿Qué buscás?</span>
          <input type="search" name="q" placeholder="Servicio, local o rubro" defaultValue={f.q} maxLength={80}/></label>
        <Nearby initial={f.area}/>
        <label><span><CalendarDays size={17} aria-hidden="true"/>Fecha</span>
          <input type="date" name="fecha" defaultValue={date}/></label>
        <button type="submit" className="bh-button"><Search size={19} aria-hidden="true"/>Buscar</button>
      </div>
      <details open={!!(f.category||f.service)}>
        <summary><SlidersHorizontal size={16} aria-hidden="true"/>Más filtros</summary>
        <div className="tb-pair">
          <label>Categoría<select name="category" defaultValue={f.category}><option value="">Todas</option>
            {categories.map(c=><option key={c.slug} value={c.slug}>{c.name}</option>)}</select></label>
          <label>Servicio<input name="service" placeholder="Ej. Corte" defaultValue={f.service} maxLength={100}/></label>
        </div>
      </details>
    </Form>
    <div className="bh-between tb-heading" id="resultados" tabIndex={-1}>
      <h2>{searched?"Resultados":"Explorá los locales"}</h2>
      {searched && <Link href="/" className="bh-back">Limpiar filtros</Link>}
    </div>
    {!parsed.success && <p role="alert">Hay filtros inválidos. Mostramos el directorio completo.</p>}
    {!shops.length && <p className="bh-note">No encontramos locales. Probá con menos filtros.</p>}
    <div className="tb-results">{shops.map(shop=><Shop key={shop.slug} shop={shop} date={date??today(shop)} showTimes={!!(f.service||date)}/>)}</div>
    {(more||page>1) && <nav aria-label="Páginas de resultados" className="bh-between tb-heading">
      {page>1 && <Link href={url(page-1)} className="bh-back">Anterior</Link>}
      <small>Página {page}</small>{more && <Link href={url(page+1)} className="bh-back">Siguiente</Link>}
    </nav>}
    <Information/>
    <footer className="bh-between tb-footer"><strong>Turnos Bahía</strong>
      <Link href="/#directorio" className="bh-back">Volver al directorio</Link>
    </footer>
  </Shell>;
}
