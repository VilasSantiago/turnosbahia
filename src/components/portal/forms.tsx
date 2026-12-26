"use client";

import {useEffect,useRef,useState,useSyncExternalStore,type FormEvent} from "react";
import {KeyRound,MailCheck} from "lucide-react";

async function submit(data:object){
  const reply=await fetch("/api/portal",{method:"POST",cache:"no-store",headers:{"Content-Type":"application/json"},
    body:JSON.stringify(data)});
  const result=await reply.json();
  if(!reply.ok)throw new Error(result.message);
  return result.message as string;
}
function explain(error:unknown) {
  return error instanceof Error && error.constructor===Error ? error.message : "Revisá tu conexión e intentá nuevamente.";
}

export function Access({mode="access",initialReference}:{mode?:"access"|"link"|"change";initialReference?:string}){
  const change=mode==="change";
  const [message,setMessage]=useState("");
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const details=useRef<HTMLFormElement>(null);
  const codes=useRef<HTMLFormElement>(null);

  const target=useRef<"code"|"dni"|null>(null);
  useEffect(()=>{
    if(busy || !target.current)return;
    const form=target.current==="code"?codes.current:details.current;
    form?.querySelector<HTMLInputElement>(`input[name="${target.current}"]`)?.focus();
    target.current=null;
  },[busy,message]);

  async function run(verify:boolean) {
    if(busy)return;
    const form=verify?codes.current:details.current;
    if(!form)return;
    const data=Object.fromEntries(new FormData(form));
    setBusy(true);
    setError("");
    try{
      if(verify){
        const newEmail=change && details.current?new FormData(details.current).get("newEmail"):undefined;
        await submit({action:"verify",...data,newEmail});
        window.location.replace("/mi-turno");
        return;
      }
      const text=await submit({action:"request",...data,reference:data.reference||undefined});
      codes.current?.reset();
      target.current="code";
      setMessage(change?"Si los datos coinciden, recibirás un código en cada correo. Vencen en 10 minutos.":text);
    }catch(e){
      if(verify)target.current="code";
      setError(explain(e));
    }
    setBusy(false);
  }

  return <div className="bh-stack">
    <form hidden={!!message} ref={details} method="post" action="/api/portal"
      onSubmit={e=>{e.preventDefault();void run(false);}}>
      <fieldset className="bh-stack" disabled={busy}>
        <label>DNI<input required type="text" inputMode="numeric" name="dni" pattern="[0-9]{7,8}|[0-9]{1,2}[.][0-9]{3}[.][0-9]{3}"
          placeholder="7 u 8 dígitos" maxLength={10} autoComplete="off"/></label>
        <label>{change?"Correo actual":"Correo electrónico"}<input required type="email" autoComplete="email" spellCheck={false}
          maxLength={254} name="email" placeholder="nombre@ejemplo.com"/></label>
        {change?<label>Correo nuevo<input type="email" autoComplete="email" spellCheck={false} name="newEmail" required maxLength={254}/></label>:
        <label>Código de reserva {mode==="access" && <small>Solo para vincular un turno nuevo</small>}
          <input type="text" name="reference" spellCheck={false} required={mode==="link"} autoComplete="off" maxLength={36}
            defaultValue={initialReference} placeholder="Copiá el código del comprobante"/></label>}
        <button className="bh-button" type="submit"><KeyRound size={18} aria-hidden="true"/>
          {change?"Enviar ambos códigos":"Enviar código"}</button>
      </fieldset>
    </form>
    {message && <form ref={codes} method="post" action="/api/portal" onSubmit={e=>{e.preventDefault();void run(true);}}>
      <fieldset className="bh-stack" disabled={busy}>
        <h2><MailCheck aria-hidden="true"/>Revisá tu correo</h2>
        <p role="status">{message}</p>
        <label>{change?"Código del correo actual":"Código de 6 dígitos"}
          <input required autoComplete="one-time-code" name="code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6}/></label>
        {change && <label>Código del correo nuevo<input required autoComplete="off" name="second" inputMode="numeric" pattern="[0-9]{6}" maxLength={6}/></label>}
        <button className="bh-button" type="submit">Verificar código</button>
        <div className="bh-between">
          <button type="button" className="bh-back" onClick={()=>void run(false)}>Reenviar</button>
          <button type="button" className="bh-back" onClick={()=>{target.current="dni";setMessage("");setError("");}}>Revisar datos</button>
        </div>
      </fieldset>
    </form>}
    {error && <p role="alert" className="bh-error">{error}</p>}
  </div>;
}

// La primera respuesta HTML todavía no tiene manejadores de React.
const subscribeHydration=()=>()=>{};
const clientReady=()=>true;
const serverReady=()=>false;

export function ShowCredit({credit}:{credit:string}){
  const ready=useSyncExternalStore(subscribeHydration,clientReady,serverReady);
  const [code,setCode]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  useEffect(()=>{
    if(!code)return;
    const hide=()=>setCode("");
    const timer=window.setTimeout(hide,30000);
    document.addEventListener("visibilitychange",hide);
    window.addEventListener("pagehide",hide);
    return ()=>{
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange",hide);
      window.removeEventListener("pagehide",hide);
    };
  },[code]);
  async function toggle(){
    if(code){setCode("");return;}
    setBusy(true);setError("");
    try{
      const value=await submit({action:"reveal",credit});
      if(document.visibilityState==="visible")setCode(value);
    }
    catch(e){setError(explain(e));}
    finally{setBusy(false);}
  }
  return <>
    <output aria-live="polite">{code && <><strong translate="no">{code}</strong> · Se ocultará en 30 segundos.</>}</output>
    <button className="bh-button bh-secondary" type="button" disabled={!ready || busy} aria-busy={busy} onClick={toggle}>
      {code?"Ocultar código":"Ver código"}
    </button>
    {error && <p role="alert" className="bh-error">{error}</p>}
  </>;
}

export function PortalAction({refId,version,options,late}:{late?:boolean;refId?:string;version?:number;options?:{value:string;label:string}[]}){
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  async function send(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(busy)return;
    const fields=new FormData(e.currentTarget);
    const start=fields.get("start")??undefined;
    setBusy(true);
    try{
      await submit(refId?{action:"manage",ref:refId,version,start,acceptLoss:fields.has("acceptLoss")||undefined}:{action:"logout"});
      window.location.replace("/mi-turno"+(refId?(options?"?estado=movido":"?estado=cancelado"):""));
    }catch(e){
      setError(explain(e));
      setBusy(false);
    }
  }
  return <form method="post" action="/api/portal" className="bh-stack" onSubmit={send}>
    {options && <label>Nuevo horario<select name="start" required defaultValue="">
      <option value="" disabled>Elegí una hora</option>
      {options.map(o=><option key={o.value} value={o.value}>{o.label}</option>)}
    </select></label>}
    {late && <label className="bh-check"><input type="checkbox" name="acceptLoss" required/>
      Entiendo que estoy fuera de plazo y que perderé la seña o el crédito usado.</label>}
    <button type="submit" disabled={busy} className={options?"bh-button":"bh-button bh-secondary"}>
      {refId?options?"Confirmar nuevo horario":"Confirmar cancelación":"Cerrar sesión"}</button>
    {error && <p role="alert" className="bh-error">{error}</p>}
  </form>;
}
