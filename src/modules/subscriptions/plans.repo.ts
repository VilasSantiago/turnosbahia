import "server-only";
import { asc, eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { runWithActorContext, type TransactionActorAal } from "@/db/context";
import { establishmentSubscriptions } from "@/db/schema/establishments";
import { plans, type PlanCode, type PlanRow } from "@/db/schema/plans";

export interface EstablishmentSubscriptionWithPlan {
  readonly subscriptionId: bigint;
  readonly establishmentId: bigint;
  readonly status: "active" | "past_due" | "cancelled";
  readonly extraProfessionalsCount: number;
  readonly currentPeriodStart: Date;
  readonly currentPeriodEnd: Date | null;
  readonly planId: bigint;
  readonly planCode: PlanCode;
  readonly planName: string;
  readonly monthlyBookingLimit: number | null;
  readonly maxProfessionalsIncluded: number;
  readonly maxProfessionalsEffective: number;
  readonly extraProfessionalAllowed: boolean;
  readonly depositsEnabled: boolean;
  readonly directoryPriority: number;
}

/**
 * Catálogo paramétrico de planes (solo lectura en Fase 2.3).
 * Nota P2: los cambios/downgrades de plan quedan bloqueados hasta ratificación humana
 * de la decisión comercial P2 antes de Fase 2.5.
 */
export async function listPlans<TSchema extends Record<string, unknown>>(
  db: PostgresJsDatabase<TSchema>,
): Promise<PlanRow[]> {
  return db.select().from(plans).orderBy(asc(plans.directoryPriority));
}

/**
 * Consulta la suscripción vigente de un establecimiento bajo `FORCE RLS`.
 * Retorna `null` si el actor no pertenece al establecimiento ni es `platform_admin` AAL2.
 */
export async function getEstablishmentSubscription<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  params: {
    userId: string;
    establishmentId: bigint;
    aal?: TransactionActorAal;
  },
): Promise<EstablishmentSubscriptionWithPlan | null> {
  if (params.establishmentId <= 0n) {
    return null;
  }

  return runWithActorContext(
    db,
    { userId: params.userId, aal: params.aal ?? "aal1" },
    async (tx) => {
      const [row] = await tx
        .select({
          subscriptionId: establishmentSubscriptions.id,
          establishmentId: establishmentSubscriptions.establishmentId,
          status: establishmentSubscriptions.status,
          extraProfessionalsCount:
            establishmentSubscriptions.extraProfessionalsCount,
          currentPeriodStart: establishmentSubscriptions.currentPeriodStart,
          currentPeriodEnd: establishmentSubscriptions.currentPeriodEnd,
          planId: plans.id,
          planCode: plans.code,
          planName: plans.name,
          monthlyBookingLimit: plans.monthlyBookingLimit,
          maxProfessionalsIncluded: plans.maxProfessionalsIncluded,
          extraProfessionalAllowed: plans.extraProfessionalAllowed,
          depositsEnabled: plans.depositsEnabled,
          directoryPriority: plans.directoryPriority,
        })
        .from(establishmentSubscriptions)
        .innerJoin(plans, eq(plans.id, establishmentSubscriptions.planId))
        .where(
          eq(establishmentSubscriptions.establishmentId, params.establishmentId),
        )
        .limit(1);

      if (!row) {
        return null;
      }

      return {
        ...row,
        maxProfessionalsEffective:
          row.maxProfessionalsIncluded + row.extraProfessionalsCount,
      };
    },
  );
}
