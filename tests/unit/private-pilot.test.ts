import {describe, expect, it} from "vitest";
import {pilotGate} from "@/lib/pilot";
import {validateRuntimeOnStartup} from "@/instrumentation";
import {TEST_UNIT_ENV} from "../setup/unit-env";

const key="f1".repeat(32);
const basic=(value:string)=>"Basic "+Buffer.from("piloto:"+value).toString("base64");
describe("Piloto en producción",()=>{
  it("en Vercel se cierra si falta la clave, y en local no interfiere",()=>{
    expect(pilotGate("/",null,{VERCEL:"1",NODE_ENV:"production"})?.status).toBe(503);
    expect(pilotGate("/",null,{})).toBeNull();
    expect(pilotGate("/",basic("x"),{PILOT_PASSWORD:"x"})?.status).toBe(503);
  });
  it("cubre páginas, reservas y acciones sin impedir la autenticación de los workers",()=>{
    const env={PILOT_PASSWORD:key};
    for(const path of ["/","/registro","/api/portal","/api/admin","/api/internal/cron/otro","/negocio.svg"]){
      const blocked=pilotGate(path,basic("incorrecta"),env);
      expect(blocked?.status).toBe(401);
      expect(blocked?.headers.get("www-authenticate")).toContain("Basic");
      expect(blocked?.headers.get("cache-control")).toContain("no-store");
      expect(pilotGate(path,basic(key),env)).toBeNull();
    }
    for(const path of ["/api/health","/api/internal/cron/notifications","/api/internal/cron/plan-reductions"])
      expect(pilotGate(path,null,env)).toBeNull();
  });
  it("no permite heredar credenciales administrativas de la integración",()=>{
    for(const field of ["POSTGRES_URL","POSTGRES_PRISMA_URL","POSTGRES_URL_NON_POOLING",
      "POSTGRES_PASSWORD","SUPABASE_JWT_SECRET","SUPABASE_SECRET_KEY","SUPABASE_SERVICE_ROLE_KEY"])
      expect(()=>validateRuntimeOnStartup({...TEST_UNIT_ENV,[field]:"private"})).toThrow(field);
  });
});
