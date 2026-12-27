"use client";

import { useEffect } from "react";
import { classifyEntry,type Landing } from "@/modules/metrics/source";

// Una entrada visible por documento. Sin almacenamiento persistente ni ID de usuario.
export function Entry({page}:{page:Landing}){
  useEffect(()=>{
    const nav=performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming|undefined;
    if(!nav || nav.type!=="navigate" || new URL(nav.name).pathname!==location.pathname ||
      navigator.doNotTrack==="1" || ("globalPrivacyControl" in navigator && navigator.globalPrivacyControl))return;
    function count(){
      if(document.visibilityState!=="visible" || document.documentElement.hasAttribute("data-tb-counted"))return;
      document.documentElement.setAttribute("data-tb-counted","");
      const source=classifyEntry(location.origin,document.referrer,new URLSearchParams(location.search));
      if(source)void fetch("/api/metrics/entry",{method:"POST",keepalive:true,mode:"same-origin",redirect:"error",
        referrerPolicy:"origin",headers:{"x-tb-page":page,"x-tb-source":source}}).catch(()=>{});
    }
    count();
    document.addEventListener("visibilitychange",count);
    return ()=>document.removeEventListener("visibilitychange",count);
  },[page]);
  return null;
}
