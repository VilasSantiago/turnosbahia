import { redirect } from "next/navigation";
import { BackLink, Shell, Skyline } from "@/components/management/bahia";
import { Registration } from "@/components/management/forms";
import { getRuntimeDb } from "@/db";
import { getRuntimeEnv } from "@/lib/env";
import { manualPilotReview } from "@/lib/pilot";
import { listActiveCategories } from "@/modules/establishments/categories.repo";
import { requireAuthenticatedActor } from "@/modules/identity/session";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sumá tu negocio — Turnos Bahía" };

const PLAN_HINTS: Record<string, string> = {
  free: "Plan Free (Gratis · 15 turnos mensuales)",
  pro: "Plan Pro (USD 10/mes · 300 turnos mensuales y señas)",
  unlimited: "Plan Ilimitado (USD 35/mes · turnos ilimitados y hasta 5 agendas)",
};

export default async function NewShopPage({
  searchParams,
}: {
  searchParams: Promise<{ plan?: string }>;
}) {
  const params = await searchParams;
  const plan = params.plan && Object.hasOwn(PLAN_HINTS, params.plan) ? params.plan : undefined;
  const actor = await requireAuthenticatedActor(
    plan ? `/cuenta/establecimientos/nuevo?plan=${plan}` : "/cuenta/establecimientos/nuevo",
  );
  if (actor.platformRole !== "user") redirect("/cuenta");
  const categories = await listActiveCategories(getRuntimeDb());
  return <Shell>
    <BackLink href="/cuenta/establecimientos">Mis establecimientos</BackLink>
    <div className="bh-hero">
      <div><h1>Sumá tu negocio</h1>
      <p>Creá tu primera agenda en <strong>Bahía Blanca</strong>.</p></div>
      <Skyline/>
    </div>
    {plan && <p className="bh-note">Plan de interés seleccionado: <strong>{PLAN_HINTS[plan]}</strong>. Al aprobar tu solicitud comenzás en Free y el equipo habilita el plan elegido sin débitos automáticos.</p>}
    {manualPilotReview(getRuntimeEnv().EMAIL_TRANSPORT_MODE) &&
      <p className="bh-note">Piloto privado. Usá datos ficticios. Tu solicitud quedará pendiente de revisión manual. Consultá el estado en Mis establecimientos, sin avisos por correo.</p>}
    {categories.length ? <Registration owner={actor.fullName} host={new URL(getRuntimeEnv().APP_URL).host}
      categories={categories.map(c => ({ id: String(c.id), name: c.name }))}/>
      : <p className="bh-card" role="status">Todavía no hay categorías disponibles para el alta. Volvé a intentar más tarde.</p>}
  </Shell>;
}
