import Link from "next/link";
import {Check,Plus,Store,UserRound} from "lucide-react";
import {getRuntimeDb} from "@/db";
import {plans,type PlanCode} from "@/db/schema/plans";
import {planNames} from "@/components/management/bahia";

const steps=[
  {title:"Quiero reservar",icon:UserRound,items:[
    "Buscá un servicio o local. Podés elegir un barrio y una fecha.",
    "Elegí profesional y adicionales. El calendario te muestra qué días hay lugar y a qué hora.",
    "Completá tus datos y confirmá. Guardá el código para vincular la reserva en Mis turnos.",
  ],link:"/#directorio",action:"Buscar un turno"},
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
  ["¿Cómo activo un plan pago?","Los cambios de plan los gestiona la administración. El alta comienza en Free una vez aprobado el establecimiento. No hay débitos automáticos."],
];

const visibility={free:"Visibilidad estándar",pro:"Visibilidad intermedia",unlimited:"Visibilidad prioritaria"};
function tariff(code:PlanCode){
  if(code==="free")return "$ 0";
  const price=code==="pro"?process.env.PLAN_PRO_ARS:process.env.PLAN_UNLIMITED_ARS;
  if(!price || !/^[1-9]\d{0,8}$/.test(price))return null;
  return "$ "+Number(price).toLocaleString("es-AR");
}
export async function Information(){
  const catalog=await getRuntimeDb().select({code:plans.code,limit:plans.monthlyBookingLimit,
    people:plans.maxProfessionalsIncluded,deposit:plans.depositsEnabled}).from(plans).orderBy(plans.directoryPriority);
  return <>
    <section className="tb-info" id="como-funciona" tabIndex={-1}>
      <h2>Cómo funciona</h2>
      <div className="tb-guides">
        {steps.map(({title,items,icon:Icon,link,action})=><div key={title}>
          <h3><Icon aria-hidden="true" size={23}/>{title}</h3>
          <ol>{items.map((item,index)=><li key={item}><span aria-hidden="true">{index+1}</span>{item}</li>)}</ol>
          <Link className="bh-back" href={link}>{action}</Link>
        </div>)}
      </div>
    </section>
    <section className="tb-info" id="aranceles" tabIndex={-1}>
      <h2>Aranceles</h2>
      <p>Planes por establecimiento en pesos argentinos. Reservar como cliente es gratis.</p>
      <div className="tb-plans">
        {catalog.map(({code,limit,people,deposit})=>{
          const price=tariff(code);
          const benefits=[limit===null?"Turnos ilimitados":limit+" turnos al mes",
            people===1?"1 profesional":"Hasta "+people+" profesionales incluidos",
            visibility[code]+" en el directorio","Agenda web y carga manual"];
          if(deposit)benefits.push("Señas con Mercado Pago en pruebas");
          return <div key={code} className="tb-plan" data-plan={code}>
            <h3>{planNames[code]}</h3>
            <p><strong>{price??"A confirmar"}</strong> {price&&<small>/ mes</small>}</p>
            <ul>{benefits.map(b=><li key={b}><Check size={17} aria-hidden="true"/>{b}</li>)}</ul>
          </div>;
        })}
      </div>
      <p>El alta y los cambios de plan requieren aprobación. La gestión de varias agendas desde el panel y los cobros reales todavía no están habilitados.</p>
    </section>
    <section className="tb-info tb-faq" id="preguntas" tabIndex={-1}>
      <h2>Preguntas frecuentes</h2>
      <div>{questions.map(([q,a])=><details key={q}>
        <summary>{q}<Plus size={20} aria-hidden="true"/></summary>
        <p>{a}</p></details>)}</div>
    </section>
  </>;
}
