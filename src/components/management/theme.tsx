"use client";

import Link from "next/link";
import {usePathname} from "next/navigation";
import {CircleUserRound,Menu,Moon,Plus,Sun,X} from "lucide-react";
import {useRef,useState,useContext,type ReactNode} from "react";
import {flushSync} from "react-dom";
import {ThemeChoice} from "./theme-choice";

const sections=[
  ["directorio","Directorio"],["como-funciona","Cómo funciona"],
  ["aranceles","Aranceles"],["preguntas","Preguntas frecuentes"],
] as const;

export function Theme({children,brand,account,publicNav=false}:{
  children:ReactNode;brand:ReactNode;account:ReactNode;publicNav?:boolean;
}){
  const {theme,choose}=useContext(ThemeChoice)!;
  const home=usePathname()==="/";
  const [open,setOpen]=useState(false);
  const menu=useRef<HTMLButtonElement>(null);
  const toggle=<button type="button" className="bh-theme" aria-label="Cambiar tema claro u oscuro" onClick={()=>{
    const dark=theme?theme==="dark":window.matchMedia("(prefers-color-scheme: dark)").matches;
    const next=dark?"light":"dark";
    if(document.startViewTransition && !window.matchMedia("(prefers-reduced-motion: reduce)").matches){
      document.startViewTransition(()=>flushSync(()=>choose(next)));
    }else choose(next);
  }}>
    <Moon className="bh-day" size={21} aria-hidden="true"/>
    <Sun className="bh-night" size={21} aria-hidden="true"/>
  </button>;
  return <div className="bahia" data-theme={theme} data-public={publicNav||undefined}>
    <header><nav className="bh-width bh-header" aria-label="Principal" onKeyDown={e=>{
      if(open&&e.key==="Escape"){setOpen(false);menu.current?.focus();}
    }} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setOpen(false);}}>
      {brand}
      {publicNav?<>{toggle}
        <button type="button" ref={menu} className="bh-menu" aria-label={open?"Cerrar menú":"Abrir menú"}
          aria-expanded={open} aria-controls="public-links" onClick={()=>setOpen(!open)}>
          {open?<X aria-hidden="true"/>:<Menu aria-hidden="true"/>}
        </button>
        <div id="public-links" data-open={open}>
          <div className="bh-sections">
            {sections.map(([id,label])=>home
              ? <a key={id} href={"#"+id} onClick={()=>setOpen(false)}>{label}</a>
              : <Link key={id} href={"/#"+id} onClick={()=>setOpen(false)}>{label}</Link>)}
          </div>
          <div className="bh-entry">
            <Link className="bh-account" href="/login"><CircleUserRound size={18} aria-hidden="true"/>Ingresar</Link>
            <Link className="bh-button" href="/registro?negocio=1"><Plus size={16} aria-hidden="true"/>Sumá tu negocio</Link>
          </div>
        </div></>:<>{toggle}{account}</>}
    </nav></header>
    {children}
  </div>;
}
