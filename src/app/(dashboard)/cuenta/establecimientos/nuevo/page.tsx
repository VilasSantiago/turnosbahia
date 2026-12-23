import { redirect } from "next/navigation";
import { BackLink, Shell, Skyline } from "@/components/management/bahia";
import { Registration } from "@/components/management/forms";
import { getRuntimeDb } from "@/db";
import { getRuntimeEnv } from "@/lib/env";
import { listActiveCategories } from "@/modules/establishments/categories.repo";
import { requireAuthenticatedActor } from "@/modules/identity/session";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sumá tu negocio — Turnos Bahía" };

export default async function NewShopPage() {
  const actor = await requireAuthenticatedActor("/cuenta/establecimientos/nuevo");
  if (actor.platformRole !== "user") redirect("/cuenta");
  const categories = await listActiveCategories(getRuntimeDb());
  return <Shell>
    <BackLink href="/cuenta/establecimientos">Mis establecimientos</BackLink>
    <div className="bh-hero">
      <div><h1>Sumá tu negocio</h1>
      <p>Creá tu primera agenda en <strong>Bahía Blanca</strong>.</p></div>
      <Skyline/>
    </div>
    {categories.length ? <Registration owner={actor.fullName} host={new URL(getRuntimeEnv().APP_URL).host}
      categories={categories.map(c => ({ id: String(c.id), name: c.name }))}/>
      : <p className="bh-card" role="status">Todavía no hay categorías disponibles para el alta. Volvé a intentar más tarde.</p>}
  </Shell>;
}
