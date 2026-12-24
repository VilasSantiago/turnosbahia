import Link from "next/link";
import { ArrowLeft, CircleUserRound, ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";
import { Theme } from "./theme";
import "./bahia.css";

export const planNames = { free: "Free", pro: "Pro", unlimited: "Ilimitado" };
export const statuses = {
  pending_review: "En revisión", approved: "Aprobado", suspended: "Suspendido", rejected: "Rechazado",
};
export function formatDate(value: Date) {
  return new Intl.DateTimeFormat("es-AR", { dateStyle: "medium", timeStyle: "short",
    timeZone: "America/Argentina/Buenos_Aires" }).format(value);
}

export function Shell({ children, admin = false, publicNav = false }: { children: ReactNode; admin?: boolean; publicNav?:boolean }) {
  return (
    <Theme publicNav={publicNav} account={<Link className="bh-account" href={admin ? "/admin" : "/cuenta"}>
      {admin ? <ShieldCheck aria-hidden="true" size={19}/> : <CircleUserRound aria-hidden="true" size={19}/>}
      {admin ? "Panel admin" : "Mi cuenta"}
    </Link>} brand={<Link className="bh-brand" href="/" translate="no">
      <svg viewBox="0 0 74 36" width="56" aria-hidden="true" fill="currentColor">
        <path d="M0 31 20 9C31-3 44 1 48 15c1 5-6 7-9 2-4-7-9-6-15-2L4 30Z"/>
        <path d="M74 4 53 28C42 40 29 35 26 21c-1-5 6-6 9-1 4 6 9 5 15 1L70 5Z"/>
      </svg>
      Turnos Bahía
    </Link>}>
      <main id="main-content" tabIndex={-1} className="bh-width bh-main">{children}</main>
    </Theme>
  );
}

export function BackLink({ href, children }: { href: string; children: ReactNode }) {
  return <Link className="bh-back" href={href}><ArrowLeft size={17} aria-hidden="true"/>{children}</Link>;
}

function Palm({ x, y, size }: { x: number; y: number; size: number }) {
  return <g transform={`translate(${x} ${y}) scale(${size})`} fill="var(--tree)">
    <path d="M-3 2Q-1-47-4-80L1-81Q5-45 4 2Z"/>
    {[-85,-58,-29,0,30,57,87,110,-110].map(angle =>
      <path key={angle} transform={`translate(-1 -78) rotate(${angle})`}
        d="M0 1Q-9-19 5-37Q0-24 4-24L1-17 4-19 2-12 5-14Z"/>)}
  </g>;
}

// El Palacio Municipal y la plaza. El mismo dibujo cambia de luz con el tema.
export function Skyline() {
  return <svg className="bh-sky" aria-hidden="true" viewBox="0 0 520 218" fill="none">
    <circle className="bh-day" cx="359" cy="91" r="68" fill="#ffad45"/>
    <path className="bh-night" d="M249 29a23 23 0 1 0 29 32 25 25 0 0 1-29-32Z" fill="#ffe5ac"/>
    <g className="bh-night" fill="#fff">
      {[90,150,181,239,307,396,442,487].map((x,i)=><circle key={x} cx={x} cy={15+(i*43)%88} r="1.4"/>)}
    </g>
    <g fill="var(--skyline)">
      {[19,31,15,39,56,22,43,35,64,81,48,54,90,34,44,81,48].map((h,i)=>
        <g key={i} transform={`translate(${42+i*29} ${190-h})`}>
          <path d={`M0 0h26v${h}H0z`}/>
          {Array.from({length:Math.floor(h/10)},(_,j)=><path key={j} stroke="var(--window)" strokeWidth="4"
            opacity=".63" d={`M4 ${6+j*10}h4m3 0h4m3 0h4`}/>)}
        </g>)}
    </g>
    <path d="M109 89q13-3 20 5 4-9 18-10-13 5-16 14h-5q-6-8-17-9m51-37q11-3 19 3 6-9 22-8-12 3-19 12h-5q-7-6-17-7" fill="var(--tree)"/>
    <g stroke="var(--ink)" strokeLinejoin="round" strokeWidth="1.6" fill="var(--stone)">
      <path d="M333 103V52h27v51m-30-49v-4h33v4zm4-5 2-16h21l2 16zm4-16q1-9 8-14 8 5 9 14Zm8-14V8"/>
      <circle cx="346" cy="13" r="2"/>
      <path fill="var(--ink)" d="M340 49V38h3v11m6 0V38h3v11m-12 50V80h5v19m4 0V80h5v19"/>
      <circle cx="346.5" cy="67" r="9.2" fill="var(--window)"/>
      <path d="M346 60v7l5 3m-20 7h31m-32-20h33"/>
      <path d="m228 122 106-23 26-1 123 10v83H228Z"/>
      <path d="M360 100v80h123v-72Z" fill="var(--skyline)" opacity=".55"/>
      <path d="m224 124 110-23 26-1 125 10v5l-126-10-26 1-109 23Z"/>
      {[238,260,282,304,326,363,385,407,429,451,473].map((x,i)=>
        <g key={x} transform={`translate(${x} ${i<5?136-i*4.5:113+(i-5)*1.9})`}>
          <path d="M-6 24V6a6 6 0 0 1 12 0v18Z" fill="var(--window)"/>
          <path d="M0 1v23M-6 8H6m-14 17h16m-9-37v-11m-2 5h5m5 58V38a6 6 0 0 0-12 0v15h12Z"/>
        </g>)}
      <path d="m311 115 33-20 34 15-33-8Zm4 0 60-5v5l-60 5Zm7 5v64h5v-65m38-3v69h5v-70"/>
      <path d="M335 149v-19a10 10 0 0 1 20 0v19zm0 36v-19a10 10 0 0 1 20 0v19z" fill="var(--window)"/>
      <path d="M345 120v29m-10-16h20m-126 36 108-18 24-1 122 10"/>
    </g>
    <Palm x={206} y={191} size={1.04}/><Palm x={151} y={194} size={0.63}/><Palm x={482} y={193} size={1.3}/>
    <path fill="var(--tree)" d="M57 194q0-19 22-11 12-21 26-6 7-19 26 0 12-6 21 6 46-34 71-9 25-10 31 6l140 3q8-23 27-17 29-28 46-1 31-12 53-7v60H57Z"/>
    <path fill="#72baff" d="M0 201c98-36 160 18 284-13 93-24 168-5 236-13v43H0Z"/>
    <path fill="#2454ee" d="M0 209c103-45 199 25 343-15 83-23 112-6 177-10v34H0Z"/>
    <path fill="var(--surface)" d="M0 214c144-29 205 31 349-9 77-22 135-5 171-11v24H0Z"/>
  </svg>;
}
