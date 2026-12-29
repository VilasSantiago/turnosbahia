import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RuntimeDb } from "@/db";
import { runWithActorContext, runWithPlanReductionContext } from "@/db/context";
import * as schema from "@/db/schema";
import { parseRuntimeEnv } from "@/lib/env";
import { parseMigrationEnv } from "@/lib/env.migration";
import { listActiveCategories } from "@/modules/establishments/categories.repo";
import {
  createEstablishmentWithOwner, createProfessionalForEstablishment,
} from "@/modules/establishments/establishments.repo";
import {
  adminOverview, applyDueReductions, applyReduction, chooseAgenda, manageCategory, moderate, setPlan,
} from "@/modules/establishments/management.repo";
import { saveCost,voidCost } from "@/modules/metrics/expense.repo";
import { businesses } from "@/modules/metrics/businesses.repo";
import { reportRange } from "@/modules/metrics/summary";
import { catalog, current, link, publish, resume, settle, start } from "@/modules/subscriptions/billing.repo";
import { loadWorkspace, mutateCatalog } from "@/modules/catalog/repo";
import { ensureProfileForUser } from "@/modules/identity/profiles.repo";
import type { AccountIdentity } from "@/modules/identity/rbac";
import { createConfirmedPlatformAdmin, createSyntheticUser, requireSupabaseAdminDbUrl } from "./mfa-test-helpers";

describe("Fase 2.5 · administración y P2", () => {
  let app: ReturnType<typeof postgres>, migrator: ReturnType<typeof postgres>;
  let db: RuntimeDb;
  let admin: AccountIdentity, owner: AccountIdentity, other: AccountIdentity;
  let categoryId: bigint;
  let notice: { recipientEmail: string; ownerDisplayName: string; encryption: { keyHex: string; keyVersion: number } };

  beforeAll(async () => {
    const runtimeEnv = parseRuntimeEnv(process.env);
    const migrationUrl = parseMigrationEnv(process.env).DATABASE_MIGRATION_URL;
    app = postgres(runtimeEnv.DATABASE_URL, { prepare: false });
    migrator = postgres(migrationUrl, { prepare: false });
    db = drizzle(app, { schema });
    const identity = await createConfirmedPlatformAdmin({ runtimeEnv, runtimeDb: db,
      migrationUrl, adminDbUrl: requireSupabaseAdminDbUrl(), prefix: "mgmt-admin", fullName: "Admin Prueba" });
    admin = { platformRole: "platform_admin", userId: identity.id, aal: "aal2",
      mfaState: "confirmed_enrolled", hasVerifiedTotpFactor: true, mfaVerifiedAtUnixSec: Math.floor(Date.now()/1000) };
    async function regular(prefix: string): Promise<AccountIdentity> {
      const user = await createSyntheticUser(runtimeEnv, prefix, { confirmEmail: true });
      await ensureProfileForUser(db, { userId: user.id, fullName: "Titular Prueba" });
      return { userId: user.id, platformRole: "user", aal: "aal1", mfaState: "not_applicable",
        hasVerifiedTotpFactor: false, mfaVerifiedAtUnixSec: null };
    }
    owner = await regular("mgmt-owner");
    other = await regular("mgmt-other");
    const [active] = await listActiveCategories(db);
    if (!active) throw new Error("Se requiere una categoría activa de la semilla.");
    categoryId = active.id;
    notice = { recipientEmail: "admin@example.test", ownerDisplayName: "Titular Prueba",
      encryption: { keyHex: runtimeEnv.ENCRYPTION_KEY, keyVersion: runtimeEnv.ENCRYPTION_KEY_VERSION } };
  });
  afterAll(async () => {
    try {
      if (owner) await migrator`update public.establishments e set moderation_status='suspended'
        from public.establishment_members m where e.id=m.establishment_id and m.role='owner'
          and m.user_id=${owner.userId} and e.moderation_status='approved'`;
    } finally { await Promise.all([app?.end(), migrator?.end()]); }
  });

  const input = () => ({ name: "Estudio Sur", slug: randomUUID(), initialProfessionalName: "Sol", categoryId });
  async function row(slug: string) {
    const [entry] = (await adminOverview(db, admin, { q: slug })).rows;
    if (!entry) throw new Error("No se encontró la ficha sintética.");
    return entry;
  }

  it("revierte el alta si falla el aviso y encola una sola vez al repetir un slug", async () => {
    const data = input();
    await expect(createEstablishmentWithOwner(db, { actor: owner, input: data,
      notice: { ...notice, recipientEmail: "invalido" } })).rejects.toThrow();
    expect((await adminOverview(db, admin, { q: data.slug })).rows).toHaveLength(0);
    const attempts = await Promise.allSettled([1, 2].map(() =>
      createEstablishmentWithOwner(db, { actor: owner, input: data, notice })));
    expect(attempts.filter(r => r.status === "fulfilled")).toHaveLength(1);
    const created = await row(data.slug);
    expect(created).toMatchObject({ status: "pending_review", plan: "free" });
    const notices = await migrator`select id from public.notification_outbox where establishment_id=${created.id.toString()}
      and type='admin_establishment_pending'`;
    expect(notices).toHaveLength(1);
    // Aislar el sobre sintético del worker de otras suites que utilizan una clave efímera distinta.
    await migrator`update public.notification_outbox set status='cancelled', cancelled_at=now(), encrypted_envelope=null
      where establishment_id=${created.id.toString()} and type='admin_establishment_pending' and status='pending'`;
  });

  it("actualiza métricas globales y filtros al aprobar, suspender y reactivar", async () => {
    const created = await createEstablishmentWithOwner(db, { actor: owner, input: input() });
    const filter = { q: created.slug, status: "approved" as const };
    const before = await adminOverview(db, admin, filter);
    expect(before.rows).toHaveLength(0);
    const initial = before.totals.find(t => t.status === "approved")?.count ?? 0;
    for (const to of ["approved", "suspended", "approved"]) {
      const current = await row(created.slug);
      await moderate(db, admin, { establishmentId: String(created.establishmentId),
        version: current.version, from: current.status, to });
      const result = await adminOverview(db, admin, filter);
      const visible = to === "approved" ? 1 : 0;
      expect(result.rows).toHaveLength(visible);
      expect(result.totals.find(t => t.status === "approved")?.count ?? 0).toBe(initial + visible);
    }
  });

  it("exige MFA, evita decisiones concurrentes y audita solo la ganadora", async () => {
    const created = await createEstablishmentWithOwner(db, { actor: owner, input: input() });
    const { id, version } = await row(created.slug);
    const form = { establishmentId: String(id), from: "pending_review", to: "approved", version };
    await expect(moderate(db, { ...admin, aal: "aal1" }, form)).rejects.toThrow();
    await expect(moderate(db, owner, form)).rejects.toThrow();
    const decisions = await Promise.allSettled(["approved", "rejected"].map(to => moderate(db, admin, { ...form, to })));
    expect(decisions.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(await migrator`select id from public.audit_logs where establishment_id=${String(id)}
      and action='admin.establishment.moderated'`).toHaveLength(1);
  });

  it("da de baja categorías sin eliminar referencias y bloquea altas con rubro inactivo", async () => {
    const form = { name: "Artes", slug: randomUUID(), active: "true", sortOrder: "90" };
    await expect(manageCategory(db, owner, form)).rejects.toThrow();
    const id = await manageCategory(db, admin, form);
    const existing = await createEstablishmentWithOwner(db, { actor: owner, input: { ...input(), categoryId: id } });
    const otherShop = await createEstablishmentWithOwner(db, { actor: owner, input: input() });
    const [entry] = await migrator`select xmin::text as version from public.categories where id=${String(id)}`;
    await manageCategory(db, admin, { ...form, categoryId: String(id), version: entry!.version, active: "false" });
    const resave = (target: bigint) => runWithActorContext(db, owner, tx => tx.execute(sql`
      update public.establishments set category_id=${String(id)}::bigint, name='Local editado'
      where id=${String(target)}::bigint returning id`));
    expect(await resave(existing.establishmentId)).toHaveLength(1);
    await expect(resave(otherShop.establishmentId)).rejects.toMatchObject({ cause: { code: "22023" } });
    expect((await listActiveCategories(db)).some(c => c.id === id)).toBe(false);
    await expect(createEstablishmentWithOwner(db, { actor: owner, input: { ...input(), categoryId: id } })).rejects.toThrow();
  });

  it("aísla el lote de P2 del portal, usuarios y otros workers", async () => {
    for (const [scope, sub, aal, portal] of [
      ["", "", "", ""], ["notification_dispatcher", "", "", ""],
      ["plan_reductions_cron", owner.userId, "", ""],
      ["plan_reductions_cron", "", "aal1", ""], ["plan_reductions_cron", "", "", "999"],
    ] as const) {
      await expect(app.begin(async tx => {
        await tx`select set_config('app.worker_scope',${scope},true), set_config('app.actor_aal',${aal},true),
          set_config('request.jwt.claim.sub',${sub},true), set_config('app.portal_identity_id',${portal},true)`;
        await tx`select private.apply_due_plan_reductions()`;
      })).rejects.toMatchObject({ code: "42501" });
    }
  });

  it("limpia el ámbito y el timeout de P2 tanto al confirmar como al revertir", async () => {
    const single = postgres(parseRuntimeEnv(process.env).DATABASE_URL, {max:1,prepare:false});
    const runtime = drizzle(single, {schema});
    const read = () => single`select coalesce(current_setting('app.worker_scope',true),'') as scope,
      current_setting('statement_timeout') as timeout`;
    try {
      const [initial] = await read();
      for (const rollback of [false,true]) {
        const worker = runWithPlanReductionContext(runtime,async tx=>{
          const [state] = await tx.execute(sql`select current_setting('app.worker_scope') as scope,
            current_setting('statement_timeout') as timeout`);
          expect(state).toMatchObject({ scope:"plan_reductions_cron", timeout:"5s" });
          if (rollback) throw new Error("revertir lote");
        });
        if (rollback) await expect(worker).rejects.toThrow("revertir lote");
        else await worker;
        expect((await read())[0]).toEqual(initial);
      }
    } finally { await single.end(); }
  });

  it("requiere un cierre futuro tras una renovación y protege la fecha aún vigente", async () => {
    const shop = await createEstablishmentWithOwner(db, { actor: owner, input: input() });
    const establishmentId = String(shop.establishmentId);
    const periodEnd = `${new Date().getUTCFullYear() + 2}-04-01T00:00`;
    await setPlan(db, admin, { establishmentId, from: "free", to: "pro", periodEnd,
      version: (await row(shop.slug)).planVersion });
    const reduce = async (end?: string) => setPlan(db, admin, { establishmentId,
      from: "pro", to: "free", periodEnd: end, version: (await row(shop.slug)).planVersion });
    await expect(reduce(periodEnd)).rejects.toMatchObject({ cause: { code: "22023" } });
    const expire = () => migrator`update public.establishment_subscriptions set
      current_period_start=now()-interval '31 days',current_period_end=now()-interval '1 day'
      where establishment_id=${establishmentId}`;
    await expire();
    await expect(reduce()).rejects.toMatchObject({ cause: { code: "22023" } });
    await reduce(periodEnd);
    const scheduled = await row(shop.slug);
    expect(scheduled.periodEnd?.toISOString()).toBe(periodEnd.slice(0,10) + "T03:00:00.000Z");
    expect(await applyReduction(db, admin, { establishmentId, requestId: scheduled.requestId })).toBe(0);
    await expire();
    await applyDueReductions(db);
    expect((await row(shop.slug)).plan).toBe("free");
  });

  it.each([["unlimited","free"],["unlimited","pro"],["pro","free"]] as const)(
    "F3-M01 · de %s a %s conserva señas solo si el destino las admite",async (origin,target)=>{
    const shop=await createEstablishmentWithOwner(db,{actor:owner,input:input()});
    const establishmentId=String(shop.establishmentId);
    const scope={establishmentId,professionalId:String(shop.professionalId)};
    const current=()=>row(shop.slug);
    const plan=async(from:string,to:string,periodEnd?:string)=>setPlan(db,admin,{
      establishmentId,from,to,periodEnd,version:(await current()).planVersion,
    });
    const moderateShop=async(from:string,to:string)=>moderate(db,admin,{
      establishmentId,from,to,version:(await current()).version,
    });
    await moderateShop("pending_review","approved");
    try {
      await plan("free",origin);
      const {id}=await mutateCatalog(db,owner,{...scope,op:"service",name:"Servicio con seña",
        duration:"30",buffer:"0",price:"10000",pricing:"fixed",active:"true",depositType:"fixed",deposit:"5000",consent:"yes"});
      const view=()=>loadWorkspace(db,owner,shop.establishmentPublicId);
      await plan(origin,target,(new Date().getUTCFullYear()+1)+"-05-01T12:00");
      expect((await view()).services[0]!.depositEnabled).toBe(true);
      await migrator`update public.establishment_subscriptions set current_period_start=now()-interval '30 days',
        current_period_end=now()-interval '1 minute' where establishment_id=${establishmentId}`;
      expect(await applyReduction(db,admin,{establishmentId,requestId:(await current()).requestId})).toBe(1);
      const reduced=await view();
      const disabled={depositEnabled:false,depositType:null,deposit:null};
      expect(reduced.canDeposit).toBe(target==="pro");
      if (target==="pro") {
        expect(reduced.services[0]).toMatchObject({depositEnabled:true,depositType:"fixed",deposit:"5000.00"});
        await expect(mutateCatalog(db,owner,{...scope,op:"assignment",serviceId:String(id),
          version:reduced.assignments[0]!.version,active:"true",price:"4000"})).rejects.toThrow();
        await mutateCatalog(db,owner,{...scope,op:"assignment",serviceId:String(id),
          version:reduced.assignments[0]!.version,active:"true",price:"6000"});
        expect((await view()).assignments[0]!.price).toBe("6000.00");
        return;
      }
      expect(reduced.services[0]).toMatchObject(disabled);
      await mutateCatalog(db,owner,{...scope,op:"assignment",serviceId:String(id),version:reduced.assignments[0]!.version,
        active:"true",price:"4000"});
      await plan(target,"unlimited");
      expect((await view()).services[0]).toMatchObject(disabled);
      expect((await view()).assignments[0]!.price).toBe("4000.00");
    } finally { await moderateShop("approved","suspended"); }
  });

  it("una reducción conserva el período, exige elección propia y se aplica una sola vez", async () => {
    const first = await createEstablishmentWithOwner(db, { actor: owner, input: input() });
    const second = await createEstablishmentWithOwner(db, { actor: other, input: input() });
    const establishmentId = String(first.establishmentId);
    const upgrade = { establishmentId, from: "free", to: "unlimited", version: (await row(first.slug)).planVersion };
    await expect(setPlan(db, owner, upgrade)).rejects.toThrow();
    await expect(runWithActorContext(db, { userId: admin.userId, aal: "aal1" }, tx => tx.execute(sql`
      select private.change_plan(${establishmentId}::bigint, 'free', 'unlimited', ${upgrade.version}, null)`))).rejects.toThrow();
    await setPlan(db, admin, upgrade);
    const extra = await createProfessionalForEstablishment(db, { actor: owner,
      establishmentId: first.establishmentId, input: { displayName: "Luz" } });
    const future = new Date().getUTCFullYear() + 1;
    await setPlan(db, admin, { establishmentId, from: "unlimited", to: "free",
      version: (await row(first.slug)).planVersion, periodEnd: `${future}-05-01T00:00` });
    const requestId = (await row(first.slug)).requestId;
    expect(await applyReduction(db, admin, { establishmentId, requestId })).toBe(0);
    expect((await row(first.slug)).plan).toBe("unlimited");
    const pick = { establishmentId, requestId, professionalId: String(extra.id) };
    await expect(chooseAgenda(db, other, pick)).rejects.toThrow();
    await expect(chooseAgenda(db, owner, { ...pick, professionalId: String(second.professionalId) })).rejects.toThrow();
    await migrator`update public.establishment_subscriptions set current_period_start=now()-interval '30 days',
      current_period_end=now()-interval '1 minute' where establishment_id=${establishmentId}`;
    expect(await applyReduction(db, admin, { establishmentId, requestId })).toBe(0);
    expect((await row(first.slug)).plan).toBe("unlimited");
    await chooseAgenda(db, owner, pick);
    const apply = () => applyReduction(db, admin, { establishmentId, requestId });
    const results = await Promise.all([apply(), apply()]);
    expect(results.sort()).toEqual([0, 1]);
    expect(await row(first.slug)).toMatchObject({ plan: "free", requestId: null });
    const retained = await migrator`select id::text, is_active from public.professionals
      where establishment_id=${establishmentId} order by id`;
    expect(retained).toEqual([{ id: String(first.professionalId), is_active: false }, { id: String(extra.id), is_active: true }]);
    expect(await migrator`select id from public.audit_logs where establishment_id=${establishmentId}
      and action='system.plan.reduced'`).toHaveLength(1);
    await expect(createProfessionalForEstablishment(db, { actor: owner, establishmentId: first.establishmentId,
      input: { displayName: "Sol" } })).rejects.toThrow();
  });

  it("limita las métricas al administrador con MFA y clasifica el local según su plan vigente",async()=>{
    const period=reportRange("7");
    await expect(businesses(db,owner,period)).rejects.toThrow();
    await expect(businesses(db,{...admin,aal:"aal1"},period)).rejects.toThrow();
    const before=await businesses(db,admin,period);
    const shop=await createEstablishmentWithOwner(db,{actor:owner,input:input()});
    const current=await row(shop.slug);
    await moderate(db,admin,{establishmentId:String(shop.establishmentId),version:current.version,from:current.status,to:"approved"});
    const statements:string[]=[];
    const measured=drizzle(app,{schema,logger:{logQuery(text){statements.push(text);}}});
    const after=await businesses(measured,admin,period);
    // Contexto local, resumen y desglose opcional. Se mide el SQL de la aplicación por separado del aislamiento.
    expect(statements[0]).toMatch(/set transaction isolation level repeatable read read only/i);
    expect(statements.slice(1)).toHaveLength(3);
    expect(after.registrations.reduce((n,r)=>n+r.count,0)).toBe(before.registrations.reduce((n,r)=>n+r.count,0)+1);
    expect(after.network.approved).toBe(before.network.approved+1);
    expect(after.network.free).toBe(before.network.free+1);
    expect(JSON.stringify(after)).not.toContain(shop.slug);
  });

  it("métricas · RLS, incremento concurrente, gastos idempotentes, cotización y anulación",async()=>{
    const period=reportRange("7");
    const before=await businesses(db,admin,period);
    expect(before.metrics).toBeTruthy();
    await expect(app`select * from private.site_entries`).rejects.toThrow();
    await expect(app`select * from private.operating_expenses`).rejects.toThrow();
    await expect(app`select private.platform_metrics(current_date,7,0)`).rejects.toThrow();
    await expect(runWithActorContext(db,owner,tx=>tx.execute(sql`select private.platform_metrics(current_date,7,0)`))).rejects.toThrow();
    await expect(app`select private.record_site_entry('arbitrary','directory')`).rejects.toThrow();
    const hit=()=>app`select private.record_site_entry('instagram','directory')`;
    await Promise.all([hit(),hit(),hit()]);
    const cost={id:randomUUID(),day:period.end,category:"hosting" as const,currency:"USD" as const,cents:250,rate:120050};
    await expect(saveCost(db,owner,cost)).rejects.toThrow();
    await expect(saveCost(db,{...admin,aal:"aal1"},cost)).rejects.toThrow();
    await saveCost(db,admin,cost);
    await expect(saveCost(db,admin,cost)).rejects.toThrow();
    const after=await businesses(db,admin,period);
    const visits=(m:typeof before)=>m.metrics!.traffic.filter(r=>r.channel==="instagram" && r.landing==="directory")
      .reduce((total,r)=>total+r.hits,0);
    expect(visits(after)-visits(before)).toBe(3);
    expect(after.metrics!.usd-before.metrics!.usd).toBe(250);
    if(before.metrics!.converted!==null)expect(after.metrics!.converted).toBe(before.metrics!.converted+300125);
    const second={...cost,id:randomUUID(),currency:"ARS" as const,rate:null};
    await saveCost(db,admin,second);
    expect((await businesses(db,admin,period)).metrics!.ars-before.metrics!.ars).toBe(250);
    await expect(voidCost(db,owner,cost.id)).rejects.toThrow();
    await voidCost(db,admin,cost.id);
    await voidCost(db,admin,second.id);
    await expect(voidCost(db,admin,cost.id)).rejects.toThrow();
    expect((await businesses(db,admin,period)).metrics!.expenseCount).toBe(before.metrics!.expenseCount);
  });

  async function laboratory(run:()=>Promise<void>){
    const url=new URL(parseMigrationEnv(process.env).DATABASE_MIGRATION_URL);
    if(!["localhost","127.0.0.1"].includes(url.hostname) || url.port!=="54322")throw new Error("Solo integración local");
    const [existing]=await migrator`select 1 from private.billing_sandbox`;
    if(existing)throw new Error("Usar una base de integración sin el laboratorio interactivo habilitado");
    const [gate]=await migrator`insert into private.billing_sandbox values(true) on conflict do nothing returning enabled`;
    if(!gate)throw new Error("El laboratorio ya está en uso");
    try { await run(); } finally {
      await migrator`delete from private.billing_sandbox where enabled=true`;
    }
  }

  it("suscripción local · consentimiento, aislamiento, pago concurrente y baja al cierre P2",()=>laboratory(async()=>{
      const shop=await createEstablishmentWithOwner(db,{actor:owner,input:input()});
      const before=await row(shop.slug);
      const id=String(shop.establishmentId);
      const price={plan:"pro" as const,revision:(await catalog(db)).find(p=>p.plan==="pro")?.revision??null,ars:18000};
      await expect(publish(db,owner,price)).rejects.toThrow();
      await expect(publish(db,{...admin,aal:"aal1"},price)).rejects.toThrow();
      await publish(db,admin,price);
      const published=(await catalog(db)).find(p=>p.plan==="pro")!;
      const choice={...published,shop:id,accept:"yes" as const};
      await expect(start(db,owner,choice)).rejects.toThrow();
      await moderate(db,admin,{establishmentId:id,version:before.version,from:before.status,to:"approved"});
      await expect(start(db,other,choice)).rejects.toThrow();
      await expect(start(db,owner,{...choice,ars:1})).rejects.toThrow();
      await expect(start(db,owner,{...choice,revision:randomUUID()})).rejects.toThrow();
      const ref=await start(db,owner,choice);
      await expect(start(db,owner,choice)).rejects.toThrow();
      expect(await current(db,other,id)).toBeNull();
      const agreement=randomUUID();
      await link(db,ref,agreement);
      expect((await row(shop.slug)).plan).toBe("free");
      await publish(db,admin,{...published,ars:20000});
      const nextId=()=>String(BigInt("0x"+randomUUID().replaceAll("-","").slice(0,15)));
      const debit=new Date(Date.now()-250).toISOString();
      const bill={reference:ref,agreement,invoice:nextId(),payment:nextId(),ars:18000,debit,approvedAt:debit,cancelledAt:null,state:"paid" as const};
      await expect(settle(db,{...bill,ars:20000})).rejects.toThrow();
      await expect(settle(db,{...bill,agreement:randomUUID()})).rejects.toThrow();
      const results=await Promise.all([settle(db,bill),settle(db,bill)]);
      expect(results.sort()).toEqual(["duplicate","paid"]);
      expect((await row(shop.slug)).plan).toBe("pro");
      // Avanzar el reloj del contrato sintético un mes, sin esperar ni alterar el reloj de PostgreSQL.
      await migrator`update private.billing_agreements set accepted_at=accepted_at-interval '1 month',
        paid_until=now() where ref=${ref}`;
      await migrator`update public.establishment_subscriptions set current_period_start=now()-interval '1 month',
        current_period_end=now() where establishment_id=${id}`;
      const renewal={...bill,invoice:nextId(),payment:nextId(),debit:new Date().toISOString(),approvedAt:new Date().toISOString()};
      expect(await settle(db,renewal)).toBe("paid");
      expect(await settle(db,bill)).toBe("duplicate");
      await link(db,ref,agreement,true);
      expect((await current(db,owner,id))?.state).toBe("cancelled");
      const paid=await row(shop.slug);
      expect(paid.plan).toBe("pro");
      await migrator`update public.establishment_subscriptions set current_period_start=now()-interval '1 month',
        current_period_end=now() where establishment_id=${id}`;
      await applyReduction(db,admin,{establishmentId:id,requestId:paid.requestId!});
      expect((await row(shop.slug)).plan).toBe("free");
  }));

  async function newContract(){
    const shop=await createEstablishmentWithOwner(db,{actor:owner,input:input()});
    const before=await row(shop.slug);
    const id=String(shop.establishmentId);
    await moderate(db,admin,{establishmentId:id,version:before.version,from:before.status,to:"approved"});
    const revision=(await catalog(db)).find(p=>p.plan==="pro")?.revision??null;
    await publish(db,admin,{plan:"pro",revision,ars:12500});
    const price=(await catalog(db)).find(p=>p.plan==="pro")!;
    const choice={...price,shop:id,accept:"yes" as const};
    const ref=await start(db,owner,choice);
    return {id,slug:shop.slug,ref,choice,agreement:randomUUID()};
  }

  it("retoma solo el alta propia con el precio aceptado y vincula una vez",()=>laboratory(async()=>{
    const {id,ref,choice,agreement,slug}=await newContract();
    await publish(db,admin,{plan:"pro",revision:choice.revision,ars:20000});
    await expect(resume(db,other,id,ref)).rejects.toThrow();
    await expect(resume(db,owner,id,randomUUID())).rejects.toThrow();
    await expect(resume(db,owner,id,ref)).resolves.toMatchObject({plan:"pro",ars:12500});
    await Promise.all([link(db,ref,agreement),link(db,ref,agreement)]);
    await expect(link(db,ref,randomUUID())).rejects.toThrow();
    expect((await current(db,owner,id))?.provider_id).toBe(agreement);
    expect((await row(slug)).plan).toBe("free");
    await link(db,ref,agreement,true);
    await expect(resume(db,owner,id,ref)).rejects.toThrow();
  }));

  const nextId=()=>String(BigInt("0x"+randomUUID().replaceAll("-","").slice(0,15)));
  it.each(["primera","renovación"])("conserva la cuota anterior a la baja aunque el aviso llegue tarde · %s",kind=>laboratory(async()=>{
    const {id,ref,agreement,slug}=await newContract();
    await link(db,ref,agreement);
    const debit=new Date(Date.now()-100).toISOString();
    const bill={reference:ref,agreement,ars:12500,debit,approvedAt:debit,cancelledAt:null,
      invoice:nextId(),payment:nextId(),state:"paid" as const};
    if(kind==="renovación"){
      expect(await settle(db,bill)).toBe("paid");
      await migrator`update private.billing_agreements set accepted_at=accepted_at-interval '1 month',
        paid_until=now() where ref=${ref}`;
      await migrator`update private.billing_invoices set debit=debit-interval '1 month' where ref=${ref}`;
      await migrator`update public.establishment_subscriptions set current_period_start=now()-interval '1 month',
        current_period_end=now() where establishment_id=${id}`;
    }
    const late={...bill,invoice:nextId(),payment:nextId(),cancelledAt:new Date().toISOString()};
    await link(db,ref,agreement,true);
    expect((await Promise.all([settle(db,late),settle(db,late)])).sort()).toEqual(["duplicate","paid"]);
    expect((await row(slug)).plan).toBe("pro");
    const paid=await current(db,owner,id);
    expect(paid).toMatchObject({state:"cancelled",paid_until:expect.anything()});
    const after={...late,invoice:nextId(),payment:nextId(),approvedAt:late.cancelledAt};
    expect(await settle(db,after)).toBe("review");
    expect(await settle(db,after)).toBe("review");
    expect(await current(db,owner,id)).toEqual(paid);
    const [counts]=await migrator`select count(*) filter(where action='billing.paid')::int paid,
      count(*) filter(where action='billing.review')::int review from public.audit_logs where establishment_id=${id}`;
    expect(counts).toMatchObject({paid:kind==="primera"?1:2,review:1});
  }));

  it("serializa la baja y la liquidación simultáneas sin reanudar débitos",()=>laboratory(async()=>{
    const {id,ref,agreement,slug}=await newContract();
    await link(db,ref,agreement);
    const debit=new Date(Date.now()-100).toISOString();
    const bill={reference:ref,agreement,ars:12500,debit,approvedAt:debit,cancelledAt:new Date().toISOString(),
      invoice:nextId(),payment:nextId(),state:"paid" as const};
    const [result]=await Promise.all([settle(db,bill),link(db,ref,agreement,true)]);
    expect(result).toBe("paid");
    expect(await settle(db,bill)).toBe("duplicate");
    expect((await row(slug)).plan).toBe("pro");
    expect((await current(db,owner,id))?.state).toBe("cancelled");
    const [events]=await migrator`select count(*)::int n from public.audit_logs
      where establishment_id=${id} and action='billing.cancelled'`;
    expect(events?.n).toBe(1);
  }));

  it("un aviso del contrato anterior no reemplaza otro contrato del local",()=>laboratory(async()=>{
    const {id,ref,agreement,choice,slug}=await newContract();
    await link(db,ref,agreement);
    const debit=new Date(Date.now()-100).toISOString();
    const cancelledAt=new Date().toISOString();
    await link(db,ref,agreement,true);
    const replacement=await start(db,owner,choice);
    expect(await settle(db,{reference:ref,agreement,ars:12500,debit,approvedAt:debit,cancelledAt,
      invoice:nextId(),payment:nextId(),state:"paid"})).toBe("review");
    expect((await current(db,owner,id))?.ref).toBe(replacement);
    expect((await row(slug)).plan).toBe("free");
    const newId=randomUUID();
    await link(db,replacement,newId);
    await link(db,replacement,newId,true);
  }));
});
