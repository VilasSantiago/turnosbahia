import "server-only";
import {sql} from "drizzle-orm";
import {z} from "zod";
import type {RuntimeDb} from "@/db";
import {getRuntimeEnv} from "@/lib/env";
import {computeHmacSha256,type EncryptedPayload} from "@/lib/crypto";
import {confirmNotices,type Created} from "@/modules/bookings/repo";
import {withSession} from "@/modules/portal/session";
import {checkout,type Hold} from "@/modules/payments/processing";
import type {Gateway} from "@/modules/payments/provider";
import {depositInput} from "./input";
import {enabled,hashCode,open,type Scope} from "./security";

export async function sandboxDeposit(db:RuntimeDb,slug:string,service:string){
  if(!enabled())return null;
  const [r]=await db.execute<{spec:{type:"percentage"|"fixed";value:string}|null}>(
    sql`select private.sandbox_deposit(${slug},${service}::uuid) spec`);
  return r?.spec??null;
}

export type Credit={credit:string;shop:string;slug:string;expires:string;zone:string;suffix:string|null;review:boolean};
export function listCredits(db:RuntimeDb,token:string){
  if(!enabled())return null;
  return withSession(db,token,"portal.credits.read",async(tx,digest)=>{
    const rows=await tx.execute<{item:Credit}>(sql`select item from private.portal_credits(${digest},null) item`);
    return rows.map(row=>row.item);
  });
}

export function reveal(db:RuntimeDb,token:string,ref:string){
  if(!enabled()||!z.uuid().safeParse(ref).success)return null;
  return withSession(db,token,"portal.credits.read",async(tx,digest)=>{
    const [row]=await tx.execute<{item:Scope & {envelope?:EncryptedPayload}}>(
      sql`select item from private.portal_credits(${digest},${ref}::uuid) item`);
    const item=row?.item;
    return item?.envelope?open(item.envelope,item,getRuntimeEnv()):null;
  });
}

export async function reserveWithDeposit(db:RuntimeDb,token:string,raw:unknown,mp?:{ip:string;gateway:Gateway}){
  if(!enabled())return null;
  const {dni,code,...contact}=depositInput.parse(raw);
  const env=getRuntimeEnv();
  if(contact.mode && (!mp||code))throw new Error("Checkout no disponible");
  const data={...contact,source:"online",dniHash:computeHmacSha256(dni,env.DNI_PEPPER),
    ...(code?{creditHash:hashCode(code,env)}:{})};
  const fingerprint=computeHmacSha256(JSON.stringify(data),env.PORTAL_SESSION_SECRET);
  const ipHash=mp?computeHmacSha256("mp:"+mp.ip,env.PORTAL_SESSION_SECRET):undefined;
  const item=await withSession(db,token,"portal.credits.redeem",async(tx,digest)=>{
    const [row]=await tx.execute<{result:(Created & Hold)|{reference:string;replayed:true;checkout?:string;status:string}}>(
      sql`select private.portal_reserve(${digest},${JSON.stringify({...data,fingerprint,ipHash})}::jsonb) result`);
    const item=row!.result;
    if(!item.replayed && !item.attempt){
      await tx.execute(sql`RESET ROLE`);
      await confirmNotices(tx,item,contact);
    }
    return item;
  });
  if(!item)return null;
  const summary={reference:item.reference,replayed:item.replayed};
  if(!contact.mode||!mp)return summary;
  const url=item.replayed?item.checkout:await checkout(db,mp.gateway,item);
  if(url)return {...summary,checkout:url};
  if(item.replayed && item.status==="confirmed")return summary;
  return {...summary,unavailable:true};
}
