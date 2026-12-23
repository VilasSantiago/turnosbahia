import {randomUUID} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import {NextResponse,type NextRequest} from "next/server";
import {z} from "zod";
import {getRuntimeDb} from "@/db";
import {getRuntimeEnv} from "@/lib/env";
import {consumeRateLimit,extractClientIp} from "@/lib/rate-limit";
import {applyAuthNoCacheHeaders} from "@/modules/identity/cache-headers";
import {validateCsrfOrigin} from "@/modules/identity/schemas";
import {getAuthenticatedActor} from "@/modules/identity/session";
import {accessInput,codeInput,portalCookie,requestMessage} from "@/modules/portal/security";
import {changeInput,logout,manage,requestAccess,verifyAccess} from "@/modules/portal/repo";

const challengeCookie="tb_dni_challenge";
const input=z.discriminatedUnion("action",[
  accessInput.extend({action:z.literal("request"),newEmail:accessInput.shape.email.optional()}),
  z.strictObject({action:z.literal("verify"),code:codeInput,second:codeInput.optional(),newEmail:accessInput.shape.email.optional()}),
  changeInput.extend({action:z.literal("manage")}),
  z.strictObject({action:z.literal("logout")}),
]);

function response(status:number,message:string) {
  const result=NextResponse.json({message},{status});
  applyAuthNoCacheHeaders(result.headers);
  return result;
}
function cookie(result:NextResponse,key:string,value:string,maxAge:number) {
  result.cookies.set(key,value,{httpOnly:true,sameSite:"lax",secure:true,path:"/",maxAge});
}
async function allowed(scope:string,identifier:string,maxAttempts:number) {
  return (await consumeRateLimit(getRuntimeDb(),{scope:"portal:"+scope,identifier,maxAttempts,windowSeconds:600})).allowed;
}
async function body(req:NextRequest) {
  const reader=req.body?.getReader();
  if(!reader)return null;
  const parts:Uint8Array[]=[];
  let bytes=0;
  while(true){
    const chunk=await reader.read();
    if(chunk.done)break;
    bytes+=chunk.value.byteLength;
    if(bytes>2048){await reader.cancel();return null;}
    parts.push(chunk.value);
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}

export async function POST(req:NextRequest) {
  if(!validateCsrfOrigin(req.headers,getRuntimeEnv().APP_URL))return response(403,"Origen inválido.");
  if(req.headers.get("content-type")?.split(";")[0]?.trim()!=="application/json")
    return response(415,"Formato inválido.");
  const parsed=input.safeParse(await body(req).catch(()=>null));
  if(!parsed.success)return response(422,"Revisá los datos ingresados.");
  const data=parsed.data;
  const db=getRuntimeDb(),ip=extractClientIp(req.headers);
  const token=req.cookies.get(portalCookie)?.value??"";
  if(data.action==="logout"){
    let result=response(200,"Sesión cerrada.");
    try{await logout(db,token);}catch{result=response(503,"Cerramos la sesión local. No se pudo confirmar la revocación.");}
    cookie(result,portalCookie,"",0);
    cookie(result,challengeCookie,"",0);
    return result;
  }
  try{
    if(req.cookies.getAll().some(c=>c.name.startsWith("sb-")) &&
      (await getAuthenticatedActor())?.platformRole==="platform_admin")
      return response(403,"Cerrá la sesión administrativa para usar el portal.");
    if(data.action==="request") {
      const began=performance.now();
      const {dni,email,reference,newEmail}=data;
      // El identificador ficticio tiene el mismo formato incluso al alcanzar un límite.
      let id:string=randomUUID();
      if(await allowed("request:ip",ip,40)){
        const limits=await Promise.all([
          allowed("dni",dni,10),allowed("pair",dni+"|"+email,5),
          allowed("email",email,12),newEmail?allowed("recipient",newEmail,5):true,
        ]);
        if(limits.every(Boolean) && !(reference && newEmail))
          id=await requestAccess(db,{dni,email,reference,newEmail},token);
      }
      const result=response(200,requestMessage);
      cookie(result,challengeCookie,id,600);
      await delay(Math.max(0,300-(performance.now()-began)));
      return result;
    }
    if(data.action==="verify") {
      const id=req.cookies.get(challengeCookie)?.value??"";
      const session=await allowed("verify:ip",ip,80)?await verifyAccess(db,id,data.code,data.second,token,data.newEmail):null;
      if(!session)return response(400,"El código no es válido o venció.");
      const result=response(200,"Acceso verificado.");
      cookie(result,challengeCookie,"",0);
      cookie(result,portalCookie,session,1800);
      return result;
    }
    if(!await allowed("manage:ip",ip,100))return response(429,"Esperá antes de volver a intentarlo.");
    const {ref,version,start}=data;
    if(!await manage(db,token,{ref,version,start}))return response(401,"Ingresá de nuevo para continuar.");
    return response(200,start?"Turno reprogramado.":"Turno cancelado.");
  }catch(error){
    const code=(error as {cause?:{code?:string}})?.cause?.code;
    if(data.action==="manage" && ["42501","TB409","23P01","23514"].includes(code??""))
      return response(409,"No se pudo modificar el turno. Actualizá la agenda y revisá el horario.");
    return response(503,"No pudimos completar la operación. Intentá nuevamente.");
  }
}
