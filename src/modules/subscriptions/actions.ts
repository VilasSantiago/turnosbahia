"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getRuntimeDb } from "@/db";
import { consumeRateLimit } from "@/lib/rate-limit";
import type { FormResult } from "@/modules/establishments/actions";
import { requireAdminActor,requireAuthenticatedActor } from "@/modules/identity/session";
import { billingConfig,consent,gateway,paidPlan,pesos,shopId } from "./billing";
import { current,link,publish,resume,start } from "./billing.repo";

const ownerPath="/cuenta/establecimientos";
const adminPath="/admin/establecimientos";
const disabled={error:"Suscripciones no disponibles."};
const stale={error:"Actualizá la página y revisá el precio y el estado de la suscripción."};

async function allowed(userId:string){
  return (await consumeRateLimit(getRuntimeDb(),{
    scope:"subscription",identifier:userId,maxAttempts:10,windowSeconds:60,
  })).allowed;
}

export async function publishPrice(_:FormResult,form:FormData):Promise<FormResult>{
  const admin=await requireAdminActor(adminPath);
  const price=z.object({plan:paidPlan,ars:pesos,revision:z.union([z.uuid(),z.literal("").transform(()=>null)])})
    .safeParse(Object.fromEntries(form));
  if(!billingConfig() || admin.aal!=="aal2" || !await allowed(admin.userId))return disabled;
  if(!price.success)return {error:"Ingresá un importe en pesos enteros, sin puntos ni comas."};
  try{
    await publish(getRuntimeDb(),admin,price.data);
  }catch{return stale;}
  revalidatePath(adminPath);
  revalidatePath(ownerPath);
  revalidatePath("/");
  return {success:"Precio de prueba publicado para las nuevas suscripciones."};
}

export async function subscribe(_:FormResult,form:FormData):Promise<FormResult>{
  const actor=await requireAuthenticatedActor(ownerPath);
  const config=billingConfig();
  if(!config || actor.platformRole!=="user" || !actor.emailConfirmedAt || !await allowed(actor.userId))return disabled;
  const input=(form.has("resume")?z.object({shop:shopId,resume:z.uuid()}):consent)
    .safeParse(Object.fromEntries(form));
  if(!input.success)return {error:"Revisá el importe y aceptá la renovación mensual."};
  const db=getRuntimeDb();
  const api=gateway(config);
  try{await api.ready();}catch{return {error:"Iniciá el emulador local de suscripciones antes de continuar."};}
  let ref:string,price:{plan:z.infer<typeof paidPlan>;ars:number};
  try{
    if("resume" in input.data){
      ref=input.data.resume;
      price=await resume(db,actor,input.data.shop,ref);
    }else{
      ref=await start(db,actor,input.data);
      price=input.data;
    }
  }catch{return stale;}
  let url:string;
  try{
    const agreement=await api.create(ref,price.plan,price.ars,"titular@example.test");
    await link(db,ref,agreement.id);
    url=agreement.url;
  }catch{
    revalidatePath(ownerPath);
    return {error:"No se pudo verificar el alta. Podés retomarla desde Mis establecimientos."};
  }
  revalidatePath(ownerPath);
  redirect(url);
}

export async function unsubscribe(_:FormResult,form:FormData):Promise<FormResult>{
  const actor=await requireAuthenticatedActor(ownerPath);
  const config=billingConfig();
  if(!config || actor.platformRole!=="user" || !actor.emailConfirmedAt || !await allowed(actor.userId))return disabled;
  const input=z.object({shop:shopId,ref:z.uuid(),confirm:z.literal("yes")}).safeParse(Object.fromEntries(form));
  if(!input.success)return {error:"Confirmá que querés cancelar la renovación."};
  const db=getRuntimeDb();
  const active=await current(db,actor,input.data.shop);
  if(!active?.provider_id || active.ref!==input.data.ref || active.state==="cancelled")return stale;
  try{
    await gateway(config).cancel(active.provider_id,active.ref);
    await link(db,active.ref,active.provider_id,true);
  }catch{return {error:"La cancelación no se confirmó. Volvé a consultar el estado."};}
  revalidatePath(ownerPath);
  return {success:"Renovación cancelada. Conservás el período ya pagado."};
}
