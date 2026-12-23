import { getRuntimeDb } from "@/db";
import { getRuntimeEnv } from "@/lib/env";
import { consumeRateLimit, extractClientIp } from "@/lib/rate-limit";
import { getAuthenticatedActor } from "@/modules/identity/session";
import { validateCsrfOrigin } from "@/modules/identity/schemas";
import { availabilityInput, bookingInput } from "@/modules/bookings/input";
import { availability, failure, reserve } from "@/modules/bookings/repo";
import { z } from "zod";

const postInput=bookingInput.extend({manual:z.boolean().default(false)});
function reply(status:number,body:object,retry?:number) {
  return Response.json(body,{status,headers:{"Cache-Control":"private, no-store",
    ...(retry?{"Retry-After":String(retry)}:{})}});
}
async function limit(scope:string,identifier:string,maxAttempts:number) {
  const result=await consumeRateLimit(getRuntimeDb(),{scope,identifier,maxAttempts,windowSeconds:60});
  if (!result.allowed) return reply(429,{error:"Demasiados intentos. Esperá un minuto."},result.retryAfterSeconds);
}
function failed(error:unknown) {
  const result=failure(error);
  return reply(result.status,{error:result.message});
}

export async function GET(request:Request) {
  const query=new URL(request.url).searchParams;
  const input=availabilityInput.safeParse({...Object.fromEntries(query),extras:query.getAll("extras")});
  if (!input.success) return reply(422,{error:"Selección inválida."});
  try {
    const denied=await limit("slots:ip",extractClientIp(request.headers),240);
    return denied ?? reply(200,await availability(getRuntimeDb(),input.data));
  } catch(error) { return failed(error); }
}

export async function POST(request:Request) {
  if (!validateCsrfOrigin(request.headers,getRuntimeEnv().APP_URL)) return reply(403,{error:"Origen inválido."});
  if (request.headers.get("content-type")?.split(";")[0]?.trim()!=="application/json")
    return reply(415,{error:"Formato inválido."});
  const max=16384;
  if (Number(request.headers.get("content-length"))>max) return reply(413,{error:"Solicitud demasiado grande."});
  try {
    const denied=await limit("booking:ip",extractClientIp(request.headers),120);
    if (denied) return denied;
    const reader=request.body?.getReader();
    const decoder=new TextDecoder();
    let text="",length=0;
    while (reader) {
      const chunk=await reader.read();
      if (chunk.done) break;
      length+=chunk.value.byteLength;
      if (length>max) {await reader.cancel();return reply(413,{error:"Solicitud demasiado grande."});}
      text+=decoder.decode(chunk.value,{stream:true});
    }
    const input=postInput.safeParse(JSON.parse(text+decoder.decode()));
    if (!input.success) return reply(422,{error:"Revisá el horario, nombre, correo, teléfono y DNI."});
    const {manual,...data}=input.data;
    const blocked=await limit("booking:dni",data.dni,12);
    if (blocked) return blocked;
    const actor=await getAuthenticatedActor();
    const result=await reserve(getRuntimeDb(),actor,data,manual);
    return reply(result.replayed?200:201,result);
  } catch(error) {
    if (error instanceof SyntaxError) return reply(400,{error:"Solicitud inválida."});
    return failed(error);
  }
}
