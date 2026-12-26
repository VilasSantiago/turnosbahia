import type { ReactNode } from "react";
import { CalendarClock, Clock3, PackagePlus, Plus, Scissors } from "lucide-react";
import { utcToLocalParts } from "@/lib/time";
import type { Workspace } from "@/modules/catalog/repo";
import type { Command } from "@/modules/catalog/commands";
import { saveCatalog } from "@/modules/catalog/actions";
import { offeredServices, previewDay } from "@/modules/catalog/preview";
import { MutationForm, Submit } from "./forms";
import { DepositFields, Hours, PreviewPicker, SpecialHours } from "./catalog-controls";

const days = ["Domingo","Lunes","Martes","Miércoles","Jueves","Viernes","Sábado"];
const ars = new Intl.NumberFormat("es-AR",{ style:"currency",currency:"ARS" });
const money = (amount:number|string) => ars.format(Number(amount));
type Entry = {id?:bigint;version?:string};
function editTime(item:{start:string;end:string}) {
  return {start:item.start.slice(0,5),end:item.end.slice(0,5)};
}
function describeRange(item:{start:string;end:string}) {
  return item.start.slice(0,5) + "–" + item.end.slice(0,5);
}
function Editor({view,op,entry,children,submit,secondary}:{
  view:Workspace;op:Command["op"];entry?:Entry;children?:ReactNode;submit:string;secondary?:boolean;
}) {
  return <MutationForm key={entry?.version} action={saveCatalog}>
    <input type="hidden" name="op" value={op}/>
    <input type="hidden" name="establishmentId" value={String(view.shop.id)}/>
    <input type="hidden" name="professionalId" value={String(view.selected.id)}/>
    {entry?.id && <input type="hidden" name="id" value={String(entry.id)}/>}
    {entry?.version && <input type="hidden" name="version" value={entry.version}/>}
    {children}<Submit secondary={secondary}>{submit}</Submit>
  </MutationForm>;
}

function NumberField({label,name,value,min=0,max=1440,optional=false}:{
  label:string;name:string;value?:number|null;min?:number;max?:number;optional?:boolean;
}) {
  return <label>{label}<input type="number" name={name} min={min} max={max} required={!optional}
    defaultValue={value ?? ""} inputMode="numeric" placeholder={optional ? "Heredar" : undefined}/></label>;
}

function Price({value,optional=false}:{value?:string|null;optional?:boolean}) {
  return <label>Precio en ARS<input name="price" inputMode="decimal" required={!optional} maxLength={13}
    defaultValue={value ?? ""} placeholder={optional ? "Heredar" : "Ej. 12500"}/></label>;
}
function Active({value=true,label="Estado"}:{value?:boolean;label?:string}) {
  return <label>{label}<select name="active" defaultValue={String(value)}>
    <option value="true">Activo</option><option value="false">Inactivo</option>
  </select></label>;
}

function ServiceEditor({view,item}:{view:Workspace;item?:Workspace["services"][number]}) {
  return <Editor view={view} entry={item} op="service" submit={item?"Guardar servicio":"Crear servicio"}>
    <label className="bh-wide">Nombre del servicio<input name="name" required minLength={2} maxLength={100} defaultValue={item?.name}/></label>
    <NumberField label="Duración (min)" name="duration" value={item?.duration} min={1}/>
    <NumberField label="Margen posterior (min)" name="buffer" value={item?.buffer ?? 0} max={1439}/>
    <Price value={item?.price}/>
    <label>Tipo de precio<select name="pricing" defaultValue={item?.pricing}>
      <option value="fixed">Fijo</option><option value="starting_from">Desde</option>
    </select></label>
    <Active value={item?.active}/>
    <label className="bh-wide">Descripción opcional<textarea rows={2} name="description" maxLength={1000} defaultValue={item?.description ?? ""}/></label>
    {view.canDeposit ? <DepositFields type={item?.depositType ?? "none"} value={item?.deposit ?? ""}/> :
      <><input type="hidden" name="depositType" value="none"/>
        <small className="bh-wide">Las señas requieren un establecimiento aprobado con plan Pro o Ilimitado.
          {item?.depositEnabled && " Al guardar se quitará la configuración anterior."}</small></>}
  </Editor>;
}

function AddonEditor({view,item}:{view:Workspace;item?:Workspace["addons"][number]}) {
  return <Editor view={view} entry={item} op="addon" submit={item?"Guardar adicional":"Crear adicional"}>
    <label>Nombre del adicional<input name="name" required minLength={2} maxLength={100} defaultValue={item?.name}/></label>
    <label>Se ofrece en<select name="serviceId" defaultValue={String(item?.serviceId ?? "")}>
      <option value="">Todo el catálogo</option>
      {view.services.map(s=><option key={s.publicId} value={String(s.id)}>{s.name}</option>)}
    </select></label>
    <NumberField label="Minutos extra" name="duration" value={item?.duration ?? 0}/>
    <Price value={item?.price ?? "0"}/><Active value={item?.active}/>
  </Editor>;
}

export function Catalog({view}:{view:Workspace}) {
  const count = view.services.filter(s=>s.active).length;
  return <>
    <section className="bh-card bh-stack">
      <div className="bh-between"><h2><Scissors size={21} aria-hidden="true"/>Servicios</h2>
        <span className="bh-tag">{count} {count === 1 ? "activo" : "activos"}</span></div>
      <p>Los servicios nuevos se asignan a {view.selected.displayName}. Los cambios del servicio se comparten entre agendas.</p>
      <details className="bh-add"><summary><Plus size={18} aria-hidden="true"/>Nuevo servicio</summary>
        <ServiceEditor view={view}/>
      </details>
      {view.services.map(s=>{
        const link = view.assignments.find(a=>a.serviceId===s.id);
        return <div key={s.publicId} className="bh-item">
          <div className="bh-between"><h3>{s.name}</h3>
            <strong>{s.pricing==="starting_from"?"Desde ":""}{money(s.price)}</strong></div>
          <p>{s.duration} min + {s.buffer} min de margen · {!s.active ? "Inactivo" :
            link?.active ? "Asignado a esta agenda" : "Sin asignar a esta agenda"}</p>
          <details><summary>Editar servicio</summary><ServiceEditor view={view} item={s}/></details>
          <details><summary>Asignación y valores para {view.selected.displayName}</summary>
            <p>Dejá los campos vacíos para usar los valores del servicio.</p>
            <Editor view={view} op="assignment" entry={link} submit="Guardar asignación">
              <input type="hidden" name="serviceId" value={String(s.id)}/>
              <Active value={link?.active ?? true} label="Servicio en esta agenda"/>
              <NumberField label="Duración (min)" name="duration" min={1} value={link?.duration} optional/>
              <Price value={link?.price} optional/>
            </Editor>
          </details>
        </div>;
      })}
    </section>
    <section className="bh-card bh-stack">
      <h2><PackagePlus size={21} aria-hidden="true"/>Adicionales</h2>
      <p>Sumá tiempo o precio a un servicio específico o a todo el catálogo.</p>
      <details className="bh-add"><summary><Plus size={18} aria-hidden="true"/>Nuevo adicional</summary><AddonEditor view={view}/></details>
      {view.addons.map(a=><details key={String(a.id)} className="bh-item">
        <summary>{a.name} <span>+{a.duration} min · {money(a.price)} · {a.active?"Activo":"Inactivo"}</span></summary>
        <AddonEditor view={view} item={a}/>
      </details>)}
    </section>
  </>;
}

function Weekday({day=1}:{day?:number}) {
  return <label>Día<select name="day" defaultValue={day}>{[1,2,3,4,5,6,0].map(i=>
    <option key={i} value={i}>{days[i]}</option>)}</select></label>;
}
export function Agenda({view}:{view:Workspace}) {
  const {shop}=view;
  const stamp = (date:Date) => {
    const local=utcToLocalParts(date,shop.timezone);
    return local.date.split("-").reverse().join("/") + " · " + local.time;
  };
  return <>
    <section className="bh-card bh-stack">
      <h2><Clock3 size={21} aria-hidden="true"/>Horario semanal</h2>
      <p>Para trabajar en horario cortado, agregá dos franjas al mismo día. Dividí los turnos nocturnos a medianoche.</p>
      <details className="bh-add"><summary><Plus size={18} aria-hidden="true"/>Nueva franja</summary>
        <Editor view={view} op="shift" submit="Agregar franja"><Weekday/><Hours/></Editor>
      </details>
      <div>{[1,2,3,4,5,6,0].map(day=>{
        const shifts = view.weekly.filter(row=>row.day===day);
        return <div key={day} className="bh-day-row"><h3>{days[day]}</h3>
          <div>{!shifts.length ? <p>Sin atención</p> : shifts.map(row=>
            <details key={String(row.id)}><summary>{describeRange(row)}</summary>
              <Editor view={view} op="shift" entry={row} submit="Guardar franja"><Weekday day={day}/><Hours range={editTime(row)}/></Editor>
              <Editor view={view} op="removeShift" entry={row} submit="Quitar franja" secondary/>
            </details>)}</div>
        </div>;
      })}</div>
    </section>
    <section className="bh-card bh-stack">
      <h2>Excepciones por fecha</h2>
      <p>Un cierre o un horario especial reemplaza el horario habitual solo para ese día.</p>
      <details className="bh-add"><summary><Plus size={18} aria-hidden="true"/>Nueva excepción</summary>
        <Editor view={view} op="exception" submit="Crear excepción">
          <label>Fecha<input name="date" type="date" required/></label>
          <SpecialHours ranges={[]}/><label>Motivo opcional<input name="reason" maxLength={240}/></label>
        </Editor>
      </details>
      {!view.exceptions.length && <p>Sin excepciones.</p>}
      {view.exceptions.map(row=><div key={String(row.id)} className="bh-item">
        <h3>{row.date.split("-").reverse().join("/")} · {row.isClosed?"Cerrado":row.ranges.map(describeRange).join(" · ")}</h3>
        {row.reason && <p>{row.reason}</p>}
        <details><summary>Modificar excepción</summary>
          <Editor view={view} op="exception" entry={row} submit="Guardar excepción">
            <input type="hidden" name="date" value={row.date}/>
            <SpecialHours ranges={row.ranges.map(editTime)}/>
            <label>Motivo opcional<input name="reason" maxLength={240} defaultValue={row.reason ?? ""}/></label>
          </Editor>
          <Editor view={view} op="removeException" entry={row} submit="Restaurar horario semanal" secondary/>
        </details>
      </div>)}
    </section>
    <section className="bh-card bh-stack">
      <h2><CalendarClock size={21} aria-hidden="true"/>Bloqueos</h2>
      <details className="bh-add"><summary><Plus size={18} aria-hidden="true"/>Nuevo bloqueo</summary>
        <Editor view={view} op="block" submit="Bloquear horario">
          <label>Inicio<input name="start" type="datetime-local" required/></label>
          <label>Fin<input name="end" type="datetime-local" required/></label>
          <label>Motivo opcional<input name="reason" maxLength={240}/></label>
        </Editor>
      </details>
      {!view.blocks.length && <p>No hay horarios bloqueados.</p>}
      {view.blocks.map(b=><div className="bh-item bh-between" key={String(b.id)}>
        <div><h3>{stamp(b.startsAt)} a {stamp(b.endsAt)}</h3>{b.reason && <p>{b.reason}</p>}</div>
        <Editor view={view} op="removeBlock" entry={b} submit="Desbloquear" secondary/>
      </div>)}
    </section>
    {view.owner && <details className="bh-card">
      <summary>Reglas de reserva de todo el establecimiento</summary>
      <Editor op="settings" entry={{version:view.shopVersion}} view={view} submit="Guardar reglas">
        <NumberField name="notice" label="Aviso mínimo (min)" max={43200} value={shop.minBookingNoticeMinutes}/>
        <NumberField name="advance" label="Anticipación máxima (días)" min={1} max={365} value={shop.maxBookingAdvanceDays}/>
        <NumberField name="interval" label="Intervalo entre inicios (min)" min={5} max={120} value={shop.slotIntervalMinutes}/>
      </Editor>
    </details>}
  </>;
}

export function AddProfessional({view}:{view:Workspace}) {
  return <details className="bh-card">
    <summary>Agregar profesional</summary>
    <Editor view={view} op="professional" submit="Crear agenda">
      <label>Nombre del profesional<input name="name" autoComplete="off" minLength={2} maxLength={100} required/></label>
    </Editor>
  </details>;
}

export function Availability({view,date,service,extra,now}:{view:Workspace;date:string;service?:string;extra:string[];now:number}) {
  const options=offeredServices(view);
  if (!options.length) return <p className="bh-card">Para calcular horarios, primero asigná un servicio activo a esta agenda.</p>;
  const current=options.find(s=>s.publicId===service) ?? options[0]!;
  let result;
  try {
    result=previewDay(view,date,service ?? current.publicId,extra,now);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
  const repeated = new Set<string>();
  const seen = new Set<string>();
  for (const slot of result?.slots ?? []) {
    if (seen.has(slot.time)) repeated.add(slot.time);
    seen.add(slot.time);
  }
  return <>
    <section className="bh-card bh-stack">
      <h2>Consultar disponibilidad</h2>
      <form method="get" className="bh-row">
        <input type="hidden" name="vista" value="disponibilidad"/>
        <input type="hidden" name="agenda" value={view.selected.publicId}/>
        <label>Fecha<input name="fecha" type="date" required defaultValue={date}/></label>
        <PreviewPicker services={options.map(s=>({id:s.publicId,name:s.name}))}
          addons={view.addons.filter(a=>a.active).map(a=>({id:String(a.id),name:a.name,
            service:a.serviceId ? options.find(s=>s.id===a.serviceId)?.publicId ?? "" : null})).filter(a=>a.service!=="")}
          service={current.publicId} selected={extra}/>
        <button className="bh-button" type="submit">Ver horarios</button>
      </form>
    </section>
    {!result ? <p className="bh-card" role="alert">Revisá la fecha, los adicionales y los importes seleccionados.</p> :
      <section className="bh-card bh-stack" aria-label="Resultado de disponibilidad">
        <div className="bh-between"><h2>{current.name} · {date.split("-").reverse().join("/")}</h2>
          <strong>{result.pricing==="starting_from"?"Desde ":""}{money(result.price/100)}</strong></div>
        <p>{result.duration} min de atención · {result.occupied-result.duration} min de margen
          {result.deposit>0 ? " · Seña estimada de " + money(result.deposit/100) : ""}</p>
        {result.slots.length ? <ul className="bh-slots">{result.slots.map(slot=>
          <li key={slot.start}><time dateTime={new Date(slot.start).toISOString()}>{slot.time}</time>
            {repeated.has(slot.time) && <small> UTC{slot.offsetMinutes/60}</small>}</li>)}</ul>
          : <p className="bh-note">No hay horarios disponibles para este día. Revisá las franjas, las excepciones y la anticipación mínima.</p>}
        <small>Vista previa de la agenda. Esta consulta no reserva turnos.</small>
      </section>}
  </>;
}
