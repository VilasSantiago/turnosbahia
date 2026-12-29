import "server-only";
import { and, asc, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { RuntimeDb } from "@/db";
import { runWithActorContext } from "@/db/context";
import {
  addons, assignments, blocks, establishmentMembers as members, establishments as shops,
  establishmentSubscriptions as subs, exceptions, exceptionRanges, plans, professionals,
  services, weeklyHours,
} from "@/db/schema";
import { resolveLocal } from "@/modules/availability/engine";
import { buildTenantAuthorizationActor, TenantAccessError } from "@/modules/establishments/tenant-context";
import { assertAuthorized, type AccountIdentity } from "@/modules/identity/rbac";
import { recordAuditLogInTransaction } from "@/modules/identity/audit.repo";
import { commandSchema, parseCatalogForm, type Command } from "./commands";

type Tx = Parameters<Parameters<RuntimeDb["transaction"]>[0]>[0];
const version = sql<string>`xmin::text`;
const sameVersion = (value?:string) => sql`xmin::text = ${value ?? ""}`;

export class CatalogError extends Error {}

async function context(tx:Tx, account:AccountIdentity, target:bigint|string) {
  const [entry] = await tx.select({
    now:sql<number>`floor(extract(epoch from transaction_timestamp())*1000)::double precision`,
    shop:shops, version:sql<string>`"establishments".xmin::text`, plan:plans.code,
    subscription:subs.status, cap:plans.monthlyBookingLimit, deposits:plans.depositsEnabled,
    role:members.role, professionalId:members.professionalId,
  }).from(shops)
    .innerJoin(members,eq(members.establishmentId,shops.id))
    .innerJoin(subs,eq(subs.establishmentId,shops.id))
    .innerJoin(plans,eq(plans.id,subs.planId))
    .where(and(typeof target==="bigint" ? eq(shops.id,target) : eq(shops.publicId,target),
      eq(members.userId,account.userId),eq(members.isActive,true)));
  if (!entry) throw new TenantAccessError();
  const establishmentId = entry.shop.id;
  const actor = buildTenantAuthorizationActor(account, {
    establishmentId,role:entry.role,professionalId:entry.professionalId,isActive:true,
  });
  return { ...entry, actor, establishmentId, canDeposit: entry.subscription==="active" &&
    entry.shop.moderationStatus==="approved" && entry.deposits };
}

function workspaceTab(requested:string, owner:boolean) {
  if (requested==="calendario" || requested==="disponibilidad" || requested==="horarios") return requested;
  if (owner && requested==="clientes") return requested;
  return owner ? "servicios" : "horarios";
}

// Sin pestaña se conserva la lectura completa para los consumidores del dominio.
export async function loadWorkspace(db: RuntimeDb, account: AccountIdentity, publicId:string, agenda?:string, requested?:string) {
  if (account.platformRole !== "user" || !z.uuid().safeParse(publicId).success) throw new TenantAccessError();
  return runWithActorContext(db,account,async tx=>{
    const {shop, now, version:shopVersion, role, actor, establishmentId, canDeposit, plan, cap, subscription} = await context(tx,account,publicId);
    const owner=role==="owner";
    const tab=workspaceTab(requested??"",owner);
    const needsCatalog=requested===undefined || tab==="servicios" || tab==="disponibilidad";
    const needsHours=requested===undefined || tab==="horarios" || tab==="disponibilidad";
    const needsBusy=requested===undefined || tab==="disponibilidad";
    const people = await tx.select().from(professionals)
      .where(and(eq(professionals.establishmentId,establishmentId),
        tab==="calendario" && owner ? undefined : eq(professionals.isActive,true)))
      .orderBy(asc(sql`not ${professionals.isActive}`),asc(professionals.sortOrder),asc(professionals.id));
    const selected = agenda ? people.find(p=>p.publicId===agenda) : people[0];
    if (!selected) throw new TenantAccessError();
    const professionalId = selected.id;
    assertAuthorized(actor,"agenda.manage_own",{establishmentId,professionalId});
    const onAgenda = (table:typeof weeklyHours | typeof exceptions | typeof blocks | typeof assignments) =>
      and(eq(table.establishmentId,establishmentId),eq(table.professionalId,professionalId));
    const catalog = needsCatalog ? await tx.select({...getTableColumns(services),version}).from(services)
      .where(eq(services.establishmentId,establishmentId)).orderBy(asc(services.name)) : [];
    const extras = needsCatalog ? await tx.select({...getTableColumns(addons),version}).from(addons)
      .where(eq(addons.establishmentId,establishmentId)).orderBy(asc(addons.name)) : [];
    const links = needsCatalog ? await tx.select({...getTableColumns(assignments),version}).from(assignments).where(onAgenda(assignments)) : [];
    const weekly = needsHours ? await tx.select({...getTableColumns(weeklyHours),version}).from(weeklyHours)
      .where(and(onAgenda(weeklyHours),eq(weeklyHours.active,true))).orderBy(weeklyHours.day,weeklyHours.start) : [];
    const special = needsHours ? await tx.select({...getTableColumns(exceptions),version}).from(exceptions)
      .where(onAgenda(exceptions)).orderBy(exceptions.date) : [];
    const spans = special.length ? await tx.select().from(exceptionRanges)
      .where(inArray(exceptionRanges.exceptionId,special.map(s=>s.id))).orderBy(exceptionRanges.start) : [];
    const rangesByDate = new Map<bigint,typeof spans>();
    for (const span of spans) {
      const list = rangesByDate.get(span.exceptionId);
      if (list) list.push(span);
      else rangesByDate.set(span.exceptionId,[span]);
    }
    const unavailable = needsHours ? await tx.select().from(blocks).where(onAgenda(blocks)).orderBy(blocks.startsAt) : [];
    const busy = needsBusy ? await tx.execute<{start:number;end:number}>(sql`
      select (extract(epoch from starts_at)*1000)::float8 as start, (extract(epoch from ends_at)*1000)::float8 as "end"
      from public.bookings where establishment_id=${String(establishmentId)}::bigint and professional_id=${String(professionalId)}::bigint
        and ends_at>now() and (status='confirmed' or (status='pending_payment' and hold_expires_at>now()))`) : [];
    // La barra lateral solo necesita indicadores. No cargar todas las filas de otras pestañas.
    const shopId=String(establishmentId), personId=String(professionalId);
    const [summary] = owner ? await tx.execute<{used:number;hasOffer:boolean;hasHours:boolean}>(sql`
      select (select count(*)::int from public.bookings b
        where b.establishment_id=${shopId} and b.counts_toward_quota
          and b.quota_month=date_trunc('month',now() at time zone ${shop.timezone})::date
          and (b.status<>'pending_payment' or b.hold_expires_at>now())) used,
        exists (select from public.professional_services ps join public.services s
          on s.establishment_id=ps.establishment_id and s.id=ps.service_id
          where ps.establishment_id=${shopId} and ps.professional_id=${personId}
            and ps.is_active and s.is_active) as "hasOffer",
        (exists (select from public.working_hours w where w.establishment_id=${shopId}
          and w.professional_id=${personId} and w.is_active)
         or exists (select from public.schedule_exceptions x where x.establishment_id=${shopId}
          and x.professional_id=${personId} and not x.is_closed
          and x.exception_date >= (now() at time zone ${shop.timezone})::date)) as "hasHours"`) : [];
    const quota=summary && subscription==="active" ? {used:summary.used,cap} : null;
    return {tab,hasOffer:summary?.hasOffer??false,hasHours:summary?.hasHours??false,
      busy:Array.from(busy),quota,shop,now,shopVersion,owner,canDeposit,plan,people,selected,
      services:catalog,addons:extras,assignments:links,weekly,blocks:unavailable,
      exceptions:special.map(s=>({...s,ranges:rangesByDate.get(s.id) ?? []})) };
  }, true);
}
export type Workspace = Awaited<ReturnType<typeof loadWorkspace>>;

function changed<T>(row:T | undefined) {
  if (!row) throw new CatalogError("La ficha cambió o dejó de estar disponible. Actualizá la página.");
  return row;
}

async function requireService(tx:Tx, establishmentId:bigint, id:bigint) {
  const [service] = await tx.select().from(services)
    .where(and(eq(services.establishmentId,establishmentId),eq(services.id,id)));
  if (!service) throw new TenantAccessError();
  return service;
}

async function save(tx:Tx, cmd:Command, shop:Awaited<ReturnType<typeof context>>) {
  const { establishmentId, professionalId } = cmd;
  const scope = { establishmentId, professionalId };
  const onAgenda = (table: typeof weeklyHours | typeof exceptions | typeof blocks | typeof assignments) =>
    and(eq(table.establishmentId,establishmentId),eq(table.professionalId,professionalId));
  switch (cmd.op) {
    case "service": {
      const depositEnabled = cmd.depositType !== "none";
      if (depositEnabled && !shop.canDeposit) throw new CatalogError("La seña requiere un local aprobado con plan Pro o Ilimitado activo.");
      const values = { name:cmd.name,description:cmd.description || null,price:cmd.price,pricing:cmd.pricing,
        duration:cmd.duration,buffer:cmd.buffer,active:cmd.active,depositEnabled,
        depositType:cmd.depositType==="none" ? null : cmd.depositType, deposit:depositEnabled ? cmd.deposit! : null };
      const [service] = cmd.id ? await tx.update(services).set(values).where(and(
        eq(services.establishmentId,establishmentId),eq(services.id,cmd.id),sameVersion(cmd.version))).returning()
        : await tx.insert(services).values({...values,establishmentId}).returning();
      const serviceId = changed(service).id;
      if (!cmd.id) await tx.insert(assignments).values({...scope,serviceId});
      return serviceId;
    }
    case "addon": {
      if (cmd.serviceId) await requireService(tx,establishmentId,cmd.serviceId);
      const values = { name:cmd.name,price:cmd.price,duration:cmd.duration,active:cmd.active,serviceId:cmd.serviceId };
      const [row] = cmd.id ? await tx.update(addons).set(values).where(and(
        eq(addons.establishmentId,establishmentId),eq(addons.id,cmd.id),sameVersion(cmd.version))).returning()
        : await tx.insert(addons).values({...values,establishmentId}).returning();
      return changed(row).id;
    }
    case "assignment": {
      await requireService(tx,establishmentId,cmd.serviceId);
      const values = { duration:cmd.duration, price:cmd.price,active:cmd.active };
      const [row] = cmd.version ? await tx.update(assignments).set(values)
        .where(and(onAgenda(assignments),eq(assignments.serviceId,cmd.serviceId),sameVersion(cmd.version))).returning()
        : await tx.insert(assignments).values({...scope,...values,serviceId:cmd.serviceId}).returning();
      return changed(row).serviceId;
    }
    case "settings": {
      const [row] = await tx.update(shops).set({ minBookingNoticeMinutes:cmd.notice,
        maxBookingAdvanceDays:cmd.advance,slotIntervalMinutes:cmd.interval,updatedAt:sql`now()` })
        .where(and(eq(shops.id,establishmentId),sameVersion(cmd.version))).returning({id:shops.id});
      return changed(row).id;
    }
    case "professional": {
      const [row] = await tx.insert(professionals).values({establishmentId,displayName:cmd.name}).returning();
      return changed(row).id;
    }
    case "shift": {
      const values = { day:cmd.day, start:cmd.start, end:cmd.end };
      const [row] = cmd.id ? await tx.update(weeklyHours).set(values).where(and(onAgenda(weeklyHours),
        eq(weeklyHours.id,cmd.id),eq(weeklyHours.active,true),sameVersion(cmd.version))).returning()
        : await tx.insert(weeklyHours).values({...scope,...values}).returning();
      return changed(row).id;
    }
    case "removeShift": {
      const [row] = await tx.update(weeklyHours).set({ active:false }).where(and(onAgenda(weeklyHours),
        eq(weeklyHours.id,cmd.id),sameVersion(cmd.version))).returning();
      return changed(row).id;
    }
    case "exception": {
      const values = { isClosed:!cmd.ranges.length,reason:cmd.reason || null };
      const [row] = cmd.id ? await tx.update(exceptions).set(values).where(and(onAgenda(exceptions),
        eq(exceptions.id,cmd.id),eq(exceptions.date,cmd.date),sameVersion(cmd.version))).returning()
        : await tx.insert(exceptions).values({...scope,...values,date:cmd.date}).returning();
      const exceptionId = changed(row).id;
      if (cmd.id) await tx.delete(exceptionRanges).where(eq(exceptionRanges.exceptionId,exceptionId));
      if (cmd.ranges.length) await tx.insert(exceptionRanges).values(cmd.ranges.map(r=>({...r,exceptionId})));
      return exceptionId;
    }
    case "removeException": {
      const [row] = await tx.delete(exceptions).where(and(onAgenda(exceptions),eq(exceptions.id,cmd.id),
        sameVersion(cmd.version))).returning();
      return changed(row).id;
    }
    case "block": {
      const local = (value:string) => new Date(resolveLocal(value.slice(0,10),value.slice(11),shop.shop.timezone));
      const [row] = await tx.insert(blocks).values({...scope, startsAt:local(cmd.start),
        endsAt:local(cmd.end),reason:cmd.reason || null}).returning();
      return changed(row).id;
    }
    case "removeBlock": {
      const [row] = await tx.delete(blocks).where(and(onAgenda(blocks),eq(blocks.id,cmd.id))).returning();
      return changed(row).id;
    }
  }
}

export async function mutateCatalog(db:RuntimeDb, account:AccountIdentity, input:unknown) {
  if (account.platformRole !== "user") throw new TenantAccessError();
  const cmd = input instanceof FormData ? parseCatalogForm(input) : commandSchema.parse(input);
  const { establishmentId, professionalId } = cmd;
  const global = ["settings","professional","service","addon"].includes(cmd.op);
  const ownAgenda = ["shift","removeShift","exception","removeException","block","removeBlock"].includes(cmd.op);
  for (let attempt=0; ; attempt++) {
    try {
      return await runWithActorContext(db,account,async tx=>{
        // Validar el alcance antes de tomar locks elegidos por el solicitante y revalidar tras esperar.
        const initial = await context(tx,account,establishmentId);
        assertAuthorized(initial.actor,ownAgenda ? "agenda.manage_own" : "establishment.catalog.manage",
          {establishmentId,professionalId});
        const [belongs] = await tx.select({id:professionals.id}).from(professionals)
          .where(and(eq(professionals.id,professionalId),eq(professionals.establishmentId,establishmentId)));
        if (!belongs) throw new TenantAccessError();
        const key = `tb:est:${establishmentId}`;
        await tx.execute(global ? sql`select pg_advisory_xact_lock(hashtextextended(${key},0))` :
          sql`select pg_advisory_xact_lock_shared(hashtextextended(${key},0))`);
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`tb:agenda:${professionalId}`},0))`);
        const shop = await context(tx, account, establishmentId);
        assertAuthorized(shop.actor,ownAgenda ? "agenda.manage_own" : "establishment.catalog.manage",
          {establishmentId,professionalId});
        const [professional] = await tx.select().from(professionals).where(and(
          eq(professionals.establishmentId,establishmentId),eq(professionals.id,professionalId),eq(professionals.isActive,true)));
        if (!professional) throw new TenantAccessError();
        const id = await save(tx,cmd,shop);
        if (ownAgenda && cmd.op!=="removeBlock") {
          await tx.execute(sql`select private.ensure_existing_slots(${String(professionalId)}::bigint)`);
        }
        await recordAuditLogInTransaction(tx,{action:`catalog.${cmd.op}`,establishmentId,targetType:cmd.op,
          targetId:String(id),metadata:{professionalId:String(professionalId),
            ...(cmd.op==="service" && cmd.depositType!=="none" ? { depositConfigurationConfirmed:true,stage:"activation",depositPolicyVersion:"p3-local-v1" } : {})}});
        return { publicId:shop.shop.publicId, id };
      });
    } catch (error) {
      const pg = error as { code?:string; cause?:{code?:string} };
      if (attempt >= 2 || !["40001","40P01"].includes(pg.cause?.code ?? pg.code ?? "")) throw error;
    }
  }
}
