import "server-only";
import { and, eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { runWithActorContext, type TransactionActorAal } from "@/db/context";
import {
  establishmentMembers,
  establishments,
  establishmentSubscriptions,
  professionals,
} from "@/db/schema/establishments";
import { plans } from "@/db/schema/plans";
import {
  validateActorContext,
  type AccountIdentity,
  type AuthorizationActor,
  type EstablishmentCommercialContext,
  type EstablishmentMembershipContext,
} from "@/modules/identity/rbac";

export class TenantAccessError extends Error {
  readonly code = "NOT_FOUND_OR_FORBIDDEN" as const;

  constructor(message = "Recurso no encontrado o sin permisos suficientes.") {
    super(message);
    this.name = "TenantAccessError";
  }
}

/**
 * Construye un `AuthorizationActor` comercial a partir de una cuenta verificada y su
 * membresía resuelta en servidor, rechazando combinaciones incompatibles (`HIGH-02` Fase 2.2).
 */
export function buildTenantAuthorizationActor(
  account: AccountIdentity,
  membership: EstablishmentMembershipContext | null,
): AuthorizationActor {
  const actor: AuthorizationActor = {
    account,
    membership,
    clientIdentity: null,
  };
  const check = validateActorContext(actor);
  if (!check.allowed) {
    throw new TenantAccessError(
      "El contexto de cuenta no es compatible con una membresía comercial.",
    );
  }
  return actor;
}

/**
 * Resuelve exclusivamente en servidor la membresía activa de un usuario sobre un
 * establecimiento bajo `FORCE RLS` (`public.establishment_members`).
 * Nunca acepta roles ni `professional_id` suministrados por el frontend.
 */
export async function resolveEstablishmentMembership<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  params: {
    userId: string;
    establishmentId: bigint;
    aal?: TransactionActorAal;
  },
): Promise<EstablishmentMembershipContext | null> {
  if (params.establishmentId <= 0n) {
    return null;
  }

  return runWithActorContext(
    db,
    { userId: params.userId, aal: params.aal ?? "aal1" },
    async (tx) => {
      const [row] = await tx
        .select({
          establishmentId: establishmentMembers.establishmentId,
          role: establishmentMembers.role,
          professionalId: establishmentMembers.professionalId,
          isActive: establishmentMembers.isActive,
          professionalActive: professionals.isActive,
        })
        .from(establishmentMembers)
        .leftJoin(
          professionals,
          and(
            eq(professionals.establishmentId, establishmentMembers.establishmentId),
            eq(professionals.id, establishmentMembers.professionalId),
          ),
        )
        .where(
          and(
            eq(establishmentMembers.establishmentId, params.establishmentId),
            eq(establishmentMembers.userId, params.userId),
            eq(establishmentMembers.isActive, true),
          ),
        )
        .limit(1);

      if (!row) {
        return null;
      }

      // SECURITY.md §2: staff sin asignación activa a un profesional activo es denegado
      if (
        row.role === "staff" &&
        (row.professionalId === null || row.professionalActive !== true)
      ) {
        return null;
      }

      return {
        establishmentId: row.establishmentId,
        role: row.role,
        professionalId: row.professionalId,
        isActive: row.isActive,
      };
    },
  );
}

/**
 * Deriva exclusivamente en servidor desde PostgreSQL el contexto de elegibilidad comercial
 * (`moderationStatus`, `planAllowsDeposits`) requerido por `evaluateAuthorization` para
 * operaciones sensibles al plan (ej. `establishment.mp.connect` en MVP 1B).
 */
export async function resolveEstablishmentCommercialContext<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  params: {
    userId: string;
    establishmentId: bigint;
    aal?: TransactionActorAal;
  },
): Promise<EstablishmentCommercialContext | null> {
  if (params.establishmentId <= 0n) {
    return null;
  }

  return runWithActorContext(
    db,
    { userId: params.userId, aal: params.aal ?? "aal1" },
    async (tx) => {
      const [row] = await tx
        .select({
          establishmentId: establishments.id,
          moderationStatus: establishments.moderationStatus,
          subscriptionStatus: establishmentSubscriptions.status,
          depositsEnabled: plans.depositsEnabled,
        })
        .from(establishments)
        .innerJoin(
          establishmentSubscriptions,
          eq(establishmentSubscriptions.establishmentId, establishments.id),
        )
        .innerJoin(plans, eq(plans.id, establishmentSubscriptions.planId))
        .where(eq(establishments.id, params.establishmentId))
        .limit(1);

      if (!row) {
        return null;
      }

      return {
        establishmentId: row.establishmentId,
        moderationStatus: row.moderationStatus,
        planAllowsDeposits:
          row.subscriptionStatus === "active" && row.depositsEnabled,
      };
    },
  );
}

/**
 * Exige membresía activa verificada en servidor; ante ausencia o recurso ajeno
 * lanza `TenantAccessError` indistinguible (SECURITY.md §2).
 */
export async function requireEstablishmentMember<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  account: AccountIdentity,
  establishmentId: bigint,
): Promise<{
  actor: AuthorizationActor;
  membership: EstablishmentMembershipContext;
}> {
  if (account.platformRole !== "user") {
    throw new TenantAccessError();
  }

  const membership = await resolveEstablishmentMembership(db, {
    userId: account.userId,
    establishmentId,
    aal: account.aal,
  });

  if (!membership || !membership.isActive) {
    throw new TenantAccessError();
  }

  const actor = buildTenantAuthorizationActor(account, membership);
  return { actor, membership };
}

/**
 * Exige membresía activa con rol `owner` sobre el establecimiento objetivo.
 */
export async function requireEstablishmentOwner<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  account: AccountIdentity,
  establishmentId: bigint,
): Promise<{
  actor: AuthorizationActor;
  membership: EstablishmentMembershipContext;
}> {
  const resolved = await requireEstablishmentMember(
    db,
    account,
    establishmentId,
  );
  if (resolved.membership.role !== "owner") {
    throw new TenantAccessError();
  }
  return resolved;
}
