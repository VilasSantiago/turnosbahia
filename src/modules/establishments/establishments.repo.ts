import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { runWithActorContext, type TransactionActorAal } from "@/db/context";
import {
  establishmentMembers,
  establishments,
  establishmentSubscriptions,
  professionals,
  type EstablishmentMemberRole,
  type EstablishmentMemberRow,
  type EstablishmentRow,
  type ModerationStatus,
  type ProfessionalRow,
} from "@/db/schema/establishments";
import { plans, type PlanCode } from "@/db/schema/plans";
import { categories } from "@/db/schema/categories";
import { enqueueNotificationInTransaction, type NotificationEncryptionConfig } from "@/modules/notifications/outbox.repo";
import {
  assignStaffMemberSchema,
  createEstablishmentSchema,
  createProfessionalSchema,
  updateEstablishmentProfileSchema,
  updateProfessionalSchema,
  type AssignStaffMemberInput,
  type CreateEstablishmentInput,
  type CreateProfessionalInput,
  type UpdateEstablishmentProfileInput,
  type UpdateProfessionalInput,
} from "@/modules/establishments/schemas";
import {
  requireEstablishmentMember,
  requireEstablishmentOwner,
  TenantAccessError,
} from "@/modules/establishments/tenant-context";
import { recordAuditLogInTransaction } from "@/modules/identity/audit.repo";
import {
  assertAuthorized,
  evaluateAuthorization,
  type AccountIdentity,
} from "@/modules/identity/rbac";

export interface CreatedEstablishmentSummary {
  readonly establishmentId: bigint;
  readonly establishmentPublicId: string;
  readonly slug: string;
  readonly professionalId: bigint;
  readonly professionalPublicId: string;
  readonly membershipId: bigint;
  readonly subscriptionId: bigint;
  readonly notificationId?: bigint;
}

export interface MyEstablishmentSummary {
  readonly establishmentId: bigint;
  readonly publicId: string;
  readonly slug: string;
  readonly name: string;
  readonly moderationStatus: ModerationStatus;
  readonly role: EstablishmentMemberRole;
  readonly professionalId: bigint | null;
  readonly planCode: PlanCode;
  readonly requestId: string | null;
  readonly futurePlan: PlanCode | null;
  readonly periodEnd: Date | null;
  readonly retainedId: bigint | null;
}

/**
 * Alta atómica de un establecimiento en estado `pending_review` con suscripción inicial `free`,
 * primer profesional activo, membresía `owner` y registro append-only `establishment.created`.
 */
export async function createEstablishmentWithOwner<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  params: {
    actor: AccountIdentity;
    input: CreateEstablishmentInput;
    notice?: {
      recipientEmail: string;
      ownerDisplayName: string;
      encryption: NotificationEncryptionConfig;
    };
  },
): Promise<CreatedEstablishmentSummary> {
  if (params.actor.platformRole !== "user") {
    throw new TenantAccessError(
      "Las cuentas administrativas no pueden dar de alta establecimientos comerciales.",
    );
  }

  const parsed = createEstablishmentSchema.parse(params.input);

  return runWithActorContext(
    db,
    { userId: params.actor.userId, aal: params.actor.aal },
    async (tx) => {
      const rows = (await tx.execute(sql`
        SELECT
          establishment_id,
          establishment_public_id,
          establishment_slug,
          professional_id,
          professional_public_id,
          membership_id,
          subscription_id
        FROM private.create_establishment_with_owner(
          ${parsed.name}::text,
          ${parsed.slug}::text,
          ${parsed.categoryId.toString()}::bigint,
          ${parsed.initialProfessionalName}::text,
          ${parsed.description ?? null}::text,
          ${parsed.whatsappContact ?? null}::text,
          ${parsed.countryCode}::text,
          ${parsed.province}::text,
          ${parsed.city}::text,
          ${parsed.neighborhood ?? null}::text,
          ${parsed.addressLine ?? null}::text,
          ${parsed.timezone}::text
        )
      `)) as unknown as Array<Record<string, unknown>>;

      const row = rows[0];
      if (!row) {
        throw new Error(
          "Respuesta vacía de private.create_establishment_with_owner.",
        );
      }

      const establishmentId = BigInt(String(row.establishment_id));
      let notificationId: bigint | undefined;
      if (params.notice) {
        const [category] = await tx.select({ name: categories.name }).from(categories)
          .where(eq(categories.id, parsed.categoryId));
        if (!category) throw new TenantAccessError();
        const queued = await enqueueNotificationInTransaction(tx, {
          establishmentId,
          idempotencyKey: `admin.pending:${row.establishment_public_id}`,
          recipientEmail: params.notice.recipientEmail,
          encryption: params.notice.encryption,
          payload: {
            type: "admin_establishment_pending",
            establishmentName: parsed.name, establishmentSlug: parsed.slug,
            categoryName: category.name, city: parsed.city,
            ownerDisplayName: params.notice.ownerDisplayName,
          },
        });
        if (!queued.enqueued) throw new Error("No se registró el aviso de alta.");
        notificationId = queued.id;
      }
      return {
        establishmentId,
        ...(notificationId ? { notificationId } : {}),
        establishmentPublicId: String(row.establishment_public_id),
        slug: String(row.establishment_slug),
        professionalId: BigInt(String(row.professional_id)),
        professionalPublicId: String(row.professional_public_id),
        membershipId: BigInt(String(row.membership_id)),
        subscriptionId: BigInt(String(row.subscription_id)),
      };
    },
  );
}

/**
 * Lista los establecimientos donde el actor posee membresía activa (aislado por RLS).
 */
export async function listMyEstablishments<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  params: {
    userId: string;
    aal?: TransactionActorAal;
  },
): Promise<MyEstablishmentSummary[]> {
  return runWithActorContext(
    db,
    { userId: params.userId, aal: params.aal ?? "aal1" },
    async (tx) => {
      const rows = await tx
        .select({
          establishmentId: establishments.id,
          publicId: establishments.publicId,
          slug: establishments.slug,
          name: establishments.name,
          moderationStatus: establishments.moderationStatus,
          role: establishmentMembers.role,
          professionalId: establishmentMembers.professionalId,
          planCode: plans.code,
          requestId: establishmentSubscriptions.pendingRequestId,
          futurePlan: sql<PlanCode | null>`(select code from public.plans where id = ${establishmentSubscriptions.pendingPlanId})`,
          periodEnd: establishmentSubscriptions.currentPeriodEnd,
          retainedId: establishmentSubscriptions.pendingProfessionalId,
        })
        .from(establishmentMembers)
        .innerJoin(
          establishments,
          eq(establishments.id, establishmentMembers.establishmentId),
        )
        .innerJoin(
          establishmentSubscriptions,
          eq(establishmentSubscriptions.establishmentId, establishments.id),
        )
        .innerJoin(plans, eq(plans.id, establishmentSubscriptions.planId))
        .where(
          and(
            eq(establishmentMembers.userId, params.userId),
            eq(establishmentMembers.isActive, true),
          ),
        )
        .orderBy(asc(establishments.createdAt));

      return rows;
    },
  );
}

/**
 * Lee un establecimiento por ID únicamente si es visible bajo `FORCE RLS` para el actor.
 * Devuelve `null` si pertenece a otro tenant (indistinguible de inexistente).
 */
export async function getEstablishmentByIdForActor<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  params: {
    userId: string;
    establishmentId: bigint;
    aal?: TransactionActorAal;
  },
): Promise<EstablishmentRow | null> {
  if (params.establishmentId <= 0n) {
    return null;
  }

  return runWithActorContext(
    db,
    { userId: params.userId, aal: params.aal ?? "aal1" },
    async (tx) => {
      const [row] = await tx
        .select()
        .from(establishments)
        .where(eq(establishments.id, params.establishmentId))
        .limit(1);

      return row ?? null;
    },
  );
}

/**
 * Actualiza los campos editables del perfil comercial (exclusivo de `owner` activo).
 * No expone ni modifica `moderation_status`, `approved_at`, `approved_by` ni suscripción.
 */
export async function updateEstablishmentProfile<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  params: {
    actor: AccountIdentity;
    establishmentId: bigint;
    input: UpdateEstablishmentProfileInput;
  },
): Promise<EstablishmentRow> {
  const { actor } = await requireEstablishmentOwner(
    db,
    params.actor,
    params.establishmentId,
  );
  assertAuthorized(actor, "establishment.catalog.manage", {
    establishmentId: params.establishmentId,
  });

  const parsed = updateEstablishmentProfileSchema.parse(params.input);

  return runWithActorContext(
    db,
    { userId: params.actor.userId, aal: params.actor.aal },
    async (tx) => {
      const patch: Partial<typeof establishments.$inferInsert> = {
        updatedAt: new Date(),
      };
      if (parsed.name !== undefined) patch.name = parsed.name;
      if (parsed.categoryId !== undefined) patch.categoryId = parsed.categoryId;
      if (parsed.description !== undefined) patch.description = parsed.description;
      if (parsed.logoUrl !== undefined) patch.logoUrl = parsed.logoUrl;
      if (parsed.whatsappContact !== undefined) {
        patch.whatsappContact = parsed.whatsappContact;
      }
      if (parsed.neighborhood !== undefined) {
        patch.neighborhood = parsed.neighborhood;
      }
      if (parsed.addressLine !== undefined) patch.addressLine = parsed.addressLine;
      if (parsed.timezone !== undefined) patch.timezone = parsed.timezone;
      if (parsed.minBookingNoticeMinutes !== undefined) {
        patch.minBookingNoticeMinutes = parsed.minBookingNoticeMinutes;
      }
      if (parsed.maxBookingAdvanceDays !== undefined) {
        patch.maxBookingAdvanceDays = parsed.maxBookingAdvanceDays;
      }
      if (parsed.slotIntervalMinutes !== undefined) {
        patch.slotIntervalMinutes = parsed.slotIntervalMinutes;
      }
      if (parsed.cancellationWindowHours !== undefined) {
        patch.cancellationWindowHours = parsed.cancellationWindowHours;
      }
      if (parsed.maxReschedulesPerBooking !== undefined) {
        patch.maxReschedulesPerBooking = parsed.maxReschedulesPerBooking;
      }

      const [row] = await tx
        .update(establishments)
        .set(patch)
        .where(eq(establishments.id, params.establishmentId))
        .returning();

      if (!row) {
        throw new TenantAccessError();
      }

      await recordAuditLogInTransaction(tx, {
        establishmentId: params.establishmentId,
        action: "establishment.profile.updated",
        targetType: "establishment",
        targetId: row.publicId,
        metadata: { updatedFields: Object.keys(parsed) },
      });

      return row;
    },
  );
}

/**
 * Lista profesionales visibles para el actor dentro de un establecimiento:
 * - `owner`: todos los profesionales de su establecimiento.
 * - `staff`: EXCLUSIVAMENTE su propio `professional_id` asignado (RLS + filtro explícito, H-04).
 * - Usuario ajeno: lista vacía.
 */
export async function listEstablishmentProfessionals<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  params: {
    userId: string;
    establishmentId: bigint;
    aal?: TransactionActorAal;
  },
): Promise<ProfessionalRow[]> {
  if (params.establishmentId <= 0n) {
    return [];
  }

  return runWithActorContext(
    db,
    { userId: params.userId, aal: params.aal ?? "aal1" },
    async (tx) => {
      return tx
        .select()
        .from(professionals)
        .where(eq(professionals.establishmentId, params.establishmentId))
        .orderBy(asc(professionals.sortOrder), asc(professionals.id));
    },
  );
}

/**
 * Obtiene un profesional específico verificando en doble capa (RBAC `agenda.manage_own`
 * + `FORCE RLS` en PostgreSQL) que el actor tenga permiso sobre esa agenda (H-04).
 * Devuelve `null` ante recurso ajeno o agenda de otro staff dentro del mismo local.
 */
export async function getProfessionalForActor<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  params: {
    actor: AccountIdentity;
    establishmentId: bigint;
    professionalId: bigint;
  },
): Promise<ProfessionalRow | null> {
  if (params.establishmentId <= 0n || params.professionalId <= 0n) {
    return null;
  }

  let tenantActor;
  try {
    const resolved = await requireEstablishmentMember(
      db,
      params.actor,
      params.establishmentId,
    );
    tenantActor = resolved.actor;
  } catch {
    return null;
  }

  const decision = evaluateAuthorization(tenantActor, "agenda.manage_own", {
    establishmentId: params.establishmentId,
    professionalId: params.professionalId,
  });
  if (!decision.allowed) {
    return null;
  }

  return runWithActorContext(
    db,
    { userId: params.actor.userId, aal: params.actor.aal },
    async (tx) => {
      const [row] = await tx
        .select()
        .from(professionals)
        .where(
          and(
            eq(professionals.establishmentId, params.establishmentId),
            eq(professionals.id, params.professionalId),
          ),
        )
        .limit(1);

      return row ?? null;
    },
  );
}

/**
 * Crea un profesional adicional dentro del establecimiento (solo `owner` activo).
 * El tope de profesionales del plan vigente se aplica atómicamente en PostgreSQL.
 */
export async function createProfessionalForEstablishment<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  params: {
    actor: AccountIdentity;
    establishmentId: bigint;
    input: CreateProfessionalInput;
  },
): Promise<ProfessionalRow> {
  const { actor } = await requireEstablishmentOwner(
    db,
    params.actor,
    params.establishmentId,
  );
  assertAuthorized(actor, "establishment.professionals.manage", {
    establishmentId: params.establishmentId,
  });

  const parsed = createProfessionalSchema.parse(params.input);

  return runWithActorContext(
    db,
    { userId: params.actor.userId, aal: params.actor.aal },
    async (tx) => {
      const [row] = await tx
        .insert(professionals)
        .values({
          establishmentId: params.establishmentId,
          displayName: parsed.displayName,
          bio: parsed.bio ?? null,
          isActive: true,
          sortOrder: parsed.sortOrder ?? 0,
        })
        .returning();

      if (!row) {
        throw new Error("No se pudo crear el profesional.");
      }

      await recordAuditLogInTransaction(tx, {
        establishmentId: params.establishmentId,
        action: "professional.created",
        targetType: "professional",
        targetId: row.publicId,
        metadata: { professionalId: row.id.toString() },
      });

      return row;
    },
  );
}

/**
 * Actualiza un profesional del establecimiento (solo `owner` activo).
 */
export async function updateProfessionalForEstablishment<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  params: {
    actor: AccountIdentity;
    establishmentId: bigint;
    professionalId: bigint;
    input: UpdateProfessionalInput;
  },
): Promise<ProfessionalRow> {
  const { actor } = await requireEstablishmentOwner(
    db,
    params.actor,
    params.establishmentId,
  );
  assertAuthorized(actor, "establishment.professionals.manage", {
    establishmentId: params.establishmentId,
  });

  const parsed = updateProfessionalSchema.parse(params.input);

  return runWithActorContext(
    db,
    { userId: params.actor.userId, aal: params.actor.aal },
    async (tx) => {
      const patch: Partial<typeof professionals.$inferInsert> = {
        updatedAt: new Date(),
      };
      if (parsed.displayName !== undefined) {
        patch.displayName = parsed.displayName;
      }
      if (parsed.bio !== undefined) patch.bio = parsed.bio;
      if (parsed.isActive !== undefined) patch.isActive = parsed.isActive;
      if (parsed.sortOrder !== undefined) patch.sortOrder = parsed.sortOrder;

      const [row] = await tx
        .update(professionals)
        .set(patch)
        .where(
          and(
            eq(professionals.establishmentId, params.establishmentId),
            eq(professionals.id, params.professionalId),
          ),
        )
        .returning();

      if (!row) {
        throw new TenantAccessError();
      }

      await recordAuditLogInTransaction(tx, {
        establishmentId: params.establishmentId,
        action: "professional.updated",
        targetType: "professional",
        targetId: row.publicId,
        metadata: { updatedFields: Object.keys(parsed) },
      });

      return row;
    },
  );
}

/**
 * Asigna una cuenta `user` como `staff` de un profesional del mismo establecimiento
 * (solo `owner` activo). Protegido por FK compuesta (H-03) y trigger anti-admin.
 */
export async function assignStaffMemberToProfessional<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  params: {
    actor: AccountIdentity;
    establishmentId: bigint;
    input: AssignStaffMemberInput;
  },
): Promise<EstablishmentMemberRow> {
  const { actor } = await requireEstablishmentOwner(
    db,
    params.actor,
    params.establishmentId,
  );
  assertAuthorized(actor, "establishment.professionals.manage", {
    establishmentId: params.establishmentId,
  });

  const parsed = assignStaffMemberSchema.parse(params.input);

  return runWithActorContext(
    db,
    { userId: params.actor.userId, aal: params.actor.aal },
    async (tx) => {
      const [row] = await tx
        .insert(establishmentMembers)
        .values({
          establishmentId: params.establishmentId,
          userId: parsed.staffUserId,
          role: "staff",
          professionalId: parsed.professionalId,
          isActive: true,
        })
        .returning();

      if (!row) {
        throw new Error("No se pudo asignar la membresía staff.");
      }

      await recordAuditLogInTransaction(tx, {
        establishmentId: params.establishmentId,
        action: "establishment.staff.assigned",
        targetType: "establishment_member",
        targetId: row.id.toString(),
        metadata: {
          staffUserId: row.userId,
          professionalId: row.professionalId?.toString() ?? null,
        },
      });

      return row;
    },
  );
}

/**
 * Lista membresías visibles según `FORCE RLS`:
 * - `owner`: todas las de su establecimiento.
 * - `staff`: solo su propia fila.
 * - Ajeno: lista vacía.
 */
export async function listEstablishmentMembersForActor<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  params: {
    userId: string;
    establishmentId: bigint;
    aal?: TransactionActorAal;
  },
): Promise<EstablishmentMemberRow[]> {
  if (params.establishmentId <= 0n) {
    return [];
  }

  return runWithActorContext(
    db,
    { userId: params.userId, aal: params.aal ?? "aal1" },
    async (tx) => {
      return tx
        .select()
        .from(establishmentMembers)
        .where(eq(establishmentMembers.establishmentId, params.establishmentId))
        .orderBy(asc(establishmentMembers.id));
    },
  );
}
