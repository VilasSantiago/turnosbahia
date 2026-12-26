import {rootCertificates} from "node:tls";
import {readFileSync} from "node:fs";
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {describe,it,expect} from "vitest";
import {ShowCredit} from "@/components/portal/forms";
import {parseRuntimeEnv} from "@/lib/env";
import {TEST_UNIT_ENV as base} from "../setup/unit-env";

describe("Fase 7 · seguridad y accesibilidad del piloto",()=>{
  it("impide revelar un crédito antes de hidratar, sin exponer su identificador",()=>{
    const html=renderToStaticMarkup(createElement(ShowCredit,{credit:"sintetico-privado"}));
    expect(html).not.toContain("sintetico-privado");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Ver código/);
  });
  it("exige TLS remoto sin parámetros ambiguos y admite loopback",()=>{
    const validate=(host:string)=>parseRuntimeEnv({...base,DATABASE_URL:"postgresql://turnosbahia_app@"+host});
    for(const host of ["localhost","127.0.0.1","[::1]","db.example.test/postgres?sslmode=require",
      "db.example.test/postgres?sslmode=verify-full"])expect(()=>validate(host)).not.toThrow();
    for(const query of ["","sslmode=disable","sslmode=allow","sslmode=prefer","ssl=false",
      "sslmode=verify-full&ssl=false","sslmode=require&sslmode=disable"])
      expect(()=>validate("db.example.test/postgres?"+query)).toThrow(/DATABASE_URL/);
  });
  it("acepta la CA del pooler en base64 y rechaza archivos ajenos o claves privadas",()=>{
    const pem=rootCertificates[0]!;
    const parse=(value:string)=>parseRuntimeEnv({...base,DATABASE_CA_BASE64:Buffer.from(value).toString("base64")});
    expect(parse(pem).DATABASE_CA_BASE64).toBe(pem.trim());
    expect(()=>parse("invalid")).toThrow(/DATABASE_CA_BASE64/);
    expect(()=>parse(pem+"\n-----BEGIN PRIVATE KEY-----")).toThrow(/DATABASE_CA_BASE64/);
  });
  it("acepta conexiones directas y de pool del rol web",()=>{
    for(const user of ["turnosbahia_app","turnosbahia_app.proyectoprueba"]){
      const DATABASE_URL=`postgresql://${user}@localhost/postgres?sslmode=require`;
      expect(parseRuntimeEnv({...base,DATABASE_URL}).DATABASE_URL).toBe(DATABASE_URL);
    }
  });
  it("rechaza roles privilegiados, implícitos o redefinidos sin exponer la contraseña",()=>{
    for(const value of ["postgres:sentinel@localhost/db","turnosbahia_migrator@localhost/db","localhost/db",
      "turnosbahia_app@localhost/db?options=-crole%3Dpostgres","turnosbahia_app@localhost/db?user=postgres"]){
      const validate=()=>parseRuntimeEnv({...base,DATABASE_URL:"postgresql://"+value});
      expect(validate).toThrow(/DATABASE_URL/);
      expect(validate).not.toThrow(/sentinel/);
    }
  });
  it("rechaza secretos en blanco y compartidos entre funciones diferentes",()=>{
    expect(()=>parseRuntimeEnv({...base,DNI_PEPPER:" ".repeat(32)})).toThrow();
    expect(()=>parseRuntimeEnv({...base,CRON_SECRET:base.PORTAL_SESSION_SECRET})).toThrow();
  });
  it.each([0,1])("contraste de texto y controles en la paleta %i",mode=>{
    const css=readFileSync("src/components/management/bahia.css","utf8");
    const luminance=(token:string)=>{
      const colors=css.split("--"+token+": light-dark(")[1]!.split(")")[0]!.split(",");
      const hex=colors[mode]!.trim().slice(1);
      const rgb=hex.length===3?hex.replace(/./g,"$&$&"):hex;
      const linear=(offset:number)=>{
        const v=parseInt(rgb.slice(offset,offset+2),16)/255;
        return v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4;
      };
      return 0.2126*linear(0)+0.7152*linear(2)+0.0722*linear(4);
    };
    for(const background of ["surface","bg","soft"]){
      for(const color of ["text","muted","blue","danger","success","stroke"]){
        const a=luminance(background),b=luminance(color);
        const ratio=(Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
        expect(ratio,color+" sobre "+background).toBeGreaterThanOrEqual(color==="stroke"?3:4.5);
      }
    }
  });
});
