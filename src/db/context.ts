import "server-only";
import { sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type TransactionActorAal = "aal1" | "aal2";

export interface ActorTransactionContext {
  userId: string;
  jwtRole?: "authenticated";
  /**
   * Nivel AAL verificado en servidor (nunca derivado de input del cliente).
   * Por defecto `"aal1"` (fail-secure).
   */
  aal?: TransactionActorAal;
}

export interface PortalTransactionContext {
  portalIdentityId: bigint;
}

/**
 * Ejecuta una transacción con claims verificados en servidor propagados de forma
 * estrictamente local a la transacción (SET LOCAL / set_config(..., true)).
 * Al finalizar con COMMIT o ROLLBACK, PostgreSQL descarta el contexto evitando
 * fugas entre solicitudes que reutilicen la misma conexión física en el pool.
 */
export async function runWithActorContext<
  TSchema extends Record<string, unknown>,
  TResult,
>(
  db: PostgresJsDatabase<TSchema>,
  context: ActorTransactionContext,
  fn: (
    tx: Parameters<Parameters<PostgresJsDatabase<TSchema>["transaction"]>[0]>[0],
  ) => Promise<TResult>,
  readSnapshot = false,
): Promise<TResult> {
  if (!UUID_REGEX.test(context.userId)) {
    throw new Error("userId inválido para contexto transaccional");
  }

  const jwtRole = context.jwtRole ?? "authenticated";
  const aal: TransactionActorAal = context.aal ?? "aal1";
  if (aal !== "aal1" && aal !== "aal2") {
    throw new Error("aal inválido para contexto transaccional");
  }

  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL statement_timeout = '5s'`);
    await tx.execute(
      sql`SELECT set_config('request.jwt.claim.sub', ${context.userId}, true)`,
    );
    await tx.execute(
      sql`SELECT set_config('request.jwt.claim.role', ${jwtRole}, true)`,
    );
    await tx.execute(sql`SELECT set_config('app.actor_aal', ${aal}, true)`);
    await tx.execute(
      sql`SELECT set_config('app.portal_identity_id', '', true)`,
    );
    await tx.execute(
      sql`SELECT set_config('app.worker_scope', '', true)`,
    );

    return fn(tx);
  }, readSnapshot ? { isolationLevel: "repeatable read", accessMode: "read only" } : undefined);
}

/**
 * Ejecuta una transacción bajo el rol restringido turnosbahia_portal
 * con identidad de portal DNI verificada y contexto estrictamente local.
 */
export async function runWithPortalContext<
  TSchema extends Record<string, unknown>,
  TResult,
>(
  db: PostgresJsDatabase<TSchema>,
  context: PortalTransactionContext,
  fn: (
    tx: Parameters<Parameters<PostgresJsDatabase<TSchema>["transaction"]>[0]>[0],
  ) => Promise<TResult>,
): Promise<TResult> {
  if (context.portalIdentityId <= 0n) {
    throw new Error("portalIdentityId debe ser un entero positivo");
  }

  const identityStr = context.portalIdentityId.toString();

  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL statement_timeout = '5s'`);
    await tx.execute(sql`SET LOCAL ROLE turnosbahia_portal`);
    await tx.execute(
      sql`SELECT set_config('request.jwt.claim.sub', '', true)`,
    );
    await tx.execute(
      sql`SELECT set_config('request.jwt.claim.role', '', true)`,
    );
    await tx.execute(sql`SELECT set_config('app.actor_aal', '', true)`);
    await tx.execute(
      sql`SELECT set_config('app.portal_identity_id', ${identityStr}, true)`,
    );
    await tx.execute(
      sql`SELECT set_config('app.worker_scope', '', true)`,
    );

    return fn(tx);
  });
}

// El ámbito solo existe dentro de la transacción. No mantenerla durante operaciones HTTP.
async function runWithWorkerContext<
  TSchema extends Record<string, unknown>,
  TResult,
>(
  db: PostgresJsDatabase<TSchema>,
  scope: "payment_processing" | "notification_dispatcher" | "plan_reductions_cron",
  fn: (
    tx: Parameters<Parameters<PostgresJsDatabase<TSchema>["transaction"]>[0]>[0],
  ) => Promise<TResult>,
): Promise<TResult> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL statement_timeout = '5s'`);
    await tx.execute(
      sql`SELECT set_config('request.jwt.claim.sub', '', true)`,
    );
    await tx.execute(
      sql`SELECT set_config('request.jwt.claim.role', '', true)`,
    );
    await tx.execute(sql`SELECT set_config('app.actor_aal', '', true)`);
    await tx.execute(
      sql`SELECT set_config('app.portal_identity_id', '', true)`,
    );
    await tx.execute(
      sql`SELECT set_config('app.worker_scope', ${scope}, true)`,
    );

    return fn(tx);
  });
}

export async function runWithNotificationWorkerContext<
  TSchema extends Record<string, unknown>,
  TResult,
>(
  db: PostgresJsDatabase<TSchema>,
  fn: (
    tx: Parameters<Parameters<PostgresJsDatabase<TSchema>["transaction"]>[0]>[0],
  ) => Promise<TResult>,
): Promise<TResult> {
  return runWithWorkerContext(db, "notification_dispatcher", fn);
}

export async function runWithPlanReductionContext<
  TSchema extends Record<string, unknown>,
  TResult,
>(
  db: PostgresJsDatabase<TSchema>,
  fn: (
    tx: Parameters<Parameters<PostgresJsDatabase<TSchema>["transaction"]>[0]>[0],
  ) => Promise<TResult>,
): Promise<TResult> {
  return runWithWorkerContext(db, "plan_reductions_cron", fn);
}

export async function runWithPaymentContext<
  TSchema extends Record<string, unknown>,
  TResult,
>(
  db: PostgresJsDatabase<TSchema>,
  fn: (
    tx: Parameters<Parameters<PostgresJsDatabase<TSchema>["transaction"]>[0]>[0],
  ) => Promise<TResult>,
): Promise<TResult> {
  return runWithWorkerContext(db, "payment_processing", fn);
}
