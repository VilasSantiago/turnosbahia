import "server-only";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import type { RuntimeDb } from "@/db";
import { runWithActorContext, runWithPaymentContext, type ActorTransactionContext } from "@/db/context";
import type { consent, Settlement } from "./billing";

export type Price={plan:"pro"|"unlimited";ars:number;revision:string};
type Contract={ref:string;provider_id:string|null;plan:Price["plan"];ars:number;
  state:"creating"|"pending"|"active"|"review"|"cancelled";paid_until:string|null};

export async function catalog(db:RuntimeDb){
  return db.execute<Price>(sql`select * from private.billing_catalog()`);
}

export function publish(db:RuntimeDb,actor:ActorTransactionContext,price:Omit<Price,"revision">&{revision:string|null}){
  return runWithActorContext(db,actor,async tx=>{
    await tx.execute(sql`select private.billing_publish(${price.plan},${price.ars}::integer,${price.revision}::uuid)`);
  });
}

export function start(db:RuntimeDb,actor:ActorTransactionContext,input:z.infer<typeof consent>){
  return runWithActorContext(db,actor,async tx=>{
    const [row]=await tx.execute<{reference:string}>(sql`select private.billing_start(
      ${input.shop}::bigint,${input.plan},${input.revision}::uuid,${input.ars}::integer) as reference`);
    if(!row)throw new Error("Contrato no creado");
    return row.reference;
  });
}

export function resume(db:RuntimeDb,actor:ActorTransactionContext,shop:string,ref:string){
  return runWithActorContext(db,actor,async tx=>{
    const [row]=await tx.execute<Pick<Price,"plan"|"ars">>(sql`
      select * from private.billing_resume(${shop}::bigint,${ref}::uuid)`);
    if(!row)throw new Error("Alta no disponible");
    return row;
  });
}

export function current(db:RuntimeDb,actor:ActorTransactionContext,shop:string){
  return runWithActorContext(db,actor,async tx=>{
    const [row]=await tx.execute<Contract>(sql`select * from private.billing_current(${shop}::bigint)`);
    return row??null;
  });
}

export function link(db:RuntimeDb,ref:string,provider:string,cancel=false){
  return runWithPaymentContext(db,async tx=>{
    await tx.execute(sql`select private.billing_link(${ref}::uuid,${provider},${cancel})`);
  });
}

export function settle(db:RuntimeDb,item:Settlement){
  return runWithPaymentContext(db,async tx=>{
    const [row]=await tx.execute<{result:string}>(sql`select private.billing_reconcile(
      ${item.reference}::uuid,${item.agreement},${item.invoice},${item.payment},${item.ars}::integer,
      ${item.debit}::timestamptz,${item.state==="review"},${item.approvedAt}::timestamptz,
      ${item.cancelledAt}::timestamptz) as result`);
    if(!row)throw new Error("Factura sin verificar");
    return row.result;
  });
}
