"use client";

import { useActionState, useState } from "react";
import { Copy, Plus, Link2 } from "lucide-react";
import { campaignChannels, campaignLink, channels, type CampaignChannel } from "@/modules/metrics/source";
import { addExpense } from "@/modules/metrics/actions";
import { expenseCategories, expenseEstimate, type Currency } from "@/modules/metrics/expenses";

export function LinkBuilder({origin}:{origin:string}){
  const [channel,setChannel]=useState<CampaignChannel>("instagram");
  const [message,setMessage]=useState("");
  const url=campaignLink(origin,channel);
  async function copy(){
    try{await navigator.clipboard.writeText(url);setMessage("Enlace copiado.");}
    catch{setMessage("Seleccioná el enlace para copiarlo manualmente.");}
  }
  return <section className="bh-card bh-stack">
    <h2><Link2 aria-hidden="true"/>Enlaces por plataforma</h2>
    <p>Usá un enlace distinto en cada canal. La etiqueta identifica dónde lo compartiste, incluso si la app oculta el origen.</p>
    <label>Plataforma
      <select value={channel} onChange={e=>{setChannel(e.target.value as CampaignChannel);setMessage("");}}>
        {campaignChannels.map(key=><option value={key} key={key}>{channels[key]}</option>)}
      </select>
    </label>
    <code className="bh-share-url" translate="no">{url}</code>
    <button className="bh-button bh-secondary" type="button" onClick={copy}><Copy size={17} aria-hidden="true"/>Copiar enlace</button>
    {message && <p role="status">{message}</p>}
  </section>;
}

export function AddExpense({id,start,end}:{id:string;start:string;end:string}){
  const [currency,setCurrency]=useState<Currency>("ARS");
  const [amount,setAmount]=useState("");
  const [rate,setRate]=useState("");
  const [state,submit,pending]=useActionState(addExpense,{});
  const result=expenseEstimate([{currency,amount}],rate);
  return <details className="mt-add">
    <summary>Registrar gasto</summary>
    <form action={submit} className="bh-stack">
      <input type="hidden" name="id" value={id}/>
      <div className="mt-cost">
        <label>Fecha de pago<input name="day" type="date" defaultValue={end} min={start} max={end} required/></label>
        <label>Rubro<select name="category" required defaultValue="">
          <option value="" disabled>Elegí un rubro</option>
          {Object.entries(expenseCategories).map(([key,name])=><option value={key} key={key}>{name}</option>)}
        </select></label>
      </div>
      <div className="mt-cost">
        <label>Importe<input name="amount" inputMode="decimal" placeholder="Ej. 12500,50" maxLength={12}
          value={amount} required onChange={e=>setAmount(e.target.value)}/></label>
        <label>Moneda<select name="currency" value={currency} onChange={e=>setCurrency(e.target.value as Currency)}>
          <option>ARS</option><option>USD</option>
        </select></label>
      </div>
      {currency==="USD" && <label>Pesos por dólar facturado (opcional)
        <input name="rate" inputMode="decimal" placeholder="Cotización del comprobante" maxLength={9}
          value={rate} onChange={e=>setRate(e.target.value)}/>
      </label>}
      {currency==="USD" && !!result?.total && <p>Equivalente · ARS {(result.total/100).toLocaleString("es-AR")}</p>}
      <button className="bh-button" type="submit" disabled={pending}>
        <Plus aria-hidden="true" size={16}/>{pending?"Guardando…":"Guardar gasto"}
      </button>
      {state.error && <p role="alert">{state.error}</p>}
      {state.success && <p role="status">{state.success}</p>}
    </form>
  </details>;
}
