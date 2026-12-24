import "server-only";
import {deliver,type Delivery} from "@/modules/credits/delivery";
import { sql } from "drizzle-orm";
import type { RuntimeDb } from "@/db";
import { runWithActorContext, runWithNotificationWorkerContext } from "@/db/context";
import { getRuntimeEnv } from "@/lib/env";
import { computeHmacSha256 } from "@/lib/crypto";
import type { AccountIdentity } from "@/modules/identity/rbac";
import { assertAuthorized } from "@/modules/identity/rbac";
import { enqueueNotificationInTransaction } from "@/modules/notifications/outbox.repo";
import type { NotificationPreSendValidator } from "@/modules/notifications/dispatcher";
import { availabilityInput, bookingInput, clientInput, filters, slugSchema, statusInput } from "./input";
import { available, type Profile, type Day } from "./market";

type Tx = Parameters<Parameters<RuntimeDb["transaction"]>[0]>[0];
type Executor = Pick<RuntimeDb,"execute">;
export class BookingFailure extends Error {
  constructor(public status:number,message:string) {super(message);}
}
export function failure(error:unknown) {
  if (error instanceof BookingFailure) return error;
  const db = error as {cause?:{code?:string};code?:string};
  const code = db?.cause?.code ?? db?.code;
  if (code==="42501") return new BookingFailure(404,"No encontramos esa agenda.");
  if (code==="TB429") return new BookingFailure(409,"El establecimiento alcanzó su cupo de reservas de este mes.");
  if (["TB409","23P01","23505","23503","23514","22003"].includes(code ?? ""))
    return new BookingFailure(409,"No pudimos confirmar los datos. Actualizá la agenda y elegí un horario disponible.");
  return new BookingFailure(503,"No se pudo completar la operación. Reintentá en unos instantes.");
}

export async function directory(db:Executor, raw:unknown, slug?:string) {
  const f = filters.parse(raw);
  const rows = await db.execute<{profile:Profile}>(sql`select profile from private.directory(
    ${slug===undefined ? null : slugSchema.parse(slug)},${f.q},${f.category},${f.area},${f.service},${f.page}::integer
  ) as profile`);
  return {shops:rows.slice(0,12).map(r=>r.profile),more:rows.length>12};
}
export async function profile(db:Executor,slug:string) {
  if (!slugSchema.safeParse(slug).success) return null;
  return (await directory(db,{},slug)).shops[0] ?? null;
}
export async function agendaDay(db:Executor,slug:string,professional:string,date:string) {
  const [row]=await db.execute<{day:Day|null}>(sql`select private.agenda_day(
    ${slug},${professional}::uuid,${date}::date) as day`);
  return row?.day ?? null;
}
// Una sola consulta, acotada al mes visible y sin enviar bloqueos al cliente.
export async function agendaMonth(db:Executor,slug:string,professional:string,start:string,end:string){
  return db.execute<{date:string;day:Day|null}>(sql`
    select to_char(${start}::date+i,'YYYY-MM-DD') as date,
      private.agenda_day(${slug},${professional}::uuid,${start}::date+i) as day
    from generate_series(0,least(30,${end}::date-${start}::date)) as dates(i)`);
}
export async function availability(db:RuntimeDb,input:unknown) {
  const request=availabilityInput.parse(input);
  return db.transaction(async tx=>{
    const shop=await profile(tx,request.slug);
    const offer=shop?.offers.find(s=>s.service===request.service && s.professional===request.professional);
    if (!shop || !offer) throw new BookingFailure(404,"Ese servicio no está disponible.");
    const day=await agendaDay(tx,shop.slug,request.professional,request.date);
    if (!day) throw new BookingFailure(404,"Esa agenda no está disponible.");
    try {return available(shop,offer,day,request.date,request.extras);}
    catch {throw new BookingFailure(409,"Revisá los adicionales o la fecha.");}
  },{isolationLevel:"repeatable read",accessMode:"read only"});
}

async function transaction<T>(db:RuntimeDb,actor:AccountIdentity|null,work:(tx:Tx)=>Promise<T>):Promise<T> {
  for (let attempt=0; ;attempt++) {
    try {
      if (actor) return await runWithActorContext(db,actor,work);
      return await db.transaction(async tx=>{
        await tx.execute(sql`SET LOCAL statement_timeout='5s'`);
        await tx.execute(sql`select set_config('request.jwt.claim.sub','',true),
          set_config('request.jwt.claim.role','',true),set_config('app.actor_aal','',true),
          set_config('app.portal_identity_id','',true),set_config('app.worker_scope','',true)`);
        return work(tx);
      });
    } catch(error) {
      const pg=error as {cause?:{code?:string};code?:string};
      if (attempt>=2 || !["40001","40P01"].includes(pg.cause?.code ?? pg.code ?? "")) throw error;
    }
  }
}
type Notice = { id:string;establishment:string;shop:string;service:string;timezone:string };
export type Created = Notice & { reference:string;replayed:false;person:string;address:string|null;now:number };
type Cancelled = Notice & {credit:Delivery|null; version:number;email:string;start:string };
export function notice(item:Notice,start:string,recipientEmail:string,version:number) {
  const env=getRuntimeEnv();
  const params={establishmentId:BigInt(item.establishment),bookingId:BigInt(item.id),expectedBookingVersion:version,
    encryption:{keyHex:env.ENCRYPTION_KEY,keyVersion:env.ENCRYPTION_KEY_VERSION}, recipientEmail};
  const content={establishmentName:item.shop,serviceName:item.service,
    startsAtLocalLabel:new Intl.DateTimeFormat("es-AR",{timeZone:item.timezone,dateStyle:"medium",timeStyle:"short"}).format(new Date(start))};
  return {params,content,key:`booking:${item.id}:v${version}`};
}

export async function confirmNotices(tx:Tx,item:Created,data:{start:string;email:string},version=1){
  const {params,content,key}=notice(item,data.start,data.email,version);
  const info={...content,professionalName:item.person,addressLabel:item.address?.slice(0,180)};
  const expiresAt=new Date(data.start);
  await enqueueNotificationInTransaction(tx,{...params,idempotencyKey:key+":confirmed",expiresAt,
    payload:{...info,type:"booking_confirmed",reference:item.reference}});
  const scheduledFor=new Date(expiresAt.getTime()-24*3600_000);
  if (scheduledFor.getTime()>item.now) {
    await enqueueNotificationInTransaction(tx,{...params,idempotencyKey:key+":reminder",expiresAt,scheduledFor,
      payload:{...info,type:"booking_reminder"}});
  }
}

export async function reserve(db:RuntimeDb,actor:AccountIdentity|null,raw:unknown,manual=false) {
  const data=bookingInput.parse(raw);
  if (actor?.platformRole==="platform_admin" || (manual && !actor)) throw new BookingFailure(403,"Acceso denegado.");
  if (!manual) assertAuthorized({account:actor,membership:null,clientIdentity:null},"booking.create_online",{});
  const {dni,...contact}=data;
  const env=getRuntimeEnv();
  const dniHash=computeHmacSha256(dni,env.DNI_PEPPER);
  const source=manual ? "manual_walkin" : "online";
  const fingerprint=computeHmacSha256(JSON.stringify([actor?.userId,source,dniHash,contact]),env.PORTAL_SESSION_SECRET);
  const payload=JSON.stringify({...contact,dniHash,source,fingerprint});
  return transaction(db,actor,async tx=>{
    const [row]=await tx.execute<{result:Created|{reference:string;replayed:true}}>(
      sql`select private.reserve_slot(${payload}::jsonb) as result`);
    const item=row!.result;
    if (!item.replayed) await confirmNotices(tx,item,data);
    return {reference:item.reference,replayed:item.replayed};
  });
}

export async function changeStatus(db:RuntimeDb,actor:AccountIdentity,raw:unknown) {
  const data=statusInput.parse(raw);
  return transaction(db,actor,async tx=>{
    const [row]=await tx.execute<{result:Cancelled}>(sql`select private.finish_booking(
      ${data.booking}::uuid,${data.status}) as result`);
    if (data.status==="cancelled_by_professional") {
      const item=row!.result;
      const {params,content,key}=notice(item,item.start,item.email,item.version);
      const credit=await deliver(tx,item.credit,params,key,item.shop,item.timezone);
      await enqueueNotificationInTransaction(tx,{...params,idempotencyKey:key+":cancelled",
        payload:{...content,type:"booking_cancelled",cancelledBy:"professional",...credit}});
    }
  });
}

export async function updateClient(db:RuntimeDb,actor:AccountIdentity,raw:unknown) {
  const data=clientInput.parse(raw);
  await transaction(db,actor,async tx=>{
    await tx.execute(sql`select private.edit_customer(${data.client}::uuid,${data.version},${data.blocked==="yes"},${data.notes})`);
  });
}

export function validateNotice(db:RuntimeDb):NotificationPreSendValidator {
  return async item=>{
    if (item.expectedBookingVersion===null || item.bookingId===null) {
      if (item.type==="deposit_credit_issued" || item.type.startsWith("booking_") || item.bookingId!==null || item.expectedBookingVersion!==null) {
        return {proceed:false,reasonCode:"MISSING_BOOKING_VERSION",reasonSummary:"No se pudo verificar la reserva."};
      }
      return {proceed:true};
    }
    const current=await runWithNotificationWorkerContext(db,async tx=>{
      const [row]=await tx.execute<{ok:boolean}>(sql`select private.notice_is_current(
        ${String(item.id)}::bigint,${item.claimToken}::uuid) as ok`);
      return row?.ok;
    });
    return current ? {proceed:true} : {proceed:false,reasonCode:"SUPERSEDED_BOOKING_VERSION",
      reasonSummary:"El turno cambió o ya no corresponde enviar el aviso."};
  };
}
