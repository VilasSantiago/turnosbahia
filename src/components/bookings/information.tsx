import Link from "next/link";
import {Check,Plus,Store,UserRound} from "lucide-react";
import {getRuntimeDb} from "@/db";
import type {PlanCode} from "@/db/schema/plans";
import {paymentConfig} from "@/modules/payments/config";
import {listPlans} from "@/modules/subscriptions/plans.repo";

const steps=[
  {title:"Quiero reservar",icon:UserRound,items:[
    "Buscá un servicio o local. Podés elegir un barrio y una fecha.",
    "Elegí profesional y adicionales. El calendario te muestra qué días hay lugar y a qué hora.",
    "Completá tus datos y confirmá. Guardá el código para vincular la reserva en Mis turnos.",
  ],link:"#directorio",action:"Buscar un turno"},
  {title:"Tengo un negocio",icon:Store,items:[
    "Creá tu cuenta, confirmá el correo y cargá los datos de tu local para su revisión.",
    "Configurá servicios, precios y horarios. Podés dividir la jornada y bloquear días o franjas.",
    "Cuando tu local esté aprobado, compartí tu perfil. Gestioná las reservas web y presenciales en la misma agenda.",
  ],link:"/registro?negocio=1",action:"Registrar mi negocio"},
];
const questions=[
  ["¿Necesito una cuenta para reservar?","No. Al reservar ingresás tus datos y recibís un código en pantalla. Guardalo para vincular el turno a tu correo."],
  ["¿Cómo cambio o cancelo un turno?","Entrá a Mis turnos con tu DNI y correo. La primera vez, agregá el código de la reserva. Verificá el acceso y elegí el turno para ver las opciones y los plazos del local."],
  ["¿Qué pasa si un día no tiene horarios?","Podés ver el horario de atención aunque la agenda esté completa. Elegí otro día destacado en el calendario o cambiá de profesional."],
  ["¿Cómo funciona Cerca de mí?","Si das permiso, tu dispositivo busca tu barrio en el mapa de Bahía Blanca. Podés corregirlo antes de buscar. Solo se envía el barrio elegido. Los locales se filtran por la zona que informaron, sin calcular distancias exactas."],
  ["¿Qué turnos cuentan para el límite del plan?","Cuentan las reservas web y manuales en el mes en que se crean. Reprogramar no suma otro turno. Una ausencia o cancelación del cliente mantiene el consumo. Si cancela el profesional antes de empezar, el cupo vuelve al mes original."],
  ["¿Cómo activo un plan pago?","Los cambios de plan los gestiona la administración. Una vez aprobado tu negocio, empezás con el plan gratuito. Los importes en dólares se convierten a pesos argentinos al momento del pago. No hay débitos automáticos."],
];

const benefits = {
  free: ["Enlace propio para recibir reservas", "Servicios adicionales", "Soporte técnico por correo"],
  pro: ["Posicionamiento preferencial en el directorio", "Avisos por correo electrónico", "Soporte prioritario por correo"],
  unlimited: ["Ubicación destacada al inicio del directorio", "Avisos por correo electrónico", "Soporte prioritario",
    "Notificaciones por WhatsApp (próximamente)", "API para integrar el turnero en tu web (próximamente)"],
} satisfies Record<PlanCode, string[]>;

const planActions: Record<PlanCode, { label: string; href: string; primary?: boolean; badge?: string }> = {
  free: { label: "Empezar gratis", href: "/registro?negocio=1&plan=free" },
  pro: { label: "Solicitar plan Pro", href: "/registro?negocio=1&plan=pro", primary: true, badge: "Recomendado" },
  unlimited: { label: "Solicitar Ilimitado", href: "/registro?negocio=1&plan=unlimited" },
};

function referenceArs(code: PlanCode): number | null {
  const raw = code === "pro" ? process.env.PLAN_PRO_ARS : code === "unlimited" ? process.env.PLAN_UNLIMITED_ARS : undefined;
  if (!raw || !/^[1-9]\d{2,8}$/.test(raw.trim())) return null;
  return Number(raw.trim());
}

export async function Information(){
  const catalog=await listPlans(getRuntimeDb());
  const depositsLive=Boolean(paymentConfig());
  return <>
    <section className="tb-info" id="como-funciona" tabIndex={-1}>
      <h2>Cómo funciona</h2>
      <div className="tb-guides">
        {steps.map(({title,items,icon:Icon,link,action})=><div key={title}>
          <h3><Icon aria-hidden="true" size={23}/>{title}</h3>
          <ol>{items.map((item,index)=><li key={item}><span aria-hidden="true">{index+1}</span>{item}</li>)}</ol>
          {link.startsWith("#") ? <a className="bh-back" href={link}>{action}</a>
            : <Link className="bh-back" href={link}>{action}</Link>}
        </div>)}
      </div>
    </section>
    <section className="tb-info" id="aranceles" tabIndex={-1}>
      <h2>Aranceles</h2>
      <p>Precios mensuales por establecimiento. Los planes pagos se abonan en pesos argentinos al cambio del día de pago. Reservar como cliente es gratis.</p>
      <div className="tb-plans">
        {catalog.map(plan=>{
          const {code, name, monthlyBookingLimit:limit, maxProfessionalsIncluded:people, monthlyPriceUsd:price}=plan;
          const items=[
            limit===null?"Turnos ilimitados":limit+" turnos al mes",
            people===1?"1 profesional con agenda activa":`Múltiples profesionales, consultorios o canchas (${people} agendas incluidas)`,
            ...(plan.depositsEnabled?[
              depositsLive?"Cobro automático de señas con Mercado Pago":"Cobro automático de señas con Mercado Pago (próximamente)",
              depositsLive?"Saldo a favor por cancelaciones en plazo":"Saldo a favor por cancelaciones en plazo (próximamente)",
            ]:[]),
            ...benefits[code],
          ];
          const action=planActions[code];
          const arsRef=referenceArs(code);
          return <div key={code} className="tb-plan" data-plan={code}>
            <div className="tb-plan-head">
              <h3>{name}</h3>
              {action.badge && <span className="bh-tag tb-plan-badge">{action.badge}</span>}
            </div>
            <p><strong>{price===0?"Gratis":`USD ${price.toLocaleString("es-AR")}`}</strong>{price>0&&<small> / mes</small>}
              {arsRef && <span className="tb-plan-ars">Ref. aprox. ${arsRef.toLocaleString("es-AR")} ARS</span>}</p>
            <ul>{items.map(item=><li key={item}><Check size={17} aria-hidden="true"/>{item}</li>)}</ul>
            <div className="tb-plan-cta">
              <Link href={action.href} className={action.primary?"bh-button":"bh-button bh-secondary"}>{action.label}</Link>
            </div>
          </div>;
        })}
      </div>
      <p>Todos los planes incluyen enlace propio y servicios adicionales. El alta y los cambios de plan requieren aprobación y no generan débitos automáticos. El cobro de señas con Mercado Pago se habilita de forma progresiva para locales verificados.</p>
    </section>
    <section className="tb-info tb-faq" id="preguntas" tabIndex={-1}>
      <h2>Preguntas frecuentes</h2>
      <div>{questions.map(([q,a])=><details key={q}>
        <summary>{q}<Plus size={20} aria-hidden="true"/></summary>
        <p>{a}</p></details>)}</div>
    </section>
  </>;
}
