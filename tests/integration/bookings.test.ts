import { businesses } from "@/modules/metrics/businesses.repo";
import { reportRange } from "@/modules/metrics/summary";
import { aggregate } from "@/modules/metrics/aggregate";
import { randomUUID, randomInt } from "node:crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RuntimeDb } from "@/db";
import * as schema from "@/db/schema";
import { runWithActorContext } from "@/db/context";
import { parseRuntimeEnv } from "@/lib/env";
import { listActiveCategories } from "@/modules/establishments/categories.repo";
import { createEstablishmentWithOwner, assignStaffMemberToProfessional, createProfessionalForEstablishment } from "@/modules/establishments/establishments.repo";
import { ensureProfileForUser } from "@/modules/identity/profiles.repo";
import type { AccountIdentity } from "@/modules/identity/rbac";
import { createSyntheticUser } from "./mfa-test-helpers";
import { loadWorkspace, mutateCatalog } from "@/modules/catalog/repo";
import { createConfirmedPlatformAdmin, requireSupabaseAdminDbUrl } from "./mfa-test-helpers";
import { adminOverview, applyReduction, chooseAgenda, moderate, setPlan } from "@/modules/establishments/management.repo";
import { calendar, customers } from "@/modules/bookings/calendar";
import { fixtureBooking } from "./booking-fixture";
import { agendaMonth, directory, reserve, profile, availability, changeStatus, updateClient, failure } from "@/modules/bookings/repo";

describe("Fase 4 · agenda y cupo", () => {
  let app: ReturnType<typeof postgres>, db: RuntimeDb, owner: AccountIdentity, staff: AccountIdentity, other: AccountIdentity;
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
    owner = await user(); other = await user(); staff = await user();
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

  // Mantener la barrera hasta observar conexiones distintas esperando la misma clave en PostgreSQL.
  async function barrier(key:string,work:(()=>Promise<unknown>)[],waitFor=work.length) {
    let pending!:Promise<PromiseSettledResult<unknown>[]>;
    await pg.begin(async tx=>{
      await tx`select pg_advisory_xact_lock(hashtextextended(${key},0))`;
      pending=Promise.allSettled(work.map(run=>run()));
      const start=Date.now();
      while (Date.now()-start<3000) {
        const [row]=await tx`select count(distinct w.pid)::int as waiting from pg_locks h join pg_locks w
          using(locktype,database,classid,objid,objsubid) where h.locktype='advisory' and h.pid=pg_backend_pid()
          and h.granted and not w.granted`;
        if (row!.waiting>=waitFor) return;
        await new Promise(resolve=>setTimeout(resolve,10));
      }
      throw new Error("No se alcanzó la barrera de conexiones");
    });
    return pending;
  }

  async function options(offset=4) {
    const offer=(await profile(db,a.slug))!.offers[0]!;
    const date=new Date(Date.now()+offset*86400000).toISOString().slice(0,10);
    const input={slug:a.slug,professional:offer.professional,service:offer.service,extras:[],date};
    const {price,duration,occupied,slots}=await availability(db,input);
    return slots.map(slot=>({...input,price,duration,occupied,start:new Date(slot.start).toISOString(),
      requestId:randomUUID(),name:"Cliente Sintético",email:"prueba@example.com",phone:"+542910000000",dni:"12.345.678"}));
  }
  const read= (actor:AccountIdentity)=>runWithActorContext(db,actor, tx=>tx.execute(sql`select * from public.bookings`));
  const clients= (actor:AccountIdentity)=>runWithActorContext(db,actor, tx=>tx.execute(sql`select public_id,xmin::text as version,notes from public.establishment_clients`));
  it("consulta un mes acotado solo para la agenda publicada y respeta su disponibilidad diaria",async()=>{
    const [slot]=await options();
    const {professional,date}=slot!;
    const rows=await agendaMonth(db,a.slug,professional,date,"2099-01-01");
    expect(rows).toHaveLength(31);
    expect(rows[0]?.date).toBe(date);
    expect(rows[0]?.day).toMatchObject({special:null,busy:[]});
    expect((await agendaMonth(db,a.slug,randomUUID(),date,date))[0]?.day).toBeNull();
  });
  if (process.env.F4_BENCHMARK==="1") {
    it("mide disponibilidad diaria con SQL y 20 solicitudes simultáneas",async()=>{
      const {measureAvailability}=await import("./booking-load");
      const result=await measureAvailability(pg,admin.userId);
      process.stdout.write("Disponibilidad (ms) "+JSON.stringify(result)+"\n");
      expect(result.p95).toBeLessThan(150);
    },60000);
  }
  it("combina texto, rubro, barrio y servicio, y retira locales suspendidos",async()=>{
    const [category]=await listActiveCategories(db);
    const input={q:(await profile(db,a.slug))!.name,category:category!.slug,area:"noro",service:"COR"};
    expect((await directory(db,input)).shops.map(s=>s.slug)).toEqual([a.slug]);
    expect((await directory(db,{...input,area:"Otros"})).shops).toHaveLength(0);
    const stale=(await options())[0];
    await moderation("approved","suspended");
    try {
      expect(await profile(db,a.slug)).toBeNull();
      expect((await directory(db,input)).shops).toHaveLength(0);
      await expect(reserve(db,null,stale)).rejects.toThrow();
    } finally {await moderation("suspended","approved");}
  });

  it("prioriza el plan sobre el nombre entre coincidencias y no expone fichas privadas", async()=>{
    const shop=(await profile(db,a.slug))!;
    const [category]=await listActiveCategories(db);
    const paid=await createEstablishmentWithOwner(db,{actor:other,input:{name:shop.name+" Z",slug:randomUUID(),
      initialProfessionalName:"Otra persona",categoryId:category!.id}});
    const id=String(paid.establishmentId);
    const current=async()=>(await adminOverview(db,admin,{q:paid.slug})).rows[0]!;
    await moderate(db,admin,{establishmentId:id,from:"pending_review",to:"approved",version:(await current()).version});
    try {
      const order=async()=>(await directory(db,{q:shop.name})).shops.map(s=>s.slug);
      expect(await order()).toEqual([a.slug,paid.slug]);
      await setPlan(db,admin,{establishmentId:id,from:"free",to:"pro",version:(await current()).planVersion});
      expect(await order()).toEqual([paid.slug,a.slug]);
      const publicData=JSON.stringify(await directory(db,{q:shop.name}));
      expect(publicData).not.toMatch(/client_dni_hash|email|phone|notes|request_hash|is_blocked/);
    } finally {
      await moderate(db,admin,{establishmentId:id,from:"approved",to:"suspended",version:(await current()).version});
    }
  });

  it("serializa cien intentos, reconoce el reintento y aísla los contactos y las notas",async()=>{
    const slot=(await options())[0]!;
    const range=reportRange("7");
    const volume=async()=>aggregate((await businesses(db,admin,range)).metrics!,range).now;
    const initial=await volume();
    const requests=Array.from({length:100},()=>({...slot,requestId:randomUUID()}));
    const race=await barrier("tb:quota:"+a.establishmentId,requests.map(r=>()=>reserve(db,null,r)),10);
    const index=race.findIndex(r=>r.status==="fulfilled");
    if (index<0 && race[0]?.status==="rejected") throw race[0].reason;
    expect(race.filter(r=>r.status==="rejected" && failure(r.reason).status===409)).toHaveLength(99);
    const request=requests[index]!;
    const again=await reserve(db,null,request);
    expect(again.replayed).toBe(true);
    const final=await volume();
    expect(final.confirmed-initial.confirmed).toBe(1);
    expect(final.gross-initial.gross).toBeCloseTo(5200.30,2);
    expect(JSON.stringify(final)).not.toContain(request.email);
    await expect(reserve(db,null,{...request,name:"Otra persona"})).rejects.toThrow();
    expect(await read(owner)).toHaveLength(1);
    expect(await read(staff)).toHaveLength(1);
    expect(await read(other)).toHaveLength(0);
    expect(await clients(staff)).toHaveLength(0);
    expect(await db.execute(sql`select * from public.bookings`)).toHaveLength(0);
    expect(await pg`select id from public.notification_outbox where establishment_id=${String(a.establishmentId)} and booking_id is not null`).toHaveLength(2);
    const workspace=await loadWorkspace(db,owner,a.establishmentPublicId);
    const {rows,quota}=await calendar(db,owner,workspace,slot.date,true);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({canCancel:true,finished:false});
    expect(quota).toEqual({used:1,cap:15});
    expect((await customers(db,owner,workspace,undefined,1)).list).toHaveLength(1);
    const [customer]=await clients(owner);
    const edit={client:customer!.public_id,version:customer!.version,notes:"Solo del local",blocked:"yes"};
    await expect(updateClient(db,staff,edit)).rejects.toThrow();
    await updateClient(db,owner,edit);
    await expect(updateClient(db,owner,edit)).rejects.toThrow();
    await expect(reserve(db,null,(await options())[0])).rejects.toThrow();
    await updateClient(db,owner,{...edit,blocked:"no",version:(await clients(owner))[0]!.version});
    await expect(mutate(staff,a,{op:"block",start:slot.date+"T08:15",end:slot.date+"T09:00",reason:"Pausa"})).rejects.toThrow();
    const cancel={booking:again.reference,status:"cancelled_by_professional"};
    await expect(changeStatus(db,other,cancel)).rejects.toThrow();
    await expect(changeStatus(db,staff,{...cancel,status:"no_show"})).rejects.toThrow();
    await changeStatus(db,staff,cancel);
    expect((await read(owner))[0]?.counts_toward_quota).toBe(false);
    expect((await options())[0]?.start).toBe(slot.start);
  },30000);

  if (process.env.F4_HTTP==="1") {
    it("HTTP real · 10 solicitudes, una creación, nueve conflictos y cero datos privados públicos",async()=>{
      const origin="http://localhost:3000";
      const slot=(await options(12))[0]!;
      const query=new URLSearchParams({slug:a.slug,date:slot.date,professional:slot.professional,service:slot.service});
      const availabilityUrl=origin+"/api/bookings?"+query;
      const before=await fetch(availabilityUrl);
      expect(before.status).toBe(200);
      expect((await before.json()).slots[0].start).toBe(Date.parse(slot.start));
      const post=(body:object,source=origin)=>fetch(origin+"/api/bookings",{method:"POST",
        headers:{"content-type":"application/json",origin:source},body:JSON.stringify(body)});
      expect((await post(slot,"https://example.invalid")).status).toBe(403);
      expect((await post({...slot,manual:true})).status).toBe(403);
      const form=await fetch(origin+"/"+a.slug+"?oferta="+slot.service+"."+slot.professional+"&fecha="+slot.date);
      expect(form.status).toBe(200);
      const html=await form.text();
      expect(html).toContain("Elegí el horario");
      expect(html).toContain(`rel="canonical" href="${origin}/${a.slug}"`);
      expect(html).toContain(`property="og:image" content="${origin}/api/og"`);
      const requests=Array.from({length:10},()=>({...slot,requestId:randomUUID(),dni:String(randomInt(30000000,40000000))}));
      const results=await Promise.all(requests.map(data=>post(data)));
      expect(results.filter(r=>r.status===201)).toHaveLength(1);
      expect(results.filter(r=>r.status===409)).toHaveLength(9);
      const index=results.findIndex(r=>r.status===201);
      const {reference}=await results[index]!.json();
      try {
        const after=await fetch(availabilityUrl);
        const body=await after.text();
        expect(JSON.parse(body).slots.some((s:{start:number})=>s.start===Date.parse(slot.start))).toBe(false);
        for (const value of [slot.name,slot.phone,slot.email,reference]) expect(body).not.toContain(value);
        expect((await post(requests[index]!)).status).toBe(200);
      } finally {await changeStatus(db,owner,{booking:reference,status:"cancelled_by_professional"});}
    },30000);
  }
  it("F4-M01 · conserva el aviso online y permite al dueño y al personal cargar turnos próximos",async()=>{
    const id=String(a.establishmentId);
    const candidates=[...await options(0),...await options(1)];
    const first=candidates[0]!;
    const second=candidates.find(r=>Date.parse(r.start)>=Date.parse(first.start)+3600000)!;
    const [settings]=await pg`select min_booking_notice_minutes as notice from public.establishments where id=${id}`;
    await pg`update public.establishments set min_booking_notice_minutes=1440 where id=${id}`;
    try {
      for (const [actor,slot] of [[owner,first],[staff,second]] as const) {
        expect(Date.parse(slot.start)-Date.now()).toBeLessThan(86400000);
        await expect(reserve(db,null,slot)).rejects.toMatchObject({cause:{code:"TB409"}});
        await expect(reserve(db,other,slot,true)).rejects.toMatchObject({cause:{code:"42501"}});
        const {reference}=await reserve(db,actor,slot,true);
        await expect(reserve(db,actor,{...slot,requestId:randomUUID()},true)).rejects.toMatchObject({cause:{code:"TB409"}});
        await changeStatus(db,actor,{booking:reference,status:"cancelled_by_professional"});
      }
      const past=new Date(Date.parse(first.start)-2*86400000).toISOString();
      await expect(reserve(db,owner,{...first,start:past,date:past.slice(0,10),requestId:randomUUID()},true))
        .rejects.toMatchObject({cause:{code:"TB409"}});
    } finally {
      await pg`update public.establishments set min_booking_notice_minutes=${settings!.notice} where id=${id}`;
    }
  });

  it("comparte el último cupo entre web y recepción, incluso para fechas de otro mes", async()=>{
    const requests=(await Promise.all([35,36,37].map(n=>options(n)))).flatMap(list=>
      list.filter(r=>r.start.endsWith(":00:00.000Z")));
    expect(requests.length).toBeGreaterThanOrEqual(19);
    await expect(reserve(db,other,requests[0],true)).rejects.toThrow();
    await expect(reserve(db,null,{...requests[0],price:1})).rejects.toThrow();
    for(const r of requests.slice(0,14)) await reserve(db,staff,r,true);
    const race=await barrier("tb:quota:"+a.establishmentId,requests.slice(14,19).map((r,i)=>()=>reserve(db,i%2?staff:null,r,!!(i%2))));
    expect(race.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    expect(race.filter(r=>r.status==="rejected" && failure(r.reason).message.includes("cupo"))).toHaveLength(4);
    expect((await read(owner)).filter(r=>r.counts_toward_quota)).toHaveLength(15);
    const [months]=await pg`select count(*)::int as used from public.bookings where establishment_id=${String(a.establishmentId)}
      and counts_toward_quota and quota_month=date_trunc('month',created_at at time zone snapshot_timezone)::date
      and quota_month<date_trunc('month',starts_at at time zone snapshot_timezone)::date`;
    expect(months!.used).toBe(15);
  },30000);

  it("conserva P1 ante ausencia, cancelación del cliente y atención",async()=>{
    const eid=String(a.establishmentId);
    const [freed]=await pg`select public_id from public.bookings where establishment_id=${eid} and status='confirmed' limit 1`;
    await changeStatus(db,owner,{booking:freed!.public_id,status:"cancelled_by_professional"});
    for (const [i,status] of ["no_show","completed","cancelled_by_client"].entries()) {
      const id=String(await fixtureBooking(pg,a.establishmentId,-i-1));
      const [prev]=await pg`select public_id from public.bookings where id=${id}`;
      if (i===2) await pg`update public.bookings set version=2,status='cancelled_by_client',cancelled_at=now() where id=${id}`;
      else await changeStatus(db,owner,{booking:prev!.public_id,status});
      const [check]=await pg`select counts_toward_quota as counted,status from public.bookings where id=${id}`;
      expect(check).toEqual({counted:true,status});
      await expect(changeStatus(db,owner,{booking:prev!.public_id,status:"cancelled_by_professional"})).rejects.toThrow();
    }
    await expect(pg`update public.bookings set snapshot_service_name='Otro' where establishment_id=${eid}`)
      .rejects.toMatchObject({code:"23514"});
    await expect(runWithActorContext(db,owner,tx=>tx.execute(sql`update public.bookings set status='completed'`)))
      .rejects.toMatchObject({cause:{code:"42501"}});
  });

  it.each([0,-4])("F4-H01 · deniega cancelación profesional una vez iniciado el turno (día %i)",async offset=>{
    const id=String(await fixtureBooking(pg,a.establishmentId,offset));
    const [b]=await pg`select public_id, (starts_at at time zone snapshot_timezone)::date::text as day
      from public.bookings where id=${id}`;
    const command={booking:b!.public_id,status:"cancelled_by_professional"};
    for (const actor of [owner,staff]) {
      await expect(changeStatus(db,actor,command)).rejects.toMatchObject({cause:{code:"TB409"}});
    }
    await expect(pg`update public.bookings set status='cancelled_by_professional',cancelled_at=now(),version=version+1
      where id=${id}`).rejects.toMatchObject({code:"23514"});
    const [persisted]=await pg`select status,version,counts_toward_quota,cancelled_at from public.bookings where id=${id}`;
    expect(persisted).toEqual({status:"confirmed",version:1,counts_toward_quota:true,cancelled_at:null});
    expect(await pg`select id from public.notification_outbox where booking_id=${id} and type='booking_cancelled'`).toHaveLength(0);
    const view=await loadWorkspace(db,owner,a.establishmentPublicId);
    const {rows}=await calendar(db,owner,view,b!.day,false);
    expect(rows.find(r=>r.ref===b!.public_id)).toMatchObject({canCancel:false,finished:offset<0});
  });

  it("controla solapes, adicionales y retenciones vencidas con dos agendas y conserva P2",async()=>{
    const establishmentId=String(a.establishmentId);
    const row=async()=>(await adminOverview(db,admin,{q:a.slug})).rows[0]!;
    const version=(await row()).planVersion;
    const pending=(await options(10))[0]!;
    const change=await barrier("tb:est:"+establishmentId,[
      ()=>setPlan(db,admin,{establishmentId,from:"free",to:"unlimited",version}),
      ()=>reserve(db,null,pending),
    ]);
    expect(change[0]?.status).toBe("fulfilled");
    if (change[1]?.status==="rejected") expect(failure(change[1].reason).message).toContain("cupo");
    for (const offset of [11,12]) {
      const item=(await options(offset))[0]!;
      const restriction=offset===11?{op:"exception",date:item.date,ranges:[]}:
        {op:"block",start:item.date+"T08:15",end:item.date+"T09:00",reason:"Pausa"};
      const results=await barrier("tb:agenda:"+a.professionalId,[
        ()=>mutate(staff,a,restriction),()=>reserve(db,null,item),
      ]);
      expect(results.filter(r=>r.status==="fulfilled")).toHaveLength(1);
      expect(results.filter(r=>r.status==="rejected" && failure(r.reason).status===409)).toHaveLength(1);
      expect((await options(offset)).some(s=>s.start===item.start)).toBe(false);
    }
    const previous=(await options(13))[0]!;
    const race=await barrier("tb:est:"+establishmentId,[
      ()=>moderation("approved","suspended"),()=>reserve(db,null,previous),
    ]);
    expect(race[0]?.status).toBe("fulfilled");
    try {
      expect(await profile(db,a.slug)).toBeNull();
      await expect(reserve(db,null,{...previous,requestId:randomUUID()})).rejects.toThrow();
      const [count]=await pg`select count(*)::int as created from public.bookings where request_id=${previous.requestId}`;
      expect(count!.created).toBe(race[1]?.status==="fulfilled"?1:0);
    } finally {await moderation("suspended","approved");}
    const extra=await createProfessionalForEstablishment(db,{actor:owner,establishmentId:a.establishmentId,input:{displayName:"Otra agenda"}});
    const view=await loadWorkspace(db,owner,a.establishmentPublicId);
    const serviceId=String(view.services[0]!.id);
    const professionalId=String(extra.id);
    await mutate(owner,a,{op:"assignment",professionalId,serviceId,active:"true"});
    const slot=(await options(9))[0]!;
    await mutate(owner,a,{op:"shift",professionalId,day:String(new Date(slot.date).getUTCDay()),start:"08:00",end:"20:00"});
    const addon=await mutate(owner,a,{op:"addon",serviceId,name:"Lavado",duration:"10",price:"200.50",active:"true"});
    const first={...slot,extras:[String(addon.id)],duration:50,occupied:60,price:540080};
    const second={...slot,requestId:randomUUID(),professional:(await profile(db,a.slug))!.offers.find(o=>o.professional!==slot.professional)!.professional};
    await expect(reserve(db,staff,second,true)).rejects.toThrow();
    await pg`insert into public.bookings(establishment_id,professional_id,service_id,client_dni_hash,client_name,client_email,
      client_phone,source,request_id,request_hash,starts_at,ends_at,status,quota_month,snapshot_timezone,snapshot_service_name,
      snapshot_pricing_mode,snapshot_duration_minutes,snapshot_buffer_minutes,snapshot_base_price,snapshot_addons_total,snapshot_total_price,
      snapshot_cancellation_window_hours,created_at,hold_expires_at)
      select establishment_id,professional_id,service_id,client_dni_hash,client_name,client_email,client_phone,source,gen_random_uuid(),
        request_hash,${slot.start}::timestamptz,${slot.start}::timestamptz+interval '50 min','pending_payment',quota_month,
        snapshot_timezone,snapshot_service_name,snapshot_pricing_mode,40,10,snapshot_base_price,snapshot_addons_total,snapshot_total_price,
        snapshot_cancellation_window_hours,now()-interval '20 min',now()-interval '5 min' from public.bookings
        where establishment_id=${establishmentId} and professional_id=${String(a.professionalId)} and service_id=${serviceId} limit 1`;
    const [one,two]=await Promise.all([reserve(db,null,first),reserve(db,owner,second,true)]);
    expect((await read(staff)).some(b=>b.public_id===two.reference)).toBe(false);
    const occupied=await read(owner);
    expect(occupied.find(b=>b.status==="expired")?.counts_toward_quota).toBe(false);
    expect(occupied.find(b=>b.public_id===one.reference)?.snapshot_total_price).toBe("5400.80");
    expect(await runWithActorContext(db,staff,tx=>tx.select().from(schema.bookingAddons))).toHaveLength(1);
    const shifted=(mins:number)=>({...slot,start:new Date(Date.parse(slot.start)+mins*60000).toISOString(),requestId:randomUUID()});
    await expect(reserve(db,null,shifted(30))).rejects.toThrow();
    await reserve(db,null,shifted(60));
    await expect(mutate(staff,a,{op:"exception",date:slot.date,ranges:[]})).rejects.toThrow();
    await setPlan(db,admin,{establishmentId,from:"unlimited",to:"free",version:(await row()).planVersion,
      periodEnd:(new Date().getUTCFullYear()+1)+"-05-01T12:00"});
    const requestId=(await row()).requestId;
    await chooseAgenda(db,owner,{establishmentId,requestId,professionalId});
    await pg`update public.establishment_subscriptions set current_period_start=now()-interval '30 days',
      current_period_end=now()-interval '1 minute' where establishment_id=${establishmentId}`;
    expect(await applyReduction(db,admin,{establishmentId,requestId})).toBe(1);
    expect((await profile(db,a.slug))!.offers.map(o=>o.professional)).toEqual([second.professional]);
    await expect(reserve(db,null,shifted(120))).rejects.toThrow();
    const inactive=await loadWorkspace(db,owner,a.establishmentPublicId,a.professionalPublicId,"calendario");
    expect((await calendar(db,owner,inactive,slot.date,false)).rows).toHaveLength(2);
  });
});
