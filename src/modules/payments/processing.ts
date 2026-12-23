import "server-only";
import {randomUUID,createHash} from "node:crypto";
import {sql} from "drizzle-orm";
import type {RuntimeDb} from "@/db";
import {runWithPaymentContext as worker} from "@/db/context";
import {notice,confirmNotices,type Created} from "@/modules/bookings/repo";
import {deliver,type Delivery} from "@/modules/credits/delivery";
import {access} from "./accounts";
import {PreferenceRejected,type Gateway} from "./provider";

type Bound={generation:string;collector:string};
export type Hold=Bound & {attempt:string;amount:number;created:string;expires:string};
export async function checkout(db:RuntimeDb,gateway:Gateway,hold:Hold){
  const {attempt,amount,created,expires,collector,generation}=hold;
  let result:{id:string;checkout:string}|undefined;
  let outcome="pending";
  try{
    const {token}=await access(db,gateway,collector,generation);
    result=await gateway.create(token,{reference:attempt,amount,created,expires});
  }catch(error){
    // Una respuesta perdida puede haber creado una preferencia. Nunca volver a crearla a ciegas.
    outcome=error instanceof PreferenceRejected?"rejected":"uncertain";
  }
  const saved=await worker(db,async tx=>{
    const [r]=await tx.execute<{ok:boolean}>(sql`select private.mp_preference(${attempt}::uuid,
      ${outcome},${result?.id??null},${result?.checkout??null}) ok`);
    return r?.ok;
  });
  return saved?result?.checkout:undefined;
}

type Event={collector:string;resource:string;event:string;digest:string};
export async function receive(db:RuntimeDb,event:Event,origin:"webhook"|"signed_webhook"|"reconciliation"="webhook"){
  await worker(db,tx=>tx.execute(sql`select private.mp_receive(${JSON.stringify(event)}::jsonb,${origin})`));
}

type Job={id:string;claim:string;resource:string;collector:string};
type Applied=Created & {credit:Delivery|null;version:number;email:string;start:string};
export async function processOne(db:RuntimeDb,gateway:Gateway){
  const job=await worker(db,async tx=>{
    const [row]=await tx.execute<{job:Job|null}>(sql`select private.mp_claim() job`);
    return row?.job;
  });
  if(!job)return "empty";
  try{
    const {generation,token}=await access(db,gateway,job.collector,null);
    const verified=await gateway.payment(token,job.resource);
    await worker(db,async tx=>{
      const [r]=await tx.execute<{item:Applied|null}>(sql`select private.mp_apply(
        ${job.id}::bigint,${job.claim}::uuid,${generation}::uuid,${JSON.stringify(verified)}::jsonb) item`);
      const item=r?.item;
      if(!item)return;
      if(!item.credit)return confirmNotices(tx,item,item,item.version);
      const {params,key}=notice(item,item.start,item.email,item.version);
      await tx.execute(sql`select set_config('app.worker_scope','notification_dispatcher',true)`);
      await deliver(tx,item.credit,params,key,item.shop,item.timezone);
    });
    return "processed";
  }catch{
    await worker(db,tx=>tx.execute(sql`select private.mp_release(${job.id}::bigint,${job.claim}::uuid)`));
    return "retry";
  }
}

export async function reconcile(db:RuntimeDb,gateway:Gateway){
  const [row]=await worker(db,tx=>tx.execute<{expired:number}>(sql`select private.mp_expire() expired`));
  const total={expired:row!.expired,searched:0,processed:0,retry:0};
  const deadline=Date.now()+30000;
  for(let i=0;i<10 && Date.now()<deadline;i++){
    const [due]=await worker(db,tx=>tx.execute<{item:(Bound & {reference:string;fence:string})|null}>(sql`select private.mp_due() item`));
    if(!due?.item)break;
    const {collector,generation,reference,fence}=due.item;
    let outcome:"failed"|"found"|"empty"="failed";
    try{
      const {token}=await access(db,gateway,collector,generation);
      const ids=await gateway.search(token,reference);
      for(const resource of ids){
        const digest=createHash("sha256").update(reference+":"+resource).digest("hex");
        await receive(db,{collector,resource,event:randomUUID(),digest},"reconciliation");
      }
      outcome=ids.length?"found":"empty";
      total.searched++;
    }catch{total.retry++;}
    // Solo cerrar un abandono si la consulta terminó y sigue vigente la misma asignación.
    await worker(db,tx=>tx.execute(sql`select private.mp_search_result(${reference}::uuid,
      ${fence}::timestamptz,${outcome})`));
  }
  for(let i=0;i<30 && Date.now()<deadline;i++){
    const outcome=await processOne(db,gateway);
    if(outcome==="empty")break;
    total[outcome]++;
  }
  return total;
}
