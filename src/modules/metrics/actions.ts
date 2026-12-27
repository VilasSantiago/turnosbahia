"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getRuntimeDb } from "@/db";
import { utcToLocalParts } from "@/lib/time";
import { requireAdminActor } from "@/modules/identity/session";
import type { FormResult } from "@/modules/establishments/actions";
import { saveCost,voidCost } from "./expense.repo";
import { expenseCategories,parseCents } from "./expenses";
import { validDay } from "./summary";

const path="/admin/metricas";
export async function addExpense(_:FormResult,form:FormData):Promise<FormResult>{
  const actor=await requireAdminActor(path);
  const values=z.object({id:z.uuid(),day:z.string(),category:z.enum(Object.keys(expenseCategories) as (keyof typeof expenseCategories)[]),
    currency:z.enum(["ARS","USD"]),amount:z.string().max(12),rate:z.string().max(9).optional()}).safeParse(Object.fromEntries(form));
  if(!values.success || !validDay(values.data.day,utcToLocalParts(new Date()).date))return {error:"Revisá la fecha y los campos del gasto."};
  const {id,day,category,currency,amount,rate}=values.data;
  const cents=parseCents(amount);
  const quote=currency==="USD" && rate?parseCents(rate):null;
  if(!cents || (currency==="USD" && rate && (!quote || quote>9999999)))
    return {error:"Ingresá importes mayores que cero, sin miles y con hasta dos decimales."};
  try{
    await saveCost(getRuntimeDb(),actor,{id,day,category,currency,cents,rate:quote});
  }catch{return {error:"No se registró un gasto nuevo. Actualizá la lista antes de reintentar."};}
  revalidatePath(path);
  return {success:"Gasto registrado."};
}

export async function cancelExpense(_:FormResult,form:FormData):Promise<FormResult>{
  const actor=await requireAdminActor(path);
  const id=z.uuid().safeParse(form.get("id"));
  if(!id.success || form.get("confirm")!=="yes")return {error:"Confirmá la anulación."};
  try{await voidCost(getRuntimeDb(),actor,id.data);}
  catch{return {error:"No se pudo anular. Actualizá la lista antes de reintentar."};}
  revalidatePath(path);
  return {success:"Gasto anulado."};
}
