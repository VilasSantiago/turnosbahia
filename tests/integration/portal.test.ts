import { createHmac, randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { mutateCatalog } from "@/modules/catalog/repo";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RuntimeDb } from "@/db";
import * as schema from "@/db/schema";
import { parseRuntimeEnv } from "@/lib/env";
import { listActiveCategories } from "@/modules/establishments/categories.repo";
import { createEstablishmentWithOwner, assignStaffMemberToProfessional } from "@/modules/establishments/establishments.repo";
import { ensureProfileForUser } from "@/modules/identity/profiles.repo";
import type { AccountIdentity } from "@/modules/identity/rbac";
import { createSyntheticUser } from "./mfa-test-helpers";
import { createConfirmedPlatformAdmin, requireSupabaseAdminDbUrl } from "./mfa-test-helpers";
import { moderate } from "@/modules/establishments/management.repo";
import { reserve, profile, availability } from "@/modules/bookings/repo";

import {requestAccess,verifyAccess,history,manage,logout,rescheduleOptions} from "@/modules/portal/repo";
import {sessionDigest} from "@/modules/portal/security";
import {decryptAes256Gcm} from "@/lib/crypto";
import {buildNotificationEnvelopeAad} from "@/modules/notifications/schemas";

import {runWithActorContext} from "@/db/context";
import {NextRequest} from "next/server";
import {POST} from "@/app/api/portal/route";
import * as runtime from "@/db";
import * as rates from "@/lib/rate-limit";
import {createProfessionalForEstablishment} from "@/modules/establishments/establishments.repo";
import {setPlan,applyReduction,adminOverview} from "@/modules/establishments/management.repo";
import {changeStatus} from "@/modules/bookings/repo";
import * as outbox from "@/modules/notifications/outbox.repo";
import {access,accountSummary,startLink,finishLink,disconnect} from "@/modules/payments/accounts";
import {processOne,reconcile,receive} from "@/modules/payments/processing";
import * as mpProvider from "@/modules/payments/provider";
import {POST as webhook} from "@/app/api/webhooks/mercadopago/route";
import {POST as paymentCron} from "@/app/api/internal/cron/payments/route";
import {provider,PreferenceRejected} from "@/modules/payments/provider";
import {sandboxDeposit,listCredits,reveal,reserveWithDeposit} from "@/modules/credits/repo";

describe("Fase 5 · identidad, reservas vinculadas y créditos", () => {
  let app: ReturnType<typeof postgres>, db: RuntimeDb, owner: AccountIdentity, staff: AccountIdentity;
  type Shop = Awaited<ReturnType<typeof createEstablishmentWithOwner>>;
  let published=false;
  let a: Shop, admin:AccountIdentity;
  const pg=postgres(process.env.DATABASE_MIGRATION_URL!,{prepare:false});
  async function moderation(from:string,to:string) {
    const establishmentId=String(a.establishmentId);
    const [row]=await pg`select xmin::text as version from public.establishments where id=${establishmentId}`;
    await moderate(db,admin,{establishmentId,version:row!.version,from,to});
  }
  const service = { op: "service", name: "Corte", duration: "40", buffer: "10",
    price: "5200.30", pricing: "fixed", depositType: "none", active: "true" };
  const mutate = (actor: AccountIdentity, shop: Shop, data: object) =>
    mutateCatalog(db, actor, { establishmentId: String(shop.establishmentId), professionalId: String(shop.professionalId), ...data });

  beforeAll(async () => {
    const env = parseRuntimeEnv(process.env);
    app = postgres(env.DATABASE_URL, {prepare:false, max:20});
    db = drizzle(app,{schema});
    async function user(): Promise<AccountIdentity> {
      const { id } = await createSyntheticUser(env, "cat", { confirmEmail:true });
      await ensureProfileForUser(db, {userId:id,fullName:"Persona sintética"});
      return { userId:id, platformRole:"user", aal:"aal1", hasVerifiedTotpFactor:false,
        mfaState:"not_applicable",mfaVerifiedAtUnixSec:null };
    }
    owner = await user(); staff = await user();
    const [category] = await listActiveCategories(db);
    const create = (actor:AccountIdentity) => createEstablishmentWithOwner(db, {actor,input:{
      name:"Estudio "+randomUUID().slice(0,8),neighborhood:"Noroeste",slug:randomUUID(),initialProfessionalName:"Eva",categoryId:category!.id,
    }});
    a = await create(owner);
    const identity=await createConfirmedPlatformAdmin({runtimeEnv:env,runtimeDb:db,migrationUrl:process.env.DATABASE_MIGRATION_URL!,
      adminDbUrl:requireSupabaseAdminDbUrl(),prefix:"book-admin",fullName:"Admin Prueba"});
    admin = { platformRole:"platform_admin",userId:identity.id,aal:"aal2",mfaState:"confirmed_enrolled",
      hasVerifiedTotpFactor:true,mfaVerifiedAtUnixSec:Math.floor(Date.now()/1000) };
    await assignStaffMemberToProfessional(db,{actor:owner, establishmentId:a.establishmentId,
      input:{staffUserId:staff.userId, professionalId:a.professionalId}});
    await mutate(owner,a,service);
    for (let day=0;day<7;day++) await mutate(owner,a,{op:"shift",day:String(day),start:"08:00",end:"20:00"});
    expect(await profile(db,a.slug)).toBeNull();
    await moderation("pending_review","approved"); published=true;
  },30000);
  afterAll(async () => {
    if (a) {
      await pg`update public.notification_outbox set status='cancelled',cancelled_at=now(),encrypted_envelope=null
        where establishment_id=${String(a.establishmentId)} and status='pending'`;
      if(published)await moderation("approved","suspended");
    }
    await Promise.all([app?.end(),pg.end()]);
  });

  async function options(offset=4) {
    const offer=(await profile(db,a.slug))!.offers[0]!;
    const date=new Date(Date.now()+offset*86400000).toISOString().slice(0,10);
    const input={slug:a.slug,professional:offer.professional,service:offer.service,extras:[],date};
    const {price,duration,occupied,slots}=await availability(db,input);
    return slots.map(slot=>({...input,price,duration,occupied,start:new Date(slot.start).toISOString(),
      requestId:randomUUID(),name:"Cliente Sintético",email:"prueba@example.com",phone:"+542910000000",dni:"12.345.678"}));
  }

  const dni=String(10000000+Math.floor(Math.random()*89999999));
  const pair={dni,email:randomUUID()+"@example.com"};
  const otherPair={dni,email:randomUUID()+"@example.com"};
  const challenges:string[]=[];
  const ask=async(input:object,token?:string)=>{
    const id=await requestAccess(db,input,token);
    challenges.push(id);
    return id;
  };
  const readCode=async(id:string,box="current")=>{
    const key="portal:"+id+":"+box;
    const [row]=await pg`select encrypted_envelope from public.notification_outbox where idempotency_key=${key}`;
    if(!row?.encrypted_envelope)return null;
    return JSON.parse(decryptAes256Gcm(row.encrypted_envelope,{
      keyHex:parseRuntimeEnv(process.env).ENCRYPTION_KEY,aad:buildNotificationEnvelopeAad(key,"client_dni_otp"),
    })).payload.otpCode as string;
  };
  afterAll(async()=>{
    const clean=postgres(process.env.DATABASE_MIGRATION_URL!,{prepare:false});
    try {
      await clean`update public.notification_outbox set status='cancelled',cancelled_at=now(),encrypted_envelope=null
        where status='pending' and idempotency_key like 'portal:%' and split_part(idempotency_key,':',2) in ${clean(challenges.length?challenges:["none"])}`;
    } finally {await clean.end();}
  });
  async function claim(contact:typeof pair,reference:string){
    const id=await ask({...contact,reference});
    const code=await readCode(id);
    const results=await Promise.all([1,2].map(()=>verifyAccess(db,id,code!)));
    expect(results.filter(Boolean)).toHaveLength(1);
    return results.find(Boolean)!;
  }
  it("6 · las credenciales y la conciliación quedan fuera de los permisos directos del runtime",async()=>{
    const rows=await app`select has_table_privilege(current_user, t, 'select,insert,update,delete') as allowed
      from unnest(array['public.mp_accounts','private.mp_authorizations','public.payment_attempts','public.payments',
        'public.payment_incidents','public.webhook_events']) t`;
    expect(rows).toHaveLength(6);
    expect(rows.every(r=>!r.allowed)).toBe(true);
    await expect(app`select private.mp_expire()`).rejects.toMatchObject({code:"42501"});
  });

  it("5B · la aplicación carece de lectura de códigos y alta de locales de prueba",async()=>{
    expect((await app`select has_table_privilege(current_user,'public.deposit_credits','select') as can_read,
      has_table_privilege(current_user,'private.credit_sandbox','insert') as can_enable`)[0])
      .toMatchObject({can_read:false,can_enable:false});
  });
  it("separa dos buzones, exige la reserva exacta y protege el canje simultáneo de OTP",async()=>{
    const slots=await options();
    const one=await reserve(db,null,{...slots[0],...pair});
    const two=await reserve(db,staff,{...slots.at(-1),...otherPair},true);
    expect(await readCode(await ask(pair))).toBeNull();
    expect(await readCode(await ask({...pair,reference:two.reference}))).toBeNull();
    const token=await claim(pair,one.reference);
    const second=await claim(otherPair,two.reference);
    expect((await history(db,token))?.map(b=>b.ref)).toEqual([one.reference]);
    expect((await history(db,second))?.map(b=>b.ref)).toEqual([two.reference]);
    expect(await history(db,"a".repeat(64))).toBeNull();
    await expect(manage(db,token,{ref:two.reference,version:1})).rejects.toThrow();
    const start=slots[6]!.start;
    expect((await rescheduleOptions(db,token,one.reference,slots[0]!.date)).some(s=>s.start===Date.parse(start))).toBe(true);
    await expect(manage(db,token,{ref:one.reference,version:1,start:slots.at(-1)!.start})).rejects.toThrow();
    const races=await Promise.allSettled([start,slots[7]!.start].map(t=>manage(db,token,{ref:one.reference,version:1,start:t})));
    expect(races.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    await expect(manage(db,token,{ref:one.reference,version:2,start:slots[10]!.start})).rejects.toThrow();
    await manage(db,token,{ref:one.reference,version:2});
    const [booking]=await pg`select * from public.bookings where public_id=${one.reference}`;
    expect(booking).toMatchObject({status:"cancelled_by_client",counts_toward_quota:true,reschedule_count:1,version:3});
    const notices=await pg`select type,status from public.notification_outbox where booking_id=${booking!.id}`;
    expect(notices).toContainEqual({type:"booking_cancelled",status:"pending"});
    expect(notices).toContainEqual({type:"booking_rescheduled",status:"cancelled"});
    await logout(db,token);
    expect(await history(db,token)).toBeNull();
  });
  it("invalida al reenviar, tras cinco fallos y al vencer, sin permitir fusionar dos identidades",async()=>{
    const pair={dni,email:randomUUID()+"@example.com"};
    const otherPair={dni,email:randomUUID()+"@example.com"};
    const slots=await options(6);
    await claim(pair,(await reserve(db,null,{...slots[0],...pair})).reference);
    await claim(otherPair,(await reserve(db,null,{...slots.at(-1),...otherPair})).reference);
    const id=await ask(pair), code=await readCode(id);
    const changed=await ask(pair);
    expect(await verifyAccess(db,id,code!)).toBeNull();
    const active=await readCode(changed);
    const wrong=active==="000000"?"999999":"000000";
    for(let i=0;i<5;i++)expect(await verifyAccess(db,changed,wrong)).toBeNull();
    expect(await verifyAccess(db,changed,active!)).toBeNull();
    const expired=await ask(pair);
    await pg`update private.dni_verification_challenges set expires_at=now() where id=${expired}`;
    expect(await verifyAccess(db,expired,(await readCode(expired))!)).toBeNull();
    const login=await ask(pair);
    const token=(await verifyAccess(db,login,(await readCode(login))!))!;
    const conflict=await ask({...pair,newEmail:otherPair.email},token);
    expect(await readCode(conflict,"new")).toBeNull();
    const newEmail=randomUUID()+"@example.com";
    const move=await ask({...pair,newEmail},token);
    const oldCode=await readCode(move),newCode=await readCode(move,"new");
    expect(await verifyAccess(db,move,oldCode!)).toBeNull();
    const [challenge]=await pg`select * from private.dni_verification_challenges where id=${move}`;
    expect(JSON.stringify(challenge).includes("@")).toBe(false);
    expect(await verifyAccess(db,move,oldCode!,newCode!,token,randomUUID()+"@example.com")).toBeNull();
    const fresh=await verifyAccess(db,move,oldCode!,newCode!,token,newEmail);
    expect(await history(db,token)).toBeNull();
    expect(await history(db,fresh!)).toHaveLength(1);
    expect(await readCode(await ask(pair))).toBeNull();
  });
  it("revoca una sesión vencida y conserva rangos e historial al bloquear un cambio",async()=>{
    const slots=await options(8);
    const input={...slots[0]!,...pair};
    const {reference}=await reserve(db,null,input);
    const token=await claim(pair,reference);
    await mutate(owner,a,{op:"block",start:input.date+"T11:00",end:input.date+"T12:00",reason:"Reunión"});
    const busy=slots.find(s=>s.start.includes("T14:00:00"))!;
    await expect(manage(db,token,{ref:reference,version:1,start:busy.start})).rejects.toMatchObject({cause:{code:"TB409"}});
    expect((await history(db,token,reference))?.[0]).toMatchObject({version:1,status:"confirmed"});
    await pg`update private.portal_sessions set expires_at=now() where token_hash=${sessionDigest(token)}`;
    expect(await history(db,token)).toBeNull();
    expect(await manage(db,token,{ref:reference,version:1})).toBeNull();
  });

  if(process.env.F5_HTTP==="1")it("HTTP real · solicitud uniforme, OTP, cookies privadas, historial y cierre",async()=>{
    const origin="http://127.0.0.1:3155";
    const send=(body:object,cookie="",source=origin)=>fetch(origin+"/api/portal",{method:"POST",
      headers:{"content-type":"application/json",origin:source,cookie},body:JSON.stringify(body)});
    const contact={dni,email:randomUUID()+"@example.com"};
    const slots=await options(9);
    const {reference}=await reserve(db,null,{...slots[0],...contact});
    const request={action:"request",...contact,reference};
    expect((await send(request,"","https://example.org")).status).toBe(403);
    const missing=await send({...request,reference:randomUUID()});
    const linked=await send(request);
    expect(missing.status).toBe(200);
    expect(linked.status).toBe(200);
    expect(await linked.text()).toBe(await missing.text());
    const cookie=(r:Response,name:string)=>{
      const line=r.headers.getSetCookie().find(l=>l.startsWith(name+"="))!;
      for(const key of ["httponly","secure","samesite=lax","path=/"])expect(line.toLowerCase().includes(key)).toBe(true);
      return line.split(";")[0]!;
    };
    const challenge=cookie(linked,"tb_dni_challenge");
    const id=challenge.split("=")[1]!;
    challenges.push(id);
    const verify={action:"verify",code:await readCode(id)};
    const results=await Promise.all([send(verify,challenge),send(verify,challenge)]);
    expect(results.map(r=>r.status).sort()).toEqual([200,400]);
    const session=cookie(results.find(r=>r.status===200)!,"tb_dni_portal");
    const page=()=>fetch(origin+"/mi-turno",{headers:{cookie:session}});
    const html=await page();
    expect(html.headers.get("cache-control")).toContain("no-store");
    expect((await html.text()).includes(reference)).toBe(true);
    expect((await send({action:"manage",ref:reference,version:1,start:slots[6]!.start},session)).status).toBe(200);
    expect((await send({action:"manage",ref:reference,version:2},session)).status).toBe(200);
    expect((await send({action:"logout"},session)).status).toBe(200);
    expect((await (await page()).text()).includes("Acceso por correo")).toBe(true);
  });

  it("6 · vinculación, holds, recuperación, conciliación, incidentes y pago tardío",async()=>{
    vi.stubEnv("LOCAL_CREDIT_SANDBOX","1");
    const [category]=await listActiveCategories(db);
    const shop=await createEstablishmentWithOwner(db,{actor:owner,input:{name:"Pruebas de pagos",slug:randomUUID(),
      initialProfessionalName:"Agenda MP",categoryId:category!.id}});
    const establishmentId=String(shop.establishmentId);
    const view=async()=>(await adminOverview(db,admin,{q:shop.slug})).rows[0]!;
    const actor={...owner,sessionId:randomUUID()};
    const collector="9"+randomUUID().replace(/\D/g,"").slice(0,12);
    const credentials={user_id:collector,access_token:"synthetic-access",refresh_token:"synthetic-refresh",expires_in:3600,live_mode:false as const};
    const config={clientId:"123",secret:"x".repeat(32),webhookSecret:"y".repeat(32),redirectUri:"https://localhost/api/mp/callback"};
    const gateway=provider(config,async()=>{throw new Error("Sin red");});
    gateway.exchange=vi.fn(async()=>credentials);
    gateway.refresh=vi.fn(async()=>credentials);
    gateway.create=vi.fn(async()=>({id:randomUUID(),checkout:"https://sandbox.mercadopago.com.ar/checkout/v1/redirect"}));
    const mp={gateway,ip:randomUUID()};
    await moderate(db,admin,{establishmentId,from:"pending_review",to:"approved",version:(await view()).version});
    try{
      await expect(startLink(db,actor,establishmentId,gateway)).rejects.toThrow();
      await pg`insert into private.credit_sandbox values(${establishmentId})`;
      await expect(startLink(db,actor,establishmentId,gateway)).rejects.toThrow();
      await setPlan(db,admin,{establishmentId,from:"free",to:"pro",version:(await view()).planVersion});
      await expect(startLink(db,{...staff,sessionId:randomUUID()},establishmentId,gateway)).rejects.toThrow();
      expect(new URL(await startLink(db,actor,establishmentId,gateway)).searchParams.get("state")).toBeTruthy();
      await setPlan(db,admin,{establishmentId,from:"pro",to:"unlimited",version:(await view()).planVersion});
      await expect(startLink(db,{...staff,sessionId:randomUUID()},establishmentId,gateway)).rejects.toThrow();
      const state=new URL(await startLink(db,actor,establishmentId,gateway)).searchParams.get("state")!;
      await expect(finishLink(db,{...actor,sessionId:randomUUID()},state,"fake",gateway)).rejects.toThrow();
      await finishLink(db,actor,state,"fake",gateway);
      await expect(finishLink(db,actor,state,"fake",gateway)).rejects.toThrow();
      expect(gateway.exchange).toHaveBeenCalledTimes(1);
      const [account]=await pg`update public.mp_accounts set token_expires_at=now() where establishment_id=${establishmentId}
        returning tokens`;
      expect(JSON.stringify(account)).not.toContain("synthetic");
      const pair={dni,email:randomUUID()+"@example.com"};
      let token=await claim(pair,(await reserve(db,null,{...(await options(24))[0],...pair})).reference);
      await mutate(owner,shop,{...service,depositType:"fixed",deposit:"300",consent:"yes"});
      const date=new Date(Date.now()+23*86400000).toISOString().slice(0,10);
      await mutate(owner,shop,{op:"shift",day:String(new Date(date+"T12:00Z").getUTCDay()),start:"08:00",end:"20:00"});
      const offer=(await profile(db,shop.slug))!.offers[0]!;
      const input={slug:shop.slug,professional:offer.professional,service:offer.service,extras:[],date};
      const {price,duration,occupied,slots}=await availability(db,input);
      const book=(index:number)=>({...input,start:new Date(slots[index]!.start).toISOString(),price,duration,occupied,
        name:"Persona de prueba",phone:"+542910000000",requestId:randomUUID(),...pair,mode:"checkout",deposit:30000,consent:"p3-local-v1"});
      const first=book(0);
      await expect(reserveWithDeposit(db,token,{...first,mode:undefined})).rejects.toThrow();
      const results=await Promise.all([1,2].map(()=>reserveWithDeposit(db,token,first,mp)));
      expect(results.some(r=>r && "checkout" in r)).toBe(true);
      expect(gateway.refresh).toHaveBeenCalledTimes(1);
      expect(gateway.create).toHaveBeenCalledTimes(1);
      expect(await reserveWithDeposit(db,token,first,mp)).toMatchObject({replayed:true,checkout:expect.any(String)});
      const lookup=async(request:string)=>(await pg`select a.*,b.status as booking_status,b.hold_expires_at-b.created_at=interval '15 minutes' exact
        from public.payment_attempts a join public.bookings b on b.id=a.booking_id where b.request_id=${request}`)[0]!;
      const pending=await lookup(first.requestId);
      expect(pending).toMatchObject({status:"pending",booking_status:"pending_payment",exact:true});
      // F6-M01. El snapshot del turno conserva el correo anterior. El portal ya verificó el nuevo.
      const newEmail=randomUUID()+"@example.com";
      const move=await ask({...pair,newEmail},token);
      token=(await verifyAccess(db,move,(await readCode(move))!,(await readCode(move,"new"))!,token,newEmail))!;
      expect(token).toBeTruthy();
      pair.email=newEmail;
      async function checkRecipient(id:string,type:"booking_confirmed"|"booking_reminder"|"deposit_credit_issued"){
        const [row]=await pg`select idempotency_key,encrypted_envelope from public.notification_outbox
          where booking_id=${id} and type=${type}`;
        const notice=JSON.parse(decryptAes256Gcm(row!.encrypted_envelope,{
          keyHex:parseRuntimeEnv(process.env).ENCRYPTION_KEY,aad:buildNotificationEnvelopeAad(row!.idempotency_key,type),
        }));
        expect.soft(notice.recipient===newEmail).toBe(true);
      }
      const event=()=>({resource:"8"+randomUUID().replace(/\D/g,"").slice(0,14),event:randomUUID(),collector,digest:"f".repeat(64)});
      const payment=(reference:string,cents=30000)=>async(_token:string,resource:string)=>({
        payment:resource,collector,reference,live:false,status:"approved",currency:"ARS",cents,refunded:0});
      const notify=event();
      const url="https://localhost/api/webhooks/mercadopago?data.id="+notify.resource;
      const ts=String(Date.now());
      const sig=createHmac("sha256",config.webhookSecret).update("id:"+notify.resource+";request-id:x;ts:"+ts+";").digest("hex");
      const post=(mac:string,id="123")=>webhook(new Request(url,{method:"POST",headers:{"x-request-id":"x","x-signature":"ts="+ts+",v1="+mac},
        body:JSON.stringify({type:"payment",id,live_mode:false,data:{id:notify.resource},user_id:collector})}));
      vi.spyOn(runtime,"getRuntimeDb").mockReturnValue(db);
      vi.spyOn(mpProvider,"paymentConfig").mockReturnValue(config);
      expect((await paymentCron(new Request("https://localhost/api/internal/cron/payments",{method:"POST"}))).status).toBe(401);
      expect((await post("0".repeat(64))).status).toBe(401);
      expect(await processOne(db,gateway)).toBe("empty");
      expect((await Promise.all([post(sig),post(sig)])).map(r=>r.status)).toEqual([200,200]);
      expect(await pg`select id from public.webhook_events where resource_id=${notify.resource}`).toHaveLength(1);
      // Un worker que ya perdió el lease no puede persistir su respuesta tardía.
      gateway.payment=async(token,resource)=>{
        await pg`update public.webhook_events set lease_until=now()-interval '1 minute' where resource_id=${resource}`;
        return payment(pending.external_reference)(token,resource);
      };
      expect(await processOne(db,gateway)).toBe("retry");
      expect((await lookup(first.requestId)).booking_status).toBe("pending_payment");
      gateway.payment=payment(pending.external_reference);
      const fail=vi.spyOn(outbox,"enqueueNotificationInTransaction").mockRejectedValueOnce(new Error("simulado"));
      expect(await processOne(db,gateway)).toBe("retry");
      fail.mockRestore();
      expect((await lookup(first.requestId)).booking_status).toBe("pending_payment");
      await pg`update public.webhook_events set next_run_at=now() where resource_id=${notify.resource}`;
      expect(await processOne(db,gateway)).toBe("processed");
      expect((await lookup(first.requestId)).booking_status).toBe("confirmed");
      await receive(db,{...notify,event:randomUUID()});
      expect(await processOne(db,gateway)).toBe("processed");
      expect(await pg`select id from public.payments where booking_id=${pending.booking_id} and applied_at is not null`).toHaveLength(1);

      await checkRecipient(pending.booking_id,"booking_confirmed");
      await checkRecipient(pending.booking_id,"booking_reminder");

      // Un contracargo no borra el pago aplicado ni permite emitir un código automáticamente.
      const reversal=event();
      gateway.payment=async(token,resource)=>({...await payment(pending.external_reference)(token,resource),status:"charged_back"});
      await receive(db,{...reversal,resource:notify.resource});
      expect(await processOne(db,gateway)).toBe("processed");
      expect(await pg`select p.id from public.payments p join public.payment_incidents i on i.payment_id=p.id
        where p.booking_id=${pending.booking_id} and p.applied_at is not null and i.reason='reversal'`).toHaveLength(1);

      const rejected=book(5);
      vi.mocked(gateway.create).mockRejectedValueOnce(new PreferenceRejected());
      await reserveWithDeposit(db,token,rejected,mp);
      expect(await lookup(rejected.requestId)).toMatchObject({status:"rejected",booking_status:"expired"});
      const declined=await lookup(rejected.requestId);
      expect.soft(declined.reconciliation_status).toBe("resolved");
      await pg`update public.payment_attempts set next_check=now()-interval '31 days' where id=${declined.id}`;
      const lost=book(5);
      vi.mocked(gateway.create).mockRejectedValueOnce(new Error("timeout"));
      const settled=await reserveWithDeposit(db,token,lost,mp);
      const uncertain=await lookup(lost.requestId);
      expect(uncertain).toMatchObject({status:"uncertain",booking_status:"pending_payment"});
      await pg`update public.payment_attempts set next_check=now()-interval '30 days' where id=${uncertain.id}`;
      const settledResource=event().resource;
      gateway.search=vi.fn(async(_token:string,ref:string)=>ref===uncertain.external_reference?[settledResource]:[]);
      gateway.payment=payment(uncertain.external_reference);
      await reconcile(db,gateway);
      expect.soft(gateway.search).not.toHaveBeenCalledWith(expect.anything(),declined.external_reference);
      expect.soft((await accountSummary(db,actor,establishmentId))?.review).toBe(1);
      expect((await lookup(lost.requestId)).booking_status).toBe("confirmed");

      // Crear una espera ya vencida con el mismo horario, sin tocar el reloj ni desactivar triggers.
      const late=randomUUID();
      const [copy]=await pg`insert into public.bookings(establishment_id,professional_id,service_id,client_identity_id,client_dni_hash,client_name,client_email,
        client_phone,source,request_hash,starts_at,ends_at,quota_month,snapshot_timezone,snapshot_service_name,
        snapshot_pricing_mode,snapshot_duration_minutes,snapshot_buffer_minutes,snapshot_base_price,snapshot_addons_total,
        snapshot_total_price,snapshot_deposit_amount,snapshot_currency,snapshot_cancellation_window_hours,deposit_policy_version,status,payment_status,request_id,created_at,hold_expires_at)
        select establishment_id,professional_id,service_id,client_identity_id,client_dni_hash,client_name,client_email,
        client_phone,source,request_hash,starts_at,ends_at,quota_month,snapshot_timezone,snapshot_service_name,
        snapshot_pricing_mode,snapshot_duration_minutes,snapshot_buffer_minutes,snapshot_base_price,snapshot_addons_total,
        snapshot_total_price,snapshot_deposit_amount,snapshot_currency,snapshot_cancellation_window_hours,deposit_policy_version,'expired','pending',gen_random_uuid(),now()-interval '2 days',now()-interval '2 days'+interval '15 minutes'
        from public.bookings where id=${pending.booking_id} returning id`;
      await pg`insert into public.payment_attempts(establishment_id,booking_id,account_generation,external_reference,
        expected_collector_id,expected_amount,ip_hash,status,mp_preference_id,created_at,next_check)
        select establishment_id,${copy!.id},account_generation,${late},expected_collector_id,expected_amount,ip_hash,'expired',gen_random_uuid()::text,
          now()-interval '2 days',now()-interval '30 days'
        from public.payment_attempts where id=${pending.id}`;
      // Un resultado de búsqueda fallido no prueba abandono. Un éxito vacío sí, tras la ventana.
      const lateCheck=async()=>(await pg`select reconciliation_status,next_check>now()+interval '1 hour' as backed_off
        from public.payment_attempts where external_reference=${late}`)[0]!;
      gateway.search=vi.fn(async()=>{throw new Error("timeout");});
      await reconcile(db,gateway);
      expect.soft(await lateCheck()).toMatchObject({reconciliation_status:"pending",backed_off:true});
      await pg`update public.payment_attempts set next_check=now()-interval '30 days' where external_reference=${late}`;
      gateway.search=vi.fn(async()=>[]);
      await reconcile(db,gateway);
      expect.soft(await lateCheck()).toMatchObject({reconciliation_status:"resolved"});
      expect.soft((await accountSummary(db,actor,establishmentId))?.review).toBe(1);
      // Una notificación auténtica posterior aún debe producir un único crédito.
      const deferred=event();
      gateway.payment=payment(late);
      await receive(db,deferred);
      expect(await processOne(db,gateway)).toBe("processed");
      await receive(db,{...deferred,event:randomUUID()});
      expect(await processOne(db,gateway)).toBe("processed");
      expect(await pg`select id from public.deposit_credits where origin_booking_id=${copy!.id}
        and expires_at-created_at=interval '720 hours' and code_encrypted is not null`).toHaveLength(1);
      await checkRecipient(copy!.id,"deposit_credit_issued");
      const active=(await listCredits(db,token))!.find(c=>c.slug===shop.slug && !c.review)!;
      const use=await reserveWithDeposit(db,token,{...book(10),mode:undefined,code:await reveal(db,token,active.credit)});
      await receive(db,event());
      await processOne(db,gateway);
      await changeStatus(db,owner,{booking:use!.reference,status:"cancelled_by_professional"});
      const [restored]=await pg`select metadata_json from public.audit_logs l join public.deposit_credits c
        on l.target_id=c.id::text and l.establishment_id=c.establishment_id
        where c.origin_booking_id=${copy!.id} and l.action='credit.restored'`;
      expect.soft(restored!.metadata_json.review).toBe(true);
      expect((await listCredits(db,token))!.some(c=>c.slug===shop.slug && c.review)).toBe(true);
      const wrong=book(10);
      await reserveWithDeposit(db,token,wrong,mp);
      gateway.payment=payment((await lookup(wrong.requestId)).external_reference,29999);
      await receive(db,event());
      expect(await processOne(db,gateway)).toBe("processed");
      expect(await lookup(wrong.requestId)).toMatchObject({booking_status:"pending_payment",reconciliation_status:"review"});
      expect(await accountSummary(db,actor,establishmentId)).toMatchObject({conflicts:1,review:3});
      // F6-H01. El crédito emitido en G1 queda inmovilizado tras el contracargo recibido en G2.
      await changeStatus(db,owner,{booking:settled!.reference,status:"cancelled_by_professional"});
      const available=(await listCredits(db,token))!.find(c=>c.slug===shop.slug && !c.review)!;
      const code=await reveal(db,token,available.credit);
      expect(Boolean(code)).toBe(true);
      const requests=[book(15),book(20)];
      const holds=await Promise.allSettled(requests.map(r=>reserveWithDeposit(db,token,r,mp)));
      expect(holds.filter(r=>r.status==="fulfilled")).toHaveLength(1);
      expect(holds.find(r=>r.status==="rejected")).toMatchObject({reason:{cause:{code:"TB429"}}});
      const previous=await lookup(requests[holds.findIndex(r=>r.status==="fulfilled")]!.requestId);
      await disconnect(db,actor,establishmentId);
      await expect(receive(db,event())).rejects.toMatchObject({cause:{code:"42501"}});
      expect(await pg`select establishment_id from public.mp_accounts where establishment_id=${establishmentId}
        and status='revoked' and tokens is null`).toHaveLength(1);
      expect.soft((await post(sig,"234")).status).toBe(200);
      expect(await processOne(db,gateway)).toBe("empty");
      const nextState=new URL(await startLink(db,actor,establishmentId,gateway)).searchParams.get("state")!;
      await finishLink(db,actor,nextState,"again",gateway);
      gateway.payment=payment(pending.external_reference);
      expect.soft(await processOne(db,gateway)).toBe("processed");
      gateway.payment=async(t,r)=>({...await payment(uncertain.external_reference)(t,r),status:"charged_back"});
      await receive(db,{...event(),resource:settledResource});
      expect(await processOne(db,gateway)).toBe("processed");
      const [blocked]=await pg`select c.review_required,c.code_encrypted is null as purged,a.reconciliation_status,
        exists(select from public.payment_incidents where payment_id=p.id and reason='reversal') as reversed
        from public.deposit_credits c join public.payment_attempts a on a.booking_id=c.origin_booking_id
        join public.payments p on p.attempt_id=a.id where c.public_id=${available.credit}`;
      expect.soft(blocked).toMatchObject({review_required:true,purged:true,reconciliation_status:"review",reversed:true});
      expect.soft((await accountSummary(db,actor,establishmentId))?.review).toBe(4);
      await expect.soft(reserveWithDeposit(db,token,{...book(5),mode:undefined,code})).rejects.toMatchObject({cause:{code:"TB409"}});
      // Una devolución de un pago ya identificado no depende de que MP repita la referencia.
      gateway.payment=async(t,r)=>({...await payment("")(t,r),status:"refunded",refunded:30000});
      await receive(db,{...event(),resource:settledResource});
      expect(await processOne(db,gateway)).toBe("processed");
      expect(await pg`select id from public.payments where mp_payment_id=${settledResource}
        and status='refunded' and applied_at is not null`).toHaveLength(1);
      gateway.payment=payment(previous.external_reference);
      await receive(db,event());
      expect(await processOne(db,gateway)).toBe("processed");
      expect.soft(await lookup(requests[holds.findIndex(r=>r.status==="fulfilled")]!.requestId))
        .toMatchObject({booking_status:"pending_payment",reconciliation_status:"review"});
      await pg`update public.mp_accounts set token_expires_at=now() where establishment_id=${establishmentId}`;
      const revoked=provider(config,async()=>Response.json({error:"invalid_grant"},{status:400}));
      await expect(access(db,revoked,collector,null)).rejects.toThrow();
      expect.soft(await pg`select establishment_id from public.mp_accounts where establishment_id=${establishmentId}
        and status='error' and tokens is null and refresh_claim is null`).toHaveLength(1);
    }finally{
      vi.restoreAllMocks();
      await disconnect(db,actor,establishmentId);
      await pg`update public.notification_outbox set status='cancelled',cancelled_at=now(),encrypted_envelope=null
        where establishment_id=${establishmentId} and status='pending'`;
      await moderate(db,admin,{establishmentId,from:"approved",to:"suspended",version:(await view()).version});
      vi.unstubAllEnvs();
    }
  },30000);

  it("5B · un solo canje entre cinco, rollback, vencimiento original, reprogramación, revisión y P2",async()=>{
    vi.stubEnv("LOCAL_CREDIT_SANDBOX","1");
    const establishmentId=String(a.establishmentId);
    const version=async()=> (await pg`select xmin::text as v from public.establishment_subscriptions
      where establishment_id=${establishmentId}`)[0]!.v;
    const pair={dni,email:randomUUID()+"@example.com"};
    const other={dni,email:randomUUID()+"@example.com"};
    try{
      const slots=await options(12);
      const token=await claim(pair,(await reserve(db,null,{...slots[0],...pair})).reference);
      const intruder=await claim(other,(await reserve(db,null,{...slots[3],...other})).reference);
      await setPlan(db,admin,{establishmentId,from:"free",to:"unlimited",version:await version()});
      await pg`insert into private.credit_sandbox values(${establishmentId})`;
      await mutate(owner,a,{...service,name:"Origen",depositType:"fixed",deposit:"300",consent:"yes"});
      const quote=async(name:string,offset:number,deposit:number)=>{
        const offer=(await profile(db,a.slug))!.offers.find(o=>o.name===name)!;
        expect(await sandboxDeposit(db,a.slug,offer.service)).toBeTruthy();
        const input={slug:a.slug,professional:offer.professional,service:offer.service,extras:[],
          date:new Date(Date.now()+offset*86400000).toISOString().slice(0,10)};
        const {price,duration,occupied,slots}=await availability(db,input);
        return slots.map(slot=>({...input,price,duration,occupied,start:new Date(slot.start).toISOString(),
          requestId:randomUUID(),name:"Titular prueba",phone:"+542910000000",...pair,deposit,consent:"p3-local-v1"}));
      };
      const origin=await quote("Origen",13,30000);
      await expect(reserveWithDeposit(db,token,{...origin[0],deposit:1})).rejects.toThrow();
      vi.spyOn(runtime,"getRuntimeDb").mockReturnValue(db);
      // IP de documentación distinta por ejecución. El límite y sus contadores PostgreSQL son reales.
      const address="2001:db8::"+randomUUID().slice(0,8).replace(/(.{4})/,"$1:");
      vi.spyOn(rates,"extractClientIp").mockReturnValue(address);
      const base=parseRuntimeEnv(process.env).APP_URL;
      const post=(action:object,session=token,origin=base)=>POST(new NextRequest(base+"/api/portal",{
        method:"POST",headers:{"content-type":"application/json",origin,cookie:"tb_dni_portal="+session},
        body:JSON.stringify(action),
      }));
      const book={action:"deposit",booking:origin[0]};
      vi.stubEnv("LOCAL_CREDIT_SANDBOX","0");
      expect((await post(book)).status).toBe(404);
      for(const malformed of [{action:"reveal",credit:"bad"},{action:"deposit"}]){
        const r=await post(malformed);
        expect.soft(r.status).toBe(404);
        expect(r.headers.get("cache-control")).toContain("no-store");
      }
      vi.stubEnv("LOCAL_CREDIT_SANDBOX","1");
      const {deposit,consent,...withoutDeposit}=origin[0]!;
      expect(deposit).toBeGreaterThan(0);
      expect(consent).toBe("p3-local-v1");
      await expect(reserve(db,null,withoutDeposit)).rejects.toMatchObject({cause:{code:"TB409"}});
      expect((await post(book,token,"https://example.com")).status).toBe(403);
      expect((await post(book,"")).status).toBe(401);
      const response=await post(book);
      expect(response.status).toBe(200);
      const first=await response.json() as {reference:string};
      const second=await reserveWithDeposit(db,token,origin[4]);
      await expect(runWithActorContext(db,owner,tx=>tx.execute(sql`select private.finish_booking(
        ${second!.reference}::uuid,'cancelled_by_professional')`))).rejects.toMatchObject({code:"23514"});
      const cancel={ref:first.reference,version:1};
      await manage(db,token,cancel);
      await manage(db,token,cancel);
      await changeStatus(db,owner,{booking:second!.reference,status:"cancelled_by_professional"});
      const rights=(await listCredits(db,token))!;
      expect(rights).toHaveLength(2);
      const [chosen,otherCredit]=rights;
      const code=await reveal(db,token,chosen!.credit);
      expect(!!code).toBe(true);
      const read={action:"reveal",credit:chosen!.credit};
      const result=await post(read);
      expect(result.headers.get("cache-control")).toContain("no-store");
      expect((await result.json()).message===code).toBe(true);
      expect((await post(read,intruder)).status).toBe(404);
      const again=await ask(pair);
      const recovered=(await verifyAccess(db,again,(await readCode(again))!))!;
      expect((await reveal(db,recovered,chosen!.credit))===code).toBe(true);
      await logout(db,recovered);
      expect(await reveal(db,intruder,chosen!.credit)).toBeNull();
      expect(await listCredits(db,intruder)).toEqual([]);
      const state=async()=> (await pg`select status,code_encrypted is null as purged,expires_at-created_at=interval '720 hours' as valid,
        (select count(*)::int from public.notification_outbox where booking_id=c.notice_booking_id and type='deposit_credit_issued') as notices
        from public.deposit_credits c where public_id=${chosen!.credit}`)[0];
      expect(await state()).toMatchObject({status:"active",purged:false,valid:true,notices:1});
      const [category]=await listActiveCategories(db);
      const foreign=await createEstablishmentWithOwner(db,{actor:owner,input:{name:"Otro local",slug:randomUUID(),
        initialProfessionalName:"Otra agenda",categoryId:category!.id}});
      const foreignId=String(foreign.establishmentId);
      const foreignView=async()=>(await adminOverview(db,admin,{q:foreign.slug})).rows[0]!;
      await moderate(db,admin,{establishmentId:foreignId,from:"pending_review",to:"approved",version:(await foreignView()).version});
      try{
        await setPlan(db,admin,{establishmentId:foreignId,from:"free",to:"unlimited",version:(await foreignView()).planVersion});
        await pg`insert into private.credit_sandbox values(${foreignId})`;
        await mutate(owner,foreign,{...service,depositType:"fixed",deposit:"300",consent:"yes"});
        const day=new Date(origin[0]!.date).getUTCDay();
        await mutate(owner,foreign,{op:"shift",day:String(day),start:"08:00",end:"20:00"});
        const offer=(await profile(db,foreign.slug))!.offers[0]!;
        const cross={...origin[0],slug:foreign.slug,professional:offer.professional,service:offer.service,requestId:randomUUID()};
        await expect(reserveWithDeposit(db,token,{...cross,code})).rejects.toMatchObject({cause:{code:"TB409"}});
        const paid=await reserveWithDeposit(db,token,cross);
        expect(paid?.replayed).toBe(false);
        await setPlan(db,admin,{establishmentId:foreignId,from:"unlimited",to:"pro",version:(await foreignView()).planVersion,
          periodEnd:(new Date().getUTCFullYear()+1)+"-05-01T12:00"});
        await pg`update public.establishment_subscriptions set current_period_start=now()-interval '30 days',
          current_period_end=now()-interval '1 minute' where establishment_id=${foreignId}`;
        const reduction={establishmentId:foreignId,requestId:(await foreignView()).requestId};
        expect(await applyReduction(db,admin,reduction)).toBe(0);
        await manage(db,token,{ref:paid!.reference,version:1});
        const issued=(await listCredits(db,token))!.find(c=>c.slug===foreign.slug)!;
        await pg`update public.establishments set cancellation_window_hours=720 where id=${foreignId}`;
        const covered=await reserveWithDeposit(db,token,{...cross,requestId:randomUUID(),code:await reveal(db,token,issued.credit)});
        expect(await applyReduction(db,admin,reduction)).toBe(0);
        await manage(db,token,{ref:covered!.reference,version:1,acceptLoss:true});
        expect(await applyReduction(db,admin,reduction)).toBe(1);
      }finally{
        await pg`update public.notification_outbox set status='cancelled',cancelled_at=now(),encrypted_envelope=null
          where establishment_id=${foreignId} and status='pending'`;
        await moderate(db,admin,{establishmentId:foreignId,from:"approved",to:"suspended",version:(await foreignView()).version});
      }
      const extra=await createProfessionalForEstablishment(db,{actor:owner,establishmentId:a.establishmentId,input:{displayName:"Otra persona"}});
      const professionalId=String(extra.id);
      await mutate(owner,a,{...service,professionalId,name:"Otro servicio",price:"8000.10",depositType:"percentage",deposit:"50",consent:"yes"});
      for(let day=0;day<7;day++)await mutate(owner,a,{op:"shift",professionalId,day:String(day),start:"08:00",end:"20:00"});
      const target=await quote("Otro servicio",15,400005);
      const attempts=[0,3,6,9,12].map(i=>({...target[i],code}));
      // Las dos agendas se bloquean por separado. Ningún turno compite por el mismo horario.
      const parallel=await quote("Origen",16,30000);
      const parallelAttempts=[0,3,6,9,12].map(i=>({...((i===3||i===9)?parallel[i]:target[i]),
        code:undefined,requestId:randomUUID()}));
      await expect(reserveWithDeposit(db,intruder,{...attempts[0],...other})).rejects.toThrow();
      const original=outbox.enqueueNotificationInTransaction;
      const spy=vi.spyOn(outbox,"enqueueNotificationInTransaction").mockImplementationOnce(async(...args)=>{
        await original(...args);
        throw new Error("Falla simulada");
      });
      await expect(reserveWithDeposit(db,token,attempts[0])).rejects.toThrow("Falla simulada");
      spy.mockRestore();
      expect(await state()).toMatchObject({status:"active",purged:false});
      expect(await pg`select id from public.bookings where request_id=${attempts[0]!.requestId!}`).toHaveLength(0);
      const results=await Promise.allSettled(attempts.map(data=>reserveWithDeposit(db,token,data)));
      expect(results.filter(r=>r.status==="fulfilled")).toHaveLength(1);
      const winner=attempts[results.findIndex(r=>r.status==="fulfilled")]!;
      const replay=await reserveWithDeposit(db,token,winner);
      expect(replay?.replayed).toBe(true);
      expect(await state()).toMatchObject({status:"redeemed",purged:true});
      expect(await listCredits(db,token)).toEqual([otherCredit]);
      const ref=replay!.reference;
      await manage(db,token,{ref,version:1,start:target[16]!.start});
      expect((await history(db,token,ref))?.[0]).toMatchObject({payment:"covered_by_credit",deposit:"4000.05"});
      await manage(db,token,{ref,version:2});
      expect((await listCredits(db,token))?.[0]).toMatchObject({credit:chosen!.credit,expires:chosen!.expires});
      const restored=await reveal(db,token,chosen!.credit);
      expect(!!restored && restored!==code).toBe(true);
      await expect(reserveWithDeposit(db,token,{...target[18],code})).rejects.toThrow();
      const race=await Promise.allSettled(parallelAttempts.map(data=>reserveWithDeposit(db,token,{...data,code:restored})));
      const successes=race.filter(r=>r.status==="fulfilled");
      expect(successes).toHaveLength(1);
      await changeStatus(db,owner,{booking:successes[0]!.value!.reference,status:"cancelled_by_professional"});
      const latest=await reveal(db,token,chosen!.credit);
      expect(!!latest && latest!==restored).toBe(true);
      expect((await listCredits(db,token))?.[0]?.expires).toBe(chosen!.expires);
      await pg`update public.deposit_credits set created_at=now()-interval '720 hours',expires_at=now()
        where public_id=${chosen!.credit}`;
      await expect(reserveWithDeposit(db,token,{...target[18],code:latest})).rejects.toThrow();
      expect(await reveal(db,token,chosen!.credit)).toBeNull();
      expect(await state()).toMatchObject({status:"expired",purged:true});
      const toFreeze=await quote("Origen",17,30000);
      const paidBeforeSuspension=await reserveWithDeposit(db,token,toFreeze[0]);
      const initialPaid=await reserveWithDeposit(db,token,toFreeze[4]);
      await manage(db,token,{ref:initialPaid!.reference,version:1});
      const before=(await listCredits(db,token))!.find(c=>c.credit!==otherCredit!.credit)!;
      const coveredBeforeSuspension=await reserveWithDeposit(db,token,{...toFreeze[8],code:await reveal(db,token,before.credit)});
      await pg`update public.establishments set cancellation_window_hours=720 where id=${establishmentId}`;
      const late=await reserveWithDeposit(db,token,origin[8]);
      const loss={ref:late!.reference,version:1};
      expect((await history(db,token,loss.ref))?.[0]?.late).toBe(true);
      await expect(manage(db,token,loss)).rejects.toMatchObject({cause:{code:"TB409"}});
      await manage(db,token,{...loss,acceptLoss:true});
      expect(await listCredits(db,token)).toEqual([otherCredit]);
      const professional=await reserveWithDeposit(db,token,origin[12]);
      await changeStatus(db,owner,{booking:professional!.reference,status:"cancelled_by_professional"});
      const last=(await listCredits(db,token))![1]!;
      const redeemed=await reserveWithDeposit(db,token,{...target[19],code:await reveal(db,token,last.credit)});
      await manage(db,token,{ref:redeemed!.reference,version:1,acceptLoss:true});
      expect(await listCredits(db,token)).toEqual([otherCredit]);
      for(let i=0;i<8;i++)expect((await post({...read,credit:otherCredit!.credit})).status).toBe(200);
      expect((await post(read)).status).toBe(429);
      // 13 solicitudes del caso ya pasaron por el límite de IP, incluidas las rechazadas por identidad.
      for(let i=13;i<40;i++)expect((await post(read,"")).status).toBe(401);
      expect((await post(read,"")).status).toBe(429);
      await setPlan(db,admin,{establishmentId,from:"unlimited",to:"free",version:await version(),
        periodEnd:(new Date().getUTCFullYear()+1)+"-05-01T12:00"});
      const [pending]=await pg`update public.establishment_subscriptions set current_period_start=now()-interval '30 days',
        current_period_end=now()-interval '1 minute',pending_professional_id=${String(a.professionalId)}
        where establishment_id=${establishmentId} returning pending_request_id`;
      expect(await applyReduction(db,admin,{establishmentId,requestId:pending!.pending_request_id})).toBe(0);
      // Probar el cierre y revertir solo la preparación, para probar suspensión sobre el mismo saldo.
      const rollback=new Error("Fin de simulación de cierre");
      await expect(pg.begin(async tx=>{
        await tx`update public.establishment_subscriptions set status='cancelled' where establishment_id=${establishmentId}`;
        const [held]=await tx`select status,review_required from public.deposit_credits where public_id=${otherCredit!.credit}`;
        expect(held).toMatchObject({status:"active",review_required:true});
        throw rollback;
      })).rejects.toBe(rollback);
      const blocked=await reveal(db,token,otherCredit!.credit);
      expect(!!blocked).toBe(true);
      await moderation("approved","suspended");published=false;
      await expect(reserveWithDeposit(db,token,{...target[21],code:blocked})).rejects.toThrow();
      await manage(db,token,{ref:paidBeforeSuspension!.reference,version:1});
      await changeStatus(db,owner,{booking:coveredBeforeSuspension!.reference,status:"cancelled_by_professional"});
      const held=(await listCredits(db,token))!;
      expect(held).toHaveLength(3);
      for(const credit of held){
        expect(credit).toMatchObject({review:true,suffix:null});
        expect(await reveal(db,token,credit.credit)).toBeNull();
      }
      expect(await pg`select id from public.deposit_credits where establishment_id=${establishmentId} and review_required
        and (code_encrypted is not null or code_hash is not null)`).toHaveLength(0);
      expect(await pg`select id from public.notification_outbox where establishment_id=${establishmentId}
        and type='deposit_credit_issued' and (status in ('pending','processing') or encrypted_envelope is not null)`).toHaveLength(0);
      const frozenNotices=await pg`select idempotency_key,encrypted_envelope from public.notification_outbox n
        join public.bookings b on b.id=n.booking_id where n.type='booking_cancelled' and b.public_id in
        (${paidBeforeSuspension!.reference},${coveredBeforeSuspension!.reference})`;
      expect(frozenNotices).toHaveLength(2);
      for(const row of frozenNotices){
        const notice=JSON.parse(decryptAes256Gcm(row.encrypted_envelope,{
          keyHex:parseRuntimeEnv(process.env).ENCRYPTION_KEY,aad:buildNotificationEnvelopeAad(row.idempotency_key,"booking_cancelled"),
        }));
        expect(notice.payload).toMatchObject({creditIssued:false,creditReview:true});
      }
      expect(await reveal(db,token,otherCredit!.credit)).toBeNull();
      await logout(db,token);
      expect(await listCredits(db,token)).toBeNull();
    }finally{
      vi.restoreAllMocks();vi.unstubAllEnvs();
    }
  },30000);

  it("deniega tablas directas y no deja identidad en el pool",async()=>{
    await expect(db.execute(sql`select * from private.portal_sessions`)).rejects.toMatchObject({cause:{code:"42501"}});
    const [row]=await db.execute(sql`select private.current_portal_identity_id() as id`);
    expect(row!.id).toBeNull();
  });
});
