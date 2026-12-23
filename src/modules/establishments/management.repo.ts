import "server-only";
import { and, asc, count, desc, eq, getTableColumns, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { RuntimeDb } from "@/db";
import { runWithActorContext, runWithPlanReductionContext } from "@/db/context";
import {
  categories, establishments as shops, establishmentSubscriptions as subscriptions,
  plans, type ModerationStatus,
} from "@/db/schema";
import { recordAuditLogInTransaction } from "@/modules/identity/audit.repo";
import { assertAuthorized, type AccountIdentity, type AuthorizationAction } from "@/modules/identity/rbac";
import { categorySchema, moderationSchema, planSchema, requestSchema, selectionSchema } from "./management";
import { requireEstablishmentOwner } from "./tenant-context";

function authorize(account: AccountIdentity, action: AuthorizationAction) {
  assertAuthorized({ account, membership: null, clientIdentity: null }, action);
  return { userId: account.userId, aal: account.aal };
}

export class StaleFormError extends Error {}

export const PAGE_SIZE = 15;

export async function adminOverview(db: RuntimeDb, account: AccountIdentity,
  filter: { q?: string; status?: ModerationStatus; page?: number }) {
  const actor = authorize(account, "admin.panel.access");
  const future = alias(plans, "future");
  const query = filter.q?.trim().slice(0, 100);
  const page = Math.max(1, Math.min(100000, filter.page ?? 1));
  return runWithActorContext(db, actor, async tx => {
    const totals = await tx.select({ status: shops.moderationStatus, count: count() })
      .from(shops).groupBy(shops.moderationStatus);
    const rows = await tx.select({
      id: shops.id, name: shops.name, slug: shops.slug, status: shops.moderationStatus,
      city: shops.city, neighborhood: shops.neighborhood, address: shops.addressLine,
      description: shops.description, whatsapp: shops.whatsappContact, created: shops.createdAt,
      category: categories.name, active: categories.active,
      version: sql<string>`"establishments".xmin::text`,
      plan: plans.code, planVersion: sql<string>`"establishment_subscriptions".xmin::text`,
      periodEnd: subscriptions.currentPeriodEnd, expired: sql<boolean>`coalesce(${subscriptions.currentPeriodEnd} <= now(), false)`, nextPlan: future.code,
      requestId: subscriptions.pendingRequestId,
      retained: sql<boolean>`exists(select 1 from public.professionals pr
        where pr.establishment_id = ${shops.id} and pr.id = ${subscriptions.pendingProfessionalId} and pr.is_active)`,
      subscriptionStatus: subscriptions.status,
      activeCount: sql<number>`(select count(*)::int from public.professionals p
        where p.establishment_id = ${shops.id} and p.is_active)`,
    }).from(shops)
      .innerJoin(categories, eq(shops.categoryId, categories.id))
      .innerJoin(subscriptions, eq(subscriptions.establishmentId, shops.id))
      .innerJoin(plans, eq(plans.id, subscriptions.planId))
      .leftJoin(future, eq(future.id, subscriptions.pendingPlanId))
      .where(and(filter.status ? eq(shops.moderationStatus, filter.status) : undefined,
        query ? or(sql`strpos(lower(${shops.name}), lower(${query})) > 0`,
          sql`strpos(${shops.slug}, lower(${query})) > 0`) : undefined))
      .orderBy(desc(shops.createdAt), desc(shops.id))
      .limit(PAGE_SIZE + 1).offset((page - 1) * PAGE_SIZE);
    return { totals, rows: rows.slice(0, PAGE_SIZE), hasNext: rows.length > PAGE_SIZE };
  });
}

export async function moderate(db: RuntimeDb, account: AccountIdentity, input: unknown) {
  const actor = authorize(account, "admin.establishments.moderate");
  const { establishmentId, version, from, to } = moderationSchema.parse(input);
  await runWithActorContext(db, actor, async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('tb:est:' || ${String(establishmentId)}::text, 0))`);
    const [row] = await tx.update(shops).set({
      moderationStatus: to, updatedAt: sql`now()`,
      ...(to === "approved" ? { approvedAt: sql`now()`, approvedBy: actor.userId } : {}),
    }).where(and(eq(shops.id, establishmentId), eq(shops.moderationStatus, from),
      sql`xmin::text = ${version}`)).returning({ id: shops.id });
    if (!row) throw new StaleFormError();
    await recordAuditLogInTransaction(tx, {
      action: "admin.establishment.moderated", targetType: "establishment",
      targetId: String(row.id), establishmentId, metadata: { from, to },
    });
  });
}

export async function adminCategories(db: RuntimeDb, account: AccountIdentity) {
  const actor = authorize(account, "admin.categories.manage");
  return runWithActorContext(db, actor, tx => tx.select({
    ...getTableColumns(categories), version: sql<string>`xmin::text`,
  }).from(categories).orderBy(asc(categories.sortOrder), asc(categories.name)));
}

export async function manageCategory(db: RuntimeDb, account: AccountIdentity, input: unknown) {
  const actor = authorize(account, "admin.categories.manage");
  const { categoryId, version, ...values } = categorySchema.parse(input);
  return runWithActorContext(db, actor, async tx => {
    const [row] = categoryId
      ? await tx.update(categories).set({ ...values, updatedAt: sql`now()` })
        .where(and(eq(categories.id, categoryId), sql`xmin::text = ${version}`)).returning()
      : await tx.insert(categories).values(values).returning();
    if (!row) throw new StaleFormError();
    await recordAuditLogInTransaction(tx, {
      action: categoryId ? "admin.category.updated" : "admin.category.created",
      targetType: "category", targetId: String(row.id),
      metadata: { active: row.active, sortOrder: row.sortOrder, slug: row.slug },
    });
    return row.id;
  });
}

export async function setPlan(db: RuntimeDb, account: AccountIdentity, input: unknown) {
  const actor = authorize(account, "admin.plans.assign");
  const data = planSchema.parse(input);
  return runWithActorContext(db, actor, async tx => {
    const [row] = await tx.execute(sql`select private.change_plan(
      ${String(data.establishmentId)}::bigint, ${data.from}, ${data.to}, ${data.version},
      ${data.periodEnd?.toISOString() ?? null}::timestamptz) as result`);
    if (!row) throw new StaleFormError();
    return row.result;
  });
}

export async function chooseAgenda(db: RuntimeDb, account: AccountIdentity, input: unknown) {
  const { establishmentId, requestId, professionalId } = selectionSchema.parse(input);
  const { actor } = await requireEstablishmentOwner(db, account, establishmentId);
  assertAuthorized(actor, "establishment.professionals.manage", { establishmentId });
  await runWithActorContext(db, { userId: account.userId, aal: account.aal }, async tx => {
    await tx.execute(sql`select private.choose_retained_agenda(
      ${String(establishmentId)}::bigint, ${requestId}::uuid, ${String(professionalId)}::bigint)`);
  });
}

export async function applyDueReductions(db: RuntimeDb) {
  const [row] = await runWithPlanReductionContext(db, tx =>
    tx.execute(sql`select private.apply_due_plan_reductions() as applied`));
  if (!row) throw new Error("No se recibió el resultado de la reducción.");
  return Number(row.applied);
}

export async function applyReduction(db: RuntimeDb, account: AccountIdentity, input: unknown) {
  const actor = authorize(account, "admin.plans.assign");
  const { establishmentId, requestId } = requestSchema.parse(input);
  return runWithActorContext(db, actor, async tx => {
    const [row] = await tx.execute(sql`select private.apply_due_plan_reductions(
      ${String(establishmentId)}::bigint, ${requestId}::uuid) as applied`);
    if (!row) throw new StaleFormError();
    return Number(row.applied);
  });
}
