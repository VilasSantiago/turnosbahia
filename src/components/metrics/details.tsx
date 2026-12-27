import { randomUUID } from "node:crypto";
import Link from "next/link";
import { Globe, Wallet, CalendarCheck } from "lucide-react";
import { MutationForm,Submit } from "@/components/management/forms";
import type { Metrics,Report } from "@/modules/metrics/aggregate";
import { cancelExpense } from "@/modules/metrics/actions";
import { channels, landings } from "@/modules/metrics/source";
import { percentage, type Range } from "@/modules/metrics/summary";
import { expenseCategories, type Currency } from "@/modules/metrics/expenses";
import { number,percent } from "./network";
import { AddExpense } from "./tools";

const money=(amount:number,currency:Currency="ARS")=>currency+" "+amount.toLocaleString("es-AR",{maximumFractionDigits:2});
const date=(day:string)=>day.split("-").reverse().join("/");

export function Traffic({report,firstEntry,period}:{report:Report;firstEntry:string|null;period:Range}){
  const enabled=process.env.SITE_METRICS_ENABLED==="1";
  const {sources,visits,pages}=report;
  const groups={search:0,social:0,referral:0,direct:0};
  for(const [key,n] of sources){
    if(["google","bing","search"].includes(key))groups.search+=n;
    else if(["instagram","facebook","whatsapp","tiktok","x","telegram","linkedin","youtube"].includes(key))groups.social+=n;
    else if(key==="direct")groups.direct+=n;
    else groups.referral+=n;
  }
  return <section className="bh-card mt-traffic">
    <h2><Globe aria-hidden="true"/>De dónde llegan</h2>
    {!enabled && <p className="bh-note">La medición de nuevas entradas está desactivada.</p>}
    {firstEntry && firstEntry>period.start && <p>Primer registro el {date(firstEntry)}. No hay medición anterior.</p>}
    {visits>0?<><div className="mt-groups">
      {([["Buscadores",groups.search],["Redes y mensajería",groups.social],["Otros enlaces y campañas",groups.referral],
        ["Directo o desconocido",groups.direct]] as const).map(([name,count])=>
        <div key={name}><span>{name}</span><strong>{number(count)}</strong><small>{percent(percentage(count,visits))}</small></div>)}
    </div>
    <div className="mt-split">
      <div><h3>Plataformas y canales</h3>
        <dl>{sources.map(([key,count])=><div className="mt-line" key={key}>
          <dt>{channels[key]}</dt><dd>{number(count)} <b>{percent(percentage(count,visits))}</b></dd>
        </div>)}</dl>
      </div>
      <div><h3>Primera página</h3>
        <dl>{pages.map(([key,count])=><div className="mt-line" key={key}>
          <dt>{landings[key]}</dt><dd>{number(count)} <b>{percent(percentage(count,visits))}</b></dd>
        </div>)}</dl>
      </div>
    </div></>:<p className="mt-blank">Sin entradas medidas en estas fechas.</p>}
    <p>Contamos entradas visibles, no personas únicas. Estimamos el origen por la etiqueta del enlace o el sitio de referencia. Un enlace sin origen puede figurar como directo. No conocemos las palabras buscadas.</p>
  </section>;
}

export function BookingValue({report,shops}:{report:Report;shops:number}){
  const n=report.now;
  const closed=n.booked+n.cancelled+n.absent;
  return <section className="bh-card">
    <h2><CalendarCheck aria-hidden="true"/>Valor de los turnos</h2>
    <p>Reservas creadas en el período según su estado actual</p>
    <dl>
      <div className="mt-line"><dt>Confirmados ({number(n.confirmed)})</dt><dd>{money(n.confirmedValue)}</dd></div>
      <div className="mt-line"><dt>Atendidos ({number(n.completed)})</dt><dd>{money(n.completedValue)}</dd></div>
      <div className="mt-line"><dt>Total reservado</dt><dd>{money(n.gross)}</dd></div>
      <div className="mt-line"><dt>Ticket promedio</dt><dd>{n.booked?money(n.gross/n.booked):"—"}</dd></div>
      <div className="mt-line"><dt>Negocios con reservas vigentes o atendidas</dt><dd>{number(shops)}</dd></div>
      <div className="mt-line"><dt>Cancelaciones</dt><dd>{percent(percentage(n.cancelled,closed))}</dd></div>
      <div className="mt-line"><dt>Ausencias sobre atenciones y faltas</dt><dd>{percent(percentage(n.absent,n.completed+n.absent))}</dd></div>
    </dl>
    <p>Valor de los servicios con adicionales. No acredita cobros del negocio ni ingresos para Turnos Bahía.
      {n.minimum>0 && " "+number(n.minimum)+" turnos tienen precio «desde». El importe es un mínimo."}</p>
    <p>La tasa de cancelación excluye las operaciones pendientes de pago y vencidas.</p>
  </section>;
}

export function Expenses({metrics:m,period,page}:{metrics:Metrics;period:Range;page:number}){
  const link=(n:number)=>`/admin/metricas?dias=${period.days}&hasta=${period.end}&gastos=${n}#gastos`;
  return <section className="bh-card" id="gastos">
    <h2><Wallet aria-hidden="true"/>Gastos operativos</h2>
    <p>Facturas cargadas a mano. No se consultan los saldos de los proveedores.</p>
    {m.expenseCount>0?<>
      <div className="mt-line"><span>Pagos en pesos</span><b>{money(m.ars/100)}</b></div>
      <div className="mt-line"><span>Pagos en dólares</span><b>{money(m.usd/100,"USD")}</b></div>
      {m.converted!==null?<div className="mt-line"><span>Total en pesos</span><b>{money(m.converted/100)}</b></div>:
        <p>Hay facturas en USD sin cotización. Se muestran los totales por separado.</p>}
    </>:<p className="mt-blank">Sin gastos registrados en este período.</p>}
    <AddExpense key={m.expenseCount+"-"+period.end} id={randomUUID()} start={period.start} end={period.end}/>
    {m.expenses.map(e=><details key={e.id} className="mt-expense">
      <summary>{date(e.day)} · {expenseCategories[e.category]} · {money(e.cents/100,e.currency)}</summary>
      {e.rate && <p>Tipo de cambio · {money(e.rate/100)} por dólar</p>}
      <MutationForm action={cancelExpense}>
        <input type="hidden" name="id" value={e.id}/>
        <label><input type="checkbox" required name="confirm" value="yes"/> Confirmo que este gasto se registró por error</label>
        <Submit secondary>Anular gasto</Submit>
      </MutationForm>
    </details>)}
    <div className="bh-between">
      {page>1 && <Link className="bh-back" href={link(page-1)}>Anteriores</Link>}
      {page*10<m.expenseCount && <Link className="bh-back" href={link(page+1)}>Siguientes</Link>}
    </div>
  </section>;
}
