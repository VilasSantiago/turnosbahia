import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RuntimeDb } from "@/db";
import * as schema from "@/db/schema";
import { runWithActorContext } from "@/db/context";
import { parseRuntimeEnv } from "@/lib/env";
import { listActiveCategories } from "@/modules/establishments/categories.repo";
import { createEstablishmentWithOwner, assignStaffMemberToProfessional } from "@/modules/establishments/establishments.repo";
import { ensureProfileForUser } from "@/modules/identity/profiles.repo";
import type { AccountIdentity } from "@/modules/identity/rbac";
import { createSyntheticUser } from "./mfa-test-helpers";
import { loadWorkspace, mutateCatalog } from "@/modules/catalog/repo";
import { previewDay } from "@/modules/catalog/preview";

describe("Fase 3 · catálogo, agendas y aislamiento", () => {
  let app: ReturnType<typeof postgres>, db: RuntimeDb, owner: AccountIdentity, staff: AccountIdentity, other: AccountIdentity;
  type Shop = Awaited<ReturnType<typeof createEstablishmentWithOwner>>;
  let a: Shop, b: Shop;
  const service = { op: "service", name: "Corte", duration: "40", buffer: "10",
    price: "5200.30", pricing: "fixed", depositType: "none", active: "true" };
  const mutate = (actor: AccountIdentity, shop: Shop, data: object) =>
    mutateCatalog(db, actor, { establishmentId: String(shop.establishmentId), professionalId: String(shop.professionalId), ...data });

  beforeAll(async () => {
    const env = parseRuntimeEnv(process.env);
    app = postgres(env.DATABASE_URL, {prepare:false, max:5});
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
      name:"Estudio",slug:randomUUID(),initialProfessionalName:"Eva",categoryId:category!.id,
    }});
    a = await create(owner); b = await create(other);
    await assignStaffMemberToProfessional(db,{actor:owner, establishmentId:a.establishmentId,
      input:{staffUserId:staff.userId, professionalId:a.professionalId}});
  });
  afterAll(async () => { await app?.end(); });

  it("impide leer o asignar servicios de otro establecimiento en servidor y SQL", async () => {
    await mutate(owner,a,service);
    const view = await loadWorkspace(db,owner,a.establishmentPublicId);
    const [first] = view.services;
    expect(first?.price).toBe("5200.30");
    await expect(loadWorkspace(db,other,a.establishmentPublicId)).rejects.toThrow();
    await expect(mutate(staff,a,service)).rejects.toThrow();
    await expect(mutate(other,b,{ op:"assignment", serviceId:String(first!.id), active:"true" })).rejects.toThrow();
    expect(await runWithActorContext(db, other, tx => tx.select().from(schema.services))).toHaveLength(0);
    await expect(runWithActorContext(db,other,tx=>tx.execute(sql`insert into public.professional_services
      (establishment_id,professional_id,service_id) values(${String(b.establishmentId)},${String(b.professionalId)},${String(first!.id)})`)))
      .rejects.toMatchObject({cause:{code:"23503"}});
  });
  it("recalcula la oferta por agenda y rechaza adicionales duplicados o ajenos y ediciones obsoletas", async () => {
    const {id} = await mutate(owner,a,{...service,name:"Corte especial"});
    const get = () => loadWorkspace(db,owner,a.establishmentPublicId);
    const initial = await get();
    const entry = initial.services.find(s=>s.id===id)!;
    const link = initial.assignments.find(s=>s.serviceId===id)!;
    const override = {op:"assignment",serviceId:String(id),version:link.version,active:"true",price:"4000",duration:"30"};
    await mutate(owner,a,override);
    await expect(mutate(owner,a,override)).rejects.toThrow(/cambió/);
    const extra = await mutate(owner,a,{op:"addon",serviceId:String(id),name:"Lavado",duration:"10",price:"200.50",active:"true"});
    const view = await get();
    const day = (extras:string[])=>previewDay(view,"2030-01-03",entry.publicId,extras,Date.parse("2030-01-01T12:00Z"));
    expect(day([String(extra.id)])).toMatchObject({price:420050,duration:40,occupied:50,deposit:0});
    expect(day([String(extra.id),String(extra.id)])).toBeNull();
    expect(day(["0"])).toBeNull();
    const assignment = view.assignments.find(s=>s.serviceId===id)!;
    await mutate(owner,a,{...override,version:assignment.version,active:"false"});
    expect(previewDay(await get(),"2030-01-03",entry.publicId,[],Date.parse("2030-01-01T12:00Z"))).toBeNull();
  });
  it("rechaza señas en Free incluso con SQL directo",async()=>{
    await expect(mutate(owner,a,{ ...service,depositType:"percentage",deposit:"20",consent:"yes" })).rejects.toThrow();
    await expect(runWithActorContext(db,owner,tx=>tx.execute(sql`insert into public.services
      (establishment_id,name,duration_minutes,price,deposit_enabled,deposit_type,deposit_value)
      values(${String(a.establishmentId)},'Inválido',30,100,true,'fixed',20)`))).rejects.toMatchObject({cause:{code:"42501"}});
  });
  it("serializa dos franjas superpuestas, admite contiguas y revierte la excepción inválida",async()=>{
    const shift = { op:"shift",day:"4",start:"09:00",end:"12:00" };
    const race = await Promise.allSettled([mutate(owner,a,shift),mutate(owner,a,{...shift,start:"11:00"})]);
    expect(race.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    await mutate(owner,a,{...shift,start:"12:00",end:"13:00"});
    await mutate(owner,a,{op:"exception",date:"2030-01-01",ranges:[]});
    await expect(mutate(owner,a,{op:"exception",date:"2030-01-01",
      ranges:[{start:"09:00",end:"14:00"},{start:"13:00",end:"15:00"}]})).rejects.toThrow();
    const view = await loadWorkspace(db,owner,a.establishmentPublicId);
    expect(view.exceptions[0]?.isClosed).toBe(true);
    expect(view.weekly).toHaveLength(2);
  });
  it("permite horarios, excepciones y bloqueos al personal solo para su propia agenda",async()=>{
    const block = {op:"block",start:"2030-02-01T10:00",end:"2030-02-01T11:00",reason:"Pausa"};
    await mutate(staff,a,block);
    await expect(mutate(staff,b,block)).rejects.toThrow();
    const shift = {op:"shift",day:"1",start:"12:00",end:"13:00"};
    await mutate(staff,a,shift);
    await mutate(staff,a,{op:"exception",date:"2030-02-02",ranges:[{start:"09:00",end:"12:00"}]});
    const own = await loadWorkspace(db,staff,a.establishmentPublicId);
    expect(own.weekly.some(r=>r.day===1)).toBe(true);
    expect(own.exceptions.find(e=>e.date==="2030-02-02")?.ranges).toHaveLength(1);
    await expect(mutate(staff,b,shift)).rejects.toThrow();
    await expect(mutate(staff,a,{op:"settings",version:own.shopVersion,notice:"1",advance:"30",interval:"10"})).rejects.toThrow();
    const [entry] = (await loadWorkspace(db,staff,a.establishmentPublicId)).blocks;
    expect(entry?.startsAt.toISOString()).toBe("2030-02-01T13:00:00.000Z");
    await mutate(staff,a,{op:"removeBlock",id:String(entry!.id)});
  });
  it("carga datos por pestaña y conserva los avisos del titular y el alcance de personal", async () => {
    await mutate(other,b,service);
    await mutate(other,b,{op:"shift",day:"2",start:"09:00",end:"10:00"});
    const load=(tab:string)=>loadWorkspace(db,other,b.establishmentPublicId,undefined,tab);
    const people=await load("clientes");
    expect(people).toMatchObject({hasOffer:true,hasHours:true,services:[],assignments:[],weekly:[],addons:[],blocks:[],busy:[]});
    const shifts=await load("horarios");
    expect(shifts.services).toHaveLength(0);
    expect(shifts.weekly).toHaveLength(1);
    const catalog=await load("servicios");
    expect(catalog.services).toHaveLength(1);
    expect(catalog.weekly).toHaveLength(0);
    const preview=await load("disponibilidad");
    expect(preview.services).toHaveLength(1);
    expect(preview.weekly).toHaveLength(1);
    await expect(loadWorkspace(db,staff,b.establishmentPublicId,undefined,"clientes")).rejects.toThrow();
    const fallback=await loadWorkspace(db,staff,a.establishmentPublicId,undefined,"clientes");
    expect(fallback.tab).toBe("horarios");
    expect(fallback.quota).toBeNull();
  });

});
