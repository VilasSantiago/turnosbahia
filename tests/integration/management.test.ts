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
});
