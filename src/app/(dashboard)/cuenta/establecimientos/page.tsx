import { Subscription } from "@/components/management/billing";
import { billingConfig } from "@/modules/subscriptions/billing";
import { catalog, current } from "@/modules/subscriptions/billing.repo";
import { PanelLink } from "@/components/management/panel-link";
import { redirect } from "next/navigation";
import { Plus, Store } from "lucide-react";
import { BackLink, formatDate, planNames, Shell, Skyline, statuses } from "@/components/management/bahia";
import { MutationForm, Submit } from "@/components/management/forms";
import { getRuntimeDb } from "@/db";
import { retainAgenda } from "@/modules/establishments/actions";
import { listMyEstablishments, listEstablishmentProfessionals } from "@/modules/establishments/establishments.repo";
import { requireAuthenticatedActor } from "@/modules/identity/session";

export const dynamic = "force-dynamic";
export const metadata = { title: "Mis establecimientos — Turnos Bahía" };

export default async function MyShopsPage({searchParams}:{searchParams:Promise<{mp?:string}>}) {
  const {mp}=await searchParams;
  const actor = await requireAuthenticatedActor("/cuenta/establecimientos");
  if (actor.platformRole !== "user") redirect("/cuenta");
  const db = getRuntimeDb();
  const shops = await listMyEstablishments(db, actor);
  const prices=billingConfig() ? await catalog(db) : null;
  const rows = await Promise.all(shops.map(async shop => {
    const agendas = shop.requestId && shop.role === "owner"
      ? (await listEstablishmentProfessionals(db, { ...actor, establishmentId: shop.establishmentId })).filter(a => a.isActive)
      : [];
    const contract=prices && shop.role==="owner" ? await current(db,actor,String(shop.establishmentId)) : null;
    return { shop, agendas, contract };
  }));
  return <Shell>
    <BackLink href="/cuenta">Mi cuenta</BackLink>
    {mp==="ok" && <p role="status">Cuenta de prueba vinculada. Verificá el estado en tu local.</p>}
    {mp==="error" && <p role="alert">No se pudo completar la vinculación. Volvé a iniciar el proceso en tu local.</p>}
    <div className="bh-hero">
      <div><h1>Mis establecimientos</h1>
        <PanelLink className="bh-button" href="/cuenta/establecimientos/nuevo"><Plus size={18} aria-hidden="true"/>Sumá tu negocio</PanelLink>
      </div><Skyline/>
    </div>
    <div className="bh-stack">
      {rows.length === 0 && <section className="bh-card">
        <h2><Store aria-hidden="true"/>Todavía no tenés establecimientos</h2>
        <p>Sumá tu negocio para solicitar la aprobación y crear tu primera agenda con el plan Free.</p>
      </section>}
      {rows.map(({ shop, agendas, contract }) => <article className="bh-card bh-stack" key={shop.publicId}>
        <div className="bh-between"><h2>{shop.name}</h2>
          <span className="bh-tag" data-status={shop.moderationStatus}>{statuses[shop.moderationStatus]}</span>
        </div>
        <p>/{shop.slug} · Plan {planNames[shop.planCode]} · {shop.role === "owner" ? "Titular" : "Personal"}</p>
        <PanelLink className="bh-button bh-secondary" prefetch="auto" href={`/cuenta/establecimientos/${shop.publicId}`}>
          {shop.role === "owner" ? "Servicios y agenda" : "Mi agenda"}
        </PanelLink>
        {shop.moderationStatus === "pending_review" && <p>Recibimos la solicitud. Tu establecimiento está en revisión.</p>}
        {prices && shop.role==="owner" && (contract || (shop.moderationStatus==="approved" && shop.planCode==="free")) &&
          <Subscription shop={String(shop.establishmentId)} prices={prices} contract={contract}/>}
        {shop.requestId && shop.periodEnd && shop.futurePlan && <>
          <hr/>
          <h3>{contract && contract.state!=="cancelled"?"Si no se confirma la renovación, cambio":"Cambio"} a {planNames[shop.futurePlan]} al cierre del período</h3>
          <p>{formatDate(shop.periodEnd)} (hora argentina). El cambio queda pendiente hasta cumplir las condiciones.</p>
          {agendas.length > 1 && <>
            <p>Las demás agendas conservarán sus turnos e historial y dejarán de aceptar reservas nuevas.</p>
            <MutationForm action={retainAgenda}>
              <input type="hidden" name="establishmentId" value={String(shop.establishmentId)}/>
              <input type="hidden" name="requestId" value={shop.requestId}/>
              <label>Agenda que querés conservar
                <select name="professionalId" required defaultValue={String(shop.retainedId ?? "")}>
                  <option value="">Elegí una agenda</option>
                  {agendas.map(a => <option key={a.publicId} value={String(a.id)}>{a.displayName}</option>)}
                </select>
              </label>
              <Submit>Guardar elección</Submit>
            </MutationForm>
            {agendas.map(a => a.id === shop.retainedId && <p key={a.publicId}>Agenda elegida · {a.displayName}</p>)}
          </>}
        </>}
      </article>)}
    </div>
  </Shell>;
}
