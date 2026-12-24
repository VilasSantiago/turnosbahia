"use client";

import {LocateFixed,MapPin} from "lucide-react";
import {useState} from "react";

export function Nearby({initial}:{initial:string}){
  const [area,setArea]=useState(initial);
  const [message,setMessage]=useState("");
  const [busy,setBusy]=useState(false);
  function locate(){
    if(busy)return;
    if(!navigator.geolocation || !window.isSecureContext){
      setMessage("La ubicación no está disponible. Escribí tu barrio.");return;
    }
    setBusy(true);
    setMessage("Buscando tu barrio…");
    navigator.geolocation.getCurrentPosition(async({coords})=>{
      try{
        const {locateArea}=await import("@/modules/bookings/neighborhood");
        const name=locateArea(coords.latitude,coords.longitude);
        if(name){
          setArea(name);
          setMessage("Zona aproximada. Revisá el barrio y tocá Buscar.");
        }else setMessage("Sin cobertura en tu zona. Escribí un barrio de Bahía Blanca.");
      }catch{setMessage("No se pudo consultar el mapa. Escribí tu barrio.");}
      finally{setBusy(false);}
    },error=>{
      setBusy(false);
      setMessage(error.code===1?"Sin permiso de ubicación. Podés escribir el barrio.":"No pudimos ubicarte. Escribí tu barrio.");
    },{maximumAge:60000,timeout:9000,enableHighAccuracy:false});
  }
  return <div className="tb-location">
    <label htmlFor="area"><span><MapPin size={17} aria-hidden="true"/>Barrio</span></label>
    <button type="button" className="tb-near" disabled={busy} onClick={locate}
      title="Sugerir un barrio con tu ubicación. El GPS se procesa en este dispositivo.">
      <LocateFixed aria-hidden="true" size={15}/>Cerca de mí</button>
    <input id="area" name="area" placeholder="Toda la ciudad" value={area} maxLength={80}
      readOnly={busy} onChange={e=>{setArea(e.target.value);setMessage("");}}/>
    <small role="status">{message}</small>
  </div>;
}
