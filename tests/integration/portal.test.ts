import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { mutateCatalog } from "@/modules/catalog/repo";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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

describe("Fase 5A · identidad y reservas vinculadas", () => {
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
    if (published) {
      await pg`update public.notification_outbox set status='cancelled',cancelled_at=now(),encrypted_envelope=null
        where establishment_id=${String(a.establishmentId)} and status='pending'`;
      await moderation("approved","suspended");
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

  it("deniega tablas directas y no deja identidad en el pool",async()=>{
    await expect(db.execute(sql`select * from private.portal_sessions`)).rejects.toMatchObject({cause:{code:"42501"}});
    const [row]=await db.execute(sql`select private.current_portal_identity_id() as id`);
    expect(row!.id).toBeNull();
  });
});
