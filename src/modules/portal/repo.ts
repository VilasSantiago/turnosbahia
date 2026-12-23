import "server-only";
import {randomUUID,timingSafeEqual} from "node:crypto";
import {sql} from "drizzle-orm";
import {z} from "zod";
import type {RuntimeDb} from "@/db";
import {runWithPortalContext} from "@/db/context";
import {getRuntimeEnv} from "@/lib/env";
import {computeHmacSha256,generateNumericOtp,generateRandomHex} from "@/lib/crypto";
import {enqueueNotificationInTransaction as enqueue} from "@/modules/notifications/outbox.repo";
import {assertAuthorized} from "@/modules/identity/rbac";
import {agendaDay,notice,profile} from "@/modules/bookings/repo";
import {parseDay} from "@/modules/bookings/input";
import {dailyAvailability} from "@/modules/availability/engine";
import {accessInput,codeInput,commitment,fingerprint,proof,sessionDigest} from "./security";

const requestSchema=accessInput.extend({newEmail:accessInput.shape.email.optional()})
  .refine(v=>!v.newEmail || !v.reference);
type Tx=Parameters<Parameters<RuntimeDb["transaction"]>[0]>[0];
const tokenInput=z.string().regex(/^[a-f0-9]{64}$/);
export const changeInput=z.strictObject({ref:z.uuid(),version:z.int().positive().max(2147483646),
  start:z.iso.datetime({precision:3}).optional()});

export async function requestAccess(db:RuntimeDb,raw:unknown,token?:string) {
  const {dni,email,reference,newEmail}=requestSchema.parse(raw);
  const env=getRuntimeEnv();
  const dniHash=computeHmacSha256(dni,env.DNI_PEPPER);
  const operation=newEmail?"change":reference?"link":"login";
  const scope=fingerprint([operation,dniHash,email,reference??""]);
  const id=randomUUID();
  const code=generateNumericOtp();
  const second=newEmail?generateNumericOtp():"";
  const expected=commitment(proof(id,scope,code+second));
  const previous=newEmail && token?sessionDigest(token):null;
  const expiresAt=new Date(Date.now()+600000);
  await db.transaction(async tx=>{
    await tx.execute(sql`SET LOCAL statement_timeout='5s'`);
    const [row]=await tx.execute<{ok:boolean}>(sql`select private.portal_start(
      ${id}::uuid,${scope},${dniHash},${email},${reference??null}::uuid,${newEmail??null},${previous},${expected}) ok`);
    if (!row?.ok) return;
    const send=async (box:string,recipientEmail:string,otpCode:string)=>{
      const queued=await enqueue(tx,{recipientEmail,idempotencyKey:"portal:"+id+":"+box,expiresAt,
        encryption:{keyHex:env.ENCRYPTION_KEY,keyVersion:env.ENCRYPTION_KEY_VERSION},
        payload:{type:"client_dni_otp",operation,otpCode,expiresInMinutes:10}});
      if(!queued.enqueued) throw new Error("Aviso no registrado");
    };
    await send("current",email,code);
    if(newEmail) await send("new",newEmail,second);
  });
  // Incluso para un par desconocido se devuelve una referencia aleatoria de idéntico formato.
  return id;
}

export async function verifyAccess(db:RuntimeDb,id:string,code:string,second?:string,previous?:string,newEmail?:string) {
  if(!z.uuid().safeParse(id).success || !codeInput.safeParse(code).success ||
     (second!==undefined && !codeInput.safeParse(second).success))return null;
  const token=generateRandomHex(32);
  return db.transaction(async tx=>{
    await tx.execute(sql`SET LOCAL statement_timeout='5s'`);
    const [row]=await tx.execute<{scope_key:string;expected:string}>(sql`select * from private.portal_attempt(${id}::uuid)`);
    const mac=proof(id,row?.scope_key??"",code+(second??""));
    const ok=timingSafeEqual(Buffer.from(commitment(mac),"hex"),Buffer.from(row?.expected??"0".repeat(64),"hex"));
    const [result]=await tx.execute<{valid:boolean}>(sql`select private.portal_consume(
      ${id}::uuid,${ok?mac:null},${sessionDigest(token)},${previous?sessionDigest(previous):null},${newEmail??null}) valid`);
    return result?.valid && ok ? token : null;
  });
}

export async function logout(db:RuntimeDb,token:string) {
  if(tokenInput.safeParse(token).success)
    await db.execute(sql`select private.portal_logout(${sessionDigest(token)})`);
}

async function withSession<T>(db:RuntimeDb,token:string,write:boolean,work:(tx:Tx,digest:string)=>Promise<T>) {
  if(!tokenInput.safeParse(token).success)return null;
  const digest=sessionDigest(token);
  const [session]=await db.execute<{id:string|null}>(sql`select private.portal_identity(${digest})::text id`);
  if(!session?.id)return null;
  const id=BigInt(session.id);
  assertAuthorized({account:null,membership:null,clientIdentity:{clientIdentityId:id,verifiedVia:"dni_otp_session"}},
    write?"portal.bookings.manage":"portal.bookings.read",{clientIdentityId:id});
  return runWithPortalContext(db,{portalIdentityId:id},tx=>work(tx,digest));
}

export type Visit={ref:string;version:number;shop:string;slug:string;professional:string;person:string;service:string;
  serviceId:string;zone:string;start:string;end:string;status:string;amount:string;duration:number;buffer:number;
  pricing:"fixed"|"starting_from";extras:string|null;canCancel:boolean;canMove:boolean;window:number};
export function history(db:RuntimeDb,token:string,ref?:string,page=1) {
  return withSession(db,token,false,async(tx,digest)=>{
    const rows=await tx.execute<{visit:Visit}>(sql`select visit from private.portal_history(
      ${digest},${ref??null}::uuid,${(page-1)*20}::integer) visit`);
    return rows.map(r=>r.visit);
  });
}

export async function rescheduleOptions(db:RuntimeDb,token:string,ref:string,date:string) {
  if(!parseDay(date)||!z.uuid().safeParse(ref).success)return [];
  const visit=(await history(db,token,ref))?.[0];
  if(!visit?.canMove)return [];
  const [shop,day]=await Promise.all([profile(db,visit.slug),agendaDay(db,visit.slug,visit.professional,date)]);
  const offer=shop?.offers.find(o=>o.professional===visit.professional && o.service===visit.serviceId);
  if(!offer || !shop || !day)return [];
  const previous=Date.parse(visit.start),end=Date.parse(visit.end);
  // Descontar solo el intervalo propio. Una ocupación coincidente adicional se conserva.
  const busy=[...day.busy];
  const own=busy.findIndex(b=>b.start===previous && b.end===end);
  if(own!==-1)busy.splice(own,1);
  return dailyAvailability({date,timezone:visit.zone,now:day.now,advance:shop.advance,notice:shop.notice,
    interval:shop.interval,weekly:offer.weekly,exception:day.special??undefined,busy,addons:[],
    service:{duration:visit.duration,buffer:visit.buffer,price:"0",pricing:visit.pricing,deposit:null}
  }).slots.filter(slot=>slot.start!==previous);
}

type Change={id:string;establishment:string;shop:string;service:string;timezone:string;email:string;
  person:string;start:string;original:string;version:number;now:number;replayed:false};
export async function manage(db:RuntimeDb,token:string,raw:unknown) {
  const {ref,version,start}=changeInput.parse(raw);
  return withSession(db,token,true,async(tx,digest)=>{
    const [row]=await tx.execute<{result:Change|{replayed:true}}>(sql`select private.portal_manage(
      ${digest},${ref}::uuid,${version}::integer,${start??null}::timestamptz) result`);
    const item=row!.result;
    if(item.replayed)return true;
    // Retomar el rol de aplicación solo para la cola, con la identidad local aún verificada.
    await tx.execute(sql`RESET ROLE`);
    const {params,content,key}=notice(item,item.start,item.email,item.version);
    if(!start) {
      await enqueue(tx,{...params,idempotencyKey:key+":cancelled",
        payload:{...content,type:"booking_cancelled",cancelledBy:"client",creditIssued:false}});
    } else {
      const expiresAt=new Date(item.start);
      const previous=notice(item,item.original,item.email,item.version).content;
      await enqueue(tx,{...params,idempotencyKey:key+":rescheduled",expiresAt,
        payload:{type:"booking_rescheduled",professionalName:item.person,serviceName:item.service,
          establishmentName:item.shop,previousStartsAtLocalLabel:previous.startsAtLocalLabel,
          newStartsAtLocalLabel:content.startsAtLocalLabel}});
      const scheduledFor=new Date(expiresAt.getTime()-86400000);
      if(scheduledFor.getTime()>item.now)await enqueue(tx,{...params,idempotencyKey:key+":reminder",expiresAt,scheduledFor,
        payload:{...content,type:"booking_reminder",professionalName:item.person}});
    }
    return true;
  });
}
