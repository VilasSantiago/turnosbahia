import Form from "next/form";
import { ArrowLeft, ArrowRight, Check, ListFilter, Search, Tags } from "lucide-react";
import { PublishPrices } from "@/components/management/billing";
import { billingConfig } from "@/modules/subscriptions/billing";
import { catalog } from "@/modules/subscriptions/billing.repo";
import { PanelLink } from "@/components/management/panel-link";
import { BackLink, formatDate, planNames, Shell, statuses } from "@/components/management/bahia";
import { MutationForm, PlanControl, Submit } from "@/components/management/forms";
import { getRuntimeDb } from "@/db";
import { MODERATION_STATUSES } from "@/db/schema/establishments";
import { PLAN_CODES } from "@/db/schema/plans";
import { changePlan, decide, finishReduction } from "@/modules/establishments/actions";
import { adminOverview } from "@/modules/establishments/management.repo";
import { requireAdminPageActor } from "@/modules/identity/session";

export const dynamic = "force-dynamic";
export const metadata = { title: "Administrar establecimientos — Turnos Bahía" };
const path = "/admin/establecimientos";
type Shop = Awaited<ReturnType<typeof adminOverview>>["rows"][number];

function Plan({ shop }: { shop: Shop }) {
  if (shop.subscriptionStatus !== "active") return <p>Suscripción inactiva.</p>;
  if (shop.nextPlan && shop.periodEnd && shop.requestId) return <>
    <p className="bh-note">
      Reducción pendiente a {planNames[shop.nextPlan]} si no hay renovación · Cierre del período el {formatDate(shop.periodEnd)} (hora argentina).
      {shop.activeCount > 1 && !shop.retained && " Falta que el titular elija una agenda."}
    </p>
    <MutationForm action={finishReduction}>
      <input type="hidden" name="establishmentId" value={String(shop.id)}/>
      <input type="hidden" name="requestId" value={shop.requestId}/>
      <Submit secondary>Aplicar si venció el período</Submit>
    </MutationForm>
  </>;
  return <details>
    <summary>Cambiar plan</summary>
    <MutationForm action={changePlan} key={shop.planVersion}>
      <input type="hidden" name="establishmentId" value={String(shop.id)}/>
      <input type="hidden" name="version" value={shop.planVersion}/>
      <input type="hidden" name="from" value={shop.plan}/>
      <PlanControl plan={shop.plan} expired={shop.expired} period={shop.periodEnd ? formatDate(shop.periodEnd) : null}
        options={PLAN_CODES.filter(code => code !== shop.plan).map(code => ({ code, name: planNames[code] }))}/>
    </MutationForm>
  </details>;
}

function Review({ shop }: { shop: Shop }) {
  return <article className="bh-card bh-review">
    <div className="bh-between">
      <h2>{shop.name}</h2>
      <span className="bh-tag" data-status={shop.status}>{statuses[shop.status]}</span>
    </div>
    <p>/{shop.slug} · {shop.category}{!shop.active && " (inactiva)"} · {shop.city}</p>
    <p>Alta del {formatDate(shop.created)} · Plan {planNames[shop.plan]} · {shop.activeCount === 1 ? "1 agenda" : `${shop.activeCount} agendas`}</p>
    {(shop.description || shop.address || shop.neighborhood || shop.whatsapp) &&
      <details>
        <summary>Datos de la solicitud</summary>
        <p>{[shop.address, shop.neighborhood, shop.whatsapp].filter(Boolean).join(" · ")}</p>
        <p>{shop.description}</p>
      </details>}
    <hr/>
    <MutationForm action={decide}>
      <input type="hidden" name="establishmentId" value={String(shop.id)}/>
      <input type="hidden" name="version" value={shop.version}/>
      <input type="hidden" name="from" value={shop.status}/>
      {shop.status === "approved" ? <Submit value="suspended" secondary>Suspender</Submit> :
        <Submit value="approved"><Check size={17} aria-hidden="true"/>{shop.status === "suspended" ? "Reactivar" : "Aprobar"}</Submit>}
      {shop.status === "pending_review" && <Submit value="rejected" secondary>Rechazar</Submit>}
    </MutationForm>
    <Plan shop={shop}/>
  </article>;
}

export default async function AdminEstablishments({ searchParams }: {
  searchParams: Promise<{ estado?: string; q?: string; pagina?: string }>;
}) {
  const account = await requireAdminPageActor(path);
  const params = await searchParams;
  const status = MODERATION_STATUSES.find(value => value === params.estado);
  const q = typeof params.q === "string" ? params.q.trim().slice(0, 100) : "";
  const page = Math.min(100000, Math.max(1, Math.trunc(Number(params.pagina) || 1)));
  const { totals, rows, hasNext } = await adminOverview(getRuntimeDb(), account, { q, status, page });
  function url(state?: string, number = 1) {
    const query = new URLSearchParams();
    if (state) query.set("estado", state);
    if (q) query.set("q", q);
    if (number > 1) query.set("pagina", String(number));
    return query.size ? path + "?" + query.toString() : path;
  }

  return <Shell admin>
    <BackLink href="/admin">Panel de administración</BackLink>
    <div className="bh-between bh-title">
      <h1>Establecimientos</h1>
      <PanelLink className="bh-button bh-secondary" href="/admin/categorias"><Tags size={18} aria-hidden="true"/>Categorías</PanelLink>
    </div>
    {billingConfig() && <PublishPrices prices={await catalog(getRuntimeDb())}/>}
    <nav className="bh-stats" aria-label="Totales por estado">
      <PanelLink href={url()} aria-current={!status ? "page" : undefined}>
        Todos<strong>{totals.reduce((sum, group) => sum + group.count, 0)}</strong>
      </PanelLink>
      {MODERATION_STATUSES.map(s =>
        <PanelLink key={s} href={url(s)} aria-current={status === s ? "page" : undefined}>
          {statuses[s]}<strong>{totals.find(group => group.status === s)?.count ?? 0}</strong>
        </PanelLink>)}
    </nav>
    <Form action={path} prefetch={false} className="bh-row bh-search" role="search">
      {status && <input type="hidden" name="estado" value={status}/>}
      <input name="q" type="search" maxLength={100} defaultValue={q} key={q} aria-label="Nombre o enlace" placeholder="Nombre o enlace"/>
      <button type="submit" className="bh-button"><Search size={17} aria-hidden="true"/>Buscar</button>
      {(q || status) && <PanelLink href={path} className="bh-back"><ListFilter size={16} aria-hidden="true"/>Limpiar filtros</PanelLink>}
    </Form>
    <div className="bh-stack">
      {rows.map(shop => <Review key={String(shop.id)} shop={shop}/>)}
      {!rows.length && <p className="bh-card" role="status">No hay establecimientos para mostrar con estos filtros.</p>}
    </div>
    <nav className="bh-row bh-pages" aria-label="Páginas de establecimientos">
      {page > 1 && <PanelLink className="bh-back" href={url(status, page - 1)}><ArrowLeft size={16} aria-hidden="true"/>Anterior</PanelLink>}
      <span>Página {page}</span>
      {hasNext && <PanelLink className="bh-back" href={url(status, page + 1)}>Siguiente<ArrowRight size={16} aria-hidden="true"/></PanelLink>}
    </nav>
  </Shell>;
}
