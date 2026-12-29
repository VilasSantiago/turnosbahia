import Form from "next/form";
import { PanelLink } from "@/components/management/panel-link";
import { CalendarDays, CalendarCheck2, ChartColumn, Store, UserRoundPlus } from "lucide-react";
import { NetworkSummary, number, percent } from "./network";
import { getRuntimeEnv } from "@/lib/env";
import { aggregate } from "@/modules/metrics/aggregate";
import { Traffic, BookingValue, Expenses } from "./details";
import { LinkBuilder } from "./tools";
import { Trend } from "./trend";
import type { Businesses } from "@/modules/metrics/businesses.repo";
import { comparison, dailySeries, percentage, periods, shiftDay, totals, type Range } from "@/modules/metrics/summary";
import "./metrics.css";

const display=(iso:string)=>iso.split("-").reverse().join("/");
const path="/admin/metricas";

function Change({value,before}:{value:number;before:number}){
  const change=comparison(value,before);
  return <small>{change===null?before===value?"Sin variación":"Sin base previa":
    (change>0?"+":"")+percent(change)+" vs. anterior"}</small>;
}

export function Dashboard({data,period}:{data:Businesses;period:Range}){
  const {recent,prior}=dailySeries(period,data.registrations,data.events);
  const stats=totals(recent),before=totals(prior);
  const captureEnabled=process.env.SITE_METRICS_ENABLED==="1";
  const report=data.metrics?aggregate(data.metrics,period,captureEnabled):null;
  const viewVisits=!!report && (captureEnabled || report.visits>0) && !!data.metrics?.firstEntry && data.metrics.firstEntry<=period.end;
  const cancelled=stats.clientCancelled+stats.shopCancelled;
  return <div className="mt-board">
    <div className="bh-between mt-title">
      <h1>Métricas</h1>
      <nav className="mt-seg" aria-label="Duración del período">
        {periods.map(days=><PanelLink key={days} prefetch={false}
          href={path+"?dias="+days+(period.end===period.today?"":"&hasta="+period.end)}
          aria-current={days===period.days?"page":undefined}>
          {days===1?(period.end===period.today?"Hoy":"1 día"):days+" días"}
        </PanelLink>)}
      </nav>
    </div>
    <div className="bh-between mt-filters">
      <div>
        <strong>{display(period.start)}{period.days>1?" – "+display(period.end):""} · Argentina</strong>
        <p>Comparado con {display(period.previous)}{period.days>1?" – "+display(shiftDay(period.start,-1)):""}
          {period.end===period.today && " · Hoy todavía está en curso"}</p>
      </div>
      <Form action={path} prefetch={false}>
        <input type="hidden" name="dias" value={period.days}/>
        <label>Hasta<input name="hasta" type="date" defaultValue={period.end} key={period.end}
          min="2000-01-01" max={period.today} required/></label>
        <button className="bh-button" type="submit">Consultar</button>
        {period.end!==period.today && <PanelLink className="bh-back" href={path+"?dias="+period.days}>Hoy</PanelLink>}
      </Form>
    </div>
    <section className="mt-strip" aria-label="Indicadores principales">
      <div><span><Store aria-hidden="true"/>Negocios aprobados</span>
        <strong>{number(data.network.approved)}</strong><small>{number(data.network.pending)} en revisión hoy</small></div>
      <div><span><UserRoundPlus aria-hidden="true"/>Solicitudes de alta</span>
        <strong>{number(stats.signups)}</strong><Change value={stats.signups} before={before.signups}/></div>
      <div><span><CalendarDays aria-hidden="true"/>Reservas creadas</span>
        <strong>{number(stats.created)}</strong><Change value={stats.created} before={before.created}/></div>
      <div><span><CalendarCheck2 aria-hidden="true"/>Atenciones registradas</span>
        <strong>{number(stats.completed)}</strong><Change value={stats.completed} before={before.completed}/></div>
    </section>
    {report && <section className="mt-strip mt-highlight" aria-label="Tráfico y actividad comercial">
      <div><span>Entradas al sitio</span>
        <strong>{viewVisits?number(report.visits):"—"}</strong>
        {viewVisits && captureEnabled && data.metrics?.firstEntry && data.metrics.firstEntry<=period.previous?
          <Change value={report.visits} before={report.priorVisits}/>:<small>Sin comparación completa</small>}</div>
      <div><span>Confirmados y atendidos</span><strong>{number(report.now.booked)}</strong>
        <Change value={report.now.booked} before={report.previous.booked}/></div>
      <div><span>Valor reservado · ARS</span><strong>{number(report.now.gross)}</strong>
        <Change value={report.now.gross} before={report.previous.gross}/></div>
      <div><span>Reservas online vigentes o atendidas</span><strong>{number(report.now.online)}</strong>
        <Change value={report.now.online} before={report.previous.online}/></div>
    </section>}
    {!report && <p className="bh-note">Falta habilitar las consultas de tráfico, importes y gastos en la base de datos.</p>}
    <Trend key={String(viewVisits)+String(!!report)} measured={viewVisits} booked={!!report}
      rows={recent.map(({day,created,signups,completed},i)=>({day,created,signups,completed,
        visits:report?.days[i]?.visits??null,booked:report?.days[i]?.booked??0}))}/>
    {report && data.metrics && <Traffic report={report} period={period} firstEntry={data.metrics.firstEntry}/>}
    {report && data.metrics && <div className="mt-split">
      <BookingValue report={report} shops={data.metrics.activeShops}/>
      <Expenses page={data.page} metrics={data.metrics} period={period}/>
    </div>}
    <div className="mt-split">
      <section className="bh-card">
        <h2><ChartColumn aria-hidden="true"/>Actividad de las agendas</h2>
        <p>Acciones registradas en el período, aunque el turno sea de otra fecha.</p>
        <dl>{([["Reservas online",stats.online],["Cargas manuales",stats.manual],["Reprogramaciones",stats.rescheduled],
          ["Cancelaciones de clientes",stats.clientCancelled],["Cancelaciones del negocio",stats.shopCancelled],
          ["Ausencias",stats.absent]] as const).map(([name,n])=>
          <div className="mt-line" key={name}><dt>{name}</dt><dd>{number(n)}</dd></div>)}</dl>
        <p>{stats.created>0 && percent(percentage(stats.online,stats.created))+" de las altas de turno fueron online. "}
          {cancelled>0 && number(cancelled)+" cancelaciones en total."}</p>
        <p>Las reservas creadas incluyen las que luego se cancelaron o quedaron pendientes de pago.</p>
      </section>
      <section className="bh-card">
        <h2>Ingresos por suscripciones</h2>
        <p>Los cobros reales están desactivados en el piloto.</p>
        <div className="mt-line"><span>Recaudación real</span><b>Sin cobros</b></div>
        <div className="mt-line"><span>Pagos simulados</span><b>{number(stats.testPayments)}</b></div>
        <div className="mt-line"><span>Importe simulado</span><b>ARS {number(stats.testRevenue)}</b></div>
        <p>Se cuentan las cuotas verificadas por el simulador. Las asignaciones manuales de planes y las señas de los negocios quedan fuera.</p>
      </section>
    </div>
    <NetworkSummary network={data.network} categories={data.categories}/>
    <LinkBuilder origin={new URL(getRuntimeEnv().APP_URL).origin}/>
  </div>;
}
