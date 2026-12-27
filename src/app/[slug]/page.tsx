import { Entry } from "@/components/metrics/entry";
import { cache } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Clock3, MapPin, MessageCircle } from "lucide-react";
import { Shell, BackLink } from "@/components/management/bahia";
import { Reservation, type Query } from "@/components/bookings/reservation";
import { getRuntimeDb } from "@/db";
import { buildShopMetaDescription, resolvePublicOrigin, socialImages } from "@/lib/seo";
import { profile } from "@/modules/bookings/repo";

export const dynamic="force-dynamic";
const days=["Domingo","Lunes","Martes","Miércoles","Jueves","Viernes","Sábado"];

const getShopProfile = cache(async (slug: string) => profile(getRuntimeDb(), slug));

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const shop = await getShopProfile((await params).slug);
  if (!shop) {
    return {
      title: "Local no encontrado — Turnos Bahía",
      robots: { index: false, follow: false },
    };
  }
  const title = `${shop.name} · ${shop.category} — Turnos Bahía`;
  const description = buildShopMetaDescription(shop);
  const origin = resolvePublicOrigin();
  const images = socialImages(origin);
  const canonical = origin ? new URL("/" + encodeURIComponent(shop.slug), origin).href : undefined;
  return {
    title,
    description,
    alternates: { canonical },
    openGraph: {
      images,
      url: canonical,
      type: "website",
      locale: "es_AR",
      siteName: "Turnos Bahía",
      title,
      description,
    },
    twitter: {
      images,
      card: "summary_large_image",
      title,
      description,
    },
  };
}

export default async function PublicShop({params,searchParams}:{params:Promise<{slug:string}>;searchParams:Promise<Query>}) {
  const shop=await getShopProfile((await params).slug);
  if (!shop) notFound();
  const phone=shop.whatsapp?.replace(/\D/g,"");
  const people=[...new Map(shop.offers.map(o=>[o.professional,o])).values()];
  return <Shell publicNav>
    {process.env.SITE_METRICS_ENABLED==="1" && <Entry page="profile"/>}
    <BackLink href="/">Todos los locales</BackLink>
    <div className="bh-stack">
      <section className="bh-card bh-stack">
        <div className="bh-between"><div><small>{shop.category}</small><h1>{shop.name}</h1></div>
          {phone && <a className="bh-button bh-secondary" href={"https://wa.me/"+phone} rel="noreferrer" target="_blank">
            <MessageCircle size={18} aria-hidden="true"/>WhatsApp<span className="sr-only"> (se abre en otra pestaña)</span></a>}</div>
        {shop.description && <p>{shop.description}</p>}
        <p className="tb-detail"><MapPin aria-hidden="true" size={18}/>{[shop.address,shop.area,shop.city].filter(Boolean).join(", ")}</p>
      </section>
      <div className="bh-grid">
        <div className="bh-card"><Reservation shop={shop} query={await searchParams}/></div>
        <aside className="bh-card bh-stack">
          <h2><Clock3 aria-hidden="true" size={19}/>Horarios habituales</h2>
          {people.map(o=><div key={o.professional}><h3>{o.person}</h3>
            {o.weekly.map(r=><p key={r.day+r.start}>{days[r.day]} · {r.start} a {r.end}</p>)}
            {!o.weekly.length && <p>Consultá la fecha de atención.</p>}</div>)}
          {!people.length && <p>Sin horarios publicados.</p>}
          <small>Hora local de {shop.city}. Los feriados pueden variar.</small>
          <h3>Cancelaciones</h3>
          <p>Podés cancelar en Mis turnos antes del inicio. Para hacerlo dentro del plazo, avisá {shop.cancellation?"con al menos "+shop.cancellation+" h de anticipación":"antes del turno"}.</p>
        </aside>
      </div>
    </div>
  </Shell>;
}
