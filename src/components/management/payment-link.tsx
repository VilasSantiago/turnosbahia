"use client";
import {useState} from "react";
import {useRouter} from "next/navigation";

export function PaymentLink({shop,connected}:{shop:string;connected:boolean}){
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState(false);
  const router=useRouter();
  async function change(){
    setBusy(true);
    setFailed(false);
    try{
      const action=connected?"disconnect":"connect";
      const res=await fetch("/api/mp?"+new URLSearchParams({shop,action}),{method:"POST"});
      if(!res.ok)throw new Error();
      const result=await res.json();
      if(result.url)window.location.assign(result.url);
      else router.refresh();
    }catch{setFailed(true);}
    finally{setBusy(false);}
  }
  return <>
    <button type="button" className="bh-button bh-secondary" disabled={busy} onClick={change}>
      {busy?"Procesando…":connected?"Desvincular cuenta de prueba":"Vincular cuenta de prueba"}
    </button>
    {failed && <p role="alert">No pudimos modificar la vinculación. Revisá la cuenta y el plan del local.</p>}
  </>;
}
