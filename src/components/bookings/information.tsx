import Link from "next/link";
import {Check,Plus,Store,UserRound} from "lucide-react";
import {getRuntimeEnv} from "@/lib/env";
import {getRuntimeDb} from "@/db";
import type {PlanCode} from "@/db/schema/plans";
import {paymentConfig} from "@/modules/payments/config";
import {billingConfig} from "@/modules/subscriptions/billing";
import {catalog as listPrices} from "@/modules/subscriptions/billing.repo";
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
  ["¿Cómo activo un plan pago?","Al aprobarse tu negocio empezás gratis. Cuando habilitemos las suscripciones, vas a poder aceptar el precio en pesos y la renovación mensual en Mis establecimientos. El plan se activa cuando Mercado Pago confirma el pago."],
];

const benefits = {
  free: ["Enlace propio para recibir reservas", "Servicios adicionales", "Soporte técnico por correo"],
  pro: ["Posicionamiento preferencial en el directorio", "Soporte prioritario por correo"],
  unlimited: ["Ubicación destacada al inicio del directorio", "Soporte prioritario",
    "Notificaciones por WhatsApp (próximamente)", "API para integrar el turnero en tu web (próximamente)"],
} satisfies Record<PlanCode, string[]>;

const planActions: Record<PlanCode, { label: string; href: string; primary?: boolean; badge?: string }> = {
  free: { label: "Empezar gratis", href: "/registro?negocio=1&plan=free" },
  pro: { label: "Registrarme para Pro", href: "/registro?negocio=1&plan=pro", primary: true, badge: "Recomendado" },
  unlimited: { label: "Registrarme para Ilimitado", href: "/registro?negocio=1&plan=unlimited" },
};

export async function Information(){
  const catalog=await listPlans(getRuntimeDb());
  const prices=billingConfig()?await listPrices(getRuntimeDb()):[];
  const depositsLive=Boolean(paymentConfig());
  const emailLive=getRuntimeEnv().EMAIL_TRANSPORT_MODE==="resend";
  return <>
    <section className="tb-info" id="como-funciona" tabIndex={-1}>
      <h2>Cómo funciona</h2>
      {!emailLive && <p className="bh-note">Durante las pruebas no enviamos avisos ni códigos de acceso a Mis turnos. Guardá el comprobante y contactá al local para cambiar o cancelar una reserva.</p>}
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
      <p>Precios mensuales por establecimiento. Los valores en dólares son de referencia. Antes de suscribirte vas a ver el importe mensual en pesos argentinos. Reservar como cliente es gratis.</p>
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
            ...(code==="free" ? [] : [emailLive ? "Avisos por correo electrónico" : "Avisos por correo electrónico (próximamente)"]),
            ...benefits[code],
          ];
          const action=planActions[code];
          const arsRef=prices.find(p=>p.plan===code)?.ars;
          return <div key={code} className="tb-plan" data-plan={code}>
            <div className="tb-plan-head">
              <h3>{name}</h3>
              {action.badge && <span className="bh-tag tb-plan-badge">{action.badge}</span>}
            </div>
            <p><strong>{price===0?"Gratis":`USD ${price.toLocaleString("es-AR")}`}</strong>{price>0&&<small> / mes</small>}
              {arsRef && <span className="tb-plan-ars">Simulación · ARS {arsRef.toLocaleString("es-AR")}</span>}</p>
            <ul>{items.map(item=><li key={item}><Check size={17} aria-hidden="true"/>{item}</li>)}</ul>
            <div className="tb-plan-cta">
              <Link href={action.href} className={action.primary?"bh-button":"bh-button bh-secondary"}>{action.label}</Link>
            </div>
          </div>;
        })}
      </div>
      <p>Todos los planes incluyen enlace propio y servicios adicionales. El alta requiere aprobación. Durante el piloto no se realizan cobros. {!depositsLive && "Las señas y el saldo a favor aún no están habilitados."}</p>
    </section>
    <section className="tb-info tb-faq" id="preguntas" tabIndex={-1}>
      <h2>Preguntas frecuentes</h2>
      <div>{questions.map(([q,a])=><details key={q}>
        <summary>{q}<Plus size={20} aria-hidden="true"/></summary>
        <p>{a}</p></details>)}</div>
    </section>
  </>;
}
