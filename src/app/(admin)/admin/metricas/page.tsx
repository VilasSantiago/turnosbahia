import { Shell, BackLink } from "@/components/management/bahia";
import { Dashboard } from "@/components/metrics/dashboard";
import { requireAdminPageActor } from "@/modules/identity/session";
import { getRuntimeDb } from "@/db";
import { businesses } from "@/modules/metrics/businesses.repo";
import { reportRange } from "@/modules/metrics/summary";
import { logger, toSafeErrorMetadata } from "@/lib/logger";

export const dynamic="force-dynamic";
export const metadata={title:"Métricas · Turnos Bahía",robots:{index:false,follow:false}};

export default async function MetricsPage({searchParams}:{searchParams:Promise<{dias?:string;hasta?:string;gastos?:string}>}){
  const admin=await requireAdminPageActor("/admin/metricas");
  const {dias,hasta,gastos}=await searchParams;
  const period=reportRange(typeof dias==="string"?dias:undefined,typeof hasta==="string"?hasta:undefined);
  const page=typeof gastos==="string" && /^[1-9]\d{0,4}$/.test(gastos)?Number(gastos):1;
  const data=await businesses(getRuntimeDb(),admin,period,page).catch(error=>{
    logger.error("admin.metrics_unavailable",toSafeErrorMetadata(error));
    return null;
  });
  return <Shell admin>
    <BackLink href="/admin">Administración</BackLink>
    {data?<Dashboard data={data} period={period}/>:<section className="bh-card">
      <h1>Métricas</h1><p role="alert">No pudimos cargar los datos. Actualizá la página para volver a consultar.</p>
    </section>}
  </Shell>;
}
