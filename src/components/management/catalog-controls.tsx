"use client";

import { useId, useState } from "react";
import { Plus, X } from "lucide-react";

export function DepositFields({ type, value }: {type:string;value:string}) {
  const [choice,setChoice] = useState(type);
  return <>
    <label>Seña
      <select name="depositType" value={choice} onChange={e=>setChoice(e.target.value)}>
        <option value="none">Sin seña</option>
        <option value="fixed">Importe fijo</option>
        <option value="percentage">Porcentaje</option>
      </select>
    </label>
    {choice!=="none" && <>
      <label>{choice==="percentage" ? "Porcentaje (hasta 100)" : "Importe de seña ($)"}
        <input name="deposit" required inputMode="decimal" defaultValue={value} maxLength={13}/>
      </label>
      <label className="bh-check"><input type="checkbox" name="consent" value="yes" required/>
        Acepto que, ante una cancelación en plazo o del profesional, se emita un crédito sin reembolso monetario.
        Tendrá 30 días de vigencia y cubrirá toda la próxima seña en este establecimiento, incluso si aumenta.
      </label>
      <small>En locales de prueba se simula la seña. No se realizan cobros. Si se restituye un crédito, conserva su vencimiento original.</small>
    </>}
  </>;
}

type Range = {start:string;end:string};

export function Hours({range}: {range?:Range}) {
  const [midnight,setMidnight] = useState(range?.end==="24:00");
  return <>
    <label>Desde<input type="time" name="start" required defaultValue={range?.start}/></label>
    {midnight ? <input type="hidden" name="end" value="24:00"/> :
      <label>Hasta<input type="time" name="end" required defaultValue={range?.end==="24:00" ? "" : range?.end}/></label>}
    <label className="bh-check"><input type="checkbox" checked={midnight}
      onChange={e=>setMidnight(e.target.checked)}/>Hasta medianoche</label>
  </>;
}

export function SpecialHours({ranges}: {ranges:Range[]}) {
  const [special,setSpecial] = useState(ranges.length>0);
  const [rows,setRows] = useState(()=>(ranges.length ? ranges : [undefined]).map((range,i)=>({key:String(i),range})));
  return <>
    <label>Atención
      <select name="mode" value={special ? "special" : "closed"} onChange={e=>setSpecial(e.target.value==="special")}>
        <option value="closed">Día cerrado</option>
        <option value="special">Horario especial</option>
      </select>
    </label>
    {special && <div className="bh-wide bh-stack">
      {rows.map((row,i)=><fieldset className="bh-row" key={row.key}>
        <legend>Franja {i+1}</legend><Hours range={row.range}/>
        {rows.length>1 && <button type="button" className="bh-back" onClick={()=>setRows(rows.filter(r=>r!==row))}>
          <X size={16} aria-hidden="true"/>Quitar franja {i+1}
        </button>}
      </fieldset>)}
      <button type="button" className="bh-back" onClick={()=>setRows([...rows,{key:crypto.randomUUID(),range:undefined}])}>
        <Plus size={17} aria-hidden="true"/>Agregar franja
      </button>
    </div>}
  </>;
}

export function PreviewPicker({services,addons,service,selected}: {
  services:{id:string;name:string}[];
  addons:{id:string;name:string;service:string|null}[];
  service:string;selected:string[];
}) {
  const [current,setCurrent] = useState(service);
  const label = useId();
  const visible = addons.filter(a=>!a.service || a.service===current);
  return <>
    <label>Servicio
      <select required name="servicio" value={current} onChange={e=>setCurrent(e.target.value)}>
        {services.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
    </label>
    {!!visible.length && <div className="bh-wide" role="group" aria-labelledby={label}>
      <strong id={label}>Adicionales</strong>
      <div className="bh-row">{visible.map(a=><label key={a.id} className="bh-check">
        <input type="checkbox" name="extra" value={a.id} defaultChecked={selected.includes(a.id)}/>{a.name}
      </label>)}</div>
    </div>}
  </>;
}
