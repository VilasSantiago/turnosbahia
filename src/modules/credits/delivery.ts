import "server-only";
import {sql} from "drizzle-orm";
import type {RuntimeDb} from "@/db";
import {getRuntimeEnv} from "@/lib/env";
import {enqueueNotificationInTransaction,type EnqueueNotificationParams} from "@/modules/notifications/outbox.repo";
import {enabled,issue,type Scope} from "./security";

type Tx=Parameters<Parameters<RuntimeDb["transaction"]>[0]>[0];
export type Delivery={review:true} | (Scope & {email:string;expires:string;review?:false});
type Params=Pick<EnqueueNotificationParams,"establishmentId"|"bookingId"|"expectedBookingVersion"|"encryption">;

export async function deliver(tx:Tx,scope:Delivery|null,params:Params,key:string,shop:string,timeZone:string){
  if(!scope)return {creditIssued:false};
  if(scope.review)return {creditIssued:false,creditReview:true as const};
  if(!enabled())throw new Error("Simulación desactivada");
  const {hash,code,envelope}=issue(scope,getRuntimeEnv());
  await tx.execute(sql`select private.seal_credit(${scope.credit}::uuid,${hash},${code.slice(-4)},${JSON.stringify(envelope)}::jsonb)`);
  const expiresAt=new Date(scope.expires);
  const expiresAtLocalLabel=new Intl.DateTimeFormat("es-AR",{timeZone,dateStyle:"medium",timeStyle:"medium"}).format(expiresAt);
  const result=await enqueueNotificationInTransaction(tx,{...params,recipientEmail:scope.email,idempotencyKey:key+":credit",expiresAt,
    payload:{type:"deposit_credit_issued",establishmentName:shop,creditCode:code,expiresAtLocalLabel}});
  if(!result.enqueued)throw new Error("Aviso de crédito no registrado");
  return {creditIssued:true};
}
