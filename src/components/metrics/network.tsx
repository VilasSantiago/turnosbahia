import { PanelLink } from "@/components/management/panel-link";
import { ArrowUpRight } from "lucide-react";
import { planNames } from "@/components/management/bahia";
import type { Businesses } from "@/modules/metrics/businesses.repo";
import { percentage, planMix } from "@/modules/metrics/summary";

export const number=(n:number)=>n.toLocaleString("es-AR");
export const percent=(n:number|null)=>n===null?"—":number(n)+" %";

export function NetworkSummary({network:n,categories}:Pick<Businesses,"network"|"categories">){
  const mix=planMix(n);
  const active=n.free+n.pro+n.unlimited;
  return <div className="mt-split">
    <section className="bh-card">
      <h2>Distribución de planes</h2>
      <p>Negocios aprobados con plan vigente hoy</p>
      <div className="mt-donut">
        <svg viewBox="0 0 120 120" aria-hidden="true">
          <circle cx="60" cy="60" r="48" className="mt-track"/>
          {mix.map(({code,count},i)=>active>0 && count>0 &&
            <circle key={code} cx="60" cy="60" r="48" pathLength={100} data-plan={code}
              strokeDasharray={`${100*count/active} 100`}
              strokeDashoffset={-100*mix.slice(0,i).reduce((sum,x)=>sum+x.count,0)/active}/>)}
        </svg>
        <div><strong>{number(active)}</strong>vigentes</div>
      </div>
      <dl>{mix.map(({code,count,share})=><div className="mt-line" key={code}>
        <dt><i data-plan={code}/>{planNames[code]}</dt>
        <dd>{number(count)} <b>{percent(share)}</b></dd>
      </div>)}</dl>
      <p>{active?percent(percentage(n.pro+n.unlimited,active))+" en planes Pro o Ilimitado.":"Todavía no hay planes vigentes."} Las asignaciones manuales también cuentan.</p>
    </section>
    <section className="bh-card">
      <div className="bh-between">
        <h2>Negocios adheridos</h2>
        <PanelLink href="/admin/establecimientos" className="bh-back">Gestionar <ArrowUpRight size={16} aria-hidden="true"/></PanelLink>
      </div>
      <p>Estado actual de todos los establecimientos</p>
      <dl>{([["approved","Aprobados",n.approved],["pending_review","En revisión",n.pending],
        ["suspended","Suspendidos",n.suspended],["rejected","Rechazados",n.rejected]] as const).map(([key,label,count])=>
        <div className="mt-line" key={key}><dt><PanelLink href={"/admin/establecimientos?estado="+key}>{label}</PanelLink></dt><dd>{number(count)}</dd></div>)}</dl>
      {n.unpaid>0 && <p>{number(n.unpaid)} aprobados sin plan vigente.</p>}
      {n.due>0 && <p role="status">{number(n.due)} cambios de plan pendientes después del cierre.</p>}
      <h3>Rubros con más negocios aprobados</h3>
      {categories.length?<dl>{categories.map(({name,count})=>
        <div key={name} className="mt-line"><dt>{name}</dt><dd>{number(count)}</dd></div>)}</dl>:
        <p>Cuando apruebes el primer negocio, vas a ver su rubro acá.</p>}
    </section>
  </div>;
}
